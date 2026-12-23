import { checkAdblockDetailed, mapRequestType } from "../../adblock-engine";
import type { DevtoolsChannel, DevtoolsEvent } from "../../devtools-worker-channel";
import { MAX_CAPTURE_URL_CHARS, publicRequestMethodV3 } from "../capture-limits";
import type { ArmConditionsV3 } from "../schema";
import { MAX_TRANSIENT_BODY_CHARS, type CdpSessionCollectorV3 } from "./cdp-session";
import { shieldsReplacementV3 } from "./shields-replacement";

/**
 * The existing flat DevTools connection is scoped to the measured page.
 * Use Chromium's Fetch domain directly. Playwright's route() silently answers
 * CORS preflights locally, changing both server contact and browser policy.
 * Never copy request headers, cookies or bodies into the report.
 */
export class VisitTargetsV3 {
  private readonly targets = new Map<string, { kind: string; source: string }>();
  private mainFrame = "";
  private pageSession = "";
  private contextId = "";
  private readonly frames = new Map<string, { parent: string; url: string }>();

  constructor(
    private readonly collector: CdpSessionCollectorV3,
    private readonly targetUrl: string,
    private readonly mode: ArmConditionsV3["shieldsMode"],
    private readonly engine: Parameters<typeof checkAdblockDetailed>[0]
  ) {}

  async start(channel: DevtoolsChannel, sessionId: string, contextId: string) {
    this.contextId = contextId;
    this.pageSession = sessionId;
    this.targets.set(sessionId, { kind: "page", source: this.targetUrl });
    channel.onEvent(event => this.onEvent(channel, event));
    if (this.mode === "off") return;
    await channel.send("Page.enable", {}, sessionId);
    const tree = await channel.send("Page.getFrameTree", {}, sessionId);
    const { frame } = tree.frameTree as { frame: { id: string } };
    if (!frame.id) throw new Error("Missing frame for filtering.");
    this.mainFrame = frame.id;
    await this.filter(channel, sessionId);
  }

  private filter(channel: DevtoolsChannel, sessionId: string) {
    return channel.send("Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request" }] }, sessionId);
  }

  private onEvent(channel: DevtoolsChannel, { method, params, sessionId }: DevtoolsEvent) {
    if (!sessionId || !this.targets.has(sessionId)) return;
    if (method === "Target.attachedToTarget") {
      const info = params.targetInfo as { type?: string; url?: string; browserContextId?: string };
      const sid = params.sessionId;
      const kind = info?.type;
      if (typeof sid !== "string" || !kind || !["worker", "shared_worker", "service_worker", "iframe", "worklet"].includes(kind)) return;
      if (info.browserContextId && this.contextId !== info.browserContextId) return;
      this.targets.set(sid, { kind, source: info.url ?? "" });
      // Queue before the worker channel resumes the paused child. The frame
      // document may have begun on the parent session before attachment.
      if (kind === "iframe" || kind === "worklet") {
        this.collector.noteChildTarget(kind);
        void channel.send("Network.enable", { maxPostDataSize: MAX_TRANSIENT_BODY_CHARS }, sid).catch(() => {});
        void channel.send("Network.setCacheDisabled", { cacheDisabled: true }, sid).catch(() => {});
        if (kind === "iframe") void channel.send("Page.enable", {}, sid).catch(() => {});
      }
      // Chromium routes dedicated-worker loads through the owning frame's
      // Fetch session. Enabling Fetch again on the worker is unsupported.
      if (this.mode !== "off" && (kind === "iframe" || kind === "service_worker")) {
        void this.filter(channel, sid).catch(() => this.collector.noteRouteGap());
      }
    } else if (method === "Target.detachedFromTarget") {
      this.targets.delete(String(params.sessionId));
    } else if (method === "Fetch.requestPaused") {
      void this.decide(channel, sessionId, params).catch(() => {
        this.collector.noteRouteGap();
        void channel.send("Fetch.failRequest", { requestId: params.requestId, errorReason: "Failed" }, sessionId).catch(() => {});
      });
    } else if (method.startsWith("Page.")) {
      this.trackFrame(method, params, sessionId);
    } else if (method.startsWith("Network.")) {
      const kind = this.targets.get(sessionId)?.kind;
      if (kind === "iframe" || kind === "worklet") {
        this.collector.handleWorkerNetworkEvent(sessionId, undefined, method, params, channel);
      }
    }
  }

  private trackFrame(method: string, params: Record<string, unknown>, sessionId: string) {
    const frame = params.frame as { id: string; parentId?: string; url: string } | undefined;
    const id = frame?.id ?? String(params.frameId ?? "");
    if (!id) return;
    if (method === "Page.frameDetached") {
      if (params.reason !== "swap") this.frames.delete(id);
      return;
    }
    if (method !== "Page.frameAttached" && method !== "Page.frameNavigated" && method !== "Page.navigatedWithinDocument") return;
    if (!this.frames.has(id) && this.frames.size >= 2048) {
      this.collector.noteRouteGap();
      return;
    }
    const prior = this.frames.get(id);
    if (sessionId === this.pageSession && frame && !frame.parentId) this.mainFrame = id;
    const parent = String(frame?.parentId ?? params.parentFrameId ?? prior?.parent ?? "");
    const url = String(frame?.url ?? params.url ?? prior?.url ?? "");
    this.frames.set(id, { parent, url: url.length <= MAX_CAPTURE_URL_CHARS ? url : "" });
  }

  private async decide(channel: DevtoolsChannel, sid: string, params: Record<string, unknown>) {
    const target = this.targets.get(sid)!;
    const request = params.request as { url: string; method: string; headers: Record<string, string> };
    const url = request.url;
    const send = (method: string, fields = {}) => channel.send(method, { requestId: params.requestId, ...fields }, sid);
    const allow = () => send("Fetch.continueRequest");
    const block = () => send("Fetch.failRequest", { errorReason: "BlockedByClient" });
    if (!/^https?:\/\//.test(url)) return allow();
    if (url.length > MAX_CAPTURE_URL_CHARS) return block();
    const method = publicRequestMethodV3(request.method);
    const type = String(params.resourceType ?? "other").toLowerCase();
    const id = String(params.frameId ?? "");
    if (type === "document" && sid === this.pageSession && id === this.mainFrame) return allow();
    // Chromium owns the permission exchange. Do not replace or synthesize
    // a response. The actual request still passes through the filter.
    if (method === "OPTIONS" && (type === "preflight" ||
        Object.keys(request.headers).some(k => k.toLowerCase() === "access-control-request-method"))) return allow();
    const frame = this.frames.get(id);
    const source = type === "document" ? this.frames.get(frame?.parent ?? "") : frame;
    const sourceUrl = [source?.url, target.kind === "page" ? "" : target.source,
      this.frames.get(this.mainFrame)?.url].find(value => value && /^https?:\/\//.test(value)) || this.targetUrl;
    const detail = checkAdblockDetailed(this.engine, url, sourceUrl, mapRequestType(type, { subFrame: type === "document" }), method);
    if (this.mode === "standard" ? detail.shouldBlockStandard : detail.shouldBlockAggressive) {
      const service = target.kind === "service_worker";
      const local = shieldsReplacementV3(detail.redirect, method);
      const marker = local && this.collector.localResponseMarker(url, method, service);
      if (local && marker) {
        const headers = { ...local.headers, "x-sbl-local-response": marker };
        return send("Fetch.fulfillRequest", {
          responseCode: local.status,
          responseHeaders: Object.entries(headers).map(([name, value]) => ({ name, value })),
          body: Buffer.from(local.body).toString("base64")
        });
      }
      this.collector.markRouteBlocked(url, method, service);
      return block();
    }
    if (detail.rewrittenUrl && detail.rewrittenUrl !== url) return send("Fetch.continueRequest", { url: detail.rewrittenUrl });
    return allow();
  }
}

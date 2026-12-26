import type { CDPSession, Page, Request, Response } from "playwright";
import { requestBodyLengthV3 } from "../capture-limits";
import { RequestCoverage } from "../online/request-coverage";
import { raceTimeout } from "../scanner/cdp-read";
import { parseStrictJson } from "../../strict-json";
import { independentRedirect, MAX_REQUESTS, MAX_ROWS, type Gap, type JourneyRequest, type Observation, type Wire } from "./evidence";
import { ProfileAliases, reduceHeaders, reduceRequest, type BeaconDetails, type Markers } from "./reduce";
import type { Settings } from "./plan";

/** ExtraInfo may arrive before the request. It may also never arrive.
 * One CDP id can be reused across several redirects. Join only an unambiguous
 * request with a network response and its actual outgoing extra headers. */
export class HeaderMatches {
  private readonly redirected = new Set<string>();
  private readonly empty = new Set<string>();
  private readonly extra = new Map<string, Wire | null>();
  private readonly counts = new Map<string, number>();

  request(id: string, redirected: boolean) {
    if (redirected) this.redirected.add(id);
    this.counts.set(id, (this.counts.get(id) ?? 0) + 1);
  }
  headers(id: string, data: Wire | null, headers?: Record<string, string>) {
    // Keep a single fact from the outgoing headers, never the raw values.
    // Duplicates, a reused id, transfer coding or absent evidence rule it out.
    if (requestBodyLengthV3(headers) === 0) this.empty.add(id);
    this.extra.set(id, this.extra.has(id) ? null : data);
  }
  zeroLength(id: string, delivered: boolean) {
    return this.empty.has(id) && this.read(id, delivered) !== null;
  }
  ambiguous(id: string) {
    return this.redirected.has(id) || this.counts.get(id) !== 1;
  }
  read(id: string, delivered: boolean) {
    return delivered && !this.ambiguous(id) ? this.extra.get(id) ?? null : null;
  }
}

async function clock(cdp: CDPSession) {
  const data = await cdp.send("Performance.getMetrics");
  const seconds = data.metrics.find((m: { name: string }) => m.name === "Timestamp")?.value;
  if (!Number.isFinite(seconds)) throw new Error("No browser clock");
  return seconds as number;
}

function linkFields(value: unknown) {
  if (!value || typeof value !== "object") return null;
  const { deviceId, flowId, flowBeginTime } = value as Record<string, unknown>;
  if (typeof deviceId !== "string" || typeof flowId !== "string" || !Number.isSafeInteger(flowBeginTime) ||
      !deviceId.length || !flowId.length || deviceId.length > 256 || flowId.length > 256) return null;
  return [deviceId, flowId, String(flowBeginTime)];
}

/** Only compare known fields for the specific public attribution response.
 * Never copy link URLs, response content, or the matched IDs into evidence. */
async function checkPaymentLinks(page: Page, cdp: CDPSession, flow: string | null, o: Observation) {
  const links = await page.evaluate(() => {
    const found: (string | null)[][] = [];
    if (document.links.length > 2000) return null;
    for (const a of Array.from(document.links)) {
      if (a.hostname !== "payments.firefox.com" || a.protocol !== "https:") continue;
      if (found.length >= 100) return null;
      const params = new URL(a.href).searchParams;
      const tokens: (string | null)[] = [];
      for (const k of ["device_id","flow_id","flow_begin_time"]) {
        const values = params.getAll(k);
        if (values.length > 1 || values[0]?.length > 256) return null;
        tokens.push(values[0] ?? null);
      }
      found.push(tokens);
    }
    return found;
  });
  if (!links) return;
  o.paymentLinks = links.length;
  o.taggedLinks = links.filter(set => set.some(v => v !== null)).length;
  if (links.length === 0 || !flow) return;
  const result = await cdp.send("Network.getResponseBody", { requestId: flow });
  if (result.body.length > 32768) return;
  const data = result.base64Encoded ? Buffer.from(result.body, "base64").toString("utf8") : result.body;
  const fields = linkFields(parseStrictJson(data, 32768));
  if (fields) o.matchedLinks = links.filter(params => fields.every((v,i) => params[i] === v)).length;
}

export async function startTrace(page: Page, o: Observation, first: string, aliases: ProfileAliases,
  settings: Settings, markers: Markers | null, gap: (g: Gap) => void,
  additional?: { recoverRequests?: boolean; flows?: ReturnType<typeof import("../online/flows").captureFlows>; refusal?: (pairs: string[]) => boolean | null; beacon?: BeaconDetails; localJourney?: boolean;
    accounting?: { emptyPosts: number[]; contextExcess: number };
    incomplete?: () => void; partialFields?: (row: JourneyRequest) => boolean; initiators?: {
    request: (position: number, id: string, url: string, method: string, resource: string | undefined,
      frame: { scriptId: string; url: string; lineNumber: number; columnNumber: number } | undefined) => void;
    finish: (observation: Observation, success: (id: string) => number | null) => void;
  } }) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  await cdp.send("Network.enable", {
    maxPostDataSize: 64000, maxResourceBufferSize: 65536, maxTotalBufferSize: 2 * 1024 * 1024
  });
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
  const frame = (await cdp.send("Page.getFrameTree")).frameTree.frame.id;
  const header = new HeaderMatches();
  const rows: {id: string; row: JourneyRequest}[] = [];
  type Reduction = { row: JourneyRequest | null; beacon?: Parameters<BeaconDetails>; unread: boolean };
  const deferred: { id: string; position: number; started: number; unknown: Reduction; empty: Reduction }[] = [];
  let reserved = 0;
  const responses = new Map<string, { status: number; at: number; local: boolean; extra: boolean }>();
  const cache = new Set<string>();
  const blocked = new Set<string>();
  const finished = new Set<string>();
  const base = await clock(cdp);
  let active = true;
  let inspected = 0;
  let extraCount = 0;
  function time(seconds: number) {
    const ms = Math.floor((seconds - base) * 1000);
    if (!Number.isFinite(ms) || ms < 0 || ms > 180000) { gap("timing"); return 0; }
    return ms;
  }

  // CDP on the main page cannot see requests made by a service worker
  // after that worker takes over, or reliably follow cross-process frames.
  // Use disjoint ownership. Never join by URL or assume two equal URLs
  // identify the same request. A locally fulfilled page row is separate.
  const epoch = Date.now();
  const monotonic = performance.now();
  const elapsed = () => Math.max(0,Math.floor(performance.now() - monotonic));
  const pending = new Map<Request, { row: JourneyRequest; headers: Promise<Wire | null> }>();
  const context = page.context();
  const coverage = additional?.incomplete && new RequestCoverage(!!additional.recoverRequests, additional.incomplete);
  function secondary(req: Request) {
    if (!active) return;
    try {
      const worker = req.serviceWorker();
      if (!worker) {
        const owner = req.frame();
        if (owner === page.mainFrame()) {
          coverage?.request(req, elapsed());
          return;
        }
        if (owner.page() !== page) { gap("wrong-page"); return; }
      }
      recordSecondary(req, worker ? "service-worker" : "frame", elapsed());
    } catch { gap("requests"); }
  }
  function recordSecondary(req: Request, owner: Exclude<JourneyRequest["owner"], "page">, started: number) {
    if (!/^https?:\/\//.test(req.url())) return;
    if (o.requestsSeen >= MAX_REQUESTS || pending.size + rows.length + reserved >= MAX_ROWS) { gap("limit"); return; }
    const n = ++o.requestsSeen;
    const postData = req.postDataBuffer();
    inspected += req.url().length + (postData?.length ?? 0);
    if (inspected > 8 * 1024 * 1024) { gap("limit"); return; }
    const payload = postData && postData.length <= 64000 ? postData.toString("utf8") : undefined;
    if (additional?.flows?.secondary) {
      additional.flows.request(n, req, req.url(), req.method(), req.resourceType() === "script", started, payload, !!postData, owner === "unattributed");
    }
    const row = reduceRequest({url:req.url(), method:req.method(), postData:payload, headers:req.headers(), hasPostData:!!postData},
      n,started,false,first,aliases,settings,markers,additional?.beacon,() => gap("decoding"));
    if (!row) return;
    row.owner = owner;
    const headers = req.allHeaders().then(h => reduceHeaders(h,settings,aliases,additional?.refusal)).catch(() => null);
    pending.set(req,{row,headers});
  }
  function secondaryReply(response: Response) {
    if (!active) return;
    const at = elapsed();
    coverage?.response(response, at);
    recordReply(response, at);
  }
  function recordReply(response: Response, at: number) {
    const req = response.request();
    const item = pending.get(req);
    if (!item) { additional?.flows?.secondary?.(response); return; }
    const { row } = item;
    const start = Math.floor(req.timing().startTime - epoch);
    if (Math.abs(row.started-start) > 500 || start < 0 || start > at) {
      gap("timing");
    } else {
      row.started = start;
    }
    additional?.flows?.secondary?.(response, row.started);
    if (response.status() < 100 || response.status() > (additional?.incomplete ? 999 : 599)) { gap("requests"); return; }
    row.responded = at; // conservative upper bound, before any awaited header read
    row.status = response.status();
    row.delivery = response.fromServiceWorker() ? "local" : "response";
  }
  function detach() {
    active = false;
    context.off("request", secondary);
    context.off("response", secondaryReply);
    page.off("close", detach);
  }
  context.on("request", secondary);
  context.on("response", secondaryReply);
  page.on("close", detach);

  cdp.on("Network.requestWillBeSent", e => {
    if (e.frameId && e.frameId !== frame) return;
    if (!active || !/^https?:\/\//.test(e.request.url)) return;
    if (o.requestsSeen >= MAX_REQUESTS) { gap("limit"); return; }
    const position = ++o.requestsSeen;
    const { requestId: id, request } = e;
    coverage?.page(request.method, request.url);
    header.request(id, Boolean(e.redirectResponse));
    if (rows.length + pending.size + reserved >= MAX_ROWS) { gap("limit"); return; }
    try {
      if (new URL(request.url).hostname === "payments.firefox.com" && e.type === "Document") o.paymentOpened = true;
      inspected += request.url.length + (request.postData?.length ?? 0);
      if (inspected > 8 * 1024 * 1024) { gap("limit"); return; }
      const top = frame === e.frameId && e.type === "Document";
      if (e.frameId === frame && !e.redirectResponse) {
        additional?.flows?.request(position, id, request.url, request.method, e.type === "Script",
          time(e.timestamp), request.postData, request.hasPostData);
      }
      if (!top && e.frameId === frame && !e.redirectResponse) {
        additional?.initiators?.request(position, id, request.url, request.method, e.type,
          e.initiator.type === "script" ? e.initiator.stack?.callFrames[0] : undefined);
      }
      const started = time(e.timestamp);
      if (additional?.accounting && request.method === "POST" && request.hasPostData && request.postData === undefined) {
        // Missing text alone also describes large or opaque uploads. Reduce
        // both interpretations now and retain no body, headers or raw URL.
        const reduce = (hasPostData: boolean): Reduction => {
          const result: Reduction = { row: null, unread: false };
          result.row = reduceRequest({ ...request, hasPostData }, position, started, top, first, aliases, settings, markers,
            (...args) => { result.beacon = args; }, () => { result.unread = true; });
          return result;
        };
        const unknown = reduce(true), empty = reduce(false);
        if (unknown.row || empty.row) reserved++;
        deferred.push({ id, position, started, unknown, empty });
      } else {
        const row = reduceRequest(request,position,started,top,first,aliases,settings,markers,additional?.beacon,() => gap("decoding"));
        if (row) rows.push({ id, row });
      }
    } catch { gap("decoding"); }
  });
  cdp.on("Network.requestWillBeSentExtraInfo", e => {
    if (!active) return;
    if (++extraCount > MAX_REQUESTS) { gap("limit"); return; }
    try { header.headers(e.requestId, reduceHeaders(e.headers,settings,aliases,additional?.refusal), additional?.accounting ? e.headers : undefined); }
    catch { header.headers(e.requestId,null); gap("missing-headers"); }
  });
  if (additional?.flows) cdp.on("Network.responseReceivedExtraInfo", e => {
    if (active) additional.flows?.response(e.requestId, e.headers);
  });
  cdp.on("Network.requestServedFromCache", e => {
    if (active && cache.size < MAX_REQUESTS) cache.add(e.requestId);
  });
  cdp.on("Network.responseReceived", e => {
    if (!active || responses.size >= MAX_REQUESTS) return;
    const { status, fromServiceWorker, fromDiskCache, fromPrefetchCache } = e.response;
    responses.set(e.requestId, { status, at: time(e.timestamp), extra: e.hasExtraInfo === true,
      local: Boolean(fromServiceWorker || fromDiskCache || fromPrefetchCache) });
  });
  cdp.on("Network.loadingFailed", e => {
    if (active && additional?.incomplete && e.blockedReason === "csp" && blocked.size < MAX_REQUESTS) {
      blocked.add(e.requestId);
    }
  });
  cdp.on("Network.loadingFinished", e => {
    if (active && e.encodedDataLength <= 32768 && finished.size < MAX_REQUESTS) finished.add(e.requestId);
  });
  const now = async () => time(await clock(cdp));

  async function finish() {
    try { o.duration = await now(); } finally { detach(); }
    o.duration = Math.max(o.duration,elapsed());
    if (Math.abs((Date.now()-epoch) - o.duration) > 500) gap("timing");
    const excess = coverage?.finish((request, { started, reply }) => {
      // This object came from the main-frame context but could also be a
      // worker. Keep its own timestamps, headers and response together.
      try {
        if (request.isNavigationRequest() || request.redirectedFrom() || request.redirectedTo()) {
          additional?.incomplete?.();
          return;
        }
        recordSecondary(request, "unattributed", started);
        if (!reply) { additional?.incomplete?.(); return; }
        // An absent send time can mean a cached resource. Withhold the
        // response rather than presenting a possible cache hit as contact.
        if (!reply.response.fromServiceWorker() && !(request.timing().requestStart >= 0)) {
          additional?.incomplete?.();
          return;
        }
        recordReply(reply.response, reply.at);
      } catch { gap("requests"); }
    });
    const emptyIds = new Set<string>();
    if (additional?.accounting) {
      if (excess) {
        const count = Math.min(excess, MAX_REQUESTS - o.requestsSeen);
        if (count < excess) gap("limit");
        o.requestsSeen += count;
        additional.accounting.contextExcess = count;
      }
      for (const { id, position, started, unknown, empty } of deferred) {
        const reply = responses.get(id);
        const verified = reply && !reply.local && !cache.has(id) && reply.status >= 100 && reply.status <= 599 &&
          reply.at >= started && reply.at <= o.duration && header.zeroLength(id, reply.extra);
        if (verified) {
          emptyIds.add(id);
          additional.accounting.emptyPosts.push(position);
        }
        const result = verified ? empty : unknown;
        if (result.unread) gap("decoding");
        if (result.beacon) additional.beacon?.(...result.beacon);
        if (result.row) rows.push({ id, row: result.row });
      }
    }
    // One deadline, but a stalled read cannot discard another request or
    // leave an orphan beacon. Copy only settled headers into the evidence.
    const settled = new Map<Request, Wire | null>();
    const complete = await raceTimeout(Promise.all([...pending].map(async ([request, { headers }]) => {
      settled.set(request, await headers);
    })).then(() => true), 1500, false);
    if (!complete) gap("missing-headers");
    function redirect(row: JourneyRequest) {
      row.delivery = "redirected";
      if (!additional?.localJourney || !independentRedirect(row)) gap("redirect");
    }
    for (const [request, { row }] of pending) {
      if (request.redirectedFrom() || request.redirectedTo()) redirect(row);
      if (row.delivery === "response") row.wire = settled.get(request) ?? null;
      o.requests.push(row);
    }
    const flows: string[] = [];
    for (const {id,row} of rows) {
      const reply = responses.get(id);
      if (header.ambiguous(id)) {
        redirect(row);
      } else if (!reply && blocked.has(id) && row.kind !== "document") {
        row.delivery = "blocked-csp";
      } else if (reply && reply.status >= 100 && reply.status <= (additional?.incomplete ? 999 : 599) &&
                 reply.at >= row.started && reply.at <= o.duration) {
        row.delivery = reply.local || cache.has(id) ? "local" : "response";
        row.status = reply.status;
        row.responded = reply.at;
        row.wire = header.read(id, reply.extra && row.delivery === "response");
        if (row.kind === "account-flow" && row.delivery === "response" && reply.status === 200 && finished.has(id)) {
          flows.push(id);
        }
      }

      if (row.started > o.duration) { gap("timing"); continue; }
      o.requests.push(row);
    }
    o.requests.sort((a,b) => a.position - b.position);
    const success = (id: string, started = 0) => {
      const reply = responses.get(id);
      return !header.ambiguous(id) && reply && !reply.local && !cache.has(id) && reply.status >= 200 && reply.status < 300 &&
        reply.at >= started && reply.at <= o.duration ? reply.status : null;
    };
    additional?.initiators?.finish(o, success);
    additional?.flows?.finish(success, id => blocked.has(id) && !header.ambiguous(id) && !responses.has(id), id => emptyIds.has(id));
    for (const row of o.requests) {
      if (row.delivery === "unknown") gap("requests");
      if (!row.complete && !additional?.partialFields?.(row)) gap("decoding");
      if (!row.wire && row.delivery !== "local" && row.delivery !== "blocked-csp" && (row.kind === "ga4" || row.kind === "document")) gap("missing-headers");
    }
    if (o.requests.filter(r => r.kind === "document").length !== 1) gap("navigation");
    await checkPaymentLinks(page, cdp, flows.length === 1 ? flows[0] : null, o)
      .catch(() => { o.matchedLinks = null; });
  }
  return { now, finish };
}

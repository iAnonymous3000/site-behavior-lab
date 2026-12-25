import { DurableObject } from "cloudflare:workers";
import worker, { ScannerContainer } from "../cloudflare/container-worker";
import { ADMISSION_BUILD_HEADER, ADMISSION_HEADER, INVESTIGATION_PATH, hasReview, LEGACY_VERSION, hasLocation, readIntent } from "../lib/v3/online/protocol";
import { type Claim } from "../lib/v3/online/signature";
import { blankVisit } from "../lib/v3/online/record";
import { seal } from "../lib/v3/online/evidence";
import { investigationStream } from "../lib/v3/online/stream";
import { makeCapture } from "../lib/v3/online/receipt";
import type { PublicScanRateLimitCharge } from "../lib/public-scan-rate-limit-store";

// Real public Worker routing and scan gate, with only the container-owning DO
// replaced. The DO runs the real attempt and quota ledgers on its own SQLite
// storage and stands in for the container: it accepts what the Worker forwards
// and records the headers the Node server would key that client on. Siteverify
// is answered by the test's outbound service, never by the network.
export class ScanAdmissionPathHarness extends DurableObject {
  private forwarded: Array<{ path: string; forwardedFor: string | null; realIp: string | null }> = [];

  chargeAdmissionAttempt(input: { clientHash: string }) {
    return ScannerContainer.prototype.chargeAdmissionAttempt.call(this as unknown as ScannerContainer, input);
  }

  chargePublicScanRateLimit(input: PublicScanRateLimitCharge) {
    return ScannerContainer.prototype.chargePublicScanRateLimit.call(this as unknown as ScannerContainer, input);
  }

  // The ingress preflight's per-client charge and its non-consuming quota
  // peek, on the same real store.
  private preflights = 0;
  private peeks = 0;
  private failIngress = false;
  private accessKeyRequired = false;

  setAccessKeyRequired(required: boolean) {
    this.accessKeyRequired = required;
  }
  private pending: "idle" | "pending" | "aborted" | "expired" = "idle";

  cancellationState() {
    return this.pending;
  }

  ingressState(failNext: boolean) {
    this.failIngress = failNext;
    return { preflights: this.preflights, peeks: this.peeks };
  }

  publicIngressStatus(input: { clientHash: string; quota: PublicScanRateLimitCharge | null }) {
    this.preflights++;
    if (this.failIngress) {
      this.failIngress = false;
      throw new Error("Fixture ledger is unavailable");
    }
    return ScannerContainer.prototype.publicIngressStatus.call(this as unknown as ScannerContainer, input);
  }

  peekPublicScanRateLimit(input: PublicScanRateLimitCharge) {
    this.peeks++;
    return ScannerContainer.prototype.peekPublicScanRateLimit.call(this as unknown as ScannerContainer, input);
  }

  investigationQuota(input: PublicScanRateLimitCharge, consume: boolean) {
    return ScannerContainer.prototype.investigationQuota.call(this as unknown as ScannerContainer, input, consume);
  }

  releaseBusyInvestigation(charge: Parameters<ScannerContainer["releaseBusyInvestigation"]>[0]) {
    return ScannerContainer.prototype.releaseBusyInvestigation.call(this as unknown as ScannerContainer, charge);
  }

  investigationPublicKey() {
    return ScannerContainer.prototype.investigationPublicKey.call(this as unknown as ScannerContainer);
  }

  private claimsSubmitted = 0;
  private studiesReturned = 0;

  signingState() {
    return { claims: this.claimsSubmitted, studies: this.studiesReturned };
  }

  signInvestigation(claim: Claim) {
    this.claimsSubmitted++;
    return ScannerContainer.prototype.signInvestigation.call(this as unknown as ScannerContainer, claim);
  }

  registerScanJob() {}

  override async fetch(request: Request): Promise<Response> {
    this.forwarded.push({
      path: new URL(request.url).pathname,
      forwardedFor: request.headers.get("x-forwarded-for"),
      realIp: request.headers.get("x-real-ip")
    });
    const route = new URL(request.url).pathname;
    if (route === "/api/v3/scan" && request.headers.has("x-harness-wait-for-abort")) {
      this.pending = "pending";
      await new Promise<void>(resolve => {
        const timer = setTimeout(() => { this.pending = "expired"; resolve(); }, 25_000);
        const stop = () => {
          clearTimeout(timer);
          this.pending = "aborted";
          resolve();
        };
        if (request.signal.aborted) stop();
        else request.signal.addEventListener("abort", stop, { once: true });
      });
      return Response.json({ ok: false });
    }
    if (route === "/api/health") {
      return Response.json({
        ok: true, status: "ok", scansAvailable: true, checks: { v3Readiness: "ready" }, capabilities: {}, warnings: [],
        authenticated: this.accessKeyRequired,
        workerDeployment: "b".repeat(40), workerBundleSha256: "c".repeat(64)
      });
    }
    if (route === INVESTIGATION_PATH && request.method === "POST") {
      const intent = readIntent(await request.clone().json());
      if (intent.origin === "https://occupied.example.org" || intent.origin === "https://uncertain.example.org") {
        const marker = "x-sbl-investigation-refused-before-start";
        const headers = new Headers({ "retry-after": "30" });
        if (intent.origin === "https://occupied.example.org") headers.set(marker, "scanner-busy");
        else if (request.headers.has(marker)) headers.set(marker, request.headers.get(marker)!);
        return Response.json({ ok: false, cause: "scanner-busy" }, { status: 503, headers });
      }
      if (intent.version !== LEGACY_VERSION) {
        if (request.headers.get(ADMISSION_BUILD_HEADER) !== "1".repeat(40)) {
          throw new Error("The Worker did not supply its build");
        }
        if (intent.origin === "https://rolling.example.org") {
          return new Response(null, { status: 503, headers: {
            "x-sbl-investigation-refused-before-start": "build-mismatch", "retry-after": "30"
          } });
        }
        // Simulate a container returning an internally consistent study
        // with the wrong scope. Only the edge has the original admission.
        this.studiesReturned++;
        const returned = intent.origin === "https://mismatch.example.org" ? { ...intent, markers: !intent.markers } : intent;
        return investigationStream(returned, request.signal, async (input, _, announce, record) => {
          const step = { phase: "discovery", document: "entry", variant: "default", role: "page", round: 1, number: 1 } as const;
          const visit = blankVisit("entry", { page: 1, role: "page" }, true, hasReview(intent.version), hasLocation(intent.version));
          visit.observed.gaps.push("navigation");
          const file = seal({ intent: input, startedAt: new Date().toISOString(), chromium: "150.0.0.0",
            ...(hasLocation(input.version) ? { location: { placement: null, before: null, after: null } } : {}),
            elapsed: 90, origin: input.origin, discovery: [{ path: "/", visit }], profiles: [], related: null, stop: "entry-unavailable" });
          announce(step);
          record(step, makeCapture(file.evidence, step));
          return input.origin === "https://different-record.example.org" ? { ...file, sha256: "0".repeat(64) } : file;
        }, () => {}, intent.origin === "https://old-build.example.org" ? "2".repeat(40) : "1".repeat(40));
      }
    }
    if (route === INVESTIGATION_PATH || route === "/__harness/fallback") {
      return Response.json({
        path: route,
        marker: request.headers.get(ADMISSION_HEADER),
        build: request.headers.get(ADMISSION_BUILD_HEADER),
        noSecrets: !request.headers.has("cf-turnstile-response") && !request.headers.has("cookie") &&
          !(await request.text()).includes("turnstileToken")
      });
    }
    const sequence = this.forwarded.length.toString(16).padStart(31, "0");
    const reportId = `20260101-b${sequence}`;
    return Response.json(
      { ok: true, reportId, sharePath: `/v3/reports/${reportId}`, apiPath: `/api/v3/reports/${reportId}` },
      { status: 200 }
    );
  }

  harnessState() {
    const sql = this.ctx.storage.sql;
    const ledger = sql.exec("SELECT name FROM sqlite_master WHERE name = 'public_scan_rate_limits'").toArray();
    // One row per client and minute window: the tokens that client was charged.
    const clientMinuteCharges = ledger.length === 0
      ? []
      : sql
          .exec<{ used: number }>("SELECT used FROM public_scan_rate_limits WHERE bucket LIKE 'minute/%' ORDER BY used")
          .toArray()
          .map((row) => row.used);
    return { forwarded: this.forwarded, clientMinuteCharges };
  }
}

// Miniflare, like Cloudflare, always supplies cf-connecting-ip. A request
// carrying this header reaches the Worker without one, which is the only way
// to show what the Worker does when its edge named no client.
const NO_CLIENT_ADDRESS_HEADER = "x-harness-no-client-address";
// A request carrying this header reaches a Worker configured with an operator
// access key, so the token-gated branch of the scan gate can be driven too.
const OPERATOR_KEY_HEADER = "x-harness-operator-key";
const HARNESS_OPERATOR_KEY = "harness-operator-key-0123456789abcdef";

export default {
  async fetch(incoming: Request, env: Record<string, unknown>, ctx: ExecutionContext) {
    const scanner = env.SCANNER as DurableObjectNamespace<ScanAdmissionPathHarness>;
    if (new URL(incoming.url).pathname === "/__harness/old-container") {
      const stub = scanner.get(scanner.idFromName("cf-singleton-container"));
      await stub.setAccessKeyRequired(incoming.method === "POST");
      return new Response(null, { status: 204 });
    }
    if (new URL(incoming.url).pathname === "/__harness/ingress") {
      const stub = scanner.get(scanner.idFromName("cf-singleton-container"));
      return Response.json(await stub.ingressState(incoming.method === "POST"));
    }
    if (new URL(incoming.url).pathname === "/__harness/signing") {
      return Response.json(await scanner.get(scanner.idFromName("cf-singleton-container")).signingState());
    }
    if (new URL(incoming.url).pathname === "/__harness/cancellation") {
      return Response.json(await scanner.get(scanner.idFromName("cf-singleton-container")).cancellationState());
    }
    if (new URL(incoming.url).pathname === "/__harness/state") {
      // getContainer's default instance name.
      return Response.json(await scanner.get(scanner.idFromName("cf-singleton-container")).harnessState());
    }
    const headers = new Headers(incoming.headers);
    if (headers.has(NO_CLIENT_ADDRESS_HEADER)) headers.delete("cf-connecting-ip");
    headers.delete(NO_CLIENT_ADDRESS_HEADER);
    const operatorKey = headers.has(OPERATOR_KEY_HEADER);
    headers.delete(OPERATOR_KEY_HEADER);
    const configuration = headers.get("x-harness-scan-config");
    headers.delete("x-harness-scan-config");
    const request = new Request(incoming, { headers });
    return worker.fetch(request, {
      SCANNER: env.SCANNER,
      SITE_BEHAVIOR_LAB_WORKER_BUILD_COMMIT: env.SITE_BEHAVIOR_LAB_WORKER_BUILD_COMMIT,
      SITE_BEHAVIOR_LAB_WORKER_BUNDLE_SHA256: env.SITE_BEHAVIOR_LAB_WORKER_BUNDLE_SHA256,
      SITE_BEHAVIOR_LAB_ALLOWED_ORIGIN: "https://sitebehavior.org",
      SITE_BEHAVIOR_LAB_DURABLE_JOBS: configuration === "retired-jobs" ? "invalid" : undefined,
      SITE_BEHAVIOR_LAB_ALLOW_UNAUTHENTICATED_SCANS: configuration === "closed" ? "0" : "1",
      SITE_BEHAVIOR_LAB_PUBLIC_SCAN_RATE_LIMIT_PER_MINUTE: "6",
      SITE_BEHAVIOR_LAB_PUBLIC_SCAN_RATE_LIMIT_PER_DAY: "120",
      TURNSTILE_SECRET_KEY: configuration === "no-secret" ? undefined : "fixture-secret-answered-by-the-test",
      ...(operatorKey ? { SITE_BEHAVIOR_LAB_SCAN_ACCESS_TOKEN: HARNESS_OPERATOR_KEY } : {})
    } as Parameters<typeof worker.fetch>[1], ctx);
  }
};

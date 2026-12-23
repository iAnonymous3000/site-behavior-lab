import assert from "node:assert/strict";
import { test } from "node:test";
import {
  deriveScanRuntimePolicy, fetchRuntimeScannerHealth, friendlyScanError,
  liveScannerStatusLabel, scannerStatusText, ScanRequestError
} from "./scan-client-orchestration";
import { ClientFetchTimeoutError, ClientInvalidJsonError, ClientResponseTooLargeError } from "./client-fetch-policy";
import { BROWSER_V3_LIVE_SCAN_ENVELOPE_MAX_BYTES } from "./report-resource-limits";
import { PublicUrlDnsTimeoutError, PublicUrlDnsUnavailableError } from "./url-safety";
import { submitV3Visit } from "./v3/client-scan";
import { buildV3ScanBody } from "./v3/client-urls";

const body = buildV3ScanBody({ url: "https://example.com/", device: "desktop", region: "auto", comparisons: [] });
const options = { body, resolveApiUrl: (path: string) => "https://scanner.example" + path };
const NO_ANSWER_REQUEST_UNKNOWN =
  "The scanner did not return an answer. A visit may already have run. Starting again makes a new visit.";
const UNSENDABLE_KEY = "The access key holds a character a request cannot carry, so nothing was sent. Enter the key again.";

test("scanner health is validated and every unresolved or failed posture stays fail closed", async () => {
  const invalid = await fetchRuntimeScannerHealth({
    fetcher: async () => Response.json({ ok: true, capabilities: { gpcComparison: "yes" } }),
    resolveApiUrl: (path) => `https://scanner.example${path}`
  });
  assert.deepEqual(invalid, {
    health: null,
    error: "Public scanner status is unavailable. Try again shortly."
  });

  const unavailable = await fetchRuntimeScannerHealth({
    fetcher: async () => Response.json({ ok: false, error: "Durable coordinator unavailable." }),
    resolveApiUrl: (path) => path
  });
  assert.deepEqual(unavailable, { health: null, error: "Durable coordinator unavailable." });

  const unresolved = deriveScanRuntimePolicy({
    liveScanEnabled: true,
    staticExport: true,
    staticLiveScanEnabled: true,
    openAccessBuild: false,
    reportPage: false,
    turnstileSiteKeyConfigured: true,
    turnstileToken: "",
    health: null,
    healthError: null
  });
  assert.equal(unresolved.awaitingScannerHealth, true);
  assert.equal(unresolved.scanBlocked, true);

  const failed = deriveScanRuntimePolicy({
    liveScanEnabled: true,
    staticExport: true,
    staticLiveScanEnabled: true,
    openAccessBuild: false,
    reportPage: false,
    turnstileSiteKeyConfigured: true,
    turnstileToken: "",
    health: null,
    healthError: unavailable.error
  });
  assert.equal(failed.awaitingScannerHealth, false);
  assert.equal(failed.scannerUnavailable, true);
  assert.equal(failed.scanBlocked, true);

  const timedOut = await fetchRuntimeScannerHealth({
    fetcher: async () => new Promise<Response>(() => undefined),
    resolveApiUrl: (path) => path,
    timeoutMs: 5
  });
  assert.deepEqual(timedOut, {
    health: null,
    error: "Public scanner status is unavailable. Try again shortly."
  });
  assert.equal(
    liveScannerStatusLabel({
      liveScanEnabled: true,
      staticExport: false,
      health: null,
      error: timedOut.error
    }),
    "Offline"
  );
});

test("runtime policy trusts advertised capabilities and blocks until required Turnstile completes", () => {
  const policy = deriveScanRuntimePolicy({
    liveScanEnabled: true,
    staticExport: true,
    staticLiveScanEnabled: true,
    openAccessBuild: false,
    reportPage: false,
    turnstileSiteKeyConfigured: true,
    turnstileToken: "",
    health: {
      ok: true,
      status: "ok",
      authenticated: true,
      openAccess: false,
      turnstile: true,
      scansAvailable: true,
      capabilities: { gpcComparison: true, scheduledRescans: true, savedReportPages: false }
    },
    healthError: null
  });

  assert.equal(policy.gpcComparisonEnabled, true);
  assert.equal(policy.shieldsComparisonEnabled, false);
  assert.equal(policy.scannerRequiresAccessKey, true);
  assert.equal(policy.turnstileRequired, true);
  assert.equal(policy.awaitingTurnstile, true);
  assert.equal(policy.scanBlocked, true);
  assert.equal(policy.liveApiServesReportPages, false);

  const dynamicResolvedFalse = deriveScanRuntimePolicy({
    liveScanEnabled: true,
    staticExport: false,
    staticLiveScanEnabled: false,
    openAccessBuild: true,
    reportPage: false,
    turnstileSiteKeyConfigured: false,
    turnstileToken: "",
    health: {
      ok: true,
      status: "ok",
      openAccess: true,
      turnstile: false,
      scansAvailable: true,
      capabilities: { gpcComparison: true, shieldsComparison: false, consentComparison: false }
    },
    healthError: null
  });
  assert.equal(dynamicResolvedFalse.gpcComparisonEnabled, true);
  assert.equal(dynamicResolvedFalse.shieldsComparisonEnabled, false);
});

test("health advertising a former feature cannot reopen it", () => {
  const health = {
    ok: true, scansAvailable: true, openAccess: true,
    capabilities: { consentComparison: true, scheduledRescans: true },
    checks: { durableJobs: { requested: true, enabled: true, readiness: "ready" as const } }
  };
  const policy = deriveScanRuntimePolicy({
    liveScanEnabled: true, staticExport: true, staticLiveScanEnabled: true, openAccessBuild: true,
    reportPage: false, turnstileSiteKeyConfigured: false, turnstileToken: "", healthError: null, health
  });
  for (const key of ["consentComparisonEnabled", "durableAdmissionEnabled", "scheduledRescansEnabled"]) {
    assert.equal(Object.hasOwn(policy, key), false);
  }
  assert.doesNotMatch(scannerStatusText(health, null), /consent|schedule|durable/i);
});

test("resolved gated health overrides an open-access build hint", () => {
  const policy = deriveScanRuntimePolicy({
    liveScanEnabled: true,
    staticExport: true,
    staticLiveScanEnabled: true,
    openAccessBuild: true,
    reportPage: false,
    turnstileSiteKeyConfigured: false,
    turnstileToken: "",
    health: {
      ok: true,
      status: "ok",
      authenticated: true,
      openAccess: false,
      turnstile: false,
      scansAvailable: true
    },
    healthError: null
  });

  assert.equal(policy.openAccessScanner, false);
  assert.equal(policy.scannerRequiresAccessKey, true);
});

test("both forms use one credential-free bounded health read, even on invalid and oversized answers", async () => {
  for (const response of [
    new Response('{"ok":false,"ok":true,"scansAvailable":true}'),
    new Response(" ".repeat(64 * 1024) + '{"ok":true,"scansAvailable":true}'),
    Response.json({ ok: true, scansAvailable: true }, { status: 503 }),
    Response.json({ ok: true }),
    Response.json({ ok: true, status: "error", scansAvailable: true }),
    Response.json({ ok: true, scansAvailable: true, capabilities: { singleScan: false } }),
    ...["openAccess", "turnstile", "authenticated"].map(key =>
      Response.json({ ok: true, scansAvailable: true, [key]: "false" }))
  ]) {
    const calls: { url: string; init: RequestInit }[] = [];
    const result = await fetchRuntimeScannerHealth({
      resolveApiUrl: options.resolveApiUrl,
      fetcher: async (url, init) => {
        calls.push({ url, init });
        return response;
      }
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://scanner.example/api/health");
    assert.equal(calls[0].init.credentials, "omit");
    assert.equal(calls[0].init.redirect, "error");
    assert.equal(calls[0].init.headers, undefined);
    assert.equal(result.health, null);
    assert.match(result.error ?? "", /unavailable/);
  }
});

test("the status label and submit button require affirmative readiness", async () => {
  for (const scansAvailable of [undefined, false, true]) {
    const health = { ok: true, status: "ok" as const, scansAvailable,
      liveScan: { receiptVersion: 1, scannerVersion: "sbl-v3.23.0" } };
    const inputs = { liveScanEnabled: true, staticExport: false, health };
    const policy = deriveScanRuntimePolicy({
      ...inputs, staticLiveScanEnabled: false, openAccessBuild: true, reportPage: false,
      turnstileSiteKeyConfigured: true, turnstileToken: "", healthError: null
    });
    assert.equal(policy.scanBlocked, scansAvailable !== true);
    assert.equal(liveScannerStatusLabel({ ...inputs, error: null }), scansAvailable ? "Live" : "Offline");
    assert.equal(scannerStatusText(health, null).includes("unavailable"), scansAvailable !== true);
    if (scansAvailable !== undefined) {
      const result = await fetchRuntimeScannerHealth({
        resolveApiUrl: options.resolveApiUrl, fetcher: async () => Response.json(health)
      });
      assert.deepEqual(result.health, health);
    }
  }
});

test("an older accepted-job answer cannot trigger polling, retries or a recovery write", async () => {
  const calls: string[] = [];
  const prior = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  const writes: unknown[] = [];
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: { setItem: (...values: unknown[]) => writes.push(values) } });
  try {
    await assert.rejects(submitV3Visit({ ...options, accessToken: "operator-fixture", fetcher: async (url, init) => {
      calls.push(url);
      assert.equal(init.method, "POST");
      assert.equal(init.credentials, "omit");
      assert.equal(init.redirect, "error");
      assert.equal(new Headers(init.headers).get("x-site-behavior-lab-access-token"), "operator-fixture");
      assert.equal(new Headers(init.headers).get("authorization"), null);
      assert.doesNotMatch(String(init.body), /operator-fixture|admission|recovery|jobId/);
      return Response.json({ ok: true, jobId: "old", statusPath: "/api/scans/old" }, { status: 202 });
    } }), /unexpected v3 scan response/);
    assert.deepEqual(calls, ["https://scanner.example/api/v3/scan"]);
    assert.deepEqual(writes, []);
  } finally {
    if (prior) Object.defineProperty(globalThis, "sessionStorage", prior);
    else Reflect.deleteProperty(globalThis, "sessionStorage");
  }
});

test("the live scan bounds stalled headers, stalled bodies and responses beyond the v3 ceiling", async () => {
  await assert.rejects(submitV3Visit({
    ...options, responseConnectTimeoutMs: 10, fetcher: async () => new Promise<Response>(() => {})
  }), (error: unknown) => error instanceof ClientFetchTimeoutError && error.phase === "connect");
  await assert.rejects(submitV3Visit({
    ...options, responseOperationTimeoutMs: 10,
    fetcher: async () => new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array([123])); } }))
  }), (error: unknown) => error instanceof ClientFetchTimeoutError && error.phase === "operation" &&
    /visit may already have run.*new visit/i.test(friendlyScanError(error, true)));
  await assert.rejects(submitV3Visit({
    ...options, fetcher: async () => new Response("{}", { headers: { "content-length": String(BROWSER_V3_LIVE_SCAN_ENVELOPE_MAX_BYTES + 1) } })
  }), ClientResponseTooLargeError);
  await assert.rejects(submitV3Visit({
    ...options, fetcher: async () => new Response(new ReadableStream({ start(controller) {
      controller.error(new TypeError("private response details"));
    } }))
  }), { message: "The scanner reply was interrupted. A visit may already have run. Starting again makes a new visit." });
  await assert.rejects(submitV3Visit({
    ...options, fetcher: async () => new Response('{"ok":true,"ok":false}')
  }), ClientInvalidJsonError);
});

test("the current submission distinguishes a lost response, unreadable error and unsendable key", async () => {
  await assert.rejects(submitV3Visit({
    ...options, fetcher: async () => { throw new TypeError("Failed to fetch"); }
  }), { message: NO_ANSWER_REQUEST_UNKNOWN });
  for (const status of [400, 503]) {
    await assert.rejects(submitV3Visit({
      ...options, fetcher: async () => new Response("<html></html>", { status })
    }), { message: `The scanner answered HTTP ${status} without a readable reason.` +
      (status === 503 ? " A visit may already have run. Starting again makes a new visit." : "") });
  }
  for (const accessToken of ["key\u200b", "first\nsecond"]) {
    await assert.rejects(submitV3Visit({
      ...options, accessToken, fetcher: async () => assert.fail("invalid key reached the network")
    }), { message: UNSENDABLE_KEY });
  }
});

test("a scanner quota refusal renders the declared cause with the server's wait", async () => {
  const submitWith = async (status: number, body: Record<string, unknown>): Promise<unknown> => {
    try {
      await submitV3Visit({ ...options, fetcher: async () => Response.json(body, { status }) });
    } catch (caught) {
      return caught;
    }
    return assert.fail("a refusal must reject");
  };

  // A day window can refuse for hours, and the quota store cannot say whose
  // usage fired. The notice states the producer's wait and blames nobody.
  const quota = await submitWith(429, {
    ok: false,
    error: "Too many public scans. Try again in about 2 hours.",
    cause: "request-limit",
    retryAfterSeconds: 5_400
  });
  assert.ok(quota instanceof ScanRequestError);
  assert.equal(quota.retryAfterSeconds, 5_400);
  assert.equal(
    friendlyScanError(quota, false),
    "The scanner has reached a request limit, so it held this scan back. This has nothing to do with the address you gave it. Try again in about 2 hours."
  );

  // A producer that sends the cause without a wait gets a fixed action that
  // cannot be false, whatever window fired.
  const noWait = await submitWith(429, {
    ok: false,
    error: "Too many scan requests. Try again shortly.",
    cause: "request-limit"
  });
  assert.equal(
    friendlyScanError(noWait, false),
    "The scanner has reached a request limit, so it held this scan back. This has nothing to do with the address you gave it. Try again later."
  );

  // A producer that predates the cause, and a duplicate still in flight, stay
  // verbatim: neither declares a quota refusal.
  for (const error of [
    "Too many public scans. Try again in about 40 seconds.",
    "This scan request is already being prepared. Try again in about 5 seconds."
  ]) {
    assert.equal(friendlyScanError(await submitWith(429, { ok: false, error }), false), error);
  }
});

test("an exception the browser or the bundler worded never reaches the reader as it is", () => {
  const pageFault = "This page hit an unexpected error while handling the scan.";
  const chunk = new Error("Loading chunk 4821 failed. (error: https://example.org/_next/static/chunks/4821.js)");
  chunk.name = "ChunkLoadError";
  for (const exception of [
    new TypeError("Cannot read properties of undefined (reading 'share')"),
    new RangeError("Maximum call stack size exceeded"),
    new DOMException("Failed to execute 'setItem' on 'Storage': Setting the value exceeded the quota.", "QuotaExceededError"),
    chunk,
    { message: "not an error at all" },
    null
  ]) {
    assert.equal(friendlyScanError(exception, true), pageFault);
  }
  // Sentences this client or the scanner wrote still arrive whole.
  assert.equal(friendlyScanError(new Error("The scan status could not be read (HTTP 200)."), true), "The scan status could not be read (HTTP 200).");
  assert.equal(friendlyScanError("The scanner's own sentence.", true), "The scanner's own sentence.");
  assert.equal(
    friendlyScanError(new ClientFetchTimeoutError("connect", 10_000, "The scan status"), true),
    "The scan status did not respond within 10 seconds."
  );
});

test("friendly scan errors explain a DECLARED cause and never infer one", () => {
  // This test used to assert the opposite, and in doing so it codified the
  // defect: it required that any message containing "private address" render
  // "only visits public web pages". That is precisely how "Durable scan
  // admission must use the private coordinator" told a visitor their public URL
  // was a private-network address. The guarantee worth keeping from the old
  // version is the last one -- an unexplained failure reaches the reader as the
  // server's own words -- and it is kept below.
  assert.match(
    friendlyScanError(new ScanRequestError("x", "page-load-timeout"), false),
    /didn't finish loading/
  );
  assert.match(
    friendlyScanError(new ScanRequestError("x", "private-target"), false),
    /only visits public web pages/
  );
  assert.match(
    friendlyScanError(new ScanRequestError("x", "access-key-required"), false),
    /access key/
  );
  assert.match(
    friendlyScanError(new ScanRequestError("x", "access-key-required"), true),
    /rejected the request as unauthorized/
  );

  // Undeclared: verbatim, with nothing added.
  assert.equal(
    friendlyScanError(new Error("specific upstream failure"), false),
    "specific upstream failure"
  );

  // The anti-regression that matters. A server message merely CONTAINING a
  // keyword must no longer be routed by it.
  assert.equal(
    friendlyScanError(new Error("Durable scan admission must use the private coordinator."), false),
    "Durable scan admission must use the private coordinator."
  );
  assert.equal(
    friendlyScanError(new Error("This activation has the wrong lease token."), false),
    "This activation has the wrong lease token."
  );
});

test("a scanner-side verification outage is never rewritten as a bad address", () => {
  // This layer classifies by substring, so a server message and this mapping are
  // coupled with nothing between them. A resolver that never answered proves
  // nothing about the target, and both of the rewrites below would blame it:
  // one tells the visitor the address cannot be scanned, the other tells them
  // the site is down. The honest sentence must survive to the reader intact.
  for (const message of [
    new PublicUrlDnsUnavailableError("EAI_AGAIN").message,
    new PublicUrlDnsUnavailableError(null).message,
    new PublicUrlDnsTimeoutError(5_000).message
  ]) {
    const friendly = friendlyScanError(message, true);
    assert.doesNotMatch(friendly, /only visits public web pages/, message);
    assert.doesNotMatch(friendly, /site may be down/, message);
    assert.equal(friendly, message, "the scanner's own honest sentence must reach the reader");
  }
  // The lookup timeout now declares its cause, and a declared cause renders
  // the notice instead of the server's sentence. The notice is held to the
  // same rule: it blames neither the address nor the site.
  const timeout = new PublicUrlDnsTimeoutError(5_000);
  const declared = friendlyScanError(new ScanRequestError(timeout.message, timeout.failureCause), true);
  assert.notEqual(declared, timeout.message, "the declared cause must reach the notice");
  assert.doesNotMatch(declared, /only visits public web pages/);
  assert.doesNotMatch(declared, /site may be down/);
  assert.match(declared, /took too long/);
});

test("a page with an incompatible scanner withholds new visits until a compatible health check", async () => {
  const health = (liveScan: unknown) => fetchRuntimeScannerHealth({
    resolveApiUrl: path => path,
    fetcher: async () => Response.json({ ok: true, scansAvailable: true, liveScan })
  });
  for (const offer of [undefined, { receiptVersion: 2, scannerVersion: "sbl-v3.23.0" },
    { receiptVersion: 1, scannerVersion: "sbl-v3.22.0" }, { receiptVersion: 1, scannerVersion: "sbl-v2.23.0" }]) {
    const result = await health(offer);
    assert.equal(result.health, null);
    assert.match(result.error!, /Refresh the page/);
  }
  const next = { receiptVersion: 1, scannerVersion: "sbl-v3.24.1" };
  assert.deepEqual((await health(next)).health?.liveScan, next);
});

test("missing viewer code and canceled preparation cannot spend a visit", async () => {
  let submissions = 0;
  const fetcher = async () => { submissions++; return Response.json({}); };
  await assert.rejects(submitV3Visit({ ...options, fetcher, prepareViewer: async () => {
    throw new Error("untrusted module detail");
  }}), /No visit was requested/);
  const controller = new AbortController();
  const viewer = Promise.withResolvers<void>();
  const pending = submitV3Visit({ ...options, fetcher, signal: controller.signal, prepareViewer: () => viewer.promise });
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  viewer.resolve();
  await Promise.resolve();
  assert.equal(submissions, 0);
});

test("the shared health check stops both forms before a visit the browser cannot verify", async (t) => {
  const now = Date.parse("2026-12-20T12:00:00Z");
  t.mock.method(Date, "now", () => now);
  for (const offset of [-300_000, -60_001, -60_000, 0, 60_000, 60_001, 300_000]) {
    const timestamp = new Date(now + offset).toISOString();
    const result = await fetchRuntimeScannerHealth({
      resolveApiUrl: options.resolveApiUrl, fetcher: async () => Response.json({
        ok: true, scansAvailable: true, timestamp, liveScan: { receiptVersion: 1, scannerVersion: "sbl-v3.23.0" }
      })
    });
    if (Math.abs(offset) <= 60_000) {
      assert.equal(result.health?.timestamp, timestamp);
      assert.equal(result.error, null);
    } else {
      assert.equal(result.health, null);
      assert.match(result.error ?? "", /date and time.*No visit started/);
      assert.equal(liveScannerStatusLabel({ ...result, liveScanEnabled: true, staticExport: false }), "Check time");
    }
  }
});

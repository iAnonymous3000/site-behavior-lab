import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { execFileSync } from "node:child_process";
import {
  ADMISSION_ATTEMPT_MAX_STORED_ROWS,
  chargeAdmissionAttempt,
  isAdmissionAttempt
} from "./admission-attempt-limit";
import type { DurableScanJobStoreSql } from "./durable-scan-job-store";
import { scanTokenCost } from "./edge-scan-gate";
import { parsePublicReportReadPath, refusePublicReportRouteMethod } from "./report-read-edge";
import {
  buildV3ScanBody,
  buildV3ScanHeaders,
  parseV3ScannerHealth,
  resolveV3ApiUrl,
  resolveV3DynamicPageUrl,
  resolveV3StaticPageUrl
} from "./v3/client-urls";
import { evaluateFailOnRulesV3, verifyReportV3Json } from "./v3/cli/formatters";
import { runSblCli } from "./v3/cli/index";
import { reportToSarifV3 } from "./v3/cli/sarif";
import { rootInitiatorDomainV3 } from "./v3/dev-mode";
import { renderHtmlToPdfLocallyV3, renderReportV3Pdf, renderReportV3PrintHtml } from "./v3/pdf/browser-rendering-pdf";
import { decodeBeaconRequestV3, parseGoogleConsentMode, summarizeBeaconEventsV3 } from "./v3/probes/beacons";
import { CMP_RULES_V3 } from "./v3/probes/consent-probe";
import { analyzeFingerprintTelemetryV3 } from "./v3/probes/fingerprint-probe";
import { buildSentinelEncodingsV3, detectKeystrokeLeaksV3 } from "./v3/probes/keystroke-probe";
import { analyzePolicyTextV3, policyPassages } from "./v3/probes/policy-probe";
import { assertNoUnredactedSecretsV3, redactScanReportV3, redactUrlV3, reportV3Digest, storedReportV3Digest } from "./v3/redaction";
import {
  hydrateV3SeedCorpus,
  loadServableReportV3,
  persistFreshReportV3,
  resolveRegionalUpstreamsFromEnv,
  resolveV3DataDir
} from "./v3/runtime/store-context";
import { dispatchScanV3, verifyWorkerDispatchSignatureV3 } from "./v3/runtime/worker-dispatch";
import { SCANNER_V3_VERSION } from "./v3/scanner";
import { buildArmSummaryV3 } from "./v3/scanner/summary";
import { validateScanReportV3, type ScanReportV3 } from "./v3/schema";
import {
  createFsBlobStoreV3,
  createLayeredBlobStoreV3,
  createReadOnlySeedBlobStoreV3,
  createS3R2BlobStoreV3,
  readSharedSeedWatermarkV3,
  reportBlobKeyV3,
  reportDigestBlobKeyV3,
  reportPdfBlobKeyV3,
  saveReportV3,
  type BlobStoreV3
} from "./v3/storage/blob-store";
import { openNodeSqliteReportIndex } from "./v3/storage/report-index";
import { makeRecordedVisitV3, makeSyntheticReportV3 } from "./v3-test-fixtures";
import { validateReportEvidenceV3 } from "./v3/summary-evidence";
import { loadTsxModule } from "./v3-test-render";

function minimalReport(id: string, domain: string): ScanReportV3 {
  return {
    schemaVersion: 3,
    reportId: id,
    scannedAt: "2026-11-25T15:00:00.000Z",
    targetUrl: `https://${domain}/`,
    finalUrl: `https://${domain}/`,
    canonicalDomain: domain,
    provenance: {
      schemaVersion: 3,
      scannerVersion: SCANNER_V3_VERSION,
      buildCommit: "d".repeat(40),
      engineVersions: {
        chromium: "159.0",
        playwright: "1.65.1",
        adblockRust: "0.12.5",
        filterListsDigest: "a".repeat(64),
        entityCatalogDigest: "def"
      },
      egressRegion: "us-east",
      locale: "en-US",
      timezone: "America/New_York",
      acquisition: "cli"
    },
    leadArm: {
      armId: "baseline",
      label: "Baseline",
      conditions: {
        device: "desktop",
        gpcEnabled: false,
        shieldsMode: "off",
        consentMode: "observe",
        scrollCheck: true,
        activeInputProbe: true,
        policyCheck: true
      },
      finalUrl: `https://${domain}/`,
      httpStatus: 200,
      loadOutcome: "ok",
      durationMs: 1000,
      phases: [{ name: "passive-load", startedAtMs: 0, endedAtMs: 1000, status: "completed" }],
      probes: {
        network: { status: "complete" },
        websockets: { status: "complete" },
        serviceWorkers: { status: "complete" },
        cookies: { status: "complete" },
        storage: { status: "complete" },
        beacons: { status: "complete" },
        cname: { status: "complete" },
        fingerprinting: { status: "complete" },
        keystrokes: { status: "skipped", reason: "no-eligible-input-fields" },
        consent: { status: "complete" },
        policy: { status: "complete" }
      },
      network: [],
      websockets: [],
      serviceWorkers: [],
      cookies: [],
      storage: [],
      beacons: [],
      cnameCloaks: [],
      fingerprinting: [],
      keystrokes: {
        discovery: { limits: [], searchExcluded: 0 },
        fieldsTyped: 0, iframeFieldsTyped: 0, shadowDomFieldsTyped: 0, fieldTypes: [], leaks: []
      },
      consent: {
        mode: "observe",
        banner: {
          detected: false,
          cmp: null,
          hasFirstLayerAccept: false,
          hasFirstLayerReject: false,
          hasSettingsEntry: false
        },
        interaction: { attempted: false, clicked: false, layer: null },
        verification: {
          tcf: { present: false, gdprApplies: null, eventStatus: null, state: "unavailable" },
          gpp: { present: false, applicableSections: [], state: "unavailable" },
          usp: { present: false, optOutSale: null },
          googleConsentMode: [],
          cmpCookies: [],
          consistency: "unavailable"
        }
      },
      policy: null,
      summary: {
        totalRequests: 0,
        thirdPartyRequests: 0,
        thirdPartyDomains: 0,
        trackingRequests: 0,
        shieldsMatchedRequests: 0,
        shieldsBlockedStandard: 0,
        shieldsBlockedAggressive: 0,
        distinctEntities: 0,
        distinctParentOrgs: 0,
        cookiesTotal: 0,
        thirdPartyCookies: 0,
        longLivedCookies: 0,
        partitionedCookies: 0,
        storageKeysTotal: 0,
        websocketsTotal: 0,
        serviceWorkersTotal: 0,
        beaconPlatforms: 0,
        serverSideTaggingEndpoints: 0,
        cnameCloaksCount: 0,
        fingerprintKindsCount: 0,
        keystrokeLeaksCount: 0,
        topEntities: []
      }
    },
    comparisonArms: [],
    comparisons: [],
    highlights: []
  };
}

test("C1/H2: Edge gates decode percent-encoded /api/v3/scan, price v3 comparisons, and meter v3 read/PDF/corpus routes", () => {
  assert.equal(isAdmissionAttempt("POST", "/api/v3/scan"), true);
  assert.equal(isAdmissionAttempt("POST", "/api/v3/scan/"), true);
  assert.equal(isAdmissionAttempt("POST", "/%61pi/v%33/sc%61n"), true);
  assert.equal(isAdmissionAttempt("POST", "/%61pi/v%33/sc%61n/"), true);
  assert.equal(isAdmissionAttempt("POST", "/api/scan"), false);
  assert.equal(isAdmissionAttempt("POST", "/api/scan/"), false);
  assert.equal(isAdmissionAttempt("GET", "/api/scan/admission/"), false);
  assert.equal(isAdmissionAttempt("OPTIONS", "/api/v3/scan"), false);
  assert.equal(isAdmissionAttempt("OPTIONS", "/api/v3/scan/"), false);

  assert.equal(scanTokenCost({ comparisons: ["shields-standard", "gpc"] }), 3);
  assert.equal(scanTokenCost({ comparisons: [] }), 1);

  const reportId = "20261125-0123456789abcdef0123456789abcdef";
  assert.equal(parsePublicReportReadPath("GET", `/api/v3/reports/${reportId}`)?.quota, "report-json-read");
  assert.equal(parsePublicReportReadPath("GET", `/api/v3/reports/${reportId}/pdf`)?.quota, "report-pdf");
  assert.equal(parsePublicReportReadPath("GET", "/api/v3/corpus")?.quota, "report-json-read");
  assert.equal(parsePublicReportReadPath("GET", "/api/v3/watches/diff")?.quota, "report-json-read");
  assert.equal(parsePublicReportReadPath("GET", `/v3/reports/${reportId}`)?.quota, "report-read");
  assert.equal(parsePublicReportReadPath("GET", "/v3/sites/example.com")?.quota, "report-read");
  assert.equal(refusePublicReportRouteMethod("POST", `/v3/reports/${reportId}`), true);
  assert.equal(refusePublicReportRouteMethod("POST", "/api/v3/corpus"), true);
});

test("C2: Address kernel resolves vendored WASM even when process.cwd() is outside the repo", async t => {
  const cwd = await mkdtemp(path.join(tmpdir(), "sbl-kernel-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const resolved = execFileSync(process.execPath, ["-e",
    "process.stdout.write(require(process.argv[1]).resolveDefaultAddressKernelFile())",
    require.resolve("./address-kernel")
  ], { cwd, encoding: "utf8" });
  assert.equal(resolved, path.resolve("lib/trust-kernel-wasm/sbl_trust_kernel_wasm.wasm"));
  assert.ok(readFileSync(resolved).length);
});

test("C3: Redaction blocks raw gcs secrets, %40 emails, JWTs, highlight query leaks, and injected Client Hints", () => {
  // Raw invalid gcs must never persist
  assert.equal(parseGoogleConsentMode(new URLSearchParams("gcs=alice@example.com")), null);
  const validGcm = parseGoogleConsentMode(new URLSearchParams("gcs=G100"));
  assert.equal(validGcm?.gcs, "G100");
  assert.equal(validGcm?.adStorage, "denied");

  // Percent-encoded email, embedded UUID, JWT in path
  for (const address of [
    "https://user:pass@host/a?draft=private#mark", "//host/a?draft=private", "wss://host/#private",
    "https://user:private@node", "https://host/a#private"
  ]) {
    let nested = address;
    for (let depth = 1; depth <= 4; depth++) {
      nested = encodeURIComponent(nested);
      assert.equal(redactUrlV3(`https://app.example/cb/go=${nested}/next`), "https://app.example/cb/[redacted-token]/next");
    }
  }
  for (const address of ["é@shop.example", "user@例子.测试", "a@école.example", "字@shop.example"]) {
    assert.equal(redactUrlV3("https://app.example/u/" + encodeURIComponent(address)), "https://app.example/u/[redacted-email]");
  }
  assert.equal(redactUrlV3("https://app.example/users/alice%40example.com/profile"), "https://app.example/users/[redacted-email]/profile");
  assert.equal(
    redactUrlV3("https://app.example/u/user_123e4567-e89b-12d3-a456-426614174000"),
    "https://app.example/u/[redacted-token]"
  );
  const syntheticJwt = [
    Buffer.from('{"alg":"HS256"}').toString("base64url"),
    Buffer.from('{"sub":"1234567890"}').toString("base64url"),
    Buffer.from("synthetic-test-signature-bytes").toString("base64url")
  ].join(".");
  assert.equal(
    redactUrlV3(`https://app.example/auth/${syntheticJwt}`),
    "https://app.example/auth/[redacted-token]"
  );

  // Highlight with raw policy URL query string is redacted
  const rep = minimalReport("20261125-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "shop.example");
  rep.highlights.push({
    id: "policy-gap",
    severity: "medium",
    category: "policy",
    title: "Policy gap",
    detail: "Unmentioned in https://shop.example/privacy?session=secret123: Meta"
  });
  assert.throws(() => assertNoUnredactedSecretsV3(rep), /unredacted query\/fragment/);
  const cleaned = redactScanReportV3(rep);
  assert.equal(cleaned.highlights[0].detail, "Unmentioned in https://shop.example/privacy: Meta");
  assert.doesNotThrow(() => assertNoUnredactedSecretsV3(cleaned));

  // Client Hints allowlist rejects arbitrary page-injected strings
  const fps = analyzeFingerprintTelemetryV3([
    {
      api: "clientHints.getHighEntropyValues",
      realm: "main",
      scriptDomain: "evil.example",
      detail: { hints: "platformVersion,secret=alice@example.com,arbitraryInjection" }
    },
    // MutationObserver without characterData (e.g. OneTrust/GTM) must NOT fire mutation-observer-replay
    {
      api: "mutationObserver.observe",
      realm: "main",
      scriptDomain: "cdn.cookielaw.org",
      detail: { root: true, subtree: true, attributes: true, childList: true, characterData: false }
    }
  ]);
  const ch = fps.find((f) => f.kind === "client-hints-high-entropy");
  assert.deepEqual(ch?.evidence.requestedHints, ["platformVersion"]);
  assert.equal(fps.some((f) => f.kind === "mutation-observer-replay"), false);
});

test("redaction drops oversized input and complete key material, including secrets adjacent to labels", () => {
  const jwt = "eyJabcdefgh.abcdefghij.abcdefghijkl";
  const huge = "eyJ".repeat(100_000);
  const report = makeSyntheticReportV3();
  const row = report.leadArm.network[0];
  row.method = "PRIVATE_METHOD";
  row.responseHeaders.cacheControl = "-----BEGIN PRIVATE KEY----- test-content -----END PRIVATE KEY-----";
  row.responseHeaders.referrerPolicy = "prefix" + jwt;
  const result = redactScanReportV3(report);
  const { method, responseHeaders } = result.leadArm.network[0];
  assert.equal(method, "OTHER");
  assert.equal(responseHeaders.cacheControl, "[redacted-token]");
  assert.equal(responseHeaders.referrerPolicy, "[redacted-token]");
  assert.deepEqual(redactScanReportV3(result), result);
  const url = "https://shop.example/";
  assert.equal(redactUrlV3(url + "id" + jwt), url + "[redacted-token]");
  assert.equal(redactUrlV3(url + "passage/-----BEGIN%20RSA%20PRIVATE%20KEY-----/test-content"), url + "[redacted-token]");
  assert.equal(redactUrlV3(url + "release-assets/application.js"), url + "release-assets/application.js");
  assert.equal(redactUrlV3(url + "label-" + "a".repeat(24) + "-v1"), url + "[redacted-token]");
  assert.equal(redactUrlV3(url + huge), url + "[truncated]");
  assert.equal(redactUrlV3(url + "p_".repeat(80_000) + "1"), url + "[truncated]");
  row.method = "POST";
  row.responseHeaders.cacheControl = huge;
  const clipped = redactScanReportV3(report).leadArm.network[0];
  assert.equal(clipped.method, "POST");
  assert.equal(clipped.responseHeaders.cacheControl, "[truncated]");
});

test("H1: Rotating single-shot IPv6 flood cannot evict an active high-rate client's admission limit", () => {
  const db = new DatabaseSync(":memory:");
  const sql: DurableScanJobStoreSql = {
    exec<T extends Record<string, ArrayBuffer | string | number | null>>(
      query: string,
      ...bindings: Array<ArrayBuffer | string | number | null>
    ) {
      const stmt = db.prepare(query);
      const vals = bindings.map((v) => (v instanceof ArrayBuffer ? new Uint8Array(v) : v));
      const rows = /^\s*SELECT/.test(query) ? (stmt.all(...vals) as T[]) : [];
      if (!/^\s*SELECT/.test(query)) stmt.run(...vals);
      return { toArray: () => rows };
    }
  };
  const hashOf = (n: number) => n.toString(16).padStart(64, "0");
  try {
    const attacker = hashOf(1);
    for (let i = 0; i < 10; i++) assert.equal(chargeAdmissionAttempt(sql, attacker, 1_000).allowed, true);
    assert.equal(chargeAdmissionAttempt(sql, attacker, 1_001).allowed, false);

    // Flood 5,200 distinct single-shot rotating identities at t=1_002
    for (let ip = 10; ip < 10 + ADMISSION_ATTEMPT_MAX_STORED_ROWS + 200; ip++) {
      assert.equal(chargeAdmissionAttempt(sql, hashOf(ip), 1_002).allowed, true);
    }

    // Attacker #1 MUST STILL BE BLOCKED (not evicted by rotating single-shot noise!)
    assert.equal(chargeAdmissionAttempt(sql, attacker, 1_005).allowed, false);
  } finally {
    db.close();
  }
});

test("H2: renderReportV3Pdf deduplicates concurrent renders via single-flight and rejects invalid non-PDF payloads", async () => {
  const rep = minimalReport("20261125-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "pdf.example");
  let calls = 0;
  let releaseFetch!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseFetch = resolve;
  });
  const pdfBytes = new Uint8Array(Buffer.from("%PDF-1.7\n%ok\n"));
  const slowFetch: typeof fetch = async () => {
    calls += 1;
    await gate;
    return new Response(pdfBytes, { status: 200, headers: { "content-type": "application/pdf" } });
  };
  const pending = Promise.all([
    renderReportV3Pdf(rep, { cloudflareBrowserRendering: { accountId: "a", apiToken: "t" }, fetchImpl: slowFetch }),
    renderReportV3Pdf(rep, { cloudflareBrowserRendering: { accountId: "a", apiToken: "t" }, fetchImpl: slowFetch }),
    renderReportV3Pdf(rep, { cloudflareBrowserRendering: { accountId: "a", apiToken: "t" }, fetchImpl: slowFetch })
  ]);
  await Promise.resolve();
  releaseFetch();
  const results = await pending;
  assert.equal(calls, 1, "Single-flight must coalesce concurrent renders for the same reportId");
  assert.equal(results.length, 3);

  // Reject HTML/JSON masquerading as HTTP 200 PDF
  const badFetch: typeof fetch = async () =>
    new Response(JSON.stringify({ success: false }), { status: 200, headers: { "content-type": "application/json" } });
  await assert.rejects(
    () => renderReportV3Pdf(rep, { cloudflareBrowserRendering: { accountId: "a", apiToken: "t" }, fetchImpl: badFetch }),
    /invalid non-PDF/
  );
});

// A joined local PDF render must not end because one caller left. The fake
// renderer records the signal it was given, rejects when that signal aborts,
// and otherwise settles only when the test says so. No real browser runs.
type FakeLocalPdfCall = {
  signal: AbortSignal | undefined;
  release: (pdf: Uint8Array) => void;
  fail: (error: Error) => void;
};

function fakeLocalPdfRenderer(): {
  calls: FakeLocalPdfCall[];
  render: (html: string, renderOptions?: { signal?: AbortSignal }) => Promise<Uint8Array>;
} {
  const calls: FakeLocalPdfCall[] = [];
  const render = (_html: string, renderOptions?: { signal?: AbortSignal }): Promise<Uint8Array> =>
    new Promise<Uint8Array>((resolve, reject) => {
      const signal = renderOptions?.signal;
      calls.push({ signal, release: resolve, fail: reject });
      signal?.addEventListener("abort", () => reject(new Error("fake renderer: its signal aborted")), { once: true });
    });
  return { calls, render };
}

function memoryPdfStore(): BlobStoreV3 & { binaries: Map<string, Uint8Array> } {
  const binaries = new Map<string, Uint8Array>();
  return {
    binaries,
    putJson: async () => {},
    getJson: async () => null,
    putBinary: async (key, bytes) => {
      binaries.set(key, bytes);
    },
    getBinary: async (key) => binaries.get(key) ?? null,
    delete: async (key) => {
      binaries.delete(key);
    }
  };
}

type PdfCallOutcome =
  | { state: "pending" }
  | { state: "resolved"; value: Awaited<ReturnType<typeof renderReportV3Pdf>> }
  | { state: "rejected"; error: unknown };

/** Track a call's outcome without awaiting it, so a test never hangs on a call that does not settle. */
function observePdfCall(promise: ReturnType<typeof renderReportV3Pdf>): () => PdfCallOutcome {
  let outcome: PdfCallOutcome = { state: "pending" };
  promise.then(
    (value) => {
      outcome = { state: "resolved", value };
    },
    (error: unknown) => {
      outcome = { state: "rejected", error };
    }
  );
  return () => outcome;
}

async function settleTicks(rounds = 20): Promise<void> {
  for (let round = 0; round < rounds; round += 1) await new Promise((resolve) => setImmediate(resolve));
}

async function untilRendererCalls(calls: unknown[], count: number): Promise<void> {
  for (let round = 0; round < 200 && calls.length < count; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/** Options built outside an object literal, so each test states exactly what it passes. */
function localPdfOptions(
  store: BlobStoreV3,
  render: (html: string, renderOptions?: { signal?: AbortSignal }) => Promise<Uint8Array>,
  signal?: AbortSignal,
  renderDeadline?: () => AbortSignal
) {
  const options = { cacheStore: store, localHtmlToPdf: render, signal, renderDeadline };
  return options;
}

const JOINED_PDF_BYTES = new Uint8Array(Buffer.from("%PDF-1.7\n%joined\n"));

test("PDF cache hits name the configured backend only when the source is unambiguous", async () => {
  const report = makeSyntheticReportV3();
  const http = createS3R2BlobStoreV3({
    endpoint: "https://fixture.r2.cloudflarestorage.com", bucket: "fixture", accessKeyId: "test", secretAccessKey: "test",
    fetchImpl: async () => new Response(Uint8Array.from(JOINED_PDF_BYTES))
  });
  const seed = createReadOnlySeedBlobStoreV3("unused", null);
  const memory = memoryPdfStore();
  for (const [store, expected] of [
    [http, "r2-cache"], [createLayeredBlobStoreV3(http, seed), "r2-cache"],
    [createLayeredBlobStoreV3(memory, http), "cache"]
  ] as const) {
    const result = await renderReportV3Pdf(report, { cacheStore: store, onCacheMiss: () => assert.fail("expected a cached PDF") });
    assert.deepEqual(result.pdf, JOINED_PDF_BYTES);
    assert.equal(result.source, expected);
  }
});

test("PDF route reads once per uncontended cache lookup and meters only misses", async () => {
  const report = makeSyntheticReportV3();
  const expectedKey = reportPdfBlobKeyV3(report);
  const expectedHtml = renderReportV3PrintHtml(report, { expiresAt: null });
  const store = memoryPdfStore();
  let reads = 0, charges = 0, renders = 0;
  store.getBinary = async (key) => {
    assert.equal(key, expectedKey);
    reads++;
    return store.binaries.get(key) ?? null;
  };
  const route = loadTsxModule<{
    GET(request: Request, context: { params: Promise<{ id: string }> }): Promise<Response>;
  }>("app/api/v3/reports/[id]/pdf/route.ts", {
    "@/lib/v3/runtime/store-context": {
      getV3RuntimeContext: async () => ({ blobStore: store }),
      loadServableReportV3: async () => ({ report, visibility: "corpus", expiresAt: null }),
      reportResponseCacheControlV3: () => "public, max-age=3600"
    },
    "@/lib/scan-limits": {
      clientKeyFromRequest: () => "local",
      assertReportReadRateLimit() {},
      assertReportPdfRateLimit() { charges++; }
    },
    "@/lib/v3/pdf/browser-rendering-pdf": {
      renderReportV3Pdf,
      renderHtmlToPdfLocallyV3: async (html: string) => {
        assert.equal(html, expectedHtml);
        renders++;
        return JOINED_PDF_BYTES;
      }
    },
    "../../../../cors": { withScanCors: (_request: Request, response: Response) => response }
  });
  const get = () => route.GET(new Request("https://local.invalid/pdf"), { params: Promise.resolve({ id: report.reportId }) });
  assert.equal((await get()).headers.get("x-sbl-pdf-source"), "local-fallback");
  assert.deepEqual({ reads, charges, renders }, { reads: 1, charges: 1, renders: 1 });
  assert.deepEqual(store.binaries.get(expectedKey), JOINED_PDF_BYTES);
  assert.equal((await get()).headers.get("x-sbl-pdf-source"), "cache");
  assert.deepEqual({ reads, charges, renders }, { reads: 2, charges: 1, renders: 1 });
});

test("PDF key and print body use the same snapshot when the caller changes a report during lookup", async () => {
  const report = makeSyntheticReportV3();
  const key = reportPdfBlobKeyV3(report);
  const html = renderReportV3PrintHtml(report);
  const store = memoryPdfStore();
  store.getBinary = async () => {
    report.leadArm.probes.network = { status: "partial", reason: "request-cap-reached", omittedCount: 4 };
    return null;
  };
  await renderReportV3Pdf(report, localPdfOptions(store, async (body) => {
    assert.equal(body, html);
    return JOINED_PDF_BYTES;
  }));
  assert.notEqual(reportPdfBlobKeyV3(report), key);
  assert.deepEqual([...store.binaries.keys()], [key]);
});

test("PDF callers share one delayed miss through the cache fill and pay their own quota", async () => {
  const report = makeSyntheticReportV3();
  const store = memoryPdfStore();
  const delayedMiss = Promise.withResolvers<void>();
  const delayedWrite = Promise.withResolvers<void>();
  let reads = 0, charges = 0, renders = 0, writes = 0;
  store.getBinary = async (key) => {
    reads++;
    const snapshot = store.binaries.get(key) ?? null;
    await delayedMiss.promise;
    return snapshot;
  };
  store.putBinary = async (key, bytes) => {
    writes++;
    await delayedWrite.promise;
    store.binaries.set(key, bytes);
  };
  const render = (signal?: AbortSignal) => renderReportV3Pdf(report, {
    cacheStore: store,
    signal,
    onCacheMiss: () => { charges++; },
    localHtmlToPdf: async () => { renders++; return JOINED_PDF_BYTES; }
  });
  const controller = new AbortController();
  const abandoned = render(controller.signal);
  const first = render();
  const second = render();
  const denied = renderReportV3Pdf(report, { cacheStore: store, onCacheMiss: () => { throw new Error("over quota"); } });
  await settleTicks();
  assert.equal(reads, 1);
  controller.abort();
  await assert.rejects(abandoned, /aborted/);
  delayedMiss.resolve();
  await assert.rejects(denied, /over quota/);
  await settleTicks();
  assert.equal(writes, 1);
  const duringFill = render();
  await settleTicks();
  delayedWrite.resolve();
  for (const result of await Promise.all([first, second, duringFill])) assert.deepEqual(result.pdf, JOINED_PDF_BYTES);
  assert.deepEqual({ reads, charges, renders, writes }, { reads: 1, charges: 3, renders: 1, writes: 1 });
  assert.equal((await render()).source, "cache");
  assert.deepEqual({ reads, charges }, { reads: 2, charges: 3 });
});

test("a PDF caller can rejoin a pending lookup or retry after all prior callers disconnect", async () => {
  const report = makeSyntheticReportV3();
  for (const attempt of [1, 2]) {
    const store = memoryPdfStore();
    const delayed = Promise.withResolvers<void>();
    let reads = 0;
    store.getBinary = async () => {
      if (++reads < attempt) return new Uint8Array([0]);
      await delayed.promise;
      return JOINED_PDF_BYTES;
    };
    const controller = new AbortController();
    const first = renderReportV3Pdf(report, { cacheStore: store, signal: controller.signal });
    await settleTicks();
    assert.equal(reads, attempt);
    controller.abort();
    await assert.rejects(first, /aborted/);
    const replacement = renderReportV3Pdf(report, { cacheStore: store });
    delayed.resolve();
    assert.equal((await replacement).source, "cache");
    assert.equal(reads, attempt);
  }
});

test("a delayed PDF cache retry cannot outlive a competing fill and trigger a second render", async () => {
  const report = makeSyntheticReportV3();
  const store = memoryPdfStore();
  const retry = Promise.withResolvers<void>();
  let reads = 0, renders = 0;
  store.getBinary = async () => {
    if (++reads === 1) return new Uint8Array([0]);
    if (reads === 2) await retry.promise;
    return null;
  };
  const render = () => renderReportV3Pdf(report, {
    cacheStore: store,
    localHtmlToPdf: async () => { renders++; return JOINED_PDF_BYTES; }
  });
  const first = render();
  await settleTicks();
  assert.equal(reads, 2, "the retry is still waiting with a miss");
  const second = render();
  await settleTicks();
  assert.equal(renders, 0, "the second caller joins the pending retry");
  retry.resolve();
  await Promise.all([first, second]);
  assert.deepEqual({ reads, renders }, { reads: 2, renders: 1 });
});

test("PDF fills never cross cache stores or join a transient render", async () => {
  const report = makeSyntheticReportV3();
  const a = memoryPdfStore();
  const b = memoryPdfStore();
  const results = await Promise.all([a, b, undefined].map((cacheStore, i) => renderReportV3Pdf(report, {
    cacheStore,
    localHtmlToPdf: async () => Buffer.from(`%PDF-${i}`)
  })));
  assert.deepEqual(results.map(({ pdf }) => Buffer.from(pdf).toString()), ["%PDF-0", "%PDF-1", "%PDF-2"]);
  const key = reportPdfBlobKeyV3(report);
  assert.deepEqual(a.binaries.get(key), results[0].pdf);
  assert.deepEqual(b.binaries.get(key), results[1].pdf);
});

test("PDF render quota and second cache read failures prevent a blind cache fill", async () => {
  const report = makeSyntheticReportV3();
  const store = memoryPdfStore();
  let reads = 0, charges = 0;
  store.getBinary = async () => {
    if (++reads === 2) return JOINED_PDF_BYTES;
    throw new Error("cache unavailable");
  };
  const options = {
    cacheStore: store,
    onCacheMiss: () => { charges++; },
    localHtmlToPdf: async () => assert.fail("unexpected render")
  };
  assert.equal((await renderReportV3Pdf(report, options)).source, "cache");
  assert.deepEqual({ reads, charges }, { reads: 2, charges: 1 });
  await assert.rejects(renderReportV3Pdf(report, options), /cache unavailable/);
  assert.deepEqual({ reads, charges }, { reads: 4, charges: 2 });
  await assert.rejects(renderReportV3Pdf(report, {
    ...options,
    onCacheMiss: () => { throw new Error("quota exhausted"); }
  }), /quota exhausted/);
  assert.equal(reads, 5);
  assert.equal(store.binaries.size, 0);
});

test("H2 single-flight: a joiner gets the PDF when the first caller disconnects, and the render runs once", async () => {
  const rep = minimalReport(`20261207-${"1".repeat(32)}`, "pdf-join-a.example");
  const store = memoryPdfStore();
  const renderer = fakeLocalPdfRenderer();
  const callerA = new AbortController();
  const callerB = new AbortController();
  const a = observePdfCall(renderReportV3Pdf(rep, localPdfOptions(store, renderer.render, callerA.signal)));
  const b = observePdfCall(renderReportV3Pdf(rep, localPdfOptions(store, renderer.render, callerB.signal)));
  await untilRendererCalls(renderer.calls, 1);
  assert.equal(renderer.calls.length, 1, "the two callers share one render");

  callerA.abort();
  await settleTicks();
  assert.equal(a().state, "rejected", "caller A's own disconnect ends caller A's wait");
  assert.equal(b().state, "pending", "caller B still waits on the shared render");
  const renderSignal = renderer.calls[0].signal;
  assert.ok(renderSignal, "the shared render gets a signal of its own");
  assert.equal(renderSignal.aborted, false, "caller A's disconnect does not abort the shared render");

  renderer.calls[0].release(JOINED_PDF_BYTES);
  await settleTicks();
  const outcomeB = b();
  assert.equal(outcomeB.state, "resolved", "caller B gets the PDF");
  if (outcomeB.state === "resolved") {
    assert.equal(outcomeB.value.source, "local-fallback");
    assert.deepEqual(outcomeB.value.pdf, JOINED_PDF_BYTES);
  }
  assert.equal(renderer.calls.length, 1, "the renderer ran once");
  assert.deepEqual(store.binaries.get(reportPdfBlobKeyV3(rep)), JOINED_PDF_BYTES, "the render filled the cache");

  const later = await renderReportV3Pdf(rep, localPdfOptions(store, renderer.render));
  assert.equal(later.source, "cache");
  assert.equal(renderer.calls.length, 1);
});

test("H2 single-flight: a caller arriving after the first one left joins the running render", async () => {
  const rep = minimalReport(`20261207-${"2".repeat(32)}`, "pdf-join-b.example");
  const store = memoryPdfStore();
  const renderer = fakeLocalPdfRenderer();
  const callerA = new AbortController();
  const callerB = new AbortController();
  const callerC = new AbortController();
  const a = observePdfCall(renderReportV3Pdf(rep, localPdfOptions(store, renderer.render, callerA.signal)));
  const b = observePdfCall(renderReportV3Pdf(rep, localPdfOptions(store, renderer.render, callerB.signal)));
  await untilRendererCalls(renderer.calls, 1);
  callerA.abort();
  await settleTicks();
  assert.equal(a().state, "rejected", "caller A's own disconnect ends caller A's wait");

  const c = observePdfCall(renderReportV3Pdf(rep, localPdfOptions(store, renderer.render, callerC.signal)));
  await settleTicks();
  assert.equal(renderer.calls.length, 1, "caller C joins the running render instead of starting a second one");

  renderer.calls[0].release(JOINED_PDF_BYTES);
  await settleTicks();
  assert.equal(b().state, "resolved");
  assert.equal(c().state, "resolved");
  assert.equal(renderer.calls.length, 1);
});

test("H2 single-flight: a render that passes its own deadline ends every wait and leaves the in-flight map", async () => {
  const rep = minimalReport(`20261207-${"3".repeat(32)}`, "pdf-join-c.example");
  const store = memoryPdfStore();
  const stuck = fakeLocalPdfRenderer();
  // The test stands in for the clock: it ends the render's deadline itself.
  const deadline = new AbortController();
  const renderDeadline = () => deadline.signal;
  const a = observePdfCall(renderReportV3Pdf(rep, localPdfOptions(store, stuck.render, new AbortController().signal, renderDeadline)));
  const b = observePdfCall(renderReportV3Pdf(rep, localPdfOptions(store, stuck.render, new AbortController().signal, renderDeadline)));
  await untilRendererCalls(stuck.calls, 1);
  await settleTicks();
  assert.equal(a().state, "pending", "nothing ends a wait before the deadline");
  deadline.abort();
  await settleTicks();
  assert.equal(a().state, "rejected", "caller A's wait ends at the render's deadline");
  assert.equal(b().state, "rejected", "caller B's wait ends at the render's deadline");
  assert.equal(stuck.calls[0].signal?.aborted, true, "the renderer's signal aborted at the deadline");

  const next = fakeLocalPdfRenderer();
  const d = observePdfCall(renderReportV3Pdf(rep, localPdfOptions(store, next.render)));
  await untilRendererCalls(next.calls, 1);
  assert.equal(next.calls.length, 1, "the settled render left the in-flight map, so a new caller starts a new render");
  next.calls[0].release(JOINED_PDF_BYTES);
  await settleTicks();
  assert.equal(d().state, "resolved");
  assert.equal(stuck.calls.length, 1);
});

test("H2 single-flight: a render that fails after every caller left is not an unhandled rejection", async () => {
  const rep = minimalReport(`20261207-${"4".repeat(32)}`, "pdf-join-d.example");
  const store = memoryPdfStore();
  const renderer = fakeLocalPdfRenderer();
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => {
    unhandled.push(reason);
  };
  process.on("unhandledRejection", onUnhandled);
  try {
    const callerA = new AbortController();
    const callerB = new AbortController();
    const a = observePdfCall(renderReportV3Pdf(rep, localPdfOptions(store, renderer.render, callerA.signal)));
    const b = observePdfCall(renderReportV3Pdf(rep, localPdfOptions(store, renderer.render, callerB.signal)));
    await untilRendererCalls(renderer.calls, 1);
    callerA.abort();
    callerB.abort();
    await settleTicks();
    assert.equal(a().state, "rejected", "caller A's own disconnect ends caller A's wait");
    assert.equal(b().state, "rejected", "caller B's own disconnect ends caller B's wait");

    renderer.calls[0].fail(new Error("fake renderer failed after every caller left"));
    await settleTicks();
    assert.deepEqual(unhandled, [], "a render with no waiters left must not reject unhandled");
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

test("H2 single-flight: the local renderer names a deadline abort as a timeout and any other abort as the caller's", async () => {
  // Both signals are aborted on entry, so the renderer refuses before any browser work.
  const deadline = AbortSignal.abort(new DOMException("deadline", "TimeoutError"));
  await assert.rejects(
    () => renderHtmlToPdfLocallyV3("<p>x</p>", { signal: deadline }),
    (error: unknown) => error instanceof Error && error.message === "Local PDF render timed out."
  );
  const caller = new AbortController();
  caller.abort();
  await assert.rejects(
    () => renderHtmlToPdfLocallyV3("<p>x</p>", { signal: caller.signal }),
    (error: unknown) => error instanceof Error && error.message === "PDF render aborted by caller."
  );
});

test("H2 single-flight: the v3 PDF route passes its request signal as the caller's signal, not inside the renderer", () => {
  const route = readFileSync(path.join(process.cwd(), "app", "api", "v3", "reports", "[id]", "pdf", "route.ts"), "utf8");
  const start = route.indexOf("renderReportV3Pdf(report, {");
  assert.ok(start >= 0, "the route still calls renderReportV3Pdf with an options object; re-check this guard");
  const end = route.indexOf("});", start);
  assert.ok(end > start);
  const options = route.slice(start, end);
  assert.match(options, /localHtmlToPdf:/, "the route still offers the local renderer; re-check this guard");
  const callerSignal = /^\s*signal: request\.signal,?\s*$/m;
  assert.match(options, callerSignal, "the route hands its request signal to the library as this caller's signal");
  assert.doesNotMatch(
    options.replace(callerSignal, ""),
    /request\.signal/,
    "the local renderer must not carry this request's signal into the render other callers share"
  );
});

test("H3: getEntityFootprint deduplicates multi-entity parent orgs (prevalence <= 100%) and LIKE escapes wildcards", async () => {
  const { store, close } = await openNodeSqliteReportIndex(":memory:");
  try {
    const rep = minimalReport("20261125-cccccccccccccccccccccccccccccccc", "media.example");
    rep.leadArm = makeRecordedVisitV3(rep.canonicalDomain, 4, [
      { entity: "Google Analytics", parentOrg: "Alphabet", category: "analytics", requests: 4, domains: 1 },
      { entity: "Google Ads / DoubleClick", parentOrg: "Alphabet", category: "advertising", requests: 6, domains: 2 },
      { entity: "Google Tag Manager", parentOrg: "Alphabet", category: "tag-manager", requests: 2, domains: 1 }
    ], rep.leadArm);
    assert.deepEqual(validateReportEvidenceV3(rep), []);
    await store.indexReport(rep, { r2Key: "v3/reports/media.json", visibility: "corpus" });

    const fp = await store.getEntityFootprint("Alphabet");
    assert.equal(fp.corpusSites, 1);
    assert.equal(fp.totalSites, 1);
    assert.equal(fp.sites.length, 1);
    assert.equal(fp.prevalencePct, 100);
    assert.equal(fp.sites[0].requestCount, 12);

    assert.equal((await store.queryCorpus({ query: "media" })).total, 1);
    for (const query of ["%", "m_dia"]) {
      assert.equal((await store.queryCorpus({ query })).total, 0, query);
    }
  } finally {
    close();
  }
});

test("H5/M3: TrustArc has no bare .call, email-canary hashes exist, document-cookie-writes excluded from FP count, Mixpanel base64 & CJK policy split", () => {
  const trustArc = CMP_RULES_V3.find((r) => r.cmp === "TrustArc");
  assert.ok(trustArc);
  assert.equal(trustArc.accept.includes(".call"), false);

  const encodings = buildSentinelEncodingsV3("sblcanary12345678");
  assert.ok(encodings.some((e) => e.encoding === "sha256-email"));

  const sum = buildArmSummaryV3({
    network: [],
    websockets: [],
    serviceWorkers: [],
    cookies: [],
    storage: [],
    beacons: [],
    cnameCloaks: [],
    fingerprinting: [
      {
        kind: "document-cookie-writes",
        count: 10,
        realms: ["main"],
        apis: ["document.cookie.write"],
        scriptDomains: [],
        evidence: { writeCalls: 10 }
      }
    ],
    keystrokes: { fieldsTyped: 0, iframeFieldsTyped: 0, shadowDomFieldsTyped: 0, fieldTypes: [], leaks: [] },
    consent: minimalReport("20261125-dddddddddddddddddddddddddddddddd", "a.example").leadArm.consent
  });
  assert.equal(sum.fingerprintKindsCount, 0);

  // Mixpanel base64 payload decoding
  const mpPayload = Buffer.from(JSON.stringify({ event: "$mp_web_page_view", properties: { email: "a@b.c", country: "US" } })).toString("base64");
  const mp = decodeBeaconRequestV3({
    url: `https://api-js.mixpanel.com/track/?data=${encodeURIComponent(mpPayload)}`,
    method: "GET",
    thirdParty: true,
    phase: "passive-load"
  });
  assert.equal(mp?.platform, "Mixpanel");
  assert.equal(mp?.complete, true);
  assert.deepEqual(mp?.identifierCategories, ["email"]); // country must NOT false-positive as address!

  // CJK policy sentence splitting without spaces
  assert.deepEqual(policyPassages("プライバシーポリシー。We do not use cookies.").map(c => c.kind), ["no-cookies"]);
  const cjkText = `${"プライバシーポリシー。".repeat(40)}当サイトでは個人情報を第三者に販売しません。Google Analyticsを利用しています。`;
  const policy = analyzePolicyTextV3({
    url: "https://jp.example/privacy",
    text: cjkText,
    language: "ja",
    observedEntities: ["Google Analytics"]
  });
  assert.ok(policy);
  assert.ok(policy.mentionedEntities.includes("Google Analytics"));
});

test("H6/M1/M7/L1: CLI policy gates fail closed, SARIF has partialFingerprints, regional HTTP rejected, canonicalDomain strict", async () => {
  const rep = minimalReport("20261125-eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee", "ci.example");
  assert.ok(evaluateFailOnRulesV3(rep, null, ["dark-patterns>=abc"]).length === 1);
  assert.ok(evaluateFailOnRulesV3(rep, null, ["third-parties>abc"]).length === 1);
  assert.ok(evaluateFailOnRulesV3(rep, null, ["regressions"]).length === 1);
  assert.ok(evaluateFailOnRulesV3(rep, null, ["new-entities"]).length === 1);

  let errOut = "";
  const badFlagExit = await runSblCli(["scan", "https://ci.example", "--device", "tablet"], {
    stderr: (s) => {
      errOut += s;
    }
  });
  assert.equal(badFlagExit, 1);
  assert.match(errOut, /Invalid --device/);

  // SARIF excludes document-cookie-writes and includes partialFingerprints + region
  rep.leadArm.conditions.scrollCheck = false;
  rep.leadArm.fingerprinting.push(
    { kind: "document-cookie-writes", count: 5, realms: ["main"], apis: ["document.cookie.write"], scriptDomains: [], evidence: {} },
    { kind: "canvas", count: 2, realms: ["main"], apis: ["canvas.toDataURL"], scriptDomains: [], evidence: {} }
  );
  const sarif = reportToSarifV3(rep);
  assert.equal(sarif.runs[0].results.length, 1);
  assert.equal(sarif.runs[0].results[0].level, "warning");
  assert.match(sarif.runs[0].results[0].partialFingerprints.primaryLocationLineHash, /^[a-f0-9]{32}$/);
  assert.equal(sarif.runs[0].results[0].locations[0].physicalLocation.region.startLine, 1);

  // Regional dispatch rejects plaintext http:// and short secrets
  assert.equal(
    resolveRegionalUpstreamsFromEnv({
      SITE_BEHAVIOR_LAB_REGIONAL_WORKERS_JSON: JSON.stringify([
        { region: "eu-central", endpointUrl: "http://insecure.example", hmacSecret: "1234567890123456" }
      ])
    }).length,
    0
  );
  await assert.rejects(
    () =>
      dispatchScanV3(
        { url: "https://ci.example" },
        {
          region: "eu-central",
          upstreams: [{ region: "eu-central", endpointUrl: "http://insecure.example", hmacSecret: "1234567890123456" }],
          defaultExecutor: async () => rep
        }
      ),
    /non-HTTPS/
  );
  assert.equal(
    verifyWorkerDispatchSignatureV3({
      secret: "short",
      timestampSec: "1764100000",
      signatureHex: "0".repeat(64),
      body: "{}"
    }),
    false
  );

  // Strict canonicalDomain blocks header injection characters
  const badDomain = minimalReport("20261125-ffffffffffffffffffffffffffffffff", 'evil.example";\r\nX-Test: 1');
  assert.ok(validateScanReportV3(badDomain).length > 0);

  // Shared rootInitiatorDomainV3 resolves outermost stack frame
  assert.equal(
    rootInitiatorDomainV3({
      id: 1,
      phase: "passive-load",
      url: "https://tracker.example/p",
      domain: "tracker.example",
      registrableDomain: "tracker.example",
      method: "GET",
      resourceType: "script",
      status: 200,
      thirdParty: true,
      protocol: "h2",
      encodedBytes: 10,
      startedAtMs: 0,
      durationMs: 1,
      redirectChain: [],
      requestHeaders: {},
      responseHeaders: {},
      entity: null,
      shields: {
        matched: false,
        shouldBlockStandard: false,
        shouldBlockAggressive: false,
        blocked: false,
        rule: null,
        list: null,
        exception: null,
        redirect: null,
        rewrittenUrl: null,
        important: false
      },
      initiator: {
        type: "script",
        scriptDomain: "googletagmanager.com",
        callStack: [
          { url: "https://googletagmanager.com/gtm.js", domain: "googletagmanager.com" },
          { url: "https://site.example/app.js", domain: "site.example" }
        ]
      }
    }),
    "site.example"
  );

  // Docker/Cloudflare Container fallback: uses writable SITE_BEHAVIOR_LAB_REPORT_STORE_DIR/v3
  assert.equal(
    resolveV3DataDir({ SITE_BEHAVIOR_LAB_REPORT_STORE_DIR: "/var/lib/site-behavior-lab/reports" }),
    "/var/lib/site-behavior-lab/reports/v3"
  );
  assert.equal(
    resolveV3DataDir({
      SITE_BEHAVIOR_LAB_V3_DATA_DIR: "/custom/v3-dir",
      SITE_BEHAVIOR_LAB_REPORT_STORE_DIR: "/var/lib/site-behavior-lab/reports"
    }),
    "/custom/v3-dir"
  );

  // Cross-origin static Pages -> live Cloudflare Container URL & Turnstile wiring
  assert.equal(
    resolveV3ApiUrl("/api/v3/corpus?view=stats", "https://scan.sitebehavior.org/"),
    "https://scan.sitebehavior.org/api/v3/corpus?view=stats"
  );
  assert.equal(resolveV3ApiUrl("/api/v3/scan", ""), "/api/v3/scan");
  assert.equal(
    resolveV3DynamicPageUrl("/v3/reports/20261125-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", {
      staticExport: true,
      scanApiBase: "https://scan.sitebehavior.org"
    }),
    "https://scan.sitebehavior.org/v3/reports/20261125-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  );
  assert.equal(
    resolveV3DynamicPageUrl("/v3/sites/example.com", {
      staticExport: false,
      scanApiBase: "https://scan.sitebehavior.org"
    }),
    "/v3/sites/example.com"
  );
  assert.equal(resolveV3StaticPageUrl("/v3/catalog/?entity=Meta", "/site-behavior-lab"), "/site-behavior-lab/v3/catalog/?entity=Meta");
  assert.deepEqual(
    buildV3ScanHeaders({ turnstileToken: "ts-tok", accessToken: "op-key" }),
    {
      "content-type": "application/json",
      "cf-turnstile-response": "ts-tok",
      "x-site-behavior-lab-access-token": "op-key"
    }
  );
  assert.deepEqual(buildV3ScanHeaders({}), { "content-type": "application/json" });
  assert.deepEqual(
    buildV3ScanBody({
      url: " https://example.com ",
      device: "desktop",
      region: "auto",
      comparisons: ["shields-standard", "gpc"],
      turnstileToken: "ts-tok"
    }),
    {
      url: "https://example.com",
      device: "desktop",
      region: "auto",
      activeInputProbe: false,
      comparisons: ["shields-standard", "gpc"],
      turnstileToken: "ts-tok"
    }
  );
  assert.deepEqual(
    parseV3ScannerHealth({ ok: true, turnstile: true, authenticated: false, scansAvailable: true }),
    { reachable: true, scansAvailable: true, authenticated: false, turnstileRequired: true }
  );
});

test("Hardening audit regressions: non-32-hex v3 edge metering, false-positive filters, GA4 GCM dedup, and sentinel/header redaction", () => {
  // 1. Edge rate-limit matcher covers valid 16-64 hex v3 report IDs (not only 32-hex)
  const shortV3Id = "20261125-0123456789abcdef";
  const longV3Id = `20261125-${"f".repeat(48)}`;
  assert.equal(parsePublicReportReadPath("GET", `/api/v3/reports/${shortV3Id}`)?.quota, "report-json-read");
  assert.equal(parsePublicReportReadPath("GET", `/api/v3/reports/${longV3Id}/pdf`)?.quota, "report-pdf");
  assert.equal(parsePublicReportReadPath("GET", `/v3/reports/${shortV3Id}`)?.quota, "report-read");
  // Legacy v1/v2 routes still require exact 32-hex IDs
  assert.equal(parsePublicReportReadPath("GET", `/api/reports/${shortV3Id}`), null);

  // 2. Public search/geocoding autocomplete GET URLs are excluded from keystroke exfiltration,
  //    while genuine third-party POST exfiltration is still detected.
  const canary = "sblcanarydeadbeef1234";
  const enc = buildSentinelEncodingsV3(canary);
  const leaks = detectKeystrokeLeaksV3(enc, [
    {
      domain: "geocode.arcgis.com",
      registrableDomain: "arcgis.com",
      thirdParty: true,
      url: `https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/suggest?text=${canary}`,
      phase: "active-input"
    },
    {
      domain: "clients1.google.com",
      registrableDomain: "google.com",
      thirdParty: true,
      url: `https://clients1.google.com/complete/search?q=${canary}`,
      phase: "active-input"
    },
    {
      domain: "ingest.replay.example",
      registrableDomain: "replay.example",
      thirdParty: true,
      url: "https://ingest.replay.example/events",
      body: JSON.stringify({ input: canary }),
      phase: "active-input"
    }
  ]);
  assert.equal(leaks.length, 1);
  assert.equal(leaks[0].domain, "ingest.replay.example");

  // 3. Single-call non-text canvas readback (e.g. WebP feature check) and low-entropy-only
  //    Client Hints do NOT false-positive, and routine UA-CH does not inflate fingerprintKindsCount.
  const benignFps = analyzeFingerprintTelemetryV3([
    { api: "canvas.toDataURL", realm: "main", scriptDomain: "www.cdc.gov", detail: { w: 300, h: 150 } },
    { api: "clientHints.getHighEntropyValues", realm: "main", scriptDomain: "www.cdc.gov", detail: { hints: "brands,mobile,platform" } }
  ]);
  assert.equal(benignFps.length, 0);

  const uachOnly = analyzeFingerprintTelemetryV3([
    { api: "clientHints.getHighEntropyValues", realm: "main", scriptDomain: "www.googletagmanager.com", detail: { hints: "platformVersion,model" } }
  ]);
  assert.equal(uachOnly.length, 1);
  const sum = buildArmSummaryV3({
    network: [],
    websockets: [],
    serviceWorkers: [],
    cookies: [],
    storage: [],
    beacons: [],
    cnameCloaks: [],
    fingerprinting: uachOnly,
    keystrokes: { fieldsTyped: 0, iframeFieldsTyped: 0, shadowDomFieldsTyped: 0, fieldTypes: [], leaks: [] },
    consent: minimalReport("20261125-dddddddddddddddddddddddddddddddd", "a.example").leadArm.consent
  });
  assert.equal(sum.fingerprintKindsCount, 0);

  // 4. GA4 consentModeSignals must NOT duplicate when gcs is in query string
  const gaSummary = summarizeBeaconEventsV3([
    {
      url: "https://www.google-analytics.com/g/collect?v=2&tid=G-TEST1&en=page_view&gcs=G111",
      thirdParty: true,
      phase: "passive-load"
    }
  ]);
  assert.equal(gaSummary.length, 1);
  assert.equal(gaSummary[0].consentModeSignals.length, 1);

  // 5. Redaction scrubs reflected active-probe sentinels, cookie paths, prefixed tokens, and non-allowlisted headers
  const rep = minimalReport("20261125-abababababababababababababababab", "redact.example");
  rep.leadArm.network.push({
    id: 1,
    phase: "active-input",
    url: `https://api.redact.example/echo/${canary}/tok_${"a1b2c3d4e5f60718293a4b5c6d7e"}`,
    domain: "api.redact.example",
    registrableDomain: "redact.example",
    method: "GET",
    resourceType: "fetch",
    status: 200,
    thirdParty: false,
    protocol: "h2",
    encodedBytes: 0,
    startedAtMs: 1,
    durationMs: 1,
    redirectChain: [],
    requestHeaders: { origin: "https://redact.example", authorization: "Bearer LEAK" } as unknown as Record<string, string>,
    responseHeaders: { referrerPolicy: "no-referrer", setCookie: "sid=LEAK" } as unknown as Record<string, string>,
    entity: null,
    shields: {
      matched: false,
      shouldBlockStandard: false,
      shouldBlockAggressive: false,
      blocked: false,
      rule: null,
      list: null,
      exception: null,
      redirect: null,
      rewrittenUrl: null,
      important: false
    },
    initiator: null
  });
  rep.leadArm.cookies.push({
    name: `c_${canary}`,
    domain: "redact.example",
    registrableDomain: "redact.example",
    path: `/u/alice@example.com/${canary}`,
    sameSite: "Lax",
    secure: true,
    httpOnly: false,
    session: true,
    thirdParty: false,
    ttlDays: null,
    partitionKey: null,
    setVia: "js",
    phase: "passive-load",
    entity: null
  });
  const scrubbed = redactScanReportV3(rep, [canary]);
  assert.doesNotThrow(() => assertNoUnredactedSecretsV3(scrubbed, [canary]));
  assert.equal(scrubbed.leadArm.network[0].url, "https://api.redact.example/echo/[redacted-sentinel]/[redacted-token]");
  assert.equal("authorization" in scrubbed.leadArm.network[0].requestHeaders, false);
  assert.equal("setCookie" in scrubbed.leadArm.network[0].responseHeaders, false);
  assert.equal(scrubbed.leadArm.cookies[0].path, "/u/[redacted-email]/[redacted-sentinel]");
});

test("Redaction removes an opaque token after any separator, preserves simple terminal asset extensions, and stays idempotent", () => {
  // A token alone in a path segment was redacted, but the same token after
  // "=", ";" or "." survived, as did a base64 token carrying "+" or "=".
  const token = "Zx9Yq8Wp7Vo6Un5Tm4Sl3Rk2Qj1Pi0Oh";
  const cases: Array<[string, string]> = [
    // Tracking/matrix paths and non-asset dotted tokens are fully redacted.
    [`https://shop.example/cart;jsessionid=${token}`, "https://shop.example/[redacted-token]"],
    [`https://app.example/reset/token=${token}`, "https://app.example/reset/[redacted-token]"],
    [`https://app.example/invite.${token}`, "https://app.example/[redacted-token]"],
    ["https://app.example/s/Zx9Yq8Wp7Vo6Un5Tm4+Sl3Rk2Qj1Pi0Oh==", "https://app.example/s/[redacted-token]"],
    ["https://app.example/s/Zx9Yq8Wp7Vo6Un5Tm4%2BSl3Rk2Qj1Pi0Oh%3D%3D", "https://app.example/s/[redacted-token]"],
    [`https://app.example/reset/${token}`, "https://app.example/reset/[redacted-token]"],
    [
      "https://ad.doubleclick.net/ddm/trackimpj/N1243620.1838929EXAMPLE/B35761761.445699169;dc_pre=CLPgyOCDupgDFUFuRwEd6Y4mgA",
      "https://ad.doubleclick.net/ddm/trackimpj/N1243620.1838929EXAMPLE/[redacted-token]"
    ],
    [`https://tracker.example/activityi;dc_pre=${token}.png`, "https://tracker.example/[redacted-token]"],
    [`https://tracker.example/reset/token=${token}.js`, "https://tracker.example/reset/[redacted-token]"],
    [`https://tracker.example/foo%3D${token}.js`, "https://tracker.example/[redacted-token]"],
    // Non-terminal asset-like segments and non-asset extensions are fully redacted.
    [`https://cdn.example/assets/${token}.png/hit`, "https://cdn.example/assets/[redacted-token]/hit"],
    [`https://app.example/doc/${token}.php`, "https://app.example/doc/[redacted-token]"],
    // Existing long-hex behavior stays fully redacted (no extension preserved).
    ["https://cdn.example/assets/0123456789abcdef0123456789abcdef.js", "https://cdn.example/assets/[redacted-token]"],
    ["https://fonts.gstatic.com/s/font/0123456789abcdef0123456789abcdef.woff2", "https://fonts.gstatic.com/s/font/[redacted-token]"],
    // Simple terminal asset filenames preserve the agreed extension (normalized lowercase).
    [`https://fonts.gstatic.com/s/roboto/v48/${token}.woff2`, "https://fonts.gstatic.com/s/roboto/v48/[redacted-token].woff2"],
    [`https://www.medicare.gov/sites/default/files/css/css_${token}.css`, "https://www.medicare.gov/sites/default/files/css/[redacted-token].css"],
    [`https://www.medicare.gov/sites/default/files/js/js_${token}.js`, "https://www.medicare.gov/sites/default/files/js/[redacted-token].js"],
    [`https://media.post.rvohealth.io/2026/01/20/${token}.png`, "https://media.post.rvohealth.io/2026/01/20/[redacted-token].png"],
    [`https://assets.science.nasa.gov/2026/11/STScI-${token}.JPG`, "https://assets.science.nasa.gov/2026/11/[redacted-token].jpg"]
  ];
  for (const [url, expected] of cases) {
    const once = redactUrlV3(url);
    assert.equal(once, expected, url);
    assert.equal(redactUrlV3(once), once, `second redaction pass must be idempotent for ${url}`);
  }
  // A long name with no digit in its run, a short hash, and an article slug stay intact.
  for (const url of [
    "https://cdn.example/ScheduledDeliveryRateAndTipDrawerDynamic.875b2e3c043ddc97.js",
    "https://cdn.example/assets/app-2024.css",
    "https://news.example/2026/12/06/a-long-article-title-about-redaction-rules"
  ]) {
    assert.equal(redactUrlV3(url), url, url);
  }
});

function historicalStorageReport() {
  const reportId = "20261211-aaaabbbbccccdddd1111222233334444";
  const historical = minimalReport(reportId, "shop.example");
  historical.provenance.scannerVersion = "sbl-v3.4.0";
  historical.provenance.buildCommit = "test";
  historical.provenance.engineVersions.filterListsDigest = "abc";
  delete historical.leadArm.keystrokes.discovery;
  // Preserve the original archive bytes, including the older typing status.
  historical.leadArm.probes.keystrokes = { status: "complete" };
  historical.leadArm.storage.push({
    origin: "https://shop.example",
    domain: "shop.example",
    thirdParty: false,
    area: "cacheStorage",
    keyOrStore: "https://api.shop.example/u?item=42",
    valueBytes: 120,
    phase: "passive-load",
    entity: null
  });
  historical.leadArm.summary.storageKeysTotal = 1;
  // Recomputed with reportV3Digest at 8de552f8 for the zero-row fixture,
  // before URL-shaped keys were scrubbed.
  const digest = "7ce4b093660f206a09aa44a5e6796dee4bf3362786bc14c2aead48bb175e96ef";
  return { historical, reportId, digest };
}

test("the original redaction fixture still matches its digest but has no row for its claimed request", () => {
  const { historical } = historicalStorageReport();
  historical.leadArm.summary.totalRequests = 1;
  assert.equal(storedReportV3Digest(historical), "db7d0c9d501ff2195e6117199cbf7907c48271d0b34840c24ea60dee192db8b6");
  assert.match(validateReportEvidenceV3(historical).join(), /leadArm\.summary\.totalRequests/);
});

test("Stored reports retain the original digest and receive current redaction after verification", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-redaction-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const indexPath = path.join(dir, "index.sqlite");
  const { store: reportIndex, close } = await openNodeSqliteReportIndex(indexPath);
  t.after(close);
  const blobStore = createFsBlobStoreV3(path.join(dir, "blobs"));
  const ctx = { reportIndex, blobStore, seedDir: null };
  const { historical, reportId, digest } = historicalStorageReport();
  assert.notEqual(reportV3Digest(historical), digest);
  const key = reportBlobKeyV3(reportId);
  const original = JSON.stringify(historical);
  const now = Date.parse(historical.scannedAt);
  const expiresAt = new Date(now + 60_000).toISOString();
  await blobStore.putJson(key, original);
  const read = () => loadServableReportV3(ctx, reportId, now);
  assert.equal((await read())?.report.leadArm.storage[0].keyOrStore, "https://api.shop.example/u");
  await reportIndex.indexReport(historical, { visibility: "public", r2Key: key, expiresAt });
  const db = new DatabaseSync(indexPath);
  try {
    db.prepare("UPDATE reports SET report_digest = ?, final_url = ? WHERE report_id = ?")
      .run(digest, "https://shop.example/?item=42", reportId);
  } finally {
    db.close();
  }
  const served = await read();
  const listing = await reportIndex.queryCorpus({ visibility: "public" }, historical.scannedAt);
  assert.equal(listing.items[0].finalUrl, historical.finalUrl);
  assert.equal(served?.report.leadArm.storage[0].keyOrStore, "https://api.shop.example/u");
  assert.equal(served?.expiresAt, expiresAt);
  assert.equal(await blobStore.getJson(key), original);
  assert.equal((await reportIndex.getReportMeta(reportId))?.reportDigest, digest);
  assert.equal(await loadServableReportV3(ctx, reportId, Date.parse(expiresAt)), null);

  // A different original key has the same redacted form. Reject it under both
  // the historical digest and the digest of a newly written clean report.
  const changed = original.replace("?item=42", "?item=43");
  await blobStore.putJson(key, changed);
  await assert.rejects(read, /integrity mismatch/);
  await persistFreshReportV3(ctx, historical, { visibility: "unlisted", expiresAt });
  assert.equal((await read())?.report.leadArm.storage[0].keyOrStore, "https://api.shop.example/u");
  await blobStore.putJson(key, changed);
  await assert.rejects(read, /integrity mismatch/);
});

test("Seed hydration binds the stored payload across redaction upgrades and rolling readers", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-seed-redaction-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const writer = await openNodeSqliteReportIndex(":memory:");
  const olderReader = await openNodeSqliteReportIndex(":memory:");
  t.after(writer.close);
  t.after(olderReader.close);
  const blobStore = createFsBlobStoreV3(path.join(dir, "blobs"));
  const { historical, reportId, digest } = historicalStorageReport();
  const older = structuredClone(historical);
  older.leadArm.storage[0].keyOrStore = "https://api.shop.example/u?item=41";
  const olderDigest = storedReportV3Digest(older);
  assert.notEqual(olderDigest, digest);
  assert.equal(reportV3Digest(older), reportV3Digest(historical));

  async function seed(name: string, report: ScanReportV3, generatedAt: string, reportDigest: string) {
    const seedDir = path.join(dir, name);
    const file = `reports/${reportId}.json`;
    const raw = JSON.stringify(report);
    const sha256 = createHash("sha256").update(raw).digest("hex");
    await mkdir(path.join(seedDir, "reports"), { recursive: true });
    await writeFile(path.join(seedDir, file), raw);
    await writeFile(path.join(seedDir, "manifest.json"), JSON.stringify({
      schemaVersion: 1, generatedAt,
      reports: [{ reportId, file, sha256, reportDigest, canonicalDomain: report.canonicalDomain, scannedAt: report.scannedAt }]
    }));
    return seedDir;
  }

  const oldDir = await seed("old", older, "2026-12-09T00:00:00Z", olderDigest);
  const newDir = await seed("current", historical, "2026-12-10T00:00:00Z", digest);
  await blobStore.putJson(reportBlobKeyV3(reportId), JSON.stringify(older));
  for (const index of [writer.store, olderReader.store]) {
    assert.deepEqual(await hydrateV3SeedCorpus(index, oldDir, blobStore), { hydrated: 1, skipped: 0, rejected: 0 });
    assert.equal((await index.getReportMeta(reportId))?.reportDigest, olderDigest);
  }
  assert.deepEqual(await hydrateV3SeedCorpus(writer.store, newDir, blobStore), { hydrated: 1, skipped: 0, rejected: 0 });
  const key = reportDigestBlobKeyV3(reportId, digest);
  const row = await writer.store.getReportMeta(reportId);
  assert.equal(row?.r2Key, key);
  assert.equal(row?.reportDigest, digest);
  assert.equal(await blobStore.getJson(key), JSON.stringify(historical));
  assert.equal((await readSharedSeedWatermarkV3(blobStore))?.manifestReportDigests?.[reportId], digest);
  const readers = [
    { reportIndex: writer.store, seedDir: newDir },
    { reportIndex: writer.store, seedDir: oldDir },
    { reportIndex: writer.store, seedDir: null },
    { reportIndex: olderReader.store, seedDir: oldDir }
  ];
  for (const reader of readers) {
    const served = await loadServableReportV3({ ...reader, blobStore }, reportId);
    assert.equal(served?.report.leadArm.storage[0].keyOrStore, "https://api.shop.example/u");
  }
  const badDir = await seed("bad", historical, "2026-12-11T00:00:00Z", reportV3Digest(historical));
  assert.deepEqual(await hydrateV3SeedCorpus(writer.store, badDir, blobStore), { hydrated: 0, skipped: 0, rejected: 1 });
  assert.equal((await writer.store.getReportMeta(reportId))?.reportDigest, digest);
  await blobStore.putJson(key, JSON.stringify(older));
  await assert.rejects(
    () => loadServableReportV3({ reportIndex: olderReader.store, seedDir: oldDir, blobStore }, reportId),
    /integrity mismatch/
  );
});

const awsKey = ["AKIA", "IOSFODNN7EXAMPLE"].join("");
const stripeKey = ["sk_", "live_", "1234567890abcdef"].join("");
const ghToken = ["ghp_", "1234567890abcdefghij"].join("");
const canary = "sblcanary1234567890abcdef";

test("URL redaction handles malformed and nested encoding, host sentinels, and length limits", () => {
  const urlCases: Array<[string, string]> = [
    ["https://tracker.example/offer/50%-for-alice%40example.com/track", "https://tracker.example/offer/[redacted-email]/track"],
    ["https://tracker.example/u/alice%2540example.com/track", "https://tracker.example/u/[redacted-email]/track"],
    [
      `https://tracker.example/${"a".repeat(30)}-alice%40example.com-${"b".repeat(40)}%ZZ/end`,
      "https://tracker.example/[redacted-email]/end"
    ],
    [`https://cdn.example/keys/${awsKey}/file`, "https://cdn.example/keys/[redacted-token]/file"],
    [`https://cdn.example/keys/${stripeKey}/file`, "https://cdn.example/keys/[redacted-token]/file"],
    [`https://cdn.example/keys/${ghToken}/file`, "https://cdn.example/keys/[redacted-token]/file"]
  ];
  for (const [raw, expected] of urlCases) {
    const once = redactUrlV3(raw);
    assert.equal(once, expected, raw);
    assert.equal(redactUrlV3(once), once, `must remain idempotent for ${raw}`);
  }

  // A redacted subdomain remains a valid DNS label.
  const subdomainRedacted = redactUrlV3(`https://${canary}.evil.example/p?x=1`, [canary]);
  assert.equal(subdomainRedacted, "https://redacted-sentinel.evil.example/p");
  assert.equal(redactUrlV3(subdomainRedacted, [canary]), subdomainRedacted);

  // Exceed the URL length limit even after the token segments shrink.
  const longToken = "Zx9Yq8Wp7Vo6Un5Tm4Sl3Rk2Qj1Pi0Oh";
  const longPath = Array.from({ length: 7 }, () => `${"segment".repeat(10)}/${longToken}`).join("/");
  const longUrlOnce = redactUrlV3(`https://cdn.example/${longPath}`);
  assert.ok(longUrlOnce.length <= 512, `truncated URL exceeded 512 chars (${longUrlOnce.length})`);
  assert.ok(longUrlOnce.endsWith("/[redacted-token]/[truncated]"), longUrlOnce);
  assert.equal(longUrlOnce.includes("//[truncated]"), false);
  assert.equal(redactUrlV3(longUrlOnce), longUrlOnce, "truncated long URL must be idempotent");
});

test("Report redaction scrubs prose URLs, key names, event labels and probe sentinels idempotently", () => {
  const pemHeader = ["-----BEGIN ", "RSA PRIVATE KEY-----"].join("");
  const rep = minimalReport("20261211-11112222333344445555666677778888", "shop.example");
  rep.finalUrl = "https://shop.example/checkout?session=secret123#frag";
  rep.highlights.push({
    id: "hl-1",
    severity: "medium",
    category: "policy",
    title: `Did you visit https://shop.example/login?token=secret123? (${awsKey})`,
    detail: `Observed wss://ws.example/feed?token=secret123. Key ${stripeKey} and ${ghToken} and ${pemHeader}`
  });
  rep.leadArm.consent.interaction = {
    attempted: true,
    clicked: true,
    layer: 1,
    selector: 'a[href="https://cmp.example/accept?email=alice@example.com&token=secret"]',
    matchedText: `Accept ${awsKey} at https://cmp.example/ok?token=1?`
  };
  rep.leadArm.storage.push(
    {
      origin: "https://shop.example",
      domain: "shop.example",
      thirdParty: false,
      area: "cacheStorage",
      keyOrStore: "https://api.shop.example/u?token=secret123&uid=42",
      valueBytes: 120,
      phase: "passive-load",
      entity: null
    },
    {
      origin: "https://shop.example",
      domain: "shop.example",
      thirdParty: false,
      area: "localStorage",
      keyOrStore: "https://www.bbc.com_pending_events",
      valueBytes: 64,
      phase: "passive-load",
      entity: null
    }
  );
  rep.leadArm.cookies.push({
    name: "https://auth.shop.example/cb?code=secret99",
    domain: "shop.example",
    registrableDomain: "shop.example",
    path: "/",
    sameSite: "Lax",
    secure: true,
    httpOnly: true,
    session: true,
    thirdParty: false,
    ttlDays: null,
    partitionKey: null,
    setVia: "http",
    phase: "passive-load",
    entity: null
  });
  rep.leadArm.beacons.push({
    platform: "Custom",
    product: "Custom",
    format: "generic",
    endpointHost: `${canary}.evil.example`,
    firstPartyEndpoint: false,
    serverSideTagging: false,
    phases: ["passive-load"],
    events: ["page_view", "https://evil.example/cb?token=secret", "alice@example.com", canary, awsKey, `İ ${canary.toUpperCase()}`],
    scrollDepths: [],
    consentModeSignals: [],
    identifierCategories: [],
    requests: 1,
    complete: true
  });
  rep.leadArm.network.push({
    id: 1,
    phase: "active-input",
    url: `https://${canary}.evil.example/p?x=1`,
    domain: `${canary}.evil.example`,
    registrableDomain: "evil.example",
    method: "GET",
    resourceType: "fetch",
    status: 200,
    thirdParty: true,
    protocol: "h2",
    encodedBytes: 10,
    startedAtMs: 1,
    durationMs: 2,
    redirectChain: [],
    requestHeaders: { origin: `https://${canary}.evil.example` },
    responseHeaders: {},
    entity: {
      entity: `${canary}.evil.example`,
      parentOrg: "Example Org",
      category: "other",
      region: "GLOBAL",
      confidence: "shields-list",
      matchedDomain: `${canary}.evil.example`
    },
    shields: {
      matched: false,
      shouldBlockStandard: false,
      shouldBlockAggressive: false,
      blocked: false,
      rule: null,
      list: null,
      exception: null,
      redirect: null,
      rewrittenUrl: null,
      important: false
    },
    initiator: {
      type: "script",
      scriptUrl: `https://${canary}.evil.example/app.js?tok=1`,
      scriptDomain: `${canary}.evil.example`,
      callStack: [
        {
          url: `https://${canary}.evil.example/app.js?tok=1`,
          domain: `${canary}.evil.example`,
          functionName: "send(https://evil.example/cb?secret=1)"
        }
      ]
    }
  });
  rep.leadArm.keystrokes.leaks.push({
    domain: `${canary}.evil.example`,
    registrableDomain: "evil.example",
    thirdParty: true,
    transport: "http-url",
    encoding: "plain",
    phase: "active-input"
  });

  // Unredacted report must be rejected by assertNoUnredactedSecretsV3.
  assert.throws(() => assertNoUnredactedSecretsV3(rep, [canary]), /active probe sentinel|forbidden secret pattern|unredacted query/);

  const cleaned = redactScanReportV3(rep, [canary]);
  assert.doesNotThrow(() => assertNoUnredactedSecretsV3(cleaned, [canary]));
  assert.equal(cleaned.highlights[0].title, "Did you visit https://shop.example/login ([redacted-token])");
  assert.equal(
    cleaned.highlights[0].detail,
    "Observed wss://ws.example/feed. Key [redacted-token] and [redacted-token] and [redacted-token]"
  );
  assert.equal(cleaned.leadArm.consent.interaction.selector, 'a[href="https://cmp.example/accept"]');
  assert.equal(cleaned.leadArm.storage[0].keyOrStore, "https://api.shop.example/u");
  assert.equal(cleaned.leadArm.storage[1].keyOrStore, "https://www.bbc.com_pending_events");
  assert.equal(cleaned.leadArm.cookies[0].name, "https://auth.shop.example/cb");
  assert.deepEqual(cleaned.leadArm.beacons[0].events, [
    "page_view",
    "https://evil.example/cb",
    "[redacted-email]",
    "[redacted-sentinel]",
    "[redacted-token]",
    "İ [redacted-sentinel]"
  ]);
  assert.equal(cleaned.leadArm.network[0].url, "https://redacted-sentinel.evil.example/p");
  assert.equal(cleaned.leadArm.network[0].domain, "redacted-sentinel.evil.example");
  assert.equal(cleaned.leadArm.network[0].entity?.matchedDomain, "redacted-sentinel.evil.example");
  assert.equal(cleaned.leadArm.network[0].entity?.parentOrg, "Example Org");
  assert.equal(cleaned.leadArm.network[0].initiator?.callStack?.[0].functionName, "send(https://evil.example/cb)");
  assert.equal(cleaned.leadArm.keystrokes.leaks[0].domain, "redacted-sentinel.evil.example");
  assert.equal(
    JSON.stringify(redactScanReportV3(cleaned, [canary])),
    JSON.stringify(cleaned),
    "full report redaction must be strictly idempotent"
  );
});

test("Mixed storage keys and cookie names keep token checks before URL or length truncation", () => {
  const report = minimalReport("20261211-11110000222200003333000044440001", "shop.example");
  const uuid = "00000000-0000-4000-a000-000000000001";
  const asset = "https://cdn.example/theme.css?version=1";
  const cases = [
    ["cache:/account/settings?private-key=private-value", "cache:/account/settings"],
    ["store/path#private-value", "store/path"],
    [encodeURIComponent("https://user:private@host/a"), "[redacted-token]"],
    [`item:${encodeURIComponent(encodeURIComponent(asset))}`, "[redacted-token]"],
    [encodeURIComponent("https://host/a#private"), "[redacted-token]"],
    [encodeURIComponent("字@shop.example"), "[redacted-email]"],
    ['https://cdn.example/offer"today?private-value', "https://cdn.example/offer%22today"],
    [`item:${uuid}:${asset}`, "[redacted-token]"],
    [`item:${"z".repeat(100)}:${uuid}:${asset}`, "[redacted-token]"],
    [`item:${"z".repeat(104)}:${asset}`, "[truncated]"],
    [`item:${asset}`, "item:https://cdn.example/theme.css"]
  ];
  for (const [keyOrStore] of cases) {
    report.leadArm.storage.push({
      origin: "https://shop.example", domain: "shop.example", thirdParty: false, area: "cacheStorage",
      keyOrStore, valueBytes: 120, phase: "passive-load", entity: null
    });
    report.leadArm.cookies.push({
      name: keyOrStore, domain: "shop.example", registrableDomain: "shop.example", path: "/",
      sameSite: "Lax", secure: true, httpOnly: true, session: true, thirdParty: false,
      ttlDays: null, partitionKey: null, setVia: "http", phase: "passive-load", entity: null
    });
  }
  const clean = redactScanReportV3(report);
  assert.deepEqual(clean.leadArm.storage.map((entry) => entry.keyOrStore), cases.map(([, expected]) => expected));
  assert.deepEqual(clean.leadArm.cookies.map((cookie) => cookie.name), cases.map(([, expected]) => expected));
  assert.deepEqual(validateScanReportV3(clean), []);
  assert.doesNotThrow(() => assertNoUnredactedSecretsV3(clean));
  assert.deepEqual(redactScanReportV3(clean), clean);
});

test("Allowlisted headers keep ordinary directives and redact reflected values before storage", async (t) => {
  const report = redactScanReportV3(makeSyntheticReportV3());
  const request = report.leadArm.network[0];
  request.requestHeaders = { secGpc: "1", dnt: "1", secFetchSite: "same-origin", secFetchMode: "cors" };
  request.responseHeaders = {
    cacheControl: 'private, max-age=60, custom="https://cache.example/key?user=private-value#frag"',
    referrerPolicy: "strict-origin-when-cross-origin",
    clearSiteData: '"cookies", "storage"',
    accessControlAllowOrigin: "*"
  };
  assert.throws(() => assertNoUnredactedSecretsV3(report), /cacheControl/);
  assert.equal(verifyReportV3Json(JSON.stringify(report)).ok, false);
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-headers-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const blobs = createFsBlobStoreV3(dir);
  const saved = await blobs.getJson(await saveReportV3(blobs, report));
  assert.ok(saved);
  assert.equal(saved.includes("private-value"), false);
  assert.equal(verifyReportV3Json(saved).ok, true);
  const cleaned = (JSON.parse(saved) as ScanReportV3).leadArm.network[0];
  assert.deepEqual(cleaned.requestHeaders, request.requestHeaders);
  assert.deepEqual(cleaned.responseHeaders, {
    ...request.responseHeaders,
    cacheControl: 'private, max-age=60, custom="https://cache.example/key"'
  });
  request.requestHeaders.secFetchMode = "alice@example.com";
  request.responseHeaders.referrerPolicy = "https://ref.example/p?value=1";
  request.responseHeaders.clearSiteData = `"cookies", "${canary}"`;
  const scrubbed = redactScanReportV3(report, [canary]).leadArm.network[0];
  assert.equal(scrubbed.requestHeaders.secFetchMode, "[redacted-email]");
  assert.equal(scrubbed.responseHeaders.referrerPolicy, "https://ref.example/p");
  assert.equal(scrubbed.responseHeaders.clearSiteData, '"cookies", "[redacted-sentinel]"');
});

test("The publication guard checks consent verification and selectors", () => {
  const badGcs = minimalReport("20261211-22222222333344445555666677778888", "shop.example");
  badGcs.leadArm.consent.verification.googleConsentMode.push({
    gcs: "not-valid-secret",
    adStorage: "unknown",
    analyticsStorage: "unknown"
  });
  assert.throws(() => assertNoUnredactedSecretsV3(badGcs), /invalid raw gcs token in consent verification/);

  const badSelector = minimalReport("20261211-33332222333344445555666677778888", "shop.example");
  badSelector.leadArm.consent.interaction.selector = 'a[href="https://cmp.example/ok?token=1"]';
  assert.throws(() => assertNoUnredactedSecretsV3(badSelector), /unredacted query\/fragment/);
});

test("Storage rejects residual secrets and only indexes a clean final URL", async () => {
  const blobs = new Map<string, string>();
  const memStore: BlobStoreV3 = {
    async putJson(key, body) {
      blobs.set(key, body);
    },
    async getJson(key) {
      return blobs.get(key) ?? null;
    },
    async putBinary() {},
    async getBinary() {
      return null;
    },
    async delete(key) {
      blobs.delete(key);
    }
  };

  // saveReportV3 must refuse forbidden secret patterns that survive in non-prose structural fields.
  const nonProseSecret = minimalReport("20261211-44442222333344445555666677778888", "shop.example");
  nonProseSecret.provenance.egressRegion = awsKey;
  await assert.rejects(() => saveReportV3(memStore, nonProseSecret), /forbidden secret pattern/i);
  assert.equal(blobs.size, 0, "rejected saveReportV3 must write nothing to blob store");

  // persistFreshReportV3 and indexReport must never store raw query strings in reports.final_url.
  const { store: memIndex, close: closeIndex } = await openNodeSqliteReportIndex(":memory:");
  try {
    const dirtyUrlReport = minimalReport("20261211-55552222333344445555666677778888", "shop.example");
    dirtyUrlReport.finalUrl = "https://shop.example/landing?email=alice@example.com&token=secret";
    await persistFreshReportV3(
      { blobStore: memStore, reportIndex: memIndex },
      dirtyUrlReport,
      { visibility: "public", expiresAt: null }
    );
    const { items } = await memIndex.queryCorpus({ visibility: "all-public", limit: 10 });
    assert.equal(items.length, 1);
    assert.equal(items[0].finalUrl, "https://shop.example/landing");
    assert.equal(items[0].finalUrl.includes("?"), false);
    await memIndex.indexReport(dirtyUrlReport, {
      r2Key: reportBlobKeyV3(dirtyUrlReport.reportId),
      visibility: "public"
    });
    const direct = await memIndex.queryCorpus({ visibility: "all-public", limit: 10 });
    assert.equal(direct.items[0].finalUrl, "https://shop.example/landing");
  } finally {
    closeIndex();
  }
});

test("The scan POST returns the same public redacted report it persists for both backends", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-post-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { store: reportIndex, close } = await openNodeSqliteReportIndex(":memory:");
  t.after(close);
  const blobStore = createFsBlobStoreV3(dir);
  const report = minimalReport("20261211-11110000222200003333000044440000", "shop.example");
  report.scannedAt = new Date().toISOString();
  report.finalUrl += "?item=42";
  (report.leadArm.consent.banner as Record<string, unknown>).darkPatternScore = 99;
  for (const backend of ["cloudflare-default", "regional-http-worker"]) {
    const route = loadTsxModule<{ POST(request: Request): Promise<Response> }>("app/api/v3/scan/route.ts", {
      "@/lib/access-control": { assertScanAccess() {} },
      "@/lib/scan-limits": {
        MAX_BODY_BYTES: 1024,
        clientKeyFromRequest: () => "test",
        assertRateLimit() {},
        acquireScanSlot: async () => () => {}
      },
      "@/lib/v3/runtime/worker-dispatch": { dispatchScanV3: async () => ({ report, backend }) },
      "@/lib/v3/runtime/store-context": {
        getV3RuntimeContext: async () => ({
          blobStore, reportIndex, regionalUpstreams: [], sharePolicy: { maxAgeDays: 7, maxCount: null }
        }),
        maybePruneExpiredV3Reports() {},
        persistFreshReportV3
      }
    });
    const response = await route.POST(new Request("https://shop.example/api/v3/scan", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: report.targetUrl })
    }));
    assert.equal(response.status, 200);
    const body = (await response.json()) as { report: ScanReportV3; reportId: string };
    assert.equal(body.reportId === report.reportId, backend === "cloudflare-default");
    assert.equal(body.report.finalUrl, report.targetUrl);
    assert.equal("darkPatternScore" in body.report.leadArm.consent.banner, false);
    const raw = await blobStore.getJson(reportBlobKeyV3(body.reportId));
    assert.ok(raw);
    assert.deepEqual(body.report, JSON.parse(raw));
  }
});

test("Regional worker results use the public view and reject residual secrets", async () => {
  const nowMs = Date.parse("2026-12-11T15:00:00.000Z");
  const regionalSecret = "super-secret-regional-dispatch-key-32b";
  const regionalLegacy = minimalReport("20261211-66662222333344445555666677778888", "eu-shop.example");
  regionalLegacy.scannedAt = new Date(nowMs).toISOString();
  regionalLegacy.provenance.egressRegion = "eu-central";
  regionalLegacy.provenance.locale = "de-DE";
  regionalLegacy.provenance.timezone = "Europe/Berlin";
  (regionalLegacy.leadArm.consent.banner as Record<string, unknown>).darkPatternScore = 99;
  const dispatched = await dispatchScanV3(
    { url: "https://eu-shop.example/" },
    {
      region: "eu-central",
      upstreams: [{ region: "eu-central", endpointUrl: "https://eu.worker.example", hmacSecret: regionalSecret }],
      defaultExecutor: async () => {
        throw new Error("should not call defaultExecutor");
      },
      nowMs: () => nowMs,
      fetchImpl: async () =>
        new Response(JSON.stringify(regionalLegacy), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
    }
  );
  assert.equal("darkPatternScore" in dispatched.report.leadArm.consent.banner, false);

  const regionalLeaky = structuredClone(regionalLegacy);
  regionalLeaky.provenance.engineVersions.chromium = awsKey;
  await assert.rejects(
    () =>
      dispatchScanV3(
        { url: "https://eu-shop.example/" },
        {
          region: "eu-central",
          upstreams: [{ region: "eu-central", endpointUrl: "https://eu.worker.example", hmacSecret: regionalSecret }],
          defaultExecutor: async () => {
            throw new Error("should not call defaultExecutor");
          },
          nowMs: () => nowMs,
          fetchImpl: async () =>
            new Response(JSON.stringify(regionalLeaky), {
              status: 200,
              headers: { "content-type": "application/json" }
            })
        }
      ),
    /forbidden secret pattern/i
  );
});

test("secret-looking hosts, null origin headers and capped cookie paths reach a safe fixed point", () => {
  for (const prefix of ["GHp_", "sk_live_", "AKIA"]) {
    const report = makeSyntheticReportV3();
    const arm = report.leadArm;
    const host = prefix + "q".repeat(24) + ".example";
    const request = arm.network[1];
    request.domain = request.registrableDomain = host;
    request.url = "https://" + host + "/asset";
    request.requestHeaders.origin = "null";
    Object.assign(request.entity!, { entity: host, parentOrg: host, matchedDomain: host });
    arm.summary.topEntities.push({ entity: host, parentOrg: host, category: "analytics", domains: 1, requests: 1 });
    request.responseHeaders.accessControlAllowOrigin = "null";
    request.initiator = { type: "script", scriptUrl: request.url, scriptDomain: host };
    arm.cookies[0].path = "/" + Array(11).fill("example-part").join("/");
    const clean = redactScanReportV3(report);
    const safe = clean.leadArm.network[1];
    assert.equal(safe.requestHeaders.origin, "null");
    assert.equal(safe.responseHeaders.accessControlAllowOrigin, "null");
    assert.equal(safe.domain, "redacted-token.example");
    assert.equal(safe.url, "https://redacted-token.example/asset");
    assert.ok(!JSON.stringify(clean).includes("q".repeat(24)));
    assert.match(clean.leadArm.cookies[0].path, /^(?:\/example-part)+\/\[truncated\]$/);
    assert.ok(clean.leadArm.cookies[0].path.length <= 128);
    assertNoUnredactedSecretsV3(clean);
    assert.deepEqual(redactScanReportV3(clean), clean);
  }
});

test("the final persistence guard and redaction cover each URL independently in both visits", () => {
  const path = "https://shop.example/record";
  const base = makeSyntheticReportV3();
  const arm = base.leadArm;
  arm.websockets.push({
    id: 1, phase: "passive-load", url: "wss://shop.example/ws", domain: "shop.example", registrableDomain: "shop.example",
    thirdParty: false, framesSent: 0, framesReceived: 0, bytesSent: 0, bytesReceived: 0,
    entity: null, startedAtMs: 1, closedAtMs: null
  });
  arm.serviceWorkers.push({ scope: path, scriptUrl: path, domain: "shop.example", state: "active", interceptedRequests: 0 });
  arm.policy = { url: path, language: "en", fromIframe: false, textLength: 512,
    claims: [], mentionedEntities: [], unmentionedEntities: [] };
  arm.storage.push({ origin: "https://shop.example", domain: "shop.example", area: "localStorage", keyOrStore: "item",
    valueBytes: 10, thirdParty: false, phase: "passive-load", entity: null });
  arm.fingerprinting.push({ kind: "canvas", count: 2, realms: ["main"], apis: [], scriptDomains: [], evidence: {} });
  base.comparisonArms.push({ ...structuredClone(arm), armId: "comparison" });
  assertNoUnredactedSecretsV3(base);
  const check = (field: string, set: (report: ScanReportV3, url: string) => void) => {
    for (const suffix of ["?case=sblfixture42", "#sblfixture42"]) {
      const edited = structuredClone(base);
      set(edited, path + suffix);
      assert.throws(() => assertNoUnredactedSecretsV3(edited),
        (e: unknown) => e instanceof Error && e.message.includes(field) && !e.message.includes("sblfixture42"), field);
      const clean = redactScanReportV3(edited);
      assert.doesNotMatch(JSON.stringify(clean), /sblfixture42/, field);
      assertNoUnredactedSecretsV3(clean);
      const expected = structuredClone(base);
      set(expected, path);
      assert.deepEqual(clean, redactScanReportV3(expected), field);
    }
  };
  check("targetUrl", (r, url) => { r.targetUrl = url; });
  check("finalUrl", (r, url) => { r.finalUrl = url; });
  const edits: Record<string, (arm: ScanReportV3["leadArm"], url: string) => void> = {
    finalUrl: (a, url) => { a.finalUrl = url; },
    "request URL": (a, url) => { a.network[0].url = url; },
    redirectChain: (a, url) => { a.network[0].redirectChain = [url]; },
    "shields.rewrittenUrl": (a, url) => { a.network[0].shields.rewrittenUrl = url; },
    refererOrigin: (a, url) => { a.network[0].requestHeaders.refererOrigin = url; },
    accessControlAllowOrigin: (a, url) => { a.network[0].responseHeaders.accessControlAllowOrigin = url; },
    websocket: (a, url) => { a.websockets[0].url = url.replace("https:", "wss:"); },
    "serviceWorker.scope": (a, url) => { a.serviceWorkers[0].scope = url; },
    "serviceWorker.scriptUrl": (a, url) => { a.serviceWorkers[0].scriptUrl = url; },
    "policy.url": (a, url) => { a.policy!.url = url; },
    "consent.interaction.frameUrl": (a, url) => { a.consent.interaction.frameUrl = url; },
    "cookie.name": (a, url) => { a.cookies[0].name = url; },
    "cookie.partitionKey": (a, url) => { a.cookies[0].partitionKey = url; },
    "storage.origin": (a, url) => { a.storage[0].origin = url; },
    keyOrStore: (a, url) => { a.storage[0].keyOrStore = url; },
    "canvas.source": (a, url) => { a.fingerprinting[0].evidence.source = url; },
    "canvas.sources": (a, url) => { a.fingerprinting[0].evidence.sources = [url]; }
  };
  for (const [field, set] of Object.entries(edits)) {
    check(field, (r, url) => set(r.leadArm, url));
    check(field, (r, url) => set(r.comparisonArms[0], url));
  }
});

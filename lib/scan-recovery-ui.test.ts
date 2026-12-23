import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { ScanRequestError } from "./scan-client-orchestration";
import { buildV3ScanRequestPayload, submitV3RuntimeScan, type V3RuntimeScanForm } from "./v3/client-scan";
import { fixtureReceiptV3, makeSyntheticReportV3 } from "./v3-test-fixtures";

function source(relativePath: string): string {
  return readFileSync(path.join(process.cwd(), relativePath), "utf8");
}

function baseForm(overrides: Partial<V3RuntimeScanForm> = {}): V3RuntimeScanForm {
  return {
    device: "desktop",
    region: "auto",
    gpcEnabled: true,
    compareGpc: false,
    compareShields: false,
    shieldsStrength: "standard",
    compareConsent: false,
    accessKey: "",
    ...overrides
  };
}

test("homepage v3 payload builder maps Single, GPC and Blocker modes and refuses consent activation", () => {
  const single = buildV3ScanRequestPayload({
    targetUrl: "https://example.com/",
    form: baseForm({ device: "mobile", region: "eu-central", gpcEnabled: true }),
    gpcComparisonEnabled: true,
    shieldsComparisonEnabled: true,
    consentComparisonEnabled: true,
    turnstileRequired: false,
    turnstileToken: ""
  });
  assert.deepEqual(single, {
    url: "https://example.com/",
    device: "mobile",
    region: "eu-central",
    gpcEnabled: true,
    consentMode: "observe",
    activeInputProbe: false,
    comparisons: []
  });

  // GPC diff forces baseline gpcEnabled=false so the comparison arm isolates Sec-GPC: 1.
  const gpc = buildV3ScanRequestPayload({
    targetUrl: "https://example.com/",
    form: baseForm({ gpcEnabled: true, compareGpc: true }),
    gpcComparisonEnabled: true,
    shieldsComparisonEnabled: true,
    consentComparisonEnabled: true,
    turnstileRequired: true,
    turnstileToken: "ts-tok"
  });
  assert.deepEqual(gpc, {
    url: "https://example.com/",
    device: "desktop",
    region: "auto",
    gpcEnabled: false,
    consentMode: "observe",
    activeInputProbe: false,
    comparisons: ["gpc"],
    turnstileToken: "ts-tok"
  });

  const shieldsAgg = buildV3ScanRequestPayload({
    targetUrl: "https://example.com/",
    form: baseForm({ compareShields: true, shieldsStrength: "aggressive" }),
    gpcComparisonEnabled: true,
    shieldsComparisonEnabled: true,
    consentComparisonEnabled: true,
    turnstileRequired: false,
    turnstileToken: ""
  });
  assert.deepEqual(shieldsAgg.comparisons, ["shields-aggressive"]);

  assert.throws(() => buildV3ScanRequestPayload({
    targetUrl: "https://example.com/",
    form: baseForm({ compareConsent: true }),
    gpcComparisonEnabled: true,
    shieldsComparisonEnabled: true,
    consentComparisonEnabled: true,
    turnstileRequired: false,
    turnstileToken: ""
  }), /observe consent controls only/);
});

test("submitV3RuntimeScan posts to /api/v3/scan, forwards headers, validates report, and surfaces declared causes", async () => {
  const report = makeSyntheticReportV3({ scannedAt: new Date().toISOString() });
  let capturedUrl = "";
  let capturedHeaders: Record<string, string> = {};
  const result = await submitV3RuntimeScan({
    targetUrl: report.targetUrl,
    form: baseForm({ accessKey: "secret-key", gpcEnabled: false, activeInputProbe: true }),
    gpcComparisonEnabled: true,
    shieldsComparisonEnabled: true,
    consentComparisonEnabled: true,
    scannerRequiresAccessKey: true,
    turnstileRequired: true,
    turnstileToken: "ts-token",
    resolveApiUrl: (p) => `https://scan.example.test${p}`,
    fetcher: async (url, init) => {
      capturedUrl = url;
      capturedHeaders = (init.headers ?? {}) as Record<string, string>;
      return new Response(
        JSON.stringify(fixtureReceiptV3(report, JSON.parse(String(init.body)).requestId)),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
  });
  assert.equal(capturedUrl, "https://scan.example.test/api/v3/scan");
  assert.equal(capturedHeaders["cf-turnstile-response"], "ts-token");
  assert.equal(capturedHeaders["x-site-behavior-lab-access-token"], "secret-key");
  assert.equal(result.reportId, report.reportId);
  assert.equal(result.sharePath, `/v3/reports/${report.reportId}`);

  // Server failure with declared cause + retryAfterSeconds surfaces as ScanRequestError.
  await assert.rejects(
    () =>
      submitV3RuntimeScan({
        targetUrl: "http://127.0.0.1/",
        form: baseForm(),
        gpcComparisonEnabled: true,
        shieldsComparisonEnabled: true,
        consentComparisonEnabled: true,
        scannerRequiresAccessKey: false,
        turnstileRequired: false,
        turnstileToken: "",
        resolveApiUrl: (p) => p,
        fetcher: async () =>
          new Response(
            JSON.stringify({
              ok: false,
              error: "Local and private network targets are blocked.",
              cause: "private-target"
            }),
            { status: 400, headers: { "content-type": "application/json" } }
          )
      }),
    (err: unknown) => err instanceof ScanRequestError && err.failureCause === "private-target"
  );
});

test("homepage scan UI exposes polite cancellation and dismissible recovery banner", () => {
  const hook = source("app/_hooks/use-scan-runtime.ts");
  const banner = source("app/_components/scan-recovery-banner.tsx");
  const app = source("app/site-behavior-app.tsx");

  assert.match(hook, /function cancelActiveScan\(\): void[\s\S]*operationOwnerRef\.current\.cancelCurrent\(\)[\s\S]*setScanNotice\(STOPPED_WAITING_V3\)/);
  assert.match(hook, /function dismissBanner\(\): void/);
  assert.match(banner, /Dismiss/);
  assert.match(app, /if \(submittedUrl\) return dismissBanner\(\);/);
  assert.match(app, /document\.getElementById\("report-tools"\)/);
  assert.match(app, /onCancel=\{scanning \? cancelActiveScan : undefined\}/);
});

test("unavailable or interrupted readers cannot spend a visit", async () => {
  const controller = new AbortController();
  let posts = 0;
  const request = (prepareViewer: () => Promise<unknown>) => submitV3RuntimeScan({
    targetUrl: "https://site.example/",
    form: baseForm({}),
    gpcComparisonEnabled: false,
    shieldsComparisonEnabled: false,
    scannerRequiresAccessKey: false,
    turnstileRequired: false,
    turnstileToken: "",
    resolveApiUrl: p => p,
    signal: controller.signal,
    prepareViewer,
    fetcher: async () => { posts++; throw new Error("unexpected request"); }
  });
  await assert.rejects(request(async () => { throw new Error("missing chunk"); }), /No visit was requested/);
  const load = Promise.withResolvers<void>();
  const interrupted = request(() => load.promise);
  controller.abort();
  await assert.rejects(interrupted, { name: "AbortError" });
  load.resolve();
  assert.equal(posts, 0);
});

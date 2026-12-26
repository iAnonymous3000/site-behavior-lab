import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

import { adblockListMeta } from "./adblock-engine";
import { NODE_ADBLOCK_ENGINE_VERSION, NODE_PLAYWRIGHT_VERSION } from "./legacy-methodology";
import { checkFidelityScannerV3, scanFidelityV3 } from "./scanner-fidelity-v3";
import { LIVE_SCAN_CONTRACT_V3 } from "./v3/live-contract";
import { mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fixtureReceiptV3, makeSyntheticReportV3 } from "./v3-test-fixtures";
import { loadTsxModule, renderTsxComponent } from "./v3-test-render";
import { GLOBAL_ENTITY_CATALOG_V3_STATS } from "./v3/entity-catalog";
import { toPublicScanReportV3 } from "./v3/public-report";
import { buildArmSummaryV3, buildComparisonDeltaV3 } from "./v3/scanner/summary";
import { validateScanReportV3, type ScanReportV3 } from "./v3/schema";

type Site = { url: string; shape: string };
type Scan = Awaited<ReturnType<typeof scanFidelityV3>>;
type Mode = Parameters<typeof scanFidelityV3>[0]["mode"];
type Tagged =
  | Extract<Scan, { kind: "answered" }>
  | { kind: "refused" | "scanner-failure"; reason: string };

const nativeImport = new Function("specifier", "return import(specifier)") as (specifier: string) => Promise<any>;
const helpers = nativeImport(pathToFileURL(path.join(process.cwd(), "scripts/scanner-fidelity-response.mjs")).href) as Promise<{
  attemptScanRequest(scan: () => Promise<Scan>): Promise<Tagged>;
  attemptRecord(site: Site, repetition: number, result: Tagged): Record<string, unknown>;
  collectFidelityAttempts(sites: Site[], repetitions: number, scan: (input: Site) => Promise<Scan>,
    record: (row: Record<string, unknown>) => void): Promise<void>;
  fidelityCheckpoint(output: string): (snapshot: unknown) => void;
  fidelityGate(attempts: unknown[], targets: number, repetitions: number, minimum: number): {
    outcome: string; answeredTargets: number; repeatableTargets: number;
  };
}>;
const sweepCauses = nativeImport(
  pathToFileURL(path.join(process.cwd(), "scripts/calibration-reliability-sweep-response-lib.mjs")).href
) as Promise<{ SWEEP_TARGET_FAILURE_CAUSES: readonly string[]; SWEEP_SCAN_CAUSE_DISPOSITIONS: Record<string, string> }>;

const refusal = (status: number, cause?: string, error = "The scanner refused this scan.") =>
  Response.json({ ok: false, error, ...(cause === undefined ? {} : { cause }) }, { status });

const base = { origin: "https://scanner.example", url: "https://shop.example/", device: "desktop", expectedBuildCommit: "a".repeat(40) } as const;

async function classify(response: Response): Promise<Tagged> {
  const { attemptScanRequest } = await helpers;
  return attemptScanRequest(() => scanFidelityV3({ ...base, mode: "single", fetchImpl: async () => response }));
}

function fixture(mode: Mode = "single") {
  const report = makeSyntheticReportV3({ scannedAt: new Date().toISOString() });
  report.provenance.buildCommit = base.expectedBuildCommit;
  Object.assign(report.provenance.engineVersions, {
    adblockRust: NODE_ADBLOCK_ENGINE_VERSION,
    playwright: NODE_PLAYWRIGHT_VERSION,
    filterListsDigest: adblockListMeta()!.manifestDigest,
    entityCatalogDigest: GLOBAL_ENTITY_CATALOG_V3_STATS.digest
  });
  const lead = report.leadArm;
  lead.probes.policy = { status: "unavailable", reason: "no-policy-link-found" };
  lead.phases[4].status = "partial";
  lead.probes.adblockLists = { status: "complete" };
  if (mode !== "single") {
    const variant = structuredClone(lead);
    variant.conditions.policyCheck = false;
    variant.probes.policy = { status: "skipped", reason: "probe-disabled" };
    variant.phases[4].status = "skipped";
    report.comparisonArms.push(variant);
    variant.armId = mode === "gpc" ? "gpc-enabled" : "shields-standard";
    if (mode === "gpc") {
      variant.conditions.gpcEnabled = true;
      variant.gpcPageReadback = true;
      variant.network[0].requestHeaders.secGpc = "1";
    }
    if (mode === "shields") variant.conditions.shieldsMode = "standard";
    report.comparisons.push(buildComparisonDeltaV3(lead, variant, mode === "gpc" ? "gpc" : "shields-standard"));
  }
  return toPublicScanReportV3(report);
}

async function evaluate(report: ScanReportV3, options: {
  mode?: Mode; activeInputProbe?: boolean; saved?: ScanReportV3; description?: string; apiPath?: string; cacheControl?: string;
} = {}) {
  const mode = options.mode ?? "single";
  // Fixtures are structurally valid. A negative control must reach the
  // semantic checks rather than failing the client's shape guard.
  assert.deepEqual(validateScanReportV3(report), []);
  const { reportId } = report;
  const apiPath = `/api/v3/reports/${reportId}`;
  const sharePath = `/v3/reports/${reportId}`;
  const calls: string[] = [];
  const result = await scanFidelityV3({
    ...base, mode, activeInputProbe: options.activeInputProbe ?? true,
    fetchImpl: async (url, init) => {
      calls.push(String(url));
      assert.equal(init?.redirect, "error");
      if (url === base.origin + "/api/v3/scan") {
        assert.equal(init.method, "POST");
        const { requestId, ...requested } = JSON.parse(String(init.body));
        assert.match(requestId, /^[a-f0-9]{32}$/);
        assert.deepEqual(requested, {
          receiptVersion: 1, expectedScannerVersion: "sbl-v3.38.0",
          url: base.url, region: "auto", device: "desktop", gpcEnabled: false, activeInputProbe: options.activeInputProbe ?? true,
          consentMode: "observe", comparisons: { single: [], gpc: ["gpc"], shields: ["shields-standard"] }[mode]
        });
        return Response.json({ ...fixtureReceiptV3(report, requestId), apiPath: options.apiPath ?? apiPath });
      }
      if (url === base.origin + apiPath) {
        return Response.json(options.saved ?? report, { headers: { "cache-control": options.cacheControl ?? "private, no-store" } });
      }
      assert.equal(url, base.origin + sharePath);
      const page = loadTsxModule<{
        generateMetadata(ctx: { params: Promise<{ id: string }> }): Promise<{ description?: string }>;
      }>("app/v3/reports/[id]/page.tsx", {
        "@/lib/v3/runtime/store-context": {
          getV3RuntimeContext: async () => ({}),
          loadServableReportV3: async () => ({ report, visibility: "unlisted", expiresAt: new Date(Date.now() + 86_400_000).toISOString() })
        }
      });
      const metadata = await page.generateMetadata({ params: Promise.resolve({ id: reportId }) });
      const body = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", { report });
      return new Response(`<meta name="description" content="${options.description ?? metadata.description}">${body}`);
    }
  });
  assert.equal(result.kind, "answered");
  assert.deepEqual(calls, ["/api/v3/scan", apiPath, sharePath].map((path) => base.origin + path));
  return result;
}

test("a refusal is the target's only when its declared cause is a ruled target cause, whatever the status", async () => {
  // The service answers a page that did not load with 504 and a failed page
  // load with 502. A status rule would turn third-party downtime into a red
  // gate; the declared cause is what the owner ruled on.
  assert.equal((await classify(refusal(504, "page-load-timeout"))).kind, "refused");
  assert.equal((await classify(refusal(502, "page-load-failed"))).kind, "refused");
  assert.equal((await classify(refusal(400, "private-target"))).kind, "refused");

  // Every ruled target cause, read from the sweep module rather than restated
  // here, is a refusal at a 5xx status.
  const { SWEEP_TARGET_FAILURE_CAUSES } = await sweepCauses;
  assert.ok(SWEEP_TARGET_FAILURE_CAUSES.length > 0, "the ruled target causes must not be empty");
  for (const cause of SWEEP_TARGET_FAILURE_CAUSES) {
    assert.equal((await classify(refusal(503, cause))).kind, "refused", cause);
  }
});

test("every other refusal, and every throw, is a scanner failure", async () => {
  assert.equal((await classify(refusal(503, "scanner-busy"))).kind, "scanner-failure", "a busy scanner");
  assert.equal((await classify(refusal(429, "request-limit"))).kind, "scanner-failure", "the scanner's own limit");
  assert.equal((await classify(refusal(500, "service-error"))).kind, "scanner-failure", "a service error");
  assert.equal(
    (await classify(refusal(500, "report-redaction-unstable"))).kind,
    "scanner-failure",
    "the scanner losing its own measurement"
  );
  assert.equal((await classify(refusal(502))).kind, "scanner-failure", "a cause-less 502");
  assert.equal(
    (await classify(refusal(400, undefined, "Host does not resolve."))).kind,
    "scanner-failure",
    "a cause-less 4xx"
  );
  assert.equal(
    (await classify(new Response("<html>bad gateway</html>", { status: 500 }))).kind,
    "scanner-failure",
    "an unreadable 5xx body"
  );
  assert.equal(
    (await classify(new Response("<html>not a report</html>"))).kind,
    "scanner-failure",
    "an unreadable 200 body"
  );

  // Every declared cause the sweep does not rule a target cause.
  const { SWEEP_SCAN_CAUSE_DISPOSITIONS, SWEEP_TARGET_FAILURE_CAUSES } = await sweepCauses;
  const others = Object.keys(SWEEP_SCAN_CAUSE_DISPOSITIONS).filter((cause) => !SWEEP_TARGET_FAILURE_CAUSES.includes(cause));
  assert.ok(others.length > 0);
  for (const cause of others) {
    assert.equal((await classify(refusal(503, cause))).kind, "scanner-failure", cause);
  }
});

test("a driver timeout or a transport error is a scanner failure, never a skipped target", async () => {
  const { attemptScanRequest } = await helpers;
  const timeout = await attemptScanRequest(async () => {
    throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
  });
  assert.equal(timeout.kind, "scanner-failure");
  const transport = await attemptScanRequest(async () => {
    throw new TypeError("fetch failed");
  });
  assert.equal(transport.kind, "scanner-failure");
  assert.match((transport as { reason: string }).reason, /fetch failed/);
});

test("an ordinary fidelity visit checks observation without typing or a consent click", async () => {
  const report = fixture();
  const arm = report.leadArm;
  arm.conditions.activeInputProbe = false;
  arm.phases[3].status = "skipped";
  arm.keystrokes = { fieldsTyped: 0, iframeFieldsTyped: 0, shadowDomFieldsTyped: 0, fieldTypes: [], leaks: [] };
  arm.probes.keystrokes = { status: "skipped", reason: "probe-disabled" };
  const observed = toPublicScanReportV3(report);
  assert.deepEqual((await evaluate(observed, { activeInputProbe: false })).evaluation.failures, []);
  await assert.rejects(evaluate(observed, { activeInputProbe: true }), /did not match/);
});

test("all supported v3 modes use the UI request, read stored JSON and check the rendered report", async () => {
  for (const mode of ["single", "gpc", "shields"] as const) {
    const { evaluation } = await evaluate(fixture(mode), { mode });
    assert.deepEqual(evaluation.failures, [], mode);
    assert.deepEqual(evaluation.censored, ["policy"]);
    assert.equal(evaluation.observation.requestComplete, true);
  }
});

test("preview counts distinguish one domain, a measured zero and an unknown count", async () => {
  const report = fixture();
  const lead = report.leadArm;
  const description = "Site Behavior Lab report for shop.example: ";
  assert.equal(lead.summary.thirdPartyDomains, 1);
  for (const incorrect of ["1 third-party domains.", "0 third-party domains.", "1 third-party domainless."]) {
    assert.match((await evaluate(report, { description: description + incorrect })).evaluation.failures.join(), /rendered/);
  }
  lead.network = lead.network.filter(request => !request.thirdParty);
  lead.summary = buildArmSummaryV3({ ...lead, firstPartyDomain: report.canonicalDomain });
  assert.equal(lead.summary.thirdPartyDomains, 0);
  assert.deepEqual((await evaluate(toPublicScanReportV3(report))).evaluation.failures, []);
  for (const name of ["network", "beacons", "cname", "keystrokes"] as const) {
    lead.probes[name] = { status: "partial", reason: "request-cap-reached" };
  }
  lead.probes.network.omittedCount = 1;
  const partial = toPublicScanReportV3(report);
  assert.deepEqual((await evaluate(partial)).evaluation.failures, []);
  for (const incorrect of ["0 third-party domains.", "at least 0 third-party domains."]) {
    assert.match((await evaluate(partial, { description: description + incorrect })).evaluation.failures.join(), /rendered/);
  }
});

test("a failed visit is an answered report, distinct from a target refusal", async () => {
  const report = fixture();
  report.leadArm.httpStatus = 403;
  report.leadArm.loadOutcome = "http-error";
  report.leadArm.phases[0].status = "partial";
  for (const coverage of Object.values(report.leadArm.probes)) {
    if (coverage.status === "complete") Object.assign(coverage, { status: "partial", reason: "http-error" });
  }
  const failed = toPublicScanReportV3(report);
  const result = await evaluate(failed);
  assert.deepEqual(result.evaluation.failures, []);
  assert.equal(result.evaluation.observation.requestComplete, false);
  assert.deepEqual(result.evaluation.observation.loadOutcomes, ["http-error"]);
  const misleading = await evaluate(failed, { description: "Site Behavior Lab multi-arm report for shop.example: 1 third-party domains." });
  assert.match(misleading.evaluation.failures.join(), /rendered/);
  failed.leadArm.probes.storage = { status: "complete" };
  assert.match((await evaluate(failed)).evaluation.failures.join(), /storage incorrectly marked complete/);
  assert.deepEqual(await classify(refusal(400, "target-unreachable", "Host does not resolve.")), {
    kind: "refused", reason: "Host does not resolve."
  });
});

test("a successful load requires a completed passive visit and a plausible HTTP status", async () => {
  const report = fixture();
  report.leadArm.phases[0].status = "failed";
  assert.match((await evaluate(report)).evaluation.failures.join(), /passive visit/);
  // Remove cookies attributed to the missing phase so the fidelity check
  // reaches the passive visit assertion.
  report.leadArm.cookies = [];
  report.leadArm.summary = buildArmSummaryV3({ ...report.leadArm, firstPartyDomain: report.canonicalDomain });
  report.leadArm.phases = [];
  assert.match((await evaluate(report)).evaluation.failures.join(), /passive visit/);
});

test("an invalid HTTP status or a successful visit with an error response stops at client validation", async () => {
  for (const httpStatus of [0, 403]) {
    const report = fixture();
    report.leadArm.httpStatus = httpStatus;
    await assert.rejects(scanFidelityV3({
      ...base, mode: "single",
      fetchImpl: async () => Response.json({ ok: true, reportId: report.reportId, report })
    }), httpStatus === 0 ? /failed validation.*httpStatus/ : /failed validation.*HTTP 403/);
  }
});

test("the canonical domain follows cross-site redirects and cannot be supplied by an unrelated report", async () => {
  const report = fixture();
  report.finalUrl = report.leadArm.finalUrl = "https://www.destination.example/welcome";
  report.canonicalDomain = "destination.example";
  const redirected = toPublicScanReportV3(report);
  assert.deepEqual((await evaluate(redirected)).evaluation.failures, []);
  redirected.canonicalDomain = "unrelated.example";
  await assert.rejects(evaluate(redirected), /did not match/);
});

test("a self-consistent empty network cannot support a complete successful load", async () => {
  const report = fixture();
  report.leadArm.network = [];
  report.leadArm.summary = buildArmSummaryV3({ ...report.leadArm, firstPartyDomain: report.canonicalDomain });
  const empty = toPublicScanReportV3(report);
  assert.match((await evaluate(empty)).evaluation.failures.join(), /no network observations/);
});

test("a successful arm records the full phase sequence and backs complete probes with completed phases", async () => {
  const report = fixture();
  const [passive, consent, , typing] = report.leadArm.phases;
  for (const phase of [consent, typing]) {
    phase.status = "skipped";
    assert.match((await evaluate(report)).evaluation.failures.join(), /incomplete phase/);
    phase.status = "completed";
  }
  report.leadArm.phases = [passive];
  assert.match((await evaluate(report)).evaluation.failures.join(), /phase sequence/);
});

test("a skipped filter engine or a different scanner version invalidates the live contract", async () => {
  const skipped = fixture();
  skipped.leadArm.probes.adblockLists = { status: "skipped", reason: "no-filter-lists" };
  assert.match((await evaluate(skipped)).evaluation.failures.join(), /filter list coverage/);
  for (const version of ["sbl-v3.4.0", "sbl-v3.5.0", "sbl-v3.24.0", "sbl-v3.25.0", "sbl-v999.0.0"]) {
    const other = fixture();
    other.provenance.scannerVersion = version;
    await assert.rejects(evaluate(other), /did not match/, version);
  }
});

test("an interrupted scroll cannot qualify a repeat even with complete network capture", async () => {
  for (const mode of ["single", "gpc", "shields"] as const) {
    const report = fixture(mode);
    const arm = report.comparisonArms[0] ?? report.leadArm;
    Object.assign(arm.phases[2], { status: "partial", reason: "scroll-timeout" });
    const projected = toPublicScanReportV3(report);
    assert.deepEqual(projected.comparisons, []);
    const { evaluation } = await evaluate(projected, { mode });
    assert.deepEqual(evaluation.failures, [], mode);
    assert.deepEqual(evaluation.censored, ["policy", "scroll"]);
    assert.equal(evaluation.observation.requestComplete, false);
  }
});

test("unverified documents in either visit cannot qualify a repeat, even at the same URL", async () => {
  for (const mode of ["single", "gpc", "shields"] as const) {
    const report = fixture(mode);
    const arm = report.comparisonArms[0] ?? report.leadArm;
    arm.gpcPageReadback = null;
    arm.gpcPageReadbackReason = mode === "single" || mode === "shields" ? "document-changed" : "document-unverified";
    const projected = toPublicScanReportV3(report);
    assert.deepEqual(projected.comparisons, []);
    const { evaluation } = await evaluate(projected, { mode });
    assert.deepEqual(evaluation.failures, [], mode);
    assert.deepEqual(evaluation.censored, ["document", "policy"]);
    assert.equal(evaluation.observation.requestComplete, false);
  }
});

test("a shared proxy loss cannot support a visit-local omission count", async () => {
  const report = fixture();
  report.leadArm.probes.network = { status: "partial", reason: "proxy-capture-limit-reached", omittedCount: 2 };
  assert.match((await evaluate(report)).evaluation.failures.join(), /network omission count/);
});

test("partial network capture bounds dependent probes, rendered counts and comparison eligibility", async () => {
  const report = fixture("gpc");
  assert.equal(report.comparisons[0]?.axis, "gpc", "start with an eligible control");
  for (const name of ["network", "beacons", "cname", "keystrokes"] as const) {
    report.leadArm.probes[name] = { status: "partial", reason: "request-cap-reached" };
  }
  report.leadArm.probes.network.omittedCount = 1;
  const delta = report.comparisons.pop()!;
  const partial = toPublicScanReportV3(report);
  assert.deepEqual((await evaluate(partial, { mode: "gpc" })).evaluation.failures, []);
  partial.comparisons.push(delta);
  await assert.rejects(evaluate(partial, { mode: "gpc" }), /comparisons\[0\] is unsupported/);
  partial.comparisons.pop();
  partial.leadArm.probes.beacons = { status: "complete" };
  partial.leadArm.probes.cname = { status: "partial" };
  const failures = (await evaluate(partial, {
    mode: "gpc", description: "Site Behavior Lab multi-arm report for shop.example: 1 third-party domains."
  })).evaluation.failures.join();
  for (const issue of ["beacons", "cname", "rendered"]) assert.ok(failures.includes(issue), issue);
});

test("omitted redirect payloads can limit typing without truncating network capture", async () => {
  const report = fixture();
  report.leadArm.probes.keystrokes = { status: "partial", reason: "request-cap-reached", omittedCount: 1 };
  const partial = toPublicScanReportV3(report);
  const { evaluation } = await evaluate(partial);
  assert.deepEqual(evaluation.failures, []);
  assert.equal(evaluation.observation.requestComplete, true);
  delete partial.leadArm.probes.keystrokes.omittedCount;
  assert.match((await evaluate(partial)).evaluation.failures.join(), /unsupported request cap/);
});

test("schema-valid contradictions in either arm or the public projection fail the smoke", async () => {
  const report = fixture("shields");
  report.comparisonArms[0].summary.totalRequests++;
  await assert.rejects(evaluate(report, { mode: "shields" }), /comparisonArms\[0\]\.summary\.totalRequests/);
  report.comparisonArms[0].summary.totalRequests--;
  report.comparisonArms[0].summary.distinctEntities++;
  await assert.rejects(evaluate(report, { mode: "shields" }), /comparisonArms\[0\]\.summary\.distinctEntities/);
  report.comparisonArms[0].summary.distinctEntities--;
  report.comparisonArms[0].summary.trackingRequests++;
  await assert.rejects(evaluate(report, { mode: "shields" }), /comparisonArms\[0\]\.summary\.trackingRequests/);
  report.comparisonArms[0].summary.trackingRequests--;
  report.leadArm.keystrokes.fieldsTyped = 0;
  await assert.rejects(evaluate(report, { mode: "shields" }), /leadArm\.keystrokes\.fieldsTyped/);
  report.leadArm.keystrokes.fieldsTyped = 1;
  report.comparisonArms[0].conditions.device = "mobile";
  await assert.rejects(evaluate(report, { mode: "shields" }), /comparisons\[0\] is unsupported/);
  report.comparisonArms[0].conditions.device = "desktop";
  report.leadArm.probes.storage.omittedCount = 2;
  report.leadArm.probes.network = { status: "partial", reason: "request-cap-reached" };
  report.leadArm.probes.policy = { status: "partial", reason: "arm-deadline-exceeded" };
  report.comparisons[0].requestsDelta = 9;
  await assert.rejects(evaluate(report, { mode: "shields" }), /comparisons\[0\] is unsupported/);
  report.comparisons.pop();
  report.highlights = [];
  const failures = (await evaluate(report, { mode: "shields" })).evaluation.failures.join();
  for (const issue of ["keystrokes", "storage", "highlights", "deadline", "omitted requests"]) {
    assert.ok(failures.includes(issue), failures);
  }
  await assert.rejects(evaluate(fixture(), { mode: "gpc" }), /did not match/);
});

test("reject stale, mismatched, unbound and inconsistent v3 results before they can qualify", async () => {
  const report = fixture();
  report.provenance.buildCommit = "b".repeat(40);
  report.scannedAt = "2024-01-01T00:00:00.000Z";
  report.targetUrl = "https://other.example/";
  await assert.rejects(evaluate(report), /did not match/);
  report.scannedAt = new Date().toISOString();
  await assert.rejects(evaluate(report), /did not match/);
  report.targetUrl = base.url;
  const failures = (await evaluate(report, { saved: fixture() })).evaluation.failures.join();
  for (const issue of ["provenance", "persisted JSON"]) assert.ok(failures.includes(issue), issue);
  const wrongDigest = fixture();
  wrongDigest.provenance.engineVersions.filterListsDigest = "c".repeat(64);
  assert.match((await evaluate(wrongDigest)).evaluation.failures.join(), /provenance/);
  assert.match((await evaluate(fixture(), { cacheControl: "public" })).evaluation.failures.join(), /unlisted/);
  await assert.rejects(evaluate(fixture(), { apiPath: "/another/report" }), /did not match/);
  assert.equal((await classify(Response.json({ ok: true, report: { schemaVersion: 2 } }))).kind, "scanner-failure");
  assert.equal((await classify(new Response('{"ok":false,"cause":"page-load-failed","cause":"page-load-failed","error":"gone"}'))).kind, "scanner-failure");
});

test("target refusals alone can use the coverage allowance, repeated observations must be independent", async () => {
  const { attemptRecord, fidelityGate } = await helpers;
  const site = { url: base.url, shape: "fixture" };
  const answer = await evaluate(fixture());
  const pass = attemptRecord(site, 1, answer);
  const refused = attemptRecord(site, 2, { kind: "refused", reason: "gone" });
  const broken = attemptRecord(site, 2, { kind: "scanner-failure", reason: "HTTP 502" });
  const second = { ...pass, repetition: 2, observation: { ...answer.evaluation.observation, reportId: "distinct" } };
  const other = { ...second, url: "https://other.example/", repetition: 1 };
  assert.equal(fidelityGate([pass, other, refused], 3, 1, 0).outcome, "pass");
  assert.equal(fidelityGate([pass, refused, refused], 3, 1, 0).outcome, "fail");
  assert.equal(fidelityGate([pass, other, broken], 3, 1, 0).outcome, "fail");
  assert.equal(fidelityGate([pass, second], 1, 2, 1).outcome, "pass");
  assert.equal(fidelityGate([pass, pass], 1, 2, 1).outcome, "fail");
  assert.equal(fidelityGate([pass], 1, 2, 0).outcome, "fail");
  second.observation.producerDigest = "drift";
  assert.equal(fidelityGate([pass, second], 1, 2, 1).outcome, "fail");
  answer.evaluation.failures.push("wrong count");
  assert.equal(fidelityGate([attemptRecord(site, 1, answer)], 1, 1, 0).outcome, "fail");
});

test("fidelity preflight only accepts ready health from the exact deployment and contract", async () => {
  const health = { deployment: base.expectedBuildCommit, ok: true, scansAvailable: true, liveScan: LIVE_SCAN_CONTRACT_V3 };
  const run = (response: Response) => checkFidelityScannerV3(base.origin, base.expectedBuildCommit, async (url, init) => {
    assert.equal(url, base.origin + "/api/health");
    assert.equal(init?.redirect, "error");
    assert.equal(init?.cache, "no-store");
    return response;
  });
  await run(Response.json(health));
  for (const change of [{ deployment: "b".repeat(40) }, { ok: false }, { scansAvailable: false }, { liveScan: {} }]) {
    await assert.rejects(run(Response.json({ ...health, ...change })), /No visits started/);
  }
  await assert.rejects(run(Response.json(health, { status: 503 })));
  await assert.rejects(run(new Response("x".repeat(70_000))));
});

test("a refusal or any failed arm stops repeats, preserving the planned denominator", async () => {
  const { collectFidelityAttempts, fidelityGate } = await helpers;
  const { SWEEP_TARGET_FAILURE_CAUSES } = await sweepCauses;
  const sites = ["refused", "failed", "broken", "later"].map(shape => ({ url: "https://" + shape + ".example/", shape }));
  const calls: string[] = [];
  const rows: Record<string, unknown>[] = [];
  const answer = await evaluate(fixture("gpc"), { mode: "gpc" });
  answer.evaluation.observation.loadOutcomes[1] = "http-error";
  answer.evaluation.observation.requestComplete = false;
  await collectFidelityAttempts(sites, 3, async site => {
    calls.push(site.shape);
    if (site.shape === "refused") return scanFidelityV3({ ...base, mode: "single",
      fetchImpl: async () => refusal(502, SWEEP_TARGET_FAILURE_CAUSES[0]) });
    if (site.shape === "failed") return answer;
    throw new Error("scanner unavailable");
  }, row => rows.push(row));
  assert.deepEqual(calls, ["refused", "failed", "broken"]);
  assert.deepEqual(rows.map(r => r.outcome), [
    "scan-failure", "not-attempted", "not-attempted",
    "pass", "not-attempted", "not-attempted",
    "scanner-failure", "not-attempted", "not-attempted",
    "not-attempted", "not-attempted", "not-attempted"
  ]);
  const gate = fidelityGate(rows, sites.length, 3, 0);
  assert.equal(gate.outcome, "fail");
  assert.equal(gate.answeredTargets, 1);
  assert.equal(gate.repeatableTargets, 0);
});

test("progress survives interruption and does not overwrite a competing diagnostics file", async t => {
  const { fidelityCheckpoint } = await helpers;
  const dir = mkdtempSync(path.join(tmpdir(), "sbl-fidelity-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "progress.json");
  const save = fidelityCheckpoint(file);
  save({ incomplete: true, attempts: [] });
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.throws(() => fidelityCheckpoint(file)({}), { code: "EEXIST" });
  const progress = { incomplete: true, attempts: [{ outcome: "scan-failure" }] };
  save(progress);
  const moved = file + ".moved";
  renameSync(file, moved);
  writeFileSync(file, "other", { flag: "wx" });
  assert.throws(() => save({ incomplete: false }), /changed/);
  assert.deepEqual(JSON.parse(readFileSync(moved, "utf8")), progress);
  assert.equal(readFileSync(file, "utf8"), "other");
});

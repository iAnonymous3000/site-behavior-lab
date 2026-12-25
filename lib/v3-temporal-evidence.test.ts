import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runSblCli } from "./v3/cli";
import test from "node:test";
import { loadTsxModule } from "./v3-test-render";
import { compareReportViewsV3, publicDiffV3 } from "./v3/runtime/public-diff";
import { makeSyntheticReportV3 } from "./v3-test-fixtures";
import { evaluateFailOnRulesV3 } from "./v3/cli/formatters";
import { pageMappingV3 } from "./v3/runtime/visit-pair";
import { inferFirstPartySiteDomainV3, isExcludedCnameHostV3 } from "./v3/cname-hosts";
import { matchesDomain } from "./v3/cases/library";
import { reportSiteDomainV3 } from "./v3/entity-evidence";
import { summarizeBeaconEventsV3 } from "./v3/probes/beacons";
import { diffToSarifV3 } from "./v3/cli/sarif";
import { diffScanReportsV3, evaluateDiffComparabilityV3 } from "./v3/runtime/watch-diff";
import { evaluateRepeatV3 } from "./v3/runtime/repeat-check";
import { buildArmSummaryV3, canCompareArmsV3 } from "./v3/scanner/summary";
import type { ScanArmV3, ScanReportV3 } from "./v3/schema";

function visits() {
  const before = makeSyntheticReportV3();
  before.leadArm.policy = {
    url: "https://shop.example/privacy", language: "en", textLength: 500, fromIframe: false,
    claims: [], mentionedEntities: ["Google Analytics"], unmentionedEntities: []
  };
  const after = structuredClone(before);
  after.reportId = "20261216-22222222222222222222222222222222";
  after.scannedAt = "2026-12-16T12:00:00.000Z";
  after.leadArm.fingerprinting = [{
    kind: "canvas", count: 4, realms: ["main"], apis: ["toDataURL"], scriptDomains: ["cdn.example"], evidence: {}
  }];
  after.leadArm.summary.fingerprintKindsCount = 1;
  return { before, after };
}

test("two local runs do not attest to matching exit regions", () => {
  const { before, after } = visits();
  before.provenance.egressRegion = after.provenance.egressRegion = "local";
  const result = evaluateDiffComparabilityV3(before, after);
  assert.ok(result.notes.some(note => note.includes("locations may differ")));
});

function assertWithheld(a: ScanReportV3, b: ScanReportV3, reason: RegExp) {
  for (const [previous, current] of [[a, b], [b, a]]) {
    assert.equal(canCompareArmsV3(previous.leadArm, current.leadArm), false);
    const diff = diffScanReportsV3(previous, current);
    assert.equal(diff.comparability.status, "insufficient-evidence");
    assert.match(diff.comparability.reasons.join(" "), reason);
    assert.deepEqual(diff.regressions, []);
    assert.deepEqual(diff.improvements, []);
    assert.deepEqual(evaluateFailOnRulesV3(current, diff, ["regressions"]).map(v => v.kind), ["insufficient-evidence"]);
  }
}

test("repeat GPC-on visits require the signal on the page and the navigation request", () => {
  const { before, after } = visits();
  for (const { leadArm } of [before, after]) {
    leadArm.conditions.gpcEnabled = leadArm.gpcPageReadback = true;
    leadArm.network[0].requestHeaders.secGpc = "1";
    leadArm.network[1].requestHeaders.secGpc = "1";
  }
  assert.equal(canCompareArmsV3(before.leadArm, after.leadArm), true);
  assert.equal(diffScanReportsV3(before, after).regressions[0]?.kind, "new-fingerprint-signal");
  for (const breakSignal of [
    (arm: ScanArmV3) => { arm.gpcPageReadback = null; arm.gpcPageReadbackReason = "read-timeout"; },
    (arm: ScanArmV3) => { arm.gpcPageReadback = false; },
    (arm: ScanArmV3) => { delete arm.network[0].requestHeaders.secGpc; },
    (arm: ScanArmV3) => { arm.network[0].url += "not-the-measured-page"; }
  ]) {
    const changed = structuredClone(after);
    breakSignal(changed.leadArm);
    assertWithheld(before, changed, /GPC/);
  }
  for (const report of [before, after]) {
    report.provenance.scannerVersion = "sbl-v3.5.0";
    delete report.leadArm.gpcPageReadback;
  }
  assertWithheld(before, after, /GPC/);
});

test("older passive evidence can show a network change but cannot prove a requested consent control took effect", () => {
  for (const version of ["sbl-v3.0.0", "sbl-v3.5.0"]) {
    const { before, after } = visits();
    before.provenance.scannerVersion = after.provenance.scannerVersion = version;
    const arm = after.leadArm;
    for (let i = 0; i < 5; i++) {
      const host = `tracking-${i}.example`;
      arm.network.push({ ...arm.network[1], id: i + 3, url: `https://${host}/`, domain: host, registrableDomain: host, entity: null });
    }
    arm.summary = buildArmSummaryV3(arm);
    assert.ok(diffScanReportsV3(before, after).regressions.some(r => r.kind === "third-party-domain-spike"));
    for (const { leadArm } of [before, after]) {
      leadArm.conditions.consentMode = leadArm.consent.mode = "reject-all";
      leadArm.consent.interaction = { attempted: true, clicked: true, clickedAtMs: 1300, layer: 1 };
      leadArm.consent.verification.consistency = "verified";
      leadArm.consent.verification.tcf = { present: true, gdprApplies: true, eventStatus: "useractioncomplete", state: "denied" };
    }
    // The old scanner could record a dispatched click without establishing activation.
    const diff = diffScanReportsV3(before, after);
    assert.equal(diff.comparability.status, "insufficient-evidence");
    assert.match(diff.comparability.reasons.join(" "), /activation/);
    assert.deepEqual(diff.regressions, []);
    assert.deepEqual(diffScanReportsV3(after, before).improvements, []);
  }
});

test("a saved consent setting alone cannot establish a post-choice comparison", () => {
  const { before, after } = visits();
  for (const { leadArm } of [before, after]) {
    const { consent } = leadArm;
    leadArm.conditions.consentMode = consent.mode = "accept-all";
    consent.interaction = { attempted: true, clicked: true, clickedAtMs: 1300, layer: 1 };
    consent.verification.consistency = "verified";
    consent.verification.tcf = { present: true, gdprApplies: true, eventStatus: "useractioncomplete", state: "granted" };
  }
  assert.equal(diffScanReportsV3(before, after).comparability.status, "comparable");
  for (const breakChoice of [
    (arm: ScanArmV3) => { arm.consent.interaction = { attempted: true, clicked: false, layer: null }; },
    (arm: ScanArmV3) => { arm.consent.verification.tcf.state = "denied"; },
    (arm: ScanArmV3) => { arm.consent.verification.consistency = "inconclusive"; },
    (arm: ScanArmV3) => { arm.probes.consent.omittedCount = 1; }
  ]) {
    const changed = structuredClone(after);
    breakChoice(changed.leadArm);
    assertWithheld(before, changed, /consent/);
  }
});

test("even a complete probe label cannot override missing phases or discovery limitations in a comparison", () => {
  for (const impair of [
    (arm: ScanArmV3) => { arm.phases = arm.phases.filter(p => p.name !== "active-input"); },
    (arm: ScanArmV3) => { arm.keystrokes.discovery = { limits: ["input-field-limit"], searchExcluded: 0 }; },
    (arm: ScanArmV3) => { arm.probes.websockets = { status: "partial", reason: "worker-requests-unobserved" }; }
  ]) {
    const { before, after } = visits();
    assert.equal(diffScanReportsV3(before, after).comparability.families.keystrokes.status, "comparable");
    impair(after.leadArm);
    const result = diffScanReportsV3(before, after);
    assert.equal(result.comparability.families.keystrokes.status, "insufficient-evidence");
    assert.equal(result.regressions[0]?.kind, "new-fingerprint-signal");
  }
});

test("first-party attribution follows the landed visit and respects registrable www labels", () => {
  for (const domain of ["www.gov.uk", "www.github.io"]) {
    assert.equal(inferFirstPartySiteDomainV3({ canonicalDomain: domain }), domain);
    assert.equal(isExcludedCnameHostV3(domain.slice(4), domain), false);
    const report = makeSyntheticReportV3();
    report.leadArm.finalUrl = "https://" + domain;
    assert.equal(reportSiteDomainV3(report, report.leadArm), domain);
  }
  assert.ok(matchesDomain("gov.uk", "www.gov.uk"));
  assert.ok(!matchesDomain("github.io", "www.github.io"));
});

test("a page mapping only aligns the declared first-party endpoint", () => {
  const { before, after } = visits();
  after.finalUrl = after.targetUrl = after.leadArm.finalUrl = "https://staging.shop.example/";
  const mapping = pageMappingV3(before.targetUrl, after.targetUrl);
  const beacons = (origin: string) => summarizeBeaconEventsV3([{
    url: origin + "g/collect?v=2&tid=G-FIXTURE1&en=page_view", method: "GET", phase: "passive-load", thirdParty: false
  }]);
  before.leadArm.beacons = beacons(before.finalUrl);
  after.leadArm.beacons = beacons(after.finalUrl);
  const patterns = () => diffScanReportsV3(before, after, mapping).regressions.filter(r => r.kind === "new-server-side-tagging");
  assert.equal(patterns().length, 0);
  after.leadArm.beacons = beacons("https://metrics.shop.example/");
  assert.equal(patterns().length, 1);
});

test("only explicit full-page environment mappings admit cross-origin comparisons", () => {
  const { before, after } = visits();
  after.finalUrl = after.leadArm.finalUrl = "https://shop.example/?view=another#section";
  assert.equal(diffScanReportsV3(before, after).comparability.status, "insufficient-evidence");
  after.finalUrl = after.leadArm.finalUrl = "https://shop.example/login";
  assertWithheld(before, after, /final pages/);
  after.finalUrl = after.leadArm.finalUrl = "https://staging.shop.example/";
  assertWithheld(before, after, /final pages/);
  after.targetUrl = after.finalUrl;
  after.canonicalDomain = "staging.shop.example";
  const unmapped = diffScanReportsV3(before, after);
  assert.equal(unmapped.comparability.status, "insufficient-evidence");
  assert.match(JSON.stringify(diffToSarifV3(unmapped)), /different domains/);
  assert.deepEqual(unmapped.regressions, []);
  const mapping = pageMappingV3(before.targetUrl, after.targetUrl);
  const diff = diffScanReportsV3(before, after, mapping);
  assert.equal(diff.comparability.status, "comparable");
  assert.equal(diff.comparability.basis, "mapped-pages");
  assert.match(diff.comparability.notes.join(" "), /different domains/);
  assert.equal(diff.regressions[0]?.kind, "new-fingerprint-signal");
  after.finalUrl = after.leadArm.finalUrl = "https://staging.shop.example/login";
  assertWithheld(before, after, /final pages/);
  assert.equal(diffScanReportsV3(before, after, mapping).comparability.status, "insufficient-evidence");
  assert.throws(() => pageMappingV3(before.targetUrl, "https://staging.example/?private=1"));
});

test("a good pair cannot become a directional alert with reversed time, a reduced subject or a changed method", () => {
  const { before, after } = visits();
  assert.equal(diffScanReportsV3(before, after).regressions[0]?.kind, "new-fingerprint-signal");
  assert.deepEqual(diffScanReportsV3(after, before).improvements, []);
  for (const alter of [
    (r: ScanReportV3) => { r.scannedAt = before.scannedAt; },
    (r: ScanReportV3) => { r.scannedAt = "2026-02-30T00:00:00Z"; },
    (r: ScanReportV3) => { r.finalUrl = "https://shop.example/elsewhere"; },
    (r: ScanReportV3) => { r.targetUrl = "https://shop.example/start"; },
    (r: ScanReportV3) => { r.targetUrl = "https://other.example/"; },
    (r: ScanReportV3) => { r.provenance.egressRegion = "other"; },
    (r: ScanReportV3) => { r.provenance.engineVersions.chromium = "changed"; },
    (r: ScanReportV3) => { r.provenance.acquisition = "cli"; },
    (r: ScanReportV3) => { r.provenance.pageIdentityReduced = true; },
    (r: ScanReportV3) => { r.leadArm.keystrokes.discovery = { limits: [], searchExcluded: 0, scenarioSha256: "d".repeat(64) }; }
  ]) {
    const altered = structuredClone(after);
    alter(altered);
    const diff = diffScanReportsV3(before, altered);
    assert.equal(diff.comparability.status, "insufficient-evidence");
    assert.deepEqual(diff.regressions, []);
    assert.deepEqual(diff.improvements, []);
    assert.ok(evaluateFailOnRulesV3(altered, diff, ["new-entities", "regressions"]).every(x => x.kind === "insufficient-evidence"));
  }
  after.provenance.pageIdentityReduced = before.provenance.pageIdentityReduced = true;
  after.provenance.scenarioSha256 = before.provenance.scenarioSha256 = "c".repeat(64);
  assert.equal(diffScanReportsV3(before, after).regressions[0]?.kind, "new-fingerprint-signal");
});

test("a different scroll or typing setting cannot produce a new fingerprint regression", () => {
  for (const condition of ["scrollCheck", "activeInputProbe"] as const) {
    const { before, after } = visits();
    after.leadArm.conditions[condition] = false;
    assertWithheld(before, after, /settings differed/);
  }
});

test("a complete status cannot erase omitted rows or a coverage reason, and independent evidence survives", () => {
  const { before, after } = visits();
  after.leadArm.probes.fingerprinting.omittedCount = 1;
  const fp = diffScanReportsV3(before, after);
  assert.deepEqual(fp.regressions, []);
  assert.match(fp.comparability.families.fingerprinting.reasons.join(" "), /1 omitted/);
  assert.equal(fp.comparability.families.network.status, "comparable");
  after.leadArm.probes.fingerprinting.omittedCount = 0;
  after.leadArm.probes.network.reason = "request-cap-reached";
  const gap = diffScanReportsV3(before, after);
  for (const name of ["network", "keystrokes", "cname", "beacons", "entities", "policy"] as const) {
    assert.equal(gap.comparability.families[name].status, "insufficient-evidence", name);
  }
  assert.equal(gap.comparability.families.cookies.status, "comparable");
  assert.equal(gap.regressions[0]?.kind, "new-fingerprint-signal");
});

test("contradictory request totals cannot create a spike or an improvement in a raw report diff", () => {
  const { before, after } = visits();
  const summary = after.leadArm.summary;
  summary.totalRequests += 5;
  summary.thirdPartyRequests += 5;
  summary.thirdPartyDomains += 5;
  for (const [a, b] of [[before, after], [after, before]]) {
    const diff = diffScanReportsV3(a, b);
    assert.equal(diff.comparability.families.network.status, "insufficient-evidence");
    assert.equal(diff.metrics.totalRequestsDelta, 0);
    assert.equal(diff.metrics.thirdPartyRequestsDelta, 0);
    assert.equal(diff.metrics.thirdPartyDomainsDelta, 0);
    assert.equal(diff.regressions.some(r => r.kind === "third-party-domain-spike"), false);
    assert.equal(diff.improvements.some(s => s.includes("Third-party domains")), false);
  }
});

test("cookie deltas follow the retained rows while a contradictory summary withholds only that family", () => {
  for (const field of ["cookiesTotal", "longLivedCookies"] as const) {
    const { before, after } = visits();
    after.leadArm.summary[field] += 4;
    const diff = diffScanReportsV3(before, after);
    assert.equal(diff.comparability.families.cookies.status, "insufficient-evidence");
    assert.equal(diff.metrics.cookiesDelta, 0);
    assert.equal(diff.metrics.longLivedCookiesDelta, 0);
    assert.equal(diff.regressions[0]?.kind, "new-fingerprint-signal");
  }
});

test("a repeat describes recurrence of an alert category without suppressing a one-off observation", () => {
  const { before, after } = visits();
  const again = (source: ScanReportV3) => ({
    ...structuredClone(source), reportId: "20261217-" + "3".repeat(32), scannedAt: "2026-12-17T12:00:00.000Z"
  });
  const quiet = { ...structuredClone(before), reportId: after.reportId, scannedAt: after.scannedAt };
  for (const [first, last, expected] of [
    [after, again(after), "both"], [after, again(before), "first-only"],
    [quiet, again(after), "repeat-only"], [quiet, again(before), "neither"]
  ] as const) {
    const result = evaluateRepeatV3(before, first, last);
    const match = result.checks.find(c => c.rule === "new-fingerprint-signal")!;
    assert.equal(match.result, expected);
    assert.equal(result.outcome, expected === "neither" ? "pass" : "policy-violation");
    assert.match(result.notes.join(" "), /causes can differ/);
  }
  const incomplete = again(after);
  incomplete.leadArm.probes.fingerprinting = { status: "partial", reason: "worker-requests-unobserved" };
  const result = evaluateRepeatV3(before, after, incomplete);
  const fp = result.checks.find(c => c.rule === "new-fingerprint-signal")!;
  assert.equal(fp.result, "insufficient-evidence");
  assert.equal(fp.firstAlert?.kind, fp.rule);
  assert.ok(fp.reasons.length);
  assert.equal(result.outcome, "policy-violation");
  assert.equal(evaluateRepeatV3(before, quiet, incomplete).outcome, "insufficient-evidence");
});

test("repeat checks bind all three visits and permit only an explicitly mapped environment", () => {
  const { before, after } = visits();
  const repeat = structuredClone(after);
  repeat.reportId = "20261217-" + "3".repeat(32);
  repeat.scannedAt = "2026-12-17T12:00:00.000Z";
  for (const last of [after, before, { ...repeat, scannedAt: after.scannedAt }, { ...repeat, reportId: before.reportId }]) {
    const result = evaluateRepeatV3(before, after, last);
    assert.ok(result.checks.every(c => c.result === "insufficient-evidence" && c.reasons.length));
    assert.equal(result.outcome, "insufficient-evidence");
    assert.ok(result.blockers.length);
  }
  for (const visit of [after, repeat]) {
    visit.targetUrl = visit.finalUrl = visit.leadArm.finalUrl = "https://staging.shop.example/";
    visit.canonicalDomain = "staging.shop.example";
  }
  assert.equal(evaluateRepeatV3(before, after, repeat).outcome, "insufficient-evidence");
  const mapping = pageMappingV3(before.targetUrl, after.targetUrl);
  const result = evaluateRepeatV3(before, after, repeat, mapping);
  assert.equal(result.checks.find(c => c.rule === "new-fingerprint-signal")!.result, "both");
  repeat.targetUrl += "another";
  assert.ok(evaluateRepeatV3(before, after, repeat, mapping).checks.every(c => c.result === "insufficient-evidence"));
});

test("repeat reads only saved evidence and distinguishes alert, gap, pass and invalid input", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "sbl-repeat-"));
  const { before, after } = visits();
  const quiet = { ...before, scannedAt: after.scannedAt, reportId: after.reportId };
  const repeat = { ...before, scannedAt: "2026-12-17T12:00:00.000Z", reportId: "20261217-" + "3".repeat(32) };
  const files = ["baseline", "first", "later"].map(name => path.join(dir, name + ".json"));
  const run = async (inputs: string[]) => {
    let out = "", err = "";
    const code = await runSblCli(["repeat", ...inputs], { stdout: s => out += s, stderr: s => err += s });
    return { code, out, err };
  };
  try {
    await Promise.all([before, after, repeat].map((report, i) => writeFile(files[i], JSON.stringify(report))));
    const alert = await run(files);
    assert.equal(alert.code, 2, alert.err);
    assert.match(alert.out, /"first-only"/);
    assert.equal((await run([files[0], files[2], files[1]])).code, 3);
    await writeFile(files[1], JSON.stringify(quiet));
    assert.equal((await run(files)).code, 0);
    await writeFile(files[1], '{"a":0,"a":1}');
    assert.equal((await run(files)).code, 1);
    assert.equal((await run(files.slice(1))).code, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("JSON withholds unsupported families without erasing observed zeros or other results", () => {
  const { before, after } = visits();
  const compare = () => publicDiffV3(compareReportViewsV3(before, after));
  const full = compare();
  assert.equal(full.metrics.totalRequestsDelta, 0);
  assert.deepEqual(full.entitiesAdded, []);
  assert.deepEqual(full.fingerprintsAdded, ["canvas"]);
  after.leadArm.probes.fingerprinting = { status: "partial", reason: "event-cap-reached", omittedCount: 1 };
  const partial = compare();
  assert.equal(partial.comparability.status, "partial");
  assert.equal(partial.metrics.fingerprintKindsDelta, null);
  assert.equal(partial.fingerprintsAdded, null);
  assert.equal(partial.fingerprintsRemoved, null);
  assert.equal(partial.metrics.totalRequestsDelta, 0);
  assert.deepEqual(partial.entitiesAdded, []);
  after.leadArm.probes.cname = { status: "unavailable" };
  const limited = compare();
  assert.equal(limited.entitiesAdded, null);
  assert.equal(limited.metrics.cnameCloaksDelta, null);
  assert.equal(limited.metrics.totalRequestsDelta, 0);
});

test("CLI verify rejects conflicting references and missing option values", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "sbl-verify-options-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "visit.json");
  await writeFile(file, JSON.stringify(visits().after));
  for (const flag of ["--expected-sha256", "--manifest"]) {
    let stderr = "";
    assert.equal(await runSblCli(["verify", file, flag, "one", flag, "two"], {
      stdout: () => assert.fail("conflicting references"), stderr: s => stderr += s
    }), 1);
    assert.match(stderr, /only once/);
    stderr = "";
    assert.equal(await runSblCli(["verify", file, flag, "--json"], {
      stdout: () => assert.fail("missing option value"), stderr: s => stderr += s
    }), 1);
    assert.ok(stderr.includes(flag + " requires a value"), stderr);
  }
});

test("the diff API and both CLI JSON paths suppress every directional value for a reversed pair", async t => {
  const { before, after } = visits();
  const dir = await mkdtemp(path.join(os.tmpdir(), "sbl-json-diff-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const files = [path.join(dir, "late.json"), path.join(dir, "early.json")];
  await writeFile(files[0], JSON.stringify(after));
  await writeFile(files[1], JSON.stringify(before));
  const cli = async (args: string[]) => {
    let stdout = "", stderr = "";
    const status = await runSblCli(args, {
      stdout: s => stdout += s, stderr: s => stderr += s,
      scanImpl: async () => before, closeBrowserImpl: async () => {}
    });
    assert.equal(status, 0, stderr);
    return JSON.parse(stdout);
  };
  const diff = await cli(["diff", ...files, "--format", "json"]);
  assert.equal(diff.comparability.status, "insufficient-evidence");
  assert.match(diff.comparability.reasons.join(" "), /strictly later/);
  assert.equal(Object.keys(diff.metrics).length, 8);
  for (const value of Object.values(diff.metrics)) assert.equal(value, null);
  for (const key of ["entitiesAdded", "entitiesRemoved", "beaconsAdded", "beaconsRemoved", "fingerprintsAdded", "fingerprintsRemoved"]) {
    assert.equal(diff[key], null, key);
  }
  assert.deepEqual(diff.regressions, []);
  assert.deepEqual(diff.improvements, []);
  assert.deepEqual((await cli(["scan", before.targetUrl, "--diff", files[0], "--format", "json"])).diff, diff);
  const { GET } = loadTsxModule<{ GET(req: Request): Promise<Response> }>("app/api/v3/watches/diff/route.ts", {
    "@/lib/scan-limits": { clientKeyFromRequest: () => "test", assertReportReadRateLimit() {} },
    "@/lib/v3/runtime/store-context": {
      getV3RuntimeContext: async () => ({}),
      loadServableReportV3: async (_: unknown, id: string) => ({
        report: id === after.reportId ? after : before, visibility: "corpus", expiresAt: null
      })
    }
  });
  const params = new URLSearchParams({ previous: after.reportId, current: before.reportId });
  const response = await GET(new Request("https://example.test/api/v3/watches/diff?" + params));
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).diff, diff);
});

test("a proxy interruption can change the whole page, unlike a request log cap", () => {
  for (const reason of ["proxy-capture-limit-reached", "proxy-invalid-upstream-response", "proxy-upstream-failure",
    "proxy-non-public-target-blocked", "proxy-header-limit", "proxy-dns-lookup-failed", "proxy-port-blocked", "proxy-upgrade-blocked"]) {
    const { before, after } = visits();
    before.leadArm.probes.network = { status: "partial", reason };
    assertWithheld(before, after, /proxy interrupted/);
    const visible = publicDiffV3(diffScanReportsV3(before, after));
    assert.equal(visible.metrics.cookiesDelta, null);
    assert.equal(visible.fingerprintsAdded, null);
    assert.equal(visible.fingerprintsRemoved, null);
    assert.deepEqual(evaluateFailOnRulesV3(before, null, ["fingerprinting"]).map(row => row.kind), ["insufficient-evidence"]);
    after.leadArm.probes.network = { status: "partial", reason };
    assert.deepEqual(evaluateFailOnRulesV3(after, null, ["fingerprinting"]).map(row => row.kind), ["policy-violation"]);
  }
  const { before, after } = visits();
  before.leadArm.probes.network = { status: "partial", reason: "request-cap-reached", omittedCount: 2 };
  assert.deepEqual(evaluateFailOnRulesV3(before, null, ["fingerprinting"]), []);
  const families = diffScanReportsV3(before, after).comparability.families;
  assert.equal(families.cookies.status, "comparable");
  assert.equal(families.fingerprinting.status, "comparable");
  assert.equal(families.network.status, "insufficient-evidence");
});

test("repeats retain service alerts folded into a spike and three new domains from zero trigger the gate", () => {
  for (const size of [1, 2, 3, 4, 5]) {
    const { before, after } = visits();
    before.leadArm.network.pop();
    before.leadArm.summary = buildArmSummaryV3(before.leadArm);
    const repeat = { ...structuredClone(after), reportId: "20261217-" + "3".repeat(32), scannedAt: "2026-12-17T12:00:00.000Z" };
    for (let i = 1; i < size; i++) {
      const host = `tracking-${i}.example`;
      after.leadArm.network.push({ ...after.leadArm.network[1], id: i + 2, url: `https://${host}/`, domain: host,
        registrableDomain: host, entity: null });
    }
    after.leadArm.summary = buildArmSummaryV3(after.leadArm);
    const pair = diffScanReportsV3(before, after);
    assert.equal(pair.regressions.some(r => r.kind === "third-party-domain-spike"), size >= 3);
    assert.equal(pair.regressions.some(r => r.kind === "new-tracking-entities"), size < 3);
    const check = evaluateRepeatV3(before, after, repeat).checks.find(c => c.rule === "new-tracking-entities")!;
    assert.equal(check.result, "both");
    assert.equal(check.firstAlert?.kind, check.rule);
  }
});

test("a third-party service counts once across confirmed sockets and requests, with missing coverage visible", () => {
  const { before, after } = visits();
  const row = after.leadArm.network.pop()!;
  for (const report of [before, after]) {
    report.leadArm.network = [report.leadArm.network[0]];
    report.leadArm.summary = buildArmSummaryV3(report.leadArm);
  }
  const ws = {
    id: 1, phase: row.phase, url: "wss://" + row.domain + "/", domain: row.domain, registrableDomain: row.registrableDomain,
    thirdParty: true, framesSent: 0, framesReceived: 0, bytesSent: 0, bytesReceived: 0,
    entity: row.entity, startedAtMs: 10, closedAtMs: null
  };
  after.leadArm.websockets = [ws];
  const diff = () => diffScanReportsV3(before, after);
  assert.deepEqual(diff().entitiesAdded, []);
  ws.framesReceived = 1;
  assert.deepEqual(diff().entitiesAdded, [row.entity!.entity]);
  assert.ok(diff().regressions.some(r => r.kind === "new-tracking-entities"));
  ws.thirdParty = false;
  assert.deepEqual(diff().entitiesAdded, []);
  ws.thirdParty = true;
  after.leadArm.network.push(row);
  after.leadArm.summary = buildArmSummaryV3(after.leadArm);
  assert.deepEqual(diff().entitiesAdded, [row.entity!.entity]);
  before.leadArm.probes.websockets = { status: "partial" };
  assert.equal(diff().comparability.families.entities.status, "insufficient-evidence");
  assert.equal(diff().regressions.some(r => r.kind === "new-tracking-entities"), false);
});

test("comparisons disclose unequal input coverage and different policy pages, with no pair advice when withheld", () => {
  const { before, after } = visits();
  before.leadArm.keystrokes.fieldsTyped = 5;
  after.leadArm.keystrokes.fieldsTyped = 1;
  after.leadArm.policy!.url += "/local";
  const notes = () => evaluateDiffComparabilityV3(before, after).notes.join(" ");
  assert.match(notes(), /5 fields.*1 field/);
  assert.match(notes(), /different policy addresses/);
  after.provenance.locale = "fr-FR";
  assert.doesNotMatch(notes(), /Single pair|locales differ/);
});

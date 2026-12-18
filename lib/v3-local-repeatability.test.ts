import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { makeSyntheticArmV3, makeSyntheticReportV3 } from "./v3-test-fixtures";
import { validateScanReportV3 } from "./v3/schema";
import { evaluateDiffComparabilityV3 } from "./v3/runtime/watch-diff";

// Only the pure evaluator runs in the unit lane. The standalone collector
// compiles into a temporary directory and drives a browser for each visit.
const { summarizeLocalVisits } = require(path.resolve("scripts/v3-local-repeatability.mjs"));

function attempted(index: number, firstPartyOnly = false) {
  const requests = makeSyntheticArmV3().network;
  const leadArm = makeSyntheticArmV3({ network: firstPartyOnly ? requests.slice(0, 1) : requests });
  const report = makeSyntheticReportV3({
    reportId: `20261126-${String(index).padStart(32, "0")}`, leadArm,
    scannedAt: new Date(Date.UTC(2026, 10, 26, 12, index)).toISOString()
  });
  return { report, receipts: leadArm.network.map((row) => row.url), pageHash: "fixed" };
}

const plan = {
  repetitions: 3,
  url: "https://shop.example/",
  conditions: makeSyntheticArmV3().conditions
};
const readers = { validateScanReportV3, evaluateDiffComparabilityV3 };

test("same counts can conceal a changed domain, and spread includes every distinct pair", () => {
  const changed = attempted(2);
  const request = changed.report.leadArm.network[1];
  request.url = changed.receipts[1] = "https://other.example/script.js";
  request.domain = request.registrableDomain = "other.example";
  const series = summarizeLocalVisits(plan, [attempted(1), changed, attempted(3)], readers);
  assert.deepEqual(series.problems, []);
  assert.equal(series.dispersion.pairs, 3);
  assert.deepEqual(series.dispersion.thirdPartyRequests, { min: 1, median: 1, max: 1, range: 0 });
  assert.deepEqual(series.dispersion.thirdPartyDomainJaccard, { min: 0, median: 0, max: 1, range: 1 });
});

test("complete empty sets agree, while a capped attempt and a failed attempt cannot manufacture stability", () => {
  const capped = attempted(3, true);
  capped.report.leadArm.probes.network = { status: "partial", reason: "request-cap-reached", omittedCount: 3 };
  const rows = [attempted(1, true), attempted(2, true), capped];
  const result = summarizeLocalVisits(plan, rows, readers);
  assert.equal(result.recorded, 3);
  assert.equal(result.complete, 2);
  assert.equal(result.attempts[2].excluded, "network-incomplete");
  assert.equal(result.attempts[2].network.omittedCount, 3);
  assert.equal(result.dispersion.pairs, 1);
  assert.equal(result.dispersion.thirdPartyDomainJaccard.min, 1);
  const insufficient = summarizeLocalVisits(plan, [rows[0], { report: null }, capped], readers);
  assert.equal(insufficient.attempts[1].excluded, "scan-failed");
  assert.equal(insufficient.dispersion, null);
});

test("failed visits and contradictory complete probes cannot enter a network estimate", () => {
  const blocked = attempted(1);
  blocked.report.leadArm.loadOutcome = "bot-wall";
  const omitted = attempted(2);
  omitted.report.leadArm.probes.network = { status: "complete", omittedCount: 1 };
  const result = summarizeLocalVisits(plan, [blocked, omitted, attempted(3)], readers);
  assert.equal(result.complete, 1);
  assert.equal(result.dispersion, null);
});

test("failed freshness and scroll checks stay visible and the production diff reader can veto a pair", () => {
  const incomplete = attempted(1);
  incomplete.report.leadArm.phases = [];
  const stale = { ...attempted(2), fixtureFailure: "fresh-visit-not-observed" };
  const result = summarizeLocalVisits(plan, [incomplete, stale, attempted(3)], readers);
  assert.equal(result.attempts[0].excluded, "scroll-incomplete");
  const duplicate = attempted(1);
  duplicate.report.leadArm.phases.push({ ...duplicate.report.leadArm.phases[2] });
  const conflicting = attempted(2);
  conflicting.report.leadArm.phases[2].reason = "scroll-timeout";
  const rejected = summarizeLocalVisits(plan, [duplicate, conflicting, attempted(3)], readers);
  assert.deepEqual(rejected.attempts.slice(0, 2).map((v: { excluded: string }) => v.excluded), ["scroll-incomplete", "scroll-incomplete"]);
  assert.equal(result.attempts[1].excluded, "fresh-visit-not-observed");
  assert.equal(result.eligible, 0);
  const refused = summarizeLocalVisits(plan, [attempted(1), attempted(2), attempted(3)], {
    ...readers, evaluateDiffComparabilityV3: () => ({ families: { network: { status: "not-comparable" } } })
  });
  assert.equal(refused.eligible, 0);
  assert.equal(refused.dispersion, null);
});

test("an unverified document stays in the ledger without entering the repeatability estimate", () => {
  for (const reason of ["document-changed", "document-unverified"] as const) {
    const mixed = attempted(2);
    mixed.report.leadArm.gpcPageReadback = null;
    mixed.report.leadArm.gpcPageReadbackReason = reason;
    const prior = attempted(1);
    delete prior.report.leadArm.gpcPageReadback;
    const series = summarizeLocalVisits(plan, [prior, mixed, attempted(3)], readers);
    assert.deepEqual(series.problems, []);
    assert.equal(series.recorded, 3);
    assert.equal(series.attempts[1].excluded, reason);
    assert.equal(series.eligible, 2);
    assert.equal(series.dispersion.pairs, 1);
  }
});

test("changing identity, reused observations, mixed modes and missing attempts invalidate a series", () => {
  const cases: Array<(visit: ReturnType<typeof attempted>) => void> = [
    ({ report }) => { report.reportId = attempted(1).report.reportId; },
    ({ report }) => { report.provenance.engineVersions.chromium = "different"; },
    ({ report }) => { report.leadArm.conditions.gpcEnabled = true; },
    ({ report }) => { report.targetUrl = "https://other.example/"; },
    ({ report }) => { report.comparisonArms = [makeSyntheticArmV3({ armId: "other" })]; },
    (attempt) => { attempt.pageHash = "changed"; },
    (attempt) => { attempt.receipts.pop(); },
    (attempt) => { attempt.report.leadArm.summary.totalRequests++; }
  ];
  for (const change of cases) {
    const last = attempted(3);
    change(last);
    const result = summarizeLocalVisits(plan, [attempted(1), attempted(2), last], readers);
    assert.equal(result.dispersion, null, String(change));
  }
  assert.equal(summarizeLocalVisits(plan, [attempted(1), attempted(2)], readers).dispersion, null);
});

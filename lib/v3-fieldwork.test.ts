import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { auditAttemptLedger, exampleSnapshot, matchesLocalReceiver, readPlan, type VisitReceipt } from "../research/v3-fieldwork/attempt-ledger";
import { confirmBrowserExit } from "../research/v3-fieldwork/acquire";
import { runFieldwork, runPlannedSlots } from "../research/v3-fieldwork/run";
import { auditV3Coverage, families, visitIdentity } from "./v3/measurement-coverage";
import { makeSyntheticArmV3, makeSyntheticReportV3, syntheticRedirectsV3 } from "./v3-test-fixtures";
import { storedReportV3Digest } from "./v3/redaction";
import { buildArmSummaryV3 } from "./v3/scanner/summary";
import type { ScanReportV3 } from "./v3/schema";

function visit(index: number) {
  const report = makeSyntheticReportV3({
    reportId: "20261126-" + String(index).padStart(32, "0"),
    scannedAt: new Date(Date.UTC(2026, 10, 26, 12, index)).toISOString(),
    leadArm: makeSyntheticArmV3({
      policy: {
        url: "https://shop.example/privacy", language: "en", textLength: 2400,
        fromIframe: false, claims: [], mentionedEntities: [], unmentionedEntities: []
      }
    })
  });
  report.provenance.acquisition = "ci-corpus";
  report.provenance.buildCommit = "1".repeat(40);
  report.provenance.engineVersions.filterListsDigest = "2".repeat(64);
  report.provenance.engineVersions.entityCatalogDigest = "3".repeat(64);
  report.leadArm.probes.adblockLists = { status: "complete" };
  return report;
}

function bundle(visits: ScanReportV3[]) {
  const files = new Map<string, Buffer>();
  const reports = visits.map(report => {
    const { reportId, scannedAt, canonicalDomain } = report;
    const file = "reports/" + reportId + ".json";
    const bytes = Buffer.from(JSON.stringify(report));
    files.set(file, bytes);
    return {
      reportId, scannedAt, canonicalDomain, file, bytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      reportDigest: storedReportV3Digest(report)
    };
  });
  const run = () => auditV3Coverage(Buffer.from(JSON.stringify({ schemaVersion: 1, reports })), file => files.get(file)!);
  return { files, reports, run };
}

test("a refusal stops only the affected fieldwork site and keeps later slot numbers intact", async () => {
  const refusals = [
    ...[401, 403, 429, 451].map(httpStatus => ({ httpStatus, loadOutcome: "http-error" as const })),
    { httpStatus: 200, loadOutcome: "consent-wall" as const },
    { httpStatus: 200, loadOutcome: "bot-wall" as const }
  ];
  for (const mode of ["pilot", "controlled", "examples", "rehearsal"] as const) {
    const slots: number[] = [];
    await runPlannedSlots(mode, 8, async (slot, index) => {
      slots.push(slot);
      if (index === 6) return undefined;
      return refusals[index] ?? { httpStatus: 200, loadOutcome: "ok" };
    });
    assert.deepEqual(slots, mode === "rehearsal" ? Array.from({ length: 24 }, (_, i) => i + 1)
      : mode !== "examples" ? [1, 4, 7, 10, 13, 16, 19, 20, 21, 22, 23, 24]
      : [1, 2, 3, 4, 5, 6, 7, 8, 15, 16, 23, 24]);
  }
});

test("published typing coverage follows the test configuration even when no typing evidence was available", () => {
  for (const activeInputProbe of [false, true]) {
    const sample = visit(1);
    sample.leadArm.conditions.activeInputProbe = activeInputProbe;
    assert.equal(bundle([sample]).run().typingOff, !activeInputProbe);
  }
});

test("v3 coverage separates reported completeness from support for each measurement", () => {
  const partial = visit(2);
  partial.leadArm.probes.network = { status: "partial", reason: "request-cap-reached", omittedCount: 5 };
  const result = bundle([visit(1), partial, visit(3)]).run();
  assert.equal(result.baselines, 3);
  assert.equal(result.sites, 1);
  assert.equal(result.candidateTriplets, 1);
  for (const row of result.coverage) {
    const independent = ["consent", "fingerprinting"].includes(row.family);
    assert.equal(row.reported.complete, row.family === "network" ? 2 : 3);
    assert.equal(row.coveredBaselines, independent ? 3 : 2);
    assert.equal(row.comparableTriplets, independent ? 1 : 0);
    assert.deepEqual(row.excluded, independent ? [] : [{ reportId: partial.reportId, missing: ["network"] }]);
  }
});

test("document uncertainty preserves raw counts but excludes the baseline from every measurement", () => {
  const changed = visit(2), unverified = visit(3);
  changed.leadArm.gpcPageReadback = unverified.leadArm.gpcPageReadback = null;
  changed.leadArm.gpcPageReadbackReason = "document-changed";
  unverified.leadArm.gpcPageReadbackReason = "document-unverified";
  const result = bundle([visit(1), changed, unverified]).run();
  assert.equal(result.baselines, 3);
  assert.equal(result.coverage.length, 7);
  for (const row of result.coverage) {
    assert.equal(row.reported.complete, 3, row.family);
    assert.equal(row.coveredBaselines, 1, row.family);
    assert.equal(row.comparableTriplets, 0, row.family);
    assert.deepEqual(row.excluded, [
      { reportId: changed.reportId, missing: ["document-changed", ...(row.family === "fingerprinting" ? ["fingerprinting"] : [])] },
      { reportId: unverified.reportId, missing: ["document-unverified", ...(row.family === "fingerprinting" ? ["fingerprinting"] : [])] }
    ]);
  }
});

test("incomplete, unexercised and contradictory probes never count as complete evidence", () => {
  const visits = [visit(1), visit(2), visit(3)];
  visits[0].leadArm.probes.keystrokes = { status: "skipped", reason: "no-eligible-input-fields" };
  visits[1].leadArm.keystrokes.fieldsTyped = 0;
  visits[2].leadArm.probes.keystrokes.omittedCount = 2;
  visits[0].leadArm.policy!.truncated = true;
  visits[1].leadArm.phases = visits[1].leadArm.phases.filter(phase => phase.name !== "policy-check");
  visits[2].leadArm.probes.cname = { status: "partial", reason: "worker-requests-unobserved" };
  const rows = bundle(visits).run().coverage;
  const typing = rows.find(row => row.family === "keystrokes")!;
  assert.equal(typing.reported.skipped, 1);
  assert.equal(typing.coveredBaselines, 0);
  assert.equal(rows.find(row => row.family === "policy")!.coveredBaselines, 0);
  assert.equal(rows.find(row => row.family === "network")!.comparableTriplets, 1);
});

test("visit variants, matching timestamps, changed URLs and extra trials cannot manufacture triplets", () => {
  const multiple = visit(1);
  multiple.comparisonArms = [makeSyntheticArmV3({ armId: "gpc-enabled" }), makeSyntheticArmV3({ armId: "shields" })];
  const variant = bundle([multiple]).run();
  assert.equal(variant.comparisonArmsIgnored, 2);
  assert.equal(variant.interpretation.comparisonVisits, 2);
  assert.equal(variant.interpretation.visits, 3);
  assert.equal(variant.interpretation.supportedComparisons, 0);
  assert.equal(variant.baselines, 1);
  const repeated = visit(3);
  repeated.scannedAt = visit(1).scannedAt;
  const changed = visit(3);
  changed.targetUrl += "other";
  for (const cases of [[multiple], [multiple, visit(2), visit(3)], [visit(1), visit(2), repeated],
    [visit(1), visit(2), changed], [visit(1), visit(2), visit(3), visit(4)]]) {
    const result = bundle(cases).run();
    assert.equal(result.candidateTriplets, 0);
    assert.ok(result.coverage.every(row => row.comparableTriplets === 0));
  }
});

test("v3 coverage rejects producer drift, changed conditions and inconsistent summaries", () => {
  const moved = visit(2);
  moved.provenance.egressRegion = "other";
  const device = visit(2);
  device.leadArm.conditions.device = "mobile";
  for (const next of [moved, device]) assert.throws(() => bundle([visit(1), next]).run(), /Mixed producer/);
  const incomplete = visit(1);
  incomplete.provenance.buildCommit = "local-dev";
  assert.throws(bundle([incomplete]).run, /producer identity/);
  const wrong = visit(1);
  wrong.leadArm.summary.totalRequests++;
  assert.throws(bundle([wrong]).run, /summary disagrees/);
});

test("v3 coverage verifies exact bytes, canonical evidence, manifest identity and unique JSON keys", () => {
  const duplicate = visit(1);
  assert.throws(bundle([duplicate, duplicate]).run, /publication evidence/);
  const edited = bundle([visit(1)]);
  edited.files.set(edited.reports[0].file, Buffer.from("{}"));
  assert.throws(edited.run, /bytes differ/);
  const mismatch = bundle([visit(1)]);
  mismatch.reports[0].reportDigest = "0".repeat(64);
  assert.throws(mismatch.run, /identity mismatch/);
  const wrongDomain = bundle([visit(1)]);
  wrongDomain.reports[0].canonicalDomain = "other.example";
  assert.throws(wrongDomain.run, /identity mismatch/);
  const keys = bundle([visit(1)]);
  const entry = keys.reports[0];
  const bytes = Buffer.from('{"schemaVersion":2,' + keys.files.get(entry.file)!.toString().slice(1));
  keys.files.set(entry.file, bytes);
  entry.sha256 = createHash("sha256").update(bytes).digest("hex");
  entry.bytes = bytes.length;
  assert.throws(keys.run, /duplicate-key/);
});

function trial(index: number) {
  const report = visit(index);
  report.provenance.acquisition = "cli";
  return report;
}

function rehearsal(visits: ScanReportV3[], targets = ["https://shop.example/"]) {
  const { reports, files } = bundle(visits);
  const plan = Buffer.from(JSON.stringify({
    targets, producerAndConditionsSha256: visitIdentity(trial(1))
  }));
  const planSha256 = createHash("sha256").update(plan).digest("hex");
  const rows = reports.map(({ reportId, sha256 }, index) => ({ slot: index + 1, reportId, sha256 }));
  const run = (attempts: unknown[] = rows, input = plan) =>
    auditAttemptLedger(input, Buffer.from(JSON.stringify({ planSha256, attempts })), file => files.get(file)!);
  return { run, plan, rows };
}

test("A/A rehearsal retains missing slots and explicit failures with the planned denominator", () => {
  const { run, rows } = rehearsal([trial(1)]);
  const audit = run([rows[0], { slot: 3, failure: "refused" }]);
  assert.deepEqual([audit.planned, audit.missing, audit.failed, audit.reports], [3, 1, 1, 1]);
  assert.deepEqual(audit.sites[0].attempts.map(row => row.status), ["recorded", "missing", "refused"]);
  assert.equal(audit.sites[0].reason, "incomplete");
  assert.deepEqual(audit.sites[0].comparable, []);
  assert.deepEqual(audit.sites[0].network, {
    eligible: false, reasons: ["incomplete", "missing", "refused"], metrics: null
  });
  assert.equal(run([]).missing, 3);
  assert.throws(() => run([{ slot: 2, failure: "freeform" }]), /failure code/);
});

test("A/A rehearsal requires matching conditions and complete evidence in all three visits per probe", () => {
  const last = trial(3);
  const run = () => rehearsal([trial(1), trial(2), last]).run().sites[0];
  assert.equal(run().comparable.length, 7);
  last.leadArm.probes.keystrokes = { status: "partial", reason: "input-frame-unchecked" };
  const partial = run();
  assert.deepEqual(partial.attempts[2].excluded, [{ family: "keystrokes", missing: ["keystrokes"] }]);
  assert.ok(partial.comparable.includes("network") && !partial.comparable.includes("keystrokes"));
  assert.equal(partial.network.metrics?.pairs.length, 3);
  last.leadArm.conditions.device = "mobile";
  const changed = run();
  assert.equal(changed.attempts[2].status, "producer-or-conditions-changed");
  assert.deepEqual(changed.comparable, []);
  assert.equal(changed.network.metrics, null);
  last.leadArm.conditions.device = "desktop";
  last.finalUrl = last.leadArm.finalUrl = "https://shop.example/other";
  assert.equal(run().reason, "destination-changed");
  assert.deepEqual(run().network, { eligible: false, reasons: ["destination-changed"], metrics: null });
  last.targetUrl = last.finalUrl;
  assert.equal(run().attempts[2].status, "target-changed");
});

function contacts(index: number, ...domains: string[]) {
  const report = trial(index);
  const arm = report.leadArm;
  const [document, request] = arm.network;
  arm.network = [document, ...domains.map((domain, i) => ({
    ...request, id: i + 2, url: "https://" + domain + "/", domain, registrableDomain: domain, entity: null
  }))];
  arm.summary = buildArmSummaryV3({ ...arm, firstPartyDomain: report.canonicalDomain });
  return report;
}

test("the full local rehearsal accepts only the fixed ten hosts, one port and pilot spacing", async () => {
  const targets = Array.from({ length: 10 }, (_, i) => "http://case-" + i + ".localhost:8080/");
  const plan = { targets, mode: "controlled", minimumSpacingMs: 300_000, producerAndConditionsSha256: "1".repeat(64) };
  const read = (changes = {}) => readPlan(Buffer.from(JSON.stringify({ ...plan, ...changes })));
  assert.deepEqual(read().targets, targets);
  for (const targetsChanged of [targets.slice(1), targets.toReversed(),
    ...["https://other.example/", "https://case-1.localhost:8080/", "http://case-1.localhost:8081/",
      "http://user@case-1.localhost:8080/", targets[1] + "page"].map(url => targets.with(1, url))]) {
    assert.throws(() => read({ targets: targetsChanged }));
  }
  assert.throws(() => read({ minimumSpacingMs: 299_999 }));
  assert.throws(() => read({ mode: "pilot" }));
  await assert.rejects(runFieldwork(["--rehearse-pilot", "out", "https://other.example/"]), /Usage/);
});

test("receiver agreement requires the planned responses, exact vendor, slot and report digest", () => {
  const report = trial(1);
  const first = report.targetUrl = "http://case-9.localhost:8090/";
  const vendor = "http://vendor-0.localhost:8090/script.js";
  const row = report.leadArm.network[0];
  report.leadArm.network = [first, first + "fresh", vendor].map(url => ({
    ...row, url, method: "GET", status: 200, redirectChain: []
  }));
  const digest = "a".repeat(64);
  const observed = { slot: 28, sha256: digest, counts: [1, 1, 1, 0, 0], unexpected: 0 };
  const agrees = (changes = {}, slot = 28) => matchesLocalReceiver(report,
    Buffer.from(JSON.stringify({ ...observed, ...changes })), slot, digest);
  assert.equal(agrees(), true);
  for (const change of [{ slot: 27 }, { sha256: "b".repeat(64) }, { unexpected: 1 }, { extra: true },
    { counts: [1, 1, 0, 1, 0] }]) assert.equal(agrees(change), false);
  assert.equal(agrees({ slot: 29 }, 29), false);
  const script = report.leadArm.network[2];
  for (const url of [vendor + "?query", vendor.replace("8090", "8091"), vendor.replace("0.", "1.")]) {
    script.url = url;
    assert.equal(agrees(), false);
  }
  script.url = vendor;
  script.status = 503;
  assert.equal(agrees(), false);
  report.leadArm.network.pop();
  assert.equal(agrees({ counts: [1, 1, 0, 0, 0] }), false);
});

test("A/A measures every pair in slot order, even when equal counts conceal vendor changes", () => {
  const visits = [contacts(1, "a.example", "b.example"), contacts(2, "a.example", "c.example"),
    contacts(3, "a.example", "a.example")];
  const { rows, run } = rehearsal(visits, ["https://other.example/", "https://shop.example/"]);
  const audit = run([{ slot: 1, failure: "timeout" }, ...rows.map(row => ({ ...row, slot: row.slot + 3 }))]);
  assert.equal(audit.planned, 6);
  assert.equal(audit.networkEligibleSites, 1);
  assert.equal(audit.sites[0].network.metrics, null);
  const network = audit.sites[1].network;
  assert.equal(network.eligible, true);
  assert.deepEqual(network.reasons, []);
  assert.deepEqual(network.metrics, {
    visits: [
      { slot: 4, totalRequests: 3, thirdPartyRequests: 2, thirdPartyDomains: 2 },
      { slot: 5, totalRequests: 3, thirdPartyRequests: 2, thirdPartyDomains: 2 },
      { slot: 6, totalRequests: 3, thirdPartyRequests: 2, thirdPartyDomains: 1 }
    ],
    ranges: { totalRequests: 0, thirdPartyRequests: 0, thirdPartyDomains: 1 },
    pairs: [
      { fromSlot: 4, toSlot: 5, common: 1, added: 1, removed: 1, union: 3, bothEmpty: false, jaccard: 1 / 3 },
      { fromSlot: 4, toSlot: 6, common: 1, added: 0, removed: 1, union: 2, bothEmpty: false, jaccard: 0.5 },
      { fromSlot: 5, toSlot: 6, common: 1, added: 0, removed: 1, union: 2, bothEmpty: false, jaccard: 0.5 }
    ],
    minimumJaccard: 1 / 3
  });
  assert.doesNotMatch(JSON.stringify(audit), /a\.example/);
});

test("A/A counts prior redirect contacts, ignoring blocked final hops and service worker responses", () => {
  const redirected = contacts(2, "blocked.example", "cached.example");
  const arm = redirected.leadArm;
  Object.assign(arm.network[1], syntheticRedirectsV3("https://one.vendor.example/", "https://two.vendor.example/"));
  arm.network[1].shields = { ...arm.network[1].shields, blocked: true };
  arm.network[2].fromServiceWorker = true;
  arm.summary = buildArmSummaryV3({ ...arm, firstPartyDomain: redirected.canonicalDomain });
  const metrics = rehearsal([contacts(1, "vendor.example"), redirected, contacts(3)]).run().sites[0].network.metrics!;
  assert.deepEqual(metrics.ranges, { totalRequests: 1, thirdPartyRequests: 1, thirdPartyDomains: 1 });
  assert.deepEqual(metrics.pairs.map(pair => pair.jaccard), [1, 0, 0]);
  assert.equal(metrics.minimumJaccard, 0);
});

test("A/A flags both-empty agreement and withholds all pairs when any visit lacks evidence", () => {
  const last = contacts(3);
  const run = () => rehearsal([contacts(1), contacts(2), last]).run();
  const complete = run();
  assert.equal(complete.networkEligibleSites, 1);
  assert.ok(complete.sites[0].network.metrics?.pairs.every(pair => pair.bothEmpty && pair.jaccard === 1));
  last.leadArm.probes.network = { status: "partial", reason: "request-cap-reached", omittedCount: 2 };
  const capped = run();
  assert.equal(capped.networkEligibleSites, 0);
  assert.ok(capped.sites[0].network.reasons.includes("network"));
  assert.equal(capped.sites[0].network.metrics, null);
  assert.equal(capped.reports, 3);
  last.leadArm.probes.network = { status: "complete" };
  last.leadArm.network = [];
  last.leadArm.summary = buildArmSummaryV3(last.leadArm);
  assert.ok(run().sites[0].network.reasons.includes("no-requests"));
  assert.equal(run().sites[0].network.metrics, null);
});

test("A/A rehearsal binds plan and report bytes, slot order, observation order and unique IDs", () => {
  const { run, rows, plan } = rehearsal([trial(1), trial(2), trial(3)]);
  assert.throws(() => run(rows, Buffer.concat([plan, Buffer.from("\n")])), /exact plan/);
  assert.throws(() => run([{ ...rows[0], sha256: "0".repeat(64) }]), /digest mismatch/);
  assert.throws(() => run([rows[1], rows[0]]), /attempt slot/);
  assert.throws(() => run([rows[0], rows[0]]), /attempt slot/);
  assert.throws(() => run([...rows, { slot: 4, failure: "timeout" }]), /attempt slot/);
  assert.throws(() => run([rows[0], { ...rows[0], slot: 2 }]), /reused report/);
  assert.throws(() => rehearsal([trial(2), trial(1)]).run(), /out-of-order report/);
});

function recordedPilot(slots = 3) {
  const visits = Array.from({ length: slots }, (_, i) => trial(1 + 6 * i));
  const plan = {
    mode: "pilot", minimumSpacingMs: 300_000,
    targets: ["https://shop.example/", ...Array.from({ length: 9 }, (_, i) => `https://other${i}.example/`)],
    producerAndConditionsSha256: visitIdentity(visits[0])
  };
  const { receipts, run } = recordedLedger(visits, plan);
  return { plan, visits, receipts, run: (failure = false) => run(failure ? 2 : 0) };
}

function recordedLedger(visits: ScanReportV3[], plan: object) {
  const receipts: VisitReceipt[] = visits.map((report, i) => ({
    startedMs: Date.parse(report.scannedAt) - 5000, finishedMs: Date.parse(report.scannedAt) + 1000,
    cliPid: 10 + i, browserPid: 100 + i, profileSha256: String(i).padStart(64, "0"),
    emptyProfile: true, browserExited: true, freshStorageSignal: null
  }));
  const inputs = (failedSlot = 0, missingSlot = 0) => {
    const { reports, files } = bundle(visits);
    const bytes = Buffer.from(JSON.stringify(plan));
    const attempts = reports.map(({ reportId, sha256 }, i) => {
      const slot = i + 1, receipt = receipts[i];
      return slot === failedSlot ? { slot, receipt, failure: "timeout" } : { slot, receipt, reportId, sha256 };
    }).filter(row => row.slot !== missingSlot);
    const ledger = { planSha256: createHash("sha256").update(bytes).digest("hex"), attempts };
    return [bytes, Buffer.from(JSON.stringify(ledger)), (file: string) => files.get(file)!] as const;
  };
  const run = (failedSlot = 0, missingSlot = 0) => auditAttemptLedger(...inputs(failedSlot, missingSlot));
  return { receipts, run, inputs };
}

test("the whole baseline must fit between CLI launch and the report timestamp", () => {
  const { visits, receipts, run } = recordedPilot();
  const scanned = Date.parse(visits[1].scannedAt);
  const receipt = receipts[1];
  receipt.startedMs = scanned - visits[1].leadArm.durationMs;
  receipt.finishedMs = scanned;
  assert.equal(run().networkEligibleSites, 1);

  // Extra time spent writing the report cannot account for an earlier measurement.
  for (const [start, finish] of [[receipt.startedMs + 1, scanned + 5000], [scanned, scanned]]) {
    receipt.startedMs = start;
    receipt.finishedMs = finish;
    const audit = run();
    assert.equal(audit.networkEligibleSites, 0);
    assert.deepEqual([audit.reports, audit.failed, audit.missing], [3, 0, 27]);
    assert.equal(audit.sites[0].attempts[1].status, "visit-duration-inconsistent");
    assert.equal(audit.sites[0].network.metrics, null);
  }
  assert.equal(run(true).sites[0].attempts[1].status, "timeout");
});

test("a backwards, overlapping, overlong or reordered phase excludes its triplet", () => {
  for (const problem of ["backwards", "overlap", "overrun", "order"]) {
    const { visits, run } = recordedPilot();
    const { phases, durationMs } = visits[1].leadArm;
    if (problem === "backwards") phases[1].endedAtMs = phases[1].startedAtMs - 1;
    if (problem === "overlap") phases[1].startedAtMs = phases[0].endedAtMs - 1;
    if (problem === "overrun") phases[4].endedAtMs = durationMs + 1;
    if (problem === "order") [phases[1].name, phases[2].name] = [phases[2].name, phases[1].name];
    const site = run().sites[0];
    assert.equal(site.attempts[1].status, "phase-timing-inconsistent", problem);
    assert.deepEqual(site.comparable, []);
    assert.equal(site.network.metrics, null);
  }
});

test("setup time, phase gaps, zero-length skips and overlapping requests are legitimate", () => {
  const { visits, run } = recordedPilot();
  const arm = visits[1].leadArm;
  arm.phases[0].startedAtMs = 50;
  const input = arm.phases[3];
  input.status = "skipped";
  input.endedAtMs = input.startedAtMs;
  input.reason = "no-eligible-input-fields";
  arm.probes.keystrokes = { status: "skipped", reason: input.reason };
  arm.keystrokes.fieldsTyped = 0;
  arm.keystrokes.fieldTypes = [];
  arm.network[0].startedAtMs = 50;
  arm.network[0].durationMs = 2000;
  const site = run().sites[0];
  assert.equal(site.network.eligible, true);
  assert.ok(!site.comparable.includes("keystrokes"));
});

test("a pilot records document gaps at the affected slot even with GPC off", () => {
  const { visits, run } = recordedPilot();
  const arm = visits[1].leadArm;
  arm.gpcPageReadback = null;
  arm.gpcPageReadbackReason = "read-timeout";
  assert.equal(run().networkEligibleSites, 1);
  for (const reason of ["document-changed", "document-unverified"] as const) {
    arm.gpcPageReadbackReason = reason;
    const audit = run();
    assert.equal(audit.networkEligibleSites, 0);
    assert.equal(audit.reports, 3);
    const site = audit.sites[0];
    assert.equal(site.network.metrics, null);
    assert.deepEqual(site.comparable, []);
    assert.deepEqual(site.attempts[1], {
      slot: 2, status: "recorded", excluded: families.map(family => ({ family, missing: family === "fingerprinting" ? [reason, family] : [reason] }))
    });
  }
});

function redirectToShop(report: ScanReportV3, target: string) {
  report.targetUrl = target;
  const arm = report.leadArm;
  Object.assign(arm.network[0], syntheticRedirectsV3(target));
  arm.summary = buildArmSummaryV3({ ...arm, firstPartyDomain: report.canonicalDomain });
}

test("ten pilot targets that all redirect to one unplanned site supply no eligible triplets", () => {
  const { plan, visits, run } = recordedPilot(30);
  plan.targets[0] = "https://other9.example/";
  visits.forEach((report, i) => redirectToShop(report, plan.targets[Math.floor(i / 3)]));
  const audit = run();
  assert.equal(audit.networkEligibleSites, 0);
  assert.deepEqual([audit.planned, audit.reports, audit.missing, audit.failed], [30, 30, 0, 0]);
  for (const site of audit.sites) {
    assert.ok(site.attempts.every(row => row.status === "off-site-destination"));
    assert.deepEqual(site.comparable, []);
    assert.deepEqual(site.network, { eligible: false, reasons: ["incomplete", "off-site-destination"], metrics: null });
  }
});

test("a stable www redirect stays eligible, but a single off-site pilot visit excludes the triplet", () => {
  const { plan, visits, run } = recordedPilot();
  plan.targets[0] = "https://www.shop.example/";
  for (const report of visits) redirectToShop(report, plan.targets[0]);
  assert.equal(run().networkEligibleSites, 1);
  const changed = visits[1];
  changed.finalUrl = changed.leadArm.finalUrl = "https://somewhere.example/";
  changed.canonicalDomain = "somewhere.example";
  const document = changed.leadArm.network[0];
  document.url = changed.finalUrl;
  document.domain = document.registrableDomain = changed.canonicalDomain;
  changed.leadArm.summary = buildArmSummaryV3({ ...changed.leadArm, firstPartyDomain: changed.canonicalDomain });
  const site = run().sites[0];
  assert.deepEqual(site.attempts.map(row => row.status), ["recorded", "off-site-destination", "recorded"]);
  assert.equal(site.network.metrics, null);
  assert.deepEqual(site.comparable, []);
});

test("the original offline ledger still measures a stable cross-site redirect", () => {
  const { visits } = recordedPilot();
  const target = "https://other.example/";
  for (const report of visits) redirectToShop(report, target);
  assert.equal(rehearsal(visits, [target]).run().networkEligibleSites, 1);
});

test("a pilot requires ten sites, full spacing and a fresh CLI, Chromium and profile per slot", () => {
  const { plan, receipts, run } = recordedPilot();
  const initial = run();
  assert.equal(initial.networkEligibleSites, 1);
  assert.equal(initial.planned, 30);
  assert.equal(initial.missing, 27);
  const failure = run(true);
  assert.equal(failure.failed, 1);
  assert.equal(failure.sites[0].attempts[1].status, "timeout");
  assert.equal(failure.networkEligibleSites, 0);
  receipts[1].startedMs = receipts[0].finishedMs + 299_999;
  assert.throws(() => run(true), /spacing/);
  receipts[1].startedMs++;
  assert.equal(run().networkEligibleSites, 1);
  receipts[2].startedMs = receipts[2].finishedMs;
  assert.throws(run, /outside its visit/);
  plan.minimumSpacingMs = 100;
  assert.throws(run, /spacing/);
  plan.minimumSpacingMs = 300_000;
  plan.targets.pop();
  assert.throws(run, /number of planned targets/);
  for (const key of ["cliPid", "browserPid", "profileSha256"] as const) {
    const { receipts, run } = recordedPilot();
    Object.assign(receipts[1], { [key]: receipts[0][key] });
    assert.throws(run, /reused/);
  }
});

test("receipts can confirm a slow browser exit after CLI cleanup but cannot infer one from a timeout", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  assert.equal(await confirmBrowserExit(Promise.resolve()), true);
  const slow = Promise.withResolvers<void>();
  const confirmed = confirmBrowserExit(slow.promise);
  t.mock.timers.tick(4_900);
  slow.resolve();
  assert.equal(await confirmed, true);

  const stalled = Promise.withResolvers<void>();
  const missing = confirmBrowserExit(stalled.promise);
  t.mock.timers.tick(5_000);
  assert.equal(await missing, false);
  stalled.resolve();
  assert.equal(await missing, false);
});

test("unconfirmed isolation and changed CLI conditions cannot produce pilot measurements", () => {
  const { receipts, visits, plan, run } = recordedPilot();
  receipts[1].emptyProfile = false;
  assert.equal(run().sites[0].network.metrics, null);
  receipts[1].emptyProfile = true;
  receipts[1].browserExited = false;
  assert.equal(run().sites[0].attempts[1].status, "isolation-unconfirmed");
  receipts[1].browserExited = true;
  visits[0].leadArm.conditions.activeInputProbe = false;
  assert.equal(run().sites[0].attempts[0].status, "producer-or-conditions-changed");
  plan.producerAndConditionsSha256 = visitIdentity(visits[0]);
  assert.equal(run().sites[0].attempts[0].status, "nonstandard-baseline");
});

test("both pilot commands check every target against URL rules and development exclusions before preflight", async t => {
  const directory = mkdtempSync(join(tmpdir(), "sbl-pilot-input-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const input = join(directory, "input.json");
  const output = join(directory, "unused");
  // Stop valid input at the clean-checkout check. No Git, DNS or browser work.
  t.mock.method(childProcess, "execFileSync", () => { throw new Error("reached checkout check"); });
  const { plan, run } = recordedPilot();
  for (const [target, expected] of [
    ["https://other8.example/", /reached checkout check/],
    ["https://forbes.com.example/", /reached checkout check/],
    ["https://www.npr.org/", /Repeat visit sites are excluded/],
    // Recorded by the earlier pixel screening, outside the v3 example set.
    ["https://forbes.com/", /Development sites are excluded/],
    ["https://news.forbes.com./", /Development sites are excluded/],
    ["https://other8.example:8443/", /standard HTTP and HTTPS ports/],
    ["https://127.0.0.1/", /Local and private network targets/],
    ["https://other8.internal/", /Local and private network targets/]
  ] as const) {
    plan.targets[9] = target;
    writeFileSync(input, JSON.stringify(plan.targets));
    await assert.rejects(runFieldwork(["--prepare", input, output]), expected);
    const bytes = Buffer.from(JSON.stringify(plan));
    const digest = createHash("sha256").update(bytes).digest("hex");
    writeFileSync(input, bytes);
    await assert.rejects(runFieldwork(["--permitted-pilot", input, digest, output]), expected);
    assert.equal(run().planned, 30, "historical ledgers remain readable");
  }
});

test("short rehearsal plans accept only distinct controlled loopback origins", () => {
  const { plan } = recordedPilot();
  const local = {
    ...plan, mode: "rehearsal", minimumSpacingMs: 100,
    targets: ["http://north.localhost:12345/", "http://south.localhost:12345/"]
  };
  const parse = () => readPlan(Buffer.from(JSON.stringify(local)));
  assert.equal(parse().mode, "rehearsal");
  local.targets[1] = "http://north.localhost:12346/";
  assert.throws(parse, /canonical homepage/);
  local.targets[1] = "https://shop.example/";
  assert.throws(parse, /canonical homepage/);
});

function recordedExamples() {
  const targets = ["https://shop.example/", "https://books.example/"];
  // Three minutes between starts, six between visits to the same site.
  const visits = Array.from({ length: 6 }, (_, i) => {
    const report = contacts(1 + 3 * i, ...(i % 2 ? [] : ["vendor.example"]));
    const arm = report.leadArm;
    report.targetUrl = report.finalUrl = arm.finalUrl = targets[i % 2];
    const domain = new URL(report.targetUrl).hostname;
    report.canonicalDomain = domain;
    Object.assign(arm.network[0], { url: report.targetUrl, domain, registrableDomain: domain });
    arm.cookies = [];
    arm.conditions.activeInputProbe = arm.conditions.policyCheck = false;
    arm.policy = null;
    arm.keystrokes.fieldsTyped = 0;
    arm.keystrokes.fieldTypes = [];
    for (const probe of ["keystrokes", "policy"] as const) {
      arm.probes[probe] = { status: "skipped", reason: "probe-disabled" };
    }
    for (const phase of arm.phases.slice(3)) {
      phase.status = "skipped";
      phase.reason = "probe-disabled";
    }
    arm.summary = buildArmSummaryV3({ ...arm, firstPartyDomain: domain });
    return report;
  });
  const plan = {
    mode: "examples", minimumSpacingMs: 300_000, manifestSha256: "4".repeat(64),
    targets, producerAndConditionsSha256: visitIdentity(visits[0])
  };
  return { visits, plan, ...recordedLedger(visits, plan) };
}

test("published examples keep round-robin slots in each visit and each network pair", () => {
  const audit = recordedExamples().run();
  assert.deepEqual([audit.planned, audit.reports, audit.networkEligibleSites], [6, 6, 2]);
  for (const [i, site] of audit.sites.entries()) {
    const slots = i === 0 ? [1, 3, 5] : [2, 4, 6];
    assert.equal(site.firstSlot, slots[0]);
    assert.deepEqual(site.attempts.map(row => row.slot), slots);
    const { visits, pairs } = site.network.metrics!;
    assert.deepEqual(visits.map(row => row.slot), slots);
    assert.ok(visits.every(row => row.thirdPartyDomains === (i === 0 ? 1 : 0)));
    assert.deepEqual(pairs.map(pair => [pair.fromSlot, pair.toSlot]), [
      [slots[0], slots[1]], [slots[0], slots[2]], [slots[1], slots[2]]
    ]);
    assert.ok(pairs.every(pair => pair.bothEmpty === (i === 1)));
  }
});

test("offline examples allow one site but require a manifest, full spacing and at least one target", () => {
  const { plan, visits } = recordedExamples();
  plan.targets = plan.targets.slice(0, 1);
  const { run } = recordedLedger(visits.filter((_, i) => i % 2 === 0), plan);
  assert.equal(run().networkEligibleSites, 1);
  for (const patch of [{ minimumSpacingMs: 299_999 }, { manifestSha256: "bad" }, { manifestSha256: undefined }, { targets: [] }]) {
    assert.throws(() => readPlan(Buffer.from(JSON.stringify({ ...plan, ...patch }))), /plan|spacing/i);
  }
});

test("examples require five minutes per site and forbid overlapping visits even across sites", () => {
  const { receipts, run } = recordedExamples();
  receipts[2].startedMs = receipts[0].finishedMs + 300_000;
  assert.equal(run().networkEligibleSites, 2);
  receipts[2].startedMs--;
  assert.throws(() => run(1), /spacing|timing/);
  receipts[2].startedMs++;
  receipts[1].startedMs = receipts[0].finishedMs - 1;
  assert.throws(() => run(), /spacing|timing|overlap/);
  for (const key of ["cliPid", "browserPid", "profileSha256"] as const) {
    const sample = recordedExamples();
    Object.assign(sample.receipts[1], { [key]: sample.receipts[0][key] });
    assert.throws(() => sample.run(), /reused/);
  }
});

test("example failures and exclusions stay in the assigned round without displacing the other site", () => {
  const { visits, receipts, run } = recordedExamples();
  const audit = run(4, 6);
  assert.deepEqual([audit.planned, audit.reports, audit.failed, audit.missing], [6, 4, 1, 1]);
  assert.deepEqual(audit.sites[1].attempts.map(row => [row.slot, row.status]), [
    [2, "recorded"], [4, "timeout"], [6, "missing"]
  ]);
  assert.equal(audit.sites[0].network.eligible, true);
  assert.equal(audit.sites[1].network.metrics, null);
  receipts[4].emptyProfile = false;
  assert.equal(run().sites[0].attempts[2].status, "isolation-unconfirmed");
  receipts[4].emptyProfile = true;
  visits[2].targetUrl = "https://books.example/";
  assert.equal(run().sites[0].attempts[1].status, "target-changed");
  visits[2].targetUrl = "https://shop.example/";
  const moved = visits[3];
  moved.finalUrl = moved.leadArm.finalUrl = "https://elsewhere.example/";
  moved.canonicalDomain = "elsewhere.example";
  Object.assign(moved.leadArm.network[0], { url: moved.finalUrl, domain: moved.canonicalDomain, registrableDomain: moved.canonicalDomain });
  moved.leadArm.summary = buildArmSummaryV3({ ...moved.leadArm, firstPartyDomain: moved.canonicalDomain });
  const site = run().sites[1];
  assert.equal(site.attempts[1].status, "off-site-destination");
  assert.equal(site.network.metrics, null);
});

test("examples reject typing, policy retrieval or missing scroll even in a matching frozen plan", () => {
  for (const key of ["activeInputProbe", "policyCheck", "scrollCheck"] as const) {
    const { plan, visits, run } = recordedExamples();
    for (const report of visits) report.leadArm.conditions[key] = key !== "scrollCheck";
    plan.producerAndConditionsSha256 = visitIdentity(visits[0]);
    const audit = run();
    assert.equal(audit.networkEligibleSites, 0, key);
    assert.equal(audit.sites[0].attempts[0].status, "nonstandard-baseline", key);
  }
});

test("example commands bind the frozen plan to the current manifest and target order before browser work", async t => {
  const directory = mkdtempSync(join(tmpdir(), "sbl-examples-input-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const input = join(directory, "plan.json");
  const output = join(directory, "unused");
  t.mock.method(childProcess, "execFileSync", () => { throw new Error("reached checkout check"); });
  await assert.rejects(runFieldwork(["--prepare-examples", input]), /reached checkout check/);
  const { plan } = recordedExamples();
  const repeat = (digest?: string) => {
    const bytes = Buffer.from(JSON.stringify(plan));
    writeFileSync(input, bytes);
    return runFieldwork(["--repeat-examples", input, digest ?? createHash("sha256").update(bytes).digest("hex"), output]);
  };
  const manifest = readFileSync("public/v3/manifest.json");
  plan.targets = JSON.parse(manifest.toString()).reports.map(({ file }: { file: string }) =>
    JSON.parse(readFileSync(join("public/v3", file), "utf8")).targetUrl);
  await assert.rejects(repeat("0".repeat(64)), /Frozen plan digest mismatch/);
  await assert.rejects(repeat(), /example manifest/i);
  plan.manifestSha256 = createHash("sha256").update(manifest).digest("hex");
  await assert.rejects(repeat(), /reached checkout check/);
  if (plan.targets.length > 1) plan.targets.reverse();
  else plan.targets[0] = "https://different.example/";
  await assert.rejects(repeat(), /example manifest/i);
});

test("the examples snapshot publishes only aggregate evidence after verifying the private ledger", () => {
  const { inputs, visits, receipts, plan } = recordedExamples();
  const result = exampleSnapshot(...inputs(4, 6));
  assert.equal(result.sites.length, 2);
  assert.equal(result.sites[0].domain, "shop.example");
  assert.equal(result.sites[0].network.metrics?.minimumJaccard, 1);
  assert.equal(result.sites[1].network.metrics, null);
  assert.deepEqual(result.sites[1].attempts.map(row => row.status), ["recorded", "timeout", "missing"]);
  const wire = JSON.stringify(result);
  assert.doesNotMatch(wire, /https?:|Pid|profileSha256|reportId|vendor\.example|directory|headers|receipt/);
  assert.ok(!wire.includes(visits[0].reportId));
  assert.equal(result.startedAt, new Date(receipts[0].startedMs).toISOString());
  assert.equal(result.finishedAt, new Date(receipts[4].finishedMs).toISOString());
  const [bytes, ledger] = inputs();
  assert.throws(() => exampleSnapshot(bytes, ledger, () => Buffer.from("changed")), /digest/);
  plan.producerAndConditionsSha256 = "2".repeat(64);
  assert.throws(() => exampleSnapshot(...inputs()), /No report matches/);
});

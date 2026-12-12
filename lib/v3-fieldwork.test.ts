import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { auditAttemptLedger } from "../research/v3-fieldwork/attempt-ledger";
import { auditV3Coverage, visitIdentity } from "../research/v3-fieldwork/coverage";
import { makeSyntheticArmV3, makeSyntheticReportV3 } from "./v3-test-fixtures";
import { storedReportV3Digest } from "./v3/redaction";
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

function rehearsal(visits: ScanReportV3[]) {
  const { reports, files } = bundle(visits);
  const plan = Buffer.from(JSON.stringify({
    targets: ["https://shop.example/"], producerAndConditionsSha256: visitIdentity(trial(1))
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
  last.leadArm.conditions.device = "mobile";
  const changed = run();
  assert.equal(changed.attempts[2].status, "producer-or-conditions-changed");
  assert.deepEqual(changed.comparable, []);
  last.leadArm.conditions.device = "desktop";
  last.finalUrl = last.leadArm.finalUrl = "https://shop.example/other";
  assert.equal(run().reason, "destination-changed");
  last.targetUrl = last.finalUrl;
  assert.equal(run().attempts[2].status, "target-changed");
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

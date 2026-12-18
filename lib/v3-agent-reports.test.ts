import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { makeSyntheticReportV3 } from "./v3-test-fixtures";
import { agentTypingObservation, buildAgentIndex, readAgentReport, readPublishedManifest } from "./v3/agent-reports";
import { auditV3Coverage, sha256 } from "./v3/measurement-coverage";
import { storedReportV3Digest } from "./v3/redaction";

const read = (file: string) => readFileSync(path.join("public", "v3", file));

test("the index agrees with the published coverage audit and every Markdown file cites its source", () => {
  const audit = auditV3Coverage(read("manifest.json"), read);
  const index = buildAgentIndex();
  assert.equal(index.schemaVersion, 1);
  assert.equal(index.scope, "published-v3-baselines");
  assert.equal(index.manifestSha256, audit.manifestSha256);
  assert.equal(index.reports.length, audit.baselines);
  for (const row of index.reports) {
    const result = readAgentReport(row.reportId);
    assert.ok(result);
    assert.deepEqual(result.entry, row);
    assert.equal(sha256(Buffer.from(result.markdown)), row.markdownSha256);
    assert.ok(result.markdown.includes(row.sourceUrl) && result.markdown.includes(row.sourceSha256));
    for (const family of audit.coverage) {
      const excluded = family.excluded.find(r => r.reportId === row.reportId);
      assert.equal(row.coverage[family.family].eligible, !excluded);
      assert.deepEqual(row.coverage[family.family].gaps, excluded?.missing ?? []);
    }
    const testedZero = row.typing.observedTransmissions === 0;
    assert.equal(result.markdown.includes("observed no qualifying transmission"), testedZero);
    assert.equal(result.markdown.includes("cannot rule out a transmission"), row.typing.observedTransmissions === null);
    assert.equal(result.markdown.match(/Change from baseline/g)?.length ?? 0, row.comparisonAxes.length);
  }
});

test("unlisted IDs and invalid publication paths cannot select report files", () => {
  const manifest = read("manifest.json");
  for (const id of ["../private", "20010101-" + "a".repeat(32)]) {
    assert.equal(readAgentReport(id, file => {
      assert.equal(file, "manifest.json");
      return manifest;
    }), null);
  }
  const { reports: [entry] } = readPublishedManifest();
  for (const reports of [[entry, entry], [{ ...entry, file: "../private.json" }]]) {
    const files: string[] = [];
    assert.throws(() => buildAgentIndex(file => {
      files.push(file);
      return Buffer.from(JSON.stringify({ schemaVersion: 1, reports }));
    }), /Invalid v3 publication evidence/);
    assert.deepEqual(files, ["manifest.json"]);
  }
});

test("reject stale source bytes, identities and counts even if an incorrect summary was rehashed", () => {
  const { reports: [entry] } = readPublishedManifest();
  const bytes = read(entry.file);
  const publish = (row: typeof entry, data: Buffer) => buildAgentIndex(file =>
    file === "manifest.json" ? Buffer.from(JSON.stringify({ schemaVersion: 1, reports: [row] })) : data);
  assert.equal(publish(entry, bytes).reports.length, 1);
  assert.throws(() => publish(entry, Buffer.concat([bytes, Buffer.from("\n")])), /Invalid published report/);
  assert.throws(() => publish({ ...entry, scannedAt: "2001-01-01T00:00:00.000Z" }, bytes), /Invalid published report/);
  assert.throws(() => publish({ ...entry, reportDigest: "0".repeat(64) }, bytes), /Invalid published report/);
  const report = JSON.parse(bytes.toString());
  report.leadArm.summary.totalRequests++;
  const changed = Buffer.from(JSON.stringify(report));
  assert.throws(() => publish({
    ...entry, reportDigest: storedReportV3Digest(report), sha256: sha256(changed), bytes: changed.length
  }, changed), /Invalid published report|summary disagrees/);
});

test("only a completed typing test can report zero and a cleared field never erases a recorded send", () => {
  const report = makeSyntheticReportV3();
  const arm = report.leadArm;
  const observed = () => agentTypingObservation(report).observedTransmissions;
  assert.equal(observed(), 0);
  for (const status of ["skipped", "unavailable", "partial"] as const) {
    arm.probes.keystrokes = { status };
    assert.equal(observed(), null);
  }
  arm.probes.keystrokes = { status: "complete" };
  arm.probes.network = { status: "partial" };
  assert.equal(observed(), null);
  arm.probes.network = { status: "complete" };
  arm.keystrokes.fieldsTyped = 0;
  assert.equal(observed(), null);
  arm.keystrokes.leaks.push({
    domain: "analytics.example", registrableDomain: "analytics.example", thirdParty: true,
    phase: "active-input", transport: "http-body", encoding: "plain"
  });
  assert.equal(observed(), 1);
});

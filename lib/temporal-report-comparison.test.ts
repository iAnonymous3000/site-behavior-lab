import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { buildStaticReportShare } from "./report-locator";
import { buildFingerprints } from "./scan-report-v2-fingerprints";
import {
  makeConsentSingleReportV2R2,
  makeConsentUnavailableRunR2,
  makePublicSingleReportV2R2,
  makeShieldsInterventionReportV2R2,
  makeTemporalReportV2R2
} from "./scan-report-v2-r2-fixtures";
import { scanReportV2R2SemanticViolations } from "./scan-report-v2-r2-evaluators";
import { makePublicSingleReportV2, makeScanReportV1 } from "./scan-report-v2-fixtures";
import { readStoredScanReport } from "./scan-report-reader";
import { runVisitLabel, viewFromV1Report, viewFromV2 } from "./scan-report-views";
import { publicWireForExportOrPersistence, loadedReportFromStored, type LoadedReport } from "./scan-report-view";
import { asLocalReport } from "./client-report-reader";
import { ledgerPinnedReportWire, storedReport } from "./pinned-reports";
import ledger from "../public/corrections.json";
import {
  archiveSourceVisits,
  createLoadedTemporalComparison,
  temporalComparisonRefusesReport,
  temporalUploadSelectionError
} from "./temporal-report-comparison";

function loadedR2(report: ReturnType<typeof makePublicSingleReportV2R2>): LoadedReport {
  return { source: "v2-r2-public", wire: report, view: viewFromV2(report, 2) };
}

// Every archive read here is a report the corrections ledger names, which
// retention never prunes.
function archivedReport(id: string): LoadedReport {
  return loadedReportFromStored(storedReport(ledgerPinnedReportWire(id), id));
}

test("corrected historical visits cannot become an apparently uncorrected temporal artifact", () => {
  // This real pair previously passed compatibility and lost all three notices.
  const before = archivedReport("20260625-e633e42c3ccc90348ea024fe00356d18");
  const after = archivedReport("20260706-7eba401fdd41ef20f5baf2651d4cf6e7");
  for (const [left, right] of [[before, after], [asLocalReport(after), asLocalReport(before)]]) {
    const result = createLoadedTemporalComparison(left, right);
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.code, "correction-context");
      assert.match(result.message, /SBL-CORR-2026-003/);
    }
  }
});

test("local comparison retains no loophole for a published clarification", () => {
  for (const event of ledger.entries) {
    // A privacy replacement removes its original; the redacted copy is the
    // published evidence that carries the event.
    const published = event.state === "privacy-superseded" ? event.replacementReportIds?.[0] : event.reportIds[0];
    assert.ok(published, `${event.eventId} names no published report`);
    const loaded = asLocalReport(archivedReport(published));
    assert.ok(temporalUploadSelectionError(loaded)?.includes(event.eventId));
    const result = createLoadedTemporalComparison(loadedR2(makePublicSingleReportV2R2()), loaded);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.code, "correction-context");
  }
});

test("compatible v2/r2 singles build an ordered, exportable temporal report", () => {
  const before = makePublicSingleReportV2R2();
  before.run.runId = "run-before";
  before.run.startedAt = "2026-07-01T10:00:00.000Z";
  before.share = buildStaticReportShare("20260701-11111111111111111111111111111111");
  const after = makePublicSingleReportV2R2();
  after.run.runId = "run-after";
  after.run.startedAt = "2026-07-02T10:00:00.000Z";
  after.share = buildStaticReportShare("20260702-22222222222222222222222222222222");

  // Reverse picker order: chronology, not the UI slot, defines the arms.
  const result = createLoadedTemporalComparison(loadedR2(after), loadedR2(before));
  assert.deepEqual(archiveSourceVisits(
    { report: loadedR2(after), id: after.share.id },
    { report: loadedR2(before), id: before.share.id }
  ), [
    { id: before.share.id, visit: "single visit" },
    { id: after.share.id, visit: "single visit" }
  ]);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.generation, "v2-r2");
  assert.equal(result.loaded.source, "v2-r2-public");
  if (result.loaded.source !== "v2-r2-public") return;
  assert.equal(result.loaded.wire.reportType, "comparison");
  if (result.loaded.wire.reportType !== "comparison") return;
  assert.equal(result.loaded.wire.experiment.kind, "temporal");
  assert.equal(result.loaded.wire.baseline.runId, "run-before");
  assert.equal(result.loaded.wire.variant.runId, "run-after");
  assert.equal(result.loaded.wire.share, undefined, "a local comparison must not inherit a stored share capability");
  assert.deepEqual(scanReportV2R2SemanticViolations(result.loaded.wire), []);
  assert.equal(publicWireForExportOrPersistence(result.loaded), result.loaded.wire);
  const reread = readStoredScanReport(result.loaded.wire);
  assert.equal(reread.ok, true, "the exported temporal report must survive the canonical reader");
  assert.equal(result.loaded.view.claims.temporalChange, true);
  assert.equal(result.loaded.view.scannedAt, after.run.startedAt, "the temporal report is dated by its displayed newer visit");
  assert.equal(result.loaded.view.claims.familyDeltas?.["raw-counts"].allowed, true);
});

test("the before and after picker explains why the two visits cannot be paired", () => {
  const before = makePublicSingleReportV2R2();
  const after = structuredClone(before);
  after.run.runId = "run-later";
  after.run.startedAt = new Date(Date.parse(before.run.startedAt) + 60_000).toISOString();
  const compare = (report: typeof after) => createLoadedTemporalComparison(loadedR2(before), loadedR2(report));
  assert.equal(compare(after).ok, true);
  type Run = typeof after.run;
  for (const [code, message, change] of [
    ["subject-mismatch", /same site/, (run: Run) => {
      for (const page of [run.subject.requested, run.subject.observed]) {
        page.origin = "https://shop.example.org";
        page.registrableDomain = "example.org";
      }
    }],
    ["device-mismatch", /same device type/, (run: Run) => {
      run.conditions.device = { kind: "mobile", viewport: { width: 390, height: 844, isMobile: true } };
    }],
    ["duplicate-run", /same run identifier/, (run: Run) => { run.runId = before.run.runId; }],
    ["unordered", /timestamps cannot order/, (run: Run) => { run.startedAt = before.run.startedAt; }]
  ] as const) {
    const changed = structuredClone(after);
    change(changed.run);
    changed.run.fingerprints = buildFingerprints(changed.run);
    const result = compare(changed);
    assert.equal(result.ok, false, code);
    assert.equal(result.code, code);
    assert.match(result.message, message);
  }
});

test("r2 methodology drift is an explicit incompatible-cohort refusal", () => {
  const before = makePublicSingleReportV2R2();
  before.run.runId = "run-method-before";
  before.run.startedAt = "2026-07-01T10:00:00.000Z";
  const after = makePublicSingleReportV2R2();
  after.run.runId = "run-method-after";
  after.run.startedAt = "2026-07-02T10:00:00.000Z";
  after.run.provenance.methodologyVersion = "3.0";
  after.run.fingerprints = buildFingerprints({
    conditions: after.run.conditions,
    provenance: after.run.provenance,
    toolchain: after.run.toolchain,
    detectors: after.run.detectors
  });

  const result = createLoadedTemporalComparison(loadedR2(before), loadedR2(after));
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.code, "incompatible");
  assert.match(result.message, /methodology version/i);
});

test("archive selection extracts the representative visit from r2 comparisons", () => {
  const older = makeShieldsInterventionReportV2R2();
  const newer = makeShieldsInterventionReportV2R2();
  newer.baseline.runId = "archive-new-baseline";
  newer.baseline.startedAt = "2026-07-10T11:00:00.000Z";
  newer.variant.runId = "archive-new-variant";
  newer.variant.startedAt = "2026-07-10T11:01:00.000Z";
  const right: LoadedReport = { source: "v2-r2-public", wire: newer, view: viewFromV2(newer, 2) };
  const left: LoadedReport = { source: "v2-r2-public", wire: older, view: viewFromV2(older, 2) };
  const result = createLoadedTemporalComparison(right, left);
  assert.deepEqual(archiveSourceVisits({ report: right, id: "later" }, { report: left, id: "earlier" }), [
    { id: "earlier", visit: "No blocking" },
    { id: "later", visit: "No blocking" }
  ]);
  assert.equal(result.ok, true);
  if (!result.ok || result.loaded.source !== "v2-r2-public" || result.loaded.wire.reportType !== "comparison") return;
  assert.equal(result.loaded.wire.baseline.runId, older.baseline.runId);
  assert.equal(result.loaded.wire.variant.runId, newer.baseline.runId);
});

test("mixed generations and v2/r1 pairs are refused by name", () => {
  const v1 = makeScanReportV1();
  const v1Loaded: LoadedReport = { source: "v1", wire: v1, view: viewFromV1Report(v1) };
  const r2 = makePublicSingleReportV2R2();
  r2.run.startedAt = "2026-07-11T10:00:00.000Z";
  const mixed = createLoadedTemporalComparison(v1Loaded, loadedR2(r2));
  assert.equal(mixed.ok, false);
  if (!mixed.ok) {
    assert.equal(mixed.code, "mixed-generation");
    assert.match(mixed.message, /cannot mix v1 and v2/i);
  }

  const r1Before = makePublicSingleReportV2();
  const r1After = makePublicSingleReportV2();
  r1After.run.runId = "r1-after";
  r1After.run.startedAt = "2026-07-10T11:00:00.000Z";
  const r1BeforeLoaded: LoadedReport = {
    source: "v2-public",
    wire: r1Before,
    view: viewFromV2(r1Before, 1)
  };
  const r1AfterLoaded: LoadedReport = {
    source: "v2-public",
    wire: r1After,
    view: viewFromV2(r1After, 1)
  };
  const r1Result = createLoadedTemporalComparison(
    r1BeforeLoaded,
    r1AfterLoaded
  );
  assert.equal(r1Result.ok, false);
  if (!r1Result.ok) {
    assert.equal(r1Result.code, "unsupported-revision");
    assert.match(r1Result.message, /revision 1/i);
  }

  const r1R2Result = createLoadedTemporalComparison(r1BeforeLoaded, loadedR2(r2));
  assert.equal(r1R2Result.ok, false);
  if (!r1R2Result.ok) {
    assert.equal(r1R2Result.code, "unsupported-revision");
    assert.match(r1R2Result.message, /revision 1/i);
  }
});

test("uploaded comparisons remain refused while uploaded r2 singles are selectable", () => {
  const single = makePublicSingleReportV2R2();
  assert.equal(temporalUploadSelectionError(loadedR2(single)), null);

  const comparison = makeTemporalReportV2R2();
  const loaded: LoadedReport = {
    source: "v2-r2-public",
    wire: comparison,
    view: viewFromV2(comparison, 2)
  };
  assert.match(temporalUploadSelectionError(loaded) ?? "", /single-scan/i);
});

test("the archive picker withholds exactly the reports Compare refuses for correction context", () => {
  for (const event of ledger.entries) {
    const published = event.state === "privacy-superseded" ? event.replacementReportIds?.[0] : event.reportIds[0];
    assert.ok(published, `${event.eventId} names no published report`);
    assert.equal(temporalComparisonRefusesReport(published), true, event.eventId);
  }
  assert.equal(temporalComparisonRefusesReport("20991231-00000000000000000000000000000000"), false);

  const gallery = readFileSync(path.join(process.cwd(), "app", "_components", "static-gallery.tsx"), "utf8");
  const groups = gallery.slice(gallery.indexOf("function buildHistoryGroups("));
  // The check runs before a report joins a history, so the two-visit minimum
  // counts only reports that can be compared.
  assert.match(
    groups,
    /if \(!key\) continue;(?:\s*\/\/[^\n]*)*\s*if \(temporalComparisonRefusesReport\(report\.id\)\) continue;\s*const existing = groups\.get\(key\);/
  );
  assert.match(gallery, /\{correctedReportsWithheld && \(\s*<p className="static-compare-note">\{CORRECTED_REPORTS_WITHHELD_NOTE\}<\/p>\s*\)\}/);
  assert.match(gallery, /Reports with a published correction or clarification are not offered here/);
});

test("redacted placeholders cannot establish a new shared temporal subject", () => {
  function single() {
    const wire = makeScanReportV1();
    return { source: "v1", wire, view: viewFromV1Report(wire) } as const;
  }
  for (const create of [single, () => loadedR2(makePublicSingleReportV2R2())]) {
    for (const marker of ["https://{label}.example.com/", "{invalid-url}", "https://{invalid-host}/"]) {
      const left = create();
      left.view.runs[0].conditions.requestedUrl = marker;
      for (const [a, b] of [[left, create()], [create(), left], [left, left]]) {
        const result = createLoadedTemporalComparison(a, b);
        assert.ok(!result.ok);
        assert.equal(result.code, "subject-mismatch");
        assert.match(result.message, /withheld/);
      }
    }
  }
});

test("an identical file is diagnosed as the same run before the timestamp tie", () => {
  const file = loadedR2(makePublicSingleReportV2R2());
  const duplicate = createLoadedTemporalComparison(file, file);
  assert.ok(!duplicate.ok && duplicate.code === "duplicate-run");
});

test("temporal comparisons refuse a different recorded consent activation", () => {
  const before = loadedR2(makeConsentSingleReportV2R2());
  const pending = makeConsentSingleReportV2R2();
  pending.run = makeConsentUnavailableRunR2();
  pending.run.runId = "run-after";
  pending.run.startedAt = "2026-07-02T10:00:00.000Z";
  assert.ok(readStoredScanReport(pending).ok);
  const after = loadedR2(pending);
  const result = createLoadedTemporalComparison(before, after);
  assert.ok(!result.ok && result.code === "incompatible");
  assert.match(result.message, /consent interactions/);
});

test("receipt labels preserve before and after chronology", () => {
  const view = viewFromV2(makeTemporalReportV2R2(), 2);
  assert.deepEqual(view.runs.map(run => runVisitLabel(run, view)), ["Before visit", "After visit"]);
});

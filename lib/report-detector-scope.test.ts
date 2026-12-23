import assert from "node:assert/strict";
import test from "node:test";
import { readStoredScanReport } from "./scan-report-reader";
import { makePublicSingleReportV2R2, makeShieldsInterventionReportV2R2 } from "./scan-report-v2-r2-fixtures";
import { toReportView, type ReportView } from "./scan-report-views";
import { reportDetectorScope } from "./detector-calibration-reader";

/** Through the reader and view the routes use. */
function viewOf(report: unknown): ReportView {
  const read = readStoredScanReport(JSON.parse(JSON.stringify(report)));
  if (!read.ok) assert.fail(`the fixture is refused by the reader: ${read.error}`);
  return toReportView(read.stored);
}

const DETECTOR = "cname-uncloaking";

test("a published rate applies to a comparison only where every arm completed the detector", () => {
  const view = viewOf(makeShieldsInterventionReportV2R2());
  assert.equal(view.runs.length, 2);
  for (const run of view.runs) {
    assert.equal(run.detectors?.[DETECTOR]?.status, "complete", "the fixture's arms both complete the detector");
  }
  assert.equal(reportDetectorScope(view).rateApplicable.includes(DETECTOR), false, "the Shields arm changes the conditions");
  // A second visit with the same passive conditions is eligible until it
  // loses evidence. Exercise both arms of the reader's all-runs rule.
  for (const run of view.runs) {
    run.conditions.gpcEnabled = false;
    run.conditions.shieldsMode = "classification";
  }
  assert.equal(reportDetectorScope(view).rateApplicable.includes(DETECTOR), true);

  // Complete on the baseline, partial on the variant: the variant's evidence
  // was truncated, which is the case a study censors.
  view.runs[1].detectors![DETECTOR] = { ...view.runs[1].detectors![DETECTOR], status: "partial" };
  const scope = reportDetectorScope(view);
  assert.equal(
    scope.rateApplicable.includes(DETECTOR),
    false,
    "a detector partial on one arm is not rate-applicable to the comparison"
  );
  assert.equal(scope.qualified.includes(DETECTOR), true, "it still qualifies the page: it ran on both arms");

  // An arm with no ledger cannot establish that any detector completed.
  view.runs[1].detectors = null;
  assert.deepEqual(
    reportDetectorScope(view).rateApplicable,
    [],
    "an arm with no ledger leaves no detector rate-applicable"
  );
});

test("a different detector, setting or censored input keeps the observation and withholds the rate", () => {
  const view = viewOf(makePublicSingleReportV2R2());
  assert.deepEqual(reportDetectorScope(view).rateApplicable, [], "the fixture enables GPC");
  view.runs[0].conditions.gpcEnabled = false;
  assert.ok(reportDetectorScope(view).rateApplicable.includes(DETECTOR));
  for (const change of [
    (visit: ReportView["runs"][number]) => { visit.detectors![DETECTOR].version = "old"; },
    (visit: ReportView["runs"][number]) => { visit.conditions.deviceKind = "mobile"; },
    (visit: ReportView["runs"][number]) => { visit.conditions.gpcEnabled = true; },
    (visit: ReportView["runs"][number]) => { visit.conditions.consentMode = "reject-all"; },
    (visit: ReportView["runs"][number]) => { visit.quality.byFamily!.requests.outcome = "censored"; },
    (visit: ReportView["runs"][number]) => { visit.quality.facts = null; }
  ]) {
    const changed = structuredClone(view);
    change(changed.runs[0]);
    const scope = reportDetectorScope(changed);
    assert.ok(scope.qualified.includes(DETECTOR));
    assert.ok(!scope.rateApplicable.includes(DETECTOR));
  }
});

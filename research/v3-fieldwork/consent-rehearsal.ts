// Exercise the seven outcomes in PILOT.md offline. This does not collect
// evidence, accept field labels or implement the hosted commitment protocol.
import path from "node:path";
import { makeSyntheticReportV3 } from "../../lib/v3-test-fixtures";
import { checkBaseline, gaps, visitIdentity } from "../../lib/v3/measurement-coverage";
import { validateScanReportV3, type ScanReportV3 } from "../../lib/v3/schema";

type Label = "present" | "absent" | "uncertain";
type Reference = { caseId: string; primary: [Label, Label]; tiebreaker: Label };
type Visit = { caseId: string; report: ScanReportV3 | null };
const { resolveV4ReferenceLabel } = require(path.resolve("scripts/calibration-v4-labels-lib.mjs"));

// The plan determines every slot, even if the visit or the reference is missing.
const plan = ["top", "embedded", "lookalike"].flatMap(group =>
  [1, 2, 3, 4].map(n => group + "-" + n));
const address = (id: string) => "https://shop.example/" + id;

function indexCases<T extends { caseId: string }>(rows: T[]) {
  const index = new Map(rows.map(row => [row.caseId, row]));
  if (rows.length !== plan.length || !plan.every(id => index.has(id))) {
    throw new Error("Expected one entry for each of the twelve consent cases");
  }
  return index;
}

function referenceFor({ primary, tiebreaker }: Reference): Label {
  if (primary.length !== 2) throw new Error("Expected two primary labels");
  return resolveV4ReferenceLabel({
    labels: primary.map((value, i) => ({ labelerId: "synthetic-" + i, value })),
    tiebreaker: { labelerId: "synthetic-third", value: tiebreaker }
  }).value;
}

function predictionFor(report: ScanReportV3 | null): Label {
  if (!report || gaps(report, "consent").length) return "uncertain";
  return report.leadArm.consent.banner.detected ? "present" : "absent";
}

export function scoreConsentRehearsal(visits: Visit[], references: Reference[]) {
  const observations = indexCases(visits);
  const labels = indexCases(references);
  const reportIds = new Set<string>();
  let identity: string | undefined;
  const counts = {
    truePositive: 0, falsePositive: 0, trueNegative: 0, falseNegative: 0,
    unknownPredictionOnly: 0, unknownReferenceOnly: 0, bothUnknown: 0
  };
  for (const id of plan) {
    const { report } = observations.get(id)!;
    if (report !== null) {
      if (validateScanReportV3(report).length || report.targetUrl !== address(id) ||
          report.finalUrl !== address(id) || reportIds.has(report.reportId) ||
          report.comparisonArms.length || report.comparisons.length) {
        throw new Error("Invalid or mismatched consent report for " + id);
      }
      checkBaseline(report, "cli");
      identity ??= visitIdentity(report);
      if (identity !== visitIdentity(report)) throw new Error("Inconsistent visit conditions");
      reportIds.add(report.reportId);
    }
    const prediction = predictionFor(report);
    const reference = referenceFor(labels.get(id)!);
    if (prediction === "uncertain") {
      if (reference === "uncertain") counts.bothUnknown++;
      else counts.unknownPredictionOnly++;
    } else if (reference === "uncertain") counts.unknownReferenceOnly++;
    else if (reference === "present") {
      if (prediction === "present") counts.truePositive++;
      else counts.falseNegative++;
    } else if (prediction === "present") counts.falsePositive++;
    else counts.trueNegative++;
  }
  return { synthetic: true, total: plan.length, counts };
}

// These fixed inputs include mistakes on purpose. Neither side is computed
// from the other. The case group never supplies a reference label.
export function syntheticConsentCases() {
  const readings = [true, true, false, null, true, true, false, "partial", false, false, true, null] as const;
  const visits: Visit[] = plan.map((caseId, i) => {
    const reading = readings[i];
    if (reading === null) return { caseId, report: null };
    const url = address(caseId);
    const report = makeSyntheticReportV3({
      reportId: "20261126-" + String(i + 1).padStart(32, "0"), targetUrl: url, finalUrl: url
    });
    const { leadArm: arm, provenance } = report;
    provenance.acquisition = "cli";
    provenance.buildCommit = "1".repeat(40);
    provenance.engineVersions.filterListsDigest = "2".repeat(64);
    provenance.engineVersions.entityCatalogDigest = "3".repeat(64);
    arm.finalUrl = arm.network[0].url = url;
    arm.probes.adblockLists = { status: "complete" };
    if (reading === "partial") arm.probes.consent = { status: "partial", reason: "arm-deadline-exceeded" };
    if (reading === false) {
      arm.consent.banner = { detected: false, cmp: "OneTrust", hasFirstLayerAccept: false,
        hasFirstLayerReject: false, hasSettingsEntry: false };
    }
    return { caseId, report };
  });
  const unanimous: Label[] = ["present", "present", "present", "present",
    "present", "uncertain", "present", "present", "absent", "absent", "absent", "uncertain"];
  const references: Reference[] = plan.map((caseId, i) => ({
    caseId, primary: [unanimous[i], unanimous[i]], tiebreaker: "uncertain"
  }));
  references[1] = { caseId: plan[1], primary: ["absent", "present"], tiebreaker: "present" };
  return { visits, references };
}

export function rehearseConsent() {
  const { visits, references } = syntheticConsentCases();
  return scoreConsentRehearsal(visits, references);
}

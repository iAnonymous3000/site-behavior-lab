import { toPublicScanReportV3 } from "../public-report";
import type { ScanReportV3, WatchRegressionKindV3 } from "../schema";
import type { PageMappingV3 } from "./visit-pair";
import {
  diffScanReportsV3, newServiceAlertV3, evaluateDiffComparabilityV3, REGRESSION_RULE_FAMILIES_V3 as familyByRule, SINGLE_PAIR_NOTE
} from "./watch-diff";

/** Compare each observation to the same reference. The two follow-up visits
 * must also agree on the subject and conditions, in strictly increasing order.
 * Only an emitted alert category is being tested for recurrence. */
export function evaluateRepeatV3(
  baseline: ScanReportV3, first: ScanReportV3, repeat: ScanReportV3, mapping?: PageMappingV3
) {
  // Qualify historical evidence once per input, consistently with pair comparisons.
  baseline = toPublicScanReportV3(baseline, "display");
  first = toPublicScanReportV3(first, "display");
  repeat = toPublicScanReportV3(repeat, "display");
  const left = diffScanReportsV3(baseline, first, mapping);
  const right = diffScanReportsV3(baseline, repeat, mapping);
  const followUp = evaluateDiffComparabilityV3(first, repeat);
  const comparisons = [left.comparability, right.comparability, followUp];
  // An out-of-order or mismatched trio cannot produce a repeat verdict.
  // Keep any separately valid pair alert inspectable in the evidence below.
  const blockers = [...new Set(comparisons.flatMap(c => c.reasons))];
  const checks = (Object.keys(familyByRule) as WatchRegressionKindV3[]).map(rule => {
    const family = familyByRule[rule];
    const coverage = comparisons.map(c => c.families[family]);
    const reasons = [...new Set(coverage.flatMap(c => c.reasons))];
    const alertFor = (pair: typeof left) => rule === "new-tracking-entities"
      ? newServiceAlertV3(pair.comparability, pair.entitiesAdded)
      : pair.regressions.find(alert => alert.kind === rule) ?? null;
    const firstAlert = alertFor(left);
    const repeatAlert = alertFor(right);
    const result = coverage.some(c => c.status !== "comparable") ? "insufficient-evidence"
      : firstAlert ? repeatAlert ? "both" : "first-only"
      : repeatAlert ? "repeat-only" : "neither";
    return { rule, family, result, firstAlert, repeatAlert, reasons };
  });
  const alert = checks.some(c => c.firstAlert || c.repeatAlert);
  const incomplete = checks.some(c => c.result === "insufficient-evidence");
  const visit = ({ reportId, scannedAt }: ScanReportV3) => ({ reportId, scannedAt });
  return {
    baseline: visit(baseline), first: visit(first), repeat: visit(repeat),
    requestedBasis: left.comparability.basis,
    blockers,
    outcome: blockers.length ? "insufficient-evidence" : alert ? "policy-violation" : incomplete ? "insufficient-evidence" : "pass",
    checks,
    notes: [
      "Each alert compares a later visit to the same baseline. Both means the same rule fired twice. Destinations, values and causes can differ.",
      "A single alert remains actionable even if it did not repeat. These observations cannot establish a cause.",
      ...new Set([...left.comparability.notes, ...right.comparability.notes, ...followUp.notes]
        .filter(note => note !== SINGLE_PAIR_NOTE))
    ]
  };
}

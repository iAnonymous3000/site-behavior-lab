/** Shared evidence checks for readers, storage, scan responses and the CLI. */
import { resolveArmComparisonsV3 } from "./scanner/summary";
import { isPreV31ScannerVersionV3, isPreV34ScannerVersionV3, isTypingTestWithheldV3, validateScanReportV3, type ScanReportV3 } from "./schema";
import { summaryIssuesV3 } from "./visit-evidence";
export * from "./visit-evidence";

/** Omitted comparisons and nulls assert nothing. Ignore retired measurements
 * that the public reader deliberately withholds for older scanner versions. */
function comparisonIssues(report: ScanReportV3): string[] {
  if (!report.comparisons.length) return [];
  const supported = new Map(resolveArmComparisonsV3(report).map(result => [result.arm.armId, result]));
  const version = report.provenance.scannerVersion;
  const issues: string[] = [];
  for (const [i, row] of report.comparisons.entries()) {
    const pair = supported.get(row.variantArmId);
    if (row.baselineArmId !== report.leadArm.armId || !pair?.delta) {
      issues.push(`comparisons[${i}] is unsupported by the recorded visits`);
      continue;
    }
    const { arm, delta } = pair;
    for (const field of ["cookiesDelta", "beaconsDelta", "fingerprintKindsDelta", "keystrokeLeaksDelta"] as const) {
      if (row[field] === delta[field]) continue;
      if (field === "fingerprintKindsDelta" && isPreV31ScannerVersionV3(version)) continue;
      if (field === "keystrokeLeaksDelta") {
        if (isTypingTestWithheldV3(version)) continue;
        // 3.2 and 3.3 subtracted raw leak counts even for skipped probes.
        // Check the old arithmetic. Readers still project these to null.
        const base = report.leadArm;
        if (isPreV34ScannerVersionV3(version) && delta[field] === null &&
            base.summary.keystrokeLeaksCount === base.keystrokes.leaks.length &&
            arm.summary.keystrokeLeaksCount === arm.keystrokes.leaks.length &&
            row[field] === arm.keystrokes.leaks.length - base.keystrokes.leaks.length) continue;
      }
      issues.push(`comparisons[${i}].${field} is unsupported by the recorded visits`);
    }
  }
  return issues;
}

export function reportIssuesAfterSchemaV3(report: ScanReportV3, format: "field" | "reader" = "field"): string[] {
  const comparisons = comparisonIssues(report);
  const issues = summaryIssuesV3(report, format);
  if (comparisons.length) issues.push(...(format === "reader"
    ? ["The comparison does not match the evidence in the recorded visits."]
    : comparisons));
  return issues;
}

export function validateReportEvidenceV3(value: unknown, format: "field" | "reader" = "field"): string[] {
  const issues = validateScanReportV3(value);
  return issues.length ? issues : reportIssuesAfterSchemaV3(value as ScanReportV3, format);
}

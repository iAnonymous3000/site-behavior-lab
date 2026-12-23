import { formatProbeReasonV3, hasIncompleteScrollV3, sameFinalPageV3 } from "../lib/v3/schema.ts";

// Only a loaded pair with no delta can fall through here. A missing visit,
// a broken diff or a disabled engine must fail the deployment check.
export function withheldShieldsReason(report) {
  if (report.schemaVersion !== 3 || !Array.isArray(report.comparisons) || report.comparisons.length ||
      !Array.isArray(report.comparisonArms) || report.comparisonArms.length !== 1) return null;
  const baseline = report.leadArm;
  const standard = report.comparisonArms[0];
  const versions = report.provenance?.engineVersions;
  if (baseline?.conditions?.shieldsMode !== "off" || standard?.conditions?.shieldsMode !== "standard" ||
      baseline.loadOutcome !== "ok" || standard.loadOutcome !== "ok" ||
      ![versions?.adblockRust, versions?.filterListsDigest].every(value => typeof value === "string" && value.trim())) return null;

  const gaps = [];
  for (const [name, arm] of [["baseline", baseline], ["standard", standard]]) {
    if (!Array.isArray(arm.phases) || !arm.probes?.network || arm.probes.adblockLists?.status === "unavailable" ||
        arm.probes.network.reason === "adblock-engine-unavailable") return null;
    if (hasIncompleteScrollV3(arm)) gaps.push(`${name} scroll incomplete`);
    for (const probe of ["network", "adblockLists"]) {
      const entry = arm.probes[probe];
      if (!entry || entry.status === "complete") continue;
      const reason = typeof entry.reason === "string" && formatProbeReasonV3(entry.reason);
      gaps.push(`${name} ${probe} incomplete${reason ? ": " + reason : ""}`);
    }
  }
  if (!sameFinalPageV3(baseline.finalUrl, standard.finalUrl)) gaps.push("different or unknown final pages");
  return gaps.join(", ") || "no Standard comparison row";
}

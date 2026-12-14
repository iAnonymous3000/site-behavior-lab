/**
 * Offline feasibility check for a v3 study. Only count evidence actually in
 * the manifest. The seeder can omit unsuccessful visits, so the number of
 * attempted scans and the number of independent reference labels are unknown.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { partyKey } from "../../lib/domain-utils";
import { SERVER_STORED_REPORT_JSON_MAX_BYTES, STATIC_REPORT_MANIFEST_JSON_MAX_BYTES } from "../../lib/report-resource-limits";
import { summarizeStatusManifestV3 } from "../../lib/status-snapshot-v3";
import { parseStrictJson } from "../../lib/strict-json";
import { canonicalJsonV3, storedReportV3Digest } from "../../lib/v3/redaction";
import { evaluateDiffComparabilityV3 } from "../../lib/v3/runtime/watch-diff";
import { buildArmSummaryV3 } from "../../lib/v3/scanner/summary";
import {
  inferFirstPartySiteDomainV3,
  isPreV34ScannerVersionV3,
  validateScanReportV3,
  type ScanArmV3,
  type ScanPhaseName,
  type ScanReportV3
} from "../../lib/v3/schema";

export const families = ["network", "keystrokes", "beacons", "consent", "fingerprinting", "cname", "policy"] as const;
type Family = typeof families[number];
export const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
export const parse = (bytes: Buffer, limit: number) =>
  parseStrictJson(new TextDecoder("utf8", { fatal: true }).decode(bytes), limit);

export function visitIdentity(report: ScanReportV3) {
  return sha256(Buffer.from(canonicalJsonV3([report.provenance, report.leadArm.conditions])));
}

function completed(arm: ScanArmV3, name: ScanPhaseName) {
  const phases = arm.phases.filter(phase => phase.name === name);
  return phases.length === 1 && phases[0].status === "completed" && !phases[0].reason;
}

// Keep raw probe statuses alongside the stricter joint counts. These filters
// describe the evidence a proposed study would need from a single baseline.
// A later study must still establish an independent reference for each label.
export function gaps(report: ScanReportV3, family: Family) {
  const arm = report.leadArm;
  const reasons: string[] = [];
  const requireProbe = (name: keyof ScanArmV3["probes"]) => {
    const probe = arm.probes[name];
    if (probe?.status !== "complete" || probe.reason !== undefined ||
        (probe.omittedCount !== undefined && probe.omittedCount !== 0)) {
      reasons.push(name);
    }
  };
  if (arm.loadOutcome !== "ok" || arm.httpStatus !== 200 || !completed(arm, "passive-load")) reasons.push("load");
  if (!arm.network.length) reasons.push("no-requests");
  if (arm.conditions.scrollCheck && !completed(arm, "scroll-interaction")) reasons.push("scroll");
  if (Object.values(arm.probes).some(probe => probe.reason === "cache-disable-failed")) reasons.push("cache");
  requireProbe(family);
  if (family === "beacons" || family === "keystrokes" || family === "cname" || family === "policy") {
    requireProbe("network");
  }
  if (family === "cname" || family === "policy") requireProbe("adblockLists");
  if (family === "keystrokes") {
    requireProbe("websockets");
    if (!arm.conditions.activeInputProbe || !completed(arm, "active-input") ||
        !Number.isSafeInteger(arm.keystrokes.fieldsTyped) || arm.keystrokes.fieldsTyped < 1) reasons.push("input");
  }
  if (family === "consent" && !completed(arm, "consent-choice")) reasons.push("consent-phase");
  if (family === "policy") {
    requireProbe("cname");
    if (!arm.conditions.policyCheck || !completed(arm, "policy-check") || !arm.policy ||
        arm.policy.truncated || !Number.isSafeInteger(arm.policy.textLength) || arm.policy.textLength < 1) {
      reasons.push("policy-text");
    }
  }
  return reasons;
}

export function checkBaseline(report: ScanReportV3, acquisition: "cli" | "ci-corpus" = "ci-corpus") {
  const { leadArm: arm, provenance } = report;
  const { filterListsDigest, entityCatalogDigest } = provenance.engineVersions;
  if (isPreV34ScannerVersionV3(provenance.scannerVersion) || !/^sbl-v3\./.test(provenance.scannerVersion) ||
      !/^[a-f0-9]{40}$/.test(provenance.buildCommit) || provenance.acquisition !== acquisition ||
      ![filterListsDigest, entityCatalogDigest].every(value => /^[a-f0-9]{64}$/.test(value)) ||
      ![provenance.locale, provenance.timezone, provenance.egressRegion, ...Object.values(provenance.engineVersions)]
        .every(value => typeof value === "string" && value.trim())) {
    throw new Error("Unsupported or incomplete v3 producer identity");
  }
  if (arm.armId !== "baseline" || arm.finalUrl !== report.finalUrl || arm.conditions.shieldsMode !== "off" ||
      arm.conditions.gpcEnabled || arm.conditions.consentMode !== "observe" || arm.consent.mode !== "observe" ||
      arm.consent.interaction.attempted || arm.consent.interaction.clicked) {
    throw new Error("Expected an observation-only baseline");
  }
  const finalUrl = new URL(report.finalUrl);
  if (!["https:", "http:"].includes(finalUrl.protocol) || partyKey(finalUrl.hostname) !== report.canonicalDomain ||
      !/^https?:$/.test(new URL(report.targetUrl).protocol)) throw new Error("Invalid baseline address");
  if (!isDeepStrictEqual(arm.summary, buildArmSummaryV3({ ...arm, firstPartyDomain: inferFirstPartySiteDomainV3(report) }))) {
    throw new Error("Stored baseline summary disagrees with observations");
  }
}

// A deliberately narrow inventory. Three reports are only a candidate triplet,
// even with identical recorded conditions. Independence requires external proof.
export function candidateTriplet(group: ScanReportV3[]) {
  return group.length === 3 && new Set(group.map(report => report.scannedAt)).size === 3 &&
    group.every(report => !report.comparisonArms.length && !report.comparisons.length &&
      report.targetUrl === group[0].targetUrl && report.finalUrl === group[0].finalUrl);
}

export function visitPairs<T>(group: T[]) {
  return group.flatMap((visit, index) =>
    group.slice(0, index).map(previous => [previous, visit] as const)
  );
}

export function compareTriplet(group: ScanReportV3[]) {
  return visitPairs(group).map(([previous, visit]) => evaluateDiffComparabilityV3(previous, visit));
}

export function auditV3Coverage(manifest: Buffer, read: (file: string) => Buffer) {
  const { reports, summary } = summarizeStatusManifestV3(parse(manifest, STATIC_REPORT_MANIFEST_JSON_MAX_BYTES), sha256(manifest));
  const coverage = families.map(family => ({
    family, reported: { complete: 0, partial: 0, unavailable: 0, skipped: 0 },
    coveredBaselines: 0, comparableTriplets: 0, excluded: [] as { reportId: string; missing: string[] }[]
  }));
  let comparisonArmsIgnored = 0;
  let candidateTriplets = 0;
  let identity: string | undefined;
  const readReport = (entry: typeof reports[number]) => {
    const bytes = read(entry.file);
    if (bytes.length !== entry.bytes || sha256(bytes) !== entry.sha256) throw new Error("Report bytes differ from manifest");
    const report = parse(bytes, SERVER_STORED_REPORT_JSON_MAX_BYTES) as ScanReportV3;
    if (validateScanReportV3(report).length || report.reportId !== entry.reportId || report.scannedAt !== entry.scannedAt ||
        report.canonicalDomain !== entry.canonicalDomain || storedReportV3Digest(report) !== entry.reportDigest) {
      throw new Error("Invalid report or manifest identity mismatch");
    }
    checkBaseline(report);
    const conditions = visitIdentity(report);
    identity ??= conditions;
    if (identity !== conditions) throw new Error("Mixed producer or baseline conditions");
    comparisonArmsIgnored += report.comparisonArms.length;
    return report;
  };
  // Retain full network and probe observations for at most one site at a time.
  for (const entries of Map.groupBy(reports, entry => entry.canonicalDomain).values()) {
    const group = entries.map(readReport).sort((a, b) => a.scannedAt.localeCompare(b.scannedAt));
    const triplet = candidateTriplet(group);
    if (triplet) candidateTriplets++;
    const pairs = triplet ? compareTriplet(group) : [];
    for (const row of coverage) {
      const before = row.excluded.length;
      for (const report of group) {
        row.reported[report.leadArm.probes[row.family].status]++;
        const missing = gaps(report, row.family);
        if (missing.length) row.excluded.push({ reportId: report.reportId, missing });
        else row.coveredBaselines++;
      }
      if (triplet && row.excluded.length === before &&
          pairs.every(pair => pair.families[row.family].status === "comparable")) row.comparableTriplets++;
    }
  }
  return {
    scope: "Published baselines only. Missing attempts, independent labels and fresh browser sessions cannot be inferred.",
    manifestSha256: summary.manifestSha256, sites: summary.siteCount, baselines: summary.reportCount,
    producerAndConditionsSha256: identity!,
    comparisonArmsIgnored, candidateTriplets, coverage
  };
}

if (require.main === module) {
  const read = (name: string) => readFileSync(path.join("public/v3", name));
  console.log(JSON.stringify(auditV3Coverage(read("manifest.json"), read), null, 2));
}

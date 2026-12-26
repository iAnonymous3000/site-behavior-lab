/**
 * Offline evidence coverage counts published baselines only. Report attempted
 * targets separately when the seeder or a reviewed publication recorded them.
 */
import { findingsV3 } from "./findings";
import { toPublicScanReportV3 } from "./public-report";
import { reportSiteDomainV3 } from "./entity-evidence";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { partyKey } from "../domain-utils";
import { SERVER_STORED_REPORT_JSON_MAX_BYTES, STATIC_REPORT_MANIFEST_JSON_MAX_BYTES } from "../report-resource-limits";
import { summarizeStatusManifestV3 } from "../status-snapshot-v3";
import { parseStrictJson } from "../strict-json";
import { canonicalJsonV3, storedReportV3Digest } from "./redaction";
import { evaluateDiffComparabilityV3 } from "./runtime/watch-diff";
import { qualifyRecordedVisitV3 } from "./page-subject";
import { buildArmSummaryV3 } from "./scanner/summary";
import {
  isPreV34ScannerVersionV3,
  validateScanReportV3,
  type ScanReportV3
} from "./schema";

import { coverageGaps, families, type Family } from "./coverage";

export { families };
export const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
export const parse = (bytes: Buffer, limit: number) =>
  parseStrictJson(new TextDecoder("utf8", { fatal: true }).decode(bytes), limit);

export function visitIdentity(report: ScanReportV3) {
  return sha256(Buffer.from(canonicalJsonV3([report.provenance, report.leadArm.conditions])));
}

// Keep raw probe statuses alongside the stricter joint counts. These filters
// describe the evidence a proposed study would need from a single baseline.
// A later study must still establish an independent reference for each label.
export function gaps(report: ScanReportV3, family: Family) {
  const arm = qualifyRecordedVisitV3(report.leadArm, report.provenance.scannerVersion, report.provenance.engineVersions.entityCatalogDigest);
  return coverageGaps(arm, family);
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
  if (!isDeepStrictEqual(arm.summary, buildArmSummaryV3({
    ...arm, firstPartyDomain: reportSiteDomainV3(report, arm), catalogDigest: entityCatalogDigest
  }))) {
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

type Selection = { attempted: number; omitted: { host: string; reason: string }[]; source?: string };

function publicationSelection(data: unknown, digest: string, count: number): Selection | null {
  // Bind the reviewed omissions to the original manifest bytes. A new run
  // with the same number of successful reports cannot inherit these reasons.
  if (digest === "d4484f2d12d7d10506c1451ef1b931eb5d05f818b56c47bb0c33eee70930ca02") {
    return {
      attempted: 28,
      source: "https://github.com/iAnonymous3000/site-behavior-lab/commit/04d075d234bad63edd2bece705d873b06003cc34",
      omitted: [{ host: "www.nytimes.com", reason: "HTTP 403" }, { host: "www.cnn.com", reason: "page load unconfirmed" }]
    };
  }
  if (!data || typeof data !== "object" || !("selection" in data)) return null;
  const s = data.selection as Partial<Selection>;
  if (!s || typeof s.attempted !== "number" || !Number.isSafeInteger(s.attempted) ||
      s.attempted < count || s.attempted > 50) throw new Error("Invalid seed attempt count");
  const omitted = s.omitted ?? [];
  if (!Array.isArray(omitted) || (s.omitted !== undefined && omitted.length !== s.attempted - count) ||
      omitted.some(row => !row || typeof row.host !== "string" || !/^[a-z0-9.-]{1,253}$/.test(row.host) ||
        !["no-publishable-report", "redaction-review"].includes(row.reason)) || new Set(omitted.map(row => row.host)).size !== omitted.length) {
    throw new Error("Invalid omitted seed targets");
  }
  return {
    attempted: s.attempted,
    omitted: omitted.map(row => ({
      host: row.host, reason: row.reason === "redaction-review" ? "withheld after redaction review" : "no publishable report"
    }))
  };
}

export function auditV3Coverage(manifest: Buffer, read: (file: string) => Buffer) {
  const data = parse(manifest, STATIC_REPORT_MANIFEST_JSON_MAX_BYTES);
  const { reports, summary } = summarizeStatusManifestV3(data, sha256(manifest));
  const selection = publicationSelection(data, summary.manifestSha256, summary.reportCount);
  const coverage = families.map(family => ({
    family, reported: { complete: 0, partial: 0, unavailable: 0, skipped: 0 },
    coveredBaselines: 0, comparableTriplets: 0, excluded: [] as { reportId: string; missing: string[] }[]
  }));
  // Keep comparison visits out of the baseline study. Separately show how
  // the current reader interprets every arm, bound to the original bytes.
  const groupCounts = () => ({ baselines: 0, visitOrNetworkGaps: 0, visits: 0, supported: 0, noneSupported: 0 });
  const interpretation = {
    visits: 0, withCutoff: 0, offsetsAboveMarker: 0, visitsAboveMarker: 0, reportsAboveMarker: 0,
    completeRequalified: 0, reportsRequalified: 0, recordedComparisons: 0, supportedComparisons: 0,
    comparisonVisits: 0, sameSiteAnalyticsComparisons: 0,
    byRecordedThirdPartyDomains: { belowFive: groupCounts(), fiveOrMore: groupCounts(), unknown: groupCounts() }
  };
  let candidateTriplets = 0;
  let identity: string | undefined;
  let scannerVersion: string | undefined;
  let typingOff = true;
  const readReport = (entry: typeof reports[number]) => {
    const bytes = read(entry.file);
    if (bytes.length !== entry.bytes || sha256(bytes) !== entry.sha256) throw new Error("Report bytes differ from manifest");
    const report = parse(bytes, SERVER_STORED_REPORT_JSON_MAX_BYTES) as ScanReportV3;
    if (validateScanReportV3(report).length || report.reportId !== entry.reportId || report.scannedAt !== entry.scannedAt ||
        report.canonicalDomain !== entry.canonicalDomain || storedReportV3Digest(report) !== entry.reportDigest) {
      throw new Error("Invalid report or manifest identity mismatch");
    }
    checkBaseline(report);
    if (report.leadArm.conditions.activeInputProbe !== false) typingOff = false;
    const conditions = visitIdentity(report);
    identity ??= conditions;
    scannerVersion ??= report.provenance.scannerVersion;
    if (identity !== conditions) throw new Error("Mixed producer or baseline conditions");
    const f = findingsV3(toPublicScanReportV3(report, "display"));
    const raw = [report.leadArm, ...report.comparisonArms];
    const before = interpretation.completeRequalified;
    let after = 0;
    for (const [i, visit] of f.visits.entries()) {
      interpretation.visits++;
      if (visit.timing.networkCutoffMs !== null) interpretation.withCutoff++;
      if (visit.timing.countedOffsetsAboveInputMarker) {
        after += visit.timing.countedOffsetsAboveInputMarker;
        interpretation.visitsAboveMarker++;
      }
      interpretation.completeRequalified += visit.probes.filter(p =>
        raw[i].probes[p.probe]?.status === "complete" && p.status !== "complete").length;
    }
    interpretation.offsetsAboveMarker += after;
    if (after) interpretation.reportsAboveMarker++;
    if (before !== interpretation.completeRequalified) interpretation.reportsRequalified++;
    interpretation.comparisonVisits += report.comparisonArms.length;
    interpretation.recordedComparisons += report.comparisons.length;
    const supported = f.comparisons.filter(c => c.comparable).length;
    interpretation.supportedComparisons += supported;
    interpretation.sameSiteAnalyticsComparisons += f.comparisons.filter(c => c.comparable && c.answer !== null).length;
    // Descriptive split on retained rows. An incomplete visit can fall on
    // either side of the threshold. Never classify withheld totals as zero.
    if (report.comparisonArms.length) {
      const baseline = f.visits[0];
      const key = baseline.thirdParty === null ? "unknown" :
        report.leadArm.summary.thirdPartyDomains >= 5 ? "fiveOrMore" : "belowFive";
      const group = interpretation.byRecordedThirdPartyDomains[key];
      group.baselines++;
      if (!baseline.networkComplete) group.visitOrNetworkGaps++;
      group.visits += report.comparisonArms.length;
      group.supported += supported;
      if (!supported) group.noneSupported++;
    }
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
    scope: "Coverage and triplets use baselines only. Interpretation includes all recorded visits. Independent labels and fresh browser sessions cannot be inferred.",
    selection, interpretation,
    manifestSha256: summary.manifestSha256, sites: summary.siteCount, baselines: summary.reportCount,
    producerAndConditionsSha256: identity!, scannerVersion: scannerVersion!,
    comparisonArmsIgnored: interpretation.comparisonVisits, candidateTriplets, typingOff, coverage
  };
}

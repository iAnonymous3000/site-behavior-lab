"use client";

import styles from "@/app/v3/v3.module.css";
import type { CorpusOverviewStatsV3 } from "@/lib/v3/schema";

export type CorpusSummaryCardDisplayV3 = {
  value: string;
  label: string;
  sub: string;
};

export type CorpusSummaryCardLabelsV3 = {
  sitesLabel: string;
  snapshotsSuffix: string;
  medianLabel: string;
  typingLabel: string;
  sgtmLabel: string;
};

export const CORPUS_EXPLORER_CARD_LABELS_V3: CorpusSummaryCardLabelsV3 = {
  sitesLabel: "Indexed Sites",
  snapshotsSuffix: "total v3 snapshots",
  medianLabel: "Median third-party domains",
  typingLabel: "Sites with Typing Test Transmissions",
  sgtmLabel: "Sites with same-site GA4, Meta, TikTok or Zaraz"
};

export const DEEP_CORPUS_CARD_LABELS_V3: CorpusSummaryCardLabelsV3 = {
  sitesLabel: "Indexed sites",
  snapshotsSuffix: "multi-arm snapshots",
  medianLabel: "Median third-party domains",
  typingLabel: "Sites with typing test transmissions",
  sgtmLabel: "Sites with same-site GA4, Meta, TikTok or Zaraz"
};

/** "1 site" or "N sites". */
function siteCountV3(count: number): string {
  return `${count} ${count === 1 ? "site" : "sites"}`;
}

function isCountWithin(value: number | undefined, limit: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= limit;
}

function completeAliasChecks(matches: number, complete: number): string {
  return `Tracking aliases (CNAME) on ${matches}/${complete} complete ${complete === 1 ? "check" : "checks"}`;
}

// A complete network log can still have unfinished DNS checks. Keep these
// denominators separate from the analytics counts on the same card.
function cnameSummary(stats: CorpusOverviewStatsV3, completeLogs: number, partialLogs: number) {
  const {
    measuredCnameSites: complete, sitesWithCnameCloaks: matches,
    partialCnameSites: partial, sitesWithCnameCloaksOnPartialVisits: partialMatches
  } = stats;
  if (!isCountWithin(complete, completeLogs) || !isCountWithin(matches, complete)) return "CNAME coverage unknown";
  if (partial === undefined && partialMatches === undefined) {
    return complete ? completeAliasChecks(matches, complete) : "CNAME coverage unknown";
  }
  if (!isCountWithin(partial, completeLogs + partialLogs - complete) || !isCountWithin(partialMatches, partial)) {
    return "CNAME coverage unknown";
  }
  if (!complete && !partial) return "CNAME coverage incomplete or unknown";
  const total = matches + partialMatches;
  const parts = [total ? `Tracking aliases (CNAME) on ${siteCountV3(total)}` : "Tracking aliases (CNAME)"];
  if (complete) parts.push(`${matches}/${complete} complete`);
  if (partial) parts.push(`${partialMatches}/${partial} partial`);
  const excluded = stats.distinctSites - complete - partial;
  if (excluded) parts.push(`${excluded} excluded`);
  return parts.join(" · ");
}

/**
 * Build the four corpus summary cards from `CorpusOverviewStatsV3`.
 *
 * Every metric counts only over sites whose required coverage status is known
 * and states that denominator explicitly. Rows whose status is unknown (or
 * legacy snapshots lacking the new status counters) read as `Unknown` rather
 * than `Not measured` or `Not tested`.
 */
export function buildCorpusSummaryCardsV3(
  stats: CorpusOverviewStatsV3,
  labels: CorpusSummaryCardLabelsV3 = CORPUS_EXPLORER_CARD_LABELS_V3
): [
  CorpusSummaryCardDisplayV3,
  CorpusSummaryCardDisplayV3,
  CorpusSummaryCardDisplayV3,
  CorpusSummaryCardDisplayV3
] {
  const sitesCard: CorpusSummaryCardDisplayV3 = {
    value: String(stats.distinctSites),
    label: labels.sitesLabel,
    sub: `${stats.totalReports} ${labels.snapshotsSuffix}${stats.includesExampleControl === true ? " · Includes the example.com control page" : ""}`
  };

  if (stats.distinctSites === 0) {
    return [
      sitesCard,
      { value: "0", label: labels.medianLabel, sub: "No archived visits yet" },
      { value: "0", label: labels.typingLabel, sub: "No archived visits yet" },
      { value: "0", label: labels.sgtmLabel, sub: "No archived visits yet" }
    ];
  }

  // Card 2: Median third-party domains
  const { knownNetworkStatusSites: knownNet, measuredNetworkSites: measuredNet } = stats;
  const hasNetworkMeta = isCountWithin(knownNet, stats.distinctSites) &&
    knownNet > 0 && isCountWithin(measuredNet, knownNet);
  let medianValue: string;
  let medianSub: string;
  if (!hasNetworkMeta) {
    medianValue = "Unknown";
    medianSub = "Coverage status unknown";
  } else {
    const unknownNet = stats.distinctSites - knownNet;
    medianValue = measuredNet > 0 ? String(stats.medianThirdPartyDomains) : unknownNet > 0 ? "Unknown" : "Not measured";
    medianSub = `${measuredNet} of ${siteCountV3(knownNet)} loaded with complete network logs.`;
    if (unknownNet > 0) {
      medianSub += ` Capture status unknown for ${unknownNet} other ${unknownNet === 1 ? "site" : "sites"}.`;
    } else if (measuredNet > 0) {
      medianSub += " The methodology also checks scrolling and page changes.";
    }
  }

  // Card 3: Sites with Typing Test Transmissions
  const {
    knownKeystrokeStatusSites: knownKs,
    sitesWithKeystrokeProbeExercised: testedKs,
    sitesWithKeystrokePartialCapture: partialKs,
    sitesWithKeystrokeLeaks: matchedKs
  } = stats;
  let typingValue: string;
  let typingSub: string;
  if (!isCountWithin(knownKs, stats.distinctSites) || knownKs === 0 ||
      !isCountWithin(testedKs, knownKs) || !isCountWithin(partialKs, testedKs) ||
      !isCountWithin(matchedKs, testedKs)) {
    typingValue = "Unknown";
    typingSub = "Coverage status unknown";
  } else {
    const unknownKs = stats.distinctSites - knownKs;
    typingSub = `${testedKs - partialKs} complete · ${partialKs} partial · ${knownKs - testedKs} untested`;
    if (unknownKs) typingSub += ` · ${unknownKs} unknown`;
    if (testedKs === 0) {
      typingValue = unknownKs > 0 ? "Unknown" : "Not tested";
    } else if (matchedKs === 0) {
      typingValue = "None seen";
    } else {
      typingValue = partialKs > 0 ? `at least ${matchedKs}` : String(matchedKs);
    }
  }

  // The two groups are disjoint. A partial capture can establish a positive
  // request match without entering the complete-visit denominator.
  const {
    derivedCountsCurrentSites: complete,
    sitesWithServerSideTagging: completeMatches,
    partialNetworkSitesWithCurrentCounts: partial,
    sitesWithFirstPartyAnalyticsOnPartialVisits: partialMatches
  } = stats;
  let sgtmValue: string;
  let sgtmSub: string;
  const analyticsLimit = "Only analytics messages the scanner could read are counted.";
  const hasPartialCounts = partial !== undefined || partialMatches !== undefined;
  if (!hasNetworkMeta || !isCountWithin(complete, measuredNet) || !isCountWithin(completeMatches, complete) ||
      (hasPartialCounts && (!isCountWithin(partial, knownNet - measuredNet) || !isCountWithin(partialMatches, partial)))) {
    sgtmValue = "Unknown";
    sgtmSub = "Coverage status unknown";
  } else if (partial !== undefined && partialMatches !== undefined && complete + partial > 0) {
    const matches = completeMatches + partialMatches;
    sgtmValue = matches ? `At least ${matches}` : "None seen";
    const coverage = [complete ? `${completeMatches}/${complete} complete` : "No complete logs counted"];
    if (partial) coverage.push(`${partialMatches}/${partial} partial`);
    const excluded = stats.distinctSites - complete - partial;
    if (excluded) coverage.push(`${excluded} excluded`);
    sgtmSub = `Network logs · ${coverage.join(" · ")}. ${analyticsLimit} ${cnameSummary(stats, complete, partial)}.`;
  } else if (measuredNet === 0) {
    // With no partial results available the same network gate applies.
    sgtmValue = medianValue;
    sgtmSub = medianSub;
  } else if (complete === 0) {
    sgtmValue = "Unknown";
    sgtmSub = "Not counted under current rules";
  } else {
    // Existing summaries without the new pair report complete visits only.
    sgtmValue = completeMatches ? `At least ${completeMatches}` : "None seen";
    const cname = stats.measuredCnameSites;
    const sites = siteCountV3(stats.distinctSites);
    let aliases = "CNAME coverage unknown";
    if (cname === 0) aliases = "CNAME coverage incomplete or unknown";
    else if (isCountWithin(cname, complete) && isCountWithin(stats.sitesWithCnameCloaks, cname)) {
      aliases = completeAliasChecks(stats.sitesWithCnameCloaks, cname);
    }
    sgtmSub = `Counted on ${complete} of ${sites} (complete network logs under current rules). ${analyticsLimit} ${aliases}.`;
  }

  return [
    sitesCard,
    { value: medianValue, label: labels.medianLabel, sub: medianSub },
    { value: typingValue, label: labels.typingLabel, sub: typingSub },
    { value: sgtmValue, label: labels.sgtmLabel, sub: sgtmSub }
  ];
}

export function CorpusSummaryCardsV3({
  stats,
  labels,
  ariaLabel,
  asSection = false
}: {
  stats: CorpusOverviewStatsV3;
  labels: CorpusSummaryCardLabelsV3;
  ariaLabel: string;
  asSection?: boolean;
}) {
  const cards = buildCorpusSummaryCardsV3(stats, labels);
  const content = cards.map((card) => (
    <div key={card.label} className={styles.kpiCard}>
      <div className={styles.kpiValue}>{card.value}</div>
      <div className={styles.kpiLabel}>{card.label}</div>
      <div className={styles.kpiSub}>{card.sub}</div>
    </div>
  ));

  if (asSection) {
    return (
      <section className={styles.kpiGrid} aria-label={ariaLabel}>
        {content}
      </section>
    );
  }
  return (
    <div className={styles.kpiGrid} role="group" aria-label={ariaLabel}>
      {content}
    </div>
  );
}

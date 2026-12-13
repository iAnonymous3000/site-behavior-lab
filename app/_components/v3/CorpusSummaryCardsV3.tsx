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
  sgtmLabel: "First-party server-side tagging"
};

export const DEEP_CORPUS_CARD_LABELS_V3: CorpusSummaryCardLabelsV3 = {
  sitesLabel: "Indexed sites",
  snapshotsSuffix: "multi-arm snapshots",
  medianLabel: "Median third-party domains",
  typingLabel: "Sites with typing test transmissions",
  sgtmLabel: "First-party server-side tagging"
};

/** "1 site" or "N sites". */
function siteCountV3(count: number): string {
  return `${count} ${count === 1 ? "site" : "sites"}`;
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
    sub: `${stats.totalReports} ${labels.snapshotsSuffix}`
  };

  if (stats.distinctSites === 0) {
    return [
      sitesCard,
      { value: "0", label: labels.medianLabel, sub: "No archived visits yet" },
      { value: "0", label: labels.typingLabel, sub: "No archived visits yet" },
      { value: "0", label: labels.sgtmLabel, sub: "0 CNAME-cloaked" }
    ];
  }

  // Card 2: Median third-party domains
  const hasNetworkMeta =
    typeof stats.knownNetworkStatusSites === "number" &&
    typeof stats.measuredNetworkSites === "number";
  let medianValue: string;
  let medianSub: string;
  if (!hasNetworkMeta || stats.knownNetworkStatusSites! === 0) {
    medianValue = "Unknown";
    medianSub = "Coverage status unknown";
  } else {
    const knownNet = stats.knownNetworkStatusSites!;
    const measuredNet = stats.measuredNetworkSites!;
    const unknownNet = Math.max(0, stats.distinctSites - knownNet);
    if (measuredNet === 0) {
      if (unknownNet > 0) {
        medianValue = "Unknown";
        medianSub = `0/${knownNet} complete among known-status sites (${siteCountV3(unknownNet)} with unknown capture status)`;
      } else {
        medianValue = "Not measured";
        medianSub = `0/${knownNet} complete visits`;
      }
    } else {
      medianValue = String(stats.medianThirdPartyDomains);
      if (unknownNet > 0) {
        medianSub = `Across ${measuredNet}/${knownNet} known-status sites (${siteCountV3(unknownNet)} with unknown capture status)`;
      } else if (measuredNet < knownNet) {
        medianSub = `Across ${measuredNet}/${knownNet} complete visits`;
      } else {
        medianSub = "Latest complete visit per site";
      }
    }
  }

  // Card 3: Sites with Typing Test Transmissions
  const hasKeystrokeMeta =
    typeof stats.knownKeystrokeStatusSites === "number" &&
    typeof stats.sitesWithKeystrokeProbeExercised === "number" &&
    typeof stats.sitesWithKeystrokePartialCapture === "number";
  let typingValue: string;
  let typingSub: string;
  if (!hasKeystrokeMeta || stats.knownKeystrokeStatusSites! === 0) {
    typingValue = "Unknown";
    typingSub = "Coverage status unknown";
  } else {
    const knownKs = stats.knownKeystrokeStatusSites!;
    const testedKs = stats.sitesWithKeystrokeProbeExercised!;
    const partialKs = stats.sitesWithKeystrokePartialCapture!;
    const unknownKs = Math.max(0, stats.distinctSites - knownKs);
    if (testedKs === 0) {
      if (unknownKs > 0) {
        typingValue = "Unknown";
        typingSub = `Tested on 0/${knownKs} known-status sites (${siteCountV3(unknownKs)} without a current typing test result)`;
      } else {
        typingValue = "Not tested";
        typingSub = `Tested on 0/${knownKs} sites`;
      }
    } else {
      typingValue =
        partialKs > 0 ? `at least ${stats.sitesWithKeystrokeLeaks}` : String(stats.sitesWithKeystrokeLeaks);
      typingSub =
        unknownKs > 0
          ? `Tested on ${testedKs}/${knownKs} known-status sites (${siteCountV3(unknownKs)} without a current typing test result)`
          : `Tested on ${testedKs}/${knownKs} sites`;
    }
  }

  // Card 4: First-party server-side tagging & CNAME Cloaking
  const hasDerivedMeta = hasNetworkMeta && typeof stats.derivedCountsCurrentSites === "number";
  let sgtmValue: string;
  let sgtmSub: string;
  if (!hasDerivedMeta || stats.knownNetworkStatusSites! === 0) {
    sgtmValue = "Unknown";
    sgtmSub = "Coverage status unknown";
  } else {
    const knownNet = stats.knownNetworkStatusSites!;
    const measuredNet = stats.measuredNetworkSites!;
    const derivedCurrent = stats.derivedCountsCurrentSites!;
    const unknownNet = Math.max(0, stats.distinctSites - knownNet);
    if (measuredNet === 0) {
      if (unknownNet > 0) {
        sgtmValue = "Unknown";
        sgtmSub = `0/${knownNet} complete among known-status sites (${siteCountV3(unknownNet)} with unknown capture status)`;
      } else {
        sgtmValue = "Not measured";
        sgtmSub = `0/${knownNet} complete visits`;
      }
    } else if (derivedCurrent === 0) {
      sgtmValue = "Unknown";
      sgtmSub = "Not counted under current rules";
    } else {
      sgtmValue = String(stats.sitesWithServerSideTagging);
      if (typeof stats.measuredCnameSites !== "number") {
        sgtmSub = `CNAME coverage unknown · sGTM counted on ${derivedCurrent} of ${siteCountV3(stats.distinctSites)} (complete visits under current rules)`;
      } else if (stats.measuredCnameSites === 0) {
        sgtmSub = `CNAME coverage incomplete or unknown · sGTM counted on ${derivedCurrent} of ${siteCountV3(stats.distinctSites)} (complete visits under current rules)`;
      } else if (stats.measuredCnameSites !== derivedCurrent) {
        sgtmSub = `${stats.sitesWithCnameCloaks} CNAME-cloaked (${stats.measuredCnameSites} of ${siteCountV3(stats.distinctSites)} complete CNAME) · sGTM counted on ${derivedCurrent} of ${siteCountV3(stats.distinctSites)} (complete visits under current rules)`;
      } else {
        sgtmSub = `${stats.sitesWithCnameCloaks} CNAME-cloaked · counted on ${derivedCurrent} of ${siteCountV3(stats.distinctSites)} (complete visits under current rules)`;
      }
    }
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
    <div className={styles.kpiGrid} aria-label={ariaLabel}>
      {content}
    </div>
  );
}

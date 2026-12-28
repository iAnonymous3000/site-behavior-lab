/** Build-time only. The browser and edge worker get a finite snapshot and
 * have neither a store binding nor a fetch callback in the lookup code. */
import { readFileSync } from "node:fs";
import { loadCorpusOverview } from "../../corpus-overview";
import { buildDirectorySites } from "../../directory-view";
import { parseCorrectionsLedger, reportCorrections } from "../../corrections-ledger-model";
import { parseStrictJson } from "../../strict-json";
import { catalogDestinations, examples } from "./examples";
import { readPublishedStudy, readPublishedManifest } from "../agent-reports";
import { resolveBeaconCoverageV3 } from "../count-format";
import { visitCountsSentence, type findingsV3 } from "../findings";
import { outsideResponse } from "../investigation-questions";
import { cases } from "./questions";
import type { Earlier } from "./library";
import { qualifyRecordedVisitV3 } from "../page-subject";
import { formatProbeReasonV3, visitEvidenceGapsV3, formatDiffFamilyNameV3, type DiffComparabilityV3, type ScanReportV3 } from "../schema";

// A complete request log can still describe an incomplete visit. Keep
// the probe's own status separate from eligibility to report a total.
export function baselineCoverage(report: ScanReportV3) {
  const arm = qualifyRecordedVisitV3(report.leadArm, report.provenance.scannerVersion, report.provenance.engineVersions.entityCatalogDigest);
  const network = arm.probes.network;
  const visitGaps = visitEvidenceGapsV3(arm);
  const labels: Record<string, string> = {
    load: "The page did not finish loading as expected.",
    "no-requests": "The request log was empty.",
    scroll: "The planned scroll could not be verified.",
    cache: "The scanner could not confirm a clean cache.",
    "document-changed": "The page changed during the visit.",
    "document-unverified": "The observations could not be tied to one document."
  };
  const notes = visitGaps.map(gap => labels[gap] ?? "A visit check was incomplete.");
  if (network.status !== "complete") {
    const detail = formatProbeReasonV3(network.reason);
    const summary = network.status === "partial" ? "Network capture was partial" : "Network counts are unavailable";
    notes.push(summary + (detail ? " because " + detail : "") + ".", "Other requests may have been missed.");
  } else if (visitGaps.length) {
    notes.push("The log covers this visit. A complete test could produce different totals.");
  }
  return { networkStatus: network.status, visitGaps, coverageNote: notes.join(" ") };
}

/** A regenerated timestamp or a different Git SHA does not make the same observations new. */
export function requireNewPublication(previous: Array<{ reportId: string }>, current: Array<{ reportId: string }>) {
  const earlierIds = new Set(previous.map(entry => entry.reportId));
  if (current.every(entry => earlierIds.has(entry.reportId))) {
    throw new Error("No new report IDs. Use --refresh for wording changes or specify two distinct publication revisions.");
  }
}

export function publicationComparison(verdict: DiffComparabilityV3, typingDisabledInBoth: boolean) {
  if (verdict.status === "comparable") return { comparable: true, reason: "" };
  const global = verdict.reasons.join(" ").trim();
  if (global) return { comparable: false, reason: global };

  // A partial comparison has per-check gaps even when the visit conditions match.
  const gaps = verdict.insufficientEvidence.map(item => item.family);
  const skipped = typingDisabledInBoth && gaps.includes("keystrokes");
  const checks = gaps.filter(family => !skipped || family !== "keystrokes").map(formatDiffFamilyNameV3);
  const reasons = skipped ? ["Neither visit ran the typing test."] : [];
  if (checks.length) reasons.push(`Evidence was insufficient to compare ${new Intl.ListFormat("en").format(checks)}.`);
  if (!reasons.length) throw new Error("A blocked historical comparison needs an explanation");
  return { comparable: false, reason: reasons.join(" ") };
}

// Project numbers and row addresses, never request contents. Use the same
// qualified findings and study denominators as the published summaries.
function observations(study: NonNullable<ReturnType<typeof readPublishedStudy>>, visits: ReturnType<typeof findingsV3>["visits"]) {
  const { report, entry } = study;
  const first = visits[0];
  const hosts = new Set(report.leadArm.network.filter(outsideResponse).map(row => row.domain));
  return {
    checks: entry.coverage, typing: entry.typing, recordedRequests: entry.network?.recordedRequests ?? null,
    outsideHosts: entry.network && (first.networkComplete || hosts.size) ? hosts.size : null,
    tracked: first.tracked, trackingComplete: first.trackingComplete,
    cookies: first.cookies, cookiesComplete: first.cookiesComplete,
    visits: visits.map(v => {
      const arm = v.visit === 1 ? report.leadArm : report.comparisonArms[v.visit - 2];
      const { comparisonRow, beacons } = study.sourceRows[v.visit - 1];
      const header = arm.network.findIndex(r => r.requestHeaders?.secGpc === "1");
      const local = arm.network.findIndex(r => r.preflightAnsweredLocally);
      const page = "gpcPageReadback" in arm ? [v.path + "/gpcPageReadback"] : [];
      if ("gpcPageReadbackReason" in arm) page.push(v.path + "/gpcPageReadbackReason");
      // A complete network probe can coexist with a missed scroll or a
      // changed page. The document check lives outside the phases array.
      const gapRows = v.eligible ? [] : [
        v.path + "/loadOutcome", v.path + "/httpStatus", v.path + "/probes", v.path + "/phases",
        ...arm.phases.flatMap((phase, i) =>
          (phase.name === "passive-load" || phase.name === "scroll-interaction") &&
          (phase.status !== "completed" || phase.reason) ? [v.path + "/phases/" + i] : []),
        ...("gpcPageReadbackReason" in arm ? [v.path + "/gpcPageReadbackReason"] : [])
      ];
      return {
        path: v.path, comparisonRow, ...(gapRows.length > 0 && { gapRows }),
        localPreflight: local < 0 ? null : v.path + "/network/" + local,
        sameSiteRequests: v.analytics.sameSiteRequests, analyticsComplete: v.analytics.complete,
        examples: v.analytics.groups.filter(g => g.sameSite).slice(0, 5)
          .flatMap(g => [v.path + "/beacons/" + beacons[g.index], ...(g.responseExample ? [g.responseExample] : [])]),
        gpc: {
          requested: v.gpcRequested, page: v.gpcInPage, recordedRequests: arm.network.length,
          headerRows: arm.network.filter(r => r.requestHeaders?.secGpc === "1").length,
          evidence: [v.path + "/conditions/gpcEnabled", v.path + "/network", ...page,
            ...(header < 0 ? [] : [v.path + "/network/" + header + "/requestHeaders/secGpc"])]
        }
      };
    })
  };
}

export async function compilePublications(prior: Record<string, Earlier>, commit: string | null, previous: string) {
  if ((commit !== null && !/^[a-f0-9]{40}$/.test(commit)) || !/^[a-f0-9]{40}$/.test(previous)) {
    throw new Error("Expected full publication revisions");
  }
  const corrections = parseCorrectionsLedger(parseStrictJson(readFileSync("public/corrections.json", "utf8"), 2_000_000));
  const approval = (id: string) => {
    const { suppressIndexing, subjectEvents } = reportCorrections(corrections, id);
    if (suppressIndexing || subjectEvents.some(e => e.state !== "active")) {
      throw new Error("Review correction before publishing " + id);
    }
    return subjectEvents.map(e => e.eventId);
  };
  const reviewEvents = Object.fromEntries(cases.map(c => [c.slug, c.reportId ? approval(c.reportId) : []]));
  const published = readPublishedManifest();
  const items = published.reports.map(entry => {
    const events = approval(entry.reportId);
    const study = readPublishedStudy(entry.reportId);
    if (!study) throw new Error("Missing publication");
    const { visits, comparisons } = JSON.parse(study.findings) as ReturnType<typeof findingsV3>;
    const first = visits[0];
    const { scannerVersion, engineVersions } = study.report.provenance;
    const arm = qualifyRecordedVisitV3(study.report.leadArm, scannerVersion, engineVersions.entityCatalogDigest);
    const reason = resolveBeaconCoverageV3(arm.probes.beacons, arm.beacons).reason;
    const analyticsNote = first.analytics.complete ? "" : first.analytics.unsupported
      ? "The recorded hosts could not support the analytics count."
      : reason === "payload-inspection-incomplete"
        ? "The analytics count is incomplete because some outgoing messages could not be fully inspected."
        : "The visit did not establish a complete analytics count.";
    const earlier = prior[entry.canonicalDomain] ?? null;
    if (earlier) {
      approval(earlier.id);
      if (!earlier.comparable && !earlier.reason.trim()) throw new Error("Explain the historical comparison limit");
      if (earlier.revision !== previous || earlier.current !== entry.reportId || earlier.measured >= entry.scannedAt) throw new Error("Refresh historical comparison");
    }
    return {
      id: entry.reportId, domain: entry.canonicalDomain, measured: entry.scannedAt,
      scanner: study.entry.scannerVersion, sha256: entry.sha256!, revision: commit, events,
      analyticsNote, destinations: catalogDestinations(arm, engineVersions.entityCatalogDigest),
      observations: observations(study, visits),
      summary: visitCountsSentence(first), networkTotalsComplete: first.networkComplete, ...baselineCoverage(study.report),
      questions: first.questions.map(q => ({ ...q, examples: examples(study.report, q) })), earlier,
      comparisons: comparisons.map(item => {
        const v = visits[item.visit - 1];
        const condition = v.gpcRequested ? "GPC" : v.shields === "standard" ? "Simulated blocking" : "Other";
        const signal = v.questions.find(q => q.topic === "signals")?.answer;
        return { condition, supported: item.comparable && item.answer !== null,
          answer: item.answer ?? item.analyticsGap ?? "Analytics comparison withheld.",
          evidence: item.evidence.map(row => {
            const group = /^(.*)\/beacons\/(\d+)$/.exec(row);
            if (!group) return row;
            const index = study.sourceRows[visits.findIndex(x => x.path === group[1])].beacons[Number(group[2])];
            if (index === undefined) throw new Error("Missing original beacon");
            return group[1] + "/beacons/" + index;
          }), signal: signal ? "In the " + condition + " visit · " + signal : null };
      })
    };
  });
  const { entries } = await loadCorpusOverview();
  const history = buildDirectorySites(entries.filter(row => !reportCorrections(corrections, row.id).suppressIndexing))
    .map(site => ({ domain: site.domain, path: site.profilePath, count: site.reportCount, date: site.latest.scannedAt }))
    .sort((a, b) => a.domain === b.domain ? 0 : a.domain < b.domain ? -1 : 1);
  return { revision: commit, previous, reviewEvents, manifest: published.summary.manifestSha256, items, history };
}

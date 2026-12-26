import { analyticsEvidenceV3, partialAnalyticsV3 } from "./analytics-evidence";
import { qualifyRecordedVisitV3 } from "./page-subject";
import { armCountDisplayV3, formatDeltaV3 } from "./count-format";
import { resolveArmComparisonsV3 } from "./scanner/summary";
import { describeConsentEvidenceV3 } from "./report-evidence";
import { hasUnconfirmedDeliveryV3 } from "./summary-evidence";
import { timingDescription } from "./visit-timing";
import {
  formatGpcPageReadbackReasonV3,
  formatLoadOutcomeV3,
  formatProbeReasonV3,
  type ScanArmV3,
  type ScanReportV3
} from "./schema";

export function describeGpcEvidenceV3(arm: ScanArmV3): string {
  const observed = arm.network.filter((row) => row.requestHeaders?.secGpc === "1").length;
  const header = arm.network.length
    ? `Sec-GPC was set to 1 on ${observed} of ${arm.network.length} recorded request rows.`
    : "No request rows were available to check Sec-GPC.";
  const page = arm.gpcPageReadback === true ? "The page reported GPC on."
    : arm.gpcPageReadback === false ? "The page signal was off or absent."
    : formatGpcPageReadbackReasonV3(arm.gpcPageReadback === null ? arm.gpcPageReadbackReason : undefined);
  return `${header} ${page} Worker scripts were not checked for this signal.`;
}

/** Only a routed subresource could have been blocked by this simulation. */
export function matchedWithoutBlockV3(row: ScanArmV3["network"][number], mode: ScanArmV3["conditions"]["shieldsMode"]) {
  return mode !== "off" && row.resourceType !== "document" && !row.fromServiceWorker &&
    row.shields.matched === true && row.shields.blocked === false &&
    (mode === "standard" ? row.shields.shouldBlockStandard : row.shields.shouldBlockAggressive) === true;
}

// Playwright can continue a redirect without routing its destination through
// the simulator. The recorded match alone proves neither dispatch nor cause.
function shieldsRedirectNote(arm: ScanArmV3): string {
  const mode = arm.conditions.shieldsMode;
  if (mode === "off" || armCountDisplayV3(arm, "adblockLists").label) return "";
  const found = arm.network.some(row => row.redirectChain?.length > 0 && matchedWithoutBlockV3(row, mode));
  return found ? " · A redirected request matched a blocking rule for this Shields mode, but the scanner recorded no block for it" : "";
}

// Describe recorded settings without relying on a stored label or implying
// that a site honored a signal, a consent request or a button click.
function describeVisit(arm: ScanArmV3, reference?: ScanArmV3) {
  const { device, gpcEnabled, shieldsMode, consentMode } = arm.conditions;
  const consent = consentMode === "observe"
    ? "consent observation only"
    : `${consentMode === "accept-all" ? "Accept All" : "Reject All"} requested`;
  const settings = `${device}, configured with GPC ${gpcEnabled ? "on" : "off"}, Shields ${shieldsMode}, ${consent}`;
  const network = arm.probes.network;
  const hasCapture = network.status === "complete" || network.status === "partial";
  const measured = arm.loadOutcome === "ok" && hasCapture;
  // A timed out visit may have recorded lower bounds, but is never a measured comparison.
  const showCounts = measured || (arm.loadOutcome === "timeout" && hasCapture);
  const partial = measured && (network.status === "partial" || Boolean(network.reason) || Boolean(network.omittedCount));
  const status = arm.loadOutcome !== "ok" ? formatLoadOutcomeV3(arm.loadOutcome)
    : !measured ? "network capture unavailable"
    : partial ? "partial network capture" : "complete network capture";
  const reason = formatProbeReasonV3(network.reason);
  const configuration = `${settings} · ${status}${reason && reason !== status ? ` (${reason})` : ""}`;
  const scope = timingDescription(arm, reference);
  const redirects = showCounts ? shieldsRedirectNote(arm) : "";
  return { measured, showCounts, partial, configuration, scope, redirects, gpcEvidence: describeGpcEvidenceV3(arm),
    deliveryUnconfirmed: showCounts && arm.network.some(hasUnconfirmedDeliveryV3),
    description: (configuration + scope + redirects).replace(/\.$/, "") };
}

function cookieGap(baseline: ScanArmV3, visit: ScanArmV3): string {
  for (const arm of [baseline, visit]) {
    const probe = arm.probes.cookies;
    if (probe.status === "complete" && !probe.reason && !probe.omittedCount) continue;
    const reason = formatProbeReasonV3(probe.reason) ?? "the cookie check was incomplete";
    return `Cookie difference withheld because ${reason} on the ${arm === baseline ? "baseline" : "comparison"} visit.`;
  }
  return "Cookie difference withheld because the report lacks a verified difference for these visits.";
}

/** Pass the public view so historical withholding rules apply to every format. */
export function describeVisitComparisonsV3(report: ScanReportV3) {
  const baseline = describeVisit(report.leadArm);
  const analytics = (arm: ScanArmV3) => analyticsEvidenceV3(qualifyRecordedVisitV3(arm,
    report.provenance.scannerVersion, report.provenance.engineVersions.entityCatalogDigest), report.canonicalDomain, "");
  let first: ReturnType<typeof analytics> | undefined;
  const rows = resolveArmComparisonsV3(report).map(({ arm, delta, reason }, index) => {
    const visit = describeVisit(arm, report.leadArm);
    const partial = delta?.beaconsDelta === null ?
      partialAnalyticsV3(first ??= analytics(report.leadArm), analytics(arm), index + 2).note : "";
    const note = !delta ? `Not compared (${reason})` : [
      delta.beaconsDelta === null ? ("Analytics comparison withheld. " + partial).trimEnd() : "",
      delta.cookiesDelta === null ? cookieGap(report.leadArm, arm) : "",
      delta.entitiesWithheld ? "Service changes withheld because an alias check was incomplete." : ""
    ].filter(Boolean).join(" ");
    const heading = `Visit ${index + 2}${delta ? ` (${delta.axis})` : ""}`;
    return { arm, delta, visit, note, heading };
  });
  const visits = [baseline, ...rows.map((row) => row.visit)];
  const measured = visits.filter((visit) => visit.measured).length;
  const partial = visits.filter((visit) => visit.partial).length;
  const available = rows.filter((row) => row.delta).length;
  // An available network delta says nothing about the completeness of
  // analytics data. A reader may see this line without the individual visits.
  const withheld = rows.filter(row => row.delta?.beaconsDelta === null).length;
  const summary = rows.length
    ? `${measured} of ${visits.length} visits measured${partial ? `, including ${partial} with partial network capture` : ""}. ` +
      (withheld
        ? `Network comparisons available · ${available} of ${rows.length}. ` +
          (available === 1 ? "Analytics totals withheld for this pair." : `Analytics totals withheld in ${withheld} of ${available} available pairs.`)
        : `${available} of ${rows.length} ${rows.length === 1 ? "comparison" : "comparisons"} available.`)
    : measured ? "One visit measured." : "One visit recorded without a measurement.";
  const limits = "A single visit per condition cannot establish cause and effect. Page content and timing can vary between visits. " +
    "This comparison did not measure normal variation. Even a large difference cannot show whether the site honored a signal." +
    ([report.leadArm, ...report.comparisonArms].some((a) => a.conditions.consentMode !== "observe")
      ? " Totals include activity before a consent choice." : "");
  return { baseline, rows, summary, limits, available };
}

/** Same comparison section for the browser's local print view and the server PDF. */
export function renderVisitComparisonsHtmlV3(
  comparison: ReturnType<typeof describeVisitComparisonsV3>,
  escape: (value: string) => string
): string {
  if (!comparison.rows.length) return "";
  const delivery = (visit: typeof comparison.baseline) =>
    visit.deliveryUnconfirmed ? " Delivery unconfirmed for some requests." : "";
  const visits = comparison.rows.map(({ heading, visit, note, arm }) =>
    `<li><strong>${escape(heading)}</strong> · ${escape(visit.description)}. ${escape(visit.gpcEvidence)}${delivery(visit)}` +
    (arm.consent.mode !== "observe" ? ` ${escape(describeConsentEvidenceV3(arm.consent))}` : "") +
    `${note ? `<br />${escape(note)}` : ""}</li>`
  ).join("");
  const rows = comparison.rows.map(({ delta: c }) => c
    ? `<tr><td>${escape(c.axis)}</td><td class="num">${formatDeltaV3(c.requestsDelta)}</td><td class="num">${formatDeltaV3(c.thirdPartyDomainsDelta)}</td><td class="num">${formatDeltaV3(c.cookiesDelta)}</td><td class="num">${c.shieldsBlockedCount}</td></tr>`
    : ""
  ).join("");
  return `<section class="comparisons">
    <h2>Visit comparisons</h2>
    <p><strong>${escape(comparison.summary)}</strong> ${escape(comparison.limits)}</p>
    <ul><li><strong>Baseline</strong> · ${escape(comparison.baseline.description)}. ${escape(comparison.baseline.gpcEvidence)}${delivery(comparison.baseline)}</li>${visits}</ul>
    ${rows ? `<table><caption>Differences from baseline and requests blocked by Shields during each comparison visit</caption>
    <thead><tr><th>Setting</th><th class="num">Requests Δ</th><th class="num">Third-party domains Δ</th><th class="num">Cookies Δ</th><th class="num">Shields blocked</th></tr></thead>
    <tbody>${rows}</tbody></table>` : ""}
  </section>`;
}

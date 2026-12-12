import { formatDeltaV3, resolveArmComparisonsV3 } from "./scanner/summary";
import { formatLoadOutcomeV3, formatProbeReasonV3, type ScanArmV3, type ScanReportV3 } from "./schema";

// Describe recorded settings without relying on a stored label or implying
// that a site honored a signal, a consent request or a button click.
function describeVisit(arm: ScanArmV3) {
  const { device, gpcEnabled, shieldsMode, consentMode } = arm.conditions;
  const consent = consentMode === "observe"
    ? "consent observation only"
    : `${consentMode === "accept-all" ? "Accept All" : "Reject All"} requested`;
  const settings = `${device}, GPC ${gpcEnabled ? "on" : "off"}, Shields ${shieldsMode}, ${consent}`;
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
  return { measured, showCounts, partial, description: `${settings} · ${status}${reason && reason !== status ? ` (${reason})` : ""}` };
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
  const rows = resolveArmComparisonsV3(report).map(({ arm, delta, reason }, index) => {
    const visit = describeVisit(arm);
    const note = !delta ? `Not compared (${reason})` : delta.cookiesDelta === null ? cookieGap(report.leadArm, arm) : "";
    const heading = `Visit ${index + 2}${delta ? ` (${delta.axis})` : ""}`;
    return { arm, delta, visit, note, heading };
  });
  const visits = [baseline, ...rows.map((row) => row.visit)];
  const measured = visits.filter((visit) => visit.measured).length;
  const partial = visits.filter((visit) => visit.partial).length;
  const available = rows.filter((row) => row.delta).length;
  const summary = rows.length
    ? `${measured} of ${visits.length} visits measured${partial ? `, including ${partial} with partial network capture` : ""}. ` +
      `${available} of ${rows.length} ${rows.length === 1 ? "comparison" : "comparisons"} available.`
    : measured ? "One visit measured." : "One visit recorded without a measurement.";
  const limits = "A single visit per condition cannot establish cause and effect. Page content and timing can vary between visits.";
  return { baseline, rows, summary, limits, available };
}

/** Same comparison section for the browser's local print view and the server PDF. */
export function renderVisitComparisonsHtmlV3(
  comparison: ReturnType<typeof describeVisitComparisonsV3>,
  escape: (value: string) => string
): string {
  if (!comparison.rows.length) return "";
  const visits = comparison.rows.map(({ heading, visit, note }) =>
    `<li><strong>${escape(heading)}</strong> · ${escape(visit.description)}${note ? `<br />${escape(note)}` : ""}</li>`
  ).join("");
  const rows = comparison.rows.map(({ delta: c }) => c
    ? `<tr><td>${escape(c.axis)}</td><td class="num">${formatDeltaV3(c.requestsDelta)}</td><td class="num">${formatDeltaV3(c.thirdPartyDomainsDelta)}</td><td class="num">${formatDeltaV3(c.cookiesDelta)}</td><td class="num">${c.shieldsBlockedCount}</td></tr>`
    : ""
  ).join("");
  return `<section class="comparisons">
    <h2>Visit comparisons</h2>
    <p><strong>${escape(comparison.summary)}</strong> ${escape(comparison.limits)}</p>
    <ul><li><strong>Baseline</strong> · ${escape(comparison.baseline.description)}</li>${visits}</ul>
    ${rows ? `<table><caption>Differences from baseline and requests blocked by Shields during each comparison visit</caption>
    <thead><tr><th>Setting</th><th class="num">Requests Δ</th><th class="num">Third-party domains Δ</th><th class="num">Cookies Δ</th><th class="num">Shields blocked</th></tr></thead>
    <tbody>${rows}</tbody></table>` : ""}
  </section>`;
}

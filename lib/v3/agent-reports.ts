/**
 * Read-only publication surface. Only a validated entry in the current seed
 * manifest can select a file. Never resolve a user-supplied ID in live storage.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { SERVER_STORED_REPORT_JSON_MAX_BYTES } from "../report-resource-limits";
import { siteUrl } from "../site-url";
import { readStatusManifestV3 } from "../status-snapshot";
import { verifyReportV3Json } from "./cli/formatters";
import { describeVisitComparisonsV3 } from "./comparison-presentation";
import { armCountDisplayV3, countProbeStatusV3, formatDeltaV3 } from "./count-format";
import { typingEvidenceV3, typingScopeV3 } from "./typing-evidence";
import { checkBaseline, families, gaps, parse, sha256 } from "./measurement-coverage";
import { findingsMarkdown, findingsV3 } from "./findings";
import { readerNoticesV3 } from "./reader-notices";
import { toPublicScanReportV3 } from "./public-report";
import { beaconEvidenceIssueV3, formatProbeNameV3, formatProbeReasonV3, type ScanReportV3 } from "./schema";

const publication = path.join(process.cwd(), "public", "v3");
const readPublishedFile = (file: string): Buffer => readFileSync(path.join(publication, file));

export function readPublishedManifest(read = readPublishedFile) {
  return readStatusManifestV3(read("manifest.json"));
}

type PublishedEntry = ReturnType<typeof readPublishedManifest>["reports"][number];
type Family = typeof families[number];

function coverageFor(report: ScanReportV3, family: Family) {
  const missing = gaps(report, family);
  return { status: countProbeStatusV3(report.leadArm.probes[family]) ?? "unavailable", eligible: !missing.length, gaps: missing };
}

// Preserve a witnessed transmission even if the rest of the check was
// inconclusive. Only a completed, exercised test can support a measured zero.
export function agentTypingObservation(report: ScanReportV3) {
  const { fieldsTyped } = report.leadArm.keystrokes;
  const { observed } = typingEvidenceV3(report.leadArm);
  const { eligible } = coverageFor(report, "keystrokes");
  return { fieldsTyped, observedTransmissions: observed === 0 && !eligible ? null : observed };
}

function typingText(report: ScanReportV3) {
  const { fieldsTyped, observedTransmissions: count } = agentTypingObservation(report);
  const probe = report.leadArm.probes.keystrokes;
  if (count === null) {
    const detail = formatProbeReasonV3(probe.reason);
    const state = probe.status === "skipped" ? "The scanner skipped the typing check" : "Typing evidence was incomplete";
    return state + (detail ? " (" + detail + ")" : "") + ". This visit cannot rule out a transmission.";
  }
  if (count === 0) return "The scanner observed no qualifying transmission during the typing test on this visit.";
  const qualifier = coverageFor(report, "keystrokes").eligible ? "" : "at least ";
  return `The scanner recorded ${qualifier}${count} typing ${count === 1 ? "transmission" : "transmissions"}.` +
    (fieldsTyped === 0 ? " No field retained the test value." : "");
}

const gapLabels: Record<string, string> = {
  load: "page load incomplete", "no-requests": "empty request log", cache: "cache state uncertain",
  scroll: "scroll incomplete", input: "input unconfirmed", "consent-phase": "consent phase incomplete",
  "policy-text": "policy text incomplete", "document-changed": "page changed", "document-unverified": "page unverified"
};

function renderMarkdown(report: ScanReportV3, source: PublishedEntry, sourceUrl: string, interpretation: ReturnType<typeof findingsV3>) {
  const arm = report.leadArm;
  const comparison = describeVisitComparisonsV3(report);
  const network = armCountDisplayV3(arm, "network");
  const summary = arm.summary;
  // Keep page-authored strings (policy text, titles, scripts, request URLs)
  // out of instructions and links. All prose below comes from our own labels.
  const lines = [
    `# ${source.canonicalDomain} · baseline visit`, "",
    `${source.scannedAt} · ${report.provenance.scannerVersion} · ${arm.conditions.device}`,
    "GPC and Shields were off. Consent mode was set to observation only.", "",
    `[Source JSON](${sourceUrl}) · [Manifest](${siteUrl("/v3/manifest.json")}) · [Measurement rules](${siteUrl("/agents/methodology.json")})`,
    "", "## What this visit recorded", "", interpretation.visits[0].lead.title,
    "See `" + interpretation.visits[0].lead.path + "`.", "",
    ...readerNoticesV3(report),
    ...(arm.loadOutcome === "page-unverified" ? ["The response did not establish that the working page was reached."] : []),
    network.label ? "Network counts are unavailable." :
      `HTTP request total · ${network.format(summary.totalRequests)}. Third-party domains · ${network.format(summary.thirdPartyDomains)}.`,
    ...(comparison.baseline.deliveryUnconfirmed ? ["Delivery to some destinations is unconfirmed."] : []),
    "", [typingText(report), typingScopeV3(report.leadArm)].filter(Boolean).join(" "),
    "", ...findingsMarkdown(report, { includeNotices: false, includeBaselineLead: false, interpretation }), "## Evidence coverage", "",
    "Eligibility uses the validation chart’s prerequisites for each check. A complete probe alone may be insufficient.", "",
    "| Check | Probe status | Eligible for validation |", "| --- | --- | --- |"
  ];
  for (const family of families) {
    const { status, gaps: missing } = coverageFor(report, family);
    const reasons = missing.map(gap => gapLabels[gap] ??
      (gap === family ? "probe " + status : formatProbeNameV3(gap) + " incomplete"));
    lines.push(`| ${formatProbeNameV3(family)} | ${status} | ${reasons.length ? "No — " + reasons.join(", ") : "Yes"} |`);
  }
  lines.push("", "## Comparisons", "", comparison.summary, "");
  for (const { heading, visit, delta, note } of comparison.rows) {
    const changes = delta
      ? `Change from baseline · requests ${formatDeltaV3(delta.requestsDelta)}, third-party domains ${formatDeltaV3(delta.thirdPartyDomainsDelta)}. `
      : "";
    lines.push(`- ${heading} · ${changes}${note}`.trimEnd());
    if (visit.deliveryUnconfirmed) lines.push("  - Delivery unconfirmed for some requests.");
  }
  lines.push("", comparison.limits, "Recorded requests alone cannot establish intent or policy compliance.",
    "", "## Cite this measurement", "",
    `Report ID \`${source.reportId}\``, "",
    "Use JSON pointers such as \`/leadArm/network\`, \`/leadArm/probes\`, \`/leadArm/keystrokes\`, " +
      "\`/leadArm/phases\` and \`/comparisons\`. Cite the visit and the relevant array position or request ID.", "",
    `Source file SHA-256 \`${source.sha256}\``, "",
    `Canonical report digest \`${source.reportDigest}\``, "");
  return lines.join("\n");
}

function publish(source: PublishedEntry, read: typeof readPublishedFile) {
  const bytes = read(source.file);
  const raw = parse(bytes, SERVER_STORED_REPORT_JSON_MAX_BYTES) as ScanReportV3;
  const verified = verifyReportV3Json(bytes.toString("utf8"), { manifestJson: JSON.stringify({ schemaVersion: 1, reports: [source] }) });
  if (!verified.ok || !verified.manifestMatched || raw.canonicalDomain !== source.canonicalDomain ||
      raw.reportId !== source.reportId || !/^sbl-v3\.\d+\.\d+$/.test(raw.provenance.scannerVersion)) {
    throw new Error("Invalid published report " + source.reportId + " " + verified.issues.join(" "));
  }
  checkBaseline(raw);
  const report = toPublicScanReportV3(raw, "display");
  const { reportId, canonicalDomain, scannedAt } = source;
  const sourceUrl = siteUrl("/v3/" + source.file);
  const interpretation = findingsV3(report);
  const markdown = renderMarkdown(report, source, sourceUrl, interpretation);
  const findings = JSON.stringify({ sourceUrl, sourceSha256: source.sha256, ...interpretation }) + "\n";
  const arm = report.leadArm;
  const network = armCountDisplayV3(arm, "network");
  const entry = {
    reportId, canonicalDomain, scannedAt, scannerVersion: report.provenance.scannerVersion,
    sourceUrl, sourceSha256: source.sha256, reportDigest: source.reportDigest,
    markdownUrl: siteUrl(`/v3/summaries/${reportId}/report.md`), markdownSha256: sha256(Buffer.from(markdown)),
    findingsUrl: siteUrl(`/v3/summaries/${reportId}/findings.json`), findingsSha256: sha256(Buffer.from(findings)),
    coverage: Object.fromEntries(families.map(key => [key, coverageFor(report, key)])),
    typing: agentTypingObservation(report),
    network: network.label ? null : {
      recordedRequests: arm.summary.totalRequests, thirdPartyDomains: arm.summary.thirdPartyDomains, partial: network.partial
    },
    comparisonAxes: report.comparisons.map(delta => delta.axis),
    evidence: {
      network: "/leadArm/network", probes: "/leadArm/probes", phases: "/leadArm/phases",
      typing: "/leadArm/keystrokes", comparisons: "/comparisons"
    }
  };
  // The display reader can drop an unsupported delta or an invalid beacon.
  // Keep the original positions for citations without exporting raw rows.
  const sourceRows = [raw.leadArm, ...raw.comparisonArms].map((arm, i) => {
    const matches = raw.comparisons.flatMap((c, j) =>
      c.baselineArmId === raw.leadArm.armId && c.variantArmId === arm.armId ? [j] : []);
    const beacons = arm.beacons.flatMap((b, j) => beaconEvidenceIssueV3(b) ? [] : [j]);
    const projected = i === 0 ? report.leadArm : report.comparisonArms[i - 1];
    if (arm.armId !== projected.armId || beacons.length !== projected.beacons.length) throw new Error("Check published row positions");
    return { comparisonRow: matches.length === 1 ? "/comparisons/" + matches[0] : null, beacons };
  });
  return { entry, markdown, findings, report, sourceRows };
}

// Build-time consumers can select a few cited rows from the very same
// verified public display projection, without reopening a mutable file.
export function readPublishedStudy(reportId: string, read = readPublishedFile) {
  const row = readPublishedManifest(read).reports.find(report => report.reportId === reportId);
  return row ? publish(row, read) : null;
}

export function readAgentReport(reportId: string, read = readPublishedFile) {
  const study = readPublishedStudy(reportId, read);
  if (!study) return null;
  const { entry, markdown, findings } = study;
  return { entry, markdown, findings };
}

export function buildAgentIndex(read = readPublishedFile) {
  const { reports, summary } = readPublishedManifest(read);
  return {
    schemaVersion: 1, scope: "published-v3-baselines",
    manifestUrl: siteUrl("/v3/manifest.json"), manifestSha256: summary.manifestSha256,
    methodologyUrl: siteUrl("/agents/methodology.json"),
    reports: reports.map(row => publish(row, read).entry)
  };
}

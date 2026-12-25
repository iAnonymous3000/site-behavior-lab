/**
 * Markdown formatters, CI policy-gate evaluator (`--fail-on`), and offline
 * cryptographic/redaction verifier for the Site Behavior Lab v3 `sbl` CLI.
 */

import { serviceLabelV3 } from "../policy-names";
import { parseStrictJson } from "../../strict-json";
import { typingEvidenceV3, typingScopeV3 } from "../typing-evidence";
import { sha256Hex } from "../../sha256";
import { trackingCountDisplayV3, armCountDisplayV3, probeCoverageNotesV3, formatDeltaV3, formatEntityCountsV3, resolveBeaconCoverageV3 } from "../count-format";
import { findingsMarkdown } from "../findings";
import { describeVisitComparisonsV3 } from "../comparison-presentation";
import { buildDeveloperRuleBreakdownV3, buildInitiatorCausalityTreeV3 } from "../dev-mode";
import { qualifyRecordedVisitV3 } from "../page-subject";
import { SCRIPT_NAME_LIMIT_V3 } from "../report-evidence";
import { readerNoticesV3 } from "../reader-notices";
import { reportSiteDomainV3, toPublicScanReportV3 } from "../public-report";
import {
  assertNoUnredactedSecretsV3,
  canonicalJsonV3,
  redactScanReportV3
} from "../redaction";
import { describeConsentEvidenceV3, rejectControlLabelV3, describeUnknownStorageSizesV3, policyEvidenceLines, policyReading } from "../report-evidence";
import { ENTITY_LIST_LIMITS_V3, getRegressionGateInsufficientEvidenceV3, type TemporalReportDiffV3 } from "../runtime/watch-diff";
import {
  formatArmProbeCountV3,
  isCompleteProbeV3
} from "../scanner/summary";
import { UNCONFIRMED_DELIVERY_NOTE_V3, hasEmptyCompleteTypingV3, networkSummaryMatchesV3, reportIssuesAfterSchemaV3 } from "../summary-evidence";
import { filterTrackingCnameCloaksV3 } from "../cname-hosts";
import {
  beaconEvidenceIssueV3,
  countElevatedFingerprintKindsV3,
  formatDiffFamilyNameV3,
  formatLoadOutcomeV3,
  formatProbeNameV3,
  formatProbeReasonV3,
  getContactIdentifierCategoriesV3,
  hasIncompleteScrollV3,
  hasInconsistentLoadV3,
  hasTransmissionWithoutReadbackV3,
  hasUnverifiedDocumentV3,
  proxyInterruptionV3,
  isPreV31ScannerVersionV3,
  isServerSideTaggingBeaconV3,
  isTypingTestWithheldV3,
  isWithheldOlderScannerProbeV3,
  validateScanReportV3,
  type ScanArmV3,
  type ScanReportV3
} from "../schema";

export type PolicyGateViolationV3 = {
  rule: string;
  message: string;
  kind: "policy-violation" | "insufficient-evidence" | "invalid-rule";
  armId?: string | null;
};

export type PolicyGateScopeV3 = "lead" | "all";
export type PolicyGateDecisionV3 = {
  /** A baseline rule applies to the lead pair once and has no single visit ID. */
  armId: string | null;
  rule: string;
  message: string;
  kind: PolicyGateViolationV3["kind"] | "pass";
};

export type PolicyGateEvaluationV3 = {
  scope: PolicyGateScopeV3;
  decisions: PolicyGateDecisionV3[];
  notes?: string[];
};

export function isRetiredFailOnRuleV3(rawRule: string): boolean {
  const rule = rawRule.trim().toLowerCase();
  return rule.startsWith("dark-patterns");
}

const KNOWN_SIMPLE_FAIL_ON_RULES_V3 = new Set([
  "keystrokes",
  "keystrokes-if-present",
  "cname",
  "sgtm",
  "fingerprinting",
  "beacon-pii",
  "new-entities",
  "regressions"
]);

/**
 * Validate `--fail-on` policy rules before starting a scan so retired,
 * malformed, or unknown rules fail immediately as configuration errors (exit 1)
 * instead of after a full browser visit or as policy violations (exit 2).
 */
export function validateFailOnRulesV3(rules: readonly string[]): PolicyGateViolationV3[] {
  const invalid: PolicyGateViolationV3[] = [];
  for (const rawRule of rules) {
    const rule = rawRule.trim().toLowerCase();
    if (!rule) continue;
    if (isRetiredFailOnRuleV3(rule)) {
      invalid.push({
        rule,
        kind: "invalid-rule",
        message: `Invalid --fail-on rule "${rawRule}": this rule was retired because consent scores were removed.`
      });
    } else if (rule.startsWith("third-parties>")) {
      const rawLimit = rule.slice(rule.indexOf(">") + 1).trim();
      if (!/^\d+$/.test(rawLimit)) {
        invalid.push({
          rule,
          kind: "invalid-rule",
          message: `Invalid numeric limit in --fail-on rule: "${rawRule}".`
        });
      }
    } else if (!KNOWN_SIMPLE_FAIL_ON_RULES_V3.has(rule)) {
      invalid.push({
        rule,
        kind: "invalid-rule",
        message: `Unknown --fail-on policy rule: "${rawRule}".`
      });
    }
  }
  return invalid;
}

export type VerifyReportOptionsV3 = {
  /** Expected canonical JSON SHA-256 or raw UTF-8 file SHA-256 (64 lowercase hex chars). */
  expectedSha256?: string | null;
  /** Optional raw JSON contents of a v3 corpus manifest (`public/v3/manifest.json`) to verify against. */
  manifestJson?: string | null;
};

export type VerifyReportResultV3 = {
  historicalSchema?: 1 | 2;
  ok: boolean;
  reportId: string | null;
  canonicalDomain: string | null;
  /** Canonical JSON SHA-256 digest (`reportV3Digest`). */
  digest: string | null;
  /** Raw UTF-8 serialized JSON SHA-256 digest (matches `manifest.json` entry `sha256`). */
  rawDigest: string | null;
  redactionIdempotent: boolean;
  expectedSha256: string | null;
  digestMatched: boolean | null;
  matchedDigestKind: "canonical" | "raw" | "both" | "none" | null;
  manifestMatched: boolean | null;
  verificationScope: string;
  issues: string[];
};

/** Check one visit's direct evidence before deciding whether an absence is meaningful. */
function evaluateVisitGateV3(report: ScanReportV3, arm: ScanArmV3, rule: string, scenario?: string): PolicyGateDecisionV3 {
  const decision = (kind: PolicyGateDecisionV3["kind"], message: string): PolicyGateDecisionV3 =>
    ({ armId: arm.armId, rule, kind, message });
  const violation = (message: string) => {
    const limitedLoad = arm.loadOutcome !== "ok" && arm.loadOutcome !== "timeout";
    return decision("policy-violation", limitedLoad ? `${message} Visit outcome: ${formatLoadOutcomeV3(arm.loadOutcome)}.` : message);
  };
  const gap = (message: string) => decision("insufficient-evidence", message);

  if (hasInconsistentLoadV3(arm)) {
    return gap(`Insufficient evidence to evaluate ${rule} because the HTTP status conflicts with the visit outcome.`);
  }

  function checkCoverage(...probes: (keyof ScanArmV3["probes"])[]): PolicyGateDecisionV3 {
    if (arm.loadOutcome !== "ok") {
      return gap(`Insufficient evidence to evaluate ${rule}: ${formatLoadOutcomeV3(arm.loadOutcome)}.`);
    }
    if (hasUnverifiedDocumentV3(arm)) {
      return gap(`Insufficient evidence to evaluate ${rule} because the observations could not be tied to one document.`);
    }
    const interrupted = proxyInterruptionV3(arm);
    if (interrupted) {
      return gap(`Insufficient evidence to evaluate ${rule} because the proxy interrupted this visit (${formatProbeReasonV3(interrupted)}).`);
    }
    if (hasIncompleteScrollV3(arm)) {
      return gap(`Insufficient evidence to evaluate ${rule} because the scroll check did not finish.`);
    }
    for (const name of probes) {
      const probe = name === "beacons" ? resolveBeaconCoverageV3(arm.probes.beacons, arm.beacons) : arm.probes[name];
      if (isCompleteProbeV3(probe)) continue;
      // A recognized endpoint is still inspectable when only its fields
      // could not be decoded. Capture gaps still block both beacon gates.
      if (rule === "sgtm" && name === "beacons" && probe?.status === "partial" &&
          probe.reason === "beacon-decoding-incomplete" && !probe.omittedCount) continue;
      const omitted = probe?.omittedCount;
      const reason = probe?.reason ? formatProbeReasonV3(probe.reason)
        : omitted ? `${omitted} record${omitted === 1 ? "" : "s"} omitted` : null;
      const status = probe?.status === "complete" ? "incomplete" : probe?.status ?? "unavailable";
      return gap(`Insufficient evidence to evaluate ${rule}. ${formatProbeNameV3(name)}: ${status}${reason ? ` (${reason})` : ""}.`);
    }
    return decision("pass", "Check passed.");
  }

  switch (rule) {
    case "keystrokes-if-present":
    case "keystrokes": {
      const count = arm.summary.keystrokeLeaksCount;
      if (count !== arm.keystrokes.leaks.length) return gap("The typing test count disagrees with the recorded findings.");
      if (hasEmptyCompleteTypingV3(arm)) {
        return gap("The typing test is marked complete without a valid count of tested fields.");
      }
      if (count > 0) return violation(`The typing test recorded transmitted input (${count} transmission${count === 1 ? "" : "s"}).`);
      const evidence = typingEvidenceV3(arm);
      if (scenario && evidence.discovery?.scenarioSha256 !== sha256Hex(scenario)) {
        return gap("The requested typing scenario is missing or differs from the recorded test.");
      }
      if (evidence.visitGaps.length) {
        const coverage = checkCoverage("network", "websockets");
        if (coverage.kind !== "pass") return coverage;
        return gap("The typing test requires a completed HTTP 200 load, a nonempty request log and a visit without a cache setup failure.");
      }
      const probe = arm.probes.keystrokes;
      if (rule === "keystrokes-if-present" && !scenario && !evidence.discovery?.scenarioSha256 &&
          !evidence.discovery?.limits.length && arm.conditions.activeInputProbe && arm.keystrokes.fieldsTyped === 0 &&
          probe.status === "skipped" && !probe.omittedCount &&
          (probe.reason === "no-eligible-input-fields" || probe.reason === "input-search-excluded")) {
        const coverage = checkCoverage("network", "websockets");
        return coverage.kind === "pass"
          ? decision("pass", "No eligible field was exercised. This policy explicitly permits that skip.")
          : coverage;
      }
      const coverage = checkCoverage("keystrokes", "network", "websockets");
      if (coverage.kind !== "pass") return coverage;
      if (!evidence.covered) return gap("The typing test did not finish on an eligible field with adequate coverage.");
      return decision("pass", "No qualifying transmission observed in the exercised fields.");
    }
    case "cname": {
      const count = filterTrackingCnameCloaksV3(
        arm.cnameCloaks,
        reportSiteDomainV3(report, arm)
      ).length;
      return count > 0
        ? violation(`CNAME uncloaking linked first-party subdomains to third-party tracking hosts (${count} host${count === 1 ? "" : "s"}).`)
        : checkCoverage("cname", "network");
    }
    case "sgtm":
    case "beacon-pii": {
      const supported = arm.beacons.filter(b => !beaconEvidenceIssueV3(b));
      if (rule === "sgtm") {
        const count = supported.filter(isServerSideTaggingBeaconV3).length;
        if (count) return violation(`Same-site GA4, Meta, TikTok or Zaraz endpoint groups (${count}).`);
      } else {
        const categories = supported.flatMap(b => getContactIdentifierCategoriesV3(b.identifierCategories));
        if (categories.length) return violation(`Beacon requests included personal-identifier fields (${[...new Set(categories)].join(", ")}).`);
      }
      return checkCoverage("beacons", "network");
    }
    case "fingerprinting": {
      const count = countElevatedFingerprintKindsV3(arm.fingerprinting);
      return count > 0
        ? violation(`Fingerprinting or DOM-replay signals detected (${count} ${count === 1 ? "kind" : "kinds"}).`)
        : checkCoverage("fingerprinting");
    }
    default: {
      if (!rule.startsWith("third-parties>")) return decision("invalid-rule", `Unknown --fail-on policy rule: "${rule}".`);
      if (!networkSummaryMatchesV3(report, arm)) {
        return gap("The third-party count disagrees with the recorded requests.");
      }
      const limit = Number(rule.slice("third-parties>".length));
      return arm.summary.thirdPartyDomains > limit
        ? violation(`Third-party domains (${arm.summary.thirdPartyDomains}) exceeded ceiling (${limit}).`)
        : checkCoverage("network");
    }
  }
}

type BaselineRuleV3 = "new-entities" | "regressions" | "comparability";

/** A diff has just one lead pair, even if either scan ran additional visits. */
export function evaluateBaselineGateV3(
  diff: TemporalReportDiffV3 | null,
  rule: BaselineRuleV3
): PolicyGateDecisionV3[] {
  const decisions: PolicyGateDecisionV3[] = [];
  const record = (kind: PolicyGateDecisionV3["kind"], message: string) =>
    decisions.push({ armId: null, rule, kind, message });
  if (!diff) {
    record("insufficient-evidence", `--fail-on ${rule} requires --diff <baseline.json> to compare against.`);
  } else if (rule === "new-entities") {
    const entities = diff.comparability.families.entities;
    if (entities.status !== "comparable") {
      record("insufficient-evidence", `Insufficient evidence to evaluate new-entities against baseline: ${entities.reasons.join(" ")}`);
    } else if (diff.entitiesAdded.length > 0) {
      record("policy-violation", `New tracking/service entities added relative to baseline: ${diff.entitiesAdded.map(name => escapeMarkdownExcerpt(serviceLabelV3(name))).join(", ")}.`);
    }
  } else {
    if (rule === "regressions" && diff.regressions.length > 0) {
      record("policy-violation", `${diff.regressions.length} regression alert(s) relative to baseline. The pair alone cannot establish a cause.`);
    }
    const gap = getRegressionGateInsufficientEvidenceV3(diff.comparability);
    if (gap.reasons.length || gap.items.length) {
      const detail = gap.reasons.length ? gap.reasons.join(" ") : gap.items.map(item => `${item.family}: ${item.reason}`).join(" ");
      record("insufficient-evidence", `Baseline comparison unevaluable: insufficient evidence (${diff.comparability.status}): ${detail}`);
    }
  }
  if (!decisions.length) record("pass", "Check passed.");
  return decisions;
}

export function evaluatePolicyGatesV3(
  rawReport: ScanReportV3,
  diff: TemporalReportDiffV3 | null,
  rules: readonly string[],
  scope: PolicyGateScopeV3 = "lead",
  requestedArmIds: readonly string[] = [],
  typingScenario?: string
): PolicyGateEvaluationV3 {
  const report =
    isPreV31ScannerVersionV3(rawReport.provenance.scannerVersion) ||
    isTypingTestWithheldV3(rawReport.provenance.scannerVersion)
      ? toPublicScanReportV3(rawReport)
      : rawReport;
  // A comparison row can legitimately be withheld while the visit still
  // contains direct evidence. Read the visits themselves for every check.
  const visits = (scope === "all" ? [report.leadArm, ...report.comparisonArms] : [report.leadArm])
    .map(arm => qualifyRecordedVisitV3(arm, report.provenance.scannerVersion, report.provenance.engineVersions.entityCatalogDigest));
  const missing = scope === "all" ? requestedArmIds.filter(id => !report.comparisonArms.some(a => a.armId === id)) : [];
  const decisions: PolicyGateDecisionV3[] = [];
  for (const rawRule of rules) {
    const rule = rawRule.trim().toLowerCase();
    if (!rule) continue;
    const [invalid] = validateFailOnRulesV3([rawRule]);
    if (invalid) {
      decisions.push({ ...invalid, armId: null });
    } else if (rule === "new-entities" || rule === "regressions") {
      decisions.push(...evaluateBaselineGateV3(diff, rule));
    } else {
      for (const arm of visits) decisions.push(evaluateVisitGateV3(report, arm, rule, typingScenario));
      for (const armId of missing) {
        decisions.push({ armId, rule, kind: "insufficient-evidence", message: "The requested visit was not recorded." });
      }
    }
  }
  // The entity gate can still decide the catalogued subset when lists differ.
  const notes = diff && decisions.some(d => d.rule === "new-entities" && d.kind === "pass")
    ? Object.values(ENTITY_LIST_LIMITS_V3).filter(note => diff.comparability.notes.includes(note)) : [];
  return { scope, decisions, ...(notes.length ? { notes } : {}) };
}

export function policyViolationsV3(evaluation: PolicyGateEvaluationV3): PolicyGateViolationV3[] {
  return evaluation.decisions.filter((decision): decision is PolicyGateDecisionV3 & PolicyGateViolationV3 =>
    decision.kind !== "pass");
}

/** Test shorthand for checking only the non-passing policy decisions. */
export function evaluateFailOnRulesV3(
  report: ScanReportV3,
  diff: TemporalReportDiffV3 | null,
  rules: readonly string[],
  scope: PolicyGateScopeV3 = "lead"
): PolicyGateViolationV3[] {
  return policyViolationsV3(evaluatePolicyGatesV3(report, diff, rules, scope));
}

/** Format a `ScanReportV3` (plus optional diff) as crisp GitHub-Flavored Markdown for PR comments & step summaries. */
export function formatReportMarkdownV3(
  rawReport: ScanReportV3,
  diff?: TemporalReportDiffV3 | null
): string {
  // An offline input can contain unredacted URLs in policy excerpts. Use
  // the same redacted data for both the displayed text and the digest.
  const redacted = redactScanReportV3(rawReport);
  const report = toPublicScanReportV3(redacted, "display");
  const arm = report.leadArm;
  const s = arm.summary;
  const comparison = describeVisitComparisonsV3(report);
  const network = armCountDisplayV3(arm, "network");
  const lists = armCountDisplayV3(arm, "adblockLists");
  const cookies = armCountDisplayV3(arm, "cookies");
  const lines: string[] = [];

  lines.push(`## Site Behavior Lab v3: ${markdownCode(report.canonicalDomain)}`);
  lines.push("");
  lines.push(
    `- **URL:** ${markdownCode(report.finalUrl)} · **Outcome:** ${formatLoadOutcomeV3(arm.loadOutcome)} · **Region:** ${markdownCode(report.provenance.egressRegion)} · **Device:** ${markdownCode(arm.conditions.device)}`
  );
  lines.push(`- **Report ID:** ${markdownCode(report.reportId)} · **SHA-256:** \`${sha256Hex(canonicalJsonV3(redacted)).slice(0, 16)}...\``);
  lines.push(`- **${comparison.rows.length ? "Baseline visit" : comparison.summary}** · ${comparison.baseline.description}`);
  lines.push(`- ${comparison.baseline.gpcEvidence}`);
  for (const note of readerNoticesV3(report)) lines.push(`- ${note}`);
  lines.push("");
  lines.push("| Metric | Observed |");
  lines.push("| --- | ---: |");
  const domainsCell = network.label ??
    `**${network.format(s.thirdPartyDomains)}** (${formatEntityCountsV3(arm)})`;
  const tracking = lists.label ?? `**${trackingCountDisplayV3(arm).format(s.trackingRequests)}**`;
  const requestsCell = network.label ?? `${tracking} / ${network.format(s.totalRequests)}`;
  const cookiesCell = cookies.label ??
    `${cookies.format(s.cookiesTotal)} (${cookies.format(s.longLivedCookies)} / ${cookies.format(s.partitionedCookies)})`;
  const shieldsCell = lists.label ??
    `${lists.format(s.shieldsBlockedStandard)} / ${lists.format(s.shieldsBlockedAggressive)}`;
  const sgtmEndpoints = arm.beacons.filter((b) => isServerSideTaggingBeaconV3(b)).length;
  const beacons = armCountDisplayV3(arm, "beacons");
  const beaconsCell = beacons.label ?? `${beacons.format(s.beaconPlatforms)} (${beacons.format(sgtmEndpoints)})`;
  lines.push(`| Third-party domains | ${domainsCell} |`);
  lines.push(`| Tracking / total requests | ${requestsCell} |`);
  if (arm.probes.network.preconnectionFailures) {
    lines.push(`| Attempts excluded before connection | ${arm.probes.network.preconnectionFailures} |`);
  }
  lines.push(`| Shields matched (Std / Agg) | ${shieldsCell} |`);
  lines.push(`| Cookies (>30d / CHIPS) | ${cookiesCell} |`);
  lines.push(`| Beacon platforms (same-site GA4, Meta, TikTok or Zaraz groups) | ${beaconsCell} |`);
  const banner = report.leadArm.consent.banner;
  const consentComplete = arm.loadOutcome === "ok" && arm.probes.consent.status === "complete";
  const consentPartial = arm.probes.consent.status === "partial";
  // A late arm deadline marks a consent check that ran as partial; say why.
  const consentDeadlineWords =
    consentPartial && arm.probes.consent.reason === "arm-deadline-exceeded"
      ? (formatProbeReasonV3("arm-deadline-exceeded") ?? "")
      : null;
  const consentCell = arm.loadOutcome !== "ok" && arm.probes.consent.status === "complete"
    ? "Result withheld because the requested page was not confirmed"
    : banner.detected
    ? `${escapeMarkdownExcerpt(banner.cmp ?? "Consent control detected")} (accept: ${banner.hasFirstLayerAccept ? "found" : consentComplete ? "not detected by this scanner" : "not checked completely"}, reject: ${rejectControlLabelV3(banner, consentComplete ? "Not detected by this scanner" : "Not checked completely").toLowerCase()}, settings: ${banner.hasSettingsEntry ? "found" : consentComplete ? "not detected by this scanner" : "not checked completely"})`
    : consentComplete
      ? "None detected"
      : arm.probes.consent.reason === "legacy-consent-search"
        ? "Coverage unknown for this older recording"
        : consentDeadlineWords
          ? consentDeadlineWords.charAt(0).toUpperCase() + consentDeadlineWords.slice(1)
          : consentPartial
            ? "Check did not finish"
            : "Check did not run";
  lines.push(`| Consent controls | ${consentCell} |`);
  const typing = typingEvidenceV3(arm);
  const typingCount = typing.observed === null ? "Unknown" : formatArmProbeCountV3(arm, "keystrokes", s.keystrokeLeaksCount);
  const fields = arm.keystrokes.fieldsTyped;
  const keystrokeCell = isWithheldOlderScannerProbeV3(arm.probes.keystrokes)
    ? "Withheld (older or unrecognized scanner version)"
    : arm.probes.keystrokes.status === "unavailable" || arm.probes.network.status === "unavailable"
      ? "Unavailable"
      : !comparison.baseline.showCounts
        ? "Not measured"
        : hasTransmissionWithoutReadbackV3(arm)
          ? `${typingCount} (${arm.probes.keystrokes.reason === "input-readback-failed" ? "no field retained the test value" : "field readback unconfirmed"})`
          : fields === 0
            ? "not tested (0 fields)"
            : `${typingCount} (${fields} ${fields === 1 ? "field" : "fields"})`;
  const trackingCnameCloaks = filterTrackingCnameCloaksV3(
    arm.cnameCloaks,
    reportSiteDomainV3(report, arm)
  );
  const cnameCell = formatArmProbeCountV3(arm, "cname", trackingCnameCloaks.length);
  const fpCell = isWithheldOlderScannerProbeV3(arm.probes.fingerprinting)
    ? "Withheld (older or unrecognized scanner version)"
    : formatArmProbeCountV3(arm, "fingerprinting", countElevatedFingerprintKindsV3(arm.fingerprinting));
  lines.push(`| Typing test transmissions / CNAME cloaks / Elevated fingerprinting kinds | ${keystrokeCell} / ${cnameCell} / ${fpCell} |`);
  if (comparison.baseline.deliveryUnconfirmed) lines.push("", UNCONFIRMED_DELIVERY_NOTE_V3);
  const typingScope = typingScopeV3(arm);
  if (typingScope) lines.push("", typingScope);
  if (arm.consent.mode !== "observe") lines.push("", describeConsentEvidenceV3(arm.consent));
  const storageNote = describeUnknownStorageSizesV3(arm, report.provenance.scannerVersion);
  if (storageNote) lines.push("", storageNote);

  const nonCompleteProbes = probeCoverageNotesV3(arm.probes)
    .map(({ probe, status, reason, omittedCount }) =>
      `${formatProbeNameV3(probe)}: ${status}${reason ? ` (${reason})` : ""}${omittedCount ? `, ${omittedCount} omitted` : ""}`);
  if (nonCompleteProbes.length > 0) {
    lines.push("");
    lines.push(`- **Check coverage notes:** ${nonCompleteProbes.join("; ")}`);
  }

  const computedHighlights = report.highlights;
  if (computedHighlights.length > 0) {
    lines.push("");
    lines.push("### Key Behaviors");
    for (const h of computedHighlights) {
      lines.push(`- **${h.title}**: ${h.detail}`);
    }
  }

  if (arm.policy) {
    const entries = policyEvidenceLines(arm);
    lines.push("", entries.length ? "### Policy excerpts" : "### Policy check", "", policyReading(arm).summary, "");
    for (const entry of entries) lines.push(`- ${escapeMarkdownExcerpt(entry)}`);
    if (arm.policy.textSha256) lines.push("", "Captured text SHA-256 · " + markdownCode(arm.policy.textSha256));
  }

  const roots = network.label ? [] : buildInitiatorCausalityTreeV3(arm, reportSiteDomainV3(report, arm), report.provenance.engineVersions.entityCatalogDigest).slice(0, 5);
  if (roots.length > 0) {
    lines.push("");
    lines.push("### Top Recorded Request Initiators", "", SCRIPT_NAME_LIMIT_V3, "");
    for (const r of roots) {
      const trackingLabel =
        lists.label ? `tracking ${lists.label.toLowerCase()}` : `${lists.format(r.trackingRequests)} tracking`;
      lines.push(
        `- ${markdownCode(r.label)} (${network.format(r.totalRequests)} req, ${trackingLabel}) → ${r.entities.map((e) => escapeMarkdownExcerpt(serviceLabelV3(e.entity))).slice(0, 5).join(", ")}`
      );
    }
  }

  const rules = lists.label ? [] : buildDeveloperRuleBreakdownV3(arm).slice(0, 5);
  if (rules.length > 0) {
    lines.push("");
    lines.push("### Top Matched Brave Shields Rules");
    for (const r of rules) {
      lines.push(`- ${markdownCode(r.rule)} (*${escapeMarkdownExcerpt(r.list)}*, ${lists.format(r.matchedRequests)} hits)`);
    }
  }

  if (comparison.rows.length > 0) {
    lines.push("");
    lines.push("## Visit comparisons", "", `**${comparison.summary}** ${comparison.limits}`, "");
    lines.push(`- **Baseline** · ${comparison.baseline.description}`);
    for (const { arm: variant, heading, visit, note } of comparison.rows) {
      lines.push(`- **${heading}** · ${visit.description}${note ? `. ${note}` : ""}`);
      lines.push(`  - ${visit.gpcEvidence}`);
      if (visit.deliveryUnconfirmed) lines.push("  - Delivery unconfirmed for some requests.");
      if (variant.consent.mode !== "observe") lines.push(`  - ${describeConsentEvidenceV3(variant.consent)}`);
    }
    if (comparison.available) {
      lines.push("", "Differences from baseline and requests blocked by Shields during each comparison visit", "");
      lines.push("| Setting | Requests Δ | Third-party domains Δ | Cookies Δ | Shields blocked |");
      lines.push("| --- | ---: | ---: | ---: | ---: |");
      for (const { delta: c } of comparison.rows) {
        if (!c) continue;
        lines.push(
          `| ${c.axis} | ${formatDeltaV3(c.requestsDelta)} | ${formatDeltaV3(c.thirdPartyDomainsDelta)} | ${formatDeltaV3(c.cookiesDelta)} | ${c.shieldsBlockedCount} |`
        );
      }
    }
  }
  lines.push("", ...findingsMarkdown(report, { includeNotices: false }));

  if (diff) {
    lines.push("");
    lines.push(formatDiffMarkdownV3(diff));
  }

  return humanTextV3(lines.join("\n") + "\n");
}

// Only for human output. Keep formatter line breaks, leave archived bytes,
// digests, JSON and SARIF untouched.
export function humanTextV3(value: string): string {
  return value.replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu, ch => ch === "\n" ? ch : "�");
}

// A backslash does not escape a backtick inside a code span.
function markdownCode(value: string): string {
  return value.includes("`") ? escapeMarkdownExcerpt(value) : "`" + value.replace(/\s+/g, " ") + "`";
}

// Keep external text inside its original list item or table cell.
function escapeMarkdownExcerpt(quote: string): string {
  return quote.replace(/\s+/g, " ").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/[\\`*_\[\]|~]/g, "\\$&");
}

/** Format a `TemporalReportDiffV3` as crisp GitHub-Flavored Markdown. */
export function formatDiffMarkdownV3(diff: TemporalReportDiffV3): string {
  const lines: string[] = [];
  lines.push(`## Baseline Diff (${markdownCode(diff.previousReportId)} → ${markdownCode(diff.currentReportId)})`);
  lines.push("");
  const compLabel =
    diff.comparability.status === "comparable"
      ? "comparable"
      : diff.comparability.status === "partial"
        ? `partial (${diff.comparability.insufficientEvidence.map((i) => formatDiffFamilyNameV3(i.family)).join(", ")}: insufficient evidence)`
        : "insufficient evidence";
  lines.push(`- **Comparability:** ${compLabel}`);
  if (diff.comparability.notes.length > 0) {
    lines.push(`- **Context notes:** ${diff.comparability.notes.join(" ")}`);
  }
  if (diff.comparability.reasons.length === 0) {
    const networkComparable = diff.comparability.families.network?.status === "comparable";
    const cookiesComparable = diff.comparability.families.cookies?.status === "comparable";
    const keystrokesComparable = diff.comparability.families.keystrokes?.status === "comparable";
    const cnameComparable = diff.comparability.families.cname?.status === "comparable";
    lines.push("");
    lines.push("| Metric | Delta |");
    lines.push("| --- | ---: |");
    lines.push(
      `| Third-party domains | ${formatDeltaV3(networkComparable ? diff.metrics.thirdPartyDomainsDelta : null)} |`
    );
    lines.push(
      `| Third-party requests | ${formatDeltaV3(networkComparable ? diff.metrics.thirdPartyRequestsDelta : null)} |`
    );
    lines.push(
      `| Cookies | ${formatDeltaV3(cookiesComparable ? diff.metrics.cookiesDelta : null)} |`
    );
    lines.push(
      `| Typing test transmissions | ${formatDeltaV3(keystrokesComparable ? diff.metrics.keystrokeLeaksDelta : null)} |`
    );
    lines.push(
      `| CNAME cloaks | ${formatDeltaV3(cnameComparable ? diff.metrics.cnameCloaksDelta : null)} |`
    );
  }

  if (diff.comparability.reasons.length > 0) {
    lines.push("");
    lines.push("#### Insufficient Evidence");
    for (const reason of diff.comparability.reasons) {
      lines.push(`- ${reason}`);
    }
  } else if (diff.comparability.insufficientEvidence.length > 0) {
    lines.push("");
    lines.push("#### Insufficient Evidence");
    for (const item of diff.comparability.insufficientEvidence) {
      lines.push(`- **${formatDiffFamilyNameV3(item.family)}:** ${item.reason}`);
    }
  }

  if (diff.regressions.length > 0) {
    lines.push("");
    lines.push("#### Regression Alerts");
    for (const r of diff.regressions) {
      lines.push(`- **${r.title}**: ${r.detail}`);
    }
  } else if (diff.comparability.status === "comparable") {
    lines.push("");
    lines.push("No regression rule fired for this pair of visits.");
  } else if (diff.comparability.status === "partial") {
    lines.push("");
    lines.push(
      "No regression rule fired for the comparable measurements. See Insufficient Evidence for checks without a result."
    );
  } else {
    lines.push("");
    lines.push("Insufficient comparable evidence to evaluate privacy regressions relative to baseline.");
  }

  if (diff.improvements.length > 0) {
    lines.push("");
    lines.push("#### Observed decreases");
    for (const imp of diff.improvements) {
      lines.push(`- ${imp}`);
    }
  }

  if (diff.comparability.reasons.length === 0 && diff.comparability.families.entities.status === "comparable") {
    if (diff.entitiesAdded.length > 0) {
      lines.push("");
      lines.push(`**Entities added:** ${diff.entitiesAdded.map(name => escapeMarkdownExcerpt(serviceLabelV3(name))).join(", ")}`);
    }
    if (diff.entitiesRemoved.length > 0) {
      lines.push(`**Entities removed:** ${diff.entitiesRemoved.map(name => escapeMarkdownExcerpt(serviceLabelV3(name))).join(", ")}`);
    }
  }

  return humanTextV3(lines.join("\n") + "\n");
}

/**
 * Offline verification of a serialized `ScanReportV3` JSON document.
 *
 * Always checks schema validity, comparison evidence, absence of unredacted secrets, redaction
 * fixed-point idempotency, and computes both canonical and raw-file SHA-256
 * digests. When `expectedSha256` or `manifestJson` is supplied, also verifies
 * exact digest/manifest agreement; publisher authenticity depends on how that
 * expected digest or manifest was obtained.
 */
export function verifyReportV3Json(
  rawJson: string,
  options: VerifyReportOptionsV3 = {}
): VerifyReportResultV3 {
  const issues: string[] = [];
  const rawDigest = sha256Hex(rawJson);
  const expectedNorm = options.expectedSha256 != null ? options.expectedSha256.trim().toLowerCase() : null;
  const hasExternalCheck = expectedNorm !== null || options.manifestJson != null;
  const verificationScope = hasExternalCheck
    ? "internal-consistency-and-digest-match (schema, comparison claims, redaction fixed-point and caller-supplied digest/manifest checked. Publisher authenticity depends on trust in the supplied digest or manifest.)"
    : "internal-consistency-only (schema, comparison claims and redaction fixed-point checked. Canonical/raw SHA-256 computed without an external digest, manifest or publisher signature.)";

  let parsed: ScanReportV3;
  try {
    parsed = parseStrictJson(rawJson) as ScanReportV3;
  } catch (err) {
    return {
      ok: false,
      reportId: null,
      canonicalDomain: null,
      digest: null,
      rawDigest,
      redactionIdempotent: false,
      expectedSha256: expectedNorm,
      digestMatched: expectedNorm !== null ? false : null,
      matchedDigestKind: expectedNorm !== null ? "none" : null,
      manifestMatched: options.manifestJson ? false : null,
      verificationScope,
      issues: [`Invalid JSON: ${err instanceof Error ? err.message : String(err)}`]
    };
  }
  const schema = (parsed as { schemaVersion?: unknown } | null)?.schemaVersion;
  if (schema === 1 || schema === 2) {
    return {
      ok: false, historicalSchema: schema, reportId: null, canonicalDomain: null,
      digest: null, rawDigest, redactionIdempotent: false,
      expectedSha256: expectedNorm, digestMatched: null, matchedDigestKind: null, manifestMatched: null,
      verificationScope: "unsupported-historical-format",
      issues: [`Historical v${schema} reports use a different verifier. For published reports run npm run verify:report -- <report-id>.`]
    };
  }

  const schemaIssues = validateScanReportV3(parsed, { verifyProvenance: true });
  issues.push(...schemaIssues);

  let redactionIdempotent = false;
  let digest: string | null = null;

  if (schemaIssues.length === 0) {
    try {
      issues.push(...reportIssuesAfterSchemaV3(parsed));
    } catch {
      issues.push("Could not validate comparisons against the recorded visits.");
    }
    try {
      assertNoUnredactedSecretsV3(parsed, []);
    } catch (err) {
      issues.push(err instanceof Error ? err.message : String(err));
    }
    try {
      const canonicalDigest = sha256Hex(canonicalJsonV3(parsed));
      const afterRedacted = redactScanReportV3(parsed);
      const afterDigest = sha256Hex(canonicalJsonV3(afterRedacted));
      redactionIdempotent = canonicalDigest === afterDigest;
      if (!redactionIdempotent) {
        issues.push("Report is not a redaction fixed point (re-redacting changes canonical SHA-256 digest).");
      }
      digest = canonicalDigest;
    } catch {
      issues.push("The report could not be redacted or encoded as canonical JSON.");
    }
  }

  let digestMatched: boolean | null = null;
  if (expectedNorm !== null) {
    if (!/^[a-f0-9]{64}$/.test(expectedNorm)) {
      digestMatched = false;
      issues.push(`Invalid --expected-sha256 value (must be 64 lowercase hex characters).`);
    } else {
      digestMatched = expectedNorm === digest || expectedNorm === rawDigest;
      if (!digestMatched) {
        issues.push(
          `SHA-256 mismatch: expected ${expectedNorm}, got canonical ${digest ?? "n/a"} and raw ${rawDigest}.`
        );
      }
    }
  }

  let manifestMatched: boolean | null = null;
  if (options.manifestJson !== undefined && options.manifestJson !== null) {
    try {
      type ManifestRowShape = {
        reportId?: unknown;
        canonicalDomain?: unknown;
        scannedAt?: unknown;
        file?: unknown;
        sha256?: unknown;
        reportDigest?: unknown;
        bytes?: unknown;
        byteLength?: unknown;
      };
      const manifest = parseStrictJson(options.manifestJson) as {
        schemaVersion?: number;
        reports?: ManifestRowShape[];
        entries?: ManifestRowShape[];
      };
      const manifestRows = Array.isArray(manifest?.reports)
        ? manifest.reports
        : Array.isArray(manifest?.entries)
          ? manifest.entries
          : null;
      if (!manifestRows) {
        manifestMatched = false;
        issues.push("Manifest JSON does not contain a reports array.");
      } else {
        // Enforce the same strict manifest identity rules as the seed loader:
        // exactly one entry per reportId, raw-byte sha256 strictly matching raw
        // bytes, canonical reportDigest matching canonical digest when present,
        // and matching canonicalDomain, scannedAt, file, and byte length.
        const lookupId = typeof parsed?.reportId === "string" && parsed.reportId !== "" ? parsed.reportId : null;
        const matches =
          lookupId === null
            ? []
            : manifestRows.filter((e) => Boolean(e) && typeof e === "object" && e.reportId === lookupId);
        if (matches.length === 0) {
          manifestMatched = false;
          issues.push(`Report ${lookupId ?? "(missing id)"} was not found in the supplied manifest.`);
        } else if (matches.length > 1) {
          manifestMatched = false;
          issues.push(
            `Manifest contains ${matches.length} duplicate entries for ${lookupId}; each reportId must appear at most once.`
          );
        } else {
          const entry = matches[0];
          const entryHash = typeof entry.sha256 === "string" ? entry.sha256.trim().toLowerCase() : "";
          const byteLen = Buffer.byteLength(rawJson, "utf8");
          const expectedBytes =
            typeof entry.bytes === "number"
              ? entry.bytes
              : typeof entry.byteLength === "number"
                ? entry.byteLength
                : null;
          const hashOk = entryHash.length === 64 && entryHash === rawDigest;
          const reportDigestOk =
            entry.reportDigest === undefined ||
            (typeof entry.reportDigest === "string" &&
              entry.reportDigest.trim().toLowerCase() === digest);
          const domainOk =
            entry.canonicalDomain === undefined ||
            (typeof entry.canonicalDomain === "string" &&
              entry.canonicalDomain.toLowerCase() === String(parsed.canonicalDomain ?? "").toLowerCase());
          const scannedAtOk =
            entry.scannedAt === undefined ||
            (typeof entry.scannedAt === "string" && entry.scannedAt === parsed.scannedAt);
          const expectedFile = `reports/${parsed.reportId}.json`;
          const fileOk =
            entry.file === undefined ||
            (typeof entry.file === "string" && entry.file === expectedFile);
          const lenOk = expectedBytes === null || expectedBytes === byteLen;
          manifestMatched = hashOk && reportDigestOk && domainOk && scannedAtOk && fileOk && lenOk;
          if (!hashOk) {
            issues.push(
              `Manifest SHA-256 mismatch for ${parsed.reportId}: manifest has ${entryHash || "(none)"}, file raw SHA-256 is ${rawDigest}.`
            );
          }
          if (!reportDigestOk) {
            issues.push(
              `Manifest reportDigest mismatch for ${parsed.reportId}: manifest has ${String(entry.reportDigest ?? "(none)")}, canonical digest is ${digest}.`
            );
          }
          if (!domainOk) {
            issues.push(
              `Manifest domain mismatch for ${parsed.reportId}: manifest has ${String(entry.canonicalDomain)}, report has ${parsed.canonicalDomain}.`
            );
          }
          if (!scannedAtOk) {
            issues.push(
              `Manifest scannedAt mismatch for ${parsed.reportId}: manifest has ${String(entry.scannedAt)}, report has ${parsed.scannedAt}.`
            );
          }
          if (!fileOk) {
            issues.push(
              `Manifest file mismatch for ${parsed.reportId}: manifest has ${String(entry.file)}, expected ${expectedFile}.`
            );
          }
          if (!lenOk) {
            issues.push(
              `Manifest byte size mismatch for ${parsed.reportId}: manifest has ${expectedBytes}, file is ${byteLen} bytes.`
            );
          }
        }
      }
    } catch (err) {
      manifestMatched = false;
      issues.push(`Invalid manifest JSON: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return {
    ok: issues.length === 0,
    reportId: typeof parsed?.reportId === "string" ? parsed.reportId : null,
    canonicalDomain: typeof parsed?.canonicalDomain === "string" ? parsed.canonicalDomain : null,
    digest,
    rawDigest,
    redactionIdempotent,
    expectedSha256: expectedNorm,
    digestMatched,
    matchedDigestKind: expectedNorm === null ? null : !digestMatched ? "none" :
      expectedNorm !== rawDigest ? "canonical" : expectedNorm === digest ? "both" : "raw",
    manifestMatched,
    verificationScope,
    issues
  };
}

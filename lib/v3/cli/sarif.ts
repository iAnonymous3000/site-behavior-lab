/**
 * SARIF 2.1.0 exporter for Site Behavior Lab v3 reports & regression diffs.
 *
 * Enables GitHub Code Scanning / Security tab integration in CI pipelines
 * without any external dependencies.
 */

import { reportSiteDomainV3 } from "../entity-evidence";
import { EARLIER_CANVAS_LIMIT } from "../../canvas-evidence";
import { sha256Hex } from "../../sha256";
import { countProbeStatusV3, probeCoverageNotesV3 } from "../count-format";
import { toPublicScanReportV3 } from "../public-report";
import { redactScanReportV3 } from "../redaction";
import { describeFingerprintEvidenceV3, FINGERPRINT_COUNT_SCOPE_V3, SCRIPT_NAME_LIMIT_V3 } from "../report-evidence";
import { REGRESSION_DIFF_FAMILIES_V3, type TemporalReportDiffV3 } from "../runtime/watch-diff";
import { buildReportHighlightsV3, isCompleteProbeV3 } from "../scanner/summary";
import { typingTransportLabelV3 } from "../typing-evidence";
import { SCANNER_V3_VERSION } from "../scanner/version";
import { networkPartyIssueV3 } from "../summary-evidence";
import type { PolicyGateDecisionV3, PolicyGateEvaluationV3 } from "./formatters";
import { filterTrackingCnameCloaksV3 } from "../cname-hosts";
import {
  beaconDisplayNamesV3,
  isPreV333ScannerVersionV3,
  formatLoadOutcomeV3,
  formatProbeReasonV3,
  getContactIdentifierCategoriesV3,
  hasIncompleteScrollV3,
  hasInconsistentLoadV3,
  hasTransmissionWithoutReadbackV3,
  hasUnverifiedDocumentV3,
  isElevatedFingerprintDetectionV3,
  isPreV31ScannerVersionV3,
  isPreV34ScannerVersionV3,
  isServerSideTaggingBeaconV3,
  INPUT_DISCOVERY_LIMITS,
  isTypingTestWithheldV3,
  OLDER_SCANNER_CONSENT_TYPING_WITHHELD_NOTICE_V3,
  OLDER_SCANNER_WITHHELD_NOTICE_V3,
  type ScanArmV3,
  type ScanReportV3
} from "../schema";

export type SarifLevel = "error" | "warning" | "note";

export type SarifRule = {
  id: string;
  name: string;
  shortDescription: { text: string };
  fullDescription: { text: string };
  help: { text: string };
  defaultConfiguration: { level: SarifLevel };
  properties?: { tags?: string[] };
};

export type SarifResult = {
  ruleId: string;
  level: SarifLevel;
  message: { text: string };
  partialFingerprints: { primaryLocationLineHash: string };
  locations: {
    physicalLocation: {
      artifactLocation: { uri: string };
      region: { startLine: number };
    };
  }[];
  properties?: Record<string, unknown> & { policyRules?: string[] };
};

export type SarifLogV210 = {
  $schema: string;
  version: "2.1.0";
  runs: {
    tool: {
      driver: {
        name: string;
        version: string;
        informationUri: string;
        rules: SarifRule[];
      };
    };
    results: SarifResult[];
    properties?: {
      reportId?: string;
      scannedAt?: string;
      finalUrl?: string;
      policy?: { notes?: string[]; scope: PolicyGateEvaluationV3["scope"]; decisions: Omit<PolicyGateDecisionV3, "message">[] };
      incompleteChecks?: ReturnType<typeof incompleteChecks>;
    };
  }[];
};

const SARIF_SCHEMA =
  "https://json.schemastore.org/sarif-2.1.0.json";

/** What SBL-OLDER-SCANNER means, true of every scanner version it fires on. */
export const OLDER_SCANNER_RULE_DESCRIPTION_V3 =
  "A report recorded by an older or unrecognized scanner version does not show results from checks whose rules have since changed: consent verification and the typing test on a report from before sbl-v3.2.0, and fingerprinting, the result of the consent click, and the consent mode signals read from beacons as well on a report from before sbl-v3.1.0. An unrecognized version counts as older than both. Each result names the checks withheld from its own report.";

const RULES: Record<string, SarifRule> = {
  "SBL-KEYSTROKE-EXFIL": {
    id: "SBL-KEYSTROKE-EXFIL",
    name: "PreSubmissionKeystrokeExfiltration",
    shortDescription: { text: "The typing test recorded form input sent before submission" },
    fullDescription: { text: "A test value typed into a form field appeared in a network request to another host before form submission." },
    help: { text: "Inspect session-replay, analytics, and third-party scripts attached to form fields for pre-submission input transmission." },
    defaultConfiguration: { level: "error" },
    properties: { tags: ["privacy", "security", "keystroke-exfiltration"] }
  },
  "SBL-CNAME-CLOAK": {
    id: "SBL-CNAME-CLOAK",
    name: "CnameCloakedTracker",
    shortDescription: { text: "First-party subdomain resolves via CNAME to a tracking service" },
    fullDescription: { text: "A first-party DNS subdomain delegates via CNAME to a third-party tracking host: a known tracking company, or a host a Brave Shields filter list matches." },
    help: { text: "Review CNAME delegation to third-party tracking endpoints and verify user consent and disclosures." },
    defaultConfiguration: { level: "warning" },
    properties: { tags: ["privacy", "cname-cloaking"] }
  },
  "SBL-SGTM-ENDPOINT": {
    id: "SBL-SGTM-ENDPOINT",
    name: "FirstPartyAnalyticsPattern",
    shortDescription: { text: "Same-site GA4, Meta, TikTok or Zaraz endpoint observed" },
    fullDescription: { text: "A request to a first-party host matched a GA4, Meta, TikTok or Zaraz format. The browser cannot establish what happens on the server." },
    help: { text: "Check the request fields and the host configuration to determine how the site handles these events." },
    defaultConfiguration: { level: "warning" },
    properties: { tags: ["privacy", "analytics"] }
  },
  "SBL-BEACON-PII": {
    id: "SBL-BEACON-PII",
    name: "BeaconPersonalIdentifiers",
    shortDescription: { text: "Tracking beacon request includes personal-identifier fields" },
    fullDescription: { text: "A decoded tracking beacon included populated contact-data parameters (such as email, phone, name, or street address)." },
    help: { text: "Strip personal contact data from tracking requests or ensure explicit prior user consent." },
    defaultConfiguration: { level: "error" },
    properties: { tags: ["privacy", "pii", "beacons"] }
  },
  "SBL-FINGERPRINTING": {
    id: "SBL-FINGERPRINTING",
    name: "FingerprintingOrDomReplay",
    shortDescription: { text: "Browser signals associated with fingerprinting or session replay" },
    fullDescription: { text: "Warnings mark elevated signals. Errors mark policy violations. Notes describe telemetry alone. These signals cannot establish intent." },
    help: { text: "Review the recorded API calls, their context and their purpose before drawing conclusions." },
    defaultConfiguration: { level: "warning" },
    properties: { tags: ["privacy", "fingerprinting"] }
  },
  "SBL-POLICY-GAP": {
    id: "SBL-POLICY-GAP",
    name: "PolicyNameMatchGap",
    shortDescription: { text: "Observed tracking names were not found in the policy page that was read" },
    fullDescription: { text: "The scanner looked for names in one policy page. The policy may describe a service by category or under another name." },
    help: { text: "Review the full policy and related vendor lists for alternate names and service descriptions." },
    defaultConfiguration: { level: "note" },
    properties: { tags: ["privacy", "policy-disclosure"] }
  },
  "SBL-REGRESSION": {
    id: "SBL-REGRESSION",
    name: "PrivacyBehaviorRegression",
    shortDescription: { text: "Privacy behavior regressed relative to baseline scan" },
    fullDescription: { text: "One or more privacy metrics or tracking behaviors regressed compared to the baseline scan report." },
    help: { text: "Inspect the diff report and review newly introduced third-party requests, beacons, or signals." },
    defaultConfiguration: { level: "error" },
    properties: { tags: ["privacy", "regression"] }
  },
  "SBL-DIFF-INSUFFICIENT-EVIDENCE": {
    id: "SBL-DIFF-INSUFFICIENT-EVIDENCE",
    name: "BaselineComparisonInsufficientEvidence",
    shortDescription: { text: "Baseline comparison lacks comparable evidence for one or more checks" },
    fullDescription: {
      text: "The baseline and current visits differed in visit conditions, load outcome, or probe coverage (such as 0 input fields exercised), so regression judgment could not be completed for one or more families."
    },
    help: {
      text: "Re-scan with matching visit conditions and ensure the target page exposes comparable probe coverage before treating the baseline comparison as clean."
    },
    defaultConfiguration: { level: "warning" },
    properties: { tags: ["privacy", "comparability", "insufficient-evidence"] }
  },
  "SBL-POLICY-VIOLATION": {
    id: "SBL-POLICY-VIOLATION",
    name: "ScanPolicyViolation",
    shortDescription: { text: "An observation violated a requested scan policy" },
    fullDescription: { text: "A requested check failed based on the recorded evidence." },
    help: { text: "Review the affected visit and the configured policy threshold." },
    defaultConfiguration: { level: "error" },
    properties: { tags: ["privacy", "policy"] }
  },
  "SBL-INCOMPLETE-SCAN": {
    id: "SBL-INCOMPLETE-SCAN",
    name: "IncompleteScanCoverage",
    shortDescription: { text: "Incomplete evidence for one or more visit checks" },
    fullDescription: {
      text: "A requested visit or check did not produce enough evidence. Missing observations cannot establish a clean result."
    },
    help: {
      text: "Check the visit outcome and check coverage before treating this result as complete."
    },
    defaultConfiguration: { level: "warning" },
    properties: { tags: ["privacy", "coverage", "insufficient-evidence"] }
  },
  "SBL-OLDER-SCANNER": {
    id: "SBL-OLDER-SCANNER",
    name: "OlderScannerVersionWithheld",
    shortDescription: {
      text: "Report recorded by an older or unrecognized scanner version; results from rules changed since then are not shown"
    },
    // The rule text is the same on every report the rule fires on, so it names
    // each withheld check with the version before which it is withheld; each
    // result's message names the checks withheld from its own report.
    fullDescription: {
      text: OLDER_SCANNER_RULE_DESCRIPTION_V3
    },
    help: {
      text: "Re-scan the target with the current scanner version to record the withheld results under current rules."
    },
    defaultConfiguration: { level: "note" },
    properties: { tags: ["privacy", "provenance", "withheld"] }
  }
};

function makeLocation(artifactUri: string) {
  // Repo-relative artifact path keeps GitHub Code Scanning SARIF ingestion compatible.
  const uri = artifactUri.split("/").map(part => encodeURIComponent(part)).join("/");
  return [{ physicalLocation: { artifactLocation: { uri }, region: { startLine: 1 } } }];
}

function makeFingerprint(ruleId: string, key: string): { primaryLocationLineHash: string } {
  return { primaryLocationLineHash: sha256Hex(`${ruleId}:${key}`).slice(0, 32) };
}

function sarifLog(
  results: SarifResult[],
  version: string,
  policy?: PolicyGateEvaluationV3,
  visits: ScanArmV3[] = [],
  source?: Pick<ScanReportV3, "reportId" | "scannedAt" | "finalUrl">
): SarifLogV210 {
  // Keep the first occurrence stable. Repeated sends, including those
  // in a lead-only export, must remain independently addressable.
  const occurrences = new Map<string, number>();
  for (const result of results) {
    const hash = result.partialFingerprints.primaryLocationLineHash;
    const ordinal = occurrences.get(hash) ?? 0;
    occurrences.set(hash, ordinal + 1);
    if (ordinal) result.partialFingerprints = makeFingerprint(result.ruleId, `${hash}:${ordinal}`);
  }
  const rules = [...new Set(results.map(result => result.ruleId))].map(id => RULES[id]);
  const run: SarifLogV210["runs"][number] = {
    tool: { driver: { name: "Site Behavior Lab", version, informationUri: "https://sitebehavior.org", rules } },
    results
  };
  if (policy && (policy.scope === "all" || policy.decisions.length)) {
    run.properties = {
      policy: {
        scope: policy.scope,
        ...(policy.notes?.length ? { notes: policy.notes } : {}),
        decisions: policy.decisions.map(({ armId, rule, kind }) => ({ armId, rule, kind }))
      }
    };
  }
  if (source) {
    const { reportId, scannedAt, finalUrl } = source;
    run.properties = { ...run.properties, reportId, scannedAt, finalUrl };
  }
  const gaps = incompleteChecks(visits);
  if (gaps.length) run.properties = { ...run.properties, incompleteChecks: gaps };
  return { $schema: SARIF_SCHEMA, version: "2.1.0", runs: [run] };
}

// A requested gate can already have one or more detailed findings. Keep
// those observations and add a result only for an otherwise invisible failure.
const OBSERVATION_RULES: Record<string, string> = {
  keystrokes: "SBL-KEYSTROKE-EXFIL",
  "keystrokes-if-present": "SBL-KEYSTROKE-EXFIL",
  cname: "SBL-CNAME-CLOAK",
  sgtm: "SBL-SGTM-ENDPOINT",
  fingerprinting: "SBL-FINGERPRINTING",
  "beacon-pii": "SBL-BEACON-PII",
  regressions: "SBL-REGRESSION",
  "new-entities": "SBL-REGRESSION"
};

function applyPolicy(
  results: SarifResult[],
  policy: PolicyGateEvaluationV3 | undefined,
  armId: string | null,
  domain: string,
  artifactUri: string,
  arm?: ScanArmV3 | null
): void {
  if (!policy) return;
  const seen = new Set<string>();
  const additions = new Map<string, SarifResult>();
  for (const { armId: visit, rule, kind, message } of policy.decisions) {
    if (visit !== armId || kind === "pass" || kind === "invalid-rule") continue;
    const key = `${kind}:${rule}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const gap = kind === "insufficient-evidence";
    const gapId = armId === null ? "SBL-DIFF-INSUFFICIENT-EVIDENCE" : "SBL-INCOMPLETE-SCAN";
    const covered = results.filter(result => {
      if (gap) {
        if (result.ruleId !== gapId) return false;
        if (arm) {
          if (arm.loadOutcome !== "ok" || hasInconsistentLoadV3(arm) || hasIncompleteScrollV3(arm) || hasUnverifiedDocumentV3(arm)) return true;
          if (rule.startsWith("third-parties>") && result.properties?.partyConflict) return true;
          if ((rule === "keystrokes" || rule === "keystrokes-if-present") && result.properties?.keystrokesProbe) return true;
          if (rule === "beacon-pii" && result.properties?.beaconsProbe) return true;
          if (rule === "sgtm" && result.properties?.beaconsProbe &&
              arm.probes.beacons.reason === "beacon-evidence-invalid") return true;
          if (isCompleteProbeV3(arm.probes.network)) return false;
          if ((rule === "keystrokes" || rule === "keystrokes-if-present")) return isCompleteProbeV3(arm.probes.keystrokes);
          if (rule === "cname") return isCompleteProbeV3(arm.probes.cname);
          if (rule === "sgtm" || rule === "beacon-pii") return isCompleteProbeV3(arm.probes.beacons);
          return rule.startsWith("third-parties>");
        }
        const family = result.properties?.family;
        return !family || (rule === "new-entities" ? family === "entities" : REGRESSION_DIFF_FAMILIES_V3.some(f => f === family));
      }
      if (result.ruleId !== OBSERVATION_RULES[rule]) return false;
      if (rule === "fingerprinting") {
        return arm?.fingerprinting.some(fp => fp.kind === result.properties?.kind && isElevatedFingerprintDetectionV3(fp));
      }
      if (rule === "new-entities") {
        return result.properties?.kind === "new-tracking-entities" || result.properties?.kind === "third-party-domain-spike";
      }
      return true;
    });
    if (!covered.length) {
      const ruleId = gap ? gapId : "SBL-POLICY-VIOLATION";
      const result = additions.get(message) ?? {
        ruleId,
        level: gap ? "warning" : "error",
        message: { text: message },
        partialFingerprints: makeFingerprint(ruleId, `${domain}:${armId ?? "diff"}:${rule}`),
        locations: makeLocation(artifactUri)
      };
      additions.set(message, result);
      covered.push(result);
    }
    for (const result of covered) {
      if (!gap) result.level = "error";
      const rules = result.properties?.policyRules ?? [];
      result.properties = { ...result.properties, policyRules: [...rules, rule] };
    }
  }
  for (const result of additions.values()) {
    result.message.text = `[${result.properties?.policyRules?.join(", ")}] ${result.message.text}`;
    results.push(result);
  }
}

/** Export direct observations for the selected visits and compare the lead pair once. */
export function reportToSarifV3(
  rawReport: ScanReportV3,
  diff?: TemporalReportDiffV3 | null,
  artifactUri = "sbl-report.v3.json",
  policy?: PolicyGateEvaluationV3
): SarifLogV210 {
  const report = toPublicScanReportV3(redactScanReportV3(rawReport), "display");
  const results: SarifResult[] = [];
  const olderScanner = isPreV31ScannerVersionV3(report.provenance.scannerVersion);
  const typingWithheld = isTypingTestWithheldV3(report.provenance.scannerVersion);
  if (olderScanner || typingWithheld) {
    results.push({
      ruleId: "SBL-OLDER-SCANNER",
      level: "note",
      message: {
        text: olderScanner ? OLDER_SCANNER_WITHHELD_NOTICE_V3 : OLDER_SCANNER_CONSENT_TYPING_WITHHELD_NOTICE_V3
      },
      partialFingerprints: makeFingerprint(
        "SBL-OLDER-SCANNER",
        `${report.canonicalDomain}:${report.provenance.scannerVersion}`
      ),
      locations: makeLocation(artifactUri),
      properties: {
        scannerVersion: report.provenance.scannerVersion
      }
    });
  }

  const all = policy?.scope === "all";
  const visits = all ? [report.leadArm, ...report.comparisonArms] : [report.leadArm];
  for (const [index, arm] of visits.entries()) {
    const { armId } = arm;
    const items = visitResults(report, arm, artifactUri);
    applyPolicy(items, policy, armId, report.canonicalDomain, artifactUri, arm);
    if (all) {
      for (const result of items) {
        result.properties = { ...result.properties, armId, armIndex: index };
        result.message.text = `[${armId}] ${result.message.text}`;
        if (index) {
          const hash = result.partialFingerprints.primaryLocationLineHash;
          result.partialFingerprints = makeFingerprint(result.ruleId, `${armId}:${hash}:0`);
        }
      }
    }
    results.push(...items);
  }
  if (all) {
    const seen = new Set(visits.map(arm => arm.armId));
    for (const { armId } of policy.decisions) {
      if (armId === null || seen.has(armId)) continue;
      seen.add(armId);
      const items: SarifResult[] = [];
      applyPolicy(items, policy, armId, report.canonicalDomain, artifactUri);
      for (const result of items) {
        result.properties = { ...result.properties, armId };
        result.message.text = `[${armId}] ${result.message.text}`;
      }
      results.push(...items);
    }
  }
  const baseline = diff ? diffResults(diff, artifactUri) : [];
  applyPolicy(baseline, policy, null, report.canonicalDomain, artifactUri);
  results.push(...baseline);
  return sarifLog(results, report.provenance.scannerVersion, policy, visits, report);
}

// Keep coverage in run metadata, separate from findings and policy decisions.
// Use the public reason dictionary so unrecognized strings stay private.
function incompleteChecks(visits: ScanArmV3[]) {
  return visits.flatMap(({ armId, probes }, armIndex) =>
    probeCoverageNotesV3(probes)
      .filter(note => note.status !== "skipped")
      .map(note => ({ armId, armIndex, ...note }))
  );
}

// A passive payload or socket omission alone says nothing about typing.
// Only the typing probe knows whether the gap affected an outgoing test.
function typingTransmissionGap(arm: ScanArmV3) {
  const probe = arm.probes.keystrokes;
  if (probe.reason === "input-scenario-missing") return probe;
  if (countProbeStatusV3(probe) !== "partial") return;
  const { reason, omittedCount } = probe;
  const gap = { status: "partial", reason, ...(omittedCount !== undefined ? { omittedCount } : {}) };
  if (hasTransmissionWithoutReadbackV3(arm) || INPUT_DISCOVERY_LIMITS.some(limit => limit === reason)) return gap;
  switch (reason) {
    case "typing-search-send-excluded":
    case "typing-dispatch-unconfirmed":
    case "typing-cname-unresolved":
    case "payload-inspection-incomplete":
    case "websocket-cap-reached":
    case "websocket-frame-cap-reached":
      return gap;
  }
}

function visitResults(report: ScanReportV3, arm: ScanArmV3, artifactUri: string): SarifResult[] {
  const results: SarifResult[] = [];
  const targetUri = arm.finalUrl || report.targetUrl;
  const incompleteScroll = arm.loadOutcome === "ok" && hasIncompleteScrollV3(arm);
  const unverifiedDocument = hasUnverifiedDocumentV3(arm);
  const typingGap = typingTransmissionGap(arm);
  const socketGap = arm.conditions.activeInputProbe && arm.keystrokes.fieldsTyped > 0 &&
    arm.probes.websockets.status === "unavailable";
  const beaconGap = arm.probes.beacons.reason === "beacon-decoding-incomplete" ||
    arm.probes.beacons.reason === "beacon-evidence-invalid";
  const network = arm.probes.network;
  const invalidLoad = hasInconsistentLoadV3(arm);
  const partyConflict = !isPreV34ScannerVersionV3(report.provenance.scannerVersion) && !!networkPartyIssueV3(arm);
  if (invalidLoad || partyConflict || arm.loadOutcome !== "ok" || !isCompleteProbeV3(network) || incompleteScroll || unverifiedDocument || typingGap || socketGap || beaconGap) {
    const gaps = [];
    if (partyConflict) gaps.push("the first-party and third-party labels conflict");
    if (invalidLoad) {
      gaps.push("the HTTP status conflicts with the visit outcome");
    } else if (arm.loadOutcome !== "ok") {
      gaps.push(`${formatLoadOutcomeV3(arm.loadOutcome)}${arm.httpStatus !== null ? ` (HTTP ${arm.httpStatus})` : ""}`);
    } else if (!isCompleteProbeV3(network)) {
      const status = network.status === "complete" ? "incomplete" : network.status;
      const detail = network.reason ? formatProbeReasonV3(network.reason)
        : network.omittedCount ? `${network.omittedCount} omitted` : null;
      gaps.push(`network capture was ${status}${detail ? ` (${detail})` : ""}`);
    }
    if (unverifiedDocument) gaps.push("the observations could not be tied to one document");
    if (incompleteScroll) gaps.push("the scroll check did not finish");
    if (typingGap) gaps.push(`the typing test was ${typingGap.status} because ${formatProbeReasonV3(typingGap.reason)}`);
    if (socketGap) gaps.push("WebSocket evidence was unavailable during the typing test");
    if (beaconGap) gaps.push(formatProbeReasonV3(arm.probes.beacons.reason));
    results.push({
      ruleId: "SBL-INCOMPLETE-SCAN",
      level: "warning",
      message: {
        text: `Visit evidence for ${report.canonicalDomain} is incomplete (${gaps.join(", ")}).`
      },
      partialFingerprints: makeFingerprint("SBL-INCOMPLETE-SCAN", `${report.canonicalDomain}:${arm.loadOutcome}:${arm.probes.network.status}`),
      locations: makeLocation(artifactUri),
      properties: {
        loadOutcome: arm.loadOutcome,
        httpStatus: arm.httpStatus,
        ...(partyConflict ? { partyConflict } : {}),
        networkProbe: arm.probes.network,
        ...(beaconGap ? { beaconsProbe: arm.probes.beacons } : {}),
        ...(socketGap ? { websocketsProbe: arm.probes.websockets } : {}),
        ...(typingGap ? { keystrokesProbe: typingGap } : {})
      }
    });
  }

  for (const leak of arm.keystrokes.leaks) {
    const evidence = [leak, ...(leak.additionalMatches ?? [])].map(m => `${typingTransportLabelV3(m.transport)} (${m.encoding})`).join(", ");
    results.push({
      ruleId: "SBL-KEYSTROKE-EXFIL",
      level: "error",
      message: {
        text: `The typing test recorded typed input sent before submission to ${leak.cnameTarget ?? leak.domain} via ${evidence}.`
      },
      partialFingerprints: makeFingerprint("SBL-KEYSTROKE-EXFIL", `${report.canonicalDomain}:${leak.domain}:${leak.transport}`),
      locations: makeLocation(artifactUri),
      properties: {
        targetUrl: targetUri,
        domain: leak.domain,
        cnameTarget: leak.cnameTarget ?? null,
        transport: leak.transport,
        encoding: leak.encoding,
        ...(leak.additionalMatches ? { additionalMatches: leak.additionalMatches } : {}),
        phase: leak.phase
      }
    });
  }

  const trackingCnameCloaks = filterTrackingCnameCloaksV3(
    arm.cnameCloaks,
    reportSiteDomainV3(report, arm)
  );
  for (const cloak of trackingCnameCloaks) {
    results.push({
      ruleId: "SBL-CNAME-CLOAK",
      level: "warning",
      message: {
        text: `First-party host ${cloak.host} resolves via CNAME to ${cloak.entity.entity} (${cloak.targetDomain}) ` +
          (cloak.requestCount === 0 ? "for WebSocket traffic." : `across ${cloak.requestCount} requests.`)
      },
      partialFingerprints: makeFingerprint("SBL-CNAME-CLOAK", `${report.canonicalDomain}:${cloak.host}:${cloak.targetDomain}`),
      locations: makeLocation(artifactUri),
      properties: {
        host: cloak.host,
        cnameChain: cloak.cnameChain,
        entity: cloak.entity.entity,
        parentOrg: cloak.entity.parentOrg
      }
    });
  }

  for (const beacon of arm.beacons) {
    const { platform, product } = beaconDisplayNamesV3(beacon);
    if (isServerSideTaggingBeaconV3(beacon)) {
      results.push({
        ruleId: "SBL-SGTM-ENDPOINT",
        level: "warning",
        message: {
          text: `${beacon.requests} ${beacon.requests === 1 ? "request" : "requests"} to first-party host ${beacon.endpointHost} matched the ${product}.`
        },
        partialFingerprints: makeFingerprint("SBL-SGTM-ENDPOINT", `${report.canonicalDomain}:${beacon.platform}:${beacon.endpointHost}`),
        locations: makeLocation(artifactUri),
        properties: { platform, events: beacon.events }
      });
    }
    const contactIds = getContactIdentifierCategoriesV3(beacon.identifierCategories);
    if (contactIds.length > 0) {
      results.push({
        ruleId: "SBL-BEACON-PII",
        level: "error",
        message: {
          text: `${platform} beacon at ${beacon.endpointHost} includes personal-identifier fields: ${contactIds.join(", ")}.`
        },
        partialFingerprints: makeFingerprint("SBL-BEACON-PII", `${report.canonicalDomain}:${beacon.platform}:${beacon.endpointHost}:${contactIds.join(",")}`),
        locations: makeLocation(artifactUri),
        properties: {
          platform,
          identifierCategories: contactIds
        }
      });
    }
  }

  for (const fp of arm.fingerprinting) {
    if (fp.kind === "document-cookie-writes") continue;
    const { activity, limitation, realms, scriptDomains } = describeFingerprintEvidenceV3(fp, report.provenance.scannerVersion);
    const context = limitation ? `. ${limitation}` :
      ` in ${realms.join(", ")}${scriptDomains.length ? ` (script domains ${scriptDomains.join(", ")})` : ""}.`;
    const lines = [`Observed ${fp.kind} signal (${activity.join(", ")})${context}`];
    if (fp.kind === "canvas" && isPreV333ScannerVersionV3(report.provenance.scannerVersion)) lines.push(EARLIER_CANVAS_LIMIT);
    if (scriptDomains.length) lines.push(SCRIPT_NAME_LIMIT_V3);
    if (scriptDomains.length && (fp.kind === "canvas-font" || fp.count > 1)) lines.push(FINGERPRINT_COUNT_SCOPE_V3);
    if (countProbeStatusV3(arm.probes.fingerprinting) !== "complete") lines.push("Counts and script lists may be incomplete.");
    results.push({
      ruleId: "SBL-FINGERPRINTING",
      level: isElevatedFingerprintDetectionV3(fp) ? "warning" : "note",
      message: { text: lines.join(" ") },
      partialFingerprints: makeFingerprint("SBL-FINGERPRINTING", `${report.canonicalDomain}:${fp.kind}`),
      locations: makeLocation(artifactUri),
      properties: { kind: fp.kind, realms, apis: fp.apis, scriptDomains }
    });
  }

  // Use the public reader's recomputed coverage checks, including truncation.
  const highlights = arm === report.leadArm ? report.highlights : buildReportHighlightsV3(arm, report.canonicalDomain, undefined, report.provenance.engineVersions.entityCatalogDigest);
  if (arm.policy && highlights.some(({ id }) => id === "policy-unmentioned-entities")) {
    results.push({
      ruleId: "SBL-POLICY-GAP",
      level: "note",
      message: {
        text: `These tracking names were not found in the page that was read (${arm.policy.url}): ${arm.policy.unmentionedEntities.slice(0, 8).join(", ")}. The policy may use a different name or describe a category of services.`
      },
      partialFingerprints: makeFingerprint("SBL-POLICY-GAP", `${report.canonicalDomain}:${arm.policy.url}`),
      locations: makeLocation(artifactUri),
      properties: { policyUrl: arm.policy.url, unmentionedEntities: arm.policy.unmentionedEntities }
    });
  }

  return results;
}

function buildInsufficientEvidenceSarifResults(
  diff: TemporalReportDiffV3,
  artifactUri: string
): SarifResult[] {
  if (diff.comparability.status === "comparable") return [];
  if (diff.comparability.reasons.length > 0) {
    return [
      {
        ruleId: "SBL-DIFF-INSUFFICIENT-EVIDENCE",
        level: "warning",
        message: {
          text: `Insufficient evidence to compare baseline ${diff.previousReportId} and current ${diff.currentReportId}: ${diff.comparability.reasons.join(" ")}`
        },
        partialFingerprints: makeFingerprint(
          "SBL-DIFF-INSUFFICIENT-EVIDENCE",
          `${diff.canonicalDomain}:global:${diff.comparability.status}`
        ),
        locations: makeLocation(artifactUri),
        properties: {
          comparabilityStatus: diff.comparability.status,
          reasons: diff.comparability.reasons,
          previousReportId: diff.previousReportId,
          currentReportId: diff.currentReportId
        }
      }
    ];
  }
  return diff.comparability.insufficientEvidence.map((item) => ({
    ruleId: "SBL-DIFF-INSUFFICIENT-EVIDENCE",
    level: "warning",
    message: {
      text: `[${item.family}] ${item.reason}`
    },
    partialFingerprints: makeFingerprint(
      "SBL-DIFF-INSUFFICIENT-EVIDENCE",
      `${diff.canonicalDomain}:${item.family}`
    ),
    locations: makeLocation(artifactUri),
    properties: {
      comparabilityStatus: diff.comparability.status,
      family: item.family,
      previousReportId: diff.previousReportId,
      currentReportId: diff.currentReportId
    }
  }));
}

/** Export a standalone `TemporalReportDiffV3` as SARIF 2.1.0 JSON. */
export function diffToSarifV3(
  diff: TemporalReportDiffV3,
  artifactUri = "sbl-diff.v3.json",
  policy?: PolicyGateEvaluationV3
): SarifLogV210 {
  const results = diffResults(diff, artifactUri);
  applyPolicy(results, policy, null, diff.canonicalDomain, artifactUri);
  return sarifLog(results, SCANNER_V3_VERSION, policy);
}

function diffResults(diff: TemporalReportDiffV3, artifactUri: string): SarifResult[] {
  const results: SarifResult[] = diff.regressions.map((reg) => {
    return {
      ruleId: "SBL-REGRESSION",
      level: reg.severity === "critical" || reg.severity === "high" ? "error" : "warning",
      message: { text: [reg.title + ".", reg.detail, ...diff.comparability.notes].filter(Boolean).join(" ") },
      partialFingerprints: makeFingerprint("SBL-REGRESSION", `${diff.canonicalDomain}:${reg.kind}`),
      locations: makeLocation(artifactUri),
      properties: {
        kind: reg.kind,
        comparisonBasis: diff.comparability.basis,
        severity: reg.severity,
        previousReportId: diff.previousReportId,
        currentReportId: diff.currentReportId
      }
    };
  });

  return results.concat(buildInsufficientEvidenceSarifResults(diff, artifactUri));
}

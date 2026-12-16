/**
 * SARIF 2.1.0 exporter for Site Behavior Lab v3 reports & regression diffs.
 *
 * Enables GitHub Code Scanning / Security tab integration in CI pipelines
 * without any external dependencies.
 */

import { sha256Hex } from "../../sha256";
import { toPublicScanReportV3 } from "../public-report";
import type { TemporalReportDiffV3 } from "../runtime/watch-diff";
import { SCANNER_V3_VERSION } from "../scanner/version";
import {
  beaconDisplayNamesV3,
  filterTrackingCnameCloaksV3,
  formatLoadOutcomeV3,
  formatProbeReasonV3,
  getContactIdentifierCategoriesV3,
  hasIncompleteScrollV3,
  hasUnverifiedDocumentV3,
  inferFirstPartySiteDomainV3,
  isPreV31ScannerVersionV3,
  isServerSideTaggingBeaconV3,
  isSingleWebgpuProbeOnlyV3,
  isTypingTestWithheldV3,
  OLDER_SCANNER_CONSENT_TYPING_WITHHELD_NOTICE_V3,
  OLDER_SCANNER_WITHHELD_NOTICE_V3,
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
  properties?: Record<string, unknown>;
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
    shortDescription: { text: "First-party analytics request pattern observed" },
    fullDescription: { text: "A request to a first-party host matched an analytics or conversion beacon format. The browser cannot establish what happens on the server." },
    help: { text: "Check the request fields and the host configuration to determine how the site handles these events." },
    defaultConfiguration: { level: "warning" },
    properties: { tags: ["privacy", "analytics"] }
  },
  "SBL-BEACON-PII": {
    id: "SBL-BEACON-PII",
    name: "BeaconPersonalIdentifiers",
    shortDescription: { text: "Tracking beacon transmits personal-identifier contact parameters" },
    fullDescription: { text: "A decoded tracking beacon included populated contact-data parameters (such as email, phone, name, or street address)." },
    help: { text: "Strip personal contact data from tracking requests or ensure explicit prior user consent." },
    defaultConfiguration: { level: "error" },
    properties: { tags: ["privacy", "pii", "beacons"] }
  },
  "SBL-FINGERPRINTING": {
    id: "SBL-FINGERPRINTING",
    name: "FingerprintingOrDomReplay",
    shortDescription: { text: "Browser fingerprinting or DOM-wide session replay observed" },
    fullDescription: { text: "High-entropy browser fingerprinting APIs or root-level DOM mutation replay were observed during page load." },
    help: { text: "Review third-party scripts invoking canvas/WebGL/audio/WebGPU/font/client-hint fingerprinting APIs." },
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
  "SBL-INCOMPLETE-SCAN": {
    id: "SBL-INCOMPLETE-SCAN",
    name: "IncompleteScanCoverage",
    shortDescription: { text: "Incomplete page load, scrolling or network capture" },
    fullDescription: {
      text: "The page did not load normally, a requested scroll did not finish or network capture was incomplete. Missing observations cannot establish a clean result."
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
  return [{ physicalLocation: { artifactLocation: { uri: artifactUri }, region: { startLine: 1 } } }];
}

function makeFingerprint(ruleId: string, key: string): { primaryLocationLineHash: string } {
  return { primaryLocationLineHash: sha256Hex(`${ruleId}:${key}`).slice(0, 32) };
}

/** Export a single `ScanReportV3` (and optional `TemporalReportDiffV3`) as SARIF 2.1.0 JSON. */
export function reportToSarifV3(
  rawReport: ScanReportV3,
  diff?: TemporalReportDiffV3 | null,
  artifactUri = "sbl-report.v3.json"
): SarifLogV210 {
  const olderScanner = isPreV31ScannerVersionV3(rawReport.provenance.scannerVersion);
  // From sbl-v3.1.0 to before sbl-v3.2.0 the typing test alone of the checks
  // SARIF reports is withheld.
  const typingWithheld = isTypingTestWithheldV3(rawReport.provenance.scannerVersion);
  const report = toPublicScanReportV3(rawReport, "display");
  const results: SarifResult[] = [];
  const usedRuleIds = new Set<string>();
  const arm = report.leadArm;
  const targetUri = report.finalUrl || report.targetUrl;

  if (olderScanner || typingWithheld) {
    usedRuleIds.add("SBL-OLDER-SCANNER");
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

  const incompleteScroll = arm.loadOutcome === "ok" && hasIncompleteScrollV3(arm);
  const unverifiedDocument = hasUnverifiedDocumentV3(arm);
  const unconfirmedTyping = arm.probes.keystrokes.reason === "typing-dispatch-unconfirmed" ||
    arm.probes.keystrokes.reason === "typing-cname-unresolved";
  if (arm.loadOutcome !== "ok" || arm.probes.network.status !== "complete" || incompleteScroll || unverifiedDocument || unconfirmedTyping) {
    usedRuleIds.add("SBL-INCOMPLETE-SCAN");
    const gaps = [];
    if (arm.loadOutcome !== "ok") {
      gaps.push(`${formatLoadOutcomeV3(arm.loadOutcome)}${arm.httpStatus !== null ? ` (HTTP ${arm.httpStatus})` : ""}`);
    } else if (arm.probes.network.status !== "complete") {
      gaps.push(`network capture was ${arm.probes.network.status}${arm.probes.network.reason ? ` (${formatProbeReasonV3(arm.probes.network.reason)})` : ""}`);
    }
    if (unverifiedDocument) gaps.push("the observations could not be tied to one document");
    if (incompleteScroll) gaps.push("the scroll check did not finish");
    if (unconfirmedTyping) gaps.push(formatProbeReasonV3(arm.probes.keystrokes.reason));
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
        networkProbe: arm.probes.network
      }
    });
  }

  for (const leak of arm.keystrokes.leaks) {
    usedRuleIds.add("SBL-KEYSTROKE-EXFIL");
    const evidence = [leak, ...(leak.additionalMatches ?? [])].map(m => `${m.transport} (${m.encoding})`).join(", ");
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
    inferFirstPartySiteDomainV3({ canonicalDomain: report.canonicalDomain, finalUrl: arm.finalUrl })
  );
  for (const cloak of trackingCnameCloaks) {
    usedRuleIds.add("SBL-CNAME-CLOAK");
    results.push({
      ruleId: "SBL-CNAME-CLOAK",
      level: "warning",
      message: {
        text: `First-party host ${cloak.host} resolves via CNAME to ${cloak.entity.entity} (${cloak.targetDomain}) across ${cloak.requestCount} requests.`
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
      usedRuleIds.add("SBL-SGTM-ENDPOINT");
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
      usedRuleIds.add("SBL-BEACON-PII");
      results.push({
        ruleId: "SBL-BEACON-PII",
        level: "error",
        message: {
          text: `${platform} beacon at ${beacon.endpointHost} includes personal-identifier fields: ${contactIds.join(", ")}.`
        },
        partialFingerprints: makeFingerprint("SBL-BEACON-PII", `${report.canonicalDomain}:${beacon.platform}:${contactIds.join(",")}`),
        locations: makeLocation(artifactUri),
        properties: {
          platform,
          identifierCategories: contactIds
        }
      });
    }
  }

  const HIGH_ENTROPY_FP = new Set(["canvas", "webgl", "audio", "webgpu", "mutation-observer-replay"]);
  for (const fp of arm.fingerprinting) {
    if (fp.kind === "document-cookie-writes") continue;
    usedRuleIds.add("SBL-FINGERPRINTING");
    results.push({
      ruleId: "SBL-FINGERPRINTING",
      level: HIGH_ENTROPY_FP.has(fp.kind) && !isSingleWebgpuProbeOnlyV3(fp) ? "warning" : "note",
      message: {
        text: `Observed ${fp.kind} signal (${fp.count} calls) across realms: ${fp.realms.join(", ")}${fp.scriptDomains.length > 0 ? ` (scripts: ${fp.scriptDomains.join(", ")})` : ""}.`
      },
      partialFingerprints: makeFingerprint("SBL-FINGERPRINTING", `${report.canonicalDomain}:${fp.kind}`),
      locations: makeLocation(artifactUri),
      properties: { kind: fp.kind, realms: fp.realms, apis: fp.apis, scriptDomains: fp.scriptDomains }
    });
  }

  // Use the public reader's recomputed coverage checks, including truncation.
  if (arm.policy && report.highlights.some(({ id }) => id === "policy-unmentioned-entities")) {
    usedRuleIds.add("SBL-POLICY-GAP");
    results.push({
      ruleId: "SBL-POLICY-GAP",
      level: "note",
      message: {
        text: `These tracking names were not found in the page that was read (${arm.policy.url}): ${arm.policy.unmentionedEntities.slice(0, 8).join(", ")}.`
      },
      partialFingerprints: makeFingerprint("SBL-POLICY-GAP", `${report.canonicalDomain}:${arm.policy.url}`),
      locations: makeLocation(artifactUri),
      properties: { policyUrl: arm.policy.url, unmentionedEntities: arm.policy.unmentionedEntities }
    });
  }

  if (diff) {
    for (const reg of diff.regressions) {
      usedRuleIds.add("SBL-REGRESSION");
      results.push({
        ruleId: "SBL-REGRESSION",
        level: reg.severity === "critical" || reg.severity === "high" ? "error" : "warning",
        message: { text: `${reg.title}. ${reg.detail}` },
        partialFingerprints: makeFingerprint("SBL-REGRESSION", `${report.canonicalDomain}:${reg.kind}`),
        locations: makeLocation(artifactUri),
        properties: {
          kind: reg.kind,
          severity: reg.severity,
          previousReportId: diff.previousReportId,
          currentReportId: diff.currentReportId
        }
      });
    }
    for (const item of buildInsufficientEvidenceSarifResults(diff, artifactUri)) {
      usedRuleIds.add("SBL-DIFF-INSUFFICIENT-EVIDENCE");
      results.push(item);
    }
  }

  return {
    $schema: SARIF_SCHEMA,
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "Site Behavior Lab",
            version: report.provenance.scannerVersion,
            informationUri: "https://sitebehavior.org",
            rules: [...usedRuleIds].map((id) => RULES[id])
          }
        },
        results
      }
    ]
  };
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
export function diffToSarifV3(diff: TemporalReportDiffV3, artifactUri = "sbl-diff.v3.json"): SarifLogV210 {
  const usedRuleIds = new Set<string>();
  const results: SarifResult[] = diff.regressions.map((reg) => {
    usedRuleIds.add("SBL-REGRESSION");
    return {
      ruleId: "SBL-REGRESSION",
      level: reg.severity === "critical" || reg.severity === "high" ? "error" : "warning",
      message: { text: `${reg.title}. ${reg.detail}` },
      partialFingerprints: makeFingerprint("SBL-REGRESSION", `${diff.canonicalDomain}:${reg.kind}`),
      locations: makeLocation(artifactUri),
      properties: {
        kind: reg.kind,
        severity: reg.severity,
        previousReportId: diff.previousReportId,
        currentReportId: diff.currentReportId
      }
    };
  });

  for (const item of buildInsufficientEvidenceSarifResults(diff, artifactUri)) {
    usedRuleIds.add("SBL-DIFF-INSUFFICIENT-EVIDENCE");
    results.push(item);
  }

  return {
    $schema: SARIF_SCHEMA,
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "Site Behavior Lab",
            version: SCANNER_V3_VERSION,
            informationUri: "https://sitebehavior.org",
            rules: [...usedRuleIds].map((id) => RULES[id])
          }
        },
        results
      }
    ]
  };
}

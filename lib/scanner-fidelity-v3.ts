// Live v3 smoke only. Historical A/A runs have a different wire, producer
// identity and counting rules. Their readers stay in scanner-fidelity-invariants.
import { isDeepStrictEqual } from "node:util";
import { adblockListMeta } from "./adblock-engine";
import { publicReportDigest } from "./canonical-json";
import { fetchBytesResponseWithPolicy, fetchJsonResponseWithPolicy } from "./client-fetch-policy";
import { partyKey } from "./domain-utils";
import { NODE_ADBLOCK_ENGINE_VERSION, NODE_PLAYWRIGHT_VERSION } from "./legacy-methodology";
import { BROWSER_V3_SCAN_RESPONSE_MAX_BYTES } from "./report-resource-limits";
import { ScanRequestError } from "./scan-client-orchestration";
import { submitV3RuntimeScan } from "./v3/client-scan";
import { LIVE_SCAN_CONTRACT_V3 } from "./v3/live-contract";
import { GLOBAL_ENTITY_CATALOG_V3_STATS } from "./v3/entity-catalog";
import { toPublicScanReportV3 } from "./v3/public-report";
import { assertNoUnredactedSecretsV3, redactUrlV3 } from "./v3/redaction";
import { V3_ARM_DEADLINE_MS } from "./v3/scanner/arm-deadline";
import { buildArmSummaryV3, buildComparisonDeltaV3, canCompareArmsV3 } from "./v3/scanner/summary";
import { inferFirstPartySiteDomainV3 } from "./v3/cname-hosts";
import {
  formatLoadOutcomeV3,
  hasIncompleteScrollV3,
  hasUnverifiedDocumentV3,
  type ArmConditionsV3,
  type ScanArmV3,
  type ScanDeviceV3,
  type ScanReportV3
} from "./v3/schema";
import { V3_REPORT_ID_RE } from "./v3/storage/blob-store";

// A new scanner version must be checked against these invariants before its
// answers can qualify. The positive tests use the actual producer version.
const FIDELITY_SCANNER_VERSION = "sbl-v3.33.0";
const VISIT_PHASES = ["passive-load", "consent-choice", "scroll-interaction", "active-input", "policy-check"];

type Options = {
  origin: string;
  url: string;
  expectedBuildCommit: string;
  mode: "single" | "gpc" | "shields";
  /** Controlled input fixtures can explicitly exercise this separate protocol. */
  activeInputProbe?: boolean;
  device: ScanDeviceV3;
  fetchImpl?: typeof fetch;
};

function expectedCanonicalDomain(finalUrl: string, target: string): string {
  // A failed navigation can leave the browser on an internal error URL.
  // Successful cross-site redirects, however, move the first-party boundary.
  for (const candidate of [finalUrl, target]) {
    if (!URL.canParse(candidate)) continue;
    const { protocol, hostname } = new URL(candidate);
    if (protocol !== "http:" && protocol !== "https:") continue;
    const key = partyKey(hostname);
    if (key.includes(".") && /^[a-z0-9][a-z0-9.-]{0,251}[a-z0-9]$/.test(key)) return key;
  }
  return new URL(target).hostname;
}

function checkArm(arm: ScanArmV3, canonicalDomain: string, elapsed: number, failures: string[], censored: Set<string>) {
  const { probes, summary } = arm;
  const fail = (message: string) => failures.push(`${arm.armId} ${message}`);
  if (arm.consent.mode !== arm.conditions.consentMode) fail("consent mode contradicts the requested action");
  if (arm.httpStatus !== null && (!Number.isInteger(arm.httpStatus) || arm.httpStatus < 100 || arm.httpStatus > 999)) {
    fail("invalid HTTP status");
  }
  const passive = arm.phases[0];
  if (arm.loadOutcome === "ok" && (
    passive?.name !== "passive-load" || passive.status !== "completed" || (arm.httpStatus !== null && arm.httpStatus >= 400)
  )) fail("successful load lacks a completed passive visit");
  if (arm.loadOutcome === "ok") {
    if (hasIncompleteScrollV3(arm)) censored.add("scroll");
    if (hasUnverifiedDocumentV3(arm)) censored.add("document");
    if (!isDeepStrictEqual(arm.phases.map((phase) => phase.name), VISIT_PHASES)) fail("invalid visit phase sequence");
    const complete = new Set(arm.phases.filter((phase) => phase.status === "completed").map((phase) => phase.name));
    for (const [name, phase] of [["consent", "consent-choice"], ["keystrokes", "active-input"], ["policy", "policy-check"]] as const) {
      if (probes[name].status === "complete" && !complete.has(phase)) fail(`${name} claims complete coverage for an incomplete phase`);
    }
    if (probes.network.status === "complete" && arm.network.length === 0) fail("successful visit has no network observations");
  }
  if (probes.network.status === "unavailable" || probes.network.status === "skipped") fail("network capture did not run");
  if (!probes.adblockLists || probes.adblockLists.status !== (arm.loadOutcome === "ok" ? "complete" : "partial")) {
    fail("missing or inconsistent filter list coverage");
  }
  if (arm.phases.some(({ startedAtMs, endedAtMs }) => endedAtMs < startedAtMs || endedAtMs > arm.durationMs)) {
    fail("phase duration contradicts the visit duration");
  }
  // The whole scan can shorten a late arm's budget. Even then the *request*
  // must have run for at least one arm budget to claim an arm deadline.
  if (elapsed < V3_ARM_DEADLINE_MS && Object.values(probes).some((p) => p.reason === "arm-deadline-exceeded")) {
    fail("reported an arm deadline before its budget elapsed");
  }
  if (probes.network.reason === "request-cap-reached" && !probes.network.omittedCount) {
    fail("request cap reported without omitted requests");
  }
  if (probes.network.omittedCount && probes.network.reason !== "request-cap-reached") {
    fail("network omission count lacks a visit-local request cap");
  }
  for (const [name, coverage] of Object.entries(probes)) {
    const { status, reason, omittedCount } = coverage;
    if (status === "complete") {
      if (arm.loadOutcome !== "ok" || reason || omittedCount) fail(`${name} incorrectly marked complete`);
    } else {
      if (typeof reason !== "string" || !reason.trim()) fail(`${name} has no coverage reason`);
      if (reason === "request-cap-reached") {
        // Redirect payload candidates for the typing test have their own
        // ceiling. They can overflow while every network row is retained.
        const typingLoss = name === "keystrokes" && arm.keystrokes.fieldsTyped > 0 && (omittedCount ?? 0) > 0;
        const networkLoss = ["network", "beacons", "cname", "keystrokes"].includes(name) && probes.network.reason === reason;
        if (status !== "partial" || (!typingLoss && !networkLoss)) fail(`${name} unsupported request cap`);
      }
      const disabled = (name === "policy" && !arm.conditions.policyCheck) ||
        (name === "keystrokes" && !arm.conditions.activeInputProbe);
      if (reason === "probe-disabled" && !disabled) fail(`${name} unexpectedly disabled`);
      if (status !== "skipped") censored.add(name);
    }
    if (omittedCount !== undefined && (!Number.isSafeInteger(omittedCount) || omittedCount < 0)) {
      fail(`${name} invalid omitted count`);
    }
  }
  if (probes.network.status !== "complete") {
    for (const name of ["beacons", "cname", "keystrokes"] as const) {
      if (probes[name].status === "complete") fail(`${name} claims complete coverage despite network loss`);
    }
  }
  if (!arm.conditions.activeInputProbe && arm.loadOutcome === "ok" &&
      (probes.keystrokes.status !== "skipped" || probes.keystrokes.reason !== "probe-disabled" ||
        arm.keystrokes.fieldsTyped || arm.keystrokes.leaks.length)) fail("typing was not disabled");
  if (probes.keystrokes.status === "complete" && arm.keystrokes.fieldsTyped === 0) fail("typing test never exercised");
  if (probes.policy.status === "complete" && (!arm.policy || arm.policy.truncated || !arm.conditions.policyCheck)) {
    fail("policy incorrectly marked complete");
  }
  if (summary.trackingRequests > summary.thirdPartyRequests || summary.thirdPartyRequests > summary.totalRequests) {
    fail("inconsistent request counts");
  }
  const firstPartyDomain = inferFirstPartySiteDomainV3({ canonicalDomain, finalUrl: arm.finalUrl });
  if (!isDeepStrictEqual(summary, buildArmSummaryV3({ ...arm, firstPartyDomain }))) {
    fail("summary disagrees with recorded observations");
  }
}

function checkReport(report: ScanReportV3, options: Options, started: number) {
  const failures: string[] = [];
  const censored = new Set<string>();
  const { leadArm, comparisonArms, canonicalDomain, provenance } = report;
  const { mode, device } = options;
  const engines = provenance.engineVersions;
  if (
    provenance.buildCommit !== options.expectedBuildCommit || provenance.acquisition !== "live-api" ||
    provenance.scannerVersion !== FIDELITY_SCANNER_VERSION ||
    engines.filterListsDigest !== adblockListMeta()?.manifestDigest ||
    engines.entityCatalogDigest !== GLOBAL_ENTITY_CATALOG_V3_STATS.digest ||
    engines.adblockRust !== NODE_ADBLOCK_ENGINE_VERSION || engines.playwright !== NODE_PLAYWRIGHT_VERSION ||
    !engines.chromium.trim() || !provenance.egressRegion.trim() || !provenance.locale.trim() || !provenance.timezone.trim()
  ) failures.push("missing or mismatched live producer provenance");
  const scannedAt = Date.parse(report.scannedAt);
  const completed = Date.now();
  if (scannedAt < started - 60_000 || scannedAt > completed + 60_000) failures.push("scan time outside request window");
  if (report.targetUrl !== redactUrlV3(options.url) || report.finalUrl !== leadArm.finalUrl) failures.push("URL mismatch");
  if (canonicalDomain !== expectedCanonicalDomain(leadArm.finalUrl, options.url)) failures.push("canonical domain mismatch");
  const expected: ArmConditionsV3 = {
    device, gpcEnabled: false, shieldsMode: "off", consentMode: "observe",
    scrollCheck: true, activeInputProbe: options.activeInputProbe === true, policyCheck: true
  };
  if (leadArm.armId !== "baseline" || !isDeepStrictEqual(leadArm.conditions, expected)) failures.push("wrong baseline");
  const variant = comparisonArms[0];
  const deltas = [];
  if (comparisonArms.length !== (mode === "single" ? 0 : 1)) failures.push("wrong number of comparison arms");
  if (variant && mode !== "single") {
    const axis = mode === "shields" ? "shields-standard" : "gpc";
    const conditions: ArmConditionsV3 = {
      ...expected, policyCheck: false, gpcEnabled: mode === "gpc",
      shieldsMode: mode === "shields" ? "standard" : "off"
    };
    if (variant.armId !== (mode === "gpc" ? "gpc-enabled" : axis) || !isDeepStrictEqual(variant.conditions, conditions)) {
      failures.push("wrong comparison conditions");
    }
    if (canCompareArmsV3(leadArm, variant, axis)) deltas.push(buildComparisonDeltaV3(leadArm, variant, axis, canonicalDomain));
  }
  if (!isDeepStrictEqual(report.comparisons, deltas)) failures.push("missing, unsupported or incorrect comparison delta");
  const arms = [leadArm, ...comparisonArms];
  for (const arm of arms) checkArm(arm, canonicalDomain, completed - started, failures, censored);
  assertNoUnredactedSecretsV3(report);
  // Project back to wire JSON so absent optional fields compare as absent.
  if (!isDeepStrictEqual(report, JSON.parse(JSON.stringify(toPublicScanReportV3(report))))) {
    failures.push("inconsistent public projection or highlights");
  }
  return {
    failures,
    censored: [...censored].sort(),
    observation: {
      reportId: report.reportId,
      producerDigest: publicReportDigest(provenance),
      loadOutcomes: arms.map(arm => arm.loadOutcome),
      // A repeatable visit requires the same opportunity to trigger requests.
      requestComplete: arms.every((arm) =>
        arm.loadOutcome === "ok" && arm.probes.network.status === "complete" &&
        !hasIncompleteScrollV3(arm) && !hasUnverifiedDocumentV3(arm)
      )
    }
  };
}

/** Bind the driver to the expected deployment before it schedules any visits. */
export async function checkFidelityScannerV3(origin: string, expected: string, fetchImpl = fetch) {
  const { payload } = await fetchJsonResponseWithPolicy(origin + "/api/health", {
    cache: "no-store", redirect: "error", credentials: "omit"
  }, {
    label: "Fidelity scanner health", maxBytes: 64 * 1024, operationTimeoutMs: 10_000, fetchImpl,
    acceptResponse: response => response.status === 200
  });
  if (!payload || typeof payload !== "object" ||
      !("deployment" in payload) || payload.deployment !== expected || !/^[a-f0-9]{40}$/.test(expected) ||
      !("ok" in payload) || payload.ok !== true || !("scansAvailable" in payload) || payload.scansAvailable !== true ||
      !("liveScan" in payload) || !isDeepStrictEqual(payload.liveScan, LIVE_SCAN_CONTRACT_V3)) {
    throw new Error("Scanner deployment, readiness or live scan contract mismatch. No visits started.");
  }
}

/** Exercise the same bounded submission and schema validator as the public UI. */
export async function scanFidelityV3(options: Options) {
  const { url, mode, device, origin, fetchImpl = fetch } = options;
  const started = Date.now();
  let result;
  try {
    result = await submitV3RuntimeScan({
      targetUrl: url,
      form: {
        device, region: "auto", gpcEnabled: false, accessKey: "",
        compareGpc: mode === "gpc", compareShields: mode === "shields", shieldsStrength: "standard",
        activeInputProbe: options.activeInputProbe === true
      },
      gpcComparisonEnabled: true, shieldsComparisonEnabled: true,
      scannerRequiresAccessKey: false, turnstileRequired: false, turnstileToken: "",
      resolveApiUrl: (path) => origin + path,
      fetcher: fetchImpl
    });
  } catch (error) {
    if (error instanceof ScanRequestError) {
      return { kind: "rejected" as const, cause: error.failureCause, reason: error.message };
    }
    throw error;
  }
  const { report, reportId } = result;
  // Independently derive the readback destinations from the validated ID.
  const apiPath = `/api/v3/reports/${reportId}`;
  const sharePath = `/v3/reports/${reportId}`;
  if (!V3_REPORT_ID_RE.test(reportId) || reportId !== report.reportId || result.apiPath !== apiPath ||
      result.sharePath !== sharePath || result.pdfPath !== `${apiPath}/pdf`) {
    throw new Error("Scan response paths do not match the report ID.");
  }
  const evaluation = checkReport(report, options, started);
  const init = { cache: "no-store", redirect: "error" } as const;
  const policy = { fetchImpl, maxBytes: BROWSER_V3_SCAN_RESPONSE_MAX_BYTES };
  const saved = await fetchJsonResponseWithPolicy(origin + apiPath, init, { ...policy, label: "Stored v3 report" });
  if (!isDeepStrictEqual(saved.payload, report)) evaluation.failures.push("persisted JSON differs from the scan");
  const directives = saved.response.headers.get("cache-control")?.toLowerCase().split(/\s*,\s*/);
  if (!directives?.includes("private") || !directives.includes("no-store") || directives.includes("public")) {
    evaluation.failures.push("unlisted report lacks private, no-store cache policy");
  }
  const { bytes } = await fetchBytesResponseWithPolicy(origin + sharePath, init, { ...policy, label: "Report page" });
  const html = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const arm = report.leadArm;
  const count = arm.summary.thirdPartyDomains;
  const partial = arm.probes.network.status === "partial";
  const description = arm.loadOutcome !== "ok" ? formatLoadOutcomeV3(arm.loadOutcome)
    : partial && count === 0 ? "third-party domain count unknown (partial capture)"
    : `${partial ? "at least " : ""}${count} third-party ${count === 1 ? "domain" : "domains"}`;
  const expected = `report for ${report.canonicalDomain}: ${description}`;
  const metadata = html.match(/<meta\b[^>]*\bname="description"[^>]*\bcontent="([^"]*)"/i)?.[1];
  if (!html.includes(reportId) || html.match(/<h1\b[^>]*>([^<]*)<\/h1>/i)?.[1] !== report.canonicalDomain ||
      !(metadata?.includes(expected + ".") || metadata?.includes(expected + ", "))) {
    evaluation.failures.push("rendered report identity, coverage or load outcome mismatch");
  }
  return { kind: "answered" as const, evaluation };
}

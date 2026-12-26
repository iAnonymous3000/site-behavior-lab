/** Browser-only analysis of an existing report. Never use an observed URL
 * as a fetch target, a link, an HTML fragment, or an identifier for a row. */
import { serviceLabelV3 } from "./policy-names";
import archivedFiles from "./archived-v30-files.json";
import { resolveArmComparisonsV3 } from "./scanner/summary";
import { ClientFileTooLargeError, readClientFileArrayBuffer } from "../client-file-policy";
import { parseJsonTextWithPolicy } from "../client-fetch-policy";
import { sha256BytesHex } from "../sha256";
import { BROWSER_V3_SCAN_RESPONSE_MAX_BYTES } from "../report-resource-limits";
import { countProbeStatusV3 } from "./count-format";
import { JOURNEY, LEGACY_JOURNEY, readJourney, type Journey } from "./journey/evidence";
import { isCaseFormat } from "./cases/casebook";
import { EvidenceFileError } from "./cases/file-feedback";
import { SignatureUnavailable } from "./online/signature";
import { FILE_BYTES } from "./online/protocol";
import { openDownload, type Bundle } from "./online/evidence";
import { REPORT_LIMIT } from "./journey/plan";
import { LOCAL_RECORDING, recordedVisit, type ScriptActivity } from "./local-recording";
import { reportSiteDomainV3, toPublicScanReportV3 } from "./public-report";
import { redactScanReportV3, redactUrlV3 } from "./redaction";
import { hasUnconfirmedDeliveryV3, validateReportEvidenceV3 } from "./summary-evidence";
import { AFTER_CHECKS_V3, isConsentClickTimeUnavailableV3, redirectLabelV3, type NetworkRequestV3, type ScanArmV3, type ScanReportV3 } from "./schema";
import { publicDiffV3 } from "./runtime/public-diff";
import { diffScanReportsV3 } from "./runtime/watch-diff";
import { extractThirdPartyRedirectHopsV3 } from "./entity-evidence";

export type InspectionFile = { report: ScanReportV3; sha256: string; activity?: ScriptActivity };
export type JourneyFile = { journey: Journey; sha256: string };
export type InspectionRow = ReturnType<typeof inspectRequests>[number];
export type InspectionFilter = typeof FILTERS[number];
export const FILTERS = [
  "All", "Third party", "Redirects", "Script stack", "Blocked", "Unconfirmed", "No status", "Service worker", "Local permission check",
  "Set-Cookie", "Rejected cookie", "No service label", "Filter match", "Before click sample", "After click sample"
] as const;
export const PHASE_LABELS = {
  "passive-load": "Page load", "consent-choice": "Consent", "scroll-interaction": "Scroll",
  "active-input": "Typing", "policy-check": "Policy"
} as const;

export function phaseLabel(phase: string, arm?: ScanArmV3) {
  if (phase === "active-input" && arm?.conditions.activeInputProbe === false) return AFTER_CHECKS_V3;
  return Object.hasOwn(PHASE_LABELS, phase) ? PHASE_LABELS[phase as keyof typeof PHASE_LABELS] : "Unspecified";
}

export function label(value: unknown, limit = 256): string {
  if (typeof value !== "string") return "";
  const s = value.replace(/[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g, "�");
  return s.length > limit ? s.slice(0, limit) + "…" : s;
}

export function address(value: string) {
  return label(redactUrlV3(value), 512) || "Address unavailable";
}

// Some archived CDP stacks have negative offsets. Accept their script
// observations, but never present a negative offset as a usable location.
const coordinate = (n: number | undefined) => n === undefined || Number.isSafeInteger(n);
const elapsed = (n: number) => Number.isFinite(n) && n >= 0 && n <= Number.MAX_SAFE_INTEGER;
const optionalText = (s: unknown) => s === undefined || typeof s === "string";
const object = (o: unknown) => o !== null && typeof o === "object" && !Array.isArray(o);

function supportedRequest(r: NetworkRequestV3): boolean {
  const start = r.initiator;
  return Number.isSafeInteger(r.id) && r.id > 0 && elapsed(r.startedAtMs) &&
    (r.durationMs === null || elapsed(r.durationMs)) &&
    (r.status === null || (Number.isInteger(r.status) && r.status >= 0 && r.status <= 999)) &&
    typeof r.phase === "string" && Object.hasOwn(PHASE_LABELS, r.phase) &&
    typeof r.shields?.matched === "boolean" && (r.fromServiceWorker === undefined || typeof r.fromServiceWorker === "boolean") &&
    Array.isArray(r.redirectChain) && r.redirectChain.length <= 32 && r.redirectChain.every(v => typeof v === "string") &&
    object(r.requestHeaders) && object(r.responseHeaders) && coordinate(r.responseHeaders.setCookieCount) &&
    (r.responseHeaders.setCookieCount ?? 0) >= 0 &&
    (start === null || (object(start) && optionalText(start.scriptUrl) && optionalText(start.scriptDomain) &&
      (start.callStack === undefined || (Array.isArray(start.callStack) && start.callStack.length <= 32 &&
        start.callStack.every(f => typeof f.url === "string" && coordinate(f.line) && coordinate(f.column))))));
}

// Bound the extra work before building indexes. The report validator also
// serves archival readers, where some of these fields were optional.
export function prepareInspection(input: unknown, sourceSha256?: string): ScanReportV3 {
  let report = input as ScanReportV3;
  if (report?.schemaVersion !== 3 || !Array.isArray(report.comparisonArms) || report.comparisonArms.length > 8) {
    throw new Error("Expected a v3 report.");
  }
  for (const arm of [report.leadArm, ...report.comparisonArms]) {
    if (!Array.isArray(arm?.network) || arm.network.length > 2_000 || arm.cookies.length > 500 ||
        arm.storage.length > 1_000 || arm.phases.length > 16 || arm.fingerprinting.length > 128 ||
        !elapsed(arm.durationMs) || arm.serviceWorkers.length > 500 ||
        arm.websockets.length > 256 || arm.beacons.length > 2_000 || arm.cnameCloaks.length > 2_000 ||
        arm.cnameCloaks.some(c => !Array.isArray(c.cnameChain) || c.cnameChain.length > 64) ||
        arm.fingerprinting.some(f => !Array.isArray(f.realms) || !Array.isArray(f.scriptDomains) ||
          f.realms.length > 128 || f.scriptDomains.length > 500) ||
        arm.network.some(r => !supportedRequest(r)) ||
        new Set(arm.network.map(r => r.id)).size !== arm.network.length) {
      throw new Error("Unsupported evidence rows.");
    }
  }
  // File readers compute the SHA-256 over the actual input bytes. Sixty
  // published 3.0 files contain unsupported comparison rows. Remove only
  // those rows in memory and check every remaining claim as usual. Never
  // apply this to a wrapper, another file with the same ID or sbl verify.
  if (report.provenance?.scannerVersion === "sbl-v3.0.0" && sourceSha256 && archivedFiles.includes(sourceSha256)) {
    const supported = new Set(resolveArmComparisonsV3(report, "validate-stored")
      .flatMap(({ delta }) => delta ? [delta.variantArmId] : []));
    report = { ...report, comparisons: report.comparisons.filter(row => supported.has(row.variantArmId)) };
  }
  if (validateReportEvidenceV3(report, "reader").length) throw new Error("Inconsistent evidence.");
  // Keep the original file outside application state. Reapply current privacy
  // and historical rules even to a report whose source is unknown.
  const clean = redactScanReportV3(report);
  const display = toPublicScanReportV3(clean, "display");
  if (validateReportEvidenceV3(clean, "reader").length) throw new Error("Inconsistent redacted rows.");
  return display;
}

export async function openInspectionFile(file: Pick<File, "size" | "arrayBuffer">, signal: AbortSignal): Promise<InspectionFile> {
  const opened = await openInvestigation(file, signal);
  if ("journey" in opened || "online" in opened) throw new EvidenceFileError("study");
  return opened;
}

export async function openInvestigation(file: Pick<File, "size" | "arrayBuffer">, signal: AbortSignal): Promise<InspectionFile | JourneyFile | {online:Bundle; original:string}> {
  const bytes = await readClientFileArrayBuffer(file, {
    label: "Report JSON", maxBytes: BROWSER_V3_SCAN_RESPONSE_MAX_BYTES, signal
  });
  if (bytes.byteLength !== file.size) throw new Error("File length changed.");
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const sha256 = sha256BytesHex(new Uint8Array(bytes));
  signal.throwIfAborted();
  const input = parseJsonTextWithPolicy(text, "Report JSON") as { schema?: string; report?: unknown };
  if (isCaseFormat(input?.schema)) throw new EvidenceFileError("case");
  if (input && typeof input === "object" && "evidence" in input && "sha256" in input) {
    if (bytes.byteLength > FILE_BYTES) throw new ClientFileTooLargeError(bytes.byteLength, FILE_BYTES, "Online evidence");
    const original = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    const online = await openDownload(original).catch(issue => {
      if (issue instanceof SignatureUnavailable) throw issue;
      throw new EvidenceFileError("verify");
    });
    signal.throwIfAborted();
    return { online, original };
  }
  if (input?.schema === JOURNEY || input?.schema === LEGACY_JOURNEY) {
    if (bytes.byteLength > REPORT_LIMIT) throw new ClientFileTooLargeError(bytes.byteLength, REPORT_LIMIT, "Journey");
    return {journey:readJourney(input), sha256};
  }
  if (input?.schema !== undefined && input.schema !== LOCAL_RECORDING) throw new Error("Unrecognized evidence type.");
  if (input?.schema === LOCAL_RECORDING) {
    const report = prepareInspection(input.report);
    return { report, sha256, activity: recordedVisit(input, report) };
  }
  return { report: prepareInspection(input, sha256), sha256 };
}

function outcome(row: NetworkRequestV3) {
  if (row.preflightAnsweredLocally) return "Local permission check";
  if (row.fromServiceWorker) return "Service worker";
  if (row.shields.blocked) return "Blocked";
  if (hasUnconfirmedDeliveryV3(row)) return "Unconfirmed";
  if (!row.status) return "No status";
  return "Response";
}

export function inspectRequests(report: ScanReportV3, arm: ScanArmV3) {
  const party = reportSiteDomainV3(report, arm);
  const activation = arm.consent.interaction;
  const stamp = activation.clickedAtMs;
  const click = arm.consent.mode !== "observe" && activation.attempted && activation.clicked &&
    !isConsentClickTimeUnavailableV3(arm.consent) && typeof stamp === "number" && stamp >= 0 &&
    stamp <= arm.durationMs ? stamp : undefined;
  return arm.network.map((request, index) => {
    const viaThirdParty = extractThirdPartyRedirectHopsV3(request, party).length > 0;
    const thirdParty = request.thirdParty || viaThirdParty;
    const result = outcome(request);
    const script = request.initiator?.scriptUrl ? address(request.initiator.scriptUrl) : "";
    const url = address(request.url);
    const text = [
      request.domain, url, request.method, request.resourceType, request.entity?.entity, request.entity?.parentOrg,
      request.entity && serviceLabelV3(request.entity.entity, request),
      request.initiator?.scriptDomain, script, ...request.redirectChain.map(address), ...(request.redirectHops ?? []).map(redirectLabelV3),
      ...request.initiator?.callStack?.map(f => address(f.url)) ?? []
    ].map(v => label(v, 512)).join(" ").toLowerCase();
    const timing = click === undefined ? null : request.startedAtMs < click ? "Before click sample" :
      request.startedAtMs > click ? "After click sample" : "Same millisecond";
    return { request, index, thirdParty, viaThirdParty, result, url, script, text, timing };
  }).sort((a, b) => a.request.startedAtMs - b.request.startedAtMs || a.index - b.index);
}

export function filterRequests(rows: readonly InspectionRow[], query: string, filter: InspectionFilter, phase: string) {
  const text = query.trim().toLowerCase();
  return rows.filter(row => {
    if (text && !row.text.includes(text)) return false;
    if (phase && row.request.phase !== phase) return false;
    switch (filter) {
      case "All": return true;
      case "Third party": return row.thirdParty;
      case "Redirects": return !!row.request.redirectChain.length;
      case "Script stack": return !!row.request.initiator?.callStack?.length;
      case "Set-Cookie": return !!row.request.responseHeaders.setCookieCount;
      case "Rejected cookie": return !!row.request.responseHeaders.blockedSetCookieCount;
      case "No service label": return !row.request.entity;
      case "Filter match": return row.request.shields.matched;
      case "Before click sample":
      case "After click sample": return row.timing === filter;
      default: return filter === row.result;
    }
  });
}

export function groupDestinations(rows: readonly InspectionRow[]) {
  const hosts = new Map<string, { host: string; rows: InspectionRow[]; services: Set<string> }>();
  for (const row of rows) {
    const host = row.request.domain;
    const group = hosts.get(host) ?? { host, rows: [] as InspectionRow[], services: new Set<string>() };
    group.rows.push(row);
    const service = label(row.request.entity && serviceLabelV3(row.request.entity.entity, row.request));
    if (service) group.services.add(service);
    hosts.set(host, group);
  }
  return [...hosts.values()].sort((a, b) => b.rows.length - a.rows.length || a.host.localeCompare(b.host));
}

/** Never expose raw numeric differences for a family whose evidence was refused. */
export function compareInspections(previous: ScanReportV3, current: ScanReportV3) {
  // Both arguments have already gone through the historical display projection.
  const { metrics, comparability, entitiesAdded, entitiesRemoved } = publicDiffV3(diffScanReportsV3(previous, current));
  return {
    comparability,
    requests: metrics.totalRequestsDelta,
    thirdParty: metrics.thirdPartyRequestsDelta,
    cookies: metrics.cookiesDelta,
    entitiesAdded, entitiesRemoved
  };
}

/** Export only a fixed vocabulary and addresses within the report. Deliberately
 * exclude report IDs, hostnames, URLs, names, search text and raw header fields. */
export function inspectionNotes(arm: ScanArmV3, visit: number, rows: readonly InspectionRow[]) {
  return {
    schema: "sbl-inspection-notes/1", visit: visit + 1,
    scope: "Selected request rows only. Positions start at one in the original visit. A request alone cannot establish receipt.",
    network: countProbeStatusV3(arm.probes.network),
    recordedRows: arm.network.length,
    selected: rows.map(({ request, index, result, timing, viaThirdParty }) => ({
      position: index + 1, phase: phaseLabel(request.phase, arm), outcome: result,
      thirdPartyDestination: request.thirdParty, thirdPartyRedirect: viaThirdParty,
      redirectCount: request.redirectChain.length,
      ...(request.redirectChain.length ? { redirects: request.redirectChain.map((_, i) => redirectLabelV3(request.redirectHops?.[i])) } : {}),
      clickTiming: timing, stackFrames: request.initiator?.callStack?.length ?? 0
    }))
  };
}

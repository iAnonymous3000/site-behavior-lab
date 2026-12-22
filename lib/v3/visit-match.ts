import { partyKey } from "../domain-utils";
import { normalizeHttpUrlInput } from "../url-normalization";
import { redactUrlV3 } from "./redaction";
import { parseReportExpiryMsV3 } from "./report-expiry";
import type { ScanReportV3 } from "./schema";
import { planVisitArmsV3, type ScanRequestV3 } from "./visit-plan";

/** Failed navigations may leave Chromium on an internal error page. */
export function canonicalVisitDomainV3(finalUrl: string, target: string): string {
  for (const candidate of [finalUrl, target]) {
    if (!URL.canParse(candidate)) continue;
    const { protocol, hostname } = new URL(candidate);
    if (!["http:", "https:"].includes(protocol) || !hostname.includes(".")) continue;
    const key = partyKey(hostname).toLowerCase();
    if (/^[a-z0-9][a-z0-9.-]{0,251}[a-z0-9]$/.test(key) && key.includes(".")) return key;
  }
  return new URL(target).hostname.toLowerCase();
}

/** Check the submitted target (a redirect can legitimately change the final
 * page), every requested arm and its settings, and the dispatch time window.
 * Diagnostics name fields only. Never reflect an untrusted URL in an error. */
export function visitMatchIssuesV3(
  report: ScanReportV3, request: ScanRequestV3, startedMs: number, receivedMs: number
): string[] {
  const issues = visitPlanIssuesV3(report, request);
  if (!withinDispatchWindowV3(parseReportExpiryMsV3(report.scannedAt), startedMs, receivedMs)) {
    issues.push("scannedAt falls outside the active dispatch window");
  }
  return issues;
}

export function withinDispatchWindowV3(at: number, startedMs: number, receivedMs: number) {
  return at >= startedMs - 60_000 && at <= receivedMs + 60_000;
}

export function visitPlanIssuesV3(report: ScanReportV3, request: ScanRequestV3): string[] {
  const issues: string[] = [];
  const normalized = normalizeHttpUrlInput(request.url);
  if (!normalized.ok || report.targetUrl !== redactUrlV3(normalized.url.href)) issues.push("targetUrl mismatch");
  if (report.finalUrl !== report.leadArm.finalUrl) issues.push("finalUrl mismatch");
  if (normalized.ok && canonicalVisitDomainV3(report.finalUrl, normalized.url.href) !== report.canonicalDomain) {
    issues.push("canonical domain mismatch");
  }
  const expected = planVisitArmsV3(request);
  const arms = [report.leadArm, ...report.comparisonArms];
  if (arms.length !== expected.length) issues.push("comparisonArms mismatch");
  for (const [index, plan] of expected.entries()) {
    const arm = arms[index];
    const name = index ? "comparisonArms" : "leadArm";
    if (!arm || arm.armId !== plan.armId) {
      issues.push(name + " mismatch");
      continue;
    }
    if (!plan.conditions.activeInputProbe &&
        (arm.keystrokes.fieldsTyped || arm.keystrokes.leaks.length || arm.probes.keystrokes.status === "complete")) {
      issues.push(name + " reports activity while typing was disabled");
    }
    if (plan.conditions.consentMode === "observe" &&
        (arm.consent.interaction.attempted || arm.consent.interaction.clicked)) {
      issues.push(name + " reports an unrequested consent action");
    }
    for (const key of Object.keys(plan.conditions) as (keyof typeof plan.conditions)[]) {
      if (arm.conditions[key] !== plan.conditions[key]) issues.push(name + ".conditions." + key + " mismatch");
    }
  }
  const p = report.provenance;
  if (request.egressRegion && p.egressRegion !== request.egressRegion) issues.push("egressRegion mismatch");
  if (p.locale !== (request.locale ?? "en-US")) issues.push("locale mismatch");
  if (p.timezone !== (request.timezone ?? "America/New_York")) issues.push("timezone mismatch");
  if (request.acquisition && p.acquisition !== request.acquisition) issues.push("acquisition mismatch");
  return issues;
}

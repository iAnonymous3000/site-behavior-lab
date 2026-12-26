// The examples run in three rounds. Other modes assign three consecutive
// slots to each target. Derive every denominator from that list, never from
// the reports that survived acquisition.
import { readFileSync } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { summarizeRepeatabilitySnapshot } from "../../lib/v3-repeatability-snapshot";
import { partyKey } from "../../lib/domain-utils";
import { SERVER_STORED_REPORT_JSON_MAX_BYTES, STATIC_REPORT_MANIFEST_JSON_MAX_BYTES } from "../../lib/report-resource-limits";
import { extractThirdPartyRedirectHopsV3 } from "../../lib/v3/scanner/summary";
import { validateScanReportV3, type ScanArmV3, type ScanPhaseName, type ScanReportV3 } from "../../lib/v3/schema";
import { candidateTriplet, checkBaseline, compareTriplet, families, gaps, parse, sha256, visitIdentity, visitPairs } from "../../lib/v3/measurement-coverage";

function exact(value: unknown, ...keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value) &&
    isDeepStrictEqual(Object.keys(value).sort(), keys.sort());
}

export const spacingMs = { rehearsal: 100, controlled: 300_000, pilot: 300_000, examples: 300_000 } as const;
export type ExecutionMode = keyof typeof spacingMs;

export function readPlanTargets(value: unknown, mode?: ExecutionMode): string[] {
  if (!Array.isArray(value) || !value.length) throw new Error("Missing planned targets");
  if (mode && mode !== "examples" && value.length !== (mode === "rehearsal" ? 2 : 10)) throw new Error("Wrong number of planned targets");
  const sites = new Set<string>();
  for (const address of value) {
    if (typeof address !== "string" || !URL.canParse(address)) throw new Error("Invalid target");
    const url = new URL(address);
    const site = partyKey(url.hostname);
    const accepted = mode === "controlled"
      ? url.protocol === "http:" && !!url.port && url.hostname === "case-" + sites.size + ".localhost" &&
        url.port === new URL(value[0]).port
      : mode === "rehearsal"
      ? url.protocol === "http:" && !!url.port && ["north.localhost", "south.localhost"].includes(url.hostname)
      : url.protocol === "https:" && (!mode || !(url.hostname === "localhost" || url.hostname.endsWith(".localhost")));
    if (address !== url.origin + "/" || !accepted || sites.has(site)) {
      throw new Error("Expected one canonical homepage per site in the planned mode");
    }
    sites.add(site);
  }
  return value;
}

// The original two-field plan remains an offline exercise. Only executed plans
// have timing and process observations. A shortened run cannot be relabeled.
export function readPlan(bytes: Buffer) {
  const plan = parse(bytes, STATIC_REPORT_MANIFEST_JSON_MAX_BYTES);
  let mode: ExecutionMode | undefined;
  let manifestSha256: string | undefined;
  if (exact(plan, "targets", "producerAndConditionsSha256", "mode", "minimumSpacingMs", "manifestSha256")) {
    if (plan.mode !== "examples" || plan.minimumSpacingMs !== spacingMs.examples ||
        typeof plan.manifestSha256 !== "string" || !/^[a-f0-9]{64}$/.test(plan.manifestSha256)) {
      throw new Error("Invalid published example plan");
    }
    mode = "examples";
    manifestSha256 = plan.manifestSha256;
  } else if (exact(plan, "targets", "producerAndConditionsSha256", "mode", "minimumSpacingMs")) {
    if ((plan.mode !== "rehearsal" && plan.mode !== "controlled" && plan.mode !== "pilot") || plan.minimumSpacingMs !== spacingMs[plan.mode]) {
      throw new Error("Invalid execution mode or spacing");
    }
    mode = plan.mode;
  } else if (!exact(plan, "targets", "producerAndConditionsSha256")) {
    throw new Error("Invalid visit plan");
  }
  if (typeof plan.producerAndConditionsSha256 !== "string" || !/^[a-f0-9]{64}$/.test(plan.producerAndConditionsSha256)) {
    throw new Error("Invalid visit plan identity");
  }
  return { mode, manifestSha256, targets: readPlanTargets(plan.targets, mode), producerAndConditionsSha256: plan.producerAndConditionsSha256 };
}

export type VisitReceipt = {
  startedMs: number;
  finishedMs: number;
  cliPid: number | null;
  browserPid: number | null;
  profileSha256: string | null;
  emptyProfile: boolean;
  browserExited: boolean;
  freshStorageSignal: boolean | null;
};

// A shared mapping keeps scheduler and reader in agreement, including
// missing slots. Never renumber a failed visit.
export function siteIndex(slot: number, count: number, mode: ExecutionMode) {
  return mode === "examples" ? (slot - 1) % count : Math.floor((slot - 1) / 3);
}

function checkReceipts(mode: ExecutionMode, count: number) {
  const pids = new Set<number>();
  const profiles = new Set<string>();
  let previousFinish = 0;
  const finishes = new Map<number, number>();
  return (slot: number, raw: unknown, failed: boolean) => {
    if (!exact(raw, "startedMs", "finishedMs", "cliPid", "browserPid", "profileSha256", "emptyProfile",
      "browserExited", "freshStorageSignal")) throw new Error("Missing visit receipt");
    const receipt = raw as VisitReceipt;
    const { startedMs, finishedMs, cliPid, browserPid, profileSha256, emptyProfile, browserExited, freshStorageSignal } = receipt;
    const site = siteIndex(slot, count, mode);
    const after = mode === "examples" ? finishes.get(site) ?? 0 : previousFinish;
    if (!Number.isSafeInteger(startedMs) || !Number.isSafeInteger(finishedMs) ||
        startedMs < previousFinish || startedMs - after < spacingMs[mode] || finishedMs < startedMs) {
      throw new Error("Invalid visit timing or spacing");
    }
    finishes.set(site, finishedMs);
    previousFinish = finishedMs;
    for (const pid of [cliPid, browserPid]) {
      if (failed && pid === null) continue;
      if (pid === null || !Number.isSafeInteger(pid) || pid <= 0 || pids.has(pid)) throw new Error("Invalid or reused process");
      pids.add(pid);
    }
    if (!failed || profileSha256 !== null) {
      if (typeof profileSha256 !== "string" || !/^[a-f0-9]{64}$/.test(profileSha256) || profiles.has(profileSha256)) {
        throw new Error("Invalid or reused profile");
      }
      profiles.add(profileSha256);
    }
    if (typeof emptyProfile !== "boolean" || typeof browserExited !== "boolean" ||
        (mode === "rehearsal" || mode === "controlled" ? typeof freshStorageSignal !== "boolean" : freshStorageSignal !== null)) {
      throw new Error("Invalid isolation record");
    }
    return receipt;
  };
}

const phaseOrder: readonly ScanPhaseName[] = [
  "passive-load", "consent-choice", "scroll-interaction", "active-input", "policy-check"
];

// The arm awaits each phase in turn. Skips can take zero time and telemetry
// can leave a gap. Network requests can overlap or outlive their start phase.
function consistentPhaseTiming(arm: ScanArmV3) {
  let previousPhase = -1;
  let previousEnd = 0;
  for (const { name, startedAtMs, endedAtMs } of arm.phases) {
    const phase = phaseOrder.indexOf(name);
    if (phase <= previousPhase || startedAtMs < previousEnd ||
        endedAtMs < startedAtMs || endedAtMs > arm.durationMs) return false;
    previousPhase = phase;
    previousEnd = endedAtMs;
  }
  return true;
}

// checkBaseline already recomputed the counts. Recover just the set membership
// here, including contacted redirect hops even when the last hop was blocked.
function contactedDomains(report: ScanReportV3) {
  const domains = new Set<string>();
  for (const request of report.leadArm.network) {
    if (request.fromServiceWorker) continue;
    for (const hop of extractThirdPartyRedirectHopsV3(request, report.canonicalDomain)) {
      domains.add(hop.registrableDomain);
    }
    if (request.thirdParty && !request.shields.blocked) domains.add(request.registrableDomain);
  }
  if (domains.has("") || domains.size !== report.leadArm.summary.thirdPartyDomains) {
    throw new Error("Contacted domains disagree with the baseline summary");
  }
  return domains;
}

function measureNetwork(group: ScanReportV3[], slots: number[]) {
  const visits = group.map(({ leadArm: { summary } }, i) => ({
    slot: slots[i], totalRequests: summary.totalRequests,
    thirdPartyRequests: summary.thirdPartyRequests, thirdPartyDomains: summary.thirdPartyDomains
  }));
  const range = (key: "totalRequests" | "thirdPartyRequests" | "thirdPartyDomains") => {
    const values = visits.map(visit => visit[key]);
    return Math.max(...values) - Math.min(...values);
  };
  const sets = group.map((report, i) => ({ slot: slots[i], domains: contactedDomains(report) }));
  const pairs = visitPairs(sets).map(([before, after]) => {
    const common = before.domains.intersection(after.domains).size;
    const added = after.domains.size - common, removed = before.domains.size - common;
    const union = common + added + removed;
    return {
      fromSlot: before.slot, toSlot: after.slot, common, added, removed, union,
      bothEmpty: union === 0, jaccard: union === 0 ? 1 : common / union
    };
  });
  return {
    visits, pairs, minimumJaccard: Math.min(...pairs.map(pair => pair.jaccard)),
    ranges: {
      totalRequests: range("totalRequests"), thirdPartyRequests: range("thirdPartyRequests"),
      thirdPartyDomains: range("thirdPartyDomains")
    }
  };
}

// The loopback server stores counters only. Project the saved trace onto
// the same five cells without counting a blocked request as a delivery.
export function matchesLocalReceiver(report: ScanReportV3, bytes: Buffer, slot: number, digest: string) {
  const counts = [0, 0, 0, 0, 0];
  // Check the intended pattern too. Missing the same request in both records
  // must fail. The last triplet rotates vendors while keeping the count fixed.
  const site = siteIndex(slot, 10, "controlled");
  const round = (slot - 1) % 3;
  const expected = site === 9 ? ["100", "010", "001"][round]
    : ["000", "100", "110", "111"][site === 8 ? round : site % 4];
  const origin = new URL(report.targetUrl);
  for (const row of report.leadArm.network) {
    if (row.status !== 200 || row.method !== "GET" || row.redirectChain.length || row.shields.blocked ||
        row.fromServiceWorker || row.preflightAnsweredLocally) return false;
    const url = new URL(row.url);
    if (url.origin === origin.origin && (url.pathname === "/" || url.pathname === "/fresh")) {
      counts[url.pathname === "/" ? 0 : 1]++;
    } else {
      const vendor = /^vendor-([0-2])\.localhost$/.exec(url.hostname);
      if (!vendor || url.protocol !== origin.protocol || url.port !== origin.port || url.pathname !== "/script.js") return false;
      counts[2 + Number(vendor[1])]++;
    }
    if (url.href !== url.origin + url.pathname) return false;
  }
  return isDeepStrictEqual(counts, [1, 1, ...Array.from(expected, Number)]) &&
    isDeepStrictEqual(parse(bytes, 2048), { slot, sha256: digest, counts, unexpected: 0 });
}

export function auditAttemptLedger(planBytes: Buffer, ledgerBytes: Buffer, read: (file: string) => Buffer) {
  const plan = readPlan(planBytes);
  const ledger = parse(ledgerBytes, STATIC_REPORT_MANIFEST_JSON_MAX_BYTES);
  const { targets, mode } = plan;
  if (!exact(ledger, "planSha256", "attempts") || ledger.planSha256 !== sha256(planBytes) || !Array.isArray(ledger.attempts)) {
    throw new Error("Attempt ledger does not bind the exact plan");
  }
  const planned = targets.length * 3;
  const slots = new Map<number, Record<string, unknown>>();
  const receipts = new Map<number, VisitReceipt>();
  const validate = mode && checkReceipts(mode, targets.length);
  const extra = mode ? ["receipt"] : [];
  let previous = 0;
  for (const entry of ledger.attempts) {
    if ((!exact(entry, "slot", "failure", ...extra) && !exact(entry, "slot", "reportId", "sha256", ...extra)) ||
        typeof entry.slot !== "number" || !Number.isSafeInteger(entry.slot) || entry.slot <= previous || entry.slot > planned) {
      throw new Error("Invalid, repeated or out-of-order attempt slot");
    }
    if (validate) receipts.set(entry.slot, validate(entry.slot, entry.receipt, "failure" in entry));
    slots.set(entry.slot, entry);
    previous = entry.slot;
  }

  const seen = new Set<string>();
  const scanTimes = new Map<number, string>();
  let producer: Pick<ScanReportV3["provenance"], "scannerVersion" | "buildCommit"> | undefined;
  const sites = targets.map((target, index) => {
    const group: ScanReportV3[] = [];
    const siteSlots = [0, 1, 2].map(i => mode === "examples" ? i * targets.length + index + 1 : index * 3 + i + 1);
    const attempts = siteSlots.map(slot => {
      const entry = slots.get(slot);
      if (!entry) return { slot, status: "missing" };
      if ("failure" in entry) {
        const failure = entry.failure;
        if (failure !== "refused" && failure !== "timeout" && failure !== "scan-failed") {
          throw new Error("Unrecognized failure code");
        }
        return { slot, status: failure };
      }
      const id = entry.reportId;
      if (typeof id !== "string" || !/^\d{8}-[a-f0-9]{16,64}$/.test(id) || seen.has(id)) {
        throw new Error("Invalid or reused report ID");
      }
      seen.add(id);
      const bytes = read("reports/" + id + ".json");
      const digest = sha256(bytes);
      if (digest !== entry.sha256) throw new Error("Report digest mismatch");
      const report = parse(bytes, SERVER_STORED_REPORT_JSON_MAX_BYTES) as ScanReportV3;
      if (validateScanReportV3(report).length || report.reportId !== id ||
          new Date(report.scannedAt).toISOString() !== report.scannedAt) {
        throw new Error("Invalid or out-of-order report");
      }
      scanTimes.set(slot, report.scannedAt);
      const receipt = receipts.get(slot);
      if (receipt) {
        const scanned = Date.parse(report.scannedAt);
        if (scanned < receipt.startedMs || scanned > receipt.finishedMs) throw new Error("Scan outside its visit time");
        if (!receipt.emptyProfile || !receipt.browserExited || receipt.freshStorageSignal === false) {
          return { slot, status: "isolation-unconfirmed" };
        }
        // The scanner timestamps the report after the arm finishes. CLI
        // serialization and shutdown after that timestamp add no visit time.
        if (report.leadArm.durationMs > scanned - receipt.startedMs) {
          return { slot, status: "visit-duration-inconsistent" };
        }
        if (!consistentPhaseTiming(report.leadArm)) return { slot, status: "phase-timing-inconsistent" };
      }
      if (report.targetUrl !== target) return { slot, status: "target-changed" };
      if (visitIdentity(report) !== plan.producerAndConditionsSha256) return { slot, status: "producer-or-conditions-changed" };
      if (report.comparisonArms.length || report.comparisons.length) return { slot, status: "multiple-arms" };
      checkBaseline(report, "cli");
      if (mode === "controlled" && !matchesLocalReceiver(report, read("receiver-" + slot + ".json"), slot, digest)) {
        return { slot, status: "receiver-disagreement" };
      }
      // Distinct planned sites can all redirect to the same landing page.
      if (mode && mode !== "rehearsal" && report.canonicalDomain !== partyKey(new URL(target).hostname)) {
        return { slot, status: "off-site-destination" };
      }
      const c = report.leadArm.conditions;
      const full = mode !== "examples";
      if (mode === "examples" && (report.leadArm.keystrokes.fieldsTyped !== 0 || report.leadArm.policy ||
          report.leadArm.phases.some(phase => (phase.name === "active-input" || phase.name === "policy-check") &&
            phase.status === "completed"))) return { slot, status: "nonstandard-baseline" };
      if (mode && (c.device !== "desktop" || !c.scrollCheck || c.activeInputProbe !== full || c.policyCheck !== full)) {
        return { slot, status: "nonstandard-baseline" };
      }
      if (mode === "examples" && !producer) {
        const { scannerVersion, buildCommit } = report.provenance;
        producer = { scannerVersion, buildCommit };
      }
      group.push(report);
      const excluded = families.flatMap(family => {
        const missing = gaps(report, family);
        return missing.length ? [{ family, missing }] : [];
      });
      return { slot, status: "recorded", excluded };
    });
    const reason = group.length < 3 ? "incomplete" : candidateTriplet(group) ? null : "destination-changed";
    const pairs = reason ? [] : compareTriplet(group);
    const comparable = families.filter(family => !reason &&
      attempts.every(row => !row.excluded?.some(item => item.family === family)) &&
      pairs.every(pair => pair.families[family].status === "comparable"));
    const firstSlot = siteSlots[0];
    const eligible = comparable.includes("network");
    const reasons = [...new Set([
      ...(reason ? [reason] : []),
      ...attempts.flatMap(row => row.status === "recorded"
        ? row.excluded?.find(item => item.family === "network")?.missing ?? [] : [row.status]),
      ...pairs.flatMap(pair => pair.families.network.reasons)
    ])];
    const network = { eligible, reasons, metrics: eligible ? measureNetwork(group, siteSlots) : null };
    return { firstSlot, attempts, reason, comparable, network };
  });
  let lastScan = "";
  for (const slot of slots.keys()) {
    const time = scanTimes.get(slot);
    if (!time) continue;
    if (time <= lastScan) throw new Error("Invalid or out-of-order report");
    lastScan = time;
  }
  return {
    mode: mode ?? "offline", ...(producer && { producer }),
    scope: "Self-recorded observations only. No proof of freshness, preregistration, independent visits or repeatability.",
    planSha256: ledger.planSha256, ledgerSha256: sha256(ledgerBytes), planned,
    missing: planned - slots.size, failed: slots.size - seen.size, reports: seen.size,
    networkEligibleSites: sites.filter(site => site.network.eligible).length, sites
  };
}

// Read the private ledger through the same verifier as --audit. Publish only
// counts, fixed categories and commitments. Never forward arbitrary diagnostic
// strings from the comparison reader, browser receipts or individual reports.
export function exampleSnapshot(planBytes: Buffer, ledgerBytes: Buffer, read: (file: string) => Buffer) {
  const plan = readPlan(planBytes);
  if (plan.mode !== "examples") throw new Error("Expected an examples plan");
  const audit = auditAttemptLedger(planBytes, ledgerBytes, read);
  const { producer } = audit;
  if (!producer) throw new Error("No report matches the planned producer");
  const { attempts } = parse(ledgerBytes, STATIC_REPORT_MANIFEST_JSON_MAX_BYTES) as { attempts: { receipt: VisitReceipt }[] };
  const snapshot = {
    schemaVersion: 1, ...producer,
    startedAt: new Date(attempts[0].receipt.startedMs).toISOString(),
    finishedAt: new Date(attempts[attempts.length - 1].receipt.finishedMs).toISOString(),
    manifestSha256: plan.manifestSha256, planSha256: audit.planSha256, ledgerSha256: audit.ledgerSha256,
    producerAndConditionsSha256: plan.producerAndConditionsSha256,
    sites: audit.sites.map((site, index) => {
      const attempts = site.attempts.map(row => ({
        slot: row.slot, status: row.status,
        reasons: row.excluded?.find(item => item.family === "network")?.missing ?? []
      }));
      const reasons = new Set(attempts.flatMap(row => row.status === "recorded" ? row.reasons : [row.status]));
      if (site.reason) reasons.add(site.reason);
      if (!site.network.eligible && !reasons.size) reasons.add("pair-incomparable");
      return {
        domain: partyKey(new URL(plan.targets[index]).hostname), attempts,
        network: { eligible: site.network.eligible, reasons: [...reasons], metrics: site.network.metrics }
      };
    })
  };
  summarizeRepeatabilitySnapshot(snapshot);
  return snapshot;
}

if (require.main === module) {
  const [plan, ledger, ...extra] = process.argv.slice(2);
  if (!plan || !ledger || extra.length) throw new Error("Usage: attempt-ledger.js <plan.json> <ledger.json>");
  const result = auditAttemptLedger(readFileSync(plan), readFileSync(ledger),
    file => readFileSync(path.join(path.dirname(ledger), file)));
  console.log(JSON.stringify(result, null, 2));
}

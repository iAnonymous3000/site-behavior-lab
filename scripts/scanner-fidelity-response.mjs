import { randomBytes } from "node:crypto";
import { closeSync, fsyncSync, linkSync, lstatSync, openSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { SWEEP_TARGET_FAILURE_CAUSES } from "./calibration-reliability-sweep-response-lib.mjs";
import { isAnsweredOutcome, sanitizeAttemptReason } from "./scanner-fidelity-study-lib.mjs";

// Use the same cause classifications as the reliability sweep. A 5xx can
// describe a target that did not load. An unknown cause, an unreadable answer
// or a timeout in the bounded v3 client must fail even above the coverage floor.
const TARGET_FAILURE_CAUSES = new Set(SWEEP_TARGET_FAILURE_CAUSES);

export async function attemptScanRequest(scan) {
  try {
    const result = await scan();
    if (result.kind === "answered") return result;
    if (result.kind === "rejected" && TARGET_FAILURE_CAUSES.has(result.cause)) {
      return { kind: "refused", reason: result.reason };
    }
    return {
      kind: "scanner-failure",
      reason: `scanner refusal (${result.cause ?? "unknown cause"}): ${result.reason}`
    };
  } catch (error) {
    return {
      kind: "scanner-failure",
      reason: `scan request failed: ${error instanceof Error ? error.message : String(error)}`
    };
  }
}

export function attemptRecord(site, repetition, result) {
  const base = { url: site.url, shape: site.shape, repetition };
  if (result.kind === "refused" || result.kind === "scanner-failure") {
    return {
      ...base,
      outcome: result.kind === "refused" ? "scan-failure" : "scanner-failure",
      reason: sanitizeAttemptReason(result.reason),
      censoredFamilies: [],
      observation: null
    };
  }
  if (result.kind !== "answered" || !result.evaluation) {
    throw new Error("An answered scan needs its evaluation.");
  }
  const { failures, censored, observation } = result.evaluation;
  return {
    ...base,
    outcome: failures.length ? "invariant-failure" : "pass",
    reason: failures.length ? sanitizeAttemptReason(failures.join(" | ")) : null,
    censoredFamilies: censored,
    observation
  };
}

// Preserve the planned denominator. A negative visit stops repeats at that
// site. A scanner failure or a broken invariant stops the whole run.
export async function collectFidelityAttempts(sites, repetitions, scan, record) {
  let stopped = false;
  for (const site of sites) {
    let reason = null;
    for (let repetition = 1; repetition <= repetitions; repetition++) {
      if (stopped || reason) {
        record({ url: site.url, shape: site.shape, repetition, outcome: "not-attempted",
          reason: stopped ? "scanner stopped" : reason, censoredFamilies: [], observation: null });
        continue;
      }
      const result = await attemptScanRequest(() => scan(site));
      const attempt = attemptRecord(site, repetition, result);
      record(attempt);
      if (attempt.outcome === "scan-failure") reason = "target refused the visit";
      else if (attempt.outcome !== "pass") stopped = true;
      else if (attempt.observation.loadOutcomes.some(load => load !== "ok")) reason = "visit did not load";
    }
  }
}

// Reserve a new private name before visiting. A stopped run leaves the
// last complete JSON snapshot, never a truncated in-place rewrite.
export function fidelityCheckpoint(output) {
  let previous;
  return snapshot => {
    const temp = output + "." + randomBytes(12).toString("hex") + ".tmp";
    const fd = openSync(temp, "wx", 0o600);
    let moved = false;
    try {
      try {
        writeFileSync(fd, JSON.stringify(snapshot, null, 2) + "\n");
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      const next = lstatSync(temp, { bigint: true });
      if (previous) {
        const current = lstatSync(output, { bigint: true });
        if (current.dev !== previous.dev || current.ino !== previous.ino || current.mtimeNs !== previous.mtimeNs) {
          throw new Error("Scanner fidelity diagnostics changed during the run.");
        }
        renameSync(temp, output);
        moved = true;
      } else {
        linkSync(temp, output);
      }
      previous = next;
    } finally {
      if (!moved) unlinkSync(temp);
    }
  };
}
// This counts eligible repeats only. V3 reports have neither the old A/A
// runtime fingerprints nor its metric definitions, so never mint an A/A ledger.
export function fidelityGate(attempts, selectedTargets, repetitions, minimumRepeatableTargets) {
  const minimumAnsweringTargets = Math.max(1, Math.ceil(selectedTargets * 0.6));
  const answered = attempts.filter(({ outcome }) => isAnsweredOutcome(outcome));
  const answeredTargets = new Set(answered.map(({ url }) => url)).size;
  const reportIds = new Set();
  const completeByTarget = new Map();
  const reasons = [];
  for (const { url, outcome, observation } of attempts) {
    if (outcome === "invariant-failure" || outcome === "scanner-failure") reasons.push(`${url} ${outcome}`);
    if (outcome !== "pass") continue;
    if (reportIds.has(observation.reportId)) {
      reasons.push("scanner reused a report ID");
      continue;
    }
    reportIds.add(observation.reportId);
    if (observation.requestComplete) {
      const digests = completeByTarget.get(url) ?? [];
      digests.push(observation.producerDigest);
      completeByTarget.set(url, digests);
    }
  }
  const repeatableTargets = [...completeByTarget.values()].filter(
    (digests) => digests.length >= 2 && new Set(digests).size === 1
  ).length;
  if (attempts.length !== selectedTargets * repetitions) reasons.push("incomplete attempt denominator");
  if (answeredTargets < minimumAnsweringTargets) reasons.push(`needed ${minimumAnsweringTargets} answering targets`);
  if (repeatableTargets < minimumRepeatableTargets) reasons.push(`needed ${minimumRepeatableTargets} repeatable targets`);
  return {
    answeredRuns: answered.length, answeredTargets, minimumAnsweringTargets, repeatableTargets, minimumRepeatableTargets,
    notAttempted: attempts.filter(attempt => attempt.outcome === "not-attempted").length,
    outcome: reasons.length ? "fail" : "pass", reasons
  };
}

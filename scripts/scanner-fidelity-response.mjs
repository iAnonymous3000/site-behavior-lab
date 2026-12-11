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
    outcome: reasons.length ? "fail" : "pass", reasons
  };
}

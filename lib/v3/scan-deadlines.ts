import { QUEUE_TIMEOUT_MS } from "../scan-deadlines";

/** One clock budget for local scans, regional dispatch and browser submission. */
export const V3_SINGLE_SCAN_DEADLINE_MS = 170_000;
export const V3_COMPARISON_SCAN_DEADLINE_MS = 290_000;

export function resolveWholeScanDeadlineMsV3(comparisonsCount: number): number {
  return comparisonsCount > 0 ? V3_COMPARISON_SCAN_DEADLINE_MS : V3_SINGLE_SCAN_DEADLINE_MS;
}

// Leave half the client's margin for checking, saving and returning the report.
export function regionalDispatchDeadlineMsV3(comparisonsCount: number, overrideMs?: number): number {
  const limit = resolveWholeScanDeadlineMsV3(comparisonsCount) + 5_000;
  if (overrideMs === undefined) return limit;
  if (!Number.isSafeInteger(overrideMs) || overrideMs <= 0) throw new RangeError("Invalid regional worker timeout.");
  return Math.min(limit, overrideMs);
}

export function scanResponseDeadlineMsV3(comparisonsCount: number): number {
  return resolveWholeScanDeadlineMsV3(comparisonsCount) + QUEUE_TIMEOUT_MS + 10_000;
}

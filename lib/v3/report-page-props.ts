import type { ScanArmV3, ScanReportV3 } from "./schema";

// Server page props only. React can send a reference for a repeated object.
// Keep the pool local to one redacted, projected report. Reuse only complete
// JSON values with identical serialized bytes, never a partial identity.
export function sharePageValuesV3(report: ScanReportV3): ScanReportV3 {
  const seen = new Map<string, object>();
  // Bound the extra space in a large, mostly unique report. Missing the
  // cache only costs bytes. Tiny objects cost less to repeat than a path.
  let remaining = 2 * 1024 * 1024;
  function shared<T extends object>(value: T): T {
    if (remaining <= 0) return value;
    const key = JSON.stringify(value);
    if (key.length < 64) return value;
    const present = seen.get(key);
    if (present) return present as T;
    remaining -= key.length;
    if (remaining >= 0) seen.set(key, value);
    return value;
  }

  function arm(visit: ScanArmV3): ScanArmV3 {
    return {
      ...visit,
      network: visit.network.map(row => ({
        ...row,
        responseHeaders: shared(row.responseHeaders),
        requestHeaders: shared(row.requestHeaders),
        entity: row.entity && shared(row.entity),
        shields: shared(row.shields),
        initiator: row.initiator && shared(row.initiator.callStack ? {
          ...row.initiator, callStack: row.initiator.callStack.map(shared)
        } : row.initiator)
      }))
    };
  }
  return { ...report, leadArm: arm(report.leadArm), comparisonArms: report.comparisonArms.map(arm) };
}

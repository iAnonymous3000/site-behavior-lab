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

// Transport only, between the server page and its client component.
// Group equal-shaped rows by column so the browser receives each key once.
// Never change an optional key into a missing one, or reorder a request.
type RequestRow = ScanArmV3["network"][number];
const MIN_ROWS = 32;
type Columns = { count: number; keys: (keyof RequestRow)[]; values: unknown[][] };
type PageArm = Omit<ScanArmV3, "network"> & { network: ScanArmV3["network"] | Columns };
export type PageReportV3 = Omit<ScanReportV3, "leadArm" | "comparisonArms"> & {
  leadArm: PageArm;
  comparisonArms: PageArm[];
};

export function packPageReportV3(input: ScanReportV3): PageReportV3 {
  const report = sharePageValuesV3(input);
  function pack(arm: ScanArmV3): PageArm {
    const rows = arm.network;
    if (rows.length < MIN_ROWS) return arm;
    const keys = Object.keys(rows[0]) as (keyof RequestRow)[];
    for (const row of rows) {
      const names = Object.keys(row);
      if (names.length !== keys.length || names.some((name, i) => name !== keys[i])) return arm;
    }
    return { ...arm, network: { count: rows.length, keys, values: keys.map(key => rows.map(row => row[key])) } };
  }
  return { ...report, leadArm: pack(report.leadArm), comparisonArms: report.comparisonArms.map(pack) };
}

export function unpackPageReportV3(report: PageReportV3): ScanReportV3 {
  function unpack(arm: PageArm): ScanArmV3 {
    const { network } = arm;
    if (Array.isArray(network)) return { ...arm, network };
    const { count, keys, values } = network;
    if (!Number.isSafeInteger(count) || count < MIN_ROWS ||
        !keys.length || new Set(keys).size !== keys.length || keys.length !== values.length ||
        values.some(column => !Array.isArray(column) || column.length !== count)) {
      throw new Error("Incomplete request table");
    }
    const rows = values[0].map((_, i) =>
      Object.fromEntries(keys.map((key, j) => [key, values[j][i]])) as RequestRow);
    return { ...arm, network: rows };
  }
  return { ...report, leadArm: unpack(report.leadArm), comparisonArms: report.comparisonArms.map(unpack) };
}

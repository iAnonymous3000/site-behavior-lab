import type { DatabaseSync } from "node:sqlite";
import type { DurableScanJobStoreSql } from "./durable-scan-job-store";

/** Use the same binary value type on both sides of the Durable Object SQL interface. */
export function durableFixtureSql(db: DatabaseSync, observe?: (query: string) => void): DurableScanJobStoreSql {
  return {
    exec<T extends Record<string, ArrayBuffer | string | number | null>>(
      query: string, ...bindings: Array<ArrayBuffer | string | number | null>
    ) {
      observe?.(query);
      const values = bindings.map(value => value instanceof ArrayBuffer ? new Uint8Array(value) : value);
      // all() also executes writes once and preserves rows produced by RETURNING.
      const rows = db.prepare(query).all(...values).map(row => Object.fromEntries(
        Object.entries(row).map(([name, value]) => [
          name, value instanceof Uint8Array ? Uint8Array.from(value).buffer : value
        ])
      ) as T);
      return { toArray: () => rows };
    }
  };
}

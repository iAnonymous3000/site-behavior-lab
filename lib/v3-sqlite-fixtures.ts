import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { DurableScanJobStoreSql } from "./durable-scan-job-store";
import { D1ReportIndexStoreV3 } from "./v3/storage/report-index";

export function durableFixtureSql(db: DatabaseSync, observe?: (query: string) => void): DurableScanJobStoreSql {
  return {
    exec<T extends Record<string, ArrayBuffer | string | number | null>>(
      query: string, ...bindings: Array<ArrayBuffer | string | number | null>
    ) {
      observe?.(query);
      const statement = db.prepare(query);
      const values = bindings.map(v => v instanceof ArrayBuffer ? new Uint8Array(v) : v);
      const select = /^\s*SELECT\b/i.test(query);
      const rows = select ? statement.all(...values) as T[] : [];
      if (!select) statement.run(...values);
      return { toArray: () => rows };
    }
  };
}

type Hooks = {
  supportsTransactions?: boolean;
  exec?: (sql: string) => void;
  run?: (sql: string, params: readonly unknown[]) => void | Promise<void>;
  select?: (sql: string) => void | Promise<void>;
};

// Synchronous fixtures stay synchronous. A race test may pause one statement
// while another store works on the same database.
function afterHook<T>(pause: void | Promise<void>, proceed: () => T): T | Promise<T> {
  return pause instanceof Promise ? pause.then(proceed) : proceed();
}

export function fixtureReportIndex(db: DatabaseSync, hooks: Hooks = {}) {
  return new D1ReportIndexStoreV3({
    supportsTransactions: hooks.supportsTransactions,
    exec(sql) {
      hooks.exec?.(sql);
      db.exec(sql);
    },
    run(sql, params = []) {
      return afterHook(hooks.run?.(sql, params), () => {
        const result = db.prepare(sql).run(...params as SQLInputValue[]);
        return { changes: Number(result.changes) };
      });
    },
    all<T>(sql: string, params: readonly unknown[] = []) {
      return afterHook(hooks.select?.(sql), () => db.prepare(sql).all(...params as SQLInputValue[]) as T[]);
    },
    first<T>(sql: string, params: readonly unknown[] = []) {
      return afterHook(hooks.select?.(sql), () => (db.prepare(sql).get(...params as SQLInputValue[]) as T | undefined) ?? null);
    }
  });
}

import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { D1ReportIndexStoreV3 } from "./v3/storage/report-index";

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

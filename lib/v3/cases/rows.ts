import { existsSync, readFileSync } from "node:fs";
import { parseCorrectionsLedger, reportCorrections } from "../../corrections-ledger-model";
import { parseStrictJson } from "../../strict-json";
import { sha256BytesHex } from "../../sha256";
import type { CaseRows } from "./library";
import { cases, type PublicCase } from "./questions";

// Build time only. Fixed public paths and literal row addresses come from
// the reviewed list. No path or pointer comes from a visitor or a report.
export function selectRows(item: PublicCase, bytes: Uint8Array) {
  if (sha256BytesHex(bytes) !== item.sha256) throw new Error("Source changed. Revisit " + item.slug);
  const data = parseStrictJson(new TextDecoder("utf-8", { fatal: true }).decode(bytes), 8_000_000);
  const rows: Record<string, string> = {};
  for (const pointer of new Set(item.questions.flatMap(q => q.rows))) {
    let row: unknown = data;
    for (const key of pointer.slice(1).split("/")) {
      if (!row || typeof row !== "object" || !Object.hasOwn(row, key)) throw new Error("Missing source row " + pointer);
      row = (row as Record<string, unknown>)[key];
    }
    rows[pointer] = JSON.stringify(row, null, 2);
  }
  return rows;
}

// The rotating seed retires files. Keep just the cited rows as reviewed
// exhibits. History checks reconstruct them from the pinned Git originals.
export function caseRows(): CaseRows {
  const ledger = parseCorrectionsLedger(parseStrictJson(readFileSync("public/corrections.json", "utf8"), 2_000_000));
  const file = readFileSync("lib/v3/cases/reviewed-rows.json");
  if (sha256BytesHex(file) !== "458801b9f488b52545e37141a11e40547e39a75e8faa1259e5b6885b0151b94b") {
    throw new Error("Review the new public source rows");
  }
  const exhibits = JSON.parse(file.toString("utf8")) as CaseRows;
  const output: CaseRows = {};
  for (const item of cases) {
    if (!item.reportId) {
      output[item.slug] = selectRows(item, readFileSync("docs/experiments/reference/mozilla.json"));
      continue;
    }
    const state = reportCorrections(ledger, item.reportId);
    if (state.suppressIndexing || state.subjectEvents.some(e => e.state !== "active")) throw new Error("Review corrections before publishing");
    const path = "public/v3/reports/" + item.reportId + ".json";
    const rows = exhibits[item.slug];
    if (!rows || (existsSync(path) && JSON.stringify(selectRows(item, readFileSync(path))) !== JSON.stringify(rows))) {
      throw new Error("Check the published rows for " + item.slug);
    }
    output[item.slug] = rows;
  }
  return output;
}

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { compareDesigns, decide, design } from "../research/v3-fieldwork/comparison-design";

test("the frozen comparison study replays and never replaces a failed confirmation with a new selection", () => {
  const file = (s: string) => readFileSync("research/v3-fieldwork/" + s);
  const hash = (s: string) => createHash("sha256").update(file(s)).digest("hex");
  assert.equal(hash("comparison-design.ts"), "cb9acdd44d2ed86b86573b7e84f345edf0b644b162c87c7310022ff2fbeea8ec");
  const path = "comparison-design-2026-12-27.json";
  assert.equal(hash(path), "f20d36404e2d2ce1a46e8973fb1fddcf39e29378a75b4277902cff55146510aa");
  const result = compareDesigns();
  assert.deepEqual(JSON.parse(file(path).toString()), result);
  for (const row of result.results) {
    const [describe, fixed, selected] = row.arms;
    assert.equal(describe.advice, 0);
    assert.equal(selected.incomplete, describe.incomplete);
    assert.equal(fixed.incomplete, describe.incomplete);
    for (const arm of row.arms) {
      assert.equal(arm.advice + arm.abstained, row.cases);
      assert.equal(arm.wrong + arm.correct, arm.advice);
      assert.ok(arm.visits <= design.ceiling * row.cases && arm.ms <= design.deadlineMs * row.cases);
      if (["reversal", "on-reopening", "page-specific"].includes(row.family)) assert.equal(arm.advice, 0);
    }
    if (row.family === "gpc" || row.family === "refusal") assert.equal(selected.correct, row.cases);
    if (row.family === "bursts") {
      assert.ok(fixed.error! > design.maxError && selected.error! > design.maxError);
    }
  }
  const active = { mode: "default", active: true, quiet: false, known: true, visits: 2, ms: 20000 } as const;
  const quiet = { ...active, mode: "gpc", active: false, quiet: true } as const;
  const refusal = { ...quiet, mode: "refusal" } as const;
  const input: Parameters<typeof decide>[0] = {
    primary: [active, quiet, refusal, refusal, quiet, active], used: 39, elapsed: 398000, baseline: active,
    confirmations: new Map()
  };
  input.confirmations.set("gpc", { ...quiet, quiet: false });
  input.confirmations.set("refusal", refusal);
  assert.equal(decide(input, "select-confirm").picked, "gpc");
  assert.equal(decide(input, "select-confirm").guidance, null);
  input.confirmations.set("gpc", quiet);
  assert.equal(decide(input, "select-confirm").guidance, "gpc");
  assert.equal(decide({ ...input, elapsed: 710000 }, "select-confirm").guidance, null);
  assert.equal(decide({ ...input, used: 51 }, "select-confirm").guidance, null);
});

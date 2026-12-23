import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  MAX_SCAN_DURATION_MS,
  QUEUE_TIMEOUT_MS,
} from "./scan-deadlines";
import { QUEUE_TIMEOUT_MS as SERVER_QUEUE_TIMEOUT_MS } from "./scan-limits";
test("the server enforces the same numbers the browser sizes its wait from", () => {
  assert.equal(SERVER_QUEUE_TIMEOUT_MS, QUEUE_TIMEOUT_MS);
  assert.equal(MAX_SCAN_DURATION_MS, 45_000);
  // The scanner does not export its visit budget, so what can be held is that
  // it reads the shared one and keeps no second definition to drift from it.
  const scanner = readFileSync(path.join(process.cwd(), "lib/scanner.ts"), "utf8");
  assert.match(scanner, /import \{ MAX_SCAN_DURATION_MS \} from "\.\/scan-deadlines";/);
  assert.doesNotMatch(scanner, /\bMAX_SCAN_DURATION_MS\s*=/);
});

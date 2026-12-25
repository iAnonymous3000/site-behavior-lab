import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { sliceToNext } from "./source-markers";

const WORKER = "cloudflare/container-worker.ts";
const worker = readFileSync(path.join(process.cwd(), "cloudflare", "container-worker.ts"), "utf8");

test("the public Worker cannot request legacy preparation or register an accepted scan", () => {
  assert.doesNotMatch(worker, /\b(?:submitDurableScanJob|recordAcceptedScanJob|finalizeDurableScanJobAdmission)\b/);
  assert.doesNotMatch(worker, /\/prepare(?=[`"'])/);
  // These RPC definitions remain for compatibility. Calls through the Worker
  // would reintroduce the retired preparation protocol.
  for (const rpc of [
    "findCommittedScanAdmission", "reserveDurablePreparationSlot",
    "recordDurablePreparationRefusal", "releaseDurablePreparationSlot"
  ]) {
    assert.doesNotMatch(worker, new RegExp(`(?:\\.\\s*|\\[\\s*['"])${rpc}\\b`), rpc);
  }
});

test("the Durable Object takes the slot inside one transaction", () => {
  // A read-then-write across the RPC boundary would reintroduce exactly the
  // race the reservation exists to close.
  const body = sliceToNext(
    worker,
    "reserveDurablePreparationSlot(input:",
    "releaseDurablePreparationSlot(input:",
    WORKER
  );
  assert.match(body, /this\.ctx\.storage\.transactionSync\(/);
  assert.match(body, /reserveDurablePreparationInStore\(/);
});

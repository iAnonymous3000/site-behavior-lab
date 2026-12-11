import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { sliceToNext } from "./source-markers";

const WORKER = "cloudflare/container-worker.ts";
const worker = readFileSync(path.join(process.cwd(), "cloudflare", "container-worker.ts"), "utf8");
const model = readFileSync(path.join(process.cwd(), "docs", "scan-job-model.md"), "utf8");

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

test("the activation gate is recorded as closed rather than still pending", () => {
  // The source comment and the model doc both used to say the unbounded peek
  // "is acceptable only while SITE_BEHAVIOR_LAB_DURABLE_JOBS=0". Leaving that
  // in place would tell the next reader the flag is still blocked.
  assert.doesNotMatch(worker, /acceptable only while `?SITE_BEHAVIOR_LAB_DURABLE_JOBS=0/);
  assert.doesNotMatch(worker, /is an ACTIVATION GATE for that flag/);
  assert.doesNotMatch(model, /Before `SITE_BEHAVIOR_LAB_DURABLE_JOBS=1`, either reserve the quota slot/);
  assert.match(model, /bound in-flight uncommitted preparations/i);
});

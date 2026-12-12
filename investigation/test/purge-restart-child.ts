// Only a synthetic snapshot crosses the process boundary. The child has no
// parent registration, actor, open case, upload history or cached deletion state.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { deserialize } from "node:v8";
import { openCase } from "../core/case-store";
import { disposablePurgeCase } from "./disposable-purge";
import { CASE_A, verifiedOwnerActor } from "./log-fixture";

async function resume() {
  const { snapshot, anchor, atMs } = deserialize(readFileSync(0));
  const trial = disposablePurgeCase(CASE_A, { snapshot, anchor });
  const objects = trial.stores.evidence.objects;
  const deleted: string[] = [];
  const remove = objects.delete.bind(objects);
  objects.delete = (path) => {
    deleted.push(path);
    return remove(path);
  };
  const owner = await verifiedOwnerActor();
  const result = await trial.purge(owner, atMs);
  assert.equal(result.ok, true);
  assert.equal(result.tier, "SUMMARY_ONLY");
  const checkpoint = trial.checkpoint();
  assert.equal(checkpoint?.head, trial.stores.head.value);
  assert.deepEqual(await trial.purge(owner, atMs), result);
  assert.deepEqual(trial.checkpoint(), checkpoint);
  const ordinary = await openCase(trial.stores, CASE_A);
  assert.ok(!ordinary.ok && ordinary.refusal === "evidence-missing");
  process.stdout.write(JSON.stringify({ checkpoint, deleted, remaining: [...objects.keys()].sort() }));
}

resume().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

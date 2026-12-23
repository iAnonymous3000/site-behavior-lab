import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  HOLD_WORLD, SMALL_WORLD, STREAM_WORLD, STREAM_WORLD_PREFIX, TWO_WORKER_WORLD,
  realCodeHearsStep, stepsOf
} from "./fv-worker-model";
import { underReplayClock, WholeReplay } from "./fv-worker-model-replay";
import * as attacher from "./shared-worker-attacher";
import * as realm from "./worker-fingerprint-realm";

type ExportedWorld = {
  labels: string[];
  tree: Array<[number, number, ...unknown[]]>;
  traces: { cover: number[]; coverLabels: number };
};

// Replay only the exported coverage paths. Each command and reply goes
// through the real thread, including the disabled-debugger barrier. This
// does not prove the environmental assumptions of the historical model.
const { worlds } = JSON.parse(readFileSync("specs/worker-hold/conformance.json", "utf8")) as {
  worlds: Record<string, ExportedWorld>;
};

for (const world of [HOLD_WORLD, STREAM_WORLD, TWO_WORKER_WORLD, SMALL_WORLD]) {
  test(`worker replay matches the recorded command sequence in the ${world.name} model`, async () => {
    const { labels, tree, traces } = worlds[world.name];
    const covered = new Set<number>();
    let comparisons = 0;
    await underReplayClock(async clock => {
      for (const leaf of traces.cover) {
        const sequence: string[] = [];
        for (let index = leaf; index > 0;) {
          const [parent, label] = tree[index];
          assert.ok(parent >= 0 && parent < index);
          covered.add(label);
          sequence.push(labels[label]);
          index = parent;
        }
        sequence.reverse();
        const trace = () => ({ world: world.name, sequence });
        const replay = await WholeReplay.open(clock, { attacher, realm }, world.workers);
        try {
          replay.main.treesComeLate = sequence.some(label => label.includes("documents-late"));
          if (world.startReleased) {
            for (const step of STREAM_WORLD_PREFIX.flatMap(stepsOf)) {
              if (realCodeHearsStep(step.name)) await replay.step(step, trace);
            }
          }
          for (const step of sequence.flatMap(stepsOf)) await replay.step(step, trace);
          comparisons += replay.thread.compared;
        } finally {
          replay.close();
        }
      }
    });
    assert.ok(comparisons > 0);
    assert.equal(covered.size, traces.coverLabels);
  });
}

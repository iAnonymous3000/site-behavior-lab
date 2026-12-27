import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { compareOrders, exact } from "../research/v3-fieldwork/visit-order";

test("the visit order comparison replays every case, including missing and censored trials", () => {
  const files = (name: string) => readFileSync("research/v3-fieldwork/visit-order" + name);
  const digest = (name: string) => createHash("sha256").update(files(name)).digest("hex");
  assert.equal(digest("-plan.md"), "c49c819fe218b211f62daa3430fbc3849f62ba947c2ffa046e1eb385782129fc");
  assert.equal(digest(".ts"), "ca4493f63980f8791d7012329cafbc2d85a224a3fb6f8852f8e703c6752ef4d3");
  assert.equal(digest("-2026-12-27.json"), "1eb029c51b5cf0ef77e1a175c25042c02916e86f208f0cffec8be15531e26efd");
  const replay = compareOrders();
  assert.deepEqual(replay, JSON.parse(files("-2026-12-27.json").toString()));
  assert.equal(replay.fieldAccuracy, null);
  assert.equal(replay.orders, 720);
  for (const { counts, family, cases } of replay.simulated) for (const c of counts) {
    assert.equal(c.raw, c.rejected + c.attempts);
    assert.ok(c.correct + c.wrong <= Math.min(c.attempts, c.complete));
    assert.ok(c.visits <= cases * 52 && c.ms <= cases * 720000);
    if (family === "incomplete") assert.ok(c.complete < cases);
    if (family === "deadline") assert.ok(c.rejected > 0);
    if (family === "gpc" || family === "refusal") assert.equal(c.correct, cases);
    if (family === "active" || family === "silent") assert.equal(c.raw, 0);
  }
  const rates = (name: string) => replay.exact.find(e => e.name === name)!.rates;
  const burst = rates("burst-reset");
  assert.ok(burst.every(r => r.confirmed.mean > .02));
  assert.ok(burst[0].raw.mean > burst[1].raw.mean && burst[1].raw.mean > burst[2].raw.mean);
  const cycle = rates("cycle-5");
  assert.ok(cycle.slice(1).every(r => r.raw.mean > cycle[0].raw.mean + .01));
  assert.ok(rates("cycle-3")[1].confirmed.mean > .02);
  assert.ok(rates("cycle-2")[2].confirmed.mean > .02);
});

test("inclusion-exclusion agrees with direct enumeration of 720 × 720 independent orders", () => {
  const a = [.3,.5,.4,.6,.85,.91], b = [.95,.23,.34,.73,.25,.38];
  function enumerate(values: number[], start = 0, result: number[][] = []): number[][] {
    if (start === values.length) result.push([...values]);
    for (let i = start; i < values.length; i++) {
      [values[i], values[start]] = [values[start], values[i]];
      enumerate(values, start + 1, result);
      [values[i], values[start]] = [values[start], values[i]];
    }
    return result;
  }
  const first = enumerate(a), second = enumerate(b);
  let sum = 0;
  for (const x of first) for (const y of second) {
    let none = 1;
    for (const i of [1,3,4,5]) none *= 1 - (1-x[i]) ** 2 * (1-y[i]) ** 2;
    sum += x[0] ** 2 * y[0] ** 2 * (1 - none);
  }
  const rate = exact(a, b, [.3,.5])[2];
  assert.ok(Math.abs(rate.raw - sum / 720 ** 2) < 1e-11);
  assert.ok(Math.abs(rate.confirmed - rate.raw * (.09 * .25 + .25 * .49) / 2) < 1e-12);
});

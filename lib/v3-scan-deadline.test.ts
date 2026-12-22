import assert from "node:assert/strict";
import { test } from "node:test";
import type { Browser } from "playwright";
import { toPublicError } from "./public-errors";
import { scanSiteV3 } from "./v3/scanner";

// An in-flight browser launch can advance the wall clock to the next
// millisecond before the event loop advances its timer clock. A second
// timer for the remaining scan budget would then fire one tick too soon.
for (const armDeadlineMs of [3, 10, 20]) {
  test(`a ${armDeadlineMs} ms arm under a 10 ms scan respects the earlier deadline and its owner`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let wallTime = Date.now();
    t.mock.method(Date, "now", () => wallTime);
    let started = false;
    const stalled = {
      version: () => "159.0.0.0",
      isConnected: () => true,
      newContext() {
        started = true;
        return new Promise(() => {});
      }
    } as unknown as Browser;
    const result = scanSiteV3({ url: "http://127.0.0.1:9/" }, {
      allowLoopbackFixture: true,
      adblockEngine: null,
      get browser() {
        wallTime += 1;
        return stalled;
      },
      scanDeadlineMs: 10,
      armDeadlineMs
    }).then((report) => report.leadArm.loadOutcome, toPublicError);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.ok(started);
    t.mock.timers.tick(9);
    await new Promise<void>((resolve) => setImmediate(resolve));
    t.mock.timers.tick(1);
    if (armDeadlineMs < 10) {
      assert.equal(await result, "timeout");
    } else {
      assert.deepEqual(await result, { status: 504, message: "The scan timed out. A visit may already have run. Starting again makes a new visit." });
    }
  });
}

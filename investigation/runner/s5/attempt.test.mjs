// Hermetic attempt lifecycle. Only this test process sees the synthetic browser,
// recorder and /proc. No connection to the container or a browser is made.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { test } from "node:test";
import { EXIT, runAttempt } from "./runner/core.mjs";
import { COMMANDS } from "./runner/recorder.mjs";

function harness(t) {
  const events = [], signals = [], commands = [], stored = [];
  const settings = { browser: false, stuck: false, port: true, overflow: false, conflict: 0 };
  let now = 1000;
  t.mock.method(Date, "now", () => now);
  t.mock.method(process, "kill", (pid, signal) => {
    assert.equal(pid, 101);
    signals.push(signal);
    if (signal === "SIGKILL" || !settings.stuck) settings.browser = false;
  });
  const { readFileSync, readdirSync } = fs;
  t.mock.method(fs, "readdirSync", (name, ...rest) => {
    if (name !== "/proc") return readdirSync(name, ...rest);
    if (signals.length) now += 11_000;
    return settings.browser ? ["101"] : [];
  });
  t.mock.method(fs, "readFileSync", (name, ...rest) => {
    if (name === "/proc/101/cmdline") return "/opt/chrome-headless-shell\0" + (settings.port ? "--remote-debugging-port=9222\0" : "");
    if (String(name).startsWith("/proc/")) return "TEST=1\0";
    return readFileSync(name, ...rest);
  });
  t.mock.method(childProcess, "spawn", (_command, args) => {
    commands.push(args[1]);
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill() {} });
    queueMicrotask(() => {
      now += 500;
      if (settings.overflow) child.stdout.emit("data", { length: 64 * 1024 * 1024 + 1 });
      else child.stdout.emit("data", Buffer.from("{}"));
      child.emit("close", settings.overflow ? null : 0, settings.overflow ? "SIGKILL" : null);
    });
    return child;
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const browser = new EventEmitter();
  const frame = { url: () => "https://synthetic.invalid/" };
  const page = Object.assign(new EventEmitter(), {
    mainFrame: () => frame,
    context: () => ({ browser: () => browser, newCDPSession: async () => ({
      send: async () => ({ targetInfo: { targetId: "page" } }), detach: async () => {}
    }) })
  });
  let head = "zero";
  const world = {
    plan: { caseId: "a".repeat(32), attemptId: "b".repeat(32), identity: "c".repeat(64), slot: "B1", arm: "baseline", visitDeadlineMs: 120_000 },
    build: { buildCommit: "d".repeat(40), identityDigest: "c".repeat(64), recorderRelease: "6.8.0" },
    references: { references: [], sha256: "e".repeat(64) }, siteKey: "synthetic.invalid",
    isScanFailureCause: value => value === "host-lookup-timeout",
    startRecorderGuard: async () => ({ port: 9999, close() {} }),
    shapes: {
      readObserveOutput680: () => ({ armedAtMs: 1100, endedAtMs: 1500, endReason: "window_elapsed", cleanup: "confirmed" }),
      readInspectOutput680: () => ({}), isShapeRefusal: () => false
    },
    progress() {},
    client: {
      token: async () => ({ ok: true, token: "1".repeat(64), head }),
      write: async (_id, _token, current, event) => {
        assert.equal(current, head);
        if (settings.conflict > 0) { settings.conflict--; head += "c"; return { ok: false, refusal: "conflict", head }; }
        events.push(event);
        head += "e";
        return { ok: true, head };
      },
      object: async (_id, _token, bytes) => {
        stored.push(bytes);
        return { ok: true, digest: createHash("sha256").update(bytes).digest("hex") };
      }
    },
    scanner: { scanSiteWithMeasurement: async (_payload, { investigationSeam: seam }) => {
      settings.browser = true;
      if (seam.pageReady) {
        await seam.pageReady(page);
        page.emit("request", { isNavigationRequest: () => true, frame: () => frame, url: frame.url });
        page.emit("framenavigated", frame);
        now += 100;
        await seam.afterEnvelope();
      }
      return { result: {} };
    } },
    liveAttemptRows: async ({ outputs }) => {
      settings.outputs = outputs;
      return {
        ok: true, completion: { outcome: "usable", reason: null },
        rows: outputs.map(({ instrument, bytes }) => ({ instrument, digest: createHash("sha256").update(bytes).digest("hex") })),
        events: [{ type: "evidence-recorded" }]
      };
    }
  };
  const run = async (instrumented = false) => {
    if (instrumented) Object.assign(world.plan, { arm: "instrumented", slot: "I1" });
    const result = await runAttempt(world);
    return { ...result, reason: events.find(e => e.type === "attempt-finished")?.data.reason,
      cleanup: events.find(e => e.type.startsWith("cleanup-"))?.type };
  };
  return { run, settings, world, events, signals, commands, stored, page, browser };
}

test("one conflict retries at the new head and storage runs only once", async t => {
  const h = harness(t);
  h.settings.conflict = 1;
  const result = await h.run();
  assert.equal(result.exit, EXIT.ok);
  assert.equal(result.cleanup, "cleanup-confirmed");
  assert.equal(h.stored.length, 2);
  assert.deepEqual(h.events.map(e => e.type), ["capture-began", "source-recorded", "capture-finished", "evidence-recorded", "attempt-finished", "cleanup-confirmed"]);
});

test("a second conflict stops the attempt before the visit", async t => {
  const h = harness(t);
  h.settings.conflict = 2;
  assert.equal((await h.run()).exit, EXIT.writeRefused);
  assert.equal(h.events.length, 0);
  assert.equal(h.settings.browser, false);
});

test("start failures consume exactly two retries before the final failure", async t => {
  const h = harness(t);
  let starts = 0;
  h.world.start = async () => { starts++; throw new Error("start"); };
  const result = await h.run();
  assert.equal(starts, 3);
  assert.equal(result.reason, "start-failed");
  assert.equal(result.cleanup, "cleanup-confirmed");
  assert.equal(h.events.filter(e => e.type === "attempt-start-retried").length, 2);
  assert.equal(h.stored.length, 0);
});

for (const [kind, reason] of [["crash", "page-crashed"], ["disconnect", "browser-lost"]]) {
  test("a broken instrumented visit records no objects and leaves cleanup unconfirmed on " + kind, async t => {
    const h = harness(t);
    h.world.scanner.scanSiteWithMeasurement = async (_input, { investigationSeam }) => {
      h.settings.browser = true;
      await investigationSeam.pageReady(h.page);
      if (kind === "crash") h.page.emit("crash");
      else h.browser.emit("disconnected");
      throw new Error("sensitive detail");
    };
    const result = await h.run(true);
    assert.equal(result.exit, EXIT.broken);
    assert.equal(result.reason, reason);
    assert.equal(result.cleanup, "cleanup-unconfirmed");
    assert.equal(h.stored.length, 0);
    assert.deepEqual(h.signals, ["SIGKILL"]);
  });
}

for (const [failureCause, reason] of [["host-lookup-timeout", "visit-failed-host-lookup-timeout"], ["sensitive-detail", "visit-failed"]]) {
  test("only a declared visit error is carried through to " + reason, async t => {
    const h = harness(t);
    h.world.scanner.scanSiteWithMeasurement = async () => {
      h.settings.browser = true;
      throw Object.assign(new Error("sensitive detail"), { failureCause });
    };
    const result = await h.run();
    assert.equal(result.reason, reason);
    assert.equal(result.exit, EXIT.failed);
    assert.equal(result.cleanup, "cleanup-confirmed");
    assert.doesNotMatch(JSON.stringify(h.events), /sensitive/);
    assert.equal(h.stored.length, 0);
  });
}

test("an otherwise usable result cannot confirm a browser that did not close", async t => {
  const h = harness(t);
  h.settings.stuck = true;
  const result = await h.run();
  assert.equal(result.exit, EXIT.failed);
  assert.equal(result.cleanup, "cleanup-unconfirmed");
  assert.deepEqual(h.signals, ["SIGTERM", "SIGKILL"]);
});

test("the scanner window ends at its envelope, before the recorder finishes", async t => {
  const h = harness(t);
  const result = await h.run(true);
  assert.equal(result.exit, EXIT.ok);
  assert.deepEqual(h.commands, [COMMANDS.observe.cli, COMMANDS.inspect.cli]);
  const [scanner, , inspect, record] = h.settings.outputs;
  const envelope = JSON.parse(record.bytes).times.envelope.atMs;
  assert.equal(envelope, 1100);
  assert.equal(scanner.window.endMs, envelope);
  assert.ok(inspect.window.endMs > envelope);
});

for (const [key, value, reason] of [["port", false, "recorder-port-unavailable"], ["overflow", true, "recorder-output-over-limit"]]) {
  test("record why the runner could not collect data on " + key, async t => {
    const h = harness(t);
    h.settings[key] = value;
    const result = await h.run(true);
    assert.equal(result.reason, reason);
    assert.equal(h.stored.length, 0);
    assert.equal(result.cleanup, "cleanup-confirmed");
  });
}

test("capture refusal exposes only a fixed part name", async t => {
  const h = harness(t);
  h.world.liveAttemptRows = async () => ({ ok: false, refusal: "capture-record-refused", at: "capture-record: times.recorder" });
  assert.equal((await h.run()).reason, "capture-record-refused-times");
  assert.equal(h.stored.length, 0);
});

test("an unfamiliar refusal location never enters the owner log", async t => {
  const h = harness(t);
  h.world.liveAttemptRows = async () => ({ ok: false, refusal: "capture-record-refused", at: "capture-record: sensitive-detail" });
  assert.equal((await h.run()).reason, "capture-record-refused");
  assert.doesNotMatch(JSON.stringify(h.events), /sensitive/);
});

test("a recorder that cannot confirm cleanup breaks an instrumented attempt", async t => {
  const h = harness(t);
  h.world.shapes.readObserveOutput680 = () => ({ endReason: "window_elapsed", cleanup: "unconfirmed" });
  const result = await h.run(true);
  assert.equal(result.reason, "observation-ended");
  assert.equal(result.cleanup, "cleanup-unconfirmed");
  assert.equal(h.stored.length, 0);
});

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import type { Browser } from "playwright";
import { SCANNER_CLEANUP_TIMEOUT_MS } from "./scanner-resource-lifecycle";
import { runScanArmV3 } from "./v3/scanner/run-arm";
import { canCompareArmsV3 } from "./v3/scanner/summary";

const destination = "https://destination.example/shop";
const flush = () => new Promise<void>(resolve => setImmediate(resolve));

// Feed a real CDP collector and stop at a known Playwright command. Context
// close can interrupt a pending evaluation, or leave it unanswered indefinitely.
function startVisit(stage: "scroll" | "consent API read" | "navigation" | "typing") {
  const deadline = new AbortController();
  const caller = new AbortController();
  const pending = Promise.withResolvers<boolean>();
  let waiting = false;
  const stall = () => {
    waiting = true;
    return pending.promise;
  };
  const cdp = Object.assign(new EventEmitter(), {
    send: async () => ({}),
    detach: async () => {}
  });
  let pageUrl = destination;
  const frame = {
    url: () => pageUrl,
    isDetached: () => false,
    evaluateHandle: async () => ({ evaluate: async () => ({ detected: false }), dispose: async () => {} }),
    evaluate: async (_fn: unknown, key?: unknown) => {
      if (key && typeof key === "object" && "canary" in key) {
        cdp.emit("Network.requestWillBeSent", {
          requestId: "input", type: "Fetch",
          request: { url: "https://recipient.example/", method: "POST", postData: String(key.canary) }
        });
        cdp.emit("Network.responseReceived", { requestId: "input", response: { status: 204 } });
        await stall();
        return { fieldsTyped: 1, fieldsAttempted: 1, readbackFailedFields: 0, shadowDomFieldsTyped: 0, fieldTypes: ["email"] };
      }
      if (!key || typeof key !== "object" || !("key" in key)) return { local: [], session: [] };
      return {
        localOk: true, sessionOk: true, local: [{ key: "cart", bytes: 4 }], session: [],
        localOmitted: 0, sessionOmitted: 0, fp: { events: [], droppedEvents: 0 }
      };
    }
  };
  const page = Object.assign(new EventEmitter(), {
    url: frame.url,
    isClosed: () => false,
    mainFrame: () => frame,
    frames: () => [frame],
    workers: () => [],
    title: async () => "Shop",
    evaluate: async (_fn: unknown, arg?: unknown) => {
      if (typeof arg === "boolean") return false;
      if (typeof arg === "number") return stall();
      return { available: true, value: "A local shop" };
    },
    evaluateHandle: async () => ({ evaluate: stall, dispose: async () => {} }),
    goto: async () => {
      const doc = { requestId: "doc", type: "Document", frameId: "main", loaderId: "first" };
      cdp.emit("Network.requestWillBeSent", { ...doc, request: { url: destination, method: "GET" } });
      cdp.emit("Network.responseReceived", { ...doc, response: { status: 200 } });
      cdp.emit("Page.frameNavigated", { frame: { id: "main", loaderId: "first" } });
      cdp.emit("Network.requestWillBeSent", { requestId: "omitted", request: { url: destination + "/icon", method: "GET" } });
      if (stage === "navigation") {
        await stall();
        pageUrl = "https://too-late.example/";
        return { status: () => 500 };
      }
      return { status: () => 200 };
    },
    waitForLoadState: async () => {}
  });
  let closes = 0;
  const context = Object.assign(new EventEmitter(), {
    newPage: async () => page,
    newCDPSession: async () => cdp,
    serviceWorkers: () => [],
    addInitScript: async () => {},
    cookies: async () => [],
    close: async () => { closes++; }
  });
  const result = runScanArmV3({
    browser: { newContext: async () => context } as unknown as Browser,
    armId: "baseline", label: "Baseline", targetUrl: "https://start.example/",
    conditions: {
      device: "desktop", gpcEnabled: false, shieldsMode: "off", consentMode: "observe",
      scrollCheck: stage === "scroll", activeInputProbe: stage === "scroll" || stage === "typing", policyCheck: true
    },
    allowLoopbackFixture: true, adblockEngine: null, passiveDwellMs: 1, maxRequests: stage === "typing" ? 3 : 1,
    armDeadlineSignal: deadline.signal, signal: caller.signal
  });
  return { result, deadline, caller, pending, cdp, waiting: () => waiting, closes: () => closes };
}

for (const [stage, stuck] of [["scroll", false], ["scroll", true], ["consent API read", true]] as const) {
  test(`an arm deadline preserves the visit when ${stage} ${stuck ? "stalls" : "answers promptly"}`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
    const visit = startVisit(stage);
    await flush();
    t.mock.timers.tick(1);
    await flush();
    assert.equal(visit.waiting(), true);
    visit.deadline.abort();
    if (!stuck) visit.pending.resolve(true);
    await flush();
    t.mock.timers.tick(SCANNER_CLEANUP_TIMEOUT_MS);
    await flush();
    const { arm } = await visit.result;
    assert.equal(arm.loadOutcome, "timeout");
    assert.equal(arm.httpStatus, 200);
    assert.equal(arm.finalUrl, destination);
    assert.deepEqual(arm.network.map(r => [r.url, r.status, r.thirdParty]), [[destination, 200, false]]);
    assert.deepEqual(arm.probes.network, { status: "partial", reason: "request-cap-reached", omittedCount: 1 });
    assert.equal(arm.summary.totalRequests, 1);
    assert.deepEqual(arm.phases.map(p => [p.name, p.status]), [
      ["passive-load", "completed"], ["consent-choice", "completed"],
      ["scroll-interaction", stage === "scroll" ? "partial" : "skipped"],
      ["active-input", "skipped"], ["policy-check", "skipped"]
    ]);
    if (stage === "scroll") assert.equal(arm.phases[2].reason, "arm-deadline-exceeded");
    else assert.deepEqual(arm.storage.map(s => s.keyOrStore), ["cart"]);
    assert.equal(Object.values(arm.probes).some(p => p.status === "complete"), false);
    assert.equal(canCompareArmsV3(arm, arm), false);
    assert.equal(visit.closes(), 1);
    const frozen = structuredClone(arm);
    visit.cdp.emit("Network.responseReceived", { requestId: "doc", response: { status: 500 } });
    visit.pending.reject(new Error("browser closed"));
    await flush();
    assert.deepEqual(arm, frozen);
    assert.equal(visit.closes(), 1);
  });
}

for (const late of ["absent", "fulfilled", "rejected"] as const) {
  test(`a committed document survives an arm deadline when the navigation reply is ${late}`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
    const visit = startVisit("navigation");
    await flush();
    assert.equal(visit.waiting(), true);
    visit.deadline.abort();
    if (late === "fulfilled") visit.pending.resolve(true);
    if (late === "rejected") visit.pending.reject(new Error("page closed"));
    await flush();
    t.mock.timers.tick(SCANNER_CLEANUP_TIMEOUT_MS);
    const { arm } = await visit.result;
    assert.equal(arm.loadOutcome, "timeout");
    assert.equal(arm.finalUrl, destination);
    assert.equal(arm.httpStatus, 200);
    assert.equal(arm.network[0].status, 200);
    assert.equal(arm.phases[0].status, "partial");
    assert.ok(arm.phases.slice(1).every(p => p.status === "skipped"));
  });
}

test("a caller abort while draining a timed-out arm still rejects the scan", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  const visit = startVisit("scroll");
  await flush();
  t.mock.timers.tick(1);
  await flush();
  assert.equal(visit.waiting(), true);
  visit.deadline.abort();
  visit.caller.abort();
  t.mock.timers.tick(SCANNER_CLEANUP_TIMEOUT_MS);
  await assert.rejects(visit.result, /aborted by caller/);
  assert.equal(visit.closes(), 1);
});

for (const acknowledged of [true, false]) {
  test(`a typing request at the deadline requires a confirmed field (acknowledged = ${acknowledged})`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
    const visit = startVisit("typing");
    await flush();
    t.mock.timers.tick(1);
    await flush();
    assert.equal(visit.waiting(), true);
    visit.deadline.abort();
    if (acknowledged) visit.pending.resolve(true);
    await flush();
    t.mock.timers.tick(SCANNER_CLEANUP_TIMEOUT_MS);
    const { arm, sentinelsUsed } = await visit.result;
    assert.equal(arm.loadOutcome, "timeout");
    assert.equal(arm.phases[3].status, "partial");
    assert.equal(arm.keystrokes.leaks.length, acknowledged ? 1 : 0);
    assert.equal(arm.keystrokes.fieldsTyped, acknowledged ? 1 : 0);
    assert.equal(sentinelsUsed.length, 1);
    assert.equal(JSON.stringify(arm).includes(sentinelsUsed[0]), false);
    visit.pending.resolve(true);
    await flush();
    assert.equal(arm.keystrokes.fieldsTyped, acknowledged ? 1 : 0);
  });
}

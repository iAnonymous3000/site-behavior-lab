import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test, type TestContext } from "node:test";
import type { BrowserContext, Page } from "playwright";
import { makeCompleteProbesV3 } from "./v3-test-fixtures";
import { buildSentinelEncodingsV3, detectKeystrokeLeaksV3 } from "./v3/probes/keystroke-probe";
import { CdpSessionCollectorV3, MAX_V3_WEBSOCKETS } from "./v3/scanner/cdp-session";
import { resolveNetworkCoverageV3 } from "./v3/scanner/probe-coverage";

const canary = "sblcanary1122334455667788";

async function fixture(t: TestContext) {
  const cdp = Object.assign(new EventEmitter(), { async send() { return {}; }, async detach() {} });
  const collector = new CdpSessionCollectorV3({
    page: { workers: () => [], on() {} } as unknown as Page,
    context: { serviceWorkers: () => [], on() {}, newCDPSession: async () => cdp } as unknown as BrowserContext,
    firstPartyHost: "shop.example", shieldsMode: "off", adblockEngine: null, startedAtEpochMs: Date.now()
  });
  assert.ok(await collector.attach());
  t.after(() => collector.detach());
  const open = (requestId: string) =>
    cdp.emit("Network.webSocketCreated", { requestId, url: "wss://tracker.example/stream" });
  const send = (requestId: string, payloadData?: string) =>
    cdp.emit("Network.webSocketFrameSent", { requestId, response: { opcode: 1, payloadData } });
  for (let i = 1; i <= MAX_V3_WEBSOCKETS; i++) open(String(i));

  function capture(fieldsTyped = 1, initial = makeCompleteProbesV3()) {
    const snapshot = collector.snapshotNetworkEvidence("https://shop.example/", fieldsTyped > 0);
    const probes = resolveNetworkCoverageV3(initial, {
      ...snapshot, fieldsTyped, hasUnobservedWorkers: false, workerChannelUnavailable: false
    });
    return { snapshot, probes };
  }
  return { collector, cdp, open, send, capture };
}

test("an outgoing typing frame beyond the connection limit prevents a clean negative", async t => {
  const { collector, open, send, capture } = await fixture(t);
  open("overflow");
  collector.setPhase("active-input");
  send("overflow", canary);
  const { snapshot, probes } = capture();
  assert.equal(snapshot.websockets.length, MAX_V3_WEBSOCKETS);
  assert.equal(snapshot.omittedActiveInputWs, 0);
  assert.equal(snapshot.omittedUntrackedActiveInputWs, 1);
  assert.deepEqual(snapshot.keystrokeCandidates, []);
  assert.deepEqual(probes.network, { status: "complete" });
  assert.deepEqual(probes.websockets, { status: "partial", reason: "websocket-cap-reached", omittedCount: 1 });
  assert.deepEqual(probes.keystrokes, { status: "partial", reason: "websocket-cap-reached", omittedCount: 1 });
});

test("passive, incoming and empty frames on omitted connections leave typing coverage intact", async t => {
  const { collector, cdp, open, send, capture } = await fixture(t);
  open("overflow");
  send("overflow", "before typing");
  collector.setPhase("active-input");
  cdp.emit("Network.webSocketFrameReceived", { requestId: "overflow", response: { payloadData: canary } });
  send("overflow", "");
  assert.deepEqual(capture().probes.keystrokes, { status: "complete" });
  send("overflow", "background traffic");
  assert.deepEqual(capture(0).probes.keystrokes, { status: "complete" });
  const disabled = makeCompleteProbesV3({ keystrokes: { status: "skipped", reason: "probe-disabled" } });
  assert.deepEqual(capture(0, disabled).probes.keystrokes, disabled.keystrokes);
});

test("tracked sends survive worker socket omissions, and both limits count frames exactly once", async t => {
  const { collector, send, capture } = await fixture(t);
  const worker = (method: string, params: Record<string, unknown>) =>
    collector.handleWorkerNetworkEvent("worker", "dedicated", method, { requestId: "1", ...params });
  worker("Network.webSocketCreated", { url: "wss://worker.example/stream" });
  collector.setPhase("active-input");
  worker("Network.webSocketFrameSent", { response: { opcode: 2, payloadData: "AQID" } });
  worker("Network.webSocketFrameSent", { response: { opcode: 1 } });
  send("1", canary);
  for (let i = 1; i <= 200; i++) send("1", "extra");
  const { snapshot, probes } = capture();
  assert.equal(snapshot.keystrokeCandidates.length, 200);
  assert.equal(snapshot.websockets[0].framesSent, 201);
  assert.equal(snapshot.omittedActiveInputWs, 1);
  assert.equal(snapshot.omittedUntrackedActiveInputWs, 2);
  assert.equal(probes.websockets.omittedCount, 1);
  assert.deepEqual(probes.keystrokes, { status: "partial", reason: "websocket-frame-cap-reached", omittedCount: 3 });
  const leaks = detectKeystrokeLeaksV3(buildSentinelEncodingsV3(canary), snapshot.keystrokeCandidates);
  assert.deepEqual(leaks.map(leak => leak.domain), ["tracker.example"]);
  const prior = makeCompleteProbesV3({
    keystrokes: { status: "partial", reason: "input-readback-failed", omittedCount: 2 }
  });
  assert.deepEqual(capture(1, prior).probes.keystrokes, {
    status: "partial", reason: "input-readback-failed", omittedCount: 5
  });
  await collector.detach();
  worker("Network.webSocketFrameSent", { response: { opcode: 1, payloadData: canary } });
  send("1", "late");
  assert.deepEqual(capture().snapshot, snapshot);
});

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import http from "node:http";
import { test } from "node:test";
import { gunzipSync, gzipSync } from "node:zlib";
import type { BrowserContext, Page } from "playwright";
import { WebSocketServer } from "ws";
import { makeCompleteProbesV3, makeSyntheticArmV3, makeSyntheticReportV3 } from "./v3-test-fixtures";
import { evaluatePolicyGatesV3, verifyReportV3Json } from "./v3/cli/formatters";
import { MAX_DECOMPRESSED_BODY_BYTES, MAX_INSPECTED_CHARS } from "./v3/probes/keystroke-probe";
import { serializeV3ReportForDownload, toPublicScanReportV3 } from "./v3/public-report";
import { closeSharedBrowserV3, scanSiteV3 } from "./v3/scanner";
import { CdpSessionCollectorV3, MAX_TRANSIENT_BODY_CHARS, MAX_V3_WEBSOCKETS } from "./v3/scanner/cdp-session";
import { resolveNetworkCoverageV3 } from "./v3/scanner/probe-coverage";
import { detectTypedTransmissionsV3 } from "./v3/scanner/typing-phase";
import type { ScanReportV3 } from "./v3/schema";
import { loadReportV3, saveReportV3, type BlobStoreV3 } from "./v3/storage/blob-store";
import { validateReportEvidenceV3 } from "./v3/summary-evidence";

const alias = "chat.shop.localhost";
const target = "www.google-analytics.com";

test("Chromium counts a WebSocket opening URL once, independently of messages and HTTP totals", async t => {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(`<!doctype html><h1>Contact</h1><input type="email"><script>
      document.querySelector("input").addEventListener("input", ({ target }) => {
        const email = target.value;
        const query = new URLSearchParams({ email, copy: email });
        const connect = (host, address) => new WebSocket("ws://" + host + ":" + location.port + address);
        const both = connect("127.0.0.1", "/both?" + query);
        both.onopen = () => { both.send(email); both.send("unrelated"); };
        const plain = connect("127.0.0.1", "/control?email=unrelated");
        plain.onopen = () => plain.send("unrelated");
        window.idle = connect("${alias}", "/idle?" + query);
      }, { once: true });
    </script>`);
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  const sockets = new WebSocketServer({ server });
  const receipts: string[] = [];
  const typed = (value: string) => /^sblcanary[0-9a-f]+@example\.invalid$/.test(value);
  sockets.on("connection", (socket, req) => {
    const url = new URL(req.url!, "http://localhost");
    if (typed(url.searchParams.get("email") ?? "")) receipts.push(url.pathname + ":url");
    socket.on("message", data => {
      if (typed(data.toString())) receipts.push(url.pathname + ":frame");
    });
  });
  t.after(async () => {
    await closeSharedBrowserV3();
    for (const client of sockets.clients) client.terminate();
    sockets.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const lookups: string[] = [];
  const report = await scanSiteV3(
    { url: `http://shop.localhost:${port}/`, scrollCheck: false, activeInputProbe: true, policyCheck: false },
    {
      allowLoopbackFixture: true, passiveDwellMs: 400, inputDwellMs: 600,
      adblockEngine: { check: () => false, checkWithMethod: () => false },
      resolveCnameChain: async host => {
        lookups.push(host);
        return { chain: [target], terminated: true };
      }
    }
  );
  assert.deepEqual(receipts.sort(), ["/both:frame", "/both:url", "/idle:url"]);
  const arm = report.leadArm;
  assert.equal(arm.probes.keystrokes.status, "complete");
  assert.equal(arm.summary.keystrokeLeaksCount, 3);
  assert.deepEqual(arm.keystrokes.leaks.map(l => [l.domain, l.transport, l.cnameTarget]), [
    ["127.0.0.1", "websocket", undefined], ["127.0.0.1", "websocket-url", undefined],
    [alias, "websocket-url", target]
  ]);
  assert.deepEqual(lookups, [alias]);
  assert.equal(arm.cnameCloaks[0].requestCount, 0);
  assert.equal(arm.summary.totalRequests, arm.network.length);
  assert.ok(!arm.network.some(request => request.domain === alias || request.domain === "127.0.0.1"));
  let saved = "";
  const store: BlobStoreV3 = {
    putJson: async (_key, data) => { saved = data; }, getJson: async () => saved,
    putBinary: async () => assert.fail(), getBinary: async () => null, delete: async () => {}
  };
  await saveReportV3(store, report);
  const loaded = await loadReportV3(store, report.reportId);
  assert.ok(loaded);
  for (const json of [saved, serializeV3ReportForDownload(toPublicScanReportV3(loaded))]) {
    assert.doesNotMatch(json, /sblcanary|email=|copy=/);
    assert.deepEqual(verifyReportV3Json(json).issues, []);
    assert.equal(evaluatePolicyGatesV3(JSON.parse(json), null, ["keystrokes"]).decisions[0].kind, "policy-violation");
  }
  const idle = loaded.leadArm.websockets.find(socket => socket.domain === alias)!;
  assert.equal(idle.handshakeConfirmed, true);
  assert.equal(idle.framesSent + idle.framesReceived, 0);
  for (const handshakeConfirmed of [undefined, false, "false", {}, 1]) {
    const copy: ScanReportV3 = structuredClone(loaded);
    Object.assign(copy.leadArm.websockets.find(s => s.id === idle.id)!, { handshakeConfirmed });
    assert.equal(verifyReportV3Json(JSON.stringify(copy)).ok, false);
  }
  const older = structuredClone(loaded);
  older.provenance.scannerVersion = "sbl-v3.14.0";
  assert.equal(verifyReportV3Json(JSON.stringify(older)).ok, false);
  // No confirmed sender, a different host or an earlier connection cannot
  // corroborate a third-party URL even when the recipient label matches.
  for (const edit of [{ framesSent: 0 }, { url: "wss://unrelated.example" }, { phase: "passive" }]) {
    const copy: ScanReportV3 = structuredClone(loaded);
    for (const socket of copy.leadArm.websockets.filter(s => s.thirdParty)) Object.assign(socket, edit);
    assert.equal(verifyReportV3Json(JSON.stringify(copy)).ok, false);
  }
  const duplicate = structuredClone(loaded);
  duplicate.leadArm.keystrokes.leaks.push(duplicate.leadArm.keystrokes.leaks.find(l => l.domain === alias)!);
  duplicate.leadArm.summary.keystrokeLeaksCount++;
  assert.equal(verifyReportV3Json(JSON.stringify(duplicate)).ok, false);
});

test("Chromium sends an application-compressed binary message with two copies of one typed value", async t => {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(`<!doctype html><h1>Contact</h1><input type="email"><script>
      const socket = new WebSocket("ws://127.0.0.1:" + location.port + "/events");
      document.querySelector("input").addEventListener("input", async ({ target }) => {
        const email = target.value;
        if (socket.readyState === WebSocket.CONNECTING) await new Promise(resolve => socket.onopen = resolve);
        for (const event of [{ unrelated: true }, { email, copy: email }]) {
          const data = new Blob([JSON.stringify(event)]).stream().pipeThrough(new CompressionStream("gzip"));
          socket.send(await new Response(data).arrayBuffer());
        }
      }, { once: true });
    </script>`);
  });
  const sockets = new WebSocketServer({ server, perMessageDeflate: false });
  const messages: Buffer[] = [];
  sockets.on("connection", socket => socket.on("message", (data, binary) => {
    if (binary && Buffer.isBuffer(data)) messages.push(data);
  }));
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await closeSharedBrowserV3();
    for (const client of sockets.clients) client.terminate();
    sockets.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const port = (server.address() as { port: number }).port;
  const report = await scanSiteV3(
    { url: `http://shop.localhost:${port}/`, scrollCheck: false, activeInputProbe: true, policyCheck: false },
    {
      allowLoopbackFixture: true, disableBrowserRetry: true, passiveDwellMs: 400, inputDwellMs: 600,
      adblockEngine: { check: () => false, checkWithMethod: () => false },
      resolveCnameChain: async () => ({ chain: [], terminated: true })
    }
  );
  assert.equal(messages.length, 2);
  const [control, typed] = messages.map(message => JSON.parse(gunzipSync(message).toString()));
  assert.deepEqual(control, { unrelated: true });
  assert.match(typed.email, /^sblcanary[0-9a-f]+@example\.invalid$/);
  assert.equal(typed.copy, typed.email);
  const arm = report.leadArm;
  assert.deepEqual(arm.websockets.map(s => [s.framesSent, s.bytesSent]), [[2, messages[0].length + messages[1].length]]);
  assert.equal(arm.websockets[0].phase, "passive-load");
  assert.equal(arm.probes.keystrokes.status, "complete");
  assert.deepEqual(arm.keystrokes.leaks.map(l => [l.domain, l.transport, l.encoding]), [
    ["127.0.0.1", "websocket", "plain-email"]
  ]);
  assert.equal(arm.summary.keystrokeLeaksCount, 1);
  const json = JSON.stringify(report);
  assert.doesNotMatch(json, /sblcanary/);
  assert.ok(!json.includes(messages[1].toString("base64")));
  assert.deepEqual(verifyReportV3Json(json).issues, []);
  assert.equal(evaluatePolicyGatesV3(report, null, ["keystrokes"]).decisions[0].kind, "policy-violation");
});

function workerFixture() {
  const collector = new CdpSessionCollectorV3({
    page: {} as Page, context: {} as BrowserContext, firstPartyHost: "shop.example",
    shieldsMode: "off", adblockEngine: null, startedAtEpochMs: 0
  });
  const canary = "sblcanary1122334455667788";
  const emit = (method: string, params: Record<string, unknown> = {}, requestId = "1") =>
    collector.handleWorkerNetworkEvent("worker", "dedicated", "Network.webSocket" + method, { requestId, ...params });
  const inspect = () => {
    const snapshot = collector.snapshotNetworkEvidence("https://shop.example/", true);
    const probes = resolveNetworkCoverageV3(makeCompleteProbesV3(), {
      ...snapshot, hasUnobservedWorkers: false, workerChannelUnavailable: false, fieldsTyped: 1
    });
    const leaks = detectTypedTransmissionsV3([{ canary, origin: "https://shop.example" }],
      snapshot.keystrokeCandidates, { cloakTargetByHost: new Map(), unresolvedHosts: new Set() }, probes);
    return { coverage: probes.keystrokes, leaks };
  };
  return { collector, emit, inspect, canary, url: "wss://chat.example/stream?value=" + canary };
}

function frameReport() {
  const { collector, emit, inspect, canary } = workerFixture();
  emit("Created", { url: "wss://chat.example/stream" });
  collector.setPhase("active-input");
  const payloadData = JSON.stringify({ plain: canary, copy: Buffer.from(canary).toString("base64") });
  emit("FrameSent", { response: { opcode: 1, payloadData } });
  return makeSyntheticReportV3({ leadArm: makeSyntheticArmV3({
    websockets: collector.buildWebSockets(),
    keystrokes: { ...makeSyntheticArmV3().keystrokes, countingUnit: "request-or-frame", leaks: inspect().leaks }
  }) });
}

test("a frame on an earlier socket supports one typing finding, including multiple encodings", () => {
  const report = frameReport();
  const arm = report.leadArm;
  assert.equal(arm.websockets[0].phase, "passive-load");
  const [leak] = arm.keystrokes.leaks;
  assert.equal(leak.phase, "active-input");
  assert.deepEqual(leak.additionalMatches, [{ transport: "websocket", encoding: "base64" }]);
  assert.deepEqual(verifyReportV3Json(serializeV3ReportForDownload(toPublicScanReportV3(report))).issues, []);
  arm.keystrokes.leaks.push(structuredClone(leak));
  arm.summary.keystrokeLeaksCount++;
  assert.match(validateReportEvidenceV3(report).join(" "), /sent WebSocket frame/);
  arm.websockets.push({ ...arm.websockets[0], id: 2 });
  arm.summary.websocketsTotal++;
  assert.deepEqual(validateReportEvidenceV3(report), []);
});

test("a matching digest cannot establish a send on a missing, receive-only or unrelated socket", () => {
  for (const patch of [
    null, { framesSent: 0, framesReceived: 1 }, { framesSent: 0, handshakeConfirmed: true },
    { url: "wss://other.example/" }, { thirdParty: false }, { framesSent: 0.5 },
    { phase: "policy-check" }, { phase: "unknown" }
  ]) {
    const report = frameReport();
    const arm = report.leadArm;
    if (patch) Object.assign(arm.websockets[0], patch);
    else {
      arm.websockets = [];
      arm.summary.websocketsTotal = 0;
    }
    const json = JSON.stringify(report);
    const verified = verifyReportV3Json(json, { expectedSha256: createHash("sha256").update(json).digest("hex") });
    assert.equal(verified.digestMatched, true);
    assert.equal(verified.ok, false);
    assert.match(verified.issues.join(" "), /sent WebSocket frame/);
    assert.match(validateReportEvidenceV3(report, "reader").join(" "), /sent WebSocket frame/);
  }
});

test("an HTTP request and a WebSocket frame cannot be two encodings of one send", () => {
  for (const transport of ["websocket", "http-body"] as const) {
    const report = frameReport();
    const [leak] = report.leadArm.keystrokes.leaks;
    leak.transport = transport;
    leak.additionalMatches = [{ transport: transport === "websocket" ? "http-body" : "websocket", encoding: "base64" }];
    assert.match(validateReportEvidenceV3(report).join(" "), /cannot combine a WebSocket frame/);
  }
});

test("before v3.7 an earlier socket snapshot could miss a later send", () => {
  const report = frameReport();
  report.leadArm.websockets = [];
  report.leadArm.summary.websocketsTotal = 0;
  report.provenance.scannerVersion = "sbl-v3.6.0";
  assert.deepEqual(validateReportEvidenceV3(report), []);
  report.provenance.scannerVersion = "sbl-v3.7.0";
  assert.match(validateReportEvidenceV3(report).join(" "), /sent WebSocket frame/);
});

test("unreadable binary gzip frames leave the typing result partial without losing other sends", () => {
  const { canary, collector, emit, inspect } = workerFixture();
  const send = (payloadData: string) => emit("FrameSent", { response: { opcode: 2, payloadData } });
  const compressed = gzipSync(canary);
  const truncated = compressed.subarray(0, -1).toString("base64");
  emit("Created", { url: "wss://chat.example/stream" });
  send(truncated);
  collector.setPhase("active-input");
  emit("FrameReceived", { response: { opcode: 2, payloadData: truncated } });
  send(gzipSync("unrelated").toString("base64"));
  // The wrapper contains the encoded token, but the decoded bytes do not.
  const wrapper = "X" + Buffer.from(canary).toString("base64url") + "Y";
  assert.equal(Buffer.from(wrapper, "base64").includes(canary), false);
  assert.deepEqual(inspect(), { coverage: { status: "complete" }, leaks: [] });
  send(wrapper);
  // These bytes are opaque. They establish neither a send nor its absence.
  assert.deepEqual(inspect(), { coverage: { status: "partial", reason: "payload-inspection-incomplete" }, leaks: [] });
  send(truncated);
  const partial = { status: "partial", reason: "payload-inspection-incomplete" };
  assert.deepEqual(inspect(), { coverage: partial, leaks: [] });
  send(Buffer.from(canary).toString("base64"));
  send(compressed.toString("base64"));
  assert.deepEqual(inspect().leaks.map(l => l.encoding), ["plain", "plain"]);
  assert.deepEqual(inspect().coverage, partial);
});

test("binary gzip respects the decompression, text inspection and CDP limits", () => {
  const { canary } = workerFixture();
  const corrupt = gzipSync(canary);
  corrupt[corrupt.length - 8] ^= 1;
  for (const body of [
    corrupt,
    Buffer.from([0x1f, 0x8b, 0xff]),
    gzipSync("x".repeat(MAX_DECOMPRESSED_BODY_BYTES + 1)),
    gzipSync("x".repeat(MAX_INSPECTED_CHARS) + canary),
    gzipSync("unrelated").toString("base64") + "!",
    "A".repeat(MAX_TRANSIENT_BODY_CHARS)
  ]) {
    const { collector, emit, inspect } = workerFixture();
    collector.setPhase("active-input");
    emit("Created", { url: "wss://chat.example/stream" });
    const payloadData = typeof body === "string" ? body : body.toString("base64");
    emit("FrameSent", { response: { opcode: 2, payloadData } });
    assert.deepEqual(inspect(), {
      coverage: { status: "partial", reason: "payload-inspection-incomplete" }, leaks: []
    });
  }
});

test("an attempted, failed or still pending opening is not proof of transmission", () => {
  for (const status of [undefined, 200, 403]) {
    const { collector, emit, inspect, url } = workerFixture();
    collector.setPhase("active-input");
    emit("Created", { url });
    emit("WillSendHandshakeRequest");
    if (status) emit("HandshakeResponseReceived", { response: { status } });
    const result = inspect();
    assert.deepEqual(result.leaks, []);
    assert.equal(result.coverage.reason, "typing-dispatch-unconfirmed");
  }
});

test("traffic confirms a worker opening and does not multiply the URL by the frame count", () => {
  const { collector, emit, inspect, url } = workerFixture();
  collector.setPhase("active-input");
  emit("Created", { url });
  const pending = inspect();
  emit("FrameReceived", { response: { opcode: 1, payloadData: "ready" } });
  assert.deepEqual(inspect().leaks.map(l => l.transport), ["websocket-url"]);
  for (let i = 0; i < 3; i++) emit("FrameSent", { response: { opcode: 1, payloadData: "ping" } });
  assert.equal(inspect().leaks.length, 1);
  assert.equal(pending.leaks.length, 0);
  collector.updateFirstPartyHost("chat.example");
  assert.equal(inspect().leaks.length, 0);
});

test("a handshake must match its own connection and duplicate events do not multiply it", () => {
  const { collector, emit, inspect, url } = workerFixture();
  emit("Created", { url }, "passive");
  collector.setPhase("active-input");
  emit("Created", { url });
  emit("HandshakeResponseReceived", { response: { status: 101 } }, "passive");
  collector.handleWorkerNetworkEvent("different-worker", "dedicated", "Network.webSocketHandshakeResponseReceived",
    { requestId: "1", response: { status: 101 } });
  assert.equal(inspect().leaks.length, 0);
  for (let i = 0; i < 2; i++) emit("HandshakeResponseReceived", { response: { status: 101 } });
  assert.deepEqual(inspect().leaks.map(l => l.transport), ["websocket-url"]);
});

test("a lost active opening URL at the connection cap cannot support a clean negative", () => {
  const { collector, emit, inspect, url } = workerFixture();
  for (let i = 0; i < MAX_V3_WEBSOCKETS; i++) emit("Created", { url: "wss://chat.example/" }, String(i));
  collector.setPhase("active-input");
  emit("Created", { url }, "last");
  emit("HandshakeResponseReceived", { response: { status: 101 } }, "last");
  assert.deepEqual(inspect(), {
    coverage: { status: "partial", reason: "websocket-cap-reached", omittedCount: 1 }, leaks: []
  });
});

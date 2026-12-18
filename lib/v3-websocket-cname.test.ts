import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import type { BrowserContext, Page } from "playwright";
import { WebSocketServer } from "ws";
import { partyKey } from "./domain-utils";
import { makeCompleteProbesV3, makeSyntheticArmV3 } from "./v3-test-fixtures";
import { evaluatePolicyGatesV3, verifyReportV3Json } from "./v3/cli/formatters";
import { runCnameProbeV3 } from "./v3/probes/cname-probe";
import { serializeV3ReportForDownload, toPublicScanReportV3 } from "./v3/public-report";
import { closeSharedBrowserV3, scanSiteV3 } from "./v3/scanner";
import { CdpSessionCollectorV3, MAX_V3_WEBSOCKETS } from "./v3/scanner/cdp-session";
import { resolveNetworkCoverageV3 } from "./v3/scanner/probe-coverage";
import { detectTypedTransmissionsV3 } from "./v3/scanner/typing-phase";
import type { WebSocketRecordV3 } from "./v3/schema";
import { loadReportV3, saveReportV3, type BlobStoreV3 } from "./v3/storage/blob-store";
import { entityFootprintRowsV3 } from "./v3/storage/report-index";
import { validateReportEvidenceV3 } from "./v3/summary-evidence";

const alias = "stream.shop.localhost";
const target = "www.google-analytics.com";

test("a WebSocket-only tracking alias carrying typed input survives storage and public export", async t => {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(`<!doctype html><h1>Contact</h1><input><script>
      document.querySelector("input").addEventListener("input", ({ target }) => {
        const socket = new WebSocket("ws://${alias}:" + location.port + "/stream");
        socket.onopen = () => socket.send(target.value);
      }, { once: true });
    </script>`);
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  const sockets = new WebSocketServer({ server });
  const received: boolean[] = [];
  sockets.on("connection", socket => socket.on("message", data => {
    received.push(data.toString().includes("sblcanary"));
  }));
  t.after(async () => {
    await closeSharedBrowserV3();
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const queries: string[] = [];
  const report = await scanSiteV3(
    { url: `http://shop.localhost:${port}/`, scrollCheck: false, activeInputProbe: true, policyCheck: false },
    {
      allowLoopbackFixture: true, passiveDwellMs: 400, inputDwellMs: 500,
      adblockEngine: { check: () => false, checkWithMethod: () => false },
      resolveCnameChain: async host => {
        queries.push(host);
        return { chain: [target], terminated: true };
      }
    }
  );
  const arm = report.leadArm;
  assert.deepEqual(received, [true]);
  assert.ok(!arm.network.some(request => request.domain === alias));
  assert.deepEqual(arm.websockets.map(socket => [socket.domain, socket.framesSent]), [[alias, 1]]);
  assert.deepEqual(queries, [alias]);
  assert.deepEqual(arm.cnameCloaks.map(c => [c.host, c.targetDomain, c.requestCount]), [[alias, target, 0]]);
  assert.deepEqual(arm.keystrokes.leaks.map(l => [l.domain, l.transport, l.cnameTarget]), [[alias, "websocket", target]]);
  assert.equal(arm.summary.totalRequests, arm.network.length);
  assert.equal(arm.summary.topEntities.find(row => row.entity === arm.cnameCloaks[0].entity.entity)?.requests, 0);
  let saved = "";
  const store: BlobStoreV3 = {
    putJson: async (_key, data) => { saved = data; }, getJson: async () => saved,
    putBinary: async () => assert.fail(), getBinary: async () => null, delete: async () => {}
  };
  await saveReportV3(store, report);
  const loaded = await loadReportV3(store, report.reportId);
  assert.ok(loaded);
  const indexed = entityFootprintRowsV3(loaded).find(row => row.entity === arm.cnameCloaks[0].entity.entity);
  assert.equal(indexed?.requests, 0);
  assert.deepEqual(indexed.requestIds, []);
  for (const json of [saved, serializeV3ReportForDownload(toPublicScanReportV3(loaded))]) {
    assert.ok(!json.includes("sblcanary"));
    assert.deepEqual(verifyReportV3Json(json).issues, []);
    const decisions = evaluatePolicyGatesV3(JSON.parse(json), null, ["keystrokes", "cname"]).decisions;
    assert.deepEqual(decisions.map(d => d.kind), ["policy-violation", "policy-violation"]);
  }

  for (const patch of [{ framesSent: 0 }, { url: "ws://other.shop.localhost/" }, { thirdParty: true }]) {
    const altered = structuredClone(loaded);
    Object.assign(altered.leadArm.websockets[0], patch);
    assert.match(validateReportEvidenceV3(altered).join(" "), /sent WebSocket frame/);
    // Check alias attribution independently of the unsupported typing finding.
    altered.leadArm.keystrokes.leaks = [];
    altered.leadArm.summary.keystrokeLeaksCount = 0;
    assert.match(validateReportEvidenceV3(altered).join(" "), /requestCount/);
  }
  for (const cnameTarget of [undefined, "other.example"]) {
    const altered = structuredClone(loaded);
    altered.leadArm.keystrokes.leaks[0].cnameTarget = cnameTarget;
    assert.match(validateReportEvidenceV3(altered).join(" "), /sent WebSocket frame/);
  }
  loaded.provenance.scannerVersion = "sbl-v3.10.0";
  assert.match(validateReportEvidenceV3(loaded).join(" "), /requestCount/);
});

function socket(domain: string, overrides: Partial<WebSocketRecordV3> = {}): WebSocketRecordV3 {
  return {
    id: 1, phase: "active-input", domain, url: `wss://${domain}/`,
    registrableDomain: partyKey(domain), thirdParty: false,
    framesSent: 1, framesReceived: 0, bytesSent: 4, bytesReceived: 0,
    startedAtMs: 0, closedAtMs: null, entity: null, ...overrides
  };
}

test("socket DNS checks share the HTTP budget and exclude attempts, other sites, apex and www", async () => {
  const queries: string[] = [];
  const options = {
    registrableDomain: partyKey,
    resolveCnameChain: async (host: string) => {
      queries.push(host);
      return { chain: [target], terminated: true };
    },
    websockets: [
      socket(alias), socket(alias), socket("in.shop.localhost", { framesSent: 0, framesReceived: 1 }),
      socket("idle.shop.localhost", { framesSent: 0 }), socket("shop.localhost"), socket("www.shop.localhost"),
      socket("other.example", { thirdParty: true })
    ]
  };
  const request = { ...makeSyntheticArmV3().network[0], domain: alias, url: `https://${alias}/` };
  const limited = await runCnameProbeV3([request], "shop.localhost", { ...options, maxHosts: 1 });
  assert.deepEqual(queries, [alias]);
  assert.equal(limited.omittedCandidateCount, 1);
  assert.deepEqual([...limited.unresolvedHosts], ["in.shop.localhost"]);
  assert.equal(limited.cloaks[0].requestCount, 1);

  queries.length = 0;
  const full = await runCnameProbeV3([request], "shop.localhost", options);
  assert.deepEqual(queries, [alias, "in.shop.localhost"]);
  assert.deepEqual(full.cloaks.map(c => [c.host, c.requestCount]), [[alias, 1], ["in.shop.localhost", 0]]);
});

test("an unresolved socket alias makes a matching typed send inconclusive", async () => {
  const canary = "sblcanary1122334455667788";
  const cname = await runCnameProbeV3([], "shop.localhost", {
    websockets: [socket(alias)], registrableDomain: partyKey,
    resolveCnameChain: async () => ({ chain: [], terminated: false })
  });
  assert.equal(cname.failedLookups, 1);
  for (const body of [canary, "unrelated"]) {
    const probes = makeCompleteProbesV3();
    const leaks = detectTypedTransmissionsV3([{ canary, origin: "https://shop.localhost/" }], [
      { ...socket(alias), body, isWebSocketFrame: true }
    ], cname, probes);
    assert.deepEqual(leaks, []);
    assert.deepEqual(probes.keystrokes, body === canary
      ? { status: "partial", reason: "typing-cname-unresolved" }
      : { status: "complete" });
  }
});

test("only traffic beyond the connection cap limits alias coverage", () => {
  const collector = new CdpSessionCollectorV3({
    page: {} as Page, context: {} as BrowserContext, firstPartyHost: "shop.localhost",
    shieldsMode: "off", adblockEngine: null, startedAtEpochMs: 0
  });
  const send = (method: string, params: Record<string, unknown>) =>
    collector.handleWorkerNetworkEvent("worker", "dedicated", method, params);
  const capture = () => resolveNetworkCoverageV3(makeCompleteProbesV3(), {
    ...collector.snapshotNetworkEvidence("https://shop.localhost/", true),
    fieldsTyped: 1, hasUnobservedWorkers: false, workerChannelUnavailable: false
  });
  for (let id = 0; id <= MAX_V3_WEBSOCKETS; id++) {
    send("Network.webSocketCreated", { requestId: String(id), url: `wss://${alias}/` });
  }
  assert.equal(capture().cname.status, "complete");
  send("Network.webSocketFrameReceived", { requestId: String(MAX_V3_WEBSOCKETS), response: { payloadData: "ok" } });
  assert.deepEqual(capture().cname, { status: "partial", reason: "websocket-cap-reached" });
  assert.equal(capture().keystrokes.status, "complete");
});

import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { WebSocketServer } from "ws";
import { closeSharedBrowserV3, scanSiteV3 } from "./v3/scanner";
import type { ScanArmV3 } from "./v3/schema";

test("concurrent Chromium visits keep service and shared worker observations in their own contexts", async t => {
  const hits: string[] = [];
  const messages: string[] = [];
  const server = http.createServer((req, res) => {
    hits.push(`${req.method} ${req.url}`);
    res.setHeader("Cache-Control", "no-store");
    if (req.url === "/service" || req.url === "/shared") {
      const start = req.url === "/service"
        ? 'navigator.serviceWorker.register("/sw.js");'
        : 'window.worker = new SharedWorker("/shared.js"); window.worker.port.start();';
      res.setHeader("Content-Type", "text/html");
      res.end(`<!doctype html><link rel="icon" href="data:,"><h1>Worker visit</h1><script>${start}</script>`);
      return;
    }
    res.setHeader("Content-Type", "application/javascript");
    if (req.url === "/sw.js") {
      // Start a request before an observer attaching after script evaluation
      // could see it. Keep that request alive until installation finishes.
      res.end(`
        const first = fetch("/sw-first", { method: "POST", body: "early" });
        importScripts("/import.js");
        self.addEventListener("install", event => {
          event.waitUntil(Promise.all([first, fetch("/install"), self.skipWaiting()]));
        });
      `);
    } else if (req.url === "/shared.js") {
      // Two real sends with identical methods and paths must remain distinct.
      res.end(`
        self.onconnect = () => setTimeout(async () => {
          for (let i = 0; i < 2; i++) {
            await fetch("/shared-delayed", { method: "POST", body: "again" });
          }
          self.ws = new WebSocket("ws://" + location.host + "/shared-stream");
          self.ws.onopen = () => self.ws.send("shared message");
        }, 250);
      `);
    } else if (req.url === "/import.js") {
      res.end("self.imported = true;");
    } else {
      res.writeHead(204);
      res.end();
    }
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  const sockets = new WebSocketServer({ server });
  sockets.on("connection", (socket, req) => {
    socket.on("message", data => messages.push(`${req.url} ${data.toString()}`));
  });
  t.after(async () => {
    await closeSharedBrowserV3();
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  const visit = (path: string) => scanSiteV3(
    { url: `http://127.0.0.1:${port}/${path}`, scrollCheck: false, activeInputProbe: false, policyCheck: false },
    {
      allowLoopbackFixture: true, passiveDwellMs: 1_000, disableBrowserRetry: true,
      adblockEngine: { check: () => false, checkWithMethod: () => false },
      resolveCnameChain: async () => ({ chain: [], terminated: true })
    }
  );
  const [{ leadArm: service }, { leadArm: shared }] = await Promise.all([visit("service"), visit("shared")]);
  const serviceHits = ["GET /service", "GET /sw.js", "POST /sw-first", "GET /import.js", "GET /install"];
  const sharedHits = ["GET /shared", "GET /shared.js", "POST /shared-delayed", "POST /shared-delayed"];
  assert.deepEqual(hits.sort(), [...serviceHits, ...sharedHits].sort());
  assert.deepEqual(messages, ["/shared-stream shared message"]);
  const rows = (arm: ScanArmV3) => arm.network.map(r => `${r.method} ${new URL(r.url).pathname}`).sort();

  await t.test("service worker bootstrap, first fetch, import and install are each captured once", () => {
    assert.deepEqual(rows(service), serviceHits.sort());
    assert.equal(service.summary.totalRequests, serviceHits.length);
    for (const row of service.network) {
      assert.equal(row.initiator?.workerType, new URL(row.url).pathname === "/service" ? undefined : "service");
    }
    assert.equal(service.serviceWorkers.length, 1);
    assert.equal(service.websockets.length, 0);
    assert.equal(service.probes.network.status, "complete");
    assert.equal(service.probes.fingerprinting.status, "partial");
    assert.equal(service.probes.fingerprinting.reason, "worker-fingerprinting-unobserved");
  });

  await t.test("shared worker sends are captured after attachment without claiming full coverage", () => {
    assert.deepEqual(rows(shared), sharedHits.sort());
    assert.equal(shared.summary.totalRequests, sharedHits.length);
    for (const row of shared.network) {
      assert.equal(row.initiator?.workerType, new URL(row.url).pathname === "/shared-delayed" ? "shared" : undefined);
    }
    assert.equal(shared.serviceWorkers.length, 0);
    assert.deepEqual(shared.websockets.map(ws => [new URL(ws.url).pathname, ws.framesSent]), [["/shared-stream", 1]]);
    for (const probe of [shared.probes.network, shared.probes.websockets]) {
      assert.equal(probe.status, "partial");
      assert.equal(probe.reason, "worker-requests-unobserved");
    }
  });
});

test("a local Shields response and an aborted fetch in a Service Worker are blocked, only the control is contacted", async t => {
  const hits: string[] = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url ?? "");
    res.setHeader("Cache-Control", "no-store");
    if (req.url === "/") {
      res.setHeader("Content-Type", "text/html");
      res.end('<!doctype html><link rel="icon" href="data:,"><h1>Control</h1><script>navigator.serviceWorker.register("/sw.js")</script>');
    } else if (req.url === "/sw.js") {
      res.setHeader("Content-Type", "application/javascript");
      res.end(`self.addEventListener("install", e => e.waitUntil((async () => {
        const stub = await fetch("/stub");
        const aborted = await fetch("/abort").then(() => false, () => true);
        if (stub.status === 200 && await stub.text() === "{}" && aborted) await fetch("/control");
      })()));`);
    } else {
      res.end("reached server");
    }
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await closeSharedBrowserV3();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const { port } = server.address() as { port: number };
  const { leadArm } = await scanSiteV3(
    { url: `http://127.0.0.1:${port}/`, shieldsMode: "standard", scrollCheck: false, activeInputProbe: false, policyCheck: false },
    {
      allowLoopbackFixture: true, passiveDwellMs: 1_200, disableBrowserRetry: true,
      adblockEngine: {
        check: () => false, checkWithMethod: () => false,
        checkDetailed(url) {
          const path = new URL(url).pathname;
          const blocked = path === "/stub" || path === "/abort";
          return JSON.stringify({ shouldBlockStandard: blocked, shouldBlockAggressive: blocked,
            matched: blocked, redirect: path === "/stub" ? "noop.json" : null });
        }
      },
      resolveCnameChain: async () => ({ chain: [], terminated: true })
    }
  );
  assert.deepEqual(hits, ["/", "/sw.js", "/control"]);
  const seen = leadArm.network.filter(r => r.initiator?.workerType === "service");
  // The worker observer can attach after the bootstrap response.
  assert.equal(seen.find(row => new URL(row.url).pathname === "/sw.js")?.shields.blocked, false);
  assert.deepEqual(seen.filter(r => new URL(r.url).pathname !== "/sw.js")
    .map(r => [new URL(r.url).pathname, r.status, r.shields.blocked]), [
    ["/stub", null, true], ["/abort", null, true], ["/control", 200, false]
  ]);
  assert.equal(leadArm.summary.totalRequests, hits.length);
  assert.doesNotMatch(JSON.stringify(leadArm), /x-sbl-local-response/i);
});

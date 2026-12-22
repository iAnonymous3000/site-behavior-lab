import assert from "node:assert/strict";
import http from "node:http";
import { test, type TestContext } from "node:test";
import { closeSharedBrowserV3, scanSiteV3 } from "./v3/scanner";
import { CdpWorkersV3 } from "./v3/scanner/cdp-workers";
import { hasUnconfirmedDeliveryV3 } from "./v3/summary-evidence";

type Scenario = "separate-frame" | "before-registration" | "controlled";

async function visit(t: TestContext, scenario: Scenario) {
  const hits: string[] = [];
  let full!: () => void;
  const poolFull = new Promise<void>(resolve => { full = resolve; });
  const serve: http.RequestListener = (req, res) => {
    const path = new URL(req.url!, "http://localhost").pathname;
    hits.push(path);
    res.setHeader("Cache-Control", "no-store");
    if (path.startsWith("/open-")) {
      // Hold all six HTTP/1.1 connections to the receiver. The seventh fetch
      // will be visible to Chromium but cannot reach that server during the scan.
      if (hits.filter(p => p.startsWith("/open-")).length === 6) full();
      return;
    }
    if (path === "/pool-full") {
      void poolFull.then(() => res.end());
      return;
    }
    if (path === "/sw.js") {
      res.setHeader("Content-Type", "application/javascript");
      res.end(`
        self.addEventListener("install", event => event.waitUntil(self.skipWaiting()));
        self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));
        self.addEventListener("fetch", event => {
          const url = new URL(event.request.url);
          if (url.pathname !== "/queued" && url.pathname !== "/held") return;
          const typed = /^sblcanary[0-9a-f]+@example\\.invalid$/.test(url.searchParams.get("email"));
          event.waitUntil(fetch(typed ? "/intercepted-typed" : "/intercepted-other"));
          event.respondWith(new Promise(resolve => setTimeout(() => resolve(new Response("local")), 30000)));
        });
      `);
      return;
    }
    if (path !== "/" && path !== "/worker-frame") {
      res.writeHead(204);
      res.end();
      return;
    }
    res.setHeader("Content-Type", "text/html");
    res.end(`<!doctype html><link rel="icon" href="data:,"><body><h1>Contact</h1><script>
      const receiver = "http://127.0.0.1:${port}";
      async function register() {
        const claimed = new Promise(resolve =>
          navigator.serviceWorker.addEventListener("controllerchange", resolve, { once: true }));
        await navigator.serviceWorker.register("/sw.js");
        await claimed;
        await fetch("/controlled");
      }
      async function queueRequest() {
        for (let i = 0; i < 6; i++) fetch(receiver + "/open-" + i, { mode: "no-cors" });
        await fetch("/pool-full");
        const pending = new AbortController();
        const queued = fetch(receiver + "/queued", { mode: "no-cors", signal: pending.signal }).catch(() => {});
        await fetch("/queue-started");
        // Cancel while the six sockets are still occupied. Otherwise closing
        // the browser after the snapshot can free a socket and deliver it.
        pending.abort();
        await queued;
        await fetch("/queue-cancelled");
      }
      (async () => {
        if (location.pathname === "/worker-frame") {
          await register();
          parent.postMessage("ready", "*");
        } else if ("${scenario}" === "separate-frame") {
          const frame = document.createElement("iframe");
          window.addEventListener("message", e => {
            if (e.source === frame.contentWindow && e.data === "ready") queueRequest();
          });
          frame.src = "http://site.localhost:${framePort}/worker-frame";
          document.body.appendChild(frame);
        } else if ("${scenario}" === "before-registration") {
          await queueRequest();
          await register();
        } else {
          await register();
          const input = document.createElement("input");
          input.type = "email";
          input.addEventListener("input", () => {
            fetch(receiver + "/held?email=" + encodeURIComponent(input.value), { mode: "no-cors" });
          }, { once: true });
          document.body.appendChild(input);
        }
      })();
    </script>`);
  };
  const listen = async () => {
    const server = http.createServer(serve);
    await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
    t.after(async () => {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    });
    return (server.address() as { port: number }).port;
  };
  const port = await listen();
  const framePort = scenario === "separate-frame" ? await listen() : port;
  t.after(() => closeSharedBrowserV3());
  const { leadArm: arm } = await scanSiteV3(
    { url: `http://site.localhost:${port}/`, scrollCheck: false, activeInputProbe: scenario === "controlled", policyCheck: false },
    {
      allowLoopbackFixture: true, disableBrowserRetry: true, passiveDwellMs: 1_000, inputDwellMs: 600,
      adblockEngine: { check: () => false, checkWithMethod: () => false },
      resolveCnameChain: async () => ({ chain: [], terminated: true })
    }
  );
  assert.equal(arm.serviceWorkers.length, 1);
  assert.equal(arm.serviceWorkers[0].state, "activated");
  assert.ok(hits.includes("/sw.js"));
  assert.ok(hits.includes("/controlled"));
  return { arm, hits };
}

for (const scenario of ["separate-frame", "before-registration"] as const) {
  test(`unconfirmed page request stays visible when the worker cannot intercept it (${scenario})`, async t => {
    const { arm, hits } = await visit(t, scenario);
    assert.equal(hits.filter(path => path.startsWith("/open-")).length, 6);
    assert.equal(arm.network.filter(row => new URL(row.url).pathname.startsWith("/open-")).length, 6);
    assert.ok(hits.includes("/queue-started"));
    assert.ok(hits.includes("/queue-cancelled"));
    if (scenario === "separate-frame") assert.ok(hits.indexOf("/controlled") < hits.indexOf("/queue-started"));
    else assert.ok(hits.indexOf("/queue-started") < hits.indexOf("/sw.js"));
    assert.equal(hits.includes("/queued"), false);
    assert.equal(hits.includes("/intercepted-other"), false);
    const queued = arm.network.filter(row => new URL(row.url).pathname === "/queued");
    assert.equal(queued.length, 1);
    assert.equal(queued[0].thirdParty, true);
    assert.ok(hasUnconfirmedDeliveryV3(queued[0]));
    assert.equal(arm.probes.network.status, "complete");
  });
}

test("a delayed local service worker response cannot implicate the cross-origin typing recipient", async t => {
  const { arm, hits } = await visit(t, "controlled");
  assert.equal(arm.keystrokes.fieldsTyped, 1);
  assert.equal(hits.filter(path => path === "/intercepted-typed").length, 1);
  assert.equal(hits.includes("/held"), false);
  assert.equal(arm.network.some(row => new URL(row.url).pathname === "/held"), false);
  assert.equal(arm.summary.thirdPartyRequests, 0);
  assert.equal(arm.summary.thirdPartyDomains, 0);
  assert.deepEqual(arm.keystrokes.leaks, []);
  assert.equal(arm.probes.network.reason, "service-worker-response-unresolved");
  assert.equal(arm.probes.network.status, "partial");
  assert.equal(arm.probes.keystrokes.status, "partial");
});

test("an activated worker can answer a cross-origin request outside its URL scope", async t => {
  // controllerchange can precede the collector's activation event. Observe the
  // real collector without changing its events or granting it a controller.
  const bindings = t.mock.method(CdpWorkersV3.prototype, "bindRegistrationEvents");
  const hits: string[] = [];
  const server = http.createServer((req, res) => {
    const path = req.url;
    hits.push(path!);
    if (path === "/app/sw.js") {
      res.setHeader("Content-Type", "application/javascript");
      res.end(`
        self.addEventListener("install", e => e.waitUntil(self.skipWaiting()));
        self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));
        self.addEventListener("fetch", e => {
          if (new URL(e.request.url).pathname === "/outside") e.respondWith(new Response("local"));
        });
      `);
    } else if (path === "/activation-observed") {
      void t.waitFor(() => {
        const workers = bindings.mock.calls[0]?.this;
        assert.ok(workers instanceof CdpWorkersV3);
        const [worker] = workers.buildServiceWorkers();
        assert.equal(worker?.scope, `http://site.localhost:${port}/app/`);
        assert.equal(worker.state, "activated");
      }).then(() => res.end(), () => res.writeHead(503).end());
    } else if (path === "/app/") {
      res.setHeader("Content-Type", "text/html");
      res.end(`<!doctype html><link rel="icon" href="data:,"><h1>Local client</h1>
        <script>
        navigator.serviceWorker.addEventListener("controllerchange", async () => {
          if (!(await fetch("/activation-observed")).ok) return;
          await fetch("http://other.localhost:" + location.port + "/outside", {mode:"no-cors"});
          await fetch("/done");
        }, {once:true});
        navigator.serviceWorker.register("/app/sw.js");
        </script>`);
    } else res.writeHead(204).end();
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await closeSharedBrowserV3();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const { port } = server.address() as { port: number };
  const { leadArm: arm } = await scanSiteV3(
    { url: `http://site.localhost:${port}/app/`, scrollCheck: false, activeInputProbe: false, policyCheck: false },
    { allowLoopbackFixture: true, disableBrowserRetry: true, passiveDwellMs: 1500,
      adblockEngine: { check: () => false, checkWithMethod: () => false },
      resolveCnameChain: async () => ({ chain: [], terminated: true }) });
  assert.ok(hits.includes("/activation-observed"));
  assert.ok(hits.includes("/done"), "the collector must observe activation before the cross-origin request");
  assert.ok(!hits.includes("/outside"));
  const answered = arm.network.filter(row => row.fromServiceWorker);
  assert.equal(answered.length, 1);
  assert.ok(answered.some(row => row.domain === "other.localhost"));
  assert.equal(arm.serviceWorkers[0].interceptedRequests, answered.length);
  assert.equal(arm.summary.thirdPartyRequests, 0);
});

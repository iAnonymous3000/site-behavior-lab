import assert from "node:assert/strict";
import http from "node:http";
import { test, type TestContext } from "node:test";
import { evaluatePolicyGatesV3, verifyReportV3Json } from "./v3/cli/formatters";
import { closeSharedBrowserV3, scanSiteV3 } from "./v3/scanner";

async function visit(t: TestContext, allow: boolean, shieldsMode: "standard" | "off" = "off") {
  const receipts: { method: string; typed: boolean }[] = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, "http://localhost");
    if (url.pathname === "/g/collect") {
      const typed = /^sblcanary[0-9a-f]+@example\.invalid$/.test(url.searchParams.get("email") ?? "");
      receipts.push({ method: req.method!, typed });
      if (allow) {
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("Access-Control-Allow-Methods", "POST");
        res.setHeader("Access-Control-Allow-Headers", "X-Fixture");
      }
      res.writeHead(204).end();
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(`<!doctype html><link rel="icon" href="data:,"><h1>Contact</h1><input type="email">
      <script>
        const send = query => fetch("http://localhost:" + location.port + "/g/collect?v=2&" + query, {
          method: "POST", headers: { "X-Fixture": "preflight" }
        });
        if (${allow}) {
          send("en=page_view").then(() => send("en=page_view"));
        } else {
          document.querySelector("input").addEventListener("input", ({target}) => {
            send("en=purchase&email=" + encodeURIComponent(target.value)).catch(() => {});
          }, { once: true });
        }
      </script>`);
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await closeSharedBrowserV3();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const port = (server.address() as { port: number }).port;
  const report = await scanSiteV3(
    { url: `http://127.0.0.1:${port}/`, shieldsMode, scrollCheck: false, activeInputProbe: !allow, policyCheck: false },
    {
      allowLoopbackFixture: true, disableBrowserRetry: true, passiveDwellMs: 600, inputDwellMs: 500,
      adblockEngine: { check: () => false, checkWithMethod: () => false },
      resolveCnameChain: async () => ({ chain: [], terminated: true })
    }
  );
  const arm = report.leadArm;
  assert.deepEqual(verifyReportV3Json(JSON.stringify(report)).issues, []);
  assert.equal(arm.probes.network.status, "complete");
  const methods = arm.network.filter(r => r.domain === "localhost").map(r => r.method);
  assert.deepEqual(methods.sort(), receipts.map(r => r.method).sort());
  return { report, arm, receipts };
}

test("a refused analytics preflight still sends its typed URL but no purchase event", async t => {
  const { report, arm, receipts } = await visit(t, false);
  assert.deepEqual(receipts, [{ method: "OPTIONS", typed: true }]);
  assert.deepEqual(arm.keystrokes.leaks.map(r => [r.domain, r.transport]), [["localhost", "http-url"]]);
  assert.deepEqual(arm.beacons, []);
  assert.equal(arm.summary.beaconPlatforms, 0);
  const policy = evaluatePolicyGatesV3(report, null, ["beacon-pii", "keystrokes"]);
  assert.deepEqual(policy.decisions.map(d => d.kind), ["pass", "policy-violation"]);
});

test("a successful preflight keeps both identical analytics POSTs without adding an event request", async t => {
  const { arm, receipts } = await visit(t, true);
  // Chromium can reuse the permission for the second POST.
  assert.ok(receipts.some(r => r.method === "OPTIONS"));
  assert.equal(receipts.filter(r => r.method === "POST").length, 2);
  assert.deepEqual(arm.beacons.map(b => [b.format, b.requests, b.events]), [["ga4", 2, ["page_view"]]]);
  assert.equal(arm.probes.beacons.status, "complete");
});

test("Shields preserves a server's refusal of the typed cross-origin request", async t => {
  const { arm, receipts } = await visit(t, false, "standard");
  assert.deepEqual(receipts, [{ method: "OPTIONS", typed: true }]);
  assert.deepEqual(arm.beacons, []);
});

test("Shields counts only real permission checks and transmitted analytics events", async t => {
  const { arm, receipts } = await visit(t, true, "standard");
  assert.ok(receipts.some(r => r.method === "OPTIONS"));
  assert.deepEqual(arm.beacons.map(b => b.requests), [2]);
});

import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { evaluatePolicyGatesV3, verifyReportV3Json } from "./v3/cli/formatters";
import { closeSharedBrowserV3, scanSiteV3 } from "./v3/scanner";
import { toPublicScanReportV3 } from "./v3/public-report";

test("typing evidence follows receiver receipts even when a field clears itself", async t => {
  const receipts: string[] = [];
  const server = http.createServer((req, res) => {
    if (req.method === "POST") {
      let body = "";
      req.setEncoding("utf8");
      req.on("data", part => { body += part; });
      req.on("end", () => {
        receipts.push(/^sblcanary[0-9a-f]+@example\.invalid$/.test(body) ? req.url! : "unexpected");
        res.writeHead(204).end();
      });
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html" });
    const page = '<!doctype html><link rel="icon" href="data:,"><h1>Contact</h1>';
    if (req.url === "/frames") {
      const src = "http://localhost:" + req.socket.localPort;
      res.end(page + `<iframe style="opacity:0" src="${src}/transparent"></iframe>
        <div inert><iframe src="${src}/inert"></iframe></div>
        <iframe src="${src}/visible"></iframe>`);
      return;
    }
    res.end(page + `<input type="email"><script>
      document.querySelector("input").addEventListener("input", ({ target }) => {
        const value = target.value;
        const url = "http://localhost:" + location.port + location.pathname;
        if (location.pathname !== "/silent") {
          setTimeout(() => fetch(url, { method: "POST", mode: "no-cors", body: value }), 80);
        }
        if (location.pathname !== "/visible") target.value = "";
      });
    </script>`);
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await closeSharedBrowserV3();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const { port } = server.address() as { port: number };
  async function visit(path: string) {
    receipts.length = 0;
    const report = await scanSiteV3({
      url: `http://127.0.0.1:${port}/${path}`, activeInputProbe: true, scrollCheck: false, policyCheck: false
    }, {
      allowLoopbackFixture: true, disableBrowserRetry: true, passiveDwellMs: 450, inputDwellMs: 500,
      adblockEngine: { check: () => false, checkWithMethod: () => false },
      resolveCnameChain: async () => ({ chain: [], terminated: true })
    });
    const arm = report.leadArm;
    assert.equal(arm.loadOutcome, "ok");
    assert.deepEqual(verifyReportV3Json(JSON.stringify(report)).issues, []);
    assert.doesNotMatch(JSON.stringify(report), /sblcanary/i);
    assert.deepEqual(toPublicScanReportV3(report).leadArm.keystrokes, arm.keystrokes);
    return { arm, gate: evaluatePolicyGatesV3(report, null, ["keystrokes"]).decisions[0].kind };
  }
  const sent = await visit("clear");
  assert.deepEqual(receipts, ["/clear"]);
  assert.equal(sent.arm.keystrokes.fieldsTyped, 0);
  assert.deepEqual(sent.arm.keystrokes.leaks.map(l => [l.domain, l.transport]), [["localhost", "http-body"]]);
  assert.deepEqual(sent.arm.probes.keystrokes, { status: "partial", reason: "input-readback-failed", omittedCount: 1 });
  assert.equal(sent.arm.phases.find(p => p.name === "active-input")?.status, "partial");
  assert.equal(sent.gate, "policy-violation");

  const silent = await visit("silent");
  assert.deepEqual(receipts, []);
  assert.equal(silent.arm.keystrokes.leaks.length, 0);
  assert.equal(silent.arm.probes.keystrokes.status, "skipped");
  assert.equal(silent.gate, "insufficient-evidence");

  // A visible iframe can send to its own site. The hidden owners must not be exercised.
  const frames = await visit("frames");
  assert.deepEqual(receipts, ["/visible"]);
  assert.equal(frames.arm.keystrokes.iframeFieldsTyped, 1);
  assert.equal(frames.arm.keystrokes.leaks.length, 0);
  assert.equal(frames.gate, "pass");
});

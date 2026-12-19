import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { evaluatePolicyGatesV3, verifyReportV3Json } from "./v3/cli/formatters";
import { closeSharedBrowserV3, scanSiteV3 } from "./v3/scanner";
import { toPublicScanReportV3 } from "./v3/public-report";

test("typing evidence follows receiver receipts for search, contact and self-clearing fields", async t => {
  const receipts: string[] = [];
  const server = http.createServer((req, res) => {
    if (req.method === "POST") {
      let body = "";
      req.setEncoding("utf8");
      req.on("data", part => { body += part; });
      req.on("end", () => {
        const expected = req.url?.startsWith("/suggest/") ? /^sblcanary[0-9a-f]+$/ : /^sblcanary[0-9a-f]+@example\.invalid$/;
        receipts.push(expected.test(body) ? req.url! : "unexpected");
        res.writeHead(204).end();
      });
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html" });
    const page = '<!doctype html><link rel="icon" href="data:,"><h1>Contact</h1>';
    if (req.url === "/bounded" || req.url === "/within" || req.url === "/seven" || req.url === "/broken-label") {
      const first = req.url === "/broken-label"
        ? `<input aria-labelledby="missing" oninput="fetch('/unexpected', { method: 'POST', body: this.value })">`
        : '<input name="quiet">';
      res.end(page + first + (req.url === "/seven" ? "<input>".repeat(6) : "") +
        "<span></span>".repeat(req.url === "/bounded" ? 1501 : 2) + '<div id="host"></div>' +
        `<script>
          const root = document.getElementById("host").attachShadow({mode:"open"});
          root.innerHTML = '<input type="email" data-sbl-scenario="signup">';
          root.querySelector("input").oninput = e => fetch("http://localhost:" + location.port + "/marked",
            { method: "POST", mode: "no-cors", body: e.target.value });
        </script>`);
      return;
    }
    if (req.url === "/unresolved") {
      res.end(page + `<input type="email" aria-labelledby="missing" oninput="fetch('/unexpected', {method: 'POST', body: this.value})">`);
      return;
    }
    if (req.url === "/suggestions" || req.url === "/mixed") {
      res.end(page + `<input id="short" name="search_query">
        <textarea id="long" placeholder="Search"></textarea><input id="native" type="search">
        ${req.url === "/mixed" ? '<input type="email" autocomplete="email" id="contact">' : ""}
        <script>
          document.addEventListener("input", ({ target }) => {
            const path = target.id === "contact" ? "/contact" : "/suggest/" + target.id;
            fetch("http://localhost:" + location.port + path, { method: "POST", mode: "no-cors", body: target.value });
          });
        </script>`);
      return;
    }
    if (req.url === "/frames") {
      const src = "http://localhost:" + req.socket.localPort;
      res.end(page + `<iframe style="opacity:0" src="${src}/transparent"></iframe>
        <div inert><iframe src="${src}/inert"></iframe></div>
        <iframe src="${src}/visible"></iframe>`);
      return;
    }
    if (req.url === "/inline-host") {
      res.end(page + `<iframe width="500" height="250" src="http://localhost:${req.socket.localPort}/host"></iframe>`);
      return;
    }
    if (req.url === "/host") {
      // A different base URL must not change the origin inherited from
      // this embedded document or turn a send to itself into a finding.
      res.end(page + `<iframe srcdoc="<base href='http://127.0.0.1:${req.socket.localPort}/'>
        <input type='email' oninput=&quot;fetch('http://localhost:${req.socket.localPort}/inline-self',
          {method:'POST', body:this.value})&quot;>"></iframe>`);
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
  async function visit(path: string, typingScenario?: string) {
    receipts.length = 0;
    const report = await scanSiteV3({
      url: `http://127.0.0.1:${port}/${path}`, activeInputProbe: true, scrollCheck: false, policyCheck: false
    }, {
      typingScenario, allowLoopbackFixture: true, disableBrowserRetry: true, passiveDwellMs: 450, inputDwellMs: 500,
      adblockEngine: { check: () => false, checkWithMethod: () => false },
      resolveCnameChain: async () => ({ chain: [], terminated: true })
    });
    const arm = report.leadArm;
    assert.equal(arm.loadOutcome, "ok");
    assert.deepEqual(verifyReportV3Json(JSON.stringify(report)).issues, []);
    assert.doesNotMatch(JSON.stringify(report), /sblcanary/i);
    assert.deepEqual(toPublicScanReportV3(report).leadArm.keystrokes, arm.keystrokes);
    return { arm, gate: evaluatePolicyGatesV3(report, null, ["keystrokes"], "lead", [], typingScenario).decisions[0].kind };
  }
  const unresolved = await visit("unresolved");
  assert.deepEqual(receipts, []);
  assert.equal(unresolved.arm.keystrokes.discovery?.searchExcluded, 0);
  assert.deepEqual(unresolved.arm.probes.keystrokes, { status: "partial", reason: "input-label-unresolved" });
  assert.equal(unresolved.gate, "insufficient-evidence");
  const shadow = await visit("broken-label");
  assert.deepEqual(receipts, ["/marked"]);
  assert.equal(shadow.arm.keystrokes.fieldsTyped, 1);
  assert.equal(shadow.arm.keystrokes.shadowDomFieldsTyped, 1);
  assert.deepEqual(shadow.arm.keystrokes.leaks.map(l => [l.domain, l.transport]), [["localhost", "http-body"]]);
  assert.deepEqual(shadow.arm.probes.keystrokes, { status: "partial", reason: "input-label-unresolved" });
  assert.equal(shadow.gate, "policy-violation");
  const suggestions = await visit("suggestions");
  assert.deepEqual({
    receipts, fields: suggestions.arm.keystrokes.fieldsTyped, findings: suggestions.arm.keystrokes.leaks.length,
    gate: suggestions.gate
  }, { receipts: [], fields: 0, findings: 0, gate: "insufficient-evidence" });
  assert.deepEqual(suggestions.arm.probes.keystrokes, { status: "skipped", reason: "input-search-excluded" });
  assert.equal(suggestions.arm.keystrokes.discovery?.searchExcluded, 3);
  const reached = await visit("within", "signup");
  assert.equal(reached.arm.keystrokes.fieldsTyped, 1);
  assert.equal(reached.gate, "policy-violation");
  assert.deepEqual(receipts, ["/marked"]);
  const missing = await visit("within", "other");
  assert.equal(missing.arm.keystrokes.fieldsTyped, 0);
  assert.equal(missing.gate, "insufficient-evidence");
  assert.deepEqual(receipts, []);
  for (const [path, reason, fields] of [["bounded", "input-element-limit", 1], ["seven", "input-field-limit", 6]] as const) {
    const limited = await visit(path);
    assert.equal(limited.arm.keystrokes.fieldsTyped, fields);
    assert.deepEqual(limited.arm.keystrokes.discovery?.limits, [reason]);
    assert.equal(limited.arm.probes.keystrokes.status, "partial");
    assert.equal(limited.gate, "insufficient-evidence");
    assert.deepEqual(receipts, []);
  }

  const mixed = await visit("mixed");
  assert.deepEqual(receipts, ["/contact"]);
  assert.equal(mixed.arm.keystrokes.fieldsTyped, 1);
  assert.deepEqual(mixed.arm.keystrokes.fieldTypes, ["email"]);
  assert.equal(mixed.arm.keystrokes.leaks.length, 1);
  assert.equal(mixed.gate, "policy-violation");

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

  const nested = await visit("inline-host");
  assert.deepEqual(receipts, ["/inline-self"]);
  assert.equal(nested.arm.keystrokes.iframeFieldsTyped, 1);
  assert.equal(nested.arm.keystrokes.leaks.length, 0);
  assert.equal(nested.arm.probes.keystrokes.status, "complete");
  assert.equal(nested.gate, "pass");
});

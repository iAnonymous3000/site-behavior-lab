import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { gitFixtureEnv, initFixtureRepo, removeFixtureTree, runFixtureGit } from "./git-fixture";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import http from "node:http";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { NODE_ADBLOCK_ENGINE_VERSION } from "./legacy-methodology";
import { evaluateFailOnRulesV3 } from "./v3/cli/formatters";
import { reportToSarifV3 } from "./v3/cli/sarif";
import { makeSyntheticArmV3, makeSyntheticReportV3 } from "./v3-test-fixtures";
import { makeTestPdfV3 } from "./v3-test-pdf";
import { renderTsxComponent } from "./v3-test-render";
import { closeSharedBrowserV3, scanSiteV3 } from "./v3/scanner";
import { validateScanReportV3 } from "./v3/schema";

/**
 * End-to-end live Chromium + CDP integration test for the modular v3 scanner.
 * Exercises:
 *  - Flattened CDP network capture (allowlisted headers, initiator call stacks)
 *  - Persisted phases (passive-load, consent-choice, scroll-interaction, active-input, policy-check)
 *  - 2-layer consent dark-pattern audit & 2nd-layer reject navigation + __tcfapi/__uspapi
 *  - First-party sGTM GA4 + scroll-depth beacon + Meta CAPI decoding
 *  - Shadow DOM active input typing & keystroke-leak detection
 *  - Canvas + MutationObserver + JS document.cookie fingerprinting detection
 *  - Local privacy policy cross-check
 *  - Concurrent multi-arm comparison execution (baseline + gpc + consent-reject)
 */
test("v3 CDP-native scanner executes concurrent multi-arm scans against a live fixture", async (t) => {
  const documentGpcHeaders: (string | undefined)[] = [];
  const server = http.createServer((req, res) => {
    const url = req.url ?? "/";
    if (url === "/" || url.startsWith("/?")) {
      documentGpcHeaders.push(req.headers["sec-gpc"]?.toString());
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Set-Cookie": [
          "session_id=abc123; Path=/; HttpOnly; Max-Age=31536000; SameSite=Lax",
          "js_tracker_id=server-only; Path=/other; SameSite=Lax"
        ],
        "Referrer-Policy": "strict-origin-when-cross-origin",
        "Content-Security-Policy": "default-src 'self' 'unsafe-inline'"
      });
      res.end(`<!doctype html>
<html lang="en">
<head><title>SBL v3 Fixture</title></head>
<body style="height: 3000px;">
  <h1>Fixture Store</h1>
  <div id="shadow-host"></div>
  <div id="cookie-banner" role="dialog" style="position:fixed;bottom:0;left:0;right:0;background:#fff;padding:16px;">
    <p>We use cookies and privacy partners for analytics.</p>
    <button id="onetrust-accept-btn-handler" style="width:200px;height:60px;">Accept All</button>
    <button id="onetrust-pc-btn-handler" style="width:120px;height:30px;">Cookie Settings</button>
  </div>
  <div id="pref-modal" style="display:none;position:fixed;top:20px;left:20px;background:#eee;padding:16px;">
    <label><input type="checkbox" checked /> Marketing cookies</label>
    <button class="ot-pc-refuse-all-handler" style="width:120px;height:36px;">Reject All</button>
  </div>
  <footer><a href="/privacy-policy">Privacy Policy</a></footer>
  <script>
    // 1. Register __tcfapi & __uspapi
    let rejected = false;
    window.__tcfapi = (cmd, ver, cb) => {
      cb({ gdprApplies: true, eventStatus: "useractioncomplete", purpose: { consents: { "1": !rejected, "3": !rejected }, legitimateInterests: { "1": false, "3": false } } }, true);
    };
    window.__uspapi = (cmd, ver, cb) => cb({ uspString: "1YNN" }, true);

    document.getElementById("onetrust-pc-btn-handler").addEventListener("click", () => {
      document.getElementById("pref-modal").style.display = "block";
    });
    document.querySelector(".ot-pc-refuse-all-handler").addEventListener("click", () => {
      rejected = true;
      document.getElementById("pref-modal").style.display = "none";
      document.getElementById("cookie-banner").style.display = "none";
    });

    // 2. JS cookie + localStorage + MutationObserver replay + Canvas fingerprint
    document.cookie = "js_tracker_id=999; path=/; max-age=8640000";
    document.cookie = "rejected_probe=unused; Domain=example.invalid; Path=/";
    localStorage.setItem("visitor_pref", "dark-mode-value-secret😀");
    sessionStorage.setItem("language", "日本語");
    for (let i = 0; i < 12; i++) {
      const face = i % 2 ? "Arial" : '"ARIAL"';
      document.fonts.check((10 + i) + "px " + face + ", Fallback" + i);
    }
    new MutationObserver(() => {}).observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    const c = document.createElement("canvas");
    c.width = 200; c.height = 50;
    const ctx = c.getContext("2d");
    ctx.fillText("fingerprint-probe", 10, 20);
    c.toDataURL();

    // 3. First-party sGTM GA4 + Meta CAPI beacons
    fetch("/g/collect?v=2&tid=G-FIXTURE1&en=page_view&gcs=G111");
    fetch("/tr?id=123456&ev=PageView&ud[em]=abc");

    // 4. Scroll-triggered beacon
    let scrollSent = false;
    window.addEventListener("scroll", () => {
      if (!scrollSent && window.scrollY > 200) {
        scrollSent = true;
        fetch("/g/collect?v=2&tid=G-FIXTURE1&en=scroll&epn.percent_scrolled=75");
      }
    });

    // 5. Open Shadow DOM input field
    const host = document.getElementById("shadow-host");
    const sr = host.attachShadow({ mode: "open" });
    const input = document.createElement("input");
    input.type = "email";
    input.style.width = "220px";
    input.style.height = "32px";
    sr.appendChild(input);
  </script>
</body>
</html>`);
      return;
    }

    if (url === "/privacy-policy") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><html lang="en"><body>
        <h1>Privacy Policy</h1>
        <p>We do not sell or share your personal information. We honor Global Privacy Control (GPC) signals sent by your browser.
        This fixture privacy policy contains detailed sections describing our data practices, storage retention limits, visitor rights,
        and contact procedures so that automated text length checks recognize it as a complete policy document rather than a navigation hub.
        We use Google Analytics for aggregated site traffic measurement, while omitting other embedded services from this notice text.</p>
      </body></html>`);
      return;
    }

    res.writeHead(204);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const baseUrl = `http://127.0.0.1:${addr.port}/`;

  t.after(async () => {
    await closeSharedBrowserV3();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const report = await scanSiteV3(
    {
      url: baseUrl,
      scrollCheck: true,
      activeInputProbe: true,
      policyCheck: true,
      comparisons: ["gpc", "consent-reject"]
    },
    {
      allowLoopbackFixture: true,
      passiveDwellMs: 500,
      scrollDwellMs: 400,
      inputDwellMs: 400,
      resolveCnameChain: async () => ({ chain: [], terminated: true })
    }
  );

  // 1. Schema validity & redaction
  assert.deepEqual(validateScanReportV3(report), []);
  assert.equal(report.schemaVersion, 3);
  assert.equal(report.comparisonArms.length, 2);
  assert.deepEqual(report.comparisons.map((delta) => delta.axis), ["gpc", "consent-reject"]);

  // Check the actual scan against the installed browser and the bundled lists.
  // Schema validation alone also accepts reports from older toolchains.
  const engines = report.provenance.engineVersions;
  const browsers = JSON.parse(readFileSync("node_modules/playwright-core/browsers.json", "utf8")).browsers;
  const shell = browsers.find((entry: { name: string }) => entry.name === "chromium-headless-shell");
  assert.equal(engines.chromium, shell.browserVersion);
  assert.equal(engines.playwright, JSON.parse(readFileSync("node_modules/playwright/package.json", "utf8")).version);
  assert.equal(engines.adblockRust, NODE_ADBLOCK_ENGINE_VERSION);
  assert.equal(engines.filterListsDigest, JSON.parse(readFileSync("lib/adblock-wasm/brave-default-filters.meta.json", "utf8")).manifestDigest);

  // 2. Persisted phases completed
  const lead = report.leadArm;
  assert.equal(lead.loadOutcome, "ok");
  assert.equal(lead.httpStatus, 200);
  for (const phaseName of ["passive-load", "consent-choice", "scroll-interaction", "active-input", "policy-check"]) {
    assert.ok(lead.phases.some((p) => p.name === phaseName && p.status === "completed"), `phase ${phaseName} must complete`);
  }

  // 3. Headers, cookie provenance, and UTF-8 value sizes without retaining any values
  const docReq = lead.network.find((r) => r.resourceType === "document");
  assert.equal(docReq?.responseHeaders.referrerPolicy, "strict-origin-when-cross-origin");
  assert.equal(docReq?.responseHeaders.contentSecurityPolicyPresent, true);
  const httpCookie = lead.cookies.find((c) => c.name === "session_id");
  assert.ok(httpCookie && httpCookie.httpOnly === true && httpCookie.setVia === "http");
  assert.equal(httpCookie.phase, "passive-load", "initial HTTP cookie must be attributed to passive-load");
  assert.ok(httpCookie.ttlDays !== null && httpCookie.ttlDays > 300);
  const sameName = lead.cookies.filter((c) => c.name === "js_tracker_id");
  assert.deepEqual(sameName.map((c) => c.path).sort(), ["/", "/other"]);
  assert.ok(sameName.every((c) => c.setVia === "unknown" && c.phase === "passive-load"));
  assert.equal(lead.cookies.some((c) => c.name === "rejected_probe"), false);
  assert.equal(lead.fingerprinting.find((f) => f.kind === "document-cookie-writes")?.count, 2);
  assert.equal(JSON.stringify(report).includes("abc123"), false, "cookie value must never persist");
  assert.equal(JSON.stringify(report).includes("server-only"), false);
  assert.equal(JSON.stringify(report).includes("dark-mode-value-secret"), false, "storage value must never persist");
  assert.equal(JSON.stringify(report).includes("日本語"), false);
  const local = lead.storage.find((s) => s.area === "localStorage" && s.keyOrStore === "visitor_pref");
  assert.equal(local?.phase, "passive-load");
  assert.equal(local?.valueBytes, Buffer.byteLength("dark-mode-value-secret😀"));
  assert.equal(lead.storage.find((s) => s.area === "sessionStorage" && s.keyOrStore === "language")?.valueBytes, 9);

  // 4. First-party sGTM GA4 + scroll-depth + Meta CAPI beacons decoded!
  const ga = lead.beacons.find((b) => b.format === "ga4");
  assert.ok(ga, "first-party GA4 sGTM beacon must be decoded");
  assert.equal(ga.serverSideTagging, true);
  assert.ok(ga.events.includes("page_view"));
  assert.ok(ga.events.includes("scroll"));
  assert.deepEqual(ga.scrollDepths, [75]);
  assert.ok(lead.beacons.some((b) => b.format === "meta-pixel" && b.identifierCategories.includes("email")));

  // 5. Fingerprinting & MutationObserver replay detected
  const fpKinds = lead.fingerprinting.map((f) => f.kind);
  assert.ok(fpKinds.includes("canvas"));
  assert.ok(fpKinds.includes("mutation-observer-replay"));
  assert.ok(fpKinds.includes("document-cookie-writes"));
  assert.equal(fpKinds.includes("dom-font-enumeration"), false, "sizes and fallbacks do not imply distinct probes");

  // 6. Shadow DOM input typed cleanly and keystroke probe recorded complete
  assert.equal(lead.keystrokes.fieldsTyped, 1);
  assert.equal(lead.keystrokes.shadowDomFieldsTyped, 1);
  assert.equal(lead.probes.keystrokes.status, "complete");

  // 7. Consent control observations on baseline + 2nd-layer reject on comparison arm
  assert.equal(lead.consent.banner.detected, true);
  assert.equal(lead.consent.banner.cmp, "OneTrust");
  assert.equal(lead.consent.banner.hasFirstLayerAccept, true);
  assert.equal(lead.consent.banner.hasFirstLayerReject, false);
  assert.equal(lead.consent.banner.hasSettingsEntry, true);
  const rejectArm = report.comparisonArms.find((a) => a.armId === "consent-reject");
  assert.ok(rejectArm);
  assert.equal(rejectArm.consent.interaction.clicked, true);
  assert.equal(rejectArm.consent.interaction.layer, 2);
  assert.equal(rejectArm.consent.verification.tcf.state, "denied");
  assert.equal(rejectArm.consent.verification.consistency, "verified");
  assert.equal(rejectArm.consent.banner.secondLayerRejectDetected, true);

  // 8. Corroborate each document with its page readback and the server's unordered log.
  assert.deepEqual(documentGpcHeaders.sort(), ["1", undefined, undefined]);
  const gpcArm = report.comparisonArms.find((a) => a.armId === "gpc-enabled");
  assert.ok(gpcArm);
  assert.deepEqual([lead, gpcArm, rejectArm].map((arm) => arm.gpcPageReadback), [false, true, false]);
  assert.deepEqual([lead, gpcArm, rejectArm].map((arm) =>
    arm.network.find((row) => row.resourceType === "document")?.requestHeaders.secGpc), [undefined, "1", undefined]);

  // 9. Policy probe extracted claims
  assert.ok(lead.policy);
  assert.ok(lead.policy.claims.some((c) => c.kind === "no-selling-or-sharing"));
  assert.ok(lead.policy.claims.some((c) => c.kind === "honors-gpc"));
});

test("v3 scanner marks probes.keystrokes as skipped when a page has zero eligible input fields", async (t) => {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html>
<html lang="en">
<head><title>No-Form Fixture</title></head>
<body>
  <h1>Static Article</h1>
  <form role="search"><input type="search" name="q" placeholder="Search" /></form>
  <p>No email, contact, or account form fields exist on this page.</p>
  <script>
    for (let i = 0; i < 10; i++) document.fonts.check("12px Candidate" + i + ", sans-serif");
  </script>
</body>
</html>`);
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const baseUrl = `http://127.0.0.1:${addr.port}/`;

  t.after(async () => {
    await closeSharedBrowserV3();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const report = await scanSiteV3(
    { url: baseUrl, activeInputProbe: true, policyCheck: false, scrollCheck: false },
    { allowLoopbackFixture: true, passiveDwellMs: 300, resolveCnameChain: async () => ({ chain: [], terminated: true }) }
  );

  assert.deepEqual(validateScanReportV3(report), []);
  assert.equal(report.leadArm.keystrokes.fieldsTyped, 0);
  assert.equal(report.leadArm.probes.keystrokes.status, "skipped");
  assert.equal(report.leadArm.probes.keystrokes.reason, "input-search-excluded");
  assert.ok(
    report.leadArm.phases.some(
      (p) => p.name === "active-input" && p.status === "skipped" && p.reason === "input-search-excluded"
    )
  );
  assert.equal(report.leadArm.probes.policy.status, "skipped");
  assert.equal(report.leadArm.probes.policy.reason, "probe-disabled");
  const fonts = report.leadArm.fingerprinting.find((f) => f.kind === "dom-font-enumeration");
  assert.equal(fonts?.evidence.distinctFonts, 10);
  assert.equal(JSON.stringify(report).includes("Candidate9"), false);
});

test("a displaced font observation crosses the frame collector, report, CLI and SARIF once", async t => {
  const server = http.createServer((req, res) => {
    if (req.url === "/fonts.js") {
      res.writeHead(200, { "Content-Type": "text/javascript" });
      res.end('for(let i=0;i<10;i++)document.fonts.check("12px PrivateFamily"+i)');
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html" });
    const header = '<!doctype html><link rel="icon" href="data:,"><h1>Travel planner</h1>';
    res.end(req.url === "/chart" ? header + `
      <script>for(let i=0;i<590;i++)document.fonts.check("12px Inter")</script>
      <script src="/fonts.js"></script>
      <script>document.createElement("canvas").getContext("2d").measureText("label")</script>`
      : header + '<p>Timetable and local departures</p><iframe src="/chart"></iframe>');
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await closeSharedBrowserV3();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const report = await scanSiteV3({
    url: `http://127.0.0.1:${address.port}/`, scrollCheck: false, activeInputProbe: false, policyCheck: false
  }, {
    allowLoopbackFixture: true, disableBrowserRetry: true, passiveDwellMs: 300,
    resolveCnameChain: async () => ({ chain: [], terminated: true })
  });
  assert.deepEqual(validateScanReportV3(report), []);
  assert.deepEqual(report.leadArm.probes.fingerprinting,
    { status: "partial", reason: "event-cap-reached", omittedCount: 1 });
  const fonts = report.leadArm.fingerprinting.find(f => f.kind === "dom-font-enumeration");
  assert.deepEqual(fonts?.realms, ["iframe"]);
  assert.deepEqual(fonts?.evidence, { checkCalls: 10, distinctFonts: 10 });
  assert.equal(report.leadArm.summary.fingerprintKindsCount, 1);
  assert.equal(evaluateFailOnRulesV3(report, null, ["fingerprinting"])[0]?.kind, "policy-violation");
  const sarif = reportToSarifV3(report);
  assert.deepEqual(sarif.runs[0].results.filter(r => r.ruleId === "SBL-FINGERPRINTING").map(r => r.level), ["warning"]);
  assert.doesNotMatch(JSON.stringify([report, sarif]), /PrivateFamily|thresholdEvidence/);
});

// A scheduled workflow can run from main while production pins a different checkout.
const productionCommit = "a".repeat(40);
const workflowCommit = "b".repeat(40);

function monitorReport(targetUrl: string) {
  const domain = new URL(targetUrl).hostname;
  const canonicalDomain = domain.replace(/^www\./, "");
  const template = makeSyntheticArmV3();
  const leadArm = makeSyntheticArmV3({
    finalUrl: targetUrl,
    conditions: { ...template.conditions, gpcEnabled: true, activeInputProbe: false },
    network: [{
      ...template.network[0], url: targetUrl, domain, registrableDomain: canonicalDomain, requestHeaders: { secGpc: "1" }
    }],
    cookies: [],
    keystrokes: { ...template.keystrokes, fieldsTyped: 0, fieldTypes: [] },
    probes: { ...template.probes, keystrokes: { status: "skipped", reason: "probe-disabled" } }
  });
  return makeSyntheticReportV3({
    targetUrl, finalUrl: targetUrl, canonicalDomain, leadArm, scannedAt: new Date().toISOString()
  });
}

async function syntheticMonitorFixture(t: TestContext, rollout?: { root: string; live: string; reported: string }) {
  const submitted: { url: string }[] = [];
  let report: ReturnType<typeof monitorReport>;
  let expiresAt: string;
  let fault = "";
  const server = http.createServer((req, res) => {
    if (req.url === "/api/health" && rollout) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ deployment: rollout.live, workerDeployment: rollout.live,
        ok: fault !== "unhealthy", scansAvailable: true }));
      return;
    }
    if (req.method === "OPTIONS" && req.url === "/api/v3/scan") {
      res.writeHead(204).end();
      return;
    }
    if (req.method === "POST" && req.url === "/api/v3/scan") {
      let body = "";
      req.setEncoding("utf8");
      req.on("data", chunk => { body += chunk; });
      req.on("end", () => {
        const payload = JSON.parse(body);
        submitted.push(payload);
        if (fault === "busy" || fault === "busy-long" || (fault === "busy-once" && submitted.length === 1)) {
          res.writeHead(503, { "retry-after": fault === "busy-long" ? "999" : "1" })
            .end(JSON.stringify({ ok: false, cause: "scanner-busy", error: "private-canary" }));
          return;
        }
        if (fault === "unknown-cause") {
          res.writeHead(503, { "retry-after": "1" })
            .end(JSON.stringify({ ok: false, cause: "private-canary" }));
          return;
        }
        if (fault === "bad-post" || fault === "text-500" || (fault === "html-502" && submitted.length === 1)) {
          res.writeHead(fault === "bad-post" ? 200 : fault === "text-500" ? 500 : 502)
            .end("<html>private-canary</html>");
          return;
        }
        report = monitorReport(payload.url);
        report.provenance.buildCommit = rollout?.reported ?? productionCommit;
        if (fault === "wrong-build" || fault === "wrong-build-timeout") report.provenance.buildCommit = workflowCommit;
        if (fault === "local-build") report.provenance.buildCommit = "local-dev";
        if (fault === "empty-build") report.provenance.buildCommit = "";
        if (fault === "wrong-version") report.provenance.scannerVersion = "sbl-v3.8.0";
        if ((fault === "timeout" || fault === "wrong-build-timeout") && submitted.length === 1) report.leadArm.loadOutcome = "timeout";
        if (fault === "wrong-target") report.targetUrl = "https://unrelated.example/";
        if (fault === "no-evidence") report.leadArm.network = [];
        if (fault === "active") report.leadArm.conditions.activeInputProbe = true;
        if (fault === "dishonest") report.leadArm.probes.keystrokes = { status: "complete" };
        const { probes } = report.leadArm;
        if (fault === "lost-cookies") probes.cookies = { status: "unavailable" };
        if (fault === "lost-storage") probes.storage = { status: "partial", reason: "storage-read-failed" };
        if (fault === "lost-worker") probes.fingerprinting = { status: "partial", reason: "worker-channel-unavailable" };
        if (fault === "no-policy") {
          probes.policy = { status: "unavailable", reason: "no-policy-link-found" };
          probes.adblockLists = { status: "complete" };
        }
        const days = fault === "too-long" ? 8 : fault === "too-short" ? 6 : 7;
        const skew = fault === "fast-clock" ? 30_000 : fault === "far-future" ? 120_000 : 0;
        const issued = Date.now() + skew;
        if (fault === "fast-clock") report.scannedAt = new Date(issued).toISOString();
        if (fault === "lost-index" || fault === "split-expiry") report.scannedAt = new Date(issued - 20_000).toISOString();
        const start = fault === "split-expiry" ? issued : Math.min(issued, Date.parse(report.scannedAt));
        expiresAt = new Date(start + days * 86_400_000).toISOString();
        const apiPath = `/api/v3/reports/${report.reportId}`;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({
          ok: true, reportId: fault === "wrong-id" ? "unrelated" : report.reportId,
          issuedAt: fault === "missing-issue" ? null : new Date(issued).toISOString(),
          expiresAt: fault === "missing-expiry" ? null : expiresAt,
          sharePath: `/v3/reports/${report.reportId}`, apiPath,
          pdfPath: fault === "wrong-path" ? "/other.pdf" : `${apiPath}/pdf`,
          report
        }));
      });
      return;
    }
    if (req.method === "GET" && req.url === `/api/v3/reports/${report.reportId}`) {
      if (fault === "unavailable-json") {
        res.writeHead(503).end(report.reportId);
        return;
      }
      if (fault === "invalid-json") {
        res.writeHead(200, { "content-type": "application/json" }).end("private-canary " + report.reportId);
        return;
      }
      // A different key order is fine. An altered fact, even under the same ID, is not.
      const copy = structuredClone(report);
      if (fault === "changed-row") copy.leadArm.network[0].encodedBytes++;
      if (fault === "changed-summary") copy.leadArm.summary.totalRequests++;
      if (fault === "changed-outcome") copy.leadArm.loadOutcome = "timeout";
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(Object.fromEntries(Object.entries(copy).reverse())));
      return;
    }
    if (req.method === "GET" && req.url === `/v3/reports/${report.reportId}`) {
      if (fault === "invalid-content-type") {
        res.writeHead(200, { "content-type": "private-canary/" + report.reportId }).end();
        return;
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      let displayed: string | null = expiresAt;
      if (fault === "lost-index" || fault === "split-expiry") displayed = new Date(Date.parse(report.scannedAt) + 7 * 86_400_000).toISOString();
      if (fault === "wrong-display") displayed = new Date(Date.parse(expiresAt) + 1_000).toISOString();
      if (fault === "no-display") displayed = null;
      res.end(renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", { report, expiresAt: displayed }));
      return;
    }
    if (req.method === "GET" && req.url === `/api/v3/reports/${report.reportId}/pdf`) {
      if (fault === "busy-pdf" || fault === "unknown-pdf") {
        res.writeHead(503, {
          "x-sbl-pdf-failure-stage": fault === "busy-pdf" ? "renderer" : "private-canary-" + report.reportId
        }).end("private-canary " + report.reportId);
        return;
      }
      if (fault === "oversized-pdf") {
        res.writeHead(200, { "content-type": "application/pdf", "content-length": 128 * 1024 * 1024 }).end();
        return;
      }
      res.writeHead(200, { "content-type": "application/pdf" });
      res.end(fault === "short-pdf" ? "%PDF-" : makeTestPdfV3(
        fault === "other-pdf" ? "20261126-11111111222222223333333344444444" : report.reportId,
        fault === "other-site" ? "unrelated.example" : report.canonicalDomain
      ));
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const origin = `http://127.0.0.1:${addr.port}`;
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));

  async function run(scenario = "", overrides: NodeJS.ProcessEnv = {}) {
    submitted.length = 0;
    fault = scenario;
    return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(process.execPath, [path.join(process.cwd(), "scripts/smoke-production-v3-synthetic.mjs")], {
        cwd: rollout?.root,
        env: {
          ...gitFixtureEnv(),
          GITHUB_OUTPUT: undefined,
          PRODUCTION_SYNTHETIC_TRACK_ROLLOUT: undefined,
          GITHUB_ACTIONS: "true",
          GITHUB_STEP_SUMMARY: undefined,
          GITHUB_SHA: workflowCommit,
          EXPECTED_PRODUCTION_SHA: productionCommit,
          ...overrides,
          SCAN_BASE_URL: origin,
          PRODUCTION_SYNTHETIC_MONITOR_TOKEN: "production-v3-synthetic-test-token-123456"
        },
        stdio: ["ignore", "pipe", "pipe"]
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", c => { stdout += String(c); });
      child.stderr.on("data", c => { stderr += String(c); });
      child.on("error", reject);
      child.on("close", code => resolve({ code, stdout, stderr }));
    });
  }
  return { run, submitted };
}

test("only a verified production advance can defer a complete synthetic", async t => {
  const root = mkdtempSync(path.join(tmpdir(), "sbl-synthetic-git-"));
  t.after(() => removeFixtureTree(root));
  initFixtureRepo(root);
  const git = (...args: string[]) => runFixtureGit(root, args).trim();
  const commit = (name: string) => {
    git("commit", "--allow-empty", "-qm", name);
    return git("rev-parse", "HEAD");
  };
  const pin = commit("pinned");
  const next = commit("next");
  const latest = commit("latest");
  git("branch", "-f", "production", latest);
  git("remote", "add", "origin", root);
  git("checkout", "-q", "--detach", pin);
  const fork = commit("outside production");
  git("checkout", "-q", "--detach", pin);
  const rollout = { root, live: next, reported: next };
  const { run, submitted } = await syntheticMonitorFixture(t, rollout);
  let attempt = 0;
  const check = async (fault = "", expected = pin) => {
    const output = path.join(root, "result-" + ++attempt);
    const result = await run(fault, {
      PRODUCTION_SYNTHETIC_TRACK_ROLLOUT: "1", EXPECTED_PRODUCTION_SHA: expected, GITHUB_OUTPUT: output
    });
    assert.equal(submitted.length, 1);
    assert.doesNotMatch(result.stdout + result.stderr, /production-v3-synthetic-test-token/);
    return { ...result, output };
  };
  const deferred = await check();
  assert.equal(deferred.code, 0, deferred.stderr);
  assert.match(deferred.stderr, /Production advanced during the probe/);
  assert.doesNotMatch(deferred.stdout, /PASS/);
  assert.equal(readFileSync(deferred.output, "utf8"), "deferred=true\n");
  const pinned = await check("", next);
  assert.equal(pinned.code, 0, pinned.stderr);
  assert.equal(readFileSync(pinned.output, "utf8"), "verified=" + next + "\n");
  for (const [live, reported, expected, fault] of [
    [fork, fork, pin, ""], [next, next, fork, ""], [latest, next, pin, ""],
    [next, next, pin, "unhealthy"],
    [next, next, latest, ""], [next, next, pin, "other-pdf"], [next, next, next, "wrong-version"]
  ]) {
    Object.assign(rollout, { live, reported });
    const failed = await check(fault, expected);
    assert.equal(failed.code, 1, failed.stdout);
    assert.throws(() => readFileSync(failed.output), { code: "ENOENT" });
  }
});

test("the production synthetic checks the pinned scanner build and version before trying another target", async (t) => {
  const { run, submitted } = await syntheticMonitorFixture(t);
  const current = await run();
  assert.equal(current.code, 0, current.stderr);
  for (const fault of ["wrong-build", "wrong-build-timeout", "local-build", "empty-build", "wrong-version"]) {
    const bad = await run(fault);
    assert.equal(bad.code, 1, fault);
    assert.match(bad.stderr, /scanner build or version/, fault);
    assert.doesNotMatch(bad.stderr, /b{40}|production-v3-synthetic-test-token/);
    assert.equal(submitted.length, 1, fault);
  }
  for (const pin of [undefined, "", "local-dev", productionCommit.slice(0, 12)]) {
    const bad = await run("", { EXPECTED_PRODUCTION_SHA: pin });
    assert.equal(bad.code, 1);
    assert.match(bad.stderr, /EXPECTED_PRODUCTION_SHA/);
    assert.equal(submitted.length, 0, "a missing or invalid hosted pin must stop before submission");
  }
  const local = { GITHUB_ACTIONS: undefined, EXPECTED_PRODUCTION_SHA: undefined };
  const standalone = await run("local-build", local);
  assert.equal(standalone.code, 0, standalone.stderr);
  assert.equal((await run("local-build", { GITHUB_ACTIONS: undefined })).code, 1);
  assert.equal((await run("empty-build", local)).code, 1);
});

test("production v3 synthetic smoke verifies fresh POST /api/v3/scan, persistence, HTML, PDF, and probe coverage", async (t) => {
  const { run, submitted } = await syntheticMonitorFixture(t);
  const okRun = await run();
  assert.equal(okRun.code, 0, okRun.stderr);
  assert.match(okRun.stdout, /PASS production v3 synthetic completed.*keystroke-probe=skipped\[0 fields\]/);
  assert.deepEqual(submitted, [{
    url: "https://www.iana.org/domains/reserved",
    device: "desktop",
    gpcEnabled: true,
    compareGpc: false,
    compareShields: false,
    compareConsent: false,
    consentMode: "observe"
  }]);

  for (const scenario of ["fast-clock", "lost-index"]) {
    const result = await run(scenario);
    assert.equal(result.code, 0, result.stderr);
  }
  for (const [fault, error] of [
    ["bad-post", /POST .*request or response failed/],
    ["text-500", /failed \(500\)/],
    ["unknown-cause", /failed \(503\)/],
    ["busy-long", /failed \(503, cause=scanner-busy\)/],
    ["lost-cookies", /missing required coverage .*cookies=unavailable/],
    ["lost-storage", /missing required coverage .*storage=partial/],
    ["lost-worker", /missing required coverage .*fingerprinting=partial/],
    ["dishonest", /requested target and visit settings/],
    ["active", /requested target and visit settings/],
    ["wrong-target", /requested target/],
    ["no-evidence", /network evidence/],
    ["wrong-id", /report ID or paths/],
    ["wrong-path", /report ID or paths/],
    ["missing-issue", /7-day expiry/],
    ["split-expiry", /7-day expiry/],
    ["missing-expiry", /7-day expiry/],
    ["too-short", /7-day expiry/],
    ["too-long", /7-day expiry/],
    ["far-future", /7-day expiry/],
    ["no-display", /expected share expiry/],
    ["wrong-display", /expected share expiry/],
    ["changed-summary", /differs from the fresh scan/],
    ["changed-row", /differs from the fresh scan/],
    ["changed-outcome", /differs from the fresh scan/],
    ["unavailable-json", /report JSON.*503/],
    ["invalid-json", /report JSON request or response failed/],
    ["invalid-content-type", /report HTML.*content.type/],
    ["busy-pdf", /report PDF.*503.*stage=renderer/],
    ["unknown-pdf", /report PDF.*503.*stage=unclassified/],
    ["oversized-pdf", /report PDF request or response failed/],
    ["short-pdf", /exported PDF was unreadable/],
    ["other-pdf", /exported PDF was unreadable/],
    ["other-site", /exported PDF was unreadable/]
  ] as const) {
    const bad = await run(fault);
    assert.equal(bad.code, 1, fault);
    assert.match(bad.stderr, error, fault);
    assert.doesNotMatch(bad.stderr + bad.stdout, /unrelated\.example|production-v3-synthetic-test-token|private-canary|\d{8}-[a-f0-9]{16,64}/);
    assert.equal(submitted.length, 1, `${fault} must fail without a second scan`);
  }
});

test("smoke-production-v3-synthetic falls back to the second candidate target on loadOutcome timeout", async (t) => {
  const { run, submitted } = await syntheticMonitorFixture(t);
  const result = await run("timeout");
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(submitted.map(payload => payload.url), [
    "https://www.iana.org/domains/reserved",
    "https://www.w3.org/TR/"
  ]);
  assert.match(result.stderr, /WARN v3 synthetic target https:\/\/www\.iana\.org\/domains\/reserved failed/);
  assert.match(result.stderr, /::warning .*v3 synthetic target/);
  assert.match(result.stdout, /PASS .*target=https:\/\/www\.w3\.org\/TR\/ failed-targets=1/);
});

test("the monitor retries one explicit busy refusal and distinguishes target gaps from probe failures", async t => {
  const { run, submitted } = await syntheticMonitorFixture(t);
  const dir = mkdtempSync(path.join(tmpdir(), "sbl-synthetic-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const summary = path.join(dir, "summary.md");
  const fallback = await run("html-502", { GITHUB_STEP_SUMMARY: summary });
  assert.equal(fallback.code, 0, fallback.stderr);
  assert.match(fallback.stderr, /::warning .*answered 502/);
  assert.doesNotMatch(fallback.stderr, /private-canary/);
  assert.match(readFileSync(summary, "utf8"), /target=https:\/\/www\.w3\.org\/TR\/ failed-targets=1/);
  const policy = await run("no-policy");
  assert.equal(policy.code, 0, policy.stderr);
  assert.match(policy.stdout, /cookies=\w+ storage=\w+ .*cname=\w+ .*policy=unavailable adblockLists=complete/);
  for (const fault of ["busy-once", "busy"]) {
    const result = await run(fault);
    assert.equal(result.code, fault === "busy" ? 1 : 0, result.stderr);
    assert.equal(submitted.length, 2);
    assert.deepEqual(submitted[0], submitted[1]);
    assert.match(result.stderr, /::warning .*cause=scanner-busy/);
    assert.doesNotMatch(result.stderr, /private-canary/);
    if (fault === "busy") assert.match(result.stderr, /failed \(503, cause=scanner-busy\)/);
    else assert.match(result.stdout, /failed-targets=0 busy-retries=1/);
  }
});

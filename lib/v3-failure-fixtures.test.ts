import assert from "node:assert/strict";
import http from "node:http";
import { test, type TestContext } from "node:test";
import { chromium, type Browser } from "playwright";
import { evaluateFailOnRulesV3, formatReportMarkdownV3 } from "./v3/cli/formatters";
import { reportToSarifV3 } from "./v3/cli/sarif";
import { readPage } from "./v3/online/capture";
import { blankVisit } from "./v3/online/record";
import { runCnameProbeV3 } from "./v3/probes/cname-probe";
import { prepareConsentControlsInPage } from "./v3/probes/consent-probe";
import { diffScanReportsV3 } from "./v3/runtime/watch-diff";
import * as armRunner from "./v3/scanner/run-arm";
import * as evidence from "./v3/summary-evidence";
import { PublicScanError } from "./public-errors";
import { closeSharedBrowserV3, scanSiteV3 } from "./v3/scanner";
import {
  applyArmDeadlineSweepV3,
  resolveFingerprintingProbeCoverageV3,
  runScanArmV3
} from "./v3/scanner/run-arm";
import { buildReportHighlightsV3 } from "./v3/scanner/summary";
import { validateScanReportV3, type NetworkRequestV3 } from "./v3/schema";

const NO_CNAME = async () => ({ chain: [], terminated: true });

// Signal the real arm deadline handler from the phase under test. On emulated
// Linux, navigation alone can consume a short arm timer. The stalled navigation
// case below still exercises the timer itself.
function armDeadlines(t: TestContext) {
  const run = armRunner.runScanArmV3;
  const controllers = new Map<string, AbortController>();
  const key = (port: string, gpc: boolean) => port + (gpc ? "-gpc" : "-baseline");
  t.mock.method(armRunner, "runScanArmV3", (options: armRunner.RunArmOptionsV3) => {
    const id = key(new URL(options.targetUrl).port, options.conditions.gpcEnabled);
    const controller = new AbortController();
    controllers.set(id, controller);
    return run({ ...options, armDeadlineSignal: controller.signal });
  });
  return {
    expire(req: http.IncomingMessage) {
      const id = key(String(req.socket.localPort), req.headers["sec-gpc"] === "1");
      controllers.get(id)?.abort();
    },
    fired(port: number, gpc = false) {
      return controllers.get(key(String(port), gpc))?.signal.aborted === true;
    }
  };
}

async function startFixtureServer(
  handler: http.RequestListener
): Promise<{ server: http.Server; port: number; close: () => Promise<void> }> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  return {
    server,
    port: addr.port,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  };
}

test("v3 failure fixture: HTTP error returns http-error with no claim of absence", async (t) => {
  const fixture = await startFixtureServer((_req, res) => {
    res.writeHead(500, { "Content-Type": "text/html; charset=utf-8" });
    res.end("<!doctype html><html><body><h1>Internal Server Error</h1></body></html>");
  });
  t.after(async () => {
    await closeSharedBrowserV3();
    await fixture.close();
  });

  const report = await scanSiteV3(
    {
      url: `http://127.0.0.1:${fixture.port}/error-500`,
      scrollCheck: false,
      activeInputProbe: false,
      policyCheck: false
    },
    { allowLoopbackFixture: true, passiveDwellMs: 250, resolveCnameChain: NO_CNAME }
  );

  assert.deepEqual(validateScanReportV3(report), []);
  assert.equal(report.leadArm.loadOutcome, "http-error");
  assert.equal(report.leadArm.httpStatus, 500);
  const highlights = buildReportHighlightsV3(report.leadArm);
  assert.equal(highlights[0]?.id, "visit-incomplete");
  assert.match(highlights[0]?.title ?? "", /HTTP 500/i);
  assert.equal(highlights.some((h) => h.id === "minimal-footprint"), false);
  const sarif = reportToSarifV3(report);
  assert.ok(sarif.runs[0].results.some((r) => r.ruleId === "SBL-INCOMPLETE-SCAN"));
});

test("v3 failure fixture: navigation error to closed port returns navigation-error with no claim of absence", async (t) => {
  // Reserve an ephemeral loopback port and close it immediately so navigation fails deterministically.
  const temp = await startFixtureServer((_req, res) => {
    res.writeHead(200);
    res.end("ok");
  });
  const closedPort = temp.port;
  await temp.close();
  t.after(async () => {
    await closeSharedBrowserV3();
  });

  const report = await scanSiteV3(
    {
      url: `http://127.0.0.1:${closedPort}/`,
      scrollCheck: false,
      activeInputProbe: false,
      policyCheck: false
    },
    { allowLoopbackFixture: true, navigationTimeoutMs: 3_000, passiveDwellMs: 200, resolveCnameChain: NO_CNAME }
  );

  assert.deepEqual(validateScanReportV3(report), []);
  assert.equal(report.leadArm.loadOutcome, "navigation-error");
  assert.equal(report.leadArm.httpStatus, null);
  const highlights = buildReportHighlightsV3(report.leadArm);
  assert.equal(highlights[0]?.id, "visit-incomplete");
  assert.equal(highlights.some((h) => h.id === "minimal-footprint"), false);
  const sarif = reportToSarifV3(report);
  assert.ok(sarif.runs[0].results.some((r) => r.ruleId === "SBL-INCOMPLETE-SCAN"));
});

test("v3 failure fixture: visit deadline timeout returns timeout and skips later phases", async (t) => {
  const openResponses: http.ServerResponse[] = [];
  const fixture = await startFixtureServer((_req, res) => {
    openResponses.push(res);
    // Intentionally never respond so the navigation/arm deadline fires.
  });
  t.after(async () => {
    for (const r of openResponses) {
      try {
        r.destroy();
      } catch {}
    }
    await closeSharedBrowserV3();
    await fixture.close();
  });

  const report = await scanSiteV3(
    {
      url: `http://127.0.0.1:${fixture.port}/slow`,
      scrollCheck: true,
      activeInputProbe: true,
      policyCheck: false
    },
    {
      allowLoopbackFixture: true,
      navigationTimeoutMs: 700,
      armDeadlineMs: 1_100,
      passiveDwellMs: 200,
      resolveCnameChain: NO_CNAME
    }
  );

  assert.deepEqual(validateScanReportV3(report), []);
  assert.equal(report.leadArm.loadOutcome, "timeout");
  const highlights = buildReportHighlightsV3(report.leadArm);
  assert.equal(highlights[0]?.id, "visit-incomplete");
  assert.match(highlights[0]?.title ?? "", /timed out/i);
  assert.equal(highlights.some((h) => h.id === "minimal-footprint"), false);
  const sarif = reportToSarifV3(report);
  assert.ok(sarif.runs[0].results.some((r) => r.ruleId === "SBL-INCOMPLETE-SCAN"));
});

test("v3 failure fixture: CDP Network.enable attach failure marks all network-derived probes unavailable", async (t) => {
  const fixture = await startFixtureServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end("<!doctype html><html><body><h1>Attach Failure Fixture</h1></body></html>");
  });
  const realBrowser = await chromium.launch({ headless: true });
  t.after(async () => {
    await realBrowser.close();
    await fixture.close();
  });

  // Wrap Browser.newContext so CDP Network.enable rejects inside a real Chromium visit.
  const wrappedBrowser = {
    newContext: async (...args: Parameters<Browser["newContext"]>) => {
      const ctx = await realBrowser.newContext(...args);
      const origNewCdp = ctx.newCDPSession.bind(ctx);
      ctx.newCDPSession = async (page) => {
        const cdp = await origNewCdp(page);
        const origSend = cdp.send.bind(cdp);
        cdp.send = ((method: string, params?: Record<string, unknown>) => {
          if (method === "Network.enable") {
            return Promise.reject(new Error("simulated Network.enable failure"));
          }
          return origSend(method as never, params as never);
        }) as typeof cdp.send;
        return cdp;
      };
      return ctx;
    }
  } as unknown as Browser;

  const { arm } = await runScanArmV3({
    armId: "baseline",
    label: "Baseline visit",
    targetUrl: `http://127.0.0.1:${fixture.port}/`,
    conditions: {
      device: "desktop",
      gpcEnabled: false,
      shieldsMode: "off",
      consentMode: "observe",
      scrollCheck: false,
      activeInputProbe: true,
      policyCheck: false
    },
    browser: wrappedBrowser,
    adblockEngine: null,
    allowLoopbackFixture: true,
    passiveDwellMs: 250,
    resolveCnameChain: NO_CNAME
  });

  assert.equal(arm.probes.network.status, "unavailable");
  assert.equal(arm.probes.network.reason, "network-enable-failed");
  assert.equal(arm.probes.websockets.status, "unavailable");
  assert.equal(arm.probes.serviceWorkers.status, "unavailable");
  assert.equal(arm.probes.beacons.status, "unavailable");
  assert.equal(arm.probes.cname.status, "unavailable");
  assert.equal(arm.probes.keystrokes.status, "unavailable");
  const highlights = buildReportHighlightsV3(arm);
  assert.equal(highlights[0]?.id, "network-unavailable");
  assert.equal(highlights.some((h) => h.id === "minimal-footprint"), false);
});

test("v3 failure fixture: Brave Shields blocked route stops tracker requests and excludes blocked hosts from contacted counts", async (t) => {
  let trackerHits = 0;
  const trackerFixture = await startFixtureServer((req, res) => {
    if (req.url === "/fbevents.js") {
      trackerHits += 1;
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
      res.end("window.__fbLoaded = true;");
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const pageFixture = await startFixtureServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html lang="en"><body>
      <h1>Shields Fixture</h1>
      <script src="http://localhost:${trackerFixture.port}/fbevents.js"></script>
    </body></html>`);
  });

  t.after(async () => {
    await closeSharedBrowserV3();
    await pageFixture.close();
    await trackerFixture.close();
  });

  const report = await scanSiteV3(
    {
      url: `http://127.0.0.1:${pageFixture.port}/`,
      scrollCheck: false,
      activeInputProbe: false,
      policyCheck: false,
      comparisons: ["shields-standard", "shields-aggressive"]
    },
    { allowLoopbackFixture: true, passiveDwellMs: 350, resolveCnameChain: NO_CNAME }
  );

  assert.deepEqual(validateScanReportV3(report), []);
  // Baseline hits localhost once; both Shields arms abort the route so trackerHits stays 1.
  assert.equal(trackerHits, 1, "only the unblocked baseline arm should reach /fbevents.js");
  assert.equal(report.leadArm.summary.thirdPartyDomains, 1);
  const baseFb = report.leadArm.network.find((r) => r.url.includes("/fbevents.js"));
  assert.ok(baseFb);
  assert.equal(baseFb.shields.matched, true);
  assert.equal(baseFb.shields.blocked, false);

  for (const armId of ["shields-standard", "shields-aggressive"]) {
    const shieldsArm = report.comparisonArms.find((a) => a.armId === armId);
    assert.ok(shieldsArm, `${armId} arm must be present`);
    assert.equal(shieldsArm.loadOutcome, "ok");
    assert.equal(shieldsArm.summary.thirdPartyDomains, 0, `${armId} must exclude blocked host from contacted 3P domains`);
    const blockedReq = shieldsArm.network.find((r) => r.url.includes("/fbevents.js"));
    assert.ok(blockedReq, `${armId} should record the attempted request row`);
    assert.equal(blockedReq.shields.blocked, true, `${armId} must mark the stopped route as blocked`);
    const delta = report.comparisons.find((c) => c.variantArmId === armId);
    assert.ok(delta, `${armId} must emit a valid comparison delta`);
    assert.ok(delta.shieldsBlockedCount >= 1);
    assert.equal(delta.thirdPartyDomainsDelta, -1);
  }
});

test("v3 failure fixture: unattached worker marks network coverage partial while attached worker requests are captured", async (t) => {
  let workerFetched = false;
  const fixture = await startFixtureServer((req, res) => {
    if (req.url === "/worker.js") {
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
      res.end(`fetch("/from-worker").then(() => postMessage("ok"));`);
      return;
    }
    if (req.url === "/from-worker") {
      workerFetched = true;
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html lang="en"><body>
      <h1>Worker Fixture</h1>
      <script>new Worker("/worker.js");</script>
    </body></html>`);
  });

  const plainBrowser = await chromium.launch({ headless: true });
  t.after(async () => {
    await plainBrowser.close();
    await closeSharedBrowserV3();
    await fixture.close();
  });

  // 1. Default shared browser captures dedicated worker requests cleanly.
  const capturedReport = await scanSiteV3(
    {
      url: `http://127.0.0.1:${fixture.port}/`,
      scrollCheck: false,
      activeInputProbe: false,
      policyCheck: false
    },
    { allowLoopbackFixture: true, passiveDwellMs: 450, resolveCnameChain: NO_CNAME }
  );
  assert.deepEqual(validateScanReportV3(capturedReport), []);
  assert.equal(workerFetched, true);
  const workerReqs = capturedReport.leadArm.network.filter((r) => r.url.includes("/from-worker"));
  assert.equal(
    workerReqs.length,
    1,
    `expected exactly 1 network row for /from-worker, got ${workerReqs.length}`
  );
  assert.equal(capturedReport.leadArm.probes.network.status, "complete");

  // 2. Without a DevTools worker channel, worker requests are unobserved and dependent probes mark partial.
  const unobservedReport = await scanSiteV3(
    {
      url: `http://127.0.0.1:${fixture.port}/`,
      scrollCheck: false,
      activeInputProbe: false,
      policyCheck: false
    },
    { browser: plainBrowser, allowLoopbackFixture: true, passiveDwellMs: 450, resolveCnameChain: NO_CNAME }
  );

  assert.deepEqual(validateScanReportV3(unobservedReport), []);
  assert.equal(unobservedReport.leadArm.probes.network.status, "partial");
  assert.equal(unobservedReport.leadArm.probes.network.reason, "worker-requests-unobserved");
  assert.equal(unobservedReport.leadArm.probes.beacons.status, "partial");
  assert.equal(unobservedReport.leadArm.probes.cname.status, "partial");
});

test("v3 failure fixture: a rejected consent search leaves the loaded page's controls unchecked", async (t) => {
  const fixture = await startFixtureServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><div id="onetrust-banner-sdk" role="dialog">
      <p>We use cookies.</p><button id="onetrust-accept-btn-handler">Accept All</button>
    </div>`);
  });
  t.after(() => fixture.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  let rejected = false;
  browser.on("context", context => context.once("page", page => {
    const frame = page.mainFrame();
    const evaluateHandle = frame.evaluateHandle;
    t.mock.method(frame, "evaluateHandle", async (fn: unknown, ...args: unknown[]) => {
      if (fn !== prepareConsentControlsInPage) return Reflect.apply(evaluateHandle, frame, [fn, ...args]);
      rejected = true;
      throw new Error("Simulated consent inspection failure");
    });
  }));

  const report = await scanSiteV3(
    { url: `http://127.0.0.1:${fixture.port}/`, scrollCheck: false, activeInputProbe: false, policyCheck: false },
    { browser, allowLoopbackFixture: true, passiveDwellMs: 100, resolveCnameChain: NO_CNAME }
  );
  const arm = report.leadArm;
  assert.equal(rejected, true);
  assert.equal(arm.loadOutcome, "ok");
  assert.equal(arm.probes.consent.status, "partial");
  assert.equal(arm.probes.consent.reason, "consent-probe-error");
  const phase = arm.phases.find(p => p.name === "consent-choice");
  assert.equal(phase?.status, "partial");
  assert.equal(phase?.reason, "consent-probe-error");
  assert.match(formatReportMarkdownV3(report), /^\| Consent controls \| Check did not finish \|$/m);
});

test("v3 failure fixture: second-layer modal with only a save button is never treated as reject-all", async (t) => {
  const fixture = await startFixtureServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html lang="en"><body>
      <h1>Save-Only Consent Fixture</h1>
      <div id="onetrust-banner-sdk" role="dialog" style="position:fixed;bottom:0;left:0;right:0;background:#fff;padding:16px;">
        <p>We use cookies and privacy partners for analytics.</p>
        <button id="onetrust-accept-btn-handler" style="width:160px;height:44px;">Accept All</button>
        <button id="onetrust-pc-btn-handler" style="width:160px;height:44px;">Cookie Settings</button>
      </div>
      <div id="ot-pc-content" style="display:none;position:fixed;top:20px;left:20px;background:#eee;padding:16px;">
        <label><input type="checkbox" checked /> Advertising</label>
        <button class="save-preference-btn-handler" style="width:160px;height:40px;">Save Preferences</button>
      </div>
      <script>
        document.getElementById("onetrust-pc-btn-handler").addEventListener("click", () => {
          document.getElementById("ot-pc-content").style.display = "block";
        });
      </script>
    </body></html>`);
  });

  t.after(async () => {
    await closeSharedBrowserV3();
    await fixture.close();
  });

  const report = await scanSiteV3(
    {
      url: `http://127.0.0.1:${fixture.port}/`,
      scrollCheck: false,
      activeInputProbe: false,
      policyCheck: false,
      comparisons: ["consent-reject"]
    },
    { allowLoopbackFixture: true, passiveDwellMs: 300, resolveCnameChain: NO_CNAME }
  );

  assert.deepEqual(validateScanReportV3(report), []);
  const rejectArm = report.comparisonArms.find((a) => a.armId === "consent-reject");
  assert.ok(rejectArm);
  assert.equal(rejectArm.consent.interaction.clicked, false);
  assert.match(rejectArm.label, /no reject control clicked/i);
  assert.equal(report.comparisons.length, 0, "unclicked reject arm must not emit a comparison delta");
});

test("v3 failure fixture: request cap marks network and dependent probes partial with omitted count", async (t) => {
  const fixture = await startFixtureServer((req, res) => {
    if (req.url?.startsWith("/asset/")) {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("ok");
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html lang="en"><body>
      <h1>Busy Page Fixture</h1>
      <form><input type="email" name="email" style="width:200px;height:30px;" /></form>
      <script>
        for (let i = 0; i < 6; i++) fetch("/asset/" + i);
      </script>
    </body></html>`);
  });

  t.after(async () => {
    await closeSharedBrowserV3();
    await fixture.close();
  });

  const report = await scanSiteV3(
    {
      url: `http://127.0.0.1:${fixture.port}/`,
      scrollCheck: false,
      activeInputProbe: true,
      policyCheck: false
    },
    {
      allowLoopbackFixture: true,
      passiveDwellMs: 400,
      inputDwellMs: 250,
      maxRequests: 3,
      resolveCnameChain: NO_CNAME
    }
  );

  assert.deepEqual(validateScanReportV3(report), []);
  assert.equal(report.leadArm.network.length, 3);
  assert.equal(report.leadArm.probes.network.status, "partial");
  assert.equal(report.leadArm.probes.network.reason, "request-cap-reached");
  assert.ok((report.leadArm.probes.network.omittedCount ?? 0) >= 3);
  assert.equal(report.leadArm.probes.beacons.status, "partial");
  assert.equal(report.leadArm.probes.cname.status, "partial");
  assert.equal(report.leadArm.probes.keystrokes.status, "partial");
  const highlights = buildReportHighlightsV3(report.leadArm);
  assert.ok(highlights.some((h) => h.id === "partial-capture"));
  assert.equal(highlights.some((h) => h.id === "minimal-footprint"), false);
});

test("v3 clean fixture: plain static page produces zero findings across highlights, SARIF, and CLI gates", async (t) => {
  const fixture = await startFixtureServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html lang="en">
      <head><title>Clean Static Page</title></head>
      <body>
        <h1>Plain Document</h1>
        <p>No third-party scripts, no cookies, no storage, no beacons, and no trackers.</p>
        <form>
          <label for="contact-email">Newsletter</label>
          <input id="contact-email" type="email" name="email" style="width:220px;height:32px;" />
        </form>
      </body>
    </html>`);
  });

  t.after(async () => {
    await closeSharedBrowserV3();
    await fixture.close();
  });

  const report = await scanSiteV3(
    {
      url: `http://127.0.0.1:${fixture.port}/`,
      scrollCheck: true,
      activeInputProbe: true,
      policyCheck: false
    },
    {
      allowLoopbackFixture: true,
      passiveDwellMs: 300,
      scrollDwellMs: 250,
      inputDwellMs: 250,
      resolveCnameChain: NO_CNAME
    }
  );

  assert.deepEqual(validateScanReportV3(report), []);
  const arm = report.leadArm;
  assert.equal(arm.loadOutcome, "ok");
  assert.equal(arm.httpStatus, 200);
  assert.equal(arm.phases.find((phase) => phase.name === "scroll-interaction")?.status, "completed");
  assert.equal(arm.probes.network.status, "complete");
  assert.equal(arm.probes.keystrokes.status, "complete");
  assert.equal(arm.keystrokes.fieldsTyped, 1);
  assert.equal(arm.summary.thirdPartyDomains, 0);
  assert.equal(arm.summary.thirdPartyRequests, 0);
  assert.equal(arm.summary.trackingRequests, 0);
  assert.equal(arm.summary.cookiesTotal, 0);
  assert.equal(arm.summary.storageKeysTotal, 0);
  assert.equal(arm.summary.beaconPlatforms, 0);
  assert.equal(arm.summary.serverSideTaggingEndpoints, 0);
  assert.equal(arm.summary.cnameCloaksCount, 0);
  assert.equal(arm.summary.fingerprintKindsCount, 0);
  assert.equal(arm.summary.keystrokeLeaksCount, 0);

  const highlights = buildReportHighlightsV3(arm);
  assert.deepEqual(
    highlights.map((h) => h.id),
    ["minimal-footprint"],
    `clean page must produce no elevated findings: ${JSON.stringify(highlights)}`
  );

  const sarif = reportToSarifV3(report);
  assert.deepEqual(
    sarif.runs[0].results,
    [],
    `clean page must emit zero SARIF results: ${JSON.stringify(sarif.runs[0].results)}`
  );

  const violations = evaluateFailOnRulesV3(report, null, [
    "keystrokes",
    "cname",
    "sgtm",
    "fingerprinting",
    "beacon-pii",
    "third-parties>0"
  ]);
  assert.deepEqual(
    violations,
    [],
    `clean page must pass every --fail-on gate: ${JSON.stringify(violations)}`
  );
});

test("v3 failure fixture: arm deadline firing after an HTTP 200 load records timeout, skips later phases, marks probes partial, and drops comparisons", async (t) => {
  const deadline = armDeadlines(t);
  const fixture = await startFixtureServer((req, res) => {
    if (req.url === "/scrolled") {
      deadline.expire(req);
      res.writeHead(204).end();
      return;
    }
    if (req.url === "/app.js") {
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
      res.end("document.cookie = 'sbl_post_load=1; path=/';");
      return;
    }
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Set-Cookie": "sbl_server_cookie=1; Path=/"
    });
    res.end(`<!doctype html><html lang="en"><head><title>Post-Load Deadline Fixture</title></head>
      <body style="min-height: 2400px;">
        <h1>Post-Load Deadline Fixture</h1>
        <script>addEventListener("scroll", () => fetch("/scrolled").catch(() => {}), { once: true });</script>
        <form><input type="email" name="email" style="width:200px;height:30px;" /></form>
        <script src="/app.js"></script>
      </body></html>`);
  });

  t.after(async () => {
    await closeSharedBrowserV3();
    await fixture.close();
  });

  const report = await scanSiteV3(
    {
      url: `http://127.0.0.1:${fixture.port}/`,
      scrollCheck: true,
      activeInputProbe: true,
      policyCheck: true,
      comparisons: ["gpc"]
    },
    {
      allowLoopbackFixture: true,
      navigationTimeoutMs: 5_000,
      passiveDwellMs: 250,
      scrollDwellMs: 1_500,
      inputDwellMs: 800,
      armDeadlineMs: 30_000,
      resolveCnameChain: NO_CNAME
    }
  );

  assert.ok(deadline.fired(fixture.port), "baseline must reach the first scroll");
  assert.ok(deadline.fired(fixture.port, true), "GPC must reach the first scroll");
  assert.deepEqual(validateScanReportV3(report), []);
  assert.equal(report.leadArm.httpStatus, 200, "page must have completed HTTP 200 navigation before deadline fired");
  const passivePhase = report.leadArm.phases.find((p) => p.name === "passive-load");
  assert.equal(passivePhase?.status, "completed", "passive-load must complete before post-load deadline fires");
  assert.equal(report.leadArm.loadOutcome, "timeout", "deadline firing after HTTP 200 must record loadOutcome timeout");
  assert.equal(report.leadArm.probes.network.status, "partial");
  assert.equal(report.leadArm.probes.network.reason, "arm-deadline-exceeded");
  assert.equal(report.leadArm.probes.cookies.status, "partial");
  assert.equal(report.leadArm.probes.cookies.reason, "arm-deadline-exceeded");
  const scrollPhase = report.leadArm.phases.find((p) => p.name === "scroll-interaction");
  assert.ok(scrollPhase, "expected scroll-interaction phase record");
  assert.equal(scrollPhase.status, "partial", "scroll phase interrupted by arm deadline must be marked partial");
  assert.equal(scrollPhase.reason, "arm-deadline-exceeded");
  const inputPhase = report.leadArm.phases.find((p) => p.name === "active-input");
  assert.equal(inputPhase?.status, "skipped");
  assert.equal(inputPhase?.reason, "arm-deadline-exceeded");
  assert.equal(report.comparisons.length, 0, "comparison deltas must be dropped when an arm times out after load");

  const highlights = buildReportHighlightsV3(report.leadArm);
  assert.equal(highlights[0]?.id, "visit-incomplete");
  assert.match(highlights[0]?.title ?? "", /timed out/i);
  assert.equal(highlights.some((h) => h.id === "minimal-footprint"), false);
  const sarif = reportToSarifV3(report);
  assert.ok(sarif.runs[0].results.some((r) => r.ruleId === "SBL-INCOMPLETE-SCAN"));
});

test("the scroll verdict requires a final acknowledgement but does not wait for handle disposal", async () => {
  const calls: (number | undefined)[] = [];
  let disposing = false;
  const page = {
    async evaluateHandle() {
      return {
        async evaluate(_fn: unknown, fraction?: number) {
          calls.push(fraction);
          return true;
        },
        dispose() {
          disposing = true;
          return new Promise<void>(() => {});
        }
      };
    }
  } as unknown as Parameters<typeof armRunner.runBoundedScroll>[0];
  const samples: number[] = [];
  const collector = {
    async readScrollMetrics() {
      samples.push(calls.length);
      return { height: 4000, viewport: 800, top: calls.length ? 3200 : 0 };
    }
  };
  assert.deepEqual(await armRunner.runBoundedScroll(page, 0, collector), {});
  assert.deepEqual(samples, [0, 4]);
  assert.deepEqual(calls, [0.35, 0.7, 1, undefined]);
  assert.ok(disposing);
});

test("v3 scroll depth: ambiguous endpoints remain partial even with successful commands", async () => {
  const page = {
    async evaluateHandle() {
      return { async evaluate() { return true; }, async dispose() {} };
    }
  } as unknown as Parameters<typeof armRunner.runBoundedScroll>[0];
  const start = { height: 3000, viewport: 800, top: 0 };
  const end = { ...start, top: 2200 };
  await Promise.all([
    [null, end], [start, null], [end, end], [start, { ...end, viewport: 700 }],
    [start, { ...end, top: 2199 }], [{ ...start, height: 800 }, end]
  ].map(async ([initial, final]) => {
    let count = 0;
    const outcome = await armRunner.runBoundedScroll(page, 0, {
      async readScrollMetrics() { return count++ === 0 ? initial : final; }
    });
    assert.deepEqual(outcome, { reason: "scroll-depth-unverified" });
    assert.equal(count, 2);
  }));
});

test("the scroll timeout records the last wait before a late acknowledgement during the dwell", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const reply = Promise.withResolvers<boolean>();
  let samples = 0;
  const commands: number[] = [];
  let disposed = false;
  const page = {
    async evaluateHandle() {
      return {
        evaluate(_fn: unknown, fraction: number) {
          commands.push(fraction);
          return reply.promise;
        },
        async dispose() { disposed = true; }
      };
    }
  } as unknown as Parameters<typeof armRunner.runBoundedScroll>[0];
  const result = armRunner.runBoundedScroll(page, 1_200, {
    async readScrollMetrics() { samples++; return null; }
  });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(commands, [0.35]);
  now = 5_000;
  t.mock.timers.tick(now);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(samples, 1);
  assert.equal(disposed, false);
  reply.resolve(true);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(disposed, true);
  now += 1_200;
  t.mock.timers.tick(1_200);
  assert.deepEqual(await result, { reason: "scroll-timeout", scrollTimeoutAt: "step-35" });
  assert.deepEqual(commands, [0.35]);
  assert.equal(samples, 1);
});

for (const fault of ["scroll-timeout", "scroll-error"] as const) {
  test(`v3 failure fixture: ${fault} leaves scrolling partial without losing later input evidence`, async (t) => {
    const receipts: string[] = [];
    const controlPauses: number[] = [];
    const fixture = await startFixtureServer((req, res) => {
      const control = req.headers["sec-gpc"] === "1";
      if (!control && req.url === "/release") {
        // Hold the first scroll command beyond its five-second budget, then
        // release the renderer during the dwell, independently of typing.
        const release = setTimeout(() => res.writeHead(204).end(), 5_200);
        res.once("close", () => clearTimeout(release));
        return;
      }
      if (req.url !== "/") {
        if (control && req.url?.startsWith("/pauses/")) {
          controlPauses.push(...req.url.slice("/pauses/".length).split("/").map(Number));
        }
        if (req.url?.startsWith("/step/") || req.url === "/typed-after-release") {
          receipts.push((control ? "control" : "baseline") + req.url);
        }
        res.writeHead(204).end();
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><html lang="en"><body style="margin:0;height:3000px">
        <h1 style="margin:0">Scroll and input fixture</h1>
        <input type="email" name="email" style="width:220px;height:32px">
        <script>
          const fault = ${JSON.stringify(control ? null : fault)};
          const scroll = window.scrollTo.bind(window);
          const timer = window.setTimeout.bind(window);
          const steps = [];
          let released = false;
          window.scrollTo = (x, y) => {
            if (fault === "scroll-error") throw new Error("Scroll failed");
            steps.push(performance.now());
            scroll(x, y);
            fetch("/step/" + steps.length + "/" + y);
            document.body.style.height = "4000px";
            if (fault === "scroll-timeout" && steps.length === 1) {
              const request = new XMLHttpRequest();
              request.open("GET", "/release", false);
              request.send();
              released = request.status === 204;
            }
          };
          // One control swallows 200 ms timers, the other fires them early.
          // Neither page can change the scanner's pauses.
          window.setTimeout = (callback, ms, ...args) => {
            if (!fault && steps.length && ms === 200) {
              if (${fault === "scroll-timeout"}) return 0;
              return timer(callback, 0, ...args);
            }
            return timer(callback, ms, ...args);
          };
          addEventListener("input", () => {
            if (released) fetch("/typed-after-release");
            if (!fault) {
              const typed = performance.now();
              const pauses = steps.map((at, i) => Math.floor((steps[i + 1] ?? typed) - at));
              fetch("/pauses/" + pauses.join("/"));
            }
          }, { once: true });
        </script></body></html>`);
    });
    t.after(async () => {
      await closeSharedBrowserV3();
      await fixture.close();
    });
    const report = await scanSiteV3(
      {
        url: `http://127.0.0.1:${fixture.port}/`,
        scrollCheck: true,
        activeInputProbe: true,
        policyCheck: false,
        comparisons: ["gpc"]
      },
      { allowLoopbackFixture: true, passiveDwellMs: 250, scrollDwellMs: 1_200, resolveCnameChain: NO_CNAME }
    );
    assert.deepEqual(validateScanReportV3(report), []);
    const baseline = report.leadArm;
    const control = report.comparisonArms[0];
    for (const arm of [baseline, control]) {
      assert.equal(arm.loadOutcome, "ok");
      assert.equal(arm.probes.network.status, "complete");
      assert.equal(arm.probes.keystrokes.status, "complete");
      assert.equal(arm.keystrokes.fieldsTyped, 1);
    }
    const scroll = baseline.phases.find((phase) => phase.name === "scroll-interaction");
    assert.equal(scroll?.status, "partial");
    assert.equal(scroll?.reason, fault);
    assert.equal(scroll?.scrollTimeoutAt, fault === "scroll-timeout" ? "step-35" : undefined);
    const malformed = structuredClone(report);
    const malformedScroll = malformed.leadArm.phases.find((p) => p.name === "scroll-interaction")!;
    Object.assign(malformedScroll, { scrollTimeoutAt: "unrecognized" });
    assert.ok(validateScanReportV3(malformed).length > 0);
    Object.assign(malformedScroll, { scrollTimeoutAt: "height", status: "completed" });
    assert.ok(validateScanReportV3(malformed).length > 0);
    malformedScroll.status = "partial";
    malformed.leadArm.conditions.scrollCheck = false;
    assert.ok(validateScanReportV3(malformed).some(issue => issue.includes("scrollTimeoutAt")));
    malformed.leadArm.conditions.scrollCheck = true;
    delete malformedScroll.scrollTimeoutAt;
    assert.deepEqual(validateScanReportV3(malformed), []);
    const controlScroll = control.phases.find((phase) => phase.name === "scroll-interaction");
    assert.equal(controlScroll?.status, "completed");
    assert.equal(controlScroll.scrollTimeoutAt, undefined);
    assert.deepEqual(receipts.filter((entry) => entry.startsWith("control")).sort(), [
      "control/step/1/1050", "control/step/2/2100", "control/step/3/3000"
    ]);
    // Measure in the renderer to exclude jitter in delivery of the receipts.
    // The final interval also includes the 1.2 s dwell before typing.
    assert.equal(controlPauses.length, 3);
    assert.ok(controlPauses[0] >= 180 && controlPauses[1] >= 180 && controlPauses[2] >= 1_380,
      `scroll pauses were shortened: ${controlPauses.join(", ")} ms`);
    assert.deepEqual(
      receipts.filter((entry) => entry.startsWith("baseline")).sort(),
      fault === "scroll-timeout" ? ["baseline/step/1/1050", "baseline/typed-after-release"] : []
    );
    assert.equal(report.comparisons.length, 0, "a partial scroll must withhold comparisons");
  });
}

test("v3 failure fixture: plain HTTP 403 returns http-error with no claim of absence", async (t) => {
  const fixture = await startFixtureServer((_req, res) => {
    res.writeHead(403, { "Content-Type": "text/html; charset=utf-8" });
    res.end(
      "<!doctype html><html lang='en'><head><title>Forbidden</title></head><body><h1>403 Forbidden</h1><p>You do not have permission to access this resource.</p></body></html>"
    );
  });

  t.after(async () => {
    await closeSharedBrowserV3();
    await fixture.close();
  });

  const report = await scanSiteV3(
    {
      url: `http://127.0.0.1:${fixture.port}/restricted`,
      scrollCheck: false,
      activeInputProbe: true,
      policyCheck: false
    },
    { allowLoopbackFixture: true, passiveDwellMs: 250, resolveCnameChain: NO_CNAME }
  );

  assert.deepEqual(validateScanReportV3(report), []);
  assert.equal(report.leadArm.httpStatus, 403);
  assert.equal(report.leadArm.loadOutcome, "http-error");
  assert.equal(report.leadArm.probes.consent.status, "skipped");
  assert.equal(report.leadArm.probes.keystrokes.status, "skipped");
  const highlights = buildReportHighlightsV3(report.leadArm);
  assert.equal(highlights[0]?.id, "visit-incomplete");
  assert.match(highlights[0]?.title ?? "", /HTTP 403/i);
  assert.equal(highlights.some((h) => h.id === "minimal-footprint"), false);
  const sarif = reportToSarifV3(report);
  assert.ok(sarif.runs[0].results.some((r) => r.ruleId === "SBL-INCOMPLETE-SCAN"));
  const gate = evaluateFailOnRulesV3(report, null, ["third-parties>0"]);
  assert.equal(gate.length, 1);
  assert.equal(gate[0].kind, "insufficient-evidence");
});

test("v3 failure fixture: HTTP 403 with a challenge body returns bot-wall rather than generic http-error", async (t) => {
  const fixture = await startFixtureServer((_req, res) => {
    res.writeHead(403, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html lang="en">
      <head><title>Storefront</title></head>
      <body>
        <h1>Please verify you are a human</h1>
        <p>Press &amp; Hold to confirm you are a human (and not a bot).</p>
      </body>
    </html>`);
  });

  t.after(async () => {
    await closeSharedBrowserV3();
    await fixture.close();
  });

  const report = await scanSiteV3(
    {
      url: `http://127.0.0.1:${fixture.port}/`,
      scrollCheck: false,
      activeInputProbe: true,
      policyCheck: false
    },
    { allowLoopbackFixture: true, passiveDwellMs: 250, resolveCnameChain: NO_CNAME }
  );

  assert.deepEqual(validateScanReportV3(report), []);
  assert.equal(report.leadArm.httpStatus, 403);
  assert.equal(report.leadArm.loadOutcome, "bot-wall");
  assert.equal(report.leadArm.probes.consent.status, "skipped");
  assert.equal(report.leadArm.probes.keystrokes.status, "skipped");
  const highlights = buildReportHighlightsV3(report.leadArm);
  assert.equal(highlights[0]?.id, "visit-incomplete");
  assert.match(highlights[0]?.title ?? "", /challenge or block page/i);
  assert.equal(highlights.some((h) => h.id === "minimal-footprint"), false);
  const sarif = reportToSarifV3(report);
  assert.ok(sarif.runs[0].results.some((r) => r.ruleId === "SBL-INCOMPLETE-SCAN"));
  const gate = evaluateFailOnRulesV3(report, null, ["third-parties>0"]);
  assert.equal(gate.length, 1);
  assert.equal(gate[0].kind, "insufficient-evidence");
});

test("v3 failure fixture: arm deadline firing during the typing test attributes deadline to active-input, fingerprinting, and end-sweep probes", async (t) => {
  const deadline = armDeadlines(t);
  const fixture = await startFixtureServer((req, res) => {
    if (req.url === "/typed") {
      deadline.expire(req);
      res.writeHead(204).end();
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html lang="en">
      <head><title>Typing Deadline Fixture</title></head>
      <body>
        <h1>Typing Deadline Fixture</h1>
        <script>addEventListener("input", () => fetch("/typed").catch(() => {}), { once: true });</script>
        <form>
          <input type="email" name="email" style="width:220px;height:32px;" />
        </form>
        <a href="/privacy">Privacy Policy</a>
      </body>
    </html>`);
  });

  t.after(async () => {
    await closeSharedBrowserV3();
    await fixture.close();
  });

  const report = await scanSiteV3(
    {
      url: `http://127.0.0.1:${fixture.port}/`,
      scrollCheck: false,
      activeInputProbe: true,
      policyCheck: true
    },
    {
      allowLoopbackFixture: true,
      navigationTimeoutMs: 5_000,
      passiveDwellMs: 150,
      inputDwellMs: 2_200,
      armDeadlineMs: 30_000,
      resolveCnameChain: NO_CNAME
    }
  );

  assert.ok(deadline.fired(fixture.port), "the fixture must receive an input event");
  assert.deepEqual(validateScanReportV3(report), []);
  assert.equal(report.leadArm.httpStatus, 200);
  assert.equal(report.leadArm.loadOutcome, "timeout");
  const passivePhase = report.leadArm.phases.find((p) => p.name === "passive-load");
  assert.equal(passivePhase?.status, "completed");
  const inputPhase = report.leadArm.phases.find((p) => p.name === "active-input");
  assert.ok(inputPhase, "expected active-input phase record");
  assert.equal(inputPhase.status, "partial", `expected active-input partial when deadline fires during typing test, got ${JSON.stringify(inputPhase)}`);
  assert.equal(inputPhase.reason, "arm-deadline-exceeded", `expected active-input phase reason arm-deadline-exceeded, got ${JSON.stringify(inputPhase)}`);
  assert.equal(
    report.leadArm.probes.keystrokes.reason,
    "arm-deadline-exceeded",
    `expected keystrokes probe reason arm-deadline-exceeded, got ${JSON.stringify(report.leadArm.probes.keystrokes)}`
  );
  assert.equal(
    report.leadArm.probes.fingerprinting.reason,
    "arm-deadline-exceeded",
    `expected fingerprinting probe reason arm-deadline-exceeded after deadline closed context, got ${JSON.stringify(report.leadArm.probes.fingerprinting)}`
  );
  assert.equal(
    report.leadArm.probes.policy.reason,
    "arm-deadline-exceeded",
    `expected policy probe reason arm-deadline-exceeded, got ${JSON.stringify(report.leadArm.probes.policy)}`
  );

  // Also verify deadline firing during policy-check attributes arm-deadline-exceeded (not policy-fetch-failed)
  const openPolicyResponses: http.ServerResponse[] = [];
  const slowPolicyFixture = await startFixtureServer((req, res) => {
    if (req.url === "/privacy") {
      openPolicyResponses.push(res);
      deadline.expire(req);
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html lang="en"><body><h1>Policy Deadline</h1><a href="/privacy">Privacy Policy</a></body></html>`);
  });
  t.after(async () => {
    for (const r of openPolicyResponses) {
      try {
        r.destroy();
      } catch {}
    }
    await slowPolicyFixture.close();
  });

  const policyReport = await scanSiteV3(
    {
      url: `http://127.0.0.1:${slowPolicyFixture.port}/`,
      scrollCheck: false,
      activeInputProbe: false,
      policyCheck: true
    },
    {
      allowLoopbackFixture: true,
      navigationTimeoutMs: 5_000,
      passiveDwellMs: 100,
      armDeadlineMs: 30_000,
      resolveCnameChain: NO_CNAME
    }
  );
  assert.ok(deadline.fired(slowPolicyFixture.port), "the fixture must receive the policy request");
  assert.deepEqual(validateScanReportV3(policyReport), []);
  assert.equal(policyReport.leadArm.loadOutcome, "timeout");
  assert.equal(
    policyReport.leadArm.probes.policy.reason,
    "arm-deadline-exceeded",
    `expected policy probe reason arm-deadline-exceeded when deadline fires during policy fetch, got ${JSON.stringify(policyReport.leadArm.probes.policy)}`
  );
  const policyPhase = policyReport.leadArm.phases.find((p) => p.name === "policy-check");
  assert.equal(policyPhase?.reason, "arm-deadline-exceeded");
});

test("a malformed Zaraz POST cannot establish an absence of contact fields", async t => {
  let posts = 0;
  const fixture = await startFixtureServer((req, res) => {
    if (req.method === "POST" && req.url === "/cdn-cgi/zaraz/t") {
      posts++;
      res.writeHead(204).end();
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(`<h1>Store</h1><script>fetch("/cdn-cgi/zaraz/t", {method: "POST", body: '{"client":'});</script>`);
  });
  t.after(async () => { await closeSharedBrowserV3(); await fixture.close(); });
  const report = await scanSiteV3(
    { url: "http://shop.localhost:" + fixture.port + "/", policyCheck: false, scrollCheck: false, activeInputProbe: false },
    { allowLoopbackFixture: true, passiveDwellMs: 300 }
  );
  assert.equal(posts, 1);
  assert.deepEqual(report.leadArm.beacons, []);
  assert.equal(report.leadArm.probes.beacons.reason, "payload-inspection-incomplete");
  assert.equal(evaluateFailOnRulesV3(report, null, ["beacon-pii"])[0]?.kind, "insufficient-evidence");
});

test("online notice identity needs a title or an independent visible heading", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: "block" });
  await page.route("**/*", route => route.fulfill({ contentType: "text/html", body: "<body></body>" }));
  await page.goto("https://shop.example/privacy");
  for (const [label, header, expected] of [
    ["navigation", '<nav><a href="/elsewhere">Privacy Policy</a></nav><h1>Catalog</h1>', false],
    ["linked heading", '<h1><a href="/elsewhere">Privacy Policy</a></h1><h2>Catalog</h2>', false],
    ["hidden heading", '<h1 hidden>Privacy Policy</h1><h2>Catalog</h2>', false],
    ["secondary heading", '<h1>Catalog</h1><h2>Privacy Policy</h2>', false],
    ["directory", '<h1>Privacy Center</h1><h2>Privacy Notice</h2>', false],
    ["regional index", '<title>Privacy Policy</title><h1>Choose your region</h1>', false],
    ["placeholder", '<title>Privacy Policy</title><p>Loading…</p>', false],
    ["French notice", '<h1>Politique de confidentialité</h1>', true],
    ["combined notice", '<h1>Privacy &amp; Cookie Policy</h1>', true],
    ["notice", '<h1>Privacy Policy</h1>', true],
    ["title", '<title>Website privacy notice</title><h1>Introduction</h1>', true]
  ] as const) {
    await page.setContent(header + "<p>" + "We use order details for fulfillment and refunds. ".repeat(12) + "</p>");
    const visit = blankVisit("notice", { role: "page", page: 1 }, true);
    await readPage(page, visit, true);
    assert.equal(visit.notice?.identified, expected, label);
  }
});

test("policy sampling waits for delayed notice text and rejects a privacy center", async t => {
  let hub = false, delay = 550;
  const fixture = await startFixtureServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/html" });
    const intro = "This document covers the processing of personal data for visitors to our website. ".repeat(8);
    if (req.url === "/") res.end('<h1>Store</h1><a href="/privacy">Privacy policy</a>');
    else if (req.url === "/privacy") res.end(hub
      ? '<h1>Privacy center</h1><p>' + intro + '</p><a href="/legal/policy">Privacy policy</a>'
      : '<h1>Privacy Policy</h1><p>We do not use cookies. ' + intro + '</p>' +
        '<script>setTimeout(() => document.body.innerHTML = "<h1>Privacy Policy</h1><p>We honor Global Privacy Control. ' +
        intro + '</p>", ' + delay + ')</script>');
    else res.end();
  });
  t.after(async () => { await closeSharedBrowserV3(); await fixture.close(); });
  const scan = () => scanSiteV3(
    { url: "http://shop.localhost:" + fixture.port + "/", policyCheck: true, scrollCheck: false, activeInputProbe: false },
    { allowLoopbackFixture: true, passiveDwellMs: 200 }
  );
  const settled = (await scan()).leadArm;
  assert.deepEqual(settled.policy?.claims.map(c => c.kind), ["honors-gpc"]);
  delay = 2200;
  const late = (await scan()).leadArm;
  assert.equal(late.policy, null);
  assert.equal(late.probes.policy.reason, "policy-coverage-unverified");
  hub = true;
  const directory = (await scan()).leadArm;
  assert.equal(directory.policy, null);
  assert.equal(directory.probes.policy.reason, "policy-destination-unverified");
});

test("only an attributable policy destination can provide excerpts and disclosure comparisons", async (t) => {
  let destination = "/legal/notice";
  const fixture = await startFixtureServer((req, res) => {
    const port = req.socket.localPort;
    if (req.url === "/privacy" && destination !== "/privacy") {
      res.writeHead(302, { Location: destination }).end();
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html" });
    if (req.url === "/") {
      res.end(`<!doctype html><h1>Local shop</h1><input type="text">
        <a href="/privacy">Privacy Policy</a><img src="http://collect.shop.localhost:${port}/pixel">`);
    } else if (req.url === "/products" || req.url === "/privacy?fallback=products") {
      res.end(`<title>Flower catalog</title><p>${"We sell roses and tulips. ".repeat(20)}</p><a href="/privacy">Privacy Policy</a>`);
    } else if (req.url === "/privacy") {
      res.end(`<title>Privacy Policy</title><h1>Page not found</h1><p>${"Visit our local stores. ".repeat(20)}</p>`);
    } else if (req.url === "/legal/notice") {
      const vendor = req.headers.host?.startsWith("shop.localhost:") ? "We use Google Analytics." : "";
      res.end(`<h1>Privacy Notice</h1><p>We honor Global Privacy Control. ${vendor}
        ${"We retain order details to process purchases and returns. ".repeat(10)}</p>`);
    } else res.end();
  });
  t.after(async () => {
    await closeSharedBrowserV3();
    await fixture.close();
  });
  const base = `http://shop.localhost:${fixture.port}`;
  const scan = () => scanSiteV3(
    { url: base + "/", scrollCheck: false, activeInputProbe: true, policyCheck: true },
    {
      allowLoopbackFixture: true, passiveDwellMs: 250, inputDwellMs: 100,
      resolveCnameChain: async (host) => ({
        chain: host === "collect.shop.localhost" ? ["www.google-analytics.com"] : [], terminated: true
      })
    }
  );
  const baseline = await scan();
  assert.equal(baseline.leadArm.policy?.url, base + destination);
  assert.deepEqual(baseline.leadArm.policy?.mentionedEntities, ["Google Analytics"]);
  assert.match(formatReportMarkdownV3(baseline), /We honor Global Privacy Control/);
  for (destination of ["/products", "/privacy?fallback=products", "/privacy", `http://other.localhost:${fixture.port}/legal/notice`]) {
    const report = await scan();
    assert.equal(report.leadArm.policy, null, destination);
    assert.deepEqual(report.leadArm.probes.policy, { status: "unavailable", reason: "policy-destination-unverified" });
    assert.doesNotMatch(formatReportMarkdownV3(report), /We honor Global Privacy Control/);
    const diff = diffScanReportsV3(baseline, report);
    assert.equal(diff.comparability.families.policy.status, "insufficient-evidence");
    assert.deepEqual(evaluateFailOnRulesV3(report, diff, ["regressions"]).map(v => v.kind), ["insufficient-evidence"]);
  }
});

test("v3 failure fixture: a stalled policy newPage preserves the loaded document but withholds comparisons", async (t) => {
  const deadline = armDeadlines(t);
  let expire: (() => void) | undefined;
  const fixture = await startFixtureServer((req, res) => {
    if (req.url === "/" && req.headers["sec-gpc"] !== "1") expire = () => deadline.expire(req);
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end('<!doctype html><h1>Policy page fixture</h1><a href="/privacy">Privacy Policy</a>');
  });
  t.after(() => fixture.close());
  const browser = await chromium.launch();
  const stalled = Promise.withResolvers<never>();
  let closed = false;
  let rescued = false;
  let guard: ReturnType<typeof setTimeout> | undefined;
  t.after(async () => {
    clearTimeout(guard);
    await browser.close();
  });
  // Keep the first page real in both visits. Only the lead opens a policy tab.
  browser.on("context", context => context.once("page", () => {
    context.newPage = () => {
      assert.ok(expire);
      context.once("close", () => { closed = true; });
      queueMicrotask(expire);
      // Release a broken implementation so it fails here instead of hanging the suite.
      guard = setTimeout(() => {
        rescued = true;
        stalled.reject(new Error("still waiting for the policy tab"));
      }, 10_000);
      return stalled.promise;
    };
  }));
  const report = await scanSiteV3(
    {
      url: `http://127.0.0.1:${fixture.port}/`,
      scrollCheck: false, activeInputProbe: false, policyCheck: true, comparisons: ["gpc"]
    },
    { browser, allowLoopbackFixture: true, passiveDwellMs: 100, armDeadlineMs: 30_000, resolveCnameChain: NO_CNAME }
  );
  clearTimeout(guard);
  assert.equal(rescued, false);
  assert.ok(closed && deadline.fired(fixture.port));
  stalled.reject(new Error("late policy page rejection"));
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(validateScanReportV3(report), []);
  const arm = report.leadArm;
  assert.equal(arm.httpStatus, 200);
  assert.equal(arm.phases.find(p => p.name === "passive-load")?.status, "completed");
  assert.equal(arm.loadOutcome, "timeout");
  assert.equal(arm.policy, null);
  assert.deepEqual(arm.probes.policy, { status: "partial", reason: "arm-deadline-exceeded" });
  assert.equal(arm.phases.find(p => p.name === "policy-check")?.status, "partial");
  assert.equal(report.comparisonArms[0].loadOutcome, "ok");
  assert.deepEqual(report.comparisons, []);
});

test("v3 failure fixture: late deadline preserves prior request-cap-reached, no-eligible-input-fields, and canvas-bound causes", async (t) => {
  const deadline = new AbortController();
  const openPolicyResponses: http.ServerResponse[] = [];
  const fixture = await startFixtureServer((req, res) => {
    if (req.url === "/privacy") {
      openPolicyResponses.push(res);
      deadline.abort();
      return;
    }
    if (req.url?.startsWith("/asset-")) {
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("ok");
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html lang="en">
      <head><title>Prior Cause Before Late Deadline</title></head>
      <body>
        <h1>Prior Cause Before Late Deadline</h1>
        <a href="/privacy">Privacy Policy</a>
        <script>
          for (let i = 0; i < 6; i++) {
            fetch("/asset-" + i);
          }
          for (let i = 0; i < 270; i++) {
            const c = document.createElement("canvas");
            c.width = 40;
            c.height = 20;
            const ctx = c.getContext("2d");
            if (ctx) ctx.fillText("c" + i, 2, 12);
          }
        </script>
      </body>
    </html>`);
  });

  const browser = await chromium.launch({ headless: true });
  t.after(async () => {
    for (const r of openPolicyResponses) {
      try {
        r.destroy();
      } catch {}
    }
    await browser.close();
    await fixture.close();
  });

  const result = await runScanArmV3({
    browser,
    armId: "baseline",
    label: "Baseline visit",
    targetUrl: `http://127.0.0.1:${fixture.port}/`,
    conditions: {
      device: "desktop",
      gpcEnabled: false,
      shieldsMode: "off",
      consentMode: "observe",
      scrollCheck: false,
      activeInputProbe: true,
      policyCheck: true
    },
    locale: "en-US",
    timezone: "America/New_York",
    adblockEngine: null,
    allowLoopbackFixture: true,
    navigationTimeoutMs: 5_000,
    passiveDwellMs: 350,
    armDeadlineMs: 30_000,
    armDeadlineSignal: deadline.signal,
    maxRequests: 2,
    resolveCnameChain: NO_CNAME
  });

  assert.ok(deadline.signal.aborted);
  const arm = result.arm;
  assert.equal(arm.loadOutcome, "timeout");
  assert.equal(
    arm.probes.policy.reason,
    "arm-deadline-exceeded",
    `expected policy probe to record arm-deadline-exceeded, got ${JSON.stringify(arm.probes.policy)}`
  );
  assert.equal(arm.probes.network.status, "partial");
  assert.equal(
    arm.probes.network.reason,
    "request-cap-reached",
    `expected request-cap-reached to survive late deadline, got ${JSON.stringify(arm.probes.network)}`
  );
  assert.ok(
    typeof arm.probes.network.omittedCount === "number" && arm.probes.network.omittedCount >= 4,
    `expected omittedCount >= 4 to survive late deadline, got ${JSON.stringify(arm.probes.network)}`
  );
  assert.equal(arm.probes.keystrokes.status, "skipped");
  assert.equal(
    arm.probes.keystrokes.reason,
    "no-eligible-input-fields",
    `expected no-eligible-input-fields to survive late deadline, got ${JSON.stringify(arm.probes.keystrokes)}`
  );
  assert.equal(arm.probes.fingerprinting.status, "partial");
  assert.equal(
    arm.probes.fingerprinting.reason,
    "observer-summary-withheld",
    `expected canvas bound to keep observer-summary-withheld across late deadline, got ${JSON.stringify(arm.probes.fingerprinting)}`
  );
  // Complete probes (e.g. cookies) are still marked partial with arm-deadline-exceeded by the end sweep.
  assert.equal(arm.probes.cookies.status, "partial");
  assert.equal(arm.probes.cookies.reason, "arm-deadline-exceeded");
});

test("resolveFingerprintingProbeCoverageV3 attributes deadline only to time-dependent omissions across single and combined cases", () => {
  const base = {
    observerReadReturned: true,
    unreadWorkerRealms: 0,
    unobservedServiceWorkers: 0,
    unreadableFrames: 0,
    canvasWithheldFrames: 0,
    workerChannelUnavailable: false,
    droppedFingerprintEvents: 0
  };

  // Clean read
  assert.deepEqual(resolveFingerprintingProbeCoverageV3({ ...base, deadlineExceeded: false }), { status: "complete" });
  assert.deepEqual(resolveFingerprintingProbeCoverageV3({ ...base, deadlineExceeded: true }), { status: "complete" });

  // Observer read failed to return
  assert.deepEqual(
    resolveFingerprintingProbeCoverageV3({ ...base, observerReadReturned: false, deadlineExceeded: false }),
    { status: "partial", reason: "observer-read-timeout" }
  );
  assert.deepEqual(
    resolveFingerprintingProbeCoverageV3({ ...base, observerReadReturned: false, deadlineExceeded: true }),
    { status: "partial", reason: "arm-deadline-exceeded" }
  );

  // Unread worker realm alone (time-dependent)
  assert.deepEqual(
    resolveFingerprintingProbeCoverageV3({ ...base, unreadWorkerRealms: 1, deadlineExceeded: false }),
    { status: "partial", reason: "worker-fingerprinting-unobserved", omittedCount: 1 }
  );
  assert.deepEqual(
    resolveFingerprintingProbeCoverageV3({ ...base, unreadWorkerRealms: 1, deadlineExceeded: true }),
    { status: "partial", reason: "arm-deadline-exceeded", omittedCount: 1 }
  );

  // Service worker alone (time-independent -> keeps own reason even when deadline fired)
  assert.deepEqual(
    resolveFingerprintingProbeCoverageV3({ ...base, unobservedServiceWorkers: 1, deadlineExceeded: false }),
    { status: "partial", reason: "worker-fingerprinting-unobserved", omittedCount: 1 }
  );
  assert.deepEqual(
    resolveFingerprintingProbeCoverageV3({ ...base, unobservedServiceWorkers: 1, deadlineExceeded: true }),
    { status: "partial", reason: "worker-fingerprinting-unobserved", omittedCount: 1 }
  );

  // Unreadable frame alone (time-dependent)
  assert.deepEqual(
    resolveFingerprintingProbeCoverageV3({ ...base, unreadableFrames: 1, deadlineExceeded: false }),
    { status: "partial", reason: "unreadable-frame", omittedCount: 1 }
  );
  assert.deepEqual(
    resolveFingerprintingProbeCoverageV3({ ...base, unreadableFrames: 1, deadlineExceeded: true }),
    { status: "partial", reason: "arm-deadline-exceeded", omittedCount: 1 }
  );

  // Canvas bound alone (time-independent -> keeps own reason even when deadline fired)
  assert.deepEqual(
    resolveFingerprintingProbeCoverageV3({ ...base, canvasWithheldFrames: 1, deadlineExceeded: false }),
    { status: "partial", reason: "observer-summary-withheld", omittedCount: 1 }
  );
  assert.deepEqual(
    resolveFingerprintingProbeCoverageV3({ ...base, canvasWithheldFrames: 1, deadlineExceeded: true }),
    { status: "partial", reason: "observer-summary-withheld", omittedCount: 1 }
  );

  // Combined: service worker + unreadable frame -> names deadline when fired, worker when not fired
  assert.deepEqual(
    resolveFingerprintingProbeCoverageV3({
      ...base,
      unobservedServiceWorkers: 1,
      unreadableFrames: 1,
      deadlineExceeded: false
    }),
    { status: "partial", reason: "worker-fingerprinting-unobserved", omittedCount: 2 }
  );
  assert.deepEqual(
    resolveFingerprintingProbeCoverageV3({
      ...base,
      unobservedServiceWorkers: 1,
      unreadableFrames: 1,
      deadlineExceeded: true
    }),
    { status: "partial", reason: "arm-deadline-exceeded", omittedCount: 2 }
  );

  // Combined: service worker + unread worker realm -> names deadline when fired
  assert.deepEqual(
    resolveFingerprintingProbeCoverageV3({
      ...base,
      unobservedServiceWorkers: 1,
      unreadWorkerRealms: 2,
      deadlineExceeded: false
    }),
    { status: "partial", reason: "worker-fingerprinting-unobserved", omittedCount: 3 }
  );
  assert.deepEqual(
    resolveFingerprintingProbeCoverageV3({
      ...base,
      unobservedServiceWorkers: 1,
      unreadWorkerRealms: 2,
      deadlineExceeded: true
    }),
    { status: "partial", reason: "arm-deadline-exceeded", omittedCount: 3 }
  );

  // Combined: canvas bound + unreadable frame -> names deadline when fired, canvas bound when not fired
  assert.deepEqual(
    resolveFingerprintingProbeCoverageV3({
      ...base,
      canvasWithheldFrames: 1,
      unreadableFrames: 1,
      deadlineExceeded: false
    }),
    { status: "partial", reason: "observer-summary-withheld", omittedCount: 2 }
  );
  assert.deepEqual(
    resolveFingerprintingProbeCoverageV3({
      ...base,
      canvasWithheldFrames: 1,
      unreadableFrames: 1,
      deadlineExceeded: true
    }),
    { status: "partial", reason: "arm-deadline-exceeded", omittedCount: 2 }
  );

  // Combined: unread worker realm + canvas bound -> names deadline when fired, worker-fingerprinting-unobserved when not fired
  assert.deepEqual(
    resolveFingerprintingProbeCoverageV3({
      ...base,
      unreadWorkerRealms: 2,
      canvasWithheldFrames: 1,
      deadlineExceeded: false
    }),
    { status: "partial", reason: "worker-fingerprinting-unobserved", omittedCount: 3 }
  );
  assert.deepEqual(
    resolveFingerprintingProbeCoverageV3({
      ...base,
      unreadWorkerRealms: 2,
      canvasWithheldFrames: 1,
      deadlineExceeded: true
    }),
    { status: "partial", reason: "arm-deadline-exceeded", omittedCount: 3 }
  );

  // Combined: service worker + canvas bound (both time-independent -> never names deadline)
  assert.deepEqual(
    resolveFingerprintingProbeCoverageV3({
      ...base,
      unobservedServiceWorkers: 1,
      canvasWithheldFrames: 1,
      deadlineExceeded: false
    }),
    { status: "partial", reason: "worker-fingerprinting-unobserved", omittedCount: 2 }
  );
  assert.deepEqual(
    resolveFingerprintingProbeCoverageV3({
      ...base,
      unobservedServiceWorkers: 1,
      canvasWithheldFrames: 1,
      deadlineExceeded: true
    }),
    { status: "partial", reason: "worker-fingerprinting-unobserved", omittedCount: 2 }
  );

  // Worker channel unavailable and event cap reached (time-independent)
  assert.deepEqual(
    resolveFingerprintingProbeCoverageV3({ ...base, workerChannelUnavailable: true, deadlineExceeded: false }),
    { status: "partial", reason: "worker-channel-unavailable" }
  );
  assert.deepEqual(
    resolveFingerprintingProbeCoverageV3({ ...base, workerChannelUnavailable: true, deadlineExceeded: true }),
    { status: "partial", reason: "worker-channel-unavailable" }
  );
  assert.deepEqual(
    resolveFingerprintingProbeCoverageV3({ ...base, droppedFingerprintEvents: 4, deadlineExceeded: false }),
    { status: "partial", reason: "event-cap-reached", omittedCount: 4 }
  );
  assert.deepEqual(
    resolveFingerprintingProbeCoverageV3({ ...base, droppedFingerprintEvents: 4, deadlineExceeded: true }),
    { status: "partial", reason: "event-cap-reached", omittedCount: 4 }
  );
});

test("v3 failure fixture: a frame the fingerprinting observer cannot read marks the check partial with unreadable-frame", async (t) => {
  // The frame locks a page-defined Error.prepareStackTrace the observer cannot
  // neutralize, then registers a listener outside any current script, so the
  // observer has no trustworthy stack and withholds that frame's snapshot.
  const fixture = await startFixtureServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    if (req.url === "/locked-frame") {
      res.end(`<!doctype html><html><body><p>Locked frame</p><script>
        Object.defineProperty(Error, "prepareStackTrace", { value: () => "x", writable: false, configurable: false });
        setTimeout(function () { document.addEventListener("mousemove", function () {}); }, 0);
      </script></body></html>`);
      return;
    }
    res.end(`<!doctype html><html lang="en"><head><title>Frame Fixture</title></head>
      <body><h1>Page with one unreadable frame</h1><iframe src="/locked-frame" title="locked"></iframe></body></html>`);
  });
  t.after(async () => {
    await closeSharedBrowserV3();
    await fixture.close();
  });

  const report = await scanSiteV3(
    {
      url: `http://fixture.localhost:${fixture.port}/`,
      scrollCheck: false,
      activeInputProbe: false,
      policyCheck: false
    },
    // A longer dwell gives the frame time to load and run its timer on a busy CI runner.
    { allowLoopbackFixture: true, passiveDwellMs: 1_500, resolveCnameChain: NO_CNAME }
  );

  assert.deepEqual(validateScanReportV3(report), []);
  assert.equal(report.leadArm.loadOutcome, "ok");
  assert.deepEqual(report.leadArm.probes.fingerprinting, {
    status: "partial",
    reason: "unreadable-frame",
    omittedCount: 1
  });
});

test("v3 failure fixture: deadline firing after fingerprinting observer read does not rename an unreadable frame as deadline", async (t) => {
  const fixture = await startFixtureServer((req, res) => {
    if (req.url === "/fp.js") {
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
      res.end(`(function runFp() {
        const c = document.createElement("canvas");
        c.width = 200;
        c.height = 50;
        const ctx = c.getContext("2d");
        if (ctx) ctx.fillText("ABCDEFGHIJKLMN", 10, 25);
        c.toDataURL();
      })();`);
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    if (req.url === "/child-frame") {
      res.end(`<!doctype html><html><body><p>Child frame</p></body></html>`);
      return;
    }
    res.end(`<!doctype html><html lang="en"><head><title>Observer Deadline Timing Fixture</title></head>
      <body>
        <h1>Observer Deadline Timing Fixture</h1>
        <iframe src="/child-frame" title="child"></iframe>
        <script src="http://tracker.localhost:${fixture.port}/fp.js"></script>
      </body></html>`);
  });

  const browser = await chromium.launch({ headless: true });
  t.after(async () => {
    await browser.close();
    await fixture.close();
  });

  const deadlineController = new AbortController();
  let mainObserverReads = 0;

  const wrappedBrowser = {
    version: () => browser.version(),
    newContext: async (...args: Parameters<Browser["newContext"]>) => {
      const ctx = await browser.newContext(...args);
      const origNewPage = ctx.newPage.bind(ctx);
      ctx.newPage = async () => {
        const page = await origNewPage();
        const wrappedFrames = new WeakSet<object>();
        const wrapFrame = (frame: ReturnType<typeof page.mainFrame>) => {
          if (wrappedFrames.has(frame)) return frame;
          wrappedFrames.add(frame);
          const origEval = frame.evaluate.bind(frame);
          frame.evaluate = (async (pageFunction: unknown, arg?: unknown) => {
            const isFpRead = String(pageFunction).includes("__siteBehaviorLabFingerprintSnapshot");
            if (isFpRead) {
              if (frame !== page.mainFrame()) {
                throw new Error("Simulated unreadable frame");
              }
              mainObserverReads += 1;
              if (mainObserverReads === 2) {
                // Trigger arm deadline strictly AFTER the primary observer read returned,
                // during the follow-up per-realm attribution read.
                deadlineController.abort();
              }
            }
            return origEval(pageFunction as never, arg as never);
          }) as typeof frame.evaluate;
          return frame;
        };
        const origFrames = page.frames.bind(page);
        page.frames = () => origFrames().map(wrapFrame);
        const origMainFrame = page.mainFrame.bind(page);
        page.mainFrame = () => wrapFrame(origMainFrame());
        return page;
      };
      return ctx;
    }
  } as unknown as Browser;

  const { arm } = await runScanArmV3({
    browser: wrappedBrowser,
    armId: "baseline",
    label: "Baseline visit",
    targetUrl: `http://fixture.localhost:${fixture.port}/`,
    conditions: {
      device: "desktop",
      gpcEnabled: false,
      shieldsMode: "off",
      consentMode: "observe",
      scrollCheck: false,
      activeInputProbe: false,
      policyCheck: false
    },
    adblockEngine: null,
    allowLoopbackFixture: true,
    passiveDwellMs: 250,
    armDeadlineMs: 30_000,
    armDeadlineSignal: deadlineController.signal,
    resolveCnameChain: NO_CNAME
  });

  assert.equal(mainObserverReads >= 2, true, `expected realm follow-up observer read to run, saw ${mainObserverReads}`);
  assert.equal(deadlineController.signal.aborted, true, "deadline seam must have fired after primary observer read");
  assert.equal(
    arm.probes.fingerprinting.reason,
    "unreadable-frame",
    `unreadable frame seen before deadline fired must keep unreadable-frame reason, got ${JSON.stringify(arm.probes.fingerprinting)}`
  );
});

test("applyArmDeadlineSweepV3 turns complete probes into arm-deadline-exceeded while preserving unavailable, skipped, and partial-with-reason", () => {
  const input: import("./v3/schema").ScanArmV3["probes"] = {
    network: { status: "complete" },
    websockets: { status: "partial", reason: "websocket-cap-reached", omittedCount: 3 },
    serviceWorkers: { status: "unavailable", reason: "network-enable-failed" },
    cookies: { status: "complete" },
    storage: { status: "skipped", reason: "probe-disabled" },
    beacons: { status: "complete" },
    cname: { status: "partial", reason: "dns-lookup-failures", omittedCount: 2 },
    fingerprinting: { status: "partial", reason: "observer-summary-withheld", omittedCount: 1 },
    keystrokes: { status: "skipped", reason: "no-eligible-input-fields" },
    consent: { status: "complete" },
    policy: { status: "unavailable", reason: "no-policy-link-found" },
    adblockLists: { status: "complete" }
  };

  const out = applyArmDeadlineSweepV3(input);
  assert.deepEqual(out, {
    network: { status: "partial", reason: "arm-deadline-exceeded" },
    websockets: { status: "partial", reason: "websocket-cap-reached", omittedCount: 3 },
    serviceWorkers: { status: "unavailable", reason: "network-enable-failed" },
    cookies: { status: "partial", reason: "arm-deadline-exceeded" },
    storage: { status: "skipped", reason: "probe-disabled" },
    beacons: { status: "partial", reason: "arm-deadline-exceeded" },
    cname: { status: "partial", reason: "dns-lookup-failures", omittedCount: 2 },
    fingerprinting: { status: "partial", reason: "observer-summary-withheld", omittedCount: 1 },
    keystrokes: { status: "skipped", reason: "no-eligible-input-fields" },
    consent: { status: "partial", reason: "arm-deadline-exceeded" },
    policy: { status: "unavailable", reason: "no-policy-link-found" },
    adblockLists: { status: "partial", reason: "arm-deadline-exceeded" }
  });
});

test("runCnameProbeV3 bounds lookups by deadlineAtMs and returns omitted count when resolver never settles", async () => {
  const req: NetworkRequestV3 = {
    id: 1,
    phase: "passive-load",
    url: "https://metrics.shop.example/collect",
    domain: "metrics.shop.example",
    registrableDomain: "shop.example",
    method: "GET",
    resourceType: "fetch",
    status: 200,
    thirdParty: false,
    protocol: "h2",
    encodedBytes: 100,
    startedAtMs: 10,
    durationMs: 5,
    redirectChain: [],
    requestHeaders: {},
    responseHeaders: {},
    entity: null,
    shields: {
      matched: false,
      shouldBlockStandard: false,
      shouldBlockAggressive: false,
      blocked: false,
      rule: null,
      list: null,
      exception: null,
      redirect: null,
      rewrittenUrl: null,
      important: false
    },
    initiator: { type: "script", scriptDomain: "shop.example", callStack: [] }
  };

  const startedAt = Date.now();
  const sentinel = Symbol("hung");
  const probePromise = runCnameProbeV3([req], "shop.example", {
    registrableDomain: () => "shop.example",
    resolveCnameChain: () => new Promise(() => {}),
    deadlineAtMs: startedAt + 80
  });
  let guardTimer: ReturnType<typeof setTimeout> | undefined;
  const result = await Promise.race([
    probePromise,
    new Promise<typeof sentinel>((resolve) => {
      guardTimer = setTimeout(() => resolve(sentinel), 500);
      guardTimer.unref?.();
    })
  ]);
  if (guardTimer) clearTimeout(guardTimer);
  assert.notEqual(result, sentinel, "runCnameProbeV3 must return within deadlineAtMs even when resolver never settles");
  const outcome = result as Exclude<typeof result, typeof sentinel>;
  assert.ok(outcome.omittedCandidateCount > 0, `expected omittedCandidateCount > 0, got ${outcome.omittedCandidateCount}`);
  assert.equal(outcome.timedOut, true);
});

for (const mode of ["no-op", "one-pixel", "short", "nested"] as const) {
  test(`v3 scroll depth: ${mode} against a working GPC visit`, async (t) => {
    const receipts: string[] = [];
    const fits = mode === "short" || mode === "nested";
    const fixture = await startFixtureServer((req, res) => {
      const gpc = req.headers["sec-gpc"] === "1";
      if (req.url !== "/") {
        if (req.url === "/lower" || req.url === "/pixel") receipts.push((gpc ? "gpc" : "baseline") + req.url);
        res.writeHead(204).end();
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><body style="margin:0;height:${fits ? 120 : 4000}px">
        <h1 style="margin:0">Scroll depth fixture</h1>
        ${mode === "nested" ? '<div style="height:80px;overflow:auto" onscroll="fetch(\'/lower\')"><div style="height:4000px"></div></div>' : ""}
        <script>
          const mode = ${JSON.stringify(gpc ? "normal" : mode)};
          if (mode === "no-op") window.scrollTo = () => {};
          if (mode === "one-pixel") window.scrollTo = () => window.scroll(0, 1);
          // Only a real scroll can trigger these requests. The third target
          // reaches the lower section even after the document grows.
          addEventListener("scroll", function observe() {
            if (scrollY === 1) fetch("/pixel");
            if (scrollY > 1000) document.body.style.height = "4300px";
            if (scrollY >= 3000) {
              removeEventListener("scroll", observe);
              fetch("/lower");
            }
          });
        </script>`);
    });
    t.after(async () => {
      await closeSharedBrowserV3();
      await fixture.close();
    });
    const report = await scanSiteV3(
      {
        url: `http://127.0.0.1:${fixture.port}/`,
        scrollCheck: true, activeInputProbe: false, policyCheck: false, comparisons: ["gpc"]
      },
      { allowLoopbackFixture: true, passiveDwellMs: 150, scrollDwellMs: 250, resolveCnameChain: NO_CNAME }
    );
    assert.deepEqual(validateScanReportV3(report), []);
    const [control] = report.comparisonArms;
    for (const arm of [report.leadArm, control]) {
      assert.equal(arm.loadOutcome, "ok");
      assert.equal(arm.probes.network.status, "complete");
      assert.equal(arm.gpcPageReadback, arm.conditions.gpcEnabled);
    }
    const scroll = report.leadArm.phases.find(p => p.name === "scroll-interaction")!;
    assert.equal(control.phases.find(p => p.name === "scroll-interaction")?.status, "completed");
    assert.equal(scroll.scrollTimeoutAt, undefined);
    if (fits) {
      assert.deepEqual(receipts, []);
      assert.equal(scroll.status, "completed");
      assert.equal(report.comparisons.length, 1);
    } else {
      assert.deepEqual(receipts.sort(), mode === "one-pixel" ? ["baseline/pixel", "gpc/lower"] : ["gpc/lower"]);
      assert.equal(scroll.status, "partial");
      assert.equal(scroll.reason, "scroll-depth-unverified");
      assert.deepEqual(report.comparisons, []);
    }
  });
}

test("post-visit evidence validation failures identify the visit without returning internal details", async t => {
  let visited = false;
  const fixture = await startFixtureServer((_req, res) => {
    visited = true;
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end("<!doctype html><p>Local fixture</p>");
  });
  t.after(async () => { await closeSharedBrowserV3(); await fixture.close(); });
  t.mock.method(evidence, "validateReportEvidenceV3", () => ["sensitive-detail"]);
  await assert.rejects(scanSiteV3({
    url: `http://127.0.0.1:${fixture.port}/safety`, scrollCheck: false, activeInputProbe: false, policyCheck: false
  }, { allowLoopbackFixture: true, passiveDwellMs: 250, resolveCnameChain: NO_CNAME }), (err: Error) =>
    err instanceof PublicScanError && err.status === 500 && /visit ran.*No link.*new visit/i.test(err.message) &&
    !err.message.includes("sensitive-detail"));
  assert.ok(visited);
});

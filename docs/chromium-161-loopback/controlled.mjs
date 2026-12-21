// Reproduce only with controlled loopback fixtures and no credentials.
// This produces local counts for review, never a staging receipt.
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import http from "node:http";
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
const require = createRequire(process.cwd() + "/.unit-test-dist/lib/panel.cjs");
const { scanSiteV3, closeSharedBrowserV3 } = require("./v3/scanner");
const { validateScanReportV3 } = require("./v3/schema");
const source = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
assert.equal(execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" }).trim(), "");
process.env.SITE_BEHAVIOR_LAB_BUILD_COMMIT = source;
const [order, dest] = process.argv.slice(2);
const baseline = "0ce2096a6f2ff3ea41c8697b0f21faf50d785d38";
assert.ok(dest && !fs.existsSync(dest) && ["forward", "reverse"].includes(order));
assert.equal(source === baseline, order === "forward");
assert.equal(process.version, order === "forward" ? "v26.15.0" : "v26.15.1");
assert.equal(process.version, "v" + fs.readFileSync(".node-version", "utf8").trim());
const { conditions, metricTolerances } = JSON.parse(
  fs.readFileSync("scripts/fixtures/toolchain-canary-panel.json")
);
const cases = ["empty", "first-party", "cross-frame", "storage-canvas", "worker-scroll"];
let port;
const hits = new Map();
const server = http.createServer((req, res) => {
  const route = req.url.split("?")[0];
  const key = route.replace(/^\//, "");
  const other = "http://localhost:" + port;
  hits.set(route, (hits.get(route) || 0) + 1);
  if (req.headers["sec-fetch-dest"] === "document" && req.headers["sec-gpc"] !== "1") hits.set("noGPC", 1);
  const send = (type, body, headers = {}) => {
    res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store", ...headers });
    res.end(body);
  };
  if (route === "/w.js")
    return send("application/javascript", "fetch('/in-worker').then(()=>postMessage('done'))");
  if (route === "/tracker.js")
    return send("application/javascript", "navigator.sendBeacon('/beacon','controlled')");
  if (route === "/frame")
    return send("text/html", '<!doctype html><body>Synthetic frame<script>fetch("/pixel")</script></body>');
  if (route === "/privacy-policy")
    return send(
      "text/html",
      "<!doctype html><title>Privacy Policy</title><p>This controlled test may use cookies and local storage and may request resources on a separate site during a visit. The data is used to evaluate an instrument. No values leave the local fixture. No advertising profiles are created. There are no accounts, persistent identifiers or remote third parties. We honor Global Privacy Control signals sent by your browser. You may discard this local measurement at any point. A sample analytics endpoint answers on this same test server. The page may also measure scroll depth, request a local pixel, or test a cross-origin frame. No email address is submitted. No data from this test is sent to a commercial provider. Only aggregate counts are retained for comparison.</p>"
    );
  if (!cases.includes(key)) return send("text/plain", "ok");
  const stage = {
    empty: "",
    "first-party":
      "<script>document.cookie='client=local; Path=/'; fetch('/first');fetch('/g/collect?v=2&tid=G-FIXTURE1&en=page_view&gcs=G111');</script><input type='email' style='width:220px;height:32px'><a href='/privacy-policy'>Privacy Policy</a>",
    "cross-frame":
      '<iframe src="' +
      other +
      '/frame"></iframe><script src="' +
      other +
      '/tracker.js"></script><script>fetch("' +
      other +
      '/x",{mode:"no-cors"})</script>',
    "storage-canvas":
      "<script>localStorage.setItem('persistent','test');sessionStorage.setItem('visit','test');const c=document.createElement('canvas');const ctx=c.getContext('2d');ctx.fillText('Controlled fixture',1,20);c.toDataURL();ctx.getImageData(0,0,1,1);</script>",
    "worker-scroll":
      "<script>const w=new Worker('/w.js');w.onmessage=()=>fetch('/on-worker');addEventListener('scroll',()=>fetch('/scroll'),{once:true})</script>"
  };
  send(
    "text/html",
    '<!doctype html><title>Offline measurement control</title><link rel="icon" href="data:,"><body style="height:4200px"><h1>' +
      key +
      "</h1>" +
      stage[key] +
      "</body>",
    key === "first-party" ? { "Set-Cookie": "server=local; HttpOnly; Path=/; SameSite=Lax" } : {}
  );
});
await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
port = server.address().port;
const runs = [];
try {
  for (const caseId of order === "forward" ? cases : [...cases].reverse())
    for (let repetition = 1; repetition <= 3; repetition++) {
      hits.clear();
      const url = "http://127.0.0.1:" + port + "/" + caseId;
      const report = await scanSiteV3(
        {
          url,
          ...conditions,
          shieldsMode: "off",
          scrollCheck: true,
          activeInputProbe: true,
          policyCheck: true,
          comparisons: [],
          visibility: "unlisted"
        },
        {
          allowLoopbackFixture: true,
          passiveDwellMs: 900,
          scrollDwellMs: 500,
          inputDwellMs: 400,
          resolveCnameChain: async () => ({ chain: [], terminated: true })
        }
      );
      const a = report.leadArm,
        s = a.summary;
      assert.deepEqual(validateScanReportV3(report), []);
      const { buildCommit, engineVersions } = report.provenance;
      assert.equal(buildCommit, source);
      assert.equal(engineVersions.chromium, order === "forward" ? "159.0.8154.6" : "161.0.8219.4");
      assert.equal(engineVersions.playwright, order === "forward" ? "1.65.1" : "1.66.1");
      assert.ok(/^[a-f0-9]{64}$/.test(engineVersions.filterListsDigest));
      assert.equal(report.provenance.egressRegion, "local");
      assert.ok(hits.has("/" + caseId) && !hits.has("noGPC"));
      assert.equal(a.conditions.gpcEnabled, true);
      assert.equal(a.armId, "baseline");
      assert.equal(a.loadOutcome, "ok");
      assert.equal(a.httpStatus, 200);
      assert.equal(report.finalUrl, url);
      assert.ok(!a.phases.some((p) => p.status === "failed"));
      assert.equal(a.probes.adblockLists.status, "complete");
      assert.equal(s.totalRequests, a.network.filter((r) => !r.fromServiceWorker).length);
      assert.equal(s.cookiesTotal, a.cookies.length);
      assert.equal(s.storageKeysTotal, a.storage.length);
      assert.equal(
        s.shieldsBlockedStandard,
        a.network.filter((r) => !r.fromServiceWorker && r.shields.shouldBlockStandard).length
      );
      assert.ok(a.network.every((r) => r.shields?.blocked === false));
      const counts = {
        totalRequests: s.totalRequests,
        thirdPartyRequests: s.thirdPartyRequests,
        knownTrackerRequests: s.trackingRequests,
        thirdPartyDomains: s.thirdPartyDomains,
        cookies: s.cookiesTotal,
        thirdPartyCookies: s.thirdPartyCookies,
        storageEntries: s.storageKeysTotal,
        fingerprintEvents: a.fingerprinting.reduce((n, f) => n + f.count, 0),
        shieldsBlockedRequests: s.shieldsBlockedStandard
      };
      const captureLoss = Object.entries(a.probes)
        .filter(([, v]) => v.status !== "complete")
        .map(([k, v]) => ({ family: k === "network" ? "requests" : k, kind: v.status, detail: v.reason }));
      const observation = {
        caseId,
        repetition,
        counts,
        qualityFacts: { captureLoss },
        provenance: report.provenance,
        conditions: a.conditions,
        wireSha256: createHash("sha256").update(JSON.stringify(report)).digest("hex"),
        paths: [...hits.keys()].sort()
      };
      runs.push(observation);
      console.log(caseId, repetition, counts.totalRequests, "requests");
      if (caseId === "cross-frame")
        assert.ok(s.thirdPartyRequests >= 3 && hits.has("/frame") && hits.has("/pixel"));
      if (caseId === "first-party") {
        assert.equal(s.cookiesTotal, 2);
        assert.equal(a.probes.policy.status, "complete");
        assert.equal(a.probes.keystrokes.status, "complete");
      }
      if (caseId === "storage-canvas") assert.ok(s.storageKeysTotal >= 2 && counts.fingerprintEvents > 0);
      if (caseId === "worker-scroll")
        assert.ok(hits.has("/on-worker") && hits.has("/in-worker") && hits.has("/scroll"));
    }
  assert.equal(new Set(runs.map((r) => r.wireSha256)).size, runs.length);
  assert.equal(execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(), source);
  assert.equal(execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" }).trim(), "");
  fs.writeFileSync(
    dest,
    JSON.stringify(
      {
        kind: "controlled-loopback-only",
        expectedBuild: source,
        order,
        runtime: process.version,
        platform: process.platform,
        arch: process.arch,
        cases,
        metricTolerances,
        runs
      },
      null,
      2
    ) + "\n",
    { flag: "wx" }
  );
} finally {
  await closeSharedBrowserV3();
  server.closeAllConnections();
  server.close();
}

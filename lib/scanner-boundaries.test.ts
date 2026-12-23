import assert from "node:assert/strict";
import { createServer, type RequestListener } from "node:http";
import { connect } from "node:net";
import { test, type TestContext } from "node:test";
import { closeSharedBrowserForTests, scanSiteWithMeasurement, type ScanSiteOptions } from "./scanner";
import { FINGERPRINT_OBSERVER_CAPTURE_LOSS_WARNING } from "./scan-runtime";
import { CONSENT_RESPONSE_FAILED_WARNING } from "./consent-subject-loss-warning";
import { CONSENT_RELOAD_FAILED_WARNING } from "./active-probe-subject-warnings";
import { deriveStorageMutations } from "./measurement-kernel";

async function visit(t: TestContext, handler: RequestListener, options: ScanSiteOptions = {},
  choice: "reject-all" | "observe" = "reject-all", verify = true) {
  const server = createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const was = process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
  t.after(async () => {
    if (was === undefined) delete process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
    else process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = was;
    await closeSharedBrowserForTests();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = verify ? "1" : "0";
  return scanSiteWithMeasurement({
    url: "http://boundary.example.org/", device: "desktop", gpcEnabled: false, consentMode: choice
  }, {
    publicUrlAlreadyVerified: true, verifyPublicUrl: async () => undefined,
    resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
    connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
    resolveCnameChain: async () => [], ...options
  });
}

const banner = (action: string) =>
  `<div id="consent-banner"><button onclick="${action}">Reject all</button></div>`;
const canvas = `<canvas></canvas><script>
  const canvas = document.querySelector("canvas");
  canvas.getContext("2d").fillText("abcdefghijklmn", 0, 16);
  for(let i=0;i<3;i++) canvas.toDataURL();
</script>`;
const intro = '<!doctype html><title>Local document</title><p>Read the latest updates on this fixture site.</p>';

test("a lost document preserves independent passive and consent fingerprint counts", { timeout: 30_000 }, async t => {
  let hits = 0;
  const { result, measurement: run } = await visit(t, (_, response) => {
    response.writeHead(200, { "content-type": "text/html" });
    response.end(intro + canvas + (++hits === 1 ? banner("location.reload()") : ""));
  }, {}, "reject-all", false);
  assert.equal(hits, 2);
  assert.equal(result.fingerprintEvents.find(e => e.api === "canvas.toDataURL")?.count, 6);
  assert.ok(result.warnings.includes(FINGERPRINT_OBSERVER_CAPTURE_LOSS_WARNING));
  assert.equal(run.measurement.detectors["fingerprint-heuristics"].status, "partial");
  assert.deepEqual(run.evidence.fingerprintEvents.filter(e => e.api === "canvas.toDataURL")
    .map(e => [e.phaseId, e.count]), [[0, 3], [1, 3]]);
  assert.deepEqual(run.evidence.fingerprintDetections.filter(e => e.kind === "canvas-fingerprinting")
    .map(e => e.phaseId), [0, 1]);
});

for (const when of ["choice","reload"]) {
  test("an HTTP error during " + when + " cannot supply evidence or receive typing", { timeout: 30_000 }, async t => {
    let hits = 0, typed = 0;
    const { result, measurement: run } = await visit(t, (req, res) => {
      if (req.url === "/typed") { typed++; res.end(); return; }
      if (req.url !== "/") { res.end(); return; }
      res.setHeader("content-type", "text/html");
      if (++hits === 1) {
        res.end(intro + canvas + '<script>history.replaceState(null, "", "#top")</script>' +
          banner(when === "choice" ? "location.reload()" : "this.hidden = true"));
      } else {
        res.statusCode = 503;
        res.end('<title>Unavailable</title><input type="email" oninput="fetch(\'/typed\')">' +
          '<script>localStorage.setItem("error-state","x")</script>');
      }
    });
    assert.equal(hits, 2);
    assert.equal(typed, 0);
    assert.ok(result.warnings.includes(when === "choice" ? CONSENT_RESPONSE_FAILED_WARNING : CONSENT_RELOAD_FAILED_WARNING));
    assert.equal(run.measurement.detectors["keystroke-exfiltration"].reason, "load-failed");
    assert.ok(!run.evidence.storageMutations.some(row => row.entry.key === "error-state"));
    assert.ok(run.measurement.qualityFacts.captureLoss.some(loss => loss.family === "consent-verification"));
    assert.equal(result.fingerprintEvents.find(e => e.api === "canvas.toDataURL")?.count, 3);
  });
}

test("a passive subject change cannot export the next page's state or start a consent search", { timeout: 30_000 }, async t => {
  let clicked = 0;
  const { result, measurement: run } = await visit(t, (req,res) => {
    if (req.url === "/clicked") { clicked++; res.end(); return; }
    res.setHeader("content-type","text/html");
    res.end(intro + (req.headers.host === "next.example.net"
      ? canvas + banner("fetch('/clicked')") + '<script>localStorage.setItem("other-state","x")</script>' : ""));
  }, { beforePassiveShieldsBoundaryForTests: async p => { await p.goto("http://next.example.net/"); } });
  assert.equal(clicked, 0);
  assert.equal(run.measurement.detectors["consent-banner"].reason, "load-failed");
  assert.ok(!run.measurement.phases.some(p => p.kind === "consent-interaction"));
  assert.deepEqual(result.storage, []);
  assert.deepEqual(result.fingerprintEvents, []);
});

test("pending lazy frames leave an incomplete visit with its readable evidence", { timeout: 28_000 }, async t => {
  const { result, measurement: run } = await visit(t, (_, res) => {
    res.setHeader("content-type", "text/html");
    res.end(intro + canvas + '<iframe loading="lazy" style="display:none" src="/wait"></iframe>'.repeat(3));
  });
  assert.ok(result.warnings.includes(FINGERPRINT_OBSERVER_CAPTURE_LOSS_WARNING));
  assert.equal(result.fingerprintEvents.find(e => e.api === "canvas.toDataURL")?.count, 3);
  assert.equal(run.measurement.detectors["fingerprint-heuristics"].status, "partial");
  assert.equal(run.measurement.detectors["consent-banner"].status, "partial");
});

test("both sides of a storage transition must be complete, then comparisons can resume", () => {
  const entry = { area: "localStorage" as const, key: "a", valueBytes: 1 };
  const snapshots = [[entry], [{ ...entry, key: "b" }], [entry], []].map((records, phaseId) => ({ records, phaseId }));
  assert.deepEqual(deriveStorageMutations(snapshots, new Set([1])), [
    { phaseId: 0, op: "added", entry }, { phaseId: 3, op: "removed", entry }
  ]);
});

for (const mode of ["observe", "reject-all"] as const) {
  test(`a limited consent search cannot establish absence in ${mode} mode`, { timeout: 30_000 }, async t => {
    const { result, measurement: run } = await visit(t, (_, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(intro + '<a hidden>Skip</a>'.repeat(1500) +
        '<div class="cookie-banner"><button>Reject all</button></div>');
    }, {}, mode, mode === "observe");
    assert.equal(run.measurement.detectors["consent-banner"].status, "partial");
    assert.equal(run.measurement.detectors["consent-banner"].reason, "evidence-cap-reached");
    if (mode === "reject-all") {
      assert.ok(result.warnings.some(w => w.includes("control search limit")));
      assert.equal(result.consentInteraction?.clicked, false);
    }
  });
}

test("a form sent on blur to a third party is stopped and counted as lost input evidence", { timeout: 30_000 }, async t => {
  let posts = 0;
  const { result, measurement: run } = await visit(t, (req, res) => {
    if (req.method === "POST") posts++;
    res.writeHead(200, { "content-type": "text/html" });
    res.end(intro + '<form method="post" action="http://receiver.example.net/sent">' +
      '<input name="q" onblur="this.form.submit()"></form>');
  }, {}, "observe", false);
  assert.equal(posts, 0);
  assert.equal(run.measurement.detectors["keystroke-exfiltration"].status, "partial");
  assert.ok(result.warnings.some(w => w.includes("may have carried its test value")));
  assert.equal(result.requests.some(r => r.domain === "receiver.example.net"), false);
});

test("requests from test input stay disclosed when no field retains the value", { timeout: 30_000 }, async t => {
  const { result, measurement: run } = await visit(t, (_, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end(intro + `<input maxlength="2" oninput="fetch('/reaction')">`);
  }, {}, "observe", false);
  assert.equal(run.measurement.detectors["keystroke-exfiltration"].status, "partial");
  assert.ok(result.warnings.some(w => w.includes("sent synthetic keystrokes")));
  assert.ok(result.requests.some(r => r.resourceType === "fetch"));
});

for (const images of [true, false]) {
  test(`short policy after 150 ${images ? "ignored images" : "data requests"}`, { timeout: 30_000 }, async t => {
    const { result, measurement: run } = await visit(t, (req, res) => {
      if (req.url?.startsWith("/r/")) {
        res.writeHead(200, { "content-type": "text/plain" });
        return res.end("ok");
      }
      res.writeHead(200, { "content-type": "text/html" });
      if (req.url !== "/privacy") return res.end(intro + '<a href="/privacy">Privacy Policy</a>');
      const resources = Array.from({ length: 151 }, (_, i) => images
        ? `<img src="/r/${i}">` : `<script src="/r/${i}"></script>`).join("");
      res.end('<!doctype html><title>Privacy Policy</title><h1>Privacy policy</h1>' +
        "We collect information and use cookies for analytics. ".repeat(13) + resources +
        '<script src="/r/last"></script>');
    }, {}, "observe", false);
    assert.equal(!!result.privacyPolicy, images);
    assert.equal(run.measurement.detectors["privacy-policy"].status === "complete", images);
  });
}

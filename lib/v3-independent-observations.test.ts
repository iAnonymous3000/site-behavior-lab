import assert from "node:assert/strict";
import http from "node:http";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import path from "node:path";
import { toPublicScanReportV3 } from "./v3/public-report";
import { closeSharedBrowserV3, scanSiteV3, type ScanRequestV3, type ScanSiteV3Deps } from "./v3/scanner";
import { validateScanReportV3, type ScanArmV3 } from "./v3/schema";

after(closeSharedBrowserV3);

// Each navigation gets its own path prefix. Join concurrent arms to the server
// log by the control script, independently of launch order, GPC or the action
// the scanner says it took. Every resource in these fixtures has a distinct URL.
type Receipt = { url: string; method: string; gpc?: string; status: number };

function matchVisit(arm: ScanArmV3, logs: Map<string, Receipt[]>, maxRequests?: number): Receipt[] {
  if (arm.loadOutcome === "unavailable") {
    assert.deepEqual(arm.network, []);
    return [];
  }
  const marker = arm.network.find((r) => r.url.endsWith("/control.js"));
  assert.ok(marker, `${arm.armId} lacks the control script`);
  const prefix = new URL(".", marker.url).pathname;
  const log = logs.get(prefix);
  assert.ok(log, `missing or reused server log for ${prefix}`);
  logs.delete(prefix);
  const failed = log[0].status >= 400;
  assert.equal(arm.httpStatus, log[0].status);
  assert.equal(arm.loadOutcome, failed ? "http-error" : "ok");

  // A stopped request stays in the trace but must never reach the server.
  const remaining = new Map(log.map((hit) => [hit.url, hit]));
  assert.equal(remaining.size, log.length, "unexpected repeat request");
  for (const row of arm.network) {
    if (row.shields.blocked) {
      assert.ok(!log.some((hit) => hit.url === row.url), `server received blocked request ${row.url}`);
    } else {
      assert.deepEqual(remaining.get(row.url), {
        url: row.url, method: row.method, gpc: row.requestHeaders.secGpc, status: row.status
      });
      remaining.delete(row.url);
    }
  }
  const omitted = Math.max(0, log.length - (maxRequests ?? log.length));
  assert.equal(remaining.size, omitted);
  assert.equal(arm.probes.network.omittedCount ?? 0, omitted);
  assert.equal(arm.probes.network.status, omitted || failed ? "partial" : "complete");
  assert.equal(arm.summary.totalRequests, log.length - omitted);
  const thirdParty = log.filter((hit) => !remaining.has(hit.url) && new URL(hit.url).hostname === "a.localhost");
  assert.equal(arm.summary.thirdPartyRequests, thirdParty.length);
  assert.equal(arm.summary.thirdPartyDomains, thirdParty.length ? 1 : 0);
  return log;
}

type FixtureControls = Pick<ScanSiteV3Deps, "adblockEngine" | "maxRequests"> & {
  repetitions?: number;
  documentStatus?: (gpc?: string) => number;
  policyStatus?: 200 | 404;
  policyHeading?: boolean;
};

async function visitSeries(
  request: Omit<ScanRequestV3, "url">,
  body: (prefix: string, port: number) => string,
  { repetitions = 1, documentStatus, policyStatus, policyHeading, ...controls }: FixtureControls = {}
) {
  const logs = new Map<string, Receipt[]>();
  const policyReads: Receipt[] = [];
  const unexpected: string[] = [];
  let port: number;
  let navigations = 0;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, `http://${req.headers.host}`);
    const gpc = req.headers["sec-gpc"]?.toString();
    if (url.pathname === "/" && documentStatus) res.statusCode = documentStatus(gpc);
    const hit = { url: url.href, method: req.method!, gpc, status: res.statusCode };
    res.setHeader("Cache-Control", "no-store");
    if (url.pathname === "/") {
      const prefix = `/visit-${++navigations}/`;
      logs.set(prefix, [hit]);
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(`<!doctype html><html lang="en"><head>
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <base href="${prefix}"><link rel="icon" href="data:,"><title>Local store</title>
        </head><body><h1>Local store</h1><script src="control.js"></script>
        ${body(prefix, port)}</body></html>`);
    } else if (policyStatus && url.pathname.endsWith("/privacy-policy")) {
      // The lead browser context opens this page after freezing its visit.
      // Count it separately so the main log cannot silently absorb the read.
      policyReads.push({ ...hit, status: policyStatus });
      res.writeHead(policyStatus, { "Content-Type": "text/html", "Set-Cookie": "policy=seen; Path=/" });
      res.end(`<!doctype html><html lang="en"><head><link rel="icon" href="data:,"></head><body>
        <script>localStorage.setItem("policy", "seen")</script>
        ${policyHeading ? "<h1>Privacy Policy</h1>" : '<nav><a href="/policy">Privacy Policy</a></nav><h1 hidden>Privacy Policy</h1>'}
        <p>We honor Global Privacy Control (GPC) signals sent by your browser.</p>
        <p>${"The local store retains order details to process purchases and respond to returns. ".repeat(6)}</p>
        </body></html>`);
    } else {
      const entries = logs.get(`/${url.pathname.split("/")[1]}/`);
      if (entries) entries.push(hit);
      else unexpected.push(url.href);
      res.setHeader("Content-Type", "application/javascript");
      res.end("/* served */");
    }
  });
  async function scan() {
    const raw = await scanSiteV3(
      { url: `http://127.0.0.1:${port}/`, scrollCheck: false, activeInputProbe: false, policyCheck: false, ...request },
      {
        allowLoopbackFixture: true,
        passiveDwellMs: 350,
        scrollDwellMs: 350,
        inputDwellMs: 350,
        resolveCnameChain: async () => ({ chain: [], terminated: true }),
        ...controls
      }
    );
    assert.deepEqual(validateScanReportV3(raw), []);
    const report = toPublicScanReportV3(raw);
    assert.deepEqual(validateScanReportV3(report), []);
    assert.deepEqual(report.comparisons, raw.comparisons);
    assert.deepEqual(unexpected, []);
    const arms = [report.leadArm, ...report.comparisonArms];
    const receipts = arms.map((arm) => matchVisit(arm, logs, controls.maxRequests));
    assert.equal(logs.size, 0, "unaccounted browser visit");
    return { report, arms, receipts, policyReceipts: policyReads.splice(0) };
  }
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    port = address.port;
    const visits = [];
    for (let i = 0; i < repetitions; i++) visits.push(await scan());
    return visits;
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function visit(...args: Parameters<typeof visitSeries>) {
  return (await visitSeries(...args))[0];
}

function paths(receipts: Receipt[]) {
  return receipts.map(({ url }) => new URL(url).pathname.replace(/^\/visit-\d+\//, "")).sort();
}

test("single mobile visit reaches the narrow touch layout without a comparison", async () => {
  const { report, receipts } = await visit({ device: "mobile" }, () =>
    `<script>fetch(innerWidth < 600 && navigator.maxTouchPoints > 0 ? 'touch' : 'wide')</script>`
  );
  assert.deepEqual(receipts.map(paths), [["/", "control.js", "touch"]]);
  assert.deepEqual(report.comparisonArms, []);
  assert.deepEqual(report.comparisons, []);
});

test("identical desktop scans start fresh on the same origin and reproduce the scripted requests", async () => {
  // This checks the fixed page only. It cannot estimate variation on external sites.
  const visits = await visitSeries(
    { device: "desktop", scrollCheck: true, activeInputProbe: true },
    () => `<div style="height:3000px"></div>
      <input type="email" oninput="if (this.value) { this.oninput = null; fetch('typed', {method:'POST'}); }">
      <script>
        const fresh = !document.cookie && !localStorage.length && !sessionStorage.length;
        fetch(fresh && innerWidth > 900 && !navigator.maxTouchPoints ? 'fresh-wide' : 'unexpected');
        document.cookie = 'visit=marked; path=/';
        localStorage.setItem('view', 'marked');
        sessionStorage.setItem('session', 'marked');
        addEventListener('scroll', () => fetch('scrolled'), {once: true});
      </script>`,
    { repetitions: 2 }
  );
  const [first, second] = visits;
  assert.equal(first.report.targetUrl, second.report.targetUrl);
  assert.notEqual(first.report.reportId, second.report.reportId);
  assert.notEqual(first.receipts[0][1].url, second.receipts[0][1].url, "reused navigation");
  for (const { report, receipts } of visits) {
    assert.deepEqual(receipts.map(paths), [["/", "control.js", "fresh-wide", "scrolled", "typed"]]);
    const arm = report.leadArm;
    assert.deepEqual(arm.network.map((r) => [r.phase, r.method]), [
      ["passive-load", "GET"], ["passive-load", "GET"], ["passive-load", "GET"],
      ["scroll-interaction", "GET"], ["active-input", "POST"]
    ]);
    assert.deepEqual(arm.cookies.map((c) => c.name), ["visit"]);
    assert.deepEqual(arm.storage.map((s) => [s.area, s.keyOrStore]).sort(), [
      ["localStorage", "view"], ["sessionStorage", "session"]
    ]);
    assert.equal(arm.keystrokes.fieldsTyped, 1);
    assert.equal(arm.keystrokes.leaks.length, 0);
    assert.deepEqual(report.comparisons, []);
  }
});

for (const scenario of ["unchanged", "one fewer", "capped"] as const) {
  test(`GPC header and JavaScript signal agree with delivered requests: ${scenario}`, async () => {
    // Record a nonempty input event once without transmitting its contents.
    const field = scenario === "unchanged" ? "" :
      `<input type="email" name="email" oninput="if (this.value) { this.oninput = null; fetch('typed'); }">`;
    const { report, arms, receipts } = await visit(
      { comparisons: ["gpc"], activeInputProbe: true },
      () => `${field}<script>
        const enabled = navigator.globalPrivacyControl === true;
        fetch(enabled ? "gpc-on" : "gpc-off");
        if (!enabled || ${scenario !== "one fewer"}) fetch("optional");
      </script>`,
      scenario === "capped" ? { maxRequests: 2 } : {}
    );
    const typing = field ? ["typed"] : [];
    const optional = scenario === "one fewer" ? [] : ["optional"];
    assert.deepEqual(paths(receipts[0]), ["/", "control.js", "gpc-off", "optional", ...typing]);
    assert.deepEqual(paths(receipts[1]), ["/", "control.js", "gpc-on", ...optional, ...typing]);
    assert.ok(receipts[0].every((hit) => hit.gpc === undefined));
    assert.ok(receipts[1].every((hit) => hit.gpc === "1"));
    assert.deepEqual(arms.map((arm) => arm.gpcPageReadback), [false, true]);
    assert.deepEqual(arms.map((arm) => arm.network.find((row) => row.resourceType === "document")?.requestHeaders.secGpc),
      [undefined, "1"]);
    for (const arm of arms) assert.equal(arm.keystrokes.fieldsTyped, typing.length);
    if (scenario === "capped") {
      for (const arm of arms) {
        assert.equal(arm.network.length, 2);
        assert.equal(arm.probes.network.reason, "request-cap-reached");
        assert.equal(arm.probes.network.omittedCount, 3);
        assert.equal(arm.probes.beacons.status, "partial");
        assert.equal(arm.probes.cname.status, "partial");
        assert.equal(arm.probes.keystrokes.status, "partial");
      }
      assert.deepEqual(report.comparisons, []);
    } else {
      assert.equal(report.comparisons.length, 1);
      const [delta] = report.comparisons;
      assert.equal(delta.axis, "gpc");
      assert.equal(delta.requestsDelta, receipts[1].length - receipts[0].length);
      assert.equal(delta.keystrokeLeaksDelta, field ? 0 : null, "a skipped typing test differs from zero leaks");
    }
  });
}

test("GPC request headers alone cannot establish a comparison when the page signal disagrees", async () => {
  const { arms, receipts, report } = await visit({ comparisons: ["gpc"] }, () => `
    <script>
      Object.defineProperty(navigator, "globalPrivacyControl", {value: false});
      fetch(navigator.globalPrivacyControl ? "gpc-on" : "gpc-off");
    </script>`);
  assert.deepEqual(receipts.map(paths), [["/", "control.js", "gpc-off"], ["/", "control.js", "gpc-off"]]);
  assert.deepEqual(receipts.map((log) => log[0].gpc), [undefined, "1"]);
  assert.deepEqual(arms.map((arm) => arm.gpcPageReadback), [false, false]);
  assert.deepEqual(arms.map((arm) => arm.probes.network.status), ["complete", "complete"]);
  assert.deepEqual(report.comparisons, []);
});

test("Standard blocks only the third-party match, Aggressive blocks both, neither blocks the control", async () => {
  // Use the shipped engine with a fixed rule so the expected visits do not
  // depend on future filter list changes. Both names reach the same server.
  const { AdblockEngine } = createRequire(__filename)(
    path.join(process.cwd(), "lib/adblock-wasm/sbl_adblock_wasm.js")
  ) as typeof import("./adblock-wasm/sbl_adblock_wasm");
  const engine = AdblockEngine.newWithDebug("/fixture-block.js$script");
  try {
    const { report, arms, receipts } = await visit(
      { comparisons: ["shields-standard", "shields-aggressive"] },
      (prefix, port) => `<script src="fixture-block.js"></script>
        <script src="http://a.localhost:${port}${prefix}fixture-block.js"></script>`,
      { adblockEngine: engine }
    );
    assert.deepEqual(receipts.map(paths), [
      ["/", "control.js", "fixture-block.js", "fixture-block.js"],
      ["/", "control.js", "fixture-block.js"],
      ["/", "control.js"]
    ]);
    assert.deepEqual(arms.map((arm) => arm.summary.thirdPartyRequests), [1, 0, 0]);
    const blocked = arms.map((arm) => arm.network.filter((r) => r.shields.blocked).map((r) => r.domain).sort());
    assert.deepEqual(blocked, [[], ["a.localhost"], ["127.0.0.1", "a.localhost"]]);
    assert.deepEqual(
      report.comparisons.map((d) => [d.axis, d.requestsDelta, d.thirdPartyRequestsDelta, d.shieldsBlockedCount]),
      [["shields-standard", -1, -1, 1], ["shields-aggressive", -2, -1, 2]]
    );
  } finally {
    engine.free();
  }
});

test("an unavailable blocker makes no second visit and cannot claim a reduction", async () => {
  const { report, arms, receipts } = await visit({ comparisons: ["shields-standard"] }, () => "", { adblockEngine: null });
  assert.deepEqual(receipts.map(paths), [["/", "control.js"], []]);
  assert.equal(arms[1].probes.network.reason, "adblock-engine-unavailable");
  assert.deepEqual(report.comparisons, []);
});

function banner(withReject: boolean, evidence: "registered" | "absent" = "registered") {
  // The page only exposes a settled TCF choice after the handler runs.
  const register = (granted: boolean) => evidence === "absent" ? "" : `
    window.__tcfapi = (cmd, version, callback) => callback({
      gdprApplies: true, eventStatus: 'useractioncomplete', purpose: {consents: {1: ${granted}, 3: ${granted}}, legitimateInterests: {1: false, 3: false}}
    }, true);`;
  return `<div role="dialog"><p>We use cookies for analytics.</p>
    <button id="onetrust-accept-btn-handler" onclick="${register(true)} fetch('accepted'); fetch('analytics')">Accept All</button>
    ${withReject ? `<button id="onetrust-reject-all-handler" onclick="${register(false)} fetch('rejected')">Reject All</button>` : ""}
    </div>`;
}

for (const [policyStatus, policyHeading] of [[200, true], [200, false], [404, true]] as const) {
  test(`only the lead reads the policy and its HTTP ${policyStatus} response stays outside the measured visits (${policyHeading ? "named" : "unnamed"})`, async () => {
    const { arms, receipts, policyReceipts, report } = await visit(
      { comparisons: ["gpc"], policyCheck: true },
      () => '<a href="privacy-policy">Privacy Policy</a>',
      { policyStatus, policyHeading }
    );
    assert.deepEqual(receipts.map(paths), [["/", "control.js"], ["/", "control.js"]]);
    const url = new URL("privacy-policy", receipts[0][1].url).href;
    assert.deepEqual(policyReceipts, [{ url, method: "GET", gpc: undefined, status: policyStatus }]);
    for (const arm of arms) {
      assert.deepEqual(arm.cookies, []);
      assert.deepEqual(arm.storage, []);
    }
    if (policyStatus === 200 && policyHeading) {
      assert.equal(arms[0].probes.policy.status, "complete");
      assert.equal(arms[0].policy?.url, url);
      assert.ok(arms[0].policy?.claims.some((claim) => claim.kind === "honors-gpc"));
    } else {
      assert.equal(arms[0].probes.policy.status, "unavailable");
      assert.equal(arms[0].probes.policy.reason, policyStatus === 404 ? "policy-fetch-failed" : "policy-destination-unverified");
      assert.equal(arms[0].policy, null);
    }
    assert.equal(arms[1].probes.policy.status, "skipped");
    assert.equal(arms[1].policy, null);
    assert.deepEqual(report.comparisons.map((d) => [d.requestsDelta, d.cookiesDelta]), [[0, 0]]);
  });
}

for (const failure of ["capped", "http-error"] as const) {
  test(`GPC capture failure withholds only its comparison beside a measured consent visit: ${failure}`, async () => {
    // The GPC visit alone receives three extra requests or an error page.
    // The baseline and the accept visit still have complete, comparable logs.
    const { arms, receipts, report } = await visit(
      { comparisons: ["gpc", "consent-accept"] },
      () => `${banner(true)}<script>
        if (navigator.globalPrivacyControl === true && ${failure === "capped"}) {
          fetch('one'); fetch('two'); fetch('three');
        }
      </script>`,
      failure === "capped" ? { maxRequests: 4 } : { documentStatus: (gpc) => gpc === "1" ? 404 : 200 }
    );
    assert.deepEqual(receipts.map(paths), [
      ["/", "control.js"],
      failure === "capped" ? ["/", "control.js", "one", "three", "two"] : ["/", "control.js"],
      ["/", "accepted", "analytics", "control.js"]
    ]);
    assert.deepEqual(arms.map((a) => a.probes.network.status), ["complete", "partial", "complete"]);
    assert.equal(arms[1].probes.network.reason, failure === "capped" ? "request-cap-reached" : "http-error");
    assert.deepEqual(report.comparisons.map((d) => [d.axis, d.requestsDelta]), [["consent-accept", 2]]);
  });
}

test("a failed baseline cannot support a reduction against a successful GPC visit", async () => {
  const { arms, receipts, report } = await visit(
    { comparisons: ["gpc"] },
    () => `<script>if (!navigator.globalPrivacyControl) fetch('error-detail')</script>`,
    { documentStatus: (gpc) => gpc === "1" ? 200 : 404 }
  );
  assert.deepEqual(receipts.map(paths), [["/", "control.js", "error-detail"], ["/", "control.js"]]);
  assert.deepEqual(arms.map((a) => a.loadOutcome), ["http-error", "ok"]);
  assert.deepEqual(report.comparisons, []);
});

for (const evidence of ["registered", "absent"] as const) {
  test(`identical consent clicks and traffic with TCF evidence ${evidence}`, async () => {
    const { report, arms, receipts } = await visit(
      { consentMode: "accept-all", comparisons: ["consent-reject"] }, () => banner(true, evidence)
    );
    assert.deepEqual(receipts.map(paths), [["/", "accepted", "analytics", "control.js"], ["/", "control.js", "rejected"]]);
    assert.deepEqual(arms.map((arm) => arm.consent.interaction.clicked), [true, true]);
    assert.deepEqual(arms.map((arm) => arm.consent.interaction.layer), [1, 1]);
    assert.deepEqual(arms.map((arm) => arm.network.filter((r) => r.phase === "consent-choice")
      .map((r) => new URL(r.url).pathname.split("/").at(-1)).sort()), [["accepted", "analytics"], ["rejected"]]);
    if (evidence === "registered") {
      assert.deepEqual(arms.map((arm) => arm.consent.verification.tcf.state), ["granted", "denied"]);
      assert.deepEqual(arms.map((arm) => arm.consent.verification.consistency), ["verified", "verified"]);
      assert.deepEqual(report.comparisons.map((d) => [d.axis, d.requestsDelta]), [["consent-reject", -1]]);
    } else {
      assert.deepEqual(arms.map((arm) => arm.consent.verification.consistency), ["inconclusive", "inconclusive"]);
      assert.deepEqual(report.comparisons, []);
    }
  });
}

test("second-layer rejection records both clicks' traffic but no comparison without a settled choice", async () => {
  const { arms, receipts, report } = await visit({ comparisons: ["consent-reject"] }, () => `
    <div role="dialog"><p>Cookie consent settings</p>
      <button id="onetrust-accept-btn-handler" onclick="fetch('accepted')">Accept All</button>
      <button id="onetrust-pc-btn-handler" onclick="fetch('settings'); document.querySelector('.ot-pc-refuse-all-handler').hidden = false">Cookie Settings</button>
      <button class="ot-pc-refuse-all-handler" hidden onclick="fetch('rejected')">Reject All</button>
    </div>`);
  assert.deepEqual(receipts.map(paths), [["/", "control.js"], ["/", "control.js", "rejected", "settings"]]);
  assert.deepEqual(arms.map((arm) => arm.consent.interaction.layer), [null, 2]);
  assert.equal(arms[1].consent.interaction.clicked, true);
  assert.equal(arms[1].consent.verification.consistency, "inconclusive");
  assert.deepEqual(report.comparisons, []);
});

function inlineFrame(html: string, attributes = "") {
  return `<iframe width="500" height="180" ${attributes} srcdoc="${html.replaceAll("&", "&amp;").replaceAll('"', "&quot;")}"></iframe>`;
}

for (const kind of ["srcdoc", "blank", "blob"]) {
  const embed = (html: string) => {
    if (kind === "srcdoc") return inlineFrame(html);
    return `<iframe id="inline" width="500" height="180"></iframe><script>
      const target = document.querySelector("#inline");
      const page = '<base href="' + location.href + '">' + ${JSON.stringify(html)};
      if (${kind === "blob"}) target.src = URL.createObjectURL(new Blob([page], {type:"text/html"}));
      else {
        target.contentDocument.open();
        target.contentDocument.write(page);
        target.contentDocument.close();
      }
    </script>`;
  };
  test(`an inline ${kind} frame can expose a consent choice and send the typed value to another site`, async () => {
    const { arms, receipts, report } = await visit(
      { activeInputProbe: true, comparisons: ["consent-reject"] },
      (prefix, port) => `<input name="name">` + embed(`
        <section role="dialog">We use cookies
          <button onclick="fetch('${prefix}decline')">Reject all</button>
        </section>
        <input type="email" oninput="fetch('http://a.localhost:${port}${prefix}typed',
          { method: 'POST', mode: 'no-cors', body: this.value })">`)
    );
    assert.deepEqual(receipts.map(paths), [["/", "control.js", "typed"], ["/", "control.js", "decline", "typed"]]);
    for (const arm of arms) {
      assert.equal(arm.consent.banner.hasFirstLayerReject, true);
      assert.equal(arm.probes.consent.status, "complete");
      assert.equal(arm.probes.keystrokes.status, "complete");
      assert.equal(arm.keystrokes.fieldsTyped, 2);
      assert.equal(arm.keystrokes.iframeFieldsTyped, 1);
      assert.deepEqual(arm.keystrokes.leaks.map(leak => leak.domain), ["a.localhost"]);
    }
    assert.deepEqual(arms.map(arm => arm.consent.interaction.layer), [null, 1]);
    assert.equal(arms[1].consent.interaction.frameUrl, undefined);
    assert.doesNotMatch(JSON.stringify(report), /sblcanary/);
  });
}

for (const hidden of [true, false]) {
  test(`a ${hidden ? "hidden" : "sandboxed opaque"} inline frame receives no input or consent action`, async () => {
    const { arms: [arm], receipts } = await visit(
      { activeInputProbe: true, consentMode: "reject-all" },
      prefix => '<input name="name">' + inlineFrame(`
        <section role="dialog">We use cookies
          <button onclick="fetch('${prefix}decline')">Reject all</button>
        </section><input type="email" oninput="fetch('${prefix}typed')">`,
        hidden ? 'style="opacity:0"' : 'sandbox="allow-scripts"')
    );
    assert.deepEqual(receipts.map(paths), [["/", "control.js"]]);
    assert.equal(arm.keystrokes.fieldsTyped, 1);
    assert.equal(arm.consent.interaction.clicked, false);
    assert.equal(arm.probes.consent.status, hidden ? "complete" : "partial");
    assert.equal(arm.probes.keystrokes.status, hidden ? "complete" : "partial");
  });
}

test("a missing reject button produces no click and no reject delta", async () => {
  const { report, arms, receipts } = await visit({ comparisons: ["consent-accept", "consent-reject"] }, () => banner(false));
  assert.deepEqual(receipts.map(paths), [["/", "control.js"], ["/", "accepted", "analytics", "control.js"], ["/", "control.js"]]);
  assert.deepEqual(arms.map((arm) => arm.consent.interaction.clicked), [false, true, false]);
  assert.deepEqual(report.comparisons.map((d) => [d.axis, d.requestsDelta]), [["consent-accept", 2]]);
});

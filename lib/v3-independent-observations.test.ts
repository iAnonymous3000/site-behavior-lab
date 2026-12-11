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
type Receipt = { url: string; method: string; gpc?: string };

function matchVisit(arm: ScanArmV3, logs: Map<string, Receipt[]>, maxRequests?: number): Receipt[] {
  if (arm.loadOutcome === "unavailable") {
    assert.deepEqual(arm.network, []);
    return [];
  }
  assert.equal(arm.loadOutcome, "ok");
  const marker = arm.network.find((r) => r.url.endsWith("/control.js"));
  assert.ok(marker, `${arm.armId} lacks the control script`);
  const prefix = new URL(".", marker.url).pathname;
  const log = logs.get(prefix);
  assert.ok(log, `missing or reused server log for ${prefix}`);
  logs.delete(prefix);

  // A stopped request stays in the trace but must never reach the server.
  const remaining = new Map(log.map((hit) => [hit.url, hit]));
  assert.equal(remaining.size, log.length, "unexpected repeat request");
  for (const row of arm.network) {
    if (row.shields.blocked) {
      assert.ok(!log.some((hit) => hit.url === row.url), `server received blocked request ${row.url}`);
    } else {
      assert.deepEqual(remaining.get(row.url), { url: row.url, method: row.method, gpc: row.requestHeaders.secGpc });
      remaining.delete(row.url);
    }
  }
  const omitted = Math.max(0, log.length - (maxRequests ?? log.length));
  assert.equal(remaining.size, omitted);
  assert.equal(arm.probes.network.omittedCount ?? 0, omitted);
  assert.equal(arm.probes.network.status, omitted ? "partial" : "complete");
  assert.equal(arm.summary.totalRequests, log.length - omitted);
  const thirdParty = log.filter((hit) => new URL(hit.url).hostname === "a.localhost");
  assert.equal(arm.summary.thirdPartyRequests, thirdParty.length);
  assert.equal(arm.summary.thirdPartyDomains, thirdParty.length ? 1 : 0);
  return log;
}

async function visit(
  request: Omit<ScanRequestV3, "url">,
  body: (prefix: string, port: number) => string,
  controls: Pick<ScanSiteV3Deps, "adblockEngine" | "maxRequests"> = {}
) {
  const logs = new Map<string, Receipt[]>();
  const unexpected: string[] = [];
  let port: number;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, `http://${req.headers.host}`);
    const hit = { url: url.href, method: req.method!, gpc: req.headers["sec-gpc"]?.toString() };
    res.setHeader("Cache-Control", "no-store");
    if (url.pathname === "/") {
      const prefix = `/visit-${logs.size + 1}/`;
      logs.set(prefix, [hit]);
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(`<!doctype html><html lang="en"><head>
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <base href="${prefix}"><link rel="icon" href="data:,"><title>Local store</title>
        </head><body><h1>Local store</h1><script src="control.js"></script>
        ${body(prefix, port)}</body></html>`);
    } else {
      const entries = logs.get(`/${url.pathname.split("/")[1]}/`);
      if (entries) entries.push(hit);
      else unexpected.push(url.href);
      res.setHeader("Content-Type", "application/javascript");
      res.end("/* served */");
    }
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    port = address.port;
    const raw = await scanSiteV3(
      { url: `http://127.0.0.1:${port}/`, scrollCheck: false, activeInputProbe: false, policyCheck: false, ...request },
      {
        allowLoopbackFixture: true,
        passiveDwellMs: 350,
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
    return { report, arms, receipts };
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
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

function banner(withReject: boolean) {
  return `<div role="dialog"><p>We use cookies for analytics.</p>
    <button id="onetrust-accept-btn-handler" onclick="fetch('accepted'); fetch('analytics')">Accept All</button>
    ${withReject ? `<button id="onetrust-reject-all-handler" onclick="fetch('rejected')">Reject All</button>` : ""}
    </div>`;
}

test("consent comparisons follow actual accept and reject clicks", async () => {
  const { report, receipts } = await visit({ consentMode: "accept-all", comparisons: ["consent-reject"] }, () => banner(true));
  assert.deepEqual(receipts.map(paths), [["/", "accepted", "analytics", "control.js"], ["/", "control.js", "rejected"]]);
  assert.deepEqual(report.comparisons.map((d) => [d.axis, d.requestsDelta]), [["consent-reject", -1]]);
});

test("a missing reject button produces no click and no reject delta", async () => {
  const { report, arms, receipts } = await visit({ comparisons: ["consent-accept", "consent-reject"] }, () => banner(false));
  assert.deepEqual(receipts.map(paths), [["/", "control.js"], ["/", "accepted", "analytics", "control.js"], ["/", "control.js"]]);
  assert.deepEqual(arms.map((arm) => arm.consent.interaction.clicked), [false, true, false]);
  assert.deepEqual(report.comparisons.map((d) => [d.axis, d.requestsDelta]), [["consent-accept", 2]]);
});

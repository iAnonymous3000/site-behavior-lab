import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { Log, LogLevel, type Miniflare, Response as MiniflareResponse, type Request as MiniflareRequest } from "miniflare";
import { startTestWorker } from "../test-fixtures/miniflare";
import { chromium, type Browser, type BrowserContext } from "playwright";
import { scanTokenCost, V3_SCAN_MAX_TOKEN_COST } from "./edge-scan-gate";
import { toPublicError } from "./public-errors";
import * as proxyModule from "./public-scan-proxy";
import { acquireInvestigationSlot, acquireScanSlot, peekRateLimit, RATE_LIMIT_MAX, resetScanLimitStateForTests, scanLimitStateForTests } from "./scan-limits";
import { SCANNER_CLEANUP_TIMEOUT_MS } from "./scanner-resource-lifecycle";
import * as urlSafety from "./url-safety";
import { intent as fixtureIntent } from "./v3-online-fixtures";
import { investigate as runInvestigation } from "./v3/online/run";
import * as exitCheck from "./v3/online/check-exit";
import { durableFixtureSql } from "./durable-sqlite-fixture";
import {
  assertPublicScanRateLimitCharge,
  chargePublicScanRateLimit,
  peekPublicScanRateLimit,
  type PublicScanRateLimitCharge
} from "./public-scan-rate-limit-store";
import {
  distinctV3ComparisonAxes,
  tooManyV3ComparisonsMessage,
  V3_OPERATOR_MAX_COMPARISONS,
  V3_PUBLIC_MAX_COMPARISONS,
  v3MaxComparisons
} from "./v3/comparison-limits";
import { prepareV3FormScanUrl } from "./v3/client-urls";
import { KEY_PATH, keyFingerprint } from "./v3/online/signature";
import { readIntent, ONLINE_VERSION, signedVersions } from "./v3/online/protocol";
import { readStream } from "./v3/online/client";
import { openDownload } from "./v3/online/evidence";
import { V3ShareCapacityError } from "./v3/share-retention";
import { closeSharedBrowserV3, scanSiteV3 } from "./v3/scanner";
import { V3_ARM_DEADLINE_MS } from "./v3/scanner/arm-deadline";
import * as armRunner from "./v3/scanner/run-arm";
import { makeSyntheticArmV3, makeSyntheticReportV3 } from "./v3-test-fixtures";
import { liveReportDigestV3 } from "./v3/live-response";
import { loadTsxModule } from "./v3-test-render";

// Runtime and edge fixes made when Part 2 of the v3 work landed. Each test
// here failed on the tree before its fix.

// ---------------------------------------------------------------------------
// Localhost through the pinned proxy (CLI --allow-loopback)
// ---------------------------------------------------------------------------

test("an allowed localhost target reaches a server bound only to 127.0.0.1 when ::1 resolves first", async (t) => {
  // getaddrinfo commonly answers localhost with ::1 before 127.0.0.1. A local
  // staging server bound only to 127.0.0.1 then refused every scan, because
  // the pin dialed the first resolved address and nothing else.
  const server = responseServer("local ok");
  await listen(server, "127.0.0.1");
  const port = portOf(server);
  const dialed: string[] = [];
  const proxy = await proxyModule.startPublicScanProxy({
    allowedLoopbackTarget: { hostname: "localhost", port },
    resolveHost: async () => [
      { address: "::1", family: 6 },
      { address: "127.0.0.1", family: 4 }
    ],
    // The production dial, observed: every attempt really goes to net.connect.
    dialUpstreamForTests: (options) => {
      dialed.push(String(options.host));
      return net.connect(options);
    }
  });
  t.after(async () => {
    await proxy.close();
    await closeServer(server);
  });

  assert.equal(await proxyGet(proxy.server, `http://localhost:${port}/`), "local ok");
  // ::1 was tried first, in resolver order, and then 127.0.0.1 carried the request.
  assert.deepEqual(dialed.slice(0, 2), ["::1", "127.0.0.1"]);
  assert.equal(dialed.at(-1), "127.0.0.1");

  const tunnel = await openTunnel(proxy.server, `localhost:${port}`);
  tunnel.destroy();
  assert.equal(dialed.at(-1), "127.0.0.1", "CONNECT dials the address that connected");
  assert.deepEqual(proxy.blockedTargets, []);
});

test("an allowed localhost target dials the first resolved address alone when it connects", async (t) => {
  const server = responseServer("first ok");
  await listen(server, "127.0.0.1");
  const port = portOf(server);
  const dialed: string[] = [];
  const proxy = await proxyModule.startPublicScanProxy({
    allowedLoopbackTarget: { hostname: "localhost", port },
    resolveHost: async () => [
      { address: "127.0.0.1", family: 4 },
      { address: "::1", family: 6 }
    ],
    dialUpstreamForTests: (options) => {
      dialed.push(String(options.host));
      return net.connect(options);
    }
  });
  t.after(async () => {
    await proxy.close();
    await closeServer(server);
  });

  assert.equal(await proxyGet(proxy.server, `http://localhost:${port}/`), "first ok");
  assert.ok(dialed.length > 0);
  assert.ok(dialed.every((host) => host === "127.0.0.1"), `dialed ${dialed.join(", ")}`);
});

test("trying each loopback address widens nothing for public targets", async (t) => {
  // A public name with two answers still dials only the first verified
  // address, and a loopback name whose answers include a public address is
  // still refused before any socket opens.
  const upstream = responseServer("pinned");
  await listen(upstream, "127.0.0.1");
  const port = portOf(upstream);
  const dialed: net.TcpNetConnectOpts[] = [];
  const proxy = await proxyModule.startPublicScanProxy({
    allowNonStandardPortsForTests: true,
    allowedLoopbackTarget: { hostname: "localhost", port },
    resolveHost: async (hostname) =>
      hostname === "localhost"
        ? [
            { address: "::1", family: 6 },
            { address: "93.184.216.34", family: 4 }
          ]
        : [
            { address: "93.184.216.34", family: 4 },
            { address: "93.184.216.35", family: 4 }
          ],
    dialUpstreamForTests: (options) => {
      dialed.push({ ...options });
      return net.connect({ host: "127.0.0.1", port: options.port });
    }
  });
  t.after(async () => {
    await proxy.close();
    await closeServer(upstream);
  });

  assert.equal(await proxyGet(proxy.server, `http://public.test:${port}/`), "pinned");
  assert.deepEqual(dialed, [{ host: "93.184.216.34", port, family: 4 }]);

  await assert.rejects(() => proxyGet(proxy.server, `http://localhost:${port}/`));
  assert.equal(dialed.length, 1, "a mixed loopback and public answer opens no socket");
  assert.deepEqual(proxy.blockedTargets, [{ target: `http://localhost:${port}/`, reason: "non-public-address" }]);
});

// ---------------------------------------------------------------------------
// Refuse an over-limit comparison request before charging
// ---------------------------------------------------------------------------

test("the comparison limits, count and price are one contract", () => {
  assert.equal(V3_PUBLIC_MAX_COMPARISONS, 2);
  assert.equal(V3_OPERATOR_MAX_COMPARISONS, 4);
  assert.equal(v3MaxComparisons(false), V3_PUBLIC_MAX_COMPARISONS);
  assert.equal(v3MaxComparisons(true), V3_OPERATOR_MAX_COMPARISONS);
  assert.equal(tooManyV3ComparisonsMessage(2), "At most 2 comparison arms may be requested per scan.");
  // Unknown entries and repeats are not arms, so they count for nothing.
  assert.deepEqual(distinctV3ComparisonAxes(["gpc", "gpc", "bogus", 7, "custom", "temporal", "consent-reject"]), [
    "gpc",
    "consent-reject"
  ]);
  assert.deepEqual(distinctV3ComparisonAxes("gpc"), []);
  // The price is the visit count up to the largest public request, and the
  // stored ledger accepts that price.
  assert.equal(V3_SCAN_MAX_TOKEN_COST, 1 + V3_PUBLIC_MAX_COMPARISONS);
  assert.equal(scanTokenCost({ comparisons: [] }), 1);
  assert.equal(scanTokenCost({ comparisons: ["gpc"] }), 2);
  assert.equal(scanTokenCost({ comparisons: ["gpc", "gpc", "bogus", "shields-standard"] }), 3);
  // An operator scan of four arms is priced at that same cap (see the report).
  assert.equal(scanTokenCost({ comparisons: ["gpc", "shields-standard", "consent-accept", "consent-reject"] }), 3);
  assert.doesNotThrow(() =>
    assertPublicScanRateLimitCharge({
      scope: "public",
      clientHash: "a".repeat(64),
      cost: V3_SCAN_MAX_TOKEN_COST,
      perMinute: 6,
      perDay: 120
    })
  );
});

test("production Worker routing, metering and investigation receipts", { timeout: 60_000 }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-comparison-limit-"));
  const siteverifyCalls: string[] = [];
  let mf: Miniflare | undefined;
  try {
    execFileSync(process.execPath, [
      "node_modules/wrangler/bin/wrangler.js", "deploy", "test-fixtures/scan-admission-path-runtime.test.ts",
      "--dry-run", "--outdir", dir, "--name", "v3-comparison-limit", "--compatibility-date", "2026-06-19",
      "--compatibility-flags", "nodejs_compat"
    ], { cwd: process.cwd(), env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" }, stdio: "pipe" });
    mf = startTestWorker({
      modules: true, scriptPath: path.join(dir, "scan-admission-path-runtime.test.js"), modulesRoot: dir,
      bindings: { SITE_BEHAVIOR_LAB_WORKER_BUILD_COMMIT: "1".repeat(40) },
      compatibilityDate: "2026-06-19", compatibilityFlags: ["nodejs_compat"],
      durableObjects: { SCANNER: { className: "ScanAdmissionPathHarness", useSQLite: true } },
      durableObjectsPersist: false, log: new Log(LogLevel.ERROR),
      // Siteverify lands here, never on the network, and accepts every token.
      outboundService: async (request: MiniflareRequest) => {
        siteverifyCalls.push(await request.text());
        return new MiniflareResponse(JSON.stringify({ success: true, hostname: "sitebehavior.org" }), {
          headers: { "content-type": "application/json" }
        });
      }
    });
    const state = async () => {
      const raw = (await (await mf!.dispatchFetch("https://scanner.invalid/__harness/state")).json()) as {
        forwarded: Array<{ path: string }>;
        clientMinuteCharges: number[];
      };
      return { forwarded: raw.forwarded.map((entry) => entry.path), clientMinuteCharges: raw.clientMinuteCharges };
    };
    const scan = (comparisons: unknown[], token: string) =>
      mf!.dispatchFetch("https://scanner.invalid/api/v3/scan", {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.20" },
        body: JSON.stringify({ url: "https://example.org/", comparisons, turnstileToken: token })
      });

    await t.test("MCP can only read the published index", async () => {
      const before = await state();
      const checks = siteverifyCalls.length;
      const lookup = (path: string, name: string, args: Record<string, string>) =>
        mf!.dispatchFetch("https://scanner.invalid" + path, {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })
        });
      const publicItem = await lookup("/mcp", "fetch", { id: "cdc-disclosure" });
      assert.equal(publicItem.status, 200);
      assert.match(await publicItem.text(), /www.google-analytics.com/);
      const collection = await lookup("/mcp", "coverage", {});
      const typing = await lookup("/mcp", "aggregate", { metric: "typing" });
      const read = async (r: typeof collection) =>
        (await r.json() as { result: { structuredContent: { baselines: number; manifestSha256: string } } }).result.structuredContent;
      const a = await read(collection), b = await read(typing);
      assert.ok(a.baselines > 0 && b.baselines === a.baselines);
      assert.equal(a.manifestSha256, b.manifestSha256);
      const unlisted = await lookup("/mcp/", "fetch", { id: "absent-from-public-index" });
      assert.match(await unlisted.text(), /No matching public item/);
      assert.equal((await lookup("/mcp/private", "lookup", { domain: "cdc.gov" })).status, 404);
      assert.equal((await mf!.dispatchFetch("https://scanner.invalid/mcp")).status, 405);
      assert.deepEqual(await state(), before);
      assert.equal(siteverifyCalls.length, checks);
    });

    await t.test("excess comparison arms are refused before challenge or quota", async () => {
      const before = await state();
      const checks = siteverifyCalls.length;
      // The harness configures no operator key, so the route allows two arms.
      const refused = await scan(["gpc", "shields-standard", "consent-reject"], "token-refused");
      assert.equal(refused.status, 400);
      assert.deepEqual(await refused.json(), {
        ok: false,
        error: "At most 2 comparison arms may be requested per scan.",
        cause: "request-rejected"
      });
      assert.deepEqual(await state(), before);
      assert.equal(siteverifyCalls.length, checks);
    });

    await t.test("invalid plans are refused without using the visit allowance", async () => {
      const before = await state();
      const checks = siteverifyCalls.length;
      for (const [i, plan] of [
        { comparisons: ["bogus"] }, { comparisons: ["consent-reject"] },
        { consentMode: "accept-all" }, { consentMode: "reject-all" },
        { activeInputProbe: "false" }, { scrollCheck: 0 }, { policyCheck: null }, { gpcEnabled: "false" }
      ].entries()) {
        const bad: MiniflareResponse = await mf!.dispatchFetch("https://scanner.invalid/api/v3/scan", {
          method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": `203.0.113.${30 + i}` },
          body: JSON.stringify({ url: "https://example.org/", turnstileToken: "unused", ...plan })
        });
        assert.equal(bad.status, 400);
        await bad.text();
      }
      assert.deepEqual(await state(), before);
      assert.equal(siteverifyCalls.length, checks);
    });

    const operatorKey = "harness-operator-key-0123456789abcdef";

    await t.test("operator checks run before the arm limit and forwarding has no edge charge", async () => {
      const before = await state();
      const checks = siteverifyCalls.length;
      const operatorScan = (comparisons: unknown[], key: string) =>
        mf!.dispatchFetch("https://scanner.invalid/api/v3/scan", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "cf-connecting-ip": "203.0.113.21",
            "x-harness-operator-key": "1",
            authorization: `Bearer ${key}`
          },
          body: JSON.stringify({ url: "https://example.org/", comparisons })
        });
      const allFive = ["gpc", "shields-standard", "shields-aggressive", "consent-accept", "consent-reject"];
      const wrongKey = await operatorScan(allFive, "not-the-operator-key-0123456789");
      assert.equal(wrongKey.status, 401, "the access check still comes first");
      await wrongKey.text();
      const overOperatorLimit = await operatorScan(allFive, operatorKey);
      assert.equal(overOperatorLimit.status, 400);
      assert.deepEqual(await overOperatorLimit.json(), {
        ok: false,
        error: "At most 4 comparison arms may be requested per scan.",
        cause: "request-rejected"
      });
      assert.deepEqual(await state(), before);
      assert.equal(siteverifyCalls.length, checks);
      const activeConsent = await operatorScan(allFive.slice(0, 4), operatorKey);
      assert.equal(activeConsent.status, 400);
      assert.match(await activeConsent.text(), /observe consent/);
      const operatorThree = await operatorScan(allFive.slice(0, 3), operatorKey);
      assert.equal(operatorThree.status, 200);
      await operatorThree.text();
      // Forwarded, with no edge charge: Node's own limiter prices operator scans.
      assert.deepEqual(await state(), { ...before, forwarded: [...before.forwarded, "/api/v3/scan"] });
      assert.equal(siteverifyCalls.length, checks);
    });

    await t.test("trailing slash preflights, rejected and retired routes stay at the edge", async () => {
      const before = await state();
      const checks = siteverifyCalls.length;
      const nonJsonSlash = await mf!.dispatchFetch("https://scanner.invalid/api/v3/scan/", {
        method: "POST",
        headers: { "content-type": "text/plain", "cf-connecting-ip": "203.0.113.22" },
        body: "not-json"
      });
      assert.equal(nonJsonSlash.status, 415);
      await nonJsonSlash.text();

      const preflightSlash = await mf!.dispatchFetch("https://scanner.invalid/api/v3/scan/", {
        method: "OPTIONS",
        headers: { origin: "https://sitebehavior.org", "cf-connecting-ip": "203.0.113.22" }
      });
      assert.equal(preflightSlash.status, 204);
      await preflightSlash.text();

      const retiredPostSlash = await mf!.dispatchFetch("https://scanner.invalid/api/scan/", {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.22" },
        body: "{}"
      });
      assert.equal(retiredPostSlash.status, 410);
      await retiredPostSlash.text();

      const retiredAdmissionSlash = await mf!.dispatchFetch("https://scanner.invalid/api/scan/admission/", {
        method: "GET",
        headers: { "cf-connecting-ip": "203.0.113.22" }
      });
      assert.equal(retiredAdmissionSlash.status, 410);
      await retiredAdmissionSlash.text();
      assert.deepEqual(await state(), before);
      assert.equal(siteverifyCalls.length, checks);
    });

    let beforeFirstCharge = 0;

    await t.test("duplicate comparisons cost one token per distinct visit", async () => {
      const before = await state();
      const checks = siteverifyCalls.length;
      beforeFirstCharge = Date.now();
      const admitted = await scan(["gpc", "gpc", "shields-standard"], "token-admitted");
      assert.equal(admitted.status, 200);
      await admitted.text();
      assert.deepEqual(await state(), {
        forwarded: [...before.forwarded, "/api/v3/scan"],
        clientMinuteCharges: [...before.clientMinuteCharges, 3].sort((a, b) => a - b)
      });
      assert.equal(siteverifyCalls.length, checks + 1);
    });

    await t.test("a valid trailing slash scan is charged once and forwarded to the canonical path", async () => {
      const before = await state();
      const checks = siteverifyCalls.length;
      const admittedSlash = await mf!.dispatchFetch("https://scanner.invalid/api/v3/scan/?source=slash", {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.23" },
        body: JSON.stringify({ url: "https://example.org/", comparisons: [], turnstileToken: "token-slash" })
      });
      assert.equal(admittedSlash.status, 200);
      await admittedSlash.text();
      const afterSlashCharge = Date.now();
      const finalState = await state();
      assert.deepEqual(finalState.forwarded, [...before.forwarded, "/api/v3/scan"]);
      // A charge also retires the previous minute. A prior row may have
      // expired only if the observed interval crossed that boundary.
      const charges = [...finalState.clientMinuteCharges].sort((a, b) => a - b);
      const retained = [...before.clientMinuteCharges, 1].sort((a, b) => a - b);
      if (Math.floor(beforeFirstCharge / 60_000) === Math.floor(afterSlashCharge / 60_000)) {
        assert.deepEqual(charges, retained);
      } else {
        assert.ok(["1", retained.join(",")].includes(charges.join(",")), "wrong charges across a minute boundary");
      }
      assert.equal(siteverifyCalls.length, checks + 1);
    });

    const intent = { origin:"https://example.org", version:"sbl-online/1", requestId:"1".repeat(32),
      authorized:true, choices:true, markers:true, turnstileToken:"intended-for-the-edge" };
    const investigate = (input: unknown, route = "/api/v3/investigate", extra = {}) =>
      mf!.dispatchFetch("https://scanner.invalid"+route,{
        method:"POST", body:JSON.stringify(input),
        headers:{"content-type":"application/json","cf-connecting-ip":"203.0.113.92",
          "x-sbl-investigation-admitted":"spoofed","x-sbl-investigation-build":"2".repeat(40),
          "cf-turnstile-response":"unused","cookie":"private=1",...extra}
      });

    await t.test("investigation preflights and refusals cost no challenge", async () => {
      const before = await state();
      const checks = siteverifyCalls.length;
      const preflight = await mf!.dispatchFetch("https://scanner.invalid/%61pi/v3/investigate/",{
        method:"OPTIONS",headers:{origin:"https://sitebehavior.org"}
      });
      assert.equal(preflight.status,204);
      assert.equal(preflight.headers.get("access-control-allow-origin"),"https://sitebehavior.org");
      assert.equal((await investigate({...intent,authorized:false})).status,400);
      assert.equal((await investigate({...intent,selector:"button"})).status,400);
      assert.equal((await investigate({...intent,origin:"https://example.org/account"})).status,400);
      assert.equal((await investigate(intent,"/api/v3/investigate?query=value")).status,400);
      assert.equal((await investigate(intent,"/api/v3/scan")).status,400);
      assert.equal((await investigate(intent,undefined,{"x-harness-operator-key":"1"})).status,401);
      assert.deepEqual(await state(), before);
      assert.equal(siteverifyCalls.length, checks);
    });

    await t.test("aliases and repeated starts share the same investigation quota", async () => {
      const before = await state();
      const checks = siteverifyCalls.length;
      const visit = await investigate(intent,"/%61pi/v3/investigate/");
      assert.equal(visit.status,200);
      assert.deepEqual(await visit.json(),{path:"/api/v3/investigate",marker:"sbl-online/1",build:null,noSecrets:true});
      assert.equal(siteverifyCalls.length, checks + 1);
      const limited = await investigate(intent);
      assert.equal(limited.status,429);
      assert.ok(Number(limited.headers.get("retry-after"))>0);
      assert.equal(siteverifyCalls.length, checks + 1, "quota refusal must precede Siteverify");
      assert.deepEqual((await state()).forwarded, [...before.forwarded, "/api/v3/investigate"]);
    });

    await t.test("an empty body token falls back to the challenge header", async () => {
      const checks = siteverifyCalls.length;
      const headerVisit = await investigate({ ...intent, turnstileToken: " " }, undefined, {
        "cf-connecting-ip": "203.0.113.93", "cf-turnstile-response": "header-fallback"
      });
      assert.equal(headerVisit.status, 200);
      assert.match(siteverifyCalls.at(-1)!, /header-fallback/);
      await headerVisit.text();
      assert.equal(siteverifyCalls.length, checks + 1);
    });

    const marker = "x-sbl-investigation-refused-before-start";

    await t.test("an explicit refusal before start refunds the allowance", async () => {
      for (const operator of [false, true]) {
        const extra = {
          "cf-connecting-ip": operator ? "203.0.113.119" : "203.0.113.118",
          ...(operator ? { "x-harness-operator-key": "1", authorization: "Bearer " + operatorKey } : {})
        };
        const busy = await investigate({ ...intent, origin: "https://occupied.example.org" }, undefined, extra);
        assert.equal(busy.status, 503);
        assert.equal(busy.headers.get(marker), null);
        assert.equal(busy.headers.get("retry-after"), "30");
        await busy.text();
        const retry = await investigate(intent, undefined, extra);
        assert.equal(retry.status, 200, "busy scanner did not consume a start");
        await retry.text();
        assert.equal((await investigate(intent, undefined, extra)).status, 429);
      }
    });

    await t.test("an uncertain 503 retains the start charge", async () => {
      const spoof = { "cf-connecting-ip": "203.0.113.120", [marker]: "scanner-busy" };
      const uncertain = await investigate({ ...intent, origin: "https://uncertain.example.org" }, undefined, spoof);
      assert.equal(uncertain.status, 503);
      assert.equal(uncertain.headers.get(marker), null);
      await uncertain.text();
      assert.equal((await investigate(intent, undefined, spoof)).status, 429);
    });

    await t.test("fallback routing strips client admission markers", async () => {
      const rejected = await investigate({}, "/__harness/fallback");
      assert.equal(rejected.status, 405);
      assert.equal(rejected.headers.get("allow"), "GET, HEAD, OPTIONS");
      const fallback = await mf!.dispatchFetch("https://scanner.invalid/__harness/fallback", {
        headers: { "x-sbl-investigation-admitted": "spoofed", "x-sbl-investigation-build": "2".repeat(40) }
      });
      assert.equal(fallback.status, 200);
      const payload = await fallback.json() as { marker: string | null; build: string | null };
      assert.equal(payload.marker, null);
      assert.equal(payload.build, null);
    });

    const keyUrl = "https://scanner.invalid" + KEY_PATH;
    const publicKey = async () => {
      const result = await mf!.dispatchFetch(keyUrl);
      assert.equal(result.status, 200);
      const value = await result.json() as { publicKey: string; sha256: string };
      assert.deepEqual(Object.keys(value).sort(), ["algorithm", "publicKey", "sha256"]);
      assert.equal(keyFingerprint(value.publicKey), value.sha256);
      return value;
    };

    await t.test("the signing key is stable and the public endpoint is read-only", async () => {
      const keys = await Promise.all([publicKey(), publicKey(), publicKey()]);
      assert.equal(new Set(keys.map(k => k.publicKey)).size, 1);
      for (const origin of ["https://sitebehavior.org", "https://other.invalid", "null"]) {
        const response = await mf!.dispatchFetch(keyUrl, { method: "HEAD", headers: { origin } });
        assert.equal(response.status, 200);
        assert.equal(response.headers.get("access-control-allow-origin"), origin === "https://sitebehavior.org" ? origin : null);
        assert.match(response.headers.get("vary") ?? "", /origin/i);
        assert.equal(await response.text(), "");
      }
      assert.notEqual((await mf!.dispatchFetch(keyUrl + "?site=x")).status, 200);
      assert.notEqual((await mf!.dispatchFetch(keyUrl, { method: "POST", body: "no signing oracle" })).status, 200);
    });

    const { turnstileToken, ...fields } = intent;
    const live = readIntent({ ...fields, version: ONLINE_VERSION, repeat: true });
    const signing = async () => {
      const state = await mf!.dispatchFetch("https://scanner.invalid/__harness/signing");
      return await state.json() as { claims: number; studies: number };
    };

    await t.test("a scanner that refuses a different build restores the start without issuing a receipt", async () => {
      const before = await signing();
      const headers = { "cf-connecting-ip": "203.0.113.121" };
      const mismatch = await investigate({ ...live, origin: "https://rolling.example.org", turnstileToken }, undefined, headers);
      assert.equal(mismatch.status, 503);
      assert.equal(mismatch.headers.get(marker), null);
      assert.equal(mismatch.headers.get("retry-after"), "30");
      await mismatch.arrayBuffer();
      assert.deepEqual(await signing(), before);
      const retry = await investigate({ ...live, turnstileToken }, undefined, headers);
      assert.equal(retry.status, 200);
      await retry.arrayBuffer();
      assert.equal((await investigate({ ...live, turnstileToken }, undefined, headers)).status, 429);
    });

    await t.test("a receipt binds the scope, evidence and running build", async () => {
      const before = await signing();
      const signed = await investigate({ ...live, turnstileToken }, undefined, { "cf-connecting-ip": "203.0.113.101" });
      assert.equal(signed.status, 200);
      const data = new Uint8Array(await signed.arrayBuffer());
      const reader = readStream(live, () => {});
      for (const byte of data) reader.onChunk(Uint8Array.of(byte));
      const file = await openDownload(JSON.stringify(reader.finish(data)), live);
      assert.equal(file.evidence.stop, "entry-unavailable");
      assert.equal(file.receipt?.proof.publicKey, (await publicKey()).publicKey);
      assert.equal(file.receipt?.claim.deployment, "1".repeat(40));
      assert.equal(file.receipt?.claim.evidenceSha256, file.sha256);
      assert.ok(!JSON.stringify(file).includes(turnstileToken));
      assert.equal((await signing()).claims, before.claims + 1);
    });

    // A late stream rejection may close workerd's socket before headers or
    // expose a verified prefix. Check signer calls independently of transport.
    for (const [i, variant] of ["mismatch", "different-record", "old-build"].entries()) {
      await t.test(`the ${variant} study cannot produce a signed receipt`, async () => {
        const before = await signing();
        const different = { ...live, origin: `https://${variant}.example.org` };
        const mismatch = await investigate({ ...different, turnstileToken },
          undefined, { "cf-connecting-ip": `203.0.113.${102 + i}` }).catch((error: unknown) => {
            if (!(error instanceof TypeError) || !(error.cause instanceof Error) ||
                !("code" in error.cause) || error.cause.code !== "UND_ERR_SOCKET" ||
                error.cause.message !== "other side closed") throw error;
            return null;
          });
        assert.deepEqual(await signing(), { claims: before.claims, studies: before.studies + 1 });
        if (!mismatch) return;
        assert.equal(mismatch.status, 200);
        let bytes = "";
        const input = mismatch.body!.getReader();
        for (;;) {
          const frame = await input.read().catch(() => null);
          if (!frame || frame.done) break;
          bytes += new TextDecoder().decode(frame.value);
        }
        assert.doesNotMatch(bytes, /"end":|"claim":|"proof":/, variant);
        assert.equal((await signing()).claims, before.claims);
      });
    }

  } finally {
    await mf?.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Admission, cancellation and whole-scan deadlines
// ---------------------------------------------------------------------------

function scanAdmissionFixture(t: TestContext, getV3RuntimeContext: () => Promise<unknown>, save = async () => {},
  overrides: Record<string, unknown> = {}) {
  resetScanLimitStateForTests();
  t.after(resetScanLimitStateForTests);
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_750_000_000_000 });
  const visits: string[] = [];
  const route = loadTsxModule<{ POST(request: Request): Promise<Response> }>("app/api/v3/scan/route.ts", {
    "@/lib/access-control": { assertScanAccess() {} },
    "@/lib/v3/runtime/store-context": {
      getV3RuntimeContext, maybePruneExpiredV3Reports() {},
      async persistFreshReportV3(_: unknown, report: ReturnType<typeof makeSyntheticReportV3>) {
        await save();
        return { report, reportDigest: liveReportDigestV3(report) };
      }
    },
    "@/lib/v3/scanner": {
      async scanSiteV3({ url }: { url: string }) {
        visits.push(url);
        return makeSyntheticReportV3({ scannedAt: new Date().toISOString() });
      }
    },
    ...overrides
  });
  const post = (path: string, signal?: AbortSignal) => route.POST(new Request("https://fixture.example/api/v3/scan", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url: `https://shop.example/${path}` }),
    signal
  }));
  return { post, visits };
}

test("queued and opening callers release only their own places while live callers share setup", async (t) => {
  const ctx = { sharePolicy: { maxAgeDays: 7, maxCount: null }, regionalUpstreams: [] };
  const opening = Promise.withResolvers<typeof ctx>();
  let waiting = 0;
  const { post, visits } = scanAdmissionFixture(t, () => {
    waiting++;
    return opening.promise;
  });
  const first = new AbortController();
  const queued = new AbortController();
  const a = post("opening", first.signal);
  const b = post("live");
  const c = post("queued", queued.signal);
  const d = post("replacement");
  await afterCurrentJob();
  assert.equal(waiting, 2);
  assert.equal(scanLimitStateForTests().queuedScans, 2);
  queued.abort(new Error("private cancellation detail"));
  await afterCurrentJob();
  assert.equal(scanLimitStateForTests().queuedScans, 1);
  first.abort(new Error("private cancellation detail"));
  await afterCurrentJob();
  assert.equal(waiting, 3, "the replacement joined initialization before it completed");
  assert.equal(scanLimitStateForTests().queuedScans, 0);
  assert.equal(scanLimitStateForTests().activeScans, 2);
  assert.deepEqual(visits, []);
  for (const response of await Promise.all([a, c])) {
    assert.equal(response.status, 499);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), { ok: false, error: "The request ended before the scan finished." });
  }
  opening.resolve(ctx);
  assert.deepEqual((await Promise.all([b, d])).map(r => r.status), [200, 200]);
  assert.deepEqual(visits.sort(), ["https://shop.example/live", "https://shop.example/replacement"]);
  assert.equal(scanLimitStateForTests().activeScans, 0);
  // Each of the four attempts is still charged exactly once.
  peekRateLimit("local", Date.now(), RATE_LIMIT_MAX - 4);
  assert.throws(() => peekRateLimit("local", Date.now(), RATE_LIMIT_MAX - 3), /Too many scan requests/);
});

test("a cancelled capacity read releases its slot and observes a late rejection without dispatch", async (t) => {
  const capacity = Promise.withResolvers<boolean>();
  let checking = false;
  const { post, visits } = scanAdmissionFixture(t, async () => ({
    sharePolicy: { maxAgeDays: 7, maxCount: 1 },
    reportIndex: { hasShareCapacity() { checking = true; return capacity.promise; } }
  }));
  const caller = new AbortController();
  const pending = post("capacity", caller.signal);
  await afterCurrentJob();
  assert.ok(checking);
  caller.abort();
  await afterCurrentJob();
  assert.equal(scanLimitStateForTests().activeScans, 0);
  assert.equal((await pending).status, 499);
  capacity.reject(new Error("late capacity read failure"));
  await afterCurrentJob();
  assert.deepEqual(visits, []);
});

test("cancelling during a save leaves the slot with persistence until the write completes", async (t) => {
  const saving = Promise.withResolvers<void>();
  let writes = 0;
  const { post } = scanAdmissionFixture(t, async () => ({
    sharePolicy: { maxAgeDays: 7, maxCount: null }, regionalUpstreams: []
  }), async () => { writes++; await saving.promise; });
  const caller = new AbortController();
  const pending = post("persist", caller.signal);
  await afterCurrentJob();
  assert.equal(writes, 1);
  caller.abort();
  await afterCurrentJob();
  assert.equal(scanLimitStateForTests().activeScans, 1);
  saving.resolve();
  assert.equal((await pending).status, 200);
  assert.equal(scanLimitStateForTests().activeScans, 0);
});

test("an invalid regional result warns about another visit without leaking the reason or retrying", async t => {
  const logged: unknown[] = [];
  t.mock.method(console, "error", (...args: unknown[]) => logged.push(args));
  let sends = 0;
  const { post, visits } = scanAdmissionFixture(t, async () => ({
    sharePolicy: { maxAgeDays: 7, maxCount: null }, regionalUpstreams: []
  }), async () => assert.fail("invalid result persisted"), {
    "@/lib/v3/runtime/worker-dispatch": { async dispatchScanV3() {
      sends++;
      throw new Error("Regional worker returned invalid ScanReportV3: private-reason");
    } }
  });
  const response = await post("regional");
  assert.equal(response.status, 500);
  const body = await response.json();
  assert.match(body.error, /visit may already have run.*new visit/i);
  assert.doesNotMatch(JSON.stringify([body, logged]), /private-reason/);
  assert.equal(sends, 1);
  assert.equal(visits.length, 0);
  assert.equal(scanLimitStateForTests().activeScans, 0);
});

test("an unconfirmed save reports the visit and the risk of another without exposing storage details", async (t) => {
  const logs: string[] = [];
  t.mock.method(console, "error", (...args: unknown[]) => {
    logs.push(args.map(value => value instanceof Error ? value.message : JSON.stringify(value)).join(" "));
  });
  const { post, visits } = scanAdmissionFixture(t, async () => ({
    sharePolicy: { maxAgeDays: 7, maxCount: null }, regionalUpstreams: []
  }), async () => {
    throw Object.assign(new Error("lost reply for private-object-key"), { code: "private-object-key" });
  });
  const response = await post("uncertain");
  assert.equal(response.status, 500);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("retry-after"), null);
  const body = await response.json();
  assert.equal(body.ok, false);
  assert.match(body.error, /visit ran.*could not confirm whether the report was saved.*new visit/i);
  assert.doesNotMatch(JSON.stringify([body, logs]), /private-object-key/);
  assert.equal(visits.length, 1);
  assert.equal(scanLimitStateForTests().activeScans, 0);
});

test("capacity notices distinguish a refusal before dispatch from losing the last slot after the visit", async (t) => {
  let available = false;
  const { post, visits } = scanAdmissionFixture(t, async () => ({
    sharePolicy: { maxAgeDays: 7, maxCount: 1 }, regionalUpstreams: [],
    reportIndex: { hasShareCapacity: async () => available }
  }), async () => { throw new V3ShareCapacityError(); });
  const early = await post("full");
  assert.equal(early.status, 503);
  assert.equal(early.headers.get("retry-after"), null);
  assert.doesNotMatch((await early.json()).error, /visit ran/i);
  assert.equal(visits.length, 0);
  available = true;
  const late = await post("race");
  assert.equal(late.status, 503);
  assert.equal(late.headers.get("retry-after"), null);
  assert.match((await late.json()).error, /visit ran.*saved report limit.*new visit/i);
  assert.equal(visits.length, 1);
});

test("preflight skips DNS after cancellation and interrupts an outstanding lookup on abort or deadline", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const verify = urlSafety.assertPublicHttpUrl;
  const dns = Promise.withResolvers<never>();
  let lookups = 0;
  t.mock.method(urlSafety, "assertPublicHttpUrl", (url: URL, options: urlSafety.PublicUrlVerificationOptions) =>
    verify(url, { ...options, lookup: () => { lookups++; return dns.promise; } }));
  const scan = (signal?: AbortSignal) => scanSiteV3({ url: "https://fixture.example/" }, { signal, scanDeadlineMs: 100 });
  const caller = new AbortController();
  const pending = assert.rejects(scan(caller.signal), /caller gone/);
  await afterCurrentJob();
  assert.equal(lookups, 1);
  caller.abort(new Error("caller gone"));
  await pending;
  await assert.rejects(scan(caller.signal), /caller gone/);
  assert.equal(lookups, 1);
  const deadline = assert.rejects(scan(), error => toPublicError(error).status === 504);
  await afterCurrentJob();
  assert.equal(lookups, 2);
  t.mock.timers.tick(100);
  await deadline;
  dns.reject(new Error("late resolver failure"));
  await afterCurrentJob();
});

/**
 * A browser whose context creation fails some time later with the error
 * Playwright gives once the scan has closed things down. No Chromium starts:
 * the scan reaches the browser through the fixture escape hatch and runs no
 * proxy, Shields engine or URL check.
 */
function lateFailingBrowser(failAfterMs: number): Browser {
  return {
    newContext: () =>
      new Promise((_resolve, reject) => {
        setTimeout(
          () => reject(new Error("browser.newContext: Target page, context or browser has been closed")),
          failAfterMs
        );
      })
  } as unknown as Browser;
}

async function scanFailure(options: { scanDeadlineMs: number; failAfterMs: number; signal?: AbortSignal }) {
  try {
    await scanSiteV3(
      { url: "http://127.0.0.1:9/" },
      {
        browser: lateFailingBrowser(options.failAfterMs),
        adblockEngine: null,
        allowLoopbackFixture: true,
        scanDeadlineMs: options.scanDeadlineMs,
        signal: options.signal
      }
    );
  } catch (error) {
    return error;
  }
  assert.fail("the scan was expected to fail");
}

test("a scan cut by the whole-scan deadline fails with the timeout, not a generic error", async () => {
  // The deadline aborts every arm, and each then fails with its own error. That
  // error used to reach the route, which answered a generic 500.
  const error = await scanFailure({ scanDeadlineMs: 5, failAfterMs: 50 });
  assert.deepEqual(toPublicError(error), { message: "The scan timed out. A visit may already have run. Starting again makes a new visit.", status: 504 });
});

test("a failure before the deadline, or after the caller's own abort, keeps its own error", async () => {
  const ordinary = await scanFailure({ scanDeadlineMs: 60_000, failAfterMs: 5 });
  assert.match(String((ordinary as Error).message), /Target page, context or browser has been closed/);
  assert.equal(toPublicError(ordinary).status, 500);

  // A client that went away is not told its scan timed out, even when the
  // deadline also fires before the arms give up; stalled context creation now
  // aborts promptly instead of waiting for browser.newContext to settle.
  const caller = new AbortController();
  setTimeout(() => caller.abort(new Error("client disconnected")), 2);
  const aborted = await scanFailure({ scanDeadlineMs: 10, failAfterMs: 50, signal: caller.signal });
  assert.match(String((aborted as Error).message), /Scan arm aborted by caller/);
  assert.equal(toPublicError(aborted).status, 500);
});

test("the scanner reads the arm deadline default from its own module", async () => {
  assert.equal(V3_ARM_DEADLINE_MS, 45_000);
  const scanner = await readFile("lib/v3/scanner/index.ts", "utf8");
  assert.match(scanner, /import \{ V3_ARM_DEADLINE_MS \} from "\.\/arm-deadline";/);
  assert.match(scanner, /deps\.armDeadlineMs \?\? V3_ARM_DEADLINE_MS/);
  assert.doesNotMatch(scanner, /45_?000/);
  const armRunner = await readFile("lib/v3/scanner/run-arm.ts", "utf8");
  assert.match(armRunner, /import \{ V3_ARM_DEADLINE_MS \} from "\.\/arm-deadline";/);
  assert.match(armRunner, /options\.armDeadlineMs \?\? V3_ARM_DEADLINE_MS/);
  assert.doesNotMatch(armRunner, /45_?000/);
});

// ---------------------------------------------------------------------------
// Shared browser concurrency, recovery, cancellation, and ownership
// ---------------------------------------------------------------------------

type MockSharedBrowser = Browser & {
  readonly id: number;
  readonly closeCount: () => number;
  disconnect: (emitEvent?: boolean) => void;
};

function createMockSharedBrowser(options: {
  id: number;
  initiallyConnected?: boolean;
  onNewContext: (browser: MockSharedBrowser) => Promise<BrowserContext>;
}): MockSharedBrowser {
  let connected = options.initiallyConnected ?? true;
  let closes = 0;
  const disconnectListeners: Array<() => void> = [];
  const mock: MockSharedBrowser = {
    id: options.id,
    closeCount: () => closes,
    disconnect(emitEvent = false) {
      connected = false;
      if (emitEvent) {
        const listeners = disconnectListeners.splice(0);
        for (const fn of listeners) fn();
      }
    },
    isConnected: () => connected,
    once(event: string, listener: () => void) {
      if (event === "disconnected") disconnectListeners.push(listener);
      return mock;
    },
    version: () => `159.0-mock-${options.id}`,
    newContext: () => options.onNewContext(mock),
    close: async () => {
      closes += 1;
      connected = false;
    }
  } as unknown as MockSharedBrowser;
  return mock;
}

const fixtureScan = (options: {
  browser?: Browser;
  signal?: AbortSignal;
  scanDeadlineMs?: number;
  armDeadlineMs?: number;
  disableBrowserRetry?: boolean;
} = {}) =>
  scanSiteV3({ url: "http://127.0.0.1:9/" }, { adblockEngine: null, allowLoopbackFixture: true, ...options });

test("the scanner and online investigation launch Chromium with direct WebRTC UDP disabled", async t => {
  await closeSharedBrowserV3();
  t.after(() => closeSharedBrowserV3());
  t.mock.method(urlSafety, "assertPublicHttpUrl", async () => {});
  t.mock.method(exitCheck, "checkExit", async () => undefined);
  const launch = t.mock.method(chromium, "launch", async () => { throw new Error("fixture launch stopped"); });
  for (const run of [
    () => fixtureScan({ disableBrowserRetry: true }),
    () => runInvestigation(fixtureIntent, new AbortController().signal, () => {}, () => {})
  ]) {
    launch.mock.resetCalls();
    await assert.rejects(run(), /fixture launch stopped/);
    assert.equal(launch.mock.callCount(), 1);
    assert.ok(launch.mock.calls[0].arguments[0]?.args?.includes("--force-webrtc-ip-handling-policy=disable_non_proxied_udp"));
  }
});

async function mockSharedLaunch(t: TestContext, launch: (id: number) => Promise<Browser>) {
  await closeSharedBrowserV3();
  let launches = 0;
  t.mock.method(chromium, "launch", () => launch(++launches));
  t.after(() => closeSharedBrowserV3());
  return () => launches;
}

for (const disconnectAt of ["acquisition", "mid-scan"] as const) {
  test(`simultaneous disconnects during ${disconnectAt} share one replacement, closed once`, async (t) => {
    const launched: MockSharedBrowser[] = [];
    const usedIds: number[] = [];
    const firstFailure = Promise.withResolvers<never>();
    const replacementStarted = Promise.withResolvers<void>();
    const releaseReplacement = Promise.withResolvers<void>();
    const launches = await mockSharedLaunch(t, async (id) => {
      if (id === 2) {
        replacementStarted.resolve();
        await releaseReplacement.promise;
      }
      const browser = createMockSharedBrowser({
        id,
        initiallyConnected: id !== 1 || disconnectAt !== "acquisition",
        onNewContext: (b) => {
          usedIds.push(b.id);
          if (b.id === 1) {
            if (usedIds.length === 2) {
              // Both callers observed the old browser. Delay its disconnect
              // event until the replacement is running.
              b.disconnect(false);
              firstFailure.reject(new Error("disconnected mid-scan"));
            }
            return firstFailure.promise;
          }
          return Promise.reject(new Error(`stopped-on-browser-${b.id}`));
        }
      });
      launched.push(browser);
      return browser;
    });

    const scans = Promise.all([1, 2].map(() => assert.rejects(fixtureScan(), /stopped-on-browser-2/)));
    await replacementStarted.promise;
    releaseReplacement.resolve();
    await scans;
    launched[0].disconnect(true);
    await assert.rejects(fixtureScan(), /stopped-on-browser-2/);
    assert.equal(launches(), 2);
    assert.deepEqual(usedIds, disconnectAt === "acquisition" ? [2, 2, 2] : [1, 1, 2, 2, 2]);
    await closeSharedBrowserV3();
    assert.ok(launched.every((b) => !b.isConnected()));
    assert.equal(launched[1].closeCount(), 1);
  });
}

test("a study visit keeps its first browser failure while the next ordinary scan still retries once", async (t) => {
  const visits: number[] = [];
  const launches = await mockSharedLaunch(t, async (id) => createMockSharedBrowser({
    id,
    onNewContext: async (browser) => ({
      addInitScript: async () => {},
      newPage: async () => {
        visits.push(id);
        browser.disconnect(true);
        throw new Error(`lost browser ${id}`);
      },
      close: async () => {}
    } as unknown as BrowserContext)
  }));
  await assert.rejects(fixtureScan({ disableBrowserRetry: true }), /lost browser 1/);
  assert.equal(launches(), 1);
  assert.deepEqual(visits, [1]);

  await assert.rejects(fixtureScan(), /lost browser 3/);
  assert.equal(launches(), 3);
  assert.deepEqual(visits, [1, 2, 3]);
});

for (const outcome of ["recovery", "second disconnect", "caller cancellation"] as const) {
  test(`a disconnected multi-arm scan waits for siblings and replays at most once: ${outcome}`, async (t) => {
    const disconnected = Promise.withResolvers<void>();
    const finishSibling = Promise.withResolvers<void>();
    const caller = new AbortController();
    let now = Date.now();
    t.mock.method(Date, "now", () => now);
    const launches = await mockSharedLaunch(t, async (id) => {
      assert.ok(id <= 2, "more than one replay");
      return createMockSharedBrowser({ id, onNewContext: async () => assert.fail("unexpected browser context") });
    });
    const attempts: { browserId: number; armId: string; attempt?: number; launchOrder?: number }[] = [];
    const deadlines = new Set<number>();
    const cacheSizes: number[] = [];
    // Exercise the real batch, browser replacement and report assembly. One
    // arm finished, one is still closing, and a third loses the browser.
    t.mock.method(armRunner, "runScanArmV3", async (options: armRunner.RunArmOptionsV3) => {
      const { armId, conditions, sharedCaches, scanDeadlineAtMs } = options;
      const browser = options.browser as MockSharedBrowser;
      attempts.push({ browserId: browser.id, armId, attempt: options.attempt, launchOrder: options.launchOrder });
      assert.ok(sharedCaches && scanDeadlineAtMs);
      deadlines.add(scanDeadlineAtMs);
      cacheSizes.push(sharedCaches.cnameByHost.size);
      // The first visit seeds the cache regardless of the assigned condition.
      if (options.launchOrder === 1) {
        sharedCaches.cnameByHost.set("shop.example", Promise.resolve({ chain: [], terminated: true }));
      }
      if (browser.id === 1 && armId === "gpc-enabled") await finishSibling.promise;
      if (armId === "consent-accept" && (browser.id === 1 || outcome === "second disconnect")) {
        browser.disconnect(true);
        disconnected.resolve();
        throw new Error(`disconnect during attempt ${browser.id}`);
      }
      const arm = makeSyntheticArmV3({ armId, conditions, label: options.label });
      // The same document loads in every arm. Tag a subrequest to check
      // that the replacement attempt, and only that attempt, survived.
      arm.network[1].url = `https://www.google-analytics.com/attempt-${browser.id}/${armId}`;
      if (conditions.consentMode === "accept-all") {
        arm.consent.mode = "accept-all";
        arm.consent.interaction = { attempted: true, clicked: true, layer: 1, clickedAtMs: 1300 };
        arm.consent.verification.consistency = "verified";
        arm.consent.verification.tcf = {
          present: true, gdprApplies: true, eventStatus: "useractioncomplete", state: "granted"
        };
      }
      return { arm, sentinelsUsed: [] };
    });
    const scan = scanSiteV3(
      { url: "http://127.0.0.1:9/", comparisons: ["gpc", "consent-accept"] },
      { allowLoopbackFixture: true, adblockEngine: null, signal: caller.signal }
    );
    await Promise.race([disconnected.promise, scan]);
    await afterCurrentJob();
    assert.equal(launches(), 1, "replacement started during sibling cleanup");
    now += 1_000;
    if (outcome === "caller cancellation") caller.abort();
    finishSibling.resolve();
    if (outcome === "recovery") {
      const report = await scan;
      assert.equal(report.provenance.engineVersions.chromium, "159.0-mock-2");
      const arms = [report.leadArm, ...report.comparisonArms];
      assert.deepEqual(arms.map((arm) => arm.network[1].url), [
        "https://www.google-analytics.com/attempt-2/baseline",
        "https://www.google-analytics.com/attempt-2/gpc-enabled",
        "https://www.google-analytics.com/attempt-2/consent-accept"
      ]);
      assert.deepEqual(report.comparisons.map((delta) => delta.axis), ["gpc", "consent-accept"]);
    } else {
      await assert.rejects(scan, outcome === "caller cancellation" ? /disconnect during attempt 1/ : /disconnect during attempt 2/);
    }
    const ids = outcome === "caller cancellation" ? [1] : [1, 2];
    assert.equal(launches(), ids.length);
    const order = attempts.slice(0, 3).map(a => a.armId);
    assert.deepEqual(order.toSorted(), ["baseline", "consent-accept", "gpc-enabled"]);
    assert.deepEqual(attempts, ids.flatMap(id => order.map((armId, index) => ({
      browserId: id, armId, attempt: id, launchOrder: index + 1
    }))), "a replacement must replay every visit once in the original assignment");
    assert.equal(deadlines.size, 1, "recovery reset the deadline");
    assert.deepEqual(cacheSizes, ids.flatMap(() => [0, 1, 1]), "cache sharing crossed attempt boundaries");
  });
}

test("shared browser acquisition retries are bounded when replacements remain disconnected", async (t) => {
  const launches = await mockSharedLaunch(t, async (id) => createMockSharedBrowser({
    id, initiallyConnected: false,
    onNewContext: async () => assert.fail("a disconnected browser was used")
  }));
  await assert.rejects(fixtureScan(), /Shared Chromium browser disconnected during acquisition/);
  assert.equal(launches(), 2);
  await assert.rejects(fixtureScan({ disableBrowserRetry: true }), /Shared Chromium browser disconnected during acquisition/);
  assert.equal(launches(), 3, "the study may launch only one browser even when it disconnects before the first page");
});

test("a rejected launch fails both waiters and leaves the next shared browser acquisition usable", async (t) => {
  const launch = Promise.withResolvers<Browser>();
  const started = Promise.withResolvers<void>();
  const launches = await mockSharedLaunch(t, async (id) => {
    if (id === 1) {
      started.resolve();
      return launch.promise;
    }
    return createMockSharedBrowser({ id, onNewContext: async () => { throw new Error("fresh browser"); } });
  });
  const first = assert.rejects(fixtureScan(), /launch failed/);
  await started.promise;
  const sibling = assert.rejects(fixtureScan(), /launch failed/);
  launch.reject(new Error("launch failed"));
  await Promise.all([first, sibling]);
  await assert.rejects(fixtureScan(), /fresh browser/);
  assert.equal(launches(), 2);
});

test("caller abort during shared browser acquisition leaves a sibling's launch intact", async (t) => {
  const launch = Promise.withResolvers<Browser>();
  const started = Promise.withResolvers<void>();
  let contexts = 0;
  const launches = await mockSharedLaunch(t, async () => {
    started.resolve();
    return launch.promise;
  });
  const caller = new AbortController();
  const first = assert.rejects(fixtureScan({ signal: caller.signal }), /caller cancelled/);
  await started.promise;
  const sibling = assert.rejects(fixtureScan(), /sibling reached context/);
  caller.abort(new Error("caller cancelled"));
  await first;
  const browser = createMockSharedBrowser({
    id: 1,
    onNewContext: async () => {
      contexts++;
      throw new Error("sibling reached context");
    }
  });
  launch.resolve(browser);
  await sibling;
  assert.equal(contexts, 1);
  assert.equal(launches(), 1);
  await closeSharedBrowserV3();
  assert.equal(browser.closeCount(), 1);
});

test("concurrent shutdowns await the late browser once and leave the next launch intact", async (t) => {
  const launch = Promise.withResolvers<Browser>();
  const started = Promise.withResolvers<void>();
  const late = createMockSharedBrowser({ id: 1, onNewContext: async () => assert.fail("retired launch was used") });
  const next = createMockSharedBrowser({ id: 2, onNewContext: async () => { throw new Error("next browser"); } });
  const launches = await mockSharedLaunch(t, async (id) => {
    if (id !== 1) return next;
    started.resolve();
    return launch.promise;
  });
  const caller = new AbortController();
  const cancelled = assert.rejects(fixtureScan({ signal: caller.signal }), /caller gone/);
  await started.promise;
  caller.abort(new Error("caller gone"));
  await cancelled;
  let completions = 0;
  const closing = Promise.all([closeSharedBrowserV3(), closeSharedBrowserV3()].map(async (close) => {
    await close;
    completions++;
  }));
  await assert.rejects(fixtureScan(), /next browser/);
  assert.equal(completions, 0);
  launch.resolve(late);
  await closing;
  assert.equal(late.closeCount(), 1);
  assert.equal(next.closeCount(), 0);
  await assert.rejects(fixtureScan(), /next browser/);
  assert.equal(launches(), 2);
  await closeSharedBrowserV3();
  assert.equal(next.closeCount(), 1);
});

for (const stage of ["URL validation", "proxy startup"] as const) {
  test(`shutdown during ${stage} prevents a stale scan from launching a browser`, async (t) => {
    const started = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const pause = async () => {
      started.resolve();
      await resume.promise;
    };
    const launches = await mockSharedLaunch(t, async () => assert.fail("stale browser launch"));
    t.mock.method(urlSafety, "assertPublicHttpUrl", async () => {
      if (stage === "URL validation") await pause();
    });
    let proxies = 0;
    let closes = 0;
    t.mock.method(proxyModule, "startPublicScanProxy", async () => {
      proxies++;
      if (stage === "proxy startup") await pause();
      return { close: async () => { closes++; } };
    });
    const scan = assert.rejects(
      scanSiteV3({ url: "https://fixture.example/" }, { adblockEngine: null }),
      /Shared Chromium browser was closed/
    );
    await started.promise;
    await closeSharedBrowserV3();
    // An interrupted proxy launch can resolve after the scan has already
    // finished. Its late continuation still owes us exactly one close.
    if (stage === "proxy startup") await scan;
    resume.resolve();
    await scan;
    await afterCurrentJob();
    assert.equal(launches(), 0);
    assert.equal(proxies, stage === "proxy startup" ? 1 : 0);
    assert.equal(closes, proxies);
  });
}

test("explicit shutdown during a shared scan cannot launch a recovery browser", async (t) => {
  const started = Promise.withResolvers<void>();
  const context = Promise.withResolvers<never>();
  const launches = await mockSharedLaunch(t, async (id) => createMockSharedBrowser({
    id,
    onNewContext: () => {
      started.resolve();
      return context.promise;
    }
  }));
  const scan = assert.rejects(fixtureScan(), /Scan arm aborted|context closed/);
  await started.promise;
  await closeSharedBrowserV3();
  context.reject(new Error("context closed"));
  await scan;
  assert.equal(launches(), 1);
});

test("a shared browser scan deadline interrupts a pending context before a late disconnect", async (t) => {
  const started = Promise.withResolvers<void>();
  const context = Promise.withResolvers<never>();
  const browser = createMockSharedBrowser({
    id: 1,
    onNewContext: () => {
      started.resolve();
      return context.promise;
    }
  });
  const launches = await mockSharedLaunch(t, async () => browser);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const scan = assert.rejects(fixtureScan({ scanDeadlineMs: 10 }), (err) => {
    assert.deepEqual(toPublicError(err), { message: "The scan timed out. A visit may already have run. Starting again makes a new visit.", status: 504 });
    return true;
  });
  await started.promise;
  t.mock.timers.tick(10);
  await scan;
  browser.disconnect(false);
  context.reject(new Error("late disconnect"));
  await afterCurrentJob();
  assert.equal(launches(), 1);
});

test("an expired scan may not relaunch a disconnected browser while its deadline callback is pending", async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const launches = await mockSharedLaunch(t, async (id) => createMockSharedBrowser({
    id,
    onNewContext: async (browser) => {
      now += 60_000;
      browser.disconnect(true);
      throw new Error("disconnected at deadline");
    }
  }));
  await assert.rejects(fixtureScan({ scanDeadlineMs: 60_000 }), (err) => {
    assert.deepEqual(toPublicError(err), { message: "The scan timed out. A visit may already have run. Starting again makes a new visit.", status: 504 });
    return true;
  });
  assert.equal(launches(), 1);
});

test("a caller abort inside newContext observes a late rejection without relaunching", async (t) => {
  const caller = new AbortController();
  const launches = await mockSharedLaunch(t, async (id) => createMockSharedBrowser({
    id,
    onNewContext: async (browser) => {
      caller.abort(new Error("caller disconnected mid-scan"));
      browser.disconnect(false);
      throw new Error("browser disconnected after caller abort");
    }
  }));
  await assert.rejects(fixtureScan({ signal: caller.signal }), /Scan arm aborted by caller/);
  await afterCurrentJob();
  assert.equal(launches(), 1);
});

for (const stop of ["arm deadline", "scan deadline", "caller abort"] as const) {
  test(`a pending newPage does not outlive context teardown on ${stop}`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
    const caller = new AbortController();
    const page = Promise.withResolvers<{ on(): void; goto(): void }>();
    const closed = Promise.withResolvers<void>();
    const calls: string[] = [];
    const context = {
      addInitScript: async () => {},
      newPage() { calls.push("newPage"); return page.promise; },
      close() { calls.push("close"); return closed.promise; }
    } as unknown as BrowserContext;
    const browser = createMockSharedBrowser({ id: 1, onNewContext: async () => context });
    const scan = fixtureScan({
      browser, signal: caller.signal, armDeadlineMs: stop === "arm deadline" ? 5 : 20, scanDeadlineMs: 10
    });
    let settled = false;
    const markSettled = () => { settled = true; };
    void scan.then(markSettled, markSettled);
    await afterCurrentJob();
    assert.deepEqual(calls, ["newPage"]);
    if (stop === "caller abort") caller.abort();
    else t.mock.timers.tick(stop === "arm deadline" ? 5 : 10);
    await afterCurrentJob();
    assert.deepEqual(calls, ["newPage", "close"]);
    assert.equal(settled, false, "returned before the context closed");

    // Playwright can finish closing the context without answering newPage.
    // Observe settlement before awaiting the scan so a regression fails promptly.
    closed.resolve();
    await afterCurrentJob();
    assert.equal(settled, true, "the scan still waits for newPage after context close");
    if (stop === "arm deadline") {
      const { leadArm } = await scan;
      assert.equal(leadArm.loadOutcome, "timeout");
      assert.equal(leadArm.httpStatus, null);
      assert.deepEqual(leadArm.network, []);
      assert.deepEqual(leadArm.probes.network, { status: "unavailable", reason: "arm-deadline-exceeded" });
    } else if (stop === "scan deadline") {
      await assert.rejects(scan, (err) => {
        assert.deepEqual(toPublicError(err), { message: "The scan timed out. A visit may already have run. Starting again makes a new visit.", status: 504 });
        return true;
      });
    } else {
      await assert.rejects(scan, /Scan arm aborted by caller/);
    }

    if (stop === "caller abort") {
      page.resolve({ on() { calls.push("observer"); }, goto() { calls.push("navigation"); } });
    } else {
      page.reject(new Error("late newPage rejection"));
    }
    await afterCurrentJob();
    assert.deepEqual(calls, ["newPage", "close"]);
    assert.equal(browser.closeCount(), 0);
  });
}

for (const [stage, stop] of [
  ["first script", "scan deadline"],
  ["second script", "caller abort"],
  ["consent reader", "caller abort"],
  ["GPC script", "arm deadline"],
  ["CDP connection", "scan deadline"],
  ["navigation", "arm deadline"],
  ["navigation", "scan deadline"]
] as const) {
  test(`a stalled ${stage} stops on ${stop} and ignores late settlement`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
    const caller = new AbortController();
    const pending = Promise.withResolvers<void>();
    const calls: string[] = [];
    const step = (name: string) => {
      calls.push(name);
      return stage === name ? pending.promise : Promise.resolve();
    };
    const context = {
      addInitScript: () => step(["first script", "second script", "consent reader", "GPC script"][calls.length]),
      newPage: async () => ({ on() {}, workers: () => [], goto: () => step("navigation") }),
      on() {}, serviceWorkers: () => [],
      newCDPSession: () => step("CDP connection"),
      close: () => step("close")
    } as unknown as BrowserContext;
    const browser = createMockSharedBrowser({ id: 1, onNewContext: async () => context });
    let settled = false;
    const scan = scanSiteV3({ url: "http://127.0.0.1:9/", gpcEnabled: true, shieldsMode: stage === "navigation" ? "off" : "standard" }, {
      browser, signal: caller.signal, allowLoopbackFixture: true,
      adblockEngine: { check: () => false, checkWithMethod: () => false },
      armDeadlineMs: stop === "arm deadline" ? 5 : 20,
      scanDeadlineMs: stop === "arm deadline" ? SCANNER_CLEANUP_TIMEOUT_MS + 10 : 10
    }).then((report) => report.leadArm, (error: Error) => error).finally(() => { settled = true; });
    await afterCurrentJob();
    assert.equal(calls.at(-1), stage);
    const expected = [...calls, "close"];
    if (stop === "caller abort") caller.abort();
    else t.mock.timers.tick(stop === "arm deadline" ? 5 : 10);
    if (stage === "navigation") t.mock.timers.tick(SCANNER_CLEANUP_TIMEOUT_MS);
    await afterCurrentJob();
    assert.deepEqual(calls, expected);
    assert.ok(settled, "a lost Playwright reply held the scan open");
    const result = await scan;
    if (stop === "arm deadline") {
      assert.ok(!(result instanceof Error));
      assert.equal(result.loadOutcome, "timeout");
      assert.equal(result.probes.network.status, "unavailable");
    } else {
      assert.ok(result instanceof Error);
      if (stop === "caller abort") assert.match(result.message, /Scan arm aborted by caller/);
      else assert.equal(toPublicError(result).status, 504);
    }
    if (stop === "caller abort") pending.resolve();
    else pending.reject(new Error("late Playwright failure"));
    await afterCurrentJob();
    assert.deepEqual(calls, expected);
    assert.equal(browser.closeCount(), 0);
  });
}

test("a stuck context close releases its scan slot without closing the caller's browser", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  const closing = Promise.withResolvers<void>();
  let closes = 0;
  const browser = createMockSharedBrowser({
    id: 1,
    onNewContext: async () => ({
      addInitScript: () => new Promise(() => {}),
      close() { closes++; return closing.promise; }
    } as unknown as BrowserContext)
  });
  resetScanLimitStateForTests();
  t.after(resetScanLimitStateForTests);
  const release = await acquireScanSlot();
  const scan = assert.rejects(fixtureScan({ browser, scanDeadlineMs: 10 }).finally(release),
    error => toPublicError(error).status === 504);
  await afterCurrentJob();
  t.mock.timers.tick(10);
  await afterCurrentJob();
  assert.equal(closes, 1);
  assert.equal(scanLimitStateForTests().activeScans, 1, "cleanup must have time to finish");
  t.mock.timers.tick(SCANNER_CLEANUP_TIMEOUT_MS);
  await afterCurrentJob();
  assert.equal(scanLimitStateForTests().activeScans, 0);
  await scan;
  closing.reject(new Error("late close rejection"));
  await afterCurrentJob();
  assert.equal(closes, 1);
  assert.equal(browser.closeCount(), 0);
});

test("a stuck context retires only its shared browser after concurrent users finish", async (t) => {
  const closing = Promise.withResolvers<void>();
  const siblingStarted = Promise.withResolvers<void>();
  const siblingContext = Promise.withResolvers<BrowserContext>();
  let first = true;
  const shared = createMockSharedBrowser({
    id: 1,
    onNewContext: async () => {
      if (!first) { siblingStarted.resolve(); return siblingContext.promise; }
      first = false;
      return {
        addInitScript: () => new Promise(() => {}),
        close: () => closing.promise
      } as unknown as BrowserContext;
    }
  });
  const replacement = createMockSharedBrowser({ id: 2, onNewContext: async () => { throw new Error("fresh browser"); } });
  const launches = await mockSharedLaunch(t, async (id) => id === 1 ? shared : replacement);
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  const scan = assert.rejects(fixtureScan({ scanDeadlineMs: 10 }), error => toPublicError(error).status === 504);
  const sibling = assert.rejects(fixtureScan(), /sibling finished/);
  await siblingStarted.promise;
  await afterCurrentJob();
  t.mock.timers.tick(10);
  await afterCurrentJob();
  t.mock.timers.tick(SCANNER_CLEANUP_TIMEOUT_MS);
  await scan;
  await assert.rejects(fixtureScan(), /fresh browser/);
  assert.equal(shared.closeCount(), 0);
  siblingContext.reject(new Error("sibling finished"));
  await sibling;
  await afterCurrentJob();
  assert.equal(shared.closeCount(), 1);
  closing.resolve();
  await assert.rejects(fixtureScan(), /fresh browser/);
  assert.equal(launches(), 2);
  assert.equal(replacement.closeCount(), 0);
});

test("explicit shutdown waits for a retired browser and closes it only once", async (t) => {
  const caller = new AbortController();
  const siblingStarted = Promise.withResolvers<void>();
  const close = Promise.withResolvers<void>();
  let contexts = 0;
  const shared = createMockSharedBrowser({
    id: 1,
    onNewContext: async () => {
      if (++contexts === 1) {
        return {
          addInitScript: () => new Promise(() => {}),
          close: async () => { throw new Error("failed close"); }
        } as unknown as BrowserContext;
      }
      siblingStarted.resolve();
      return new Promise<BrowserContext>(() => {});
    }
  });
  const closeBrowser = t.mock.method(shared, "close", () => close.promise);
  await mockSharedLaunch(t, async () => shared);
  const first = assert.rejects(fixtureScan({ signal: caller.signal }), /aborted by caller/);
  const sibling = assert.rejects(fixtureScan(), /aborted by caller/);
  await siblingStarted.promise;
  caller.abort();
  await first;
  assert.equal(closeBrowser.mock.callCount(), 0);
  let returned = false;
  const shutdown = closeSharedBrowserV3().then(() => { returned = true; });
  await sibling;
  await afterCurrentJob();
  assert.equal(returned, false);
  assert.equal(closeBrowser.mock.callCount(), 1);
  close.resolve();
  await shutdown;
  await closeSharedBrowserV3();
  assert.equal(closeBrowser.mock.callCount(), 1);
});

test("a whole-scan timeout during context cleanup cannot return a successful partial report", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  const pending = Promise.withResolvers<BrowserContext>();
  const closing = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  const browser = createMockSharedBrowser({ id: 1, onNewContext: () => pending.promise });
  const scan = assert.rejects(fixtureScan({ browser, armDeadlineMs: 5, scanDeadlineMs: 10 }), (err) => {
    assert.deepEqual(toPublicError(err), { message: "The scan timed out. A visit may already have run. Starting again makes a new visit.", status: 504 });
    return true;
  });
  pending.resolve({
    close: async () => {
      closing.resolve();
      await closed.promise;
    }
  } as unknown as BrowserContext);
  // The arm runs out of time at the handoff. Cleanup outlasts the whole scan.
  queueMicrotask(() => t.mock.timers.tick(5));
  await closing.promise;
  t.mock.timers.tick(5);
  closed.resolve();
  await scan;
});

for (const when of ["inside newContext", "at context handoff", "during observer setup"] as const) {
  test(`cancelling ${when} closes the context once and stops setup`, async () => {
    const caller = new AbortController();
    const started = Promise.withResolvers<void>();
    const pending = Promise.withResolvers<BrowserContext>();
    let installs = 0;
    let closes = 0;
    const context = {
      close: async () => { closes++; },
      addInitScript: async () => {
        installs++;
        caller.abort();
        throw new Error("setup interrupted");
      }
    } as unknown as BrowserContext;
    const browser = createMockSharedBrowser({
      id: 1,
      onNewContext: () => {
        started.resolve();
        if (when === "inside newContext") caller.abort();
        return pending.promise;
      }
    });
    const scan = assert.rejects(fixtureScan({ browser, signal: caller.signal }),
      when === "during observer setup" ? /setup interrupted/ : /Scan arm aborted by caller/);
    await started.promise;
    if (when === "inside newContext") await scan;
    pending.resolve(context);
    // Queue the abort behind the promise handler and before its await resumes.
    if (when === "at context handoff") queueMicrotask(() => caller.abort());
    await scan;
    await afterCurrentJob();
    assert.equal(installs, when === "during observer setup" ? 1 : 0);
    assert.equal(closes, 1);
    assert.equal(browser.closeCount(), 0);
  });
}

test("caller-supplied browser disconnects leave the shared browser intact", async (t) => {
  const shared = createMockSharedBrowser({ id: 1, onNewContext: async () => { throw new Error("shared browser"); } });
  const launches = await mockSharedLaunch(t, async () => shared);
  await assert.rejects(fixtureScan(), /shared browser/);
  const browser = createMockSharedBrowser({
    id: 99,
    onNewContext: async (b) => {
      b.disconnect(false);
      throw new Error("caller-owned browser disconnected");
    }
  });
  await assert.rejects(fixtureScan({ browser }), /caller-owned browser disconnected/);
  assert.equal(browser.closeCount(), 0);
  assert.equal(launches(), 1);
  assert.equal(shared.isConnected(), true);
  await closeSharedBrowserV3();
  assert.equal(shared.closeCount(), 1);
});

// ---------------------------------------------------------------------------
// The rate-limit store is marked migrated only after its transaction commits
// ---------------------------------------------------------------------------

const AUTHENTICATED_COST_3: PublicScanRateLimitCharge = {
  scope: "authenticated",
  clientHash: "b".repeat(64),
  cost: 3,
  perMinute: 20,
  perDay: null
};

function rateLimitDatabase() {
  const database = new DatabaseSync(":memory:");
  let schemaReads = 0;
  const sql = durableFixtureSql(database, query => {
    if (query.includes("sqlite_master")) schemaReads++;
  });
  // The Durable Object's transactionSync: synchronous, and a throw rolls back.
  const transactionSync = <T>(operation: () => T): T => {
    database.exec("BEGIN");
    try {
      const result = operation();
      database.exec("COMMIT");
      return result;
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  };
  database.exec(
    "CREATE TABLE authenticated_scan_rate_limits (id INTEGER PRIMARY KEY AUTOINCREMENT, client_hash TEXT NOT NULL, charged_at INTEGER NOT NULL, cost INTEGER NOT NULL CHECK(cost IN (1,2)))"
  );
  return { database, sql, transactionSync, schemaReads: () => schemaReads };
}

const afterCurrentJob = () => new Promise<void>((resolve) => setImmediate(resolve));

test("a migration rolled back with its transaction is run again by the next charge", async () => {
  const { database, sql, transactionSync } = rateLimitDatabase();
  try {
    // The charge migrates the legacy table inside a transaction that then
    // fails, so SQLite restores the old table, check and all. Two charges in
    // that one transaction must not leave the store marked migrated either.
    assert.throws(
      () =>
        transactionSync(() => {
          assert.deepEqual(chargePublicScanRateLimit(sql, AUTHENTICATED_COST_3, 60_000), { allowed: true });
          assert.deepEqual(peekPublicScanRateLimit(sql, AUTHENTICATED_COST_3, 60_001), { allowed: true });
          throw new Error("a later step of the admission refused");
        }),
      /a later step of the admission refused/
    );
    await afterCurrentJob();
    const restored = database
      .prepare("SELECT sql FROM sqlite_master WHERE name = 'authenticated_scan_rate_limits'")
      .get() as { sql: string };
    assert.match(restored.sql, /CHECK\(cost IN \(1,2\)\)/, "the rollback restored the legacy table");

    // Marked early, the store skipped the migration here and the cost-3 row
    // failed the legacy check.
    assert.deepEqual(chargePublicScanRateLimit(sql, AUTHENTICATED_COST_3, 61_000), { allowed: true });
    const migrated = database
      .prepare("SELECT sql FROM sqlite_master WHERE name = 'authenticated_scan_rate_limits'")
      .get() as { sql: string };
    assert.match(migrated.sql, /CHECK\(cost IN \(1,2,3\)\)/);
  } finally {
    database.close();
  }
});

test("a committed migration is remembered, so later charges skip the schema read", async () => {
  const { database, sql, transactionSync, schemaReads } = rateLimitDatabase();
  try {
    transactionSync(() => chargePublicScanRateLimit(sql, AUTHENTICATED_COST_3, 60_000));
    await afterCurrentJob();
    const before = schemaReads();
    transactionSync(() => chargePublicScanRateLimit(sql, { ...AUTHENTICATED_COST_3, cost: 1 }, 60_100));
    assert.equal(schemaReads(), before, "the committed store is not read again");
  } finally {
    database.close();
  }
});

// ---------------------------------------------------------------------------
// The /v3 forms strip the address before it leaves the browser
// ---------------------------------------------------------------------------

test("the /v3 forms send the address by the home form's rule", () => {
  assert.deepEqual(prepareV3FormScanUrl("https://example.com/account?session=abc#token=xyz"), {
    ok: true,
    url: "https://example.com/account"
  });
  assert.deepEqual(prepareV3FormScanUrl("  example.com/path?utm_source=x  "), { ok: true, url: "https://example.com/path" });
  // Credentials are not stripped and sent: the address is not sent at all.
  for (const refused of ["https://user:secret@example.com/", "https://user@example.com/?q=1", "ftp://example.com/", "not a url"]) {
    assert.deepEqual(
      prepareV3FormScanUrl(refused),
      { ok: false, error: "Enter a valid public URL, for example https://example.com. Leave out usernames and passwords." },
      refused
    );
  }
});

test("both v3 entry points mount the explorer and the landing page binds its published counts", async () => {
  for (const page of ["app/v3/page.tsx", "app/v3/explorer/page.tsx"]) {
    const markup = await readFile(page, "utf8");
    assert.match(markup, /<CorpusExplorerV3 approvedUse=\{REPORT_USE_PARAGRAPH\}(?: published=\{\{[^{}]*\}\}| searchOnly) \/>/, page);
    assert.equal(markup.includes(" searchOnly />"), page === "app/v3/explorer/page.tsx");
    if (page === "app/v3/page.tsx") {
      assert.match(markup, /version: sample.scannerVersion, baselines: sample.baselines, attempted: sample.selection\?.attempted, partial: network.reported.partial/);
    }
  }
});

test("the v3 scan route keeps refusing an address with credentials before any browser work", async () => {
  const untouchable = new Proxy({}, {
    get() {
      throw new Error("the browser was reached");
    }
  }) as unknown as Browser;
  for (const url of ["https://user:secret@example.com/", "http://user:secret@localhost:8080/"]) {
    let failure: unknown = null;
    try {
      await scanSiteV3({ url }, { browser: untouchable, adblockEngine: null, allowTargetLoopback: true });
    } catch (error) {
      failure = error;
    }
    assert.deepEqual(toPublicError(failure), {
      message: "Credentials in URLs are not supported.",
      status: 400,
      cause: "invalid-url"
    }, url);
  }
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function responseServer(body: string): http.Server {
  return http.createServer((_request, response) => {
    response.setHeader("Content-Length", Buffer.byteLength(body));
    response.setHeader("Connection", "close");
    response.end(body);
  });
}

async function listen(server: net.Server, host: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, host, () => {
      server.off("error", reject);
      resolve();
    });
  });
}

function portOf(server: net.Server): number {
  return (server.address() as AddressInfo).port;
}

async function closeServer(server: http.Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

async function proxyGet(proxyServer: string, targetUrl: string): Promise<string> {
  const proxy = new URL(proxyServer);
  const target = new URL(targetUrl);
  return new Promise((resolve, reject) => {
    const request = http.request(
      { host: proxy.hostname, port: Number(proxy.port), method: "GET", path: target.toString(), headers: { Host: target.host } },
      (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => {
          body += chunk;
        });
        response.on("end", () => resolve(body));
        response.on("error", reject);
      }
    );
    request.on("error", reject);
    request.end();
  });
}

async function openTunnel(proxyServer: string, authority: string): Promise<net.Socket> {
  const proxy = new URL(proxyServer);
  const socket = net.connect({ host: proxy.hostname, port: Number(proxy.port) });
  socket.on("error", () => {});
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", () => socket.write([`CONNECT ${authority} HTTP/1.1`, `Host: ${authority}`, "", ""].join("\r\n")));
    socket.once("data", (chunk: Buffer) => {
      const statusLine = chunk.toString("latin1").split("\r\n")[0];
      if (statusLine.startsWith("HTTP/1.1 200 ")) resolve();
      else reject(new Error(`Tunnel refused: ${statusLine}`));
    });
    socket.once("close", () => reject(new Error("Tunnel closed before a status line.")));
  });
  return socket;
}

test("a projection failure identifies the completed visit, creates no link and logs no exception fields", async t => {
  const logs: unknown[] = [];
  t.mock.method(console, "error", (...args: unknown[]) => { logs.push(args); });
  let saves = 0;
  const { post, visits } = scanAdmissionFixture(t, async () => ({
    sharePolicy: { maxAgeDays: 7, maxCount: null }, regionalUpstreams: []
  }), async () => { saves++; }, {
    "@/lib/v3/public-report": { toPublicScanReportV3() {
      throw Object.assign(new Error("private-content"), { name: "private-name", code: "private-code" });
    } }
  });
  const response = await post("recorded");
  assert.equal(response.status, 500);
  const body = await response.json() as { error: string };
  assert.match(body.error, /visit ran.*No link.*new visit/i);
  assert.doesNotMatch(JSON.stringify([body, logs]), /private-/);
  assert.equal(saves, 0);
  assert.equal(visits.length, 1);
  assert.equal(scanLimitStateForTests().activeScans, 0);
});

test("unexpected setup errors do not leak error names, codes or payloads", async t => {
  const logs: unknown[] = [];
  t.mock.method(console, "error", (...args: unknown[]) => { logs.push(args); });
  const { post, visits } = scanAdmissionFixture(t, async () => {
    throw Object.assign(new Error("private-content"), { name: "private-name", code: "private-code" });
  });
  const response = await post("setup");
  assert.equal(response.status, 500);
  const body = await response.text();
  assert.doesNotMatch(JSON.stringify([body, logs]), /private-|visit ran/i);
  assert.match(JSON.stringify(logs), /context/);
  assert.deepEqual(visits, []);
});

test("signed investigations check Worker and scanner builds before taking a slot or charging", async t => {
  const previous = process.env.SITE_BEHAVIOR_LAB_SCANNER_EGRESS;
  process.env.SITE_BEHAVIOR_LAB_SCANNER_EGRESS = "cloudflare-containers";
  t.after(() => {
    if (previous === undefined) delete process.env.SITE_BEHAVIOR_LAB_SCANNER_EGRESS;
    else process.env.SITE_BEHAVIOR_LAB_SCANNER_EGRESS = previous;
  });
  const commit = "1".repeat(40);
  let build: string | null = commit;
  const calls: string[] = [];
  const route = loadTsxModule<{ POST(request: Request): Promise<Response> }>("app/api/v3/investigate/route.ts", {
    "@/lib/access-control": { assertScanAccess() {} },
    "@/lib/build-provenance": { recordedBuildCommit: () => build },
    "@/lib/scan-limits": {
      MAX_BODY_BYTES: 4096, clientKeyFromRequest: () => "local",
      peekRateLimit: () => calls.push("peek"),
      acquireInvestigationSlot: async () => { calls.push("slot"); return () => {}; },
      assertRateLimit: () => calls.push("charge")
    },
    "@/lib/v3/online/run": { investigate() { throw new Error("unexpected visit"); } },
    "@/lib/v3/online/stream": { investigationStream() { calls.push("stream"); return new Response(""); } }
  });
  const post = (version: string, revision?: string) => route.POST(new Request("https://scanner.invalid/api/v3/investigate", {
    method: "POST",
    headers: {
      "content-type": "application/json", "x-sbl-investigation-admitted": "sbl-online/1",
      ...(revision ? { "x-sbl-investigation-build": revision } : {})
    },
    body: JSON.stringify({ ...fixtureIntent, version, repeat: false })
  }));
  for (const version of signedVersions) {
    for (const revision of [undefined, "2".repeat(40), commit + ", " + commit]) {
      const response = await post(version, revision);
      assert.equal(response.status, 503);
      assert.equal(response.headers.get("x-sbl-investigation-refused-before-start"), "build-mismatch");
      assert.equal(response.headers.get("retry-after"), "30");
      assert.doesNotMatch(await response.text(), /[0-9a-f]{40}/);
      assert.deepEqual(calls, []);
    }
    assert.equal((await post(version, commit)).status, 200);
    assert.deepEqual(calls.splice(0), ["peek", "slot", "charge", "stream"]);
  }
  build = null;
  const unavailable = await post(ONLINE_VERSION, commit);
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.headers.get("x-sbl-investigation-refused-before-start"), "build-mismatch");
  assert.deepEqual(calls, []);
});

test("the managed investigation route proves a slot refusal before consuming local tokens", async t => {
  resetScanLimitStateForTests();
  t.after(resetScanLimitStateForTests);
  const previous = process.env.SITE_BEHAVIOR_LAB_SCANNER_EGRESS;
  process.env.SITE_BEHAVIOR_LAB_SCANNER_EGRESS = "cloudflare-containers";
  t.after(() => {
    if (previous === undefined) delete process.env.SITE_BEHAVIOR_LAB_SCANNER_EGRESS;
    else process.env.SITE_BEHAVIOR_LAB_SCANNER_EGRESS = previous;
  });
  const release = await acquireInvestigationSlot(new AbortController().signal);
  t.after(release);
  const route = loadTsxModule<{ POST(request: Request): Promise<Response> }>("app/api/v3/investigate/route.ts", {
    "@/lib/access-control": { assertScanAccess() {} },
    "@/lib/v3/online/run": { investigate() { throw new Error("unexpected visit"); } }
  });
  const post = () => route.POST(new Request("https://scanner.invalid/api/v3/investigate", {
    method: "POST",
    headers: { "content-type": "application/json", "x-sbl-investigation-admitted": "sbl-online/1" },
    body: JSON.stringify({ origin: "https://example.org", version: "sbl-online/1", requestId: "1".repeat(32),
      authorized: true, choices: true, markers: true })
  }));
  const answer = await post();
  assert.equal(answer.status, 503);
  assert.equal((await answer.json() as { cause: string }).cause, "scanner-busy");
  assert.equal(answer.headers.get("x-sbl-investigation-refused-before-start"), "scanner-busy");
  assert.equal(answer.headers.get("retry-after"), "30");
  peekRateLimit("local", Date.now(), RATE_LIMIT_MAX);
});

test("unexpected investigation admission failures log only the stage and category", async t => {
  const log = t.mock.method(console, "error", () => {});
  const route = loadTsxModule<{ POST(request: Request): Promise<Response> }>("app/api/v3/investigate/route.ts", {
    "@/lib/access-control": { assertScanAccess() { throw new Error("private-fixture-detail"); } },
    "@/lib/v3/online/run": { investigate() { throw new Error("unexpected visit"); } }
  });
  const response = await route.POST(new Request("https://scanner.invalid/api/v3/investigate", { method: "POST" }));
  assert.equal(response.status, 503);
  assert.doesNotMatch(await response.text(), /private-fixture/);
  assert.deepEqual(log.mock.calls.map(call => call.arguments),
    [["[v3/investigate] unexpected failure", { stage: "admission", kind: "unexpected" }]]);
});

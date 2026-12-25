import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { makeSyntheticReportV3 } from "./v3-test-fixtures";
import type { ScanReportV3 } from "./v3/schema";
import { buildArmSummaryV3 } from "./v3/scanner/summary";

const { captureV3, compareV3 } = require(path.resolve("scripts/toolchain-canary-v3.mjs"));
const { readCanaryReceipt } = require(path.resolve("scripts/toolchain-canary-lib.mjs"));
const panel = JSON.parse(readFileSync("scripts/fixtures/toolchain-canary-panel.json", "utf8"));
const origin = "https://scan-staging.sitebehavior.org";
const token = "staging-test-token".repeat(3);
const ahead = "a".repeat(40);
const behind = "b".repeat(40);

type Edits = {
  health?: (n: number) => object;
  visit?: (report: ScanReportV3, n: number) => void;
  read?: (report: ScanReportV3) => Response;
  submit?: (n: number) => Response | undefined;
};

const currentPanel = panel;
function staging(order: "forward" | "reverse", edits: Edits = {}, panel = currentPanel) {
  const expectedBuild = order === "forward" ? ahead : behind;
  const urls: string[] = [];
  let healthReads = 0;
  let reads = 0;
  let saved: ScanReportV3;
  const fetcher = async (url: string, init: RequestInit) => {
    const { pathname, origin: actual } = new URL(url);
    assert.equal(actual, origin);
    assert.equal(init.redirect, "error");
    assert.equal(init.credentials, "omit");
    assert.equal(init.cache, "no-store");
    assert.ok(init.signal instanceof AbortSignal);
    const headers = new Headers(init.headers);
    assert.equal(headers.get("x-site-behavior-lab-access-token"), token);
    if (pathname === "/api/health") {
      assert.equal(init.method, "GET");
      healthReads++;
      return Response.json({
        ok: true, status: "ok", warnings: [], timestamp: new Date().toISOString(),
        deployment: expectedBuild, authenticated: true, openAccess: false, turnstile: false,
        scansAvailable: true, storage: "r2", capabilities: { singleScan: true, savedReports: true },
        checks: {
          scanAccess: "configured", chromiumSandbox: "enabled", scannerEgressRegion: "configured",
          adblock: { active: true }, publicR2Reports: { status: "enabled" },
          reportStore: { kind: "r2", configuredPath: true },
          v3ReportStore: { healthy: true, schemaReady: true, blobBackend: "r2" },
          durableJobs: {
            requested: true, enabled: true, readiness: "ready", coordinatorOrigin: origin,
            faultInjection: { environment: "staging", enabled: true, wholeOriginAccessGate: true }
          }
        },
        ...edits.health?.(healthReads)
      });
    }
    if (pathname === "/api/v3/scan") {
      assert.equal(init.method, "POST");
      assert.equal(headers.get("content-type"), "application/json");
      const payload = JSON.parse(String(init.body));
      const site = panel.cases.find((entry: { url: string }) => entry.url === payload.url);
      assert.ok(site);
      assert.deepEqual(payload, {
        url: site.url, gpcEnabled: true, device: "desktop", consentMode: "observe", shieldsMode: "off",
        comparisons: [], visibility: "unlisted", activeInputProbe: true, policyCheck: true, scrollCheck: true
      });
      urls.push(site.url);
      const refusal = edits.submit?.(urls.length);
      if (refusal) return refusal;
      const reportId = "20261212-" + expectedBuild.slice(0, 30) + String(urls.length).padStart(2, "0");
      saved = makeSyntheticReportV3({
        targetUrl: site.url, finalUrl: site.url, canonicalDomain: site.domain,
        reportId, scannedAt: new Date().toISOString()
      });
      saved.leadArm.finalUrl = site.url;
      saved.leadArm.probes.adblockLists = { status: "complete" };
      saved.leadArm.conditions.gpcEnabled = true;
      saved.provenance.buildCommit = expectedBuild;
      saved.provenance.engineVersions = {
        chromium: "159.0.8154.6",
        playwright: "1.65.1",
        adblockRust: order === "forward" ? "adblock-rust-0.13.5" : "adblock-rust-0.13.7",
        filterListsDigest: "d".repeat(64), entityCatalogDigest: "c".repeat(64)
      };
      edits.visit?.(saved, urls.length);
      return Response.json({
        ok: true, backend: "cloudflare-default", reportId, report: saved,
        sharePath: "/v3/reports/" + reportId, apiPath: "/api/v3/reports/" + reportId
      });
    }
    assert.equal(init.method, "GET");
    assert.equal(pathname, "/api/v3/reports/" + saved.reportId);
    reads++;
    return edits.read?.(saved) ?? Response.json(saved);
  };
  return {
    capture: () => captureV3({ token, expectedBuild, order, panel }, fetcher),
    requests: () => ({ urls, healthReads, reads })
  };
}

test("the v3 canary records each metric from its own evidence", async () => {
  const receipt = await staging("forward", {
    visit(report, n) {
      if (n !== 1) return;
      const arm = report.leadArm;
      const [first, tracker] = arm.network;
      for (let id = 3; id <= 8; id++) {
        arm.network.push({ ...tracker, id, shields: { ...first.shields } });
      }
      arm.network.push({
        ...first, id: 9, thirdParty: true, domain: "cdn.other.test", registrableDomain: "other.test",
        url: "https://cdn.other.test/file.js"
      });
      for (let i = 1; i <= 5; i++) {
        arm.cookies.push({
          ...arm.cookies[0], name: `cookie${i}`, domain: "cdn.other.test", registrableDomain: "other.test", thirdParty: true
        });
      }
      for (let i = 0; i < 4; i++) {
        arm.storage.push({
          origin: new URL(report.targetUrl).origin, domain: report.canonicalDomain, area: "localStorage",
          keyOrStore: `item${i}`, valueBytes: 1, thirdParty: false, phase: "passive-load", entity: null
        });
      }
      arm.fingerprinting.push({ kind: "canvas", count: 3, realms: ["main"], apis: [], scriptDomains: [], evidence: {} });
      arm.summary = buildArmSummaryV3({ ...arm, firstPartyDomain: report.canonicalDomain });
    }
  }).capture();
  assert.deepEqual(receipt.runs[0].counts, {
    totalRequests: 9, thirdPartyRequests: 8, knownTrackerRequests: 7, thirdPartyDomains: 2,
    cookies: 6, thirdPartyCookies: 5, storageEntries: 4, fingerprintEvents: 3, shieldsBlockedRequests: 1
  });
});

test("v3 staging verifies both builds and each unlisted readback, then compares 45 fixed-panel medians", async () => {
  const forward = staging("forward");
  const reverse = staging("reverse");
  const left = await forward.capture();
  const right = await reverse.capture();
  const urls = panel.cases.flatMap((site: { url: string }) => Array(3).fill(site.url));
  assert.deepEqual(forward.requests(), { urls, reads: 15, healthReads: 2 });
  assert.deepEqual(reverse.requests(), { urls: urls.toReversed(), reads: 15, healthReads: 2 });
  const verdict = compareV3(left, right, panel);
  assert.equal(verdict.outcome, "pass");
  assert.equal(verdict.results.length, 45);
  assert.equal(verdict.rule, "v3-single-visit-counts-v1/median-with-within-arm-spread-v2");
  // Receipts must omit the token and the synthetic third-party request,
  // even when the domain is embedded in a URL or in a filter rule.
  for (const receipt of [left, right]) {
    const serialized = JSON.stringify(receipt);
    assert.ok(!serialized.includes(token));
    assert.doesNotMatch(serialized, /google-analytics\.com/i);
  }
  assert.throws(() => compareV3(right, left, panel), /Invalid v3 receipt/);
  assert.throws(() => compareV3(left, { ...right, kind: "site-behavior-toolchain-canary-capture" }, panel), /Invalid v3 receipt/);
  assert.throws(() => compareV3(left, { ...right, runs: right.runs.slice(1) }, panel), /incomplete panel/);
  const tampered = structuredClone(right);
  tampered.runs[3].reportId = left.runs[0].reportId;
  assert.throws(() => compareV3(left, tampered, panel), /repeated/);
  tampered.runs[3] = structuredClone(right.runs[3]);
  delete tampered.runs[4].probes.network;
  assert.throws(() => compareV3(left, tampered, panel), /probe inventory/);
});

test("v3 capture stops on stale health, a rejected single submission, a bad visit or mismatched persistence", async () => {
  const cases: [Edits, RegExp, number][] = [
    [{ health: () => ({ timestamp: "2020-01-01T00:00:00.000Z" }) }, /Stale health/, 0],
    [{ health: () => ({ openAccess: true }) }, /non-public staging/, 0],
    [{ health: n => n === 2 ? { deployment: behind } : {} }, /expected build/, 15],
    [{ submit: () => Response.json({ ok: true }, { status: 202 }) }, /v3 scan \(visit 1 of 15\) failed: HTTP 202/, 1],
    [{ read: report => Response.json({ ...report, highlights: [{}] }) }, /differs from submission/, 1],
    [{ read: () => new Response('{"ok":true,"ok":false}', { headers: { "content-type": "application/json" } }) }, /readback \(visit 1 of 15\) failed: invalid JSON/, 1],
    [{ visit: r => { r.scannedAt = "2020-01-01T00:00:00.000Z"; } }, /Stale v3 visit/, 1],
    [{ visit: r => { r.leadArm.conditions.gpcEnabled = false; } }, /conditions/, 1],
    [{ visit: r => { r.provenance.buildCommit = behind; } }, /provenance/, 1],
    [{ visit: (r, n) => { if (n === 2) r.provenance.egressRegion = "other"; } }, /Mixed v3 provenance/, 2],
    [{ visit: r => { r.leadArm.loadOutcome = "bot-wall"; } }, /Incomplete/, 1],
    [{ visit: r => { r.leadArm.phases.push({ ...r.leadArm.phases[2] }); } }, /Incomplete/, 1],
    [{ visit: r => { r.leadArm.phases[2].reason = "scroll-timeout"; } }, /Incomplete/, 1],
    [{ visit: r => {
      r.leadArm.gpcPageReadback = null;
      r.leadArm.gpcPageReadbackReason = "document-changed";
    } }, /Incomplete/, 1],
    [{ visit: r => { r.leadArm.finalUrl = r.finalUrl = "https://redirect.example/"; } }, /subject/, 1],
    [{ visit: r => { r.leadArm.summary.totalRequests += 1; } }, /counts disagree/, 1]
  ];
  for (const [edits, match, submitted] of cases) {
    const attempt = staging("forward", edits);
    await assert.rejects(attempt.capture(), match);
    assert.equal(attempt.requests().urls.length, submitted);
  }
});

test("paired v3 results preserve loss exclusions, within-build spread, separation and fixed provenance", async () => {
  const left = await staging("forward").capture();
  const right = await staging("reverse").capture();
  right.runs[0].counts.totalRequests = 30;
  assert.equal(compareV3(left, right, panel).outcome, "inconclusive");
  right.runs[1].counts.totalRequests = right.runs[2].counts.totalRequests = 30;
  assert.equal(compareV3(left, right, panel).outcome, "fail");
  right.runs[0].probes.network = { status: "partial", reason: "request-cap-reached" };
  assert.throws(() => compareV3(left, right, panel), /Capture loss differs/);
  for (const visit of [...left.runs.slice(-3), ...right.runs.slice(0, 3)]) {
    visit.probes.network = { status: "partial", reason: "request-cap-reached" };
  }
  const result = compareV3(left, right, panel);
  assert.equal(result.excluded.length, 5);
  assert.equal(result.results.length, 40);
  for (const visit of right.runs) visit.provenance.engineVersions.filterListsDigest = "f".repeat(64);
  assert.throws(() => compareV3(left, right, panel), /drift/);
});

test("v3 receipt reader rejects ambiguous or oversized evidence", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "v3-canary-"));
  try {
    const file = path.join(dir, "receipt.json");
    writeFileSync(file, '{"kind":1,"kind":2}');
    await assert.rejects(readCanaryReceipt(file), /duplicate-key/);
    writeFileSync(file, " ".repeat(1024 * 1024 + 1));
    await assert.rejects(readCanaryReceipt(file), /Invalid canary receipt file/);
    const left = await staging("forward").capture();
    writeFileSync(file, JSON.stringify(left));
    assert.deepEqual(await readCanaryReceipt(file), left);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a failed staging request names only the stage, ordinal and a bounded failure class", async () => {
  const privateDetail = token + " private.example";
  const failures: [() => Response, string][] = [
    ...[401, 429, 503].map(status =>
      [() => new Response(privateDetail, { status, statusText: privateDetail }), "HTTP " + status] as [() => Response, string]),
    [() => { throw new TypeError(privateDetail); }, "network error"],
    [() => { throw new DOMException(privateDetail, "TimeoutError"); }, "timeout"],
    [() => new Response(privateDetail), "not JSON"],
    [() => new Response(privateDetail, { headers: { "content-type": "application/json" } }), "invalid JSON"],
    [() => new Response(privateDetail, { headers: { "content-type": "application/json", "content-length": "16777217" } }), "response too large"]
  ];
  for (const [fail, reason] of failures) {
    const attempt = staging("reverse", { submit: n => n === 3 ? fail() : undefined });
    await assert.rejects(attempt.capture(), { message: "Staging v3 scan (visit 3 of 15) failed: " + reason + "." });
    assert.equal(attempt.requests().urls.length, 3);
    assert.equal(attempt.requests().reads, 2);
  }
});

test("the CLI reads v3 pairs on either committed panel, reserving release comparison for the current one", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "v3-pair-"));
  const baseline = path.join(dir, "left.json");
  const candidate = path.join(dir, "right.json");
  const cli = (command: string) => spawnSync(process.execPath, [
    "--import", "data:text/javascript,globalThis.fetch=()=>{throw new Error('no network')}",
    "scripts/toolchain-canary.mjs", command, "--baseline", baseline, "--candidate", candidate
  ], { encoding: "utf8" });
  try {
    for (const panel of [currentPanel, JSON.parse(readFileSync("scripts/fixtures/toolchain-canary-panels/monthly-toolchain-canary-v1.json", "utf8"))]) {
      const left = await staging("forward", {}, panel).capture();
      const right = await staging("reverse", {}, panel).capture();
      writeFileSync(baseline, JSON.stringify(left));
      writeFileSync(candidate, JSON.stringify(right));
      const compare = cli("compare-v3");
      if (panel === currentPanel) {
        assert.equal(compare.status, 0, compare.stderr);
        assert.match(compare.stdout, /^PASS /m);
      } else {
        assert.equal(compare.status, 1);
        assert.match(compare.stderr, /compare-v3.*replay/);
      }
      const replay = cli("replay");
      assert.equal(replay.status, 0, replay.stderr);
      assert.equal(replay.stderr, "");
      assert.ok(replay.stdout.includes(panel.panelId));
      assert.ok(replay.stdout.trim().split("\n").every(line => line.startsWith("REPLAY ")));
      assert.match(replay.stdout, /compare-v3/);
      assert.match(replay.stdout, /REPLAY PASS .*not a release comparison/);
      for (const [text, reason] of [
        [JSON.stringify({ ...right, kind: "site-behavior-toolchain-canary-capture" }), /same generation/],
        [JSON.stringify({ ...right, runs: right.runs.slice(1) }), /incomplete panel/],
        ['{"kind":null,' + JSON.stringify(right).slice(1), /duplicate-key/]
      ] as const) {
        writeFileSync(candidate, text);
        const failure = cli("replay");
        assert.equal(failure.status, 1);
        assert.match(failure.stderr, /^REPLAY FAIL /);
        assert.match(failure.stderr, reason);
      }
    }
    for (const retired of ["qualify", "capture"]) {
      const refusal = cli(retired);
      assert.equal(refusal.status, 1);
      assert.match(refusal.stderr, /Usage: .*capture-v3 .*compare-v3/);
      assert.doesNotMatch(refusal.stderr, /\bqualify\b|\bcapture --/);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("capture-v3 gates the first request, creates a private receipt exclusively and removes it on failure", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "v3-capture-"));
  const file = path.join(dir, "receipt.json");
  const stub = [
    'import { statSync } from "node:fs";',
    'globalThis.fetch = () => {',
    'const file = statSync(process.env.OUT);',
    'console.log(file.size, file.mode & 0o077);',
    'return new Response(process.env.TOOLCHAIN_CANARY_ACCESS_TOKEN, { status: 503 });',
    '};'
  ].join("\n");
  const capture = (out: string, confirm = "I_ACKNOWLEDGE_THIS_SUBMITS_LIVE_STAGING_SCANS", access = token) => {
    const result = spawnSync(process.execPath, [
      "--import", "data:text/javascript," + encodeURIComponent(stub),
      "scripts/toolchain-canary.mjs", "capture-v3", "--confirm", confirm, "--expected-build", ahead,
      "--order", "forward", "--out", out
    ], { encoding: "utf8", env: { OUT: out, TOOLCHAIN_CANARY_ACCESS_TOKEN: access } });
    assert.equal(result.status, 1);
    assert.ok(!(result.stderr + result.stdout).includes(token));
    return result;
  };
  try {
    assert.match(capture(file, "no").stderr, /confirm/);
    assert.match(capture(file, undefined, "").stderr, /ACCESS_TOKEN/);
    symlinkSync(path.resolve("public"), path.join(dir, "alias"), "dir");
    assert.match(capture(path.join(dir, "alias", "never.json")).stderr, /public/);
    assert.ok(!existsSync(file));
    const failed = capture(file);
    assert.equal(failed.stdout.trim(), "0 0");
    assert.match(failed.stderr, /health \(before visits\) failed: HTTP 503/);
    assert.ok(!existsSync(file));
    writeFileSync(file, "untouched");
    const duplicate = capture(file);
    assert.equal(duplicate.stdout, "");
    assert.match(duplicate.stderr, /overwrite/);
    assert.equal(readFileSync(file, "utf8"), "untouched");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

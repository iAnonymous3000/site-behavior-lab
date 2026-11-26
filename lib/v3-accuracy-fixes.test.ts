import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { test } from "node:test";
import type { BrowserContext, Page } from "playwright";
import {
  evaluateFailOnRulesV3,
  formatDiffMarkdownV3,
  formatReportMarkdownV3,
  verifyReportV3Json
} from "./v3/cli/formatters";
import { reportToSarifV3 } from "./v3/cli/sarif";
import { renderReportV3PrintHtml } from "./v3/pdf/browser-rendering-pdf";
import { diffScanReportsV3 } from "./v3/runtime/watch-diff";
import { closeSharedBrowserV3, scanSiteV3 } from "./v3/scanner";
import { CdpSessionCollectorV3 } from "./v3/scanner/cdp-session";
import { buildReportHighlightsV3 } from "./v3/scanner/summary";
import { validateScanReportV3, type ScanReportV3 } from "./v3/schema";
import { openNodeSqliteReportIndex } from "./v3/storage/report-index";

test("stored v3 reports with legacy dark-pattern scores and highlights render factual consent controls without scores, flags, or stored titles", async () => {
  const reportPath = path.join(
    process.cwd(),
    "public",
    "v3",
    "reports",
    "20261126-3d225e053b2d250434eabde46b050aa4.json"
  );
  const raw = readFileSync(reportPath, "utf8");
  const stored = JSON.parse(raw) as ScanReportV3;

  // Stored report still validates and verifies cleanly without rewriting bytes.
  assert.deepEqual(validateScanReportV3(stored), []);
  const verified = verifyReportV3Json(raw);
  assert.equal(verified.ok, true, verified.issues.join("; "));
  assert.equal(verified.redactionIdempotent, true);

  // Rebuilt highlights omit dark-pattern scores and flags.
  const highlights = buildReportHighlightsV3(stored.leadArm);
  assert.equal(
    highlights.some((h) => h.id === "consent-dark-patterns" || /dark[- ]pattern|\/100/i.test(`${h.title} ${h.detail}`)),
    false,
    `unexpected dark-pattern highlight: ${JSON.stringify(highlights)}`
  );

  // Print HTML / PDF recomputes from recorded facts and omits stored titles, scores, and flags.
  const html = renderReportV3PrintHtml(stored);
  assert.doesNotMatch(html, /dark[- ]pattern/i);
  assert.doesNotMatch(html, /75\/100/);
  assert.doesNotMatch(html, /reject-hidden-in-settings|asymmetric-clicks|cookie-wall/);

  // CLI Markdown omits dark-pattern scores, flags, severity prefixes, and stored highlight titles.
  const md = formatReportMarkdownV3(stored);
  assert.doesNotMatch(md, /dark[- ]pattern/i);
  assert.doesNotMatch(md, /75\/100/);
  assert.doesNotMatch(md, /reject-hidden-in-settings/);
  assert.doesNotMatch(md, /\*\*\[(CRITICAL|HIGH|MEDIUM)\]\*\*/);

  // SARIF omits SBL-DARK-PATTERNS.
  const sarif = reportToSarifV3(stored);
  assert.equal(
    sarif.runs[0].results.some((r) => r.ruleId === "SBL-DARK-PATTERNS"),
    false,
    "SARIF must not emit SBL-DARK-PATTERNS"
  );

  // CLI --fail-on no longer evaluates dark-pattern scores; rejects as unknown rule.
  const failOn = evaluateFailOnRulesV3(stored, null, ["dark-patterns>=35"]);
  assert.equal(failOn.length, 1);
  assert.match(failOn[0].message, /Unknown --fail-on policy rule/i);

  // Site-history diff emits no dark-pattern regression or darkPatternScoreDelta.
  const baseline = structuredClone(stored);
  baseline.reportId = "20261120-00000000000000000000000000000001";
  (baseline.leadArm.summary as Record<string, unknown>).darkPatternScore = 0;
  (baseline.leadArm.consent.banner as Record<string, unknown>).darkPatternScore = 0;
  (baseline.leadArm.consent.banner as Record<string, unknown>).darkPatternFlags = [];
  const diff = diffScanReportsV3(baseline, stored);
  assert.equal(
    diff.regressions.some((r) => (r.kind as string) === "dark-pattern-regression"),
    false
  );
  assert.equal("darkPatternScoreDelta" in diff.metrics, false);
  assert.doesNotMatch(formatDiffMarkdownV3(diff), /dark[- ]pattern/i);

  // Index reads and stores without surfacing darkPatternScore, topHighlight, or sitesWithDarkPatterns.
  const { store, close } = await openNodeSqliteReportIndex(":memory:");
  try {
    await store.indexReport(stored, { r2Key: "v3/reports/test.json", visibility: "corpus" });
    const meta = await store.getReportMeta(stored.reportId);
    assert.ok(meta);
    assert.equal("darkPatternScore" in (meta as Record<string, unknown>), false);
    assert.equal("topHighlight" in (meta as Record<string, unknown>), false);
    const stats = await store.getCorpusOverviewStats();
    assert.equal("sitesWithDarkPatterns" in (stats as Record<string, unknown>), false);
  } finally {
    close();
  }
});

test("failed, partial, challenge, and Network.enable-failed visits never claim absence and qualify partial counts with at least", async (t) => {
  // 1. Real stored partial report must print "at least" counts in highlights, print HTML, and CLI Markdown.
  const partialPath = path.join(
    process.cwd(),
    "public",
    "v3",
    "reports",
    "20261126-09ca3f4a390e57b404b9b8c36442fd37.json"
  );
  const partialReport = JSON.parse(readFileSync(partialPath, "utf8")) as ScanReportV3;
  assert.equal(partialReport.leadArm.probes.network.status, "partial");

  const partialHighlights = buildReportHighlightsV3(partialReport.leadArm);
  assert.ok(
    partialHighlights.some((h) => /at least/i.test(h.title)),
    `partial visit highlights must qualify counts with "at least": ${JSON.stringify(partialHighlights)}`
  );
  assert.match(renderReportV3PrintHtml(partialReport), /at least /i);
  assert.match(formatReportMarkdownV3(partialReport), /at least /i);

  // 2. Failed visit (HTTP 403) with 0 third parties must state refusal and never claim absence.
  const failedReport = structuredClone(partialReport);
  failedReport.leadArm.loadOutcome = "http-error";
  failedReport.leadArm.httpStatus = 403;
  failedReport.leadArm.summary.thirdPartyDomains = 0;
  failedReport.leadArm.summary.thirdPartyRequests = 0;
  failedReport.leadArm.network = [];
  failedReport.leadArm.beacons = [];
  failedReport.leadArm.cnameCloaks = [];
  failedReport.leadArm.fingerprinting = [];
  failedReport.leadArm.keystrokes.leaks = [];
  const failedHighlights = buildReportHighlightsV3(failedReport.leadArm);
  assert.ok(failedHighlights.length >= 1);
  assert.match(failedHighlights[0].title, /HTTP 403|not measured|did not load/i);
  assert.equal(
    failedHighlights.some((h) => /No third-party domains contacted/i.test(h.title)),
    false,
    "failed visit must never claim zero third parties"
  );
  const failedGate = evaluateFailOnRulesV3(failedReport, null, ["third-parties>10"]);
  assert.equal(failedGate.length, 1);
  assert.equal(failedGate[0].kind, "insufficient-evidence");
  const failedSarif = reportToSarifV3(failedReport);
  assert.ok(failedSarif.runs[0].results.some((r) => r.ruleId === "SBL-INCOMPLETE-SCAN"));

  // 3. Partial visit with 0 third parties must never claim absence either.
  const partialZero = structuredClone(failedReport);
  partialZero.leadArm.loadOutcome = "ok";
  partialZero.leadArm.httpStatus = 200;
  partialZero.leadArm.probes.network = { status: "partial", reason: "request-cap-reached", omittedCount: 5 };
  const partialZeroHighlights = buildReportHighlightsV3(partialZero.leadArm);
  assert.equal(
    partialZeroHighlights.some((h) => /No third-party domains contacted/i.test(h.title)),
    false,
    "partial network capture must never claim absence"
  );

  // 4. CdpSessionCollectorV3.attach() MUST fail when Network.enable rejects.
  const fakeCdp = {
    on() {},
    async send(method: string) {
      if (method === "Network.enable") throw new Error("Network domain disabled");
      return {};
    },
    async detach() {}
  };
  const fakePage = {
    workers: () => [],
    on() {}
  } as unknown as Page;
  const fakeContext = {
    serviceWorkers: () => [],
    on() {},
    newCDPSession: async () => fakeCdp
  } as unknown as BrowserContext;
  const collector = new CdpSessionCollectorV3({
    page: fakePage,
    context: fakeContext,
    firstPartyHost: "example.test",
    shieldsMode: "off",
    adblockEngine: null,
    startedAtEpochMs: Date.now()
  });
  const attached = await collector.attach();
  assert.equal(attached, false, "attach() must return false when Network.enable fails");

  // 5. HTTP-200 bot challenge page is classified as bot-wall and not measured as the site.
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html>
<html lang="en">
<head><title>Attention Required! | Cloudflare</title></head>
<body>
  <h1>Sorry, we just need to make sure you're not a robot.</h1>
  <p>Please complete the security verification to continue.</p>
  <form><input type="email" name="email" /></form>
</body>
</html>`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  t.after(async () => {
    await closeSharedBrowserV3();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const challengeReport = await scanSiteV3(
    { url: `http://127.0.0.1:${addr.port}/`, scrollCheck: true, activeInputProbe: true, policyCheck: true },
    { allowLoopbackFixture: true, passiveDwellMs: 300, resolveCnameChain: async () => ({ chain: [], terminated: true }) }
  );
  assert.equal(challengeReport.leadArm.loadOutcome, "bot-wall");
  assert.equal(challengeReport.leadArm.keystrokes.fieldsTyped, 0);
  assert.equal(challengeReport.leadArm.probes.keystrokes.status, "skipped");
  assert.equal(
    challengeReport.highlights.some((h) => /No third-party domains contacted/i.test(h.title)),
    false
  );
  assert.match(challengeReport.highlights[0]?.title ?? "", /challenge|block/i);
});


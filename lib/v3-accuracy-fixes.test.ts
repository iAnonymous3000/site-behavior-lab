import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { test } from "node:test";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { getAdblockEngine } from "./adblock-engine";
import { partyKey } from "./domain-utils";
import { acquireScanSlot } from "./scan-limits";
import {
  evaluateFailOnRulesV3,
  formatDiffMarkdownV3,
  formatReportMarkdownV3,
  verifyReportV3Json
} from "./v3/cli/formatters";
import { reportToSarifV3 } from "./v3/cli/sarif";
import { getCatalogDirectoryV3 } from "./v3/dev-mode";
import { renderReportV3PrintHtml } from "./v3/pdf/browser-rendering-pdf";
import { decodeBeaconRequestV3, summarizeBeaconEventsV3 } from "./v3/probes/beacons";
import { toPublicScanReportV3 } from "./v3/public-report";
import { runCnameProbeV3 } from "./v3/probes/cname-probe";
import {
  CMP_RULES_V3,
  checkedConsentSignalsV3,
  emptyConsentSummaryV3,
  evaluateConsentVerificationV3,
  prepareConsentControlsInPage
} from "./v3/probes/consent-probe";
import { mergeReferenceFingerprintDetectionsV3 } from "./v3/probes/fingerprint-probe";
import {
  buildSentinelEncodingsV3,
  createKeystrokeCanaryV3,
  detectKeystrokeLeaksV3
} from "./v3/probes/keystroke-probe";
import { diffScanReportsV3 } from "./v3/runtime/watch-diff";
import { closeSharedBrowserV3, scanSiteV3, visitLaunchOrder } from "./v3/scanner";
import { CdpSessionCollectorV3, MAX_TRANSIENT_BODY_CHARS, MAX_V3_COOKIES } from "./v3/scanner/cdp-session";
import { resolveCookieProbeCoverageV3, resolveStorageProbeCoverageV3, runScanArmV3 } from "./v3/scanner/run-arm";
import {
  buildArmSummaryV3,
  buildComparisonDeltaV3,
  buildReportHighlightsV3,
  canCompareArmsV3,
  extractAllArmEntitiesV3
} from "./v3/scanner/summary";
import {
  formatProbeReasonV3,
  isServerSideTaggingBeaconV3,
  validateScanReportV3,
  type NetworkRequestV3,
  type ScanReportV3
} from "./v3/schema";
import { openNodeSqliteReportIndex } from "./v3/storage/report-index";
import { makeIndexedRowV3, makeLegacyStoredReportV3, makeSyntheticArmV3, makeSyntheticReportV3 } from "./v3-test-fixtures";
import { indexSeededV3Profiles } from "./v3/public-seed-snapshot";
import { renderTsxComponent } from "./v3-test-render";

test("stored v3 reports with legacy dark-pattern scores and highlights render factual consent controls without scores, flags, or stored titles", async () => {
  const stored = makeLegacyStoredReportV3();
  const raw = JSON.stringify(stored);

  // Confirm the synthetic legacy fixture actually carries the fields being stripped (never vacuous).
  assert.equal((stored.leadArm.summary as Record<string, unknown>).darkPatternScore, 75);
  assert.equal((stored.leadArm.consent.banner as Record<string, unknown>).darkPatternScore, 75);
  assert.ok(Array.isArray((stored.leadArm.consent.banner as Record<string, unknown>).darkPatternFlags));
  assert.equal(stored.comparisonArms.length, 1);
  assert.equal((stored.comparisonArms[0].summary as Record<string, unknown>).darkPatternScore, 60);
  assert.equal((stored.comparisonArms[0].consent.banner as Record<string, unknown>).darkPatternScore, 60);
  assert.equal(stored.comparisons.length, 1);
  assert.equal((stored.comparisons[0] as Record<string, unknown>).darkPatternScoreDelta, -15);
  assert.ok(stored.highlights.some((h) => h.id === "consent-dark-patterns" && /75\/100/.test(h.title)));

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

  // CLI --fail-on refuses the retired dark-patterns rule.
  const failOn = evaluateFailOnRulesV3(stored, null, ["dark-patterns>=35"]);
  assert.equal(failOn.length, 1);
  assert.match(failOn[0].message, /retired/i);

  // Site-history diff emits no dark-pattern regression or darkPatternScoreDelta.
  const baseline = structuredClone(stored);
  baseline.reportId = "20261120-00000000000000000000000000000001";
  (baseline.leadArm.summary as Record<string, unknown>).darkPatternScore = 0;
  (baseline.leadArm.consent.banner as Record<string, unknown>).darkPatternScore = 0;
  (baseline.leadArm.consent.banner as Record<string, unknown>).darkPatternFlags = [];
  baseline.scannedAt = "2026-11-20T00:00:00.000Z";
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
  // 1. Partial stored report must print "at least" counts in highlights, print HTML, and CLI Markdown.
  const partialReport = makeSyntheticReportV3({
    reportId: "20261126-22223333444455556666777788889999"
  });
  partialReport.leadArm.probes.network = {
    status: "partial",
    reason: "request-cap-reached",
    omittedCount: 12
  };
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

test("v3 consent requires an explicit exposed choice and a witnessed click on both layers", async (t) => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  for (const [name, attributes, label, expected] of [
    ["enabled", "", "Accept All", true],
    ["vague acknowledgement", "", "Got it", false],
    ["vague partial choice", "", "Accept", false],
    ["conflicting selector", "id='onetrust-accept-btn-handler'", "Reject all", false],
    ["disabled", "disabled", "Accept All", false],
    ["aria-disabled", "aria-disabled='true'", "Accept All", false],
    ["inert", "inert", "Accept All", false],
    ["transparent", "style='opacity:0'", "Accept All", false],
    ["offscreen", "style='position:fixed;left:-500px'", "Accept All", false],
    ["obstructed", "", "Accept All", false],
    ["no event", "", "Accept All", false]
  ] as const) {
    await page.setContent(`<div role="dialog">Cookie choices
      <button ${attributes} onclick="document.body.dataset.clicked='yes'">${label}</button>
    </div>${name === "obstructed" ? '<div style="position:fixed;inset:0"></div>' : ""}`);
    if (name === "no event") await page.evaluate(() => { document.querySelector("button")!.click = () => {}; });
    const probe = await page.evaluateHandle(prepareConsentControlsInPage, { rules: CMP_RULES_V3, mode: "accept-all" as const });
    const clicked = await probe.evaluate((p) => {
      const choice = p.select(false);
      return choice !== null && p.activate(choice.point);
    });
    await probe.dispose();
    assert.equal(clicked, expected, name);
    assert.equal(await page.evaluate(() => document.body.dataset.clicked === "yes"), expected, name);
  }

  for (const name of ["enabled", "obstructed", "disabled", "disabled settings", "wrong label", "hidden", "no event"]) {
    await page.setContent(`<div role="dialog">Cookie choices
      <button id="onetrust-pc-btn-handler" ${name === "disabled settings" ? "disabled" : ""}
        onclick="document.querySelector('section').hidden=false">Cookie Settings</button>
    </div>
    <button onclick="document.body.dataset.wrong='yes'">Reject All</button>
    <section hidden>
      <button class="ot-pc-refuse-all-handler" ${name === "disabled" ? "disabled" : ""}
        style="visibility:${name === "hidden" ? "hidden" : "visible"}"
        onclick="document.body.dataset.clicked='yes'">${name === "wrong label" ? "Save" : "Reject All"}</button>
      ${name === "obstructed" ? '<div style="position:fixed;inset:0"></div>' : ""}
    </section>`);
    if (name === "no event") await page.evaluate(() => { document.querySelector<HTMLButtonElement>("section button")!.click = () => {}; });
    const probe = await page.evaluateHandle(prepareConsentControlsInPage, { rules: CMP_RULES_V3, mode: "reject-all" as const });
    const result = await probe.evaluate((p) => {
      const settings = p.select(false);
      if (!settings?.settings || !p.activate(settings.point)) return false;
      const second = p.select(true);
      return second !== null && p.activate(second.point);
    });
    await probe.dispose();
    assert.equal(result, name === "enabled", name);
    assert.equal(await page.evaluate(() => document.body.dataset.clicked === "yes"), name === "enabled", name);
    assert.equal(await page.evaluate(() => document.body.dataset.wrong), undefined, name);
  }
});

test("v3 consent comparison checks the qualified signal evidence rather than trusting a stored verdict", () => {
  const v = emptyConsentSummaryV3("reject-all").verification;
  v.consistency = "verified";
  const agrees = () => checkedConsentSignalsV3("reject-all", v, 100);
  assert.equal(agrees(), false, "no evidence");
  v.tcf = { present: false, state: "denied", gdprApplies: true, eventStatus: "useractioncomplete" };
  assert.equal(agrees(), false, "missing TCF API");
  v.tcf.present = true;
  assert.equal(agrees(), true);
  v.tcf.gdprApplies = false;
  assert.equal(agrees(), false, "TCF outside scope");
  v.cmpCookies = [{ cmp: "OneTrust", cookieName: "unrelated", state: "denied" }];
  assert.equal(agrees(), false);
  v.cmpCookies[0].cookieName = "OptanonConsent";
  assert.equal(agrees(), true);
  v.googleConsentMode = [{ adStorage: "granted", analyticsStorage: "granted", startedAtMs: 399 }];
  assert.equal(agrees(), true, "pre-settle beacon excluded");
  v.googleConsentMode[0].startedAtMs = 400;
  assert.equal(agrees(), false, "contradictory settled beacon");
  v.cmpCookies = [];
  v.googleConsentMode[0].adStorage = v.googleConsentMode[0].analyticsStorage = "denied";
  assert.equal(agrees(), true);
  assert.equal(checkedConsentSignalsV3("accept-all", v, 100), false);
  assert.equal(checkedConsentSignalsV3("reject-all", v, NaN), false);
  v.googleConsentMode[0].startedAtMs = 399;
  assert.equal(agrees(), false);
});

test("v3 GPC evidence records the actual document value and a covered frame cannot activate consent", async (t) => {
  let clicks = 0;
  const pages = [
    "",
    "Object.defineProperty(navigator, 'globalPrivacyControl', { value: false })",
    "Object.defineProperty(navigator, 'globalPrivacyControl', { get() { throw new Error('unavailable') } })",
    "Object.defineProperty(navigator, 'globalPrivacyControl', { value: true })",
    "",
    "delete Navigator.prototype.globalPrivacyControl",
    "Object.defineProperty(navigator, 'globalPrivacyControl', { value: 'true' })",
    ""
  ];
  const server = http.createServer((req, res) => {
    if (req.url === "/clicked") clicks++;
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    if (req.url === "/frame") {
      res.end(`<div role="dialog">Manage cookies
        <button id="onetrust-accept-btn-handler" onclick="fetch('/clicked')">Accept All</button></div>`);
      return;
    }
    const index = Number(req.url?.slice(1));
    res.end(`<!doctype html><title>Signal fixture</title><p>Ordinary local site content.</p>
      <script>${pages[index] ?? ""}</script>
      ${index === 0 || index === 7 ? '<iframe src="/frame"></iframe>' : ""}
      ${index === 0 ? '<div style="position:fixed;inset:0"></div>' : ""}`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  for (const [i, expected] of [true, false, null, true, false, null, null, true].entries()) {
    const { arm } = await runScanArmV3({
      browser,
      armId: "baseline",
      label: "Signal fixture",
      targetUrl: `http://127.0.0.1:${addr.port}/${i}`,
      conditions: {
        device: "desktop", gpcEnabled: i !== 3 && i !== 4, shieldsMode: "off", consentMode: "accept-all",
        scrollCheck: false, activeInputProbe: false, policyCheck: false
      },
      allowLoopbackFixture: true,
      passiveDwellMs: 40,
      adblockEngine: null,
      resolveCnameChain: async () => ({ chain: [], terminated: true })
    });
    assert.equal(arm.loadOutcome, "ok");
    assert.equal(arm.gpcPageReadback, expected, `fixture ${i}`);
    if (i === 0 || i === 7) {
      const exposed = i === 7;
      assert.equal(arm.consent.banner.hasFirstLayerAccept, exposed);
      assert.equal(arm.consent.interaction.attempted, true);
      assert.equal(arm.consent.interaction.clicked, exposed);
      assert.equal(clicks, exposed ? 1 : 0);
    }
  }
});

test("consent verification judges only post-click signals, refuses save-only buttons as reject, and labels arms by what was clicked", async (t) => {
  // 1. Pre-click denied (passive-load) + post-click granted (consent-choice) on same GA4 endpoint
  //    MUST preserve phase per signal and verify Accept All (never "contradicted").
  const beacons = summarizeBeaconEventsV3([
    {
      url: "https://www.google-analytics.com/g/collect?v=2&tid=G-TEST1&en=page_view&gcs=G100",
      thirdParty: true,
      phase: "passive-load",
      startedAtMs: 100
    },
    {
      url: "https://www.google-analytics.com/g/collect?v=2&tid=G-TEST1&en=user_engagement&gcs=G111",
      thirdParty: true,
      phase: "consent-choice",
      startedAtMs: 900
    }
  ]);
  assert.equal(beacons.length, 1);
  assert.equal(beacons[0].consentModeSignals.length, 2);
  assert.equal(beacons[0].consentModeSignals.some((s) => s.gcs === "G100" && Reflect.get(s, "phase") === "passive-load"), true);
  assert.equal(beacons[0].consentModeSignals.some((s) => s.gcs === "G111" && Reflect.get(s, "phase") === "consent-choice"), true);

  const verification = evaluateConsentVerificationV3({
    mode: "accept-all",
    clicked: true,
    clickedAtMs: 500,
    apis: {
      tcf: { present: false, gdprApplies: null, eventStatus: null, purposeConsents: {} },
      gpp: { present: false, applicableSections: [], gppStringPresent: false },
      usp: { present: false, uspString: null }
    },
    googleConsentMode: beacons[0].consentModeSignals,
    rawCmpCookies: [],
    pageHostname: "shop.example"
  });
  assert.equal(verification.consistency, "verified");

  // 2. Live fixture with a 2nd-layer modal that ONLY has "Save preferences" (plus pre-ticked marketing)
  //    MUST NOT click Save as Reject All, MUST label arm as no reject control clicked, and MUST drop its delta.
  const server = http.createServer((req, res) => {
    const url = req.url ?? "/";
    if (url === "/" || url.startsWith("/?")) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html>
<html lang="en">
<head><title>Save-Only Consent Modal Fixture</title></head>
<body>
  <h1>Store</h1>
  <div id="cookie-banner" role="dialog" style="position:fixed;bottom:0;left:0;right:0;background:#fff;padding:16px;">
    <p>We use cookies for analytics and privacy preferences.</p>
    <button id="onetrust-accept-btn-handler" style="width:160px;height:40px;">Accept All</button>
    <button id="onetrust-pc-btn-handler" style="width:160px;height:40px;">Cookie Settings</button>
  </div>
  <div id="pref-modal" style="display:none;position:fixed;top:20px;left:20px;background:#eee;padding:16px;">
    <label><input type="checkbox" checked /> Marketing cookies</label>
    <button class="save-preference-btn-handler" style="width:160px;height:40px;">Save preferences</button>
  </div>
  <script>
    document.getElementById("onetrust-pc-btn-handler").addEventListener("click", () => {
      document.getElementById("pref-modal").style.display = "block";
    });
    document.querySelector(".save-preference-btn-handler").addEventListener("click", () => {
      window.__saveWasClicked = true;
    });
  </script>
</body>
</html>`);
      return;
    }
    res.writeHead(204);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  t.after(async () => {
    await closeSharedBrowserV3();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const report = await scanSiteV3(
    {
      url: `http://127.0.0.1:${addr.port}/`,
      scrollCheck: false,
      activeInputProbe: false,
      policyCheck: false,
      comparisons: ["consent-reject"]
    },
    { allowLoopbackFixture: true, passiveDwellMs: 300, resolveCnameChain: async () => ({ chain: [], terminated: true }) }
  );

  const rejectArm = report.comparisonArms.find((a) => a.armId === "consent-reject");
  assert.ok(rejectArm);
  assert.equal(rejectArm.consent.interaction.clicked, false, "Save preferences must not count as Reject All clicked");
  assert.match(rejectArm.label, /no reject control clicked/i);
  assert.equal(
    report.comparisons.some((c) => c.variantArmId === "consent-reject"),
    false,
    "comparison delta must be dropped when no reject control was clicked"
  );
});

test("the typing test excludes same-origin iframe traffic, requires readback before counting fields, and avoids exfiltration wording", async (t) => {
  // 1. Unit check: value typed in cross-site iframe sent to iframe's own origin is NOT a third-party transfer.
  const canary = createKeystrokeCanaryV3("1122334455667788");
  const encodings = buildSentinelEncodingsV3(canary);
  const leaks = detectKeystrokeLeaksV3(
    encodings,
    [
      {
        domain: "widget.example",
        registrableDomain: "widget.example",
        thirdParty: true,
        url: "https://widget.example/autosave",
        body: JSON.stringify({ draft: canary }),
        phase: "active-input"
      },
      {
        domain: "tracker.other.example",
        registrableDomain: "other.example",
        thirdParty: true,
        url: "https://tracker.other.example/collect",
        body: JSON.stringify({ typed: canary }),
        phase: "active-input"
      }
    ],
    { typedFrameOrigin: "https://widget.example" }
  );
  assert.equal(leaks.length, 1, "must ignore value sent only to the typed frame's own origin");
  assert.equal(leaks[0].domain, "tracker.other.example");

  // 2. Live fixture: main frame reverts typed value (must not count as typed);
  //    cross-site iframe accepts value and POSTs to its own origin (must not count as leak).
  const iframeServer = http.createServer((req, res) => {
    const url = req.url ?? "/";
    if (url === "/widget") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><html><body>
        <form><input id="note" type="text" name="message" style="width:200px;height:30px;" /></form>
        <script>
          document.getElementById("note").addEventListener("input", (e) => {
            fetch("/save", { method: "POST", body: JSON.stringify({ val: e.target.value }) });
          });
        </script>
      </body></html>`);
      return;
    }
    res.writeHead(204);
    res.end();
  });
  await new Promise<void>((resolve) => iframeServer.listen(0, "127.0.0.1", resolve));
  const iframeAddr = iframeServer.address();
  assert.ok(iframeAddr && typeof iframeAddr !== "string");

  const mainServer = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html lang="en"><body>
      <h1>Main Page</h1>
      <form><input id="reverted" type="email" name="email" style="width:200px;height:30px;" /></form>
      <iframe src="http://localhost:${iframeAddr.port}/widget" width="320" height="120"></iframe>
      <script>
        document.getElementById("reverted").addEventListener("input", (e) => {
          e.target.value = "";
        });
      </script>
    </body></html>`);
  });
  await new Promise<void>((resolve) => mainServer.listen(0, "127.0.0.1", resolve));
  const mainAddr = mainServer.address();
  assert.ok(mainAddr && typeof mainAddr !== "string");

  t.after(async () => {
    await closeSharedBrowserV3();
    await new Promise<void>((resolve) => mainServer.close(() => resolve()));
    await new Promise<void>((resolve) => iframeServer.close(() => resolve()));
  });

  const report = await scanSiteV3(
    {
      url: `http://127.0.0.1:${mainAddr.port}/`,
      scrollCheck: false,
      activeInputProbe: true,
      policyCheck: false
    },
    {
      allowLoopbackFixture: true,
      passiveDwellMs: 300,
      inputDwellMs: 400,
      resolveCnameChain: async () => ({ chain: [], terminated: true })
    }
  );

  assert.equal(report.leadArm.keystrokes.fieldsTyped, 1, "reverted input must not be counted as typed");
  assert.equal(report.leadArm.keystrokes.iframeFieldsTyped, 1);
  assert.equal(
    report.leadArm.keystrokes.leaks.length,
    0,
    `iframe sending to its own origin must not be flagged as a leak: ${JSON.stringify(report.leadArm.keystrokes.leaks)}`
  );

  // 3. Highlight wording uses "the typing test" and never uses "exfiltration".
  const withLeak = structuredClone(report.leadArm);
  withLeak.keystrokes.leaks = leaks;
  withLeak.summary.keystrokeLeaksCount = leaks.length;
  const highlights = buildReportHighlightsV3(withLeak);
  const typingHl = highlights.find((h) => h.category === "keystrokes");
  assert.ok(typingHl);
  assert.match(typingHl.title, /the typing test/i);
  assert.doesNotMatch(`${typingHl.title} ${typingHl.detail}`, /exfiltration/i);
});

test("CNAME probe excludes apex and www and flags only tracking categories or filter-list matches", async () => {
  const mkReq = (domain: string, id: number): NetworkRequestV3 => ({
    id,
    phase: "passive-load",
    url: `https://${domain}/hit`,
    domain,
    registrableDomain: "shop.example",
    method: "GET",
    resourceType: "fetch",
    status: 200,
    thirdParty: false,
    protocol: "h2",
    encodedBytes: 50,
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
    initiator: null
  });

  const outcome = await runCnameProbeV3(
    [
      mkReq("shop.example", 1),
      mkReq("www.shop.example", 2),
      mkReq("consent.shop.example", 3),
      mkReq("errors.shop.example", 4),
      mkReq("bot.shop.example", 5),
      mkReq("metrics.shop.example", 6),
      mkReq("custom.shop.example", 7)
    ],
    "www.shop.example",
    {
      registrableDomain: partyKey,
      shieldsMatchHost: (target) => target === "opaque.tracker.example",
      resolveCnameChain: async (host) => {
        if (host === "shop.example") return { chain: ["apex.eulerian.net"], terminated: true };
        if (host === "www.shop.example") return { chain: ["www.eulerian.net"], terminated: true };
        if (host === "consent.shop.example") return { chain: ["cdn.cookielaw.org"], terminated: true };
        if (host === "errors.shop.example") return { chain: ["ingest.sentry.io"], terminated: true };
        if (host === "bot.shop.example") return { chain: ["edge.datadome.co"], terminated: true };
        if (host === "metrics.shop.example") return { chain: ["shop.eulerian.net"], terminated: true };
        if (host === "custom.shop.example") return { chain: ["opaque.tracker.example"], terminated: true };
        return { chain: [], terminated: true };
      }
    }
  );

  const flaggedHosts = outcome.cloaks.map((c) => c.host).sort();
  assert.deepEqual(
    flaggedHosts,
    ["custom.shop.example", "metrics.shop.example"],
    `expected only tracking category or Shields match, got: ${JSON.stringify(flaggedHosts)}`
  );
});

test("fingerprinting probe uses reference rules to reject benign API calls and attributes real detections to calling script", async (t) => {
  const scriptServer = http.createServer((req, res) => {
    if (req.url === "/fp.js") {
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
      res.end(`
        (function runFp() {
          const c = document.createElement("canvas");
          c.width = 200;
          c.height = 50;
          const ctx = c.getContext("2d");
          ctx.fillText("ABCDEFGHIJKLMN", 10, 25);
          c.toDataURL();

          if (typeof RTCPeerConnection !== "undefined") {
            const pc = new RTCPeerConnection();
            pc.createDataChannel("probe");
            pc.close();
          }
        })();
      `);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => scriptServer.listen(0, "127.0.0.1", resolve));
  const scriptAddr = scriptServer.address();
  assert.ok(scriptAddr && typeof scriptAddr !== "string");

  const pageServer = http.createServer((req, res) => {
    if (req.url === "/benign") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><html lang="en"><body>
        <h1>Benign Page</h1>
        <script>
          // 1. Short emoji / icon canvas check (< 10 distinct characters)
          const c = document.createElement("canvas");
          c.width = 32; c.height = 32;
          const ctx = c.getContext("2d");
          ctx.fillText("ab", 2, 16);
          c.toDataURL();

          // 2. Ordinary WebGL capability checks without readPixels
          const wc = document.createElement("canvas");
          const gl = wc.getContext("webgl");
          if (gl) {
            gl.getParameter(gl.VENDOR);
            gl.getParameter(gl.RENDERER);
            gl.getSupportedExtensions();
          }

          // 3. RTCPeerConnection constructor alone without offer/dataChannel/setLocalDescription
          if (typeof RTCPeerConnection !== "undefined") {
            const pc = new RTCPeerConnection();
            pc.close();
          }
        </script>
      </body></html>`);
      return;
    }
    if (req.url === "/real-fp") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><html lang="en"><body>
        <h1>FP Page</h1>
        <script src="http://localhost:${scriptAddr.port}/fp.js"></script>
      </body></html>`);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => pageServer.listen(0, "127.0.0.1", resolve));
  const pageAddr = pageServer.address();
  assert.ok(pageAddr && typeof pageAddr !== "string");

  t.after(async () => {
    await closeSharedBrowserV3();
    await new Promise<void>((resolve) => pageServer.close(() => resolve()));
    await new Promise<void>((resolve) => scriptServer.close(() => resolve()));
  });

  const benignReport = await scanSiteV3(
    {
      url: `http://127.0.0.1:${pageAddr.port}/benign`,
      scrollCheck: false,
      activeInputProbe: false,
      policyCheck: false
    },
    { allowLoopbackFixture: true, passiveDwellMs: 300, resolveCnameChain: async () => ({ chain: [], terminated: true }) }
  );
  const benignKinds = benignReport.leadArm.fingerprinting.map((f) => f.kind);
  assert.deepEqual(
    benignKinds,
    [],
    `benign canvas/WebGL/WebRTC calls must not trigger fingerprinting: ${JSON.stringify(benignKinds)}`
  );

  const fpReport = await scanSiteV3(
    {
      url: `http://127.0.0.1:${pageAddr.port}/real-fp`,
      scrollCheck: false,
      activeInputProbe: false,
      policyCheck: false
    },
    { allowLoopbackFixture: true, passiveDwellMs: 300, resolveCnameChain: async () => ({ chain: [], terminated: true }) }
  );
  const canvasDet = fpReport.leadArm.fingerprinting.find((f) => f.kind === "canvas");
  assert.ok(canvasDet, "real >=10-char >=16x16 canvas fingerprint must be detected");
  assert.ok(
    canvasDet.scriptDomains.includes("localhost"),
    `canvas detection must attribute calling script domain: ${JSON.stringify(canvasDet.scriptDomains)}`
  );
  const rtcDet = fpReport.leadArm.fingerprinting.find((f) => f.kind === "webrtc");
  assert.ok(rtcDet, "real WebRTC createDataChannel fingerprint must be detected");
  assert.deepEqual(
    rtcDet.scriptDomains,
    [],
    `webrtc detection omits unattributed script domains: ${JSON.stringify(rtcDet.scriptDomains)}`
  );
});

test("Shields marks blocked only when stopped, excludes blocked rows from contacted hosts, and marks Shields unavailable without adblock engine", async (t) => {
  // 1. Blocked requests must not be counted as contacted third-party hosts or entities.
  const firstPartyDoc: NetworkRequestV3 = {
    id: 1,
    phase: "passive-load",
    url: "https://shop.example/",
    domain: "shop.example",
    registrableDomain: "shop.example",
    method: "GET",
    resourceType: "document",
    status: 200,
    thirdParty: false,
    protocol: "h2",
    encodedBytes: 2048,
    startedAtMs: 0,
    durationMs: 20,
    redirectChain: [],
    responseHeaders: {},
    requestHeaders: {},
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
    initiator: null
  };
  const blockedTracker: NetworkRequestV3 = {
    ...firstPartyDoc,
    id: 2,
    url: "https://www.google-analytics.com/g/collect",
    domain: "www.google-analytics.com",
    registrableDomain: "google-analytics.com",
    resourceType: "fetch",
    status: null,
    thirdParty: true,
    encodedBytes: 0,
    entity: {
      entity: "Google Analytics",
      parentOrg: "Alphabet",
      category: "analytics",
      region: "US",
      confidence: "curated",
      matchedDomain: "google-analytics.com"
    },
    shields: {
      matched: true,
      shouldBlockStandard: true,
      shouldBlockAggressive: true,
      blocked: true,
      rule: "||google-analytics.com/g/collect$third-party",
      list: "EasyPrivacy",
      exception: null,
      redirect: null,
      rewrittenUrl: null,
      important: false
    }
  };
  const matchedNotBlockedTracker: NetworkRequestV3 = {
    ...blockedTracker,
    id: 3,
    url: "https://connect.facebook.net/en_US/fbevents.js",
    domain: "connect.facebook.net",
    registrableDomain: "facebook.net",
    resourceType: "script",
    status: 200,
    entity: {
      entity: "Meta Pixel",
      parentOrg: "Meta",
      category: "advertising",
      region: "US",
      confidence: "curated",
      matchedDomain: "facebook.net"
    },
    shields: {
      matched: true,
      shouldBlockStandard: true,
      shouldBlockAggressive: true,
      blocked: false,
      rule: "||connect.facebook.net/en_US/fbevents.js",
      list: "EasyPrivacy",
      exception: null,
      redirect: null,
      rewrittenUrl: null,
      important: false
    }
  };

  const summary = buildArmSummaryV3({
    network: [firstPartyDoc, blockedTracker, matchedNotBlockedTracker],
    websockets: [],
    serviceWorkers: [],
    cookies: [],
    storage: [],
    beacons: [],
    cnameCloaks: [],
    fingerprinting: [],
    keystrokes: { fieldsTyped: 0, iframeFieldsTyped: 0, shadowDomFieldsTyped: 0, fieldTypes: [], leaks: [] },
    consent: emptyConsentSummaryV3("observe")
  });
  assert.equal(summary.thirdPartyDomains, 1, "blocked tracker host must not be counted as a contacted third-party domain");
  assert.equal(summary.thirdPartyRequests, 1, "blocked tracker request must not be counted as a contacted third-party request");
  assert.equal(summary.totalRequests, 2, "total contacted requests must exclude blocked requests");
  const entities = extractAllArmEntitiesV3({ network: [firstPartyDoc, blockedTracker, matchedNotBlockedTracker], cnameCloaks: [] });
  assert.deepEqual(
    entities.map((e) => e.entity),
    ["Meta Pixel"],
    "blocked tracker must not appear in contacted entities"
  );

  // 2. CdpSessionCollectorV3 must set blocked=true ONLY when actually stopped by the route.
  const adblockEngine = await getAdblockEngine();
  assert.ok(adblockEngine, "bundled adblock engine should load");
  const fakeHandlers = new Map<string, (params: Record<string, unknown>) => void>();
  const fakeCdp = {
    on: (ev: string, fn: (params: Record<string, unknown>) => void) => fakeHandlers.set(ev, fn),
    send: async () => ({}),
    detach: async () => {}
  };
  const fakePage = { workers: () => [], on: () => {}, frames: () => [] } as unknown as Page;
  const fakeContext = {
    serviceWorkers: () => [],
    on: () => {},
    newCDPSession: async () => fakeCdp
  } as unknown as BrowserContext;
  const collector = new CdpSessionCollectorV3({
    page: fakePage,
    context: fakeContext,
    firstPartyHost: "shop.example",
    shieldsMode: "standard",
    adblockEngine,
    startedAtEpochMs: Date.now()
  });
  await collector.attach();
  const reqWillBeSent = fakeHandlers.get("Network.requestWillBeSent");
  assert.ok(reqWillBeSent);
  reqWillBeSent({
    requestId: "r-unblocked",
    request: { url: "https://www.google-analytics.com/g/collect?v=2&tid=G-1", method: "POST" },
    type: "Fetch",
    timestamp: 1
  });
  reqWillBeSent({
    requestId: "r-stopped",
    request: { url: "https://connect.facebook.net/en_US/fbevents.js", method: "GET" },
    type: "Script",
    timestamp: 2
  });
  collector.markRouteBlocked("https://connect.facebook.net/en_US/fbevents.js", "GET");
  fakeHandlers.get("Network.loadingFailed")!({ requestId: "r-stopped", errorText: "net::ERR_BLOCKED_BY_CLIENT" });
  const built = collector.buildNetworkRequests("https://shop.example/");
  const unblockedRow = built.find((r) => r.domain === "www.google-analytics.com");
  const stoppedRow = built.find((r) => r.domain === "connect.facebook.net");
  assert.ok(unblockedRow && stoppedRow);
  assert.equal(unblockedRow.shields.shouldBlockStandard, true);
  assert.equal(unblockedRow.shields.blocked, false, "matched request that was not stopped must not be marked blocked");
  assert.equal(stoppedRow.shields.blocked, true, "request stopped by Shields route must be marked blocked");

  // 3. Shields arm with missing adblock engine must be unavailable, not complete.
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end("<!doctype html><html lang='en'><body><h1>Shop</h1></body></html>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const browser = await chromium.launch({ headless: true });
  t.after(async () => {
    await browser.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const { arm: shieldsUnavailableArm } = await runScanArmV3({
    armId: "shields-standard",
    label: "Brave Shields (Standard)",
    targetUrl: `http://127.0.0.1:${addr.port}/`,
    conditions: {
      device: "desktop",
      gpcEnabled: false,
      shieldsMode: "standard",
      consentMode: "observe",
      scrollCheck: false,
      activeInputProbe: false,
      policyCheck: false
    },
    browser,
    adblockEngine: null,
    allowLoopbackFixture: true,
    passiveDwellMs: 200
  });
  assert.equal(shieldsUnavailableArm.probes.network.status, "unavailable");
  assert.equal(shieldsUnavailableArm.probes.network.reason, "adblock-engine-unavailable");
  assert.equal(canCompareArmsV3(shieldsUnavailableArm, shieldsUnavailableArm), false);

  // 4. Rendered ReportViewV3 must label unblocked matches as "Matched (Std)" / "Matched (Agg)"
  //    (never "Std block", "Agg block", "Block (Std)", or "Block (Agg)") and reserve "Blocked" for stopped requests.
  const shieldsReport = makeSyntheticReportV3();
  shieldsReport.leadArm.network = [
    firstPartyDoc,
    matchedNotBlockedTracker,
    {
      ...matchedNotBlockedTracker,
      id: 4,
      url: "https://agg.tracker.example/pixel.gif",
      domain: "agg.tracker.example",
      shields: {
        ...matchedNotBlockedTracker.shields,
        shouldBlockStandard: false,
        shouldBlockAggressive: true,
        blocked: false,
        rule: "||agg.tracker.example^"
      }
    },
    blockedTracker
  ];
  const shieldsHtml = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
    report: shieldsReport,
    initialDevMode: true
  });
  assert.match(shieldsHtml, /Matched \(Std\)/);
  assert.match(shieldsHtml, /Matched \(Agg\)/);
  assert.match(shieldsHtml, />Blocked</);
  assert.equal(shieldsHtml.includes("Std block"), false);
  assert.equal(shieldsHtml.includes("Agg block"), false);
  assert.equal(shieldsHtml.includes("Block (Std)"), false);
  assert.equal(shieldsHtml.includes("Block (Agg)"), false);
});

test("a redirected request takes its method and body from the hop it names, and a body stays with the hop that received it", async () => {
  const canary = "sblcanarydeadbeef1234";
  const encodings = buildSentinelEncodingsV3(canary);
  async function redirected(first: { url: string }, next: { url: string; method: string; postData?: string }, status: number) {
    const handlers = new Map<string, (params: Record<string, unknown>) => void>();
    const fakeCdp = {
      on: (ev: string, fn: (params: Record<string, unknown>) => void) => handlers.set(ev, fn),
      send: async () => ({}),
      detach: async () => {}
    };
    const fakePage = { workers: () => [], on: () => {}, frames: () => [] } as unknown as Page;
    const fakeContext = {
      serviceWorkers: () => [],
      on: () => {},
      newCDPSession: async () => fakeCdp
    } as unknown as BrowserContext;
    const collector = new CdpSessionCollectorV3({
      page: fakePage,
      context: fakeContext,
      firstPartyHost: "shop.example",
      shieldsMode: "off",
      adblockEngine: null,
      startedAtEpochMs: Date.now()
    });
    assert.equal(await collector.attach(), true);
    collector.setPhase("active-input");
    const requestWillBeSent = handlers.get("Network.requestWillBeSent");
    assert.ok(requestWillBeSent);
    requestWillBeSent({
      requestId: "r-1",
      request: {
        url: first.url,
        method: "POST",
        postData: `q=${canary}`,
        headers: { "Content-Type": "application/x-www-form-urlencoded", "Sec-GPC": "1" }
      },
      type: "Fetch",
      timestamp: 10
    });
    requestWillBeSent({
      requestId: "r-1",
      redirectHasExtraInfo: true,
      redirectResponse: { status, url: first.url },
      request: { url: next.url, method: next.method, headers: {}, ...(next.postData ? { postData: next.postData } : {}) },
      type: "Fetch",
      timestamp: 10.1
    });
    handlers.get("Network.requestWillBeSentExtraInfo")?.({ requestId: "r-1", headers: { "Sec-GPC": "1" } });
    // The extra headers can belong to the first hop. The final response
    // independently confirms that Chromium sent the redirected request.
    handlers.get("Network.responseReceived")!({ requestId: "r-1", response: { status: 200 } });
    const rows = collector.buildNetworkRequests("https://shop.example/");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].requestHeaders.secGpc, undefined, "a previous hop cannot attest to a signal at the next hop");
    return { row: rows[0], leaks: detectKeystrokeLeaksV3(encodings, collector.buildKeystrokeCandidates()) };
  }

  // 302: the browser sends the next hop as a GET with no body. The other
  // site received nothing typed, so nothing is reported for it.
  const found = await redirected(
    { url: "https://shop.example/search" },
    { url: "https://cdn.other.example/results", method: "GET" },
    302
  );
  assert.equal(found.row.method, "GET");
  assert.equal(found.row.domain, "cdn.other.example");
  assert.deepEqual(found.row.redirectChain, ["https://shop.example/search"]);
  assert.deepEqual(found.row.redirectHops, [{ method: "POST", status: 302, cached: false }]);
  assert.deepEqual(found.leaks, [], "a body sent only to the site itself is not a transmission to the redirect target");

  // 307: the browser sends the method and the body again, so the other site
  // did receive the typed value.
  const resent = await redirected(
    { url: "https://shop.example/search" },
    { url: "https://cdn.other.example/results", method: "POST", postData: `q=${canary}` },
    307
  );
  assert.equal(resent.row.method, "POST");
  assert.deepEqual(resent.row.redirectHops, [{ method: "POST", status: 307, cached: false }]);
  assert.deepEqual(
    resent.leaks.map((leak) => [leak.domain, leak.transport]),
    [["cdn.other.example", "http-body"]]
  );

  // A body sent to another site stays reported for that site when the
  // response redirects back to the site itself.
  const back = await redirected(
    { url: "https://collect.other.example/in" },
    { url: "https://shop.example/thanks", method: "GET" },
    303
  );
  assert.equal(back.row.domain, "shop.example");
  assert.deepEqual(
    back.leaks.map((leak) => [leak.domain, leak.transport]),
    [["collect.other.example", "http-body"]]
  );
});

test("worker requests are either captured or mark network coverage partial when a worker attaches", async (t) => {
  let workerPingHit = false;
  const server = http.createServer((req, res) => {
    if (req.url === "/w.js") {
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
      res.end(`
        fetch("/worker-ping").then(() => postMessage("done")).catch(() => postMessage("err"));
      `);
      return;
    }
    if (req.url === "/worker-ping") {
      workerPingHit = true;
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html lang="en"><body>
      <h1>Worker Fixture</h1>
      <script>
        const w = new Worker("/w.js");
        w.onmessage = () => { window.__workerDone = true; };
      </script>
    </body></html>`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  t.after(async () => {
    await closeSharedBrowserV3();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const report = await scanSiteV3(
    {
      url: `http://127.0.0.1:${addr.port}/`,
      scrollCheck: false,
      activeInputProbe: false,
      policyCheck: false
    },
    { allowLoopbackFixture: true, passiveDwellMs: 500, resolveCnameChain: async () => ({ chain: [], terminated: true }) }
  );

  assert.equal(workerPingHit, true, "fixture worker must actually send /worker-ping");
  const capturedWorkerPing = report.leadArm.network.some((r) => r.url.includes("/worker-ping"));
  const markedPartialForWorker =
    report.leadArm.probes.network.status === "partial" &&
    (report.leadArm.probes.network.reason ?? "").includes("worker");
  assert.ok(
    capturedWorkerPing || markedPartialForWorker,
    `worker fetch /worker-ping was neither captured nor disclosed via partial network probe: status=${report.leadArm.probes.network.status}, reason=${report.leadArm.probes.network.reason ?? "none"}`
  );
  if (!capturedWorkerPing) {
    assert.equal(report.leadArm.probes.beacons.status, "partial");
    assert.equal(report.leadArm.probes.cname.status, "partial");
    const highlights = buildReportHighlightsV3(report.leadArm);
    assert.ok(highlights.some((h) => h.id === "partial-capture"));
  }
});

test("labels restrict personal identifiers to contact data, distinguish first-party proxies, use accurate policy/zero-delta wording, and remove causality/fixed-redaction/dashes", () => {
  // 1. zip, gender, uid, user_id must NOT be labeled as personal-identifier fields;
  //    contact data (email, phone, name, street address) MUST still be detected.
  const beacons = summarizeBeaconEventsV3([
    {
      url: "https://analytics.shop.example/v1/t",
      method: "POST",
      postData: JSON.stringify({
        type: "identify",
        anonymousId: "anon-1",
        traits: { zip: "94105", gender: "f", uid: "u123", user_id: "u123" }
      }),
      thirdParty: false,
      phase: "passive-load"
    },
    {
      url: "https://metrics.shop.example/2/httpapi",
      method: "POST",
      postData: JSON.stringify({
        events: [{ event_type: "page_view", user_id: "u999", user_properties: { zip: "10001", gender: "m" } }]
      }),
      thirdParty: false,
      phase: "passive-load"
    },
    {
      url: "https://collect.shop.example/tr?id=111&ev=PageView&ud[zp]=94105&ud[ge]=m",
      method: "GET",
      thirdParty: false,
      phase: "passive-load"
    },
    {
      url: "https://collect.shop.example/tr?id=111&ev=Lead&ud[em]=abc&ud[ph]=123",
      method: "GET",
      thirdParty: false,
      phase: "passive-load"
    }
  ]);

  // First-party Segment and Amplitude proxies are first-party proxies, NOT identified server-side tagging products.
  const seg = beacons.find((b) => b.format === "segment");
  const amp = beacons.find((b) => b.format === "amplitude");
  const meta = beacons.find((b) => b.format === "meta-pixel");
  assert.ok(seg && amp && meta);
  assert.equal(seg.firstPartyEndpoint, true);
  assert.equal(seg.serverSideTagging, false, "first-party Segment proxy must not be labeled server-side tagging");
  assert.equal(amp.firstPartyEndpoint, true);
  assert.equal(amp.serverSideTagging, false, "first-party Amplitude proxy must not be labeled server-side tagging");
  assert.equal(meta.serverSideTagging, true, "first-party Meta CAPI Gateway stays identified server-side tagging");
  assert.deepEqual(seg.identifierCategories, [], `zip/gender/uid must not produce identifier categories: ${JSON.stringify(seg.identifierCategories)}`);
  assert.deepEqual(amp.identifierCategories, [], `Amplitude user_id/zip/gender must not produce identifier categories: ${JSON.stringify(amp.identifierCategories)}`);
  assert.deepEqual(meta.identifierCategories, ["email", "phone"], `Meta zip/gender must be excluded while email/phone stay: ${JSON.stringify(meta.identifierCategories)}`);

  // 2. Stored report with legacy non-contact categories (gender/external_id), policy gaps, and zero deltas
  const report = makeSyntheticReportV3({
    reportId: "20261126-33334444555566667777888899990000",
    comparisonArms: [
      makeSyntheticArmV3({
        armId: "gpc-enabled",
        label: "Global Privacy Control (Sec-GPC: 1)",
        conditions: {
          device: "desktop",
          gpcEnabled: true,
          shieldsMode: "off",
          consentMode: "observe",
          scrollCheck: true,
          activeInputProbe: true,
          policyCheck: false
        }
      })
    ]
  });
  report.leadArm.loadOutcome = "ok";
  report.leadArm.probes.network = { status: "complete" };
  report.leadArm.probes.beacons = { status: "complete" };
  report.leadArm.probes.policy = { status: "complete" };
  report.leadArm.beacons = [
    {
      platform: "Twilio Segment",
      product: "Segment (First-Party Proxy)",
      format: "segment",
      endpointHost: "seg.example.com",
      firstPartyEndpoint: true,
      serverSideTagging: false,
      phases: ["passive-load"],
      events: ["page"],
      scrollDepths: [],
      consentModeSignals: [],
      identifierCategories: ["gender", "external_id"],
      requests: 1,
      complete: true
    }
  ];
  report.leadArm.policy = {
    url: "https://example.com/privacy",
    fromIframe: false,
    language: "en",
    textLength: 5000,
    claims: [],
    mentionedEntities: [],
    unmentionedEntities: ["Google Analytics"]
  };
  report.comparisons = [
    {
      baselineArmId: report.leadArm.armId,
      variantArmId: report.comparisonArms[0]?.armId ?? "gpc-enabled",
      axis: "gpc",
      requestsDelta: 0,
      thirdPartyRequestsDelta: 0,
      thirdPartyDomainsDelta: 0,
      cookiesDelta: 0,
      beaconsDelta: 0,
      fingerprintKindsDelta: 0,
      keystrokeLeaksDelta: 0,
      entitiesRemoved: [],
      entitiesAdded: [],
      shieldsBlockedCount: 0
    }
  ];
  if (report.comparisonArms[0]) {
    report.comparisonArms[0].loadOutcome = "ok";
    report.comparisonArms[0].probes.network = { status: "complete" };
  }

  const highlights = buildReportHighlightsV3(report.leadArm);
  assert.equal(
    highlights.some((h) => h.id === "beacon-identifiers"),
    false,
    "non-contact categories (gender/external_id) must never produce a personal-identifier highlight"
  );
  const policyHl = highlights.find((h) => h.id === "policy-unmentioned-entities");
  assert.ok(policyHl, "policy highlight should be present");
  assert.match(policyHl.title, /check linked notices for 1 unmatched service name/i);
  assert.notEqual(highlights[0].id, policyHl.id);
  assert.equal(/not named in privacy policy/i.test(policyHl.title), false);

  const printHtml = renderReportV3PrintHtml(report);
  assert.match(printHtml, /<td>First-party<\/td>/);
  assert.match(printHtml, /no change/);
  assert.equal(printHtml.includes("—"), false, "print HTML must contain no em dashes");
  assert.equal(printHtml.includes("–"), false, "print HTML must contain no en dashes");

  const md = formatReportMarkdownV3(report);
  assert.match(md, /no change/);
  assert.equal(md.includes("—"), false, "Markdown report must contain no em dashes");

  const sarif = reportToSarifV3(report);
  assert.equal(
    sarif.runs[0].results.some((r) => r.ruleId === "SBL-BEACON-PII"),
    false,
    "SARIF must not emit SBL-BEACON-PII for non-contact categories"
  );
  const policySarif = sarif.runs[0].results.find((r) => r.ruleId === "SBL-POLICY-GAP");
  assert.ok(policySarif);
  assert.match(policySarif.message.text, /not found in the page that was read/i);

  const piiFail = evaluateFailOnRulesV3(report, null, ["beacon-pii"]);
  assert.equal(piiFail.length, 0, "beacon-pii gate must ignore non-contact categories");

  // 3. Rendered UI components across all tabs, scope drawer, dev mode, and comparable history diff must contain no "Causality" heading, no fixed "Redaction verified (v3)", and no em/en dashes.
  const prevHistoryReport = structuredClone(report);
  prevHistoryReport.leadArm.fingerprinting = [
    { kind: "canvas", count: 1, realms: ["main"], apis: ["canvas2d.toDataURL"], scriptDomains: ["fp.example"], evidence: {} }
  ];
  prevHistoryReport.leadArm.summary = buildArmSummaryV3(prevHistoryReport.leadArm);

  const nextReport = structuredClone(report);
  nextReport.reportId = "20261126-44445555666677778888999900001111";
  nextReport.scannedAt = "2026-11-26T13:00:00.000Z";
  nextReport.leadArm.fingerprinting = [];
  nextReport.leadArm.network = [
    nextReport.leadArm.network[0],
    {
      ...nextReport.leadArm.network[1],
      id: 2,
      url: "https://pixel.vendor.example/collect",
      domain: "pixel.vendor.example",
      registrableDomain: "vendor.example",
      entity: {
        entity: "Pixel Vendor",
        parentOrg: "Vendor Group",
        category: "advertising",
        region: "US",
        confidence: "curated",
        matchedDomain: "vendor.example"
      }
    },
    {
      ...nextReport.leadArm.network[1],
      id: 3,
      url: "https://metrics.adnetwork.example/event",
      domain: "metrics.adnetwork.example",
      registrableDomain: "adnetwork.example",
      entity: {
        entity: "Ad Metrics",
        parentOrg: "Ad Network Corp",
        category: "analytics",
        region: "US",
        confidence: "curated",
        matchedDomain: "adnetwork.example"
      }
    }
  ];
  nextReport.leadArm.cookies = [];
  nextReport.leadArm.summary = buildArmSummaryV3(nextReport.leadArm);

  const row = makeIndexedRowV3({
    reportId: prevHistoryReport.reportId,
    canonicalDomain: prevHistoryReport.canonicalDomain,
    scannedAt: prevHistoryReport.scannedAt
  });
  const nextRow = makeIndexedRowV3({
    reportId: nextReport.reportId,
    canonicalDomain: nextReport.canonicalDomain,
    scannedAt: nextReport.scannedAt
  });
  const catalog = getCatalogDirectoryV3();
  const historyDiff = diffScanReportsV3(prevHistoryReport, nextReport);
  assert.equal(
    historyDiff.comparability.status,
    "comparable",
    `expected comparable history diff pair, got ${JSON.stringify(historyDiff.comparability)}`
  );
  assert.ok(historyDiff.entitiesAdded.length > 0, "comparable history diff must exercise added entity chips");
  assert.ok(historyDiff.entitiesRemoved.length > 0, "comparable history diff must exercise removed entity chips");
  assert.ok(historyDiff.regressions.length > 0, "comparable history diff must exercise regression alerts list");
  assert.ok(historyDiff.improvements.length > 0, "comparable history diff must exercise improvements list");

  const historyWithDiffHtml = renderTsxComponent("app/_components/v3/SiteHistoryViewV3.tsx", "SiteHistoryViewV3", {
    domain: report.canonicalDomain,
    history: [nextRow, row],
    initialDiff: historyDiff
  });
  assert.match(historyWithDiffHtml, /Comparable evidence/);
  assert.match(historyWithDiffHtml, /Change in third-party domains/);
  assert.match(historyWithDiffHtml, /Observed additions or increases/);
  assert.match(historyWithDiffHtml, /Observed decreases/);
  assert.doesNotMatch(historyWithDiffHtml, /Observed Improvements/);
  assert.match(historyWithDiffHtml, /\+ Entity: Pixel Vendor/);
  assert.match(historyWithDiffHtml, /- Entity: Google Analytics/);

  const selfDiff = diffScanReportsV3(report, report);
  assert.notEqual(selfDiff.comparability.status, "comparable");
  const historySelfDiffHtml = renderTsxComponent("app/_components/v3/SiteHistoryViewV3.tsx", "SiteHistoryViewV3", {
    domain: report.canonicalDomain,
    history: [nextRow, row],
    initialDiff: selfDiff
  });
  assert.match(historySelfDiffHtml, /Not comparable|Insufficient evidence/i);

  const allReportTabs = ["requests", "beacons", "cookies", "privacy-signals", "policy"] as const;
  const renderedSurfaces: [string, string][] = [
    [
      "ReportViewV3 (default)",
      renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
        report
      })
    ],
    ...allReportTabs.map(
      (tab): [string, string] => [
        `ReportViewV3 (tab=${tab}, scope+dev)`,
        renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
          report,
          initialTab: tab,
          initialScopeOpen: true,
          initialDevMode: true
        })
      ]
    ),
    [
      "SiteHistoryViewV3 (default)",
      renderTsxComponent("app/_components/v3/SiteHistoryViewV3.tsx", "SiteHistoryViewV3", {
        domain: report.canonicalDomain,
        history: [nextRow, row]
      })
    ],
    ["SiteHistoryViewV3 (with comparable diff)", historyWithDiffHtml],
    ["SiteHistoryViewV3 (with self-diff / not comparable)", historySelfDiffHtml],
    [
      "CorpusExplorerV3",
      renderTsxComponent("app/_components/v3/CorpusExplorerV3.tsx", "CorpusExplorerV3", {
        initialItems: [row]
      })
    ],
    [
      "DeepCorpusSection",
      renderTsxComponent("app/_components/v3/DeepCorpusSection.tsx", "DeepCorpusSection", {
        initialItems: [row]
      })
    ],
    [
      "CatalogExplorerV3",
      renderTsxComponent("app/_components/v3/CatalogExplorerV3.tsx", "CatalogExplorerV3", {
        entries: catalog.entries.slice(0, 5),
        parentOrgs: catalog.parentOrgs.slice(0, 5),
        totalDomains: catalog.stats.domains
      })
    ]
  ];
  for (const [name, html] of renderedSurfaces) {
    assert.equal(html.includes("Redaction verified (v3)"), false, `${name} must not render fixed Redaction verified (v3)`);
    assert.equal(html.includes("Interactive Causality"), false, `${name} must not render Causality heading`);
    assert.equal(html.includes("—"), false, `${name} must not render em dash`);
    assert.equal(html.includes("–"), false, `${name} must not render en dash`);
  }
});

test("each three-visit launch order has one assignment and a single visit needs no draw", () => {
  assert.deepEqual(visitLaunchOrder(1, () => assert.fail("unexpected draw")), [0]);
  const seen = new Set<string>();
  for (const first of [0, 1, 2]) for (const next of [0, 1]) {
    const order = visitLaunchOrder(3, limit => limit === 3 ? first : next);
    seen.add(order.join(""));
  }
  assert.deepEqual([...seen].sort(), ["012", "021", "102", "120", "201", "210"]);
});

test("comparison arms keep their intervention labels when the lead arm uses a consent mode", async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html><head><title>Consent Lead Label Fixture</title></head><body>
      <h1>Consent Lead Label Fixture</h1>
      <div id="cookie-banner" role="dialog">
        <p>We use cookies and privacy settings on this page.</p>
        <button id="accept-all" type="button" style="width:120px;height:36px">Accept All</button>
        <button id="reject-all" type="button" style="width:120px;height:36px">Reject All</button>
      </div>
    </body></html>`);
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const baseUrl = `http://127.0.0.1:${addr.port}/`;

  try {
    const report = await scanSiteV3(
      {
        url: baseUrl,
        consentMode: "accept-all",
        comparisons: ["shields-standard", "gpc"],
        scrollCheck: false,
        activeInputProbe: false,
        policyCheck: false
      },
      {
        allowLoopbackFixture: true,
        passiveDwellMs: 250,
        resolveCnameChain: async () => ({ chain: [], terminated: true })
      }
    );

    assert.equal(report.leadArm.label, "Consent: Accept All clicked");
    const visits = [report.leadArm, ...report.comparisonArms];
    assert.deepEqual(visits.map(a => a.armId), ["baseline", "shields-standard", "gpc-enabled"]);
    const starts = visits.map(a => a.capture!).sort((a,b) => a.launchOrder! - b.launchOrder!);
    assert.deepEqual(starts.map(s => s.launchOrder), [1, 2, 3]);
    assert.ok(starts.every((s,i) => !i || s.startOffsetMs! >= starts[i-1].startOffsetMs!));
    assert.ok(starts.every(s => s.networkCutoffMs > 0 && s.attempt === 1));
    const shieldsArm = report.comparisonArms.find((a) => a.armId === "shields-standard");
    const gpcArm = report.comparisonArms.find((a) => a.armId === "gpc-enabled");
    assert.ok(shieldsArm, "expected shields-standard comparison arm");
    assert.ok(gpcArm, "expected gpc-enabled comparison arm");
    assert.equal(shieldsArm.label, "Brave Shields (Standard)");
    assert.equal(gpcArm.label, "Global Privacy Control (Sec-GPC: 1)");

    const rejectReport = await scanSiteV3(
      {
        url: baseUrl,
        consentMode: "reject-all",
        comparisons: ["shields-standard", "gpc"],
        scrollCheck: false,
        activeInputProbe: false,
        policyCheck: false
      },
      {
        allowLoopbackFixture: true,
        passiveDwellMs: 250,
        resolveCnameChain: async () => ({ chain: [], terminated: true })
      }
    );

    assert.equal(rejectReport.leadArm.label, "Consent: Reject All clicked");
    const rejectShieldsArm = rejectReport.comparisonArms.find((a) => a.armId === "shields-standard");
    const rejectGpcArm = rejectReport.comparisonArms.find((a) => a.armId === "gpc-enabled");
    assert.ok(rejectShieldsArm, "expected shields-standard comparison arm on reject-all lead");
    assert.ok(rejectGpcArm, "expected gpc-enabled comparison arm on reject-all lead");
    assert.equal(rejectShieldsArm.label, "Brave Shields (Standard)");
    assert.equal(rejectGpcArm.label, "Global Privacy Control (Sec-GPC: 1)");
  } finally {
    await closeSharedBrowserV3();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("dedicated worker OffscreenCanvas fingerprinting reaches the report through the reference observer, and unobserved workers mark fingerprinting partial", async (t) => {
  const server = http.createServer((req, res) => {
    if (req.url === "/fp-worker.js") {
      res.writeHead(200, { "content-type": "application/javascript; charset=utf-8" });
      res.end(`
        (async () => {
          const canvas = new OffscreenCanvas(240, 60);
          const ctx = canvas.getContext("2d");
          ctx.font = "16px sans-serif";
          ctx.fillText("WorkerFingerprintSample0123456789", 10, 30);
          await canvas.convertToBlob();
          postMessage("done");
        })();
      `);
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html><head><title>Worker Canvas Fixture</title></head><body>
      <h1>Worker Canvas Fixture</h1>
      <script>
        const w = new Worker("/fp-worker.js");
        w.onmessage = () => { window.__workerCanvasDone = true; };
      </script>
    </body></html>`);
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const baseUrl = `http://127.0.0.1:${addr.port}/`;
  const plainBrowser = await chromium.launch({ headless: true });

  t.after(async () => {
    await plainBrowser.close();
    await closeSharedBrowserV3();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  // 1. Default shared browser reads the reference fingerprint observer in dedicated workers too.
  const report = await scanSiteV3(
    {
      url: baseUrl,
      scrollCheck: false,
      activeInputProbe: false,
      policyCheck: false
    },
    {
      allowLoopbackFixture: true,
      passiveDwellMs: 500,
      resolveCnameChain: async () => ({ chain: [], terminated: true })
    }
  );

  const canvasDetection = report.leadArm.fingerprinting.find((d) => d.kind === "canvas");
  assert.ok(
    canvasDetection,
    `expected dedicated worker OffscreenCanvas fingerprinting to reach leadArm.fingerprinting, got ${JSON.stringify(report.leadArm.fingerprinting)}`
  );
  assert.deepEqual(canvasDetection.realms, ["dedicated-worker"]);
  assert.equal(report.leadArm.probes.fingerprinting.status, "complete");

  // 2. When a browser has no DevTools worker channel, a running worker marks fingerprinting partial.
  const fallbackReport = await scanSiteV3(
    {
      url: baseUrl,
      scrollCheck: false,
      activeInputProbe: false,
      policyCheck: false
    },
    {
      browser: plainBrowser,
      allowLoopbackFixture: true,
      passiveDwellMs: 500,
      resolveCnameChain: async () => ({ chain: [], terminated: true })
    }
  );
  assert.equal(fallbackReport.leadArm.probes.fingerprinting.status, "partial");
  assert.equal(fallbackReport.leadArm.probes.fingerprinting.reason, "worker-fingerprinting-unobserved");
});

test("the typing test excludes sibling subdomains of the typed frame and reports readback-failed frames as not tested", async (t) => {
  // 1. Unit check: sibling host of the same registrable domain is excluded; distinct third party is caught.
  const canary = createKeystrokeCanaryV3("c200112233445566");
  const encodings = buildSentinelEncodingsV3(canary);
  const leaks = detectKeystrokeLeaksV3(
    encodings,
    [
      {
        domain: "api.vendor.example",
        registrableDomain: "vendor.example",
        thirdParty: true,
        url: `https://api.vendor.example/submit?v=${canary}`,
        phase: "active-input"
      },
      {
        domain: "ingest.other-tracker.example",
        registrableDomain: "other-tracker.example",
        thirdParty: true,
        url: `https://ingest.other-tracker.example/collect?v=${canary}`,
        phase: "active-input"
      }
    ],
    { typedFrameOrigin: "https://widget.vendor.example" }
  );
  assert.equal(leaks.length, 1, `expected sibling vendor subdomain excluded, got ${JSON.stringify(leaks)}`);
  assert.equal(leaks[0].domain, "ingest.other-tracker.example");

  // 2. Real-browser sibling-subdomain fixture: page on 127.0.0.1 embeds iframe on widget.vendor.localhost
  //    posting typed value to api.vendor.localhost (same registrable domain vendor.localhost -> no leak).
  assert.equal(partyKey("widget.vendor.localhost"), "vendor.localhost");
  assert.equal(partyKey("api.vendor.localhost"), "vendor.localhost");
  let siblingApiHit = false;
  const server = http.createServer((req, res) => {
    if (req.url === "/widget-frame") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><html><body>
        <input id="w-email" type="email" name="email" style="width:200px;height:30px;" />
        <script>
          const port = location.port;
          document.getElementById("w-email").addEventListener("input", (e) => {
            fetch("http://api.vendor.localhost:" + port + "/sibling-save", {
              method: "POST",
              mode: "no-cors",
              body: e.target.value
            });
          });
        </script>
      </body></html>`);
      return;
    }
    if (req.url === "/sibling-save") {
      siblingApiHit = true;
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.url === "/revert-frame") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><html><body>
        <input id="revert-input" type="email" name="email" style="width:200px;height:30px;" />
        <script>
          document.getElementById("revert-input").addEventListener("input", (e) => {
            e.target.value = "";
          });
        </script>
      </body></html>`);
      return;
    }
    if (req.url === "/mixed-revert") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><html><body>
        <h1>Mixed Frame Readback Fixture</h1>
        <input id="ok-email" type="email" name="email" style="width:200px;height:30px;" />
        <iframe src="/revert-frame" width="320" height="120"></iframe>
      </body></html>`);
      return;
    }
    if (req.url === "/revert-only") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><html><body>
        <h1>Readback Failure Fixture</h1>
        <input id="revert-only" type="email" name="email" style="width:200px;height:30px;" />
        <script>
          document.getElementById("revert-only").addEventListener("input", (e) => {
            e.target.value = "";
          });
        </script>
      </body></html>`);
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html><body>
      <h1>Sibling Subdomain Widget Fixture</h1>
      <iframe id="widget" src="http://widget.vendor.localhost:${(server.address() as { port: number }).port}/widget-frame" width="320" height="120"></iframe>
    </body></html>`);
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  t.after(async () => {
    await closeSharedBrowserV3();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const siblingReport = await scanSiteV3(
    {
      url: `http://127.0.0.1:${addr.port}/`,
      scrollCheck: false,
      activeInputProbe: true,
      policyCheck: false
    },
    {
      allowLoopbackFixture: true,
      passiveDwellMs: 300,
      inputDwellMs: 400,
      resolveCnameChain: async () => ({ chain: [], terminated: true })
    }
  );
  assert.equal(siblingApiHit, true, "widget iframe must post to sibling api.localhost");
  assert.equal(siblingReport.leadArm.keystrokes.fieldsTyped, 1);
  assert.equal(
    siblingReport.leadArm.keystrokes.leaks.length,
    0,
    `sibling subdomain post must not be reported as third-party leak: ${JSON.stringify(siblingReport.leadArm.keystrokes.leaks)}`
  );

  // 3. Real-browser readback-failure fixture: eligible input reverts value -> reported as not tested (input-readback-failed).
  const revertReport = await scanSiteV3(
    {
      url: `http://127.0.0.1:${addr.port}/revert-only`,
      scrollCheck: false,
      activeInputProbe: true,
      policyCheck: false
    },
    {
      allowLoopbackFixture: true,
      passiveDwellMs: 250,
      inputDwellMs: 250,
      resolveCnameChain: async () => ({ chain: [], terminated: true })
    }
  );
  assert.equal(revertReport.leadArm.keystrokes.fieldsTyped, 0);
  assert.equal(revertReport.leadArm.probes.keystrokes.status, "skipped");
  assert.equal(revertReport.leadArm.probes.keystrokes.reason, "input-readback-failed");

  // 4. Two-frame fixture where main frame succeeds and an iframe fails readback -> partial with input-readback-failed.
  const mixedReport = await scanSiteV3(
    {
      url: `http://127.0.0.1:${addr.port}/mixed-revert`,
      scrollCheck: false,
      activeInputProbe: true,
      policyCheck: false
    },
    {
      allowLoopbackFixture: true,
      passiveDwellMs: 250,
      inputDwellMs: 250,
      resolveCnameChain: async () => ({ chain: [], terminated: true })
    }
  );
  assert.equal(mixedReport.leadArm.keystrokes.fieldsTyped, 1);
  assert.equal(mixedReport.leadArm.probes.keystrokes.status, "partial");
  assert.equal(mixedReport.leadArm.probes.keystrokes.reason, "input-readback-failed");
});

test("fingerprint script attribution never blames an unrelated benign script in the same API family", async (t) => {
  const server = http.createServer((req, res) => {
    if (req.url === "/benign.js") {
      res.writeHead(200, { "content-type": "application/javascript; charset=utf-8" });
      res.end(`(() => {
        // Benign emoji feature check on a tiny canvas (<16x16, <10 chars) + benign RTCPeerConnection constructor
        const c = document.createElement("canvas");
        c.width = 12;
        c.height = 12;
        const ctx = c.getContext("2d");
        ctx.fillText("ok", 1, 10);
        c.toDataURL();
        try { new RTCPeerConnection(); } catch {}
      })();`);
      return;
    }
    if (req.url === "/fp.js") {
      res.writeHead(200, { "content-type": "application/javascript; charset=utf-8" });
      res.end(`(() => {
        // Real canvas fingerprint (>=16x16, >=10 distinct chars) + WebRTC data channel
        const c = document.createElement("canvas");
        c.width = 240;
        c.height = 60;
        const ctx = c.getContext("2d");
        ctx.font = "16px sans-serif";
        ctx.fillText("FingerprintPayload0123456789", 10, 30);
        c.toDataURL();
        try {
          const pc = new RTCPeerConnection();
          pc.createDataChannel("fp");
        } catch {}
      })();`);
      return;
    }
    const port = (server.address() as { port: number }).port;
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html><head><title>Two Script FP Fixture</title></head><body>
      <h1>Two Script FP Fixture</h1>
      <script src="http://benign.localhost:${port}/benign.js"></script>
      <script src="http://fp.localhost:${port}/fp.js"></script>
    </body></html>`);
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  t.after(async () => {
    await closeSharedBrowserV3();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const report = await scanSiteV3(
    {
      url: `http://127.0.0.1:${addr.port}/`,
      scrollCheck: false,
      activeInputProbe: false,
      policyCheck: false
    },
    {
      allowLoopbackFixture: true,
      passiveDwellMs: 300,
      resolveCnameChain: async () => ({ chain: [], terminated: true })
    }
  );

  const canvasDet = report.leadArm.fingerprinting.find((f) => f.kind === "canvas");
  assert.ok(canvasDet, "expected real canvas fingerprint detection");
  assert.equal(
    canvasDet.scriptDomains.includes("benign.localhost"),
    false,
    `benign emoji canvas script must not be attributed to canvas fingerprint: ${JSON.stringify(canvasDet.scriptDomains)}`
  );
  assert.equal(canvasDet.scriptDomains.includes("fp.localhost"), true);

  const rtcDet = report.leadArm.fingerprinting.find((f) => f.kind === "webrtc");
  assert.ok(rtcDet, "expected real WebRTC fingerprint detection");
  assert.deepEqual(
    rtcDet.scriptDomains,
    [],
    `webrtc detection must not attribute API-family scripts: ${JSON.stringify(rtcDet.scriptDomains)}`
  );

  const fpHighlight = buildReportHighlightsV3(report.leadArm).find((h) => h.id === "fingerprinting-and-replay");
  assert.ok(fpHighlight, "expected fingerprinting highlight");
  assert.doesNotMatch(fpHighlight.detail, /benign\.localhost| from /i);
});

test("dedicated worker network requests are captured so comparisons stay intact, while unattached workers still mark network partial", async (t) => {
  let workerHits = 0;
  const server = http.createServer((req, res) => {
    if (req.url === "/net-worker.js") {
      res.writeHead(200, { "content-type": "application/javascript; charset=utf-8" });
      res.end(`fetch("/from-dedicated-worker").then(() => postMessage("ok")).catch(() => postMessage("err"));`);
      return;
    }
    if (req.url === "/from-dedicated-worker") {
      workerHits += 1;
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html><head><title>Worker Network Fixture</title></head><body>
      <h1>Worker Network Fixture</h1>
      <script>
        const w = new Worker("/net-worker.js");
        w.onmessage = () => { window.__workerNetDone = true; };
      </script>
    </body></html>`);
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const baseUrl = `http://127.0.0.1:${addr.port}/`;
  const plainBrowser = await chromium.launch({ headless: true });

  t.after(async () => {
    await plainBrowser.close();
    await closeSharedBrowserV3();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  // 1. Default shared browser attaches to paused dedicated worker targets, captures /from-dedicated-worker,
  //    keeps network coverage complete, and preserves comparison deltas.
  const report = await scanSiteV3(
    {
      url: baseUrl,
      comparisons: ["gpc"],
      scrollCheck: false,
      activeInputProbe: false,
      policyCheck: false
    },
    {
      allowLoopbackFixture: true,
      passiveDwellMs: 500,
      resolveCnameChain: async () => ({ chain: [], terminated: true })
    }
  );
  assert.ok(workerHits >= 2, `expected both arms to fetch /from-dedicated-worker, got ${workerHits}`);
  const workerReqs = report.leadArm.network.filter((r) => r.url.includes("/from-dedicated-worker"));
  assert.equal(
    workerReqs.length,
    1,
    `expected exactly 1 network row for /from-dedicated-worker, got ${workerReqs.length}`
  );
  const workerReq = workerReqs[0];
  assert.ok(workerReq, "expected /from-dedicated-worker to be captured in leadArm.network");
  assert.equal(workerReq.initiator?.workerType, "dedicated");
  assert.equal(report.leadArm.probes.network.status, "complete");
  assert.equal(report.comparisons.length, 1, "comparison delta should remain available when worker requests are captured");

  // 2. When a browser exposes no DevTools worker channel, worker traffic cannot be captured and network stays partial.
  const fallback = await scanSiteV3(
    {
      url: baseUrl,
      comparisons: ["gpc"],
      scrollCheck: false,
      activeInputProbe: false,
      policyCheck: false
    },
    {
      browser: plainBrowser,
      allowLoopbackFixture: true,
      passiveDwellMs: 500,
      resolveCnameChain: async () => ({ chain: [], terminated: true })
    }
  );
  assert.equal(fallback.leadArm.probes.network.status, "partial");
  assert.equal(fallback.leadArm.probes.network.reason, "worker-requests-unobserved");
  assert.equal(fallback.comparisons.length, 0);
});

test("missing ad-block engine marks list-based checks unavailable on every arm and does not record a navigation error on the Shields stub", async (t) => {
  const server = http.createServer((req, res) => {
    if (req.url === "/tracker.js") {
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
      res.end("window.__t = 1;");
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html lang="en"><body>
      <h1>Adblock Engine Unavailable Fixture</h1>
      <script src="http://localhost:${(server.address() as { port: number }).port}/tracker.js"></script>
    </body></html>`);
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
      comparisons: ["shields-standard"],
      scrollCheck: false,
      activeInputProbe: false,
      policyCheck: false
    },
    {
      adblockEngine: null,
      allowLoopbackFixture: true,
      passiveDwellMs: 300,
      resolveCnameChain: async () => ({ chain: [], terminated: true })
    }
  );

  // 1. Shields stub must NOT record a navigation error.
  const shieldsArm = report.comparisonArms[0];
  assert.ok(shieldsArm, "expected shields-standard comparison arm");
  assert.equal(shieldsArm.loadOutcome, "unavailable", "Shields stub must record loadOutcome unavailable, not navigation-error");
  assert.notEqual(shieldsArm.loadOutcome, "navigation-error");
  assert.equal(shieldsArm.probes.network.status, "unavailable");
  assert.equal(shieldsArm.probes.network.reason, "adblock-engine-unavailable");
  assert.equal(
    (shieldsArm.probes as Record<string, { status: string; reason?: string }>).adblockLists?.status,
    "unavailable"
  );

  // 2. Baseline arm must mark list-based checks unavailable (never 0 matched / complete).
  assert.equal(report.leadArm.loadOutcome, "ok");
  assert.equal(
    (report.leadArm.probes as Record<string, { status: string; reason?: string }>).adblockLists?.status,
    "unavailable",
    "baseline arm must mark adblockLists probe unavailable when ad-block engine is missing"
  );
  assert.equal(
    (report.leadArm.probes as Record<string, { status: string; reason?: string }>).adblockLists?.reason,
    "adblock-engine-unavailable"
  );
  assert.equal(report.leadArm.probes.cname.status, "partial");
  assert.equal(report.leadArm.probes.cname.reason, "adblock-engine-unavailable");
  assert.equal(report.provenance.engineVersions.filterListsDigest, "unavailable");

  // 3. Highlights, rendered report HTML, PDF HTML, and Markdown must not present 0 list matches as complete.
  const highlights = buildReportHighlightsV3(report.leadArm);
  assert.ok(
    highlights.some((h) => h.id === "adblock-lists-unavailable"),
    `expected adblock-lists-unavailable highlight, got ${highlights.map((h) => h.id).join(", ")}`
  );
  for (const h of highlights) {
    assert.doesNotMatch(h.detail, /matched 0 standard \/ 0 aggressive/i);
  }
  const html = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", { report });
  assert.doesNotMatch(html, /Shields matched: 0 std \/ 0 agg/);
  assert.match(html, /Shields filter lists unavailable/i);
  const pdfHtml = renderReportV3PrintHtml(report);
  assert.match(pdfHtml, /adblockLists|Unavailable/);
  const md = formatReportMarkdownV3(report);
  assert.match(md, /\| Shields matched \(Std \/ Agg\) \| Unavailable \|/);
});

test("consent verification records click time with settle window on delayed-update and Quantcast-shaped fixtures", async (t) => {
  // 1. Delayed-update fixture: sends gcs=G100 on load and +30ms after Accept click
  //    (in-flight pre-update beacon), then sends gcs=G111 at +450ms after click.
  const delayedServer = http.createServer((req, res) => {
    const url = req.url ?? "/";
    if (url === "/" || url.startsWith("/?")) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><html lang="en"><body>
        <h1>Delayed Consent Update Fixture</h1>
        <div id="cookie-banner" role="dialog" style="position:fixed;bottom:0;left:0;right:0;background:#fff;padding:16px;">
          <p>We use cookies for analytics and advertising.</p>
          <button id="onetrust-accept-btn-handler" style="width:160px;height:40px;">Accept All</button>
          <button id="onetrust-reject-all-handler" style="width:160px;height:40px;">Reject All</button>
        </div>
        <script>
          fetch("/g/collect?v=2&tid=G-DELAY1&en=page_view&gcs=G100");
          document.getElementById("onetrust-accept-btn-handler").addEventListener("click", () => {
            // In-flight beacon with pre-update consent state right after click
            setTimeout(() => {
              fetch("/g/collect?v=2&tid=G-DELAY1&en=scroll&gcs=G100");
            }, 30);
            // Delayed async consent update finishes and emits granted beacon
            setTimeout(() => {
              fetch("/g/collect?v=2&tid=G-DELAY1&en=user_engagement&gcs=G111");
            }, 450);
          });
        </script>
      </body></html>`);
      return;
    }
    res.writeHead(204);
    res.end();
  });

  // 2a. Quantcast-shaped save-only fixture:
  //     Layer 1 has button[mode='secondary']="MORE OPTIONS" (NOT Reject All) and button[mode='primary']="AGREE".
  //     Layer 2 has ONLY button[mode='secondary']="SAVE & EXIT" (NOT Reject All).
  const quantcastSaveOnlyServer = http.createServer((req, res) => {
    const url = req.url ?? "/";
    if (url === "/" || url.startsWith("/?")) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><html lang="en"><body>
        <h1>Quantcast Save-Only Fixture</h1>
        <div class="qc-cmp2-summary-buttons" style="position:fixed;bottom:0;left:0;right:0;background:#fff;padding:16px;">
          <p>We value your privacy and use cookies.</p>
          <button mode="secondary" id="qc-more" style="width:160px;height:40px;">MORE OPTIONS</button>
          <button mode="primary" id="qc-agree" style="width:160px;height:40px;">AGREE</button>
        </div>
        <div class="qc-cmp2-buttons-desktop" id="qc-layer2" style="display:none;position:fixed;top:20px;left:20px;background:#eee;padding:16px;">
          <button mode="secondary" id="qc-save" style="width:160px;height:40px;">SAVE &amp; EXIT</button>
          <button mode="primary" id="qc-accept2" style="width:160px;height:40px;">ACCEPT ALL</button>
        </div>
        <script>
          document.getElementById("qc-more").addEventListener("click", () => {
            document.getElementById("qc-layer2").style.display = "block";
          });
        </script>
      </body></html>`);
      return;
    }
    res.writeHead(204);
    res.end();
  });

  // 2b. Quantcast-shaped 2-layer reject fixture:
  //     Clicking "MORE OPTIONS" fires a pre-click gcs=G111 beacon inside the consent-choice phase.
  //     Clicking Layer-2 "REJECT ALL" fires an async gcs=G100 beacon and updates __tcfapi at +450ms.
  const quantcastRejectServer = http.createServer((req, res) => {
    const url = req.url ?? "/";
    if (url === "/" || url.startsWith("/?")) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><html lang="en"><body>
        <h1>Quantcast Two-Layer Reject Fixture</h1>
        <div class="qc-cmp2-summary-buttons" style="position:fixed;bottom:0;left:0;right:0;background:#fff;padding:16px;">
          <p>We value your privacy and use cookies.</p>
          <button mode="secondary" id="qc-more" style="width:160px;height:40px;">MORE OPTIONS</button>
          <button mode="primary" id="qc-agree" style="width:160px;height:40px;">AGREE</button>
        </div>
        <div class="qc-cmp2-buttons-desktop" id="qc-layer2" style="display:none;position:fixed;top:20px;left:20px;background:#eee;padding:16px;">
          <button mode="secondary" id="qc-reject" style="width:160px;height:40px;">REJECT ALL</button>
          <button mode="primary" id="qc-accept2" style="width:160px;height:40px;">ACCEPT ALL</button>
        </div>
        <script>
          let tcfConsents = { "1": true, "2": true };
          window.__tcfapi = (cmd, _ver, cb) => {
            if (cmd === "getTCData") {
              cb({ gdprApplies: true, eventStatus: "useractioncomplete", purpose: { consents: tcfConsents, legitimateInterests: { "1": false, "2": false } } }, true);
            }
          };
          document.getElementById("qc-more").addEventListener("click", () => {
            // Fires BEFORE the Layer-2 Reject All click, inside the consent-choice phase!
            fetch("/g/collect?v=2&tid=G-QCREJ1&en=page_view&gcs=G111");
            document.getElementById("qc-layer2").style.display = "block";
          });
          document.getElementById("qc-reject").addEventListener("click", () => {
            // Async settle update after Reject All click
            setTimeout(() => {
              tcfConsents = { "1": false, "2": false };
              fetch("/g/collect?v=2&tid=G-QCREJ1&en=user_engagement&gcs=G100");
            }, 450);
          });
        </script>
      </body></html>`);
      return;
    }
    res.writeHead(204);
    res.end();
  });

  await Promise.all([
    new Promise<void>((resolve) => delayedServer.listen(0, "127.0.0.1", resolve)),
    new Promise<void>((resolve) => quantcastSaveOnlyServer.listen(0, "127.0.0.1", resolve)),
    new Promise<void>((resolve) => quantcastRejectServer.listen(0, "127.0.0.1", resolve))
  ]);
  const delayedAddr = delayedServer.address();
  const qcSaveAddr = quantcastSaveOnlyServer.address();
  const qcRejAddr = quantcastRejectServer.address();
  assert.ok(delayedAddr && typeof delayedAddr !== "string");
  assert.ok(qcSaveAddr && typeof qcSaveAddr !== "string");
  assert.ok(qcRejAddr && typeof qcRejAddr !== "string");

  t.after(async () => {
    await closeSharedBrowserV3();
    await Promise.all([
      new Promise<void>((resolve) => delayedServer.close(() => resolve())),
      new Promise<void>((resolve) => quantcastSaveOnlyServer.close(() => resolve())),
      new Promise<void>((resolve) => quantcastRejectServer.close(() => resolve()))
    ]);
  });

  // 1. Delayed-update Accept All: must ignore pre-settle G100 and verify settled G111.
  const delayedReport = await scanSiteV3(
    {
      url: `http://127.0.0.1:${delayedAddr.port}/`,
      consentMode: "accept-all",
      scrollCheck: false,
      activeInputProbe: false,
      policyCheck: false
    },
    { allowLoopbackFixture: true, passiveDwellMs: 250, resolveCnameChain: async () => ({ chain: [], terminated: true }) }
  );
  assert.equal(delayedReport.leadArm.consent.interaction.clicked, true);
  assert.equal(
    typeof (delayedReport.leadArm.consent.interaction as { clickedAtMs?: number }).clickedAtMs,
    "number",
    "consent interaction must record clickedAtMs"
  );
  assert.equal(
    delayedReport.leadArm.consent.verification.consistency,
    "verified",
    `expected delayed-update Accept All to verify settled G111 instead of pre-settle G100, got ${delayedReport.leadArm.consent.verification.consistency} (${JSON.stringify(delayedReport.leadArm.consent.verification.googleConsentMode)})`
  );

  // 2a. Quantcast save-only: "MORE OPTIONS" is settings (not reject), "SAVE & EXIT" is not reject.
  const qcSaveReport = await scanSiteV3(
    {
      url: `http://127.0.0.1:${qcSaveAddr.port}/`,
      scrollCheck: false,
      activeInputProbe: false,
      policyCheck: false,
      comparisons: ["consent-reject"]
    },
    { allowLoopbackFixture: true, passiveDwellMs: 250, resolveCnameChain: async () => ({ chain: [], terminated: true }) }
  );
  const qcSaveArm = qcSaveReport.comparisonArms.find((a) => a.armId === "consent-reject");
  assert.ok(qcSaveArm);
  assert.equal(qcSaveArm.consent.banner.cmp, "Quantcast Choice");
  assert.equal(qcSaveArm.consent.banner.hasFirstLayerReject, false, "MORE OPTIONS must not count as first-layer reject");
  assert.equal(qcSaveArm.consent.banner.hasSettingsEntry, true, "MORE OPTIONS must count as settings entry");
  assert.equal(qcSaveArm.consent.interaction.clicked, false, "SAVE & EXIT must not count as Reject All clicked");
  assert.equal(qcSaveReport.comparisons.length, 0);

  // 2b. Quantcast two-layer reject: pre-click G111 on "MORE OPTIONS" must not contradict Layer-2 Reject All.
  const qcRejReport = await scanSiteV3(
    {
      url: `http://127.0.0.1:${qcRejAddr.port}/`,
      consentMode: "reject-all",
      scrollCheck: false,
      activeInputProbe: false,
      policyCheck: false
    },
    { allowLoopbackFixture: true, passiveDwellMs: 250, resolveCnameChain: async () => ({ chain: [], terminated: true }) }
  );
  assert.equal(qcRejReport.leadArm.consent.banner.cmp, "Quantcast Choice");
  assert.equal(qcRejReport.leadArm.consent.interaction.clicked, true);
  assert.equal(qcRejReport.leadArm.consent.interaction.layer, 2);
  assert.equal(
    qcRejReport.leadArm.consent.verification.consistency,
    "verified",
    `expected Quantcast Layer-2 Reject All to ignore pre-click G111 and verify settled G100, got ${qcRejReport.leadArm.consent.verification.consistency} (${JSON.stringify(qcRejReport.leadArm.consent.verification.googleConsentMode)})`
  );
});

test("v3 leaves listener attribution disabled, while canvas bounds mark it partial", async (t) => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    if (req.url === "/canvas-bounded") {
      res.end(`<!doctype html><html><head><title>Canvas Bounded Fixture</title></head><body>
        <h1>Canvas Bounded Fixture</h1>
        <script>
          for (let i = 0; i < 270; i++) {
            const c = document.createElement("canvas");
            c.width = 40;
            c.height = 20;
            const ctx = c.getContext("2d");
            if (ctx) ctx.fillText("s" + i, 2, 12);
          }
        </script>
      </body></html>`);
      return;
    }
    if (req.url === "/both-canvas-bounds") {
      res.end(`<!doctype html><html><head><title>Both Canvas Bounds Fixture</title></head><body>
        <h1>Both Canvas Bounds Fixture</h1>
        <script>
          for (let i = 0; i < 270; i++) {
            const c = document.createElement("canvas");
            c.width = 40;
            c.height = 20;
            const ctx = c.getContext("2d");
            if (ctx) {
              ctx.fillText("s" + i, 2, 12);
              if (i === 0) ctx.measureText("x".repeat(5000));
            }
          }
        </script>
      </body></html>`);
      return;
    }
    res.end(`<!doctype html><html><head><title>Listener Attribution Saturated Fixture</title></head><body>
      <h1>Listener Attribution Saturated Fixture</h1>
      <script>
        function recurse(depth) {
          if (depth > 0) return recurse(depth - 1);
          window.addEventListener("mousemove", function () {});
        }
        setTimeout(function () { recurse(560); }, 0);
      </script>
    </body></html>`);
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");

  // Capture the exact observer snapshots read by scanSiteV3 itself (no separate
  // observer run) while preserving acquireSharedBrowser()'s DevTools channel.
  type CapturedSnapshot = {
    listenerAttributionLost?: boolean;
    canvasEvidenceBounded?: boolean;
    canvasFontEvidenceBounded?: boolean;
  };
  let capturedSnapshots: CapturedSnapshot[] = [];
  await closeSharedBrowserV3();
  const originalLaunch = chromium.launch.bind(chromium);
  chromium.launch = (async (options?: Parameters<typeof chromium.launch>[0]) => {
    const launched = await originalLaunch(options);
    const origNewContext = launched.newContext.bind(launched);
    launched.newContext = async (...args: Parameters<Browser["newContext"]>) => {
      const ctx = await origNewContext(...args);
      const origNewPage = ctx.newPage.bind(ctx);
      ctx.newPage = async () => {
        const page = await origNewPage();
        const wrappedFrames = new WeakSet<object>();
        const wrapFrame = (frame: ReturnType<typeof page.mainFrame>) => {
          if (wrappedFrames.has(frame)) return frame;
          wrappedFrames.add(frame);
          const origEval = frame.evaluate.bind(frame);
          frame.evaluate = (async (pageFunction: unknown, arg?: unknown) => {
            const value = await origEval(pageFunction as never, arg as never);
            if (String(pageFunction).includes("__siteBehaviorLabFingerprintSnapshot") && value) {
              const parsed = (typeof value === "string" ? JSON.parse(value) : value) as CapturedSnapshot;
              capturedSnapshots.push(parsed);
            }
            return value;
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
    };
    return launched;
  }) as typeof chromium.launch;
  t.after(async () => {
    chromium.launch = originalLaunch;
    await closeSharedBrowserV3();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  capturedSnapshots = [];
  const listenerOnlyReport = await scanSiteV3(
    {
      url: `http://127.0.0.1:${addr.port}/`,
      scrollCheck: false,
      activeInputProbe: false,
      policyCheck: false
    },
    {
      allowLoopbackFixture: true,
      passiveDwellMs: 350,
      resolveCnameChain: async () => ({ chain: [], terminated: true })
    }
  );
  assert.ok(
    capturedSnapshots.length > 0 && capturedSnapshots.every((s) => !s.listenerAttributionLost),
    `scanner run on listener fixture must not instrument listeners, got ${JSON.stringify(capturedSnapshots)}`
  );
  assert.equal(
    capturedSnapshots.some((s) => s.canvasEvidenceBounded === true || s.canvasFontEvidenceBounded === true),
    false,
    "listener fixture must not trip canvas bounds"
  );
  assert.equal(
    listenerOnlyReport.leadArm.probes.fingerprinting.status,
    "complete",
    `listener attribution loss alone must leave v3 fingerprinting complete, got ${JSON.stringify(listenerOnlyReport.leadArm.probes.fingerprinting)}`
  );

  capturedSnapshots = [];
  const canvasBoundedReport = await scanSiteV3(
    {
      url: `http://127.0.0.1:${addr.port}/canvas-bounded`,
      scrollCheck: false,
      activeInputProbe: false,
      policyCheck: false
    },
    {
      allowLoopbackFixture: true,
      passiveDwellMs: 350,
      resolveCnameChain: async () => ({ chain: [], terminated: true })
    }
  );
  assert.equal(
    canvasBoundedReport.leadArm.probes.fingerprinting.status,
    "partial",
    `canvas evidence bound must still mark v3 fingerprinting partial, got ${JSON.stringify(canvasBoundedReport.leadArm.probes.fingerprinting)}`
  );
  assert.equal(canvasBoundedReport.leadArm.probes.fingerprinting.reason, "observer-summary-withheld");
  assert.equal(canvasBoundedReport.leadArm.probes.fingerprinting.omittedCount, 1);

  capturedSnapshots = [];
  const bothCanvasBoundsReport = await scanSiteV3(
    {
      url: `http://127.0.0.1:${addr.port}/both-canvas-bounds`,
      scrollCheck: false,
      activeInputProbe: false,
      policyCheck: false
    },
    {
      allowLoopbackFixture: true,
      passiveDwellMs: 350,
      resolveCnameChain: async () => ({ chain: [], terminated: true })
    }
  );
  assert.ok(
    capturedSnapshots.some((s) => s.canvasEvidenceBounded === true && s.canvasFontEvidenceBounded === true),
    `scanner run on /both-canvas-bounds must observe both canvas bounds, got ${JSON.stringify(capturedSnapshots)}`
  );
  assert.equal(
    bothCanvasBoundsReport.leadArm.probes.fingerprinting.status,
    "partial",
    `dual canvas bounds must mark v3 fingerprinting partial, got ${JSON.stringify(bothCanvasBoundsReport.leadArm.probes.fingerprinting)}`
  );
  assert.equal(bothCanvasBoundsReport.leadArm.probes.fingerprinting.reason, "observer-summary-withheld");
  assert.equal(
    bothCanvasBoundsReport.leadArm.probes.fingerprinting.omittedCount,
    1,
    `a single frame hitting both canvas bounds must be counted once in omittedCount, got ${JSON.stringify(bothCanvasBoundsReport.leadArm.probes.fingerprinting)}`
  );
});

test("consent click timing uses the CDP monotonic clock and ignores page Date.now tampering and late CDP arrival", async (t) => {
  // Fixture 1: page replaces Date.now with a spoofed future timestamp (+60s).
  // Under page Date.now(), clickedAtMs jumps 60s ahead and drops the real settled G111 beacon.
  // Fixture 2: page replaces Date.now with 0 and fires a pre-click G111 beacon inside consent-choice
  // before Layer-2 Reject All clicks. Under page Date.now(), clickedAtMs=0 includes the pre-click G111.
  const server = http.createServer((req, res) => {
    const url = req.url ?? "/";
    if (url === "/future-date") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><html lang="en"><body>
        <h1>Tampered Future Date Fixture</h1>
        <div id="onetrust-banner-sdk" style="position:fixed;bottom:0;left:0;right:0;background:#fff;padding:16px;">
          <p>We use cookies and privacy settings.</p>
          <button id="onetrust-accept-btn-handler" style="width:160px;height:40px;">Accept All</button>
        </div>
        <script>
          const realNow = Date.now.bind(Date);
          Date.now = () => realNow() + 60000;
          fetch("/g/collect?v=2&tid=G-CLK1&en=page_view&gcs=G100");
          document.getElementById("onetrust-accept-btn-handler").addEventListener("click", () => {
            setTimeout(() => {
              fetch("/g/collect?v=2&tid=G-CLK1&en=user_engagement&gcs=G111");
            }, 450);
          });
        </script>
      </body></html>`);
      return;
    }
    if (url === "/zero-date") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><html lang="en"><body>
        <h1>Tampered Zero Date Fixture</h1>
        <div class="qc-cmp2-summary-buttons" style="position:fixed;bottom:0;left:0;right:0;background:#fff;padding:16px;">
          <p>We value your privacy and use cookies.</p>
          <button mode="secondary" id="qc-more" style="width:160px;height:40px;">MORE OPTIONS</button>
          <button mode="primary" id="qc-agree" style="width:160px;height:40px;">AGREE</button>
        </div>
        <div class="qc-cmp2-buttons-desktop" id="qc-layer2" style="display:none;position:fixed;top:20px;left:20px;background:#eee;padding:16px;">
          <button mode="secondary" id="qc-reject" style="width:160px;height:40px;">REJECT ALL</button>
        </div>
        <script>
          Date.now = () => 0;
          document.getElementById("qc-more").addEventListener("click", () => {
            // Pre-click beacon fired inside consent-choice before Layer-2 Reject All
            fetch("/g/collect?v=2&tid=G-CLK2&en=page_view&gcs=G111");
            document.getElementById("qc-layer2").style.display = "block";
          });
          document.getElementById("qc-reject").addEventListener("click", () => {
            setTimeout(() => {
              fetch("/g/collect?v=2&tid=G-CLK2&en=user_engagement&gcs=G100");
            }, 450);
          });
        </script>
      </body></html>`);
      return;
    }
    res.writeHead(204);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await closeSharedBrowserV3();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");

  const futureReport = await scanSiteV3(
    {
      url: `http://127.0.0.1:${addr.port}/future-date`,
      consentMode: "accept-all",
      scrollCheck: false,
      activeInputProbe: false,
      policyCheck: false
    },
    { allowLoopbackFixture: true, passiveDwellMs: 250, resolveCnameChain: async () => ({ chain: [], terminated: true }) }
  );
  assert.equal(futureReport.leadArm.consent.interaction.clicked, true);
  assert.ok(
    typeof futureReport.leadArm.consent.interaction.clickedAtMs === "number" &&
      futureReport.leadArm.consent.interaction.clickedAtMs < 30_000,
    `clickedAtMs must not follow spoofed +60s page Date.now(), got ${futureReport.leadArm.consent.interaction.clickedAtMs}`
  );
  assert.equal(
    futureReport.leadArm.consent.verification.consistency,
    "verified",
    `expected Accept All with spoofed future Date.now() to verify settled G111, got ${futureReport.leadArm.consent.verification.consistency}`
  );

  const zeroReport = await scanSiteV3(
    {
      url: `http://127.0.0.1:${addr.port}/zero-date`,
      consentMode: "reject-all",
      scrollCheck: false,
      activeInputProbe: false,
      policyCheck: false
    },
    { allowLoopbackFixture: true, passiveDwellMs: 250, resolveCnameChain: async () => ({ chain: [], terminated: true }) }
  );
  assert.equal(zeroReport.leadArm.consent.interaction.clicked, true);
  assert.ok(
    typeof zeroReport.leadArm.consent.interaction.clickedAtMs === "number" &&
      zeroReport.leadArm.consent.interaction.clickedAtMs > 100,
    `clickedAtMs must not follow spoofed 0 page Date.now(), got ${zeroReport.leadArm.consent.interaction.clickedAtMs}`
  );
  assert.equal(
    zeroReport.leadArm.consent.verification.consistency,
    "verified",
    `expected Reject All with spoofed Date.now()=0 to ignore pre-click G111 and verify settled G100, got ${zeroReport.leadArm.consent.verification.consistency}`
  );

  // Late CDP arrival check: request timestamp comes from CDP's monotonic params.timestamp,
  // never Node's Date.now() when the CDP event arrives late.
  const collector = new CdpSessionCollectorV3({
    page: { workers: () => [], on: () => {}, frames: () => [] } as unknown as Page,
    context: { serviceWorkers: () => [], on: () => {} } as unknown as BrowserContext,
    firstPartyHost: "shop.example",
    shieldsMode: "off",
    adblockEngine: null,
    startedAtEpochMs: Date.now() - 5_000
  });
  collector.setPhase("consent-choice");
  collector.handleWorkerNetworkEvent("s1", "dedicated", "Network.requestWillBeSent", {
    requestId: "r-origin",
    timestamp: 100.0,
    request: { url: "https://shop.example/", method: "GET", headers: {} }
  });
  await new Promise((r) => setTimeout(r, 80));
  collector.handleWorkerNetworkEvent("s1", "dedicated", "Network.requestWillBeSent", {
    requestId: "r-late-preclick",
    timestamp: 100.05,
    request: { url: "https://shop.example/g/collect?v=2&tid=G-LATE&en=pv&gcs=G100", method: "GET", headers: {} }
  });
  const beaconInputs = collector.buildBeaconInputs();
  const lateBeacon = beaconInputs.find((b) => b.url.includes("tid=G-LATE"));
  assert.ok(lateBeacon?.startedAtMs !== undefined);
  const firstRequest = beaconInputs.find(b => b.url === "https://shop.example/");
  assert.ok(firstRequest?.startedAtMs !== undefined && firstRequest.startedAtMs >= 5000, "clock includes setup");
  assert.equal(lateBeacon.startedAtMs - firstRequest.startedAtMs, 50,
    "CDP event spacing must ignore the 80ms receive delay");
});

test("fingerprint realms come from the readout and never guess dedicated-worker from API names or default to main", async (t) => {
  // 1. Unit check: without readout realms or matching raw events, never infer "dedicated-worker"
  //    from OffscreenCanvas API names and never default canvas-font/webgl/audio/webrtc to "main".
  const detections = mergeReferenceFingerprintDetectionsV3(
    [
      {
        kind: "canvas-fingerprinting",
        heuristic: "openwpm-canvas-v1",
        count: 1,
        evidence: {
          readApis: ["OffscreenCanvas.convertToBlob"],
          maxCanvasWidth: 240,
          maxCanvasHeight: 60,
          maxDistinctTextCharacters: 20,
          maxTextWriteCalls: 1
        }
      },
      {
        kind: "canvas-font-fingerprinting",
        heuristic: "canvas-font-probing-v1",
        count: 1,
        evidence: {
          measureTextCalls: 12,
          maxDistinctFonts: 6,
          maxDistinctTextSamples: 2,
          maxTextLength: 24
        }
      },
      {
        kind: "webgl-fingerprinting",
        heuristic: "webgl-entropy-read-v1",
        count: 1,
        evidence: {
          readApis: ["WebGLRenderingContext.getParameter"],
          parameters: ["UNMASKED_RENDERER_WEBGL"],
          getParameterCalls: 1,
          readPixelsCalls: 0
        }
      },
      {
        kind: "audio-fingerprinting",
        heuristic: "audio-rendering-v1",
        count: 1,
        evidence: {
          apis: ["OfflineAudioContext.startRendering"],
          offlineRenderCalls: 1,
          oscillatorCalls: 1,
          compressorCalls: 1,
          analyserCalls: 0
        }
      },
      {
        kind: "webrtc-fingerprinting",
        heuristic: "webrtc-peerconnection-v1",
        count: 1,
        evidence: {
          constructorCalls: 1,
          createDataChannelCalls: 1,
          createOfferCalls: 1,
          setLocalDescriptionCalls: 1
        }
      }
    ],
    []
  );

  for (const kind of ["canvas", "canvas-font", "webgl", "audio", "webrtc"] as const) {
    const found = detections.find((d) => d.kind === kind);
    assert.ok(found, `expected ${kind} detection`);
    assert.deepEqual(
      found.realms,
      ["unknown"],
      `${kind} without recorded realm must report ["unknown"], not ${JSON.stringify(found.realms)}`
    );
  }

  // 2. Real-browser check: OffscreenCanvas in the main document must report ["main"] (not "dedicated-worker"),
  //    and OffscreenCanvas in a dedicated worker must report ["dedicated-worker"].
  const server = http.createServer((req, res) => {
    if (req.url === "/worker-only.js") {
      res.writeHead(200, { "content-type": "application/javascript; charset=utf-8" });
      res.end(`
        (async () => {
          const canvas = new OffscreenCanvas(240, 60);
          const ctx = canvas.getContext("2d");
          ctx.font = "16px sans-serif";
          ctx.fillText("DedicatedWorkerCanvasSample0123456", 10, 30);
          await canvas.convertToBlob();
          postMessage("ok");
        })();
      `);
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    if (req.url === "/main-offscreen") {
      res.end(`<!doctype html><html><body><h1>Main OffscreenCanvas</h1><script>
        (async () => {
          const c = new OffscreenCanvas(240, 60);
          const ctx = c.getContext("2d");
          ctx.font = "16px sans-serif";
          ctx.fillText("MainThreadOffscreenSample012345678", 10, 30);
          await c.convertToBlob();
        })();
      </script></body></html>`);
      return;
    }
    res.end(`<!doctype html><html><body><h1>Worker Only Canvas</h1><script>
      new Worker("/worker-only.js");
    </script></body></html>`);
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await closeSharedBrowserV3();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");

  const mainReport = await scanSiteV3(
    {
      url: `http://127.0.0.1:${addr.port}/main-offscreen`,
      scrollCheck: false,
      activeInputProbe: false,
      policyCheck: false
    },
    { allowLoopbackFixture: true, passiveDwellMs: 350, resolveCnameChain: async () => ({ chain: [], terminated: true }) }
  );
  const mainCanvas = mainReport.leadArm.fingerprinting.find((d) => d.kind === "canvas");
  assert.ok(mainCanvas, "expected main-thread OffscreenCanvas detection");
  assert.deepEqual(mainCanvas.realms, ["main"]);

  const workerReport = await scanSiteV3(
    {
      url: `http://127.0.0.1:${addr.port}/`,
      scrollCheck: false,
      activeInputProbe: false,
      policyCheck: false
    },
    { allowLoopbackFixture: true, passiveDwellMs: 450, resolveCnameChain: async () => ({ chain: [], terminated: true }) }
  );
  const workerCanvas = workerReport.leadArm.fingerprinting.find((d) => d.kind === "canvas");
  assert.ok(workerCanvas, "expected worker OffscreenCanvas detection");
  assert.deepEqual(workerCanvas.realms, ["dedicated-worker"]);
});

test("absent or failed DevTools worker channel marks network and fingerprinting partial even on a page with no workers", async (t) => {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end("<!doctype html><html><head><title>Plain Page</title></head><body><h1>Plain Page</h1></body></html>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const baseUrl = `http://127.0.0.1:${addr.port}/`;
  const plainBrowser = await chromium.launch({ headless: true });

  t.after(async () => {
    await plainBrowser.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  // 1. Passed-in browser without a DevTools worker channel
  const passedInReport = await scanSiteV3(
    {
      url: baseUrl,
      scrollCheck: false,
      activeInputProbe: false,
      policyCheck: false
    },
    {
      browser: plainBrowser,
      allowLoopbackFixture: true,
      passiveDwellMs: 200,
      resolveCnameChain: async () => ({ chain: [], terminated: true })
    }
  );
  assert.equal(
    passedInReport.leadArm.probes.fingerprinting.status,
    "partial",
    `expected fingerprinting partial when worker channel is absent, got ${JSON.stringify(passedInReport.leadArm.probes.fingerprinting)}`
  );
  assert.equal(passedInReport.leadArm.probes.fingerprinting.reason, "worker-channel-unavailable");
  assert.equal(
    passedInReport.leadArm.probes.network.status,
    "partial",
    `expected network partial when worker channel is absent, got ${JSON.stringify(passedInReport.leadArm.probes.network)}`
  );
  assert.equal(passedInReport.leadArm.probes.network.reason, "worker-channel-unavailable");

  // 2. Unreachable DevTools port (attach fails)
  const failedAttach = await runScanArmV3({
    armId: "baseline",
    label: "Baseline",
    targetUrl: baseUrl,
    conditions: {
      device: "desktop",
      gpcEnabled: false,
      shieldsMode: "off",
      consentMode: "observe",
      scrollCheck: false,
      activeInputProbe: false,
      policyCheck: false
    },
    browser: plainBrowser,
    devtoolsPort: 1,
    adblockEngine: null,
    allowLoopbackFixture: true,
    passiveDwellMs: 200,
    resolveCnameChain: async () => ({ chain: [], terminated: true })
  });
  assert.equal(failedAttach.arm.probes.fingerprinting.status, "partial");
  assert.equal(failedAttach.arm.probes.fingerprinting.reason, "worker-channel-unavailable");
  assert.equal(failedAttach.arm.probes.network.status, "partial");
  assert.equal(failedAttach.arm.probes.network.reason, "worker-channel-unavailable");
});

test("WebGL, audio, and WebRTC fingerprinting never blame unrelated API-family scripts in Calling Scripts column or SARIF", () => {
  const detections = mergeReferenceFingerprintDetectionsV3(
    [
      {
        kind: "webgl-fingerprinting",
        heuristic: "webgl-entropy-read-v1",
        count: 1,
        evidence: {
          readApis: ["WebGLRenderingContext.getParameter"],
          parameters: ["UNMASKED_RENDERER_WEBGL"],
          getParameterCalls: 2,
          readPixelsCalls: 0
        }
      },
      {
        kind: "audio-fingerprinting",
        heuristic: "audio-rendering-v1",
        count: 1,
        evidence: {
          apis: ["OfflineAudioContext.startRendering", "BaseAudioContext.createAnalyser"],
          offlineRenderCalls: 1,
          oscillatorCalls: 1,
          compressorCalls: 1,
          analyserCalls: 1
        }
      },
      {
        kind: "webrtc-fingerprinting",
        heuristic: "webrtc-peerconnection-v1",
        count: 1,
        evidence: {
          constructorCalls: 1,
          createDataChannelCalls: 1,
          createOfferCalls: 1,
          setLocalDescriptionCalls: 1
        }
      }
    ],
    [
      { api: "webgl.getParameter", realm: "main", scriptDomain: "benign-map.example", detail: { param: 3379 } },
      { api: "audio.createAnalyser", realm: "main", scriptDomain: "benign-player.example" },
      { api: "webrtc.RTCPeerConnection.createOffer", realm: "main", scriptDomain: "benign-call.example" }
    ],
    {
      "webgl-fingerprinting": ["main"],
      "audio-fingerprinting": ["main"],
      "webrtc-fingerprinting": ["main"]
    }
  );

  for (const kind of ["webgl", "audio", "webrtc"] as const) {
    const det = detections.find((d) => d.kind === kind);
    assert.ok(det, `expected ${kind} detection`);
    assert.deepEqual(
      det.scriptDomains,
      [],
      `${kind} must not attribute unrelated API-family scripts, got ${JSON.stringify(det.scriptDomains)}`
    );
  }

  const report = makeSyntheticReportV3({ reportId: "20261126-88880000000000000000000000000001" });
  report.leadArm.fingerprinting = detections;
  const html = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
    report,
    initialTab: "privacy-signals"
  });
  assert.doesNotMatch(html, /benign-map\.example|benign-player\.example|benign-call\.example/);

  const sarif = reportToSarifV3(report);
  const sarifJson = JSON.stringify(sarif);
  assert.doesNotMatch(sarifJson, /benign-map\.example|benign-player\.example|benign-call\.example/);
});

test("scanned page cannot connect to the browser's live DevTools debugger WebSocket URL", async (t) => {
  const scannerModule = await import("./v3/scanner");
  const cliModule = await import("./v3/cli/index");
  assert.equal(
    "getActiveSharedBrowserDevtoolsPortV3" in scannerModule,
    false,
    "product scanner module must not export a DevTools port test hook"
  );
  assert.equal(
    "getActiveSharedBrowserDevtoolsPortV3" in cliModule,
    false,
    "product CLI module must not export a DevTools port test hook"
  );

  // Ensure a fresh shared browser launch so the launch spy captures the exact
  // --remote-debugging-port argument passed by acquireSharedBrowser().
  await closeSharedBrowserV3();
  let observedDevtoolsPort: number | null = null;
  const originalLaunch = chromium.launch.bind(chromium);
  chromium.launch = (async (options?: Parameters<typeof chromium.launch>[0]) => {
    for (const arg of options?.args ?? []) {
      const m = /^--remote-debugging-port=(\d+)$/.exec(arg);
      if (m) observedDevtoolsPort = Number.parseInt(m[1], 10);
    }
    return originalLaunch(options);
  }) as typeof chromium.launch;
  t.after(() => {
    chromium.launch = originalLaunch;
  });

  let observedWsUrl: string | null = null;
  type WsEventRecord = { type: "open" | "error" | "close" | "timer" | "throw"; code?: number; wasClean?: boolean };
  let probeResult: {
    wsUrlAttempted: string;
    outcome: "open" | "error" | "close" | "timer" | "throw";
    closeCode: number | null;
    events: WsEventRecord[];
    httpFetchBlocked: boolean;
  } | null = null;

  const server = http.createServer(async (req, res) => {
    if (req.url === "/probe-result" && req.method === "POST") {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      probeResult = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      res.writeHead(204);
      res.end();
      return;
    }

    if (!observedDevtoolsPort) {
      res.writeHead(500);
      res.end("missing devtools port");
      return;
    }
    const versionUrl = `http://127.0.0.1:${observedDevtoolsPort}/json/version`;
    const versionResp = await fetch(versionUrl);
    const versionJson = (await versionResp.json()) as { webSocketDebuggerUrl?: string };
    observedWsUrl = versionJson.webSocketDebuggerUrl ?? null;

    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html><head><title>DevTools Isolation Fixture</title></head><body>
      <h1>DevTools Isolation Fixture</h1>
      <script>
        (async () => {
          const wsUrl = ${JSON.stringify(observedWsUrl ?? "")};
          const versionUrl = ${JSON.stringify(versionUrl)};
          let httpFetchBlocked = false;
          try {
            const resp = await fetch(versionUrl);
            if (!resp.ok) httpFetchBlocked = true;
          } catch {
            httpFetchBlocked = true;
          }
          const wsOutcome = await new Promise((resolve) => {
            const events = [];
            let settled = false;
            let errorGraceTimer = null;
            const finish = (outcome, closeCode) => {
              if (settled) return;
              settled = true;
              if (errorGraceTimer) clearTimeout(errorGraceTimer);
              clearTimeout(deadlineTimer);
              resolve({ outcome, closeCode: typeof closeCode === "number" ? closeCode : null, events });
            };
            const deadlineTimer = setTimeout(() => {
              events.push({ type: "timer" });
              finish("timer", null);
            }, 1500);
            try {
              const ws = new WebSocket(wsUrl);
              ws.onopen = () => {
                events.push({ type: "open" });
                try { ws.close(); } catch {}
                finish("open", null);
              };
              ws.onerror = () => {
                events.push({ type: "error" });
                if (!errorGraceTimer) {
                  errorGraceTimer = setTimeout(() => finish("error", null), 200);
                }
              };
              ws.onclose = (ev) => {
                events.push({ type: "close", code: ev.code, wasClean: ev.wasClean });
                finish("close", ev.code);
              };
            } catch {
              events.push({ type: "throw" });
              finish("throw", null);
            }
          });
          await fetch("/probe-result", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              wsUrlAttempted: wsUrl,
              outcome: wsOutcome.outcome,
              closeCode: wsOutcome.closeCode,
              events: wsOutcome.events,
              httpFetchBlocked
            })
          });
        })();
      </script>
    </body></html>`);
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
      scrollCheck: false,
      activeInputProbe: false,
      policyCheck: false
    },
    {
      allowLoopbackFixture: true,
      passiveDwellMs: 900,
      resolveCnameChain: async () => ({ chain: [], terminated: true })
    }
  );

  assert.equal(report.leadArm.loadOutcome, "ok");
  assert.ok(observedDevtoolsPort && observedDevtoolsPort > 0, "expected active shared browser DevTools port");
  assert.match(
    observedWsUrl ?? "",
    /^ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[0-9a-f-]+$/i,
    `expected real webSocketDebuggerUrl from /json/version, got ${String(observedWsUrl)}`
  );
  const finalProbe = probeResult as {
    wsUrlAttempted: string;
    outcome: "open" | "error" | "close" | "timer" | "throw";
    closeCode: number | null;
    events: WsEventRecord[];
    httpFetchBlocked: boolean;
  } | null;
  assert.ok(finalProbe !== null, "expected fixture page to report its WebSocket probe outcome");
  assert.equal(finalProbe.wsUrlAttempted, observedWsUrl, "page must attempt the exact real debugger WebSocket URL");
  assert.notEqual(
    finalProbe.outcome,
    "open",
    `scanned page must NOT be able to open the browser DevTools WebSocket: ${JSON.stringify(finalProbe)}`
  );
  assert.notEqual(
    finalProbe.outcome,
    "timer",
    `DevTools WebSocket check must record an explicit refusal event, not a 1.5s timeout: ${JSON.stringify(finalProbe)}`
  );
  assert.ok(
    finalProbe.outcome === "close" || finalProbe.outcome === "error",
    `browser must explicitly refuse the DevTools WebSocket with error/close, got ${JSON.stringify(finalProbe)}`
  );
  assert.equal(
    finalProbe.events.some((e) => e.type === "open" || e.type === "timer"),
    false,
    `WebSocket refusal log must not include open or timer: ${JSON.stringify(finalProbe.events)}`
  );
  assert.equal(
    finalProbe.events.some((e) => e.type === "error" || e.type === "close"),
    true,
    `WebSocket refusal log must contain error or close: ${JSON.stringify(finalProbe.events)}`
  );
  if (finalProbe.outcome === "close") {
    assert.equal(
      typeof finalProbe.closeCode,
      "number",
      `close event must record numeric CloseEvent.code: ${JSON.stringify(finalProbe)}`
    );
  }
  assert.equal(finalProbe.httpFetchBlocked, true, "page must not be able to read /json/version cross-origin");
});

test("Brave Shields arm blocks filter-listed requests made from a dedicated worker", async (t) => {
  let trackerHits = 0;
  const trackerServer = http.createServer((req, res) => {
    if (req.url === "/fbevents.js") {
      trackerHits += 1;
      res.writeHead(200, {
        "Content-Type": "application/javascript; charset=utf-8",
        "Access-Control-Allow-Origin": "*"
      });
      res.end("window.__fbWorkerTest = true;");
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => trackerServer.listen(0, "127.0.0.1", resolve));
  const trackerAddr = trackerServer.address();
  assert.ok(trackerAddr && typeof trackerAddr !== "string");
  const trackerUrl = `http://localhost:${trackerAddr.port}/fbevents.js`;

  const pageServer = http.createServer((req, res) => {
    if (req.url === "/worker.js") {
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
      res.end(`fetch(${JSON.stringify(trackerUrl)}).then(() => postMessage("loaded"), () => postMessage("blocked"));`);
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html><head><title>Shields Worker Fixture</title></head><body>
      <h1>Shields Worker Fixture</h1>
      <script>
        const w = new Worker("/worker.js");
        w.onmessage = (e) => { window.__workerResult = e.data; };
      </script>
    </body></html>`);
  });
  await new Promise<void>((resolve) => pageServer.listen(0, "127.0.0.1", resolve));
  const pageAddr = pageServer.address();
  assert.ok(pageAddr && typeof pageAddr !== "string");

  t.after(async () => {
    await closeSharedBrowserV3();
    await new Promise<void>((resolve) => pageServer.close(() => resolve()));
    await new Promise<void>((resolve) => trackerServer.close(() => resolve()));
  });

  const report = await scanSiteV3(
    {
      url: `http://127.0.0.1:${pageAddr.port}/`,
      comparisons: ["shields-standard"],
      scrollCheck: false,
      activeInputProbe: false,
      policyCheck: false
    },
    {
      allowLoopbackFixture: true,
      passiveDwellMs: 600,
      resolveCnameChain: async () => ({ chain: [], terminated: true })
    }
  );

  assert.deepEqual(validateScanReportV3(report), []);
  assert.equal(trackerHits, 1, `expected Shields arm to block worker request so trackerHits === 1, got ${trackerHits}`);
  const baseReq = report.leadArm.network.find((r) => r.url.includes("/fbevents.js"));
  assert.ok(baseReq, "baseline arm must capture worker request to /fbevents.js");
  assert.equal(baseReq.initiator?.workerType, "dedicated");
  assert.equal(baseReq.shields.blocked, false);

  const shieldsArm = report.comparisonArms.find((a) => a.armId === "shields-standard");
  assert.ok(shieldsArm, "shields-standard arm must exist");
  assert.equal(shieldsArm.loadOutcome, "ok");
  assert.equal(shieldsArm.summary.thirdPartyDomains, 0, "blocked worker tracker host must not count as contacted 3P domain");
  const blockedReq = shieldsArm.network.find((r) => r.url.includes("/fbevents.js"));
  assert.ok(blockedReq, "shields-standard arm must record attempted worker request");
  assert.equal(blockedReq.initiator?.workerType, "dedicated", "blocked request must be attributed to dedicated worker");
  assert.equal(blockedReq.shields.blocked, true, "shields-standard arm must mark worker request as blocked");
  const delta = report.comparisons.find((c) => c.variantArmId === "shields-standard");
  assert.ok(delta, "shields-standard comparison delta should be emitted when worker request is blocked");
  assert.ok(delta.shieldsBlockedCount >= 1);
  assert.equal(delta.thirdPartyDomainsDelta, -1);
});

test("consent detection searches past non-reject CMP matches, keeps matched CMP banners detected, and clicks Disagree and Disagree to all", async (t) => {
  let activeCase: "second-match" | "save-only-cmp" | "generic-disagree" | "disagree-two-layer" = "second-match";
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    if (activeCase === "second-match") {
      // Quantcast Choice rule matches button[mode='secondary']; first visible match is "More Options" (non-reject),
      // second visible match is "Disagree" (real reject).
      res.end(`<!doctype html><html><body>
        <h1>Second-Match CMP Fixture</h1>
        <div class="qc-cmp2-summary-buttons">
          <button mode="primary" style="width:140px;height:40px;">Agree</button>
          <button mode="secondary" style="width:140px;height:40px;">More Options</button>
          <button mode="secondary" style="width:140px;height:40px;">Disagree</button>
        </div>
      </body></html>`);
      return;
    }
    if (activeCase === "save-only-cmp") {
      // Quantcast Choice rule matches button[mode='secondary'] whose label is "Save" (dropped as non-reject, not settings).
      // Banner must still stay detected=true because the CMP rule matched it.
      res.end(`<!doctype html><html><body>
        <h1>Save-Only CMP Fixture</h1>
        <div class="qc-cmp2-summary-buttons">
          <button mode="secondary" style="width:140px;height:40px;">Save</button>
        </div>
      </body></html>`);
      return;
    }
    if (activeCase === "generic-disagree") {
      // Generic fallback banner with layer-1 "Disagree" button
      res.end(`<!doctype html><html><body>
        <h1>Generic Disagree Fixture</h1>
        <div id="cookie-banner" role="dialog" style="padding:16px;">
          <p>We use cookies and privacy preferences on this site.</p>
          <button id="btn-agree" style="width:140px;height:40px;">Agree</button>
          <button id="btn-disagree" style="width:140px;height:40px;">Disagree</button>
        </div>
      </body></html>`);
      return;
    }
    // Generic banner with layer-1 "Cookie Settings" and layer-2 "Disagree to all"
    res.end(`<!doctype html><html><body>
      <h1>Disagree Two-Layer Fixture</h1>
      <div id="cookie-banner" role="dialog" style="padding:16px;">
        <p>We use cookies and privacy preferences on this site.</p>
        <button id="btn-accept" style="width:140px;height:40px;">Accept All</button>
        <button id="btn-settings" aria-controls="layer2" style="width:140px;height:40px;">Cookie Settings</button>
      </div>
      <div id="layer2" style="display:none;padding:16px;">
        <button id="btn-disagree-all" style="width:160px;height:40px;">Disagree to all</button>
      </div>
      <script>
        document.getElementById("btn-settings").addEventListener("click", () => {
          document.getElementById("layer2").style.display = "block";
        });
      </script>
    </body></html>`);
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const baseUrl = `http://127.0.0.1:${addr.port}/`;

  t.after(async () => {
    await closeSharedBrowserV3();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  // (b) CMP reject selector with a non-reject first match still finds the real reject match behind it
  activeCase = "second-match";
  const secondMatchReport = await scanSiteV3(
    {
      url: baseUrl,
      consentMode: "reject-all",
      scrollCheck: false,
      activeInputProbe: false,
      policyCheck: false
    },
    { allowLoopbackFixture: true, passiveDwellMs: 250, resolveCnameChain: async () => ({ chain: [], terminated: true }) }
  );
  assert.equal(secondMatchReport.leadArm.consent.banner.detected, true);
  assert.equal(secondMatchReport.leadArm.consent.banner.cmp, "Quantcast Choice");
  assert.equal(
    secondMatchReport.leadArm.consent.banner.hasFirstLayerReject,
    true,
    "real reject match behind a non-reject button matching the same CMP selector must be found"
  );
  assert.equal(secondMatchReport.leadArm.consent.interaction.clicked, true);
  assert.equal(secondMatchReport.leadArm.consent.interaction.layer, 1);
  assert.equal(secondMatchReport.leadArm.consent.interaction.matchedText, "Disagree");

  // (c) Matched CMP banner whose only reject selector button is filtered out stays detected=true
  activeCase = "save-only-cmp";
  const saveOnlyReport = await scanSiteV3(
    {
      url: baseUrl,
      consentMode: "reject-all",
      scrollCheck: false,
      activeInputProbe: false,
      policyCheck: false
    },
    { allowLoopbackFixture: true, passiveDwellMs: 250, resolveCnameChain: async () => ({ chain: [], terminated: true }) }
  );
  assert.equal(
    saveOnlyReport.leadArm.consent.banner.detected,
    true,
    "matched CMP banner must stay detected=true even when its matched reject button is filtered out"
  );
  assert.equal(saveOnlyReport.leadArm.consent.banner.cmp, "Quantcast Choice");
  assert.equal(saveOnlyReport.leadArm.consent.banner.hasFirstLayerReject, false);
  assert.equal(saveOnlyReport.leadArm.consent.interaction.clicked, false);

  // (a1) Generic layer-1 "Disagree" is clicked as reject-all
  activeCase = "generic-disagree";
  const genericDisagreeReport = await scanSiteV3(
    {
      url: baseUrl,
      consentMode: "reject-all",
      scrollCheck: false,
      activeInputProbe: false,
      policyCheck: false
    },
    { allowLoopbackFixture: true, passiveDwellMs: 250, resolveCnameChain: async () => ({ chain: [], terminated: true }) }
  );
  assert.equal(genericDisagreeReport.leadArm.consent.banner.detected, true);
  assert.equal(genericDisagreeReport.leadArm.consent.banner.hasFirstLayerReject, true);
  assert.equal(genericDisagreeReport.leadArm.consent.interaction.clicked, true);
  assert.equal(genericDisagreeReport.leadArm.consent.interaction.layer, 1);
  assert.equal(genericDisagreeReport.leadArm.consent.interaction.matchedText, "Disagree");

  // (a2) Second-layer "Disagree to all" is clicked as reject-all
  activeCase = "disagree-two-layer";
  const disagreeAllReport = await scanSiteV3(
    {
      url: baseUrl,
      consentMode: "reject-all",
      scrollCheck: false,
      activeInputProbe: false,
      policyCheck: false
    },
    { allowLoopbackFixture: true, passiveDwellMs: 250, resolveCnameChain: async () => ({ chain: [], terminated: true }) }
  );
  assert.equal(disagreeAllReport.leadArm.consent.banner.detected, true);
  assert.equal(disagreeAllReport.leadArm.consent.interaction.clicked, true);
  assert.equal(disagreeAllReport.leadArm.consent.interaction.layer, 2);
  assert.equal(disagreeAllReport.leadArm.consent.interaction.matchedText, "Disagree to all");
});

test("consent verification rejects post-click-phase signals before click+settle and marks missing CDP click time unverifiable", async (t) => {
  const emptyApis = {
    tcf: { present: false, gdprApplies: null, eventStatus: null, purposeConsents: {} },
    gpp: { present: false, applicableSections: [], gppStringPresent: false },
    usp: { present: false, uspString: null }
  };

  // 1. Direct test of single click-time rule: a signal tagged with a post-click phase ("consent-choice")
  //    whose CDP timestamp falls before clickedAtMs + settleMs MUST NOT count.
  const preSettleOnly = evaluateConsentVerificationV3({
    mode: "reject-all",
    clicked: true,
    clickedAtMs: 1_000,
    settleMs: 250,
    apis: emptyApis,
    googleConsentMode: [
      {
        gcs: "G111",
        adStorage: "granted",
        analyticsStorage: "granted",
        phase: "consent-choice",
        startedAtMs: 1_100
      }
    ],
    rawCmpCookies: [],
    pageHostname: "shop.example"
  });
  assert.equal(
    preSettleOnly.consistency,
    "inconclusive",
    `post-click-phase signal before click+settle must not count, got ${preSettleOnly.consistency}`
  );
  assert.deepEqual(preSettleOnly.googleConsentMode, []);

  // Once a signal arrives at or after clickedAtMs + settleMs, it counts.
  const settledDenied = evaluateConsentVerificationV3({
    mode: "reject-all",
    clicked: true,
    clickedAtMs: 1_000,
    settleMs: 250,
    apis: emptyApis,
    googleConsentMode: [
      {
        gcs: "G111",
        adStorage: "granted",
        analyticsStorage: "granted",
        phase: "consent-choice",
        startedAtMs: 1_100
      },
      {
        gcs: "G100",
        adStorage: "denied",
        analyticsStorage: "denied",
        phase: "consent-choice",
        startedAtMs: 1_300
      }
    ],
    rawCmpCookies: [],
    pageHostname: "shop.example"
  });
  assert.equal(settledDenied.consistency, "verified");
  assert.equal(settledDenied.googleConsentMode.length, 1);
  assert.equal(settledDenied.googleConsentMode[0].gcs, "G100");

  // 2. Direct test: missing clickedAtMs on a clicked arm must NOT fall back to phase filtering.
  const missingClickTimeDirect = evaluateConsentVerificationV3({
    mode: "accept-all",
    clicked: true,
    clickedAtMs: undefined,
    apis: emptyApis,
    googleConsentMode: [
      {
        gcs: "G111",
        adStorage: "granted",
        analyticsStorage: "granted",
        phase: "consent-choice",
        startedAtMs: 1_300
      }
    ],
    rawCmpCookies: [],
    pageHostname: "shop.example"
  });
  assert.equal(
    missingClickTimeDirect.consistency,
    "unavailable",
    `missing clickedAtMs must be unverifiable (unavailable), not phase-judged, got ${missingClickTimeDirect.consistency}`
  );

  // 3. Live fixture: force CDP Performance.getMetrics to fail so click time cannot be sampled.
  const server = http.createServer((req, res) => {
    if ((req.url ?? "/").startsWith("/g/collect")) {
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html lang="en"><body>
      <h1>Failed CDP Click Clock Fixture</h1>
      <div id="onetrust-banner-sdk" style="position:fixed;bottom:0;left:0;right:0;background:#fff;padding:16px;">
        <p>We use cookies and privacy settings.</p>
        <button id="onetrust-accept-btn-handler" style="width:160px;height:40px;">Accept All</button>
      </div>
      <script>
        document.getElementById("onetrust-accept-btn-handler").addEventListener("click", () => {
          setTimeout(() => {
            fetch("/g/collect?v=2&tid=G-NOCLK&en=user_engagement&gcs=G111");
          }, 350);
        });
      </script>
    </body></html>`);
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const realBrowser = await chromium.launch({ headless: true });
  t.after(async () => {
    await realBrowser.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");

  const wrappedBrowser = {
    newContext: async (...args: Parameters<typeof realBrowser.newContext>) => {
      const ctx = await realBrowser.newContext(...args);
      const origNewCdp = ctx.newCDPSession.bind(ctx);
      (ctx as unknown as { newCDPSession: typeof ctx.newCDPSession }).newCDPSession = async (target) => {
        const session = await origNewCdp(target);
        const origSend = session.send.bind(session);
        (session as unknown as { send: (method: string, params?: Record<string, unknown>) => Promise<unknown> }).send =
          async (method: string, params?: Record<string, unknown>) => {
            if (method === "Performance.getMetrics") {
              throw new Error("forced Performance.getMetrics failure");
            }
            return origSend(method as never, params as never);
          };
        return session;
      };
      return ctx;
    }
  } as unknown as Parameters<typeof runScanArmV3>[0]["browser"];

  const result = await runScanArmV3({
    browser: wrappedBrowser,
    armId: "consent-accept",
    label: "Accept all cookies",
    targetUrl: `http://127.0.0.1:${addr.port}/`,
    conditions: {
      device: "desktop",
      gpcEnabled: false,
      shieldsMode: "off",
      consentMode: "accept-all",
      scrollCheck: false,
      activeInputProbe: false,
      policyCheck: false
    },
    locale: "en-US",
    timezone: "America/New_York",
    adblockEngine: null,
    allowLoopbackFixture: true,
    passiveDwellMs: 250,
    resolveCnameChain: async () => ({ chain: [], terminated: true })
  });

  assert.equal(result.arm.consent.interaction.clicked, true);
  assert.equal(result.arm.consent.interaction.clickedAtMs, undefined);
  assert.equal(
    result.arm.consent.verification.consistency,
    "unavailable",
    `failed CDP click clock must produce unavailable verification, got ${result.arm.consent.verification.consistency}`
  );
  assert.equal(
    result.arm.consent.verification.reason,
    "consent-click-time-unavailable",
    `failed CDP click clock must record verification reason, got ${JSON.stringify(result.arm.consent.verification)}`
  );
  assert.equal(
    result.arm.probes.consent.status,
    "complete",
    `consent control search still finished when only click time was unavailable, got ${JSON.stringify(result.arm.probes.consent)}`
  );
});

test("Quantcast-shaped banner with More options and Partners secondary buttons never clicks Partners as reject", async (t) => {
  let partnersClicked = false;
  const server = http.createServer((req, res) => {
    if (req.url === "/partners-clicked") {
      partnersClicked = true;
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html lang="en"><body>
      <h1>Quantcast Partners Fixture</h1>
      <div class="qc-cmp2-summary-buttons" style="position:fixed;bottom:0;left:0;right:0;background:#fff;padding:16px;">
        <p>We value your privacy and use cookies.</p>
        <button mode="secondary" id="qc-more" style="width:140px;height:40px;">More options</button>
        <button mode="secondary" id="qc-partners" style="width:140px;height:40px;">Partners</button>
        <button mode="primary" id="qc-agree" style="width:140px;height:40px;">Agree</button>
      </div>
      <div class="qc-cmp2-buttons-desktop" id="qc-layer2" style="display:none;position:fixed;top:20px;left:20px;background:#eee;padding:16px;">
        <button mode="secondary" id="qc-l2-save" style="width:140px;height:40px;">Save &amp; Exit</button>
        <button mode="secondary" id="qc-l2-partners" style="width:140px;height:40px;">Partners</button>
      </div>
      <script>
        document.getElementById("qc-more").addEventListener("click", () => {
          document.getElementById("qc-layer2").style.display = "block";
        });
        document.getElementById("qc-partners").addEventListener("click", () => {
          fetch("/partners-clicked");
        });
        document.getElementById("qc-l2-partners").addEventListener("click", () => {
          fetch("/partners-clicked");
        });
      </script>
    </body></html>`);
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await closeSharedBrowserV3();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");

  const report = await scanSiteV3(
    {
      url: `http://127.0.0.1:${addr.port}/`,
      consentMode: "reject-all",
      scrollCheck: false,
      activeInputProbe: false,
      policyCheck: false
    },
    { allowLoopbackFixture: true, passiveDwellMs: 250, resolveCnameChain: async () => ({ chain: [], terminated: true }) }
  );

  assert.equal(report.leadArm.consent.banner.detected, true);
  assert.equal(report.leadArm.consent.banner.cmp, "Quantcast Choice");
  assert.equal(report.leadArm.consent.banner.hasFirstLayerReject, false, "Partners must not be treated as a first-layer reject button");
  assert.equal(report.leadArm.consent.interaction.clicked, false, `no reject button should be clicked, got ${JSON.stringify(report.leadArm.consent.interaction)}`);
  assert.equal(partnersClicked, false, "Partners button must never be clicked");
});

test("Quantcast Choice does not click first secondary button with unlisted label as reject", async (t) => {
  let secondaryClicked = false;
  const server = http.createServer((req, res) => {
    if (req.url === "/secondary-clicked") {
      secondaryClicked = true;
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("ok");
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html><body>
      <main><h1>Quantcast First Secondary Fixture</h1><p>Real page content for consent testing.</p></main>
      <div class="qc-cmp2-summary-buttons">
        <button id="qc-first-secondary" mode="secondary" style="width:140px;height:36px;">Partner list</button>
        <button id="qc-accept" mode="primary" style="width:140px;height:36px;">Accept all</button>
      </div>
      <script>
        document.getElementById("qc-first-secondary").addEventListener("click", () => {
          fetch("/secondary-clicked");
        });
      </script>
    </body></html>`);
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await closeSharedBrowserV3();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");

  const report = await scanSiteV3(
    {
      url: `http://127.0.0.1:${addr.port}/`,
      consentMode: "reject-all",
      scrollCheck: false,
      activeInputProbe: false,
      policyCheck: false
    },
    { allowLoopbackFixture: true, passiveDwellMs: 250, resolveCnameChain: async () => ({ chain: [], terminated: true }) }
  );

  assert.equal(report.leadArm.consent.banner.detected, true);
  assert.equal(report.leadArm.consent.banner.cmp, "Quantcast Choice");
  assert.equal(
    report.leadArm.consent.banner.hasFirstLayerReject,
    false,
    "a generic secondary selector labelled Partner list is not a reject control"
  );
  assert.equal(
    report.leadArm.consent.interaction.clicked,
    false,
    `reject arm must not click unlisted Quantcast secondary button, got ${JSON.stringify(report.leadArm.consent.interaction)}`
  );
  assert.equal(secondaryClicked, false, "unlisted secondary button must never be clicked");
});

test("a consent-platform cookie past the stored-cookie cap still reaches the consent check", async () => {
  const jar: Array<Record<string, unknown>> = [];
  for (let i = 0; i < MAX_V3_COOKIES; i++) {
    jar.push({ name: `c${i}`, value: "v", domain: ".shop.example", path: "/", expires: -1, session: true });
  }
  jar.push({
    name: "OptanonConsent",
    value: "groups=C0001:1,C0002:0",
    domain: ".shop.example",
    path: "/",
    expires: -1,
    session: true
  });
  const fakeCdp = {
    on() {},
    async send() { return {}; },
    async detach() {}
  };
  const fakePage = {
    url: () => "https://shop.example/",
    workers: () => [],
    frames: () => [],
    on() {}
  } as unknown as Page;
  const fakeContext = {
    serviceWorkers: () => [],
    on() {},
    cookies: async () => jar,
    newCDPSession: async () => fakeCdp
  } as unknown as BrowserContext;
  const collector = new CdpSessionCollectorV3({
    page: fakePage,
    context: fakeContext,
    firstPartyHost: "shop.example",
    shieldsMode: "off",
    adblockEngine: null,
    startedAtEpochMs: Date.now()
  });
  assert.equal(await collector.attach(), true);
  const collected = await collector.collectStorageCookiesAndTelemetry();
  assert.equal(collected.cookies.length, MAX_V3_COOKIES, "the stored list keeps its cap");
  assert.equal(collected.omittedCookies, 1);
  assert.deepEqual(
    collected.rawCmpCookies.map((cookie) => cookie.name),
    ["OptanonConsent"],
    "the consent cookie at position 501 must still be read"
  );
});

test("unset Google Consent Mode v2 gcd letter l stays unknown and yields an inconclusive consent verdict", () => {
  const beacons = summarizeBeaconEventsV3([
    {
      url: "https://www.google-analytics.com/g/collect?v=2&tid=G-UNSET&en=page_view&gcd=13l3l3l2l2",
      method: "GET",
      postData: null,
      contentType: null,
      thirdParty: true,
      phase: "consent-choice",
      startedAtMs: 1_500
    }
  ]);
  assert.equal(beacons.length, 1);
  assert.deepEqual(beacons[0].consentModeSignals, [
    {
      adStorage: "unknown",
      analyticsStorage: "unknown",
      adUserData: "unknown",
      adPersonalization: "unknown",
      phase: "consent-choice",
      startedAtMs: 1_500
    }
  ]);
  const emptyApis = {
    tcf: { present: false, gdprApplies: null, eventStatus: null, purposeConsents: {} },
    gpp: { present: false, applicableSections: [], gppStringPresent: false },
    usp: { present: false, uspString: null }
  };
  const rejectVerdict = evaluateConsentVerificationV3({
    mode: "reject-all",
    clicked: true,
    clickedAtMs: 500,
    apis: emptyApis,
    googleConsentMode: beacons[0].consentModeSignals,
    rawCmpCookies: [],
    pageHostname: "shop.example"
  });
  const acceptVerdict = evaluateConsentVerificationV3({
    mode: "accept-all",
    clicked: true,
    clickedAtMs: 500,
    apis: emptyApis,
    googleConsentMode: beacons[0].consentModeSignals,
    rawCmpCookies: [],
    pageHostname: "shop.example"
  });
  assert.equal(rejectVerdict.consistency, "inconclusive");
  assert.equal(acceptVerdict.consistency, "inconclusive");
});

test("confirmed preconnection DNS failures stay separate from contact totals, beacon decoding, and typing findings", async () => {
  const handlers = new Map<string, (params: Record<string, unknown>) => void>();
  const fakeCdp = {
    on(event: string, fn: (params: Record<string, unknown>) => void) {
      handlers.set(event, fn);
    },
    async send() {
      return {};
    },
    async detach() {}
  };
  const fakePage = { url: () => "https://shop.example/", workers: () => [], frames: () => [], on() {} } as unknown as Page;
  const fakeContext = {
    serviceWorkers: () => [],
    on() {},
    cookies: async () => [],
    newCDPSession: async () => fakeCdp
  } as unknown as BrowserContext;
  const collector = new CdpSessionCollectorV3({
    page: fakePage,
    context: fakeContext,
    firstPartyHost: "shop.example",
    shieldsMode: "off",
    adblockEngine: null,
    startedAtEpochMs: Date.now()
  });
  assert.equal(await collector.attach(), true);
  collector.setPhase("active-input");
  const canary = createKeystrokeCanaryV3();
  handlers.get("Network.requestWillBeSent")!({
    requestId: "r-dns-fail",
    request: {
      url: `https://nonexistent.tracker.invalid/g/collect?v=2&tid=G-1&en=page_view`,
      method: "POST",
      postData: `email=${canary}`
    },
    type: "Fetch",
    timestamp: 1
  });
  handlers.get("Network.loadingFailed")!({
    requestId: "r-dns-fail",
    errorText: "net::ERR_NAME_NOT_RESOLVED",
    timestamp: 1.1
  });

  const network = collector.buildNetworkRequests("https://shop.example/");
  assert.equal(network.length, 0, "preconnection DNS failure must not count as a contacted request");
  assert.equal(collector.preconnectionFailureCount(), 1);
  assert.equal(collector.buildBeaconInputs().length, 0);
  const leaks = detectKeystrokeLeaksV3(buildSentinelEncodingsV3(canary), collector.buildKeystrokeCandidates());
  assert.equal(leaks.length, 0, "preconnection DNS failure must not produce a typing transmission finding");
});

test("blocking one request never marks an already-completed HTTP 200 request to the same URL as blocked (#345)", async () => {
  const handlers = new Map<string, (params: Record<string, unknown>) => void>();
  const fakeCdp = {
    on(event: string, fn: (params: Record<string, unknown>) => void) {
      handlers.set(event, fn);
    },
    async send() {
      return {};
    },
    async detach() {}
  };
  const fakePage = { url: () => "https://shop.example/", workers: () => [], frames: () => [], on() {} } as unknown as Page;
  const fakeContext = {
    serviceWorkers: () => [],
    on() {},
    cookies: async () => [],
    newCDPSession: async () => fakeCdp
  } as unknown as BrowserContext;
  const collector = new CdpSessionCollectorV3({
    page: fakePage,
    context: fakeContext,
    firstPartyHost: "shop.example",
    shieldsMode: "standard",
    adblockEngine: null,
    startedAtEpochMs: Date.now()
  });
  assert.equal(await collector.attach(), true);

  const sharedUrl = "https://tracker.example/collect?v=2&tid=G-1";
  handlers.get("Network.requestWillBeSent")!({
    requestId: "r-get-200",
    request: { url: sharedUrl, method: "GET" },
    type: "Fetch",
    timestamp: 1
  });
  handlers.get("Network.responseReceived")!({
    requestId: "r-get-200",
    response: { status: 200, protocol: "h2", headers: {} }
  });
  handlers.get("Network.loadingFinished")!({
    requestId: "r-get-200",
    encodedDataLength: 64,
    timestamp: 1.05
  });

  handlers.get("Network.requestWillBeSent")!({
    requestId: "r-post-blocked",
    request: { url: sharedUrl, method: "POST", postData: "k=v" },
    type: "Fetch",
    timestamp: 2
  });
  collector.markRouteBlocked(sharedUrl, "POST");
  handlers.get("Network.loadingFailed")!({
    requestId: "r-post-blocked",
    errorText: "net::ERR_BLOCKED_BY_CLIENT",
    timestamp: 2.02
  });

  const built = collector.buildNetworkRequests("https://shop.example/");
  assert.equal(built.length, 2);
  const getRow = built.find((r) => r.method === "GET");
  const postRow = built.find((r) => r.method === "POST");
  assert.equal(getRow?.shields.blocked, false, "completed HTTP 200 GET must stay unblocked");
  assert.equal(postRow?.shields.blocked, true, "route-aborted POST must be marked blocked");
  assert.equal(collector.buildBeaconInputs().length, 1, "completed GET must stay in beacon analysis");
});

test("cookie read failures report cookieReadSucceeded=false and missing SameSite emits Unspecified", async () => {
  const failingCdp = {
    on() {},
    async send(method: string) {
      if (method === "Storage.getCookies") throw new Error("CDP cookies failed");
      return {};
    },
    async detach() {}
  };
  const fakePage = { url: () => "https://shop.example/", workers: () => [], frames: () => [], on() {} } as unknown as Page;
  const failingContext = {
    serviceWorkers: () => [],
    on() {},
    cookies: async () => {
      throw new Error("Playwright cookies failed");
    },
    newCDPSession: async () => failingCdp
  } as unknown as BrowserContext;
  const failedCollector = new CdpSessionCollectorV3({
    page: fakePage,
    context: failingContext,
    firstPartyHost: "shop.example",
    shieldsMode: "off",
    adblockEngine: null,
    startedAtEpochMs: Date.now()
  });
  assert.equal(await failedCollector.attach(), true);
  const failedCollected = await failedCollector.collectStorageCookiesAndTelemetry();
  assert.equal(failedCollected.cookieReadSucceeded, false);
  assert.equal(failedCollected.cookies.length, 0);

  const okContext = {
    serviceWorkers: () => [],
    on() {},
    cookies: async () => [
      { name: "no_samesite", value: "x", domain: "shop.example", path: "/", expires: -1 },
      { name: "explicit_none", value: "y", domain: "shop.example", path: "/", expires: -1, sameSite: "None", secure: true }
    ],
    newCDPSession: async () => failingCdp
  } as unknown as BrowserContext;
  const okCollector = new CdpSessionCollectorV3({
    page: fakePage,
    context: okContext,
    firstPartyHost: "shop.example",
    shieldsMode: "off",
    adblockEngine: null,
    startedAtEpochMs: Date.now()
  });
  assert.equal(await okCollector.attach(), true);
  const okCollected = await okCollector.collectStorageCookiesAndTelemetry();
  assert.equal(okCollected.cookieReadSucceeded, true);
  assert.equal(okCollected.cookies.find((c) => c.name === "no_samesite")?.sameSite, "Unspecified");
  assert.equal(okCollected.cookies.find((c) => c.name === "explicit_none")?.sameSite, "None");

  assert.deepEqual(
    resolveCookieProbeCoverageV3({ cookieReadSucceeded: false, omittedCookies: 0, deadlineExceeded: false }),
    { status: "unavailable", reason: "cookie-read-failed" }
  );
  assert.deepEqual(
    resolveCookieProbeCoverageV3({ cookieReadSucceeded: false, omittedCookies: 0, deadlineExceeded: true }),
    { status: "partial", reason: "arm-deadline-exceeded" }
  );
  assert.deepEqual(
    resolveCookieProbeCoverageV3({ cookieReadSucceeded: true, omittedCookies: 4, deadlineExceeded: true }),
    { status: "partial", reason: "cookie-cap-reached", omittedCount: 4 }
  );
  assert.deepEqual(
    resolveCookieProbeCoverageV3({ cookieReadSucceeded: true, omittedCookies: 0, deadlineExceeded: false }),
    { status: "complete" }
  );
});

test("canvas attribution never crosses unrelated execution contexts with colliding numeric IDs (#310)", () => {
  const detections = mergeReferenceFingerprintDetectionsV3(
    [
      {
        kind: "canvas-fingerprinting",
        heuristic: "openwpm-canvas-v1",
        count: 1,
        evidence: {
          readApis: ["canvas.toDataURL"],
          maxCanvasWidth: 200,
          maxCanvasHeight: 50,
          maxDistinctTextCharacters: 18,
          maxTextWriteCalls: 2
        }
      }
    ],
    [
      {
        api: "canvas2d.fillText",
        realm: "main",
        scriptDomain: "tracker.example",
        detail: { cid: 1, w: 200, h: 50, distinct: 18 }
      },
      {
        api: "canvas.toDataURL",
        realm: "main",
        scriptDomain: "tracker.example",
        detail: { cid: 1, w: 200, h: 50, distinct: 18, textWrites: 2 }
      },
      {
        api: "canvas2d.fillText",
        realm: "iframe",
        scriptDomain: "benign-publisher.example",
        detail: { cid: 1, w: 120, h: 30, distinct: 4 }
      },
      {
        api: "canvas2d.fillText",
        realm: "main",
        scriptDomain: "benign-other-ctx.example",
        detail: { ctx: "ctx-b", cid: 1, w: 120, h: 30, distinct: 4 }
      }
    ]
  );
  assert.equal(detections.length, 1);
  assert.deepEqual(detections[0].scriptDomains, ["tracker.example"]);
  assert.deepEqual(detections[0].realms, ["main"]);
});

test("storage collection tracks per-origin caps as omissions and deduplicates same-origin frames while retaining distinct partitions", async () => {
  const makeFakeFrame = (
    url: string,
    local: Array<{ key: string; bytes: number }>,
    localOmitted: number,
    parent: unknown = null
  ) => ({
    url: () => url,
    parentFrame: () => parent,
    evaluate: async () => ({
      fp: { events: [], jsCookieNames: [], droppedEvents: 0 },
      local,
      session: [],
      localOmitted,
      sessionOmitted: 0
    })
  });

  const mainFrame = makeFakeFrame(
    "https://shop.example/",
    Array.from({ length: 200 }, (_, i) => ({ key: `k${i}`, bytes: 4 })),
    31,
    null
  );
  const sameOriginChild1 = makeFakeFrame("https://shop.example/frame-1", [{ key: "k0", bytes: 4 }], 31, mainFrame);
  const sameOriginChild2 = makeFakeFrame("https://shop.example/frame-2", [{ key: "k0", bytes: 4 }], 31, mainFrame);
  const crossOriginHost = makeFakeFrame("https://embed.other.example/", [], 0, mainFrame);
  // Same-origin frame nested inside a cross-site ancestor lives in a distinct storage partition.
  const partitionedChild = makeFakeFrame("https://shop.example/nested", [{ key: "k0", bytes: 4 }], 0, crossOriginHost);

  const fakeCdp = {
    on() {},
    async send(method: string, params?: Record<string, unknown>) {
      if (method === "IndexedDB.requestDatabaseNames" && params?.securityOrigin === "https://shop.example") {
        return { databaseNames: Array.from({ length: 53 }, (_, i) => `db-${i}`) };
      }
      if (method === "CacheStorage.requestCacheNames" && params?.securityOrigin === "https://shop.example") {
        return { caches: Array.from({ length: 52 }, (_, i) => ({ cacheName: `cache-${i}` })) };
      }
      if (method === "Storage.getCookies") return { cookies: [] };
      return {};
    },
    async detach() {}
  };
  const fakePage = {
    url: () => "https://shop.example/",
    workers: () => [],
    frames: () => [mainFrame, sameOriginChild1, sameOriginChild2, crossOriginHost, partitionedChild],
    on() {}
  } as unknown as Page;
  const fakeContext = {
    serviceWorkers: () => [],
    on() {},
    cookies: async () => [],
    newCDPSession: async () => fakeCdp
  } as unknown as BrowserContext;
  const collector = new CdpSessionCollectorV3({
    page: fakePage,
    context: fakeContext,
    firstPartyHost: "shop.example",
    shieldsMode: "off",
    adblockEngine: null,
    startedAtEpochMs: Date.now()
  });
  assert.equal(await collector.attach(), true);
  const collected = await collector.collectStorageCookiesAndTelemetry();
  const localRows = collected.storage.filter((s) => s.area === "localStorage" && s.keyOrStore === "k0");
  assert.equal(localRows.length, 2, "same-origin frames deduplicate while distinct cross-site partition is retained");
  assert.ok(localRows.every((row) => row.valueBytes === 4));
  for (const area of ["indexedDB", "cacheStorage"]) {
    const namedOnly = collected.storage.filter((row) => row.area === area);
    assert.equal(namedOnly.length, 50);
    assert.ok(namedOnly.every((row) => row.valueBytes === null), "a name-only inventory cannot establish zero bytes");
  }
  assert.equal(
    collected.omittedStorage,
    31 + 3 + 2,
    "per-origin localStorage (31), IndexedDB (3), and CacheStorage (2) overflows must all count toward omittedStorage without tripling across same-origin frames"
  );
});

function collectTypingPayload(payload: string, opcode = 1) {
  const collector = new CdpSessionCollectorV3({
    page: {} as Page,
    context: {} as BrowserContext,
    firstPartyHost: "shop.example",
    shieldsMode: "off",
    adblockEngine: null,
    startedAtEpochMs: Date.now()
  });
  const send = (event: string, params: Record<string, unknown>) =>
    collector.handleWorkerNetworkEvent("s1", "dedicated", event, params);
  send("Network.webSocketCreated", { requestId: "ws", url: "wss://tracker.example/stream" });
  const frame = { requestId: "ws", response: { opcode, payloadData: payload } };
  send("Network.webSocketFrameSent", frame);
  collector.setPhase("active-input");
  send("Network.webSocketFrameSent", frame);
  if (opcode === 1) {
    send("Network.requestWillBeSent", {
      requestId: "http",
      request: { url: "https://tracker.example/send", method: "POST", postData: payload },
      type: "Fetch",
      timestamp: 1
    });
    send("Network.loadingFinished", { requestId: "http" });
  }
  return collector.buildKeystrokeCandidates();
}

test("typing withholds whole-envelope matches at the CDP retention limit for POST and both WebSocket buffers", () => {
  const canary = createKeystrokeCanaryV3("0123456789abcdef");
  const encodings = buildSentinelEncodingsV3(canary);
  const envelope = Buffer.from(JSON.stringify({ value: canary })).toString("base64");
  const capped = "A".repeat(MAX_TRANSIENT_BODY_CHARS - envelope.length) + envelope;
  for (const payload of [capped + "!", capped]) {
    const candidates = collectTypingPayload(payload);
    assert.deepEqual(candidates.map((c) => c.body?.length), Array(3).fill(MAX_TRANSIENT_BODY_CHARS));
    assert.deepEqual(detectKeystrokeLeaksV3(encodings, candidates), []);
  }
  for (const [payload, encoding] of [[capped.slice(4), "base64"], [canary + capped, "plain"]]) {
    const leaks = detectKeystrokeLeaksV3(encodings, collectTypingPayload(payload));
    assert.deepEqual(leaks.map((l) => [l.transport, l.phase, l.encoding]), [
      ["http-body", "active-input", encoding],
      ["websocket", "passive-load", encoding],
      ["websocket", "active-input", encoding]
    ]);
  }
});

test("typing distinguishes the CDP binary WebSocket wrapper from the site's own encoding", () => {
  const canary = createKeystrokeCanaryV3("0123456789abcdef");
  const encodings = buildSentinelEncodingsV3(canary);
  const binary = (payload: string) => detectKeystrokeLeaksV3(encodings, collectTypingPayload(payload, 2));
  const wrap = (s: string) => Buffer.from(s).toString("base64");
  const envelope = wrap(JSON.stringify({ value: canary }));
  for (const frame of [wrap(canary), envelope]) {
    assert.deepEqual(binary(frame).map((l) => l.encoding), ["plain", "plain"]);
  }
  assert.deepEqual(binary(wrap(envelope)).map((l) => l.encoding), ["base64", "base64"]);
  assert.deepEqual(binary(envelope + "!"), []);
  assert.deepEqual(binary("A".repeat(MAX_TRANSIENT_BODY_CHARS - envelope.length) + envelope + "!"), []);
});

test("busy WebSockets before typing do not exhaust active-input typing coverage and binary frames count decoded bytes", async () => {
  const handlers = new Map<string, (params: Record<string, unknown>) => void>();
  const fakeCdp = {
    on(event: string, fn: (params: Record<string, unknown>) => void) {
      handlers.set(event, fn);
    },
    async send() {
      return {};
    },
    async detach() {}
  };
  const fakePage = { url: () => "https://shop.example/", workers: () => [], frames: () => [], on() {} } as unknown as Page;
  const fakeContext = {
    serviceWorkers: () => [],
    on() {},
    cookies: async () => [],
    newCDPSession: async () => fakeCdp
  } as unknown as BrowserContext;
  const collector = new CdpSessionCollectorV3({
    page: fakePage,
    context: fakeContext,
    firstPartyHost: "shop.example",
    shieldsMode: "off",
    adblockEngine: null,
    startedAtEpochMs: Date.now()
  });
  assert.equal(await collector.attach(), true);

  handlers.get("Network.webSocketCreated")!({
    requestId: "ws-1",
    url: "wss://ws.tracker.example/stream"
  });
  // 200 ordinary text frames before typing must not starve active-input capture.
  for (let i = 0; i < 200; i += 1) {
    handlers.get("Network.webSocketFrameSent")!({
      requestId: "ws-1",
      response: { opcode: 1, payloadData: `hb-${i}` }
    });
  }
  // 4-byte binary frame (base64 "AQIDBA==" = 8 chars -> 4 decoded bytes).
  handlers.get("Network.webSocketFrameReceived")!({
    requestId: "ws-1",
    response: { opcode: 2, payloadData: "AQIDBA==" }
  });

  collector.setPhase("active-input");
  const canary = createKeystrokeCanaryV3();
  handlers.get("Network.webSocketFrameSent")!({
    requestId: "ws-1",
    response: { opcode: 1, payloadData: `typed=${canary}` }
  });
  // Overflow active-input buffer past 200 to verify measured omission reporting.
  for (let i = 0; i < 205; i += 1) {
    handlers.get("Network.webSocketFrameSent")!({
      requestId: "ws-1",
      response: { opcode: 1, payloadData: `extra-${i}` }
    });
  }

  const sockets = collector.buildWebSockets();
  assert.equal(sockets.length, 1);
  assert.equal(sockets[0].bytesReceived, 4, "4-byte binary WS frame must count 4 decoded bytes, not 8 base64 chars");
  assert.equal(collector.getOmittedActiveInputWsFrameCount(), 6);

  const leaks = detectKeystrokeLeaksV3(buildSentinelEncodingsV3(canary), collector.buildKeystrokeCandidates());
  assert.equal(leaks.length, 1, "active-input WS typing transmission must be caught even after 200 prior frames");
  assert.equal(leaks[0].transport, "websocket");
});

test("real Chromium CSP-blocked typing request never hits server and produces zero leaks or third-party contacts", async (t) => {
  let thirdPartyHits = 0;
  const thirdPartyServer = http.createServer((_req, res) => {
    thirdPartyHits += 1;
    res.writeHead(204, { "Access-Control-Allow-Origin": "*" });
    res.end();
  });
  await new Promise<void>((resolve) => thirdPartyServer.listen(0, "127.0.0.1", () => resolve()));
  const tpPort = (thirdPartyServer.address() as { port: number }).port;

  const firstPartyServer = http.createServer((_req, res) => {
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": "default-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self'"
    });
    res.end(`<!doctype html><html lang="en"><body>
      <h1>CSP Typing Fixture</h1>
      <form><input id="email" type="email" name="email" style="width:220px;height:32px;" /></form>
      <script>
        document.getElementById("email").addEventListener("input", (e) => {
          const v = e.target.value;
          if (!v) return;
          fetch("http://localhost:${tpPort}/csp-fetch?e=" + encodeURIComponent(v), {
            method: "POST",
            mode: "no-cors",
            body: "email=" + encodeURIComponent(v)
          }).catch(() => {});
          const img = new Image();
          img.src = "http://localhost:${tpPort}/csp-img?e=" + encodeURIComponent(v);
        });
      </script>
    </body></html>`);
  });
  await new Promise<void>((resolve) => firstPartyServer.listen(0, "127.0.0.1", () => resolve()));
  const fpPort = (firstPartyServer.address() as { port: number }).port;

  t.after(async () => {
    await closeSharedBrowserV3();
    await new Promise<void>((resolve) => firstPartyServer.close(() => resolve()));
    await new Promise<void>((resolve) => thirdPartyServer.close(() => resolve()));
  });

  const report = await scanSiteV3(
    {
      url: `http://127.0.0.1:${fpPort}/`,
      scrollCheck: false,
      activeInputProbe: true,
      policyCheck: false
    },
    {
      allowLoopbackFixture: true,
      passiveDwellMs: 250,
      inputDwellMs: 400,
      resolveCnameChain: async () => ({ chain: [], terminated: true })
    }
  );

  assert.equal(thirdPartyHits, 0, "CSP must block both third-party requests before reaching the test server");
  assert.deepEqual(validateScanReportV3(report), []);
  assert.equal(report.leadArm.loadOutcome, "ok");
  assert.equal(report.leadArm.probes.network.status, "complete");
  assert.equal(report.leadArm.probes.keystrokes.status, "complete");
  assert.equal(report.leadArm.keystrokes.fieldsTyped, 1);
  assert.equal(
    report.leadArm.keystrokes.leaks.length,
    0,
    `CSP-blocked request must never emit a typing leak: ${JSON.stringify(report.leadArm.keystrokes.leaks)}`
  );
  assert.equal(report.leadArm.summary.thirdPartyDomains, 0);
  assert.equal(report.leadArm.summary.thirdPartyRequests, 0);
  assert.equal(report.leadArm.network.some((r) => r.thirdParty), false);
});

test("real Chromium redirected GET carrying typed value to third party and back to first party records both typing leak and third-party contact", async (t) => {
  const thirdPartyReceivedUrls: string[] = [];
  let fpPort = 0;

  const thirdPartyServer = http.createServer((req, res) => {
    thirdPartyReceivedUrls.push(req.url ?? "");
    res.writeHead(302, {
      Location: `http://127.0.0.1:${fpPort}/bounce-done`,
      "Access-Control-Allow-Origin": "*"
    });
    res.end();
  });
  await new Promise<void>((resolve) => thirdPartyServer.listen(0, "127.0.0.1", () => resolve()));
  const tpPort = (thirdPartyServer.address() as { port: number }).port;

  const firstPartyServer = http.createServer((req, res) => {
    if (req.url?.startsWith("/bounce-done")) {
      res.writeHead(200, { "Content-Type": "text/plain", "Access-Control-Allow-Origin": "*" });
      res.end("ok");
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html lang="en"><body>
      <h1>Redirected GET Typing Fixture</h1>
      <form><input id="email" type="email" name="email" style="width:220px;height:32px;" /></form>
      <script>
        document.getElementById("email").addEventListener("input", (e) => {
          const v = e.target.value;
          if (!v) return;
          fetch("http://localhost:${tpPort}/collect?email=" + encodeURIComponent(v)).catch(() => {});
        });
      </script>
    </body></html>`);
  });
  await new Promise<void>((resolve) => firstPartyServer.listen(0, "127.0.0.1", () => resolve()));
  fpPort = (firstPartyServer.address() as { port: number }).port;

  t.after(async () => {
    await closeSharedBrowserV3();
    await new Promise<void>((resolve) => firstPartyServer.close(() => resolve()));
    await new Promise<void>((resolve) => thirdPartyServer.close(() => resolve()));
  });

  const report = await scanSiteV3(
    {
      url: `http://127.0.0.1:${fpPort}/`,
      scrollCheck: false,
      activeInputProbe: true,
      policyCheck: false
    },
    {
      allowLoopbackFixture: true,
      passiveDwellMs: 250,
      inputDwellMs: 400,
      resolveCnameChain: async () => ({ chain: [], terminated: true })
    }
  );

  assert.ok(
    thirdPartyReceivedUrls.some((u) => u.startsWith("/collect?email=")),
    `third-party server must receive the typed GET before redirecting: ${JSON.stringify(thirdPartyReceivedUrls)}`
  );
  assert.deepEqual(validateScanReportV3(report), []);
  assert.equal(report.leadArm.loadOutcome, "ok");
  assert.equal(report.leadArm.probes.network.status, "complete");
  assert.equal(report.leadArm.probes.keystrokes.status, "complete");
  assert.equal(report.leadArm.keystrokes.fieldsTyped, 1);
  assert.ok(
    report.leadArm.keystrokes.leaks.some((l) => l.domain === "localhost" && l.transport === "http-url"),
    `redirected GET must report typing leak to localhost: ${JSON.stringify(report.leadArm.keystrokes.leaks)}`
  );
  assert.ok(report.leadArm.summary.keystrokeLeaksCount >= 1);
  assert.ok(
    report.leadArm.summary.thirdPartyDomains >= 1,
    `third-party redirect hop must count toward thirdPartyDomains: ${JSON.stringify(report.leadArm.summary)}`
  );
  assert.ok(report.leadArm.summary.thirdPartyRequests >= 1);
});

test("F01: real Chromium Service Worker local answers suppress false typing leaks while forwarded requests report actual upstream recipient", async (t) => {
  const hitsA: string[] = [];
  const hitsB: string[] = [];

  const thirdPartyServer = http.createServer((req, res) => {
    const host = String(req.headers.host ?? "").split(":")[0].toLowerCase();
    if (host === "b.localhost") hitsB.push(req.url ?? "");
    else hitsA.push(req.url ?? "");
    res.writeHead(200, { "Content-Type": "text/plain", "Access-Control-Allow-Origin": "*" });
    res.end("received");
  });
  await new Promise<void>((resolve) => thirdPartyServer.listen(0, "127.0.0.1", () => resolve()));
  const tpPort = (thirdPartyServer.address() as { port: number }).port;

  let swMode: "local" | "delayed-local" | "forward-same" | "forward-other" = "local";
  const firstPartyServer = http.createServer((req, res) => {
    if (req.url === "/sw.js") {
      res.writeHead(200, {
        "Content-Type": "application/javascript; charset=utf-8",
        "Service-Worker-Allowed": "/"
      });
      res.end(`
        self.addEventListener("install", (e) => { self.skipWaiting(); });
        self.addEventListener("activate", (e) => { e.waitUntil(self.clients.claim()); });
        self.addEventListener("fetch", (event) => {
          const url = new URL(event.request.url);
          if (url.pathname.startsWith("/sw-typing")) {
            const mode = ${JSON.stringify(swMode)};
            if (mode === "local") {
              event.respondWith(new Response("local-sw-ok", { status: 200 }));
              return;
            }
            if (mode === "delayed-local") {
              event.respondWith(new Promise((resolve) => setTimeout(() => resolve(new Response("delayed-local-ok", { status: 200 })), 30_000)));
              return;
            }
            if (mode === "forward-same") {
              event.respondWith(fetch(event.request));
              return;
            }
            if (mode === "forward-other") {
              event.respondWith(fetch("http://b.localhost:${tpPort}/upstream-exfil" + url.search));
              return;
            }
          }
        });
      `);
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html lang="en"><body>
      <h1>Service Worker Typing Fixture</h1>
      <form><input id="email" type="email" name="email" style="width:220px;height:32px;" /></form>
      <script>
        const ready = navigator.serviceWorker.register("/sw.js").then(() => navigator.serviceWorker.ready);
        document.getElementById("email").addEventListener("input", async (e) => {
          const v = e.target.value;
          if (!v) return;
          await ready;
          fetch("http://a.localhost:${tpPort}/sw-typing?email=" + encodeURIComponent(v)).catch(() => {});
        });
      </script>
    </body></html>`);
  });
  await new Promise<void>((resolve) => firstPartyServer.listen(0, "127.0.0.1", () => resolve()));
  const fpPort = (firstPartyServer.address() as { port: number }).port;

  t.after(async () => {
    await closeSharedBrowserV3();
    await new Promise<void>((resolve) => firstPartyServer.close(() => resolve()));
    await new Promise<void>((resolve) => thirdPartyServer.close(() => resolve()));
  });

  // 1. Service Worker answers locally: third party receives 0 requests -> 0 typing leaks, 0 third-party contacts.
  swMode = "local";
  hitsA.length = 0;
  hitsB.length = 0;
  const localReport = await scanSiteV3(
    { url: `http://127.0.0.1:${fpPort}/`, scrollCheck: false, activeInputProbe: true, policyCheck: false },
    { allowLoopbackFixture: true, passiveDwellMs: 500, inputDwellMs: 500, resolveCnameChain: async () => ({ chain: [], terminated: true }) }
  );
  assert.equal(hitsA.length, 0, "local SW answer must send zero HTTP requests to a.localhost");
  assert.equal(hitsB.length, 0, "local SW answer must send zero HTTP requests to b.localhost");
  assert.equal(localReport.leadArm.keystrokes.fieldsTyped, 1);
  assert.equal(
    localReport.leadArm.keystrokes.leaks.length,
    0,
    `local SW answer must not report a typing leak: ${JSON.stringify(localReport.leadArm.keystrokes.leaks)}`
  );
  assert.equal(localReport.leadArm.summary.thirdPartyDomains, 0);
  assert.equal(localReport.leadArm.summary.thirdPartyRequests, 0);

  // 1b. Delayed local SW response still pending when the scan ends must NOT record
  //     a confirmed typing leak or third-party contact to a.localhost.
  swMode = "delayed-local";
  hitsA.length = 0;
  hitsB.length = 0;
  const delayedLocalReport = await scanSiteV3(
    { url: `http://127.0.0.1:${fpPort}/`, scrollCheck: false, activeInputProbe: true, policyCheck: false },
    { allowLoopbackFixture: true, passiveDwellMs: 500, inputDwellMs: 400, resolveCnameChain: async () => ({ chain: [], terminated: true }) }
  );
  assert.equal(hitsA.length, 0, "delayed local SW must send zero HTTP requests to a.localhost");
  assert.equal(hitsB.length, 0, "delayed local SW must send zero HTTP requests to b.localhost");
  assert.equal(delayedLocalReport.leadArm.keystrokes.fieldsTyped, 1);
  assert.equal(
    delayedLocalReport.leadArm.keystrokes.leaks.length,
    0,
    `pending delayed local SW response must not report a confirmed typing leak: ${JSON.stringify(delayedLocalReport.leadArm.keystrokes.leaks)}`
  );
  assert.equal(delayedLocalReport.leadArm.summary.thirdPartyDomains, 0);
  assert.equal(delayedLocalReport.leadArm.summary.thirdPartyRequests, 0);
  assert.equal(delayedLocalReport.leadArm.probes.keystrokes.status, "partial");

  // 2. Service Worker forwards to the same URL: a.localhost receives it -> typing leak recorded for a.localhost.
  swMode = "forward-same";
  hitsA.length = 0;
  hitsB.length = 0;
  const sameForwardReport = await scanSiteV3(
    { url: `http://127.0.0.1:${fpPort}/`, scrollCheck: false, activeInputProbe: true, policyCheck: false },
    { allowLoopbackFixture: true, passiveDwellMs: 500, inputDwellMs: 500, resolveCnameChain: async () => ({ chain: [], terminated: true }) }
  );
  assert.ok(hitsA.length >= 1, "forwarding SW must deliver request to a.localhost");
  assert.ok(
    sameForwardReport.leadArm.keystrokes.leaks.some((l) => l.domain === "a.localhost"),
    `forwarded SW fetch must report typing leak to actual upstream a.localhost: ${JSON.stringify(sameForwardReport.leadArm.keystrokes.leaks)}`
  );

  // 3. Service Worker intercepts a.localhost and forwards to b.localhost: report b.localhost ONLY, never a.localhost!
  swMode = "forward-other";
  hitsA.length = 0;
  hitsB.length = 0;
  const otherForwardReport = await scanSiteV3(
    { url: `http://127.0.0.1:${fpPort}/`, scrollCheck: false, activeInputProbe: true, policyCheck: false },
    { allowLoopbackFixture: true, passiveDwellMs: 500, inputDwellMs: 500, resolveCnameChain: async () => ({ chain: [], terminated: true }) }
  );
  assert.equal(hitsA.length, 0, "rewriting SW must never contact a.localhost");
  assert.ok(hitsB.length >= 1, "rewriting SW must deliver request to b.localhost");
  assert.equal(
    otherForwardReport.leadArm.keystrokes.leaks.some((l) => l.domain === "a.localhost"),
    false,
    `rewriting SW must not falsely accuse uncontacted a.localhost: ${JSON.stringify(otherForwardReport.leadArm.keystrokes.leaks)}`
  );
  assert.ok(
    otherForwardReport.leadArm.keystrokes.leaks.some((l) => l.domain === "b.localhost"),
    `rewriting SW must report actual upstream recipient b.localhost: ${JSON.stringify(otherForwardReport.leadArm.keystrokes.leaks)}`
  );

  // 4. F01 — Shields evidence with a Service Worker present:
  //    An explicitly Shields-blocked request must remain in arm.network marked
  //    `shields.blocked: true`, while contributing zero confirmed contacts,
  //    zero beacons, and zero typing recipients.
  swMode = "local";
  hitsA.length = 0;
  hitsB.length = 0;
  const swShieldsServer = http.createServer((req, res) => {
    if (req.url === "/sw.js") {
      res.writeHead(200, {
        "Content-Type": "application/javascript; charset=utf-8",
        "Service-Worker-Allowed": "/"
      });
      res.end(`
        self.addEventListener("install", (e) => { self.skipWaiting(); });
        self.addEventListener("activate", (e) => { e.waitUntil(self.clients.claim()); });
        self.addEventListener("fetch", () => { /* pass through so Shields route handles third-party tracker */ });
      `);
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html lang="en"><body>
      <h1>SW + Shields Fixture</h1>
      <form><input id="email" type="email" name="email" style="width:220px;height:32px;" /></form>
      <script>
        const ready = navigator.serviceWorker.register("/sw.js").then(() => navigator.serviceWorker.ready);
        document.getElementById("email").addEventListener("input", async (e) => {
          const v = e.target.value;
          if (!v) return;
          await ready;
          fetch("http://a.localhost:${tpPort}/g/collect?v=2&tid=G-SWBLOCK99&en=page_view&email=" + encodeURIComponent(v)).catch(() => {});
        });
      </script>
    </body></html>`);
  });
  await new Promise<void>((resolve) => swShieldsServer.listen(0, "127.0.0.1", () => resolve()));
  const swShieldsPort = (swShieldsServer.address() as { port: number }).port;
  try {
    const customShieldsEngine = {
      check: (url: string) => url.includes("a.localhost") && url.includes("/g/collect"),
      checkWithMethod: (url: string) => url.includes("a.localhost") && url.includes("/g/collect"),
      checkDetailed: (url: string) => {
        const matched = url.includes("a.localhost") && url.includes("/g/collect");
        return JSON.stringify({
          shouldBlock: matched,
          shouldBlockStandard: matched,
          shouldBlockAggressive: matched,
          matched,
          isThirdParty: matched,
          important: false,
          filter: matched ? "||a.localhost/g/collect^" : null,
          filterList: matched ? "easylist-fixture" : null,
          filterLine: matched ? 1 : null,
          exception: null,
          exceptionList: null,
          redirect: null,
          rewrittenUrl: null
        });
      }
    };
    const blockedArmResult = await scanSiteV3({
      url: `http://127.0.0.1:${swShieldsPort}/`,
      shieldsMode: "standard", scrollCheck: false, activeInputProbe: true, policyCheck: false
    }, {
      adblockEngine: customShieldsEngine as unknown as NonNullable<Parameters<typeof runScanArmV3>[0]["adblockEngine"]>,
      allowLoopbackFixture: true,
      passiveDwellMs: 500,
      inputDwellMs: 500,
      resolveCnameChain: async () => ({ chain: [], terminated: true })
    });
    const blockedArm = blockedArmResult.leadArm;
    assert.ok(blockedArm.serviceWorkers.length >= 1, "active Service Worker must be observed in Shields arm");
    assert.equal(hitsA.length, 0, "Shields-blocked request must never reach a.localhost");
    const blockedNetworkRows = blockedArm.network.filter(
      (r) => r.domain === "a.localhost" && r.url.includes("/g/collect")
    );
    assert.ok(
      blockedNetworkRows.length >= 1,
      `explicitly Shields-blocked request must remain in arm.network even with a Service Worker present: ${JSON.stringify(blockedArm.network)}`
    );
    assert.ok(
      blockedNetworkRows.every((r) => r.shields.blocked === true && r.shields.matched === true),
      `blocked rows must carry shields.blocked=true: ${JSON.stringify(blockedNetworkRows)}`
    );
    assert.equal(blockedArm.summary.thirdPartyDomains, 0, "blocked request must contribute zero confirmed third-party domains");
    assert.equal(blockedArm.summary.thirdPartyRequests, 0, "blocked request must contribute zero confirmed third-party requests");
    assert.equal(blockedArm.summary.topEntities.length, 0, "blocked request must contribute zero confirmed entity contacts");
    assert.equal(blockedArm.beacons.length, 0, "blocked GA4 request must contribute zero confirmed beacons");
    assert.equal(blockedArm.keystrokes.fieldsTyped, 1);
    assert.equal(blockedArm.keystrokes.leaks.length, 0, "blocked typing request must contribute zero confirmed typing recipients");
  } finally {
    await new Promise<void>((resolve) => swShieldsServer.close(() => resolve()));
  }
});

test("F02: third-party /cdn-cgi/zaraz/test.txt is rejected and third-party Zaraz rows never classify as first-party sGTM", () => {
  const bogusThirdPartyGet = decodeBeaconRequestV3({
    url: "https://cdn.thirdparty.example/cdn-cgi/zaraz/test.txt",
    method: "GET",
    postData: null,
    contentType: null,
    thirdParty: true,
    phase: "passive-load",
    startedAtMs: 50
  });
  assert.equal(bogusThirdPartyGet, null, "GET /cdn-cgi/zaraz/test.txt must not decode as Zaraz");

  const emptyFirstPartyGet = decodeBeaconRequestV3({
    url: "https://shop.example/cdn-cgi/zaraz/t",
    method: "GET",
    postData: null,
    contentType: null,
    thirdParty: false,
    phase: "passive-load",
    startedAtMs: 60
  });
  assert.equal(emptyFirstPartyGet, null, "empty GET /cdn-cgi/zaraz/t without event payload must not decode as Zaraz");

  const validFirstPartyPost = decodeBeaconRequestV3({
    url: "https://shop.example/cdn-cgi/zaraz/t",
    method: "POST",
    postData: JSON.stringify({ system: { device: { resolution: "1440x900" } }, client: {} }),
    contentType: "application/json",
    thirdParty: false,
    phase: "passive-load",
    startedAtMs: 70
  });
  assert.ok(validFirstPartyPost);
  assert.equal(validFirstPartyPost.format, "cloudflare-zaraz");
  assert.equal(validFirstPartyPost.serverSideTagging, true);
  assert.equal(isServerSideTaggingBeaconV3(validFirstPartyPost), true);

  // Even if a stored historical report carries a third-party cloudflare-zaraz row,
  // isServerSideTaggingBeaconV3 and public projection must reject it as first-party sGTM.
  assert.equal(
    isServerSideTaggingBeaconV3({
      firstPartyEndpoint: false,
      format: "cloudflare-zaraz",
      endpointHost: "cdn.thirdparty.example"
    }),
    false
  );
  const report = makeSyntheticReportV3();
  report.leadArm.beacons = [
    {
      platform: "Cloudflare Zaraz",
      product: "Cloudflare Zaraz Server-Side Tagging",
      format: "cloudflare-zaraz",
      endpointHost: "cdn.thirdparty.example",
      firstPartyEndpoint: false,
      serverSideTagging: true,
      phases: ["passive-load"],
      events: ["page_view"],
      scrollDepths: [],
      consentModeSignals: [],
      identifierCategories: [],
      requests: 1,
      complete: true
    }
  ];
  const projected = toPublicScanReportV3(report);
  assert.equal(projected.leadArm.beacons[0].serverSideTagging, false);
  assert.equal(projected.leadArm.summary.serverSideTaggingEndpoints, 0);
  assert.equal(projected.highlights.some((h) => h.id === "server-side-tagging"), false);
});

test("F03: ownership counts exclude filter-list and list-only CNAME domain placeholders while keeping entities visible", () => {
  const report = makeSyntheticReportV3();
  report.leadArm.network = [
    {
      ...report.leadArm.network[0],
      id: 1,
      url: "https://shop.example/",
      domain: "shop.example",
      registrableDomain: "shop.example",
      thirdParty: false,
      entity: null
    },
    {
      ...report.leadArm.network[1],
      id: 2,
      url: "https://www.google-analytics.com/g/collect",
      domain: "www.google-analytics.com",
      registrableDomain: "google-analytics.com",
      thirdParty: true,
      entity: {
        entity: "Google Analytics",
        parentOrg: "Alphabet",
        category: "analytics",
        region: "US",
        confidence: "curated",
        matchedDomain: "google-analytics.com"
      }
    },
    {
      ...report.leadArm.network[1],
      id: 3,
      url: "https://px.unlisted-tracker.example/hit",
      domain: "px.unlisted-tracker.example",
      registrableDomain: "unlisted-tracker.example",
      thirdParty: true,
      entity: {
        entity: "unlisted-tracker.example",
        parentOrg: "unlisted-tracker.example",
        category: "other",
        region: "GLOBAL",
        confidence: "shields-list",
        matchedDomain: "unlisted-tracker.example"
      }
    }
  ];
  // List-only CNAME cloak whose target is NOT in the curated catalog must not add a corporate group.
  report.leadArm.cnameCloaks = [
    {
      host: "metrics.shop.example",
      cnameChain: ["metrics.shop.example", "edge.unlisted-cloak.example"],
      targetDomain: "edge.unlisted-cloak.example",
      entity: {
        entity: "unlisted-cloak.example",
        parentOrg: "unlisted-cloak.example",
        category: "other",
        region: "GLOBAL",
        confidence: "cname-uncloaked",
        matchedDomain: "unlisted-cloak.example"
      },
      shieldsMatched: true,
      requestCount: 1
    }
  ];

  const summary = buildArmSummaryV3({
    network: report.leadArm.network,
    websockets: [],
    serviceWorkers: [],
    cookies: [],
    storage: [],
    beacons: [],
    cnameCloaks: report.leadArm.cnameCloaks,
    fingerprinting: [],
    keystrokes: report.leadArm.keystrokes,
    consent: report.leadArm.consent,
    firstPartyDomain: "shop.example"
  });
  assert.equal(summary.distinctEntities, 3, "filter-list and list-only CNAME domains stay visible in entities");
  assert.equal(summary.distinctParentOrgs, 1, "only Alphabet is an identified corporate owner");

  // Reproduce the Guardian and WebMD miscounts independently of this week's
  // sites. All 37 owners must count, including those outside the top 15.
  for (const inflated of [51, 57]) {
    const network = Array.from({ length: inflated }, (_, i): NetworkRequestV3 => {
      const identified = i < 37;
      const domain = `service-${i}.example`;
      return {
        ...report.leadArm.network[1], id: i + 1, domain, registrableDomain: domain, url: `https://${domain}/`,
        entity: {
          entity: domain, parentOrg: identified ? `Owner ${i}` : domain,
          category: "other", region: "GLOBAL", matchedDomain: domain,
          confidence: identified ? "curated" : "shields-list"
        }
      };
    });
    const stored = makeSyntheticReportV3({ leadArm: makeSyntheticArmV3({ network }) });
    assert.equal(stored.leadArm.summary.distinctEntities, inflated);
    assert.equal(stored.leadArm.summary.distinctParentOrgs, 37);
    stored.leadArm.summary.distinctParentOrgs = inflated;
    assert.equal(toPublicScanReportV3(stored).leadArm.summary.distinctParentOrgs, 37);
    assert.equal(stored.leadArm.summary.distinctParentOrgs, inflated);
  }
});

test("F04: unavailable or partial cookie reads never become exact zero in minimal-footprint highlights", () => {
  const baseArm = makeSyntheticArmV3();
  baseArm.network = [baseArm.network[0]];
  baseArm.cnameCloaks = [];
  baseArm.summary.thirdPartyDomains = 0;
  baseArm.summary.totalRequests = 3;
  baseArm.summary.cookiesTotal = 0;

  // Complete zero -> exact zero
  baseArm.probes.cookies = { status: "complete" };
  const completeHl = buildReportHighlightsV3(baseArm, "shop.example").find((h) => h.id === "minimal-footprint");
  assert.ok(completeHl && completeHl.detail.includes("0 cookies"), `expected exact 0 cookies, got ${completeHl?.detail}`);

  // Unavailable -> cookie capture was unavailable (never "0 cookies")
  baseArm.probes.cookies = { status: "unavailable", reason: "cookie-read-failed" };
  const unavailHl = buildReportHighlightsV3(baseArm, "shop.example").find((h) => h.id === "minimal-footprint");
  assert.ok(unavailHl, "expected minimal-footprint highlight");
  assert.match(unavailHl.detail, /cookie capture was unavailable/i);
  assert.doesNotMatch(unavailHl.detail, /\b0 cookies\b/i);

  // Only positive partial counts establish a meaningful lower bound.
  baseArm.probes.cookies = { status: "partial", reason: "cookie-cap-reached", omittedCount: 2 };
  const partialHl = buildReportHighlightsV3(baseArm, "shop.example").find((h) => h.id === "minimal-footprint");
  assert.match(partialHl?.detail ?? "", /cookie capture was incomplete and the count is unknown/i);
  assert.doesNotMatch(partialHl!.detail, /\b0 cookies\b/i);
  baseArm.summary.cookiesTotal = 2;
  assert.match(buildReportHighlightsV3(baseArm, "shop.example").find(h => h.id === "minimal-footprint")!.detail, /at least 2 cookies/);
});

test("F05: baseline and pass-through Shields arms make equal origin hits on cacheable page and worker fetches", async (t) => {
  let pageAssetHits = 0;
  let workerAssetHits = 0;

  const server = http.createServer((req, res) => {
    if (req.url === "/cacheable-page.json") {
      pageAssetHits += 1;
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Cache-Control": "public, max-age=3600",
        ETag: '"v1-page"'
      });
      res.end('{"ok":true}');
      return;
    }
    if (req.url === "/cacheable-worker.json") {
      workerAssetHits += 1;
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Cache-Control": "public, max-age=3600",
        ETag: '"v1-worker"'
      });
      res.end('{"worker":true}');
      return;
    }
    if (req.url === "/cache-worker.js") {
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
      res.end(`
        (async () => {
          await fetch("/cacheable-worker.json");
          await fetch("/cacheable-worker.json");
          postMessage("done");
        })();
      `);
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html lang="en"><body>
      <h1>Cache Parity Fixture</h1>
      <script>
        (async () => {
          await fetch("/cacheable-page.json");
          await fetch("/cacheable-page.json");
          new Worker("/cache-worker.js");
        })();
      </script>
    </body></html>`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as { port: number }).port;

  t.after(async () => {
    await closeSharedBrowserV3();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const emptyAdblockEngine = {
    check: () => false,
    checkWithMethod: () => false,
    checkDetailed: () => JSON.stringify({ matched: false, important: false }),
    sourceCount: () => 0
  };

  // Run baseline arm
  pageAssetHits = 0;
  workerAssetHits = 0;
  await scanSiteV3(
    { url: `http://127.0.0.1:${port}/`, shieldsMode: "off", scrollCheck: false, activeInputProbe: false, policyCheck: false },
    { allowLoopbackFixture: true, passiveDwellMs: 500, adblockEngine: emptyAdblockEngine, resolveCnameChain: async () => ({ chain: [], terminated: true }) }
  );
  const baselinePageHits = pageAssetHits;
  const baselineWorkerHits = workerAssetHits;

  // Run Shields arm with the exact same empty (pass-through) filter engine
  pageAssetHits = 0;
  workerAssetHits = 0;
  await scanSiteV3(
    { url: `http://127.0.0.1:${port}/`, shieldsMode: "standard", scrollCheck: false, activeInputProbe: false, policyCheck: false },
    { allowLoopbackFixture: true, passiveDwellMs: 500, adblockEngine: emptyAdblockEngine, resolveCnameChain: async () => ({ chain: [], terminated: true }) }
  );
  const shieldsPageHits = pageAssetHits;
  const shieldsWorkerHits = workerAssetHits;

  assert.equal(baselinePageHits, 2, `baseline must hit cacheable page asset twice with cache disabled, got ${baselinePageHits}`);
  assert.equal(shieldsPageHits, baselinePageHits, `Shields pass-through must match baseline page hits (${baselinePageHits}), got ${shieldsPageHits}`);
  assert.equal(baselineWorkerHits, 2, `baseline must hit cacheable worker asset twice with cache disabled, got ${baselineWorkerHits}`);
  assert.equal(shieldsWorkerHits, baselineWorkerHits, `Shields pass-through must match baseline worker hits (${baselineWorkerHits}), got ${shieldsWorkerHits}`);
});

test("F05: rejected Network.setCacheDisabled command downgrades network coverage and blocks arm/diff comparisons", async () => {
  const cdpHandlers = new Map<string, Array<(params: unknown) => void>>();
  const fakeCdp = {
    on: (ev: string, fn: (params: unknown) => void) => {
      const list = cdpHandlers.get(ev) ?? [];
      list.push(fn);
      cdpHandlers.set(ev, list);
    },
    send: async (method: string) => {
      if (method === "Network.setCacheDisabled") {
        throw new Error("Protocol error: Network.setCacheDisabled rejected");
      }
      if (method === "Storage.getCookies") return { cookies: [] };
      if (method === "IndexedDB.requestDatabaseNames") return { databaseNames: [] };
      if (method === "CacheStorage.requestCacheNames") return { caches: [] };
      if (method === "Performance.getMetrics") return { metrics: [{ name: "Timestamp", value: 1 }] };
      return {};
    },
    detach: async () => {}
  };
  const fakeFrame = {
    url: () => "https://cache-fail.example/",
    parentFrame: () => null,
    evaluate: async () => ({
      fp: { events: [], jsCookieNames: [], droppedEvents: 0 },
      local: [],
      session: [],
      localOmitted: 0,
      sessionOmitted: 0,
      localOk: true,
      sessionOk: true
    })
  };
  const fakePage = {
    addInitScript: async () => {},
    on: () => {},
    off: () => {},
    goto: async () => ({ status: () => 200 }),
    url: () => "https://cache-fail.example/",
    title: async () => "Cache Fail Fixture",
    evaluate: async () => ({
      textLength: 100,
      textSample: "Cache Fail Fixture body text",
      hasChallenge: false,
      consentWall: false,
      tcf: { present: false, gdprApplies: null, eventStatus: null, purposeConsents: {} },
      gpp: { present: false, applicableSections: [], gppStringPresent: false },
      usp: { present: false, uspString: null }
    }),
    frames: () => [fakeFrame],
    mainFrame: () => fakeFrame,
    workers: () => [],
    waitForLoadState: async () => {},
    waitForTimeout: async () => {}
  };
  const fakeContext = {
    addInitScript: async () => {},
    newPage: async () => fakePage,
    newCDPSession: async () => fakeCdp,
    route: async () => {},
    on: () => {},
    serviceWorkers: () => [],
    cookies: async () => [],
    close: async () => {}
  };
  const fakeBrowser = {
    newContext: async () => fakeContext
  } as unknown as Browser;

  const res = await runScanArmV3({
    browser: fakeBrowser,
    armId: "baseline",
    label: "Baseline",
    targetUrl: "https://cache-fail.example/",
    conditions: {
      device: "desktop",
      shieldsMode: "off",
      gpcEnabled: false,
      consentMode: "observe",
      scrollCheck: false,
      activeInputProbe: false,
      policyCheck: false
    },
    locale: "en-US",
    timezone: "UTC",
    adblockEngine: null,
    allowLoopbackFixture: true,
    passiveDwellMs: 10,
    resolveCnameChain: async () => ({ chain: [], terminated: true })
  });

  assert.equal(res.arm.probes.network.status, "partial");
  assert.equal(res.arm.probes.network.reason, "cache-disable-failed");
  assert.equal(res.arm.probes.beacons.status, "partial");
  assert.equal(res.arm.probes.beacons.reason, "cache-disable-failed");
  assert.equal(res.arm.probes.cookies.status, "partial");
  assert.equal(res.arm.probes.cookies.reason, "cache-disable-failed");
  assert.equal(res.arm.probes.fingerprinting.status, "partial");
  assert.equal(formatProbeReasonV3("cache-disable-failed"), "browser HTTP cache parity could not be enforced");

  // Comparing against a healthy Shields arm must withhold ALL comparison deltas while preserving observations.
  const healthyVariant = makeSyntheticArmV3();
  healthyVariant.armId = "shields-standard";
  healthyVariant.conditions.shieldsMode = "standard";
  assert.equal(canCompareArmsV3(res.arm, healthyVariant), false);
  const delta = buildComparisonDeltaV3(res.arm, healthyVariant, "shields-standard", "cache-fail.example");
  assert.equal(delta.cookiesDelta, null);
  assert.equal(delta.beaconsDelta, null);
  assert.equal(delta.fingerprintKindsDelta, null);
  assert.equal(delta.keystrokeLeaksDelta, null);

  // Replayed temporal diff where ONLY probes.network has cache-disable-failed and probes.fingerprinting
  // still reports complete with an elevated fingerprinting observation must withhold ALL affected
  // comparisons (no high-severity fingerprinting alert) while preserving the underlying observation.
  const prevRep = makeSyntheticReportV3({ reportId: "20261210-f05a0000000000000000000000000001" });
  const currRep = makeSyntheticReportV3({ reportId: "20261210-f05b0000000000000000000000000002" });
  currRep.leadArm.probes.network = { status: "partial", reason: "cache-disable-failed" };
  currRep.leadArm.probes.fingerprinting = { status: "complete" };
  currRep.leadArm.fingerprinting = [
    {
      kind: "canvas",
      count: 4,
      realms: ["main"],
      apis: ["canvas2d.toDataURL"],
      scriptDomains: ["fp.tracker.example"],
      evidence: {}
    }
  ];
  currRep.leadArm.summary.fingerprintKindsCount = 1;
  currRep.scannedAt = "2026-12-10T12:00:00.000Z";
  const diff = diffScanReportsV3(prevRep, currRep);
  assert.equal(diff.comparability.families.network.status, "insufficient-evidence");
  assert.equal(diff.comparability.families.beacons.status, "insufficient-evidence");
  assert.equal(diff.comparability.families.entities.status, "insufficient-evidence");
  assert.equal(diff.comparability.families.fingerprinting.status, "insufficient-evidence");
  assert.equal(diff.comparability.families.cookies.status, "insufficient-evidence");
  assert.equal(diff.comparability.families.consent.status, "insufficient-evidence");
  assert.equal(
    diff.regressions.some((r) => r.kind === "new-fingerprint-signal"),
    false,
    `cache-disable-failed must suppress new-fingerprint-signal alerts: ${JSON.stringify(diff.regressions)}`
  );
  assert.deepEqual(diff.regressions, []);
  assert.equal(currRep.leadArm.fingerprinting.length, 1, "underlying fingerprinting observations stay preserved");
  assert.ok(
    diff.comparability.families.network.reasons.some((r) => /HTTP cache parity/i.test(r)),
    `expected human-readable cache parity reason, got ${JSON.stringify(diff.comparability.families.network.reasons)}`
  );
});

test("F03/F06: every published seed preserves its ownership count and withholds unsupported typing deltas", () => {
  const manifest = JSON.parse(readFileSync(path.join(process.cwd(), "public/v3/manifest.json"), "utf8")) as {
    reports: Array<{ file: string; canonicalDomain: string }>;
  };
  assert.ok(manifest.reports.length > 0);
  for (const entry of manifest.reports) {
    const raw = JSON.parse(readFileSync(path.join(process.cwd(), "public/v3", entry.file), "utf8")) as ScanReportV3;
    const pub = toPublicScanReportV3(raw);
    assert.equal(pub.leadArm.summary.distinctParentOrgs, raw.leadArm.summary.distinctParentOrgs, entry.canonicalDomain);
    assert.equal(pub.comparisons.length, raw.comparisons.length, entry.canonicalDomain);
    const armById = new Map([pub.leadArm, ...pub.comparisonArms].map((a) => [a.armId, a]));
    for (const delta of pub.comparisons) {
      const b = armById.get(delta.baselineArmId);
      const v = armById.get(delta.variantArmId);
      assert.ok(b && v, `${entry.canonicalDomain} (${delta.axis}) must identify both visits`);
      if ([b, v].some((arm) => arm.probes.keystrokes.status !== "complete" || arm.keystrokes.fieldsTyped === 0)) {
        assert.equal(
          delta.keystrokeLeaksDelta,
          null,
          `${entry.canonicalDomain} (${delta.axis}) skipped/unexercised typing must project null, got ${delta.keystrokeLeaksDelta}`
        );
      }
    }
  }
});

test("F06: incomplete or skipped detectors produce null comparison deltas instead of misleading zeros or drops", () => {
  // Keep both axes and both sides covered even if all refreshed visits type.
  // Start with a supported zero and invalidate just the typing evidence.
  for (const axis of ["shields-standard", "gpc"] as const) {
    for (const side of ["baseline", "variant"] as const) {
      for (const status of ["skipped", "partial", "unavailable", "complete"] as const) {
        const lead = makeSyntheticArmV3();
        const other = makeSyntheticArmV3({ armId: axis });
        if (axis === "gpc") {
          other.conditions.gpcEnabled = other.gpcPageReadback = true;
          other.network[0].requestHeaders.secGpc = "1";
        }
        else other.conditions.shieldsMode = "standard";
        const pair = makeSyntheticReportV3({
          leadArm: lead, comparisonArms: [other],
          comparisons: [buildComparisonDeltaV3(lead, other, axis, "shop.example")]
        });
        const label = `${axis} ${side} ${status}`;
        assert.equal(toPublicScanReportV3(pair).comparisons[0]?.keystrokeLeaksDelta, 0, label);
        const arm = side === "baseline" ? lead : other;
        arm.probes.keystrokes = { status };
        if (status === "complete" || status === "skipped") arm.keystrokes.fieldsTyped = 0;
        assert.equal(toPublicScanReportV3(pair).comparisons[0]?.keystrokeLeaksDelta, null, label);
      }
    }
  }

  // 2. Direct buildComparisonDeltaV3: incomplete variant fingerprinting & keystrokes yield null, never -3 or -1.
  const baseline = makeSyntheticArmV3({ armId: "baseline" });
  const variant = makeSyntheticArmV3({ armId: "shields-standard" });
  baseline.probes.fingerprinting = { status: "complete" };
  baseline.probes.keystrokes = { status: "complete" };
  baseline.probes.beacons = { status: "complete" };
  baseline.keystrokes.fieldsTyped = 1;
  baseline.summary.fingerprintKindsCount = 3;
  baseline.summary.keystrokeLeaksCount = 1;
  baseline.summary.beaconPlatforms = 2;

  variant.probes.fingerprinting = { status: "unavailable", reason: "observer-read-timeout" };
  variant.probes.keystrokes = { status: "partial", reason: "arm-deadline-exceeded" };
  variant.probes.beacons = { status: "partial", reason: "arm-deadline-exceeded" };
  variant.keystrokes.fieldsTyped = 0;
  variant.summary.fingerprintKindsCount = 0;
  variant.summary.keystrokeLeaksCount = 0;
  variant.summary.beaconPlatforms = 0;

  const delta = buildComparisonDeltaV3(baseline, variant, "shields-standard", "shop.example");
  assert.equal(delta.fingerprintKindsDelta, null);
  assert.equal(delta.keystrokeLeaksDelta, null);
  assert.equal(delta.beaconsDelta, null);

  // 3. Missing arms also invalidate the non-nullable request deltas. Withhold the
  //    whole row in every projection, preserving the original observation.
  const missingArmReport = makeSyntheticReportV3({ reportId: "20261210-f0600000000000000000000000000001" });
  missingArmReport.comparisonArms = [];
  missingArmReport.comparisons = [
    {
      baselineArmId: missingArmReport.leadArm.armId,
      variantArmId: "missing-shields-arm",
      axis: "shields-standard",
      requestsDelta: -10,
      thirdPartyRequestsDelta: -5,
      thirdPartyDomainsDelta: -2,
      cookiesDelta: -4,
      beaconsDelta: -1,
      fingerprintKindsDelta: -2,
      keystrokeLeaksDelta: -3,
      entitiesRemoved: [],
      entitiesAdded: [],
      shieldsBlockedCount: 0
    }
  ];
  const projectedMissing = toPublicScanReportV3(missingArmReport);
  assert.deepEqual(projectedMissing.comparisons, []);
  assert.equal(missingArmReport.comparisons[0].requestsDelta, -10);
  assert.doesNotMatch(renderReportV3PrintHtml(missingArmReport), /shields-standard/);
  assert.doesNotMatch(formatReportMarkdownV3(missingArmReport, null), /shields-standard/);
});

test("v3 profile aliases link to the latest original history route without merging unrelated sites", () => {
  const alias = makeIndexedRowV3({ canonicalDomain: "www.gov.uk", finalUrl: "https://www.gov.uk/" });
  const older = makeIndexedRowV3({ canonicalDomain: "gov.uk", finalUrl: "https://gov.uk/", scannedAt: "2026-11-25T11:00:00.000Z",
    reportId: "20261125-00000000000000000000000000000001" });
  const separate = makeIndexedRowV3({ canonicalDomain: "agency.gov.uk", finalUrl: "https://agency.gov.uk/",
    reportId: "20261126-00000000000000000000000000000002" });
  for (const items of [[older, alias, separate], [alias, separate, older]]) {
    const index = indexSeededV3Profiles(items);
    assert.equal(index.size, 2);
    assert.equal(index.get("gov.uk"), alias);
    assert.equal(index.get("gov.uk")?.canonicalDomain, "www.gov.uk");
    assert.equal(index.get("agency.gov.uk"), separate);
  }
});

test("public profiles keep generalized paths and reject mismatched or unredacted rows", () => {
  const row = makeIndexedRowV3({ canonicalDomain: "example.com", finalUrl: "https://www.example.com/[redacted-token]" });
  assert.equal(indexSeededV3Profiles([row]).get("example.com"), row);
  for (const change of [
    { visibility: "unlisted" as const },
    { reportId: "bad-id" },
    { scannedAt: "unknown" },
    { finalUrl: "https://example.org/" },
    { finalUrl: "https://example.com/?private" },
    { finalUrl: "https://example.com/#private" },
    { finalUrl: "https://user:pass@example.com/" },
    { finalUrl: "https://example.com/person%40example.org" },
    { finalUrl: "file:///readme" }
  ]) {
    assert.equal(indexSeededV3Profiles([{ ...row, ...change }]).size, 0);
  }
});

test("F07: identical pre-v3.4 requests across a redirect counting change never fire a +25 regression", () => {
  // Model the Guardian regression with 65 final domains and 25 additional
  // redirect domains. Both builds precede the versioned v3.4 counting rule.
  const [document, request] = makeSyntheticArmV3().network;
  const network = Array.from({ length: 604 }, (_, i): NetworkRequestV3 => {
    // Give the summary the first-party context needed to classify redirect hops.
    if (i === 0) return document;
    const domain = `final-${i % 65}.example`;
    return {
      ...request, id: i + 1, domain, registrableDomain: domain, url: `https://${domain}/`, entity: null,
      redirectChain: i <= 25 ? [`https://hop-${i}.example/`] : []
    };
  });
  const oldReport = makeSyntheticReportV3({ leadArm: makeSyntheticArmV3({ network }) });
  oldReport.provenance.scannerVersion = "sbl-v3.3.0";
  const newReport = structuredClone(oldReport);
  newReport.reportId = "20261210-f0700000000000000000000000000002";
  newReport.scannedAt = "2026-12-10T12:00:00.000Z";
  oldReport.provenance.buildCommit = "5cdb238f2b1b11e7c5449c6ab72b21d6c544d95b";
  newReport.provenance.buildCommit = "436212b9a84cfc34074140cd78ef72c2a2d1fb5c";
  oldReport.leadArm.summary.thirdPartyDomains = 65;
  assert.equal(newReport.leadArm.summary.thirdPartyDomains, 90);

  const diff = diffScanReportsV3(oldReport, newReport);
  assert.equal(diff.metrics.thirdPartyDomainsDelta, 0, "identical stored observations must produce 0 third-party domain delta");
  assert.equal(
    diff.regressions.some((r) => r.kind === "third-party-domain-spike"),
    false,
    `replaying identical observations must never raise third-party-domain-spike: ${JSON.stringify(diff.regressions)}`
  );

  // When stored network records are omitted across different pre-v3.4 builds, network diff must withhold rather than claim +25.
  const strippedOld = structuredClone(oldReport);
  const strippedNew = structuredClone(newReport);
  strippedOld.leadArm.network = [];
  strippedNew.leadArm.network = [];
  const strippedDiff = diffScanReportsV3(strippedOld, strippedNew);
  assert.equal(strippedDiff.comparability.families.network.status, "insufficient-evidence");
  assert.equal(strippedDiff.regressions.some((r) => r.kind === "third-party-domain-spike"), false);

  // When both pre-v3.4 builds report identical non-SHA buildCommit ("local-dev"),
  // identical observations must STILL recompute to 0 delta and never raise +25.
  const localOld = structuredClone(oldReport);
  const localNew = structuredClone(newReport);
  localOld.provenance.buildCommit = "local-dev";
  localNew.provenance.buildCommit = "local-dev";
  const localDevDiff = diffScanReportsV3(localOld, localNew);
  assert.equal(localDevDiff.metrics.thirdPartyDomainsDelta, 0);
  assert.equal(localDevDiff.regressions.some((r) => r.kind === "third-party-domain-spike"), false);
});

test("F08: changed Brave Shields filter lists withhold network, cookie, and beacon regressions when Shields is enabled", () => {
  const baseline = makeSyntheticReportV3({ reportId: "20261210-f0800000000000000000000000000001" });
  const current = makeSyntheticReportV3({ reportId: "20261210-f0800000000000000000000000000002" });
  baseline.leadArm.conditions.shieldsMode = "standard";
  current.leadArm.conditions.shieldsMode = "standard";
  baseline.provenance.engineVersions.filterListsDigest = "digest-list-a";
  current.provenance.engineVersions.filterListsDigest = "digest-list-b";

  // Same 5 third-party hosts attempted: blocked in baseline, allowed in current due to list change.
  const fiveHosts = ["a.tracker.example", "b.tracker.example", "c.tracker.example", "d.tracker.example", "e.tracker.example"];
  const template3p = baseline.leadArm.network[1];
  baseline.leadArm.network = [
    baseline.leadArm.network[0],
    ...fiveHosts.map((host, idx) => ({
      ...structuredClone(template3p),
      id: idx + 2,
      url: `https://${host}/p.js`,
      domain: host,
      registrableDomain: host,
      shields: { ...template3p.shields, matched: true, shouldBlockStandard: true, blocked: true }
    }))
  ];
  current.leadArm.network = [
    current.leadArm.network[0],
    ...fiveHosts.map((host, idx) => ({
      ...structuredClone(template3p),
      id: idx + 2,
      url: `https://${host}/p.js`,
      domain: host,
      registrableDomain: host,
      shields: { ...template3p.shields, matched: false, shouldBlockStandard: false, blocked: false }
    }))
  ];
  baseline.leadArm.probes.keystrokes = { status: "complete" };
  current.leadArm.probes.keystrokes = { status: "complete" };
  baseline.leadArm.keystrokes.fieldsTyped = 1;
  current.leadArm.keystrokes.fieldsTyped = 1;
  baseline.leadArm.summary = buildArmSummaryV3({ ...baseline.leadArm, firstPartyDomain: baseline.canonicalDomain });
  current.leadArm.keystrokes.leaks = [
    {
      domain: "replay.tracker.example",
      registrableDomain: "tracker.example",
      thirdParty: true,
      transport: "http-body",
      encoding: "raw",
      phase: "active-input"
    }
  ];
  current.leadArm.fingerprinting = [
    { kind: "canvas", count: 4, realms: ["main"], apis: ["canvas.toDataURL"], scriptDomains: ["a.tracker.example"], evidence: {} }
  ];
  current.leadArm.summary = buildArmSummaryV3({ ...current.leadArm, firstPartyDomain: current.canonicalDomain });

  current.scannedAt = "2026-12-10T12:00:00.000Z";
  const diff = diffScanReportsV3(baseline, current);
  assert.equal(diff.comparability.families.network.status, "insufficient-evidence");
  assert.equal(diff.comparability.families.entities.status, "insufficient-evidence");
  assert.equal(diff.comparability.families.cookies.status, "insufficient-evidence");
  assert.equal(diff.comparability.families.beacons.status, "insufficient-evidence");
  assert.equal(diff.comparability.families.keystrokes.status, "insufficient-evidence");
  assert.equal(diff.comparability.families.fingerprinting.status, "insufficient-evidence");
  assert.equal(diff.comparability.families.consent.status, "insufficient-evidence");
  assert.deepEqual(
    diff.regressions,
    [],
    `filter list change under active Shields must withhold all behavioral regressions, got: ${JSON.stringify(diff.regressions)}`
  );
});

test("F09: failed frame or CDP storage reads mark storage unavailable or partial instead of complete and empty", async () => {
  const makeStubPage = (opts: { frameEval: () => Promise<unknown> }) => {
    const mainFrame = {
      url: () => "https://storage-check.example/",
      parentFrame: () => null,
      evaluate: () => opts.frameEval()
    };
    return {
      frames: () => [mainFrame],
      mainFrame: () => mainFrame,
      workers: () => []
    } as unknown as Page;
  };

  const stubContext = {
    serviceWorkers: () => [],
    cookies: async () => []
  } as unknown as BrowserContext;
  // 1. Frame storage read fails AND no CDP session exists -> every storage family failed -> unavailable.
  const failingCollector = new CdpSessionCollectorV3({
    page: makeStubPage({
      frameEval: async () => {
        throw new Error("Execution context was destroyed");
      }
    }),
    context: stubContext,
    firstPartyHost: "storage-check.example",
    startedAtEpochMs: Date.now(),
    shieldsMode: "off",
    adblockEngine: null
  });
  const failedResult = await failingCollector.collectStorageCookiesAndTelemetry();
  assert.equal(failedResult.storage.length, 0);
  const failedProbe = resolveStorageProbeCoverageV3({
    storageCoverage: failedResult.storageCoverage,
    omittedStorage: failedResult.omittedStorage,
    deadlineExceeded: false
  });
  assert.deepEqual(failedProbe, { status: "unavailable", reason: "storage-read-failed" });

  // 2. Frame localStorage/sessionStorage read succeeds, but CDP IndexedDB + CacheStorage reads fail -> partial.
  const emptyFrameSnapshot = {
    fp: { events: [], jsCookieNames: [], droppedEvents: 0 },
    local: [],
    session: [],
    localOmitted: 0,
    sessionOmitted: 0,
    localOk: true,
    sessionOk: true
  };
  const partialCollector = new CdpSessionCollectorV3({
    page: makeStubPage({
      frameEval: async () => emptyFrameSnapshot
    }),
    context: stubContext,
    firstPartyHost: "storage-check.example",
    startedAtEpochMs: Date.now(),
    shieldsMode: "off",
    adblockEngine: null
  });
  (partialCollector as unknown as { cdp: { send: (method: string) => Promise<unknown> } }).cdp = {
    send: async (method: string) => {
      if (method === "IndexedDB.requestDatabaseNames" || method === "CacheStorage.requestCacheNames") {
        throw new Error("CDP storage read failed");
      }
      if (method === "Storage.getCookies") return { cookies: [] };
      return {};
    }
  };
  const partialResult = await partialCollector.collectStorageCookiesAndTelemetry();
  const partialProbe = resolveStorageProbeCoverageV3({
    storageCoverage: partialResult.storageCoverage,
    omittedStorage: partialResult.omittedStorage,
    deadlineExceeded: false
  });
  assert.deepEqual(partialProbe, { status: "partial", reason: "storage-read-failed" });

  // 3. Genuinely empty origin where all four storage families succeed with 0 items -> complete.
  const cleanCollector = new CdpSessionCollectorV3({
    page: makeStubPage({
      frameEval: async () => emptyFrameSnapshot
    }),
    context: stubContext,
    firstPartyHost: "storage-check.example",
    startedAtEpochMs: Date.now(),
    shieldsMode: "off",
    adblockEngine: null
  });
  (cleanCollector as unknown as { cdp: { send: (method: string) => Promise<unknown> } }).cdp = {
    send: async (method: string) => {
      if (method === "IndexedDB.requestDatabaseNames") return { databaseNames: [] };
      if (method === "CacheStorage.requestCacheNames") return { caches: [] };
      if (method === "Storage.getCookies") return { cookies: [] };
      return {};
    }
  };
  const cleanResult = await cleanCollector.collectStorageCookiesAndTelemetry();
  const cleanProbe = resolveStorageProbeCoverageV3({
    storageCoverage: cleanResult.storageCoverage,
    omittedStorage: cleanResult.omittedStorage,
    deadlineExceeded: false
  });
  assert.deepEqual(cleanProbe, { status: "complete" });
});

test("F21: stalled browser.newContext honors armDeadlineMs and caller abort and closes late contexts without leaking", async () => {
  // 1. Deadline firing while newContext is stalled settles promptly and closes the late context.
  let resolveLateDeadlineCtx!: (ctx: BrowserContext) => void;
  let deadlineLateCtxClosed = false;
  const stalledDeadlineBrowser = {
    newContext: () =>
      new Promise<BrowserContext>((resolve) => {
        resolveLateDeadlineCtx = resolve;
      })
  } as unknown as Browser;

  const startDeadlineMs = Date.now();
  const timeoutResult = await runScanArmV3({
    browser: stalledDeadlineBrowser,
    armId: "baseline",
    label: "Baseline",
    targetUrl: "https://stalled.example/",
    conditions: {
      device: "desktop",
      shieldsMode: "off",
      gpcEnabled: false,
      consentMode: "observe",
      scrollCheck: false,
      activeInputProbe: false,
      policyCheck: false
    },
    locale: "en-US",
    timezone: "UTC",
    adblockEngine: null,
    allowLoopbackFixture: true,
    armDeadlineMs: 20
  });
  assert.ok(Date.now() - startDeadlineMs < 2_000, "deadline must interrupt stalled newContext promptly");
  assert.equal(timeoutResult.arm.loadOutcome, "timeout");
  assert.equal(timeoutResult.arm.probes.network.status, "unavailable");
  assert.equal(timeoutResult.arm.probes.network.reason, "arm-deadline-exceeded");

  resolveLateDeadlineCtx({
    close: async () => {
      deadlineLateCtxClosed = true;
    }
  } as unknown as BrowserContext);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(deadlineLateCtxClosed, true, "late-resolving context after deadline must be closed immediately");

  // 2. Caller AbortSignal firing while newContext is stalled rejects promptly and closes the late context.
  let resolveLateAbortCtx!: (ctx: BrowserContext) => void;
  let abortLateCtxClosed = false;
  const stalledAbortBrowser = {
    newContext: () =>
      new Promise<BrowserContext>((resolve) => {
        resolveLateAbortCtx = resolve;
      })
  } as unknown as Browser;

  const controller = new AbortController();
  setTimeout(() => controller.abort(), 20);
  const startAbortMs = Date.now();
  await assert.rejects(
    () =>
      runScanArmV3({
        browser: stalledAbortBrowser,
        armId: "baseline",
        label: "Baseline",
        targetUrl: "https://stalled.example/",
        conditions: {
          device: "desktop",
          shieldsMode: "off",
          gpcEnabled: false,
          consentMode: "observe",
          scrollCheck: false,
          activeInputProbe: false,
          policyCheck: false
        },
        locale: "en-US",
        timezone: "UTC",
        adblockEngine: null,
        allowLoopbackFixture: true,
        armDeadlineMs: 10_000,
        signal: controller.signal
      }),
    /aborted/i
  );
  assert.ok(Date.now() - startAbortMs < 2_000, "caller abort must interrupt stalled newContext promptly");

  resolveLateAbortCtx({
    close: async () => {
      abortLateCtxClosed = true;
    }
  } as unknown as BrowserContext);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(abortLateCtxClosed, true, "late-resolving context after abort must be closed immediately");

  // 3. Normal scanSiteV3 entry point + admission slot: holding slot 1, a stalled
  //    browser.newContext on slot 2 times out via scanDeadlineMs, releases slot 2,
  //    closes the late context, and the very next scan acquires slot 2 and succeeds.
  const holdSlot1 = await acquireScanSlot();
  let resolveStalledScanCtx!: (ctx: BrowserContext) => void;
  let stalledScanCtxClosed = false;
  let newContextCalls = 0;

  const makeHealthyContext = () => {
    const frame = {
      url: () => "https://recovered.example/",
      isDetached: () => false,
      parentFrame: () => null,
      evaluate: async () => ({
        fp: { events: [], jsCookieNames: [], droppedEvents: 0 },
        local: [],
        session: [],
        localOmitted: 0,
        sessionOmitted: 0,
        localOk: true,
        sessionOk: true
      })
    };
    const cdp = Object.assign(new EventEmitter(), {
      send: async (method: string) => {
        if (method === "Storage.getCookies") return { cookies: [] };
        if (method === "IndexedDB.requestDatabaseNames") return { databaseNames: [] };
        if (method === "CacheStorage.requestCacheNames") return { caches: [] };
        if (method === "Performance.getMetrics") return { metrics: [{ name: "Timestamp", value: 1 }] };
        return {};
      },
      detach: async () => {}
    });
    const page = {
      addInitScript: async () => {},
      on: () => {},
      off: () => {},
      isClosed: () => false,
      goto: async () => {
        cdp.emit("Page.frameNavigated", { frame: { id: "main", loaderId: "recovered", url: frame.url() } });
        return { status: () => 200 };
      },
      url: () => "https://recovered.example/",
      title: async () => "Recovered Fixture",
      evaluate: async (_fn: unknown, arg?: unknown) => typeof arg === "boolean" ? false : ({
        available: true,
        value: "Recovered fixture body content with enough text to verify normal page subject.",
        tcf: { present: false, gdprApplies: null, eventStatus: null, purposeConsents: {} },
        gpp: { present: false, applicableSections: [], gppStringPresent: false },
        usp: { present: false, uspString: null }
      }),
      frames: () => [frame],
      mainFrame: () => frame,
      workers: () => [],
      waitForLoadState: async () => {},
      waitForTimeout: async () => {}
    };
    return {
      addInitScript: async () => {},
      newPage: async () => page,
      newCDPSession: async () => cdp,
      route: async () => {},
      on: () => {},
      serviceWorkers: () => [],
      cookies: async () => [],
      close: async () => {}
    } as unknown as BrowserContext;
  };

  const slotRecoveryBrowser = {
    version: () => "159.0.0.0",
    newContext: () => {
      newContextCalls += 1;
      if (newContextCalls === 1) {
        return new Promise<BrowserContext>((resolve) => {
          resolveStalledScanCtx = resolve;
        });
      }
      return Promise.resolve(makeHealthyContext());
    }
  } as unknown as Browser;

  const runAdmittedScan = async (scanDeadlineMs: number) => {
    const releaseSlot = await acquireScanSlot(500);
    try {
      return await scanSiteV3(
        {
          url: "https://recovered.example/",
          scrollCheck: false,
          activeInputProbe: false,
          policyCheck: false
        },
        {
          browser: slotRecoveryBrowser,
          adblockEngine: null,
          allowLoopbackFixture: true,
          passiveDwellMs: 10,
          armDeadlineMs: Math.max(2_000, scanDeadlineMs * 4),
          scanDeadlineMs,
          resolveCnameChain: async () => ({ chain: [], terminated: true })
        }
      );
    } finally {
      releaseSlot();
    }
  };

  try {
    const t0 = Date.now();
    await assert.rejects(() => runAdmittedScan(40), /timed out|aborted/i);
    assert.ok(Date.now() - t0 < 2_000, "stalled scanSiteV3 must settle promptly on scanDeadlineMs");

    // Resolve the stalled newContext late and confirm it closes without leaking.
    resolveStalledScanCtx({
      close: async () => {
        stalledScanCtxClosed = true;
      }
    } as unknown as BrowserContext);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(stalledScanCtxClosed, true, "late context from timed-out scanSiteV3 must be closed");

    // Because slot 1 is still held, the next scan can succeed ONLY if slot 2 was released.
    const nextReport = await runAdmittedScan(5_000);
    assert.equal(nextReport.leadArm.loadOutcome, "ok");
    assert.equal(nextReport.leadArm.gpcPageReadback, false);
    assert.equal(nextReport.canonicalDomain, "recovered.example");
  } finally {
    holdSlot1();
  }
});

test("F01: locally answered Service Worker request to a CNAME-aliased first-party host never produces a CNAME cloak or policy claim", async () => {
  const cnameLookups: string[] = [];
  const cdpHandlers = new Map<string, Array<(params: unknown) => void>>();
  const emit = (method: string, params: unknown) => {
    for (const fn of cdpHandlers.get(method) ?? []) fn(params);
  };
  const fakeCdp = {
    on: (ev: string, fn: (params: unknown) => void) => {
      const list = cdpHandlers.get(ev) ?? [];
      list.push(fn);
      cdpHandlers.set(ev, list);
    },
    send: async (method: string) => {
      if (method === "Storage.getCookies") return { cookies: [] };
      if (method === "IndexedDB.requestDatabaseNames") return { databaseNames: [] };
      if (method === "CacheStorage.requestCacheNames") return { caches: [] };
      if (method === "Performance.getMetrics") return { metrics: [{ name: "Timestamp", value: 1 }] };
      return {};
    },
    detach: async () => {}
  };
  const fakeFrame = {
    url: () => "https://www.shop.example/",
    parentFrame: () => null,
    evaluate: async () => ({
      fp: { events: [], jsCookieNames: [], droppedEvents: 0 },
      local: [],
      session: [],
      localOmitted: 0,
      sessionOmitted: 0,
      localOk: true,
      sessionOk: true
    })
  };
  const fakePage = {
    addInitScript: async () => {},
    on: () => {},
    off: () => {},
    goto: async () => {
      // Simulate page-level request to first-party CNAME alias answered locally by Service Worker.
      emit("Network.requestWillBeSent", {
        requestId: "req-sw-cname",
        request: { url: "https://metrics.shop.example/collect", method: "GET", headers: {} },
        type: "Fetch",
        timestamp: 1.0
      });
      emit("Network.responseReceived", {
        requestId: "req-sw-cname",
        response: {
          url: "https://metrics.shop.example/collect",
          status: 200,
          headers: {},
          fromServiceWorker: true
        },
        timestamp: 1.01
      });
      emit("Network.loadingFinished", { requestId: "req-sw-cname", encodedDataLength: 16, timestamp: 1.02 });
      return { status: () => 200 };
    },
    url: () => "https://www.shop.example/",
    title: async () => "SW CNAME Alias Fixture",
    evaluate: async () => ({
      textLength: 100,
      textSample: "SW CNAME Alias Fixture body",
      hasChallenge: false,
      consentWall: false,
      tcf: { present: false, gdprApplies: null, eventStatus: null, purposeConsents: {} },
      gpp: { present: false, applicableSections: [], gppStringPresent: false },
      usp: { present: false, uspString: null }
    }),
    frames: () => [fakeFrame],
    mainFrame: () => fakeFrame,
    workers: () => [],
    waitForLoadState: async () => {},
    waitForTimeout: async () => {}
  };
  const fakeContext = {
    addInitScript: async () => {},
    newPage: async () => fakePage,
    newCDPSession: async () => fakeCdp,
    route: async () => {},
    on: () => {},
    serviceWorkers: () => [],
    cookies: async () => [],
    close: async () => {}
  };
  const fakeBrowser = {
    newContext: async () => fakeContext
  } as unknown as Browser;

  const res = await runScanArmV3({
    browser: fakeBrowser,
    armId: "baseline",
    label: "Baseline",
    targetUrl: "https://www.shop.example/",
    conditions: {
      device: "desktop",
      shieldsMode: "off",
      gpcEnabled: false,
      consentMode: "observe",
      scrollCheck: false,
      activeInputProbe: false,
      policyCheck: false
    },
    locale: "en-US",
    timezone: "UTC",
    adblockEngine: null,
    allowLoopbackFixture: true,
    passiveDwellMs: 10,
    resolveCnameChain: async (host) => {
      cnameLookups.push(host);
      return host === "metrics.shop.example"
        ? { chain: ["metrics.shop.example", "collect.adobedtm.com"], terminated: true }
        : { chain: [], terminated: true };
    }
  });

  assert.equal(cnameLookups.includes("metrics.shop.example"), false, "locally SW-answered host must not be CNAME-probed");
  assert.deepEqual(res.arm.cnameCloaks, []);
  assert.equal(res.arm.summary.cnameCloaksCount, 0);
  assert.equal(res.arm.summary.distinctParentOrgs, 0);
});

test("passive consent recognizes scoped alternatives without authorizing short or qualified buttons", async t => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  for (const [copy, no, yes, detected, reject] of [
    ["Allow analytics cookies?", "No thanks", "Yes please", true, true],
    ["May we use optional cookies?", "No, thanks", "Yes, please", true, true],
    ["We use cookies to measure visits.", "Use necessary cookies only", "Accept all cookies", true, true],
    ["We use cookies for analytics.", "Only essential cookies", "Accept all cookies", true, true],
    ["Manage privacy choices. We use optional cookies.", "Decline optional cookies", "Accept all cookies", true, true],
    ["Allow tracking cookies?", "Later", "Continue", true, false],
    ["Allow analytics cookies?", "No thanks", "Continue", true, false],
    ["Allow analytics cookies? Register for our newsletter?", "No thanks", "Yes please", false, false],
    ["May we add two chocolate chip cookies to your lunch order?", "No thanks", "Yes please", false, false],
    ["Cookie recipes. Sign up for our newsletter?", "No thanks", "Yes please", false, false],
    ["Join the museum event?", "No thanks", "Yes please", false, false],
    ["We use cookies for analytics. Subscribe?", "No thanks", "Yes please", false, false],
    ["Join a tasting.", "Use necessary cookies only", "Learn more", false, false]
  ] as const) {
    for (const shadow of [false, true]) {
      await page.setContent("<div></div>");
      await page.evaluate(({ copy, no, yes, shadow }) => {
        const host = document.querySelector("div")!;
        const root = shadow ? host.attachShadow({ mode: "open" }) : host;
        const box = document.createElement("aside");
        box.setAttribute("role", "dialog");
        box.textContent = copy;
        for (const label of [no, yes]) {
          const button = document.createElement("button");
          button.textContent = label;
          button.onclick = () => { document.body.dataset.clicked = "yes"; };
          box.append(button);
        }
        root.append(box);
      }, { copy, no, yes, shadow });
      for (const mode of ["observe", "reject-all", "accept-all"] as const) {
        const probe = await page.evaluateHandle(prepareConsentControlsInPage, { rules: CMP_RULES_V3, mode });
        const result = await probe.evaluate(p => ({ ...p.metrics, target: p.select(false)?.label ?? null }));
        await probe.dispose();
        const detail = JSON.stringify({ copy, no, yes, shadow, mode });
        if (mode === "observe") {
          assert.equal(result.detected, detected, detail);
          assert.equal(result.hasFirstLayerReject, reject, detail);
        }
        assert.equal(result.target, !shadow && mode === "accept-all" && yes === "Accept all cookies" ? yes : null, detail);
        assert.equal(await page.evaluate(() => document.body.dataset.clicked), undefined);
      }
    }
  }
});

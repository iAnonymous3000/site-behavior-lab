#!/usr/bin/env node

import { createServer } from "node:http";
import { assertV3ActionContrast, openV3Exports } from "./v3-report-acceptance.mjs";
import { checkOnline, watchWebStorage } from "./smoke-online-investigation.mjs";
import { checkActivityStudies, checkInvestigation, checkPractice, checkPublishedStudy } from "./smoke-investigate.mjs";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import AxeBuilder from "@axe-core/playwright";
import { chromium } from "playwright";
import { canonicalJsonV3 } from "../lib/v3/canonical-json.ts";
import { SCANNER_V3_VERSION } from "../lib/v3/scanner/version.ts";
import { siteProfileKey } from "../lib/site-profile.ts";
import { annotationText, challengeRequired, correctionSummaries, staticHeaders, watchStaticContext } from "./static-smoke-checks.mjs";
import {
  readResponseBytesWithinLimit,
  readResponseJsonWithinLimit,
  readResponseTextWithinLimit,
  withHttpOperationDeadline
} from "./http-response.mjs";
import { NAMED_FINDING_LIMITS, NEW_FINDING_LIMITS, wholeLimitHoldsString } from "../lib/finding-limits.ts";
import { resolveExactStaticDeploymentCommit } from "./static-deployment-provenance.mjs";
import { assertPublicAssets } from "./build-github-pages.mjs";
import { STATIC_EXPORT_MAX_BYTES, measureStaticExport, reportPageHtmlSizes, staticExportBoundViolation } from "./static-export-bounds.mjs";
import { reportCorrectionSuppressesIndexing, reportSubjectCorrectionEvents } from "./static-report-corrections.mjs";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(rootDir, "out");
const basePath = normalizeBasePath(
  process.env.SITE_BEHAVIOR_LAB_PAGES_BASE_PATH === undefined
    ? inferredGithubPagesBasePath()
    : process.env.SITE_BEHAVIOR_LAB_PAGES_BASE_PATH
);
const liveScanApiBase = (process.env.NEXT_PUBLIC_SITE_BEHAVIOR_LAB_SCAN_API_BASE?.trim() || "").replace(/\/+$/, "");
const openAccessScanner = process.env.NEXT_PUBLIC_SITE_BEHAVIOR_LAB_OPEN_ACCESS === "1";
const scannerFixture = process.env.STATIC_SMOKE_SCANNER_FIXTURE === "1" ? {
  ok: true, status: "ok", runtime: "static-smoke-fixture", scansAvailable: true,
  liveScan: { receiptVersion: 1, scannerVersion: SCANNER_V3_VERSION },
  openAccess: true, turnstile: true,
  capabilities: { singleScan: true, gpcComparison: true, shieldsComparison: true,
    consentComparison: false, savedReports: true, savedReportPages: true, scheduledRescans: false }
} : null;
const archivePageSize = 24;
const maxHomeHtmlBytes = 160 * 1024;
const maxReportHtmlBytes = 200 * 1024;
// Gzip sizes of the modern script tags named in the initial HTML.
// This excludes dynamic imports and subsequent navigation requests.
// Supported browsers skip Next's noModule polyfill bundle.
// Next 16 measured 185,856 gzip bytes here, up from 164,516 with Next 15.
const maxInitialJsGzipBytes = 190 * 1024;
const staticFetchTimeoutMs = 10_000;
const controlResponseMaxBytes = 64 * 1024;
const schemaResponseMaxBytes = 2 * 1024 * 1024;
const htmlResponseMaxBytes = 2 * 1024 * 1024;
const imageResponseMaxBytes = 4 * 1024 * 1024;
const corpusResponseMaxBytes = 32 * 1024 * 1024;
const fullCommitPattern = /^[0-9a-f]{40}$/;
const sha256Pattern = /^[0-9a-f]{64}$/;
const corpusJsonDecisionFields = [
  "consentChoiceState",
  "variantConsentChoiceState",
  "comparisonDecisionMode",
  "compatibilityFingerprintOrigin",
  "compatibilityFingerprintMatched"
];
const corpusJsonCohortIdentityFields = [
  "trackerCatalogDigest",
  "trackerCatalogOrigin",
  "serviceRoleTaxonomyVersion",
  "serviceRoleTaxonomyDigest",
  "metricContractVersion",
  "metricContractDigest",
  "detectorRegistryVersion",
  "detectorRegistryDigest"
];
const corpusCsvDecisionColumns = [
  "consent_choice_state",
  "variant_consent_choice_state",
  "comparison_decision_mode",
  "compatibility_fingerprint_origin",
  "compatibility_fingerprint_matched"
];
// Additive export evolution (lib/corpus-export.ts): the provenance/cohort
// columns append after the decision context so positional readers never move.
const corpusCsvProvenanceColumns = [
  "run_outcome",
  "producer",
  "acquisition",
  "build_commit",
  "methodology_version",
  "methodology_origin",
  "browser_name",
  "browser_version",
  "egress_label",
  "egress_region",
  "corpus_cohort_id",
  "corpus_cohort_denominator",
  "corpus_inclusion",
  "corpus_exclusion_reasons",
  "tracker_catalog_digest",
  "tracker_catalog_origin",
  "service_role_taxonomy_version",
  "service_role_taxonomy_digest"
];
const corpusCsvMetricContractColumns = [
  "corpus_export_schema_version",
  "metric_contract_version",
  "metric_contract_digest",
  "catalogued_service_requests",
  "tracking_service_requests",
  "delta_catalogued_service_requests",
  "delta_tracking_service_requests"
];
// Same additive rule: the cookie-family completeness flag appends after the
// metric-contract block, so every column above keeps its position.
const corpusCsvCompletenessColumns = ["cookie_evidence_complete"];
const corpusCsvCorrectionColumns = ["correction_event", "correction_state", "correction_summary", "correction_url"];
// The cohort key's detector registry appends after the correction block.
const corpusCsvDetectorRegistryColumns = ["detector_registry_version", "detector_registry_digest"];
const recordedConsentChoiceStates = ["verified", "contradicted", "weak-signal", "unavailable", "failed"];

function pass(message) {
  console.log(`PASS ${message}`);
}

function fail(message) {
  throw new Error(message);
}

async function checkMethodologyGuide(browser, baseUrl) {
  // A reader following a citation can arrive before hydration or with scripts disabled.
  const page = await browser.newPage({ javaScriptEnabled: false, viewport: { width: 320, height: 700 } });
  const url = `${baseUrl}/methodology/`;
  try {
    await page.goto(url);
    await expectText(page.locator("h1"), "How to read a scan");
    const guide = page.locator("main .methodology");
    const reference = page.locator("#technical-reference");
    if (await reference.isVisible() || (await guide.innerText()).trim().split(/\s+/).length > 300) {
      fail("methodology must open on the short guide with the technical reference available on request");
    }
    const controls = guide.locator("#details details > summary");
    if (await controls.count() !== 4) fail("methodology is missing one of the four reader questions");
    for (const control of await controls.all()) {
      await control.press("Enter");
      if (!await control.evaluate((el) => el.parentElement.open)) fail("methodology answer did not open by keyboard");
    }
    await guide.locator('.method-example a[href="#repeatability"]').click();
    const repeats = page.locator("#repeatability");
    if (!await repeats.isVisible()) fail("the guide does not reach the repeat visit results");
    await repeats.locator("details > summary").press("Enter");
    if (!await repeats.locator("table").isVisible() || await repeats.locator("tbody tr").count() !== 27) {
      fail("the December repeat visit table must include all 27 planned sites without JavaScript");
    }
    if (await page.evaluate(() => Math.max(document.body.scrollWidth, document.documentElement.scrollWidth) > window.innerWidth)) {
      fail("expanded repeat visit results overflow a 320px screen");
    }
    await reference.locator('a[href="#guide"]').click();
    await guide.locator('a[href="#technical-reference"]').click();
    if (!await reference.isVisible()) fail("full methodology reference did not open");
    // A direct visit loads no homepage stylesheet. Each limit mark must
    // stay beside its own note, including the one-line return link.
    const anchored = await guide.locator(".method-note:visible").evaluateAll(notes =>
      notes.length > 0 && notes.every(note => {
        const style = getComputedStyle(note);
        const mark = getComputedStyle(note, "::before");
        const width = parseFloat(mark.width);
        const height = parseFloat(mark.height);
        return style.position === "relative" && mark.position === "absolute" &&
          width > 0 && width < parseFloat(style.paddingLeft) &&
          height > 0 && height <= note.getBoundingClientRect().height;
      })
    );
    if (!anchored) fail("methodology limit markers must stay inside their notes and clear of text");
    if (await page.evaluate(() => Math.max(document.body.scrollWidth, document.documentElement.scrollWidth) > window.innerWidth)) {
      fail("expanded methodology overflows a 320px screen");
    }
    await reference.locator('a[href="#guide"]').click();
    if (await reference.isVisible()) fail("returning to the guide left the reference open");

    for (const id of [
      "validation", "repeatability", "v3-visit", "v3-recorded", "local-investigations", "v3-comparisons", "v3-shields", "v3-retention",
      "historical-scanner", "comparisons", "corpus", "trust-boundaries", "detector-calibration", "schema-errata"
    ]) {
      await page.goto("about:blank");
      await page.goto(`${url}#${id}`);
      const heading = page.locator(`#${id} > h2`);
      if (await heading.count() !== 1 || !await heading.isVisible()) {
        fail(`methodology citation #${id} does not reach a unique visible heading`);
      }
    }
    pass("methodology guide, keyboard disclosures and cited reference sections work without JavaScript");
  } finally {
    await page.close();
  }
  const linked = await browser.newPage({ viewport: { width: 390, height: 800 } });
  try {
    await linked.goto(`${baseUrl}/glossary/`, { waitUntil: "networkidle" });
    await linked.locator('main a[href$="/methodology/#v3-visit"]').click();
    await linked.waitForURL(url + "#v3-visit");
    const section = linked.locator("#v3-visit > h2");
    await section.waitFor();
    await linked.waitForFunction(() => {
      const heading = document.querySelector("#v3-visit > h2")?.getBoundingClientRect();
      return heading && heading.bottom > 0 && heading.top < innerHeight;
    });
  } finally {
    await linked.close();
  }
}

// The same health signal the UI uses to enable the Shields toggle. Fetched
// server-side (no CORS), so it reflects the scanner regardless of the browser's
// allow-list; treat an unreachable scanner as "no Shields".
async function scannerAdvertisesShields(apiBase) {
  if (scannerFixture) return scannerFixture.capabilities.shieldsComparison;
  try {
    const { response, value: health } = await fetchJsonResource(
      `${apiBase}/api/health`,
      { cache: "no-store" },
      "scanner health",
      controlResponseMaxBytes
    );
    if (!response.ok) return false;
    return health?.capabilities?.shieldsComparison === true;
  } catch {
    return false;
  }
}

async function installScannerFixture(context) {
  if (!scannerFixture) return;
  if (!liveScanApiBase) fail("scanner UI fixture requires the production scan API build setting");
  await context.route(`${liveScanApiBase}/**`, (route) => {
    const request = route.request();
    if (request.method() !== "GET" || new URL(request.url()).pathname !== "/api/health") {
      return route.abort();
    }
    return route.fulfill({ status: 200, contentType: "application/json",
      headers: { "access-control-allow-origin": "*" }, body: JSON.stringify(scannerFixture) });
  });
  // No CAPTCHA is solved and no token is minted by static contract checks.
  await context.route("https://challenges.cloudflare.com/**", (route) => route.fulfill({
    contentType: "application/javascript", body: "window.turnstile={render:()=>0,remove:()=>{},reset:()=>{}};"
  }));
}

async function fetchJsonResource(url, init, label, maxBytes) {
  return fetchResource(url, init, label, (response) =>
    readResponseJsonWithinLimit(response, { maxBytes, label })
  );
}

async function fetchTextResource(url, init, label, maxBytes) {
  return fetchResource(url, init, label, (response) =>
    readResponseTextWithinLimit(response, { maxBytes, label })
  );
}

async function fetchBytesResource(url, init, label, maxBytes) {
  return fetchResource(url, init, label, (response) =>
    readResponseBytesWithinLimit(response, { maxBytes, label })
  );
}

async function fetchResource(url, init, label, read) {
  return withHttpOperationDeadline(
    { timeoutMs: staticFetchTimeoutMs, label },
    async (signal) => {
      const response = await fetch(url, { ...init, signal });
      return { response, value: await read(response) };
    }
  );
}

async function main() {
  await assertStaticExportSize();
  await assertPublicAssets(path.join(rootDir, "public"), outDir);
  const manifest = await readManifest();
  // Read both exported inventories independently of the links under test.
  const publishedRows = JSON.parse(await readFile(path.join(outDir, "v3", "corpus-snapshot.json"), "utf8")).items
    .sort((a, b) => b.scannedAt.localeCompare(a.scannedAt) || b.reportId.localeCompare(a.reportId));
  const publishedHref = (row) => liveScanApiBase
    ? `${liveScanApiBase}/v3/reports/${encodeURIComponent(row.reportId)}`
    : `${basePath}/v3/reports/${encodeURIComponent(row.reportId)}.json`;
  await assertEveryReportHtmlBudget(manifest);
  const phaseReport = await findR2PhaseSmokeReport(manifest);
  const unorderedComparison = findUnorderedComparisonSmokeReport(manifest);
  const longestOgReport = await findLongestOgReport(manifest);
  const headers = staticHeaders(await readFile(path.join(outDir, "_headers"), "utf8"), liveScanApiBase);
  const server = createStaticServer(headers);
  await listen(server);
  const address = server.address();
  if (!address || typeof address === "string") fail("static smoke server did not bind to a port");

  const baseUrl = `http://127.0.0.1:${address.port}${basePath || ""}`;
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const assertHealthy = await watchStaticContext(context, baseUrl);
  await installScannerFixture(context);
  if (scannerFixture) {
    pass("static scanner UI uses test-only health; no live scan or Turnstile verification is performed");
  } else {
    console.log(liveScanApiBase
      ? "SKIP fixture-only scan confirmation, cancellation, report roundtrip and corpus races (set STATIC_SMOKE_SCANNER_FIXTURE=1)"
      : "SKIP scanner readiness, scan flows and online investigations (no scan API configured)");
  }
  const page = await context.newPage();
  try {
    await page.goto(`${baseUrl}/`, { waitUntil: "networkidle" });
    await expectText(page.locator("h1"), "See what a site does.");
    if (!(await page.getByRole("link", { name: "Investigate", exact: true }).isVisible())) {
      fail("public investigation page is missing from primary navigation");
    }
    const primary = page.getByRole("link", { name: "Investigate a website", exact: true });
    if (!await primary.isVisible() || await primary.getAttribute("href") !== basePath + "/investigate/") {
      fail("homepage is missing its investigation entry point");
    }
    if (liveScanApiBase) {
      const examples = page.getByRole("navigation", { name: "Reviewed privacy investigations" });
      const links = await examples.getByRole("link").evaluateAll(a => a.map(el => el.getAttribute("href")));
      const expected = ["cases/cdc/", "cases/medicare/", "mozilla/"].map(p => basePath + "/investigate/" + p);
      if (links.join() !== expected.join() || await examples.getByRole("button").count()) {
        fail("home examples must open reviewed evidence without requesting new visits");
      }
    }
    const inspectionSeed = publishedRows.find(row =>
      row.visibility === "corpus" && row.loadOutcome === "ok" && row.networkProbeStatus === "complete" && row.totalRequests > 1
    );
    if (!inspectionSeed) fail("no complete visit for the investigation test");
    const inspectionFile = path.join(outDir, "v3", "reports", inspectionSeed.reportId + ".json");
    await checkInvestigation(browser, baseUrl, JSON.parse(await readFile(inspectionFile, "utf8")), assertNoSeriousAxeViolations);
    pass("investigation opens, filters, compares, exports and clears files offline without sending or persisting evidence");
    await checkActivityStudies(browser, baseUrl, assertNoSeriousAxeViolations);
    pass("activity library shows only supported choice pairs and reflows on mobile without contacting publishers");
    if (liveScanApiBase) {
      await checkOnline(browser, baseUrl, liveScanApiBase, assertNoSeriousAxeViolations);
      const completed = JSON.parse(await readFile(new URL("./fixtures/smoke-online-complete.json", import.meta.url), "utf8"));
      await checkOnline(browser, baseUrl, liveScanApiBase, assertNoSeriousAxeViolations, completed);
      pass("completed two-page studies filter visits and retain policy evidence through download and offline verification");
      pass("online investigations require permission, support cancellation and recheck downloaded evidence offline");
    }
    await checkPractice(browser,baseUrl,assertNoSeriousAxeViolations);
    pass("reading exercise stays offline and exports the public questions without answers");
    await checkPublishedStudy(browser,baseUrl,assertNoSeriousAxeViolations);
    pass("the published study links to its pinned plans and observations and supports offline evidence review");
    const sample = publishedRows.find((row) =>
      row.visibility === "corpus" && row.loadOutcome === "ok" && row.networkProbeStatus === "complete"
    );
    if (!sample) fail("homepage smoke requires a successful published visit with complete network evidence");
    const assertSample = async (home) => {
      const name = liveScanApiBase ? "View a sample report" : "View a sample report (JSON)";
      const link = home.locator(".workbench-lede").getByRole("link", { name, exact: true });
      if (!(await link.isVisible()) || (await link.getAttribute("href")) !== publishedHref(sample)) {
        fail(`the homepage sample must open the latest complete published visit, ${sample.reportId}`);
      }
    };
    await assertSample(page);
    await assertPublishedSummary(page.locator(".workbench-lede"), sample);
    await assertPrimaryLandmarks(page, "static home");
    await assertNoSeriousAxeViolations(page, "static home in light theme");
    if ((await page.locator(".static-gallery, .static-report-card").count()) !== 0) {
      fail("static home eagerly rendered the saved-report archive before the visitor requested it");
    }
    await assertStaticRouteBudgets(path.join(outDir, "index.html"), {
      label: "homepage",
      maxHtmlBytes: maxHomeHtmlBytes,
      maxInitialJsGzipBytes
    });
    pass("static home defers saved-report tools on first load");
    await assertReadingBudgets();

    if (liveScanApiBase) {
      // The permission and sharing notice, mode choices and full interaction
      // disclosure must all be readable before any client script runs.
      const homeContext = await browser.newContext({ javaScriptEnabled: false, viewport: scanPhoneViewports[0] });
      const homePage = await homeContext.newPage();
      await homePage.goto(`${baseUrl}/`, { waitUntil: "domcontentloaded" });
      await assertSample(homePage);
      if (await homePage.locator(".topbar-actions .icon-button").isVisible()) {
        fail("a theme button without JavaScript cannot switch themes");
      }
      const disclosure = homePage.locator(".scan-panel .scan-disclosure");
      for (const clause of [
        "one automated, headless Chromium visit",
        "Typing is off unless you enable it",
        "privacy policy",
        "Comparison modes run two isolated visits",
        "observes consent controls without choosing for you",
        "Only scan public URLs you have permission to test",
        "Anyone with the link can read the unlisted report"
      ]) {
        await expectText(disclosure, clause);
      }
      await assertScanNotice(homePage);
      await assertPhoneScanForm(homePage, { scriptsEnabled: false });
      pass("the scan form shows permission, sharing, run choices and visit interactions without JavaScript");
      // Until health answers, no comparison is offered or refused
      // (lib/run-mode-copy.ts): the server render is that state.
      await expectText(homePage.locator(".scan-address"), "Visits need JavaScript");
      const offlineProfiles = homePage.getByRole("link", { name: "Browse historical profiles" });
      if (!await offlineProfiles.isVisible() || !((await offlineProfiles.getAttribute("href")) ?? "").endsWith("/directory/#historical-profiles") ||
          await homePage.locator(".run-mode-checking").isVisible() || await homePage.locator("#url").isEnabled() ||
          await homePage.locator('.scan-panel button[type="submit"]').isEnabled()) {
        fail("without scripts the form must explain how to read archived profiles and prevent a dead submission");
      }
      if ((await homePage.locator(".run-mode-unavailable").count()) !== 0) {
        fail("the first paint says a comparison is unavailable before the scanner's health answered");
      }
      await openHomepageTools(homePage);
      await assertFileToolsFallback(homePage);
      for (const name of ["GPC diff", "Blocker comparison (Brave Shields)"]) {
        if (await homePage.getByRole("button", { name, exact: true }).isEnabled()) {
          fail(`${name} is offered before the scanner's health answered`);
        }
      }
      for (const route of ["directory", "v3", "v3/explorer"]) {
        await homePage.goto(baseUrl + "/" + route + "/");
        await expectText(homePage.locator("main"), "JavaScript");
        const fields = homePage.locator('#directory-search, #compare-url, form[aria-label="Filter public reports"] input');
        if (!await fields.count() || !await fields.evaluateAll(nodes => nodes.every(node => node.matches(":disabled")))) {
          fail(route + " needs an explanation and disabled search without scripts");
        }
      }
      for (const route of ["investigate", "investigate/live", "investigate/verify"]) {
        await homePage.goto(`${baseUrl}/${route}/`);
        await expectText(homePage.locator("main"), "require JavaScript");
        const tools = homePage.locator("fieldset[aria-label][disabled]");
        if (!await tools.count() || await tools.locator(":is(button,input,select,textarea):enabled").count() ||
            !await homePage.getByRole("link", { name: "browse saved visits" }).isVisible()) {
          fail(`${route} must prevent dead submissions and offer readable evidence without scripts`);
        }
      }
      await homeContext.close();
      if ((await page.locator(".status-pill").textContent())?.trim() !== "Live") {
        fail("Scanner health did not reach the page. Check the scanner origin and CORS, or use STATIC_SMOKE_SCANNER_FIXTURE=1.");
      }
      // Once the test-only health answers with every comparison, the checking
      // line is gone and nothing reads as refused.
      if ((await page.locator(".run-mode-checking").count()) !== 0) fail("the run modes still say checking after health answered");
      if ((await page.locator(".run-mode-unavailable").count()) !== 0) fail("a comparison reads unavailable although health offered it");
      pass("run modes show checking until health answers, never a premature unavailable");
      if (scannerFixture) {
        await assertChallengeBeforeConfirmation(context, baseUrl);
        await assertKnownSiteLeadsWithItsReport(browser, baseUrl, manifest, publishedRows, publishedHref);
        await assertModeLinkWaitsForHealth(browser, baseUrl, manifest);
        await assertHomepageLiveV3ScanFlow(browser, baseUrl);
        await assertExact32MibV3RoundtripFlow(browser, baseUrl);
        await assertMountedCorpusExplorerRaceFlow(browser, baseUrl);
      }
    }

    // Before the hook resolves the OS preference the button is named neutrally, so the
    // locator must not depend on the effect having already run.
    const themeToggle = page.getByRole("button", { name: /Switch (?:to (?:light|dark) )?colour theme/ });
    const themeRestingShadow = await themeToggle.evaluate((button) => getComputedStyle(button).boxShadow);
    let themeToggleHasKeyboardFocus = false;
    for (let step = 0; step < 20; step += 1) {
      await page.keyboard.press("Tab");
      themeToggleHasKeyboardFocus = await themeToggle.evaluate((button) => button.matches(":focus-visible"));
      if (themeToggleHasKeyboardFocus) break;
    }
    if (!themeToggleHasKeyboardFocus) {
      fail("theme toggle is not keyboard reachable with a visible focus state");
    }
    const themeFocusShadow = await themeToggle.evaluate((button) => getComputedStyle(button).boxShadow);
    if (themeFocusShadow === "none" || themeFocusShadow === themeRestingShadow) {
      fail("theme toggle focus does not add a visible ring beyond its resting shadow");
    }
    pass("theme toggle exposes visible keyboard focus");
    await themeToggle.press("Enter");
    await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
    await assertNoSeriousAxeViolations(page, "static home in dark theme");
    await themeToggle.press("Enter");
    await page.waitForFunction(() =>
      !document.documentElement.hasAttribute("data-theme") && localStorage.getItem("sbl-theme") === null);
    await page.emulateMedia({ colorScheme: "dark" });
    await page.getByRole("button", { name: "Switch to light colour theme" }).waitFor();
    await page.emulateMedia({ colorScheme: "light" });
    await page.getByRole("button", { name: "Switch to dark colour theme" }).waitFor();
    pass("switching back removes the stored override and follows device theme changes");

    // Tab from page entry first. Closing the archive keeps keyboard focus
    // on its summary, below the theme control in the tab order.
    const archiveExamples = page.locator(".archive-examples");
    const expandArchive = archiveExamples.locator("summary");
    const earlier = archiveExamples.locator(".featured-card-site");
    if (!await expandArchive.isVisible() || !(await earlier.count()) || await earlier.first().isVisible()) {
      fail("archived examples should be available separately from current investigations");
    }
    await expandArchive.press("Enter");
    if (!await earlier.first().isVisible() || !(await expandArchive.innerText()).includes(String(await earlier.count()))) {
      fail("archived visit count or keyboard access failed");
    }
    await expandArchive.press("Enter");
    if (await earlier.first().isVisible() || !await expandArchive.evaluate(s => s.matches(":focus-visible"))) {
      fail("closing the archive should hide examples and retain visible keyboard focus on its summary");
    }
    pass("archived visits open and close by keyboard without losing focus");

    const originalSize = page.viewportSize();
    const originalText = await primary.evaluate(link => parseFloat(getComputedStyle(link).fontSize));
    await page.setViewportSize({ width: 1024, height: 900 });
    const largerText = await page.addStyleTag({ content: "html { font-size: 200% !important; }" });
    await assertNoHorizontalOverflow(page, "homepage at double text size");
    if (!await primary.evaluate((link, size) => {
      const box = link.getBoundingClientRect();
      const parent = link.parentElement.getBoundingClientRect();
      return parseFloat(getComputedStyle(link).fontSize) >= size * 1.99 &&
        box.left >= parent.left - 1 && box.right <= parent.right + 1 &&
        link.scrollWidth <= link.clientWidth + 1 && link.scrollHeight <= link.clientHeight + 1;
    }, originalText)) fail("the investigation link must fit its column with text enlarged to 200%");
    await largerText.evaluate(node => node.remove());
    await page.setViewportSize(originalSize);
    pass("the investigation link fits its column at double text size");

    // Both immutable ScanReport v2 revisions publish independently; the
    // stable alias serves the current r2 revision (RFC 10.3/14.11).
    const { response: revisionedResponse, value: revisionedSchema } = await fetchJsonResource(
      `${baseUrl}/schemas/scan-report.v2.r1.schema.json`,
      {},
      "revisioned r1 schema",
      schemaResponseMaxBytes
    );
    if (!revisionedResponse.ok) fail(`revisioned schema not served (${revisionedResponse.status})`);
    if (revisionedSchema.$id !== "https://sitebehavior.org/schemas/scan-report.v2.r1.schema.json") {
      fail("revisioned schema has the wrong $id");
    }
    const { response: aliasResponse, value: aliasSchema } = await fetchJsonResource(
      `${baseUrl}/scan-report.schema.json`,
      {},
      "stable schema alias",
      schemaResponseMaxBytes
    );
    if (!aliasResponse.ok) fail(`stable schema alias not served (${aliasResponse.status})`);
    const { response: r2Response, value: r2Schema } = await fetchJsonResource(
      `${baseUrl}/schemas/scan-report.v2.r2.schema.json`,
      {},
      "revisioned r2 schema",
      schemaResponseMaxBytes
    );
    if (!r2Response.ok) fail(`r2 revisioned schema not served (${r2Response.status})`);
    if (r2Schema.$id !== "https://sitebehavior.org/schemas/scan-report.v2.r2.schema.json") {
      fail("r2 revisioned schema has the wrong $id");
    }
    if (JSON.stringify(aliasSchema) !== JSON.stringify(r2Schema)) {
      fail("stable schema alias does not match the current r2 revision");
    }
    if (JSON.stringify(aliasSchema) === JSON.stringify(revisionedSchema)) {
      fail("stable schema alias still serves historical r1");
    }
    pass("scan-report v2 schemas published (r1 + r2 revisioned files, stable alias on r2)");
    const { response: v3Response, value: v3Schema } = await fetchJsonResource(
      `${baseUrl}/schemas/scan-report.v3.schema.json`,
      {},
      "v3 report schema",
      schemaResponseMaxBytes
    );
    if (!v3Response.ok || v3Schema.$id !== "https://sitebehavior.org/schemas/scan-report.v3.schema.json" ||
        v3Schema.$ref !== "#/definitions/ScanReportV3" ||
        v3Schema.definitions?.ScanReportV3?.properties?.schemaVersion?.const !== 3) {
      fail("v3 report schema missing or wrong generation");
    }
    pass("v3 report schema published separately from historical v2");

    const { response: methodologyResponse, value: methodologyHtml } = await fetchTextResource(
      `${baseUrl}/methodology/`,
      {},
      "methodology page",
      htmlResponseMaxBytes
    );
    if (!methodologyResponse.ok) fail(`methodology page not served (${methodologyResponse.status})`);
    if (!methodologyHtml.includes('id="schema-errata"') || !methodologyHtml.includes("Published schema errata")) {
      fail("methodology page omits the published schema errata pointer");
    }
    await checkMethodologyGuide(browser, baseUrl);
    const pagesHeaders = await readFile(path.join(outDir, "_headers"), "utf8");
    for (const group of ["chunks", "media", "css"]) {
      const prefix = `/_next/static/${group}/`;
      if (!pagesHeaders.includes(`${prefix}*\n  Cache-Control: public, max-age=31536000, immutable`)) {
        fail(`missing immutable asset rule for ${prefix}`);
      }
      for (const item of await readdir(path.join(outDir, prefix), { recursive: true, withFileTypes: true })) {
        if (item.isFile() && !/[a-f0-9]{8,}\.[^.]+$/.test(item.name)) {
          fail(`check unversioned asset ${item.name} before caching ${prefix}`);
        }
      }
    }
    pass("immutable CSS, JS and media paths contain only fingerprinted files");
    for (const schemaPath of [
      "/scan-report.schema.json",
      "/schemas/scan-report.v2.r1.schema.json",
      "/schemas/scan-report.v2.r2.schema.json"
    ]) {
      const rule = `${schemaPath}\n  Link: </methodology/#schema-errata>; rel="describedby"`;
      if (!pagesHeaders.includes(rule)) fail(`${schemaPath} omits its schema-errata companion link`);
    }
    pass("frozen schema responses point to the published errata without changing schema bytes");

    for (const cardPath of [
      "/opengraph-image",
      "/reports/*/opengraph-image"
    ]) {
      const rule = `${cardPath}\n  Content-Type: image/png`;
      if (!pagesHeaders.includes(rule)) fail(`${cardPath} omits its extensionless PNG content type`);
    }
    for (const cardPath of [
      "/opengraph-image",
      `/reports/${phaseReport.id}/opengraph-image`,
      `/reports/${longestOgReport.id}/opengraph-image`
    ]) {
      const { response, value: bytes } = await fetchBytesResource(
        `${baseUrl}${cardPath}`,
        {},
        cardPath,
        imageResponseMaxBytes
      );
      if (!response.ok || response.headers.get("content-type") !== "image/png") {
        fail(`${cardPath} was not served as image/png`);
      }
      const imageBytes = Buffer.from(bytes);
      if (
        imageBytes.length < 24 ||
        !imageBytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ||
        imageBytes.readUInt32BE(16) !== 1200 ||
        imageBytes.readUInt32BE(20) !== 630
      ) {
        fail(`${cardPath} is not a complete 1200x630 PNG`);
      }
    }
    pass(
      `extensionless social cards, including the current longest report (${longestOgReport.descriptionLength} description characters), are complete 1200x630 PNGs`
    );

    const { response: deploymentResponse, value: deployment } = await fetchJsonResource(
      `${baseUrl}/deployment.json`,
      {},
      "static deployment provenance",
      controlResponseMaxBytes
    );
    if (!deploymentResponse.ok) fail(`static deployment provenance not served (${deploymentResponse.status})`);
    if (deployment?.schemaVersion !== 1 || !fullCommitPattern.test(deployment?.deployment)) {
      fail("static deployment provenance does not contain a full source commit");
    }
    const expectedDeployment = expectedBuildCommit();
    if (expectedDeployment && deployment.deployment !== expectedDeployment) {
      fail(`static deployment provenance is ${deployment.deployment}, expected ${expectedDeployment}`);
    }
    pass(`static deployment provenance identifies ${deployment.deployment}`);

    const { response: metricContractResponse, value: metricContract } = await fetchJsonResource(
      `${baseUrl}/metric-contract.v1.json`,
      {},
      "published metric contract",
      controlResponseMaxBytes
    );
    if (!metricContractResponse.ok) fail(`published metric contract not served (${metricContractResponse.status})`);
    const publishedMetricContractVersion = metricContract?.metadata?.version;
    const publishedMetricContractDigest = metricContract?.metadata?.digest;
    if (
      typeof publishedMetricContractVersion !== "string" ||
      typeof publishedMetricContractDigest !== "string" ||
      !sha256Pattern.test(publishedMetricContractDigest) ||
      metricContract?.contract?.version !== publishedMetricContractVersion
    ) {
      fail("published metric contract does not expose a valid, self-consistent identity");
    }

    // An already-open status page must pick up every field of a new published
    // snapshot. Invalid refreshes retain the last evidence with an explicit
    // unverified state, never erase it or claim the old snapshot was refreshed.
    const statusSnapshotUrl = `${baseUrl}/status/snapshot.json`;
    const { response: statusResponse, value: statusSnapshot } = await fetchJsonResource(
      statusSnapshotUrl, {}, "public status snapshot", 64 * 1024
    );
    const v3Status = statusSnapshot.v3Corpus;
    if (!statusResponse.ok || statusSnapshot.schemaVersion !== 1 ||
        statusSnapshot.sourceRevision !== deployment.deployment ||
        !v3Status || !sha256Pattern.test(v3Status.manifestSha256) ||
        !Number.isFinite(Date.parse(v3Status.oldestScannedAt)) ||
        statusSnapshot.aggregateSiteDates.length !== statusSnapshot.siteCount) {
      fail("status snapshot does not describe this exact static artifact and its measured sites");
    }
    // The exported and hydrated pages must show the same UTC minute, even
    // when the browser and build machine have different locale conventions.
    const stamp = new Date(statusSnapshot.latestAggregateEvidence).toISOString();
    const archiveDate = `${stamp.slice(0, 10)} ${stamp.slice(11, 16)} UTC`;
    const checkArchiveDate = async (view) => {
      const displayed = await view.locator("#archive-status .status-value").innerText();
      if (displayed !== archiveDate) fail(`archive time: expected ${archiveDate}, got ${displayed}`);
    };
    const staticStatus = await browser.newPage({ javaScriptEnabled: false });
    try {
      await installScannerFixture(staticStatus.context());
      await staticStatus.goto(`${baseUrl}/status/`);
      await checkArchiveDate(staticStatus);
    } finally {
      await staticStatus.close();
    }
    // Playwright installs its clock for the entire context.
    const statusContext = await browser.newContext({ locale: "en-US" });
    await installScannerFixture(statusContext);
    const statusPage = await statusContext.newPage();
    // Expire the oldest v3 observation even when later scans remain current.
    const cutoff = Date.parse(v3Status.oldestScannedAt);
    const eightDays = 8 * 24 * 60 * 60_000;
    const afterExpiry = Math.max(cutoff + eightDays + 1, Date.parse(v3Status.latestScannedAt));
    await statusPage.clock.setFixedTime(new Date(afterExpiry));
    await statusPage.goto(`${baseUrl}/status/`, { waitUntil: "networkidle" });
    await expectText(statusPage.locator("main"), "Published evidence is checked every minute");
    const v3Card = statusPage.locator("#v3-corpus-status");
    const listsCard = statusPage.locator("#brave-lists-status");
    const archiveCard = statusPage.locator("#archive-status");
    await expectText(v3Card, `${v3Status.reportCount.toLocaleString("en-US")} reports across ${v3Status.siteCount.toLocaleString("en-US")} distinct sites`);
    await expectText(v3Card.locator(".status-badge"), "Stale");
    await expectText(v3Card, v3Status.manifestSha256.slice(0, 12));
    // Expire Brave lists independently. Historical visits have no such deadline.
    await statusPage.clock.setFixedTime(new Date(Math.max(afterExpiry, Date.parse(statusSnapshot.latestEligibleEvidence),
      Date.parse(statusSnapshot.filterFetchedAt) + eightDays + 1)));
    await statusPage.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await listsCard.locator(".state-stale").waitFor({ timeout: 10_000 });
    await expectText(listsCard.locator(".status-badge"), "Stale");
    await expectText(statusPage.locator("#archive-heading"), "Historical v1/v2 aggregates");
    await expectText(statusPage.locator('[aria-labelledby="archive-heading"]'), "This benchmark has no refresh schedule");
    await expectText(statusPage.locator('a[href="#v3-corpus-status"]'), "Published v3 scans");
    await expectText(archiveCard.locator(".state-archived"), "Archived");
    await checkArchiveDate(statusPage);
    if (/\d+ current, \d+ stale/i.test(await archiveCard.innerText())) fail("archive was given active freshness counts");
    await statusPage.route(statusSnapshotUrl, (route) => route.fulfill({ json: { ...statusSnapshot, latestAggregateEvidence: null } }));
    await statusPage.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await archiveCard.locator(".state-unknown").waitFor({ timeout: 10_000 });
    await expectText(archiveCard, "The archive dates could not be verified");
    await expectText(v3Card.locator(".status-badge"), "Stale");
    await statusPage.unroute(statusSnapshotUrl);
    await statusPage.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await archiveCard.locator(".state-archived").waitFor({ timeout: 10_000 });
    const inconsistent = { ...statusSnapshot, v3Corpus: { ...v3Status, manifestSha256: "0".repeat(64) } };
    await statusPage.route(statusSnapshotUrl, (route) => route.fulfill({ json: inconsistent }));
    await statusPage.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await v3Card.locator(".state-unknown").waitFor({ timeout: 10_000 });
    await expectText(archiveCard.locator(".status-badge"), "Unknown");
    await checkArchiveDate(statusPage);
    await expectText(v3Card, `0 current, 0 stale, ${v3Status.siteCount} unknown`);
    await expectText(v3Card, v3Status.manifestSha256.slice(0, 12));
    await statusPage.unroute(statusSnapshotUrl);
    const refreshedStatus = { ...statusSnapshot, filterSourceCount: 37, catalogVersion: "status-smoke-new-catalog" };
    await statusPage.route(statusSnapshotUrl, (route) => route.fulfill({ json: refreshedStatus }));
    await statusPage.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await statusPage.getByText("status-smoke-new-catalog", { exact: true }).waitFor({ timeout: 10_000 });
    await expectText(statusPage.locator("main"), "37 source files");
    await expectText(statusPage.locator("main"), "status-smoke-new-catalog");
    await expectText(v3Card.locator(".status-badge"), "Stale");
    await expectText(archiveCard.locator(".status-badge"), "Archived");
    await statusPage.unroute(statusSnapshotUrl);
    await statusPage.route(statusSnapshotUrl, (route) => route.fulfill({ json: { schemaVersion: 99 } }));
    await statusPage.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    for (const card of [v3Card, listsCard, archiveCard]) {
      await card.locator(".state-unknown").waitFor({ timeout: 10_000 });
    }
    await expectText(statusPage.locator("main"), "The latest published evidence has not been verified");
    await expectText(statusPage.locator("main"), "status-smoke-new-catalog");
    await statusPage.unroute(statusSnapshotUrl);
    await statusContext.close();
    pass("status refresh separates archived visits from active deadlines and discloses invalid refreshes");

    const { response: corpusJsonResponse, value: corpus } = await fetchJsonResource(
      `${baseUrl}/corpus.json`,
      {},
      "researcher JSON export",
      corpusResponseMaxBytes
    );
    if (!corpusJsonResponse.ok) fail(`researcher JSON export not served (${corpusJsonResponse.status})`);
    if (!Array.isArray(corpus?.reports) || corpus.reportCount !== corpus.reports.length) {
      fail("researcher JSON export does not contain its declared report rows");
    }
    if (
      corpus.exportSchemaVersion !== 1 ||
      corpus.metricContractVersion !== publishedMetricContractVersion ||
      corpus.metricContractDigest !== publishedMetricContractDigest ||
      !Array.isArray(corpus.cohorts) ||
      corpus.reports.some(
        (report) =>
          report?.metricContractVersion !== publishedMetricContractVersion ||
          report?.metricContractDigest !== publishedMetricContractDigest
      ) ||
      corpus.cohorts.some(
        (cohort) =>
          cohort?.metricContractVersion !== publishedMetricContractVersion ||
          cohort?.metricContractDigest !== publishedMetricContractDigest
      )
    ) {
      fail("researcher JSON export is not bound to the published metric contract identity");
    }
    const phaseReportExportRow = corpus.reports.find((report) => report?.id === phaseReport.id);
    if (!phaseReportExportRow) fail("researcher JSON export omits the committed r2 phase smoke report");
    for (const field of [...corpusJsonDecisionFields, ...corpusJsonCohortIdentityFields]) {
      if (!Object.prototype.hasOwnProperty.call(phaseReportExportRow, field)) {
        fail(`researcher JSON export omits ${field}`);
      }
    }
    if (
      !recordedConsentChoiceStates.includes(phaseReportExportRow.consentChoiceState) ||
      !recordedConsentChoiceStates.includes(phaseReportExportRow.variantConsentChoiceState) ||
      !["comparable", "raw-only"].includes(phaseReportExportRow.comparisonDecisionMode) ||
      phaseReportExportRow.compatibilityFingerprintOrigin !== "recorded" ||
      // This published pair has no recorded egress region.
      phaseReportExportRow.compatibilityFingerprintMatched !== null ||
      !sha256Pattern.test(phaseReportExportRow.trackerCatalogDigest) ||
      phaseReportExportRow.trackerCatalogOrigin !== "recorded" ||
      typeof phaseReportExportRow.serviceRoleTaxonomyVersion !== "string" ||
      !sha256Pattern.test(phaseReportExportRow.serviceRoleTaxonomyDigest) ||
      phaseReportExportRow.metricContractVersion !== publishedMetricContractVersion ||
      phaseReportExportRow.metricContractDigest !== publishedMetricContractDigest ||
      !phaseReportExportRow.corpusCohortId.includes(phaseReportExportRow.trackerCatalogDigest) ||
      !phaseReportExportRow.corpusCohortId.includes(phaseReportExportRow.serviceRoleTaxonomyDigest) ||
      !phaseReportExportRow.corpusCohortId.includes(phaseReportExportRow.metricContractVersion) ||
      !phaseReportExportRow.corpusCohortId.includes(phaseReportExportRow.metricContractDigest)
    ) {
      fail("researcher JSON export flattened the committed r2 comparison or cohort identity incorrectly");
    }

    const { response: corpusCsvResponse, value: corpusCsv } = await fetchTextResource(
      `${baseUrl}/corpus.csv`,
      {},
      "researcher CSV export",
      corpusResponseMaxBytes
    );
    if (!corpusCsvResponse.ok) fail(`researcher CSV export not served (${corpusCsvResponse.status})`);
    const corpusCsvHeader = corpusCsv.split(/\r?\n/, 1)[0].split(",");
    const legacyTailIndex = corpusCsvHeader.indexOf("limited");
    const expectedAppendedTail = [
      ...corpusCsvDecisionColumns,
      ...corpusCsvProvenanceColumns,
      ...corpusCsvMetricContractColumns,
      ...corpusCsvCompletenessColumns,
      ...corpusCsvCorrectionColumns,
      ...corpusCsvDetectorRegistryColumns
    ];
    if (
      legacyTailIndex < 0 ||
      corpusCsvHeader.slice(legacyTailIndex + 1).join(",") !== expectedAppendedTail.join(",")
    ) {
      fail(
        "researcher CSV export did not append the complete decision, provenance/cohort, metric-contract, completeness, correction and detector-registry tail after the legacy contract"
      );
    }
    const corrections = JSON.parse(await readFile(path.join(outDir, "corrections.json"), "utf8"));
    const csvSummaries = correctionSummaries(corpusCsv);
    const correctedIds = new Set(corrections.entries.flatMap((event) => [...event.reportIds, ...(event.replacementReportIds ?? [])]));
    for (const id of correctedIds) {
      const row = corpus.reports.find((report) => report.id === id);
      // The directory export may retain one representative rather than every
      // archived report. Any affected representative must carry its context,
      // a privacy replacement the events inherited from its original included.
      for (const event of reportSubjectCorrectionEvents(corrections, id)) {
        if (row && (!row.correctionSummary?.includes(`${event.eventId}:`) ||
          !csvSummaries.get(id)?.includes(`${event.eventId}:`))) {
          fail(`researcher exports omitted correction context ${event.eventId} for ${id}`);
        }
      }
    }
    pass("researcher exports publish the complete appended contract and bind JSON to the published metric identity");

    if (liveScanApiBase) {
      await expectText(page.locator(".status-pill"), "Live");
      const options = page.locator(".scan-panel .options-disclosure");
      if (!(await options.evaluate((element) => element.open))) await options.locator("summary").click();
      const expectsOpenAccess = scannerFixture?.openAccess ?? openAccessScanner;
      await expectText(options.locator(".scanner-status-note"), expectsOpenAccess
        ? "Public scanner ready. No access key required."
        : "Scanner ready. Access key required.");
      if (!(await page.locator(".segmented-control button", { hasText: "GPC diff" }).isEnabled())) {
        fail("production Cloudflare scanner should enable GPC comparison");
      }
      // Shields comparison is enabled only when the scanner advertises it: the full
      // Node/Containers scanner does, the legacy Browser Run Worker does not. Track
      // the live capability instead of assuming a topology. (This branch already
      // requires the scanner's CORS to allow this origin, otherwise the browser's
      // health fetch fails and the "Live" assertion above never passes.)
      const shieldsExpected = await scannerAdvertisesShields(liveScanApiBase);
      const shieldsEnabled = await page.getByRole("button", { name: "Blocker comparison (Brave Shields)", exact: true }).isEnabled();
      if (shieldsExpected && !shieldsEnabled) {
        fail("scanner advertises shieldsComparison but the Shields button is disabled");
      }
      if (!shieldsExpected && shieldsEnabled) {
        fail("scanner does not advertise shieldsComparison but the Shields button is enabled");
      }
      const accessFields = await page.getByLabel("Scanner access key").count();
      if (accessFields !== (expectsOpenAccess ? 0 : 1)) {
        fail("scanner access key control does not match the expected access policy");
      }
      pass(expectsOpenAccess ? "static home renders open live scanner" : "static home renders gated live scanner");
    }

    if ((await page.locator(".scheduled-rescan-panel").count()) !== 0) {
      fail("retired scheduled-rescan panel still rendered on the homepage");
    }
    pass("retired scheduled-rescan panel does not render on the homepage");

    await loadStaticArchive(page);
    await expectText(page.locator(".static-gallery"), "Saved reports");
    await assertNoSeriousAxeViolations(page, "saved-report archive");
    pass("static home loads saved-report tools on demand");

    const cardCount = await page.locator(".static-report-card").count();
    if (cardCount !== Math.min(archivePageSize, manifest.reports.length)) {
      fail(`static archive rendered ${cardCount} initial report cards for ${manifest.reports.length} manifest entries`);
    }
    pass("static archive bounds its initial DOM");

    const firstReport = manifest.reports[0];
    if (typeof firstReport.headline !== "string" || !firstReport.headline) fail("manifest report lacks its canonical headline");
    await assertStaticSeoContract(manifest, firstReport, corrections, baseUrl, v3Status, publishedRows);
    pass("static canonicals, social URLs, 404 metadata, v3 manifest files, indexability, and sitemap dates satisfy the SEO contract");
    await page.getByLabel("Search reports").fill(firstReport.domain);
    const matchingDomainCount = manifest.reports.filter((report) => searchableReportText(report).includes(firstReport.domain.toLowerCase())).length;
    await expectCardCount(page, Math.min(archivePageSize, matchingDomainCount));
    pass("static archive search filters reports");

    for (const [label, field] of [["Report type", "reportType"], ["Device", "device"]]) {
      const values = new Set(manifest.reports.map(report => report[field]));
      const control = page.locator(".static-gallery-controls").getByLabel(label);
      if (values.size > 1) {
        await control.selectOption(firstReport[field]);
        const count = manifest.reports.filter(
          report => report[field] === firstReport[field] && searchableReportText(report).includes(firstReport.domain.toLowerCase())
        ).length;
        await expectCardCount(page, Math.min(archivePageSize, count));
        await control.selectOption("all");
      } else if (await control.count()) fail(`redundant archive filter ${label}`);
    }
    pass("static archive only offers filters with more than one option");

    await page.getByLabel("Search reports").fill("");
    await page.getByLabel("Sort reports").selectOption("trackers");
    const top = page.locator(".static-report-card").first();
    const highest = Math.max(...manifest.reports.map(report => report.metrics.knownTrackerRequests));
    await expectText(top.locator(".static-report-meta"), highest.toLocaleString("en-US") + " catalogued service request");
    const topSite = await top.locator("strong").innerText();
    if (!topSite || !manifest.reports.some(report => report.metrics.knownTrackerRequests === highest && report.domain === topSite)) {
      fail("archive cards should lead with the site name and show the sort count");
    }
    await page.getByLabel("Sort reports").selectOption("thirdParty");
    await expectCardCount(page, Math.min(archivePageSize, manifest.reports.length));
    while ((await page.getByRole("button", { name: /Show \d+ more reports/ }).count()) > 0) {
      await page.getByRole("button", { name: /Show \d+ more reports/ }).click();
    }
    await expectCardCount(page, manifest.reports.length);
    pass("static archive progressively reveals every manifest report");

    // A deterministic single-scan fixture (example.com) plus its later-visit
    // twin drive the single-report UI paths the committed comparison-only
    // corpus cannot. They live under scripts/, not public/reports/, so they
    // never surface in the gallery, directory, or sitemap.
    const singleReportFixture = path.join(rootDir, "scripts", "fixtures", "smoke-single-report.json");
    const rescanReportFixture = path.join(rootDir, "scripts", "fixtures", "smoke-single-report-rescan.json");

    // The same file in both slots has identical timestamps, which cannot
    // order a before/after pair: the tool must refuse with the ordering
    // error, never build a doomed comparison.
    const historyLabels = await page.locator(".static-compare-panel select").first().locator("option").allTextContents();
    if (new Set(historyLabels).size !== historyLabels.length) throw new Error("Site history choices need distinct labels.");
    const beforeInput = page.locator(".static-compare-upload input").nth(0);
    await beforeInput.setInputFiles({
      name: "v3.json", mimeType: "application/json", buffer: Buffer.from('{"schemaVersion":3}')
    });
    await expectText(page.locator('.static-compare-error[role="alert"]'), "Open this v3 report in the report viewer");
    await beforeInput.setInputFiles(singleReportFixture);
    await page.locator(".static-compare-upload input").nth(1).setInputFiles(singleReportFixture);
    await page.waitForFunction(
      (name) => {
        const labels = [...document.querySelectorAll(".compare-upload-label")].map(label => label.textContent?.trim());
        return labels[0] === "Before file · " + name && labels[1] === "After file · " + name;
      },
      path.basename(singleReportFixture)
    );
    await page.getByRole("button", { name: "Compare files" }).click();
    await expectText(page.locator('.static-compare-error[role="alert"]'), "Check that you selected two distinct visits");
    await assertNoSeriousAxeViolations(page, "saved-report comparison error");
    pass("static archive refuses an unorderable upload pair");

    await page.locator(".static-compare-upload input").nth(0).setInputFiles(rescanReportFixture);
    await page.locator(".static-compare-upload input").nth(1).setInputFiles(singleReportFixture);
    await page.waitForFunction(
      ([beforeName, afterName]) => {
        const labels = [...document.querySelectorAll(".compare-upload-label")].map((label) => label.textContent?.trim());
        return labels[0] === "Before file · " + beforeName && labels[1] === "After file · " + afterName;
      },
      [path.basename(rescanReportFixture), path.basename(singleReportFixture)]
    );
    await page.getByRole("button", { name: "Compare files" }).click();
    await page.waitForSelector(".comparison-card", { timeout: 10_000 });
    const comparisonCard = page.locator(".comparison-card");
    const comparisonLists = page.locator(".comparison-lists");
    await expectText(comparisonCard, "Temporal Comparison");
    await expectText(comparisonCard, "Cookie and storage count deltas include every observation");
    await expectText(comparisonCard, "Name-level lists show only reviewed names");
    await expectText(comparisonLists, "logged_in");
    await expectText(comparisonLists, "No visible storage-key changes to show; privacy-filtered keys are not itemized.");
    const cookieDelta = page.locator(".delta-tile").filter({ has: page.getByText("Cookies", { exact: true }) });
    await expectText(cookieDelta, "+2");
    await expectText(cookieDelta, "Before: 3 · After: 5");
    const cookieVoice = await cookieDelta.ariaSnapshot();
    if (!cookieVoice.includes("After minus Before") || !cookieVoice.includes("+2")) {
      fail("the signed cookie change lost its direction or value in the accessibility tree");
    }
    const storageDelta = page.locator(".delta-tile", { hasText: "Storage keys" });
    await expectText(storageDelta, "+1");
    await expectText(storageDelta, "Before: 3 · After: 4");
    if ((await comparisonCard.innerHTML()).includes("[redacted")) {
      fail("comparison card exposes a privacy marker as an exact name");
    }
    await assertNoSeriousAxeViolations(page, "rendered temporal comparison");
    pass("static archive compares uploaded reports");

    await page.goto(`${baseUrl}/`, { waitUntil: "networkidle" });
    await loadStaticArchive(page);
    await page.locator(".static-report-card").first().click();
    // .report-identity, not .report-header: the permalink's own header used to
    // restate the site, URL and run facts that the evidence explorer's header
    // also carries, so opening the explorer swapped one copy for another. It
    // renders once now, in both states.
    await page.waitForSelector(".report-identity", { timeout: 10_000 });
    await expectText(page.locator(".report-identity"), "https://");
    if ((await page.locator(".scan-workbench").count()) !== 0) fail("saved report permalink must not put the scanner before evidence");
    // The <h1> is the SITE. The headline is the lead finding and leads the
    // banner below; making it the heading too printed the same sentence three
    // times on one page. Both must still be in the pre-hydration document.
    await expectText(page.locator("h1"), firstReport.domain);
    await expectText(page.locator(".headline-title"), firstReport.headline);
    await assertPrimaryLandmarks(page, "saved report permalink");
    await assertNoSeriousAxeViolations(page, "compact saved report permalink");

    // A new published visit can change the lead action without changing the
    // report or requested address preserved by the historical profile.
    const profileKey = staticProfileKey(firstReport.domain);
    if (!profileKey) fail(`cannot derive a canonical site profile from ${firstReport.domain}`);
    const profileReport = publishedRows.find((row) => staticProfileKey(row.canonicalDomain) === profileKey);
    const newerLink = page.getByRole("link", { name: /^View the newer report for this site from / });
    if (profileReport && Date.parse(profileReport.scannedAt) > Date.parse(firstReport.scannedAt) &&
        !reportCorrectionSuppressesIndexing(corrections, firstReport.id)) {
      if (await newerLink.getAttribute("href") !== publishedHref(profileReport)) {
        fail("archived permalink links to the wrong newer report");
      }
      await assertPublishedSummary(page, profileReport);
    } else if (await newerLink.count()) {
      fail("archived permalink advertises a newer report without eligible evidence");
    }

    const reportHtmlPath = path.join(outDir, "reports", firstReport.id, "index.html");
    const reportHtml = await readFile(reportHtmlPath, "utf8");
    if (!reportHtml.includes("report-page-shell") || !reportHtml.includes(firstReport.headline)) {
      fail("saved report evidence is absent from the generated initial HTML");
    }
    if (reportHtml.includes("scan-workbench")) fail("generated report HTML contains the scanner workbench");
    // Pages has no printable/API routes. A declared container renderer must
    // supply all three controls; undeclared deployments must supply none.
    const documentLinks = page.locator(".evidence-receipt").getByRole("link", {
      name: /^(Printable version|Download PDF \+ evidence|Open PDF)/
    });
    const hasDocumentRenderer = process.env.NEXT_PUBLIC_SITE_BEHAVIOR_LAB_PDF_EXPORT_ENABLED === "1" && liveScanApiBase !== "";
    if (await documentLinks.count() !== (hasDocumentRenderer ? 3 : 0)) {
      fail("saved report document controls do not match the declared renderer capability");
    }
    for (const link of await documentLinks.all()) {
      const href = await link.getAttribute("href");
      const target = new URL(href, baseUrl);
      if (!href.startsWith("https://") || target.origin !== new URL(liveScanApiBase).origin) {
        fail("saved report document link does not point to the configured HTTPS renderer");
      }
      if ((await link.textContent()).startsWith("Printable version")) {
        if (target.pathname !== `/reports/${firstReport.id}/print/`) fail("printable link names the wrong report");
      } else {
        if (target.pathname !== `/api/reports/${firstReport.id}/pdf` ||
            !sha256Pattern.test(target.searchParams.get("sha256") ?? "") ||
            !sha256Pattern.test(target.searchParams.get("correctionsSha256") ?? "")) {
          fail("PDF control is not bound to this report's source and correction context");
        }
        const bundle = (await link.textContent()).startsWith("Download PDF + evidence");
        if (bundle !== (target.searchParams.get("download") === "bundle")) fail("document control requests the wrong format");
      }
    }
    for (const match of reportHtml.matchAll(/href="([^"]*\/print\/?)"/g)) {
      if (!hasDocumentRenderer || new URL(match[1], baseUrl).origin !== new URL(liveScanApiBase).origin) {
        fail("generated report HTML links a printable route outside its configured renderer");
      }
    }
    if (reportHtml.includes('"evidence":{"requests"')) fail("generated report HTML inlines raw request evidence");
    await assertStaticRouteBudgets(reportHtmlPath, {
      label: "saved report",
      maxHtmlBytes: maxReportHtmlBytes,
      maxInitialJsGzipBytes
    });
    const noScriptContext = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 1440, height: 1000 } });
    const noScriptPage = await noScriptContext.newPage();
    await noScriptPage.goto(`${baseUrl}/reports/${firstReport.id}/`, { waitUntil: "domcontentloaded" });
    await expectText(noScriptPage.locator(".report-identity"), "https://");
    await expectText(noScriptPage.locator("h1"), firstReport.domain);
    await expectText(noScriptPage.locator(".headline-title"), firstReport.headline);
    await expectText(noScriptPage.locator(".findings-board"), "What this visit means");
    if (await noScriptPage.locator(".findings-board .finding-card").count() === 0) {
      fail("saved report findings are absent without JavaScript");
    }
    // What was checked and what the visit could not see are on the page
    // before any script runs (lib/report-visit-summary.ts), directly after
    // the bottom line: the verdict keeps its place, and the lists come before
    // every card that counts or ranks.
    const visitSummary = noScriptPage.locator(".findings-board .report-visit-summary");
    await expectText(visitSummary, "What was checked");
    await expectText(visitSummary, "could not see");
    const longName = manifest.reports.find(report =>
      report.domain.length >= 19 && report.domain.length <= 20 && report.metrics.thirdPartyRequests > 0
    );
    if (!longName) fail("archive lacks a long site name with recorded third-party requests");
    await noScriptPage.goto(`${baseUrl}/reports/${longName.id}/`, { waitUntil: "load" });
    await assertReportGeometry(noScriptPage, "desktop report");
    // The banner keeps its first-screen position: on a phone, taking the
    // lists out of the page does not move it, and they start right after the
    // bottom-line card.
    const phoneContext = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 375, height: 812 } });
    const phonePage = await phoneContext.newPage();
    await phonePage.goto(`${baseUrl}/reports/${firstReport.id}/`, { waitUntil: "domcontentloaded" });
    const placement = await phonePage.evaluate(() => {
      const banner = document.querySelector(".headline-banner");
      const lists = document.querySelector(".report-visit-summary");
      const bottomLine = document.querySelector("#finding-bottom-line");
      if (!banner || !lists || !bottomLine) return null;
      const bannerTop = banner.getBoundingClientRect().top;
      const follows = lists.previousElementSibling === bottomLine;
      const gap = lists.getBoundingClientRect().top - bottomLine.getBoundingClientRect().bottom;
      lists.remove();
      return { bannerTop, bannerTopWithoutLists: banner.getBoundingClientRect().top, follows, gap };
    });
    await phonePage.goto(`${baseUrl}/reports/${longName.id}/`, { waitUntil: "load" });
    await assertReportGeometry(phonePage, "phone report");
    pass("request marks and visit limitations are visible and the site name fits on desktop and phone");
    await phoneContext.close();
    if (!placement) fail("the first report renders no banner, bottom line or visit summary to place");
    if (placement.bannerTop !== placement.bannerTopWithoutLists) {
      fail(`the visit summary moves the banner on a 375x812 phone (${Math.round(placement.bannerTopWithoutLists)} to ${Math.round(placement.bannerTop)}px)`);
    }
    if (!placement.follows || placement.gap < 0 || placement.gap > 24) {
      fail(`the visit summary does not start directly after the bottom line on a phone (${Math.round(placement.gap)}px after it)`);
    }
    // Every exported report, in source order: the identity header holds no
    // lists; then the banner, the bottom-line card, the lists, and every other
    // card. A withheld report's board has no bottom line and takes them after
    // its cards. Every check the lists link lands on exactly one card.
    let summaryLinks = 0;
    for (const report of manifest.reports) {
      const reportPage = await readFile(path.join(outDir, "reports", report.id, "index.html"), "utf8");
      const listsAt = reportPage.indexOf('<div class="report-visit-summary">');
      if (listsAt < 0) fail(`report ${report.id} renders no visit summary`);
      if (reportPage.indexOf('<div class="report-visit-summary">', listsAt + 1) >= 0) fail(`report ${report.id} renders the visit summary twice`);
      const headerAt = reportPage.indexOf('<header class="report-identity">');
      const bannerAt = reportPage.indexOf("headline-banner tone-");
      if (headerAt < 0 || bannerAt < 0) fail(`report ${report.id} renders no identity header or banner`);
      if (!(reportPage.indexOf("</header>", headerAt) < bannerAt && bannerAt < listsAt)) {
        fail(`report ${report.id} states its visit summary before its banner`);
      }
      const cards = [...reportPage.matchAll(/<article class="finding-card /g)].map((match) => match.index);
      const bottomLineAt = reportPage.indexOf('id="finding-bottom-line"');
      if (bottomLineAt >= 0) {
        const bottomLineEnd = reportPage.indexOf("</article>", bottomLineAt) + "</article>".length;
        if (reportPage.slice(bottomLineEnd, listsAt).replace(/<!--[\s\S]*?-->/g, "").trim() !== "") {
          fail(`report ${report.id} does not state its visit summary directly after the bottom line`);
        }
      } else if (cards.some((at) => at > listsAt)) {
        fail(`report ${report.id} has no bottom line but states its visit summary before a card`);
      }
      const nextCard = cards.find((at) => at > listsAt);
      const lists = reportPage.slice(listsAt, nextCard ?? reportPage.indexOf("</section>", listsAt));
      for (const [, target] of lists.matchAll(/href="#(finding-[a-z0-9-]+)"/g)) {
        summaryLinks += 1;
        if (reportPage.split(`id="${target}"`).length !== 2) fail(`report ${report.id} links #${target}, which is not exactly one card`);
      }
    }
    pass(`report permalinks state what was checked directly after the bottom line without JavaScript, and the banner keeps its place; ${summaryLinks} incomplete-check links land on their cards`);
    const lookCloserViews = await assertLookCloserMarkup(manifest);
    pass(`findings cards offer at most one Look closer view each, none on the bottom line, each landing: ${
      [...lookCloserViews].map(([variant, count]) => `${variant} ${count}`).join(", ")
    }`);
    // Every bottom-line title names its own level, and every banner keeps
    // the headline's own tone, the one the report index carries.
    const titleNamesLevel = {
      loud: (title) => title === "Bottom line: this visit has review-worthy signals",
      warn: (title) => title === "Bottom line: this visit has signals worth checking",
      info: (title) => !/review-worthy|few review signals/.test(title),
      quiet: (title) => !/review-worthy|worth checking/.test(title),
      ok: (title) => !/review-worthy|worth checking/.test(title)
    };
    let titledPages = 0;
    for (const report of manifest.reports) {
      const reportPage = await readFile(path.join(outDir, "reports", report.id, "index.html"), "utf8");
      const banner = reportPage.match(/headline-banner tone-([a-z]+)/)?.[1];
      if (!banner || banner !== report.tone) fail(`report ${report.id} renders a ${banner} banner where its index entry carries ${report.tone}`);
      const bottomLine = reportPage.match(/<article class="finding-card tile-([a-z]+)" id="finding-bottom-line">[\s\S]*?<h3>([^<]*)<\/h3>/);
      // A withheld report's board is one correction card with no bottom line.
      if (!bottomLine) continue;
      titledPages += 1;
      if (!titleNamesLevel[bottomLine[1]]?.(bottomLine[2])) fail(`report ${report.id} titles a ${bottomLine[1]} bottom line "${bottomLine[2]}"`);
    }
    pass(`${manifest.reports.length} report banners keep their index tone, and ${titledPages} bottom-line titles name their own level`);

    const phaseReportHtmlPath = path.join(outDir, "reports", phaseReport.id, "index.html");
    const phaseReportHtml = await readFile(phaseReportHtmlPath, "utf8");
    if (phaseReportHtml.includes("visit-phase-evidence")) fail("generated r2 report HTML eagerly inlines raw phase evidence");
    await noScriptPage.goto(`${baseUrl}/reports/${phaseReport.id}/`, { waitUntil: "domcontentloaded" });
    await expectText(noScriptPage.locator(".headline-banner"), "Observed in");
    await expectText(noScriptPage.getByRole("link", { name: "Open report JSON" }), "Open report JSON");
    pass("static report permalink ships a compact summary and direct download without JavaScript");

    // A comparison permalink says which visit ran first, or that the order was
    // not recorded, before any script runs. An r2 intervention records its
    // order. A comparison captured before order randomization recorded none,
    // so its line says so and links the methodology section that says why.
    const phaseVisitOrder = await compactVisitOrderLine(noScriptPage, "r2 comparison permalink");
    if (!phaseVisitOrder.startsWith("Ran first: ")) {
      fail(`r2 comparison permalink does not state its recorded visit order: ${JSON.stringify(phaseVisitOrder)}`);
    }
    await noScriptPage.goto(`${baseUrl}/reports/${unorderedComparison.id}/`, { waitUntil: "domcontentloaded" });
    const unorderedVisitOrder = await compactVisitOrderLine(noScriptPage, "pre-randomization comparison permalink");
    if (!/order not recorded \(see Methodology\)$/i.test(unorderedVisitOrder)) {
      fail(`pre-randomization comparison permalink does not say its visit order was not recorded: ${JSON.stringify(unorderedVisitOrder)}`);
    }
    const methodologyLink = new URL(
      await noScriptPage.locator(".report-page-summary .headline-visit-order a").getAttribute("href"),
      `${baseUrl}/`
    );
    if (`${methodologyLink.origin}${methodologyLink.pathname}` !== `${baseUrl}/methodology/` || methodologyLink.hash !== "#comparisons") {
      fail(`visit-order line links ${methodologyLink.href}, not the methodology page's comparison section`);
    }
    if (!(await readFile(path.join(outDir, "methodology", "index.html"), "utf8")).includes('id="comparisons"')) {
      fail("the methodology page has no comparisons section for the visit-order line to link");
    }
    await noScriptContext.close();
    pass("comparison permalinks state which visit ran first, or that the order was not recorded, without JavaScript");

    await page.goto(`${baseUrl}/reports/${phaseReport.id}/`, { waitUntil: "networkidle" });
    const summaryFindings = await readFindingCards(page, { withoutSiteHistory: true });
    const summaryVisitSummary = await page.locator(".findings-board .report-visit-summary").textContent();
    const summaryBanner = await page.locator(".headline-banner").getAttribute("class");
    const summaryVisitOrder = await compactVisitOrderLine(page, "hydrated r2 comparison permalink");
    // A finding's evidence link whose target is the request log opens that
    // finding's first matching rows under its claim. The report stays: the
    // explorer opens under the findings and renders no second board.
    const findingLink = page.locator('.findings-board .finding-meta > a[href^="#evidence=requests"]').first();
    const findingHash = await findingLink.getAttribute("href");
    if (!findingHash) fail("saved report findings expose no evidence navigation");
    if ((await page.locator(".report-focus-target").count()) !== 0) fail("the explorer was loaded before any press");
    // A failed evidence request must leave the existing report and its
    // original link available. The same link retries without a page reload.
    await page.route(`**/reports/${phaseReport.id}.json`, route => route.abort(), { times: 1 });
    await findingLink.click();
    await page.locator(".report-evidence-load-error").waitFor();
    if (!(await findingLink.isVisible()) || await findingLink.getAttribute("aria-busy") === "true") {
      fail("the finding did not recover after an interrupted report download");
    }
    await page.waitForFunction(() => document.activeElement?.classList.contains("report-evidence-loader"));
    if (await page.locator(".findings-board .report-visit-summary").textContent() !== summaryVisitSummary) {
      fail("a failed evidence load replaced the report summary");
    }
    await findingLink.click();
    await page.locator(".report-focus-target .report-header").waitFor();
    await page.locator(".claim-rows [data-request-row]").first().waitFor();
    const claim = await page.evaluate(() => {
      const rows = document.querySelector(".claim-rows");
      const link = document.querySelector('.finding-meta > a[aria-expanded="true"]');
      return {
        rows: rows.querySelectorAll("[data-request-row]").length,
        count: rows.querySelector(".claim-rows-count")?.textContent?.trim() ?? "",
        caption: rows.querySelector("caption")?.textContent?.trim() ?? "",
        showing: rows.querySelector(".row-more")?.firstChild?.nodeType === Node.TEXT_NODE ? rows.querySelector(".row-more").firstChild.textContent : "",
        fullLog: rows.querySelector(".row-more a")?.getAttribute("href") ?? null,
        afterItsCard: rows.parentElement.previousElementSibling === link?.closest(".finding-card"),
        focusOnLink: document.activeElement === link,
        hash: window.location.hash,
        summaries: document.querySelectorAll(".report-page-summary").length,
        boards: document.querySelectorAll(".findings-board").length
      };
    });
    if (claim.rows < 1 || claim.rows > 8) fail(`a finding's evidence link opened ${claim.rows} rows under its claim, not one to eight`);
    if (!/^\d[\d,]* (?:of \d[\d,]* recorded|recorded requests?)$/.test(claim.count)) fail(`a claim's rows carry no count line: ${JSON.stringify(claim.count)}`);
    // The table's hidden caption states the visible numbers: the first rows
    // that match the finding and the count line, never "every row retained".
    if (!claim.caption.startsWith(`Showing first ${claim.rows} of `) || !claim.caption.includes(`(${claim.count}),`)) {
      fail(`a claim's table caption does not state its shown rows and count line: ${JSON.stringify(claim.caption)}`);
    }
    if (claim.showing && !claim.caption.startsWith(claim.showing.replace(/\.\s*$/, ""))) {
      fail(`a claim's table caption and its "Showing first" line disagree: ${JSON.stringify(claim.caption)} against ${JSON.stringify(claim.showing)}`);
    }
    if (claim.fullLog !== findingHash) fail("a claim's rows do not link the request log under the finding's own filter");
    if (!claim.afterItsCard) fail("a claim's rows did not open directly under their finding");
    if (!claim.focusOnLink) fail("pressing a finding's evidence link moved focus off the link");
    if (claim.hash !== "") fail("pressing a finding's evidence link navigated to the request log");
    if (claim.summaries !== 1 || claim.boards !== 1) fail(`opening the explorer left ${claim.summaries} summaries and ${claim.boards} findings boards`);
    // The permalink's board is built on the server from the committed corpus
    // statistics; the homepage's result for the same report file builds its
    // board in the browser from the statistics it fetches. Two builders and
    // two sources of statistics, so the boards can disagree, and must not.
    // (With one board on the permalink, comparing it before and after the
    // explorer opened read the same nodes twice.)
    await assertHomeBoardAgrees(context, baseUrl, phaseReport.id, summaryFindings);
    // This report's bottom line uses fixed thresholds, so it reads no
    // statistics; a second report's bottom line does, on both builders.
    await assertHomeBoardAgrees(context, baseUrl, await findStatisticsDependentReport(context, baseUrl, manifest), null);
    pass("a permalink's board and the homepage's board for the same report file agree card for card, on a fixed-threshold and a statistics-dependent bottom line");
    const boardVisitSummary = await page.evaluate(() => {
      const lists = document.querySelectorAll(".findings-board .report-visit-summary");
      return lists.length === 1 && lists[0].previousElementSibling?.id === "finding-bottom-line" ? lists[0].textContent : null;
    });
    if (!summaryVisitSummary || boardVisitSummary !== summaryVisitSummary) {
      fail("the board no longer states the visit summary directly after its bottom line once the explorer is open");
    }
    if ((await page.locator(".headline-banner").count()) !== 1 || (await page.locator(".headline-banner").getAttribute("class")) !== summaryBanner) {
      fail("opening the explorer changed the page's headline banner");
    }
    await assertVisitOrderMovedToPanel(page, summaryVisitOrder, "r2 comparison permalink");
    // The rows' link opens the whole log under the same filter.
    await page.locator(".claim-rows .row-more a").click();
    if (new URL(page.url()).hash !== findingHash) fail("a claim's link to the request log lost its evidence destination");
    await waitForEvidenceState(page, { open: true }, "a claim's link to the request log did not open the log");
    // Pressing the finding's link again closes its rows and leaves focus on it.
    await findingLink.click();
    await page.locator(".claim-rows").waitFor({ state: "detached" });
    if (!(await findingLink.evaluate((link) => link === document.activeElement))) fail("closing a claim's rows did not leave focus on the pressed link");
    pass("a finding's evidence link opens its rows under its claim, the report stays with one board, and the rows link the request log");
    await assertLookCloserViewsLand(context, baseUrl, manifest);
    pass("a consent-banner view opens the request log at its catalog matches, and a cookie card's history view, the same in the explorer, lands on the site's report table");
    await assertSectionLinksLand(context, baseUrl, manifest);
    pass("a copied section link to the request log, cookies or conditions opens the explorer and lands on its section, cold, on reload and on back");
    await assertHostLinkOpensCountedRows(context, baseUrl, manifest);
    pass("a comparison's host link opens exactly the rows its count counts, and names the host in view on a phone");

    await page.goto(`${baseUrl}/reports/${phaseReport.id}/`, { waitUntil: "networkidle" });
    const exploreEvidence = page.getByRole("button", { name: "Explore full evidence" });
    await exploreEvidence.focus();
    await page.keyboard.press("Enter");
    const phaseEvidence = page.locator(".visit-phase-evidence");
    await expectText(phaseEvidence, "Visit phases & state changes");
    const explorerHasFocus = await page.locator(".report-focus-target").evaluate(
      (region) => region === document.activeElement
    );
    if (!explorerHasFocus) fail("saved report explorer did not receive focus after its trigger disappeared");
    pass("saved report explorer preserves keyboard focus across lazy loading");
    // The explorer header offers the receipt's package a second time on the
    // same page, so it must follow the same declared capability and carry the
    // same source and correction binding, not an unbound export.
    const headerPdfLinks = page.locator(".report-header").getByRole("link", { name: /^PDF \+ evidence/ });
    if (await headerPdfLinks.count() !== (hasDocumentRenderer ? 1 : 0)) {
      fail("evidence explorer PDF control does not match the declared renderer capability");
    }
    if (hasDocumentRenderer) {
      const receiptPackageHref = await page.locator(".evidence-receipt")
        .getByRole("link", { name: /^Download PDF \+ evidence/ }).getAttribute("href");
      if (await headerPdfLinks.getAttribute("href") !== receiptPackageHref) {
        fail("evidence explorer PDF control is not bound to this report's source and correction context");
      }
    }
    pass("evidence explorer PDF control agrees with the evidence receipt");
    await assertNoSeriousAxeViolations(page, "interactive r2 evidence explorer");
    await expectText(phaseEvidence, "P0 · passive-load");
    await expectText(phaseEvidence, "No retained rows");
    const stateChangeDisclosure = phaseEvidence.locator("details.state-change-disclosure");
    await stateChangeDisclosure.locator("summary").click();
    await stateChangeDisclosure.locator(".state-change-row").first().waitFor({ state: "visible" });
    await expectText(stateChangeDisclosure, "P0 · Initial page load");

    const r2RequestLog = page.locator("details.data-section", { hasText: "Request log" });
    await r2RequestLog.locator("summary").click();
    await r2RequestLog.locator('td[data-label="Phase"]').first().waitFor({ state: "visible" });
    await expectText(r2RequestLog, "P0 · Initial page load");
    pass("committed r2 report renders phase spans, snapshot changes, and request phase labels");

    await page.goto(`${baseUrl}/reports/${unorderedComparison.id}/`, { waitUntil: "networkidle" });
    await assertNoSeriousAxeViolations(page, "compact comparison permalink with an unrecorded visit order");
    await page.getByRole("button", { name: "Explore full evidence" }).click();
    await page.locator(".comparison-runs").waitFor();
    await assertVisitOrderMovedToPanel(page, unorderedVisitOrder, "pre-randomization comparison permalink");
    pass("the explorer's comparison panel states the compact permalink's visit-order line once, in the same words");

    const archivedBySite = new Map();
    for (const report of manifest.reports) {
      const key = staticProfileKey(report.domain);
      const previous = archivedBySite.get(key);
      if (key && (!previous || Date.parse(report.scannedAt) > Date.parse(previous.scannedAt))) {
        archivedBySite.set(key, report);
      }
    }
    const archivedReport = archivedBySite.get(profileKey);
    const archivedHref = `${basePath}/reports/${archivedReport.id}/`;
    const newer = profileReport && Date.parse(profileReport.scannedAt) > Date.parse(archivedReport.scannedAt);
    await assertReadingDoesNotPrefetch(page, `${baseUrl}/about/`, "about");
    await assertReadingDoesNotPrefetch(page, `${baseUrl}/sites/${encodeURIComponent(profileKey)}/`, "site history");
    pass("reading About and scrolling site history leaves linked pages unloaded");
    await expectText(page.locator("h1"), profileKey);
    await expectText(page.locator(".site-profile-page .page-meta"), "contains reviewed reports published into the curated public corpus");
    await expectText(page.locator(".site-profile-page .page-meta"), "A live rescan creates a temporary, unlisted report");
    const latestEvidenceHref = await page.getByRole("link", {
      name: newer && !liveScanApiBase ? "Open latest evidence (JSON)" : "Open latest evidence", exact: true
    }).getAttribute("href");
    if (latestEvidenceHref !== (newer ? publishedHref(profileReport) : archivedHref)) {
      fail("site profile latest-evidence link is stale");
    }
    if (profileReport) await assertPublishedSummary(page, profileReport);
    const archiveLink = page.locator(".site-profile-current").getByRole("link", { name: /^Open archived report/ });
    if (await archiveLink.getAttribute("href") !== archivedHref) fail("site profile lost its exact archived report");
    const rescanHref = await page.getByRole("link", {
      name: newer ? "Scan the archived address again" : "Scan this exact route again", exact: true
    }).getAttribute("href");
    const archivedAddress = new URL(archivedReport.requestedUrl);
    archivedAddress.search = "";
    archivedAddress.hash = "";
    if (rescanHref !== `${basePath}/#scan?url=${encodeURIComponent(archivedAddress.href)}`) {
      fail("site profile rescan link does not preserve the archived route");
    }
    pass("site profile separates the latest evidence from the archived report and its rescan address");

    // Render the single-scan fixture through the "Open report file" upload path and
    // exercise the request-log filters: the fixture has 2 third-party requests, one a
    // known service (an xhr, not a script), so third-party=2, known-service=1, and
    // known-service+script=0.
    await openFileToolsBeforeScripts(page, baseUrl);
    const reportUploadLabel = page.locator("label.file-button", { hasText: "Open report file" }).first();
    const reportUploadInput = reportUploadLabel.locator('input[type="file"]');
    async function importFreshReport(file) {
      // In the production UI, the empty-state picker unmounts when a report
      // opens. Start each independent import case from its real entry point;
      // this also prevents request filters leaking between fixture cases.
      await page.goto(`${baseUrl}/`, { waitUntil: "networkidle" });
      await openHomepageTools(page);
      await reportUploadInput.setInputFiles(file);
      await page.locator(".report-header").waitFor({ state: "visible" });
    }
    await reportUploadInput.evaluate((input) => input.focus());
    const uploadFocusShadow = await reportUploadLabel.evaluate((label) => getComputedStyle(label).boxShadow);
    if (uploadFocusShadow === "none") fail("file upload button has no visible keyboard focus treatment");
    pass("file upload button exposes visible keyboard focus");
    await reportUploadInput.setInputFiles(singleReportFixture);
    await page.waitForSelector(".report-header", { timeout: 10_000 });
    // Focus goes to the result's first heading, its site, a frame after the
    // results region takes it while the result loads.
    try {
      await page.waitForFunction(() => document.activeElement?.matches("#report .result-page > .report-identity h2") === true, null, { timeout: 5_000 });
    } catch {
      fail("uploaded report did not move focus to the result's site heading");
    }
    await expectText(page.locator(".party-legend"), "Other third-party");
    const domainTableRegion = page.getByRole("region", { name: "Domain evidence table" });
    if ((await domainTableRegion.getAttribute("tabindex")) !== "0") {
      fail("domain evidence horizontal scroller is not keyboard-focusable");
    }
    let tableHasKeyboardFocus = false;
    for (let step = 0; step < 60; step += 1) {
      await page.keyboard.press("Tab");
      tableHasKeyboardFocus = await domainTableRegion.evaluate(
        (region) => region === document.activeElement && region.matches(":focus-visible")
      );
      if (tableHasKeyboardFocus) break;
    }
    if (!tableHasKeyboardFocus) fail("evidence table scroller is not reachable with keyboard navigation");
    const tableFocusShadow = await domainTableRegion.evaluate((region) => getComputedStyle(region).boxShadow);
    if (tableFocusShadow === "none") fail("evidence table scroller has no visible keyboard focus treatment");
    pass("report labels traffic remainder accurately and exposes a focusable evidence scroller");
    if ((await page.locator(".visit-phase-evidence").count()) !== 0) {
      fail("legacy v1 upload rendered v2-only phase evidence");
    }
    if (
      (await page.getByRole("link", { name: "Share", exact: true }).count()) !== 0 ||
      // Loose on purpose. This asserts an ABSENCE, so an exact name that drifts
      // would start passing vacuously instead of catching a retained capability.
      (await page.getByRole("button", { name: /share link|unlisted link/i }).count()) !== 0
    ) {
      fail("locally opened report retained an imported share capability");
    }
    pass("legacy v1 upload stays phase-absent and drops imported share controls");
    const cookieCard = page.locator(".report-sidebar .side-card", {
      has: page.getByRole("heading", { name: "Cookies", exact: true })
    });
    const storageCard = page.locator(".report-sidebar .side-card", {
      has: page.getByRole("heading", { name: "Storage", exact: true })
    });
    // Both lists group by the field redaction LEAVES INTACT -- the setting
    // domain, the storage area -- because the field they used to lead with is
    // the one it blanks. A real report spent the whole rail on twelve rows of
    // "Cookie N · name hidden for privacy" and then disclosed underneath that
    // hundreds more records were not shown at all.
    //
    // What must not change is the redaction boundary, so that is what is
    // asserted: reviewed names still published, withheld ones still counted and
    // never invented, and the grouped facts a reader can act on.
    await expectText(cookieCard, "_octo");
    await expectText(cookieCard, ".analytics.brave.test");
    await expectText(cookieCard, "third-party · 1 persistent");
    await expectText(cookieCard, "third-party · 1 session");
    await expectText(cookieCard, "2 cookie names hidden");
    if ((await cookieCard.innerText()).includes("name hidden for privacy")) {
      fail("the cookie rail still leads rows with the one field redaction blanks");
    }
    await expectText(storageCard, "soft-nav:marker");
    await expectText(storageCard, "localStorage");
    await expectText(storageCard, "2 storage keys hidden");
    if ((await storageCard.innerText()).includes("name hidden for privacy")) {
      fail("the storage rail still leads rows with the one field redaction blanks");
    }
    const privacyCardsHtml = `${await cookieCard.innerHTML()}${await storageCard.innerHTML()}`;
    if (privacyCardsHtml.includes("[redacted")) fail("report cards expose raw redaction markers");
    pass("static report explains privacy-filtered cookie and storage names without changing reviewed names");
    await page.locator("details.data-section", { hasText: "Request log" }).locator("summary").click();
    const requestTableRegion = page.getByRole("region", { name: "Request log table" });
    if ((await requestTableRegion.getAttribute("tabindex")) !== "0") {
      fail("request log horizontal scroller is not keyboard-focusable");
    }
    await page.getByRole("button", { name: "Third-party", exact: true }).click();
    await expectRequestRowCount(page, 2);
    await page.getByRole("button", { name: "Catalog matches", exact: true }).click();
    await expectRequestRowCount(page, 1);
    await page.getByLabel("Resource type").selectOption("script");
    await expectRequestRowCount(page, 0);
    pass("static report request filters narrow rows");

    const legacyOmitted = JSON.parse(await readFile(singleReportFixture, "utf8"));
    for (const key of ["fingerprintDetections", "pixelEvents", "cnameCloaks", "privacyPolicy"]) delete legacyOmitted[key];
    await importFreshReport({ name: "legacy-omitted.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(legacyOmitted)) });
    await expectText(page.locator("#pixels"), "did not record pixel evidence");
    await expectText(page.locator("#signals"), "Heuristic and listener evidence is unavailable or incomplete; only retained observations are shown.");
    pass("legacy omitted detector evidence remains visibly unavailable after browser import");

    legacyOmitted.pixelEvents = [{ platform: "Meta", product: "Meta Pixel", requests: 1, events: [], advancedMatching: [] }];
    await importFreshReport({ name: "endpoint-only.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(legacyOmitted)) });
    await page.getByRole("heading", { name: "Advertising pixel endpoints were observed", exact: true }).waitFor();
    await expectText(page.locator("#pixels"), "no named event retained");
    if (await page.getByText(/reported specific named events/).count()) fail("endpoint-only evidence became a named-event claim");
    pass("pixel endpoint-only evidence stays distinct from event labels in findings and tables");

    const failedVisit = JSON.parse(await readFile(singleReportFixture, "utf8"));
    failedVisit.summary.status = 403;
    await importFreshReport({ name: "failed-visit.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(failedVisit)) });
    await expectText(page.locator(".report-header .capped-chip"), "visit failed");
    await expectText(page.locator("#request-evidence-explanation"), "cannot establish absence");
    const csvDownloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: "CSV + context", exact: true }).click();
    const csvDownload = await csvDownloadPromise;
    const csvArchive = await csvDownload.path();
    if (!csvArchive || !csvDownload.suggestedFilename().endsWith("-requests.zip")) fail("request download omitted its context bundle");
    const requestCsv = execFileSync("unzip", ["-p", csvArchive, "requests.csv"], { encoding: "utf8" });
    const failedRows = requestCsv.trimEnd().split("\r\n").slice(1);
    if (failedRows.length !== failedVisit.requests.length || !failedRows.every(row => row.endsWith(",failed"))) fail("failed visit CSV lost its recording state or observations");
    const csvSource = JSON.parse(execFileSync("unzip", ["-p", csvArchive, "report.json"], { encoding: "utf8" }));
    if (csvSource.summary.status !== 403) fail("request bundle lost the failed source visit");
    execFileSync("unzip", ["-t", csvArchive]);
    pass("failed visit header and downloaded request bundle retain the same outcome");

    const correctedId = corrections.entries.find(event => event.state === "corrected")?.reportIds[0];
    if (!correctedId) fail("correction roundtrip smoke needs a published corrected report");
    await importFreshReport(path.join(rootDir, "public", "reports", `${correctedId}.json`));
    await page.getByText("Public evidence correction", { exact: true }).waitFor();
    const reportDownloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: "JSON + corrections (ZIP)", exact: true }).click();
    const reportDownload = await reportDownloadPromise;
    const reportArchive = await reportDownload.path();
    if (!reportArchive) fail("corrected report did not download");
    const retainedJson = execFileSync("unzip", ["-p", reportArchive, "report.json"], { maxBuffer: 16 * 1024 * 1024 });
    if (JSON.parse(retainedJson).share?.id !== correctedId) fail("local re-export erased the correction identity");
    const retainedNotices = JSON.parse(execFileSync("unzip", ["-p", reportArchive, "corrections.json"], { encoding: "utf8" }));
    if (!retainedNotices.subjectEvents.some(event => event.state === "corrected")) fail("export lost the correction notice");
    await importFreshReport({ name: "reopened-report.json", mimeType: "application/json", buffer: retainedJson });
    await page.getByText("Public evidence correction", { exact: true }).waitFor();
    if (await page.getByRole("link", { name: "Share", exact: true }).count()) fail("local re-export enabled an unverified share link");
    pass("corrected report retains its identity and notices across browser import, export and reopen");

    await page.setViewportSize({ width: 390, height: 900 });
    await page.goto(`${baseUrl}/`, { waitUntil: "networkidle" });
    await loadStaticArchive(page);
    await assertNoHorizontalOverflow(page, "static mobile archive");
    pass("static mobile archive fits viewport");
    await page.goto(`${baseUrl}/sites/${encodeURIComponent(profileKey)}/`, { waitUntil: "networkidle" });
    await assertNoHorizontalOverflow(page, "static mobile site profile");
    pass("static mobile site profile fits viewport");
    await page.goto(`${baseUrl}/reports/${phaseReport.id}/`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Explore full evidence" }).click();
    await page.waitForSelector(".visit-phase-evidence", { timeout: 10_000 });
    await assertNoHorizontalOverflow(page, "static mobile r2 report");
    await assertMinimumTargetSize(page.locator(".arm-option"), 44, "static mobile evidence switcher");
    await assertPrintedComparisonVisit(page);
    await assertMinimumTargetSize(
      page.locator(".report-actions .secondary-button"),
      44,
      "static mobile report actions"
    );
    pass("static mobile r2 phase report fits viewport");
    pass("static mobile evidence switcher exposes 44px targets");
    pass("static mobile report actions expose 44px targets");

    // Model a wide hybrid laptop explicitly: the primary pointer is fine, but
    // the available-pointer bitmask also contains a coarse touchscreen. A
    // `(pointer: coarse)` rule cannot see this state; `(any-pointer: coarse)`
    // can. These are Blink's own pointer bit values (fine 4, coarse 2).
    const hybridPointerBrowser = await chromium.launch({
      headless: true,
      args: ["--blink-settings=primaryPointerType=4,availablePointerTypes=6"]
    });
    try {
      const hybridPointerContext = await hybridPointerBrowser.newContext({ viewport: { width: 1024, height: 900 } });
      await installScannerFixture(hybridPointerContext);
      const hybridPointerPage = await hybridPointerContext.newPage();
      await hybridPointerPage.goto(`${baseUrl}/reports/${phaseReport.id}/`, { waitUntil: "networkidle" });
      const pointerMedia = await hybridPointerPage.evaluate(() => ({
        primaryFine: matchMedia("(pointer: fine)").matches,
        primaryCoarse: matchMedia("(pointer: coarse)").matches,
        anyFine: matchMedia("(any-pointer: fine)").matches,
        anyCoarse: matchMedia("(any-pointer: coarse)").matches,
        narrow: matchMedia("(max-width: 720px)").matches
      }));
      if (
        !pointerMedia.primaryFine ||
        pointerMedia.primaryCoarse ||
        !pointerMedia.anyFine ||
        !pointerMedia.anyCoarse ||
        pointerMedia.narrow
      ) {
        fail(`wide hybrid-pointer smoke has the wrong media state: ${JSON.stringify(pointerMedia)}`);
      }
      await hybridPointerPage.getByRole("button", { name: "Explore full evidence" }).click();
      await hybridPointerPage.waitForSelector(".visit-phase-evidence", { timeout: 10_000 });
      await assertMinimumTargetSize(
        hybridPointerPage.locator(".arm-option"),
        44,
        "wide hybrid-pointer evidence switcher"
      );
      await assertMinimumTargetSize(
        hybridPointerPage.locator(".report-actions .secondary-button"),
        44,
        "wide hybrid-pointer report actions"
      );
      pass("wide hybrid-pointer evidence switcher exposes 44px targets");
      pass("wide hybrid-pointer report actions expose 44px targets");
    } finally {
      await hybridPointerBrowser.close();
    }

    await page.setViewportSize({ width: 320, height: 900 });
    await page.goto(`${baseUrl}/`, { waitUntil: "networkidle" });
    await loadStaticArchive(page);
    await assertNoHorizontalOverflow(page, "static narrow-mobile archive");
    pass("static archive fits a 320px viewport");
    if (liveScanApiBase) {
      // Wider font metrics exposed the consent label escaping its grid cell
      // on Linux. Exercise that layout independently of the host system font.
      const widerRunModeFont = await page.addStyleTag({
        content: ".run-mode-control button { font-family: monospace; }"
      });
      await assertNoHorizontalOverflow(page, "narrow scanner with wider run-mode labels");
      await assertMinimumTargetSize(page.locator(".run-mode-control button"), 44, "narrow run-mode controls");
      await widerRunModeFont.evaluate((element) => element.remove());
      pass("narrow scanner fits wider run-mode labels and retains 44px targets");
    }
    // Force the published snapshot even on a build linked to the live
    // scanner. The live index can advance independently of this export.
    const corpusRoute = (url) => url.pathname.endsWith("/api/v3/corpus");
    await page.route(corpusRoute, (route) => route.fulfill({
      status: 503, headers: { "access-control-allow-origin": "*" }, json: { ok: false }
    }));
    // A tap can start on a category and land on an unrelated report if
    // results arrive between touch and click. Check the original point.
    await page.setViewportSize({ width: 390, height: 844 });
    const categoryLinks = page.getByRole("navigation", { name: "Browse a category" }).getByRole("link");
    const search = page.getByRole("searchbox", { name: "Find a site" });
    const listRoute = (url) => corpusRoute(url) && url.searchParams.has("sort");
    for (const query of ["", publishedRows[0].canonicalDomain.replace(/^www\./, "")]) {
      const list = Promise.withResolvers();
      await page.route(listRoute, async (route) => {
        await list.promise;
        // Include the pagination notice and the late exact-match shortcut.
        await route.fulfill({
          headers: { "access-control-allow-origin": "*" },
          json: { ok: true, items: publishedRows.slice(0, 2), total: 3 }
        });
      }, { times: 1 });
      let point;
      try {
        await Promise.all([
          page.waitForRequest((request) => listRoute(new URL(request.url()))),
          page.goto(`${baseUrl}/directory/`, { waitUntil: "domcontentloaded" })
        ]);
        if (query) {
          await search.fill(query);
          await search.blur();
        }
        await page.evaluate(() => document.fonts.ready);
        point = await categoryLinks.first().evaluate((link) => {
          link.scrollIntoView({ block: "center", behavior: "instant" });
          const box = link.getBoundingClientRect();
          return [box.left + box.width / 2, box.top + box.height / 2];
        });
      } finally {
        list.resolve();
      }
      await page.getByRole("button", { name: /Load more reports/ }).waitFor();
      if (query) await page.getByRole("search").getByRole("link", { name: /^Current report for / }).waitFor();
      if (!await categoryLinks.first().evaluate((link, [x, y]) => link.contains(document.elementFromPoint(x, y)), point)) {
        fail(`loading directory reports moved the tapped category${query ? " during an exact search" : ""}`);
      }
    }
    pass("loading the directory keeps the original category tap target");
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto(`${baseUrl}/directory/`, { waitUntil: "networkidle" });
    await assertNoHorizontalOverflow(page, "static narrow-mobile directory");
    const directoryUrlBeforeSelection = page.url();
    const searchBox = await search.boundingBox();
    if (!searchBox || searchBox.height < 44 || searchBox.height > 64 ||
        searchBox.y < 0 || searchBox.y + searchBox.height > page.viewportSize().height) {
      fail("directory search must be visible without scrolling on a 320 × 568 phone");
    }
    const lookup = page.getByRole("search");
    const searchStatus = lookup.locator("#directory-search-status");
    const currentSection = page.locator("#deep-signals");
    const currentRows = currentSection.locator("ol > li");
    const siteRows = page.locator("#historical-profiles table tbody tr");
    await expectText(currentSection.getByRole("status"), "Showing the published snapshot");
    const totalCurrentRows = await currentRows.count();
    const totalSiteRows = await siteRows.count();
    const loadedReports = publishedRows.slice(0, totalCurrentRows);
    const searchReport = loadedReports.find((row) =>
      archivedBySite.has(row.canonicalDomain.replace(/^www\./, ""))
    );
    if (!searchReport) fail("directory has no searchable site shared by the current and historical inventories");
    const searchDomain = searchReport.canonicalDomain.replace(/^www\./, "");
    const searchProfileHref = `${basePath}/sites/${encodeURIComponent(searchDomain)}/`;
    const searchArchiveHref = `${basePath}/reports/${archivedBySite.get(searchDomain).id}/`;
    const currentAction = `${liveScanApiBase ? "Inspect report" : "Open report JSON"} for ${searchReport.canonicalDomain}`;
    const currentShortcut = `Current report for ${searchReport.canonicalDomain}${liveScanApiBase ? "" : " (JSON)"}`;
    for (const query of [searchDomain.toUpperCase(), `https://www.${searchDomain}/path?q=1#details`, `www.${searchDomain}/path`]) {
      await search.fill(query);
      await expectText(searchStatus, "1 matching current report");
      await expectText(searchStatus, "1 matching historical profile");
      if (await currentRows.count() !== 1 || await siteRows.count() !== 1) {
        fail(`directory query ${query} disagrees with its matching counts`);
      }
      if (page.url() !== directoryUrlBeforeSelection) fail("directory search navigated on input");
      for (const [scope, name, href] of [
        [lookup, currentShortcut, publishedHref(searchReport)],
        [currentRows, currentAction, publishedHref(searchReport)],
        [lookup, `Historical profile for ${searchDomain}`, searchProfileHref],
        [siteRows, searchDomain, searchProfileHref],
        [siteRows, "Open archived report", searchArchiveHref]
      ]) {
        if (await scope.getByRole("link", { name, exact: true }).getAttribute("href") !== href) {
          fail(`directory link "${name}" does not lead to ${href}`);
        }
      }
    }
    // A report can be published for a site without a historical profile.
    const currentOnly = loadedReports.find((row) => {
      const query = row.canonicalDomain.replace(/^www\./, "");
      return ![...archivedBySite.keys()].some((domain) => domain.includes(query)) &&
        loadedReports.filter((item) => item.canonicalDomain.includes(query)).length === 1;
    });
    if (currentOnly) {
      await search.fill(currentOnly.canonicalDomain.replace(/^www\./, ""));
      await expectText(searchStatus, "1 matching current report");
      await expectText(searchStatus, "0 matching historical profiles");
      if (await siteRows.count() || await lookup.getByRole("link").getAttribute("href") !== publishedHref(currentOnly)) {
        fail("a current-only search retained a historical shortcut or lost its published report");
      }
    }
    await search.fill("no-such-site.invalid");
    await expectText(searchStatus, "0 matching current reports");
    await expectText(searchStatus, "0 matching historical profiles");
    // Visible counts update with the rows. The live region waits until typing pauses.
    const announced = lookup.getByRole("status");
    await announced.filter({ hasText: "0 matching current reports" }).waitFor({ state: "attached" });
    if (await announced.textContent() !== await searchStatus.textContent()) {
      fail("directory announcement does not match the settled search counts");
    }
    if (await currentRows.count() || await siteRows.count() || await lookup.getByRole("link").count()) {
      fail("unmatched directory search retained stale rows or shortcuts");
    }
    await search.fill("");
    await page.waitForFunction(
      ([current, historical]) =>
        document.querySelectorAll("#deep-signals ol > li").length === current &&
        document.querySelectorAll("#historical-profiles table tbody tr").length === historical,
      [totalCurrentRows, totalSiteRows]
    );
    await page.unroute(corpusRoute);
    await assertNoHorizontalOverflow(page, "cleared narrow directory search");
    await assertNoSeriousAxeViolations(page, "narrow directory search");
    pass("directory search matches current reports and historical profiles with distinct, exact links");
    await assertMinimumTargetSize(categoryLinks, 34, "narrow category links");
    const categoryLink = categoryLinks.first();
    const firstCategoryPath = await categoryLink.getAttribute("href");
    if (!firstCategoryPath) fail("directory exposes no browsable category link");
    await categoryLink.click();
    await page.waitForURL((url) => url.pathname === firstCategoryPath);
    await assertNoSeriousAxeViolations(page, "narrow category directory route");
    pass("directory category navigation follows an explicit link");
    pass("static directory fits a 320px viewport");
    await page.setViewportSize({ width: 320, height: 900 });
    await page.goto(`${baseUrl}/reports/${phaseReport.id}/`, { waitUntil: "networkidle" });
    const narrowReceiptDetails = page.locator("details.evidence-receipt-details");
    await narrowReceiptDetails.locator("summary").click();
    await narrowReceiptDetails.locator(".evidence-receipt-run").first().waitFor({ state: "visible" });
    await assertNoHorizontalOverflow(page, "open evidence receipt at 320px");
    pass("open evidence receipt fits a 320px viewport");

    await page.goto(`${baseUrl}/plugin/support/`, { waitUntil: "networkidle" });
    const pluginPage = page.locator("main");
    const accountNotice = await pluginPage
      .getByText("Both private reports and public questions require a GitHub account.", { exact: true }).boundingBox();
    const privateHelp = pluginPage.getByRole("link", { name: "private reporting channel", exact: true });
    const privateLink = await privateHelp.boundingBox();
    if (!accountNotice || !privateLink || accountNotice.y + accountNotice.height > privateLink.y ||
        await privateHelp.getAttribute("href") !== basePath + "/security/") {
      fail("plugin support must explain the GitHub account requirement before the private reporting link");
    }
    const warning = await pluginPage.getByText("Your username and question will be public.", { exact: true }).boundingBox();
    const publicHelp = pluginPage.getByRole("link", { name: "Ask for help on GitHub", exact: true });
    const helpLink = await publicHelp.boundingBox();
    if (!warning || !helpLink || warning.y + warning.height > helpLink.y) {
      fail("plugin support must warn about public posts before offering the GitHub form");
    }
    const helpForm = "https://github.com/iAnonymous3000/site-behavior-lab/issues/new?template=plugin-help.yml";
    if (await publicHelp.getAttribute("href") !== helpForm) fail("plugin support links to the wrong GitHub form");
    // Stay on the exported pages. Never open the public issue form in a smoke test.
    for (const [link, heading] of [
      ["Terms of use", "Plugin terms of use"],
      ["Privacy policy", "Plugin privacy policy"],
      ["Plugin support", "Plugin support"]
    ]) {
      await pluginPage.getByRole("link", { name: link, exact: true }).click();
      await pluginPage.getByRole("heading", { name: heading, level: 1, exact: true }).waitFor({ state: "visible" });
      await assertNoHorizontalOverflow(page, heading);
      await assertNoSeriousAxeViolations(page, heading);
    }
    pass("plugin help warns before public disclosure and links to terms and privacy at 320px");
    assertHealthy();
    pass("static navigation completed without browser errors, blocked content or same-origin HTTP errors");
  } finally {
    await browser.close();
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

async function readManifest() {
  const payload = JSON.parse(await readFile(path.join(outDir, "reports", "index.json"), "utf8"));
  if (!payload || !Array.isArray(payload.reports) || payload.reports.length === 0) {
    fail("static report manifest is missing reports");
  }
  return payload;
}

async function assertReadingDoesNotPrefetch(page, url, label) {
  const requests = new Set();
  const record = request => {
    const { pathname } = new URL(request.url());
    if (/\/__next\.[^/]*\.txt$/.test(pathname) || request.headers()["next-router-prefetch"]) requests.add(pathname);
  };
  page.on("request", record);
  try {
    await page.goto(url, { waitUntil: "networkidle" });
    await page.evaluate(async () => {
      for (let y = 0; y < document.documentElement.scrollHeight; y += Math.floor(innerHeight / 2)) {
        scrollTo(0, y);
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      }
      scrollTo(0, 0);
    });
    // Include work scheduled after the final intersection observer callback.
    await page.waitForTimeout(350);
    if (requests.size) fail(`${label} fetched data for linked pages without navigation (${requests.size} requests)`);
  } finally {
    page.off("request", record);
  }
}

async function assertReadingBudgets() {
  const cases = await readdir(path.join(outDir, "investigate/cases"), { withFileTypes: true });
  const reviews = cases.filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
  if (!reviews.length) fail("no public cases to check");
  // KiB of plain HTML and gzip-compressed script tags. Keep case pages and
  // the practice exercise independent of the full local evidence viewer.
  for (const [route, html, scripts] of [
    ["directory", 232, 196],
    ["catalog", 368, 184],
    ["investigate", 296, 436],
    ["investigate/verify", 80, 168],
    ...reviews.map(slug => [`investigate/cases/${slug}`, 100, 168])
  ]) {
    await assertStaticRouteBudgets(path.join(outDir, route, "index.html"), {
      label: route, maxHtmlBytes: html * 1024, maxInitialJsGzipBytes: scripts * 1024
    });
  }
}

async function assertStaticRouteBudgets(htmlPath, { label, maxHtmlBytes, maxInitialJsGzipBytes }) {
  const html = await readFile(htmlPath, "utf8");
  const htmlBytes = Buffer.byteLength(html, "utf8");
  if (htmlBytes > maxHtmlBytes) {
    fail(`${label} HTML is ${htmlBytes} bytes; budget is ${maxHtmlBytes} bytes`);
  }

  // Match the whole tag so the `noModule` attribute is visible wherever it
  // sits relative to `src`; a src-anchored match silently dropped it.
  const tags = Array.from(html.matchAll(/<script\b[^>]*?\bsrc="([^"]+\.js(?:\?[^\"]*)?)"[^>]*>/g));
  const seen = new Set();
  const scripts = [];
  for (const tag of tags) {
    if (seen.has(tag[1])) continue;
    seen.add(tag[1]);
    if (/\bnomodule\b/i.test(tag[0])) continue;
    scripts.push(tag[1]);
  }
  let compressedBytes = 0;
  for (const source of scripts) {
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(source, "https://sitebehavior.org").pathname);
    } catch {
      fail(`${label} emitted an invalid initial script URL: ${source}`);
    }
    const relative = pathname.replace(/^\/+/, "").replace(new RegExp(`^${RegExp.escape(basePath.replace(/^\/+/, ""))}/`), "");
    const assetPath = path.join(outDir, relative);
    const asset = await readFile(assetPath);
    compressedBytes += gzipSync(asset, { level: 9 }).byteLength;
  }
  if (compressedBytes > maxInitialJsGzipBytes) {
    fail(`${label} initial JavaScript is ${compressedBytes} gzip bytes; budget is ${maxInitialJsGzipBytes} bytes`);
  }
  // Print the measured bytes, not only PASS: the homepage runs close to its
  // initial-JavaScript budget, and CI is the one place it is measured on the
  // real public configuration.
  pass(
    `${label} stays within HTML and initial-JavaScript budgets: HTML ${htmlBytes} of ${maxHtmlBytes} bytes, ` +
      `initial JavaScript ${compressedBytes} of ${maxInitialJsGzipBytes} gzip bytes`
  );
}

// The browser checks below open one report, and the HTML budget used to be read
// from that page alone. Every page is a file on disk, so read them all: the
// budget is a claim about the largest report, not about whichever sorts first.
async function assertEveryReportHtmlBudget(manifest) {
  const pages = await reportPageHtmlSizes(outDir);
  const expected = new Set(manifest.reports.map((report) => report.id));
  const found = new Set(pages.map((page) => page.id));
  if (pages.length === 0 || expected.size === 0) fail("no report page to hold to the HTML budget");
  for (const id of expected) if (!found.has(id)) fail(`report ${id} is in the index and has no page directory`);
  for (const page of pages) {
    if (!expected.has(page.id)) fail(`report page ${page.id} is not in the index`);
    if (page.bytes === null) fail(`report ${page.id} has no index.html`);
    if (page.bytes > maxReportHtmlBytes) {
      const over = pages.filter((candidate) => candidate.bytes > maxReportHtmlBytes).length;
      fail(`saved report ${page.id} HTML is ${page.bytes} bytes; budget is ${maxReportHtmlBytes} bytes (${over} of ${pages.length} pages are over)`);
    }
  }
  pass(`all ${pages.length} report pages stay within the HTML budget: largest ${pages[0].bytes} of ${maxReportHtmlBytes} bytes (${pages[0].id})`);
}

// The bounds and their derivation are in scripts/static-export-bounds.mjs.
// The per-page budgets above cannot see these: each bounds one report's HTML
// and initial JavaScript, and a thousand pages that each pass can still make
// an export the host refuses.
async function assertStaticExportSize() {
  const total = await measureStaticExport(outDir);
  const violation = staticExportBoundViolation(total);
  if (violation) {
    // Attribute the overrun. A single scary number gets the ceiling raised
    // reflexively; a breakdown says which half grew and whether it should have.
    const breakdown = total.entries
      .slice(0, 6)
      .map((entry) => `${entry.name} ${(entry.bytes / 1024 / 1024).toFixed(1)} MiB in ${entry.fileCount} files`)
      .join(", ");
    fail(`${violation}. Largest file: ${total.largestFile}. Largest: ${breakdown}`);
  }
  // Print what was measured, not only PASS, so the room left is in every log.
  pass(
    `static export is ${(total.bytes / 1024 / 1024).toFixed(1)} MiB of ${(STATIC_EXPORT_MAX_BYTES / 1024 / 1024).toFixed(0)} MiB ` +
      `in ${total.fileCount} files, largest file ${total.largestFileBytes} bytes`
  );
}

async function assertStaticSeoContract(manifest, firstReport, corrections, baseUrl, v3Status, publishedRows) {
  const isSuppressed = id => reportCorrectionSuppressesIndexing(corrections, id);
  const configuredOrigin = process.env.NEXT_PUBLIC_SITE_BEHAVIOR_LAB_SITE_URL?.trim();
  if (!configuredOrigin) fail("static SEO contract requires NEXT_PUBLIC_SITE_BEHAVIOR_LAB_SITE_URL");
  const origin = new URL(configuredOrigin).origin;
  if (origin.startsWith("http://") || /\/\/(?:localhost|127\.0\.0\.1)(?::|$)/.test(origin)) {
    fail("static SEO contract received a non-public origin");
  }
  const publicBase = `${origin}${basePath}`;
  const homeUrl = `${publicBase}/`;
  const reportUrl = `${publicBase}/reports/${firstReport.id}/`;
  const profileKey = staticProfileKey(firstReport.domain);
  if (!profileKey) fail(`cannot derive a canonical site profile from ${firstReport.domain}`);
  const profileUrl = `${publicBase}/sites/${encodeURIComponent(profileKey)}/`;

  const homeHtml = await readFile(path.join(outDir, "index.html"), "utf8");
  const reportHtml = await readFile(path.join(outDir, "reports", firstReport.id, "index.html"), "utf8");
  const profileHtml = await readFile(path.join(outDir, "sites", profileKey, "index.html"), "utf8");
  assertCanonicalAndSocialUrl(homeHtml, homeUrl, "home");
  assertCanonicalAndSocialUrl(reportHtml, reportUrl, "permanent report");
  assertCanonicalAndSocialUrl(profileHtml, profileUrl, "site profile");
  assertTrailingSlashProfileLinks(reportHtml, "permanent report");
  for (const route of ["directory", "glossary", "methodology", "privacy", "status", "security", "corrections", "catalog", "agents", "plugin/support", "plugin/privacy", "plugin/terms"]) {
    const routeUrl = `${publicBase}/${route}/`;
    const routeHtml = await readFile(path.join(outDir, route, "index.html"), "utf8");
    assertCanonicalAndSocialUrl(routeHtml, routeUrl, route);
  }
  const directoryHtml = await readFile(path.join(outDir, "directory", "index.html"), "utf8");
  assertTrailingSlashProfileLinks(directoryHtml, "directory");
  if (/name="robots" content="[^"]*noindex/i.test(reportHtml) !== isSuppressed(firstReport.id)) {
    fail("permanent report indexability disagrees with its correction state");
  }
  const reportDescription = metaContent(reportHtml, "name", "description");
  if (!reportDescription || reportDescription.length > 160 || !reportDescription.includes("not a verdict")) {
    fail("permanent report description is missing, too long, or omits the evidence caveat");
  }

  const sitemapXml = await readFile(path.join(outDir, "sitemap.xml"), "utf8");
  if (sitemapXml.includes("localhost") || sitemapXml.includes("127.0.0.1")) {
    fail("sitemap contains a development origin");
  }
  const sitemapReportUrls = [...sitemapXml.matchAll(/<loc>([^<]*\/reports\/[^/]+\/)<\/loc>/g)]
    .map((match) => match[1])
    .sort();
  const expectedReportUrls = manifest.reports
    .filter(report => !isSuppressed(report.id))
    .map((report) => `${publicBase}/reports/${report.id}/`)
    .sort();
  if (JSON.stringify(sitemapReportUrls) !== JSON.stringify(expectedReportUrls)) {
    fail(
      `sitemap report URL set differs from the public manifest (${sitemapReportUrls.length} sitemap, ${expectedReportUrls.length} manifest)`
    );
  }
  for (const report of manifest.reports.filter(report => isSuppressed(report.id))) {
    const html = await readFile(path.join(outDir, "reports", report.id, "index.html"), "utf8");
    if (!/name="robots" content="[^"]*noindex/i.test(html)) {
      fail(`corrected report ${report.id} was emitted without noindex`);
    }
    const description = metaContent(html, "name", "description");
    if (!description || description.length > 160 || !description.includes("not a verdict")) {
      fail(`corrected report ${report.id} metadata lost its evidence caveat`);
    }
  }
  const reportEntry = isSuppressed(firstReport.id) ? null : sitemapUrlEntry(sitemapXml, reportUrl);
  const profileEntry = sitemapUrlEntry(sitemapXml, profileUrl);
  const expectedScanDate = firstReport.scannedAt.slice(0, 10);
  const visits = [
    ...manifest.reports.filter((report) => !isSuppressed(report.id)),
    ...publishedRows.filter((row) => row.visibility === "corpus")
      .map((row) => ({ domain: row.canonicalDomain, scannedAt: row.scannedAt }))
  ].filter((row) => Date.parse(row.scannedAt) <= Date.now())
    .sort((a, b) => Date.parse(b.scannedAt) - Date.parse(a.scannedAt));
  const expectedProfileDate = visits.find((row) => staticProfileKey(row.domain) === profileKey)?.scannedAt.slice(0, 10);
  for (const url of [homeUrl, `${publicBase}/directory/`]) {
    if (!sitemapUrlEntry(sitemapXml, url).includes(`<lastmod>${visits[0].scannedAt.slice(0, 10)}`)) {
      fail(`${url} sitemap date does not reflect the latest published visit`);
    }
  }
  if (reportEntry && !reportEntry.includes(`<lastmod>${expectedScanDate}`)) fail("report sitemap date is not derived from its scan");
  if (!expectedProfileDate || !profileEntry.includes(`<lastmod>${expectedProfileDate}`)) {
    fail("profile sitemap date is not derived from its latest scan");
  }
  for (const route of [
    "status", "security", "corrections", "catalog", "agents", "v3",
    "plugin/support", "plugin/privacy", "plugin/terms",
    "corrections/v1-accuracy", "corrections/privacy-replacement", "corrections/policy-hub-reads"
  ]) {
    sitemapUrlEntry(sitemapXml, `${publicBase}/${route}/`);
  }
  // The paginated directory routes still resolve, so nothing already linked or
  // indexed 404s, but /directory/ now carries every scanned site in one sortable
  // table and each paged route renders the same content. So they must NOT be in
  // the sitemap, and each must canonicalise to /directory/. Asserted rather than
  // skipped: this check used to run only if the sitemap listed the page, so
  // dropping the entry would have made it disappear instead of fail.
  if (/<loc>[^<]*\/directory\/page\//.test(sitemapXml)) {
    fail("sitemap advertises a paginated directory alias of /directory/");
  }
  const paginatedIndex = path.join(outDir, "directory", "page", "2", "index.html");
  if (existsSync(paginatedIndex)) {
    const paginatedHtml = await readFile(paginatedIndex, "utf8");
    if (!paginatedHtml.includes(`<link rel="canonical" href="${publicBase}/directory/"`)) {
      fail("a paginated directory page must canonicalise to /directory/");
    }
  }
  const categoryMatch = sitemapXml.match(/<loc>([^<]*\/categories\/[^<]+\/)<\/loc>/);
  if (!categoryMatch) fail("sitemap omits every quality-gated category page");
  const categoryPath = new URL(categoryMatch[1]).pathname.replace(basePath, "").replace(/^\//, "").replace(/\/$/, "");
  const categoryHtml = await readFile(path.join(outDir, ...categoryPath.split("/"), "index.html"), "utf8");
  assertCanonicalAndSocialUrl(categoryHtml, categoryMatch[1], "category evidence page");
  assertTrailingSlashProfileLinks(categoryHtml, "category evidence page");
  const now = Date.now();
  for (const match of sitemapXml.matchAll(/<lastmod>([^<]+)<\/lastmod>/g)) {
    const timestamp = Date.parse(match[1]);
    if (!Number.isFinite(timestamp) || timestamp > now) fail(`sitemap contains an invalid or future lastmod: ${match[1]}`);
  }

  // 404 page metadata must emit exactly one `noindex` robots tag, zero canonical link,
  // and its own Twitter card title instead of inheriting the home page.
  const notFoundHtml = await readFile(path.join(outDir, "404.html"), "utf8");
  if (!notFoundHtml.includes("Each refresh replaces the published v3 examples")) fail("404 omits example rotation");
  const notFoundRobots = [...notFoundHtml.matchAll(/<meta name="robots" content="([^"]*)"/g)].map((m) => m[1]);
  if (notFoundRobots.length !== 1 || notFoundRobots[0] !== "noindex") {
    fail(`404.html must emit exactly one robots="noindex" meta tag, found ${JSON.stringify(notFoundRobots)}`);
  }
  if (/<link rel="canonical"\b/i.test(notFoundHtml)) {
    fail("404.html must not emit a canonical link");
  }
  const notFoundTwitterTitle = metaContent(notFoundHtml, "name", "twitter:title");
  if (notFoundTwitterTitle !== "Report or page not available · Site Behavior Lab") {
    fail(`404.html twitter:title drifted: ${JSON.stringify(notFoundTwitterTitle)}`);
  }

  // Every v3 manifest entry served from static Pages must resolve with HTTP 200
  // and match its declared sha256 and byte length byte-for-byte.
  const { response: v3ManifestResponse, value: manifestBytes } = await fetchBytesResource(
    `${baseUrl}/v3/manifest.json`,
    undefined,
    "static /v3/manifest.json",
    1024 * 1024
  );
  if (v3ManifestResponse.status !== 200) {
    fail(`/v3/manifest.json answered ${v3ManifestResponse.status}; expected 200`);
  }
  const decode = (bytes) => JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  const v3Manifest = decode(manifestBytes);
  if (!Array.isArray(v3Manifest?.reports) || v3Manifest.reports.length === 0) {
    fail("/v3/manifest.json listed no reports");
  }
  const summaries = await assertStaticAgentIndex(publicBase, v3Manifest, manifestBytes, publishedRows);
  const newestBySite = new Map();
  for (const entry of v3Manifest.reports) {
    const { response: reportResponse, value: bytes } = await fetchBytesResource(
      `${baseUrl}/v3/${entry.file}`,
      undefined,
      `static /v3/${entry.file}`,
      32 * 1024 * 1024
    );
    if (reportResponse.status !== 200) {
      fail(`/v3/${entry.file} answered ${reportResponse.status}; expected 200`);
    }
    const sha = createHash("sha256").update(bytes).digest("hex");
    if (bytes.byteLength !== entry.bytes || sha !== entry.sha256) {
      fail(`/v3/${entry.file} bytes/sha256 mismatched manifest (${bytes.byteLength}/${sha} vs ${entry.bytes}/${entry.sha256})`);
    }
    const report = decode(bytes);
    if (entry.reportId !== report.reportId || entry.canonicalDomain !== report.canonicalDomain || entry.scannedAt !== report.scannedAt) {
      fail(`/v3/${entry.file} identity or scan date disagrees with its manifest entry`);
    }
    await assertStaticAgentSummary(publicBase, summaries.get(entry.reportId), entry, report);
    const previous = newestBySite.get(report.canonicalDomain);
    if (!previous || Date.parse(previous) < Date.parse(report.scannedAt)) newestBySite.set(report.canonicalDomain, report.scannedAt);
  }
  const dates = [...newestBySite.values()].sort();
  if (v3Status.manifestSha256 !== createHash("sha256").update(manifestBytes).digest("hex") ||
      v3Status.reportCount !== v3Manifest.reports.length || v3Status.siteCount !== dates.length ||
      v3Status.oldestScannedAt !== dates[0] || v3Status.latestScannedAt !== dates.at(-1) ||
      JSON.stringify(v3Status.siteDates) !== JSON.stringify(dates)) {
    fail("the v3 status summary disagrees with the served manifest or the latest report for each site");
  }
  pass(`agent discovery, source hashes and coverage checked for all ${summaries.size} published v3 baselines`);
}

async function assertStaticAgentIndex(publicBase, manifest, manifestBytes, publishedRows) {
  const directory = path.join(outDir, "v3", "summaries");
  const [source, indexText, guide, methodology, investigations, discovery] = await Promise.all([
    readFile(path.join(rootDir, "public", "v3", "manifest.json")),
    readFile(path.join(directory, "index.json"), "utf8"),
    readFile(path.join(outDir, "agents", "index.html"), "utf8"),
    readFile(path.join(outDir, "agents", "methodology.json"), "utf8"),
    readFile(path.join(outDir, "agents", "investigations.json"), "utf8"),
    readFile(path.join(outDir, "llms.txt"), "utf8")
  ]);
  const index = JSON.parse(indexText);
  if (!source.equals(manifestBytes) || index.schemaVersion !== 1 || index.scope !== "published-v3-baselines" ||
      index.manifestUrl !== `${publicBase}/v3/manifest.json` ||
      index.manifestSha256 !== createHash("sha256").update(source).digest("hex") ||
      index.methodologyUrl !== `${publicBase}/agents/methodology.json` || JSON.parse(methodology).schemaVersion !== 1 ||
      !Array.isArray(index.reports) || index.reports.length !== manifest.reports.length) {
    fail("agent index is stale or disagrees with the published v3 manifest or methodology");
  }
  const guideUrl = `${publicBase}/agents/`;
  const reviews = JSON.parse(investigations);
  if (reviews.scans.length !== index.reports.length ||
      reviews.scans.some(scan => !index.reports.some(report => report.reportId === scan.id && report.scannedAt === scan.measured)) ||
      !guide.includes(reviews.connector) || reviews.connector !== "https://scan.sitebehavior.org/mcp" ||
      !reviews.tools.every(tool => tool.annotations.readOnlyHint) || reviews.questions.length < 10) {
    fail("the public connector guide and evidence catalogue must match the exported scans");
  }
  const metrics = reviews.tools.find(t => t.name === "aggregate")?.inputSchema?.properties?.metric?.enum;
  if (!reviews.tools.some(t => t.name === "coverage") || !guide.includes("aggregate") ||
      reviews.coverage?.manifestSha256 !== index.manifestSha256 || reviews.coverage.baselines !== index.reports.length ||
      !metrics?.includes("typing") || !metrics.includes("gpc") ||
      metrics.some(metric => reviews.aggregates[metric]?.sites?.length !== index.reports.length ||
        reviews.aggregates[metric].sites.some((row, i) => row.citation !== "/scans/" + i || row.domain !== reviews.scans[i].domain)) ||
      reviews.aggregates.typing.totals.eligible !== index.reports.filter(r => r.coverage.keystrokes.eligible).length ||
      reviews.aggregates.typing.totals.measuredZero !== index.reports.filter(r => r.typing.observedTransmissions === 0).length) {
    fail("collection counts or citations disagree with published baseline coverage");
  }
  for (const q of reviews.questions) {
    const url = new URL(q.url);
    if (url.origin !== "https://sitebehavior.org" || !/^\/investigate\/cases\/[a-z]+\/$/.test(url.pathname) ||
        url.hash !== "#" + q.id || !q.metadata.rows.length ||
        !(await readFile(path.join(outDir, url.pathname, "index.html"), "utf8")).includes('id="' + q.id + '"')) {
      fail("public case link is missing for " + q.id);
    }
  }
  const activityPage = await readFile(path.join(outDir, "investigate", "actions", "index.html"), "utf8");
  const stepsPath = "/investigate/privacy-steps/";
  const stepsPage = await readFile(path.join(outDir, "investigate", "privacy-steps", "index.html"), "utf8");
  const stepsTool = reviews.tools.find(t => t.name === "privacy_steps");
  const goals = stepsTool?.inputSchema.properties.goal.enum;
  const checks = reviews.localChecks;
  if (!checks?.cases?.length || !goals?.includes("keep_opt_out") || !reviews.appDescription ||
      reviews.tools.some(t => !t.title)) fail("missing browser checks or tool metadata");
  const controlsPath = new URL(checks.source).pathname;
  const controlsBytes = await readFile(path.join(outDir, controlsPath));
  if (createHash("sha256").update(controlsBytes).digest("hex") !== checks.sha256 ||
      !stepsPage.includes(controlsPath) || checks.cases.some(c => !goals.includes(c.goal) ||
        !stepsPage.includes(c.finding) || !c.rows.length)) fail("privacy checks differ from the published controls");
  if (!goals?.length || !stepsTool.annotations.readOnlyHint || !guide.includes("privacy_steps") ||
      !guide.includes(stepsPath) || !discovery.includes(stepsPath) || !activityPage.includes(stepsPath) ||
      goals.length !== reviews.privacySteps?.length) fail("missing privacy guide or MCP goals");
  for (const [i, step] of reviews.privacySteps.entries()) {
    if (step.kind !== "guidance" || step.goal !== goals[i] || step.url !== "https://sitebehavior.org" + stepsPath + "#" + step.goal ||
        !stepsPage.includes('id="' + step.goal + '"') || !stepsPage.includes('href="#' + step.goal + '"') ||
        !step.finish || !stepsPage.includes(step.privateCheck) ||
        ["question", "yes", "no", "example"].some(key => !step.finish[key] || !stepsPage.includes(step.finish[key])) ||
        step.sources.some(s => !stepsPage.includes('href="' + s.url.replaceAll("&", "&amp;") + '"'))) {
      fail("missing privacy task or source for " + step.goal);
    }
  }
  if (!reviews.tools.some(tool => tool.name === "check_action") || !guide.includes("check_action") ||
      !reviews.actionStudies?.length || !reviews.archivedVisits?.length ||
      reviews.coverage.activities.archive.attempted !== reviews.archivedVisits.length) {
    fail("missing activity or archive index");
  }
  for (const s of reviews.actionStudies) {
    if (s.url !== "https://sitebehavior.org/investigate/actions/#" + s.id ||
        !activityPage.includes('id="' + s.id + '"') || !activityPage.includes('href="' + s.source.replaceAll("&", "&amp;") + '"')) {
      fail("activity study or source is missing for " + s.id);
    }
  }
  const reader = reviews.actionStudies.find(s => s.id === "reading-history");
  if (!reviews.tools.some(t => t.name === "browser_controls") || !guide.includes("browser_controls") ||
      !activityPage.includes('href="#reading-history"') || !activityPage.includes("What remained after reading a guide") ||
      reader?.source !== "https://sitebehavior.org/verification/reader-actions-2026-12-29.json" ||
      createHash("sha256").update(await readFile(path.join(outDir, new URL(reader.source).pathname))).digest("hex") !== reader.sha256) {
    fail("missing browser comparison or mismatched reading study");
  }
  for (const v of reviews.archivedVisits) {
    const bytes = await readFile(path.join(outDir, "reports", v.id + ".json"));
    if (createHash("sha256").update(bytes).digest("hex") !== v.sha256) fail("archive bytes disagree for " + v.id);
  }
  pass("public connector catalogue and dated review links match the site");
  const links = new Set([...guide.matchAll(/<a\b[^>]*\shref="([^"]+)"/g)].map(m => new URL(m[1], guideUrl).href));
  const findings = "schemas/investigation-findings.v1.schema.json";
  const contract = await readFile(path.join(outDir, findings));
  if (!contract.equals(await readFile(path.join(rootDir, "public", findings))) ||
      JSON.parse(contract).$id !== "https://sitebehavior.org/" + findings ||
      !reviews.tools.some(t => t.name === "propose" && t.annotations.readOnlyHint)) {
    fail("findings schema or read-only proposal tool missing from the export");
  }
  for (const url of [guideUrl, index.methodologyUrl, publicBase + "/" + findings, `${publicBase}/agents/investigations.json`, `${publicBase}/v3/summaries/index.json`]) {
    if (!discovery.includes(`(${url})`) || (url !== guideUrl && !links.has(url))) {
      fail(`agent discovery omits ${url}`);
    }
  }
  if (!links.has(`${publicBase}/llms.txt`) ||
      !index.reports.some(row => links.has(row.markdownUrl) && links.has(row.sourceUrl))) {
    fail("agent guide omits llms.txt or a matching published summary and source pair");
  }
  const rows = new Map(index.reports.map(row => [row.reportId, row]));
  // The snapshot contains only the latest visit per site and can be capped.
  if (publishedRows.some(row => row.visibility !== "corpus" || !rows.has(row.reportId))) {
    fail("published snapshot must be a subset of the agent index");
  }
  const expected = new Set(["index.json"]);
  for (const { reportId, file } of manifest.reports) {
    if (!/^\d{8}-[0-9a-f]{16,64}$/.test(reportId) || file !== `reports/${reportId}.json` ||
        !rows.has(reportId) || expected.has(reportId)) {
      fail(`agent index must list each published corpus report exactly once (${reportId})`);
    }
    expected.add(reportId);
    expected.add(path.join(reportId, "report.md"));
    expected.add(path.join(reportId, "findings.json"));
  }
  // An unlinked draft left in the export is still publicly downloadable.
  for (const entry of await readdir(directory, { recursive: true, withFileTypes: true })) {
    const relative = path.relative(directory, path.join(entry.parentPath, entry.name));
    if (!expected.delete(relative) || entry.isSymbolicLink()) fail(`unexpected agent summary path: ${relative}`);
  }
  if (expected.size) fail(`missing agent summary path: ${[...expected][0]}`);
  for (const entry of await readdir(path.join(outDir, "v3", "reports"), { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".json") || !rows.has(entry.name.slice(0, -5))) {
      fail(`unexpected published source path: ${entry.name}`);
    }
  }
  return rows;
}

async function assertStaticAgentSummary(publicBase, row, entry, report) {
  const { reportId, canonicalDomain, scannedAt, reportDigest, sha256 } = entry;
  const { scannerVersion } = report.provenance;
  const minor = Number(/^sbl-v3\.(\d+)\./.exec(scannerVersion)?.[1]);
  // Cross-check the exported reader against what the saved decoder could
  // establish. Earlier Ads groups counted even an empty email envelope.
  const ambiguousEmail = b => minor < 33 && b.format === "google-ads" && b.identifierCategories?.includes("email");
  const unread = b => !b.complete || ambiguousEmail(b) || b.format === "clarity-collect" ||
    (minor < 31 && b.format === "cloudflare-zaraz") ||
    (minor < 33 && ["adobe-web-sdk", "snap-pixel", "tiktok-pixel"].includes(b.format));
  const sourceUrl = `${publicBase}/v3/${entry.file}`;
  const markdown = await readFile(path.join(outDir, "v3", "summaries", reportId, "report.md"));
  const text = new TextDecoder("utf-8", { fatal: true }).decode(markdown);
  const bytes = await readFile(path.join(outDir, "v3", "summaries", reportId, "findings.json"));
  const file = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  const visits = [report.leadArm, ...report.comparisonArms];
  if (row.findingsUrl !== publicBase + "/v3/summaries/" + reportId + "/findings.json" ||
      row.findingsSha256 !== createHash("sha256").update(bytes).digest("hex") ||
      file.schema !== "sbl-visit-findings/1" || file.sourceSha256 !== sha256 || file.sourceUrl !== sourceUrl ||
      file.visits.length !== visits.length || file.comparisons.length !== visits.length - 1) {
    fail("Findings do not match the source and index for " + reportId);
  }
  for (const [i, a] of visits.entries()) {
    const row = file.visits[i];
    const pointer = i === 0 ? "/leadArm" : "/comparisonArms/" + (i - 1);
    const sameSite = a.beacons.filter(b => b.firstPartyEndpoint).reduce((sum,b) => sum + b.requests, 0);
    if (row.path !== pointer || row.visit !== i + 1 || !text.includes(pointer + "/beacons") ||
        (row.analytics.complete && (row.analytics.sameSiteRequests !== sameSite ||
          a.probes.network.status !== "complete" || a.probes.beacons.status !== "complete" || a.beacons.some(unread))) ||
        row.analytics.groups.some(g => {
          const b = a.beacons[g.index];
          return !b || g.path !== pointer + "/beacons/" + g.index || b.requests !== g.requests ||
            (unread(b) && g.complete !== false) || (ambiguousEmail(b) && g.contactFields.includes("email"));
        })) {
      fail("Invalid findings pointers or counts for " + reportId);
    }
  }
  if (row.canonicalDomain !== canonicalDomain || row.scannedAt !== scannedAt || row.scannerVersion !== scannerVersion ||
      row.sourceUrl !== sourceUrl || row.sourceSha256 !== sha256 || row.reportDigest !== reportDigest ||
      row.markdownUrl !== `${publicBase}/v3/summaries/${reportId}/report.md` ||
      row.markdownSha256 !== createHash("sha256").update(markdown).digest("hex") ||
      ![reportId, canonicalDomain, scannedAt, scannerVersion, sourceUrl, sha256, reportDigest].every(value => text.includes(value))) {
    fail(`agent summary identity or bytes disagree with the published source for ${reportId}`);
  }
  const arm = report.leadArm;
  // Recheck independently of the report reader. A lone small document
  // from an older scanner lacks evidence about the rendered subject.
  const unsupported = visit => {
    const doc = visit.network[0];
    const prior = Number(/^sbl-v3\.(\d+)\./.exec(scannerVersion)?.[1]) < 23;
    return (prior || doc?.responseHeaders?.setCookieCount > 0) &&
      visit.loadOutcome === "ok" && visit.httpStatus === 200 && visit.probes.network.status === "complete" &&
      visit.network.length === 1 && doc.resourceType === "document" && doc.status === 200 &&
      !doc.redirectChain.length && doc.encodedBytes > 0 && doc.encodedBytes <= 2048;
  };
  // Earlier Shields visits could answer browser permission checks
  // locally. Those rows cannot support a comparison with a real request.
  const simulatedPermission = visit => minor < 33 &&
    visit.conditions.shieldsMode !== "off" &&
    (visit.probes.network.simulatedPreflights > 0 ||
      visit.network.some(row => row.method === "OPTIONS" && row.initiator?.type === "preflight"));
  const supportsComparison = visit => !unsupported(visit) && !simulatedPermission(visit);
  const expectedAxes = !supportsComparison(arm) ? [] : report.comparisons.filter(delta =>
    report.comparisonArms.some(visit => visit.armId === delta.variantArmId && supportsComparison(visit))
  ).map(delta => delta.axis);
  if (JSON.stringify(row.comparisonAxes) !== JSON.stringify(expectedAxes)) {
    fail(`agent summary names unsupported or missing comparisons for ${reportId}`);
  }
  const scroll = arm.phases.filter(phase => phase.name === "scroll-interaction");
  const lostDocument = ["document-changed", "document-unverified"].includes(arm.gpcPageReadbackReason);
  const incomplete = unsupported(arm) || arm.loadOutcome !== "ok" || lostDocument ||
    (arm.conditions.scrollCheck && (scroll.length !== 1 || scroll[0].status !== "completed" || scroll[0].reason));
  // Recompute the reader correction from the pinned source. A raw
  // "complete" is insufficient for pre-settling short reads and topics.
  const withheldPolicy = arm.probes.policy.status === "complete" && arm.policy &&
    ((minor < 32 && arm.policy.textLength < 3000) ||
      /\/(?:issues?|topics?|tags?|categor(?:y|ies))\/privacy(?:\.html?)?\/?$/i.test(new URL(arm.policy.url).pathname));
  if (withheldPolicy && (file.visits[0].policy !== null ||
      !text.includes("| Privacy policy | unavailable | No") ||
      !row.coverage?.policy?.gaps?.includes("policy-text"))) {
    fail(`agent summary restores an unsupported policy check for ${reportId}`);
  }
  for (const name of ["network", "keystrokes", "beacons", "consent", "fingerprinting", "cname", "policy"]) {
    const coverage = row.coverage?.[name];
    const probe = arm.probes[name];
    const limited = probe.status === "complete" && !probe.reason && !probe.omittedCount &&
      ((name === "fingerprinting" && lostDocument) || (name === "beacons" && arm.beacons.some(unread)));
    const expectedStatus = name === "policy" && withheldPolicy ? "unavailable" : limited ? "partial" : probe.status;
    const needsNetwork = ["keystrokes", "beacons", "cname", "policy"].includes(name);
    if (coverage?.status !== expectedStatus || !Array.isArray(coverage.gaps) || coverage.eligible !== (coverage.gaps.length === 0) ||
        (coverage.eligible && (incomplete || expectedStatus !== "complete" || probe.reason || probe.omittedCount ||
          (needsNetwork && !row.coverage.network.eligible)))) {
      fail(`agent summary misstates ${name} coverage for ${reportId}`);
    }
  }
  const fields = arm.keystrokes.fieldsTyped;
  const transmissions = arm.keystrokes.leaks.length;
  const eligible = row.coverage.keystrokes.eligible;
  if ((eligible && !fields) || row.typing?.fieldsTyped !== fields ||
      row.typing.observedTransmissions !== (transmissions || (eligible ? 0 : null)) ||
      text.includes("observed no qualifying transmission") !== (eligible && !transmissions) ||
      text.includes("cannot rule out a transmission") !== (!eligible && !transmissions)) {
    fail(`agent summary misstates typing evidence for ${reportId}`);
  }
  const probe = arm.probes.network;
  const measured = !unsupported(arm) && ["ok", "timeout"].includes(arm.loadOutcome) && ["complete", "partial"].includes(probe.status);
  const partial = Boolean(arm.loadOutcome === "timeout" || probe.status === "partial" || probe.reason || probe.omittedCount);
  const prefix = partial ? "at least " : "";
  if (measured ? (
    row.network?.recordedRequests !== arm.summary.totalRequests || row.network.thirdPartyDomains !== arm.summary.thirdPartyDomains ||
    row.network.partial !== partial || !text.includes(`HTTP request total · ${prefix}${arm.summary.totalRequests}.`) ||
    !text.includes(`Third-party domains · ${prefix}${arm.summary.thirdPartyDomains}.`)
  ) : row.network !== null || !text.includes("Network counts are unavailable.")) {
    fail(`agent summary misstates network counts or their limits for ${reportId}`);
  }
}

function assertTrailingSlashProfileLinks(html, label) {
  const hrefs = [...html.matchAll(/href="([^"]*\/sites\/[^"?#]+)"/g)].map((match) => match[1]);
  if (hrefs.length === 0) fail(`${label} contains no crawlable site-profile links`);
  const malformed = hrefs.find((href) => !href.endsWith("/"));
  if (malformed) fail(`${label} emitted a site-profile link without a trailing slash: ${malformed}`);
}

function staticProfileKey(domain) {
  return siteProfileKey(String(domain ?? ""));
}

function assertCanonicalAndSocialUrl(html, expectedUrl, label) {
  if (!html.includes(`<link rel="canonical" href="${expectedUrl}"`)) {
    fail(`${label} canonical is missing or does not match ${expectedUrl}`);
  }
  if (metaContent(html, "property", "og:url") !== expectedUrl) {
    fail(`${label} og:url is missing or does not match its canonical`);
  }
  if (html.includes("localhost") || html.includes("127.0.0.1")) {
    fail(`${label} metadata contains a development origin`);
  }
}

function metaContent(html, attribute, value) {
  const escapedValue = RegExp.escape(value);
  const match = html.match(new RegExp(`<meta ${attribute}="${escapedValue}" content="([^"]*)"`));
  return match ? decodeHtmlAttribute(match[1]) : null;
}

function sitemapUrlEntry(xml, expectedUrl) {
  const marker = `<loc>${expectedUrl}</loc>`;
  const markerIndex = xml.indexOf(marker);
  if (markerIndex < 0) fail(`sitemap omits ${expectedUrl}`);
  const start = xml.lastIndexOf("<url>", markerIndex);
  const end = xml.indexOf("</url>", markerIndex);
  if (start < 0 || end < 0) fail(`sitemap has a malformed entry for ${expectedUrl}`);
  return xml.slice(start, end + "</url>".length);
}

/** Select the current longest generated description without depending on any retained claim family. */
async function findLongestOgReport(manifest) {
  let longest = { ...manifest.reports[0], descriptionLength: 0 };
  for (const entry of manifest.reports) {
    let html;
    try {
      html = await readFile(path.join(outDir, "reports", entry.id, "index.html"), "utf8");
    } catch {
      continue;
    }
    const match = html.match(/<meta property="og:description" content="([^"]*)"\/>/);
    if (!match) continue;
    const description = decodeHtmlAttribute(match[1]);
    if (description.length > longest.descriptionLength) {
      longest = { ...entry, descriptionLength: description.length };
    }
  }
  return longest;
}

function decodeHtmlAttribute(value) {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_match, code) => String.fromCodePoint(Number.parseInt(code, 16)))
    .replace(/&#([0-9]+);/g, (_match, code) => String.fromCodePoint(Number.parseInt(code, 10)))
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

/**
 * Select a real committed r2 consent report whose lead (accept-all baseline)
 * exercises every new phase surface. Validating the fixture shape here keeps
 * the browser assertions independent of manifest sort order and fails with a
 * useful message if the committed corpus no longer carries the needed proof.
 */
async function findR2PhaseSmokeReport(manifest) {
  for (const entry of manifest.reports) {
    if (entry.reportType !== "comparison" || entry.comparisonType !== "consent") continue;

    let report;
    try {
      report = JSON.parse(await readFile(path.join(outDir, "reports", `${entry.id}.json`), "utf8"));
    } catch {
      continue;
    }
    if (report?.schemaVersion !== 2 || report?.schemaRevision !== 2 || report.reportType !== "comparison") continue;

    const run = report.baseline;
    const phases = Array.isArray(run?.phases) ? run.phases : [];
    const countsByPhase = Array.isArray(run?.summary?.countsByPhase) ? run.summary.countsByPhase : [];
    const requests = Array.isArray(run?.evidence?.requests) ? run.evidence.requests : [];
    const mutations = [
      ...(Array.isArray(run?.evidence?.cookieMutations) ? run.evidence.cookieMutations : []),
      ...(Array.isArray(run?.evidence?.storageMutations) ? run.evidence.storageMutations : [])
    ];
    const hasSparsePhase = phases.some(
      (phase) =>
        (phase?.kind === "post-choice-reload" || phase?.kind === "policy-analysis") &&
        !countsByPhase.some((counts) => counts?.phaseId === phase.phaseId)
    );
    if (
      phases.some((phase) => phase?.phaseId === 0 && phase.kind === "passive-load") &&
      hasSparsePhase &&
      requests.some((request) => request?.phaseId === 0) &&
      mutations.some((mutation) => mutation?.phaseId === 0)
    ) {
      return entry;
    }
  }

  fail("committed corpus has no r2 consent report with phase counts, request labels, and snapshot changes");
}

/**
 * The oldest comparison in the manifest. Comparisons captured before order
 * randomization shipped (commit 5b28f16a, 2026-07-13) recorded no visit order,
 * and the corrections ledger pins some of them against retention, so the
 * oldest comparison stays one whose permalink must say the order was not
 * recorded.
 */
function findUnorderedComparisonSmokeReport(manifest) {
  let oldest = null;
  for (const entry of manifest.reports) {
    if (entry.reportType !== "comparison" || entry.comparisonType === "temporal") continue;
    if (!oldest || Date.parse(entry.scannedAt) < Date.parse(oldest.scannedAt)) oldest = entry;
  }
  if (!oldest || !(Date.parse(oldest.scannedAt) < Date.parse("2026-07-13T20:25:14Z"))) {
    fail("committed corpus has no comparison captured before order randomization shipped");
  }
  return oldest;
}

/** The compact summary's visit-order line, which must render exactly once. */
async function compactVisitOrderLine(page, label) {
  const line = page.locator(".report-page-summary .headline-visit-order");
  if (await line.count() !== 1) fail(`${label} does not state its visit order once in its compact summary`);
  return (await line.textContent()).replace(/\s+/g, " ").trim();
}

/**
 * Every findings card on the page's board, as a reader gets it: the level
 * label, the title, the lead, the evidence line, the limit, and the rest of
 * the card's text with the limit taken out (its links and its Look closer
 * view).
 *
 * A card prints its limit one of two ways. The report page's own board prints
 * the short limit: one sentence, which is the summary of a details element,
 * with the text behind it in the element directly after that details. The
 * sentence is read without the "Details" control, the last element of the
 * summary. The explorer prints the card's full string as one paragraph; that
 * reads as a sentence with nothing behind it.
 */
function readFindingCards(page, { withoutSiteHistory = false } = {}) {
  return page.evaluate((withoutSiteHistory) => [...document.querySelectorAll(".findings-board .finding-card")].map((card) => {
    const text = (selector) => card.querySelector(selector)?.textContent ?? null;
    const shortLimit = card.querySelector(".finding-limit");
    let limit;
    if (shortLimit) {
      const details = shortLimit.querySelector(":scope > details");
      const line = (details ? details.querySelector(":scope > summary") : shortLimit.querySelector(":scope > p"))?.cloneNode(true);
      if (details) line?.lastElementChild?.remove();
      const behind = details?.nextElementSibling;
      limit = {
        sentence: line?.textContent ?? null,
        // A details with no text after it reads as a missing limit, never as
        // a sentence with nothing behind it.
        behind: details
          ? behind?.id && behind.id === details.querySelector(":scope > summary")?.getAttribute("aria-controls")
            ? [...behind.querySelectorAll(":scope > p")].map((paragraph) => paragraph.textContent)
            : [null]
          : []
      };
    } else {
      limit = { sentence: text(".finding-lead + p"), behind: [] };
    }
    const rest = card.cloneNode(true);
    rest.querySelector(".finding-limit, .finding-lead + p")?.remove();
    // The cookie card's site-history view is offered only where a site history
    // exists to open: a permalink's board, never a homepage result's.
    if (withoutSiteHistory) rest.querySelector('.finding-look-closer[data-look-closer="cookie-history"]')?.remove();
    return {
      id: card.id,
      level: text(".finding-level"),
      title: text("h3"),
      lead: text(".finding-lead"),
      evidence: text(".finding-meta"),
      rest: rest.textContent,
      short: shortLimit !== null,
      limit
    };
  }), withoutSiteHistory);
}

/**
 * Whether a short limit and the text behind it say exactly what the card's
 * full string says, by the rules that made the limit (lib/finding-limits.ts):
 *   - nothing behind it: the line is the full string;
 *   - a sentence taken whole: the string's own sentence, once, with the
 *     string's other sentences behind it, unchanged and in order;
 *   - a sentence with its subject named: the same, for the sentence as the
 *     string holds it;
 *   - a sentence written for the limit: an approved one, with the full string
 *     behind it.
 */
function shortLimitStatesString(limit, fullString) {
  if (typeof limit.sentence !== "string" || typeof fullString !== "string" || fullString === "") return false;
  if (limit.behind.length === 0) return limit.sentence === fullString;
  if (wholeLimitHoldsString(fullString, limit)) return true;
  const named = Object.values(NAMED_FINDING_LIMITS).find((entry) => entry.sentence === limit.sentence);
  if (named) return wholeLimitHoldsString(fullString, { sentence: named.inString, behind: limit.behind });
  return Object.values(NEW_FINDING_LIMITS).includes(limit.sentence)
    && limit.behind.length === 1
    && limit.behind[0] === fullString;
}

/**
 * Two boards for one report must never disagree about a finding: the
 * permalink's, built on the server, and the homepage result's for the same
 * report file, built in the browser. The two used to print every card alike,
 * and the check compared each card's whole text. The report page prints a
 * card's short limit where another board may print the full string, so whole
 * text can differ by design, and the check compares what must still agree,
 * card by card and in order:
 * the level label, the title, the lead, the evidence line, the rest of the
 * card, and the limit. The limits agree when the short limit and the text
 * behind it say exactly what the explorer's full string says; two boards that
 * print a limit the same way must print the same limit.
 */
function assertFindingCardsAgree(summaryCards, explorerCards) {
  const disagree = (what) => fail(`two boards for one report disagree on their findings: ${what}`);
  if (summaryCards.length === 0) disagree("the summary printed no card");
  const ids = (cards) => JSON.stringify(cards.map((card) => card.id));
  if (ids(summaryCards) !== ids(explorerCards)) {
    disagree(`the summary's cards are ${ids(summaryCards)} and the explorer's are ${ids(explorerCards)}`);
  }
  summaryCards.forEach((summary, index) => {
    const explorer = explorerCards[index];
    for (const field of ["level", "title", "lead", "evidence", "rest"]) {
      if (typeof summary[field] !== "string" || summary[field] !== explorer[field]) {
        disagree(`${summary.id}, ${field}: ${JSON.stringify(summary[field])} against ${JSON.stringify(explorer[field])}`);
      }
    }
    const agree = summary.short === explorer.short
      ? typeof summary.limit.sentence === "string" && JSON.stringify(summary.limit) === JSON.stringify(explorer.limit)
      : summary.short
        ? shortLimitStatesString(summary.limit, explorer.limit.sentence)
        : shortLimitStatesString(explorer.limit, summary.limit.sentence);
    if (!agree) {
      disagree(`${summary.id}, limit: ${JSON.stringify(summary.limit)} against ${JSON.stringify(explorer.limit)}`);
    }
  });
}

/**
 * The homepage's board for a committed report file against that report's
 * permalink board (read here when `permalinkCards` is null), with the
 * cookie card's site-history view left out of both.
 */
async function assertHomeBoardAgrees(context, baseUrl, id, permalinkCards) {
  let cards = permalinkCards;
  if (cards === null) {
    const permalink = await context.newPage();
    await permalink.goto(`${baseUrl}/reports/${id}/`, { waitUntil: "networkidle" });
    cards = await readFindingCards(permalink, { withoutSiteHistory: true });
    await permalink.close();
  }
  const home = await context.newPage();
  await home.goto(`${baseUrl}/`, { waitUntil: "networkidle" });
  await uploadHomeReport(home, path.join(outDir, "reports", `${id}.json`));
  await home.waitForLoadState("networkidle");
  try {
    assertFindingCardsAgree(cards, await readFindingCards(home, { withoutSiteHistory: true }));
  } catch (error) {
    fail(`report ${id}: the permalink's board and the homepage's board for its file: ${error instanceof Error ? error.message : String(error)}`);
  }
  await home.close();
}

/**
 * The newest committed report whose permalink bottom line was chosen from the
 * committed corpus statistics (ranked, or not ranked), not one of the fixed
 * reference thresholds that reads no statistics.
 */
async function findStatisticsDependentReport(context, baseUrl, manifest) {
  const candidates = [...manifest.reports]
    .sort((a, b) => Date.parse(b.scannedAt) - Date.parse(a.scannedAt) || a.id.localeCompare(b.id))
    .slice(0, 6);
  const page = await context.newPage();
  try {
    for (const entry of candidates) {
      await page.goto(`${baseUrl}/reports/${entry.id}/`, { waitUntil: "domcontentloaded" });
      const bottom = (await readFindingCards(page)).find((card) => card.id === "finding-bottom-line");
      if (bottom && typeof bottom.limit.sentence === "string" && !/fixed reference thresholds/.test(bottom.limit.sentence)) return entry.id;
    }
  } finally {
    await page.close();
  }
  fail(`none of the ${candidates.length} newest committed reports has a bottom line that reads the corpus statistics`);
}

/**
 * Once the explorer opens, the summary stays and its visit-order line is no
 * longer shown: the comparison panel states the line instead, exactly once, in
 * the same words. Agreement is checked against the rendered summary, never a
 * restated expectation.
 */
async function assertVisitOrderMovedToPanel(page, compactLine, label) {
  // The report stays when the explorer opens, so the summary keeps its line in
  // the page and the explorer's sheet hides it (explorer.css): present, not
  // shown. Counting every line, as when the explorer replaced the summary,
  // would fail on a line that is correctly hidden; counting only shown lines
  // must then also require the panel's line to be shown, or a hidden panel
  // line would pass.
  if (await page.locator(".report-page-summary .headline-visit-order").count() !== 1) {
    fail(`${label}: the summary no longer holds its compact visit-order line once the explorer opened`);
  }
  if (await page.locator(".headline-visit-order:visible").count() !== 0) {
    fail(`${label} still shows its compact visit-order line after the explorer opened`);
  }
  const panelLines = (await page.locator(".comparison-runs > span:visible").allTextContents())
    .map((text) => text.replace(/\s+/g, " ").trim())
    .filter((text) => text === compactLine);
  if (panelLines.length !== 1) {
    fail(`${label}: the comparison panel does not show the compact visit-order line ${JSON.stringify(compactLine)} once`);
  }
}

function createStaticServer(headers) {
  return createServer(async (request, response) => {
    try {
      if (request.method !== "GET" && request.method !== "HEAD") {
        response.writeHead(405);
        response.end();
        return;
      }

      const filePath = await resolveStaticPath(request.url || "/");
      const bytes = request.method === "HEAD" ? null : await readFile(filePath);
      response.writeHead(200, { ...headers, "content-type": contentType(filePath) });
      response.end(bytes);
    } catch {
      response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      response.end("Not found");
    }
  });
}

async function resolveStaticPath(url) {
  const parsed = new URL(url, "http://127.0.0.1");
  let pathname = decodeURIComponent(parsed.pathname);
  if (basePath && pathname.startsWith(`${basePath}/`)) {
    pathname = pathname.slice(basePath.length);
  } else if (basePath && pathname === basePath) {
    pathname = "/";
  } else if (basePath) {
    throw new Error("request outside base path");
  }

  const normalized = path.normalize(pathname).replace(/^(\.\.(\/|\\|$))+/, "");
  const candidate = path.join(outDir, normalized);
  if (!isInside(candidate, outDir)) throw new Error("path traversal");

  try {
    const stats = await stat(candidate);
    if (stats.isFile()) return candidate;
    if (stats.isDirectory()) return path.join(candidate, "index.html");
  } catch {
    if (!path.extname(candidate)) return path.join(candidate, "index.html");
  }

  return candidate;
}

function isInside(childPath, parentPath) {
  const relative = path.relative(parentPath, childPath);
  return relative === "" || Boolean(relative && !relative.startsWith("..") && !path.isAbsolute(relative));
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
}

async function expectText(locator, expected) {
  const text = await locator.textContent();
  if (!text || !text.includes(expected)) {
    const excerpt = text && text.length > 1_000 ? `${text.slice(0, 500)} ... ${text.slice(-500)}` : (text ?? "");
    fail(`expected text "${expected}" was not found in ${JSON.stringify(excerpt)}`);
  }
}

async function assertPrintedComparisonVisit(page) {
  const options = page.locator(".arm-switcher .arm-option");
  if (await options.count() !== 2) fail("expected two visits in the expanded comparison");
  const original = page.locator('.arm-switcher .arm-option[aria-pressed="true"]');
  const previous = await original.innerText();
  for (const arm of ["baseline", "variant"]) {
    const option = options.nth(arm === "baseline" ? 0 : 1);
    const name = (await option.textContent()).trim();
    await option.click();
    const notice = page.locator(`[data-evidence-arm="${arm}"] > [data-printed-visit="${arm}"]`);
    await notice.waitFor({ state: "attached", timeout: 5000 });
    if (await notice.isVisible()) fail("print-only visit label leaked onto the screen");
    await page.emulateMedia({ media: "print" });
    try {
      await notice.waitFor({ state: "visible", timeout: 5000 });
      await expectText(notice, `The tables below show the ${name} visit.`);
      await expectText(notice, "The other visit’s tables are omitted");
      if (await page.locator(".arm-switcher").isVisible()) fail("printed visit switcher should be hidden");
    } finally {
      await page.emulateMedia({ media: "screen" });
    }
  }
  await options.filter({ hasText: previous }).click();
  pass("browser printing names the selected comparison visit and discloses the omitted tables");
}

async function assertReportGeometry(page, label) {
  const fault = await page.evaluate(async () => {
    await document.fonts.ready;
    for (const selector of [".a-dest .a-marks", ".report-visit-limits", ".a-rec h1"]) {
      const elements = document.querySelectorAll(selector);
      if (!elements.length) return `missing ${selector}`;
      for (const element of elements) {
        const rect = element.getBoundingClientRect();
        if (!element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || !rect.width || !rect.height) {
          return `hidden ${selector}`;
        }
      }
    }
    const heading = document.querySelector(".a-rec h1");
    const column = heading.closest("dd").getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(heading);
    const text = range.getBoundingClientRect();
    if (text.left < column.left - 1 || text.right > column.right + 1 || text.bottom > column.bottom + 1) {
      return "site name outside its column";
    }
    // The selected long name fits on one desktop line. Wrapping is expected on narrow screens.
    if (window.innerWidth >= 1200 && heading.clientHeight > parseFloat(getComputedStyle(heading).lineHeight) + 1) {
      return "site name wraps on desktop";
    }
    return null;
  });
  if (fault) fail(`${label}: ${fault}`);
}

async function assertPrimaryLandmarks(page, label) {
  const counts = {
    banner: await page.getByRole("banner").count(),
    main: await page.getByRole("main").count(),
    contentinfo: await page.getByRole("contentinfo").count()
  };
  if (counts.banner !== 1 || counts.main !== 1 || counts.contentinfo !== 1) {
    fail(`${label} landmark count is ${JSON.stringify(counts)}, expected one banner, main, and contentinfo`);
  }
}

async function assertNoSeriousAxeViolations(page, label) {
  // Some engines classify these as manual review even when the element
  // has no role that accepts a name. Check the rendered markup directly.
  const unsupported = page.locator(":is(div, span, b, strong):not([role]):is([aria-label], [aria-labelledby])");
  if (await unsupported.count()) fail(`${label} names a generic or emphasis element without a supporting role`);
  const result = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"])
    .analyze();
  const violations = result.violations.filter(
    (violation) => violation.impact === "critical" || violation.impact === "serious"
  );
  if (violations.length > 0) {
    const summary = violations
      .map(
        (violation) =>
          `${violation.id} (${violation.impact}): ${violation.nodes
            .slice(0, 4)
            .map((node) => node.target.join(" "))
            .join(", ")}`
      )
      .join("; ");
    fail(`${label} has serious axe violations: ${summary}`);
  }
  pass(`${label} has no serious axe violations`);
}

async function openHomepageTools(page) {
  const disclosure = page.locator("details.homepage-tools-disclosure");
  if ((await disclosure.count()) !== 1) fail("static home is missing its saved-report tools disclosure");
  if (!(await disclosure.evaluate((element) => element.open))) {
    await disclosure.locator("summary").click();
  }
}

async function assertFileToolsFallback(page) {
  const tools = page.locator("details.homepage-tools-disclosure[open]");
  const directory = tools.getByRole("link", { name: "browse saved visits" });
  if (await page.locator('input[type="file"]:enabled').count() || await tools.locator("button:enabled").count() ||
      !await tools.getByText(/require JavaScript/).isVisible() || !await directory.isVisible() ||
      await directory.getAttribute("href") !== `${basePath}/directory/`) {
    fail("a file chosen before the reader is ready is ignored. Offer the directory until the controls work");
  }
}

async function openFileToolsBeforeScripts(page, baseUrl) {
  const scripts = "**/_next/**/*.js*";
  const gate = Promise.withResolvers();
  const hold = async route => {
    await gate.promise;
    await route.fallback();
  };
  await page.route(scripts, hold);
  try {
    await page.goto(`${baseUrl}/`, { waitUntil: "commit" });
    await page.locator("#report-tools").press("Enter");
    await assertFileToolsFallback(page);
    gate.resolve();
    await page.waitForLoadState("load");
  } finally {
    gate.resolve();
    await page.unroute(scripts, hold);
  }
  const tools = page.locator("details.homepage-tools-disclosure[open]");
  await tools.locator("label.file-button").first().waitFor();
  if (await tools.locator('input[type="file"]:enabled').count() !== 2 ||
      !await tools.getByRole("button", { name: "Load saved-report tools" }).isEnabled()) {
    fail("the open file tools must become usable without closing and reopening the panel");
  }
  pass("file tools offer the directory until scripts run and accept input in the same open panel");
}

async function loadStaticArchive(page) {
  await openHomepageTools(page);
  const loadButton = page.getByRole("button", { name: "Load saved-report tools", exact: true });
  if ((await loadButton.count()) === 1) await loadButton.click();
  await page.waitForSelector(".static-gallery, .static-gallery-empty", { timeout: 10_000 });
}

async function expectCardCount(page, expected) {
  const actual = await page.locator(".static-report-card").count();
  if (actual !== expected) fail(`expected ${expected} visible report cards, got ${actual}`);
}

async function expectRequestRowCount(page, expected) {
  const actual = await page.locator(".request-table tbody tr").count();
  if (actual !== expected) fail(`expected ${expected} request rows, got ${actual}`);
}

/**
 * Every findings card's Look closer view in the export, read from the markup a
 * reader gets before any script runs (lib/finding-look-closer.ts). A view sits
 * inside a card, at most one per card and none on the bottom line, which
 * summarizes the cards. Its link is never the single-report fixture's pinned
 * `#evidence=requests&signal=third-party` link, and it lands: an evidence hash
 * opens the request log at a filter with no sanitizer token in it, a card link
 * names exactly one card on the page, and the cookie card's history link names
 * a generated site history page that has its report table. Returns how many
 * cards offer each view.
 */
async function assertLookCloserMarkup(manifest) {
  const counts = new Map();
  for (const report of manifest.reports) {
    const reportPage = await readFile(path.join(outDir, "reports", report.id, "index.html"), "utf8");
    const cards = [...reportPage.matchAll(/<article class="finding-card [^"]*" id="(finding-[a-z0-9-]+)">([\s\S]*?)<\/article>/g)];
    const inCards = cards.reduce((total, [, , body]) => total + body.split('class="finding-look-closer"').length - 1, 0);
    if (reportPage.split('class="finding-look-closer"').length - 1 !== inCards) {
      fail(`report ${report.id} renders a Look closer view outside a findings card`);
    }
    // A new visit is for fresh results only: a committed report, its
    // permalink and its explorer alike, never offers one, and no committed
    // page links the scan form with a mode.
    if (reportPage.includes('data-look-closer="blocker-comparison"') || /href="[^"]*#scan\?[^"]*mode=/.test(reportPage)) {
      fail(`committed report ${report.id} offers a new visit`);
    }
    // The link back to an earlier result lives on the homepage's connected
    // result alone, never on a report page.
    if (reportPage.includes('class="earlier-result-note"')) fail(`committed report ${report.id} links back to an earlier result`);
    for (const [, cardId, body] of cards) {
      const views = [...body.matchAll(/<div class="finding-look-closer" data-look-closer="([a-z-]+)">([\s\S]*?)<\/div>/g)];
      if (views.length === 0) continue;
      if (views.length > 1) fail(`report ${report.id} card ${cardId} offers ${views.length} Look closer views`);
      if (cardId === "finding-bottom-line" || cardId === "finding-public-correction") {
        fail(`report ${report.id} offers a Look closer view on ${cardId}`);
      }
      const [, variant, view] = views[0];
      const href = view.match(/<a class="finding-look-closer-link" href="([^"]*)"/)?.[1]?.replaceAll("&amp;", "&");
      if (!href) fail(`report ${report.id} card ${cardId} offers a Look closer view with no link`);
      if (/\{(?:label|seg|n|invalid-host|invalid-url)\}|%7B|\[redacted|%5B/i.test(href)) {
        fail(`report ${report.id} card ${cardId} links a sanitizer token: ${href}`);
      }
      if (href === "#evidence=requests&signal=third-party") {
        fail(`report ${report.id} card ${cardId} reuses the single-report fixture's pinned evidence link`);
      }
      if (href.startsWith("#evidence=")) {
        const target = new URLSearchParams(href.slice(1));
        const arm = target.get("arm");
        const signal = target.get("signal");
        if (
          target.get("evidence") !== "requests" ||
          (arm !== null && arm !== "baseline" && arm !== "variant") ||
          (signal !== null && signal !== "known-service") ||
          (signal === null && !target.get("query"))
        ) {
          fail(`report ${report.id} card ${cardId} links an evidence view that does not filter the request log: ${href}`);
        }
      } else if (href.startsWith("#")) {
        if (reportPage.split(`id="${href.slice(1)}"`).length !== 2) {
          fail(`report ${report.id} card ${cardId} links ${href}, which is not exactly one card`);
        }
      } else {
        const prefix = `${basePath}/sites/`;
        if (cardId !== "finding-third-party-cookies" || !href.startsWith(prefix) || !href.endsWith("/#history")) {
          fail(`report ${report.id} card ${cardId} links a page that is not its site history: ${href}`);
        }
        const site = decodeURIComponent(href.slice(prefix.length, -"/#history".length));
        const history = await readFile(path.join(outDir, "sites", site, "index.html"), "utf8").catch(() => "");
        if (!history.includes('id="history"')) fail(`report ${report.id} links ${href}, which has no report table`);
      }
      counts.set(variant, (counts.get(variant) ?? 0) + 1);
    }
  }
  if (counts.size === 0) fail("no exported findings card offers a Look closer view");
  return counts;
}

/**
 * A section anchor only the evidence explorer renders (lib/report-section-ids.ts)
 * must land on its section when it arrives cold, on reload and on back: the
 * explorer mounts on request, so before the fix the page showed the summary
 * with nothing open and no scroll. Checked by where the section is on screen,
 * not by whether the explorer exists.
 */
async function assertSectionLinksLand(context, baseUrl, manifest) {
  const report = manifest.reports[0];
  const page = await context.newPage();
  const onScreen = async (section, how) => {
    try {
      await page.waitForFunction((id) => {
        const top = document.getElementById(id)?.getBoundingClientRect().top;
        return top !== undefined && top >= 0 && top < window.innerHeight;
      }, section, { timeout: 10_000 });
    } catch {
      fail(`report ${report.id}: #${section} did not land on its section ${how}`);
    }
  };
  try {
    for (const section of ["request-evidence", "cookies", "conditions"]) {
      const url = `${baseUrl}/reports/${report.id}/#${section}`;
      await page.goto(url, { waitUntil: "networkidle" });
      await page.locator(".report-focus-target").waitFor();
      await onScreen(section, "on a cold load");
      await page.reload({ waitUntil: "networkidle" });
      await page.locator(".report-focus-target").waitFor();
      await onScreen(section, "on reload");
      await page.goto(`${baseUrl}/`, { waitUntil: "networkidle" });
      await page.goBack({ waitUntil: "networkidle" });
      await page.locator(".report-focus-target").waitFor();
      await onScreen(section, "on back");
    }
  } finally {
    await page.close();
  }
}

/**
 * Two Look closer views followed in a real browser, on reports chosen at run
 * time because retention moves the corpus. A consent-banner view opens the
 * explorer from the permalink at the request log's Catalog matches chip, with
 * rows, on screen. A cookie card's history view is the same in the explorer as
 * on the permalink, which only a history target handed to the explorer by the
 * server can make it, points where the report's own "View site history" does,
 * and lands on that page's report table with the table on screen.
 */
async function assertLookCloserViewsLand(context, baseUrl, manifest) {
  const firstOffering = async (variant) => {
    for (const report of manifest.reports) {
      const reportPage = await readFile(path.join(outDir, "reports", report.id, "index.html"), "utf8");
      if (reportPage.includes(`data-look-closer="${variant}"`)) return report;
    }
    fail(`no exported report offers a ${variant} Look closer view to follow`);
  };
  const onScreen = async (page, selector, message) => {
    try {
      await page.waitForFunction((css) => {
        const top = document.querySelector(css)?.getBoundingClientRect().top;
        return top !== undefined && top >= 0 && top < window.innerHeight;
      }, selector, { timeout: 10_000 });
    } catch {
      fail(message);
    }
  };

  const page = await context.newPage();
  try {
    const consent = await firstOffering("consent-banner-catalog-matches");
    await page.goto(`${baseUrl}/reports/${consent.id}/`, { waitUntil: "networkidle" });
    const consentView = page.locator("#finding-consent-banner .finding-look-closer-link");
    const consentHref = await consentView.getAttribute("href");
    if (!(await consentView.getAttribute("aria-label"))?.startsWith("Show catalog-matched requests for ")) {
      fail(`report ${consent.id}: the consent-banner view's name does not say its action and its card`);
    }
    await consentView.click();
    await page.locator(".report-focus-target").waitFor();
    if (new URL(page.url()).hash !== consentHref) fail(`report ${consent.id}: the consent-banner view lost its destination`);
    const arm = new URLSearchParams(consentHref.slice(1)).get("arm");
    await waitForEvidenceState(
      page,
      { open: true, chip: "Catalog matches", query: "", ...(arm ? { arm: arm === "variant" ? 1 : 0 } : {}) },
      `report ${consent.id}: the consent-banner view did not open the request log at its catalog matches`
    );
    if ((await page.locator(".request-table tbody tr").count()) === 0) {
      fail(`report ${consent.id}: the consent-banner view opened a request log with no row`);
    }
    await onScreen(page, "details.data-section .request-log-tools", `report ${consent.id}: the request log the view opened is not on screen`);

    const cookies = await firstOffering("cookie-history");
    await page.goto(`${baseUrl}/reports/${cookies.id}/`, { waitUntil: "networkidle" });
    const card = page.locator("#finding-third-party-cookies");
    const cookieCard = async () => (await readFindingCards(page)).find((found) => found.id === "finding-third-party-cookies");
    const summaryCard = await cookieCard();
    if (!summaryCard) fail(`report ${cookies.id}: the permalink's board has no cookie card`);
    const historyHref = await card.locator(".finding-look-closer-link").getAttribute("href");
    const siteHistoryHref = await page.locator(".report-identity-actions").getByRole("link", { name: "View site history" }).getAttribute("href");
    if (historyHref !== `${siteHistoryHref}#history`) {
      fail(`report ${cookies.id}: the history view links ${historyHref}, not the report's own site history ${siteHistoryHref}`);
    }
    await page.getByRole("button", { name: "Explore full evidence" }).click();
    await page.locator(".report-focus-target .report-header").waitFor();
    // The page keeps its one board once the explorer is open, so the card is
    // still the permalink's card: the same fields and the same view.
    try {
      await page.waitForFunction(
        () => document.querySelectorAll(".findings-board").length === 1 && document.querySelectorAll("#finding-third-party-cookies").length === 1,
        null,
        { timeout: 10_000 }
      );
      const explorerCard = await cookieCard();
      if (!explorerCard) throw new Error("the explorer's board has no cookie card");
      assertFindingCardsAgree([summaryCard], [explorerCard]);
    } catch (error) {
      fail(`report ${cookies.id}: the explorer's cookie card does not offer the history view the permalink's did (${error instanceof Error ? error.message : String(error)})`);
    }
    if ((await card.locator(".finding-look-closer-link").getAttribute("href")) !== historyHref) {
      fail(`report ${cookies.id}: the explorer's history view links somewhere else`);
    }
    await card.locator(".finding-look-closer-link").click();
    const expected = new URL(historyHref, `${baseUrl}/`);
    try {
      await page.waitForURL((url) => url.pathname === expected.pathname && url.hash === "#history", { timeout: 10_000 });
    } catch {
      fail(`report ${cookies.id}: the history view did not land on ${expected.pathname}#history`);
    }
    await onScreen(page, "#history", `report ${cookies.id}: the site's report table is not on screen after the history view`);
    await expectText(page.locator("#history"), "Third-party cookies");
  } finally {
    await page.close();
  }
}

const scanPhoneViewports = [{ width: 320, height: 900 }, { width: 390, height: 844 }];

async function assertChallengeBeforeConfirmation(context, baseUrl) {
  // Isolate this focus-changing journey from the initial Tab-order check.
  const page = await context.newPage();
  try {
    await page.goto(`${baseUrl}/`, { waitUntil: "networkidle" });
    if (await page.locator(".turnstile-row, #run-mode-consent-description").count()) {
      fail("lookup loaded the browser challenge or offered automatic consent");
    }
    await page.locator("#url").fill("unlisted.example");
    await page.locator("#url").press("Enter");
    await page.locator("#visit-heading:focus").waitFor({ timeout: 10_000 });
    if (await page.locator(".scan-disclosure").count()) fail("the general disclosure repeats the visit plan");
    const check = page.locator("#scan-check-note");
    if (await page.locator(".turnstile-row").count()) {
      await expectText(check, "Complete the browser check above to enable scanning.");
      if (!(await check.isVisible()) || !(await page.locator("#url").getAttribute("aria-describedby"))?.split(/\s+/).includes("scan-check-note")) {
        fail("the required browser check must be visible and describe the address field");
      }
    } else {
      if (challengeRequired(liveScanApiBase)) fail("The production visit confirmation is missing its required browser challenge.");
      await expectText(page.locator(".scan-panel [role=alert]"), "The required browser check is unavailable on this page.");
    }
    for (const viewport of scanPhoneViewports) {
      await page.setViewportSize(viewport);
      await assertVisitActions(page.getByRole("region", { name: "Review your visit" }));
      await assertNoHorizontalOverflow(page, "visit review at " + viewport.width + "px");
    }
    if (await page.getByRole("button", { name: "Start 1 visit", exact: true }).isEnabled()) fail("browser check not enforced");
    await page.getByRole("button", { name: "Back to address" }).click();
    await page.locator("#url:focus").waitFor({ timeout: 10_000 });
    await page.locator(".scan-disclosure").waitFor({ state: "visible", timeout: 5_000 });
    await page.locator("#url").fill("");
    const theme = page.getByRole("button", { name: /Switch (?:to (?:light|dark) )?colour theme/ });
    for (let step = 0; step < 10; step++) {
      await page.keyboard.press("Shift+Tab");
      if (await theme.evaluate(button => button.matches(":focus-visible"))) return;
    }
    fail("the theme control cannot be reached from the address after closing the visit plan");
  } finally {
    await page.close();
  }
}

async function assertScanNotice(page, { days = null, comparison = false, known = false } = {}) {
  const panel = page.locator(".scan-panel");
  const notice = panel.locator("#scan-share-line");
  if ((await notice.count()) !== 1 || !(await notice.isVisible()) ||
      (await panel.locator("#mode-link-share-line").count()) !== 0) fail("missing local lookup disclosure");
  const submit = panel.locator('button[type="submit"]');
  await expectText(notice, (await submit.innerText()).includes("Read") ? "without visiting" : "Lookup stays on this page");
  if (days !== null) {
    await submit.click();
    const review = panel.getByRole("region", { name: "Review your visit" });
    await expectText(review, `Anyone with the link can read the unlisted report. The link expires after ${days} days.`);
    await expectText(review, comparison ? "2 isolated visits" : "One visit");
    await review.getByRole("button", { name: "Back to address" }).click();
  }
  const inputIds = (await panel.locator("#url").getAttribute("aria-describedby"))?.split(/\s+/);
  const submitIds = await panel.locator('button[type="submit"]').getAttribute("aria-describedby");
  if (!inputIds?.includes("scan-share-line") ||
      submitIds !== (known ? "scan-share-line known-evidence-difference" : "scan-share-line")) {
    fail(`the field or submit control lost its description: ${inputIds} / ${submitIds}`);
  }
  const hint = panel.locator(".run-mode-row > .run-mode-hint");
  if (!(await hint.isVisible()) || (await hint.getAttribute("aria-live")) !== "polite") {
    fail("the selected run mode needs a visible, politely announced visit count");
  }
  await expectText(hint, comparison ? "Two visits:" : "One controlled visit.");
  if (known) await expectText(panel.locator("#known-evidence-difference"), `A new check runs ${comparison ? "two visits" : "one visit"}.`);
}

async function assertPhoneScanForm(page, { known = false, scriptsEnabled = true } = {}) {
  for (const viewport of scanPhoneViewports) {
    await page.setViewportSize(viewport);
    await assertNoHorizontalOverflow(page, `scan form at ${viewport.width}px`, { scriptsEnabled });
    await assertMinimumTargetSize(page.locator(".run-mode-control button"), 44, "phone run-mode controls");
    const layout = await page.locator(".scan-panel").evaluate((form) => {
      const rect = (selector) => form.querySelector(selector)?.getBoundingClientRect();
      return {
        field: rect(".url-row")?.bottom,
        notice: rect("#scan-share-line")?.top,
        noticeEnd: rect("#scan-share-line")?.bottom,
        modes: rect(".run-mode-row")?.top,
        modesEnd: rect(".run-mode-row")?.bottom,
        note: rect(".known-evidence")?.top,
        readEnd: rect(".known-evidence")?.bottom,
        options: rect(".options-disclosure")?.top,
        optionsEnd: rect(".options-disclosure")?.bottom,
        examples: rect(".scan-examples")?.top,
        examplesEnd: rect(".scan-examples")?.bottom,
        disclosure: rect(".scan-disclosure")?.top,
        viewport: window.innerHeight
      };
    });
    if (!(layout.field > 0 && layout.notice >= layout.field && layout.noticeEnd > layout.notice &&
          layout.modes >= layout.noticeEnd && layout.modesEnd > layout.modes && layout.modesEnd <= layout.viewport &&
          (known
            ? layout.note >= layout.noticeEnd && layout.readEnd > layout.note && layout.readEnd <= layout.viewport &&
              layout.modes >= layout.readEnd && layout.options >= layout.modesEnd && layout.examples === undefined && layout.disclosure >= layout.optionsEnd
            : layout.options >= layout.modesEnd && layout.examples >= layout.optionsEnd && layout.disclosure >= layout.examplesEnd)) ||
        !(await page.locator(".scan-panel .scan-disclosure").isVisible())) {
      fail(`scan form order or first-screen placement at ${viewport.width}px: ${JSON.stringify(layout)}`);
    }
  }
}

async function assertPublishedSummary(scope, row) {
  const link = scope.getByRole("link", { name: /summary \(Markdown\)$/ });
  const expected = `${basePath}/v3/summaries/${row.reportId}/report.md`;
  if (await link.count() !== 1 || !await link.isVisible() || await link.getAttribute("href") !== expected) {
    fail(`missing or mismatched static evidence summary for ${row.reportId}`);
  }
}

// A typed site leads with its newest evidence. The stubbed browser check
// never issues a token, so the report must work with submission disabled.
async function assertKnownSiteLeadsWithItsReport(browser, baseUrl, manifest, publishedRows, publishedHref) {
  // Both inventories are newest first. Use the first report per site in each.
  const currentBySite = new Map();
  for (const report of publishedRows) {
    const site = staticProfileKey(report.canonicalDomain);
    if (site && !currentBySite.has(site)) currentBySite.set(site, report);
  }
  const archiveBySite = new Map();
  for (const report of manifest.reports) {
    const site = staticProfileKey(report.domain);
    if (site && !archiveBySite.has(site)) archiveBySite.set(site, report);
  }
  // Exercise an exact page match before testing a same-site query and a different path.
  const newest = [...archiveBySite.values()].find((row) =>
    !currentBySite.has(staticProfileKey(row.domain)) && /^https:\/\/[^/?#{}]+\/$/.test(row.requestedUrl));
  const shared = [...archiveBySite.keys()].find((site) => currentBySite.get(site)?.scannedAt > archiveBySite.get(site).scannedAt);
  const currentOnly = [...currentBySite.keys()].find((site) => !archiveBySite.has(site));
  if (!newest || !shared) fail("known-site smoke requires archive-only and updated sites");
  if (!currentOnly) console.log("SKIP current-only browser suggestion (all published sites have archived reports)");
  const key = staticProfileKey(newest.domain);
  if (!key) fail(`cannot derive a site key from ${newest.domain}`);
  const context = await browser.newContext({ viewport: scanPhoneViewports[0] });
  await installScannerFixture(context);
  const page = await context.newPage();
  const field = page.locator("#url");
  const note = page.locator(".scan-panel .known-evidence");
  const submit = page.locator('.scan-panel button[type="submit"]');
  const readLink = note.locator("p a").first();
  const posts = [];
  page.on("request", request => { if (request.method() === "POST") posts.push(request.url()); });
  const difference = note.locator("#known-evidence-difference");
  const date = (value) => new Date(value).toLocaleDateString("en-US", {
    month: "short", day: "numeric", year: "numeric", timeZone: "UTC"
  });
  const assertHistory = async (href) => {
    const history = note.getByRole("link", { name: /^(?:View|Open) history$/ });
    if (!(await history.isVisible()) || (await history.getAttribute("href")) !== href) {
      fail(`the known-site note does not offer the site's own history at ${href}`);
    }
  };
  const submitState = () =>
    submit.evaluate((button) => ({
      text: button.textContent.trim(),
      primary: button.classList.contains("primary-button"),
      secondary: button.classList.contains("secondary-button"),
      disabled: button.disabled,
      describedBy: button.getAttribute("aria-describedby")
    }));
  try {
    await page.goto(`${baseUrl}/`, { waitUntil: "networkidle" });
    await page.locator(".run-mode-checking").waitFor({ state: "detached" });
    if ((await submit.count()) !== 1) fail("the scan form does not have exactly one submit control");

    // An address with no evidence changes nothing.
    await field.fill("unlisted.example");
    if ((await note.count()) !== 0 || (await page.locator(".scan-panel .scan-examples").count()) !== 1) {
      fail("an address with no evidence lost the completed investigations or gained a known-site note");
    }
    const unknown = await submitState();
    if (unknown.text !== "Plan visit" || !unknown.primary || unknown.describedBy !== "scan-share-line") {
      fail(`an address with no evidence changed the submit button: ${JSON.stringify(unknown)}`);
    }
    await assertScanNotice(page);

    // Read the exact public destinations without navigating to the live scanner.
    for (const site of [shared, currentOnly].filter(Boolean)) {
      const current = currentBySite.get(site);
      const archive = archiveBySite.get(site);
      await field.fill(site);
      await note.waitFor();
      const latestHref = publishedHref(current);
      if ((await readLink.getAttribute("href")) !== latestHref ||
          (await note.getByRole("link").first().getAttribute("href")) !== latestHref ||
          !(await submitState()).primary) {
        fail(`the known-site note for ${site} must lead with ${latestHref}`);
      }
      await expectText(note, date(current.scannedAt));
      await assertPublishedSummary(note, current);
      await assertScanNotice(page, { known: true });
      const archivedLink = note.getByRole("link", { name: /^Archived report from / });
      if (archive) {
        await expectText(archivedLink, `Archived report from ${date(archive.scannedAt)}`);
        if ((await archivedLink.getAttribute("href")) !== `${basePath}/reports/${archive.id}/` ||
            await archivedLink.evaluate((link) => link.classList.contains("primary-button"))) {
          fail(`the earlier report for ${site} must remain available as a secondary action`);
        }
        await assertHistory(`${basePath}/sites/${encodeURIComponent(site)}/`);
      } else {
        if ((await archivedLink.count()) !== 0) fail(`${site} has no archive report`);
        await assertHistory(`${liveScanApiBase}/v3/sites/${encodeURIComponent(current.canonicalDomain)}`);
      }
      await field.fill(`https://${site}/unmeasured-path`);
      await expectText(note, "Same site, different or unconfirmed page");
      await expectText(readLink, current.finalUrl);
      if ((await note.textContent()).includes("unmeasured-path")) fail("a current report claimed the typed path");
    }

    // The archive-only site, typed bare.
    await field.fill(newest.requestedUrl);
    await note.waitFor();
    const announcement = page.getByRole("status").filter({ hasText: "A saved report" });
    await expectText(announcement, "A saved report matches this page.");
    if (await note.getAttribute("role") === "status") fail("the whole evidence block must not be announced while typing");
    const readHref = await readLink.getAttribute("href");
    if (readHref !== `${basePath}/reports/${newest.id}/`) fail(`the read link does not open ${key}'s newest report: ${readHref}`);
    await expectText(note, date(newest.scannedAt));
    await assertHistory(`${basePath}/sites/${encodeURIComponent(key)}/`);
    const typed = await submitState();
    if (typed.text !== "Read report" || !typed.primary || typed.disabled) {
      fail(`a typed site must offer reading even before the browser check: ${JSON.stringify(typed)}`);
    }
    await note.getByRole("button", { name: "Plan a new visit" }).click();
    await page.locator("#visit-heading:focus").waitFor({ timeout: 10_000 });
    if (await page.getByRole("button", { name: "Start 1 visit", exact: true }).isEnabled()) fail("scan gate bypassed");
    await page.getByRole("button", { name: "Back to address" }).click();
    await page.locator("#url:focus").waitFor({ timeout: 10_000 });
    await assertScanNotice(page, { known: true });
    await expectText(note, newest.headline);
    await expectText(difference, "A live rescan creates a temporary, unlisted report. It does not join this site’s published history");
    await assertPhoneScanForm(page, { known: true });
    await assertNoSeriousAxeViolations(page, "known-site note in light theme");
    await page.getByRole("button", { name: /Switch (?:to (?:light|dark) )?colour theme/ }).click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
    await assertNoSeriousAxeViolations(page, "known-site note in dark theme");
    pass("a known site leads with its newest report and a separate action reviews the scan");

    // A stripped parameter can distinguish routes on the same path.
    await field.fill(newest.requestedUrl + "?view=private-smoke-value");
    await expectText(note, "Same site, different or unconfirmed page");
    if ((await note.innerText()).includes("private-smoke-value")) fail("a lookup repeated the private parameter");
    await expectText(announcement, "A saved report is available for this site.");
    if ((await announcement.textContent()).includes("private-smoke-value")) fail("the status repeated the private parameter");

    // A deep path names the report's page, never the typed one, and typing on
    // within that path changes nothing the status region reports.
    await field.fill(`${newest.requestedUrl.replace(/\/+$/, "")}/gap-eight-deep-path`);
    await expectText(note, "Same site, different or unconfirmed page");
    if (!newest.requestedUrl.includes("{")) await expectText(readLink, newest.requestedUrl);
    const settled = (await note.textContent()) ?? "";
    if (settled.includes("gap-eight")) fail("the note presents the evidence as the typed page's");
    await field.pressSequentially("/and-on");
    if ((await note.textContent()) !== settled) fail("the known-site note changed on keystrokes that changed nothing it reports");
    await expectText(announcement, "A saved report is available for this site.");
    pass("a deep path names the page the evidence is for, not the typed page");

    // Selecting a comparison changes the proposed visit count, never the read action.
    await page.getByRole("button", { name: "GPC diff", exact: true }).click();
    const compared = await submitState();
    if (compared.text !== "Read report" || !compared.primary || compared.disabled) {
      fail(`a comparison replaced the read action: ${JSON.stringify(compared)}`);
    }
    await assertScanNotice(page, { known: true, comparison: true });
    await page.getByRole("button", { name: "Single", exact: true }).click();

    // The read link works while the browser check still holds the button.
    await field.fill(key);
    if ((await submitState()).disabled) fail("lookup was gated on a scanner challenge");
    await Promise.all([
      page.waitForURL((url) => url.pathname.endsWith(`/reports/${newest.id}/`)),
      field.press("Enter")
    ]);
    if (posts.length) fail("a local lookup or preview submitted a request");
    await expectText(page.locator("h1"), newest.domain);
    pass("Enter opens the saved report without starting a scan or a browser check");

    // An arrival from the site's own "Scan this site again" link keeps the
    // usual primary button beside the note; the first edit hands it back.
    const prefilled = `https://${key}/`;
    await page.goto(`${baseUrl}/#scan?url=${encodeURIComponent(prefilled)}`, { waitUntil: "networkidle" });
    try {
      await page.waitForFunction((value) => document.getElementById("url")?.value === value, prefilled, { timeout: 10_000 });
    } catch {
      fail("a scan-again link did not fill the URL field");
    }
    await note.waitFor();
    const arrival = await submitState();
    if (arrival.text !== "Plan visit" || !arrival.primary) fail(`a scan-again arrival lost the usual button: ${JSON.stringify(arrival)}`);
    if ((await readLink.getAttribute("href")) !== readHref) fail("the arrival lost the saved report");
    await field.fill(`${prefilled}gap-eight`);
    if ((await submitState()).text !== "Read report") fail("editing a scan-again arrival does not restore local lookup");
    pass("a scan-again arrival keeps the plan action with the saved page until the field is edited");
  } finally {
    await context.close();
  }
}

/**
 * Test-only scanner health for one context, optionally held until the check
 * releases it, with every other scanner request aborted and recorded: a scan
 * POST, had one been sent, is listed. The browser check is the same stub as
 * installScannerFixture's, and these healths require none, so the submit
 * button is enabled once health answers and only a press could submit.
 */
async function routeScannerHealth(context, health, { held = false } = {}) {
  if (!liveScanApiBase) fail("scanner UI fixture requires the production scan API build setting");
  let release = () => {};
  const answered = held ? new Promise((resolve) => { release = resolve; }) : Promise.resolve();
  const sent = [];
  await context.route(`${liveScanApiBase}/**`, async (route) => {
    const request = route.request();
    if (request.method() !== "GET" || new URL(request.url()).pathname !== "/api/health") {
      sent.push(`${request.method()} ${new URL(request.url()).pathname}`);
      return route.abort();
    }
    await answered;
    return route.fulfill({ status: 200, contentType: "application/json",
      headers: { "access-control-allow-origin": "*" }, body: JSON.stringify(health) });
  });
  await context.route("https://challenges.cloudflare.com/**", (route) => route.fulfill({
    contentType: "application/javascript", body: "window.turnstile={render:()=>0,remove:()=>{},reset:()=>{}};"
  }));
  return { sent, release };
}

/**
 * A scan link may ask for a comparison (`#scan?url=...&mode=shields`, what a
 * fresh result's "Compare with blocking on" mints). The form keeps the URL,
 * holds the mode while the scanner's health is pending, then selects Blocker
 * if health offers it, or keeps Single beside the run control's unavailable
 * note if not. The permission notice is always visible. Only health can
 * supply a lifetime, and only a selected comparison should count two visits.
 * An unknown mode refuses the whole link. No link can start a scan.
 */
async function assertModeLinkWaitsForHealth(browser, baseUrl, manifest) {
  const health = { ...scannerFixture, turnstile: false };
  const target = "https://unlisted.example/";
  const modeLink = (url, mode) => `${baseUrl}/#scan?url=${encodeURIComponent(url)}&mode=${mode}`;
  const pressed = (page, name) =>
    page.getByRole("button", { name, exact: true }).evaluate((button) => button.getAttribute("aria-pressed"));
  const submitState = (page) =>
    page.locator('.scan-panel button[type="submit"]').evaluate((button) => ({
      text: button.textContent.trim(),
      primary: button.classList.contains("primary-button"),
      disabled: button.disabled,
      describedBy: button.getAttribute("aria-describedby")
    }));
  const filled = async (page, value, message) => {
    try {
      await page.waitForFunction((expected) => document.getElementById("url")?.value === expected, value, { timeout: 10_000 });
    } catch {
      fail(message);
    }
  };
  const nothingSent = async (page, sent, label) => {
    // Long enough for any effect a settled health answer triggers to have run.
    await page.waitForTimeout(1_500);
    if (sent.length !== 0) fail(`${label} sent a scanner request on its own: ${sent.join(", ")}`);
    if ((await page.locator(".loading-state").count()) !== 0) fail(`${label} started a scan on its own`);
  };

  // Choose a retention shorter than the default to catch a hard-coded lifetime.
  const heldContext = await browser.newContext({ viewport: scanPhoneViewports[0] });
  const held = await routeScannerHealth(heldContext, {
    ...health,
    checks: { v3ReportStore: { healthy: true, schemaReady: true, blobBackend: "r2", indexBackend: "d1-http", maxAgeDays: 3 } }
  }, { held: true });
  try {
    const page = await heldContext.newPage();
    await page.goto(modeLink(target, "shields"));
    await filled(page, target, "a mode link did not keep its URL while the scanner's health was pending");
    const address = await page.evaluate(() => window.location.href);
    if (/[?&](?:url|mode)=/.test(address) || !address.endsWith("#scan")) {
      fail(`a mode link was not scrubbed from the address: ${address}`);
    }
    await page.locator(".run-mode-checking").waitFor();
    if ((await pressed(page, "Single")) !== "true") fail("a mode link selected a comparison before the scanner's health answered");
    if (await page.getByRole("button", { name: "Blocker comparison (Brave Shields)", exact: true }).isEnabled()) {
      fail("Blocker is offered before the scanner's health answered");
    }
    if ((await submitState(page)).disabled) fail("the pending scanner health check blocked local review");
    await page.locator("#url").press("Enter");
    if (await page.getByRole("button", { name: "Start 1 visit", exact: true }).isEnabled()) fail("pending health allowed a scan");
    await page.getByRole("button", { name: "Back to address" }).click();
    await assertScanNotice(page);
    held.release();
    await page.locator(".run-mode-checking").waitFor({ state: "detached" });
    try {
      await page.waitForFunction(() =>
        document.querySelector('button[aria-label="Blocker comparison (Brave Shields)"]')?.getAttribute("aria-pressed") === "true",
      null, { timeout: 10_000 });
    } catch {
      fail("mode=shields did not select Blocker once the scanner's health offered it");
    }
    if ((await pressed(page, "Single")) !== "false") fail("Single stayed selected beside Blocker");
    const selected = await submitState(page);
    if (selected.text !== "Plan visit" || !selected.primary || selected.disabled) {
      fail(`a mode link did not offer review: ${JSON.stringify(selected)}`);
    }
    await assertScanNotice(page, { comparison: true, days: 3 });
    await expectText(page.locator(".run-mode-row > .run-mode-hint"), "simulation");
    await assertPhoneScanForm(page);
    await assertNoSeriousAxeViolations(page, "a mode link's permission and sharing notice in light theme");
    await nothingSent(page, held.sent, "a mode link");
    pass("a mode link waits for health, selects Blocker with a two-visit hint and a reported lifetime, and submits nothing");
  } finally {
    held.release();
    await heldContext.close();
  }

  // Health requires a key. Blocker is refused and Consent is omitted.
  const lackingContext = await browser.newContext({ viewport: scanPhoneViewports[0] });
  const lacking = await routeScannerHealth(lackingContext, {
    ...health, openAccess: false, authenticated: true,
    capabilities: { singleScan: true, gpcComparison: true, shieldsComparison: false }
  });
  try {
    const page = await lackingContext.newPage();
    await page.goto(modeLink(target, "shields"));
    await filled(page, target, "a mode link the scanner cannot run lost its URL");
    await page.locator(".run-mode-checking").waitFor({ state: "detached" });
    if ((await pressed(page, "Single")) !== "true") fail("a mode the scanner lacks did not leave Single selected");
    const note = page.locator("#run-mode-shields-description");
    if (!(await note.evaluate((element) => element.classList.contains("run-mode-unavailable")))) {
      fail("a mode the scanner lacks does not show the run control's unavailable note");
    }
    await expectText(note, "Blocker comparison is not available from this scanner.");
    await assertScanNotice(page);
    if ((await page.locator(".run-mode-unavailable").count()) !== 1 ||
        !(await page.getByRole("button", { name: "GPC diff", exact: true }).isEnabled()) ||
        !(await page.getByRole("button", { name: "Blocker comparison (Brave Shields)" }).isDisabled()) ||
        (await page.getByRole("button", { name: /Consent, experimental/ }).count()) !== 0) {
      fail("partial scanner capabilities must enable only the offered comparison");
    }
    const options = page.locator(".scan-panel .options-disclosure");
    await expectText(options.locator("summary"), "More options");
    await options.locator("summary").click();
    await expectText(options.locator(".scanner-status-note"), "Scanner ready. Access key required.");
    await page.locator("#url").press("Enter");
    const accessKey = page.getByLabel("Scanner access key");
    if (await page.getByRole("button", { name: "Start 1 visit", exact: true }).isEnabled()) fail("missing access key enabled a scan");
    if (!(await accessKey.isVisible()) || (await accessKey.getAttribute("type")) !== "password") {
      fail("an authenticated scanner did not expose a masked access key field");
    }
    await assertNoHorizontalOverflow(page, "gated scanner with partial comparison support at 320px");
    if ((await submitState(page)).text !== "Plan visit") fail("the Single fallback does not offer review");
    await nothingSent(page, lacking.sent, "a mode link the scanner cannot run");

    // An unknown mode refuses the whole link, URL included, and is scrubbed.
    // A fresh page: a goto that changes only the fragment keeps the field.
    const unknown = await lackingContext.newPage();
    await unknown.goto(modeLink(target, "blocker"));
    try {
      await unknown.waitForFunction(() => window.location.hash === "#scan", null, { timeout: 10_000 });
    } catch {
      fail("a link with an unknown mode was not scrubbed from the address");
    }
    if ((await unknown.locator("#url").inputValue()) !== "") fail("a link with an unknown mode still filled the URL field");
    if ((await pressed(unknown, "Single")) !== "true") fail("a link with an unknown mode changed the run control");
    await nothingSent(unknown, lacking.sent, "a link with an unknown mode");
    pass("a mode the scanner lacks keeps the URL with Single and its unavailable note, and an unknown mode is scrubbed with its URL");
  } finally {
    await lackingContext.close();
  }

  // The known-site difference explains the visits and permanent history separately.
  const newest = manifest.reports[0];
  const key = staticProfileKey(newest.domain);
  if (!key) fail(`cannot derive a site key from ${newest.domain}`);
  const corpusContext = await browser.newContext({ viewport: scanPhoneViewports[1] });
  const corpus = await routeScannerHealth(corpusContext, health);
  try {
    const page = await corpusContext.newPage();
    await page.goto(modeLink(`https://${key}/`, "shields"));
    await filled(page, `https://${key}/`, "a corpus site's mode link lost its URL");
    await page.locator(".run-mode-checking").waitFor({ state: "detached" });
    if ((await pressed(page, "Blocker comparison (Brave Shields)")) !== "true") fail("a corpus site's mode link did not select Blocker");
    const difference = page.locator(".known-evidence #known-evidence-difference");
    await assertScanNotice(page, { comparison: true, known: true });
    await expectText(difference, "A live rescan creates a temporary, unlisted report. It does not join this site’s published history");
    const arrival = await submitState(page);
    if (arrival.text !== "Plan visit" || !arrival.primary || arrival.disabled) {
      fail(`a corpus site's mode link lost the plan action: ${JSON.stringify(arrival)}`);
    }
    await nothingSent(page, corpus.sent, "a corpus site's mode link");
    pass("a corpus site's mode link keeps the known-site note, history clause included, and adds no second line");
  } finally {
    await corpusContext.close();
  }
}

// Construct synthetic live receipts from a copy. Never change a published file
// or reuse an archive's id, acquisition method or date as the live contract.
function smokeReceipt(template, body) {
  if (body.receiptVersion !== 1 || body.expectedScannerVersion !== SCANNER_V3_VERSION ||
      !/^[0-9a-f]{32}$/.test(body.requestId) || body.activeInputProbe !== false ||
      body.comparisons.some(axis => !["gpc", "shields-standard"].includes(axis))) {
    fail("unexpected live visit plan");
  }
  const report = structuredClone(template);
  const now = Date.now();
  report.scannedAt = new Date(now).toISOString();
  const reportId = report.scannedAt.slice(0, 10).replaceAll("-", "") + "-" + randomBytes(16).toString("hex");
  report.reportId = reportId;
  report.targetUrl = body.url;
  report.provenance.acquisition = "live-api";
  report.provenance.scannerVersion = SCANNER_V3_VERSION;
  report.comparisonArms = body.comparisons.map(axis =>
    report.comparisonArms.find(arm => arm.armId === (axis === "gpc" ? "gpc-enabled" : axis)));
  report.comparisons = report.comparisons.filter(delta => body.comparisons.includes(delta.axis));
  for (const arm of [report.leadArm, ...report.comparisonArms]) {
    if (!arm || arm.keystrokes.fieldsTyped || arm.keystrokes.leaks.length || arm.consent.interaction.clicked) {
      fail("live smoke needs the untouched, observation-only example fixture");
    }
    arm.conditions.activeInputProbe = false;
    arm.probes.keystrokes = { status: "skipped", reason: "probe-disabled" };
    const phase = arm.phases.find(entry => entry.name === "active-input");
    if (phase) Object.assign(phase, { status: "skipped", reason: "probe-disabled" });
  }
  report.leadArm.conditions.gpcEnabled = body.gpcEnabled ?? false;
  report.leadArm.gpcPageReadback = report.leadArm.conditions.gpcEnabled;
  if (report.leadArm.conditions.gpcEnabled) {
    for (const request of report.leadArm.network) request.requestHeaders.secGpc = "1";
  }
  const apiPath = `/api/v3/reports/${reportId}`;
  return {
    ok: true, backend: "cloudflare-default", requestId: body.requestId, receiptVersion: 1,
    issuedAt: report.scannedAt, expiresAt: new Date(now + 7 * 86_400_000).toISOString(), visibility: "unlisted",
    reportDigest: createHash("sha256").update(canonicalJsonV3(report)).digest("hex"),
    reportId, sharePath: `/v3/reports/${reportId}`, apiPath, pdfPath: apiPath + "/pdf", report
  };
}

// Keep these test inputs independent of the rotating published inventory.
async function readExampleFixture() {
  return JSON.parse(await readFile(new URL("./fixtures/smoke-v3-example.json", import.meta.url), "utf8"));
}

// Both the viewer and save panel change with the report. The old panel
// must leave the DOM, including its confirmation and copy state.
async function assertCurrentSavePanel(page, receipt) {
  const actions = page.getByRole("region", { name: "Save this report" });
  const expected = liveScanApiBase + receipt.sharePath;
  await actions.locator(`a[href="${expected}"]`).waitFor({ timeout: 10_000 });
  if (await actions.count() !== 1 ||
      await actions.getByRole("link", { name: "Open permalink" }).getAttribute("href") !== expected ||
      await actions.getByRole("checkbox").isChecked()) {
    fail("replacing a live report retained the previous save panel, link or confirmation");
  }
}

async function assertHomepageLiveV3ScanFlow(browser, baseUrl) {
  const { report: fixtureReport } = await readExampleFixture();
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const sentBodies = [];
  let latestReceipt;
  const cancelledUrl = "https://cancel.example/";
  const holdScan = Promise.withResolvers();
  await context.route(`${liveScanApiBase}/**`, async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    const cors = { "access-control-allow-origin": "*" };
    if (request.method() === "GET" && pathname === "/api/health") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: cors,
        body: JSON.stringify({ ...scannerFixture, turnstile: false })
      });
    }
    if (request.method() === "OPTIONS") {
      return route.fulfill({
        status: 204,
        headers: {
          ...cors,
          "access-control-allow-methods": "GET, POST",
          "access-control-allow-headers": request.headers()["access-control-request-headers"] ?? "content-type"
        }
      });
    }
    if (request.method() === "POST" && pathname === "/api/v3/scan") {
      const body = JSON.parse(request.postData() ?? "{}");
      sentBodies.push(body);
      if (body.url === cancelledUrl) {
        await holdScan.promise;
        return route.abort("aborted");
      }
      if (body.url === "https://blocked.invalid/") {
        return route.fulfill({
          status: 400,
          contentType: "application/json",
          headers: cors,
          body: JSON.stringify({
            ok: false,
            error: "Local and private network targets are blocked.",
            cause: "private-target"
          })
        });
      }
      latestReceipt = smokeReceipt(fixtureReport, body);
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: cors,
        body: JSON.stringify(latestReceipt)
      });
    }
    return route.abort();
  });

  try {
    const page = await context.newPage();
    const assertNoWrites = await watchWebStorage(page);
    await page.goto(`${baseUrl}/`, { waitUntil: "networkidle" });
    await page.locator(".run-mode-checking").waitFor({ state: "detached" });

    // Single scan -> POST /api/v3/scan -> embedded ReportViewV3 + permalink + copy link
    const review = async (count, before) => {
      await page.getByRole("button", { name: /^Plan (a new )?visit$/ }).click();
      await page.locator("#visit-heading:focus").waitFor({ timeout: 10_000 });
      const panel = page.getByRole("region", { name: "Review your visit" });
      await expectText(panel, "Anyone with the link can read the unlisted report.");
      await expectText(panel, "Typing is off.");
      await expectText(panel, "repeat");
      if (sentBodies.length !== before || (await panel.innerText()).includes("smoke-secret")) {
        fail("review exposed private text or submitted a scan");
      }
      const start = panel.getByRole("button", { name: count === 1 ? "Start 1 visit" : "Start 2 visits", exact: true });
      await start.waitFor({ state: "visible", timeout: 10_000 });
      await assertVisitActions(panel);
      return start;
    };
    // An interrupted lazy load must fail before the scanner spends a visit.
    await page.locator("#url").fill("https://reader.invalid/");
    const confirm = await review(1, 0);
    const interrupt = route => route.request().resourceType() === "script" ? route.abort() : route.fallback();
    await page.route("**/*", interrupt);
    await confirm.click();
    await expectText(page.locator(".error-banner"), "No visit was requested");
    if (sentBodies.length) fail("an unavailable reader submitted a scan");
    await page.unroute("**/*", interrupt);
    await page.reload({ waitUntil: "networkidle" });
    await page.locator(".run-mode-checking").waitFor({ state: "detached" });

    await page.locator("#url").fill("https://example.com/?token=smoke-secret#frag");
    const first = await review(1, 0);
    await expectText(page.getByRole("region", { name: "Review your visit" }), "query and fragment were removed");
    await first.click();
    await page.locator('[data-report-v3="true"]').waitFor({ timeout: 30_000 });
    if (sentBodies.length !== 1 || sentBodies[0].url !== "https://example.com/" ||
        sentBodies[0].gpcEnabled !== false || sentBodies[0].comparisons.length !== 0) {
      fail(`homepage single v3 scan sent unexpected body: ${JSON.stringify(sentBodies[0])}`);
    }
    const report = page.locator('[data-report-v3="true"]');
    if (await report.locator("details[data-v3-exports]").evaluate(node => node.open)) fail("unexpectedly expanded exports");
    const actions = page.getByRole("region", { name: "Save this report" });
    const exitWarning = () => page.evaluate(() =>
      !window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
    const save = actions.getByRole("button", { name: "Save evidence (JSON)" });
    const copy = actions.getByRole("button", { name: "Copy unlisted link" });
    await assertV3ActionContrast(save, "Save evidence");
    await assertV3ActionContrast(copy, "Copy unlisted link");
    await assertV3ActionContrast(actions.getByRole("link", { name: "Open permalink" }), "Open permalink");
    const download = page.waitForEvent("download");
    await save.click();
    const file = await (await download).path();
    if (!file || JSON.stringify(JSON.parse(await readFile(file, "utf8"))) !== JSON.stringify(latestReceipt.report)) {
      fail("the saved report differs from the live receipt");
    }
    await page.evaluate(() => { navigator.clipboard.writeText = async () => { throw new Error("denied"); }; });
    await copy.click();
    const manual = actions.getByRole("textbox", { name: "Unlisted link" });
    await manual.waitFor();
    if (!await exitWarning()) fail("a download request or denied copy cleared the exit warning");
    if (await manual.inputValue() !== `${liveScanApiBase}/v3/reports/${latestReceipt.reportId}`) {
      fail("clipboard denial did not leave a selectable unlisted link");
    }
    const permalinkHref = await page.getByRole("link", { name: "Open permalink" }).getAttribute("href");
    if (permalinkHref !== `${liveScanApiBase}/v3/reports/${latestReceipt.reportId}`) {
      fail(`homepage v3 permalink resolved to ${permalinkHref}`);
    }
    await page.evaluate(() => {
      window.__copiedShareLink = null;
      navigator.clipboard.writeText = (text) => {
        window.__copiedShareLink = text;
        return Promise.resolve();
      };
    });
    await page.getByRole("button", { name: "Copy unlisted link" }).click();
    const copied = await page.evaluate(() => window.__copiedShareLink);
    if (copied !== `${liveScanApiBase}/v3/reports/${latestReceipt.reportId}`) {
      fail(`homepage v3 share copy button wrote ${copied}`);
    }
    await page.getByText("Unlisted link copied.", { exact: true }).waitFor();
    if (await exitWarning()) fail("a successful copy left the exit warning enabled");
    await openV3Exports(page);
    await assertNoSeriousAxeViolations(page, "homepage embedded v3 report");
    await page.getByRole("button", { name: "Investigate this visit" }).click();
    await page.getByRole("region", { name: "Visit investigation" }).waitFor({ timeout: 10_000 });
    await page.getByRole("button", { name: "Close investigation" }).click();
    if (sentBodies.length !== 1) fail("inspecting a report submitted another scan");
    pass("the v3 panel opens for an existing report without a second scan");

    // Back to library restores EmptyState
    await page.getByRole("button", { name: "Back to library" }).click();
    await page.locator(".empty-state").waitFor({ state: "visible" });
    await page.locator("#report:focus").waitFor();
    if (await actions.count()) fail("Back to library retained live save controls");
    if (await page.getByRole("link", { name: "Your last unlisted report" }).getAttribute("href") !== permalinkHref) {
      fail("leaving a live report discarded the unlisted link");
    }

    // GPC comparison forces baseline gpcEnabled=false + comparisons=["gpc"]
    await page.getByRole("button", { name: "GPC diff", exact: true }).click();
    const nextPlan = await review(2, 1);
    const previous = page.getByRole("link", { name: "Open the previous report in a new tab" });
    if (await previous.getAttribute("href") !== permalinkHref ||
        await previous.getAttribute("target") !== "_blank" ||
        await previous.getAttribute("rel") !== "noreferrer") {
      fail("the second plan does not keep the first report available");
    }
    await nextPlan.click();
    await page.locator('[data-report-v3="true"]').waitFor({ timeout: 30_000 });
    if (sentBodies.length !== 2 || sentBodies[1].gpcEnabled !== false || sentBodies[1].comparisons[0] !== "gpc") {
      fail(`homepage GPC v3 scan sent unexpected body: ${JSON.stringify(sentBodies[1])}`);
    }
    await assertCurrentSavePanel(page, latestReceipt);
    if (!await exitWarning()) fail("copying the first result suppressed the next report's exit warning");
    pass("Scan removes old save controls and warns for the replacement report");

    // Keep a comparison in flight while the visitor edits their next scan.
    // The progress title belongs to the request, not the current form state.
    await page.locator("#url").fill(cancelledUrl);
    await page.getByRole("button", { name: "GPC diff", exact: true }).click();
    const third = await review(2, 2);
    const [pending] = await Promise.all([
      page.waitForRequest((request) => request.method() === "POST" && request.url() === `${liveScanApiBase}/api/v3/scan`),
      third.click()
    ]);
    const body = pending.postDataJSON();
    if (body.url !== cancelledUrl || body.comparisons.length !== 1 || body.comparisons[0] !== "gpc") {
      fail("cancellation fixture did not start the requested GPC comparison");
    }
    await page.locator(".loading-state:focus").waitFor({ timeout: 10_000 });
    await page.getByRole("button", { name: "Single", exact: true }).click();
    await assertScanNotice(page);
    await expectText(page.locator("#scan-loading-title"), "Running GPC comparison visits");
    await expectText(page.locator(".loading-state"), cancelledUrl);
    await expectText(page.locator(".loading-state"), "2 visits planned");
    await page.locator('.loading-state [role="timer"][aria-live="off"]')
      .filter({ hasText: /[1-9]\d* elapsed/ }).waitFor({ timeout: 10_000 });
    if (/typing|typed|synthetic input/i.test(await page.locator(".loading-state").innerText())) fail("disabled typing appeared in progress");
    await page.getByRole("button", { name: "Stop waiting", exact: true }).click();
    const cancelled = page.locator('.error-banner[role="status"]');
    await page.locator('.error-banner[role="status"]:focus').waitFor({ timeout: 10_000 });
    await expectText(cancelled, "Stopped waiting. The visit may have run and a report may have been saved. Starting again makes a new visit.");
    holdScan.resolve();
    await cancelled.getByRole("button", { name: "Dismiss", exact: true }).click();
    await page.locator("#url:focus").waitFor({ timeout: 10_000 });
    if ((await page.locator('.loading-state, .error-banner, [data-report-v3="true"]').count()) !== 0 ||
        (await page.locator("#url").inputValue()) !== cancelledUrl || sentBodies.length !== 3) {
      fail("dismissal did not return to the editable URL after exactly one cancelled submission");
    }
    pass("an in-flight comparison keeps its mode and cancellation moves focus to the notice, then back to the URL");

    // Private-target failure renders friendly cause text in .error-banner
    await page.locator("#url").fill("http://127.0.0.1:3000/");
    await page.getByRole("button", { name: "Single", exact: true }).click();
    await page.getByRole("button", { name: "Plan visit", exact: true }).click();
    await page.locator("#url-error").waitFor();
    if (sentBodies.length !== 3 || await page.locator("#visit-heading").count()) fail("literal private target reached review");
    await page.locator("#url").fill("https://blocked.invalid/");
    await (await review(1, 3)).click();
    await page.locator(".error-banner").waitFor({ state: "visible", timeout: 10_000 });
    await expectText(page.locator(".error-banner"), "The scanner only visits public web pages");
    await expectText(page.locator(".error-banner"), "https://blocked.invalid/");
    await page.getByRole("button", { name: "Forget link in this tab" }).click();
    if (await page.getByRole("link", { name: "Your last unlisted report" }).count()) fail("forget kept the link");

    await assertNoWrites();
    pass("homepage live scan submits through /api/v3/scan, renders ReportViewV3 with permalink/copy, and surfaces declared errors");
  } finally {
    holdScan.resolve();
    await context.close();
  }
}

async function assertExact32MibV3RoundtripFlow(browser, baseUrl) {
  const MAX_BYTES = 32 * 1024 * 1024;
  const { report: baseReport } = await readExampleFixture();
  // Keep the three visits on the same document. Only the auxiliary request
  // should carry size padding, never the navigation used as GPC evidence.
  const makeFixture = (reportId, domain) => {
    const report = structuredClone(baseReport);
    report.reportId = reportId;
    report.canonicalDomain = domain;
    report.targetUrl = report.finalUrl = `https://${domain}/`;
    report.highlights = [];
    for (const arm of [report.leadArm, ...report.comparisonArms]) {
      arm.finalUrl = report.finalUrl;
      const [doc, auxiliary] = arm.network;
      if (doc?.resourceType !== "document" || !auxiliary) fail("missing navigation or auxiliary fixture row");
      Object.assign(doc, { url: report.finalUrl, domain, registrableDomain: domain });
      // The seed's first-party script moves with the document. Keep its
      // path and the exact-size padding separate from navigation evidence.
      for (const row of arm.network.slice(1)) {
        if (row.thirdParty) continue;
        const url = new URL(row.url);
        url.hostname = domain;
        Object.assign(row, { url: url.href, domain, registrableDomain: domain });
      }
    }
    return report;
  };
  const padToExact32Mib = (report, label) => {
    const baseLen = Buffer.byteLength(JSON.stringify(report), "utf8");
    const padNeeded = MAX_BYTES - baseLen;
    if (padNeeded <= 16) fail(`expected positive padding for ${label}, got ${padNeeded}`);
    const row = report.leadArm.network[1];
    const sep = row.url.includes("?") ? "&" : "?";
    row.url += `${sep}pad=${"a".repeat(padNeeded - 5)}`;
    const raw = JSON.stringify(report);
    if (Buffer.byteLength(raw, "utf8") !== MAX_BYTES) {
      fail(`${label} fixture was ${Buffer.byteLength(raw, "utf8")} bytes instead of ${MAX_BYTES}`);
    }
    return raw;
  };

  // Fixture 1 (projected export): unavailable typing deltas are already `null`, while
  // `highlights: []` expands past 32 MiB on open -> Download JSON must keep `null` in
  // the downloaded bytes before reopening and stay <= 32 MiB.
  const projectedExact = makeFixture("20261211-f22e0000000000000000000000000001", "exact-projected.example");
  for (const comp of projectedExact.comparisons) {
    comp.keystrokeLeaksDelta = null;
  }
  const projectedRaw = padToExact32Mib(projectedExact, "exact 32 MiB projected roundtrip");

  // Fixture 2 (original-file fallback with UTF-8 BOM + multibyte text):
  // Historical stored `keystrokeLeaksDelta: 0` on two comparisons grows to `null` (+6 B),
  // exceeding the 3 B UTF-8 BOM so even highlight-stripped projected JSON exceeds 32 MiB.
  // Padding with 3-byte UTF-8 multibyte text keeps JS string `.length` (~11.2M) far below
  // 31.5 MiB so only true File byte size selects "Download original JSON" BEFORE click,
  // and serving the selected File preserves the BOM and exact SHA-256 hash.
  const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);
  const originalFallbackExact = makeFixture("20261211-f22e0000000000000000000000000002", "exact-original.example");
  if (!Array.isArray(originalFallbackExact.comparisons) || originalFallbackExact.comparisons.length < 2) {
    fail(
      `expected committed seed fixture to carry at least two comparisons for BOM original-fallback smoke, found ${originalFallbackExact.comparisons?.length ?? 0}`
    );
  }
  // 3.3 subtracted raw counts even on skipped typing tests. Starting at
  // 3.4 the stored delta must be null for an unexercised comparison.
  originalFallbackExact.provenance.scannerVersion = "sbl-v3.3.0";
  for (const comp of originalFallbackExact.comparisons) {
    comp.keystrokeLeaksDelta = 0;
  }
  const origBaseBytes = Buffer.byteLength(JSON.stringify(originalFallbackExact), "utf8");
  const origPadBytes = MAX_BYTES - UTF8_BOM.byteLength - origBaseBytes;
  if (origPadBytes <= 16) fail(`expected positive padding for BOM multibyte original-fallback fixture, got ${origPadBytes}`);
  const origFirstUrl = originalFallbackExact.leadArm.network[1].url;
  const origSep = origFirstUrl.includes("?") ? "&" : "?";
  const origRemBytes = origPadBytes - 5; // `${origSep}pad=` is 5 ASCII bytes
  const origMultibytePad = `${"あ".repeat(Math.floor(origRemBytes / 3))}${"a".repeat(origRemBytes % 3)}`;
  originalFallbackExact.leadArm.network[1].url = `${origFirstUrl}${origSep}pad=${origMultibytePad}`;
  const originalFallbackJson = JSON.stringify(originalFallbackExact);
  if (originalFallbackJson.length >= MAX_BYTES - 512 * 1024) {
    fail(`multibyte BOM fixture JS string length (${originalFallbackJson.length}) did not stay well below byte threshold`);
  }
  const originalInputBuf = Buffer.concat([UTF8_BOM, Buffer.from(originalFallbackJson, "utf8")]);
  if (originalInputBuf.byteLength !== MAX_BYTES) {
    fail(`exact 32 MiB BOM+multibyte fixture was ${originalInputBuf.byteLength} bytes instead of ${MAX_BYTES}`);
  }
  const expectedOriginalSha256 = createHash("sha256").update(originalInputBuf).digest("hex");

  const tmpDir = await mkdtemp(path.join(tmpdir(), "sbl-smoke-32mib-"));
  const projectedInputPath = path.join(tmpDir, "exact-32mib-projected.v3.json");
  const originalInputPath = path.join(tmpDir, "exact-32mib-original.v3.json");
  await writeFile(projectedInputPath, projectedRaw, "utf8");
  await writeFile(originalInputPath, originalInputBuf);

  const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1440, height: 1000 } });
  await context.route(`${liveScanApiBase}/**`, async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    const cors = { "access-control-allow-origin": "*" };
    if (request.method() === "GET" && pathname === "/api/health") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: cors,
        body: JSON.stringify({ ...scannerFixture, turnstile: false })
      });
    }
    return route.abort();
  });

  try {
    const page = await context.newPage();
    const pageErrors = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    // --- Flow A: Projected exact 32 MiB export ---
    await page.goto(`${baseUrl}/`, { waitUntil: "networkidle" });
    await openHomepageTools(page);
    await page
      .locator("label.file-button", { hasText: "Open report file" })
      .first()
      .locator('input[type="file"]')
      .setInputFiles(projectedInputPath);
    const reportView = page.locator('[data-report-v3="true"]');
    await reportView.waitFor({ state: "visible", timeout: 30_000 });
    await expectText(reportView, "exact-projected.example");
    if ((await reportView.locator('[data-original-download-notice="true"]').count()) !== 0) {
      fail("projected exact 32 MiB export unexpectedly showed original-file fallback notice");
    }

    await openV3Exports(page);
    const projectedDownloadPromise = page.waitForEvent("download");
    await reportView.getByRole("button", { name: "Download JSON", exact: true }).click();
    const projectedDownload = await projectedDownloadPromise;
    if (projectedDownload.suggestedFilename().endsWith("-original.json")) {
      fail(`projected exact 32 MiB download used original-fallback filename: ${projectedDownload.suggestedFilename()}`);
    }
    const projectedDownloadPath = await projectedDownload.path();
    if (!projectedDownloadPath) fail("exact 32 MiB projected Download JSON produced no file");
    const projectedExportBuf = await readFile(projectedDownloadPath);
    if (projectedExportBuf.byteLength > MAX_BYTES) {
      fail(`open -> download expanded exact 32 MiB projected report to ${projectedExportBuf.byteLength} bytes (> ${MAX_BYTES})`);
    }
    // Assert unavailable typing delta is `null` in the downloaded bytes BEFORE reopening.
    const parsedProjectedExport = JSON.parse(projectedExportBuf.toString("utf8"));
    if (
      !Array.isArray(parsedProjectedExport.comparisons) ||
      parsedProjectedExport.comparisons.length === 0 ||
      !parsedProjectedExport.comparisons.every((c) => c.keystrokeLeaksDelta === null)
    ) {
      fail(
        `projected exact 32 MiB downloaded bytes did not keep unavailable typing delta as null: ${JSON.stringify(
          parsedProjectedExport.comparisons?.map((c) => c.keystrokeLeaksDelta)
        )}`
      );
    }

    await page.goto(`${baseUrl}/`, { waitUntil: "networkidle" });
    await openHomepageTools(page);
    await page
      .locator("label.file-button", { hasText: "Open report file" })
      .first()
      .locator('input[type="file"]')
      .setInputFiles(projectedDownloadPath);
    await reportView.waitFor({ state: "visible", timeout: 30_000 });
    await expectText(reportView, "exact-projected.example");

    // --- Flow B: Explicit original-file fallback at exact 32 MiB (UTF-8 BOM + multibyte text) ---
    await page.goto(`${baseUrl}/`, { waitUntil: "networkidle" });
    await openHomepageTools(page);
    await page
      .locator("label.file-button", { hasText: "Open report file" })
      .first()
      .locator('input[type="file"]')
      .setInputFiles(originalInputPath);
    await reportView.waitFor({ state: "visible", timeout: 30_000 });
    await expectText(reportView, "exact-original.example");
    await openV3Exports(page);
    await reportView.locator('[data-original-download-notice="true"]').waitFor({ state: "visible", timeout: 10_000 });

    // Assert the button explicitly says "Download original JSON" BEFORE clicking (never "Download JSON").
    const originalButton = reportView.getByRole("button", { name: "Download original JSON", exact: true });
    await originalButton.waitFor({ state: "visible", timeout: 10_000 });
    if ((await reportView.getByRole("button", { name: "Download JSON", exact: true }).count()) !== 0) {
      fail('multibyte BOM exact 32 MiB fallback rendered "Download JSON" instead of "Download original JSON" before click');
    }

    const originalDownloadPromise = page.waitForEvent("download");
    await originalButton.click();
    const originalDownload = await originalDownloadPromise;
    if (!originalDownload.suggestedFilename().endsWith("-original.json")) {
      fail(`original-file fallback download filename must identify original file: ${originalDownload.suggestedFilename()}`);
    }
    const originalDownloadPath = await originalDownload.path();
    if (!originalDownloadPath) fail("exact 32 MiB Download original JSON produced no file");
    const originalExportBuf = await readFile(originalDownloadPath);
    const actualOriginalSha256 = createHash("sha256").update(originalExportBuf).digest("hex");
    if (
      originalExportBuf.byteLength !== MAX_BYTES ||
      actualOriginalSha256 !== expectedOriginalSha256 ||
      Buffer.compare(originalExportBuf, originalInputBuf) !== 0
    ) {
      fail(
        `original-file fallback altered BOM/multibyte file (expected ${MAX_BYTES} B sha256=${expectedOriginalSha256}, got ${originalExportBuf.byteLength} B sha256=${actualOriginalSha256})`
      );
    }

    await page.goto(`${baseUrl}/`, { waitUntil: "networkidle" });
    await openHomepageTools(page);
    await page
      .locator("label.file-button", { hasText: "Open report file" })
      .first()
      .locator('input[type="file"]')
      .setInputFiles(originalDownloadPath);
    await reportView.waitFor({ state: "visible", timeout: 30_000 });
    await expectText(reportView, "exact-original.example");
    await openV3Exports(page);

    const alerts = (await page.locator('[role="alert"]').allInnerTexts()).map((t) => t.trim()).filter(Boolean);
    if (alerts.length > 0) fail(`exact 32 MiB open->download->reopen surfaced alert: ${JSON.stringify(alerts)}`);
    if (pageErrors.length > 0) fail(`exact 32 MiB open->download->reopen threw page errors: ${JSON.stringify(pageErrors)}`);
    pass(
      `exact 32 MiB v3 exports preserve projected null deltas (${projectedExportBuf.byteLength} B) and identify/preserve exact BOM+multibyte original File (${originalExportBuf.byteLength} B, sha256=${actualOriginalSha256.slice(0, 12)})`
    );
  } finally {
    await context.close();
    await rm(tmpDir, { recursive: true, force: true });
  }
}

async function assertMountedCorpusExplorerRaceFlow(browser, baseUrl) {
  const { report: fixtureReport, row: templateRow } = await readExampleFixture();
  const snapshot = JSON.parse(await readFile(path.join(rootDir, "public", "v3", "corpus-snapshot.json"), "utf8"));

  const rowA = { ...templateRow, reportId: "20261211-aa000000000000000000000000000001", canonicalDomain: "alpha-only.example", finalUrl: "https://alpha-only.example/" };
  const rowB1 = { ...templateRow, reportId: "20261211-bb000000000000000000000000000001", canonicalDomain: "beta-one.example", finalUrl: "https://beta-one.example/" };
  const rowB2 = { ...templateRow, reportId: "20261211-bb000000000000000000000000000002", canonicalDomain: "beta-two.example", finalUrl: "https://beta-two.example/" };

  let scanStartedResolve;
  let releaseScanResolve;
  const scanStarted = new Promise((resolve) => { scanStartedResolve = resolve; });
  const releaseScan = new Promise((resolve) => { releaseScanResolve = resolve; });
  let recordPostScanQueries = false;
  const postScanCorpusQueries = [];
  let latestReceipt;

  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await context.route(`${liveScanApiBase}/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const cors = { "access-control-allow-origin": "*" };
    if (request.method() === "OPTIONS") {
      return route.fulfill({
        status: 204,
        headers: {
          ...cors,
          "access-control-allow-methods": "GET, POST",
          "access-control-allow-headers": request.headers()["access-control-request-headers"] ?? "content-type"
        }
      });
    }
    if (request.method() === "GET" && url.pathname === "/api/health") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: cors,
        body: JSON.stringify({ ...scannerFixture, turnstile: false })
      });
    }
    if (request.method() === "GET" && url.pathname === "/api/v3/corpus") {
      if (recordPostScanQueries) postScanCorpusQueries.push(url.search);
      if (url.searchParams.get("view") === "stats") {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          headers: cors,
          body: JSON.stringify({ stats: snapshot.stats })
        });
      }
      const q = (url.searchParams.get("q") || "").toLowerCase();
      const payload =
        q === "alpha"
          ? { items: [rowA], total: 1 }
          : q === "beta"
            ? { items: [rowB1, rowB2], total: 2 }
            : { items: [rowA, rowB1, rowB2], total: 3 };
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: cors,
        body: JSON.stringify(payload)
      });
    }
    if (request.method() === "POST" && url.pathname === "/api/v3/scan") {
      scanStartedResolve();
      await releaseScan;
      latestReceipt = smokeReceipt(fixtureReport, request.postDataJSON());
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: cors,
        body: JSON.stringify(latestReceipt)
      });
    }
    return route.abort();
  });

  try {
    const page = await context.newPage();
    await page.goto(`${baseUrl}/v3/explorer/`, { waitUntil: "networkidle" });
    await page.getByRole("heading", { name: "Search website privacy reports" }).waitFor();
    if (await page.getByLabel("Website URL").count()) fail("the search page still opens with a visit form");
    await page.getByLabel("Search domain").fill("alpha");
    await page.getByRole("button", { name: "Apply filters" }).click();
    await page.getByText("alpha-only.example").first().waitFor();
    const savedResult = page.getByRole("link", { name: /^alpha-only\.example/ }).first();
    if (await savedResult.getAttribute("target") !== "_blank" || !/new tab/.test(await savedResult.getAttribute("aria-label"))) {
      fail("opening a report should keep the search available and disclose the new tab");
    }
    await page.getByRole("link", { name: "Plan a new comparison" }).click();
    await page.waitForURL(`${baseUrl}/v3/`);
    await page.getByRole("button", { name: "Plan visit", exact: true }).waitFor({ state: "visible", timeout: 15_000 });

    // 1. Load Filter A (`alpha`) and assert 1 matching site (`alpha-only.example`).
    const searchInput = page.getByLabel("Search domain");
    await searchInput.fill("alpha");
    await searchInput.press("Enter");
    await page.locator("h2", { hasText: "Public reports (1 matching site)" }).waitFor({
      state: "visible",
      timeout: 10_000
    });
    await page.getByText("alpha-only.example").first().waitFor({ state: "visible", timeout: 10_000 });

    // 2. Start a scan while Filter A is active (`POST /api/v3/scan` stays held open).
    await page.getByLabel("Website URL").fill("https://scanned-race.example/");
    await page.getByRole("button", { name: "Plan visit", exact: true }).click();
    await assertVisitActions(page.getByRole("region", { name: "Review your visit" }));
    await page.getByRole("button", { name: "Start 3 visits", exact: true }).click();
    await scanStarted;

    // 3. Switch to Filter B (`beta`) while the scan is in flight and wait for B's 2 rows to load.
    await searchInput.fill("beta");
    await page.getByRole("button", { name: "Apply filters" }).click();
    await page.locator("h2", { hasText: "Public reports (2 matching sites)" }).waitFor({
      state: "visible",
      timeout: 10_000
    });
    await page.getByText("beta-one.example").first().waitFor({ state: "visible", timeout: 10_000 });
    await page.getByText("beta-two.example").first().waitFor({ state: "visible", timeout: 10_000 });

    // An unlisted scan does not affect either the public list or its stats.
    recordPostScanQueries = true;
    releaseScanResolve();
    await page.getByRole("region", { name: "Save this report" }).getByText(/Report ready/).waitFor({ state: "visible", timeout: 15_000 });
    if (await page.locator("h1").count() !== 1) fail("embedded report introduced another page heading");
    await expectText(page.locator("h2", { hasText: "Public reports" }), "(2 matching sites)");
    if ((await page.getByText("beta-one.example").count()) === 0 || (await page.getByText("beta-two.example").count()) === 0) {
      fail("mounted CorpusExplorerV3 lost Filter B rows after scan completion");
    }
    if ((await page.getByText("alpha-only.example").count()) !== 0) {
      fail("mounted CorpusExplorerV3 overwrote Filter B with stale Filter A row after scan completion");
    }
    if (postScanCorpusQueries.length !== 0) {
      fail(`unlisted scan reloaded the public corpus: ${JSON.stringify(postScanCorpusQueries)}`);
    }
    pass("mounted CorpusExplorerV3 preserves Filter B rows and total when a scan started under Filter A finishes");

    // Exercise a replacement while both the first viewer and its actions are mounted.
    await page.locator('[data-report-v3="true"]').waitFor({ timeout: 15_000 });
    await assertCurrentSavePanel(page, latestReceipt);
    await page.getByRole("region", { name: "Save this report" }).getByRole("checkbox").check();
    const firstId = latestReceipt.reportId;
    await page.getByRole("button", { name: "Plan visit", exact: true }).click();
    await Promise.all([
      page.waitForResponse(response => response.request().method() === "POST" &&
        response.url() === `${liveScanApiBase}/api/v3/scan`),
      page.getByRole("button", { name: "Start 3 visits", exact: true }).click()
    ]);
    if (latestReceipt.reportId === firstId) fail("comparison fixture reused the first report");
    await assertCurrentSavePanel(page, latestReceipt);
    pass("Compare replaces the first report's link and save confirmation");
  } finally {
    await context.close();
  }
}

async function uploadHomeReport(page, file) {
  await openHomepageTools(page);
  await page.locator("label.file-button", { hasText: "Open report file" }).first().locator('input[type="file"]').setInputFiles(file);
  await page.locator(".report-header").waitFor({ state: "visible" });
}

/**
 * A comparison prints a host's request count beside a link to that visit's
 * log, and the link opens those rows and no other. The case is a host whose
 * text another host's row holds, so a free-text link would open more rows
 * than the count. The committed data proposes it at run time and the rendered
 * page decides: a pair that does not support raw counts prints no such link,
 * whatever its data holds. Followed at 360 px, where the line that names the
 * host must fit and be in view on arrival.
 */
async function assertHostLinkOpensCountedRows(context, baseUrl, manifest) {
  const page = await context.newPage();
  await page.setViewportSize({ width: 360, height: 800 });
  try {
    for (const report of manifest.reports) {
      if (report.reportType !== "comparison") continue;
      const wire = JSON.parse(await readFile(path.join(outDir, "reports", `${report.id}.json`), "utf8"));
      const visits = Object.fromEntries(
        ["baseline", "variant"].map((arm) => [arm, (wire[arm]?.evidence ?? wire[arm])?.requests ?? []])
      );
      const overMatched = new Set();
      const hosts = new Set([...visits.baseline, ...visits.variant].map((row) => row.domain));
      for (const host of hosts) {
        const needle = host.toLowerCase();
        for (const [arm, rows] of Object.entries(visits)) {
          // Two of the free text's fields are enough to prove that it over-matches.
          if (rows.some((row) => row.domain !== host &&
            (row.domain.toLowerCase().includes(needle) || (row.url ?? "").toLowerCase().includes(needle)))) {
            overMatched.add(`${arm} ${host}`);
          }
        }
      }
      if (overMatched.size === 0) continue;

      await page.goto(`${baseUrl}/reports/${report.id}/`, { waitUntil: "networkidle" });
      await page.getByRole("button", { name: "Explore full evidence" }).click();
      await page.locator(".report-focus-target .report-header").waitFor();
      const collapsed = page.locator('.domain-request-deltas .change-list-toggle[aria-expanded="false"]');
      if ((await collapsed.count()) > 0) await collapsed.click();
      const links = await page.locator(".domain-request-deltas .change-row a").evaluateAll((anchors) => anchors.map((anchor, index) => {
        const target = new URLSearchParams(anchor.getAttribute("href").slice(1));
        const row = anchor.closest(".change-row");
        // The panel's own count: "<baseline label>: N · <variant label>: M".
        const counts = row.querySelectorAll("small")[1].textContent.split(" · ").map((part) => part.match(/([0-9,]+)\s*$/)?.[1]);
        const arm = target.get("arm");
        return {
          index,
          arm,
          host: target.get("query"),
          shown: row.querySelector("strong").textContent,
          count: Number((counts[arm === "variant" ? 1 : 0] ?? "").replaceAll(",", "") || Number.NaN)
        };
      }));
      const chosen = links.find((link) => overMatched.has(`${link.arm} ${link.host}`));
      if (!chosen) continue;

      const step = `report ${report.id}: the host link for ${chosen.host} in the ${chosen.arm} visit`;
      if (!Number.isSafeInteger(chosen.count)) fail(`${step} has no readable count beside it`);
      await page.locator(".domain-request-deltas .change-row a").nth(chosen.index).click();
      const shown = chosen.host === "{invalid-host}" ? "host withheld" : chosen.host.replaceAll("{label}", "*");
      if (chosen.shown !== shown) fail(`${step} has a different public label on the comparison`);
      if (chosen.count !== visits[chosen.arm].filter(row => row.domain === chosen.host).length) {
        fail(`${step} does not count the exact host in the recorded visit`);
      }
      await waitForEvidenceState(page, { open: true, query: shown, arm: chosen.arm === "variant" ? 1 : 0 },
        `${step} did not open that visit's request log`);

      const opened = await page.locator("details#request-evidence").evaluate((log) => ({
        rows: log.querySelectorAll("tr[data-request-row]").length,
        hosts: [...log.querySelectorAll('tr[data-request-row] td[data-label="Domain"]')].map(cell => cell.textContent),
        badge: log.querySelector(".count-badge").textContent
      }));
      const total = visits[chosen.arm].length;
      // The screen draws at most 80 rows, so the badge carries the count past
      // that. Another host's row exists, so the count is never the whole log.
      const badge = `${chosen.count} of ${total} recorded`;
      if (opened.hosts.length !== opened.rows || opened.hosts.some(host => host !== shown)) {
        fail(`${step} opened rows for a different host`);
      }
      if (opened.rows !== Math.min(chosen.count, 80) || opened.badge !== badge) {
        fail(`${step} opened ${opened.rows} rows ("${opened.badge}"), but its count is ${chosen.count}`);
      }
      const words = `Showing only requests with this recorded host: ${chosen.shown}.`;
      const named = await page.locator("details#request-evidence .attribution-active-filter > span").allTextContents();
      if (!named.includes(words)) fail(`${step} does not print "${words}"`);
      try {
        await page.waitForFunction((expected) => {
          const span = [...document.querySelectorAll("details#request-evidence .attribution-active-filter > span")]
            .find((element) => element.textContent === expected);
          if (!span) return false;
          const line = span.parentElement;
          const box = line.getBoundingClientRect();
          return line.scrollWidth <= line.clientWidth &&
            box.top >= 0 && box.bottom <= window.innerHeight && box.left >= 0 && box.right <= window.innerWidth;
        }, words, { timeout: 10_000 });
      } catch {
        fail(`${step} opened with the line that names the host outside the viewport`);
      }
      return;
    }
    fail("no committed comparison renders a change-list host link whose free text selects another host's rows, so the host link's selection is unchecked");
  } finally {
    await page.close();
  }
}

async function waitForEvidenceState(page, expected, message) {
  try {
    await page.waitForFunction((state) => {
      const log = [...document.querySelectorAll("details.data-section")]
        .find((details) => details.querySelector("h2")?.textContent?.trim() === "Request log");
      if (!log || log.open !== state.open) return false;
      const chip = log.querySelector('.request-filter-chips button[aria-pressed="true"]')?.textContent?.trim();
      if (state.chip !== undefined && chip !== state.chip) return false;
      if (state.query !== undefined && log.querySelector('input[aria-label="Filter requests"]')?.value !== state.query) return false;
      const arms = document.querySelectorAll(".arm-switcher .arm-option");
      return state.arm === undefined || arms[state.arm]?.getAttribute("aria-pressed") === "true";
    }, expected, { timeout: 10_000 });
  } catch {
    fail(message);
  }
}

async function assertVisitActions(review) {
  const buttons = review.getByRole("button", { name: /^(Start [1-3] visits?|Back to address)$/ });
  if (await buttons.count() !== 2) fail("the visit review must have a start and a back action");
  await expectText(review, "records requests, cookie names, storage keys and script signals");
  await assertMinimumTargetSize(buttons, 44, "visit review");
  const separation = await buttons.evaluateAll(elements => {
    const [a, b] = elements.map(button => button.getBoundingClientRect());
    return Math.max(b.left - a.right, a.left - b.right, b.top - a.bottom);
  });
  if (separation < 8) fail("start and back actions need separate targets");
}

async function assertMinimumTargetSize(locator, minimumCssPixels, label) {
  const targets = await locator.evaluateAll((elements) =>
    elements.map((element) => {
      const bounds = element.getBoundingClientRect();
      return {
        text: element.textContent?.replace(/\s+/g, " ").trim() || "(unlabelled)",
        width: bounds.width,
        height: bounds.height
      };
    })
  );
  if (targets.length === 0) fail(`${label} has no rendered targets`);
  const undersized = targets.filter(
    ({ width, height }) => width < minimumCssPixels || height < minimumCssPixels
  );
  if (undersized.length > 0) {
    const details = undersized
      .map(({ text, width, height }) => `${JSON.stringify(text)} ${width.toFixed(1)}x${height.toFixed(1)}`)
      .join(", ");
    fail(`${label} has targets smaller than ${minimumCssPixels}px: ${details}`);
  }
}

async function assertNoHorizontalOverflow(page, label, { scriptsEnabled = true } = {}) {
  // Chromium can report a transient min-content width while React commits the
  // archive and the platform's system fonts finish resolving. Measure only
  // after the rendered layout has crossed two animation frames; a persistent
  // overflow still fails with the exact elements that escaped the viewport.
  if (scriptsEnabled) {
    await page.evaluate(async () => {
      await document.fonts?.ready;
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
  } else {
    // A script-disabled document never fires animation callbacks. Wait for
    // stylesheets and let the geometry reads below force layout instead.
    await page.waitForLoadState("load");
  }

  const measurement = await page.evaluate(() => {
    const viewportWidth = window.innerWidth;
    const scrollWidth = Math.max(document.body.scrollWidth, document.documentElement.scrollWidth);
    const clientWidth = document.documentElement.clientWidth;
    const overflowing = [...document.querySelectorAll("body *")].filter(
      (element) => element.getBoundingClientRect().right > viewportWidth + 1
    );
    const overflowingSet = new Set(overflowing);
    const describe = (element) => {
      const bounds = element.getBoundingClientRect();
      const className = typeof element.className === "string" ? element.className.trim() : "";
      const text = element.textContent?.replace(/\s+/g, " ").trim().slice(0, 80) || "";
      const font = getComputedStyle(element).fontFamily.slice(0, 48);
      // A leaf offender (no overflowing child) is the element actually forcing
      // the width; containers above it merely inherit the damage.
      const leaf = ![...element.children].some((child) => overflowingSet.has(child));
      return {
        element: `${element.tagName.toLowerCase()}${className ? `.${className.split(/\s+/).join(".")}` : ""}`,
        text,
        leaf,
        font,
        left: Math.round(bounds.left * 10) / 10,
        right: Math.round(bounds.right * 10) / 10,
        width: Math.round(bounds.width * 10) / 10
      };
    };
    const leaves = overflowing.filter((element) => ![...element.children].some((child) => overflowingSet.has(child)));
    const offenders = [...new Set([...leaves, ...overflowing])].slice(0, 6).map(describe);
    // Ancestor chain of the first leaf: an offender wider than every ancestor
    // implicates a sizing rule (or transform) between it and the page shell.
    const ancestry = [];
    for (let node = leaves[0]?.parentElement; node && node !== document.documentElement && ancestry.length < 8; node = node.parentElement) {
      const bounds = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      const className = typeof node.className === "string" && node.className.trim()
        ? `.${node.className.trim().split(/\s+/).join(".")}`
        : "";
      ancestry.push(
        `${node.tagName.toLowerCase()}${className} w=${Math.round(bounds.width * 10) / 10} ` +
          `pad=${style.paddingLeft}/${style.paddingRight} disp=${style.display} cols=${style.gridTemplateColumns.slice(0, 40)}`
      );
    }
    // Layout-context probes: whether the mobile collapse actually applied,
    // and whether every stylesheet is present and readable when it did not.
    const workbench = document.querySelector(".scan-workbench");
    const workbenchColumns = workbench ? getComputedStyle(workbench).gridTemplateColumns : "absent";
    const narrowMediaMatches = matchMedia("(max-width: 1100px)").matches;
    let ruleCount = 0;
    let unreadableSheets = 0;
    for (const sheet of document.styleSheets) {
      try {
        ruleCount += sheet.cssRules.length;
      } catch {
        unreadableSheets += 1;
      }
    }
    return {
      viewportWidth,
      scrollWidth,
      clientWidth,
      dpr: window.devicePixelRatio,
      offenders,
      ancestry,
      workbenchColumns,
      narrowMediaMatches,
      sheets: document.styleSheets.length,
      ruleCount,
      unreadableSheets
    };
  });

  if (measurement.scrollWidth <= measurement.viewportWidth + 1) return;
  const details = measurement.offenders
    .map(({ element, text, leaf, font, left, right, width }) =>
      `${leaf ? "LEAF " : ""}${element}${text ? ` text=${JSON.stringify(text)}` : ""}` +
      ` font=${JSON.stringify(font)} left=${left} right=${right} width=${width}`
    )
    .join("; ");
  fail(
    `${label} has page-level horizontal overflow ` +
      `(viewport=${measurement.viewportWidth}, client=${measurement.clientWidth}, ` +
      `scroll=${measurement.scrollWidth}, dpr=${measurement.dpr}, ` +
      `workbench=${JSON.stringify(measurement.workbenchColumns)}, mq1100=${measurement.narrowMediaMatches}, ` +
      `sheets=${measurement.sheets}, rules=${measurement.ruleCount}, unreadable=${measurement.unreadableSheets}` +
      `${details ? `; ${details}` : ""}; ancestry: ${measurement.ancestry.join(" | ")})`
  );
}

function searchableReportText(report) {
  return `${report.title} ${report.domain} ${report.requestedUrl}`.toLowerCase();
}

function contentType(filePath) {
  const basename = path.basename(filePath);
  if (basename === "opengraph-image") return "image/png";
  const extension = path.extname(filePath);
  if (extension === ".html") return "text/html; charset=utf-8";
  if (extension === ".js") return "text/javascript; charset=utf-8";
  if (extension === ".css") return "text/css; charset=utf-8";
  if (extension === ".json") return "application/json; charset=utf-8";
  if (extension === ".svg") return "image/svg+xml";
  if (extension === ".txt") return "text/plain; charset=utf-8";
  if (extension === ".md") return "text/markdown; charset=utf-8";
  return "application/octet-stream";
}

function normalizeBasePath(value) {
  if (!value) return "";
  const trimmed = value.trim();
  if (!trimmed || trimmed === "/") return "";
  const withSlash = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return withSlash.replace(/\/+$/, "");
}

function inferredGithubPagesBasePath() {
  const repository = process.env.GITHUB_REPOSITORY?.split("/")[1];
  if (!repository || repository.endsWith(".github.io")) return "";
  return `/${repository}`;
}

function expectedBuildCommit() {
  return resolveExactStaticDeploymentCommit({ cwd: rootDir });
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(error instanceof Error ? error.stack || message : message);
  // Surface the failing check as a checks-API annotation so a red required
  // gate is diagnosable from the public run summary, not only from
  // authenticated log access.
  if (process.env.GITHUB_ACTIONS === "true") {
    console.error(`::error title=Static export smoke failed::${annotationText(message)}`);
  }
  process.exit(1);
});

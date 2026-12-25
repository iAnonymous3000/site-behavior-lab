import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import playwrightPackage from "playwright/package.json" with { type: "json" };
import { REPORT_PDF_MAX_BYTES } from "../lib/report-pdf-limits.ts";
import { LOAD_OUTCOMES_V3, SCAN_REPORT_V3_SCHEMA_VERSION as scanReportSchemaVersion } from "../lib/v3/schema.ts";
import { assertEarlyEvidenceTabs, assertV3PdfContrast, assertV3ReportAcceptance, openV3Exports, pdfText } from "./v3-report-acceptance.mjs";
import {
  readResponseBytesWithinLimit,
  readResponseJsonWithinLimit,
  readResponseTextWithinLimit,
  withHttpOperationDeadline
} from "./http-response.mjs";

const baseUrl = process.env.BASE_URL || "http://127.0.0.1:3000";
const scanAccessToken = process.env.SMOKE_SCAN_ACCESS_TOKEN || process.env.SITE_BEHAVIOR_LAB_SCAN_ACCESS_TOKEN || "";
const scanOperationTimeoutMs = 5 * 60_000;
const controlOperationTimeoutMs = 30_000;
const jsonResponseMaxBytes = 32 * 1024 * 1024;
const htmlResponseMaxBytes = 16 * 1024 * 1024;

function pass(message) {
  console.log(`PASS ${message}`);
}

function fail(message) {
  throw new Error(message);
}

async function postScan(body) {
  const { value } = await submitScan(JSON.stringify(body));
  return value;
}

async function submitScan(body) {
  const headers = { "content-type": "application/json" };
  if (scanAccessToken) headers["x-site-behavior-lab-access-token"] = scanAccessToken;

  return requestJson(
    `${baseUrl}/api/v3/scan`,
    {
      method: "POST",
      headers,
      body
    },
    "/api/v3/scan",
    scanOperationTimeoutMs
  );
}

async function requestJson(url, init, label, timeoutMs = controlOperationTimeoutMs) {
  return withHttpOperationDeadline(
    { timeoutMs, label },
    async (signal) => {
      const response = await fetch(url, { ...init, redirect: "error", signal });
      const contentType = response.headers.get("content-type") || "";
      if (!contentType.includes("application/json")) {
        fail(`${label} returned ${response.status} with non-JSON content`);
      }
      try {
        const value = await readResponseJsonWithinLimit(response, {
          maxBytes: jsonResponseMaxBytes,
          label
        });
        return { response, value };
      } catch (error) {
        if (error instanceof RangeError) fail(error.message);
        if (error instanceof SyntaxError) fail(`${label} returned malformed JSON`);
        throw error;
      }
    }
  );
}

async function requestBytes(
  url,
  init,
  label,
  maxBytes = REPORT_PDF_MAX_BYTES,
  timeoutMs = controlOperationTimeoutMs
) {
  return withHttpOperationDeadline(
    { timeoutMs, label },
    async (signal) => {
      const response = await fetch(url, { ...init, redirect: "error", signal });
      const bytes = await readResponseBytesWithinLimit(response, { maxBytes, label });
      return { response, bytes: Buffer.from(bytes) };
    }
  );
}

async function requestText(
  url,
  init,
  label,
  maxBytes = htmlResponseMaxBytes,
  timeoutMs = controlOperationTimeoutMs
) {
  return withHttpOperationDeadline(
    { timeoutMs, label },
    async (signal) => {
      const response = await fetch(url, { ...init, redirect: "error", signal });
      const text = await readResponseTextWithinLimit(response, { maxBytes, label });
      return { response, text };
    }
  );
}

// Keep every later check on the same site. Retry only actual target failures,
// never a malformed report, an access error, or a missing API contract.
export async function selectSmokeTarget(submit = submitScan) {
  for (const target of ["https://example.com/", "https://sitebehavior.org/"]) {
    const { response, value } = await submit(JSON.stringify({
      url: target + "?token=smoke-secret#frag",
      device: "desktop", gpcEnabled: true, consentMode: "observe"
    }));
    if (JSON.stringify(value)?.includes("smoke-secret")) fail("v3 scan response retained a private URL value");
    if (response.status === 502 || response.status === 504) continue;
    const outcome = value?.report?.leadArm?.loadOutcome;
    if (response.status !== 200 || value?.ok !== true ||
        value.report?.schemaVersion !== scanReportSchemaVersion || !LOAD_OUTCOMES_V3.includes(outcome)) {
      fail(`clean scan returned an invalid response (HTTP ${response.status})`);
    }
    if (outcome === "ok") return { target, clean: value };
  }
  fail("clean scan failed on every candidate target");
}

async function apiChecks() {
  const { value: health } = await requestJson(`${baseUrl}/api/health`, {}, "/api/health");
  if (!health.ok || !health.checks?.reportStore || !Array.isArray(health.warnings)) {
    fail("health endpoint did not return runtime status");
  }
  pass("API exposes runtime health status");

  const { target, clean } = await selectSmokeTarget();
  const cleanReport = clean.report;
  const requests = cleanReport.leadArm.summary?.totalRequests;
  if (cleanReport.leadArm.httpStatus !== 200 || !Number.isSafeInteger(requests) || requests < 1) {
    fail(`clean page v3 scan did not produce a successful report: ${smokeResponseSummary(clean)}`);
  }
  if (
    !cleanReport.provenance?.engineVersions?.chromium ||
    !cleanReport.provenance?.timezone ||
    cleanReport.provenance?.locale !== "en-US" ||
    !cleanReport.provenance?.egressRegion
  ) {
    fail("v3 scan report did not include deterministic browser conditions and provenance");
  }
  if (
    cleanReport.leadArm.keystrokes?.fieldsTyped === 0 &&
    cleanReport.leadArm.probes?.keystrokes?.status === "complete"
  ) {
    fail("v3 scan report marked probes.keystrokes complete despite 0 fields typed");
  }
  if (
    clean.sharePath !== `/v3/reports/${clean.reportId}` ||
    clean.apiPath !== `/api/v3/reports/${clean.reportId}` ||
    clean.pdfPath !== `/api/v3/reports/${clean.reportId}/pdf`
  ) {
    fail("v3 scan report did not include expected share, API, and PDF paths");
  }
  const { value: savedClean } = await requestJson(
    `${baseUrl}${clean.apiPath}`,
    {},
    clean.apiPath
  );
  if (savedClean.schemaVersion !== scanReportSchemaVersion || savedClean.reportId !== clean.reportId) {
    fail("saved v3 report JSON endpoint did not return the scan report");
  }
  const { response: cleanPdf, bytes: cleanPdfBytes } = await requestBytes(
    `${baseUrl}${clean.pdfPath}`,
    { headers: { accept: "application/pdf" } },
    clean.pdfPath
  );
  if (!cleanPdf.ok || !cleanPdfBytes.subarray(0, 5).equals(Buffer.from("%PDF-"))) {
    fail(`saved v3 report PDF endpoint failed (${cleanPdf.status})`);
  }
  pass("API scans a clean page via /api/v3/scan and serves JSON + PDF readback");

  const comparison = await postScan({
    url: target,
    device: "desktop",
    gpcEnabled: false,
    consentMode: "observe",
    comparisons: ["gpc"]
  });
  const compReport = comparison.report;
  if (
    !comparison.ok ||
    !compReport ||
    compReport.schemaVersion !== scanReportSchemaVersion ||
    compReport.leadArm?.conditions?.gpcEnabled !== false ||
    !Array.isArray(compReport.comparisonArms) ||
    compReport.comparisonArms.length !== 1 ||
    compReport.comparisonArms[0]?.conditions?.gpcEnabled !== true ||
    !Array.isArray(compReport.comparisons) ||
    compReport.comparisons.length !== 1 ||
    compReport.comparisons[0]?.axis !== "gpc" ||
    comparison.sharePath !== `/v3/reports/${comparison.reportId}`
  ) {
    fail(`v3 GPC comparison scan did not produce a saved off/on report: ${smokeResponseSummary(comparison)}`);
  }
  const { value: savedComparison } = await requestJson(
    `${baseUrl}${comparison.apiPath}`,
    {},
    comparison.apiPath
  );
  assert.equal(savedComparison.reportId, comparison.reportId);
  assert.deepEqual(savedComparison, compReport, "the saved comparison must preserve the public scan result");
  pass("API runs a v3 GPC comparison");

  const privateTarget = await postScan({
    url: "http://127.0.0.1:3000",
    device: "desktop",
    gpcEnabled: true,
    consentMode: "observe"
  });
  if (privateTarget.ok || privateTarget.cause !== "private-target" || !privateTarget.error.includes("Local and private")) {
    fail("private localhost target was not blocked");
  }
  pass("API blocks localhost/private targets");

  const fileUrl = await postScan({
    url: "file:///etc/passwd",
    device: "desktop",
    gpcEnabled: true,
    consentMode: "observe"
  });
  if (fileUrl.ok || !fileUrl.error.includes("Only HTTP and HTTPS")) {
    fail("unsupported protocol was not rejected correctly");
  }
  pass("API rejects non-HTTP protocols");

  const customPort = await postScan({
    url: "https://example.com:8443",
    device: "desktop",
    gpcEnabled: true,
    consentMode: "observe"
  });
  if (customPort.ok || !customPort.error.includes("standard HTTP and HTTPS ports")) {
    fail("custom port was not rejected correctly");
  }
  pass("API rejects custom ports");

  const { value: malformedJson } = await submitScan("{");
  if (malformedJson.ok || malformedJson.error !== "Request body must be valid JSON.") {
    fail("malformed JSON did not get a sanitized client error");
  }
  pass("API rejects malformed JSON cleanly");

  // Historical committed archive permalinks and API readback remain usable.
  const historicalIndex = JSON.parse(
    readFileSync(path.join(process.cwd(), "public", "reports", "index.json"), "utf8")
  );
  const historicalId = historicalIndex.reports[0]?.id;
  if (!historicalId) fail("historical report index has no entries");
  const { value: historicalJson } = await requestJson(
    `${baseUrl}/api/reports/${historicalId}`,
    {},
    `/api/reports/${historicalId}`
  );
  if (historicalJson.share?.id !== historicalId && historicalJson.id !== historicalId) {
    fail(`historical report API readback for ${historicalId} did not match`);
  }
  const { response: historicalPage, text: historicalHtml } = await requestText(
    `${baseUrl}/reports/${historicalId}`,
    {},
    `/reports/${historicalId}`
  );
  if (!historicalPage.ok || !historicalHtml.includes(historicalId)) {
    fail(`historical report permalink /reports/${historicalId} failed (${historicalPage.status})`);
  }
  pass("historical committed report API and permalink remain readable");
  return target;
}

function smokeResponseSummary(value) {
  if (!value || typeof value !== "object") return JSON.stringify(value);
  return JSON.stringify({
    ok: value.ok,
    error: value.error,
    reportId: value.reportId,
    schemaVersion: value.report?.schemaVersion ?? value.schemaVersion,
    loadOutcome: value.report?.leadArm?.loadOutcome,
    httpStatus: value.report?.leadArm?.httpStatus,
    totalRequests: value.report?.leadArm?.summary?.totalRequests ?? value.summary?.totalRequests
  });
}

/**
 * A scan link that asks for Blocker (`#scan?url=...&mode=shields`, what a
 * fresh result's "Compare with blocking on" mints) against this scanner's own
 * health: the form keeps the URL, selects Blocker once health offers it, or
 * keeps Single beside the run control's note if it does not, and sends no
 * scan request. Nothing here scans: the button is never pressed.
 */
async function modeLinkChecks(browser, target) {
  const { value: health } = await requestJson(`${baseUrl}/api/health`, {}, "/api/health");
  const offered = health?.capabilities?.shieldsComparison === true;
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const scanRequests = [];
  page.on("request", (request) => {
    const pathname = new URL(request.url()).pathname;
    if (pathname.startsWith("/api/scan") || pathname.startsWith("/api/v3/scan")) {
      scanRequests.push(`${request.method()} ${request.url()}`);
    }
  });
  try {
    await page.goto(`${baseUrl}/#scan?url=${encodeURIComponent(target)}&mode=shields`, { waitUntil: "networkidle" });
    await page.waitForFunction((value) => document.getElementById("url")?.value === value, target, { timeout: 10_000 });
    await page.locator(".run-mode-checking").waitFor({ state: "detached", timeout: 30_000 });
    const pressed = (name) => page.getByRole("button", { name, exact: true }).getAttribute("aria-pressed");
    if (offered) {
      await page.waitForFunction(
        () => document.querySelector('button[aria-label="Blocker comparison (Brave Shields)"]')?.getAttribute("aria-pressed") === "true",
        null,
        { timeout: 10_000 }
      );
    } else if ((await pressed("Single")) !== "true") {
      fail("a mode link the scanner cannot run did not leave Single selected");
    }
    await page.waitForTimeout(1_500);
    if (scanRequests.length !== 0) fail(`a mode link sent a scan request on its own: ${scanRequests.join(", ")}`);
    if (!(await page.evaluate(() => window.location.href)).endsWith("#scan")) fail("a mode link stayed in the address");
    pass(offered ? "a mode=shields link selects Blocker once health offers it, and sends nothing" : "a mode=shields link keeps Single when health lacks Blocker, and sends nothing");
  } finally {
    await page.close();
  }
}

async function uiChecks(target) {
  const { hostname } = new URL(target);
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();

  try {
    await assertV3ReportAcceptance(browser, baseUrl);
    pass("controlled v3 observations survive JSON download and reopen, print, PDF and offline CLI verification");
    await modeLinkChecks(browser, target);
    await page.goto(baseUrl, { waitUntil: "networkidle" });
    await expectText(page.locator("h1"), "See what a site does.");
    pass("home page renders tagline");


    const v3PostPromise = page.waitForRequest(
      (request) => request.method() === "POST" && new URL(request.url()).pathname === "/api/v3/scan"
    );
    await page.fill("#url", target);
    await confirmPlan(page, 1);
    const loadingState = page.locator(".loading-state");
    await loadingState.waitFor({ state: "visible", timeout: 5_000 });
    const loadingSemantics = await loadingState.evaluate((element) => ({
      rootRole: element.getAttribute("role"),
      announcements: Array.from(element.querySelectorAll('[role="status"]')).map((node) => node.textContent)
    }));
    if (loadingSemantics.rootRole === "status") {
      fail("the loading panel root is a live status region");
    }
    if (loadingSemantics.announcements.length !== 1) fail("scan loading state lacks its bounded status announcement");
    await v3PostPromise;
    pass("homepage scan submits directly to POST /api/v3/scan with bounded status announcement");

    await waitForV3ReportOrError(page, 60_000);
    await expectText(page.locator('[data-report-v3="true"]'), hostname);
    await page.getByRole("button", { name: /Visit Scope & Provenance/i }).click();
    await expectText(page.locator('[data-report-v3="true"]'), `Playwright: ${playwrightPackage.version}`);
    await assertV3PdfContrast(page, "embedded");
    pass("desktop UI renders live v3 scan report");

    await page.getByRole("button", { name: "GPC diff" }).click();
    await confirmPlan(page, 2);
    await waitForV3ReportOrError(page, 90_000);
    await expectText(page.locator("#report"), "Visit comparisons");
    await expectText(page.locator("#report"), "Global Privacy Control (Sec-GPC: 1)");
    pass("desktop UI renders v3 GPC comparison");

    await openV3Exports(page);
    const shareHref = await page.getByRole("link", { name: "Open permalink" }).getAttribute("href");
    if (!shareHref || !shareHref.startsWith("/v3/reports/")) {
      fail(`v3 share permalink was not rendered: ${shareHref}`);
    }

    // The anchor navigates with a relative path, but the copy button must write a
    // complete, pasteable URL, guard against regressing to the relative path.
    await page.evaluate(() => {
      window.__copiedShareLink = null;
      navigator.clipboard.writeText = (text) => {
        window.__copiedShareLink = text;
        return Promise.resolve();
      };
    });
    // Matched on the "share link" part only: the control's accessible name has to
    // contain its visible label ("Copy link" / "Copied"), so it changes as the
    // button changes state and must not be pinned as one exact sentence here.
    await page.getByRole("button", { name: /share link/i }).click();
    const copiedShareLink = await page.evaluate(() => window.__copiedShareLink);
    if (!copiedShareLink || !/^https?:\/\/.+\/v3\/reports\//.test(copiedShareLink)) {
      fail(`copy share link wrote a non-absolute URL: ${copiedShareLink}`);
    }
    if (!copiedShareLink.endsWith(shareHref)) {
      fail("copied share link does not resolve to the v3 share permalink");
    }
    pass("copy share link writes an absolute v3 report URL");

    await page.goto(`${baseUrl}${shareHref}`, { waitUntil: "networkidle" });
    await page.waitForSelector('[data-report-v3="true"]', { timeout: 30_000 });
    await expectText(page.locator('[data-report-v3="true"]'), hostname);
    await expectText(page.locator("main"), "Global Privacy Control (Sec-GPC: 1)");
    await assertV3PdfContrast(page, "permalink");
    pass("v3 share permalink renders saved comparison report");
    await assertEarlyEvidenceTabs(browser, `${baseUrl}${shareHref}`);
    pass("v3 permalink keeps the first tap and keyboard selection while application scripts load");

    const reportId = shareHref.replace(/^\/v3\/reports\//, "").replace(/\/.*$/, "");
    const { value: savedV3Json } = await requestJson(
      `${baseUrl}/api/v3/reports/${reportId}`,
      {},
      `/api/v3/reports/${reportId}`
    );
    if (savedV3Json.schemaVersion !== 3 || savedV3Json.reportId !== reportId) {
      fail("saved v3 report JSON readback did not match");
    }
    const { response: pdfRes, bytes: pdfBuf } = await requestBytes(
      `${baseUrl}/api/v3/reports/${reportId}/pdf`,
      { headers: { accept: "application/pdf" } },
      `/api/v3/reports/${reportId}/pdf`
    );
    if (!pdfRes.ok || !pdfBuf.subarray(0, 5).equals(Buffer.from("%PDF-"))) {
      fail(`v3 PDF export failed (${pdfRes.status})`);
    }
    const printed = (await pdfText(pdfBuf)).replace(/\s/g, "");
    assert.ok(printed.includes(reportId), "the PDF belongs to a different report");
    assert.match(printed, /GPCoff/);
    assert.match(printed, /GPCon/);
    assert.ok(printed.includes(`${savedV3Json.comparisons.length}of1comparisonavailable`), "PDF and JSON disagree on coverage");
    pass("v3 saved report JSON and PDF agree on identity, GPC conditions and comparison availability");

    // A literal private address must stop at the field. The API check above
    // exercises the independent server refusal without going through the form.
    await page.goto(baseUrl, { waitUntil: "networkidle" });
    const privateUrl = "http://127.0.0.1:3000";
    let privateSubmissions = 0;
    const countSubmissions = (request) => {
      if (request.method() === "POST" && new URL(request.url()).pathname === "/api/v3/scan") privateSubmissions++;
    };
    page.on("request", countSubmissions);
    await page.fill("#url", privateUrl);
    await page.getByRole("button", { name: "Plan visit", exact: true }).click();
    await expectText(page.locator('#url-error[role="alert"]'), "Enter a valid public URL");
    const field = page.locator('#url:focus[aria-invalid="true"][aria-describedby~="url-error"]');
    await field.waitFor({ timeout: 10_000 });
    assert.equal(await field.inputValue(), privateUrl);
    assert.equal(await page.locator("#visit-heading, .error-banner").count(), 0);
    page.off("request", countSubmissions);
    assert.equal(privateSubmissions, 0, "form submitted a private address");
    pass("UI rejects a private address in the field before review or submission");

    await page.setViewportSize({ width: 390, height: 900 });
    await page.goto(baseUrl, { waitUntil: "networkidle" });
    const homeOverflow = await hasHorizontalOverflow(page);
    if (homeOverflow) fail("mobile home layout has page-level horizontal overflow");
    pass("mobile home layout fits viewport");

    await page.fill("#url", target);
    await confirmPlan(page, 1);
    await waitForV3ReportOrError(page, 60_000);
    const reportOverflow = await hasHorizontalOverflow(page);
    if (reportOverflow) fail("mobile v3 report has page-level horizontal overflow");
    pass("mobile v3 report layout fits viewport");

    // Wide evidence can scroll within a region, never off the side of the page.
    const historicalIndex = JSON.parse(
      readFileSync(path.join(process.cwd(), "public", "reports", "index.json"), "utf8")
    );
    const historicalId = historicalIndex.reports[0]?.id;
    if (!historicalId) fail("historical report index has no entries");
    await page.goto(`${baseUrl}/reports/${historicalId}/print/`, { waitUntil: "networkidle" });
    await page.waitForFunction(() => document.documentElement.dataset.reportPrintReady === "true", null, { timeout: 30_000 });
    for (const width of [390, 768]) {
      await page.setViewportSize({ width, height: 900 });
      if (await hasHorizontalOverflow(page)) fail(`historical printable report overflows at ${width}px`);
      const clipped = await page.locator(".causal-graph-scroll").evaluateAll(maps =>
        maps.some(map => map.scrollWidth > map.clientWidth &&
          (map.tabIndex < 0 || !["auto", "scroll"].includes(getComputedStyle(map).overflowX)))
      );
      assert.equal(clipped, false, "wide attribution map must be reachable by keyboard");
    }
    const sections = await page.locator(".print-visit").evaluateAll(visits => visits.map(visit => ({
      visitHeadings: visit.querySelectorAll("h2").length,
      titles: [...visit.querySelectorAll("h3")].map(heading => heading.textContent?.trim())
    })));
    const expected = historicalIndex.reports[0].reportType === "comparison" ? 2 : 1;
    if (sections.length !== expected || sections.some(({ visitHeadings, titles }) =>
      visitHeadings !== 1 || !titles.includes("Domain evidence") || !titles.includes("Request log"))) {
      fail("printable evidence headings do not nest under each visit");
    }
    pass("historical printable report fits phone and tablet screens and groups evidence by visit");
  } finally {
    await browser.close();
  }
}

async function confirmPlan(page, count) {
  await page.getByRole("button", { name: /^Plan (a new )?visit$/ }).click();
  const review = page.getByRole("region", { name: "Review your visit" });
  await expectText(review, "Typing is off.");
  if (scanAccessToken) await review.getByLabel("Scanner access key").fill(scanAccessToken);
  const name = count === 1 ? "Start 1 visit" : "Start 2 visits";
  await review.getByRole("button", { name, exact: true }).click();
}

async function waitForV3ReportOrError(page, timeout) {
  const state = await Promise.race([
    page.waitForSelector('[data-report-v3="true"]', { timeout }).then(() => "report"),
    page.waitForSelector(".error-banner", { timeout }).then(() => "error")
  ]);

  if (state === "error") {
    const errorText = await page.locator(".error-banner").innerText();
    fail(`report did not render: ${errorText}`);
  }
}

async function expectText(locator, expected) {
  const text = await locator.textContent();
  if (!text || !text.includes(expected)) {
    fail(`expected text "${expected}" was not found`);
  }
}

async function hasHorizontalOverflow(page) {
  return page.evaluate(() => Math.max(document.body.scrollWidth, document.documentElement.scrollWidth) > window.innerWidth + 1);
}

if (import.meta.main) {
  const target = await apiChecks();
  await uiChecks(target);
  console.log("Site Behavior Lab smoke tests passed.");
}

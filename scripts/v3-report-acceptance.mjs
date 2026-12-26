import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { chromium } from "playwright";

const require = createRequire(import.meta.url);
const secret = "v3-query-canary";

// Use a real scanner and independent HTTP receipts. Only the baseline receives
// the two optional scripts. Without a blocker there must be no third visit.
async function capture({ scanSiteV3, closeSharedBrowserV3 }) {
  const receipts = [];
  const server = createServer((req, res) => {
    const gpc = req.headers["sec-gpc"] === "1";
    receipts.push([gpc, req.url]);
    res.setHeader("Cache-Control", "no-store");
    if (req.url.startsWith("/?")) {
      res.setHeader("Content-Type", "text/html");
      res.end(`<!doctype html><link rel="icon" href="data:,"><title>Store</title><h1>Store</h1>
        <script src="/control.js"></script>
        ${gpc ? "" : `<script src="/extra.js"></script><script src="http://a.localhost:${server.address().port}/third.js"></script>`}`);
    } else {
      res.setHeader("Content-Type", "application/javascript");
      res.end("/* served */");
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const target = `/?token=${secret}`;
    const report = await scanSiteV3({
      url: `http://127.0.0.1:${server.address().port}${target}`,
      comparisons: ["gpc", "shields-standard"], scrollCheck: false, activeInputProbe: false, policyCheck: false
    }, {
      allowLoopbackFixture: true, adblockEngine: null,
      resolveCnameChain: async () => ({ chain: [], terminated: true }), passiveDwellMs: 350
    });
    const requests = (enabled) => receipts.filter(([gpc]) => gpc === enabled).map(([, url]) => url).sort();
    assert.deepEqual(requests(false), [target, "/control.js", "/extra.js", "/third.js"]);
    assert.deepEqual(requests(true), [target, "/control.js"]);
    assert.ok(!JSON.stringify(report).includes(secret), "the scanner retained a query value");
    return report;
  } finally {
    await Promise.all([closeSharedBrowserV3(), new Promise((resolve) => server.close(resolve))]);
  }
}

export async function pdfText(bytes) {
  const task = getDocument({ data: new Uint8Array(bytes), useSystemFonts: false, useWasm: false });
  try {
    const pdf = await task.promise;
    const lines = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      lines.push(content.items.map((item) => item.str ?? "").join(" "));
    }
    return lines.join("\n");
  } finally {
    await task.destroy();
  }
}

// The oracle is the server plan above, never another rendering of the report.
// Chromium may split one word or an identifier across multiple PDF text runs.
function checkMeaning(text, id, surface) {
  const compact = text.replace(/[\s*|`]/g, "");
  for (const phrase of [
    id, "2 of 3 visits measured", "1 of 2 comparisons available", "cannot establish cause and effect",
    "GPC off, Shields off", "GPC on, Shields off", "GPC off, Shields standard",
    "Cookie difference withheld", "cookie recording limit", "Not compared (visit did not run"
  ]) {
    assert.ok(compact.includes(phrase.replace(/\s/g, "")), `${surface} missing ${phrase}`);
  }
  assert.ok(!compact.includes(secret), `${surface} leaked a query value`);
  if (surface !== "browser") {
    assert.match(compact, /gpc-2-1Notcomparable0/, `${surface} comparison table`);
    assert.doesNotMatch(compact, /shields-standard(?:[+-]?\d|nochange)/i, `${surface} invented a Shields result`);
  }
}

export async function openV3Exports(page) {
  const exports = page.locator('[data-report-v3="true"] details[data-v3-exports]');
  const summary = exports.locator("summary");
  await summary.waitFor({ state: "visible" });
  assert.match((await summary.innerText()).trim(), /^(Share or export|Export a copy)$/);
  if (!await exports.evaluate(node => node.open)) {
    await summary.focus();
    await page.keyboard.press("Enter");
    assert.ok(await exports.evaluate(node => node.open), "keyboard did not open the export controls");
  }
}

// The hosted action is a link, so shell link rules can override its label
// even when the local print button and the palette both pass.
export async function assertV3PdfContrast(page, view) {
  await openV3Exports(page);
  const report = page.locator('[data-report-v3="true"]');
  const action = view === "local"
    ? report.getByRole("button", { name: "Print / Save PDF", exact: true })
    : report.getByRole("link", { name: /^PDF\b/ });
  await assertV3ActionContrast(action, `${view} PDF action`);
}

export async function assertV3ActionContrast(action, name) {
  assert.ok(await action.isVisible(), `${name} is hidden or missing`);
  const samples = await action.evaluate((element) => {
    const root = document.documentElement;
    const previous = root.dataset.theme;
    try {
      return ["light", "dark"].map((theme) => {
        root.dataset.theme = theme;
        const { colorScheme, color, backgroundColor, backgroundImage, opacity } = getComputedStyle(element);
        return { theme, colorScheme, color, backgroundColor, backgroundImage, opacity };
      });
    } finally {
      if (previous === undefined) delete root.dataset.theme;
      else root.dataset.theme = previous;
    }
  });
  function luminance(rgb) {
    const channels = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(rgb);
    assert.ok(channels, `${name} requires a solid opaque color, got ${rgb}`);
    const [r, g, b] = channels.slice(1).map((value) => {
      const channel = Number(value) / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  for (const { theme, colorScheme, color, backgroundColor, backgroundImage, opacity } of samples) {
    const label = `${name} in ${theme} mode`;
    assert.equal(colorScheme, theme, `${label} did not switch themes`);
    assert.equal(backgroundImage, "none", `${label} needs a solid background`);
    assert.equal(opacity, "1", `${label} needs opaque text and fill`);
    const ink = luminance(color);
    const fill = luminance(backgroundColor);
    const ratio = (Math.max(ink, fill) + 0.05) / (Math.min(ink, fill) + 0.05);
    assert.ok(ratio >= 4.5, `${label} contrast is ${ratio.toFixed(2)}:1 (${color} on ${backgroundColor})`);
  }
}

// Hold the application scripts instead of relying on a timing race. The
// server-rendered requests and real controls must be usable in this interval.
export async function assertEarlyEvidenceTabs(browser, url) {
  for (const input of ["touch", "keyboard"]) {
    const page = await browser.newPage({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
    const { promise, resolve: release } = Promise.withResolvers();
    try {
      let held = 0;
      await page.route("**/_next/**/*.js*", async (route) => {
        held++;
        await promise;
        await route.continue();
      });
      await page.goto(url, { waitUntil: "commit" });
      const tab = (name) => page.locator(`#v3-tab-${name}`);
      const panel = page.getByRole("tabpanel");
      await panel.waitFor();
      assert.equal(await panel.getAttribute("aria-labelledby"), "v3-tab-requests");
      assert.ok(held > 0, "the test must hold the application scripts before activation");
      const target = input === "touch" ? "beacons" : "policy";
      if (input === "touch") {
        await tab(target).tap();
      } else {
        await tab("requests").press("ArrowRight");
        assert.ok(await tab("beacons").evaluate((button) => button === document.activeElement));
        await page.keyboard.press("End");
      }
      assert.ok(await tab(target).evaluate((button) => button === document.activeElement));
      release();
      await page.locator(`#v3-panel-${target}`).waitFor();
      assert.equal(await tab(target).getAttribute("aria-selected"), "true");
      assert.equal(await panel.getAttribute("aria-labelledby"), `v3-tab-${target}`);
      assert.ok(await tab(target).evaluate((button) => button === document.activeElement && button.tabIndex === 0));
      await page.keyboard.press("Home");
      await page.locator("#v3-panel-requests").waitFor();
      assert.equal(await tab("requests").getAttribute("aria-selected"), "true");
    } finally {
      release();
      await page.close();
    }
  }
}

// Open an immutable comparison in a fresh tab. A matching address bar
// alone is insufficient if the selected visit or panel is still the first.
export async function assertLinkedVisit(browser, url) {
  const page = await browser.newPage({ viewport: { width: 375, height: 740 }, reducedMotion: "reduce" });
  const target = url + "#v3-tab-policy-visit-2";
  async function check() {
    await page.locator('#v3-tab-policy[aria-selected="true"]:focus').waitFor();
    assert.equal(page.url(), target);
    const panel = page.getByRole("tabpanel");
    assert.equal(await panel.getAttribute("id"), "v3-panel-policy");
    assert.match(await panel.innerText(), /Visit 2 ·/);
  }
  try {
    await page.goto(target);
    await check();
    await page.reload();
    await check();
    await page.locator("#v3-tab-cookies").click();
    await page.locator("#v3-panel-cookies").waitFor();
    assert.equal(page.url(), url + "#v3-tab-cookies-visit-2");
    await page.goBack();
    await check();
    await page.goto(url + "#v3-tab-policy-visit-9999");
    await page.locator("#v3-link-warning:focus").waitFor();
  } finally {
    await page.close();
  }
}

async function selectReport(page, baseUrl, file) {
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  await page.getByText("Open report files, PageGraph captures, or comparison tools", { exact: true }).click();
  await page.locator("label.file-button", { hasText: "Open report file" }).first()
    .locator('input[type="file"]').setInputFiles(file);
  const scope = page.getByRole("button", { name: "Visit Scope & Provenance" });
  const error = page.getByRole("alert").filter({ hasText: "This report could not be opened." });
  await scope.or(error).first().waitFor({ state: "visible" });
  return { scope, error };
}

async function openReport(page, baseUrl, file, id) {
  const { scope, error } = await selectReport(page, baseUrl, file);
  assert.equal(await error.isVisible(), false, "the reader rejected a supported comparison");
  await scope.click();
  const report = page.locator("#report");
  await report.getByText(`Report ID: ${id}`, { exact: false }).first().waitFor();
  checkMeaning(await report.innerText(), id, "browser");
  const gpc = report.getByRole("button", { name: /GPC on, Shields off/ });
  assert.match(await gpc.innerText(), /Requests: -2\s*Third-party domains: -1\s*Cookies: Not comparable/);
  const unavailable = report.getByRole("button", { name: /GPC off, Shields standard/ });
  assert.match(await unavailable.innerText(), /Not compared/);
  assert.doesNotMatch(await unavailable.innerText(), /Requests:|Third-party domains:|Cookies:/);
}

async function cli(runSblCli, args, expectedCode = 0) {
  let output = "", errors = "";
  const code = await runSblCli(args, { stdout: (s) => { output += s; }, stderr: (s) => { errors += s; } });
  assert.equal(code, expectedCode, errors || output);
  return output;
}

export async function assertV3ReportAcceptance(browser, baseUrl) {
  // The Chromium CI job has no unit build. Keep the compile private to this
  // run, next to node_modules for resolution, even alongside npm run check.
  const root = path.resolve(import.meta.dirname, "..");
  await mkdir(path.join(root, "test-results"), { recursive: true });
  const dir = await mkdtemp(path.join(root, "test-results", "v3-roundtrip-"));
  let context;
  try {
    execFileSync(process.execPath, ["node_modules/typescript/bin/tsc", "-p", "tsconfig.test.json", "--outDir", dir],
      { cwd: root, stdio: "inherit" });
    const load = (name) => require(path.join(dir, "lib/v3", name));
    const report = await capture(load("scanner"));
    const id = report.reportId;
    const [gpc, unavailable] = report.comparisonArms;
    assert.equal(unavailable.probes.network.reason, "adblock-engine-unavailable");
    assert.deepEqual(report.comparisons.map((row) => [row.axis, row.requestsDelta, row.thirdPartyDomainsDelta, row.cookiesDelta]),
      [["gpc", -2, -1, 0]]);

    // Inject a cookie coverage loss into the real pair. The earlier zero must
    // disappear without discarding the independently observed request change.
    gpc.probes.cookies = { status: "partial", reason: "cookie-cap-reached", omittedCount: 1 };
    const { reportV3Digest, serializePublicSeedReportV3 } = load("redaction");
    const { report: projected } = serializePublicSeedReportV3(report);
    assert.equal(projected.comparisons[0].cookiesDelta, null);
    const unsupported = path.join(dir, "unsupported.json");
    await writeFile(unsupported, JSON.stringify(report));
    context = await browser.newContext({ acceptDownloads: true });
    const page = await context.newPage();
    // An explicit zero contradicts the partial cookie probe. Both readers
    // must reject it before any projection can silently repair the claim.
    const { error, scope } = await selectReport(page, baseUrl, unsupported);
    assert.equal(await error.isVisible(), true, "the reader accepted an unsupported zero");
    assert.match(await error.innerText(), /The comparison does not match the evidence in the recorded visits/);
    assert.equal(await scope.count(), 0);
    assert.equal(await page.locator('[data-report-v3="true"]').count(), 0);

    // Change only the unsupported claim. Keep the real request and domain
    // counts, and exercise the browser's own projection on download.
    const supported = structuredClone(report);
    supported.comparisons[0].cookiesDelta = null;
    const input = path.join(dir, "supported.json");
    await writeFile(input, JSON.stringify(supported));
    await openReport(page, baseUrl, input, id);
    await openV3Exports(page);
    const pending = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download JSON", exact: true }).click();
    const file = await (await pending).path();
    const reopened = JSON.parse(await readFile(file, "utf8"));
    assert.deepEqual(reopened, projected, "download changed public report evidence");
    await openReport(page, baseUrl, file, id);
    await assertV3PdfContrast(page, "local");

    const popup = context.waitForEvent("page");
    await page.getByRole("button", { name: "Print HTML", exact: true }).click();
    const print = await popup;
    await print.getByRole("heading", { name: "Visit comparisons" }).waitFor();
    checkMeaning(await pdfText(await print.pdf({ format: "A4" })), id, "browser print");
    const serverPrint = await browser.newPage({ javaScriptEnabled: false, offline: true });
    try {
      const html = load("pdf/browser-rendering-pdf").renderReportV3PrintHtml(reopened);
      await serverPrint.setContent(html);
      checkMeaning(await pdfText(await serverPrint.pdf({ format: "A4" })), id, "server PDF template");

      // Baseline coverage precedes the comparisons. The last visit's own
      // limits must stay with both hashes, even when the footer alone would
      // overflow. Check the printed pages, independently of the HTML grouping.
      async function pressurePrint(source, pressure, digest, heading, detail) {
        await serverPrint.setContent(source.replace("</style>", pressure + "</style>"));
        const sheets = (await pdfText(await serverPrint.pdf({ format: "A4" })))
          .split("\n").map(sheet => sheet.replace(/\s/g, ""));
        const last = sheets.at(-1);
        for (const phrase of [heading, detail, "Missingobservationscannotestablishabsence",
          "PublicJSON.CanonicalSHA-256:" + digest, "Redactedsourcereport.CanonicalSHA-256:" + digest]) {
          assert.ok(last.includes(phrase), `Final PDF sheet missing ${phrase} under ${pressure}`);
        }
        assert.equal(sheets.join("").match(/CanonicalSHA-256:/g)?.length, 2);
        return sheets;
      }
      for (const pressure of [
        ".comparisons { break-before: page; min-height: 240mm; }",
        ".other:last-of-type { break-before: page; } .other:last-of-type .hl-list { min-height: 160mm; }"
      ]) {
        const sheets = await pressurePrint(html, pressure, reportV3Digest(projected),
          "Visit3checkcoverage", "theconsentcheckdidnotrunduringthisvisit");
        assert.ok(sheets.length >= 3);
        assert.match(sheets.join(""), /BaselineCheckCoverage&MeasurementScope.*Visitcomparisons.*Visit2checkcoverage.*cookierecordinglimit.*Visit3checkcoverage/);
      }

      // This pagination fixture has no comparison plan. The baseline may
      // have launched second or third in the original, randomized plan.
      // Keep its capture duration without inventing a solo launch order.
      const single = { ...reopened, leadArm: structuredClone(reopened.leadArm), comparisonArms: [], comparisons: [] };
      assert.ok(single.leadArm.capture);
      single.leadArm.capture.launchOrder = null;
      single.leadArm.capture.startOffsetMs = null;
      assert.deepEqual(load("schema").validateScanReportV3(single), []);
      const oneVisit = load("pdf/browser-rendering-pdf").renderReportV3PrintHtml(single);
      const solo = await pressurePrint(oneVisit, ".hl-list { break-before: page; min-height: 193mm; }",
        reportV3Digest(single), "CheckCoverage&MeasurementScope", "Typingwasdisabledforthisvisit");
      assert.ok(solo.length >= 2);
      assert.doesNotMatch(solo.join(""), /Visitcomparisons|Visit2checkcoverage/);
    } finally {
      await serverPrint.close();
    }

    const { runSblCli } = load("cli");
    const verified = JSON.parse(await cli(runSblCli, ["verify", file, "--expected-sha256", reportV3Digest(projected), "--json"]));
    assert.equal(verified.reportId, id);
    assert.equal(verified.digestMatched, true);
    checkMeaning(await cli(runSblCli, ["summary", file]), id, "CLI");

    // The input before projection still claims a measured zero. Verify that
    // the offline verifier rejects this specific claim without a digest hint.
    const rejected = JSON.parse(await cli(runSblCli, ["verify", unsupported, "--json"], 2));
    assert.ok(rejected.issues.some((issue) => issue.includes("cookiesDelta")));
  } finally {
    await Promise.all([context?.close(), rm(dir, { recursive: true, force: true })]);
  }
}

// Also runnable against an already built local app without the external
// sitebehavior.org visits made by the rest of scripts/smoke-test.mjs.
if (import.meta.main) {
  const browser = await chromium.launch({ headless: true });
  try {
    await assertV3ReportAcceptance(browser, process.env.BASE_URL || "http://127.0.0.1:3000");
    console.log("PASS controlled v3 comparison through browser, JSON, print, PDF and CLI");
  } finally {
    await browser.close();
  }
}

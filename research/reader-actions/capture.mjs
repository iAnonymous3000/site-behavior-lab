// Standalone field study. Never accepts URLs, browser profiles or user input.
// Compile tsconfig.test.json first. No network study runs during a build.
import { chromium } from "playwright";
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { lookup } from "node:dns/promises";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as pause } from "node:timers/promises";
import { browserProcessEnvironment, SCAN_CHROMIUM_LAUNCH_ARGS } from "../../.unit-test-dist/lib/browser-process-env.js";
import { classifyPageSubject, isChallengeTitle } from "../../.unit-test-dist/lib/bot-wall-classifier.js";
import { startPublicScanProxy } from "../../.unit-test-dist/lib/public-scan-proxy.js";
import { assertPublicHttpUrl } from "../../.unit-test-dist/lib/url-safety.js";
import { proxyCoverage } from "../../.unit-test-dist/lib/v3/proxy-coverage.js";

const mode = process.argv[2];
if (process.argv.length !== 3 || !["--fixture", "--owned-pages"].includes(mode)) {
  throw Error("Choose the offline --fixture or review the field study instructions first.");
}
const live = mode === "--owned-pages";
const host = "sitebehavior.org";
const version = createRequire(import.meta.url)("playwright/package.json").version;
const agent = "SiteBehaviorLabReaderBot/1.0 (https://github.com/iAnonymous3000/site-behavior-lab) Playwright/" + version;
const guides = {
  privacy: { title: "Privacy & data handling", heading: "How your scans are handled" },
  methodology: { title: "Methodology", heading: "How to read a scan" }
};
const articles = Object.keys(guides);
const arms = ["regular", "isolated", "cookies-cleared", "cookies-and-local-storage"];
const server = live ? null : createServer((req, res) => {
  const name = articles.find(a => req.url === "/" + a + "/");
  if (!name) return res.writeHead(404).end();
  res.writeHead(200, { "Content-Type": "text/html", "Set-Cookie": "demo=1; Path=/" });
  res.end("<title>" + guides[name].title + "</title><h1>" + guides[name].heading + "</h1>" +
    '<button id="theme">Theme</button><script>const b=document.querySelector("#theme");' +
    'function draw(){b.ariaLabel="Switch to "+(localStorage.sample?"light":"dark")+" colour theme"}' +
    'b.onclick=()=>{localStorage.sample="1";draw()};draw()</script>' +
    "<p>Reading a privacy guide in the local exercise.</p>".repeat(120));
});
if (server) await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const origin = live ? "https://" + host : "http://127.0.0.1:" + server.address().port;

// Check the first guide and the ordinary follow-up visit after shutdown.
// A missing database, table or control row must never count as a negative.
function history(dir, target, name) {
  const db = new DatabaseSync(join(dir, "Default", "History"), { readOnly: true });
  try {
    const row = db.prepare("SELECT count(*) AS hits, count(CASE WHEN instr(title, ?) > 0 THEN 1 END) AS titles " +
      "FROM urls WHERE url = ? AND visit_count > 0").get(name, target);
    return { exactUrl: row.hits > 0, titleOnRow: row.titles > 0 };
  } finally { db.close(); }
}

// Observe the request target on this process's existing guarded proxy.
// Do not retain headers, host lists, connection payloads or unrelated traffic.
function watch(proxy, row) {
  const port = Number(new URL(proxy.server).port);
  let listener;
  function connect(request) {
    if (request.url === host + ":443") row.hostPortOnly++;
    else if (request.url?.startsWith(host + ":443/")) row.withPath++;
  }
  function accepted({ socket }) {
    if (socket.localPort !== port || listener) return;
    listener = socket.server;
    listener.on("connect", connect);
  }
  subscribe("net.server.socket", accepted);
  return () => {
    unsubscribe("net.server.socket", accepted);
    listener?.off("connect", connect);
  };
}

// One direct navigation, with only local scripts, styles, fonts and images.
// No connections to the scanner, article links or other origin are needed.
async function open(ctx, name, row) {
  const target = new URL("/" + name + "/", origin);
  const page = await ctx.newPage();
  page.setDefaultTimeout(5000);
  let sent = false;
  await page.route("**/*", route => {
    const req = route.request();
    const url = new URL(req.url());
    if (req.method() === "GET" && url.origin === origin) {
      if (!sent && req.isNavigationRequest() && req.frame() === page.mainFrame() && url.href === target.href) {
        sent = true;
        return route.continue();
      }
      if (!req.isNavigationRequest() && ["script", "stylesheet", "font", "image"].includes(req.resourceType())) {
        return route.continue();
      }
    }
    if (req.isNavigationRequest()) row.gap = "unexpected-navigation";
    else row.omittedResources++;
    return route.abort();
  });
  const session = await ctx.newCDPSession(page);
  session.on("Fetch.requestPaused", ({ requestId, responseStatusCode: status, resourceType }) => {
    if (resourceType === "Document") row.documents.push(status ?? null);
    if (status && (status >= 300 && status < 400 || [401, 403, 429, 451].includes(status))) row.gap ??= "http";
    void (row.gap ? session.send("Fetch.failRequest", { requestId, errorReason: "Aborted" })
      : session.send("Fetch.continueRequest", { requestId })).catch(() => { row.gap ??= "navigation"; });
  });
  await session.send("Fetch.enable", { patterns: [{ requestStage: "Response" }] });
  const response = await page.goto(target.href, { waitUntil: "load", timeout: 20000 });
  if (!sent || row.documents.at(-1) !== 200 || response?.status() !== 200 || page.url() !== target.href || row.gap) {
    row.gap ??= "navigation";
    throw Error();
  }
  const pageTitle = await page.title();
  const pageText = await page.evaluate(() => document.body?.innerText.slice(0, 32000).trim());
  if (!pageText || isChallengeTitle(pageTitle) || classifyPageSubject({ pageText, pageTitle,
    status: 200, totalRequests: 1, navigationSettled: true }) !== "normal" ||
    !pageTitle.includes(guides[name].title) || (await page.locator("h1").innerText()) !== guides[name].heading) {
    row.gap = "subject";
    throw Error();
  }
  return page;
}

const toggle = (page, next) => page.getByRole("button", { name: "Switch to " + next + " colour theme", exact: true });
async function visit(row) {
  const target = new URL("/" + row.article + "/", origin);
  if (live) await assertPublicHttpUrl(target);
  const dir = await mkdtemp(join(tmpdir(), "reader-controlled-"));
  let proxy, browser, unwatch;
  try {
    proxy = await startPublicScanProxy(live ? {
      uniqueTargetLimit: 1,
      resolveHost: h => h === host ? lookup(h, { all: true, verbatim: true }) : Promise.resolve([])
    } : { allowedLoopbackTarget: { hostname: "127.0.0.1", port: server.address().port },
      uniqueTargetLimit: 1, resolveHost: async () => [] });
    unwatch = watch(proxy, row);
    const options = {
      proxy: { server: proxy.server }, acceptDownloads: false, colorScheme: "light",
      userAgent: agent, serviceWorkers: "block", viewport: { width: 1280, height: 800 }
    };
    browser = await chromium.launchPersistentContext(dir, {
      ...options, channel: "chromium", headless: true, chromiumSandbox: true, env: browserProcessEnvironment(),
      args: [...SCAN_CHROMIUM_LAUNCH_ARGS, "--disable-background-networking", "--disable-sync", "--metrics-recording-only"]
    });
    row.chromium = browser.browser().version();
    const ctx = row.arm === "isolated" ? await browser.browser().newContext(options) : browser;
    const page = await open(ctx, row.article, row);
    row.matchedDocument = true;
    await toggle(page, "dark").click();
    await toggle(page, "light").waitFor();
    row.switched = true;
    await page.locator("h1").click();
    await page.keyboard.press("PageDown");
    await pause(700);
    await page.keyboard.press("End");
    await pause(1200);
    row.reachedEnd = page.url() === target.href &&
      await page.evaluate(() => scrollY > 0 && innerHeight + scrollY >= document.documentElement.scrollHeight - 4);
    if (!row.reachedEnd || row.gap) { row.gap ??= "scroll"; return; }
    if (row.arm === "cookies-and-local-storage") {
      // Fresh test directory, this origin only. Never touch a user's profile.
      await page.evaluate(() => localStorage.clear());
    }
    await page.close();
    // End the CONNECT observation before opening the ordinary control tab.
    unwatch();
    if (row.arm.startsWith("cookies-")) {
      row.hadCookies = (await ctx.cookies(target.href)).length > 0;
      // Install the same disposable marker locally, with no article open and
      // scoped to a path we never fetch. It is gone before the next request.
      const control = origin + "/unused-reader-control/";
      const name = "reader-control";
      await ctx.addCookies([{ name, value: "1", domain: target.hostname, path: new URL(control).pathname, secure: live }]);
      row.controlPresent = (await ctx.cookies(control)).some(c => c.name === name);
      await ctx.clearCookies();
      row.emptyAfter = (await ctx.cookies([control, target.href])).length === 0;
      if (!row.controlPresent || !row.emptyAfter) { row.gap = "cookies"; return; }
    }
    if (ctx !== browser) await ctx.close();
    if (row.gap) return;
    const second = articles.find(a => a !== row.article);
    const other = await open(browser, second, row);
    await toggle(other, "light").or(toggle(other, "dark")).waitFor();
    row.preferenceOnNextPage = await toggle(other, "light").isVisible();
    await other.close();
    await browser.close();
    browser = null;
    row.history = history(dir, target.href, guides[row.article].title);
    const witness = history(dir, origin + "/" + second + "/", guides[second].title);
    row.controlInHistory = witness.exactUrl && witness.titleOnRow;
    if (!row.controlInHistory) row.gap ??= "history-control";
    if (live && !row.hostPortOnly && !row.withPath) row.gap = "proxy-observation";
    row.proxyLimit = proxyCoverage(proxy.getDiagnostics(), proxy.blockedTargets).reason;
    if (row.proxyLimit) row.gap ??= "proxy";
  } finally {
    unwatch?.();
    try { await browser?.close(); } finally {
      try { await proxy?.close(); } finally { await rm(dir, { recursive: true, force: true }); }
    }
  }
}

const result = { schema: "reader-actions/2", started: new Date().toISOString(), fixture: !live, visits: [] };
let stop = false;
try {
  for (const [i, article] of articles.entries()) {
    for (const arm of i === 0 ? arms : arms.toReversed()) {
      const row = { article, arm, started: null, chromium: null, documents: [], matchedDocument: false,
        switched: false, preferenceOnNextPage: null, controlPresent: null, controlInHistory: null,
        omittedResources: 0, reachedEnd: false, hadCookies: null, emptyAfter: null, history: null,
        hostPortOnly: 0, withPath: 0, proxyLimit: null, gap: stop ? "skipped" : null };
      result.visits.push(row);
      if (stop) continue;
      if (live && result.visits.length > 1) await pause(3000);
      row.started = new Date().toISOString();
      try { await visit(row); } catch { row.gap ??= "incomplete"; }
      stop = !!row.gap;
    }
  }
} finally { server?.close(); }
console.log(JSON.stringify(result, null, 2));
if (stop) process.exitCode = 3;

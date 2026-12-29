// Offline task replays. Never open a user's browser profile or load a remote page.
// Run from the repository root after compiling tsconfig.test.json.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { chromium } from "playwright";
import { browserProcessEnvironment, SCAN_CHROMIUM_LAUNCH_ARGS } from "../../.unit-test-dist/lib/browser-process-env.js";
import { startPublicScanProxy } from "../../.unit-test-dist/lib/public-scan-proxy.js";

const procedures = {
  unchanged: "Leave the browser alone.",
  "history-entry": "Use History to delete one product row.",
  "site-cookies": "Remove only the shop cookies.",
  "site-cookies-restore": "Remove shop cookies and set the ad choice again.",
  "reset-site": "Clear storage for the shop origin and read back the choices.",
  "reset-site-restore": "Clear shop storage and set the ad choice again.",
  "history-entry-site": "Delete the product row and clear shop storage.",
  "history-entry-site-restore": "Delete the product row, clear shop storage and renew the choice on a different shop page.",
  "recent-history": "Clear browsing history for the last hour.",
  "recent-history-data": "Clear history, cookies, site data and cache for the last hour.",
  "recent-history-data-restore-target": "Clear history, cookies, site data and cache for the last hour and renew the shop choice.",
  "recent-data": "Clear cookies, site data and cache for the last hour.",
  "all-cookies": "Remove only cookies across both sites.",
  "all-history": "Clear browsing history for all time.",
  "all-history-data": "Clear history, cookies, site data and cache for all time.",
  "all-history-data-restore-target": "Clear history, cookies, site data and cache for all time and renew the shop choice.",
  "all-data": "Clear cookies, site data and cache for all time.",
  "all-data-restore-target": "Clear cookies, site data and cache for all time, then renew the shop ad choice.",
  "game-regular": "Save a new level and return in the same ordinary profile.",
  "game-separate": "Save a new level and return in a separate persistent profile.",
  "game-private": "Save a new level, close the disposable context and start another.",
  "game-cleared": "Save a new level and clear the game site's storage.",
  "refuse-check": "After a missing choice, reject optional cookies and revisit.",
  "refuse-then-clear": "Reject optional cookies and clear the choice before returning.",
  "lesson-no-change": "Retry the blocked video with no exception.",
  "lesson-restore": "Allow the lesson embed on the lesson page, play, remove the exception and recheck.",
  "lesson-stays-open": "Allow the lesson embed on the lesson page and leave the exception enabled."
};
const pages = {
  product: ["https://basket.test/item", "Marble toy"],
  settings: ["https://basket.test/settings", "Shop choices"],
  other: ["https://basket.test/about", "Returns information"],
  game: ["https://drawing.test/game", "Drawing game"],
  lesson: ["https://lesson.test/watch", "Lesson"],
  banner: ["https://reader.test/story", "Story"],
  witness: ["https://reader.test/control", "Post-action control"]
};
const media = "https://media.test/lesson.webm";
const origin = key => new URL(pages[key][0]).origin;
const rows = ["product", "other", "game"];
const open = async (page, key) => {
  await page.goto(pages[key][0]);
  assert.equal(await page.title(), pages[key][1]);
};

// Synthetic controls persist only inside the temporary test profile.
const optOut = `<button onclick="document.cookie='choice=off; Max-Age=3600; Path=/; Secure'">Opt out</button>`;
const controls = {
  product: optOut + `<button onclick="localStorage.setItem('theme','dark')">Dark theme</button>`,
  settings: optOut,
  game: `<button onclick="localStorage.setItem('new','level')">Save</button>
    <button onclick="localStorage.setItem('existing','saved');document.cookie='choice=off; Max-Age=3600; Path=/; Secure'">Existing game</button>`,
  banner: `<button onclick="document.cookie='optional=off; Max-Age=3600; Path=/; Secure'">Reject</button>`
};
const click = (page, name) => page.getByRole("button", { name, exact: true }).click();
const choice = page => page.evaluate(() => document.cookie.split("; ").includes("choice=off"));
const level = page => page.evaluate(() => localStorage.getItem("new") === "level");
const refusal = page => page.evaluate(() => document.cookie.split("; ").includes("optional=off"));
async function clearSite(page, key) {
  const session = await page.context().newCDPSession(page);
  try { await session.send("Storage.clearDataForOrigin", { origin: origin(key), storageTypes: "all" }); }
  finally { await session.detach(); }
}

async function clearRange(page, arm) {
  await page.goto("chrome://settings/clearBrowserData");
  const range = arm.startsWith("recent") ? "Last hour" : "All time";
  if (range === "Last hour") await click(page, range);
  else {
    await click(page, "More");
    await page.getByRole("menuitem", { name: range, exact: true }).click();
  }
  await page.getByRole("button", { name: range, pressed: true }).waitFor();
  for (const [name, on] of [["Browsing history", arm.includes("history")],
    ["Cookies and other site data", arm.includes("data")], ["Cached images and files", arm.includes("data")],
    ["Download history", false]]) {
    const target = page.getByRole("checkbox", { name: new RegExp("^" + name) });
    if (await target.isChecked() !== on) await target.click();
    assert.equal(await target.isChecked(), on);
  }
  const confirm = page.getByRole("button", { name: "Delete from this device", exact: true });
  await confirm.click();
  await confirm.waitFor({ state: "hidden" });
}

function history(dir) {
  const db = new DatabaseSync(join(dir, "Default", "History"), { readOnly: true });
  try {
    const read = db.prepare("SELECT count(*) AS total, count(CASE WHEN title = ? THEN 1 END) AS titled FROM urls WHERE url = ? AND visit_count > 0");
    return Object.fromEntries([...rows, "witness"].map(key => {
      const [url, title] = pages[key], { total, titled } = read.get(title, url);
      assert.equal(total, titled, "Ambiguous history row for " + key);
      return [key, total > 0];
    }));
  } finally { db.close(); }
}

// Generate a silent clip locally. Successful playback requires a decoded frame.
async function clip(page) {
  const bytes = await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    const stream = canvas.captureStream(12);
    const recorder = new MediaRecorder(stream, { mimeType: "video/webm;codecs=vp8" });
    const chunks = [];
    const done = new Promise((resolve, reject) => {
      recorder.ondataavailable = e => chunks.push(e.data);
      recorder.onstop = resolve;
      recorder.onerror = reject;
    });
    recorder.start();
    for (let n = 0; n < 8; n++) {
      ctx.fillRect(20 * n, 0, 10, 60);
      await new Promise(resolve => setTimeout(resolve, 90));
    }
    recorder.stop();
    await done;
    stream.getTracks().forEach(track => track.stop());
    return [...new Uint8Array(await new Blob(chunks).arrayBuffer())];
  });
  assert.ok(bytes.length > 0);
  return Buffer.from(bytes);
}
async function play(page, key) {
  await open(page, key);
  return page.evaluate(src => new Promise((resolve, reject) => {
    const video = document.createElement("video");
    video.muted = true;
    document.body.append(video);
    const timeout = setTimeout(() => reject(new Error("No playback result")), 8000);
    const done = result => { clearTimeout(timeout); resolve(result); };
    video.onerror = () => done(false);
    video.requestVideoFrameCallback(() => done(true));
    video.src = src;
    video.play().catch(() => done(false));
  }), media);
}

async function trial(arm, round, proxy) {
  const dir = await mkdtemp(join(tmpdir(), "sbl-outcome-"));
  const contexts = new Set();
  const options = { proxy: { server: proxy.server }, serviceWorkers: "block", acceptDownloads: false,
    locale: "en-US", viewport: { width: 1280, height: 900 } };
  let allowLesson = false, video;
  const blocked = new Set();
  const intercept = async route => {
    const request = route.request();
    if (request.url() === media && video) {
      const source = request.frame().url();
      if (allowLesson && source === pages.lesson[0]) return route.fulfill({ contentType: "video/webm", body: video });
      blocked.add(source);
      return route.abort("blockedbyclient");
    }
    const key = Object.keys(pages).find(k => pages[k][0] === request.url());
    if (!key) return route.abort();
    return route.fulfill({ contentType: "text/html", body: "<!doctype html><title>" + pages[key][1] + "</title>" + (controls[key] ?? "") });
  };
  const launch = async (name, browser) => {
    const ctx = browser ? await browser.newContext(options) : await chromium.launchPersistentContext(join(dir, name), {
      ...options, channel: "chromium", chromiumSandbox: true, headless: true, env: browserProcessEnvironment(),
      args: [...SCAN_CHROMIUM_LAUNCH_ARGS, "--disable-background-networking", "--disable-sync", "--metrics-recording-only"]
    });
    contexts.add(ctx);
    ctx.setDefaultTimeout(12000);
    await ctx.route("**/*", intercept);
    return ctx.pages()[0] ?? await ctx.newPage();
  };
  const close = async page => {
    const ctx = page.context();
    await ctx.close();
    contexts.delete(ctx);
  };
  try {
    const page = await launch("ordinary");
    const version = page.context().browser().version();
    for (const key of round === 1 ? rows : rows.toReversed()) {
      await open(page, key);
      if (key === "product") {
        await click(page, "Opt out");
        await click(page, "Dark theme");
        assert.ok(await choice(page) && await page.evaluate(() => localStorage.getItem("theme") === "dark"));
      }
      if (key === "game") {
        await click(page, "Existing game");
        assert.ok(await choice(page) && await page.evaluate(() => localStorage.getItem("existing") === "saved"));
      }
    }
    await page.goto("chrome://history/");
    const link = key => page.getByRole("link", { name: pages[key][1], exact: true });
    for (const key of rows) await link(key).waitFor();
    if (arm.startsWith("history-entry")) {
      await page.getByRole("row", { name: /Marble toy/ }).getByRole("button", { name: "Actions" }).click();
      await page.getByRole("menuitem", { name: "Delete from history", exact: true }).click();
      await link("product").waitFor({ state: "hidden" });
      for (const key of ["other", "game"]) await link(key).waitFor();
    }
    const result = { arm, round, version };
    if (arm.startsWith("site-cookies")) await page.context().clearCookies({ domain: "basket.test" });
    if (arm.startsWith("reset-site") || arm.startsWith("history-entry-site")) await clearSite(page, "product");
    if (arm === "all-cookies") await page.context().clearCookies();
    else if (arm.startsWith("recent-") || arm.startsWith("all-")) await clearRange(page, arm);
    if (arm.includes("restore") && !arm.startsWith("lesson")) {
      await open(page, "settings");
      assert.equal(await choice(page), false);
      await click(page, "Opt out");
    }
    if (arm.startsWith("game-")) {
      const separate = arm === "game-private" || arm === "game-separate";
      const session = () => launch("child", arm === "game-private" ? page.context().browser() : undefined);
      const game = separate ? await session() : page;
      await open(game, "game");
      assert.equal(await level(game), false);
      await click(game, "Save");
      assert.ok(await level(game));
      if (arm === "game-cleared") await clearSite(page, "game");
      if (separate) {
        await close(game);
        const next = await session();
        await open(next, "game");
        result.level = await level(next);
        await close(next);
      }
    }
    if (arm.startsWith("refuse-")) {
      await open(page, "banner");
      assert.equal(await refusal(page), false);
      await click(page, "Reject");
      assert.ok(await refusal(page));
      if (arm === "refuse-then-clear") await clearSite(page, "banner");
    }
    if (arm.startsWith("lesson-")) {
      await open(page, "lesson");
      video = await clip(page);
      assert.equal(await play(page, "lesson"), false);
      assert.ok(blocked.has(pages.lesson[0]));
      allowLesson = arm !== "lesson-no-change";
      result.played = await play(page, "lesson");
      assert.equal(await play(page, "other"), false);
      assert.ok(blocked.has(pages.other[0]));
      if (arm === "lesson-restore") allowLesson = false;
      blocked.clear();
      result.protectedAgain = !await play(page, "lesson") && blocked.has(pages.lesson[0]);
      // A failed decode must not count as a successful block. Prove the
      // same bytes play with just this rule lifted, even in the control.
      allowLesson = true;
      assert.ok(await play(page, "lesson"));
      allowLesson = false;
    }
    await open(page, "witness");
    await close(page);
    // Check exact history rows before the readback itself could add a visit.
    const h = history(join(dir, "ordinary"));
    assert.ok(h.witness);
    result.giftTitle = h.product;
    result.otherHistory = h.other && h.game;
    const after = await launch("ordinary");
    await open(after, "product");
    result.shopOptOut = await choice(after);
    result.dark = await after.evaluate(() => localStorage.getItem("theme") === "dark");
    await open(after, "game");
    result.otherOptOut = await choice(after);
    result.existingGame = await after.evaluate(() => localStorage.getItem("existing") === "saved");
    if (arm.startsWith("game-") && result.level === undefined) result.level = await level(after);
    if (arm.startsWith("refuse-")) {
      await open(after, "banner");
      result.refused = await refusal(after);
    }
    return result;
  } finally {
    try { for (const ctx of contexts) await ctx.close(); }
    finally { await rm(dir, { recursive: true, force: true }); }
  }
}

const samples = [];
const arms = Object.keys(procedures);
const proxy = await startPublicScanProxy({ uniqueTargetLimit: 1, resolveHost: async () => [] });
try {
  for (const round of [1, 2]) {
    for (const arm of round === 1 ? arms : arms.toReversed()) {
      console.error("Round", round, arm);
      samples.push(await trial(arm, round, proxy));
    }
  }
} finally { await proxy.close(); }
assert.equal(new Set(samples.map(s => s.version)).size, 1);
console.log(JSON.stringify({
  schema: "sbl-local-outcomes/1", completed: new Date().toISOString(),
  scriptSha256: createHash("sha256").update(await readFile(new URL(import.meta.url))).digest("hex"),
  playwright: createRequire(import.meta.url)("playwright/package.json").version,
  scope: "Two rounds in reverse order. Fresh Chromium profiles, in-memory pages and synthetic choices only. No real sites, sync, accounts, ads, user actions or tests of a commercial blocker.",
  method: "Check title rows and seeded choices before the action. Read history after shutdown and site state after restart. A separate witness must be recorded. The video uses a simulated request rule and a real decoded frame.",
  procedures, samples
}, null, 2));

import { setTimeout as wait } from "node:timers/promises";
import type { Page, Request, Route } from "playwright";
import { classifyPageSubject, isChallengeTitle } from "../../bot-wall-classifier";
import { isThirdParty } from "../../domain-utils";
import { topPageCookiesV3 } from "../cookie-scope";
import { preferenceState } from "../online/consent";
import { check } from "../journey/shape";
import { cap, expectedSetting, isFixture, type ActionPlan, type Condition, type Counts,
  type Gap, type Observation, type Setting, type Task } from "./protocol";

const pause = (signal: AbortSignal) => wait(750, undefined, { signal });
function windowCounts(): Counts {
  return { requests: 0, replies2xx: 0, outside: 0, outside2xx: 0, pending: 0, failed: 0,
    literalRequests: null, literal2xx: null };
}

// Attribute a reply to the window in which its request began. Keep a
// positive literal match only. No request text or cookie value is exported.
function listen(page: Page, site: URL, o: Observation, marker: string, gap: (g: Gap) => void) {
  const pending = new Map<Request, { window: Counts; outside: boolean; match: boolean }>();
  o.before = windowCounts();
  page.on("request", req => {
    if (req.method() === "OPTIONS") return;
    const window = o.after ?? o.before!;
    if (window.requests >= cap) { gap("request-limit"); return; }
    window.requests++;
    window.pending++;
    const outside = isThirdParty(site.hostname, new URL(req.url()).hostname);
    if (outside) window.outside++;
    let match = false;
    if (marker && o.after) {
      try {
        match = req.url().includes(marker) || !!req.postDataBuffer()?.includes(marker);
      } catch { gap("incomplete"); }
    }
    if (match) window.literalRequests = (window.literalRequests ?? 0) + 1;
    pending.set(req, { window, outside, match });
  });
  page.on("response", res => {
    const item = pending.get(res.request());
    if (!item) return;
    pending.delete(res.request());
    const { window, outside, match } = item;
    window.pending--;
    if (res.status() < 200 || res.status() >= 300 || res.fromServiceWorker()) return;
    window.replies2xx++;
    if (outside) window.outside2xx++;
    if (match) window.literal2xx = (window.literal2xx ?? 0) + 1;
  });
  page.on("requestfailed", req => {
    const item = pending.get(req);
    if (!item) return;
    pending.delete(req);
    item.window.pending--;
    item.window.failed++;
  });
}

async function setting(page: Page, plan: ActionPlan): Promise<Setting> {
  if (!plan.consent) return null;
  const jar = await topPageCookiesV3(page.context(), page.url());
  const selected = jar.filter(c => c.name === plan.consent!.cookie);
  const all = preferenceState(jar);
  if (!selected.length) return all.source === null ? "absent" : "unknown";
  const value = preferenceState(selected);
  if (selected.length !== 1 || value.analytics === null || value.analytics !== all.analytics || value.source !== all.source) return "unknown";
  return value.analytics ? "on" : "off";
}

async function normalPage(page: Page, o: Observation) {
  const evidence = await page.evaluate(() => ({ pageTitle: document.title.slice(0, 512),
    pageText: (document.body?.innerText ?? "").slice(0, 32000).trim() }));
  return !!evidence.pageText && !isChallengeTitle(evidence.pageTitle) && classifyPageSubject({
    ...evidence, status: o.status, totalRequests: o.before?.requests ?? 0, navigationSettled: true
  }) === "normal";
}

// Resolve a unique element once. A replacement cannot inherit permission
// by assuming the same ID between the label check and the click.
async function button(page: Page, id: string, labels: string[]) {
  const element = await page.locator("#" + id).elementHandle({ timeout: 1800 });
  check(element && await element.isVisible() && await element.isEnabled() && await element.evaluate((el, allowed) =>
    el instanceof HTMLButtonElement && el.type === "button" && !el.form && !el.closest("a,form") &&
    allowed.includes(el.innerText.toLowerCase().trim().replace(/\s+/g, " ")), labels));
  return element;
}

async function taskAction(page: Page, task: Task, marker: string, signal: AbortSignal) {
  if (task.kind === "article") {
    const depth = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
    check(depth > 0);
    for (const part of [0.33, 0.66, 1]) {
      signal.throwIfAborted();
      await page.evaluate(y => scrollTo(0, y), Math.ceil(depth * part));
      await wait(150, undefined, { signal });
    }
    return async () => page.evaluate(() => scrollY > 0 && innerHeight + scrollY >= document.documentElement.scrollHeight - 3);
  }
  if (task.kind === "game") {
    const started = page.locator("#" + task.confirmationId);
    check(await started.count() === 1 && !await started.isVisible());
    const play = await button(page, task.controlId!, ["play", "play game", "start game"]);
    signal.throwIfAborted();
    await play.click({ timeout: 1800 });
    return async () => started.isVisible();
  }
  const field = await page.locator("#" + task.controlId).elementHandle({ timeout: 1800 });
  check(field && await field.isVisible() && await field.isEditable() && await field.evaluate((el, kind) =>
    el instanceof HTMLInputElement && el.type === (kind === "form" ? "text" : "search") && !el.value &&
    (!el.autocomplete || el.autocomplete === "off") && !el.closest("[contenteditable]"), task.kind));
  signal.throwIfAborted();
  await field.focus();
  for (const [i, key] of [...marker].entries()) {
    signal.throwIfAborted();
    check(await field.evaluate((el, expected) => el instanceof HTMLInputElement &&
      el.isConnected && el.matches(":focus") && el.value === expected, marker.slice(0, i)));
    await page.keyboard.press(key);
    await wait(30, undefined, { signal });
  }
  return async () => (await field.inputValue()) === marker;
}

export async function observe(page: Page, p: ActionPlan, condition: Condition, o: Observation, signal: AbortSignal) {
  const task = p.tasks[o.task - 1];
  const target = new URL(task?.path ?? p.consent!.path, p.origin);
  // Fixed public stimuli keep the workload identical across arms without
  // giving the site a per-study token that joins the disposable profiles.
  const marker = o.kind === "search" ? "waterproofbackpacks" : o.kind === "form" ? "examplefieldcontent" : "";
  let stage: Gap = "navigation", sent = false, loaded = false;
  const gap = (reason: Gap) => { o.gap ??= reason; };
  const context = page.context();
  const guard = async (route: Route) => {
    const req = route.request();
    const outsideFixture = isFixture(p) && new URL(req.url()).origin !== p.origin;
    let allowed = !signal.aborted && !o.gap && !outsideFixture;
    if (req.isNavigationRequest()) {
      allowed &&= !sent && req.method() === "GET" && req.url() === target.href;
      sent = true;
    }
    if (!allowed) gap(outsideFixture && !req.isNavigationRequest() ? "proxy" : "unexpected-navigation");
    await (allowed ? route.continue() : route.abort()).catch(() => gap("incomplete"));
  };
  const verify = () => {
    signal.throwIfAborted();
    if (page.url() !== target.href) gap("unexpected-navigation");
    check(!o.gap);
  };
  page.on("popup", popup => { gap("unexpected-navigation"); void popup.close().catch(() => {}); });
  page.on("download", file => { gap("unexpected-navigation"); void file.cancel().catch(() => {}); });
  page.on("dialog", dialog => { gap("control"); void dialog.dismiss().catch(() => {}); });
  page.on("websocket", () => gap("incomplete"));
  page.on("crash", () => gap("browser"));
  try {
    listen(page, target, o, marker, gap);
    await context.route("**/*", guard);
    // Playwright route handlers see only the first hop of a redirect.
    // Stop 3xx documents before the browser can follow a new destination.
    const session = await context.newCDPSession(page);
    // A router can replace history state on startup without leaving this
    // document or changing its URL. Count commits separately. Never allow
    // a second document, or even a transient history change to another URL.
    let mainFrameId: string | undefined;
    session.on("Page.frameNavigated", ({ frame }) => {
      if (frame.parentId) return;
      if (loaded || frame.url !== target.href) gap("unexpected-navigation");
      mainFrameId = frame.id;
      loaded = true;
    });
    session.on("Page.navigatedWithinDocument", event => {
      if (event.frameId === mainFrameId && event.url !== target.href) gap("unexpected-navigation");
    });
    session.on("Page.documentOpened", ({ frame }) => {
      if (!frame.parentId) gap("unexpected-navigation");
    });
    await session.send("Page.enable");
    session.on("Fetch.requestPaused", event => {
      const status = event.responseStatusCode;
      const redirect = status !== undefined && status >= 300 && status < 400;
      if (redirect) gap("unexpected-navigation");
      const { requestId } = event;
      void (redirect ? session.send("Fetch.failRequest", { requestId, errorReason: "Aborted" })
        : session.send("Fetch.continueRequest", { requestId })).catch(() => gap("incomplete"));
    });
    await session.send("Fetch.enable", { patterns: [{ resourceType: "Document", requestStage: "Response" }] });
    signal.throwIfAborted();
    const response = await page.goto(target.href, { waitUntil: "load", timeout: 12500 });
    o.status = response?.status() ?? null;
    check(o.status === 200 && loaded && sent);
    await pause(signal);
    verify();
    stage = "challenge";
    check(await normalPage(page, o));
    stage = "setting";
    o.priorSetting = await setting(page, p);
    const expected = p.consent ? expectedSetting(condition) : null;
    check(o.priorSetting === (o.kind === "choice" ? "absent" : expected));
    verify();
    if (o.kind === "choice") {
      stage = "control";
      const reject = await button(page, p.consent!.rejectId, ["reject all", "reject all cookies"]);
      const accept = await button(page, p.consent!.acceptId, ["accept all", "accept all cookies"]);
      verify();
      o.after = windowCounts();
      if (condition !== "untouched") await (condition === "accept" ? accept : reject).click({ timeout: 1800 });
      await pause(signal);
    } else if (o.kind !== "reopen") {
      stage = "activity";
      o.after = windowCounts();
      const confirm = await taskAction(page, task, marker, signal);
      await pause(signal);
      check(await confirm());
    }
    verify();
    stage = "challenge";
    check(await normalPage(page, o));
    stage = "setting";
    o.finalSetting = await setting(page, p);
    check(o.finalSetting === expected);
    verify();
    o.verified = true;
    if (o.before?.pending || o.before?.failed || o.after?.pending || o.after?.failed || !o.before?.replies2xx) gap("incomplete");
  } catch {
    gap(signal.aborted ? "stopped" : stage);
  } finally {
    await context.unroute("**/*", guard).catch(() => gap("browser"));
  }
}

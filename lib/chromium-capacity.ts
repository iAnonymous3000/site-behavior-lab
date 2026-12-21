import type { Browser } from "playwright";
import { PublicScanError } from "./public-errors";
import { SCANNER_CLEANUP_TIMEOUT_MS, withScannerOperationDeadline } from "./scanner-resource-lifecycle";

export const BROWSER_LAUNCH_TIMEOUT_MS = 30_000;
// Each server bundle uses the same reservations. A PDF slot can offer
// to retire, but stays occupied until the browser actually disconnects.
export const MAX_HOSTED_CHROMIUM_BROWSERS = 3;
type YieldIfIdle = (browser: Browser) => Promise<void> | null;
type Slot = { browser: Browser | null; yieldIfIdle?: YieldIfIdle };
const key = Symbol.for("site-behavior-lab.hosted-chromium");
const host = globalThis as typeof globalThis & { [key]?: Map<symbol, Slot> };
const browsers = host[key] ??= new Map<symbol, Slot>();

function reap() {
  for (const [id, { browser }] of browsers) {
    if (browser && !browser.isConnected()) browsers.delete(id);
  }
}

function track(id: symbol, browser: Browser, yieldIfIdle?: YieldIfIdle) {
  browsers.set(id, { browser, yieldIfIdle });
  browser.once("disconnected", () => browsers.delete(id));
  if (!browser.isConnected()) browsers.delete(id);
}

async function retireIdleRenderer() {
  for (const slot of browsers.values()) {
    if (!slot.browser || !slot.yieldIfIdle) continue;
    const closing = slot.yieldIfIdle(slot.browser);
    if (!closing) continue;
    slot.yieldIfIdle = undefined;
    await withScannerOperationDeadline(() => closing, {
      label: "Idle PDF browser shutdown", timeoutMs: SCANNER_CLEANUP_TIMEOUT_MS
    }).catch(() => {});
    return;
  }
}

function unavailable() {
  return new PublicScanError("The scanner is busy. Try again shortly.", 503, "scanner-busy");
}

export async function launchWithinCapacity(launch: () => Promise<Browser>, yieldIfIdle?: YieldIfIdle): Promise<Browser> {
  reap();
  if (!yieldIfIdle && browsers.size >= MAX_HOSTED_CHROMIUM_BROWSERS) {
    await retireIdleRenderer();
    reap();
  }
  // Recheck and reserve synchronously after any await. Concurrent
  // callers must never both claim a newly available slot.
  if (browsers.size >= MAX_HOSTED_CHROMIUM_BROWSERS) throw unavailable();
  const slot = Symbol();
  browsers.set(slot, { browser: null });
  try {
    const browser = await withScannerOperationDeadline(launch, {
      label: "Chromium launch",
      timeoutMs: BROWSER_LAUNCH_TIMEOUT_MS,
      createTimeoutError: unavailable,
      onLateSuccess: browser => {
        // An uncooperative launch cannot become a fourth usable browser.
        // Account for it under its own identity until it disconnects.
        track(Symbol(), browser);
        return browser.close();
      }
    });
    track(slot, browser, yieldIfIdle);
    return browser;
  } catch (error) {
    browsers.delete(slot);
    throw error;
  }
}

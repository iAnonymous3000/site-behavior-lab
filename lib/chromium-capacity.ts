import type { Browser } from "playwright";
import { PublicScanError } from "./public-errors";

// One normal scanner, one isolated investigation and one local renderer.
// A retiring browser still occupies capacity until Playwright disconnects.
export const MAX_HOSTED_CHROMIUM_BROWSERS = 3;
const key = Symbol.for("site-behavior-lab.hosted-chromium");
const host = globalThis as typeof globalThis & { [key]?: Map<symbol, Browser | null> };
const browsers = host[key] ??= new Map<symbol, Browser | null>();

export async function launchWithinCapacity(launch: () => Promise<Browser>): Promise<Browser> {
  for (const [id, browser] of browsers) {
    if (browser && !browser.isConnected()) browsers.delete(id);
  }
  if (browsers.size >= MAX_HOSTED_CHROMIUM_BROWSERS) {
    throw new PublicScanError("The scanner is busy. Try again shortly.", 503, "scanner-busy");
  }
  const slot = Symbol();
  browsers.set(slot, null);
  const release = () => { browsers.delete(slot); };
  try {
    const browser = await launch();
    browsers.set(slot, browser);
    browser.once("disconnected", release);
    if (!browser.isConnected()) release();
    return browser;
  } catch (error) {
    release();
    throw error;
  }
}

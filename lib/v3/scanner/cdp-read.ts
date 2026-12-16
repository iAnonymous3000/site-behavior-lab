import type { BrowserContext, CDPSession, Page } from "playwright";
import type { ScanPhaseName } from "../schema";
import { waitForScanOperationV3 } from "./wait-for-operation";

/** Live reads. A redirect, phase transition or detach can happen between awaits. */
export type CdpReadSourceV3 = {
  readonly page: Page;
  readonly context: BrowserContext;
  readonly cdp: CDPSession | null;
  readonly firstPartyReg: string;
  readonly currentPhase: ScanPhaseName;
};

export async function raceTimeout<T>(promise: Promise<T>, ms: number, fallback: T, signal?: AbortSignal): Promise<T> {
  const timeout = Promise.withResolvers<T>();
  const timer = setTimeout(() => timeout.resolve(fallback), ms);
  try {
    return await waitForScanOperationV3(Promise.race([promise, timeout.promise]), signal);
  } finally {
    clearTimeout(timer);
  }
}

export function safeHostname(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

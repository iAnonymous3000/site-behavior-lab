import { chromium, type Browser } from "playwright";
import { browserProcessEnvironment } from "./browser-process-env";
import { launchWithinCapacity } from "./chromium-capacity";
import { chromiumSandboxEnabled } from "./chromium-sandbox";
import { MAX_CONCURRENT_REPORT_PDF_RENDERS } from "./scan-limits";
import { withScannerOperationDeadline } from "./scanner-resource-lifecycle";
import { waitForScanOperationV3 } from "./v3/scanner/wait-for-operation";

const LAUNCH_TIMEOUT_MS = 30_000;
const IDLE_SHUTDOWN_MS = 60_000;

/**
 * The only browser surface the render path uses.
 *
 * Playwright's own Browser and Page satisfy these structurally, so production
 * passes the real thing. Naming the surface is what lets a test drive the real
 * `renderReportPdf` against a stub whose `pdf()` never settles, which is the
 * only way to assert that a wedged renderer releases its slot.
 */
export type RenderPage = {
  setDefaultTimeout(timeout: number): void;
  evaluate<T, A>(fn: (arg: A) => T | Promise<T>, arg: A): Promise<T>;
  goto(
    url: string,
    options: { waitUntil: "networkidle"; timeout: number }
  ): Promise<{ ok(): boolean; status(): number } | null>;
  pdf(options: {
    format: string;
    printBackground: boolean;
    preferCSSPageSize: boolean;
    /** Chromium builds bookmarks from the document's heading structure. */
    outline: boolean;
    /** Emits the structure tree a screen reader needs. */
    tagged: boolean;
  }): Promise<Uint8Array>;
  close(): Promise<void>;
};
export type RenderBrowser = {
  newContext?: Browser["newContext"];
  isConnected?: Browser["isConnected"];
  newPage(): Promise<RenderPage>;
  close(): Promise<void>;
  /** Playwright's Browser satisfies this; a test stub supplies a no-op. */
  on?(event: "disconnected", handler: () => void): void;
};

type PdfPool = {
  launchPromise: Promise<RenderBrowser> | null;
  launchedBrowser: RenderBrowser | null;
  idleTimer: NodeJS.Timeout | null;
  active: number;
};

const key = Symbol.for("site-behavior-lab.local-pdf-renderer");
const host = globalThis as typeof globalThis & { [key]?: PdfPool };
const pool: PdfPool = host[key] ??= {
  launchPromise: null, launchedBrowser: null, idleTimer: null, active: 0
};

export class ReportPdfUnavailableError extends Error {
  readonly status: number;
  constructor(message: string, status = 503) {
    super(message);
    this.name = "ReportPdfUnavailableError";
    this.status = status;
  }
}

/**
 * Seed and read the memoized renderer, for tests only.
 *
 * `browserForTests` deliberately bypasses `browserForRendering`, so it can
 * never observe what happens to the MEMO when a render fails. That is exactly
 * where the eviction bug lived, so these give a test the one thing that seam
 * cannot: a render that goes through the memoized browser.
 */
export function seedRenderBrowserForTests(browser: RenderBrowser | null): void {
  pool.launchPromise = browser ? Promise.resolve(browser) : null;
  pool.launchedBrowser = browser;
}

export function memoizedRenderBrowserForTests(): RenderBrowser | null {
  return pool.launchedBrowser;
}

/** Both routes reserve the same slot. Only the browser process is reused.
 * Each legacy page owns its context. v3 uses an offline JS-disabled context. */
export function reservePdfRender(): () => void {
  if (pool.active >= MAX_CONCURRENT_REPORT_PDF_RENDERS) {
    throw new ReportPdfUnavailableError(
      "The report renderer is busy. Print the page from your browser, or retry shortly.", 503
    );
  }
  pool.active++;
  if (pool.idleTimer) clearTimeout(pool.idleTimer);
  pool.idleTimer = null;
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    pool.active--;
    if (pool.active === 0 && pool.launchPromise) {
      pool.idleTimer = setTimeout(() => {
        pool.idleTimer = null;
        if (!pool.active) discardPdfBrowser();
      }, IDLE_SHUTDOWN_MS);
      pool.idleTimer.unref?.();
    }
  };
}

export function discardPdfBrowser(browser?: RenderBrowser): void {
  if (browser && pool.launchedBrowser !== browser) {
    void browser.close().catch(() => {});
    return;
  }
  const pending = pool.launchPromise;
  pool.launchPromise = null;
  pool.launchedBrowser = null;
  void pending?.then(b => b.close()).catch(() => {});
}

export async function browserForRendering(signal?: AbortSignal): Promise<RenderBrowser> {
  signal?.throwIfAborted();
  if (!pool.launchPromise) {
    const pending = withScannerOperationDeadline<Browser>(
      () => launchWithinCapacity(() => chromium.launch({
        headless: true,
        timeout: LAUNCH_TIMEOUT_MS,
        chromiumSandbox: chromiumSandboxEnabled(),
        args: ["--disable-background-networking", "--disable-sync", "--metrics-recording-only"],
        env: browserProcessEnvironment()
      })),
      {
        label: "Report PDF browser launch",
        timeoutMs: LAUNCH_TIMEOUT_MS,
        createTimeoutError: () => new ReportPdfUnavailableError("The PDF renderer could not start in time.", 503),
        onLateSuccess: browser => browser.close()
      }
    ).then(browser => {
      // A cancelled caller may have discarded this launch before it settled.
      if (pool.launchPromise === pending) {
        pool.launchedBrowser = browser;
        browser.once("disconnected", () => {
          if (pool.launchedBrowser === browser) {
            pool.launchPromise = null;
            pool.launchedBrowser = null;
          }
        });
      }
      return browser;
    });
    pool.launchPromise = pending;
    void pending.catch(() => {
      if (pool.launchPromise === pending) pool.launchPromise = null;
    });
  }
  return signal ? waitForScanOperationV3(pool.launchPromise, signal) : pool.launchPromise;
}

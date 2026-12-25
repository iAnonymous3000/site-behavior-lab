import { chromium, errors, type Browser } from "playwright";
import { browserProcessEnvironment } from "./browser-process-env";
import { BROWSER_LAUNCH_TIMEOUT_MS, launchWithinCapacity } from "./chromium-capacity";
import { chromiumSandboxEnabled } from "./chromium-sandbox";
import { MAX_CONCURRENT_REPORT_PDF_RENDERS } from "./scan-limits";
import { PublicScanError } from "./public-errors";
import { ReportPdfBusyError, ReportPdfUnavailableError } from "./report-pdf-unavailable";
export { ReportPdfUnavailableError } from "./report-pdf-unavailable";
import { waitForScanOperationV3 } from "./v3/scanner/wait-for-operation";

const IDLE_SHUTDOWN_MS = 60_000;
// A cold archive export took about three seconds in the container. Let one
// overlapping reader wait for a normal print, never for a full render timeout.
const PDF_SLOT_WAIT_MS = 5_000;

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
  waiting?: () => void;
  retiring?: Set<RenderBrowser>;
};

const key = Symbol.for("site-behavior-lab.local-pdf-renderer");
const host = globalThis as typeof globalThis & { [key]?: PdfPool };
const pool: PdfPool = host[key] ??= {
  launchPromise: null, launchedBrowser: null, idleTimer: null, active: 0
};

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
export async function reservePdfRender(signal?: AbortSignal): Promise<() => void> {
  signal?.throwIfAborted();
  if (pool.active < MAX_CONCURRENT_REPORT_PDF_RENDERS) return takeSlot();
  if (pool.waiting) throw new ReportPdfBusyError();

  return new Promise((resolve, reject) => {
    const deadline = performance.now() + PDF_SLOT_WAIT_MS;
    const settle = () => {
      if (pool.waiting !== settle) return;
      pool.waiting = undefined;
      clearTimeout(timer);
      signal?.removeEventListener("abort", settle);
      if (signal?.aborted) reject(signal.reason);
      else if (pool.active >= MAX_CONCURRENT_REPORT_PDF_RENDERS || performance.now() >= deadline) {
        reject(new ReportPdfBusyError());
      } else {
        // Claim synchronously so a later caller cannot overtake this reader.
        resolve(takeSlot());
      }
    };
    const timer = setTimeout(settle, PDF_SLOT_WAIT_MS);
    pool.waiting = settle;
    signal?.addEventListener("abort", settle, { once: true });
  });
}

function takeSlot(): () => void {
  pool.active++;
  if (pool.idleTimer) clearTimeout(pool.idleTimer);
  pool.idleTimer = null;
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    pool.active--;
    if (pool.active === 0 && pool.retiring?.size) {
      for (const old of pool.retiring) void old.close().catch(() => {});
      pool.retiring.clear();
    }
    pool.waiting?.();
    if (pool.active === 0 && pool.launchPromise) {
      pool.idleTimer = setTimeout(() => {
        pool.idleTimer = null;
        if (!pool.active) discardPdfBrowser();
      }, IDLE_SHUTDOWN_MS);
      pool.idleTimer.unref?.();
    }
  };
}

// A detached page cleanup can fail after another print has acquired the
// slot. Remove the unhealthy launch immediately but spare its current user.
export function retirePdfBrowser(browser: RenderBrowser): void {
  if (browser === pool.launchedBrowser) {
    pool.launchedBrowser = null;
    pool.launchPromise = null;
    if (pool.idleTimer) clearTimeout(pool.idleTimer);
    pool.idleTimer = null;
  }
  if (pool.active) (pool.retiring ??= new Set()).add(browser);
  else void browser.close().catch(() => {});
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

function yieldIfIdle(browser: Browser) {
  if (pool.active !== 0 || browser !== pool.launchedBrowser) return null;
  // Stop reusing it synchronously, before another request can reserve it.
  if (pool.idleTimer) clearTimeout(pool.idleTimer);
  pool.idleTimer = null;
  pool.launchedBrowser = null;
  pool.launchPromise = null;
  return browser.close();
}

export async function browserForRendering(signal?: AbortSignal): Promise<RenderBrowser> {
  signal?.throwIfAborted();
  if (!pool.launchPromise) {
    const pending = launchWithinCapacity(() => chromium.launch({
      headless: true,
      timeout: BROWSER_LAUNCH_TIMEOUT_MS,
      chromiumSandbox: chromiumSandboxEnabled(),
      args: ["--disable-background-networking", "--disable-sync", "--metrics-recording-only"],
      env: browserProcessEnvironment()
    }), yieldIfIdle).catch(error => {
      if (error instanceof errors.TimeoutError || (error instanceof PublicScanError && error.status === 503)) {
        throw new ReportPdfUnavailableError("The PDF renderer could not start in time.");
      }
      throw error;
    }).then(browser => {
      // A cancelled caller may have discarded this launch before it settled.
      if (pool.launchPromise === pending) {
        pool.launchedBrowser = browser;
        const disconnected = () => {
          if (pool.launchedBrowser === browser) {
            pool.launchPromise = null;
            pool.launchedBrowser = null;
          }
        };
        browser.once("disconnected", disconnected);
        // The disconnect may precede registration of the listener.
        if (!browser.isConnected()) {
          disconnected();
          throw new ReportPdfUnavailableError("The PDF renderer stopped during startup.");
        }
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

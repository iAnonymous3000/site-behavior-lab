import type { Browser, BrowserContext, Page } from "playwright";
import {
  SCANNER_CLEANUP_TIMEOUT_MS,
  runScannerCleanupWithinDeadline,
  withScannerOperationDeadline,
  type ScannerCleanupOperation
} from "../../scanner-resource-lifecycle";
import { waitForScanOperationV3 } from "./wait-for-operation";

type ArmLifetimeOptions = {
  browser?: Browser;
  signal?: AbortSignal;
  scanDeadlineAtMs?: number;
  armDeadlineSignal?: AbortSignal;
  onContextCloseFailure?: () => void;
};

/**
 * The caller owns the scan. A shorter arm deadline allows a partial result,
 * while a caller abort (including the scan deadline) must reject the visit.
 */
export function createArmLifecycleV3(
  options: ArmLifetimeOptions,
  armDeadlineMs: number,
  onDeadline: () => void
) {
  const stopped = new AbortController();
  const drainLimit = Promise.withResolvers<never>();
  let drainTimer: ReturnType<typeof setTimeout> | undefined;
  let drained = false;
  const scanDeadlineAtMs = options.signal ? options.scanDeadlineAtMs : undefined;
  const armDeadlineAtMs = Math.min(Date.now() + armDeadlineMs, scanDeadlineAtMs ?? Infinity);
  const assertNotAborted = () => {
    if (options.signal?.aborted) throw new Error("Scan arm aborted by caller");
    if (disconnected || options.browser?.isConnected?.() === false) throw disconnected ?? new BrowserDisconnectedError();
    if (drained) throw stopped.signal.reason;
  };

  // The abort listener starts cleanup and the finalizer joins the same close.
  let context: BrowserContext | undefined;
  let contextClose: Promise<void> | undefined;
  const contextClosing = Promise.withResolvers<null>();
  const disposeContext = (owned: BrowserContext) => withScannerOperationDeadline(
    () => owned.close(),
    { label: "Chromium context close", timeoutMs: SCANNER_CLEANUP_TIMEOUT_MS }
  ).catch(() => options.onContextCloseFailure?.());
  const closeContext = () => {
    if (context && !contextClose) {
      contextClosing.resolve(null);
      contextClose = disposeContext(context);
    }
    return contextClose;
  };

  const stop = (reason: Error) => {
    if (stopped.signal.aborted) return;
    stopped.abort(reason);
    void closeContext();
    // Give an interrupted measurement time to return its partial evidence.
    // Some Playwright operations never settle, even after context closure.
    drainTimer = setTimeout(() => {
      drained = true;
      drainLimit.reject(reason);
    }, SCANNER_CLEANUP_TIMEOUT_MS);
  };
  const onAbort = () => stop(new Error("Scan arm aborted by caller"));
  let disconnected: BrowserDisconnectedError | undefined;
  const onDisconnect = () => {
    disconnected = new BrowserDisconnectedError();
    stop(disconnected);
  };
  options.browser?.once?.("disconnected", onDisconnect);
  const onDeadlineSignal = () => {
    if (stopped.signal.aborted) return;
    try {
      // CDP detaches and forgets the document identity synchronously on abort.
      onDeadline();
    } catch (error) {
      // Errors in a timer or event handler must reach the owning scan.
      drainLimit.reject(error);
    }
    stop(new Error("Scan arm deadline exceeded"));
  };
  options.signal?.addEventListener("abort", onAbort, { once: true });
  options.armDeadlineSignal?.addEventListener("abort", onDeadlineSignal, { once: true });
  // When the scan owns the earlier (or equal) bound, its abort alone must
  // end the visit. A competing timer can turn a 504 into a partial success.
  const deadlineTimer = armDeadlineAtMs !== scanDeadlineAtMs
    ? setTimeout(onDeadlineSignal, armDeadlineMs)
    : undefined;

  const acquireContext = async (pending: Promise<BrowserContext>) => {
    context = await waitForScanOperationV3(pending, stopped.signal, disposeContext);
    // An abort can race the handoff. The finalizer now owns this context.
    stopped.signal.throwIfAborted();
    return context;
  };
  const waitForSetup = async (start: () => Promise<unknown>) => {
    stopped.signal.throwIfAborted();
    // A setup command can trigger cancellation and reject in the same turn.
    // Preserve its own failure while allowing an unanswered command to stop.
    await Promise.race([start(), contextClosing.promise]);
    stopped.signal.throwIfAborted();
  };
  const openPage = async (): Promise<Page | null> => {
    assertNotAborted();
    if (!context || stopped.signal.aborted) return null;
    // The context owns any late page. A policy page can be interrupted after
    // a visit already has reportable evidence.
    const page = await Promise.race([context.newPage(), contextClosing.promise]);
    assertNotAborted();
    return stopped.signal.aborted ? null : page;
  };

  async function run<T>(visit: () => Promise<T>, interrupted: () => T, cleanup: ScannerCleanupOperation[]): Promise<T> {
    try {
      const result = await Promise.race([visit(), drainLimit.promise]);
      assertNotAborted();
      return result;
    } catch (error) {
      if (!stopped.signal.aborted || error !== stopped.signal.reason) throw error;
      if (options.signal?.aborted) throw new Error("Scan arm aborted by caller");
      if (disconnected) throw disconnected;
      return interrupted();
    } finally {
      clearTimeout(deadlineTimer);
      clearTimeout(drainTimer);
      options.signal?.removeEventListener("abort", onAbort);
      options.browser?.off?.("disconnected", onDisconnect);
      options.armDeadlineSignal?.removeEventListener("abort", onDeadlineSignal);
      await Promise.all([runScannerCleanupWithinDeadline(cleanup), closeContext()]);
    }
  }

  return { signal: stopped.signal, armDeadlineAtMs, assertNotAborted, acquireContext, waitForSetup, openPage, run };
}

class BrowserDisconnectedError extends Error {
  constructor() {
    super("Chromium disconnected during the visit");
    this.name = "BrowserDisconnectedError";
  }
}

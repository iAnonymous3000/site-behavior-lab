import type { Page } from "playwright";
import type { ScanPhaseRecordV3, ScrollTimeoutPointV3 } from "../schema";
import type { CdpSessionCollectorV3 } from "./cdp-session";
import { sleep, withEvalTimeout, type InteractionPhaseV3 } from "./interaction-phase";

export const SCROLL_DWELL_MS = 3_000;

export async function runScrollPhaseV3(
  phase: InteractionPhaseV3,
  enabled: boolean,
  dwellMs: number,
  collector: Pick<CdpSessionCollectorV3, "readScrollMetrics" | "snapshotPhaseState">
): Promise<void> {
  if (!enabled || phase.loadOutcome !== "ok" || phase.deadlineExceeded) {
    phase.finish({
      status: "skipped",
      reason: phase.deadlineExceeded ? "arm-deadline-exceeded" : !enabled ? "probe-disabled" : phase.loadOutcome
    });
    return;
  }
  let reason: string | undefined;
  let scrollTimeoutAt: ScrollTimeoutPointV3 | undefined;
  try {
    ({ reason, scrollTimeoutAt } = await runBoundedScroll(phase.page, dwellMs, collector, phase.signal));
    if (!phase.signal.aborted) await collector.snapshotPhaseState();
  } catch {
    phase.assertNotAborted();
    reason ??= "scroll-error";
  }
  if (phase.deadlineExceeded) reason = "arm-deadline-exceeded";
  phase.finish({
    status: reason ? "partial" : "completed",
    ...(reason === "scroll-timeout" && scrollTimeoutAt ? { scrollTimeoutAt } : {}),
    ...(reason ? { reason } : {})
  });
}

export async function runBoundedScroll(
  page: Page,
  dwellMs: number,
  collector: Pick<CdpSessionCollectorV3, "readScrollMetrics">,
  signal?: AbortSignal
): Promise<Pick<ScanPhaseRecordV3, "reason" | "scrollTimeoutAt">> {
  let pending: ScrollTimeoutPointV3 = "height";
  const timeoutMs = 5_000;
  const expiresAt = performance.now() + timeoutMs;
  const initial = collector.readScrollMetrics();
  // A timeout cannot cancel an in-page loop. Issue each step from the scanner
  // only after the last pause has finished. The handle fixes the height and
  // belongs to the original document, so a navigation invalidates it.
  const scroll = async () => {
    const step = await page.evaluateHandle((deadline) => {
      const docHeight = Math.max(document.body?.scrollHeight ?? 0, document.documentElement?.scrollHeight ?? 0);
      return (frac: number) => {
        // The renderer may have been busy when the scanner sent this command.
        const now = Date.now();
        if (!Number.isFinite(now) || now >= deadline) return false;
        window.scrollTo(0, Math.round(docHeight * frac));
        return true;
      };
    }, Date.now() + timeoutMs);
    try {
      await initial;
      const steps = [0.35, 0.7, 1.0];
      for (const frac of steps) {
        if (signal?.aborted || performance.now() >= expiresAt) return false;
        const percent = frac === 0.35 ? 35 : frac === 0.7 ? 70 : 100;
        pending = `step-${percent}`;
        const completed = await step.evaluate((run, fraction) => run(fraction), frac);
        if (!completed || performance.now() >= expiresAt) return false;
        pending = `pause-${percent}`;
        // Start the pause after the renderer acknowledges the scroll. A page
        // can replace or throttle its timers, including during lazy loading.
        await sleep(200, signal);
      }
      // The next step checks the original document after each of the first
      // two pauses. Require that same round trip after the last pause too.
      if (signal?.aborted || performance.now() >= expiresAt) return false;
      pending = "final-ack";
      const acknowledged = await step.evaluate(() => true);
      return acknowledged && performance.now() < expiresAt;
    } finally {
      // Releasing a remote reference can stall after the last acknowledgement.
      // The browser context also owns the handle and closes at the end of the visit.
      void step.dispose().catch(() => {});
    }
  };
  const completed = await withEvalTimeout(scroll(), timeoutMs, false);
  // Keep the verdict and its evidence together even if a late browser reply arrives during the dwell.
  const timedOutAt = completed ? undefined : pending;
  // A signal-dependent idle stop would give the busier condition more time.
  await sleep(Math.min(dwellMs, SCROLL_DWELL_MS), signal);
  signal?.throwIfAborted();
  if (timedOutAt) return { reason: "scroll-timeout", scrollTimeoutAt: timedOutAt };

  // A page can replace scrollTo with a no-op. Check the original endpoint
  // independently after the dwell, without chasing newly loaded content.
  const before = await initial;
  const after = await collector.readScrollMetrics();
  if (before && after && before.viewport === after.viewport) {
    const depth = before.height - before.viewport;
    const reached = depth <= 0
      ? after.height <= after.viewport
      : after.top > before.top && after.top >= Math.floor(depth);
    if (reached) return {};
  }
  return { reason: "scroll-depth-unverified" };
}

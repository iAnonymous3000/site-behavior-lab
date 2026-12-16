import type { Page } from "playwright";
import type { LoadOutcomeV3, ScanPhaseRecordV3 } from "../schema";

/** Each interaction owns its outcome. The arm owns the start time, CDP
 * phase, records and cancellation. Read deadlineExceeded again after waits. */
export type InteractionPhaseV3 = {
  page: Page;
  signal: AbortSignal;
  readonly loadOutcome: LoadOutcomeV3;
  readonly deadlineExceeded: boolean;
  assertNotAborted: () => void;
  finish: (outcome: Pick<ScanPhaseRecordV3, "status" | "reason" | "scrollTimeoutAt">) => void;
};

export function withEvalTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(fallback);
    }, ms);
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal?.addEventListener("abort", finish, { once: true });
  });
}

import type { Frame, Page } from "playwright";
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

export function isInlineDocument(url: string): boolean {
  return /^(?:about:(?:srcdoc|blank)(?:[?#]|$)|blob:https?:\/\/)/.test(url);
}

// An inline document may inherit its creator’s origin. A sandbox can give it an opaque
// origin even when the parent has a normal URL. Check the actual document
// against the enclosing site, never a page-supplied base URL.
export async function inlineDocumentOrigin(frame: Frame): Promise<string | null> {
  let owner = frame.parentFrame();
  while (owner && isInlineDocument(owner.url())) owner = owner.parentFrame();
  if (!owner || !/^https?:\/\//.test(owner.url())) return null;
  const expected = new URL(owner.url()).origin;
  // document.open() can replace a blank document's location with the
  // writer's address. The effective origin and embedding frame are decisive.
  return frame.evaluate(origin =>
    window.frameElement?.localName === "iframe" && window.origin === origin ? origin : null, expected);
}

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

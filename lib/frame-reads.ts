import type { Frame, Page } from "playwright";

/** Bound a read-only pass across frames, including frames that never commit
 * a document. Return in input order and leave late or failed reads absent.
 * Do not use for clicks or any other operation that changes the page. */
export async function readFrameBatch<F, T>(
  frames: readonly F[],
  read: (frame: F, index: number) => Promise<T>,
  ms: number,
  signal?: AbortSignal
): Promise<(T | null)[]> {
  const results = Array<T | null>(frames.length).fill(null);
  if (signal?.aborted || !frames.length) return results;
  let open = true, next = 0;
  async function worker() {
    while (open && next < frames.length) {
      const i = next++;
      try {
        const value = await read(frames[i], i);
        if (open) results[i] = value;
      } catch { /* The caller records unavailable evidence. */ }
    }
  }
  const deadline = Promise.withResolvers<void>();
  const close = () => { open = false; deadline.resolve(); };
  signal?.addEventListener("abort", close, { once: true });
  const timer = setTimeout(close, ms);
  try {
    await Promise.race([deadline.promise, Promise.all(Array.from({ length: Math.min(16, frames.length) }, worker))]);
    return results;
  } finally {
    open = false;
    clearTimeout(timer);
    signal?.removeEventListener("abort", close);
  }
}

/**
 * Final snapshots cannot cover a document that left earlier. Observe the
 * lifetime of the visit's page, including out-of-process child frames. v3
 * uses the more precise CDP loader count for the top document. A changed
 * child path may also be a history update, so this only limits coverage.
 * Passing "next-phase" consumes the loss at an observation boundary.
 * Keep frame identities across it so a later reload still registers.
 */
export function watchFrameLoss(page: Page, includeMain: boolean): (boundary?: "next-phase") => boolean {
  const seen = new WeakMap<Frame, string>();
  let lost = false;
  page.on("framenavigated", frame => {
    if (!includeMain && frame === page.mainFrame()) return;
    const current = frame.url();
    const previous = seen.get(frame);
    if (previous && (previous === current || previous.split("#", 1)[0] !== current.split("#", 1)[0])) lost = true;
    seen.set(frame, current);
  });
  page.on("framedetached", frame => {
    if (seen.has(frame) || (!lost && frame !== page.mainFrame() && frame.url())) lost = true;
  });
  return boundary => {
    const prior = lost;
    if (boundary === "next-phase") lost = false;
    return prior;
  };
}

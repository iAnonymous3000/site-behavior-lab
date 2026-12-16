/**
 * Stop waiting when the scan ends, even if the underlying operation ignores
 * cancellation. The operation may have aborted the scan before returning its
 * promise, so always observe its settlement and dispose any late resource.
 * Once this promise fulfills, its caller owns the resource.
 */
export function waitForScanOperationV3<T>(
  pending: Promise<T>,
  signal?: AbortSignal,
  onLate?: (value: T) => void | PromiseLike<unknown>
): Promise<T> {
  if (!signal) return pending;
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });

    pending.then(
      (value) => {
        signal.removeEventListener("abort", abort);
        if (!signal.aborted) return resolve(value);
        try {
          void Promise.resolve(onLate?.(value)).catch(() => {});
        } catch {
          // Cleanup can also throw synchronously after cancellation.
        }
      },
      (error) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      }
    );
  });
}

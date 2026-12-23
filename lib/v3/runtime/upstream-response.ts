import { readDurableScanJobInternalResponseBytes } from "../../durable-scan-job-internal-response";
import { waitForScanOperationV3 } from "../scanner/wait-for-operation";

export class UpstreamHttpErrorV3 extends Error {
  constructor(label: string, readonly status: number) {
    super(`${label} failed with HTTP ${status}`);
  }
}

/** Cover headers and decoded bytes with the same deadline. Never forward
 * credentials across a redirect or wait on a late response's cancellation. */
export async function readUpstreamV3(
  fetchFn: typeof fetch, url: string, init: RequestInit & { signal: AbortSignal },
  label: string, maxBytes: number, expectedType?: string
): Promise<Uint8Array> {
  const { signal } = init;
  signal.throwIfAborted();
  const response = await waitForScanOperationV3(
    fetchFn(url, { ...init, redirect: "error" }), signal, late => late.body?.cancel()
  );
  try {
    signal.throwIfAborted();
    if (!response.ok) throw new UpstreamHttpErrorV3(label, response.status);
    const mime = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
    if (expectedType && mime && mime !== expectedType) {
      throw new Error(`${label} returned an invalid non-PDF payload`);
    }
    // The same decoder bounds R2 reads, including compressed and chunked bodies.
    return await readDurableScanJobInternalResponseBytes(response, signal, maxBytes);
  } catch (error) {
    if (!response.bodyUsed) void response.body?.cancel().catch(() => {});
    throw error;
  }
}

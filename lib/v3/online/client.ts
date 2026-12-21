import { fetchBytesResponseWithPolicy } from "../../client-fetch-policy";
import { scannerSubmission } from "../client-scan";
import { check } from "../journey/shape";
import { verifyReceipt, type Bundle } from "./evidence";
import { InvestigationProblem, readStream } from "./frames";
import { SIGNATURE_UNAVAILABLE } from "./signature";
import { CLIENT_MS, INVESTIGATION_PATH, LEGACY_VERSION, STREAM_BYTES, readIntent, type Intent } from "./protocol";
import type { Progress } from "./record";

export { InvestigationProblem, readStream };

function refused(r: Response) {
  const reason = r.status === 429 ? "The investigation or scan limit was reached. Try again later."
    : r.status === 401 ? "Check your scanner access key."
      : r.status === 403 ? "This scanner did not authorize the investigation."
        : r.status === 400 ? "Review the domain and permissions, then repeat the verification check."
          : r.status === 503 ? "The scanner is busy or unavailable. Try again later."
            : "The scanner did not return an investigation. Refresh before trying again.";
  return new InvestigationProblem(reason);
}

export async function requestInvestigation(resolveApiUrl: (path: string) => string, input: Intent, token: string, accessKey: string,
  signal: AbortSignal, notify: (p: Progress) => void, requireSignature = true): Promise<Bundle> {
  const intent = readIntent(input);
  if (requireSignature && intent.version !== LEGACY_VERSION && !globalThis.crypto?.subtle) {
    throw new InvestigationProblem(SIGNATURE_UNAVAILABLE);
  }
  const reader = readStream(intent, notify);
  try {
    const submission = scannerSubmission({ ...intent, turnstileToken: token || undefined }, accessKey, signal);
    const { bytes } = await fetchBytesResponseWithPolicy(resolveApiUrl(INVESTIGATION_PATH), submission, {
      label: "Online investigation", maxBytes: STREAM_BYTES, connectTimeoutMs: 75_000, operationTimeoutMs: CLIENT_MS,
      acceptResponse: r => r.status === 200 && r.headers.get("content-type")?.split(";")[0] === "application/x-ndjson",
      httpError: refused, onChunk: reader.onChunk
    });
    signal.throwIfAborted();
    const file = await verifyReceipt(reader.finish(bytes));
    // A hosted signed run must never silently downgrade to a standalone
    // checksum. An interrupted prefix remains explicitly unsigned.
    if (requireSignature && intent.version !== LEGACY_VERSION && file.evidence.stop !== "interrupted") check(file.receipt);
    signal.throwIfAborted();
    return file;
  } catch (error) {
    const prefix = reader.interrupted();
    if (prefix) return prefix;
    if (signal.aborted) throw new InvestigationProblem("Stopped waiting and requested cancellation. Some visits may already have run.");
    throw error;
  }
}

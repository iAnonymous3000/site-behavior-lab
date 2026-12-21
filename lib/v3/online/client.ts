import { fetchBytesResponseWithPolicy } from "../../client-fetch-policy";
import { isRecord } from "../../guards";
import { parseStrictJson } from "../../strict-json";
import { scannerSubmission } from "../client-scan";
import { check, object } from "../journey/shape";
import { verifyReceipt, type Bundle } from "./evidence";
import { CLIENT_MS, INVESTIGATION_PATH, LEGACY_VERSION, STREAM_BYTES, readIntent, requestId, type Intent } from "./protocol";
import { ReceiptReader } from "./receipt";
import { progress, type Progress } from "./record";
import { checkClaim, readClaim, readProof, type Claim } from "./signature";

export class InvestigationProblem extends Error { }

function refused(r: Response) {
  const reason = r.status === 429 ? "The investigation or scan limit was reached. Try again later."
    : r.status === 401 ? "Check your scanner access key."
      : r.status === 403 ? "This scanner did not authorize the investigation."
        : r.status === 400 ? "Review the domain and permissions, then repeat the verification check."
          : r.status === 503 ? "The scanner is busy or unavailable. Try again later."
            : "The scanner did not return an investigation. Refresh before trying again.";
  return new InvestigationProblem(reason);
}

const begin = object({ begin: requestId });
const update = object({ progress });
const announcement = object({ end: (value: unknown) => value, claim: readClaim });
const signature = object({ proof: readProof });

/** Parse each frame once. A broken connection can leave a verified prefix.
 * Invalid evidence, an explicit failure or a wrong final receipt never can. */
export function readStream(intent: Intent, onUpdate: (p: Progress) => void) {
  const reader = new ReceiptReader(intent);
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  // A server can split a single line into arbitrarily small reads. Keep
  // only that line in a growing buffer, never one allocation per read.
  let buffer = new Uint8Array(4096);
  let used = 0;
  function append(bytes: Uint8Array) {
    const end = used + bytes.byteLength;
    if (end > buffer.byteLength) {
      const next = new Uint8Array(Math.min(STREAM_BYTES, Math.max(end, buffer.byteLength * 2)));
      next.set(buffer.subarray(0, used));
      buffer = next;
    }
    buffer.set(bytes, used);
    used = end;
  }
  let pending: Progress | null = null;
  let complete: Bundle | null = null;
  let pendingClaim: Claim | null = null;
  let started = false;
  let failed = false;
  let total = 0;
  let visits = 0;
  let lines = 0;
  function line(raw: string) {
    check(++lines <= 256 && (!complete || pendingClaim));
    if (pendingClaim) {
      check(complete);
      const { proof } = signature(parseStrictJson(raw, 1024));
      complete = { ...complete, receipt: { claim: pendingClaim, proof } };
      pendingClaim = null;
      return;
    }
    if (!raw && started) return;
    const item = parseStrictJson(raw, STREAM_BYTES);
    check(isRecord(item));
    if (!started) {
      check(begin(item).begin === intent.requestId);
      started = true;
    } else if (Object.hasOwn(item, "error")) {
      const message = item.error === "location" && visits === 0 ?
        "The scanner could not confirm a US network at the start. The website was not visited. This attempt may count toward the limit." :
        item.error === "target" ? "The scanner could not verify a public website at this address." :
        "The investigation could not finish. A visit may have started.";
      throw new InvestigationProblem(message);
    } else if (Object.hasOwn(item, "progress")) {
      check(!pending);
      pending = update(item).progress;
      check(pending.number === ++visits);
      onUpdate(pending);
    } else if (Object.hasOwn(item, "capture")) {
      check(pending);
      reader.add(item, pending);
      pending = null;
    } else {
      check(!pending);
      if (Object.hasOwn(item, "claim")) {
        const { end, claim } = announcement(item);
        complete = reader.finish({ end });
        checkClaim(complete, claim);
        pendingClaim = claim;
      } else complete = reader.finish(item);
    }
  }
  function onChunk(chunk: Uint8Array) {
    try {
      total += chunk.byteLength;
      check(!failed && total <= STREAM_BYTES);
      let start = 0;
      for (let i = chunk.indexOf(10); i >= 0; i = chunk.indexOf(10, start)) {
        append(chunk.subarray(start, i));
        line(decoder.decode(buffer.subarray(0, used)));
        used = 0;
        start = i + 1;
      }
      if (chunk.length > start) append(chunk.subarray(start));
    } catch (error) {
      failed = true;
      throw error;
    }
  }
  function finish(bytes: Uint8Array) {
    try {
      check(!failed && total === bytes.length && used === 0);
      // A proxy can end a response cleanly between two verified lines.
      // Without the terminal checksum this is still an interrupted report.
      if (!complete || pendingClaim) {
        const partial = reader.partial();
        check(partial);
        return partial;
      }
      check(!pending);
      return complete;
    } catch (error) {
      failed = true;
      throw error;
    }
  }
  function interrupted() {
    if (failed || (complete && !pendingClaim)) return null;
    return reader.partial();
  }
  return { onChunk, finish, interrupted };
}

export async function requestInvestigation(resolveApiUrl: (path: string) => string, input: Intent, token: string, accessKey: string,
  signal: AbortSignal, notify: (p: Progress) => void, requireSignature = true): Promise<Bundle> {
  const intent = readIntent(input);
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
    // A hosted v2 run must never silently downgrade to a standalone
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

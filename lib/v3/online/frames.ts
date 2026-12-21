import { isRecord } from "../../guards";
import { parseStrictJson } from "../../strict-json";
import { check, object, oneOf } from "../journey/shape";
import type { Bundle } from "./evidence";
import { STREAM_BYTES, requestId, type Intent } from "./protocol";
import { ReceiptReader } from "./receipt";
import { progress, type Progress } from "./record";
import { checkClaim, readClaim, readProof, type Claim } from "./signature";

export class InvestigationProblem extends Error { }

const refusal = object({ error: oneOf("target", "location", "unavailable") });
const begin = object({ begin: requestId });
const update = object({ progress });
const announcement = object({ end: (value: unknown) => value, claim: readClaim });
const signature = object({ proof: readProof });

/** Parse each frame once. A broken connection can leave a verified prefix.
 * Invalid evidence, an explicit failure or a wrong final receipt never can. */
function frames(intent: Intent, onUpdate: (p: Progress) => void, deployment?: string) {
  const issuing = deployment !== undefined;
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
  let refused = false;
  let total = 0;
  let visits = 0;
  let lines = 0;
  function line(raw: string) {
    check(++lines <= (issuing ? 255 : 256) && !refused && (!complete || (!issuing && pendingClaim)));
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
      refusal(item);
      if (issuing) {
        refused = true;
        return;
      }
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
      } else {
        check(!issuing);
        complete = reader.finish(item);
      }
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
  function verifiedClaim() {
    check(issuing && !failed && used === 0);
    if (refused) return null;
    check(complete && pendingClaim && !pending);
    check(pendingClaim.deployment === deployment);
    return { claim: pendingClaim, remaining: STREAM_BYTES - total };
  }
  return { onChunk, finish, interrupted, verifiedClaim };
}

export function readStream(intent: Intent, onUpdate: (p: Progress) => void) {
  const { onChunk, finish, interrupted } = frames(intent, onUpdate);
  return { onChunk, finish, interrupted };
}

/** Bind the terminal claim to the checked capture chain and the complete
 * canonical evidence, reconstructed using the intent held at the edge.
 * Never accept a proof from upstream or sign an interrupted prefix. */
export function readForIssuance(intent: Intent, deployment: string) {
  check(/^[0-9a-f]{40}$/.test(deployment));
  const { onChunk, verifiedClaim } = frames(intent, () => {}, deployment);
  return { onChunk, verifiedClaim };
}

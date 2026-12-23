import { isRecord } from "../../guards";
import { parseStrictJson } from "../../strict-json";
import { check, object, oneOf } from "../journey/shape";
import { seal, type Bundle } from "./evidence";
import { issuerReader } from "./issuance";
import { ISSUER_FRAME_BYTES, STREAM_BYTES, requestId, type Intent } from "./protocol";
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
function frames(intent: Intent, onUpdate: (p: Progress) => void,
  issuer?: { deployment: string }) {
  const issuing = !!issuer;
  const reader = issuer ? issuerReader(intent) : new ReceiptReader(intent, visit => visit, seal);
  const limit = issuing ? ISSUER_FRAME_BYTES : STREAM_BYTES;
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  // A server can split a single line into arbitrarily small reads. Keep
  // only that line in a growing buffer, never one allocation per read.
  let buffer = new Uint8Array(4096);
  let used = 0;
  function append(bytes: Uint8Array) {
    const end = used + bytes.byteLength;
    check(end <= limit);
    if (end > buffer.byteLength) {
      const next = new Uint8Array(Math.min(limit, Math.max(end, buffer.byteLength * 2)));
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
    const item = parseStrictJson(raw, limit);
    check(isRecord(item));
    if (!started) {
      check(begin(item).begin === intent.requestId);
      started = true;
    } else if (Object.hasOwn(item, "error")) {
      refusal(item);
      if (issuing) {
        reader.discard();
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
        check(!issuer || claim.deployment === issuer.deployment);
        complete = reader.finish({ end });
        checkClaim(complete, claim);
        pendingClaim = claim;
        if (issuing) {
          reader.discard();
          complete = null;
        }
      } else {
        check(!issuing);
        complete = reader.finish(item);
      }
    }
  }
  function onChunk(chunk: Uint8Array, forward?: (validated: Uint8Array, terminal: boolean) => void) {
    try {
      total += chunk.byteLength;
      check(!failed && total <= STREAM_BYTES);
      let start = 0;
      for (let i = chunk.indexOf(10); i >= 0; i = chunk.indexOf(10, start)) {
        append(chunk.subarray(start, i));
        line(decoder.decode(buffer.subarray(0, used)));
        // A terminal can span arbitrary reads. Never forward its prefix
        // before checking the complete claim and deployment.
        if (forward) {
          const frame = new Uint8Array(used + 1);
          frame.set(buffer.subarray(0, used));
          frame[used] = 10;
          forward(frame, issuing && pendingClaim !== null);
        }
        used = 0;
        start = i + 1;
      }
      if (chunk.length > start) append(chunk.subarray(start));
    } catch (error) {
      failed = true;
      reader.discard();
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
      reader.discard();
      throw error;
    }
  }
  function interrupted() {
    if (failed) return null;
    // Never ignore bytes after a final frame. The caller still has to
    // verify the signature, just as it would after a clean end of stream.
    if (complete && !pendingClaim) return !used && !pending ? complete : null;
    return reader.partial();
  }
  function verifiedClaim() {
    check(issuing && !failed && used === 0);
    if (refused) return null;
    check(pendingClaim && !pending && pendingClaim.deployment === issuer?.deployment);
    return { claim: pendingClaim, remaining: STREAM_BYTES - total };
  }
  return { onChunk, finish, interrupted, verifiedClaim, discard: () => { failed = true; reader.discard(); } };
}

export function readStream(intent: Intent, onUpdate: (p: Progress) => void) {
  const { onChunk, finish, interrupted } = frames(intent, onUpdate);
  return { onChunk: (chunk: Uint8Array) => onChunk(chunk), finish, interrupted };
}

/** Bind the terminal claim to the checked capture chain and the complete
 * canonical evidence, reconstructed using the intent held at the edge.
 * Never accept a proof from upstream or sign an interrupted prefix. */
export function readForIssuance(intent: Intent, deployment: string) {
  check(/^[0-9a-f]{40}$/.test(deployment));
  const { onChunk, verifiedClaim, discard } = frames(intent, () => {}, { deployment });
  return { onChunk, verifiedClaim, discard };
}

import { parseStrictJson } from "../lib/strict-json";
import { check, object } from "../lib/v3/journey/shape";
import { STREAM_BYTES } from "../lib/v3/online/protocol";
import {
  KEY_ALGORITHM, SIGN_ALGORITHM, claimBytes, hex, keyFingerprint, readClaim, readProof,
  type Claim, type Proof
} from "../lib/v3/online/signature";

// Dedicated singleton storage. No other credential is a signing seed.
// workerd storage cannot serialize CryptoKey. Keep the encoding only in
// the DO, import non-extractably for use, never export through RPC or logs.
const SLOT = "sbl/investigations/receipt-signer/p256/v1";
type Material = { pkcs8: ArrayBuffer; publicKey: string };

async function keys(storage: DurableObjectStorage) {
  const found = storage.kv.get<Material>(SLOT);
  if (found !== undefined) return found;
  const pair = await crypto.subtle.generateKey(KEY_ALGORITHM, true, ["sign", "verify"]) as CryptoKeyPair;
  const fresh = {
    pkcs8: await crypto.subtle.exportKey("pkcs8", pair.privateKey),
    publicKey: hex(await crypto.subtle.exportKey("raw", pair.publicKey))
  };
  // Concurrent first lookups may complete key generation out of order.
  // The first committed public key wins across requests and cold starts.
  return storage.transactionSync(() => {
    const existing = storage.kv.get<Material>(SLOT);
    if (existing !== undefined) return existing;
    storage.kv.put(SLOT, fresh);
    return fresh;
  });
}

export async function publicSigningKey(storage: DurableObjectStorage) {
  const { publicKey } = await keys(storage);
  return { algorithm: "ECDSA-P256-SHA256", publicKey, sha256: keyFingerprint(publicKey) };
}

export async function signStudy(storage: DurableObjectStorage, value: Claim): Promise<Proof> {
  const claim = readClaim(value);
  const age = Date.now() - Date.parse(claim.startedAt);
  check(age >= -60_000 && age <= 900_000);
  const { pkcs8, publicKey } = await keys(storage);
  const key = await crypto.subtle.importKey("pkcs8", pkcs8, KEY_ALGORITHM, false, ["sign"]);
  const signature = hex(await crypto.subtle.sign(SIGN_ALGORITHM, key, claimBytes(claim)));
  return readProof({ publicKey, signature });
}

const terminal = object({ end: (input: unknown) => input, claim: readClaim });
const suffixLength = 2048;

/** Only the trusted response to an admitted investigation reaches this
 * function. Pass the original frames immediately. Hold a fixed-size suffix
 * to find the final claim across arbitrary byte splits, never a second
 * report, a polling job, a client-supplied digest or a public signing API. */
export function issueAtEnd(response: Response, admittedScope: string, sign: (claim: Claim) => Promise<Proof>) {
  if (!response.body || response.status !== 200 ||
    response.headers.get("content-type")?.split(";")[0] !== "application/x-ndjson") return response;
  const encoding = response.headers.get("content-encoding");
  if (encoding && encoding.toLowerCase() !== "identity") {
    void response.body.cancel().catch(() => {});
    throw new Error("Expected an uncompressed investigation stream.");
  }
  const input = response.body.getReader();
  let tail = new Uint8Array();
  let total = 0;
  let cancelled = false;
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const data = await input.read();
        if (cancelled) return;
        if (!data.done) {
          const chunk = data.value;
          total += chunk.byteLength;
          check(total <= STREAM_BYTES);
          const length = Math.min(total, suffixLength);
          const end = chunk.subarray(-length);
          const previous = tail.subarray(tail.length - (length - end.length));
          tail = new Uint8Array(length);
          tail.set(previous);
          tail.set(end, previous.length);
          controller.enqueue(chunk);
          return;
        }
        if (tail.length > 1 && tail.at(-1) === 10) {
          const start = tail.lastIndexOf(10, tail.length - 2) + 1;
          if (start || total <= suffixLength) {
            const last = new TextDecoder("utf-8", { fatal: true }).decode(tail.subarray(start, tail.length - 1));
            if (last.startsWith('{"end":') && last.includes('"claim":')) {
              const { claim, end } = terminal(parseStrictJson(last, suffixLength));
              check(claim.scopeSha256 === admittedScope && !!end && typeof end === "object" &&
                "sha256" in end && claim.evidenceSha256 === end.sha256 && "stop" in end && end.stop !== "interrupted");
              const proof = readProof(await sign(claim));
              if (!cancelled) controller.enqueue(new TextEncoder().encode(JSON.stringify({ proof }) + "\n"));
            }
          }
        }
        if (!cancelled) controller.close();
      } catch {
        void input.cancel().catch(() => {});
        if (!cancelled) controller.error(new Error("The investigation receipt could not be completed."));
      }
    },
    cancel() {
      cancelled = true;
      void input.cancel().catch(() => {});
    }
  });
  return new Response(stream, { headers });
}

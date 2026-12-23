import { check } from "../lib/v3/journey/shape";
import { readForIssuance } from "../lib/v3/online/frames";
import type { Intent } from "../lib/v3/online/protocol";
import {
  KEY_ALGORITHM, SIGN_ALGORITHM, claimBytes, hex, keyFingerprint, readClaim, readProof, verifySignature,
  type Claim, type Proof
} from "../lib/v3/online/signature";

// Dedicated singleton storage. No other credential is a signing seed.
// workerd storage cannot serialize CryptoKey. Keep the encoding only in
// the DO, import non-extractably for use, never export through RPC or logs.
const SLOT = "sbl/investigations/receipt-signer/p256/v1";
type Material = { pkcs8: ArrayBuffer; publicKey: string };
// Only the singleton key slot and its atomic initialization are needed.
// Keep the same adapter usable in isolated receipt interoperability tests.
type SigningStorage = {
  kv: { get<T>(key: string): T | undefined; put(key: string, value: Material): void };
  transactionSync<T>(fn: () => T): T;
};

async function keys(storage: SigningStorage, expected?: string) {
  const found = storage.kv.get<Material>(SLOT);
  // Production has already been initialized. Never create a new identity
  // silently after a storage reset or namespace migration.
  if (expected !== undefined) {
    check(found !== undefined && keyFingerprint(found.publicKey) === expected);
    return found;
  }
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

export async function publicSigningKey(storage: SigningStorage, expected?: string) {
  const { publicKey } = await keys(storage, expected);
  return { algorithm: "ECDSA-P256-SHA256", publicKey, sha256: keyFingerprint(publicKey) };
}

export async function signStudy(storage: SigningStorage, value: Claim, deployment: string | undefined, expected?: string): Promise<Proof> {
  const claim = readClaim(value);
  check(claim.deployment === deployment);
  const age = Date.now() - Date.parse(claim.startedAt);
  check(age >= -60_000 && age <= 900_000);
  const { pkcs8, publicKey } = await keys(storage, expected);
  const key = await crypto.subtle.importKey("pkcs8", pkcs8, KEY_ALGORITHM, false, ["sign"]);
  const signature = hex(await crypto.subtle.sign(SIGN_ALGORITHM, key, claimBytes(claim)));
  const proof = readProof({ publicKey, signature });
  if (expected !== undefined) check(await verifySignature({ claim, proof }) === expected);
  return proof;
}

/** Forward verified frames with backpressure. Keep one bounded reduced case
 * in memory, without persisting any study or accepting a caller-supplied hash.
 * This attests the bytes and build. It cannot establish how the site behaved. */
export function issueAtEnd(response: Response, intent: Intent, deployment: string | undefined,
  sign: (claim: Claim) => Promise<Proof>) {
  if (response.status !== 200) return response;
  const encoding = response.headers.get("content-encoding");
  if (!deployment || !/^[0-9a-f]{40}$/.test(deployment) || !response.body || response.headers.get("content-type")?.split(";")[0] !== "application/x-ndjson" ||
      (encoding && encoding.toLowerCase() !== "identity")) {
    void response.body?.cancel().catch(() => {});
    throw new Error("Expected a verifiable investigation stream.");
  }
  const frames = readForIssuance(intent, deployment);
  const input = response.body.getReader();
  let cancelled = false;
  let terminal: Uint8Array | undefined;
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  headers.delete("etag");
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        for (;;) {
          const data = await input.read();
          if (cancelled) return;
          if (data.done) break;
          let forwarded = false;
          frames.onChunk(data.value, (frame, final) => {
            if (final) {
              terminal = frame;
              return;
            }
            controller.enqueue(frame);
            forwarded = true;
          });
          if (forwarded) return;
        }
        const verified = frames.verifiedClaim();
        if (verified) {
          // Fixed-width public point and signature. Reserve space before
          // contacting the signer, including the line terminator.
          const required = '{"proof":{"publicKey":"","signature":""}}\n'.length + 130 + 128;
          check(terminal && verified.remaining >= required);
          const proof = readProof(await sign(verified.claim));
          const bytes = new TextEncoder().encode(JSON.stringify({ proof }) + "\n");
          check(bytes.byteLength === required);
          if (!cancelled) {
            controller.enqueue(terminal);
            controller.enqueue(bytes);
          }
        }
        if (!cancelled) controller.close();
      } catch {
        frames.discard();
        void input.cancel().catch(() => {});
        if (!cancelled) controller.error(new Error("The investigation receipt could not be completed."));
      }
    },
    cancel() {
      cancelled = true;
      frames.discard();
      void input.cancel().catch(() => {});
    }
  });
  return new Response(stream, { headers });
}

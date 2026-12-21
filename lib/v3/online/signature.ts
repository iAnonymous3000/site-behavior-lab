/** Public verification material. No secret or network dependency. The
 * evidence commits to the entire run including scope, stop and visit order.
 * A key carried by the same file cannot establish the issuer's identity. */
import { sha256BytesHex } from "../../sha256";
import { canonicalJsonV3 } from "../canonical-json";
import { check, object, oneOf, text } from "../journey/shape";
import { FOURTH_VERSION, ONLINE_VERSION, SECOND_VERSION, THIRD_VERSION, type Intent } from "./protocol";
import type { Case } from "./record";

export const KEY_PATH = "/.well-known/sitebehavior-investigation-key.json";
export const KEY_ALGORITHM = { name: "ECDSA", namedCurve: "P-256" } as const;
export const SIGN_ALGORITHM = { name: "ECDSA", hash: "SHA-256" } as const;
const RECEIPT = "sbl-investigation-receipt/1";
const hash = text(/^[0-9a-f]{64}$/);
const point = text(/^04[0-9a-f]{128}$/);
export const readClaim = object({
  version: oneOf(RECEIPT), study: oneOf(SECOND_VERSION, THIRD_VERSION, FOURTH_VERSION, ONLINE_VERSION), deployment: text(/^[a-f0-9]{40}$/),
  startedAt: text(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/), scopeSha256: hash, evidenceSha256: hash
});
export type Claim = ReturnType<typeof readClaim>;
export const readProof = object({ publicKey: point, signature: text(/^[a-f0-9]{128}$/) });
export type Proof = ReturnType<typeof readProof>;
export const readReceipt = object({ claim: readClaim, proof: readProof });
export type SignedReceipt = ReturnType<typeof readReceipt>;

export const hex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join("");
const bytes = (value: string) => Uint8Array.from(value.match(/../g)!, pair => parseInt(pair, 16));
export const keyFingerprint = (publicKey: string) => sha256BytesHex(bytes(point(publicKey)));
export const claimBytes = (c: Claim) => new TextEncoder().encode(canonicalJsonV3(readClaim(c)));
export const scopeDigest = (intent: Intent) => sha256BytesHex(new TextEncoder().encode(canonicalJsonV3(intent)));

export function makeClaim(file: { evidence: Case; sha256: string }, deployment: string): Claim {
  const { intent, startedAt, stop } = file.evidence;
  check(stop !== "interrupted");
  return readClaim({
    version: RECEIPT, study: intent.version, deployment, startedAt, evidenceSha256: file.sha256,
    scopeSha256: scopeDigest(intent)
  });
}

export function checkClaim(file: { evidence: Case; sha256: string }, claim: Claim) {
  check(canonicalJsonV3(makeClaim(file, claim.deployment)) === canonicalJsonV3(claim));
}

export const SIGNATURE_UNAVAILABLE = "This browser cannot verify signed evidence here. Use HTTPS or localhost in a browser with Web Crypto.";
export class SignatureUnavailable extends Error {
  constructor() { super(SIGNATURE_UNAVAILABLE); }
}

export async function verifySignature(receipt: SignedReceipt) {
  const { proof, claim } = readReceipt(receipt);
  if (!globalThis.crypto?.subtle) throw new SignatureUnavailable();
  const key = await crypto.subtle.importKey("raw", bytes(proof.publicKey), KEY_ALGORITHM, false, ["verify"]);
  check(await crypto.subtle.verify(SIGN_ALGORITHM, key, bytes(proof.signature), claimBytes(claim)));
  return keyFingerprint(proof.publicKey);
}

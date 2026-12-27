// Independent signature verification with Node's native crypto and a
// separately obtained public key. No target, key-server or model calls.
// Only the duplicate-key-rejecting parser is shared with the application.
import { createHash, createPublicKey, verify } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { strict as assert } from "node:assert";
import { parseStrictJson } from "../lib/strict-json.ts";

const sha = bytes => createHash("sha256").update(bytes).digest("hex");
export function readDocument(path, limit) {
  assert.ok(path && !path.startsWith("-"));
  const expected = lstatSync(path);
  assert.ok(expected.isFile() && expected.size > 0 && expected.size <= limit);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const file = fstatSync(fd);
    assert.ok(file.isFile() && file.dev === expected.dev && file.ino === expected.ino && file.size === expected.size);
    const bytes = Buffer.alloc(file.size + 1);
    let size = 0;
    while (size < bytes.length) {
      const n = readSync(fd, bytes, size, bytes.length - size, null);
      if (!n) break;
      size += n;
    }
    assert.equal(size, expected.size);
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, size));
    return { data: parseStrictJson(text, limit), size };
  } finally {
    closeSync(fd);
  }
}

function sorted(x) {
  if (Array.isArray(x)) return x.map(sorted);
  if (!x || typeof x !== "object") return x;
  return Object.fromEntries(Object.keys(x).sort().map(k => [k, sorted(x[k])]));
}
const canonical = value => Buffer.from(JSON.stringify(sorted(value)));
const keys = (o, ...names) => assert.deepEqual(Object.keys(o).sort(), names.sort());

export function trustedKey(trusted) {
  keys(trusted, "algorithm", "sha256", "publicKey");
  assert.equal(trusted.algorithm, "ECDSA-P256-SHA256");
  assert.match(trusted.publicKey, /^04[a-f0-9]{128}$/);
  const point = Buffer.from(trusted.publicKey, "hex");
  assert.equal(sha(point), trusted.sha256);
  const key = createPublicKey({ format: "jwk", key: {
    kty: "EC", crv: "P-256", x: point.subarray(1, 33).toString("base64url"), y: point.subarray(33).toString("base64url")
  } });
  return key;
}

export function verifyStudy(file, trusted) {
  keys(file, "receipt", "sha256", "evidence");
  const { evidence, receipt, sha256 } = file;
  keys(receipt, "claim", "proof");
  const { claim, proof } = receipt;
  keys(proof, "signature", "publicKey");
  const key = trustedKey(trusted);
  assert.equal(proof.publicKey, trusted.publicKey);
  assert.match(proof.signature, /^[a-f0-9]{128}$/);
  assert.equal(sha(canonical(evidence)), sha256);
  assert.ok(["sbl-online/2", "sbl-online/3", "sbl-online/4", "sbl-online/5", "sbl-online/6", "sbl-online/7", "sbl-online/8", "sbl-online/9", "sbl-online/10", "sbl-online/11"].includes(evidence.intent.version));
  assert.notEqual(evidence.stop, "interrupted");
  assert.equal(evidence.intent.authorized, true);
  assert.match(evidence.startedAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  assert.equal(new Date(evidence.startedAt).toISOString(), evidence.startedAt);
  assert.match(claim.deployment, /^[a-f0-9]{40}$/);
  assert.deepEqual(claim, {
    version: "sbl-investigation-receipt/1", study: evidence.intent.version, deployment: claim.deployment,
    startedAt: evidence.startedAt, scopeSha256: sha(canonical(evidence.intent)), evidenceSha256: sha256
  });
  assert.ok(verify("sha256", canonical(claim), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(proof.signature, "hex")));
  return { signature: "verified against supplied key", keySha256: trusted.sha256, ...claim,
    limit: "Authenticates the bytes under this key. Check study coverage, findings and issuer independently." };
}
if (import.meta.main) try {
  if (process.argv.length !== 4) {
    console.error("Usage · node scripts/verify-investigation-receipt.mjs study.json trusted-key.json");
    process.exitCode = 2;
  } else {
    console.log(JSON.stringify(verifyStudy(readDocument(process.argv[2], 8 * 1024 * 1024).data, readDocument(process.argv[3], 2048).data), null, 2));
  }
} catch {
  console.error("The signed study could not be verified against the supplied key.");
  process.exitCode = 1;
}

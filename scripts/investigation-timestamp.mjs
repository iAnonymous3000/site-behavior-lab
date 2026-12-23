/** Offline RFC 3161 client. The only item for a chosen authority is
 * request.tsq. Treat both JSON files, the salt and the source as private. */
import { strict as assert } from "node:assert";
import { createHash, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { closeSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseStrictJson } from "../lib/strict-json.ts";

const schema = "sbl-timestamp/1";
const limit = 1024 * 1024;
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const write = (path, body) => writeFileSync(path, body, { flag: "wx", mode: 0o600 });
const save = (path, record) => write(path, JSON.stringify(record, null, 2) + "\n");

function read(path, max = limit) {
  const stat = lstatSync(path);
  assert.ok(stat.isFile() && stat.size > 0 && stat.size <= max);
  const fd = openSync(path, "r");
  try {
    const actual = fstatSync(fd);
    assert.ok(actual.ino === stat.ino && actual.dev === stat.dev && actual.size === stat.size && actual.isFile());
    const bytes = Buffer.alloc(stat.size + 1);
    let used = 0;
    while (used < bytes.length) {
      const n = readSync(fd, bytes, used, bytes.length - used);
      if (!n) break;
      used += n;
    }
    assert.equal(used, stat.size);
    return bytes.subarray(0, used);
  } finally {
    closeSync(fd);
  }
}
function decode(text, max) {
  const bytes = Buffer.from(text, "base64");
  assert.ok(bytes.length > 0 && bytes.length <= max && bytes.toString("base64") === text);
  return bytes;
}

function run(directory, operation, source, args) {
  const at = name => join(directory, name);
  write(at("empty.cnf"), "");
  const ts = (...options) => execFileSync("openssl", ["ts", ...options], {
    cwd: directory, env: { LC_ALL: "C", PATH: process.env.PATH, OPENSSL_CONF: at("empty.cnf"),
      SSL_CERT_DIR: directory, SSL_CERT_FILE: at("trusted.pem") },
    timeout: 15000, maxBuffer: limit * 5, stdio: ["ignore", "pipe", "pipe"]
  });
  const sourceSha256 = sha(read(source, 52 * limit));
  function subject(salt) {
    assert.match(salt, /^[0-9a-f]{64}$/);
    // Domain separation, unpredictable salt, exact file hash. The original
    // bytes stay out of the timestamp request and the OpenSSL process.
    write(at("subject"), [schema, salt, sourceSha256, ""].join("\n"));
  }
  if (operation === "request") {
    const salt = randomBytes(32).toString("hex");
    subject(salt);
    const query = ts("-query", "-data", "subject", "-sha256", "-cert");
    assert.ok(query.length > 0 && query.length <= 4096);
    mkdirSync(args[0], { mode: 0o700 });
    save(join(args[0], "private.json"), { schema, sourceSha256, salt, query: query.toString("base64") });
    write(join(args[0], "request.tsq"), query);
    return { querySha256: sha(query), scope: "Request prepared locally. No timestamp issued. Only request.tsq is for the authority." };
  }

  const seal = operation === "seal";
  const json = new TextDecoder("utf8", { fatal: true }).decode(read(args[0], 2 * limit));
  const packet = parseStrictJson(json, 2 * limit);
  const { salt, query, response } = packet;
  assert.deepEqual(packet, { schema, sourceSha256, salt, query, ...(!seal && { response }) });
  subject(salt);
  const request = decode(query, 4096);
  const reply = seal ? read(args[1]) : decode(response, limit);
  const trust = read(args[seal ? 2 : 1]);
  const chain = args[seal ? 4 : 2];
  write(at("query"), request);
  write(at("reply"), reply);
  write(at("trusted.pem"), trust);
  if (chain) write(at("chain.pem"), read(chain));

  // Require one complete DER object each. Reject otherwise-valid prefixes,
  // nonce-free requests and algorithms outside this format.
  assert.deepEqual(ts("-query", "-in", "query"), request);
  assert.deepEqual(ts("-reply", "-in", "reply"), reply);
  const description = ts("-query", "-in", "query", "-text").toString("ascii");
  assert.match(description, /^Hash Algorithm: sha256$/m);
  assert.match(description, /^Nonce: 0x[0-9A-Fa-f]+$/m);
  const verify = (...args) => {
    const result = ts("-verify", ...args, "-in", "reply", "-CAfile", "trusted.pem",
      ...(chain ? ["-untrusted", "chain.pem"] : []));
    assert.match(result.toString("ascii"), /^Verification: OK$/m);
  };
  verify("-queryfile", "query"); // issuer, imprint and original nonce
  verify("-data", "subject"); // independently reconstructed salted subject
  // The response status can contain free text outside the signed token.
  // Display only the verified token's TSTInfo and reject ambiguous output.
  write(at("token"), ts("-reply", "-in", "reply", "-token_out"));
  const token = ts("-reply", "-in", "token", "-token_in", "-text").toString("utf8");
  const times = token.split(/\r?\n/).filter(line => line.startsWith("Time stamp: "));
  assert.equal(times.length, 1);
  const issued = times[0].slice("Time stamp: ".length);
  assert.match(issued, /^[A-Z][a-z]{2} +\d{1,2} \d\d:\d\d:\d\d(?:\.\d+)? \d{4} GMT$/);
  if (seal) save(args[3], { ...packet, response: reply.toString("base64") });
  return { issued, sourceSha256, querySha256: sha(request), responseSha256: sha(reply), trustFileSha256: sha(trust),
    scope: "Timestamp checked against the supplied trust file. No revocation check. Does not certify observations, authorship, capture time or custody." };
}

const [operation, source, ...args] = process.argv.slice(2);
if (!(operation === "request" && args.length === 1 || operation === "seal" && [4, 5].includes(args.length) ||
  operation === "verify" && [2, 3].includes(args.length))) {
  console.error("Use request FILE NEW-DIRECTORY, seal FILE PRIVATE-JSON RESPONSE-TSR TRUST-PEM NEW-RECEIPT [CHAIN-PEM], or verify FILE RECEIPT TRUST-PEM [CHAIN-PEM].");
  process.exitCode = 2;
} else {
  let directory;
  try {
    directory = mkdtempSync(join(tmpdir(), "sbl-ts-"));
    console.log(JSON.stringify(run(directory, operation, source, args), null, 2));
  } catch {
    console.error("Timestamp operation failed. Check file bytes, request, response, independent trust file, OpenSSL support and unused output name.");
    process.exitCode = 1;
  } finally {
    if (directory) rmSync(directory, { recursive: true, force: true });
  }
}

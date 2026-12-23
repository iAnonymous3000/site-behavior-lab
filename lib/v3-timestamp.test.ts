import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

// A fresh isolated test authority, never trusted outside the temporary
// directory. No network, saved signing key or system trust changes.
test("offline timestamp binds exact bytes, salt, nonce and independently supplied root", t => {
  const cwd = mkdtempSync(join(tmpdir(), "sbl-ts-test-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const write = (file: string, data: string | Buffer) => writeFileSync(join(cwd, file), data);
  const read = (file: string) => readFileSync(join(cwd, file));
  const openssl = (...args: string[]) => execFileSync("openssl", args, { cwd, stdio: "pipe", timeout: 20000 });
  const script = resolve("scripts/investigation-timestamp.mjs");
  const run = (expected: number, ...args: string[]) => {
    const result = spawnSync(process.execPath, [script, ...args], { cwd, encoding: "utf8", timeout: 20000 });
    assert.equal(result.status, expected, args[0] + " " + result.stderr);
    assert.doesNotMatch(result.stdout + result.stderr, /private subject|private\.json|private-copy/);
    if (expected !== 0) assert.equal(result.stdout, "");
    return result.stdout;
  };
  const subject = "private subject\r\n";
  const digest = createHash("sha256").update(subject).digest("hex");
  write("private-copy", subject);
  write("different", subject.trim());
  for (const file of ["root", "other"]) {
    openssl("req", "-new", "-newkey", "rsa:2048", "-x509", "-nodes", "-sha256", "-days", "2",
      "-subj", "/CN=Control " + file, "-keyout", file + ".key", "-out", file + ".pem",
      "-addext", "keyUsage=critical,keyCertSign,cRLSign", "-addext", "basicConstraints=critical,CA:TRUE");
  }
  openssl("req", "-new", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=Fixture",
    "-keyout", "key.pem", "-out", "cert.csr");
  write("extensions", "basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=critical,timeStamping\n");
  openssl("x509", "-req", "-in", "cert.csr", "-out", "leaf.pem", "-extfile", "extensions", "-CA", "root.pem",
    "-CAkey", "root.key", "-set_serial", "72", "-days", "1", "-sha256");
  write("serial", "01\n");
  write("authority.cnf", `[tsa]
default_tsa=control
[control]
serial=serial
signer_cert=leaf.pem
signer_key=key.pem
certs=root.pem
signer_digest=sha256
default_policy=1.2.3.4
digests=sha256
accuracy=secs:1
ordering=no
tsa_name=yes
ess_cert_id_chain=no
ess_cert_id_alg=sha256
`);
  const first = JSON.parse(run(0, "request", "private-copy", "one"));
  assert.ok(!JSON.stringify(first).includes(digest));
  assert.equal(first.querySha256, createHash("sha256").update(read("one/request.tsq")).digest("hex"));
  assert.equal(read("one/request.tsq").includes(Buffer.from(digest, "hex")), false);
  assert.equal(read("one/request.tsq").includes("private subject"), false);
  assert.notEqual(first.querySha256, JSON.parse(run(0, "request", "private-copy", "two")).querySha256);
  run(1, "request", "private-copy", "one");
  const request = JSON.parse(read("one/private.json").toString());
  const committed = Buffer.from([request.schema, request.salt, digest, ""].join("\n"));
  write("committed", committed);
  openssl("ts", "-query", "-data", "committed", "-cert", "-sha256", "-out", "different-nonce.tsq");
  for (const [name, path] of [["first", "one/request.tsq"], ["other", "different-nonce.tsq"]]) {
    openssl("ts", "-reply", "-config", "authority.cnf", "-queryfile", path, "-out", name + ".tsr");
  }
  const seal = ["seal", "private-copy", "one/private.json", "first.tsr", "root.pem", "receipt.json"];
  const receipt = JSON.parse(run(0, ...seal));
  assert.equal(receipt.sourceSha256, digest);
  assert.equal(receipt.querySha256, first.querySha256);
  const token = openssl("ts", "-reply", "-in", "first.tsr", "-token_out");
  write("signed-token", token);
  const signedTime = openssl("ts", "-reply", "-token_in", "-in", "signed-token", "-text")
    .toString("utf8").match(/^Time stamp: (.+)$/m)?.[1];
  assert.ok(signedTime?.endsWith(" GMT"));
  assert.equal(receipt.issued, signedTime);
  run(1, ...seal);
  assert.deepEqual(JSON.parse(run(0, "verify", "private-copy", "receipt.json", "root.pem")), receipt);
  run(1, "verify", "different", "receipt.json", "root.pem");
  run(1, "verify", "private-copy", "receipt.json", "other.pem");
  run(1, "seal", "private-copy", "one/private.json", "other.tsr", "root.pem", "bad1");
  run(1, "seal", "private-copy", "two/private.json", "first.tsr", "root.pem", "bad2");
  const saved = JSON.parse(read("receipt.json").toString());
  for (const extra of [
    { salt: "f".repeat(64) }, { query: "AA==" }, { sourceSha256: "0".repeat(64) }, { extra: true },
    { response: Buffer.concat([read("first.tsr"), Buffer.from("trailing")]).toString("base64") }
  ]) {
    write("edited", JSON.stringify({ ...saved, ...extra }));
    run(1, "verify", "private-copy", "edited", "root.pem");
  }
  write("edited", JSON.stringify(saved).replace('{"schema":', '{"schema":"sbl-timestamp/1","schema":'));
  run(1, "verify", "private-copy", "edited", "root.pem");
});

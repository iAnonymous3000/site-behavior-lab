// Independent verification of a separately pinned case log and original
// bytes. Does not execute evidence, interpret website claims or make calls.
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { parseStrictJson } from "../lib/strict-json.ts";
import { verifyStudy } from "./verify-investigation-receipt.mjs";

const hash = x => createHash("sha256").update(x).digest("hex");
const digest = value => hash(JSON.stringify(value, (_, v) =>
  v && typeof v === "object" && !Array.isArray(v) ?
    Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v));
function read(path, max) {
  const s = statSync(path);
  assert.ok(s.isFile() && s.size <= max);
  return parseStrictJson(new TextDecoder("utf8", { fatal: true, ignoreBOM: true }).decode(readFileSync(path)), max);
}
function check(path, pin, keys) {
  assert.match(pin, /^[a-f0-9]{64}$/);
  const { schema, interpretation, log, originals, checkpoint, ...unknown } = read(path, 48 * 1024 * 1024 + 512 * 1024);
  assert.deepEqual(unknown, {});
  assert.equal(schema, "sbl-case/1");
  assert.equal(interpretation, "sbl-interpretation/1");
  assert.ok(Array.isArray(log) && log.length && log.length <= 100);
  assert.ok(Array.isArray(originals) && originals.length && originals.length <= 3);
  const studies = new Map();
  let previous = null;
  for (const [index, { sha256, ...record }] of log.entries()) {
    assert.equal(record.step, index + 1);
    assert.equal(record.previous, previous);
    assert.equal(digest(record), sha256);
    previous = sha256;
    if (record.action === "original") {
      const raw = originals[studies.size];
      assert.ok(typeof raw === "string" && Buffer.byteLength(raw) <= 8 * 1024 * 1024);
      assert.equal(hash(raw), record.study);
      assert.ok(!studies.has(record.study));
      const file = parseStrictJson(raw.replace(/^\ufeff/, ""));
      assert.equal(digest(file.evidence), file.sha256);
      assert.equal(file.sha256, record.reference);
      let signature = "unsigned";
      if (Object.hasOwn(file, "receipt")) {
        const trusted = keys.find(k => k.publicKey === file.receipt.proof.publicKey);
        assert.ok(trusted);
        signature = verifyStudy(file, trusted).signature;
      }
      studies.set(record.study, { bytesSha256: record.study, evidenceSha256: file.sha256, signature });
    }
    assert.ok(studies.has(record.study));
  }
  assert.equal(studies.size, originals.length);
  assert.equal(checkpoint, digest({ schema, interpretation, entries: log.length, latest: previous }));
  assert.equal(pin, checkpoint);
  return { checkpoint, entries: log.length, studies: [...studies.values()],
    scope: "Checkpoint and bytes checked. Notes, dates and roles are self-reported. Reopen the case for schema, observation and derivative checks." };
}
try {
  if (process.argv.length < 4) {
    console.error("Usage · node scripts/verify-investigation-case.mjs case.json independent-checkpoint [trusted-key.json ...]");
    process.exitCode = 2;
  } else {
    console.log(JSON.stringify(check(process.argv[2], process.argv[3], process.argv.slice(4).map(p => read(p, 2048))), null, 2));
  }
} catch {
  console.error("The case, independent checkpoint or signing keys could not be verified.");
  process.exitCode = 1;
}

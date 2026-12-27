// Independent verification of a separately pinned case log and original
// bytes. Does not execute evidence, interpret website claims or make calls.
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { parseStrictJson } from "../lib/strict-json.ts";
import { readDocument, trustedKey, verifyStudy } from "./verify-investigation-receipt.mjs";

const hash = x => createHash("sha256").update(x).digest("hex");
const digest = value => hash(JSON.stringify(value, (_, v) =>
  v && typeof v === "object" && !Array.isArray(v) ?
    Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v));
// Only messages constructed here may reach stderr. Parser and assertion
// failures can include private original bytes or case notes.
class TrustError extends Error {}

function check(path, pin, keys, mixed) {
  let signed = 0;
  assert.match(pin, /^[a-f0-9]{64}$/);
  keys.forEach(trustedKey);
  const { data, size } = readDocument(path, 51 * 1024 * 1024 + 512 * 1024);
  const { schema, interpretation, log, originals, checkpoint, ...unknown } = data;
  assert.deepEqual(unknown, {});
  assert.ok(["sbl-case/1", "sbl-case/2", "sbl-case/3"].includes(schema));
  if (schema === "sbl-case/1") assert.ok(size <= 48 * 1024 * 1024 + 512 * 1024);
  assert.equal(interpretation, "sbl-interpretation/1");
  assert.ok(Array.isArray(log) && log.length && log.length <= 100);
  assert.ok(Array.isArray(originals) && originals.length && originals.length <= 3);
  const studies = new Map();
  let previous = null, edition = "sbl-case/1", transfers = 0;
  const snapshots = [];
  const records = new Map();
  const roles = ["investigator", "reviewer", "custodian"];
  const fields = ["action", "actor", "at", "note", "previous", "reference", "step", "study"];
  for (const [index, { sha256, ...record }] of log.entries()) {
    assert.equal(record.step, index + 1);
    assert.equal(record.previous, previous);
    assert.equal(digest(record), sha256);
    const extra = record.action === "review" ? ["document", "passage", "decision", "snapshot"] :
      record.action === "selection" ? ["snapshot", "start", "end", "test", "days"] : record.action === "snapshot" ? ["document"] : record.action === "handover" ? ["from"] : [];
    assert.deepEqual(Object.keys(record).sort(), [...fields, ...extra].sort());
    assert.ok(roles.includes(record.actor) && new Date(record.at).toISOString() === record.at);
    assert.ok(typeof record.note === "string");
    if (record.action === "handover") {
      assert.ok(index && roles.includes(record.from) && record.from !== record.actor && record.note.trim());
      assert.equal(record.reference, digest({ schema: edition, interpretation, entries: index, latest: previous }));
      if (edition !== "sbl-case/3") edition = "sbl-case/2";
      transfers++;
    } else if (record.action === "snapshot") {
      assert.ok(Number.isInteger(record.document) && record.document > 0 && record.document <= 7 && snapshots.length < 8);
      const visit = records.get(record.study).discovery[record.document - 1].visit;
      assert.ok(visit.notice?.identified && record.note.trim() && record.note.length <= 120_000);
      assert.equal(record.reference, hash(record.note));
      const text = record.note.replace(/\r/g, "").split(/\n[ \t]*\n/)
        .map(s => s.replace(/\s+/g, " ").trim()).filter(Boolean).join("\n");
      const blocks = new Set([hash(text), ...text.split("\n").map(hash)]);
      snapshots.push({ step: record.step, normalizedMatch: !visit.notice.truncated && hash(text) === visit.notice.sha256,
        matchingPassages: visit.detail?.clauses.filter(c => blocks.has(c.sha256)).length ?? 0 });
      if (edition !== "sbl-case/3") edition = "sbl-case/2";
    } else if (record.action === "review" || record.action === "selection") {
      edition = "sbl-case/3";
      assert.ok(record.actor === "investigator" && record.note === "");
      const evidence = records.get(record.study);
      const step = record.snapshot;
      if (record.action === "review") {
        assert.ok(["applies","uncertain","scope","exception","attribution","timing"].includes(record.decision));
        const parts = /^(statement|scope)-D([1-7])\.([UW]?)([1-9]\d?)$/.exec(record.passage);
        assert.ok(parts && Number(parts[2]) === record.document);
        const notice = evidence.discovery[record.document - 1].visit.notice;
        assert.equal(record.reference, notice.sha256);
        assert.equal(record.decision === "applies", step !== null);
        if (parts[1] === "statement") assert.ok(!parts[3] && notice.statements[Number(parts[4]) - 1]);
        else {
          const source = parts[3] === "W" ? notice.withheld : notice.statements;
          assert.ok(parts[3] && step === null && source?.[Number(parts[4]) - 1]);
        }
      }
      if (step !== null) {
        assert.ok(Number.isInteger(step) && step >= 1 && step < record.step);
        const copy = log[step - 1];
        assert.ok(copy.action === "snapshot" && copy.study === record.study &&
          snapshots.some(s => s.step === step && s.normalizedMatch));
        if (record.action === "review") {
          assert.equal(copy.document, record.document);
          assert.ok(!log.slice(step,index).some(r => r.action === "snapshot" && r.study === copy.study && r.document === copy.document));
        } else {
          const body = copy.note.replace(/\r/g, "").split(/\n[ \t]*\n/)
            .map(s => s.replace(/\s+/g, " ").trim()).filter(Boolean).join("\n");
          const { start, end, test, days } = record;
          assert.ok(Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start < end && end <= body.length);
          const selected = body.slice(start, end);
          assert.ok(selected.trim() && !/[\ud800-\udfff]/u.test(selected) && hash(selected) === record.reference);
          assert.ok(["title","location","refusal","consent","lifetime","dnt","gpc","container","records"].includes(test));
          assert.ok(test === "lifetime" ? Number.isInteger(days) && days > 0 && days <= 999 : days === null);
        }
      } else assert.equal(record.action, "review");
    } else {
      assert.ok(["original","note","passage","reply","correction","transfer","timestamp","key","reminder","brief"].includes(record.action));
    }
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
        if (!trusted) throw new TrustError(`Study ${studies.size + 1} needs a matching trusted key.`);
        signature = verifyStudy(file, trusted).signature;
        signed++;
      } else {
        if (keys.length && !mixed) throw new TrustError(
          `Study ${studies.size + 1} is unsigned. Use --mixed only if you expect both signed and unsigned studies.`);
        assert.deepEqual(Object.keys(file).sort(), ["evidence", "sha256"]);
      }
      records.set(record.study, file.evidence);
      studies.set(record.study, { bytesSha256: record.study, evidenceSha256: file.sha256, signature });
    }
    assert.ok(studies.has(record.study));
  }
  assert.equal(studies.size, originals.length);
  assert.equal(schema, edition);
  assert.equal(checkpoint, digest({ schema, interpretation, entries: log.length, latest: previous }));
  assert.equal(pin, checkpoint);
  if (mixed && (!signed || signed === studies.size)) {
    throw new TrustError("--mixed requires both signed and unsigned studies and a trusted key for each signer.");
  }
  return { checkpoint, transfers, snapshots, entries: log.length, studies: [...studies.values()],
    scope: "Checkpoint and bytes checked. " + (signed < studies.size ? "Unsigned studies have no verified issuer. " : "") +
      "Notes, dates and roles are self-reported. Reopen the case for schema, observation and derivative checks." };
}
try {
  if (process.argv.length < 4) {
    console.error("Usage · node scripts/verify-investigation-case.mjs case.json independent-checkpoint [--mixed] [trusted-key.json ...]");
    process.exitCode = 2;
  } else {
    const mixed = process.argv[4] === "--mixed";
    const keys = process.argv.slice(mixed ? 5 : 4).map(p => readDocument(p, 2048).data);
    console.log(JSON.stringify(check(process.argv[2], process.argv[3], keys, mixed), null, 2));
  }
} catch (error) {
  console.error(error instanceof TrustError ? error.message : "The case, independent checkpoint or signing keys could not be verified.");
  process.exitCode = 1;
}

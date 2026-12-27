import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { addStudy, acceptTransfer, annotate, bytesHash, encodeCase, manualTests, openCase, pinnedEntries, preserveNotice,
  reviewPassage, selectPassage, selectionText, studyReviews, type Casebook } from "./v3/cases/casebook";
import { inspectSelection } from "./v3/cases/selected-passage";
import { portable, portableMarkdown } from "./v3/cases/portable";
import { normalizeNotice } from "./v3/online/notice";
import { analyze } from "./v3/online/analysis";
import { claimChecks, historicalChecks } from "./v3/online/claim-check";
import { markdown } from "./v3/online/markdown";
import { localProjection, studyResult } from "./v3/cli/study";
import { privateService, referenceService } from "./v3/cli/private-mcp";
import { digest } from "./v3/online/evidence";

const read = (id: string) => readFileSync("public/verification/policy-" + id + "-v10.json", "utf8");
const [direct, qualified] = JSON.parse(read("examples")).examples.map((ex: {notice: string}) => ex.notice);
function inspect(book: Casebook, kind = "ga-field") {
  const { bundle } = book.studies[0];
  return claimChecks(bundle, analyze(bundle), studyReviews(book, 0)).find(x => x.kind === kind)!;
}
function local(book: Casebook) {
  const raw = encodeCase(book);
  return { raw, input: JSON.parse(raw), size: Buffer.byteLength(raw), sourceSha256: bytesHash(raw) };
}

test("case-only confirmation needs the exact notice, a matching passage and an explicit decision", async t => {
  const file = read("direct");
  const first = await addStudy(null, file);
  const { bundle } = first.studies[0];
  const analysis = analyze(bundle);
  const initial = inspect(first);
  assert.equal(initial.status, "scope-unchecked");
  assert.equal(initial.scope.state, "unchecked");
  assert.equal(initial.schema, "sbl-claim/2");
  const legacy = historicalChecks(bundle, analysis).find(c => c.kind === initial.kind)!;
  assert.equal(legacy.status, "conditional-conflict");
  assert.equal(legacy.schema, "sbl-claim/1");
  assert.ok(!("scope" in legacy));
  assert.throws(() => reviewPassage(first, 0, initial, "applies"));
  const partial = preserveNotice(first, 0, "investigator", 2, initial.quote);
  assert.throws(() => reviewPassage(partial, 0, initial, "applies"));
  const matched = preserveNotice(partial, 0, "investigator", 2, direct);
  assert.equal(inspect(matched).status, "scope-unchecked");
  const applied = reviewPassage(matched, 0, initial, "applies");
  assert.equal(inspect(applied).status, "conditional-conflict");
  assert.equal(inspect(applied, "ga-expiry").status, "scope-unchecked");
  assert.equal(inspect(applied).scope.state, "confirmed");
  const rechecked = await openCase(encodeCase(applied));
  assert.equal(encodeCase(rechecked), encodeCase(applied));
  assert.equal(rechecked.studies[0].raw, file);
  assert.equal(pinnedEntries(rechecked, first.checkpoint), 1);
  assert.equal(pinnedEntries(rechecked, matched.checkpoint), 3);
  assert.equal(inspect(rechecked).scope.state, "confirmed");
  const stale = preserveNotice(applied, 0, "reviewer", 2, "This later copy conflicts.");
  assert.equal(inspect(stale).status, "scope-unchecked");
  assert.throws(() => reviewPassage(stale, 0, initial, "applies"));

  const challenged = reviewPassage(applied, 0, initial, "timing");
  const noted = annotate(challenged, 0, "investigator", "note", "private-identity-9988");
  const transferred = acceptTransfer(noted, 0, "investigator", "custodian", noted.checkpoint, "private-transfer-9999");
  const saved = await openCase(encodeCase(transferred));
  assert.equal(inspect(saved).status, "inconclusive");
  assert.equal(inspect(saved).scope.state, "disputed");
  const reviews = studyReviews(saved, 0);
  const paused = { ...reviews.at(-1)!, decision: "uncertain" as const, temporary: true };
  const check = (r: typeof reviews) => claimChecks(bundle, analysis, r).find(c => c.id === initial.id)!;
  assert.equal(check([...reviews, paused]).scope.explanation, inspect(saved).scope.explanation);
  assert.equal(check([{ ...paused, decision: "applies" }]).status, "scope-unchecked");
  assert.equal(check([...studyReviews(applied, 0), paused]).status, "inconclusive");
  const view = portable([{ bundle, reviews, sha256: bytesHash(file) }], "cited");
  const projected = await localProjection(local(saved), { disclosure: "cited" });
  assert.deepEqual(projected.view, view);
  assert.deepEqual(await studyResult(local(saved), { disclosure: "cited" }), view);
  const service = privateService(projected.view, projected.deck);
  const args = { study: 1, passage: initial.id, test: initial.test };
  assert.deepEqual((service.call("check_claim", args).data as {check: unknown}).check, inspect(saved));
  assert.ok(!service.call("check_claim", { ...args, decision: "applies" }).data);
  for (const derived of [markdown(bundle, analysis, reviews), JSON.stringify(view), portableMarkdown(view),
    JSON.stringify(projected.deck)]) {
    assert.match(derived, /Investigator objection/);
    assert.doesNotMatch(derived, /conditional-conflict|Possible conflict|private-identity|private-transfer|All requests stay in the local test/);
  }
  const refs = await localProjection(local(saved), { referencesOnly: true });
  for (const data of [refs, referenceService(refs.references!).call("overview", {}),
    await studyResult(local(saved), {})]) {
    assert.doesNotMatch(JSON.stringify(data), /objection|disputed|private-identity|example\.org|Google Analytics|private-transfer/);
  }
  const dir = mkdtempSync(join(tmpdir(), "sbl-case-reviews-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "case.json");
  writeFileSync(path, encodeCase(saved));
  const verify = spawnSync(process.execPath, ["scripts/verify-investigation-case.mjs", path, saved.checkpoint], { encoding: "utf8" });
  assert.equal(verify.status, 0, verify.stderr);
  assert.doesNotMatch(verify.stdout + verify.stderr, /private-identity|private-transfer|Google Analytics/);
});

test("a scope decision cannot bypass a withheld passage or borrow another study, document, or snapshot", async () => {
  const a = preserveNotice(await addStudy(null, read("qualified")), 0, "investigator", 2, qualified);
  const b = preserveNotice(await addStudy(null, read("direct")), 0, "investigator", 2, direct);
  assert.throws(() => reviewPassage(a, 0, inspect(a), "applies"));
  assert.throws(() => reviewPassage(a, 0, inspect(b), "applies"));
  const held = reviewPassage(a, 0, inspect(a), "scope");
  assert.equal(inspect(held).scope.state, "disputed");
  assert.throws(() => reviewPassage(b, 0, { ...inspect(b), id: "statement-D1.9" }, "applies"));
  const reviewed = reviewPassage(b, 0, inspect(b), "applies");
  const data = JSON.parse(encodeCase(reviewed));
  assert.equal(data.schema, "sbl-case/3");
  for (const patch of [{snapshot: 1}, {snapshot: 9}, {document: 1}, {reference: "0".repeat(64)}, {decision: "override"},
    { passage: "scope-D2.W1" }, { actor: "custodian" }, { note: "hidden" }]) {
    const {sha256, ...prior} = data.log.at(-1);
    const item = { ...prior, ...patch };
    const last = { ...item, sha256: digest(item) };
    const checkpoint = digest({ schema: data.schema, interpretation: data.interpretation, entries: last.step, latest: last.sha256 });
    await assert.rejects(openCase(JSON.stringify({ ...data, log: [...data.log.slice(0,-1),last], checkpoint })));
  }
});

test("the independent reader checks withheld row positions even in a newly pinned history", async t => {
  const book = await addStudy(null, read("qualified"));
  const challenged = reviewPassage(book, 0, inspect(book), "scope");
  const data = JSON.parse(encodeCase(challenged));
  const dir = mkdtempSync(join(tmpdir(), "sbl-withheld-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "case.json");
  const verify = () => {
    writeFileSync(path, JSON.stringify(data));
    return spawnSync(process.execPath, ["scripts/verify-investigation-case.mjs", path, data.checkpoint], { encoding: "utf8" });
  };
  assert.equal(verify().status, 0);
  const { sha256, ...entry } = data.log[1];
  for (const passage of ["scope-D2.W99", "scope-D2.U1"]) {
    const row = { ...entry, passage };
    const latest = digest(row);
    data.log[1] = { ...row, sha256: latest };
    data.checkpoint = digest({ schema: data.schema, interpretation: data.interpretation, entries: 2, latest });
    await assert.rejects(openCase(JSON.stringify(data)));
    const check = verify();
    assert.equal(check.status, 1);
    assert.doesNotMatch(check.stdout + check.stderr, /scope-D2|example.org|Google Analytics/);
  }
});

test("manual questions use selected text from a matched snapshot, stay private and never mint claims", async () => {
  const first = await addStudy(null, read("direct"));
  const file = preserveNotice(first, 0, "investigator", 2, direct);
  const text = normalizeNotice(direct);
  const start = text.indexOf("All requests stay");
  const input = {snapshot: 2, start, end: text.length, test: "title" as const, days: null};
  assert.throws(() => selectPassage(first, 0, input));
  assert.throws(() => selectPassage(preserveNotice(first, 0, "investigator", 2, text.slice(start)), 0, { ...input, start: 0, end: 3 }));
  assert.throws(() => selectPassage(file, 0, { ...input, start: input.end }));
  assert.throws(() => selectPassage(file, 0, { ...input, end: input.end + 1 }));
  assert.throws(() => selectPassage(file, 0, { ...input, test: "lifetime" }));
  assert.throws(() => selectPassage(file, 0, { ...input, days: 45 }));
  let book = file;
  const analysis = analyze(first.studies[0].bundle);
  for (const test of manualTests) {
    book = selectPassage(book, 0, { ...input, test, days: test === "lifetime" ? 12 : null });
    const entry = book.log.at(-1)!;
    assert.ok(entry.action === "selection");
    assert.equal(selectionText(book, 0, entry), text.slice(start));
    const result = inspectSelection(analysis, "example.org", entry);
    if (test === "title") {
      assert.match(result.observation!, /HTTP 204/);
      assert.match(result.pointers[0], /\/requests\//);
    }
    assert.doesNotMatch(JSON.stringify(result), /conditional-conflict|Possible conflict|All requests stay/);
  }
  assert.deepEqual(await openCase(encodeCase(book)), book);
  assert.deepEqual(await localProjection(local(first), {disclosure:"cited"}),
    await localProjection(local(book), {disclosure:"cited"}));
});

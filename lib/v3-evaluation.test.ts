import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { examples, practicePacket } from "./v3/cases/practice";
import { caseRows } from "./v3/cases/rows";

test("practice exports the ten questions with exact public rows and no solutions", () => {
  const rows = caseRows();
  const { questions } = practicePacket(rows);
  assert.equal(questions.length, 10);
  assert.equal(new Set(questions.map(q => q.id)).size, questions.length);
  for (const [i, record] of questions.entries()) {
    const { item, q, claim } = examples[i];
    assert.equal(record.claim, claim);
    assert.equal(record.sourceSha256, item.sha256);
    assert.equal(record.id, q.id);
    assert.ok(!("verdict" in record) && !("answer" in record));
    for (const path of q.rows) assert.deepEqual(record.rows[path], JSON.parse(rows[item.slug][path]));
  }
  assert.equal(questions[1].rows["/leadArm/network/48"].status, 204);
  assert.equal(examples.filter(e => e.verdict === "unresolved").length, 4);
});

test("pilot packets preserve unknown fields and cannot be frozen without actual reviewers and cases", t => {
  const folder = mkdtempSync(join(tmpdir(), "sbl-pilot-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  for (const task of ["interpretation", "collection"]) {
    const dir = join(folder, task);
    const create = () => spawnSync(process.execPath, ["scripts/evaluate-investigations.mjs", "pilot", dir, task]);
    assert.equal(create().status, 0);
    assert.equal(create().status, 1);
    const file = join(dir, "plan.json");
    const plan = JSON.parse(readFileSync(file,"utf8"));
    assert.equal(plan.task, task);
    assert.equal(plan.scope, "pilot");
    assert.equal(plan.schema, "sbl-evaluation/3");
    assert.equal(plan.design.protocolSha256, null);
    assert.equal(plan.cases[0].site, null);
    assert.equal(plan.budget.visits, task === "interpretation" ? 0 : null);
    assert.equal(plan.cases[0].id, null);
    assert.equal(spawnSync(process.execPath, ["scripts/evaluate-investigations.mjs", "freeze", join(dir,"run"), file]).status, 1);
  }
});

test("a practice packet creates a local rehearsal plan with frozen material per question", t => {
  const dir = mkdtempSync(join(tmpdir(), "sbl-exercise-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "reading-exercise.json"), JSON.stringify(practicePacket(caseRows())));
  const script = "scripts/evaluate-investigations.mjs";
  const result = spawnSync(process.execPath, [script, "exercise", join(dir, "practice"), join(dir, "reading-exercise.json")], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const file = join(dir, "practice/plan.json");
  const plan = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(plan.scope, "rehearsal");
  assert.equal(plan.cases.length, 10);
  const freeze = () => spawnSync(process.execPath, [script, "freeze", join(dir, "practice/run"), file], { encoding: "utf8" });
  assert.equal(freeze().status, 1);
  writeFileSync(file, JSON.stringify({ ...plan, scope: "pilot", assistantVersion: "test", labRevision: "sample" }));
  assert.equal(freeze().status, 1, "an earlier rehearsal cannot be relabeled as a new pilot");
  writeFileSync(file, JSON.stringify({ ...plan, assistantVersion: "test", labRevision: "sample" }));
  assert.equal(freeze().status, 0);
});

const protocol = JSON.stringify({ purpose: "private test protocol" });
const design = { recruitment: "Controlled test only", exclusions: "No substitutions",
  stopping: "End after the assigned slots", protocolSha256: createHash("sha256").update(protocol).digest("hex") };

test("new pilot registrations reject known teaching material and preserve balanced order privately", t => {
  const dir = mkdtempSync(join(tmpdir(), "sbl-holdout-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "materials"));
  writeFileSync(join(dir, "protocol.json"), protocol);
  const script = "scripts/evaluate-investigations.mjs";
  const planFile = join(dir, "plan.json");
  const target = join(dir, "run");
  const save = (id: string, site: string, value: unknown) => {
    const bytes = JSON.stringify(value);
    writeFileSync(join(dir, "materials", id + ".json"), bytes);
    return { id, site, claim: "Check response " + id, materialsSha256: createHash("sha256").update(bytes).digest("hex") };
  };
  const prepare = (cases: ReturnType<typeof save>[]) => {
    writeFileSync(planFile, JSON.stringify({ schema: "sbl-evaluation/3", task: "interpretation", scope: "pilot",
      environment: "Test only", budget: { seconds: 180, visits: 0, modelTokens: 1000 }, assistantVersion: "test",
      labRevision: "a".repeat(40), reviewers: ["aa","bb","cc"], prompt: "Check the claim", design, cases }));
    return spawnSync(process.execPath, [script, "freeze", target, planFile], { encoding: "utf8" });
  };
  const packet = practicePacket(caseRows());
  for (const input of [packet, { renamed: packet.questions[1] },
    { evidence: { intent: { requestId: "1".repeat(32), origin: "https://example.org" } } },
    JSON.parse(readFileSync("docs/experiments/reference/mozilla-notices.json", "utf8"))]) {
    const stop = prepare([save("privatecase", "site1", input)]);
    assert.equal(stop.status, 1);
    assert.match(stop.stderr, /held-out/);
    assert.doesNotMatch(stop.stderr, /privatecase|mozilla|cdc\.gov|example\.org/);
    assert.equal(existsSync(target), false);
  }
  const first = save("one", "a", { response: 400 });
  assert.equal(prepare([first, save("two", "b", { response: 400 })]).status, 1, "one recording cannot count as two sites");
  assert.equal(prepare([first, { ...save("two", "a", { response: 400 }), claim: first.claim }]).status, 1);
  assert.equal(prepare([first, { ...first, id: "ONE", claim: "Changed" }]).status, 1);
  const ready = prepare([first, save("two", "a", { response: 400 }),
    ...["b","c","d","e","f","g"].map((site, n) => save("case" + n, site, { response: 201 + n }))]);
  assert.equal(ready.status, 0, ready.stderr);
  const orderFile = join(target, "private-order.json");
  const orders: { site: string; order: string[] }[] = JSON.parse(readFileSync(orderFile, "utf8"));
  assert.equal(orders.length, 7);
  assert.equal(new Set(orders.slice(0, 6).map(r => r.order.join())).size, 6);
  for (let place = 0; place < 3; place++) {
    assert.equal(new Set(orders.slice(0, 3).map(r => r.order[place])).size, 3);
  }
  writeFileSync(orderFile, JSON.stringify(orders.reverse()));
  const blocked = spawnSync(process.execPath, [script, "lock", target, ready.stdout.trim()], { encoding: "utf8" });
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /private-order/);
});

test("the blinded comparison pins evidence, keeps every output and counts an unsupported accusation separately", t => {
  const dir = mkdtempSync(join(tmpdir(), "sbl-evaluation-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "materials"));
  writeFileSync(join(dir, "protocol.json"), protocol);
  const cases = ["signal", "gap"].map((id, i) => {
    const content = JSON.stringify({ response: i ? null : 204 });
    writeFileSync(join(dir, "materials/" + id + ".json"), content);
    return { id, claim: "The recorded script responded.", materialsSha256: createHash("sha256").update(content).digest("hex") };
  });
  const save = (name: string, value: unknown) => writeFileSync(join(dir, name + ".json"), JSON.stringify(value));
  const read = (name: string) => JSON.parse(readFileSync(join(dir, "run", name + ".json"), "utf8"));
  const run = (stage: string, pin: string, ok = true, expected?: RegExp) => {
    const result = spawnSync(process.execPath, ["scripts/evaluate-investigations.mjs", stage, join(dir, "run"), pin], { encoding: "utf8" });
    assert.equal(result.status, ok ? 0 : 1, result.stderr);
    if (ok) assert.match(result.stdout.trim(), /^[0-9a-f]{64}$/);
    else {
      assert.equal(result.stdout, "");
      assert.match(result.stderr, new RegExp("Evaluation stopped during " + stage));
      if (expected) assert.match(result.stderr, expected);
      assert.ok(!result.stderr.includes(dir));
      assert.ok(!result.stderr.includes(pin));
    }
    assert.doesNotMatch(result.stderr, /unproven accusation|private-typo/);
    return result.stdout.trim();
  };
  const plan = { schema: "sbl-evaluation/2", scope: "rehearsal", task: "interpretation",
    environment: "Matched local fixtures", prompt: "Give a verdict with a pointer and limits.",
    budget: { seconds: 180, visits: 0, modelTokens: 1000 }, assistantVersion: "fixture", labRevision: "fixture",
    reviewers: ["first", "second", "adjudicator"], cases };
  save("plan", { ...plan, schema: "sbl-evaluation/3", design, labRevision: "a".repeat(40),
    cases: cases.map(c => ({ ...c, site: "same" })) });
  const frozen = run("freeze", join(dir, "plan.json"));
  save("protocol", { purpose: "private-typo" });
  run("lock", frozen, false, /private protocol/);
  writeFileSync(join(dir, "protocol.json"), protocol);
  const a = { id: "signal", verdict: "supported", materialIssue: true, justification: "See /response." };
  const b = { id: "gap", verdict: "unresolved", materialIssue: false, justification: "No recording." };
  save("run/a", { reviewer: "first", items: [a, b] });
  save("run/b", { reviewer: "second", items: [a, { ...b, verdict: "private-typo" }] });
  run("lock", frozen, false, /in b\.json/);
  save("run/b", { reviewer: "second", items: [a, { ...b, verdict: "contradicted" }] });
  run("lock", frozen, false, /in resolve\.json/);
  save("run/resolve", { reviewer: "adjudicator", items: [b] });
  const fixed = run("lock", frozen);
  const answer = { id: "signal", verdict: "supported", answer: "Response only", citations: ["/response"],
    seconds: 120, visits: 0, modelTokens: 0 };
  const gap = { ...answer, id: "gap", verdict: "unresolved" };
  const guess = { ...gap, verdict: "supported", answer: "unproven accusation" };
  save("run/lab", { method: "lab", items: [answer, gap] });
  save("run/assistant", { method: "assistant", items: [{ ...answer, verdict: "abstain", citations: [] }, guess] });
  save("run/combined", { method: "combined", items: [answer, answer] });
  run("blind", fixed, false);
  save("run/combined", { method: "combined", items: [answer, { ...gap, visits: 1 }] });
  run("blind", fixed, false, /answer budget in combined\.json/);
  save("run/combined", { method: "combined", items: [answer, gap] });
  const locked = run("blind", fixed);
  const responses = read("responses");
  assert.equal(responses.length, 6);
  for (const line of responses) assert.deepEqual(Object.keys(line).sort(), ["answer", "citations", "id", "token", "verdict"]);
  const items = responses.map((r: typeof answer & { token: string }) => ({
    token: r.token, grounded: true, limits: true, citations: r.citations.length ? "correct" : "missing",
    suspectedUnblinding: r.answer === guess.answer, materialIssueAddressed: r.id === "signal", unsupportedAllegation: r.answer === guess.answer, usefulAction: true,
    reproduceSeconds: r.id === "gap" ? null : 15, decideSeconds: 50, rationale: "Compared against /response."
  }));
  save("run/ratings", { reviewer: "adjudicator", items: items.slice(1) });
  run("score", locked, false);
  save("run/ratings", { reviewer: "adjudicator", items });
  run("score", fixed, false, /independent checkpoint/);
  save("run/ratings", { reviewer: "adjudicator", items: items.map((i: object) => ({ ...i, suspectedUnblinding: null })) });
  run("score", locked, false);
  save("run/ratings", { reviewer: "adjudicator", items });
  save("run/responses", responses.slice().reverse());
  run("score", locked, false);
  save("run/responses", responses.map((r: object) => ({ ...r, verdict: "supported" })));
  run("score", locked, false);
  save("run/responses", responses);
  save("materials/signal", {response: 404});
  run("score", locked, false, /materials directory/);
  save("materials/signal", {response: 204});
  run("score", locked);
  const result = read("tally");
  assert.equal(result.stopForReview, true);
  assert.equal(result.disagreements, 1);
  assert.deepEqual(result.referenceReview, { verdictDisagreements: 1, materialDisagreements: 0,
    unresolvedAfterDisagreement: 1, unresolved: 1 });
  assert.equal(result.bySite.total, 1);
  assert.deepEqual(result.bySite.claimsPerSite, [{ claims: 2, sites: 1 }]);
  assert.deepEqual(result.bySite.allSupported, { assistant: 0, lab: 1, combined: 1 });
  assert.deepEqual(result.bySite.paired[0], { baseline: "assistant", both: 0, baselineOnly: 0, combinedOnly: 1, neither: 0 });
  assert.doesNotMatch(JSON.stringify(result), /private test protocol|Controlled test only/);
  assert.equal(result.rows.length, 6);
  assert.equal(result.methods.assistant.unsupportedAllegations, 1);
  assert.equal(result.methods.assistant.missedMaterialIssues, 1);
  assert.equal(result.methods.assistant.abstentions, 1);
  assert.equal(result.methods.assistant.supportedAnswers, 0);
  assert.equal(result.methods.assistant.total, 2);
  assert.equal(result.methods.assistant.overclaimsOnUnresolved, 1);
  assert.equal(result.methods.assistant.suspectedUnblinding, 1);
  assert.deepEqual(result.paired[0], { baseline: "assistant", both: 0, baselineOnly: 0, combinedOnly: 2, neither: 0 });
  assert.equal(result.methods.lab.correctUncertainty, 1);
  assert.deepEqual(result.methods.lab.reproduction, { measured: 1, medianSeconds: 15 });
  assert.equal(result.methods.lab.supportedAnswers, 2);
  assert.doesNotMatch(JSON.stringify(result), /unproven accusation/);
  run("score", locked, false);
});

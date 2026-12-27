import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { studyView } from "./v3/cases/portable";
import { openDownload } from "./v3/online/evidence";
import { inspectNotice } from "./v3/online/notice";
import { receiverPlan, type Receipt } from "../research/v3-fieldwork/receiver-plan";
import { scoreReceiver, totalsByQuestion, type ScoredVisit } from "../research/v3-fieldwork/receiver-score";

function control() {
  const plan = receiverPlan("development", 31415);
  // A public regression exercises the scorer without revealing any
  // reserved stimulus. Distinct server tickets are deliberately reordered.
  plan.slots[0].worker = true;
  let id = 0;
  const links = plan.slots.map((s, i) => ({ key: s.key, ticket: "server-" + (14 - i) }));
  const server: Receipt[] = [], browser: ScoredVisit[] = [];
  for (const [i, s] of plan.slots.entries()) {
    const events: Receipt["events"] = [];
    for (let i = 0; i < s.views; i++) events.push({ id: ++id, kind: "view", status: 204 });
    events.push({ id: ++id, kind: "scroll", status: 204 }, { id: ++id, kind: "cache", status: 200 });
    if (s.outside) events.push({ id: ++id, kind: "outside", status: 204 });
    if (s.worker) events.push({ id: ++id, kind: "worker", status: 204 });
    if (s.failure) events.push({ id: ++id, kind: "failed", status: 503 });
    server.unshift({ ticket: links[i].ticket, gpc: s.gpc, dnt: s.dnt, events });
    browser.push({ key: s.key, gpc: s.gpc, dnt: s.dnt, usable: true, recognized: true,
      pointers: Array.from({ length: s.views }, (_, j) => "/visits/" + i + "/rows/" + j), blockedAttempts: 1, failures: +s.failure,
      replies: { view: s.views, scroll: 1, outside: +s.outside, worker: +s.worker, frame: 0, blocked: 0, failed: 0, cache: 0 } });
  }
  return { plan, server, browser, links, score: () => scoreReceiver(plan, server, links, browser) };
}

test("a generated plan is reproducible and server tickets join independently of receipt order", () => {
  const plan = receiverPlan("development");
  assert.deepEqual(receiverPlan("development"), plan);
  assert.notDeepEqual(receiverPlan("development", 123), plan);
  assert.equal(plan.visits, 9);
  const results = control().score();
  assert.ok(results.every(r => r.result === "correct"));
  assert.equal(results.length, 9 * 13);
  assert.ok(totalsByQuestion(results).every(q => q.total === 9 && q.correct === q.total));
});

test("the scorer distinguishes dropped, duplicated, failed, mislabelled and unsupported events", () => {
  const faults: [string, (c: ReturnType<typeof control>) => void][] = [
    ["missing event", c => c.browser[0].replies.view--],
    ["wrong multiplicity", c => c.browser[0].replies.view++],
    ["signal mismatch", c => { c.browser[0].gpc = true; }],
    ["unsupported delivery", c => c.browser[0].replies.blocked++],
    ["missing worker route", c => c.browser[0].replies.worker--],
    ["missing planned slot", c => { c.browser[0].usable = false; c.browser.shift(); }],
    ["missing or uncited answer", c => { c.browser[0].pointers = []; }],
    ["missing or uncited answer", c => { c.browser[0].pointers[0] = "/visits/1/rows/0"; }],
    ["unbound visit", c => { c.links[0].ticket = "never-issued"; }],
    ["invalid receiver identity or limit", c => { c.server.at(-1)!.events[1].id = c.server.at(-1)!.events[0].id; }]
  ];
  for (const [reason, fault] of faults) {
    const c = control();
    fault(c);
    assert.ok(c.score().some(r => r.key === "discovery" && r.reason === reason), reason);
  }
  const c = control();
  for (const row of c.browser) row.recognized = null;
  assert.equal(c.score().filter(r => r.question === "reader" && r.result === "inconclusive").length, 9);
});

async function fixture(name: string, extension = false) {
  const suffix = extension ? "-extensions" : "";
  const bytes = readFileSync("public/verification/receiver-2026-12-26-v9" + suffix + ".json.gz");
  const item = JSON.parse(gunzipSync(bytes, { maxOutputLength: 1_048_576 }).toString())
    .scenarios.find((s: { id: string }) => s.id === name);
  return openDownload(JSON.stringify(item.study));
}

test("reader faults are detected against frozen positive and uncertainty controls", async () => {
  const standard = await fixture("standard");
  const partial = await fixture("partial-fields", true);
  const cited = studyView(standard, "cited");
  const reduced = studyView(standard, "reduced");
  const fields = studyView(partial, "cited");
  const quiet = studyView(await fixture("quiet"), "cited");
  const check = () => {
    const decision = cited.questions.find(q => q.question === "Analytics off · /legal/cookie-settings · choice");
    assert.ok(decision);
    for (const index of [4, 5]) {
      const [choice, reopened] = standard.evidence.profiles[index].visits;
      const event = choice.observed.requests[3];
      assert.ok(event.started > choice.observed.confirmed! && event.status === 204 && event.events.includes("scroll"));
      assert.ok(!reopened.observed.requests.some(r => r.events.includes("scroll")));
      assert.ok(decision.pointers.includes("/evidence/profiles/" + index + "/visits/0/observed/requests/3"),
        "lost post-choice citation");
    }
    assert.match(decision.answer, /after confirmation on the open page 2\/2/, "lost post-choice response");
    assert.ok(cited.questions.some(q => /on reopening 0\/2/.test(q.answer)));
    assert.ok(partial.evidence.discovery[0].visit.beacons.some(b => !b.complete));
    assert.ok(fields.checks.some(c => c.check === "Beacon fields" && c.status === "incomplete"), "unknown fields");
    assert.ok(!quiet.statements.length && quiet.questions.some(q => q.id.startsWith("scope-")), "scope exception");
    assert.doesNotMatch(JSON.stringify(reduced), /example\.(org|net)|fixture-private|We honor Global Privacy Control/,
      "disclosure");
    return decision;
  };
  const row = check();
  function plant<T, K extends keyof T>(obj: T, key: K, wrong: T[K], issue: RegExp) {
    const saved = obj[key];
    obj[key] = wrong;
    assert.throws(check, issue);
    obj[key] = saved;
  }
  plant(row, "answer", "No matching responses.", /lost post-choice response/);
  plant(row, "pointers", [], /lost post-choice citation/);
  plant(fields, "checks", fields.checks.filter(c => c.check !== "Beacon fields"), /unknown fields/);
  plant(quiet, "statements", cited.statements, /scope exception/);
  plant(reduced, "next", ["fixture-private"], /disclosure/);
  check();
  for (const context of ["Fictional privacy notice", "Retired policy", "Privacy notice"]) {
    const notice = inspectNotice(context + "\n\nWe honor Global Privacy Control.", false, true, {
      scope: true, domain: "example.org", blocks: [], detail: structuredClone(standard.evidence.discovery[0].visit.detail!)
    });
    assert.equal(notice.statements.length, context === "Privacy notice" ? 1 : 0);
    if (context !== "Privacy notice") assert.equal(notice.scope?.reason, "example");
  }
});

test("published browser and Lab control rows replay with both signs and the reserved family intact", () => {
  const text = readFileSync("research/v3-fieldwork/browser-comparison-2026-12-27.json", "utf8");
  assert.doesNotMatch(text, /fixture-|https?:|@|\/Users\/|\/private\/|example\.|localhost|[?=]/i);
  const comparison = JSON.parse(text);
  assert.equal(comparison.fieldAccuracy, null);
  assert.equal(comparison.revision, "cdaca8b12aba0f574cbb2e0cab576a3e9b14f36d");
  assert.equal(comparison.runs.length, 4);
  for (const [i, run] of comparison.runs.entries()) {
    assert.equal(run.method, i === 0 || i === 3 ? "lab" : "playwright");
    const series = i < 2 ? "development" : "reserved";
    const plan = receiverPlan(series);
    assert.equal(run.series, series);
    assert.equal(run.seed, plan.seed);
    assert.ok(run.elapsedMs > 0 && run.elapsedMs <= plan.deadlineMs);
    const scores = scoreReceiver(plan, run.receipts, run.links, run.data);
    assert.equal(run.checks, scores.length);
    assert.equal(run.checks, 117);
    assert.equal(run.positive, scores.filter(r => r.expected !== null && r.expected > 0).length);
    assert.equal(run.zero, scores.filter(r => r.expected === 0).length);
    assert.deepEqual(run.exceptions, scores.filter(r => r.result !== "correct"));
    assert.deepEqual(run.exceptions, []);
    assert.deepEqual([run.positive, run.zero], series === "development" ? [53, 55] : [70, 38]);
  }
});

test("a correctly shaped reference to a different event or response fails with the full record", () => {
  const { plan, browser, server, links } = control();
  const visits = plan.slots.map(s => ({ key: s.key, rows: [
    ...Array.from({ length: s.views }, () => ({ kind: "view", status: 204 })),
    { kind: "scroll", status: 204 }
  ] }));
  const grade = () => scoreReceiver(plan, server, links, browser, { visits })
    .find(r => r.key === "discovery" && r.question === "reader")!.result;
  assert.equal(grade(), "correct");
  visits[0].rows[0].status = 503;
  assert.equal(grade(), "unsupported");
  visits[0].rows[0].status = 204;
  browser[0].pointers[0] = "/visits/0/rows/" + plan.slots[0].views;
  assert.equal(grade(), "unsupported");
  browser[0].pointers[0] = "/visits/0/rows/0";
  const record = (n: number) => ({ observed: { requests: Array.from({ length: n },
    () => ({ kind: "ga4", events: ["page_view"], status: 204, delivery: "response" })) } });
  const page = record(plan.slots[0].views);
  const evidence = { discovery: [{ visit: page }], profiles: [] };
  browser[0].pointers = page.observed.requests.map((_, i) => "/evidence/discovery/0/visit/observed/requests/" + i);
  const lab = () => scoreReceiver(plan, server, links, browser, { evidence })
    .find(r => r.key === "discovery" && r.question === "reader")!.result;
  assert.equal(lab(), "correct");
  page.observed.requests[0].events = ["scroll"];
  assert.equal(lab(), "unsupported");
});

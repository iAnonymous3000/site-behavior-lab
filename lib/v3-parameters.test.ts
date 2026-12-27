import { strict as assert } from "node:assert";
import { test } from "node:test";
import { policyFile } from "./v3-online-fixtures";
import { captureFlows } from "./v3/online/flows";
import { newReview, reviewShape } from "./v3/online/review";
import { PARAMETER_LIMIT, type Parameter } from "./v3/online/parameters";
import { ELEVENTH_VERSION, TENTH_VERSION } from "./v3/online/protocol";
import { openBundle, seal } from "./v3/online/evidence";
import { analyze } from "./v3/online/analysis";
import { markdown } from "./v3/online/markdown";
import { studyView } from "./v3/cases/portable";

const page = "https://example.org/";
const origin = "https://metrics.example.net";
const secret = "never-save-this";
function start(active = true) {
  const review = Object.assign(newReview(), { additionalLinks: [], emptyPosts: [] as number[], contextExcess: 0 });
  const client = captureFlows(review, page, true, active);
  return { review, client };
}

test("non-catalogued query, path and nested body hints keep values, names and paths private", () => {
  for (const active of [false, true]) {
    const { review, client } = start(active);
    client.request(1, "one", origin + "/" + secret + "?" + secret + "=https%3A%2F%2Fexample.org", "GET", false, 1);
    client.request(2, "two", page + "collect;ref=" + secret + ";title=" + secret, "GET", false, 2);
    client.request(3, "three", page + "?q=" + secret, "POST", false, 3,
      JSON.stringify({ properties: [{ userId: secret, event_name: "PAGE_VIEW" }] }), true);
    client.request(4, "four", page + "?id=x&u=x&title=&type=pageview", "GET", false, 4);
    client.request(5, "five", origin + "/blocked?en=page_view", "GET", false, 5);
    client.finish(id => id === "three" ? null : 204, id => id === "five");
    assert.deepEqual(review.flows, []);
    assert.equal(review.limited, false);
    assert.deepEqual(reviewShape(review), review);
    assert.doesNotMatch(JSON.stringify(review), /never-save-this|properties|event_name|userId|metrics\.|https:/);
    if (!active) { assert.equal(review.parameters, undefined); continue; }
    const rows = review.parameters!.rows;
    assert.deepEqual(rows.map(r => [r.status, r.site, r.sources, r.hints]), [
      [204, "example.net", ["query"], ["page-match", "web-address"]],
      [204, "example.org", ["path"], ["title-key", "referrer-key"]],
      [null, "example.org", ["query", "body"], ["page-view", "event-key", "identifier-key"]],
      [204, "example.org", ["query"], []]
    ]);
  }
});

test("omissions, empty bodies, unreadable inputs and partial shapes cannot suppress stronger flows", () => {
  const { client, review } = start();
  for (const [i, text] of ["binary", "{bad", '{"uid":"one","uid":"two"}', "x".repeat(64001)].entries()) {
    client.request(i + 1, String(i), origin + "?userId=" + secret, "POST", false, 1, text, true);
  }
  client.request(5, "empty", page, "POST", false, 1, undefined, true);
  client.request(6, "absent", origin, "POST", false, 1, undefined, true);
  client.request(7, "empty-query", page + "?en=page_view", "POST", false, 1, undefined, true);
  client.finish(() => 200, undefined, id => id.startsWith("empty"));
  assert.equal(review.incompleteFields, true);
  const data = review.parameters!;
  assert.deepEqual(data.rows.map(r => r.position), [1,2,3,4,6,7]);
  assert.deepEqual(data.rows.map(r => r.partial), [true,true,true,true,true,false]);
  assert.deepEqual(data.rows.at(-1)!.sources, ["query"]);
  assert.doesNotMatch(JSON.stringify(data), /never-save|binary|uid|bad/);

  const capped = start();
  for (let i = 1; i <= PARAMETER_LIMIT + 2; i++) capped.client.request(i, "id-" + i,
    origin + "?k=1", "GET", false, 1);
  capped.client.request(55, "last", origin + "?user_id=0&email=" + secret, "GET", false, 1);
  capped.client.finish(() => 204);
  assert.deepEqual(capped.review.flows.map(r => r.fields), [["contact"]]);
  assert.equal(capped.review.limited, false);
  assert.equal(capped.review.parameters!.rows.length, PARAMETER_LIMIT);
  assert.equal(capped.review.parameters!.rows.at(-1)?.position, 55);
  assert.equal(capped.review.parameters!.omitted, 3);
});

function example() {
  const file = policyFile("Privacy notice", null, ELEVENTH_VERSION);
  const visit = file.profiles[0].visits[0];
  const { review, client } = start();
  client.request(2, "id", origin + "?n=pageview&" + secret + "=0", "GET", false, 5);
  client.finish(() => 204);
  visit.detail!.review = review;
  visit.observed.requestsSeen = 2;
  visit.recipients.push({ site: "example.net", attempts: 1, responses: 1, posts: 0, scripts: 0,
    firstResponse: 100, afterDecision: 0, queryEchoes: 0, fragmentEchoes: 0 });
  return file;
}

test("unavailable request bodies stay partial even when the method has no empty-POST check", () => {
  const { client, review } = start();
  for (const [i, method] of ["POST", "PUT", "PATCH", "DELETE"].entries()) {
    client.request(i + 1, method, origin + "?event=page_view", method, false, 1, undefined, true);
  }
  client.request(5, "plain", origin + "?event=page_view", "PUT", false, 1, undefined, false);
  client.finish(() => 204, undefined, () => false);
  assert.equal(review.incompleteFields, true);
  const rows = review.parameters!.rows;
  assert.deepEqual(rows.map(r => r.partial), [true, true, true, true, false]);
  assert.deepEqual(rows.map(r => r.sources.includes("body")), [true, true, true, true, false]);
  assert.ok(rows.every(r => r.status === 204 && r.hints.includes("page-view")));
});

test("the new observation has a versioned closed shape, cited rows and no effect on prior comparisons", () => {
  const f = example();
  const open = () => openBundle(JSON.stringify(seal(f)));
  const bundle = open();
  const analysis = analyze(bundle);
  const cited = studyView(bundle, "cited");
  const question = cited.questions.find(q => q.id === "parameters")!;
  assert.match(question.answer, /page-view token/);
  assert.match(question.answer, /1 of those with a 2xx/);
  assert.ok(question.pointers[0].endsWith("/detail/review/parameters/rows/0"));
  assert.match(markdown(bundle, analysis), /page-view token/);
  assert.doesNotMatch(JSON.stringify(studyView(bundle, "reduced")), /page-view token|example\.net|parameters\/rows/);
  assert.doesNotMatch(JSON.stringify(bundle), /never-save/);
  const review = f.profiles[0].visits[0].detail!.review!;
  const original = review.parameters!;
  for (const patch of [{ site: secret }, { raw: secret }, { position: 3 }, { position: 1 },
    { status: 503 }, { hints: ["page-match"] }, { hints: ["page-view"] }, { hints: [secret] },
    { method: "PUT" }, { owner: "unknown" }, { sources: [] }, { sources: ["query","query"] }]) {
    review.parameters = { rows: [{ ...original.rows[0], ...patch } as Parameter], omitted: 0 };
    assert.throws(open, JSON.stringify(patch));
  }
  review.parameters = { ...original, omitted: 1 };
  assert.throws(open);
  delete review.parameters;
  assert.throws(open);
  review.parameters = original;
  f.intent.version = TENTH_VERSION;
  assert.throws(open);
  delete review.parameters;
  const old = open();
  assert.deepEqual(studyView(old, "cited").counts, cited.counts);
  assert.ok(!studyView(old, "cited").questions.some(q => q.id === "parameters"));
});

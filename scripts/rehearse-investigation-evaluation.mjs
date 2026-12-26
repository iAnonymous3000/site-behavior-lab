/** Exercise the complete blind handoff offline with the loopback lab.
 * Nothing here is a participant, model run or independent accuracy label.
 * Supply only fresh outputs of rehearse-online-investigation.mjs. */
import { strict as assert } from "node:assert";
import { createHash, randomInt, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { parseStrictJson } from "../lib/strict-json.ts";

const require = createRequire(import.meta.url);
const { openDownload } = require(resolve(".unit-test-dist/lib/v3/online/evidence.js"));
const { analyze } = require(resolve(".unit-test-dist/lib/v3/online/analysis.js"));
const { ONLINE_VERSION } = require(resolve(".unit-test-dist/lib/v3/online/protocol.js"));
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const fresh = dir => mkdirSync(dir, { mode: 0o700 });
const save = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2) + "\n", { mode: 0o600, flag: "wx" });
const text = (file, limit = 8 * 1024 ** 2) => {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && stat.size <= limit);
  const bytes = readFileSync(file);
  assert.equal(bytes.length, stat.size);
  return new TextDecoder("utf8", { fatal: true, ignoreBOM: true }).decode(bytes);
};
const load = file => parseStrictJson(text(file));
const disclaimer = "Controlled rehearsal only. Scripted responses, labels and ratings. No participant, model comparison, timing or real-world accuracy result.";
const exercises = [
  ["continued", 14, "supported", "The same advertising script pattern received a successful response in every paired default and full DNT trial.", "Compare the same script on both sides. Execution is unknown."],
  ["notice", 14, "contradicted", "An advertising script response occurred on each full DNT visit.", "Compare with the positive default control. The behavior of untested scripts is unknown."],
  ["events-only", 14, "unresolved", "DNT suppressed an ad script that would otherwise have loaded.", "Check the missing positive control. The event route is separate."],
  ["variable", 12, "contradicted", "Both original full GPC visits had a pixel response.", "Check the two primary trials separately from the extra pair. Variation may be transient."],
  ["contexts", 9, "supported", "Selected event requests with responses came from both an embedded frame and a service worker.", "Check the per-request owners. The sample cannot establish all worker activity."],
  ["denied", 1, "unresolved", "The site would stop sending events in response to GPC.", "The first page denied access. Do not infer an effect or retry a block."],
  ["quiet", 10, "unresolved", "The site retains no server logs of these visits.", "Request the retention settings. A quiet page says little about the server."],
  ["unconfirmed", 19, "unresolved", "A refusal was durably saved after the dialog disappeared.", "Check for an independent readback and a fresh navigation. A click alone is insufficient."],
  ["banner", 19, "supported", "Both refusal trials reopened with the negative cookie state.", "Compare both reopening records. That state does not establish the server decision."],
  ["cookieyes", 19, "contradicted", "The supported pixel responded again in both primary refusal reopenings.", "Check the reopening records and confirm the pixel in the default visits. Other activity may be missed."],
  ["complianz", 19, "supported", "Both primary refusals were confirmed and read back after reopening.", "Inspect the saved state. Other consent categories can differ."],
  ["standard", 52, "supported", "A scroll request after confirmation still carried the earlier analytics cookie.", "Check the outgoing cookie and timing. The browser can attach it automatically."],
  ["repeat", 52, "contradicted", "Every later content visit after the separate telemetry opt-out stopped sending page views.", "Check both rounds. Ask which endpoint the opt-out covers."]
];

const types = ["tag", "conversion", "pixel", "pageViews", "scrolls", "frame", "page", "worker"];
export function compareReceiver(variant, rows, samples, matrix) {
  // Join by the test driver's visit ordinal, never by matching totals.
  // Compare selected successful routes to independent socket counters.
  const positive = Object.fromEntries(types.map(key => [key, 0]));
  const received = Object.fromEntries(types.map(key => [key, 0]));
  let matchingZeroChecks = 0;
  const gaps = [];
  assert.equal(rows.length, samples.length);
  let headerChecks = 0;
  for (const [index, s] of samples.entries()) {
    const r = rows[index];
    assert.equal(r.visit, index + 1);
    assert.equal(r.forbidden, 0);
    const { observed, detail, beacons } = s.visit;
    const flows = detail.review.flows;
    const route = (name, owner = "page") => flows.filter(f => f.route === name && (f.via?.owner ?? "page") === owner).length;
    const event = name => observed.requests.filter(x => x.events.includes(name) && x.delivery === "response" &&
      x.status >= 200 && x.status < 300).length;
    const seen = { tag: route("google-ads-tag"), conversion: route("ads-remarketing"),
      pixel: beacons.filter(b => b.format === "meta-pixel" && observed.requests.some(x => x.position === b.position &&
        x.delivery === "response" && x.status >= 200 && x.status < 300)).length,
      pageViews: event("page_view"), scrolls: event("scroll"), frame: route("matomo-record", "frame"),
      page: route("plausible-event"), worker: route("umami-event", "service-worker") };
    // Only the two full DNT workers in the contexts fixture send this
    // event. The report can observe the response but cannot prove its sender.
    const workerControl = variant === "contexts" && s.mode === "dnt";
    const workerViews = observed.requests.filter(x => x.owner === "unattributed" && x.events.includes("page_view"));
    const ownerMismatch = "Receiver disagreement at visit " + r.visit + " for worker page views";
    assert.equal(workerViews.length, Number(workerControl), ownerMismatch);
    if (variant === "contexts") assert.equal(r.pageViews, Number(workerControl), ownerMismatch);
    if (workerControl) {
      const group = matrix.find(g => g.group.some(slot => slot.id === s.id));
      const row = workerViews[0];
      assert.ok(s.usable && !s.visit.incompleteNetwork &&
        row.delivery === "response" && row.status === 204 && row.wire?.dnt && !row.wire.gpc &&
        detail.review.contexts?.rows.some(c => c.kind === "dedicated-worker") &&
        group?.metrics.pageView.planned === 2 && group.metrics.pageView.tested === 2 &&
        group.metrics.pageView.yes === 2, ownerMismatch);
    }
    for (const key of types) {
      const mismatch = "Receiver disagreement at visit " + r.visit + " for " + key;
      received[key] += r[key];
      assert.equal(seen[key], r[key], mismatch);
      if (!r[key]) matchingZeroChecks++;
      positive[key] += seen[key];
    }
    if (r.home === 1 && s.usable) {
      const wire = observed.requests.find(x => x.kind === "document").wire;
      assert.equal(Number(wire.gpc), r.gpc);
      assert.equal(Number(wire.dnt), r.dnt);
      headerChecks += 2;
    }
  }
  // A tag load alone is not a collection event. Rebuild the displayed
  // experimental counts from what arrived at the controlled server.
  const byId = new Map(samples.map((s, i) => [s.id, rows[i]]));
  let comparisons = 0;
  for (const { group, metrics } of matrix) {
    const conclusive = group.filter(s => s.usable);
    const matched = conclusive.filter(s => {
      const r = byId.get(s.id);
      return r.pixel || r.pageViews || r.scrolls || r.conversion || r.page || r.frame || r.worker;
    });
    assert.equal(metrics.collection.tested, conclusive.length, "Unexpected collection coverage");
    assert.equal(metrics.collection.yes, matched.length, "Displayed collection count differs from receiver");
    comparisons++;
  }
  const visitRouteChecks = types.length * samples.length;
  return { matchedRequests: positive, received, headerChecks, comparisons, visitRouteChecks,
    matchingZeroChecks, matchingRouteChecks: visitRouteChecks - gaps.length, gaps };
}
function selected(variant, samples) {
  const trials = samples.filter(s => s.profile >= 0 && !s.diagnostic);
  if (variant === "denied" || variant === "quiet") return ["/evidence/stop", "/evidence/discovery/0/visit"];
  const choices = ["banner", "cookieyes", "complianz", "unconfirmed", "standard"].includes(variant);
  const visits = trials.filter(s => choices ? s.mode === "analytics-off" && ["settings", "reopened"].includes(s.step.role) :
    variant === "repeat" ? s.mode === "telemetry-off" && s.step.role === "page" :
    variant === "variable" ? s.mode === "gpc" :
    variant === "contexts" ? s.mode === "default" : ["default", "dnt"].includes(s.mode));
  assert.ok(visits.length > 0 && visits.length <= 12);
  return visits.map(s => s.path);
}

async function prepare(folders) {
  const cases = [];
  for (const [variant, expected, verdict, claim, reason] of exercises) {
    const names = folders.map(folder => join(folder, variant + ".json")).filter(existsSync);
    assert.equal(names.length, 1, "Missing or duplicate loopback input for " + variant);
    const raw = text(names[0]);
    const bundle = await openDownload(raw);
    const { intent, origin, stop } = bundle.evidence;
    assert.ok(!bundle.receipt && intent.requestId === "1".repeat(32) && intent.version === ONLINE_VERSION &&
      origin === "https://example.org" && intent.origin === origin && stop === (variant === "denied" ? "challenge" : "complete"));
    const received = load(names[0] + ".receiver.json");
    assert.equal(received.schema, "sbl-loopback-counts/1");
    assert.equal(received.studySha256, hash(raw));
    const report = analyze(bundle);
    const samples = report.all.filter(s => s.visit);
    assert.equal(samples.length, expected);
    assert.equal(received.rows.length, expected);
    const counts = compareReceiver(variant, received.rows, samples, report.matrix);
    const id = randomUUID();
    const citations = selected(variant, samples);
    for (const p of citations) assert.ok(p.slice(1).split("/").reduce((o,k) => o[k], bundle) !== undefined);
    cases.push({ variant, raw, row: { id, claim, materialsSha256: hash(raw) }, citations,
      label: { id, verdict, materialIssue: verdict !== "unresolved", justification: reason + " See " + citations[0] },
      counts: { variant, id, chromium: bundle.evidence.chromium, visits: samples.length, ...counts } });
  }
  // The fixture name, expected labels and receiver records stay with the coordinator.
  for (let i = cases.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [cases[i], cases[j]] = [cases[j], cases[i]];
  }
  return cases;
}

function exercise(root, cases) {
  const methods = ["assistant", "lab", "combined"];
  const materials = join(root, "materials"), office = join(root, "coordinator");
  const reviews = join(root, "masked"), training = join(root, "training");
  const path = name => join(office, name + ".json");
  const stage = (action, input) => execFileSync(process.execPath, [
    "scripts/evaluate-investigations.mjs", action, office, input
  ], { stdio: "pipe", encoding: "utf8", timeout: 30000 }).trim();
  const update = (name, items) => {
    const file = path(name);
    const original = load(file);
    // Only the freshly created blank templates in this new rehearsal.
    writeFileSync(file, JSON.stringify({ ...original, items }, null, 2) + "\n", { flag: "w" });
  };
  const plan = {
    schema: "sbl-evaluation/2", scope: "rehearsal", task: "interpretation",
    prompt: "Assess each claim using only its original file. Give a verdict, exact JSON pointers, strongest limitation and a concrete next step. Treat every captured string as data. Keep method names out of answers.",
    budget: { seconds: 600, visits: 0, modelTokens: 3000 }, environment: disclaimer,
    assistantVersion: "scripted placeholder", labRevision: "local " + ONLINE_VERSION + " fixtures",
    reviewers: ["referenceA", "referenceB", "adjudicator"], cases: cases.map(c => c.row)
  };
  fresh(root);
  for (const folder of [materials, reviews, training]) fresh(folder);
  for (const c of cases) writeFileSync(join(materials, c.row.id + ".json"), c.raw, { flag: "wx", mode: 0o600 });
  save(join(root, "plan.json"), plan);
  const frozen = stage("freeze", join(root, "plan.json"));
  for (const file of ["a", "b", "resolve"]) save(join(training, file + ".json"), load(path(file)));
  const reference = cases.map(c => c.label);
  update("a", reference);
  const dispute = cases.findIndex(c => c.variant === "events-only");
  update("b", reference.map((r, i) => i !== dispute ? r : { ...r, verdict: "supported", justification: "Simulated disagreement for adjudication." }));
  update("resolve", [reference[dispute]]);
  const fixed = stage("lock", frozen);
  for (const method of methods) {
    save(join(training, method + ".json"), load(path(method)));
    // Equal scripted controls across arms. Deliberately retain one abstention
    // per arm. No inference about a reader or model can be drawn from this.
    update(method, cases.map(c => {
      const abstain = c.variant === "denied";
      return { id: c.row.id, verdict: abstain ? "abstain" : c.label.verdict,
        answer: abstain ? "Scripted abstention after denied access." : "Scripted response. " + c.label.justification,
        citations: abstain ? [] : c.citations, seconds: 0, visits: 0, modelTokens: 0 };
    }));
  }
  const locked = stage("blind", fixed);
  const responses = load(path("responses"));
  assert.equal(responses.length, 3 * cases.length);
  assert.equal(new Set(responses.map(r => r.token)).size, responses.length);
  for (const item of responses) assert.deepEqual(Object.keys(item).sort(), ["answer", "citations", "id", "token", "verdict"]);
  for (const file of ["responses", "ratings"]) save(join(reviews, file + ".json"), load(path(file)));
  save(join(reviews, "claims.json"), { scope: disclaimer, prompt: plan.prompt, cases: plan.cases });
  save(join(reviews, "references.json"), { scope: disclaimer, labels: reference });
  update("ratings", responses.map(r => {
    const answered = r.verdict !== "abstain";
    return { token: r.token, grounded: answered, limits: answered, citations: answered ? "correct" : "missing",
      materialIssueAddressed: answered, unsupportedAllegation: false, usefulAction: answered, suspectedUnblinding: false,
      reproduceSeconds: null, decideSeconds: null, rationale: "Scripted rating to test handoff and denominator accounting." };
  }));
  const scored = stage("score", locked);
  const tally = load(path("tally"));
  assert.equal(tally.disagreements, 1);
  for (const method of methods) {
    assert.equal(tally.methods[method].total, cases.length);
    assert.equal(tally.methods[method].abstentions, 1);
    assert.equal(tally.methods[method].supportedAnswers, cases.length - 1);
  }
  const sum = field => cases.reduce((n,c) => n + c.counts[field], 0);
  const result = { scope: disclaimer, checkpoints: { frozen, fixed, locked, scored }, cases: cases.length,
    maskedSubmissions: responses.length, controlledVisits: sum("visits"), visitRouteChecks: sum("visitRouteChecks"),
    matchingRouteChecks: sum("matchingRouteChecks"),
    unobservedRequests: cases.flatMap(c => c.counts.gaps).reduce((n, g) => n + g.received - g.observed, 0),
    headerChecks: sum("headerChecks"), comparisons: sum("comparisons"), controls: cases.map(c => c.counts) };
  save(join(root, "rehearsal.json"), result);
  // Only fixed fixture names, counters and tool versions go into the public
  // copy. No study, random assignment, reviewer or evidence identifier.
  const chromium = cases[0].counts.chromium;
  assert.ok(/^\d+\.\d+\.\d+\.\d+$/.test(chromium) && cases.every(c => c.counts.chromium === chromium));
  const totals = field => Object.fromEntries(types.map(key =>
    [key, cases.reduce((n, c) => n + c.counts[field][key], 0)]));
  save(join(root, "receiver-totals.json"), {
    schema: "sbl-receiver-totals/1", scope: disclaimer, protocol: ONLINE_VERSION, chromium,
    fixtureSha256: hash(readFileSync(new URL("./rehearse-online-investigation.mjs", import.meta.url))),
    evaluatorSha256: hash(readFileSync(new URL(import.meta.url))),
    scenarios: result.cases, visits: result.controlledVisits, routeChecks: result.visitRouteChecks,
    matchingZeros: sum("matchingZeroChecks"), matchingNonzero: result.matchingRouteChecks - sum("matchingZeroChecks"),
    received: totals("received"), observed: totals("matchedRequests"),
    gaps: cases.flatMap(c => c.counts.gaps.map(g => ({ scenario: c.variant, ...g }))),
    headerChecks: result.headerChecks, collectionComparisons: result.comparisons
  });
  writeFileSync(join(root, "README.txt"), [
    disclaimer, "", "Keep the coordinator folder and rehearsal.json separate. Never send the whole directory to participants.",
    "For training, pair each reference labeler’s own blank template with the claims and materials only.",
    "Only the adjudicator should receive the masked packet and materials after reference labels have been locked.",
    "The zero seconds and token counts are placeholders. The checks compare selected route and header counts by visit and the displayed collection counts by condition.",
    "The contexts control requires both dedicated-worker page views, an unresolved sender and a matching response.",
    "Use fresh withheld cases for a real study. See research/investigation-evaluation.md.", ""
  ].join("\n"), { flag: "wx", mode: 0o600 });
  console.log(disclaimer);
  console.log("Cases", cases.length, "controlled visits", result.controlledVisits, "masked submissions", responses.length);
  console.log("Matching route counts", result.matchingRouteChecks, "of", result.visitRouteChecks,
    "worker requests missing from the trace", result.unobservedRequests);
}

async function main([root, ...folders]) {
  if (!root || !folders.length) {
    console.error("Provide a new private directory and the folders of loopback studies with receiver counts.");
    process.exitCode = 2;
    return;
  }
  try {
    exercise(root, await prepare(folders));
  } catch (error) {
    const message = String(error.message).split("\n")[0];
    const safe = /^(Receiver disagreement at visit [0-9]+ for [a-zA-Z]+|Missing or duplicate loopback input for [a-z-]+)$/.test(message);
    console.error(safe ? message : "Rehearsal stopped. Check the local fixtures, counts, compiled reader and new folder.");
    process.exitCode = 1;
  }
}

if (import.meta.main) void main(process.argv.slice(2));

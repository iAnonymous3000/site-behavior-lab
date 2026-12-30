import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import readerStudy from "../public/verification/reader-actions-2026-12-29.json";
import outcomes from "../public/verification/privacy-outcomes-2026-12-29.json";
import type { NetworkRequestRecord } from "./types";
import { actionNames, choiceResult, studies, studyPage } from "./v3/cases/action-studies";
import { checkAction, consentComparison } from "./v3/cases/action-evidence";
import type { ScanReportV3 } from "./v3/schema";
import * as catalog from "./v3/cases/catalog";
import { metrics, summarize } from "./v3/cases/collection";
import { readAgentReport } from "./v3/agent-reports";
import { publicMcp } from "./v3/cases/mcp";
import { cases } from "./v3/cases/questions";
import { manifestDigest, publications, publicEdition, sourceUrl } from "./v3/cases/library";

const { agentIndex, readPublicTool, tools } = catalog;
const endpoint = "https://scan.sitebehavior.org/mcp";
const post = (body: unknown, headers: Record<string, string> = {}) =>
  publicMcp(new Request(endpoint, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers } }));
const call = (name: string, args: Record<string, unknown>) => ({ jsonrpc: "2.0", id: "req", method: "tools/call",
  params: { name, arguments: args } });
const invoke = async (name: string, args: Record<string, unknown>) => {
  const response = await post(call(name, args));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.has("set-cookie"), false);
  const { result } = await response.json();
  assert.equal(result.isError, false);
  assert.deepEqual(result.structuredContent, JSON.parse(result.content[0].text));
  return result.structuredContent;
};
const version = "2026-07-28";
const _meta = { "io.modelcontextprotocol/protocolVersion": version, "io.modelcontextprotocol/clientCapabilities": {} };
const protocol = { "mcp-protocol-version": version };
const modern = (method: string) => ({ jsonrpc: "2.0", id: 0, method, params: { _meta } });

test("the plugin's example answers still have matching evidence and limits", async () => {
  const site = await invoke("lookup", { domain: "cdc.gov" });
  const record = site.results.find((item: { id: string }) => item.id === "cdc-before-scroll");
  assert.ok(record);
  const search = await invoke("search", { query: "cdc.gov analytics before scroll" });
  assert.ok(search.results.some((item: { id: string }) => item.id === record.id));
  const visit = await invoke("fetch", { id: record.id });
  assert.match(visit.metadata.measured, /^2026-12-19/);
  assert.match(visit.text, /Request 49.*passive load.*Request 52.*scroll.*HTTP 204/s);
  assert.match(visit.text, /exact gap is unknown/);

  const study = await invoke("compare", { domain: "bbc.com", condition: "consent" });
  assert.equal(study.study, "choices-bbc.com");
  assert.equal(study.studies[0].publisher, "Who Gets My Data");
  assert.match(study.studies[0].locator, /311255.*2026-12-02/);
  assert.equal(study.counts.before, 1);
  assert.equal(study.counts.afterRejectAndReload, 8);
  assert.equal(study.counts.afterAcceptAndReload, 40);
  assert.equal(study.counts.savedStateVerified, false);

  const task = { goal: "keep_opt_out" };
  const steps = await invoke("privacy_steps", task);
  assert.match(steps.checklist.join(" "), /if it is still on, stop.*renew only the missing choice.*same profile/i);
  assert.match(steps.limit, /does not prove the site honors it/);
  assert.match(steps.first, /leave unrelated settings/i);
  assert.match(steps.finish.yes, /stop/i);
  assert.match(steps.finish.no, /reopen settings/i);
  const experiment = await invoke("browser_controls", task);
  assert.equal(experiment.localChecks.kind, "controlled-experiment");
  assert.equal(experiment.localChecks.cases[0].goal, task.goal);
  assert.deepEqual(experiment.localChecks.cases[0].arms, ["unchanged", "site-cookies", "site-cookies-restore"]);
  const form = await invoke("check_action", { domain: "target.com", action: "form" });
  assert.equal(form.typing.check.status, "skipped");
  assert.equal(form.typing.observedTransmissions, null);
  assert.match(form.guidance[0].checklist[2], /settings or help page/);
  assert.match(form.guidance[0].check, /own or have permission.*invented text/);
  const history = await invoke("privacy_steps", { goal: "shared_history" });
  assert.match(history.checklist.join(" "), /search history again.*recently closed/i);
});

test("the result leads with the dated evidence and its limits, ahead of optional advice", async () => {
  const visit = await invoke("fetch", { id: "cdc-before-scroll" });
  assert.ok(visit.answer.includes(visit.metadata.domain) && visit.answer.includes(visit.metadata.scope));
  assert.match(visit.answer, /2026-12-19.*Request 49.*passive load.*Request 52.*scroll.*HTTP 204.*exact gap is unknown/s);
  assert.doesNotMatch(visit.answer, /2026-12-21|Follow up|Request 51/);
  const domain = await invoke("lookup", { domain: "cdc.gov" });
  assert.match(domain.results.find((r: { id: string }) => r.id === visit.id).measured, /^2026-12-19/);
  assert.match(domain.baseline.measured, /^2026-12-21/);
  assert.match(domain.baseline.scope, /requests.*hosts.*companies/i);
  assert.ok(Object.keys(domain).indexOf("results") < Object.keys(domain).indexOf("baseline"));

  for (const s of studies.filter(s => s.choices)) {
    const comparison = await invoke("compare", { domain: s.domain, condition: "consent" });
    const record = await invoke("fetch", { id: s.id });
    const action = await invoke("check_action", { domain: s.domain, action: "consent" });
    const brief = record.answer;
    for (const value of [s.publisher, s.locator, s.scope, s.finding]) assert.ok(brief.includes(value), s.id);
    assert.match(brief, /saved.*caus.*recipients.*retention/i);
    assert.equal(comparison.supported, s.choices!.rejectMinusAccept !== null);
    for (const result of [comparison, record, action]) {
      assert.equal(result.answer, brief);
      assert.ok(Object.keys(result).indexOf("answer") < Object.keys(result).indexOf("guidance"));
    }
    if (!comparison.supported) {
      assert.match(brief, /untested/);
      assert.equal(comparison.counts, undefined);
    }
  }
  for (const domain of ["mozilla.org", "no-pair.example.org"]) {
    const other = await invoke("compare", { domain, condition: "consent" });
    assert.equal(other.answer, undefined);
  }
  const complete = studies.find(s => s.choices?.afterRejectAndReload === 0 && s.choices.rejectMinusAccept !== null)!;
  const incomplete = studies.find(s => s.choices && s.choices.rejectMinusAccept === null)!;
  const second = { ...incomplete, domain: complete.domain };
  const mixed = consentComparison([second, complete]);
  assert.ok("study" in mixed);
  assert.equal(mixed.study, complete.id);
  assert.equal(mixed.counts?.afterRejectAndReload, 0);
  assert.ok(mixed.answer?.includes(complete.locator) && !mixed.answer.includes(second.locator));
  const neither = consentComparison([second, { ...second, id: "another-study", choices: choiceResult(1, null, 3) }]);
  assert.equal(neither.supported, false);
  assert.equal(neither.answer, undefined);
});

test("typing gaps survive alternative routes and never replace eligible outcomes", async () => {
  const skipped = publications.filter(p => p.observations.checks.keystrokes.status === "skipped");
  assert.ok(skipped.length);
  for (const p of skipped) {
    const { domain } = p;
    const action = await invoke("check_action", { domain, action: "form" });
    const site = await invoke("lookup", { domain });
    const record = await invoke("fetch", { id: p.id });
    assert.match(action.typingNote, /skipped.*unknown.*page load.*search result/i);
    assert.equal(site.baseline.typingNote, action.typingNote);
    assert.equal(record.typingNote, action.typingNote);
    assert.ok(action.typingNote.includes(p.measured.slice(0, 10)));
    assert.match(action.typingNote, /unknown from that visit/);
    if (!action.studies.length) assert.equal(action.answer, action.typingNote);
    assert.ok(Object.keys(action).indexOf("typingNote") < Object.keys(action).indexOf("guidance"));
    assert.equal(action.relatedPageOnly, undefined);
  }
  const p = skipped[0];
  const other = studies.find(s => s.action === "form" && s.coverage === "observed")!;
  const both = checkAction(other.domain, "form", { ...p, domain: other.domain });
  assert.equal(both.studyCoverage, "observed");
  assert.ok(!("answer" in both));
  assert.ok(both.studies.some(s => s.id === other.id));
  assert.ok("typingNote" in both && both.typingNote?.includes("from that visit"));
  const test = structuredClone(p);
  test.observations.checks.keystrokes = { status: "complete", eligible: true, gaps: [] };
  for (const count of [0, 1, null]) {
    test.observations.typing = { fieldsTyped: 1, observedTransmissions: count };
    const result = checkAction(test.domain, "form", test);
    assert.ok(!("typingNote" in result));
    assert.equal(result.typing?.observedTransmissions, count);
  }
  assert.ok(!("typingNote" in checkAction(p.domain, "shopping", p)));
  assert.ok(!("typingNote" in checkAction("unknown.example.org", "form", undefined)));
});

test("browser guidance is a read-only lookup, including the progress messages", async () => {
  const { result } = await (await post({ jsonrpc: "2.0", id: 1, method: "tools/list" })).json();
  for (const tool of result.tools) {
    for (const phase of ["invoking", "invoked"]) {
      const label = tool._meta["openai/toolInvocation/" + phase];
      assert.ok(label.length > 0 && label.length <= 64);
      assert.match(label, tool.name === "propose" ? /preview/i : /read|lookup/i);
      assert.doesNotMatch(label, /remov|cleared|renewed|deleted|changed/i);
    }
  }
  for (const { goal } of agentIndex().privacySteps) {
    const guide = await invoke("privacy_steps", { goal });
    assert.match(guide.access, /cannot read or change.*history/i);
    assert.match(guide.title, /^How to /);
    assert.equal(guide.answer, (await invoke("fetch", { id: guide.id })).answer);
    if (goal === "keep_opt_out" || goal === "shared_history") {
      assert.equal(guide.answer, (await invoke("browser_controls", { goal })).guidance[0].answer);
    }
    if (goal === "keep_opt_out") {
      assert.match(guide.answer, /same browser profile.*stop.*only.*missing.*save.*reopen.*unrelated.*prove/i);
      assert.doesNotMatch(guide.check, /other devices|account settings|reject all/i);
    } else if (goal === "shared_history") {
      assert.match(guide.answer, /sync.*other devices.*only.*cookies.*search history again.*recently closed/i);
    } else {
      assert.equal(guide.answer, [guide.risk, ...guide.checklist, guide.limit].join(" "));
    }
  }
});

test("guide aliases preserve canonical responses and tool metadata describes read-only lookups", async () => {
  const reads = {
    "guide-ad-choices": "keep_opt_out",
    "guide-history-entry": "shared_history",
  };
  const { result } = await (await post({ jsonrpc: "2.0", id: 1, method: "tools/list" })).json();
  for (const name of ["fetch", "lookup", "privacy_steps", "check_action"]) {
    const tool = result.tools.find((t: { name: string }) => t.name === name);
    assert.match(tool.title, /^Read /);
    assert.equal(tool.annotations.readOnlyHint, true);
    assert.match(tool._meta["openai/toolInvocation/invoked"], /(?:record|guide|published item) lookup complete/i);
  }
  const description = result.tools.find((t: { name: string }) => t.name === "fetch").description;
  for (const [id, goal] of Object.entries(reads)) {
    assert.ok(description.includes(id));
    const current = await invoke("fetch", { id });
    const guide = await invoke("privacy_steps", { goal });
    assert.deepEqual(current, await invoke("fetch", { id: guide.id }));
    assert.equal(current.answer, guide.answer);
    assert.equal(current.metadata.source, guide.url);
    assert.equal(current.metadata.reviewed, guide.reviewed);
    assert.equal(current.access, guide.access);
  }
  for (const id of ["guide-ad-choices-extra", "guide-history-entry/extra", "guide-unknown"]) {
    assert.ok(readPublicTool("fetch", { id }).error);
  }
});

test("a domain lookup preserves form studies separately from the baseline typing check", async () => {
  const withForms = new Set(studies.filter(s => s.action === "form").map(s => s.domain));
  assert.ok(withForms.size > 0);
  const domains = new Set(["target.com", "missing.example.org", ...withForms]);
  for (const domain of domains) {
    const site = await invoke("lookup", { domain });
    const form = await invoke("check_action", { domain, action: "form" });
    if (withForms.has(domain)) assert.ok(form.studies.length > 0, domain);
    if (domain === "target.com") {
      assert.equal(site.baseline.checks.keystrokes.status, "skipped");
      assert.match(site.baseline.typingNote, /skipped.*unknown/i);
    }
    assert.deepEqual(site.studies.filter((s: { action: string }) => s.action === "form"), form.studies);
    assert.equal(site.baseline?.typingNote, form.typingNote);
    if (site.baseline) assert.equal(site.baseline.checks.keystrokes.status, form.typing.check.status);
  }
});

test("the public connector does not log inputs, results or exception details to the console", async t => {
  const logs = (["log", "info", "warn", "error", "debug"] as const).map(level =>
    t.mock.method(console, level, () => {}));
  await invoke("search", { query: "cdc.gov cookie choice" });
  await invoke("fetch", { id: "cdc-before-scroll" });
  const rejected = await post(call("lookup", { domain: "example.org/private-example" }));
  assert.equal((await rejected.json()).result.isError, true);
  assert.equal((await post("{")).status, 400);
  // Simulate a library error with a query in its message. Do not let the
  // exception reach the hosting provider or send its contents to the client.
  t.mock.method(catalog, "readPublicTool", (_name: string, args: Record<string, unknown>) => {
    throw new Error("Test failure processing " + args.query);
  });
  const failed = await post(call("search", { query: "synthetic example" }));
  assert.equal(failed.status, 500);
  assert.equal(failed.headers.get("cache-control"), "no-store");
  assert.deepEqual(await failed.json(), {
    jsonrpc: "2.0", id: "req", error: { code: -32603, message: "Internal error" }
  });
  for (const log of logs) assert.equal(log.mock.callCount(), 0);
});

test("draft plans explain the four public topics and supply no authorization", async () => {
  const spec = tools.find(t => t.name === "propose")!;
  assert.deepEqual(spec.inputSchema.required, ["topic"]);
  const topic = spec.inputSchema.properties.topic as { enum: string[]; description: string };
  assert.deepEqual(topic.enum, ["signals", "refusal", "policy", "markers"]);
  for (const name of topic.enum) {
    assert.ok(topic.description.includes(name));
    const plan = await invoke("propose", { topic: name });
    assert.equal(plan.review, "https://sitebehavior.org/investigate/live/#review=" + name);
    assert.match(plan.permission, /No website, visit or authorization supplied/);
  }
});

test("tools are read-only and refer to exactly the same dated evidence as the public reviews", async () => {
  const index = agentIndex();
  assert.equal(index.questions.length, 10);
  assert.equal(index.scans.length, publications.length);
  assert.deepEqual(tools.map(t => t.name), ["search", "fetch", "lookup", "compare", "propose", "coverage", "aggregate", "check_action", "browser_controls", "privacy_steps"]);
  assert.ok(tools.every(t => t.annotations.readOnlyHint && !t.annotations.openWorldHint &&
    !t.annotations.destructiveHint && !t.inputSchema.additionalProperties));
  const ids = new Set<string>();
  for (const item of cases) {
    const { results } = await invoke("search", { query: item.domain });
    for (const q of item.questions) {
      const found = results.find((r: { id: string }) => r.id === q.id);
      const doc = await invoke("fetch", { id: found.id });
      assert.ok(doc.text.startsWith(q.answer) && doc.text.includes(q.limit) && doc.text.includes(q.next));
      assert.deepEqual(doc.metadata.rows, q.rows);
      assert.equal(doc.metadata.sha256, item.sha256);
      assert.equal(doc.metadata.measured, item.measured);
      assert.equal(doc.metadata.source, item.source);
      assert.equal(doc.metadata.corrections.ledger, "https://sitebehavior.org/corrections/");
      assert.ok(doc.url.endsWith("#" + q.id));
      assert.ok(!ids.has(doc.id));
      ids.add(doc.id);
    }
  }
  for (const p of publications) {
    const entry = await invoke("lookup", { domain: p.domain });
    assert.equal(entry.baseline.sha256, p.sha256);
    const doc = await invoke("fetch", { id: entry.baseline.id });
    assert.equal(doc.metadata.networkStatus, p.networkStatus);
    assert.equal(doc.metadata.networkTotalsComplete, p.networkTotalsComplete);
    assert.deepEqual(doc.metadata.visitGaps, p.visitGaps);
    assert.equal(doc.metadata.coverageNote, p.coverageNote);
    assert.equal(entry.baseline.coverageNote, p.coverageNote);
    for (const row of p.questions.flatMap(q => q.examples)) {
      assert.ok(doc.text.includes(row.fact) && doc.text.includes(row.pointer));
      assert.ok(doc.metadata.examples.some((x: { fact: string; pointer: string }) => x.fact === row.fact && x.pointer === row.pointer));
    }
    if (!p.networkTotalsComplete) assert.ok(p.coverageNote && doc.text.includes(p.coverageNote));
    if (p.networkStatus === "complete") assert.doesNotMatch(doc.text, /[Pp]artial network|Network capture was partial/);
    assert.ok(!ids.has(doc.id));
    ids.add(doc.id);
  }
  assert.equal((await invoke("search", { query: "Does cdc.gov name Google Analytics?" })).results[0].id, "cdc-disclosure");
  assert.equal((await invoke("lookup", { domain: "www.cdc.gov" })).agency.root, "cdc.gov");
  const record = await invoke("lookup", { domain: "digitalgov.gov" });
  assert.equal(record.agency, null);
  assert.equal(record.baseline, null);
  assert.equal(record.registration.organization, "General Services Administration");
  assert.match(record.registration.source, /cisagov\/dotgov-data\/blob\/[a-f0-9]{40}\/current-federal\.csv$/);
  assert.match(record.registration.limit, /permission/);
  const { archive } = await invoke("lookup", { domain: "webmd.com" });
  assert.equal(archive.count, 11);
  assert.match(archive.limit, /count and latest date exclude corrected, superseded or withdrawn reports/);
});

test("a coverage gap never starts a visit or points to a similar site, and tool errors do not echo inputs", async () => {
  const secret = "private-note";
  for (const query of [secret + ".com Google Analytics", "x.cdc.gov cookies", "example.net cdc.gov", "user@cdc.gov",
    "https://cdc.gov/account?" + secret, "cdc.gov." + secret + ".com", "https://127.0.0.1/"]) {
    const result = await invoke("search", { query });
    assert.deepEqual(result.results, []);
    assert.equal(result.total, 0);
    assert.ok(!JSON.stringify(result).includes(secret));
  }
  const gap = await invoke("lookup", { domain: secret + ".com" });
  assert.equal(gap.coverage, "no-baseline");
  assert.equal(gap.baseline, null);
  assert.deepEqual(gap.results, []);
  assert.equal(gap.plan, "https://sitebehavior.org/investigate/live/");
  assert.ok(!JSON.stringify(gap).includes(secret));
  for (const [name, args] of [
    ["fetch", { id: "https://cdc.gov/" + secret }], ["fetch", { id: secret }], ["fetch", { id: "__proto__" }],
    ["lookup", { domain: "localhost" }], ["lookup", { domain: "cdc.gov/" + secret }],
    ["check_action", { domain: "cdc.gov", action: secret }], ["check_action", { domain: "https://cdc.gov", action: "form" }],
    ["check_action", { domain: "cdc.gov", action: "search", query: secret }],
    ["compare", { domain: "cdc.gov", condition: "sale" }], ["search", { query: "cdc.gov", file: secret }],
    ["coverage", { domain: secret }], ["aggregate", {}], ["aggregate", { metric: secret }],
    ["aggregate", { metric: "__proto__" }], ["aggregate", { metric: "typing", query: secret }],
    ["aggregate", { metric: ["network"] }]
  ] as const) {
    const response = await post(call(name, args));
    const data = await response.json();
    assert.equal(data.result.isError, true);
    assert.ok(!JSON.stringify(data).includes(secret));
  }
  assert.equal((await (await post(call("start_scan", {}))).json()).error.code, -32602);
  assert.ok(readPublicTool("search", { query: "x".repeat(301) }).error);
});

test("comparison tools expose evidence and withhold unmatched or incompatible comparisons", async () => {
  assert.equal((await invoke("compare", { domain: "absent-from-catalog.example.org", condition: "gpc" })).supported, false);
  for (const p of publications) {
    const history = await invoke("compare", { domain: p.domain, condition: "history" });
    assert.equal(history.supported, p.earlier?.comparable ?? false);
    if (p.earlier) {
      assert.ok(history.earlier.source.includes(p.earlier.revision));
      assert.equal(history.earlier.sha256, p.earlier.sha256);
      if (p.earlier.scanner !== p.scanner) {
        assert.equal(history.supported, false);
        assert.match(history.reason, /scanner version changed/);
      }
    } else {
      assert.match(history.reason, /No earlier publication/);
    }
    for (const condition of ["gpc", "blocking"]) {
      const comparison = await invoke("compare", { domain: p.domain, condition });
      const control = p.comparisons.find(v => v.condition === (condition === "gpc" ? "GPC" : "Simulated blocking"));
      assert.match(comparison.limit, /same-site/);
      assert.equal(comparison.supported, control?.supported ?? false);
      if (control) assert.ok(control.evidence.every(row => comparison.evidence.includes(row)));
    }
  }
});

function resolveRow(report: unknown, pointer: string) {
  assert.ok(pointer.startsWith("/"));
  let current = report;
  for (const key of pointer.slice(1).split("/")) {
    assert.ok(current && typeof current === "object" && Object.hasOwn(current, key), "Missing row " + pointer);
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

test("each activity has one citable record with a publisher and an explicit scope", async () => {
  const index = agentIndex();
  const ids = [...index.scans, ...index.questions, ...index.actionStudies, ...index.archivedVisits].map(d => d.id);
  assert.equal(new Set(ids).size, ids.length);
  const reference = new Map([
    ["/investigate/mozilla/controls.json", "docs/experiments/reference/mozilla.json"],
    ["/investigate/mozilla/withdrawal.json", "docs/experiments/reference/mozilla-withdrawal.json"]
  ]);
  for (const record of index.actionStudies) {
    const { domain, action, id, coverage, source, kind, scope, finding, locator, limit, publisher } = record;
    assert.match(source, /^https:\/\//);
    assert.ok(actionNames[action] && scope && finding && locator && limit && publisher);
    assert.equal(coverage === "context", kind === "statement");
    assert.equal(record.url, studyPage + "#" + id);
    const answer = await invoke("check_action", { domain, action });
    const original = checkAction(domain, action, publications.find(p => p.domain === domain));
    // Optional guidance must never replace any field of the original evidence.
    for (const [key, value] of Object.entries(original)) {
      assert.deepEqual(answer[key], JSON.parse(JSON.stringify(value)), id + " " + key);
    }
    assert.deepEqual(answer.studies.find((s: { id: string }) => s.id === id), record);
    assert.ok(answer.studies.every((s: { action: string }) => s.action === action));
    const doc = await invoke("fetch", { id });
    assert.equal(doc.measured, record.measured);
    assert.deepEqual(doc.metadata, record);
    assert.ok(doc.text.includes(limit) && doc.text.includes(finding) && doc.text.includes(source));
    if (record.practicalStep) assert.ok(doc.text.includes("Practical suggestion · " + record.practicalStep));
    if (record.sourceUpdate) {
      assert.ok(doc.text.includes(record.sourceUpdate.note) && doc.text.includes(record.sourceUpdate.url));
      assert.equal(coverage, "context");
    }
    assert.ok((await invoke("search", { query: domain + " " + action })).results.some((r: { id: string }) => r.id === id));
    if (kind === "lab") {
      const path = new URL(source).pathname;
      const bytes = readFileSync(reference.get(path) ?? "public" + path);
      assert.equal(createHash("sha256").update(bytes).digest("hex"), record.sha256);
      assert.ok(record.rows?.length);
      for (const row of record.rows) resolveRow(JSON.parse(bytes.toString()), row);
    }
  }
  for (const [query, domain] of [["PBS kids games", "pbskids.org"], ["National Weather Service", "weather.gov"],
    ["wikipedia article", "wikipedia.org"], ["DuckDuckGo search", "duckduckgo.com"], ["bbc.com Mozilla", "bbc.com"]]) {
    const refs = (await invoke("search", { query })).results;
    assert.ok(refs.length);
    for (const ref of refs) assert.equal((await invoke("fetch", { id: ref.id })).metadata.domain, domain);
  }
  const absent = await invoke("check_action", { domain: "unknown.example.org", action: "game" });
  assert.equal(absent.studyCoverage, "missing");
  assert.deepEqual(absent.studies, []);
  assert.ok(!JSON.stringify(absent).includes("unknown.example.org"));
  const typed = await invoke("check_action", { domain: "target.com", action: "form" });
  assert.equal(typed.studyCoverage, "missing");
  assert.equal(typed.typing.check.status, "skipped");
  assert.equal(typed.typing.observedTransmissions, null);
  assert.ok(typed.probeSource.rows.length > 0);
  assert.equal((await invoke("check_action", { domain: "pbskids.org", action: "game" })).studyCoverage, "partial");
  const play = await invoke("check_action", { domain: "quickdraw.withgoogle.com", action: "game" });
  assert.equal(play.studyCoverage, "observed");
  assert.match(play.studies[0].finding, /drawing strokes/);
  assert.equal((await invoke("check_action", { domain: "withgoogle.com", action: "game" })).studyCoverage, "missing");
  const cart = await invoke("check_action", { domain: "walmart.com", action: "shopping" });
  assert.equal(cart.studyCoverage, "observed");
  assert.match(cart.studies[0].finding, /view.+cart/);
  assert.equal(cart.studies[0].measured, null);
  assert.equal(cart.studies[0].published, "2023-06-30");
  const pair = await invoke("search", { query: "walmart.com and kroger.com cart" });
  assert.deepEqual(pair.results, []);
  assert.match(pair.scope, /one public domain/);
  const article = await invoke("check_action", { domain: "clevelandclinic.org", action: "article" });
  assert.equal(article.studyCoverage, "missing");
  assert.match(article.relatedPageOnly.limit, /did not perform/);
  assert.equal(article.relatedPageOnly.networkTotalsComplete, false);
  assert.ok(article.relatedPageOnly.destinations.some((r: { label: string }) => r.label.startsWith("Optimizely")));
  assert.ok(!(await invoke("search", { query: "wikipedia.org" })).results[0].title.includes("Archive"));
  assert.match((await invoke("search", { query: "DuckDuckGo homepage Google" })).results[0].title, /baseline/);
  assert.equal((await invoke("search", { query: "Etsy Facebook" })).total, 1);
  assert.match((await invoke("search", { query: "reject all cookies" })).results[0].title, /observed/);
  assert.equal((await invoke("check_action", { domain: "target.com", action: "shopping" })).studyCoverage, "context");
  assert.equal((await invoke("check_action", { domain: "youtube.com", action: "video" })).studyCoverage, "partial");
  assert.deepEqual((await invoke("check_action", { domain: "clevelandclinic.org", action: "consent" })).studies, []);
});

test("privacy steps take one fixed goal and never need a URL, a log or a personal account", async () => {
  const spec = tools.find(t => t.name === "privacy_steps");
  assert.ok(spec);
  assert.deepEqual(spec.inputSchema.required, ["goal"]);
  const { enum: goals } = spec.inputSchema.properties.goal as { enum: string[] };
  const index = agentIndex();
  assert.deepEqual(index.privacySteps.map(g => g.goal), goals);
  assert.equal(goals.length, new Set(goals).size);
  for (const [i, goal] of goals.entries()) {
    const step = await invoke("privacy_steps", { goal });
    assert.equal(step.kind, "guidance");
    assert.equal(step.url, "https://sitebehavior.org/investigate/privacy-steps/#" + goal);
    assert.ok(step.title && step.risk && step.first && step.check && step.limit && step.reviewed);
    assert.ok(!("measured" in step) && !("domain" in step) && !("studyCoverage" in step));
    assert.ok(step.sources.length && step.sources.every((s: { title: string; url: string }) =>
      s.title && s.url.startsWith("https://")));
    assert.deepEqual(step, index.privacySteps[i]);
  }
  const secret = "private-marker";
  for (const args of [{}, { goal: "__proto__" }, { goal: "toString" }, { goal: null }, { goal: [goals[0]] },
    { goal: " " + goals[0] }, { goal: "https://example.org/" + secret }, { goal: goals[0], domain: secret },
    { goal: "share_logs", log: secret }, { goal: "search_text", query: secret }]) {
    const { result } = await (await post(call("privacy_steps", args))).json();
    assert.equal(result.isError, true);
    assert.ok(!JSON.stringify(result).includes(secret));
  }
});

test("public task words lead to fetchable advice without inventing a study or reflecting inputs", async () => {
  const index = agentIndex();
  assert.ok(index.appDescription.includes("Read-only"));
  assert.equal(new Set(tools.map(t => t.title)).size, tools.length);
  const topics = {
    shared_history: "recently closed tabs", repeat_ads: "hide an ad", keep_opt_out: "opted out",
    site_reset: "reset one site", cookie_choice: "cookie preferences", game_progress: "save games",
    private_reading: "work computer", search_text: "address bar autocomplete",
    broken_page: "blocked player", app_or_web: "browser versus app", location: "background location",
    share_logs: "upload my screenshot"
  };
  assert.deepEqual(Object.keys(topics).sort(), index.privacySteps.map(g => g.goal).sort());
  for (const guide of index.privacySteps) {
    const query = topics[guide.goal] + " reserved-marker";
    const result = await invoke("search", { query });
    assert.deepEqual(result.guidance, [guide]);
    assert.ok(!JSON.stringify(result).includes("reserved-marker"));
    assert.ok(!result.results.some((s: { id: string }) => s.id === guide.id));
    const doc = await invoke("fetch", { id: guide.id });
    assert.equal(doc.metadata.kind, "guidance");
    assert.equal(doc.metadata.source, guide.url);
    assert.ok(!("measured" in doc.metadata) && !("domain" in doc.metadata));
    assert.deepEqual(doc.guidance, [guide]);
    assert.equal(guide.checklist.length, 3);
    assert.ok(guide.checklist.every(step => step.length <= 80));
    for (const step of [guide.risk, ...guide.checklist, guide.first, guide.check, guide.limit]) assert.ok(doc.text.includes(step));
  }
  for (const query of ["unrelated question", "how to take a screenshot", "JavaScript promises", "reject all edits",
    "user@example.org network log", "example.org/private opt out", "a.example.org b.example.org saved games"]) {
    assert.equal((await invoke("search", { query })).guidance, undefined);
  }
  const gap = await invoke("search", { query: "absent.example.org saved progress" });
  assert.equal(gap.total, 0);
  assert.deepEqual(gap.results, []);
  assert.deepEqual(gap.guidance, [await invoke("privacy_steps", { goal: "game_progress" })]);
  assert.doesNotMatch(JSON.stringify(gap), /absent|pbskids|comscore/i);
  const mixed = await invoke("search", { query: "target.com typing" });
  assert.deepEqual(mixed.guidance, [await invoke("privacy_steps", { goal: "search_text" })]);
  const ads = await invoke("search", { query: "instagram.com ad explanation" });
  assert.equal(ads.guidance[0].goal, "repeat_ads");
  assert.match(ads.sourceUpdates[0].note, /Activity from other businesses/);
  assert.match((await invoke("search", { query: "pbs kids" })).sourceUpdates[0].note, /removal/);
  assert.ok(readPublicTool("fetch", { id: "guide-__proto__" }).error);
});

test("short public topics distinguish saved consent, advertising preferences and unrelated opt-outs", async () => {
  const topics = [
    ["analytics opt out", "cookie_choice"], ["cookie rejection", "cookie_choice"],
    ["opt out of analytics", "cookie_choice"], ["ad privacy", "repeat_ads"],
    ["ad choices", "keep_opt_out"], ["history item", "shared_history"],
    ["page history", "shared_history"], ["school video", "broken_page"],
    ["blocking video", "broken_page"], ["app tracking", "app_or_web"],
    ["clinic.example.org article", "private_reading"]
  ];
  for (const [query, goal] of topics) {
    const data = await invoke("search", { query });
    assert.deepEqual(data.guidance, [await invoke("privacy_steps", { goal })], query);
    if (query.includes("example.org")) assert.equal(data.total, 0);
  }
  for (const query of ["newsletter opt-out", "opt out of email", "history books", "write an article"]) {
    assert.equal((await invoke("search", { query })).guidance, undefined, query);
  }
  const both = await invoke("search", { query: "analytics and advertising opt outs" });
  assert.deepEqual(both.guidance, [await invoke("privacy_steps", { goal: "keep_opt_out" }),
    await invoke("privacy_steps", { goal: "cookie_choice" })]);
});

test("unspecified cookie deletion and diagnostic uploads get a precaution before any reset", async () => {
  for (const query of ["clearing cookies", "delete my cookies", "clear browsing data", "cookie deletion"]) {
    const result = await invoke("search", { query });
    assert.deepEqual(result.guidance, [await invoke("privacy_steps", { goal: "keep_opt_out" }),
      await invoke("privacy_steps", { goal: "cookie_choice" })]);
  }
  for (const [query, goal] of [
    ["clear cookies game progress", "game_progress"], ["cookie refusal clear cookies", "cookie_choice"],
    ["history title", "shared_history"], ["ad screenshot", "share_logs"], ["HAR upload", "share_logs"],
    ["upload browser history", "share_logs"], ["send a screenshot to reset site data", "share_logs"]
  ]) assert.equal((await invoke("search", { query })).guidance[0].goal, goal, query);
  for (const query of ["delete email", "cookies recipe", "clear app cache", "screenshot dimensions"]) {
    assert.equal((await invoke("search", { query })).guidance, undefined);
  }
});

test("lead with recoverable actions and keep diagnostics private on common entry points", async () => {
  const optOut = await invoke("privacy_steps", { goal: "keep_opt_out" });
  assert.match(optOut.risk, /leave cookies alone/);
  assert.match(optOut.check, /set any missing opt-out again.*reopen/);
  const ads = await invoke("lookup", { domain: "instagram.com" });
  assert.match(ads.guidance[0].risk, /Skip clearing.*settings and opt-outs/);
  assert.match(ads.guidance[0].first, /No screenshot/);
  assert.match(ads.guidance[0].checklist[0], /screenshots private/);
  assert.match(optOut.checklist[1], /renew/);
  assert.match(ads.guidance[0].limit, /cannot prove/);
  assert.match(ads.sourceUpdates[0].note, /retiring/);
  const form = await invoke("check_action", { domain: "target.com", action: "form" });
  assert.match(form.guidance[0].first, /suggestions/);
  const game = await invoke("fetch", { id: "games-pbskids" });
  assert.match(game.guidance[0].first, /existing save/);
  for (const answer of [form, ads, game]) assert.match(answer.privateCheck, /blocked.*screenshot.*private/);
  assert.equal((await invoke("compare", { domain: "bbc.com", condition: "consent" })).counts.savedStateVerified, false);
});

test("every task offers a local check, recovery and a safe way to describe a problem", async () => {
  for (const g of agentIndex().privacySteps) {
    const guide = await invoke("privacy_steps", { goal: g.goal });
    const doc = await invoke("fetch", { id: g.id });
    assert.deepEqual(guide.finish, doc.guidance[0].finish);
    assert.match(guide.finish.question, /\?$/);
    for (const field of ["question", "yes", "no", "example"]) {
      const sentence = guide.finish[field];
      assert.ok(sentence.length >= 12 && sentence.length <= 200, g.goal + " " + field);
      assert.ok(doc.text.includes(sentence));
    }
    assert.doesNotMatch(guide.finish.example, /(?:https?:|@|\.com\b|upload|screenshot|send me|attach)/i);
    assert.match(guide.privateCheck, /[Kk]eep.*screenshots.*private/);
    assert.match(doc.text, /screenshots.*private/);
  }
  const history = await invoke("privacy_steps", { goal: "shared_history" });
  assert.match(history.checklist[0], /[Hh]istory.*only/);
  assert.match(history.finish.question, /other/);
  const reset = await invoke("privacy_steps", { goal: "site_reset" });
  assert.match(reset.checklist.join(" "), /reset.*(restore|reapply).*reopen/i);
  assert.match(reset.finish.no, /opt-out/);
  const refusal = await invoke("privacy_steps", { goal: "cookie_choice" });
  assert.doesNotMatch(refusal.answer, /can reduce tracking/i);
  assert.doesNotMatch((await invoke("fetch", { id: refusal.id })).text, /can reduce tracking/i);
  assert.match(refusal.finish.no, /reject.*again/i);
  const save = await invoke("privacy_steps", { goal: "game_progress" });
  assert.match(save.finish.no, /original profile/);
  const lesson = await invoke("privacy_steps", { goal: "broken_page" });
  assert.match(lesson.checklist[1], /only.*(restore|back on)/i);
  assert.match(lesson.checklist[2], /check.*(exception|protection)/i);
  assert.match(lesson.finish.no, /restore.*(even|whether)/i);
});

test("a task-specific browser control keeps the procedure beside only its own synthetic evidence", async () => {
  const index = agentIndex();
  const all = await invoke("browser_controls", {});
  const spec = tools.find(t => t.name === "browser_controls")!;
  assert.deepEqual(spec.inputSchema.required, []);
  assert.deepEqual((spec.inputSchema.properties.goal as { enum: string[] }).enum,
    index.localChecks.cases.map(c => c.goal));
  for (const c of all.localChecks.cases) {
    const focused = await invoke("browser_controls", { goal: c.goal });
    assert.deepEqual(focused.guidance, [await invoke("privacy_steps", { goal: c.goal })]);
    assert.deepEqual(focused.localChecks, { ...all.localChecks, cases: [c] });
    assert.match(focused.scope, /synthetic/i);
    assert.ok(!("study" in focused) && !("profilesWithOutcome" in focused));
    assert.ok(JSON.stringify(focused).length < JSON.stringify(all).length / 2);
  }
  for (const args of [{ goal: "share_logs" }, { goal: null }, { goal: "__proto__" },
    { goal: "game_progress", domain: "private-marker" }, { screenshot: "private-marker" }]) {
    const { result } = await (await post(call("browser_controls", args))).json();
    assert.equal(result.isError, true);
    assert.ok(!JSON.stringify(result).includes("private-marker"));
  }
});

test("evidence and troubleshooting paths can finish without asking for a capture", async () => {
  const calls = [
    call("lookup", { domain: "mozilla.org" }),
    call("lookup", { domain: "unknown.example.org" }),
    call("check_action", { domain: "target.com", action: "shopping" }),
    call("compare", { domain: "mozilla.org", condition: "gpc" }),
    call("compare", { domain: "bbc.com", condition: "consent" }),
    call("search", { query: "analytics cookies" }),
    call("fetch", { id: "withdraw-mozilla" }),
    call("fetch", { id: "guide-share_logs" }),
    call("browser_controls", {}),
    call("browser_controls", { goal: "keep_opt_out" })
  ];
  for (const { params } of calls) {
    const result = await invoke(params.name, params.arguments);
    assert.match(result.privateCheck, /screenshots.*logs.*private/i);
    assert.match(result.privateCheck, /describe only/i);
  }
});

test("short troubleshooting topics find the right task without steering unrelated searches", async () => {
  for (const [goal, topics] of Object.entries({
    shared_history: ["delete one visit", "history on shared laptop", "remove an entry from history"],
    site_reset: ["reset only this website", "clear data for one site", "reset website data"],
    keep_opt_out: ["advertising choices", "restore ad choice"],
    cookie_choice: ["cookie pop up again", "analytics disabled cookies remain", "reject all cookie popup"],
    game_progress: ["clear website data games", "game level", "game save clear site data"],
    broken_page: ["lesson will not load", "video not playing", "video stops with tracking protection", "remove tracking protection exception"],
    share_logs: ["settings screenshot", "cookie screenshot", "upload a browser capture", "share a HAR file", "upload browsing history"],
    repeat_ads: ["product ads", "gift ads"]
  })) for (const query of topics) {
    const result = await invoke("search", { query });
    assert.equal(result.guidance?.[0]?.goal, goal, query);
    assert.ok(result.guidance.length <= 2);
  }
  for (const query of ["site settings", "upload a photo", "screenshot size", "history books", "analytics tracking",
    "weather history", "video editing", "video game reviews", "turn off notifications", "newsletter preferences",
    "delete title from photo", "game level design", "reset site password", "opt out of surveys", "local storage capacity"]) {
    assert.equal((await invoke("search", { query })).guidance, undefined, query);
  }
});

test("optional tasks are bounded on site and activity lookups and cannot change measurements", async () => {
  for (const name of ["lookup", "check_action"]) {
    const base = name === "lookup" ? { domain: "target.com" } : { domain: "target.com", action: "shopping" };
    const { guidance: original, ...without } = await invoke(name, base);
    const { guidance: preferred, ...withTask } = await invoke(name, { ...base, goal: "keep_opt_out" });
    assert.deepEqual(withTask, without);
    assert.equal(preferred[0].goal, "keep_opt_out");
    assert.equal(original[0].goal, "repeat_ads");
    if (name === "check_action") assert.deepEqual(preferred.slice(1), original);
    for (const extra of [{ goal: "private-marker" }, { goal: null }, { goal: ["keep_opt_out"] },
      { goal: "keep_opt_out", note: "private-marker" }, { constructor: "private-marker" }]) {
      const result = readPublicTool(name, { ...base, ...extra });
      assert.ok(result.error && !result.error.includes("private-marker"));
    }
    assert.ok(readPublicTool(name, { goal: "repeat_ads" }).error);
  }
  const unknown = await invoke("check_action", { domain: "absent.example.org", action: "game", goal: "share_logs" });
  assert.equal(unknown.studyCoverage, "missing");
  assert.deepEqual(unknown.guidance.map((g: { goal: string }) => g.goal), ["share_logs", "game_progress"]);
  assert.ok(!JSON.stringify(unknown).includes("pbskids"));
});

test("local checks trace to two complete, reversed rounds and remain outside the site catalogue", async () => {
  const index = agentIndex();
  const checks = index.localChecks;
  assert.deepEqual((await invoke("browser_controls", {})).localChecks, checks);
  const digest = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
  assert.equal(digest("public" + new URL(checks.source).pathname), checks.sha256);
  assert.equal(digest("research/privacy-outcomes/replay.mjs"), outcomes.scriptSha256);
  assert.doesNotMatch(JSON.stringify(outcomes), /https?:|\.test\b|choice=|Marble toy|\/Users\//);
  assert.equal(checks.measured, outcomes.completed);
  const arms = Object.keys(outcomes.procedures);
  assert.equal(outcomes.samples.length, arms.length * 2);
  assert.deepEqual(outcomes.samples.map(s => s.arm), [...arms, ...arms.toReversed()]);
  for (const [i, arm] of arms.entries()) {
    const first = outcomes.samples[i], second = outcomes.samples.at(-1 - i);
    assert.equal(first.round, 1);
    assert.deepEqual(second, { ...first, round: 2 });
    assert.equal(first.version, checks.chromium);
    assert.equal(first.arm, arm);
  }
  for (const check of checks.cases) {
    assert.ok(index.privacySteps.some(g => g.goal === check.goal && g.url === check.url));
    assert.equal(check.rows.length, check.arms.length * 2);
    for (const row of check.rows) assert.ok(check.arms.some(a => a === outcomes.samples[Number(row.split("/")[2])].arm));
  }
  const result = (arm: keyof typeof outcomes.procedures) => outcomes.samples[arms.indexOf(arm)];
  const preserved = (arm: keyof typeof outcomes.procedures) => {
    const r = result(arm);
    return r.otherHistory && r.otherOptOut && r.existingGame;
  };
  assert.ok(result("unchanged").giftTitle && result("unchanged").shopOptOut && result("unchanged").dark);
  assert.ok(!result("history-entry").giftTitle && result("history-entry").shopOptOut && preserved("history-entry"));
  assert.ok(result("site-cookies").giftTitle && result("site-cookies").dark && !result("site-cookies").shopOptOut);
  assert.ok(!result("recent-history").otherHistory && !result("recent-history").giftTitle);
  assert.ok(!result("all-data-restore-target").otherOptOut && !result("all-data-restore-target").existingGame);
  assert.ok(result("site-cookies-restore").shopOptOut && preserved("site-cookies-restore"));
  assert.ok(result("reset-site").giftTitle && !result("reset-site").dark && !result("reset-site").shopOptOut && preserved("reset-site"));
  assert.ok(result("reset-site-restore").shopOptOut && !result("reset-site-restore").dark);
  assert.ok(result("game-regular").level && result("game-separate").level && preserved("game-separate"));
  assert.equal(result("game-private").level, false);
  assert.equal(result("game-cleared").level, false);
  assert.ok(result("refuse-check").refused);
  assert.equal(result("refuse-then-clear").refused, false);
  assert.equal(result("lesson-no-change").played, false);
  assert.ok(result("lesson-restore").played && result("lesson-restore").protectedAgain);
  assert.ok(result("lesson-stays-open").played && result("lesson-stays-open").protectedAgain === false);
  for (const group of [index.coverage, index.actionStudies, index.scans, index.aggregates]) {
    assert.ok(!JSON.stringify(group).includes(checks.source));
  }
});

test("a less disruptive action, a check and its limits travel together, even on a missing study", async () => {
  const step = (goal: string) => invoke("privacy_steps", { goal });
  const action = (domain: string, action: string) => invoke("check_action", { domain, action });
  const controls = await invoke("browser_controls", {});
  const history = await step("shared_history");
  assert.match(history.first, /only.*entr/i);
  assert.match(history.check, /sync/i);
  assert.deepEqual(controls.guidance, [history, await step("site_reset"), await step("keep_opt_out"), await step("game_progress")]);
  const ads = await step("repeat_ads");
  assert.match(ads.first, /hide|block/i);
  assert.match(ads.check, /opt-out/);
  const retailer = await action("www.target.com", "shopping");
  assert.deepEqual(retailer.guidance, [ads]);
  assert.match(retailer.studies[0].practicalStep, /Digital Advertising Alliance/);
  assert.deepEqual((await invoke("fetch", { id: "shopping-target" })).guidance, [ads]);
  const form = await action("target.com", "form");
  assert.deepEqual(form.guidance, [await step("search_text")]);
  assert.doesNotMatch(JSON.stringify(form.guidance), /retailer|advertising alliance/i);
  assert.equal(form.typing.observedTransmissions, null);
  const game = await action("no-study.example.org", "game");
  assert.equal(game.studyCoverage, "missing");
  assert.deepEqual(game.studies, []);
  assert.deepEqual(game.guidance, [await step("game_progress")]);
  assert.match(game.guidance[0].risk, /progress/i);
  assert.doesNotMatch(JSON.stringify(game), /no-study|pbskids|ScorecardResearch/i);
  assert.equal((await invoke("lookup", { domain: "no-study.example.org" })).guidance, undefined);
  const choice = await step("cookie_choice");
  assert.match(choice.check, /reopen/i);
  for (const [domain, supported] of [["bbc.com", true], ["unknown.example.org", false]] as const) {
    const comparison = await invoke("compare", { domain, condition: "consent" });
    assert.equal(comparison.supported, supported);
    assert.deepEqual(comparison.guidance, [choice]);
  }
  const share = await step("share_logs");
  assert.match(share.risk, /sanitized/i);
  assert.match(share.first, /local|on your device/i);
  assert.match((await step("app_or_web")).risk, /cannot stop|does not stop/i);
  assert.match((await step("location")).check, /alert/i);
});

test("corrections survive lookup and follow the right site without promoting documentation to measurements", async () => {
  const pbs = await invoke("lookup", { domain: "www.pbskids.org" });
  const correction = (await invoke("fetch", { id: "games-pbskids" })).metadata.sourceUpdate;
  assert.deepEqual(pbs.sourceUpdates, [correction]);
  for (const answer of [await invoke("fetch", { id: pbs.baseline.id }),
    await invoke("check_action", { domain: "pbskids.org", action: "game" })]) {
    assert.deepEqual(answer.sourceUpdates, [correction]);
    assert.equal(answer.guidance[0].goal, "game_progress");
  }
  for (const domain of ["other.pbskids.org", "pbskids.org.example.org", "pbs.org"]) {
    const other = await invoke("lookup", { domain });
    assert.ok(!other.sourceUpdates && !other.guidance);
  }
  for (const [domain, action, goal] of [["khanacademy.org", "video", "broken_page"],
    ["instagram.com", "shopping", "repeat_ads"], ["weather.gov", "visit", "location"],
    ["tiktok.com", "video", "app_or_web"]]) {
    const result = await invoke("check_action", { domain, action });
    assert.equal(result.studyCoverage, "context");
    assert.ok(result.studies.every((s: { measured: string | null }) => s.measured === null));
    assert.deepEqual(result.guidance, [await invoke("privacy_steps", { goal })]);
    const lookup = await invoke("lookup", { domain });
    assert.ok(lookup.guidance.some((g: { goal: string }) => g.goal === goal));
  }
  assert.equal((await invoke("check_action", { domain: "clevelandclinic.org", action: "article" })).studyCoverage, "missing");
});

test("browser controls reconstruct both rounds without attributing a visit to another website", async () => {
  const result = await invoke("browser_controls", {});
  const { study, profilesWithOutcome } = result;
  assert.equal(study.domain, "sitebehavior.org");
  assert.equal(study.id, "reading-history");
  assert.match(study.limit, /synthetic cookie/i);
  assert.match(study.practicalStep, /history separately/);
  assert.match(study.practicalStep, /cookies and other site data can also clear local storage/);
  assert.equal((await invoke("search", { query: "private browsing browser history" })).results[0].id, study.id);
  assert.equal(readPublicTool("browser_controls", { domain: "example.org" }).data, undefined);
  assert.deepEqual((await invoke("fetch", { id: study.id })).metadata, study);
  assert.deepEqual((await invoke("check_action", { domain: study.domain, action: "article" })).studies, [study]);
  assert.ok(readPublicTool("check_action", { domain: "absent.example", action: "form" }).error);
  for (const domain of ["wikipedia.org", "example.org", "target.com", "absent.example.org"]) {
    for (const action of ["article", "form"]) {
      const response = await invoke("check_action", { domain, action });
      assert.ok(response.studies.every((s: { domain: string }) => s.domain === domain));
      assert.doesNotMatch(JSON.stringify(response), /reading-history|typing-lab/);
    }
  }
  const { confirmation, pilot } = readerStudy;
  assert.equal(confirmation.captureSha256, createHash("sha256").update(readFileSync("research/reader-actions/capture.mjs")).digest("hex"));
  assert.equal(confirmation.protocol, "reader-actions/2");
  assert.equal(confirmation.rows.length, 8);
  assert.equal(profilesWithOutcome.length, 4);
  assert.deepEqual(new Set(profilesWithOutcome.map((a: { arm: string }) => a.arm)), new Set(confirmation.rows.map(r => r.arm)));
  for (const [i, r] of confirmation.rows.entries()) {
    assert.equal(r.gap, null);
    assert.deepEqual(r.documentStatus, [200, 200]);
    assert.ok(r.matchedAndScrolled && r.changedPreference && r.secondPageInHistory);
    assert.equal(r.omittedResources, 2);
    assert.ok(r.hostPortOnly > 0 && !r.hostWithPath);
    assert.equal(r.historyTitle, r.historyUrl);
    assert.equal(r.arm, confirmation.rows[7-i].arm);
    const clearing = r.arm.startsWith("cookies-");
    assert.equal(r.syntheticControl, clearing ? true : null);
    assert.equal(r.emptyAfter, clearing ? true : null);
    assert.equal(r.cookiesBefore, clearing ? false : null);
    for (const key of ["arm", "guide", "preferenceOnNextPage", "historyTitle", "historyUrl"] as const) {
      assert.equal(r[key], pilot.rows[i][key]);
    }
    assert.equal(pilot.rows[i].syntheticControl, null);
  }
  for (const row of profilesWithOutcome) {
    const rows = confirmation.rows.filter(r => r.arm === row.arm);
    assert.deepEqual(rows.map(r => r.guide), ["privacy", "methodology"]);
    assert.equal(row.trials, rows.length);
    assert.equal(row.themeKept, rows.filter(r => r.preferenceOnNextPage).length);
    assert.equal(row.firstPageInHistory, rows.filter(r => r.historyTitle && r.historyUrl).length);
    assert.equal(row.proxySawHost, rows.filter(r => r.hostPortOnly > 0).length);
  }
});

test("a short typing window is separate from the page load and the skipped baseline probes", async () => {
  const check = await invoke("check_action", { domain: "sitebehavior.org", action: "form" });
  assert.equal(check.typing, undefined);
  assert.equal(check.studies.length, 1);
  assert.equal(check.studies[0].id, "typing-lab");
  assert.equal(readerStudy.input.rows.length, 6);
  assert.deepEqual(readerStudy.input.rows.map(r => r.loadRequests), [16, 28, 29, 29, 28, 16]);
  for (const [i, row] of readerStudy.input.rows.entries()) {
    assert.ok(row.verified && row.documentStatus === 200 && row.gap === null);
    assert.equal(row.load2xx, row.loadRequests);
    assert.equal(row.pending + row.failed + row.actionRequests + row.action2xx, 0);
    assert.equal(check.studies[0].rows.includes("/input/rows/" + i), row.activity.endsWith("typing"));
  }
  assert.doesNotMatch(JSON.stringify(readerStudy), /https?:|127\.0\.0\.1|waterproofbackpacks|examplefieldcontent|reader-control|sbl-theme/i);
  const consent = await invoke("check_action", { domain: "mozilla.org", action: "consent" });
  assert.deepEqual(consent.studies.map((s: { id: string }) => s.id), ["saved-mozilla", "withdraw-mozilla"]);
  assert.equal(consent.comparison.supported, false);
  assert.equal(consent.studies[1].measured, "2026-12-20");
  assert.equal(consent.studies[1].reviewed, "2026-12-29");
  assert.equal((await invoke("check_action", { domain: "bbc.com", action: "consent" })).studies[0].reviewed, "2026-12-28");
  const { metadata } = await invoke("fetch", { id: "games-pbskids" });
  assert.match(metadata.sourceUpdate.note, /removal of ScorecardResearch from PBS Kids/);
  assert.equal(metadata.measured, null);
  assert.match((await invoke("fetch", { id: "shopping-target" })).metadata.practicalStep, /recheck the opt-out/);
});

test("a named retailer keeps its own evidence gaps and the new guidance is searchable", async () => {
  const search = async (query: string) => (await invoke("search", { query })).results;
  const typed = await search("Target typing before submission");
  assert.equal(typed[0].id, (await invoke("lookup", { domain: "target.com" })).baseline.id);
  for (const { id } of typed) assert.equal((await invoke("fetch", { id })).metadata.domain, "target.com");
  assert.equal((await search("target opt-out cookies"))[0].id, "shopping-target");
  assert.equal((await search("dark mode"))[0].id, "reading-history");
  assert.equal((await search("ScorecardResearch removal"))[0].id, "games-pbskids");
  assert.deepEqual(await search("uncovered.example.org Target typing before submission"), []);
  assert.ok(!(await search("Do advertisers target ads based on browsing?")).every(
    (item: { title: string }) => item.title.startsWith("target.com")));
});

test("a missing consent arm is not a zero, and a saved refusal is not an accept/reject pair", async () => {
  assert.equal(choiceResult(5, 0, 0).rejectMinusAccept, 0);
  assert.equal(choiceResult(5, null, 0).rejectMinusAccept, null);
  assert.throws(() => choiceResult(1, -1, null));
  for (const [domain, difference] of [["bbc.com", -32], ["theguardian.com", -40], ["cnn.com", null],
    ["youtube.com", -2], ["nytimes.com", null], ["amazon.com", null], ["mozilla.org", null], ["nasa.gov", null]] as const) {
    const result = await invoke("compare", { domain, condition: "consent" });
    const action = await invoke("check_action", { domain, action: "consent" });
    assert.equal(result.supported, difference !== null);
    assert.equal(result.supported, action.comparison.supported);
    assert.deepEqual(result.studies, action.studies);
    if (difference === null) assert.ok(!result.counts && result.reason);
    else {
      assert.equal(result.counts.rejectMinusAccept, difference);
      assert.equal(result.counts.savedStateVerified, false);
    }
  }
  const signal = await invoke("compare", { domain: "mozilla.org", condition: "gpc" });
  assert.equal(signal.studies[0].id, "signals-mozilla");
  assert.ok(signal.variant.gpc.evidence.length);
  for (const [domain, status] of [["khanacademy.org", "partial"], ["apnews.com", "untested"]]) {
    const archived = await invoke("compare", { domain, condition: "consent" });
    assert.equal(archived.supported, false);
    assert.equal(archived.studies[0].coverage, status);
    assert.equal(archived.studies[0].kind, "lab");
  }
  assert.deepEqual((await invoke("compare", { domain: "webmd.com", condition: "consent" })).studies, []);
  assert.equal(studies.find(s => s.id === "choices-youtube.com")?.choices?.afterRejectAndReload, 0);
});

test("archive counts reproduce original request rows and never extend the baseline denominator", async () => {
  const index = agentIndex();
  const summary = index.coverage.activities.archive;
  assert.equal(summary.attempted, summary.recorded + summary.partial + summary.withheld);
  assert.equal(index.archivedVisits.length, summary.attempted);
  assert.equal(new Set(summary.domains).size, summary.additionalSites);
  assert.ok(summary.additionalSites > 60 && summary.withheld > 0 && summary.partial > 0);
  assert.equal(index.coverage.baselines, publications.length);
  for (const visit of index.archivedVisits) {
    const { domain, id, sha256, measured, rows, status, thirdPartyRequests, thirdParty2xx, destinations } = visit;
    const bytes = readFileSync("public/reports/" + id + ".json");
    assert.equal(createHash("sha256").update(bytes).digest("hex"), sha256);
    const source = JSON.parse(bytes.toString());
    assert.equal(measured, source.baseline.conditions.scannedAt);
    for (const row of rows) resolveRow(source, row);
    const doc = await invoke("fetch", { id });
    assert.deepEqual(doc.metadata, visit);
    const entry = await invoke("lookup", { domain });
    if (!entry.baseline) assert.deepEqual(entry.historicalVisit, visit);
    if (status === "failed" || status === "different-scope") {
      assert.deepEqual([thirdPartyRequests, thirdParty2xx, destinations], [null, null, []]);
      assert.ok(!summary.domains.includes(domain));
      continue;
    }
    assert.equal(summary.domains.includes(domain), !entry.baseline);
    const attempts: NetworkRequestRecord[] = source.baseline.requests.filter((r: NetworkRequestRecord) => r.thirdParty);
    const responses = attempts.filter(r => r.status && Math.floor(r.status / 100) === 2 && !r.blockedByShields && r.method !== "OPTIONS");
    const expected = (n: number) => n === 0 && status === "partial" ? null : n;
    assert.deepEqual([thirdPartyRequests, thirdParty2xx], [expected(attempts.length), expected(responses.length)]);
    for (const d of destinations) {
      const request = resolveRow(source, d.pointer) as NetworkRequestRecord;
      assert.ok(responses.includes(request));
      assert.equal(d.label, request.tracker?.entity + " · " + request.tracker?.domain);
    }
  }
});

test("every finding points into the cited report and the signal comes from the selected visit", async () => {
  for (const p of publications) {
    const report: ScanReportV3 = JSON.parse(readFileSync("public/v3/reports/" + p.id + ".json", "utf8"));
    const { metadata } = await invoke("fetch", { id: p.id });
    assert.equal(metadata.source, sourceUrl(p));
    assert.deepEqual(metadata.findings.map((f: { answer: string }) => f.answer), [p.summary, ...p.questions.map(q => q.answer)]);
    for (const f of metadata.findings) {
      assert.ok(f.rows.length);
      for (const row of f.rows) {
        assert.match(row, /^\/leadArm\//);
        resolveRow(report, row);
      }
    }
    for (const row of metadata.coverageRows) resolveRow(report, row);
    for (const condition of ["gpc", "blocking"]) {
      const result = await invoke("compare", { domain: p.domain, condition });
      const index = report.comparisonArms.findIndex(a => condition === "gpc" ? a.conditions.gpcEnabled :
        a.conditions.shieldsMode === "standard" && !a.conditions.gpcEnabled);
      for (const row of result.evidence) resolveRow(report, row);
      if (index < 0) {
        assert.equal(result.supported, false);
        assert.equal(result.variant, undefined);
        continue;
      }
      assert.equal(result.source.source, sourceUrl(p));
      assert.equal(result.baseline.path, "/leadArm");
      assert.equal(result.variant.path, "/comparisonArms/" + index);
      const arm = report.comparisonArms[index];
      const gpc = result.variant.gpc;
      assert.equal(gpc.requested, arm.conditions.gpcEnabled);
      assert.equal(gpc.page, arm.gpcPageReadback ?? null);
      assert.equal(gpc.recordedRequests, arm.network.length);
      assert.equal(gpc.headerRows, arm.network.filter(r => r.requestHeaders?.secGpc === "1").length);
      assert.ok(gpc.evidence.every((row: string) => row.startsWith(result.variant.path + "/") && result.evidence.includes(row)));
      if (gpc.headerRows) assert.ok(gpc.evidence.some((row: string) =>
        row.endsWith("/requestHeaders/secGpc") && resolveRow(report, row) === "1"));
      if (typeof arm.gpcPageReadback === "boolean") assert.ok(gpc.evidence.includes(result.variant.path + "/gpcPageReadback"));
      const deltas = report.comparisons.filter(c => c.baselineArmId === report.leadArm.armId && c.variantArmId === arm.armId);
      assert.equal(Boolean(result.variant.comparisonRow), deltas.length === 1);
      if (result.variant.comparisonRow) {
        const delta = resolveRow(report, result.variant.comparisonRow) as ScanReportV3["comparisons"][number];
        assert.equal(delta.variantArmId, arm.armId);
        assert.equal(delta.baselineArmId, report.leadArm.armId);
      }
      if (result.variant.localPreflight) {
        const row = resolveRow(report, result.variant.localPreflight) as ScanReportV3["leadArm"]["network"][number];
        assert.equal(row.method, "OPTIONS");
        assert.equal(row.initiator?.type, "preflight");
        assert.ok(result.evidence.includes(result.variant.localPreflight));
        assert.equal(result.supported, false);
      }
      if (result.supported) for (const visit of [result.baseline, result.variant]) {
        const original = resolveRow(report, visit.path) as ScanReportV3["leadArm"];
        assert.equal(visit.analyticsComplete, true);
        assert.equal(visit.sameSiteRequests, original.beacons.reduce((n, b) => n + (b.firstPartyEndpoint ? b.requests : 0), 0));
      }
    }
  }
});

test("coverage and aggregates count every approved baseline once, including unknowns, independently of search", async () => {
  const index = agentIndex();
  const coverage = await invoke("coverage", {});
  assert.deepEqual(coverage, index.coverage);
  const noArguments = await post({ jsonrpc: "2.0", method: "tools/call", params: { name: "coverage" }, id: 1 });
  assert.deepEqual((await noArguments.json()).result.structuredContent, coverage);
  assert.deepEqual(coverage.sites.map((s: { id: string }) => s.id), publications.map(p => p.id));
  assert.deepEqual(coverage.reviews.flatMap((r: { ids: string[] }) => r.ids), index.questions.map(q => q.id));
  assert.equal(coverage.distinctSites, new Set(publications.map(p => p.domain)).size);
  assert.equal(coverage.manifestSha256, manifestDigest);
  assert.ok(publicEdition().publications.every(p => !("observations" in p)));
  const originals = publications.map(p => JSON.parse(readFileSync("public/v3/reports/" + p.id + ".json", "utf8")) as ScanReportV3);
  const studies = publications.map(p => readAgentReport(p.id)!);
  for (const [i, p] of publications.entries()) {
    const { entry } = studies[i];
    const lookup = await invoke("lookup", { domain: p.domain });
    assert.deepEqual(lookup.baseline.checks, entry.coverage);
    assert.deepEqual(lookup.baseline.typing, entry.typing);
    for (const [family, check] of Object.entries(entry.coverage)) {
      const status: string = coverage.sites[i].checks[family];
      assert.equal(status === "eligible", check.eligible);
      if (check.status !== "complete") assert.equal(status, check.status);
    }
    for (const row of coverage.evidence) resolveRow(originals[i], row);
  }
  for (const metric of metrics) {
    const result = await invoke("aggregate", { metric });
    const chart = index.aggregates[metric];
    assert.equal(resolveRow(index, result.indexRows), chart);
    assert.deepEqual(result.totals, chart.totals);
    assert.equal(result.manifestSha256, manifestDigest);
    assert.equal(result.baselines, publications.length);
    assert.equal(result.sites.length, publications.length);
    const { supported, withheld, missing, eligible, ineligible, positive, measuredZero, lowerBound, unknown } = result.totals;
    if (supported !== undefined) assert.equal(supported + withheld + missing, publications.length);
    else {
      assert.equal(eligible + ineligible, publications.length);
      assert.equal(positive + measuredZero + lowerBound + unknown, publications.length);
    }
    for (const [i, p] of publications.entries()) {
      const row = result.sites[i], report = originals[i], { entry, findings } = studies[i];
      const visit = JSON.parse(findings).visits[0], arm = report.leadArm;
      if (metric === "network") {
        assert.deepEqual(row.gapRows, coverage.sites[i].gapRows ?? []);
        for (const pointer of row.gapRows) {
          resolveRow(report, pointer);
          assert.ok(index.scans[i].coverageRows.includes(pointer));
        }
        if (row.visitGaps.includes("document-changed") || row.visitGaps.includes("document-unverified")) {
          assert.ok(row.gapRows.includes("/leadArm/gpcPageReadbackReason"));
        }
        if (row.visitGaps.includes("scroll")) arm.phases.forEach((phase, j) => {
          if (phase.name === "scroll-interaction" && phase.status !== "completed") {
            assert.ok(row.gapRows.includes("/leadArm/phases/" + j));
          }
        });
      }
      assert.equal(row.domain, p.domain);
      assert.equal(row.source, sourceUrl(p));
      assert.equal(row.measured, entry.scannedAt);
      assert.equal(chart.sites[i].result, row.result);
      assert.equal(resolveRow(index, chart.sites[i].citation), index.scans[i]);
      for (const pointer of result.evidence) resolveRow(report, pointer);
      if (metric === "gpc" || metric === "blocking" || metric === "history") {
        assert.equal(row.result, coverage.sites[i][metric]);
        if (metric === "history") {
          assert.equal(row.result, !p.earlier ? "missing" : p.earlier.comparable ? "supported" : "withheld");
          if (p.earlier) assert.equal(row.earlier, sourceUrl(p.earlier));
        } else {
          const item = JSON.parse(findings).comparisons.find((c: { visit: number }) => {
            const v = report.comparisonArms[c.visit - 2];
            return metric === "gpc" ? v.conditions.gpcEnabled : v.conditions.shieldsMode === "standard";
          });
          assert.equal(row.result, !item ? "missing" : item.comparable && item.answer !== null ? "supported" : "withheld");
          if (item) assert.equal(row.variant, "/comparisonArms/" + (item.visit - 2));
          if (row.result !== "supported") assert.ok(!("variantCount" in row));
        }
        continue;
      }
      assert.equal(coverage.sites[i].completeCounts.includes(metric), row.eligible);
      const hosts = new Set(arm.network.filter(r => r.thirdParty && !r.shields.blocked && !r.fromServiceWorker &&
        r.method !== "OPTIONS" && r.status !== null && r.status >= 200 && r.status < 300).map(r => r.domain));
      const expected = {
        typing: [entry.coverage.keystrokes.eligible, entry.typing.observedTransmissions],
        network: [visit.networkComplete, entry.network?.recordedRequests ?? null],
        outside_hosts: [visit.networkComplete, entry.network && (hosts.size || visit.networkComplete) ? hosts.size : null],
        same_site_analytics: [visit.analytics.complete, visit.analytics.sameSiteRequests],
        tracking: [visit.trackingComplete, visit.tracked], cookies: [visit.cookiesComplete, visit.cookies]
      }[metric];
      assert.deepEqual([row.eligible, row.count], expected);
      if (!row.eligible) assert.notEqual(row.count, 0);
      if (row.example) resolveRow(report, row.example);
      for (const pointer of row.examples ?? []) resolveRow(report, pointer);
    }
  }
});

test("partial positives, skipped and missing tests never manufacture a negative result", () => {
  const visits = [0, 3, 2, 0, null].map((count, i) => {
    const p = structuredClone(publications[0]);
    p.observations.checks.keystrokes = { status: i < 2 ? "complete" : i === 4 ? "skipped" : "partial",
      eligible: i < 2, gaps: i < 2 ? [] : ["input"] };
    p.observations.typing = { fieldsTyped: i === 4 ? 0 : 1, observedTransmissions: count };
    return p;
  });
  const result = summarize(visits, "typing");
  assert.deepEqual(result.totals, { eligible: 2, ineligible: 3,
    probeStatus: { complete: 2, partial: 2, skipped: 1, unavailable: 0 },
    positive: 1, measuredZero: 1, lowerBound: 1, unknown: 2 });
  assert.deepEqual(result.results.map(r => r.result), ["measuredZero", "positive", "lowerBound", "unknown", "unknown"]);
  visits[0].earlier = null;
  visits[0].comparisons = [];
  for (const metric of ["gpc", "blocking", "history"] as const) {
    assert.deepEqual(summarize([visits[0]], metric).totals, { supported: 0, withheld: 0, missing: 1 });
  }
});

test("discovery distinguishes included guides from current guide lookups", async () => {
  const legacy = await post({ jsonrpc: "2.0", id: 0, method: "initialize",
    params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } } });
  const discovery = await post(modern("server/discover"), { ...protocol, "Mcp-Method": "server/discover" });
  for (const response of [legacy, discovery]) {
    const { result } = await response.json();
    assert.equal(result.instructions, catalog.instructions);
    assert.match(result.instructions, /current source.*fetch.*guide-ad-choices.*guide-history-entry/i);
    assert.match(result.instructions, /website-privacy skill.*review date/i);
    assert.match(result.instructions, /privacy_steps.*other guide/i);
    assert.match(result.instructions, /lookup.*form studies.*baseline/i);
    assert.match(result.instructions, /before giving removal steps.*group.*unclear/i);
  }
  const guide = await invoke("privacy_steps", { goal: "shared_history" });
  assert.match(guide.answer, /sync first.*stop if only a group.*remove only the matching entry/i);
});

test("modern discovery, immediate calls and legacy negotiation are stateless", async () => {
  for (const protocolVersion of ["2025-11-25", "2025-06-18", "2025-03-26"]) {
    const response = await post({ jsonrpc: "2.0", id: 0, method: "initialize",
      params: { protocolVersion, capabilities: {}, clientInfo: { name: "test", version: "1" } } });
    const { result } = await response.json();
    assert.equal(result.protocolVersion, protocolVersion);
    assert.deepEqual(result.capabilities, { tools: { listChanged: false } });
    assert.ok(!response.headers.has("mcp-session-id"));
  }
  assert.equal((await post({ jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);
  for (const method of ["server/discover", "tools/list", "ping"]) {
    const response = await post(modern(method), { ...protocol, "Mcp-Method": method });
    const { result, id } = await response.json();
    assert.equal(id, 0);
    assert.equal(result.resultType, "complete");
    assert.equal(result._meta["io.modelcontextprotocol/serverInfo"].name, "site-behavior-lab");
    if (method === "server/discover") assert.ok(result.supportedVersions.includes(version));
    if (method === "tools/list") assert.deepEqual(result.tools, tools);
  }
  const rpc = call("search", { query: "mozilla.org" });
  const req = { ...rpc, params: { ...rpc.params, _meta } };
  const headers = { ...protocol, "Mcp-Method": rpc.method, "Mcp-Name": "search" };
  for (const name of ["search", "=?base64?c2VhcmNo?="]) {
    const { result } = await (await post(req, { ...headers, "Mcp-Name": name })).json();
    assert.equal(result.resultType, "complete");
    assert.ok(result.structuredContent.results.length >= 3);
  }
  for (const mismatch of [{}, protocol, { ...headers, "Mcp-Name": "fetch" }, { ...headers, "Mcp-Method": "ping" }]) {
    const response = await post(req, mismatch);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, -32020);
  }
  assert.equal((await (await post(rpc, headers)).json()).error.code, -32602);
  const unsupported = await post(rpc, { "Mcp-Protocol-Version": "2001-02-03" });
  assert.equal((await unsupported.json()).error.code, -32022);
  assert.equal((await post(modern("nope"), { ...protocol, "Mcp-Method": "nope" })).status, 404);
});

test("only bounded JSON-RPC is accepted and browser origins are checked before tool dispatch", async () => {
  for (const suffix of ["?file=x", "/private", "/api/v3/scan"]) {
    assert.equal((await publicMcp(new Request(endpoint + suffix))).status, 404);
  }
  const rpc = call("search", { query: "cdc.gov" });
  for (const origin of ["null", "http://localhost", "https://sitebehavior.org.example.com"]) {
    const blocked = await post(rpc, { origin });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.headers.get("access-control-allow-origin"), null);
  }
  const origin = "https://sitebehavior.org";
  const preflight = await publicMcp(new Request(endpoint, { method: "OPTIONS", headers: { origin } }));
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), origin);
  assert.equal(preflight.headers.has("access-control-allow-credentials"), false);
  assert.equal((await publicMcp(new Request(endpoint))).status, 405);
  assert.equal((await post("x".repeat(16_385))).status, 413);
  assert.equal((await post(rpc, { "content-type": "text/plain" })).status, 415);
  assert.equal((await post(rpc, { accept: "text/html" })).status, 406);
  for (const body of ["{", '{"id":1,"id":2}', [rpc], { ...rpc, id: null }, { ...rpc, result: {} }]) {
    assert.equal((await post(body)).status, 400);
  }
});

test("provider search reaches late responses, reports truncation and keeps punctuation inside the domain scope", async () => {
  const matches = await invoke("search", { query: "DoubleVerify" });
  // Independently derive the expected rows from this edition's evidence.
  // A refresh can rotate sites and change the order of requests.
  const expected = new Map<string, string>();
  for (const item of publications) {
    const report: ScanReportV3 = JSON.parse(readFileSync("public/v3/reports/" + item.id + ".json", "utf8"));
    const index = report.leadArm.network.findIndex(r => /(^|\.)doubleverify\.com$/.test(r.domain) &&
      r.thirdParty && r.method !== "OPTIONS" && !r.shields.blocked && !r.fromServiceWorker &&
      r.status !== null && r.status >= 200 && r.status < 300);
    if (index >= 0) expected.set(item.domain, "/leadArm/network/" + index);
  }
  assert.ok(expected.size > 0 && expected.size <= 10, "choose a provider that fits one search page");
  assert.equal(matches.total, expected.size);
  assert.match(matches.scope, /outside 2xx/);
  const found = [];
  let beyondExamples = false;
  for (const entry of matches.results) {
    const doc = await invoke("fetch", { id: entry.id });
    found.push(doc.metadata.domain);
    const row = doc.metadata.destinations.find((d: { label: string }) => d.label.includes("DoubleVerify"));
    assert.ok(row && doc.text.includes(row.pointer));
    assert.match(row.pointer, /^\/leadArm\/network\/\d+$/);
    assert.equal(row.pointer, expected.get(doc.metadata.domain));
    if (!doc.metadata.examples.some((e: { fact: string }) => e.fact.includes("DoubleVerify"))) beyondExamples = true;
  }
  assert.ok(beyondExamples, "search must find a provider outside the short example list");
  assert.deepEqual(found.sort(), [...expected.keys()].sort());
  const broad = await invoke("search", { query: "cookies" });
  assert.equal(broad.results.length, 10);
  assert.ok(broad.total > broad.results.length);
  for (const query of ["Does ‘cdc.gov’ use Google Analytics?", "U.S. sites. cdc.gov: cookies vs. signals?",
    "What about cdc.gov’s cookies? Also, GPC."]) {
    const { results } = await invoke("search", { query });
    assert.ok(results.length > 0, query);
    for (const ref of results) assert.equal((await invoke("fetch", { id: ref.id })).metadata.domain, "cdc.gov");
  }
});

test("a shared history guide checks both deletion boundaries before recommending removal", async () => {
  const guide = await invoke("privacy_steps", { goal: "shared_history" });
  for (const text of [guide.answer, guide.first]) {
    assert.match(text, /sync.*other devices.*stop.*date and time.*stop.*group.*only.*(visit|entry)/i);
    assert.doesNotMatch(text.split(/group/i)[0], /delete (the|that|this|your)|remove (the|that|this|your)/i);
  }
  assert.match(guide.answer, /leave cookies.*other visits.*search history again.*recently closed/i);
  assert.match(guide.checklist.join(" "), /sync.*only.*group.*delete.*cookies.*other visits/i);
  assert.match(guide.finish.no, /stop/i);
  const doc = await invoke("fetch", { id: guide.id });
  assert.equal(doc.answer, guide.answer);
  const ad = await invoke("privacy_steps", { goal: "repeat_ads" });
  assert.doesNotMatch(ad.answer + ad.first, /(remove|delete) (only )?(a |your )?(history|visit)/i);
});

test("a saved game may be local even when it reopens successfully", async () => {
  const guide = await invoke("privacy_steps", { goal: "game_progress" });
  assert.match(guide.answer, /^Do not clear site data.*only.*browser/i);
  assert.match(guide.answer, /keep.*profile.*export.*backup.*reopen.*(prove|show).*clear/i);
  assert.match(guide.first, /existing save/i);
  assert.match(guide.check, /backup.*restore.*overwriting/i);
  assert.match(guide.finish.question, /recover|backup/i);
  assert.match(guide.finish.no, /original profile.*(avoid|do not) clear/i);
  assert.ok(guide.sources.some((s: {url: string}) => s.url.includes("/answer/2392709")));
  const lookup = await invoke("check_action", { domain: "unknown.example.org", action: "game" });
  assert.equal(lookup.studyCoverage, "missing");
  assert.deepEqual(lookup.guidance, [guide]);
});

test("a general typing question finds completed examples without changing a site's coverage", async () => {
  const title = "Leaky Forms: A Study of Email and Password Exfiltration Before Form Submission";
  const paper = studies.filter(s => s.source === "https://www.usenix.org/system/files/sec22-senol.pdf");
  assert.ok(paper.length);
  for (const query of ["Leaky Forms", "keystroke transmission", "typing", "forms"]) {
    const { results } = await invoke("search", { query });
    assert.ok(paper.every(s => results.some((r: { id: string }) => r.id === s.id)), query);
  }
  for (const s of paper) {
    const doc = await invoke("fetch", { id: s.id });
    assert.equal(doc.metadata.sourceTitle, title);
    assert.ok(doc.text.includes(title) && doc.text.includes(s.locator));
    assert.equal(doc.measured, null);
    assert.match(doc.metadata.sourceScope, /individual characters.*crawl location/i);
    assert.equal(doc.metadata.reviewed, "2026-12-29");
    assert.ok(doc.text.includes(doc.metadata.sourceScope));
    assert.match(doc.metadata.finding, /hash.*before submission/i);
    const study = await invoke("check_action", { domain: s.domain, action: "form" });
    assert.equal(study.studies.find((r: { id: string }) => r.id === s.id).sourceTitle, title);
  }
  const passwords = await invoke("search", { query: "password" });
  assert.ok(!passwords.results.some((r: { id: string }) => paper.some(s => s.id === r.id)));
  const totals = await invoke("aggregate", { metric: "typing" });
  assert.match(totals.definition, /baseline.*separate.*form/i);
  assert.ok(totals.sites.every((r: { domain: string }) => publications.some(p => p.domain === r.domain)));
  assert.equal(totals.sites.length, publications.length);
  assert.doesNotMatch(JSON.stringify(totals), /sec22-senol|typing-lab|field-theverge/);
  for (const query of ["target.com keystroke transmission", "Target typing", "unknown.example.org Leaky Forms"]) {
    assert.doesNotMatch(JSON.stringify((await invoke("search", { query })).results), /field-|typing-lab/);
  }
  assert.match((await invoke("check_action", { domain: "target.com", action: "form" })).answer, /skipped.*unknown/);
});

test("cookie evidence distinguishes the measured conditions from the effect of clicking", async () => {
  for (const s of studies.filter(s => s.choices)) {
    const record = await invoke("fetch", { id: s.id });
    assert.match(record.answer, /separate.*(conditions|profiles).*cannot show.*(caused|worked)/i);
    assert.doesNotMatch(record.answer, /%|effective at|reduced tracking/i);
    assert.ok(record.answer.includes(s.finding));
    assert.ok(record.answer.includes(s.locator));
  }
});

test("the one-visit check accepts another visit with the same title", async () => {
  const h = await invoke("privacy_steps", { goal: "shared_history" });
  assert.match(h.finish.question, /date and time.*other visits/i);
  assert.doesNotMatch(h.finish.question, /title.*gone/i);
  assert.match(h.answer, /search history again.*date and time.*other visits.*recently closed/i);
  assert.match(h.check, /date and time.*other visits/i);
  assert.match(catalog.instructions, /check history sync first/i);
});

test("a private window can contain the only save and a backup may be unverified", async () => {
  const g = await invoke("privacy_steps", { goal: "game_progress" });
  assert.match(g.risk, /private window.*keep.*open.*(export|backup)/i);
  assert.match(g.check, /separate profile.*without.*original/i);
  assert.match(g.finish.yes, /verified.*(settings|sign)/i);
  assert.match(g.finish.no, /do not clear/i);
  const a = await invoke("privacy_steps", { goal: "repeat_ads" });
  assert.match(a.answer, /hide the ad/i);
  assert.equal(a.answer.match(/screenshot/ig)?.length, 1);
});

test("typing keywords keep the scope visible and never promote email examples for other topics", async () => {
  const search = async (query: string) => invoke("search", { query });
  const paper = (r: { id: string }) => r.id.startsWith("field-");
  for (const query of ["password typing", "password forms", "RavenMart typing", "RavenMart keystroke transmission"]) {
    assert.ok(!(await search(query)).results.some(paper), query);
  }
  const general = await search("keystroke transmission");
  const matches = general.results.filter(paper);
  assert.ok(matches.length);
  for (const r of matches) assert.match(r.matchScope, /hash.*individual characters/i);
  const lab = general.results.find((r: { id: string }) => r.id === "typing-lab");
  assert.match(lab.matchScope, /short window/i);
  const target = (await invoke("lookup", { domain: "target.com" })).baseline;
  for (const query of ["Target typing", "target.com keystroke transmission"]) {
    const hit = await search(query);
    assert.equal(hit.results[0].id, target.id);
    assert.equal(hit.results[0].matchScope, undefined);
    assert.ok(!hit.results.some(paper));
  }
  for (const [query, goal] of [["history sync", "shared_history"], ["game progress", "game_progress"], ["ad opt out", "keep_opt_out"]]) {
    const { guidance, results } = await search(query);
    assert.equal(guidance[0].goal, goal);
    assert.ok(!results.some(paper));
  }
});

test("site typing gets a matching guide and does not invite unrelated changes", async () => {
  const steps = await invoke("privacy_steps", { goal: "search_text" });
  for (const query of ["Target keystrokes", "target.com keystroke transmission", "target.com typing"]) {
    const hit = await invoke("search", { query });
    assert.deepEqual(hit.guidance, [steps], query);
  }
  assert.match(steps.answer, /which box.*address bar.*website/i);
  assert.doesNotMatch(steps.answer, /turn off|switch off/i);
  for (const query of ["keystroke shortcut", "password forms", "RavenMart typing", "password typing"]) {
    const hit = await invoke("search", { query });
    assert.equal(hit.results.length, 0, query);
  }
  const opt = await invoke("privacy_steps", { goal: "keep_opt_out" });
  assert.match(opt.limit, /does not prove.*only.*leave.*alone/i);
  assert.doesNotMatch(opt.limit, /signal|blocking cookies/i);
  assert.match(opt.finish.yes, /stop/i);
});

test("short typing topics keep completed studies accessible across common wordings", async () => {
  for (const query of ["typing before Enter", "typing before submit", "typing into a form", "typing pre-submission",
    "keystrokes before submitting", "email typing", "typing data leakage", "forms that send data before submit"]) {
    const { results } = await invoke("search", { query });
    assert.ok(results.some((r: { id: string }) => r.id === "typing-lab"), query);
    assert.ok(results.some((r: { id: string }) => r.id.startsWith("field-")), query);
  }
  for (const [name, domain] of [["Business Insider", "businessinsider.com"], ["The Verge", "theverge.com"],
    ["Fox News", "foxnews.com"], ["Healthline", "healthline.com"], ["USA Today", "usatoday.com"]]) {
    const { results } = await invoke("search", { query: name + " keystrokes" });
    const record = results.find((r: { id: string }) => r.id === "field-" + domain);
    assert.ok(record, name);
    assert.match(record.matchScope, /hash.*individual characters/i);
    for (const hit of results) assert.equal((await invoke("fetch", { id: hit.id })).metadata.domain, domain);
  }
});

test("a named publication is distinct from its measured examples", async () => {
  const paper = studies.filter(s => s.sourceTitle?.startsWith("Leaky Forms:"));
  assert.equal(paper.length, 5);
  for (const query of [paper[0].sourceTitle!, "Leaky Forms", "Leaky Forms paper", "Leaky Forms 2022"]) {
    const { results, total } = await invoke("search", { query });
    assert.equal(total, paper.length, query);
    assert.deepEqual(results.map((r: { id: string }) => r.id).sort(), paper.map(s => s.id).sort());
    for (const result of results) assert.match(result.matchScope, /hash.*individual characters/i);
  }
  for (const query of ["typing leaks", "keystroke leak", "typing before pressing Enter", "typing without submitting",
    "form submission", "Has anyone tested keystrokes before submitting a form?", "sent while typing"]) {
    const { results, scope } = await invoke("search", { query });
    assert.match(scope, /span sites/i);
    assert.ok(results.some((r: { id: string }) => r.id === "typing-lab"), query);
    assert.ok(results.some((r: { id: string }) => r.id === "field-theverge.com"), query);
    for (const r of results) if (r.id.startsWith("field-")) assert.match(r.matchScope, /individual characters/i);
  }
  for (const query of ["password typing test", "RavenMart typing test", "RavenMart typing before submit",
    "forms of tracking", "typing password form leak", "target.com Leaky Forms", "unknown.example.org Leaky Forms"]) {
    const reply = await invoke("search", { query });
    assert.ok(!reply.results.some((r: { id: string }) => r.id.startsWith("field-")), query);
    assert.doesNotMatch(JSON.stringify(reply), /RavenMart/i);
  }
  const brand = await invoke("search", { query: "Verge keystrokes" });
  assert.ok(brand.results.some((r: { id: string }) => r.id === "field-theverge.com"));
  assert.ok(brand.results.every((r: { title: string }) => r.title.startsWith("theverge.com")));
});

test("publication searches allow the recorded author, venue and year without broadening the cited topic", async () => {
  const rows = studies.filter(s => s.sourceTitle?.startsWith("Leaky Forms:"));
  const ids = rows.map(s => s.id).sort();
  assert.equal(ids.length, 5);
  for (const query of ["Leaky Forms USENIX", "Leaky Forms Senol", "Leaky Forms USENIX Security 2022",
    "the Leaky Forms study", "Senol et al. Leaky Forms", "USENIX 2022 Leaky Forms", "Leaky Forms by Şenol",
    rows[0].sourceTitle + " (USENIX Security 2022)"]) {
    const hit = await invoke("search", { query });
    assert.equal(hit.total, ids.length, query);
    assert.deepEqual(hit.results.map((r: { id: string }) => r.id).sort(), ids, query);
    for (const row of hit.results) assert.match(row.matchScope, /individual characters/i);
  }
  const exact = await invoke("search", { query: "theverge.com Leaky Forms USENIX" });
  assert.deepEqual(exact.results.map((r: { id: string }) => r.id), ["field-theverge.com"]);
  for (const query of ["password before submission", "password before submit", "Leaky Forms 2024",
    "RavenMart Leaky Forms USENIX", "Leaky Forms password test", "Leaky Forms AI", "unknown.example.org Leaky Forms USENIX"]) {
    const hit = await invoke("search", { query });
    assert.ok(!hit.results.some((r: { id: string }) => ids.includes(r.id)), query);
    assert.match(hit.scope, /missing matches cannot establish absence/i);
  }
  const general = await invoke("search", { query: "typing on websites" });
  assert.ok(general.results.some((r: { id: string }) => r.id === "typing-lab"));
  assert.ok(general.results.some((r: { id: string }) => ids.includes(r.id)));
});

test("publication topic words keep email citations distinct from unsupported password evidence", async () => {
  const ids = studies.filter(s => s.sourceTitle?.startsWith("Leaky Forms:")).map(s => s.id).sort();
  for (const query of ["Leaky Forms email", "Leaky Forms email hashes", "Leaky Forms hashed email addresses",
    "USENIX Leaky Forms email", "Leaky Forms typing before submitting", "Leaky Forms pre-submission"]) {
    const hit = await invoke("search", { query });
    assert.deepEqual(hit.results.map((r: { id: string }) => r.id).sort(), ids, query);
    for (const row of hit.results) assert.match(row.matchScope, /hash.*individual characters/i);
  }
  for (const query of ["password before submitting", "passwords before submitting", "password submission",
    "passwords sent before I hit submit", "Leaky Forms email passwords", "Leaky Forms email 2024",
    "RavenMart Leaky Forms email", "unknown.example.org Leaky Forms email", "theverge.com password before submitting"]) {
    const hit = await invoke("search", { query });
    assert.ok(!hit.results.some((r: { id: string }) => ids.includes(r.id)), query);
    assert.match(hit.scope, /missing matches cannot establish absence/i);
  }
});

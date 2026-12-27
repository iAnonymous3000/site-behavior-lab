import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CASE_LIMIT, addStudy, encodeCase, preserveNotice } from "./v3/cases/casebook";
import { checkCopy } from "./v3/cases/snapshot";
import { claimChecks, historicalChecks, selectClaim, statusText } from "./v3/online/claim-check";
import { runSblCli } from "./v3/cli/index";
import { localProjection, options } from "./v3/cli/study";
import { privateService, referenceService } from "./v3/cli/private-mcp";
import { read } from "./v3/cli/read";
import { renderTsxComponent } from "./v3-test-render";
import { adsPromise, asCurrent, clean, declineCase, pixel, policyFile } from "./v3-online-fixtures";
import { visitWindows } from "./v3/online/visit-windows";
import { analyze } from "./v3/online/analysis";
import { openBundle, seal } from "./v3/online/evidence";
import { NINTH_VERSION, TENTH_VERSION } from "./v3/online/protocol";
import { blankVisit, type Case, type Visit } from "./v3/online/record";
import { schedule } from "./v3/online/schedule";

const statement = "We do not send page titles to Google Analytics.";
const expiry = "The _ga cookie expires within 30 days.";
const refusal = "We never send events to Google Analytics after you reject analytics cookies.";
const identity = "We do not use analytics data to identify you.";
const study = (quote: string) => policyFile("Website privacy notice\n\n" + quote, null, TENTH_VERSION);

function finish(file: Case) {
  // A change in only one of two trials triggers the protocol's additional
  // diagnostic pair. Preserve it without pooling it into the primary test.
  for (const p of schedule(file).slice(file.profiles.length)) {
    assert.ok(p.diagnostic);
    const v = clean(p.visits[0], p.variant);
    v.detail = blankVisit("entry", v.observed, true).detail;
    file.profiles.push({ variant: p.variant, round: p.round, visits: [v] });
  }
  return seal(file);
}

function field(v: Visit, site = "google-analytics.com") {
  const row = pixel(v, site);
  row.kind = "ga4";
  v.beacons.at(-1)!.format = "ga4";
  row.fields = ["page-title"];
  row.events = ["page_view"];
  row.wire = { ...v.observed.requests[0].wire! };
  return row;
}

test("one synonym retains the same DNT comparison, a different condition or negation does not", () => {
  const site = adsPromise.replace("the website", "the site");
  for (const text of [site, adsPromise]) {
    const f = study(text);
    assert.deepEqual(f.profiles.filter(p => p.round === 3).map(p => p.variant), ["default", "dnt"]);
    assert.equal(openBundle(JSON.stringify(seal(f))).evidence.discovery[1].visit.notice?.statements[0].quote, text);
  }
  for (const text of [site.replace("before", "after"), site.replace("won’t", "will"),
    site.replace("Example.org", "Other.org"), site.replace("Do Not Track", "Global Privacy Control")]) {
    const f = study(text);
    assert.equal(analyze(seal(f)).source.statements.length, 0);
    assert.equal(f.profiles.some(p => p.round === 3), false);
  }
  const old = policyFile(site, null, NINTH_VERSION);
  assert.equal(analyze(seal(old)).source.statements.length, 0);
  for (const text of [site, statement, expiry, identity, refusal, "Retired policy\n\n" + statement]) {
    const f = study(text);
    f.intent.version = NINTH_VERSION;
    assert.throws(() => seal(f), text);
  }
});

test("a fictional subject elsewhere in a notice rules out every attribution, including the optional signal pair", () => {
  const gap = "\n\nOther information.\n\nContents.\n\nContact us.\n\n";
  const subject = [adsPromise, statement, expiry, identity].join("\n\n");
  for (const disclaimer of [
    "This is a controlled public information page for a fictional service. All requests stay in the local test.",
    "This policy describes a hypothetical product.",
    "Privacy notice for an imaginary company",
    "This website represents a fictitious organization."
  ]) {
    for (const text of [subject + gap + disclaimer, disclaimer + gap + subject]) {
      const file = study(text);
      assert.equal(file.discovery[1].visit.notice?.scope?.reason, "example", disclaimer);
      assert.equal(file.profiles.some(p => p.round === 3), false);
      for (const p of file.profiles) field(p.visits[0]);
      const bundle = openBundle(JSON.stringify(finish(file)));
      const report = analyze(bundle);
      const checks = claimChecks(bundle, report);
      assert.equal(report.source.statements.length, 0);
      assert.equal(checks.length, 4);
      assert.ok(checks.every(c => c.test === "scope" && c.status === "inconclusive" && c.document.context.block));
      assert.ok(bundle.evidence.profiles.every(p => p.visits[0].observed.requests.some(r => r.fields.includes("page-title"))));
      assert.deepEqual(checkCopy(bundle, 2, "Website privacy notice\n\n" + text, checks).verified, []);
    }
  }
  const fiction = "Readers discuss a fictional character each month.";
  const ordinary = study(subject + gap + fiction);
  assert.equal(analyze(seal(ordinary)).source.statements.length, 4);
  const earlier = policyFile(adsPromise + gap + "This policy describes a hypothetical product.", null, NINTH_VERSION);
  assert.equal(earlier.discovery[1].visit.notice?.scope, undefined);
  assert.ok(earlier.profiles.some(p => p.round === 3));
  assert.doesNotThrow(() => openBundle(JSON.stringify(seal(earlier))));
});

test("source context vetoes a tempting statement even if a matching response exists", () => {
  for (const context of ["Fictional privacy notice", "Retired policy", "Our mobile app only", "Navigation",
    "Subject to our exceptions.", "For signed-in visitors", "Effective 2035-01-01", "Updated 2024-02-30",
    "Updated 2022-01-01\n\nUpdated 2023-04-07"]) {
    const file = study(context + "\n\nHeader\n\nOther text\n\nIntroduction\n\n" + statement);
    field(file.profiles[0].visits[0]);
    const report = analyze(finish(file));
    assert.equal(report.source.statements.length, 0, context);
    assert.equal(report.source.withheld[0]?.statement.quote, statement, context);
  }
  const paired = study("We do not use Google Analytics.\n\nWe use Google Analytics.");
  assert.equal(analyze(seal(paired)).source.statements.length, 0);
  assert.equal(analyze(seal(paired)).source.withheld.length, 2);
});

test("a time bound, matched parameter and named recipient require distinct evidence", () => {
  const file = study([expiry, statement, identity, refusal].join("\n\n"));
  const read = (kind: string) => analyze(finish(file)).source.statements.find(s => s.kind === kind)!;
  assert.equal(read("ga-refusal").interpretation?.status, "not-tested");
  assert.equal(read("identity-use").task, "Request records");
  assert.equal(read("ga-expiry").interpretation?.status, "inconclusive");
  const visit = file.profiles[0].visits[0];
  const snapshot = visit.observed.after!;
  snapshot.gaPresent = true;
  snapshot.ttl.ga = 30 * 86400 + 1;
  assert.equal(read("ga-expiry").interpretation?.status, "observed");
  snapshot.ttl.ga++;
  assert.equal(read("ga-expiry").interpretation?.status, "conditional-conflict");
  assert.equal(read("ga-field").interpretation?.status, "not-observed");
  const row = field(visit, "example.net");
  assert.equal(read("ga-field").interpretation?.status, "observed");
  row.destination = visit.recipients.at(-1)!.site = "google-analytics.com";
  assert.equal(read("ga-field").interpretation?.status, "conditional-conflict");
  row.fields = ["page-location"];
  assert.equal(read("ga-field").interpretation?.status, "not-observed");
  visit.incompleteNetwork = true;
  assert.equal(read("ga-field").interpretation?.status, "inconclusive");
});

test("confirm the saved refusal and locate any event in the correct window", () => {
  const f = asCurrent(declineCase());
  f.intent.version = TENTH_VERSION;
  f.discovery.push(study(refusal).discovery[1]);
  const after = f.profiles.filter(p => p.variant === "analytics-off").map(p => {
    const v = p.visits[0];
    const row = field(v);
    row.started = 6750;
    row.responded = 6900;
    v.recipients.at(-1)!.afterDecision = 1;
    v.recipients.at(-1)!.firstResponse = 6900;
    return row;
  });
  const inspect = () => {
    const bundle = seal(f);
    return historicalChecks(bundle, analyze(bundle))[0];
  };
  const result = inspect();
  assert.equal(result.status, "conditional-conflict");
  assert.equal(result.test, "choice");
  assert.deepEqual(result.measured.map(row => [row.yes, row.planned]), [[0, 2], [0, 2], [2, 2], [0, 2]]);
  assert.match(result.pointers[0], /\/visits\/0\/observed\/requests\/2$/);
  // Clocks are truncated to milliseconds. A tie cannot establish order.
  after[0].started = 6500;
  assert.equal(inspect().measured[2].yes, 1);
  assert.equal(inspect().status, "conditional-conflict");
  after[1].started = 6500;
  const tie = inspect();
  assert.equal(tie.status, "inconclusive");
  assert.equal(tie.measured[2].tested, 0);
  assert.equal(tie.measured[1].tested, 0);
  const analysis = analyze(seal(f));
  const windows = visitWindows(f, analysis.all).find(s => s.mode === "analytics-off" && s.step.role === "settings")!;
  assert.equal(windows.cells.find(c => c.window === "confirmed")!.inconclusive, 2);
  assert.match(windows.answer, /same millisecond/);
  assert.match(analysis.notes.find(n => n.key === "post")!.answer, /From confirmation to the end of the visit · Unknown/);
  for (const row of after) row.started = 6300;
  assert.equal(inspect().status, "not-observed");
  assert.equal(inspect().measured[1].yes, 2);
  for (const row of after) row.owner = "frame";
  assert.equal(inspect().measured[1].yes, 0);
});

test("a supplied copy is bound to the original and cannot unlock a withheld comparison", () => {
  const raw = "Website privacy notice\n\n" + statement;
  const f = study(statement);
  field(f.profiles[0].visits[0]);
  const bundle = finish(f);
  const original = JSON.stringify(bundle);
  const checks = claimChecks(bundle, analyze(bundle));
  const read = (text: string) => checkCopy(bundle, 2, text, checks);
  assert.deepEqual(read(raw).verified, ["statement-D2.1"]);
  assert.deepEqual(read(raw.replace("page titles", "page URLs")).verified, []);
  assert.equal(read(statement).match, "passage");
  assert.deepEqual(read(statement).verified, []);
  assert.throws(() => read(raw + "\u202e"));
  assert.throws(() => checkCopy(bundle, 2, raw, [{ ...checks[0], pointer: "/evidence/stop" }]));
  const held = seal(study("Retired policy\n\n" + statement));
  const other = claimChecks(held, analyze(held));
  assert.equal(other[0].status, "inconclusive");
  assert.throws(() => claimChecks(held, analyze(bundle)));
  assert.throws(() => checkCopy(held, 2, raw, checks));
  const review = checkCopy(held, 2, "Website privacy notice\n\nRetired policy\n\n" + statement, other);
  assert.equal(review.match, "normalized");
  assert.deepEqual(review.verified, []);
  assert.equal(JSON.stringify(bundle), original);
});

test("browser, local CLI and cited tool agree without exposing the private copy or accepting arbitrary questions", async t => {
  const dir = await mkdtemp(join(tmpdir(), "passages-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "local.json");
  const f = study(statement);
  field(f.profiles[0].visits[0]);
  const bundle = finish(f);
  const expected = claimChecks(bundle, analyze(bundle))[0];
  const html = renderTsxComponent("app/investigate/online-report.tsx", "OnlineReport", { bundle });
  for (const text of [expected.question, expected.assumption, statusText[expected.status], expected.pointers[0],
    "Inspect the supporting row", "Review or challenge", "Check a policy copy"]) assert.ok(html.includes(text), text);
  const first = await addStudy(null, JSON.stringify(bundle));
  const second = study(identity);
  second.startedAt = "2026-01-02T00:00:00.000Z";
  second.intent.requestId = "2".repeat(32);
  const book = await addStudy(preserveNotice(first, 0, "investigator", 2, "fixture-private\n\n" + statement),
    JSON.stringify(seal(second)));
  await writeFile(path, encodeCase(book));
  const file = await read(path, CASE_LIMIT);
  const query = { study: 1, passage: expected.id, test: expected.test };
  const projection = await localProjection(file, { disclosure: "cited", checkpoint: book.checkpoint });
  const server = privateService(projection.view, projection.deck);
  assert.ok(server.tools.some(t => t.name === "check_claim"));
  assert.deepEqual(server.call("check_claim", query).data?.check, expected);
  assert.doesNotMatch(JSON.stringify([projection, server.call("overview", {})]), /fixture-private/);
  for (const changed of [{ test: "cookie" }, { study: 2 }, { study: 0 }, { study: 1.5 }, { study: "1" }, { passage: "../" },
    { url: "https://example.org" }, { file: path }, { quote: statement }, { status: "observed" }, { _meta: {} }]) {
    const args = { ...query, ...changed };
    assert.equal(selectClaim(projection.deck, args), null);
    assert.ok(server.call("check_claim", args).error);
  }
  const reduced = await localProjection(file, {});
  assert.deepEqual(reduced.deck, []);
  const args = [path, "--disclosure", "references"];
  const projected = await localProjection(file, options(args, true));
  assert.equal(projected.view.disclosure, "reduced");
  assert.deepEqual(projected.deck, []);
  assert.equal(reduced.references, null);
  assert.throws(() => options(args));
  assert.throws(() => options([...args, "--disclosure", "cited"], true));
  await assert.rejects(localProjection(file, { referencesOnly: true, disclosure: "cited" }));
  assert.throws(() => referenceService([[{ id: "unlisted", test: "field" }]]));
  for (const deck of [projected.references!, projection.deck]) {
    const index = referenceService(deck);
    assert.deepEqual(index.tools.map(t => t.name), ["overview", "locate"]);
    assert.ok(index.call("overview", query).error);
    const overview = index.call("overview", {}).data;
    assert.deepEqual(overview?.studies, [
      { study: 1, passages: [{ passage: query.passage, test: query.test }] },
      { study: 2, passages: [{ passage: "statement-D2.1", test: "records" }] }
    ]);
    const hit = index.call("locate", query).data;
    assert.deepEqual(hit?.reference, query);
    assert.doesNotMatch(JSON.stringify([index, overview, hit]),
      /fixture-private|example\.org|Google Analytics|local\.json|[0-9a-f]{64}|conditional-conflict|\/evidence\//);
    for (const name of ["check_claim", "compare", "read_section", "proposal"]) assert.ok(index.call(name, query).error);
    for (const changed of [{ study: 2 }, { test: "cookie" }, { url: "https://example.org" },
      { status: "not-observed" }, { path }, { quote: statement }]) {
      assert.ok(index.call("locate", { ...query, ...changed }).error);
    }
  }
  const masked = privateService(reduced.view, projection.deck);
  assert.ok(!masked.tools.some(t => t.name === "check_claim"));
  assert.ok(masked.call("check_claim", query).error);
  assert.doesNotMatch(JSON.stringify(reduced), /fixture-private|example\.org|Google Analytics|statement-D2/);
  const invoke = async (...args: string[]) => {
    let value = "", error = "";
    const code = await runSblCli(["check", path, ...args], { stdout: s => { value += s; }, stderr: s => { error += s; } });
    assert.doesNotMatch(value + error, /fixture-private|local\.json/);
    if (code) { assert.equal(value, ""); return null; }
    return JSON.parse(value);
  };
  const opts = ["--disclosure", "cited", "--study", "1"];
  assert.deepEqual((await invoke(...opts)).passages, [{ passage: query.passage, test: query.test }]);
  const pair = ["--passage", query.passage, "--test", query.test];
  assert.deepEqual((await invoke(...opts, ...pair)).check, expected);
  assert.equal(await invoke("--study", "1", ...pair), null);
  assert.equal(await invoke("--disclosure", "references", "--study", "1", ...pair), null);
  assert.equal(await invoke(...opts, ...pair, "--test", "field"), null);
  assert.equal(await invoke(...opts, ...pair, "--quote", statement), null);
  assert.equal(await invoke(...opts, ...pair, "--expected-sha256", "0".repeat(64)), null);
});

test("blocked fields stay visible, missing inventory is unknown and an HTTP error is not a 2xx", () => {
  const f = study(statement);
  const [one, two] = f.profiles.filter(p => p.variant === "default").map(p => p.visits[0]);
  const attempt = field(one);
  attempt.status = attempt.responded = attempt.wire = null;
  attempt.delivery = "blocked-csp";
  one.recipients[0].responses = 0;
  one.recipients[0].firstResponse = null;
  const check = () => {
    const bundle = finish(f);
    const report = analyze(bundle);
    const cell = visitWindows(f, report.all).find(w => !w.diagnostic && w.mode === "default")!;
    return { summary: claimChecks(bundle, report)[0], cell };
  };
  const initial = check();
  assert.equal(initial.summary.status, "not-observed");
  assert.match(initial.summary.question, /2xx/);
  assert.match(initial.summary.counter, /attempts without a 2xx/);
  assert.match(initial.cell.outside.details[0].detail, /0 of 1, .+ 0 of 0/);
  two.incompleteNetwork = true;
  assert.equal(check().summary.status, "inconclusive");
  assert.match(check().cell.outside.details[0].detail, /0 of 1, .+ unknown/);
  pixel(two, "example.net", false);
  assert.match(check().cell.outside.details.find(d => d.site === "example.net")!.detail, /0 of 1 recorded \(partial\)/);
});

test("a cookie statement is distinct from a script and a named analytics tag is distinct from Tag Manager", () => {
  const f = study("We do not use analytics cookies when you send a Do Not Track signal.\n\nWe use Google Analytics.");
  const read = () => {
    const bundle = finish(f);
    return claimChecks(bundle, analyze(bundle));
  };
  assert.match(read().find(c => c.test === "signal")!.question, /_ga/);
  const page = f.profiles[0].visits[0];
  const flow = {
    site: "googletagmanager.com", position: ++page.observed.requestsSeen, script: true, route: "tag-manager" as const,
    status: 200, method: "GET" as const, started: 200, pageMatch: false, setsAnalytics: false, fields: []
  };
  page.detail!.review!.flows.push(flow);
  const product = () => read().find(c => c.test === "product")!;
  assert.equal(product().status, "inconclusive");
  page.detail!.review!.flows[0] = { ...flow, route: "google-analytics-tag" };
  assert.equal(product().status, "observed");
  assert.match(product().pointers[0], /\/review\/flows\/0$/);
});

test("another document and a supplementary page can withhold interpretation without dropping positive rows", () => {
  const f = study(statement);
  const other = study("We use Google Analytics.").discovery[1];
  other.visit.document = "web-notice";
  other.path = "/privacy/websites";
  f.discovery.push(other);
  field(f.profiles[0].visits[0]);
  const read = () => {
    const bundle = finish(f);
    return claimChecks(bundle, analyze(bundle)).find(c => c.kind === "ga-field")!;
  };
  assert.equal(read().status, "inconclusive");
  assert.match(read().exceptions.join(), /Another passage/);
  assert.match(read().observation!, /HTTP 204/);
  f.discovery.pop();
  f.discovery[1].visit.document = "settings";
  assert.equal(read().status, "inconclusive");
  assert.match(read().exceptions.join(), /supplementary/);
});

test("version 10 checks qualifications outside the quote and competing terms across the recorded text", () => {
  const fieldAllowed = "We send page titles to Google Analytics.";
  const far = "\n\nHeading\n\nBackground\n\nAnother paragraph\n\n";
  for (const [text, kind, reason] of [
    [statement + far + fieldAllowed, "ga-field", "competing"],
    ["We may send your page title to Google Analytics 4 on the homepage." + far + statement, "ga-field", "competing"],
    ["For visitors who opt out" + far + statement, "ga-field", "region"],
    [statement + "\n\nThis section covers iOS only.", "ga-field", "exception"],
    ["When you use our app" + far + statement, "ga-field", "exception"],
    ["The _ga cookie lasts 90 days." + far + expiry, "ga-expiry", "competing"],
    [refusal + far + "We send page views to Google Analytics even after you decline analytics cookies.", "ga-refusal", "competing"]
  ] as const) {
    const f = study(text);
    field(f.profiles[0].visits[0]);
    const bundle = openBundle(JSON.stringify(finish(f)));
    const held = bundle.evidence.discovery[1].visit.notice?.withheld?.find(w => w.statement.kind === kind);
    assert.equal(held?.reason, reason, text);
    assert.notEqual(held!.passage.sha256, held!.context.sha256);
    const check = claimChecks(bundle, analyze(bundle)).find(c => c.kind === kind)!;
    assert.deepEqual([check.test, check.status], ["scope", "inconclusive"]);
    assert.equal(check.observation, null);
    assert.doesNotMatch(JSON.stringify(bundle), /iOS only|We send page titles|We may send your page/);
  }
  for (const extra of ["Apps", "We never use Google Analytics to identify you.", "We use Google Analytics.",
    "We send page locations to Google Analytics.", "We send page titles to our search engine.",
    "The _ga cookie expires within 12 days."]) {
    const f = study(statement + "\n\n" + extra);
    field(f.profiles[0].visits[0]);
    const bundle = finish(f);
    const check = claimChecks(bundle, analyze(bundle)).find(c => c.kind === "ga-field")!;
    assert.equal(check.status, "scope-unchecked", extra);
    assert.equal(historicalChecks(bundle, analyze(bundle)).find(c => c.kind === "ga-field")!.status, "conditional-conflict", extra);
  }
  const older = policyFile("Website privacy notice\n\nThis section covers iOS only.\n\nWe use Google Analytics.", null, NINTH_VERSION);
  assert.equal(older.discovery[1].visit.notice?.statements[0]?.kind, "google-analytics-use");
});

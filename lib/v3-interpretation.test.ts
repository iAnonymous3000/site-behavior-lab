import assert from "node:assert/strict";
import { test } from "node:test";
import type { Request } from "playwright";
import { HeaderMatches } from "./v3/journey/trace";
import { RequestCoverage } from "./v3/online/request-coverage";
import { asCurrent, clean, declineCase, policyFile, step } from "./v3-online-fixtures";
import { studyView } from "./v3/cases/portable";
import { analyze } from "./v3/online/analysis";
import { openBundle, seal } from "./v3/online/evidence";
import { inspectNotice } from "./v3/online/notice";
import { supportingTitle } from "./v3/online/discovery";
import { blankVisit } from "./v3/online/record";
import { schedule } from "./v3/online/schedule";
import { EIGHTH_VERSION, TENTH_VERSION } from "./v3/online/protocol";
import { analyzePolicyTextV3 } from "./v3/probes/policy-probe";
import { markdown } from "./v3/online/markdown";

function refusalStudy() {
  const file = asCurrent(declineCase());
  const trials = file.profiles.filter(p => p.variant === "analytics-off");
  assert.equal(trials.length, 2);
  function read() {
    const bytes = JSON.stringify(seal(file));
    const bundle = openBundle(bytes);
    const report = analyze(bundle);
    const detail = report.notes.find(n => n.key === "choice")!.answer;
    const text = markdown(bundle, report);
    const cited = studyView(bundle, "cited", report);
    assert.ok(text.includes(report.coverage) && text.includes(detail));
    assert.ok(cited.questions.some(q => q.answer === detail && q.pointers.length > 0));
    assert.deepEqual(studyView(bundle, "reduced", report).questions, []);
    assert.equal(JSON.stringify(bundle), bytes);
    return { ...report, detail };
  }
  return { file, trials, read };
}

test("the refusal summary separates directly read preferences from eligibility", () => {
  const { trials, read } = refusalStudy();
  assert.match(read().coverage, /Refusal observed on 2 of 2 planned returns/);
  trials[0].visits[0].observed.gaps.push("decoding");
  const partial = read();
  assert.match(partial.coverage, /Refusal observed on 2 of 2 planned returns/);
  assert.match(partial.coverage, /1 of 2 returns eligible.*1 inconclusive/);
  assert.doesNotMatch(partial.headline.answer, /no matching requests/);
  trials[1].visits[0].observed.gaps.push("decoding");
  const none = read();
  assert.match(none.coverage, /Refusal observed on 2 of 2 planned returns/);
  assert.match(none.coverage, /Comparison inconclusive.*0 eligible/);
  assert.match(none.detail, /0 eligible.*earlier gap in this profile/);
  assert.doesNotMatch(none.actions.join(" "), /refusal could not be verified/i);
});

test("an earlier decoding gap cannot hide a later reversal or turn a missing preference into a refusal", () => {
  const { trials, read } = refusalStudy();
  for (const { visits: [first, back] } of trials) {
    first.observed.gaps.push("decoding");
    back.observed.gaps.push("persistence");
    back.observed.before!.analytics = true;
    back.observed.after!.analytics = true;
  }
  const changed = read();
  assert.match(changed.coverage, /No saved refusal verified/);
  assert.match(changed.detail, /2 reopenings.*Analytics on after a confirmed refusal/);
  const back = trials[1].visits[1];
  back.observed.before!.analytics = back.observed.after!.analytics = null;
  back.beforeChoice = back.afterChoice = back.readback = null;
  assert.match(read().detail, /1 reopening,.*Analytics on/);
});

const denial = "We do not use Google Analytics on this website.";

function policyStudy(text: string, identified = true) {
  const file = policyFile(text);
  const visit = file.discovery[1].visit;
  visit.notice = inspectNotice(text, false, identified, {
    domain: "example.org", blocks: [], detail: visit.detail!, scope: true
  });
  return file;
}

test("scope exclusions win on either side of a statement and retain only safe citations", () => {
  for (const qualifier of [
    "This is a sample statement for another organization.",
    "It does not describe this website or its data practices.",
    "It does not describe our practices.",
    "The following paragraph was retired in 2018 and is no longer in effect.",
    "This paragraph covers authenticated members after login and never applies to public visits.",
    "Public pages, including the homepage, are outside the scope of that rule.",
    "This rule covers our mobile app only.",
    "The following statement is hypothetical.",
    "Effective date: 2099-01-01"
  ]) {
    for (const source of [qualifier + (qualifier.endsWith(".") ? " " : "\n\n") + denial, denial + "\n\n" + qualifier]) {
      const file = policyStudy(source);
      const bundle = openBundle(JSON.stringify(seal(file)));
      const report = analyze(bundle);
      assert.equal(report.source.statements.length, 0, source);
      const [w] = report.source.withheld;
      assert.ok(w, source);
      assert.equal(w.statement.quote, denial);
      assert.ok(!JSON.stringify(bundle).includes(qualifier));
      const view = studyView(bundle, "cited", report);
      assert.ok(view.questions.some(q => q.pointers.includes(w.pointer) && q.question.includes(denial)));
      assert.doesNotMatch(JSON.stringify(view), /blocks (\d+) and \1\b/i);
      assert.doesNotMatch(JSON.stringify(studyView(bundle, "reduced", report)), /Google Analytics/);
      assert.match(markdown(bundle, report), /Withheld from comparison/);
    }
  }
  const disclaimer = "This notice does not describe our website.";
  const source = disclaimer + "\n\n" + "Other text.\n\n".repeat(4) + denial;
  const { source: { statements, withheld } } = analyze(seal(policyStudy(source)));
  assert.equal(statements.length, 0);
  assert.equal(withheld[0].context.block, 1);
  const probe = analyzePolicyTextV3({ text: disclaimer + " " + "More details. ".repeat(32) +
    "We do not use cookies.", url: "https://example.org/privacy", observedEntities: [] });
  assert.equal(probe?.claims.length, 0);
  assert.equal(probe?.passagesForReview?.[0].kind, "no-cookies");
});

test("an audience restriction leaves a recorded notice and a traceable, unverified statement", () => {
  for (const [restriction, reason] of [
    ["Exceptions apply for registered accounts.", "exception"],
    ["Only for signed-in customers.", "exception"],
    ["This paragraph covers authenticated members after login.", "region"]
  ]) {
    const file = policyStudy(denial + "\n\n" + restriction);
    const bytes = JSON.stringify(seal(file));
    const bundle = openBundle(bytes);
    const report = analyze(bundle);
    assert.equal(report.source.noticeFound, true);
    assert.match(report.coverage, /Notice page recorded · scope unverified/);
    assert.doesNotMatch(report.coverage, /Privacy notice identified/);
    assert.deepEqual(report.source.statements, []);
    assert.deepEqual(report.source.unmatched, []);
    const [held] = report.source.withheld;
    assert.equal(held.reason, reason);
    assert.equal(held.context.block, 2);
    assert.equal(held.statement.quote, denial);
    const check = report.study.checks.find(c => c.title === "Privacy notice")!;
    assert.equal(check.status, "incomplete");
    assert.match(check.reason, /D2.*block 2.*group of visitors/);
    assert.ok(studyView(bundle, "cited", report).questions.some(q => q.pointers.includes(held.pointer)));
    assert.match(markdown(bundle, report), /Withheld from comparison/);
    assert.equal(JSON.stringify(bundle), bytes);
  }
});

test("an audience restriction cannot mask a separate disclaimer about whose policy this is", () => {
  const group = "For signed-in members.";
  const example = "This is a fictional privacy notice.";
  for (const copy of [group + "\n\n" + example, example + "\n\n" + group]) {
    const bundle = seal(policyStudy(copy + "\n\n" + denial));
    const report = analyze(bundle);
    assert.equal(report.source.noticeFound, false);
    assert.equal(bundle.evidence.discovery[1].visit.notice?.scope?.reason, "example");
    assert.deepEqual(report.source.statements, []);
    assert.equal(report.source.withheld[0].statement.quote, denial);
    assert.match(report.coverage, /No separate notice verified/);
  }
});

test("a name in an example document cannot verify the site notice, even without a supported claim", () => {
  const warning = "This is a sample statement for other organizations.";
  for (const copy of [denial, "The training index includes Google Analytics.", "Other services."]) {
    const file = policyStudy(warning + "\n\n" + copy);
    file.profiles[0].visits[0].recipients.push({ site: "google-analytics.com", attempts: 1, responses: 1,
      scripts: 1, posts: 0, firstResponse: 50, afterDecision: 0, queryEchoes: 0, fragmentEchoes: 0 });
    const bytes = JSON.stringify(seal(file));
    assert.ok(!bytes.includes(warning));
    const bundle = openBundle(bytes);
    const report = analyze(bundle);
    assert.equal(report.source.noticeFound, false);
    assert.deepEqual(report.source.statements, []);
    assert.deepEqual(report.source.unmatched, []);
    const check = report.study.checks.find(c => c.title === "Privacy notice")!;
    assert.equal(check.status, "incomplete");
    assert.match(check.reason, /D2.*block 1.*example/i);
    const service = report.source.services[0];
    assert.match(service.answer, /withheld/i);
    if (copy.includes("Google Analytics")) {
      assert.match(service.answer, /Name matched.*unverified document/);
      assert.ok(service.pointers.some(p => p.includes("/review/names/")));
    }
    assert.ok(service.pointers.includes("/evidence/discovery/1/visit/notice/scope"));
    const md = markdown(bundle, report);
    assert.doesNotMatch(md, /Privacy notice identified|Name matched in the notice|No matching name/);
    assert.ok(md.includes(check.reason) && md.includes(service.answer));
    assert.ok(studyView(bundle, "cited").questions.some(q => q.pointers.includes("/evidence/discovery/1/visit/notice/scope")));
    file.intent.version = EIGHTH_VERSION;
    assert.throws(() => seal(file));
  }
});

test("a stored cookie can prompt review of an identified cookie statement, not an unlabeled settings excerpt", () => {
  const quote = "We only use analytics cookies with your consent.";
  for (const heading of ["Field notes", "Cookie policy"]) {
    const file = policyFile(quote);
    const doc = file.discovery[1];
    doc.path = "/cookie-settings";
    doc.visit.document = "settings";
    const identified = supportingTitle("settings", "Preferences", [heading]);
    doc.visit.notice = inspectNotice(heading, false, identified, {
      domain: "example.org", blocks: [quote], detail: doc.visit.detail!, scope: true
    });
    file.profiles[0].visits[0].observed.before!.gaPresent = true;
    const bundle = openBundle(JSON.stringify(seal(file)));
    const { source } = analyze(bundle);
    assert.equal(source.noticeFound, false);
    assert.equal(doc.visit.detail!.clauses[0].location, "disclosure");
    if (heading === "Field notes") {
      assert.deepEqual(source.statements, []);
      assert.equal(source.withheld[0].statement.quote, quote);
      assert.match(source.withheld[0].reasonText, /not verified as a notice/);
    } else {
      assert.equal(source.statements[0].kind, "analytics-consent");
      assert.equal(source.statements[0].review, true);
      assert.match(source.statements[0].answer, /_ga present.*1\/2/);
      assert.deepEqual(source.withheld, []);
    }
  }
});

test("direct trials confirm a localized path, never the speaker or applicability of its text", () => {
  for (const identified of [true, false]) {
    const file = policyStudy(denial, identified);
    const destination = file.discovery[1];
    destination.path = "/fr/cookie-settings";
    const settings = destination.visit;
    settings.document = "settings";
    settings.control = "reject-all";
    settings.detail!.routedFrom = "/cookie-settings";
    settings.observed.gaps.push("redirect", "navigation");
    file.intent.choices = true;
    file.stop = "interrupted";
    delete file.location;
    file.profiles = [];
    const read = () => {
      const bundle = openBundle(JSON.stringify(seal(file)));
      const report = analyze(bundle);
      const text = markdown(bundle, report);
      const cited = studyView(bundle, "cited", report);
      return { ...report.source, text, cited };
    };
    const interrupted = read();
    assert.equal(interrupted.statements.length, 0);
    assert.doesNotMatch(interrupted.text, /reached this path directly/);
    for (const trial of schedule(file)) {
      if (trial.variant === "analytics-off") break;
      file.profiles.push({ variant: trial.variant, round: trial.round, visits: trial.visits.map(s => {
        const v = clean(s, trial.variant);
        v.detail = blankVisit(s.document, v.observed, true).detail;
        return v;
      }) });
    }
    const result = read();
    assert.match(result.text, /locale redirect.*reached this path directly/);
    assert.equal(result.statements.length, Number(identified));
    assert.equal(result.withheld.length, Number(!identified));
    const pointer = "/evidence/discovery/1/visit/notice/statements/0";
    const row = result.cited.questions.find(q => q.id.startsWith(identified ? "statement-" : "scope-") &&
      q.pointers.includes(pointer))!;
    assert.match(row.answer, /locale redirect/);
    if (!identified) assert.match(row.answer, /not verified as a notice/);
    settings.observed.gaps.push("decoding");
    const incomplete = read();
    assert.equal(incomplete.statements.length, 0);
    assert.doesNotMatch(incomplete.text, /reached this path directly/);
  }
});

test("a stored quote alone cannot establish attribution or scope", () => {
  for (const identified of [true, false]) {
    const file = policyStudy(denial, identified);
    if (identified) file.intent.version = EIGHTH_VERSION;
    const bytes = JSON.stringify(seal(file));
    const bundle = openBundle(bytes);
    const report = analyze(bundle);
    assert.equal(report.source.statements.length, 0);
    const [held] = report.source.withheld;
    assert.equal(held.pointer, "/evidence/discovery/1/visit/notice/statements/0");
    assert.equal(held.statement.quote, denial);
    assert.equal(held.passage.sha256, file.discovery[1].visit.detail!.clauses[0].sha256);
    assert.match(markdown(bundle, report), /Withheld from comparison/);
    if (identified) assert.match(report.coverage, /Notice page recorded · scope unverified/);
    assert.doesNotMatch(markdown(bundle, report), /block (undefined|null|0)\b/i);
    assert.equal(JSON.stringify(bundle), bytes);
  }
});

test("a future document date or a visit gap leaves a traceable excerpt without a comparison", () => {
  const original = "Updated January 1, 2025\n\n" + "More information.\n\n".repeat(4) + denial;
  const earlier = policyStudy(original);
  assert.equal(analyze(seal(earlier)).source.statements.length, 1);
  const future = policyStudy(original.replace("2025", "2099"));
  const incomplete = policyStudy(original);
  incomplete.discovery[1].visit.observed.gaps.push("requests");
  for (const file of [future, incomplete]) {
    const bundle = openBundle(JSON.stringify(seal(file)));
    const { source } = analyze(bundle);
    assert.deepEqual(source.statements, []);
    assert.equal(source.withheld.length, 1);
    assert.equal(source.withheld[0].statement.quote, denial);
    assert.match(source.withheld[0].reasonText, file === future ? /dated after/ : /visit gaps/);
    assert.equal(source.withheld[0].pointer, "/evidence/discovery/1/visit/notice/statements/0");
  }
});

test("a direct current statement is distinct from name matching and competing statements", () => {
  const use = "We use Google Analytics to measure visits to this website.";
  for (const phrase of [denial, use, "We use Google Analytics."]) {
    const file = policyStudy("This paragraph describes current visits to the homepage. " + phrase);
    const source = analyze(seal(file)).source;
    assert.deepEqual(source.statements.map(s => s.quote), [phrase]);
    if (phrase === use) {
      file.intent.version = EIGHTH_VERSION;
      assert.throws(() => seal(file));
    }
  }
  for (const text of [use + " " + denial, "Somebody said “" + denial + "”", "We use Google Analytics for another website."]) {
    assert.deepEqual(analyze(seal(policyStudy(text))).source.statements, []);
  }
});

test("a fresh refusal cannot be inferred across sources, from a challenge or from a click", () => {
  const { trials, read } = refusalStudy();
  const [first, back] = trials[0].visits;
  back.readback = back.beforeChoice = back.afterChoice = "cookieyes";
  back.observed.gaps.push("persistence");
  trials[1].visits[1].observed.gaps.push("challenge");
  assert.match(read().coverage, /No saved refusal verified/);
  first.observed.confirmed = null;
  first.detail!.confirmedMode = null;
  first.observed.gaps.push("confirmation");
  assert.match(read().coverage, /confirmed in 1 of 2/);
});

test("only a unique network response with unambiguous outgoing headers resolves an omitted POST", () => {
  const wire = clean(step("entry")).observed.requests[0].wire!;
  const h = new HeaderMatches();
  const zero = { "Content-Length": "0" };
  h.headers("zero", wire, zero);
  h.request("zero", false);
  assert.ok(h.zeroLength("zero", true));
  assert.ok(!h.zeroLength("zero", false));
  h.headers("zero", wire, zero);
  assert.ok(!h.zeroLength("zero", true));
  const ambiguous: Record<string, string>[] = [{}, { "Content-Length": "70015" }, { ...zero, "content-length": "0" },
    { ...zero, "transfer-encoding": "chunked" }, { "content-length": "0, 70015" }];
  for (const headers of ambiguous) {
    const id = JSON.stringify(headers);
    h.request(id, false);
    h.headers(id, wire, headers);
    assert.ok(!h.zeroLength(id, true));
  }
  h.request("redirect", true);
  h.headers("redirect", wire, zero);
  assert.ok(!h.zeroLength("redirect", true));
});

test("independent request identities establish a minimum count without assigning an overlapping response", () => {
  const url = "https://example.org/collect";
  const stub = () => ({ method: () => "POST", url: () => url }) as Request;
  for (const [page, total, expected] of [[0, 3, 0], [1, 3, 2], [3, 3, 0], [3, 1, 0]]) {
    let gap = false;
    const coverage = new RequestCoverage(true, () => { gap = true; });
    for (let i = 0; i < page; i++) coverage.page("POST", url);
    for (let i = 0; i < total; i++) coverage.request(stub(), i);
    const accepted: Request[] = [];
    assert.equal(coverage.finish(r => accepted.push(r)), expected);
    assert.equal(accepted.length, page ? 0 : total);
    assert.equal(gap, expected > 0);
  }
  let gap = false;
  const repeated = new RequestCoverage(true, () => { gap = true; });
  const one = stub();
  repeated.page("POST", url);
  repeated.request(one, 0);
  repeated.request(one, 1);
  assert.equal(repeated.finish(() => assert.fail("cannot reconcile duplicates")), 0);
  assert.ok(gap);
});

test("a second vendor list limits a negative search without erasing a positive name or adding URLs", () => {
  const file = policyStudy("We retain analytics data for 12 months.");
  const parent = file.discovery[1].visit.detail!.review!;
  const list = structuredClone(file.discovery[1].visit);
  list.document = "vendors";
  list.detail!.review!.linkedFrom = 2;
  const notice = (text: string) => inspectNotice(text, false, true,
    { domain: "example.org", detail: list.detail!, blocks: [], scope: true });
  list.notice = notice("Tools for customers.");
  file.discovery.push({ path: "/vendors", visit: list });
  parent.links = ["vendors"];
  const v = file.profiles[0].visits[0];
  v.recipients.push({ site: "clarity.ms", attempts: 1, responses: 1, scripts: 1, posts: 0, firstResponse: 50,
    afterDecision: 0, queryEchoes: 0, fragmentEchoes: 0 });
  const source = () => analyze(openBundle(JSON.stringify(seal(file)))).source;
  assert.deepEqual(source().unmatched, ["Microsoft Clarity"]);
  Object.assign(parent, { additionalLinks: ["vendors"], emptyPosts: [], contextExcess: 0, incompleteRoutes: false });
  assert.throws(source);
  parent.parameters = { rows: [], omitted: 0 };
  assert.deepEqual(source().unmatched, []);
  assert.match(source().services[0].answer, /more than one vendor list/);
  assert.ok(studyView(seal(file), "cited").questions.some(q => q.pointers.some(p => p.endsWith("/additionalLinks/0"))));
  list.notice = notice("We use Microsoft Clarity.");
  assert.match(source().services[0].answer, /Name matched in a linked document.*other links/);
  delete parent.parameters;
  file.intent.version = TENTH_VERSION;
  assert.match(source().services[0].answer, /Name matched in a linked document.*other links/);
  file.intent.version = EIGHTH_VERSION;
  assert.throws(source);
  delete parent.additionalLinks;
  delete parent.emptyPosts;
  delete parent.contextExcess;
  assert.match(source().services[0].answer, /cannot rule out additional/);
});

test("an incomplete signal visit retains a responding GA4 event while attempts and totals stay separate", () => {
  const file = policyStudy("Policy for this site.");
  const v = file.profiles.find(p => p.variant === "gpc")!.visits[0];
  const o = v.observed;
  o.requests.push({ ...o.requests[0], kind: "ga4", position: ++o.requestsSeen, status: 204,
    method: "POST", events: ["page_view"], complete: false });
  o.gaps.push("decoding");
  file.stop = "time"; // Leave any diagnostic pair visibly unrun.
  v.beacons.push({ position: 2, format: "ga4", complete: false, categories: [] });
  const read = () => analyze(seal(file));
  const report = read();
  const direct = report.notes.find(f => f.key === "partial-requests")!;
  assert.match(direct.answer, /GA4 page-view.*2xx.*GPC.*could not be decoded/);
  assert.equal(report.matrix.find(m => m.mode === "gpc")!.metrics.pageView.tested, 1);
  const cited = studyView(seal(file), "cited");
  assert.ok(cited.questions.some(q => q.answer === direct.answer && q.pointers.some(p => p.endsWith("/requests/1"))));
  o.requests[1].status = 503;
  assert.ok(!read().notes.some(f => f.key === "partial-requests"));
  o.requests[1].status = 204;
  o.gaps.push("challenge");
  assert.ok(!read().notes.some(f => f.key === "partial-requests"));
});

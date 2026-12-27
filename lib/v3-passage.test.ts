import assert from "node:assert/strict";
import { test } from "node:test";
import { adsPromise, clean, pixel, policyFile } from "./v3-online-fixtures";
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
    assert.doesNotMatch(JSON.stringify(bundle), /iOS only|We send page titles|We may send your page/);
  }
  for (const extra of ["Apps", "We never use Google Analytics to identify you.", "We use Google Analytics.",
    "We send page locations to Google Analytics.", "We send page titles to our search engine.",
    "The _ga cookie expires within 12 days."]) {
    const f = study(statement + "\n\n" + extra);
    field(f.profiles[0].visits[0]);
    const bundle = finish(f);
    assert.ok(bundle.evidence.discovery[1].visit.notice?.statements.some(d => d.kind === "ga-field"), extra);
  }
  const older = policyFile("Website privacy notice\n\nThis section covers iOS only.\n\nWe use Google Analytics.", null, NINTH_VERSION);
  assert.equal(older.discovery[1].visit.notice?.statements[0]?.kind, "google-analytics-use");
});

import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { analyze } from "./v3/online/analysis";
import { claimChecks } from "./v3/online/claim-check";
import { openBundle, seal } from "./v3/online/evidence";
import { inspectNotice } from "./v3/online/notice";
import { ELEVENTH_VERSION, TENTH_VERSION } from "./v3/online/protocol";
import { adsPromise, policyFile } from "./v3-online-fixtures";
import { schedule } from "./v3/online/schedule";
import { checkCopy } from "./v3/cases/snapshot";
import { markdown } from "./v3/online/markdown";
import { studyView } from "./v3/cases/portable";

const original = readFileSync("public/verification/policy-direct-v10.json", "utf8");
const title = "We do not send page titles to Google Analytics.";
const expiry = "The _ga cookie expires within 12 days.";
const filler = ["We publish guides and reports.", "Our office is open on weekdays.",
  "Contact us with questions.", "Thank you for visiting."];

// These are warnings to review, not a reference verdict about an actual visitor.
const limits = [
  "This notice applies only to our mobile app.", "This notice only applies to our mobile app.",
  "This policy applies solely to our mobile application.", "This policy is limited to our mobile app.",
  "This notice covers our mobile app and not our website.", "This notice is for users of our mobile app.",
  "These terms concern the mobile app, not this website.", "Our website has a separate privacy notice.",
  "This policy does not apply to our website.", "This notice describes data practices in the app alone.",
  "Effective January 1, 2035", "Effective date: January 1, 2035", "Effective 1 January 2035",
  "Effective as of January 1, 2035", "This policy takes effect on January 1, 2035.",
  "This notice becomes effective January 1, 2035.", "This policy will be effective on January 1, 2035.",
  "Effective January 2035", "Effective 01/01/2035", "In force from January 1, 2035.",
  "This policy was replaced on January 1, 2020.", "This is an archived policy.",
  "This page is kept for historical reference.", "A newer version of this policy is available.",
  "This policy expired on January 1, 2020.", "This version was in effect until January 1, 2020.",
  "This notice applies only to California residents.", "This notice applies to job applicants.",
  "This section is for residents of the European Union.", "This notice applies to students enrolled in our program.",
  "This policy applies to employees.", "This notice covers members who have signed in."
];

function substitute(raw: string, body: string) {
  const f = openBundle(raw).evidence;
  const v = f.discovery[1].visit;
  v.notice = inspectNotice(body, false, true, { domain: "example.org", blocks: [], detail: v.detail!,
    scope: true, current: true, passageTests: true });
  f.profiles = f.profiles.slice(0, schedule(f).length);
  return openBundle(JSON.stringify(seal(f)));
}

test("a paragraph break cannot turn a limited policy into a conflict in a current reading of an old file", () => {
  const profiles = openBundle(original).evidence.profiles.slice(0, 8);
  for (const quote of [title, expiry]) {
    for (const limit of limits) {
      for (const middle of [[], [filler.join(" ")], filler.slice(0, 2), filler]) {
        const text = ["Privacy policy", limit, ...middle, quote].join("\n\n");
        const recorded = policyFile(text, null, ELEVENTH_VERSION);
        assert.equal(recorded.discovery[1].visit.notice!.statements.length, 0, text);
        assert.ok(recorded.discovery[1].visit.notice!.withheld?.length, text);
        const bundle = substitute(original, text);
        assert.deepEqual(bundle.evidence.profiles, profiles);
        const analysis = analyze(bundle);
        const checks = claimChecks(bundle, analysis);
        assert.equal(checks.length, 1);
        assert.notEqual(checks[0].status, "conditional-conflict", text);
        assert.deepEqual(checkCopy(bundle, 2, text, checks).verified, [], text);
      }
    }
  }
});

test("even an exact copy needs a scope decision, including in cited findings and report downloads", () => {
  const text = "Privacy policy\n\n" + title;
  const bundle = substitute(original, text);
  const report = analyze(bundle);
  const checks = claimChecks(bundle, report);
  assert.deepEqual(checkCopy(bundle, 2, text, checks).verified, ["statement-D2.1"]);
  assert.equal(checks[0].status, "scope-unchecked");
  assert.match(checks[0].observation!, /HTTP 204/);
  for (const file of [markdown(bundle, report), JSON.stringify(studyView(bundle, "cited"))]) {
    assert.match(file, /Scope not checked/);
    assert.doesNotMatch(file, /Possible conflict|conditional-conflict/);
  }
});

test("navigation and an unrelated ad placement do not remove a testable DNT passage", () => {
  for (const quote of [adsPromise, adsPromise.replace("website.", "site.")]) {
    for (const middle of [[], filler]) {
      const placement = "We count clicks on an advertisement we ran on another website.";
      const copy = ["Menu", "Website privacy policy", placement, ...middle, quote].join("\n\n");
      const old = policyFile(copy, null, TENTH_VERSION);
      const current = policyFile(copy, null, ELEVENTH_VERSION);
      assert.ok(old.discovery[1].visit.notice?.scope);
      assert.deepEqual(current.discovery[1].visit.notice?.statements, [{ kind: "dnt-ads", quote }]);
      assert.equal(schedule(current).length, schedule(old).length + 2);
      const held = policyFile(copy.replace(placement, "This is another website’s policy."), null, ELEVENTH_VERSION);
      assert.ok(held.discovery[1].visit.notice?.scope);
      assert.equal(schedule(held).length, schedule(old).length);
    }
  }
});

test("the date veto identifies the date block and uses the study day", () => {
  const notice = (date: string) => policyFile(["Privacy policy", date, ...filler, title].join("\n\n"),
    null, ELEVENTH_VERSION).discovery[1].visit.notice!;
  assert.equal(notice("Effective 2035-01-01").scope?.block, 2);
  assert.equal(notice("Effective 2020-01-01").statements.length, 1);
  assert.equal(notice("Effective 2020-02-31").scope?.block, 2);
  assert.equal(notice("Effective next spring\n\nUpdated 2020-01-01").scope?.block, 2);
});

test("a future date in the same paragraph cannot unlock a comparison or an extra signal round", () => {
  const control = policyFile("Privacy policy\n\n" + title + " We use effective tools to count visits.");
  assert.equal(control.discovery[1].visit.notice!.statements[0]?.kind, "ga-field");
  const dates = [...limits.slice(10, 20), "Effective 2035-01-01.", "This notice is effective as of January 1, 2035."];
  for (const wording of dates) {
    for (const middle of ["", filler.join(" ")]) {
      for (const quote of [title, expiry, adsPromise]) {
        const body = [quote, middle, wording].filter(Boolean).join(" ");
        const text = "Privacy policy\n\n" + body;
        const recorded = policyFile(text, null, ELEVENTH_VERSION, "2026-12-27T00:00:00.000Z");
        const n = recorded.discovery[1].visit.notice!;
        assert.equal(n.scope?.block, 2, body);
        assert.equal(n.statements.length, 0, body);
        assert.equal(recorded.profiles.some(p => p.round === 3), false, body);
        const saved = substitute(original, text);
        const checks = claimChecks(saved, analyze(saved));
        assert.deepEqual(checkCopy(saved, 2, text, checks).verified, [], body);
      }
    }
  }
});

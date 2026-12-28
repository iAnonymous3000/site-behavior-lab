import { strict as assert } from "node:assert";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import type { ScanReportV3 } from "./v3/schema";
import { baselineCoverage, compilePublications, publicationComparison, requireNewPublication } from "./v3/cases/compile";
import { prepareInspection, compareInspections } from "./v3/inspect";
import { makeSyntheticReportV3 } from "./v3-test-fixtures";
import { lookupIn, packEdition, reviewIn, unpackEdition } from "./v3/cases/edition";
import { publicEdition, lookup, federalCount, reviewMetadata } from "./v3/cases/library";
import { cases } from "./v3/cases/questions";
import { caseRows } from "./v3/cases/rows";
import { studyAssets } from "./v3/mozilla-study";
import { inquiry } from "./v3/cases/inquiry";
import snapshot from "./v3/cases/publications.json";
import directory from "./v3/cases/federal.json";
import { createHash } from "node:crypto";
import { federalRegistration, registrySource } from "./v3/federal-registry";
import registry from "./v3/cases/federal-registry.json";

test("federal registration matches the pinned federal CSV and stays distinct from GSA coverage", () => {
  const names = [...Object.keys(directory.roots), ...Object.values(registry.additional).flat()];
  assert.equal(registrySource.directorySha256, directory.sha256);
  assert.equal(registrySource.domains, 1318);
  assert.equal(names.length, registrySource.domains);
  assert.equal(new Set(names).size, names.length);
  const labels = names.map(name => {
    const data = federalRegistration(name)!;
    assert.match(data.domain, /^[a-z0-9-]+\.gov$/);
    assert.equal(data.domain, name);
    assert.match(data.organization, /^[a-zA-Z0-9 .,&'()\/-]{2,125}$/);
    return [name, data.organization];
  });
  assert.equal(new Set(labels.map(([, org]) => org)).size, registrySource.organizations);
  // Independent full two-column projection, including the 735 shared labels.
  assert.equal(createHash("sha256").update(JSON.stringify(labels.sort())).digest("hex"),
    "c1f040d28071bb8cb277e3780054a4fa2f0af964139437f2cdb65d8c9799e419");
  const r = lookup("www.digitalgov.gov");
  assert.equal(r.registration?.organization, "General Services Administration");
  assert.equal(r.federal, undefined);
  assert.equal(lookup("www.cdc.gov").registration?.organization, lookup("cdc.gov").federal?.agency);
  for (const domain of ["__proto__", "constructor", "digitalgov.gov.test", "x.cdc.gov", "www.www.cdc.gov", "nyc.gov"]) {
    assert.equal(lookup(domain).registration, null);
  }
});

test("the request log and the planned visit can have independent limits", () => {
  const report = makeSyntheticReportV3();
  const arm = report.leadArm;
  assert.equal(baselineCoverage(report).coverageNote, "");
  const scroll = arm.phases.find(p => p.name === "scroll-interaction")!;
  scroll.status = "partial";
  scroll.reason = "scroll-depth-unverified";
  const first = baselineCoverage(report);
  assert.equal(first.networkStatus, "complete");
  assert.deepEqual(first.visitGaps, ["scroll"]);
  assert.match(first.coverageNote, /scroll could not be verified/);
  assert.doesNotMatch(first.coverageNote, /partial|capture limit|missed/i);
  arm.probes.network = { status: "partial", reason: "worker-requests-unobserved" };
  const both = baselineCoverage(report);
  assert.match(both.coverageNote, /scroll could not be verified/);
  assert.match(both.coverageNote, /background workers ran outside network capture/);
  scroll.status = "completed";
  delete scroll.reason;
  arm.probes.network = { status: "partial", reason: "proxy-capture-limit-reached" };
  const limited = baselineCoverage(report);
  assert.deepEqual(limited.visitGaps, []);
  assert.match(limited.coverageNote, /proxy reached its capture limit/);
  assert.doesNotMatch(limited.coverageNote, /scroll/);
});

test("the browser and worker snapshot agrees with the validated public reports, archive and corrections", async () => {
  const prior = Object.fromEntries(snapshot.items.flatMap(item => item.earlier ? [[item.domain, item.earlier]] : []));
  const actual = await compilePublications(prior, snapshot.revision, snapshot.previous);
  for (const row of actual.items) {
    assert.match(row.sha256, /^[0-9a-f]{64}$/);
    assert.ok(row.questions.every(q => q.evidence.every(p => p.startsWith("/leadArm/"))));
    if (row.earlier && row.earlier.scanner !== row.scanner) assert.equal(row.earlier.comparable, false);
    const original: ScanReportV3 = JSON.parse(readFileSync("public/v3/reports/" + row.id + ".json", "utf8"));
    const arm = original.leadArm;
    assert.equal(row.networkStatus, arm.probes.network.status);
    assert.equal(row.networkTotalsComplete, row.networkStatus === "complete" && row.visitGaps.length === 0);
    assert.equal(!row.coverageNote, row.networkTotalsComplete);
    const seen = new Set<string>();
    for (const destination of row.destinations) {
      assert.ok(!seen.has(destination.label));
      seen.add(destination.label);
      assert.match(destination.pointer, /^\/leadArm\/network\/\d+$/);
      const request = arm.network[Number(destination.pointer.split("/").at(-1))];
      assert.ok(request.thirdParty && request.method !== "OPTIONS" && !request.shields.blocked && !request.fromServiceWorker);
      assert.ok(request.status && request.status >= 200 && request.status < 300);
      assert.doesNotMatch(destination.label, /https?:|[?#@]|\S\/|\/\S/);
      const suffix = destination.label.split(" · ").at(-1);
      assert.ok(request.domain === suffix || request.domain.endsWith("." + suffix));
    }
    if (arm.probes.beacons.reason === "payload-inspection-incomplete") assert.match(row.analyticsNote, /inspected/);
    for (const c of row.comparisons) {
      if (c.condition === "GPC" && c.signal) assert.match(c.signal, /^In the GPC visit/);
      assert.doesNotMatch(c.answer, /Only visit 1/);
    }
    for (const q of row.questions) {
      assert.ok(q.examples.length <= 5);
      for (const example of q.examples) {
        assert.doesNotMatch(example.fact, /undefined|https?:|_[a-zA-Z0-9]{7,}/);
        const index = Number(example.pointer.split("/").at(-1));
        if (q.topic === "destinations") {
          const r = arm.network[index];
          assert.equal(example.pointer, "/leadArm/network/" + index);
          assert.ok(r.thirdParty && r.status && r.status >= 200 && r.status < 300 && r.method !== "OPTIONS" &&
            !r.shields.blocked && !r.fromServiceWorker);
          assert.ok(example.fact.includes("Request " + r.id + " ·") && example.fact.includes("HTTP " + r.status));
          if (r.domain.endsWith(".googletagmanager.com")) assert.match(example.fact, /^Shared Google tag host/);
        } else if (q.topic === "api") {
          assert.equal(example.pointer, "/leadArm/fingerprinting/" + index);
          assert.ok(arm.fingerprinting[index]?.kind);
        } else {
          assert.equal(q.topic, "storage");
          assert.equal(example.pointer, "/leadArm/cookies/" + index);
          const cookie = arm.cookies[index];
          assert.equal(cookie.session, false);
          assert.notEqual(cookie.ttlDays, null);
          assert.ok(example.fact.includes(cookie.ttlDays === 0 ? "non-session, remaining time rounded to 0 days" :
            "about " + cookie.ttlDays + " days"));
          if (cookie.name.startsWith("_ga_")) assert.ok(!example.fact.includes(cookie.name));
        }
      }
    }
  }
  assert.deepEqual(actual, snapshot);
  assert.equal(federalCount, 735);
  assert.match(directory.sha256, /^[0-9a-f]{64}$/);
  for (const [domain, index] of Object.entries(directory.roots)) {
    assert.match(domain, /^[a-z0-9-]+\.gov$/);
    assert.ok(directory.agencies[index]);
  }
  assert.equal(lookup("www.cdc.gov").federal?.agency, "Department of Health and Human Services");
  for (const site of ["x.cdc.gov", "cdc.gov.example.org", "constructor", "example.org/private", "www.www.gov.uk"]) {
    const result = lookup(site);
    assert.ok(!result.federal && !result.review && !result.report && !result.archive);
  }
  const local = inquiry({ domain: "private.example.org", question: "What happens?" }, "local");
  assert.doesNotMatch(local, /freedom of information act/i);
  const federal = inquiry({ domain: "cdc.gov", date: "2026-12-19", observation: "Private note", question: "Check this." }, "federal");
  assert.match(federal, /existing records in effect on 2026-12-19/);
  assert.doesNotMatch(federal, /Private note/);
});

test("public answers cite the right requests, controls, phases and storage, even when a provider list changes the interpretation", () => {
  const rows = caseRows();
  const unique = new Set<string>();
  for (const item of cases) {
    const baseline = lookup(item.domain).report;
    if (baseline && baseline.id === item.reportId) {
      assert.equal(baseline.measured, item.measured);
      assert.equal(baseline.sha256, item.sha256);
      assert.equal(baseline.id, item.reportId);
    }
    for (const q of item.questions) {
      assert.ok(!unique.has(q.id) && q.id.startsWith(item.slug + "-"));
      unique.add(q.id);
      assert.ok(q.rows.length && q.rows.every(p => rows[item.slug][p]));
      assert.ok(q.answer && q.observation && q.limit && q.next);
    }
  }
  assert.equal(unique.size, 10);
  const from = (path: string) => JSON.parse(rows.cdc["/leadArm/" + path]);
  const policy = from("policy");
  assert.ok(policy.unmentionedEntities.includes("Google Analytics"));
  assert.equal(policy.url, "https://www.cdc.gov/other/privacy.html");
  const [script, tag, first, second] = [41,46,48,51].map(i => from("network/" + i));
  assert.equal(script.id, 42);
  assert.equal(script.startedAtMs, 487);
  assert.match(script.url, /Universal-Federated-Analytics-Min\.js$/);
  assert.equal(tag.startedAtMs, 600);
  assert.equal(tag.id, 47);
  assert.equal(tag.url, "https://www.googletagmanager.com/gtag/js");
  assert.equal(tag.initiator.callStack[0].url, script.url);
  assert.equal(first.initiator.callStack[0].url, tag.url);
  assert.deepEqual([first.id, second.id, first.startedAtMs, second.startedAtMs], [49, 52, 869, 5879]);
  const scroll = from("phases/2");
  assert.equal(scroll.name, "scroll-interaction");
  assert.equal(scroll.startedAtMs, 4399);
  assert.deepEqual([first.phase, second.phase], ["passive-load", "scroll-interaction"]);
  assert.ok([first, second].every(row => row.status === 204 && row.method === "POST" &&
    row.url === "https://www.google-analytics.com/g/collect"));
  assert.ok([9, 10].map(i => from("cookies/" + i)).every(c =>
    c.name.startsWith("_ga") && c.ttlDays === 400 && !c.thirdParty && c.setVia === "unknown"));
  assert.equal(from("consent/interaction").attempted, false);
  const cms = (p: string) => JSON.parse(rows.medicare[p]);
  const ad = cms("/leadArm/network/136");
  assert.deepEqual([ad.id, ad.status, ad.domain], [137, 200, "googleads.g.doubleclick.net"]);
  assert.ok(cms("/leadArm/beacons/4").events.includes("Remarketing"));
  assert.equal(cms("/leadArm/probes/network").reason, "worker-requests-unobserved");
  assert.equal(cms("/comparisonArms/0/conditions").shieldsMode, "standard");
  assert.equal(cms("/comparisonArms/1/conditions").gpcEnabled, true);
});

test("the two refusal questions use the published study, keeping cookie equality inside each profile", () => {
  const file = studyAssets("controls").file;
  assert.equal(file.startedAt, lookup("mozilla.org").review?.measured);
  for (const i of [3,22]) {
    const p = file.profiles[i];
    assert.equal(p.variant, "analytics-off");
    const [action, reopened] = p.visits;
    assert.ok(!action.gaps.length && !reopened.gaps.length && action.confirmed !== null);
    const first = action.requests[2], later = action.requests[5];
    assert.ok(first.events.includes("page_view") && later.events.includes("scroll"));
    assert.equal(first.position, 33);
    assert.equal(later.position, 38);
    assert.ok(later.started >= action.confirmed + 6000 && later.started >= action.scroll!);
    assert.deepEqual([first.wire?.ga, first.client, later.wire?.ga, later.client], [1,1,1,2]);
    assert.equal(later.wire?.refused, true);
    assert.equal(later.destination, "gtm.mozilla.org");
    assert.equal(later.status, 200);
    assert.equal(reopened.before!.analytics, false);
    assert.deepEqual(reopened.requests.map(q => q.kind), ["document"]);
  }
});

test("review pages receive the exact correction list and source status for the pinned file", () => {
  for (const item of cases) {
    assert.deepEqual(reviewMetadata(item), {
      corrections: snapshot.reviewEvents[item.slug as keyof typeof snapshot.reviewEvents],
      archived: !!item.reportId && !snapshot.items.some(row => row.id === item.reportId && row.sha256 === item.sha256)
    });
    if (item.reportId) assert.equal(reviewMetadata({ ...item, sha256: "0".repeat(64) }).archived, true);
  }
});

test("a new edition requires new observations, independent of order or regenerated metadata", () => {
  const reports = [{ reportId: "a" }, { reportId: "b" }];
  assert.throws(() => requireNewPublication(reports, reports), /--refresh/);
  assert.throws(() => requireNewPublication(reports, reports.slice().reverse()), /--refresh/);
  assert.throws(() => requireNewPublication(reports, reports.slice(1)), /--refresh/);
  assert.doesNotThrow(() => requireNewPublication(reports, [{ reportId: "c" }]));
});

test("a partial same-version comparison explains skipped testing and the remaining gaps", () => {
  const previous = prepareInspection(makeSyntheticReportV3());
  previous.leadArm.conditions.activeInputProbe = false;
  const current = structuredClone(previous);
  current.reportId = "20261220-" + "f".repeat(32);
  current.scannedAt = "2026-12-20T10:00:00.000Z";
  const verdict = compareInspections(previous, current).comparability;
  assert.equal(verdict.status, "partial");
  assert.deepEqual(verdict.reasons, []);
  const decision = publicationComparison(verdict, true);
  assert.equal(decision.comparable, false);
  assert.match(decision.reason, /Neither visit ran the typing test/);
  const missing = { family: "network", reason: "capture ended early", status: "insufficient-evidence" } as const;
  assert.match(publicationComparison({ ...verdict, insufficientEvidence: [missing] }, false).reason, /Network capture/);
  assert.throws(() => publicationComparison({ ...verdict, insufficientEvidence: [] }, false), /explanation/);
});

test("the rendered public edition reproduces every lookup, example and correction offline", () => {
  const originalEdition = publicEdition();
  const packed = packEdition(originalEdition);
  const edition = unpackEdition(packed);
  assert.deepEqual(edition, originalEdition);
  const saved = Buffer.byteLength(JSON.stringify(originalEdition)) - Buffer.byteLength(JSON.stringify(packed));
  assert.ok(saved > 0, "The page keeps all fields without repeating the keys for every row");
  const expected = snapshot.items.map(({ destinations: _d, networkTotalsComplete: _t, networkStatus: _n,
    visitGaps: _g, observations: _o, questions, ...item }) => ({
    ...item, questions: questions.map(({ exampleRequests: _r, topic, question, limit, ...q }) =>
      ({ prompt: { topic, question, limit }, ...q }))
  }));
  assert.deepEqual(edition.publications, expected);
  assert.deepEqual(edition.history, snapshot.history);
  assert.deepEqual(edition.reviewEvents, snapshot.reviewEvents);
  for (const row of [...snapshot.items, ...snapshot.history, ...edition.activities, { domain: "new.example" }]) {
    const original = lookup(row.domain);
    assert.deepEqual(lookupIn(edition, row.domain), {
      ...original, report: expected.find(item => item.id === original.report?.id)
    });
  }
  for (const item of cases) assert.deepEqual(reviewIn(edition, item), reviewMetadata(item));
});

import { serviceLabelV3 } from "./v3/policy-names";
import assert from "node:assert/strict";
import test from "node:test";
import { makeLegacyStoredReportV3, makeSyntheticReportV3 } from "./v3-test-fixtures";
import { verifyReportV3Json } from "./v3/cli/formatters";
import { reportToSarifV3 } from "./v3/cli/sarif";
import { describeVisitComparisonsV3 } from "./v3/comparison-presentation";
import { lookupEntityV3 } from "./v3/entity-catalog";
import { analyzePolicyTextV3, isPolicyDestinationV3, selectPrivacyPolicyUrlV3 } from "./v3/probes/policy-probe";
import { serializeV3ReportForDownload, toPublicScanReportV3 } from "./v3/public-report";
import { diffScanReportsV3 } from "./v3/runtime/watch-diff";
import { observedTrackingEntities } from "./v3/scanner/policy-phase";
import { buildComparisonDeltaV3 } from "./v3/scanner/summary";
import { policyReading, verifyPolicyText } from "./v3/report-evidence";
import { validateScanReportV3 } from "./v3/schema";
import { findingsV3 } from "./v3/findings";

function policy(text: string, observedEntities: string[], truncated = false) {
  const result = analyzePolicyTextV3({
    url: "https://shop.example/privacy",
    text: text + " We keep order information until your order has shipped.".repeat(9),
    observedEntities, truncated
  });
  assert.ok(result);
  return result;
}

test("only recorded tracking services enter the policy name check", () => {
  const [own, tracker] = makeLegacyStoredReportV3().leadArm.network;
  const cdn = { ...tracker, domain: "cdn.jsdelivr.net", registrableDomain: "jsdelivr.net",
    url: "https://cdn.jsdelivr.net/script.js", entity: lookupEntityV3("cdn.jsdelivr.net") };
  assert.equal(cdn.entity?.category, "cdn-infra");
  const blocked = { ...tracker, status: null, shields: { ...tracker.shields, blocked: true } };
  for (const [label, request, expected] of [
    ["sent", tracker, ["Google Analytics"]],
    ["no response", { ...tracker, status: null }, []],
    ["blocked", blocked, []],
    ["worker", { ...tracker, fromServiceWorker: true }, []],
    ["cdn", cdn, []],
    ["first party", { ...tracker, thirdParty: false }, []],
    ["list only", { ...tracker, entity: { ...tracker.entity!, confidence: "shields-list" } }, []],
    ["earlier redirect", { ...blocked, redirectChain: ["https://connect.facebook.net/start"] }, ["Meta Pixel / Facebook"]]
  ] satisfies [string, typeof tracker, string[]][]) {
    const observed = observedTrackingEntities({ network: [own, request, request], cnameCloaks: [] }, "shop.example");
    assert.deepEqual(observed, expected, label);
    assert.deepEqual(policy("We ship orders.", observed).unmentionedEntities, expected, label);
  }
  const cloaked = observedTrackingEntities({ network: [own], cnameCloaks: [{
    host: "track.shop.example", cnameChain: ["criteo.com"], targetDomain: "criteo.com", requestCount: 1,
    entity: { ...lookupEntityV3("criteo.com")!, confidence: "cname-uncloaked" }, shieldsMatched: true
  }] }, "shop.example");
  assert.deepEqual(policy("We ship orders.", cloaked).unmentionedEntities, ["Criteo"]);
});

test("only a successful container script supports checking the Tag Manager name", () => {
  const domain = "www.googletagmanager.com";
  const base = { ...makeLegacyStoredReportV3().leadArm.network[1], entity: lookupEntityV3(domain),
    domain, registrableDomain: "googletagmanager.com", resourceType: "script", status: 200 };
  for (const [path, status, resourceType, expected] of [
    ["/gtag/js", 200, "script", []], ["/gtm.js", 404, "script", []], ["/gtm.js", 200, "image", []],
    ["/gtm.js", 200, "script", ["Google Tag Manager"]]
  ] as const) {
    const row = { ...base, url: "https://" + domain + path, status, resourceType };
    assert.equal(serviceLabelV3("Google Tag Manager", row),
      expected.length ? "Google Tag Manager script path" : "Shared Google tag host");
    assert.equal(serviceLabelV3("Google Tag Manager"), "Shared Google tag host");
    assert.deepEqual(observedTrackingEntities({ network: [row], cnameCloaks: [] }, "shop.example"), expected);
  }
});

test("a definition is not a conflict, a restriction is, and a quote is bound to the entire captured text", () => {
  const report = makeSyntheticReportV3();
  const arm = report.leadArm;
  const heading = "Privacy Policy\n";
  const quote = "We honor GPC.";
  const text = heading + quote + "  What is Global Privacy Control (GPC)?\n" +
    "This policy covers all visitors. ".repeat(18);
  arm.policy = analyzePolicyTextV3({ text, url: "https://shop.example/privacy", observedEntities: [] });
  assert.ok(arm.policy);
  const p = arm.policy;
  assert.deepEqual(p.claims, [{ kind: "honors-gpc", quote, offset: heading.length }]);
  assert.equal(verifyPolicyText(p, text.trim().replace(/\s+/g, " ")), "match");
  assert.equal(verifyPolicyText(p, text + "Extra."), "different");
  assert.equal(verifyPolicyText({ ...p, claims: [{...p.claims[0], offset: 0}] }, text), "passage-mismatch");
  assert.equal(verifyPolicyText({ ...p, truncated: true }, text), "unavailable");
  assert.equal(validateScanReportV3(report).length, 0);
  for (const context of ["However, this is limited to one state.", "We ignore global privacy control.", "For residents of Ohio only."]) {
    arm.policy = policy(quote + " " + context, []);
    const reading = policyReading(arm);
    assert.deepEqual(reading.passages, []);
    assert.deepEqual(reading.review, [{ kind: "honors-gpc", quote, offset: 0 }]);
    const result = findingsV3(report).visits[0].policy!;
    assert.deepEqual(result.claims, []);
    assert.equal(result.review[0].path, "/leadArm/policy/passagesForReview/0");
    assert.ok(!JSON.stringify(result).includes(quote));
  }
  const bad = arm.policy!.passagesForReview![0];
  bad.offset = arm.policy!.textLength;
  assert.ok(validateScanReportV3(report).some(e => e.includes("passagesForReview")));
});

test("an unavailable policy phase or incomplete visit withholds the name comparison", () => {
  const input = makeSyntheticReportV3();
  input.leadArm.policy = policy("We honor GPC.", ["Google Analytics"]);
  for (const gap of ["phase", "scroll", "network", "cname"]) {
    const report = structuredClone(input);
    const arm = report.leadArm;
    if (gap === "phase") arm.phases = arm.phases.filter(p => p.name !== "policy-check");
    else if (gap === "scroll") arm.phases = arm.phases.filter(p => p.name !== "scroll-interaction");
    else if (gap === "network" || gap === "cname") arm.probes[gap].status = "partial";
    const display = toPublicScanReportV3(report, "display");
    assert.equal(policyReading(display.leadArm).comparable, false, gap);
    assert.ok(!display.highlights.some(h => h.category === "policy"), gap);
    const check = findingsV3(display).visits[0].policy;
    assert.equal(check?.names.unmatched, null, gap);
    assert.equal(check?.readable, gap !== "phase", gap);
    assert.equal(check?.claims.length, gap === "phase" ? 0 : 1, gap);
    assert.equal(check?.claims.length, policyReading(display.leadArm).passages.length, gap);
    assert.ok(!reportToSarifV3(report).runs[0].results.some(r => r.ruleId === "SBL-POLICY-GAP"), gap);
  }
});

test("a shared brand or a sibling service does not establish a service name match", () => {
  const google = ["Google Analytics", "Google Tag Manager", "Google Ads / DoubleClick"];
  for (const text of ["We use Google Fonts.", "Our provider is Google.", "Google and GA41."]) {
    assert.deepEqual(policy(text, google).mentionedEntities, []);
    assert.deepEqual(policy(text, ["Google Analytics"]).unmentionedEntities, ["Google Analytics"]);
  }
  assert.deepEqual(policy("We use Google Analytics.", google).mentionedEntities, ["Google Analytics"]);
  assert.deepEqual(policy("We use GA4, GTM and DoubleClick.", google).mentionedEntities, [...google].sort());
  assert.deepEqual(policy("We use Microsoft Clarity.", ["LinkedIn", "Microsoft Advertising", "Microsoft Clarity"]).mentionedEntities,
    ["Microsoft Clarity"]);
  assert.deepEqual(policy("We use HubSpot.", ["HubSpot", "Clearbit"]).mentionedEntities, ["HubSpot"]);
  assert.deepEqual(policy("Meta Pixel.", ["Meta Pixel / Facebook", "WhatsApp"]).mentionedEntities, ["Meta Pixel / Facebook"]);
  assert.deepEqual(policy("Google Fonts.", google, true).unmentionedEntities, []);
});

test("all unmatched names survive export, including changes above 30, while historical limits stay explicit", () => {
  const names = Array.from({ length: 36 }, (_, i) => `Vendor ${i + 1}`);
  const baseline = makeSyntheticReportV3();
  const current = makeSyntheticReportV3({ reportId: "20261216-22222222222222222222222222222222", scannedAt: "2026-12-16T00:00:00.000Z" });
  baseline.leadArm.policy = policy("Privacy notice.", names.slice(0, 31));
  current.leadArm.policy = policy("Privacy notice.", [...names, ...names]);
  const json = serializeV3ReportForDownload(current);
  assert.deepEqual(verifyReportV3Json(json).issues, []);
  const reopened = JSON.parse(json);
  assert.equal(reopened.leadArm.policy.unmentionedEntities.length, 36);
  const result = reportToSarifV3(reopened).runs[0].results.find(r => r.ruleId === "SBL-POLICY-GAP");
  assert.deepEqual(result?.properties?.unmentionedEntities, current.leadArm.policy.unmentionedEntities);
  const diff = diffScanReportsV3(baseline, reopened);
  assert.ok(diff.regressions.some(r => r.kind === "policy-disclosure-regression" && r.title.includes("31 -> 36")));

  delete baseline.leadArm.policy.nameMatching;
  assert.equal(diffScanReportsV3(baseline, current).comparability.families.policy.status, "insufficient-evidence");
  delete current.leadArm.policy.nameMatching;
  baseline.leadArm.policy.unmentionedEntities.length = 30;
  assert.match(toPublicScanReportV3(baseline, "display").highlights.find(h => h.category === "policy")!.title, /at least 30/);
  assert.equal(diffScanReportsV3(baseline, current).comparability.families.policy.status, "insufficient-evidence");
});

test("a DNS coverage gap cannot remove a service from an otherwise valid comparison", () => {
  const report = makeLegacyStoredReportV3();
  const variant = report.comparisonArms[0];
  const arm = report.leadArm;
  const host = "metrics.news.example";
  for (const visit of [arm, variant]) visit.network[1].redirectChain = [`https://${host}/redirect`];
  arm.cnameCloaks = [{
    host, cnameChain: ["criteo.com"], targetDomain: "criteo.com", requestCount: 1,
    entity: { ...lookupEntityV3("criteo.com")!, confidence: "cname-uncloaked" }, shieldsMatched: true
  }];
  arm.summary.cnameCloaksCount = 1;
  const compare = () => buildComparisonDeltaV3(arm, variant, "gpc", report.canonicalDomain);
  assert.ok(compare().entitiesRemoved.includes("Criteo"));
  variant.probes.cname = { status: "partial", reason: "host-cap-reached", omittedCount: 1 };
  report.comparisons = [compare()];
  const delta = toPublicScanReportV3(report).comparisons[0];
  assert.equal(delta.entitiesWithheld, true);
  assert.deepEqual(delta.entitiesRemoved, []);
  assert.equal(delta.requestsDelta, 0);
  assert.match(describeVisitComparisonsV3(report).rows[0].note, /alias check was incomplete/);
});

test("a tutorial or template is not the site's notice, even after a redirect to a policy path", () => {
  const url = "https://shop.example/privacy-policy";
  const genuine = { href: "https://shop.example/legal", text: "Privacy Policy" };
  const text = "Learn how to write a privacy policy for your business. ".repeat(19);
  for (const label of ["How to write a privacy policy", "Privacy Policy Examples", "Privacy notice template", "Privacy policy generator"]) {
    const guide = { href: url, text: label };
    assert.equal(selectPrivacyPolicyUrlV3([guide, genuine], "shop.example", host => host)?.url, genuine.href);
    for (const [title, heading] of [[label, "Privacy Policy"], ["Privacy Policy", label]]) {
      assert.equal(isPolicyDestinationV3({ url, title, headings: [heading], text }, "shop.example", host => host), false);
    }
  }
  assert.equal(isPolicyDestinationV3({ url, title: "Privacy Policy | Example", headings: ["Our privacy policy"],
    text: "We use cookies. See the examples in our guide." }, "shop.example", host => host), true);
});

test("a privacy path alone does not identify a notice or an index of notices", () => {
  const url = "https://shop.example/privacy";
  const check = (title: string, text: string) =>
    isPolicyDestinationV3({ url, title, headings: [title], text }, "shop.example", host => host);
  assert.equal(isPolicyDestinationV3({ url, title: "Privacy center", headings: ["Privacy policy"],
    text: "Choose one of the notices for your product." }, "shop.example", host => host), false);
  const topic = { href: "https://shop.example/issues/privacy", text: "Privacy" };
  const actual = { href: "https://shop.example/policy", text: "Privacy Policy" };
  assert.equal(selectPrivacyPolicyUrlV3([topic, actual], "shop.example", host => host)?.url, actual.href);
  assert.equal(selectPrivacyPolicyUrlV3([topic], "shop.example", host => host), null);
  assert.equal(isPolicyDestinationV3({ url: topic.href, title: "Privacy", headings: ["Privacy policy"],
    text: "Recent stories and statements." }, "shop.example", host => host), false);
  assert.equal(check("Product catalog", "Privacy policy\nShop online."), false);
  assert.equal(isPolicyDestinationV3({ url, title: "Store", headings: ["Products", "Privacy Policy"],
    text: "Choose a product." }, "shop.example", host => host), false);
  assert.equal(check("Privacy Policy Directory", "Select a policy."), false);
  assert.equal(check("Privacy Center", "Choose your privacy policy. ".repeat(30)), false);
  assert.equal(check("Privacy", "Choose a product. ".repeat(60)), false);
  assert.equal(check("Privacy Policy", "We only use cookies with your consent."), true);
  assert.equal(check("Privacy Policy", "You can choose your location. We only store it with permission."), true);
  assert.equal(check("Privacy Policy", "Privacy Policy\n…"), false);
  assert.equal(check("Privacy Policy", "Privacy Policy\nBrief"), false);
  assert.equal(check("Privacy Policy", "Please select a product to view its policy."), false);
  assert.equal(check("Privacy Policy", "Privacy Policy\nLoading full document…"), false);
  assert.equal(check("Privacy Policy", "Select your region\n" + "Read the applicable Privacy Notice\n".repeat(20)), false);
  assert.equal(check("Privacy Policy", "US Privacy Policy\nEU Privacy Policy\nJapan Privacy Notice"), false);
  assert.equal(check("Politique de confidentialité", "Nous utilisons des cookies."), true);
  assert.equal(check("Politique de confidentialitépublique", "Nous utilisons des cookies."), false);
  assert.equal(check("Privacy & Cookie Policy", "We retain order details."), true);
  assert.equal(check("Privacy and Cookies Policy", "We retain order details."), true);
  assert.equal(check("Datenschutzerklärung", "Wir verwenden Cookies."), true);
});

test("older short policy captures stay byte-verifiable without supporting negative claims", () => {
  const original = makeSyntheticReportV3();
  original.provenance.scannerVersion = "sbl-v3.30.0";
  original.leadArm.policy = policy("Privacy notice.", ["Google Analytics"]);
  original.highlights = toPublicScanReportV3(original, "seed").highlights;
  assert.ok(original.highlights.some(h => h.category === "policy"));
  const bytes = JSON.stringify(original);
  const display = toPublicScanReportV3(original, "display");
  assert.equal(display.leadArm.policy, null);
  assert.equal(display.leadArm.probes.policy.reason, "policy-coverage-unverified");
  assert.equal(display.highlights.some(h => h.category === "policy"), false);
  assert.equal(reportToSarifV3(original).runs[0].results.some(r => r.ruleId === "SBL-POLICY-GAP"), false);
  const later = structuredClone(original);
  later.scannedAt = new Date(Date.parse(original.scannedAt) + 86_400_000).toISOString();
  later.leadArm.policy!.unmentionedEntities.push("Criteo");
  const result = diffScanReportsV3(original, later);
  assert.equal(result.comparability.families.policy.status, "insufficient-evidence");
  assert.equal(result.regressions.some(r => r.kind === "policy-disclosure-regression"), false);
  assert.deepEqual(toPublicScanReportV3(original).leadArm.policy, original.leadArm.policy);
  assert.equal(toPublicScanReportV3(original).highlights.some(h => h.category === "policy"), false);
  const downloaded = JSON.parse(serializeV3ReportForDownload(toPublicScanReportV3(original)));
  assert.deepEqual(downloaded.leadArm.policy, original.leadArm.policy);
  assert.equal(downloaded.highlights.some((h: { category: string }) => h.category === "policy"), false);
  assert.equal(JSON.stringify(original), bytes);
  original.provenance.scannerVersion = "sbl-v3.31.0";
  assert.equal(toPublicScanReportV3(original, "display").leadArm.policy, null);
  assert.equal(toPublicScanReportV3(original).highlights.some(h => h.category === "policy"), false);
  original.leadArm.policy.textLength = 4500;
  assert.ok(toPublicScanReportV3(original, "display").leadArm.policy);
  original.leadArm.policy.url = "https://shop.example/issues/privacy/";
  const topic = toPublicScanReportV3(original, "display").leadArm;
  assert.equal(topic.policy, null);
  assert.equal(topic.probes.policy.reason, "policy-destination-unverified");
  assert.equal(toPublicScanReportV3(original).leadArm.policy?.url, original.leadArm.policy.url);
});

test("equal totals cannot hide replacements of a tracking alias or a policy name", () => {
  const left = makeSyntheticReportV3();
  left.leadArm.policy = policy("Privacy notice.", ["Google Analytics"]);
  left.leadArm.cnameCloaks = [{
    host: "one.shop.example", cnameChain: ["criteo.com"], targetDomain: "criteo.com", requestCount: 1,
    entity: { ...lookupEntityV3("criteo.com")!, confidence: "cname-uncloaked" }, shieldsMatched: true
  }];
  left.leadArm.summary.cnameCloaksCount = 1;
  const right = structuredClone(left);
  right.reportId = "20261216-11111111111111111111111111111111";
  right.scannedAt = new Date(Date.parse(left.scannedAt) + 86_400_000).toISOString();
  const alerts = () => diffScanReportsV3(left, right).regressions;
  assert.equal(alerts().length, 0);
  right.leadArm.policy!.unmentionedEntities = ["Criteo"];
  right.leadArm.cnameCloaks[0].host = "two.shop.example";
  assert.match(alerts().find(r => r.kind === "new-cname-cloak")?.detail ?? "", /two\.shop\.example/);
  assert.match(alerts().find(r => r.kind === "policy-disclosure-regression")?.detail ?? "", /Criteo/);
  right.leadArm.cnameCloaks[0].host = "ONE.shop.example";
  assert.ok(!alerts().some(r => r.kind === "new-cname-cloak"));
  left.leadArm.cnameCloaks[0].targetDomain = "a.criteo.com";
  right.leadArm.cnameCloaks[0].targetDomain = "A.CRITEO.com.";
  assert.ok(!diffScanReportsV3(left, right).comparability.notes.some(n => n.includes("CNAME target")));
  right.leadArm.cnameCloaks[0].targetDomain = "b.criteo.com";
  const rotation = diffScanReportsV3(left, right);
  assert.ok(!rotation.regressions.some(r => r.kind === "new-cname-cloak"));
  assert.ok(rotation.comparability.notes.some(n => n.includes("a.criteo.com to b.criteo.com")));
  right.leadArm.cnameCloaks[0].entity.entity = "Different service";
  assert.ok(alerts().some(r => r.kind === "new-cname-cloak"));
  right.leadArm.cnameCloaks[0].entity.entity = left.leadArm.cnameCloaks[0].entity.entity;
  left.leadArm.cnameCloaks[0].targetDomain = "one.github.io";
  right.leadArm.cnameCloaks[0].targetDomain = "two.github.io";
  assert.ok(alerts().some(r => r.kind === "new-cname-cloak"));
  left.leadArm.cnameCloaks[0].targetDomain = "criteo.com";
  right.leadArm.cnameCloaks[0].targetDomain = "criteo.net";
  const retarget = alerts().find(r => r.kind === "new-cname-cloak")!;
  assert.match(retarget.title, /delegations/i);
  assert.match(retarget.detail, /criteo\.net/);
  right.leadArm.probes.cname = { status: "partial", reason: "host-cap-reached" };
  assert.equal(alerts().length, 0);
});

test("ambiguous words neither confirm nor exclude the service, and specific terms take precedence", () => {
  const names = ["Microsoft Clarity", "Plausible", "Twilio Segment", "AppLovin / Adjust", "Snap"];
  const prose = "For clarity, we adjust each segment. This is plausible in a snap.";
  const result = policy(prose, names);
  assert.deepEqual(result.mentionedEntities, []);
  assert.deepEqual(result.unmentionedEntities, []);
  assert.deepEqual(result.uncertainEntities, [...names].sort());
  const specific = policy(prose + " Microsoft Clarity, Plausible Analytics, segment.io, Adjust SDK, Snapchat Ads.", names);
  assert.deepEqual(specific.mentionedEntities, [...names].sort());
  assert.equal(specific.uncertainEntities, undefined);
  const report = makeSyntheticReportV3();
  report.leadArm.policy = result;
  const json = serializeV3ReportForDownload(report);
  assert.deepEqual(verifyReportV3Json(json).issues, []);
  assert.deepEqual(JSON.parse(json).leadArm.policy.uncertainEntities, result.uncertainEntities);
  assert.equal(diffScanReportsV3(report, report).comparability.families.policy.status, "insufficient-evidence");
});

test("recognized advertising names cover product aliases and keep sibling products separate", () => {
  for (const [entity, terms] of Object.entries({
    "Meta Pixel / Facebook": ["Facebook Pixel", "Facebook Ads", "Meta Ads"],
    "X (Twitter)": ["Twitter Ads", "Twitter Pixel", "X (formerly Twitter)", "X Ads"],
    "Snap": ["Snapchat Ads", "Snapchat Pixel"], "Microsoft Advertising": ["Bing Ads", "Microsoft Ads"],
    "Amazon Ads": ["Amazon Advertising"], "Awin affiliate network": ["Awin"]
  })) {
    for (const term of terms) assert.deepEqual(policy("We use " + term, [entity, "ShareASale"]).mentionedEntities, [entity], term);
  }
  const historical = makeSyntheticReportV3();
  historical.provenance.scannerVersion = "sbl-v3.32.0";
  historical.leadArm.policy = {
    ...policy("Privacy notice.", []), nameMatching: "service-specific",
    mentionedEntities: ["Microsoft Clarity"], unmentionedEntities: ["Amazon Ads", "HubSpot"]
  };
  const display = toPublicScanReportV3(historical, "display");
  assert.deepEqual(display.leadArm.policy?.uncertainEntities, ["Microsoft Clarity", "Amazon Ads"]);
  assert.deepEqual(display.leadArm.policy?.unmentionedEntities, ["HubSpot"]);
  assert.deepEqual(historical.leadArm.policy.unmentionedEntities, ["Amazon Ads", "HubSpot"]);
  const finding = reportToSarifV3(historical).runs[0].results.find(r => r.ruleId === "SBL-POLICY-GAP");
  assert.match(finding!.message.text, /HubSpot.*different name/);
  assert.doesNotMatch(finding!.message.text, /Amazon Ads/);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  PAGE_SUBJECT_CAPTURE_LOSS_DETAIL,
  PAGE_SUBJECT_UNVERIFIED_WARNING,
  SUSPECTED_CHALLENGE_OR_SOFT_BLOCK_WARNING
} from "./bot-wall-classifier";
import { createConsentComparisonReport, createGpcComparisonReport, createShieldsComparisonReport } from "./compare-reports";
import { GPC_WORKER_CAPTURE_LOSS_WARNING } from "./gpc-injection";
import type { CorpusStats } from "./corpus-stats";
import { validateReportPresentation } from "./report-consistency";
import { displayableScreenshot } from "./report-insights";
import { buildFindings } from "./report-findings";
import { buildReportHeadline, reportPageTitle, type ReportHeadline } from "./report-headline";
import { publishedReportCorrections } from "./published-report-corrections";
import { ledgerPinnedReportView } from "./pinned-reports";
import { INVALID_UPSTREAM_RESPONSE_WARNING } from "./scan-runtime";
import { evaluateQuality } from "./scan-report-v2-evaluators";
import { R2_NAVIGATION_STATUS_UNREPRESENTABLE } from "./scan-report-v2-http-status";
import { makeConsentInterventionReportV2R2, makePublicSingleReportV2R2 } from "./scan-report-v2-r2-fixtures";
import { viewFromV1Report, viewFromV2 } from "./scan-report-views";
import {
  SCAN_REPORT_SCHEMA_VERSION,
  type DomainSummary,
  type FingerprintDetectionSummary,
  type NetworkRequestRecord,
  type PixelEventSummary,
  type ScanResult
} from "./types";

test("a censored run's Shields subhead states the evaluated denominator exactly", () => {
  // Latent-branch guard: no committed report currently reaches the Shields
  // headline, so only a synthetic wire pins this copy. The numerator is
  // recounted from retained request rows and keeps the censoring hedge; the
  // evaluated count is the engine's own route-time counter, which
  // request-capture censoring cannot truncate, so it must never render as a
  // "retained" floor. The fixture's raw digits (2416) and the expected
  // literal ("2,416") differ by construction, and the retained total (3000)
  // differs from both counts.
  const wire = makePublicSingleReportV2R2();
  wire.run.verificationFacts = {
    shields: {
      method: "shields-engine-status@1",
      engineLoaded: true,
      applied: false,
      requestsEvaluated: 2416,
      requestsMatched: 1204,
      requestsActuallyBlocked: 0,
      phaseId: 0
    }
  };
  wire.run.summary = {
    ...wire.run.summary,
    counts: { ...wire.run.summary.counts, totalRequests: 3000, shieldsBlockedRequests: 1204 }
  };
  const view = viewFromV2(wire, 2);
  const run = view.runs[0];
  run.quality.byFamily = {
    ...(run.quality.byFamily ?? {}),
    requests: { outcome: "censored", reasons: ["budget-exhausted:public-request-records"] }
  };
  const headline = buildReportHeadline(view);
  // A censored count opens the headline too, so it opens in upper case.
  assert.equal(headline.headline, "At least 1,204 retained requests in this visit matched Brave Shields filter lists.");
  assert.match(
    headline.subhead,
    /^At least 1,204 retained requests matched while loading normally, out of 2,416 requests the engine evaluated\./,
    "the numerator keeps its retained-floor hedge and the denominator stays exact"
  );
  assert.doesNotMatch(
    headline.subhead,
    /retained (?:before request capture stopped )?requests the engine evaluated|(?:at least |≥)2,416/,
    "the evaluated denominator must never inherit the capture-loss hedge"
  );
});

test("only inline data-URI screenshots are displayable; uploaded URLs never render", () => {
  const png =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  assert.equal(displayableScreenshot(png), png);
  assert.equal(displayableScreenshot("data:image/jpeg;base64,AAAA"), null);
  assert.equal(displayableScreenshot("data:image/png;base64,iVBORw0KGgo="), null);
  // An uploaded report's screenshot field must never drive a network request
  // or execute anything in the viewer's browser.
  assert.equal(displayableScreenshot("https://attacker.example/beacon.png"), null);
  assert.equal(displayableScreenshot("//attacker.example/beacon.png"), null);
  assert.equal(displayableScreenshot("javascript:alert(1)"), null);
  assert.equal(displayableScreenshot("data:text/html;base64,PGh0bWw+"), null);
  assert.equal(displayableScreenshot("data:image/svg+xml;base64,AAAA"), null);
  assert.equal(displayableScreenshot(null), null);
  assert.equal(displayableScreenshot(undefined), null);
});

test("leads with named platforms and strips the www prefix", () => {
  const result = makeResult({
    firstPartyDomain: "www.shop.example",
    domains: [
      makeTrackerDomain("google-analytics.com", 6, "Google", "analytics / advertising"),
      makeTrackerDomain("facebook.net", 4, "Meta", "social / advertising pixel")
    ],
    thirdPartyRequests: 10,
    thirdPartyDomains: 2
  });

  const headline = buildReportHeadline(viewFromV1Report(result));

  assert.equal(headline.domain, "shop.example");
  assert.equal(headline.tone, "warn");
  assert.match(headline.headline, /shop\.example contacted catalogued Google and Meta domains during this visit\./);
  assert.equal(headline.stats[0].value, "2");
});

test("headlines name the stable site instead of a redacted subdomain marker", () => {
  const result = makeResult({ firstPartyDomain: "www.{label}.clevelandclinic.org" });
  const headline = buildReportHeadline(viewFromV1Report(result));
  assert.equal(headline.domain, "clevelandclinic.org");
  assert.equal(headline.headline.includes("{label}"), false);
});

test("same-organization infrastructure is not headlined as an outside recipient", () => {
  const result = makeResult({
    firstPartyDomain: "youtube.com",
    domains: [makeTrackerDomain("stats.g.doubleclick.net", 4, "Google", "advertising")],
    thirdPartyRequests: 4,
    thirdPartyDomains: 1
  });

  const headline = buildReportHeadline(viewFromV1Report(result));
  assert.match(headline.headline, /youtube\.com contacted catalogued services on separate Google domains/);
  assert.match(headline.subhead, /not evidence of disclosure to an outside company/);
  assert.doesNotMatch(headline.headline, /told Google|shared this visit|outside company/);
});

test("escalates to alarm when three or more major platforms appear", () => {
  const result = makeResult({
    firstPartyDomain: "news.example",
    domains: [
      makeTrackerDomain("google-analytics.com", 6, "Google", "analytics"),
      makeTrackerDomain("facebook.net", 4, "Meta", "social / advertising pixel"),
      makeTrackerDomain("analytics.tiktok.com", 3, "TikTok", "advertising"),
      makeTrackerDomain("ads.linkedin.com", 2, "LinkedIn", "advertising")
    ],
    thirdPartyRequests: 15,
    thirdPartyDomains: 4
  });

  const headline = buildReportHeadline(viewFromV1Report(result));
  assert.equal(headline.tone, "alarm");
  assert.match(headline.headline, /news\.example contacted catalogued domains of Google, Meta and TikTok and 1 more platform during this visit\./);
});

test("falls back to a tracking-company count when no major platform matches", () => {
  const result = makeResult({
    firstPartyDomain: "store.example",
    domains: [
      makeTrackerDomain("hotjar.com", 5, "Hotjar", "session replay / behavior analytics"),
      makeTrackerDomain("segment.com", 3, "Segment", "customer data platform")
    ],
    thirdPartyRequests: 8,
    thirdPartyDomains: 2
  });

  const headline = buildReportHeadline(viewFromV1Report(result));
  assert.match(headline.headline, /store\.example contacted 2 distinct catalogued tracking-related services during this visit\./);
  // Hotjar is catalogued as session replay; the copy must keep the domain match
  // separate from a claim that recording actually happened.
  assert.match(headline.subhead, /catalogued session-replay service appeared/);
  assert.doesNotMatch(headline.subhead, /can record how you move/);
});

test("treats operational-only services as not tracking", () => {
  const result = makeResult({
    firstPartyDomain: "app.example",
    domains: [
      makeTrackerDomain("sentry.io", 2, "Sentry", "error monitoring"),
      makeTrackerDomain("newrelic.com", 2, "New Relic", "performance monitoring")
    ],
    thirdPartyRequests: 4,
    thirdPartyDomains: 2
  });

  const headline = buildReportHeadline(viewFromV1Report(result));
  assert.equal(headline.tone, "info");
  assert.match(headline.headline, /app\.example contacted 2 cross-site hosts/);
});

test("an unclassified major-platform service is identified but never promoted to a tracking headline", () => {
  const result = makeResult({
    firstPartyDomain: "app.example",
    domains: [makeTrackerDomain("experiment.example", 3, "Google", "experimentation")],
    thirdPartyRequests: 3,
    thirdPartyDomains: 1
  });

  const headline = buildReportHeadline(viewFromV1Report(result));
  assert.equal(headline.tone, "info");
  assert.match(headline.headline, /app\.example contacted 1 cross-site host/);
  assert.doesNotMatch(`${headline.headline} ${headline.subhead}`, /catalogued Google|tracking-related service/);
});

test("a historical nontracking CNAME alias prevents a reassuring absence headline", () => {
  const result = makeResult({ firstPartyDomain: "app.example" });
  result.cnameCloaks = [
    {
      host: "errors.app.example",
      cname: "ingest.sentry.io",
      tracker: {
        domain: "sentry.io",
        entity: "Sentry",
        category: "error monitoring",
        confidence: "curated"
      }
    }
  ];

  const headline = buildReportHeadline(viewFromV1Report(result));
  assert.equal(headline.tone, "info");
  assert.equal(headline.semantic.reassuring, false);
  assert.match(headline.headline, /produced evidence that needs context/);
  assert.doesNotMatch(`${headline.headline} ${headline.subhead}`, /few catalogued|No cross-site hosts/);
});

test("a quiet r2 run whose only incomplete detector recorded no capture loss names that check, not a signal", () => {
  // wikipedia.org's committed r2 pair: every count zero, every detector
  // complete except privacy-policy "unsupported", which the scanner writes
  // with NO capture loss when the page offers no discoverable policy link.
  // report-facts closes calm on any non-complete detector, and the fallback
  // then asserted "retained an informational signal" as the headline, the
  // JSON-LD description and the share card, above a green "few review
  // signals" bottom line and eight ok cards, with no policy card to point at.
  const report = makePublicSingleReportV2R2();
  for (const id of Object.keys(report.run.detectors) as Array<keyof typeof report.run.detectors>) {
    report.run.detectors[id] = { version: report.run.detectors[id].version, status: "complete" };
  }
  report.run.detectors["privacy-policy"] = {
    ...report.run.detectors["privacy-policy"],
    status: "unsupported",
    reason: "unsupported"
  };
  const view = viewFromV2(report, 2);
  const { facts, headline, findings, violations } = validateReportPresentation(view);
  assert.equal(facts.display.strongestObservedSeverity, "ok");
  assert.equal(facts.display.calmEligible, false, "the fixture must reach the calm-ineligible tail");
  assert.deepEqual(facts.display.censorshipNotes, [], "the fixture must carry no capture loss");
  assert.equal(findings.find((finding) => finding.id === "bottom-line")?.icon, "check");
  assert.equal(findings.some((finding) => finding.id === "privacy-policy"), false);

  assert.equal(headline.tone, "info");
  assert.equal(headline.semantic.story, "incomplete-evidence");
  assert.equal(headline.semantic.reassuring, false);
  assert.match(headline.headline, /completed measurements recorded no listed activity, but the privacy-policy check did not apply to this page\./);
  assert.match(headline.subhead, /^The request log recorded no cross-site hosts/);
  assert.match(headline.subhead, /unproven here rather than shown to be absent/);
  assert.doesNotMatch(`${headline.headline} ${headline.subhead}`, /informational signal|needs context|few catalogued/);
  assert.deepEqual(headline.semantic.absenceClaims, [
    "third-party-services",
    "named-platforms",
    "third-party-cookies",
    "fingerprint-apis"
  ]);
  assert.ok(headline.compactSubhead && headline.compactSubhead.length <= 300, "the social card needs a fitting restatement");
  assert.match(headline.compactSubhead, /privacy-policy check did not apply to this page/);
  assert.deepEqual(violations, []);
});

test("every silent detector status is named by what the ledger recorded", () => {
  // The fixture default: two probe-disabled detectors and no capture loss.
  // Both are named with their status; nothing is called a signal.
  const skipped = buildReportHeadline(viewFromV2(makePublicSingleReportV2R2(), 2));
  assert.equal(skipped.semantic.story, "incomplete-evidence");
  assert.match(skipped.headline, /but the synthetic-input check was skipped and the privacy-policy check was skipped\./);
  assert.doesNotMatch(`${skipped.headline} ${skipped.subhead}`, /informational signal|needs context/);

  const failed = makePublicSingleReportV2R2();
  for (const id of Object.keys(failed.run.detectors) as Array<keyof typeof failed.run.detectors>) {
    failed.run.detectors[id] = { version: failed.run.detectors[id].version, status: "complete" };
  }
  failed.run.detectors["consent-banner"] = { ...failed.run.detectors["consent-banner"], status: "failed", reason: "scan-failed" };
  const failedHeadline = buildReportHeadline(viewFromV2(failed, 2));
  assert.match(failedHeadline.headline, /but the consent-banner check did not finish\./);
  assert.doesNotMatch(`${failedHeadline.headline} ${failedHeadline.subhead}`, /informational signal|needs context/);
});

test("flags a GPC comparison that barely changed as an alarm", () => {
  const baseline = makeResult({
    firstPartyDomain: "www.amazon.com",
    domains: [makeTrackerDomain("amazon-adsystem.com", 200, "Amazon", "advertising")],
    thirdPartyRequests: 420,
    thirdPartyDomains: 40
  });
  const variant = makeResult({
    firstPartyDomain: "www.amazon.com",
    domains: [makeTrackerDomain("amazon-adsystem.com", 195, "Amazon", "advertising")],
    thirdPartyRequests: 415,
    thirdPartyDomains: 40
  });

  const headline = buildReportHeadline(viewFromV1Report(gpcPair(baseline, variant)));
  assert.equal(headline.tone, "alarm");
  // V1 records configuration but no readback, so the headline must not claim
  // that the signal was verified as received or applied.
  assert.match(headline.headline, /amazon\.com still contacted 1 distinct catalogued tracking-related service with a privacy signal configured\./);
  assert.match(headline.subhead, /do not sell or share/);
  assert.match(headline.subhead, /versus 420 without the signal/);
  // The lead finding quotes the GPC-on visit's numbers, so the evidence
  // switcher must open on that arm.
  assert.equal(headline.focusArm, "variant");
});

test("phrases a GPC comparison that loaded more as 'more', not a negative percent", () => {
  const baseline = makeResult({
    firstPartyDomain: "www.shop.example",
    domains: [makeTrackerDomain("ads.example", 100, "AdCo", "advertising")],
    thirdPartyRequests: 100,
    thirdPartyDomains: 10
  });
  const variant = makeResult({
    firstPartyDomain: "www.shop.example",
    domains: [makeTrackerDomain("ads.example", 110, "AdCo", "advertising")],
    thirdPartyRequests: 110,
    thirdPartyDomains: 10
  });

  const headline = buildReportHeadline(viewFromV1Report(gpcPair(baseline, variant)));
  assert.equal(headline.tone, "alarm");
  // Side-by-side numbers, never a computed "down just -10%" phrase.
  assert.match(headline.subhead, /110 third-party requests, versus 100 without the signal/);
  assert.doesNotMatch(headline.subhead, /down just/);
  assert.doesNotMatch(headline.subhead, /-\d/);
});

test("a GPC pair that did not move says so, instead of claiming a difference", () => {
  // This family fires when the signal did NOT reduce anything, so equal counts
  // are squarely in scope. cdc.gov published "An observed difference for this
  // pair of visits" over 4 versus 4: a hedge that asserts the very thing the
  // numbers deny. The limitation must survive in both branches, because a
  // request count cannot show whether a sale stopped either way.
  const same = () =>
    makeResult({
      firstPartyDomain: "www.shop.example",
      domains: [makeTrackerDomain("ads.example", 4, "AdCo", "advertising")],
      thirdPartyRequests: 4,
      thirdPartyDomains: 1
    });

  const headline = buildReportHeadline(viewFromV1Report(gpcPair(same(), same())));
  assert.match(headline.subhead, /4 third-party requests, versus 4 without the signal/);
  assert.match(headline.subhead, /Both visits had the same request count and matched service names/);
  assert.doesNotMatch(
    headline.subhead,
    /An observed difference/,
    "equal counts must not be described as a difference"
  );
  assert.match(
    headline.subhead,
    /Request counts cannot show whether data sales stopped/,
    "the limitation is the half that must survive in both branches"
  );
});

test("a GPC comparison that pulled back keeps its number but never reassures over the board it leads", () => {
  // The >= 50% branch fires only when the baseline visit made off-site
  // requests, and the findings board rates any nonzero third-party count at
  // least "info", which makes its bottom line an alert. A "calm" tone here is
  // therefore "quiet-copy-over-loud-finding" by construction: this pair is
  // below every warn threshold (1 tracking entity, 10 hosts, no cookies), the
  // shape the old severity check could not see, and it rendered green over
  // "this visit has review-worthy signals". Build the board the page renders
  // (the same derivation validateReportPresentation uses) and hold the two
  // together, with the production corpus absent and present.
  const baseline = makeResult({
    firstPartyDomain: "respectful.example",
    domains: [makeTrackerDomain("ads.example", 100, "AdCo", "advertising")],
    thirdPartyRequests: 100,
    thirdPartyDomains: 10
  });
  const variant = makeResult({
    firstPartyDomain: "respectful.example",
    domains: [],
    thirdPartyRequests: 0,
    thirdPartyDomains: 0
  });

  const view = viewFromV1Report(gpcPair(baseline, variant));
  const { facts, headline, findings, violations } = validateReportPresentation(view);
  const bottomLine = findings.find((finding) => finding.id === "bottom-line");
  assert.equal(facts.arms?.baseline.strongestObservedSeverity, "info", "fixture must sit below the warn threshold");
  assert.equal(bottomLine?.icon, "alert", "a baseline with off-site requests is an alert board");
  assert.deepEqual(violations, []);
  assert.equal(headline.semantic.reassuring, false);
  assert.equal(headline.tone, "info");
  assert.equal(
    headline.headline,
    "respectful.example made 100% fewer off-site requests (100 → 0) in the visit configured with a privacy signal."
  );
  assert.match(headline.subhead, /not proof the site honors or received the signal/);
  assert.match(headline.subhead, /Cards show the visit without the signal/);
  assert.ok(headline.subhead.length <= 300, `subhead must fit the social card: ${headline.subhead.length}`);

  const withCorpus = validateReportPresentation(view, makeCorpus(60));
  assert.equal(withCorpus.findings.find((finding) => finding.id === "bottom-line")?.icon, "alert");
  assert.deepEqual(withCorpus.violations, []);
});

test("a large GPC reduction over a still-loud pair is not reassuring", () => {
  // Regression: theguardian.com went 641 -> 160 third-party requests with GPC,
  // which cleared the >=50% branch and rendered a CALM (semantic.reassuring)
  // headline directly above 20 catalogued tracking entities and 158 third-party
  // cookie records. report-consistency calls that "quiet-copy-over-loud-finding"
  // and nothing enforces the rule at render time, so the tone itself must not
  // reassure while either arm carries a review-worthy signal of its own.
  const baseline = makeResult({
    firstPartyDomain: "heavy.example",
    domains: [makeTrackerDomain("ads.example", 400, "AdCo", "advertising")],
    thirdPartyRequests: 400,
    thirdPartyDomains: 40,
    thirdPartyCookies: 30
  });
  const variant = makeResult({
    firstPartyDomain: "heavy.example",
    domains: [makeTrackerDomain("ads.example", 100, "AdCo", "advertising")],
    thirdPartyRequests: 100,
    thirdPartyDomains: 32,
    thirdPartyCookies: 25
  });

  const headline = buildReportHeadline(viewFromV1Report(gpcPair(baseline, variant)));
  // The measured reduction is still reported; only the reassurance is withheld.
  assert.match(headline.headline, /made 75% fewer off-site requests \(400 → 100\) in the visit configured with a privacy signal\./);
  assert.equal(headline.tone, "info");
  assert.equal(headline.semantic.reassuring, false);
  assert.match(headline.subhead, /Both visits recorded activity worth reviewing/);
  assertPairShareTextCarriesNoChips(headline);
});

test("a GPC reduction says \"Both visits\" only when each visit carries a review signal, and names the one that does", () => {
  // "Both" was decided with some(): a pair whose GPC-on visit recorded
  // nothing was told both visits recorded review-worthy activity, above a
  // board whose bottom line for that visit said nothing ranked worth checking.
  const loud = () =>
    makeResult({
      firstPartyDomain: "onesided.example",
      domains: [makeTrackerDomain("ads.example", 400, "AdCo", "advertising")],
      thirdPartyRequests: 400,
      thirdPartyDomains: 40,
      thirdPartyCookies: 30
    });
  const quiet = (thirdPartyRequests: number) =>
    makeResult({
      firstPartyDomain: "onesided.example",
      domains: [],
      thirdPartyRequests,
      thirdPartyDomains: thirdPartyRequests === 0 ? 0 : 1
    });

  const baselineOnly = buildReportHeadline(viewFromV1Report(gpcPair(loud(), quiet(0))));
  assert.match(baselineOnly.subhead, /The visit without the signal recorded activity worth reviewing/);
  // No claim about the other visit either way: its board weighs cards this sentence does not read.
  assert.doesNotMatch(baselineOnly.subhead, /Both visits|Only the visit/);
  assert.ok(baselineOnly.subhead.length <= 300, `subhead must fit the social card: ${baselineOnly.subhead.length}`);

  const both = buildReportHeadline(viewFromV1Report(gpcPair(loud(), { ...loud(), summary: { ...loud().summary, thirdPartyRequests: 100 } })));
  assert.match(both.subhead, /Both visits recorded activity worth reviewing/);
  assert.ok(both.subhead.length <= 300, `subhead must fit the social card: ${both.subhead.length}`);
});

test("the GPC alarm counts tracking companies from the GPC-on visit, not the baseline", () => {
  // Baseline (GPC off) saw three tracking companies; the GPC-on visit saw one.
  // The alarm sentence describes the GPC-on visit, so it must say one.
  const baseline = makeResult({
    firstPartyDomain: "www.shop.example",
    domains: [
      makeTrackerDomain("ads.example", 100, "AdCo", "advertising"),
      makeTrackerDomain("pixels.example", 40, "PixelCo", "advertising"),
      makeTrackerDomain("metrics.example", 20, "MetricCo", "analytics")
    ],
    thirdPartyRequests: 200,
    thirdPartyDomains: 12
  });
  const variant = makeResult({
    firstPartyDomain: "www.shop.example",
    domains: [makeTrackerDomain("ads.example", 90, "AdCo", "advertising")],
    thirdPartyRequests: 180,
    thirdPartyDomains: 8
  });

  const headline = buildReportHeadline(viewFromV1Report(gpcPair(baseline, variant)));
  assert.equal(headline.tone, "alarm");
  // Asserted on the HEADLINE, which is where the service count now lives: the
  // subhead stopped restating it so the claim would fit the 300-character card
  // bound. Pointing the negative assertion at the subhead too would have left a
  // pattern that can no longer appear there, i.e. a guard that passes because
  // it cannot fail.
  assert.match(headline.headline, /contacted 1 distinct catalogued tracking-related service\b/);
  assert.doesNotMatch(headline.headline, /still/);
  assert.doesNotMatch(headline.headline, /3 distinct catalogued tracking-related services/);
  // The stat chips and share text sit next to the sentence, so they must quote
  // the same GPC-on visit, not the baseline's three companies.
  assert.equal(headline.stats.find((stat) => stat.label.includes("tracking-service"))?.value, "1");
  assert.match(headline.shareText, /1 tracking-service entity/);
  assert.doesNotMatch(headline.shareText, /3 tracking-service entities/);
});

test("the GPC alarm is not raised from baseline-only tracking companies", () => {
  // Every catalogued tracker disappeared in the GPC-on visit even though the
  // request-count reduction is small; the old code read the baseline's
  // entities and would still have alarmed "still contacted 1 tracking company".
  const baseline = makeResult({
    firstPartyDomain: "www.shop.example",
    domains: [makeTrackerDomain("ads.example", 100, "AdCo", "advertising")],
    thirdPartyRequests: 100,
    thirdPartyDomains: 10
  });
  const variant = makeResult({
    firstPartyDomain: "www.shop.example",
    domains: [],
    thirdPartyRequests: 90,
    thirdPartyDomains: 9
  });

  const headline = buildReportHeadline(viewFromV1Report(gpcPair(baseline, variant)));
  assert.doesNotMatch(headline.subhead, /still contacted/);
});

test("frames a Shields comparison as the observed paired-visit difference", () => {
  const baseline = makeResult({
    firstPartyDomain: "heavy.example",
    domains: [makeTrackerDomain("ads.example", 60, "AdCo", "advertising")],
    totalRequests: 100,
    thirdPartyRequests: 60,
    thirdPartyDomains: 12
  });
  const variant = makeResult({
    firstPartyDomain: "heavy.example",
    domains: [makeTrackerDomain("ads.example", 5, "AdCo", "advertising")],
    totalRequests: 45,
    thirdPartyRequests: 5,
    thirdPartyDomains: 2
  });

  const headline = buildReportHeadline(viewFromV1Report(shieldsPair(baseline, variant)));
  assert.equal(headline.tone, "warn");
  assert.match(headline.headline, /heavy\.example recorded 55 fewer third-party requests in the visit configured for Brave-list blocking\./);
  assert.doesNotMatch(headline.headline, /would/);
  // Pair-framed with lead-run stat chips: the switcher default stays on the
  // lead (baseline) run, so no focus arm is declared.
  assert.equal(headline.focusArm, undefined);
  assertPairShareTextCarriesNoChips(headline);
});

/**
 * A pair-framed headline states a difference between two visits, while its
 * stat chips are one arm's counts with no arm label. The page captions them
 * ("Baseline visit"); the share text travels alone, so placing them after the
 * difference sentence read as the blocking or GPC visit's numbers.
 */
function assertPairShareTextCarriesNoChips(headline: ReportHeadline): void {
  assert.equal(headline.semantic.runScope, "pair");
  assert.ok(headline.stats.length > 0, "the fixture must carry chips for the share text to omit");
  for (const stat of headline.stats) {
    assert.equal(
      headline.shareText.includes(`${stat.value} ${stat.label}`),
      false,
      `pair-scoped share text quoted an unlabeled chip: ${headline.shareText}`
    );
  }
  assert.ok(headline.shareText.startsWith(`${headline.headline} ${headline.caveat}`));
}

test("a Shields headline names no remaining difference when direct blocks exceed the reduction", () => {
  const baseline = makeResult({
    firstPartyDomain: "heavy.example",
    domains: [makeTrackerDomain("ads.example", 30, "AdCo", "advertising")],
    totalRequests: 100,
    thirdPartyRequests: 30
  });
  const variant = makeResult({
    firstPartyDomain: "heavy.example",
    domains: [makeTrackerDomain("ads.example", 23, "AdCo", "advertising")],
    totalRequests: 90,
    thirdPartyRequests: 23
  });
  variant.summary = { ...variant.summary, shieldsBlockedRequests: 24 };
  variant.conditions = {
    ...variant.conditions,
    shieldsMode: "block-simulation",
    adblock: { active: true, source: "brave-default", lists: 5, fetchedAt: new Date(0).toISOString() }
  };
  const headline = buildReportHeadline(viewFromV1Report(shieldsPair(baseline, variant)));
  assert.match(headline.headline, /7 fewer third-party requests/);
  assert.match(headline.subhead, /directly blocked 24 requests across all hosts/);
  assert.doesNotMatch(headline.subhead, /the remaining difference/);
  // The social card carries the same case, not the remainder wording.
  assert.match(headline.compactSubhead ?? "", /directly blocked 24 requests across all hosts/);
  assert.doesNotMatch(headline.compactSubhead ?? "", /may also include prevented follow-on requests/);

  // Equal: the remainder is zero, so neither surface points at one.
  variant.summary = { ...variant.summary, shieldsBlockedRequests: 7 };
  const equal = buildReportHeadline(viewFromV1Report(shieldsPair(baseline, variant)));
  assert.match(equal.subhead, /directly blocked 7 requests across all hosts/);
  assert.match(equal.compactSubhead ?? "", /directly blocked 7 requests across all hosts/);
  assert.doesNotMatch(`${equal.subhead} ${equal.compactSubhead}`, /remaining difference|may also include prevented/);
});

test("a Shields comparison names the direct engine blocks separately from the reduction", () => {
  const baseline = makeResult({
    firstPartyDomain: "heavy.example",
    domains: [makeTrackerDomain("ads.example", 60, "AdCo", "advertising")],
    totalRequests: 100,
    thirdPartyRequests: 60
  });
  const variant = makeResult({
    firstPartyDomain: "heavy.example",
    domains: [],
    totalRequests: 45,
    thirdPartyRequests: 5
  });
  variant.summary = { ...variant.summary, shieldsBlockedRequests: 12 };
  variant.conditions = {
    ...variant.conditions,
    shieldsMode: "block-simulation",
    adblock: { active: true, source: "brave-default", lists: 5, fetchedAt: new Date(0).toISOString() }
  };

  const headline = buildReportHeadline(viewFromV1Report(shieldsPair(baseline, variant)));
  assert.match(headline.headline, /55 fewer third-party requests/);
  // The direct-abort count and the total reduction are different measurements
  // and must appear as two separately-labeled numbers, never blended.
  assert.match(headline.subhead, /directly blocked 12 requests/);
  // The residual is NOT established to be follow-on prevention: it can also be
  // ordinary run variance, so the wording must stay hedged.
  assert.match(headline.subhead, /may include follow-on requests/);
  assert.match(headline.subhead, /run-to-run variance/);
  assert.doesNotMatch(headline.subhead, /the rest never started/);
});

test("comparison framings are refused when an arm failed, is capped, or mismatches", () => {
  const trackerDomains = [makeTrackerDomain("ads.example", 60, "AdCo", "advertising")];

  // Capped baseline: the Shields story must not be told from truncated counts.
  const cappedBaseline = makeResult({
    firstPartyDomain: "heavy.example",
    domains: trackerDomains,
    totalRequests: 1000,
    thirdPartyRequests: 60
  });
  const shieldsVariant = makeResult({ firstPartyDomain: "heavy.example", totalRequests: 45, thirdPartyRequests: 5 });
  const cappedHeadline = buildReportHeadline(viewFromV1Report(shieldsPair(cappedBaseline, shieldsVariant)));
  assert.doesNotMatch(cappedHeadline.headline, /fewer third-party requests with Brave-list blocking on/);

  // Failed GPC variant: the pair supports no signal story.
  const gpcBaseline = makeResult({ firstPartyDomain: "shop.example", domains: trackerDomains, thirdPartyRequests: 100 });
  const failedVariant = makeResult({ firstPartyDomain: "shop.example", thirdPartyRequests: 0, status: 403 });
  const gpcHeadline = buildReportHeadline(viewFromV1Report(gpcPair(gpcBaseline, failedVariant)));
  assert.doesNotMatch(gpcHeadline.headline, /privacy signal/);

  // Mismatched consent subject: the click story must not be told across sites.
  const acceptRun = {
    ...makeResult({ firstPartyDomain: "shop.example", domains: trackerDomains, thirdPartyRequests: 30 }),
    consentInteraction: { mode: "accept-all" as const, clicked: true, cmp: "OneTrust" }
  };
  const strayRejectRun = {
    ...makeResult({
      firstPartyDomain: "other.example",
      domains: [makeTrackerDomain("google-analytics.com", 3, "Google", "analytics")],
      thirdPartyRequests: 6
    }),
    consentInteraction: { mode: "reject-all" as const, clicked: true, cmp: "OneTrust" }
  };
  const consentHeadline = buildReportHeadline(viewFromV1Report(consentPair(acceptRun, strayRejectRun)));
  assert.doesNotMatch(consentHeadline.headline, /Reject-all visit/);
});

test("request capture loss cannot produce a comparative GPC headline", () => {
  const captureLossWarnings = [
    GPC_WORKER_CAPTURE_LOSS_WARNING,
    INVALID_UPSTREAM_RESPONSE_WARNING,
    "The scan stopped opening additional proxy requests after reaching its connection and target safety budget."
  ];

  for (const warning of captureLossWarnings) {
    const baseline = makeResult({
      firstPartyDomain: "shop.example",
      domains: [makeTrackerDomain("ads.example", 100, "AdCo", "advertising")],
      thirdPartyRequests: 100,
      thirdPartyDomains: 10
    });
    const incompleteVariant = makeResult({
      firstPartyDomain: "shop.example",
      thirdPartyRequests: 0,
      thirdPartyDomains: 0
    });
    incompleteVariant.warnings = [warning];

    const headline = buildReportHeadline(viewFromV1Report(gpcPair(baseline, incompleteVariant)));
    assert.doesNotMatch(headline.headline, /privacy signal/, warning);
    assert.doesNotMatch(headline.subhead, /100% lower|100 → 0|versus 100 without the signal/, warning);
    assert.equal(headline.focusArm, undefined, warning);
  }
});

test("listener detections whose origins are same-site per the request log claim nothing", () => {
  const sameSiteDomain: DomainSummary = {
    domain: "verified.shop.example",
    requests: 3,
    thirdParty: false,
    tracker: null,
    statuses: [200],
    resourceTypes: ["script"]
  };
  const result = makeResult({
    firstPartyDomain: "www.shop.example",
    domains: [sameSiteDomain],
    thirdPartyRequests: 0,
    thirdPartyDomains: 0,
    fingerprintDetections: [makeInputMonitoringDetection(["https://verified.shop.example"])]
  });

  const headline = buildReportHeadline(viewFromV1Report(result));
  assert.doesNotMatch(headline.headline, /fingerprint-like browser API patterns/);
  assert.doesNotMatch(headline.subhead, /keyboard input/);
  assert.equal(headline.tone, "info", "other optional evidence is unrecorded");
  assert.equal(headline.semantic.story, "incomplete-evidence");
});

test("cross-site input monitoring keeps the probe headline with listener wording", () => {
  const result = makeResult({
    firstPartyDomain: "www.shop.example",
    domains: [],
    thirdPartyRequests: 0,
    thirdPartyDomains: 0,
    fingerprintDetections: [makeInputMonitoringDetection(["https://recorder.example.net"])]
  });

  const headline = buildReportHeadline(viewFromV1Report(result));
  assert.match(headline.headline, /matched an interaction-monitoring signal involving a cross-site script/);
  assert.equal(headline.semantic.story, "listener-coverage");
  // The evidence is listener registration, not observed capture, so the
  // wording must not say the script "watched" input.
  assert.match(headline.subhead, /[Ll]isteners that could observe typing-related input were registered/);
  assert.doesNotMatch(headline.headline, /fingerprint-like browser API/);
  assert.doesNotMatch(headline.subhead, /watched/);
  // Chain attribution only: a first-party registrant delegating through a
  // third-party helper produces identical wire evidence, so the copy must not
  // say the cross-site script registered the listeners.
  assert.doesNotMatch(`${headline.headline} ${headline.subhead}`, /(cross-site|third-party) script registered/i);
  assert.match(headline.subhead, /call chain that included a cross-site script/);
});

test("the secondary extras clause states chain attribution through the real builder", () => {
  // The extras clause is a different compiled string from the listener-coverage
  // primary subhead, so a revert of that one push() to the old accusative copy
  // ("a cross-site script registered listeners on keyboard input") is invisible
  // to every guard that only exercises the primary branch or hand-inlines the
  // expected sentence. Drive the branch itself: a catalogued-tracker story wins
  // the headline, and the input-monitoring signal must surface as the appended
  // "It also looks like ..." clause with chain wording.
  const result = makeResult({
    firstPartyDomain: "www.shop.example",
    domains: [makeTrackerDomain("google-analytics.com", 6, "Google", "analytics")],
    thirdPartyRequests: 6,
    thirdPartyDomains: 1,
    fingerprintDetections: [makeInputMonitoringDetection(["https://recorder.example.net"])]
  });

  const headline = buildReportHeadline(viewFromV1Report(result));
  assert.notEqual(headline.semantic.story, "listener-coverage");
  const secondary = headline.subhead.slice(headline.subheadPrimaryClaim.length);
  // The clause must exist (an empty slice means the fixture stopped triggering
  // the branch and every assertion below would pass vacuously).
  assert.match(secondary, /^ It also looks like /);
  assert.match(
    secondary,
    /keyboard-input listeners were registered through a call chain that included a cross-site script/
  );
  // Chain attribution only: never the accusative registrant claim.
  assert.doesNotMatch(secondary, /(cross-site|third-party) script registered/i);
});

test("surfaces browser probing when fingerprinting matches without catalogued trackers", () => {
  const result = makeResult({
    firstPartyDomain: "fp.example",
    domains: [],
    thirdPartyRequests: 0,
    thirdPartyDomains: 0,
    fingerprintDetections: [makeCanvasDetection()]
  });

  const headline = buildReportHeadline(viewFromV1Report(result));
  assert.equal(headline.tone, "warn");
  assert.match(headline.headline, /fp\.example triggered fingerprint-like browser API patterns\./);
  assert.equal(headline.stats[0].value, "1");
});

test("share text combines the headline, top stats, and the reproducibility tagline", () => {
  const result = makeResult({
    firstPartyDomain: "store.example",
    domains: [makeTrackerDomain("hotjar.com", 5, "Hotjar", "session replay / behavior analytics")],
    thirdPartyRequests: 5,
    thirdPartyDomains: 1
  });

  const headline = buildReportHeadline(viewFromV1Report(result));
  assert.match(headline.shareText, /contacted 1 distinct catalogued tracking-related service/);
  assert.match(headline.shareText, /Open-source and reproducible:/);
  // A prefilled post is the one surface where the headline travels ALONE, to
  // readers who never open the report. It shipped the claim without the
  // qualification the page always renders beside it.
  assert.ok(
    headline.shareText.includes(headline.caveat),
    `share text must carry its caveat; got: ${headline.shareText}`
  );
});

test("a hashed keystroke leak leads the headline with alarm", () => {
  const result = makeResult({
    firstPartyDomain: "shop.example",
    domains: [makeTrackerDomain("google-analytics.com", 4, "Google", "analytics")],
    thirdPartyRequests: 4,
    thirdPartyDomains: 1,
    fingerprintDetections: [
      {
        kind: "keystroke-exfiltration",
        heuristic: "input-sentinel-exfiltration-v1",
        count: 1,
        // A one-way hash (not a reversible base64/hex) is the deliberate-capture signal.
        evidence: { recipients: ["collect.tracker.example"], encodings: ["sha256"], fieldsTyped: 1, fieldTypes: ["email"] }
      }
    ]
  });

  const headline = buildReportHeadline(viewFromV1Report(result));
  // Confirmed input capture outranks the named-platform (Google) story.
  assert.equal(headline.tone, "alarm");
  assert.match(headline.headline, /shop\.example sent a hashed form of synthetic input to 1 cross-site domain before submission\./);
  assert.match(headline.subhead, /collect\.tracker\.example/);
  assert.match(headline.subhead, /does not establish whether transmission happened during typing, blur, or unload/);
  assert.doesNotMatch(headline.subhead, /known identity/);
});

test("a reversible (base64) keystroke leak stays a warn, not an alarm", () => {
  // base64/hex are common transport encodings in legitimate APIs, so a reversible
  // leak reads as a third-party type-ahead, not covert capture.
  const result = makeResult({
    firstPartyDomain: "shop.example",
    fingerprintDetections: [
      {
        kind: "keystroke-exfiltration",
        heuristic: "input-sentinel-exfiltration-v1",
        count: 1,
        evidence: { recipients: ["collect.tracker.example"], encodings: ["base64"], fieldsTyped: 1, fieldTypes: ["search"] }
      }
    ]
  });

  const headline = buildReportHeadline(viewFromV1Report(result));
  assert.equal(headline.tone, "warn");
  assert.match(headline.headline, /shop\.example sent synthetic form input to 1 cross-site domain before submission\./);
});

test("a plain-text keystroke leak reads as a calmer third-party type-ahead, not an alarm", () => {
  // The real weather.gov case: typing in the location search reaches Esri's
  // geocoder in plain text, functional autocomplete, not covert capture.
  const result = makeResult({
    firstPartyDomain: "weather.gov",
    fingerprintDetections: [
      {
        kind: "keystroke-exfiltration",
        heuristic: "input-sentinel-exfiltration-v1",
        count: 1,
        evidence: { recipients: ["geocode.arcgis.com"], encodings: ["plain"], fieldsTyped: 2, fieldTypes: ["search"] }
      }
    ]
  });

  const headline = buildReportHeadline(viewFromV1Report(result));
  assert.equal(headline.tone, "warn");
  assert.match(headline.headline, /weather\.gov sent synthetic form input to 1 cross-site domain before submission\./);
  assert.match(headline.subhead, /geocode\.arcgis\.com/);
});

test("privacy-generalized recipient hosts render as wildcards in headline prose", () => {
  const result = makeResult({
    firstPartyDomain: "weather.gov",
    fingerprintDetections: [
      {
        kind: "keystroke-exfiltration",
        heuristic: "input-sentinel-exfiltration-v1",
        count: 1,
        evidence: { recipients: ["{label}.arcgis.com"], encodings: ["plain"], fieldsTyped: 1, fieldTypes: ["search"] }
      }
    ]
  });

  const headline = buildReportHeadline(viewFromV1Report(result));
  assert.match(headline.subhead, /\*\.arcgis\.com/);
  assert.equal(headline.subhead.includes("{label}"), false);
});

test("same-organization synthetic-input recipients retain the boundary fact without an outside-company claim", () => {
  const result = makeResult({
    firstPartyDomain: "x.com",
    fingerprintDetections: [
      {
        kind: "keystroke-exfiltration",
        heuristic: "input-sentinel-exfiltration-v1",
        count: 1,
        evidence: { recipients: ["api.twimg.com"], encodings: ["plain"], fieldsTyped: 1, fieldTypes: ["search"] }
      }
    ]
  });

  const headline = buildReportHeadline(viewFromV1Report(result));
  assert.match(headline.headline, /1 cross-site domain/);
  assert.match(headline.subhead, /same reviewed organization/);
  assert.match(headline.subhead, /not disclosure to an outside company/);
});

test("a pixel with populated identifier fields leads over the named-platform story", () => {
  const result = makeResult({
    firstPartyDomain: "shop.example",
    domains: [makeTrackerDomain("facebook.net", 4, "Meta", "social / advertising pixel")],
    thirdPartyRequests: 4,
    thirdPartyDomains: 1,
    pixelEvents: [
      { platform: "Meta", product: "Meta Pixel", events: ["Purchase"], advancedMatching: ["email", "phone"], requests: 2 }
    ]
  });

  const headline = buildReportHeadline(viewFromV1Report(result));
  assert.equal(headline.tone, "warn");
  // Field POPULATION is what the detector records; values are not retained,
  // so the copy must not assert personal identifiers were sent, must not call
  // the values hashed, and must not assert matching succeeded.
  assert.match(headline.headline, /shop\.example's observed Meta Pixel requests contained populated identifier fields\./);
  assert.doesNotMatch(headline.headline, /sent|delivered/);
  assert.match(headline.subhead, /platform designates for personal identifiers \(email and phone\)/);
  assert.match(headline.subhead, /never their values/);
  assert.doesNotMatch(headline.subhead, /hashed/);

  for (const request of result.requests) {
    request.status = null;
    request.blockedByShields = true;
  }
  const blocked = buildReportHeadline(viewFromV1Report(result));
  assert.match(blocked.headline, /observed Meta Pixel requests contained populated identifier fields/);
  assert.doesNotMatch(blocked.headline, /sent|delivered/);
  assert.match(blocked.subhead, /successful delivery.*not verified/);
});

test("an event-only pixel does not trigger the identifier headline", () => {
  const result = makeResult({
    firstPartyDomain: "shop.example",
    domains: [makeTrackerDomain("facebook.net", 4, "Meta", "social / advertising pixel")],
    thirdPartyRequests: 4,
    thirdPartyDomains: 1,
    pixelEvents: [{ platform: "Meta", product: "Meta Pixel", events: ["PageView"], advancedMatching: [], requests: 1 }]
  });

  const headline = buildReportHeadline(viewFromV1Report(result));
  // No advanced matching, so it falls through to the named-platform line.
  assert.match(headline.headline, /shop\.example contacted catalogued Meta domains during this visit\./);
});

test("an unverified legacy consent pair falls through to the raw evidence headline", () => {
  const acceptRun = {
    ...makeResult({
      firstPartyDomain: "shop.example",
      domains: [
        makeTrackerDomain("google-analytics.com", 8, "Google", "analytics"),
        makeTrackerDomain("facebook.net", 4, "Meta", "social / advertising pixel")
      ],
      thirdPartyRequests: 25
    }),
    consentInteraction: { mode: "accept-all" as const, clicked: true, cmp: "OneTrust" }
  };
  const rejectRun = {
    ...makeResult({
      firstPartyDomain: "shop.example",
      domains: [makeTrackerDomain("google-analytics.com", 3, "Google", "analytics")],
      thirdPartyRequests: 6
    }),
    consentInteraction: { mode: "reject-all" as const, clicked: true, cmp: "OneTrust" }
  };

  const headline = buildReportHeadline(viewFromV1Report(consentPair(acceptRun, rejectRun)));
  assert.equal(headline.tone, "warn");
  // A legacy visit whose control was activated records no phases, so its lead names its log (owner packet H-A5.3).
  assert.equal(headline.headline, "The log of the shop.example visit labeled Accept-all click, which included a consent click, lists catalogued Google and Meta domains.");
  assert.doesNotMatch(`${headline.headline} ${headline.subhead}`, /Reject all|Accept all|after the click/);
  assert.equal(headline.focusArm, undefined);
});

test("an unverified legacy consent pair keeps unanswered traffic in raw send-only wording", () => {
  const quietTracker = {
    ...makeTrackerDomain("quiet-tracker.example", 2, "Quiet Analytics", "analytics"),
    statuses: []
  };
  const acceptRun = {
    ...makeResult({ firstPartyDomain: "shop.example", domains: [quietTracker], thirdPartyRequests: 2 }),
    consentInteraction: { mode: "accept-all" as const, clicked: true, cmp: "OneTrust" }
  };
  const rejectRun = {
    ...makeResult({ firstPartyDomain: "shop.example", domains: [quietTracker], thirdPartyRequests: 2 }),
    consentInteraction: { mode: "reject-all" as const, clicked: true, cmp: "OneTrust" }
  };

  const headline = buildReportHeadline(viewFromV1Report(consentPair(acceptRun, rejectRun)));
  assert.equal(headline.headline, "The log of the shop.example visit labeled Accept-all click, which included a consent click, lists 1 distinct catalogued tracking-related service.");
  assert.match(headline.subhead, /Responses were recorded for 0 of 1 service/);
  assert.doesNotMatch(`${headline.headline} ${headline.subhead}`, /received requests|still reached|Reject all|Accept all/);
});

test("a verified r2 consent headline states registration without dropping whole-visit caveats", () => {
  const view = viewFromV2(makeConsentInterventionReportV2R2(), 2);
  const variant = view.runs.find((run) => run.label === "variant");
  if (!variant) throw new Error("fixture invariant");
  const google = makeTrackerDomain(
    "google-analytics.com",
    3,
    "Google",
    "analytics"
  );
  variant.evidence.domains = [google];
  variant.evidence.requests = Array.from(
    { length: 3 },
    (_, index): NetworkRequestRecord => ({
      id: index + 1,
      url: `https://google-analytics.com/request-${index + 1}`,
      domain: google.domain,
      method: "GET",
      resourceType: "script",
      status: 204,
      thirdParty: true,
      tracker: google.tracker,
      startedAtMs: index + 1
    })
  );
  variant.counts.knownTrackerRequests = 3;
  variant.counts.thirdPartyRequests = 3;
  variant.counts.thirdPartyDomains = 1;

  const headline = buildReportHeadline(view);
  assert.match(headline.subhead, /verified that the site registered Reject all/);
  assert.match(headline.subhead, /again after one page reload/);
  assert.match(headline.subhead, /pre-choice traffic/);
  assert.match(headline.subhead, /strictly necessary/);
  assert.match(headline.subhead, /legitimate interest/);
  assert.doesNotMatch(headline.subhead, /never verified|cannot verify/);
});

/**
 * The verified r2 consent fixture, with Google requests on the chosen arms
 * and, optionally, the tracker-classification or raw-counts family denied
 * (the documented state of every committed r2 pair while the egress region
 * is unrecorded) or the Reject-all visit's request evidence censored.
 */
function verifiedConsentView(options: {
  acceptTrackers: boolean;
  rejectTrackers: boolean;
  classification: boolean;
  rawCounts?: boolean;
  rejectRequestsCensored?: boolean;
}) {
  const view = viewFromV2(makeConsentInterventionReportV2R2(), 2);
  const google = makeTrackerDomain("google-analytics.com", 3, "Google", "analytics");
  for (const run of view.runs) {
    if (run.label === "baseline" ? !options.acceptTrackers : !options.rejectTrackers) continue;
    run.evidence.domains = [google];
    run.evidence.requests = Array.from(
      { length: 3 },
      (_, index): NetworkRequestRecord => ({
        id: index + 1,
        url: `https://google-analytics.com/request-${index + 1}`,
        domain: google.domain,
        method: "GET",
        resourceType: "script",
        status: 204,
        thirdParty: true,
        tracker: google.tracker,
        startedAtMs: index + 1
      })
    );
    run.counts.knownTrackerRequests = 3;
    run.counts.thirdPartyRequests = 3;
    run.counts.thirdPartyDomains = 1;
  }
  const deny = { allowed: false, reasons: ["The pair did not record the network egress region for both visits."] };
  if (!view.claims.familyDeltas) throw new Error("fixture invariant");
  if (!options.classification) view.claims.familyDeltas["tracker-classification"] = deny;
  if (options.rawCounts === false) view.claims.familyDeltas["raw-counts"] = deny;
  if (options.rejectRequestsCensored) {
    const variant = view.runs.find((run) => run.label === "variant");
    if (!variant?.quality.byFamily || !variant.quality.facts) throw new Error("fixture invariant");
    variant.quality.byFamily.requests = { outcome: "censored", reasons: ["capture-loss:dropped"] };
    variant.quality.facts.captureLoss.push({ family: "requests", phaseId: null, kind: "dropped", count: 1 });
  }
  assert.equal(view.claims.pairComparison?.allowed, true);
  return view;
}

test("tracker requests the report's own phase tags place before the click are worded as before it, never as contact after Reject all", () => {
  // khanacademy.org's r2 pair (20260714-ad6a59f3): the Reject-all visit's one
  // catalogued tracker row is tagged passive-load and 149 of its 150 requests
  // precede the click, yet the headline read "contacted 1 ... in the visit
  // that clicked Reject all" at warn.
  const tagged = (kind: "passive-load" | "consent-interaction" | null) => {
    const view = verifiedConsentView({ acceptTrackers: true, rejectTrackers: true, classification: false });
    const variant = view.runs.find((run) => run.label === "variant");
    if (!variant?.phases) throw new Error("fixture invariant");
    const phase = variant.phases.find((entry) => entry.kind === kind);
    if (kind !== null && !phase) throw new Error(`fixture has no ${kind} phase`);
    variant.evidence.requests = variant.evidence.requests.map((request, index) =>
      // One row in the other phase is enough to withdraw "every".
      phase && (kind === "passive-load" || index === 0)
        ? ({ ...request, phaseId: phase.phaseId } as NetworkRequestRecord)
        : kind === "consent-interaction"
          ? ({ ...request, phaseId: variant.phases!.find((entry) => entry.kind === "passive-load")!.phaseId } as NetworkRequestRecord)
          : request
    );
    return view;
  };
  const cardOf = (view: ReturnType<typeof tagged>) =>
    buildFindings(view, null, undefined, "variant").find((finding) => finding.id === "consent-comparison")!;

  const before = tagged("passive-load");
  const headline = buildReportHeadline(before);
  assert.equal(headline.tone, "info");
  assert.equal(
    headline.headline,
    "example.com contacted 1 distinct catalogued tracking-related service before the scanner clicked Reject all."
  );
  assert.match(headline.subhead, /every recorded request to Google came during page load, before the click\./);
  assert.match(headline.subhead, /No such request was recorded in the later phases this report keeps\./);
  assert.doesNotMatch(headline.subhead, /span before and after the click/);
  assert.equal(headline.focusArm, "variant");
  assert.ok(headline.compactSubhead && headline.compactSubhead.length <= 300, String(headline.compactSubhead));
  const beforeCard = cardOf(before);
  assert.equal(beforeCard.level, "info");
  assert.equal(
    beforeCard.title,
    "Requests to 1 distinct catalogued tracking-related service preceded the click in the visit that clicked Reject all"
  );

  // One request in the phase where the scanner clicked: "before" is no longer shown, and the whole-visit wording stands.
  for (const view of [tagged("consent-interaction"), tagged(null)]) {
    const whole = buildReportHeadline(view);
    assert.equal(whole.tone, "warn");
    assert.match(whole.headline, /in the visit that clicked Reject all\.$/);
    assert.match(whole.subhead, /span before and after the click/);
    assert.equal(cardOf(view).level, "warn");
  }

  // A request log that did not finish cannot show that every request came first.
  const censored = verifiedConsentView({
    acceptTrackers: true,
    rejectTrackers: true,
    classification: false,
    rejectRequestsCensored: true
  });
  const censoredVariant = censored.runs.find((run) => run.label === "variant")!;
  const passive = censoredVariant.phases!.find((entry) => entry.kind === "passive-load")!;
  censoredVariant.evidence.requests = censoredVariant.evidence.requests.map(
    (request) => ({ ...request, phaseId: passive.phaseId }) as NetworkRequestRecord
  );
  assert.doesNotMatch(buildReportHeadline(censored).headline, /before the scanner clicked/);
});

test("a reviewed clarification joins the headline's own qualification instead of replacing it", () => {
  // SBL-CORR-2026-001 is a clarification (the report stays indexed), cited
  // by the README's example report, which the ledger pins against pruning.
  const clarified = "20260814-31e105d7971825fbd0f3fffa099188fe";
  const context = publishedReportCorrections(clarified);
  assert.ok(context.currentSubjectEvent && !context.suppressIndexing, "the fixture id must carry a clarification");
  const notice = `${context.currentSubjectEvent.eventId}: ${context.currentSubjectEvent.summary}`;

  const result = makeResult({
    firstPartyDomain: "clarified.example",
    domains: [makeTrackerDomain("ads.example", 5, "AdCo", "advertising")],
    thirdPartyRequests: 5,
    thirdPartyDomains: 1
  });
  const plain = buildReportHeadline(viewFromV1Report(result));
  const withNotice = buildReportHeadline({ ...viewFromV1Report(result), reportId: clarified });
  assert.ok(plain.subhead.length > 0);
  assert.equal(withNotice.headline, plain.headline);
  assert.equal(withNotice.subhead, `${plain.subhead} ${notice}`);
  // The card and share text still lead with the clarification.
  assert.match(withNotice.compactSubhead ?? "", /^A public clarification applies\./);
  assert.match(withNotice.shareText, /a public clarification applies/);
});

test("the same-organization headline words an incomplete request log as retained rows, like its siblings", () => {
  // youtube.com contacting Google's own catalogued domains, with a request
  // the scanner's guard refused: the headline stated its count flat above a
  // board that said the request evidence was incomplete.
  const result = makeResult({
    firstPartyDomain: "youtube.com",
    domains: [makeTrackerDomain("www.google-analytics.com", 3, "Google", "analytics")],
    thirdPartyRequests: 3,
    thirdPartyDomains: 1
  });
  const complete = buildReportHeadline(viewFromV1Report(result));
  assert.equal(complete.headline, "youtube.com contacted catalogued services on separate Google domains.");
  assert.match(complete.subhead, /^1 catalogued cross-site host crossed/);

  result.warnings = ["Blocked a request that could not be verified as public: http://example.com/{seg}"];
  const incomplete = buildReportHeadline(viewFromV1Report(result));
  assert.equal(incomplete.headline, "youtube.com's retained request log includes catalogued services on separate Google domains.");
  assert.match(incomplete.subhead, /^At least 1 catalogued cross-site host crossed/);
});

test("a denied pair never tells the consent story, even with both clicks verified", () => {
  // The pair gate is the only thing between a pair the claim policy refused
  // (a request cap, proxy exhaustion, a mismatched environment) and "recorded
  // no requests to catalogued trackers in the visit that clicked Reject all".
  // Forcing the gate open passed every other test in the suite.
  for (const rejectTrackers of [false, true]) {
    const view = verifiedConsentView({ acceptTrackers: true, rejectTrackers, classification: true });
    if (!view.claims.pairComparison) throw new Error("fixture invariant");
    view.claims.pairComparison = {
      allowed: false,
      reasons: ["The \"Reject all\" visit hit the 1,000-request recording cap, so its counts are truncated."]
    };
    const headline = buildReportHeadline(view);
    assert.notEqual(headline.semantic.story, "consent", headline.headline);
    assert.doesNotMatch(`${headline.headline} ${headline.subhead}`, /clicked Reject all/);
  }
});

test("a verified consent pair leads with the Reject-all visit when only the classification family is denied", () => {
  // The board's Reject-all card needs only the pair gate; the headline also
  // required the classification family, so on khanacademy.org's r2 pair
  // (20260714-ad6a59f3) it fell through to the Accept-all visit's own story as
  // an unlabeled "this visit" above a board describing the Reject-all visit.
  // Only the cross-arm wording ("still", the diff pointer) needs that family.
  const denied = verifiedConsentView({ acceptTrackers: true, rejectTrackers: true, classification: false });
  const headline = buildReportHeadline(denied);
  assert.equal(
    headline.headline,
    "example.com contacted 1 distinct catalogued tracking-related service in the visit that clicked Reject all."
  );
  assert.doesNotMatch(`${headline.headline} ${headline.subhead}`, /still|diff lists/);
  assert.equal(headline.semantic.runScope, "variant");
  assert.equal(headline.focusArm, "variant");
  // The social card keeps the claim and its whole-visit qualification.
  assert.ok(headline.compactSubhead && headline.compactSubhead.length <= 300, String(headline.compactSubhead));
  assert.match(headline.compactSubhead ?? "", /span before and after the click/);
  const card = buildFindings(denied, null, undefined, "variant").find((finding) => finding.id === "consent-comparison");
  assert.ok(card);
  assert.match(card.title, /in the visit that clicked Reject all$/);
  assert.equal(card.arm, "variant");
  // The comparison panel renders its per-arm entity lists only under the
  // classification family, so the card may not point at them either.
  assert.doesNotMatch(card.detail, /diff below lists/);

  const allowedView = verifiedConsentView({ acceptTrackers: true, rejectTrackers: true, classification: true });
  const allowed = buildReportHeadline(allowedView);
  assert.match(allowed.headline, /^example\.com contacted 1 distinct/);
  assert.match(allowed.subhead, /The diff lists the services that appeared only in the visit that clicked Accept all\.$/);
  // Under that family the card states the Accept-all count in a sentence of
  // its own. As a second parenthetical after the response qualification's
  // own, it ran a two-name lead to 38 words.
  const allowedCard = buildFindings(allowedView, null, undefined, "variant").find(
    (finding) => finding.id === "consent-comparison"
  );
  assert.ok(allowedCard);
  assert.equal(
    allowedCard.lead,
    "In the visit that clicked Reject all, Google answered requests. In the request log for the visit that clicked Accept all, 1 distinct catalogued tracking-related service appeared."
  );
});

test("a clean Reject-all visit keeps its absence headline, with cross-arm clauses only under their families", () => {
  const classificationDenied = buildReportHeadline(
    verifiedConsentView({ acceptTrackers: true, rejectTrackers: false, classification: false })
  );
  assert.equal(
    classificationDenied.headline,
    "example.com recorded no requests to catalogued trackers in the visit that clicked Reject all."
  );
  assert.match(classificationDenied.subhead, /^The visit that clicked Reject all recorded no request to a catalogued tracking-related service\. /);
  assert.doesNotMatch(classificationDenied.subhead, /visit that clicked Accept all recorded|became/);
  assert.equal(classificationDenied.focusArm, "variant");
  assert.deepEqual(classificationDenied.semantic.absenceClaims, ["third-party-services"]);

  const rawDenied = buildReportHeadline(
    verifiedConsentView({ acceptTrackers: true, rejectTrackers: false, classification: true, rawCounts: false })
  );
  assert.match(rawDenied.subhead, /while the visit that clicked Accept all recorded requests to 1 distinct catalogued tracking-related service\./);
  assert.doesNotMatch(rawDenied.subhead, /became/);

  const both = buildReportHeadline(verifiedConsentView({ acceptTrackers: true, rejectTrackers: false, classification: true }));
  assert.match(both.subhead, /1 distinct catalogued tracking-related service: 3 third-party requests became 0\./);

  // A censored Reject-all request log is a floor: retained trackers are named
  // as retained, never as an exact count of what the visit contacted.
  const censoredWithTrackers = buildReportHeadline(
    verifiedConsentView({ acceptTrackers: true, rejectTrackers: true, classification: true, rejectRequestsCensored: true })
  );
  assert.equal(
    censoredWithTrackers.headline,
    "example.com's retained request log for the visit that clicked Reject all includes 1 distinct catalogued tracking-related service."
  );
  assert.doesNotMatch(censoredWithTrackers.headline, /still|contacted/);
  assert.match(censoredWithTrackers.subhead, /did not finish, so the count is a floor/);
  assert.match(censoredWithTrackers.compactSubhead ?? "", /did not finish, so the count is a floor/);
  assert.equal(censoredWithTrackers.semantic.runScope, "variant");

  // A censored Reject-all request log never renders an absence headline.
  const censored = buildReportHeadline(
    verifiedConsentView({ acceptTrackers: true, rejectTrackers: false, classification: true, rejectRequestsCensored: true })
  );
  assert.doesNotMatch(censored.headline, /recorded no requests to catalogued trackers/);
  assert.equal(censored.semantic.absenceClaims.includes("third-party-services"), false);
});

test("v2 dispatch alone cannot drive a Reject-all headline", () => {
  const view = viewFromV2(makeConsentInterventionReportV2R2(), 2);
  const variant = view.runs.find((run) => run.label === "variant");
  if (!variant?.consent) throw new Error("fixture invariant");
  variant.consent.choiceState = "unavailable";
  variant.consent.bannerTransition = null;

  const headline = buildReportHeadline(view);
  assert.doesNotMatch(headline.headline, /clicked Reject all/);
  assert.doesNotMatch(headline.subhead, /visit that clicked Reject all/);
});

test("a contradicted registered consent state cannot fall through to a calm headline", () => {
  const view = viewFromV2(makeConsentInterventionReportV2R2(), 2);
  const variant = view.runs.find((run) => run.label === "variant");
  if (!variant?.consent) throw new Error("fixture invariant");
  variant.consent.choiceState = "contradicted";

  const headline = buildReportHeadline(view);
  assert.equal(headline.tone, "warn");
  assert.match(headline.headline, /registered consent state contradicted the Reject all click/);
  assert.match(headline.subhead, /does not support an accept-versus-reject outcome/);
  assert.equal(headline.focusArm, "variant");
  assert.doesNotMatch(headline.headline, /relatively private/);
});

test("a no-click consent contradiction names the requested choice without inventing dispatch", () => {
  const view = viewFromV2(makeConsentInterventionReportV2R2(), 2);
  const variant = view.runs.find((run) => run.label === "variant");
  if (!variant?.consent) throw new Error("fixture invariant");
  variant.consent.controlActivated = false;
  variant.consent.choiceState = "contradicted";

  const headline = buildReportHeadline(view);
  assert.equal(headline.tone, "warn");
  assert.match(headline.headline, /inconsistent with the requested Reject all choice/);
  assert.match(headline.subhead, /did not activate the Reject all control/);
  assert.doesNotMatch(`${headline.headline} ${headline.subhead}`, /Reject all click|dispatched choice/);
  assert.doesNotMatch(headline.headline, /relatively private/);
});

test("a clean legacy reject attempt cannot drive a consent headline", () => {
  const acceptRun = {
    ...makeResult({
      firstPartyDomain: "shop.example",
      domains: [makeTrackerDomain("google-analytics.com", 8, "Google", "analytics")],
      thirdPartyRequests: 20
    }),
    consentInteraction: { mode: "accept-all" as const, clicked: true, cmp: "Cookiebot" }
  };
  const rejectRun = {
    ...makeResult({ firstPartyDomain: "shop.example", thirdPartyRequests: 1 }),
    consentInteraction: { mode: "reject-all" as const, clicked: true, cmp: "Cookiebot" }
  };

  const headline = buildReportHeadline(viewFromV1Report(consentPair(acceptRun, rejectRun)));
  assert.equal(headline.tone, "warn");
  assert.equal(headline.headline, "The log of the shop.example visit labeled Accept-all click, which included a consent click, lists catalogued Google domains.");
  assert.doesNotMatch(`${headline.headline} ${headline.subhead}`, /Reject all|Accept all|Rejecting|removed/);
});

test("an un-clicked reject run falls through to the ordinary evidence headline", () => {
  const acceptRun = {
    ...makeResult({
      firstPartyDomain: "shop.example",
      domains: [makeTrackerDomain("google-analytics.com", 8, "Google", "analytics")],
      thirdPartyRequests: 20
    }),
    consentInteraction: { mode: "accept-all" as const, clicked: true, cmp: "OneTrust" }
  };
  const rejectRun = {
    ...makeResult({ firstPartyDomain: "shop.example", thirdPartyRequests: 18 }),
    consentInteraction: { mode: "reject-all" as const, clicked: false }
  };

  const headline = buildReportHeadline(viewFromV1Report(consentPair(acceptRun, rejectRun)));
  // No Reject all claim is allowed when the click never happened; the report
  // leads with the ordinary evidence story instead.
  assert.equal(/Reject all/.test(headline.headline), false);
  assert.equal(headline.headline, "The log of the shop.example visit labeled Accept-all click, which included a consent click, lists catalogued Google domains.");
});

test("an HTTP error load is framed as a failed load, not as relatively private", () => {
  const result = makeResult({ firstPartyDomain: "blocked.example", status: 403, totalRequests: 1 });

  const headline = buildReportHeadline(viewFromV1Report(result));
  assert.equal(headline.tone, "info");
  assert.match(headline.headline, /blocked\.example returned HTTP 403 instead of a verified normal page load\./);
  assert.match(headline.subhead, /HTTP 403/);
  assert.match(headline.subhead, /returned error or block page/);
  assert.doesNotMatch(headline.headline, /little to scan/);
  assert.doesNotMatch(headline.headline, /relatively private/);
  // A 403 means the site answered and declined this visitor, so it is reachable.
  // Advising a retry "when it is reachable" sent readers into a loop against a
  // deterministic refusal.
  assert.doesNotMatch(headline.subhead, /when it is reachable/);
  assert.match(headline.subhead, /status alone cannot identify/);
  assert.doesNotMatch(headline.subhead, /automated visit.*caused|usually repeats/);
  assert.equal(headline.stats[0]?.value, "403");
});

test("subresource 401, 403, and 429 responses do not become a site-access failure", () => {
  for (const subresourceStatus of [401, 403, 429]) {
    const result = makeResult({
      firstPartyDomain: "shop.example",
      status: 200,
      domains: [
        {
          ...makeTrackerDomain("google-analytics.com", 1, "Google", "analytics"),
          statuses: [subresourceStatus]
        }
      ],
      thirdPartyRequests: 1,
      thirdPartyDomains: 1
    });

    const headline = buildReportHeadline(viewFromV1Report(result));
    assert.match(headline.headline, /contacted catalogued Google domains/, String(subresourceStatus));
    assert.doesNotMatch(
      `${headline.headline} ${headline.subhead}`,
      /refused this visit|returned an error|little to scan/,
      String(subresourceStatus)
    );
  }
});

test("an HTTP-200 suspected soft block cannot produce a calm or comparison headline", () => {
  const result = makeResult({ firstPartyDomain: "www.amazon.com", status: 200, totalRequests: 3 });
  result.warnings.push(SUSPECTED_CHALLENGE_OR_SOFT_BLOCK_WARNING);

  const view = viewFromV1Report(result);
  const headline = buildReportHeadline(view);
  assert.equal(view.runs[0].quality.outcome, "failed");
  assert.equal(headline.tone, "info");
  assert.match(headline.headline, /suspected challenge or soft block/);
  assert.match(headline.subhead, /robot check, CAPTCHA, or blocking consent interstitial/);
  assert.doesNotMatch(`${headline.headline} ${headline.subhead}`, /relatively private/);

  const baseline = makeResult({ firstPartyDomain: "www.amazon.com", totalRequests: 300 });
  const comparison = viewFromV1Report(gpcPair(baseline, result));
  assert.equal(comparison.claims.pairComparison?.allowed, false);
  assert.doesNotMatch(buildReportHeadline(comparison).headline, /with a privacy signal|fewer|more/);
});

test("the frozen r2 bot-wall fact renders the same suspected-soft-block state", () => {
  const report = makePublicSingleReportV2R2();
  report.run.qualityFacts.status = 200;
  report.run.summary.status = 200;
  report.run.qualityFacts.botWallTitleMatched = true;
  report.run.quality = evaluateQuality(report.run.qualityFacts, {
    observedRequests: report.run.evidence.requests.length
  });

  const headline = buildReportHeadline(viewFromV2(report, 2));
  assert.equal(report.run.quality.run.outcome, "failed");
  assert.match(headline.headline, /suspected challenge or soft block/);
  assert.doesNotMatch(`${headline.headline} ${headline.subhead}`, /relatively private/);
});

test("an unavailable subject collector prevents calm v1 and r2 headlines", () => {
  const legacy = makeResult({ firstPartyDomain: "unknown-subject.example", status: 200, totalRequests: 4 });
  legacy.warnings.push(PAGE_SUBJECT_UNVERIFIED_WARNING);
  const legacyView = viewFromV1Report(legacy);
  const legacyHeadline = buildReportHeadline(legacyView);
  assert.equal(legacyView.runs[0].quality.outcome, "failed");
  assert.match(legacyHeadline.headline, /could not be verified as the requested page/);
  assert.doesNotMatch(`${legacyHeadline.headline} ${legacyHeadline.subhead}`, /relatively private/);

  const report = makePublicSingleReportV2R2();
  report.run.qualityFacts.status = 200;
  report.run.summary.status = 200;
  report.run.qualityFacts.captureLoss.push({
    family: "detector-output",
    phaseId: null,
    kind: "dropped",
    count: 1,
    detail: PAGE_SUBJECT_CAPTURE_LOSS_DETAIL
  });
  report.run.warnings.push(PAGE_SUBJECT_UNVERIFIED_WARNING);
  report.run.quality = evaluateQuality(report.run.qualityFacts, {
    observedRequests: report.run.evidence.requests.length
  });
  const r2Headline = buildReportHeadline(viewFromV2(report, 2));
  assert.equal(report.run.quality.run.outcome, "failed");
  assert.deepEqual(report.run.quality.run.reasons, [
    `capture-loss:${PAGE_SUBJECT_CAPTURE_LOSS_DETAIL}`
  ]);
  assert.match(r2Headline.headline, /could not be verified as the requested page/);
  assert.doesNotMatch(`${r2Headline.headline} ${r2Headline.subhead}`, /relatively private/);
});

test("a server-error load with zero requests does not read as private", () => {
  const result = makeResult({ firstPartyDomain: "down.example", status: 503, totalRequests: 0 });

  const headline = buildReportHeadline(viewFromV1Report(result));
  assert.equal(headline.tone, "info");
  assert.match(headline.subhead, /HTTP 503/);
  assert.doesNotMatch(headline.subhead, /denied this visit/);
  assert.doesNotMatch(headline.headline, /relatively private/);
});

test("a failed r2 navigation with an unrepresentable status cannot produce a positive headline", () => {
  const report = makePublicSingleReportV2R2();
  report.run.qualityFacts.status = null;
  report.run.summary.status = null;
  report.run.qualityFacts.captureLoss.push({
    family: "requests",
    phaseId: null,
    kind: "dropped",
    count: 1,
    detail: R2_NAVIGATION_STATUS_UNREPRESENTABLE
  });
  report.run.quality = evaluateQuality(report.run.qualityFacts, { observedRequests: report.run.evidence.requests.length });

  const headline = buildReportHeadline(viewFromV2(report, 2));
  assert.equal(headline.tone, "info");
  assert.match(headline.headline, /main page did not complete a trustworthy load/);
  assert.match(headline.subhead, /outside this frozen report format's representable range/);
  // Same rule as the findings pin: no deliberate-withholding claim; the field
  // is empty because the wire cannot represent the code, nothing more.
  assert.match(headline.subhead, /status field is left empty rather than coerced/);
  assert.doesNotMatch(headline.subhead, /withheld/);
  assert.match(headline.subhead, /not a positive privacy result/);
  assert.doesNotMatch(`${headline.headline} ${headline.subhead}`, /relatively private|HTTP \d{3}/);
  assert.deepEqual(headline.stats, [{ label: "Navigation", value: "Failed", emphasis: true }]);
});

test("a null status (e.g. PageGraph import) is not treated as a failed load", () => {
  const result = makeResult({ firstPartyDomain: "quiet.example", status: null });

  const headline = buildReportHeadline(viewFromV1Report(result));
  assert.equal(headline.tone, "info");
  assert.doesNotMatch(headline.headline, /failed load|not complete a trustworthy load/);
  assert.match(headline.subhead, /not recorded in this legacy report/);
});

test("a completed cookie measurement qualifies its absence as third-party", () => {
  const result = makeResult({ firstPartyDomain: "quiet.example", cookies: 5, thirdPartyCookies: 0 });

  const headline = buildReportHeadline(viewFromV1Report(result));
  assert.equal(headline.tone, "info");
  assert.match(headline.subhead, /third-party cookie records/);
  assert.doesNotMatch(headline.subhead, /tracking companies, cookies/);
});

test("raw fingerprint-observer events get an informational API story below the detector threshold", () => {
  const result = makeResult({ firstPartyDomain: "quiet.example", fingerprintEvents: 2 });

  const headline = buildReportHeadline(viewFromV1Report(result));
  assert.equal(headline.tone, "info");
  assert.equal(headline.semantic.story, "raw-fingerprint-events");
  assert.match(headline.subhead, /2 browser-API events/);
  assert.match(headline.subhead, /not proof of fingerprinting intent/);
  assert.doesNotMatch(headline.subhead, /no .*fingerprinting signal/i);
});

test("a partial fingerprint detector states retained API events as a lower bound", () => {
  const report = makePublicSingleReportV2R2();
  report.run.summary.counts.fingerprintEvents = 3;
  report.run.evidence.fingerprintEvents = [
    { api: "canvas.toDataURL", count: 3, phaseId: 0 }
  ];
  report.run.detectors["fingerprint-heuristics"] = {
    ...report.run.detectors["fingerprint-heuristics"],
    status: "partial",
    reason: "budget-unavailable"
  };

  const headline = buildReportHeadline(viewFromV2(report, 2));
  assert.equal(headline.semantic.story, "raw-fingerprint-events");
  assert.match(headline.subhead, /At least 3 retained browser-API events/);
  assert.match(headline.subhead, /incomplete instrumentation log/);
  assert.doesNotMatch(headline.subhead, /^3 browser-API events appeared/);
});

test("a request-capped quiet visit is framed as cut short, never as relatively private", () => {
  // 1,200 recorded requests trips the cap rule; with no catalogued trackers
  // the old calm story would have read truncation as privacy.
  const result = makeResult({ firstPartyDomain: "quiet.example", totalRequests: 1200 });

  const headline = buildReportHeadline(viewFromV1Report(result));
  assert.equal(headline.tone, "info");
  assert.match(headline.headline, /quiet\.example's scan did not finish every measurement\./);
  assert.match(headline.subhead, /request-recording cap/);
  assert.match(headline.subhead, /retained lower bounds for this visit/);
  // Cookie/storage figures are snapshots of an interrupted visit, not floors.
  assert.match(headline.subhead, /cookie and storage figures are incomplete end-state snapshots/);
  assert.doesNotMatch(headline.headline, /relatively private/);
});

test("a detector loss hedges the detectors, not the request and cookie counts", () => {
  // The real codeberg.org report: a non-profit that runs no third-party
  // requests and sets no third-party cookies, scanned cleanly, with only the
  // detector ledger cut short (detector-output, capture-loss:truncated).
  //
  // Reading ANY censored family as "the scan was cut short" told that visitor
  // their activity counts were floors and their cookie and storage figures
  // were "snapshots of an interrupted visit". All three were observed to
  // completion. It also made a genuinely quiet site impossible to report as
  // quiet, which is the outcome this scanner exists to be able to state.
  const report = makePublicSingleReportV2R2();
  const run = report.run;
  run.quality.byFamily["detector-output"] = { outcome: "censored", reasons: ["capture-loss:truncated"] };
  run.qualityFacts.captureLoss.push({
    family: "detector-output",
    phaseId: null,
    kind: "truncated",
    count: 1,
    detail: "policy-visit"
  });

  const headline = buildReportHeadline(viewFromV2(report, 2));

  // The detector loss is disclosed, and absence claims over it are hedged.
  assert.equal(headline.tone, "info");
  // The note opens its own sentence after the completed families' absences.
  assert.match(headline.subhead, /instrumented API events\. Detector output evidence was censored/);
  assert.match(headline.subhead, /unproven here rather than shown to be absent/);

  // But nothing may call the completed families interrupted.
  assert.doesNotMatch(headline.headline, /low counts are not the full story/);
  assert.doesNotMatch(headline.subhead, /retained lower bounds/);
  assert.doesNotMatch(headline.subhead, /incomplete end-state snapshots/);
  assert.match(headline.subhead, /request log recorded no cross-site hosts/);
  assert.match(headline.subhead, /cookie snapshot recorded no third-party cookie records/);
  // "capture-loss:truncated" names a mechanism, not an instrument. The reader
  // must be able to tell WHICH check stopped.
  assert.match(headline.subhead, /1 privacy-policy visit did not finish before collection stopped/);

  // A loss in a family that DOES back the counts still hedges them.
  const capped = makePublicSingleReportV2R2();
  capped.run.quality.byFamily.requests = { outcome: "censored", reasons: ["capture-loss:truncated"] };
  const cappedHeadline = buildReportHeadline(viewFromV2(capped, 2));
  assert.match(cappedHeadline.headline, /scan did not finish every measurement/);
  assert.match(cappedHeadline.subhead, /retained lower bounds for this visit/);
  assert.doesNotMatch(cappedHeadline.subhead, /cookie and storage figures are incomplete end-state snapshots/);
});

test("with counts complete, each part of the incomplete-check subhead opens its own sentence", () => {
  // An unsupported family and a detector loss beside the completed absences:
  // three sentences, each capitalized, and a headline that says the other
  // check is incomplete rather than that it did not finish.
  const report = makePublicSingleReportV2R2();
  const run = report.run;
  run.quality.byFamily["detector-output"] = { outcome: "censored", reasons: ["capture-loss:truncated"] };
  run.qualityFacts.captureLoss.push({
    family: "detector-output",
    phaseId: null,
    kind: "truncated",
    count: 1,
    detail: "policy-visit"
  });
  run.quality.byFamily.fingerprinting = { outcome: "censored", reasons: ["capture-loss:dropped"] };
  run.qualityFacts.captureLoss.push({
    family: "fingerprinting",
    phaseId: null,
    kind: "dropped",
    count: 0,
    detail: "pagegraph-unsupported"
  });

  const headline = buildReportHeadline(viewFromV2(report, 2));

  assert.match(headline.headline, /recorded no listed activity, but another check is incomplete\.$/);
  assert.match(headline.subhead, /^The request log recorded no cross-site hosts/);
  assert.match(headline.subhead, /records\. Fingerprinting evidence was not captured and is not treated as an observed absence\. Detector output evidence was censored/);
});

test("caveat counts one visit on single reports and two on comparisons", () => {
  const single = buildReportHeadline(viewFromV1Report(makeResult({ firstPartyDomain: "solo.example" })));
  assert.match(single.caveat, /one automated visit/);

  const comparison = buildReportHeadline(viewFromV1Report(gpcPair(makeResult({ firstPartyDomain: "pair.example" }), makeResult({ firstPartyDomain: "pair.example" }))));
  assert.match(comparison.caveat, /two automated visits/);
});

type ResultOverrides = {
  firstPartyDomain?: string;
  domains?: DomainSummary[];
  totalRequests?: number;
  thirdPartyRequests?: number;
  thirdPartyDomains?: number;
  cookies?: number;
  thirdPartyCookies?: number;
  fingerprintEvents?: number;
  fingerprintDetections?: FingerprintDetectionSummary[];
  pixelEvents?: PixelEventSummary[];
  status?: number | null;
};

function makeCorpus(sampleSize: number): CorpusStats {
  return {
    version: 1,
    generatedAt: new Date(0).toISOString(),
    sampleSize,
    metrics: {
      thirdPartyDomains: { count: sampleSize, min: 0, max: 50, p50: 8, p75: 18, p90: 30, p95: 42 },
      thirdPartyCookies: { count: sampleSize, min: 0, max: 30, p50: 2, p75: 6, p90: 12, p95: 20 }
    }
  };
}

function makeTrackerDomain(domain: string, requests: number, entity: string, category: string): DomainSummary {
  return {
    domain,
    requests,
    thirdParty: true,
    tracker: { domain, entity, category, confidence: "curated" },
    statuses: [200],
    resourceTypes: ["script"]
  };
}

function makeInputMonitoringDetection(thirdPartyOrigins: string[]): FingerprintDetectionSummary {
  return {
    kind: "input-monitoring",
    heuristic: "input-listener-coverage-v1",
    count: 1,
    evidence: {
      eventTypes: ["input", "keydown"],
      listenerTargets: ["input"],
      thirdPartyOrigins,
      totalListenerCalls: 4
    }
  };
}

function makeCanvasDetection(): FingerprintDetectionSummary {
  return {
    kind: "canvas-fingerprinting",
    heuristic: "openwpm-canvas-v1",
    count: 1,
    evidence: {
      readApis: ["canvas.toDataURL"],
      maxCanvasWidth: 280,
      maxCanvasHeight: 60,
      maxDistinctTextCharacters: 24,
      maxTextWriteCalls: 3
    }
  };
}

function makeResult(overrides: ResultOverrides = {}): ScanResult {
  const domains = overrides.domains ?? [];
  const thirdPartyRequests = overrides.thirdPartyRequests ?? domains.reduce((total, domain) => total + domain.requests, 0);
  const knownTrackerRequests = domains.filter((domain) => domain.tracker).reduce((total, domain) => total + domain.requests, 0);
  let nextRequestId = 1;
  const requests = domains.flatMap((domain) =>
    Array.from({ length: domain.requests }, (): NetworkRequestRecord => {
      const id = nextRequestId;
      nextRequestId += 1;
      return {
        id,
        url: `https://fixture.invalid/request-${id}`,
        domain: domain.domain,
        method: "GET",
        resourceType: domain.resourceTypes[0] ?? "other",
        status: domain.statuses[0] ?? null,
        thirdParty: domain.thirdParty,
        tracker: domain.tracker,
        blockedByShields: domain.blockedByShields,
        startedAtMs: id
      };
    })
  );

  return {
    ok: true,
    schemaVersion: SCAN_REPORT_SCHEMA_VERSION,
    reportType: "single",
    summary: {
      pageTitle: "",
      status: overrides.status === undefined ? 200 : overrides.status,
      durationMs: 1,
      firstPartyDomain: overrides.firstPartyDomain ?? "example.com",
      totalRequests: overrides.totalRequests ?? thirdPartyRequests + 5,
      thirdPartyRequests,
      knownTrackerRequests,
      thirdPartyDomains: overrides.thirdPartyDomains ?? domains.length,
      cookies: overrides.cookies ?? overrides.thirdPartyCookies ?? 0,
      thirdPartyCookies: overrides.thirdPartyCookies ?? 0,
      storageEntries: 0,
      fingerprintEvents: overrides.fingerprintEvents ?? 0
    },
    conditions: {
      requestedUrl: "https://example.com/",
      finalUrl: "https://example.com/",
      scannedAt: new Date(0).toISOString(),
      chromiumVersion: "test",
      userAgent: "test",
      timezone: "UTC",
      locale: "en-US",
      language: "en-US",
      viewport: { width: 1440, height: 980, isMobile: false },
      gpcEnabled: false,
      consentMode: "observe",
      automation: "playwright-chromium",
      headless: true,
      scannerEgress: "test",
      trackerCatalog: { source: "test", version: "test", region: "test", entries: 0, curatedOverrides: 0, license: "test" },
      scannerDisclosure: "test"
    },
    requests,
    domains,
    cookies: [],
    storage: [],
    fingerprintEvents: [],
    fingerprintDetections: overrides.fingerprintDetections ?? [],
    ...(overrides.pixelEvents ? { pixelEvents: overrides.pixelEvents } : {}),
    screenshot: null,
    warnings: []
  };
}

test("a tampered wire diff cannot drive the headline; numbers derive from the two arms", () => {
  const baseline = makeResult({
    firstPartyDomain: "heavy.example",
    domains: [makeTrackerDomain("ads.example", 60, "AdCo", "advertising")],
    totalRequests: 100,
    thirdPartyRequests: 60,
    thirdPartyDomains: 12
  });
  const variant = makeResult({
    firstPartyDomain: "heavy.example",
    domains: [makeTrackerDomain("ads.example", 5, "AdCo", "advertising")],
    totalRequests: 45,
    thirdPartyRequests: 5,
    thirdPartyDomains: 2
  });
  const report = shieldsPair(baseline, variant);
  // An uploaded report can carry any diff block it likes; the headline must
  // quote the arms' recorded counts, never the wire's precomputed claim.
  report.diff.thirdPartyRequests = { before: 9999, after: 9998, delta: -1 };
  report.diff.totalRequests = { before: 12345, after: 12345, delta: 0 };

  const headline = buildReportHeadline(viewFromV1Report(report));
  assert.match(headline.headline, /heavy\.example recorded 55 fewer third-party requests in the visit configured for Brave-list blocking\./);
  assert.match(headline.subhead, /made 100 requests/);
});

// Axis-valid pair builders: the eligibility gate now verifies the DECLARED
// experiment actually happened (GPC off->on, an unblocked baseline vs a
// blocking variant, accept-all vs reject-all), so test pairs must vary their
// axis the way real producer runs do.
function gpcPair(baseline: ScanResult, variant: ScanResult) {
  baseline.conditions = { ...baseline.conditions, gpcEnabled: false };
  variant.conditions = { ...variant.conditions, gpcEnabled: true };
  return createGpcComparisonReport(baseline, variant);
}

function shieldsPair(baseline: ScanResult, variant: ScanResult) {
  const adblock = { active: true, source: "brave", lists: 3, fetchedAt: "2026-01-01T00:00:00.000Z" };
  baseline.conditions = { ...baseline.conditions, shieldsMode: "classification" as const, adblock: { ...adblock } };
  variant.conditions = { ...variant.conditions, shieldsMode: "block-simulation" as const, adblock: { ...adblock } };
  return createShieldsComparisonReport(baseline, variant);
}

function consentPair(accept: ScanResult, reject: ScanResult) {
  accept.conditions = { ...accept.conditions, consentMode: "accept-all" as const };
  reject.conditions = { ...reject.conditions, consentMode: "reject-all" as const };
  return createConsentComparisonReport(accept, reject);
}

test("platforms whose requests all went unanswered get attempt wording, not receipt wording", () => {
  // A request record is created at dispatch; statuses: [] means no response
  // was ever observed, so "told X you were here" would overclaim receipt.
  const result = makeResult({
    firstPartyDomain: "shop.example",
    domains: [
      { ...makeTrackerDomain("google-analytics.com", 6, "Google", "analytics / advertising"), statuses: [] },
      { ...makeTrackerDomain("facebook.net", 4, "Meta", "social / advertising pixel"), statuses: [] }
    ],
    thirdPartyRequests: 10,
    thirdPartyDomains: 2
  });

  const headline = buildReportHeadline(viewFromV1Report(result));
  assert.match(headline.headline, /shop\.example sent requests to catalogued Google and Meta domains during this visit\./);
  assert.match(headline.subhead, /Responses were recorded for 0 of 2 services/);
});

test("a mixed answered/unanswered platform set names only the answered platforms as told", () => {
  const result = makeResult({
    firstPartyDomain: "shop.example",
    domains: [
      makeTrackerDomain("google-analytics.com", 6, "Google", "analytics / advertising"),
      { ...makeTrackerDomain("facebook.net", 4, "Meta", "social / advertising pixel"), statuses: [] }
    ],
    thirdPartyRequests: 10,
    thirdPartyDomains: 2
  });

  const headline = buildReportHeadline(viewFromV1Report(result));
  assert.match(headline.headline, /shop\.example sent requests to catalogued Google and Meta domains during this visit\./);
  assert.match(headline.subhead, /Responses were recorded for 1 of 2 services/);
});

test("unanswered tracking companies get sent-not-shared wording", () => {
  const result = makeResult({
    firstPartyDomain: "shop.example",
    domains: [
      { ...makeTrackerDomain("quiet-tracker.example", 3, "Quiet Analytics", "analytics"), statuses: [] }
    ],
    thirdPartyRequests: 3,
    thirdPartyDomains: 1
  });

  const headline = buildReportHeadline(viewFromV1Report(result));
  assert.match(headline.headline, /shop\.example sent requests to 1 distinct catalogued tracking-related service during this visit\./);
  assert.match(headline.subhead, /Responses were recorded for 0 of 1 service/);
});

test("reportPageTitle prefixes the domain only when the headline does not already name the site", () => {
  const base = {
    tone: "info" as const,
    kicker: "What this actually means",
    subhead: "subhead",
    subheadPrimaryClaim: "subhead",
    caveat: "caveat",
    stats: [],
    shareText: "share",
    semantic: {
      story: "observed-activity" as const,
      reassuring: false,
      runScope: "display" as const,
      subjectScope: "requested-page" as const,
      assertedClaims: [],
      absenceClaims: []
    }
  };
  // Most branches name the site themselves; prefixing again produced
  // "webmd.com: webmd.com loaded ..." in every tab title and page header.
  assert.equal(
    reportPageTitle({ ...base, domain: "webmd.com", headline: "webmd.com loaded 306 fewer third-party requests with Brave-list blocking on." }),
    "webmd.com loaded 306 fewer third-party requests with Brave-list blocking on."
  );
  // Domain matching is case-insensitive and position-independent.
  assert.equal(
    reportPageTitle({ ...base, domain: "shop.example", headline: "Off-site requests to shop.example dropped 62% with a privacy signal on." }),
    "Off-site requests to shop.example dropped 62% with a privacy signal on."
  );
  // A headline that never names the site still gets the identifying prefix.
  assert.equal(
    reportPageTitle({ ...base, domain: "shop.example", headline: "This visit looked quiet." }),
    "shop.example: This visit looked quiet."
  );
});

test("a two-visit headline names the visit its secondary signals came from", () => {
  // Committed npr.org consent pair (the ledger pins it): the pair supports no
  // comparison, so the headline falls back to the lead visit's story, and the
  // listener and fingerprint signals are that one visit's.
  const pair = buildReportHeadline(ledgerPinnedReportView("20260702-74b79a8d1cc1bd9cffeefab7ea0890bc"));
  assert.match(
    pair.subhead,
    / In the visit labeled Accept-all attempt, it also looks like keyboard-input listeners were registered through a call chain that included a cross-site script and 2 browser-fingerprinting heuristics matched\./
  );
  assert.doesNotMatch(pair.subhead, / It also looks like /);

  // A single-visit report keeps the plain clause; the chain-wording test
  // above pins its opening words.
});

test("a two-visit headline names the visit its sentence describes", () => {
  // Each sentence below reads the lead visit alone. On a report with two
  // visits "this visit" does not say which, so the headline gives the label
  // the report shows for that visit. Both reports are ledger-pinned.
  const consentPair = buildReportHeadline(ledgerPinnedReportView("20260702-74b79a8d1cc1bd9cffeefab7ea0890bc"));
  assert.match(consentPair.headline, / during the visit labeled Accept-all attempt\.$/);
  // The label leads here: "labeled No blocking matched" misreads as one phrase.
  const shieldsPairHeadline = buildReportHeadline(ledgerPinnedReportView("20260721-4273aca23e2843746c105fea36a8ebee"));
  assert.equal(
    shieldsPairHeadline.headline,
    "In the visit labeled No blocking, at least 2 retained requests matched Brave Shields filter lists."
  );
  for (const headline of [consentPair, shieldsPairHeadline]) assert.doesNotMatch(headline.headline, /this visit/);
});

test("a subhead that opens with a censored count opens in upper case", () => {
  // Committed, ledger-pinned Shields pair whose lead visit has a censored
  // request log and no evaluated-request count.
  const pair = buildReportHeadline(ledgerPinnedReportView("20260721-4273aca23e2843746c105fea36a8ebee"));
  assert.match(pair.subhead, /^At least 2 retained requests matched while loading normally\. This run records no evaluated-request count/);
});

test("a GPC pair with requests left never reads 100% fewer, and its lead carries the counts", () => {
  const visit = (count: number) =>
    makeResult({
      firstPartyDomain: "example.com",
      domains: count > 0 ? [makeTrackerDomain("cdn.example.org", count, "Example Hosting", "cdn / hosting")] : [],
      thirdPartyRequests: count,
      thirdPartyDomains: count > 0 ? 1 : 0
    });
  const lead = (before: number, after: number) => buildReportHeadline(viewFromV1Report(gpcPair(visit(before), visit(after))));
  const capped = lead(250, 1);
  assert.equal(capped.headline, "example.com made 99% fewer off-site requests (250 → 1) in the visit configured with a privacy signal.");
  assert.match(capped.subhead, /^With Global Privacy Control configured, off-site requests were 99% lower \(250 → 1\)\./);
  assert.ok(capped.shareText.startsWith(capped.headline), "the share text travels with the counts");
  assert.match(lead(200, 1).headline, /made 99% fewer off-site requests \(200 → 1\)/);
  assert.match(lead(100, 0).headline, /made 100% fewer off-site requests \(100 → 0\)/);
});

test("an equal GPC request count does not establish equal service identities", () => {
  const arm = (name: string) => makeResult({
    domains: [makeTrackerDomain("cdn.example", 4, name, "analytics")],
    thirdPartyRequests: 4, thirdPartyDomains: 1
  });
  const report = buildReportHeadline(viewFromV1Report(gpcPair(arm("First"), arm("Second"))));
  assert.doesNotMatch(report.headline, /still/);
  assert.match(report.subhead, /matched service names differed/);
});

test("a Reject-all alias or own-organization match precludes a clean absence", () => {
  for (const alias of [true, false]) {
    const view = verifiedConsentView({ acceptTrackers: true, rejectTrackers: !alias, classification: true });
    const reject = view.runs[1];
    if (alias) {
      reject.evidence.cnameCloaks = [{
        host: "metrics.example.org", cname: "tracker.example.net",
        tracker: makeTrackerDomain("tracker.example.net", 1, "Tracker", "analytics").tracker!
      }];
    } else {
      reject.domain = "google.com";
    }
    const headline = buildReportHeadline(view);
    const card = buildFindings(view, null, undefined, "variant").find(c => c.id === "consent-comparison")!;
    const context = alias ? /DNS alias/ : /own organization/;
    assert.match(headline.subhead, context);
    assert.ok(!headline.semantic.absenceClaims.includes("third-party-services"));
    assert.match(card.lead, context);
    assert.equal(card.level, "info");
  }
});

test("cross-site totals belong to the whole visit and a service without a response is an attempt", () => {
  const result = makeResult({
    domains: [makeTrackerDomain("analytics.example", 1, "Example", "analytics")],
    thirdPartyRequests: 15, thirdPartyDomains: 4
  });
  result.requests.forEach(r => { r.status = null; });
  const { headline, subhead } = buildReportHeadline(viewFromV1Report(result));
  assert.match(headline, /sent requests to/);
  assert.match(subhead, /0 of 1 service\. Other deliveries are unconfirmed\. Across all .*15 cross-site requests to 4 hosts/);
});

test("sparse legacy visits identify the observation limit without diagnosing a block", () => {
  const run = makeResult({ totalRequests: 3 });
  run.requests = ["document", "stylesheet", "image"].map((resourceType, id) => ({
    id, url: run.conditions.requestedUrl, domain: "example.com", method: "GET", resourceType,
    status: 200, thirdParty: false, tracker: null, blockedByShields: false, startedAtMs: id
  }));
  const pair = shieldsPair(run, structuredClone(run));
  const before = JSON.stringify(pair);
  const view = viewFromV1Report(pair);
  assert.equal(view.claims.pairComparison?.allowed, false);
  const sparse = buildReportHeadline(view);
  assert.equal(sparse.semantic.story, "subject-unverified");
  assert.match(sparse.subhead, /at most three requests/);
  assert.doesNotMatch(sparse.subhead, /challenge|blocked|unreadable/);
  assert.match(buildFindings(view, null)[0].lead ?? "", /at most three requests/);
  assert.equal(JSON.stringify(pair), before);
  run.requests[2].resourceType = "script";
  assert.equal(viewFromV1Report(run).runs[0].quality.outcome, "complete");
  run.requests[0].status = 307;
  run.requests[1].resourceType = "document";
  run.conditions.finalUrl = "https://example.com/redirect";
  const redirected = viewFromV1Report(run);
  assert.match(buildReportHeadline(redirected).subhead, /redirected to a different address/);
  run.summary.pageTitle = "Example";
  assert.equal(viewFromV1Report(run).runs[0].quality.outcome, "complete");
});

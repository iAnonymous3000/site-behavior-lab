import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  PAGE_SUBJECT_UNVERIFIED_WARNING,
  SUSPECTED_CHALLENGE_OR_SOFT_BLOCK_WARNING
} from "./bot-wall-classifier";
import {
  createConsentComparisonReport,
  createGpcComparisonReport,
  createShieldsComparisonReport,
  createTemporalComparisonReport
} from "./compare-reports";
import { corpusCohortIdentityForView } from "./corpus-cohort";
import { loadCommittedCorpusStats } from "./current-scan-cohort";
import {
  EARLIER_RESULT_LINK,
  findingLookCloser,
  findingNewVisit,
  LOOK_CLOSER_CARD,
  NEW_VISIT_CARD,
  NEW_VISIT_MODE,
  type FindingLookCloser,
  type FindingNewVisit,
  type LookCloserVariant
} from "./finding-look-closer";
import {
  CUT_SHORT_LIMIT,
  FORMED_FINDING_LIMITS,
  NAMED_FINDING_LIMITS,
  NEW_FINDING_LIMITS,
  WHOLE_FINDING_LIMITS,
  cardSentences,
  wholeLimitHoldsString
} from "./finding-limits";
import { buildReportShare } from "./report-locator";
import { reportNewVisitFrom, reportNewVisitTarget } from "./report-rescan-targets";
import { normalizeScanUrl, resolveScanPrefillNavigation } from "./scan-prefill";
import { GPC_WORKER_CAPTURE_LOSS_WARNING } from "./gpc-injection";
import {
  buildEvidenceHash,
  findingCardDomId,
  parseEvidenceHash,
  renderedEvidenceArm,
  type EvidenceArm
} from "./report-evidence-navigation";
import { buildReportFacts, REPORT_SEVERITY_LABELS, type ReportFacts } from "./report-facts";
import { requestMatchesQuery, requestMatchesSignalFilter } from "./request-log-filters";
import {
  bottomLineBenchmarkScope,
  bottomLineSignalTitle,
  buildFindings,
  methodologyBenchmarkScope,
  provenanceChangeText,
  requestProvenanceSummary,
  type Finding,
  type FindingIconKey
} from "./report-findings";
import { buildReportHeadline } from "./report-headline";
import { frozenReportView, ledgerPinnedReportView, ledgerPinnedReportWire } from "./pinned-reports";
import { HEADLINE_PLATFORMS, detectionLabel, isTrackingTrackerMatch } from "./report-insights";
import { COMPARED_POLICY_CLAIM_KINDS, MAX_POLICY_TEXT_CHARS } from "./privacy-policy";
import { reviewedOwnershipRelationship } from "./reviewed-ownership";
import type { CorpusStats } from "./corpus-stats";
import { readStoredScanReport } from "./scan-report-reader";
import {
  CNAME_LOOKUP_FAILED_WARNING,
  FINGERPRINT_OBSERVER_CAPTURE_LOSS_WARNING,
  INVALID_UPSTREAM_RESPONSE_WARNING,
  KEYSTROKE_PROBE_TEST_INCOMPLETE_WARNING,
  PIXEL_DECODE_CAPTURE_LOSS_WARNING,
  POLICY_LINK_SEARCH_INCOMPLETE_WARNING
} from "./scan-runtime";
import { buildComparisonDiffV2, evaluateQuality } from "./scan-report-v2-evaluators";
import { R2_NAVIGATION_STATUS_UNREPRESENTABLE } from "./scan-report-v2-http-status";
import type { ScanRunV2R2 } from "./scan-report-v2-r2";
import { evaluateComparabilityR2 } from "./scan-report-v2-r2-evaluators";
import {
  makeConsentInterventionReportV2R2,
  makeDescriptiveReportV2R2,
  makeGpcInterventionReportV2R2,
  makePublicSingleReportV2R2,
  makeShieldsInterventionReportV2R2,
  makeTemporalReportV2R2
} from "./scan-report-v2-r2-fixtures";
import { makeInterventionComparisonReportV2, makePublicSingleReportV2 } from "./scan-report-v2-fixtures";
import {
  displayRunView,
  familyCensoredOnRun,
  requestEvidenceState,
  toReportView,
  viewFromV1Report,
  viewFromV2,
  type ReportView
} from "./scan-report-views";
import { runCensorshipNotes } from "./scan-report-censorship";
import { formatCount } from "./text-format";
import { findTrackerMatch, trackerCatalogRecords } from "./tracker-catalog";
import {
  SCAN_REPORT_SCHEMA_VERSION,
  type CnameCloak,
  type DomainSummary,
  type FingerprintDetectionSummary,
  type NetworkRequestRecord,
  type PixelMatchField,
  type PrivacyPolicyClaimKind,
  type ScanResult
} from "./types";

const VALID_ICON_KEYS: Set<FindingIconKey> = new Set([
  "globe",
  "network",
  "radar",
  "cookie",
  "eye",
  "keyboard",
  "fingerprint",
  "shield-check",
  "check",
  "alert",
  "file-text"
]);

/** The longest sentence a findings card may show, like the bottom line's method sentence. */
const MAX_CARD_SENTENCE_WORDS = 30;

function byId(findings: Finding[], id: string): Finding {
  const finding = findings.find((item) => item.id === id);
  assert.ok(finding, `expected a "${id}" finding`);
  return finding;
}

test("leads with the bottom line and never caps the cards it emits", () => {
  const result = makeResult({
    domains: [makeTrackerDomain("google-analytics.com", 6, "Google", "analytics")],
    thirdPartyRequests: 6,
    thirdPartyDomains: 1
  });

  const findings = buildFindings(viewFromV1Report(result), null);

  assert.equal(findings[0].id, "bottom-line");
  const ids = findings.map((finding) => finding.id);
  for (const expected of ["third-party-services", "named-platforms", "ga-remarketing", "third-party-cookies", "fingerprint-apis"]) {
    assert.ok(ids.includes(expected), `expected a "${expected}" card`);
  }
  // Every icon must be a known key so the UI's icon map can render it.
  for (const finding of findings) {
    assert.ok(VALID_ICON_KEYS.has(finding.icon), `unknown icon key: ${finding.icon}`);
  }
});

test("an HTTP error load gets a failed-load bottom line, not a low-signal one", () => {
  const result = makeResult({ firstPartyDomain: "blocked.example", status: 403, totalRequests: 1 });

  const findings = buildFindings(viewFromV1Report(result), null);

  const bottomLine = findings[0];
  assert.equal(bottomLine.id, "bottom-line");
  assert.equal(bottomLine.icon, "alert");
  assert.match(bottomLine.title, /requested page returned HTTP 403/);
  assert.match(bottomLine.lead, /HTTP 403/);
  assert.doesNotMatch(bottomLine.title, /few review signals/);
  // A 403 is a refusal, not an outage: the site answered. Advising a retry "when
  // the site is reachable" pointed readers at a loop.
  assert.doesNotMatch(bottomLine.detail, /when the site is reachable/);
  assert.match(bottomLine.detail, /answered and denied this visit/);
  assert.match(bottomLine.detail, /status alone cannot distinguish/);
  assert.doesNotMatch(bottomLine.detail, /most common reason|does not disguise itself/);

  // An error page cannot support reassuring absence cards. This branch used to
  // return before the hedge that the failed-navigation branch applies.
  const absence = findings.filter((finding) => finding.id !== "bottom-line");
  assert.ok(absence.length > 0, "expected absence cards to hedge");
  for (const finding of absence) {
    assert.notEqual(finding.level, "ok");
    assert.notEqual(finding.level, "quiet");
    assert.match(finding.detail, /error or block page, not the site/);
  }
});

test("subresource access statuses never replace a successful page with a failed-load finding", () => {
  for (const subresourceStatus of [401, 403, 429]) {
    const result = makeResult({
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
    const findings = buildFindings(viewFromV1Report(result), null);
    assert.doesNotMatch(findings[0].title, /did not serve its page/, String(subresourceStatus));
    assert.match(byId(findings, "third-party-services").lead, /Google appeared in the request log/);
  }
});

test("catalog, cookie, and ownership cards state only what their evidence supports", () => {
  const result = makeResult({
    firstPartyDomain: "youtube.com",
    domains: [makeTrackerDomain("stats.g.doubleclick.net", 2, "Google", "advertising")],
    thirdPartyRequests: 2,
    thirdPartyDomains: 1,
    thirdPartyCookies: 1
  });

  const findings = buildFindings(viewFromV1Report(result), null);
  const services = byId(findings, "third-party-services");
  assert.match(services.detail, /does not establish why an individual request occurred/);
  assert.doesNotMatch(services.detail, /can profile visitors/);
  assert.match(services.detail, /not evidence of disclosure to an outside company/);

  const platforms = byId(findings, "named-platforms");
  assert.match(platforms.title, /within the site's reviewed organization/);
  assert.match(platforms.detail, /does not support an outside-recipient disclosure claim/);

  const cookies = byId(findings, "third-party-cookies");
  assert.match(cookies.detail, /does not retain cookie values or partition keys/);
  assert.match(cookies.detail, /does not establish whether a cookie was a persistent identifier/);
  assert.doesNotMatch(cookies.detail, /can help outside services recognize/);
});

test("an HTTP-200 suspected soft block hedges every reassuring absence card", () => {
  const result = makeResult({ firstPartyDomain: "www.amazon.com", status: 200, totalRequests: 3 });
  result.warnings.push(SUSPECTED_CHALLENGE_OR_SOFT_BLOCK_WARNING);

  const findings = buildFindings(viewFromV1Report(result), null);
  assert.match(findings[0].title, /suspected challenge or soft block/);
  assert.match(findings[0].lead, /robot check, CAPTCHA, or blocking consent interstitial/);
  assert.doesNotMatch(findings[0].title, /few review signals/);
  assert.equal(findings.some((finding) => finding.level === "ok" || finding.level === "quiet"), false);
  assert.match(byId(findings, "third-party-services").detail, /interstitial, not the site/);
  assert.match(byId(findings, "third-party-cookies").detail, /interstitial, not the site/);
});

test("an unverified page subject hedges every reassuring absence card", () => {
  const result = makeResult({ firstPartyDomain: "unknown-subject.example", status: 200, totalRequests: 4 });
  result.warnings.push(PAGE_SUBJECT_UNVERIFIED_WARNING);

  const findings = buildFindings(viewFromV1Report(result), null);
  assert.match(findings[0].title, /page subject was not verified/);
  assert.doesNotMatch(findings[0].title, /few review signals/);
  assert.equal(findings.some((finding) => finding.level === "ok" || finding.level === "quiet"), false);
  assert.match(byId(findings, "third-party-services").detail, /does not describe the site/);
  assert.match(byId(findings, "third-party-cookies").detail, /does not describe the site/);
});

test("a failed r2 navigation with an unrepresentable status leads with incomplete navigation, not reassurance", () => {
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

  const findings = buildFindings(viewFromV2(report, 2), null);
  const bottomLine = findings[0];
  assert.equal(bottomLine.id, "bottom-line");
  assert.equal(bottomLine.level, "info");
  assert.match(bottomLine.title, /main page did not complete a trustworthy load/);
  assert.match(bottomLine.lead, /outside this frozen report format's representable range/);
  // The copy must not claim the code was deliberately withheld: post
  // scanner-warning-patterns-v8 the exact code survives in the scan warnings,
  // and older r2 reports lost it to redaction rather than to a choice.
  assert.match(bottomLine.lead, /status field is left empty rather than coerced/);
  assert.doesNotMatch(bottomLine.lead, /withheld/);
  assert.match(bottomLine.detail, /incomplete visit, not a positive privacy conclusion/);
  assert.doesNotMatch(`${bottomLine.title} ${bottomLine.lead}`, /few review signals|HTTP \d{3}/);
  assert.equal(byId(findings, "third-party-services").level, "info");
  assert.equal(findings.some((finding) => finding.level === "ok" || finding.level === "quiet"), false);
  assert.match(byId(findings, "third-party-cookies").detail, /absence describes only an incomplete visit/);
});

test("failed and request-capped visits never receive corpus benchmark labels", () => {
  const corpus = makeCorpus(60);
  const visits = [
    makeResult({ firstPartyDomain: "blocked.example", status: 403, totalRequests: 1 }),
    makeResult({ firstPartyDomain: "capped.example", totalRequests: 1200 })
  ];

  for (const visit of visits) {
    const findings = buildFindings(viewFromV1Report(visit), corpus);
    assert.equal(byId(findings, "third-party-services").benchmark, undefined);
    assert.equal(byId(findings, "third-party-cookies").benchmark, undefined);
  }
});

test("a request-capped quiet visit gets an incomplete-evidence bottom line, not a quiet one", () => {
  const result = makeResult({ firstPartyDomain: "quiet.example", totalRequests: 1200 });

  const findings = buildFindings(viewFromV1Report(result), null);

  const bottomLine = findings[0];
  assert.equal(bottomLine.id, "bottom-line");
  assert.equal(bottomLine.level, "info");
  assert.equal(bottomLine.icon, "alert");
  assert.match(bottomLine.title, /cut short/);
  assert.match(bottomLine.lead, /request-recording cap/);
  assert.doesNotMatch(bottomLine.title, /few review signals/);
});

test("absence claims over censored evidence hedge instead of reassuring", () => {
  // The cap aborts subsequent loads, which also suppresses the scripts that
  // would have set cookies, fired pixels, or called fingerprinting APIs, so
  // EVERY absence card on a capped run drops to "info" and says the absence
  // covers only pre-cutoff evidence.
  const result = makeResult({ firstPartyDomain: "quiet.example", totalRequests: 1200 });

  const findings = buildFindings(viewFromV1Report(result), null);

  const services = byId(findings, "third-party-services");
  assert.equal(services.level, "info");
  assert.match(services.detail, /covers only what was recorded before the cutoff/);
  const platforms = byId(findings, "named-platforms");
  assert.equal(platforms.level, "info");
  assert.match(platforms.detail, /covers only what was recorded before the cutoff/);
  const ga = byId(findings, "ga-remarketing");
  assert.equal(ga.level, "info");
  // The cap aborts subsequent loads, which also suppresses the scripts that
  // would have set cookies, so the cookie absence hedges too.
  const cookies = byId(findings, "third-party-cookies");
  assert.equal(cookies.level, "info");
  assert.match(cookies.detail, /covers only what was recorded before the cutoff/);
});

test("a v1 Shields card quotes no fingerprint-call delta; detector versions were never recorded", () => {
  const baseline = makeResult({
    firstPartyDomain: "heavy.example",
    domains: [makeTrackerDomain("ads.example", 60, "AdCo", "advertising")],
    totalRequests: 100,
    thirdPartyRequests: 60,
    thirdPartyDomains: 12
  });
  const variant = makeResult({ firstPartyDomain: "heavy.example", totalRequests: 45, thirdPartyRequests: 5, thirdPartyDomains: 2 });

  const card = byId(buildFindings(viewFromV1Report(shieldsPair(baseline, variant)), null), "shields-comparison");
  // The detector-findings family is denied on every v1 pair, so the card must
  // compose without a fingerprint-call delta anywhere.
  assert.doesNotMatch(`${card.lead} ${card.evidence}`, /fingerprint-like call/);
  assert.match(card.lead, /55 fewer third-party requests/);
});

test("a Shields pair with mixed directions never reads as 'fewer tracking signals'", () => {
  // Khan Academy case: more third-party requests but one fewer known-service
  // request. Signed per-family reporting, never clamped or summed.
  const baseline = makeResult({
    firstPartyDomain: "learn.example",
    domains: [
      makeTrackerDomain("ads.example", 3, "AdCo", "advertising"),
      makeTrackerDomain("pixels.example", 1, "PixelCo", "advertising")
    ],
    totalRequests: 60,
    thirdPartyRequests: 20,
    thirdPartyDomains: 6
  });
  const variant = makeResult({
    firstPartyDomain: "learn.example",
    domains: [makeTrackerDomain("ads.example", 3, "AdCo", "advertising")],
    totalRequests: 70,
    thirdPartyRequests: 28,
    thirdPartyDomains: 6
  });

  const card = byId(buildFindings(viewFromV1Report(shieldsPair(baseline, variant)), null), "shields-comparison");
  assert.equal(card.level, "info");
  assert.match(card.title, /Mixed changes observed in the Brave-list blocking attempt/);
  assert.match(card.lead, /8 more third-party requests/);
  assert.match(card.lead, /1 fewer tracking-related service request/);
  assert.doesNotMatch(card.title, /Fewer tracking signals/);
  assert.doesNotMatch(card.lead, /0 fewer/);
});

test("names major platforms and escalates the third-party card", () => {
  const result = makeResult({
    firstPartyDomain: "news.example",
    domains: [
      makeTrackerDomain("google-analytics.com", 6, "Google", "analytics"),
      makeTrackerDomain("facebook.net", 4, "Meta", "social / advertising pixel"),
      makeTrackerDomain("analytics.tiktok.com", 3, "TikTok", "advertising")
    ],
    thirdPartyRequests: 13,
    thirdPartyDomains: 3
  });

  const findings = buildFindings(viewFromV1Report(result), null);

  const platforms = byId(findings, "named-platforms");
  assert.equal(platforms.level, "warn");
  assert.match(platforms.lead, /Google, Meta and TikTok/);

  const services = byId(findings, "third-party-services");
  assert.equal(services.title, "Catalogued service domains recorded responses during this visit");
  assert.match(services.detail, /Functional catalog labels include/);
  assert.doesNotMatch(services.detail, /Observed categories/);
});

test("major-platform evidence counts exact tracking-role request rows on a mixed matched host", () => {
  const result = makeResult({
    firstPartyDomain: "news.example",
    domains: [
      makeTrackerDomain("{label}.google.com", 56, "Google", "advertising"),
      // A catalogued tracking host that is NOT one of the headline platforms.
      // Without it, dropping the platform scoping still counts 48 and the test
      // stays green through the mutation it exists to catch.
      makeTrackerDomain("{label}.casalemedia.example", 120, "Casale", "advertising")
    ],
    thirdPartyRequests: 176,
    thirdPartyDomains: 2
  });
  // The host summary preserves the catalog identity because some rows match,
  // but these eight exact request rows did not match the catalog. Bounded to
  // the Google tail: nulling from 48 onward would also strip the non-platform
  // host and undo the discrimination it was added for.
  for (const request of result.requests.slice(48, 56)) request.tracker = null;
  // NO summary override. `makeResult` derives knownTrackerRequests from the
  // domain summary (176), which differs from the 48 exact rows this finding
  // must count. Pinning it to 48 made the fixture agree with itself no matter
  // which source the implementation read, so a switch to the summary counted
  // as a pass. The gap between 48 and 176 is the whole discriminating power.
  assert.notEqual(
    result.summary.knownTrackerRequests,
    48,
    "the fixture must not agree with the expected count by construction"
  );

  const platforms = byId(buildFindings(viewFromV1Report(result), null), "named-platforms");
  assert.match(platforms.lead, /catalogued domains for Google/);
  assert.equal(platforms.evidence, "48 requests to these platforms.");
  assert.doesNotMatch(platforms.evidence, /56/);
});

test("receipt wording attributes a shared-host response to its exact request entity", () => {
  const result = makeResult({
    domains: [makeTrackerDomain("shared-vendor.example", 2, "Pinterest", "advertising")],
    totalRequests: 2,
    thirdPartyRequests: 2,
    thirdPartyDomains: 1
  });
  result.requests[0].status = null;
  result.requests[1].tracker = {
    domain: "sentry.io",
    entity: "Sentry",
    category: "error monitoring",
    confidence: "curated"
  };

  // The v1 host summary retains Pinterest from the first request and the 200
  // response from Sentry's second request. The generic reader accepts this
  // legitimate mixed-match shape, so presentation code must not attribute
  // Sentry's response to Pinterest through that lossy summary.
  const read = readStoredScanReport(result);
  assert.equal(read.ok, true, "shared-host fixture must remain reader-valid");
  if (!read.ok || read.stored.schemaVersion !== 1) assert.fail("expected a valid v1 report");
  const view = viewFromV1Report(read.stored.report);

  const headline = buildReportHeadline(view);
  assert.match(headline.headline, /sent requests to catalogued Pinterest domains/);
  assert.match(headline.subhead, /Responses were recorded for 0 of 1 service/);
  assert.doesNotMatch(headline.subhead, /Pinterest recorded responses/);

  const services = byId(buildFindings(view, null), "third-party-services");
  assert.equal(services.title, "Requests were dispatched to catalogued service domains");
  assert.notEqual(services.title, "Catalogued service domains recorded responses during this visit");
});

test("major-platform discovery reads exact request matches instead of a lossy host summary", () => {
  const result = makeResult({
    firstPartyDomain: "news.example",
    domains: [
      makeTrackerDomain(
        "mixed-vendor.example",
        2,
        "Sentry",
        "error monitoring"
      )
    ],
    thirdPartyRequests: 2,
    thirdPartyDomains: 1
  });
  // A v1 host summary carries one catalog identity for the host, while exact
  // request rows can carry different reviewed matches. The Meta row must not
  // disappear merely because the lossy summary retained Sentry.
  result.requests[1].tracker = {
    domain: "facebook.net",
    entity: "Meta",
    category: "social / advertising pixel",
    confidence: "curated"
  };

  const platforms = byId(
    buildFindings(viewFromV1Report(result), null),
    "named-platforms"
  );
  assert.match(platforms.title, /catalogued major-platform domains/);
  assert.match(platforms.lead, /Meta/);
  assert.equal(platforms.evidence, "1 request to these platforms.");
  assert.doesNotMatch(
    `${platforms.title} ${platforms.lead}`,
    /No requests to major-platform/
  );
});

test("committed major-platform evidence reconciles to retained request rows, not host summaries", () => {
  // The corrections ledger pins this report, so retention keeps it published.
  const reportId = "20260727-3f4388acdcec5a5a1883ad2909ebf88b";
  const raw: unknown = JSON.parse(ledgerPinnedReportWire(reportId));
  const read = readStoredScanReport(raw);
  assert.equal(read.ok, true, `reader rejected committed report ${reportId}`);
  if (!read.ok || read.stored.schemaVersion !== 1) {
    assert.fail(`expected committed v1 report ${reportId}`);
  }
  const report = read.stored.report;
  assert.equal(report.reportType, "comparison");
  if (report.reportType !== "comparison") assert.fail("expected comparison report");

  const baseline = report.baseline;
  const inheritedHostSummaryCount = baseline.domains
    .filter(
      (domain) =>
        domain.thirdParty &&
        domain.tracker !== null &&
        HEADLINE_PLATFORMS.includes(domain.tracker.entity) &&
        isTrackingTrackerMatch(domain.tracker) &&
        reviewedOwnershipRelationship(baseline.summary.firstPartyDomain, domain.domain).kind !==
          "same-organization"
    )
    .reduce((total, domain) => total + domain.requests, 0);
  const exactRequestCount = baseline.requests.filter(
    (request) =>
      request.thirdParty &&
      request.tracker !== null &&
      HEADLINE_PLATFORMS.includes(request.tracker.entity) &&
      isTrackingTrackerMatch(request.tracker) &&
      reviewedOwnershipRelationship(baseline.summary.firstPartyDomain, request.domain).kind !==
        "same-organization"
  ).length;

  assert.equal(inheritedHostSummaryCount, 56, "fixture must preserve the overcounting shape");
  assert.equal(exactRequestCount, 48, "fixture must preserve the exact retained-row count");
  const platforms = byId(buildFindings(viewFromV1Report(report), null), "named-platforms");
  assert.equal(platforms.evidence, "48 requests to these platforms.");
});

test("flags Google Analytics remarketing only when the DoubleClick sync is present", () => {
  const withSync = makeResult({
    domains: [
      makeTrackerDomain("www.google-analytics.com", 4, "Google", "analytics"),
      makeTrackerDomain("stats.g.doubleclick.net", 1, "Google", "advertising")
    ],
    thirdPartyRequests: 5,
    thirdPartyDomains: 2
  });
  assert.equal(byId(buildFindings(viewFromV1Report(withSync), null), "ga-remarketing").level, "warn");

  const gaOnly = makeResult({
    domains: [makeTrackerDomain("www.google-analytics.com", 4, "Google", "analytics")],
    thirdPartyRequests: 4,
    thirdPartyDomains: 1
  });
  assert.equal(byId(buildFindings(viewFromV1Report(gaOnly), null), "ga-remarketing").title, "Google Analytics present, no remarketing signal");

  // Other *.g.doubleclick.net hosts are publisher ads / cookie matching, not the GA remarketing marker.
  const otherDoubleclick = makeResult({
    domains: [
      makeTrackerDomain("www.google-analytics.com", 4, "Google", "analytics"),
      makeTrackerDomain("securepubads.g.doubleclick.net", 2, "Google", "advertising")
    ],
    thirdPartyRequests: 6,
    thirdPartyDomains: 2
  });
  assert.equal(byId(buildFindings(viewFromV1Report(otherDoubleclick), null), "ga-remarketing").level, "ok");
});

test("the major-platform absence title is scoped to the catalog, as its lead is", () => {
  // instagram.com and fbcdn.net are Meta's, and the catalog carries neither:
  // the card may only say no CATALOGUED platform domain was requested.
  const result = makeResult({
    domains: [
      { ...makeTrackerDomain("www.instagram.com", 3, "x", "x"), tracker: null },
      { ...makeTrackerDomain("static.xx.fbcdn.net", 2, "x", "x"), tracker: null }
    ],
    thirdPartyRequests: 5,
    thirdPartyDomains: 2
  });
  const card = byId(buildFindings(viewFromV1Report(result), null), "named-platforms");
  assert.equal(card.title, "No requests to catalogued major-platform domains were recorded");
  assert.match(card.lead, /^No requests to catalogued /);
});

test("a Tag Manager request alone is never worded as Google Analytics being observed", () => {
  // googletagmanager.com serves the loader. A saved report generalizes the
  // path, so a container with no Analytics tag and the gtag.js library read
  // the same; the card may name only what the row shows.
  const tagManagerOnly = makeResult({
    domains: [makeTrackerDomain("www.googletagmanager.com", 1, "Google", "analytics / tag management")],
    thirdPartyRequests: 1,
    thirdPartyDomains: 1
  });
  const loaderCard = byId(buildFindings(viewFromV1Report(tagManagerOnly), null), "ga-remarketing");
  assert.equal(loaderCard.title, "Google Tag Manager loaded, no Analytics request recorded");
  assert.equal(loaderCard.level, "ok");
  for (const sentence of [loaderCard.title, loaderCard.lead, loaderCard.detail, loaderCard.evidence]) {
    assert.doesNotMatch(sentence, /Analytics was observed|analytics collection was observed|Google Analytics host observed/i);
  }
  assert.match(loaderCard.evidence, /^googletagmanager\.com observed; no google-analytics\.com/);

  // Each collection host still supports the Analytics sentence on its own.
  for (const host of ["region1.google-analytics.com", "analytics.google.com"]) {
    const collection = makeResult({
      domains: [
        makeTrackerDomain("www.googletagmanager.com", 1, "Google", "analytics / tag management"),
        makeTrackerDomain(host, 2, "Google", "analytics")
      ],
      thirdPartyRequests: 3,
      thirdPartyDomains: 2
    });
    assert.equal(
      byId(buildFindings(viewFromV1Report(collection), null), "ga-remarketing").title,
      "Google Analytics present, no remarketing signal",
      host
    );
  }

  // The remarketing marker keeps Blacklight's rule with the loader alone, and
  // names the request it saw instead of crediting an unobserved Analytics host.
  const loaderWithSync = makeResult({
    domains: [
      makeTrackerDomain("www.googletagmanager.com", 1, "Google", "analytics / tag management"),
      makeTrackerDomain("stats.g.doubleclick.net", 1, "Google", "advertising")
    ],
    thirdPartyRequests: 2,
    thirdPartyDomains: 2
  });
  const syncCard = byId(buildFindings(viewFromV1Report(loaderWithSync), null), "ga-remarketing");
  assert.equal(syncCard.level, "warn");
  assert.match(syncCard.lead, /^A request went to stats\.g\.doubleclick\.net/);
  assert.match(syncCard.evidence, /^googletagmanager\.com plus a request to stats\.g\.doubleclick\.net/);

  // With neither host the absence names every host it looked for.
  const neither = makeResult({ domains: [], thirdPartyRequests: 0, thirdPartyDomains: 0 });
  assert.equal(
    byId(buildFindings(viewFromV1Report(neither), null), "ga-remarketing").evidence,
    "No google-analytics.com, analytics.google.com or googletagmanager.com requests."
  );
});

test("no sentence asserts the remarketing sync absent over a DoubleClick host the report generalized", () => {
  // The public sanitizer writes stats.g.doubleclick.net and the ad-serving
  // hosts beside it (securepubads, googleads, cm) all as
  // "{label}.{label}.doubleclick.net". A published report with such a row can
  // neither show the sync nor rule it out, so "no remarketing sync" over it
  // is a claim the row does not support. 364 committed reports had one.
  const generalized = makeTrackerDomain("{label}.{label}.doubleclick.net", 3, "Google", "advertising");
  const cardFor = (domains: DomainSummary[]) =>
    byId(
      buildFindings(viewFromV1Report(makeResult({ domains, thirdPartyRequests: 5, thirdPartyDomains: domains.length })), null),
      "ga-remarketing"
    );
  const NO_SYNC = /no (?:DoubleClick )?remarketing s(?:ync|ignal)|without the stats\.g\.doubleclick\.net|nor its remarketing sync|no stats\.g\.doubleclick\.net request/i;
  const textOf = (card: { title: string; lead: string; detail: string; evidence: string }) =>
    [card.title, card.lead, card.detail, card.evidence].join(" ");

  const analytics = cardFor([makeTrackerDomain("www.google-analytics.com", 2, "Google", "analytics"), generalized]);
  assert.equal(analytics.title, "Google Analytics present; a remarketing sync cannot be told from this report");
  assert.equal(analytics.level, "info");
  assert.equal(analytics.claim?.mode, "presence");
  assert.doesNotMatch(textOf(analytics), NO_SYNC);

  const loader = cardFor([makeTrackerDomain("www.googletagmanager.com", 1, "Google", "analytics / tag management"), generalized]);
  assert.equal(loader.title, "Google Tag Manager loaded; a remarketing sync cannot be told from this report");
  assert.equal(loader.level, "info");
  assert.match(loader.lead, /recorded no request to a Google Analytics collection host/);
  assert.doesNotMatch(textOf(loader), NO_SYNC);

  // Neither Analytics nor its loader: the marker is not in question, and its absence is still not asserted.
  const neither = cardFor([generalized]);
  assert.equal(neither.title, "No Google Analytics observed");
  assert.doesNotMatch(textOf(neither), NO_SYNC);

  // With no such row the sync could only have appeared as one, so its absence stands.
  const clean = cardFor([makeTrackerDomain("www.google-analytics.com", 2, "Google", "analytics")]);
  assert.equal(clean.title, "Google Analytics present, no remarketing signal");
  assert.equal(clean.level, "ok");
  // A host the sanitizer leaves whole is not the sync host's shape.
  const whole = cardFor([
    makeTrackerDomain("www.google-analytics.com", 2, "Google", "analytics"),
    makeTrackerDomain("ad.doubleclick.net", 1, "Google", "advertising")
  ]);
  assert.equal(whole.title, "Google Analytics present, no remarketing signal");
});

test("treats operational-only services as not tracking", () => {
  const result = makeResult({
    domains: [
      makeTrackerDomain("sentry.io", 2, "Sentry", "error monitoring"),
      makeTrackerDomain("newrelic.com", 2, "New Relic", "performance monitoring"),
      makeTrackerDomain("security.example", 1, "Security Co", "security / anti-abuse"),
      makeTrackerDomain("cdn.example", 1, "CDN Co", "cdn / hosting"),
      makeTrackerDomain("consent.example", 1, "Consent Co", "consent management")
    ],
    thirdPartyRequests: 7,
    thirdPartyDomains: 5
  });

  const services = byId(buildFindings(viewFromV1Report(result), null), "third-party-services");
  assert.equal(services.title, "Operational service matches were recorded");
  assert.equal(services.level, "info");
  assert.match(services.detail, /operational, support, security, consent-management, or hosting roles/);
});

test("an unclassified service remains visible without becoming a tracking claim", () => {
  const result = makeResult({
    domains: [makeTrackerDomain("experiment.example", 3, "Google", "experimentation")],
    thirdPartyRequests: 3,
    thirdPartyDomains: 1
  });

  const findings = buildFindings(viewFromV1Report(result), null);
  const services = byId(findings, "third-party-services");
  assert.equal(services.level, "info");
  assert.equal(services.title, "Identified services have unclassified functional roles");
  assert.match(services.lead, /Google/);
  assert.match(services.detail, /not a basis for calling the service tracking-related/);
  assert.doesNotMatch(`${services.title} ${services.lead}`, /No known services matched/);

  const platforms = byId(findings, "named-platforms");
  assert.equal(platforms.level, "info");
  assert.equal(
    platforms.title,
    "Major-platform domains were identified without a tracking-role assignment"
  );
  assert.match(platforms.lead, /catalogued domains for Google/);
  assert.doesNotMatch(`${platforms.title} ${platforms.lead}`, /No requests .* were recorded/);
});

test("uses measured percentile wording when the corpus is usable, fixed thresholds otherwise", () => {
  const result = makeResult({
    domains: Array.from({ length: 20 }, (_, index) => makeTrackerDomain(`tracker${index}.example`, 2, `Vendor ${index}`, "advertising")),
    thirdPartyRequests: 40,
    thirdPartyDomains: 40
  });

  const withCorpus = buildFindings(viewFromV1Report(result), makeCorpus(60));
  assert.match(byId(withCorpus, "third-party-services").benchmark ?? "", /90th-percentile mark for .* across the 60 sites measured for this metric/);
  assert.match(byId(withCorpus, "bottom-line").detail, /each percentile card naming its metric-specific measured-site denominator/);
  assert.match(byId(withCorpus, "bottom-line").detail, /a curated set of popular, mostly commercial sites, not a random sample of the web/);
  assert.equal(byId(withCorpus, "bottom-line").benchmarkScope, "Severity percentiles come from the legacy-v1 cohort." + PERCENTILE_INCOMPLETE_VISITS_NOTE);

  // A corpus that also records its coverage names both concepts without
  // mislabeling loaded coverage as every attempted scan. The cohort and its
  // coverage are stated beside the methodology, not in the card: inside it
  // they made one sentence 88 words long.
  const withCoverage = buildFindings(viewFromV1Report(result), { ...makeCorpus(60), coverageSiteCount: 62 });
  const ranked = byId(withCoverage, "bottom-line");
  assert.equal(
    ranked.benchmarkScope,
    "Severity percentiles come from the legacy-v1 cohort. Each percentile card's measured sites are among 62 sites with a successful load. Request-capped, post-choice consent, and v2 loads are included in that coverage but excluded from this legacy-v1 cohort, while failed or block-page attempts are outside it." + PERCENTILE_INCOMPLETE_VISITS_NOTE
  );
  assert.doesNotMatch(ranked.detail, /legacy-v1|successful load|62/);
  assert.equal(ranked.detail, byId(withCorpus, "bottom-line").detail);
  assertSentencesAtMost(ranked, MAX_CARD_SENTENCE_WORDS);

  const withoutCorpus = buildFindings(viewFromV1Report(result), null);
  const fixedBenchmark = byId(withoutCorpus, "third-party-services").benchmark ?? "";
  assert.doesNotMatch(fixedBenchmark, /fully measured sites/);
  assert.match(byId(withoutCorpus, "bottom-line").detail, /fixed reference thresholds/);
  assert.equal(byId(withoutCorpus, "bottom-line").benchmarkScope, undefined);
});

/**
 * No sentence of a card's visible text runs past `limit` words, and no list
 * joins whole sentences with a comma or "and" ("...as matching., The baseline
 * visit ..."), which reads as one sentence however short its parts are. The
 * split is deliberately conservative: a sentence that opens with a numeral or
 * a lowercase word counts as part of the one before it.
 */
function assertSentencesAtMost(finding: Finding, limit: number) {
  for (const text of [
    finding.title,
    finding.lead,
    finding.detail,
    finding.evidence,
    finding.benchmark ?? "",
    finding.benchmarkScope ?? ""
  ]) {
    assertTextSentencesAtMost(finding.id, text, limit);
  }
}

function assertTextSentencesAtMost(id: string, text: string, limit: number) {
  assert.doesNotMatch(text, /[.!?](?:,| and) /, `${id} joins whole sentences into a list: ${text}`);
  for (const sentence of text.split(/(?<=[.!?])\s+(?=[A-Z"(])/)) {
    const words = sentence.match(/\S+/g)?.length ?? 0;
    assert.ok(words <= limit, `${id}: ${words} words: ${sentence}`);
  }
}

/** The single-report fixture's one pinned evidence link (scripts/smoke-static-site.mjs); no view may reuse it. */
const SMOKE_PINNED_EVIDENCE_HREF = "#evidence=requests&signal=third-party";
/** A stand-in for the server-built history target, so every cookie card's view is built and checked. */
const LOOK_CLOSER_HISTORY_HREF = "/sites/example.com/#history";
const LOOK_CLOSER_LABEL_WORDS = 5;
/** The views open rows; none of them may read as a verdict about the site. */
const LOOK_CLOSER_VERDICT_WORDS = /\b(?:honou?rs?|ignor(?:es?|ed)|compl(?:y|ies|ied)|prov(?:es?|ed))\b/i;
/** En and em dashes, built from their code points so this file spells neither. */
const LOOK_CLOSER_DASHES = new RegExp(`[${String.fromCharCode(0x2013, 0x2014)}]`);

/**
 * Builds a card's Look closer view and holds it to the draft's rules: an
 * imperative label of at most five words; one sentence of at most 30 words
 * saying what the link does; no sanitizer token, dash or verdict word; never
 * on the bottom line; and a link that lands. An evidence hash must round-trip,
 * must not be the smoke fixture's pinned link, must carry the board's arm (the
 * Reject-all and GPC views pin the variant visit), must name its filter in the
 * label, and must leave at least one retained row on the visit it opens, by
 * the request log's own predicates. A card link must name one card on this
 * board, and a history link is the server's, on the cookie card only.
 */
function assertLookCloserView(
  where: string,
  finding: Finding,
  board: readonly Finding[],
  facts: ReportFacts,
  arm: EvidenceArm | undefined,
  siteHistoryHref: string | null = LOOK_CLOSER_HISTORY_HREF
): FindingLookCloser | null {
  const view = findingLookCloser(finding, board, { arm, siteHistoryHref });
  if (!view) return null;
  const at = `${where}: ${finding.id} ${view.variant}`;
  assert.notEqual(finding.id, "bottom-line", `${at}: the bottom line offers no view`);
  assert.notEqual(finding.id, "public-correction", `${at}: a withheld report offers no view`);
  assert.equal(LOOK_CLOSER_CARD[view.variant], finding.id, `${at}: a view on another card's variant`);

  assert.match(view.label, /^(?:Show|See) \S/, `${at}: the label is not an imperative: ${view.label}`);
  assert.ok((view.label.match(/\S+/g) ?? []).length <= LOOK_CLOSER_LABEL_WORDS, `${at}: label over five words: ${view.label}`);
  assert.doesNotMatch(view.label, /[.!?;:]$/, `${at}: the label is a phrase, not a sentence`);
  assert.match(view.sentence, /^(?:Opens|Moves) .+\.$/, `${at}: the sentence does not say what the link does`);
  assert.equal(view.sentence.split(/(?<=[.!?])\s+(?=[A-Z"(])/).length, 1, `${at}: more than one sentence: ${view.sentence}`);
  assertTextSentencesAtMost(at, view.sentence, MAX_CARD_SENTENCE_WORDS);
  for (const text of [view.label, view.sentence]) {
    assert.doesNotMatch(text, LOOK_CLOSER_VERDICT_WORDS, `${at}: a verdict word: ${text}`);
    assert.doesNotMatch(text, LOOK_CLOSER_DASHES, `${at}: a dash: ${text}`);
  }
  assertNoPrivacyTokens(at, [view.label, view.sentence, view.href, decodeURIComponent(view.href)]);

  if (view.href.startsWith("#evidence=")) {
    assert.notEqual(view.href, SMOKE_PINNED_EVIDENCE_HREF, `${at}: reuses the single-report fixture's pinned link`);
    const target = parseEvidenceHash(view.href);
    assert.ok(target, `${at}: the link does not parse: ${view.href}`);
    assert.equal(buildEvidenceHash(target), view.href, `${at}: the link does not round-trip: ${view.href}`);
    assert.equal(target.section, "requests", `${at}: a view opens the request log`);
    const pinned: readonly LookCloserVariant[] = ["reject-all-visit-matches", "gpc-visit-matches"];
    assert.equal(target.arm, pinned.includes(view.variant) ? "variant" : arm, `${at}: the link carries the wrong visit`);
    if (target.query) {
      assert.ok(view.label.endsWith(target.query), `${at}: the label does not name its filter ${target.query}`);
      assert.ok(view.sentence.includes(`filtered to ${target.query}`), `${at}: the sentence does not name its filter`);
    }
    const opened = target.arm ? facts.arms?.[target.arm] : facts.display;
    assert.ok(opened, `${at}: the link names a visit this report does not have`);
    const kept = opened.run.evidence.requests.filter(
      (request) =>
        requestMatchesQuery(request, target.query ?? "") &&
        (target.signal === undefined || requestMatchesSignalFilter(request, target.signal))
    );
    assert.ok(kept.length > 0, `${at}: the view opens a log with no retained row`);
  } else if (view.href.startsWith("#")) {
    assert.equal(
      board.filter((card) => `#${findingCardDomId(card.id)}` === view.href).length,
      1,
      `${at}: ${view.href} does not land on exactly one card of this board`
    );
  } else {
    assert.equal(finding.id, "third-party-cookies", `${at}: only the cookie card opens the site's history`);
    assert.equal(view.href, siteHistoryHref, `${at}: the history link is not the server's`);
  }
  return view;
}

/**
 * Holds a card's new visit to the draft's rules: an imperative label of at
 * most five words; one sentence of at most 30 words saying what the link
 * does and that nothing runs until the visitor presses Compare; no sanitizer
 * token, dash or verdict word; never on the bottom line; and a link that
 * opens the scan form through the fragment prefill with this report's page
 * and the Blocker comparison, the only mode any card mints, naming this
 * report's share when it has one (`from`) and nothing otherwise.
 */
function assertNewVisit(
  where: string,
  finding: Finding,
  visit: FindingNewVisit,
  target: string,
  { basePath = "", from = null }: { basePath?: string; from?: string | null } = {}
) {
  const at = `${where}: ${finding.id} ${visit.variant}`;
  assert.equal(NEW_VISIT_CARD[visit.variant], finding.id, `${at}: a new visit on another card's variant`);
  assert.ok(!["bottom-line", "public-correction"].includes(finding.id), `${at}: no card there may offer a new visit`);
  assert.match(visit.label, /^[A-Z][a-z]+ \S/, `${at}: the label is not an imperative: ${visit.label}`);
  assert.ok((visit.label.match(/\S+/g) ?? []).length <= LOOK_CLOSER_LABEL_WORDS, `${at}: label over five words: ${visit.label}`);
  assert.doesNotMatch(visit.label, /[.!?;:]$/, `${at}: the label is a phrase, not a sentence`);
  assert.match(visit.sentence, /^Opens the scan form .+; nothing runs until you press Compare\.$/, `${at}: the sentence does not say what the link does`);
  assert.equal(visit.sentence.split(/(?<=[.!?])\s+(?=[A-Z"(])/).length, 1, `${at}: more than one sentence: ${visit.sentence}`);
  assertTextSentencesAtMost(at, visit.sentence, MAX_CARD_SENTENCE_WORDS);
  for (const text of [visit.label, visit.sentence]) {
    assert.doesNotMatch(text, LOOK_CLOSER_VERDICT_WORDS, `${at}: a verdict word: ${text}`);
    assert.doesNotMatch(text, LOOK_CLOSER_DASHES, `${at}: a dash: ${text}`);
  }
  assertNoPrivacyTokens(at, [visit.label, visit.sentence, visit.href, decodeURIComponent(visit.href)]);
  assert.ok(visit.href.startsWith(`${basePath}/#scan?`), `${at}: the link does not open the scan form: ${visit.href}`);
  const navigation = resolveScanPrefillNavigation(new URL(visit.href.slice(basePath.length), "https://sitebehavior.org").toString());
  assert.equal(navigation?.targetUrl, normalizeScanUrl(target), `${at}: the form would be filled with another page`);
  assert.equal(navigation?.mode, NEW_VISIT_MODE[visit.variant], `${at}: the form would select another comparison`);
  assert.equal(navigation?.mode, "shields", `${at}: only Blocker links are minted`);
  assert.equal(navigation?.from, from, `${at}: the link names ${navigation?.from}, not this result's share ${from}`);
  if (from === null) assert.doesNotMatch(visit.href, /[?&]from=/, `${at}: a result without a share names one`);
}

test("no sentence on a committed report's findings cards runs past 30 words", async (t) => {
  // Every committed report's board, built the way its permalink builds it:
  // the committed corpus statistics and the headline's focus arm. Sentences
  // of up to 63 words used to reach readers here, most of them lists of
  // whole sentences or clauses joined with commas. A list a card names in
  // its own sentences is bounded by the fixtures below, never by what the
  // committed corpus happens to hold.
  const reportsDir = path.join(process.cwd(), "public", "reports");
  const files = readdirSync(reportsDir).filter((name) => /^[0-9]{8}-[0-9a-f]{32}\.json$/.test(name));
  assert.ok(files.length > 0, "no committed reports under public/reports; this test would be vacuous");
  const corpus = await loadCommittedCorpusStats();
  assert.ok(corpus, "public/corpus-stats.json must load, or the percentile sentences go unchecked");
  let cards = 0;
  // Each card's Look closer view, built as the permalink builds it, with a
  // stand-in history target so every cookie card's view is checked too.
  let views = 0;
  const reportsWithViews = new Set<string>();
  // A new visit is for fresh results only: no committed report offers one,
  // since every corpus site already holds newer Blocker comparisons. The same
  // boards built as if they were fresh hold the gates to the draft and keep
  // that check from passing vacuously.
  const freshReach = new Set<string>();
  const freshKinds = new Set<string>();
  for (const name of files) {
    const read = readStoredScanReport(JSON.parse(readFileSync(path.join(reportsDir, name), "utf8")));
    assert.equal(read.ok, true, `reader rejected committed report ${name}`);
    if (!read.ok) continue;
    const view = toReportView(read.stored);
    // The comparison panel lists these reasons, and inconclusive-comparison
    // cards quote them.
    assertNoPrivacyTokens(`${name}: claim-policy reasons`, claimPolicyReasons(view));
    const facts = buildReportFacts(view);
    const headline = buildReportHeadline(view, facts);
    const arm = renderedEvidenceArm(view, headline);
    const board = buildFindings(view, corpus, facts, arm);
    // One term for the scanner's typing, no report called older, and the note
    // for a report without phases never on a report with phases (owner, 2026-11-20).
    const rendered = JSON.stringify({ headline, board });
    assert.doesNotMatch(rendered, /typing probe/i, `${name}: a rendered sentence says typing probe`);
    assert.doesNotMatch(rendered, /\bolder report\b/i, `${name}: a rendered sentence calls the report older`);
    if (view.runs.some((candidate) => candidate.phases !== null)) {
      assert.doesNotMatch(rendered, /does not record which requests came/, `${name}: a report with phases carries the note for one without`);
    }
    const committedTarget = reportNewVisitTarget(view, false);
    const freshTarget = reportNewVisitTarget(view, true);
    // A committed report names no share; as if fresh, its own.
    const committedFrom = reportNewVisitFrom(view, false);
    const freshFrom = reportNewVisitFrom(view, true);
    assert.equal(committedFrom, null, `${name}: a committed report names a share for a new visit`);
    for (const finding of board) {
      assertSentencesAtMost(finding, MAX_CARD_SENTENCE_WORDS);
      cards += 1;
      assertNoPrivacyTokens(`${name}: ${finding.id}`, Object.values(finding));
      if (assertLookCloserView(name, finding, board, facts, arm)) {
        views += 1;
        reportsWithViews.add(name);
      }
      assert.equal(
        findingNewVisit(finding, { newVisitTarget: committedTarget, newVisitFrom: committedFrom, basePath: "" }),
        null,
        `${name}: a committed report offers a new visit on ${finding.id}`
      );
      const asIfFresh = findingNewVisit(finding, { newVisitTarget: freshTarget, newVisitFrom: freshFrom, basePath: "" });
      if (asIfFresh && freshTarget) {
        // Every committed report has a share, so the link names this one.
        assert.equal(freshFrom, name.replace(/\.json$/, ""), `${name}: as if fresh, the share named is not this report's`);
        assertNewVisit(name, finding, asIfFresh, freshTarget, { from: freshFrom });
        freshReach.add(name);
        freshKinds.add(view.comparison?.axis ?? view.reportType);
      }
    }
  }
  assert.ok(cards > files.length, `only ${cards} cards across ${files.length} reports`);
  // Not pinned to a count: retention moves the corpus, and the fixtures below
  // reach every variant whatever it holds.
  assert.ok(views > 0, "no committed card offered a Look closer view, so the view rules went unchecked");
  assert.ok(freshReach.size > 0, "no committed board would offer a new visit even if fresh, so its rules went unchecked");
  for (const kind of freshKinds) assert.ok(kind === "single" || kind === "gpc", `a ${kind} report would offer a new visit`);
  t.diagnostic(
    `${views} Look closer views on ${reportsWithViews.size} of ${files.length} committed reports; ` +
      `0 offer a new visit, and ${freshReach.size} would if fresh (${[...freshKinds].sort().join(", ")})`
  );
});

test("card sentences stay short on branches no committed report reaches", () => {
  // Both one-sided consent pairs.
  const clicked = (mode: "accept-all" | "reject-all") => ({
    ...makeResult({ firstPartyDomain: "shop.example", thirdPartyRequests: 20 }),
    consentInteraction: { mode, clicked: true, cmp: "Cookiebot" }
  });
  const unclicked = (mode: "accept-all" | "reject-all") => ({
    ...makeResult({ firstPartyDomain: "shop.example", thirdPartyRequests: 18 }),
    consentInteraction: { mode, clicked: false }
  });
  for (const [accept, reject] of [
    [clicked("accept-all"), unclicked("reject-all")],
    [unclicked("accept-all"), clicked("reject-all")]
  ]) {
    const card = byId(buildFindings(viewFromV1Report(consentPair(accept, reject)), null), "consent-comparison");
    assert.match(card.title, /^Only the (?:Accept|Reject) all control's activation was recorded$/);
    assertSentencesAtMost(card, MAX_CARD_SENTENCE_WORDS);
  }

  // A shared framework endpoint, whose description is the longest platform
  // phrase, ahead of catalogued trackers that did not all answer.
  const frameworkDomain: DomainSummary = {
    domain: "mysite.mgr.consensu.org",
    requests: 2,
    thirdParty: true,
    tracker: null,
    statuses: [200],
    resourceTypes: ["script"]
  };
  const silentTracker = { ...makeTrackerDomain("pixel.example", 2, "PixelCo", "advertising"), statuses: [] };
  const framework = byId(
    buildFindings(
      viewFromV1Report(
        makeResult({
          domains: [frameworkDomain, makeTrackerDomain("ads.example", 3, "AdCo", "advertising"), silentTracker]
        })
      ),
      null
    ),
    "consent-banner"
  );
  assert.match(framework.lead, /shared by many consent management platforms/);
  assert.match(framework.lead, /before the scanner made any consent choice; 1 company answered\.$/);
  assertSentencesAtMost(framework, MAX_CARD_SENTENCE_WORDS);
  // The same endpoint with no catalogued tracker, then with every tracker
  // silent in a request log that was cut short.
  const frameworkOnly = byId(
    buildFindings(viewFromV1Report(makeResult({ domains: [frameworkDomain] })), null),
    "consent-banner"
  );
  assertSentencesAtMost(frameworkOnly, MAX_CARD_SENTENCE_WORDS);
  assert.match(frameworkOnly.lead, /rather than one named platform\. The request came before the scanner made any consent choice\./);
  const frameworkCapped: ScanResult = {
    ...makeResult({
      domains: [frameworkDomain, silentTracker, { ...makeTrackerDomain("ads.example", 3, "AdCo", "advertising"), statuses: [] }],
      totalRequests: 1200
    }),
    warnings: ["The scan stopped loading additional response bytes after reaching the 64 MiB aggregate response-byte budget."]
  };
  const frameworkCappedCard = byId(buildFindings(viewFromV1Report(frameworkCapped), null), "consent-banner");
  assertSentencesAtMost(frameworkCappedCard, MAX_CARD_SENTENCE_WORDS);
  assert.match(frameworkCappedCard.lead, /included at least 2 retained distinct catalogued tracking-related services before the scanner made any consent choice; none of the retained matches recorded a response before collection stopped\.$/);

  // An eligible GPC pair that moved every comparable family.
  const gpcReport = makeGpcInterventionReportV2R2();
  gpcReport.baseline.summary.counts = {
    ...gpcReport.baseline.summary.counts,
    thirdPartyRequests: 900,
    thirdPartyCookies: 1234,
    fingerprintEvents: 1234
  };
  gpcReport.variant.summary.counts = {
    ...gpcReport.variant.summary.counts,
    thirdPartyRequests: 10,
    thirdPartyCookies: 3,
    fingerprintEvents: 2
  };
  const gpcView = viewFromV2(gpcReport, 2);
  for (const [label, requests] of [["baseline", 30], ["variant", 8]] as const) {
    const arm = gpcView.runs.find((run) => run.label === label);
    if (!arm) throw new Error("fixture invariant");
    arm.evidence.requests = makeResult({ domains: [makeTrackerDomain("ads.example", requests, "AdCo", "advertising")] }).requests;
  }
  const gpcCard = byId(buildFindings(gpcView, null), "gpc-comparison");
  assertSentencesAtMost(gpcCard, MAX_CARD_SENTENCE_WORDS);
  assert.match(
    gpcCard.lead,
    / it showed 890 fewer third-party requests, 1,231 fewer third-party cookies, 22 fewer tracking-related service requests and 1,232 fewer fingerprint-like calls\.$/
  );

  // A verified Reject-all visit with no catalogued tracker in either visit.
  const quietConsent = byId(buildFindings(viewFromV2(makeConsentInterventionReportV2R2(), 2), null), "consent-comparison");
  assert.match(quietConsent.title, /had no catalogued trackers/);
  assertSentencesAtMost(quietConsent, MAX_CARD_SENTENCE_WORDS);

  // Both count checks contradicted at once, and the conditional pixel check.
  const counted = makeResult({ thirdPartyCookies: 3 });
  counted.privacyPolicy = {
    url: "https://example.com/privacy",
    claims: [
      { kind: "no-third-party-cookies", quote: "We do not use third-party cookies." },
      { kind: "no-cookies", quote: "We do not use cookies." }
    ],
    mentionedEntities: [],
    unmentionedEntities: [],
    policyTextLength: 5000
  };
  const countedCard = byId(buildFindings(viewFromV1Report(counted), null), "privacy-policy");
  assert.equal(
    countedCard.lead,
    "Comparing the site's own privacy policy against this visit: the policy says third-party cookies are not used, but 3 third-party cookies appeared in this visit. The policy says cookies are not used, but 3 cookies appeared in this visit."
  );
  assertSentencesAtMost(countedCard, MAX_CARD_SENTENCE_WORDS);
  const pixels = makeResult({});
  pixels.pixelEvents = ["Meta Pixel", "TikTok Pixel", "LinkedIn Insight Tag", "Pinterest Tag"].map((product) => ({
    platform: product.split(" ")[0]!,
    product,
    events: ["PageView"],
    advancedMatching: ["email"],
    requests: 1
  }));
  pixels.privacyPolicy = {
    url: "https://example.com/privacy",
    claims: [{ kind: "no-selling-or-sharing", quote: "We do not sell or share your personal information." }],
    mentionedEntities: [],
    unmentionedEntities: [],
    policyTextLength: 5000
  };
  const pixelCard = byId(buildFindings(viewFromV1Report(pixels), null), "privacy-policy");
  assert.match(pixelCard.title, /may conflict/);
  assert.match(pixelCard.lead, /cannot establish that they held personal information/);
  assert.match(pixelCard.lead, /never stores the values\.$/);
  assertSentencesAtMost(pixelCard, MAX_CARD_SENTENCE_WORDS);

  // A cut-short quiet visit with three recorded causes.
  const capped: ScanResult = {
    ...makeResult({ firstPartyDomain: "quiet.example", totalRequests: 1200 }),
    warnings: [
      "The scan stopped loading additional response bytes after reaching the 64 MiB aggregate response-byte budget.",
      "The scan stopped forwarding additional request bytes after reaching the 8 MiB aggregate upload-byte budget."
    ]
  };
  assert.equal(runCensorshipNotes(displayRunView(viewFromV1Report(capped))).length, 3);
  const bottomLine = byId(buildFindings(viewFromV1Report(capped), null), "bottom-line");
  assert.match(bottomLine.title, /cut short/);
  assert.match(bottomLine.lead, / Recorded cause: [^.]+\. Another recorded cause: [^.]+\. The report records 1 other cause\.$/);
  assertSentencesAtMost(bottomLine, MAX_CARD_SENTENCE_WORDS);
});

test("a board that names no major platform carries the approved no-platform sentence as its limit", () => {
  // The card takes its limit only when the module's sentence is one whole
  // sentence of its string. A copy in the card that drifted from the module
  // would print no limit, and a check of only the limits a card does print
  // would not see it.
  const sentence =
    "Requests to catalogued major-platform domains were absent from this log, but could load after interaction.";
  assert.equal(WHOLE_FINDING_LIMITS.platformsNoneRecorded, sentence);
  const card = byId(buildFindings(viewFromV1Report(makeResult({ firstPartyDomain: "quiet.example" })), null), "named-platforms");
  assert.equal(cardSentences(card.detail)[0], sentence, "the card's string opens with the sentence");
  assert.equal(card.limit?.sentence, sentence, "the card takes the sentence as its limit");
  assert.doesNotMatch(card.detail, /passive|\{(?:label|seg|n)\}/);
  assertSentencesAtMost(card, MAX_CARD_SENTENCE_WORDS);
});

test("a policy conflict card says the match reads one sentence at a time", () => {
  // The matcher classes each policy sentence alone, so a limit stated in the
  // sentence before or after a match is not applied. No committed report
  // reaches the conflict branch, so both kinds of conflict are built here.
  const sentence = "The match reads one sentence at a time, so a limit stated in a nearby sentence is not applied.";
  const counted = makeResult({ thirdPartyCookies: 3 });
  counted.privacyPolicy = {
    url: "https://example.com/privacy",
    claims: [{ kind: "no-third-party-cookies", quote: "We do not use third-party cookies." }],
    mentionedEntities: [],
    unmentionedEntities: [],
    policyTextLength: 5000
  };
  const pixels = makeResult({});
  pixels.pixelEvents = [{ platform: "Meta", product: "Meta Pixel", events: ["PageView"], advancedMatching: ["email"], requests: 1 }];
  pixels.privacyPolicy = {
    url: "https://example.com/privacy",
    claims: [{ kind: "no-selling-or-sharing", quote: "We do not sell or share your personal information." }],
    mentionedEntities: [],
    unmentionedEntities: [],
    policyTextLength: 5000
  };
  for (const [name, result, title] of [
    ["a conflict", counted, /^(?!.*may conflict)/],
    ["a conditional conflict", pixels, /may conflict/]
  ] as const) {
    const card = byId(buildFindings(viewFromV1Report(result), null), "privacy-policy");
    assert.match(card.title, title, `${name}: the branch under test`);
    assert.equal(card.detail.split(sentence).length, 2, `${name}: the card states the sentence once`);
    assert.ok(
      card.detail.includes(`quoted so it can be verified in context. ${sentence} Policies can define terms narrowly`),
      `${name}: the sentence follows the quote's sentence`
    );
    assert.doesNotMatch(card.detail, /\{(?:label|seg|n)\}/, `${name}: no sanitizer token`);
    assertSentencesAtMost(card, MAX_CARD_SENTENCE_WORDS);
  }
});

test("list-driven card sentences stay short whatever the lists hold", () => {
  // Worst cases from the real vocabularies: the catalog's longest tracking
  // names, every encoding the keystroke probe matches, the decoder's pixel
  // products and identifier labels, every listener category. A list a card
  // names stands in sentences of its own, so neither its length nor its order
  // can carry a sentence past the limit on a report the corpus does not hold.

  // Five recipients, two of them the site's own organization, and every
  // encoding: hashed, then reversible ones past the list's limit.
  for (const encodings of [
    ["plain", "hex", "base64", "base64url", "md5", "sha1", "sha256"],
    ["plain", "hex", "base64", "base64url"]
  ]) {
    const keystroke = makeResult({
      firstPartyDomain: "youtube.com",
      fingerprintDetections: [
        {
          kind: "keystroke-exfiltration",
          heuristic: "input-sentinel-exfiltration-v1",
          count: 1,
          evidence: {
            recipients: ["www.google.com", "stats.g.doubleclick.net", "collect.example", "px.example.net", "ingest.example.org"],
            encodings,
            fieldsTyped: 1234,
            fieldTypes: ["email", "search"]
          }
        }
      ]
    });
    const card = byId(buildFindings(viewFromV1Report(keystroke), null), "keystroke-exfiltration");
    assertSentencesAtMost(card, MAX_CARD_SENTENCE_WORDS);
    assert.match(
      card.lead,
      /requests to 5 cross-site domains without the form being submitted\. Recipients: www\.google\.com, stats\.g\.doubleclick\.net and collect\.example, plus 2 others\. Encodings: plain, hex and base64(?:, plus 3 others)?\.$/
    );
    assert.match(card.detail, / Of the recipient domains, 2 belong to the site's same reviewed organization, /);
  }

  // Aliases past the evidence's limit, catalogued and list-only, with the
  // longest names first in the alphabetical order the lead names them in.
  const alias = (index: number, entity: string | null): CnameCloak => ({
    host: `{label}.{label}.metrics${index}.shop.example`,
    cname: `{label}.{label}.{label}.edge${index}.tracker.example`,
    tracker:
      entity === null
        ? { domain: "com.akadns.net", entity: "com.akadns.net", category: "tracking (Brave Shields list)", confidence: "shields-list" }
        : { domain: "tracker.example", entity, category: "advertising", confidence: "curated" }
  });
  const cloaked: ScanResult = {
    ...makeResult({ firstPartyDomain: "shop.example" }),
    cnameCloaks: [
      alias(0, "The Trade Desk"),
      alias(1, null),
      alias(2, "Amazon Ads"),
      alias(3, null),
      alias(4, "Index Exchange"),
      alias(5, null),
      alias(6, "Oracle Advertising"),
      alias(7, "Yahoo Advertising")
    ]
  };
  const cloakedFindings = buildFindings(viewFromV1Report(cloaked), null);
  const cname = byId(cloakedFindings, "cname-cloaking");
  assertSentencesAtMost(cname, MAX_CARD_SENTENCE_WORDS);
  assert.equal(
    cname.lead,
    "Recorded DNS aliases resolve to catalogued tracking-related services: Amazon Ads, Index Exchange and Oracle Advertising, plus 2 others. Of the resolved targets, 3 matched Brave filter lists; those matches do not identify the operators."
  );
  assert.match(cname.evidence, /^DNS alias: \S+ → \S+ \(The Trade Desk; catalog match\)\. DNS alias: \S+ → \S+ \(Brave filter-list match; operator unverified\)\. /);
  assert.match(cname.evidence, / Plus 4 other DNS aliases\.$/);
  // With no tracking service in the request log, the services card names the
  // catalogued aliases the same way.
  const aliasServices = byId(cloakedFindings, "third-party-services");
  assertSentencesAtMost(aliasServices, MAX_CARD_SENTENCE_WORDS);
  assert.equal(aliasServices.title, "Tracking services were identified behind first-party aliases");
  assert.match(aliasServices.evidence, /^DNS alias: \S+ → \S+ \(The Trade Desk\)\. DNS alias: \S+ → \S+ \(Amazon Ads\)\. /);
  assert.match(aliasServices.evidence, / Plus 1 other DNS alias\.$/);

  // Replay vendors, operational tools and unclassified services past each
  // list's limit, on a site whose own organization carries some traffic.
  const roles = makeResult({
    firstPartyDomain: "youtube.com",
    domains: [
      makeTrackerDomain("www.google-analytics.com", 9, "Google", "analytics"),
      ...["Microsoft Clarity", "Crazy Egg", "Lucky Orange", "Quantum Metric"].map((name, index) =>
        makeTrackerDomain(`replay${index}.example`, 8 - index, name, "session replay")
      ),
      ...["Microsoft Azure", "New Relic", "HUMAN Security", "Sentry"].map((name, index) =>
        makeTrackerDomain(`ops${index}.example`, 4, name, "error monitoring")
      ),
      ...["Braze", "Optimizely", "Example Experiments", "Sample Messaging Suite"].map((name, index) =>
        makeTrackerDomain(`roles${index}.example`, 3, name, "experimentation")
      )
    ]
  });
  const services = byId(buildFindings(viewFromV1Report(roles), null), "third-party-services");
  assertSentencesAtMost(services, MAX_CARD_SENTENCE_WORDS);
  assert.match(services.detail, /: Microsoft Clarity, Crazy Egg and Lucky Orange, plus 1 other\. The domain match alone does not prove that a recording occurred\./);
  assert.match(
    services.detail,
    / Unclassified service: Braze\. Unclassified service: Example Experiments\. Unclassified service: Optimizely\. Plus 1 other unclassified service\./
  );
  assert.match(services.detail, / Of the catalogued cross-site domains, 1 belongs to the same reviewed Google domain family as the site, /);

  // Every decoder product with its longest events, and every identifier label,
  // the longest first.
  const identifiers: PixelMatchField[] = ["address", "date_of_birth", "external_id", "email", "phone", "name", "gender"];
  const pixels = makeResult({});
  pixels.pixelEvents = [
    {
      platform: "Meta",
      product: "Meta Pixel",
      events: ["custom event", "AddPaymentInfo", "CompleteRegistration", "InitiateCheckout", "SubmitApplication", "Purchase"],
      advancedMatching: identifiers,
      requests: 1234
    },
    {
      platform: "TikTok",
      product: "TikTok Pixel",
      events: ["custom event", "CompletePayment", "CompleteRegistration", "InitiateCheckout", "PlaceAnOrder", "Pageview"],
      advancedMatching: identifiers,
      requests: 1234
    },
    {
      platform: "X",
      product: "X (Twitter) Pixel",
      events: ["Conversion tracking", "Purchase"],
      advancedMatching: identifiers,
      requests: 1234
    }
  ];
  const pixelCard = byId(buildFindings(viewFromV1Report(pixels), null), "pixel-events");
  assertSentencesAtMost(pixelCard, MAX_CARD_SENTENCE_WORDS);
  assert.match(pixelCard.lead, /\(postal address, date of birth and external ID, plus 4 others\)/);
  assert.match(pixelCard.evidence, /^Meta Pixel: [^.]+\. TikTok Pixel: [^.]+\. X \(Twitter\) Pixel: [^.]+\.$/);
  // Two products a v1 report can carry take the evidence past its limit.
  pixels.pixelEvents.push(
    { platform: "LinkedIn", product: "LinkedIn Insight Tag", events: ["PageView"], advancedMatching: ["email"], requests: 1 },
    { platform: "Pinterest", product: "Pinterest Tag", events: ["PageView"], advancedMatching: ["email"], requests: 1 }
  );
  const pastLimit = byId(buildFindings(viewFromV1Report(pixels), null), "pixel-events");
  assertTextSentencesAtMost(pastLimit.id, pastLimit.evidence, MAX_CARD_SENTENCE_WORDS);
  assert.match(pastLimit.evidence, / LinkedIn Insight Tag: PageView; identifiers email \(1 request\)\. Plus 1 other pixel\.$/);

  // Every listener category, through a script no catalog or ownership record
  // attributes to another operator.
  const listeners = makeResult({
    fingerprintDetections: [
      {
        kind: "session-recording",
        heuristic: "interaction-listener-coverage-v1",
        count: 1,
        evidence: {
          eventTypes: ["mousemove", "pointermove", "touchstart", "click", "scroll", "wheel", "selectionchange", "visibilitychange", "keydown", "input"],
          listenerTargets: ["document", "window"],
          thirdPartyOrigins: ["https://cdn.example.net"],
          totalListenerCalls: 1234
        }
      }
    ]
  });
  const listenerCard = byId(buildFindings(viewFromV1Report(listeners), null), "session-recording-input-monitoring");
  assertSentencesAtMost(listenerCard, MAX_CARD_SENTENCE_WORDS);
  assert.match(
    listenerCard.lead,
    /^Broad mouse, pointer, touch, click, scroll, wheel, selection, visibility, keyboard and input listener coverage was registered during the visit\. It was registered through call chains that included a script served from another registrable domain\./
  );

  // Keep the longest names in both branches. The old reader cannot assume
  // the extractor kept each name on one line. @16 handles these spaces.
  const longest = ["The Trade Desk", "Index Exchange", "Crazy Egg", "Lucky Orange", "Quantum Metric"];
  const other = ["Amazon Ads", "Oracle Advertising", "Yahoo Advertising", "Twilio Segment"];
  const unnamed = makeResult({
    domains: [...longest, ...other].map((name, index) =>
      makeTrackerDomain(`vendor${index}.example`, 20 - index, name, "advertising")
    )
  });
  unnamed.privacyPolicy = {
    url: "https://example.com/privacy",
    claims: [],
    mentionedEntities: [],
    unmentionedEntities: [...longest, ...other],
    policyTextLength: 5000
  };
  const historical = byId(buildFindings(viewFromV1Report(unnamed), null), "privacy-policy");
  assertSentencesAtMost(historical, MAX_CARD_SENTENCE_WORDS);
  assert.match(historical.evidence, /Policy mentions of The Trade Desk, Index Exchange and Crazy Egg, plus 6 others are unknown/);
  const current = makePublicSingleReportV2R2();
  current.run.detectors["privacy-policy"] = { version: "policy-text-cross-check@16", status: "complete", phaseId: 0 };
  const currentView = viewFromV2(current, 2);
  currentView.runs[0].evidence.requests = unnamed.requests;
  currentView.runs[0].evidence.privacyPolicy = unnamed.privacyPolicy;
  const policyCard = byId(buildFindings(currentView, null), "privacy-policy");
  assertSentencesAtMost(policyCard, MAX_CARD_SENTENCE_WORDS);
  assert.match(
    policyCard.lead,
    /^The Trade Desk, Index Exchange and Crazy Egg, plus 6 others were sent requests during this visit\. However, the policy text matched none of the names this scan knows those companies by\.$/
  );

  // A verified Reject-all visit whose catalogued services, the longest names
  // first, recorded no response.
  const consentView = viewFromV2(makeConsentInterventionReportV2R2(), 2);
  const rejectArm = consentView.runs.find((run) => run.label === "variant");
  if (!rejectArm) throw new Error("fixture invariant");
  rejectArm.evidence.requests = makeResult({
    domains: ["The Trade Desk", "Index Exchange", "Oracle Advertising", "Yahoo Advertising", "Amazon Ads"].map((name, index) => ({
      ...makeTrackerDomain(`vendor${index}.example`, 10 - index, name, "advertising"),
      statuses: []
    }))
  }).requests;
  const rejectCard = byId(buildFindings(consentView, null), "consent-comparison");
  assertSentencesAtMost(rejectCard, MAX_CARD_SENTENCE_WORDS);
  assert.match(
    rejectCard.lead,
    /^In the visit that clicked Reject all, The Trade Desk, Index Exchange and Oracle Advertising, plus 2 others were sent requests that recorded no response, so receipt is unproven\./
  );
});

/** A card's view on a board built the way the permalink builds it. */
function lookCloserFixture(view: ReportView, id: string, siteHistoryHref: string | null = LOOK_CLOSER_HISTORY_HREF) {
  const facts = buildReportFacts(view);
  const arm = renderedEvidenceArm(view, buildReportHeadline(view, facts));
  const board = buildFindings(view, null, facts, arm);
  const card = byId(board, id);
  return { card, board, view: assertLookCloserView("fixture", card, board, facts, arm, siteHistoryHref) };
}

/** A request target the fixture's log records, so a view filtered to it keeps a row. */
function recordedHost(domain: string, resourceType = "xhr"): DomainSummary {
  return { domain, requests: 2, thirdParty: true, tracker: null, statuses: [200], resourceTypes: [resourceType] };
}

test("each Look closer view opens what its sentence says, from its card's branch", () => {
  // The typing test's recipient, as an r2 report records it.
  const keystroke = makeKeystrokeDetection(["plain"]);
  keystroke.evidence = { ...keystroke.evidence, recipients: ["{label}.arcgis.com", "collect.example"] };
  const typed = lookCloserFixture(
    viewFromV1Report(makeResult({ domains: [recordedHost("{label}.arcgis.com")], fingerprintDetections: [keystroke] })),
    "keystroke-exfiltration"
  );
  assert.deepEqual(typed.view, {
    variant: "keystroke-recipient",
    label: "Show requests to *.arcgis.com",
    sentence:
      "Opens this report's request log filtered to *.arcgis.com, without marking which of those requests carried the test value.",
    href: "#evidence=requests&query=*.arcgis.com"
  });

  // Before any consent choice: tracking-related services, then the platform alone.
  const cmp = recordedHost("{label}.cookieyes.com", "script");
  const beforeChoice = lookCloserFixture(
    viewFromV1Report(makeResult({ domains: [cmp, makeTrackerDomain("ads.example", 3, "AdCo", "advertising")] })),
    "consent-banner"
  );
  assert.match(beforeChoice.card.title, /appeared before any choice$/);
  assert.deepEqual(beforeChoice.view, {
    variant: "consent-banner-catalog-matches",
    label: "Show catalog-matched requests",
    sentence:
      "Opens the request log at its catalog-matched rows, which include requests to the tracking-related services counted here; this visit never clicked the banner.",
    href: "#evidence=requests&signal=known-service"
  });
  const platformOnly = lookCloserFixture(viewFromV1Report(makeResult({ domains: [cmp] })), "consent-banner");
  assert.equal(platformOnly.card.title, "A consent management platform answered");
  assert.deepEqual(platformOnly.view, {
    variant: "consent-banner-platform",
    label: "Show requests to *.cookieyes.com",
    sentence: "Opens this report's request log filtered to *.cookieyes.com, the consent platform's address.",
    href: "#evidence=requests&query=*.cookieyes.com"
  });

  // The listener card: the typing test's own card first, then a catalogued
  // replay vendor, then the first script origin in a listener's call chain.
  const listener = makeListenerDetection("input-monitoring", ["https://{label}.cdn.example.net/"]);
  const withTypingCard = lookCloserFixture(
    viewFromV1Report(
      makeResult({
        domains: [recordedHost("{label}.arcgis.com"), recordedHost("{label}.cdn.example.net", "script")],
        fingerprintDetections: [keystroke, listener]
      })
    ),
    "session-recording-input-monitoring"
  );
  assert.deepEqual(withTypingCard.view, {
    variant: "listener-typing-test",
    label: "See the typing test result",
    sentence: "Moves to the card where this visit's typing test found its made-up value in a cross-site request.",
    href: "#finding-keystroke-exfiltration"
  });
  const withVendor = lookCloserFixture(
    viewFromV1Report(
      makeResult({
        domains: [
          makeTrackerDomain("clarity.example", 2, "Microsoft Clarity", "session replay / behavior analytics"),
          recordedHost("{label}.cdn.example.net", "script")
        ],
        fingerprintDetections: [listener]
      })
    ),
    "session-recording-input-monitoring"
  );
  assert.deepEqual(withVendor.view, {
    variant: "listener-replay-vendor",
    label: "Show requests to Microsoft Clarity",
    sentence:
      "Opens this report's request log filtered to Microsoft Clarity; listener registrations are not request rows, so the log cannot show what was observed.",
    href: "#evidence=requests&query=Microsoft+Clarity"
  });
  const originOnly = lookCloserFixture(
    viewFromV1Report(makeResult({ domains: [recordedHost("{label}.cdn.example.net", "script")], fingerprintDetections: [listener] })),
    "session-recording-input-monitoring"
  );
  assert.deepEqual(originOnly.view, {
    variant: "listener-script-origin",
    label: "Show requests involving *.cdn.example.net",
    sentence:
      "Opens this report's request log filtered to *.cdn.example.net, a script origin recorded in the listener's call chain.",
    href: "#evidence=requests&query=*.cdn.example.net"
  });

  // Companies the policy does not appear to name.
  const unnamed = makeResult({ domains: [makeTrackerDomain("vendor.example", 4, "Criteo", "advertising")] });
  unnamed.privacyPolicy = {
    url: "https://example.com/privacy",
    claims: [],
    mentionedEntities: [],
    unmentionedEntities: ["Criteo"],
    policyTextLength: 5000
  };
  const policy = lookCloserFixture(viewFromV1Report(unnamed), "privacy-policy");
  assert.equal(policy.card.title, "Tracking companies the privacy policy does not appear to name");
  assert.deepEqual(policy.view, {
    variant: "policy-unnamed-companies",
    label: "Show catalog-matched requests",
    sentence:
      "Opens the request log at its catalog-matched rows, which include the requests to the companies this card names.",
    href: "#evidence=requests&signal=known-service"
  });

  // The visit that clicked Reject all, whatever visit the board describes.
  const consentView = viewFromV2(makeConsentInterventionReportV2R2(), 2);
  const rejectArm = consentView.runs.find((run) => run.label === "variant");
  if (!rejectArm) throw new Error("fixture invariant");
  rejectArm.evidence.requests = makeResult({ domains: [makeTrackerDomain("ads.example", 3, "AdCo", "advertising")] }).requests;
  const reject = lookCloserFixture(consentView, "consent-comparison");
  assert.match(reject.card.title, /in the visit that clicked Reject all$/);
  assert.deepEqual(reject.view, {
    variant: "reject-all-visit-matches",
    label: "Show the Reject-all visit's matches",
    sentence:
      "Opens the request log for the visit that clicked Reject all, at its catalog-matched rows, which can include requests made before the click.",
    href: "#evidence=requests&arm=variant&signal=known-service"
  });

  // A conclusive GPC pair, which no committed report is.
  const gpc = lookCloserFixture(conclusiveGpcView(), "gpc-comparison");
  assert.equal(gpc.card.methodology, undefined);
  assert.deepEqual(gpc.view, {
    variant: "gpc-visit-matches",
    label: "Show the GPC visit's matches",
    sentence: "Opens the request log for the visit configured with the GPC signal, at its catalog-matched rows.",
    href: "#evidence=requests&arm=variant&signal=known-service"
  });

  // Third-party cookies, with a site history to open.
  const cookies = lookCloserFixture(viewFromV1Report(makeResult({ thirdPartyCookies: 3 })), "third-party-cookies");
  assert.deepEqual(cookies.view, {
    variant: "cookie-history",
    label: "See other visits' cookie counts",
    sentence:
      "Opens this site's history page, which lists the third-party cookie count each of its retained reports recorded.",
    href: LOOK_CLOSER_HISTORY_HREF
  });
});

/** An eligible GPC pair whose comparable families all moved, its GPC visit holding catalogued requests. */
function conclusiveGpcView(): ReportView {
  const report = makeGpcInterventionReportV2R2();
  const view = viewFromV2(report, 2);
  for (const [label, requests] of [["baseline", 30], ["variant", 8]] as const) {
    const arm = view.runs.find((run) => run.label === label);
    if (!arm) throw new Error("fixture invariant");
    arm.evidence.requests = makeResult({ domains: [makeTrackerDomain("ads.example", requests, "AdCo", "advertising")] }).requests;
  }
  return view;
}

test("a Look closer view is withheld when what it would open is not there", () => {
  const none = (view: ReportView, id: string, siteHistoryHref: string | null = LOOK_CLOSER_HISTORY_HREF) => {
    const fixture = lookCloserFixture(view, id, siteHistoryHref);
    assert.equal(fixture.view, null, `${id} offered ${fixture.view?.label}`);
    return fixture.card;
  };

  // A recipient the sanitizer could not record, and one no retained row names.
  const unrecorded = makeKeystrokeDetection(["plain"]);
  unrecorded.evidence = { ...unrecorded.evidence, recipients: ["{invalid-host}", "{label}.arcgis.com"] };
  none(
    viewFromV1Report(makeResult({ domains: [recordedHost("{label}.arcgis.com")], fingerprintDetections: [unrecorded] })),
    "keystroke-exfiltration"
  );
  none(viewFromV1Report(makeResult({ fingerprintDetections: [makeKeystrokeDetection(["plain"])] })), "keystroke-exfiltration");

  // A shared framework endpoint is not "the consent platform's address".
  const framework = none(
    viewFromV1Report(makeResult({ domains: [recordedHost("mysite.mgr.consensu.org", "script")] })),
    "consent-banner"
  );
  assert.match(framework.title, /shared consent framework endpoint/);
  // Tracking-related services counted before any choice, but no retained row the catalog matched.
  const unmatched = makeResult({
    domains: [recordedHost("{label}.cookieyes.com", "script"), makeTrackerDomain("ads.example", 3, "AdCo", "advertising")]
  });
  unmatched.requests = unmatched.requests.map((request) => ({ ...request, tracker: null }));
  const unmatchedCard = none(viewFromV1Report(unmatched), "consent-banner");
  assert.match(unmatchedCard.title, /appeared before any choice$/);

  // A listener origin the sanitizer could not record.
  none(
    viewFromV1Report(
      makeResult({
        domains: [recordedHost("{label}.cdn.example.net", "script")],
        fingerprintDetections: [makeListenerDetection("session-recording", ["{invalid-url}"])]
      })
    ),
    "session-recording-input-monitoring"
  );

  // The policy's other branches, statements and methodology alike.
  const checked = makeResult({ thirdPartyCookies: 3, domains: [makeTrackerDomain("vendor.example", 4, "The Trade Desk", "advertising")] });
  checked.privacyPolicy = {
    url: "https://example.com/privacy",
    claims: [{ kind: "no-third-party-cookies", quote: "We do not use third-party cookies." }],
    mentionedEntities: [],
    unmentionedEntities: ["The Trade Desk"],
    policyTextLength: 5000
  };
  assert.equal(none(viewFromV1Report(checked), "privacy-policy").title, "The privacy policy says one thing; this visit shows another");
  const silent = makeResult({});
  silent.privacyPolicy = { url: "https://example.com/privacy", claims: [], mentionedEntities: [], unmentionedEntities: [], policyTextLength: 5000 };
  assert.equal(none(viewFromV1Report(silent), "privacy-policy").methodology, true);

  // A GPC pair whose tracker classification is not comparable keeps its card
  // and offers no view of catalog matches.
  const gated = makeGpcInterventionReportV2R2();
  gated.comparability = {
    ...gated.comparability,
    perMetric: {
      ...gated.comparability.perMetric,
      "tracker-classification": { eligible: false, reasons: ["unknown-dimension:egress.region" as const] }
    }
  };
  const gatedView = viewFromV2(gated, 2);
  for (const run of gatedView.runs) {
    run.evidence.requests = makeResult({ domains: [makeTrackerDomain("ads.example", 9, "AdCo", "advertising")] }).requests;
  }
  assert.equal(none(gatedView, "gpc-comparison").methodology, undefined);

  // No history to open: a share, a homepage result, or a site with one report.
  none(viewFromV1Report(makeResult({ thirdPartyCookies: 3 })), "third-party-cookies", null);
  // And no view on an absence.
  none(viewFromV1Report(makeResult({})), "third-party-cookies");
});

test("Look closer views stay within the card guard whatever the recorded subject holds", () => {
  // The draft's worst cases: a long host, a host behind several hidden labels,
  // and every catalogued session-replay name, the longest of them two words.
  const longHost = "{label}.{label}.securepubads.g.doubleclick-long-subdomain.example.net";
  const keystroke = makeKeystrokeDetection(["sha256"]);
  keystroke.evidence = { ...keystroke.evidence, recipients: [longHost] };
  const long = lookCloserFixture(
    viewFromV1Report(makeResult({ domains: [recordedHost(longHost)], fingerprintDetections: [keystroke] })),
    "keystroke-exfiltration"
  );
  assert.equal(long.view?.label, "Show requests to *.*.securepubads.g.doubleclick-long-subdomain.example.net");
  const longOrigin = lookCloserFixture(
    viewFromV1Report(
      makeResult({
        domains: [recordedHost(longHost, "script")],
        fingerprintDetections: [makeListenerDetection("session-recording", [`https://${longHost}/`])]
      })
    ),
    "session-recording-input-monitoring"
  );
  assert.equal(longOrigin.view?.variant, "listener-script-origin");

  const replayNames = trackerCatalogRecords()
    .filter((record) => record.category.toLowerCase().includes("session replay"))
    .map((record) => record.entity);
  assert.ok(replayNames.length > 5, "the catalog's session-replay vocabulary was not read");
  for (const name of new Set(replayNames)) {
    const fixture = lookCloserFixture(
      viewFromV1Report(makeResult({ domains: [makeTrackerDomain("replay.example", 2, name, "session replay")] })),
      "session-recording-input-monitoring"
    );
    assert.equal(fixture.view?.label, `Show requests to ${name}`, name);
  }
});

test("Look closer is keyed by card and branch, never by level", () => {
  // The same branch at two levels offers the same view, and so does a card
  // whose level a severity decision moved after it was built.
  const at = (thirdPartyCookies: number) =>
    lookCloserFixture(viewFromV1Report(makeResult({ thirdPartyCookies })), "third-party-cookies");
  const modest = at(1);
  const high = at(40);
  assert.notEqual(modest.card.level, high.card.level);
  assert.deepEqual(modest.view, high.view);
  const context = { arm: undefined, siteHistoryHref: LOOK_CLOSER_HISTORY_HREF };
  for (const level of ["ok", "quiet", "info", "warn", "loud"] as const) {
    const moved: Finding = { ...modest.card, level };
    assert.deepEqual(findingLookCloser(moved, modest.board, context), modest.view, level);
  }
  // A key on any card but its own offers nothing, and no key names the bottom line.
  assert.equal(findingLookCloser({ ...modest.card, id: "named-platforms" }, modest.board, context), null);
  assert.equal(
    findingLookCloser({ id: "session-recording-input-monitoring", lookCloser: { variant: "listener-typing-test" } }, [], context),
    null,
    "the typing test view needs the typing test's card on the board"
  );
  for (const card of Object.values(LOOK_CLOSER_CARD)) {
    assert.ok(!["bottom-line", "public-correction"].includes(card), `${card} may not offer a view`);
  }
  // A boolean, so a failure reports the sentence rather than the module's source.
  const module = readFileSync(path.join(process.cwd(), "lib", "finding-look-closer.ts"), "utf8");
  assert.ok(!/\.(?:level|title|lead|detail|claim)\b/.test(module), "a view must not read the card's level or copy");
});

/** A v1 visit whose requests matched Brave's lists on a normal load, the matched-requests branch. */
function matchedShieldsResult(overrides: ResultOverrides = {}): ScanResult {
  const result = makeResult({ thirdPartyRequests: 10, thirdPartyDomains: 4, totalRequests: 25, ...overrides });
  result.summary = { ...result.summary, shieldsBlockedRequests: 12 };
  result.conditions = {
    ...result.conditions,
    adblock: { active: true, source: "brave-default", lists: 5, fetchedAt: new Date(0).toISOString() }
  };
  return result;
}

/** Brave's lists matched on an r2 run's normal load, as the engine's readback records it. */
function matchShieldsOnRun(run: ScanRunV2R2) {
  run.verificationFacts = {
    shields: {
      method: "shields-engine-status@1",
      engineLoaded: true,
      applied: false,
      requestsEvaluated: 40,
      requestsMatched: 12,
      requestsActuallyBlocked: 0,
      phaseId: 0
    }
  };
  run.summary.counts.shieldsBlockedRequests = 12;
}

/** An r2 report's every run requested and landed on the site root. */
function atSiteRoot<T extends { run?: unknown; baseline?: unknown; variant?: unknown }>(report: T): T {
  for (const run of [report.run, report.baseline, report.variant] as Array<{ subject: unknown } | undefined>) {
    if (!run) continue;
    const root = { origin: "https://www.example.com", registrableDomain: "example.com", routeShape: "/" };
    run.subject = { requested: { ...root }, observed: { ...root } };
  }
  return report;
}

/** A board's new visit, built the way the permalink and the explorer build it, for a fresh report or not. */
function newVisitFixture(view: ReportView, fresh = true, basePath = "") {
  const facts = buildReportFacts(view);
  const arm = renderedEvidenceArm(view, buildReportHeadline(view, facts));
  const board = buildFindings(view, null, facts, arm);
  const newVisitTarget = reportNewVisitTarget(view, fresh);
  const newVisitFrom = reportNewVisitFrom(view, fresh);
  const offered = board.flatMap((finding) => {
    const visit = findingNewVisit(finding, { newVisitTarget, newVisitFrom, basePath });
    return visit ? [{ finding, visit }] : [];
  });
  assert.ok(offered.length <= 1, "a board offers each new visit at most once");
  for (const { finding, visit } of offered) {
    assertNewVisit("fixture", finding, visit, newVisitTarget ?? "", { basePath, from: newVisitFrom });
  }
  return { card: board.find((finding) => finding.id === "shields-blocked") ?? null, visit: offered[0]?.visit ?? null };
}

test("a fresh Single or GPC result whose requests matched Brave's lists offers Compare with blocking on", () => {
  const blocker = {
    variant: "blocker-comparison",
    label: "Compare with blocking on",
    sentence:
      "Opens the scan form ready to visit this page twice, once simulating Brave's default filter-list blocking; nothing runs until you press Compare."
  };
  // A legacy single visit replays its exact route.
  const single = newVisitFixture(viewFromV1Report(matchedShieldsResult()));
  assert.match(single.card?.title ?? "", /^12 requests matched Brave Shields filter lists$/);
  assert.deepEqual(single.visit, { ...blocker, href: "/#scan?url=https%3A%2F%2Fexample.com%2F&mode=shields" });
  // A legacy GPC pair, on the visit its board describes.
  const gpc = newVisitFixture(viewFromV1Report(gpcPair(matchedShieldsResult(), matchedShieldsResult())));
  assert.deepEqual(gpc.visit, { ...blocker, href: "/#scan?url=https%3A%2F%2Fexample.com%2F&mode=shields" });
  // r2 single and GPC results visit the front page they requested, as itself.
  const r2Single = makePublicSingleReportV2R2();
  matchShieldsOnRun(r2Single.run);
  const r2SingleVisit = newVisitFixture(viewFromV2(atSiteRoot(r2Single), 2)).visit;
  assert.deepEqual(r2SingleVisit, { ...blocker, href: "/#scan?url=https%3A%2F%2Fwww.example.com%2F&mode=shields" });
  const r2Gpc = makeGpcInterventionReportV2R2();
  matchShieldsOnRun(r2Gpc.baseline);
  matchShieldsOnRun(r2Gpc.variant);
  assert.deepEqual(newVisitFixture(viewFromV2(atSiteRoot(r2Gpc), 2)).visit, r2SingleVisit);
  // The scan form's address starts with the deployment's base path.
  assert.equal(
    newVisitFixture(viewFromV1Report(matchedShieldsResult()), true, "/site-behavior-lab").visit?.href,
    "/site-behavior-lab/#scan?url=https%3A%2F%2Fexample.com%2F&mode=shields"
  );
});

test("Compare with blocking on names the fresh result's own share, and without one is the link it was", () => {
  const shareId = "20261022-0123456789abcdef0123456789abcdef";
  const unshared = "/#scan?url=https%3A%2F%2Fexample.com%2F&mode=shields";
  const withShare = () => viewFromV1Report({ ...matchedShieldsResult(), share: buildReportShare(shareId) });
  // A fresh result with a share, legacy or r2, names it after the mode.
  const shared = newVisitFixture(withShare());
  assert.equal(shared.visit?.href, `${unshared}&from=${shareId}`);
  const r2 = makePublicSingleReportV2R2();
  matchShieldsOnRun(r2.run);
  assert.equal(
    newVisitFixture(viewFromV2({ ...atSiteRoot(r2), share: buildReportShare(shareId) }, 2)).visit?.href,
    `/#scan?url=https%3A%2F%2Fwww.example.com%2F&mode=shields&from=${shareId}`
  );
  assert.equal(
    newVisitFixture(withShare(), true, "/site-behavior-lab").visit?.href,
    `/site-behavior-lab${unshared}&from=${shareId}`
  );
  // The same report, not fresh, offers nothing, so it names nothing.
  assert.equal(newVisitFixture(withShare(), false).visit, null);
  // Without a share the link is exactly the one it was, label and sentence too.
  const plain = newVisitFixture(viewFromV1Report(matchedShieldsResult())).visit;
  assert.equal(plain?.href, unshared);
  assert.deepEqual({ ...shared.visit, href: "" }, { ...plain, href: "" });
  // An id the form would refuse is never minted: the link is the one it was.
  assert.ok(shared.card, "fixture invariant");
  if (!shared.card) return;
  for (const malformed of ["", "20261022-0123", shareId.toUpperCase(), `${shareId}\n`, `/reports/${shareId}`]) {
    assert.equal(
      findingNewVisit(shared.card, { newVisitTarget: "https://example.com/", newVisitFrom: malformed, basePath: "" })?.href,
      unshared,
      JSON.stringify(malformed)
    );
  }
});

test("every gate withholds the Blocker comparison, and only a fresh result has one", () => {
  // Each case below keeps a matched-requests card, so a missing follow-up is
  // the gate's doing, never an absent card.
  const withheld = (view: ReportView, reason: string, fresh = true) => {
    const fixture = newVisitFixture(view, fresh);
    assert.match(fixture.card?.title ?? "", /matched Brave Shields filter lists$/, `${reason}: the matched-requests card`);
    assert.equal(fixture.visit, null, `${reason} offered ${fixture.visit?.label}`);
    return fixture.card;
  };

  // Fresh only: a committed report, a file opened from disk, an archive comparison.
  assert.notEqual(withheld(viewFromV1Report(matchedShieldsResult()), "a report that is not fresh", false)?.newVisit, undefined);

  // G1: a Blocker, consent, temporal or descriptive pair, legacy and r2.
  for (const [view, reason] of [
    [viewFromV1Report(shieldsPair(matchedShieldsResult(), matchedShieldsResult())), "a legacy Blocker comparison"],
    [viewFromV1Report(consentPair(matchedShieldsResult(), matchedShieldsResult())), "a legacy consent comparison"],
    [
      viewFromV1Report(
        createTemporalComparisonReport(
          matchedShieldsResult(),
          { ...matchedShieldsResult(), conditions: { ...matchedShieldsResult().conditions, scannedAt: new Date(86_400_000).toISOString() } }
        )
      ),
      "a legacy before-and-after pair"
    ]
  ] as const) {
    assert.equal(withheld(view, reason)?.newVisit, undefined, reason);
  }
  for (const [make, reason] of [
    [makeShieldsInterventionReportV2R2, "an r2 Blocker comparison"],
    [makeConsentInterventionReportV2R2, "an r2 consent comparison"],
    [makeTemporalReportV2R2, "an r2 before-and-after pair"],
    [makeDescriptiveReportV2R2, "an r2 descriptive pair"]
  ] as const) {
    const report = make();
    matchShieldsOnRun(report.baseline);
    matchShieldsOnRun(report.variant);
    const view = viewFromV2(atSiteRoot(report), 2);
    const card = buildFindings(view, null).find((finding) => finding.id === "shields-blocked");
    assert.ok(card, `${reason}: the board keeps its Brave-list card`);
    assert.equal(card?.newVisit, undefined, reason);
    assert.equal(newVisitFixture(view).visit, null, reason);
  }

  // The blocking visit itself, and nothing matched.
  const simulated = matchedShieldsResult();
  simulated.conditions = { ...simulated.conditions, shieldsMode: "block-simulation" };
  const simulatedCard = byId(buildFindings(viewFromV1Report(simulated), null), "shields-blocked");
  assert.match(simulatedCard.title, /blocking engine stopped/);
  assert.equal(simulatedCard.newVisit, undefined, "the blocking arm");
  const unmatched = matchedShieldsResult();
  unmatched.summary = { ...unmatched.summary, shieldsBlockedRequests: 0 };
  assert.equal(byId(buildFindings(viewFromV1Report(unmatched), null), "shields-blocked").newVisit, undefined, "nothing matched");

  // G2: the visit's request evidence is incomplete: a recording cap, or a
  // censored request family.
  assert.equal(withheld(viewFromV1Report(matchedShieldsResult({ totalRequests: 1200 })), "a capped legacy visit")?.newVisit, undefined);
  const censored = makePublicSingleReportV2R2();
  matchShieldsOnRun(censored.run);
  const censoredView = viewFromV2(atSiteRoot(censored), 2);
  censoredView.runs[0].quality.byFamily = {
    ...(censoredView.runs[0].quality.byFamily ?? {}),
    requests: { outcome: "censored", reasons: ["budget-exhausted:public-request-records"] }
  };
  assert.equal(withheld(censoredView, "a censored r2 request family")?.newVisit, undefined);
  const capped = makePublicSingleReportV2R2();
  matchShieldsOnRun(capped.run);
  const cappedView = viewFromV2(atSiteRoot(capped), 2);
  cappedView.runs[0].warnings = [...cappedView.runs[0].warnings, "The scan stopped recording or loading additional requests after 1000 requests."];
  assert.equal(requestEvidenceState(cappedView.runs[0]), "capped");
  assert.equal(withheld(cappedView, "an r2 visit at the recording cap")?.newVisit, undefined);

  // G3 holds by construction: a visit that did not establish the requested
  // page (an HTTP error, an unverified subject, a suspected challenge, a
  // failed load) keeps no Brave-list card at all, so nothing offers a visit.
  const notEstablished: [ReportView, string][] = [[viewFromV1Report(matchedShieldsResult({ status: 403 })), "an HTTP 403"]];
  for (const warning of [PAGE_SUBJECT_UNVERIFIED_WARNING, SUSPECTED_CHALLENGE_OR_SOFT_BLOCK_WARNING]) {
    const result = matchedShieldsResult();
    result.warnings = [warning];
    notEstablished.push([viewFromV1Report(result), warning]);
  }
  const failedLoad = makePublicSingleReportV2R2();
  matchShieldsOnRun(failedLoad.run);
  const failedView = viewFromV2(atSiteRoot(failedLoad), 2);
  failedView.runs[0].quality.outcome = "failed";
  notEstablished.push([failedView, "an r2 failed load"]);
  for (const [view, reason] of notEstablished) {
    assert.notEqual(buildReportFacts(view).display.subject.describesSubject, true, `${reason}: the subject is not established`);
    const fixture = newVisitFixture(view);
    assert.equal(fixture.card, null, `${reason}: the board keeps a Brave-list card`);
    assert.equal(fixture.visit, null, reason);
  }

  // G4: the exact route cannot be replayed and the report did not request the
  // site root. The card keeps its key; only the page to visit again is missing.
  const subpage = makePublicSingleReportV2R2();
  matchShieldsOnRun(subpage.run);
  assert.notEqual(withheld(viewFromV2(subpage, 2), "an r2 subpage")?.newVisit, undefined);
  const redacted = matchedShieldsResult();
  redacted.conditions = { ...redacted.conditions, requestedUrl: "https://example.com/{seg}/settings" };
  assert.notEqual(withheld(viewFromV1Report(redacted), "a privacy-marked legacy route")?.newVisit, undefined);

  // G5: a PageGraph import.
  const pagegraph = matchedShieldsResult();
  pagegraph.conditions = { ...pagegraph.conditions, automation: "brave-pagegraph" };
  assert.equal(withheld(viewFromV1Report(pagegraph), "a PageGraph import")?.newVisit, undefined);
});

test("the Blocker comparison is keyed by its card and branch, never by level, and mints no other mode", () => {
  const fixture = newVisitFixture(viewFromV1Report(matchedShieldsResult()));
  assert.ok(fixture.card && fixture.visit, "fixture invariant");
  if (!fixture.card || !fixture.visit) return;
  const context = { newVisitTarget: "https://example.com/", newVisitFrom: null, basePath: "" };
  for (const level of ["ok", "quiet", "info", "warn", "loud"] as const) {
    const moved: Finding = { ...fixture.card, level };
    assert.deepEqual(findingNewVisit(moved, context), fixture.visit, level);
  }
  // The same branch at another level, from a smaller match count.
  const few = matchedShieldsResult();
  few.summary = { ...few.summary, shieldsBlockedRequests: 2 };
  const fewFixture = newVisitFixture(viewFromV1Report(few));
  assert.notEqual(fewFixture.card?.level, fixture.card.level);
  assert.deepEqual(fewFixture.visit, fixture.visit);
  // A key on any card but its own offers nothing, and no key names the bottom line.
  assert.equal(findingNewVisit({ ...fixture.card, id: "shields-comparison" }, context), null);
  assert.equal(findingNewVisit({ ...fixture.card, id: "bottom-line" }, context), null);
  assert.equal(findingNewVisit(fixture.card, { ...context, newVisitTarget: null }), null);
  for (const card of Object.values(NEW_VISIT_CARD)) {
    assert.ok(!["bottom-line", "public-correction"].includes(card), `${card} may not offer a new visit`);
  }
  // A card offers a view or a new visit, never both: the two kinds key
  // disjoint cards, which the board's one Look closer group relies on
  // (app/_components/findings-list.tsx shows one follow-up per card).
  const viewCards = new Set(Object.values(LOOK_CLOSER_CARD));
  assert.deepEqual(Object.values(NEW_VISIT_CARD).filter((card) => viewCards.has(card)), []);
  // Only Blocker links are minted: the consent journey is parked, and GPC
  // waits for its legal review and the operator check.
  assert.deepEqual(Object.values(NEW_VISIT_MODE), ["shields"]);
  const module = readFileSync(path.join(process.cwd(), "lib", "finding-look-closer.ts"), "utf8");
  assert.ok(!/scanPrefillHref\([^)]*"(?:gpc|consent)"/.test(module), "a new visit must not mint a GPC or consent link");
  assert.ok(!/\bhonou?rs?\b|\bignores?\b|\bcompl(?:y|ies)\b|\bproves?\b/i.test(module.slice(module.indexOf("export type NewVisitKey"))), "a new visit's copy must not read as a verdict");
});

test("a connected comparison's link back to the earlier result says only that the visits differ", () => {
  const { label, sentence } = EARLIER_RESULT_LINK;
  const at = "the earlier-result line";
  // A short link, then one sentence within the card limit, held to the
  // card guard's own splitter.
  assert.match(label, /^[A-Z][a-z]+ \S/, `${at}: the label is not an imperative: ${label}`);
  assert.ok((label.match(/\S+/g) ?? []).length <= LOOK_CLOSER_LABEL_WORDS, `${at}: label over five words: ${label}`);
  assert.doesNotMatch(label, /[.!?;:]$/, `${at}: the label is a phrase, not a sentence`);
  assert.equal(sentence.split(/(?<=[.!?])\s+(?=[A-Z"(])/).length, 1, `${at}: more than one sentence: ${sentence}`);
  assertTextSentencesAtMost(at, sentence, MAX_CARD_SENTENCE_WORDS);
  // It says the pair cannot speak for the earlier card, and nothing else
  // about it: no verdict, no difference, no count, title or level, and it
  // never promises the link still works.
  assert.match(sentence, /different visits, so this pair can neither confirm nor refute what the earlier card showed\.$/, `${at}: ${sentence}`);
  for (const text of [label, sentence]) {
    assert.doesNotMatch(text, LOOK_CLOSER_VERDICT_WORDS, `${at}: a verdict word: ${text}`);
    assert.doesNotMatch(text, LOOK_CLOSER_DASHES, `${at}: a dash: ${text}`);
    assert.doesNotMatch(text, /\d/, `${at}: a number: ${text}`);
    assert.doesNotMatch(text, /\b(?:differ(?:ence|ent)? (?:of|from|by)|more|fewer|less|matched|blocked|still|available|kept)\b/i, `${at}: says more than that the visits differ: ${text}`);
    for (const level of Object.values(REPORT_SEVERITY_LABELS)) {
      assert.ok(!text.toLowerCase().includes(level.toLowerCase()), `${at}: names a level (${level}): ${text}`);
    }
  }
  assertNoPrivacyTokens(at, [label, sentence]);
});

test("a v2 view is never benchmarked against the v1-only corpus", () => {
  // A legacy v1-only artifact carries no v2 cohort, so ranking a v2 report
  // against its compatibility projection would compare across methodologies.
  // V2 falls back to fixed thresholds until the supplied artifact contains
  // its exact cohort.
  const view = viewFromV2(makePublicSingleReportV2(), 1);
  const findings = buildFindings(view, makeCorpus(60));
  assert.doesNotMatch(byId(findings, "third-party-services").benchmark ?? "", /fully measured sites/);
  assert.match(byId(findings, "bottom-line").detail, /fixed reference thresholds/);
  assert.equal(byId(findings, "bottom-line").benchmarkScope, undefined, "no cohort is named for an unranked card");
});

test("a version-2 corpus benchmarks only the report's exact methodology cohort", () => {
  const view = viewFromV2(makePublicSingleReportV2(), 1);
  const identity = corpusCohortIdentityForView(view);
  const legacyCompatibility = makeCorpus(75);
  const matching: CorpusStats = {
    ...legacyCompatibility,
    version: 2,
    primaryCohortId: "v1:legacy:producer-unrecorded",
    cohorts: [
      {
        ...identity,
        sampleSize: 60,
        latestRunAt: "2026-07-06T09:35:00.000Z",
        metrics: legacyCompatibility.metrics
      }
    ]
  };

  const matched = buildFindings(view, matching);
  assert.match(
    byId(matched, "bottom-line").detail,
    /each percentile card naming its metric-specific measured-site denominator/,
    "the matching r1 methodology cohort is usable"
  );
  assert.equal(
    byId(matched, "bottom-line").benchmarkScope,
    "Severity percentiles come from this report's exact schema, methodology, tracker-catalog, ServiceRole-taxonomy, metric-contract, producer, and Global Privacy Control cohort." + PERCENTILE_INCOMPLETE_VISITS_NOTE
  );
  assert.doesNotMatch(byId(matched, "bottom-line").detail, /legacy-v1 distribution|ServiceRole-taxonomy/);

  // With coverage recorded, the scope adds it in its own sentences.
  const covered = byId(buildFindings(view, { ...matching, coverageSiteCount: 99 }), "bottom-line");
  assert.equal(
    covered.benchmarkScope,
    "Severity percentiles come from this report's exact schema, methodology, tracker-catalog, ServiceRole-taxonomy, metric-contract, producer, and Global Privacy Control cohort. Each percentile card's measured sites are among 99 sites with a successful load across all cohorts. Other methodologies and post-choice consent visits are excluded from each card's denominator, while failed or block-page attempts are outside that coverage." + PERCENTILE_INCOMPLETE_VISITS_NOTE
  );
  assert.equal(covered.detail, byId(matched, "bottom-line").detail);
  assertSentencesAtMost(covered, MAX_CARD_SENTENCE_WORDS);

  const mismatched: CorpusStats = {
    ...matching,
    cohorts: matching.cohorts?.map((cohort) => ({ ...cohort, id: `${cohort.id}-different-method` }))
  };
  const rejected = buildFindings(view, mismatched);
  assert.match(byId(rejected, "bottom-line").detail, /fixed reference thresholds/);
  assert.equal(byId(rejected, "bottom-line").benchmarkScope, undefined);
});

test("the methodology block and the receipt state the bottom line's cohort from its card", () => {
  // Read from the card, never recomputed: a separately gated note could name
  // a cohort on a page whose card fell back to fixed thresholds.
  const source = (file: string) => readFileSync(path.join(process.cwd(), file), "utf8");
  const renderer = source("app/_components/report-renderer.tsx");
  assert.match(renderer, /const benchmarkScope = methodologyBenchmarkScope\(summaryBenchmarkScope, findings\);/);
  assert.match(renderer, /\{benchmarkScope && <p>\{benchmarkScope\}<\/p>\}/);
  assert.equal(renderer.match(/benchmarkScope=\{benchmarkScope\}/g)?.length, 2, "both the screen and the print visits");
  assert.match(
    source("app/reports/[id]/page.tsx"),
    /benchmarkScope=\{bottomLineBenchmarkScope\(findings\)\}/
  );
  assert.match(
    source("app/_components/report-page-context.tsx"),
    /\{benchmarkScope && <p className="evidence-receipt-note">\{benchmarkScope\}<\/p>\}/
  );
});

test("the Methodology block's cohort sentence is the server summary's on the permalink and on paper", () => {
  // Paper's bottom line is built on the server from the committed corpus
  // statistics; the explorer's findings are built in the browser after a
  // fetch that starts at null. With two sources a late or failed fetch
  // printed a ranked bottom line beside a block that named no cohort.
  const client = [{ id: "bottom-line", benchmarkScope: "client cohort" }] as unknown as Finding[];
  const unranked = [{ id: "bottom-line" }] as unknown as Finding[];
  assert.equal(bottomLineBenchmarkScope(client), "client cohort");
  assert.equal(bottomLineBenchmarkScope(unranked), undefined);
  // A server summary wins over whatever the browser built, both ways.
  assert.equal(methodologyBenchmarkScope("server cohort", unranked), "server cohort");
  assert.equal(methodologyBenchmarkScope("server cohort", client), "server cohort");
  assert.equal(methodologyBenchmarkScope(null, client), undefined, "a server bottom line that does not rank names no cohort");
  // Only with no server summary (the homepage's own result) the browser's.
  assert.equal(methodologyBenchmarkScope(undefined, client), "client cohort");

  const source = (file: string) => readFileSync(path.join(process.cwd(), file), "utf8");
  const renderer = source("app/_components/report-renderer.tsx");
  assert.match(renderer, /const benchmarkScope = methodologyBenchmarkScope\(summaryBenchmarkScope, findings\);/);
  assert.doesNotMatch(renderer, /finding\.id === "bottom-line"/, "the renderer must not read the bottom line from its own findings");
  // The permalink's server passes its own summary's sentence to the explorer,
  // which hands it on; the printed route passes the same.
  const page = source("app/reports/[id]/page.tsx");
  assert.match(page, /const findings = buildFindings\(view, await loadCommittedCorpusStats\(\), facts, evidenceArm\);/);
  assert.match(page, /summaryBenchmarkScope=\{bottomLineBenchmarkScope\(findings\) \?\? null\}/);
  assert.match(source("app/reports/[id]/saved-report-client.tsx"), /<LazyReportRenderer [^>]*summaryBenchmarkScope=\{summaryBenchmarkScope\}/);
  const print = source("app/reports/[id]/print/page.tsx");
  assert.match(print, /const findings = buildFindings\(view, await loadCommittedCorpusStats\(\), facts, evidenceArm\);/);
  assert.match(print, /<ReportRenderer[^>]*summaryBenchmarkScope=\{bottomLineBenchmarkScope\(findings\) \?\? null\}/);
  // The homepage's result has no server summary and passes none.
  assert.doesNotMatch(source("app/site-behavior-app.tsx"), /summaryBenchmarkScope/);
});

test("the board withholds a percentile rank from a run the corpus builder excludes, even where the claim gate allows one", () => {
  // The corpus distribution is built from complete, uncapped, uncensored,
  // pre-consent visits. The board reads the builder's own population
  // predicate before ranking; nothing else stands between a cut-short visit
  // and a percentile badge, because the per-claim evidence gate only knows the
  // families a claim depends on. Censoring the REQUEST family leaves the
  // cookies claim's own gate open (its family is cookies), so a board that
  // restated the population rule as "complete and observe" would rank the
  // cookies of a request-censored visit against sites the builder never
  // admitted it beside. Every case below keeps quality.outcome "complete" and
  // consent "observe", the shape such a restatement admits.
  const rankable = (mutate: (run: ReturnType<typeof displayRunView>) => void) => {
    const view = viewFromV2(makePublicSingleReportV2R2(), 2);
    const run = displayRunView(view);
    run.counts.thirdPartyCookies = 15;
    mutate(run);
    const metrics = makeCorpus(60).metrics;
    const corpus: CorpusStats = {
      version: 2,
      generatedAt: new Date(0).toISOString(),
      sampleSize: 60,
      metrics,
      primaryCohortId: "v1:legacy:producer-unrecorded",
      cohorts: [
        {
          ...corpusCohortIdentityForView(view),
          sampleSize: 60,
          latestRunAt: "2026-07-06T09:35:00.000Z",
          metrics
        }
      ]
    };
    return { view, run, corpus, findings: buildFindings(view, corpus) };
  };

  const complete = rankable(() => undefined);
  assert.equal(complete.run.quality.outcome, "complete");
  assert.equal(complete.run.conditions.consentMode, "observe");
  assert.match(
    byId(complete.findings, "third-party-cookies").benchmark ?? "",
    /At or above the 90th-percentile mark for third-party cookies across the 60 sites measured for this metric/,
    "the control: a fully measured visit in a usable matching cohort is ranked"
  );

  const censored = rankable((run) => {
    run.quality.byFamily = {
      ...(run.quality.byFamily ?? {}),
      requests: { outcome: "censored", reasons: ["budget-exhausted:request-capture"] }
    };
  });
  assert.equal(censored.run.quality.outcome, "complete", "the censoring leaves the run outcome untouched");
  assert.equal(
    buildReportFacts(censored.view).display.claims["third-party-cookies"].benchmarkAllowed,
    true,
    "premise: the cookies claim's own evidence gate does not withhold the rank, so the board's population rule is the only guard"
  );
  assert.equal(
    byId(censored.findings, "third-party-cookies").benchmark,
    undefined,
    "a request-censored visit is outside the builder's population and carries no percentile"
  );
  assert.equal(byId(censored.findings, "third-party-services").benchmark, undefined);
  assert.match(byId(censored.findings, "bottom-line").detail, /not ranked against corpus percentiles/);
  // The corpus is usable here, so only the ranking gate keeps the methodology
  // block and the receipt from naming a cohort this card does not rank against.
  assert.equal(byId(censored.findings, "bottom-line").benchmarkScope, undefined);
  assert.match(byId(complete.findings, "bottom-line").benchmarkScope ?? "", /^Severity percentiles come from this report's exact schema/);

  // The 1,000-request recording cap on a v2 run is warning-derived rather than
  // a censored family; the builder excludes it through the same predicate.
  const capped = rankable((run) => {
    run.warnings = [...run.warnings, "The scan stopped recording or loading additional requests after 1000 requests."];
  });
  assert.equal(capped.run.quality.outcome, "complete");
  assert.equal(requestEvidenceState(capped.run), "capped");
  assert.equal(byId(capped.findings, "third-party-cookies").benchmark, undefined);
  assert.equal(byId(capped.findings, "third-party-services").benchmark, undefined);
});

test("small corpora below the honesty gate fall back to fixed thresholds", () => {
  const result = makeResult({ thirdPartyDomains: 40, thirdPartyRequests: 40 });
  const tiny = buildFindings(viewFromV1Report(result), makeCorpus(10));
  assert.doesNotMatch(byId(tiny, "third-party-services").benchmark ?? "", /fully measured sites/);
});

test("adds a Shields-block card only when ad-block is active", () => {
  const base = makeResult({ thirdPartyRequests: 10, thirdPartyDomains: 4, totalRequests: 25 });
  assert.equal(buildFindings(viewFromV1Report(base), null).some((finding) => finding.id === "shields-blocked"), false);

  const withAdblock: ScanResult = {
    ...base,
    summary: { ...base.summary, shieldsBlockedRequests: 12 },
    conditions: {
      ...base.conditions,
      adblock: { active: true, source: "brave-default", lists: 5, fetchedAt: new Date(0).toISOString() }
    }
  };
  const blocked = byId(buildFindings(viewFromV1Report(withAdblock), null), "shields-blocked");
  assert.equal(blocked.level, "warn");
  // A legacy v1 run records no evaluated-request count, so there is no honest
  // denominator to state. It used to borrow the retained total ("12 of 25"),
  // which is the same two-population conflation the r2 path had -- v1 simply
  // lacks the recorded evidence to prove it. The count stands alone instead.
  // Classification mode: the number is filter-list MATCHES on a normal load,
  // never presented as a measured block.
  assert.match(blocked.title, /^12 requests matched Brave Shields filter lists$/);
  assert.doesNotMatch(blocked.title, /of 25/, "v1 records no evaluated count to divide by");
  assert.doesNotMatch(blocked.title, /would block/);
  assert.doesNotMatch(blocked.detail, /requests LOADED/);
  assert.match(blocked.detail, /were not blocked by the scanner/);
  assert.match(blocked.detail, /neither a measured block count nor what a Brave visit would block/);
  // The simulation is the lab's, and it differs from Brave Standard on the
  // site's own requests: the copy must not present it as Brave's behavior.
  assert.match(blocked.detail, /Site Behavior Lab's list-based simulation/);
  assert.match(blocked.detail, /Brave's default Standard setting skips most of these lists for such requests/);
  assert.doesNotMatch(blocked.detail, /An actual Shields visit blocks these/);

  const simulated: ScanResult = {
    ...withAdblock,
    conditions: { ...withAdblock.conditions, shieldsMode: "block-simulation" }
  };
  const simulatedCard = byId(buildFindings(viewFromV1Report(simulated), null), "shields-blocked");
  assert.match(simulatedCard.title, /Brave's blocking engine stopped 12 requests in this visit/);
  assert.match(simulatedCard.detail, /This is Site Behavior Lab's list-based simulation\./);
  assert.match(simulatedCard.detail, /which Brave's default Standard setting mostly exempts, so results can differ/);
});

test("a Shields comparison keeps the fingerprinting card alongside session-recording (no silent cap)", () => {
  const baseline = makeResult({
    firstPartyDomain: "shop.example",
    domains: [
      makeTrackerDomain("google-analytics.com", 8, "Google", "analytics"),
      makeTrackerDomain("hotjar.com", 6, "Hotjar", "session replay / behavior analytics")
    ],
    thirdPartyRequests: 30,
    thirdPartyDomains: 12,
    thirdPartyCookies: 5,
    fingerprintEvents: 6,
    fingerprintDetections: [makeSessionRecordingDetection()]
  });
  const variant = makeResult({
    firstPartyDomain: "shop.example",
    domains: [makeTrackerDomain("google-analytics.com", 2, "Google", "analytics")],
    thirdPartyRequests: 6,
    thirdPartyDomains: 2,
    thirdPartyCookies: 1,
    fingerprintEvents: 0
  });

  const report = shieldsPair(baseline, variant);
  const ids = buildFindings(viewFromV1Report(report), null).map((finding) => finding.id);

  // The historical bug capped the list at eight and dropped the last-pushed
  // fingerprinting card on exactly this shape (Shields comparison + behavioral signal).
  for (const expected of ["shields-comparison", "bottom-line", "session-recording-input-monitoring", "fingerprint-apis"]) {
    assert.ok(ids.includes(expected), `expected a "${expected}" card, got: ${ids.join(", ")}`);
  }
  assert.equal(ids[0], "bottom-line");
  assert.equal(ids[1], "shields-comparison");
});

test("a flat Shields result applies only to the selected metrics even when totals differ and requests were blocked", () => {
  const baseline = makeResult({ totalRequests: 55, thirdPartyRequests: 3 });
  const variant = makeResult({ totalRequests: 43, thirdPartyRequests: 3 });
  variant.summary = { ...variant.summary, shieldsBlockedRequests: 13 };

  const card = byId(buildFindings(viewFromV1Report(shieldsPair(baseline, variant)), null), "shields-comparison");
  assert.equal(card.title, "No change observed in the selected metrics for Brave-list blocking");
  assert.match(card.lead, /Total requests and direct blocks are separate measures\./);
  assert.match(card.lead, /matching counts for third-party requests, third-party cookies and tracking-related service requests\./);
  assert.match(card.detail, /directly blocked 13 requests across all hosts\./);
  assertWholeLimit(card, WHOLE_FINDING_LIMITS.shieldsComparisonNoChange);
});

test("the Shields card names no remaining difference when direct blocks exceed the reduction", () => {
  // 30 to 23 third-party requests is a reduction of 7 with 24 direct blocks:
  // "the remaining difference" would be negative. 69 committed reports have
  // this shape.
  const baseline = makeResult({
    firstPartyDomain: "shop.example",
    domains: [makeTrackerDomain("google-analytics.com", 8, "Google", "analytics")],
    thirdPartyRequests: 30,
    thirdPartyDomains: 12,
    totalRequests: 60
  });
  const variant: ScanResult = {
    ...makeResult({ firstPartyDomain: "shop.example", thirdPartyRequests: 23, thirdPartyDomains: 11, totalRequests: 50 })
  };
  variant.summary = { ...variant.summary, shieldsBlockedRequests: 24 };
  variant.conditions = {
    ...variant.conditions,
    shieldsMode: "block-simulation",
    adblock: { active: true, source: "brave-default", lists: 5, fetchedAt: new Date(0).toISOString() }
  };
  const card = byId(buildFindings(viewFromV1Report(shieldsPair(baseline, variant)), null), "shields-comparison");
  assert.match(card.title, /Lower values observed across comparable metrics/);
  assert.match(card.lead, /7 fewer third-party requests/);
  assertWholeLimit(card, WHOLE_FINDING_LIMITS.shieldsComparisonChanged);
  assert.match(card.detail, /directly blocked 24 requests across all hosts\./);
  assert.doesNotMatch(card.detail, /the remaining difference/);
  assert.match(card.detail, /The difference covers third-party traffic only/);
});

test("the Shields comparison card hedges the residual beyond the direct engine blocks", () => {
  const baseline = makeResult({
    firstPartyDomain: "shop.example",
    domains: [makeTrackerDomain("google-analytics.com", 8, "Google", "analytics")],
    thirdPartyRequests: 30,
    thirdPartyDomains: 12,
    totalRequests: 60
  });
  const variant: ScanResult = {
    ...makeResult({ firstPartyDomain: "shop.example", thirdPartyRequests: 5, thirdPartyDomains: 2, totalRequests: 20 }),
  };
  variant.summary = { ...variant.summary, shieldsBlockedRequests: 9 };
  variant.conditions = {
    ...variant.conditions,
    shieldsMode: "block-simulation",
    adblock: { active: true, source: "brave-default", lists: 5, fetchedAt: new Date(0).toISOString() }
  };

  const card = byId(buildFindings(viewFromV1Report(shieldsPair(baseline, variant)), null), "shields-comparison");
  assert.match(card.detail, /directly blocked 9 requests/);
  // The residual is not established to be follow-on prevention; it can also be
  // run variance, so the attribution must stay hedged.
  assert.match(card.detail, /may include follow-on requests/);
  assert.doesNotMatch(card.detail, /the rest of the reduction is/);
  assert.match(card.detail, /run-to-run variance/);
});

test("a legacy consent pair stays attempt-only because v1 cannot verify either registered choice", () => {
  const acceptRun = {
    ...makeResult({
      firstPartyDomain: "shop.example",
      domains: [
        makeTrackerDomain("google-analytics.com", 8, "Google", "analytics"),
        makeTrackerDomain("facebook.net", 4, "Meta", "social / advertising pixel")
      ],
      thirdPartyRequests: 30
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

  const report = consentPair(acceptRun, rejectRun);
  const findings = buildFindings(viewFromV1Report(report), null);

  assert.equal(findings[0].id, "bottom-line");
  const card = byId(findings, "consent-comparison");
  assert.equal(card.level, "info");
  assert.match(card.title, /Consent choices were attempted, but not verified/);
  assert.match(card.lead, /This v1 report records the Accept all click as dispatched or, in later versions, as a visible reaction, without saying which, and cannot verify whether the site registered it\./);
  assert.match(card.lead, /This v1 report records the Reject all click as dispatched or, in later versions, as a visible reaction, without saying which, and cannot verify whether the site registered it\./);
  assert.match(card.detail, /do not support an accept-versus-reject outcome/);
  assert.match(card.detail, /both requested choices are verified as registered/);
  assert.doesNotMatch(`${card.title} ${card.lead} ${card.detail}`, /survive Reject|appeared only|did remove/);
});

test("an unverified legacy consent pair never upgrades raw traffic into a consent outcome", () => {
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

  const card = byId(buildFindings(viewFromV1Report(consentPair(acceptRun, rejectRun)), null), "consent-comparison");
  assert.match(card.title, /attempted, but not verified/);
  assert.match(card.lead, /records the Accept all click as dispatched or, in later versions, as a visible reaction, without saying which/);
  assert.doesNotMatch(`${card.title} ${card.lead}`, /received requests|loaded in/);
});

test("a verified r2 consent finding reports registration and retains scope caveats", () => {
  const view = viewFromV2(makeConsentInterventionReportV2R2(), 2);
  const variant = view.runs.find((run) => run.label === "variant");
  if (!variant) throw new Error("fixture invariant");
  variant.evidence.domains = [makeTrackerDomain("google-analytics.com", 3, "Google", "analytics")];
  variant.counts.knownTrackerRequests = 3;
  variant.counts.thirdPartyRequests = 3;
  variant.counts.thirdPartyDomains = 1;

  const card = byId(buildFindings(view, null), "consent-comparison");
  assert.match(card.detail, /verified that the site registered Reject all/);
  assert.match(card.detail, /again after one page reload/);
  assert.match(card.detail, /pre-choice traffic/);
  assert.match(card.detail, /strictly necessary/);
  assert.match(card.detail, /legitimate interest/);
  assert.doesNotMatch(card.detail, /cannot verify|never verified/);
});

test("both v2 arms must verify registration before any consent outcome claim", () => {
  for (const label of ["baseline", "variant"] as const) {
    const view = viewFromV2(makeConsentInterventionReportV2R2(), 2);
    const arm = view.runs.find((run) => run.label === label);
    if (!arm?.consent) throw new Error("fixture invariant");
    arm.consent.choiceState = "unavailable";
    arm.consent.bannerTransition = null;

    const card = byId(buildFindings(view, null), "consent-comparison");
    assert.equal(card.level, "info");
    assert.match(card.title, /choice was attempted, but not verified/);
    assert.doesNotMatch(card.title, /had no catalogued trackers/);
    assert.match(card.detail, /do not support an accept-versus-reject outcome/);
  }
});

test("a banner-only v2 reject observation cannot earn an ok consent card", () => {
  const view = viewFromV2(makeConsentInterventionReportV2R2(), 2);
  const variant = view.runs.find((run) => run.label === "variant");
  if (!variant?.consent) throw new Error("fixture invariant");
  variant.consent.choiceState = "weak-signal";
  variant.consent.reverifiedAfterReload = false;

  const card = byId(buildFindings(view, null), "consent-comparison");
  assert.equal(card.level, "info");
  assert.match(card.title, /choice was attempted, but not verified/);
  assert.match(card.lead, /no registered consent state was verified/);
  assert.match(card.detail, /do not support an accept-versus-reject outcome/);
});

test("a contradicted registered state is disclosed as a warning, never an outcome", () => {
  const view = viewFromV2(makeConsentInterventionReportV2R2(), 2);
  const variant = view.runs.find((run) => run.label === "variant");
  if (!variant?.consent) throw new Error("fixture invariant");
  variant.consent.choiceState = "contradicted";

  const card = byId(buildFindings(view, null), "consent-comparison");
  assert.equal(card.level, "warn");
  assert.equal(card.methodology, undefined);
  assert.match(card.title, /registered consent state contradicted/);
  assert.match(card.lead, /contradicted the Reject all click/);
  assert.match(card.detail, /do not support an accept-versus-reject outcome/);

  const bottomLine = byId(buildFindings(view, null), "bottom-line");
  assert.equal(bottomLine.level, "warn");
  assert.equal(bottomLine.title, "Bottom line: this visit has signals worth checking");
});

test("a no-click contradiction is non-calm evidence with explicit no-dispatch copy", () => {
  const view = viewFromV2(makeConsentInterventionReportV2R2(), 2);
  const variant = view.runs.find((run) => run.label === "variant");
  if (!variant?.consent) throw new Error("fixture invariant");
  variant.consent.controlActivated = false;
  variant.consent.choiceState = "contradicted";

  const findings = buildFindings(view, null);
  const card = byId(findings, "consent-comparison");
  assert.equal(card.level, "warn");
  assert.equal(card.methodology, undefined);
  assert.match(card.title, /requested choice/);
  assert.match(card.lead, /did not activate that control/);
  assert.doesNotMatch(`${card.title} ${card.lead}`, /dispatched choice|contradicted the Reject all click/);
  assert.notEqual(card.lead, "");
  assert.match(card.evidence, /no activated choice/);

  const bottomLine = byId(findings, "bottom-line");
  assert.equal(bottomLine.level, "warn");
  assert.doesNotMatch(bottomLine.title, /few review signals/);
});

test("a consent comparison with no clickable banner claims nothing", () => {
  const acceptRun = {
    ...makeResult({ firstPartyDomain: "shop.example", thirdPartyRequests: 10 }),
    consentInteraction: { mode: "accept-all" as const, clicked: false }
  };
  const rejectRun = {
    ...makeResult({ firstPartyDomain: "shop.example", thirdPartyRequests: 9 }),
    consentInteraction: { mode: "reject-all" as const, clicked: false }
  };

  const report = consentPair(acceptRun, rejectRun);
  const card = byId(buildFindings(viewFromV1Report(report), null), "consent-comparison");

  assert.equal(card.level, "info");
  assert.match(card.title, /No consent control activation was recorded/);
  assert.match(card.lead, /can be shown to reflect the choice it attempted/);
});

test("reader copy never asserts the pre-consent state from an unrecorded activation", () => {
  // `clicked: false` records that no control activation was OBSERVED. The
  // producer also writes it for a click that was dispatched and never visibly
  // responded, whose own warning says the visit's requests, cookies and
  // storage may include traffic from after that click. The v1 wire cannot tell
  // the two apart, so no reader-derived sentence may claim the visit stayed
  // pre-consent: on that run the claim is exactly false.
  const acceptRun = {
    ...makeResult({ firstPartyDomain: "shop.example", thirdPartyRequests: 21 }),
    consentInteraction: { mode: "accept-all" as const, clicked: false }
  };
  const rejectRun = {
    ...makeResult({ firstPartyDomain: "shop.example", thirdPartyRequests: 19 }),
    consentInteraction: { mode: "reject-all" as const, clicked: false }
  };

  const card = byId(buildFindings(viewFromV1Report(consentPair(acceptRun, rejectRun)), null), "consent-comparison");
  const rendered = `${card.title} ${card.lead} ${card.detail} ${card.evidence}`;
  assert.doesNotMatch(rendered, /pre-consent/i);
  assert.doesNotMatch(rendered, /found no recognizable/i);

  // One arm activated, one not: the un-activated side must hedge the same way.
  const mixed = byId(
    buildFindings(
      viewFromV1Report(
        consentPair({ ...acceptRun, consentInteraction: { mode: "accept-all" as const, clicked: true } }, rejectRun)
      ),
      null
    ),
    "consent-comparison"
  );
  assert.doesNotMatch(`${mixed.title} ${mixed.lead} ${mixed.detail} ${mixed.evidence}`, /pre-consent/i);
});

test("a clean legacy reject attempt stays neutral, and a missing reject control is explicit", () => {
  const acceptRun = {
    ...makeResult({
      firstPartyDomain: "shop.example",
      domains: [makeTrackerDomain("google-analytics.com", 8, "Google", "analytics")],
      thirdPartyRequests: 20
    }),
    consentInteraction: { mode: "accept-all" as const, clicked: true, cmp: "Cookiebot" }
  };
  const cleanRejectRun = {
    ...makeResult({ firstPartyDomain: "shop.example", thirdPartyRequests: 2 }),
    consentInteraction: { mode: "reject-all" as const, clicked: true, cmp: "Cookiebot" }
  };

  const neutralCard = byId(buildFindings(viewFromV1Report(consentPair(acceptRun, cleanRejectRun)), null), "consent-comparison");
  assert.equal(neutralCard.level, "info");
  assert.match(neutralCard.title, /attempted, but not verified/);
  assert.doesNotMatch(neutralCard.title, /had no catalogued trackers/);

  const unclickedRejectRun = {
    ...makeResult({ firstPartyDomain: "shop.example", thirdPartyRequests: 19 }),
    consentInteraction: { mode: "reject-all" as const, clicked: false }
  };
  const partialCard = byId(
    buildFindings(viewFromV1Report(consentPair(acceptRun, unclickedRejectRun)), null),
    "consent-comparison"
  );
  assert.equal(partialCard.level, "info");
  assert.match(partialCard.title, /Only the Accept all control's activation was recorded/);
  assert.match(partialCard.lead, /does not measure the reject all choice/);
});

test("a one-sided consent pair reports activation, not clickability, and admits an unconfirmed dispatch", () => {
  // The producer writes `clicked: false` both for a control it never found and
  // for a click it dispatched on a candidate that never visibly responded (its
  // own run warning says exactly that), and the v1 wire cannot tell the two
  // apart. So the card may not say the control could not be clicked, and its
  // causes may not stop at the banner's design and the scanner's catalog.
  const acceptRun = {
    ...makeResult({ firstPartyDomain: "shop.example", thirdPartyRequests: 20 }),
    consentInteraction: { mode: "accept-all" as const, clicked: true, cmp: "Cookiebot" }
  };
  const unactivatedRejectRun = {
    ...makeResult({ firstPartyDomain: "shop.example", thirdPartyRequests: 18 }),
    consentInteraction: { mode: "reject-all" as const, clicked: false }
  };

  const card = byId(
    buildFindings(viewFromV1Report(consentPair(acceptRun, unactivatedRejectRun)), null),
    "consent-comparison"
  );
  assert.doesNotMatch(`${card.title} ${card.lead} ${card.detail} ${card.evidence}`, /could (?:not )?be clicked/i);
  assert.match(card.title, /Only the Accept all control's activation was recorded/);
  assert.match(card.detail, /no observable reaction/);

  // The mirrored pair (only the reject visit activated a control) reads the
  // same way, so neither direction publishes a clickability claim.
  const unactivatedAcceptRun = {
    ...makeResult({ firstPartyDomain: "shop.example", thirdPartyRequests: 20 }),
    consentInteraction: { mode: "accept-all" as const, clicked: false }
  };
  const rejectRun = {
    ...makeResult({ firstPartyDomain: "shop.example", thirdPartyRequests: 18 }),
    consentInteraction: { mode: "reject-all" as const, clicked: true, cmp: "Cookiebot" }
  };
  const mirrored = byId(
    buildFindings(viewFromV1Report(consentPair(unactivatedAcceptRun, rejectRun)), null),
    "consent-comparison"
  );
  assert.doesNotMatch(
    `${mirrored.title} ${mirrored.lead} ${mirrored.detail} ${mirrored.evidence}`,
    /could (?:not )?be clicked/i
  );
  assert.match(mirrored.title, /Only the Reject all control's activation was recorded/);
});

test("a both-arms-unactivated pair names the unconfirmed dispatch alongside the region and catalog causes", () => {
  // Both arms carry the same `clicked: false` record the one-sided branch
  // hedges: it also covers a click the scanner dispatched on a candidate that
  // never visibly responded. A causal enumeration that stops at region gating
  // and catalog coverage states as fact that no click was dispatched, which
  // this pair of visits did not establish.
  const acceptRun = {
    ...makeResult({ firstPartyDomain: "shop.example", thirdPartyRequests: 21 }),
    consentInteraction: { mode: "accept-all" as const, clicked: false }
  };
  const rejectRun = {
    ...makeResult({ firstPartyDomain: "shop.example", thirdPartyRequests: 19 }),
    consentInteraction: { mode: "reject-all" as const, clicked: false }
  };
  const unconfirmedDispatch =
    /a click may have been dispatched on a candidate that showed no observable reaction within the scanner's confirmation window/;

  const card = byId(buildFindings(viewFromV1Report(consentPair(acceptRun, rejectRun)), null), "consent-comparison");
  assert.match(card.title, /No consent control activation was recorded/);
  assert.match(card.detail, unconfirmedDispatch);

  // The same sentence, in the same vocabulary, as the one-sided branch: the
  // two enumerations describe one wire record and may not drift apart.
  const oneSided = byId(
    buildFindings(
      viewFromV1Report(
        consentPair({ ...acceptRun, consentInteraction: { mode: "accept-all" as const, clicked: true } }, rejectRun)
      ),
      null
    ),
    "consent-comparison"
  );
  assert.match(oneSided.detail, unconfirmedDispatch);
});

test("a clean consent pair earns an ok card only when both registered choices are verified", () => {
  const view = viewFromV2(makeConsentInterventionReportV2R2(), 2);
  const card = byId(buildFindings(view, null), "consent-comparison");
  assert.equal(card.level, "ok");
  assert.match(card.title, /clicked Reject all had no catalogued trackers/);
});

test("the pre-consent CMP card is suppressed on consent-mode runs", () => {
  const observed = makeResult({
    domains: [
      makeTrackerDomain("cdn.cookielaw.org", 2, "OneTrust", "consent management"),
      makeTrackerDomain("google-analytics.com", 5, "Google", "analytics")
    ],
    thirdPartyRequests: 7
  });
  const observedIds = buildFindings(viewFromV1Report(observed), null).map((finding) => finding.id);
  assert.ok(observedIds.includes("consent-banner"), "observe-mode runs keep the pre-consent card");

  const consentRun = {
    ...observed,
    conditions: { ...observed.conditions, consentMode: "accept-all" as const }
  };
  const consentIds = buildFindings(viewFromV1Report(consentRun), null).map((finding) => finding.id);
  assert.equal(consentIds.includes("consent-banner"), false, "post-click runs must not claim the pre-consent state");
});

test("confirmed keystroke exfiltration surfaces a loud finding and drives the bottom line", () => {
  const result = makeResult({
    fingerprintDetections: [
      {
        kind: "keystroke-exfiltration",
        heuristic: "input-sentinel-exfiltration-v1",
        count: 1,
        evidence: { recipients: ["collect.example"], encodings: ["sha256", "plain"], fieldsTyped: 2, fieldTypes: ["email", "password"] }
      }
    ]
  });

  const findings = buildFindings(viewFromV1Report(result), null);
  const card = byId(findings, "keystroke-exfiltration");
  assert.equal(card.level, "loud");
  assert.equal(card.icon, "keyboard");
  assert.match(card.title, /hashed form of synthetic input appeared in requests to 1 cross-site domain before submission/);
  assert.match(card.lead, /collect\.example/);
  assert.match(card.detail, /does not establish whether transmission happened during typing, blur, or unload/);
  assert.doesNotMatch(card.detail, /known identity/);
  // A loud signal forces the bottom line loud, and bottom line still leads.
  assert.equal(findings[0].id, "bottom-line");
  assert.equal(byId(findings, "bottom-line").level, "loud");
});

test("keystroke leak severity escalates on one-way hashing, not reversible encodings", () => {
  // Plain-text leak = functional type-ahead/autocomplete → calmer "warn".
  const plain = makeResult({ fingerprintDetections: [makeKeystrokeDetection(["plain"])] });
  const plainCard = byId(buildFindings(viewFromV1Report(plain), null), "keystroke-exfiltration");
  assert.equal(plainCard.level, "warn");
  assert.match(plainCard.title, /Synthetic form input appeared in requests to/);

  // Reversible base64/hex is common in legitimate APIs, so it stays "warn", not an alarm.
  const reversible = makeResult({ fingerprintDetections: [makeKeystrokeDetection(["base64"])] });
  const reversibleCard = byId(buildFindings(viewFromV1Report(reversible), null), "keystroke-exfiltration");
  assert.equal(reversibleCard.level, "warn");
  assert.match(reversibleCard.title, /Synthetic form input appeared in requests to/);

  // A one-way hash cannot drive a type-ahead, so it reads as deliberate capture → "loud".
  const hashed = makeResult({ fingerprintDetections: [makeKeystrokeDetection(["sha256"])] });
  const hashedCard = byId(buildFindings(viewFromV1Report(hashed), null), "keystroke-exfiltration");
  assert.equal(hashedCard.level, "loud");
  assert.match(hashedCard.title, /hashed form of synthetic input appeared in requests to/);
});

test("surfaces CNAME-cloaked trackers as their own finding, and omits it when there are none", () => {
  const base = makeResult({ thirdPartyDomains: 2, thirdPartyRequests: 4 });
  assert.equal(buildFindings(viewFromV1Report(base), null).some((finding) => finding.id === "cname-cloaking"), false);

  const operationalOnly: ScanResult = {
    ...base,
    cnameCloaks: [
      {
        host: "errors.shop.example",
        cname: "ingest.sentry.io",
        tracker: {
          domain: "sentry.io",
          entity: "Sentry",
          category: "error monitoring",
          confidence: "curated"
        }
      }
    ]
  };
  assert.equal(
    buildFindings(viewFromV1Report(operationalOnly), null).some(
      (finding) => finding.id === "cname-cloaking"
    ),
    false,
    "historical operational aliases must not be republished as cloaked trackers"
  );

  const cloaked: ScanResult = {
    ...base,
    cnameCloaks: [
      {
        host: "metrics.shop.example",
        cname: "shop.eulerian.net",
        tracker: { domain: "eulerian.net", entity: "Eulerian", category: "advertising", confidence: "curated" }
      },
      {
        host: "errors.shop.example",
        cname: "ingest.sentry.io",
        tracker: {
          domain: "sentry.io",
          entity: "Sentry",
          category: "error monitoring",
          confidence: "curated"
        }
      }
    ]
  };
  const cloakedFindings = buildFindings(viewFromV1Report(cloaked), null);
  const card = byId(cloakedFindings, "cname-cloaking");
  assert.equal(card.level, "warn");
  assert.equal(card.title, "1 first-party DNS alias matched tracking checks");
  assert.match(card.lead, /Eulerian/);
  assert.match(card.evidence, /metrics\.shop\.example → shop\.eulerian\.net/);
  assert.doesNotMatch(`${card.title} ${card.lead} ${card.evidence}`, /Sentry|errors\.shop\.example/);

  const services = byId(cloakedFindings, "third-party-services");
  assert.equal(services.title, "Tracking services were identified behind first-party aliases");
  assert.match(`${services.lead} ${services.evidence}`, /Eulerian/);
  assert.doesNotMatch(
    `${services.title} ${services.lead} ${services.detail}`,
    /without being classified as tracking services/
  );
});

test("surfaces pre-consent tracking when a consent-management platform is present", () => {
  const cmpDomain: DomainSummary = {
    domain: "cdn.cookielaw.org",
    requests: 2,
    thirdParty: true,
    tracker: null,
    statuses: [200],
    resourceTypes: ["script"]
  };
  const withCmp = makeResult({
    domains: [cmpDomain, makeTrackerDomain("google-analytics.com", 5, "Google", "analytics")],
    thirdPartyRequests: 7,
    thirdPartyDomains: 2
  });
  const card = byId(buildFindings(viewFromV1Report(withCmp), null), "consent-banner");
  assert.equal(card.level, "warn");
  assert.match(card.title, /requests to tracking-service entities appeared before any choice/);
  assert.match(card.lead, /OneTrust/);
  assert.match(card.lead, /before the scanner made any consent choice/);
  assert.match(card.detail, /records requests made before the scanner made a consent choice/);
  assert.match(card.detail, /does not determine whether any request required consent/);
  assert.match(card.detail, /whether the site's behavior complied with applicable law/);
  const imported = structuredClone(withCmp);
  imported.conditions.automation = "brave-pagegraph";
  const observed = byId(buildFindings(viewFromV1Report(imported), null), "consent-banner");
  assert.equal(observed.level, "info");
  assert.match(observed.lead, /OneTrust.*does not record whether a consent choice/);
  assert.doesNotMatch(JSON.stringify(observed), /before any choice|before the scanner|never click|before consent/);
  assert.doesNotMatch(card.detail, /not permitted under GDPR\/ePrivacy/);

  const cmpOnly = makeResult({
    domains: [cmpDomain],
    thirdPartyRequests: 2,
    thirdPartyDomains: 1
  });
  const informational = byId(buildFindings(viewFromV1Report(cmpOnly), null), "consent-banner");
  assert.equal(informational.level, "info");
  assert.equal(informational.title, "A consent management platform answered");
  assert.match(informational.lead, /before the scanner made any consent choice/);
  assert.match(informational.lead, /Tracker-service observations are reported separately/);
  assert.doesNotMatch(informational.lead, /no request to a catalogued tracking-related service was recorded/);

  const noCmp = makeResult({
    domains: [makeTrackerDomain("google-analytics.com", 5, "Google", "analytics")],
    thirdPartyRequests: 5,
    thirdPartyDomains: 1
  });
  assert.equal(buildFindings(viewFromV1Report(noCmp), null).some((finding) => finding.id === "consent-banner"), false);
});

test("a shared IAB TCF endpoint is described as a framework endpoint, not as the platform that ran", () => {
  // consensu.org is the framework's shared endpoint, served for many
  // registered platforms, so the request identifies the standard and leaves
  // the platform that ran unnamed. Printing the acronym where a vendor name
  // goes publishes an identification this scan does not have.
  const frameworkDomain: DomainSummary = {
    domain: "mysite.mgr.consensu.org",
    requests: 2,
    thirdParty: true,
    tracker: null,
    statuses: [200],
    resourceTypes: ["script"]
  };
  const card = byId(
    buildFindings(
      viewFromV1Report(makeResult({ domains: [frameworkDomain], thirdPartyRequests: 2, thirdPartyDomains: 1 })),
      null
    ),
    "consent-banner"
  );
  assert.equal(card.title, "A shared consent framework endpoint answered");
  assert.doesNotMatch(card.lead, /IAB TCF, a consent management platform/);
  assert.match(card.lead, /shared by many consent management platforms/);
  assert.match(card.lead, /could not name the platform that served it/);
  assert.match(card.evidence, /Consent framework endpoint detected via a request to mysite\.mgr\.consensu\.org/);

  // A dedicated vendor host still names the vendor outright.
  const vendorCard = byId(
    buildFindings(
      viewFromV1Report(
        makeResult({
          domains: [
            {
              domain: "cdn.cookielaw.org",
              requests: 2,
              thirdParty: true,
              tracker: null,
              statuses: [200],
              resourceTypes: ["script"]
            }
          ],
          thirdPartyRequests: 2,
          thirdPartyDomains: 1
        })
      ),
      null
    ),
    "consent-banner"
  );
  assert.equal(vendorCard.title, "A consent management platform answered");
  assert.match(vendorCard.lead, /OneTrust, a consent management platform/);
});

function makeKeystrokeDetection(encodings: string[]): FingerprintDetectionSummary {
  return {
    kind: "keystroke-exfiltration",
    heuristic: "input-sentinel-exfiltration-v1",
    count: 1,
    evidence: { recipients: ["geocode.arcgis.com"], encodings, fieldsTyped: 2, fieldTypes: ["search"] }
  };
}

/** The note every percentile scope ends with (lib/report-findings.ts). */
const PERCENTILE_INCOMPLETE_VISITS_NOTE =
  " Visits with capped or incomplete request evidence are left out of each mark. They tend to be the heaviest pages, so a mark can sit lower than the cohort's true mark.";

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

test("an ineligible comparison replaces the story card with the disqualifying facts", () => {
  const cappedBaseline = makeResult({
    firstPartyDomain: "heavy.example",
    domains: [makeTrackerDomain("ads.example", 60, "AdCo", "advertising")],
    totalRequests: 1000,
    thirdPartyRequests: 60
  });
  const variant = makeResult({ firstPartyDomain: "heavy.example", totalRequests: 45, thirdPartyRequests: 5 });

  const shieldsFindings = buildFindings(viewFromV1Report(shieldsPair(cappedBaseline, variant)), null);
  const shieldsCard = byId(shieldsFindings, "shields-comparison");
  assert.match(shieldsCard.title, /not conclusive/);
  assert.match(shieldsCard.lead, /recording cap/);
  assert.doesNotMatch(shieldsCard.lead, /fewer third-party/);

  const acceptRun = {
    ...makeResult({ firstPartyDomain: "shop.example", thirdPartyRequests: 30 }),
    consentInteraction: { mode: "accept-all" as const, clicked: true, cmp: "OneTrust" }
  };
  const failedRejectRun = {
    ...makeResult({ firstPartyDomain: "shop.example", thirdPartyRequests: 0, status: 503 }),
    consentInteraction: { mode: "reject-all" as const, clicked: true, cmp: "OneTrust" }
  };
  const consentCard = byId(
    buildFindings(viewFromV1Report(consentPair(acceptRun, failedRejectRun)), null),
    "consent-comparison"
  );
  assert.match(consentCard.title, /not conclusive/);
  assert.match(consentCard.lead, /HTTP 503/);

  const gpcCard = byId(
    buildFindings(viewFromV1Report(gpcPair(makeResult({ firstPartyDomain: "a.example" }), makeResult({ firstPartyDomain: "b.example" }))), null),
    "gpc-comparison"
  );
  assert.match(gpcCard.title, /not conclusive/);
  assert.match(gpcCard.lead, /different sites/);
});

test("an eligible GPC pair gets a card, signed and never attributed to the signal", () => {
  const baseline = makeResult({
    firstPartyDomain: "shop.example",
    domains: [
      makeTrackerDomain("ads.example", 30, "AdCo", "advertising"),
      makeTrackerDomain("pixels.example", 10, "PixelCo", "advertising")
    ],
    totalRequests: 100,
    thirdPartyRequests: 40,
    thirdPartyDomains: 8
  });
  const variant = makeResult({
    firstPartyDomain: "shop.example",
    domains: [makeTrackerDomain("ads.example", 8, "AdCo", "advertising")],
    totalRequests: 40,
    thirdPartyRequests: 10,
    thirdPartyDomains: 3
  });

  // The headline already speaks for this pair; without a card the findings
  // board narrated only the baseline arm.
  const card = byId(buildFindings(viewFromV1Report(gpcPair(baseline, variant)), null), "gpc-comparison");
  assert.equal(card.level, "ok");
  assert.match(card.title, /Lower values observed across comparable metrics in the visit with a privacy signal/);
  assert.match(card.lead, /30 fewer third-party requests/);
  assert.match(card.detail, /not proof the site received or honored the signal/);
  assert.doesNotMatch(`${card.title} ${card.lead} ${card.detail}`, /honors|respects|complied|obeyed/i);
  assert.doesNotMatch(card.title, /not conclusive/);

  // A GPC card's `direction` is computed over every comparable family, so the
  // headline noun may not name one of them. Here the request counts are held
  // equal and only third-party cookies move; the card must not publish that as
  // a change in off-site requests.
  const heldRequests = {
    firstPartyDomain: "shop.example",
    domains: [makeTrackerDomain("ads.example", 30, "AdCo", "advertising")],
    totalRequests: 100,
    thirdPartyRequests: 40,
    thirdPartyDomains: 8
  };
  const cookiesOnly = byId(
    buildFindings(
      viewFromV1Report(gpcPair(makeResult({ ...heldRequests, thirdPartyCookies: 5 }), makeResult(heldRequests))),
      null
    ),
    "gpc-comparison"
  );
  assert.match(cookiesOnly.lead, /fewer third-party cookies/);
  assert.doesNotMatch(cookiesOnly.title, /off-site request|off-site activity/i);
  assert.match(cookiesOnly.title, /Lower values observed across comparable metrics/);

  // Mixed directions must never collapse into a reduction story.
  const mixed = makeResult({
    firstPartyDomain: "shop.example",
    domains: [makeTrackerDomain("ads.example", 30, "AdCo", "advertising")],
    totalRequests: 120,
    thirdPartyRequests: 48,
    thirdPartyDomains: 9
  });
  const mixedCard = byId(buildFindings(viewFromV1Report(gpcPair(baseline, mixed)), null), "gpc-comparison");
  assert.equal(mixedCard.level, "info");
  assert.match(mixedCard.title, /Mixed changes observed/);
  assert.match(mixedCard.lead, /8 more third-party requests/);
  assert.match(mixedCard.lead, /10 fewer tracking-related service requests/);
});

test("comparison cards never turn operational-only catalog deltas into tracking changes", () => {
  const baseline = makeResult({
    firstPartyDomain: "app.example",
    domains: [makeTrackerDomain("sentry.io", 4, "Sentry", "error monitoring")],
    totalRequests: 10,
    thirdPartyRequests: 4,
    thirdPartyDomains: 1
  });
  const variant = makeResult({
    firstPartyDomain: "app.example",
    domains: [
      {
        domain: "asset.example",
        requests: 4,
        thirdParty: true,
        tracker: null,
        statuses: [200],
        resourceTypes: ["script"]
      }
    ],
    totalRequests: 10,
    thirdPartyRequests: 4,
    thirdPartyDomains: 1
  });

  for (const [id, report] of [
    ["gpc-comparison", gpcPair(structuredClone(baseline), structuredClone(variant))],
    ["shields-comparison", shieldsPair(structuredClone(baseline), structuredClone(variant))]
  ] as const) {
    const card = byId(buildFindings(viewFromV1Report(report), null), id);
    assert.match(card.title, /No change observed/);
    assert.doesNotMatch(`${card.title} ${card.lead} ${card.detail}`, /fewer tracking|Sentry/);
    assert.match(card.lead, /tracking-related service requests/);
  }

  const emptyVariant = makeResult({
    firstPartyDomain: "app.example",
    totalRequests: 6,
    thirdPartyRequests: 0,
    thirdPartyDomains: 0
  });
  for (const [id, report] of [
    ["gpc-comparison", gpcPair(structuredClone(baseline), structuredClone(emptyVariant))],
    ["shields-comparison", shieldsPair(structuredClone(baseline), structuredClone(emptyVariant))]
  ] as const) {
    const card = byId(buildFindings(viewFromV1Report(report), null), id);
    assert.match(card.title, /Lower values observed across comparable metrics/);
    assert.match(card.lead, /4 fewer third-party requests/);
    assert.doesNotMatch(`${card.title} ${card.lead} ${card.detail}`, /tracking signals|Sentry/);
  }
});

test("request capture loss replaces the GPC finding with a non-comparative methodology card", () => {
  const captureLossCases = [
    { warning: GPC_WORKER_CAPTURE_LOSS_WARNING, reason: /GPC Worker capture loss/ },
    { warning: INVALID_UPSTREAM_RESPONSE_WARNING, reason: /rejected invalid upstream responses/ },
    {
      warning: "The scan stopped opening additional proxy requests after reaching its connection and target safety budget.",
      reason: /proxy connection and target safety budget/
    }
  ];

  for (const { warning, reason } of captureLossCases) {
    const baseline = makeResult({
      firstPartyDomain: "shop.example",
      domains: [makeTrackerDomain("ads.example", 100, "AdCo", "advertising")],
      thirdPartyRequests: 100,
      thirdPartyDomains: 10
    });
    const incompleteVariant = makeResult({ firstPartyDomain: "shop.example", thirdPartyRequests: 0, thirdPartyDomains: 0 });
    incompleteVariant.warnings = [warning];

    const card = byId(buildFindings(viewFromV1Report(gpcPair(baseline, incompleteVariant)), null), "gpc-comparison");
    assert.equal(card.methodology, true, warning);
    assert.match(card.title, /not conclusive/, warning);
    assert.match(card.lead, reason, warning);
    assert.doesNotMatch(card.lead, /fewer|lower|more|versus|changed/, warning);
    assert.match(card.detail, /diff between them supports no claim/, warning);
  }
});

test("listener-coverage cards are restricted to cross-site origins", () => {
  const sameSiteDomain: DomainSummary = {
    domain: "verified.shop.example",
    requests: 3,
    thirdParty: false,
    tracker: null,
    statuses: [200],
    resourceTypes: ["script"]
  };

  // Solely same-party origins: no monitoring card at all.
  const samePartyOnly = makeResult({
    firstPartyDomain: "www.shop.example",
    domains: [sameSiteDomain],
    fingerprintDetections: [makeListenerDetection("input-monitoring", ["https://verified.shop.example"])]
  });
  const suppressedIds = buildFindings(viewFromV1Report(samePartyOnly), null).map((finding) => finding.id);
  assert.equal(suppressedIds.includes("session-recording-input-monitoring"), false);

  // Mixed origins: the card names only the cross-site one.
  const mixed = makeResult({
    firstPartyDomain: "www.shop.example",
    domains: [sameSiteDomain],
    fingerprintDetections: [
      makeListenerDetection("input-monitoring", ["https://recorder.example.net", "https://verified.shop.example"])
    ]
  });
  const mixedCard = byId(buildFindings(viewFromV1Report(mixed), null), "session-recording-input-monitoring");
  assert.match(mixedCard.evidence, /recorder\.example\.net/);
  assert.doesNotMatch(mixedCard.evidence, /verified\.shop\.example/);
  // The probe reports ONE call total across every origin it attributed and no
  // per-origin breakdown, so a narrowed origin list cannot carry the whole
  // count as if the retained names made every call.
  assert.match(mixedCard.evidence, /attributed across/);
  assert.match(mixedCard.evidence, /same-site origins the probe could not separate/);
  assert.doesNotMatch(mixedCard.evidence, /4 third-party input listeners from/);

  // Nothing was filtered, so the chain attribution stands unqualified. It is
  // still a chain claim, never "listeners from" the named origin: the wire
  // does not say which script registered.
  const crossSiteOnly = makeResult({
    firstPartyDomain: "www.shop.example",
    domains: [sameSiteDomain],
    fingerprintDetections: [makeListenerDetection("input-monitoring", ["https://recorder.example.net"])]
  });
  const cleanCard = byId(buildFindings(viewFromV1Report(crossSiteOnly), null), "session-recording-input-monitoring");
  assert.match(cleanCard.evidence, /4 input-listener registrations with/);
  assert.match(cleanCard.evidence, /in the registration call chain/);
  assert.doesNotMatch(cleanCard.evidence, /attributed across/);

  const privacyReducedOrigin = makeResult({
    firstPartyDomain: "www.shop.example",
    domains: [sameSiteDomain],
    fingerprintDetections: [makeListenerDetection("input-monitoring", ["https://static.{label}.fbcdn.net/{seg}"])]
  });
  const privacyReducedCard = byId(
    buildFindings(viewFromV1Report(privacyReducedOrigin), null),
    "session-recording-input-monitoring"
  );
  assert.match(privacyReducedCard.evidence, /https:\/\/static\.\*\.fbcdn\.net\/…/);
  assert.doesNotMatch(privacyReducedCard.evidence, /\{label\}|\{seg\}/);
});

test("a chain-attributed listener detection is never published as registered by a third party", () => {
  // False-accusation counterexample. The producer's stack attribution prefers
  // a third-party origin anywhere in the bounded registration call chain, so a
  // FIRST-PARTY script that registers its own listeners through a synchronous
  // third-party helper (a CDN utility that never calls addEventListener)
  // produces exactly this wire evidence. The recorded fact is "a third-party
  // origin appeared in the registration call chain"; the copy must claim that
  // and no more.
  const helperChain = makeResult({
    firstPartyDomain: "www.shop.example",
    fingerprintDetections: [makeListenerDetection("input-monitoring", ["https://cdn.example.net"])]
  });
  const card = byId(buildFindings(viewFromV1Report(helperChain), null), "session-recording-input-monitoring");
  const copy = [card.title, card.lead, card.detail, card.evidence].join(" ");
  // The accusation forms: "script registered listener(s)/broad ...". The
  // detail's caveat legitimately contains "the third-party script registered
  // the listener" inside an explicit negation, so the pattern pins the
  // accusative object, not the words alone.
  assert.doesNotMatch(copy, /(third-party|cross-site) script registered (listeners?\b|broad)/i);
  assert.doesNotMatch(copy, /registered broad third-party/i);
  assert.doesNotMatch(copy, /listeners? from /i);
  // cdn.example.net matches no catalog entry and no reviewed organization, so
  // nothing establishes an outside operator; the copy says so.
  assert.match(card.lead, /call chains that included a script served from another registrable domain/);
  assert.match(card.detail, /does not by itself establish that the cross-site script registered the listener/);
  // Not vacuous: the detection rendered and named the chain origin.
  assert.match(card.evidence, /cdn\.example\.net/);

  const sessionChain = makeResult({
    firstPartyDomain: "www.shop.example",
    fingerprintDetections: [makeListenerDetection("session-recording", ["https://cdn.example.net"])]
  });
  const sessionCard = byId(buildFindings(viewFromV1Report(sessionChain), null), "session-recording-input-monitoring");
  const sessionCopy = [sessionCard.title, sessionCard.lead, sessionCard.detail, sessionCard.evidence].join(" ");
  assert.doesNotMatch(sessionCopy, /(third-party|cross-site) script registered (listeners?\b|broad)/i);
  assert.match(sessionCard.lead, /call chains that included a script served from another registrable domain/);
  assert.match(sessionCard.evidence, /cdn\.example\.net/);
});

test("a listener origin is called a third-party script only when the report attributes it to another operator", () => {
  // github.com serves its own scripts from githubassets.com. The card read
  // "Input-monitoring signal involving a third-party script" over exactly
  // that origin, which told a reader the site's own code was an outside
  // party monitoring input. A different registrable domain establishes no
  // operator by itself (reviewed-ownership.ts says as much); the catalog or
  // reviewed ownership does.
  const ownAssetHost: DomainSummary = {
    domain: "{label}.shopassets.example",
    requests: 3,
    thirdParty: true,
    resourceTypes: ["script"],
    statuses: [200],
    tracker: null,
    blockedByShields: false
  };
  const ownCdn = makeResult({
    firstPartyDomain: "www.shop.example",
    domains: [ownAssetHost],
    fingerprintDetections: [makeListenerDetection("input-monitoring", ["https://{label}.shopassets.example/"])]
  });
  const ownCdnCard = byId(buildFindings(viewFromV1Report(ownCdn), null), "session-recording-input-monitoring");
  assert.equal(ownCdnCard.title, "Input-monitoring signal involving a script from another domain");
  assert.doesNotMatch(ownCdnCard.title, /third-party/);
  assert.doesNotMatch(ownCdnCard.lead, /third-party script/);
  assert.match(
    ownCdnCard.lead,
    /a script served from another registrable domain\. This scan did not establish the operator of that script\.$/
  );
  assert.match(ownCdnCard.evidence, /shopassets\.example/);

  // The same origin with a catalog match on its requests is attributed to a
  // named entity, and the card keeps saying third party.
  const catalogued = makeResult({
    firstPartyDomain: "www.shop.example",
    domains: [makeTrackerDomain("{label}.shopassets.example", 3, "ReplayCo", "analytics")],
    fingerprintDetections: [makeListenerDetection("input-monitoring", ["https://{label}.shopassets.example/"])]
  });
  const cataloguedCard = byId(buildFindings(viewFromV1Report(catalogued), null), "session-recording-input-monitoring");
  assert.equal(cataloguedCard.title, "Input-monitoring signal involving a third-party script");
  assert.match(cataloguedCard.lead, /call chains that included a third-party script\./);

  // Reviewed ownership placing the origin under a different reviewed
  // organization than the subject also attributes it.
  const reviewedOther = makeResult({
    firstPartyDomain: "www.x.com",
    fingerprintDetections: [makeListenerDetection("session-recording", ["https://www.gstatic.com/"])]
  });
  const reviewedCard = byId(buildFindings(viewFromV1Report(reviewedOther), null), "session-recording-input-monitoring");
  assert.equal(reviewedCard.title, "Interaction-monitoring signal involving a third-party script");

  // And reviewed ownership folding a catalogued origin back into the
  // subject's own organization withholds the label.
  const sameOrganization = makeResult({
    firstPartyDomain: "www.youtube.com",
    domains: [makeTrackerDomain("www.gstatic.com", 3, "Google", "analytics")],
    fingerprintDetections: [makeListenerDetection("session-recording", ["https://www.gstatic.com/"])]
  });
  const sameOrganizationCard = byId(
    buildFindings(viewFromV1Report(sameOrganization), null),
    "session-recording-input-monitoring"
  );
  assert.equal(sameOrganizationCard.title, "Interaction-monitoring signal involving a script from another domain");
});

test("the session-recording lead names only the event categories the detection recorded", () => {
  // The producing gate accepts any five of a sixteen-event vocabulary, so a
  // card that enumerates categories has to read this detection's own event
  // types: this one registered no scroll listener and no input listener.
  const sessionDetection = (eventTypes: string[]): FingerprintDetectionSummary => ({
    kind: "session-recording",
    heuristic: "interaction-listener-coverage-v1",
    count: 1,
    evidence: {
      eventTypes,
      listenerTargets: ["document", "window"],
      thirdPartyOrigins: ["https://recorder.example.net"],
      totalListenerCalls: 9
    }
  });
  const leadFor = (eventTypes: string[]): string =>
    byId(
      buildFindings(
        viewFromV1Report(
          makeResult({ firstPartyDomain: "www.shop.example", fingerprintDetections: [sessionDetection(eventTypes)] })
        ),
        null
      ),
      "session-recording-input-monitoring"
    ).lead;

  const pointerLead = leadFor(["click", "keydown", "mousedown", "touchstart", "visibilitychange"]);
  assert.doesNotMatch(pointerLead, /scroll/i);
  assert.doesNotMatch(pointerLead, /\binput\b/i);
  assert.match(pointerLead, /mouse/);
  assert.match(pointerLead, /touch/);
  assert.match(pointerLead, /click/);
  assert.match(pointerLead, /keyboard/);
  assert.match(pointerLead, /visibility/);

  // The categories that WERE recorded still get named.
  const scrollLead = leadFor(["mousemove", "scroll", "input", "wheel", "selectionchange"]);
  assert.match(scrollLead, /scroll/);
  assert.match(scrollLead, /\binput\b/);
  assert.match(scrollLead, /wheel/);
  assert.match(scrollLead, /selection/);
  assert.doesNotMatch(scrollLead, /visibility|touch|keyboard/i);

  // An event set the category map does not cover names no category at all
  // rather than falling back to a list the visit did not support.
  const unmappedLead = leadFor(["gotpointercapture", "auxclick", "dblclick", "drag", "focusin"]);
  assert.match(unmappedLead, /[Bb]road interaction listener coverage/);
  assert.doesNotMatch(unmappedLead, /scroll|visibility|keyboard/i);
});

function makeListenerDetection(
  kind: "session-recording" | "input-monitoring",
  thirdPartyOrigins: string[]
): FingerprintDetectionSummary {
  if (kind === "session-recording") {
    return {
      kind,
      heuristic: "interaction-listener-coverage-v1",
      count: 1,
      evidence: { eventTypes: ["mousemove", "scroll", "click"], listenerTargets: ["document", "window"], thirdPartyOrigins, totalListenerCalls: 9 }
    };
  }
  return {
    kind,
    heuristic: "input-listener-coverage-v1",
    count: 1,
    evidence: { eventTypes: ["input", "keydown"], listenerTargets: ["input"], thirdPartyOrigins, totalListenerCalls: 4 }
  };
}

function makeSessionRecordingDetection(): FingerprintDetectionSummary {
  return {
    kind: "session-recording",
    heuristic: "interaction-listener-coverage-v1",
    count: 1,
    evidence: {
      eventTypes: ["mousemove", "scroll", "click"],
      listenerTargets: ["document", "window"],
      thirdPartyOrigins: ["hotjar.com"],
      totalListenerCalls: 9
    }
  };
}

type ResultOverrides = {
  firstPartyDomain?: string;
  domains?: DomainSummary[];
  totalRequests?: number;
  thirdPartyRequests?: number;
  thirdPartyDomains?: number;
  thirdPartyCookies?: number;
  fingerprintEvents?: number;
  fingerprintDetections?: FingerprintDetectionSummary[];
  status?: number | null;
};

test("a policy read recorded at the site root presents the cross-check as not established", () => {
  // The probe accepts whatever same-party document the policy link lands on.
  // Three committed bing.com reports store the homepage as the policy, and the
  // board published "Tracking companies the privacy policy does not appear to
  // name" over homepage text. The corrections ledger pins all three, so
  // retention keeps them published.
  for (const id of [
    "20260727-165807d3cf2e22605703bb1af992f9d5",
    "20260817-08181f13ccd09a2584f7728e41496995",
    "20260824-7d6e9ff3be8b064709266d73a9518b4d"
  ]) {
    const view = ledgerPinnedReportView(id);
    // Pin the wire shape, so the omission branch is really the one bypassed.
    assert.ok((displayRunView(view).evidence.privacyPolicy?.unmentionedEntities.length ?? 0) > 0, id);
    for (const arm of ["baseline", "variant"] as const) {
      const run = view.runs.find((candidate) => candidate.label === arm);
      const policy = run?.evidence.privacyPolicy;
      if (!policy) assert.fail(`${id} ${arm} carries no policy summary`);
      assert.equal(policy.url, "https://www.bing.com/");
      const card = byId(buildFindings(view, null, undefined, arm), "privacy-policy");
      assert.equal(card.title, "Privacy-policy cross-check not established", `${id} ${arm}`);
      assert.equal(card.methodology, true);
      assert.equal(card.level, "info");
      assert.equal(card.claim?.mode, "unavailable");
      assert.match(card.lead, /recorded as the privacy policy is a homepage \(the root of its site\), not a policy document/);
      for (const entity of policy.unmentionedEntities) {
        assert.equal(`${card.lead} ${card.detail} ${card.evidence}`.includes(entity), false, entity);
      }
      assert.doesNotMatch(card.evidence, /^Policy at /);
      assert.equal(card.evidence, "Page recorded as the policy: https://www.bing.com/ (the site root); no policy text compared.");
      // The run's frozen scanner disclosure calls this URL the privacy policy.
      assert.match(card.detail, /The measurement note that the privacy policy was read refers to this homepage text\./);
    }
  }

  // Redacted and ordinary policy paths keep their recorded cross-check. Both
  // read frozen copies, since retention will prune the published originals.
  // The card shows a hidden path segment as an ellipsis.
  for (const [id, url, shown] of [
    ["20260702-037b2fee08bbbab57b9367afd51e7a84", "https://www.eharmony.com/{seg}", "https://www.eharmony.com/…"],
    ["20260702-01ec5d5bf8e198ade542e392ea70146d", "https://www.nasa.gov/privacy", "https://www.nasa.gov/privacy"]
  ] as const) {
    const view = frozenReportView(id);
    assert.equal(displayRunView(view).evidence.privacyPolicy?.url, url);
    const card = byId(buildFindings(view, null), "privacy-policy");
    assert.equal(card.title, "Tracking companies the privacy policy does not appear to name", id);
    assert.equal(card.methodology, undefined);
    assert.equal(card.claim?.mode, "presence");
    assert.ok(card.evidence.startsWith(`Policy at ${shown}; `), card.evidence);
  }
});

test("a root-path policy read neither reassures nor raises the bottom line", () => {
  // The existing "check unavailable" shape: a methodology card that does not
  // move the bottom line and leaves the claim gate (and so calm) as it was.
  const withPolicy = (url: string) => {
    const result = makeResult({ firstPartyDomain: "quiet.example" });
    // Every optional detector field recorded, so the visit can read as calm.
    result.pixelEvents = [];
    result.cnameCloaks = [];
    result.privacyPolicy = {
      url,
      claims: [{ kind: "no-third-party-cookies", quote: "We do not use third-party cookies." }],
      mentionedEntities: [],
      unmentionedEntities: [],
      policyTextLength: 5000
    };
    return viewFromV1Report(result);
  };
  const policyPath = withPolicy("https://quiet.example/privacy");
  const pathCard = byId(buildFindings(policyPath, null), "privacy-policy");
  assert.equal(pathCard.level, "ok");
  assert.match(pathCard.title, /no checked statement contradicted/);

  const root = withPolicy("https://quiet.example/");
  const rootFacts = buildReportFacts(root);
  const rootFindings = buildFindings(root, null, rootFacts);
  const rootCard = byId(rootFindings, "privacy-policy");
  assert.equal(rootCard.title, "Privacy-policy cross-check not established");
  assert.equal(rootCard.methodology, true);
  assert.equal(rootCard.level, "info");
  assert.equal(rootCard.claim?.mode, "unavailable");
  assert.doesNotMatch(`${rootCard.title} ${rootCard.lead}`, /contradicted/);
  assert.equal(byId(rootFindings, "bottom-line").level, byId(buildFindings(policyPath, null), "bottom-line").level);
  assert.equal(rootFacts.display.claims["privacy-policy"].allowed, true);
  assert.equal(buildReportFacts(policyPath).display.calmEligible, true);
  assert.equal(rootFacts.display.calmEligible, true);
  assert.equal(buildReportHeadline(root, rootFacts).semantic.story, "quiet");
});

test("flags a policy contradiction when the policy denies third-party cookies that were observed", () => {
  const result = makeResult({ thirdPartyCookies: 3 });
  result.privacyPolicy = {
    url: "https://example.com/privacy",
    claims: [{ kind: "no-third-party-cookies", quote: "We do not use third-party cookies." }],
    mentionedEntities: [],
    unmentionedEntities: [],
    policyTextLength: 5000
  };

  const card = byId(buildFindings(viewFromV1Report(result), null), "privacy-policy");
  assert.equal(card.level, "warn");
  assert.equal(card.icon, "file-text");
  assert.match(card.lead, /third-party cookies are not used, but 3 third-party cookies/);
  assert.match(card.detail, /"We do not use third-party cookies\."/);
  assert.match(card.detail, /not a legal conclusion/);
});

test("frozen-v1 policy arrays retain actual tracking entities and discard non-tracking role matches", () => {
  const result = makeResult({
    domains: [
      makeTrackerDomain("track.criteo.com", 4, "Criteo", "advertising"),
      makeTrackerDomain("cdn.optimizely.com", 2, "Optimizely", "experimentation"),
      makeTrackerDomain("sdk.iad-01.braze.com", 2, "Braze", "customer engagement")
    ],
    thirdPartyDomains: 3
  });
  result.privacyPolicy = {
    url: "https://example.com/privacy",
    claims: [],
    mentionedEntities: ["Google"],
    unmentionedEntities: ["Criteo", "Optimizely", "Braze"],
    policyTextLength: 5000
  };

  const card = byId(buildFindings(viewFromV1Report(result), null), "privacy-policy");
  assert.equal(card.level, "info");
  // Scoped to what the matcher can prove: the stored list is alias-bounded and
  // the policy text is not retained, so an absolute "never names" cannot be
  // re-verified for any committed report.
  assert.match(card.title, /does not appear to name/);
  assert.match(card.lead, /Criteo was sent requests during this visit\. However, the policy text matched none of the names this scan knows that company by/);
  assert.doesNotMatch(`${card.lead} ${card.detail}`, /Optimizely|Braze|Google/);
  assert.match(card.detail, /not automatically a violation/);
  assert.match(card.evidence, /0 of 1 observed tracking company named in the policy/);
  assert.equal(card.claim?.mode, "presence");
});

test("a policy read that may have stopped at the text cap lists no company as unnamed", () => {
  // The wire keeps no truncation flag, only the read's length. Six CVS
  // reads stored 399,900 to 400,000 characters and listed Google as unnamed
  // although CVS's full policy names it.
  const policyCard = (policyTextLength: number) => {
    const result = makeResult({
      domains: [
        makeTrackerDomain("track.criteo.com", 4, "Criteo", "advertising"),
        makeTrackerDomain("stats.g.doubleclick.net", 3, "Google", "advertising")
      ],
      thirdPartyDomains: 2
    });
    result.privacyPolicy = {
      url: "https://example.com/privacy",
      claims: [],
      mentionedEntities: ["Google"],
      unmentionedEntities: ["Criteo"],
      policyTextLength
    };
    return byId(buildFindings(viewFromV1Report(result), null), "privacy-policy");
  };

  assert.equal(MAX_POLICY_TEXT_CHARS, 400_000);
  for (const length of [400_000, 399_900, 380_000]) {
    const card = policyCard(length);
    assertSentencesAtMost(card, MAX_CARD_SENTENCE_WORDS);
    assert.doesNotMatch(card.title, /does not appear to name/, `${length}`);
    assert.notEqual(card.claim?.mode, "presence", `${length}`);
    assert.doesNotMatch(`${card.lead} ${card.detail}`, /Criteo (was|were) sent requests/, `${length}`);
    assert.match(
      card.evidence,
      /Policy mentions of Criteo are unknown because this read may have stopped at the scanner's 400,000-character limit\./,
      `${length}`
    );
    assert.match(card.evidence, /1 named in the policy, of 1 observed tracking company with a known result/, `${length}: a mention still counts`);
  }

  const complete = policyCard(379_999);
  assert.match(complete.title, /does not appear to name/);
  assert.equal(complete.claim?.mode, "presence");
  assert.doesNotMatch(complete.evidence, /may have stopped/);
});

test("a long policy read from a cross-check that withholds cut reads keeps its omissions", () => {
  // From policy-text-cross-check@12 the scanner withholds a read cut short at
  // the text cap or the node bound, so a stored @12 read is a whole policy
  // page however long it is. The cut rule above stays for earlier
  // cross-checks and for v1 reports, which record no cross-check version.
  const policyCard = (version: string) => {
    const report = makePublicSingleReportV2R2();
    const id = report.run.evidence.requests.length + 1;
    const tracker = findTrackerMatch("track.criteo.com");
    assert.equal(tracker?.entity, "Criteo");
    report.run.evidence.requests.push({
      id, url: "https://track.criteo.com/{seg}", domain: "track.criteo.com", method: "GET", resourceType: "script",
      status: 200, thirdParty: true, tracker, startedAtMs: 20 + id, phaseId: 0
    });
    report.run.evidence.privacyPolicy = {
      url: "https://shop.example.com/privacy",
      claims: [],
      mentionedEntities: [],
      unmentionedEntities: ["Criteo"],
      policyTextLength: 390_000
    };
    report.run.detectors["privacy-policy"] = { version, status: "complete", phaseId: 0 };
    return byId(buildFindings(viewFromV2(report, 2), null), "privacy-policy");
  };

  const whole = policyCard("policy-text-cross-check@12");
  assertSentencesAtMost(whole, MAX_CARD_SENTENCE_WORDS);
  assert.match(whole.title, /does not appear to name/);
  assert.equal(whole.claim?.mode, "presence");
  assert.match(whole.lead, /Criteo was sent requests/);
  assert.doesNotMatch(`${whole.lead} ${whole.evidence}`, /may have stopped/);

  // The same read from @11, which kept a cut read as if it were whole.
  const suspect = policyCard("policy-text-cross-check@11");
  assert.doesNotMatch(suspect.title, /does not appear to name/);
  assert.notEqual(suspect.claim?.mode, "presence");
  assert.match(suspect.evidence, /Policy mentions of Criteo are unknown because this read may have stopped/);
});

test("policy alias misses are unknown per entity until the cross-check version that could name it", () => {
  // @6 re-keyed Amazon and Oracle. @7 added trade names. Through @15 even
  // an exact catalog name could be missed if it spanned multiple text items.
  const hosts: Record<string, string> = {
    "Amazon Ads": "amazon-adsystem.com",
    "Oracle Advertising": "bluekai.com",
    "Twilio Segment": "segment.com",
    "Yahoo Advertising": "adtech.de",
    Equativ: "smartadserver.com",
    Magnite: "magnite.com",
    "Microsoft Clarity": "clarity.ms",
    "The Trade Desk": "adsrvr.org",
    X: "ads-twitter.com"
  };
  // One entity per visit, so each verdict is read from its own card.
  const unknownAt = (version: string): string[] =>
    Object.entries(hosts).filter(([entity, host]) => {
      const report = makePublicSingleReportV2R2();
      const id = report.run.evidence.requests.length + 1;
      const tracker = findTrackerMatch(host);
      assert.equal(tracker?.entity, entity, host);
      report.run.evidence.requests.push({
        id, url: `https://${host}/{seg}`, domain: host, method: "GET", resourceType: "script", status: 200,
        thirdParty: true, tracker, startedAtMs: 20 + id, phaseId: 0
      });
      report.run.evidence.privacyPolicy = {
        url: "https://shop.example.com/privacy",
        claims: [],
        mentionedEntities: [],
        unmentionedEntities: [entity],
        policyTextLength: 5000
      };
      report.run.detectors["privacy-policy"] = { version, status: "complete", phaseId: 0 };
      const card = byId(buildFindings(viewFromV2(report, 2), null), "privacy-policy");
      const unknown = /historical alias matcher was incomplete/.test(card.evidence);
      // Exactly one of the two readings: an unknown mention is never also
      // published as a company the policy does not appear to name.
      assert.equal(card.evidence.includes("0 of 1 observed tracking company named"), !unknown, `${version} ${entity}`);
      return unknown;
    }).map(([entity]) => entity).sort();
  const reKeyed = ["Amazon Ads", "Oracle Advertising"];
  const tradeNamed = ["Equativ", "Magnite", "Microsoft Clarity", "Twilio Segment", "Yahoo Advertising"];
  const spaced = ["Equativ", "Magnite", "Microsoft Clarity", "The Trade Desk", "X", "Yahoo Advertising"];
  const earliest = [...reKeyed, ...tradeNamed, "The Trade Desk", "X"].sort();
  assert.deepEqual(unknownAt("policy-text-cross-check@5"), earliest);
  assert.deepEqual(unknownAt("policy-text-cross-check@6"), [...tradeNamed, "The Trade Desk", "X"].sort());
  for (const revision of [7, 12, 15]) assert.deepEqual(unknownAt("policy-text-cross-check@" + revision), spaced);
  assert.deepEqual(unknownAt("policy-text-cross-check@16"), []);
  assert.deepEqual(unknownAt("pagegraph-import-unsupported@1"), earliest);
});

test("frozen-v1 unclassified services cannot create a tracking-company policy claim", () => {
  const result = makeResult({
    domains: [
      makeTrackerDomain("cdn.optimizely.com", 2, "Optimizely", "experimentation"),
      makeTrackerDomain("sdk.iad-01.braze.com", 2, "Braze", "customer engagement")
    ],
    thirdPartyDomains: 2
  });
  result.privacyPolicy = {
    url: "https://example.com/privacy",
    claims: [],
    mentionedEntities: [],
    unmentionedEntities: ["Optimizely", "Braze"],
    policyTextLength: 5000
  };

  const card = byId(buildFindings(viewFromV1Report(result), null), "privacy-policy");
  assert.equal(card.level, "info");
  assert.match(card.title, /no statement this scan can check/);
  assert.doesNotMatch(`${card.title} ${card.lead} ${card.detail}`, /Optimizely|Braze|does not appear to name/);
  assert.match(card.evidence, /no catalogued tracking companies observed to check against it/);
  assert.equal(card.claim?.mode, "unavailable");
});

test("a clean selling or sharing check requires a recorded pixel detector", () => {
  const result = makeResult({});
  result.privacyPolicy = {
    url: "https://example.com/privacy",
    claims: [{ kind: "no-selling-or-sharing", quote: "We do not sell or share your personal information." }],
    mentionedEntities: [],
    unmentionedEntities: [],
    policyTextLength: 5000
  };

  const limited = byId(buildFindings(viewFromV1Report(result), null), "privacy-policy");
  assert.equal(limited.level, "info");
  assert.equal(limited.claim?.mode, "qualified-absence");
  assert.match(limited.detail, /Pixel evidence was incomplete/);
  result.pixelEvents = [];
  const card = byId(buildFindings(viewFromV1Report(result), null), "privacy-policy");
  assert.equal(card.level, "ok");
  assert.match(card.title, /no checked statement contradicted/);
  assert.match(card.detail, /combined do-not-sell-or-share claims/);
});

test("an uncheckable policy is a report fact and never raises the bottom line", () => {
  // gov.uk: every substantive card was ok and the headline was the calm
  // "showed few catalogued or fingerprint-like signals", yet the bottom line
  // read "this visit has review-worthy signals" -- driven only by this card,
  // whose own lead says it is "a limit of the automated check, not a finding
  // about the site either way".
  const result = makeResult({});
  result.privacyPolicy = {
    url: "https://example.com/privacy",
    claims: [],
    mentionedEntities: [],
    unmentionedEntities: [],
    policyTextLength: 5000
  };

  const findings = buildFindings(viewFromV1Report(result), null);
  const card = byId(findings, "privacy-policy");
  assert.match(card.title, /made no statement this scan can check/);
  assert.equal(card.level, "info");
  assert.equal(card.methodology, true);

  const bottom = byId(findings, "bottom-line");
  assert.equal(bottom.title, "Bottom line: few review signals in this visit");
  assert.equal(bottom.icon, "check");
});

test("a policy card that names an unmentioned tracker stays site evidence", () => {
  // The converse of the guard above: a transparency gap IS about the site, so
  // marking the unavailable branch methodology must not silence this one.
  const result = makeResult({
    domains: [makeTrackerDomain("ads.example", 10, "AdCo", "advertising")],
    thirdPartyRequests: 10,
    thirdPartyDomains: 1
  });
  result.privacyPolicy = {
    url: "https://example.com/privacy",
    claims: [],
    mentionedEntities: [],
    unmentionedEntities: ["AdCo"],
    policyTextLength: 5000
  };

  const card = byId(buildFindings(viewFromV1Report(result), null), "privacy-policy");
  assert.match(card.title, /does not appear to name/);
  assert.equal(card.level, "info");
  assert.notEqual(card.methodology, true);
});

test("historical sell-only or share-only combined claims are not treated as checkable", () => {
  for (const quote of [
    "We do not sell your personal information.",
    "We do not share your personal information.",
    "We do not sell personal data and we do not share it."
  ]) {
    const result = makeResult({});
    result.privacyPolicy = {
      url: "https://example.com/privacy",
      claims: [{ kind: "no-selling-or-sharing", quote }],
      mentionedEntities: [],
      unmentionedEntities: [],
      policyTextLength: 5000
    };

    const card = byId(buildFindings(viewFromV1Report(result), null), "privacy-policy");
    assert.equal(card.level, "info", quote);
    assert.match(card.title, /no statement this scan can check/, quote);
    assert.match(card.evidence, /0 checkable statements matched/, quote);
  }
});

test("a blanket combined no-selling-or-sharing claim uses combined finding wording", () => {
  const result = makeResult({});
  result.pixelEvents = [
    {
      platform: "Meta",
      product: "Meta Pixel",
      events: ["PageView"],
      advancedMatching: ["email"],
      requests: 1
    }
  ];
  result.privacyPolicy = {
    url: "https://example.com/privacy",
    claims: [
      {
        kind: "no-selling-or-sharing",
        quote: "We do not sell or share your personal information."
      }
    ],
    mentionedEntities: ["Meta"],
    unmentionedEntities: [],
    policyTextLength: 5000
  };

  const card = byId(buildFindings(viewFromV1Report(result), null), "privacy-policy");
  assert.equal(card.level, "info");
  assert.match(card.title, /may conflict/);
  assert.match(card.lead, /personal information is not sold or shared/);
});

test("a policy with no checkable statement never reads as a clean comparison", () => {
  // "No checked statement contradicted" is vacuously true when the extractor
  // matched nothing, and rendering it green presents zero checks as a clean
  // result. 83 committed reports took exactly this branch.
  const result = makeResult({});
  result.privacyPolicy = {
    url: "https://example.com/privacy",
    claims: [],
    mentionedEntities: [],
    unmentionedEntities: [],
    policyTextLength: 5000
  };

  const card = byId(buildFindings(viewFromV1Report(result), null), "privacy-policy");
  assert.equal(card.level, "info");
  assert.doesNotMatch(card.title, /no checked statement contradicted/);
  assert.match(card.title, /no statement this scan can check/);
  assert.match(card.lead, /No policy statement was compared against this visit's evidence/);
  assert.match(card.lead, /not a finding about the site either way/);
  // The honest count stays visible alongside the corrected headline.
  assert.match(card.evidence, /0 checkable statements matched/);
});

test("a qualified legacy combined transfer quote is revalidated before it can drive a finding", () => {
  const result = makeResult({});
  result.pixelEvents = [
    {
      platform: "Meta",
      product: "Meta Pixel",
      events: ["PageView"],
      advancedMatching: ["email"],
      requests: 1
    }
  ];
  result.privacyPolicy = {
    url: "https://example.com/privacy",
    claims: [
      {
        kind: "no-selling-or-sharing",
        quote: "We do not knowingly sell or share the personal information of minors under 16 years of age."
      }
    ],
    mentionedEntities: [],
    unmentionedEntities: [],
    policyTextLength: 5000
  };

  const card = byId(buildFindings(viewFromV1Report(result), null), "privacy-policy");
  assert.equal(card.level, "info");
  assert.match(card.title, /no statement this scan can check/);
  assert.doesNotMatch(card.title, /may conflict/);
  assert.match(card.evidence, /0 checkable statements matched/);
});

test("an honored-GPC claim is never contradicted by request counts", () => {
  // Honoring GPC means not selling or sharing data, which request counts
  // cannot observe: a site can honor the signal while loading identical
  // requests. The claim must therefore never surface as a policy conflict.
  const baseline = makeResult({
    domains: [makeTrackerDomain("ads.example.net", 40, "AdCo", "advertising")],
    thirdPartyRequests: 40,
    thirdPartyDomains: 1
  });
  baseline.privacyPolicy = {
    url: "https://example.com/privacy",
    claims: [{ kind: "honors-gpc", quote: "We honor Global Privacy Control signals." }],
    mentionedEntities: [],
    unmentionedEntities: [],
    policyTextLength: 5000
  };
  const variant = makeResult({
    domains: [makeTrackerDomain("ads.example.net", 38, "AdCo", "advertising")],
    thirdPartyRequests: 38,
    thirdPartyDomains: 1
  });
  const report = gpcPair(baseline, variant);

  const card = byId(buildFindings(viewFromV1Report(report), null), "privacy-policy");
  assert.doesNotMatch(card.lead, /Global Privacy Control is honored, but/);
  assert.match(card.detail, /never checked against request counts/);

  // A GPC claim is not merely uncontradicted, it is unchecked. Counting it as
  // a checkable statement published "Privacy policy read; no checked statement
  // contradicted" and "1 checkable statement matched" over zero comparisons,
  // on 8 committed reports. The card must say nothing was checked instead.
  assert.equal(card.level, "info");
  assert.equal(card.methodology, true);
  assert.match(card.title, /it made no statement this scan can check/);
  assert.match(card.evidence, /0 checkable statements matched/);
  assert.match(card.lead, /No policy statement was compared against this visit's evidence/);
});

test("a claim kind the board never compares is never counted as checkable", () => {
  // The reassuring "no checked statement contradicted" branch is only honest
  // while every claim counted as checkable actually gets compared. Rather than
  // trusting that the comparison block and the predicate stay in step, walk
  // every kind in the wire vocabulary: a kind outside
  // COMPARED_POLICY_CLAIM_KINDS must produce the unavailable card, and a kind
  // inside it must produce a real comparison. A newly added kind fails here
  // until someone decides which side it belongs on.
  const ALL_KINDS: PrivacyPolicyClaimKind[] = [
    "no-cookies",
    "no-third-party-cookies",
    "no-selling-or-sharing",
    "honors-gpc"
  ];

  for (const kind of ALL_KINDS) {
    const result = makeResult({
      domains: [makeTrackerDomain("ads.example.net", 40, "AdCo", "advertising")],
      thirdPartyRequests: 40,
      thirdPartyDomains: 1
    });
    result.privacyPolicy = {
      url: "https://example.com/privacy",
      claims: [{ kind, quote: quoteForClaimKind(kind) }],
      // Keep the entity sides empty so the only thing under test is whether
      // the claim itself counted as checkable.
      mentionedEntities: ["AdCo"],
      unmentionedEntities: [],
      policyTextLength: 5000
    };
    const card = byId(
      buildFindings(viewFromV1Report(result), null),
      "privacy-policy"
    );

    if (COMPARED_POLICY_CLAIM_KINDS.includes(kind)) {
      assert.match(
        card.evidence,
        /1 checkable statement matched/,
        `${kind} is compared, so it must count as checkable`
      );
      assert.doesNotMatch(
        card.title,
        /made no statement this scan can check/,
        `${kind} is compared, so the card must not claim nothing was checkable`
      );
    } else {
      assert.match(
        card.evidence,
        /0 checkable statements matched/,
        `${kind} is never compared, so it must not count as checkable`
      );
      assert.match(
        card.title,
        /made no statement this scan can check/,
        `${kind} is never compared, so the card must say so`
      );
    }
  }
});

function quoteForClaimKind(kind: PrivacyPolicyClaimKind): string {
  switch (kind) {
    case "no-cookies":
      return "We do not use cookies.";
    case "no-third-party-cookies":
      return "We do not use third-party cookies.";
    case "no-selling-or-sharing":
      return "We do not sell or share your personal information.";
    case "honors-gpc":
      return "We honor Global Privacy Control signals.";
  }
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
      cookies: overrides.thirdPartyCookies ?? 0,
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
    screenshot: null,
    warnings: []
  };
}

test("a tampered wire diff cannot drive the Shields card; deltas and entity lists derive from the arms", () => {
  const baseline = makeResult({
    firstPartyDomain: "heavy.example",
    domains: [makeTrackerDomain("ads.example", 60, "AdCo", "advertising")],
    totalRequests: 100,
    thirdPartyRequests: 60,
    thirdPartyDomains: 12
  });
  const variant = makeResult({
    firstPartyDomain: "heavy.example",
    totalRequests: 45,
    thirdPartyRequests: 5,
    thirdPartyDomains: 2
  });
  const report = shieldsPair(baseline, variant);
  // An uploaded report can carry any diff block it likes; the card must quote
  // the arms' recorded counts and entities, never the wire's precomputed claim.
  report.diff.thirdPartyRequests = { before: 9, after: 9, delta: 0 };
  report.diff.knownTrackerRequests = { before: 9, after: 9, delta: 0 };
  report.diff.removedEntities = [{ entity: "Forged Co", requests: 999, domains: 9 }];

  const card = byId(buildFindings(viewFromV1Report(report), null), "shields-comparison");
  assert.match(card.lead, /55 fewer third-party requests and 60 fewer tracking-related service requests/);
  assert.match(card.detail, /Services only seen in the unblocked visit: AdCo/);
  assert.doesNotMatch(card.detail, /Forged Co/);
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

test("a third-party cookie count from an incomplete snapshot is stated as the snapshot's, not the visit's", () => {
  // A capped v1 visit censors every family. Its cookie card said "244
  // third-party cookies showed up during the visit." under a chip reading
  // "Snapshot incomplete" on 30 committed reports.
  const capped = makeResult({
    firstPartyDomain: "cookies.example",
    domains: [makeTrackerDomain("ads.example", 60, "AdCo", "advertising")],
    totalRequests: 1000,
    thirdPartyRequests: 60,
    thirdPartyDomains: 1,
    thirdPartyCookies: 7
  });
  const card = byId(buildFindings(viewFromV1Report(capped), null), "third-party-cookies");
  assert.equal(
    card.lead,
    "The retained cookie snapshot holds 7 third-party cookies. That snapshot is incomplete, so the visit's count can differ."
  );
  assert.match(card.evidence, /total in this report's incomplete snapshot\.$/);

  const complete = makeResult({
    firstPartyDomain: "cookies.example",
    domains: [makeTrackerDomain("ads.example", 6, "AdCo", "advertising")],
    thirdPartyRequests: 6,
    thirdPartyDomains: 1,
    thirdPartyCookies: 7
  });
  const completeCard = byId(buildFindings(viewFromV1Report(complete), null), "third-party-cookies");
  assert.equal(completeCard.lead, "7 third-party cookies showed up during the visit.");
  assert.match(completeCard.evidence, /total in this report\.$/);
});

test("an unranked board says why, and calls evidence failed or incomplete only when it is", () => {
  const corpus = makeCorpus(60);
  const complete = (thirdPartyCookies: number) =>
    makeResult({
      firstPartyDomain: "ranked.example",
      domains: [makeTrackerDomain("ads.example", 5, "AdCo", "advertising")],
      thirdPartyRequests: 5,
      thirdPartyDomains: 1,
      thirdPartyCookies
    });
  const FAILED = /This failed or incomplete evidence is not ranked against corpus percentiles/;

  // A GPC pair of two complete visits, board focused on the non-lead visit.
  const gpcView = viewFromV1Report(gpcPair(complete(5), complete(5)));
  const otherVisit = byId(buildFindings(gpcView, corpus, buildReportFacts(gpcView), "variant"), "bottom-line");
  assert.match(otherVisit.detail, /Corpus percentiles rank only this report's lead visit; these cards describe the other visit/);
  assert.doesNotMatch(otherVisit.detail, FAILED);
  // The lead visit of the same pair is ranked, and says so.
  const leadVisit = byId(buildFindings(gpcView, corpus, buildReportFacts(gpcView), "baseline"), "bottom-line");
  assert.match(leadVisit.detail, /severity ranks this visit against percentiles/);

  // A complete single visit that clicked a consent control is outside the population.
  const postChoice = complete(5);
  postChoice.conditions = { ...postChoice.conditions, consentMode: "reject-all" };
  const postChoiceBoard = byId(buildFindings(viewFromV1Report(postChoice), corpus), "bottom-line");
  assert.match(postChoiceBoard.detail, /A visit asked to make a consent choice is outside the population/);
  // The fixture recorded no click at all: the sentence must not say it clicked.
  assert.doesNotMatch(postChoiceBoard.detail, /clicked/);
  assert.doesNotMatch(postChoiceBoard.detail, FAILED);

  // Both boards of a consent pair give the same reason: each visit is outside
  // the population, and "the other visit" would be only half of it.
  const consentView = viewFromV1Report(consentPair(complete(5), complete(5)));
  const consentBoards = (["baseline", "variant"] as const).map(
    (arm) => byId(buildFindings(consentView, corpus, buildReportFacts(consentView), arm), "bottom-line").detail
  );
  assert.equal(consentBoards[0], consentBoards[1]);
  assert.match(consentBoards[0], /A visit asked to make a consent choice is outside the population/);

  // A recording that hit the request cap is incomplete, and keeps that sentence.
  const capped = makeResult({
    firstPartyDomain: "ranked.example",
    domains: [makeTrackerDomain("ads.example", 60, "AdCo", "advertising")],
    totalRequests: 1000,
    thirdPartyRequests: 60,
    thirdPartyDomains: 1,
    thirdPartyCookies: 5
  });
  assert.match(byId(buildFindings(viewFromV1Report(capped), corpus), "bottom-line").detail, FAILED);
});

test("an ineligible pair is a methodology note: prose reasons, and no bottom-line flip", () => {
  // The production gap this pins: a producer that recorded no egress region
  // gates every family (unknown never matches unknown), like the first three
  // committed r2 reports.
  const gated = makeShieldsInterventionReportV2R2();
  const ineligible = () => ({ eligible: false, reasons: ["unknown-dimension:egress.region" as const] });
  gated.comparability = {
    ...gated.comparability,
    perMetric: {
      "raw-counts": ineligible(),
      "tracker-classification": ineligible(),
      "shields-simulation": ineligible(),
      "consent-verification": ineligible(),
      "detector-findings": ineligible()
    }
  };
  const findings = buildFindings(viewFromV2(gated, 2), null);

  const card = byId(findings, "shields-comparison");
  assert.equal(card.methodology, true);
  // The recorded token is translated for readers; the raw vocabulary never renders.
  assert.match(card.lead, /did not record the network egress region/);
  assert.doesNotMatch(card.lead, /unknown-dimension/);

  // The meta card describes the report, not the site: with otherwise-clean
  // evidence the bottom line must not call the visit review-worthy just
  // because the pair's deltas are refused.
  const bottom = byId(findings, "bottom-line");
  assert.equal(bottom.title, "Bottom line: few review signals in this visit");
  assert.equal(bottom.level, "ok");
});

test("an uncatalogued cross-site host count never renders ok under its own high badge", () => {
  // The services card scored only catalog matches, so a visit to 40 hosts that
  // the catalog cannot name rendered "ok" and "No known services matched" while
  // the SAME card carried a "High third-party domains count" badge and
  // ReportFacts scored the run "loud". Level, title and badge now come from one
  // number.
  //
  // The same holds on runs outside the corpus population (a post-choice
  // consent arm, a focused comparison variant): the population withholds the
  // percentile badge only, never the fixed-threshold level. Gating the level on
  // it rendered 20 uncatalogued hosts on an Accept-all arm as an ok "No known
  // services matched" card under a green bottom line.
  const corpus = makeCorpus(60);
  const uncatalogued = (hosts: number, consentMode: ScanResult["conditions"]["consentMode"] = "observe") => {
    const result = makeResult({
      firstPartyDomain: "example.com",
      domains: Array.from({ length: hosts }, (_unused, index) => ({
        domain: `host${index}.example`,
        requests: 3,
        thirdParty: true,
        tracker: null,
        statuses: [200],
        resourceTypes: ["script"]
      })),
      thirdPartyRequests: hosts * 3,
      thirdPartyDomains: hosts
    });
    result.conditions = { ...result.conditions, consentMode };
    return result;
  };
  for (const [hosts, expectedLevel] of [
    [2, "info"],
    [20, "warn"],
    [40, "loud"]
  ] as const) {
    const findings = buildFindings(viewFromV1Report(uncatalogued(hosts)), null);
    const card = byId(findings, "third-party-services");
    assert.equal(card.level, expectedLevel, `${hosts} hosts should score ${expectedLevel}`);
    if (expectedLevel === "warn" || expectedLevel === "loud") {
      assert.match(card.title, new RegExp(`${hosts} cross-site hosts recorded, none matched`));
      assert.doesNotMatch(card.title, /No known services matched/);
      // The summary must not stay green while a card is loud.
      assert.equal(byId(findings, "bottom-line").icon, "alert");
    }

    const postChoiceBoards = (["accept-all", "reject-all"] as const).map((consentMode) => ({
      label: `${consentMode} arm`,
      findings: buildFindings(viewFromV1Report(uncatalogued(hosts, consentMode)), corpus)
    }));
    // A focused variant is outside the population too: the board describes an
    // arm the display run's cohort does not rank.
    const focusedView = viewFromV1Report(consentPair(uncatalogued(1), uncatalogued(hosts)));
    postChoiceBoards.push({
      label: "focused Reject-all variant",
      findings: buildFindings(focusedView, corpus, buildReportFacts(focusedView), "variant")
    });
    for (const { label, findings: postChoice } of postChoiceBoards) {
      const postChoiceCard = byId(postChoice, "third-party-services");
      assert.equal(postChoiceCard.level, expectedLevel, `${label}: ${hosts} hosts should score ${expectedLevel}`);
      assert.equal(postChoiceCard.title, card.title, `${label}: ${hosts} hosts`);
      assert.equal(postChoiceCard.benchmark, undefined, `${label}: no percentile outside the corpus population`);
      assert.equal(
        byId(postChoice, "bottom-line").icon,
        byId(findings, "bottom-line").icon,
        `${label}: ${hosts} hosts`
      );
    }
  }
});

test("a quiet-only board reads as few signals, and PageGraph provenance is a report fact", () => {
  // "quiet" is the level a flat comparison delta and an absent-provenance note
  // carry. It is only reachable when every metric card is already "ok"
  // (metricSeverity returns "ok" at zero and "info" at one), so reading it as
  // review-worthy put an alert icon and "this visit has review-worthy signals"
  // over a board whose every substantive card said ok.
  const pagegraph = JSON.parse(JSON.stringify(makePublicSingleReportV2())) as ReturnType<
    typeof makePublicSingleReportV2
  >;
  pagegraph.run.conditions.automation = "brave-pagegraph";
  const findings = buildFindings(viewFromV2(pagegraph, 1), null);

  // Whether the export carried initiator metadata is a property of the
  // artifact, not the site, so it must not drive the bottom line.
  const provenance = byId(findings, "pagegraph-provenance");
  assert.equal(provenance.methodology, true);
  assert.equal(provenance.level, "quiet");

  const bottom = byId(findings, "bottom-line");
  assert.equal(bottom.title, "Bottom line: few review signals in this visit");
  assert.equal(bottom.icon, "check");

  // A quiet card that IS site evidence (a flat comparison delta, from the
  // repo's own shipped comparison fixture) must not flip the summary either.
  const flat = buildFindings(viewFromV2(makeInterventionComparisonReportV2(), 1), null);
  const flatDelta = byId(flat, "shields-comparison");
  assert.equal(flatDelta.level, "quiet");
  assert.notEqual(flatDelta.methodology, true);
  const flatBottom = byId(flat, "bottom-line");
  assert.equal(flatBottom.title, "Bottom line: few review signals in this visit");
  assert.equal(flatBottom.icon, "check");
});

test("comparison prose omits a fingerprint delta when either arm lacks an exact measurement", () => {
  const report = makeGpcInterventionReportV2R2();
  report.baseline.summary.counts = {
    ...report.baseline.summary.counts,
    thirdPartyRequests: 10,
    fingerprintEvents: 5
  };
  report.variant.summary.counts = {
    ...report.variant.summary.counts,
    thirdPartyRequests: 4,
    fingerprintEvents: 1
  };
  for (const run of [report.baseline, report.variant]) {
    run.detectors["fingerprint-heuristics"] = {
      ...run.detectors["fingerprint-heuristics"],
      status: "failed",
      reason: "engine-unavailable",
      phaseId: 0
    };
    run.qualityFacts.captureLoss.push({
      family: "fingerprinting",
      phaseId: 0,
      kind: "dropped",
      count: 1,
      detail: "fingerprint-observer"
    });
    run.quality = evaluateQuality(run.qualityFacts, {
      observedRequests: run.evidence.requests.length
    });
  }

  const view = viewFromV2(report, 2);
  assert.equal(view.claims.familyDeltas?.["detector-findings"]?.allowed, true);
  const card = byId(buildFindings(view, null), "gpc-comparison");
  assert.match(card.lead, /6 fewer third-party requests/);
  assert.doesNotMatch(`${card.title} ${card.lead} ${card.detail}`, /fingerprint-like calls/);

  // Also exercise a reader-accepted report: rebuild the derived comparison
  // blocks after the detector failures. The current evaluator closes the broad
  // detector family, while ReportFacts remains a second fail-closed seam for
  // historical or future family registries that are less claim-specific.
  const accepted = makeGpcInterventionReportV2R2();
  for (const run of [accepted.baseline, accepted.variant]) {
    run.detectors["fingerprint-heuristics"] = {
      ...run.detectors["fingerprint-heuristics"],
      status: "failed",
      reason: "engine-unavailable",
      phaseId: 0
    };
    run.qualityFacts.captureLoss.push({
      family: "fingerprinting",
      phaseId: 0,
      kind: "dropped",
      count: 1,
      detail: "fingerprint-observer"
    });
    run.quality = evaluateQuality(run.qualityFacts, {
      observedRequests: run.evidence.requests.length
    });
  }
  if (accepted.experiment.kind !== "intervention") throw new Error("fixture invariant");
  const { supportingPairs: _supportingPairs, ...primaryExperiment } = accepted.experiment;
  accepted.comparability = evaluateComparabilityR2(
    primaryExperiment,
    accepted.baseline,
    accepted.variant
  );
  accepted.diff = buildComparisonDiffV2(
    accepted.baseline,
    accepted.variant,
    accepted.comparability.perMetric
  );
  assert.equal(readStoredScanReport(accepted).ok, true);
  const acceptedView = viewFromV2(accepted, 2);
  assert.equal(acceptedView.claims.familyDeltas?.["detector-findings"]?.allowed, false);
  const acceptedCard = byId(buildFindings(acceptedView, null), "gpc-comparison");
  assert.doesNotMatch(
    `${acceptedCard.title} ${acceptedCard.lead} ${acceptedCard.detail}`,
    /fingerprint-like calls/
  );
});

test("a post-choice consent arm is never ranked against the plain-first-visit distribution", () => {
  // corpus-stats-builder, entryEligibleForCorpusRollups, and the researcher
  // export all exclude an accept-all or reject-all lead from the denominator.
  // The findings board is the fourth consumer and must apply the same rule, or
  // it ranks an accepted-cookies state against a pre-consent population.
  const corpus = makeCorpus(60);
  const observed = makeResult({
    firstPartyDomain: "consented.example",
    domains: [makeTrackerDomain("ads.example", 40, "AdCo", "advertising")],
    thirdPartyDomains: 24,
    thirdPartyCookies: 14
  });
  const observedFindings = buildFindings(viewFromV1Report(observed), corpus);
  assert.notEqual(byId(observedFindings, "third-party-services").benchmark, undefined);
  assert.notEqual(byId(observedFindings, "third-party-cookies").benchmark, undefined);

  for (const consentMode of ["accept-all", "reject-all"] as const) {
    const postChoice: ScanResult = { ...observed, conditions: { ...observed.conditions, consentMode } };
    const findings = buildFindings(viewFromV1Report(postChoice), corpus);
    assert.equal(byId(findings, "third-party-services").benchmark, undefined);
    assert.equal(byId(findings, "third-party-cookies").benchmark, undefined);
  }
});

test("every exhausted v1 budget censors the evidence families, not only the request cap", () => {
  // The response-byte and upload-byte budgets tear down proxied traffic the
  // same way the request cap does, so a byte-capped run must not be ranked or
  // allowed to publish an unhedged absence claim either.
  const corpus = makeCorpus(60);
  const budgets = [
    "The scan stopped loading additional response bytes after reaching the 64 MiB aggregate response-byte budget.",
    "The scan stopped forwarding additional request bytes after reaching the 8 MiB aggregate upload-byte budget."
  ];

  for (const warning of budgets) {
    const result = makeResult({ firstPartyDomain: "truncated.example", thirdPartyDomains: 7 });
    const capped: ScanResult = { ...result, warnings: [warning] };
    const view = viewFromV1Report(capped);
    assert.equal(familyCensoredOnRun(displayRunView(view), "requests"), true);
    assert.equal(requestEvidenceState(displayRunView(view)), "incomplete");

    const findings = buildFindings(view, corpus);
    assert.equal(byId(findings, "third-party-services").benchmark, undefined);
    assert.match(byId(findings, "third-party-cookies").detail, /cut short/);
  }
});

test("a budget reason the note table does not enumerate still reads as prose", () => {
  const result = makeResult({ firstPartyDomain: "truncated.example" });
  const capped: ScanResult = {
    ...result,
    warnings: ["The scan stopped loading additional response bytes after reaching the 64 MiB aggregate response-byte budget."]
  };
  const notes = runCensorshipNotes(displayRunView(viewFromV1Report(capped)));
  assert.equal(notes.length > 0, true);
  for (const note of notes) {
    // The raw wire slug must never reach the reader.
    assert.doesNotMatch(note, /budget-exhausted:/);
  }
  assert.equal(
    notes.some((note) => note.includes("response-byte budget")),
    true
  );
});

test("a reject arm whose request evidence was cut short never gets the reassuring consent card", () => {
  // "No catalogued trackers" is an absence claim over the reject visit's
  // request log. Censored collection makes that a floor, not reassurance, and
  // nothing in the suite covered the guard that says so: it could be deleted
  // outright and every test stayed green.
  const baseline = viewFromV2(makeConsentInterventionReportV2R2(), 2);
  const reassuringCard = byId(buildFindings(baseline, null), "consent-comparison");
  assert.equal(reassuringCard.icon, "shield-check");
  assert.equal(reassuringCard.level, "ok");
  assert.match(reassuringCard.title, /had no catalogued trackers/);

  const view = viewFromV2(makeConsentInterventionReportV2R2(), 2);
  const variant = view.runs.find((run) => run.label === "variant");
  if (!variant) throw new Error("fixture invariant");
  variant.quality.byFamily = {
    ...(variant.quality.byFamily ?? {}),
    requests: { outcome: "censored", reasons: ["budget-exhausted:public-request-records"] }
  };

  const card = byId(buildFindings(view, null), "consent-comparison");
  assert.notEqual(card.icon, "shield-check");
  assert.equal(card.level, "info");
  assert.match(card.title, /cut short/);
  assert.match(card.detail, /covers only what was recorded before the cutoff/);
});

test("a quiet bottom line names the causes its visit recorded, and only those", () => {
  // The quiet lead said nothing of an incomplete check, while the cut-short
  // and detector-quiet leads already named each recorded cause. It now takes
  // the same cause sentences, and with no cause it is unchanged.
  const quietLead =
    "The automated visit did not observe known third-party services, third-party cookies, or instrumented fingerprint-like calls.";
  const quiet = makeResult({ firstPartyDomain: "quiet.example" });
  const uncaused = byId(buildFindings(viewFromV1Report(quiet), null), "bottom-line");
  assert.match(uncaused.title, /few review signals/);
  assert.equal(uncaused.lead, quietLead, "with no recorded cause the lead is unchanged");

  const warnings = [KEYSTROKE_PROBE_TEST_INCOMPLETE_WARNING, CNAME_LOOKUP_FAILED_WARNING, POLICY_LINK_SEARCH_INCOMPLETE_WARNING];
  for (const count of [1, 2, 3]) {
    const view = viewFromV1Report({ ...quiet, warnings: warnings.slice(0, count) });
    const notes = runCensorshipNotes(displayRunView(view));
    assert.equal(notes.length, count, `${count}: the visit records ${count} causes`);
    const bottomLine = byId(buildFindings(view, null), "bottom-line");
    assert.match(bottomLine.title, /few review signals/, `${count}: the quiet branch`);
    const expected = [
      ` Recorded cause: ${notes[0]}.`,
      count > 1 ? ` Another recorded cause: ${notes[1]}.` : "",
      count > 2 ? ` The report records ${count - 2} other cause.` : ""
    ].join("");
    assert.equal(bottomLine.lead, `${quietLead}${expected}`, `${count}: the quiet lead and exactly its recorded causes`);
    assert.doesNotMatch(bottomLine.lead, /\{(?:label|seg|n)\}/, `${count}: no sanitizer token`);
    assertSentencesAtMost(bottomLine, MAX_CARD_SENTENCE_WORDS);
  }
  // The owner's words for the two causes a committed quiet board records.
  const two = byId(buildFindings(viewFromV1Report({ ...quiet, warnings: warnings.slice(0, 2) }), null), "bottom-line");
  assert.ok(
    two.lead.endsWith(
      " Recorded cause: the synthetic form-input probe did not complete its test, so input-capture detection is incomplete. Another recorded cause: the scanner could not complete one or more CNAME lookups for the first-party subdomains the page contacted, so CNAME cloaking findings are incomplete."
    ),
    "two causes read as the list shows them"
  );
});

test("a fingerprint observer that never read a frame cannot publish a clean absence", () => {
  // The observer failing is not a budget: it is the instrument not running.
  // On v1 the scanner warning is the only channel that records it, and without
  // it the card published "No fingerprint-like API calls observed" at level
  // "ok" for a scan that never looked.
  const observed = makeResult({ firstPartyDomain: "quiet.example" });
  const clean = byId(buildFindings(viewFromV1Report(observed), null), "fingerprint-apis");
  assert.equal(clean.level, "ok");
  assert.match(clean.title, /No fingerprint-like API calls observed/);
  assert.doesNotMatch(clean.detail, /cut short/);

  const blindfolded: ScanResult = {
    ...observed,
    warnings: [FINGERPRINT_OBSERVER_CAPTURE_LOSS_WARNING]
  };
  const view = viewFromV1Report(blindfolded);
  const run = displayRunView(view);
  assert.equal(familyCensoredOnRun(run, "fingerprinting"), true);
  assert.equal(familyCensoredOnRun(run, "detector-output"), true);
  // Scoped: a dead fingerprint observer says nothing about the request log.
  assert.equal(familyCensoredOnRun(run, "requests"), false);
  assert.equal(familyCensoredOnRun(run, "cookies"), false);
  assert.equal(requestEvidenceState(run), "complete");

  const card = byId(buildFindings(view, null), "fingerprint-apis");
  assert.notEqual(card.level, "ok");
  assert.match(card.detail, /covers only what was recorded before the cutoff/);
  // The lead sits directly under the title. It said "The scan did not observe
  // the instrumented high-entropy browser APIs." under this scoped title, which
  // states the absence the title withholds; title and lead now switch together.
  assert.equal(
    card.title,
    "Incomplete evidence: No fingerprint-like API calls observed in retained evidence before collection stopped"
  );
  assert.equal(card.lead, "The retained evidence holds no calls to the instrumented high-entropy browser APIs.");
  assert.equal(card.claim?.leadScope, "retained-evidence");
  assert.equal(clean.lead, "This visit did not observe the instrumented high-entropy browser APIs.");
  assert.equal(clean.claim?.leadScope, "categorical");
  const bottomLine = byId(buildFindings(view, null), "bottom-line");
  assert.doesNotMatch(bottomLine.title, /activity evidence was cut short/);
  // The defect this now also covers: an unfinished detector is not an
  // observation. The bottom line used to answer "The scan observed signals a
  // non-expert should not have to decode from raw request tables" over a board
  // whose every substantive card read "No X observed", because the detector's
  // forced "info" level was read as observed severity.
  assert.doesNotMatch(
    bottomLine.lead,
    /The scan observed signals/,
    "an incomplete detector must never be reported as an observed signal"
  );
  assert.doesNotMatch(bottomLine.title, /review-worthy signals/);
  assert.match(bottomLine.title, /a detector did not finish/i);
  assert.match(bottomLine.lead, /did not observe known third-party services/);
  assert.match(bottomLine.lead, /absence is not established for its scope/);
  assert.doesNotMatch(bottomLine.lead, /activity counts are floors|request counts are retained lower bounds/);
  assert.doesNotMatch(bottomLine.evidence, /at least|retained/);

  // The reason reaches the reader as prose, never as a wire slug.
  for (const note of runCensorshipNotes(run)) {
    assert.doesNotMatch(note, /capture-loss:/);
  }
  assert.equal(
    runCensorshipNotes(run).some((note) => note.includes("in-page fingerprint observer")),
    true
  );
});

test("an absence card whose fact gate is closed leads with the retained evidence, never the absence", () => {
  // Every absence card scoped its title but chose its lead on its own, so a
  // request log cut short read "Incomplete evidence: No Google Analytics
  // observed in retained evidence before collection stopped" over "This visit
  // did not contact Google Analytics.". Title and lead now come from one
  // decision, and the clean board keeps its categorical sentences.
  const clean = buildFindings(viewFromV2(makePublicSingleReportV2R2(), 2), null);
  const view = viewFromV2(makePublicSingleReportV2R2(), 2);
  const run = view.runs[0];
  run.quality.byFamily = {
    ...(run.quality.byFamily ?? {}),
    requests: { outcome: "censored", reasons: ["budget-exhausted:public-request-records"] },
    cookies: { outcome: "censored", reasons: ["budget-exhausted:public-cookie-records"] }
  };
  const censored = buildFindings(view, null);
  const scoped = censored.filter((finding) => finding.claim?.mode === "qualified-absence");
  assert.ok(
    scoped.length >= 3,
    `expected several qualified absence cards, got: ${scoped.map((finding) => finding.id).join(", ")}`
  );
  for (const finding of scoped) {
    assert.equal(finding.claim?.leadScope, "retained-evidence", finding.id);
    assert.match(finding.lead, /retained evidence/, finding.id);
    const before = clean.find((candidate) => candidate.id === finding.id);
    assert.ok(before, finding.id);
    assert.equal(before.claim?.mode, "categorical-absence", finding.id);
    assert.equal(before.claim?.leadScope, "categorical", finding.id);
    assert.notEqual(finding.lead, before.lead, finding.id);
  }
});

test("a partial fingerprint detector never presents retained API counts as exact totals", () => {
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

  const card = byId(buildFindings(viewFromV2(report, 2), null), "fingerprint-apis");
  assert.match(card.lead, /At least 3 retained high-entropy API calls/);
  assert.match(card.lead, /incomplete instrumentation log/);
  assert.match(card.evidence, /Retained incomplete evidence includes 1 API event record/);
  assert.doesNotMatch(card.lead, /^3 high-entropy API calls appeared/);
});

test("phase-split fingerprint rows are counted and named as distinct APIs, like the metric grid", () => {
  // The consent producer writes one row per (api, phase) when an API was
  // called on both the passive load and the post-choice reload. The metric
  // grid counts distinct APIs; the card counted rows, so the same page said
  // "4 API families" beside a grid of 2 and listed one API twice.
  const report = makeConsentInterventionReportV2R2();
  const baseline = report.baseline;
  const rows = [
    { api: "canvas.toDataURL", count: 3, phaseId: 0 },
    { api: "canvas.toDataURL", count: 2, phaseId: 2 },
    { api: "webgl.getParameter", count: 4, phaseId: 0 },
    { api: "webgl.getParameter", count: 1, phaseId: 2 }
  ];
  baseline.evidence.fingerprintEvents = rows;
  baseline.summary.counts.fingerprintEvents = rows.reduce((total, row) => total + row.count, 0);

  const view = viewFromV2(report, 2);
  const facts = buildReportFacts(view);
  assert.equal(facts.display.signals.fingerprint.apiFamilies, 2);
  const card = byId(buildFindings(view, null, facts), "fingerprint-apis");
  assert.match(card.lead, /^10 high-entropy API calls appeared/);
  assert.equal(card.evidence, `${facts.display.signals.fingerprint.apiFamilies} API families recorded.`);
  assert.match(card.detail, /Top calls: canvas\.toDataURL and webgl\.getParameter\./);
});

test("\"Top calls\" names the three APIs with the highest recorded counts, in recorded order", () => {
  // 20260824-22bbc327 recorded 1, 1, 2 and 2 calls in that order, and the
  // card named the first three, leaving out a 2 under a label that says top.
  const report = makeConsentInterventionReportV2R2();
  const rows = [
    { api: "canvas.toDataURL", count: 1, phaseId: 0 },
    { api: "canvas.measureText", count: 1, phaseId: 0 },
    { api: "webgl.getParameter", count: 1, phaseId: 0 },
    { api: "webgl.getParameter", count: 1, phaseId: 2 },
    { api: "audio.createOscillator", count: 2, phaseId: 0 }
  ];
  report.baseline.evidence.fingerprintEvents = rows;
  report.baseline.summary.counts.fingerprintEvents = rows.reduce((total, row) => total + row.count, 0);
  const card = byId(buildFindings(viewFromV2(report, 2), null), "fingerprint-apis");
  // Ties keep recorded order: canvas.toDataURL is kept over canvas.measureText.
  assert.match(
    card.detail,
    / Top calls: canvas\.toDataURL, webgl\.getParameter and audio\.createOscillator\.$/,
    "the three highest recorded counts, in recorded order"
  );
});

// The three worker sentences the owner approved, by what the shown arm records:
// before worker reading (T), with it (W), and a record that does not say (U2).
const FINGERPRINT_CALLS_PAGE_ONLY =
  "These calls can be legitimate (charts, graphics, media), so the count is observational, not a severity score, and it excludes Web and Service Workers.";
const FINGERPRINT_CALLS_SOME_WORKERS =
  "These calls can be legitimate (charts, graphics, media), so the count is observational, not a severity score, and it excludes Service Workers but can include some Web Worker calls.";
const FINGERPRINT_CALLS_SCOPE_UNKNOWN =
  "These calls can be legitimate (charts, graphics, media), so the count is observational, not a severity score, and it may omit Web and Service Worker calls.";
const SURFACE_TOKEN =
  "shields-request-context-v2-adblock-rust-0.13.3-request-method-v1-playwright-1.63.0+subject-validity-v4+detector-coverage-v2+fingerprint-surface-v2";
const OLDER_TOKEN =
  "shields-request-context-v2-adblock-rust-0.13.2-request-method-v1-playwright-1.62.1+subject-validity-v3+detector-coverage-v2";
const tokenDisclosure = (token: string) =>
  `Automated Chromium scan from test with browser test, timezone UTC, locale en-US, the listed viewport, and Brave Shields classification only under methodology ${token}; treat results as reproducible evidence for this scan configuration.`;

function fingerprintCallsCard(disclosure: string): Finding {
  const result = makeResult({ fingerprintEvents: 2 });
  result.conditions.scannerDisclosure = disclosure;
  return byId(buildFindings(viewFromV1Report(result), null), "fingerprint-apis");
}

function assertFingerprintCallsLimit(card: Finding, sentence: string, where: string) {
  assert.equal(card.limit?.sentence, sentence, `${where}: the limit is the approved sentence`);
  assert.ok(card.detail.startsWith(`${sentence} Top calls: `), `${where}: the card's string holds that sentence whole`);
}

test("the fingerprint-calls limit follows what the shown arm records", () => {
  assertFingerprintCallsLimit(fingerprintCallsCard(tokenDisclosure(SURFACE_TOKEN)), FINGERPRINT_CALLS_SOME_WORKERS, "a v1 surface token");
  assertFingerprintCallsLimit(fingerprintCallsCard(tokenDisclosure(OLDER_TOKEN)), FINGERPRINT_CALLS_PAGE_ONLY, "an older v1 token");

  const v2Card = (version: string) => {
    const report = makeConsentInterventionReportV2R2();
    const rows = [{ api: "canvas.toDataURL", count: 2, phaseId: 0 }];
    report.baseline.evidence.fingerprintEvents = rows;
    report.baseline.summary.counts.fingerprintEvents = 2;
    (report.baseline.detectors as Record<string, { version: string }>)["fingerprint-heuristics"].version = version;
    return byId(buildFindings(viewFromV2(report, 2), null), "fingerprint-apis");
  };
  assertFingerprintCallsLimit(v2Card("fingerprint-observer@4"), FINGERPRINT_CALLS_PAGE_ONLY, "observer @4");
  assertFingerprintCallsLimit(v2Card("fingerprint-observer@5"), FINGERPRINT_CALLS_SOME_WORKERS, "observer @5");
  assertFingerprintCallsLimit(v2Card("fingerprint-observer@15"), FINGERPRINT_CALLS_SOME_WORKERS, "observer @15");
});

test("with no recorded version the fingerprint-calls sentence asserts neither inclusion nor exclusion", () => {
  assertFingerprintCallsLimit(fingerprintCallsCard("test"), FINGERPRINT_CALLS_SCOPE_UNKNOWN, "a v1 arm with no token");
  assertFingerprintCallsLimit(
    fingerprintCallsCard("Automated Chromium scan from test with browser test, timezone UTC, locale en-US, the listed viewport, and Brave Shields classification only. Treat results as reproducible evidence for this scan configuration, not a universal claim about all visitors."),
    FINGERPRINT_CALLS_SCOPE_UNKNOWN,
    "the legacy Node template"
  );
});

test("the fingerprint-calls class is the shown arm's", () => {
  const baseline = makeResult({ fingerprintEvents: 2 });
  baseline.conditions.scannerDisclosure = tokenDisclosure(OLDER_TOKEN);
  const variant = makeResult({ fingerprintEvents: 3 });
  variant.conditions.scannerDisclosure = tokenDisclosure(SURFACE_TOKEN);
  const view = viewFromV1Report(gpcPair(baseline, variant));
  const facts = buildReportFacts(view);
  const shownVariant = byId(buildFindings(view, null, facts, "variant"), "fingerprint-apis");
  assertFingerprintCallsLimit(shownVariant, FINGERPRINT_CALLS_SOME_WORKERS, "the variant arm shown");
  const shownBaseline = byId(buildFindings(view, null, facts, "baseline"), "fingerprint-apis");
  assertFingerprintCallsLimit(shownBaseline, FINGERPRINT_CALLS_PAGE_ONLY, "the baseline arm shown");
});

function onlyWebglDetection(run: ReturnType<typeof displayRunView>): Extract<FingerprintDetectionSummary, { kind: "webgl-fingerprinting" }> {
  const webgl = run.evidence.fingerprintDetections.filter(
    (detection): detection is Extract<FingerprintDetectionSummary, { kind: "webgl-fingerprinting" }> =>
      detection.kind === "webgl-fingerprinting"
  );
  assert.equal(webgl.length, 1);
  return webgl[0];
}

test("committed WebGL detections under the earlier single-signal rule read at info, never as a heuristic match", () => {
  // 4be4fed (2026-07-20) changed the observer's webgl-entropy-read-v1 rule
  // from a parameter read OR a pixel readback to both, under the same id and
  // with no detector version on v1. 64 committed v1 reports carried detections
  // that satisfy only the old rule when this was written, and this card
  // published each one as a warn-level "WebGL entropy-read heuristic matched".
  // Both cases below are frozen copies: retention pruned the originals on
  // 2026-09-28.
  const walgreens = frozenReportView("20260625-101b951ee4e7aed62382f4a50d68bab9");
  const walgreensLead = displayRunView(walgreens);
  const parameterOnly = onlyWebglDetection(walgreensLead);
  // Pin the wire shape, so this stays a single-signal case if the fixture moves.
  assert.deepEqual(parameterOnly.evidence.parameters, ["webgl.getParameter.UNMASKED_RENDERER_WEBGL"]);
  assert.equal(parameterOnly.evidence.readPixelsCalls, 0);
  const walgreensFacts = buildReportFacts(walgreens);
  assert.deepEqual(walgreensFacts.display.signals.fingerprint.highEntropyDetections, []);
  assert.deepEqual(walgreensFacts.display.signals.fingerprint.singleSignalWebglDetections, [parameterOnly]);
  for (const arm of ["baseline", "variant"] as const) {
    const card = byId(buildFindings(walgreens, null, walgreensFacts, arm), "fingerprint-apis");
    assert.equal(card.level, "info", `${arm} arm`);
    assert.equal(card.title, "WebGL entropy-read heuristic matched only under the earlier single-signal rule");
    assert.doesNotMatch(card.lead, /behavioral heuristics? matched/);
    assert.match(card.detail, /before 2026-07-20 .* either a WebGL parameter read or a pixel readback, and the current rule requires both/);
    assert.equal(card.evidence, "1 parameter read and 0 pixel readbacks; parameters: webgl.getParameter.UNMASKED_RENDERER_WEBGL");
    assert.equal(card.claim?.mode, "presence");
  }
  assert.equal(detectionLabel(parameterOnly), "WebGL entropy-read heuristic (earlier single-signal rule)");
  assert.doesNotMatch(buildReportHeadline(walgreens, walgreensFacts).subhead, /browser-fingerprinting heuristic/);

  // The other single-signal shape, beside heuristics the current rules match:
  // the card stays warn for those, and the WebGL entry is labelled, not counted.
  const capitalone = frozenReportView("20260625-28adfab8a3cbd996023906f34147e0ee");
  const pixelOnly = onlyWebglDetection(displayRunView(capitalone));
  assert.deepEqual(pixelOnly.evidence.parameters, []);
  assert.equal(pixelOnly.evidence.readPixelsCalls, 1);
  const capitaloneCard = byId(buildFindings(capitalone, null), "fingerprint-apis");
  assert.equal(capitaloneCard.level, "warn");
  assert.equal(capitaloneCard.title, "Behavioral fingerprinting heuristics matched");
  assert.equal(
    capitaloneCard.lead,
    "3 behavioral heuristics matched: Canvas fingerprinting heuristic, Canvas font probing heuristic and WebRTC peer-connection probing."
  );
  assert.match(capitaloneCard.detail, /The WebGL detection satisfied only the earlier single-signal rule/);
  assert.match(
    capitaloneCard.evidence,
    /WebGL entropy-read heuristic \(earlier single-signal rule\): 0 parameter reads and 1 pixel readback\.$/
  );

  // Keyed on evidence shape, not on the report: the same run with both
  // signals is a current-rule match and warns under the plain label.
  const bothSignals = frozenReportView("20260625-101b951ee4e7aed62382f4a50d68bab9");
  const bothRun = displayRunView(bothSignals);
  const upgraded = onlyWebglDetection(bothRun);
  upgraded.evidence.readPixelsCalls = 1;
  const bothCard = byId(buildFindings(bothSignals, null), "fingerprint-apis");
  assert.equal(bothCard.level, "warn");
  assert.equal(bothCard.title, "WebGL entropy-read heuristic matched");
});

test("a single-signal WebGL detection keeps an info floor with no recorded API events", () => {
  // Out of highEntropyDetections it must not fall to "ok": a run whose only
  // recorded behavior is this detection would otherwise read as calm and
  // publish "the fingerprint observer recorded no instrumented API events".
  const result = makeResult({
    firstPartyDomain: "quiet.example",
    fingerprintDetections: [
      {
        kind: "webgl-fingerprinting",
        heuristic: "webgl-entropy-read-v1",
        count: 1,
        evidence: { readApis: ["webgl.readPixels"], parameters: [], getParameterCalls: 0, readPixelsCalls: 1 }
      }
    ]
  });
  const view = viewFromV1Report(result);
  const facts = buildReportFacts(view);
  assert.equal(facts.display.strongestObservedSeverity, "info");
  assert.equal(facts.display.calmEligible, false);
  assert.equal(facts.display.signals.fingerprint.apiActivityObserved, true);
  const card = byId(buildFindings(view, null, facts), "fingerprint-apis");
  assert.equal(card.level, "info");
  assert.equal(card.incompleteOnly, undefined);
  assert.match(card.title, /earlier single-signal rule/);
  const headline = buildReportHeadline(view, facts);
  assert.equal(headline.semantic.reassuring, false);
  assert.doesNotMatch(`${headline.subhead} ${headline.caveat ?? ""}`, /recorded no instrumented API events/);

  // With another instrument short, the headline lists the completed
  // measurements' absences; the fingerprint observer is not one of them.
  const censored = viewFromV1Report({ ...result, warnings: [PIXEL_DECODE_CAPTURE_LOSS_WARNING] });
  const censoredHeadline = buildReportHeadline(censored);
  assert.equal(censoredHeadline.semantic.story, "incomplete-evidence");
  assert.equal(censoredHeadline.semantic.absenceClaims.includes("fingerprint-apis"), false);
  assert.doesNotMatch(censoredHeadline.subhead, /recorded no instrumented API events/);
});

test("an incomplete pixel-body read never publishes a no-identifier-fields claim", () => {
  const result = makeResult({ firstPartyDomain: "shop.example" });
  result.pixelEvents = [
    {
      platform: "Meta",
      product: "Meta Pixel",
      events: ["PageView"],
      advancedMatching: [],
      requests: 1
    }
  ];

  const complete = byId(buildFindings(viewFromV1Report(result), null), "pixel-events");
  assert.match(complete.detail, /No advanced-matching identifier fields are recorded/);

  result.warnings = [PIXEL_DECODE_CAPTURE_LOSS_WARNING];
  const view = viewFromV1Report(result);
  const run = displayRunView(view);
  assert.equal(familyCensoredOnRun(run, "detector-output"), true);
  assert.equal(familyCensoredOnRun(run, "requests"), false);

  const partial = byId(buildFindings(view, null), "pixel-events");
  assert.doesNotMatch(partial.detail, /No advanced-matching identifier fields are recorded/);
  assert.match(partial.detail, /Pixel decoding was incomplete/);
  assert.match(partial.detail, /advanced-matching identifier fields is unknown/);

  // A request log that is incomplete for another reason is not a decoding
  // failure, and the card must not call it one.
  result.warnings = ["Blocked a request that could not be verified as public: http://example.com/{seg}"];
  const refused = byId(buildFindings(viewFromV1Report(result), null), "pixel-events");
  assert.doesNotMatch(refused.detail, /Pixel decoding was incomplete|No advanced-matching identifier fields are recorded/);
  assert.match(refused.detail, /^The request evidence this check reads is incomplete, so whether other pixel requests/);

  // Another detector's loss also closes this check, and it is not a decoding
  // failure either: the card names a detector measurement, not decoding.
  const NOT_DECODING =
    "This report records an incomplete detector measurement that may affect this check, so whether other pixel requests carried advanced-matching identifier fields is unknown.";
  result.warnings = [FINGERPRINT_OBSERVER_CAPTURE_LOSS_WARNING];
  const otherLossView = viewFromV1Report(result);
  assert.equal(familyCensoredOnRun(displayRunView(otherLossView), "detector-output"), true);
  assert.equal(familyCensoredOnRun(displayRunView(otherLossView), "requests"), false);
  const otherLoss = byId(buildFindings(otherLossView, null), "pixel-events");
  assert.ok(otherLoss.detail.startsWith(`${NOT_DECODING} `), "another detector's loss names a detector measurement, not decoding");

  // The same loss beside an incomplete request log names the request log.
  result.warnings = [FINGERPRINT_OBSERVER_CAPTURE_LOSS_WARNING, "Blocked a request that could not be verified as public: http://example.com/{seg}"];
  const bothLosses = byId(buildFindings(viewFromV1Report(result), null), "pixel-events");
  assert.match(
    bothLosses.detail,
    /^The request evidence this check reads is incomplete, so whether other pixel requests/,
    "a detector loss beside an incomplete request log names the request log"
  );
});

test("a v2 pixel-decoding loss is named by its capture-loss detail", () => {
  // v2 records the decoding loss as a capture-loss detail, not a v1 reason,
  // and either detail that names pixel decoding keeps the decoding sentence.
  for (const [detail, kind] of [["pixel-decode", "dropped"], ["public-pixel-events", "clipped"]] as const) {
    const report = makePublicSingleReportV2R2();
    report.run.evidence.pixelEvents = [
      { platform: "Meta", product: "Meta Pixel", events: ["PageView"], advancedMatching: [], requests: 1, phaseId: 0 }
    ];
    report.run.qualityFacts.captureLoss.push({ family: "detector-output", phaseId: null, kind, count: 1, detail });
    report.run.quality = evaluateQuality(report.run.qualityFacts, { observedRequests: report.run.evidence.requests.length });
    const card = byId(buildFindings(viewFromV2(report, 2), null), "pixel-events");
    assert.ok(
      card.detail.startsWith("Pixel decoding was incomplete for one or more request bodies, so whether other pixel requests"),
      `v2 decoding (${detail})`
    );
  }
});

test("a warn-level Shields card raises the bottom line instead of being outranked by it", () => {
  // The Shields card used to be spliced in after overallLevel was computed, so
  // a visit with ten or more matched requests could still headline "few review
  // signals" while a warn card sat directly beneath it.
  const result = makeResult({ totalRequests: 40 });
  result.summary.shieldsBlockedRequests = 12;
  result.conditions.adblock = { active: true, engine: "loaded" } as never;

  const findings = buildFindings(viewFromV1Report(result), null);
  const shields = byId(findings, "shields-blocked");
  assert.equal(shields.level, "warn");
  const bottomLine = byId(findings, "bottom-line");
  assert.equal(bottomLine.level, "warn");
  assert.equal(bottomLine.title, "Bottom line: this visit has signals worth checking");
  // The Shields card still renders immediately under the bottom line.
  assert.equal(findings[0].id, "bottom-line");
  assert.equal(findings[1].id, "shields-blocked");
});

test("the services card quantifies the domains the catalog could not name", () => {
  const uncatalogued = (domain: string): DomainSummary => ({
    domain,
    requests: 1,
    thirdParty: true,
    tracker: null,
    statuses: [200],
    resourceTypes: ["script"]
  });

  // A catalog match plus two unnamed domains: the card must say how much of
  // the visit it could not account for, not only what it recognized.
  const mixed = buildFindings(
    viewFromV1Report(
      makeResult({
        domains: [
          makeTrackerDomain("google-analytics.com", 1, "Google", "analytics"),
          uncatalogued("unknown-a.example"),
          uncatalogued("unknown-b.example")
        ],
        thirdPartyRequests: 3,
        thirdPartyDomains: 3
      })
    ),
    null
  );
  const mixedDetail = byId(mixed, "third-party-services").detail;
  assert.match(mixedDetail, /could not identify 2 of the 3 third-party hosts recorded here/);
  assert.match(mixedDetail, /limit of identity coverage, not evidence about the site/);

  // Nothing matched, but third parties were still present. The old copy said
  // only that unlabeled parties "may" exist; the count is what stops a reader
  // treating no-matches as no-third-parties.
  const unmatched = buildFindings(
    viewFromV1Report(
      makeResult({
        domains: [uncatalogued("unknown-a.example")],
        thirdPartyRequests: 1,
        thirdPartyDomains: 1
      })
    ),
    null
  );
  const unmatchedCard = byId(unmatched, "third-party-services");
  assert.match(unmatchedCard.title, /No known services matched/);
  assert.match(unmatchedCard.detail, /could not identify the 1 third-party host recorded here, so it cannot say who operates it\./);

  // Full coverage must not borrow the shortfall sentence.
  const covered = buildFindings(
    viewFromV1Report(
      makeResult({
        domains: [makeTrackerDomain("google-analytics.com", 1, "Google", "analytics")],
        thirdPartyRequests: 1,
        thirdPartyDomains: 1
      })
    ),
    null
  );
  const coveredDetail = byId(covered, "third-party-services").detail;
  assert.match(coveredDetail, /identified an operator for the 1 third-party domain recorded here using/);
  assert.doesNotMatch(coveredDetail, /could not identify/);

  // A visit with no third parties at all has nothing to quantify.
  const none = buildFindings(
    viewFromV1Report(makeResult({ domains: [], thirdPartyRequests: 0, thirdPartyDomains: 0 })),
    null
  );
  assert.doesNotMatch(byId(none, "third-party-services").detail, /recorded here/);
});

test("a report never calls a domain unidentifiable while another card names it", () => {
  // blackrock.com, 2026-07-28: four third-party domains, none in the service
  // catalog, but cdn.cookielaw.org is OneTrust and the consent card said so.
  // Counting only the catalog made the same page assert both "OneTrust" and
  // "cannot say who operates them" about that one domain.
  const plain = (domain: string): DomainSummary => ({
    domain,
    requests: 2,
    thirdParty: true,
    tracker: null,
    statuses: [200],
    resourceTypes: ["script"]
  });
  const findings = buildFindings(
    viewFromV1Report(
      makeResult({
        firstPartyDomain: "www.blackrock.com",
        domains: [
          plain("cdn.cookielaw.org"),
          plain("{label}.onetrust.com"),
          plain("{label}.tiqcdn.com"),
          plain("{label}.sdiapi.com")
        ],
        thirdPartyRequests: 8,
        thirdPartyDomains: 4
      })
    ),
    null
  );

  const consent = findings.find((finding) => finding.id === "consent-banner");
  assert.ok(consent, "expected the consent card to name the CMP");
  assert.match(consent.lead, /OneTrust/);

  // Two of the four are OneTrust hosts, so the shortfall is two, not four.
  const services = byId(findings, "third-party-services").detail;
  assert.match(services, /could not identify 2 of the 4 third-party hosts recorded here/);
  assert.doesNotMatch(services, /could not identify 4 of the 4/);
});

test("an uncatalogued platform domain is not reported as no platform requests", () => {
  // terafab.ai, 2026-07-28: fonts.googleapis.com and a gstatic.com host were
  // both contacted. Neither is in the service catalog, and the card derived its
  // absence claim from catalog matches alone, so it published a green "no
  // requests to catalogued Google domains were observed" over those requests.
  // reviewed-ownership.ts names both as Google, so the report contradicted its
  // own ownership data.
  const asset = (domain: string): DomainSummary => ({
    domain,
    requests: 2,
    thirdParty: true,
    tracker: null,
    statuses: [200],
    resourceTypes: ["font"]
  });
  const findings = buildFindings(
    viewFromV1Report(
      makeResult({
        firstPartyDomain: "terafab.ai",
        domains: [asset("fonts.googleapis.com"), asset("{label}.gstatic.com")],
        thirdPartyRequests: 4,
        thirdPartyDomains: 2
      })
    ),
    null
  );

  const platforms = byId(findings, "named-platforms");
  assert.notEqual(platforms.level, "ok", "an observed platform request may not read as a clean absence");
  assert.doesNotMatch(platforms.lead, /No requests to catalogued Google/);
  assert.match(platforms.lead, /dispatched requests to Google domains/);
  // Naming the operator must not inflate the tracker counts.
  assert.match(platforms.detail, /not counted as catalog-matched requests/);

  // A visit that really contacted no platform domain keeps the clean absence.
  const clean = buildFindings(
    viewFromV1Report(
      makeResult({
        firstPartyDomain: "terafab.ai",
        domains: [asset("unknown-vendor.example")],
        thirdPartyRequests: 2,
        thirdPartyDomains: 1
      })
    ),
    null
  );
  const cleanCard = byId(clean, "named-platforms");
  assert.equal(cleanCard.level, "ok");
  assert.match(cleanCard.lead, /No requests to catalogued Google/);
});

test("the attribution map names each provenance actor with the request log's own word for that field", () => {
  const base: NetworkRequestRecord = {
    id: 1,
    url: "https://ads.example.com/pixel",
    domain: "ads.example.com",
    method: "GET",
    resourceType: "script",
    status: 200,
    thirdParty: true,
    tracker: null,
    startedAtMs: 1
  };
  // Injector only: the domain executed the script that made the request, it is not
  // itself the recorded script.
  const injectorOnly: NetworkRequestRecord = { ...base, provenance: { injectedByDomain: "cdn.example.net" } };
  // Initiator only, with a recorded type the log prints. The log says iframe, so no
  // other surface may call the same record a script.
  const iframeInitiator: NetworkRequestRecord = {
    ...base,
    provenance: {
      initiatorType: "iframe",
      initiatorDomain: "widget.example.net",
      initiatorUrl: "https://widget.example.net/embed.html"
    }
  };
  // A recorded script outranks the rest of the chain, and only then is "script" true.
  const scripted: NetworkRequestRecord = {
    ...base,
    provenance: {
      scriptDomain: "tags.example.net",
      initiatorDomain: "widget.example.net",
      injectedByDomain: "cdn.example.net"
    }
  };
  assert.equal(requestProvenanceSummary(scripted)?.primary, "script tags.example.net");

  const privacyReduced: NetworkRequestRecord = {
    ...base,
    provenance: {
      initiatorDomain: "static.{label}.fbcdn.net",
      initiatorUrl: "https://static.{label}.fbcdn.net/{seg}/{seg}"
    }
  };
  assert.equal(
    requestProvenanceSummary(privacyReduced)?.primary,
    "initiated by static.*.fbcdn.net"
  );
  assert.equal(
    provenanceChangeText({
      domain: "{label}.fbsbx.com",
      requests: 1,
      tracker: null,
      initiator: "parser https://static.{label}.fbcdn.net/{seg}/{seg}",
      script: null,
      injectedBy: null
    }),
    "initiator parser https://static.*.fbcdn.net/…"
  );

  const graph = readFileSync(path.join(process.cwd(), "app", "_components", "causality-graph.tsx"), "utf8");
  const model = readFileSync(path.join(process.cwd(), "lib", "request-attribution-map.ts"), "utf8");

  // Whatever phrase the log prints for a field is the phrase the map has to print for it.
  const logWording = [
    { request: injectorOnly, phrase: "injected by", actor: "cdn.example.net" },
    { request: iframeInitiator, phrase: "initiated by", actor: "iframe widget.example.net" }
  ];
  for (const { request, phrase, actor } of logWording) {
    assert.equal(requestProvenanceSummary(request)?.primary, `${phrase} ${actor}`);
    assert.ok(
      graph.includes(`return "${phrase}"`),
      `the attribution map has to offer "${phrase}", the request log's own phrase for that field`
    );
  }

  // The map has to read the role off the field that named the actor, in the same order
  // the log resolves it, rather than calling every actor a script.
  const fieldRoles = [
    { field: "scriptDomain", role: "script" },
    { field: "initiatorDomain", role: "initiator" },
    { field: "injectedByDomain", role: "injector" }
  ];
  for (const { field, role } of fieldRoles) {
    assert.ok(
      model.includes(`domain: provenance.${field}, role: "${role}"`),
      `the attribution map has to record ${field} as the ${role} role`
    );
  }
  const consulted = Array.from(new Set(model.match(/provenance\.[A-Za-z]+/g) ?? []));
  assert.deepEqual(
    consulted,
    fieldRoles.map(({ field }) => `provenance.${field}`),
    "the map model has to resolve the actor from the same fields, in the same order, as the request log"
  );

  assert.doesNotMatch(
    graph,
    /script →/,
    "the map may not label every provenance actor a script; the role comes from the field that named it"
  );
  assert.doesNotMatch(
    graph,
    /\bcaused\b/,
    "PageGraph provenance attributes a request to an actor, it does not establish that the actor caused it"
  );
});

test("the provenance chip claims recorded attribution, not a causal chain", () => {
  // The chip's filter matches only rows requestProvenanceSummary can display,
  // and the attribution map describes the same records as attribution ("which
  // recorded actor each third-party request is attributed to"). A title
  // asserting a recorded causal chain and a script that triggered the request
  // overclaims both: PageGraph provenance records reachability, and the
  // recorded actor is often an initiator or injector, not a script.
  const tables = readFileSync(path.join(process.cwd(), "app", "_components", "report-tables.tsx"), "utf8");
  assert.doesNotMatch(tables, /recorded causal chain|which script triggered/);
  assert.match(
    tables,
    /Requests whose recorded provenance can be shown: the initiator, script, or injecting actor the request is attributed to\./
  );
});

test("the findings board describes the arm the rest of the page describes", () => {
  // Three headline branches describe the variant arm and set focusArm to it,
  // and everything else on the page follows: stat chips, the arm switcher's
  // default and therefore the metric grid and every evidence table, and each
  // card's own "open the evidence" link. The board was the one surface still
  // pinned to the display run, so the page stated two different counts for
  // "this visit" and a card's evidence link landed in an arm its numbers did
  // not come from.
  //
  // No committed report reaches those branches yet (swept all 574: zero have
  // focusArm "variant"), so this pins the contract directly rather than
  // through a fixture that happens to trip one.
  const baseline = makeResult({
    domains: [
      makeTrackerDomain("ads.example.net", 40, "AdCo", "advertising"),
      makeTrackerDomain("pixel.example.org", 12, "PixelCo", "advertising")
    ],
    thirdPartyRequests: 52,
    thirdPartyDomains: 2
  });
  const variant = makeResult({
    domains: [makeTrackerDomain("ads.example.net", 3, "AdCo", "advertising")],
    thirdPartyRequests: 3,
    thirdPartyDomains: 1
  });
  const view = viewFromV1Report(gpcPair(baseline, variant));

  const onBaseline = byId(buildFindings(view, null, undefined, "baseline"), "third-party-services");
  const onVariant = byId(buildFindings(view, null, undefined, "variant"), "third-party-services");

  // The two arms must actually differ, or the assertion below proves nothing.
  assert.notEqual(
    onBaseline.lead,
    onVariant.lead,
    "the fixture's arms must differ for this contract to be observable"
  );
  // The baseline arm saw a second tracking company; the variant did not.
  assert.match(onBaseline.lead, /PixelCo/);
  assert.doesNotMatch(onVariant.lead, /PixelCo/);
  assert.match(onVariant.lead, /AdCo/);

  // Omitting the arm keeps the previous behaviour: the display run.
  const unspecified = byId(buildFindings(view, null), "third-party-services");
  assert.equal(unspecified.lead, onBaseline.lead);
});

test("a focused variant arm is never ranked against the display run's cohort", () => {
  // The corpus distribution admits only lead runs, and the cohort buildFindings
  // selects is keyed by the display run's identity, including its requested-GPC
  // condition. A GPC comparison's alarm headline focuses the GPC-on variant;
  // ranking that arm's counts against the gpc-off cohort is cross-cohort
  // pooling under scope copy claiming an exact-cohort match, and it
  // systematically understates the site because GPC-on visits carry fewer
  // requests. The consent focus branches only dodge this because their
  // variant's consent mode already fails the population predicate; the GPC
  // branch has no such shield, so the arm gate must supply it.
  const corpus = makeCorpus(60);
  const baseline = makeResult({
    domains: [makeTrackerDomain("ads.example.net", 40, "AdCo", "advertising")],
    thirdPartyRequests: 40,
    thirdPartyDomains: 25
  });
  const variant = makeResult({
    domains: [makeTrackerDomain("ads.example.net", 30, "AdCo", "advertising")],
    thirdPartyRequests: 30,
    thirdPartyDomains: 20
  });
  const view = viewFromV1Report(gpcPair(baseline, variant));

  const displayBoard = byId(buildFindings(view, corpus, undefined, "baseline"), "third-party-services");
  assert.match(
    displayBoard.benchmark ?? "",
    /percentile mark|median/,
    "the display arm is the cohort's own population and must keep its percentile badge"
  );

  const variantBoard = byId(buildFindings(view, corpus, undefined, "variant"), "third-party-services");
  assert.equal(
    variantBoard.benchmark,
    undefined,
    "a variant arm belongs to no corpus cohort and must not carry percentile wording"
  );
});

/**
 * A card that says "no change observed" must not also assert that a difference
 * was observed. The GPC card did exactly that: its title and lead branched on
 * `direction === "flat"` while its detail asserted "An observed difference for
 * this pair of visits" unconditionally, so the same card contradicted itself.
 * d3fd83e had already removed that sentence from the headline; the findings
 * board kept it, which is the shape this project keeps finding in itself -- one
 * claim restated in two places, fixed in one.
 *
 * Written as a rule over every comparison card rather than three assertions,
 * because the two siblings carried the same wording under the same `direction`
 * computation and a fourth axis would inherit it.
 */
test("a comparison card that observed no change never asserts a difference", () => {
  const flatPairs: Array<[string, () => Finding[]]> = [
    [
      "gpc-comparison",
      () => buildFindings(viewFromV1Report(gpcPair(makeResult({}), makeResult({}))), null)
    ],
    [
      "shields-comparison",
      () => buildFindings(viewFromV1Report(shieldsPair(makeResult({}), makeResult({}))), null)
    ]
  ];

  let asserted = 0;
  for (const [cardId, build] of flatPairs) {
    const card = build().find((finding) => finding.id === cardId);
    assert.ok(card, `${cardId} must render for an identical pair`);
    assert.match(
      `${card.title} ${card.lead}`,
      /No change observed|showed no change in the comparable metrics/,
      `${cardId} fixture must actually be flat, or this guard proves nothing`
    );
    assert.doesNotMatch(
      card.detail,
      /\\bAn observed difference\\b|treat this as an observed difference\\b/,
      `${cardId} says no change was observed and must not assert one in the same card`
    );
    // The limitation itself must survive the branch: dropping the
    // run-to-run-variance caveat would trade one inaccuracy for a worse one.
    assert.match(card.detail, /run-to-run variance/);
    asserted += 1;
  }
  assert.equal(asserted, flatPairs.length, "every fixture must reach the assertions");
});

test("the Shields match ratio is denominated by what the engine evaluated", () => {
  // REGRESSION, live on 59 committed report pages. `count` is a counter over
  // EVALUATED requests; pairing it with the retained total describes two
  // populations as one. google.com evaluated 31, matched 11, retained 55 and
  // published "11 of 55"; khanacademy published "4 of 154" against 216
  // evaluated -- a numerator from a larger population than its denominator.
  //
  // SELECTED, NOT HARDCODED. The first version read one report id and pinned
  // 11/31/55. Committed reports are pruned by age and count, so that guard was
  // scheduled to die as ENOENT -- and the whole point of it is to outlive the
  // corpus it reads. It now selects every wire whose lead arm distinguishes
  // the two populations, asserts the selection is non-empty so an empty
  // corpus fails rather than passes, and checks all of them.
  //
  // THE LEAD ARM, NOT THE FIRST DIVERGENT ARM. The card renders exactly one
  // arm, the one displayRunView leads with, so expecting any other arm's
  // numbers in its title is a false red on a correct page: when this was
  // fixed, a committed comparison already carried a divergent variant arm
  // the card never shows, applied:true, whose simulated title states
  // the blocked count with no denominator; when such an arm leads, the only
  // wrong shape is borrowing the retained total, so that is all we forbid.
  // Legacy-derived measurements (no verificationFacts) record no evaluated
  // count and state the count alone, so there is no ratio to check; they are
  // skipped.
  //
  // Titles format counts through formatCount ("en-US" grouping), so expected
  // numbers must go through the same formatter: a raw-digit regex on a
  // four-digit count matches nothing ("1,000" is not "1000"), turning the
  // positive assertion into a false red and the negative one into a no-op;
  // when this was fixed, four committed arms already retained exactly 1,000
  // requests. The grouping itself is pinned against literals by the sibling
  // test below, so reusing the formatter here cannot hide a formatter
  // regression.
  //
  // THE DENOMINATOR IS EXACT, EVEN CENSORED. requestsEvaluated is a
  // route-time counter over the engine's own classifier calls; capture
  // censoring truncates the retained rows the NUMERATOR is recounted from,
  // never this counter. The first version of the fix rendered the denominator
  // through the numerator's hedge, publishing "at least N retained requests
  // the engine evaluated" for an exact non-retained-row count on every
  // censored page, while the metric grid printed the same number exactly, and
  // this guard's `(?:retained )?` tolerance passed both. The qualifier is now
  // forbidden in the denominator position, and censored divergent lead arms
  // are counted separately so the censored branch cannot silently go
  // unexercised.
  const reportsDir = path.join(process.cwd(), "public", "reports");
  let divergentLeadArms = 0;
  let censoredDivergentLeadArms = 0;
  for (const file of readdirSync(reportsDir)) {
    if (!file.endsWith(".json") || file.includes("provenance") || file === "index.json") continue;
    let wire: Record<string, any>;
    try {
      wire = JSON.parse(readFileSync(path.join(reportsDir, file), "utf8"));
    } catch {
      continue;
    }
    if (wire.schemaVersion !== 2) continue;
    const view = viewFromV2(
      wire as Parameters<typeof viewFromV2>[0],
      wire.schemaRevision === 1 ? 1 : 2
    );
    const lead = displayRunView(view);
    const shields = lead.verificationFacts?.shields;
    if (!shields || !shields.engineLoaded || shields.requestsEvaluated === 0) continue;
    const matched = shields.applied ? shields.requestsActuallyBlocked : shields.requestsMatched;
    if (matched <= 0) continue;
    const retained = lead.counts.totalRequests;
    // A failed-load report renders no shields card at all; that is not this
    // guard's subject, and the non-empty assertion below still catches a
    // corpus where the card never renders anywhere.
    const card = buildFindings(view, null).find((finding) => finding.id === "shields-blocked");
    if (!card) continue;
    if (shields.applied) {
      assert.doesNotMatch(
        card.title,
        new RegExp(`of ${formatCount(retained)}\\b`),
        `${file}: a simulated block count states no denominator, and must never borrow the ${retained} retained`
      );
      continue;
    }
    if (shields.requestsEvaluated === retained) continue;
    divergentLeadArms += 1;
    if (buildReportFacts(view).display.evidence.requests.state === "censored") {
      censoredDivergentLeadArms += 1;
    }
    assert.match(
      card.title,
      new RegExp(`\\bof ${formatCount(shields.requestsEvaluated)} requests? the engine evaluated`),
      `${file}: must divide by the ${shields.requestsEvaluated} evaluated, exactly and unqualified, not the ${retained} retained`
    );
    // The token immediately before "the engine evaluated" is the denominator.
    // It must never carry the retained-rows hedge: that qualifier belongs to
    // the numerator, which is recounted from retained rows, and only there.
    assert.doesNotMatch(
      card.title,
      /retained requests? the engine evaluated|(?:at least |≥)[\d,]+ requests? the engine evaluated/,
      `${file}: the evaluated denominator is an exact route-time counter, never a retained-row count`
    );
    assert.doesNotMatch(
      card.title,
      new RegExp(`\\b${formatCount(matched)} of ${formatCount(retained)}\\b`),
      `${file}: the retained total must never be the match denominator`
    );
  }

  assert.ok(
    divergentLeadArms > 0,
    "no committed wire's lead arm distinguishes evaluated from retained; this guard would be vacuous"
  );
  assert.ok(
    censoredDivergentLeadArms > 0,
    "no committed divergent lead arm is censored; the hedged-denominator assertions would be vacuous"
  );
});

test("Shields ratio counts publish with en-US grouping, never raw digits", () => {
  // The corpus guard above reuses formatCount for its expected numbers, and
  // committed evaluated counts may never reach four digits (none had when
  // this was written), so only a synthetic wire dependably pins the grouped
  // form against literals. Without this,
  // a formatter regression to raw digits would agree with itself in the
  // corpus guard and pass. The fixture's raw digits (2416) and the expected
  // literal ("2,416") deliberately differ, so the assertion cannot agree
  // with the fixture by construction.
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
  const card = byId(buildFindings(viewFromV2(wire, 2), null), "shields-blocked");
  assert.match(card.title, /\b1,204 of 2,416 requests the engine evaluated/);
  assert.doesNotMatch(card.title, /\b(?:1204|2416)\b/, "counts must group thousands, never print raw digits");
  assert.doesNotMatch(card.title, /\bof 3,000\b/, "the retained total must never be the match denominator");

  // The applied:true lead arm the corpus cannot currently exercise: the
  // simulated title states the blocked count alone.
  const simulated = makePublicSingleReportV2R2();
  simulated.run.verificationFacts = {
    shields: {
      method: "shields-engine-status@1",
      engineLoaded: true,
      applied: true,
      requestsEvaluated: 2416,
      requestsMatched: 0,
      requestsActuallyBlocked: 1204,
      phaseId: 0
    }
  };
  simulated.run.summary = {
    ...simulated.run.summary,
    counts: { ...simulated.run.summary.counts, totalRequests: 3000, shieldsBlockedRequests: 1204 }
  };
  const simulatedCard = byId(buildFindings(viewFromV2(simulated, 2), null), "shields-blocked");
  assert.match(simulatedCard.title, /blocking engine stopped 1,204 /);
  assert.doesNotMatch(
    simulatedCard.title,
    /\bof\b/,
    "a simulated block count states no denominator at all"
  );
});

test("a censored run hedges only the Shields numerator, never the evaluated denominator", () => {
  // The numerator is recounted from retained request rows, so on a censored
  // run it is a floor and the "at least ... retained" hedge is honest there.
  // The denominator is the engine's own route-time evaluation counter, which
  // request-capture censoring cannot truncate, so it is stated exactly:
  // hedging it published "at least N retained requests the engine evaluated"
  // about a count that is neither a floor nor a count of retained rows, while
  // the metric grid printed the same number exactly on the same page. The
  // fixture's raw digits (2416) and the expected literal ("2,416") differ by
  // construction, and the retained total (3000) differs from both counts.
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
  const card = byId(buildFindings(view, null), "shields-blocked");
  assert.match(
    card.title,
    /^At least 1,204 retained requests out of 2,416 requests the engine evaluated/,
    "the numerator keeps its retained-floor hedge and the denominator stays exact"
  );
  assert.doesNotMatch(
    card.title,
    /retained requests? the engine evaluated|(?:at least |≥)2,416/,
    "the evaluated denominator must never inherit the capture-loss hedge"
  );
});

test("a short policy read from a cross-check that did not wait for the policy is not established", () => {
  // Before policy-text-cross-check@9 the read could be the policy page's
  // shell: a 612-character Khan Academy read published "Google is not named"
  // over a 27,886-character policy that names it, and 688-character USA TODAY
  // Network shells listed every observed tracker. A short historical read
  // supports no omission; a settled read, or a long one, keeps its result.
  const cardFor = (version: string, policyTextLength: number) => {
    const report = makePublicSingleReportV2R2();
    const id = report.run.evidence.requests.length + 1;
    const tracker = findTrackerMatch("google-analytics.com");
    assert.equal(tracker?.entity, "Google");
    report.run.evidence.requests.push({
      id, url: "https://www.google-analytics.com/{seg}", domain: "www.google-analytics.com", method: "GET",
      resourceType: "script", status: 200, thirdParty: true, tracker, startedAtMs: 20 + id, phaseId: 0
    });
    report.run.evidence.privacyPolicy = {
      url: "https://news.example.com/privacy",
      claims: [],
      mentionedEntities: [],
      unmentionedEntities: ["Google"],
      policyTextLength
    };
    report.run.detectors["privacy-policy"] = { version, status: "complete", phaseId: 0 };
    return byId(buildFindings(viewFromV2(report, 2), null), "privacy-policy");
  };

  const shell = cardFor("policy-text-cross-check@8", 688);
  assert.equal(shell.title, "Privacy-policy cross-check not established");
  assert.equal(shell.methodology, true);
  assert.equal(shell.level, "info");
  assert.equal(shell.claim?.mode, "unavailable");
  assert.match(shell.lead, /held 688 characters of text, short enough to be the page before its policy loaded/);
  assert.equal(`${shell.title} ${shell.lead} ${shell.detail} ${shell.evidence}`.includes("Google"), false);
  assert.equal(shell.evidence, "Page recorded as the policy: https://news.example.com/privacy (688 characters of text); no policy text compared.");

  // The boundary, a long historical read, and every settled read keep the
  // recorded result.
  for (const [version, length] of [
    ["policy-text-cross-check@8", 3_000],
    ["policy-text-cross-check@8", 62_512],
    ["policy-text-cross-check@9", 688]
  ] as const) {
    const card = cardFor(version, length);
    assert.equal(card.title, "Tracking companies the privacy policy does not appear to name", `${version} ${length}`);
    assert.equal(card.claim?.mode, "presence", `${version} ${length}`);
  }
});

test("the reassuring badge says no flag was raised, not that nothing was observed", () => {
  // The "ok" level sits above cards that report what was observed: "Google
  // Analytics present, no remarketing signal" was badged "Nothing observed".
  assert.equal(REPORT_SEVERITY_LABELS.ok, "Not flagged");
  assert.equal(Object.values(REPORT_SEVERITY_LABELS).some((label) => /nothing observed/i.test(label)), false);
});

/**
 * Fails on a sanitizer token in reader text. The canonical report keeps typed
 * tokens for a hidden host label ("{label}"), hidden path segments ("{seg}",
 * "{n}") and a hidden query key or string ("[redacted]"); readers see "*" and
 * one ellipsis instead (displayHost and displayPublicUrl, lib/text-format.ts).
 */
function assertNoPrivacyTokens(where: string, values: readonly unknown[]) {
  const token =
    /\{(?:label|seg|n|invalid-host|invalid-url)\}|%7B(?:label|seg|n|invalid-host|invalid-url)%7D|\[redacted[^\]]*\]|%5Bredacted/i;
  for (const value of values) {
    if (typeof value === "string") assert.doesNotMatch(value, token, `${where} prints a sanitizer token: ${value}`);
  }
}

/** Every reason sentence the claim policy carries, pair and family alike. */
function claimPolicyReasons(view: ReportView): string[] {
  const { decision, pairComparison, familyDeltas } = view.claims;
  return [
    ...(decision?.reasons ?? []),
    ...Object.values(decision?.families ?? {}).flatMap((family) => family.reasons),
    ...(pairComparison?.reasons ?? []),
    ...Object.values(familyDeltas ?? {}).flatMap((gate) => gate.reasons)
  ];
}

test("cards print recorded hosts and URLs the way the evidence tables do", () => {
  // Each card that quotes a recorded host or URL, fed the sanitizer's tokens.
  // The corpus test reaches most of these; no committed report reaches the
  // site-root policy read, the services card's alias evidence, or a
  // requested-page mismatch.
  const policyCard = (url: string, policyTextLength: number) => {
    const result = makeResult({});
    result.privacyPolicy = { url, claims: [], mentionedEntities: [], unmentionedEntities: [], policyTextLength };
    return byId(buildFindings(viewFromV1Report(result), null), "privacy-policy");
  };
  const policyUrl = "https://{label}.example.org/{seg}/{n}/privacy";
  assert.match(policyCard(policyUrl, 5_000).evidence, /^Policy at https:\/\/\*\.example\.org\/…\/privacy; /);
  assert.match(
    policyCard(policyUrl, 500).evidence,
    /^Page recorded as the policy: https:\/\/\*\.example\.org\/…\/privacy \(500 characters of text\);/
  );
  assert.match(
    policyCard("https://{label}.example.org/", 5_000).evidence,
    /^Page recorded as the policy: https:\/\/\*\.example\.org\/ \(the site root\);/
  );

  const aliased: ScanResult = {
    ...makeResult({ thirdPartyDomains: 2, thirdPartyRequests: 4 }),
    cnameCloaks: [
      {
        host: "{label}.shop.example",
        cname: "{label}.{label}.eulerian.net",
        tracker: { domain: "eulerian.net", entity: "Eulerian", category: "advertising", confidence: "curated" }
      }
    ]
  };
  const aliasFindings = buildFindings(viewFromV1Report(aliased), null);
  assert.equal(
    byId(aliasFindings, "cname-cloaking").evidence,
    "DNS alias: *.shop.example → *.*.eulerian.net (Eulerian; catalog match)."
  );
  assert.equal(byId(aliasFindings, "third-party-services").evidence, "DNS alias: *.shop.example → *.*.eulerian.net (Eulerian).");

  const consentPlatform: DomainSummary = {
    domain: "{label}.cookieyes.com",
    requests: 1,
    thirdParty: true,
    tracker: null,
    statuses: [200],
    resourceTypes: ["script"]
  };
  assert.equal(
    byId(buildFindings(viewFromV1Report(makeResult({ domains: [consentPlatform] })), null), "consent-banner").evidence,
    "Consent platform detected via a request to *.cookieyes.com."
  );

  const keystroke = makeKeystrokeDetection(["plain"]);
  keystroke.evidence = { ...keystroke.evidence, recipients: ["{label}.arcgis.com", "{label}.{label}.collect.example"] };
  const keystrokeCard = byId(
    buildFindings(viewFromV1Report(makeResult({ fingerprintDetections: [keystroke] })), null),
    "keystroke-exfiltration"
  );
  assert.match(keystrokeCard.lead, / Recipients: \*\.arcgis\.com and \*\.\*\.collect\.example\. Encoding: plain\.$/);
  assert.equal(
    keystrokeCard.evidence,
    "Synthetic test value appeared in requests to *.arcgis.com and *.*.collect.example via plain."
  );

  // The comparison reasons are formatted where they are written
  // (lib/comparison-eligibility.ts), so the card and the panel agree.
  const elsewhere = makeResult({ firstPartyDomain: "{label}.blogspot.com" });
  elsewhere.conditions = {
    ...elsewhere.conditions,
    requestedUrl: "https://example.com/{seg}/{n}",
    finalUrl: "https://{label}.example.com/{seg}"
  };
  const pairView = viewFromV1Report(shieldsPair(makeResult({}), elsewhere));
  const comparisonCard = byId(buildFindings(pairView, null), "shields-comparison");
  assert.match(comparisonCard.lead, /landed on different sites \(example\.com vs \*\.blogspot\.com\)/);
  assert.match(comparisonCard.lead, /requested different pages \(https:\/\/example\.com\/ vs https:\/\/example\.com\/…\)/);
  assert.match(comparisonCard.lead, /ended on different pages \(https:\/\/example\.com\/ vs https:\/\/\*\.example\.com\/…\)/);
  assertNoPrivacyTokens("the claim policy", claimPolicyReasons(pairView));

  for (const finding of [...aliasFindings, keystrokeCard, comparisonCard, policyCard(policyUrl, 500)]) {
    assertNoPrivacyTokens(finding.id, Object.values(finding));
  }
});

/**
 * Journey audit gap 7. The bottom line's title had two forms over five levels,
 * so a "Worth checking" or "Context" label sat over "this visit has
 * review-worthy signals". The title now names its own level. The headline
 * banner's tone is not part of this: it stays the headline's own until the
 * headline and severity decisions are made.
 */
test("each level of the bottom line says what it means", () => {
  assert.equal(bottomLineSignalTitle("loud"), "Bottom line: this visit has review-worthy signals");
  assert.equal(bottomLineSignalTitle("warn"), "Bottom line: this visit has signals worth checking");
  // Context is a real observation: neither an all-clear nor review-worthy.
  assert.equal(bottomLineSignalTitle("info"), "Bottom line: this visit has signals, none ranked worth checking");
  for (const level of ["warn", "info"] as const) {
    assert.doesNotMatch(bottomLineSignalTitle(level), /review-worthy|few review signals/);
  }
});

test("every committed bottom line names its own level", async () => {
  const reportsDir = path.join(process.cwd(), "public", "reports");
  const files = readdirSync(reportsDir).filter((name) => /^[0-9]{8}-[0-9a-f]{32}\.json$/.test(name));
  assert.ok(files.length > 0, "no committed reports under public/reports; this test would be vacuous");
  const corpus = await loadCommittedCorpusStats();
  assert.ok(corpus);
  const levels = new Map<string, number>();
  for (const name of files) {
    const read = readStoredScanReport(JSON.parse(readFileSync(path.join(reportsDir, name), "utf8")));
    assert.equal(read.ok, true, name);
    if (!read.ok) continue;
    const view = toReportView(read.stored);
    const facts = buildReportFacts(view);
    const headline = buildReportHeadline(view, facts);
    const findings: Finding[] = buildFindings(view, corpus, facts, renderedEvidenceArm(view, headline));
    const bottomLine = findings.find((finding) => finding.id === "bottom-line");
    if (!bottomLine) continue;
    levels.set(bottomLine.level, (levels.get(bottomLine.level) ?? 0) + 1);
    if (/review-worthy/.test(bottomLine.title)) {
      assert.equal(bottomLine.level, "loud", `${name}: "${bottomLine.title}" under a ${bottomLine.level} label`);
    }
    if (bottomLine.level === "warn") assert.match(bottomLine.title, /worth checking/, name);
    if (bottomLine.level === "info" || bottomLine.level === "warn") {
      assert.doesNotMatch(bottomLine.title, /few review signals/, `${name}: an all-clear title over ${bottomLine.level}`);
    }
  }
  assert.ok(levels.size > 1, `the committed boards span only ${[...levels.keys()].join(", ")}`);
});

test("both headline banners keep the headline's own tone", () => {
  const source = (file: string) => readFileSync(path.join(process.cwd(), file), "utf8");
  // The report page's banner is in its summary, a component of its own that
  // a result on the homepage renders too.
  assert.match(source("app/_design/report-summary.tsx"), /<section className=\{`headline-banner tone-\$\{headline\.tone\}`\}/);
  const overview = source("app/_components/report-overview.tsx");
  const banner = overview.slice(overview.indexOf("export function HeadlineBanner"), overview.indexOf("// Module-level cache"));
  assert.match(banner, /className=\{`headline-banner tone-\$\{headline\.tone\}`\}/);
  assert.match(banner, /<ToneIcon tone=\{headline\.tone\} \/>/);
});

/** A card's limit is this approved sentence, taken whole from the card's own string. */
function assertWholeLimit(card: Finding, sentence: string) {
  assert.equal(card.limit?.sentence, sentence, `${card.id}: ${card.detail}`);
  assert.ok(card.limit);
  assert.equal(
    wholeLimitHoldsString(card.detail, card.limit),
    true,
    `${card.id}: the limit and the text behind it are not the card's string`
  );
}

/** A card's limit is this sentence written for it, with the card's full string behind it. */
function assertNewLimit(card: Finding, sentence: string) {
  assert.deepEqual(card.limit, { sentence, behind: [card.detail] }, `${card.id}: ${card.detail}`);
  assert.equal(cardSentences(card.detail).includes(sentence), false, `${card.id}: the string already holds the new sentence`);
}

test("an absence card's limit is its own sentence, or the sentence written for a string that states none", () => {
  const quiet = buildFindings(viewFromV1Report(makeResult()), null);
  // One-sentence strings: the sentence is the limit and nothing is behind it.
  for (const [id, sentence] of [
    ["third-party-cookies", WHOLE_FINDING_LIMITS.cookiesNoneObserved],
    ["fingerprint-apis", WHOLE_FINDING_LIMITS.fingerprintNoneObserved],
    ["named-platforms", WHOLE_FINDING_LIMITS.platformsNoneRecorded]
  ] as const) {
    const card = byId(quiet, id);
    assertWholeLimit(card, sentence);
    assert.deepEqual(card.limit?.behind, [], id);
    assert.equal(card.detail, sentence, id);
  }
  // Strings that restate the claim: the new sentence, in front of all of it.
  const analytics = byId(quiet, "ga-remarketing");
  assert.equal(analytics.detail, "Neither Google Analytics nor its remarketing sync was observed in this visit.");
  assertNewLimit(analytics, NEW_FINDING_LIMITS.analyticsNone);
  const services = byId(quiet, "third-party-services");
  assert.equal(services.detail, "No known operator or catalog entity was matched.");
  assertNewLimit(services, NEW_FINDING_LIMITS.servicesNoneMatched);
  // The bottom line by how its severity was set: fixed thresholds here, a
  // cohort once the corpus ranks the visit.
  const unranked = byId(quiet, "bottom-line");
  assertWholeLimit(unranked, WHOLE_FINDING_LIMITS.bottomLineFixedThresholds);
  assert.deepEqual(unranked.limit?.behind, ["The request log, domain table, and methodology remain below for verification."]);
  const ranked = byId(buildFindings(viewFromV1Report(makeResult()), makeCorpus(60)), "bottom-line");
  assert.ok(ranked.benchmarkScope, "the fixture is not ranked against the corpus");
  assertNewLimit(ranked, NEW_FINDING_LIMITS.bottomLineRanked);
});

test("a presence card's limit is taken whole, with the rest of its string behind it in order", () => {
  const busy = buildFindings(
    viewFromV1Report(
      makeResult({
        domains: [makeTrackerDomain("google-analytics.com", 6, "Google", "analytics")],
        thirdPartyRequests: 6,
        thirdPartyDomains: 1,
        thirdPartyCookies: 3,
        fingerprintEvents: 2
      })
    ),
    null
  );
  const services = byId(busy, "third-party-services");
  assertWholeLimit(services, WHOLE_FINDING_LIMITS.servicesCatalogMatch);
  // The first sentence is the limit; every later sentence is behind it.
  assert.equal(services.detail, `${WHOLE_FINDING_LIMITS.servicesCatalogMatch} ${services.limit?.behind[0]}`);
  assertWholeLimit(byId(busy, "named-platforms"), WHOLE_FINDING_LIMITS.platformsMatched);
  const cookies = byId(busy, "third-party-cookies");
  assertWholeLimit(cookies, WHOLE_FINDING_LIMITS.cookiesPresent);
  // The last sentence is the limit; the one before it is behind it.
  assert.deepEqual(cookies.limit?.behind, [
    "The scanner observed cookie metadata whose domain crossed the scanned site's registrable-domain boundary."
  ]);
  // The fixture discloses "test", which records no methodology token.
  assertWholeLimit(byId(busy, "fingerprint-apis"), WHOLE_FINDING_LIMITS.fingerprintCallsScopeUnknown);
  // Analytics on record and no sync: a string that restates the claim.
  const analytics = byId(busy, "ga-remarketing");
  assert.equal(analytics.title, "Google Analytics present, no remarketing signal");
  assertNewLimit(analytics, NEW_FINDING_LIMITS.analyticsNoSync);

  // The typing test, the DNS aliases and the consent tooling.
  const typed = byId(
    buildFindings(viewFromV1Report(makeResult({ fingerprintDetections: [makeKeystrokeDetection(["plain"])] })), null),
    "keystroke-exfiltration"
  );
  assertWholeLimit(typed, WHOLE_FINDING_LIMITS.typedValueRecoverable);
  assert.deepEqual(typed.limit?.behind, [
    "The synthetic value appeared in a recoverable form (plain). The scanner types only synthetic values and never submits the form."
  ]);
  const aliased: ScanResult = {
    ...makeResult({ firstPartyDomain: "shop.example" }),
    cnameCloaks: [
      {
        host: "metrics.shop.example",
        cname: "edge.tracker.example",
        tracker: { domain: "tracker.example", entity: "Adobe", category: "analytics", confidence: "curated" }
      }
    ]
  };
  assertWholeLimit(byId(buildFindings(viewFromV1Report(aliased), null), "cname-cloaking"), WHOLE_FINDING_LIMITS.dnsAliases);
  const frameworkDomain: DomainSummary = {
    domain: "mysite.mgr.consensu.org",
    requests: 2,
    thirdParty: true,
    tracker: null,
    statuses: [200],
    resourceTypes: ["script"]
  };
  // One string, two claims: the limit follows what the card claims.
  const toolingOnly = byId(buildFindings(viewFromV1Report(makeResult({ domains: [frameworkDomain] })), null), "consent-banner");
  assertWholeLimit(toolingOnly, WHOLE_FINDING_LIMITS.consentToolingOnly);
  const toolingAndTrackers = byId(
    buildFindings(
      viewFromV1Report(makeResult({ domains: [frameworkDomain, makeTrackerDomain("ads.example", 3, "AdCo", "advertising")] })),
      null
    ),
    "consent-banner"
  );
  assertWholeLimit(toolingAndTrackers, WHOLE_FINDING_LIMITS.consentToolingAndTrackers);
  assert.equal(toolingOnly.detail, toolingAndTrackers.detail);

  // A listener registration on record.
  const listener = byId(
    buildFindings(viewFromV1Report(makeResult({ fingerprintDetections: [makeSessionRecordingDetection()] })), null),
    "session-recording-input-monitoring"
  );
  assertWholeLimit(listener, WHOLE_FINDING_LIMITS.listenerSignal);
});

test("the Tag Manager card names its subject, and the policy card's limit follows what the card claims", () => {
  // Tag Manager with no Analytics request: the string's second sentence opens
  // "It". The limit names Tag Manager, and the first sentence is behind it.
  const tagManager = byId(
    buildFindings(
      viewFromV1Report(makeResult({ domains: [makeTrackerDomain("www.googletagmanager.com", 2, "Google", "tag management")] })),
      null
    ),
    "ga-remarketing"
  );
  assert.equal(tagManager.title, "Google Tag Manager loaded, no Analytics request recorded");
  assert.equal(
    tagManager.detail,
    `Tag Manager is a loader. ${NAMED_FINDING_LIMITS.analyticsTagManagerOnly.inString}`,
    "the card's own string still holds the sentence with its pronoun"
  );
  assert.deepEqual(tagManager.limit, {
    sentence: NAMED_FINDING_LIMITS.analyticsTagManagerOnly.sentence,
    behind: ["Tag Manager is a loader."]
  });

  // One policy string, two claims. Where a statement was checked and not
  // contradicted, the limit is how little is checked, in front of all of it.
  const policyResult = (claims: NonNullable<ScanResult["privacyPolicy"]>["claims"]) => {
    const result = makeResult({});
    result.pixelEvents = [];
    result.privacyPolicy = {
      url: "https://example.com/privacy",
      claims,
      mentionedEntities: [],
      unmentionedEntities: [],
      policyTextLength: 5000
    };
    return result;
  };
  const checked = byId(
    buildFindings(
      viewFromV1Report(policyResult([{ kind: "no-selling-or-sharing", quote: "We do not sell or share your personal information." }])),
      null
    ),
    "privacy-policy"
  );
  assert.equal(checked.title, "Privacy policy read; no checked statement contradicted");
  assertNewLimit(checked, NEW_FINDING_LIMITS.policyNothingContradicted);
  assert.ok(cardSentences(checked.detail).includes(WHOLE_FINDING_LIMITS.policyChecksMade), "the full string is behind it");
  // Where nothing could be checked, the same string keeps its own sentence.
  const unchecked = byId(buildFindings(viewFromV1Report(policyResult([])), null), "privacy-policy");
  assert.equal(unchecked.title, "Privacy policy read; it made no statement this scan can check");
  assert.equal(unchecked.detail, checked.detail);
  assertWholeLimit(unchecked, WHOLE_FINDING_LIMITS.policyChecksMade);
});

test("a comparison card's limit is taken whole from its own string", () => {
  const neither = (mode: "accept-all" | "reject-all") => ({
    ...makeResult({ firstPartyDomain: "shop.example", thirdPartyRequests: 18 }),
    consentInteraction: { mode, clicked: false }
  });
  const consent = byId(
    buildFindings(viewFromV1Report(consentPair(neither("accept-all"), neither("reject-all"))), null),
    "consent-comparison"
  );
  assert.equal(consent.title, "No consent control activation was recorded in either visit");
  assertWholeLimit(consent, WHOLE_FINDING_LIMITS.consentNoActivation);

  // A Shields or GPC pair, conclusive or not, carries one of its three limits.
  const pairLimits: readonly string[] = [
    WHOLE_FINDING_LIMITS.comparisonNoClaim,
    WHOLE_FINDING_LIMITS.shieldsComparisonChanged,
    WHOLE_FINDING_LIMITS.shieldsComparisonNoChange
  ];
  const shields = byId(
    buildFindings(viewFromV1Report(shieldsPair(makeResult({ thirdPartyRequests: 9 }), makeResult({ thirdPartyRequests: 4 }))), null),
    "shields-comparison"
  );
  assert.ok(shields.limit && pairLimits.includes(shields.limit.sentence), shields.detail);
  assertWholeLimit(shields, shields.limit.sentence);
  const gpc = byId(buildFindings(viewFromV1Report(gpcPair(makeResult(), makeResult())), null), "gpc-comparison");
  if (/not conclusive|no comparable delta/.test(gpc.title)) {
    assertWholeLimit(gpc, WHOLE_FINDING_LIMITS.comparisonNoClaim);
    assert.deepEqual(gpc.limit?.behind, []);
  } else {
    // An eligible GPC pair's strings have no approved limit.
    assert.equal(gpc.limit, undefined);
  }
});

test("where evidence was cut short, an absence card's limit is the cut-short sentence", () => {
  const capped: ScanResult = {
    ...makeResult({ totalRequests: 1200 }),
    warnings: ["The scan stopped loading additional response bytes after reaching the 64 MiB aggregate response-byte budget."]
  };
  const board = buildFindings(viewFromV1Report(capped), null);
  let cutShort = 0;
  for (const card of board) {
    const sentences = cardSentences(card.detail);
    if (sentences[sentences.length - 1] !== CUT_SHORT_LIMIT) {
      assert.notEqual(card.limit?.sentence, CUT_SHORT_LIMIT, card.id);
      continue;
    }
    assert.notEqual(card.claim?.mode, "presence", `${card.id}: the fixture's cut-short cards claim absences`);
    assertWholeLimit(card, CUT_SHORT_LIMIT);
    // The card's ordinary sentence is now first in the text behind the line.
    assert.equal(card.limit?.behind[0], sentences.slice(0, -1).join(" "), card.id);
    cutShort += 1;
  }
  assert.ok(cutShort >= 3, `only ${cutShort} cut-short absence cards on the capped fixture`);
  // No sentence written new stands over a hedged absence.
  for (const card of board) {
    assert.equal((Object.values(NEW_FINDING_LIMITS) as string[]).includes(card.limit?.sentence ?? ""), false, card.id);
  }
});

test("a vendor-only session card and a services card that named no host take their own sentences", () => {
  // A session-replay vendor's request with no listener on record: the limit
  // is what a domain match proves, never the listener sentence.
  const vendorBoard = buildFindings(
    viewFromV1Report(makeResult({ domains: [makeTrackerDomain("replay.example", 2, "Crazy Egg", "session replay")] })),
    null
  );
  const vendorOnly = byId(vendorBoard, "session-recording-input-monitoring");
  assert.equal(vendorOnly.title, "Session-replay vendor observed");
  assert.equal(
    vendorOnly.detail,
    `Catalog labels include session-replay or behavior-analytics services: Crazy Egg. ${WHOLE_FINDING_LIMITS.sessionVendorDomainMatch} Treat this card as a review prompt rather than proof.`
  );
  assertWholeLimit(vendorOnly, WHOLE_FINDING_LIMITS.sessionVendorDomainMatch);
  assert.deepEqual(vendorOnly.limit?.behind, [
    "Catalog labels include session-replay or behavior-analytics services: Crazy Egg. Treat this card as a review prompt rather than proof."
  ]);
  // The services card of the same visit prints the same sentence, behind its
  // own limit: the sentence is the limit of the session card alone.
  const vendorServices = byId(vendorBoard, "third-party-services");
  assertWholeLimit(vendorServices, WHOLE_FINDING_LIMITS.servicesCatalogMatch);
  assert.ok(cardSentences(vendorServices.limit?.behind[0] ?? "").includes(WHOLE_FINDING_LIMITS.sessionVendorDomainMatch));

  // Third-party hosts nothing could name, and no service named: the sentence
  // that counts them is the limit, in each form that was approved.
  const noneMatched = "No known operator or catalog entity was matched.";
  const coverage = "That is a limit of identity coverage, not evidence about the site.";
  for (const [hosts, sentence] of [
    [
      ["cdn.unknown-operator.example"],
      "This scan could not identify the 1 third-party host recorded here, so it cannot say who operates it."
    ],
    [
      ["cdn.unknown-operator.example", "img.other-unknown.example"],
      "This scan could not identify 2 of the 2 third-party hosts recorded here, so it cannot say who operates them."
    ]
  ] as const) {
    const unnamed = byId(
      buildFindings(viewFromV1Report(makeResult({ domains: hosts.map((host) => recordedHost(host)) })), null),
      "third-party-services"
    );
    assert.equal(unnamed.detail, `${noneMatched} ${sentence} ${coverage}`);
    assert.match(sentence, FORMED_FINDING_LIMITS.servicesHostsUnidentified);
    assertWholeLimit(unnamed, sentence);
    assert.deepEqual(unnamed.limit?.behind, [`${noneMatched} ${coverage}`]);
  }

  // A card that names a service keeps its own limit, and the sentence that
  // counts the unnamed host stays behind it. That sentence says "1 of the 2",
  // a form that was not approved as a limit anywhere.
  const mixed = byId(
    buildFindings(
      viewFromV1Report(
        makeResult({
          domains: [
            makeTrackerDomain("google-analytics.com", 6, "Google", "analytics"),
            recordedHost("cdn.unknown-operator.example")
          ],
          thirdPartyRequests: 8,
          thirdPartyDomains: 2
        })
      ),
      null
    ),
    "third-party-services"
  );
  assertWholeLimit(mixed, WHOLE_FINDING_LIMITS.servicesCatalogMatch);
  const counted = cardSentences(mixed.limit?.behind[0] ?? "").find((sentence) => sentence.startsWith("This scan could not identify "));
  assert.equal(counted, "This scan could not identify 1 of the 2 third-party hosts recorded here, so it cannot say who operates it.");
  assert.doesNotMatch(counted ?? "", FORMED_FINDING_LIMITS.servicesHostsUnidentified);

  // Cut short, the same card claims an absence over partial evidence, and the
  // cut-short sentence is its limit with the counted hosts behind it.
  const cappedUnnamed = byId(
    buildFindings(
      viewFromV1Report({
        ...makeResult({ totalRequests: 1200, domains: [recordedHost("cdn.unknown-operator.example")] }),
        warnings: ["The scan stopped loading additional response bytes after reaching the 64 MiB aggregate response-byte budget."]
      }),
      null
    ),
    "third-party-services"
  );
  assertWholeLimit(cappedUnnamed, CUT_SHORT_LIMIT);
  assert.match(cappedUnnamed.limit?.behind[0] ?? "", /^No known operator or catalog entity was matched\. This scan could not identify the 1 third-party host /);
});

test("a card with no approved limit carries none and keeps its full string", () => {
  // An error page: every absence card gains a scope sentence and loses its
  // limit, and the error bottom line never had one.
  const refused = buildFindings(viewFromV1Report(makeResult({ status: 403 })), null);
  const scope = "The page returned HTTP 403, so this absence describes an error or block page, not the site.";
  let hedged = 0;
  for (const card of refused) {
    if (card.id === "bottom-line") {
      assert.equal(card.limit, undefined, "the error bottom line");
      continue;
    }
    if (card.claim?.mode !== "qualified-absence") continue;
    assert.equal(card.limit, undefined, `${card.id}: a limit over a hedged absence`);
    assert.ok(card.detail.endsWith(scope), `${card.id}: ${card.detail}`);
    hedged += 1;
  }
  assert.ok(hedged >= 4, `only ${hedged} hedged absence cards on the error fixture`);

  // A hashed typed value: a string of its own, not the approved one.
  const hashed = byId(
    buildFindings(viewFromV1Report(makeResult({ fingerprintDetections: [makeKeystrokeDetection(["sha256"])] })), null),
    "keystroke-exfiltration"
  );
  assert.match(hashed.detail, /^The synthetic value was hashed \(sha256\) before being sent\. /);
  assert.equal(hashed.limit, undefined);
  // The recoverable form with a recipient in the site's own organization:
  // the sentence about that recipient was on no approved card.
  const ownRecipient = byId(
    buildFindings(
      viewFromV1Report(
        makeResult({
          firstPartyDomain: "youtube.com",
          fingerprintDetections: [
            {
              kind: "keystroke-exfiltration",
              heuristic: "input-sentinel-exfiltration-v1",
              count: 1,
              evidence: { recipients: ["www.google.com"], encodings: ["plain"], fieldsTyped: 2, fieldTypes: ["search"] }
            }
          ]
        })
      ),
      null
    ),
    "keystroke-exfiltration"
  );
  assert.match(ownRecipient.detail, / Of the recipient domains, 1 belongs to the site's same reviewed organization, /);
  assert.ok(cardSentences(ownRecipient.detail).includes(WHOLE_FINDING_LIMITS.typedValueRecoverable));
  assert.equal(ownRecipient.limit, undefined);

  // An inconclusive before/after pair prints the sentence the Shields and GPC
  // cards carry as their limit, and it is approved for those two cards only.
  const beforeAfter = buildFindings(
    viewFromV1Report(createTemporalComparisonReport(makeResult(), makeResult())),
    null
  ).find((card) => card.id === "temporal-comparison");
  assert.ok(beforeAfter, "the before/after fixture is conclusive, so its inconclusive card went unchecked");
  assert.equal(beforeAfter.detail, WHOLE_FINDING_LIMITS.comparisonNoClaim);
  assert.equal(beforeAfter.limit, undefined);

  // The remarketing sync on record: a string of its own, with no approved limit.
  const remarketing = byId(
    buildFindings(
      viewFromV1Report(
        makeResult({
          domains: [
            makeTrackerDomain("www.google-analytics.com", 4, "Google", "analytics"),
            makeTrackerDomain("stats.g.doubleclick.net", 1, "Google", "advertising")
          ],
          thirdPartyRequests: 5,
          thirdPartyDomains: 2
        })
      ),
      null
    ),
    "ga-remarketing"
  );
  assert.equal(remarketing.title, "Google Analytics remarketing signal detected");
  assert.equal(remarketing.limit, undefined);

  // A bottom line that is not ranked for a reason of its own: that sentence
  // has no approved limit, and the ranked string's sentence is not for it.
  const consentVisit = (mode: "accept-all" | "reject-all") => ({
    ...makeResult({ firstPartyDomain: "shop.example", thirdPartyRequests: 18 }),
    consentInteraction: { mode, clicked: false }
  });
  const consentBottomLine = byId(
    buildFindings(viewFromV1Report(consentPair(consentVisit("accept-all"), consentVisit("reject-all"))), makeCorpus(60)),
    "bottom-line"
  );
  assert.match(consentBottomLine.detail, / A visit asked to make a consent choice is outside the population the corpus percentiles describe, /);
  assert.equal(consentBottomLine.benchmarkScope, undefined);
  assert.equal(consentBottomLine.limit, undefined);

  // A one-sided consent pair.
  const clicked = { ...makeResult({ firstPartyDomain: "shop.example", thirdPartyRequests: 20 }), consentInteraction: { mode: "accept-all" as const, clicked: true, cmp: "Cookiebot" } };
  const unclicked = { ...makeResult({ firstPartyDomain: "shop.example", thirdPartyRequests: 18 }), consentInteraction: { mode: "reject-all" as const, clicked: false } };
  const oneSided = byId(buildFindings(viewFromV1Report(consentPair(clicked, unclicked)), null), "consent-comparison");
  assert.match(oneSided.title, /^Only the Accept all control's activation was recorded$/);
  assert.equal(oneSided.limit, undefined);
});

test("a session-replay card with no listener detection describes only the vendor request", () => {
  // Committed, ledger-pinned Shields pair: the visit holds a request to a
  // catalogued session-replay vendor and no session-recording or
  // input-monitoring detection. The card may not describe listener or
  // call-chain evidence, or say the page was shown to be instrumented.
  const vendorOnly = ledgerPinnedReportView("20260721-72ac377bd89ac9f16ce42c9e835e50a0");
  const vendorRun = vendorOnly.runs.find((run) => run.label === "baseline");
  assert.deepEqual(
    (vendorRun?.evidence.fingerprintDetections ?? []).filter(
      (detection) => detection.kind === "session-recording" || detection.kind === "input-monitoring"
    ),
    []
  );
  const vendorCard = byId(buildFindings(vendorOnly, null, undefined, "baseline"), "session-recording-input-monitoring");
  assert.equal(vendorCard.title, "Session-replay vendor observed");
  assert.equal(
    vendorCard.detail,
    "Catalog labels include session-replay or behavior-analytics services: Crazy Egg. The domain match alone does not prove that a recording occurred. Treat this card as a review prompt rather than proof."
  );
  // The same two sentences the third-party services card prints on this visit.
  assert.ok(
    byId(buildFindings(vendorOnly, null, undefined, "baseline"), "third-party-services").detail.includes(
      vendorCard.detail.slice(0, vendorCard.detail.indexOf(" Treat this card"))
    )
  );

  // A card with a listener detection keeps its text.
  const listener = ledgerPinnedReportView("20260702-3f5a6e84e5855df1ffd486d5f2067bd4");
  const listenerCard = byId(buildFindings(listener, null, undefined, "baseline"), "session-recording-input-monitoring");
  assert.match(listenerCard.title, /^Input-monitoring signal involving /);
  assert.match(listenerCard.detail, /^This is a behavioral instrumentation signal from listener registration, /);
  assert.match(listenerCard.detail, / Treat this card as a review prompt rather than proof\.$/);
});

test("sentences that name one operator or one third-party host agree in number", () => {
  // Three committed, ledger-pinned reports. Each printed a plural verb or
  // "of the 1" for a single name or host.
  const sameOrganization = byId(
    buildFindings(ledgerPinnedReportView("20260721-953d702b56e5ad38c4a6061e61a16149"), null, undefined, "baseline"),
    "third-party-services"
  );
  assert.equal(
    sameOrganization.lead,
    "Google was named across a registrable-domain boundary, but the reviewed ownership map groups it with the site rather than an outside company."
  );
  assert.match(sameOrganization.detail, / identified an operator for the 1 third-party domain recorded here using /);
  const outsideName = byId(
    buildFindings(ledgerPinnedReportView("20260721-4273aca23e2843746c105fea36a8ebee"), null, undefined, "baseline"),
    "third-party-services"
  );
  assert.equal(
    outsideName.lead,
    "Google was named by consent-platform signatures, reviewed ownership, or CNAME evidence without being classified as a tracking service."
  );
  const unidentified = byId(
    buildFindings(ledgerPinnedReportView("20260721-0939ef51d787a9a482f84c99ad3e0967"), null, undefined, "baseline"),
    "third-party-services"
  );
  assert.match(unidentified.detail, / could not identify the 1 third-party host recorded here, so it cannot say who operates it\./);
  for (const card of [sameOrganization, outsideName, unidentified]) {
    assert.doesNotMatch(`${card.lead} ${card.detail}`, /of the 1 |^\S+ were named /);
  }
});

test("no card title or sentence opens with a lower-case count phrase", () => {
  // A censored count reads "at least N retained ...". Four committed,
  // ledger-pinned visits with a censored request log reach every such opening
  // the corpus holds: the Shields title and lead, and the evidence lines of
  // the bottom line, third-party services and named platforms cards.
  const openings: string[] = [];
  for (const id of [
    "20260702-3f5a6e84e5855df1ffd486d5f2067bd4",
    "20260721-55dfd80888e8fa2ef4cb5fecf58e3ae4",
    "20260721-4273aca23e2843746c105fea36a8ebee",
    "20260721-722b781436baf376d058b0179c1c71cf"
  ]) {
    for (const card of buildFindings(ledgerPinnedReportView(id), null, undefined, "baseline")) {
      for (const text of [card.title, card.lead, card.detail, card.evidence]) {
        for (const sentence of (text ?? "").split(/(?<=[.!?]) +/)) {
          assert.doesNotMatch(sentence, /^at least /, `${id} ${card.id}: ${sentence}`);
          if (/^At least /.test(sentence)) openings.push(`${card.id}: ${sentence.replace(/[\d,]+/g, "N")}`);
        }
      }
    }
  }
  const shapes = new Set(openings);
  for (const expected of [
    "shields-blocked: At least N retained requests matched Brave Shields filter lists",
    "bottom-line: At least N retained requests observed in one controlled visit.",
    "named-platforms: At least N retained requests to these platforms.",
    "named-platforms: At least N retained cross-site hosts seen overall.",
    "named-platforms: At least N retained cross-site requests mapped to a reviewed same-organization domain family."
  ]) {
    assert.ok(shapes.has(expected), `${expected}\n${[...shapes].join("\n")}`);
  }
  assert.ok([...shapes].some((shape) => /^shields-blocked: At least N retained requests matched the default filter lists/.test(shape)));
  assert.ok([...shapes].some((shape) => /^third-party-services: At least N retained cross-site requests across at least N retained third-party hosts\.$/.test(shape)));
});

function keystrokeReport(recipients: string[], encodings: string[]) {
  return viewFromV1Report(
    makeResult({
      firstPartyDomain: "shop.example",
      fingerprintDetections: [
        {
          kind: "keystroke-exfiltration",
          heuristic: "input-sentinel-exfiltration-v1",
          count: 1,
          evidence: { recipients, encodings, fieldsTyped: 1, fieldTypes: ["email"] }
        }
      ]
    })
  );
}

test("one base64 occurrence is shown as one encoding on every surface of the synthetic-input card", () => {
  const card = byId(buildFindings(keystrokeReport(["collect.example"], ["base64", "base64url"]), null), "keystroke-exfiltration");
  assert.match(card.lead, /Encoding: base64\.$/);
  assert.match(card.detail, /^The synthetic value appeared in a recoverable form \(base64\)\./);
  assert.equal(card.evidence, "Synthetic test value appeared in requests to collect.example via base64.");
  // A URL-safe match alone is its own form.
  const urlSafe = byId(buildFindings(keystrokeReport(["collect.example"], ["base64url"]), null), "keystroke-exfiltration");
  assert.match(urlSafe.lead, /Encoding: base64url\.$/);
});

test("with several recipients and both hashed and readable forms, no recipient is credited with one form", () => {
  // The audit's controlled example (owner packet A-03).
  const view = keystrokeReport(["a-plain.example", "b-hash.example"], ["plain", "sha256"]);
  const headline = buildReportHeadline(view);
  assert.equal(headline.headline, "shop.example sent synthetic form input to 2 cross-site domains before submission, at least once as a one-way hash.");
  assert.ok(
    headline.subhead.startsWith(
      "The scanner's unique test value appeared in requests to a-plain.example and b-hash.example without form submission, as plain text and as a sha256 hash. This report does not record which recipient received which form."
    ),
    headline.subhead
  );
  assert.equal(headline.tone, "alarm");
  const card = byId(buildFindings(view, null), "keystroke-exfiltration");
  assert.equal(card.title, "Synthetic form input appeared in requests to 2 cross-site domains before submission, at least once as a hash");
  assert.ok(
    card.detail.startsWith(
      "The synthetic value appeared as a one-way hash (sha256) and in a recoverable form (plain). This report does not record which recipient received which form."
    ),
    card.detail
  );
  assert.equal(card.level, "loud");
  assert.equal(
    card.lead,
    "When the scanner typed a unique test value into 1 form field, that value appeared in requests to 2 cross-site domains without the form being submitted. Recipients: a-plain.example and b-hash.example. Encodings: plain and sha256."
  );
  assertTextSentencesAtMost("the unpaired lead", card.lead, MAX_CARD_SENTENCE_WORDS);
  for (const [recipients, encodings] of [[["a.example", "b.example"], ["sha256"]], [["a.example"], ["plain", "sha256"]]]) {
    const paired = byId(buildFindings(keystrokeReport(recipients, encodings), null), "keystroke-exfiltration");
    assert.match(paired.lead, /, a one-way hash of that value appeared in requests to /);
  }
  // Every leak hashed, or one recipient: the forms can be stated as before.
  const allHashed = buildReportHeadline(keystrokeReport(["a.example", "b.example"], ["sha256"]));
  assert.equal(allHashed.headline, "shop.example sent a hashed form of synthetic input to 2 cross-site domains before submission.");
  const single = byId(buildFindings(keystrokeReport(["a.example"], ["plain", "sha256"]), null), "keystroke-exfiltration");
  assert.equal(single.title, "A hashed form of synthetic input appeared in requests to 1 cross-site domain before submission");
  assert.ok(single.detail.startsWith("The synthetic value appeared as a one-way hash (sha256) and in a recoverable form (plain). The report"), single.detail);
});

test("a policy read that stored its full list of unnamed companies discloses the observed companies it never checked", () => {
  // The owner packet's example (A-11), on the frozen copy.
  const npr = byId(buildFindings(frozenReportView("20261019-35a2deb55fb041d4989532b0c0690449"), null), "privacy-policy");
  const unchecked = "This read checked at most 12 unnamed companies, so 9 more observed tracking companies were not checked: LinkedIn, Lotame and StackAdapt, plus 6 others.";
  assert.equal(
    npr.evidence,
    `Policy at https://www.npr.org/…/privacy-policy; 0 checkable statements matched; 2 named in the policy, of 8 checked tracking companies with a known result. Policy mentions of Magnite, Amazon Ads and Index Exchange, plus 3 others are unknown because the historical alias matcher was incomplete. ${unchecked}`
  );
  assert.ok(npr.lead.endsWith(` ${unchecked}`), npr.lead);

  // Synthetic reads: two observed companies, one of them in neither stored list.
  const read = (unmentionedCount: number) => {
    const result = makeResult({
      domains: [makeTrackerDomain("ads.example.net", 2, "Criteo", "advertising"), makeTrackerDomain("pixel.example.org", 2, "Example Pixel", "advertising")],
      thirdPartyRequests: 4,
      thirdPartyDomains: 2
    });
    result.privacyPolicy = {
      url: "https://example.com/privacy",
      claims: [],
      mentionedEntities: [],
      unmentionedEntities: ["Criteo", ...Array.from({ length: unmentionedCount - 1 }, (_, index) => `Unobserved Company ${index + 1}`)],
      policyTextLength: 5000
    };
    return byId(buildFindings(viewFromV1Report(result), null), "privacy-policy");
  };
  const capped = read(12);
  assert.ok(capped.evidence.endsWith("This read checked at most 12 unnamed companies, so 1 more observed tracking company was not checked: Example Pixel."), capped.evidence);
  assert.match(capped.evidence, /0 of 1 checked tracking company named in the policy/);
  // Below the stored maximum an absent name is not a company the read skipped.
  const short = read(11);
  assert.doesNotMatch(`${short.lead} ${short.evidence}`, /not checked|checked tracking/);
});

test("the reader's cap is the producer's one historical constant, not a copy", () => {
  const source = readFileSync(path.join(process.cwd(), "lib", "report-findings.ts"), "utf8");
  assert.match(source, /import \{ HISTORICAL_MAX_UNMENTIONED_ENTITIES, MAX_POLICY_TEXT_CHARS, policyEntityAliases \} from "\.\/privacy-policy";/);
  assert.doesNotMatch(source, /unmentionedEntities\.length === 12\b|at most 12 unnamed/);
});

test("historic page code and substantially shorter paired reads cannot substantiate policy claims", () => {
  const first = makeResult({ domains: [makeTrackerDomain("analytics.example", 1, "Google", "analytics")] });
  first.conditions.scannedAt = "2026-08-02T00:00:00.000Z";
  first.privacyPolicy = {
    url: "https://example.com/privacy", claims: [], mentionedEntities: ["Google"],
    unmentionedEntities: [], policyTextLength: 6514
  };
  const code = byId(buildFindings(viewFromV1Report(first), null), "privacy-policy");
  assert.equal(code.claim?.mode, "unavailable");
  assert.match(code.lead, /page code/);
  first.conditions.scannedAt = "2026-10-02T00:00:00.000Z";
  assert.doesNotMatch(byId(buildFindings(viewFromV1Report(first), null), "privacy-policy").lead, /page code/);
  first.privacyPolicy.mentionedEntities = [];
  first.privacyPolicy.unmentionedEntities = ["Google"];
  const second = structuredClone(first);
  second.privacyPolicy!.policyTextLength = 74081;
  const pair = viewFromV1Report(gpcPair(first, second));
  const short = byId(buildFindings(pair, null, undefined, "baseline"), "privacy-policy");
  assert.equal(short.claim?.mode, "unavailable");
  assert.match(short.lead, /74,081 characters/);
  assert.match(short.evidence, /6,514 characters/);
  assert.doesNotMatch(short.title, /does not appear to name/);
});

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {

  detectionEvidence,
  detectionEvidenceForRun,
  detectionLabel,
  gpcRunMeasurement,
  isOperationalEntity,
  isTrackingEntity,
  isTrackingTrackerMatch,
  isUnclassifiedEntity,
  respondedTrackerEntityNames,
  shieldsFilterMatchDetail,
  shieldsRunMeasurement,
  trackerEntitySummaries,
  trackerOwnershipBreakdown,
  trackerResponseQualification,
  trackingServiceRequests
} from "./report-insights";
import { readStoredScanReport } from "./scan-report-reader";
import { toReportView } from "./scan-report-views";
import type {
  DomainSummary,
  InputMonitoringDetectionSummary,
  FingerprintDetectionSummary,
  KeystrokeExfiltrationDetectionSummary,
  NetworkRequestRecord,
  SessionRecordingDetectionSummary
} from "./types";

function requestRows(
  count: number,
  input: Pick<NetworkRequestRecord, "domain" | "thirdParty" | "tracker">,
  firstId = 1,
  status: number | null = 200
): NetworkRequestRecord[] {
  return Array.from({ length: count }, (_, index) => ({
    id: firstId + index,
    url: `https://${input.domain}/request-${firstId + index}`,
    domain: input.domain,
    method: "GET",
    resourceType: "script",
    status,
    thirdParty: input.thirdParty,
    tracker: input.tracker,
    startedAtMs: firstId + index
  }));
}

test("receipt facts distinguish dispatched requests from observed responses", () => {
  const requests = [
    ...requestRows(
      2,
      {
        domain: "quiet.example",
        thirdParty: true,
        tracker: { domain: "quiet.example", entity: "Quiet", category: "analytics", confidence: "curated" }
      },
      1,
      null
    ),
    ...requestRows(
      1,
      {
        domain: "answered.example",
        thirdParty: true,
        tracker: { domain: "answered.example", entity: "Answered", category: "advertising", confidence: "curated" }
      },
      100,
      204
    )
  ];
  assert.deepEqual([...respondedTrackerEntityNames({ requests })], ["Answered"]);
  assert.equal(
    trackerResponseQualification([{ entity: "Quiet" }, { entity: "Answered" }], new Set(["Answered"])),
    "were sent requests (1 answered; the rest recorded no response)"
  );
  assert.equal(
    trackerResponseQualification([{ entity: "Quiet" }], new Set()),
    "were sent requests that recorded no response, so receipt is unproven"
  );
});

test("ownership interpretation does not turn cross-domain counts into outside-company recipients", () => {
  const domains: DomainSummary[] = [
    {
      domain: "stats.g.doubleclick.net",
      requests: 2,
      thirdParty: true,
      tracker: { domain: "doubleclick.net", entity: "Google", category: "advertising", confidence: "curated" },
      statuses: [204],
      resourceTypes: ["fetch"]
    },
    {
      domain: "facebook.net",
      requests: 1,
      thirdParty: true,
      tracker: { domain: "facebook.net", entity: "Meta", category: "advertising", confidence: "curated" },
      statuses: [200],
      resourceTypes: ["script"]
    }
  ];

  const requests = domains.flatMap((domain, index) =>
    requestRows(domain.requests, domain, index * 100 + 1)
  );
  const breakdown = trackerOwnershipBreakdown({ requests }, "youtube.com");
  assert.equal(breakdown.sameOrganizationName, "Google");
  assert.equal(breakdown.sameOrganizationDomainCount, 1);
  assert.deepEqual(breakdown.sameOrganization.map((entry) => entry.entity), ["Google"]);
  assert.deepEqual(breakdown.otherOrUnreviewed.map((entry) => entry.entity), ["Meta"]);
});

test("GPC display facts keep requested and observed state separate", () => {
  assert.deepEqual(
    gpcRunMeasurement({ conditions: { gpcEnabled: true }, verificationFacts: null }),
    { configured: true, observed: null, outcome: "configured-only" }
  );
  assert.deepEqual(
    gpcRunMeasurement({
      conditions: { gpcEnabled: true },
      verificationFacts: {
        gpc: { header: "confirmed-absent", jsSignal: "confirmed-false" }
      }
    }),
    { configured: true, observed: false, outcome: "contradicted" }
  );
});

test("Shields display facts follow engine readback instead of configured mode", () => {
  const run = {
    counts: { shieldsBlockedRequests: 0 },
    conditions: { adblockActive: true, shieldsMode: "block-simulation" },
    verificationFacts: {
      shields: {
        engineLoaded: true,
        applied: false,
        requestsEvaluated: 12,
        requestsMatched: 3,
        requestsActuallyBlocked: 0
      }
    }
  };
  assert.deepEqual(shieldsRunMeasurement(run), {
    kind: "filter-matches",
    count: 3,
    origin: "recorded",
    // The evaluated denominator travels with the count. Pairing the count with
    // the retained request total instead described a ratio over requests the
    // engine never evaluated.
    evaluated: 12
  });
  assert.equal(
    shieldsRunMeasurement({
      ...run,
      verificationFacts: { shields: { ...run.verificationFacts.shields, engineLoaded: false } }
    }),
    null
  );
  // A v1 wire carries the count with no engine readback behind it, so the
  // measurement must say so rather than let a reader call it verified.
  assert.deepEqual(
    shieldsRunMeasurement({
      counts: { shieldsBlockedRequests: 3 },
      conditions: { adblockActive: true, shieldsMode: "classification" },
      verificationFacts: null
    }),
    { kind: "filter-matches", count: 3, origin: "legacy-derived", evaluated: null }
  );
  assert.deepEqual(
    shieldsRunMeasurement({
      counts: { shieldsBlockedRequests: 7 },
      conditions: { adblockActive: true, shieldsMode: "block-simulation" },
      verificationFacts: null
    }),
    { kind: "engine-blocked", count: 7, origin: "legacy-derived", evaluated: null }
  );
});

test("a legacy filter-matches grid line states no ratio over the retained total", () => {
  // REGRESSION, live on 662 committed report pages through the metric grid
  // (screen and print/PDF both render it via report-renderer). The legacy
  // line read "classification reported over {retained total} requests",
  // pairing the v1 wire counter with a population the engine never saw --
  // the same two-population conflation the card and headline refuse, and 50
  // of those pages simultaneously rendered the headline sentence denying
  // that any ratio can be stated. A v1 wire records no evaluated count, so
  // the line must carry no denominator, and no number at all: the tile's
  // value already shows the counter.
  //
  // Both measurements go through the real producer, not hand-built objects,
  // so a producer change flows into what this guard checks.
  const legacy = shieldsRunMeasurement({
    counts: { shieldsBlockedRequests: 8 },
    conditions: { adblockActive: true, shieldsMode: "classification" },
    verificationFacts: null
  });
  assert.ok(legacy && legacy.origin === "legacy-derived" && legacy.kind === "filter-matches");
  const legacyDetail = shieldsFilterMatchDetail(legacy);
  assert.match(legacyDetail, /no engine readback recorded/);
  assert.doesNotMatch(
    legacyDetail,
    /\d|\bover\b|\bof\b/,
    "a v1 wire supports no denominator; the legacy line must state no count and no ratio"
  );

  // The recorded branch pins the grouped literal against fixture digits that
  // differ by construction (2416 vs "2,416"), so a formatter regression or a
  // swapped population cannot agree with the fixture.
  const recorded = shieldsRunMeasurement({
    counts: { shieldsBlockedRequests: 0 },
    conditions: { adblockActive: true, shieldsMode: "classification" },
    verificationFacts: {
      shields: {
        engineLoaded: true,
        applied: false,
        requestsEvaluated: 2416,
        requestsMatched: 1204,
        requestsActuallyBlocked: 0
      }
    }
  });
  assert.ok(recorded && recorded.origin === "recorded" && recorded.kind === "filter-matches");
  assert.equal(
    shieldsFilterMatchDetail(recorded),
    "verified over 2,416 requests the engine evaluated"
  );
});

test("the metric grid renders its filter-matches detail through the shared builder", () => {
  // The grid was the third surface to restate this measurement's copy and
  // the only one still pairing the count with the retained total after
  // the card and headline were corrected. Binding the component to the one
  // builder makes the next drift a compile error or a red here, not a
  // silent third opinion on the same page.
  const overview = readFileSync(
    path.join(process.cwd(), "app", "_components", "report-overview.tsx"),
    "utf8"
  );
  assert.match(overview, /detail: shieldsFilterMatchDetail\(shieldsMeasurement\)/);
  assert.doesNotMatch(
    overview,
    /classification reported over|the engine evaluated/,
    "the filter-matches detail line must come from shieldsFilterMatchDetail, not an inline restatement"
  );
});

test("tracking totals use positive service-role assignments and preserve unknown identities", () => {
  const domains: DomainSummary[] = [
    {
      domain: "ads.example",
      requests: 5,
      thirdParty: true,
      tracker: {
        domain: "ads.example",
        entity: "AdCo",
        category: "advertising",
        confidence: "curated"
      },
      statuses: [200],
      resourceTypes: ["script"]
    },
    {
      domain: "experiment.example",
      requests: 3,
      thirdParty: true,
      tracker: {
        domain: "experiment.example",
        entity: "Experiment Co",
        category: "experimentation",
        confidence: "curated"
      },
      statuses: [200],
      resourceTypes: ["script"]
    },
    {
      domain: "support.example",
      requests: 2,
      thirdParty: true,
      tracker: {
        domain: "support.example",
        entity: "Support Co",
        category: "customer support",
        confidence: "curated"
      },
      statuses: [200],
      resourceTypes: ["script"]
    }
  ];

  const requests = domains.flatMap((domain, index) =>
    requestRows(domain.requests, domain, index * 100 + 1)
  );
  const entities = trackerEntitySummaries({ requests });
  const ad = entities.find((entity) => entity.entity === "AdCo");
  const experiment = entities.find((entity) => entity.entity === "Experiment Co");
  const support = entities.find((entity) => entity.entity === "Support Co");
  assert.ok(ad && experiment && support);

  assert.equal(isTrackingEntity(ad), true);
  assert.equal(isOperationalEntity(ad), false);
  assert.equal(isUnclassifiedEntity(ad), false);

  assert.equal(isTrackingEntity(experiment), false);
  assert.equal(isOperationalEntity(experiment), false);
  assert.equal(isUnclassifiedEntity(experiment), true);

  assert.equal(isTrackingEntity(support), false);
  assert.equal(isOperationalEntity(support), true);
  assert.equal(isUnclassifiedEntity(support), false);

  assert.equal(trackingServiceRequests({ requests }), 5);

  const mixed = {
    entity: "Mixed Co",
    requests: 2,
    domains: 2,
    categories: ["analytics", "experimentation"]
  };
  assert.equal(isTrackingEntity(mixed), true);
  assert.equal(isOperationalEntity(mixed), false);
  assert.equal(isUnclassifiedEntity(mixed), false);

  assert.equal(
    isTrackingTrackerMatch({
      category: "advertising"
    }),
    true
  );
  assert.equal(
    isTrackingTrackerMatch({
      category: "experimentation"
    }),
    false
  );
});

test("tracking request totals classify each exact third-party match instead of its entity", () => {
  const requests = [
    ...requestRows(
      4,
      {
        domain: "mixed.example",
        thirdParty: true,
        tracker: {
          domain: "mixed.example",
          entity: "Mixed Co",
          category: "analytics",
          confidence: "curated"
        }
      },
      1
    ),
    ...requestRows(
      9,
      {
        // Same host and entity: a domain/entity-first reduction would cause
        // these CDN rows to inherit the analytics role above.
        domain: "mixed.example",
        thirdParty: true,
        tracker: {
          domain: "mixed.example",
          entity: "Mixed Co",
          category: "cdn / hosting",
          confidence: "curated"
        }
      },
      100
    ),
    ...requestRows(
      7,
      {
        domain: "first-party-analytics.example",
        thirdParty: false,
        tracker: {
          domain: "first-party-analytics.example",
          entity: "First Party Match",
          category: "analytics",
          confidence: "curated"
        }
      },
      200
    )
  ];

  assert.equal(trackingServiceRequests({ requests }), 4);
});

test("tracking request totals count retained direct matches only", () => {
  const cnameOnlyEvidence = {
    requests: requestRows(2, {
      domain: "first-party.example",
      thirdParty: false,
      tracker: null
    }),
    // CNAME evidence is intentionally outside the request-row formula.
    cnameCloaks: [{ hostname: "first-party.example", resolvedHostname: "analytics.example" }]
  };
  assert.equal(trackingServiceRequests(cnameOnlyEvidence), 0);

  const incompleteEvidence = {
    requests: requestRows(3, {
      domain: "analytics.example",
      thirdParty: true,
      tracker: {
        domain: "analytics.example",
        entity: "Analytics Co",
        category: "analytics",
        confidence: "curated"
      }
    }),
    quality: { requests: "incomplete" }
  };
  // Eligibility/censoring is enforced by aggregate consumers. At report scope
  // the retained rows remain a lower bound instead of being silently discarded.
  assert.equal(trackingServiceRequests(incompleteEvidence), 3);
});

test("listener-coverage evidence names addEventListener calls instead of live listeners", () => {
  // The observer increments per addEventListener invocation and never wraps
  // removeEventListener, so re-registering an identical handler (a DOM no-op)
  // still counts, as does a handler removed before the snapshot. Publishing
  // that total as a count of "listeners" overstates what is live on the page.
  const detection: SessionRecordingDetectionSummary = {
    kind: "session-recording",
    heuristic: "interaction-listener-coverage-v1",
    count: 1,
    evidence: {
      eventTypes: ["scroll", "click"],
      listenerTargets: ["document"],
      thirdPartyOrigins: ["analytics.example.net"],
      // Four attach passes over five module-level handlers: 20 calls, 5 live listeners.
      totalListenerCalls: 20
    }
  };

  const rendered = detectionEvidence(detection);
  assert.match(rendered, /20 addEventListener calls with .+ in the registration call chain/);
  // The count must never be published with a bare "listener(s)" noun, which a
  // reader takes as the number of handlers live at snapshot time.
  assert.doesNotMatch(rendered, /\d+ third-party listeners?\b/);
  assert.match(rendered, /removals are not observed/);

  const single = detectionEvidence({
    ...detection,
    evidence: { ...detection.evidence, totalListenerCalls: 1 }
  });
  assert.match(single, /1 addEventListener call with .+ in the registration call chain/);

  const privacyReduced = detectionEvidence({
    ...detection,
    evidence: {
      ...detection.evidence,
      thirdPartyOrigins: ["https://static.{label}.fbcdn.net/{seg}"]
    }
  });
  assert.match(privacyReduced, /https:\/\/static\.\*\.fbcdn\.net\/…/);
  assert.doesNotMatch(privacyReduced, /\{label\}|\{seg\}/);
});

test("listener-coverage evidence states chain presence, never that the third party made the calls", () => {
  // Counterexample: a first-party registrant delegating through a helper CDN
  // produces exactly this wire evidence, so the rendered line may claim only
  // that the origins appeared in the registration call chain. The accusative
  // "third-party addEventListener calls from X" states an act the wire cannot
  // establish, and it contradicted the corrected listener-coverage card
  // rendered on the same page.
  const detection: InputMonitoringDetectionSummary = {
    kind: "input-monitoring",
    heuristic: "input-listener-coverage-v1",
    count: 1,
    evidence: {
      eventTypes: ["input", "keydown"],
      listenerTargets: ["input"],
      thirdPartyOrigins: ["https://cdn.helperlib.net", "https://recorder.example.net"],
      totalListenerCalls: 4
    }
  };

  const rendered = detectionEvidence(detection);
  // The chain claim, produced by the real builder over both chain origins.
  assert.match(rendered, /4 addEventListener calls with .+ in the registration call chain/);
  assert.match(rendered, /cdn\.helperlib\.net/);
  assert.match(rendered, /recorder\.example\.net/);
  // Never the accusative registrant claim, in either of its shapes.
  assert.doesNotMatch(rendered, /third-party addEventListener call/);
  assert.doesNotMatch(rendered, /calls? from /);
});

test("the evidence table never names a host the report lists as the site's own as an outside listener origin", () => {
  // After a redirect from start-site.com to www.final-site.org the in-page
  // probe still judges "third party" from the address the scan was asked
  // for, so the landing site's sibling host is recorded among
  // thirdPartyOrigins. The report's own domain table says it is first party.
  const detection: InputMonitoringDetectionSummary = {
    kind: "input-monitoring",
    heuristic: "input-listener-coverage-v1",
    count: 1,
    evidence: {
      eventTypes: ["input", "keydown"],
      listenerTargets: ["input"],
      thirdPartyOrigins: ["https://recorder.example.net", "https://static.final-site.org"],
      totalListenerCalls: 6
    }
  };
  const domain = (name: string, thirdParty: boolean) => ({
    domain: name,
    requests: 1,
    thirdParty,
    tracker: null,
    statuses: [200],
    resourceTypes: ["script"]
  });
  const table = [domain("www.final-site.org", false), domain("static.final-site.org", false), domain("recorder.example.net", true)];

  // One origin is the site's own: it is not named, and the total is not bound to the origin that remains.
  const narrowed = detectionEvidenceForRun({ domains: table }, detection);
  assert.match(narrowed, /^6 addEventListener calls attributed across .*recorder\.example\.net.* and same-site origins the probe could not separate, across /);
  assert.doesNotMatch(narrowed, /static\.final-site\.org/);

  // Every origin is the site's own: no outside origin is named at all.
  const sameSite = detectionEvidenceForRun(
    { domains: table },
    { ...detection, evidence: { ...detection.evidence, thirdPartyOrigins: ["https://static.final-site.org"] } }
  );
  assert.match(sameSite, /^6 addEventListener calls with only hosts this report's domain table lists as the site's own in the registration call chain, across /);
  assert.doesNotMatch(sameSite, /static\.final-site\.org|recorder/);

  // Nothing to narrow: the line is the ordinary one, as is every other detection kind's.
  assert.equal(
    detectionEvidenceForRun({ domains: [domain("recorder.example.net", true)] }, detection),
    detectionEvidence(detection)
  );
  // An origin the request log never saw is kept: the report holds no evidence either way.
  assert.equal(detectionEvidenceForRun({ domains: [] }, detection), detectionEvidence(detection));
});

test("keystroke evidence prints a hidden recipient label as * the way the findings card does", () => {
  // The sanitizer stores an unreviewed subdomain label as "{label}". The
  // detections table printed it ("typed value was sent to {label}.arcgis.com")
  // while the keystroke card on the same report read "*.arcgis.com".
  const detection: KeystrokeExfiltrationDetectionSummary = {
    kind: "keystroke-exfiltration",
    heuristic: "input-sentinel-exfiltration-v1",
    count: 1,
    evidence: {
      recipients: ["{label}.arcgis.com", "{label}.{label}.collect.example"],
      encodings: ["plain"],
      fieldsTyped: 2,
      fieldTypes: ["search"]
    }
  };

  assert.equal(
    detectionEvidence(detection),
    "typed value was sent to *.arcgis.com and *.*.collect.example as plain, from 2 fields"
  );
});

/**
 * A sanitizer token in reader text. assertNoPrivacyTokens in
 * report-findings.test.ts applies the same pattern to card text; change the
 * two together.
 */
const SANITIZER_TOKEN =
  /\{(?:label|seg|n|invalid-host|invalid-url)\}|%7B(?:label|seg|n|invalid-host|invalid-url)%7D|\[redacted[^\]]*\]|%5Bredacted/i;

test("no committed report's detections table prints a sanitizer token", () => {
  // The evidence explorer's detections table (report-tables.tsx) prints each
  // detection's label and evidence line and each instrumented API's name, on
  // whichever arm the reader picks, so every arm of every committed report.
  const reportsDir = path.join(process.cwd(), "public", "reports");
  const files = readdirSync(reportsDir).filter((name) => /^[0-9]{8}-[0-9a-f]{32}\.json$/.test(name));
  assert.ok(files.length > 0, "no committed reports under public/reports; this test would be vacuous");
  let detections = 0;
  let recordedWithToken = 0;
  for (const name of files) {
    const read = readStoredScanReport(JSON.parse(readFileSync(path.join(reportsDir, name), "utf8")));
    assert.equal(read.ok, true, `reader rejected committed report ${name}`);
    if (!read.ok) continue;
    for (const [arm, run] of toReportView(read.stored).runs.entries()) {
      for (const detection of run.evidence.fingerprintDetections) {
        detections += 1;
        if (SANITIZER_TOKEN.test(JSON.stringify(detection.evidence))) recordedWithToken += 1;
        for (const text of [detectionLabel(detection), detectionEvidence(detection)]) {
          assert.doesNotMatch(text, SANITIZER_TOKEN, `${name}, arm ${arm}: ${detection.kind} prints a sanitizer token: ${text}`);
        }
      }
      for (const event of run.evidence.fingerprintEvents) {
        assert.doesNotMatch(event.api, SANITIZER_TOKEN, `${name}, arm ${arm}: API name prints a sanitizer token: ${event.api}`);
      }
    }
  }
  assert.ok(detections > 0, "no committed report has a detection; this test would be vacuous");
  // Recorded hosts and URLs carry tokens on many reports; if none did, this
  // test would no longer exercise the formatting it guards.
  assert.ok(recordedWithToken > 0, "no committed detection records a sanitizer token; this test would be vacuous");
});

test("the detections table shows one base64 occurrence as one encoding", () => {
  const row = (encodings: string[]): KeystrokeExfiltrationDetectionSummary => ({
    kind: "keystroke-exfiltration",
    heuristic: "input-sentinel-exfiltration-v1",
    count: 1,
    evidence: { recipients: ["collect.example"], encodings, fieldsTyped: 1, fieldTypes: ["email"] }
  });
  const both = row(["base64", "base64url"]);
  const shown = "typed value was sent to collect.example as base64, from 1 field";
  assert.equal(detectionEvidence(both), shown);
  assert.equal(detectionEvidenceForRun({ domains: [] }, both), shown);
  assert.deepEqual(both.evidence.encodings, ["base64", "base64url"], "the stored list keeps both names");
  // A URL-safe match alone is its own form.
  assert.equal(detectionEvidence(row(["base64url"])), "typed value was sent to collect.example as base64url, from 1 field");
});

test("canvas explanations use the observer recorded on each run", () => {
  const canvas: FingerprintDetectionSummary = {
    kind: "canvas-fingerprinting", count: 1, heuristic: "openwpm-canvas-v1",
    evidence: { maxCanvasWidth: 300, maxCanvasHeight: 150, maxDistinctTextCharacters: 17,
      maxTextWriteCalls: 7, readApis: ["getImageData"] }
  };
  const render = (version: string | null) => detectionEvidenceForRun({ domains: [] }, canvas, version === null ? null : {
    "fingerprint-heuristics": { version, status: "complete", reason: null, phaseId: null }
  });
  for (const version of [null, "fingerprint-observer@1", "fingerprint-observer@15"]) {
    assert.match(render(version), /getImageData.*17 distinct UTF-16 units.*7 text draws.*emoji support/);
  }
  assert.match(render("fingerprint-observer@16"), /17 distinct code points.*7 text draws/);
  assert.doesNotMatch(render("fingerprint-observer@16"), /emoji/);
});

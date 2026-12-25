import assert from "node:assert/strict";
import { test } from "node:test";
import {
  comparisonHistoryPairingKey,
  computeComparableSinceLastScan,
  temporalPairingKey,
  formatDelta,
  type TemporalDeltaInput
} from "./temporal-deltas";

function computeSinceLastScan(entries: TemporalDeltaInput[]) {
  // Supply the same cohort to both keys to isolate the subject and visit rules.
  const strict = computeComparableSinceLastScan(entries.map(entry => ({ ...entry, comparisonHistoryKey: temporalPairingKey(entry) })));
  const history = computeComparableSinceLastScan(entries.map(entry => ({
    ...entry,
    comparisonHistoryKey: comparisonHistoryPairingKey({ ...entry, comparisonHistoryCohort: entry.temporalCohort })
  })));
  assert.deepEqual(history, strict);
  return history;
}

function entry(overrides: Partial<TemporalDeltaInput> & { id: string }): TemporalDeltaInput {
  return {
    domain: "shop.example",
    scannedAt: "2026-07-01T00:00:00.000Z",
    reportType: "comparison",
    comparisonType: "shields",
    requestedUrl: "https://shop.example/",
    finalUrl: "https://shop.example/",
    thirdPartyRequests: 0,
    cataloguedServiceRequests: 0,
    trackerRequests: 0,
    temporalCohort: "cohort-a",
    ...overrides
  };
}

test("pairs the newest report with its predecessor of the same kind", () => {
  const deltas = computeSinceLastScan([
    entry({ id: "old", scannedAt: "2026-06-20T00:00:00.000Z", thirdPartyRequests: 100, cataloguedServiceRequests: 50, trackerRequests: 40 }),
    entry({ id: "new", scannedAt: "2026-07-02T00:00:00.000Z", thirdPartyRequests: 112, cataloguedServiceRequests: 44, trackerRequests: 37 }),
    entry({ id: "oldest", scannedAt: "2026-06-01T00:00:00.000Z", thirdPartyRequests: 60, trackerRequests: 10 })
  ]);

  assert.equal(deltas.size, 1);
  const delta = deltas.get("new");
  assert.deepEqual(delta, {
    previousId: "old",
    previousScannedAt: "2026-06-20T00:00:00.000Z",
    thirdPartyRequests: 12,
    cataloguedServiceRequests: -6,
    trackerRequests: -3
  });
});

test("never pairs across report kinds: a consent baseline is not a shields baseline", () => {
  const deltas = computeSinceLastScan([
    entry({ id: "shields-run", scannedAt: "2026-06-20T00:00:00.000Z", comparisonType: "shields", thirdPartyRequests: 50 }),
    entry({ id: "consent-run", scannedAt: "2026-07-02T00:00:00.000Z", comparisonType: "consent", thirdPartyRequests: 90 })
  ]);

  // Different kinds, one report each: no delta may be claimed.
  assert.equal(deltas.size, 0);
});

test("never pairs a clicked consent run with an unclicked one: the interaction difference is not a site change", () => {
  const deltas = computeSinceLastScan([
    entry({ id: "unclicked", scannedAt: "2026-06-20T00:00:00.000Z", comparisonType: "consent", consentClicks: "none", thirdPartyRequests: 90 }),
    entry({ id: "clicked", scannedAt: "2026-07-02T00:00:00.000Z", comparisonType: "consent", consentClicks: "accept-and-reject", thirdPartyRequests: 40 })
  ]);
  assert.equal(deltas.size, 0);

  // Two runs with the SAME dispatched click state still pair.
  const sameState = computeSinceLastScan([
    entry({ id: "old", scannedAt: "2026-06-20T00:00:00.000Z", comparisonType: "consent", consentClicks: "none", thirdPartyRequests: 90 }),
    entry({ id: "new", scannedAt: "2026-07-02T00:00:00.000Z", comparisonType: "consent", consentClicks: "none", thirdPartyRequests: 100 })
  ]);
  assert.equal(sameState.get("new")?.thirdPartyRequests, 10);
});

test("never pairs different subjects: requested and final routes must both match", () => {
  // A direct scan of my.gov.example/ and a scan that REDIRECTED there from
  // another domain observed different pages; their count difference is a
  // subject difference, not a site change.
  const direct = entry({
    id: "direct",
    domain: "my.gov.example",
    scannedAt: "2026-07-02T00:00:00.000Z",
    requestedUrl: "https://my.gov.example/",
    finalUrl: "https://my.gov.example/"
  });
  const redirected = entry({
    id: "redirected",
    domain: "my.gov.example",
    scannedAt: "2026-06-20T00:00:00.000Z",
    requestedUrl: "https://old.gov.example/",
    finalUrl: "https://my.gov.example/en/services"
  });
  assert.equal(computeSinceLastScan([direct, redirected]).size, 0);
  assert.equal(computeSinceLastScan([direct, { ...redirected, requestedUrl: direct.requestedUrl }]).size, 0);
  assert.equal(computeSinceLastScan([direct, { ...redirected, finalUrl: direct.finalUrl }]).size, 0);

  // A trailing slash is presentation, not a different subject.
  const slashless = entry({
    id: "slashless",
    domain: "my.gov.example",
    scannedAt: "2026-06-20T00:00:00.000Z",
    requestedUrl: "https://my.gov.example",
    finalUrl: "https://my.gov.example"
  });
  assert.equal(computeSinceLastScan([direct, slashless]).size, 1);
});

test("never pairs different or unknown measurement cohorts", () => {
  const different = computeSinceLastScan([
    entry({ id: "old", scannedAt: "2026-06-20T00:00:00.000Z", temporalCohort: "method-a" }),
    entry({ id: "new", scannedAt: "2026-07-02T00:00:00.000Z", temporalCohort: "method-b" })
  ]);
  assert.equal(different.size, 0);

  const unknown = computeSinceLastScan([
    entry({ id: "old", scannedAt: "2026-06-20T00:00:00.000Z", temporalCohort: null }),
    entry({ id: "new", scannedAt: "2026-07-02T00:00:00.000Z", temporalCohort: null })
  ]);
  assert.equal(unknown.size, 0);
});

test("separates sites, requires two reports, and skips invalid timestamps", () => {
  const deltas = computeSinceLastScan([
    entry({ id: "a-new", domain: "a.example", scannedAt: "2026-07-02T00:00:00.000Z", thirdPartyRequests: 5 }),
    entry({ id: "a-old", domain: "a.example", scannedAt: "2026-06-25T00:00:00.000Z", thirdPartyRequests: 5 }),
    entry({ id: "b-only", domain: "b.example" }),
    entry({ id: "c-good", domain: "c.example", scannedAt: "2026-07-03T00:00:00.000Z" }),
    entry({ id: "c-bad", domain: "c.example", scannedAt: "not a date" })
  ]);

  assert.equal(deltas.size, 1);
  assert.equal(deltas.get("a-new")?.thirdPartyRequests, 0);
});

test("visits tied at the newest instant, or just before it, get no since-last delta, on either key", () => {
  // Ids that sort either way: the id tie-break must not pick "since".
  const tied = [
    entry({ id: "a", scannedAt: "2026-07-02T00:00:00.000Z", thirdPartyRequests: 10 }),
    entry({ id: "b", scannedAt: "2026-07-02T00:00:00.000Z", thirdPartyRequests: 20 }),
    entry({ id: "older", scannedAt: "2026-06-20T00:00:00.000Z", thirdPartyRequests: 5 })
  ];
  assert.equal(computeSinceLastScan(tied).size, 0);
  assert.equal(
    computeComparableSinceLastScan(tied.map((input) => ({ ...input, comparisonHistoryKey: "same" }))).size,
    0
  );

  // The same instant written two ways is still one instant.
  const sameInstant = computeSinceLastScan([
    entry({ id: "z", scannedAt: "2026-07-02T00:00:00.000Z" }),
    entry({ id: "y", scannedAt: "2026-07-02T00:00:00Z" })
  ]);
  assert.equal(sameInstant.size, 0);

  // Newest alone, but two visits tied just before it: no one last visit.
  const tiedPredecessors = (first: number, second: number) =>
    computeSinceLastScan([
      entry({ id: "a", scannedAt: "2026-07-03T00:00:00.000Z", thirdPartyRequests: 10 }),
      entry({ id: "b", scannedAt: "2026-07-02T00:00:00.000Z", thirdPartyRequests: first }),
      entry({ id: "c", scannedAt: "2026-07-02T00:00:00.000Z", thirdPartyRequests: second })
    ]);
  assert.equal(tiedPredecessors(20, 50).size, 0);
  assert.equal(tiedPredecessors(50, 20).size, 0);
  // A tie further back leaves the last visit unique.
  const olderTie = computeSinceLastScan([
    entry({ id: "a", scannedAt: "2026-07-03T00:00:00.000Z", thirdPartyRequests: 10 }),
    entry({ id: "b", scannedAt: "2026-07-02T00:00:00.000Z", thirdPartyRequests: 20 }),
    entry({ id: "c", scannedAt: "2026-07-01T00:00:00.000Z", thirdPartyRequests: 30 }),
    entry({ id: "d", scannedAt: "2026-07-01T00:00:00.000Z", thirdPartyRequests: 40 })
  ]);
  assert.equal(olderTie.get("a")?.previousId, "b");

  // A strictly earlier predecessor still pairs.
  const ordered = computeSinceLastScan([
    entry({ id: "a", scannedAt: "2026-07-02T00:00:00.001Z", thirdPartyRequests: 10 }),
    entry({ id: "b", scannedAt: "2026-07-02T00:00:00.000Z", thirdPartyRequests: 20 })
  ]);
  assert.equal(ordered.get("a")?.thirdPartyRequests, -10);
});

test("formatDelta prints signed values and a plain no-change label", () => {
  assert.equal(formatDelta(12), "+12");
  assert.equal(formatDelta(-3), "-3");
  assert.equal(formatDelta(0), "no change");
  assert.equal(formatDelta(1200), "+1,200");
});

test("route keys keep path case (paths are case-sensitive) while host case still pairs", () => {
  // /About and /about may be different pages; they must not pair.
  const caseDiffer = computeSinceLastScan([
    entry({ id: "upper", scannedAt: "2026-06-20T00:00:00.000Z", requestedUrl: "https://shop.example/About", finalUrl: "https://shop.example/About" }),
    entry({ id: "lower", scannedAt: "2026-07-02T00:00:00.000Z", requestedUrl: "https://shop.example/about", finalUrl: "https://shop.example/about" })
  ]);
  assert.equal(caseDiffer.size, 0);

  // Hostnames are case-insensitive, so host-case variance must still pair,
  // as must a trailing slash.
  const hostCase = computeSinceLastScan([
    entry({ id: "host-upper", scannedAt: "2026-06-20T00:00:00.000Z", requestedUrl: "https://SHOP.example/news", finalUrl: "https://SHOP.example/news/" }),
    entry({ id: "host-lower", scannedAt: "2026-07-02T00:00:00.000Z", requestedUrl: "https://shop.example/news", finalUrl: "https://shop.example/news" })
  ]);
  assert.equal(hostCase.size, 1);
  assert.equal(hostCase.get("host-lower")?.previousId, "host-upper");

  // A slash inside a query value is data, not route presentation. Removing it
  // would silently pair distinct requested subjects.
  const querySlash = computeSinceLastScan([
    entry({ id: "query-slash", scannedAt: "2026-06-20T00:00:00.000Z", requestedUrl: "https://shop.example/?next=a/", finalUrl: "https://shop.example/" }),
    entry({ id: "query-no-slash", scannedAt: "2026-07-02T00:00:00.000Z", requestedUrl: "https://shop.example/?next=a", finalUrl: "https://shop.example/" })
  ]);
  assert.equal(querySlash.size, 0);
});

test("the separate passive-history key drives comparable-since-last without changing strict pairing", () => {
  const identity = {
    domain: "shop.example",
    reportType: "comparison" as const,
    comparisonType: "shields" as const,
    requestedUrl: "https://shop.example/news",
    finalUrl: "https://shop.example/news",
    comparisonHistoryCohort: "passive-cohort-a"
  };
  const key = comparisonHistoryPairingKey(identity);
  assert.match(key ?? "", /^comparison-history-key-v1\|/);

  const deltas = computeComparableSinceLastScan([
    {
      id: "old",
      scannedAt: "2026-06-20T00:00:00.000Z",
      thirdPartyRequests: 20,
      cataloguedServiceRequests: 8,
      trackerRequests: 5,
      comparisonHistoryKey: key
    },
    {
      id: "new",
      scannedAt: "2026-07-02T00:00:00.000Z",
      thirdPartyRequests: 27,
      cataloguedServiceRequests: 5,
      trackerRequests: 3,
      comparisonHistoryKey: key
    },
    {
      id: "unknown",
      scannedAt: "2026-07-03T00:00:00.000Z",
      thirdPartyRequests: 999,
      cataloguedServiceRequests: 999,
      trackerRequests: 999,
      comparisonHistoryKey: null
    }
  ]);
  assert.deepEqual(deltas.get("new"), {
    previousId: "old",
    previousScannedAt: "2026-06-20T00:00:00.000Z",
    thirdPartyRequests: 7,
    cataloguedServiceRequests: -3,
    trackerRequests: -2
  });
  assert.equal(comparisonHistoryPairingKey({ ...identity, comparisonHistoryCohort: null }), null);
});

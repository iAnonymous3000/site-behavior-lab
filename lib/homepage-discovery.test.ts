import assert from "node:assert/strict";
import { test } from "node:test";
import { matchingKnownSite } from "./known-site-evidence";
import {
  buildHomepageDiscovery,
  buildHomepageFeaturedGroups,
  type HomepageReportSource
} from "./homepage-discovery";
import type { FeaturedSiteConfig } from "./featured-sites";
import { siteProfileKey } from "./site-profile";
import { homeLibrary, indexSeededV3Profiles } from "./v3/public-seed-snapshot";
import { publishedReportLink, publishedSummaryUrl } from "./v3/client-urls";
import { makeIndexedRowV3 } from "./v3-test-fixtures";

const config: FeaturedSiteConfig = {
  version: 1,
  categories: Array.from({ length: 8 }, (_, index) => ({ id: `category-${index}`, label: `Category ${index}` })),
  sites: Array.from({ length: 16 }, (_, index) => ({
    domain: `site-${index}.com`,
    label: `Site ${index}`,
    category: `category-${Math.floor(index / 2)}`,
    url: `https://site-${index}.com/`
  }))
};

function report(index: number, overrides: Partial<HomepageReportSource> = {}): HomepageReportSource {
  const domain = overrides.domain ?? `site-${index}.com`;
  return {
    id: `report-${index}`,
    domain,
    // The loader keys from the lead run (corpusSiteKeyForRun). Fixture hosts
    // under the reserved `.example` name have no public suffix, so they key to
    // themselves.
    siteKey: siteProfileKey(domain) ?? domain.toLowerCase(),
    requestedUrl: `https://${domain}/`,
    headline: `Report ${index}`,
    tone: "info",
    scannedAt: `2026-07-${String(index + 1).padStart(2, "0")}T00:00:00.000Z`,
    reportType: "single",
    comparisonType: null,
    thirdPartyRequests: index,
    trackerRequests: index,
    requestCapped: false,
    requestEvidenceComplete: true,
    successfulLoad: true,
    ...overrides
  };
}

test("homepage suggestions prefer a newer measurement while the archive stays bound to its original visit", () => {
  const archive = buildHomepageDiscovery(config, [report(1), report(2)]);
  const current = makeIndexedRowV3({
    canonicalDomain: "www.site-1.com",
    finalUrl: "https://www.site-1.com/",
    networkProbeStatus: "complete"
  });
  const partial = makeIndexedRowV3({
    canonicalDomain: "site-3.com",
    finalUrl: "https://site-3.com/",
    reportId: "20261127-11112222333344445555666677778888",
    scannedAt: "2026-11-27T00:00:00.000Z",
    networkProbeStatus: "partial"
  });
  const library = homeLibrary(archive, indexSeededV3Profiles([current, partial]));
  assert.deepEqual(library.latestReport, archive.latestReport);
  assert.deepEqual(library.featuredGroups, archive.featuredGroups);
  assert.deepEqual(library.sample, {
    domain: "site-1.com",
    latestReportId: current.reportId,
    finalUrl: current.finalUrl,
    canonicalDomain: current.canonicalDomain,
    scannedAt: current.scannedAt,
    archiveId: "report-1",
    archivedAt: report(1).scannedAt
  });
  assert.deepEqual(library.knownSites[0], library.sample);
  assert.deepEqual(library.knownSites[1], archive.knownSites[1]);
  assert.equal(library.knownSites[2].latestReportId, partial.reportId);
  assert.equal("incompleteNetwork" in library.knownSites[2] && library.knownSites[2].incompleteNetwork, true);
  assert.equal(homeLibrary(archive, indexSeededV3Profiles([partial])).sample, null);
  for (const scannedAt of [report(1).scannedAt, report(0).scannedAt]) {
    const historical = homeLibrary(archive, indexSeededV3Profiles([{ ...current, scannedAt }]));
    assert.deepEqual(historical.knownSites, archive.knownSites);
    assert.equal(historical.sample, null);
  }
});

test("a published report opens on its serving origin, with a labeled JSON fallback on static-only hosts", () => {
  const id = makeIndexedRowV3().reportId;
  const path = `/v3/reports/${id}`;
  assert.equal(publishedSummaryUrl(id), `/v3/summaries/${id}/report.md`);
  assert.equal(publishedSummaryUrl(id, "/demo/"), `/demo/v3/summaries/${id}/report.md`);
  assert.equal(publishedSummaryUrl("test/path"), "/v3/summaries/test%2Fpath/report.md");
  const config = { staticExport: true, basePath: "/demo/", scanApiBase: "https://scanner.example/" };
  assert.deepEqual(publishedReportLink(id, config), { href: `https://scanner.example${path}`, jsonOnly: false });
  assert.deepEqual(publishedReportLink(id, { ...config, staticExport: false }), { href: path, jsonOnly: false });
  assert.deepEqual(publishedReportLink(id, { ...config, scanApiBase: "" }), { href: `/demo${path}.json`, jsonOnly: true });
});

test("featured selection covers every populated category before taking second cards", () => {
  const groups = buildHomepageFeaturedGroups(config, Array.from({ length: 16 }, (_, index) => report(index)));

  assert.deepEqual(groups.map((group) => group.id), config.categories.map((category) => category.id));
  assert.deepEqual(groups.map((group) => group.items.length), [2, 2, 2, 2, 1, 1, 1, 1]);
  assert.equal(groups.flatMap((group) => group.items).length, 12);
});

test("featured selection prefers a comparison and excludes failed visits", () => {
  const reports = [
    report(0, { id: "new-single", scannedAt: "2026-07-20T00:00:00.000Z" }),
    report(0, { id: "older-comparison", scannedAt: "2026-07-19T00:00:00.000Z", reportType: "comparison" }),
    report(1, { id: "failed", successfulLoad: false })
  ];

  const groups = buildHomepageFeaturedGroups(config, reports);
  assert.equal(groups[0]?.items[0]?.id, "older-comparison");
  assert.equal(groups.flatMap((group) => group.items).some((item) => item.id === "failed"), false);
});

test("featured cards preserve incomplete non-cap request evidence for lower-bound labels", () => {
  const groups = buildHomepageFeaturedGroups(config, [
    report(0, {
      thirdPartyRequests: 14,
      trackerRequests: 6,
      requestCapped: false,
      requestEvidenceComplete: false
    })
  ]);

  assert.deepEqual(groups[0]?.items[0], {
    id: "report-0",
    domain: "site-0.com",
    siteLabel: "Site 0",
    headline: "Report 0",
    tone: "info",
    scannedAt: "2026-07-01T00:00:00.000Z",
    thirdPartyRequests: 14,
    trackerRequests: 6,
    requestCapped: false,
    requestEvidenceComplete: false
  });
});

test("a generalized lead host is never a site's latest report on the homepage", () => {
  const discovery = buildHomepageDiscovery(config, [
    report(0, { id: "flagship", scannedAt: "2026-08-24T08:14:17.900Z" }),
    report(0, { id: "generalized", siteKey: null, scannedAt: "2026-08-24T08:14:58.913Z" })
  ]);

  assert.deepEqual(discovery.knownSites, [
    {
      domain: "site-0.com",
      latestReportId: "flagship",
      scannedAt: "2026-08-24T08:14:17.900Z",
      requestedUrl: "https://site-0.com/",
      headline: "Report 0",
      runMode: "single"
    }
  ]);
  assert.equal(discovery.latestReport, null, "the newest successful report names no site");
  assert.equal(discovery.reportCount, 2);
});

test("discovery emits only each site's latest successful evidence", () => {
  const discovery = buildHomepageDiscovery(config, [
    report(0, { id: "old", scannedAt: "2026-07-01T00:00:00.000Z" }),
    report(0, { id: "new", domain: "www.site-0.com", scannedAt: "2026-07-20T00:00:00.000Z" }),
    report(1, { id: "failed-latest", scannedAt: "2026-07-21T00:00:00.000Z", successfulLoad: false })
  ]);

  assert.deepEqual(discovery.knownSites, [
    {
      domain: "site-0.com",
      latestReportId: "new",
      scannedAt: "2026-07-20T00:00:00.000Z",
      requestedUrl: "https://www.site-0.com/",
      headline: "Report 0",
      runMode: "single"
    }
  ]);
  assert.equal(discovery.latestReport?.latestReportId, "new");
  assert.equal(discovery.reportCount, 3);
});

test("a known site carries its newest report's requested URL, headline and run mode", () => {
  const discovery = buildHomepageDiscovery(config, [
    report(0, {
      id: "older-gpc",
      scannedAt: "2026-07-01T00:00:00.000Z",
      reportType: "comparison",
      comparisonType: "gpc",
      headline: "Older headline"
    }),
    report(0, {
      id: "newest-blocker",
      scannedAt: "2026-07-20T00:00:00.000Z",
      requestedUrl: "https://www.site-0.com/en",
      reportType: "comparison",
      comparisonType: "shields",
      headline: "site-0.com loaded 4 fewer third-party requests with Shields on."
    }),
    report(1, { id: "temporal", reportType: "comparison", comparisonType: "temporal" }),
    report(2, { id: "consent", reportType: "comparison", comparisonType: "consent" })
  ]);

  assert.deepEqual(
    discovery.knownSites.map(({ domain, latestReportId, requestedUrl, headline, runMode }) => ({
      domain,
      latestReportId,
      requestedUrl,
      headline,
      runMode
    })),
    [
      {
        domain: "site-0.com",
        latestReportId: "newest-blocker",
        requestedUrl: "https://www.site-0.com/en",
        headline: "site-0.com loaded 4 fewer third-party requests with Shields on.",
        runMode: "shields"
      },
      { domain: "site-1.com", latestReportId: "temporal", requestedUrl: "https://site-1.com/", headline: "Report 1", runMode: null },
      { domain: "site-2.com", latestReportId: "consent", requestedUrl: "https://site-2.com/", headline: "Report 2", runMode: "consent" }
    ]
  );
  // The homepage's "Open archived report" needs none of it, so the newest report stays small.
  assert.deepEqual(Object.keys(discovery.latestReport ?? {}).sort(), ["domain", "latestReportId", "scannedAt"]);
});

test("a report for a public suffix cannot speak for independently registered sites", () => {
  const archive = buildHomepageDiscovery(config, [report(1, { domain: "gov.uk" }), report(2, { domain: "example.net" })]);
  const { knownSites } = homeLibrary(archive, new Map());
  for (const host of ["gov.uk", "www.gov.uk"]) assert.equal(matchingKnownSite(host, knownSites)?.domain, "gov.uk");
  for (const host of ["council.gov.uk", "a.b.gov.uk"]) assert.equal(matchingKnownSite(host, knownSites), null);
  assert.equal(matchingKnownSite("sub.example.net", knownSites)?.domain, "example.net");
});

test("a current-only suggestion resolves without a historical report after example rotation", () => {
  const archive = buildHomepageDiscovery(config, [report(1)]);
  const row = makeIndexedRowV3({ canonicalDomain: "new-site.com", finalUrl: "https://new-site.com/",
    networkProbeStatus: "complete" });
  const library = homeLibrary(archive, indexSeededV3Profiles([row]));
  const site = matchingKnownSite("https://new-site.com/other", library.knownSites);
  assert.ok(site && "canonicalDomain" in site);
  assert.equal(site.latestReportId, row.reportId);
  assert.equal(site.canonicalDomain, row.canonicalDomain);
  assert.equal(site.archiveId, undefined);
  assert.equal(site.archivedAt, undefined);
  assert.deepEqual(library.sample, site);
});

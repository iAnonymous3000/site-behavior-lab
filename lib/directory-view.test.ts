import assert from "node:assert/strict";
import { test } from "node:test";
import { CURRENT_MEASUREMENT_LINE_METHODOLOGY } from "./corpus-cohort";
import type { DirectoryEntry } from "./corpus-overview";
import { siteProfileKey } from "./site-profile";
import { loadTsxModule } from "./v3-test-render";
import {
  buildCategoryEvidencePages,
  buildDirectorySites,
  directoryPageCount
} from "./directory-view";
import {
  METRIC_CONTRACT_DIGEST,
  METRIC_CONTRACT_VERSION
} from "./metric-contract";
import {
  SERVICE_ROLE_TAXONOMY_DIGEST,
  SERVICE_ROLE_TAXONOMY_VERSION
} from "./service-role";

const SERVICE_ROLE_IDENTITY = {
  serviceRoleTaxonomyVersion: SERVICE_ROLE_TAXONOMY_VERSION,
  serviceRoleTaxonomyDigest: SERVICE_ROLE_TAXONOMY_DIGEST,
  metricContractVersion: METRIC_CONTRACT_VERSION,
  metricContractDigest: METRIC_CONTRACT_DIGEST,
  detectorRegistryVersion: null,
  detectorRegistryDigest: null
} as const;

function entry(id: string, overrides: Partial<DirectoryEntry> = {}): DirectoryEntry {
  const domain = overrides.domain ?? "www.example.com";
  return {
    id,
    domain,
    // The loader keys from the lead run (corpusSiteKeyForRun). Fixture hosts
    // under the reserved `.example` name have no public suffix, so they key to
    // themselves.
    siteKey: siteProfileKey(domain) ?? domain.toLowerCase(),
    tone: "info",
    headline: "Observed evidence.",
    thirdPartyRequests: 12,
    cataloguedServiceRequests: 6,
    trackerRequests: 4,
    thirdPartyCookies: 2,
    shieldsThirdPartyChange: null,
    category: "news",
    categoryLabel: "News & media",
    scannedAt: "2026-07-01T00:00:00.000Z",
    reportType: "single",
    device: "desktop",
    gpcEnabled: false,
    consentMode: "observe",
    consentClicks: null,
    status: 200,
    runOutcome: "complete",
    corpusCohort: {
      id: "v2-r2:test-methodology:node-playwright",
      schemaVersion: 2,
      schemaRevision: 2,
      methodologyVersion: "test-methodology",
      methodologyOrigin: "recorded",
      producer: "node-playwright",
      gpc: true,
      trackerCatalogDigest: "b".repeat(64),
      trackerCatalogOrigin: "recorded",
      ...SERVICE_ROLE_IDENTITY
    },
    producer: "node-playwright",
    acquisition: "ci-workflow",
    buildCommit: "a".repeat(40),
    browserName: "chromium",
    browserVersion: "test-chromium",
    egressLabel: "test-egress",
    egressRegion: "test-region",
    reportHasSuccessfulLoad: true,
    reportHasRequestCappedLoad: false,
    requestEvidenceComplete: true,
    cookieEvidenceComplete: true,
    capped: false,
    requestedUrl: "https://www.example.com/",
    finalUrl: "https://www.example.com/",
    schemaVersion: 2,
    schemaRevision: 2,
    schemaOrigin: "v2",
    limited: false,
    consentChoiceState: null,
    variantConsentChoiceState: null,
    comparisonDecisionMode: null,
    compatibilityFingerprintOrigin: null,
    compatibilityFingerprintMatched: null,
    ...overrides
  };
}

test("directory collapses subdomains to one canonical profile and keeps the newest report", () => {
  const sites = buildDirectorySites([
    entry("old", { domain: "www.example.com", scannedAt: "2026-07-01T00:00:00.000Z" }),
    entry("new", { domain: "news.example.com", scannedAt: "2026-07-02T00:00:00.000Z" }),
    entry("other", { domain: "another.org", scannedAt: "2026-07-03T00:00:00.000Z" })
  ]);

  assert.equal(sites.length, 2);
  assert.equal(sites[1].domain, "example.com");
  assert.equal(sites[1].latest.id, "new");
  assert.equal(sites[1].reportCount, 2);
  assert.equal(sites[1].profilePath, "/sites/example.com");
});

test("undated profile rows use the shared ID tie-break in either input order", () => {
  const visits = ["a", "z"].map(id => entry(id, { domain: "example.com", scannedAt: "" }));
  for (const rows of [visits, [...visits].reverse()]) {
    assert.equal(buildDirectorySites(rows)[0].latest.id, "z");
  }
});

test("a generalized lead host joins no directory row, profile or category site", () => {
  // The loader keys plato.stanford.edu's report as siteKey null with the
  // display domain `stanford.edu`; www.stanford.edu's report keys to
  // stanford.edu. Grouping by the display string put both under one profile
  // and, being newer, plato's visit became the /directory/ row, the
  // /sites/stanford.edu/ header and the category data point for stanford.edu.
  const flagship = entry("20260824-c1059a2e10109207ca3b1298cf267ca4", {
    domain: "stanford.edu",
    requestedUrl: "https://www.stanford.edu/",
    finalUrl: "https://www.stanford.edu/",
    scannedAt: "2026-08-24T08:14:17.900Z",
    thirdPartyRequests: 71,
    category: "education",
    categoryLabel: "Education"
  });
  const generalized = entry("20260824-fdbf9e4dcd606b222865ee7117233dbb", {
    domain: "stanford.edu",
    siteKey: null,
    requestedUrl: "https://{label}.stanford.edu/",
    finalUrl: "https://{label}.stanford.edu/",
    scannedAt: "2026-08-24T08:14:58.913Z",
    thirdPartyRequests: 3,
    category: "education",
    categoryLabel: "Education"
  });

  const sites = buildDirectorySites([generalized, flagship]);
  assert.deepEqual(
    sites.map((site) => [site.domain, site.latest.id, site.latest.thirdPartyRequests, site.reportCount]),
    [["stanford.edu", flagship.id, 71, 1]],
    "the apex's own visit is the row; the marker host is neither its latest nor a row of its own"
  );

  const [page] = buildCategoryEvidencePages([generalized, flagship], 1);
  assert.equal(page.id, "education");
  assert.deepEqual(
    page.sites.map((site) => [site.domain, site.latest.id]),
    [["stanford.edu", flagship.id]]
  );
  assert.equal(page.rollup.siteCount, 1);
});

test("a site's report count means the same retained total on the directory and its category page", () => {
  // Both surfaces print this number in one table cell ("N reports"). The
  // category builder used to pass the eligible reports inside its selected
  // cohort, so chase.com read "1 report" on /categories/money/ beside
  // "12 reports" on /directory/ and "12 reports retained" on its profile. The
  // fixture spans every way a retained report can fall outside that group, so
  // the two counts cannot agree by construction.
  const olderCohort = {
    ...entry("probe").corpusCohort,
    id: "v2-r2:older-methodology:node-playwright",
    methodologyVersion: "older-methodology"
  };
  const reports = [
    entry("current", { domain: "example.com", scannedAt: "2026-07-05T00:00:00.000Z" }),
    entry("older-eligible", { domain: "www.example.com", scannedAt: "2026-07-01T00:00:00.000Z" }),
    entry("capped", { domain: "example.com", capped: true, requestEvidenceComplete: false }),
    entry("failed", { domain: "example.com", status: 403, runOutcome: "failed" }),
    entry("accept-arm", {
      domain: "example.com",
      reportType: "comparison",
      comparisonType: "consent",
      consentMode: "accept-all"
    }),
    entry("other-cohort", { domain: "example.com", corpusCohort: olderCohort, scannedAt: "2026-06-01T00:00:00.000Z" }),
    entry("generalized", {
      domain: "example.com",
      siteKey: null,
      requestedUrl: "https://{label}.example.com/",
      finalUrl: "https://{label}.example.com/"
    })
  ];

  const retained = reports.filter((report) => report.siteKey === "example.com").length;
  const [directoryRow] = buildDirectorySites(reports);
  const [page] = buildCategoryEvidencePages(reports, 1);
  assert.equal(page.cohort.id, reports[0].corpusCohort.id);
  assert.equal(page.sites[0].latest.id, "current");
  assert.equal(directoryRow.reportCount, retained);
  assert.equal(page.sites[0].reportCount, retained, "the category row counts the site's retained reports too");
});

test("directory page count is bounded", () => {
  assert.equal(directoryPageCount(0, 24), 1);
  assert.equal(directoryPageCount(49, 24), 3);
});

test("category pages use one newest eligible report per canonical site", () => {
  const reports: DirectoryEntry[] = [];
  for (let index = 0; index < 5; index += 1) {
    reports.push(
      entry(`site-${index}`, {
        domain: `site-${index}.com`,
        trackerRequests: index,
        scannedAt: `2026-07-0${index + 1}T00:00:00.000Z`
      })
    );
  }
  reports.push(
    entry("older-subdomain", {
      domain: "www.site-0.com",
      trackerRequests: 999,
      scannedAt: "2026-06-01T00:00:00.000Z"
    }),
    entry("capped-sixth", { domain: "capped.net", capped: true, requestEvidenceComplete: false }),
    entry("repeat-incomplete", { domain: "capped.net", requestEvidenceComplete: false }),
    entry("mixed", { domain: "site-0.com", requestEvidenceComplete: false }),
    entry("other", { domain: "excluded.example", category: "other", requestEvidenceComplete: false })
  );

  const [page] = buildCategoryEvidencePages(reports);
  assert.equal(page.id, "news");
  assert.equal(page.sites.length, 5);
  assert.deepEqual(page.omittedSites, ["capped.net"]);
  assert.equal(page.sites[0].latest.id, "site-0");
  assert.equal(page.rollup.siteCount, 5);
  assert.equal(page.rollup.medianTrackers, 2);
  assert.equal(page.lastScannedAt, "2026-07-05T00:00:00.000Z");
  assert.equal(page.cohort.id, reports[0].corpusCohort.id);
});

test("category pages select current passive behavior and Shields pair evidence independently", () => {
  const reports = [
    entry("shields-old", {
      domain: "evidence.example.com",
      reportType: "comparison",
      comparisonType: "shields",
      scannedAt: "2026-06-01T00:00:00.000Z",
      thirdPartyRequests: 90,
      shieldsThirdPartyChange: -20
    }),
    entry("shields-old-category", {
      domain: "old.example.com",
      category: "shopping",
      categoryLabel: "Shopping",
      reportType: "comparison",
      comparisonType: "shields",
      scannedAt: "2026-07-03T00:00:00.000Z",
      shieldsThirdPartyChange: -99
    }),
    entry("shields-newer", {
      domain: "www.example.com",
      reportType: "comparison",
      comparisonType: "shields",
      scannedAt: "2026-07-01T00:00:00.000Z",
      thirdPartyRequests: 70,
      shieldsThirdPartyChange: -8
    }),
    entry("passive-current", {
      domain: "example.com",
      scannedAt: "2026-07-05T00:00:00.000Z",
      thirdPartyRequests: 12,
      shieldsThirdPartyChange: null
    })
  ];

  const [page] = buildCategoryEvidencePages(reports, 1);
  assert.equal(page.sites[0].latest.id, "passive-current");
  assert.equal(page.sites[0].latest.thirdPartyRequests, 12);
  assert.equal(page.rollup.medianThirdParty, 12);
  assert.equal(page.rollup.medianShieldsChange, -8);
  assert.equal(page.rollup.shieldsPairedSites, 1);
});

test("category pages stay gated until the minimum eligible site count is met", () => {
  const reports = [entry("one", { domain: "one.com" }), entry("two", { domain: "two.net" })];
  assert.deepEqual(buildCategoryEvidencePages(reports), []);
  assert.equal(buildCategoryEvidencePages(reports, 2).length, 1);
});

test("category medians select one methodology cohort instead of pooling generations", () => {
  const legacyCohort = {
    id: "v1:legacy-method:producer-unrecorded",
    schemaVersion: 1 as const,
    schemaRevision: null,
    methodologyVersion: "legacy-method",
    methodologyOrigin: "legacy-derived" as const,
    producer: null,
    gpc: true,
    trackerCatalogDigest: "a".repeat(64),
    trackerCatalogOrigin: "legacy-metadata-hash" as const,
    ...SERVICE_ROLE_IDENTITY
  };
  // The r2 cohort is deliberately LARGER and NEWER than the v1 one. With the
  // old size rule this test passed because legacy had three sites to r2s two,
  // so it could not distinguish generation from size and never asserted what
  // its name claims.
  const r2 = [
    entry("r2-a", { domain: "a.com", trackerRequests: 100, scannedAt: "2026-08-10T00:00:00.000Z" }),
    entry("r2-b", { domain: "b.com", trackerRequests: 200, scannedAt: "2026-08-10T00:00:00.000Z" }),
    entry("r2-c", { domain: "f.com", trackerRequests: 300, scannedAt: "2026-08-10T00:00:00.000Z" }),
    entry("r2-d", { domain: "g.com", trackerRequests: 400, scannedAt: "2026-08-10T00:00:00.000Z" })
  ];
  const legacy = [
    entry("v1-a", { domain: "c.com", trackerRequests: 1, corpusCohort: legacyCohort, scannedAt: "2026-07-01T00:00:00.000Z" }),
    entry("v1-b", { domain: "d.com", trackerRequests: 2, corpusCohort: legacyCohort, scannedAt: "2026-07-01T00:00:00.000Z" }),
    entry("v1-c", { domain: "e.com", trackerRequests: 3, corpusCohort: legacyCohort, scannedAt: "2026-07-01T00:00:00.000Z" })
  ];

  // Generation still separates first: a v1 cohort is never displaced by a v2
  // one, so an r2 migration stays visible rather than blending denominators.
  const [page] = buildCategoryEvidencePages([...r2, ...legacy], 1);
  assert.equal(page.cohort.id, legacyCohort.id, "a v1 cohort is not displaced by a v2 one");
  assert.equal(page.sites.length, 3);
  assert.equal(page.rollup.medianTrackers, 2);
});

/**
 * The rule used to be size, and the guard above used to assert it with the
 * message "the larger independently counted cohort wins" while every fixture
 * row shared one `scannedAt`. With recency held constant the test could not
 * distinguish size from freshness, so it was structurally blind to the defect
 * it sat next to.
 *
 * Live consequence at the time of this fix: six of twelve published categories
 * were owned by a frozen `legacy-v1-methodology-unspecified` cohort dated
 * 2026-07-06, each winning on an EXACT TIE against an equally sized
 * current-line cohort up to five weeks newer, resolved by
 * `"v1:legacy-" < "v1:shields-"`. Because a tie survives rescanning the same
 * sites, and a cohort keyed on an unrecorded methodology can never receive
 * another scan, no amount of scanning could move those numbers.
 */
test("a category publishes the newest usable cohort, not the biggest", () => {
  const stale = {
    id: "v1:legacy-v1-methodology-unspecified:producer-unrecorded",
    schemaVersion: 1 as const,
    schemaRevision: null,
    methodologyVersion: "legacy-v1-methodology-unspecified",
    methodologyOrigin: "legacy-derived" as const,
    producer: null,
    gpc: true,
    trackerCatalogDigest: "b".repeat(64),
    trackerCatalogOrigin: "legacy-metadata-hash" as const,
    ...SERVICE_ROLE_IDENTITY
  };
  const fresh = { ...stale, id: "v1:shields-current:producer-node", methodologyVersion: "shields-current" };

  // Same size, same sites, five weeks apart. Under the old rule the stale
  // cohort took the page on the lexicographic tiebreak.
  const older = ["a.com", "b.com", "c.com"].map((domain, index) =>
    entry(`old-${index}`, {
      domain,
      trackerRequests: 1,
      corpusCohort: stale,
      scannedAt: "2026-07-06T00:00:00.000Z"
    })
  );
  const newer = ["a.com", "b.com", "c.com"].map((domain, index) =>
    entry(`new-${index}`, {
      domain,
      trackerRequests: 90,
      corpusCohort: fresh,
      scannedAt: "2026-08-10T00:00:00.000Z"
    })
  );

  const [page] = buildCategoryEvidencePages([...older, ...newer], 1);
  assert.equal(page.cohort.id, fresh.id, "an exact tie must be broken by recency, not by cohort id");
  assert.equal(page.rollup.medianTrackers, 90);
  assert.equal(page.lastScannedAt, "2026-08-10T00:00:00.000Z");
});

test("recency may not buy a category a narrower universe", () => {
  // The composition veto the aggregate already applies, and the reason this
  // cannot be naive newest-wins. Scoped to SUBSTITUTABLE cohorts: two
  // descriptions of the same measurement that differ only in the requested GPC
  // condition. A different methodology is a different question and deliberately
  // does not veto, which is why the fixtures here differ only in `gpc`.
  const wide = {
    id: "v1:same-line:producer-node:gpc-on",
    schemaVersion: 1 as const,
    schemaRevision: null,
    methodologyVersion: "same-line",
    methodologyOrigin: "legacy-derived" as const,
    producer: null,
    gpc: true,
    trackerCatalogDigest: "c".repeat(64),
    trackerCatalogOrigin: "legacy-metadata-hash" as const,
    ...SERVICE_ROLE_IDENTITY
  };
  const narrow = { ...wide, id: "v1:same-line:producer-node:gpc-off", gpc: false };

  const broad = ["a.com", "b.com", "c.com", "d.com", "e.com"].map((domain, index) =>
    entry(`w-${index}`, { domain, trackerRequests: 10, corpusCohort: wide, scannedAt: "2026-07-06T00:00:00.000Z" })
  );
  const thin = [
    entry("n-0", { domain: "a.com", trackerRequests: 99, corpusCohort: narrow, scannedAt: "2026-08-10T00:00:00.000Z" })
  ];

  const [page] = buildCategoryEvidencePages([...broad, ...thin], 1);
  assert.equal(page.cohort.id, wide.id, "a newer cohort measuring one of five sites must not take the page");
  assert.equal(page.sites.length, 5);
});

/**
 * The generation rule is applied to cohorts that could actually carry the page,
 * never before that.
 *
 * `selectPrimaryCorpusCohort` reduces to the v1 generation whenever any v1
 * candidate exists, BEFORE its own floor. That is right for the corpus
 * aggregate. Delegated to unfiltered, it lets a single leftover v1 report beat
 * a complete r2 cohort and then fall under the category floor, deleting a live
 * route from generateStaticParams and sitemap.xml and 404ing its inbound links.
 */
test("a leftover sub-floor v1 report cannot delete a category that r2 can publish", () => {
  const legacyCohort = {
    id: "v1:leftover:producer-unrecorded",
    schemaVersion: 1 as const,
    schemaRevision: null,
    methodologyVersion: "leftover",
    methodologyOrigin: "legacy-derived" as const,
    producer: null,
    gpc: true,
    trackerCatalogDigest: "d".repeat(64),
    trackerCatalogOrigin: "legacy-metadata-hash" as const,
    ...SERVICE_ROLE_IDENTITY
  };

  const r2 = ["a.com", "b.com", "c.com"].map((domain, index) =>
    entry(`r2-${index}`, { domain, trackerRequests: 50, scannedAt: "2026-08-10T00:00:00.000Z" })
  );
  const strayV1 = entry("v1-stray", {
    domain: "a.com",
    trackerRequests: 1,
    corpusCohort: legacyCohort,
    scannedAt: "2026-07-01T00:00:00.000Z"
  });

  const pages = buildCategoryEvidencePages([...r2, strayV1], 3);
  assert.equal(pages.length, 1, "the category must still publish");
  assert.equal(pages[0].cohort.schemaVersion, 2, "a one-site v1 leftover cannot take a three-site page");
  assert.equal(pages[0].sites.length, 3);
});

test("the generation rule still holds between cohorts that can each carry the page", () => {
  // Not a licence to blend: when BOTH clear the floor, v1 still publishes, the
  // same rule the corpus aggregate applies.
  const legacyCohort = {
    id: "v1:publishable:producer-unrecorded",
    schemaVersion: 1 as const,
    schemaRevision: null,
    methodologyVersion: "publishable",
    methodologyOrigin: "legacy-derived" as const,
    producer: null,
    gpc: true,
    trackerCatalogDigest: "e".repeat(64),
    trackerCatalogOrigin: "legacy-metadata-hash" as const,
    ...SERVICE_ROLE_IDENTITY
  };
  const r2 = ["a.com", "b.com", "c.com"].map((domain, index) =>
    entry(`r2-${index}`, { domain, trackerRequests: 50, scannedAt: "2026-08-10T00:00:00.000Z" })
  );
  const v1 = ["d.com", "e.com", "f.com"].map((domain, index) =>
    entry(`v1-${index}`, {
      domain,
      trackerRequests: 5,
      corpusCohort: legacyCohort,
      scannedAt: "2026-07-01T00:00:00.000Z"
    })
  );

  const [page] = buildCategoryEvidencePages([...r2, ...v1], 3);
  assert.equal(page.cohort.schemaVersion, 1, "a publishable v1 cohort is not displaced by r2");
});

/**
 * A page kept on an older cohort says so. At five to nine sites the handoff
 * gate's 10% allowance is less than one site, so a current-line cohort missing
 * a single site cannot take the page, and the page kept saying every row was
 * each site's "newest" eligible visit while the linked profiles showed newer
 * ones: 35 of 41 rows across six categories on the corpus this was found on.
 * Which cohort a category publishes is not changed here; the page discloses
 * what its one denominator leaves out.
 */
test("a category kept on an older cohort discloses listed sites' newer eligible visits", () => {
  const incumbent = {
    id: "v1:subject-validity-v2-line:producer-node",
    schemaVersion: 1 as const,
    schemaRevision: null,
    methodologyVersion: "subject-validity-v2-line",
    methodologyOrigin: "recorded" as const,
    producer: "node-playwright",
    gpc: true,
    trackerCatalogDigest: "f".repeat(64),
    trackerCatalogOrigin: "legacy-metadata-hash" as const,
    ...SERVICE_ROLE_IDENTITY
  };
  const currentLine = {
    ...incumbent,
    id: "v1:current-line:producer-node",
    methodologyVersion: CURRENT_MEASUREMENT_LINE_METHODOLOGY
  };
  const retired = { ...incumbent, id: "v1:retired:producer-node", methodologyVersion: "retired" };
  const domains = ["a.com", "b.com", "c.com", "d.com", "e.com", "f.com"];
  const incumbentRows = domains.map((domain, index) =>
    entry(`v2-${index}`, { domain, corpusCohort: incumbent, scannedAt: "2026-08-24T00:00:00.000Z" })
  );
  const lineRows = (sites: string[]) =>
    sites.map((domain, index) =>
      entry(`v3-${domain}`, {
        domain,
        corpusCohort: currentLine,
        scannedAt: `2026-09-0${index + 1}T00:00:00.000Z`
      })
    );
  // An OLDER eligible visit in another cohort is not newer evidence.
  const olderElsewhere = entry("retired-a", { domain: "a.com", corpusCohort: retired, scannedAt: "2026-07-01T00:00:00.000Z" });

  // The current line misses f.com: 1 of 6 is over the 10% allowance.
  const [kept] = buildCategoryEvidencePages([...incumbentRows, ...lineRows(domains.slice(0, 5)), olderElsewhere]);
  assert.equal(kept.cohort.id, incumbent.id, "the handoff gate keeps the incumbent");
  assert.equal(kept.sites.length, 6);
  assert.deepEqual(kept.newerEligibleOutsideCohort, {
    siteCount: 5,
    newestScannedAt: "2026-09-05T00:00:00.000Z"
  });

  // Once the line covers every site it takes the page, and nothing is newer.
  const [handedOff] = buildCategoryEvidencePages([...incumbentRows, ...lineRows(domains), olderElsewhere]);
  assert.equal(handedOff.cohort.id, currentLine.id);
  assert.equal(handedOff.newerEligibleOutsideCohort, null);
});

test("a feed preserves measurement limits through clarification and suppresses displaced measurements", async () => {
  const visits = ["active", "corrected", "superseded", "withdrawn", "privacy-superseded"].map(id =>
    entry(id, { capped: true, requestEvidenceComplete: false, cookieEvidenceComplete: false }));
  const feed = loadTsxModule<{
    GET(request: Request, context: { params: Promise<{ domain: string }> }): Promise<Response>;
  }>("app/sites/[domain]/feed.xml/route.ts", {
    "@/lib/corpus-overview": { loadCorpusOverview: async () => ({ entries: visits }) },
    "@/lib/published-report-corrections": { publishedReportCorrections: (id: string) => ({
      currentSubjectEvent: { state: id, eventId: "review-" + id, summary: "A & B",
        detailsUrl: "https://example.org/review", publishedAt: "2026-07-03T10:00:00.000Z" }
    }) }
  });
  const response = await feed.GET(new Request("https://example.org/"), { params: Promise.resolve({ domain: "example.com" }) });
  const entries = (await response.text()).split("<entry>").slice(1);
  assert.equal(entries.length, visits.length);
  for (const { id, scannedAt } of visits) {
    const item = entries.find(text => text.includes("/" + id + "/"));
    assert.ok(item);
    assert.ok(item.includes("<published>" + scannedAt + "</published>"));
    assert.ok(item.includes("<updated>2026-07-03T10:00:00.000Z</updated>"));
    assert.ok(item.includes("review-" + id) && item.includes("A &amp; B"));
    for (const phrase of ["At least 12 third-party requests", "third-party cookies not measured", "lower bounds"]) {
      assert.equal(item.includes(phrase), id === "active", id + " · " + phrase);
    }
  }
});

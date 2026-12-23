import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { makeRecordedVisitV3 } from "./v3-test-fixtures";
import { formatReportMarkdownV3, verifyReportV3Json } from "./v3/cli/formatters";
import { runSblCli } from "./v3/cli/index";
import {
  buildVendorFootprintFromSnapshotV3,
  filterStaticCorpusSnapshotV3,
  staticCorpusStatsV3,
  type StaticCorpusSnapshotV3
} from "./v3/corpus-snapshot-client";
import { renderReportV3Pdf, renderReportV3PrintHtml } from "./v3/pdf/browser-rendering-pdf";
import { reportV3Digest, serializePublicSeedReportV3 } from "./v3/redaction";
import {
  getV3RuntimeContext,
  hydrateV3SeedCorpus,
  loadServableReportV3,
  maybePruneExpiredV3Reports,
  persistFreshReportV3,
  reportResponseCacheControlV3,
  resetV3ExpiredPruneForTests,
  resetV3RuntimeContextForTests,
  resolveBlobStoreFromEnv,
  resolveBrowserRenderingFromEnv,
  resolveD1HttpConfigFromEnv,
  resolveRegionalUpstreamsFromEnv,
  resolveV3SeedDir,
  V3_REPORT_RETENTION_MS,
  type V3RuntimeContext
} from "./v3/runtime/store-context";
import { diffScanReportsV3 } from "./v3/runtime/watch-diff";
import {
  applyRegionalProfileV3,
  dispatchScanV3,
  signWorkerDispatchPayloadV3,
  verifyWorkerDispatchSignatureV3
} from "./v3/runtime/worker-dispatch";
import { SCANNER_V3_VERSION } from "./v3/scanner";
import { buildArmSummaryV3 } from "./v3/scanner/summary";
import {
  DERIVED_COUNTS_VERSION_V3,
  type CorpusOverviewStatsV3,
  type FingerprintSignalKindV3,
  type ScanReportV3
} from "./v3/schema";
import {
  assertSafeReportIdV3,
  createFsBlobStoreV3,
  createLayeredBlobStoreV3,
  createReadOnlySeedBlobStoreV3,
  createS3R2BlobStoreV3,
  createWorkerR2BlobStoreV3,
  expiringRetentionBlobKeyV3,
  legacyPdfBlobKeyV3,
  loadReportV3,
  pdfBlobKeyV3,
  R2_BLOB_JSON_MAX_BYTES,
  readSharedSeedWatermarkV3,
  reportBlobKeyV3,
  reportDigestBlobKeyV3,
  reportPdfBlobKeyV3,
  saveReportV3,
  SEED_MANIFEST_WATERMARK_BLOB_KEY_V3,
  SEED_MANIFEST_WATERMARK_PREFIX_V3,
  seedManifestWatermarkBlobKeyV3,
  writeSharedSeedWatermarkV3,
  type BlobStoreV3
} from "./v3/storage/blob-store";
import {
  createCloudflareD1HttpExecutorV3,
  D1ReportIndexStoreV3,
  isLiveReportRowV3,
  openCloudflareD1HttpReportIndex,
  openNodeSqliteReportIndex
} from "./v3/storage/report-index";
import { loadTsxModule, renderTsxComponent } from "./v3-test-render";

function makeReport(overrides: {
  reportId: string;
  canonicalDomain: string;
  scannedAt: string;
  egressRegion?: string;
  thirdPartyDomains?: number;
  darkPatternScore?: number;
  keystrokeLeaks?: number;
  cnameCloaks?: number;
  serverSideTagging?: boolean;
  beacons?: ScanReportV3["leadArm"]["beacons"];
  beaconIdentifiers?: ("email" | "phone" | "name" | "address" | "date_of_birth" | "gender" | "external_id")[];
  fingerprintKinds?: FingerprintSignalKindV3[];
  unmentionedEntities?: string[];
  topEntities?: ScanReportV3["leadArm"]["summary"]["topEntities"];
  topHighlightTitle?: string;
}): ScanReportV3 {
  const domain = overrides.canonicalDomain;
  const thirdPartyDomains = overrides.thirdPartyDomains ?? 8;
  const darkPatternScore = overrides.darkPatternScore ?? 10;
  const keystrokeCount = overrides.keystrokeLeaks ?? 0;
  const cnameCount = overrides.cnameCloaks ?? 0;
  const fpKinds = overrides.fingerprintKinds ?? [];
  const sgtm = overrides.serverSideTagging ?? false;
  const topEntities = overrides.topEntities ?? [
    {
      entity: "Google Analytics",
      parentOrg: "Alphabet",
      category: "analytics",
      requests: 6,
      domains: 1
    },
    {
      entity: "Meta Pixel",
      parentOrg: "Meta",
      category: "advertising",
      requests: 4,
      domains: 1
    }
  ];

  return {
    schemaVersion: 3,
    reportId: overrides.reportId,
    scannedAt: overrides.scannedAt,
    targetUrl: `https://${domain}/`,
    finalUrl: `https://${domain}/`,
    canonicalDomain: domain,
    provenance: {
      schemaVersion: 3,
      scannerVersion: SCANNER_V3_VERSION,
      buildCommit: "d".repeat(40),
      engineVersions: {
        chromium: "159.0.0.0",
        playwright: "1.65.1",
        adblockRust: "0.12.5",
        filterListsDigest: "a".repeat(64),
        entityCatalogDigest: "def456"
      },
      egressRegion: overrides.egressRegion ?? "us-east",
      locale: "en-US",
      timezone: "America/New_York",
      acquisition: "live-api"
    },
    leadArm: makeRecordedVisitV3(domain, thirdPartyDomains, topEntities, {
      armId: "baseline",
      label: "Baseline visit",
      conditions: {
        device: "desktop",
        gpcEnabled: false,
        shieldsMode: "off",
        consentMode: "observe",
        scrollCheck: true,
        activeInputProbe: true,
        policyCheck: true
      },
      loadOutcome: "ok",
      httpStatus: 200,
      finalUrl: `https://${domain}/`,
      durationMs: 2500,
      phases: [
        { name: "passive-load", startedAtMs: 0, endedAtMs: 1200, status: "completed" },
        { name: "scroll-interaction", startedAtMs: 1200, endedAtMs: 2000, status: "completed" },
        { name: "active-input", startedAtMs: 2000, endedAtMs: 2500, status: "completed" }
      ],
      probes: {
        network: { status: "complete" },
        websockets: { status: "complete" },
        serviceWorkers: { status: "complete" },
        cookies: { status: "complete" },
        storage: { status: "complete" },
        beacons: { status: "complete" },
        cname: { status: "complete" },
        fingerprinting: { status: "complete" },
        keystrokes: { status: "complete" },
        consent: { status: "complete" },
        policy: { status: "complete" }
      },
      websockets: [],
      serviceWorkers: [],
      beacons: overrides.beacons ?? [
        {
          platform: "Google Analytics 4",
          product: "GA4",
          format: "ga4",
          endpointHost: sgtm ? `metrics.${domain}` : "www.google-analytics.com",
          firstPartyEndpoint: sgtm,
          serverSideTagging: sgtm,
          events: ["page_view"],
          scrollDepths: [75],
          consentModeSignals: [],
          identifierCategories: overrides.beaconIdentifiers ?? ["external_id"],
          requests: 3,
          phases: ["passive-load"],
          complete: true
        }
      ],
      cnameCloaks: Array.from({ length: cnameCount }, (_, i) => ({
        host: `t${i}.${domain}`,
        cnameChain: [`t${i}.${domain}`, "collector.criteo.com"],
        targetDomain: "collector.criteo.com",
        entity: {
          entity: "Criteo",
          parentOrg: "Criteo",
          category: "advertising",
          region: "EU",
          confidence: "cname-uncloaked",
          matchedDomain: "criteo.com"
        },
        shieldsMatched: true,
        requestCount: 2
      })),
      fingerprinting: fpKinds.map((kind) => ({
        kind,
        count: 2,
        realms: ["main"],
        apis: [kind],
        scriptDomains: [`cdn.${domain}`],
        evidence: { observed: true }
      })),
      keystrokes: {
        discovery: { limits: [], searchExcluded: 0 },
        fieldsTyped: 2,
        iframeFieldsTyped: 0,
        shadowDomFieldsTyped: 1,
        fieldTypes: ["email", "text"],
        leaks: Array.from({ length: keystrokeCount }, () => ({
          domain: "collector.replay.example",
          registrableDomain: "replay.example",
          thirdParty: true,
          transport: "http-body",
          encoding: "plain",
          phase: "active-input"
        }))
      },
      consent: {
        mode: "observe",
        banner: {
          detected: true,
          cmp: "OneTrust",
          hasFirstLayerAccept: true,
          hasFirstLayerReject: darkPatternScore < 25,
          hasSettingsEntry: true
        },
        interaction: {
          attempted: false,
          clicked: false,
          layer: null
        },
        verification: {
          tcf: { present: false, gdprApplies: null, eventStatus: null, state: "unavailable" },
          gpp: { present: false, applicableSections: [], state: "unavailable" },
          usp: { present: false, optOutSale: null },
          googleConsentMode: [],
          cmpCookies: [],
          consistency: "unavailable"
        }
      },
      policy: {
        url: `https://${domain}/privacy`,
        language: "en",
        textLength: 2400,
        fromIframe: false,
        claims: [{ kind: "honors-gpc", quote: "We honor Global Privacy Control signals." }],
        mentionedEntities: ["Google Analytics"],
        unmentionedEntities: overrides.unmentionedEntities ?? []
      }
    }),
    comparisonArms: [],
    comparisons: [],
    highlights: [
      {
        id: "hl-1",
        severity: keystrokeCount > 0 ? "critical" : "medium",
        category: keystrokeCount > 0 ? "keystrokes" : "third-parties",
        title: overrides.topHighlightTitle ?? `${domain} contacted ${thirdPartyDomains} third-party domains`,
        detail: "Observed during controlled visit."
      }
    ]
  };
}

test("D1ReportIndexStoreV3 supports indexing, faceted search, site history, reverse vendor lookup, stats & expiry", async () => {
  const { store, close } = await openNodeSqliteReportIndex(":memory:");
  try {
    const rAlphaOld = makeReport({
      reportId: "20261120-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      canonicalDomain: "alpha.example",
      scannedAt: "2026-11-20T10:00:00.000Z",
      thirdPartyDomains: 5,
      darkPatternScore: 10
    });
    const rAlphaNew = makeReport({
      reportId: "20261125-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      canonicalDomain: "alpha.example",
      scannedAt: "2026-11-25T10:00:00.000Z",
      egressRegion: "eu-central",
      thirdPartyDomains: 18,
      darkPatternScore: 55,
      keystrokeLeaks: 2,
      cnameCloaks: 1,
      serverSideTagging: true,
      fingerprintKinds: ["canvas", "mutation-observer-replay"]
    });
    const rBeta = makeReport({
      reportId: "20261125-cccccccccccccccccccccccccccccccc",
      canonicalDomain: "beta.example",
      scannedAt: "2026-11-25T11:00:00.000Z",
      egressRegion: "us-east",
      thirdPartyDomains: 3,
      darkPatternScore: 0,
      topEntities: [
        {
          entity: "Google Analytics",
          parentOrg: "Alphabet",
          category: "analytics",
          requests: 2,
          domains: 1
        }
      ]
    });
    const rExpired = makeReport({
      reportId: "20261101-dddddddddddddddddddddddddddddddd",
      canonicalDomain: "expired.example",
      scannedAt: "2026-11-01T10:00:00.000Z",
      thirdPartyDomains: 1
    });

    await store.indexReport(rAlphaOld, { r2Key: "v3/reports/alpha-old.json", visibility: "corpus" });
    await store.indexReport(rAlphaNew, { r2Key: "v3/reports/alpha-new.json", visibility: "corpus" });
    await store.indexReport(rBeta, { r2Key: "v3/reports/beta.json", visibility: "public" });
    await store.indexReport(rExpired, {
      r2Key: "v3/reports/expired.json",
      visibility: "public",
      expiresAt: "2026-11-10T00:00:00.000Z"
    });

    // Reads below are pinned to a time before expired.example expires, so it still counts.
    const beforeExpiry = "2026-11-05T12:00:00.000Z";

    // Latest-per-site deduplicates alpha.example (2 reports -> 1 latest)
    const allLatest = await store.queryCorpus({ latestPerSite: true }, beforeExpiry);
    assert.equal(allLatest.total, 3);
    assert.equal(allLatest.items.find((i) => i.canonicalDomain === "alpha.example")?.reportId, rAlphaNew.reportId);

    // All-history returns both alpha reports
    const allHistory = await store.queryCorpus(
      { latestPerSite: false, query: "https://www.alpha.example" },
      beforeExpiry
    );
    assert.equal(allHistory.total, 2);

    // Faceted behavioral filters
    const filtered = await store.queryCorpus({
      region: "eu-central",
      hasKeystrokeLeaks: true,
      hasCnameCloaks: true,
      hasServerSideTagging: true,
      hasFingerprinting: true,
      parentOrg: "Meta"
    }, beforeExpiry);
    assert.equal(filtered.total, 1);
    assert.equal(filtered.items[0].canonicalDomain, "alpha.example");

    // Site history ordering (newest first)
    const history = await store.getSiteHistory("alpha.example", 25, beforeExpiry);
    assert.equal(history.length, 2);
    assert.equal(history[0].reportId, rAlphaNew.reportId);
    assert.equal(history[1].reportId, rAlphaOld.reportId);

    // Reverse vendor lookup by entity & parent org
    const gaFootprint = await store.getEntityFootprint("Google Analytics", 100, beforeExpiry);
    assert.equal(gaFootprint.corpusSites, 3);
    assert.equal(gaFootprint.totalSites, 3);
    assert.equal(gaFootprint.prevalencePct, 100);

    const metaFootprint = await store.getEntityFootprint("Meta", 100, beforeExpiry);
    assert.equal(metaFootprint.totalSites, 2); // alpha.example + expired.example

    // Aggregate corpus stats
    const stats = await store.getCorpusOverviewStats(beforeExpiry);
    assert.equal(stats.totalReports, 4);
    assert.equal(stats.distinctSites, 3);
    assert.equal(stats.medianThirdPartyDomains, 3); // [1, 3, 18]
    assert.equal(stats.sitesWithKeystrokeLeaks, 1);
    assert.equal(stats.sitesWithCnameCloaks, 1);
    assert.equal(stats.sitesWithServerSideTagging, 1);
    assert.equal("sitesWithFingerprinting" in stats, false, "network coverage alone cannot qualify a fingerprinting total");
    assert.equal(stats.topParentOrgs[0].parentOrg, "Alphabet");

    // Once expired.example has expired, every index read leaves it out, row or no row.
    const afterExpiry = "2026-11-25T12:00:00.000Z";
    assert.equal((await store.queryCorpus({ latestPerSite: true }, afterExpiry)).total, 2);
    assert.equal((await store.queryCorpus({ latestPerSite: false }, beforeExpiry)).total, 4);
    const everyLiveRow = await store.queryCorpus({ latestPerSite: false }, afterExpiry);
    assert.equal(everyLiveRow.total, 3);
    assert.equal(everyLiveRow.items.length, 3);
    assert.equal((await store.getSiteHistory("expired.example", 25, beforeExpiry)).length, 1);
    assert.equal((await store.getSiteHistory("expired.example", 25, afterExpiry)).length, 0);
    const gaAfter = await store.getEntityFootprint("Google Analytics", 100, afterExpiry);
    assert.equal(gaAfter.corpusSites, 2);
    assert.equal(gaAfter.totalSites, 2);
    assert.equal((await store.getEntityFootprint("Meta", 100, afterExpiry)).totalSites, 1); // alpha.example
    const statsAfter = await store.getCorpusOverviewStats(afterExpiry);
    assert.equal(statsAfter.totalReports, 3);
    assert.equal(statsAfter.distinctSites, 2);
    assert.equal(statsAfter.medianThirdPartyDomains, 10.5); // [3, 18]
    // Live means expires_at is later than now, so the expiry instant itself is expired.
    assert.equal((await store.queryCorpus({ latestPerSite: true }, "2026-11-10T00:00:00.000Z")).total, 2);
    assert.equal((await store.queryCorpus({ latestPerSite: true }, "2026-11-09T23:59:59.999Z")).total, 3);
    // With no "now" given, a read uses the real clock, which is past this expiry.
    assert.equal((await store.queryCorpus({ latestPerSite: true })).total, 2);

    // Expiry cleanup
    const removed = await store.deleteExpiredRows("2026-11-25T12:00:00.000Z");
    assert.equal(removed, 1);
    assert.equal(await store.getReportMeta(rExpired.reportId), null);
    assert.equal((await store.getCorpusOverviewStats(beforeExpiry)).distinctSites, 2);
  } finally {
    close();
  }
});

test("a newer expired report does not hide an older live report of the same site", async () => {
  const { store, close } = await openNodeSqliteReportIndex(":memory:");
  try {
    const olderLive = makeReport({
      reportId: "20261120-e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0",
      canonicalDomain: "same.example",
      scannedAt: "2026-11-20T10:00:00.000Z"
    });
    const newerExpired = makeReport({
      reportId: "20261126-f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0",
      canonicalDomain: "same.example",
      scannedAt: "2026-11-26T10:00:00.000Z"
    });
    await store.indexReport(olderLive, { r2Key: reportBlobKeyV3(olderLive.reportId), visibility: "public" });
    await store.indexReport(newerExpired, {
      r2Key: reportBlobKeyV3(newerExpired.reportId),
      visibility: "public",
      expiresAt: "2026-11-27T00:00:00.000Z"
    });

    // While both are live, the newer report is the latest.
    const bothLive = "2026-11-26T12:00:00.000Z";
    assert.equal((await store.queryCorpus({ latestPerSite: true }, bothLive)).items[0]?.reportId, newerExpired.reportId);

    const now = "2026-11-30T00:00:00.000Z";
    for (const visibility of ["all-public", "public"] as const) {
      const latest = await store.queryCorpus({ latestPerSite: true, visibility }, now);
      assert.equal(latest.total, 1, `queryCorpus ${visibility}`);
      assert.equal(latest.items[0]?.reportId, olderLive.reportId, `queryCorpus ${visibility}`);
    }
    const history = await store.getSiteHistory("same.example", 25, now);
    assert.deepEqual(
      history.map((row) => row.reportId),
      [olderLive.reportId]
    );
    const footprint = await store.getEntityFootprint("Google Analytics", 100, now);
    assert.equal(footprint.corpusSites, 1);
    assert.equal(footprint.totalSites, 1);
    assert.deepEqual(
      footprint.sites.map((site) => site.reportId),
      [olderLive.reportId]
    );
    const stats = await store.getCorpusOverviewStats(now);
    assert.equal(stats.totalReports, 1);
    assert.equal(stats.distinctSites, 1);
    assert.equal(stats.topParentOrgs.find((org) => org.parentOrg === "Alphabet")?.siteCount, 1);
  } finally {
    close();
  }
});

test("BlobStoreV3 (FS + Worker R2) enforces ID safety, path traversal protection, and round-trips", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-blob-"));
  try {
    const fsStore = createFsBlobStoreV3(dir);
    const report = makeReport({
      reportId: "20261125-0123456789abcdef0123456789abcdef",
      canonicalDomain: "shop.example",
      scannedAt: "2026-11-25T12:00:00.000Z"
    });

    const key = await saveReportV3(fsStore, report);
    assert.equal(key, `v3/reports/${report.reportId}.json`);
    const loaded = await loadReportV3(fsStore, report.reportId);
    assert.ok(loaded);
    assert.equal(loaded.reportId, report.reportId);
    assert.equal(loaded.canonicalDomain, "shop.example");

    assert.throws(() => assertSafeReportIdV3("../etc/passwd"), /Invalid v3 report ID/);
    await assert.rejects(() => fsStore.putJson("../../escape.json", "{}"), /path traversal/);

    // Worker R2 binding adapter
    const mem = new Map<string, string | Uint8Array>();
    const r2Store = createWorkerR2BlobStoreV3({
      async put(k, val) {
        mem.set(k, val instanceof ArrayBuffer ? new Uint8Array(val) : val);
      },
      async get(k) {
        const v = mem.get(k);
        if (v === undefined) return null;
        return {
          async text() {
            return typeof v === "string" ? v : Buffer.from(v).toString("utf8");
          },
          async arrayBuffer() {
            const buf = typeof v === "string" ? Buffer.from(v, "utf8") : Buffer.from(v);
            return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
          }
        };
      },
      async delete(k) {
        mem.delete(k);
      }
    });

    await saveReportV3(r2Store, report);
    const fromR2 = await loadReportV3(r2Store, report.reportId);
    assert.equal(fromR2?.reportId, report.reportId);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("renderReportV3PrintHtml escapes XSS and renderReportV3Pdf offloads + caches in R2", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-pdf-"));
  try {
    const cacheStore = createFsBlobStoreV3(dir);
    const report = makeReport({
      reportId: "20261125-fedcba9876543210fedcba9876543210",
      canonicalDomain: "xss.example",
      scannedAt: "2026-11-25T12:00:00.000Z",
      topHighlightTitle: `<script>alert("stored-xss")</script>`,
      topEntities: [
        { entity: `<script>alert("xss")</script>`, parentOrg: "TestOrg", category: "analytics", requests: 2, domains: 1 }
      ]
    });

    const html = renderReportV3PrintHtml(report);
    assert.match(html, /Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';"/);
    assert.doesNotMatch(html, /<script>alert/);
    assert.doesNotMatch(html, /stored-xss/, "stored highlight titles must not be rendered verbatim");
    assert.match(html, /&lt;script&gt;alert\(&quot;xss&quot;\)&lt;\/script&gt;/);
    assert.match(html, /Canonical SHA-256: [a-f0-9]{64}/);

    let fetchCalls = 0;
    const fakePdf = new Uint8Array(Buffer.from("%PDF-1.7\n%mock\n"));
    const mockFetch: typeof fetch = async (input, init) => {
      fetchCalls += 1;
      assert.match(String(input), /\/accounts\/acct-123\/browser-rendering\/pdf$/);
      assert.equal((init?.headers as Record<string, string>)?.authorization, "Bearer tok-secret");
      return new Response(fakePdf, { status: 200, headers: { "content-type": "application/pdf" } });
    };

    const first = await renderReportV3Pdf(report, {
      cacheStore,
      cloudflareBrowserRendering: { accountId: "acct-123", apiToken: "tok-secret" },
      fetchImpl: mockFetch
    });
    assert.equal(first.source, "cloudflare-browser-rendering");
    assert.equal(fetchCalls, 1);
    assert.deepEqual(first.pdf, fakePdf);

    // Second render hits R2 cache with zero upstream calls
    const second = await renderReportV3Pdf(report, {
      cacheStore,
      cloudflareBrowserRendering: { accountId: "acct-123", apiToken: "tok-secret" },
      fetchImpl: mockFetch
    });
    assert.equal(second.source, "filesystem-cache");
    assert.equal(fetchCalls, 1);
    assert.deepEqual(second.pdf, fakePdf);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("dispatchScanV3 supports pure-Cloudflare default + HMAC-signed regional worker upstreams", async () => {
  const nowMs = 1_764_100_000_000;
  const sampleReport = makeReport({
    reportId: "20261125-11112222333344445555666677778888",
    canonicalDomain: "eu-site.example",
    scannedAt: new Date(nowMs).toISOString(),
    egressRegion: "eu-central"
  });
  sampleReport.provenance.locale = "de-DE";
  sampleReport.provenance.timezone = "Europe/Berlin";

  // Regional profile enrichment sets locale & timezone without fabricating
  // physical egress unless verifiedEgress is true.
  const euReq = applyRegionalProfileV3({ url: "https://eu-site.example/" }, "eu-central");
  assert.equal(euReq.egressRegion, undefined);
  assert.equal(euReq.locale, "de-DE");
  assert.equal(euReq.timezone, "Europe/Berlin");
  assert.equal(applyRegionalProfileV3({ url: "https://eu-site.example/" }, "eu-central", { verifiedEgress: true }).egressRegion, "eu-central");

  // Default path when no upstream matches must NOT forge egressRegion
  const defaultRes = await dispatchScanV3(
    { url: "https://eu-site.example/" },
    {
      region: "eu-central",
      upstreams: [],
      defaultExecutor: async (req) => {
        assert.equal(req.locale, "de-DE");
        assert.equal(req.egressRegion, undefined);
        return sampleReport;
      }
    }
  );
  assert.equal(defaultRes.backend, "cloudflare-default");

  // Regional signed upstream dispatch
  const secret = "super-secret-regional-dispatch-key-32b";
  let capturedSig = "";
  let capturedTs = "";
  let capturedBody = "";

  const regionalRes = await dispatchScanV3(
    { url: "https://eu-site.example/" },
    {
      region: "eu-central",
      upstreams: [{ region: "eu-central", endpointUrl: "https://eu.worker.example", hmacSecret: secret }],
      defaultExecutor: async () => {
        throw new Error("Should not call default executor");
      },
      nowMs: () => nowMs,
      fetchImpl: async (input, init) => {
        assert.equal(String(input), "https://eu.worker.example/internal/v3/scan");
        const headers = init?.headers as Record<string, string>;
        capturedSig = headers["x-sbl-dispatch-sig"];
        capturedTs = headers["x-sbl-dispatch-ts"];
        capturedBody = String(init?.body ?? "");
        assert.equal(headers["x-sbl-dispatch-nonce"], undefined);
        assert.equal(JSON.parse(capturedBody).egressRegion, "eu-central");
        return new Response(JSON.stringify(sampleReport), {
          status: 200,
          headers: { "content-type": "application/json" }
        });
      }
    }
  );
  assert.equal(regionalRes.backend, "regional-http-worker");

  // Upstream mismatch guards: wrong target, wrong conditions, missing comparison arm, wrong region/locale, or stale report must reject
  const dispatchWith = (returnedReport: ScanReportV3, requestOverrides: Partial<{ comparisons: ("gpc")[] }> = {}) =>
    dispatchScanV3(
      { url: "https://eu-site.example/", ...requestOverrides },
      {
        region: "eu-central",
        upstreams: [{ region: "eu-central", endpointUrl: "https://eu.worker.example", hmacSecret: secret }],
        defaultExecutor: async () => {
          throw new Error("Should not call default executor");
        },
        nowMs: () => nowMs,
        fetchImpl: async () =>
          new Response(JSON.stringify(returnedReport), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
      }
    );

  const wrongTarget = structuredClone(sampleReport);
  wrongTarget.targetUrl = "https://other.example/";
  await assert.rejects(() => dispatchWith(wrongTarget), /targetUrl mismatch/);

  const wrongDevice = structuredClone(sampleReport);
  wrongDevice.leadArm.conditions.device = "mobile";
  await assert.rejects(() => dispatchWith(wrongDevice), /leadArm\.conditions\.device mismatch/);

  await assert.rejects(() => dispatchWith(sampleReport, { comparisons: ["gpc"] }), /comparisonArms mismatch/);

  const wrongRegion = structuredClone(sampleReport);
  wrongRegion.provenance.egressRegion = "us-east";
  await assert.rejects(() => dispatchWith(wrongRegion), /egressRegion mismatch/);

  const staleReport = structuredClone(sampleReport);
  staleReport.scannedAt = new Date(nowMs - 10 * 60_000).toISOString();
  await assert.rejects(() => dispatchWith(staleReport), /outside the active dispatch window/);

  // Signature verification: valid, tampered, expired
  assert.equal(
    verifyWorkerDispatchSignatureV3({
      secret,
      timestampSec: capturedTs,
      signatureHex: capturedSig,
      body: capturedBody,
      nowMs
    }),
    true
  );
  assert.equal(
    verifyWorkerDispatchSignatureV3({
      secret,
      timestampSec: capturedTs,
      signatureHex: capturedSig,
      body: `${capturedBody} `,
      nowMs
    }),
    false
  );
  assert.equal(
    verifyWorkerDispatchSignatureV3({
      secret,
      timestampSec: capturedTs,
      signatureHex: signWorkerDispatchPayloadV3(secret, capturedTs, capturedBody),
      body: capturedBody,
      nowMs: nowMs + 120_000
    }),
    false
  );

  // Env parsers
  const parsedUpstreams = resolveRegionalUpstreamsFromEnv({
    SITE_BEHAVIOR_LAB_REGIONAL_WORKERS_JSON: JSON.stringify([
      { region: "eu-central", endpointUrl: "https://eu.example", hmacSecret: secret },
      { region: "invalid", endpointUrl: "https://bad.example", hmacSecret: secret }
    ])
  });
  assert.equal(parsedUpstreams.length, 1);
  assert.equal(parsedUpstreams[0].region, "eu-central");
  assert.deepEqual(
    resolveBrowserRenderingFromEnv({ CLOUDFLARE_ACCOUNT_ID: "a1", CLOUDFLARE_API_TOKEN: "t1" }),
    { accountId: "a1", apiToken: "t1", endpointBase: undefined }
  );
});

test("diffScanReportsV3 identifies regressions and improvements accurately", () => {
  const prev = makeReport({
    reportId: "20261120-00000000000000000000000000000001",
    canonicalDomain: "news.example",
    scannedAt: "2026-11-20T00:00:00.000Z",
    thirdPartyDomains: 10,
    darkPatternScore: 15,
    keystrokeLeaks: 0,
    cnameCloaks: 0,
    serverSideTagging: false,
    beaconIdentifiers: ["external_id"],
    fingerprintKinds: [],
    unmentionedEntities: []
  });

  const regressed = makeReport({
    reportId: "20261125-00000000000000000000000000000002",
    canonicalDomain: "news.example",
    scannedAt: "2026-11-25T00:00:00.000Z",
    thirdPartyDomains: 17,
    darkPatternScore: 45,
    keystrokeLeaks: 1,
    cnameCloaks: 1,
    serverSideTagging: true,
    beaconIdentifiers: ["external_id", "email"],
    fingerprintKinds: ["canvas", "mutation-observer-replay"],
    unmentionedEntities: ["Criteo"],
    topEntities: [
      { entity: "Google Analytics", parentOrg: "Alphabet", category: "analytics", requests: 6, domains: 1 },
      { entity: "Meta Pixel", parentOrg: "Meta", category: "advertising", requests: 4, domains: 1 },
      { entity: "Criteo", parentOrg: "Criteo", category: "advertising", requests: 3, domains: 1 }
    ]
  });

  const diff = diffScanReportsV3(prev, regressed);
  const kinds = new Set(diff.regressions.map((r) => r.kind));
  assert.ok(kinds.has("new-keystroke-leak"));
  assert.ok(kinds.has("new-cname-cloak"));
  assert.ok(kinds.has("new-server-side-tagging"));
  assert.ok(kinds.has("new-beacon-identifiers"));
  assert.ok(kinds.has("new-fingerprint-signal"));
  assert.ok(kinds.has("third-party-domain-spike"));
  assert.ok(kinds.has("policy-disclosure-regression"));
  assert.equal(diff.regressions.find((r) => r.kind === "new-keystroke-leak")?.severity, "critical");
  assert.deepEqual(diff.entitiesAdded, ["Criteo"]);
  assert.equal(diff.metrics.thirdPartyDomainsDelta, 7);

  assert.deepEqual(diffScanReportsV3(regressed, prev).improvements, []);
  const recovered = { ...prev, scannedAt: "2026-11-26T00:00:00.000Z", reportId: "20261126-00000000000000000000000000000003" };
  const improved = diffScanReportsV3(regressed, recovered);
  assert.equal(improved.regressions.length, 0);
  assert.ok(improved.improvements.some((s) => /Pre-submission typing test transmissions dropped/i.test(s)));
  assert.ok(improved.improvements.some((s) => /Removed fingerprinting signals/i.test(s)));
  assert.ok(improved.improvements.some((s) => /Third-party domains reduced/i.test(s)));
});

test("diffScanReportsV3 compares first-party request patterns without inferring forwarding or alerting on a renamed platform", () => {
  const previous = makeReport({
    reportId: "20261120-00000000000000000000000000000013",
    canonicalDomain: "news.example",
    scannedAt: "2026-11-20T00:00:00.000Z",
    serverSideTagging: true,
    beaconIdentifiers: ["email"]
  });
  const current = structuredClone(previous);
  current.reportId = "20261125-00000000000000000000000000000014";
  current.scannedAt = "2026-11-25T00:00:00.000Z";
  const legacy = previous.leadArm.beacons[0];
  legacy.platform = "Google Analytics (sGTM)";
  legacy.product = "GA4 via Server-Side Tag Manager";
  const namesOnly = diffScanReportsV3(previous, current);
  assert.equal(namesOnly.comparability.families.beacons.status, "comparable");
  assert.deepEqual(namesOnly.beaconsAdded, []);
  assert.deepEqual(namesOnly.beaconsRemoved, []);
  assert.deepEqual(namesOnly.regressions, []);

  current.leadArm.beacons[0].endpointHost = "new.news.example";
  const changed = diffScanReportsV3(previous, current);
  assert.equal(changed.beaconsAdded.length, 1);
  assert.equal(changed.beaconsRemoved.length, 1);
  assert.doesNotMatch(changed.beaconsRemoved[0], /sGTM|server.side/i);
  const pattern = changed.regressions.find((alert) => alert.kind === "new-server-side-tagging");
  assert.ok(pattern);
  assert.equal(pattern.severity, "medium");
  assert.match(pattern.title, /first-party analytics request pattern/i);
  assert.match(pattern.detail, /new\.news\.example/);
  assert.doesNotMatch(pattern.title + pattern.detail, /sGTM|server.side tagging|gateway/i);

  const reverse = structuredClone(previous);
  reverse.scannedAt = "2026-11-26T00:00:00.000Z";
  reverse.reportId = "20261126-00000000000000000000000000000015";
  reverse.leadArm.beacons[0].identifierCategories.push("phone");
  const fields = diffScanReportsV3(current, reverse).regressions.find((alert) => alert.kind === "new-beacon-identifiers");
  assert.ok(fields);
  assert.match(fields.detail, /phone/);
  assert.doesNotMatch(fields.detail, /email|sGTM|server.side/i);
  assert.equal(legacy.platform, "Google Analytics (sGTM)");
});

test("diffScanReportsV3 judges only elevated fingerprinting kinds and reports removals beside additions", () => {
  const pair = (prevKinds: FingerprintSignalKindV3[], currKinds: FingerprintSignalKindV3[]) =>
    diffScanReportsV3(
      makeReport({
        reportId: "20261120-00000000000000000000000000000011",
        canonicalDomain: "telemetry.example",
        scannedAt: "2026-11-20T00:00:00.000Z",
        fingerprintKinds: prevKinds
      }),
      makeReport({
        reportId: "20261125-00000000000000000000000000000012",
        canonicalDomain: "telemetry.example",
        scannedAt: "2026-11-25T00:00:00.000Z",
        fingerprintKinds: currKinds
      })
    );
  const fingerprintAlerts = (d: ReturnType<typeof diffScanReportsV3>) =>
    d.regressions.filter((r) => r.kind === "new-fingerprint-signal");
  const removedLines = (d: ReturnType<typeof diffScanReportsV3>) =>
    d.improvements.filter((s) => /^Removed fingerprinting signals/.test(s));

  // Telemetry-only kinds appear and an elevated kind goes away: no alert, one removal.
  const telemetryOnly = pair(["canvas"], ["document-cookie-writes", "client-hints-high-entropy"]);
  assert.equal(telemetryOnly.comparability.families.fingerprinting.status, "comparable");
  assert.deepEqual(fingerprintAlerts(telemetryOnly), []);
  assert.deepEqual(telemetryOnly.fingerprintsAdded, []);
  assert.deepEqual(telemetryOnly.fingerprintsRemoved, ["canvas"]);
  assert.deepEqual(removedLines(telemetryOnly), ["Removed fingerprinting signals: canvas."]);

  // A telemetry kind going away is not an improvement either.
  const telemetryGone = pair(["document-cookie-writes", "client-hints-high-entropy"], []);
  assert.deepEqual(fingerprintAlerts(telemetryGone), []);
  assert.deepEqual(removedLines(telemetryGone), []);
  assert.deepEqual(telemetryGone.fingerprintsRemoved, []);

  // One elevated kind added and another removed: both lines, the alert names only the elevated kind.
  const swapped = pair(["canvas", "document-cookie-writes"], ["mutation-observer-replay", "client-hints-high-entropy"]);
  const alerts = fingerprintAlerts(swapped);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].severity, "high");
  assert.equal(alerts[0].title, "New fingerprinting or DOM-replay signals appeared (mutation-observer-replay)");
  assert.deepEqual(swapped.fingerprintsAdded, ["mutation-observer-replay"]);
  assert.deepEqual(swapped.fingerprintsRemoved, ["canvas"]);
  assert.deepEqual(removedLines(swapped), ["Removed fingerprinting signals: canvas."]);
  // The lists agree with the diff's own elevated-kind delta.
  assert.equal(
    swapped.metrics.fingerprintKindsDelta,
    swapped.fingerprintsAdded.length - swapped.fingerprintsRemoved.length
  );
});

test("D1 bootstrap and runtime create equivalent tables, constraints and indexes", async t => {
  const { V3_INDEX_SCHEMA_STATEMENTS } = await import("./v3/storage/report-index");
  const schema = (sql: string) => {
    const db = new DatabaseSync(":memory:");
    t.after(() => db.close());
    db.exec(sql);
    const rows = db.prepare("SELECT name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name").all();
    return rows.map(row => String(row.sql).replace(/\s+/g, " "));
  };
  assert.deepEqual(schema(await readFile("lib/v3/storage/d1-schema.sql", "utf8")), schema(V3_INDEX_SCHEMA_STATEMENTS.join(";")));
});

test("D1 retries transient reads and idempotent DDL, never ambiguous writes or malformed replies", async () => {
  const calls: string[] = [];
  const config = {
    accountId: "acct", databaseId: "db", apiToken: "fake",
    fetchImpl: (async (_input, init) => {
      const { sql } = JSON.parse(String(init?.body));
      calls.push(sql);
      if (sql.includes("broken")) return Response.json({ success: true, result: [] });
      if (sql.includes("partial")) return Response.json({ success: true, result: [{ success: true }, { success: false }] });
      if (sql.includes("fail-write")) throw new TypeError("connection lost");
      if (calls.length === 1) return new Response(null, { status: 502 });
      if (sql === "SELECT 1" && calls.filter(q => q === sql).length === 1) throw new TypeError("offline");
      if (sql.startsWith("PRAGMA table_info")) {
        const db = new DatabaseSync(":memory:");
        try {
          db.exec(calls[0]);
          return Response.json({ success: true, result: [{ success: true, results: db.prepare(sql).all() }] });
        } finally { db.close(); }
      }
      return Response.json({
        success: true, result: sql.split(";").filter(Boolean).map(() => ({ success: true, results: [{ n: 1 }] }))
      });
    }) as typeof fetch
  };
  await openCloudflareD1HttpReportIndex(config);
  assert.match(calls[0], /CREATE TABLE IF NOT EXISTS reports[\s\S]*;[\s\S]*CREATE TABLE IF NOT EXISTS expired_corpus_reports/);
  assert.equal(calls[0], calls[1]);
  assert.ok(calls.length <= 5);
  const db = createCloudflareD1HttpExecutorV3(config);
  assert.deepEqual(await db.first("SELECT 1"), { n: 1 });
  assert.equal(calls.filter(sql => sql === "SELECT 1").length, 2);
  await assert.rejects(async () => db.run("UPDATE fail-write SET n=1"));
  await assert.rejects(async () => db.first("SELECT broken"));
  await assert.rejects(async () => db.exec("CREATE TABLE partial (id); CREATE TABLE more (id)"));
  for (const name of ["fail-write", "broken", "partial"]) {
    assert.equal(calls.filter(sql => sql.includes(name)).length, 1);
  }
});

test("createCloudflareD1HttpExecutorV3 sends parameterized queries without BEGIN and sanitizes errors", async () => {
  const seenCalls: Array<{ url: string; auth: string | null; sql: string; params?: unknown[] }> = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    const body = JSON.parse(String(init?.body ?? "{}")) as { sql: string; params?: unknown[] };
    seenCalls.push({ url, auth: headers.get("authorization"), sql: body.sql, params: body.params });

    if (body.sql.includes("FAIL_ME")) {
      return new Response(
        JSON.stringify({ success: false, errors: [{ code: 7500, message: "syntax error near FAIL_ME" }] }),
        { status: 400, headers: { "content-type": "application/json" } }
      );
    }
    if (body.sql.startsWith("SELECT report_id FROM reports")) {
      return new Response(
        JSON.stringify({
          success: true,
          result: [{ success: true, results: [{ report_id: "20261125-00000000000000000000000000000001" }] }]
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
    return new Response(
      JSON.stringify({ success: true, result: [{ success: true, results: [], meta: { changes: 1 } }] }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  };

  const secretToken = "cf-d1-test-token-do-not-leak-9999";
  const { store } = await openCloudflareD1HttpReportIndex({
    accountId: "acct-123",
    databaseId: "db-456",
    apiToken: secretToken,
    endpointBase: "https://api.cloudflare.test/client/v4",
    fetchImpl: fakeFetch
  });

  const sample = makeReport({
    reportId: "20261125-00000000000000000000000000000001",
    canonicalDomain: "d1-example.org",
    scannedAt: "2026-11-25T10:00:00.000Z",
    topEntities: Array.from({ length: 25 }, (_, i) => ({
      entity: `Entity-${i}`,
      parentOrg: `Org-${i}`,
      category: "analytics" as const,
      requests: i + 1,
      domains: 1
    }))
  });
  const callsBeforeIndex = seenCalls.length;
  await store.indexReport(sample, { r2Key: reportBlobKeyV3(sample.reportId), visibility: "corpus" });
  const indexCalls = seenCalls.length - callsBeforeIndex;
  assert.ok(indexCalls <= 8, `Expected batched multi-row D1 inserts (<= 8 HTTP calls for 25 entities), got ${indexCalls}`);
  const ids = await store.listIndexedReportIds();
  assert.equal(ids.has(sample.reportId), true);

  // Never emits BEGIN IMMEDIATE / COMMIT over stateless HTTP REST
  assert.equal(
    seenCalls.some((c) => /^\s*BEGIN\b/i.test(c.sql)),
    false
  );
  assert.equal(
    seenCalls.every((c) => c.url === "https://api.cloudflare.test/client/v4/accounts/acct-123/d1/database/db-456/query"),
    true
  );
  assert.equal(
    seenCalls.every((c) => c.auth === `Bearer ${secretToken}`),
    true
  );

  // Error messages surface D1 failure without leaking the API token
  const rawExec = createCloudflareD1HttpExecutorV3({
    accountId: "acct-123",
    databaseId: "db-456",
    apiToken: secretToken,
    endpointBase: "https://api.cloudflare.test/client/v4",
    fetchImpl: fakeFetch
  });
  await assert.rejects(
    async () => {
      await rawExec.run("SELECT FAIL_ME");
    },
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /syntax error near FAIL_ME/);
      assert.equal(err.message.includes(secretToken), false);
      return true;
    }
  );

  assert.deepEqual(
    resolveD1HttpConfigFromEnv({
      CLOUDFLARE_ACCOUNT_ID: "a1",
      CLOUDFLARE_D1_DATABASE_ID: "d1",
      CLOUDFLARE_D1_API_TOKEN: "tok1"
    }),
    { accountId: "a1", databaseId: "d1", apiToken: "tok1", endpointBase: undefined }
  );
  assert.equal(resolveD1HttpConfigFromEnv({ CLOUDFLARE_ACCOUNT_ID: "a1" }), undefined);
});

// A local executor over one in-memory database, with hooks to fail chosen statements.
function hookedSqliteIndex(hooks: {
  exec?: (sql: string) => void;
  run?: (sql: string, params: readonly unknown[]) => void;
  supportsTransactions?: false;
}) {
  const sqlite = new DatabaseSync(":memory:");
  const store = new D1ReportIndexStoreV3({
    ...(hooks.supportsTransactions === false ? { supportsTransactions: false } : {}),
    exec: (sql) => {
      hooks.exec?.(sql);
      sqlite.exec(sql);
    },
    run: (sql, params = []) => {
      hooks.run?.(sql, params);
      const res = sqlite.prepare(sql).run(...(params as (string | number | null | Uint8Array)[]));
      return { changes: Number(res.changes ?? 0) };
    },
    all: <T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []) =>
      sqlite.prepare(sql).all(...(params as (string | number | null | Uint8Array)[])) as T[],
    first: <T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []) =>
      (sqlite.prepare(sql).get(...(params as (string | number | null | Uint8Array)[])) as T | undefined) ?? null
  });
  return { sqlite, store };
}

test("two index writes started in one tick each own their transaction", async () => {
  const reportA = makeReport({
    reportId: "20261125-a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0",
    canonicalDomain: "write-a.example",
    scannedAt: "2026-11-25T10:00:00.000Z"
  });
  const reportB = makeReport({
    reportId: "20261125-b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0",
    canonicalDomain: "write-b.example",
    scannedAt: "2026-11-25T11:00:00.000Z"
  });
  const { sqlite, store } = hookedSqliteIndex({
    run: (sql, params) => {
      if (sql.includes("INTO report_beacons") && params[0] === reportA.reportId) {
        throw new Error("beacon insert failed for A");
      }
    }
  });
  try {
    await store.init();
    const [a, b] = await Promise.allSettled([
      store.indexReport(reportA, { r2Key: reportBlobKeyV3(reportA.reportId), visibility: "public" }),
      store.indexReport(reportB, { r2Key: reportBlobKeyV3(reportB.reportId), visibility: "public" })
    ]);
    assert.equal(a.status, "rejected");
    assert.equal(b.status, "fulfilled");
    assert.equal(await store.getReportMeta(reportA.reportId), null, "A's failed write must leave no row");
    assert.ok(await store.getReportMeta(reportB.reportId), "A's rollback must not take B's row with it");
  } finally {
    sqlite.close();
  }
});

test("a failed BEGIN rejects the index write before any statement runs", async () => {
  const report = makeReport({
    reportId: "20261125-c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0",
    canonicalDomain: "begin-fails.example",
    scannedAt: "2026-11-25T10:00:00.000Z"
  });
  let failBegin = false;
  const { sqlite, store } = hookedSqliteIndex({
    exec: (sql) => {
      if (failBegin && /^\s*BEGIN\b/i.test(sql)) throw new Error("database is locked");
    }
  });
  try {
    await store.init();
    failBegin = true;
    await assert.rejects(
      store.indexReport(report, { r2Key: reportBlobKeyV3(report.reportId), visibility: "public" }),
      /database is locked/
    );
    assert.equal(await store.getReportMeta(report.reportId), null);
  } finally {
    sqlite.close();
  }
});

test("pruneExpiredReports, deleteExpiredRows, deleteReportRows, and updateCorpusDigestIfConsistent serialize with indexReport so a rollback cannot undo them", async () => {
  const expiredForPrune = makeReport({
    reportId: "20261125-d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0",
    canonicalDomain: "expired-prune.example",
    scannedAt: "2026-11-25T08:00:00.000Z"
  });
  const expiredForDelete = makeReport({
    reportId: "20261125-e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0",
    canonicalDomain: "expired-delete.example",
    scannedAt: "2026-11-25T08:05:00.000Z"
  });
  const directRowDelete = makeReport({
    reportId: "20261125-e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1",
    canonicalDomain: "direct-delete.example",
    scannedAt: "2026-11-25T08:10:00.000Z"
  });
  const corpusForDigestUpgrade = makeReport({
    reportId: "20261125-e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2",
    canonicalDomain: "digest-upgrade.example",
    scannedAt: "2026-11-25T08:15:00.000Z"
  });
  const failingIncoming = makeReport({
    reportId: "20261125-f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0",
    canonicalDomain: "failing-incoming.example",
    scannedAt: "2026-11-25T10:00:00.000Z"
  });

  const sqlite = new DatabaseSync(":memory:");
  let pauseIncoming: Promise<void> | null = null;
  let releaseBlobs!: () => void;
  const blobsDeleted = new Promise<void>((resolve) => {
    releaseBlobs = resolve;
  });
  const store = new D1ReportIndexStoreV3({
    supportsTransactions: true,
    exec: async (sql) => {
      sqlite.exec(sql);
    },
    run: async (sql, params = []) => {
      if (sql.includes("INTO report_beacons") && params[0] === failingIncoming.reportId) {
        if (pauseIncoming) await pauseIncoming;
        throw new Error("beacon insert failed for incoming");
      }
      const res = sqlite.prepare(sql).run(...(params as (string | number | null | Uint8Array)[]));
      return { changes: Number(res.changes ?? 0) };
    },
    all: async <T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []) =>
      sqlite.prepare(sql).all(...(params as (string | number | null | Uint8Array)[])) as T[],
    first: async <T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []) =>
      (sqlite.prepare(sql).get(...(params as (string | number | null | Uint8Array)[])) as T | undefined) ?? null
  });
  try {
    await store.init();
    await store.indexReport(expiredForPrune, {
      r2Key: reportBlobKeyV3(expiredForPrune.reportId),
      visibility: "public",
      expiresAt: "2026-11-26T00:00:00.000Z"
    });
    const deletedBlobs: string[] = [];
    const blobStore = {
      async delete(key: string) {
        deletedBlobs.push(key);
        if (key === legacyPdfBlobKeyV3(expiredForPrune.reportId)) releaseBlobs();
      }
    };
    pauseIncoming = blobsDeleted.then(async () => {
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
    });

    const [writeOne, pruned] = await Promise.allSettled([
      store.indexReport(failingIncoming, { r2Key: reportBlobKeyV3(failingIncoming.reportId), visibility: "public" }),
      store.pruneExpiredReports(blobStore, "2026-12-01T00:00:00.000Z")
    ]);
    assert.equal(writeOne.status, "rejected");
    assert.equal(pruned.status, "fulfilled");
    assert.equal(pruned.value, 1);
    assert.ok(deletedBlobs.includes(reportBlobKeyV3(expiredForPrune.reportId)));
    assert.equal(
      await store.getReportMeta(expiredForPrune.reportId),
      null,
      "a rolled-back indexReport must not resurrect a row whose blobs pruneExpiredReports deleted"
    );

    pauseIncoming = null;
    await store.indexReport(expiredForDelete, {
      r2Key: reportBlobKeyV3(expiredForDelete.reportId),
      visibility: "public",
      expiresAt: "2026-11-26T00:00:00.000Z"
    });
    const [writeTwo, deleted] = await Promise.allSettled([
      store.indexReport(failingIncoming, { r2Key: reportBlobKeyV3(failingIncoming.reportId), visibility: "public" }),
      store.deleteExpiredRows("2026-12-01T00:00:00.000Z")
    ]);
    assert.equal(writeTwo.status, "rejected");
    assert.equal(deleted.status, "fulfilled");
    assert.equal(deleted.value, 1);
    assert.equal(
      await store.getReportMeta(expiredForDelete.reportId),
      null,
      "a rolled-back indexReport must not resurrect a row removed by deleteExpiredRows"
    );

    await store.indexReport(directRowDelete, {
      r2Key: reportBlobKeyV3(directRowDelete.reportId),
      visibility: "public",
      expiresAt: "2026-12-08T00:00:00.000Z"
    });
    const [writeThree, directDeleted] = await Promise.allSettled([
      store.indexReport(failingIncoming, { r2Key: reportBlobKeyV3(failingIncoming.reportId), visibility: "public" }),
      store.deleteReportRows(directRowDelete.reportId)
    ]);
    assert.equal(writeThree.status, "rejected");
    assert.equal(directDeleted.status, "fulfilled");
    assert.equal(directDeleted.value, 1);
    assert.equal(
      await store.getReportMeta(directRowDelete.reportId),
      null,
      "a rolled-back indexReport must not resurrect a row removed by deleteReportRows"
    );

    const corpusKey = reportBlobKeyV3(corpusForDigestUpgrade.reportId);
    const oldDigest = "a".repeat(64);
    await store.indexReport(corpusForDigestUpgrade, { r2Key: corpusKey, visibility: "corpus" });
    sqlite
      .prepare(`UPDATE reports SET report_digest = ? WHERE report_id = ?`)
      .run(oldDigest, corpusForDigestUpgrade.reportId);
    const [writeFour, digestUpdated] = await Promise.allSettled([
      store.indexReport(failingIncoming, { r2Key: reportBlobKeyV3(failingIncoming.reportId), visibility: "public" }),
      store.updateCorpusDigestIfConsistent(corpusForDigestUpgrade, corpusKey, oldDigest)
    ]);
    assert.equal(writeFour.status, "rejected");
    assert.equal(digestUpdated.status, "fulfilled");
    assert.equal(digestUpdated.value, true);
    assert.equal(
      (await store.getReportMeta(corpusForDigestUpgrade.reportId))?.reportDigest,
      reportV3Digest(corpusForDigestUpgrade),
      "a rolled-back indexReport must not revert a committed updateCorpusDigestIfConsistent write"
    );
  } finally {
    sqlite.close();
  }
});

test("deleteExpiredRows and deleteReportRows roll back child-table deletes when deleting from reports fails", async () => {
  const expired = makeReport({
    reportId: "20261125-d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1",
    canonicalDomain: "atomic-delete.example",
    scannedAt: "2026-11-25T08:00:00.000Z"
  });
  let failReportsDelete = false;
  const { sqlite, store } = hookedSqliteIndex({
    run: (sql) => {
      if (failReportsDelete && sql.startsWith("DELETE FROM reports WHERE ")) {
        throw new Error("simulated reports delete failure");
      }
    }
  });
  try {
    await store.init();
    await store.indexReport(expired, {
      r2Key: reportBlobKeyV3(expired.reportId),
      visibility: "public",
      expiresAt: "2026-11-26T00:00:00.000Z"
    });
    const beforeCounts = indexRowCounts(sqlite, expired.reportId);
    assert.ok(beforeCounts.reports === 1 && beforeCounts.report_entities > 0 && beforeCounts.report_beacons > 0);

    failReportsDelete = true;
    await assert.rejects(store.deleteExpiredRows("2026-12-01T00:00:00.000Z"), /simulated reports delete failure/);
    assert.deepEqual(
      indexRowCounts(sqlite, expired.reportId),
      beforeCounts,
      "child rows must not be lost when deleteExpiredRows fails on reports"
    );

    await assert.rejects(store.deleteReportRows(expired.reportId), /simulated reports delete failure/);
    assert.deepEqual(
      indexRowCounts(sqlite, expired.reportId),
      beforeCounts,
      "child rows must not be lost when deleteReportRows fails on reports"
    );
  } finally {
    sqlite.close();
  }
});

// Rows of one report in each index table.
function indexRowCounts(sqlite: DatabaseSync, reportId: string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const table of ["reports", "report_entities", "report_beacons"]) {
    const row = sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE report_id = ?`).get(reportId) as { n: number };
    counts[table] = Number(row.n);
  }
  return counts;
}

test("a fresh report whose index write fails part way keeps neither its rows nor its stored copy", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-fresh-write-"));
  const report = makeReport({
    reportId: "20261208-d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0",
    canonicalDomain: "index-fails.example",
    scannedAt: "2026-12-08T06:00:00.000Z"
  });
  // No transactions, as on the hosted index: the report and entity rows are
  // in before the beacon insert fails.
  const seen: { rowsBeforeFailure?: Record<string, number> } = {};
  const { sqlite, store } = hookedSqliteIndex({
    supportsTransactions: false,
    run: (sql, params) => {
      if (sql.includes("INTO report_beacons") && params[0] === report.reportId) {
        seen.rowsBeforeFailure = indexRowCounts(sqlite, report.reportId);
        throw new Error("beacon insert failed");
      }
    }
  });
  const blobStore = createFsBlobStoreV3(dir);
  try {
    await store.init();
    await assert.rejects(
      persistFreshReportV3({ blobStore, reportIndex: store }, report, {
        visibility: "unlisted",
        expiresAt: "2026-12-15T06:00:00.000Z"
      }),
      /beacon insert failed/
    );
    assert.ok(seen.rowsBeforeFailure, "the beacon insert never ran");
    assert.equal(seen.rowsBeforeFailure.reports, 1, "the failed write had not yet written the report row");
    assert.ok(seen.rowsBeforeFailure.report_entities > 0, "the failed write had not yet written entity rows");
    assert.deepEqual(indexRowCounts(sqlite, report.reportId), { reports: 0, report_entities: 0, report_beacons: 0 });
    assert.equal(await blobStore.getJson(reportBlobKeyV3(report.reportId)), null, "the saved report must be removed");
  } finally {
    sqlite.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("a fresh report whose index refuses BEGIN keeps no stored copy", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-fresh-begin-"));
  const report = makeReport({
    reportId: "20261208-e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0",
    canonicalDomain: "begin-refused.example",
    scannedAt: "2026-12-08T06:00:00.000Z"
  });
  let failBegin = false;
  const { sqlite, store } = hookedSqliteIndex({
    exec: (sql) => {
      if (failBegin && /^\s*BEGIN\b/i.test(sql)) throw new Error("database is locked");
    }
  });
  const blobStore = createFsBlobStoreV3(dir);
  try {
    await store.init();
    failBegin = true;
    await assert.rejects(
      persistFreshReportV3({ blobStore, reportIndex: store }, report, {
        visibility: "unlisted",
        expiresAt: "2026-12-15T06:00:00.000Z"
      }),
      /database is locked/
    );
    assert.deepEqual(indexRowCounts(sqlite, report.reportId), { reports: 0, report_entities: 0, report_beacons: 0 });
    assert.equal(await blobStore.getJson(reportBlobKeyV3(report.reportId)), null, "the saved report must be removed");
  } finally {
    sqlite.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("a fresh report whose index write succeeds is stored and indexed with its expiry", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-fresh-ok-"));
  const report = makeReport({
    reportId: "20261208-f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0",
    canonicalDomain: "index-ok.example",
    scannedAt: "2026-12-08T06:00:00.000Z"
  });
  const { sqlite, store } = hookedSqliteIndex({});
  const blobStore = createFsBlobStoreV3(dir);
  try {
    await store.init();
    const key = await persistFreshReportV3({ blobStore, reportIndex: store }, report, {
      visibility: "unlisted",
      expiresAt: "2026-12-15T06:00:00.000Z"
    });
    assert.equal(key, reportBlobKeyV3(report.reportId));
    assert.ok(await blobStore.getJson(key), "the report must be stored");
    const meta = await store.getReportMeta(report.reportId);
    assert.equal(meta?.r2Key, key);
    assert.equal(meta?.visibility, "unlisted");
    assert.equal(meta?.expiresAt, "2026-12-15T06:00:00.000Z");
  } finally {
    sqlite.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("a failed clean-up does not replace the index error, and a failed row removal still removes the stored copy", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-fresh-cleanup-"));
  const report = makeReport({
    reportId: "20261208-a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1",
    canonicalDomain: "cleanup-fails.example",
    scannedAt: "2026-12-08T06:00:00.000Z"
  });
  let writeFailed = false;
  const { sqlite, store } = hookedSqliteIndex({
    supportsTransactions: false,
    run: (sql, params) => {
      if (sql.includes("INTO report_beacons") && params[0] === report.reportId) {
        writeFailed = true;
        throw new Error("beacon insert failed");
      }
      if (writeFailed && /^\s*DELETE\b/i.test(sql)) throw new Error("row removal failed");
    }
  });
  const fsStore = createFsBlobStoreV3(dir);
  try {
    await store.init();
    await assert.rejects(
      persistFreshReportV3({ blobStore: fsStore, reportIndex: store }, report, { visibility: "unlisted" }),
      /beacon insert failed/
    );
    assert.equal(await fsStore.getJson(reportBlobKeyV3(report.reportId)), null, "a failed row removal must not keep the stored copy");

    // A stored copy that cannot be removed does not replace the index error either.
    writeFailed = false;
    const stuckStore = {
      ...fsStore,
      delete: async () => {
        throw new Error("blob removal failed");
      }
    };
    await assert.rejects(
      persistFreshReportV3({ blobStore: stuckStore, reportIndex: store }, report, { visibility: "unlisted" }),
      /beacon insert failed/
    );
  } finally {
    sqlite.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("every save of a freshly minted report goes through persistFreshReportV3", async () => {
  // The scan route, `sbl scan --index` and the seed script's scan loop save a
  // report id made for that scan (in the seed loop, a regional worker's report
  // keeps the worker's id). The seed sync re-saves staged reports whose ids may
  // already be stored, so it keeps the plain save.
  const source = (file: string) => readFile(path.join(process.cwd(), file), "utf8");
  for (const file of ["app/api/v3/scan/route.ts", "lib/v3/cli/index.ts"]) {
    const text = await source(file);
    assert.match(text, /\bpersistFreshReportV3\(ctx, report, \{ visibility/, `${file} no longer saves through persistFreshReportV3`);
    assert.doesNotMatch(text, /\bsaveReportV3\(|\.indexReport\(/, `${file} saves or indexes a report directly`);
  }
  const seed = await source("scripts/seed-v3-corpus.mjs");
  assert.equal(seed.match(/\bpersistFreshReportV3\(ctx, report, \{ visibility: "corpus" \}\)/g)?.length, 1, "the seed scan loop no longer saves through persistFreshReportV3");
  assert.deepEqual(
    seed.match(/\bsaveReportV3\([^)]*\)/g),
    ["saveReportV3(ctx.blobStore, item.report, key)"],
    "the seed script saves a report directly outside the seed sync"
  );
  assert.match(seed, /const key = reportDigestBlobKeyV3\(item\.report\.reportId, reportV3Digest\(item\.report\)\)/);
});

test("a read by id with no index row serves a stored report until seven days after its own scan time", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-servable-norow-"));
  const { store, close } = await openNodeSqliteReportIndex(path.join(dir, "v3-index.sqlite"));
  const blobStore = createFsBlobStoreV3(path.join(dir, "blobs"));
  try {
    const report = makeReport({
      reportId: "20261201-a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1",
      canonicalDomain: "no-row.example",
      scannedAt: "2026-12-01T00:00:00.000Z"
    });
    await saveReportV3(blobStore, report);
    assert.equal(await store.getReportMeta(report.reportId), null, "the report must have no index row");
    const ctx = { blobStore, reportIndex: store, seedDir: null };
    const scannedMs = Date.parse(report.scannedAt);
    assert.equal(V3_REPORT_RETENTION_MS, 7 * 86_400_000);

    const lastServed = await loadServableReportV3(ctx, report.reportId, scannedMs + V3_REPORT_RETENTION_MS - 1);
    assert.equal(lastServed?.report.reportId, report.reportId, "a report with no row is served until seven days after its scan");
    assert.equal(lastServed?.visibility, null);
    assert.equal(
      await loadServableReportV3(ctx, report.reportId, scannedMs + V3_REPORT_RETENTION_MS),
      null,
      "a report with no row is not served seven days after its scan"
    );
    assert.equal(
      await loadServableReportV3(ctx, "20261201-b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2", scannedMs),
      null,
      "an id with neither a row nor a stored report"
    );
  } finally {
    close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("a read by id with an index row follows the row's expiry, at the same boundary as the index's live rows", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-servable-row-"));
  const { store, close } = await openNodeSqliteReportIndex(path.join(dir, "v3-index.sqlite"));
  const blobStore = createFsBlobStoreV3(path.join(dir, "blobs"));
  try {
    // Scanned long ago, so only the row can make it servable.
    const report = makeReport({
      reportId: "20261101-c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3",
      canonicalDomain: "row.example",
      scannedAt: "2026-11-01T00:00:00.000Z"
    });
    const expiresAt = "2026-12-10T00:00:00.000Z";
    const expiresMs = Date.parse(expiresAt);
    const r2Key = await saveReportV3(blobStore, report);
    await store.indexReport(report, { r2Key, visibility: "public", expiresAt });
    const ctx = { blobStore, reportIndex: store, seedDir: null };

    const live = await loadServableReportV3(ctx, report.reportId, expiresMs - 1);
    assert.equal(live?.report.reportId, report.reportId, "a live row serves its report whatever its scan time");
    assert.equal(live?.visibility, "public");
    assert.equal(await loadServableReportV3(ctx, report.reportId, expiresMs), null, "a row is expired at its expiry time");
    // The index's live-row filter draws the same line.
    const historyIds = async (nowMs: number) =>
      (await store.getSiteHistory(report.canonicalDomain, 25, new Date(nowMs).toISOString())).map((row) => row.reportId);
    assert.deepEqual(await historyIds(expiresMs - 1), [report.reportId]);
    assert.deepEqual(await historyIds(expiresMs), []);
    assert.equal(isLiveReportRowV3(expiresAt, new Date(expiresMs - 1).toISOString()), true);
    assert.equal(isLiveReportRowV3(expiresAt, expiresAt), false);
    assert.equal(isLiveReportRowV3(null, "2099-01-01T00:00:00.000Z"), true);

    // A row whose stored report is gone serves nothing.
    await blobStore.delete(r2Key);
    assert.equal(await loadServableReportV3(ctx, report.reportId, expiresMs - 1), null);
  } finally {
    close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("a committed seed report with no index row is served from the seed files, even when storage holds other bytes under its id", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-servable-seed-"));
  const seedDir = path.join(dir, "seed");
  await mkdir(path.join(seedDir, "reports"), { recursive: true });
  const { store, close } = await openNodeSqliteReportIndex(path.join(dir, "v3-index.sqlite"));
  const primary = createFsBlobStoreV3(path.join(dir, "primary"));
  try {
    const seed = makeReport({
      reportId: "20261101-d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4",
      canonicalDomain: "seeded.example",
      scannedAt: "2026-11-01T00:00:00.000Z"
    });
    const tampered = makeReport({
      reportId: "20261101-e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5",
      canonicalDomain: "tampered.example",
      scannedAt: "2026-11-01T00:00:00.000Z"
    });
    const seedJson = JSON.stringify(seed);
    await writeFile(path.join(seedDir, "reports", `${seed.reportId}.json`), seedJson, "utf8");
    await writeFile(path.join(seedDir, "reports", `${tampered.reportId}.json`), JSON.stringify(tampered), "utf8");
    const entry = (report: ScanReportV3, sha256: string) => ({
      reportId: report.reportId,
      canonicalDomain: report.canonicalDomain,
      scannedAt: report.scannedAt,
      file: `reports/${report.reportId}.json`,
      sha256
    });
    await writeFile(
      path.join(seedDir, "manifest.json"),
      JSON.stringify({
        schemaVersion: 1,
        generatedAt: "2026-11-01T00:00:00.000Z",
        reports: [
          entry(seed, createHash("sha256").update(seedJson, "utf8").digest("hex")),
          entry(tampered, "0".repeat(64))
        ]
      }),
      "utf8"
    );
    // Storage holds a different report under the seed's id.
    await saveReportV3(primary, { ...seed, canonicalDomain: "impostor.example" });
    const ctx = {
      blobStore: createLayeredBlobStoreV3(primary, createReadOnlySeedBlobStoreV3(seedDir)),
      reportIndex: store,
      seedDir
    };
    const longAfter = Date.parse("2027-06-01T00:00:00.000Z");

    const served = await loadServableReportV3(ctx, seed.reportId, longAfter);
    assert.equal(served?.report.canonicalDomain, "seeded.example", "the seed's own bytes are served, not storage's");
    assert.equal(served?.visibility, "corpus");
    assert.equal(
      await loadServableReportV3(ctx, tampered.reportId, longAfter),
      null,
      "a seed file that fails its digest is not served as a seed"
    );
  } finally {
    close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("a seed read checks the bytes against the same manifest it checked for freshness", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-seed-snapshot-"));
  const { store, close } = await openNodeSqliteReportIndex(path.join(dir, "index.sqlite"));
  try {
    const seed = makeReport({
      reportId: "20261212-0123456789abcdef0123456789abcdef",
      canonicalDomain: "snapshot.example",
      scannedAt: "2026-12-12T12:00:00.000Z"
    });
    const { reportId, canonicalDomain, scannedAt } = seed;
    const raw = JSON.stringify(seed);
    const file = `reports/${reportId}.json`;
    await mkdir(path.join(dir, "reports"));
    await writeFile(path.join(dir, file), raw);
    const manifest = path.join(dir, "manifest.json");
    const publish = (sha256: string) => writeFile(manifest, JSON.stringify({
      schemaVersion: 1, generatedAt: scannedAt, reports: [{ reportId, canonicalDomain, scannedAt, file, sha256 }]
    }));
    const digest = createHash("sha256").update(raw).digest("hex");
    let checks = 0;
    const blobStore = createFsBlobStoreV3(path.join(dir, "primary"));
    // A local refresh corrects the manifest while the shared watermark is in flight.
    blobStore.listKeys = async () => {
      checks++;
      await publish(digest);
      return { keys: [] };
    };
    const ctx = { seedDir: dir, reportIndex: store, blobStore };
    for (const indexed of [false, true]) {
      if (indexed) await store.indexReport(seed, { r2Key: reportBlobKeyV3(reportId), visibility: "corpus" });
      await publish("0".repeat(64));
      assert.equal(await loadServableReportV3(ctx, reportId), null, "the checked manifest does not match the file");
      assert.equal((await loadServableReportV3(ctx, reportId))?.report.reportId, reportId, "the next read sees the correction");
      await rm(manifest);
      assert.equal(await loadServableReportV3(ctx, reportId), null, "a missing manifest cannot reuse the previous read");
    }
    assert.equal(checks, 4, "each read with a manifest rechecks the shared watermark");
  } finally {
    close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("a read by id rejects when the index cannot be read", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-servable-err-"));
  try {
    const reportIndex = {
      getReportMeta: async () => {
        throw new Error("index unavailable");
      }
    } as unknown as V3RuntimeContext["reportIndex"];
    await assert.rejects(
      loadServableReportV3(
        { blobStore: createFsBlobStoreV3(dir), reportIndex, seedDir: null },
        "20261201-f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6"
      ),
      /index unavailable/
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("every page and route that reads a stored report by id goes through loadServableReportV3", async () => {
  const appDir = path.join(process.cwd(), "app");
  const files = (await readdir(appDir, { recursive: true }))
    .map(String)
    .filter((file) => /\.(ts|tsx)$/.test(file));
  assert.ok(files.length > 50, `expected the app tree, found ${files.length} files`);
  for (const file of files) {
    const text = await readFile(path.join(appDir, file), "utf8");
    assert.doesNotMatch(text, /\.getReportMeta\(|\bloadReportV3\(/, `app/${file} reads a stored report or its row directly`);
  }
  const readers = [
    "app/api/v3/reports/[id]/route.ts",
    "app/api/v3/reports/[id]/pdf/route.ts",
    "app/v3/reports/[id]/page.tsx",
    "app/api/v3/watches/diff/route.ts"
  ];
  for (const file of readers) {
    const text = await readFile(path.join(process.cwd(), file), "utf8");
    assert.match(text, /\bloadServableReportV3\(ctx, /, `${file} no longer reads through loadServableReportV3`);
  }
});

test("layered blob store & cold-start seed hydration verify digests and protect read-only seed dir", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-seed-test-"));
  try {
    const seedDir = path.join(dir, "seed");
    const reportsDir = path.join(seedDir, "reports");
    const primaryDir = path.join(dir, "primary");
    const dataDir = path.join(dir, "runtime-data");
    await mkdir(reportsDir, { recursive: true });

    const validReport = makeReport({
      reportId: "20261125-000000000000000000000000000000aa",
      canonicalDomain: "seeded-valid.example",
      scannedAt: "2026-11-25T12:00:00.000Z",
      thirdPartyDomains: 12
    });
    const tamperedReport = makeReport({
      reportId: "20261125-000000000000000000000000000000bb",
      canonicalDomain: "seeded-tampered.example",
      scannedAt: "2026-11-25T12:05:00.000Z"
    });

    const validJson = JSON.stringify(validReport);
    const tamperedJson = JSON.stringify(tamperedReport);
    await writeFile(path.join(reportsDir, `${validReport.reportId}.json`), validJson, "utf8");
    await writeFile(path.join(reportsDir, `${tamperedReport.reportId}.json`), tamperedJson, "utf8");

    const validSha = createHash("sha256").update(validJson, "utf8").digest("hex");
    await writeFile(
      path.join(seedDir, "manifest.json"),
      JSON.stringify({
        schemaVersion: 1,
        generatedAt: "2026-11-25T12:10:00.000Z",
        reports: [
          {
            reportId: validReport.reportId,
            canonicalDomain: validReport.canonicalDomain,
            scannedAt: validReport.scannedAt,
            file: `reports/${validReport.reportId}.json`,
            sha256: validSha
          },
          {
            reportId: tamperedReport.reportId,
            canonicalDomain: tamperedReport.canonicalDomain,
            scannedAt: tamperedReport.scannedAt,
            file: `reports/${tamperedReport.reportId}.json`,
            sha256: "0".repeat(64)
          }
        ]
      }),
      "utf8"
    );

    // Read-only seed blob store rejects mutations and path traversal
    const seedStore = createReadOnlySeedBlobStoreV3(seedDir);
    await assert.rejects(() => seedStore.putJson(reportBlobKeyV3(validReport.reportId), "{}"), /Read-only/);
    await assert.rejects(() => seedStore.delete(reportBlobKeyV3(validReport.reportId)), /Read-only/);
    assert.equal(await seedStore.getJson("v3/reports/../../etc/passwd"), null);
    assert.equal(await seedStore.getJson("manifest.json"), null);

    // Layered store falls back to seed dir and prioritizes primary writes
    const primaryStore = createFsBlobStoreV3(primaryDir);
    const layered = createLayeredBlobStoreV3(primaryStore, seedStore);
    const loadedFallback = await loadReportV3(layered, validReport.reportId);
    assert.equal(loadedFallback?.canonicalDomain, "seeded-valid.example");

    const overrideReport = { ...validReport, finalUrl: "https://seeded-valid.example/updated" };
    await saveReportV3(layered, overrideReport);
    const loadedPrimary = await loadReportV3(layered, validReport.reportId);
    assert.equal(loadedPrimary?.finalUrl, "https://seeded-valid.example/updated");

    // Cold-start hydration indexes only SHA-verified reports and is idempotent
    const { store, close } = await openNodeSqliteReportIndex(":memory:");
    try {
      const firstPass = await hydrateV3SeedCorpus(store, seedDir);
      assert.deepEqual(firstPass, { hydrated: 1, skipped: 0, rejected: 1 });
      const secondPass = await hydrateV3SeedCorpus(store, seedDir);
      assert.deepEqual(secondPass, { hydrated: 0, skipped: 1, rejected: 1 });
    } finally {
      close();
    }

    // Runtime context honors SITE_BEHAVIOR_LAB_V3_SEED_DIR and "none" opt-out
    assert.equal(resolveV3SeedDir({ SITE_BEHAVIOR_LAB_V3_SEED_DIR: "none" }), null);
    assert.equal(resolveV3SeedDir({ SITE_BEHAVIOR_LAB_V3_SEED_DIR: seedDir }), path.resolve(seedDir));

    await resetV3RuntimeContextForTests();
    const ctx = await getV3RuntimeContext({
      SITE_BEHAVIOR_LAB_V3_DATA_DIR: dataDir,
      SITE_BEHAVIOR_LAB_V3_SEED_DIR: seedDir
    });
    try {
      assert.equal(ctx.indexBackend, "sqlite");
      assert.ok(await ctx.ensureSeedCorpus?.(), "the rejected seed leaves the corpus incomplete");
      const stats = await ctx.reportIndex.getCorpusOverviewStats();
      assert.equal(stats.distinctSites, 1);
      const fetched = await loadReportV3(ctx.blobStore, validReport.reportId);
      assert.equal(fetched?.canonicalDomain, "seeded-valid.example");
    } finally {
      await resetV3RuntimeContextForTests();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("hardening: S3 R2 blob store drains 404 XML fast without awaiting body.cancel, corpus beats public, and pruneExpiredReports deletes blobs", async () => {
  // 1. S3 R2 404 body drain must NOT invoke or await stream cancel() (which can stall on undici 8)
  let cancelCalled = false;
  const r2 = createS3R2BlobStoreV3({
    endpoint: "https://r2.invalid",
    bucket: "test-bucket",
    accessKeyId: "ak",
    secretAccessKey: "sk",
    fetchImpl: async () => {
      const xmlBytes = new TextEncoder().encode("<Error><Code>NoSuchKey</Code></Error>");
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(xmlBytes);
          controller.close();
        },
        cancel() {
          cancelCalled = true;
          return new Promise<void>(() => {});
        }
      });
      return new Response(stream, {
        status: 404,
        headers: { "content-type": "application/xml", "content-length": String(xmlBytes.byteLength) }
      });
    }
  });
  const missing = await r2.getJson("v3/reports/20261125-00000000000000000000000000000000.json");
  assert.equal(missing, null);
  assert.equal(cancelCalled, false, "R2 404 miss must drain the small XML error body instead of calling body.cancel()");

  // 2. Curated `corpus` records take precedence over newer `public` submissions for the same domain,
  //    and `pruneExpiredReports` deletes both JSON + PDF blobs and index rows.
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-hardening-"));
  const { store, close } = await openNodeSqliteReportIndex(":memory:");
  try {
    const blobStore = createFsBlobStoreV3(dir);
    const corpusRep = makeReport({
      reportId: "20261120-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      canonicalDomain: "protected.example",
      scannedAt: "2026-11-20T10:00:00.000Z",
      thirdPartyDomains: 22
    });
    const publicOverrideAttempt = makeReport({
      reportId: "20261125-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      canonicalDomain: "protected.example",
      scannedAt: "2026-11-25T10:00:00.000Z",
      thirdPartyDomains: 0
    });
    const expiringRep = makeReport({
      reportId: "20261110-cccccccccccccccccccccccccccccccc",
      canonicalDomain: "transient.example",
      scannedAt: "2026-11-10T10:00:00.000Z",
      thirdPartyDomains: 4
    });

    await store.indexReport(corpusRep, { r2Key: reportBlobKeyV3(corpusRep.reportId), visibility: "corpus" });
    await store.indexReport(publicOverrideAttempt, {
      r2Key: reportBlobKeyV3(publicOverrideAttempt.reportId),
      visibility: "public"
    });
    const expKey = await saveReportV3(blobStore, expiringRep);
    await blobStore.putBinary(pdfBlobKeyV3(expiringRep.reportId), new Uint8Array(Buffer.from("%PDF-1.7\n")), "application/pdf");
    await store.indexReport(expiringRep, {
      r2Key: expKey,
      visibility: "unlisted",
      expiresAt: "2026-11-17T10:00:00.000Z"
    });

    const latest = await store.queryCorpus({ latestPerSite: true });
    assert.equal(latest.items.find((i) => i.canonicalDomain === "protected.example")?.reportId, corpusRep.reportId);

    const pruned = await store.pruneExpiredReports(blobStore, "2026-11-25T12:00:00.000Z");
    assert.equal(pruned, 1);
    assert.equal(await loadReportV3(blobStore, expiringRep.reportId), null);
    assert.equal(await blobStore.getBinary(pdfBlobKeyV3(expiringRep.reportId)), null);
    assert.equal(await store.getReportMeta(expiringRep.reportId), null);
  } finally {
    close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("pruneExpiredReports deletes the PDF under every renderer version ever used and the legacy key", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-prune-pdfs-"));
  const { store, close } = await openNodeSqliteReportIndex(":memory:");
  try {
    const blobStore = createFsBlobStoreV3(dir);
    const expiring = makeReport({
      reportId: "20261110-dddddddddddddddddddddddddddddddd",
      canonicalDomain: "transient.example",
      scannedAt: "2026-11-10T10:00:00.000Z"
    });
    const r2Key = await saveReportV3(blobStore, expiring);
    // Spelled out rather than read from the version list, so this test does not
    // share a mistake with the code it checks.
    const pdfKeys = [
      `v3/pdfs/v2/${expiring.reportId}.pdf`,
      `v3/pdfs/v3/${expiring.reportId}.pdf`,
      `v3/pdfs/v4/${expiring.reportId}.pdf`,
      `v3/pdfs/v5/${expiring.reportId}.pdf`,
      `v3/pdfs/v6/${expiring.reportId}.pdf`,
      `v3/pdfs/v7/${expiring.reportId}.pdf`,
      `v3/pdfs/v8/${expiring.reportId}.pdf`,
      `v3/pdfs/v9/${expiring.reportId}.pdf`,
      `v3/pdfs/v10/${expiring.reportId}.pdf`,
      `v3/pdfs/v11/${expiring.reportId}.pdf`,
      `v3/pdfs/v12/${expiring.reportId}.pdf`,
      `v3/pdfs/v13/${expiring.reportId}.pdf`,
      `v3/pdfs/v14/${expiring.reportId}.pdf`,
      `v3/pdfs/v15/${expiring.reportId}.pdf`,
      `v3/pdfs/v16/${expiring.reportId}.pdf`,
      `v3/pdfs/v17/${expiring.reportId}.pdf`,
      `v3/pdfs/v18/${expiring.reportId}.pdf`,
      `v3/pdfs/v19/${expiring.reportId}.pdf`,
      `v3/pdfs/v7/${expiring.reportId}-${reportV3Digest(expiring)}.pdf`,
      `v3/pdfs/v8/${expiring.reportId}-${reportV3Digest(expiring)}.pdf`,
      `v3/pdfs/v9/${expiring.reportId}-${reportV3Digest(expiring)}.pdf`,
      `v3/pdfs/v10/${expiring.reportId}-${reportV3Digest(expiring)}.pdf`,
      `v3/pdfs/v11/${expiring.reportId}-${reportV3Digest(expiring)}.pdf`,
      `v3/pdfs/v12/${expiring.reportId}-${reportV3Digest(expiring)}.pdf`,
      `v3/pdfs/v13/${expiring.reportId}-${reportV3Digest(expiring)}.pdf`,
      `v3/pdfs/v14/${expiring.reportId}-${reportV3Digest(expiring)}.pdf`,
      `v3/pdfs/v15/${expiring.reportId}-${reportV3Digest(expiring)}.pdf`,
      `v3/pdfs/v16/${expiring.reportId}-${reportV3Digest(expiring)}.pdf`,
      `v3/pdfs/v17/${expiring.reportId}-${reportV3Digest(expiring)}.pdf`,
      `v3/pdfs/v18/${expiring.reportId}-${reportV3Digest(expiring)}.pdf`,
      `v3/pdfs/v19/${expiring.reportId}-${reportV3Digest(expiring)}.pdf`,
      `v3/pdfs/${expiring.reportId}.pdf`
    ];
    for (const key of pdfKeys) {
      await blobStore.putBinary(key, new Uint8Array(Buffer.from("%PDF-1.7\n")), "application/pdf");
    }
    await store.indexReport(expiring, { r2Key, visibility: "unlisted", expiresAt: "2026-11-17T10:00:00.000Z" });

    assert.equal(await store.pruneExpiredReports(blobStore, "2026-11-25T12:00:00.000Z"), 1);
    const survivors: string[] = [];
    for (const key of pdfKeys) {
      if ((await blobStore.getBinary(key)) !== null) survivors.push(key);
    }
    assert.deepEqual(survivors, [], "an expired report's cached PDF must be deleted under every renderer version");
  } finally {
    close();
    await rm(dir, { recursive: true, force: true });
  }
});

// A context holding only the store method the throttled prune calls.
function pruneOnlyContext(pruneExpiredReports: () => Promise<number>): V3RuntimeContext {
  return { blobStore: {}, reportIndex: { pruneExpiredReports } } as unknown as V3RuntimeContext;
}

test("a prune pass that throws is tried again after a short backoff, not after the full interval", async () => {
  resetV3ExpiredPruneForTests();
  let calls = 0;
  const ctx = pruneOnlyContext(async () => {
    calls += 1;
    if (calls === 1) throw new Error("index unavailable");
    return 2;
  });
  const t = 1_000_000_000;
  assert.equal(await maybePruneExpiredV3Reports(ctx, t), 0);
  assert.equal(calls, 1);
  assert.equal(await maybePruneExpiredV3Reports(ctx, t + 59_000), 0);
  assert.equal(calls, 1, "a call inside the backoff must not start a pass");
  assert.equal(await maybePruneExpiredV3Reports(ctx, t + 60_001), 2);
  assert.equal(calls, 2, "a call past the backoff must start a pass");
  assert.equal(await maybePruneExpiredV3Reports(ctx, t + 60_002), 0);
  assert.equal(calls, 2, "a pass that did not throw starts the full interval");
});

// A store whose prune passes stay open until the test settles each one.
function heldPruneContext() {
  const finishers: Array<(removed: number) => void> = [];
  const ctx = pruneOnlyContext(
    () =>
      new Promise<number>((resolve) => {
        finishers.push(resolve);
      })
  );
  return { ctx, finishers };
}

test("prune calls made while a recent pass runs start no second pass", async () => {
  resetV3ExpiredPruneForTests();
  const { ctx, finishers } = heldPruneContext();
  const t = 1_000_000_000;
  const first = maybePruneExpiredV3Reports(ctx, t);
  const second = maybePruneExpiredV3Reports(ctx, t);
  const third = maybePruneExpiredV3Reports(ctx, t + 9 * 60_000);
  const passes = finishers.length;
  for (const finish of finishers) finish(3);
  assert.equal(passes, 1, "only one prune pass may run at a time");
  assert.deepEqual(await Promise.all([first, second, third]), [3, 0, 0]);
});

test("a slow prune stays single-flight even when another interval elapses", async () => {
  resetV3ExpiredPruneForTests();
  const { ctx, finishers } = heldPruneContext();
  const interval = 10 * 60_000;
  const t = 1_000_000_000;
  const first = maybePruneExpiredV3Reports(ctx, t);
  const overlapping = maybePruneExpiredV3Reports(ctx, t + interval);
  assert.equal(finishers.length, 1);
  assert.equal(await overlapping, 0);
  finishers[0](5);
  assert.equal(await first, 5);
  const next = maybePruneExpiredV3Reports(ctx, t + 2 * interval);
  assert.equal(finishers.length, 2);
  finishers[1](7);
  assert.equal(await next, 7);
});

test("v3 PDF keeps confirmed transmissions visible when no field retained the test value", () => {
  const report = makeReport({
    reportId: "20261217-11111111111111111111111111111111",
    canonicalDomain: "readback.example",
    scannedAt: "2026-12-17T00:00:00.000Z",
    keystrokeLeaks: 1
  });
  report.leadArm.keystrokes.fieldsTyped = 0;
  report.leadArm.keystrokes.fieldTypes = [];
  report.leadArm.probes.keystrokes = { status: "partial", reason: "input-readback-failed", omittedCount: 1 };
  const before = JSON.stringify(report);
  const html = renderReportV3PrintHtml(report);
  assert.match(html, /The typing test: partial \(typed test values did not remain in the form field\)/);
  assert.match(html, /The scanner observed 1 pre-submission transmission\./);
  assert.doesNotMatch(html, /0 fields exercised|no field was exercised|could not be tested/);
  assert.equal(JSON.stringify(report), before);

  report.provenance.scannerVersion = "sbl-v3.0.0";
  const older = renderReportV3PrintHtml(report);
  assert.match(older, /The typing test: withheld/);
  assert.doesNotMatch(older, /1 pre-submission transmission/);
});

test("v3 PDF HTML, Markdown formatter, and corpus index distinguish unexercised keystroke probes from tested zeros", async () => {
  const untested = makeReport({
    reportId: "20261126-77777777777777777777777777777777",
    canonicalDomain: "untested.example",
    scannedAt: "2026-11-26T00:00:00.000Z"
  });
  untested.leadArm.keystrokes.fieldsTyped = 0;
  untested.leadArm.probes.keystrokes = { status: "skipped", reason: "no-eligible-input-fields" };

  const tested = makeReport({
    reportId: "20261126-88888888888888888888888888888888",
    canonicalDomain: "tested.example",
    scannedAt: "2026-11-26T00:00:00.000Z"
  });
  tested.leadArm.keystrokes.fieldsTyped = 2;
  tested.leadArm.probes.keystrokes = { status: "complete" };

  const untestedHtml = renderReportV3PrintHtml(untested);
  assert.match(untestedHtml, /not exercised \(0 eligible input fields/);
  assert.match(untestedHtml, /no eligible input fields were found on this page/);
  const testedHtml = renderReportV3PrintHtml(tested);
  assert.match(testedHtml, /complete \(2 fields exercised; no pre-submission transmission observed\)/);

  const untestedMd = formatReportMarkdownV3(untested);
  assert.match(untestedMd, /not tested \(0 fields\)/);
  assert.match(untestedMd, /The typing test: skipped \(no eligible input fields were found on this page\)/);
  const testedMd = formatReportMarkdownV3(tested);
  assert.match(testedMd, /0 \(2 fields\)/);

  const { store, close } = await openNodeSqliteReportIndex(":memory:");
  try {
    await store.indexReport(untested, { r2Key: reportBlobKeyV3(untested.reportId), visibility: "corpus" });
    await store.indexReport(tested, { r2Key: reportBlobKeyV3(tested.reportId), visibility: "corpus" });
    const stats = await store.getCorpusOverviewStats();
    assert.equal(stats.distinctSites, 2);
    assert.equal(stats.sitesWithKeystrokeLeaks, 0);
    assert.equal(stats.sitesWithKeystrokeProbeExercised, 1);

    const rows = await store.queryCorpus({ latestPerSite: true });
    const untestedRow = rows.items.find((r) => r.canonicalDomain === "untested.example");
    const testedRow = rows.items.find((r) => r.canonicalDomain === "tested.example");
    assert.equal(untestedRow?.keystrokeFieldsTyped, 0);
    assert.equal(testedRow?.keystrokeFieldsTyped, 2);
  } finally {
    close();
  }
});

test("sbl verify supports external --expected-sha256 and --manifest integrity checks with explicit scope", () => {
  const report = makeReport({
    reportId: "20261126-99999999999999999999999999999999",
    canonicalDomain: "verify.example",
    scannedAt: "2026-11-26T00:00:00.000Z"
  });
  const raw = JSON.stringify(report);
  const rawSha = createHash("sha256").update(raw, "utf8").digest("hex");

  // Default mode: internal consistency only
  const base = verifyReportV3Json(raw);
  assert.equal(base.ok, true);
  assert.equal(base.rawDigest, rawSha);
  assert.equal(base.digestMatched, null);
  assert.equal(base.manifestMatched, null);
  assert.match(base.verificationScope, /internal-consistency-only/);

  // Expected canonical SHA-256 match & raw SHA-256 match
  assert.equal(verifyReportV3Json(raw, { expectedSha256: base.digest! }).ok, true);
  const rawMatch = verifyReportV3Json(raw, { expectedSha256: rawSha });
  assert.equal(rawMatch.ok, true);
  assert.equal(rawMatch.digestMatched, true);
  assert.match(rawMatch.verificationScope, /internal-consistency-and-digest-match/);

  // Expected SHA-256 mismatch fails
  const wrongHash = verifyReportV3Json(raw, { expectedSha256: "0".repeat(64) });
  assert.equal(wrongHash.ok, false);
  assert.equal(wrongHash.digestMatched, false);

  // Manifest exact match & mismatch (matching public/v3/manifest.json shape: `reports` + `bytes`)
  const manifest = JSON.stringify({
    schemaVersion: 1,
    reports: [
      {
        reportId: report.reportId,
        canonicalDomain: report.canonicalDomain,
        sha256: rawSha,
        bytes: Buffer.byteLength(raw, "utf8")
      }
    ]
  });
  const okManifest = verifyReportV3Json(raw, { manifestJson: manifest });
  assert.equal(okManifest.ok, true);
  assert.equal(okManifest.manifestMatched, true);

  const badManifest = JSON.stringify({
    schemaVersion: 1,
    reports: [
      {
        reportId: report.reportId,
        canonicalDomain: report.canonicalDomain,
        sha256: "f".repeat(64),
        bytes: Buffer.byteLength(raw, "utf8")
      }
    ]
  });
  const failManifest = verifyReportV3Json(raw, { manifestJson: badManifest });
  assert.equal(failManifest.ok, false);
  assert.equal(failManifest.manifestMatched, false);
});

const MANIFEST_MISSING_ID_ISSUE = "Report (missing id) was not found in the supplied manifest.";

async function verifyWithManifestThroughCli(raw: string, manifestJson: string) {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-verify-manifest-id-"));
  try {
    const reportPath = path.join(dir, "report.json");
    const manifestPath = path.join(dir, "manifest.json");
    await writeFile(reportPath, raw, "utf8");
    await writeFile(manifestPath, manifestJson, "utf8");
    let stdout = "";
    let stderr = "";
    const code = await runSblCli(["verify", reportPath, "--manifest", manifestPath, "--json"], {
      stdout: (s) => {
        stdout += s;
      },
      stderr: (s) => {
        stderr += s;
      }
    });
    assert.equal(stderr, "");
    return { code, result: JSON.parse(stdout) as ReturnType<typeof verifyReportV3Json> };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("sbl verify blames a report that is not an object, not the valid manifest beside it", async () => {
  // Reading an id off null used to throw inside the manifest check, whose
  // catch reported the valid manifest as invalid JSON.
  const validManifest = JSON.stringify({
    reports: [{ reportId: "20261206-11112222333344445555666677778888", sha256: "0".repeat(64) }]
  });
  const { code, result } = await verifyWithManifestThroughCli("null", validManifest);
  assert.equal(code, 2);
  assert.equal(result.ok, false);
  assert.equal(result.reportId, null);
  assert.equal(result.manifestMatched, false);
  assert.deepEqual(result.issues, ["report must be an object", MANIFEST_MISSING_ID_ISSUE]);
});

test("sbl verify never matches a report with no id to a manifest entry with none", async () => {
  // A missing id on both sides used to compare equal, so an empty report
  // matched an entry with no id that carried the file's own digest.
  const sha = (text: string) => createHash("sha256").update(text).digest("hex");
  for (const [raw, entryId] of [
    ["{}", undefined],
    ["{}", ""],
    [JSON.stringify({ reportId: "" }), ""],
    [JSON.stringify({ reportId: "" }), undefined]
  ] as const) {
    const entry = entryId === undefined ? { sha256: sha(raw) } : { reportId: entryId, sha256: sha(raw) };
    const label = `${raw} against ${JSON.stringify(entry)}`;
    const { code, result } = await verifyWithManifestThroughCli(raw, JSON.stringify({ reports: [entry] }));
    assert.equal(code, 2, label);
    assert.equal(result.ok, false, label);
    assert.equal(result.manifestMatched, false, label);
    assert.ok(result.issues.includes(MANIFEST_MISSING_ID_ISSUE), `${label}: ${result.issues.join("; ")}`);
    assert.ok(!result.issues.some((issue) => issue.startsWith("Invalid manifest JSON")), label);
  }
});

test("shared static corpus snapshot filter and vendor footprint builder stay deterministic", () => {
  const snapshot: StaticCorpusSnapshotV3 = {
    schemaVersion: 1,
    generatedAt: "2026-11-26T00:00:00.000Z",
    stats: {
      totalReports: 2,
      distinctSites: 2,
      medianThirdPartyDomains: 5,
      sitesWithKeystrokeLeaks: 0,
      sitesWithKeystrokeProbeExercised: 1,
      sitesWithCnameCloaks: 1,
      sitesWithServerSideTagging: 1,
      topEntities: [],
      topParentOrgs: []
    },
    items: [
      {
        reportId: "20261126-11111111111111111111111111111111",
        canonicalDomain: "alpha.example",
        finalUrl: "https://alpha.example/",
        scannedAt: "2026-11-26T01:00:00.000Z",
        visibility: "corpus",
        egressRegion: "us",
        device: "desktop",
        loadOutcome: "ok",
        httpStatus: 200,
        totalRequests: 20,
        thirdPartyRequests: 8,
        thirdPartyDomains: 4,
        trackingRequests: 5,
        shieldsBlockedStandard: 3,
        shieldsBlockedAggressive: 5,
        distinctEntities: 2,
        distinctParentOrgs: 1,
        cookiesTotal: 3,
        thirdPartyCookies: 1,
        longLivedCookies: 1,
        partitionedCookies: 0,
        storageKeysTotal: 2,
        websocketsTotal: 0,
        serviceWorkersTotal: 0,
        beaconPlatforms: 1,
        serverSideTaggingEndpoints: 1,
        cnameCloaksCount: 1,
        fingerprintKindsCount: 0,
        keystrokeLeaksCount: 0,
        keystrokeFieldsTyped: 1,
        derivedCountsVersion: DERIVED_COUNTS_VERSION_V3,
        r2Key: "v3/reports/20261126-11111111111111111111111111111111.json",
        reportDigest: "a".repeat(64),
        expiresAt: null
      },
      {
        reportId: "20261126-22222222222222222222222222222222",
        canonicalDomain: "beta.example",
        finalUrl: "https://beta.example/",
        scannedAt: "2026-11-26T02:00:00.000Z",
        visibility: "corpus",
        egressRegion: "us",
        device: "desktop",
        loadOutcome: "ok",
        httpStatus: 200,
        totalRequests: 10,
        thirdPartyRequests: 2,
        thirdPartyDomains: 8,
        trackingRequests: 1,
        shieldsBlockedStandard: 1,
        shieldsBlockedAggressive: 1,
        distinctEntities: 1,
        distinctParentOrgs: 1,
        cookiesTotal: 1,
        thirdPartyCookies: 0,
        longLivedCookies: 0,
        partitionedCookies: 0,
        storageKeysTotal: 0,
        websocketsTotal: 0,
        serviceWorkersTotal: 0,
        beaconPlatforms: 0,
        serverSideTaggingEndpoints: 0,
        cnameCloaksCount: 0,
        fingerprintKindsCount: 0,
        keystrokeLeaksCount: 0,
        keystrokeFieldsTyped: 0,
        derivedCountsVersion: DERIVED_COUNTS_VERSION_V3,
        r2Key: "v3/reports/20261126-22222222222222222222222222222222.json",
        reportDigest: "b".repeat(64),
        expiresAt: null
      }
    ],
    entityDomains: { "Google Analytics": ["alpha.example"] },
    entitySiteStats: {
      "Google Analytics": [{ domain: "alpha.example", requests: 5, domains: 2, category: "analytics" }]
    }
  };

  const sorted = filterStaticCorpusSnapshotV3(snapshot, {
    q: "",
    entity: "",
    parentOrg: "",
    sort: "third-parties",
    hasKeystrokes: false,
    hasCname: false,
    hasSgtm: false,
    hasFp: false
  });
  assert.deepEqual(sorted.map((r) => r.canonicalDomain), ["beta.example", "alpha.example"]);

  const filtered = filterStaticCorpusSnapshotV3(snapshot, {
    q: "",
    entity: "google analytics",
    parentOrg: "",
    sort: "newest",
    hasKeystrokes: false,
    hasCname: true,
    hasSgtm: true,
    hasFp: false
  });
  assert.deepEqual(filtered.map((r) => r.canonicalDomain), ["alpha.example"]);

  const fp = buildVendorFootprintFromSnapshotV3(snapshot, "Google Analytics");
  assert.equal(fp.totalSites, 1);
  assert.equal(fp.corpusSites, 2);
  assert.equal(fp.prevalencePct, 50);
  assert.equal(fp.sites[0]?.requestCount, 5);
});

test("diffScanReportsV3 gates keystroke, condition, and load-outcome judgments on comparable evidence", () => {
  const leakVisit = makeReport({
    reportId: "20261120-aaaa0000000000000000000000000001",
    canonicalDomain: "checkout.example",
    scannedAt: "2026-11-20T00:00:00.000Z",
    keystrokeLeaks: 1
  });
  const zeroFieldsVisit = makeReport({
    reportId: "20261125-bbbb0000000000000000000000000002",
    canonicalDomain: "checkout.example",
    scannedAt: "2026-11-25T00:00:00.000Z",
    keystrokeLeaks: 0
  });
  zeroFieldsVisit.leadArm.keystrokes.fieldsTyped = 0;
  zeroFieldsVisit.leadArm.keystrokes.shadowDomFieldsTyped = 0;
  zeroFieldsVisit.leadArm.probes.keystrokes = { status: "skipped", reason: "no-eligible-input-fields" };

  // 1. Leak -> 0 fields typed: MUST NOT claim keystroke leaks improved; must explain insufficient evidence
  const leakToZero = diffScanReportsV3(leakVisit, zeroFieldsVisit);
  assert.equal(leakToZero.comparability.status, "partial");
  assert.equal(leakToZero.comparability.families.keystrokes.status, "insufficient-evidence");
  assert.equal(leakToZero.comparability.families.network.status, "comparable");
  assert.match(leakToZero.comparability.families.keystrokes.reasons.join(" "), /Insufficient evidence/i);
  assert.match(leakToZero.comparability.families.keystrokes.reasons.join(" "), /typed into 0 fields/i);
  assert.equal(leakToZero.improvements.some((s) => /Keystroke/i.test(s)), false);
  assert.equal(leakToZero.metrics.keystrokeLeaksDelta, -1, "raw delta stays inspectable");

  // 2. Reverse order (0 fields typed -> leak): MUST NOT claim a confirmed keystroke regression in diff
  const zeroToLeak = diffScanReportsV3(zeroFieldsVisit, { ...leakVisit, scannedAt: "2026-11-26T00:00:00.000Z" });
  assert.equal(zeroToLeak.comparability.status, "partial");
  assert.equal(zeroToLeak.comparability.families.keystrokes.status, "insufficient-evidence");
  assert.match(zeroToLeak.comparability.families.keystrokes.reasons.join(" "), /baseline typed into 0 fields/i);
  assert.equal(zeroToLeak.regressions.some((r) => r.kind === "new-keystroke-leak"), false);
  assert.equal(zeroToLeak.metrics.keystrokeLeaksDelta, 1, "raw delta stays inspectable");

  // 3. Genuinely comparable pair (both exercised fields): MUST trigger critical alert
  const cleanTestedVisit = makeReport({
    reportId: "20261119-cccc0000000000000000000000000003",
    canonicalDomain: "checkout.example",
    scannedAt: "2026-11-19T00:00:00.000Z",
    keystrokeLeaks: 0
  });
  const comparableLeak = diffScanReportsV3(cleanTestedVisit, leakVisit);
  assert.equal(comparableLeak.comparability.status, "comparable");
  assert.equal(comparableLeak.comparability.families.keystrokes.status, "comparable");
  assert.ok(comparableLeak.regressions.some((r) => r.kind === "new-keystroke-leak" && r.severity === "critical"));

  // 4. Visit condition mismatch (mobile vs desktop) & failed load outcome withhold all verdicts while staying inspectable
  const mobileVisit = structuredClone(leakVisit);
  mobileVisit.reportId = "20261126-dddd0000000000000000000000000004";
  mobileVisit.leadArm.conditions.device = "mobile";
  const condMismatch = diffScanReportsV3(cleanTestedVisit, mobileVisit);
  assert.equal(condMismatch.comparability.status, "insufficient-evidence");
  assert.match(condMismatch.comparability.reasons.join(" "), /device conditions differ/i);
  assert.equal(condMismatch.regressions.length, 0);
  assert.equal(condMismatch.improvements.length, 0);
  assert.equal(condMismatch.metrics.keystrokeLeaksDelta, 1);

  const timeoutVisit = structuredClone(leakVisit);
  timeoutVisit.reportId = "20261126-eeee0000000000000000000000000005";
  timeoutVisit.leadArm.loadOutcome = "timeout";
  const loadMismatch = diffScanReportsV3(cleanTestedVisit, timeoutVisit);
  assert.equal(loadMismatch.comparability.status, "insufficient-evidence");
  assert.match(loadMismatch.comparability.reasons.join(" "), /both visits must load cleanly to compare changes/i);
  assert.equal(loadMismatch.regressions.length, 0);

  // 5. Staging vs. production remains inspectable and comparable with a context note
  const stagingVisit = structuredClone(leakVisit);
  stagingVisit.reportId = "20261126-ffff0000000000000000000000000006";
  stagingVisit.canonicalDomain = "staging.checkout.example";
  stagingVisit.targetUrl = stagingVisit.leadArm.finalUrl = stagingVisit.finalUrl = "https://staging.checkout.example/";
  assert.deepEqual(diffScanReportsV3(cleanTestedVisit, stagingVisit).regressions, []);
  const stagingDiff = diffScanReportsV3(cleanTestedVisit, stagingVisit, {
    baseline: cleanTestedVisit.targetUrl, current: stagingVisit.targetUrl
  });
  assert.equal(stagingDiff.comparability.status, "comparable");
  assert.ok(stagingDiff.comparability.notes.some((n) => /different domains/i.test(n)));
  assert.ok(stagingDiff.regressions.some((r) => r.kind === "new-keystroke-leak"));

  // 6. Unavailable CNAME probe withholds entity-diff regressions while leaving unrelated families inspectable
  const cnameFailedVisit = structuredClone(cleanTestedVisit);
  cnameFailedVisit.reportId = "20261126-aaaa0000000000000000000000000007";
  cnameFailedVisit.leadArm.probes.cname = { status: "unavailable", reason: "dns-unavailable" };
  const cnameDiff = diffScanReportsV3(cnameFailedVisit, leakVisit);
  assert.equal(cnameDiff.comparability.families.cname.status, "insufficient-evidence");
  assert.equal(cnameDiff.comparability.families.entities.status, "insufficient-evidence");
  assert.equal(cnameDiff.comparability.families.network.status, "comparable");

  // 7. Mismatched activeInputProbe marks network, cookies, entities, beacons, and keystrokes insufficient-evidence
  const noTypingVisit = structuredClone(cleanTestedVisit);
  noTypingVisit.reportId = "20261126-aaaa0000000000000000000000000008";
  noTypingVisit.leadArm.conditions.activeInputProbe = false;
  const typingMismatchDiff = diffScanReportsV3(noTypingVisit, leakVisit);
  assert.equal(typingMismatchDiff.comparability.families.network.status, "insufficient-evidence");
  assert.equal(typingMismatchDiff.comparability.families.cookies.status, "insufficient-evidence");
  assert.equal(typingMismatchDiff.comparability.families.entities.status, "insufficient-evidence");
  assert.equal(typingMismatchDiff.comparability.families.beacons.status, "insufficient-evidence");
  assert.equal(typingMismatchDiff.comparability.families.keystrokes.status, "insufficient-evidence");
  assert.equal(typingMismatchDiff.regressions.length, 0);

  // 8. Replacing one sGTM endpoint host with another still triggers new-server-side-tagging
  const sgtmBase = structuredClone(cleanTestedVisit);
  sgtmBase.reportId = "20261126-aaaa0000000000000000000000000009";
  sgtmBase.leadArm.beacons = [
    {
      platform: "Google Analytics",
      product: "GA4",
      format: "ga4",
      endpointHost: "sgtm-a.checkout.example",
      firstPartyEndpoint: true,
      serverSideTagging: true,
      phases: ["passive-load"],
      events: ["page_view"],
      scrollDepths: [],
      consentModeSignals: [],
      identifierCategories: [],
      requests: 1,
      complete: true
    }
  ];
  const sgtmReplaced = structuredClone(sgtmBase);
  sgtmReplaced.scannedAt = "2026-11-26T00:00:00.000Z";
  sgtmReplaced.reportId = "20261126-aaaa0000000000000000000000000010";
  sgtmReplaced.leadArm.beacons[0].endpointHost = "sgtm-b.checkout.example";
  const sgtmDiff = diffScanReportsV3(sgtmBase, sgtmReplaced);
  const sgtmAlert = sgtmDiff.regressions.find((r) => r.kind === "new-server-side-tagging");
  assert.ok(sgtmAlert, "replacing an sGTM endpoint host must still trigger new-server-side-tagging");
  assert.match(sgtmAlert.detail, /sgtm-b\.checkout\.example/);

  // 9. Locale or timezone differences are disclosed and withhold regressions globally
  const euLocaleVisit = structuredClone(leakVisit);
  euLocaleVisit.reportId = "20261126-aaaa0000000000000000000000000011";
  euLocaleVisit.provenance.locale = "de-DE";
  euLocaleVisit.provenance.timezone = "Europe/Berlin";
  const localeDiff = diffScanReportsV3(cleanTestedVisit, euLocaleVisit);
  assert.equal(localeDiff.comparability.status, "insufficient-evidence");
  assert.ok(localeDiff.comparability.reasons.some((r) => /locale/i.test(r)));
  assert.ok(localeDiff.comparability.reasons.some((r) => /timezone/i.test(r)));
  assert.ok(!localeDiff.comparability.notes.some((n) => /de-DE/.test(n)));
  assert.ok(!localeDiff.comparability.notes.some((n) => /Europe\/Berlin/.test(n)));
  assert.equal(localeDiff.regressions.length, 0);
});

test("read-only seed blob store serves manifest-verified files and refuses digest mismatches or unlisted files", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-seed-digest-"));
  try {
    const reportsDir = path.join(dir, "reports");
    await mkdir(reportsDir, { recursive: true });

    const validReport = makeReport({
      reportId: "20261203-11111111111111111111111111111111",
      canonicalDomain: "verified-seed.example",
      scannedAt: "2026-12-03T01:00:00.000Z"
    });
    const tamperedReport = makeReport({
      reportId: "20261203-22222222222222222222222222222222",
      canonicalDomain: "tampered-seed.example",
      scannedAt: "2026-12-03T01:05:00.000Z"
    });
    const unlistedReport = makeReport({
      reportId: "20261203-33333333333333333333333333333333",
      canonicalDomain: "unlisted-seed.example",
      scannedAt: "2026-12-03T01:10:00.000Z"
    });

    const validJson = JSON.stringify(validReport);
    await writeFile(path.join(reportsDir, `${validReport.reportId}.json`), validJson, "utf8");
    await writeFile(path.join(reportsDir, `${tamperedReport.reportId}.json`), JSON.stringify(tamperedReport), "utf8");
    await writeFile(path.join(reportsDir, `${unlistedReport.reportId}.json`), JSON.stringify(unlistedReport), "utf8");

    const validSha = createHash("sha256").update(validJson, "utf8").digest("hex");
    await writeFile(
      path.join(dir, "manifest.json"),
      JSON.stringify({
        schemaVersion: 1,
        generatedAt: "2026-12-03T01:15:00.000Z",
        reports: [
          {
            reportId: validReport.reportId,
            canonicalDomain: validReport.canonicalDomain,
            scannedAt: validReport.scannedAt,
            file: `reports/${validReport.reportId}.json`,
            sha256: validSha
          },
          {
            reportId: tamperedReport.reportId,
            canonicalDomain: tamperedReport.canonicalDomain,
            scannedAt: tamperedReport.scannedAt,
            file: `reports/${tamperedReport.reportId}.json`,
            sha256: "0".repeat(64)
          }
        ]
      }),
      "utf8"
    );

    const seedStore = createReadOnlySeedBlobStoreV3(dir);
    const validRaw = await seedStore.getJson(reportBlobKeyV3(validReport.reportId));
    assert.equal(validRaw, validJson, "manifest-verified seed report must be served");
    const tamperedRaw = await seedStore.getJson(reportBlobKeyV3(tamperedReport.reportId));
    assert.equal(tamperedRaw, null, "seed report whose bytes fail manifest digest check must be refused");
    const unlistedRaw = await seedStore.getJson(reportBlobKeyV3(unlistedReport.reportId));
    assert.equal(unlistedRaw, null, "seed report absent from manifest must be refused");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

function setPrimaryAndBeaconRequests(report: ScanReportV3, request: ScanReportV3["leadArm"]["network"][number]) {
  const { beacons, network } = report.leadArm;
  const supporting = network.filter(row => beacons.some(b => b.endpointHost === row.domain));
  report.leadArm.network = [request, ...supporting.map((row, i) => ({ ...row, id: i + 2, entity: null }))];
  report.leadArm.summary = buildArmSummaryV3({ ...report.leadArm, firstPartyDomain: report.canonicalDomain });
}

test("hydrateV3SeedCorpus refreshes stale corpus primary JSON, digest, and PDF cache idempotently while keeping same-ID non-corpus rows", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-seed-upgrade-"));
  const seedDir = path.join(dir, "seed");
  const primaryDir = path.join(dir, "primary");
  const sqlitePath = path.join(dir, "v3-index.sqlite");
  await mkdir(path.join(seedDir, "reports"), { recursive: true });

  const token = "Zx9Yq8Wp7Vo6Un5Tm4Sl3Rk2Qj1Pi0Oh";
  const corpusReportOld = makeReport({
    reportId: "20261204-a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1",
    canonicalDomain: "upgrade-corpus.example",
    scannedAt: "2026-12-04T15:00:00.000Z"
  });
  setPrimaryAndBeaconRequests(corpusReportOld, {
    id: 1,
    phase: "passive-load",
    url: `https://fonts.gstatic.com/s/roboto/v48/${token}.woff2`,
    domain: "fonts.gstatic.com",
    registrableDomain: "gstatic.com",
    method: "GET",
    resourceType: "font",
    status: 200,
    thirdParty: true,
    protocol: "h2",
    encodedBytes: 12_000,
    startedAtMs: 120,
    durationMs: 40,
    redirectChain: [],
    requestHeaders: {},
    responseHeaders: {},
    entity: null,
    shields: {
      matched: false,
      shouldBlockStandard: false,
      shouldBlockAggressive: false,
      blocked: false,
      rule: null,
      list: null,
      exception: null,
      redirect: null,
      rewrittenUrl: null,
      important: false
    },
    initiator: { type: "other" }
  });
  const { report: corpusReportCorrected, serialized: corpusSeedJson } = serializePublicSeedReportV3(corpusReportOld);
  assert.equal(
    corpusReportCorrected.leadArm.network[0].url,
    "https://fonts.gstatic.com/s/roboto/v48/[redacted-token].woff2"
  );

  const nonCorpusSeedRaw = makeReport({
    reportId: "20261204-b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2",
    canonicalDomain: "same-id-unlisted.example",
    scannedAt: "2026-12-04T15:05:00.000Z"
  });
  const { report: nonCorpusSeed, serialized: nonCorpusSeedJson } = serializePublicSeedReportV3(nonCorpusSeedRaw);

  await writeFile(path.join(seedDir, "reports", `${corpusReportCorrected.reportId}.json`), corpusSeedJson, "utf8");
  await writeFile(path.join(seedDir, "reports", `${nonCorpusSeed.reportId}.json`), nonCorpusSeedJson, "utf8");
  await writeFile(
    path.join(seedDir, "manifest.json"),
    JSON.stringify({
      schemaVersion: 1,
      generatedAt: "2026-12-04T15:10:00.000Z",
      reports: [
        {
          reportId: corpusReportCorrected.reportId,
          canonicalDomain: corpusReportCorrected.canonicalDomain,
          scannedAt: corpusReportCorrected.scannedAt,
          file: `reports/${corpusReportCorrected.reportId}.json`,
          sha256: createHash("sha256").update(corpusSeedJson, "utf8").digest("hex"),
          bytes: Buffer.byteLength(corpusSeedJson, "utf8")
        },
        {
          reportId: nonCorpusSeed.reportId,
          canonicalDomain: nonCorpusSeed.canonicalDomain,
          scannedAt: nonCorpusSeed.scannedAt,
          file: `reports/${nonCorpusSeed.reportId}.json`,
          sha256: createHash("sha256").update(nonCorpusSeedJson, "utf8").digest("hex"),
          bytes: Buffer.byteLength(nonCorpusSeedJson, "utf8")
        }
      ]
    }),
    "utf8"
  );

  const rawPrimary = createFsBlobStoreV3(primaryDir);
  const oldPrimaryJson = JSON.stringify(corpusReportOld);
  const nonCorpusPrimaryJson = JSON.stringify({ ...nonCorpusSeed, finalUrl: "https://same-id-unlisted.example/private-copy" });
  const stalePdfBytes = new Uint8Array(Buffer.from("%PDF-1.7\nSTALE_CORPUS_PDF\n"));
  const unlistedPdfBytes = new Uint8Array(Buffer.from("%PDF-1.7\nUNLISTED_PDF\n"));

  await rawPrimary.putJson(reportBlobKeyV3(corpusReportCorrected.reportId), oldPrimaryJson);
  await rawPrimary.putBinary(pdfBlobKeyV3(corpusReportCorrected.reportId), stalePdfBytes, "application/pdf");
  await rawPrimary.putBinary(legacyPdfBlobKeyV3(corpusReportCorrected.reportId), stalePdfBytes, "application/pdf");

  await rawPrimary.putJson(reportBlobKeyV3(nonCorpusSeed.reportId), nonCorpusPrimaryJson);
  await rawPrimary.putBinary(pdfBlobKeyV3(nonCorpusSeed.reportId), unlistedPdfBytes, "application/pdf");

  const staleDigest = "0".repeat(64);
  const nonCorpusExpiry = "2026-12-28T00:00:00.000Z";
  const { store, close } = await openNodeSqliteReportIndex(sqlitePath);
  try {
    await store.indexReport(corpusReportCorrected, {
      r2Key: reportBlobKeyV3(corpusReportCorrected.reportId),
      visibility: "corpus"
    });
    await store.indexReport(nonCorpusSeed, {
      r2Key: reportBlobKeyV3(nonCorpusSeed.reportId),
      visibility: "unlisted",
      expiresAt: nonCorpusExpiry
    });
  } finally {
    close();
  }
  const db = new DatabaseSync(sqlitePath);
  db.prepare(`UPDATE reports SET report_digest = ? WHERE report_id = ?`).run(staleDigest, corpusReportCorrected.reportId);
  db.close();

  let putCalls = 0;
  let deleteCalls = 0;
  const trackedPrimary = {
    getJson: (key: string) => rawPrimary.getJson(key),
    putJson: async (key: string, body: string) => {
      putCalls += 1;
      await rawPrimary.putJson(key, body);
    },
    delete: async (key: string) => {
      deleteCalls += 1;
      await rawPrimary.delete(key);
    }
  };

  const reopened = await openNodeSqliteReportIndex(sqlitePath);
  try {
    const pass1 = await hydrateV3SeedCorpus(reopened.store, seedDir, trackedPrimary);
    assert.deepEqual(pass1, { hydrated: 1, skipped: 1, rejected: 0 });

    // Affected corpus report: primary JSON refreshed, canonical digest indexed, cached PDFs evicted.
    assert.equal(await rawPrimary.getJson(reportBlobKeyV3(corpusReportCorrected.reportId)), corpusSeedJson);
    assert.equal(await rawPrimary.getBinary(pdfBlobKeyV3(corpusReportCorrected.reportId)), null);
    assert.equal(await rawPrimary.getBinary(legacyPdfBlobKeyV3(corpusReportCorrected.reportId)), null);
    const corpusMeta = await reopened.store.getReportMeta(corpusReportCorrected.reportId);
    assert.equal(corpusMeta?.visibility, "corpus");
    assert.equal(corpusMeta?.reportDigest, reportV3Digest(corpusReportCorrected));
    const durableKey = reportDigestBlobKeyV3(corpusReportCorrected.reportId, corpusMeta.reportDigest);
    assert.equal(corpusMeta.r2Key, durableKey);
    assert.ok(durableKey.startsWith("v3/corpus/reports/"));
    await rawPrimary.delete(reportBlobKeyV3(corpusReportCorrected.reportId));
    assert.equal(await rawPrimary.getJson(durableKey), corpusSeedJson,
      "removing the lifecycle-covered compatibility copy must leave the corrected bytes intact");

    // Same-ID non-corpus row: visibility, expiry, primary JSON, and cached PDF stayed intact.
    const nonCorpusMeta = await reopened.store.getReportMeta(nonCorpusSeed.reportId);
    assert.equal(nonCorpusMeta?.visibility, "unlisted");
    assert.equal(nonCorpusMeta?.expiresAt, nonCorpusExpiry);
    assert.equal(await rawPrimary.getJson(reportBlobKeyV3(nonCorpusSeed.reportId)), nonCorpusPrimaryJson);
    assert.deepEqual(await rawPrimary.getBinary(pdfBlobKeyV3(nonCorpusSeed.reportId)), unlistedPdfBytes);

    // Second pass changes nothing: zero primary writes, zero PDF deletes.
    const freshPdf = new Uint8Array(Buffer.from("%PDF-1.7\nFRESH_CORPUS_PDF\n"));
    await rawPrimary.putBinary(pdfBlobKeyV3(corpusReportCorrected.reportId), freshPdf, "application/pdf");
    putCalls = 0;
    deleteCalls = 0;
    const pass2 = await hydrateV3SeedCorpus(reopened.store, seedDir, trackedPrimary);
    assert.deepEqual(pass2, { hydrated: 0, skipped: 2, rejected: 0 });
    assert.equal(putCalls, 0, "second hydration pass must not rewrite primary storage");
    assert.equal(deleteCalls, 0, "second hydration pass must not delete cached PDFs");
    assert.deepEqual(await rawPrimary.getBinary(pdfBlobKeyV3(corpusReportCorrected.reportId)), freshPdf);
  } finally {
    reopened.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("interrupted transactionless (D1) seed refresh recovers complete entity and beacon rows on retry", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-d1-retry-"));
  const seedDir = path.join(dir, "seed");
  await mkdir(path.join(seedDir, "reports"), { recursive: true });

  const token = "Zx9Yq8Wp7Vo6Un5Tm4Sl3Rk2Qj1Pi0Oh";
  const rawReport = makeReport({
    reportId: "20261204-c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3",
    canonicalDomain: "d1-retry.example",
    scannedAt: "2026-12-04T15:00:00.000Z"
  });
  setPrimaryAndBeaconRequests(rawReport, {
    id: 1,
    phase: "passive-load",
    url: `https://fonts.gstatic.com/s/roboto/v48/${token}.woff2`,
    domain: "fonts.gstatic.com",
    registrableDomain: "gstatic.com",
    method: "GET",
    resourceType: "font",
    status: 200,
    thirdParty: true,
    protocol: "h2",
    encodedBytes: 12_000,
    startedAtMs: 120,
    durationMs: 40,
    redirectChain: [],
    requestHeaders: {},
    responseHeaders: {},
    entity: {
      entity: "Google Fonts / Static",
      parentOrg: "Alphabet",
      category: "cdn-infra",
      region: "US",
      confidence: "curated",
      matchedDomain: "gstatic.com"
    },
    shields: {
      matched: false,
      shouldBlockStandard: false,
      shouldBlockAggressive: false,
      blocked: false,
      rule: null,
      list: null,
      exception: null,
      redirect: null,
      rewrittenUrl: null,
      important: false
    },
    initiator: { type: "other" }
  });
  const { report: corrected, serialized } = serializePublicSeedReportV3(rawReport);
  await writeFile(path.join(seedDir, "reports", `${corrected.reportId}.json`), serialized, "utf8");
  await writeFile(
    path.join(seedDir, "manifest.json"),
    JSON.stringify({
      schemaVersion: 1,
      generatedAt: "2026-12-04T15:10:00.000Z",
      reports: [
        {
          reportId: corrected.reportId,
          canonicalDomain: corrected.canonicalDomain,
          scannedAt: corrected.scannedAt,
          file: `reports/${corrected.reportId}.json`,
          sha256: createHash("sha256").update(serialized, "utf8").digest("hex"),
          bytes: Buffer.byteLength(serialized, "utf8")
        }
      ]
    }),
    "utf8"
  );

  let failInsert: "entities" | "beacons" | null = null;
  const { sqlite, store } = hookedSqliteIndex({
    supportsTransactions: false,
    run: (sql) => {
      if (failInsert === "entities" && sql.includes("INTO report_entities")) {
        throw new Error("simulated D1 entity batch failure");
      }
      if (failInsert === "beacons" && sql.includes("INTO report_beacons")) {
        throw new Error("simulated D1 beacon batch failure");
      }
    }
  });
  try {
    await store.init();
    await store.indexReport(corrected, {
      r2Key: reportBlobKeyV3(corrected.reportId),
      visibility: "corpus"
    });
    const fullCounts = indexRowCounts(sqlite, corrected.reportId);
    assert.ok(fullCounts.reports === 1 && fullCounts.report_entities > 0 && fullCounts.report_beacons > 0);

    // 1. Interrupt during report_entities insert on a repair pass (row missing an entity).
    sqlite.prepare(`DELETE FROM report_entities WHERE report_id = ?`).run(corrected.reportId);
    sqlite.prepare(`UPDATE reports SET report_digest = ? WHERE report_id = ?`).run("0".repeat(64), corrected.reportId);
    failInsert = "entities";
    const interruptedEntities = await hydrateV3SeedCorpus(store, seedDir);
    assert.deepEqual(interruptedEntities, { hydrated: 0, skipped: 0, rejected: 1 });
    assert.equal(indexRowCounts(sqlite, corrected.reportId).report_entities, 0);
    assert.notEqual(
      (await store.getReportMeta(corrected.reportId))?.reportDigest,
      reportV3Digest(corrected),
      "interrupted D1 refresh must not stamp the new canonical digest before child rows commit"
    );

    // Public corpus, history, entity footprint, and overview stats must hide the interrupted pending row.
    const checkNow = "2026-12-10T00:00:00.000Z";
    assert.deepEqual((await store.queryCorpus({ visibility: "all-public" }, checkNow)).items, []);
    assert.deepEqual(await store.getSiteHistory(corrected.canonicalDomain, 25, checkNow), []);
    assert.equal((await store.getEntityFootprint("Google Fonts / Static", 100, checkNow)).totalSites, 0);
    assert.equal((await store.getCorpusOverviewStats(checkNow)).totalReports, 0);

    // Next healthy pass must NOT skip the report and must restore every entity and beacon row.
    failInsert = null;
    const recoveredOne = await hydrateV3SeedCorpus(store, seedDir);
    assert.deepEqual(recoveredOne, { hydrated: 1, skipped: 0, rejected: 0 });
    assert.deepEqual(indexRowCounts(sqlite, corrected.reportId), fullCounts);
    assert.equal((await store.getReportMeta(corrected.reportId))?.reportDigest, reportV3Digest(corrected));
    assert.equal((await store.queryCorpus({ visibility: "all-public" }, checkNow)).items.length, 1);

    // 2. Interrupt during report_beacons insert on a repair pass and confirm retry restores beacons too.
    sqlite.prepare(`DELETE FROM report_beacons WHERE report_id = ?`).run(corrected.reportId);
    sqlite.prepare(`UPDATE reports SET report_digest = ? WHERE report_id = ?`).run("1".repeat(64), corrected.reportId);
    failInsert = "beacons";
    const interruptedBeacons = await hydrateV3SeedCorpus(store, seedDir);
    assert.deepEqual(interruptedBeacons, { hydrated: 0, skipped: 0, rejected: 1 });
    assert.equal(indexRowCounts(sqlite, corrected.reportId).report_beacons, 0);
    assert.deepEqual((await store.queryCorpus({ visibility: "all-public" }, checkNow)).items, []);
    assert.deepEqual(await store.getSiteHistory(corrected.canonicalDomain, 25, checkNow), []);

    failInsert = null;
    const recoveredTwo = await hydrateV3SeedCorpus(store, seedDir);
    assert.deepEqual(recoveredTwo, { hydrated: 1, skipped: 0, rejected: 0 });
    assert.deepEqual(indexRowCounts(sqlite, corrected.reportId), fullCounts);
    assert.equal((await store.getReportMeta(corrected.reportId))?.reportDigest, reportV3Digest(corrected));

    // Also confirm legacy empty report_digest ('') is hidden from all four public index readers.
    sqlite.prepare(`UPDATE reports SET report_digest = '' WHERE report_id = ?`).run(corrected.reportId);
    assert.deepEqual((await store.queryCorpus({ visibility: "all-public" }, checkNow)).items, []);
    assert.deepEqual(await store.getSiteHistory(corrected.canonicalDomain, 25, checkNow), []);
    assert.equal((await store.getEntityFootprint("Google Fonts / Static", 100, checkNow)).totalSites, 0);
    assert.equal((await store.getCorpusOverviewStats(checkNow)).totalReports, 0);

    // Healthy retry repairs the empty-digest row back to complete state, then a second pass skips it.
    assert.deepEqual(await hydrateV3SeedCorpus(store, seedDir), { hydrated: 1, skipped: 0, rejected: 0 });
    assert.deepEqual(await hydrateV3SeedCorpus(store, seedDir), { hydrated: 0, skipped: 1, rejected: 0 });
  } finally {
    sqlite.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("two overlapping transactionless (D1) writers cannot publish partial results and recover cleanly on retry", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-d1-overlap-"));
  const seedDir = path.join(dir, "seed");
  await mkdir(path.join(seedDir, "reports"), { recursive: true });

  const token = "Zx9Yq8Wp7Vo6Un5Tm4Sl3Rk2Qj1Pi0Oh";
  const rawReport = makeReport({
    reportId: "20261204-f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6",
    canonicalDomain: "d1-overlap.example",
    scannedAt: "2026-12-04T15:00:00.000Z"
  });
  setPrimaryAndBeaconRequests(rawReport, {
    id: 1,
    phase: "passive-load",
    url: `https://fonts.gstatic.com/s/roboto/v48/${token}.woff2`,
    domain: "fonts.gstatic.com",
    registrableDomain: "gstatic.com",
    method: "GET",
    resourceType: "font",
    status: 200,
    thirdParty: true,
    protocol: "h2",
    encodedBytes: 12_000,
    startedAtMs: 120,
    durationMs: 40,
    redirectChain: [],
    requestHeaders: {},
    responseHeaders: {},
    entity: {
      entity: "Google Fonts / Static",
      parentOrg: "Alphabet",
      category: "cdn-infra",
      region: "US",
      confidence: "curated",
      matchedDomain: "gstatic.com"
    },
    shields: {
      matched: false,
      shouldBlockStandard: false,
      shouldBlockAggressive: false,
      blocked: false,
      rule: null,
      list: null,
      exception: null,
      redirect: null,
      rewrittenUrl: null,
      important: false
    },
    initiator: { type: "other" }
  });
  const { report: corrected, serialized } = serializePublicSeedReportV3(rawReport);
  await writeFile(path.join(seedDir, "reports", `${corrected.reportId}.json`), serialized, "utf8");
  await writeFile(
    path.join(seedDir, "manifest.json"),
    JSON.stringify({
      schemaVersion: 1,
      generatedAt: "2026-12-04T15:10:00.000Z",
      reports: [
        {
          reportId: corrected.reportId,
          canonicalDomain: corrected.canonicalDomain,
          scannedAt: corrected.scannedAt,
          file: `reports/${corrected.reportId}.json`,
          sha256: createHash("sha256").update(serialized, "utf8").digest("hex"),
          bytes: Buffer.byteLength(serialized, "utf8")
        }
      ]
    }),
    "utf8"
  );

  const sqlite = new DatabaseSync(":memory:");
  const makeD1Store = (hooks: { beforeRun?: (sql: string) => Promise<void> | void }) =>
    new D1ReportIndexStoreV3({
      supportsTransactions: false,
      exec: async (sql) => {
        sqlite.exec(sql);
      },
      run: async (sql, params = []) => {
        await hooks.beforeRun?.(sql);
        const res = sqlite.prepare(sql).run(...(params as (string | number | null | Uint8Array)[]));
        return { changes: Number(res.changes ?? 0) };
      },
      all: async <T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []) =>
        sqlite.prepare(sql).all(...(params as (string | number | null | Uint8Array)[])) as T[],
      first: async <T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []) =>
        (sqlite.prepare(sql).get(...(params as (string | number | null | Uint8Array)[])) as T | undefined) ?? null
    });

  try {
    const cleanStore = makeD1Store({});
    await cleanStore.init();
    await cleanStore.indexReport(corrected, { r2Key: reportBlobKeyV3(corrected.reportId), visibility: "corpus" });
    const fullCounts = indexRowCounts(sqlite, corrected.reportId);
    assert.ok(fullCounts.reports === 1 && fullCounts.report_entities > 0 && fullCounts.report_beacons > 0);

    // Scenario A: Writer 1 finishes child rows and pauses right before committing
    // report_digest; Writer 2 overwrites the parent with its own pending token,
    // wipes report_entities, and fails. Writer 1 must NOT stamp the canonical digest.
    sqlite.prepare(`DELETE FROM report_entities WHERE report_id = ?`).run(corrected.reportId);
    sqlite.prepare(`UPDATE reports SET report_digest = ? WHERE report_id = ?`).run("0".repeat(64), corrected.reportId);

    let signalWriter1AtCommit!: () => void;
    const writer1AtCommit = new Promise<void>((resolve) => {
      signalWriter1AtCommit = resolve;
    });
    let releaseWriter1Commit!: () => void;
    const allowWriter1Commit = new Promise<void>((resolve) => {
      releaseWriter1Commit = resolve;
    });

    const writer1 = makeD1Store({
      beforeRun: async (sql) => {
        if (sql.startsWith("UPDATE reports SET report_digest = ?")) {
          signalWriter1AtCommit();
          await allowWriter1Commit;
        }
      }
    });
    const writer2 = makeD1Store({
      beforeRun: (sql) => {
        if (sql.includes("INTO report_entities")) {
          throw new Error("writer2 failed after deleting entities");
        }
      }
    });

    const writer1Promise = hydrateV3SeedCorpus(writer1, seedDir);
    await writer1AtCommit;
    const writer2Result = await hydrateV3SeedCorpus(writer2, seedDir);
    assert.deepEqual(writer2Result, { hydrated: 0, skipped: 0, rejected: 1 });
    assert.equal(indexRowCounts(sqlite, corrected.reportId).report_entities, 0);

    releaseWriter1Commit();
    const writer1Result = await writer1Promise;
    assert.deepEqual(writer1Result, { hydrated: 0, skipped: 0, rejected: 1 });
    assert.notEqual(
      (await cleanStore.getReportMeta(corrected.reportId))?.reportDigest,
      reportV3Digest(corrected),
      "writer1 must not stamp canonical digest onto writer2's wiped row"
    );

    // Public reads stay clean (no empty/pending row exposed) before retry.
    const checkNow = "2026-12-10T00:00:00.000Z";
    assert.deepEqual((await cleanStore.queryCorpus({ visibility: "all-public" }, checkNow)).items, []);
    assert.deepEqual(await cleanStore.getSiteHistory(corrected.canonicalDomain, 25, checkNow), []);

    // Healthy retry restores the full index and commits the canonical digest.
    const retry = await hydrateV3SeedCorpus(cleanStore, seedDir);
    assert.deepEqual(retry, { hydrated: 1, skipped: 0, rejected: 0 });
    assert.deepEqual(indexRowCounts(sqlite, corrected.reportId), fullCounts);
    assert.equal((await cleanStore.getReportMeta(corrected.reportId))?.reportDigest, reportV3Digest(corrected));
    assert.equal((await cleanStore.queryCorpus({ visibility: "all-public" }, checkNow)).items.length, 1);

    // Scenario B (reverse interleaving): Writer A pauses before DELETE FROM report_entities,
    // Writer B finishes completely and commits canonical digest, then Writer A resumes.
    // Writer A's fenced DELETE must wipe zero of Writer B's committed entity rows.
    sqlite.prepare(`DELETE FROM report_entities WHERE report_id = ?`).run(corrected.reportId);
    sqlite.prepare(`UPDATE reports SET report_digest = ? WHERE report_id = ?`).run("2".repeat(64), corrected.reportId);

    let signalWriterABeforeDelete!: () => void;
    const writerABeforeDelete = new Promise<void>((resolve) => {
      signalWriterABeforeDelete = resolve;
    });
    let releaseWriterADelete!: () => void;
    const allowWriterADelete = new Promise<void>((resolve) => {
      releaseWriterADelete = resolve;
    });

    const writerA = makeD1Store({
      beforeRun: async (sql) => {
        if (sql.startsWith("DELETE FROM report_entities")) {
          signalWriterABeforeDelete();
          await allowWriterADelete;
        }
      }
    });
    const writerAPromise = hydrateV3SeedCorpus(writerA, seedDir);
    await writerABeforeDelete;
    const writerBResult = await hydrateV3SeedCorpus(cleanStore, seedDir);
    assert.deepEqual(writerBResult, { hydrated: 1, skipped: 0, rejected: 0 });
    releaseWriterADelete();
    const writerAResult = await writerAPromise;
    assert.deepEqual(writerAResult, { hydrated: 0, skipped: 0, rejected: 1 });
    assert.deepEqual(indexRowCounts(sqlite, corrected.reportId), fullCounts);
    assert.equal((await cleanStore.getReportMeta(corrected.reportId))?.reportDigest, reportV3Digest(corrected));
  } finally {
    sqlite.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("hydrateV3SeedCorpus updates an already-expired corpus row in place without clearing its expiry or making it readable", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-expired-corpus-"));
  const seedDir = path.join(dir, "seed");
  const primaryDir = path.join(dir, "primary");
  await mkdir(path.join(seedDir, "reports"), { recursive: true });

  const token = "Zx9Yq8Wp7Vo6Un5Tm4Sl3Rk2Qj1Pi0Oh";
  const oldReport = makeReport({
    reportId: "20261204-77777777777777777777777777777777",
    canonicalDomain: "expired-corpus.example",
    scannedAt: "2026-12-04T15:00:00.000Z"
  });
  setPrimaryAndBeaconRequests(oldReport, {
    id: 1,
    phase: "passive-load",
    url: `https://fonts.gstatic.com/s/roboto/v48/${token}.woff2`,
    domain: "fonts.gstatic.com",
    registrableDomain: "gstatic.com",
    method: "GET",
    resourceType: "font",
    status: 200,
    thirdParty: true,
    protocol: "h2",
    encodedBytes: 12_000,
    startedAtMs: 120,
    durationMs: 40,
    redirectChain: [],
    requestHeaders: {},
    responseHeaders: {},
    entity: {
      entity: "Google Fonts / Static",
      parentOrg: "Alphabet",
      category: "cdn-infra",
      region: "US",
      confidence: "curated",
      matchedDomain: "gstatic.com"
    },
    shields: {
      matched: false,
      shouldBlockStandard: false,
      shouldBlockAggressive: false,
      blocked: false,
      rule: null,
      list: null,
      exception: null,
      redirect: null,
      rewrittenUrl: null,
      important: false
    },
    initiator: { type: "other" }
  });
  const { report: corrected, serialized } = serializePublicSeedReportV3(oldReport);
  await writeFile(path.join(seedDir, "reports", `${corrected.reportId}.json`), serialized, "utf8");
  await writeFile(
    path.join(seedDir, "manifest.json"),
    JSON.stringify({
      schemaVersion: 1,
      generatedAt: "2026-12-04T15:10:00.000Z",
      reports: [
        {
          reportId: corrected.reportId,
          canonicalDomain: corrected.canonicalDomain,
          scannedAt: corrected.scannedAt,
          file: `reports/${corrected.reportId}.json`,
          sha256: createHash("sha256").update(serialized, "utf8").digest("hex"),
          bytes: Buffer.byteLength(serialized, "utf8")
        }
      ]
    }),
    "utf8"
  );

  const primary = createFsBlobStoreV3(primaryDir);
  await primary.putJson(reportBlobKeyV3(corrected.reportId), JSON.stringify(oldReport));
  const oldV4PdfKey = pdfBlobKeyV3(corrected.reportId, undefined, "v4");
  await primary.putBinary(oldV4PdfKey, new Uint8Array(Buffer.from("%PDF-1.7\nOLD_EXPIRED_V4\n")), "application/pdf");

  const runSql: string[] = [];
  const { sqlite, store } = hookedSqliteIndex({
    supportsTransactions: false,
    run: (sql) => {
      runSql.push(sql);
    }
  });
  try {
    await store.init();
    const pastExpiry = "2026-12-05T00:00:00.000Z";
    await store.indexReport(corrected, {
      r2Key: reportBlobKeyV3(corrected.reportId),
      visibility: "corpus",
      expiresAt: pastExpiry
    });
    const fullCounts = indexRowCounts(sqlite, corrected.reportId);
    sqlite.prepare(`UPDATE reports SET report_digest = ? WHERE report_id = ?`).run("a".repeat(64), corrected.reportId);

    // 1. Consistent expired corpus row: updates only report_digest (no child-table deletes) and preserves expiresAt.
    runSql.length = 0;
    const pass1 = await hydrateV3SeedCorpus(store, seedDir, primary);
    assert.deepEqual(pass1, { hydrated: 1, skipped: 0, rejected: 0 });
    assert.equal(
      runSql.some((sql) => sql.startsWith("DELETE FROM report_entities") || sql.startsWith("DELETE FROM report_beacons")),
      false,
      "consistent corpus digest upgrade must not delete child rows"
    );
    const meta1 = await store.getReportMeta(corrected.reportId);
    assert.equal(meta1?.visibility, "corpus");
    assert.equal(meta1?.reportDigest, reportV3Digest(corrected));
    assert.equal(meta1?.expiresAt, pastExpiry, "digest-only upgrade must preserve explicit corpus expiry");
    assert.equal(await primary.getJson(reportBlobKeyV3(corrected.reportId)), serialized);
    assert.equal(await primary.getBinary(oldV4PdfKey), null);

    // Must remain unreadable after expiry across loadServableReportV3 and public index queries.
    const nowAfterExpiryIso = "2026-12-10T00:00:00.000Z";
    const nowAfterExpiryMs = Date.parse(nowAfterExpiryIso);
    const layered = createLayeredBlobStoreV3(primary, createReadOnlySeedBlobStoreV3(seedDir));
    assert.equal(
      await loadServableReportV3({ blobStore: layered, reportIndex: store, seedDir }, corrected.reportId, nowAfterExpiryMs),
      null
    );
    assert.deepEqual((await store.queryCorpus({ visibility: "all-public" }, nowAfterExpiryIso)).items, []);
    assert.deepEqual(await store.getSiteHistory(corrected.canonicalDomain, 25, nowAfterExpiryIso), []);

    // 2. Inconsistent expired corpus row (missing entities): full repair restores child rows AND preserves expiresAt.
    sqlite.prepare(`DELETE FROM report_entities WHERE report_id = ?`).run(corrected.reportId);
    const pass2 = await hydrateV3SeedCorpus(store, seedDir, primary);
    assert.deepEqual(pass2, { hydrated: 1, skipped: 0, rejected: 0 });
    assert.deepEqual(indexRowCounts(sqlite, corrected.reportId), fullCounts);
    const meta2 = await store.getReportMeta(corrected.reportId);
    assert.equal(meta2?.reportDigest, reportV3Digest(corrected));
    assert.equal(meta2?.expiresAt, pastExpiry, "full repair must preserve explicit corpus expiry");
    assert.equal(
      await loadServableReportV3({ blobStore: layered, reportIndex: store, seedDir }, corrected.reportId, nowAfterExpiryMs),
      null
    );

    // 3. Subsequent healthy pass is a no-op.
    assert.deepEqual(await hydrateV3SeedCorpus(store, seedDir, primary), { hydrated: 0, skipped: 1, rejected: 0 });
  } finally {
    sqlite.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("loadServableReportV3 serves the verified corrected seed when primary-store rewrite fails, while keeping expiry and non-corpus rules", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-primary-write-fail-"));
  const seedDir = path.join(dir, "seed");
  const primaryDir = path.join(dir, "primary");
  await mkdir(path.join(seedDir, "reports"), { recursive: true });

  const token = "Zx9Yq8Wp7Vo6Un5Tm4Sl3Rk2Qj1Pi0Oh";
  const corpusOld = makeReport({
    reportId: "20261204-d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4",
    canonicalDomain: "primary-fail.example",
    scannedAt: "2026-12-04T15:00:00.000Z"
  });
  setPrimaryAndBeaconRequests(corpusOld, {
    id: 1,
    phase: "passive-load",
    url: `https://tracker.example/activityi;dc_pre=${token}`,
    domain: "tracker.example",
    registrableDomain: "tracker.example",
    method: "GET",
    resourceType: "image",
    status: 200,
    thirdParty: true,
    protocol: "h2",
    encodedBytes: 120,
    startedAtMs: 50,
    durationMs: 10,
    redirectChain: [],
    requestHeaders: {},
    responseHeaders: {},
    entity: null,
    shields: {
      matched: false,
      shouldBlockStandard: false,
      shouldBlockAggressive: false,
      blocked: false,
      rule: null,
      list: null,
      exception: null,
      redirect: null,
      rewrittenUrl: null,
      important: false
    },
    initiator: { type: "other" }
  });
  const { report: corpusCorrected, serialized: corpusSeedJson } = serializePublicSeedReportV3(corpusOld);

  const unlistedSeedRaw = makeReport({
    reportId: "20261204-e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5",
    canonicalDomain: "unlisted-same-id.example",
    scannedAt: "2026-12-04T15:05:00.000Z"
  });
  const { report: unlistedSeed, serialized: unlistedSeedJson } = serializePublicSeedReportV3(unlistedSeedRaw);

  await writeFile(path.join(seedDir, "reports", `${corpusCorrected.reportId}.json`), corpusSeedJson, "utf8");
  await writeFile(path.join(seedDir, "reports", `${unlistedSeed.reportId}.json`), unlistedSeedJson, "utf8");
  await writeFile(
    path.join(seedDir, "manifest.json"),
    JSON.stringify({
      schemaVersion: 1,
      generatedAt: "2026-12-04T15:10:00.000Z",
      reports: [
        {
          reportId: corpusCorrected.reportId,
          canonicalDomain: corpusCorrected.canonicalDomain,
          scannedAt: corpusCorrected.scannedAt,
          file: `reports/${corpusCorrected.reportId}.json`,
          sha256: createHash("sha256").update(corpusSeedJson, "utf8").digest("hex"),
          bytes: Buffer.byteLength(corpusSeedJson, "utf8")
        },
        {
          reportId: unlistedSeed.reportId,
          canonicalDomain: unlistedSeed.canonicalDomain,
          scannedAt: unlistedSeed.scannedAt,
          file: `reports/${unlistedSeed.reportId}.json`,
          sha256: createHash("sha256").update(unlistedSeedJson, "utf8").digest("hex"),
          bytes: Buffer.byteLength(unlistedSeedJson, "utf8")
        }
      ]
    }),
    "utf8"
  );

  const primary = createFsBlobStoreV3(primaryDir);
  await primary.putJson(reportBlobKeyV3(corpusCorrected.reportId), JSON.stringify(corpusOld));
  const unlistedPrimary = { ...unlistedSeed, finalUrl: "https://unlisted-same-id.example/private-copy" };
  await primary.putJson(reportBlobKeyV3(unlistedSeed.reportId), JSON.stringify(unlistedPrimary));

  const { sqlite, store } = hookedSqliteIndex({});
  try {
    await store.init();
    await store.indexReport(corpusCorrected, {
      r2Key: reportBlobKeyV3(corpusCorrected.reportId),
      visibility: "corpus"
    });
    sqlite.prepare(`UPDATE reports SET report_digest = ? WHERE report_id = ?`).run("0".repeat(64), corpusCorrected.reportId);

    const unlistedExpiry = "2026-12-15T00:00:00.000Z";
    await store.indexReport(unlistedPrimary, {
      r2Key: reportBlobKeyV3(unlistedSeed.reportId),
      visibility: "unlisted",
      expiresAt: unlistedExpiry
    });

    // Simulate primary-store rewrite failure during hydration: startup proceeds with stale primary JSON on disk.
    const failingPrimary = {
      getJson: (key: string) => primary.getJson(key),
      putJson: async () => {
        throw new Error("simulated primary R2 write failure");
      },
      delete: (key: string) => primary.delete(key)
    };
    const hydration = await hydrateV3SeedCorpus(store, seedDir, failingPrimary);
    assert.deepEqual(hydration, { hydrated: 0, skipped: 1, rejected: 1 });
    assert.ok(
      (await primary.getJson(reportBlobKeyV3(corpusCorrected.reportId)))?.includes(token),
      "stale primary JSON must still sit in primary storage after the failed rewrite"
    );

    const layered = createLayeredBlobStoreV3(primary, createReadOnlySeedBlobStoreV3(seedDir));
    const ctx = { blobStore: layered, reportIndex: store, seedDir };
    const nowLive = Date.parse("2026-12-10T00:00:00.000Z");

    // 1. Live corpus read serves the manifest-verified corrected seed rather than stale primary JSON.
    const servedCorpus = await loadServableReportV3(ctx, corpusCorrected.reportId, nowLive);
    assert.ok(servedCorpus);
    assert.equal(servedCorpus.visibility, "corpus");
    assert.equal(servedCorpus.report.leadArm.network[0].url, "https://tracker.example/[redacted-token]");

    // 2. Expired corpus row is still withheld even when a verified seed file exists.
    sqlite
      .prepare(`UPDATE reports SET expires_at = ? WHERE report_id = ?`)
      .run("2026-12-09T00:00:00.000Z", corpusCorrected.reportId);
    assert.equal(await loadServableReportV3(ctx, corpusCorrected.reportId, nowLive), null);

    // 3. Same-ID non-corpus row keeps its primary copy while live and stops serving once expired.
    const servedUnlisted = await loadServableReportV3(ctx, unlistedSeed.reportId, nowLive);
    assert.ok(servedUnlisted);
    assert.equal(servedUnlisted.visibility, "unlisted");
    assert.equal(servedUnlisted.report.finalUrl, "https://unlisted-same-id.example/private-copy");
    assert.equal(
      await loadServableReportV3(ctx, unlistedSeed.reportId, Date.parse("2026-12-16T00:00:00.000Z")),
      null
    );
  } finally {
    sqlite.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("hydrateV3SeedCorpus fast-skips current manifest rows without disk or primary reads", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-manifest-fast-skip-"));
  const seedDir = path.join(dir, "seed");
  const primaryDir = path.join(dir, "primary");
  await mkdir(path.join(seedDir, "reports"), { recursive: true });

  const { report, serialized } = serializePublicSeedReportV3(
    makeReport({
      reportId: "20261204-f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6",
      canonicalDomain: "fast-skip.example",
      scannedAt: "2026-12-04T15:00:00.000Z"
    })
  );
  const reportFile = path.join(seedDir, "reports", `${report.reportId}.json`);
  await writeFile(reportFile, serialized, "utf8");

  const { sqlite, store } = hookedSqliteIndex({ supportsTransactions: false });
  const rawPrimary = createFsBlobStoreV3(primaryDir);
  let primaryGetCalls = 0;
  const trackedPrimary = {
    getJson: async (key: string) => {
      primaryGetCalls += 1;
      return rawPrimary.getJson(key);
    },
    putJson: (key: string, body: string) => rawPrimary.putJson(key, body),
    delete: (key: string) => rawPrimary.delete(key)
  };

  try {
    await store.init();
    const expectedCounts = store.expectedChildRowCounts(report);
    const expectedDigest = reportV3Digest(report);
    await writeFile(
      path.join(seedDir, "manifest.json"),
      JSON.stringify({
        schemaVersion: 1,
        generatedAt: "2026-12-04T15:10:00.000Z",
        reports: [
          {
            reportId: report.reportId,
            canonicalDomain: report.canonicalDomain,
            scannedAt: report.scannedAt,
            file: `reports/${report.reportId}.json`,
            sha256: createHash("sha256").update(serialized, "utf8").digest("hex"),
            bytes: Buffer.byteLength(serialized, "utf8"),
            reportDigest: expectedDigest,
            entityCount: expectedCounts.entityCount,
            beaconCount: expectedCounts.beaconCount
          }
        ]
      }),
      "utf8"
    );

    // Cold boot hydrates normally.
    assert.deepEqual(await hydrateV3SeedCorpus(store, seedDir, trackedPrimary), {
      hydrated: 1,
      skipped: 0,
      rejected: 0
    });

    // Warm boot fast-skips before reading either the report JSON file or primary storage.
    await rm(reportFile, { force: true });
    primaryGetCalls = 0;
    assert.deepEqual(await hydrateV3SeedCorpus(store, seedDir, trackedPrimary), {
      hydrated: 0,
      skipped: 1,
      rejected: 0
    });
    assert.equal(primaryGetCalls, 0, "warm fast-skip must not touch primary storage");

    // Once the index digest drifts, fast-skip does not trigger and the missing file is rejected.
    sqlite.prepare(`UPDATE reports SET report_digest = ? WHERE report_id = ?`).run("0".repeat(64), report.reportId);
    assert.deepEqual(await hydrateV3SeedCorpus(store, seedDir, trackedPrimary), {
      hydrated: 0,
      skipped: 0,
      rejected: 1
    });

    // Restoring the file repairs the drifted row.
    await writeFile(reportFile, serialized, "utf8");
    assert.deepEqual(await hydrateV3SeedCorpus(store, seedDir, trackedPrimary), {
      hydrated: 1,
      skipped: 0,
      rejected: 0
    });
  } finally {
    sqlite.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("concurrent D1 hydration instances do not fall through to indexReport when a peer already upgraded the digest", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-upgrade-race-"));
  const seedDir = path.join(dir, "seed");
  await mkdir(path.join(seedDir, "reports"), { recursive: true });

  const { report, serialized } = serializePublicSeedReportV3(
    makeReport({
      reportId: "20261204-f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7",
      canonicalDomain: "upgrade-race.example",
      scannedAt: "2026-12-04T15:00:00.000Z"
    })
  );
  await writeFile(path.join(seedDir, "reports", `${report.reportId}.json`), serialized, "utf8");
  await writeFile(
    path.join(seedDir, "manifest.json"),
    JSON.stringify({
      schemaVersion: 1,
      generatedAt: "2026-12-04T15:10:00.000Z",
      reports: [
        {
          reportId: report.reportId,
          canonicalDomain: report.canonicalDomain,
          scannedAt: report.scannedAt,
          file: `reports/${report.reportId}.json`,
          sha256: createHash("sha256").update(serialized, "utf8").digest("hex"),
          bytes: Buffer.byteLength(serialized, "utf8")
        }
      ]
    }),
    "utf8"
  );

  const sqlite = new DatabaseSync(":memory:");
  const runSqlPeer: string[] = [];
  const makeD1Store = (hooks: { onSelect?: (sql: string) => void | Promise<void>; onRun?: (sql: string) => void | Promise<void> }) =>
    new D1ReportIndexStoreV3({
      supportsTransactions: false,
      exec: async (sql) => {
        sqlite.exec(sql);
      },
      all: async <T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []): Promise<T[]> => {
        await hooks.onSelect?.(sql);
        return sqlite.prepare(sql).all(...(params as (string | number | null | Uint8Array)[])) as T[];
      },
      first: async <T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []): Promise<T | null> => {
        await hooks.onSelect?.(sql);
        return (sqlite.prepare(sql).get(...(params as (string | number | null | Uint8Array)[])) as T | undefined) ?? null;
      },
      run: async (sql: string, params: readonly unknown[] = []): Promise<{ changes: number }> => {
        await hooks.onRun?.(sql);
        const res = sqlite.prepare(sql).run(...(params as (string | number | null | Uint8Array)[]));
        return { changes: Number(res.changes ?? 0) };
      }
    });

  try {
    const cleanStore = makeD1Store({});
    await cleanStore.init();
    await cleanStore.indexReport(report, { r2Key: reportBlobKeyV3(report.reportId), visibility: "corpus" });
    const oldDigest = "1".repeat(64);
    sqlite.prepare(`UPDATE reports SET report_digest = ? WHERE report_id = ?`).run(oldDigest, report.reportId);

    // Case 1: Peer B snapshots oldDigest, Peer A upgrades before Peer B's SELECT in updateCorpusDigestIfConsistent.
    let signalBReady!: () => void;
    const bReady = new Promise<void>((resolve) => {
      signalBReady = resolve;
    });
    let releaseB!: () => void;
    const allowB = new Promise<void>((resolve) => {
      releaseB = resolve;
    });
    let pausedOnce = false;
    const peerB = makeD1Store({
      onSelect: async (sql) => {
        if (!pausedOnce && sql.startsWith("SELECT * FROM reports WHERE report_id = ?")) {
          pausedOnce = true;
          signalBReady();
          await allowB;
        }
      },
      onRun: (sql) => {
        runSqlPeer.push(sql);
      }
    });

    const peerBPromise = hydrateV3SeedCorpus(peerB, seedDir);
    await bReady;
    // Peer A upgrades first.
    assert.deepEqual(await hydrateV3SeedCorpus(cleanStore, seedDir), { hydrated: 1, skipped: 0, rejected: 0 });
    releaseB();
    assert.deepEqual(await peerBPromise, { hydrated: 1, skipped: 0, rejected: 0 });
    assert.equal(
      runSqlPeer.some((sql) => sql.startsWith("INSERT OR REPLACE INTO reports") || sql.startsWith("DELETE FROM report_entities")),
      false,
      "peer with stale snapshot must not run indexReport after digest already converged"
    );

    // Case 2: Peer C passes SELECT seeing oldDigest, then Peer A upgrades right before Peer C's UPDATE.
    sqlite.prepare(`UPDATE reports SET report_digest = ? WHERE report_id = ?`).run(oldDigest, report.reportId);
    runSqlPeer.length = 0;
    let signalCBeforeUpdate!: () => void;
    const cBeforeUpdate = new Promise<void>((resolve) => {
      signalCBeforeUpdate = resolve;
    });
    let releaseCUpdate!: () => void;
    const allowCUpdate = new Promise<void>((resolve) => {
      releaseCUpdate = resolve;
    });
    let pausedUpdateOnce = false;
    const peerC = makeD1Store({
      onRun: async (sql) => {
        runSqlPeer.push(sql);
        if (!pausedUpdateOnce && sql.startsWith("UPDATE reports SET report_digest = ?")) {
          pausedUpdateOnce = true;
          signalCBeforeUpdate();
          await allowCUpdate;
        }
      }
    });

    const peerCPromise = hydrateV3SeedCorpus(peerC, seedDir);
    await cBeforeUpdate;
    assert.deepEqual(await hydrateV3SeedCorpus(cleanStore, seedDir), { hydrated: 1, skipped: 0, rejected: 0 });
    releaseCUpdate();
    assert.deepEqual(await peerCPromise, { hydrated: 1, skipped: 0, rejected: 0 });
    assert.equal(
      runSqlPeer.some((sql) => sql.startsWith("INSERT OR REPLACE INTO reports") || sql.startsWith("DELETE FROM report_entities")),
      false,
      "peer losing CAS to already-converged digest must not fall through to indexReport"
    );
    assert.equal((await cleanStore.getReportMeta(report.reportId))?.reportDigest, reportV3Digest(report));
  } finally {
    sqlite.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("hydrateV3SeedCorpus retires superseded unbacked seed rows while preserving R2-backed corpus and non-corpus rows", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-corpus-retire-"));
  const seedDir = path.join(dir, "seed");
  const primaryDir = path.join(dir, "primary");
  await mkdir(path.join(seedDir, "reports"), { recursive: true });

  const oldSeed = serializePublicSeedReportV3(
    makeReport({
      reportId: "20261204-c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1",
      canonicalDomain: "retire-domain.example",
      scannedAt: "2026-12-04T15:00:00.000Z"
    })
  );
  const newSeed = serializePublicSeedReportV3(
    makeReport({
      reportId: "20261207-c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2",
      canonicalDomain: "retire-domain.example",
      scannedAt: "2026-12-07T15:00:00.000Z"
    })
  );
  const backedCorpus = serializePublicSeedReportV3(
    makeReport({
      reportId: "20261204-c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3",
      canonicalDomain: "r2-backed-corpus.example",
      scannedAt: "2026-12-04T16:00:00.000Z"
    })
  );
  const publicLive = serializePublicSeedReportV3(
    makeReport({
      reportId: "20261208-c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4",
      canonicalDomain: "public-live.example",
      scannedAt: "2026-12-08T15:00:00.000Z"
    })
  );

  const primary = createFsBlobStoreV3(primaryDir);
  const { sqlite, store } = hookedSqliteIndex({ supportsTransactions: false });

  try {
    await store.init();
    // Seed 1: oldSeed hydrated from seed files only (no JSON blob in primary), plus cached PDF.
    await writeFile(path.join(seedDir, "reports", `${oldSeed.report.reportId}.json`), oldSeed.serialized, "utf8");
    const oldCounts = store.expectedChildRowCounts(oldSeed.report);
    await writeFile(
      path.join(seedDir, "manifest.json"),
      JSON.stringify({
        schemaVersion: 1,
        generatedAt: "2026-12-04T15:10:00.000Z",
        reports: [
          {
            reportId: oldSeed.report.reportId,
            canonicalDomain: oldSeed.report.canonicalDomain,
            scannedAt: oldSeed.report.scannedAt,
            file: `reports/${oldSeed.report.reportId}.json`,
            sha256: createHash("sha256").update(oldSeed.serialized, "utf8").digest("hex"),
            bytes: Buffer.byteLength(oldSeed.serialized, "utf8"),
            reportDigest: reportV3Digest(oldSeed.report),
            entityCount: oldCounts.entityCount,
            beaconCount: oldCounts.beaconCount
          }
        ]
      }),
      "utf8"
    );
    assert.deepEqual(await hydrateV3SeedCorpus(store, seedDir, primary), { hydrated: 1, skipped: 0, rejected: 0 });
    await primary.putBinary(pdfBlobKeyV3(oldSeed.report.reportId), new Uint8Array(Buffer.from("%PDF-1.7\nOLD\n")), "application/pdf");

    // Also store a live R2-backed non-seed corpus row and a live public scan row.
    await primary.putJson(reportBlobKeyV3(backedCorpus.report.reportId), backedCorpus.serialized);
    await store.indexReport(backedCorpus.report, { r2Key: reportBlobKeyV3(backedCorpus.report.reportId), visibility: "corpus" });
    await primary.putJson(reportBlobKeyV3(publicLive.report.reportId), publicLive.serialized);
    await store.indexReport(publicLive.report, {
      r2Key: reportBlobKeyV3(publicLive.report.reportId),
      visibility: "public",
      expiresAt: "2026-12-20T00:00:00.000Z"
    });

    // Seed 2 replaces oldSeed with newSeed.
    await rm(path.join(seedDir, "reports", `${oldSeed.report.reportId}.json`), { force: true });
    await writeFile(path.join(seedDir, "reports", `${newSeed.report.reportId}.json`), newSeed.serialized, "utf8");
    const newCounts = store.expectedChildRowCounts(newSeed.report);
    await writeFile(
      path.join(seedDir, "manifest.json"),
      JSON.stringify({
        schemaVersion: 1,
        generatedAt: "2026-12-07T15:10:00.000Z",
        reports: [
          {
            reportId: newSeed.report.reportId,
            canonicalDomain: newSeed.report.canonicalDomain,
            scannedAt: newSeed.report.scannedAt,
            file: `reports/${newSeed.report.reportId}.json`,
            sha256: createHash("sha256").update(newSeed.serialized, "utf8").digest("hex"),
            bytes: Buffer.byteLength(newSeed.serialized, "utf8"),
            reportDigest: reportV3Digest(newSeed.report),
            entityCount: newCounts.entityCount,
            beaconCount: newCounts.beaconCount
          }
        ]
      }),
      "utf8"
    );

    // Fail-closed check: a primary read outage must NOT delete oldSeed prematurely.
    const failingPrimary = {
      getJson: async () => {
        throw new Error("transient R2 outage");
      },
      putJson: (key: string, body: string) => primary.putJson(key, body),
      delete: (key: string) => primary.delete(key)
    };
    await hydrateV3SeedCorpus(store, seedDir, failingPrimary);
    assert.ok(await store.getReportMeta(oldSeed.report.reportId), "transient storage errors must leave rows intact");

    // Healthy hydration retires the unbacked superseded seed row + cached PDF, keeping backedCorpus and publicLive.
    const res = await hydrateV3SeedCorpus(store, seedDir, primary);
    assert.deepEqual(res, { hydrated: 1, skipped: 0, rejected: 0 });
    assert.equal(await store.getReportMeta(oldSeed.report.reportId), null, "superseded unbacked seed must be retired");
    assert.equal(await primary.getBinary(pdfBlobKeyV3(oldSeed.report.reportId)), null, "retired seed PDF cache must be evicted");
    assert.deepEqual(indexRowCounts(sqlite, oldSeed.report.reportId), { reports: 0, report_entities: 0, report_beacons: 0 });

    assert.ok(await store.getReportMeta(newSeed.report.reportId), "new seed must be indexed");
    assert.ok(await store.getReportMeta(backedCorpus.report.reportId), "R2-backed non-seed corpus row must survive");
    assert.ok(await store.getReportMeta(publicLive.report.reportId), "public live row must survive");

    const stats = await store.getCorpusOverviewStats("2026-12-10T00:00:00.000Z");
    assert.equal(stats.totalReports, 3, "totalReports must exclude retired seed rows");
    const history = await store.getSiteHistory("retire-domain.example", 25, "2026-12-10T00:00:00.000Z");
    assert.deepEqual(history.map((h) => h.reportId), [newSeed.report.reportId]);
  } finally {
    sqlite.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("overlapping deployments starting older and newer seed bundles in either order keep the promoted manifest", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-rolling-deploy-"));
  const oldSeedDir = path.join(dir, "seed-old");
  const newSeedDir = path.join(dir, "seed-new");
  const primaryDir = path.join(dir, "primary");
  await mkdir(path.join(oldSeedDir, "reports"), { recursive: true });
  await mkdir(path.join(newSeedDir, "reports"), { recursive: true });

  const oldSeed = serializePublicSeedReportV3(
    makeReport({
      reportId: "20261204-a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1",
      canonicalDomain: "rolling.example",
      scannedAt: "2026-12-04T15:00:00.000Z"
    })
  );
  const newSeed = serializePublicSeedReportV3(
    makeReport({
      reportId: "20261207-b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2",
      canonicalDomain: "rolling.example",
      scannedAt: "2026-12-07T15:00:00.000Z"
    })
  );

  await writeFile(path.join(oldSeedDir, "reports", `${oldSeed.report.reportId}.json`), oldSeed.serialized, "utf8");
  await writeFile(path.join(newSeedDir, "reports", `${newSeed.report.reportId}.json`), newSeed.serialized, "utf8");

  const primary1 = createFsBlobStoreV3(path.join(primaryDir, "order1"));
  const primary2 = createFsBlobStoreV3(path.join(primaryDir, "order2"));
  const primary3 = createFsBlobStoreV3(path.join(primaryDir, "order3"));
  const writeBundleManifest = async (
    targetDir: string,
    generatedAt: string,
    item: typeof oldSeed,
    store: D1ReportIndexStoreV3
  ) => {
    const counts = store.expectedChildRowCounts(item.report);
    await writeFile(
      path.join(targetDir, "manifest.json"),
      JSON.stringify({
        schemaVersion: 1,
        generatedAt,
        reports: [
          {
            reportId: item.report.reportId,
            canonicalDomain: item.report.canonicalDomain,
            scannedAt: item.report.scannedAt,
            file: `reports/${item.report.reportId}.json`,
            sha256: createHash("sha256").update(item.serialized, "utf8").digest("hex"),
            bytes: Buffer.byteLength(item.serialized, "utf8"),
            reportDigest: reportV3Digest(item.report),
            entityCount: counts.entityCount,
            beaconCount: counts.beaconCount
          }
        ]
      }),
      "utf8"
    );
  };

  // Order 1: newer bundle starts first, then older bundle starts against the same shared index.
  const order1 = hookedSqliteIndex({ supportsTransactions: false });
  // Order 2: older bundle starts first, newer bundle promotes, then older bundle boots again.
  const order2 = hookedSqliteIndex({ supportsTransactions: false });
  // Order 3: pre-watermark index holds newer blobless corpus row, then older bundle boots.
  const order3 = hookedSqliteIndex({ supportsTransactions: false });

  try {
    await order1.store.init();
    await order2.store.init();
    await order3.store.init();
    await writeBundleManifest(oldSeedDir, "2026-12-04T15:10:00.000Z", oldSeed, order1.store);
    await writeBundleManifest(newSeedDir, "2026-12-07T15:10:00.000Z", newSeed, order1.store);

    assert.deepEqual(await hydrateV3SeedCorpus(order1.store, newSeedDir, primary1), { hydrated: 1, skipped: 0, rejected: 0 });
    assert.deepEqual(await hydrateV3SeedCorpus(order1.store, oldSeedDir, primary1), { hydrated: 0, skipped: 1, rejected: 0 });
    assert.ok(await order1.store.getReportMeta(newSeed.report.reportId), "newer seed must survive older container boot");
    assert.equal(await order1.store.getReportMeta(oldSeed.report.reportId), null, "older container must not re-insert retired seed");

    assert.deepEqual(await hydrateV3SeedCorpus(order2.store, oldSeedDir, primary2), { hydrated: 1, skipped: 0, rejected: 0 });
    assert.deepEqual(await hydrateV3SeedCorpus(order2.store, newSeedDir, primary2), { hydrated: 1, skipped: 0, rejected: 0 });
    assert.equal(await order2.store.getReportMeta(oldSeed.report.reportId), null, "newer bundle must retire older seed");
    assert.deepEqual(await hydrateV3SeedCorpus(order2.store, oldSeedDir, primary2), { hydrated: 0, skipped: 1, rejected: 0 });
    assert.ok(await order2.store.getReportMeta(newSeed.report.reportId), "promoted seed must remain after trailing older boot");
    assert.equal(await order2.store.getReportMeta(oldSeed.report.reportId), null, "trailing older boot must not resurrect old seed");

    // Pre-watermark defense-in-depth: scannedAt newer than older manifest protects the row even without watermark.
    await order3.store.indexReport(newSeed.report, { r2Key: reportBlobKeyV3(newSeed.report.reportId), visibility: "corpus" });
    await hydrateV3SeedCorpus(order3.store, oldSeedDir, primary3);
    assert.ok(
      await order3.store.getReportMeta(newSeed.report.reportId),
      "older manifest must never delete a blobless corpus row scanned after that manifest"
    );
  } finally {
    order1.sqlite.close();
    order2.sqlite.close();
    order3.sqlite.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("loadServableReportV3 tolerates a report blob outage only when seed freshness can be verified", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-r2-503-seed-"));
  const seedDir = path.join(dir, "seed");
  await mkdir(path.join(seedDir, "reports"), { recursive: true });

  const seed = serializePublicSeedReportV3(
    makeReport({
      reportId: "20261204-50305030503050305030503050305030",
      canonicalDomain: "seed-resilient.example",
      scannedAt: "2026-12-04T15:00:00.000Z"
    })
  );
  const unlisted = makeReport({
    reportId: "20261209-50315031503150315031503150315031",
    canonicalDomain: "unlisted-r2.example",
    scannedAt: "2026-12-09T15:00:00.000Z"
  });
  await writeFile(path.join(seedDir, "reports", `${seed.report.reportId}.json`), seed.serialized, "utf8");
  await writeFile(
    path.join(seedDir, "manifest.json"),
    JSON.stringify({
      schemaVersion: 1,
      generatedAt: "2026-12-04T15:10:00.000Z",
      reports: [
        {
          reportId: seed.report.reportId,
          canonicalDomain: seed.report.canonicalDomain,
          scannedAt: seed.report.scannedAt,
          file: `reports/${seed.report.reportId}.json`,
          sha256: createHash("sha256").update(seed.serialized, "utf8").digest("hex"),
          bytes: Buffer.byteLength(seed.serialized, "utf8")
        }
      ]
    }),
    "utf8"
  );

  const { store, close } = await openNodeSqliteReportIndex(":memory:");
  try {
    await store.indexReport(seed.report, { r2Key: reportBlobKeyV3(seed.report.reportId), visibility: "corpus" });
    await store.indexReport(unlisted, {
      r2Key: reportBlobKeyV3(unlisted.reportId),
      visibility: "unlisted",
      expiresAt: "2026-12-20T00:00:00.000Z"
    });

    const failingPrimary: BlobStoreV3 = {
      putJson: async () => {
        throw new Error("R2 PUT failed with HTTP 503");
      },
      getJson: async (key) => {
        throw new Error(`R2 GET ${key} failed with HTTP 503`);
      },
      putBinary: async () => {
        throw new Error("R2 PUT failed with HTTP 503");
      },
      getBinary: async (key) => {
        throw new Error(`R2 GET ${key} failed with HTTP 503`);
      },
      delete: async () => {
        throw new Error("R2 DELETE failed with HTTP 503");
      }
    };
    const layered = createLayeredBlobStoreV3(failingPrimary, createReadOnlySeedBlobStoreV3(seedDir));
    const ctx = { blobStore: layered, reportIndex: store, seedDir };
    const nowMs = Date.parse("2026-12-10T00:00:00.000Z");

    await assert.rejects(loadServableReportV3(ctx, seed.report.reportId, nowMs), { status: 503 });

    // The same report remains readable if the metadata lookup succeeds and
    // confirms there is no replacement, even while report blobs return 503.
    const blobStore = createLayeredBlobStoreV3({
      ...failingPrimary,
      getJson: async (key) => key === SEED_MANIFEST_WATERMARK_BLOB_KEY_V3 ? null : failingPrimary.getJson(key)
    }, createReadOnlySeedBlobStoreV3(seedDir));
    const served = await loadServableReportV3({ ...ctx, blobStore }, seed.report.reportId, nowMs);
    assert.ok(served, "bundled corpus report must remain readable during a report blob outage");
    assert.equal(served.visibility, "corpus");
    assert.equal(served.report.reportId, seed.report.reportId);

    const html = renderReportV3PrintHtml(served.report);
    assert.match(html, /seed-resilient\.example/);

    // Non-seed unlisted report still fails closed on R2 503.
    await assert.rejects(loadServableReportV3(ctx, unlisted.reportId, nowMs), /HTTP 503/);
  } finally {
    close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("an explicitly expired bundled corpus report stays unreadable through pruning and subsequent cold hydration", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-expired-bundled-seed-"));
  const seedDir = path.join(dir, "seed");
  const primaryDir = path.join(dir, "primary");
  await mkdir(path.join(seedDir, "reports"), { recursive: true });

  const seed = serializePublicSeedReportV3(
    makeReport({
      reportId: "20261204-e9e9e9e9e9e9e9e9e9e9e9e9e9e9e9e9",
      canonicalDomain: "expired-seed.example",
      scannedAt: "2026-12-04T15:00:00.000Z"
    })
  );
  await writeFile(path.join(seedDir, "reports", `${seed.report.reportId}.json`), seed.serialized, "utf8");

  const primary = createFsBlobStoreV3(primaryDir);
  const { sqlite, store } = hookedSqliteIndex({ supportsTransactions: false });
  try {
    await store.init();
    const counts = store.expectedChildRowCounts(seed.report);
    await writeFile(
      path.join(seedDir, "manifest.json"),
      JSON.stringify({
        schemaVersion: 1,
        generatedAt: "2026-12-04T15:10:00.000Z",
        reports: [
          {
            reportId: seed.report.reportId,
            canonicalDomain: seed.report.canonicalDomain,
            scannedAt: seed.report.scannedAt,
            file: `reports/${seed.report.reportId}.json`,
            sha256: createHash("sha256").update(seed.serialized, "utf8").digest("hex"),
            bytes: Buffer.byteLength(seed.serialized, "utf8"),
            reportDigest: reportV3Digest(seed.report),
            entityCount: counts.entityCount,
            beaconCount: counts.beaconCount
          }
        ]
      }),
      "utf8"
    );

    const pastExpiry = "2026-12-05T00:00:00.000Z";
    const nowAfterIso = "2026-12-10T00:00:00.000Z";
    const nowAfterMs = Date.parse(nowAfterIso);
    await primary.putJson(reportBlobKeyV3(seed.report.reportId), seed.serialized);
    await store.indexReport(seed.report, {
      r2Key: reportBlobKeyV3(seed.report.reportId),
      visibility: "corpus",
      expiresAt: pastExpiry
    });

    const layered = createLayeredBlobStoreV3(primary, createReadOnlySeedBlobStoreV3(seedDir));
    const ctx = { blobStore: layered, reportIndex: store, seedDir };

    // 1. Unreadable before pruning.
    assert.equal(await loadServableReportV3(ctx, seed.report.reportId, nowAfterMs), null);

    // 2. Ordinary expiry cleanup prunes the row and blobs, and no-row fallback stays closed.
    assert.equal(await store.pruneExpiredReports(primary, nowAfterIso), 1);
    assert.equal(await store.getReportMeta(seed.report.reportId), null);
    assert.equal(await loadServableReportV3(ctx, seed.report.reportId, nowAfterMs), null);

    // 3. Subsequent cold hydration does not recreate the row with null expiry.
    assert.deepEqual(await hydrateV3SeedCorpus(store, seedDir, primary), { hydrated: 0, skipped: 1, rejected: 0 });
    assert.equal(await store.getReportMeta(seed.report.reportId), null);
    assert.equal(await loadServableReportV3(ctx, seed.report.reportId, nowAfterMs), null);
    assert.deepEqual((await store.queryCorpus({ visibility: "all-public" }, nowAfterIso)).items, []);
    assert.deepEqual(await store.getSiteHistory(seed.report.canonicalDomain, 25, nowAfterIso), []);
  } finally {
    sqlite.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("failed PDF deletion preserves durable retry state until a later prune pass removes every object", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-pdf-delete-retry-"));
  const { store, close } = await openNodeSqliteReportIndex(":memory:");
  try {
    const backing = createFsBlobStoreV3(dir);
    const expiring = makeReport({
      reportId: "20261110-f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1",
      canonicalDomain: "pdf-retry.example",
      scannedAt: "2026-11-10T10:00:00.000Z"
    });
    const r2Key = await saveReportV3(backing, expiring);
    const currentPdfKey = reportPdfBlobKeyV3(expiring);
    await backing.putBinary(currentPdfKey, new Uint8Array(Buffer.from("%PDF-1.7\nCURRENT\n")), "application/pdf");
    await store.indexReport(expiring, {
      r2Key,
      visibility: "unlisted",
      expiresAt: "2026-11-17T10:00:00.000Z"
    });

    // Transient failure on the current PDF alone must keep the index row and report 0 removed.
    let failCurrentPdf = true;
    const flakyStore: BlobStoreV3 = {
      putJson: (k, b) => backing.putJson(k, b),
      getJson: (k) => backing.getJson(k),
      putBinary: (k, b, c) => backing.putBinary(k, b, c),
      getBinary: (k) => backing.getBinary(k),
      listKeys: (p, o) => backing.listKeys!(p, o),
      delete: async (key) => {
        if (failCurrentPdf && key === currentPdfKey) {
          throw new Error("simulated R2 503 deleting current PDF");
        }
        return backing.delete(key);
      }
    };

    const firstPass = await store.pruneExpiredReports(flakyStore, "2026-11-25T12:00:00.000Z");
    assert.equal(firstPass, 0, "transient PDF deletion failure must not report the record removed");
    assert.ok(await store.getReportMeta(expiring.reportId), "index row must stay as durable retry state");
    assert.ok(await backing.getBinary(currentPdfKey), "failed PDF bytes remain until retry");

    // Subsequent healthy pass removes every object and deletes the index row.
    failCurrentPdf = false;
    const secondPass = await store.pruneExpiredReports(flakyStore, "2026-11-25T12:05:00.000Z");
    assert.equal(secondPass, 1, "healthy retry pass must finish removing the expired report");
    assert.equal(await store.getReportMeta(expiring.reportId), null);
    assert.equal(await backing.getJson(r2Key), null);
    assert.equal(await backing.getBinary(currentPdfKey), null);
  } finally {
    close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("replacing an ephemeral SQLite index still physically deletes expired shared JSON and PDF blobs", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-ephemeral-sweep-"));
  const sharedBlobs = createFsBlobStoreV3(path.join(dir, "shared-blobs"));
  const index1 = await openNodeSqliteReportIndex(":memory:");
  const index2 = await openNodeSqliteReportIndex(":memory:");
  try {
    const expiredUnlisted = makeReport({
      reportId: "20261110-e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1",
      canonicalDomain: "ephemeral-expired.example",
      scannedAt: "2026-11-10T10:00:00.000Z"
    });
    const liveUnlisted = makeReport({
      reportId: "20261123-e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2",
      canonicalDomain: "ephemeral-live.example",
      scannedAt: "2026-11-23T10:00:00.000Z"
    });

    const expKey = await persistFreshReportV3(
      { blobStore: sharedBlobs, reportIndex: index1.store },
      expiredUnlisted,
      { visibility: "unlisted", expiresAt: "2026-11-17T10:00:00.000Z" }
    );
    const expPdfKey = reportPdfBlobKeyV3(expiredUnlisted);
    await sharedBlobs.putBinary(expPdfKey, new Uint8Array(Buffer.from("%PDF-1.7\nEXP\n")), "application/pdf");

    const liveKey = await persistFreshReportV3(
      { blobStore: sharedBlobs, reportIndex: index1.store },
      liveUnlisted,
      { visibility: "unlisted", expiresAt: "2026-11-30T10:00:00.000Z" }
    );
    const livePdfKey = reportPdfBlobKeyV3(liveUnlisted);
    await sharedBlobs.putBinary(livePdfKey, new Uint8Array(Buffer.from("%PDF-1.7\nLIVE\n")), "application/pdf");

    // Replace ephemeral index1 with fresh empty index2 and advance past expiredUnlisted's 7-day window.
    const nowIso = "2026-11-25T12:00:00.000Z";
    assert.equal(await index2.store.getReportMeta(expiredUnlisted.reportId), null);
    assert.equal(await index2.store.pruneExpiredReports(sharedBlobs, nowIso), 1);

    assert.equal(await sharedBlobs.getJson(expKey), null, "expired unindexed JSON must be physically deleted");
    assert.equal(await sharedBlobs.getBinary(expPdfKey), null, "expired unindexed PDF must be physically deleted");
    assert.equal(
      await sharedBlobs.getJson(expiringRetentionBlobKeyV3(expiredUnlisted.reportId)),
      null,
      "expired retention lease must be physically deleted"
    );
    assert.ok(await sharedBlobs.getJson(liveKey), "unexpired unindexed JSON must remain intact");
    assert.ok(await sharedBlobs.getBinary(livePdfKey), "unexpired unindexed PDF must remain intact");

    // Also verify S3 R2 ListObjectsV2 XML adapter round-trips listKeys pagination cleanly.
    const s3Objects = new Map<string, Uint8Array>([
      [liveKey, new TextEncoder().encode(JSON.stringify(liveUnlisted))],
      [livePdfKey, new TextEncoder().encode("%PDF-1.7\nLIVE\n")]
    ]);
    const s3Store = createS3R2BlobStoreV3({
      endpoint: "https://r2.invalid",
      bucket: "test-bucket",
      accessKeyId: "ak",
      secretAccessKey: "sk",
      fetchImpl: async (input) => {
        const reqUrl = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
        if (reqUrl.searchParams.get("list-type") === "2") {
          const prefix = reqUrl.searchParams.get("prefix") ?? "";
          const keys = [...s3Objects.keys()].filter((k) => k.startsWith(prefix)).sort();
          const xml =
            `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult>` +
            keys.map((k) => `<Contents><Key>${k}</Key></Contents>`).join("") +
            `<IsTruncated>false</IsTruncated></ListBucketResult>`;
          return new Response(xml, { status: 200, headers: { "content-type": "application/xml" } });
        }
        return new Response(null, { status: 404 });
      }
    });
    const listed = await s3Store.listKeys!("v3/reports/");
    assert.deepEqual(listed.keys, [liveKey]);
  } finally {
    index1.close();
    index2.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("a changed report digest under an existing ID invalidates cached PDFs even with an empty local index and unchanged renderer version", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-pdf-digest-invalidate-"));
  const cacheStore = createFsBlobStoreV3(dir);
  try {
    const reportId = "20261204-d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9";
    const original = makeReport({
      reportId,
      canonicalDomain: "digest-pdf.example",
      scannedAt: "2026-12-04T15:00:00.000Z",
      thirdPartyDomains: 5
    });
    const corrected = makeReport({
      reportId,
      canonicalDomain: "digest-pdf.example",
      scannedAt: "2026-12-04T15:00:00.000Z",
      thirdPartyDomains: 3
    });
    assert.notEqual(reportV3Digest(original), reportV3Digest(corrected));

    // Seed persistent PDF cache with both the old digest-bound key and legacy undigested key.
    const oldMarker = new Uint8Array(Buffer.from("%PDF-1.7\nOLD_DIGEST_MARKER\n"));
    const newMarker = new Uint8Array(Buffer.from("%PDF-1.7\nNEW_DIGEST_MARKER\n"));
    await cacheStore.putBinary(reportPdfBlobKeyV3(original), oldMarker, "application/pdf");
    await cacheStore.putBinary(pdfBlobKeyV3(reportId), oldMarker, "application/pdf");

    let renderCalls = 0;
    const rendered = await renderReportV3Pdf(corrected, {
      cacheStore,
      localHtmlToPdf: async () => {
        renderCalls += 1;
        return newMarker;
      }
    });
    assert.equal(renderCalls, 1, "changed report digest must miss stale cached PDFs");
    assert.equal(rendered.source, "local-fallback");
    assert.deepEqual(rendered.pdf, newMarker);

    const repeat = await renderReportV3Pdf(corrected, {
      cacheStore,
      localHtmlToPdf: async () => {
        renderCalls += 1;
        return new Uint8Array(Buffer.from("%PDF-1.7\nUNEXPECTED\n"));
      }
    });
    assert.equal(renderCalls, 1, "repeat request for corrected digest must hit the new cache entry");
    assert.equal(repeat.source, "filesystem-cache");
    assert.deepEqual(repeat.pdf, newMarker);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("two independent local SQLite indexes sharing a blob store never delete another container's permanent corpus evidence", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-two-index-corpus-"));
  const sharedBlobs = createFsBlobStoreV3(path.join(dir, "shared-blobs"));
  const indexA = await openNodeSqliteReportIndex(path.join(dir, "index-a.sqlite"));
  const indexB = await openNodeSqliteReportIndex(path.join(dir, "index-b.sqlite"));
  try {
    const nineDaysAgo = "2026-11-16T10:00:00.000Z";
    const nowIso = "2026-11-25T12:00:00.000Z";

    // Permanent corpus report persisted via persistFreshReportV3 (expiresAt: null)
    const corpusA = makeReport({
      reportId: "20261116-c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1",
      canonicalDomain: "permanent-a.example",
      scannedAt: nineDaysAgo
    });
    const corpusAKey = await persistFreshReportV3(
      { blobStore: sharedBlobs, reportIndex: indexA.store },
      corpusA,
      { visibility: "corpus", expiresAt: null }
    );
    const corpusAPdf = reportPdfBlobKeyV3(corpusA);
    await sharedBlobs.putBinary(corpusAPdf, new Uint8Array(Buffer.from("%PDF-1.7\nCORPUS_A\n")), "application/pdf");

    // Permanent corpus report saved directly via saveReportV3 + indexReport (no lease marker)
    const corpusB = makeReport({
      reportId: "20261116-c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2",
      canonicalDomain: "permanent-b.example",
      scannedAt: nineDaysAgo
    });
    const corpusBKey = await saveReportV3(sharedBlobs, corpusB);
    await indexA.store.indexReport(corpusB, { r2Key: corpusBKey, visibility: "corpus", expiresAt: null });
    const corpusBPdf = reportPdfBlobKeyV3(corpusB);
    await sharedBlobs.putBinary(corpusBPdf, new Uint8Array(Buffer.from("%PDF-1.7\nCORPUS_B\n")), "application/pdf");

    // Expired temporary user share owned by indexA
    const expiringShare = makeReport({
      reportId: "20261116-e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3",
      canonicalDomain: "temp-share.example",
      scannedAt: nineDaysAgo
    });
    const expKey = await persistFreshReportV3(
      { blobStore: sharedBlobs, reportIndex: indexA.store },
      expiringShare,
      { visibility: "unlisted", expiresAt: "2026-11-23T10:00:00.000Z" }
    );
    const expPdf = reportPdfBlobKeyV3(expiringShare);
    await sharedBlobs.putBinary(expPdf, new Uint8Array(Buffer.from("%PDF-1.7\nTEMP\n")), "application/pdf");

    // Container B has an independent SQLite index with none of Container A's rows.
    assert.equal(await indexB.store.getReportMeta(corpusA.reportId), null);
    assert.equal(await indexB.store.getReportMeta(corpusB.reportId), null);
    assert.equal(await indexB.store.pruneExpiredReports(sharedBlobs, nowIso), 1);

    // Expired temporary share IS removed; both 9-day-old permanent corpus reports keep JSON + PDF intact.
    assert.equal(await sharedBlobs.getJson(expKey), null);
    assert.equal(await sharedBlobs.getBinary(expPdf), null);
    assert.ok(await sharedBlobs.getJson(corpusAKey), "Container B must never delete Container A's permanent corpus JSON");
    assert.ok(await sharedBlobs.getBinary(corpusAPdf), "Container B must never delete Container A's permanent corpus PDF");
    assert.ok(await sharedBlobs.getJson(corpusBKey), "Container B must never delete direct-saved permanent corpus JSON");
    assert.ok(await sharedBlobs.getBinary(corpusBPdf), "Container B must never delete direct-saved permanent corpus PDF");

    // Container A still serves both permanent corpus reports cleanly.
    const loadedA = await loadServableReportV3(
      { blobStore: sharedBlobs, reportIndex: indexA.store, seedDir: null },
      corpusA.reportId,
      Date.parse(nowIso)
    );
    const loadedB = await loadServableReportV3(
      { blobStore: sharedBlobs, reportIndex: indexA.store, seedDir: null },
      corpusB.reportId,
      Date.parse(nowIso)
    );
    assert.equal(loadedA?.report.reportId, corpusA.reportId);
    assert.equal(loadedB?.report.reportId, corpusB.reportId);
  } finally {
    indexA.close();
    indexB.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("S3 R2 blob store round-trips valid reports up to 32 MiB (27.8 MB) and saveReportV3 refuses reports above 32 MiB", async () => {
  const objects = new Map<string, Uint8Array>();
  const s3Store = createS3R2BlobStoreV3({
    endpoint: "https://r2.invalid",
    bucket: "test-bucket",
    accessKeyId: "ak",
    secretAccessKey: "sk",
    fetchImpl: async (input, init) => {
      const req = input instanceof Request ? input : new Request(input, init);
      const key = decodeURIComponent(new URL(req.url).pathname.replace(/^\/test-bucket\//, ""));
      if (req.method === "PUT") {
        const buf = new Uint8Array(await req.arrayBuffer());
        objects.set(key, buf);
        return new Response(null, { status: 200 });
      }
      if (req.method === "GET") {
        const hit = objects.get(key);
        if (!hit) return new Response(null, { status: 404 });
        return new Response(Buffer.from(hit), {
          status: 200,
          headers: { "content-type": "application/json; charset=utf-8" }
        });
      }
      return new Response(null, { status: 405 });
    }
  });

  // Build a realistic multi-arm valid report > 24 MiB and < 32 MiB (~27.8 MB)
  // whose benign URLs and initiator call stacks survive redaction unchanged.
  const largeReport = makeReport({
    reportId: "20261210-b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1",
    canonicalDomain: "large-report.example",
    scannedAt: "2026-12-10T10:00:00.000Z"
  });
  const longBenignUrl = `https://cdn.large-report.example/${"section/item/".repeat(25)}bundle.js`;
  const redirectHops = Array.from({ length: 14 }, (_, h) => `https://hop${h}.large-report.example/${"path/seg/".repeat(22)}r.js`);
  const makeLargeArm = (armId: string, reqCount: number): ScanReportV3["leadArm"] => ({
    ...structuredClone(largeReport.leadArm),
    armId,
    beacons: [],
    network: Array.from({ length: reqCount }, (_, i) => ({
      id: i + 1,
      phase: "passive-load" as const,
      url: `${longBenignUrl}?v=${i}`,
      domain: "cdn.large-report.example",
      registrableDomain: "large-report.example",
      method: "GET",
      resourceType: "script",
      status: 200,
      thirdParty: false,
      protocol: "h2",
      encodedBytes: 1200,
      startedAtMs: 10,
      durationMs: 25,
      redirectChain: redirectHops,
      responseHeaders: {},
      requestHeaders: {},
      entity: null,
      shields: {
        matched: false,
        shouldBlockStandard: false,
        shouldBlockAggressive: false,
        blocked: false,
        rule: null,
        list: null,
        exception: null,
        redirect: null,
        rewrittenUrl: null,
        important: false
      },
      initiator: {
        type: "script" as const,
        scriptUrl: longBenignUrl,
        scriptDomain: "cdn.large-report.example",
        callStack: Array.from({ length: 6 }, (_, f) => ({
          functionName: `handler_${f}`,
          url: longBenignUrl,
          domain: "cdn.large-report.example",
          lineNumber: f + 1,
          columnNumber: 12
        }))
      }
    }))
  });
  largeReport.leadArm = makeLargeArm("baseline", 1_450);
  largeReport.comparisonArms = [
    makeLargeArm("shields-standard", 1_450),
    makeLargeArm("shields-aggressive", 1_450),
    makeLargeArm("gpc", 1_450),
    makeLargeArm("consent-reject", 1_450)
  ];

  for (const arm of [largeReport.leadArm, ...largeReport.comparisonArms]) {
    arm.summary = buildArmSummaryV3({ ...arm, firstPartyDomain: largeReport.canonicalDomain });
  }
  await saveReportV3(s3Store, largeReport);
  const storedKey = reportBlobKeyV3(largeReport.reportId);
  const storedBytes = objects.get(storedKey)?.byteLength ?? 0;
  assert.ok(storedBytes > 24 * 1024 * 1024, `expected >24 MiB stored R2 object, got ${storedBytes}`);
  assert.ok(storedBytes < R2_BLOB_JSON_MAX_BYTES, `expected <32 MiB stored R2 object, got ${storedBytes}`);
  const loaded = await loadReportV3(s3Store, largeReport.reportId);
  assert.equal(loaded?.reportId, largeReport.reportId);
  assert.equal(loaded?.leadArm.network.length, 1_450);

  // Reports exceeding 32 MiB must fail closed at save time rather than creating unreadable links.
  const hugeReport = structuredClone(largeReport);
  hugeReport.reportId = "20261210-b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2";
  hugeReport.comparisonArms.push(...["extra-arm-1", "extra-arm-2"].map(armId => ({ ...largeReport.leadArm, armId })));
  await assert.rejects(() => saveReportV3(s3Store, hugeReport), /larger than/);
  assert.equal(objects.has(reportBlobKeyV3(hugeReport.reportId)), false);
});

test("F10: corpus CNAME stats distinguish partial checks from complete and unknown checks", async () => {
  const { sqlite, store } = hookedSqliteIndex({});
  try {
    await store.init();
    const partialCname = makeReport({
      reportId: "20261210-c10a0000000000000000000000000001",
      canonicalDomain: "dns-failed.example",
      scannedAt: "2026-12-10T10:00:00.000Z",
      cnameCloaks: 0
    });
    partialCname.leadArm.probes.cname = { status: "partial", reason: "dns-lookup-failures", omittedCount: 2 };
    await store.indexReport(partialCname, { r2Key: reportBlobKeyV3(partialCname.reportId), visibility: "corpus" });

    const legacyNullCname = makeReport({
      reportId: "20261210-c10b0000000000000000000000000002",
      canonicalDomain: "legacy-null-cname.example",
      scannedAt: "2026-12-10T10:01:00.000Z",
      cnameCloaks: 0
    });
    await store.indexReport(legacyNullCname, { r2Key: reportBlobKeyV3(legacyNullCname.reportId), visibility: "corpus" });
    sqlite.prepare(`UPDATE reports SET cname_probe_status = NULL WHERE report_id = ?`).run(legacyNullCname.reportId);

    const completeCname = makeReport({
      reportId: "20261210-c10c0000000000000000000000000003",
      canonicalDomain: "cname-complete.example",
      scannedAt: "2026-12-10T10:02:00.000Z",
      cnameCloaks: 1
    });
    completeCname.leadArm.probes.cname = { status: "complete" };
    await store.indexReport(completeCname, { r2Key: reportBlobKeyV3(completeCname.reportId), visibility: "corpus" });

    const stats = await store.getCorpusOverviewStats("2026-12-10T12:00:00.000Z");
    assert.equal(stats.distinctSites, 3);
    assert.equal(stats.derivedCountsCurrentSites, 3);
    assert.equal(stats.measuredCnameSites, 1, "only complete network + complete CNAME sites enter the CNAME denominator");
    assert.equal(stats.sitesWithCnameCloaks, 1);

    assert.equal(stats.partialCnameSites, 1, "a partial DNS check remains partial even on a complete network log");
    assert.equal(stats.sitesWithCnameCloaksOnPartialVisits, 0);
    const partialHtml = renderTsxComponent("app/_components/v3/CorpusSummaryCardsV3.tsx", "CorpusSummaryCardsV3", {
      stats
    });
    assert.match(partialHtml, /CNAME matches on 1 site · 1\/1 complete · 0\/1 partial · 1 excluded/);

    // Zero measured CNAME sites renders explicit CNAME incomplete-or-unknown note rather than "0 CNAME-cloaked".
    const noneHtml = renderTsxComponent("app/_components/v3/CorpusSummaryCardsV3.tsx", "CorpusSummaryCardsV3", {
      stats: { ...stats, measuredCnameSites: 0, sitesWithCnameCloaks: 0, partialCnameSites: 0 }
    });
    assert.match(noneHtml, /CNAME coverage incomplete or unknown/i);
    assert.doesNotMatch(noneHtml, /0 CNAME-cloaked/);
  } finally {
    sqlite.close();
  }
});

test("CNAME matches on partial visits agree across the live index, static fallback, filter and card", async () => {
  const { sqlite, store } = hookedSqliteIndex({});
  try {
    await store.init();
    const cases = [
      // A site counts once even if both probes were partial or it had several aliases.
      ["complete", "complete", 1], ["complete", "partial", 2], ["partial", "partial", 1],
      ["partial", "complete", 0], ["partial", "skipped", 0], ["complete", "unavailable", 0],
      ["partial", "partial", 2]
    ] as const;
    for (const [index, [network, cname, cnameCloaks]] of cases.entries()) {
      const report = makeReport({
        reportId: `20261210-${String(index).padStart(32, "0")}`,
        canonicalDomain: `site${index}.example`, scannedAt: "2026-12-10T10:00:00.000Z", cnameCloaks
      });
      report.leadArm.probes.network = { status: network };
      report.leadArm.probes.cname = { status: cname };
      await store.indexReport(report, { r2Key: reportBlobKeyV3(report.reportId), visibility: "corpus" });
      if (index === cases.length - 1) {
        sqlite.prepare("UPDATE reports SET derived_counts_version = NULL WHERE report_id = ?").run(report.reportId);
      }
    }
    const stats = await store.getCorpusOverviewStats();
    assert.deepEqual([stats.sitesWithCnameCloaks, stats.measuredCnameSites], [1, 1]);
    assert.deepEqual([stats.sitesWithCnameCloaksOnPartialVisits, stats.partialCnameSites], [2, 3]);
    const { items } = await store.queryCorpus();
    const previous = { ...stats };
    delete previous.partialCnameSites;
    delete previous.sitesWithCnameCloaksOnPartialVisits;
    const archive = { schemaVersion: 1 as const, generatedAt: "2026-12-10T12:00:00.000Z", items, stats: Object.freeze(previous) };
    assert.deepEqual(staticCorpusStatsV3(archive), stats);
    assert.equal(staticCorpusStatsV3({ ...archive, items: items.slice(1) }), previous);
    assert.equal(staticCorpusStatsV3({ ...archive, items: items.map(() => items[0]) }), previous);
    const filtered = filterStaticCorpusSnapshotV3(archive, {
      q: "", entity: "", parentOrg: "", sort: "newest", hasCname: true, hasKeystrokes: false, hasSgtm: false, hasFp: false
    });
    assert.equal(filtered.length, 3);
    assert.equal((await store.queryCorpus({ hasCnameCloaks: true })).total, 3);
    const render = (value: CorpusOverviewStatsV3) =>
      renderTsxComponent("app/_components/v3/CorpusSummaryCardsV3.tsx", "CorpusSummaryCardsV3", { stats: value });
    assert.match(render(stats), /CNAME matches on 3 sites · 1\/1 complete · 2\/3 partial · 3 excluded/);
    assert.match(render(previous), /CNAME matches on 1\/1 complete checks/);
    assert.match(render({ ...stats, sitesWithCnameCloaksOnPartialVisits: 4 }), /CNAME coverage unknown/);
    assert.match(render({ ...stats, partialCnameSites: undefined }), /CNAME coverage unknown/);
    assert.match(render({ ...stats, measuredCnameSites: 0, sitesWithCnameCloaks: 0 }),
      /CNAME matches on 2 sites · 2\/3 partial · 4 excluded/);
  } finally {
    sqlite.close();
  }
});

test("F19: D1ReportIndexStoreV3.init fails closed on transient ALTER TABLE errors instead of treating migrations as applied", async () => {
  const sqlite = new DatabaseSync(":memory:");
  // Seed a historical reports table missing typing_counts_version and cname_probe_status.
  sqlite.exec(`
    CREATE TABLE reports (
      report_id TEXT PRIMARY KEY,
      canonical_domain TEXT NOT NULL,
      final_url TEXT NOT NULL,
      scanned_at TEXT NOT NULL,
      visibility TEXT NOT NULL DEFAULT 'public',
      egress_region TEXT NOT NULL DEFAULT 'local',
      device TEXT NOT NULL DEFAULT 'desktop',
      load_outcome TEXT NOT NULL DEFAULT 'ok',
      http_status INTEGER,
      total_requests INTEGER NOT NULL DEFAULT 0,
      third_party_requests INTEGER NOT NULL DEFAULT 0,
      third_party_domains INTEGER NOT NULL DEFAULT 0,
      tracking_requests INTEGER NOT NULL DEFAULT 0,
      shields_blocked_standard INTEGER NOT NULL DEFAULT 0,
      shields_blocked_aggressive INTEGER NOT NULL DEFAULT 0,
      distinct_entities INTEGER NOT NULL DEFAULT 0,
      distinct_parent_orgs INTEGER NOT NULL DEFAULT 0,
      cookies_total INTEGER NOT NULL DEFAULT 0,
      third_party_cookies INTEGER NOT NULL DEFAULT 0,
      long_lived_cookies INTEGER NOT NULL DEFAULT 0,
      partitioned_cookies INTEGER NOT NULL DEFAULT 0,
      storage_keys_total INTEGER NOT NULL DEFAULT 0,
      websockets_total INTEGER NOT NULL DEFAULT 0,
      service_workers_total INTEGER NOT NULL DEFAULT 0,
      beacon_platforms INTEGER NOT NULL DEFAULT 0,
      server_side_tagging_endpoints INTEGER NOT NULL DEFAULT 0,
      cname_cloaks_count INTEGER NOT NULL DEFAULT 0,
      fingerprint_kinds_count INTEGER NOT NULL DEFAULT 0,
      keystroke_leaks_count INTEGER NOT NULL DEFAULT 0,
      keystroke_fields_typed INTEGER NOT NULL DEFAULT 0,
      network_probe_status TEXT,
      cookies_probe_status TEXT,
      adblock_lists_probe_status TEXT,
      keystroke_probe_status TEXT,
      derived_counts_version TEXT,
      r2_key TEXT NOT NULL,
      report_digest TEXT NOT NULL,
      expires_at TEXT
    );
  `);

  let failFirstAlter = true;
  const store = new D1ReportIndexStoreV3({
    supportsTransactions: false,
    exec: async (sql) => {
      if (failFirstAlter && /ALTER TABLE reports ADD COLUMN typing_counts_version/i.test(sql)) {
        failFirstAlter = false;
        throw new Error("simulated transient SQLITE_BUSY during ALTER TABLE");
      }
      sqlite.exec(sql);
    },
    all: async <T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []): Promise<T[]> => {
      return sqlite.prepare(sql).all(...(params as (string | number | null | Uint8Array)[])) as T[];
    },
    first: async <T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []): Promise<T | null> => {
      return (sqlite.prepare(sql).get(...(params as (string | number | null | Uint8Array)[])) as T | undefined) ?? null;
    },
    run: async (sql: string, params: readonly unknown[] = []): Promise<{ changes: number }> => {
      const res = sqlite.prepare(sql).run(...(params as (string | number | null | Uint8Array)[]));
      return { changes: Number(res.changes ?? 0) };
    }
  });

  try {
    // First init must fail closed rather than silently swallowing the transient ALTER error.
    await assert.rejects(() => store.init(), /SQLITE_BUSY/);

    // Retry succeeds and adds both missing columns so indexReport works cleanly.
    await store.init();
    const report = makeReport({
      reportId: "20261210-f1900000000000000000000000000001",
      canonicalDomain: "migrated.example",
      scannedAt: "2026-12-10T10:00:00.000Z"
    });
    await store.indexReport(report, { r2Key: reportBlobKeyV3(report.reportId), visibility: "corpus" });
    const row = await store.getReportMeta(report.reportId);
    assert.ok(row);
    assert.equal(row.cnameProbeStatus, "complete");
  } finally {
    sqlite.close();
  }
});

test("F13: loadReportV3 and loadServableReportV3 reject mismatched reportId or tampered primary blob digests", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-f13-readback-"));
  const blobs = createFsBlobStoreV3(path.join(dir, "blobs"));
  const { store, close } = await openNodeSqliteReportIndex(":memory:");
  try {
    const ddg = makeReport({
      reportId: "20261210-f13a0000000000000000000000000001",
      canonicalDomain: "duckduckgo.com",
      scannedAt: "2026-12-10T10:00:00.000Z"
    });
    const npr = makeReport({
      reportId: "20261210-f13b0000000000000000000000000002",
      canonicalDomain: "npr.org",
      scannedAt: "2026-12-10T10:00:00.000Z"
    });
    const ddgKey = reportBlobKeyV3(ddg.reportId);
    // 1. Storage fault: NPR payload stored under DuckDuckGo's key.
    await blobs.putJson(ddgKey, JSON.stringify(npr));
    await assert.rejects(() => loadReportV3(blobs, ddg.reportId), /payload mismatch/);
    // No-index fallback also fails closed.
    await assert.rejects(
      () => loadServableReportV3({ blobStore: blobs, reportIndex: store, seedDir: null }, ddg.reportId, Date.parse("2026-12-10T12:00:00.000Z")),
      /payload mismatch/
    );
    // Indexed row also fails closed.
    await store.indexReport(ddg, { r2Key: ddgKey, visibility: "public", expiresAt: "2026-12-17T10:00:00.000Z" });
    await assert.rejects(
      () => loadServableReportV3({ blobStore: blobs, reportIndex: store, seedDir: null }, ddg.reportId, Date.parse("2026-12-10T12:00:00.000Z")),
      /payload mismatch/
    );

    // 2. Same-ID tampered blob: reportId matches, but content disagrees with indexed reportDigest.
    const tamperedDdg = { ...ddg, finalUrl: "https://duckduckgo.com/tampered" };
    await blobs.putJson(ddgKey, JSON.stringify(tamperedDdg));
    await assert.rejects(
      () => loadServableReportV3({ blobStore: blobs, reportIndex: store, seedDir: null }, ddg.reportId, Date.parse("2026-12-10T12:00:00.000Z")),
      /integrity mismatch/
    );

    // 3. Restoring authentic bytes succeeds and carries expiresAt.
    await saveReportV3(blobs, ddg);
    const loaded = await loadServableReportV3(
      { blobStore: blobs, reportIndex: store, seedDir: null },
      ddg.reportId,
      Date.parse("2026-12-10T12:00:00.000Z")
    );
    assert.ok(loaded);
    assert.equal(loaded.report.reportId, ddg.reportId);
    assert.equal(loaded.report.canonicalDomain, "duckduckgo.com");
    assert.equal(loaded.expiresAt, "2026-12-17T10:00:00.000Z");
  } finally {
    close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("F14: persistFreshReportV3 writes retention lease before report JSON and keeps lease if rollback JSON deletion fails", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-f14-lease-"));
  const backing = createFsBlobStoreV3(path.join(dir, "blobs"));
  const index1 = await openNodeSqliteReportIndex(":memory:");
  const index2 = await openNodeSqliteReportIndex(":memory:");
  try {
    // 1. If writing the retention lease fails, report JSON is never written.
    const repLeaseFail = makeReport({
      reportId: "20261210-f14a0000000000000000000000000001",
      canonicalDomain: "lease-fail.example",
      scannedAt: "2026-12-10T10:00:00.000Z"
    });
    const leaseFailStore: BlobStoreV3 = {
      ...backing,
      putJson: async (key, body) => {
        if (key === expiringRetentionBlobKeyV3(repLeaseFail.reportId)) {
          throw new Error("simulated lease write failure");
        }
        return backing.putJson(key, body);
      }
    };
    await assert.rejects(
      () =>
        persistFreshReportV3(
          { blobStore: leaseFailStore, reportIndex: index1.store },
          repLeaseFail,
          { visibility: "unlisted", expiresAt: "2026-12-17T10:00:00.000Z" }
        ),
      /lease write failure/
    );
    assert.equal(await backing.getJson(reportBlobKeyV3(repLeaseFail.reportId)), null, "report JSON must not be written if lease write fails");

    // 2. If indexReport fails AND rollback delete(r2Key) fails, the lease remains durable so expiry cleanup deletes both.
    const repRollbackFail = makeReport({
      reportId: "20261210-f14b0000000000000000000000000002",
      canonicalDomain: "rollback-fail.example",
      scannedAt: "2026-12-10T10:00:00.000Z"
    });
    const putOrder: string[] = [];
    const rollbackFailStore: BlobStoreV3 = {
      putJson: async (key, body) => {
        putOrder.push(key);
        return backing.putJson(key, body);
      },
      getJson: (k) => backing.getJson(k),
      putBinary: (k, b, c) => backing.putBinary(k, b, c),
      getBinary: (k) => backing.getBinary(k),
      listKeys: (p, o) => backing.listKeys!(p, o),
      delete: async (key) => {
        if (key === reportBlobKeyV3(repRollbackFail.reportId)) {
          throw new Error("simulated rollback R2 delete 503");
        }
        return backing.delete(key);
      }
    };
    const failingIndex = {
      ...index1.store,
      indexReport: async () => {
        throw new Error("simulated D1 index failure");
      },
      deleteReportRows: (id: string) => index1.store.deleteReportRows(id)
    } as unknown as D1ReportIndexStoreV3;

    await assert.rejects(
      () =>
        persistFreshReportV3(
          { blobStore: rollbackFailStore, reportIndex: failingIndex },
          repRollbackFail,
          { visibility: "unlisted", expiresAt: "2026-12-17T10:00:00.000Z" }
        ),
      /D1 index failure/
    );
    assert.deepEqual(putOrder, [
      expiringRetentionBlobKeyV3(repRollbackFail.reportId),
      reportBlobKeyV3(repRollbackFail.reportId)
    ]);
    assert.ok(await backing.getJson(reportBlobKeyV3(repRollbackFail.reportId)), "surviving JSON stays tracked");
    assert.ok(await backing.getJson(expiringRetentionBlobKeyV3(repRollbackFail.reportId)), "lease must survive failed JSON rollback");

    // After expiry, a fresh empty index sweeps BOTH the surviving report JSON and its lease.
    const removed = await index2.store.pruneExpiredReports(backing, "2026-12-18T00:00:00.000Z");
    assert.equal(removed, 1);
    assert.equal(await backing.getJson(reportBlobKeyV3(repRollbackFail.reportId)), null);
    assert.equal(await backing.getJson(expiringRetentionBlobKeyV3(repRollbackFail.reportId)), null);
  } finally {
    index1.close();
    index2.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("F15 and F16: finite-expiry reports never write persistent PDF cache and bound public Cache-Control to remaining TTL", async () => {
  // 1. F16 Cache-Control helper covers permanent, finite-expiry, expired, and unlisted visibility.
  const nowMs = Date.parse("2026-12-10T12:00:00.000Z");
  assert.equal(reportResponseCacheControlV3("corpus", null, 300, nowMs), "public, max-age=300");
  assert.equal(reportResponseCacheControlV3("corpus", null, 3600, nowMs), "public, max-age=3600");
  assert.equal(reportResponseCacheControlV3("public", null, 300, nowMs), "public, max-age=300");
  assert.equal(
    reportResponseCacheControlV3("public", "2026-12-10T12:00:45.000Z", 300, nowMs),
    "public, max-age=45, must-revalidate"
  );
  assert.equal(
    reportResponseCacheControlV3("public", "2026-12-10T12:00:45.000Z", 3600, nowMs),
    "public, max-age=45, must-revalidate"
  );
  assert.equal(
    reportResponseCacheControlV3("public", "2026-12-15T12:00:00.000Z", 300, nowMs),
    "public, max-age=300, must-revalidate"
  );
  assert.equal(
    reportResponseCacheControlV3("public", "2026-12-10T11:59:59.000Z", 300, nowMs),
    "private, no-store"
  );
  assert.equal(reportResponseCacheControlV3("unlisted", "2026-12-15T12:00:00.000Z", 300, nowMs), "private, no-store");
  assert.equal(reportResponseCacheControlV3(null, "2026-12-15T12:00:00.000Z", 300, nowMs), "private, no-store");

  // 2. F15: renderReportV3Pdf with cacheStore: undefined writes zero PDF objects on both remote and local render paths,
  //    while permanent corpus renders (cacheStore supplied) write the versioned key.
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-f15-pdf-"));
  const blobs = createFsBlobStoreV3(path.join(dir, "blobs"));
  try {
    const expiringReport = makeReport({
      reportId: "20261210-f15a0000000000000000000000000001",
      canonicalDomain: "expiring-pdf.example",
      scannedAt: "2026-12-10T10:00:00.000Z"
    });
    const fakePdf = new Uint8Array(Buffer.from("%PDF-1.7\nEXPIRING\n"));
    const localResult = await renderReportV3Pdf(expiringReport, {
      cacheStore: undefined,
      localHtmlToPdf: async () => fakePdf
    });
    assert.equal(localResult.source, "local-fallback");
    assert.equal(await blobs.getBinary(reportPdfBlobKeyV3(expiringReport)), null);

    const remoteResult = await renderReportV3Pdf(expiringReport, {
      cacheStore: undefined,
      cloudflareBrowserRendering: { accountId: "acct", apiToken: "tok" },
      fetchImpl: async () =>
        new Response(Buffer.from(fakePdf), { status: 200, headers: { "content-type": "application/pdf" } })
    });
    assert.equal(remoteResult.source, "cloudflare-browser-rendering");
    assert.equal(await blobs.getBinary(reportPdfBlobKeyV3(expiringReport)), null);

    // Route wiring check: PDF route persists cache ONLY for permanent corpus reports and rechecks finite expiry before sending.
    const pdfRouteSrc = await readFile(path.join(process.cwd(), "app/api/v3/reports/[id]/pdf/route.ts"), "utf8");
    assert.match(pdfRouteSrc, /const canCachePdfPersistently = visibility === "corpus" && expiresAt === null;/);
    assert.match(pdfRouteSrc, /cacheStore:\s*canCachePdfPersistently \? ctx\.blobStore : undefined/);
    assert.match(pdfRouteSrc, /if \(!isReportLiveV3\(expiresAt, responseNowMs\)\)/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("F17: resolveBlobStoreFromEnv honors explicit filesystem backend and fails closed on incomplete R2 configuration", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-f17-backend-"));
  const dataDir = path.join(dir, "v3-data");
  try {
    // 1. Shipped .env.example pattern: explicit filesystem + R2_BUCKET placeholder succeeds using local filesystem.
    const fsFromExample = resolveBlobStoreFromEnv({
      SITE_BEHAVIOR_LAB_REPORT_STORE_BACKEND: "filesystem",
      SITE_BEHAVIOR_LAB_R2_BUCKET: "site-behavior-lab-reports",
      SITE_BEHAVIOR_LAB_V3_DATA_DIR: dataDir
    });
    await fsFromExample.putJson("v3/reports/20261210-11111111111111111111111111111111.json", "{}");
    assert.equal(await fsFromExample.getJson("v3/reports/20261210-11111111111111111111111111111111.json"), "{}");

    // 2. Explicit backend=r2 with missing secret fails closed and writes nothing to local disk.
    const isolatedDir = path.join(dir, "r2-missing-secret");
    assert.throws(
      () =>
        resolveBlobStoreFromEnv({
          SITE_BEHAVIOR_LAB_REPORT_STORE_BACKEND: "r2",
          SITE_BEHAVIOR_LAB_R2_ENDPOINT: "https://r2.invalid",
          SITE_BEHAVIOR_LAB_R2_BUCKET: "bucket",
          SITE_BEHAVIOR_LAB_R2_ACCESS_KEY_ID: "ak",
          SITE_BEHAVIOR_LAB_V3_DATA_DIR: isolatedDir
        }),
      /SITE_BEHAVIOR_LAB_R2_SECRET_ACCESS_KEY/
    );
    await assert.rejects(
      () =>
        getV3RuntimeContext({
          SITE_BEHAVIOR_LAB_REPORT_STORE_BACKEND: "r2",
          SITE_BEHAVIOR_LAB_R2_ENDPOINT: "https://r2.invalid",
          SITE_BEHAVIOR_LAB_R2_BUCKET: "bucket",
          SITE_BEHAVIOR_LAB_R2_ACCESS_KEY_ID: "ak",
          SITE_BEHAVIOR_LAB_V3_DATA_DIR: isolatedDir,
          SITE_BEHAVIOR_LAB_V3_SEED_DIR: "none"
        }),
      /SITE_BEHAVIOR_LAB_R2_SECRET_ACCESS_KEY/
    );
    const blobsDir = path.join(isolatedDir, "blobs");
    await assert.rejects(() => readdir(blobsDir), /ENOENT/);
    await assert.rejects(() => readFile(path.join(isolatedDir, "v3-index.sqlite")), /ENOENT/);

    // 3. Unset backend with partial active R2 credentials fails closed; bucket-only falls back to filesystem.
    assert.throws(
      () =>
        resolveBlobStoreFromEnv({
          SITE_BEHAVIOR_LAB_R2_ENDPOINT: "https://r2.invalid",
          SITE_BEHAVIOR_LAB_R2_BUCKET: "bucket",
          SITE_BEHAVIOR_LAB_V3_DATA_DIR: dataDir
        }),
      /Partial R2 configuration/
    );
    assert.doesNotThrow(() =>
      resolveBlobStoreFromEnv({
        SITE_BEHAVIOR_LAB_R2_BUCKET: "site-behavior-lab-reports",
        SITE_BEHAVIOR_LAB_V3_DATA_DIR: dataDir
      })
    );
  } finally {
    await resetV3RuntimeContextForTests();
    await rm(dir, { recursive: true, force: true });
  }
});

test("F20: generation-fenced hydration and shared storage watermarks prevent paused old boots and separate instances from serving retired seeds", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-f20-overlap-"));
  const oldSeedDir = path.join(dir, "seed-old");
  const newSeedDir = path.join(dir, "seed-new");
  const sharedPrimaryDir = path.join(dir, "shared-primary");
  await mkdir(path.join(oldSeedDir, "reports"), { recursive: true });
  await mkdir(path.join(newSeedDir, "reports"), { recursive: true });

  const oldSeed = serializePublicSeedReportV3(
    makeReport({
      reportId: "20261204-f20a0000000000000000000000000001",
      canonicalDomain: "retired-seed.example",
      scannedAt: "2026-12-04T10:00:00.000Z"
    })
  );
  const newSeed = serializePublicSeedReportV3(
    makeReport({
      reportId: "20261210-f20b0000000000000000000000000002",
      canonicalDomain: "promoted-seed.example",
      scannedAt: "2026-12-10T10:00:00.000Z"
    })
  );
  await writeFile(path.join(oldSeedDir, "reports", `${oldSeed.report.reportId}.json`), oldSeed.serialized, "utf8");
  await writeFile(path.join(newSeedDir, "reports", `${newSeed.report.reportId}.json`), newSeed.serialized, "utf8");

  const sharedPrimary = createFsBlobStoreV3(sharedPrimaryDir);

  // Scenario A: Interleaved paused old hydration on a shared transactionless index.
  const sharedSqlite = new DatabaseSync(":memory:");
  let pauseOldWriteOnce = true;
  let signalOldPaused!: () => void;
  const oldPaused = new Promise<void>((resolve) => {
    signalOldPaused = resolve;
  });
  let releaseOld!: () => void;
  const allowOld = new Promise<void>((resolve) => {
    releaseOld = resolve;
  });
  const makeSharedD1 = (pauseOnReportInsert: boolean) =>
    new D1ReportIndexStoreV3({
      supportsTransactions: false,
      exec: async (sql) => {
        sharedSqlite.exec(sql);
      },
      all: async <T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []): Promise<T[]> => {
        return sharedSqlite.prepare(sql).all(...(params as (string | number | null | Uint8Array)[])) as T[];
      },
      first: async <T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []): Promise<T | null> => {
        return (sharedSqlite.prepare(sql).get(...(params as (string | number | null | Uint8Array)[])) as T | undefined) ?? null;
      },
      run: async (sql: string, params: readonly unknown[] = []): Promise<{ changes: number }> => {
        if (pauseOnReportInsert && pauseOldWriteOnce && sql.startsWith("INSERT OR REPLACE INTO reports")) {
          pauseOldWriteOnce = false;
          signalOldPaused();
          await allowOld;
        }
        const res = sharedSqlite.prepare(sql).run(...(params as (string | number | null | Uint8Array)[]));
        return { changes: Number(res.changes ?? 0) };
      }
    });

  // Scenario B: Two independent SQLite instances sharing one primary blob store.
  const instA = await openNodeSqliteReportIndex(":memory:");
  const instB = await openNodeSqliteReportIndex(":memory:");

  try {
    const newD1 = makeSharedD1(false);
    const oldD1 = makeSharedD1(true);
    await newD1.init();

    const writeManifest = async (targetDir: string, generatedAt: string, item: typeof oldSeed) => {
      const counts = newD1.expectedChildRowCounts(item.report);
      await writeFile(
        path.join(targetDir, "manifest.json"),
        JSON.stringify({
          schemaVersion: 1,
          generatedAt,
          reports: [
            {
              reportId: item.report.reportId,
              canonicalDomain: item.report.canonicalDomain,
              scannedAt: item.report.scannedAt,
              file: `reports/${item.report.reportId}.json`,
              sha256: createHash("sha256").update(item.serialized, "utf8").digest("hex"),
              bytes: Buffer.byteLength(item.serialized, "utf8"),
              reportDigest: reportV3Digest(item.report),
              entityCount: counts.entityCount,
              beaconCount: counts.beaconCount
            }
          ]
        }),
        "utf8"
      );
    };
    await writeManifest(oldSeedDir, "2026-12-04T10:10:00.000Z", oldSeed);
    await writeManifest(newSeedDir, "2026-12-10T10:10:00.000Z", newSeed);

    // Scenario A: old hydration passes initial watermark check and pauses right before INSERT;
    // new hydration finishes and advances watermark; old resumes and must NOT publish oldSeed.
    const oldHydrationPromise = hydrateV3SeedCorpus(oldD1, oldSeedDir, sharedPrimary);
    await oldPaused;
    assert.deepEqual(await hydrateV3SeedCorpus(newD1, newSeedDir, sharedPrimary), { hydrated: 1, skipped: 0, rejected: 0 });
    releaseOld();
    await oldHydrationPromise;

    assert.ok(await newD1.getReportMeta(newSeed.report.reportId), "promoted report must remain indexed");
    assert.equal(await newD1.getReportMeta(oldSeed.report.reportId), null, "paused old hydration must not publish retired seed");

    // Scenario B: Two independent runtime instances with separate SQLite databases sharing one primary blob store.
    // Instance B (newer bundle) already published the shared watermark to sharedPrimary above; now hydrate Instance B's SQLite
    // and then boot Instance A (older bundle on disk + its own SQLite).
    assert.deepEqual(await hydrateV3SeedCorpus(instB.store, newSeedDir, sharedPrimary), { hydrated: 1, skipped: 0, rejected: 0 });
    assert.deepEqual(await hydrateV3SeedCorpus(instA.store, oldSeedDir, sharedPrimary), { hydrated: 0, skipped: 1, rejected: 0 });
    assert.equal(
      await instA.store.getReportMeta(oldSeed.report.reportId),
      null,
      "separate SQLite instance booting old bundle must honor shared watermark and skip retired seed"
    );

    // Both loadServableReportV3 AND layered blob fallback on old Instance A must refuse the retired local seed.
    const instALayered = createLayeredBlobStoreV3(sharedPrimary, createReadOnlySeedBlobStoreV3(oldSeedDir), {
      shouldSuppressFallback: async (key) => {
        if (!key.endsWith(`/${oldSeed.report.reportId}.json`)) return false;
        const wm = await sharedPrimary.getJson("v3/meta/seed-manifest-watermark.json");
        if (!wm) return false;
        const parsed = JSON.parse(wm) as { effectiveAt: string; manifestReportIds: string[] };
        return Date.parse(parsed.effectiveAt) > Date.parse("2026-12-04T10:10:00.000Z") && !parsed.manifestReportIds.includes(oldSeed.report.reportId);
      }
    });
    assert.equal(await instALayered.getJson(reportBlobKeyV3(oldSeed.report.reportId)), null);
    assert.equal(
      await loadServableReportV3(
        { blobStore: instALayered, reportIndex: instA.store, seedDir: oldSeedDir },
        oldSeed.report.reportId,
        Date.parse("2026-12-10T12:00:00.000Z")
      ),
      null,
      "old instance must refuse to serve retired local seed by ID after newer manifest published to shared storage"
    );
  } finally {
    sharedSqlite.close();
    instA.close();
    instB.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("F03/F10: upgraded and fresh indexes agree with every published seed, with zero repeat writes including historical NULL rows", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-f03-f10-upgrade-"));
  const seedDir = path.join(process.cwd(), "public/v3");
  const snapshot = JSON.parse(
    await readFile(path.join(seedDir, "corpus-snapshot.json"), "utf8")
  ) as StaticCorpusSnapshotV3;
  const { reports } = JSON.parse(await readFile(path.join(seedDir, "manifest.json"), "utf8")) as {
    reports: Array<{ reportId: string }>;
  };
  assert.ok(reports.length > 0);
  assert.deepEqual(snapshot.items.map((r) => r.reportId).sort(), reports.map((r) => r.reportId).sort());
  const measuredCname = snapshot.items.filter((row) =>
    row.loadOutcome === "ok" && row.networkProbeStatus === "complete" &&
    row.cnameProbeStatus === "complete" && row.derivedCountsVersion === DERIVED_COUNTS_VERSION_V3
  ).length;

  const fresh = await openNodeSqliteReportIndex(path.join(dir, "fresh.sqlite"));
  const upgPath = path.join(dir, "upgraded.sqlite");
  let upgClose: (() => void) | null = null;
  const histDir = path.join(dir, "historical-seed");
  await mkdir(path.join(histDir, "reports"), { recursive: true });
  const histSqlite = new DatabaseSync(":memory:");

  try {
    // 1. Fresh hydration over committed seeds.
    const freshRes = await hydrateV3SeedCorpus(fresh.store, seedDir);
    assert.deepEqual(freshRes, { hydrated: reports.length, skipped: 0, rejected: 0 });
    const freshStats = await fresh.store.getCorpusOverviewStats();
    const freshRows = await fresh.store.queryCorpus({ limit: reports.length, visibility: "all-public" });

    // 2. Simulate a pre-fix installation. Inflate the ownership count on
    // every site so a partial update cannot pass after the corpus rotates.
    const pre = await openNodeSqliteReportIndex(upgPath);
    assert.deepEqual(await hydrateV3SeedCorpus(pre.store, seedDir), freshRes);
    pre.close();
    const rawDb = new DatabaseSync(upgPath);
    rawDb.exec(`UPDATE reports SET cname_probe_status = NULL, derived_counts_version = 'v3.1',
      distinct_parent_orgs = distinct_parent_orgs + 1`);
    rawDb.exec(`DELETE FROM index_meta WHERE key = 'seed_derived_counts_version'`);
    rawDb.close();

    // Reopen with a write-counting SQL executor so we can prove hydration 2 does 0 SQL writes.
    const upgSqlite = new DatabaseSync(upgPath);
    upgClose = () => upgSqlite.close();
    let sqlWriteCount = 0;
    const isWriteSql = (sql: string) => /^\s*(INSERT|UPDATE|DELETE|REPLACE|CREATE|ALTER|DROP)\b/i.test(sql);
    const countingStore = new D1ReportIndexStoreV3({
      supportsTransactions: true,
      exec: (sql) => {
        if (isWriteSql(sql)) sqlWriteCount += 1;
        upgSqlite.exec(sql);
      },
      run: (sql, params = []) => {
        if (isWriteSql(sql)) sqlWriteCount += 1;
        const r = upgSqlite.prepare(sql).run(...(params as (string | number | null | Uint8Array)[]));
        return { changes: Number(r.changes ?? 0) };
      },
      all: <T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []): T[] =>
        upgSqlite.prepare(sql).all(...(params as (string | number | null | Uint8Array)[])) as T[],
      first: <T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []): T | null =>
        (upgSqlite.prepare(sql).get(...(params as (string | number | null | Uint8Array)[])) as T | undefined) ?? null
    });
    await countingStore.init();
    sqlWriteCount = 0;

    // First hydration after upgrade refreshes every row.
    const upgRes1 = await hydrateV3SeedCorpus(countingStore, seedDir);
    assert.deepEqual(upgRes1, freshRes);
    assert.ok(sqlWriteCount > 0, "first upgrade hydration must refresh stale rows");

    const upgStats = await countingStore.getCorpusOverviewStats();
    const upgRows = await countingStore.queryCorpus({ limit: reports.length, visibility: "all-public" });

    assert.equal(snapshot.stats.distinctSites, reports.length);
    assert.equal(snapshot.stats.includesExampleControl === true, snapshot.items.some(row => row.canonicalDomain === "example.com"));
    assert.equal("sitesWithFingerprinting" in snapshot.stats, false);
    assert.equal(snapshot.stats.measuredCnameSites, measuredCname);
    const expectedStats = staticCorpusStatsV3(snapshot);
    assert.deepEqual(freshStats, expectedStats);
    assert.deepEqual(upgStats, expectedStats);
    assert.deepEqual(upgRows, freshRows);
    assert.deepEqual(JSON.parse(JSON.stringify(freshRows.items)), snapshot.items);

    // F03: parent-organization rankings, filters, and static snapshot maps include ONLY
    // identified corporate owners (no raw domain placeholders like `google.com`), while
    // keeping `google.com` searchable as an entity across both SQL and static snapshot.
    assert.equal(snapshot.stats.topParentOrgs.some((p) => p.parentOrg.toLowerCase() === "google.com"), false);
    for (const { parentOrg, siteCount } of snapshot.stats.topParentOrgs) {
      assert.equal(snapshot.parentOrgDomains?.[parentOrg]?.length, siteCount, parentOrg);
    }
    assert.equal(snapshot.parentOrgDomains?.["google.com"], undefined);
    assert.equal(snapshot.parentOrgSiteStats?.["google.com"], undefined);
    for (const [entity, parentOrg] of [["", "google.com"], ["google.com", ""], ["", "Alphabet"]]) {
      const expected = (entity ? snapshot.entityDomains?.[entity] : snapshot.parentOrgDomains?.[parentOrg]) ?? [];
      const result = await countingStore.queryCorpus({ entity, parentOrg, limit: reports.length });
      const filtered = filterStaticCorpusSnapshotV3(snapshot, {
        q: "", entity, parentOrg, sort: "newest",
        hasKeystrokes: false, hasCname: false, hasSgtm: false, hasFp: false
      });
      assert.equal(result.total, expected.length);
      assert.deepEqual(result.items.map((row) => row.canonicalDomain).sort(), [...expected].sort());
      assert.deepEqual(filtered.map((row) => row.canonicalDomain).sort(), [...expected].sort());
    }

    // Second hydration must perform literally zero SQL writes.
    sqlWriteCount = 0;
    const upgRes2 = await hydrateV3SeedCorpus(countingStore, seedDir);
    assert.deepEqual(upgRes2, { hydrated: 0, skipped: reports.length, rejected: 0 });
    assert.equal(sqlWriteCount, 0, "second hydration must perform zero SQL writes");

    // 3. Historical sbl-v3.0.0 row where derived_counts_version = NULL is intentional:
    //    second hydration must also perform zero SQL writes.
    const histReport = makeReport({
      reportId: "20261015-a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4",
      canonicalDomain: "historical-v30.example",
      scannedAt: "2026-10-15T10:00:00.000Z"
    });
    histReport.provenance.scannerVersion = "sbl-v3.0.0";
    const histSerialized = serializePublicSeedReportV3(histReport);
    await writeFile(path.join(histDir, "reports", `${histReport.reportId}.json`), histSerialized.serialized, "utf8");

    let histWrites = 0;
    const histStore = new D1ReportIndexStoreV3({
      supportsTransactions: true,
      exec: (sql) => {
        if (isWriteSql(sql)) histWrites += 1;
        histSqlite.exec(sql);
      },
      run: (sql, params = []) => {
        if (isWriteSql(sql)) histWrites += 1;
        const r = histSqlite.prepare(sql).run(...(params as (string | number | null | Uint8Array)[]));
        return { changes: Number(r.changes ?? 0) };
      },
      all: <T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []): T[] =>
        histSqlite.prepare(sql).all(...(params as (string | number | null | Uint8Array)[])) as T[],
      first: <T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []): T | null =>
        (histSqlite.prepare(sql).get(...(params as (string | number | null | Uint8Array)[])) as T | undefined) ?? null
    });
    await histStore.init();
    const histCounts = histStore.expectedChildRowCounts(histSerialized.report);
    await writeFile(
      path.join(histDir, "manifest.json"),
      JSON.stringify({
        schemaVersion: 1,
        generatedAt: "2026-10-15T10:10:00.000Z",
        reports: [
          {
            reportId: histReport.reportId,
            canonicalDomain: histReport.canonicalDomain,
            scannedAt: histReport.scannedAt,
            file: `reports/${histReport.reportId}.json`,
            sha256: createHash("sha256").update(histSerialized.serialized, "utf8").digest("hex"),
            bytes: Buffer.byteLength(histSerialized.serialized, "utf8"),
            reportDigest: reportV3Digest(histSerialized.report),
            entityCount: histCounts.entityCount,
            beaconCount: histCounts.beaconCount
          }
        ]
      }),
      "utf8"
    );

    const h1 = await hydrateV3SeedCorpus(histStore, histDir);
    assert.deepEqual(h1, { hydrated: 1, skipped: 0, rejected: 0 });
    const histMeta = await histStore.getReportMeta(histReport.reportId);
    assert.ok(histMeta);
    assert.equal(histMeta.derivedCountsVersion, undefined, "historical sbl-v3.0.0 row omits derivedCountsVersion when SQL column is NULL");
    const histState = (await histStore.listIndexedReportStates()).get(histReport.reportId);
    assert.equal(histState?.derivedCountsVersion, null, "historical sbl-v3.0.0 row intentionally keeps NULL derivedCountsVersion");
    assert.equal(histMeta.cnameProbeStatus, "complete");

    histWrites = 0;
    const h2 = await hydrateV3SeedCorpus(histStore, histDir);
    assert.deepEqual(h2, { hydrated: 0, skipped: 1, rejected: 0 });
    assert.equal(histWrites, 0, "second hydration with intentional NULL derivedCountsVersion must perform zero SQL writes");
  } finally {
    fresh.close();
    if (upgClose) upgClose();
    histSqlite.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("F20: immutable watermarks resist paused-PUT backward overwrites across two SQLite indexes and paginate across legacy migration", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-f20-paused-put-"));
  const oldSeedDir = path.join(dir, "seed-old");
  const newSeedDir = path.join(dir, "seed-new");
  await mkdir(path.join(oldSeedDir, "reports"), { recursive: true });
  await mkdir(path.join(newSeedDir, "reports"), { recursive: true });

  const retired = serializePublicSeedReportV3(
    makeReport({
      reportId: "20261101-11111111111111111111111111111111",
      canonicalDomain: "retired-put.example",
      scannedAt: "2026-11-01T00:00:00.000Z"
    })
  );
  const kept = serializePublicSeedReportV3(
    makeReport({
      reportId: "20261102-22222222222222222222222222222222",
      canonicalDomain: "kept-put.example",
      scannedAt: "2026-11-02T00:00:00.000Z"
    })
  );
  await writeFile(path.join(oldSeedDir, "reports", `${retired.report.reportId}.json`), retired.serialized, "utf8");
  await writeFile(path.join(oldSeedDir, "reports", `${kept.report.reportId}.json`), kept.serialized, "utf8");
  await writeFile(path.join(newSeedDir, "reports", `${kept.report.reportId}.json`), kept.serialized, "utf8");

  const idxA = await openNodeSqliteReportIndex(path.join(dir, "a.sqlite"));
  const idxB = await openNodeSqliteReportIndex(path.join(dir, "b.sqlite"));
  const idxC = await openNodeSqliteReportIndex(path.join(dir, "c.sqlite"));

  try {
    const writeManifest = async (targetDir: string, generatedAt: string, items: Array<typeof retired>) => {
      await writeFile(
        path.join(targetDir, "manifest.json"),
        JSON.stringify({
          schemaVersion: 1,
          generatedAt,
          reports: items.map((item) => {
            const counts = idxA.store.expectedChildRowCounts(item.report);
            return {
              reportId: item.report.reportId,
              canonicalDomain: item.report.canonicalDomain,
              scannedAt: item.report.scannedAt,
              file: `reports/${item.report.reportId}.json`,
              sha256: createHash("sha256").update(item.serialized, "utf8").digest("hex"),
              bytes: Buffer.byteLength(item.serialized, "utf8"),
              reportDigest: reportV3Digest(item.report),
              entityCount: counts.entityCount,
              beaconCount: counts.beaconCount
            };
          })
        }),
        "utf8"
      );
    };
    await writeManifest(oldSeedDir, "2026-11-01T12:00:00.000Z", [retired, kept]);
    await writeManifest(newSeedDir, "2026-11-05T12:00:00.000Z", [kept]);

    // Shared in-memory R2 store supporting paginated listKeys (pageSize = 2).
    const objects = new Map<string, string>();
    const makeSharedR2 = (pageSize = 100): BlobStoreV3 => ({
      async putJson(key, body) {
        objects.set(key, body);
      },
      async getJson(key) {
        return objects.get(key) ?? null;
      },
      async putBinary() {},
      async getBinary() {
        return null;
      },
      async delete(key) {
        objects.delete(key);
      },
      async listKeys(prefix, opts) {
        const limit = Math.min(pageSize, opts?.limit ?? pageSize);
        const all = [...objects.keys()]
          .filter((k) => k.startsWith(prefix))
          .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
        const filtered = opts?.cursor ? all.filter((k) => k > opts.cursor!) : all;
        const page = filtered.slice(0, limit);
        return {
          keys: page,
          ...(filtered.length > page.length && page.length > 0 ? { cursor: page[page.length - 1] } : {})
        };
      }
    });
    const sharedR2 = makeSharedR2(100);

    // Pause container A right before its watermark PUT, let container B finish on
    // independent index B, then resume container A's PUT.
    let signalAPaused!: () => void;
    let releaseA!: () => void;
    const aPaused = new Promise<void>((r) => {
      signalAPaused = r;
    });
    const allowA = new Promise<void>((r) => {
      releaseA = r;
    });
    let pauseOnce = true;
    const pausingR2ForA: BlobStoreV3 = {
      ...sharedR2,
      async putJson(key, body) {
        if (pauseOnce && (key.startsWith(SEED_MANIFEST_WATERMARK_PREFIX_V3) || key === SEED_MANIFEST_WATERMARK_BLOB_KEY_V3)) {
          pauseOnce = false;
          signalAPaused();
          await allowA;
        }
        return sharedR2.putJson(key, body);
      }
    };

    const hydrateA = hydrateV3SeedCorpus(idxA.store, oldSeedDir, pausingR2ForA);
    await aPaused;
    await hydrateV3SeedCorpus(idxB.store, newSeedDir, sharedR2);
    const wmAfterB = await readSharedSeedWatermarkV3(sharedR2);
    assert.equal(wmAfterB?.effectiveAt, "2026-11-05T12:00:00.000Z");

    // Resume A: even if an older binary also overwrote the legacy single key backward,
    // the immutable generation key preserves T2 and retired seed stays unreadable.
    releaseA();
    await hydrateA;
    await sharedR2.putJson(
      SEED_MANIFEST_WATERMARK_BLOB_KEY_V3,
      JSON.stringify({
        schemaVersion: 1,
        effectiveAt: "2026-11-02T00:00:00.000Z",
        manifestReportIds: [retired.report.reportId, kept.report.reportId]
      })
    );

    const wmAfterAResumes = await readSharedSeedWatermarkV3(sharedR2);
    assert.equal(wmAfterAResumes?.effectiveAt, "2026-11-05T12:00:00.000Z");
    assert.deepEqual(wmAfterAResumes?.manifestReportIds, [kept.report.reportId]);

    const ctxA = {
      reportIndex: idxA.store,
      seedDir: oldSeedDir,
      blobStore: createLayeredBlobStoreV3(sharedR2, createReadOnlySeedBlobStoreV3(oldSeedDir))
    };
    assert.equal(
      await loadServableReportV3(ctxA, retired.report.reportId, Date.parse("2026-11-06T00:00:00.000Z")),
      null,
      "retired seed must stay unreadable on old instance A after paused PUT resumes"
    );

    // Fresh container C booting with old seedDir must skip retired seed and refuse to read it.
    await hydrateV3SeedCorpus(idxC.store, oldSeedDir, sharedR2);
    assert.equal(await idxC.store.getReportMeta(retired.report.reportId), null);
    const ctxC = {
      reportIndex: idxC.store,
      seedDir: oldSeedDir,
      blobStore: createLayeredBlobStoreV3(sharedR2, createReadOnlySeedBlobStoreV3(oldSeedDir))
    };
    assert.equal(await loadServableReportV3(ctxC, retired.report.reportId), null);

    // Paginated migration test (pageSize = 2 across 5+ keys, corrupt newest key, and legacy key).
    const pagedR2 = makeSharedR2(2);
    const k1 = seedManifestWatermarkBlobKeyV3("2026-11-01T00:00:00.000Z", ["20261101-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]);
    const k2 = seedManifestWatermarkBlobKeyV3("2026-11-03T00:00:00.000Z", ["20261103-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]);
    const k3 = seedManifestWatermarkBlobKeyV3("2026-11-07T00:00:00.000Z", ["20261107-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]);
    const kCorruptNewest = `${SEED_MANIFEST_WATERMARK_PREFIX_V3}${String(Date.parse("2026-12-31T00:00:00.000Z")).padStart(16, "0")}-deadbeefdeadbeef.json`;
    await pagedR2.putJson(k1, JSON.stringify({ schemaVersion: 1, effectiveAt: "2026-11-01T00:00:00.000Z", manifestReportIds: ["20261101-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"] }));
    await pagedR2.putJson(k2, JSON.stringify({ schemaVersion: 1, effectiveAt: "2026-11-03T00:00:00.000Z", manifestReportIds: ["20261103-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"] }));
    await pagedR2.putJson(k3, JSON.stringify({ schemaVersion: 1, effectiveAt: "2026-11-07T00:00:00.000Z", manifestReportIds: ["20261107-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"] }));
    await pagedR2.putJson(kCorruptNewest, "{corrupt-json");

    // Must paginate past k1/k2/k3/kCorruptNewest, skip corrupt newest, and select k3.
    const pagedBest = await readSharedSeedWatermarkV3(pagedR2);
    assert.equal(pagedBest?.effectiveAt, "2026-11-07T00:00:00.000Z");

    // During migration when legacy single key is newer than all prefix keys, legacy key wins.
    await pagedR2.putJson(
      SEED_MANIFEST_WATERMARK_BLOB_KEY_V3,
      JSON.stringify({ schemaVersion: 1, effectiveAt: "2026-11-09T00:00:00.000Z", manifestReportIds: ["20261109-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"] })
    );
    const legacyWins = await readSharedSeedWatermarkV3(pagedR2);
    assert.equal(legacyWins?.effectiveAt, "2026-11-09T00:00:00.000Z");

    // On an exact timestamp tie, generation-keyed entry wins over legacy key.
    await writeSharedSeedWatermarkV3(pagedR2, "2026-11-09T00:00:00.000Z", ["20261109-cccccccccccccccccccccccccccccccc"]);
    await pagedR2.putJson(
      SEED_MANIFEST_WATERMARK_BLOB_KEY_V3,
      JSON.stringify({ schemaVersion: 1, effectiveAt: "2026-11-09T00:00:00.000Z", manifestReportIds: ["20261109-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"] })
    );
    const tieWinner = await readSharedSeedWatermarkV3(pagedR2);
    assert.deepEqual(tieWinner?.manifestReportIds, ["20261109-cccccccccccccccccccccccccccccccc"]);
  } finally {
    idxA.close();
    idxB.close();
    idxC.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("F20: two writers sharing transactionless D1 preserve newer corrected bytes, index row, and child records under the same report ID", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-f20-d1-same-id-"));
  const oldSeedDir = path.join(dir, "seed-old");
  const newSeedDir = path.join(dir, "seed-new");
  await mkdir(path.join(oldSeedDir, "reports"), { recursive: true });
  await mkdir(path.join(newSeedDir, "reports"), { recursive: true });

  const sharedId = "20261205-55555555555555555555555555555555";
  const visit = {
    reportId: sharedId,
    canonicalDomain: "same-id.example",
    scannedAt: "2026-12-05T10:00:00.000Z"
  };
  const baseV0 = makeReport(visit);
  const oldRevision = makeReport({
    ...visit,
    topEntities: [{ entity: "OldTracker", parentOrg: "OldCorp", category: "advertising", requests: 2, domains: 1 }],
    beacons: [
      {
        platform: "OldBeacon",
        product: "OldBeacon",
        format: "generic",
        endpointHost: "old.tracker.example",
        firstPartyEndpoint: false,
        serverSideTagging: false,
        events: ["page_view"],
        scrollDepths: [],
        consentModeSignals: [],
        identifierCategories: [],
        phases: ["passive-load"],
        requests: 1,
        complete: true
      }
    ]
  });
  oldRevision.finalUrl = "https://same-id.example/old-revision";

  const newRevision = makeReport({
    ...visit,
    topEntities: [{ entity: "CorrectedTracker", parentOrg: "CorrectedCorp", category: "analytics", requests: 5, domains: 2 }],
    beacons: [
      {
        platform: "Google Analytics 4",
        product: "GA4",
        format: "ga4",
        endpointHost: "www.google-analytics.com",
        firstPartyEndpoint: false,
        serverSideTagging: false,
        events: ["page_view"],
        scrollDepths: [],
        consentModeSignals: [],
        identifierCategories: [],
        phases: ["passive-load"],
        requests: 3,
        complete: true
      }
    ]
  });
  newRevision.finalUrl = "https://same-id.example/corrected-revision";

  const oldSeed = serializePublicSeedReportV3(oldRevision);
  const newSeed = serializePublicSeedReportV3(newRevision);
  const newDigest = reportV3Digest(newSeed.report);
  await writeFile(path.join(oldSeedDir, "reports", `${sharedId}.json`), oldSeed.serialized, "utf8");
  await writeFile(path.join(newSeedDir, "reports", `${sharedId}.json`), newSeed.serialized, "utf8");

  const sharedSqlite = new DatabaseSync(":memory:");
  const sharedR2 = createFsBlobStoreV3(path.join(dir, "shared-r2"));

  let pauseOldD1Once = true;
  let signalOldPaused!: () => void;
  let releaseOld!: () => void;
  const oldPaused = new Promise<void>((r) => {
    signalOldPaused = r;
  });
  const allowOld = new Promise<void>((r) => {
    releaseOld = r;
  });

  const makeSharedD1 = (pauseBeforeInsert: boolean) =>
    new D1ReportIndexStoreV3({
      supportsTransactions: false,
      exec: async (sql) => {
        sharedSqlite.exec(sql);
      },
      all: async <T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []): Promise<T[]> =>
        sharedSqlite.prepare(sql).all(...(params as (string | number | null | Uint8Array)[])) as T[],
      first: async <T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []): Promise<T | null> =>
        (sharedSqlite.prepare(sql).get(...(params as (string | number | null | Uint8Array)[])) as T | undefined) ?? null,
      run: async (sql: string, params: readonly unknown[] = []): Promise<{ changes: number }> => {
        if (pauseBeforeInsert && pauseOldD1Once && /INSERT OR REPLACE INTO reports/i.test(sql)) {
          pauseOldD1Once = false;
          signalOldPaused();
          await allowOld;
        }
        const res = sharedSqlite.prepare(sql).run(...(params as (string | number | null | Uint8Array)[]));
        return { changes: Number(res.changes ?? 0) };
      }
    });

  try {
    const newD1 = makeSharedD1(false);
    const oldD1 = makeSharedD1(true);
    await newD1.init();

    // Seed initial pre-correction state in D1 + R2 so both writers have work to sync on sharedId.
    const v0Seed = serializePublicSeedReportV3(baseV0);
    await sharedR2.putJson(reportBlobKeyV3(sharedId), v0Seed.serialized);
    await newD1.indexReport(v0Seed.report, { r2Key: reportBlobKeyV3(sharedId), visibility: "corpus" });

    const writeManifest = async (targetDir: string, generatedAt: string, item: typeof oldSeed) => {
      const counts = newD1.expectedChildRowCounts(item.report);
      await writeFile(
        path.join(targetDir, "manifest.json"),
        JSON.stringify({
          schemaVersion: 1,
          generatedAt,
          reports: [
            {
              reportId: sharedId,
              canonicalDomain: item.report.canonicalDomain,
              scannedAt: item.report.scannedAt,
              file: `reports/${sharedId}.json`,
              sha256: createHash("sha256").update(item.serialized, "utf8").digest("hex"),
              bytes: Buffer.byteLength(item.serialized, "utf8"),
              reportDigest: reportV3Digest(item.report),
              entityCount: counts.entityCount,
              beaconCount: counts.beaconCount
            }
          ]
        }),
        "utf8"
      );
    };
    await writeManifest(oldSeedDir, "2026-12-05T11:00:00.000Z", oldSeed);
    await writeManifest(newSeedDir, "2026-12-06T11:00:00.000Z", newSeed);

    // Pause older writer A right before D1 INSERT on sharedId.
    const oldRun = hydrateV3SeedCorpus(oldD1, oldSeedDir, sharedR2);
    await oldPaused;

    // Newer writer B publishes corrected content under the same reportId.
    const newRes = await hydrateV3SeedCorpus(newD1, newSeedDir, sharedR2);
    assert.deepEqual(newRes, { hydrated: 1, skipped: 0, rejected: 0 });

    // Resume older writer A; it must not overwrite newer bytes, index row, or child rows.
    releaseOld();
    await oldRun;

    const meta = await newD1.getReportMeta(sharedId);
    assert.ok(meta, "corrected index row must remain present");
    assert.equal(meta.reportDigest, newDigest);
    assert.equal(meta.r2Key, reportDigestBlobKeyV3(sharedId, newDigest));
    assert.equal(meta.finalUrl, "https://same-id.example/corrected-revision");

    const entityRows = (
      sharedSqlite
        .prepare(`SELECT entity, request_count FROM report_entities WHERE report_id = ?`)
        .all(sharedId) as Array<{ entity: string; request_count: number }>
    ).map((r) => ({ entity: r.entity, request_count: r.request_count }));
    const beaconRows = (
      sharedSqlite
        .prepare(`SELECT platform, endpoint_host FROM report_beacons WHERE report_id = ?`)
        .all(sharedId) as Array<{ platform: string; endpoint_host: string }>
    ).map((r) => ({ platform: r.platform, endpoint_host: r.endpoint_host }));
    assert.deepEqual(entityRows, [{ entity: "CorrectedTracker", request_count: 5 }]);
    assert.deepEqual(beaconRows, [{ platform: "Google Analytics 4", endpoint_host: "www.google-analytics.com" }]);

    // Fresh reader with no local seedDir AND reader with older seedDir must both read the newer bytes.
    const freshReader = await loadServableReportV3(
      { blobStore: sharedR2, reportIndex: newD1, seedDir: null },
      sharedId,
      Date.parse("2026-12-07T00:00:00.000Z")
    );
    assert.ok(freshReader);
    assert.equal(reportV3Digest(freshReader.report), newDigest);
    assert.equal(freshReader.report.finalUrl, "https://same-id.example/corrected-revision");

    const olderSeedReader = await loadServableReportV3(
      {
        blobStore: createLayeredBlobStoreV3(sharedR2, createReadOnlySeedBlobStoreV3(oldSeedDir)),
        reportIndex: newD1,
        seedDir: oldSeedDir
      },
      sharedId,
      Date.parse("2026-12-07T00:00:00.000Z")
    );
    assert.ok(olderSeedReader);
    assert.equal(reportV3Digest(olderSeedReader.report), newDigest);
    assert.equal(olderSeedReader.report.finalUrl, "https://same-id.example/corrected-revision");
  } finally {
    sharedSqlite.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("F20: older container with its own SQLite index serves corrected same-ID bytes and operator-published corpus reports while refusing retired seeds", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-f20-own-sqlite-"));
  const oldSeedDir = path.join(dir, "seed-old");
  const newSeedDir = path.join(dir, "seed-new");
  await mkdir(path.join(oldSeedDir, "reports"), { recursive: true });
  await mkdir(path.join(newSeedDir, "reports"), { recursive: true });

  const sharedId = "20261110-11112222333344445555666677778888";
  const retiredId = "20261110-99990000111122223333444455556666";
  const operatorId = "20261110-aaaa1111bbbb2222cccc3333dddd4444";

  const oldSharedBase = makeReport({
    reportId: sharedId,
    canonicalDomain: "corrected-sqlite.example",
    scannedAt: "2026-11-10T10:00:00.000Z"
  });
  oldSharedBase.finalUrl = "https://corrected-sqlite.example/stale-v1";
  const oldShared = serializePublicSeedReportV3(oldSharedBase);

  const newSharedBase = structuredClone(oldSharedBase);
  newSharedBase.finalUrl = "https://corrected-sqlite.example/corrected-v2";
  const newShared = serializePublicSeedReportV3(newSharedBase);
  const newSharedDigest = reportV3Digest(newShared.report);

  const retiredSeed = serializePublicSeedReportV3(
    makeReport({
      reportId: retiredId,
      canonicalDomain: "retired-sqlite.example",
      scannedAt: "2026-11-10T09:00:00.000Z"
    })
  );

  const operatorReport = serializePublicSeedReportV3(
    makeReport({
      reportId: operatorId,
      canonicalDomain: "operator-published.example",
      scannedAt: "2026-11-10T08:00:00.000Z"
    })
  );

  await writeFile(path.join(oldSeedDir, "reports", `${sharedId}.json`), oldShared.serialized, "utf8");
  await writeFile(path.join(oldSeedDir, "reports", `${retiredId}.json`), retiredSeed.serialized, "utf8");
  await writeFile(path.join(newSeedDir, "reports", `${sharedId}.json`), newShared.serialized, "utf8");

  const idxA = await openNodeSqliteReportIndex(path.join(dir, "container-a.sqlite"));
  const idxB = await openNodeSqliteReportIndex(path.join(dir, "container-b.sqlite"));
  const sharedR2 = createFsBlobStoreV3(path.join(dir, "shared-r2"));

  try {
    const writeManifest = async (
      targetDir: string,
      generatedAt: string,
      items: Array<typeof oldShared>
    ) => {
      await writeFile(
        path.join(targetDir, "manifest.json"),
        JSON.stringify({
          schemaVersion: 1,
          generatedAt,
          reports: items.map((item) => {
            const counts = idxA.store.expectedChildRowCounts(item.report);
            return {
              reportId: item.report.reportId,
              canonicalDomain: item.report.canonicalDomain,
              scannedAt: item.report.scannedAt,
              file: `reports/${item.report.reportId}.json`,
              sha256: createHash("sha256").update(item.serialized, "utf8").digest("hex"),
              bytes: Buffer.byteLength(item.serialized, "utf8"),
              reportDigest: reportV3Digest(item.report),
              entityCount: counts.entityCount,
              beaconCount: counts.beaconCount
            };
          })
        }),
        "utf8"
      );
    };

    await writeManifest(oldSeedDir, "2026-11-10T11:00:00.000Z", [oldShared, retiredSeed]);
    await writeManifest(newSeedDir, "2026-11-12T11:00:00.000Z", [newShared]);

    // 1. Older container A boots with oldSeedDir and hydrates its OWN local SQLite index.
    await hydrateV3SeedCorpus(idxA.store, oldSeedDir, sharedR2);

    // 2. Operator publishes a permanent corpus report directly to shared R2 + container A's index
    //    (never belonged to either oldSeedDir or newSeedDir).
    const opKey = await saveReportV3(sharedR2, operatorReport.report);
    await idxA.store.indexReport(operatorReport.report, {
      r2Key: opKey,
      visibility: "corpus",
      expiresAt: null
    });

    // 3. Newer container B boots with its own fresh SQLite index and newSeedDir (correcting sharedId
    //    and retiring retiredId), sharing only sharedR2.
    await hydrateV3SeedCorpus(idxB.store, newSeedDir, sharedR2);

    // Container A's OWN SQLite index still holds the stale v1 digest for sharedId!
    const staleMetaOnA = await idxA.store.getReportMeta(sharedId);
    assert.equal(staleMetaOnA?.reportDigest, reportV3Digest(oldShared.report));

    const ctxA = {
      blobStore: createLayeredBlobStoreV3(sharedR2, createReadOnlySeedBlobStoreV3(oldSeedDir)),
      reportIndex: idxA.store,
      seedDir: oldSeedDir
    };
    const readAt = Date.parse("2026-11-13T00:00:00.000Z");

    // (a) Reading sharedId through older container A's OWN SQLite index must serve the newer v2 bytes!
    const correctedReadOnA = await loadServableReportV3(ctxA, sharedId, readAt);
    assert.ok(correctedReadOnA, "corrected same-ID seed must remain readable through older container A");
    assert.equal(reportV3Digest(correctedReadOnA.report), newSharedDigest);
    assert.equal(correctedReadOnA.report.finalUrl, "https://corrected-sqlite.example/corrected-v2");

    // (b) Reading the operator-published corpus report (never in either manifest) through container A must succeed (not 404)!
    const operatorReadOnA = await loadServableReportV3(ctxA, operatorId, readAt);
    assert.ok(operatorReadOnA, "operator-published corpus report must not 404 on older container A");
    assert.equal(operatorReadOnA.visibility, "corpus");
    assert.equal(operatorReadOnA.report.reportId, operatorId);
    assert.equal(operatorReadOnA.report.canonicalDomain, "operator-published.example");

    // (c) Reading the genuinely retired seed through container A must still return null (404).
    const retiredReadOnA = await loadServableReportV3(ctxA, retiredId, readAt);
    assert.equal(retiredReadOnA, null, "genuinely retired seed must still be unreadable on older container A");
  } finally {
    idxA.close();
    idxB.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("F20: paused D1 retirement resuming after a newer generation reintroduces the report cannot delete its new child rows", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-f20-d1-reintroduce-"));
  const v1Dir = path.join(dir, "seed-v1");
  const v2Dir = path.join(dir, "seed-v2");
  const v3Dir = path.join(dir, "seed-v3");
  await mkdir(path.join(v1Dir, "reports"), { recursive: true });
  await mkdir(path.join(v2Dir, "reports"), { recursive: true });
  await mkdir(path.join(v3Dir, "reports"), { recursive: true });

  const reintroId = "20261120-abababababababababababababababab";
  const anchorId = "20261120-cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd";

  const anchorSeed = serializePublicSeedReportV3(
    makeReport({
      reportId: anchorId,
      canonicalDomain: "anchor-reintro.example",
      scannedAt: "2026-11-20T09:00:00.000Z"
    })
  );

  const visit = {
    reportId: reintroId,
    canonicalDomain: "reintroduced.example",
    scannedAt: "2026-11-20T10:00:00.000Z"
  };
  const v1Base = makeReport({
    ...visit,
    topEntities: [{ entity: "OldTrackerV1", parentOrg: "OldCorpV1", category: "advertising", requests: 2, domains: 1 }],
    beacons: [
      {
        platform: "OldBeaconV1",
        product: "OldBeaconV1",
        format: "generic",
        endpointHost: "v1.tracker.example",
        firstPartyEndpoint: false,
        serverSideTagging: false,
        events: ["page_view"],
        scrollDepths: [],
        consentModeSignals: [],
        identifierCategories: [],
        phases: ["passive-load"],
        requests: 1,
        complete: true
      }
    ]
  });
  const v1Seed = serializePublicSeedReportV3(v1Base);

  const v3Base = makeReport({
    ...visit,
    topEntities: [{ entity: "ReintroducedTrackerV3", parentOrg: "ReintroducedCorp", category: "analytics", requests: 6, domains: 2 }],
    beacons: [
      {
        platform: "Google Analytics 4",
        product: "GA4",
        format: "ga4",
        endpointHost: "www.google-analytics.com",
        firstPartyEndpoint: false,
        serverSideTagging: false,
        events: ["page_view"],
        scrollDepths: [],
        consentModeSignals: [],
        identifierCategories: [],
        phases: ["passive-load"],
        requests: 4,
        complete: true
      }
    ]
  });
  v3Base.finalUrl = "https://reintroduced.example/v3";
  const v3Seed = serializePublicSeedReportV3(v3Base);
  const v3Digest = reportV3Digest(v3Seed.report);

  await writeFile(path.join(v1Dir, "reports", `${anchorId}.json`), anchorSeed.serialized, "utf8");
  await writeFile(path.join(v1Dir, "reports", `${reintroId}.json`), v1Seed.serialized, "utf8");
  await writeFile(path.join(v2Dir, "reports", `${anchorId}.json`), anchorSeed.serialized, "utf8");
  await writeFile(path.join(v3Dir, "reports", `${anchorId}.json`), anchorSeed.serialized, "utf8");
  await writeFile(path.join(v3Dir, "reports", `${reintroId}.json`), v3Seed.serialized, "utf8");

  const sharedSqlite = new DatabaseSync(":memory:");
  const sharedR2 = createFsBlobStoreV3(path.join(dir, "shared-r2"));

  let markV2Paused!: () => void;
  let releaseV2!: () => void;
  const v2Paused = new Promise<void>((resolve) => {
    markV2Paused = resolve;
  });
  const v2Gate = new Promise<void>((resolve) => {
    releaseV2 = resolve;
  });
  let pausedOnce = false;

  const makeSharedD1 = (pauseBeforeEntityDelete: boolean) =>
    new D1ReportIndexStoreV3({
      supportsTransactions: false,
      exec: (sql) => {
        sharedSqlite.exec(sql);
      },
      run: async (sql, params = []) => {
        if (pauseBeforeEntityDelete && !pausedOnce && sql.includes("DELETE FROM report_entities")) {
          pausedOnce = true;
          markV2Paused();
          await v2Gate;
        }
        const r = sharedSqlite.prepare(sql).run(...(params as (string | number | null | Uint8Array)[]));
        return { changes: Number(r.changes ?? 0) };
      },
      all: <T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []): T[] =>
        sharedSqlite.prepare(sql).all(...(params as (string | number | null | Uint8Array)[])) as T[],
      first: <T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []): T | null =>
        (sharedSqlite.prepare(sql).get(...(params as (string | number | null | Uint8Array)[])) as T | undefined) ?? null
    });

  const d1V1 = makeSharedD1(false);
  const d1V2 = makeSharedD1(true);
  const d1V3 = makeSharedD1(false);

  try {
    await d1V1.init();
    const writeManifest = async (targetDir: string, generatedAt: string, items: Array<typeof anchorSeed>) => {
      await writeFile(
        path.join(targetDir, "manifest.json"),
        JSON.stringify({
          schemaVersion: 1,
          generatedAt,
          reports: items.map((item) => {
            const counts = d1V1.expectedChildRowCounts(item.report);
            return {
              reportId: item.report.reportId,
              canonicalDomain: item.report.canonicalDomain,
              scannedAt: item.report.scannedAt,
              file: `reports/${item.report.reportId}.json`,
              sha256: createHash("sha256").update(item.serialized, "utf8").digest("hex"),
              bytes: Buffer.byteLength(item.serialized, "utf8"),
              reportDigest: reportV3Digest(item.report),
              entityCount: counts.entityCount,
              beaconCount: counts.beaconCount
            };
          })
        }),
        "utf8"
      );
    };

    await writeManifest(v1Dir, "2026-11-20T11:00:00.000Z", [anchorSeed, v1Seed]);
    await writeManifest(v2Dir, "2026-11-21T11:00:00.000Z", [anchorSeed]);
    await writeManifest(v3Dir, "2026-11-22T11:00:00.000Z", [anchorSeed, v3Seed]);

    // 1. V1 hydrates both anchorId and reintroId.
    await hydrateV3SeedCorpus(d1V1, v1Dir, sharedR2);

    // 2. V2 retires reintroId through the normal hydration retirement path and pauses
    //    after deleting the V1 parent row, right before deleting report_entities.
    const v2Run = hydrateV3SeedCorpus(d1V2, v2Dir, sharedR2);
    await v2Paused;

    // 3. While V2 is paused mid-retirement, V3 advances the watermark and reintroduces reintroId.
    const v3Res = await hydrateV3SeedCorpus(d1V3, v3Dir, sharedR2);
    assert.equal(v3Res.hydrated, 1);

    // 4. Resume paused V2 retirement; its fenced child-table DELETEs must NOT wipe V3's child rows!
    releaseV2();
    await v2Run;

    const meta = await d1V3.getReportMeta(reintroId);
    assert.ok(meta, "reintroduced V3 report row must remain intact");
    assert.equal(meta.reportDigest, v3Digest);
    assert.equal(meta.finalUrl, "https://reintroduced.example/v3");

    const entityRows = (
      sharedSqlite
        .prepare(`SELECT entity, request_count FROM report_entities WHERE report_id = ?`)
        .all(reintroId) as Array<{ entity: string; request_count: number }>
    ).map((r) => ({ entity: r.entity, request_count: r.request_count }));
    const beaconRows = (
      sharedSqlite
        .prepare(`SELECT platform, endpoint_host FROM report_beacons WHERE report_id = ?`)
        .all(reintroId) as Array<{ platform: string; endpoint_host: string }>
    ).map((r) => ({ platform: r.platform, endpoint_host: r.endpoint_host }));
    assert.deepEqual(entityRows, [{ entity: "ReintroducedTrackerV3", request_count: 6 }]);
    assert.deepEqual(beaconRows, [{ platform: "Google Analytics 4", endpoint_host: "www.google-analytics.com" }]);

    const served = await loadServableReportV3(
      {
        blobStore: createLayeredBlobStoreV3(sharedR2, createReadOnlySeedBlobStoreV3(v3Dir)),
        reportIndex: d1V3,
        seedDir: v3Dir
      },
      reintroId,
      Date.parse("2026-11-23T00:00:00.000Z")
    );
    assert.ok(served);
    assert.equal(reportV3Digest(served.report), v3Digest);
    assert.equal(served.report.finalUrl, "https://reintroduced.example/v3");
  } finally {
    sharedSqlite.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("F20: interrupted publication preserves previously published report on blob upload failure and converges two independent readers after shared watermark retry", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-f20-interrupted-"));
  const v1Dir = path.join(dir, "seed-v1");
  const v2Dir = path.join(dir, "seed-v2");
  await mkdir(path.join(v1Dir, "reports"), { recursive: true });
  await mkdir(path.join(v2Dir, "reports"), { recursive: true });

  const unchangedId = "20261124-11111111111111111111111111111111";
  const targetId = "20261124-22222222222222222222222222222222";

  const unchangedSeed = serializePublicSeedReportV3(
    makeReport({
      reportId: unchangedId,
      canonicalDomain: "unchanged-anchor.example",
      scannedAt: "2026-11-24T10:00:00.000Z"
    })
  );
  const v1Base = makeReport({
    reportId: targetId,
    canonicalDomain: "interrupted-pub.example",
    scannedAt: "2026-11-24T10:00:00.000Z"
  });
  v1Base.finalUrl = "https://interrupted-pub.example/v1";
  const v1Seed = serializePublicSeedReportV3(v1Base);
  const v1Digest = reportV3Digest(v1Seed.report);

  const v2Base = structuredClone(v1Base);
  v2Base.finalUrl = "https://interrupted-pub.example/v2-corrected";
  const v2Seed = serializePublicSeedReportV3(v2Base);
  const v2Digest = reportV3Digest(v2Seed.report);
  assert.notEqual(v1Digest, v2Digest);

  await writeFile(path.join(v1Dir, "reports", `${unchangedId}.json`), unchangedSeed.serialized, "utf8");
  await writeFile(path.join(v1Dir, "reports", `${targetId}.json`), v1Seed.serialized, "utf8");
  await writeFile(path.join(v2Dir, "reports", `${unchangedId}.json`), unchangedSeed.serialized, "utf8");
  await writeFile(path.join(v2Dir, "reports", `${targetId}.json`), v2Seed.serialized, "utf8");

  const backingR2 = createFsBlobStoreV3(path.join(dir, "shared-r2"));
  let failCorrectedBlobUpload = false;
  let failWatermarkUpload = false;
  const faultR2: BlobStoreV3 = {
    getJson: (k) => backingR2.getJson(k),
    putJson: async (k, body) => {
      if (failCorrectedBlobUpload && k.includes(v2Digest)) {
        throw new Error("simulated transient R2 failure uploading corrected report blob");
      }
      if (failWatermarkUpload && k.startsWith("v3/meta/seed-manifest-watermark")) {
        throw new Error("simulated transient R2 failure uploading shared seed generation marker");
      }
      return backingR2.putJson(k, body);
    },
    getBinary: (k) => backingR2.getBinary(k),
    putBinary: (k, b, ct) => backingR2.putBinary(k, b, ct),
    delete: (k) => backingR2.delete(k),
    listKeys: (p, opts) => backingR2.listKeys!(p, opts)
  };

  const readerA = await openNodeSqliteReportIndex(path.join(dir, "reader-a.sqlite"));
  const readerB = await openNodeSqliteReportIndex(path.join(dir, "reader-b.sqlite"));

  try {
    const writeManifest = async (targetDir: string, generatedAt: string, items: Array<typeof v1Seed>) => {
      await writeFile(
        path.join(targetDir, "manifest.json"),
        JSON.stringify({
          schemaVersion: 1,
          generatedAt,
          reports: items.map((item) => {
            const counts = readerA.store.expectedChildRowCounts(item.report);
            return {
              reportId: item.report.reportId,
              canonicalDomain: item.report.canonicalDomain,
              scannedAt: item.report.scannedAt,
              file: `reports/${item.report.reportId}.json`,
              sha256: createHash("sha256").update(item.serialized, "utf8").digest("hex"),
              bytes: Buffer.byteLength(item.serialized, "utf8"),
              reportDigest: reportV3Digest(item.report),
              entityCount: counts.entityCount,
              beaconCount: counts.beaconCount
            };
          })
        }),
        "utf8"
      );
    };
    await writeManifest(v1Dir, "2026-11-24T11:00:00.000Z", [unchangedSeed, v1Seed]);
    await writeManifest(v2Dir, "2026-11-25T11:00:00.000Z", [unchangedSeed, v2Seed]);

    // 1. Publish V1 cleanly across shared R2 and both independent SQLite indexes.
    await backingR2.putJson(reportBlobKeyV3(targetId), v1Seed.serialized);
    await hydrateV3SeedCorpus(readerA.store, v1Dir, faultR2);
    await hydrateV3SeedCorpus(readerB.store, v1Dir, faultR2);

    const ctxA = {
      blobStore: createLayeredBlobStoreV3(faultR2, createReadOnlySeedBlobStoreV3(v1Dir)),
      reportIndex: readerA.store,
      seedDir: v1Dir
    };
    const ctxB = {
      blobStore: createLayeredBlobStoreV3(faultR2, createReadOnlySeedBlobStoreV3(v2Dir)),
      reportIndex: readerB.store,
      seedDir: v2Dir
    };

    // 2. Case A: Corrected report blob fails to upload on Reader B while unchangedId succeeds/skips.
    //    Previously published V1 MUST remain readable on both Reader A and Reader B, and shared
    //    watermark must NOT advertise the un-uploaded V2 digest.
    failCorrectedBlobUpload = true;
    const blobFailRes = await hydrateV3SeedCorpus(readerB.store, v2Dir, faultR2);
    assert.equal(blobFailRes.rejected, 1, "failed blob upload must record rejected=1");
    const wmAfterBlobFail = await readSharedSeedWatermarkV3(backingR2);
    assert.equal(wmAfterBlobFail?.effectiveAt, "2026-11-24T11:00:00.000Z");
    assert.equal(wmAfterBlobFail?.manifestReportDigests?.[targetId], v1Digest);

    const readAAfterBlobFail = await loadServableReportV3(ctxA, targetId, Date.parse("2026-11-26T00:00:00.000Z"));
    const readBAfterBlobFail = await loadServableReportV3(ctxB, targetId, Date.parse("2026-11-26T00:00:00.000Z"));
    assert.ok(readAAfterBlobFail, "Reader A must still serve previously published V1 after V2 upload failure");
    assert.ok(readBAfterBlobFail, "Reader B must still serve previously published V1 after V2 upload failure");
    assert.equal(reportV3Digest(readAAfterBlobFail.report), v1Digest);
    assert.equal(reportV3Digest(readBAfterBlobFail.report), v1Digest);
    assert.equal(readAAfterBlobFail.report.finalUrl, "https://interrupted-pub.example/v1");
    assert.equal(readBAfterBlobFail.report.finalUrl, "https://interrupted-pub.example/v1");

    // 3. Case B: Corrected blob upload recovers, but shared generation marker upload fails.
    failCorrectedBlobUpload = false;
    failWatermarkUpload = true;
    await hydrateV3SeedCorpus(readerB.store, v2Dir, faultR2);
    // Local Reader B indexed V2, while shared watermark and published-marker metadata stay at V1.
    assert.equal((await readerB.store.getReportMeta(targetId))?.reportDigest, v2Digest);
    assert.equal((await readSharedSeedWatermarkV3(backingR2))?.effectiveAt, "2026-11-24T11:00:00.000Z");
    assert.equal(
      await readerB.store.getSeedSharedWatermarkPublishedAt(),
      "2026-11-24T11:00:00.000Z",
      "failed shared generation marker upload must not mark the new generation as published"
    );

    // 4. Storage recovers; retry hydration on Reader B. Warm fast-skip MUST NOT skip
    //    because the shared watermark was not durably published yet.
    failWatermarkUpload = false;
    const retryRes = await hydrateV3SeedCorpus(readerB.store, v2Dir, faultR2);
    assert.equal(retryRes.rejected, 0);
    const wmAfterRetry = await readSharedSeedWatermarkV3(backingR2);
    assert.equal(wmAfterRetry?.effectiveAt, "2026-11-25T11:00:00.000Z");
    assert.equal(wmAfterRetry?.manifestReportDigests?.[targetId], v2Digest);
    assert.equal(await readerB.store.getSeedSharedWatermarkPublishedAt(), "2026-11-25T11:00:00.000Z");

    // Both independent readers (Reader A with its own older SQLite index + V1 seedDir,
    // and Reader B with V2 index + seedDir) must now converge on the corrected V2 digest!
    const readAConverged = await loadServableReportV3(ctxA, targetId, Date.parse("2026-11-26T00:00:00.000Z"));
    const readBConverged = await loadServableReportV3(ctxB, targetId, Date.parse("2026-11-26T00:00:00.000Z"));
    assert.ok(readAConverged && readBConverged);
    assert.equal(reportV3Digest(readAConverged.report), v2Digest);
    assert.equal(reportV3Digest(readBConverged.report), v2Digest);
    assert.equal(readAConverged.report.finalUrl, "https://interrupted-pub.example/v2-corrected");
    assert.equal(readBConverged.report.finalUrl, "https://interrupted-pub.example/v2-corrected");
  } finally {
    readerA.close();
    readerB.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("F03: retained pre-upgrade rows keep domain placeholders searchable as entities without attributing ownership", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-f03-retained-outside-seeds-"));
  const dbPath = path.join(dir, "v3-index.sqlite");
  const opened = await openNodeSqliteReportIndex(dbPath);
  const rawDb = new DatabaseSync(dbPath);
  try {
    // Preserve the original 18-site distribution independently of weekly
    // rotation. Seven sites have both the placeholder and an identified owner.
    for (let i = 0; i < 18; i++) {
      const topEntities: ScanReportV3["leadArm"]["summary"]["topEntities"] = [];
      if (i < 13) {
        topEntities.push({ entity: "Google Analytics", parentOrg: "Alphabet", category: "analytics", requests: 3, domains: 1 });
      }
      if (i < 7) {
        topEntities.push({ entity: "google.com", parentOrg: "google.com", category: "other", requests: 1, domains: 1 });
      }
      const seed = makeReport({
        reportId: `20261210-${i.toString(16).padStart(32, "0")}`,
        canonicalDomain: `seed-${i}.example`,
        scannedAt: "2026-12-10T12:00:00.000Z",
        topEntities
      });
      seed.provenance.scannerVersion = "sbl-v3.3.0";
      seed.leadArm.network = []; // The historical index had only the per-entity summaries.
      seed.leadArm.summary.distinctParentOrgs = i < 13 ? 1 : 0;
      if (i >= 10) seed.leadArm.probes.cname = { status: "partial", reason: "worker-requests-unobserved" };
      await opened.store.indexReport(seed, { r2Key: reportBlobKeyV3(seed.reportId), visibility: "corpus" });
    }
    const initial = await opened.store.getCorpusOverviewStats();
    assert.equal(initial.distinctSites, 18);
    assert.equal(initial.measuredCnameSites, 10);
    assert.equal(initial.topParentOrgs.find((p) => p.parentOrg === "Alphabet")?.siteCount, 13);
    assert.equal((await opened.store.queryCorpus({ entity: "google.com" })).total, 7);

    // F10: an older snapshot lacks a CNAME denominator even when other
    // probes are complete. Do not depend on refreshed sites loading cleanly.
    const { buildCorpusSummaryCardsV3 } = loadTsxModule<{
      buildCorpusSummaryCardsV3: (stats: CorpusOverviewStatsV3) => Array<{ value: string; label: string; sub: string }>;
    }>("app/_components/v3/CorpusSummaryCardsV3.tsx");
    const legacyStatsWithoutCname = { ...initial };
    delete legacyStatsWithoutCname.measuredCnameSites;
    const legacyCards = buildCorpusSummaryCardsV3(legacyStatsWithoutCname);
    assert.match(legacyCards[3].sub, /CNAME coverage unknown/i);
    assert.doesNotMatch(legacyCards[3].sub, /CNAME-cloaked/i);

    // Insert an additional pre-upgrade retained report (derived_counts_version='v3.2')
    //    carrying:
    //    - unsupported filter-list domain `tracker-retained.example` (parent_org = entity)
    //    - unsupported filter-list domain `google.com` (parent_org = 'google.com')
    //    - curated dotted owner `Media.net` (parent_org = 'Media.net', ownership supported)
    //    - curated corporate owner `Google Analytics` -> `Alphabet` (ownership supported)
    const retainedId = "20261201-99999999999999999999999999999999";
    const retainedDomain = "retained-nonseed.example";
    const retainedScannedAt = "2026-12-01T12:00:00.000Z";
    rawDb
      .prepare(
        `INSERT INTO reports (
          report_id, canonical_domain, final_url, scanned_at, visibility, egress_region, device,
          load_outcome, http_status, total_requests, third_party_requests, third_party_domains,
          tracking_requests, shields_blocked_standard, shields_blocked_aggressive, distinct_entities,
          distinct_parent_orgs, cookies_total, third_party_cookies, long_lived_cookies,
          partitioned_cookies, storage_keys_total, websockets_total, service_workers_total,
          beacon_platforms, server_side_tagging_endpoints, cname_cloaks_count,
          fingerprint_kinds_count, keystroke_leaks_count, keystroke_fields_typed,
          network_probe_status, cookies_probe_status, adblock_lists_probe_status,
          keystroke_probe_status, cname_probe_status, derived_counts_version, typing_counts_version,
          r2_key, report_digest, expires_at
        ) VALUES (
          ?, ?, ?, ?, 'corpus', 'us-east', 'desktop',
          'ok', 200, 30, 12, 5,
          8, 4, 5, 4,
          4, 2, 1, 0,
          0, 0, 0, 0,
          0, 0, 0,
          0, 0, 0,
          'complete', 'complete', 'complete',
          'unavailable', 'complete', 'v3.2', 'v2',
          ?, ?, NULL
        )`
      )
      .run(
        retainedId,
        retainedDomain,
        `https://${retainedDomain}/`,
        retainedScannedAt,
        reportBlobKeyV3(retainedId),
        "9".repeat(64)
      );

    const insertEnt = rawDb.prepare(
      `INSERT INTO report_entities (
        report_id, canonical_domain, scanned_at, entity, parent_org, category, request_count, domain_count
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    insertEnt.run(retainedId, retainedDomain, retainedScannedAt, "tracker-retained.example", "tracker-retained.example", "other", 4, 1);
    insertEnt.run(retainedId, retainedDomain, retainedScannedAt, "google.com", "google.com", "other", 3, 1);
    insertEnt.run(retainedId, retainedDomain, retainedScannedAt, "Media.net", "Media.net", "advertising", 2, 1);
    insertEnt.run(retainedId, retainedDomain, retainedScannedAt, "Google Analytics", "Alphabet", "analytics", 3, 1);

    const nowIso = "2026-12-11T00:00:00.000Z";
    const stats = await opened.store.getCorpusOverviewStats(nowIso);

    // Filter-list domains from the pre-upgrade retained report stay searchable as entities...
    const retainedFilterEntityQuery = await opened.store.queryCorpus({ entity: "tracker-retained.example" }, nowIso);
    assert.deepEqual(
      retainedFilterEntityQuery.items.map((r) => r.canonicalDomain),
      [retainedDomain]
    );
    const retainedFilterFootprint = await opened.store.getEntityFootprint("tracker-retained.example", 50, nowIso);
    assert.equal(retainedFilterFootprint.totalSites, 1);
    assert.equal(retainedFilterFootprint.sites[0].canonicalDomain, retainedDomain);

    const googleEntityQuery = await opened.store.queryCorpus({ entity: "google.com" }, nowIso);
    assert.equal(googleEntityQuery.total, 8, "google.com remains searchable as an entity across 7 seeds + retained report");
    assert.ok(googleEntityQuery.items.some((r) => r.canonicalDomain === retainedDomain));

    // ...and MUST NOT appear in parent-organization rankings or parent-organization filters!
    assert.equal(
      stats.topParentOrgs.some((p) => p.parentOrg.toLowerCase() === "tracker-retained.example"),
      false,
      "pre-upgrade retained filter-list domain must not appear in topParentOrgs"
    );
    assert.equal(
      stats.topParentOrgs.some((p) => p.parentOrg.toLowerCase() === "google.com"),
      false,
      "pre-upgrade retained google.com filter-list placeholder must not appear in topParentOrgs"
    );
    assert.equal(
      (await opened.store.queryCorpus({ parentOrg: "tracker-retained.example" }, nowIso)).total,
      0
    );
    assert.equal((await opened.store.queryCorpus({ parentOrg: "google.com" }, nowIso)).total, 0);

    // topEntities must merge pre-upgrade and v3.3 google.com rows rather than splitting on parent_org.
    const googleTopEntityRows = stats.topEntities.filter((e) => e.entity.toLowerCase() === "google.com");
    assert.ok(googleTopEntityRows.length <= 1, "google.com must not split into duplicate topEntities rows");
    if (googleTopEntityRows.length === 1) {
      assert.equal(googleTopEntityRows[0].parentOrg, "");
      assert.equal(googleTopEntityRows[0].siteCount, 8);
    }

    // Supported corporate owners on that same retained report (including curated dotted `Media.net`
    // and `Alphabet`) MUST remain present in parent-organization queries and rankings!
    const mediaNetParentQuery = await opened.store.queryCorpus({ parentOrg: "Media.net" }, nowIso);
    assert.ok(
      mediaNetParentQuery.items.some((r) => r.canonicalDomain === retainedDomain),
      "curated dotted parentOrg Media.net must remain searchable in parentOrg filters"
    );
    const alphabetParentQuery = await opened.store.queryCorpus({ parentOrg: "Alphabet" }, nowIso);
    assert.ok(
      alphabetParentQuery.items.some((r) => r.canonicalDomain === retainedDomain),
      "curated parentOrg Alphabet must remain searchable on retained pre-upgrade report"
    );
    assert.equal(stats.topParentOrgs.find((p) => p.parentOrg === "Alphabet")?.siteCount, 14);
  } finally {
    rawDb.close();
    opened.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("S3 R2 blob store retries transient 5xx and network blips across multiple attempts before failing", async () => {
  let putAttempts = 0;
  const r2 = createS3R2BlobStoreV3({
    endpoint: "https://r2.invalid",
    bucket: "test-bucket",
    accessKeyId: "ak",
    secretAccessKey: "sk",
    fetchImpl: async () => {
      putAttempts += 1;
      if (putAttempts === 1) {
        throw new TypeError("fetch failed");
      }
      if (putAttempts <= 3) {
        return new Response("transient outage", { status: 503 });
      }
      return new Response(null, { status: 200 });
    }
  });

  await r2.putJson("v3/reports/20261211-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.json", JSON.stringify({ ok: true }));
  assert.equal(putAttempts, 4, "R2 store must retry transient network + 503 blips up to 3 times (4 total attempts)");
});

test("invalid regional overrides fall back before dispatch and preserve other regions", () => {
  const region = { region: "us-east", endpointUrl: "https://first.example", hmacSecret: "fixture-only-secret" };
  const valid = { ...region, region: "eu-central", timeoutMs: 3000 };
  for (const bad of [
    ...[0, -1, null, 1.5, "1", 1e18].map(timeoutMs => ({ ...region, timeoutMs })),
    ...["https://", "https://user:pw@worker.example", "https://worker.example?param=value", "https://worker.example/#fragment"]
      .map(endpointUrl => ({ ...region, endpointUrl }))
  ]) {
    assert.deepEqual(resolveRegionalUpstreamsFromEnv({
      SITE_BEHAVIOR_LAB_REGIONAL_WORKERS_JSON: JSON.stringify([bad, valid])
    }), [valid]);
  }
});

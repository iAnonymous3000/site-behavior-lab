import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createFsBlobStoreV3, reportBlobKeyV3 } from "./v3/storage/blob-store";
import { openNodeSqliteReportIndex } from "./v3/storage/report-index";
import { makeSyntheticReportV3 } from "./v3-test-fixtures";
import { loadTsxModule } from "./v3-test-render";

const root = process.cwd();

test("expiring runtime reports are crawlable only so their noindex policy can be read", () => {
  const reportPage = readFileSync(path.join(root, "app", "reports", "[id]", "page.tsx"), "utf8");
  const layout = readFileSync(path.join(root, "app", "layout.tsx"), "utf8");
  const robotsRoute = readFileSync(path.join(root, "app", "robots.ts"), "utf8");
  const sitemapRoute = readFileSync(path.join(root, "app", "sitemap.ts"), "utf8");
  const nextConfig = readFileSync(path.join(root, "next.config.mjs"), "utf8");

  assert.match(reportPage, /STATIC_EXPORT[\s\S]*index: false, follow: true, noarchive: true/);
  assert.match(reportPage, /canonical: STATIC_EXPORT \? reportUrl : null/);
  assert.doesNotMatch(reportPage, /publishedTime/);
  assert.match(reportPage, /url: reportUrl/);
  assert.match(reportPage, /STATIC_EXPORT && !correction\.suppressIndexing/);
  assert.match(reportPage, /reports\/\$\{id\}\$\{STATIC_EXPORT \? "\/" : ""\}/);
  assert.match(layout, /robots: STATIC_EXPORT[\s\S]*index: false, follow: false, noarchive: true/);
  assert.match(robotsRoute, /buildRobotsPolicy\(STATIC_EXPORT, siteBaseUrl\(\)\)/);
  assert.match(sitemapRoute, /if \(!STATIC_EXPORT\) return \[\]/);
  assert.match(nextConfig, /X-Robots-Tag", value: "noindex, follow, noarchive"/);
});

test("public page metadata is base-path aware through the shared absolute helper", () => {
  const layout = readFileSync(path.join(root, "app", "layout.tsx"), "utf8");
  assert.match(layout, /metadataBase: new URL\(`\$\{siteBaseUrl\(\)\}\/`\)/);
  assert.match(layout, /canonical: siteUrl\("\/"\)/);
  assert.equal((layout.match(/url: siteUrl\("\/"\)/g) ?? []).length >= 3, true);

  for (const file of [
    "app/glossary/page.tsx",
    "app/methodology/page.tsx",
    "app/privacy/page.tsx",
    "app/directory/page.tsx",
    "app/catalog/page.tsx",
    "app/status/page.tsx",
    "app/security/page.tsx",
    "app/corrections/page.tsx",
    "app/categories/[category]/page.tsx",
    "app/directory/page/[page]/page.tsx",
    "app/sites/[domain]/page.tsx",
    "app/v3/page.tsx",
    "app/v3/explorer/page.tsx",
    "app/v3/catalog/page.tsx"
  ]) {
    const source = readFileSync(path.join(root, file), "utf8");
    assert.match(source, /publicPageMetadata\(/, `${file} bypasses complete absolute page metadata`);
  }
});

test("the static sitemap reuses the validated corpus overview", () => {
  const sitemapRoute = readFileSync(path.join(root, "app", "sitemap.ts"), "utf8");
  const corpusOverview = readFileSync(path.join(root, "lib", "corpus-overview.ts"), "utf8");

  assert.match(sitemapRoute, /for \(const report of overview\.sitemapReports\)/);
  assert.match(sitemapRoute, /reportPagePath\(report\.id\)/);
  assert.doesNotMatch(sitemapRoute, /listStaticReportIds/);
  assert.doesNotMatch(sitemapRoute, /readStoredReportForId/);
  assert.doesNotMatch(sitemapRoute, /toReportView/);
  assert.match(corpusOverview, /lastModifiedAt: view\.latestRunAt \?\? view\.scannedAt \?\? ""/);
});

test("the container build keeps Next's image optimizer off, as the static export does", () => {
  // The site renders no next/image. A live /_next/image fetched local paths
  // through the app, so a caller could loop it over a report's print route
  // and drive uncached renders outside the report-read quota.
  const nextConfig = readFileSync(path.join(root, "next.config.mjs"), "utf8");
  const nodeBranch = nextConfig.slice(nextConfig.indexOf("    : {"));
  assert.match(nodeBranch, /images: \{\s*unoptimized: true\s*\}/);
  assert.equal((nextConfig.match(/unoptimized: true/g) ?? []).length, 2);
});

test("the dynamic v3 pages drop the home canonical and give their social card their own address", () => {
  const reportPage = readFileSync(path.join(root, "app", "v3", "reports", "[id]", "page.tsx"), "utf8");
  const sitesPage = readFileSync(path.join(root, "app", "v3", "sites", "[domain]", "page.tsx"), "utf8");
  // Each page's found and not-found branches both drop the inherited home canonical.
  assert.equal((reportPage.match(/canonical: null/g) ?? []).length, 2, "app/v3/reports/[id]/page.tsx: canonical: null in both branches");
  assert.equal((sitesPage.match(/canonical: null/g) ?? []).length, 2, "app/v3/sites/[domain]/page.tsx: canonical: null in both branches");
  for (const [file, source] of [
    ["app/v3/reports/[id]/page.tsx", reportPage],
    ["app/v3/sites/[domain]/page.tsx", sitesPage]
  ]) {
    assert.match(source, /openGraph: \{[^}]*\burl: pageUrl\b[^}]*\}/, `${file}: the social card carries the page's own address`);
    assert.match(source, /twitter: \{[^}]*\btitle\b[^}]*\bdescription\b[^}]*\}/, `${file}: the X card carries the page's own title and description`);
  }
  assert.match(reportPage, /`\$\{siteBaseUrl\(\)\}\/v3\/reports\/\$\{id\}`/);
  assert.match(sitesPage, /`\$\{siteBaseUrl\(\)\}\/v3\/sites\/\$\{normalized\}`/);
  assert.match(sitesPage, /robots: \{ index: false, follow: false, noarchive: true \}/);
  // The found branches keep the card image the root layout's file gave them before.
  for (const [file, source] of [
    ["app/v3/reports/[id]/page.tsx", reportPage],
    ["app/v3/sites/[domain]/page.tsx", sitesPage]
  ]) {
    assert.match(source, /const cardImage = siteUrl\("\/opengraph-image"\);/, `${file}: the card image is the shared one`);
    assert.match(source, /images: \[\{ url: cardImage, width: 1200, height: 630, alt: "Site Behavior Lab" \}\]/, `${file}: the social card carries the card image`);
    assert.match(source, /images: \[cardImage\]/, `${file}: the X card carries the card image`);
  }
});

// The container build inlines these at `next build`: the Dockerfile's
// NEXT_PUBLIC_SITE_BEHAVIOR_LAB_SITE_URL default (CI and Workers Builds pass no
// override), and next.config.mjs sets no base path and STATIC_EXPORT "0" outside
// the static export. This calls each page's generateMetadata under those values.
const CONTAINER_BUILD_ENV = {
  NEXT_PUBLIC_SITE_BEHAVIOR_LAB_SITE_URL: "https://scan.sitebehavior.org",
  NEXT_PUBLIC_SITE_BEHAVIOR_LAB_PAGES_BASE_PATH: "",
  NEXT_PUBLIC_SITE_BEHAVIOR_LAB_STATIC_EXPORT: "0"
};

/** The fields read below. A type import from next would pull its ProcessEnv augmentation into the lib compile. */
type PageMetadataV3 = {
  title?: unknown;
  description?: unknown;
  robots?: unknown;
  alternates?: { canonical?: unknown };
  openGraph?: { title?: unknown; description?: unknown; url?: unknown; images?: unknown };
  twitter?: { title?: unknown; description?: unknown; images?: unknown };
};
const CONTAINER_CARD_IMAGE = "https://scan.sitebehavior.org/opengraph-image";
const CONTAINER_OPEN_GRAPH_IMAGES = [{ url: CONTAINER_CARD_IMAGE, width: 1200, height: 630, alt: "Site Behavior Lab" }];

type PageMetadataModule<P> = { generateMetadata: (context: { params: Promise<P> }) => Promise<PageMetadataV3> };

test("under the container build's settings the dynamic v3 pages' social cards name their own scan host address", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-page-metadata-"));
  const restore: Record<string, string | undefined> = {};
  const settings: Record<string, string> = {
    ...CONTAINER_BUILD_ENV,
    SITE_BEHAVIOR_LAB_V3_DATA_DIR: dir,
    SITE_BEHAVIOR_LAB_V3_SEED_DIR: "none"
  };
  for (const [name, value] of Object.entries(settings)) {
    restore[name] = process.env[name];
    process.env[name] = value;
  }
  t.after(async () => {
    for (const [name, value] of Object.entries(restore)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await rm(dir, { recursive: true, force: true });
  });

  const report = makeSyntheticReportV3();
  const key = reportBlobKeyV3(report.reportId);
  await createFsBlobStoreV3(path.join(dir, "blobs")).putJson(key, JSON.stringify(report));
  const { store, close } = await openNodeSqliteReportIndex(path.join(dir, "v3-index.sqlite"));
  try {
    await store.indexReport(report, { r2Key: key, visibility: "public" });
  } finally {
    close();
  }

  const reportPage = loadTsxModule<PageMetadataModule<{ id: string }>>("app/v3/reports/[id]/page.tsx");
  const found = await reportPage.generateMetadata({ params: Promise.resolve({ id: report.reportId }) });
  assert.equal(found.title, report.canonicalDomain + " · Single-visit behavior report");
  assert.ok(!String(found.description).includes(report.reportId));
  assert.match(String(found.description), /: 1 third-party domain[.,]/);
  assert.equal(found.alternates?.canonical, null);
  assert.deepEqual(found.robots, { index: false, follow: false, noarchive: true });
  assert.equal(found.openGraph?.url, `https://scan.sitebehavior.org/v3/reports/${report.reportId}`);
  assert.equal(found.openGraph?.title, found.title);
  assert.equal(found.openGraph?.description, found.description);
  assert.equal(found.twitter?.title, found.title);
  assert.equal(found.twitter?.description, found.description);
  assert.deepEqual(found.openGraph?.images, CONTAINER_OPEN_GRAPH_IMAGES);
  assert.deepEqual(found.twitter?.images, [CONTAINER_CARD_IMAGE]);
  const missing = await reportPage.generateMetadata({ params: Promise.resolve({ id: "not-a-report-id" }) });
  assert.equal(missing.alternates?.canonical, null);

  const sitesPage = loadTsxModule<PageMetadataModule<{ domain: string }>>("app/v3/sites/[domain]/page.tsx");
  const site = await sitesPage.generateMetadata({ params: Promise.resolve({ domain: "www.store.Shop.Example" }) });
  assert.equal(site.alternates?.canonical, null);
  assert.equal(site.openGraph?.url, "https://scan.sitebehavior.org/v3/sites/shop.example");
  assert.equal(site.openGraph?.title, site.title);
  assert.equal(site.openGraph?.description, site.description);
  assert.equal(site.twitter?.title, site.title);
  assert.equal(site.twitter?.description, site.description);
  assert.deepEqual(site.openGraph?.images, CONTAINER_OPEN_GRAPH_IMAGES);
  assert.deepEqual(site.twitter?.images, [CONTAINER_CARD_IMAGE]);
  assert.deepEqual(site.robots, { index: false, follow: false, noarchive: true });
  const badSite = await sitesPage.generateMetadata({ params: Promise.resolve({ domain: "not a domain" }) });
  assert.equal(badSite.alternates?.canonical, null);
});

test("runtime report URLs send noindex through the Next header rules", async t => {
  const previous = process.env.SITE_BEHAVIOR_LAB_STATIC_EXPORT;
  delete process.env.SITE_BEHAVIOR_LAB_STATIC_EXPORT;
  t.after(() => {
    if (previous === undefined) delete process.env.SITE_BEHAVIOR_LAB_STATIC_EXPORT;
    else process.env.SITE_BEHAVIOR_LAB_STATIC_EXPORT = previous;
  });
  const config = (await import(path.join(root, "next.config.mjs"))).default;
  const rules: Array<{ source: string; headers: Array<{ key: string; value: string }> }> = await config.headers();
  for (const source of ["/reports/:path*", "/v3/reports/:path*"]) {
    const headers = rules.find(rule => rule.source === source)?.headers;
    assert.equal(headers?.find(h => h.key === "X-Robots-Tag")?.value, "noindex, follow, noarchive", source);
  }
});

test("next.config.mjs preserves public v3 report and PDF Cache-Control while keeping other /api routes and error paths no-store", () => {
  const nextConfig = readFileSync(path.join(root, "next.config.mjs"), "utf8");
  const reportRoute = readFileSync(path.join(root, "app", "api", "v3", "reports", "[id]", "route.ts"), "utf8");
  const pdfRoute = readFileSync(path.join(root, "app", "api", "v3", "reports", "[id]", "pdf", "route.ts"), "utf8");

  assert.match(nextConfig, /source: "\/api\/\(\(\?!v3\/reports\/\[\^\/\]\+\(\?:\/pdf\)\?\$\)\.\*\)"/);
  const noStoreApiPattern = /^\/api\/((?!v3\/reports\/[^/]+(?:\/pdf)?$).*)$/;
  assert.equal(noStoreApiPattern.test("/api/health"), true);
  assert.equal(noStoreApiPattern.test("/api/v3/scan"), true);
  assert.equal(noStoreApiPattern.test("/api/v3/corpus"), true);
  assert.equal(noStoreApiPattern.test("/api/v3/reports/20261204-abc123"), false);
  assert.equal(noStoreApiPattern.test("/api/v3/reports/20261204-abc123/pdf"), false);
  assert.equal(noStoreApiPattern.test("/api/v3/reports/20261204-abc123/extra"), true);

  assert.equal((reportRoute.match(/"cache-control": "no-store"/g) ?? []).length >= 3, true);
  assert.equal((pdfRoute.match(/"cache-control": "no-store"/g) ?? []).length >= 5, true);
});

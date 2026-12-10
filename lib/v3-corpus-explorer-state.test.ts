import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, test, type TestContext } from "node:test";
import type { IndexedReportRowV3 } from "./v3/schema";
import { mountWithHooksV3 } from "./v3-test-hooks";

// The corpus explorer lists reports in an effect, first through the live
// corpus route and then through the committed snapshot. These tests run the
// real component's effects against a stubbed fetch and a stubbed snapshot
// loader.

const UNAVAILABLE = "Corpus index API is unavailable on this surface.";
const NO_MATCH = "No v3 reports match these filters yet.";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function mountExplorer(snapshot: unknown) {
  return mountWithHooksV3("app/_components/v3/CorpusExplorerV3.tsx", "CorpusExplorerV3", {}, {
    "@/lib/v3/corpus-snapshot-client": {
      loadStaticCorpusSnapshotV3: async () => snapshot,
      filterStaticCorpusSnapshotV3: () => []
    }
  });
}

/**
 * The list loads on a 200 ms timer after mount. The test steps a mocked timer
 * past it, so nothing here waits on the clock.
 */
async function settled(
  t: TestContext,
  snapshot: unknown,
  predicate: (markup: string) => boolean,
  label: string
): Promise<string> {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const view = mountExplorer(snapshot);
  view.render();
  t.mock.timers.tick(200);
  const markup = await view.waitFor(predicate, label);
  view.unmount();
  return markup;
}

test("when the corpus list cannot load, the explorer does not also say no report matches the filters", async (t) => {
  globalThis.fetch = (async () => new Response("{}", { status: 503 })) as typeof fetch;
  const markup = await settled(t, null, (m) => m.includes(UNAVAILABLE), "the corpus error");
  assert.equal(markup.includes(NO_MATCH), false, "nothing loaded, so the page cannot say no report matches");
});

test("a corpus list that loads empty still says no report matches the filters", async (t) => {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ items: [], total: 0 }), {
      status: 200,
      headers: { "content-type": "application/json" }
    })) as typeof fetch;
  const markup = await settled(t, null, (m) => m.includes(NO_MATCH) && !m.includes("Querying"), "the empty state");
  assert.equal(markup.includes(UNAVAILABLE), false);
});

function makeIndexedRow(index: number): IndexedReportRowV3 {
  return {
    reportId: `20261210-${String(index).padStart(32, "0")}`,
    canonicalDomain: `site-${index}.example`,
    finalUrl: `https://site-${index}.example/`,
    scannedAt: "2026-12-10T00:00:00.000Z",
    visibility: "corpus",
    egressRegion: "us-east",
    device: "desktop",
    loadOutcome: "ok",
    httpStatus: 200,
    totalRequests: 10,
    thirdPartyRequests: 3,
    thirdPartyDomains: 2,
    trackingRequests: 1,
    shieldsBlockedStandard: 1,
    shieldsBlockedAggressive: 1,
    distinctEntities: 1,
    distinctParentOrgs: 1,
    cookiesTotal: 2,
    thirdPartyCookies: 1,
    longLivedCookies: 0,
    partitionedCookies: 0,
    storageKeysTotal: 1,
    websocketsTotal: 0,
    serviceWorkersTotal: 0,
    beaconPlatforms: 0,
    serverSideTaggingEndpoints: 0,
    cnameCloaksCount: 0,
    fingerprintKindsCount: 0,
    keystrokeLeaksCount: 0,
    keystrokeFieldsTyped: 1,
    networkProbeStatus: "complete",
    cookiesProbeStatus: "complete",
    adblockListsProbeStatus: "complete",
    keystrokeProbeStatus: "complete",
    derivedCountsVersion: "v3.1",
    typingCountsVersion: "v3.2",
    r2Key: `v3/reports/20261210-${String(index).padStart(32, "0")}.json`,
    reportDigest: "a".repeat(64),
    expiresAt: null
  };
}

test("CorpusExplorerV3 blocks unverified submit when /api/health fails, recovers via Retry status check, paginates >50 rows, and keeps one <h1> (#325)", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let healthAttempts = 0;
  const firstPage = Array.from({ length: 50 }, (_, i) => makeIndexedRow(i + 1));
  const secondPage = Array.from({ length: 15 }, (_, i) => makeIndexedRow(i + 51));

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === "/api/health") {
      healthAttempts += 1;
      if (healthAttempts === 1) return new Response("{}", { status: 503 });
      return new Response(
        JSON.stringify({ ok: true, authenticated: false, turnstile: false, scansAvailable: true }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
    if (url.searchParams.get("view") === "stats") {
      return new Response(JSON.stringify({ ok: true, stats: null }), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    }
    const offset = Number(url.searchParams.get("offset") ?? "0");
    return new Response(
      JSON.stringify({ ok: true, total: 65, items: offset === 0 ? firstPage : secondPage }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  }) as typeof fetch;

  const view = mountExplorer(null);
  view.render();
  t.mock.timers.tick(200);

  // 1. Initial /api/health 503 disables submission and offers Retry status check
  const errMarkup = await view.waitFor(
    (m) => m.includes("Retry status check") && m.includes("Load more sites (50 of 65 shown)"),
    "health error + paginated list"
  );
  assert.match(errMarkup, /Scanner status unavailable/);

  // 2. Clicking Retry status check restores verified scan form
  const retryHealthBtn = view.findElement(
    (type, props) => type === "button" && props.children === "Retry status check"
  );
  (retryHealthBtn.onClick as () => void)();
  const recovered = await view.waitFor(
    (m) => m.includes("Run v3 Scan") && !m.includes("Retry status check"),
    "recovered scan form"
  );
  assert.equal(recovered.includes("Scanner status unavailable"), false);

  // 3. Clicking Load more sites loads rows 51..65
  const loadMoreBtn = view.findElement(
    (type, props) =>
      type === "button" && typeof props.children === "string" && props.children.startsWith("Load more sites")
  );
  (loadMoreBtn.onClick as () => void)();
  const expanded = await view.waitFor((m) => m.includes("site-65.example"), "second corpus page");
  assert.equal(expanded.includes("Load more sites"), false);
  view.unmount();

  // 4. Single-<h1> contract (#325): CorpusExplorerV3 mounts live ReportViewV3 with embedded
  const explorerSource = readFileSync(
    path.join(process.cwd(), "app", "_components", "v3", "CorpusExplorerV3.tsx"),
    "utf8"
  );
  assert.match(explorerSource, /<ReportViewV3 key=\{liveResult\.report\.reportId\} embedded report=\{liveResult\.report\} \/>/);
});

test("DeepCorpusSection keeps loading through snapshot fallback, avoids false zero-match on outage (#315), and paginates >50 rows", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let resolveSnapshot!: (value: null) => void;
  globalThis.fetch = (async () => new Response("{}", { status: 503 })) as typeof fetch;

  const outageView = mountWithHooksV3(
    "app/_components/v3/DeepCorpusSection.tsx",
    "DeepCorpusSection",
    {},
    {
      "@/lib/v3/corpus-snapshot-client": {
        loadStaticCorpusSnapshotV3: () =>
          new Promise<null>((resolve) => {
            resolveSnapshot = resolve;
          }),
        filterStaticCorpusSnapshotV3: () => []
      }
    }
  );
  outageView.render();
  t.mock.timers.tick(150);
  // While snapshot fallback is still pending, loading stays true and no false empty-match renders
  const midFallback = await outageView.waitFor(
    (m) => m.includes("Loading indexed multi-arm visits…"),
    "still loading during fallback"
  );
  assert.equal(midFallback.includes("No indexed multi-arm visits match"), false);

  resolveSnapshot(null);
  const failed = await outageView.waitFor(
    (m) => m.includes("Signal index is currently unavailable."),
    "outage error"
  );
  assert.equal(failed.includes("No indexed multi-arm visits match"), false);
  outageView.unmount();

  // Pagination past row 50
  const first50 = Array.from({ length: 50 }, (_, i) => makeIndexedRow(i + 1));
  const next10 = Array.from({ length: 10 }, (_, i) => makeIndexedRow(i + 51));
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://localhost");
    if (url.searchParams.get("view") === "stats") {
      return new Response(JSON.stringify({ ok: true, stats: null }), { status: 200 });
    }
    const offset = Number(url.searchParams.get("offset") ?? "0");
    return new Response(
      JSON.stringify({ ok: true, total: 60, items: offset === 0 ? first50 : next10 }),
      { status: 200 }
    );
  }) as typeof fetch;

  const pagedView = mountWithHooksV3("app/_components/v3/DeepCorpusSection.tsx", "DeepCorpusSection", {}, {
    "@/lib/v3/corpus-snapshot-client": {
      loadStaticCorpusSnapshotV3: async () => null,
      filterStaticCorpusSnapshotV3: () => []
    }
  });
  pagedView.render();
  t.mock.timers.tick(150);
  await pagedView.waitFor((m) => m.includes("Load more sites (50 of 60 shown)"), "deep corpus first page");
  const moreBtn = pagedView.findElement(
    (type, props) =>
      type === "button" && typeof props.children === "string" && props.children.startsWith("Load more sites")
  );
  (moreBtn.onClick as () => void)();
  await pagedView.waitFor((m) => m.includes("site-60.example"), "deep corpus second page");
  pagedView.unmount();
});

test("SiteHistoryViewV3 displays full snapshot total and loads snapshots past row 30", async () => {
  const initial30 = Array.from({ length: 30 }, (_, i) => makeIndexedRow(i + 1));
  const extra5 = Array.from({ length: 5 }, (_, i) => makeIndexedRow(i + 31));
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === "/api/v3/corpus" && url.searchParams.get("domain") === "shop.example") {
      assert.equal(url.searchParams.get("offset"), "30");
      return new Response(JSON.stringify({ ok: true, domain: "shop.example", history: extra5, total: 35 }), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    }
    return new Response(JSON.stringify({ ok: false, error: "skip diff" }), { status: 404 });
  }) as typeof fetch;

  const view = mountWithHooksV3("app/_components/v3/SiteHistoryViewV3.tsx", "SiteHistoryViewV3", {
    domain: "shop.example",
    history: initial30,
    totalHistoryCount: 35
  });
  const initialHtml = view.render();
  assert.match(initialHtml, /35 archived v3 snapshots \(showing 30\)/);
  assert.match(initialHtml, /Load more snapshots \(30 of 35 shown\)/);

  const loadBtn = view.findElement(
    (type, props) =>
      type === "button" && typeof props.children === "string" && props.children.startsWith("Load more snapshots")
  );
  (loadBtn.onClick as () => void)();
  const expanded = await view.waitFor(
    (m) => m.includes("20261210-00000000000000000000000000000035"),
    "loaded snapshot 35"
  );
  assert.equal(expanded.includes("Load more snapshots"), false);
  view.unmount();
});

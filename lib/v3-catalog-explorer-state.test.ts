import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { EntityFootprintResultV3 } from "./v3/schema";
import { makeSyntheticReportV3 } from "./v3-test-fixtures";
import { mountWithHooksV3 } from "./v3-test-hooks";
import { renderTsxComponent } from "./v3-test-render";

// The catalog's block impact simulator looks a vendor up in an effect, first
// through the live corpus route and then through the committed snapshot.
// These tests run the real component's effects against a stubbed fetch and a
// stubbed snapshot loader.

const VENDOR = "Example Vendor";
const QUERYING = "Querying corpus footprint…";
const UNAVAILABLE = "Live corpus lookup is currently unavailable.";
const EMPTY_LINE = "No vendor or parent matches in baseline visits to 17 indexed sites.";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function mountCatalog(snapshot: unknown) {
  return mountWithHooksV3(
    "app/_components/v3/CatalogExplorerV3.tsx",
    "CatalogExplorerV3",
    { entries: [], parentOrgs: [], totalDomains: 0, initialEntity: VENDOR },
    {
      "@/lib/v3/corpus-snapshot-client": {
        loadStaticCorpusSnapshotV3: async () => snapshot,
        buildVendorFootprintFromSnapshotV3: () => {
          throw new Error("the snapshot is not read in these tests");
        }
      }
    }
  );
}

for (const failure of [
  { name: "an error status", fetch: async () => new Response("{}", { status: 503 }) },
  { name: "a conflicting success flag", fetch: async () => new Response('{"ok":false,"ok":true,"footprint":{"name":"Example Vendor","totalSites":0,"corpusSites":17,"sites":[]}}') },
  { name: "a different vendor's empty match", fetch: async () =>
    Response.json({ footprint: { name: "Unrelated", totalSites: 0, corpusSites: 17, sites: [] } }) },
  { name: "a malformed result", fetch: async () =>
    Response.json({ footprint: { name: VENDOR, totalSites: -1, corpusSites: 17, sites: [] } }) },
  {
    name: "a network failure",
    fetch: async (): Promise<Response> => {
      throw new TypeError("Failed to fetch");
    }
  }
]) {
  test(`when the live lookup fails with ${failure.name} and no snapshot loads, the simulator does not say no site contacts the vendor`, async () => {
    globalThis.fetch = failure.fetch as typeof fetch;
    const view = mountCatalog(null);
    const markup = await view.waitFor((m) => m.includes(UNAVAILABLE), "the lookup error");
    assert.equal(markup.includes(QUERYING), false);
    assert.equal(markup.includes(EMPTY_LINE), false, "nothing loaded, so the page cannot say no site contacts the vendor");
    view.unmount();
  });
}

test("an empty lookup only rules out indexed vendor matches in baseline visits", async () => {
  const footprint: EntityFootprintResultV3 = {
    name: VENDOR,
    totalSites: 0,
    corpusSites: 17,
    prevalencePct: 0,
    sites: []
  };
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ footprint }), {
      status: 200,
      headers: { "content-type": "application/json" }
    })) as typeof fetch;
  const view = mountCatalog(null);
  const markup = await view.waitFor((m) => !m.includes(QUERYING), "the lookup to settle");
  assert.equal(markup.includes(UNAVAILABLE), false);
  assert.ok(markup.includes(EMPTY_LINE));
  assert.match(markup, /missing match cannot establish absence/);
  assert.match(markup, /excludes unattributed domains and comparison visits/);
  assert.doesNotMatch(markup, /currently contact|Observed on 0/);
  view.unmount();
});

test("a catalog with no baseline visits does not claim zero prevalence", async () => {
  globalThis.fetch = async () => Response.json({
    footprint: { name: VENDOR, totalSites: 0, corpusSites: 0, prevalencePct: 0, sites: [] }
  });
  const view = mountCatalog(null);
  const markup = await view.waitFor((m) => !m.includes(QUERYING), "the empty index");
  assert.match(markup, /No indexed baseline visits are available/);
  assert.doesNotMatch(markup, /0 of 0|0%|currently contact/);
  view.unmount();
});

// Two vendors: A loads, B fails. Once B is no longer selected, B's error must
// not stay in place of A's observed line.
const VENDOR_A = "Vendor A";
const VENDOR_B = "Vendor B";
const OBSERVED_A = "Observed on 1 of 17 indexed sites";

function mountTwoVendorCatalog() {
  const parentOrgs = [VENDOR_A, VENDOR_B].map((parentOrg) => ({ parentOrg, entityCount: 1, regions: [] }));
  return mountWithHooksV3(
    "app/_components/v3/CatalogExplorerV3.tsx",
    "CatalogExplorerV3",
    { entries: [], parentOrgs, totalDomains: 0 },
    {
      "@/lib/v3/corpus-snapshot-client": {
        loadStaticCorpusSnapshotV3: async () => null,
        buildVendorFootprintFromSnapshotV3: () => {
          throw new Error("the snapshot is not read in these tests");
        }
      }
    }
  );
}

function stubFootprintFetch(): void {
  const footprintA: EntityFootprintResultV3 = {
    name: VENDOR_A,
    totalSites: 1,
    corpusSites: 17,
    prevalencePct: 5.9,
    sites: [
      {
        canonicalDomain: "shop.example",
        reportId: "20261126-11112222333344445555666677778888",
        scannedAt: "2026-11-26T12:00:00.000Z",
        requestCount: 3
      }
    ]
  };
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const vendor = new URL(String(input), "http://localhost").searchParams.get("footprint");
    if (vendor === VENDOR_A) {
      return new Response(JSON.stringify({ footprint: footprintA }), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    }
    return new Response("{}", { status: 503 });
  }) as typeof fetch;
}

function press(view: TwoVendorCatalog, label: string): void {
  view.render();
  const button = view.findElement((type, props) => {
    if (type !== "button") return false;
    const children = props.children;
    return (Array.isArray(children) ? children[0] : children) === label;
  });
  (button.onClick as () => void)();
}

type TwoVendorCatalog = ReturnType<typeof mountTwoVendorCatalog>;

const leaveVendorB: { name: string; run: (view: TwoVendorCatalog) => void }[] = [
  {
    name: "Clear and reselecting the vendor that loaded",
    run: (view) => {
      press(view, "Clear selection");
      press(view, VENDOR_A);
    }
  },
  {
    name: "deselecting the vendor that failed",
    run: (view) => press(view, VENDOR_B)
  }
];

for (const leave of leaveVendorB) {
  test(`after ${leave.name}, the simulator shows the loaded vendor's observed line, not the failed vendor's error`, async () => {
    stubFootprintFetch();
    const view = mountTwoVendorCatalog();
    press(view, VENDOR_A);
    await view.waitFor((m) => m.includes(OBSERVED_A), "vendor A's observed line");
    press(view, VENDOR_B);
    await view.waitFor((m) => m.includes(UNAVAILABLE), "vendor B's lookup error");
    leave.run(view);
    const markup = await view.waitFor((m) => !m.includes(QUERYING), "the selection to settle");
    assert.equal(markup.includes(UNAVAILABLE), false, "vendor B is not selected, so its error must be gone");
    assert.ok(markup.includes(OBSERVED_A), "vendor A's observed line is back");
    view.unmount();
  });
}

test("CatalogExplorerV3 deduplicates parent + subsidiary requests, uses full-count prevalence, handles cancel/retry, and fixes standalone headings", async () => {
  const entries = [
    {
      entity: "Google Ads / DoubleClick",
      parentOrg: "Alphabet",
      category: "advertising",
      region: "US",
      domains: ["doubleclick.net"]
    },
    {
      entity: "Google Analytics",
      parentOrg: "Alphabet",
      category: "analytics",
      region: "US",
      domains: ["google-analytics.com"]
    }
  ];
  const parentOrgs = [{ parentOrg: "Alphabet", entityCount: 2, regions: ["US"] }];
  const fpAlphabet: EntityFootprintResultV3 = {
    name: "Alphabet",
    totalSites: 1,
    corpusSites: 17,
    prevalencePct: 5.9,
    sites: [
      {
        canonicalDomain: "webmd.com",
        reportId: "20261204-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        scannedAt: "2026-12-04T15:00:00.000Z",
        requestCount: 99,
        requestIds: Array.from({ length: 99 }, (_, i) => i + 1)
      }
    ]
  };
  const fpGoogleAds: EntityFootprintResultV3 = {
    name: "Google Ads / DoubleClick",
    totalSites: 1,
    corpusSites: 17,
    prevalencePct: 5.9,
    sites: [
      {
        canonicalDomain: "webmd.com",
        reportId: "20261204-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        scannedAt: "2026-12-04T15:00:00.000Z",
        requestCount: 90,
        requestIds: Array.from({ length: 90 }, (_, i) => i + 1)
      }
    ]
  };

  // 1. Parent + subsidiary selection must NOT double-count WebMD's 90 Google Ads requests on top of Alphabet's 99
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const vendor = new URL(String(input), "http://localhost").searchParams.get("footprint");
    const fp = vendor === "Alphabet" ? fpAlphabet : fpGoogleAds;
    return new Response(JSON.stringify({ footprint: fp }), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  }) as typeof fetch;

  const dedupView = mountWithHooksV3(
    "app/_components/v3/CatalogExplorerV3.tsx",
    "CatalogExplorerV3",
    { entries, parentOrgs, totalDomains: 2, initialEntity: "Google Ads / DoubleClick", embedded: false },
    {
      "@/lib/v3/corpus-snapshot-client": {
        loadStaticCorpusSnapshotV3: async () => null,
        buildVendorFootprintFromSnapshotV3: () => {
          throw new Error("unused");
        }
      }
    }
  );
  await dedupView.waitFor((m) => m.includes("90 baseline requests"), "child vendor load");
  // Standalone mode (#331) renders <h2> section headings under <h1>, not skipped <h3>
  const standaloneHtml = dedupView.render();
  assert.match(standaloneHtml, /<h1[^>]*>V3 service catalog and footprint estimates/);
  assert.match(standaloneHtml, /<h2[^>]*>Global entity &amp; parent-company register/);
  assert.doesNotMatch(standaloneHtml, /<h3[^>]*>Global entity &amp; parent-company register/);

  // Toggle parent org Alphabet alongside Google Ads / DoubleClick
  const alphaBtn = dedupView.findElement((type, props) => {
    if (type !== "button") return false;
    const ch = props.children;
    return Array.isArray(ch) && ch[0] === "Alphabet";
  });
  (alphaBtn.onClick as () => void)();
  const mergedHtml = await dedupView.waitFor((m) => m.includes("Alphabet") && m.includes("99 baseline requests"), "parent+child dedup");
  assert.equal(mergedHtml.includes("189"), false, "parent+subsidiary must not double-count 99+90=189 requests");
  dedupView.unmount();

  // 2. Full-count prevalence (150 of 200 = 75%) even when detail rows are truncated to 100
  const hundredSites = Array.from({ length: 100 }, (_, i) => ({
    canonicalDomain: `site-${i}.example`,
    reportId: `20261204-${String(i).padStart(32, "0")}`,
    scannedAt: "2026-12-04T15:00:00.000Z",
    requestCount: 2,
    requestIds: [1, 2]
  }));
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        footprint: {
          name: "BigVendor",
          totalSites: 150,
          corpusSites: 200,
          prevalencePct: 75,
          sites: hundredSites
        }
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    )) as typeof fetch;

  const prevalenceView = mountWithHooksV3(
    "app/_components/v3/CatalogExplorerV3.tsx",
    "CatalogExplorerV3",
    { entries: [], parentOrgs: [], totalDomains: 0, initialEntity: "BigVendor", embedded: true },
    {
      "@/lib/v3/corpus-snapshot-client": {
        loadStaticCorpusSnapshotV3: async () => null,
        buildVendorFootprintFromSnapshotV3: () => {
          throw new Error("unused");
        }
      }
    }
  );
  const prevHtml = await prevalenceView.waitFor((m) => m.includes("Observed on 150 of 200 indexed sites (75%)"), "full-count prevalence");
  assert.match(prevHtml, /at least 200 baseline requests across the top 100 sites shown/);
  // Embedded mode keeps <h3> section headings under <h2>
  assert.match(prevHtml, /<h3[^>]*>Global entity &amp; parent-company register/);
  prevalenceView.unmount();

  // 3. Cancelled in-flight lookup (#371) never stays stuck loading, and failed lookup (#370) is retryable
  let attempts = 0;
  let resolveHanging!: (resp: Response) => void;
  globalThis.fetch = (async () => {
    attempts += 1;
    if (attempts === 1) {
      return new Promise<Response>((resolve) => {
        resolveHanging = resolve;
      });
    }
    if (attempts === 2) {
      return new Response("{}", { status: 503 });
    }
    return new Response(JSON.stringify({ footprint: fpAlphabet }), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  }) as typeof fetch;

  const stateView = mountWithHooksV3(
    "app/_components/v3/CatalogExplorerV3.tsx",
    "CatalogExplorerV3",
    { entries, parentOrgs, totalDomains: 2 },
    {
      "@/lib/v3/corpus-snapshot-client": {
        loadStaticCorpusSnapshotV3: async () => null,
        buildVendorFootprintFromSnapshotV3: () => {
          throw new Error("unused");
        }
      }
    }
  );
  const clickAlpha = () => {
    stateView.render();
    const btn = stateView.findElement((type, props) => {
      if (type !== "button") return false;
      const ch = props.children;
      return Array.isArray(ch) && ch[0] === "Alphabet";
    });
    (btn.onClick as () => void)();
  };
  // Select Alphabet (attempt 1 hangs), immediately deselect before it finishes -> must stop loading cleanly
  clickAlpha();
  await stateView.waitFor((m) => m.includes(QUERYING), "initial loading");
  clickAlpha();
  const afterCancel = await stateView.waitFor((m) => !m.includes(QUERYING), "cancel stops loading");
  assert.equal(afterCancel.includes(QUERYING), false);
  // Reselect -> attempt 2 returns 503 -> Retry lookup button appears -> attempt 3 succeeds
  clickAlpha();
  await stateView.waitFor((m) => m.includes(UNAVAILABLE) && m.includes("Retry lookup"), "retryable failure");
  const retryBtn = stateView.findElement(
    (type, props) => type === "button" && props.children === "Retry lookup"
  );
  (retryBtn.onClick as () => void)();
  const pending = stateView.render();
  assert.ok(pending.includes(QUERYING) && pending.includes("Retry lookup"));
  const held = stateView.findElement((type, props) => type === "button" && props.children === "Retry lookup");
  assert.equal(held["aria-disabled"], true);
  (held.onClick as () => void)();
  const afterRetry = await stateView.waitFor((m) => m.includes("99 baseline requests"), "retry succeeds");
  assert.equal(afterRetry.includes(UNAVAILABLE), false);
  resolveHanging(new Response("{}", { status: 503 }));
  stateView.unmount();
});

test("ReportViewV3 updates highlights for selected arm, supports local-only exports without server IDs, and renders WebSockets/Service Workers", () => {
  const report = makeSyntheticReportV3();
  report.leadArm.summary.thirdPartyDomains = 72;
  const shieldsArm = structuredClone(report.leadArm);
  shieldsArm.armId = "shields-standard";
  shieldsArm.label = "Brave Shields (Standard)";
  shieldsArm.conditions.shieldsMode = "standard";
  shieldsArm.summary.thirdPartyDomains = 7;
  shieldsArm.summary.distinctParentOrgs = 4;
  shieldsArm.summary.thirdPartyRequests = 9;
  shieldsArm.summary.totalRequests = 20;
  shieldsArm.network = shieldsArm.network.slice(0, 1);
  shieldsArm.websockets = [
    {
      id: 1,
      phase: "passive-load",
      url: "wss://ws.tracker.example/live",
      domain: "ws.tracker.example",
      registrableDomain: "tracker.example",
      thirdParty: true,
      framesSent: 3,
      framesReceived: 5,
      bytesSent: 120,
      bytesReceived: 450,
      entity: null,
      startedAtMs: 100,
      closedAtMs: null
    }
  ];
  shieldsArm.serviceWorkers = [
    {
      scope: "https://shop.example/",
      scriptUrl: "https://shop.example/sw.js",
      domain: "shop.example",
      state: "activated",
      interceptedRequests: 4
    }
  ];
  report.comparisonArms = [shieldsArm];

  // 1. Switching to Brave Shields (Standard) updates highlights to reflect 7 third-party domains, not lead arm's 72
  const shieldsHtml = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
    report,
    initialArmId: "shields-standard",
    initialTab: "cookies",
    localOnly: true
  });
  assert.match(shieldsHtml, /Key Observed Behaviors \(Brave Shields \(Standard\)\)/);
  assert.match(shieldsHtml, /Contacted 7 third-party domains/);
  assert.doesNotMatch(shieldsHtml, /Contacted 72 third-party domains/);

  // 2. Local-only imported report avoids /api/v3/reports/<id> links and renders local export buttons
  assert.doesNotMatch(shieldsHtml, /\/api\/v3\/reports\//);
  assert.match(shieldsHtml, /Download JSON/);
  assert.match(shieldsHtml, /Print \/ Save PDF/);

  // 3. Cookies & Storage tab renders recorded WebSockets and Service Workers (#360)
  assert.match(shieldsHtml, /ws\.tracker\.example/);
  assert.match(shieldsHtml, /https:\/\/shop\.example\/sw\.js/);
});

test("unlisted catalog link text stays out of headings and live queries", async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  let queries = 0;
  let snapshots = 0;
  globalThis.fetch = async () => { queries++; throw new Error("unexpected query"); };
  try {
    for (const [name, invalid] of [["Synthetic unrecognized label", false], ["X".repeat(129), true]] as const) {
      Object.defineProperty(globalThis, "window", { configurable: true,
        value: { location: { search: "?entity=" + encodeURIComponent(name) } } });
      const view = mountWithHooksV3("app/_components/v3/CatalogExplorerV3.tsx", "CatalogExplorerV3",
        { entries: [], parentOrgs: [], totalDomains: 0 }, {
          "@/lib/v3/corpus-snapshot-client": { loadStaticCorpusSnapshotV3: async () => { snapshots++; return null; } }
        });
      const html = await view.waitFor(text => text.includes(invalid ? "service link is invalid" : UNAVAILABLE), "catalog lookup");
      assert.ok(!html.includes(name));
      assert.equal(html.includes("Service not in the current catalog"), !invalid);
      view.unmount();
    }
    assert.equal(queries, 0);
    assert.equal(snapshots, 1);
  } finally {
    if (original) Object.defineProperty(globalThis, "window", original);
    else Reflect.deleteProperty(globalThis, "window");
  }
});

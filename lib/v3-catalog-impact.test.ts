import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { mountWithHooksV3 } from "./v3-test-hooks";
import { buildVendorFootprintFromSnapshotV3 } from "./v3/corpus-snapshot-client";
import type { EntityFootprintResultV3 } from "./v3/schema";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function footprint(name: string, domain: string, requestIds: number[]): EntityFootprintResultV3 {
  return {
    name, corpusSites: 1, totalSites: 1, prevalencePct: 100,
    sites: [{
      canonicalDomain: domain, reportId: `report-${domain}`, scannedAt: "2026-12-16T00:00:00Z",
      category: "analytics", domainCount: 1, requestCount: requestIds.length, requestIds
    }]
  };
}

function mountCatalog(alpha: EntityFootprintResultV3, beta: EntityFootprintResultV3 | null, snapshot: unknown = null) {
  globalThis.fetch = async (url) => {
    const name = new URL(String(url), "http://localhost").searchParams.get("footprint");
    const result = name === "Alpha" ? alpha : beta;
    return result ? Response.json({ footprint: result }) : new Response("{}", { status: 503 });
  };
  const view = mountWithHooksV3(
    "app/_components/v3/CatalogExplorerV3.tsx", "CatalogExplorerV3",
    { entries: [], parentOrgs: [{ parentOrg: "Beta", entityCount: 1, regions: [] }], totalDomains: 0, initialEntity: "Alpha" },
    { "@/lib/v3/corpus-snapshot-client": { loadStaticCorpusSnapshotV3: async () => snapshot, buildVendorFootprintFromSnapshotV3 } }
  );
  return {
    ...view,
    async toggleBeta() {
      const button = view.findElement((type, props) =>
        type === "button" && Array.isArray(props.children) && props.children[0] === "Beta"
      );
      (button.onClick as () => void)();
      return view.waitFor((html) => !html.includes("Querying corpus footprint"), "selection to settle");
    }
  };
}

test("a fallback rebuilds the full vendor selection from one snapshot and leaves cached live results intact", async () => {
  const snapshot = {
    items: [{ canonicalDomain: "saved.example", reportId: "saved", scannedAt: "2026-12-01T00:00:00Z" }],
    entitySiteStats: {
      Alpha: [{ domain: "saved.example", requests: 1, domains: 1, requestIds: [3] }],
      Beta: [{ domain: "saved.example", requests: 5, domains: 1, requestIds: [1, 2, 3, 4, 5] }]
    }
  };
  const view = mountCatalog(footprint("Alpha", "live.example", [1, 2, 3]), null, snapshot);
  await view.waitFor((m) => m.includes("live.example"), "Alpha from live corpus");
  const combined = await view.toggleBeta();
  assert.match(combined, /Observed on 1 of 1 indexed sites \(100%\), accounting for 5 baseline requests/);
  assert.match(combined, /saved corpus snapshot/);
  assert.match(combined, /saved\.example/);
  assert.match(combined, /Alpha, Beta<\/td><td[^>]*>5<\/td>/);
  assert.doesNotMatch(combined, /live\.example|200%/);
  const live = await view.toggleBeta();
  assert.match(live, /3 baseline requests/);
  assert.match(live, /live\.example/);
  assert.doesNotMatch(live, /saved\.example|saved corpus snapshot/);
  view.unmount();
});

test("two vendors sharing a request count it once within each report", async () => {
  const alpha = footprint("Alpha", "shop.example", [1, 2]);
  const beta = footprint("Beta", "shop.example", [2, 3]);
  alpha.corpusSites = beta.corpusSites = beta.totalSites = 2;
  beta.sites.push(footprint("Beta", "other.example", [1]).sites[0]);
  const view = mountCatalog(alpha, beta);
  await view.waitFor((m) => m.includes("shop.example"), "Alpha");
  const combined = await view.toggleBeta();
  assert.match(combined, /Observed on 2 of 2 indexed sites \(100%\), accounting for 4 baseline requests/);
  assert.match(combined, /Alpha, Beta<\/td><td[^>]*>3<\/td>/);
  view.unmount();
});

test("adding a vendor refreshes the full selection when the number of sites stays the same", async () => {
  const alpha = footprint("Alpha", "yesterday.example", [1]);
  const beta = footprint("Beta", "today.example", [2]);
  alpha.corpusSites = beta.corpusSites = 2;
  const view = mountCatalog(alpha, beta);
  await view.waitFor(m => m.includes("yesterday.example"), "initial vendor");
  alpha.sites = footprint("Alpha", "today.example", [2]).sites;
  const combined = await view.toggleBeta();
  assert.match(combined, /Observed on 1 of 2 indexed sites/);
  assert.doesNotMatch(combined, /yesterday\.example/);
  view.unmount();
});

test("ambiguous request counts never become an exact per-site or corpus total", async () => {
  const alpha = footprint("Alpha", "shop.example", [1, 2]);
  const beta = footprint("Beta", "shop.example", [2, 3]);
  delete alpha.sites[0].requestIds;
  delete beta.sites[0].requestIds;
  const view = mountCatalog(alpha, beta);
  const single = await view.waitFor((m) => m.includes("shop.example"), "Alpha without report-local IDs");
  assert.match(single, /Unique request totals are unavailable/);
  const combined = await view.toggleBeta();
  assert.match(combined, /Observed on 1 of 1 indexed sites \(100%\)/);
  assert.match(combined, /Unique request totals are unavailable/);
  assert.match(combined, /Alpha, Beta<\/td><td[^>]*>Unavailable<\/td>/);
  assert.doesNotMatch(combined, /baseline requests/);
  view.unmount();
});

test("a single approximate aggregate still identifies affected sites without claiming an exact request count", async () => {
  const alpha = footprint("Alpha", "shop.example", [1, 2]);
  delete alpha.sites[0].requestIds;
  alpha.sites[0].requestCountApproximate = true;
  const view = mountCatalog(alpha, null);
  const markup = await view.waitFor((m) => m.includes("shop.example"), "Alpha");
  assert.match(markup, /Observed on 1 of 1 indexed sites \(100%\)/);
  assert.match(markup, /Unique request totals are unavailable/);
  assert.doesNotMatch(markup, /baseline requests/);
  view.unmount();
});

test("conflicting live reports require a fresh lookup before request IDs can be combined", async () => {
  const alpha = footprint("Alpha", "shop.example", [1, 2]);
  const beta = footprint("Beta", "shop.example", [2, 3]);
  beta.sites[0].reportId = "newer-report";
  const view = mountCatalog(alpha, beta);
  await view.waitFor((m) => m.includes("shop.example"), "Alpha");
  const failed = await view.toggleBeta();
  assert.match(failed, /Retry lookup/);
  assert.doesNotMatch(failed, /Observed on|shop\.example/);
  alpha.sites[0].reportId = "newer-report";
  const retry = view.findElement((type, props) => type === "button" && props.children === "Retry lookup");
  (retry.onClick as () => void)();
  const fresh = await view.waitFor((m) => m.includes("3 baseline requests"), "consistent live lookup");
  assert.match(fresh, /newer-report/);
  view.unmount();
});

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { EntityFootprintResultV3 } from "./v3/schema";
import { mountWithHooksV3 } from "./v3-test-hooks";

// The catalog's block impact simulator looks a vendor up in an effect, first
// through the live corpus route and then through the committed snapshot.
// These tests run the real component's effects against a stubbed fetch and a
// stubbed snapshot loader.

const VENDOR = "Example Vendor";
const QUERYING = "Querying corpus footprint…";
const UNAVAILABLE = "Live corpus lookup is currently unavailable.";
const EMPTY_LINE = `No indexed sites currently contact ${VENDOR}.`;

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

test("a lookup that loads and finds no site still says no indexed site contacts the vendor", async () => {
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
        category: "retail",
        requestCount: 3,
        domainCount: 1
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

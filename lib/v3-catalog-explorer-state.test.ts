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

import assert from "node:assert/strict";
import { afterEach, test, type TestContext } from "node:test";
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

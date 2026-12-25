import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { diffScanReportsV3 } from "./v3/runtime/watch-diff";
import type { TemporalReportDiffV3 } from "./v3/schema";
import { makeIndexedRowV3, makeSyntheticReportV3 } from "./v3-test-fixtures";
import { mountWithHooksV3 } from "./v3-test-hooks";
import { loadTsxModule } from "./v3-test-render";

// The site history page computes its comparison in an effect, so a static
// render never sees what a reader sees after choosing another pair. These
// tests run the real component's effects against a stubbed fetch.

const ID_NEWEST = "20261126-aaaa0000000000000000000000000001";
const ID_MIDDLE = "20261125-aaaa0000000000000000000000000002";
const ID_OLDEST = "20261124-aaaa0000000000000000000000000003";
const DIFF_HEADING = "Temporal Regression Diff";
const COMPUTING = "Computing side-by-side privacy regression diff...";
const NOT_FOUND = "One or both reports were not found.";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function pairDiff(previousId: string, currentId: string): TemporalReportDiffV3 {
  return diffScanReportsV3(
    makeSyntheticReportV3({ reportId: previousId, scannedAt: "2026-11-25T12:00:00.000Z" }),
    makeSyntheticReportV3({ reportId: currentId, scannedAt: "2026-11-26T12:00:00.000Z" })
  );
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function mountHistory(totalHistoryCount = 3) {
  return mountWithHooksV3("app/_components/v3/SiteHistoryViewV3.tsx", "SiteHistoryViewV3", {
    domain: "shop.example",
    totalHistoryCount,
    history: [
      makeIndexedRowV3({ reportId: ID_NEWEST, scannedAt: "2026-11-26T12:00:00.000Z" }),
      makeIndexedRowV3({ reportId: ID_MIDDLE, scannedAt: "2026-11-25T12:00:00.000Z" }),
      makeIndexedRowV3({ reportId: ID_OLDEST, scannedAt: "2026-11-24T12:00:00.000Z" })
    ].slice(0, totalHistoryCount)
  }, {}, ["./useLoadMoreV3"]);
}

function chooseBaseline(view: ReturnType<typeof mountHistory>, current: string, next: string): void {
  const select = view.findElement((type, props) => type === "select" && props.value === current);
  (select.onChange as (event: { target: { value: string } }) => void)({ target: { value: next } });
}

async function showFirstPair(view: ReturnType<typeof mountHistory>): Promise<void> {
  const markup = await view.waitFor((m) => m.includes(DIFF_HEADING) && !m.includes(COMPUTING), "the first pair's diff");
  assert.equal(markup.includes(NOT_FOUND), false);
}

test("public history offers comparison only when two scans are available", async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return jsonResponse(200, { ok: true, diff: pairDiff(ID_MIDDLE, ID_NEWEST) });
  };
  for (const count of [0, 1, 2]) {
    const view = mountHistory(count);
    const html = view.render();
    assert.match(html, /Public scan history for shop\.example/);
    assert.match(html, /Unlisted scans do not appear here/);
    assert.equal(html.includes("<table"), count > 0);
    assert.equal(html.match(/<a [^>]*aria-label="Open Report \d+ for shop\.example,[^"]*"[^>]*>Open Report<\/a>/g)?.length ?? 0, count);
    assert.equal(html.match(/<select /g)?.length ?? 0, count === 2 ? 2 : 0);
    if (count < 2) {
      assert.match(html, /A comparison needs two public scans/);
      assert.doesNotMatch(html, /Choose two|Select any two|Computing/);
      assert.equal(calls, 0);
    } else {
      assert.match(html, /Choose two different scans/);
      await showFirstPair(view);
      assert.equal(calls, 1);
    }
    view.unmount();
  }
});

test("the corpus route looks up the entire history domain, never a truncated prefix", async () => {
  const domain = ["a".repeat(63), "b".repeat(63), "c".repeat(63), "d".repeat(61)].join(".");
  const lookups: string[] = [];
  const route = loadTsxModule<{ GET(request: Request): Promise<Response> }>("app/api/v3/corpus/route.ts", {
    "@/lib/scan-limits": { assertReportReadRateLimit() {}, clientKeyFromRequest() { return "local"; } },
    "@/lib/v3/runtime/store-context": {
      getV3RuntimeContext: async () => ({
        reportIndex: {
          getSiteHistory: async (name: string) => { lookups.push(name); return []; },
          countSiteHistory: async (name: string) => { lookups.push(name); return 0; }
        }
      })
    }
  });
  const request = (name: string) => new Request("https://scanner.example/api/v3/corpus?domain=" + name);
  const expected = [domain.split(".").slice(-2).join("."), "example.org", "tenant.github.io", "192.0.2.1"];
  for (const [index, host] of [domain.toUpperCase(), "www.shop.example.org", "blog.tenant.github.io", "192.0.2.1"].entries()) {
    const response = await route.GET(request(host));
    assert.deepEqual(await response.json(), { ok: true, domain: expected[index], history: [], total: 0 });
  }
  for (const invalid of [domain + "e", "", "%20", "empty..label", "site.-invalid", "a".repeat(64) + ".example"]) {
    assert.equal((await route.GET(request(invalid))).status, 400);
  }
  assert.deepEqual(lookups, expected.flatMap(name => [name, name]));
});

test("history matches the stored domain case-insensitively, as the index does", async () => {
  const diff = { ...pairDiff(ID_MIDDLE, ID_NEWEST), canonicalDomain: "Shop.Example" };
  globalThis.fetch = async () => jsonResponse(200, { ok: true, diff });
  const view = mountHistory();
  const html = await view.waitFor((m) => !m.includes(COMPUTING), "mixed-case comparison");
  assert.match(html, /Temporal Regression Diff/);
  view.unmount();
});

test("a successful diff response must name the selected reports in the selected order and site", async () => {
  for (const diff of [
    pairDiff(ID_NEWEST, ID_MIDDLE),
    pairDiff(ID_OLDEST, ID_NEWEST),
    { ...pairDiff(ID_MIDDLE, ID_NEWEST), canonicalDomain: "other.example" },
    { ...pairDiff(ID_MIDDLE, ID_NEWEST), previousScannedAt: "2026-11-18T12:00:00.000Z" },
    { ...pairDiff(ID_MIDDLE, ID_NEWEST), currentScannedAt: "2026-11-19T12:00:00.000Z" }
  ]) {
    globalThis.fetch = async () => jsonResponse(200, { ok: true, diff });
    const view = mountHistory();
    const markup = await view.waitFor((m) => !m.includes(COMPUTING), "comparison result");
    assert.ok(!markup.includes(DIFF_HEADING));
    assert.match(markup, /does not match the selected snapshots/);
    view.unmount();
  }
});

test("ambiguous and oversized history replies leave the report rows available without a comparison", async () => {
  const pair = JSON.stringify(pairDiff(ID_MIDDLE, ID_NEWEST));
  for (const response of [
    new Response('{"ok":false,"ok":true,"diff":' + pair + '}'),
    new Response('{"ok":true,"diff":' + pair + '}', { headers: { "content-length": "9000000" } })
  ]) {
    globalThis.fetch = async () => response;
    const view = mountHistory();
    const html = await view.waitFor(m => !m.includes(COMPUTING), "refused comparison");
    assert.ok(!html.includes(DIFF_HEADING));
    assert.ok(html.includes("All Snapshots"));
    assert.match(html, /Saved comparison/);
    view.unmount();
  }
});

test("a matching pair with incomplete evidence shows an error instead of a broken or invented delta", async () => {
  const valid = pairDiff(ID_MIDDLE, ID_NEWEST);
  for (const diff of [
    { ...valid, comparability: { ...valid.comparability, reasons: undefined } },
    { ...valid, metrics: {} },
    { ...valid, metrics: { ...valid.metrics, cookiesDelta: null } },
    { ...valid, regressions: [null] },
    { ...valid, improvements: [{}] }
  ]) {
    globalThis.fetch = async () => jsonResponse(200, { ok: true, diff });
    const view = mountHistory();
    const html = await view.waitFor((m) => !m.includes(COMPUTING), "incomplete evidence");
    assert.match(html, /Could not compute temporal diff/);
    assert.ok(!html.includes(DIFF_HEADING));
    assert.ok(html.includes("All Snapshots"));
    view.unmount();
  }
});

test("a changed history page cannot silently duplicate rows, mix domains or trap the reader at one offset", async () => {
  const next = makeIndexedRowV3({ reportId: "20261123-aaaa0000000000000000000000000004" });
  const last = makeIndexedRowV3({ reportId: "20261122-aaaa0000000000000000000000000005" });
  for (const [history, total] of [
    [[makeIndexedRowV3({ reportId: ID_NEWEST }), next], 5],
    [[next, next], 5],
    [[{ ...next, reportId: 1 }, last], 5],
    [[{ ...next, canonicalDomain: "other.example" }, last], 5],
    [[next, last], 6],
    [[], 5]
  ]) {
    globalThis.fetch = async (url) => String(url).includes("/corpus?")
      ? jsonResponse(200, { ok: true, domain: "shop.example", history, total })
      : jsonResponse(200, { ok: true, diff: pairDiff(ID_MIDDLE, ID_NEWEST) });
    const view = mountHistory(5);
    await showFirstPair(view);
    const button = view.findElement((type) => type === "button");
    (button.onClick as () => void)();
    const markup = await view.waitFor((m) => !m.includes("Loading older"), "history page");
    assert.match(markup, /[Rr]eload/);
    assert.ok(!markup.includes(next.reportId));
    assert.ok(markup.includes("showing 3"));
    view.unmount();
  }
});

for (const failure of [
  {
    name: "an incomplete comparison",
    fail: async () => jsonResponse(200, { ok: true, diff: { previousReportId: ID_OLDEST, currentReportId: ID_NEWEST, canonicalDomain: "shop.example" } }),
    message: "Could not compute temporal diff."
  },
  {
    name: "an ok: false answer",
    fail: async () => jsonResponse(404, { ok: false, error: NOT_FOUND }),
    message: NOT_FOUND
  },
  {
    name: "a network failure",
    fail: async (): Promise<Response> => {
      throw new TypeError("Failed to fetch https://private.invalid/internal");
    },
    message: "Could not reach the scanner. Check your connection and try again."
  }
]) {
  test(`a failed comparison after ${failure.name} shows no earlier pair's diff under its error`, async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return calls === 1 ? jsonResponse(200, { ok: true, diff: pairDiff(ID_MIDDLE, ID_NEWEST) }) : failure.fail();
    }) as typeof fetch;

    const view = mountHistory();
    await showFirstPair(view);

    chooseBaseline(view, ID_MIDDLE, ID_OLDEST);
    const markup = await view.waitFor(
      (m) => m.includes(failure.message) && !m.includes(COMPUTING),
      "the second pair's error"
    );
    assert.equal(calls, 2);
    assert.ok(!markup.includes("private.invalid"), "transport details must stay private");
    assert.equal(markup.includes(DIFF_HEADING), false, "the earlier pair's diff must not stay under the error");
    view.unmount();
  });
}

test("a late response cannot replace a newer selection even when the transport ignores cancellation", async () => {
  let release!: (response: Response) => void;
  const delayed = new Promise<Response>((resolve) => { release = resolve; });
  let calls = 0;
  globalThis.fetch = async () => ++calls === 2
    ? delayed
    : jsonResponse(200, { ok: true, diff: pairDiff(ID_MIDDLE, ID_NEWEST) });
  const view = mountHistory();
  await showFirstPair(view);
  chooseBaseline(view, ID_MIDDLE, ID_OLDEST);
  assert.ok(view.render().includes(COMPUTING));
  chooseBaseline(view, ID_OLDEST, ID_MIDDLE);
  await showFirstPair(view);
  assert.equal(calls, 3);
  release(jsonResponse(200, { ok: true, diff: pairDiff(ID_OLDEST, ID_NEWEST) }));
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.ok(view.render().includes(DIFF_HEADING));
  view.unmount();
});

test("choosing the same report for both sides while a comparison is in flight leaves no loading line", async () => {
  let release: (response: Response) => void = () => {};
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    if (calls === 1) return jsonResponse(200, { ok: true, diff: pairDiff(ID_MIDDLE, ID_NEWEST) });
    return new Promise<Response>((resolve) => {
      release = resolve;
    });
  }) as typeof fetch;

  const view = mountHistory();
  await showFirstPair(view);

  chooseBaseline(view, ID_MIDDLE, ID_OLDEST);
  let markup = view.render();
  assert.ok(markup.includes(COMPUTING));
  assert.equal(markup.includes(DIFF_HEADING), false, "the earlier pair's diff must not show while another pair loads");

  chooseBaseline(view, ID_OLDEST, ID_NEWEST);
  release(jsonResponse(200, { ok: true, diff: pairDiff(ID_OLDEST, ID_NEWEST) }));
  markup = await view.waitFor((m) => !m.includes(COMPUTING), "the loading line to clear");
  assert.equal(markup.includes(DIFF_HEADING), false);
  view.unmount();
});

test("choosing the same report for both sides after a failed comparison clears the error", async () => {
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    return calls === 1
      ? jsonResponse(200, { ok: true, diff: pairDiff(ID_MIDDLE, ID_NEWEST) })
      : jsonResponse(404, { ok: false, error: NOT_FOUND });
  }) as typeof fetch;

  const view = mountHistory();
  await showFirstPair(view);
  chooseBaseline(view, ID_MIDDLE, ID_OLDEST);
  await view.waitFor((m) => m.includes(NOT_FOUND) && !m.includes(COMPUTING), "the second pair's error");

  chooseBaseline(view, ID_OLDEST, ID_NEWEST);
  const markup = view.render();
  assert.equal(markup.includes(NOT_FOUND), false, "an error for another pair must not stay on screen");
  assert.equal(markup.includes(COMPUTING), false);
  assert.equal(markup.includes(DIFF_HEADING), false);
  view.unmount();
});

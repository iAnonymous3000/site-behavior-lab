import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { diffScanReportsV3 } from "./v3/runtime/watch-diff";
import type { TemporalReportDiffV3 } from "./v3/schema";
import { makeIndexedRowV3, makeSyntheticReportV3 } from "./v3-test-fixtures";
import { mountWithHooksV3 } from "./v3-test-hooks";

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

function mountHistory() {
  return mountWithHooksV3("app/_components/v3/SiteHistoryViewV3.tsx", "SiteHistoryViewV3", {
    domain: "shop.example",
    history: [
      makeIndexedRowV3({ reportId: ID_NEWEST, scannedAt: "2026-11-26T12:00:00.000Z" }),
      makeIndexedRowV3({ reportId: ID_MIDDLE, scannedAt: "2026-11-25T12:00:00.000Z" }),
      makeIndexedRowV3({ reportId: ID_OLDEST, scannedAt: "2026-11-24T12:00:00.000Z" })
    ]
  });
}

function chooseBaseline(view: ReturnType<typeof mountHistory>, current: string, next: string): void {
  const select = view.findElement((type, props) => type === "select" && props.value === current);
  (select.onChange as (event: { target: { value: string } }) => void)({ target: { value: next } });
}

async function showFirstPair(view: ReturnType<typeof mountHistory>): Promise<void> {
  const markup = await view.waitFor((m) => m.includes(DIFF_HEADING) && !m.includes(COMPUTING), "the first pair's diff");
  assert.equal(markup.includes(NOT_FOUND), false);
}

for (const failure of [
  {
    name: "an ok: false answer",
    fail: async () => jsonResponse(404, { ok: false, error: NOT_FOUND }),
    message: NOT_FOUND
  },
  {
    name: "a network failure",
    fail: async (): Promise<Response> => {
      throw new TypeError("Failed to fetch");
    },
    message: "Failed to fetch"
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
    assert.equal(markup.includes(DIFF_HEADING), false, "the earlier pair's diff must not stay under the error");
    view.unmount();
  });
}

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

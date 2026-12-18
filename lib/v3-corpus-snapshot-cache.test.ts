import assert from "node:assert/strict";
import test from "node:test";
import { makeIndexedRowV3 } from "./v3-test-fixtures";
import { loadStaticCorpusSnapshotV3 } from "./v3/corpus-snapshot-client";

// The loader caches one promise per URL in module state, so each case uses
// its own base path.

const SNAPSHOT = { schemaVersion: 1, generatedAt: "2026-01-01T00:00:00.000Z", stats: {}, items: [] };

async function withFetch(answers: Array<() => Promise<Response>>, run: (calls: () => number) => Promise<void>) {
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    const answer = answers[Math.min(calls, answers.length - 1)];
    calls += 1;
    return answer();
  }) as typeof fetch;
  try {
    await run(() => calls);
  } finally {
    globalThis.fetch = realFetch;
  }
}

const okJson = (body: unknown) => async () => new Response(JSON.stringify(body), { status: 200 });

test("a snapshot fetch that rejects is not cached, so the next call fetches again", async () => {
  await withFetch([async () => Promise.reject(new TypeError("network down")), okJson(SNAPSHOT)], async (calls) => {
    assert.equal(await loadStaticCorpusSnapshotV3("/cache-case-rejected"), null);
    assert.deepEqual(await loadStaticCorpusSnapshotV3("/cache-case-rejected"), SNAPSHOT);
    assert.equal(calls(), 2);
  });
});

test("a snapshot answer that is not ok is not cached, so the next call fetches again", async () => {
  await withFetch([async () => new Response("", { status: 503 }), okJson(SNAPSHOT)], async (calls) => {
    assert.equal(await loadStaticCorpusSnapshotV3("/cache-case-not-ok"), null);
    assert.deepEqual(await loadStaticCorpusSnapshotV3("/cache-case-not-ok"), SNAPSHOT);
    assert.equal(calls(), 2);
  });
});

test("a served snapshot that fails the shape check stays cached and is fetched once", async () => {
  await withFetch([okJson({ schemaVersion: 2, stats: {}, items: [] }), okJson(SNAPSHOT)], async (calls) => {
    assert.equal(await loadStaticCorpusSnapshotV3("/cache-case-malformed"), null);
    assert.equal(await loadStaticCorpusSnapshotV3("/cache-case-malformed"), null);
    assert.equal(calls(), 1);
  });
});

test("a duplicate snapshot field never supplies or poisons the saved fallback", async () => {
  const duplicate = '{"items":null,' + JSON.stringify(SNAPSHOT).slice(1);
  await withFetch([async () => new Response(duplicate), okJson(SNAPSHOT)], async (calls) => {
    assert.equal(await loadStaticCorpusSnapshotV3("/cache-case-duplicate"), null);
    assert.deepEqual(await loadStaticCorpusSnapshotV3("/cache-case-duplicate"), SNAPSHOT);
    assert.equal(calls(), 2);
  });
});

test("a good snapshot stays cached and is fetched once", async () => {
  await withFetch([okJson(SNAPSHOT)], async (calls) => {
    assert.deepEqual(await loadStaticCorpusSnapshotV3("/cache-case-good"), SNAPSHOT);
    assert.deepEqual(await loadStaticCorpusSnapshotV3("/cache-case-good"), SNAPSHOT);
    assert.equal(calls(), 1);
  });
});

test("the cached snapshot includes partial analytics matches from older rows under current rules", async () => {
  const stats = {
    distinctSites: 3, knownNetworkStatusSites: 3, measuredNetworkSites: 1,
    derivedCountsCurrentSites: 1, sitesWithServerSideTagging: 0
  };
  const partial = makeIndexedRowV3({ networkProbeStatus: "partial", serverSideTaggingEndpoints: 2 });
  const items = [
    makeIndexedRowV3({ canonicalDomain: "complete.example" }),
    partial,
    { ...partial, canonicalDomain: "older.example", derivedCountsVersion: undefined }
  ];
  await withFetch([okJson({ ...SNAPSHOT, stats, items })], async (calls) => {
    const loaded = await loadStaticCorpusSnapshotV3("/cache-case-partial-analytics");
    assert.deepEqual(loaded?.stats, {
      ...stats, partialNetworkSitesWithCurrentCounts: 1, sitesWithFirstPartyAnalyticsOnPartialVisits: 1
    });
    assert.equal(await loadStaticCorpusSnapshotV3("/cache-case-partial-analytics"), loaded);
    assert.equal(calls(), 1);
  });
});

import assert from "node:assert/strict";
import { afterEach, test, type TestContext } from "node:test";
import { isValidElement, type ReactNode } from "react";
import { fixtureReceiptV3, makeSyntheticReportV3 } from "./v3-test-fixtures";
import { scanTokenCost } from "./edge-scan-gate";
import type { CorpusOverviewStatsV3, IndexedReportRowV3 } from "./v3/schema";
import { filterStaticCorpusSnapshotV3 } from "./v3/corpus-snapshot-client";
import { mountWithHooksV3 } from "./v3-test-hooks";

const liveScan = { receiptVersion: 1, scannerVersion: makeSyntheticReportV3().provenance.scannerVersion };

// The corpus explorer lists reports in an effect, first through the live
// corpus route and then through the committed snapshot. These tests run the
// real component's effects against a stubbed fetch and a stubbed snapshot
// loader.

const UNAVAILABLE = "We couldn’t load the report index.";
const NO_MATCH = "No v3 reports match these filters yet.";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function mountSearch(snapshot: unknown, name = "CorpusExplorerV3") {
  return mountWithHooksV3(`app/_components/v3/${name}.tsx`, name, {}, {
    "@/lib/v3/corpus-snapshot-client": {
      loadStaticCorpusSnapshotV3: async () => snapshot,
      filterStaticCorpusSnapshotV3
    },
    "./ReportViewV3": { ReportViewV3: ({ embedded }: { embedded?: boolean }) => embedded ? "Embedded report" : "Standalone report" }
  }, ["./useCorpusSearchV3", "./useLoadMoreV3", "../../investigate/use-leave-warning"]);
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
  const view = mountSearch(snapshot);
  view.render();
  t.mock.timers.tick(200);
  const markup = await view.waitFor(predicate, label);
  view.unmount();
  return markup;
}

test("when the corpus list cannot load, the explorer does not also say no report matches the filters", async (t) => {
  globalThis.fetch = (async () => new Response("{}", { status: 503 })) as typeof fetch;
  const markup = await settled(t, null, (m) => m.includes(UNAVAILABLE), "the corpus error");
  assert.match(markup, /Refresh results/);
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
  assert.doesNotMatch(markup, /Run a live scan above|seed-v3-corpus/);
  assert.match(markup, /unlisted/);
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
        JSON.stringify({ ok: true, authenticated: false, turnstile: false, scansAvailable: true, liveScan }),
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

  const view = mountSearch(null);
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
    (m) => m.includes("Plan visit") && !m.includes("Retry status check"),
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
  assert.equal(expanded.match(/<h1\b/g)?.length, 1);
  view.unmount();
});

function changeDomain(view: ReturnType<typeof mountSearch>, domain: string, apply = true) {
  const input = view.findElement((type, props) => type === "input" && props.type !== "url" && props.placeholder === "e.g. example.com");
  (input.onChange as (event: { target: { value: string } }) => void)({ target: { value: domain } });
  const draft = view.render();
  assert.match(draft, /Filters changed/);
  if (!apply) return draft;
  const form = view.findElement((tag, props) => tag === "form" && props["aria-label"] === "Filter public reports");
  (form.onSubmit as (event: { preventDefault(): void }) => void)({ preventDefault() {} });
  return view.render();
}

function clickMore(view: ReturnType<typeof mountSearch>) {
  const button = view.findElement((type, props) => type === "button" && String(props.children).startsWith("Load more sites"));
  (button.onClick as () => void)();
  view.render();
}

function changeScanInput(view: ReturnType<typeof mountSearch>, type: "url" | "password", value: string) {
  const input = view.findElement((tag, props) => tag === "input" && props.type === type);
  (input.onChange as (event: { target: { value: string } }) => void)({ target: { value } });
  return view.render();
}

function submitScan(view: ReturnType<typeof mountSearch>) {
  const form = view.findElement(tag => tag === "form");
  return (form.onSubmit as (event: { preventDefault(): void }) => Promise<void>)({ preventDefault() {} });
}

function confirmScan(view: ReturnType<typeof mountSearch>) {
  const find = (node: ReactNode): (() => Promise<void>) | null => {
    if (Array.isArray(node)) {
      for (const child of node) {
        const handler = find(child);
        if (handler) return handler;
      }
      return null;
    }
    if (!isValidElement<{ onConfirm?: () => Promise<void>; disabled?: boolean; children?: ReactNode }>(node)) return null;
    if (node.props.onConfirm) {
      assert.equal(node.props.disabled, false);
      return node.props.onConfirm;
    }
    return find(node.props.children);
  };
  const confirm = find(view.tree());
  assert.ok(confirm, "explicit confirmation must be present");
  return confirm();
}

function freshResponse(submission: Record<string, unknown>) {
  const report = makeSyntheticReportV3({ scannedAt: new Date().toISOString(), targetUrl: String(submission.url) });
  report.leadArm.conditions.activeInputProbe = false;
  report.leadArm.keystrokes = { fieldsTyped: 0, fieldTypes: [], iframeFieldsTyped: 0, shadowDomFieldsTyped: 0, leaks: [] };
  report.leadArm.probes.keystrokes = { status: "skipped", reason: "probe-disabled" };
  report.leadArm.phases[3].status = "skipped";
  return Response.json(fixtureReceiptV3(report, String(submission.requestId)));
}

test("the static explorer without a scanner links to published JSON and omits live controls", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const paths: string[] = [];
  globalThis.fetch = async input => {
    paths.push(String(input));
    return Response.json({});
  };
  const row = makeIndexedRow(1);
  const view = mountWithHooksV3("app/_components/v3/CorpusExplorerV3.tsx", "CorpusExplorerV3", { initialItems: [row] }, {
    "@/app/client-runtime": { STATIC_EXPORT: true, LIVE_SCAN_API_BASE: "", STATIC_BASE_PATH: "/lab" }
  }, ["./useCorpusSearchV3", "./useLoadMoreV3", "../../investigate/use-leave-warning"]);
  const markup = view.render();
  assert.ok(markup.includes(`href="/lab/v3/reports/${row.reportId}.json"`));
  assert.equal(markup.match(/<form\b/g)?.length, 1);
  assert.match(markup, /<form aria-label="Filter public reports"/);
  assert.doesNotMatch(markup, /Website URL|Plan visit|\/v3\/sites\//);
  changeDomain(view, "local-only.example");
  t.mock.timers.tick(250);
  assert.ok(paths.every(path => !path.includes("local-only")));
  assert.equal(paths.some(path => path.includes("/api/health")), false);
  view.unmount();
});

test("the advanced scanner explains unlisted access and only states the live scanner's validated expiry", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const store = { healthy: true, schemaReady: true, blobBackend: "r2", indexBackend: "d1-http" };
  for (const [maxAgeDays, expected] of [[1, "expires after 1 day."], [3, "expires after 3 days."], [8, "is temporary."]] as const) {
    globalThis.fetch = async () => Response.json({
      ok: true, scansAvailable: true, liveScan, capabilities: { shieldsComparison: true, gpcComparison: true },
      checks: { v3ReportStore: { ...store, maxAgeDays } }
    });
    const view = mountSearch(null);
    const pending = view.render();
    assert.match(pending, /Checking scanner availability/);
    assert.match(pending, /The link is temporary/);
    const ready = await view.waitFor(m => m.includes("Plan visit"), "available scanner");
    assert.match(ready, /Anyone with the link can read the unlisted report/);
    assert.ok(ready.includes(`The link ${expected}`));
    assert.ok(ready.indexOf("unlisted report") < ready.indexOf("Plan visit"));
    assert.match(ready, /2 of 2 selected\. Clear a choice/);
    const input = view.findElement((tag, props) => tag === "input" && props.type === "url");
    assert.match(String(input["aria-describedby"]), /scan-notice/);
    const button = view.findElement((tag, props) => tag === "button" && props.type === "submit");
    assert.equal(button["aria-describedby"], "scan-notice");
    assert.equal(button.disabled, false);
    view.unmount();
  }
});

for (const scenario of ["available", "unavailable", "unavailable after selecting aggressive", "engine unavailable"] as const) {
  test(`advanced scan choices and quota match Shields availability: ${scenario}`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const health = Promise.withResolvers<Response>();
    const requests: { comparisons: string[]; gpcEnabled: boolean; consentMode: string }[] = [];
    globalThis.fetch = async (input, init) => {
      if (String(input).endsWith("/api/health")) return health.promise;
      if (init?.method === "POST") requests.push(JSON.parse(String(init.body)));
      return Response.json({});
    };
    const view = mountSearch(null);
    t.after(() => view.unmount());
    const choice = (label: string) => {
      const { children } = view.findElement((tag, props) =>
        tag === "label" && Array.isArray(props.children) && props.children.includes(label));
      assert.ok(Array.isArray(children));
      return children[0].props as { checked: boolean; disabled: boolean; onChange(): void };
    };
    const standard = "Brave Shields rules (standard)";
    const aggressive = "Brave Shields rules (aggressive)";
    const available = scenario === "available";
    view.render();
    changeScanInput(view, "url", "example.org");
    if (scenario === "unavailable after selecting aggressive") {
      choice(standard).onChange();
      view.render();
      assert.equal(choice(aggressive).disabled, false);
      choice(aggressive).onChange();
      view.render();
      assert.equal(choice(aggressive).checked, true);
    }
    // An unrelated degradation alone must leave the Shields choices intact.
    health.resolve(Response.json({
      ok: true, scansAvailable: true, liveScan, status: "degraded",
      ...(scenario === "engine unavailable"
        ? { capabilities: { gpcComparison: true, shieldsComparison: true }, checks: { adblock: { engine: "unavailable" } } }
        : { capabilities: { shieldsComparison: available, gpcComparison: true, consentComparison: true } })
    }));
    const ready = await view.waitFor(m => m.includes("Plan visit"), "available scanner");
    assert.equal(ready.includes("Brave Shields comparisons are currently unavailable"), !available);
    assert.match(ready, available ? /2 of 2 selected/ : /1 of 1 selected/);
    assert.match(ready, /baselines and the default single visit have Global Privacy Control \(GPC\) off/);
    assert.match(ready, /German, Berlin time/);
    assert.match(ready, available ? /3 visits planned/ : /2 visits planned/);
    assert.equal(choice(standard).checked, available);
    assert.equal(choice(standard).disabled, !available);
    assert.equal(choice(aggressive).checked, false);
    assert.equal(choice(aggressive).disabled, true);
    assert.equal(choice("Global Privacy Control (GPC)").checked, true);
    assert.doesNotMatch(ready, /Try to reject all cookies/);
    await submitScan(view);
    assert.match(view.render(), available ? /3 isolated visits/ : /2 isolated visits/);
    assert.equal(requests.length, 0);
    await confirmScan(view);
    assert.equal(requests.length, 1);
    assert.deepEqual(requests[0].comparisons, available ? ["shields-standard", "gpc"] : ["gpc"]);
    assert.equal(requests[0].gpcEnabled, false);
    assert.equal(requests[0].consentMode, "observe");
    assert.equal(scanTokenCost(requests[0]), available ? 3 : 2);
  });
}

test("form submission by keyboard respects health, operator access and an in-flight scan", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const scan = Promise.withResolvers<Response>();
  const requests: RequestInit[] = [];
  let health: object = { ok: true };
  globalThis.fetch = async (input, init) => {
    if (init?.method === "POST") {
      requests.push(init);
      return scan.promise;
    }
    return Response.json(String(input).endsWith("/api/health") ? health : {});
  };
  const view = mountSearch(null);
  view.render();
  changeScanInput(view, "url", "unknown.example/path?secret=1#secret");
  await submitScan(view);
  await view.waitFor(m => m.includes("Scanner status unavailable"), "incomplete health answer");
  await submitScan(view);
  const retry = () => {
    const button = view.findElement((tag, props) => tag === "button" && props.children === "Retry status check");
    (button.onClick as () => void)();
  };
  health = { ok: true, scansAvailable: false };
  retry();
  await view.waitFor(m => m.includes("temporarily closed"), "closed scanner");
  await submitScan(view);
  health = { ok: true, scansAvailable: true, liveScan, authenticated: true };
  retry();
  await view.waitFor(m => m.includes("Plan visit"), "operator scanner");
  await submitScan(view);
  assert.match(view.render(), /Scanner access token/);
  assert.match(view.render(), /disabled=""[^>]*>Start 1 visit/);
  assert.equal(requests.length, 0);
  changeScanInput(view, "password", "operator-test-token");
  changeScanInput(view, "url", "https://user:secret@unknown.example/");
  await submitScan(view);
  assert.match(view.render(), /aria-invalid="true"/);
  assert.equal(requests.length, 0);
  const valid = changeScanInput(view, "url", "unknown.example/path?secret=1#secret");
  assert.doesNotMatch(valid, /aria-invalid="true"/);
  await submitScan(view);
  const plan = view.render();
  assert.match(plan, /Review your visit/);
  assert.doesNotMatch(plan, /secret=1|#secret/);
  assert.equal(requests.length, 0);
  const first = confirmScan(view);
  const repeated = confirmScan(view);
  assert.match(view.render(), /Keep this tab open until the visit finishes.*open in a new tab/);
  scan.resolve(new Response(null, { status: 429 }));
  await Promise.all([first, repeated]);
  assert.equal(requests.length, 1);
  assert.equal(JSON.parse(String(requests[0].body)).url, "https://unknown.example/path");
  assert.equal(new Headers(requests[0].headers).get("x-site-behavior-lab-access-token"), "operator-test-token");
  assert.match(view.render(), /role="alert"[^>]*>The scanner has reached a request limit/);
  view.unmount();
});

test("F23: completing an unlisted scan leaves the current filter and its public results untouched", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const scan = Promise.withResolvers<Response>();
  const queries: string[] = [];
  let submission: Record<string, unknown> | undefined;
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === "/api/health") return Response.json({ ok: true, authenticated: false, turnstile: false, scansAvailable: true, liveScan });
    if (url.pathname === "/api/v3/scan") {
      submission = JSON.parse(String(init?.body));
      return scan.promise;
    }
    const q = url.searchParams.get("q");
    queries.push(url.searchParams.get("view") ?? q ?? "");
    return Response.json({ items: [makeIndexedRow(q ? 2 : 1)], total: 1 });
  };
  const view = mountSearch(null);
  view.render();
  t.mock.timers.tick(200);
  await view.waitFor((m) => m.includes("site-1.example") && m.includes("Plan visit"), "first page and scan form");
  const url = view.findElement((type, props) => type === "input" && props.type === "url");
  (url.onChange as (event: { target: { value: string } }) => void)({ target: { value: "https://unlisted.example" } });
  view.render();
  await submitScan(view);
  assert.match(view.render(), /Review your visit/);
  assert.equal(Boolean(submission), false);
  const pending = confirmScan(view);
  await view.waitFor(() => Boolean(submission), "viewer and report validator ready, then scan submitted");
  assert.ok(submission);
  assert.equal(submission.visibility ?? "unlisted", "unlisted");
  changeDomain(view, "site-2");
  t.mock.timers.tick(200);
  await view.waitFor((m) => m.includes("site-2.example"), "second filter");
  scan.resolve(freshResponse(submission));
  await pending;
  const markup = view.render();
  assert.match(markup, /Embedded report/);
  assert.match(markup, /site-2\.example/);
  assert.doesNotMatch(markup, /site-1\.example/);
  assert.equal(markup.match(/<h1\b/g)?.length, 1);
  assert.deepEqual(queries, ["stats", "", "site-2"]);
  view.unmount();
});

test("the explorer can retry a failed viewer chunk without losing the unlisted link or repeating the scan", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let scans = 0;
  let loads = 0;
  globalThis.fetch = async (input, init) => {
    if (init?.method === "POST") {
      scans++;
      return freshResponse(JSON.parse(String(init.body)));
    }
    return Response.json(String(input).endsWith("/api/health") ? { ok: true, scansAvailable: true, liveScan } : {});
  };
  const view = mountWithHooksV3("app/_components/v3/CorpusExplorerV3.tsx", "CorpusExplorerV3", {}, {
    "./ReportViewV3": {
      get ReportViewV3() {
        if (++loads === 1) throw new Error("Viewer chunk unavailable");
        return ({ report }: { report: { reportId: string } }) => `Recovered ${report.reportId}`;
      }
    }
  }, ["./useCorpusSearchV3", "./useLoadMoreV3", "../../investigate/use-leave-warning"]);
  t.after(() => view.unmount());
  await view.waitFor(m => m.includes("Plan visit"), "available scanner");
  changeScanInput(view, "url", "example.org");
  assert.equal(loads, 0);
  await submitScan(view);
  assert.match(view.render(), /Review your visit/);
  assert.equal(scans, 0);
  await confirmScan(view);
  const failed = await view.waitFor(m => m.includes("Retry report viewer"), "viewer failure");
  assert.match(failed, /href="[^"]*\/v3\/reports\/20261126-11112222333344445555666677778888"/);
  assert.match(failed, /Report ready/);
  assert.match(failed, /Save evidence \(JSON\)/);
  assert.match(failed, /Copy unlisted link/);
  assert.match(failed, /<time dateTime="\d{4}-\d{2}-\d{2}T/i);
  const retry = view.findElement((tag, props) => tag === "button" && props.children === "Retry report viewer");
  await (retry.onClick as () => Promise<void>)();
  const recovered = view.render();
  assert.match(recovered, /Recovered 20261126-11112222333344445555666677778888/);
  assert.match(recovered, /<time dateTime="\d{4}-\d{2}-\d{2}T/i);
  assert.doesNotMatch(recovered, /Retry report viewer/);
  assert.equal(scans, 1);
  assert.equal(loads, 2);
});

for (const [name, sort, delay] of [["CorpusExplorerV3", "newest", 200], ["DeepCorpusSection", "third-parties", 150]] as const) {
  test(`${name} sends only a public domain, rejects unsafe filters locally and recovers from an outage`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const calls: URL[] = [];
    globalThis.fetch = async input => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname !== "/api/v3/corpus" || url.searchParams.has("view")) return Response.json({});
      calls.push(url);
      if (calls.length === 1) return new Response(null, { status: 503 });
      return Response.json({ items: [makeIndexedRow(1)], total: 1 });
    };
    const view = mountSearch(null, name);
    view.render();
    t.mock.timers.tick(delay);
    await view.waitFor(m => m.includes("Refresh results"), "index retry");
    const retry = view.findElement((type, props) => type === "button" && props.children === "Refresh results");
    (retry.onClick as () => void)();
    view.render();
    t.mock.timers.tick(delay);
    await view.waitFor(m => m.includes("site-1.example"), "retried index");
    changeDomain(view, "draft.example", false);
    t.mock.timers.tick(delay * 5);
    assert.equal(calls.length, 2, "a draft must stay in the tab");
    const clear = view.findElement((tag, props) => tag === "button" && props.children === "Clear filters");
    (clear.onClick as () => void)();
    view.render();
    t.mock.timers.tick(delay * 5);
    assert.equal(calls.length, 2, "clearing the draft must not submit it");
    for (const privateValue of ["user@shop.example", "shop.example?state=private", "example/private", "https://", "name%40host"]) {
      changeDomain(view, privateValue);
      t.mock.timers.tick(delay);
      await view.waitFor(m => m.includes("Check the domain"), "invalid filter");
    }
    assert.equal(calls.length, 2);
    changeDomain(view, "https://user:" + "x".repeat(150) + "@www.store.shop.example/path?private=one#fragment");
    t.mock.timers.tick(delay);
    const filtered = await view.waitFor(m => m.includes("site-1.example"), "hostname filter");
    assert.doesNotMatch(filtered, /xxx|private=one|#fragment/);
    assert.equal(calls.length, 3);
    assert.equal(calls[2].searchParams.get("q"), "store.shop.example");
    assert.doesNotMatch(calls[2].href, /user|xxx|private|fragment|path/);
    view.unmount();
  });

  test(`F23: ${name} cancels stale pages before the debounce and ignores late first-page answers`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const more = Promise.withResolvers<Response>();
    const first = Promise.withResolvers<Response>();
    const calls: { sort: string | null; signal?: AbortSignal | null }[] = [];
    globalThis.fetch = async (input, init) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname !== "/api/v3/corpus" || url.searchParams.has("view")) return Response.json({});
      calls.push({ sort: url.searchParams.get("sort"), signal: init?.signal });
      if (url.searchParams.has("offset")) return more.promise;
      if (url.searchParams.get("q") === "first") return first.promise;
      const latest = url.searchParams.get("q") === "latest";
      return Response.json({ items: [makeIndexedRow(latest ? 3 : 1)], total: latest ? 1 : 2 });
    };
    const view = mountSearch(null, name);
    view.render();
    t.mock.timers.tick(delay - 1);
    assert.equal(calls.length, 0);
    t.mock.timers.tick(1);
    await view.waitFor((m) => m.includes("Load more sites"), "first result");
    clickMore(view);
    assert.equal(calls[0].sort, sort);
    const waiting = changeDomain(view, "first");
    assert.equal(calls[1].signal?.aborted, true);
    assert.doesNotMatch(waiting, /site-1\.example|Load more sites/);
    more.resolve(Response.json({ items: [makeIndexedRow(2)], total: 2 }));
    t.mock.timers.tick(delay);
    changeDomain(view, "latest");
    assert.equal(calls[2].signal?.aborted, true);
    t.mock.timers.tick(delay);
    await view.waitFor((m) => m.includes("site-3.example"), "newest result");
    first.resolve(Response.json({ items: [makeIndexedRow(4)], total: 1 }));
    await new Promise((resolve) => setImmediate(resolve));
    const final = view.render();
    assert.match(final, /site-3\.example/);
    assert.doesNotMatch(final, /site-[124]\.example/);
    view.unmount();
  });
}

test("pagination retries a failed request at the same offset and clears the error", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const offsets: number[] = [];
  globalThis.fetch = async (input) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname !== "/api/v3/corpus" || url.searchParams.has("view")) return Response.json({});
    const offset = Number(url.searchParams.get("offset") ?? "0");
    offsets.push(offset);
    if (offsets.length === 2) return new Response(null, { status: 503 });
    const rows = offset === 0 ? [1, 2] : offset === 2 ? [3, 4] : [5];
    return Response.json({ items: rows.map(makeIndexedRow), total: 5 });
  };
  const view = mountSearch(null);
  view.render();
  t.mock.timers.tick(200);
  await view.waitFor((m) => m.includes("Load more sites"), "initial list");
  clickMore(view);
  await view.waitFor((m) => m.includes("Could not load additional"), "failure");
  clickMore(view);
  const retry = await view.waitFor((m) => m.includes("site-3.example"), "retry");
  assert.doesNotMatch(retry, /Could not load additional/);
  assert.equal(retry.match(/>site-2\.example<\/a>/g)?.length, 1);
  clickMore(view);
  const final = await view.waitFor((m) => m.includes("site-5.example"), "last result");
  assert.doesNotMatch(final, /Load more sites/);
  assert.deepEqual(offsets, [0, 2, 2, 4]);
  view.unmount();
});

function overview(count: number): CorpusOverviewStatsV3 {
  return {
    distinctSites: count, totalReports: count, medianThirdPartyDomains: 2,
    sitesWithKeystrokeLeaks: 0, sitesWithCnameCloaks: 0, sitesWithServerSideTagging: 0,
    topEntities: [], topParentOrgs: []
  };
}

for (const name of ["CorpusExplorerV3", "DeepCorpusSection"]) {
  test(`${name} restarts the same search when the public index changes between pages`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    for (const secondPage of [
      { total: 5, items: [makeIndexedRow(2), makeIndexedRow(3)] },
      { total: 5, items: [{ ...makeIndexedRow(3), canonicalDomain: "site-1.example" }] },
      { total: 0, items: [] },
      { total: 6, items: [makeIndexedRow(3)] },
      { total: 5, items: [] },
      { total: 5, items: [3, 4, 5, 6].map(makeIndexedRow) }
    ]) {
      const requests: URLSearchParams[] = [];
      globalThis.fetch = async (input) => {
        const url = new URL(String(input), "http://localhost");
        if (url.pathname === "/api/health") return Response.json({ ok: true, scansAvailable: true, liveScan });
        if (url.pathname !== "/api/v3/corpus" || url.searchParams.has("view")) return Response.json({});
        requests.push(url.searchParams);
        if (url.searchParams.has("offset")) return Response.json(secondPage);
        if (requests.length > 1) return Response.json({ items: [makeIndexedRow(7)], total: 1 });
        return Response.json({ items: [makeIndexedRow(1), makeIndexedRow(2)], total: 5 });
      };
      const view = mountSearch(null, name);
      view.render();
      changeDomain(view, "example");
      t.mock.timers.tick(200);
      await view.waitFor((m) => m.includes("Load more sites"), "initial page");
      clickMore(view);
      const paused = await view.waitFor((m) => m.includes('role="alert"'), "index changed warning");
      assert.doesNotMatch(paused, /site-[1-6]\.example|Load more sites|[0-9] matching sites/);
      const refresh = view.findElement((type, props) => type === "button" && /refresh/i.test(String(props.children)));
      (refresh.onClick as () => void)();
      view.render();
      t.mock.timers.tick(200);
      const refreshed = await view.waitFor((m) => m.includes("site-7.example"), "refreshed index");
      assert.doesNotMatch(refreshed, /site-[1-6]\.example|role="alert"/);
      assert.deepEqual(requests.map((q) => [q.get("q"), q.get("offset")]), [["example", null], ["example", "2"], ["example", null]]);
      view.unmount();
    }
  });

  test(`${name} never presents snapshot or invalid summary counts alongside live results`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    for (const [stats, showSummary] of [
      [null, false], [{}, false], [{ ...overview(1), totalReports: -1 }, false],
      [{ ...overview(1), totalReports: 0 }, false], [overview(1), true]
    ] as const) {
      globalThis.fetch = async (input) => {
        const url = new URL(String(input), "http://localhost");
        if (url.searchParams.has("view")) return stats ? Response.json({ stats }) : new Response(null, { status: 503 });
        return Response.json({ items: [makeIndexedRow(1)], total: 1 });
      };
      const view = mountSearch({ items: [makeIndexedRow(18)], stats: overview(18) }, name);
      view.render();
      t.mock.timers.tick(200);
      const markup = await view.waitFor((m) => m.includes("site-1.example"), "live results");
      assert.doesNotMatch(markup, /undefined|published snapshot|site-18\.example/);
      assert.equal(/Indexed sites/i.test(markup), showSummary);
      view.unmount();
    }
  });
}

test("a malformed first page falls back to the published snapshot and paginates locally", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let listRequests = 0;
  globalThis.fetch = async (input) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === "/api/v3/corpus" && !url.searchParams.has("view")) listRequests++;
    if (url.searchParams.has("view")) return Response.json({ stats: overview(1) });
    return Response.json({ ok: false, items: [], total: 0 });
  };
  const items = Array.from({ length: 55 }, (_, i) => ({
    ...makeIndexedRow(i + 1),
    scannedAt: new Date(Date.UTC(2026, 11, 10, 0, 0, 55 - i)).toISOString()
  }));
  const view = mountSearch({ items, stats: overview(55) });
  view.render();
  t.mock.timers.tick(200);
  const first = await view.waitFor((m) => m.includes("Load more sites (50 of 55 shown)"), "snapshot list");
  assert.match(first, /published snapshot/);
  assert.match(first, /55 total v3 snapshots/);
  assert.doesNotMatch(first, /site-55\.example/);
  clickMore(view);
  const last = await view.waitFor((m) => m.includes("site-55.example"), "last snapshot page");
  assert.doesNotMatch(last, /Load more sites/);
  assert.equal(listRequests, 1);
  view.unmount();
});

test("DeepCorpusSection keeps loading through snapshot fallback, avoids false zero-match on outage (#315), and paginates >50 rows", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const snapshot = Promise.withResolvers<null>();
  globalThis.fetch = (async () => new Response("{}", { status: 503 })) as typeof fetch;

  const outageView = mountWithHooksV3(
    "app/_components/v3/DeepCorpusSection.tsx",
    "DeepCorpusSection",
    {},
    {
      "@/lib/v3/corpus-snapshot-client": {
        loadStaticCorpusSnapshotV3: () => snapshot.promise,
        filterStaticCorpusSnapshotV3: () => []
      }
    },
    ["./useCorpusSearchV3", "./useLoadMoreV3", "../../investigate/use-leave-warning"]
  );
  outageView.render();
  t.mock.timers.tick(150);
  // While snapshot fallback is still pending, loading stays true and no false empty-match renders
  const midFallback = await outageView.waitFor(
    (m) => m.includes("Loading indexed multi-arm visits…"),
    "still loading during fallback"
  );
  assert.equal(midFallback.includes("No indexed multi-arm visits match"), false);

  snapshot.resolve(null);
  const failed = await outageView.waitFor(
    (m) => m.includes("We couldn’t load the report index."),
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

  const pagedView = mountSearch(null, "DeepCorpusSection");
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
  const siteRow = (i: number) => ({ ...makeIndexedRow(i), canonicalDomain: "shop.example", finalUrl: "https://shop.example/" });
  const initial30 = Array.from({ length: 30 }, (_, i) => siteRow(i + 1));
  const extra5 = Array.from({ length: 5 }, (_, i) => siteRow(i + 31));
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
  }, {}, ["./useLoadMoreV3"]);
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

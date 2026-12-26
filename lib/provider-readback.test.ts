import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";

const history = JSON.parse(readFileSync("docs/provider-readback-2026-12-26.json", "utf8"));
type InventoryPage = {
  success: boolean;
  result: { key: string; last_modified: string; custom_metadata?: Record<string, string> }[];
  result_info?: { cursor?: string; is_truncated?: boolean; delimited?: string[] };
};
const { captureScannerSettings, checkScannerSettings, readExpiryInventory } = createRequire(path.resolve("package.json"))(
  "./scripts/provider-readback.mjs"
) as {
  captureScannerSettings(revision: string, env: Record<string, string>, get: typeof fetch): Promise<typeof history>;
  checkScannerSettings(value: unknown, revision: string): void;
  readExpiryInventory(
    list: (prefix: string, cursor?: string) => Promise<InventoryPage>, pairs: string[], commit: string, cutoff: string
  ): Promise<Record<string, unknown>>;
};
const commit = "b".repeat(40);
const env = { CLOUDFLARE_ACCOUNT_ID: "1".repeat(32), CLOUDFLARE_ZONE_ID: "2".repeat(32), CLOUDFLARE_API_TOKEN: "synthetic-only" };
const account = "/accounts/" + env.CLOUDFLARE_ACCOUNT_ID, zone = "/zones/" + env.CLOUDFLARE_ZONE_ID;
const worker = account + "/workers/scripts/" + history.worker;
const r2 = account + "/r2/buckets/" + history.bucket;
const application = history.worker + "-scannercontainer";
const containers = account + "/containers/applications?name=" + application + "&per_page=5";
const imageDigest = "a".repeat(64);
const image = "registry.cloudflare.com/" + env.CLOUDFLARE_ACCOUNT_ID + "/" + history.worker + "@sha256:" + imageDigest;
const policy = zone + "/rulesets/phases/http_ratelimit/entrypoint";
const bind = (key: string, text: string) => ({ name: "SITE_BEHAVIOR_LAB_" + key, type: "plain_text", text });

function responses() {
  return {
    [zone]: { name: "sitebehavior.org", status: "active", account: { id: env.CLOUDFLARE_ACCOUNT_ID } },
    [containers]: [{ name: application, configuration: { image, environment_variables: ["private-binding"],
      observability: { logs: { enabled: false } } } }],
    [worker + "/settings"]: {
      bindings: [bind("WORKER_BUILD_COMMIT", commit), bind("R2_BUCKET", history.bucket), bind("R2_PREFIX", "reports/"),
        bind("UNRELATED", "private-binding")],
      observability: { enabled: true, redact_query_string: true, traces: { enabled: false },
        logs: { enabled: true, persist: true, invocation_logs: false } },
      logpush: false, tail_consumers: []
    },
    [account + "/workers/domains?service=" + history.worker]: [
      { service: history.worker, environment: "production", zone_id: env.CLOUDFLARE_ZONE_ID, hostname: history.host,
        enabled: true, previews_enabled: false }
    ],
    [zone + "/workers/routes"]: [],
    [worker + "/subdomain"]: { enabled: false, previews_enabled: false },
    [r2 + "/domains/custom"]: { domains: [] },
    [r2 + "/domains/managed"]: { enabled: false },
    [r2 + "/lifecycle"]: { rules: ["v3/reports/", "reports/", "v3/pdfs/", "v2-shadow/"].map(prefix => ({
      id: "private-rule", conditions: { prefix }, enabled: true,
      deleteObjectsTransition: { condition: { type: "Age", maxAge: prefix === "v2-shadow/" ? 86400 : 691200 } }
    })) },
    [policy]: { phase: "http_ratelimit", rules: [{ version: "4", enabled: true, action: "block",
      expression: history.rate.expression, ratelimit: { ...history.rate.policy, characteristics: ["ip.src", "cf.colo.id"] }
    }] }
  };
}

async function collect(change?: (url: string, body: string, n: number) => string) {
  const results: Record<string, unknown> = responses();
  const visited = new Set<string>();
  const observation = await captureScannerSettings(commit, env, async (url, init) => {
    assert.equal(init?.method, "GET");
    assert.equal(init?.redirect, "error");
    const target = new URL(String(url));
    assert.equal(target.origin, "https://api.cloudflare.com");
    assert.ok(target.pathname.startsWith("/client/v4/"));
    const key = target.pathname.slice("/client/v4".length) + target.search;
    assert.ok(Object.hasOwn(results, key));
    const raw = JSON.stringify({ result: results[key], success: true });
    const body = change?.(key, raw, visited.size) ?? raw;
    visited.add(key);
    return new Response(body);
  });
  assert.deepEqual(visited, new Set(Object.keys(results)));
  return observation;
}

test("production readback uses fixed GETs and exposes no unrelated configuration", async () => {
  const result = await collect();
  assert.doesNotMatch(JSON.stringify(result), /synthetic-only|private-rule|private-binding|1{32}|2{32}/);
  assert.equal(result.revision, commit);
  assert.equal(result.diagnostics.queryRedaction, true);
  assert.equal(history.diagnostics.queryRedaction, false);
  assert.throws(() => checkScannerSettings(history, history.revision), /container image/);
  assert.equal(result.diagnostics.containerLogs, false);
  assert.equal(result.containerImageSha256, imageDigest);
  assert.throws(() => checkScannerSettings(result, history.revision));
  assert.throws(() => checkScannerSettings({ ...result, additional: false }, commit));
  assert.throws(() => checkScannerSettings({ ...result, completedAt: "2026-01-01T00:00:00.000Z", startedAt: "2026-02-01T00:00:00.000Z" }, commit));
  assert.throws(() => checkScannerSettings({ ...result, completedAt: "2026-02-02T00:00:00.000Z", startedAt: "2026-02-01T00:00:00.000Z" }, commit));
});

test("provider verification requires explicit and consistent container logging and a pinned image", async () => {
  type Logging = { logs: { enabled: boolean } };
  type App = { name: string; observability?: Logging; configuration: { image: string; observability?: Logging } };
  const change = (mutate: (app: App, call: number) => void) => {
    let reads = 0;
    return collect((path, raw) => {
      if (path !== containers) return raw;
      const data = JSON.parse(raw);
      mutate(data.result[0], ++reads);
      return JSON.stringify(data);
    });
  };
  const current = await change(app => {
    app.observability = app.configuration.observability;
    delete app.configuration.observability;
  });
  assert.equal(current.diagnostics.containerLogs, false);
  await assert.rejects(change(app => { app.configuration.observability!.logs.enabled = true; }));
  await assert.rejects(change(app => { app.observability = { logs: { enabled: true } }; }));
  await assert.rejects(change(app => { delete app.configuration.observability; }));
  await assert.rejects(change(app => { app.name += "-staging"; }));
  await assert.rejects(change(app => { app.configuration.image = "another@sha256:" + imageDigest; }));
  await assert.rejects(change((app, n) => {
    if (n === 2) app.configuration.image = image.replace(imageDigest, "d".repeat(64));
  }));
});

test("a missing route, ambiguous response, different retention rule or changed deployment prevents publication", async () => {
  for (const [from, to] of [
    ["investigate/", "other/"], ["investigate\\\"", "other\\\""], ["scan/", "other/"], ["scan\\\"", "other\\\""],
    ['"period":10', '"period":11'], ['"mitigation_timeout":10', '"mitigation_timeout":9'],
    ['"requests_per_period":10', '"requests_per_period":9'], ['"block"', '"log"'],
    ["ip.src", "other"], ["cf.colo.id", "other"], ['"period":10', '"period":10,"counting_expression":"true"'],
    ['"invocation_logs":false', '"invocation_logs":true'], ['"logpush":false', '"logpush":true'],
    ['"redact_query_string":true', '"redact_query_string":false'], ['"persist":true', '"persist":false'],
    ['"tail_consumers":[]', '"tail_consumers":[{}]'], ['"previews_enabled":false', '"previews_enabled":true'],
    ['"domains":[]', '"domains":[{}]'], ['"v3/pdfs/"', '"v3/retention/"'], ['"v3/reports/"', '"v3/corpus/"'],
    ['"v3/pdfs/"', '"v3/reports/"'], ["691200", "604800"], ["691200", "691201"],
    ['"type":"Age"', '"type":"Date"'], ['"success":true', '"success":false,"success":true'],
    ['"success":true', '"success":true,"result_info":{"next_page_token":"more"}'],
    ['"success":true', '"success":true,"result_info":{"total_pages":2}'], [history.bucket, "another-bucket"]
  ]) {
    await assert.rejects(() => collect((_, body) => body.replace(from, to)), from);
  }
  await assert.rejects(() => collect((_, body, n) => n > 2 ? body.replace(commit, "c".repeat(40)) : body));
  let called = false;
  await assert.rejects(() => captureScannerSettings(commit, { ...env, CLOUDFLARE_ZONE_ID: "../" }, async () => {
    called = true;
    return new Response();
  }));
  assert.equal(called, false);
});

const cutoff = "2026-01-01T00:00:00.000Z";
const id1 = "20260101-" + "e".repeat(32), id2 = "20260102-" + "f".repeat(32);
const digest = "5".repeat(64);
const object = (key: string, last_modified = cutoff) => ({
  key, last_modified, custom_metadata: { private: "do-not-export" }
});

test("expiry inventory pairs names only in memory and matches a published PDF by both ID and digest", async () => {
  const visited: string[] = [];
  const observed = await readExpiryInventory(async (prefix, cursor) => {
    visited.push(prefix);
    if (prefix === "v3/pdfs/") return { success: true, result: [
      object(prefix + "render/" + id2 + "-" + digest + ".pdf"),
      object(prefix + "render/" + id2 + "-" + "6".repeat(64) + ".pdf"),
      object(prefix + id1 + ".pdf")
    ] };
    if (cursor) {
      assert.equal(cursor, "private-cursor");
      return { success: true, result: [object(prefix + "unclassified", "2026-01-02T00:00:00.000Z")] };
    }
    return { success: true, result: [object(prefix + id1 + ".json")],
      ...(prefix === "v3/reports/" ? { result_info: { is_truncated: true, cursor: "private-cursor" } } : {}) };
  }, [id2 + "." + digest], commit, cutoff);
  assert.deepEqual(visited, ["v3/reports/", "v3/reports/", "v3/retention/expiring/", "v3/pdfs/"]);
  assert.equal(observed.unclassifiedReports, 1);
  assert.equal(observed.missingReport, 0);
  assert.equal(observed.missingLease, 0);
  assert.equal(observed.publishedPdfs, 1);
  assert.equal(observed.linkedPdfs, 1);
  assert.equal(observed.unclassifiedPdfs, 1);
  assert.equal((observed.reports as { throughCutoff: number }).throughCutoff, 1);
  const wire = JSON.stringify(observed);
  for (const secret of [id1, id2, digest, "do-not-export", "private-cursor", "v3/"]) assert.ok(!wire.includes(secret));
});

test("inventory keeps unmatched rows visible and refuses incomplete or ambiguous pages", async () => {
  const observed = await readExpiryInventory(async prefix => ({
    success: true,
    result: prefix === "v3/pdfs/" ? [] : [object(prefix + (prefix === "v3/reports/" ? id1 : id2) + ".json")]
  }), [], commit, cutoff);
  assert.equal(observed.missingReport, 1);
  assert.equal(observed.missingLease, 1);
  const row = object("v3/reports/" + id1 + ".json");
  const pages: InventoryPage[] = [
    { success: false, result: [] },
    { success: true, result: [object("v3/corpus/" + id1 + ".json")] },
    { success: true, result: [row, row] },
    { success: true, result: [{ ...row, last_modified: "unknown" }] },
    { success: true, result: [row], result_info: { is_truncated: true } },
    { success: true, result: [row], result_info: { is_truncated: false, cursor: "unexpected" } },
    { success: true, result: [row], result_info: { is_truncated: false, delimited: ["hidden"] } },
    { success: true, result: Array.from({ length: 500 }, (_, n) => object("v3/reports/" + n)) }
  ];
  for (const page of pages) await assert.rejects(() => readExpiryInventory(async () => page, [], commit, cutoff));
  let pagesRead = 0;
  await assert.rejects(() => readExpiryInventory(async prefix => ({
    success: true, result: [object(prefix + ++pagesRead)], result_info: { is_truncated: true, cursor: "same" }
  }), [], commit, cutoff));
  assert.equal(pagesRead, 2);
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";

const history = JSON.parse(readFileSync("docs/provider-readback-2026-12-26.json", "utf8"));
const { captureScannerSettings, checkScannerSettings } = createRequire(path.resolve("package.json"))(
  "./scripts/provider-readback.mjs"
) as {
  captureScannerSettings(revision: string, env: Record<string, string>, get: typeof fetch): Promise<typeof history>;
  checkScannerSettings(value: unknown, revision: string): void;
};
const commit = "b".repeat(40);
const env = { CLOUDFLARE_ACCOUNT_ID: "1".repeat(32), CLOUDFLARE_ZONE_ID: "2".repeat(32), CLOUDFLARE_API_TOKEN: "synthetic-only" };
const account = "/accounts/" + env.CLOUDFLARE_ACCOUNT_ID, zone = "/zones/" + env.CLOUDFLARE_ZONE_ID;
const worker = account + "/workers/scripts/" + history.worker;
const r2 = account + "/r2/buckets/" + history.bucket;
const policy = zone + "/rulesets/phases/http_ratelimit/entrypoint";
const bind = (key: string, text: string) => ({ name: "SITE_BEHAVIOR_LAB_" + key, type: "plain_text", text });

function responses() {
  return {
    [zone]: { name: "sitebehavior.org", status: "active", account: { id: env.CLOUDFLARE_ACCOUNT_ID } },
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
  assert.throws(() => checkScannerSettings(history, history.revision), /diagnostics/);
  assert.throws(() => checkScannerSettings(result, history.revision));
  assert.throws(() => checkScannerSettings({ ...result, additional: false }, commit));
  assert.throws(() => checkScannerSettings({ ...result, completedAt: "2026-01-01T00:00:00.000Z", startedAt: "2026-02-01T00:00:00.000Z" }, commit));
  assert.throws(() => checkScannerSettings({ ...result, completedAt: "2026-02-02T00:00:00.000Z", startedAt: "2026-02-01T00:00:00.000Z" }, commit));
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

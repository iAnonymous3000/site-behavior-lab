#!/usr/bin/env node
// A small, redacted operator observation. It never claims a provider
// signature, an actual block, physical erasure or a particular log lifetime.
import { execFileSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import { parseStrictJson } from "../lib/strict-json.ts";
import { readResponseJsonWithinLimit, withHttpOperationDeadline } from "./http-response.mjs";
import { FULL_GIT_SHA_PATTERN, isCanonicalInstant, readBoundedNoFollowUtf8 } from "./operator-evidence-common.mjs";

const expected = {
  schema: "sbl-provider-readback/2",
  host: "scan.sitebehavior.org",
  worker: "site-behavior-lab-scanner",
  bucket: "site-behavior-lab-reports",
  aliases: { workersDev: false, previewUrls: false, domainPreviews: false },
  storage: { publicDev: false, customDomains: 0,
    deleteAfterSeconds: [["reports/", 691200], ["v2-shadow/", 86400], ["v3/pdfs/", 691200], ["v3/reports/", 691200]] },
  diagnostics: { applicationLogs: true, persistence: true, invocationLogs: false, queryRedaction: true,
    traces: false, logpush: false, tailConsumers: 0, containerLogs: false },
  rate: {
    expression: '(http.host eq "scan.sitebehavior.org" and ((http.request.method eq "POST" and ' +
      '(http.request.uri.path eq "/api/scan" or url_decode(http.request.uri.path) in ' +
      '{"/api/v3/scan" "/api/v3/scan/" "/api/v3/investigate" "/api/v3/investigate/"})) or ' +
      '(http.request.method eq "GET" and http.request.uri.path eq "/api/scan/admission")))',
    action: "block", enabled: true,
    policy: { characteristics: ["cf.colo.id", "ip.src"], mitigation_timeout: 10, period: 10, requests_per_period: 10 }
  }
};

export function checkScannerSettings(observation, commit) {
  const { startedAt, completedAt, revision, ruleVersion, containerImageSha256, ...settings } = observation;
  if (typeof containerImageSha256 !== "string" || !/^[a-f0-9]{64}$/.test(containerImageSha256)) {
    throw new Error("Missing container image digest");
  }
  if (typeof commit !== "string" || !FULL_GIT_SHA_PATTERN.test(commit) || revision !== commit ||
      !isCanonicalInstant(startedAt) || !isCanonicalInstant(completedAt) ||
      Date.parse(completedAt) < Date.parse(startedAt) ||
      Date.parse(completedAt) - Date.parse(startedAt) > 60_000 || Date.parse(completedAt) > Date.now() + 60_000 ||
      typeof ruleVersion !== "string" || !/^[1-9][0-9]{0,9}$/.test(ruleVersion)) {
    throw new Error("Unexpected Worker revision, observation window or rule version");
  }
  // Strict comparison also excludes any extra keys before printing the object.
  for (const key of Object.keys(expected)) {
    if (!isDeepStrictEqual(settings[key], expected[key])) throw new Error("Review scanner " + key);
  }
  if (!isDeepStrictEqual(settings, expected)) throw new Error("Unexpected settings");
}

// Only GET callbacks are supplied. Keep provider responses local, including
// Worker bindings, zone IDs and any unrelated rules or hostnames.
export async function readScannerSettings(get, account, zone) {
  if (![account, zone].every(id => typeof id === "string" && /^[a-f0-9]{32}$/.test(id))) {
    throw new Error("Invalid provider scope");
  }
  const startedAt = new Date().toISOString();
  const name = "site-behavior-lab-scanner";
  const host = "scan.sitebehavior.org";
  const bucket = "site-behavior-lab-reports";
  const a = "/accounts/" + account, z = "/zones/" + zone;
  const w = a + "/workers/scripts/" + name;
  const b = a + "/r2/buckets/" + bucket;
  const entry = await get(z);
  if (entry.name !== "sitebehavior.org" || entry.status !== "active" || entry.account?.id !== account) {
    throw new Error("Wrong zone or account");
  }
  const binding = (settings, key) => {
    const values = settings.bindings.filter(item => item.name === "SITE_BEHAVIOR_LAB_" + key);
    if (values.length !== 1 || values[0].type !== "plain_text") throw new Error("Missing Worker binding");
    return values[0].text;
  };
  const settings = await get(w + "/settings");
  const revision = binding(settings, "WORKER_BUILD_COMMIT");
  if (binding(settings, "R2_BUCKET") !== bucket || binding(settings, "R2_PREFIX") !== "reports/" ||
      !/^[a-f0-9]{40}$/.test(revision)) throw new Error("Unexpected scanner bindings");
  // Older applications can have the log setting under configuration.
  // Do not infer disabled logging from a missing or contradictory readback.
  const container = async () => {
    const application = name + "-scannercontainer";
    const apps = await get(a + "/containers/applications?name=" + application + "&per_page=5");
    if (!Array.isArray(apps) || apps.length !== 1 || apps[0].name !== application) {
      throw new Error("Unrecognized container application");
    }
    const app = apps[0];
    const flags = [app.observability, app.configuration?.observability]
      .filter(x => x != null).map(x => x.logs?.enabled);
    const image = app.configuration?.image;
    const prefix = "registry.cloudflare.com/" + account + "/" + name + "@sha256:";
    if (typeof flags[0] !== "boolean" || flags.some(flag => flag !== flags[0]) ||
        typeof image !== "string" || !image.startsWith(prefix) || !/^[a-f0-9]{64}$/.test(image.slice(prefix.length))) {
      throw new Error("Unrecognized container settings");
    }
    return { containerImageSha256: image.slice(prefix.length), containerLogs: flags[0] };
  };
  const { containerImageSha256, containerLogs } = await container();
  const domains = await get(a + "/workers/domains?service=" + name);
  const routes = await get(z + "/workers/routes");
  const subdomain = await get(w + "/subdomain");
  const custom = await get(b + "/domains/custom");
  const managed = await get(b + "/domains/managed");
  const lifecycle = await get(b + "/lifecycle");
  const rates = await get(z + "/rulesets/phases/http_ratelimit/entrypoint");
  const domain = domains[0];
  if (!Array.isArray(domains) || domains.length !== 1 || domain.service !== name || domain.zone_id !== zone ||
      domain.environment !== "production" || domain.hostname !== host || domain.enabled !== true ||
      !Array.isArray(routes) || routes.some(r => r.script === name) || !Array.isArray(custom.domains)) {
    throw new Error("Unrecognized public ingress");
  }
  if (!Array.isArray(lifecycle.rules) || !lifecycle.rules.every(r => typeof r.enabled === "boolean")) {
    throw new Error("Unrecognized lifecycle response");
  }
  const expiry = [];
  for (const rule of lifecycle.rules) {
    if (!rule.enabled || rule.deleteObjectsTransition == null) continue;
    const condition = rule.deleteObjectsTransition.condition;
    if (condition?.type !== "Age" || Object.keys(condition).length !== 2 ||
        Object.keys(rule.conditions).length !== 1 ||
        !["reports/", "v2-shadow/", "v3/pdfs/", "v3/reports/"].includes(rule.conditions.prefix)) {
      throw new Error("Unrecognized object deletion scope");
    }
    expiry.push([rule.conditions.prefix, condition.maxAge]);
  }
  const rules = rates.rules.filter(r => r.enabled !== false);
  if (rates.phase !== "http_ratelimit" || rules.length !== 1) throw new Error("Review the zone rate policy");
  const rule = rules[0], policy = rule.ratelimit;
  const obs = settings.observability;
  const after = await container();
  if (containerImageSha256 !== after.containerImageSha256 || containerLogs !== after.containerLogs ||
      obs.enabled !== true || (obs.logs.destinations !== undefined &&
      (!Array.isArray(obs.logs.destinations) || obs.logs.destinations.length !== 0)) ||
      !Array.isArray(settings.tail_consumers) || !Array.isArray(policy.characteristics) ||
      binding(await get(w + "/settings"), "WORKER_BUILD_COMMIT") !== revision) {
    throw new Error("Incomplete response or changing deployment");
  }
  return {
    schema: "sbl-provider-readback/2", startedAt, completedAt: new Date().toISOString(),
    revision, host, worker: name, bucket, containerImageSha256,
    aliases: { workersDev: subdomain.enabled, previewUrls: subdomain.previews_enabled, domainPreviews: domain.previews_enabled },
    storage: { publicDev: managed.enabled, customDomains: custom.domains.length,
      deleteAfterSeconds: expiry.sort(([x], [y]) => x < y ? -1 : x > y ? 1 : 0) },
    diagnostics: { applicationLogs: obs.logs.enabled, persistence: obs.logs.persist, invocationLogs: obs.logs.invocation_logs,
      queryRedaction: obs.redact_query_string, traces: obs.traces.enabled, logpush: settings.logpush,
      tailConsumers: settings.tail_consumers.length, containerLogs },
    ruleVersion: rule.version,
    rate: { expression: rule.expression, action: rule.action, enabled: rule.enabled,
      policy: { ...policy, characteristics: [...policy.characteristics].sort() } }
  };
}

// Run next to the provider response. Only counts cross this boundary. An
// object outside the historical digest catalogue stays unclassified, even
// if its name looks like that of a public report.
export async function readExpiryInventory(list, publishedPairs, catalogCommit, cutoff) {
  const startedAt = new Date().toISOString();
  const start = Date.parse(startedAt), limit = Date.parse(cutoff);
  if (!Number.isFinite(limit) || new Date(limit).toISOString() !== cutoff || limit > start ||
      typeof catalogCommit !== "string" || !/^[a-f0-9]{40}$/.test(catalogCommit)) throw new Error("Invalid inventory scope");
  const published = new Set(publishedPairs);
  const reportIds = new Set(), leaseIds = new Set();
  const inventory = async (prefix, classify) => {
    const keys = new Set(), cursors = new Set();
    let cursor, throughCutoff = 0, olderThanSevenDays = 0, olderThanEightDays = 0;
    for (let page = 0; page < 8; page++) {
      const response = await list(prefix, cursor);
      const info = response.result_info, rows = response.result;
      if (response.success !== true || !Array.isArray(rows) || rows.length > 500 ||
          (info && ((info.delimited?.length ?? 0) || typeof info.is_truncated !== "boolean"))) {
        throw new Error("Incomplete inventory");
      }
      for (const row of rows) {
        const key = row.key, time = Date.parse(row.last_modified);
        if (typeof key !== "string" || !key.startsWith(prefix) || key.length > 1024 || keys.has(key) ||
            typeof row.last_modified !== "string" || !Number.isFinite(time) ||
            new Date(time).toISOString() !== row.last_modified || time > Date.now() + 60_000) {
          throw new Error("Unexpected inventory row");
        }
        keys.add(key);
        classify(key.slice(prefix.length));
        if (time <= limit) throughCutoff++;
        if (start - time > 7 * 86_400_000) olderThanSevenDays++;
        if (start - time > 8 * 86_400_000) olderThanEightDays++;
      }
      cursor = info?.cursor;
      if (!info?.is_truncated) {
        // R2 omits result_info on a short final page.
        if (cursor || (!info && rows.length === 500)) throw new Error("Unconfirmed final page");
        return { listed: keys.size, throughCutoff, olderThanSevenDays, olderThanEightDays };
      }
      if (typeof cursor !== "string" || !cursor || cursor.length > 4096 || cursors.has(cursor) || !rows.length) {
        throw new Error("Invalid inventory continuation");
      }
      cursors.add(cursor);
    }
    throw new Error("Inventory exceeds the read budget");
  };
  const plainId = (key, ids) => {
    const match = /^(\d{8}-[a-f0-9]{16,64})\.json$/.exec(key);
    if (match) ids.add(match[1]);
  };
  const reports = await inventory("v3/reports/", key => plainId(key, reportIds));
  const leases = await inventory("v3/retention/expiring/", key => plainId(key, leaseIds));
  let publishedPdfs = 0, linkedPdfs = 0;
  const pdfs = await inventory("v3/pdfs/", key => {
    const match = /^(?:[a-z0-9_.-]+\/)?(\d{8}-[a-f0-9]{16,64})(?:-([a-f0-9]{64}))?\.pdf$/i.exec(key);
    if (!match) return;
    if (leaseIds.has(match[1]) || reportIds.has(match[1])) linkedPdfs++;
    else if (match[2] && published.has(match[1] + "." + match[2])) publishedPdfs++;
  });
  const completedAt = new Date().toISOString();
  if (Date.parse(completedAt) - start > 60_000) throw new Error("Inventory timed out");
  return {
    schema: "sbl-expiry-inventory/1", catalogCommit, startedAt, completedAt, cutoff,
    reports, leases, pdfs,
    unclassifiedReports: reports.listed - reportIds.size, unclassifiedLeases: leases.listed - leaseIds.size,
    missingLease: [...reportIds].filter(id => !leaseIds.has(id)).length,
    missingReport: [...leaseIds].filter(id => !reportIds.has(id)).length,
    publishedPdfs, linkedPdfs, unclassifiedPdfs: pdfs.listed - linkedPdfs - publishedPdfs
  };
}

function publishedPairs(commit) {
  if (!FULL_GIT_SHA_PATTERN.test(commit)) throw new Error("Invalid catalog commit");
  const git = (...args) => execFileSync("git", args, { encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "ignore"] }).trim();
  if (git("rev-parse", "--is-shallow-repository") !== "false") throw new Error("Full history required");
  const manifest = "public/v3/manifest.json";
  const pairs = new Set();
  for (const sha of git("log", "--format=%H", commit, "--", manifest).split("\n")) {
    for (const report of JSON.parse(git("show", sha + ":" + manifest)).reports) {
      if (/^\d{8}-[a-f0-9]{16,64}$/.test(report.reportId) && /^[a-f0-9]{64}$/.test(report.reportDigest)) {
        pairs.add(report.reportId + "." + report.reportDigest);
      }
    }
  }
  if (!pairs.size) throw new Error("No published digest pairs");
  return pairs;
}

async function providerGet(request, token, signal, path) {
  const response = await request("https://api.cloudflare.com/client/v4" + path, {
    method: "GET", redirect: "error", cache: "no-store", signal, headers: { Authorization: "Bearer " + token }
  });
  const decoded = await readResponseJsonWithinLimit(response, { maxBytes: 1024 * 1024, label: "provider response" });
  if (!response.ok || decoded.success !== true || !decoded.result) throw new Error("Provider response unavailable");
  return decoded;
}

async function captureInventory(commit, cutoff) {
  const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token } = process.env;
  if (!token || !/^[a-f0-9]{32}$/.test(account)) throw new Error("Missing provider access");
  const pairs = publishedPairs(commit);
  return withHttpOperationDeadline({ label: "expiry inventory", timeoutMs: 60_000 }, async signal => {
    const base = "/accounts/" + account + "/r2/buckets/" + expected.bucket + "/objects?per_page=500&prefix=";
    return readExpiryInventory((prefix, cursor) => providerGet(fetch, token, signal,
      base + encodeURIComponent(prefix) + (cursor ? "&cursor=" + encodeURIComponent(cursor) : "")
    ), pairs, commit, cutoff);
  });
}

export async function captureScannerSettings(commit, env = process.env, request = fetch) {
  const token = env.CLOUDFLARE_API_TOKEN;
  if (!token || !FULL_GIT_SHA_PATTERN.test(commit)) throw new Error("Missing credentials or invalid commit");
  const observed = await withHttpOperationDeadline({ label: "provider readback", timeoutMs: 60_000 }, async signal => {
    return readScannerSettings(async path => {
      const decoded = await providerGet(request, token, signal, path);
      if ((decoded.result_info?.total_pages ?? 1) > 1 || decoded.result_info?.next_page_token ||
          decoded.result_info?.cursor || decoded.result_info?.is_truncated === true ||
          (Array.isArray(decoded.result) && decoded.result_info?.total_count > decoded.result.length)) {
        throw new Error("Incomplete provider response");
      }
      return decoded.result;
    }, env.CLOUDFLARE_ACCOUNT_ID, env.CLOUDFLARE_ZONE_ID);
  });
  checkScannerSettings(observed, commit);
  return observed;
}

async function main(args) {
  const [action, revision, file] = args;
  if (action === "--inventory" && args.length === 3) {
    process.stdout.write(JSON.stringify(await captureInventory(revision, file), null, 2) + "\n");
  } else if (action === "--capture" && args.length === 2) {
    const verified = await captureScannerSettings(revision);
    process.stdout.write(JSON.stringify(verified, null, 2) + "\n");
  } else if (action === "--verify" && args.length === 3) {
    const text = await readBoundedNoFollowUtf8(file, "readback", 8192);
    checkScannerSettings(parseStrictJson(text, 8192), revision);
    console.log("The recorded settings match the policy for this revision. No live check or provider signature.");
  } else {
    console.error("Use --capture EXPECTED_COMMIT, --verify EXPECTED_COMMIT FILE or --inventory CATALOG_COMMIT CUTOFF_UTC.");
    process.exitCode = 1;
  }
}

if (import.meta.main) main(process.argv.slice(2)).catch(() => {
  // Neither provider failures nor parse errors may echo paths, bindings or credentials.
  console.error("Provider readback failed. Check the read permissions, revision and expected settings privately.");
  process.exitCode = 1;
});

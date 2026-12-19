/**
 * Shared Node runtime context for Site Behavior Lab v3 API routes and CLI.
 *
 * Resolves:
 *  - `BlobStoreV3`: S3-compatible Cloudflare R2 when R2 env vars are configured,
 *    otherwise local filesystem store under `SITE_BEHAVIOR_LAB_V3_DATA_DIR`
 *    (default `<SITE_BEHAVIOR_LAB_REPORT_STORE_DIR>/v3` or `.sbl-v3-data`).
 *    Layered with a read-only fallback over committed redacted seed reports in
 *    `public/v3/` when present so cold containers serve seeded corpus reports.
 *  - `D1ReportIndexStoreV3`: Cloudflare D1 over HTTP REST when
 *    `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_D1_DATABASE_ID` +
 *    `CLOUDFLARE_D1_API_TOKEN` (or `CLOUDFLARE_API_TOKEN`) are configured,
 *    otherwise local `node:sqlite` metadata index (`v3-index.sqlite`).
 *    Idempotently hydrates committed seed reports from `public/v3/manifest.json`
 *    on cold start unless disabled via `SITE_BEHAVIOR_LAB_V3_SEED_DIR=none`.
 *  - Optional Cloudflare Browser Rendering REST API credentials for offloaded
 *    PDF generation.
 *  - Optional signed HMAC regional worker upstreams (`SITE_BEHAVIOR_LAB_REGIONAL_WORKERS_JSON`).
 */

import { parseStrictJson } from "../../strict-json";
import { existsSync } from "node:fs";
import path from "node:path";
import type { CloudflareBrowserRenderingConfig } from "../pdf/browser-rendering-pdf";
import { redactScanReportV3, storedReportV3Digest } from "../redaction";
import type { ScanReportV3 } from "../schema";
import { resolveV3SharePolicy, type V3SharePolicy } from "../share-retention";
import {
  createFsBlobStoreV3,
  createS3R2BlobStoreV3,
  expiringRetentionBlobKeyV3,
  reportBlobKeyV3,
  reportDigestBlobKeyV3,
  saveReportV3,
  type BlobStoreV3
} from "../storage/blob-store";
import { canonicalReportExpiryV3 } from "../report-expiry";
import {
  openCloudflareD1HttpReportIndex,
  openNodeSqliteReportIndex,
  type CloudflareD1HttpConfigV3,
  type D1ReportIndexStoreV3,
  type IndexedReportVisibilityV3
} from "../storage/report-index";
import { createReportReaderV3, shareCommitV3 } from "./report-reader";
import { runSeedHydration } from "./seed-corpus";
import { withVerifiedSeedFallbackV3 } from "./seed-freshness";
import type { RegionalWorkerUpstreamConfigV3 } from "./worker-dispatch";

export { V3_REPORT_RETENTION_MS, type V3SeedManifestEntryV3, type V3SeedManifestV3 } from "../storage/blob-store";
export { reportResponseCacheControlV3, type ServableReportV3 } from "./report-reader";
export { hydrateV3SeedCorpus } from "./seed-corpus";

export type V3RuntimeContext = {
  blobStore: BlobStoreV3;
  reportIndex: D1ReportIndexStoreV3;
  indexBackend: "d1-http" | "sqlite";
  /** Null disables new shares on invalid settings, while existing deadlines still apply. */
  sharePolicy: V3SharePolicy | null;
  seedDir: string | null;
  /** Retry an incomplete boot on demand. Only corpus reads require all seeds. */
  ensureSeedCorpus?: () => Promise<{ retryAfterSeconds: number } | null>;
  browserRendering?: CloudflareBrowserRenderingConfig;
  regionalUpstreams: RegionalWorkerUpstreamConfigV3[];
  dataDir: string;
  /** Wait for work using this index before releasing the underlying connection. */
  close: () => void | Promise<void>;
};

// Keep background work attached to its index, including when an environment
// change opens a replacement. Test doubles and local CLI stores have no work.
type RuntimeMaintenance = {
  seedPass?: Promise<void>;
  prunes: Set<Promise<number>>;
  closing?: Promise<void>;
};
const maintenance = new WeakMap<D1ReportIndexStoreV3, RuntimeMaintenance>();

let cachedContextPromise: Promise<V3RuntimeContext> | null = null;
let cachedDataDirKey: string | null = null;
let nextExpiredPruneAtMs = 0;
// The pass now running, if any. A newer pass or a test reset replaces it, and
// a replaced pass writes nothing when it ends.
let expiredPruneInFlight: { startedAtMs: number } | null = null;
const EXPIRED_PRUNE_INTERVAL_MS = 10 * 60_000;
const EXPIRED_PRUNE_RETRY_AFTER_FAILURE_MS = 60_000;

/**
 * Throttled, best-effort cleanup of expired non-corpus v3 reports (both blobs
 * and metadata rows). Serving checks the deadline independently of cleanup.
 */
export async function maybePruneExpiredV3Reports(ctx: V3RuntimeContext, nowMs = Date.now()): Promise<number> {
  const state = maintenance.get(ctx.reportIndex);
  // Startup schedules a pass after hydration. An early save must not start
  // cleanup while the seed pass is still reading or updating the same rows.
  if (state?.seedPass || state?.closing) return 0;
  // One pass at a time; a call while a pass runs starts nothing, unless that
  // pass started a whole interval ago, when it is treated as abandoned.
  if (expiredPruneInFlight && nowMs - expiredPruneInFlight.startedAtMs < EXPIRED_PRUNE_INTERVAL_MS) return 0;
  if (nowMs < nextExpiredPruneAtMs) return 0;
  const pass = { startedAtMs: nowMs };
  expiredPruneInFlight = pass;
  let task: Promise<number> | undefined;
  try {
    task = ctx.reportIndex.pruneExpiredReports(ctx.blobStore, new Date(nowMs).toISOString(), 100);
    state?.prunes.add(task);
    const removed = await task;
    if (expiredPruneInFlight === pass) nextExpiredPruneAtMs = nowMs + EXPIRED_PRUNE_INTERVAL_MS;
    return removed;
  } catch {
    // A pass that threw is tried again after a short backoff.
    if (expiredPruneInFlight === pass) nextExpiredPruneAtMs = nowMs + EXPIRED_PRUNE_RETRY_AFTER_FAILURE_MS;
    return 0;
  } finally {
    if (task) state?.prunes.delete(task);
    if (expiredPruneInFlight === pass) expiredPruneInFlight = null;
  }
}

/**
 * Saves a newly scanned report, then indexes it, and returns the saved
 * report's key. If indexing fails, try to remove any partial rows and the
 * saved report before propagating the original error. The expiry lease lets
 * cleanup retry a failed rollback of an expiring report. Use this only
 * for a report id made for this scan: if the id already names a stored
 * report, the removal deletes that report.
 */
export async function persistFreshReportV3(
  stores: Pick<V3RuntimeContext, "blobStore" | "reportIndex">,
  report: ScanReportV3,
  meta: { visibility: IndexedReportVisibilityV3; expiresAt?: string | null; maxCount?: number | null }
): Promise<string> {
  const leaseKey = expiringRetentionBlobKeyV3(report.reportId);
  const expiresAt = canonicalReportExpiryV3(meta.expiresAt);
  let wroteLease = false;
  let saveAttempted = false;
  let r2Key: string | null = null;
  const cleanReport = redactScanReportV3(report);
  const targetKey = expiresAt === null && meta.visibility === "corpus"
    ? reportDigestBlobKeyV3(cleanReport.reportId, storedReportV3Digest(cleanReport))
    : reportBlobKeyV3(cleanReport.reportId);
  try {
    // Write the durable expiry lease BEFORE writing report JSON so a crash or
    // failed rollback can never strand an expiring blob outside cleanup.
    if (expiresAt !== null) {
      await stores.blobStore.putJson(
        leaseKey,
        JSON.stringify({
          reportId: report.reportId,
          expiresAt,
          // Older readers also recognize requiresIndex and won't recover
          // these bytes if indexing and rollback both fail.
          version: 2,
          requiresIndex: true,
          // A capped save commits at the index. An uncapped save also
          // needs the recovery record, even on the writing container.
          ...(meta.maxCount == null ? { pending: true } : {})
        })
      );
      wroteLease = true;
    }
    saveAttempted = true;
    r2Key = await saveReportV3(stores.blobStore, cleanReport, targetKey);
    if (expiresAt === null) {
      await stores.blobStore.delete(leaseKey).catch(() => {});
    }
    await stores.reportIndex.indexReport(cleanReport, { r2Key, ...meta, expiresAt });
  } catch (error) {
    await stores.reportIndex.deleteReportRows(report.reportId).catch(() => {});
    let reportDeleted = !saveAttempted;
    if (saveAttempted) {
      try {
        await stores.blobStore.delete(r2Key ?? targetKey);
        reportDeleted = true;
      } catch {
        reportDeleted = false;
      }
    }
    // Keep the retention lease whenever report JSON deletion failed so a
    // subsequent post-expiry cleanup removes every remaining object.
    if (wroteLease && reportDeleted) {
      await stores.blobStore.delete(leaseKey).catch(() => {});
    }
    throw error;
  }
  // The durable index is needed for cleanup. The pending lease prevents
  // both readers from serving an interrupted save. A matching read can
  // settle a lost PUT response without rolling back a completed save.
  if (expiresAt !== null && meta.maxCount == null) {
    const completion = JSON.stringify({
      reportId: report.reportId, expiresAt, version: 2, commit: shareCommitV3(cleanReport, expiresAt)
    });
    try {
      await stores.blobStore.putJson(leaseKey, completion);
    } catch (error) {
      if (await stores.blobStore.getJson(leaseKey).catch(() => null) !== completion) throw error;
    }
  }
  return r2Key;
}

export const loadServableReportV3 = createReportReaderV3(index => maintenance.get(index));

export function resolveV3DataDir(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.SITE_BEHAVIOR_LAB_V3_DATA_DIR?.trim();
  if (configured) return path.resolve(configured);
  // Inside the production Docker / Cloudflare Container image (`USER pwuser`),
  // `/app` is read-only while `SITE_BEHAVIOR_LAB_REPORT_STORE_DIR` is writable
  // and backed by the container volume. Store v3 state under `<report-store>/v3`.
  const reportStoreDir = env.SITE_BEHAVIOR_LAB_REPORT_STORE_DIR?.trim();
  if (reportStoreDir) return path.join(path.resolve(reportStoreDir), "v3");
  return path.resolve(process.cwd(), ".sbl-v3-data");
}

export function resolveV3SeedDir(env: NodeJS.ProcessEnv = process.env): string | null {
  const configured = env.SITE_BEHAVIOR_LAB_V3_SEED_DIR?.trim();
  if (configured) {
    if (/^(?:0|false|none|off)$/i.test(configured)) return null;
    const resolved = path.resolve(configured);
    return existsSync(path.join(resolved, "manifest.json")) ? resolved : null;
  }

  const bases = [process.cwd()];
  if (typeof __dirname === "string" && __dirname.length > 0) {
    bases.push(__dirname);
  }
  for (const start of bases) {
    let dir = path.resolve(start);
    for (let depth = 0; depth < 6; depth += 1) {
      const candidate = path.join(dir, "public", "v3");
      if (existsSync(path.join(candidate, "manifest.json"))) {
        return candidate;
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return null;
}

export function resolveD1HttpConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env
): CloudflareD1HttpConfigV3 | undefined {
  const accountId = env.CLOUDFLARE_ACCOUNT_ID?.trim();
  const databaseId = env.CLOUDFLARE_D1_DATABASE_ID?.trim();
  const apiToken = env.CLOUDFLARE_D1_API_TOKEN?.trim() || env.CLOUDFLARE_API_TOKEN?.trim();
  if (!accountId || !databaseId || !apiToken) return undefined;
  return {
    accountId,
    databaseId,
    apiToken,
    endpointBase: env.CLOUDFLARE_API_BASE_URL?.trim() || undefined
  };
}

export function resolveBlobStoreFromEnv(env: NodeJS.ProcessEnv = process.env): BlobStoreV3 {
  const backend = env.SITE_BEHAVIOR_LAB_REPORT_STORE_BACKEND?.trim().toLowerCase() ?? "";
  const endpoint = env.SITE_BEHAVIOR_LAB_R2_ENDPOINT?.trim() ?? "";
  const bucket = env.SITE_BEHAVIOR_LAB_R2_BUCKET?.trim() ?? "";
  const accessKeyId = env.SITE_BEHAVIOR_LAB_R2_ACCESS_KEY_ID?.trim() ?? "";
  const secretAccessKey = env.SITE_BEHAVIOR_LAB_R2_SECRET_ACCESS_KEY?.trim() ?? "";

  // Honor explicit backend selection first so shipped filesystem examples
  // (which include a default SITE_BEHAVIOR_LAB_R2_BUCKET placeholder) keep
  // working while explicit R2 or partial R2 credentials fail closed.
  if (backend === "filesystem") {
    return createFsBlobStoreV3(path.join(resolveV3DataDir(env), "blobs"));
  }
  if (backend === "r2") {
    const missing: string[] = [];
    if (!endpoint) missing.push("SITE_BEHAVIOR_LAB_R2_ENDPOINT");
    if (!bucket) missing.push("SITE_BEHAVIOR_LAB_R2_BUCKET");
    if (!accessKeyId) missing.push("SITE_BEHAVIOR_LAB_R2_ACCESS_KEY_ID");
    if (!secretAccessKey) missing.push("SITE_BEHAVIOR_LAB_R2_SECRET_ACCESS_KEY");
    if (missing.length > 0) {
      throw new Error(
        `SITE_BEHAVIOR_LAB_REPORT_STORE_BACKEND=r2 requires complete R2 configuration; missing ${missing.join(", ")}.`
      );
    }
    return createS3R2BlobStoreV3({ endpoint, bucket, accessKeyId, secretAccessKey });
  }
  if (backend !== "") {
    throw new Error(
      `Unsupported SITE_BEHAVIOR_LAB_REPORT_STORE_BACKEND="${backend}" (expected "filesystem" or "r2").`
    );
  }

  if (endpoint && bucket && accessKeyId && secretAccessKey) {
    return createS3R2BlobStoreV3({ endpoint, bucket, accessKeyId, secretAccessKey });
  }
  // When backend is unset, active R2 connection/credential vars without the
  // complete quartet must fail closed rather than silently writing to disk.
  if (endpoint || accessKeyId || secretAccessKey) {
    const missing: string[] = [];
    if (!endpoint) missing.push("SITE_BEHAVIOR_LAB_R2_ENDPOINT");
    if (!bucket) missing.push("SITE_BEHAVIOR_LAB_R2_BUCKET");
    if (!accessKeyId) missing.push("SITE_BEHAVIOR_LAB_R2_ACCESS_KEY_ID");
    if (!secretAccessKey) missing.push("SITE_BEHAVIOR_LAB_R2_SECRET_ACCESS_KEY");
    throw new Error(
      `Partial R2 configuration detected (missing ${missing.join(", ")}); complete all four SITE_BEHAVIOR_LAB_R2_* variables or set SITE_BEHAVIOR_LAB_REPORT_STORE_BACKEND=filesystem.`
    );
  }
  return createFsBlobStoreV3(path.join(resolveV3DataDir(env), "blobs"));
}

export function resolveBrowserRenderingFromEnv(
  env: NodeJS.ProcessEnv = process.env
): CloudflareBrowserRenderingConfig | undefined {
  const accountId = env.CLOUDFLARE_ACCOUNT_ID?.trim();
  const apiToken = env.CLOUDFLARE_BROWSER_RENDERING_API_TOKEN?.trim() || env.CLOUDFLARE_API_TOKEN?.trim();
  if (!accountId || !apiToken) return undefined;
  return {
    accountId,
    apiToken,
    endpointBase: env.CLOUDFLARE_API_BASE_URL?.trim() || undefined
  };
}

export function resolveRegionalUpstreamsFromEnv(
  env: NodeJS.ProcessEnv = process.env
): RegionalWorkerUpstreamConfigV3[] {
  const raw = env.SITE_BEHAVIOR_LAB_REGIONAL_WORKERS_JSON?.trim();
  if (!raw) return [];
  try {
    const parsed = parseStrictJson(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const valid: RegionalWorkerUpstreamConfigV3[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      if (
        (obj.region === "us-east" || obj.region === "eu-central" || obj.region === "ap-northeast") &&
        typeof obj.endpointUrl === "string" &&
        /^https:\/\//i.test(obj.endpointUrl) &&
        typeof obj.hmacSecret === "string" &&
        obj.hmacSecret.length >= 16
      ) {
        valid.push({
          region: obj.region,
          endpointUrl: obj.endpointUrl,
          hmacSecret: obj.hmacSecret,
          timeoutMs: typeof obj.timeoutMs === "number" ? obj.timeoutMs : undefined
        });
      }
    }
    return valid;
  } catch {
    return [];
  }
}

const SEED_RETRY_DELAY_MS = 30_000;

// Keep a failed seed load separate from a failed runtime. Reports and scans
// can still use the same open store. Concurrent corpus readers join one pass
// and never see the intermediate rows of a failed or running hydration.
function createSeedCorpusCheck(
  reportIndex: D1ReportIndexStoreV3,
  seedDir: string,
  primaryBlobStore: BlobStoreV3,
  state: RuntimeMaintenance
): NonNullable<V3RuntimeContext["ensureSeedCorpus"]> {
  let ready = false;
  let retryAt = 0;
  return async () => {
    if (state.closing) return { retryAfterSeconds: 1 };
    if (!ready && Date.now() >= retryAt) {
      state.seedPass ??= Promise.allSettled(state.prunes)
        .then(() => runSeedHydration(reportIndex, seedDir, primaryBlobStore))
        .then(({ complete }) => { ready = complete; })
        .catch(() => { ready = false; })
        .finally(() => {
          if (!ready) retryAt = Date.now() + SEED_RETRY_DELAY_MS;
          state.seedPass = undefined;
        });
      await state.seedPass;
    }
    return ready ? null : { retryAfterSeconds: Math.max(1, Math.ceil((retryAt - Date.now()) / 1_000)) };
  };
}

export async function getV3RuntimeContext(env: NodeJS.ProcessEnv = process.env): Promise<V3RuntimeContext> {
  const dataDir = resolveV3DataDir(env);
  const seedDir = resolveV3SeedDir(env);
  const d1Config = resolveD1HttpConfigFromEnv(env);
  const envKey = [
    dataDir,
    seedDir ?? "",
    env.SITE_BEHAVIOR_LAB_REPORT_STORE_BACKEND ?? "",
    env.SITE_BEHAVIOR_LAB_V3_REPORT_MAX_AGE_DAYS ?? "",
    env.SITE_BEHAVIOR_LAB_V3_REPORT_MAX_COUNT ?? "",
    env.SITE_BEHAVIOR_LAB_R2_ENDPOINT ?? "",
    env.SITE_BEHAVIOR_LAB_R2_BUCKET ?? "",
    env.SITE_BEHAVIOR_LAB_R2_ACCESS_KEY_ID ? "r2ak" : "",
    env.SITE_BEHAVIOR_LAB_R2_SECRET_ACCESS_KEY ? "r2sk" : "",
    env.CLOUDFLARE_ACCOUNT_ID ?? "",
    env.CLOUDFLARE_D1_DATABASE_ID ?? "",
    env.CLOUDFLARE_D1_API_TOKEN ? "d1tok" : env.CLOUDFLARE_API_TOKEN ? "cftok" : "",
    env.CLOUDFLARE_API_BASE_URL ?? "",
    env.SITE_BEHAVIOR_LAB_REGIONAL_WORKERS_JSON ?? ""
  ].join("|");

  if (cachedContextPromise && cachedDataDirKey === envKey) {
    return cachedContextPromise;
  }

  const previous = cachedContextPromise;
  cachedDataDirKey = envKey;
  cachedContextPromise = (async () => {
    if (previous) {
      try {
        await (await previous).close();
      } catch {}
    }

    // Validate the selected blob store BEFORE creating or opening a local
    // SQLite file so misconfigured explicit R2 settings fail closed with zero
    // local disk side effects.
    const primaryBlobStore = resolveBlobStoreFromEnv(env);
    const indexBackend: "d1-http" | "sqlite" = d1Config ? "d1-http" : "sqlite";
    const { store: reportIndex, close } = d1Config
      ? await openCloudflareD1HttpReportIndex(d1Config)
      : await openNodeSqliteReportIndex(path.join(dataDir, "v3-index.sqlite"));

    const blobStore = seedDir ? withVerifiedSeedFallbackV3(primaryBlobStore, reportIndex, seedDir) : primaryBlobStore;

    const state: RuntimeMaintenance = { prunes: new Set() };
    maintenance.set(reportIndex, state);
    const ensureSeedCorpus = seedDir ? createSeedCorpusCheck(reportIndex, seedDir, primaryBlobStore, state) : undefined;

    const runtimeCtx: V3RuntimeContext = {
      blobStore,
      reportIndex,
      indexBackend,
      sharePolicy: resolveV3SharePolicy(env, indexBackend),
      seedDir,
      ensureSeedCorpus,
      browserRendering: resolveBrowserRenderingFromEnv(env),
      regionalUpstreams: resolveRegionalUpstreamsFromEnv(env),
      dataDir,
      close() {
        clearInterval(sweep);
        if (cachedContextPromise === opening) cachedDataDirKey = null;
        state.closing ??= Promise.allSettled([state.seedPass, ...state.prunes]).then(() => close());
        return state.closing;
      }
    };
    // Retry cleanup on a running server even if no more shares are saved.
    // Never hold a process open or let a timer outlive its underlying store.
    const sweep = setInterval(() => void maybePruneExpiredV3Reports(runtimeCtx), EXPIRED_PRUNE_INTERVAL_MS);
    sweep.unref();
    // Opening a store is sufficient for scans and independent shares. Only
    // callers that need the complete corpus join the initial pass or retry.
    if (ensureSeedCorpus) void ensureSeedCorpus().then(() => maybePruneExpiredV3Reports(runtimeCtx));
    else void maybePruneExpiredV3Reports(runtimeCtx);
    return runtimeCtx;
  })();

  const opening = cachedContextPromise;
  opening.catch(() => {
    if (cachedContextPromise !== opening) return;
    cachedContextPromise = null;
    cachedDataDirKey = null;
  });

  return cachedContextPromise;
}

/**
 * Open a strictly local filesystem + SQLite v3 runtime context for CLI
 * `--index`, ignoring any Cloudflare D1 or R2 credentials present in the shell
 * environment so local CLI scans never write to shared remote storage.
 */
export async function openLocalV3RuntimeContext(
  env: NodeJS.ProcessEnv = process.env
): Promise<V3RuntimeContext> {
  const dataDir = resolveV3DataDir(env);
  const { store: reportIndex, close } = await openNodeSqliteReportIndex(
    path.join(dataDir, "v3-index.sqlite")
  );
  const blobStore = createFsBlobStoreV3(path.join(dataDir, "blobs"));
  return {
    blobStore,
    reportIndex,
    indexBackend: "sqlite",
    sharePolicy: resolveV3SharePolicy({ ...env, SITE_BEHAVIOR_LAB_REPORT_STORE_BACKEND: "filesystem" }, "sqlite"),
    seedDir: null,
    regionalUpstreams: [],
    dataDir,
    close
  };
}

/** Forget every earlier prune pass, so a test does not depend on the tests before it. */
export function resetV3ExpiredPruneForTests(): void {
  nextExpiredPruneAtMs = 0;
  expiredPruneInFlight = null;
}

export async function resetV3RuntimeContextForTests(): Promise<void> {
  if (!cachedContextPromise) return;
  const p = cachedContextPromise;
  cachedContextPromise = null;
  cachedDataDirKey = null;
  try {
    const ctx = await p;
    await ctx.close();
  } catch {}
}

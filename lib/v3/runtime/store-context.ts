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
import { createHash } from "node:crypto";
import { RetentionPassV3 } from "../storage/report-index-retention";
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
  isPendingReportDigestV3,
  openCloudflareD1HttpReportIndex,
  openNodeSqliteReportIndex,
  type CloudflareD1HttpConfigV3,
  type D1ReportIndexStoreV3,
  type IndexedReportVisibilityV3
} from "../storage/report-index";
import { createReportReaderV3, shareCommitFromDigest } from "./report-reader";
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
type SharedRuntime = {
  maintenance: WeakMap<D1ReportIndexStoreV3, RuntimeMaintenance>;
  opening: Promise<V3RuntimeContext> | null;
  key: string | null;
  nextPrune: number;
  running: RetentionPassV3 | null;
  consecutiveFailures: number;
  lastOperations: number;
  lastDelete: RetentionPassV3["deletion"];
  lastResult: "idle" | "ok" | "limited" | "failed";
  seed: "idle" | "loading" | "complete" | "incomplete" | "disabled";
};

// App Router can evaluate this module in multiple server chunks. One
// process owns one index, hydration job, checkpoint and sweep timer.
const runtimeKey = Symbol.for("site-behavior-lab.v3-runtime");
const host = globalThis as typeof globalThis & { [runtimeKey]?: SharedRuntime };
const runtime: SharedRuntime = host[runtimeKey] ??= {
  maintenance: new WeakMap(), opening: null, key: null, nextPrune: 0, running: null,
  consecutiveFailures: 0, lastOperations: 0, lastDelete: "unobserved", lastResult: "idle", seed: "idle"
};
const maintenance = runtime.maintenance;

export function v3MaintenanceStatus() {
  return {
    seedHydration: runtime.seed,
    cleanup: {
      running: runtime.running !== null,
      lastResult: runtime.lastResult,
      lastOperations: runtime.lastOperations,
      lastDelete: runtime.lastDelete,
      consecutiveFailures: runtime.consecutiveFailures
    }
  };
}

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
  // A clock correction must not park cleanup behind a stale future deadline.
  const remaining = runtime.nextPrune - nowMs;
  if (runtime.running || (remaining > 0 && remaining <= EXPIRED_PRUNE_INTERVAL_MS)) return 0;
  const pass = new RetentionPassV3();
  runtime.running = pass;
  let task: Promise<number> | undefined;
  try {
    task = ctx.reportIndex.pruneExpiredReports(ctx.blobStore, new Date(nowMs).toISOString(), 100, pass);
    state?.prunes.add(task);
    return await task;
  } catch {
    pass.failed = true;
    return 0;
  } finally {
    if (task) state?.prunes.delete(task);
    if (runtime.running === pass) {
      const failed = pass.failed || pass.signal.aborted;
      runtime.lastOperations = pass.operations;
      if (pass.deletion !== "unobserved") runtime.lastDelete = pass.deletion;
      runtime.consecutiveFailures = failed ? runtime.consecutiveFailures + 1 : 0;
      runtime.lastResult = failed ? "failed" : pass.limited ? "limited" : "ok";
      runtime.nextPrune = nowMs + (failed || pass.limited ? EXPIRED_PRUNE_RETRY_AFTER_FAILURE_MS : EXPIRED_PRUNE_INTERVAL_MS);
      runtime.running = null;
    }
  }
}

/**
 * Saves a newly scanned report, then indexes it, and returns the saved
 * report's key, redacted report and digest. If indexing fails, try to remove any partial rows and the
 * saved report before propagating the original error. The expiry lease lets
 * cleanup retry a failed rollback of an expiring report. Use this only
 * for a report id made for this scan: if the id already names a stored
 * report, the removal deletes that report.
 */
export async function persistFreshReportV3(
  stores: Pick<V3RuntimeContext, "blobStore" | "reportIndex">,
  report: ScanReportV3,
  meta: { visibility: IndexedReportVisibilityV3; expiresAt?: string | null; maxCount?: number | null }
): Promise<{ r2Key: string; report: ScanReportV3; reportDigest: string }> {
  const leaseKey = expiringRetentionBlobKeyV3(report.reportId);
  const expiresAt = canonicalReportExpiryV3(meta.expiresAt);
  let wroteLease = false;
  let saveAttempted = false;
  let r2Key: string | null = null;
  const cleanReport = redactScanReportV3(report);
  // Bind the response and completion receipts to this redacted object.
  // The storage and index layers keep their independent checks.
  const reportDigest = storedReportV3Digest(cleanReport);
  const targetKey = expiresAt === null && meta.visibility === "corpus"
    ? reportDigestBlobKeyV3(cleanReport.reportId, reportDigest)
    : reportBlobKeyV3(cleanReport.reportId);
  const needsReceipt = expiresAt !== null && meta.maxCount == null;
  const pending = JSON.stringify({
    reportId: report.reportId, expiresAt, version: 2, requiresIndex: true,
    ...(needsReceipt ? { pending: true } : {})
  });
  let mayHaveCommitted = false;
  try {
    // Write a durable expiry lease before report bytes. A capped share
    // commits at the index. An uncapped share also requires a receipt.
    if (expiresAt !== null) {
      await stores.blobStore.putJson(leaseKey, pending);
      wroteLease = true;
    }
    saveAttempted = true;
    r2Key = await saveReportV3(stores.blobStore, cleanReport, targetKey);
    if (expiresAt === null) {
      await stores.blobStore.delete(leaseKey).catch(() => {});
    }
    // Also stage capped shares. A lost index acknowledgement followed by
    // a failed rollback must never leave a public row without its bytes.
    const publish = expiresAt !== null && meta.visibility === "public";
    await stores.reportIndex.indexReport(cleanReport, {
      ...meta, r2Key, expiresAt, visibility: publish ? "unlisted" : meta.visibility
    });
    if (needsReceipt) {
      const completion = JSON.stringify({
        reportId: report.reportId, expiresAt, version: 2, commit: shareCommitFromDigest(cleanReport.reportId, expiresAt, reportDigest)
      });
      try {
        await stores.blobStore.putJson(leaseKey, completion);
      } catch (error) {
        // A failed response is ambiguous. Only the original pending record
        // permits rollback. A negative read cannot exclude a late PUT. Keep a
        // possible commit and its cleanup state on an absent or changed record.
        const observed = await stores.blobStore.getJson(leaseKey).catch(() => undefined);
        mayHaveCommitted = observed !== pending;
        if (observed !== completion) throw error;
      }
      mayHaveCommitted = true;
    }
    if (publish) {
      // The promotion may have succeeded even if its acknowledgement
      // never returns. Preserve the completed share through its deadline.
      mayHaveCommitted = true;
      await stores.reportIndex.publishCompletedShare(report.reportId, r2Key, reportDigest, expiresAt);
    }
  } catch (error) {
    if (mayHaveCommitted) throw error;
    if (r2Key !== null && expiresAt === null) {
      // A permanent publication has no completion lease. A lost D1 reply
      // may be the only failure. Never tear down a committed report or a
      // different publication while compensating for an ambiguous write.
      const row = await stores.reportIndex.getReportMeta(report.reportId).catch(() => undefined);
      if (row !== null) {
        if (!row || row.r2Key !== r2Key || row.expiresAt !== null || row.visibility !== meta.visibility) throw error;
        if (row.reportDigest === reportDigest) return { r2Key, report: cleanReport, reportDigest };
        if (!isPendingReportDigestV3(row.reportDigest)) throw error;
      }
    }
    let rowsDeleted = r2Key === null;
    if (r2Key !== null) {
      try {
        await stores.reportIndex.deleteReportRows(report.reportId);
        rowsDeleted = true;
      } catch {
        // A transactionless reservation may still count against capacity.
        // Its pending lease is how a later pass discovers the fenced row.
      }
    }
    let reportDeleted = !saveAttempted;
    if (saveAttempted) {
      try {
        await stores.blobStore.delete(r2Key ?? targetKey);
        reportDeleted = true;
      } catch {
        reportDeleted = false;
      }
    }
    // A missing JSON blob alone cannot establish that rollback finished.
    // A timed-out PUT may arrive after a successful DELETE. Preserve the
    // pending lease for another deletion at expiry in that case.
    const uploadUnconfirmed = saveAttempted && r2Key === null;
    if (wroteLease && reportDeleted && rowsDeleted && !uploadUnconfirmed) {
      await stores.blobStore.delete(leaseKey).catch(() => {});
    }
    throw error;
  }
  return { r2Key, report: cleanReport, reportDigest };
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

function validRegionalEndpoint(value: unknown): value is string {
  if (typeof value !== "string" || !/^https:\/\/[^/\\]/i.test(value) || /[?#\s\\]/.test(value)) return false;
  try {
    const endpoint = new URL(value);
    return !endpoint.username && !endpoint.password;
  } catch { return false; }
}

function regionalConfiguration(env: NodeJS.ProcessEnv) {
  const raw = env.SITE_BEHAVIOR_LAB_REGIONAL_WORKERS_JSON?.trim();
  const upstreams: RegionalWorkerUpstreamConfigV3[] = [];
  if (!raw) return { upstreams, rejected: false };
  let parsed: unknown;
  try {
    parsed = parseStrictJson(raw);
  } catch {
    return { upstreams, rejected: true };
  }
  if (!Array.isArray(parsed)) return { upstreams, rejected: true };
  for (const item of parsed) {
    if (!item || typeof item !== "object") continue;
    const { region, endpointUrl, hmacSecret, timeoutMs } = item as Record<string, unknown>;
    if (
      (region !== "us-east" && region !== "eu-central" && region !== "ap-northeast") ||
      !validRegionalEndpoint(endpointUrl) || typeof hmacSecret !== "string" || hmacSecret.trim().length < 16 ||
      (timeoutMs !== undefined && (typeof timeoutMs !== "number" || !Number.isSafeInteger(timeoutMs) || timeoutMs <= 0)) ||
      upstreams.some(upstream => upstream.region === region)
    ) continue;
    upstreams.push({ region, endpointUrl, hmacSecret, timeoutMs });
  }
  return { upstreams, rejected: upstreams.length !== parsed.length };
}

export function resolveRegionalUpstreamsFromEnv(
  env: NodeJS.ProcessEnv = process.env
): RegionalWorkerUpstreamConfigV3[] {
  return regionalConfiguration(env).upstreams;
}

/** Configuration diagnostics must never include credentials or local paths. */
export function v3ConfigurationWarnings(env: NodeJS.ProcessEnv = process.env): string[] {
  const warnings: string[] = [];
  const seed = env.SITE_BEHAVIOR_LAB_V3_SEED_DIR?.trim();
  if (seed && !/^(?:0|false|none|off)$/i.test(seed) && !resolveV3SeedDir(env)) {
    warnings.push("SITE_BEHAVIOR_LAB_V3_SEED_DIR is missing its manifest. Published examples may be unavailable.");
  }
  if (regionalConfiguration(env).rejected) {
    warnings.push("SITE_BEHAVIOR_LAB_REGIONAL_WORKERS_JSON has invalid or duplicate entries. Some regions may use the default scanner.");
  }
  return warnings;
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
      // Keep the last completed failure visible until a retry succeeds.
      if (runtime.seed !== "incomplete") runtime.seed = "loading";
      state.seedPass ??= Promise.allSettled(state.prunes)
        .then(() => runSeedHydration(reportIndex, seedDir, primaryBlobStore))
        .then(({ complete }) => { ready = complete; })
        .catch(() => { ready = false; })
        .finally(() => {
          runtime.seed = ready ? "complete" : "incomplete";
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
  const envKey = createHash("sha256").update(JSON.stringify([
    dataDir,
    seedDir ?? "",
    env.SITE_BEHAVIOR_LAB_REPORT_STORE_BACKEND ?? "",
    env.SITE_BEHAVIOR_LAB_V3_REPORT_MAX_AGE_DAYS ?? "",
    env.SITE_BEHAVIOR_LAB_V3_REPORT_MAX_COUNT ?? "",
    env.SITE_BEHAVIOR_LAB_R2_ENDPOINT ?? "",
    env.SITE_BEHAVIOR_LAB_R2_BUCKET ?? "",
    env.SITE_BEHAVIOR_LAB_R2_ACCESS_KEY_ID,
    env.SITE_BEHAVIOR_LAB_R2_SECRET_ACCESS_KEY,
    env.CLOUDFLARE_ACCOUNT_ID ?? "",
    env.CLOUDFLARE_D1_DATABASE_ID ?? "",
    d1Config, resolveBrowserRenderingFromEnv(env),
    env.CLOUDFLARE_API_BASE_URL ?? "",
    env.SITE_BEHAVIOR_LAB_REGIONAL_WORKERS_JSON ?? ""
  ])).digest("hex");

  if (runtime.opening && runtime.key === envKey) {
    return runtime.opening;
  }

  const previous = runtime.opening;
  runtime.key = envKey;
  runtime.opening = (async () => {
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
    runtime.seed = seedDir ? "idle" : "disabled";
    runtime.nextPrune = 0;
    runtime.lastOperations = runtime.consecutiveFailures = 0;
    runtime.lastDelete = "unobserved";
    runtime.lastResult = "idle";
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
        if (runtime.opening === opening) { runtime.key = null; runtime.seed = "idle"; }
        state.closing ??= Promise.allSettled([state.seedPass, ...state.prunes]).then(() => close());
        return state.closing;
      }
    };
    // Retry cleanup on a running server even if no more shares are saved.
    // Never hold a process open or let a timer outlive its underlying store.
    const sweep = setInterval(() => {
      if (ensureSeedCorpus && runtime.seed === "incomplete") {
        void ensureSeedCorpus().then(() => maybePruneExpiredV3Reports(runtimeCtx));
      } else {
        void maybePruneExpiredV3Reports(runtimeCtx);
      }
    }, EXPIRED_PRUNE_RETRY_AFTER_FAILURE_MS);
    sweep.unref();
    // Opening a store is sufficient for scans and independent shares. Only
    // callers that need the complete corpus join the initial pass or retry.
    if (ensureSeedCorpus) void ensureSeedCorpus().then(() => maybePruneExpiredV3Reports(runtimeCtx));
    else void maybePruneExpiredV3Reports(runtimeCtx);
    return runtimeCtx;
  })();

  const opening = runtime.opening;
  opening.catch(() => {
    if (runtime.opening !== opening) return;
    runtime.opening = null;
    runtime.key = null;
  });

  return runtime.opening;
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
  runtime.nextPrune = 0;
  runtime.running = null;
  runtime.lastOperations = runtime.consecutiveFailures = 0;
  runtime.lastResult = "idle";
  runtime.lastDelete = "unobserved";
}

export async function resetV3RuntimeContextForTests(): Promise<void> {
  if (!runtime.opening) return;
  const p = runtime.opening;
  runtime.opening = null;
  runtime.key = null;
  runtime.seed = "idle";
  try {
    const ctx = await p;
    await ctx.close();
  } catch {}
}

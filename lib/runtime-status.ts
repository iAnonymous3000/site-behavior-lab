import { NODE_PLAYWRIGHT_VERSION } from "./legacy-methodology";
import chromiumBuildTimes from "../scripts/chromium-build-times.json";
import { createHash } from "node:crypto";
import { accessSync, constants as fsConstants, existsSync, statSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { adblockEngineStatus, getAdblockEngine, type AdblockEngineStatus } from "./adblock-engine";
import { recordedBuildCommit } from "./build-provenance";
import { scanAccessTokenConfigured } from "./access-control";
import { chromiumSandboxEnabled } from "./chromium-sandbox";
import { CONSENT_VERIFICATION_ENV } from "./consent-verification";
import {
  DURABLE_SCAN_JOB_COORDINATOR_URL_ENV,
  DURABLE_SCAN_JOB_INTERNAL_TOKEN_ENV,
  DURABLE_SCAN_JOBS_ENV
} from "./durable-scan-job-contract";
import {
  ENCRYPTED_WATCHES_ENV,
  encryptedWatchesFlagState
} from "./encrypted-watch-contract";
import {
  DURABLE_SCAN_JOB_REPORT_MIN_SURVIVAL_MS,
  REPORT_MAX_AGE_DAYS_ENV,
  REPORT_MIN_SURVIVAL_MS_ENV,
  maintainReportStoreRetention,
  reportStoreRetentionStatus,
  reportStoreStatus
} from "./report-store";
import type { ReportStoreKind } from "./report-store-backend";
import { addressComparison } from "./address-kernel-comparison";
import {
  classifyReportStoreFailure,
  type ReportStoreFailureReason
} from "./report-store-failure-reason";
import { createReportStoreRetentionHealthProbe } from "./report-store-retention-health";
import { producerCapability } from "./report-producers";
import {
  publicR2ReportsReadiness,
  type PublicR2ReportsReadiness
} from "./runtime-scan-report";
import { LIVE_SCAN_CONTRACT_V3 } from "./v3/live-contract";
import { asScanRuntimeHealth, type ScanRuntimeCapabilities } from "./scan-runtime-health";
import {
  resolveScannerEgressLabel,
  resolveScannerEgressRegion,
  SCANNER_EGRESS_REGION_ENV
} from "./scanner-egress";
import {
  resolveBlobStoreFromEnv,
  v3MaintenanceStatus,
  v3ConfigurationWarnings,
  resolveD1HttpConfigFromEnv,
  resolveV3DataDir
} from "./v3/runtime/store-context";
import { EXPIRING_RETENTION_BLOB_PREFIX_V3 } from "./v3/storage/blob-store";
import { waitForScanOperationV3 } from "./v3/scanner/wait-for-operation";
import { resolveV3SharePolicy } from "./v3/share-retention";
import { shareCapacityGuard } from "./v3/storage/report-index-sql";
import {
  createCloudflareD1HttpExecutorV3,
  findUnmigratableV3IndexSchemaItems,
  REQUIRED_V3_INDEX_SCHEMA
} from "./v3/storage/report-index";

// Backend-agnostic public projection: never exposes a filesystem path or an R2
// bucket/endpoint to /api/health, only the backend kind and shared policy.
// "unavailable" = the configured backend could not even be constructed
// (e.g. SITE_BEHAVIOR_LAB_REPORT_STORE_BACKEND=r2 with missing credentials).
type PublicReportStoreStatus = {
  kind: ReportStoreKind | "unavailable";
  configuredPath: boolean;
  maxAgeDays: number;
  maxCount: number;
  minSurvivalMs: number;
  retentionDebtCount: number | null;
  retentionMaintenanceRequired: boolean;
  /**
   * Another bounded retention pass is owed and nothing failed. Reported on its
   * own because it never makes scans or saved reports unavailable.
   */
  retentionContinuationPending: boolean;
  /** False exactly when the store would refuse a publication for retention state. */
  retentionHealthy: boolean;
  /**
   * The store is full: the publication a scan finishing now would make is
   * refused before its first write. Apart from retentionHealthy, because
   * nothing about retention failed.
   */
  capacityExhausted: boolean;
  retentionCheckedAt: string | null;
  retentionCheckMaxAgeMs: number;
};
type RuntimeStatusAdblockCheck = AdblockEngineStatus;

const reportStoreRetentionHealthProbe = createReportStoreRetentionHealthProbe(
  async () => {
    try {
      return await maintainReportStoreRetention();
    } catch (error) {
      logReportStoreFailure("retention health probe", error);
      throw error;
    }
  },
  reportStoreRetentionStatus
);

/**
 * The warning for a store that publishes normally while its retention had
 * more due deletions than one pass makes, and continues on the next. The
 * production monitor (.github/workflows/production-health.yml) accepts this
 * state alone as healthy and keeps the sentence verbatim;
 * lib/production-health-retention-continuation.test.ts holds the two equal.
 */
export const REPORT_RETENTION_CONTINUATION_WARNING =
  "Report retention reached its per-pass limit and continues on the next pass; scans and saved reports are unaffected.";

export type RuntimeStatus = {
  ok: boolean;
  status: "ok" | "degraded";
  timestamp: string;
  /** Full source SHA for production images, otherwise "unknown". */
  deployment: string;
  liveScan: typeof LIVE_SCAN_CONTRACT_V3;
  authenticated: boolean;
  openAccess: boolean;
  turnstile: boolean;
  scansAvailable: boolean;
  checks: {
    chromiumPreload: ReturnType<typeof chromiumPreloadEstimate>;
    v3Maintenance: ReturnType<typeof v3MaintenanceStatus>;
    v3Readiness: "ready" | "degraded" | "unavailable";
    addressKernel: "ready" | "unavailable";
    adblock: RuntimeStatusAdblockCheck;
    chromiumSandbox: "enabled" | "disabled";
    scanAccess: "configured" | "open";
    dnsRebindingGuard: "connect-time-proxy";
    reportStore: PublicReportStoreStatus;
    v3ReportStore: {
      healthy: boolean;
      maxAgeDays: number | null;
      maxCount: number | null;
      blobBackend: "filesystem" | "r2" | "unavailable";
      indexBackend: "sqlite" | "d1-http" | "unavailable";
      schemaReady: boolean;
      r2ListProbe?: "passed" | "failed";
      reason?: string;
    };
    scannerEgress: "configured" | "default" | "aliased" | "canonicalized";
    scannerEgressRegion: "configured" | "unrecorded" | "misconfigured";
    consentVerification: "enabled" | "disabled" | "misconfigured";
    publicR2Reports: Pick<PublicR2ReportsReadiness, "status">;
    durableJobs: {
      requested: boolean;
      enabled: boolean;
      readiness: "disabled" | "node-ready" | "ready" | "misconfigured";
      reasons?: string[];
    };
    encryptedWatches: {
      requested: boolean;
      enabled: boolean;
      readiness: "disabled" | "node-ready" | "ready" | "misconfigured";
      reasons?: string[];
    };
    v2ShadowEmission: {
      status: "disabled" | "misconfigured";
      backend: "none";
    };
  };
  capabilities: ScanRuntimeCapabilities;
  warnings: string[];
};

// The tag time approximates Chromium's build time. Keep the real browser
// navigation test authoritative. An estimate must never block a hotfix.
export function chromiumPreloadEstimate(now = Date.now()) {
  const match = Object.entries(chromiumBuildTimes.builds).find(([, build]) => build.bundledBy === "Playwright " + NODE_PLAYWRIGHT_VERSION);
  if (!match) return null;
  const [version, { committedAt }] = match;
  const day = 86_400_000;
  const cutoff = Date.parse(committedAt) + 70 * day;
  return {
    version,
    estimatedCutoff: new Date(cutoff).toISOString(),
    estimatedDaysRemaining: Math.floor((cutoff - now) / day)
  };
}

export async function runtimeStatus(
  // The v3 and legacy APIs share the same integrity-checked engine.
  getAdblockStatus: () => Promise<RuntimeStatusAdblockCheck> = () => adblockEngineStatus(getAdblockEngine)
): Promise<RuntimeStatus> {
  const [adblock, store, index] = await Promise.all([
    getAdblockStatus(), safeReportStoreStatus(), checkV3StoreHealth()
  ]);
  // Per-request share and list checks must not mutate the cached index probe.
  const v3Store = { ...index };
  const capability = producerCapability("node");
  const authenticated = scanAccessTokenConfigured();
  const egressLabel = resolveScannerEgressLabel();
  const warnings = productionWarnings(v3Store.blobBackend, egressLabel.status);
  const v3Maintenance = v3MaintenanceStatus();
  const configurationWarnings = v3ConfigurationWarnings();
  warnings.push(...configurationWarnings);
  if (v3Maintenance.seedHydration === "incomplete") warnings.push("The committed corpus could not be fully loaded. A retry is scheduled.");
  if (v3Maintenance.cleanup.consecutiveFailures >= 2) warnings.push("Expired share cleanup has failed repeatedly. Reads still enforce expiry.");
  const kernelAvailable = addressComparison.available();
  if (!kernelAvailable) warnings.push("Public address verification is unavailable. Scans are paused.");
  const consentVerification = binaryFlagStatus(process.env[CONSENT_VERIFICATION_ENV]);
  if (consentVerification === "misconfigured") {
    warnings.push(`${CONSENT_VERIFICATION_ENV} must be 0, 1, or unset.`);
  }
  // Keep the production assertion meaningful while old flags still exist.
  const shadowOff = binaryFlagStatus(process.env.SITE_BEHAVIOR_LAB_V2_SHADOW_EMISSION) === "disabled";
  if (!shadowOff) {
    warnings.push("SITE_BEHAVIOR_LAB_V2_SHADOW_EMISSION must be 0 or unset. The v2 shadow writer is retired and writes no artifacts.");
  }
  const publicR2Config = publicR2ReportsReadiness();
  let publicR2Status = publicR2Config.status;
  if (publicR2Config.status === "misconfigured") {
    warnings.push(...publicR2Config.issues.map((issue) => `Public r2 reports are not ready: ${issue}`));
  }
  if (publicR2Config.status === "enabled" && store.reason !== null) {
    publicR2Status = "misconfigured";
    warnings.push("Public r2 reports are not ready because required report persistence is unavailable.");
  }
  const durableJobs = durableJobsRuntimeCheck(store.public, publicR2Status);
  warnings.push(...durableJobs.warnings);
  const encryptedWatches = encryptedWatchesRuntimeCheck(durableJobs.check);
  warnings.push(...encryptedWatches.warnings);
  const egressRegion = resolveScannerEgressRegion();
  const sharePolicy = v3Store.indexBackend === "unavailable"
    ? null
    : resolveV3SharePolicy(process.env, v3Store.indexBackend);
  if (v3Store.healthy && !sharePolicy) {
    v3Store.healthy = false;
    v3Store.reason = "share-policy-invalid";
    v3Store.warning = "Invalid v3 share policy. Set an age of 1–7 days and an optional positive count. An R2 cap requires D1.";
  }
  const r2ListProbe = v3Store.healthy && v3Store.blobBackend === "r2" ? await probeV3R2List() : undefined;
  if (r2ListProbe === "failed") {
    v3Store.healthy = false;
    v3Store.reason = "blob-list-unavailable";
    v3Store.warning = "The scanner could not verify access to the v3 retention list. New scans are unavailable.";
  }
  if (!v3Store.healthy && v3Store.warning) {
    warnings.push(v3Store.warning);
  }
  if (v3Store.healthy && v3Store.shareLimitReached) {
    v3Store.reason = "share-limit-reached";
    warnings.push("The saved report limit has been reached. New scans are paused until a share expires.");
  }
  const canSave = v3Store.healthy && !v3Store.shareLimitReached;
  if (egressRegion.status === "misconfigured") {
    warnings.push(
      `${SCANNER_EGRESS_REGION_ENV} must be an r2-safe stable region, or Cloudflare must provide the full region/location/country placement tuple.`
    );
  } else if (publicR2Config.status === "enabled" && egressRegion.status === "unrecorded") {
    warnings.push(
      "Public r2 comparisons cannot emit comparable deltas because the scanner egress region is unrecorded."
    );
  }
  const reportStore = store.public;
  if (store.reason !== null) {
    warnings.push(
      store.status === null
        ? `The legacy report store backend is misconfigured and unavailable (${store.reason}).`
        : `The legacy report store retention maintenance check failed (${store.reason}).`
    );
  }
  if (!store.public.retentionHealthy) {
    // A maintenance pass that threw forces healthy:false while the debt ledger
    // may still re-read clean, which produced "requires maintenance (0 durable
    // deletion debt marker(s))": a demand for maintenance justified by a count
    // that says there is none. Zero measured debt beside an unhealthy verdict
    // means the pass did not complete, not that debt was found.
    warnings.push(
      store.public.retentionDebtCount === null
        ? "Legacy report retention could not be verified. Legacy publication is disabled."
        : store.public.retentionDebtCount > 0
          ? `Legacy report retention requires maintenance (${store.public.retentionDebtCount} durable deletion debt marker(s)).`
          : "Legacy report retention could not be confirmed. The maintenance pass did not complete."
    );
  } else if (store.public.retentionContinuationPending && !store.public.capacityExhausted) {
    // The store publishes in this state (retentionRefusesPublication), so it
    // is a warning only: scansAvailable and savedReports below stay true.
    warnings.push(REPORT_RETENTION_CONTINUATION_WARNING);
  }
  if (store.public.capacityExhausted) {
    warnings.push(
      "The legacy report store is full. Check v3 storage separately."
    );
  }
  if (!adblock.active) {
    warnings.push("Brave Shields classification is unavailable; tracker labels use the curated catalog only.");
  }

  // The retired queue can still warn operators. Live v3 never uses it.
  const scansAvailable = kernelAvailable && canSave;
  const v3Degraded = configurationWarnings.length > 0 || !adblock.active || v3Maintenance.seedHydration === "incomplete" ||
    v3Maintenance.cleanup.consecutiveFailures >= 2 || v3Maintenance.cleanup.lastDelete === "failed";
  if (v3Maintenance.cleanup.lastDelete === "failed") {
    warnings.push("The last observed v3 cleanup deletion failed. Verify the scanner's storage permissions.");
  }
  return asScanRuntimeHealth({
    ok: true,
    status: warnings.length === 0 ? "ok" : "degraded",
    timestamp: new Date().toISOString(),
    deployment: scannerBuildCommit(),
    liveScan: LIVE_SCAN_CONTRACT_V3,
    // The static Pages UI reads these to gate the access-key field and open-access
    // behaviour when it points at this container (Option B two-origin topology).
    // A gated container that omitted `authenticated` would make the UI skip the
    // key it requires, 401-ing every scan. Node has no Turnstile (edge-only).
    authenticated,
    openAccess: !authenticated,
    turnstile: false,
    // Live v3 scans persist through the selected v3 blob store and v3 index
    // (SQLite or D1), never through the retired v1/v2 report store. Keep
    // historical report-store and public-r2 posture visible in `checks` and
    // `warnings` without falsifying live v3 scan availability.
    scansAvailable,
    // Top-level `storage` is the shared-contract field the client status text
    // reads; reflect the active v3 blob backend.
    storage: v3Store.blobBackend,
    checks: {
      chromiumPreload: chromiumPreloadEstimate(),
      v3Maintenance,
      v3Readiness: !scansAvailable ? "unavailable" : v3Degraded ? "degraded" : "ready",
      addressKernel: kernelAvailable ? "ready" : "unavailable",
      adblock,
      chromiumSandbox: chromiumSandboxEnabled() ? "enabled" : "disabled",
      scanAccess: authenticated ? "configured" : "open",
      dnsRebindingGuard: "connect-time-proxy",
      reportStore,
      v3ReportStore: {
        healthy: v3Store.healthy,
        maxAgeDays: sharePolicy?.maxAgeDays ?? null,
        maxCount: sharePolicy?.maxCount ?? null,
        blobBackend: v3Store.blobBackend,
        indexBackend: v3Store.indexBackend,
        schemaReady: v3Store.schemaReady,
        ...(r2ListProbe ? { r2ListProbe } : {}),
        ...(v3Store.reason ? { reason: v3Store.reason } : {})
      },
      scannerEgress: egressLabel.status,
      scannerEgressRegion: egressRegion.status,
      consentVerification,
      publicR2Reports: { status: publicR2Status },
      durableJobs: durableJobs.check,
      encryptedWatches: encryptedWatches.check,
      v2ShadowEmission: { status: shadowOff ? "disabled" : "misconfigured", backend: "none" }
    },
    capabilities: {
      singleScan: capability.singleScan,
      gpcComparison: capability.gpcComparison,
      // Shields block-simulation needs the Brave ad-block engine; advertise it
      // only when the engine actually loaded so the static UI's toggle reflects
      // real capability instead of enabling a degraded mode.
      shieldsComparison: capability.shieldsComparison && adblock.active,
      consentComparison: capability.consentComparison,
      // Reflect live v3 persistence readiness directly so a working v3 store is
      // never masked by historical v1/v2 store settings, and a broken v3 store
      // always withholds saved-report capability.
      savedReports: canSave,
      // The Node runtime can prove the private preparation boundary only. The
      // edge must verify its isolated Worker-only key and DO scheduler before
      // promoting this capability.
      scheduledRescans: false,
      // The full Next app serves /reports/:id pages, so live-scanned reports have
      // a shareable permalink on this origin.
      savedReportPages: true
    },
    warnings
  });
}

function checkWritableDirectoryChain(pathsToVerify: readonly string[]): string | null {
  let deepestExistingDir: string | null = null;
  for (const target of pathsToVerify) {
    if (!existsSync(target)) break;
    if (!statSync(target).isDirectory()) {
      return `path is not a directory (${path.basename(target)})`;
    }
    deepestExistingDir = target;
  }
  if (deepestExistingDir) {
    accessSync(deepestExistingDir, fsConstants.R_OK | fsConstants.W_OK);
  } else if (pathsToVerify.length > 0) {
    let parent = path.dirname(pathsToVerify[0]);
    while (!existsSync(parent)) {
      const next = path.dirname(parent);
      if (next === parent) break;
      parent = next;
    }
    if (!existsSync(parent) || !statSync(parent).isDirectory()) {
      return "parent directory is invalid";
    }
    accessSync(parent, fsConstants.R_OK | fsConstants.W_OK);
  }
  return null;
}

// Only one bounded list request per active store per interval. No report
// content, object keys, provider diagnostics or credentials enter health.
type R2ListStatus = "passed" | "failed";

function probeV3R2List(): Promise<R2ListStatus> {
  const key = createHash("sha256").update(JSON.stringify([
    process.env.SITE_BEHAVIOR_LAB_R2_ENDPOINT, process.env.SITE_BEHAVIOR_LAB_R2_BUCKET,
    process.env.SITE_BEHAVIOR_LAB_R2_ACCESS_KEY_ID, process.env.SITE_BEHAVIOR_LAB_R2_SECRET_ACCESS_KEY
  ])).digest("hex");
  const now = performance.now();
  if (probes.list?.key === key && now < probes.list.expires) return probes.list.result;
  const result = (async (): Promise<R2ListStatus> => {
    try {
      const store = resolveBlobStoreFromEnv();
      if (!store.listKeys) return "failed";
      const signal = AbortSignal.timeout(2_500);
      const page = await waitForScanOperationV3(
        store.listKeys(EXPIRING_RETENTION_BLOB_PREFIX_V3, { limit: 1, signal }), signal
      );
      if (page.keys.length > 1 || page.keys.some(k => !k.startsWith(EXPIRING_RETENTION_BLOB_PREFIX_V3))) return "failed";
      return "passed";
    } catch {
      return "failed";
    }
  })();
  const entry = probes.list = { key, expires: now + 30_000, result };
  void result.then(status => {
    if (status === "failed") entry.expires = performance.now() + 5_000;
  });
  return result;
}

const D1_COLUMN_PROBE_CONCURRENCY = 3;

type StoreHealth = {
  healthy: boolean;
  blobBackend: "filesystem" | "r2" | "unavailable";
  indexBackend: "sqlite" | "d1-http" | "unavailable";
  schemaReady: boolean;
  shareLimitReached?: boolean;
  reason?: string;
  warning?: string;
};

type ProbeState = {
  index?: { key: string; expires: number; result: Promise<StoreHealth> };
  integrity?: { key: string; expires: number };
  list?: { key: string; expires: number; result: Promise<R2ListStatus> };
};

const probeKey = Symbol.for("sbl.v3-health-probes");
const shared = globalThis as typeof globalThis & { [probeKey]?: ProbeState };
const probes: ProbeState = shared[probeKey] ??= {};

async function checkV3StoreHealth(): Promise<StoreHealth> {
  // 1. Validate the selected v3 blob store configuration first (fails closed on
  //    explicit backend=r2 or partial R2 credentials with missing fields).
  let blobBackend: "filesystem" | "r2";
  try {
    resolveBlobStoreFromEnv(process.env);
    const configuredBackend = process.env.SITE_BEHAVIOR_LAB_REPORT_STORE_BACKEND?.trim().toLowerCase() ?? "";
    const hasAllR2 = Boolean(
      process.env.SITE_BEHAVIOR_LAB_R2_ENDPOINT?.trim() &&
      process.env.SITE_BEHAVIOR_LAB_R2_BUCKET?.trim() &&
      process.env.SITE_BEHAVIOR_LAB_R2_ACCESS_KEY_ID?.trim() &&
      process.env.SITE_BEHAVIOR_LAB_R2_SECRET_ACCESS_KEY?.trim()
    );
    blobBackend = configuredBackend === "r2" || (configuredBackend === "" && hasAllR2) ? "r2" : "filesystem";
  } catch {
    return {
      healthy: false,
      blobBackend: "unavailable",
      indexBackend: "unavailable",
      schemaReady: false,
      reason: "blob-store-misconfigured",
      warning: "The v3 report blob store is misconfigured and unavailable; new v3 scans cannot be persisted."
    };
  }

  const d1Config = resolveD1HttpConfigFromEnv(process.env);
  const dataDir = resolveV3DataDir(process.env);

  // 1b. When using the local filesystem blob store, verify both the report blob
  //     directory chain (`blobs/v3/reports`) and the retention-lease directory
  //     chain (`blobs/v3/retention/expiring`) are usable and writable before
  //     advertising saved-report readiness.
  if (blobBackend === "filesystem") {
    try {
      const blobsDir = path.join(dataDir, "blobs");
      const v3Dir = path.join(blobsDir, "v3");
      const dirErr =
        checkWritableDirectoryChain([
          dataDir,
          blobsDir,
          v3Dir,
          path.join(v3Dir, "reports")
        ]) ??
        checkWritableDirectoryChain([
          dataDir,
          blobsDir,
          v3Dir,
          path.join(v3Dir, "retention"),
          path.join(v3Dir, "retention", "expiring")
        ]);
      if (dirErr) {
        return {
          healthy: false,
          blobBackend: "unavailable",
          indexBackend: d1Config ? "d1-http" : "sqlite",
          schemaReady: false,
          reason: "blob-dir-invalid",
          warning: `The local v3 report blob store directory is unusable (${dirErr}); new v3 scans cannot be persisted.`
        };
      }
    } catch {
      return {
        healthy: false,
        blobBackend: "unavailable",
        indexBackend: d1Config ? "d1-http" : "sqlite",
        schemaReady: false,
        reason: "blob-dir-invalid",
        warning: "The local v3 report blob store directory is unreadable or unwritable; new v3 scans cannot be persisted."
      };
    }
  }

  // Only coalesce the costly operations. Check environment, file permissions
  // and file replacement on every request. A pending probe has no expiry.
  const dbPath = path.join(dataDir, "v3-index.sqlite");
  let identity: number[] | null = null;
  if (!d1Config) {
    try {
      const st = statSync(dbPath, { throwIfNoEntry: false });
      if (st) {
        accessSync(dbPath, fsConstants.R_OK | fsConstants.W_OK);
        identity = [st.dev, st.ino, st.birthtimeMs, st.mode];
      }
    } catch {
      return probeIndex(blobBackend, dataDir, d1Config, null);
    }
  }
  const maxCount = resolveV3SharePolicy(process.env, d1Config ? "d1-http" : "sqlite")?.maxCount ?? null;
  const key = createHash("sha256")
    .update(JSON.stringify([blobBackend, dataDir, d1Config, identity, maxCount])).digest("hex");
  const previous = probes.index;
  if (previous?.key === key && performance.now() < previous.expires) return previous.result;
  const result = probeIndex(blobBackend, dataDir, d1Config, identity ? key : null, maxCount);
  const entry = probes.index = { key, expires: Infinity, result };
  try {
    const status = await result;
    entry.expires = performance.now() + (status.healthy && maxCount === null ? 20_000 : 5_000);
    return status;
  } catch (error) {
    if (entry === probes.index) delete probes.index;
    throw error;
  }
}

async function probeIndex(
  blobBackend: "filesystem" | "r2",
  dataDir: string,
  d1Config: ReturnType<typeof resolveD1HttpConfigFromEnv>,
  identity: string | null,
  maxCount: number | null = null
): Promise<StoreHealth> {
  // 2. Probe the active v3 index backend (Cloudflare D1 HTTP or local SQLite)
  //    against what normal `D1ReportIndexStoreV3.init()` + persistence can use:
  //    fresh empty databases and supported databases behind only by additive
  //    migrations report ready, while stub endpoints or existing tables missing
  //    non-migrated columns (such as `reports.canonical_domain`) fail closed.
  if (d1Config) {
    try {
      const executor = createCloudflareD1HttpExecutorV3({ ...d1Config, timeoutMs: 5_000 });
      const tableRows = await executor.all<{ name?: unknown }>(
        "SELECT name FROM sqlite_master WHERE type = 'table'"
      );
      if (tableRows.some((row) => typeof row.name !== "string" || row.name.length === 0)) {
        return {
          healthy: false,
          blobBackend,
          indexBackend: "d1-http",
          schemaReady: false,
          reason: "schema-incomplete",
          warning: "The v3 report index (Cloudflare D1) did not return a valid sqlite_master table catalog; new v3 scans cannot be persisted."
        };
      }
      const countRow = await executor.first<{ table_count?: unknown }>(
        "SELECT COUNT(*) AS table_count FROM sqlite_master WHERE type = 'table'"
      );
      const numericTableCount =
        countRow && typeof countRow.table_count === "number"
          ? countRow.table_count
          : countRow && typeof countRow.table_count === "string" && /^\d+$/.test(countRow.table_count)
            ? Number(countRow.table_count)
            : Number.NaN;
      if (!Number.isSafeInteger(numericTableCount) || numericTableCount !== tableRows.length) {
        return {
          healthy: false,
          blobBackend,
          indexBackend: "d1-http",
          schemaReady: false,
          reason: "schema-incomplete",
          warning: "The v3 report index (Cloudflare D1) failed catalog verification; new v3 scans cannot be persisted."
        };
      }
      const presentTables = new Set(tableRows.map((row) => String(row.name).toLowerCase()));
      const presentColsByTable = new Map<string, Set<string>>();
      const tables = Object.keys(REQUIRED_V3_INDEX_SCHEMA).filter((table) => presentTables.has(table));
      // Only column reads are independent. Drain each batch and inspect results in
      // schema order so a faster failure cannot change the reported diagnosis.
      for (let i = 0; i < tables.length; i += D1_COLUMN_PROBE_CONCURRENCY) {
        const batch = tables.slice(i, i + D1_COLUMN_PROBE_CONCURRENCY);
        const results = await Promise.allSettled(
          batch.map((table) => executor.all<{ name?: unknown }>(`PRAGMA table_info(${table})`))
        );
        for (const [index, result] of results.entries()) {
          if (result.status === "rejected") throw result.reason;
          const table = batch[index];
          const colRows = result.value;
          if (colRows.length === 0 || colRows.some((row) => typeof row.name !== "string" || row.name.length === 0)) {
            return {
              healthy: false,
              blobBackend,
              indexBackend: "d1-http",
              schemaReady: false,
              reason: "schema-incomplete",
              warning: `The v3 report index (Cloudflare D1) returned an invalid schema definition for ${table}; new v3 scans cannot be persisted.`
            };
          }
          presentColsByTable.set(table, new Set(colRows.map((row) => String(row.name).toLowerCase())));
        }
      }
      const unmigratableSchema = findUnmigratableV3IndexSchemaItems(presentColsByTable);
      if (unmigratableSchema.length > 0) {
        return {
          healthy: false,
          blobBackend,
          indexBackend: "d1-http",
          schemaReady: false,
          reason: "schema-incomplete",
          warning: `The v3 report index (Cloudflare D1) schema is incomplete (missing ${unmigratableSchema.slice(0, 6).join(", ")}); new v3 scans cannot be persisted.`
        };
      }
      if (presentTables.has("reports")) {
        await executor.first("SELECT report_id, canonical_domain FROM reports LIMIT 1");
      }
      if (maxCount !== null && presentColsByTable.get("reports")?.has("expires_at")) {
        const guard = shareCapacityGuard(maxCount);
        const row = await executor.first<{ available: number }>(`SELECT ${guard.sql} AS available`, guard.args);
        if (row?.available !== 0 && row?.available !== 1) throw new Error("Invalid capacity result");
        return { healthy: true, blobBackend, indexBackend: "d1-http", schemaReady: true, shareLimitReached: row.available === 0 };
      }
      return { healthy: true, blobBackend, indexBackend: "d1-http", schemaReady: true };
    } catch {
      return {
        healthy: false,
        blobBackend,
        indexBackend: "d1-http",
        schemaReady: false,
        reason: "d1-unavailable",
        warning: "The v3 report index (Cloudflare D1) is unavailable; new v3 scans cannot be persisted."
      };
    }
  }

  const dbPath = path.join(dataDir, "v3-index.sqlite");
  try {
    const dirErr = checkWritableDirectoryChain([dataDir]);
    if (dirErr) {
      return {
        healthy: false,
        blobBackend,
        indexBackend: "sqlite",
        schemaReady: false,
        reason: "index-dir-invalid",
        warning: `The local v3 report index directory is invalid (${dirErr}); new v3 scans cannot be persisted.`
      };
    }
    if (!existsSync(dbPath)) {
      return { healthy: true, blobBackend, indexBackend: "sqlite", schemaReady: true };
    }
    if (!statSync(dbPath).isFile()) {
      return {
        healthy: false,
        blobBackend,
        indexBackend: "sqlite",
        schemaReady: false,
        reason: "sqlite-unreadable",
        warning: "The local v3 report index (SQLite) path is not a regular file; new v3 scans cannot be persisted."
      };
    }
    accessSync(dbPath, fsConstants.R_OK | fsConstants.W_OK);
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      // This read-only probe is synchronous. Bound a short busy wait here
      // and retry on the next health interval, without blocking for seconds.
      db.exec("PRAGMA busy_timeout = 100");
      if (!identity || probes.integrity?.key !== identity || performance.now() >= probes.integrity.expires) {
        const checkRow = db.prepare("PRAGMA quick_check(1)").get() as { quick_check?: string } | undefined;
        if (!checkRow || String(checkRow.quick_check).toLowerCase() !== "ok") {
          return {
            healthy: false,
            blobBackend,
            indexBackend: "sqlite",
            schemaReady: false,
            reason: "sqlite-corrupt",
            warning: "The local v3 report index (SQLite) failed integrity verification; new v3 scans cannot be persisted."
          };
        }
        if (identity) probes.integrity = { key: identity, expires: performance.now() + 600_000 };
      }
      const tableRows = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all() as Array<{ name?: unknown }>;
      const presentTables = new Set(
        tableRows
          .map((row) => (typeof row.name === "string" ? row.name.toLowerCase() : ""))
          .filter(Boolean)
      );
      const presentColsByTable = new Map<string, Set<string>>();
      for (const table of Object.keys(REQUIRED_V3_INDEX_SCHEMA)) {
        if (!presentTables.has(table)) continue;
        const colRows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name?: unknown }>;
        presentColsByTable.set(
          table,
          new Set(
            colRows
              .map((row) => (typeof row.name === "string" ? row.name.toLowerCase() : ""))
              .filter(Boolean)
          )
        );
      }
      const unmigratableSchema = findUnmigratableV3IndexSchemaItems(presentColsByTable);
      if (unmigratableSchema.length > 0) {
        return {
          healthy: false,
          blobBackend,
          indexBackend: "sqlite",
          schemaReady: false,
          reason: "schema-incomplete",
          warning: `The local v3 report index (SQLite) schema is incomplete (missing ${unmigratableSchema.slice(0, 6).join(", ")}); new v3 scans cannot be persisted.`
        };
      }
      if (presentTables.has("reports")) {
        db.prepare("SELECT report_id, canonical_domain FROM reports LIMIT 1").get();
      }
      if (maxCount !== null && presentColsByTable.get("reports")?.has("expires_at")) {
        const guard = shareCapacityGuard(maxCount);
        const row = db.prepare(`SELECT ${guard.sql} AS available`).get(...guard.args);
        if (row?.available !== 0 && row?.available !== 1) throw new Error("Invalid capacity result");
        return { healthy: true, blobBackend, indexBackend: "sqlite", schemaReady: true, shareLimitReached: row.available === 0 };
      }
    } finally {
      db.close();
    }
    return { healthy: true, blobBackend, indexBackend: "sqlite", schemaReady: true };
  } catch {
    return {
      healthy: false,
      blobBackend,
      indexBackend: "sqlite",
      schemaReady: false,
      reason: "sqlite-unreadable",
      warning: "The local v3 report index (SQLite) is unavailable or corrupted; new v3 scans cannot be persisted."
    };
  }
}

function encryptedWatchesRuntimeCheck(
  durableJobs: RuntimeStatus["checks"]["durableJobs"]
): {
  check: RuntimeStatus["checks"]["encryptedWatches"];
  warnings: string[];
} {
  const flag = encryptedWatchesFlagState(process.env[ENCRYPTED_WATCHES_ENV]);
  if (flag === "disabled") {
    return {
      check: { requested: false, enabled: false, readiness: "disabled" },
      warnings: []
    };
  }

  const reasons: string[] = [];
  if (flag === "misconfigured") {
    reasons.push(`${ENCRYPTED_WATCHES_ENV} must be 0, 1, or unset.`);
  } else if (!durableJobs.enabled || durableJobs.readiness === "disabled" || durableJobs.readiness === "misconfigured") {
    reasons.push("Encrypted watches require durable scan jobs to be enabled and Node-ready.");
  }

  if (reasons.length > 0) {
    return {
      check: { requested: true, enabled: false, readiness: "misconfigured", reasons },
      warnings: reasons.map((reason) => `Encrypted watches are not ready: ${reason}`)
    };
  }

  return {
    // The watch key is Worker-only by design, so Node health cannot claim the
    // end-to-end feature is ready or expose any key-derived detail.
    check: { requested: true, enabled: true, readiness: "node-ready" },
    warnings: []
  };
}

function durableJobsRuntimeCheck(
  reportStore: PublicReportStoreStatus,
  publicR2Status: PublicR2ReportsReadiness["status"]
): {
  check: RuntimeStatus["checks"]["durableJobs"];
  warnings: string[];
} {
  const rawFlag = process.env[DURABLE_SCAN_JOBS_ENV];
  const flag = binaryFlagStatus(rawFlag);
  const requested = rawFlag !== undefined && rawFlag !== "" && rawFlag !== "0";
  if (flag === "disabled") {
    return {
      check: { requested: false, enabled: false, readiness: "disabled" },
      warnings: []
    };
  }

  const reasons: string[] = [];
  if (flag === "misconfigured") {
    reasons.push(`${DURABLE_SCAN_JOBS_ENV} must be 0, 1, or unset.`);
  } else {
    if (reportStore.kind !== "r2") {
      reasons.push("Durable scan jobs require the r2 report-store backend.");
    }
    if (reportStore.minSurvivalMs < DURABLE_SCAN_JOB_REPORT_MIN_SURVIVAL_MS) {
      reasons.push(
        `${REPORT_MIN_SURVIVAL_MS_ENV} must resolve to at least ${DURABLE_SCAN_JOB_REPORT_MIN_SURVIVAL_MS} ms for durable report recovery.`
      );
    }
    if (reportStore.maxAgeDays * 24 * 60 * 60 * 1_000 < DURABLE_SCAN_JOB_REPORT_MIN_SURVIVAL_MS) {
      reasons.push(`${REPORT_MAX_AGE_DAYS_ENV} must retain durable reports for at least 75 minutes.`);
    }
    if (publicR2Status !== "enabled") {
      reasons.push("Durable scan jobs require public r2 reports to be enabled and ready.");
    }
    if (!validDurableInternalToken(process.env[DURABLE_SCAN_JOB_INTERNAL_TOKEN_ENV])) {
      reasons.push(`${DURABLE_SCAN_JOB_INTERNAL_TOKEN_ENV} must contain a private coordinator token of at least 32 characters.`);
    }
    if (!validDurableCoordinatorUrl(process.env[DURABLE_SCAN_JOB_COORDINATOR_URL_ENV])) {
      reasons.push(`${DURABLE_SCAN_JOB_COORDINATOR_URL_ENV} must contain an HTTPS origin (loopback HTTP is allowed for local testing).`);
    }
  }

  if (reasons.length > 0) {
    return {
      check: {
        requested,
        enabled: false,
        readiness: "misconfigured",
        reasons
      },
      warnings: reasons.map((reason) => `Durable scan jobs are not ready: ${reason}`)
    };
  }

  return {
    // This is intentionally not `ready`: only the edge can verify the
    // Worker-only encryption key and Durable Object coordinator wiring.
    check: { requested: true, enabled: true, readiness: "node-ready" },
    warnings: []
  };
}

function validDurableInternalToken(value: string | undefined): boolean {
  const token = value?.trim() ?? "";
  return token.length >= 32 && token.length <= 4_096 && !/[\r\n]/.test(token);
}

function validDurableCoordinatorUrl(value: string | undefined): boolean {
  if (!value?.trim()) return false;
  try {
    const url = new URL(value);
    const localHttp =
      url.protocol === "http:" &&
      (url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]");
    return (
      (url.protocol === "https:" || localHttp) &&
      !url.username &&
      !url.password &&
      url.pathname === "/" &&
      !url.search &&
      !url.hash
    );
  } catch {
    return false;
  }
}

function binaryFlagStatus(value: string | undefined): "enabled" | "disabled" | "misconfigured" {
  if (value === undefined || value === "" || value === "0") return "disabled";
  if (value === "1") return "enabled";
  return "misconfigured";
}

type SafeReportStoreStatus = {
  status: ReturnType<typeof reportStoreStatus> | null;
  public: PublicReportStoreStatus;
  /** Closed-vocabulary reason for the public wire; null when the store is healthy. */
  reason: ReportStoreFailureReason | null;
};

function logReportStoreFailure(scope: "backend construction" | "retention health probe", error: unknown): void {
  console.error(`[report-store] ${scope} failed`, classifyReportStoreFailure(error));
}

async function safeReportStoreStatus(): Promise<SafeReportStoreStatus> {
  let status: ReturnType<typeof reportStoreStatus>;
  try {
    status = reportStoreStatus();
  } catch (error) {
    logReportStoreFailure("backend construction", error);
    return {
      status: null,
      public: {
        kind: "unavailable",
        configuredPath: false,
        maxAgeDays: 0,
        maxCount: 0,
        minSurvivalMs: 0,
        retentionDebtCount: null,
        retentionMaintenanceRequired: true,
        retentionContinuationPending: false,
        retentionHealthy: false,
        capacityExhausted: false,
        retentionCheckedAt: null,
        retentionCheckMaxAgeMs: 0
      },
      reason: classifyReportStoreFailure(error)
    };
  }

  // The shared legacy maintenance pass continues under its own operation
  // deadline. A slow pass must not block the live scanner's health answer.
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const probe = await Promise.race([
      reportStoreRetentionHealthProbe(JSON.stringify(status)),
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 2_500); })
    ]);
    const retention = probe?.retention;
    return {
      status,
      public: {
        kind: status.kind,
        configuredPath: status.configuredPath,
        maxAgeDays: status.maxAgeDays,
        maxCount: status.maxCount,
        minSurvivalMs: status.minSurvivalMs,
        retentionDebtCount: probe?.stateObserved ? probe.retention.debtCount : null,
        retentionMaintenanceRequired: retention?.maintenanceRequired ?? true,
        retentionContinuationPending: retention?.continuationPending ?? false,
        retentionHealthy: retention?.healthy ?? false,
        capacityExhausted: retention?.capacityExhausted ?? false,
        retentionCheckedAt: probe?.checkedAt ?? null,
        retentionCheckMaxAgeMs: probe?.maxAgeMs ?? 0
      },
      reason: probe === null ? "timed-out" : probe.error === null ? null : classifyReportStoreFailure(probe.errorCause)
    };
  } finally {
    clearTimeout(timer);
  }
}

function unauthenticatedScansAllowed(): boolean {
  return process.env.SITE_BEHAVIOR_LAB_ALLOW_UNAUTHENTICATED_SCANS === "1";
}

function scannerBuildCommit(): string {
  return recordedBuildCommit() ?? "unknown";
}

function productionWarnings(
  blobBackend: StoreHealth["blobBackend"],
  egressLabelStatus: "configured" | "default" | "aliased" | "canonicalized"
): string[] {
  const warnings: string[] = [];

  // No token means anyone can scan. That is a warning when it looks accidental,
  // but an explicit `ALLOW_UNAUTHENTICATED_SCANS=1` is a deliberate open posture
  // (e.g. the public Containers scanner, gated by Turnstile + rate limiting at
  // the edge), so it should not degrade health.
  if (!scanAccessTokenConfigured() && !unauthenticatedScansAllowed()) {
    warnings.push("SITE_BEHAVIOR_LAB_SCAN_ACCESS_TOKEN is not configured; public visitors can start scans.");
  }

  if (blobBackend === "filesystem" &&
      !process.env.SITE_BEHAVIOR_LAB_V3_DATA_DIR?.trim() && !process.env.SITE_BEHAVIOR_LAB_REPORT_STORE_DIR?.trim()) {
    warnings.push("V3 reports use the app working directory. Set SITE_BEHAVIOR_LAB_V3_DATA_DIR or SITE_BEHAVIOR_LAB_REPORT_STORE_DIR.");
  }

  if (egressLabelStatus === "default") {
    warnings.push("SITE_BEHAVIOR_LAB_SCANNER_EGRESS is not configured; reports use the generic scanner egress label.");
  } else if (egressLabelStatus === "canonicalized") {
    warnings.push(
      "SITE_BEHAVIOR_LAB_SCANNER_EGRESS is not in the reviewed public vocabulary; reports use the generic scanner egress label."
    );
  }

  if (process.env.NODE_ENV === "production" && scannerBuildCommit() === "unknown") {
    warnings.push("SITE_BEHAVIOR_LAB_BUILD_COMMIT is missing; this scanner image cannot identify its source revision.");
  }

  return warnings;
}

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import * as adblock from "./adblock-engine";
import * as legacyStore from "./report-store";
import { addressComparison } from "./address-kernel-comparison";
import { NODE_ADBLOCK_ENGINE_VERSION } from "./legacy-methodology";
import { R2_LIST_MAX_HEAD_CANDIDATES } from "./report-store-r2";
import { chromiumPreloadEstimate, runtimeStatus } from "./runtime-status";
import { isScanRuntimeHealth, shareReportMaxAgeDays, type ScanRuntimeHealth } from "./scan-runtime-health";
import {
  openCloudflareD1HttpReportIndex,
  openNodeSqliteReportIndex,
  V3_INDEX_SCHEMA_STATEMENTS
} from "./v3/storage/report-index";
import * as runtimeStore from "./v3/runtime/store-context";
import {
  loadServableReportV3,
  persistFreshReportV3,
  resolveBlobStoreFromEnv
} from "./v3/runtime/store-context";
import { makeSyntheticReportV3 } from "./v3-test-fixtures";

const SCAN_ACCESS_TOKEN_ENV = "SITE_BEHAVIOR_LAB_SCAN_ACCESS_TOKEN";
const REPORT_STORE_DIR_ENV = "SITE_BEHAVIOR_LAB_REPORT_STORE_DIR";
const SCANNER_EGRESS_ENV = "SITE_BEHAVIOR_LAB_SCANNER_EGRESS";
const SCANNER_EGRESS_REGION_ENV = "SITE_BEHAVIOR_LAB_SCANNER_EGRESS_REGION";
const ALLOW_UNAUTHENTICATED_SCANS_ENV = "SITE_BEHAVIOR_LAB_ALLOW_UNAUTHENTICATED_SCANS";
const REPORT_STORE_BACKEND_ENV = "SITE_BEHAVIOR_LAB_REPORT_STORE_BACKEND";
const REPORT_MAX_AGE_DAYS_ENV = "SITE_BEHAVIOR_LAB_REPORT_MAX_AGE_DAYS";
const V3_AGE_ENV = "SITE_BEHAVIOR_LAB_V3_REPORT_MAX_AGE_DAYS";
const V3_COUNT_ENV = "SITE_BEHAVIOR_LAB_V3_REPORT_MAX_COUNT";
const REPORT_MIN_SURVIVAL_MS_ENV = "SITE_BEHAVIOR_LAB_REPORT_MIN_SURVIVAL_MS";
const CHROMIUM_SANDBOX_ENV = "SITE_BEHAVIOR_LAB_CHROMIUM_SANDBOX";
const BUILD_COMMIT_ENV = "SITE_BEHAVIOR_LAB_BUILD_COMMIT";
const CONSENT_VERIFICATION_ENV = "SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION";
const PUBLIC_R2_REPORTS_ENV = "SITE_BEHAVIOR_LAB_PUBLIC_R2_REPORTS";
const V2_SHADOW_EMISSION_ENV = "SITE_BEHAVIOR_LAB_V2_SHADOW_EMISSION";
const V2_SHADOW_BACKEND_ENV = "SITE_BEHAVIOR_LAB_V2_SHADOW_BACKEND";
const DURABLE_JOBS_ENV = "SITE_BEHAVIOR_LAB_DURABLE_JOBS";
const ENCRYPTED_WATCHES_ENV = "SITE_BEHAVIOR_LAB_ENCRYPTED_WATCHES";
const DURABLE_JOBS_INTERNAL_TOKEN_ENV = "SITE_BEHAVIOR_LAB_DURABLE_JOBS_INTERNAL_TOKEN";
const DURABLE_JOBS_COORDINATOR_URL_ENV = "SITE_BEHAVIOR_LAB_DURABLE_JOBS_COORDINATOR_URL";
const R2_ENVS = [
  "SITE_BEHAVIOR_LAB_R2_BUCKET",
  "SITE_BEHAVIOR_LAB_R2_ENDPOINT",
  "SITE_BEHAVIOR_LAB_R2_ACCESS_KEY_ID",
  "SITE_BEHAVIOR_LAB_R2_SECRET_ACCESS_KEY"
] as const;
const originalFetch = globalThis.fetch;
let hermeticStoreDir = "";

beforeEach(async () => {
  // runtimeStatus runs real retention maintenance against the resolved report
  // store, so every in-process case gets a throwaway store directory. Without
  // this, cases that leave the env unset resolve the cwd default and can read,
  // degrade on, or even prune a developer's local .site-behavior-lab/reports.
  hermeticStoreDir = await mkdtemp(path.join(tmpdir(), "sbl-runtime-status-store-"));
  process.env[REPORT_STORE_DIR_ENV] = hermeticStoreDir;
});

afterEach(async () => {
  delete process.env[SCAN_ACCESS_TOKEN_ENV];
  delete process.env[REPORT_STORE_DIR_ENV];
  delete process.env[SCANNER_EGRESS_ENV];
  delete process.env[SCANNER_EGRESS_REGION_ENV];
  delete process.env.CLOUDFLARE_REGION;
  delete process.env.CLOUDFLARE_LOCATION;
  delete process.env.CLOUDFLARE_COUNTRY_A2;
  delete process.env.CLOUDFLARE_ACCOUNT_ID;
  delete process.env.CLOUDFLARE_D1_DATABASE_ID;
  delete process.env.CLOUDFLARE_D1_API_TOKEN;
  delete process.env.CLOUDFLARE_API_TOKEN;
  delete process.env.CLOUDFLARE_API_BASE_URL;
  delete process.env[ALLOW_UNAUTHENTICATED_SCANS_ENV];
  delete process.env[REPORT_STORE_BACKEND_ENV];
  delete process.env[REPORT_MAX_AGE_DAYS_ENV];
  delete process.env[V3_AGE_ENV];
  delete process.env[V3_COUNT_ENV];
  delete process.env[REPORT_MIN_SURVIVAL_MS_ENV];
  delete process.env[CHROMIUM_SANDBOX_ENV];
  delete process.env[BUILD_COMMIT_ENV];
  delete process.env[CONSENT_VERIFICATION_ENV];
  delete process.env[PUBLIC_R2_REPORTS_ENV];
  delete process.env[V2_SHADOW_EMISSION_ENV];
  delete process.env[V2_SHADOW_BACKEND_ENV];
  delete process.env[DURABLE_JOBS_ENV];
  delete process.env[ENCRYPTED_WATCHES_ENV];
  delete process.env[DURABLE_JOBS_INTERNAL_TOKEN_ENV];
  delete process.env[DURABLE_JOBS_COORDINATOR_URL_ENV];
  delete process.env.SITE_BEHAVIOR_LAB_V3_DATA_DIR;
  delete process.env.SITE_BEHAVIOR_LAB_REGIONAL_WORKERS_JSON;
  delete process.env.SITE_BEHAVIOR_LAB_V3_SEED_DIR;
  for (const name of R2_ENVS) delete process.env[name];
  globalThis.fetch = originalFetch;
  await rm(hermeticStoreDir, { recursive: true, force: true });
});

test("health dates the installed Chromium shell without treating a tag as a behavioral test", () => {
  const { browsers } = JSON.parse(readFileSync("node_modules/playwright-core/browsers.json", "utf8"));
  const shell = browsers.find((row: { name: string }) => row.name === "chromium-headless-shell");
  const estimate = chromiumPreloadEstimate();
  assert.ok(estimate);
  assert.equal(estimate.version, shell.browserVersion);
  const cutoff = Date.parse(estimate.estimatedCutoff);
  for (const days of [21, 14, 3, 0, -1]) {
    assert.equal(chromiumPreloadEstimate(cutoff - days * 86_400_000)?.estimatedDaysRemaining, days);
  }
});

test("an address verifier outage independently pauses scans and clears on recovery", async (t) => {
  const available = t.mock.method(addressComparison, "available", () => false);
  const degraded = await runtimeStatus(loadedAdblock);
  assert.equal(degraded.scansAvailable, false);
  assert.equal(degraded.checks.addressKernel, "unavailable");
  assert.equal(degraded.status, "degraded");
  available.mock.restore();
  const recovered = await runtimeStatus(loadedAdblock);
  assert.equal(recovered.checks.addressKernel, "ready");
  assert.equal(recovered.scansAvailable, true);
});

test("the live share cap pauses new scans while the index and existing report pages stay healthy", async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-share-cap-"));
  process.env.SITE_BEHAVIOR_LAB_V3_DATA_DIR = dir;
  process.env[V3_COUNT_ENV] = "1";
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { store, close } = await openNodeSqliteReportIndex(path.join(dir, "v3-index.sqlite"));
  try {
    await store.indexReport(makeSyntheticReportV3(), {
      r2Key: "test", visibility: "unlisted", expiresAt: new Date(Date.now() + 60_000).toISOString()
    });
    assert.equal(await store.hasShareCapacity(1), false);
    const full = await runtimeStatus(loadedAdblock);
    assert.equal(full.checks.v3ReportStore.healthy, true);
    assert.equal(full.checks.v3ReportStore.reason, "share-limit-reached");
    assert.equal(full.checks.v3Readiness, "unavailable");
    assert.equal(full.scansAvailable, false);
    assert.equal(full.capabilities.savedReports, false);
    assert.equal(full.capabilities.savedReportPages, true);
    assert.ok(full.warnings.some(w => w.includes("saved report limit")));
    process.env[V3_COUNT_ENV] = "2";
    const free = await runtimeStatus(loadedAdblock);
    assert.equal(free.scansAvailable, true);
    assert.equal(free.capabilities.savedReports, true);
    assert.equal(free.checks.v3ReportStore.reason, undefined);
  } finally {
    close();
  }
});

test("runtimeStatus degrades instead of throwing when the store backend is misconfigured", async () => {
  // r2 selected with none of its credentials set: constructing the backend
  // throws, and /api/health is exactly the endpoint an operator checks when
  // the configuration is broken, so it must answer, degraded.
  process.env[REPORT_STORE_BACKEND_ENV] = "r2";
  process.env[SCAN_ACCESS_TOKEN_ENV] = "secret-key";
  process.env[SCANNER_EGRESS_ENV] = "github-actions-ubuntu";

  const status = await runtimeStatus(loadedAdblock);
  assert.equal(status.ok, true);
  assert.equal(status.status, "degraded");
  assert.equal(status.checks.reportStore.kind, "unavailable");
  // A broken store cannot save or serve reports; the UI must not offer share links.
  assert.equal(status.capabilities.savedReports, false);
  assert.equal(
    status.warnings.some((warning) => warning.includes("report store backend is misconfigured")),
    true
  );

  process.env[PUBLIC_R2_REPORTS_ENV] = "1";
  process.env[BUILD_COMMIT_ENV] = "a".repeat(40);
  process.env[CONSENT_VERIFICATION_ENV] = "1";
  const publicR2Status = await runtimeStatus(loadedAdblock);
  assert.equal(publicR2Status.scansAvailable, false);
  assert.deepEqual(publicR2Status.checks.publicR2Reports, { status: "misconfigured" });
  assert.equal(publicR2Status.warnings.some((warning) => warning.includes("required report persistence")), true);
});

test("the scan form reads the share retention this producer publishes, and no number from a broken store", async () => {
  // The producer's real output, through the wire and the browser's own reader,
  // so the two halves of this contract cannot drift apart unnoticed.
  const read = async () => {
    const wire: unknown = JSON.parse(JSON.stringify(await runtimeStatus(loadedAdblock)));
    assert.equal(isScanRuntimeHealth(wire), true);
    return shareReportMaxAgeDays(wire as ScanRuntimeHealth);
  };
  process.env[SCAN_ACCESS_TOKEN_ENV] = "secret-key";
  process.env[SCANNER_EGRESS_ENV] = "github-actions-ubuntu";
  assert.equal(await read(), 7);
  process.env[REPORT_MAX_AGE_DAYS_ENV] = "3";
  assert.equal(await read(), 7, "a legacy setting must never change the live v3 retention notice");
  process.env[V3_AGE_ENV] = "2";
  process.env[V3_COUNT_ENV] = "12";
  assert.equal(await read(), 2);
  const configured = await runtimeStatus(loadedAdblock);
  assert.equal(configured.checks.reportStore.maxAgeDays, 3);
  assert.equal(configured.checks.v3ReportStore.maxCount, 12);
  process.env[V3_AGE_ENV] = "8";
  const invalid = await runtimeStatus(loadedAdblock);
  assert.equal(invalid.checks.v3ReportStore.reason, "share-policy-invalid");
  assert.equal(invalid.checks.v3ReportStore.maxAgeDays, null);
  assert.equal(invalid.capabilities.savedReports, false);
  assert.equal(invalid.scansAvailable, false);
  assert.equal(await read(), null);
  delete process.env[V3_AGE_ENV];
  delete process.env[V3_COUNT_ENV];
  delete process.env[REPORT_MAX_AGE_DAYS_ENV];
  // A store that cannot be built must state no number.
  process.env[REPORT_STORE_BACKEND_ENV] = "r2";
  assert.equal(await read(), null);
});

test("runtimeStatus reports degraded status for open local defaults", async () => {
  // The unconfigured store default resolves to <cwd>/.site-behavior-lab/reports
  // and runtimeStatus runs real retention maintenance against it. Exercise the
  // default posture from a throwaway working directory in a child process so
  // this suite can never read or prune a developer's local report store.
  const workDir = await mkdtemp(path.join(tmpdir(), "sbl-runtime-status-defaults-"));
  try {
    const script = path.join(workDir, "print-runtime-status.cjs");
    await writeFile(
      script,
      [
        `const { runtimeStatus } = require(${JSON.stringify(path.join(__dirname, "runtime-status.js"))});`,
        `runtimeStatus(async () => (${JSON.stringify(await loadedAdblock())})).then(`,
        "  (status) => process.stdout.write(JSON.stringify(status)),",
        "  (error) => {",
        "    console.error(error);",
        "    process.exitCode = 1;",
        "  }",
        ");",
        ""
      ].join("\n")
    );
    const child = spawnSync(process.execPath, [script], {
      cwd: workDir,
      encoding: "utf8",
      env: withoutScannerEnv()
    });
    assert.equal(child.status, 0, child.stderr);
    const status = JSON.parse(child.stdout) as Awaited<ReturnType<typeof runtimeStatus>>;

    assert.equal(status.ok, true);
    assert.equal(status.status, "degraded");
    assert.deepEqual(status.checks.adblock, {
      active: true,
      engine: "loaded",
      version: NODE_ADBLOCK_ENGINE_VERSION,
      engineVersion: NODE_ADBLOCK_ENGINE_VERSION,
      source: "Brave default ad-block lists",
      lists: 31,
      fetchedAt: new Date(0).toISOString(),
      manifestDigest: "a".repeat(64)
    });
    assert.equal(status.checks.scanAccess, "open");
    assert.equal(status.authenticated, false);
    assert.equal(status.openAccess, true);
    assert.equal(status.turnstile, false);
    assert.equal(status.checks.dnsRebindingGuard, "connect-time-proxy");
    assert.equal(status.checks.reportStore.configuredPath, false);
    assert.equal(status.checks.scannerEgress, "default");
    assert.equal(status.checks.scannerEgressRegion, "unrecorded");
    assert.equal(status.checks.chromiumSandbox, "disabled");
    assert.equal(status.checks.consentVerification, "disabled");
    assert.deepEqual(status.checks.publicR2Reports, { status: "disabled" });
    assert.deepEqual(status.checks.durableJobs, { requested: false, enabled: false, readiness: "disabled" });
    assert.deepEqual(status.checks.encryptedWatches, { requested: false, enabled: false, readiness: "disabled" });
    assert.deepEqual(status.checks.v2ShadowEmission, { status: "disabled", backend: "none" });
    assert.equal(status.warnings.length, 3);
    assert.ok(status.warnings.some((w) => w.includes("working directory")));
    const configured = spawnSync(process.execPath, [script], {
      cwd: workDir,
      encoding: "utf8",
      env: { ...withoutScannerEnv(), SITE_BEHAVIOR_LAB_V3_DATA_DIR: path.join(workDir, "v3") }
    });
    assert.equal(configured.status, 0, configured.stderr);
    const live = JSON.parse(configured.stdout) as Awaited<ReturnType<typeof runtimeStatus>>;
    assert.equal(live.checks.v3ReportStore.healthy, true);
    assert.deepEqual(live.warnings, status.warnings.filter((w) => !w.includes("working directory")));
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

test("runtimeStatus discloses an egress label canonicalized before collection", async () => {
  process.env[SCANNER_EGRESS_ENV] = "iad-lab-egress";

  const status = await runtimeStatus(loadedAdblock);

  assert.equal(status.status, "degraded");
  assert.equal(status.checks.scannerEgress, "canonicalized");
  assert.equal(
    status.warnings.some((warning) => warning.includes("not in the reviewed public vocabulary")),
    true
  );
});

test("runtimeStatus recognizes the controlled acquisition alias without publishing it", async () => {
  process.env[SCANNER_EGRESS_ENV] = "controlled-self-hosted";

  const status = await runtimeStatus(loadedAdblock);

  assert.equal(status.checks.scannerEgress, "aliased");
  assert.equal(
    status.warnings.some((warning) => warning.includes("not in the reviewed public vocabulary")),
    false
  );
});

test("v3 maintenance warns without closing a healthy scanner", async t => {
  process.env[SCAN_ACCESS_TOKEN_ENV] = "secret-key";
  process.env[SCANNER_EGRESS_ENV] = "github-actions-ubuntu";
  process.env[CHROMIUM_SANDBOX_ENV] = "1";
  const healthy = runtimeStore.v3MaintenanceStatus();
  const snapshot = t.mock.method(runtimeStore, "v3MaintenanceStatus", () => healthy);
  const check = async (state: typeof healthy, warning?: RegExp) => {
    snapshot.mock.mockImplementation(() => state);
    const result = await runtimeStatus(loadedAdblock);
    assert.equal(result.scansAvailable, true);
    assert.equal(result.status, warning ? "degraded" : "ok");
    assert.equal(result.checks.v3Readiness, warning ? "degraded" : "ready");
    assert.equal(result.warnings.length, warning ? 1 : 0);
    if (warning) assert.match(result.warnings[0], warning);
  };
  await check(healthy);
  await check({ ...healthy, cleanup: { ...healthy.cleanup, lastDelete: "failed" } }, /cleanup deletion failed/);
  await check({ ...healthy, cleanup: { ...healthy.cleanup, consecutiveFailures: 1 } });
  await check({ ...healthy, cleanup: { ...healthy.cleanup, consecutiveFailures: 2 } }, /cleanup has failed repeatedly/);
  await check({ ...healthy, seedHydration: "incomplete" }, /corpus could not be fully loaded/);
  await check(healthy);
});

test("runtimeStatus reports ok status when production controls are configured", async () => {
  process.env[SCAN_ACCESS_TOKEN_ENV] = "secret-key";
  process.env[SCANNER_EGRESS_ENV] = "github-actions-ubuntu";
  process.env[CHROMIUM_SANDBOX_ENV] = "1";

  const status = await runtimeStatus(loadedAdblock);

  assert.equal(status.ok, true);
  assert.equal(status.status, "ok");
  assert.equal(status.checks.adblock.engine, "loaded");
  assert.equal(status.checks.scanAccess, "configured");
  // A gated container must advertise authentication so the static UI sends the key.
  assert.equal(status.authenticated, true);
  assert.equal(status.openAccess, false);
  assert.equal(status.checks.dnsRebindingGuard, "connect-time-proxy");
  assert.deepEqual(status.checks.reportStore, {
    kind: "filesystem",
    configuredPath: true,
    maxAgeDays: 7,
    maxCount: 500,
    minSurvivalMs: 60_000,
    retentionDebtCount: 0,
    retentionMaintenanceRequired: false,
    retentionContinuationPending: false,
    retentionHealthy: true,
    capacityExhausted: false,
    retentionCheckedAt: status.checks.reportStore.retentionCheckedAt,
    retentionCheckMaxAgeMs: 30_000
  });
  assert.match(status.checks.reportStore.retentionCheckedAt ?? "", /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(status.checks.scannerEgress, "configured");
  assert.equal(status.checks.scannerEgressRegion, "unrecorded");
  assert.equal(status.checks.chromiumSandbox, "enabled");
  assert.equal(status.deployment, "unknown");
  assert.deepEqual(status.capabilities, {
    singleScan: true,
    gpcComparison: true,
    shieldsComparison: true,
    consentComparison: false,
    savedReports: true,
    scheduledRescans: false,
    savedReportPages: true
  });
  assert.deepEqual(status.warnings, []);
});

test("runtimeStatus exposes historical retention debt separately while keeping live v3 scans available", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-runtime-retention-debt-"));
  try {
    process.env[SCAN_ACCESS_TOKEN_ENV] = "secret-key";
    process.env[REPORT_STORE_DIR_ENV] = dir;
    process.env[SCANNER_EGRESS_ENV] = "github-actions-ubuntu";
    process.env[CHROMIUM_SANDBOX_ENV] = "1";
    const debtDir = path.join(dir, ".retention-debt");
    await mkdir(debtDir, { recursive: true });
    await writeFile(
      path.join(debtDir, `20260721-${"a".repeat(32)}.bundle`),
      "1\n"
    );
    await writeFile(path.join(debtDir, "maintenance-required"), "1\n");
    // A directory at a bundle member path makes unlink fail while leaving the
    // ledger itself readable, modeling delete-only permission/transport debt.
    await mkdir(path.join(dir, `20260721-${"a".repeat(32)}.provenance.json`));

    const status = await runtimeStatus(loadedAdblock);
    assert.equal(status.status, "degraded");
    assert.equal(status.scansAvailable, true);
    assert.equal(status.capabilities.savedReports, true);
    assert.equal(status.checks.v3Readiness, "ready");
    assert.equal(status.checks.v3ReportStore.healthy, true);
    assert.deepEqual(status.checks.reportStore, {
      kind: "filesystem",
      configuredPath: true,
      maxAgeDays: 7,
      maxCount: 500,
      minSurvivalMs: 60_000,
      retentionDebtCount: 1,
      retentionMaintenanceRequired: true,
      retentionContinuationPending: false,
      retentionHealthy: false,
      capacityExhausted: false,
      retentionCheckedAt: status.checks.reportStore.retentionCheckedAt,
      retentionCheckMaxAgeMs: 5_000
    });
    assert.match(status.checks.reportStore.retentionCheckedAt ?? "", /^\d{4}-\d{2}-\d{2}T/);
    assert.equal(
      status.warnings.some((warning) => warning.includes("Legacy report retention")),
      true
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("runtimeStatus keeps scans available while a routine expiry backlog drains", async () => {
  // More shares expired together than one retention pass deletes, as happens a
  // week after a busy hour. The store publishes in that state, so health must
  // not tell the scan page the scanner is offline.
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-runtime-retention-backlog-"));
  try {
    process.env[SCAN_ACCESS_TOKEN_ENV] = "secret-key";
    process.env[REPORT_STORE_DIR_ENV] = dir;
    process.env[SCANNER_EGRESS_ENV] = "github-actions-ubuntu";
    process.env[CHROMIUM_SANDBOX_ENV] = "1";
    const retention = { createdAt: "2026-06-01T00:00:00.000Z", expiresAt: "2026-06-08T00:00:00.000Z" };
    for (let index = 0; index < 40; index += 1) {
      const id = `20260601-${index.toString(16).padStart(32, "0")}`;
      await writeFile(path.join(dir, `${id}.json`), "{}\n");
      await writeFile(path.join(dir, `${id}.retention.json`), `${JSON.stringify(retention)}\n`);
    }

    const status = await runtimeStatus(loadedAdblock);
    assert.equal(status.scansAvailable, true);
    assert.equal(status.capabilities.savedReports, true);
    assert.deepEqual(status.checks.reportStore, {
      kind: "filesystem",
      configuredPath: true,
      maxAgeDays: 7,
      maxCount: 500,
      minSurvivalMs: 60_000,
      retentionDebtCount: 0,
      retentionMaintenanceRequired: true,
      retentionContinuationPending: true,
      retentionHealthy: true,
      capacityExhausted: false,
      retentionCheckedAt: status.checks.reportStore.retentionCheckedAt,
      retentionCheckMaxAgeMs: 30_000
    });
    // Still a warning, and one that says what happened.
    assert.equal(status.status, "degraded");
    assert.deepEqual(status.warnings, [
      "Report retention reached its per-pass limit and continues on the next pass; scans and saved reports are unaffected."
    ]);
    // And the production monitor reads this exact response as routine.
    const workflow = readFileSync(path.join(process.cwd(), ".github", "workflows", "production-health.yml"), "utf8");
    const block = workflow.slice(
      workflow.indexOf("// RETENTION_CONTINUATION_ACCEPTANCE_START"),
      workflow.indexOf("// RETENTION_CONTINUATION_ACCEPTANCE_END")
    );
    const accepts = new Function(`${block}\nreturn routineRetentionContinuation;`)() as (health: unknown) => boolean;
    assert.equal(accepts(JSON.parse(JSON.stringify(status))), true, "the monitor accepts the scanner's own continuation response");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("runtimeStatus reports a full legacy store without disabling v3 scans", async () => {
  // At its object ceiling the store refuses a finished scan's publication
  // before the first write. Nothing about retention has failed there, so the
  // retention verdict stays healthy and capacity is reported on its own; the
  // scan page still offers v3 when its own store is healthy.
  const FULL_WARNING =
    "The legacy report store is full. Check v3 storage separately.";
  const statusFor = async (standing: number, expired = 0) => {
    const dir = await mkdtemp(path.join(tmpdir(), "sbl-runtime-store-capacity-"));
    try {
      process.env[SCAN_ACCESS_TOKEN_ENV] = "secret-key";
      process.env[REPORT_STORE_DIR_ENV] = dir;
      process.env[SCANNER_EGRESS_ENV] = "github-actions-ubuntu";
      process.env[CHROMIUM_SANDBOX_ENV] = "1";
      const now = Date.now();
      // Report objects with no commit marker: each holds a listing slot until
      // its own expiry and none can be count-pruned.
      const write = async (group: string, index: number, createdAt: number, expiresAt: number) => {
        const id = `20260601-${group}${index.toString(16).padStart(31, "0")}`;
        await writeFile(path.join(dir, `${id}.json`), "{}\n");
        await writeFile(
          path.join(dir, `${id}.retention.json`),
          `${JSON.stringify({ createdAt: new Date(createdAt).toISOString(), expiresAt: new Date(expiresAt).toISOString() })}\n`
        );
      };
      for (let index = 0; index < standing; index += 1) await write("a", index, now - 3_600_000, now + 86_400_000);
      for (let index = 0; index < expired; index += 1) await write("b", index, now - 8 * 86_400_000, now - 86_400_000);
      return await runtimeStatus(loadedAdblock);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };

  const oneSlotLeft = await statusFor(R2_LIST_MAX_HEAD_CANDIDATES - 1);
  assert.equal(oneSlotLeft.checks.reportStore.capacityExhausted, false);
  assert.equal(oneSlotLeft.scansAvailable, true);
  assert.equal(oneSlotLeft.capabilities.savedReports, true);
  assert.deepEqual(oneSlotLeft.warnings, []);

  const full = await statusFor(R2_LIST_MAX_HEAD_CANDIDATES);
  assert.equal(full.scansAvailable, true);
  assert.equal(full.capabilities.savedReports, true);
  assert.equal(full.checks.v3ReportStore.healthy, true);
  assert.deepEqual(full.checks.reportStore, {
    kind: "filesystem",
    configuredPath: true,
    maxAgeDays: 7,
    maxCount: 500,
    minSurvivalMs: 60_000,
    retentionDebtCount: 0,
    retentionMaintenanceRequired: false,
    retentionContinuationPending: false,
    retentionHealthy: true,
    capacityExhausted: true,
    retentionCheckedAt: full.checks.reportStore.retentionCheckedAt,
    retentionCheckMaxAgeMs: 30_000
  });
  assert.equal(full.status, "degraded");
  assert.deepEqual(full.warnings, [FULL_WARNING]);

  // Full while an expiry backlog drains: the continuation's own sentence says
  // scans are unaffected, which is false of a full legacy store, so only the
  // capacity sentence is sent while live v3 remains available.
  const fullAndDraining = await statusFor(R2_LIST_MAX_HEAD_CANDIDATES, 40);
  assert.equal(fullAndDraining.checks.reportStore.retentionContinuationPending, true);
  assert.equal(fullAndDraining.checks.reportStore.retentionHealthy, true);
  assert.equal(fullAndDraining.checks.reportStore.capacityExhausted, true);
  assert.equal(fullAndDraining.scansAvailable, true);
  assert.deepEqual(fullAndDraining.warnings, [FULL_WARNING]);
});

test("runtimeStatus exposes only a full validated build revision", async () => {
  process.env[BUILD_COMMIT_ENV] = "A".repeat(40);
  assert.equal((await runtimeStatus(loadedAdblock)).deployment, "a".repeat(40));

  process.env[BUILD_COMMIT_ENV] = "main";
  assert.equal((await runtimeStatus(loadedAdblock)).deployment, "unknown");
});

test("runtimeStatus makes public-r2 rollout readiness explicit and refuses misconfiguration", async () => {
  process.env[SCAN_ACCESS_TOKEN_ENV] = "secret-key";
  process.env[SCANNER_EGRESS_ENV] = "github-actions-ubuntu";

  process.env[PUBLIC_R2_REPORTS_ENV] = "sometimes";
  const badFlag = await runtimeStatus(loadedAdblock);
  assert.equal(badFlag.status, "degraded");
  assert.equal(badFlag.scansAvailable, true);
  assert.deepEqual(badFlag.checks.publicR2Reports, { status: "misconfigured" });
  assert.equal(badFlag.warnings.some((warning) => warning.includes(`${PUBLIC_R2_REPORTS_ENV} must be 0, 1`)), true);

  process.env[PUBLIC_R2_REPORTS_ENV] = "1";
  const missingPrerequisites = await runtimeStatus(loadedAdblock);
  assert.equal(missingPrerequisites.status, "degraded");
  assert.equal(missingPrerequisites.scansAvailable, true);
  assert.deepEqual(missingPrerequisites.checks.publicR2Reports, { status: "misconfigured" });
  assert.equal(missingPrerequisites.warnings.some((warning) => warning.includes("full 40-character Git commit")), true);
  assert.equal(missingPrerequisites.warnings.some((warning) => warning.includes(CONSENT_VERIFICATION_ENV)), true);

  process.env[BUILD_COMMIT_ENV] = "a".repeat(40);
  process.env[CONSENT_VERIFICATION_ENV] = "1";
  process.env[SCANNER_EGRESS_REGION_ENV] = "us-west";
  const ready = await runtimeStatus(loadedAdblock);
  assert.equal(ready.status, "ok");
  assert.equal(ready.scansAvailable, true);
  assert.deepEqual(ready.checks.publicR2Reports, { status: "enabled" });
  assert.deepEqual(ready.warnings, []);
});

test("runtimeStatus exposes Node-only durable-job readiness without claiming edge readiness", async () => {
  process.env[SCAN_ACCESS_TOKEN_ENV] = "secret-key";
  process.env[SCANNER_EGRESS_ENV] = "github-actions-ubuntu";
  process.env[SCANNER_EGRESS_REGION_ENV] = "us-west";
  process.env[REPORT_STORE_BACKEND_ENV] = "r2";
  process.env.SITE_BEHAVIOR_LAB_R2_BUCKET = "reports";
  process.env.SITE_BEHAVIOR_LAB_R2_ENDPOINT = "https://acct.r2.cloudflarestorage.com";
  process.env.SITE_BEHAVIOR_LAB_R2_ACCESS_KEY_ID = "ak";
  process.env.SITE_BEHAVIOR_LAB_R2_SECRET_ACCESS_KEY = "sk";
  process.env[PUBLIC_R2_REPORTS_ENV] = "1";
  process.env[BUILD_COMMIT_ENV] = "a".repeat(40);
  process.env[CONSENT_VERIFICATION_ENV] = "1";
  process.env[DURABLE_JOBS_ENV] = "1";
  process.env[DURABLE_JOBS_INTERNAL_TOKEN_ENV] = "separate-private-coordinator-token";
  process.env[DURABLE_JOBS_COORDINATOR_URL_ENV] = "https://scan.sitebehavior.org";
  globalThis.fetch = (async () =>
    new Response(
      "<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>",
      { status: 200 }
    )) as typeof fetch;

  const shortCountSurvival = await runtimeStatus(loadedAdblock);
  assert.equal(shortCountSurvival.status, "degraded");
  assert.equal(shortCountSurvival.scansAvailable, true);
  assert.equal(shortCountSurvival.checks.v3Readiness, "ready");
  assert.equal(
    shortCountSurvival.checks.durableJobs.reasons?.some(
      (reason) => reason.includes(REPORT_MIN_SURVIVAL_MS_ENV) && reason.includes("4500000")
    ),
    true
  );

  process.env[REPORT_MIN_SURVIVAL_MS_ENV] = "4500000";
  process.env[REPORT_MAX_AGE_DAYS_ENV] = "0.01";
  const shortAgeSurvival = await runtimeStatus(loadedAdblock);
  assert.equal(shortAgeSurvival.status, "degraded");
  assert.equal(shortAgeSurvival.scansAvailable, true);
  assert.equal(shortAgeSurvival.checks.v3Readiness, "ready");
  assert.equal(
    shortAgeSurvival.checks.durableJobs.reasons?.some((reason) => reason.includes(REPORT_MAX_AGE_DAYS_ENV)),
    true
  );

  delete process.env[REPORT_MAX_AGE_DAYS_ENV];
  const status = await runtimeStatus(loadedAdblock);

  assert.equal(status.status, "ok");
  assert.equal(status.scansAvailable, true);
  assert.deepEqual(status.checks.durableJobs, {
    requested: true,
    enabled: true,
    readiness: "node-ready"
  });
  assert.deepEqual(status.checks.encryptedWatches, {
    requested: false,
    enabled: false,
    readiness: "disabled"
  });
  assert.deepEqual(status.warnings, []);

  process.env[ENCRYPTED_WATCHES_ENV] = "1";
  const watchReady = await runtimeStatus(loadedAdblock);
  assert.deepEqual(watchReady.checks.encryptedWatches, {
    requested: true,
    enabled: true,
    readiness: "node-ready"
  });
  assert.equal(watchReady.capabilities.scheduledRescans, false);
  assert.deepEqual(watchReady.warnings, []);

  process.env[DURABLE_JOBS_ENV] = "0";
  const durableDisabled = await runtimeStatus(loadedAdblock);
  assert.equal(durableDisabled.scansAvailable, true, "watch readiness must not disable ordinary scans");
  assert.equal(durableDisabled.checks.encryptedWatches.readiness, "misconfigured");
  assert.equal(
    durableDisabled.checks.encryptedWatches.reasons?.some((reason) => reason.includes("durable scan jobs")),
    true
  );

  process.env[DURABLE_JOBS_ENV] = "1";
  process.env[ENCRYPTED_WATCHES_ENV] = "yes";
  const invalidWatchFlag = await runtimeStatus(loadedAdblock);
  assert.equal(invalidWatchFlag.scansAvailable, true, "an optional watch misconfiguration must not refuse scans");
  assert.deepEqual(invalidWatchFlag.checks.encryptedWatches, {
    requested: true,
    enabled: false,
    readiness: "misconfigured",
    reasons: [`${ENCRYPTED_WATCHES_ENV} must be 0, 1, or unset.`]
  });

  process.env[DURABLE_JOBS_INTERNAL_TOKEN_ENV] = "short";
  const shortToken = await runtimeStatus(loadedAdblock);
  assert.equal(shortToken.checks.durableJobs.readiness, "misconfigured");
  assert.equal(
    shortToken.checks.durableJobs.reasons?.some((reason) => reason.includes(DURABLE_JOBS_INTERNAL_TOKEN_ENV)),
    true
  );

  process.env[DURABLE_JOBS_INTERNAL_TOKEN_ENV] = "separate-private-coordinator-token";
  process.env[DURABLE_JOBS_COORDINATOR_URL_ENV] = "http://scan.sitebehavior.org";
  const insecureCoordinator = await runtimeStatus(loadedAdblock);
  assert.equal(insecureCoordinator.checks.durableJobs.readiness, "misconfigured");
  assert.equal(
    insecureCoordinator.checks.durableJobs.reasons?.some(
      (reason) => reason.includes(DURABLE_JOBS_COORDINATOR_URL_ENV)
    ),
    true
  );

  process.env[DURABLE_JOBS_COORDINATOR_URL_ENV] = "https://scan.sitebehavior.org/private";
  const coordinatorWithPath = await runtimeStatus(loadedAdblock);
  assert.equal(coordinatorWithPath.checks.durableJobs.readiness, "misconfigured");

  process.env[DURABLE_JOBS_COORDINATOR_URL_ENV] = "http://127.0.0.1:8787";
  const loopbackCoordinator = await runtimeStatus(loadedAdblock);
  assert.equal(loopbackCoordinator.checks.durableJobs.readiness, "node-ready");

  process.env[DURABLE_JOBS_COORDINATOR_URL_ENV] = "http://[::1]:8787";
  const ipv6LoopbackCoordinator = await runtimeStatus(loadedAdblock);
  assert.equal(ipv6LoopbackCoordinator.checks.durableJobs.readiness, "node-ready");
});

test("runtimeStatus fails durable-job readiness closed when requested prerequisites are absent", async () => {
  process.env[SCAN_ACCESS_TOKEN_ENV] = "secret-key";
  process.env[SCANNER_EGRESS_ENV] = "github-actions-ubuntu";
  process.env[DURABLE_JOBS_ENV] = "1";
  process.env[DURABLE_JOBS_COORDINATOR_URL_ENV] = "https://user@scan.sitebehavior.org";

  const status = await runtimeStatus(loadedAdblock);

  assert.equal(status.status, "degraded");
  assert.equal(status.scansAvailable, true);
  assert.equal(status.checks.v3Readiness, "ready");
  assert.equal(status.checks.durableJobs.requested, true);
  assert.equal(status.checks.durableJobs.enabled, false);
  assert.equal(status.checks.durableJobs.readiness, "misconfigured");
  assert.equal(status.checks.durableJobs.reasons?.some((reason) => reason.includes("r2 report-store")), true);
  assert.equal(status.checks.durableJobs.reasons?.some((reason) => reason.includes(DURABLE_JOBS_INTERNAL_TOKEN_ENV)), true);
  assert.equal(status.checks.durableJobs.reasons?.some((reason) => reason.includes(DURABLE_JOBS_COORDINATOR_URL_ENV)), true);
});

test("runtimeStatus reports an invalid durable-job flag as misconfigured, not enabled", async () => {
  process.env[SCAN_ACCESS_TOKEN_ENV] = "secret-key";
  process.env[SCANNER_EGRESS_ENV] = "github-actions-ubuntu";
  process.env[DURABLE_JOBS_ENV] = "yes";

  const status = await runtimeStatus(loadedAdblock);

  assert.equal(status.scansAvailable, true);
  assert.equal(status.checks.v3Readiness, "ready");
  assert.deepEqual(status.checks.durableJobs, {
    requested: true,
    enabled: false,
    readiness: "misconfigured",
    reasons: [`${DURABLE_JOBS_ENV} must be 0, 1, or unset.`]
  });
});

test("runtimeStatus makes an unrecorded public-r2 egress region observable", async () => {
  process.env[SCAN_ACCESS_TOKEN_ENV] = "secret-key";
  process.env[SCANNER_EGRESS_ENV] = "github-actions-ubuntu";
  process.env[PUBLIC_R2_REPORTS_ENV] = "1";
  process.env[BUILD_COMMIT_ENV] = "a".repeat(40);
  process.env[CONSENT_VERIFICATION_ENV] = "1";

  const missing = await runtimeStatus(loadedAdblock);
  assert.equal(missing.status, "degraded");
  assert.equal(missing.scansAvailable, true, "single scans remain usable while comparison deltas fail closed");
  assert.equal(missing.checks.scannerEgressRegion, "unrecorded");
  assert.equal(missing.warnings.some((warning) => warning.includes("egress region is unrecorded")), true);

  process.env.CLOUDFLARE_COUNTRY_A2 = "US";
  const partialPlacement = await runtimeStatus(loadedAdblock);
  assert.equal(partialPlacement.status, "degraded");
  assert.equal(partialPlacement.scansAvailable, true, "single scans remain usable while invalid region metadata is omitted");
  assert.equal(partialPlacement.checks.scannerEgressRegion, "misconfigured");
  assert.equal(partialPlacement.warnings.some((warning) => warning.includes("full region/location/country")), true);

  process.env.CLOUDFLARE_REGION = "wnam";
  process.env.CLOUDFLARE_LOCATION = "Los Angeles";
  const configured = await runtimeStatus(loadedAdblock);
  assert.equal(configured.status, "ok");
  assert.equal(configured.checks.scannerEgressRegion, "configured");
  assert.deepEqual(configured.warnings, []);
});

test("runtimeStatus rejects explicit egress regions outside the r2 text envelope", async () => {
  process.env[SCAN_ACCESS_TOKEN_ENV] = "secret-key";
  process.env[SCANNER_EGRESS_ENV] = "github-actions-ubuntu";
  process.env[SCANNER_EGRESS_REGION_ENV] = "x".repeat(65);

  const status = await runtimeStatus(loadedAdblock);
  assert.equal(status.status, "degraded");
  assert.equal(status.checks.scannerEgressRegion, "misconfigured");
  assert.equal(status.warnings.some((warning) => warning.includes("r2-safe stable region")), true);
});

test("retired shadow emission cannot report a working writer, even with complete R2 credentials", async () => {
  process.env[REPORT_STORE_BACKEND_ENV] = "filesystem";
  process.env[SCAN_ACCESS_TOKEN_ENV] = "secret-key";
  process.env[SCANNER_EGRESS_ENV] = "github-actions-ubuntu";
  process.env[BUILD_COMMIT_ENV] = "a".repeat(40);
  process.env[CONSENT_VERIFICATION_ENV] = "1";
  process.env[V2_SHADOW_BACKEND_ENV] = "r2";
  process.env.SITE_BEHAVIOR_LAB_R2_BUCKET = "reports";
  process.env.SITE_BEHAVIOR_LAB_R2_ENDPOINT = "https://acct.r2.cloudflarestorage.com";
  process.env.SITE_BEHAVIOR_LAB_R2_ACCESS_KEY_ID = "ak";
  process.env.SITE_BEHAVIOR_LAB_R2_SECRET_ACCESS_KEY = "sk";

  for (const flag of ["1", "sometimes", "0"]) {
    process.env[V2_SHADOW_EMISSION_ENV] = flag;
    const status = await runtimeStatus(loadedAdblock);
    assert.equal(status.checks.consentVerification, "enabled");
    assert.equal(status.status, flag === "0" ? "ok" : "degraded");
    assert.deepEqual(status.checks.v2ShadowEmission, { status: flag === "0" ? "disabled" : "misconfigured", backend: "none" });
    assert.equal(status.warnings.some(warning => warning.includes("shadow writer is retired")), flag !== "0");
  }
  process.env[CONSENT_VERIFICATION_ENV] = "broken";
  const invalid = await runtimeStatus(loadedAdblock);
  assert.equal(invalid.checks.consentVerification, "misconfigured");
  assert.equal(invalid.status, "degraded");
});

test("runtimeStatus treats explicit open access as intentional, not a degradation", async () => {
  process.env[ALLOW_UNAUTHENTICATED_SCANS_ENV] = "1";
  process.env[SCANNER_EGRESS_ENV] = "github-actions-ubuntu";

  const status = await runtimeStatus(loadedAdblock);

  assert.equal(status.status, "ok");
  assert.equal(status.openAccess, true);
  assert.equal(status.authenticated, false);
  // The "public visitors can start scans" notice is suppressed when open access
  // is explicit, so the public scanner reads as "Live", not "Limited".
  assert.deepEqual(status.warnings, []);
});

test("Shields availability follows the detailed engine used by v3 scans", async t => {
  process.env[ALLOW_UNAUTHENTICATED_SCANS_ENV] = "1";
  t.mock.method(adblock, "getAdblockEngine", async () => null);

  const status = await runtimeStatus();
  assert.equal(status.scansAvailable, true);
  assert.equal(status.checks.adblock.active, false);
  assert.equal(status.capabilities.shieldsComparison, false);
  assert.equal(status.capabilities.gpcComparison, true);
});

test("runtimeStatus degrades when Brave adblock cannot load", async () => {
  process.env[SCAN_ACCESS_TOKEN_ENV] = "secret-key";
  process.env[SCANNER_EGRESS_ENV] = "github-actions-ubuntu";

  const status = await runtimeStatus(async () => ({
    active: false,
    engine: "unavailable",
    source: "Brave default ad-block lists",
    lists: 31,
    fetchedAt: new Date(0).toISOString()
  }));

  assert.equal(status.ok, true);
  assert.equal(status.status, "degraded");
  assert.equal(status.checks.adblock.engine, "unavailable");
  // Shields comparison capability must drop when the engine cannot load, so the
  // static UI disables that toggle instead of offering a degraded comparison.
  assert.equal(status.capabilities.shieldsComparison, false);
  assert.equal(status.capabilities.gpcComparison, true);
  assert.equal(status.capabilities.singleScan, true);
  assert.deepEqual(status.warnings, ["Brave Shields classification is unavailable; tracker labels use the curated catalog only."]);
});

test("runtimeStatus reflects active v3 Cloudflare D1 availability (401 degrades scansAvailable/savedReports; 200 stays ok)", async (t) => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  process.env[SCAN_ACCESS_TOKEN_ENV] = "secret-key";
  process.env[SCANNER_EGRESS_ENV] = "github-actions-ubuntu";
  process.env.CLOUDFLARE_ACCOUNT_ID = "acct-123";
  process.env.CLOUDFLARE_D1_DATABASE_ID = "db-456";
  process.env.CLOUDFLARE_D1_API_TOKEN = "bad-token";
  process.env.CLOUDFLARE_API_BASE_URL = "https://api.cloudflare.test/client/v4";

  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ success: false, errors: [{ code: 10000, message: "Authentication error" }] }), {
      status: 401,
      headers: { "content-type": "application/json" }
    })) as typeof fetch;

  const d1Unauthorized = await runtimeStatus(loadedAdblock);
  assert.equal(d1Unauthorized.status, "degraded");
  assert.equal(d1Unauthorized.scansAvailable, false);
  assert.equal(d1Unauthorized.capabilities.savedReports, false);
  assert.ok(d1Unauthorized.warnings.some((w) => /Cloudflare D1/.test(w)));

  // 2. D1 returning only `SELECT 1` / empty sqlite_master (missing required tables)
  //    must report schemaReady=false and withhold scansAvailable/savedReports.
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ success: true, result: [{ success: true, results: [{ ok: 1 }] }] }), {
      status: 200,
      headers: { "content-type": "application/json" }
    })) as typeof fetch;

  now += 20_001;
  const d1MissingSchema = await runtimeStatus(loadedAdblock);
  assert.equal(d1MissingSchema.status, "degraded");
  assert.equal(d1MissingSchema.scansAvailable, false);
  assert.equal(d1MissingSchema.capabilities.savedReports, false);
  assert.equal(d1MissingSchema.checks.v3ReportStore.healthy, false);
  assert.equal(d1MissingSchema.checks.v3ReportStore.schemaReady, false);
  assert.equal(d1MissingSchema.checks.v3ReportStore.reason, "schema-incomplete");

  // 2b. A D1 database whose `reports` table is missing a core non-migrated column
  //     (canonical_domain) fails closed in health AND fails normal initialization/persistence.
  const brokenD1Path = path.join(hermeticStoreDir, "d1-broken-schema.sqlite");
  const brokenD1Db = new DatabaseSync(brokenD1Path);
  brokenD1Db.exec(`CREATE TABLE reports (report_id TEXT PRIMARY KEY)`);
  try {
    const wireD1Sqlite = (db: DatabaseSync) => {
      globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as { sql?: string; params?: unknown[] };
        const sql = String(body.sql ?? "").trim();
        const params = (body.params ?? []) as (string | number | null | Uint8Array)[];
        if (/^(SELECT|PRAGMA|WITH)\b/i.test(sql)) {
          const rows = db.prepare(sql).all(...params);
          return new Response(JSON.stringify({ success: true, result: [{ success: true, results: rows }] }), {
            status: 200,
            headers: { "content-type": "application/json" }
          });
        }
        if (sql.startsWith("CREATE TABLE IF NOT EXISTS") && sql.includes(";")) {
          db.exec(sql);
          return Response.json({ success: true, result: sql.split(";").map(() => ({ success: true, results: [] })) });
        }
        const res = db.prepare(sql).run(...params);
        return new Response(
          JSON.stringify({
            success: true,
            result: [{ success: true, results: [], meta: { changes: Number(res.changes ?? 0) } }]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }) as typeof fetch;
    };

    wireD1Sqlite(brokenD1Db);
    now += 20_001;
    const d1BrokenHealth = await runtimeStatus(loadedAdblock);
    assert.equal(d1BrokenHealth.scansAvailable, false);
    assert.equal(d1BrokenHealth.capabilities.savedReports, false);
    assert.equal(d1BrokenHealth.checks.v3ReportStore.healthy, false);
    assert.equal(d1BrokenHealth.checks.v3ReportStore.schemaReady, false);
    assert.equal(d1BrokenHealth.checks.v3ReportStore.reason, "schema-incomplete");
    await assert.rejects(
      async () => {
        const { store, close } = await openCloudflareD1HttpReportIndex({
          accountId: "acc-123",
          databaseId: "db-123",
          apiToken: "tok-123"
        });
        try {
          await persistFreshReportV3(
            { blobStore: resolveBlobStoreFromEnv(process.env), reportIndex: store },
            makeSyntheticReportV3(),
            { visibility: "unlisted", expiresAt: new Date(Date.now() + 86_400_000).toISOString() }
          );
        } finally {
          close();
        }
      },
      /canonical_domain|no column|D1/i
    );

    // 2c. A fresh empty D1-compatible database (0 tables before first init) advertises
    //     scansAvailable=true and succeeds through normal D1 init + report persistence.
    const freshD1Path = path.join(hermeticStoreDir, "d1-fresh-empty.sqlite");
    const freshD1Db = new DatabaseSync(freshD1Path);
    try {
      wireD1Sqlite(freshD1Db);
      now += 20_001;
      const freshD1Health = await runtimeStatus(loadedAdblock);
      assert.equal(freshD1Health.status, "ok");
      assert.equal(freshD1Health.scansAvailable, true);
      assert.equal(freshD1Health.capabilities.savedReports, true);
      assert.equal(freshD1Health.checks.v3ReportStore.healthy, true);
      assert.equal(freshD1Health.checks.v3ReportStore.schemaReady, true);

      const { store, close } = await openCloudflareD1HttpReportIndex({
        accountId: "acc-123",
        databaseId: "db-123",
        apiToken: "tok-123"
      });
      try {
        const blobStore = resolveBlobStoreFromEnv(process.env);
        const rep = makeSyntheticReportV3();
        await persistFreshReportV3({ blobStore, reportIndex: store }, rep, {
          visibility: "unlisted",
          expiresAt: new Date(Date.now() + 86_400_000).toISOString()
        });
        const readback = await loadServableReportV3({ blobStore, reportIndex: store, seedDir: null }, rep.reportId);
        assert.ok(readback && readback.report.reportId === rep.reportId);
      } finally {
        close();
      }
    } finally {
      freshD1Db.close();
    }
  } finally {
    brokenD1Db.close();
  }

  // 3. D1 initialized with the real v3 schema passes full table + column probes.
  const d1MemPath = path.join(hermeticStoreDir, "d1-schema-probe.sqlite");
  const d1Init = await openNodeSqliteReportIndex(d1MemPath);
  try {
    await d1Init.store.indexReport(makeSyntheticReportV3(), {
      r2Key: "d1-test", visibility: "public", expiresAt: new Date(Date.now() + 60_000).toISOString()
    });
  } finally {
    d1Init.close();
  }
  const d1Backing = new DatabaseSync(d1MemPath, { readOnly: true });
  try {
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { sql?: string; params?: unknown[] };
      const sql = String(body.sql ?? "");
      const rows = d1Backing.prepare(sql).all(...((body.params ?? []) as (string | number | null | Uint8Array)[]));
      return new Response(JSON.stringify({ success: true, result: [{ success: true, results: rows }] }), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    }) as typeof fetch;

    now += 20_001;
    const d1Healthy = await runtimeStatus(loadedAdblock);
    assert.equal(d1Healthy.status, "ok");
    assert.equal(d1Healthy.scansAvailable, true);
    assert.equal(d1Healthy.capabilities.savedReports, true);
    assert.equal(d1Healthy.checks.v3ReportStore.healthy, true);
    assert.equal(d1Healthy.checks.v3ReportStore.schemaReady, true);
    assert.deepEqual(d1Healthy.warnings, []);
    process.env[V3_COUNT_ENV] = "1";
    const atCapacity = await runtimeStatus(loadedAdblock);
    assert.equal(atCapacity.checks.v3ReportStore.healthy, true);
    assert.equal(atCapacity.checks.v3ReportStore.reason, "share-limit-reached");
    assert.equal(atCapacity.scansAvailable, false);
    assert.equal(atCapacity.capabilities.savedReports, false);
  } finally {
    d1Backing.close();
  }
});

test("D1 health overlaps only bounded column probes and preserves failure order", async (t) => {
  process.env[SCAN_ACCESS_TOKEN_ENV] = "secret-key";
  process.env[SCANNER_EGRESS_ENV] = "github-actions-ubuntu";
  process.env.CLOUDFLARE_ACCOUNT_ID = "acct-123";
  process.env.CLOUDFLARE_D1_DATABASE_ID = "db-456";
  process.env.CLOUDFLARE_D1_API_TOKEN = "test-token";
  process.env.CLOUDFLARE_API_BASE_URL = "https://api.cloudflare.test/client/v4";

  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  for (const statement of V3_INDEX_SCHEMA_STATEMENTS) db.exec(statement);
  const groups: string[][] = [];
  let active = 0;
  let fault: "none" | "mixed" | "unavailable" = "none";
  globalThis.fetch = async (_url, init) => {
    const { sql } = JSON.parse(String(init?.body)) as { sql: string };
    if (active === 0) groups.push([]);
    groups[groups.length - 1].push(sql);
    active++;
    try {
      // A turn boundary makes overlap observable without wall-clock thresholds.
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (fault === "mixed" && sql === "PRAGMA table_info(report_entities)") throw new Error("offline");
      if (fault === "mixed" && sql === "PRAGMA table_info(reports)") {
        await new Promise<void>((resolve) => setImmediate(resolve));
        return Response.json({ success: true, result: [{ success: true, results: [] }] });
      }
      if (fault === "unavailable" && sql === "PRAGMA table_info(index_meta)") throw new Error("offline");
      return Response.json({ success: true, result: [{ success: true, results: db.prepare(sql).all() }] });
    } finally {
      active--;
    }
  };

  let now = 0;
  t.mock.method(performance, "now", () => now);
  const [ready, ...alsoReady] = await Promise.all(Array.from({ length: 30 }, () => runtimeStatus(loadedAdblock)));
  now = 19_999;
  alsoReady.push(await runtimeStatus(loadedAdblock));
  assert.ok(alsoReady.every(status => status.scansAvailable));
  assert.equal(ready.status, "ok");
  assert.deepEqual(groups, [
    ["SELECT name FROM sqlite_master WHERE type = 'table'"],
    ["SELECT COUNT(*) AS table_count FROM sqlite_master WHERE type = 'table'"],
    ["PRAGMA table_info(reports)", "PRAGMA table_info(report_entities)", "PRAGMA table_info(report_beacons)"],
    ["PRAGMA table_info(index_meta)", "PRAGMA table_info(expired_corpus_reports)"],
    ["SELECT report_id, canonical_domain FROM reports LIMIT 1"]
  ]);

  // An invalid first result must still take precedence over a faster rejection.
  for (const scenario of [
    {
      fault: "mixed",
      groups: 4,
      replay: "PRAGMA table_info(report_entities)",
      reason: "schema-incomplete",
      warning: "The v3 report index (Cloudflare D1) returned an invalid schema definition for reports; new v3 scans cannot be persisted."
    },
    {
      fault: "unavailable",
      groups: 5,
      replay: "PRAGMA table_info(index_meta)",
      reason: "d1-unavailable",
      warning: "The v3 report index (Cloudflare D1) is unavailable; new v3 scans cannot be persisted."
    }
  ] as const) {
    now += 20_001;
    fault = scenario.fault;
    groups.length = 0;
    const failed = await runtimeStatus(loadedAdblock);
    assert.equal(active, 0);
    assert.equal(groups.length, scenario.groups);
    assert.deepEqual(groups.at(-1), [scenario.replay]);
    assert.equal(failed.status, "degraded");
    assert.equal(failed.scansAvailable, false);
    assert.equal(failed.capabilities.savedReports, false);
    assert.equal(failed.checks.v3ReportStore.healthy, false);
    assert.equal(failed.checks.v3ReportStore.schemaReady, false);
    assert.equal(failed.checks.v3ReportStore.reason, scenario.reason);
    assert.deepEqual(failed.warnings, [scenario.warning]);
  }
});

test("F18: runtimeStatus probes v3 store/schema independently of legacy report-store settings", async () => {
  process.env[SCAN_ACCESS_TOKEN_ENV] = "secret-key";
  process.env[SCANNER_EGRESS_ENV] = "github-actions-ubuntu";
  const v3Dir = path.join(hermeticStoreDir, "v3-corrupt");
  await mkdir(v3Dir, { recursive: true });
  await writeFile(path.join(v3Dir, "v3-index.sqlite"), "not-a-valid-sqlite-database-header", "utf8");
  process.env.SITE_BEHAVIOR_LAB_V3_DATA_DIR = v3Dir;

  // 1. Corrupt local v3 SQLite index degrades scansAvailable and savedReports.
  const corrupted = await runtimeStatus(loadedAdblock);
  assert.equal(corrupted.status, "degraded");
  assert.equal(corrupted.scansAvailable, false);
  assert.equal(corrupted.capabilities.savedReports, false);
  assert.equal(corrupted.checks.v3ReportStore.healthy, false);
  assert.ok(corrupted.warnings.some((w) => /SQLite/i.test(w)));

  // 2. Incomplete v3 SQLite schema (including a reports table missing canonical_domain
  //    or missing child tables) fails closed with schema-incomplete.
  await rm(path.join(v3Dir, "v3-index.sqlite"), { force: true });
  const incompleteDb = new DatabaseSync(path.join(v3Dir, "v3-index.sqlite"));
  incompleteDb.exec(`CREATE TABLE reports (
    report_id TEXT PRIMARY KEY,
    cname_probe_status TEXT,
    derived_counts_version TEXT,
    typing_counts_version TEXT,
    keystroke_fields_typed INTEGER,
    network_probe_status TEXT,
    cookies_probe_status TEXT,
    adblock_lists_probe_status TEXT,
    keystroke_probe_status TEXT
  )`);
  incompleteDb.close();
  const incompleteSchema = await runtimeStatus(loadedAdblock);
  assert.equal(incompleteSchema.status, "degraded");
  assert.equal(incompleteSchema.scansAvailable, false);
  assert.equal(incompleteSchema.capabilities.savedReports, false);
  assert.equal(incompleteSchema.checks.v3ReportStore.schemaReady, false);
  assert.equal(incompleteSchema.checks.v3ReportStore.reason, "schema-incomplete");
  assert.ok(incompleteSchema.warnings.some((w) => /canonical_domain/.test(w)));

  // 2b. Regular file occupying `<v3DataDir>/blobs` prevents blob persistence and must degrade health.
  await rm(path.join(v3Dir, "v3-index.sqlite"), { force: true });
  const blobsFilePath = path.join(v3Dir, "blobs");
  await writeFile(blobsFilePath, "not-a-directory", "utf8");
  const badBlobs = await runtimeStatus(loadedAdblock);
  assert.equal(badBlobs.status, "degraded");
  assert.equal(badBlobs.scansAvailable, false);
  assert.equal(badBlobs.capabilities.savedReports, false);
  assert.equal(badBlobs.checks.v3ReportStore.healthy, false);
  assert.equal(badBlobs.checks.v3ReportStore.reason, "blob-dir-invalid");
  await assert.rejects(
    async () => {
      const { store, close } = await openNodeSqliteReportIndex(path.join(v3Dir, "v3-index.sqlite"));
      try {
        await persistFreshReportV3(
          { blobStore: resolveBlobStoreFromEnv(process.env), reportIndex: store },
          makeSyntheticReportV3(),
          { visibility: "unlisted", expiresAt: new Date(Date.now() + 86_400_000).toISOString() }
        );
      } finally {
        close();
      }
    },
    /EEXIST|ENOTDIR|file already exists/i
  );
  await rm(blobsFilePath, { force: true });
  await rm(path.join(v3Dir, "v3-index.sqlite"), { force: true });

  // 2c. Regular file occupying `<v3DataDir>/blobs/v3/retention` (or `.../retention/expiring`)
  //     blocks expiring retention-lease writes in persistFreshReportV3 and must degrade health.
  const retentionParent = path.join(v3Dir, "blobs", "v3");
  await mkdir(path.join(retentionParent, "reports"), { recursive: true });
  const retentionFilePath = path.join(retentionParent, "retention");
  await writeFile(retentionFilePath, "not-a-directory", "utf8");
  const badRetentionDir = await runtimeStatus(loadedAdblock);
  assert.equal(badRetentionDir.status, "degraded");
  assert.equal(badRetentionDir.scansAvailable, false);
  assert.equal(badRetentionDir.capabilities.savedReports, false);
  assert.equal(badRetentionDir.checks.v3ReportStore.healthy, false);
  assert.equal(badRetentionDir.checks.v3ReportStore.reason, "blob-dir-invalid");
  await assert.rejects(
    async () => {
      const { store, close } = await openNodeSqliteReportIndex(path.join(v3Dir, "v3-index.sqlite"));
      try {
        await persistFreshReportV3(
          { blobStore: resolveBlobStoreFromEnv(process.env), reportIndex: store },
          makeSyntheticReportV3(),
          { visibility: "unlisted", expiresAt: new Date(Date.now() + 86_400_000).toISOString() }
        );
      } finally {
        close();
      }
    },
    /EEXIST|ENOTDIR|file already exists/i
  );
  await rm(retentionFilePath, { force: true });
  await mkdir(retentionFilePath, { recursive: true });
  const expiringFilePath = path.join(retentionFilePath, "expiring");
  await writeFile(expiringFilePath, "not-a-directory", "utf8");
  const badExpiringDir = await runtimeStatus(loadedAdblock);
  assert.equal(badExpiringDir.scansAvailable, false);
  assert.equal(badExpiringDir.capabilities.savedReports, false);
  assert.equal(badExpiringDir.checks.v3ReportStore.healthy, false);
  assert.equal(badExpiringDir.checks.v3ReportStore.reason, "blob-dir-invalid");
  await rm(path.join(v3Dir, "blobs"), { recursive: true, force: true });
  await rm(path.join(v3Dir, "v3-index.sqlite"), { force: true });

  // 2d. A supported SQLite database one migration behind (missing auto-migrated
  //     `cname_probe_status` and `expired_corpus_reports`) advertises scansAvailable=true
  //     and succeeds through normal initialization + report persistence.
  const oneBehindDb = new DatabaseSync(path.join(v3Dir, "v3-index.sqlite"));
  const reportsDdlWithoutCname = V3_INDEX_SCHEMA_STATEMENTS[0].replace(/\s*cname_probe_status TEXT,\n/, "\n");
  oneBehindDb.exec(reportsDdlWithoutCname);
  for (const stmt of V3_INDEX_SCHEMA_STATEMENTS.slice(1)) {
    if (stmt.includes("expired_corpus_reports")) continue;
    oneBehindDb.exec(stmt);
  }
  oneBehindDb.close();
  const oneBehindHealth = await runtimeStatus(loadedAdblock);
  assert.equal(oneBehindHealth.status, "ok");
  assert.equal(oneBehindHealth.scansAvailable, true);
  assert.equal(oneBehindHealth.capabilities.savedReports, true);
  assert.equal(oneBehindHealth.checks.v3ReportStore.healthy, true);
  assert.equal(oneBehindHealth.checks.v3ReportStore.schemaReady, true);
  const migratedOpen = await openNodeSqliteReportIndex(path.join(v3Dir, "v3-index.sqlite"));
  try {
    const blobStore = resolveBlobStoreFromEnv(process.env);
    const rep = makeSyntheticReportV3();
    await persistFreshReportV3({ blobStore, reportIndex: migratedOpen.store }, rep, {
      visibility: "unlisted",
      expiresAt: new Date(Date.now() + 86_400_000).toISOString()
    });
    const readback = await loadServableReportV3(
      { blobStore, reportIndex: migratedOpen.store, seedDir: null },
      rep.reportId
    );
    assert.ok(readback && readback.report.reportId === rep.reportId);
  } finally {
    migratedOpen.close();
  }
  await rm(path.join(v3Dir, "v3-index.sqlite"), { force: true });

  // 3. Removing the broken SQLite file restores healthy posture.
  await rm(path.join(v3Dir, "v3-index.sqlite"), { force: true });
  const healthy = await runtimeStatus(loadedAdblock);
  assert.equal(healthy.status, "ok");
  assert.equal(healthy.scansAvailable, true);
  assert.equal(healthy.capabilities.savedReports, true);
  assert.equal(healthy.checks.v3ReportStore.healthy, true);
  assert.deepEqual(healthy.warnings, []);

  // 4. Conversely, a working v3 store + readback keeps scansAvailable=true and
  //    savedReports=true even when the legacy report-store directory is broken,
  //    while historical checks.reportStore surfaces the legacy failure separately.
  const legacyBlockingFile = path.join(hermeticStoreDir, "not-a-legacy-dir");
  await writeFile(legacyBlockingFile, "blocking-file", "utf8");
  process.env[REPORT_STORE_BACKEND_ENV] = "filesystem";
  process.env[REPORT_STORE_DIR_ENV] = legacyBlockingFile;

  const { store, close } = await openNodeSqliteReportIndex(path.join(v3Dir, "v3-index.sqlite"));
  try {
    const blobStore = resolveBlobStoreFromEnv(process.env);
    const rep = makeSyntheticReportV3();
    await persistFreshReportV3({ blobStore, reportIndex: store }, rep, {
      visibility: "unlisted",
      expiresAt: new Date(Date.now() + 86_400_000).toISOString()
    });
    const readback = await loadServableReportV3({ blobStore, reportIndex: store, seedDir: null }, rep.reportId);
    assert.ok(readback && readback.report.reportId === rep.reportId);
  } finally {
    close();
  }

  const decoupled = await runtimeStatus(loadedAdblock);
  assert.equal(decoupled.scansAvailable, true);
  assert.equal(decoupled.capabilities.savedReports, true);
  assert.equal(decoupled.checks.v3ReportStore.healthy, true);
  assert.equal(decoupled.checks.v3ReportStore.blobBackend, "filesystem");
  assert.equal(decoupled.checks.v3ReportStore.indexBackend, "sqlite");
  assert.equal(decoupled.checks.reportStore.retentionHealthy, false);
  assert.equal(decoupled.status, "degraded");
  assert.ok(decoupled.warnings.some((w) => /retention/i.test(w)));
});

/**
 * Child-process env for the open-local-defaults case: the surrounding shell
 * must not leak scanner configuration (or a production NODE_ENV) into the
 * posture under test.
 */
function withoutScannerEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (name.startsWith("SITE_BEHAVIOR_LAB_") || name.startsWith("CLOUDFLARE_") || name === "NODE_ENV") {
      continue;
    }
    env[name] = value;
  }
  return env;
}

async function loadedAdblock() {
  return {
    active: true,
    engine: "loaded",
    version: NODE_ADBLOCK_ENGINE_VERSION,
    engineVersion: NODE_ADBLOCK_ENGINE_VERSION,
    source: "Brave default ad-block lists",
    lists: 31,
    fetchedAt: new Date(0).toISOString(),
    manifestDigest: "a".repeat(64)
  } as const;
}

test("v3 readiness requires a signed, bounded R2 listing and never exposes lease identifiers", async () => {
  process.env[REPORT_STORE_BACKEND_ENV] = "r2";
  process.env[SCAN_ACCESS_TOKEN_ENV] = "secret-key";
  process.env[SCANNER_EGRESS_ENV] = "github-actions-ubuntu";
  process.env.SITE_BEHAVIOR_LAB_R2_BUCKET = "health-fixture";
  process.env.SITE_BEHAVIOR_LAB_R2_ENDPOINT = "https://r2.example.invalid";
  process.env.SITE_BEHAVIOR_LAB_R2_ACCESS_KEY_ID = "health-test-key";
  const requests: Request[] = [];
  let response = "<ListBucketResult><Contents><Key>v3/retention/expiring/private-record.json</Key></Contents><IsTruncated>false</IsTruncated></ListBucketResult>";
  globalThis.fetch = async (input, init) => {
    const req = new Request(input, init);
    if (new URL(req.url).searchParams.get("prefix") === "v3/retention/expiring/") {
      requests.push(req);
      return new Response(response, { status: response === "denied" ? 403 : 200 });
    }
    return new Response("<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>");
  };
  process.env.SITE_BEHAVIOR_LAB_R2_SECRET_ACCESS_KEY = "fixture-good";
  const [a, b] = await Promise.all([runtimeStatus(loadedAdblock), runtimeStatus(loadedAdblock)]);
  for (const status of [a, b, await runtimeStatus(loadedAdblock)]) {
    assert.equal(status.checks.v3ReportStore.r2ListProbe, "passed");
    assert.equal(status.scansAvailable, true);
    assert.equal(isScanRuntimeHealth(status), true);
    assert.doesNotMatch(JSON.stringify(status), /r2\.example|health-fixture|private-record|health-test-key|fixture-good/);
  }
  assert.equal(requests.length, 1);
  assert.equal(requests[0].method, "GET");
  assert.equal(new URL(requests[0].url).searchParams.get("max-keys"), "1");
  assert.match(requests[0].headers.get("authorization") ?? "", /^AWS4-HMAC-SHA256 /);
  for (const [i, body] of ["denied", "<ListBucketResult></ListBucketResult>",
    "<ListBucketResult><IsTruncated>true</IsTruncated></ListBucketResult>",
    "<ListBucketResult><Contents><Key>elsewhere</Key></Contents><IsTruncated>false</IsTruncated></ListBucketResult>"].entries()) {
    process.env.SITE_BEHAVIOR_LAB_R2_SECRET_ACCESS_KEY = "fixture-bad-" + i;
    response = body;
    const status = await runtimeStatus(loadedAdblock);
    assert.equal(status.checks.v3ReportStore.schemaReady, true);
    assert.equal(status.checks.v3ReportStore.r2ListProbe, "failed");
    assert.equal(status.checks.v3ReportStore.reason, "blob-list-unavailable");
    assert.equal(status.scansAvailable, false);
    assert.equal(status.capabilities.savedReports, false);
    assert.equal(isScanRuntimeHealth(status), true);
    assert.doesNotMatch(JSON.stringify(status), /denied|ListBucketResult|fixture-bad/);
  }
  assert.equal(requests.length, 5);
});

test("missing sample manifests and rejected regional entries warn without leaking paths or credentials", async () => {
  const upstream = { region: "us-east", endpointUrl: "https://regional.invalid", hmacSecret: "private-fixture-secret" };
  const setting = "SITE_BEHAVIOR_LAB_REGIONAL_WORKERS_JSON";
  const seed = "SITE_BEHAVIOR_LAB_V3_SEED_DIR";
  process.env[seed] = path.join(hermeticStoreDir, "private-fixture-path");
  for (const value of ["{", "{}", JSON.stringify([upstream, { ...upstream, region: "eu-central", timeoutMs: -1 }])]) {
    process.env[setting] = value;
    const status = await runtimeStatus(loadedAdblock);
    assert.equal(status.checks.v3Readiness, "degraded");
    for (const key of [setting, seed]) assert.equal(status.warnings.filter(x => x.includes(key)).length, 1);
    assert.doesNotMatch(JSON.stringify(status), /private-fixture-|regional\.invalid/);
  }
  process.env[seed] = "off";
  process.env[setting] = JSON.stringify([{ ...upstream, timeoutMs: 100 }]);
  assert.equal((await runtimeStatus(loadedAdblock)).warnings.some(x => x.includes(setting) || x.includes(seed)), false);
});

test("slow legacy maintenance stays single-flight without blocking v3 and recovery refreshes health", async (t) => {
  const gate = Promise.withResolvers<void>();
  const maintain = legacyStore.maintainReportStoreRetention;
  const hook = t.mock.method(legacyStore, "maintainReportStoreRetention", async () => {
    await gate.promise;
    return maintain();
  });
  const start = performance.now();
  const release = setTimeout(() => gate.resolve(), 8_000);
  let status;
  try {
    [status] = await Promise.all([runtimeStatus(loadedAdblock), runtimeStatus(loadedAdblock)]);
  } finally {
    clearTimeout(release);
    gate.resolve();
  }
  assert.ok(performance.now() - start < 7_000);
  assert.equal(status.scansAvailable, true);
  assert.equal(status.checks.reportStore.retentionHealthy, false);
  assert.equal(status.checks.reportStore.retentionDebtCount, null);
  assert.ok(status.warnings.some((w) => w.includes("timed-out")));
  assert.equal((await runtimeStatus(loadedAdblock)).checks.reportStore.retentionHealthy, true);
  assert.equal(hook.mock.callCount(), 1);
});

test("a failed legacy pass logs only its category, once across cached health reads", async (t) => {
  const error = t.mock.method(console, "error", () => {});
  t.mock.method(legacyStore, "maintainReportStoreRetention", async () => {
    throw new DOMException("sensitive locator", "TimeoutError");
  });
  for (let i = 0; i < 2; i++) {
    const status = await runtimeStatus(loadedAdblock);
    assert.equal(status.checks.reportStore.retentionHealthy, false);
    assert.doesNotMatch(JSON.stringify(status), /sensitive locator/);
  }
  assert.deepEqual(error.mock.calls.map(call => call.arguments), [["[report-store] retention health probe failed", "timed-out"]]);
});

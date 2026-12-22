import assert from "node:assert/strict";
import { investigateQuota, undoBusyInvestigation } from "./v3/online/budget";
import { INVESTIGATION_LIMITS } from "./v3/online/protocol";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import {
  AUTHENTICATED_SCAN_GLOBAL_RATE_LIMIT_PER_MINUTE,
  DURABLE_SCAN_JOB_READ_GLOBAL_RATE_LIMIT_PER_MINUTE,
  PUBLIC_INGRESS_PREFLIGHT_RATE_LIMIT_PER_MINUTE,
  PUBLIC_SCAN_GLOBAL_RATE_LIMIT_PER_MINUTE,
  PUBLIC_SCAN_RATE_LIMIT_CLEANUP_MAX_ROWS,
  SCAN_ADMISSION_RECOVERY_GLOBAL_RATE_LIMIT_PER_MINUTE,
  assertPublicScanRateLimitCharge,
  chargePublicScanRateLimit,
  chargeDurableScanJobReadRateLimit,
  chargeEncryptedWatchReadRateLimit,
  checkPublicIngress,
  chargeReportReadRateLimit,
  chargeScanAdmissionRecoveryRateLimit,
  commitPublicScanRateLimitedOperation,
  peekPublicScanRateLimit,
  publicScanRateLimitChargeMatchesCost,
  type PublicScanRateLimitCharge
} from "./public-scan-rate-limit-store";
import {
  REPORT_READ_GLOBAL_RATE_LIMIT_PER_MINUTE,
  REPORT_READ_RATE_LIMIT_PER_MINUTE
} from "./report-read-edge";
import {
  DurableScanJobCapacityError,
  type DurableScanJobStoreSql
} from "./durable-scan-job-store";

const CLIENT_HASH = "a".repeat(64);

test("edge quota cost must match the strict Node preparation cost", () => {
  const input: PublicScanRateLimitCharge = {
    scope: "public",
    clientHash: CLIENT_HASH,
    cost: 2,
    perMinute: 6,
    perDay: 120
  };
  assert.equal(publicScanRateLimitChargeMatchesCost(input, 2), true);
  assert.equal(publicScanRateLimitChargeMatchesCost(input, 1), false);
  assert.throws(
    () => assertPublicScanRateLimitCharge({ ...input, clientHash: "raw-client-ip" }),
    /client hash/i
  );
});

test("public quota peek is non-consuming and a refusal never partially charges a window", () => {
  withDatabase((database, sql) => {
    const input: PublicScanRateLimitCharge = {
      scope: "public",
      clientHash: CLIENT_HASH,
      cost: 2,
      perMinute: 2,
      perDay: 2
    };
    const now = 60_001;

    assert.deepEqual(peekPublicScanRateLimit(sql, input, now), { allowed: true });
    assert.equal(rateLimitRows(database).length, 0);
    assert.deepEqual(chargePublicScanRateLimit(sql, input, now), { allowed: true });
    assert.deepEqual(rateLimitRows(database), [
      { bucket: `day/0/${CLIENT_HASH}`, used: 2 },
      { bucket: `minute/1/${CLIENT_HASH}`, used: 2 }
    ]);

    const refused = chargePublicScanRateLimit(sql, { ...input, cost: 1 }, now);
    assert.equal(refused.allowed, false);
    assert.deepEqual(rateLimitRows(database), [
      { bucket: `day/0/${CLIENT_HASH}`, used: 2 },
      { bucket: `minute/1/${CLIENT_HASH}`, used: 2 }
    ]);
  });
});

test("authenticated durable quota keeps comparison cost two and explicitly disables the day window", () => {
  withDatabase((database, sql) => {
    const input: PublicScanRateLimitCharge = {
      scope: "authenticated",
      clientHash: CLIENT_HASH,
      cost: 2,
      perMinute: 20,
      perDay: null
    };

    assert.deepEqual(chargePublicScanRateLimit(sql, input, 60_001), { allowed: true });
    assert.deepEqual(authenticatedRateLimitRows(database), [
      { clientHash: CLIENT_HASH, chargedAt: 60_001, cost: 2 }
    ]);
  });
});

test("authenticated durable quota preserves the Node rolling sixty-second window across minute boundaries", () => {
  withDatabase((_database, sql) => {
    const input: PublicScanRateLimitCharge = {
      scope: "authenticated",
      clientHash: CLIENT_HASH,
      cost: 1,
      perMinute: 20,
      perDay: null
    };
    for (let token = 0; token < 20; token += 1) {
      assert.deepEqual(chargePublicScanRateLimit(sql, input, 59_999), { allowed: true });
    }

    assert.deepEqual(chargePublicScanRateLimit(sql, input, 60_001), {
      allowed: false,
      retryAfterSeconds: 60
    });
    assert.deepEqual(chargePublicScanRateLimit(sql, input, 119_999), { allowed: true });
  });
});

test("a rate-limited admission operation commits once and never runs on refusal", () => {
  withDatabase((database, sql) => {
    const input: PublicScanRateLimitCharge = {
      scope: "public",
      clientHash: CLIENT_HASH,
      cost: 2,
      perMinute: 2,
      perDay: 2
    };
    let admissions = 0;

    const accepted = commitPublicScanRateLimitedOperation(sql, input, 60_001, () => {
      admissions += 1;
      return "job-row";
    });
    assert.deepEqual(accepted, { status: "committed", value: "job-row" });
    assert.equal(admissions, 1);

    const refused = commitPublicScanRateLimitedOperation(sql, input, 60_001, () => {
      admissions += 1;
      return "ghost-row";
    });
    assert.equal(refused.status, "rate-limited");
    assert.equal(admissions, 1);
    assert.deepEqual(rateLimitRows(database), [
      { bucket: `day/0/${CLIENT_HASH}`, used: 2 },
      { bucket: `minute/1/${CLIENT_HASH}`, used: 2 }
    ]);
  });
});

test("a late durable-capacity failure rolls a tentative quota charge back", () => {
  withDatabase((database, sql) => {
    const input: PublicScanRateLimitCharge = {
      scope: "public",
      clientHash: CLIENT_HASH,
      cost: 1,
      perMinute: 6,
      perDay: 120
    };
    // Establish the shared table without consuming quota, as the DO preflight
    // does before the final admission transaction.
    assert.deepEqual(peekPublicScanRateLimit(sql, input, 60_001), { allowed: true });

    database.exec("BEGIN IMMEDIATE");
    assert.throws(() => {
      commitPublicScanRateLimitedOperation(sql, input, 60_001, () => {
        throw new DurableScanJobCapacityError();
      });
    }, DurableScanJobCapacityError);
    database.exec("ROLLBACK");

    assert.deepEqual(rateLimitRows(database), []);
  });
});

test("a final commit fence failure rolls quota and callback mutations back together", () => {
  withDatabase((database, sql) => {
    const input: PublicScanRateLimitCharge = {
      scope: "public",
      clientHash: CLIENT_HASH,
      cost: 1,
      perMinute: 6,
      perDay: 120
    };
    database.exec("CREATE TABLE admitted_work (job_id TEXT PRIMARY KEY)");
    assert.deepEqual(peekPublicScanRateLimit(sql, input, 60_001), { allowed: true });

    database.exec("BEGIN IMMEDIATE");
    let mutationFinished = false;
    assert.throws(
      () =>
        commitPublicScanRateLimitedOperation(
          sql,
          input,
          60_001,
          () => {
            database.prepare("INSERT INTO admitted_work (job_id) VALUES (?)").run("late-job");
            mutationFinished = true;
            return "late-job";
          },
          () => {
            assert.equal(mutationFinished, true);
            throw new Error("commit deadline elapsed");
          }
        ),
      /commit deadline elapsed/
    );
    database.exec("ROLLBACK");

    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM admitted_work").get()?.count, 0);
    assert.deepEqual(rateLimitRows(database), []);
  });
});

test("admission recovery has an atomic global ceiling across rotating client hashes", () => {
  withDatabase((database, sql) => {
    const now = 60_001;
    for (let attempt = 0; attempt < SCAN_ADMISSION_RECOVERY_GLOBAL_RATE_LIMIT_PER_MINUTE; attempt += 1) {
      assert.deepEqual(
        chargeScanAdmissionRecoveryRateLimit(sql, clientHashFor(attempt), now),
        { allowed: true }
      );
    }

    assert.deepEqual(
      chargeScanAdmissionRecoveryRateLimit(
        sql,
        clientHashFor(SCAN_ADMISSION_RECOVERY_GLOBAL_RATE_LIMIT_PER_MINUTE),
        now
      ),
      { allowed: false, retryAfterSeconds: 60 }
    );
    assert.equal(
      database.prepare("SELECT COUNT(*) AS count FROM public_scan_rate_limits").get()?.count,
      SCAN_ADMISSION_RECOVERY_GLOBAL_RATE_LIMIT_PER_MINUTE + 1
    );
    assert.equal(
      database
        .prepare("SELECT used FROM public_scan_rate_limits WHERE bucket = ?")
        .get("scan-admission-recovery-global/1")?.used,
      SCAN_ADMISSION_RECOVERY_GLOBAL_RATE_LIMIT_PER_MINUTE
    );
  });
});

test("admission-recovery cleanup performs bounded work per request", () => {
  withDatabase((database, sql) => {
    database.exec(
      "CREATE TABLE public_scan_rate_limits (bucket TEXT PRIMARY KEY, used INTEGER NOT NULL, expires_at INTEGER NOT NULL)"
    );
    const insert = database.prepare(
      "INSERT INTO public_scan_rate_limits (bucket, used, expires_at) VALUES (?, 1, 60000)"
    );
    const expiredRows = PUBLIC_SCAN_RATE_LIMIT_CLEANUP_MAX_ROWS + 17;
    for (let index = 0; index < expiredRows; index += 1) insert.run(`expired/${index}`);

    assert.deepEqual(chargeScanAdmissionRecoveryRateLimit(sql, CLIENT_HASH, 60_001), {
      allowed: true
    });
    const cleanupPlan = database
      .prepare(
        `EXPLAIN QUERY PLAN SELECT bucket FROM public_scan_rate_limits
         WHERE expires_at <= ?
         ORDER BY expires_at ASC, bucket ASC
         LIMIT ${PUBLIC_SCAN_RATE_LIMIT_CLEANUP_MAX_ROWS}`
      )
      .all(60_001)
      .map((row) => String(row.detail));
    assert.ok(
      cleanupPlan.some((detail) => detail.includes("COVERING INDEX public_scan_rate_limits_expiry")),
      `expected expiry-index cleanup plan, got ${cleanupPlan.join(" | ")}`
    );
    assert.equal(cleanupPlan.some((detail) => detail.includes("USE TEMP B-TREE")), false);
    assert.equal(
      database
        .prepare("SELECT COUNT(*) AS count FROM public_scan_rate_limits WHERE expires_at <= ?")
        .get(60_001)?.count,
      expiredRows - PUBLIC_SCAN_RATE_LIMIT_CLEANUP_MAX_ROWS
    );
  });
});

test("rotating durable-status identities hit a global ceiling without unbounded row creation", () => {
  withDatabase((database, sql) => {
    const now = 60_001;
    for (let attempt = 0; attempt < DURABLE_SCAN_JOB_READ_GLOBAL_RATE_LIMIT_PER_MINUTE; attempt += 1) {
      assert.deepEqual(chargeDurableScanJobReadRateLimit(sql, clientHashFor(attempt), now), {
        allowed: true
      });
    }
    for (
      let attempt = DURABLE_SCAN_JOB_READ_GLOBAL_RATE_LIMIT_PER_MINUTE;
      attempt < DURABLE_SCAN_JOB_READ_GLOBAL_RATE_LIMIT_PER_MINUTE + 1_000;
      attempt += 1
    ) {
      assert.deepEqual(chargeDurableScanJobReadRateLimit(sql, clientHashFor(attempt), now), {
        allowed: false,
        retryAfterSeconds: 60
      });
    }
    assert.equal(
      database.prepare("SELECT COUNT(*) AS count FROM public_scan_rate_limits").get()?.count,
      DURABLE_SCAN_JOB_READ_GLOBAL_RATE_LIMIT_PER_MINUTE + 1
    );
  });
});

test("report reads atomically enforce the combined per-client ceiling without a partial global charge", () => {
  withDatabase((database, sql) => {
    const now = 60_001;
    for (let attempt = 0; attempt < REPORT_READ_RATE_LIMIT_PER_MINUTE; attempt += 1) {
      assert.deepEqual(chargeReportReadRateLimit(sql, CLIENT_HASH, now), { allowed: true });
    }
    assert.deepEqual(chargeReportReadRateLimit(sql, CLIENT_HASH, now), {
      allowed: false,
      retryAfterSeconds: 60,
      refusedBy: "client"
    });
    assert.equal(
      database.prepare("SELECT used FROM public_scan_rate_limits WHERE bucket = ?").get("report-read-global/1")?.used,
      REPORT_READ_RATE_LIMIT_PER_MINUTE,
      "a per-client refusal must not consume the otherwise-available global token"
    );
    assert.equal(
      database
        .prepare("SELECT used FROM public_scan_rate_limits WHERE bucket = ?")
        .get(`report-read/1/${CLIENT_HASH}`)?.used,
      REPORT_READ_RATE_LIMIT_PER_MINUTE
    );
  });
});

test("report reads cap rotating identities globally without creating refused client rows", () => {
  withDatabase((database, sql) => {
    const now = 60_001;
    for (let attempt = 0; attempt < REPORT_READ_GLOBAL_RATE_LIMIT_PER_MINUTE; attempt += 1) {
      assert.deepEqual(chargeReportReadRateLimit(sql, clientHashFor(attempt), now), { allowed: true });
    }
    const refusedHash = clientHashFor(REPORT_READ_GLOBAL_RATE_LIMIT_PER_MINUTE);
    assert.deepEqual(chargeReportReadRateLimit(sql, refusedHash, now), {
      allowed: false,
      retryAfterSeconds: 60,
      refusedBy: "world"
    });
    assert.equal(
      database.prepare("SELECT used FROM public_scan_rate_limits WHERE bucket = ?").get("report-read-global/1")?.used,
      REPORT_READ_GLOBAL_RATE_LIMIT_PER_MINUTE
    );
    assert.equal(
      database
        .prepare("SELECT used FROM public_scan_rate_limits WHERE bucket = ?")
        .get(`report-read/1/${refusedHash}`),
      undefined,
      "a global refusal must not create or charge the client bucket"
    );
  });
});

test("ordinary public, status, watch, and report paths all install the shared expiry index", () => {
  for (const charge of [
    (sql: DurableScanJobStoreSql) =>
      chargePublicScanRateLimit(
        sql,
        { scope: "public", clientHash: CLIENT_HASH, cost: 1, perMinute: 6, perDay: 120 },
        60_001
      ),
    (sql: DurableScanJobStoreSql) => chargeDurableScanJobReadRateLimit(sql, CLIENT_HASH, 60_001),
    (sql: DurableScanJobStoreSql) => chargeEncryptedWatchReadRateLimit(sql, CLIENT_HASH, 60_001),
    (sql: DurableScanJobStoreSql) => chargeReportReadRateLimit(sql, CLIENT_HASH, 60_001)
  ]) {
    withDatabase((database, sql) => {
      assert.deepEqual(charge(sql), { allowed: true });
      const indexes = database
        .prepare("PRAGMA index_list(public_scan_rate_limits)")
        .all()
        .map((row) => String(row.name));
      assert.ok(indexes.includes("public_scan_rate_limits_expiry"));
      const plan = database
        .prepare(
          `EXPLAIN QUERY PLAN SELECT bucket FROM public_scan_rate_limits
           WHERE expires_at <= ? ORDER BY expires_at ASC, bucket ASC
           LIMIT ${PUBLIC_SCAN_RATE_LIMIT_CLEANUP_MAX_ROWS}`
        )
        .all(60_001)
        .map((row) => String(row.detail));
      assert.ok(plan.some((detail) => detail.includes("COVERING INDEX public_scan_rate_limits_expiry")));
      assert.equal(plan.some((detail) => detail.includes("USE TEMP B-TREE")), false);
    });
  }
});

test("authenticated quota has an atomic global ceiling and indexed bounded expiry cleanup", () => {
  withDatabase((database, sql) => {
    const now = 60_001;
    const input = (index: number): PublicScanRateLimitCharge => ({
      scope: "authenticated",
      clientHash: clientHashFor(index),
      cost: 1,
      perMinute: 20,
      perDay: null
    });
    for (let index = 0; index < AUTHENTICATED_SCAN_GLOBAL_RATE_LIMIT_PER_MINUTE; index += 1) {
      assert.deepEqual(chargePublicScanRateLimit(sql, input(index), now), { allowed: true });
    }
    assert.deepEqual(
      chargePublicScanRateLimit(sql, input(AUTHENTICATED_SCAN_GLOBAL_RATE_LIMIT_PER_MINUTE), now),
      { allowed: false, retryAfterSeconds: 60 }
    );
    assert.equal(
      database.prepare("SELECT COUNT(*) AS count FROM authenticated_scan_rate_limits").get()?.count,
      AUTHENTICATED_SCAN_GLOBAL_RATE_LIMIT_PER_MINUTE
    );
    const plan = database
      .prepare(
        `EXPLAIN QUERY PLAN SELECT id FROM authenticated_scan_rate_limits
         WHERE charged_at <= ? ORDER BY charged_at ASC, id ASC
         LIMIT ${PUBLIC_SCAN_RATE_LIMIT_CLEANUP_MAX_ROWS}`
      )
      .all(0)
      .map((row) => String(row.detail));
    assert.ok(plan.some((detail) => detail.includes("COVERING INDEX authenticated_scan_rate_limits_time")));
    assert.equal(plan.some((detail) => detail.includes("USE TEMP B-TREE")), false);
    const rollingGlobalPlan = database
      .prepare(
        `EXPLAIN QUERY PLAN SELECT charged_at, cost FROM authenticated_scan_rate_limits
         WHERE charged_at > ? ORDER BY charged_at ASC, id ASC
         LIMIT ${AUTHENTICATED_SCAN_GLOBAL_RATE_LIMIT_PER_MINUTE + 1}`
      )
      .all(0)
      .map((row) => String(row.detail));
    assert.ok(
      rollingGlobalPlan.some((detail) => detail.includes("INDEX authenticated_scan_rate_limits_time")),
      `expected global rolling-window index plan, got ${rollingGlobalPlan.join(" | ")}`
    );
    assert.equal(rollingGlobalPlan.some((detail) => detail.includes("USE TEMP B-TREE")), false);
  });
});

test("authenticated global ceiling is a true rolling window across minute boundaries", () => {
  withDatabase((_database, sql) => {
    const input = (index: number): PublicScanRateLimitCharge => ({
      scope: "authenticated",
      clientHash: clientHashFor(index),
      cost: 1,
      perMinute: 20,
      perDay: null
    });
    for (let index = 0; index < AUTHENTICATED_SCAN_GLOBAL_RATE_LIMIT_PER_MINUTE; index += 1) {
      assert.deepEqual(chargePublicScanRateLimit(sql, input(index), 59_999), { allowed: true });
    }
    assert.deepEqual(
      chargePublicScanRateLimit(sql, input(AUTHENTICATED_SCAN_GLOBAL_RATE_LIMIT_PER_MINUTE), 60_001),
      { allowed: false, retryAfterSeconds: 60 }
    );
    assert.deepEqual(
      chargePublicScanRateLimit(sql, input(AUTHENTICATED_SCAN_GLOBAL_RATE_LIMIT_PER_MINUTE), 120_000),
      { allowed: true }
    );
  });
});

test("authenticated expiry cleanup removes at most the configured batch per charge", () => {
  withDatabase((database, sql) => {
    const authenticated: PublicScanRateLimitCharge = {
      scope: "authenticated",
      clientHash: clientHashFor(10_000),
      cost: 1,
      perMinute: 20,
      perDay: null
    };
    assert.deepEqual(chargePublicScanRateLimit(sql, authenticated, 1), { allowed: true });
    const insert = database.prepare(
      "INSERT INTO authenticated_scan_rate_limits (client_hash, charged_at, cost) VALUES (?, ?, 1)"
    );
    for (let index = 0; index < PUBLIC_SCAN_RATE_LIMIT_CLEANUP_MAX_ROWS + 36; index += 1) {
      insert.run(clientHashFor(20_000 + index), 2 + index);
    }

    assert.deepEqual(chargePublicScanRateLimit(sql, authenticated, 120_001), { allowed: true });
    assert.equal(
      database.prepare("SELECT COUNT(*) AS count FROM authenticated_scan_rate_limits WHERE charged_at <= ?").get(60_001)?.count,
      37,
      "one prior event plus 100 expired fixtures should leave exactly 37 after a 64-row cleanup"
    );
  });
});

test("public admission's global minute ceiling is atomic across rotating identities", () => {
  withDatabase((database, sql) => {
    const now = 60_001;
    const input = (index: number): PublicScanRateLimitCharge => ({
      scope: "public",
      clientHash: clientHashFor(index),
      cost: 1,
      perMinute: 6,
      perDay: 120
    });
    for (let index = 0; index < PUBLIC_SCAN_GLOBAL_RATE_LIMIT_PER_MINUTE; index += 1) {
      assert.deepEqual(chargePublicScanRateLimit(sql, input(index), now), { allowed: true });
    }
    assert.deepEqual(chargePublicScanRateLimit(sql, input(PUBLIC_SCAN_GLOBAL_RATE_LIMIT_PER_MINUTE), now), {
      allowed: false,
      retryAfterSeconds: 60
    });
    assert.equal(
      database.prepare("SELECT used FROM public_scan_rate_limits WHERE bucket = ?").get("public-scan-global/minute/1")?.used,
      PUBLIC_SCAN_GLOBAL_RATE_LIMIT_PER_MINUTE
    );
  });
});

test("authenticated rate-limit table migrates from CHECK(cost IN (1,2)) to allow cost 3 without losing rows", () => {
  withDatabase((database, sql) => {
    database.exec(
      "CREATE TABLE authenticated_scan_rate_limits (id INTEGER PRIMARY KEY AUTOINCREMENT, client_hash TEXT NOT NULL, charged_at INTEGER NOT NULL, cost INTEGER NOT NULL CHECK(cost IN (1,2)))"
    );
    database
      .prepare("INSERT INTO authenticated_scan_rate_limits (client_hash, charged_at, cost) VALUES (?, ?, ?)")
      .run(CLIENT_HASH, 50_000, 1);
    database
      .prepare("INSERT INTO authenticated_scan_rate_limits (client_hash, charged_at, cost) VALUES (?, ?, ?)")
      .run(CLIENT_HASH, 51_000, 2);

    const charge3: PublicScanRateLimitCharge = {
      scope: "authenticated",
      clientHash: CLIENT_HASH,
      cost: 3,
      perMinute: 20,
      perDay: null
    };
    assert.equal(publicScanRateLimitChargeMatchesCost(charge3, 3), true);
    assert.deepEqual(chargePublicScanRateLimit(sql, charge3, 52_000), { allowed: true });
    // Subsequent peek reads the stored cost=3 row through evaluateRollingEventWindow.
    assert.deepEqual(peekPublicScanRateLimit(sql, charge3, 53_000), { allowed: true });

    const rows = authenticatedRateLimitRows(database);
    assert.deepEqual(rows, [
      { clientHash: CLIENT_HASH, chargedAt: 50_000, cost: 1 },
      { clientHash: CLIENT_HASH, chargedAt: 51_000, cost: 2 },
      { clientHash: CLIENT_HASH, chargedAt: 52_000, cost: 3 }
    ]);
  });
});

function rateLimitRows(database: DatabaseSync): Array<{ bucket: string; used: number }> {
  return database
    .prepare("SELECT bucket, used FROM public_scan_rate_limits WHERE bucket NOT LIKE '%-global/%' ORDER BY bucket")
    .all()
    .map((row) => ({ bucket: String(row.bucket), used: Number(row.used) }));
}

function authenticatedRateLimitRows(
  database: DatabaseSync
): Array<{ clientHash: string; chargedAt: number; cost: number }> {
  return database
    .prepare("SELECT client_hash, charged_at, cost FROM authenticated_scan_rate_limits ORDER BY id")
    .all()
    .map((row) => ({
      clientHash: String(row.client_hash),
      chargedAt: Number(row.charged_at),
      cost: Number(row.cost)
    }));
}

function preflightStore(sql: DurableScanJobStoreSql) {
  return { sql, transactionSync: <T>(run: () => T) => run() };
}

async function chargePublicIngressPreflightRateLimit(sql: DurableScanJobStoreSql, clientHash: string, now: number) {
  return (await checkPublicIngress(preflightStore(sql), { clientHash, quota: null }, () => now)).charge;
}

test("preflight cannot charge stale windows or admit twice during an asynchronous digest", async () => {
  await withDatabase(async (database, sql) => {
    const store = preflightStore(sql);
    const times = [119_999, 120_000, 120_001, 120_002];
    const input = { clientHash: CLIENT_HASH, quota: null };
    assert.ok((await checkPublicIngress(store, input, () => times.shift()!)).charge.allowed);
    const charges = await Promise.all(Array.from({ length: 64 }, () => checkPublicIngress(store, input, () => 120_003)));
    assert.equal(charges.filter(c => c.charge.allowed).length, PUBLIC_INGRESS_PREFLIGHT_RATE_LIMIT_PER_MINUTE - 1);
    const rows = rateLimitRows(database);
    assert.equal(rows.length, 1);
    assert.ok(rows[0].bucket.startsWith("public-ingress-preflight/2/"));
    let time = 120_004;
    await assert.rejects(checkPublicIngress(store, input, () => time += 60_000), /Unstable/);
    assert.deepEqual(rateLimitRows(database), rows);
  });
});

test("the ingress preflight takes one charge per request, per client", async () => {
  await withDatabase(async (_database, sql) => {
    const now = 60_001;
    for (let attempt = 0; attempt < PUBLIC_INGRESS_PREFLIGHT_RATE_LIMIT_PER_MINUTE; attempt += 1) {
      assert.deepEqual(await chargePublicIngressPreflightRateLimit(sql, clientHashFor(1), now), { allowed: true });
    }
    assert.deepEqual(
      await chargePublicIngressPreflightRateLimit(sql, clientHashFor(1), now),
      { allowed: false, retryAfterSeconds: 60 },
      "the request past the per-client ceiling is refused with the window's wait"
    );
    assert.deepEqual(await chargePublicIngressPreflightRateLimit(sql, clientHashFor(2), now), { allowed: true }, "another client is not charged for it");
    assert.deepEqual(await chargePublicIngressPreflightRateLimit(sql, clientHashFor(1), 120_000), { allowed: true }, "the next window starts afresh");
  });
});

test("the ingress preflight charges no world bucket across many addresses", async () => {
  // A world bucket on the monitor's own route would let a client with many
  // addresses spend it, refuse Production Health's preflight and file a false
  // alarm. Distinct clients still share a bounded bucket prefix.
  await withDatabase(async (database, sql) => {
    const now = 60_001;
    for (let client = 0; client < 5_000; client += 1) {
      assert.deepEqual(await chargePublicIngressPreflightRateLimit(sql, clientHashFor(client).slice(-2) + clientHashFor(client).slice(0, -2), now), { allowed: true }, `client ${client}`);
    }
    const buckets = database.prepare("SELECT bucket FROM public_scan_rate_limits").all() as Array<{ bucket: string }>;
    assert.equal(
      buckets.filter((row) => !row.bucket.startsWith("public-ingress-preflight/")).length,
      0,
      "only per-client preflight buckets are written"
    );
  });
});

test("ingress buckets are private to one store and minute, persist across calls and preserve an active legacy quota", async () => {
  const keys: string[] = [];
  for (let i = 0; i < 2; i++) await withDatabase(async (database, sql) => {
    const charge = (now: number) => chargePublicIngressPreflightRateLimit(sql, CLIENT_HASH, now);
    assert.ok((await charge(60_001)).allowed);
    const key = rateLimitRows(database)[0].bucket;
    assert.ok(!key.includes(CLIENT_HASH));
    assert.match(key, /^public-ingress-preflight\/1\/[0-9a-f]{64}$/);
    assert.ok((await chargePublicIngressPreflightRateLimit({ ...sql }, CLIENT_HASH, 60_002)).allowed);
    assert.deepEqual(rateLimitRows(database), [{ bucket: key, used: 2 }]);
    assert.ok((await charge(120_000)).allowed);
    assert.notEqual(rateLimitRows(database)[0].bucket.slice(-64), key.slice(-64));
    keys.push(key);
  });
  assert.notEqual(keys[0], keys[1]);
  await withDatabase(async (database, sql) => {
    // An older Worker already charged the full current window.
    chargeDurableScanJobReadRateLimit(sql, CLIENT_HASH, 60_000);
    const legacy = "public-ingress-preflight/1/" + CLIENT_HASH;
    database.prepare("INSERT INTO public_scan_rate_limits VALUES (?, ?, 120000)").run(
      legacy, PUBLIC_INGRESS_PREFLIGHT_RATE_LIMIT_PER_MINUTE
    );
    assert.equal((await chargePublicIngressPreflightRateLimit(sql, CLIENT_HASH, 60_002)).allowed, false);
    assert.ok((await chargePublicIngressPreflightRateLimit(sql, CLIENT_HASH, 120_000)).allowed);
    assert.ok(!rateLimitRows(database).some(row => row.bucket.includes(CLIENT_HASH)));
  });
});

test("preflight row pressure stays local to its prefix without evicting active quotas", async () => {
  await withDatabase(async (database, sql) => {
    const charge = (id: number, time = 60_001) => chargePublicIngressPreflightRateLimit(sql, clientHashFor(id), time);
    assert.ok((await charge(0)).allowed);
    const existing = rateLimitRows(database)[0].bucket;
    const prefix = existing.slice(0, -62);
    // Fill a synthetic prefix with rows without depending on key selection.
    const insert = database.prepare("INSERT INTO public_scan_rate_limits VALUES (?, 1, 120000)");
    for (let i = 0; i < 63; i++) insert.run(prefix + i.toString(16).padStart(62, "0"));
    for (let i = 1; i < PUBLIC_INGRESS_PREFLIGHT_RATE_LIMIT_PER_MINUTE; i++) assert.ok((await charge(0)).allowed);
    assert.equal((await charge(0)).allowed, false);
    assert.equal(database.prepare("SELECT used FROM public_scan_rate_limits WHERE bucket = ?").get(existing)?.used, 30);
    // Emulate a different new client at this prefix. Full prefixes cannot
    // evict previously charged rows or create a 65th row.
    database.prepare("UPDATE public_scan_rate_limits SET bucket = ? WHERE bucket = ?")
      .run(prefix + "f".repeat(62), existing);
    assert.equal((await charge(0)).allowed, false);
    assert.equal(database.prepare("SELECT count(*) AS n FROM public_scan_rate_limits").get()?.n, 64);
    assert.ok((await Promise.all(Array.from({ length: 8 }, (_, i) => charge(i + 1)))).some(x => x.allowed));
    assert.ok((await charge(0, 120_000)).allowed);
  });
});

function clientHashFor(index: number): string {
  return index.toString(16).padStart(64, "0");
}

function withDatabase(callback: (database: DatabaseSync, sql: DurableScanJobStoreSql) => void | Promise<void>) {
  let deferred = false;
  const database = new DatabaseSync(":memory:");
  try {
    const sql: DurableScanJobStoreSql = {
      exec<T extends Record<string, ArrayBuffer | string | number | null>>(
        query: string,
        ...bindings: Array<ArrayBuffer | string | number | null>
      ) {
        const statement = database.prepare(query);
        const sqliteBindings = bindings.map((binding) =>
          binding instanceof ArrayBuffer ? new Uint8Array(binding) : binding
        );
        const isRead = /^\s*(SELECT|PRAGMA)\b/i.test(query);
        const rows = isRead
          ? statement.all(...sqliteBindings).map((row) => normalizeSqliteRow(row) as T)
          : [];
        if (!isRead) statement.run(...sqliteBindings);
        return { toArray: () => rows };
      }
    };
    const result = callback(database, sql);
    if (result) {
      deferred = true;
      return result.finally(() => database.close());
    }
  } finally {
    if (!deferred) database.close();
  }
}

function normalizeSqliteRow(row: Record<string, unknown>): Record<string, ArrayBuffer | string | number | null> {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [
      key,
      value instanceof Uint8Array
        ? Uint8Array.from(value).buffer
        : (value as string | number | null)
    ])
  );
}

test("investigation quota is a rolling per-client and worldwide ceiling on top of the shared scan ledger", () => {
  withDatabase((db,sql)=>{
    const {clientDay,worldDay,clientMinutes}=INVESTIGATION_LIMITS;
    const initial = 1_800_000_000_000;
    const interval = clientMinutes*60_000;
    const input: PublicScanRateLimitCharge = {scope:"public",clientHash:CLIENT_HASH,cost:3,perMinute:6,perDay:120};
    assert.ok(investigateQuota(sql,input,initial,false).allowed);
    const count = () => db.prepare("SELECT count(*) AS n FROM investigation_runs").get()?.n;
    assert.equal(count(),0);
    db.exec("BEGIN");
    assert.ok(investigateQuota(sql,input,initial,true).allowed);
    assert.equal(count(),1);
    db.exec("ROLLBACK");
    assert.equal(count(),0);
    for (let i=0;i<clientDay;i++) {
      const t = initial+i*interval;
      assert.ok(investigateQuota(sql,input,t,true).allowed);
      assert.deepEqual(investigateQuota(sql,input,t+1,false),{allowed:false,retryAfterSeconds:i===clientDay-1 ?
        86400-(clientDay-1)*clientMinutes*60 : clientMinutes*60});
      assert.equal(investigateQuota(sql,input,t+10,true).allowed,false);
    }
    assert.equal(count(),clientDay);
    const now=initial+clientDay*interval;
    for(let i=clientDay;i<worldDay;i++){
      const clientHash=i.toString(16).padStart(64,"0");
      assert.ok(investigateQuota(sql,{...input,clientHash},now,true).allowed);
    }
    const out = {...input,clientHash:"f".repeat(64)};
    assert.equal(count(),worldDay);
    assert.deepEqual(investigateQuota(sql,out,initial+86_399_999,true),{allowed:false,retryAfterSeconds:1});
    assert.ok(investigateQuota(sql,out,initial+86_400_000,true).allowed);
    assert.equal(count(),worldDay);
    assert.deepEqual(db.prepare("PRAGMA table_info(investigation_runs)").all().map(c=>c.name),["client_hash","charged_at"]);
    assert.throws(()=>investigateQuota(sql,{...input,cost:1},now,true));
  });
});

test("an ordinary scan and an investigation cannot overspend their shared client quota", () => {
  withDatabase((db,sql)=>{
    const input: PublicScanRateLimitCharge = {scope:"public",clientHash:CLIENT_HASH,cost:3,perMinute:5,perDay:120};
    const now=1_800_000_000_000;
    assert.ok(chargePublicScanRateLimit(sql,input,now).allowed);
    assert.equal(investigateQuota(sql,input,now,true).allowed,false);
    assert.equal(db.prepare("SELECT count(*) AS n FROM investigation_runs").get()?.n,0);
    assert.ok(investigateQuota(sql,input,now+60_000,true).allowed);
    assert.equal(peekPublicScanRateLimit(sql,input,now+60_000).allowed,false);
  });
});

test("invalid preflight identities and clocks cannot initialize storage", async () => {
  await withDatabase(async (_database, sql) => {
    const store = preflightStore(sql);
    let writes = 0;
    store.transactionSync = () => { writes++; throw Error("unexpected storage access"); };
    for (const clientHash of [CLIENT_HASH.toUpperCase(), [CLIENT_HASH] as unknown as string, "", "bad"]) {
      await assert.rejects(checkPublicIngress(store, { clientHash, quota: null }), /Invalid .*client hash/);
    }
    await assert.rejects(checkPublicIngress(store, { clientHash: CLIENT_HASH, quota: null }, () => -1), /Invalid .*timestamp/);
    assert.equal(writes, 0);
  });
});

test("a busy investigation reverses only its own shared tokens and only once, even when a retry has the same timestamp", () => {
  for (const input of [
    { scope: "public", clientHash: CLIENT_HASH, cost: 3, perMinute: 6, perDay: 120 },
    { scope: "authenticated", clientHash: CLIENT_HASH, cost: 3, perMinute: 20, perDay: null }
  ] as const) withDatabase((db, sql) => {
    const now = 1_800_000_000_000;
    const ledger = () => input.scope === "public"
      ? db.prepare("SELECT used FROM public_scan_rate_limits ORDER BY bucket").all().map(r => r.used)
      : db.prepare("SELECT cost FROM authenticated_scan_rate_limits ORDER BY id").all().map(r => r.cost);
    assert.ok(chargePublicScanRateLimit(sql, input, now).allowed);
    const before = ledger();
    const { charge } = investigateQuota(sql, input, now, true);
    assert.ok(charge);
    const after = ledger();
    assert.deepEqual(after, input.scope === "public" ? [6, 6, 6, 6] : [3, 3]);
    assert.equal(undoBusyInvestigation(sql, { ...charge, input: { ...input, clientHash: "f".repeat(64) } }, now), false);
    assert.equal(undoBusyInvestigation(sql, { ...charge, chargedAt: now - 1 }, now), false);
    assert.equal(undoBusyInvestigation(sql, charge, now - 1), false);
    assert.equal(undoBusyInvestigation(sql, charge, now + 86_400_000), false);
    assert.deepEqual(ledger(), after);
    db.exec("BEGIN");
    assert.ok(undoBusyInvestigation(sql, charge, now));
    assert.deepEqual(ledger(), before);
    db.exec("ROLLBACK");
    assert.deepEqual(ledger(), after);
    assert.ok(undoBusyInvestigation(sql, charge, now));
    assert.deepEqual(ledger(), before);
    assert.equal(undoBusyInvestigation(sql, charge, now), false);
    const replacement = investigateQuota(sql, input, now, true);
    assert.ok(replacement.allowed);
    assert.equal(undoBusyInvestigation(sql, charge, now), false);
    assert.deepEqual(ledger(), after);
    assert.equal(investigateQuota(sql, input, now, false).allowed, false);
  });
});

test("a busy investigation crossing a minute or day boundary cannot credit a later window", () => {
  for (const boundary of [86_400_000, 86_460_000]) withDatabase((db, sql) => {
    const input = { scope: "public", clientHash: CLIENT_HASH, cost: 3, perMinute: 6, perDay: 120 } as const;
    const { charge } = investigateQuota(sql, input, boundary - 1, true);
    assert.ok(charge);
    assert.ok(chargePublicScanRateLimit(sql, { ...input, cost: 1 }, boundary).allowed);
    assert.ok(undoBusyInvestigation(sql, charge, boundary + 1));
    assert.deepEqual(db.prepare("SELECT used FROM public_scan_rate_limits").all().map(row => row.used), [1, 1, 1, 1]);
    assert.ok(investigateQuota(sql, input, boundary + 1, false).allowed);
  });
});

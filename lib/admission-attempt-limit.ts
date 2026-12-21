import { decodePathSegment } from "./edge-path-segment";
import { INVESTIGATION_PATH } from "./v3/online/protocol";
import { edgeClientIdentity } from "./client-identity";
import { scanCorsHeaders } from "./cors";
import type { DurableScanJobStoreSql } from "./durable-scan-job-store";
import { publicErrorBody } from "./public-errors";
import type { PublicScanRateLimitResult } from "./public-scan-rate-limit-store";
import { sha256Hex } from "./sha256";

// Per-client rolling ceiling applied BEFORE body parsing, capability lookup
// and Siteverify. Unlike the old global 100-attempt bucket, one group of
// abusive IPs can never deny service to unrelated legitimate visitors; SQLite
// storage stays strictly bounded by per-call expiry pruning plus oldest-row
// LRU eviction at ADMISSION_ATTEMPT_MAX_STORED_ROWS.
export const ADMISSION_ATTEMPT_WINDOW_MS = 10_000;
export const ADMISSION_ATTEMPT_CLIENT_LIMIT = 10;
export const ADMISSION_ATTEMPT_MAX_STORED_ROWS = 5_000;
const ADMISSION_ATTEMPT_PRUNE_BATCH = 200;

const initializedSqlStores = new WeakSet<object>();
const pendingAdmissionSchemaMarks = new WeakSet<object>();
const ADMISSION_SCHEMA_OBJECTS = ["admission_attempts", "admission_attempts_time", "admission_attempts_client_time"] as const;

function ensureAdmissionSchema(sql: DurableScanJobStoreSql): void {
  if (initializedSqlStores.has(sql)) return;
  sql.exec(`CREATE TABLE IF NOT EXISTS admission_attempts (
    id INTEGER PRIMARY KEY,
    client_hash TEXT NOT NULL CHECK(length(client_hash) = 64),
    charged_at INTEGER NOT NULL
  )`);
  sql.exec("CREATE INDEX IF NOT EXISTS admission_attempts_time ON admission_attempts(charged_at, id)");
  sql.exec(
    "CREATE INDEX IF NOT EXISTS admission_attempts_client_time ON admission_attempts(client_hash, charged_at, id)"
  );
  markAdmissionSchemaOnceCommitted(sql);
}

/**
 * Remember the schema only once it is durable. The creates above run inside
 * the caller's transactionSync, and a transaction that fails after them rolls
 * the table back. A mark set inside that transaction outlived the rollback,
 * and every later charge then failed on the missing table.
 *
 * transactionSync is synchronous, so by the next microtask it has committed or
 * rolled back. The mark is set then, and only when the table and both its
 * indexes exist. Unmarked is always safe: the next charge runs the creates again.
 */
function markAdmissionSchemaOnceCommitted(sql: DurableScanJobStoreSql): void {
  if (pendingAdmissionSchemaMarks.has(sql)) return;
  pendingAdmissionSchemaMarks.add(sql);
  queueMicrotask(() => {
    pendingAdmissionSchemaMarks.delete(sql);
    try {
      const present = sql
        .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE name IN (?, ?, ?)", ...ADMISSION_SCHEMA_OBJECTS)
        .toArray();
      if (ADMISSION_SCHEMA_OBJECTS.every((name) => present.some((row) => row.name === name))) {
        initializedSqlStores.add(sql);
      }
    } catch {
      // Leave it unmarked; the next charge runs the creates again.
    }
  });
}

/** Called only inside the owning Durable Object's transactionSync. */
export function chargeAdmissionAttempt(
  sql: DurableScanJobStoreSql,
  clientHash: string,
  now: number
): PublicScanRateLimitResult {
  if (!/^[0-9a-f]{64}$/.test(clientHash) || !Number.isSafeInteger(now) || now < 0) {
    throw new Error("Invalid admission-attempt charge.");
  }
  ensureAdmissionSchema(sql);
  const cutoff = now - ADMISSION_ATTEMPT_WINDOW_MS;
  sql.exec(
    `DELETE FROM admission_attempts WHERE id IN (
      SELECT id FROM admission_attempts WHERE charged_at <= ?
      ORDER BY charged_at, id LIMIT ${ADMISSION_ATTEMPT_PRUNE_BATCH}
    )`,
    cutoff
  );
  const clientRows = sql
    .exec<{ charged_at: number }>(
      `SELECT charged_at FROM admission_attempts
       WHERE client_hash = ? AND charged_at > ?
       ORDER BY charged_at ASC, id ASC LIMIT ${ADMISSION_ATTEMPT_CLIENT_LIMIT + 1}`,
      clientHash,
      cutoff
    )
    .toArray();
  if (clientRows.length >= ADMISSION_ATTEMPT_CLIENT_LIMIT) {
    const oldest = clientRows[clientRows.length - ADMISSION_ATTEMPT_CLIENT_LIMIT];
    const waitMs = oldest.charged_at + ADMISSION_ATTEMPT_WINDOW_MS - now;
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(waitMs / 1_000)) };
  }
  sql.exec("INSERT INTO admission_attempts (client_hash, charged_at) VALUES (?, ?)", clientHash, now);
  const totalRow = sql
    .exec<{ count: number }>("SELECT COUNT(*) AS count FROM admission_attempts")
    .toArray()[0];
  const overflow = (totalRow?.count ?? 0) - ADMISSION_ATTEMPT_MAX_STORED_ROWS;
  if (overflow > 0) {
    // Evict expired rows first; if still over cap, evict single-shot noise rows
    // before active high-rate client buckets so an IPv6 rotating flood cannot
    // reset a throttled client's rolling window.
    sql.exec("DELETE FROM admission_attempts WHERE charged_at <= ?", cutoff);
    const remainingRow = sql
      .exec<{ count: number }>("SELECT COUNT(*) AS count FROM admission_attempts")
      .toArray()[0];
    const stillOver = (remainingRow?.count ?? 0) - ADMISSION_ATTEMPT_MAX_STORED_ROWS;
    if (stillOver > 0) {
      sql.exec(
        `DELETE FROM admission_attempts WHERE id IN (
          SELECT a.id FROM admission_attempts a
          ORDER BY (
            SELECT COUNT(*) FROM admission_attempts b
            WHERE b.client_hash = a.client_hash AND b.charged_at > ?
          ) ASC, a.charged_at ASC, a.id ASC
          LIMIT ?
        )`,
        cutoff,
        stillOver
      );
    }
  }
  return { allowed: true };
}

export function decodeCanonicalPath(pathname: string): string | null {
  const parts = pathname.split("/");
  const decoded: string[] = [];
  for (const part of parts) {
    const segment = decodePathSegment(part);
    if (segment === null) return null;
    decoded.push(segment);
  }
  const joined = decoded.join("/");
  return joined.length > 1 ? joined.replace(/\/+$/, "") || "/" : joined;
}

export function isAdmissionAttempt(method: string, pathname: string): boolean {
  const canonical = decodeCanonicalPath(pathname);
  if (canonical === null) return method === "POST" || method === "GET";
  return (
    (method === "POST" && (canonical === "/api/scan" || canonical === "/api/v3/scan" || canonical === INVESTIGATION_PATH)) ||
    (method === "GET" && canonical === "/api/scan/admission")
  );
}

/** Returns a refusal before the caller reads any body or starts expensive work. */
export async function enforceAdmissionAttemptLimit(
  request: Request,
  allowedOrigin: string | undefined,
  charge: (clientHash: string) => Promise<PublicScanRateLimitResult>
): Promise<Response | null> {
  let decision: PublicScanRateLimitResult;
  try {
    // The shared edge identity: Cloudflare's client address only, an IPv6
    // client keyed on its /64, and never a caller-controlled
    // X-Forwarded-For/X-Real-IP as an alternate quota identity.
    const clientHash = await sha256Hex(edgeClientIdentity(request.headers));
    decision = await charge(clientHash);
  } catch {
    return refusal(request, allowedOrigin, 503, "Scan admission is temporarily unavailable.", 5);
  }
  if (decision.allowed) return null;
  // The per-client bucket refuses here. The declared cause names the quota
  // and its wait, not the attempts that filled the window. Only the scan
  // submission declares it: the GET recovery lookup is not a scan being held
  // back, matching the uncaused recovery refusal in the Worker.
  return refusal(
    request,
    allowedOrigin,
    429,
    "Too many scan admission requests. Try again shortly.",
    decision.retryAfterSeconds,
    request.method === "POST" ? "request-limit" : undefined
  );
}

function refusal(
  request: Request,
  allowedOrigin: string | undefined,
  status: 429 | 503,
  error: string,
  retryAfter: number,
  cause?: "request-limit"
): Response {
  const retryAfterSeconds = Math.max(1, Math.ceil(retryAfter));
  return new Response(JSON.stringify(publicErrorBody({
    message: error,
    status,
    ...(cause === undefined ? {} : { cause, retryAfterSeconds })
  })), {
    status,
    headers: {
      ...scanCorsHeaders(request.headers.get("origin"), allowedOrigin),
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "retry-after": String(retryAfterSeconds),
      "x-content-type-options": "nosniff"
    }
  });
}

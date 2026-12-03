import { edgeClientIdentity } from "./client-identity";
import { scanCorsHeaders } from "./cors";
import type { DurableScanJobStoreSql } from "./durable-scan-job-store";
import { publicErrorBody } from "./public-errors";
import type { PublicScanRateLimitResult } from "./public-scan-rate-limit-store";
import { sha256Hex } from "./sha256";

// Per-client and global rolling ceilings applied BEFORE body parsing,
// capability lookup, and Siteverify. Both admission routes share this window;
// the singleton Durable Object is the authority rather than a WAF counter.
// Tradeoff: the global 100-attempt ceiling bounds distributed flood work and
// keeps SQLite storage bounded, at the cost that many addresses acting
// together can exhaust the shared ceiling for up to one 10-second window.
export const ADMISSION_ATTEMPT_WINDOW_MS = 10_000;
export const ADMISSION_ATTEMPT_CLIENT_LIMIT = 10;
export const ADMISSION_ATTEMPT_GLOBAL_LIMIT = 100;
export const ADMISSION_ATTEMPT_MAX_STORED_ROWS = 5_000;
const ADMISSION_ATTEMPT_PRUNE_BATCH = 200;

const initializedSqlStores = new WeakSet<object>();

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
  initializedSqlStores.add(sql);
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
  const liveRows = sql
    .exec<{ client_hash: string; charged_at: number }>(
      `SELECT client_hash, charged_at FROM admission_attempts
       WHERE charged_at > ?
       ORDER BY charged_at ASC, id ASC LIMIT ${ADMISSION_ATTEMPT_GLOBAL_LIMIT + 1}`,
      cutoff
    )
    .toArray();
  const clientRows = liveRows.filter((row) => row.client_hash === clientHash);
  const waits: number[] = [];
  for (const [events, limit] of [
    [liveRows, ADMISSION_ATTEMPT_GLOBAL_LIMIT],
    [clientRows, ADMISSION_ATTEMPT_CLIENT_LIMIT]
  ] as const) {
    if (events.length >= limit) {
      waits.push(events[events.length - limit].charged_at + ADMISSION_ATTEMPT_WINDOW_MS - now);
    }
  }
  if (waits.length > 0) {
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(Math.max(...waits) / 1_000)) };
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

function decodeCanonicalPath(pathname: string): string | null {
  const parts = pathname.split("/");
  const decoded: string[] = [];
  for (const part of parts) {
    try {
      decoded.push(decodeURIComponent(part));
    } catch {
      return null;
    }
  }
  return decoded.join("/");
}

export function isAdmissionAttempt(method: string, pathname: string): boolean {
  const canonical = decodeCanonicalPath(pathname);
  if (canonical === null) return method === "POST" || method === "GET";
  return (
    (method === "POST" && (canonical === "/api/scan" || canonical === "/api/v3/scan")) ||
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
  // Both the per-client and the global bucket refuse here, so the declared
  // cause makes no claim about whose attempts filled the window. Only the scan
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

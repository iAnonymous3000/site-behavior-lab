import type { DurableScanJobStoreSql } from "../../durable-scan-job-store";
import {
  assertPublicScanRateLimitCharge, chargePublicScanRateLimit, peekPublicScanRateLimit,
  type PublicScanRateLimitCharge, type PublicScanRateLimitResult
} from "../../public-scan-rate-limit-store";
import { INVESTIGATION_COST, INVESTIGATION_LIMITS } from "./protocol";

const day = 86_400_000;

/** One transaction in the existing singleton. Only admitted work creates a
 * bounded row. No domain, URL, request ID, report or challenge is stored. */
export function investigateQuota(sql: DurableScanJobStoreSql, input: PublicScanRateLimitCharge,
  now: number, consume: boolean): PublicScanRateLimitResult {
  assertPublicScanRateLimitCharge(input);
  if (input.cost !== INVESTIGATION_COST || !Number.isSafeInteger(now)) throw new Error("Invalid investigation charge.");
  sql.exec("CREATE TABLE IF NOT EXISTS investigation_runs (client_hash TEXT NOT NULL, charged_at INTEGER NOT NULL)");
  sql.exec("DELETE FROM investigation_runs WHERE charged_at <= ?", now - day);
  const rows = sql.exec<{ client_hash: string; charged_at: number }>(
    "SELECT client_hash, charged_at FROM investigation_runs ORDER BY charged_at ASC"
  ).toArray();
  const own = rows.filter(row => row.client_hash === input.clientHash);
  const { worldDay, clientDay, clientMinutes } = INVESTIGATION_LIMITS;
  const until = Math.max(
    rows.length >= worldDay ? rows[rows.length - worldDay].charged_at + day : 0,
    own.length >= clientDay ? own[own.length - clientDay].charged_at + day : 0,
    own.length ? own[own.length - 1].charged_at + clientMinutes * 60_000 : 0
  );
  if (until > now) return { allowed: false, retryAfterSeconds: Math.ceil((until - now) / 1000) };
  const decision = (consume ? chargePublicScanRateLimit : peekPublicScanRateLimit)(sql, input, now);
  if (consume && decision.allowed) {
    sql.exec("INSERT INTO investigation_runs (client_hash, charged_at) VALUES (?, ?)", input.clientHash, now);
  }
  return decision;
}

import type { DurableScanJobStoreSql } from "../../durable-scan-job-store";
import {
  assertPublicScanRateLimitCharge, chargePublicScanRateLimit, peekPublicScanRateLimit, undoRefusedInvestigationCost,
  type PublicScanRateLimitCharge, type PublicScanRateLimitResult
} from "../../public-scan-rate-limit-store";
import { FORWARD_MS, INVESTIGATION_COST, INVESTIGATION_LIMITS } from "./protocol";

const day = 86_400_000;

export type InvestigationCharge = { input: PublicScanRateLimitCharge; chargedAt: number; row: number };
type InvestigationQuotaResult = PublicScanRateLimitResult & { charge?: InvestigationCharge };

/** One transaction in the existing singleton. Only admitted work creates a
 * bounded row. No domain, URL, request ID, report or challenge is stored. */
export function investigateQuota(sql: DurableScanJobStoreSql, input: PublicScanRateLimitCharge,
  now: number, consume: boolean): InvestigationQuotaResult {
  assertPublicScanRateLimitCharge(input);
  if (input.cost !== INVESTIGATION_COST || !Number.isSafeInteger(now) || now < 0) throw new Error("Invalid investigation charge.");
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
    // Explicit SQLite rowid prevents an old refusal from cancelling a
    // replacement admission in the same millisecond. It stays inside the
    // Worker and has no relationship to a visitor's request ID.
    const row = Number.parseInt(crypto.randomUUID().slice(0, 13).replace("-", ""), 16);
    sql.exec("INSERT INTO investigation_runs (rowid, client_hash, charged_at) VALUES (?, ?, ?)", row, input.clientHash, now);
    return { allowed: true, charge: { input, chargedAt: now, row } };
  }
  return decision;
}

/** Called only on the private slot refusal signal. Same singleton transaction
 * as the admission check. Keep the separate abuse-attempt charge intact. */
export function undoBusyInvestigation(sql: DurableScanJobStoreSql, charge: InvestigationCharge, now: number): boolean {
  const { input, chargedAt, row } = charge;
  assertPublicScanRateLimitCharge(input);
  if (input.cost !== INVESTIGATION_COST || !Number.isSafeInteger(row) || !Number.isSafeInteger(chargedAt) ||
      !Number.isSafeInteger(now) || chargedAt < 0 || now < chargedAt || now - chargedAt > FORWARD_MS) return false;
  const retained = sql.exec(
    "SELECT rowid FROM investigation_runs WHERE rowid = ? AND client_hash = ? AND charged_at = ?",
    row, input.clientHash, chargedAt
  ).toArray();
  if (retained.length !== 1) return false;
  sql.exec("DELETE FROM investigation_runs WHERE rowid = ?", row);
  undoRefusedInvestigationCost(sql, input, chargedAt);
  return true;
}

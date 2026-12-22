import { isRecord } from "../../guards";
import { parseStrictJson } from "../../strict-json";
import { parseReportExpiryMsV3 } from "../report-expiry";

export type ShareLeaseV3 = {
  expires: number;
  expiresAt: string;
  requiresIndex?: true;
  pending?: true;
  commit?: string;
};

/** A lease can authorize either recovery or cleanup. Neither may trust a
 * partial match. Pending writes can expire, but must never be served. */
export function parseShareLeaseV3(raw: string, reportId: string): ShareLeaseV3 | null {
  let lease: unknown;
  try {
    lease = parseStrictJson(raw);
  } catch {
    return null;
  }
  if (!isRecord(lease) || lease.reportId !== reportId || typeof lease.expiresAt !== "string") return null;
  const expires = parseReportExpiryMsV3(lease.expiresAt);
  if (!Number.isFinite(expires)) return null;
  const base = { expires, expiresAt: lease.expiresAt };
  const size = Object.keys(lease).length;
  // Original uncapped leases carried only an ID and deadline.
  if (size === 2) return base;
  if (lease.version !== 2) return null;
  if (lease.requiresIndex === true) {
    if (size === 4) return { ...base, requiresIndex: true };
    if (size === 5 && lease.pending === true) return { ...base, requiresIndex: true, pending: true };
  }
  if (size === 4 && typeof lease.commit === "string" && /^[a-f0-9]{64}$/.test(lease.commit)) {
    return { ...base, commit: lease.commit };
  }
  return null;
}

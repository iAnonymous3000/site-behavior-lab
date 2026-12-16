// Match the zoned, millisecond-precision timestamps understood by both
// JavaScript and SQLite. A local date or a relative expression such as
// "now" cannot establish a deadline across independent runtimes.
const REPORT_TIMESTAMP = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d{1,3})?(?:Z|[+-](?:0\d|1[0-4]):[0-5]\d)$/;

/** Invalid deadlines are neither permission to serve nor proof of expiry. */
export function parseReportExpiryMsV3(value: unknown): number {
  if (typeof value !== "string") return NaN;
  const match = REPORT_TIMESTAMP.exec(value);
  if (!match) return NaN;
  // Date.parse silently rolls impossible dates such as February 30 forward.
  const wallTime = new Date(match[1] + "Z");
  if (!Number.isFinite(wallTime.getTime()) || wallTime.toISOString().slice(0, 19) !== match[1]) return NaN;
  const instant = new Date(value);
  if (instant.getUTCFullYear() < 0 || instant.getUTCFullYear() > 9999) return NaN;
  return instant.getTime();
}

/** Validate before writing any part of a report, including its cleanup lease. */
export function canonicalReportExpiryV3(expiresAt?: string | null): string | null {
  if (expiresAt == null) return null;
  const ms = parseReportExpiryMsV3(expiresAt);
  if (!Number.isFinite(ms)) throw new Error("Invalid report expiry");
  return new Date(ms).toISOString();
}

export function isReportLiveV3(expiresAt: string | null, nowMs: number): boolean {
  return expiresAt === null || parseReportExpiryMsV3(expiresAt) > nowMs;
}

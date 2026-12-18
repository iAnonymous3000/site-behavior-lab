/** An operator can shorten the default lifetime. Existing shares keep their recorded deadline. */
export const DEFAULT_V3_REPORT_MAX_AGE_DAYS = 7;

export const V3_REPORT_RETENTION_MS = DEFAULT_V3_REPORT_MAX_AGE_DAYS * 86_400_000;

/** A new link must also work after losing its index. Honor both the
 * operator's save window and the fallback reader's limit from scan time. */
export function latestShareExpiryMsV3(scannedAtMs: number, issued: number, maxAgeDays: number): number {
  return Math.min(issued + maxAgeDays * 86_400_000, scannedAtMs + V3_REPORT_RETENTION_MS);
}

export type V3SharePolicy = Readonly<{
  maxAgeDays: number;
  maxCount: number | null;
}>;

/** Invalid settings disable new shares. Reading reports and retrying cleanup must still work. */
export function resolveV3SharePolicy(
  env: NodeJS.ProcessEnv,
  indexBackend: "sqlite" | "d1-http"
): V3SharePolicy | null {
  const days = env.SITE_BEHAVIOR_LAB_V3_REPORT_MAX_AGE_DAYS?.trim();
  const count = env.SITE_BEHAVIOR_LAB_V3_REPORT_MAX_COUNT?.trim();
  if (days && (!/^[1-9]\d*$/.test(days) || Number(days) > DEFAULT_V3_REPORT_MAX_AGE_DAYS)) return null;
  if (count && (!/^[1-9]\d*$/.test(count) || !Number.isSafeInteger(Number(count)))) return null;

  // All writers must see the same reservations. A container's local SQLite
  // file cannot count live shares saved by other writers to shared R2.
  const backend = env.SITE_BEHAVIOR_LAB_REPORT_STORE_BACKEND?.trim().toLowerCase();
  const sharedBlobs = backend === "r2" || (!backend && Boolean(env.SITE_BEHAVIOR_LAB_R2_ENDPOINT?.trim()));
  if (count && sharedBlobs && indexBackend !== "d1-http") return null;
  return { maxAgeDays: days ? Number(days) : DEFAULT_V3_REPORT_MAX_AGE_DAYS, maxCount: count ? Number(count) : null };
}

export class V3ShareCapacityError extends Error {
  constructor() {
    super("The scanner has reached its saved report limit. Try again after a share expires.");
  }
}

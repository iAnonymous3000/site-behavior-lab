/** Public v3 shares have a separate store and retention policy from legacy reports. */
export function productionV3StoreReady(health) {
  const store = health?.checks?.v3ReportStore;
  return health?.capabilities?.savedReports === true &&
    store?.healthy === true && store.schemaReady === true &&
    store.blobBackend === "r2" &&
    (store.indexBackend === "sqlite" || store.indexBackend === "d1-http") &&
    store.maxAgeDays === 7 && store.maxCount === null;
}

/** Compute from the observed time as well as checking what the origin reported.
 * The daily boundary can move while health is in transit. */
export function preloadWindow(health, now) {
  const p = health?.checks?.chromiumPreload;
  const measured = Date.parse(health?.timestamp);
  const cutoff = Date.parse(p?.estimatedCutoff);
  const day = 86_400_000;
  if (!p || typeof p.version !== "string" || !/^\d+(?:\.\d+){3}$/.test(p.version) ||
      !Number.isFinite(cutoff) || !Number.isFinite(measured) || !Number.isFinite(now) ||
      !Number.isSafeInteger(p.estimatedDaysRemaining) ||
      Math.abs(p.estimatedDaysRemaining - Math.floor((cutoff - measured) / day)) > 1) return null;
  const days = Math.floor((cutoff - now) / day);
  return { version: p.version, days, level: days <= 3 ? "critical" : days <= 14 ? "warning" : "ok" };
}

/** Public v3 shares have a separate store and retention policy from legacy reports. */
export function productionV3StoreReady(health) {
  const store = health?.checks?.v3ReportStore;
  return health?.capabilities?.savedReports === true &&
    store?.healthy === true && store.schemaReady === true &&
    store.blobBackend === "r2" &&
    (store.indexBackend === "sqlite" || store.indexBackend === "d1-http") &&
    store.maxAgeDays === 7 && store.maxCount === null;
}

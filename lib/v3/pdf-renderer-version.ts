/**
 * The v3 PDF renderer cache version constant, alone in a module with no imports
 * so both `lib/v3/storage/blob-store.ts` and `scripts/smoke-docker.mjs` share
 * one source of truth without pulling runtime dependencies into smoke scripts.
 */
export const PDF_RENDERER_VERSION_V3 = "v34";

/**
 * Every renderer version a cached v3 PDF has ever been stored under, oldest
 * first, ending with `PDF_RENDERER_VERSION_V3`. The expiry prune deletes a
 * report's PDF under each of them (and under the unversioned legacy key), so a
 * PDF cached before a renderer step is not left behind. When the renderer
 * version moves, the new version is appended here; none is ever removed.
 */
export const PDF_RENDERER_VERSIONS_EVER_USED_V3: readonly string[] = ["v2", "v3", "v4", "v5", "v6", "v7", "v8", "v9", "v10", "v11", "v12", "v13", "v14", "v15", "v16", "v17", "v18", "v19", "v20", "v21", "v22", "v23", "v24", "v25", "v26", "v27", "v28", "v29", "v30", "v31", "v32", "v33", "v34"];

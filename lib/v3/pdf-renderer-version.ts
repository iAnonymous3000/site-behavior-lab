/**
 * The v3 PDF renderer cache version constant, alone in a module with no imports
 * so both `lib/v3/storage/blob-store.ts` and `scripts/smoke-docker.mjs` share
 * one source of truth without pulling runtime dependencies into smoke scripts.
 */
export const PDF_RENDERER_VERSION_V3 = "v3";

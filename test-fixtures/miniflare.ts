import { convertV4MiniflareOptions, Miniflare, type V4MiniflareOptions } from "miniflare";

/**
 * Use Wrangler's workerd version. Its supported converter builds the v5 workers
 * array from our single-Worker fixtures, including SQLite and service bindings.
 * Keep local tests offline even on the first run without cached CF metadata.
 */
export function startTestWorker(options: V4MiniflareOptions): Miniflare {
  return new Miniflare(convertV4MiniflareOptions({ cf: false, ...options }));
}

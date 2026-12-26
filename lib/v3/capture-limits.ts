/** CDP request-body limit and maximum retained POST or outgoing WebSocket payload. */
export const MAX_TRANSIENT_BODY_CHARS = 64_000;
/** Only for exact, literal synthetic input in a size-confirmed text upload. */
export const MAX_ACTIVE_TEXT_BYTES = 256 * 1024;

// Untrusted browser data. Never persist a prefix of an oversized identifier.
export const MAX_CAPTURE_URL_CHARS = 262_144;
export const MAX_STORAGE_KEY_CHARS = 4_096;

const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "TRACE", "CONNECT"]);

/** A custom method can be an arbitrary visitor identifier. */
export function publicRequestMethodV3(value: string): string {
  const method = value.length <= 7 ? value.toUpperCase() : "";
  return METHODS.has(method) ? method : "OTHER";
}

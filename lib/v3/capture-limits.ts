/** CDP request-body limit and maximum retained POST or outgoing WebSocket payload. */
export const MAX_TRANSIENT_BODY_CHARS = 64_000;
/** Only for exact, literal synthetic input in a size-confirmed text upload. */
export const MAX_ACTIVE_TEXT_BYTES = 256 * 1024;

// Untrusted browser data. Never persist a prefix of an oversized identifier.
export const MAX_CAPTURE_URL_CHARS = 262_144;
export const MAX_STORAGE_KEY_CHARS = 4_096;

export { publicRequestMethodV3 } from "./schema";

/** Examine the original names before case folding can merge duplicates.
 * This one fact is useful only with an unambiguous, answered request. */
export function zeroContentLengthV3(headers: unknown) {
  if (!headers || typeof headers !== "object" || Array.isArray(headers)) return false;
  const lengths = Object.entries(headers).filter(([k]) => k.toLowerCase() === "content-length");
  return lengths.length === 1 && lengths[0][1] === "0" &&
    !Object.keys(headers).some(k => /^(?:transfer-encoding|content-encoding|content-range)$/i.test(k));
}

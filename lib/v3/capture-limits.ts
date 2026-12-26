/** CDP request-body limit and maximum retained POST or outgoing WebSocket payload. */
export const MAX_TRANSIENT_BODY_CHARS = 64_000;
/** Only for exact, literal synthetic input in a size-confirmed text upload. */
export const MAX_ACTIVE_TEXT_BYTES = 512 * 1024;

// Untrusted browser data. Never persist a prefix of an oversized identifier.
export const MAX_CAPTURE_URL_CHARS = 262_144;
export const MAX_STORAGE_KEY_CHARS = 4_096;

export { publicRequestMethodV3 } from "./schema";

/** Read Chromium's outgoing length before normalization can merge
 * duplicates. Encoded or partial content cannot establish an empty body.
 * A positive length still needs separate type, budget and byte checks. */
export function requestBodyLengthV3(headers: unknown): number | undefined {
  if (!headers || typeof headers !== "object" || Array.isArray(headers)) return;
  let size: number | undefined;
  let type = false, encoding = false;
  for (const [key, value] of Object.entries(headers)) {
    switch (key.toLowerCase()) {
      case "content-length":
        if (size !== undefined || typeof value !== "string" || !/^(?:0|[1-9]\d{0,5})$/.test(value)) return;
        size = Number(value);
        break;
      case "content-type":
        if (type) return;
        type = true;
        break;
      case "content-encoding":
        if (encoding || typeof value !== "string" || !value.trim()) return;
        encoding = true;
        break;
      case "transfer-encoding":
      case "content-range":
        return;
    }
  }
  return size === 0 && encoding ? undefined : size;
}

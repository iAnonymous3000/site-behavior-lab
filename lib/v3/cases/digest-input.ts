/** Accept a plain SHA-256 value or 32 colon-separated bytes. Null is an
 * incomplete or malformed entry. Never compare a normalized prefix. */
export function digestInput(value: string): string | null {
  const text = value.trim().toLowerCase();
  if (!text || /^[0-9a-f]{64}$/.test(text)) return text;
  return /^(?:[0-9a-f]{2}:){31}[0-9a-f]{2}$/.test(text) ? text.replaceAll(":", "") : null;
}
export const incompleteDigest = "Enter a complete SHA-256 digest.";

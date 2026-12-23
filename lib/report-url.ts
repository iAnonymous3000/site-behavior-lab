export function safeParseUrl(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

const PUBLIC_REDACTION_MARKER =
  /(?:\{(?:seg|n|label|invalid-url|invalid-host)\}|\[redacted(?::(?:uuid-like|numeric|hex-like|long-token))?\])/i;

/** Check the wire spelling and one decoded layer. Query markers can be
 * percent-encoded by URLSearchParams. */
export function containsRedactionMarker(value: string): boolean {
  let decoded = value;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    // The URL parser below owns malformed-input rejection.
  }
  return PUBLIC_REDACTION_MARKER.test(value) || PUBLIC_REDACTION_MARKER.test(decoded);
}

/** Never turn redacted route shapes into outbound links. */
export function safeNavigableHttpUrl(value: string): string | null {
  if (containsRedactionMarker(value)) return null;

  const parsed = safeParseUrl(value);
  return parsed && (parsed.protocol === "http:" || parsed.protocol === "https:") ? parsed.toString() : null;
}

/**
 * Legacy immediate-result and prefill grammar. A published address was a
 * generalized origin and path without a query. A match never authorizes
 * a visit. The live scanner no longer offers inspection visits.
 */
export const INSPECTED_ADDRESS_MAX_CHARS = 512;

// One host label as the redaction pass publishes it: the generalized-label
// marker or a lowercase label (WHATWG URL parsing lowercases and punycodes).
const HOST_LABEL = String.raw`(?:\{label\}|[a-z0-9_-]{1,63})`;
// One path segment as published: a generalized-segment marker, the numeric
// marker, or a reviewed route literal (every literal is lowercase letters,
// digits and dashes).
const PATH_SEGMENT = String.raw`(?:\{seg\}|\{n\}|[a-z0-9-]+)`;
const PUBLISHED_ADDRESS = new RegExp(
  String.raw`^https?:\/\/(${HOST_LABEL}(?:\.${HOST_LABEL})+)(?:\/|(?:\/${PATH_SEGMENT}){1,6})$`
);

// The redaction pass never publishes an IP literal; bracketed IPv6 already
// fails the label grammar.
const IPV4_HOST = /^\d+\.\d+\.\d+\.\d+$/;

/**
 * Whether a value has the syntactic shape of a published address with no
 * query: http or https, a host of at least two published labels and at most
 * 253 characters that is not an IP literal, no port, no credentials, and a
 * path of at most six published segments with no trailing slash, as the
 * redaction pass writes one. Syntactic only, so it runs the same in every
 * browser and in Node.
 */
export function isPublishedAddressShape(value: string): boolean {
  if (value.length > INSPECTED_ADDRESS_MAX_CHARS) return false;
  const match = PUBLISHED_ADDRESS.exec(value);
  return match !== null && match[1].length <= 253 && !IPV4_HOST.test(match[1]);
}

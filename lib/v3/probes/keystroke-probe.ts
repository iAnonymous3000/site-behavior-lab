/**
 * Expanded active keystroke / input-exfiltration probe for Site Behavior Lab v3.
 *
 * Upgrades over v1/v2:
 *  - Types synthetic canary into main document, accessible iframes, AND open
 *    Shadow DOM form fields (never submitting forms).
 *  - Decompresses gzip / deflate / brotli POST bodies (capped at 1 MiB) before
 *    matching sentinel encodings.
 *  - Inspects each WebSocket opening URL separately from outgoing frames.
 *  - Catches CNAME-cloaked first-party collectors (`cloakTargetByHost`), not
 *    only raw third-party hosts!
 */

import { createHash, randomBytes } from "node:crypto";
import { brotliDecompressSync, gunzipSync, inflateRawSync, inflateSync } from "node:zlib";
import { partyKey } from "../../domain-utils";
import { multipartBoundary, parseMultipartFormData } from "../../multipart-form-data";
import { parseStrictJson } from "../../strict-json";
import { MAX_ACTIVE_TEXT_BYTES, MAX_TRANSIENT_BODY_CHARS } from "../capture-limits";
import type { InputDiscoveryLimitV3, KeystrokeLeakV3, KeystrokeMatchV3, KeystrokeTransportV3, ScanPhaseName } from "../schema";

export const MAX_DECOMPRESSED_BODY_BYTES = 1024 * 1024;
export const MAX_INSPECTED_CHARS = 128_000;
export const MAX_TYPING_FIELD_CHECKS_V3 = 16_384;

export type SentinelEncodingV3 = {
  encoding: string;
  value: string;
  caseSensitive: boolean;
};

export type KeystrokePayloadCandidateV3 = {
  domain: string;
  registrableDomain: string;
  thirdParty: boolean;
  url: string;
  body?: string | Buffer | null;
  /** Chromium announced a request or socket without confirming dispatch. */
  dispatchUnconfirmed?: boolean;
  incompleteBody?: boolean;
  /** Known generated literals only. Never a slice of the request. */
  largeTextMatches?: readonly string[];
  contentType?: string | null;
  contentEncoding?: string | null;
  resourceType?: string;
  isWebSocketHandshake?: boolean;
  isWebSocketFrame?: boolean;
  isCdpBinaryFrame?: boolean;
  phase: ScanPhaseName;
};

export function createKeystrokeCanaryV3(randomHex = randomBytes(8).toString("hex")): string {
  return `sblcanary${randomHex}`;
}

export function buildSentinelEncodingsV3(canary: string): SentinelEncodingV3[] {
  const candidates: Array<{ suffix: string; value: string }> = [
    { suffix: "", value: canary },
    { suffix: "-email", value: `${canary}@example.invalid` }
  ];
  const raw: SentinelEncodingV3[] = [];
  const seenValues = new Set<string>();

  for (const { suffix, value } of candidates) {
    const buf = Buffer.from(value, "utf8");
    const base64 = buf.toString("base64").replace(/=+$/, "");
    const base64Encoded = encodeURIComponent(base64);
    const base64url = buf.toString("base64url");
    const urlEncoded = encodeURIComponent(value);
    const variants: SentinelEncodingV3[] = [
      { encoding: `plain${suffix}`, value, caseSensitive: false },
      ...(urlEncoded !== value ? [{ encoding: `url-encoded${suffix}`, value: urlEncoded, caseSensitive: false }] : []),
      { encoding: `hex${suffix}`, value: buf.toString("hex"), caseSensitive: false },
      { encoding: `base64${suffix}`, value: base64, caseSensitive: true },
      ...(base64Encoded !== base64 ? [{ encoding: `base64-url${suffix}`, value: base64Encoded, caseSensitive: true }] : []),
      ...(base64url !== base64 ? [{ encoding: `base64url${suffix}`, value: base64url, caseSensitive: true }] : []),
      { encoding: `md5${suffix}`, value: createHash("md5").update(value).digest("hex"), caseSensitive: false },
      { encoding: `sha1${suffix}`, value: createHash("sha1").update(value).digest("hex"), caseSensitive: false },
      { encoding: `sha256${suffix}`, value: createHash("sha256").update(value).digest("hex"), caseSensitive: false }
    ];
    for (const item of variants) {
      if (item.value.length >= 8 && !seenValues.has(item.value)) {
        seenValues.add(item.value);
        raw.push(item);
      }
    }
  }
  return raw;
}

/**
 * Safely decompress gzip/deflate/brotli buffers with a strict 1 MiB output cap
 * to prevent decompression bombs from untrusted pages.
 */
export function tryDecompressBodyV3(
  body: string | Buffer | null | undefined,
  contentEncoding?: string | null
): { text: string | null; wasCompressed: boolean; incomplete?: boolean } {
  if (!body) return { text: null, wasCompressed: false };
  const enc = (contentEncoding ?? "").trim().toLowerCase();
  const isBuf = Buffer.isBuffer(body);
  const rawBuf = isBuf ? body : Buffer.from(body, "latin1");

  // An eligible binary send may contain arbitrary compression without a
  // Content-Encoding. Never treat unreadable bytes as a complete negative.
  const opaque = (text: string) => /[\u0000-\u0008\u000b\u000e-\u001f\ufffd]/.test(text);
  const decoded = (out: Buffer) => {
    const text = out.toString("utf8");
    return { text: text.slice(0, MAX_INSPECTED_CHARS), wasCompressed: true, incomplete: text.length > MAX_INSPECTED_CHARS || opaque(text) };
  };
  const looksGzip = rawBuf.length >= 2 && rawBuf[0] === 0x1f && rawBuf[1] === 0x8b;
  if (enc.includes("gzip") || looksGzip) {
    try {
      const out = gunzipSync(rawBuf, { maxOutputLength: MAX_DECOMPRESSED_BODY_BYTES });
      return decoded(out);
    } catch {
      // Fall through to plain text check
    }
  }
  if (enc.includes("br")) {
    try {
      const out = brotliDecompressSync(rawBuf, { maxOutputLength: MAX_DECOMPRESSED_BODY_BYTES });
      return decoded(out);
    } catch {
      // Fall through
    }
  }
  const looksZlib = rawBuf.length >= 2 && (rawBuf[0] & 15) === 8 &&
    (rawBuf[0] >> 4) <= 7 && (rawBuf.readUInt16BE(0) % 31) === 0;
  if (enc.includes("deflate") || looksZlib) {
    for (const fn of enc.includes("deflate") ? [inflateSync, inflateRawSync] : [inflateSync]) {
      try {
        const out = fn(rawBuf, { maxOutputLength: MAX_DECOMPRESSED_BODY_BYTES });
        return decoded(out);
      } catch {
        // Try next inflate variant
      }
    }
  }
  const plain = typeof body === "string" ? body : body.toString("utf8");
  // Preserve positive plain-text matches, including when decompression
  // failed. A failure or an unsupported encoding still leaves a gap.
  return {
    text: plain.slice(0, MAX_INSPECTED_CHARS),
    wasCompressed: false,
    incomplete: plain.length > MAX_INSPECTED_CHARS || looksGzip || looksZlib || opaque(plain) || (enc !== "" && enc !== "identity")
  };
}

const SEARCH_AUTOCOMPLETE_ENDPOINTS: readonly RegExp[] = [
  /^https:\/\/(?:clients\d+|suggestqueries)\.google\.com\/complete\/search\b/i,
  /^https:\/\/geocode\.arcgis\.com\/arcgis\/rest\/services\/.*\/(?:suggest|findAddressCandidates)\b/i,
  /^https:\/\/nominatim\.openstreetmap\.org\/search\b/i,
  /^https:\/\/api\.bing\.com\/osjson\.aspx\b/i,
  /^https:\/\/[a-z0-9-]+\.algolia(?:net)?\.(?:com|net)\/1\/indexes\b/i
];

function isKnownSearchAutocompleteUrl(url: string): boolean {
  return SEARCH_AUTOCOMPLETE_ENDPOINTS.some((re) => re.test(url));
}

function isSameFrameSite(candidateUrl: string, typedFrameOrigin: string): boolean {
  try {
    const target = new URL(candidateUrl);
    const source = new URL(typedFrameOrigin);
    const targetHost = target.hostname.toLowerCase();
    const sourceHost = source.hostname.toLowerCase();
    if (!targetHost || !sourceHost) return false;
    return partyKey(targetHost).toLowerCase() === partyKey(sourceHost).toLowerCase();
  } catch {
    return false;
  }
}

// Match only a generated ASCII canary. A literal search cannot see mixed
// percent escapes, or a value whose position in a base64 envelope shifts
// its three-byte alignment. Neither search unwraps nested encodings.
function encodedCanaryMatcher(encodings: readonly SentinelEncodingV3[]) {
  const canary = encodings.find((e) => e.encoding === "plain")?.value;
  if (!canary || !/^sblcanary[0-9a-f]{1,32}$/.test(canary)) return null;
  // Each alternative consumes one literal character or one complete escape.
  // Preserve the plain matcher's case folding without decoding the payload.
  const hex = (v: string) => "%" + v.charCodeAt(0).toString(16);
  const escaped = new RegExp(Array.from(canary, (c) =>
    "(?:" + [...new Set([c, hex(c), hex(c.toUpperCase())])].join("|") + ")"
  ).join(""), "i");

  // A SHA-256 digest is exactly 32 bytes. Compare complete canonical fields
  // against the same bytes as the existing hex checks, never substrings.
  const digests = new Map<string, string>();
  for (const { encoding, value } of encodings) {
    if (encoding !== "sha256" && encoding !== "sha256-email") continue;
    const suffix = encoding === "sha256-email" ? "-email" : "";
    const bytes = Buffer.from(value, "hex");
    const standard = bytes.toString("base64").slice(0, -1);
    const safe = bytes.toString("base64url");
    digests.set(standard, `sha256-base64${suffix}`);
    if (safe !== standard) digests.set(safe, `sha256-base64url${suffix}`);
  }

  // Some six-byte slice starting at offset 0, 1 or 2 is always aligned.
  // Only decode a matching envelope, then confirm every canary byte and
  // round-trip the encoding: Buffer.from alone tolerates malformed base64.
  const anchors = [0, 1, 2].map((i) => Buffer.from(canary.slice(i, i + 6)).toString("base64"));
  const digestTokens = [...digests.keys()];
  // The short prefix only triggers inspection. A gap needs a marker
  // specific to this random test value, including its shifted alignments.
  const specific = canary.length >= 23
    ? [0, 1, 2].map(i => Buffer.from(canary.slice(i, i + 21)).toString("base64"))
    : [];
  const containsEncodedMarker = (raw: string) => specific.some((token, shift) => {
    const prefix = (3 - shift) % 3;
    const width = Math.ceil((prefix + canary.length) * 8 / 6);
    for (let i = raw.indexOf(token); i >= 0; i = raw.indexOf(token, i + token.length)) {
      const start = i - (shift ? 4 : 0);
      if (start < 0 || start + width > raw.length) continue;
      const segment = raw.slice(start, start + width);
      if (/^[a-z0-9+/_-]+$/i.test(segment) &&
          Buffer.from(segment, "base64").subarray(prefix).equals(Buffer.from(canary))) return true;
    }
    return false;
  });
  const hasAnchor = (raw: string) =>
    anchors.some(anchor => raw.includes(anchor)) || digestTokens.some(token => raw.includes(token));
  const envelope = (raw: string): string | null => {
    // Standard and URL-safe encoders can omit the single padding byte.
    if (raw.length === 43 || (raw.length === 44 && raw.endsWith("="))) {
      const label = digests.get(raw.slice(0, 43));
      if (label) return label;
    }
    if (!anchors.some(anchor => raw.includes(anchor))) return null;
    if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(raw)) return null;
    const bytes = Buffer.from(raw, "base64");
    if (!bytes.includes(canary)) return null;
    const standard = bytes.toString("base64");
    const unpadded = standard.replace(/=+$/, "");
    if (raw === standard || raw === unpadded) {
      return encodings.find(e => e.encoding.startsWith("base64") && e.value === unpadded)?.encoding ?? "base64";
    }
    const safe = standard.replaceAll("+", "-").replaceAll("/", "_");
    return raw === safe || raw === safe.replace(/=+$/, "") ? "base64url" : null;
  };
  return { escaped, envelope, hasAnchor, containsEncodedMarker };
}

// Split the bounded capture before decoding. An escaped '&' or '=' is data,
// never a new field. Inspect values one at a time without holding a decoded map.
function* parameterValues(raw: string, start: number) {
  while (start < raw.length) {
    const separator = raw.indexOf("&", start);
    const stop = separator < 0 ? raw.length : separator;
    const pair = raw.slice(start, stop);
    start = stop + 1;
    const equals = pair.indexOf("=");
    if (equals < 0) continue;
    const value = pair.slice(equals + 1);
    // A raw '+' means a space in URL-encoded fields. Only %2B encodes '+'.
    if (!value || value.includes("+")) continue;
    const decoded = value.includes("%")
      ? value.replace(/%([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
      : value;
    yield { decoded, atEnd: stop === raw.length };
  }
}

function parameterStart(raw: string, query: boolean, form: boolean): number {
  if (query) {
    const question = raw.indexOf("?");
    return question < 0 ? -1 : question + 1;
  }
  // A plain body may itself be a padded envelope or a JSON document.
  if (!form || !raw.includes("=") || /^\s*[{[]/.test(raw) || /^[A-Za-z0-9+/_-]+={1,2}$/.test(raw)) return -1;
  return 0;
}

/** Read string values once from the bounded body. Never search object keys,
 * multipart headers, filenames or binary file contents for a typed value. */
function structuredValues(
  raw: string,
  contentType: string | null | undefined,
  mediaType: string | undefined,
  mightMatch: (raw: string) => boolean
) {
  const unreadable = { values: [], complete: false, multipart: false };
  if (mediaType === "multipart/form-data" || (!mediaType && raw.startsWith("--"))) {
    const boundary = multipartBoundary(contentType, raw);
    if (boundary !== undefined) {
      if (!boundary || !/^[0-9A-Za-z'()+_,./:=? -]{1,70}$/.test(boundary)) return { ...unreadable, multipart: true };
      const parts = parseMultipartFormData(raw, boundary, { requireClosedParts: true });
      return { values: parts.fields.map(([, value]) => value), complete: parts.complete, multipart: true };
    }
  }
  if (mediaType && mediaType !== "text/plain" && !mediaType.endsWith("/json") && !mediaType.endsWith("+json")) {
    return null;
  }
  if (!/^\s*[{["]/.test(raw)) return null;
  // Without JSON escapes, a matching literal, percent escape or Base64
  // anchor must already be visible. Skip parsing unrelated telemetry.
  if (!raw.includes("\\") && !mightMatch(raw)) return { values: [], complete: true, multipart: false };
  try {
    // The strict reader rejects duplicate keys and limits nesting. Visit
    // decoded strings directly, without recursively decoding their contents.
    const values: string[] = [];
    const keys: string[] = [];
    const pending = [parseStrictJson(raw)];
    while (pending.length) {
      const value = pending.pop();
      if (typeof value === "string") values.push(value);
      else if (value && typeof value === "object") {
        if (!Array.isArray(value)) for (const key of Object.keys(value)) {
          if (key.length >= 8) keys.push(key);
        }
        const children = Object.values(value);
        for (let i = children.length - 1; i >= 0; i--) pending.push(children[i]);
      }
    }
    return { values, keys, complete: true, multipart: false };
  } catch {
    return unreadable;
  }
}

// CDP transports binary WebSocket frames as standard base64. Inspect only
// the original bytes of a complete canonical frame, never the CDP wrapper.
function readCdpBinaryFrame(body: KeystrokePayloadCandidateV3["body"]) {
  if (typeof body !== "string" || body.length >= MAX_TRANSIENT_BODY_CHARS) return null;
  const bytes = Buffer.from(body, "base64");
  if (bytes.toString("base64") !== body) return null;
  return tryDecompressBodyV3(bytes);
}

type TypingOptions = {
  cloakTargetByHost?: ReadonlyMap<string, string>;
  unresolvedCnameHosts?: ReadonlySet<string>;
  onUnresolvedCname?: () => void;
  onIncompleteActivePayload?: () => void;
  onUnconfirmedDispatch?: () => void;
  onExcludedSearchSend?: () => void;
};

type TypingFrame = {
  encodings: readonly SentinelEncodingV3[];
  typedFrameOrigin?: string;
};

// The bare canary is also a prefix of the test email, including in some
// encoded forms. Keep the bare label only if it also occurs independently.
function literalMatches(raw: string, lower: string, encodings: readonly SentinelEncodingV3[]): string[] {
  const matches = encodings.filter(e => e.value && (e.caseSensitive ? raw.includes(e.value) : lower.includes(e.value.toLowerCase())));
  return matches.filter(e => {
    const extensions = matches
      .filter(other => other.value.length > e.value.length && other.value.startsWith(e.value))
      .map(other => other.caseSensitive ? other.value : other.value.toLowerCase());
    if (extensions.length === 0) return true;
    const text = e.caseSensitive ? raw : lower;
    const value = e.caseSensitive ? e.value : e.value.toLowerCase();
    for (let i = text.indexOf(value); i !== -1; i = text.indexOf(value, i + value.length)) {
      if (!extensions.some(ext => text.startsWith(ext, i))) return true;
    }
    return false;
  }).map(e => e.encoding);
}

export function plainTextUploadV3(type?: string | null, encoding?: string | null): boolean {
  return /^text\/plain(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i.test(type?.trim() ?? "") &&
    (!encoding || encoding.trim().toLowerCase() === "identity");
}

// CDP can omit an entire body once it crosses maxPostDataSize. Match only
// the visit's generated literals and keep references to those known values.
// Do not retain any characters from the page or expand the decoder budget.
export function largeTextMatchesV3(text: string, canaries: readonly string[]): string[] {
  if (!canaries.length || text.length > MAX_ACTIVE_TEXT_BYTES || Buffer.byteLength(text) > MAX_ACTIVE_TEXT_BYTES) return [];
  const known = new Map<string, string>();
  for (const canary of canaries) {
    if (!/^sblcanary[0-9a-f]{16}$/.test(canary)) continue;
    known.set(canary, canary);
    const email = canary + "@example.invalid";
    known.set(email, email);
  }
  const found = new Set<string>();
  for (const match of text.matchAll(/sblcanary[0-9a-f]{16}(?:@example\.invalid)?/gi)) {
    const value = known.get(match[0].toLowerCase());
    if (value) found.add(value);
    if (found.size === known.size) break;
  }
  return [...found];
}

export function detectKeystrokeLeaksV3(
  encodings: readonly SentinelEncodingV3[],
  candidates: readonly KeystrokePayloadCandidateV3[],
  options?: TypingOptions & { typedFrameOrigin?: string }
): KeystrokeLeakV3[] {
  return detectFrameKeystrokeLeaksV3([{ encodings, typedFrameOrigin: options?.typedFrameOrigin }], candidates, options);
}

/** Count each request hop, socket opening or sent frame once, even when
 * it carries several encodings or values from more than one form frame. */
export function detectFrameKeystrokeLeaksV3(
  frames: readonly TypingFrame[],
  candidates: readonly KeystrokePayloadCandidateV3[],
  options?: TypingOptions
): KeystrokeLeakV3[] {
  const leaks: KeystrokeLeakV3[] = [];
  const matchers = frames.map(frame => ({ ...frame, matchEncoded: encodedCanaryMatcher(frame.encodings) }));
  // One allowance for this visit, shared by all frames and transports.
  // Count a field once even when several typed values must be checked.
  let remaining = MAX_TYPING_FIELD_CHECKS_V3;

  // CDP supplies a distinct object for each send, including identical retries.
  for (const candidate of new Set(candidates)) {
    const domain = candidate.domain.toLowerCase().replace(/\.$/, "");
    const cnameTarget = options?.cloakTargetByHost?.get(domain);
    const effectivelyThirdParty = candidate.thirdParty || Boolean(cnameTarget);
    // Unresolved aliases need the same inspection as confirmed ones. A fully
    // read message with no match remains conclusive even when DNS failed.
    const unresolved = !effectivelyThirdParty && options?.unresolvedCnameHosts?.has(domain);
    if (!effectivelyThirdParty && !unresolved) continue;
    const eligible = cnameTarget || unresolved ? matchers : matchers.filter(frame =>
      !frame.typedFrameOrigin || !isSameFrameSite(candidate.url, frame.typedFrameOrigin)
    );
    if (eligible.length === 0) continue;

    // Check coverage only after applying the very same recipient filters as
    // for positive observations. Never repeat decoding just to check limits.
    let incomplete = candidate.incompleteBody === true;
    const mediaType = candidate.contentType?.split(";", 1)[0].trim().toLowerCase();
    const surfaces: {
      transport: KeystrokeTransportV3;
      raw: string;
      query?: boolean;
      field?: "complete" | "uncertain" | "key";
    }[] = [];
    const mightMatch = (raw: string) => {
      const lower = raw.toLowerCase();
      return eligible.some(({ encodings, matchEncoded }) =>
        matchEncoded?.hasAnchor(raw) || (raw.includes("%") && matchEncoded?.escaped.test(raw)) ||
        literalMatches(raw, lower, encodings).length > 0);
    };
    const addBody = (transport: KeystrokeTransportV3, raw: string) => {
      const structured = structuredValues(raw, candidate.contentType, mediaType, mightMatch);
      if (!structured) {
        surfaces.push({ transport, raw });
        return;
      }
      const limited = candidate.incompleteBody || raw.length >= MAX_INSPECTED_CHARS ||
        (candidate.body?.length ?? 0) >= MAX_TRANSIENT_BODY_CHARS;
      if (!structured.complete || limited) incomplete = true;
      if (!structured.complete && !structured.multipart) {
        // NDJSON and malformed objects can still expose a literal. Uncertain
        // field boundaries cannot establish a complete Base64 envelope.
        surfaces.push({ transport, raw, field: "uncertain" });
      }
      const enqueue = (values: readonly string[], field: "key" | "complete" | "uncertain") => {
        // A literal, percent escape or encoded marker must occur intact
        // in a decoded field. Screen together, then verify separately.
        // Joining never creates evidence or proves a field boundary.
        for (let i = 0; i < values.length; i += 64) {
          const group = values.slice(i, i + 64);
          if (group.length > 1 && !mightMatch(group.join("\n"))) continue;
          for (const value of group) {
            if (value.length < 8) continue;
            if (!remaining) { incomplete = true; return; }
            remaining--;
            surfaces.push({ transport, raw: value, field });
          }
        }
      };
      if ("keys" in structured) enqueue(structured.keys ?? [], "key");
      // A later file or cutoff does not invalidate an earlier closed part.
      enqueue(structured.values, limited && !structured.multipart ? "uncertain" : "complete");
    };
    if (candidate.isWebSocketFrame) {
      const decoded = candidate.isCdpBinaryFrame
        ? readCdpBinaryFrame(candidate.body)
        : tryDecompressBodyV3(candidate.body, candidate.contentEncoding);
      if (!decoded || decoded.incomplete) incomplete = true;
      if (decoded?.text) addBody("websocket", decoded.text);
    } else {
      if (candidate.url) {
        if (candidate.url.length > MAX_INSPECTED_CHARS) incomplete = true;
        surfaces.push({
          transport: candidate.isWebSocketHandshake ? "websocket-url" : candidate.resourceType === "ping" ? "beacon" : "http-url",
          query: true,
          raw: candidate.url.slice(0, MAX_INSPECTED_CHARS).split("#", 1)[0]
        });
      }
      if (!candidate.isWebSocketHandshake && candidate.body) {
        const { text, wasCompressed, incomplete: clipped } = tryDecompressBodyV3(candidate.body, candidate.contentEncoding);
        if (clipped) incomplete = true;
        if (text) {
          addBody(candidate.resourceType === "ping" ? "beacon" : wasCompressed ? "http-body-gzip" : "http-body", text);
        }
      }
    }

    const form = !candidate.isWebSocketFrame &&
      (!mediaType || mediaType === "application/x-www-form-urlencoded" || mediaType === "text/plain");
    const matches: KeystrokeMatchV3[] = [];
    const exemptUrl = !cnameTarget && !unresolved && isKnownSearchAutocompleteUrl(candidate.url);
    for (const { transport, raw, query = false, field } of surfaces) {
      const lower = raw.toLowerCase();
      // Even a clipped prefix can round-trip. Only a captured field boundary
      // proves the value is complete at either inspection limit.
      const uncertainEnd = field ? field === "uncertain" : raw.length >= MAX_INSPECTED_CHARS ||
        (!query && (candidate.incompleteBody || (candidate.body?.length ?? 0) >= MAX_TRANSIENT_BODY_CHARS));
      const start = field ? -1 : parameterStart(raw, query, form);
      const prefix = field ? "" : start < 0 ? raw : raw.slice(0, start);
      const checks = eligible.map(({ encodings, matchEncoded }) => {
        // A literal Base64 substring can be out of alignment inside a
        // parameter. Require a full round trip there even for a direct hit.
        const literal = field === "key" ? encodings.filter(e => e.encoding === "plain" || e.encoding === "plain-email") :
          start < 0 && !field ? encodings : encodings.filter(e =>
          !e.encoding.startsWith("base64") || prefix.includes(e.value));
        const labels = literalMatches(raw, lower, literal);
        if (!labels.length && matchEncoded) {
          if (raw.includes("%") && matchEncoded.escaped.test(raw)) labels.push("url-encoded");
          const whole = field !== "key" && !query && start < 0 && (field || !candidate.incompleteBody) && matchEncoded.envelope(raw);
          if (whole) {
            if (uncertainEnd) incomplete = true;
            else labels.push(whole);
          }
        }
        return { matchEncoded, labels };
      });
      if (start >= 0) {
        for (const { decoded, atEnd } of parameterValues(raw, start)) {
          // Only Base64 envelopes are checked here. Even the shortest
          // possible marker needs more than eight encoded characters.
          if (decoded.length < 8) continue;
          if (!remaining) { incomplete = true; break; }
          remaining--;
          for (const { matchEncoded, labels } of checks) {
            const encoding = matchEncoded?.envelope(decoded);
            if (!encoding) {
              if (!labels.length && matchEncoded?.containsEncodedMarker(decoded)) incomplete = true;
              continue;
            }
            if (atEnd && uncertainEnd) {
              incomplete = true;
              continue;
            }
            if (!labels.includes(encoding)) labels.push(encoding);
          }
        }
      }
      for (const { matchEncoded, labels } of checks) {
        if (!labels.length && field !== "key" && matchEncoded?.containsEncodedMarker(raw)) incomplete = true;
      }
      if (query && exemptUrl && checks.some(c => c.labels.length)) {
        if (candidate.dispatchUnconfirmed) options?.onUnconfirmedDispatch?.();
        else options?.onExcludedSearchSend?.();
        continue;
      }
      for (const { labels } of checks) {
        for (const encoding of labels) {
          if (!matches.some(m => m.transport === transport && m.encoding === encoding)) {
            matches.push({ transport, encoding });
          }
        }
      }
    }
    // The offline detector can receive the complete string directly. In a
    // browser, CDP has already discarded it after matching the same literals.
    if (candidate.phase === "active-input" && !candidate.isWebSocketFrame && !candidate.isWebSocketHandshake &&
        plainTextUploadV3(candidate.contentType ?? "text/plain", candidate.contentEncoding)) {
      let literals = candidate.largeTextMatches;
      if (!literals && typeof candidate.body === "string" && candidate.body.length > MAX_INSPECTED_CHARS) {
        literals = largeTextMatchesV3(candidate.body, eligible.flatMap(({ encodings }) =>
          encodings.filter(e => e.encoding === "plain").map(e => e.value)));
      }
      if (literals) {
        incomplete = true;
        const transport = candidate.resourceType === "ping" ? "beacon" : "http-body";
        for (const { encodings } of eligible) {
          for (const { value, encoding } of encodings) {
            if ((encoding === "plain" || encoding === "plain-email") && literals.includes(value) &&
                !matches.some(m => m.transport === transport && m.encoding === encoding)) {
              matches.push({ transport, encoding });
            }
          }
        }
      }
    }
    // A known match at an unresolved host has a more specific reason below.
    if (incomplete && candidate.phase === "active-input" && (!unresolved || !matches.length)) {
      options?.onIncompleteActivePayload?.();
    }
    if (!matches.length) continue;
    if (candidate.dispatchUnconfirmed) {
      options?.onUnconfirmedDispatch?.();
      continue;
    }
    if (unresolved) {
      options?.onUnresolvedCname?.();
      continue;
    }
    const [first, ...additionalMatches] = matches;
    leaks.push({
      domain,
      registrableDomain: candidate.registrableDomain.toLowerCase(),
      thirdParty: candidate.thirdParty,
      ...(cnameTarget ? { cnameTarget } : {}),
      ...first,
      ...(additionalMatches.length ? { additionalMatches } : {}),
      phase: candidate.phase
    });
  }

  return leaks.sort((a, b) => a.domain.localeCompare(b.domain) || a.transport.localeCompare(b.transport));
}

export type InPageTypingResultV3 = {
  limits?: InputDiscoveryLimitV3[];
  searchExcluded?: number;
  fieldsTyped: number;
  fieldsAttempted: number;
  readbackFailedFields: number;
  shadowDomFieldsTyped: number;
  fieldTypes: string[];
};

/**
 * Self-contained browser evaluation function that locates up to 6 visible
 * non-password input/textarea controls across the document AND open Shadow DOM
 * roots, dispatches realistic input/keyup/change events without submitting any
 * form, and returns counts + field types.
 */
export function typeCanaryInDocument(args: { canary: string; maxFields: number; scenario?: string }): InPageTypingResultV3 {
  // Exclude search boxes and autocomplete/location lookup widgets because typing
  // into them legitimately fires search-suggest/geocoding requests (not covert
  // pre-submit form exfiltration).
  const ALLOWED_TYPES = new Set(["text", "email", "tel", "url", ""]);
  const SEARCH_WIDGET_RE = /\b(?:q|search|searchbox|query|lookup|find|location|city|zip|postal|weather|forecast|auto[- ]?(?:complete|suggest)|type[- ]?ahead|sitesearch|gsc|recherche|rechercher|buscar|suche|suchen|ricerca|zoeken|pesquisar)\b|検索|搜索|검색|بحث/iu;
  const limits = new Set<InputDiscoveryLimitV3>();
  const excluded = new Set<Element>();
  const found: { el: HTMLInputElement | HTMLTextAreaElement; inShadow: boolean; fieldType: string }[] = [];
  const visitedRoots = new Set<Document | ShadowRoot>();

  const isSearchOrAutocompleteField = (el: HTMLInputElement | HTMLTextAreaElement, rawType: string): boolean | null => {
    if (rawType === "search" || el.matches('[inputmode="search" i], [enterkeyhint="search" i], [list]') ||
        el.closest('[role~="searchbox" i], [role~="combobox" i], [role~="search" i], search') ||
        el.form?.matches('[role~="search" i]')) return true;
    const autocomplete = el.getAttribute("aria-autocomplete")?.trim().toLowerCase();
    if (autocomplete && autocomplete !== "none") return true;
    // An email field may itself be a lookup. A personal-looking name never
    // overrides a search label, accessible name, or form destination.
    const root = el.getRootNode() as Document | ShadowRoot;
    const labels = Array.from(el.labels ?? [], label => label.textContent);
    let unresolved = false;
    const references = el.getAttribute("aria-labelledby")?.trim();
    for (const id of references ? references.split(/\s+/) : []) {
      const label = root.getElementById(id);
      if (label) labels.push(label.textContent);
      else unresolved = true;
    }
    const search = [...labels, el.name, el.id, el.className, el.placeholder, el.title, el.getAttribute("aria-label"),
      el.form?.getAttribute("action"), el.form?.getAttribute("aria-label")].some(value =>
        value && SEARCH_WIDGET_RE.test(value.replaceAll("_", " ").replace(/([a-z0-9])([A-Z])/g, "$1 $2")));
    return search || (unresolved ? null : false);
  };

  const eligibleType = (el: HTMLInputElement | HTMLTextAreaElement) => {
    // :disabled includes disabled fieldsets and preserves the first legend exception.
    if (!el.isConnected || el.matches(":disabled") || el.readOnly) return;
    if (args.scenario && el.getAttribute("data-sbl-scenario") !== args.scenario) return;
    const rawType = el.localName === "textarea" ? "textarea" : (el.getAttribute("type") || "text").toLowerCase();
    if (el.localName === "input" && rawType !== "search" && !ALLOWED_TYPES.has(rawType)) return;
    if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 1 || rect.height <= 1) return;
    // Inertness follows the rendered tree, including slots and shadow hosts.
    for (let node: Element | null = el; node;) {
      if (node.hasAttribute("inert")) return;
      if (node.matches('search, [role~="search" i], [role~="combobox" i]')) {
        excluded.add(el);
        return;
      }
      const root = node.getRootNode();
      node = node.assignedSlot ?? node.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
    }
    const search = isSearchOrAutocompleteField(el, rawType);
    if (search === null) {
      limits.add("input-label-unresolved");
      return;
    }
    if (search) {
      excluded.add(el);
      return;
    }
    return rawType;
  };

  // Preserve the field-first traversal. Probe one extra eligible field to
  // distinguish exactly six from a truncated set, without ever typing into it.
  let candidates = 0;
  let hosts = 0;
  // Only an exhausted traversal budget stops other roots. A missing label
  // rules out one field and limits the conclusion for the whole visit.
  const collect = (root: Document | ShadowRoot, inShadow: boolean): boolean => {
    if (visitedRoots.has(root)) return true;
    visitedRoots.add(root);
    for (const el of root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea")) {
      if (++candidates > 1500) {
        limits.add("input-element-limit");
        return false;
      }
      const fieldType = eligibleType(el);
      if (!fieldType) continue;
      if (found.length >= args.maxFields) {
        limits.add("input-field-limit");
        return false;
      }
      found.push({ el, inShadow, fieldType });
    }
    for (const elem of root.querySelectorAll("*")) {
      if (++hosts > 1500) {
        limits.add("input-element-limit");
        return false;
      }
      if (elem.shadowRoot && !collect(elem.shadowRoot, true)) return false;
    }
    return true;
  };

  collect(document, false);

  let shadowDomFieldsTyped = 0;
  let fieldsAttempted = 0;
  let readbackFailedFields = 0;
  const fieldTypes: string[] = [];

  for (const item of found) {
    try {
      // A previous input or this field's focus handler can change the form.
      if (eligibleType(item.el) !== item.fieldType) {
        limits.add("input-field-changed");
        continue;
      }
      item.el.focus();
      if (!item.el.matches(":focus") || eligibleType(item.el) !== item.fieldType) {
        limits.add("input-field-changed");
        continue;
      }
      const valueToType = item.fieldType === "email" ? `${args.canary}@example.invalid` : args.canary;
      const proto = item.el.tagName.toLowerCase() === "textarea" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      if (setter) setter.call(item.el, valueToType);
      else item.el.value = valueToType;
      item.el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      item.el.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, composed: true, key: "a" }));
      item.el.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
      item.el.blur();
      const readback = String(item.el.value ?? "");
      if (readback === valueToType || readback.includes(args.canary)) {
        fieldTypes.push(item.fieldType);
        if (item.inShadow) shadowDomFieldsTyped += 1;
      } else {
        readbackFailedFields += 1;
      }
    } catch {
      readbackFailedFields += 1;
    }
    fieldsAttempted += 1;
  }

  return {
    ...(limits.size ? { limits: [...limits] } : {}),
    ...(excluded.size ? { searchExcluded: excluded.size } : {}),
    fieldsTyped: fieldTypes.length,
    fieldsAttempted,
    readbackFailedFields,
    shadowDomFieldsTyped,
    fieldTypes: Array.from(new Set(fieldTypes)).sort()
  };
}

/**
 * Persistence-boundary redaction and digest helpers for ScanReportV3.
 *
 * Strip credentials, parameters, recognized identifiers, values and active
 * probe sentinels before writing. An arbitrary path can still carry private
 * text. Keep the pre-visit warning and use non-sensitive public URLs only.
 */

import { sha256Hex } from "../sha256";
import { MAX_STORAGE_KEY_CHARS, publicRequestMethodV3 } from "./capture-limits";
import { canonicalJsonV3 } from "./canonical-json";
export { canonicalJsonV3 } from "./canonical-json";
import { MAX_HIGHLIGHT_DETAIL_CHARS_V3, MAX_HIGHLIGHT_TITLE_CHARS_V3 } from "./highlight-limits";
import { toPublicScanReportV3 } from "./public-report";
import {
  isPreV333ScannerVersionV3, redirectStatusV3,
  validateScanReportV3,
  type CallStackFrameV3,
  type NetworkRequestV3,
  type ScanArmV3,
  type ScanReportV3,
  type WebSocketRecordV3
} from "./schema";

const EMAIL_IN_PATH = /[\p{L}\p{N}\p{M}._%+-]{1,64}@(?:[\p{L}\p{N}\p{M}-]{1,63}\.){1,10}(?:xn--[a-z0-9-]{1,59}|[\p{L}\p{M}]{2,24})/giu;
const UUID_EMBEDDED = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
// Start once per base64url run. The fixed-size suffix in the lookahead
// catches adjacent labels ("id" + token) without retrying every prefix.
const JWT_PAIR = /(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]*eyJ[A-Za-z0-9_-]{8})[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{8,}/;
const JWT_EMBEDDED = new RegExp(JWT_PAIR.source + /\.[A-Za-z0-9_-]{8,}/.source);
const JWT_EMBEDDED_GLOBAL = new RegExp(JWT_EMBEDDED.source, "g");
const TRUNCATED_JWT_GLOBAL = new RegExp(JWT_PAIR.source, "g");
const LONG_HEX_SEGMENT = /(?:^|[^0-9a-f])[0-9a-f]{24,}(?:$|[^0-9a-f])/i;
const HIGH_ENTROPY_TOKEN = /^(?=.*[A-Za-z])(?=.*\d)[A-Za-z0-9_-]{28,}$/;
function prefixedToken(value: string): boolean {
  const candidate = /(?:^|[_:-])[A-Za-z0-9]{24,}(?:$|[_:-])/.exec(value);
  if (!candidate) return false;
  // Check the suffix only once, even when it contains many separators.
  const suffix = value.slice(candidate.index);
  return /[A-Za-z]/.test(suffix) && /\d/.test(suffix);
}
// A run of letters and digits that holds both, after any separator: a token
// after "=", ";" or "." is a token too.
const EMBEDDED_HIGH_ENTROPY_TOKEN = /(?:^|[^A-Za-z0-9])(?=[A-Za-z0-9]*[A-Za-z])(?=[A-Za-z0-9]*\d)[A-Za-z0-9]{24,}(?:$|[^A-Za-z0-9])/;
// Standard base64, with "+", "/" and "=" padding.
const BASE64_TOKEN = /^(?=.*[A-Za-z])(?=.*\d)[A-Za-z0-9+/_-]{28,}={0,2}$/;
const SIMPLE_TERMINAL_ASSET_RE = /^[A-Za-z0-9._-]+\.([A-Za-z0-9]{1,8})$/;
const REDACTED_TOKEN_ASSET_RE = /^\[redacted-token\]\.([a-z0-9]{1,8})$/;
const PRESERVED_ASSET_EXTENSIONS = new Set([
  "css",
  "js",
  "mjs",
  "woff2",
  "woff",
  "ttf",
  "otf",
  "eot",
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "avif",
  "svg",
  "ico",
  "wasm",
  "map"
]);
const VALID_GCS_RE = /^G1[01-][01-]$/;
const URL_IN_PROSE_RE = /(?:https?|wss?):\/\/[^\s"'<>]+/gi;
const RELATIVE_PATH_RE = /(?<![\w:/])\/(?!\/)[^\s"'<>]+/g;
const PRIVATE_KEY_BOUNDARY = /-----(?:BEGIN|END) [A-Z0-9 ]*PRIVATE KEY-----/i;
const KNOWN_SECRET_PATTERNS = [
  /AKIA[0-9A-Z]{16}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /gh[pousr]_[A-Za-z0-9]{20,}/,
  /sk_live_[A-Za-z0-9]{16,}/
];
const KNOWN_SECRET_TEST_RE = new RegExp(KNOWN_SECRET_PATTERNS.map((pattern) => pattern.source).join("|"));
const KNOWN_SECRET_GLOBAL_RE = new RegExp(KNOWN_SECRET_TEST_RE.source, "g");
const KNOWN_HOST_SECRET = new RegExp(KNOWN_SECRET_TEST_RE.source, "i");
export const FORBIDDEN_SEED_SECRET_PATTERNS_V3: readonly RegExp[] = [
  /(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]*eyJhbGci[A-Za-z0-9_-]{10})[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
  ...KNOWN_SECRET_PATTERNS
];
const MAX_URL_LENGTH = 512;
const MAX_PATH_SEGMENTS = 16;
const MAX_INSPECTION_CHARS = 8_192;

function scrubSentinels(text: string, sentinels: readonly string[], replacement = "[redacted-sentinel]"): string {
  if (!text || sentinels.length === 0) return text;
  let out = text;
  const lower = text.toLowerCase();
  for (const s of sentinels) {
    if (!s || !lower.includes(s.toLowerCase())) continue;
    // Case folding can change the length of surrounding Unicode text. Replace
    // on the original string so every character of the probe value is removed.
    const literal = s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(literal, "gi"), replacement);
  }
  return out;
}

function scrubSentinelsInHost(host: string, sentinels: readonly string[]): string {
  // Bracketed redaction markers would make the hostname unparsable on the next pass.
  // Hosts are case-insensitive. Replace the whole label, including any
  // unrecognized suffix, with a DNS-safe placeholder.
  const safe = KNOWN_HOST_SECRET.test(host)
    ? host.split(".").map(label => KNOWN_HOST_SECRET.test(label) ? "redacted-token" : label).join(".")
    : host;
  return scrubSentinels(safe.toLowerCase(), sentinels, "redacted-sentinel");
}

// List-only attributions may use a domain as the service and owner label.
function scrubServiceName(name: string, sentinels: readonly string[]) {
  return KNOWN_HOST_SECRET.test(name) ? scrubSentinelsInHost(name, sentinels) : scrubSentinels(name, sentinels, "redacted-sentinel");
}

function scrubEntitySentinels<T extends { entity: string; parentOrg: string; matchedDomain?: string } | null>(
  entity: T,
  sentinels: readonly string[]
): T {
  if (!entity) return entity;
  const name = scrubServiceName(entity.entity, sentinels);
  const parentOrg = scrubServiceName(entity.parentOrg, sentinels);
  const matchedDomain = entity.matchedDomain && scrubSentinelsInHost(entity.matchedDomain, sentinels);
  if (name === entity.entity && parentOrg === entity.parentOrg && matchedDomain === entity.matchedDomain) return entity;
  return {
    ...entity,
    entity: name,
    parentOrg,
    ...(matchedDomain ? { matchedDomain } : {})
  };
}

/**
 * Redact an HTTP(S)/WS(S) URL to scheme + host + sanitized path:
 * - strips username, password, query string, and hash fragment
 * - generalizes email addresses, UUIDs, active sentinels, and opaque tokens
 * - idempotent across repeated invocations
 */
export function redactUrlV3(raw: string, sentinels: readonly string[] = []): string {
  if (!raw || typeof raw !== "string") return "";
  try {
    const parsed = new URL(raw);
    if (!["http:", "https:", "ws:", "wss:"].includes(parsed.protocol)) {
      return `${parsed.protocol}//[redacted]`;
    }
    const host = scrubSentinelsInHost(parsed.hostname, sentinels);
    const port = parsed.port ? `:${parsed.port}` : "";
    const rawSegments = parsed.pathname.split("/", MAX_PATH_SEGMENTS + 2);
    const pathTruncated = rawSegments.length > MAX_PATH_SEGMENTS + 1;
    const segments = rawSegments.slice(0, MAX_PATH_SEGMENTS + 1);
    const origin = `${parsed.protocol}//${host}${port}`;
    if (segments.some(containsKeyBoundary)) return `${origin}/[redacted-token]`;
    const cleaned = redactSegments(segments, sentinels, !pathTruncated);
    let pathname = cleaned.join("/");
    if (!pathname.startsWith("/")) pathname = `/${pathname}`;
    const result = `${origin}${pathname}`;
    if (result.length <= MAX_URL_LENGTH) return result;
    // Truncate on `/` segment boundaries so already-redacted markers like
    // `[redacted-token]` are never split in half and re-redaction stays idempotent.
    const suffix = "/[truncated]";
    const budget = MAX_URL_LENGTH - suffix.length;
    if (origin.length >= budget) {
      return `${origin.slice(0, budget)}${suffix}`;
    }
    let prefix = origin;
    for (let i = 1; i < cleaned.length; i += 1) {
      const candidate = `${prefix}/${cleaned[i]}`;
      if (candidate.length > budget) break;
      prefix = candidate;
    }
    return `${prefix.replace(/\/+$/, "")}${suffix}`;
  } catch {
    return "[invalid-url]";
  }
}

export function redactOriginV3(raw: string, sentinels: readonly string[] = []): string {
  if (!raw || typeof raw !== "string") return "";
  try {
    const parsed = new URL(raw);
    if (!["http:", "https:", "ws:", "wss:"].includes(parsed.protocol)) return "[redacted-origin]";
    const port = parsed.port ? `:${parsed.port}` : "";
    return `${parsed.protocol}//${scrubSentinelsInHost(parsed.hostname, sentinels)}${port}`;
  } catch {
    return "[invalid-origin]";
  }
}

function simpleTerminalAssetExtension(decodedSegment: string): string | null {
  const match = SIMPLE_TERMINAL_ASSET_RE.exec(decodedSegment);
  if (!match) return null;
  const ext = match[1].toLowerCase();
  return PRESERVED_ASSET_EXTENSIONS.has(ext) ? ext : null;
}

function isRedactedTokenAsset(segment: string): boolean {
  const match = REDACTED_TOKEN_ASSET_RE.exec(segment);
  return match !== null && PRESERVED_ASSET_EXTENSIONS.has(match[1]);
}

function decodePercentSequencesBestEffort(input: string): string {
  try {
    return decodeURIComponent(input);
  } catch {
    // Decode every valid percent-encoded UTF-8 run while leaving stray/malformed
    // `%` characters intact so one invalid `%` (e.g. `50%-`) cannot disable
    // redaction for the rest of the segment.
    return input.replace(/(?:%[0-9a-fA-F]{2})+/g, (run) => {
      try {
        return decodeURIComponent(run);
      } catch {
        return run.replace(/%[0-9a-fA-F]{2}/g, (pair) => {
          try {
            return decodeURIComponent(pair);
          } catch {
            return pair;
          }
        });
      }
    });
  }
}

function decodePathSegmentForInspection(segment: string): string {
  let decoded = segment;
  for (let pass = 0; pass < 3; pass += 1) {
    if (!decoded.includes("%")) break;
    const next = decodePercentSequencesBestEffort(decoded);
    if (next === decoded) break;
    decoded = next;
  }
  return decoded;
}

function containsKeyBoundary(segment: string): boolean {
  return segment.length <= MAX_INSPECTION_CHARS && (segment.includes("-----") || segment.includes("%")) &&
    PRIVATE_KEY_BOUNDARY.test(decodePathSegmentForInspection(segment));
}

// Date-shaped components are intentionally masked even in article URLs.
// A bare number can also be an asset build or a public product identifier.
// Short or unformatted values require an identity-bearing route label.
const YEAR_FIRST = /(?:19|20)\d\d[-./_](?:0[1-9]|1[012])[-./_](?:0[1-9]|[12]\d|3[01])/;
const YEAR_LAST = /(?:0[1-9]|[12]\d|3[01])[-./_](?:0[1-9]|[12]\d|3[01])[-./_](?:19|20)\d\d/;
const FORMATTED_ID = /\d{3}[-. ]\d{2}[-. ]\d{4}/;
const PHONE = /(?:\+?1[. -]?)?(?:\([2-9]\d{2}\)[ .-]?|[2-9]\d{2}[ .-])\d{3}[ .-]\d{4}/;
const PATH_ID = new RegExp("(?<![0-9])(?:" + [YEAR_FIRST, YEAR_LAST, FORMATTED_ID, PHONE]
  .map(r => r.source).join("|") + ")(?![0-9])");
const ID_LABEL = /^(?:patients?|persons?|people|members?|users?|u|profile|customer|account|case|claim|record|name|full-name|id|email|dob|ssn|phone|tel|address)$/i;
const ROUTE_WORD = /^(?:id|profile|settings|preferences|privacy|login|logout|register|help|index\.html)$/i;
// Match labels in encoded routes and compound storage keys too. A known
// route word is safe only after a slash. Leave the value in the input so
// /account/profile/<name> still checks the second label.
function hasEmbeddedId(text: string): boolean {
  if (!text.includes("/") && !text.includes("=")) return false;
  for (const match of text.matchAll(/(?:^|[\/;?&])([^\/;?&=]+)(?=([/=])([^\/;?&]+))/g)) {
    if (ID_LABEL.test(match[1]) && (match[2] === "=" || !ROUTE_WORD.test(match[3]))) return true;
  }
  return false;
}

function redactSegments(segments: string[], sentinels: readonly string[], terminal: boolean) {
  const pieces = segments.map(seg => seg.length > MAX_INSPECTION_CHARS ? "" :
    seg.includes("%") ? decodePathSegmentForInspection(seg) : seg);
  let through = -1;
  return segments.map((segment, i) => {
    const part = pieces[i];
    // An embedded absolute address can carry its own private route. Stop
    // at the scheme, including when its slashes were decoded separately.
    if (/^(?:https?|wss?):$/i.test(part)) {
      const nested = pieces.slice(i).join("/");
      if (PATH_ID.test(nested) || hasEmbeddedId(nested)) through = pieces.length;
    }
    const personal = i > 0 && ID_LABEL.test(pieces[i - 1]);
    // Ordinary year/month/day directories are common in static assets.
    if (personal && i + 2 < pieces.length && /^\d{2,4}$/.test(part) && /^\d\d$/.test(pieces[i + 1]) &&
      /^\d{2,4}$/.test(pieces[i + 2]) && PATH_ID.test(pieces.slice(i, i + 3).join("/"))) through = i + 2;
    const value = redactPathSegment(segment, sentinels, terminal && i === segments.length - 1);
    if (i <= through) return "[redacted-token]";
    if (!part || /^\[(?:redacted-(?:email|token|sentinel)|truncated)\]$/.test(value)) return value;
    return (personal && !ROUTE_WORD.test(part)) || /^[@~][\p{L}\d]/u.test(part)
      ? "[redacted-token]" : value;
  });
}

function redactPathSegment(segment: string, sentinels: readonly string[] = [], isTerminal = false): string {
  const clean = redactSegmentContents(segment, sentinels, isTerminal);
  return clean.length > 96 ? `${clean.slice(0, 64)}[truncated]` : clean;
}

function redactSegmentContents(segment: string, sentinels: readonly string[], isTerminal = false): string {
  if (!segment) return "";
  if (segment.length > MAX_INSPECTION_CHARS) {
    return /^[0-9a-f]{24}/i.test(segment) ? "[redacted-token]" : "[truncated]";
  }
  if (
    segment === "[redacted-token]" ||
    isRedactedTokenAsset(segment) ||
    segment === "[redacted-email]" ||
    segment === "[redacted-sentinel]" ||
    segment === "[truncated]"
  ) {
    return segment;
  }
  const decoded = decodePathSegmentForInspection(segment);
  const decodedLower = sentinels.length > 0 ? decoded.toLowerCase() : "";
  const segmentLower = sentinels.length > 0 ? segment.toLowerCase() : "";
  for (const s of sentinels) {
    if (!s) continue;
    const sLower = s.toLowerCase();
    if (decoded.includes(s) || segment.includes(s) || decodedLower.includes(sLower) || segmentLower.includes(sLower)) {
      return "[redacted-sentinel]";
    }
  }
  // An encoded path or key can be a second address. The outer URL parser
  // cannot strip credentials, search or fragments inside it. Avoid another
  // recursive parse, and fail closed at the decoding budget.
  if (decoded !== segment && (/%[0-9a-f]{2}/i.test(decoded) ||
    (/[\/\\]{2}/.test(decoded) && /[?#@]/.test(decoded)))) {
    return "[redacted-token]";
  }
  if (decoded.includes("@") && EMAIL_IN_PATH.test(decoded)) {
    EMAIL_IN_PATH.lastIndex = 0;
    return "[redacted-email]";
  }
  if (
    PATH_ID.test(decoded) || hasEmbeddedId(decoded) || /^[A-Z]\d{7}$/.test(decoded) ||
    JWT_EMBEDDED.test(decoded) ||
    UUID_EMBEDDED.test(decoded) ||
    KNOWN_SECRET_TEST_RE.test(decoded) ||
    LONG_HEX_SEGMENT.test(decoded) ||
    HIGH_ENTROPY_TOKEN.test(decoded) ||
    prefixedToken(decoded)
  ) {
    return "[redacted-token]";
  }
  if (EMBEDDED_HIGH_ENTROPY_TOKEN.test(decoded) || BASE64_TOKEN.test(decoded)) {
    if (isTerminal) {
      const ext = simpleTerminalAssetExtension(decoded);
      if (ext) return `[redacted-token].${ext}`;
    }
    return "[redacted-token]";
  }
  return segment;
}

const URL_WITH_PATH_OR_SENSITIVE_PARTS_RE = /(?:https?|wss?):\/\/[^\s<>]*(?:[/?#@])/i;

function keyPathEnd(key: string): number {
  const slash = key.indexOf("/");
  if (slash < 0) return -1;
  const end = key.slice(slash).search(/[?#]/);
  return end < 0 ? -1 : slash + end;
}

function redactStorageOrCookieKey(raw: string, sentinels: readonly string[] = []): string {
  if (!raw) return "";
  if (raw.length > MAX_STORAGE_KEY_CHARS) return "[truncated]";
  if (containsKeyBoundary(raw)) return "[redacted-token]";
  const end = keyPathEnd(raw);
  if (end >= 0) raw = raw.slice(0, end);
  // Only parse as a URL when the key contains a path, query, fragment, or
  // credential delimiter; leave origin-prefixed vendor keys such as
  // `https://site.example_pending_events` on the segment path so benign keys
  // remain exact fixed points.
  if (URL_WITH_PATH_OR_SENSITIVE_PARTS_RE.test(raw)) {
    // A cache key can include an identifier alongside a URL. Inspect the
    // complete key after stripping URL parameters, before any length cap can
    // cut an identifier in half. Never leave a partial URL or marker.
    const urls = raw.replace(/(?:https?|wss?):\/\/[^\s<>]+/gi, url => redactUrlV3(url, sentinels));
    const clean = redactSegmentContents(redactProseString(urls, MAX_INSPECTION_CHARS + 1, sentinels), sentinels);
    return clean.length > 128 ? "[truncated]" : clean;
  }
  return redactPathSegment(raw, sentinels);
}

function redactCookiePath(rawPath: string, sentinels: readonly string[] = []): string {
  const base = rawPath.split(/[?#]/, 1)[0].replace(/^\//, "");
  const segments = base.split("/", MAX_PATH_SEGMENTS + 1);
  if (segments.some(containsKeyBoundary)) return "/[redacted-token]";
  const cleaned = redactSegments(segments, sentinels, false);
  const path = "/" + cleaned.join("/");
  if (segments.length <= MAX_PATH_SEGMENTS && path.length <= 128) return path;
  const suffix = "/[truncated]";
  let prefix = "";
  for (const part of cleaned.slice(0, MAX_PATH_SEGMENTS - 1)) {
    if (prefix.length + 1 + part.length + suffix.length > 128) break;
    prefix += "/" + part;
  }
  return prefix + suffix;
}

function redactProseString(text: string, maxLen = 400, sentinels: readonly string[] = []): string {
  if (text.length > MAX_INSPECTION_CHARS) return "[truncated]".slice(0, maxLen);
  const key = PRIVATE_KEY_BOUNDARY.exec(text);
  if (key) {
    if (/-----END/i.test(key[0])) return "[redacted-token]".slice(0, maxLen);
    // The body may be wrapped or incomplete. Retain only the preceding prose.
    text = text.slice(0, key.index) + "[redacted-token]";
  }
  const urlsCleaned = text.replace(URL_IN_PROSE_RE, (raw) => {
    // Strip trailing sentence punctuation, never `?`, which would re-attach a
    // query delimiter onto the redacted URL and fail persistence checks.
    let end = raw.length;
    while (end && ".,;:!)".includes(raw[end - 1])) end--;
    const trailing = raw.slice(end);
    const core = trailing ? raw.slice(0, -trailing.length) : raw;
    return `${redactUrlV3(core, sentinels)}${trailing}`;
  });
  // Metadata can include a relative redirect or caller path. The lookbehind
  // keeps already processed absolute addresses out of this second pass.
  const pathsCleaned = urlsCleaned.replace(RELATIVE_PATH_RE, path => {
    const candidate = decodePathSegmentForInspection(path);
    return PATH_ID.test(candidate) || hasEmbeddedId(candidate) ? "[redacted-token]" : path;
  });
  const tokensCleaned = pathsCleaned.includes("eyJ")
    ? pathsCleaned.replace(JWT_EMBEDDED_GLOBAL, "[redacted-token]")
    : pathsCleaned;
  const secretsCleaned = KNOWN_SECRET_TEST_RE.test(tokensCleaned)
    ? tokensCleaned.replace(KNOWN_SECRET_GLOBAL_RE, "[redacted-token]")
    : tokensCleaned;
  const emailsCleaned = secretsCleaned.includes("@")
    ? secretsCleaned.replace(EMAIL_IN_PATH, "[redacted-email]")
    : secretsCleaned;
  EMAIL_IN_PATH.lastIndex = 0;
  return scrubSentinels(emailsCleaned, sentinels).slice(0, maxLen);
}

function redactBoundedMetadataString(text: string, maxLen: number, sentinels: readonly string[] = []): string {
  const scrubbed = redactProseString(text, Math.max(maxLen, text.length), sentinels);
  const withoutPartialJwt = scrubbed.includes("eyJ")
    ? scrubbed.replace(TRUNCATED_JWT_GLOBAL, "[redacted-token]")
    : scrubbed;
  return withoutPartialJwt.trim().slice(0, maxLen);
}

function redactGcmSignals<T extends { gcs?: string }>(signals: readonly T[]): T[] {
  return signals.map((sig) => {
    if (sig.gcs && !VALID_GCS_RE.test(sig.gcs)) {
      const rest = { ...sig };
      delete rest.gcs;
      return rest;
    }
    return sig;
  });
}

function redactCallStack(
  frames?: CallStackFrameV3[],
  sentinels: readonly string[] = []
): CallStackFrameV3[] | undefined {
  if (!frames) return undefined;
  return frames.slice(0, 12).map((frame) => ({
    url: redactUrlV3(frame.url, sentinels),
    domain: scrubSentinelsInHost(frame.domain, sentinels),
    ...(frame.line !== undefined ? { line: frame.line } : {}),
    ...(frame.column !== undefined ? { column: frame.column } : {}),
    ...(frame.functionName ? { functionName: redactProseString(frame.functionName, 80, sentinels) } : {})
  }));
}

function redactRequest(req: NetworkRequestV3, sentinels: readonly string[], historicalRedirect: boolean): NetworkRequestV3 {
  // Strictly project allowlisted request & response header keys so unexpected
  // headers can never leak across the persistence boundary.
  const rh = req.requestHeaders ?? {};
  const cleanReqHeaders: NetworkRequestV3["requestHeaders"] = {
    ...(rh.secGpc ? { secGpc: redactBoundedMetadataString(String(rh.secGpc), 16, sentinels) } : {}),
    ...(rh.dnt ? { dnt: redactBoundedMetadataString(String(rh.dnt), 16, sentinels) } : {}),
    ...(rh.origin ? { origin: rh.origin === "null" ? "null" : redactOriginV3(rh.origin, sentinels) } : {}),
    ...(rh.refererOrigin ? { refererOrigin: redactOriginV3(rh.refererOrigin, sentinels) } : {}),
    ...(rh.secFetchSite ? { secFetchSite: redactBoundedMetadataString(String(rh.secFetchSite), 32, sentinels) } : {}),
    ...(rh.secFetchMode ? { secFetchMode: redactBoundedMetadataString(String(rh.secFetchMode), 32, sentinels) } : {})
  };
  const rsh = req.responseHeaders ?? {};
  const cleanRespHeaders: NetworkRequestV3["responseHeaders"] = {
    ...(typeof rsh.setCookieCount === "number" ? { setCookieCount: rsh.setCookieCount } : {}),
    ...(typeof rsh.blockedSetCookieCount === "number" ? { blockedSetCookieCount: rsh.blockedSetCookieCount } : {}),
    ...(rsh.cacheControl ? { cacheControl: redactBoundedMetadataString(String(rsh.cacheControl), 128, sentinels) } : {}),
    ...(rsh.etagPresent ? { etagPresent: true } : {}),
    ...(rsh.accessControlAllowOrigin
      ? {
          accessControlAllowOrigin:
            ["*", "null"].includes(rsh.accessControlAllowOrigin) ? rsh.accessControlAllowOrigin : redactOriginV3(rsh.accessControlAllowOrigin, sentinels)
        }
      : {}),
    ...(rsh.accessControlAllowCredentials ? { accessControlAllowCredentials: true } : {}),
    ...(rsh.contentSecurityPolicyPresent ? { contentSecurityPolicyPresent: true } : {}),
    ...(rsh.permissionsPolicyPresent ? { permissionsPolicyPresent: true } : {}),
    ...(rsh.strictTransportSecurityPresent ? { strictTransportSecurityPresent: true } : {}),
    ...(rsh.referrerPolicy ? { referrerPolicy: redactBoundedMetadataString(String(rsh.referrerPolicy), 64, sentinels) } : {}),
    ...(rsh.clearSiteData ? { clearSiteData: redactBoundedMetadataString(String(rsh.clearSiteData), 128, sentinels) } : {})
  };

  return {
    ...req,
    method: publicRequestMethodV3(req.method),
    url: redactUrlV3(req.url, sentinels),
    domain: scrubSentinelsInHost(req.domain, sentinels),
    registrableDomain: scrubSentinelsInHost(req.registrableDomain, sentinels),
    redirectChain: req.redirectChain.map((hop) =>
      historicalRedirect && hop.length === 95 &&
        sha256Hex(hop) === "ac85507189e4d7d99012135f9f742041da0e17fddd85c42b6fde4407fde6c036"
        ? hop : redactUrlV3(hop, sentinels)
    ),
    ...(req.redirectHops && { redirectHops: req.redirectHops.map(hop => ({
      method: publicRequestMethodV3(hop.method), status: redirectStatusV3(hop.status), cached: hop.cached === true
    })) }),
    requestHeaders: cleanReqHeaders,
    responseHeaders: cleanRespHeaders,
    entity: scrubEntitySentinels(req.entity, sentinels),
    shields: {
      ...req.shields,
      rewrittenUrl: req.shields.rewrittenUrl ? redactUrlV3(req.shields.rewrittenUrl, sentinels) : null
    },
    initiator: req.initiator
      ? {
          ...req.initiator,
          ...(req.initiator.scriptUrl ? { scriptUrl: redactUrlV3(req.initiator.scriptUrl, sentinels) } : {}),
          ...(req.initiator.scriptDomain
            ? { scriptDomain: scrubSentinelsInHost(req.initiator.scriptDomain, sentinels) }
            : {}),
          ...(req.initiator.callStack ? { callStack: redactCallStack(req.initiator.callStack, sentinels) } : {})
        }
      : null
  };
}

function redactWebSocket(ws: WebSocketRecordV3, sentinels: readonly string[] = []): WebSocketRecordV3 {
  return {
    ...ws,
    url: redactUrlV3(ws.url, sentinels),
    domain: scrubSentinelsInHost(ws.domain, sentinels),
    registrableDomain: scrubSentinelsInHost(ws.registrableDomain, sentinels),
    entity: scrubEntitySentinels(ws.entity, sentinels)
  };
}

function redactArm(arm: ScanArmV3, sentinels: readonly string[], historicalRedirect: boolean): ScanArmV3 {
  return {
    ...arm,
    finalUrl: redactUrlV3(arm.finalUrl, sentinels),
    network: arm.network.map((req) => redactRequest(req, sentinels, historicalRedirect)),
    websockets: arm.websockets.map((ws) => redactWebSocket(ws, sentinels)),
    serviceWorkers: arm.serviceWorkers.map((sw) => ({
      ...sw,
      scope: redactUrlV3(sw.scope, sentinels),
      scriptUrl: redactUrlV3(sw.scriptUrl, sentinels),
      domain: scrubSentinelsInHost(sw.domain, sentinels)
    })),
    cookies: arm.cookies.map((cookie) => ({
      name: redactStorageOrCookieKey(cookie.name, sentinels),
      domain: scrubSentinelsInHost(cookie.domain, sentinels),
      registrableDomain: scrubSentinelsInHost(cookie.registrableDomain, sentinels),
      path: redactCookiePath(cookie.path, sentinels),
      sameSite: cookie.sameSite,
      secure: cookie.secure,
      httpOnly: cookie.httpOnly,
      session: cookie.session,
      thirdParty: cookie.thirdParty,
      ttlDays: cookie.ttlDays,
      partitionKey: cookie.partitionKey ? redactOriginV3(cookie.partitionKey, sentinels) : null,
      setVia: cookie.setVia,
      ...(cookie.observations && redactStorageOrCookieKey(cookie.name, sentinels) === cookie.name &&
        scrubSentinelsInHost(cookie.domain, sentinels) === cookie.domain ? { observations: {
        ...(cookie.observations.responseId !== undefined ? { responseId: cookie.observations.responseId } : {}),
        ...(cookie.observations.scriptAttempt ? { scriptAttempt: true as const } : {}),
        ...(cookie.observations.changedIn ? { changedIn: cookie.observations.changedIn } : {})
      } } : {}),
      phase: cookie.phase,
      entity: scrubEntitySentinels(cookie.entity, sentinels)
    })),
    storage: arm.storage.map((entry) => ({
      origin: redactOriginV3(entry.origin, sentinels),
      domain: scrubSentinelsInHost(entry.domain, sentinels),
      thirdParty: entry.thirdParty,
      area: entry.area,
      keyOrStore: redactStorageOrCookieKey(entry.keyOrStore, sentinels),
      ...(entry.entryCount !== undefined ? { entryCount: entry.entryCount } : {}),
      valueBytes: entry.valueBytes === null ? null : Math.max(0, Math.floor(entry.valueBytes)),
      phase: entry.phase,
      entity: scrubEntitySentinels(entry.entity, sentinels)
    })),
    beacons: arm.beacons.map((b) => ({
      ...b,
      endpointHost: scrubSentinelsInHost(b.endpointHost, sentinels),
      events: b.events.map((ev) => redactProseString(ev, 128, sentinels)),
      consentModeSignals: redactGcmSignals(b.consentModeSignals)
    })),
    cnameCloaks: arm.cnameCloaks.map(c => ({
      ...c,
      host: scrubSentinelsInHost(c.host, sentinels),
      targetDomain: scrubSentinelsInHost(c.targetDomain, sentinels),
      cnameChain: c.cnameChain.map((hop) => scrubSentinelsInHost(hop, sentinels)),
      entity: scrubEntitySentinels(c.entity, sentinels)
    })),
    fingerprinting: arm.fingerprinting.map((fp) => ({
      ...fp,
      scriptDomains: fp.scriptDomains.map(d => scrubSentinelsInHost(d, sentinels)),
      evidence: Object.fromEntries(
        Object.entries(fp.evidence).map(([k, v]) => [
          k,
          typeof v === "string"
            ? redactProseString(v, 128, sentinels)
            : Array.isArray(v)
              ? v.slice(0, 20).map((item) => redactProseString(String(item), 64, sentinels))
              : v
        ])
      )
    })),
    keystrokes: {
      ...arm.keystrokes,
      leaks: arm.keystrokes.leaks.map((leak) => ({
        ...leak,
        domain: scrubSentinelsInHost(leak.domain, sentinels),
        registrableDomain: scrubSentinelsInHost(leak.registrableDomain, sentinels),
        ...(leak.cnameTarget ? { cnameTarget: scrubSentinelsInHost(leak.cnameTarget, sentinels) } : {})
      }))
    },
    consent: {
      ...arm.consent,
      interaction: {
        ...arm.consent.interaction,
        ...(arm.consent.interaction.selector
          ? { selector: redactProseString(arm.consent.interaction.selector, 160, sentinels) }
          : {}),
        ...(arm.consent.interaction.matchedText
          ? { matchedText: redactProseString(arm.consent.interaction.matchedText, 120, sentinels) }
          : {}),
        ...(arm.consent.interaction.frameUrl
          ? { frameUrl: redactUrlV3(arm.consent.interaction.frameUrl, sentinels) }
          : {})
      },
      verification: {
        ...arm.consent.verification,
        tcf: {
          ...arm.consent.verification.tcf,
          eventStatus:
            typeof arm.consent.verification.tcf.eventStatus === "string"
              ? redactBoundedMetadataString(arm.consent.verification.tcf.eventStatus, 64, sentinels) || null
              : null
        },
        gpp: {
          ...arm.consent.verification.gpp,
          applicableSections: Array.isArray(arm.consent.verification.gpp.applicableSections)
            ? arm.consent.verification.gpp.applicableSections
                .filter((n): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0)
                .slice(0, 64)
            : []
        },
        googleConsentMode: redactGcmSignals(arm.consent.verification.googleConsentMode)
      }
    },
    policy: arm.policy
      ? {
          ...arm.policy,
          url: redactUrlV3(arm.policy.url, sentinels),
          language:
            typeof arm.policy.language === "string"
              ? redactBoundedMetadataString(arm.policy.language, 32, sentinels) || null
              : null,
          claims: arm.policy.claims.map((c) => ({
            ...c,
            quote: redactProseString(c.quote, 220, sentinels)
          })),
          ...(arm.policy.passagesForReview ? {
            passagesForReview: arm.policy.passagesForReview.map(({ kind, quote, offset }) => ({
              kind, offset, quote: redactProseString(quote, 220, sentinels)
            }))
          } : {}),
          mentionedEntities: arm.policy.mentionedEntities.map(name => scrubServiceName(name, sentinels)),
          unmentionedEntities: arm.policy.unmentionedEntities.map(name => scrubServiceName(name, sentinels)),
          ...(arm.policy.uncertainEntities ? {
            uncertainEntities: arm.policy.uncertainEntities.map(name => scrubServiceName(name, sentinels))
          } : {})
        }
      : null,
    summary: {
      ...arm.summary,
      topEntities: arm.summary.topEntities.map(ent => scrubEntitySentinels(ent, sentinels))
    }
  };
}

function redactHighlights(highlights: ScanReportV3["highlights"], sentinels: readonly string[] = []) {
  return highlights.map((h) => ({
    ...h,
    title: redactProseString(h.title, MAX_HIGHLIGHT_TITLE_CHARS_V3, sentinels),
    detail: redactProseString(h.detail, MAX_HIGHLIGHT_DETAIL_CHARS_V3, sentinels)
  }));
}

/** Idempotently redact a ScanReportV3 before any persistence or network emission. */
export function redactScanReportV3(report: ScanReportV3, sentinels: readonly string[] = []): ScanReportV3 {
  // Two published seeds contain the same nested redirect with a static
  // site parameter and an empty value. Preserve only that exact hop when
  // checking old evidence. An altered hop or a new scan uses today's rule.
  const historicalRedirect = sentinels.length === 0 && (
    report.reportId === "20261219-38fc07de7ca03baa582b4dadd787c31e" ||
    report.reportId === "20261219-9cbf214cbf20387b8f3b05dbdd3da432"
  ) && isPreV333ScannerVersionV3(report.provenance?.scannerVersion);
  return {
    ...report,
    targetUrl: redactUrlV3(report.targetUrl, sentinels),
    finalUrl: redactUrlV3(report.finalUrl, sentinels),
    canonicalDomain: scrubSentinelsInHost(report.canonicalDomain, sentinels),
    leadArm: redactArm(report.leadArm, sentinels, historicalRedirect),
    comparisonArms: report.comparisonArms.map((arm) => redactArm(arm, sentinels, historicalRedirect)),
    comparisons: report.comparisons.map(delta => ({
      ...delta,
      entitiesAdded: delta.entitiesAdded.map(name => scrubServiceName(name, sentinels)),
      entitiesRemoved: delta.entitiesRemoved.map(name => scrubServiceName(name, sentinels))
    })),
    highlights: redactHighlights(report.highlights, sentinels)
  };
}

/**
 * Verify the canonical payload as it was persisted. Applying today's redaction
 * first would both invalidate older reports and hide edits to fields it strips.
 * Writers must use reportV3Digest to hash the form saved by saveReportV3.
 */
export function storedReportV3Digest(stored: ScanReportV3): string {
  return sha256Hex(canonicalJsonV3(stored));
}

/** SHA-256 hex digest of a redacted ScanReportV3. */
export function reportV3Digest(report: ScanReportV3): string {
  return snapshotRedactedReportV3(report).digest;
}

/** Keep the exact immutable JSON hashed for a report available across an async cache lookup. */
export function snapshotRedactedReportV3(report: ScanReportV3): { canonical: string; digest: string } {
  return snapshotStoredReportV3(redactScanReportV3(report));
}

/** Read the existing identity without passing historical evidence back through a newer writer. */
export function snapshotStoredReportV3(report: ScanReportV3): { canonical: string; digest: string } {
  const canonical = canonicalJsonV3(report);
  return { canonical, digest: sha256Hex(canonical) };
}

/**
 * Persistence-boundary guard: verify no raw sentinel or raw query string
 * survived into the serialized report JSON.
 */
function assertCleanUrlField(url: string | null | undefined, label: string): void {
  if (!url) return;
  if (url.includes("?") || url.includes("#")) {
    throw new Error(`Refusing to persist ScanReportV3: unredacted query/fragment in ${label}`);
  }
}

function assertCleanProseUrls(text: string | null | undefined, label: string): void {
  if (!text) return;
  const urls = text.match(URL_IN_PROSE_RE) ?? [];
  for (const u of urls) assertCleanUrlField(u, label);
}

export function assertNoUnredactedSecretsV3(report: ScanReportV3, sentinels: readonly string[] = []): void {
  const serialized = JSON.stringify(report);
  const serializedLower = sentinels.length > 0 ? serialized.toLowerCase() : "";
  for (const sentinel of sentinels) {
    if (sentinel && (serialized.includes(sentinel) || serializedLower.includes(sentinel.toLowerCase()))) {
      throw new Error("Refusing to persist ScanReportV3: active probe sentinel leaked into report payload");
    }
  }
  for (const re of FORBIDDEN_SEED_SECRET_PATTERNS_V3) {
    if (re.test(serialized)) {
      throw new Error("Refusing to persist ScanReportV3: matched forbidden secret pattern");
    }
  }
  assertCleanUrlField(report.targetUrl, "targetUrl");
  assertCleanUrlField(report.finalUrl, "finalUrl");
  for (const h of report.highlights) {
    assertCleanProseUrls(h.title, `highlight ${h.id} title`);
    assertCleanProseUrls(h.detail, `highlight ${h.id}`);
  }
  for (const arm of [report.leadArm, ...report.comparisonArms]) {
    assertCleanUrlField(arm.finalUrl, `arm ${arm.armId} finalUrl`);
    assertCleanUrlField(arm.policy?.url, `arm ${arm.armId} policy.url`);
    for (const claim of [...(arm.policy?.claims ?? []), ...(arm.policy?.passagesForReview ?? [])]) {
      assertCleanProseUrls(claim.quote, `arm ${arm.armId} policy.claims.quote`);
    }
    assertCleanUrlField(arm.consent.interaction.frameUrl, `arm ${arm.armId} consent.interaction.frameUrl`);
    assertCleanProseUrls(arm.consent.interaction.selector, `arm ${arm.armId} consent.interaction.selector`);
    assertCleanProseUrls(arm.consent.interaction.matchedText, `arm ${arm.armId} consent.interaction.matchedText`);
    for (const req of arm.network) {
      assertCleanUrlField(req.url, `request URL ${req.id}`);
      for (const headers of [req.requestHeaders, req.responseHeaders]) {
        for (const [name, value] of Object.entries(headers ?? {})) {
          if (typeof value === "string") assertCleanProseUrls(value, `request ${req.id} header ${name}`);
        }
      }
      for (const hop of req.redirectChain) assertCleanUrlField(hop, `request ${req.id} redirectChain`);
      assertCleanUrlField(req.shields.rewrittenUrl, `request ${req.id} shields.rewrittenUrl`);
      assertCleanUrlField(req.initiator?.scriptUrl, `request ${req.id} initiator.scriptUrl`);
      for (const frame of req.initiator?.callStack ?? []) {
        assertCleanUrlField(frame.url, `request ${req.id} callStack`);
        assertCleanProseUrls(frame.functionName, `request ${req.id} callStack.functionName`);
      }
    }
    for (const ws of arm.websockets) assertCleanUrlField(ws.url, `websocket ${ws.id}`);
    for (const sw of arm.serviceWorkers) {
      assertCleanUrlField(sw.scope, "serviceWorker.scope");
      assertCleanUrlField(sw.scriptUrl, "serviceWorker.scriptUrl");
    }
    for (const cookie of arm.cookies) {
      assertCleanUrlField(cookie.partitionKey, `arm ${arm.armId} cookie.partitionKey`);
      if (keyPathEnd(cookie.name) >= 0) throw new Error("Refusing to persist ScanReportV3: unredacted query/fragment in cookie.name");
      assertCleanProseUrls(cookie.name, `arm ${arm.armId} cookie.name`);
    }
    for (const entry of arm.storage) {
      assertCleanUrlField(entry.origin, `arm ${arm.armId} storage.origin`);
      if (keyPathEnd(entry.keyOrStore) >= 0) throw new Error("Refusing to persist ScanReportV3: unredacted query/fragment in entry.keyOrStore");
      assertCleanProseUrls(entry.keyOrStore, `arm ${arm.armId} storage.keyOrStore`);
    }
    for (const fp of arm.fingerprinting) {
      for (const [k, v] of Object.entries(fp.evidence)) {
        if (typeof v === "string") {
          assertCleanProseUrls(v, `arm ${arm.armId} fingerprinting.${fp.kind}.${k}`);
        } else if (Array.isArray(v)) {
          for (const item of v) {
            if (typeof item === "string") {
              assertCleanProseUrls(item, `arm ${arm.armId} fingerprinting.${fp.kind}.${k}`);
            }
          }
        }
      }
    }
    for (const beacon of arm.beacons) {
      for (const ev of beacon.events) {
        assertCleanProseUrls(ev, `arm ${arm.armId} beacon.events`);
      }
      for (const gcm of beacon.consentModeSignals) {
        if (gcm.gcs && !VALID_GCS_RE.test(gcm.gcs)) {
          throw new Error("Refusing to persist ScanReportV3: invalid raw gcs token in beacon");
        }
      }
    }
    for (const gcm of arm.consent.verification.googleConsentMode) {
      if (gcm.gcs && !VALID_GCS_RE.test(gcm.gcs)) {
        throw new Error("Refusing to persist ScanReportV3: invalid raw gcs token in consent verification");
      }
    }
  }
}

/**
 * Turn a raw `ScanReportV3` into the verified, redacted public-view JSON bytes
 * suitable for static committed seeds under `public/v3/reports/<reportId>.json`.
 */
export function serializePublicSeedReportV3(rawReport: ScanReportV3): {
  report: ScanReportV3;
  serialized: string;
} {
  // As in live scans, remove URL parameters and tokens before composing
  // bounded prose. Otherwise a long query can displace the finding on save
  // even though the query is gone when the same report is opened again.
  const redacted = redactScanReportV3({ ...rawReport, highlights: [] });
  const clean = toPublicScanReportV3(redacted, "seed");
  clean.highlights = redactHighlights(clean.highlights);
  assertNoUnredactedSecretsV3(clean);
  const schemaIssues = validateScanReportV3(clean);
  if (schemaIssues.length > 0) {
    throw new Error(`Schema validation failed: ${schemaIssues.join("; ")}`);
  }
  return { report: clean, serialized: JSON.stringify(clean) };
}

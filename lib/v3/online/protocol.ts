/** Shared by the public page, the edge gate and the container. No executable
 * plan, selectors, URLs with user data, third-party AI or report-store options. */
import { parseStrictJson } from "../../strict-json";
import { normalizeHttpUrlInput } from "../../url-normalization";
import { bool, check, object, oneOf, text } from "../journey/shape";

export const INVESTIGATION_PATH = "/api/v3/investigate";
export const LEGACY_VERSION = "sbl-online/1";
export const SECOND_VERSION = "sbl-online/2";
export const THIRD_VERSION = "sbl-online/3";
export const FOURTH_VERSION = "sbl-online/4";
const FIFTH_VERSION = "sbl-online/5";
export const SIXTH_VERSION = "sbl-online/6";
export const SEVENTH_VERSION = "sbl-online/7";
export const EIGHTH_VERSION = "sbl-online/8";
export const NINTH_VERSION = "sbl-online/9";
export const TENTH_VERSION = "sbl-online/10";
export const ELEVENTH_VERSION = "sbl-online/11";
export const ONLINE_VERSION = ELEVENTH_VERSION;
// The public form stays on the last supported version while readers and
// the container roll out. Switch only after the provider serves both.
export const WEB_VERSION = TENTH_VERSION;
export const hasParameterReview = (version?: string) => version === ELEVENTH_VERSION;
export const hasPassageTests = (version?: string) => version === TENTH_VERSION || hasParameterReview(version);
export const hasNoticeScope = (version?: string) => version === NINTH_VERSION || hasPassageTests(version);
export const hasContextRequests = (version?: string) => version === EIGHTH_VERSION || hasNoticeScope(version);
export const hasNetworkAccounting = (version?: string) => version === SEVENTH_VERSION || hasContextRequests(version);
export const hasPartialFields = (version: string | undefined) => version === SIXTH_VERSION || hasNetworkAccounting(version);
const locatedVersions = [FOURTH_VERSION, FIFTH_VERSION, SIXTH_VERSION, SEVENTH_VERSION, EIGHTH_VERSION, NINTH_VERSION, TENTH_VERSION, ELEVENTH_VERSION] as const;
export const signedVersions = [SECOND_VERSION, THIRD_VERSION, ...locatedVersions] as const;
export const hasLocation = (version: string) => locatedVersions.some(v => v === version);
export const hasReview = (version: string) => version === THIRD_VERSION || hasLocation(version);
// The ingress marker versions edge admission, independently of the study.
export const ADMISSION_VERSION = "sbl-online/1";
export const ADMISSION_HEADER = "x-sbl-investigation-admitted";
export const ADMISSION_BUILD_HEADER = "x-sbl-investigation-build";
export const SLOT_REFUSAL_HEADER = "x-sbl-investigation-refused-before-start";
export const VISIT_LIMIT = 52;
// Without choices, at most seven discovery pages, two rounds of three
// conditions on two pages, two header-only conditions on each page and
// one follow-up pair. Markers can add one visit per chosen page.
export function visitCeiling(choices: boolean, markers: boolean) {
  return choices ? VISIT_LIMIT : 7 + 2 * 3 * 2 + 2 * 2 + 2 + (markers ? 2 : 0);
}
export const RUN_MS = 12 * 60_000;
export const FORWARD_MS = RUN_MS + 60_000;
export const CLIENT_MS = FORWARD_MS + 30_000;
export const FILE_BYTES = 8 * 1024 * 1024;
// A single capture is bounded separately so a malformed upstream line
// cannot consume the entire study budget before the edge validates it.
export const ISSUER_FRAME_BYTES = 1024 * 1024;
export const STREAM_BYTES = FILE_BYTES + 128 * 1024;
export const INVESTIGATION_COST = 3;
export const INVESTIGATION_LIMITS = { clientDay: 4, worldDay: 32, clientMinutes: 10 } as const;

export const siteMessage = "Enter a public website domain without paths, query strings, ports or account details.";

// Keep HTTP explicit, and require the canonical serialized origin on the wire.
// Permit international domains after the URL parser's IDNA conversion.
export function websiteOrigin(input: string): string | null {
  if (input.length > 512) return null;
  const value = input.trim();
  if (!/^(?:https?:\/\/)?[\p{L}\p{M}\p{Nd}.-]+\/?$/iu.test(value)) return null;
  const parsed = normalizeHttpUrlInput(value);
  if (!parsed.ok) return null;
  const { hostname, origin } = parsed.url;
  if (hostname.length > 253 || !/\.[a-z][a-z0-9-]+$/.test(hostname) ||
    /(?:^|\.)(?:localhost|local|internal|invalid|example|test|home|onion|arpa|lan)$/i.test(hostname) ||
    !hostname.split(".").every(s => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s))) return null;
  return origin;
}

export function readOrigin(x: unknown) {
  check(typeof x === "string" && websiteOrigin(x) === x);
  return x;
}

export const requestId = text(/^[a-f0-9]{32}$/);
const fields = {
  requestId, origin: readOrigin,
  authorized: (input: unknown) => { check(input === true); return true as const; },
  choices: bool, markers: bool
};
const legacy = object({ version: oneOf(LEGACY_VERSION), ...fields });
const current = object({ version: oneOf(...signedVersions), ...fields, repeat: bool });
const american = object({ version: oneOf(...locatedVersions), ...fields, repeat: bool, requireUS: fields.authorized });
export type Intent = ReturnType<typeof legacy> | ReturnType<typeof current> | ReturnType<typeof american>;
export function readIntent(input: unknown): Intent {
  if (input && typeof input === "object" && "version" in input && input.version === LEGACY_VERSION) return legacy(input);
  const intent = input && typeof input === "object" && Object.hasOwn(input, "requireUS") ? american(input) : current(input);
  check(!intent.repeat || intent.choices);
  check(!intent.choices || intent.origin.startsWith("https://"));
  return intent;
}
export const requiresUS = (intent: Intent) => "requireUS" in intent && intent.requireUS === true;
export const repeats = (intent: Intent) => intent.version !== LEGACY_VERSION && intent.repeat;

export function parseInvestigation(body: string) {
  try {
    const value = parseStrictJson(body, 4096);
    check(value && typeof value === "object" && !Array.isArray(value));
    const { turnstileToken = "", ...rest } = value as Record<string, unknown>;
    check(typeof turnstileToken === "string" && turnstileToken.length <= 2048);
    const intent = readIntent(rest);
    return { ok: true, intent, raw: { ...intent, turnstileToken } } as const;
  } catch {
    return {
      ok: false, message: "Invalid investigation request. Review the site and permissions, then try again.",
      status: 400, cause: "request-rejected"
    } as const;
  }
}

/** Shared by the public page, the edge gate and the container. No executable
 * plan, selectors, URLs with user data, third-party AI or report-store options. */
import { parseStrictJson } from "../../strict-json";
import { normalizeHttpUrlInput } from "../../url-normalization";
import { bool, check, object, oneOf, text } from "../journey/shape";

export const INVESTIGATION_PATH = "/api/v3/investigate";
export const ONLINE_VERSION = "sbl-online/1";
export const ADMISSION_HEADER = "x-sbl-investigation-admitted";
export const VISIT_LIMIT = 52;
export const RUN_MS = 12 * 60_000;
export const FORWARD_MS = RUN_MS + 60_000;
export const CLIENT_MS = FORWARD_MS + 30_000;
export const FILE_BYTES = 8 * 1024 * 1024;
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
export const readIntent = object({
  version: oneOf(ONLINE_VERSION), requestId, origin: readOrigin,
  authorized: (input: unknown) => { check(input === true); return true as const; },
  choices: bool, markers: bool
});
export type Intent = ReturnType<typeof readIntent>;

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

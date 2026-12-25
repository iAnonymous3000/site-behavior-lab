/**
 * Pure, client-safe URL and Turnstile request helpers for Site Behavior Lab v3.
 *
 * Keeps static GitHub Pages (`sitebehavior.org`) seamlessly wired to the live
 * Cloudflare Containers scanner origin (`scan.sitebehavior.org`), while keeping
 * same-origin deployments (`scan.sitebehavior.org` and local dev) relative.
 */

import { INVALID_SCAN_URL_MESSAGE, normalizeScanUrl } from "../scan-prefill";
import type { ComparisonAxisV3, ConsentModeV3, ScanDeviceV3, ScanRegionIdV3, ShieldsModeV3 } from "./schema";

export type V3ClientLocationConfig = {
  staticExport: boolean;
  scanApiBase: string;
  basePath?: string;
};

export type V3ScannerHealthSummary = {
  reachable: boolean;
  scansAvailable: boolean;
  authenticated: boolean;
  turnstileRequired: boolean;
};

function normalizeBase(base: string): string {
  return base.trim().replace(/\/+$/, "");
}

function ensureLeadingSlash(path: string): string {
  return path.startsWith("/") ? path : `/${path}`;
}

/** Resolve a v3 REST API path (`/api/...`) against an optional cross-origin scanner base. */
export function resolveV3ApiUrl(path: string, scanApiBase: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const normalizedPath = ensureLeadingSlash(path);
  const base = normalizeBase(scanApiBase);
  return base ? `${base}${normalizedPath}` : normalizedPath;
}

/**
 * Resolve a dynamic server-rendered v3 route (`/v3/reports/:id`, `/v3/sites/:domain`).
 * Static GitHub Pages excludes these dynamic routes, so they target the live
 * scanner origin when `staticExport` and `scanApiBase` are both active.
 */
export function resolveV3DynamicPageUrl(path: string, config: V3ClientLocationConfig): string {
  if (/^https?:\/\//i.test(path)) return path;
  const normalizedPath = ensureLeadingSlash(path);
  const base = normalizeBase(config.scanApiBase);
  if (config.staticExport && base) {
    return `${base}${normalizedPath}`;
  }
  return normalizedPath;
}

/** Resolve a static v3 route (`/`, `/v3/explorer/`, `/v3/catalog/`) with optional basePath. */
export function resolveV3StaticPageUrl(path: string, basePath = ""): string {
  if (/^https?:\/\//i.test(path)) return path;
  const normalizedPath = ensureLeadingSlash(path);
  const prefix = basePath && basePath !== "/" ? ensureLeadingSlash(basePath).replace(/\/+$/, "") : "";
  return `${prefix}${normalizedPath}`;
}

/** Only a bundled example has a static summary. Live shares and additional
 * reports in the scanner index need their original serving origin. */
export function publishedSummaryUrl(reportId: string, basePath = ""): string {
  return resolveV3StaticPageUrl(`/v3/summaries/${encodeURIComponent(reportId)}/report.md`, basePath);
}

/** Published examples ship as JSON even on an offline static export. */
export function publishedReportLink(reportId: string, config: V3ClientLocationConfig): {
  href: string;
  jsonOnly: boolean;
} {
  const path = `/v3/reports/${encodeURIComponent(reportId)}`;
  const jsonOnly = config.staticExport && !normalizeBase(config.scanApiBase);
  return {
    href: jsonOnly
      ? resolveV3StaticPageUrl(`${path}.json`, config.basePath)
      : resolveV3DynamicPageUrl(path, config),
    jsonOnly
  };
}

/** Build fetch headers for `POST /api/v3/scan`, forwarding Turnstile & access tokens when present. */
export function buildV3ScanHeaders(options: {
  turnstileToken?: string;
  accessToken?: string;
}): Record<string, string> {
  const headers: Record<string, string> = {
    "content-type": "application/json"
  };
  const turnstile = options.turnstileToken?.trim();
  if (turnstile) {
    headers["cf-turnstile-response"] = turnstile;
  }
  const access = options.accessToken?.trim();
  if (access) {
    if (/[\x00\r\n]|[^\x00-\xff]/.test(access)) {
      throw new Error("The access key holds a character a request cannot carry, so nothing was sent. Enter the key again.");
    }
    headers["x-site-behavior-lab-access-token"] = access;
  }
  return headers;
}

/**
 * The address a /v3 scan form may send, by the home form's own rule
 * (normalizeScanUrl): the query string and fragment are removed before the
 * request leaves the browser, and an address carrying credentials, or one that
 * does not parse as a public http(s) page, is not sent at all. The privacy page
 * promises this for every scan form; the /v3 forms used to post the address as
 * typed. lib/url-normalization.ts is deliberately not used here: the command
 * line tool and the Action rely on its different rule.
 */
export function prepareV3FormScanUrl(raw: string): { ok: true; url: string } | { ok: false; error: string } {
  const url = normalizeScanUrl(raw);
  return url ? { ok: true, url } : { ok: false, error: INVALID_SCAN_URL_MESSAGE };
}

/** Build JSON payload for `POST /api/v3/scan`. */
export type V3ClientScanBody = {
  url: string;
  device: ScanDeviceV3;
  region: ScanRegionIdV3;
  comparisons: readonly ComparisonAxisV3[];
  gpcEnabled?: boolean;
  activeInputProbe?: boolean;
  shieldsMode?: ShieldsModeV3;
  consentMode?: ConsentModeV3;
  turnstileToken?: string;
};

export function buildV3ScanBody(options: V3ClientScanBody) {
  const turnstile = options.turnstileToken?.trim();
  return {
    url: options.url.trim(),
    device: options.device,
    region: options.region,
    comparisons: [...options.comparisons],
    activeInputProbe: options.activeInputProbe === true,
    ...(options.gpcEnabled !== undefined ? { gpcEnabled: options.gpcEnabled } : {}),
    ...(options.shieldsMode !== undefined ? { shieldsMode: options.shieldsMode } : {}),
    ...(options.consentMode !== undefined ? { consentMode: options.consentMode } : {}),
    ...(turnstile ? { turnstileToken: turnstile } : {})
  };
}

/** Parse `/api/health` into v3 client gating posture. */
export function parseV3ScannerHealth(payload: unknown): V3ScannerHealthSummary {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return {
      reachable: false,
      scansAvailable: false,
      authenticated: false,
      turnstileRequired: false
    };
  }
  const obj = payload as Record<string, unknown>;
  return {
    reachable: obj.ok === true,
    scansAvailable: obj.ok === true && obj.status !== "error" && obj.scansAvailable === true,
    authenticated: obj.authenticated === true,
    turnstileRequired: obj.turnstile === true
  };
}

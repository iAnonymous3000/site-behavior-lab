import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { parse as parseDomain } from "tldts";
import contract from "../tools/adblock-wasm/reproducibility-contract.json";
import lists from "./adblock-wasm/brave-default-filters.meta.json";
import { NODE_ADBLOCK_ENGINE_VERSION } from "./legacy-methodology";

// Server-only: loads Brave's adblock engine (vendored WASM) plus the vendored
// Brave default filter lists, and answers "would Brave Shields block this
// request?" at request level. Falls back to null (curated labels only) if the
// wasm cannot be loaded in the current runtime.

function resolveAdblockDir(): string {
  const rel = path.join("lib", "adblock-wasm");
  const cwdDir = path.join(process.cwd(), rel);
  if (existsSync(path.join(cwdDir, "brave-default-filters.txt.gz"))) return cwdDir;
  if (typeof __dirname === "string") {
    let dir = __dirname;
    for (let i = 0; i < 8; i += 1) {
      const candidate = path.join(dir, rel);
      if (existsSync(path.join(candidate, "brave-default-filters.txt.gz"))) return candidate;
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return cwdDir;
}

const ADBLOCK_DIR = resolveAdblockDir();

type AdblockEngineLike = {
  check(url: string, sourceUrl: string, requestType: string): boolean;
  checkWithMethod(url: string, sourceUrl: string, requestType: string, method: string): boolean;
  checkDetailed?(url: string, sourceUrl: string, requestType: string, method: string): string;
  sourceCount?(): number;
  skipCnameForDocument?(url: string): boolean;
};

export type AdblockDetailedResult = {
  shouldBlock: boolean;
  shouldBlockStandard: boolean;
  shouldBlockAggressive: boolean;
  matched: boolean;
  isThirdParty: boolean;
  important: boolean;
  filter: string | null;
  filterList: string | null;
  filterLine: number | null;
  exception: string | null;
  exceptionList: string | null;
  redirect: string | null;
  rewrittenUrl: string | null;
};

export type AdblockListMeta = {
  source: string;
  lists: number;
  fetchedAt: string;
  manifestDigest: string;
};

export type AdblockEngineStatus =
  | (AdblockListMeta & {
      active: true;
      engine: "loaded";
      version: typeof NODE_ADBLOCK_ENGINE_VERSION;
      engineVersion: typeof NODE_ADBLOCK_ENGINE_VERSION;
    })
  | {
      active: false;
      engine: "unavailable";
      source?: string;
      lists?: number;
      fetchedAt?: string;
      manifestDigest?: string;
    };

// Playwright resourceType -> adblock-rust request type. Every value Playwright's
// Chromium backend can report is an explicit key here, so a resource type that
// adblock-rust models separately can never reach the engine as `other` by
// accident. lib/adblock-engine.test.ts derives that vocabulary from the pinned
// playwright-core and fails when it grows.
export const REQUEST_TYPE_MAP: Record<string, string> = {
  document: "document",
  stylesheet: "stylesheet",
  image: "image",
  media: "media",
  font: "font",
  script: "script",
  xhr: "xmlhttprequest",
  fetch: "xmlhttprequest",
  websocket: "websocket",
  ping: "ping",
  eventsource: "other",
  manifest: "other",
  texttrack: "other",
  cspreport: "other",
  other: "other"
};

/**
 * Playwright reports `document` for a navigation in ANY frame, while
 * adblock-rust separates the top-level `document` from a nested `subdocument`.
 * Collapsing both to `document` evaluated `$document` and `$subdocument` filter
 * options against the wrong request type on every site that loads a
 * third-party iframe, which moves the published Shields matched and blocked
 * counts. Callers that can see the frame pass `subFrame`.
 *
 * The same fold hid a second type: Playwright reports `ping` for
 * `navigator.sendBeacon()` and for `<a ping>` navigations, and adblock-rust has
 * a real `Ping` request type (spelled `$ping`, with `$beacon` as its alias).
 * Typing those requests `other` evaluated every beacon against the wrong
 * request type, so no `$ping` rule in the vendored Brave lists could ever
 * match, the beacon channel was reported as unmatched by Shields, and block
 * simulation left the beacon un-aborted. `cspreport` maps to `other` on
 * purpose: the vendored lists carry no CSP-report rules, and this engine build
 * matches nothing at all for a request typed `csp_report`, not even a rule with
 * no type option, so routing CSP reports there would lose the `$other` rules
 * that can catch them today.
 */
export function mapRequestType(resourceType: string, options?: { subFrame?: boolean }): string {
  const mapped = REQUEST_TYPE_MAP[resourceType] ?? "other";
  return mapped === "document" && options?.subFrame === true ? "subdocument" : mapped;
}

// webpack (the Next server bundle) replaces __non_webpack_require__ with Node's
// real require; outside webpack we fall back to eval("require"). Either way this
// loads the vendored wasm-pack glue and its sibling .wasm from disk at runtime,
// instead of letting the bundler rewrite the require into its own module map.
declare const __non_webpack_require__: NodeRequire;

function vendorRequire(): NodeRequire {
  return typeof __non_webpack_require__ === "function"
    ? __non_webpack_require__
    : (eval("require") as NodeRequire);
}

type AdblockWasmGlue = {
  AdblockEngine: {
    newWithDebug: (rules: string) => AdblockEngineLike;
  };
};

function verifyBytes(bytes: Buffer, pin: { bytes: number; sha256: string } | undefined) {
  if (!pin || bytes.length !== pin.bytes || createHash("sha256").update(bytes).digest("hex") !== pin.sha256) {
    throw new Error("Adblock snapshot integrity check failed.");
  }
}

function readDesktopRules(): string {
  const gz = readFileSync(path.join(ADBLOCK_DIR, "brave-default-filters.txt.gz"));
  if (gz.length !== lists.gzipBytes) throw new Error("Incorrect filter bundle length.");
  const bytes = gunzipSync(gz, { maxOutputLength: lists.rawBytes });
  verifyBytes(bytes, { bytes: lists.rawBytes, sha256: lists.rulesDigest });
  const rules = bytes.toString("utf8");
  const headers = [...rules.matchAll(/^! ===== source: (https:\/\/\S+) =====\n/gm)];
  if (headers.length !== lists.sourceCount) throw new Error("Unexpected number of filter sources.");
  // Keep the original source indices and line numbers for attribution.
  return headers.map(([marker, url], i) => {
    if (url !== lists.sources[i].url) throw new Error("Unexpected filter source order.");
    if (/\/brave-(?:android|ios)-specific\.txt$/.test(url)) return marker;
    return rules.slice(headers[i].index, headers[i + 1]?.index);
  }).join("");
}

// The pinned snapshot contains only document-domain exceptions to $cname.
// They suppress the additional filter lookup, never the DNS observation.
function cnameExceptions(rules: string) {
  const hosts = new Set<string>();
  const entities = new Set<string>();
  for (const [, host] of rules.matchAll(/^@@\|\|([a-z0-9.-]+(?:\.\*)?)\^\$cname\r?$/gm)) {
    if (host.endsWith(".*")) entities.add(host.slice(0, -2));
    else hosts.add(host);
  }
  return (documentUrl: string) => {
    const host = URL.parse(documentUrl)?.hostname.toLowerCase().replace(/\.$/, "");
    if (!host) return false;
    for (const exception of hosts) if (host === exception || host.endsWith(`.${exception}`)) return true;
    // Restrict the entity shorthand to recognized registry suffixes.
    // A user-controlled name under a hosting service is not the entity.
    const domain = parseDomain(host, { allowPrivateDomains: true });
    return domain.isIcann === true && !domain.isPrivate && entities.has(domain.domainWithoutSuffix ?? "");
  };
}

function loadDesktopEngine(): AdblockEngineLike | null {
  try {
    for (const name of ["sbl_adblock_wasm.js", "sbl_adblock_wasm_bg.wasm"]) {
      const pin = contract.outputs.find(file => file.path === `lib/adblock-wasm/${name}`);
      verifyBytes(readFileSync(path.join(ADBLOCK_DIR, name)), pin);
    }
    const glue = vendorRequire()(path.join(ADBLOCK_DIR, "sbl_adblock_wasm.js")) as AdblockWasmGlue;
    const rules = readDesktopRules();
    const engine = glue.AdblockEngine.newWithDebug(rules);
    if (!engine.checkDetailed || engine.sourceCount?.() !== lists.sourceCount) return null;
    engine.skipCnameForDocument = cnameExceptions(rules);
    return engine;
  } catch {
    return null;
  }
}

// Next can bundle this module into multiple server chunks. The boolean and
// detailed APIs share one verified ruleset and one WASM heap across chunks.
const ENGINE = Symbol.for(`sbl.adblock.desktop.v1.${lists.rulesDigest}.${contract.outputs.map(o => o.sha256).join(".")}`);
const processCache = globalThis as typeof globalThis & { [ENGINE]?: Promise<AdblockEngineLike | null> };

export function getAdblockEngine(): Promise<AdblockEngineLike | null> {
  // A failed load denies this attempt. Recheck the pins on a later call,
  // still sharing the same load among concurrent callers.
  return processCache[ENGINE] ??= Promise.resolve().then(() => {
    const engine = loadDesktopEngine();
    if (!engine) delete processCache[ENGINE];
    return engine;
  });
}

export function getDetailedAdblockEngine(): Promise<AdblockEngineLike | null> {
  return getAdblockEngine();
}

const EMPTY_DETAILED_RESULT: AdblockDetailedResult = {
  shouldBlock: false,
  shouldBlockStandard: false,
  shouldBlockAggressive: false,
  matched: false,
  isThirdParty: false,
  important: false,
  filter: null,
  filterList: null,
  filterLine: null,
  exception: null,
  exceptionList: null,
  redirect: null,
  rewrittenUrl: null
};

export function checkAdblockDetailed(
  engine: AdblockEngineLike | null,
  url: string,
  sourceUrl: string,
  requestType: string,
  method = "GET"
): AdblockDetailedResult {
  if (!engine) return { ...EMPTY_DETAILED_RESULT };
  if (typeof engine.checkDetailed === "function") {
    try {
      const parsed = JSON.parse(engine.checkDetailed(url, sourceUrl, requestType, method)) as Partial<AdblockDetailedResult>;
      return {
        shouldBlock: Boolean(parsed.shouldBlock),
        shouldBlockStandard: Boolean(parsed.shouldBlockStandard),
        shouldBlockAggressive: Boolean(parsed.shouldBlockAggressive),
        matched: Boolean(parsed.matched),
        isThirdParty: Boolean(parsed.isThirdParty),
        important: Boolean(parsed.important),
        filter: typeof parsed.filter === "string" ? parsed.filter : null,
        filterList: typeof parsed.filterList === "string" ? parsed.filterList : null,
        filterLine: typeof parsed.filterLine === "number" ? parsed.filterLine : null,
        exception: typeof parsed.exception === "string" ? parsed.exception : null,
        exceptionList: typeof parsed.exceptionList === "string" ? parsed.exceptionList : null,
        redirect: typeof parsed.redirect === "string" ? parsed.redirect : null,
        rewrittenUrl: typeof parsed.rewrittenUrl === "string" ? parsed.rewrittenUrl : null
      };
    } catch {
      // Fall back to boolean check below.
    }
  }
  const blocked = engine.checkWithMethod(url, sourceUrl, requestType, method);
  return {
    ...EMPTY_DETAILED_RESULT,
    shouldBlock: blocked,
    shouldBlockStandard: blocked,
    shouldBlockAggressive: blocked,
    matched: blocked
  };
}

/** Compact display label for a Brave filter list URL (e.g. `easyprivacy.txt`). */
export function shortFilterListName(listUrl: string | null | undefined): string | null {
  if (!listUrl) return null;
  if (listUrl === "custom") return "custom";
  try {
    const parsed = new URL(listUrl);
    const parts = parsed.pathname.split("/").filter(Boolean);
    const file = parts[parts.length - 1];
    if (!file) return parsed.hostname;
    if (parsed.pathname.includes("/uAssets/")) return `uBlock/${file}`;
    if (parsed.pathname.includes("/brave/adblock-lists/")) return `Brave/${file}`;
    return file;
  } catch {
    return listUrl;
  }
}

export function adblockListMeta(): AdblockListMeta | null {
  try {
    const meta = lists;
    if (
      !Number.isSafeInteger(meta.sourceCount) ||
      meta.sourceCount <= 0 ||
      typeof meta.fetchedAt !== "string" ||
      !/^[a-f0-9]{64}$/.test(meta.manifestDigest)
    ) {
      return null;
    }
    return {
      source: "Brave default ad-block lists",
      lists: meta.sourceCount,
      fetchedAt: meta.fetchedAt,
      manifestDigest: meta.manifestDigest
    };
  } catch {
    return null;
  }
}

export async function adblockEngineStatus(getEngine = getAdblockEngine): Promise<AdblockEngineStatus> {
  const meta = adblockListMeta();
  const engine = await getEngine();
  if (engine) {
    return {
      active: true,
      engine: "loaded",
      version: NODE_ADBLOCK_ENGINE_VERSION,
      engineVersion: NODE_ADBLOCK_ENGINE_VERSION,
      source: meta?.source ?? "Brave default ad-block lists",
      lists: meta?.lists ?? 0,
      fetchedAt: meta?.fetchedAt ?? "unknown",
      manifestDigest: meta?.manifestDigest ?? "unknown"
    };
  }

  return {
    active: false,
    engine: "unavailable",
    source: meta?.source,
    lists: meta?.lists,
    fetchedAt: meta?.fetchedAt,
    manifestDigest: meta?.manifestDigest
  };
}

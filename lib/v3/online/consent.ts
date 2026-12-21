import { parseStrictJson } from "../../strict-json";
import { isRecord } from "../../guards";
import { cookieBotFieldsV3 } from "../consent-cookie";
import { choiceSaved, type Snapshot } from "../journey/evidence";
import type { Variant } from "../journey/plan";
import type { Source } from "./record";

type Pair = { name: string; value: string };
type State = { analytics: boolean | null; preference: boolean | null; optOut: boolean | null; source: Source | null };

// A default denial is not a recorded choice. Require the action flag
// and a consistent closed set of categories. Never retain the consent ID.
function cookieYes(input: string): State | null {
  const keys = new Map<string, string>();
  for (const part of input.split(",")) {
    const m = /^(consentid|consent|action|necessary|functional|analytics|performance|advertisement|other):([A-Za-z0-9_+/=-]{1,256})$/.exec(part);
    if (!m || keys.has(m[1]) || m[1] !== "consentid" && !/^(yes|no)$/.test(m[2])) return null;
    keys.set(m[1], m[2]);
  }
  if (keys.get("necessary") !== "yes" || keys.get("action") !== "yes" || !keys.has("analytics") ||
      !keys.has("consent") || !keys.has("advertisement") || !keys.has("performance")) return null;
  const allowed = keys.get("analytics") === "yes";
  if (allowed !== (keys.get("consent") === "yes")) return null;
  if (!allowed && ["advertisement", "performance", "functional", "other"].some(k => keys.get(k) === "yes")) return null;
  return { analytics: allowed, preference: null, optOut: null, source: "cookieyes" };
}

function decodePreference({ name, value }: Pair, extended: boolean, dismissed: boolean, closed: boolean): State | null {
  if (value.length > 4096 || name.length > 128) return null;
  const k = name.toLowerCase();
  let v: string;
  try { v = decodeURIComponent(value); } catch { return null; }
  if (/(?:^|[-_])(?:(?:first|1st)[-_]party[-_])?(?:analytics|data|telemetry)[-_]opt[-_]?out$/.test(k) &&
    /^(?:true|false|1|0)$/.test(v)) {
    return { optOut: v === "true" || v === "1", analytics: null, preference: null, source: "opt-out" };
  }
  if (/^(?:analytics[-_]consent|consent[-_]analytics|analytics[-_]storage)$/.test(k) &&
    /^(?:denied|granted|true|false|0|1|no|yes|off|on)$/i.test(v)) {
    return { analytics: /^(?:granted|true|1|yes|on)$/i.test(v), preference: null, optOut: null, source: "explicit" };
  }
  if (extended && name === "cookieyes-consent") return cookieYes(v);
  if (extended && name === "cmplz_statistics" && dismissed && /^(allow|deny)$/.test(v)) {
    return { analytics: v === "allow", preference: null, optOut: null, source: "complianz" };
  }
  if (k === "optanonconsent") {
    // A numbered group does not establish its purpose. Only a dedicated
    // reject-all trial can use an all-but-C0001-off transition. Never
    // translate a group number to analytics or a wire-level refusal.
    const params = new URLSearchParams(value);
    const groups = params.getAll("groups");
    const counts = params.getAll("interactionCount");
    if (groups.length !== 1 || !closed || counts.length !== 1 || !/^[1-9]\d{0,8}$/.test(counts[0])) return null;
    const pairs = groups[0].split(",");
    if (!pairs.includes("C0001:1") || !pairs.some(p => /^C\d{4}:0$/.test(p)) ||
      new Set(pairs).size !== pairs.length ||
      !pairs.every(p => p === "C0001:1" || /^C(?!0001)\d{4}:0$/.test(p))) return null;
    return { analytics: null, preference: null, optOut: null, source: "onetrust" };
  }
  if (k === "cookieconsent" && /^\{[^{}]{1,4094}\}$/.test(v) && !v.includes('"')) {
    const properties = cookieBotFieldsV3(v);
    if (!properties?.has("stamp")) return null;
    const value = properties.get("statistics");
    if (properties.get("necessary") !== "true" || (value !== "true" && value !== "false")) return null;
    const pref = properties.get("preferences");
    return { analytics: value === "true", preference: pref === "true" ? true : pref === "false" ? false : null, optOut: null, source: "cookiebot" };
  }
  if (!/(?:consent|cookie[._-]?(?:settings|prefs?|preferences)|privacy)/.test(k) || !v.startsWith("{")) return null;
  try {
    const parsed = parseStrictJson(v, 4096);
    if (!isRecord(parsed)) return null;
    const flags = (names: string[]) => {
      const keys = names.filter(key => Object.hasOwn(parsed, key));
      return keys.length === 1 && typeof parsed[keys[0]] === "boolean" ? parsed[keys[0]] as boolean : null;
    };
    const analytics = flags(["analytics", "statistics", "analytics_storage"]);
    const preference = flags(["preference", "preferences", "functional"]);
    if (analytics !== null || preference !== null) return { analytics, preference, optOut: null, source: "json" };
  } catch { /* Invalid, truncated or duplicate keys. */ }
  return null;
}

/** Distinguish anonymous site state from a request carrying that state.
 * No values or cookie names leave this reduction. Multiple competing
 * interpretations are not evidence of a saved refusal. */
export function readPreference(items: (Pair & { expires?: number; secure?: boolean })[], telemetry = false, extended = true) {
  const unknown = { state: { analytics: null, preference: null, optOut: null, source: null } as State, lifetime: null, secure: null };
  if (items.length > 256) return unknown;
  const banners = items.filter(item => item.name === "cmplz_banner-status");
  const dismissed = banners.length === 1 && banners[0].value === "dismissed";
  const closures = items.filter(item => item.name === "OptanonAlertBoxClosed");
  const closed = closures.length === 1 && closures[0].value.length <= 64 &&
    /^\d{4}-\d{2}-\d{2}T/.test(closures[0].value) && Number.isFinite(Date.parse(closures[0].value));
  const candidates = items.flatMap(item => {
    const state = decodePreference(item, extended, dismissed, closed);
    return state && (telemetry ? state.optOut !== null : state.analytics !== null || state.preference !== null || state.source === "onetrust")
      ? [{ item, state }] : [];
  });
  if (candidates.length !== 1 || items.filter(x => x.name === candidates[0].item.name).length !== 1) return unknown;
  const { state, item } = candidates[0];
  const lifetime = item.expires && item.expires > 0 && Number.isFinite(item.expires)
    ? Math.min(100_000_000, Math.max(0, Math.round(item.expires - Date.now() / 1000))) : null;
  return { state, lifetime, secure: item.secure ?? null };
}

export function preferenceState(items: Pair[], telemetry = false): State {
  return readPreference(items, telemetry).state;
}

export function carriedRefusal(pairs: string[], extended = true) {
  const items = pairs.flatMap(pair => {
    const i = pair.indexOf("=");
    return i > 0 ? [{ name: pair.slice(0, i), value: pair.slice(i + 1) }] : [];
  });
  const { state } = readPreference(items, false, extended);
  return state.analytics === null ? null : !state.analytics;
}

export function readbackMatches(mode: Variant, snapshot: Snapshot | null, source: Source | null) {
  if (!snapshot || !source) return false;
  if (source === "onetrust") return ["analytics-off", "gpc-analytics-off", "withdraw"].includes(mode) &&
    snapshot.analytics === null;
  return (mode === "telemetry-off") === (source === "opt-out") && choiceSaved(mode, snapshot);
}

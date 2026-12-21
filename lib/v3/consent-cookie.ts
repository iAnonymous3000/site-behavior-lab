// CookieConsent uses an object literal, not JSON. Accept one bounded set of
// scalar fields. Never evaluate a cookie or infer flags from its stamp text.
export function cookieBotFieldsV3(decoded: string) {
  if (!/^\{[^{}]{1,4094}\}$/.test(decoded) || decoded.includes('"')) return null;
  const fields = new Map<string, string>();
  for (const entry of decoded.slice(1, -1).split(",")) {
    const pair = /^([a-zA-Z][\w-]{0,63}):\s*(true|false|\d{1,18}|'[^'\\\r\n,]{0,512}')$/.exec(entry.trim());
    if (!pair || fields.has(pair[1])) return null;
    fields.set(pair[1], pair[2]);
  }
  const stamp = fields.get("stamp");
  if (!stamp || !/^'[^\s']+'$/.test(stamp) || stamp === "'-1'" || fields.get("necessary") !== "true") return null;
  for (const name of ["marketing", "statistics", "preferences"]) {
    const flag = fields.get(name);
    if (flag !== undefined && flag !== "true" && flag !== "false") return null;
  }
  return fields;
}

export const ONE_TRUST_CLOSED = "OptanonAlertBoxClosed";

export function validOneTrustClosureV3(value: string | undefined) {
  if (!value || value.length > 64) return false;
  try {
    const time = decodeURIComponent(value);
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(time)) return false;
    const instant = Date.parse(time);
    return Number.isFinite(instant) && new Date(instant).toISOString().slice(0, 19) === time.slice(0, 19);
  } catch { return false; }
}

// Split the raw query before decoding. An escaped delimiter in a nested
// value cannot introduce a new field. Never publish these site-specific IDs.
export function oneTrustGroupsV3(value: string, closed: boolean): string[] | null {
  if (!closed || value.length > 4096) return null;
  // URLSearchParams tolerates malformed escapes. Reject them before
  // interpreting the original fields, never reparse decoded delimiters.
  try { decodeURIComponent(value); } catch { return null; }
  const params = new URLSearchParams(value);
  const groups = params.getAll("groups");
  const counts = params.getAll("interactionCount");
  if (groups.length !== 1 || counts.length !== 1 || !/^[1-9]\d{0,8}$/.test(counts[0])) return null;
  const pairs = groups[0].split(",");
  const ids = new Set<string>();
  for (const entry of pairs) {
    const match = /^([A-Za-z0-9_.-]{1,128}):[01]$/.exec(entry);
    if (!match || ids.has(match[1])) return null;
    ids.add(match[1]);
  }
  return pairs.length >= 2 ? pairs : null;
}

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
  if (stamp !== undefined && (!/^'[^']+'$/.test(stamp) || stamp === "'-1'")) return null;
  return fields;
}

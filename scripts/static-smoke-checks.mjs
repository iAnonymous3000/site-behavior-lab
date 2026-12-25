const productionScanner = "https://scan.sitebehavior.org";

export function challengeRequired(api, siteKey = process.env.NEXT_PUBLIC_SITE_BEHAVIOR_LAB_TURNSTILE_SITE_KEY) {
  return Boolean(api && (new URL(api).origin === productionScanner ||
    siteKey?.trim()));
}

// Apply the catch-all policy to the loopback server. A self-host can put
// the API on its own origin. Transport security belongs to the HTTPS host.
export function staticHeaders(source, api) {
  const headers = Object.create(null);
  let active = false;
  for (const line of source.split(/\r?\n/)) {
    const text = line.trim();
    if (!text || text.startsWith("#")) continue;
    if (!/^\s/.test(line)) {
      active = text === "/*";
      continue;
    }
    if (!active) continue;
    const colon = text.indexOf(":");
    const name = text.slice(0, colon).trim().toLowerCase();
    if (colon < 1 || Object.hasOwn(headers, name)) throw new Error("Invalid or repeated global static header");
    if (name !== "strict-transport-security") headers[name] = text.slice(colon + 1).trim();
  }
  const csp = headers["content-security-policy"];
  if (!csp) throw new Error("Missing global static Content-Security-Policy");
  if (api) headers["content-security-policy"] = csp.replaceAll(productionScanner, new URL(api).origin);
  return headers;
}

// Never echo arbitrary page error text, request URLs or CSP samples in CI.
export async function watchStaticContext(context, baseUrl) {
  const origin = new URL(baseUrl).origin;
  const problems = new Map();
  const record = key => problems.set(key, (problems.get(key) ?? 0) + 1);
  context.on("weberror", () => record("uncaught browser error"));
  context.on("response", response => {
    if (response.status() >= 400 && new URL(response.url()).origin === origin) {
      record("HTTP " + response.status() + " for " + response.request().resourceType());
    }
  });
  await context.exposeBinding("__reportStaticPolicyFailure", (_, directive) => {
    record("blocked by " + (/^[a-z-]{1,40}$/.test(directive) ? directive : "CSP"));
  });
  await context.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", event => {
      void window.__reportStaticPolicyFailure(event.effectiveDirective);
    });
  });
  return () => {
    if (problems.size) {
      throw new Error("Static browser errors: " + [...problems].map(([key, count]) => key + " (" + count + ")").join(", "));
    }
  };
}

// Match a correction in its own report's summary. A quoted field (including
// an embedded line break) must never be interpreted as the next record.
export function correctionSummaries(csv) {
  const summaries = new Map();
  let width = 0;
  let summary = -1;
  let row = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < csv.length; i++) {
    const char = csv[i];
    if (char === '"') {
      if (quoted && csv[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = !quoted;
    } else if (quoted || (char !== "," && char !== "\n" && char !== "\r")) {
      cell += char;
    } else {
      row.push(cell);
      cell = "";
      if (char === ",") continue;
      if (char === "\r" && csv[i + 1] === "\n") i++;
      if (!width) {
        width = row.length;
        summary = row.indexOf("correction_summary");
        if (row[0] !== "id" || summary < 0) throw new Error("Missing correction or identity column");
      } else {
        if (row.length !== width || !row[0] || summaries.has(row[0])) throw new Error("Malformed or duplicate researcher CSV row");
        summaries.set(row[0], row[summary]);
      }
      row = [];
    }
  }
  if (!width || quoted || row.length || cell) throw new Error("Incomplete researcher CSV export");
  return summaries;
}

export function annotationText(message) {
  return message.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
}

// Shared with readers of stored requests. Route recognition establishes
// neither the content of the payload nor the purpose of the visit.
export function googleCollectionRouteV3(host: string, path: string): "unread" | "ads" | null {
  if (/(?:^|\.)(?:google-analytics\.com|analytics\.google\.com)$/i.test(host) &&
      /\/g\/s\/collect\/?$/i.test(path)) return "unread";
  if (/(?:^|\.)(?:google\.com|googleadservices\.com|doubleclick\.net)$/i.test(host) &&
      /^\/(?:ccm\/(?:s\/)?collect|ccm\/conversion\/\d+|(?:pagead|ccm)\/form-data\/\d+)\/?$/i.test(path)) {
    return "ads";
  }
  return null;
}

/** The route identifies an Ads request. A conversion still needs payload evidence. */
export function googleAdsPathV3(host: string, path: string, method?: string) {
  if (host === "www.google.com") {
    if (method === "POST" && /^\/rmkt\/collect\/\d+\/$/.test(path)) return "remarketing";
    if (method === "GET" && /^\/pagead\/1p-user-list\/\d+\/$/.test(path)) return "user-list";
  }
  if (!/(?:^|\.)(?:googleadservices\.com|doubleclick\.net|google\.com)$/.test(host)) return null;
  const match = /^\/pagead\/(conversion|1p-conversion|viewthroughconversion)\/\d+\/?$/i.exec(path);
  if (!match) return null;
  return match[1].toLowerCase() === "viewthroughconversion" ? "viewthrough" : "conversion";
}

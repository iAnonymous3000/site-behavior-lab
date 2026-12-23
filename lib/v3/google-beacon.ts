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

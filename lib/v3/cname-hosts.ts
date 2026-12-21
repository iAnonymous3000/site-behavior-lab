import { partyKey, partyRegistrableDomain } from "../domain-utils";
import { confirmedWebSocketHostV3, isTrackingServiceCategoryV3, type CnameCloakV3, type NetworkRequestV3, type WebSocketRecordV3 } from "./schema";

function normalizeCnameHostV3(host: string): string {
  return host.trim().toLowerCase().replace(/^\.+|\.+$/g, "");
}

// A www label can itself be the registrable part, including on private suffixes.
function withoutEquivalentWww(host: string): string {
  if (!host.startsWith("www.")) return host;
  const domain = partyRegistrableDomain(host);
  return domain && domain !== host ? host.slice(4) : host;
}

/**
 * Derive the first-party site domain (strip `www.` only above a registrable domain) for apex/`www.`
 * CNAME exclusion from a report's canonical domain or final URL.
 */
export function inferFirstPartySiteDomainV3(input: {
  canonicalDomain?: string | null;
  finalUrl?: string | null;
}): string | null {
  if (input.canonicalDomain) {
    const d = normalizeCnameHostV3(input.canonicalDomain);
    if (d) return withoutEquivalentWww(d);
  }
  if (input.finalUrl) {
    try {
      const host = normalizeCnameHostV3(new URL(input.finalUrl).hostname);
      if (host) return withoutEquivalentWww(host);
    } catch {}
  }
  return null;
}

/**
 * Shared apex and exact `www.<site>` host exclusion rule used by both the CNAME
 * probe and all summary/render/export consumers.
 */
export function isExcludedCnameHostV3(host: string, firstPartyDomain?: string | null): boolean {
  const normalized = normalizeCnameHostV3(host);
  if (!normalized) return true;
  if (!firstPartyDomain) return false;
  const site = normalizeCnameHostV3(firstPartyDomain);
  if (!site) return false;
  const bareSite = withoutEquivalentWww(site);
  return normalized === bareSite || normalized === `www.${bareSite}`;
}

/**
 * Shared CNAME tracking classification: exclude the site apex and exact
 * `www.<site>`, and keep only rows whose target is a tracking category or
 * matched Brave Shields filter lists.
 */
export function isTrackingCnameCloakV3(
  cloak: Pick<CnameCloakV3, "host" | "entity" | "shieldsMatched">,
  firstPartyDomain?: string | null
): boolean {
  if (isExcludedCnameHostV3(cloak.host, firstPartyDomain)) return false;
  return isTrackingServiceCategoryV3(cloak.entity.category) || Boolean(cloak.shieldsMatched);
}

/** Filter CNAME rows through the single shared tracking and apex/`www.` rule. */
export function filterTrackingCnameCloaksV3(
  cloaks: readonly CnameCloakV3[],
  firstPartyDomain?: string | null
): CnameCloakV3[] {
  return cloaks.filter((cloak) => isTrackingCnameCloakV3(cloak, firstPartyDomain));
}

function aliasHost(
  hostname: string,
  firstPartyReg: string | null,
  registrableDomain: (hostname: string) => string
): string | null {
  const host = hostname.trim().toLowerCase().replace(/^\.+|\.+$/g, "");
  if (isExcludedCnameHostV3(host, firstPartyReg)) return null;
  if (firstPartyReg && registrableDomain(host).toLowerCase() !== firstPartyReg) return null;
  return host;
}

/** Distinct eligible alias hosts contacted by a single request and its redirects. */
export function cnameHostsForRequestV3(
  req: NetworkRequestV3,
  firstPartyReg: string | null,
  registrableDomain: (hostname: string) => string = partyKey
): Set<string> {
  const hosts = new Set<string>();
  if (req.fromServiceWorker) return hosts;

  const add = (hostname: string) => {
    const host = aliasHost(hostname, firstPartyReg, registrableDomain);
    if (host) hosts.add(host);
  };
  // A block on the last hop does not undo earlier redirect responses.
  if (!req.shields.blocked && !req.thirdParty) add(req.domain);
  for (const hop of req.redirectChain ?? []) {
    if (typeof hop !== "string") continue;
    let url: URL;
    try {
      url = new URL(hop);
    } catch {
      continue;
    }
    if (url.protocol === "http:" || url.protocol === "https:") add(url.hostname);
  }
  return hosts;
}

/** A socket creation alone may fail. Require a confirmed upgrade or traffic. */
export function cnameHostsForWebSocketsV3(
  sockets: readonly WebSocketRecordV3[],
  firstPartyReg: string,
  registrableDomain: (hostname: string) => string = partyKey
): Set<string> {
  const hosts = new Set<string>();
  for (const socket of sockets) {
    if (socket.thirdParty !== false || !firstPartyReg) continue;
    const endpoint = confirmedWebSocketHostV3(socket);
    const host = endpoint && aliasHost(endpoint, firstPartyReg, registrableDomain);
    if (host) hosts.add(host);
  }
  return hosts;
}

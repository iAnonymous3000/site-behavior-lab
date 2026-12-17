import { partyKey } from "../domain-utils";
import { confirmedWebSocketHostV3, isExcludedCnameHostV3, type NetworkRequestV3, type WebSocketRecordV3 } from "./schema";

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

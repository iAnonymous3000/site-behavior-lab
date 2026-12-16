import { partyKey } from "../domain-utils";
import { isExcludedCnameHostV3, type NetworkRequestV3 } from "./schema";

/** Distinct eligible alias hosts contacted by a single request and its redirects. */
export function cnameHostsForRequestV3(
  req: NetworkRequestV3,
  firstPartyReg: string | null,
  registrableDomain: (hostname: string) => string = partyKey
): Set<string> {
  const hosts = new Set<string>();
  if (req.fromServiceWorker) return hosts;

  const add = (hostname: string) => {
    const host = hostname.trim().toLowerCase().replace(/^\.+|\.+$/g, "");
    if (isExcludedCnameHostV3(host, firstPartyReg)) return;
    if (firstPartyReg && registrableDomain(host).toLowerCase() !== firstPartyReg) return;
    hosts.add(host);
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

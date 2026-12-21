import type { BrowserContext, Cookie } from "playwright";
import { partyRegistrableDomain } from "../domain-utils";

export function crossSiteAncestor(cookie: Cookie) {
  return "_crHasCrossSiteAncestor" in cookie ? cookie._crHasCrossSiteAncestor : undefined;
}

// Playwright applies the URL's path, domain and secure rules, but its
// results can include partitions the top-level document cannot use.
// An absent ancestor bit is insufficient for a partitioned cookie.
export async function topPageCookiesV3(context: BrowserContext, url: string) {
  const { protocol, hostname } = new URL(url);
  if (protocol !== "https:" && protocol !== "http:") throw Error("Missing cookie scope.");
  const site = protocol + "//" + (partyRegistrableDomain(hostname) ?? hostname);
  const cookies = await context.cookies([url]);
  return cookies.filter(c => !c.partitionKey || (c.partitionKey === site && crossSiteAncestor(c) === false));
}

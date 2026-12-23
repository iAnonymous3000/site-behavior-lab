import type { BlockedProxyTarget, PublicScanProxyDiagnostics } from "../public-scan-proxy";

/** Interval counters retain incidents even after the example list fills.
 * An authoritative negative DNS answer or a peer refusing a connection
 * is an observation, not a scanner failure. */
export function proxyCoverage(d: PublicScanProxyDiagnostics, examples: readonly BlockedProxyTarget[] = []) {
  const count = (reason: BlockedProxyTarget["reason"]) =>
    d.blockedTargetCounts?.[reason] ?? examples.filter(item => item.reason === reason).length;
  const exhausted = !!(d.trafficBudget.captureLoss || d.responseByteBudget.captureLoss || d.uploadByteBudget.captureLoss);
  const failures = [
    ["proxy-invalid-upstream-response", d.invalidUpstreamResponseCount],
    ["proxy-upstream-failure", count("local-upstream-failure")],
    ["proxy-header-limit", count("request-header-limit")],
    ["proxy-dns-lookup-failed", count("resolution-failed")]
  ] as const;
  const restrictions = [
    ["proxy-non-public-target-blocked", count("non-public-address")],
    ["proxy-port-blocked", count("blocked-port")],
    ["proxy-upgrade-blocked", count("upgrade-blocked")]
  ] as const;
  const reason = exhausted ? "proxy-capture-limit-reached" :
    [...restrictions, ...failures].find(([, n]) => n > 0)?.[0] ?? null;
  return {
    reason, exhausted,
    failures: failures.reduce((sum, [, n]) => sum + n, 0),
    restricted: restrictions.reduce((sum, [, n]) => sum + n, 0)
  };
}

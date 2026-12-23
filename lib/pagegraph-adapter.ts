import { isThirdParty } from "./domain-utils";
import { safeParseUrl } from "./report-url";
import { findTrackerMatch } from "./tracker-catalog";
import type { NetworkRequestProvenance, NetworkRequestRecord } from "./types";

export type PageGraphNetworkRequest = {
  url: string;
  domain?: string;
  resourceType?: string;
  startedAtMs?: number;
  /**
   * PageGraph's own request identity. Deduplication must key on it when
   * present: two genuinely distinct requests can share method, URL, status,
   * and timestamp, and collapsing them undercounts real traffic.
   */
  requestId?: string;
  provenance?: NetworkRequestProvenance;
};

export function normalizePageGraphRequests(
  observations: PageGraphNetworkRequest[],
  firstPartyDomain: string,
  warnings: string[]
): NetworkRequestRecord[] {
  const requests: NetworkRequestRecord[] = [];

  observations.forEach((observation, index) => {
    const parsed = safeParseUrl(observation.url);
    const domain = normalizeDomain(observation.domain ?? parsed?.hostname ?? "");
    if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:") || !domain) {
      const warning = "One or more PageGraph requests were omitted because their URLs were not HTTP(S).";
      if (!warnings.includes(warning)) warnings.push(warning);
      return;
    }

    if (observation.startedAtMs === undefined ||
        !Number.isSafeInteger(observation.startedAtMs) || observation.startedAtMs < 0) {
      throw new Error(`PageGraph request ${index + 1} is missing an exact nonnegative millisecond timestamp.`);
    }

    const thirdParty = isThirdParty(firstPartyDomain, domain);
    requests.push({
      id: requests.length + 1,
      url: parsed.toString(),
      domain,
      method: "UNKNOWN",
      resourceType: observation.resourceType ?? "other",
      status: null,
      thirdParty,
      tracker: thirdParty ? findTrackerMatch(domain) : null,
      provenance: normalizeProvenance(observation.provenance),
      startedAtMs: observation.startedAtMs
    });
  });

  return requests;
}

function normalizeProvenance(provenance: NetworkRequestProvenance | undefined): NetworkRequestProvenance | undefined {
  if (!provenance) return undefined;

  const normalized: NetworkRequestProvenance = {
    graphRecordId: cleanString(provenance.graphRecordId),
    initiatorId: cleanString(provenance.initiatorId),
    initiatorType: cleanString(provenance.initiatorType),
    initiatorUrl: normalizeProvenanceUrl(provenance.initiatorUrl),
    initiatorDomain: normalizeDomain(provenance.initiatorDomain ?? domainFromUrl(provenance.initiatorUrl) ?? ""),
    scriptId: cleanString(provenance.scriptId),
    scriptUrl: normalizeProvenanceUrl(provenance.scriptUrl),
    scriptDomain: normalizeDomain(provenance.scriptDomain ?? domainFromUrl(provenance.scriptUrl) ?? ""),
    injectedById: cleanString(provenance.injectedById),
    injectedByUrl: normalizeProvenanceUrl(provenance.injectedByUrl),
    injectedByDomain: normalizeDomain(provenance.injectedByDomain ?? domainFromUrl(provenance.injectedByUrl) ?? "")
  };

  for (const key of Object.keys(normalized) as (keyof NetworkRequestProvenance)[]) {
    if (!normalized[key]) delete normalized[key];
  }

  return Object.keys(normalized).length > 0 ? normalized : undefined;
}

function normalizeProvenanceUrl(value: string | undefined): string | undefined {
  const parsed = value ? safeParseUrl(value) : null;
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) return undefined;
  return parsed.toString();
}

function domainFromUrl(value: string | undefined): string | undefined {
  const parsed = value ? safeParseUrl(value) : null;
  return parsed?.hostname;
}

function cleanString(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed || undefined;
}

function normalizeDomain(domain: string): string {
  return domain.toLowerCase().replace(/^\./, "").replace(/^\[|\]$/g, "").replace(/\.$/, "");
}

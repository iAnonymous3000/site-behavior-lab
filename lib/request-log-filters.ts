/**
 * The request log's row predicates, React-free, so the table that filters with
 * them and anything that promises a filtered view of the log read ONE contract.
 *
 * A findings card's "Look closer" view (lib/finding-look-closer.ts) opens the
 * request log at a signal chip or a free-text filter, and it is offered only
 * when that filter leaves at least one retained row on the visit it opens. The
 * card decides that on the server and in the explorer alike, so it has to ask
 * the same question the table answers (app/_components/report-tables.tsx). A
 * second copy of either predicate would let a card promise rows the table then
 * does not show.
 */

import {
  DOUBLECLICK_REMARKETING_HOST, GENERALIZED_DOUBLECLICK_SUBHOST,
  GOOGLE_ANALYTICS_COLLECTION_HOST, GOOGLE_TAG_MANAGER_HOST
} from "./analytics-hosts";
import { HEADLINE_PLATFORMS } from "./headline-platforms";
import { isTrackingTrackerMatch } from "./report-insights";
import { reviewedOrganizationForDomain, isReviewedSameOrganizationDomain } from "./reviewed-ownership";
import type { EvidenceRequestSignal } from "./report-evidence-navigation";
import { displayHost, displayPublicUrl, hostMatchesQuery } from "./text-format";
import type { RunView } from "./scan-report-views";
import type { NetworkRequestRecord } from "./types";

/** Actors named by the recorded provenance. Placeholder URLs name no actor. */
export function requestProvenanceSummary(request: NetworkRequestRecord): { primary: string; secondary?: string } | null {
  const provenance = request.provenance;
  if (!provenance) return null;

  const script = provenanceActorDisplay(provenance.scriptDomain, provenance.scriptUrl, "script");
  const initiator = provenanceActorDisplay(provenance.initiatorDomain, provenance.initiatorUrl, provenance.initiatorType);
  const injectedBy = provenanceActorDisplay(provenance.injectedByDomain, provenance.injectedByUrl);

  if (script) {
    return {
      primary: `script ${script}`,
      secondary: injectedBy ? `injected by ${injectedBy}` : initiator && initiator !== script ? `initiated by ${initiator}` : undefined
    };
  }
  if (initiator) return { primary: `initiated by ${initiator}`, secondary: injectedBy ? `injected by ${injectedBy}` : undefined };
  if (injectedBy) return { primary: `injected by ${injectedBy}` };
  return null;
}

export function requestProvenanceSearchText(request: NetworkRequestRecord): string {
  const summary = requestProvenanceSummary(request);
  return summary ? `${summary.primary} ${summary.secondary ?? ""}` : "";
}

function provenanceActorDisplay(domain: string | undefined, url: string | undefined, type?: string): string | null {
  const named = domain && domain.toLowerCase() !== "{invalid-host}";
  const actor = named ? displayHost(domain) : url ? displayPublicUrl(url) : null;
  if (!actor || actor === "URL unavailable") return null;
  const normalizedType = type?.trim().toLowerCase();
  if (!normalizedType || normalizedType === "script" || normalizedType === "unknown") return actor;
  return `${normalizedType} ${actor}`;
}

/**
 * The text side of the request log's filter. With an exact host it keeps that
 * recorded host's rows and no other, as the per-domain counts are keyed; a
 * host with no row in the visit keeps none. Without one it is the free text.
 */
export function requestMatchesTextFilter(request: NetworkRequestRecord, query: string, exactHost?: string | null): boolean {
  return exactHost ? request.domain === exactHost : requestMatchesQuery(request, query);
}

/** A stored engine count ends at passive load. Row flags span the retained log. */
export function shieldsRowScope(run: RunView): string | null {
  const check = run.verificationFacts?.shields;
  if (!check?.engineLoaded || !check.requestsEvaluated) return null;
  const rows = run.evidence.requests.reduce((count, row) => count + Number(row.blockedByShields === true), 0);
  if (rows === check.requestsMatched) return null;
  return `The engine recorded ${check.requestsMatched} ${check.requestsMatched === 1 ? "match" : "matches"} during initial load. The full log has ${rows} flagged ${rows === 1 ? "row" : "rows"} and can include later requests.`;
}

/** Whether a row passes one of the request log's signal chips. */
export function requestMatchesSignalFilter(request: NetworkRequestRecord, filter: EvidenceRequestSignal, run?: RunView): boolean {
  if (filter === "third-party") return request.thirdParty;
  if (filter === "known-service") return Boolean(request.tracker);
  if (filter === "shields-blocked") return request.blockedByShields === true;
  if (filter === "fingerprinting") return (request.tracker?.fingerprinting ?? 0) > 0;
  // Keep only rows that name an actor. Numeric joins and a withheld
  // address alone cannot identify one.
  if (filter === "provenance") return requestProvenanceSummary(request) !== null;
  if (filter === "all") return true;
  if (filter === "analytics-hosts") {
    return [GOOGLE_ANALYTICS_COLLECTION_HOST, GOOGLE_TAG_MANAGER_HOST, DOUBLECLICK_REMARKETING_HOST,
      GENERALIZED_DOUBLECLICK_SUBHOST].some(pattern => pattern.test(request.domain));
  }
  if (!run) return false;
  if (filter === "pixel-platforms") {
    // A pixel aggregate retains its platform, never a request ID. Expose
    // company-level context without claiming any row carried that payload.
    return !!request.tracker && run.evidence.pixelEvents.some(pixel => pixel.platform === request.tracker?.entity);
  }
  if (!request.thirdParty) return false;
  const same = isReviewedSameOrganizationDomain(run.domain, request.domain);
  if (filter === "same-organization" || filter === "outside-platforms") {
    const owner = reviewedOrganizationForDomain(request.domain);
    return !!owner && HEADLINE_PLATFORMS.includes(owner) && (filter === "same-organization" ? same : !same && !request.tracker);
  }
  if (same || !request.tracker || !HEADLINE_PLATFORMS.includes(request.tracker.entity)) return false;
  return filter === "tracking-platforms" ? isTrackingTrackerMatch(request.tracker) : !isTrackingTrackerMatch(request.tracker);
}

/**
 * Whether a row passes the request log's free-text filter: one needle ORed
 * across eight row fields, so it over-matches by design. An empty needle
 * passes every row.
 */
export function requestMatchesQuery(request: NetworkRequestRecord, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return (
    hostMatchesQuery(request.domain, q) ||
    request.url.toLowerCase().includes(q) ||
    displayPublicUrl(request.url).toLowerCase().includes(q) ||
    request.method.toLowerCase().includes(q) ||
    request.resourceType.toLowerCase().includes(q) ||
    requestProvenanceSearchText(request).toLowerCase().includes(q) ||
    request.tracker?.entity.toLowerCase().includes(q) === true ||
    request.tracker?.category.toLowerCase().includes(q) === true
  );
}

import { isThirdParty } from "../domain-utils";
import { armCountDisplayV3, countProbeStatusV3, resolveBeaconCoverageV3 } from "./count-format";
import { visitFirstPartyV3 } from "./entity-evidence";
import { beaconEvidenceIssueV3, getContactIdentifierCategoriesV3, isBeaconResponseV3, visitEvidenceGapsV3, type ScanArmV3 } from "./schema";

const EVENTS = ["page_view", "scroll", "scroll_depth", "form_start", "form_submit", "click", "user_engagement"] as const;

export function analyticsEvidenceV3(arm: ScanArmV3, domain: string, path: string) {
  const site = visitFirstPartyV3(arm, domain);
  const eligible = !visitEvidenceGapsV3(arm).length;
  const network = armCountDisplayV3(arm, "network");
  const allowed = !armCountDisplayV3(arm, "beacons").label;
  const coverage = resolveBeaconCoverageV3(arm.probes.beacons, arm.beacons);
  let consistent = Boolean(site);
  let total = 0;
  let sameSite = 0;
  // Check that the retained requests could have supplied each group.
  // A host match can corroborate a count but cannot identify its event.
  const capacity = new Map<string, number>();
  const add = (name: string) => capacity.set(name, (capacity.get(name) ?? 0) + 1);
  if (arm.beacons.length) for (const row of arm.network) {
    if (!row.shields.blocked && !row.fromServiceWorker && row.method !== "OPTIONS") add(row.domain);
    for (const hop of row.redirectChain) if (URL.canParse(hop)) add(new URL(hop).hostname);
  }
  const groups = [];
  const byId = new Map<number, number>();
  const hopEvidence = new Map<string, number[]>();
  arm.network.forEach((r,j) => {
    byId.set(r.id, byId.has(r.id) ? -1 : j);
    if (!r.status || r.fromServiceWorker || r.shields.blocked || r.method === "OPTIONS") return;
    if (!hopEvidence.has(r.domain)) hopEvidence.set(r.domain,[]);
    hopEvidence.get(r.domain)!.push(j);
  });
  for (const [index, b] of arm.beacons.entries()) {
    if (!allowed || coverage.reason === "beacon-evidence-invalid" || beaconEvidenceIssueV3(b) ||
        typeof b.endpointHost !== "string" || !/^[a-z0-9.-]{1,253}$/i.test(b.endpointHost) ||
        b.firstPartyEndpoint === isThirdParty(site, b.endpointHost) ||
        (capacity.get(b.endpointHost) ?? 0) < b.requests || !Number.isSafeInteger(total + b.requests)) {
      consistent = false;
      continue;
    }
    capacity.set(b.endpointHost, capacity.get(b.endpointHost)! - b.requests);
    total += b.requests;
    if (b.firstPartyEndpoint) sameSite += b.requests;
    const labels = Array.isArray(b.events) ? new Set(b.events) : new Set<string>();
    const storage = new Set((Array.isArray(b.consentModeSignals) ? b.consentModeSignals : [])
      .map(s => s?.analyticsStorage));
    const response = b.responseRequestId === undefined ? undefined : byId.get(b.responseRequestId);
    const matched = response !== undefined && response >= 0 && isBeaconResponseV3(b, arm.network[response]);
    groups.push({
      index, path: path + "/beacons/" + index, sameSite: b.firstPartyEndpoint, requests: b.requests,
      ga4: b.format === "ga4", complete: b.complete, events: EVENTS.filter(name => labels.has(name)),
      onLoad: Array.isArray(b.phases) && b.phases.includes("passive-load"),
      duringScroll: Array.isArray(b.phases) && b.phases.includes("scroll-interaction"),
      contactFields: [...new Set(getContactIdentifierCategoriesV3(b.identifierCategories))],
      // The collector linked one request in the group, not each event label.
      responseExample: matched ? path + "/network/" + response : null,
      // Earlier files have only these host-level leads. Never join by time or name.
      exampleResponsesAtHost: (hopEvidence.get(b.endpointHost) ?? []).slice(0,3).map(j => path + "/network/" + j),
      scrollDepths: Array.isArray(b.scrollDepths) ? [...new Set(b.scrollDepths.filter(d =>
        Number.isSafeInteger(d) && d >= 0 && d <= 100))].sort((a, b) => a - b) : [],
      analyticsStorage: (["granted","denied"] as const).filter(key => storage.has(key))
    });
  }
  const enough = allowed && eligible && !network.partial && consistent && countProbeStatusV3(coverage) === "complete";
  const measure = (count: number) => allowed && consistent && (count > 0 || enough) ? count : null;
  return { complete: enough, sameSiteRequests: measure(sameSite), allRequests: measure(total), groups,
    unsupported: !consistent, fieldsIncomplete: coverage.reason === "payload-inspection-incomplete" };
}

type Reading = ReturnType<typeof analyticsEvidenceV3>;

/** Translate only this reader's own evidence pointers into table positions.
 * A request ID can skip numbers and is never a row index. */
export function analyticsResponseRowsV3(reading: Reading) {
  const rows = new Map<number, number>();
  for (const group of reading.groups) {
    const ref = group.responseExample;
    if (ref) rows.set(group.index, Number(ref.slice(ref.lastIndexOf("/") + 1)));
  }
  return rows;
}

/** A direct observation survives an incomplete comparison. No host-only
 * join, assumption about the other visit or assertion of complete counts. */
export function partialAnalyticsV3(a: Reading, b: Reading, visit: number) {
  const paths: string[] = [];
  const notes: string[] = [];
  const responses: number[] = [];
  for (const [i, reading] of [[1, a], [visit, b]] as const) {
    if (reading.sameSiteRequests) {
      const group = reading.groups.find(g => g.sameSite && g.responseExample);
      if (group?.responseExample) {
        responses.push(i);
        paths.push(group.path, group.responseExample);
      } else {
        notes.push("Visit " + i + " recorded a same-site analytics pattern without a linked 2xx response.");
      }
    }
    if (reading.fieldsIncomplete) notes.push("Visit " + i + " had incomplete request body inspection.");
  }
  if (responses.length) notes.unshift("A same-site analytics request and its 2xx response were recorded in " +
    (responses.length === 2 ? "both visits" : "visit " + responses[0]) + ".");
  if (responses.length || a.sameSiteRequests || b.sameSiteRequests) notes.push("This cannot establish complete totals or equality.");
  return { note: notes.join(" "), paths };
}

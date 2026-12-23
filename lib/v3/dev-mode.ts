/**
 * Pure analytics powering Site Behavior Lab v3's interactive Causality Graph,
 * Phase Waterfall Timeline, Developer Mode root-cause attribution, and
 * Vendor Catalog / Impact Simulator.
 */

import {
  attributeDomainV3,
  GLOBAL_ENTITY_CATALOG_V3,
  GLOBAL_ENTITY_CATALOG_V3_STATS,
  isTrackingCategoryV3
} from "./entity-catalog";
import { normalizeFirstPartyRegV3, visitFirstPartyV3 } from "./entity-evidence";
import { contactedRequestV3, isFinalHopTrackingV3, isThirdPartyTrackingRequestV3 } from "./summary-evidence";
import {
  AFTER_CHECKS_V3,
  incompleteStackV3,
  isAdblockListsUnavailableV3,
  type EntityRegionV3,
  type NetworkRequestV3,
  type ScanArmV3,
  type ScanPhaseName,
  type ServiceCategoryV3
} from "./schema";

export type CausalityEntityNodeV3 = {
  entity: string;
  attributed: boolean;
  parentOrg: string;
  category: ServiceCategoryV3;
  requests: number;
  trackingRequests: number;
  domains: string[];
};

export type InitiatorAttributionKindV3 = "source" | "parser" | "unknown";

export const PARSER_INITIATOR_KEY_V3 = "document-parser";
export const UNKNOWN_INITIATOR_KEY_V3 = "unknown-initiator";

export type CausalityRootNodeV3 = {
  rootId: string;
  label: string;
  scriptDomain: string;
  scriptUrl: string | null;
  line: number | null;
  initiatorType: string;
  attribution: InitiatorAttributionKindV3;
  isFirstPartyScript: boolean;
  /** Positions in this visit's network log, in the original request order. */
  requestIndexes: readonly number[];
  totalRequests: number;
  trackingRequests: number;
  trackingUnavailable?: boolean;
  shieldsMatchedRequests: number;
  distinctEntities: number;
  entities: CausalityEntityNodeV3[];
};

export type PhaseWaterfallRowV3 = {
  phase: ScanPhaseName;
  label: string;
  /**
   * Status and timing come from the arm's phase record. They are absent on a
   * row kept only to count requests recorded in a phase whose record the
   * public view withholds, so nothing is made up for that phase.
   */
  status?: ScanArmV3["phases"][number]["status"];
  startedAtMs?: number;
  endedAtMs?: number;
  durationMs?: number;
  totalRequests: number;
  thirdPartyRequests: number;
  trackingRequests: number;
  trackingUnavailable?: boolean;
  shieldsBlocked: number;
  beacons: number;
  websockets: number;
};

export type DeveloperShieldsRuleRowV3 = {
  rule: string;
  list: string;
  exception: string | null;
  redirect: string | null;
  hasUrlRewrite: boolean;
  important: boolean;
  shouldBlockStandard: boolean;
  shouldBlockAggressive: boolean;
  matchedRequests: number;
  sampleDomains: string[];
  initiatorScripts: string[];
  /** Remaining distinct values in the same order as the visible samples. */
  additionalDomains?: string[];
  additionalInitiators?: string[];
};

const PHASE_ORDER_V3: readonly ScanPhaseName[] = [
  "passive-load",
  "consent-choice",
  "scroll-interaction",
  "active-input",
  "policy-check"
];

const PHASE_LABELS: Record<ScanPhaseName, string> = {
  "passive-load": "Passive Load",
  "consent-choice": "Consent Choice",
  "scroll-interaction": "Scroll",
  "active-input": "Typing Test",
  "policy-check": "Privacy Policy"
};

export function stageLabelV3(name: ScanPhaseName, arm: ScanArmV3): string {
  return name === "active-input" && !arm.conditions.activeInputProbe ? AFTER_CHECKS_V3 : PHASE_LABELS[name];
}

/**
 * Resolve the source domain, preferring the outermost frame of the call stack.
 *
 * Parser attribution (`"document-parser"`) is reserved strictly for explicit
 * `initiator.type === "parser"` evidence when no script/document domain is
 * recorded; requests with `type === "other"` (or other non-parser types) and
 * no source domain or stack are preserved as `"unknown-initiator"`.
 */
export function rootInitiatorDomainV3(req: NetworkRequestV3): string {
  const init = req.initiator;
  if (incompleteStackV3(init)) return UNKNOWN_INITIATOR_KEY_V3;
  const stack = init?.callStack ?? [];
  const rootFrame = stack.length > 0 ? stack[stack.length - 1] : null;
  const sourceDomain = rootFrame?.domain?.trim() || init?.scriptDomain?.trim();
  if (sourceDomain) return sourceDomain.toLowerCase();
  if (init?.type === "parser") return PARSER_INITIATOR_KEY_V3;
  return UNKNOWN_INITIATOR_KEY_V3;
}

/**
 * Group third-party requests under their root originating script / tag manager /
 * parser initiator (or explicit unknown-initiator bucket when Chromium reported
 * no source domain or stack) so the Causality Graph and request filters agree.
 */
export function buildInitiatorCausalityTreeV3(
  arm: ScanArmV3,
  firstPartyDomain: string | null = visitFirstPartyV3(arm, ""),
  catalogDigest?: string
): CausalityRootNodeV3[] {
  const site = normalizeFirstPartyRegV3(firstPartyDomain, arm.network);
  const adblockUnavailable = isAdblockListsUnavailableV3(arm);
  const byRoot = new Map<
    string,
    {
      label: string;
      scriptDomain: string;
      scriptUrl: string | null;
      line: number | null;
      initiatorType: string;
      attribution: InitiatorAttributionKindV3;
      isFirstPartyScript: boolean;
      requestIndexes: number[];
      trackingRequests: number;
      shieldsMatchedRequests: number;
      entityMap: Map<
        string,
        {
          entity: string;
          attribution: NetworkRequestV3["entity"];
          requests: Set<number>;
          trackingRequests: Set<number>;
          domains: Set<string>;
        }
      >;
    }
  >();

  // The collector marks a row first party when its registrable domain is the
  // page's, so any such row names it. With none (no network), fall back to
  // the page's full host.
  const firstPartyReg =
    arm.network.find((r) => !r.thirdParty && r.registrableDomain)?.registrableDomain.toLowerCase() ?? "";
  let pageHost = "";
  try {
    pageHost = new URL(arm.finalUrl).hostname.toLowerCase();
  } catch {}

  for (const [index, req] of arm.network.entries()) {
    const contact = contactedRequestV3(req, site);
    if (!contact?.thirdParty) continue;

    // Pick the outermost/first-party frame if present in the call stack, else top scriptUrl
    const init = req.initiator;
    const stack = init?.callStack ?? [];
    const rootFrame = stack.length > 0 ? stack[stack.length - 1] : null;
    const scriptUrl = rootFrame?.url || init?.scriptUrl || null;
    const scriptDomain = rootInitiatorDomainV3(req);
    const initType = init?.type ?? "other";
    const line = !incompleteStackV3(init) && typeof rootFrame?.line === "number" ? rootFrame.line : null;
    const attribution: InitiatorAttributionKindV3 =
      scriptDomain === UNKNOWN_INITIATOR_KEY_V3
        ? "unknown"
        : scriptDomain === PARSER_INITIATOR_KEY_V3
          ? "parser"
          : "source";
    const isFirstPartyScript =
      attribution === "parser" ||
      (attribution === "source" &&
        (firstPartyReg.length > 0
          ? scriptDomain === firstPartyReg || scriptDomain.endsWith(`.${firstPartyReg}`)
          : pageHost.length > 0 &&
            (scriptDomain === pageHost ||
              pageHost.endsWith(`.${scriptDomain}`) ||
              scriptDomain.endsWith(`.${pageHost}`))));

    // Scripts under the same build directory can share a long path prefix.
    // Only shorten the display label, never the grouping key.
    const path = attribution === "source" && scriptUrl ? scriptPath(scriptUrl) : null;
    const rootKey = attribution !== "source"
      ? scriptDomain
      : path
        ? `${scriptDomain}|${path}`
        : `${initType}|${scriptDomain}`;
    let root = byRoot.get(rootKey);
    if (!root) {
      const displayPath = path && path.length > 42 ? `${path.slice(0, 15)}...${path.slice(-24)}` : path;
      const label =
        attribution === "parser"
          ? "HTML Document Parser"
          : attribution === "unknown"
            ? "Unknown initiator (source missing or incomplete)"
            : displayPath
              ? `${scriptDomain}${displayPath}`
              : `${scriptDomain} (${initType})`;
      root = {
        label,
        scriptDomain,
        scriptUrl: attribution === "unknown" ? null : scriptUrl,
        line,
        initiatorType: initType,
        attribution,
        isFirstPartyScript,
        requestIndexes: [],
        trackingRequests: 0,
        shieldsMatchedRequests: 0,
        entityMap: new Map()
      };
      byRoot.set(rootKey, root);
    }

    root.requestIndexes.push(index);
    if (!adblockUnavailable && isThirdPartyTrackingRequestV3(req, site, catalogDigest)) root.trackingRequests += 1;
    if (contact.finalThirdPartyContact && !adblockUnavailable && req.shields.matched) root.shieldsMatchedRequests += 1;

    // Count a row once per service, even when a redirect visits the same
    // service twice. A tracking hop does not make the destination a tracker.
    const entities = root.entityMap;
    const addService = (host: string, domain: string, entity: NetworkRequestV3["entity"], tracking: boolean) => {
      const name = entity?.entity ?? domain;
      let service = entities.get(name);
      if (!service) {
        service = {
          entity: name,
          attribution: entity,
          requests: new Set(),
          trackingRequests: new Set(),
          domains: new Set()
        };
        entities.set(name, service);
      }
      // A later list match can identify a service by the same domain
      // previously used as a display label for an unattributed request.
      service.attribution ??= entity;
      service.requests.add(index);
      if (!adblockUnavailable && tracking) service.trackingRequests.add(index);
      service.domains.add(host);
    };
    if (contact.finalThirdPartyContact) {
      addService(req.domain, req.registrableDomain, req.entity, isFinalHopTrackingV3(req));
    }
    for (const hop of contact.redirectHops) {
      const entity = attributeDomainV3(hop.host, { registrableDomain: hop.registrableDomain, catalogDigest });
      addService(hop.host, hop.registrableDomain, entity, Boolean(entity && isTrackingCategoryV3(entity.category)));
    }
  }

  return [...byRoot.entries()]
    .map(([rootId, node]) => {
      const entities: CausalityEntityNodeV3[] = [...node.entityMap.values()]
        .map((e) => ({
          entity: e.entity,
          attributed: Boolean(e.attribution),
          parentOrg: e.attribution?.parentOrg ?? "Owner not identified",
          category: e.attribution?.category ?? "other",
          requests: e.requests.size,
          trackingRequests: e.trackingRequests.size,
          domains: [...e.domains].sort()
        }))
        .sort((a, b) => b.requests - a.requests || a.entity.localeCompare(b.entity));

      return {
        rootId,
        label: node.label,
        scriptDomain: node.scriptDomain,
        scriptUrl: node.scriptUrl,
        line: node.line,
        initiatorType: node.initiatorType,
        attribution: node.attribution,
        isFirstPartyScript: node.isFirstPartyScript,
        requestIndexes: node.requestIndexes,
        totalRequests: node.requestIndexes.length,
        trackingRequests: node.trackingRequests,
        ...(adblockUnavailable ? { trackingUnavailable: true } : {}),
        shieldsMatchedRequests: node.shieldsMatchedRequests,
        distinctEntities: entities.length,
        entities
      };
    })
    .sort((a, b) => b.trackingRequests - a.trackingRequests || b.totalRequests - a.totalRequests);
}

/** Build phase-by-phase waterfall counts for the on-screen Phase Timeline visual. */
export function buildPhaseTimelineV3(
  arm: ScanArmV3,
  firstPartyDomain: string | null = visitFirstPartyV3(arm, ""),
  catalogDigest?: string
): PhaseWaterfallRowV3[] {
  const site = normalizeFirstPartyRegV3(firstPartyDomain, arm.network);
  const adblockUnavailable = isAdblockListsUnavailableV3(arm);
  const reqByPhase = new Map<ScanPhaseName, NetworkRequestV3[]>();
  for (const req of arm.network) {
    const arr = reqByPhase.get(req.phase) ?? [];
    arr.push(req);
    reqByPhase.set(req.phase, arr);
  }

  const wsByPhase = new Map<ScanPhaseName, number>();
  for (const ws of arm.websockets) {
    wsByPhase.set(ws.phase, (wsByPhase.get(ws.phase) ?? 0) + 1);
  }

  const beaconsByPhase = new Map<ScanPhaseName, number>();
  for (const b of arm.beacons) {
    for (const p of b.phases) {
      beaconsByPhase.set(p, (beaconsByPhase.get(p) ?? 0) + 1);
    }
  }

  const countPhase = (name: ScanPhaseName) => {
    const reqs = reqByPhase.get(name) ?? [];
    let totalRequests = 0;
    let thirdPartyRequests = 0;
    let trackingRequests = 0;
    let shieldsBlocked = 0;
    for (const r of reqs) {
      if (!r.fromServiceWorker && r.shields.blocked) shieldsBlocked += 1;
      const contact = contactedRequestV3(r, site);
      if (!contact) continue;
      totalRequests += 1;
      if (contact.thirdParty) {
        thirdPartyRequests += 1;
        if (!adblockUnavailable && isThirdPartyTrackingRequestV3(r, site, catalogDigest)) trackingRequests += 1;
      }
    }

    const label = stageLabelV3(name, arm);
    return {
      phase: name,
      label: label === AFTER_CHECKS_V3 ? label : `${PHASE_ORDER_V3.indexOf(name) + 1}. ${label}`,
      totalRequests,
      thirdPartyRequests,
      trackingRequests,
      ...(adblockUnavailable ? { trackingUnavailable: true } : {}),
      shieldsBlocked,
      beacons: beaconsByPhase.get(name) ?? 0,
      websockets: wsByPhase.get(name) ?? 0
    };
  };

  const validPhases = (Array.isArray(arm.phases) ? arm.phases : []).filter(
    (p): p is ScanArmV3["phases"][number] =>
      Boolean(p) &&
      typeof p === "object" &&
      typeof p.name === "string" &&
      typeof p.startedAtMs === "number" &&
      typeof p.endedAtMs === "number"
  );
  const rows: PhaseWaterfallRowV3[] = validPhases.map((p) => ({
    ...countPhase(p.name),
    status: p.status,
    startedAtMs: p.startedAtMs,
    endedAtMs: p.endedAtMs,
    durationMs: Math.max(0, p.endedAtMs - p.startedAtMs)
  }));
  // Requests recorded in a phase with no phase record (the public view of an
  // older report withholds the typing test phase) stay counted in a row of
  // their own, without a status or duration.
  const recordedPhases = new Set(validPhases.map((p) => p.name));
  const unrecorded = PHASE_ORDER_V3.filter(
    (name) => !recordedPhases.has(name) && (reqByPhase.has(name) || wsByPhase.has(name) || beaconsByPhase.has(name))
  );
  if (unrecorded.length === 0) return rows;
  const order = (name: ScanPhaseName) => PHASE_ORDER_V3.indexOf(name);
  return [...rows, ...unrecorded.map(countPhase)].sort((a, b) => order(a.phase) - order(b.phase));
}

/** Aggregate exact Brave Shields filter rules, filter lists, `$redirect`, and `$removeparam` hits. */
export function buildDeveloperRuleBreakdownV3(arm: ScanArmV3): DeveloperShieldsRuleRowV3[] {
  const byRule = new Map<
    string,
    {
      rule: string;
      list: string;
      exception: string | null;
      redirect: string | null;
      hasUrlRewrite: boolean;
      important: boolean;
      shouldBlockStandard: boolean;
      shouldBlockAggressive: boolean;
      matchedRequests: number;
      domains: Set<string>;
      initiators: Set<string>;
    }
  >();

  for (const req of arm.network) {
    if (req.preflightAnsweredLocally || (!req.shields.matched && !req.shields.rewrittenUrl)) continue;
    const rule = req.shields.rule ?? "(matched filter rule)";
    const list = req.shields.list ?? "Brave Filter Lists";
    const key = JSON.stringify([list, rule, req.shields.exception, req.shields.shouldBlockStandard,
      req.shields.shouldBlockAggressive, req.shields.redirect, req.shields.important]);

    let row = byRule.get(key);
    if (!row) {
      row = {
        rule,
        list,
        exception: req.shields.exception,
        redirect: req.shields.redirect,
        hasUrlRewrite: Boolean(req.shields.rewrittenUrl),
        important: req.shields.important,
        shouldBlockStandard: req.shields.shouldBlockStandard,
        shouldBlockAggressive: req.shields.shouldBlockAggressive,
        matchedRequests: 0,
        domains: new Set(),
        initiators: new Set()
      };
      byRule.set(key, row);
    }

    row.matchedRequests += 1;
    if (req.shields.rewrittenUrl) row.hasUrlRewrite = true;
    row.domains.add(req.domain);
    const initiator =
      req.initiator?.scriptUrl ||
      req.initiator?.scriptDomain ||
      (req.initiator?.type === "parser" ? "HTML Document Parser" : "unknown initiator");
    row.initiators.add(initiator);
  }

  return [...byRule.values()]
    .map(({ domains, initiators, ...rule }) => {
      const hosts = [...domains].sort();
      const scripts = [...initiators].sort();
      return {
        ...rule,
        sampleDomains: hosts.slice(0, 6),
        initiatorScripts: scripts.slice(0, 4),
        ...(hosts.length > 6 ? { additionalDomains: hosts.slice(6) } : {}),
        ...(scripts.length > 4 ? { additionalInitiators: scripts.slice(4) } : {})
      };
    })
    .sort((a, b) => b.matchedRequests - a.matchedRequests || a.rule.localeCompare(b.rule));
}

export type CatalogVendorEntryV3 = {
  entity: string;
  parentOrg: string;
  category: ServiceCategoryV3;
  region: EntityRegionV3;
  domains: string[];
  aliases: string[];
};

export function getCatalogDirectoryV3(): {
  stats: typeof GLOBAL_ENTITY_CATALOG_V3_STATS;
  entries: CatalogVendorEntryV3[];
  parentOrgs: { parentOrg: string; entityCount: number; regions: EntityRegionV3[] }[];
} {
  const entries: CatalogVendorEntryV3[] = GLOBAL_ENTITY_CATALOG_V3.map((e) => ({
    entity: e.entity,
    parentOrg: e.parentOrg,
    category: e.category,
    region: e.region,
    domains: [...e.suffixes],
    aliases: [...(e.aliases ?? [])]
  })).sort((a, b) => a.entity.localeCompare(b.entity));

  const parentMap = new Map<string, { count: number; regions: Set<EntityRegionV3> }>();
  for (const e of entries) {
    const cur = parentMap.get(e.parentOrg) ?? { count: 0, regions: new Set<EntityRegionV3>() };
    cur.count += 1;
    cur.regions.add(e.region);
    parentMap.set(e.parentOrg, cur);
  }

  const parentOrgs = [...parentMap.entries()]
    .map(([parentOrg, data]) => ({
      parentOrg,
      entityCount: data.count,
      regions: [...data.regions].sort()
    }))
    .sort((a, b) => b.entityCount - a.entityCount || a.parentOrg.localeCompare(b.parentOrg));

  return {
    stats: GLOBAL_ENTITY_CATALOG_V3_STATS,
    entries,
    parentOrgs
  };
}

function scriptPath(rawUrl: string): string {
  try {
    return new URL(rawUrl).pathname || "/";
  } catch {
    return rawUrl.split(/[?#]/, 1)[0];
  }
}

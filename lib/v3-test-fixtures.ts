import { createHash } from "node:crypto";
import { partyKey } from "./domain-utils";
import { canonicalJsonV3 } from "./v3/canonical-json";
import { SCANNER_V3_VERSION } from "./v3/scanner";
import { buildArmSummaryV3, buildReportHighlightsV3 } from "./v3/scanner/summary";
import {
  DERIVED_COUNTS_VERSION_V3,
  SCAN_REPORT_V3_SCHEMA_VERSION,
  TYPING_COUNTS_VERSION_V3,
  type IndexedReportRowV3,
  type ProbeCoverageV3,
  type ProbeName,
  type ScanArmV3,
  type ScanReportV3
} from "./v3/schema";

/** Build the wire contract separately from the production issuer and reader. */
export function fixtureReceiptV3(report: ScanReportV3, requestId: string, now = Date.now()) {
  const reportId = report.reportId;
  const apiPath = "/api/v3/reports/" + reportId;
  return {
    ok: true, backend: "cloudflare-default", visibility: "unlisted", requestId, receiptVersion: 1,
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(Math.min(now, Date.parse(report.scannedAt)) + 7 * 86_400_000).toISOString(),
    reportId, reportDigest: createHash("sha256").update(canonicalJsonV3(report)).digest("hex"),
    apiPath, sharePath: "/v3/reports/" + reportId, pdfPath: apiPath + "/pdf", report
  };
}

export function makeCompleteProbesV3(
  overrides: Partial<Record<ProbeName, ProbeCoverageV3>> = {}
): Record<ProbeName, ProbeCoverageV3> {
  return {
    network: { status: "complete" },
    websockets: { status: "complete" },
    serviceWorkers: { status: "complete" },
    cookies: { status: "complete" },
    storage: { status: "complete" },
    beacons: { status: "complete" },
    cname: { status: "complete" },
    fingerprinting: { status: "complete" },
    keystrokes: { status: "complete" },
    consent: { status: "complete" },
    policy: { status: "complete" },
    ...overrides
  };
}

export function makeSyntheticArmV3(overrides: Partial<ScanArmV3> = {}): ScanArmV3 {
  const base: ScanArmV3 = {
    armId: "baseline",
    label: "Baseline visit",
    conditions: {
      device: "desktop",
      gpcEnabled: false,
      shieldsMode: "off",
      consentMode: "observe",
      scrollCheck: true,
      activeInputProbe: true,
      policyCheck: true
    },
    gpcPageReadback: overrides.conditions?.gpcEnabled ?? false,
    finalUrl: "https://shop.example/",
    httpStatus: 200,
    loadOutcome: "ok",
    durationMs: 2_500,
    phases: [
      { name: "passive-load", startedAtMs: 0, endedAtMs: 1200, status: "completed" },
      { name: "consent-choice", startedAtMs: 1200, endedAtMs: 1400, status: "completed" },
      { name: "scroll-interaction", startedAtMs: 1400, endedAtMs: 1800, status: "completed" },
      { name: "active-input", startedAtMs: 1800, endedAtMs: 2200, status: "completed" },
      { name: "policy-check", startedAtMs: 2200, endedAtMs: 2500, status: "completed" }
    ],
    probes: makeCompleteProbesV3(),
    network: [
      {
        id: 1,
        phase: "passive-load",
        url: "https://shop.example/",
        domain: "shop.example",
        registrableDomain: "shop.example",
        method: "GET",
        resourceType: "document",
        status: 200,
        thirdParty: false,
        protocol: "h2",
        encodedBytes: 24_000,
        startedAtMs: 0,
        durationMs: 180,
        redirectChain: [],
        responseHeaders: {},
        requestHeaders: overrides.conditions?.gpcEnabled ? { secGpc: "1" } : {},
        entity: null,
        shields: {
          matched: false,
          shouldBlockStandard: false,
          shouldBlockAggressive: false,
          blocked: false,
          rule: null,
          list: null,
          exception: null,
          redirect: null,
          rewrittenUrl: null,
          important: false
        },
        initiator: { type: "other" }
      },
      {
        id: 2,
        phase: "passive-load",
        url: "https://www.google-analytics.com/g/collect",
        domain: "www.google-analytics.com",
        registrableDomain: "google-analytics.com",
        method: "POST",
        resourceType: "fetch",
        status: 204,
        thirdParty: true,
        protocol: "h2",
        encodedBytes: 0,
        startedAtMs: 320,
        durationMs: 45,
        redirectChain: [],
        responseHeaders: {},
        requestHeaders: {},
        entity: {
          entity: "Google Analytics",
          parentOrg: "Alphabet",
          category: "analytics",
          region: "US",
          confidence: "curated",
          matchedDomain: "google-analytics.com"
        },
        shields: {
          matched: true,
          shouldBlockStandard: true,
          shouldBlockAggressive: true,
          blocked: false,
          rule: "||google-analytics.com^",
          list: "easyprivacy.txt",
          exception: null,
          redirect: null,
          rewrittenUrl: null,
          important: false
        },
        initiator: {
          type: "script",
          scriptUrl: "https://shop.example/app.js",
          scriptDomain: "shop.example"
        }
      }
    ],
    websockets: [],
    serviceWorkers: [],
    cookies: [
      {
        name: "_ga",
        domain: "shop.example",
        registrableDomain: "shop.example",
        path: "/",
        sameSite: "Lax",
        secure: true,
        httpOnly: false,
        session: false,
        thirdParty: false,
        ttlDays: 400,
        partitionKey: null,
        setVia: "js",
        phase: "passive-load",
        entity: {
          entity: "Google Analytics",
          parentOrg: "Alphabet",
          category: "analytics",
          region: "US",
          confidence: "curated",
          matchedDomain: "google-analytics.com"
        }
      }
    ],
    storage: [],
    beacons: [],
    cnameCloaks: [],
    fingerprinting: [],
    keystrokes: {
      discovery: { limits: [], searchExcluded: 0 },
      fieldsTyped: 1,
      iframeFieldsTyped: 0,
      shadowDomFieldsTyped: 0,
      fieldTypes: ["email"],
      leaks: []
    },
    consent: {
      mode: "observe",
      banner: {
        detected: true,
        cmp: "OneTrust",
        hasFirstLayerAccept: true,
        hasFirstLayerReject: false,
        hasSettingsEntry: true
      },
      interaction: {
        attempted: false,
        clicked: false,
        layer: null
      },
      verification: {
        tcf: { present: false, gdprApplies: null, eventStatus: null, state: "unavailable" },
        gpp: { present: false, applicableSections: [], state: "unavailable" },
        usp: { present: false, optOutSale: null },
        googleConsentMode: [],
        cmpCookies: [],
        consistency: "unavailable"
      }
    },
    policy: null,
    summary: buildArmSummaryV3({
      network: [],
      websockets: [],
      serviceWorkers: [],
      cookies: [],
      storage: [],
      beacons: [],
      cnameCloaks: [],
      fingerprinting: [],
      keystrokes: { fieldsTyped: 1, iframeFieldsTyped: 0, shadowDomFieldsTyped: 0, fieldTypes: ["email"], leaks: [] },
      consent: {
        mode: "observe",
        banner: {
          detected: true,
          cmp: "OneTrust",
          hasFirstLayerAccept: true,
          hasFirstLayerReject: false,
          hasSettingsEntry: true
        },
        interaction: { attempted: false, clicked: false, layer: null },
        verification: {
          tcf: { present: false, gdprApplies: null, eventStatus: null, state: "unavailable" },
          gpp: { present: false, applicableSections: [], state: "unavailable" },
          usp: { present: false, optOutSale: null },
          googleConsentMode: [],
          cmpCookies: [],
          consistency: "unavailable"
        }
      }
    })
  };

  const merged: ScanArmV3 = {
    ...base,
    ...overrides,
    conditions: { ...base.conditions, ...(overrides.conditions ?? {}) },
    probes: { ...base.probes, ...(overrides.probes ?? {}) },
    keystrokes: { ...base.keystrokes, ...(overrides.keystrokes ?? {}) },
    consent: overrides.consent ?? base.consent
  };

  if (!overrides.summary) {
    merged.summary = buildArmSummaryV3({
      network: merged.network,
      websockets: merged.websockets,
      serviceWorkers: merged.serviceWorkers,
      cookies: merged.cookies,
      storage: merged.storage,
      beacons: merged.beacons,
      cnameCloaks: merged.cnameCloaks,
      fingerprinting: merged.fingerprinting,
      keystrokes: merged.keystrokes,
      consent: merged.consent
    });
  }
  return merged;
}

/** Build the observations used by the storage and CLI fixtures before calculating their totals. */
export function makeRecordedVisitV3(
  domain: string,
  thirdPartyDomains: number,
  entities: ScanArmV3["summary"]["topEntities"],
  visit: Omit<ScanArmV3, "network" | "cookies" | "storage" | "summary" | "probes" | "conditions" | "consent"> &
    Partial<Pick<ScanArmV3, "probes" | "conditions" | "consent">>
): ScanArmV3 {
  const template = makeSyntheticArmV3();
  const [own, remote] = template.network;
  const network = [{ ...own, domain, registrableDomain: partyKey(domain), url: `https://${domain}/` }];
  const endpoints = [...new Set([
    ...visit.beacons.filter(b => !b.firstPartyEndpoint).map(b => b.endpointHost),
    ...visit.keystrokes.leaks.filter(l => l.thirdParty).map(l => l.domain)
  ])];
  function contact(index: number, row?: typeof entities[number]) {
    const host = endpoints[index] ?? `service-${index}.example`;
    network.push({
      ...remote, id: network.length + 1, domain: host, registrableDomain: partyKey(host), url: `https://${host}/collect`,
      initiator: { type: "script", scriptDomain: domain, scriptUrl: `https://${domain}/app.js` },
      shields: row ? { ...remote.shields, rule: `||${host}^` } : { ...own.shields },
      entity: row ? {
        entity: row.entity, parentOrg: row.parentOrg, category: row.category, matchedDomain: host, region: "US",
        confidence: row.entity === row.parentOrg && row.entity.includes(".") ? "shields-list" : "curated"
      } : null
    });
  }
  // Keep repeated requests to a vendor on its requested number of hosts. Fill
  // the rest of the visit's third-party domains with unattributed contacts.
  let nextHost = 0;
  if (thirdPartyDomains > 0) {
    for (const row of entities) {
      for (let i = 0; i < row.requests; i++) contact((nextHost + i % row.domains) % thirdPartyDomains, row);
      nextHost += row.domains;
    }
    while (nextHost < thirdPartyDomains) contact(nextHost++);
  }
  for (const { host, requestCount } of visit.cnameCloaks) {
    for (let i = 0; i < requestCount; i++) {
      network.push({
        ...own, id: network.length + 1, resourceType: "fetch", domain: host,
        registrableDomain: partyKey(domain), url: `https://${host}/collect`
      });
    }
  }
  // Give the synthetic visit actual, distinct HTTP rows to support each
  // endpoint and phase. Never do this in an import or production reader.
  const available = network.slice(1);
  const record = (host: string, thirdParty: boolean, phase: ScanArmV3["network"][number]["phase"]) => {
    const idx = available.findIndex(row => row.domain === host && row.thirdParty === thirdParty);
    if (idx !== -1) {
      available.splice(idx, 1)[0].phase = phase;
    } else {
      network.push({
        ...remote, id: network.length + 1, phase, domain: host, registrableDomain: partyKey(host), thirdParty,
        url: `https://${host}/collect`, shields: { ...own.shields }, entity: null
      });
    }
  };
  for (const b of visit.beacons) {
    for (let i = 0; i < b.requests; i++) record(b.endpointHost, !b.firstPartyEndpoint, b.phases[i % b.phases.length]);
  }
  for (const l of visit.keystrokes.leaks) record(l.domain, l.thirdParty, l.phase);
  const cookies = [{ ...template.cookies[0], domain, registrableDomain: domain }];
  const storage: ScanArmV3["storage"] = [{
    origin: `https://${domain}`, domain, thirdParty: false, area: "localStorage",
    keyOrStore: "settings", valueBytes: 12, phase: "passive-load", entity: null
  }];
  const { conditions, probes, consent } = template;
  const arm = { conditions, probes, consent, ...visit, network, cookies, storage };
  return { ...arm, summary: buildArmSummaryV3({ ...arm, firstPartyDomain: domain }) };
}

export function makeSyntheticReportV3(overrides: Partial<ScanReportV3> = {}): ScanReportV3 {
  const leadArm = overrides.leadArm ?? makeSyntheticArmV3();
  const report: ScanReportV3 = {
    schemaVersion: SCAN_REPORT_V3_SCHEMA_VERSION,
    reportId: overrides.reportId ?? "20261126-11112222333344445555666677778888",
    scannedAt: overrides.scannedAt ?? "2026-11-26T12:00:00.000Z",
    targetUrl: overrides.targetUrl ?? "https://shop.example/",
    finalUrl: overrides.finalUrl ?? leadArm.finalUrl,
    canonicalDomain: overrides.canonicalDomain ?? "shop.example",
    provenance: {
      schemaVersion: SCAN_REPORT_V3_SCHEMA_VERSION,
      scannerVersion: SCANNER_V3_VERSION,
      buildCommit: "d".repeat(40),
      engineVersions: {
        chromium: "136.0.0.0",
        playwright: "1.65.1",
        adblockRust: "0.9.6",
        filterListsDigest: "a".repeat(64),
        entityCatalogDigest: "catalog-digest-v1"
      },
      egressRegion: "us-east",
      locale: "en-US",
      timezone: "America/New_York",
      acquisition: "live-api",
      ...(overrides.provenance ?? {})
    },
    leadArm,
    comparisonArms: overrides.comparisonArms ?? [],
    comparisons: overrides.comparisons ?? [],
    highlights: overrides.highlights ?? buildReportHighlightsV3(leadArm)
  };
  return report;
}

/** Build a synthetic stored report carrying legacy pre-fix dark-pattern score, flags, comparison arm fields, and highlight titles. */
export function makeLegacyStoredReportV3(): ScanReportV3 {
  const comparisonArm = makeSyntheticArmV3({
    armId: "gpc-enabled",
    label: "Global Privacy Control (Sec-GPC: 1)",
    finalUrl: "https://news.example/",
    conditions: {
      device: "desktop",
      gpcEnabled: true,
      shieldsMode: "off",
      consentMode: "observe",
      scrollCheck: true,
      activeInputProbe: true,
      policyCheck: false
    }
  });
  comparisonArm.consent.banner = {
    detected: true,
    cmp: null,
    hasFirstLayerAccept: true,
    hasFirstLayerReject: false,
    hasSettingsEntry: true
  };
  (comparisonArm.consent.banner as Record<string, unknown>).darkPatternScore = 60;
  (comparisonArm.consent.banner as Record<string, unknown>).darkPatternFlags = [
    "cookie-wall",
    "preselected-categories"
  ];
  (comparisonArm.consent.banner as Record<string, unknown>).clicksToAccept = 1;
  (comparisonArm.consent.banner as Record<string, unknown>).clicksToReject = 3;
  (comparisonArm.summary as Record<string, unknown>).darkPatternScore = 60;

  const comparisonDelta = {
    baselineArmId: "baseline",
    variantArmId: "gpc-enabled",
    axis: "gpc" as const,
    requestsDelta: 0,
    thirdPartyRequestsDelta: 0,
    thirdPartyDomainsDelta: 0,
    cookiesDelta: 0,
    beaconsDelta: 0,
    fingerprintKindsDelta: 0,
    keystrokeLeaksDelta: 0,
    entitiesRemoved: [],
    entitiesAdded: [],
    shieldsBlockedCount: 0
  };
  (comparisonDelta as Record<string, unknown>).darkPatternScoreDelta = -15;

  const report = makeSyntheticReportV3({
    reportId: "20261126-aaaa1111bbbb2222cccc3333dddd4444",
    canonicalDomain: "news.example",
    targetUrl: "https://news.example/",
    finalUrl: "https://news.example/",
    comparisonArms: [comparisonArm],
    comparisons: [comparisonDelta]
  });
  report.leadArm.finalUrl = "https://news.example/";
  for (const arm of [report.leadArm, comparisonArm]) {
    Object.assign(arm.network[0], { url: arm.finalUrl, domain: "news.example", registrableDomain: "news.example" });
  }
  report.leadArm.consent.banner = {
    detected: true,
    cmp: null,
    hasFirstLayerAccept: true,
    hasFirstLayerReject: false,
    hasSettingsEntry: false
  };
  (report.leadArm.consent.banner as Record<string, unknown>).darkPatternScore = 75;
  (report.leadArm.consent.banner as Record<string, unknown>).darkPatternFlags = [
    "reject-hidden-in-settings",
    "asymmetric-clicks",
    "cookie-wall"
  ];
  (report.leadArm.consent.banner as Record<string, unknown>).clicksToAccept = 1;
  (report.leadArm.consent.banner as Record<string, unknown>).clicksToReject = null;
  (report.leadArm.summary as Record<string, unknown>).darkPatternScore = 75;
  report.highlights = [
    {
      id: "consent-dark-patterns",
      severity: "high",
      category: "consent",
      title: "Consent banner scored 75/100 on dark-pattern audit",
      detail: "Generic banner flagged reject-hidden-in-settings, asymmetric-clicks, cookie-wall."
    },
    {
      id: "legacy-stored-title",
      severity: "medium",
      category: "third-parties",
      title: "Legacy stored highlight title that must not leak publicly",
      detail: "Legacy stored detail text."
    }
  ];
  return report;
}

export function makeIndexedRowV3(overrides: Partial<IndexedReportRowV3> = {}): IndexedReportRowV3 {
  return {
    reportId: "20261126-11112222333344445555666677778888",
    canonicalDomain: "shop.example",
    finalUrl: "https://shop.example/",
    scannedAt: "2026-11-26T12:00:00.000Z",
    visibility: "corpus",
    egressRegion: "us-east",
    device: "desktop",
    loadOutcome: "ok",
    httpStatus: 200,
    totalRequests: 25,
    thirdPartyRequests: 12,
    thirdPartyDomains: 5,
    trackingRequests: 8,
    shieldsBlockedStandard: 4,
    shieldsBlockedAggressive: 6,
    distinctEntities: 4,
    distinctParentOrgs: 3,
    cookiesTotal: 6,
    thirdPartyCookies: 2,
    longLivedCookies: 3,
    partitionedCookies: 0,
    storageKeysTotal: 4,
    websocketsTotal: 0,
    serviceWorkersTotal: 0,
    beaconPlatforms: 1,
    serverSideTaggingEndpoints: 0,
    cnameCloaksCount: 0,
    fingerprintKindsCount: 0,
    keystrokeLeaksCount: 0,
    keystrokeFieldsTyped: 1,
    networkProbeStatus: "complete",
    cookiesProbeStatus: "complete",
    adblockListsProbeStatus: "complete",
    derivedCountsVersion: DERIVED_COUNTS_VERSION_V3,
    typingCountsVersion: TYPING_COUNTS_VERSION_V3,
    r2Key: "v3/reports/20261126-11112222333344445555666677778888.json",
    reportDigest: "a".repeat(64),
    expiresAt: null,
    ...overrides
  };
}

"use client";

import { incompleteTypingNoticeV3, typingEvidenceV3, typingScopeV3, typingSummaryV3, typingTransportLabelV3 } from "@/lib/v3/typing-evidence";
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { flushSync } from "react-dom";
import { LIVE_SCAN_API_BASE, STATIC_BASE_PATH, STATIC_EXPORT } from "@/app/client-runtime";
import styles from "@/app/v3/v3.module.css";
import reportStyles from "./ReportViewV3.module.css";
import { downloadReportFile, formatUtcTimestamp } from "./report-files";
import { V3_REPORT_ID_RE } from "@/lib/v3/report-id";
import { ResultStatusV3 } from "./ResultStatusV3";
import { PolicyVerification } from "./PolicyVerification";
import { RequestBreakdown } from "./RequestBreakdown";
import { ReaderNotes } from "./ReaderNotes";
import { publicLibraryUrl } from "@/lib/site-url";
import { sha256Hex } from "@/lib/sha256";
import { serviceLabelV3 } from "@/lib/v3/policy-names";
import { formatDeltaV3 } from "@/lib/v3/count-format";
import { describeGpcEvidenceV3, describeVisitComparisonsV3, matchedWithoutBlockV3, renderVisitComparisonsHtmlV3 } from "@/lib/v3/comparison-presentation";
import {
  describeConsentEvidenceV3, rejectControlLabelV3, describeFingerprintEvidenceV3, describeUnknownStorageSizesV3,
  FINGERPRINT_COUNT_SCOPE_V3, SCRIPT_NAME_LIMIT_V3, policyReading, printPolicyEvidence
} from "@/lib/v3/report-evidence";
import { analyticsResponseRowsV3 } from "@/lib/v3/analytics-evidence";
import { BEACON_LIMIT, PARTY_SCOPE, TRACKING_SCOPE, findingsV3, visitSentence, visitFindings, printedFindings } from "@/lib/v3/findings";
import {
  evidenceHash, findingDestination, readEvidenceHash, tabForSection, type EvidenceSection, type EvidenceTab
} from "@/lib/v3/evidence-links";
import { readerNoticesV3 } from "@/lib/v3/reader-notices";
import { redactUrlV3, storedReportV3Digest } from "@/lib/v3/redaction";
import {
  resolveV3ApiUrl,
  resolveV3DynamicPageUrl,
  resolveV3StaticPageUrl
} from "@/lib/v3/client-urls";
import {
  buildDeveloperRuleBreakdownV3,
  buildInitiatorCausalityTreeV3,
  buildPhaseTimelineV3,
  stageLabelV3,
  type DeveloperShieldsRuleRowV3
} from "@/lib/v3/dev-mode";
import { armCountDisplayV3, countProbeStatusV3, fingerprintCoverageV3, serviceCountDisplayV3, trackingCountDisplayV3 } from "@/lib/v3/count-format";
import { normalizeFirstPartyRegV3, requestServicesV3 } from "@/lib/v3/entity-evidence";
import { hasUnconfirmedDeliveryV3, UNCONFIRMED_DELIVERY_NOTE_V3 } from "@/lib/v3/summary-evidence";
import { BROWSER_V3_SCAN_RESPONSE_MAX_BYTES } from "@/lib/report-resource-limits";
import { planV3ReportDownload, reportSiteDomainV3, toPublicScanReportV3 } from "@/lib/v3/public-report";
import {
  buildReportHighlightsV3,
  extractThirdPartyRedirectHopsV3,
  formatArmProbeCountV3
} from "@/lib/v3/scanner/summary";
import { filterTrackingCnameCloaksV3 } from "@/lib/v3/cname-hosts";
import {
  beaconDisplayNamesV3,
  beaconEndpointModeLabelV3,
  countElevatedFingerprintKindsV3,
  formatLoadOutcomeV3,
  formatProbeNameV3,
  formatProbeReasonV3,
  getContactIdentifierCategoriesV3,
  confirmedWebSocketHostV3,
  INPUT_DISCOVERY_LIMITS,
  isElevatedFingerprintDetectionV3,
  isPreV36ScannerVersionV3,
  isPreV331ScannerVersionV3,
  isPreV332ScannerVersionV3,
  redirectLabelV3,
  isTypingTestWithheldV3,
  isWithheldOlderScannerReasonV3,
  policyNamesMayBeCappedV3,
  hasTransmissionWithoutReadbackV3,
  type ProbeCoverageV3,
  type ReportHighlightV3,
  type ScanArmV3,
  type ScanPhaseName,
  type ScanReportV3
} from "@/lib/v3/schema";


type ReportPage = HTMLElement & { takeEvidenceTab?: () => EvidenceTab | undefined };

function storageMeasurement(row: ScanArmV3["storage"][number], legacy: boolean): string {
  if (row.entryCount !== undefined) return `${row.entryCount} ${row.entryCount === 1 ? "entry" : "entries"}`;
  // Older scanners saved a zero placeholder when they only read the name.
  if (row.area === "indexedDB" || row.area === "cacheStorage" || row.valueBytes === null) {
    return "Size not measured";
  }
  const unit = legacy ? "UTF-16 code unit" : "UTF-8 byte";
  return `${row.valueBytes} ${unit}${row.valueBytes === 1 ? "" : "s"}`;
}


// The server makes every scroll region reachable before hydration. Once layout
// is known, remove redundant tab stops and track changes in both widths.
function watchTableWidth(region: HTMLDivElement | null) {
  if (!region || typeof ResizeObserver === "undefined") return;
  const sync = () => {
    if (region.scrollWidth > region.clientWidth) region.tabIndex = 0;
    else region.removeAttribute("tabindex");
  };
  const observer = new ResizeObserver(sync);
  observer.observe(region);
  const table = region.querySelector("table");
  if (table) observer.observe(table);
  sync();
  return () => observer.disconnect();
}

export function ReportViewV3({
  report: rawReport,
  approvedUse,
  expiresAt,
  publishedFiles,
  embedded = false,
  localOnly = false,
  originalFile = null,
  initialArmId,
  initialTab = "requests",
  initialScopeOpen = false,
  initialDevMode = false
}: {
  report: ScanReportV3;
  approvedUse?: string | null;
  expiresAt?: string | null;
  publishedFiles?: { markdown: string; json: string } | null;
  embedded?: boolean;
  localOnly?: boolean;
  originalFile?: File | null;
  initialArmId?: string;
  initialTab?: EvidenceTab;
  initialScopeOpen?: boolean;
  initialDevMode?: boolean;
}) {
  const typingWithheld = isTypingTestWithheldV3(rawReport.provenance.scannerVersion);
  // Always project through the public view so stored reports (including
  // locally opened files and committed seeds) render consistent derived
  // ownership counts, coverage-gated comparison deltas, and highlights.
  const report = useMemo(() => toPublicScanReportV3(rawReport, "display"), [rawReport]);
  const comparison = useMemo(() => describeVisitComparisonsV3(report), [report]);
  const allArms = useMemo(
    () => [report.leadArm, ...report.comparisonArms],
    [report]
  );
  // Stored IDs can repeat. Visit positions stay unique within the report.
  const [selectedArmIndex, setSelectedArmIndex] = useState(() =>
    initialArmId ? Math.max(0, allArms.findIndex((arm) => arm.armId === initialArmId)) : 0
  );
  const [scopeOpen, setScopeOpen] = useState(initialScopeOpen);
  const [printing, setPrinting] = useState(false);
  // Compute only for print, including browser-initiated printing. Hash the
  // parsed input even when the current reader withholds an older field.
  const printingDigest = useMemo(() => printing && localOnly ? storedReportV3Digest(rawReport) : null,
    [printing, localOnly, rawReport]);
  useEffect(() => {
    if (typeof window === "undefined") return;
    const begin = () => flushSync(() => setPrinting(true));
    const end = () => setPrinting(false);
    window.addEventListener("beforeprint", begin);
    window.addEventListener("afterprint", end);
    return () => {
      window.removeEventListener("beforeprint", begin);
      window.removeEventListener("afterprint", end);
    };
  }, []);
  const [devMode, setDevMode] = useState(initialDevMode);
  const [Inspector, setInspector] = useState<typeof import("../../investigate/inspector").EmbeddedInspector | "loading" | "failed" | null>(null);
  async function toggleInspector() {
    if (Inspector === "loading") return;
    if (typeof Inspector === "function") {
      setInspector(null);
      return;
    }
    setInspector("loading");
    try {
      const { EmbeddedInspector } = await import("../../investigate/inspector");
      setInspector(() => EmbeddedInspector);
    } catch {
      setInspector("failed");
    }
  }
  const [expandedRuleCells, setExpandedRuleCells] = useState<ReadonlySet<string>>(() => new Set());
  const [activeTab, setActiveTab] = useState<EvidenceTab>(initialTab);
  const standalone = !embedded && !localOnly;
  const [unavailable, setUnavailable] = useState(false);
  const [arrival, setArrival] = useState<{ id: string } | null>(null);
  const [returnSection, setReturnSection] = useState<"finding" | "observations">("finding");
  const earlyTab = useRef<EvidenceTab | undefined>(undefined);
  const connectEvidenceTabs = useCallback((list: HTMLDivElement | null) => {
    // An explicit choice before hydration takes precedence over the link.
    const pending = list?.closest<ReportPage>("[data-v3-report-page]")?.takeEvidenceTab?.();
    if (pending) earlyTab.current = pending;
  }, []);

  // Request table filters
  const [reqQuery, setReqQuery] = useState("");
  // An explicit filter can legitimately yield no matches. An untouched
  // filter must not hide every recorded row of a first-party-only visit.
  const [thirdPartyChoice, setReqOnly3p] = useState<boolean | null>(null);
  const [reqOnlyShields, setReqOnlyShields] = useState(false);
  const [reqPhase, setReqPhase] = useState<ScanPhaseName | "all">("all");
  const [reqInitiatorFilter, setReqInitiatorFilter] = useState<string>("");
  const [allInitiators, setAllInitiators] = useState(false);
  const [reqPage, setReqPage] = useState(1);

  const activeArmIndex = selectedArmIndex < allArms.length ? selectedArmIndex : 0;
  const activeArm = allArms[activeArmIndex];
  const stageLabel = (name: ScanPhaseName) => stageLabelV3(name, activeArm);
  const privacy = useMemo(() => findingsV3(report), [report]);
  const observation = privacy.visits[activeArmIndex];
  const responses = useMemo(() => analyticsResponseRowsV3(observation.analytics), [observation.analytics]);
  const s = activeArm.summary;
  const activeVisit = activeArmIndex === 0 ? comparison.baseline : comparison.rows[activeArmIndex - 1].visit;
  const network = armCountDisplayV3(activeArm, "network");
  const lists = armCountDisplayV3(activeArm, "adblockLists");
  const services = serviceCountDisplayV3(activeArm);
  const tracking = trackingCountDisplayV3(activeArm);
  const cookies = armCountDisplayV3(activeArm, "cookies");
  const unknownTracking = tracking.partial && s.trackingRequests === 0;
  const requestTotalNote = network.partial && s.totalRequests === 0
    ? "The total request count is also unknown."
    : `The scanner recorded ${network.format(s.totalRequests)} ${s.totalRequests === 1 ? "request" : "requests"}.`;
  const trackingLabel = (count: number) => lists.label
    ? `tracking ${lists.label.toLowerCase()}` : `${lists.format(count)} tracking`;
  const policy = policyReading(activeArm);
  const shields = activeArm.conditions.shieldsMode;
  const unmatchedBlocks = useMemo(() => activeArm.network.filter(row => matchedWithoutBlockV3(row, shields)).length,
    [activeArm, shields]);
  const activeConsentComplete =
    activeArm.loadOutcome === "ok" && activeArm.probes.consent.status === "complete";
  // A late arm deadline marks a consent check that ran as partial, so the
  // stored reason (not the load outcome) says why it is incomplete.
  const activeConsentDeadline =
    activeArm.probes.consent.status === "partial" && activeArm.probes.consent.reason === "arm-deadline-exceeded";
  const deadlineWords = formatProbeReasonV3("arm-deadline-exceeded") ?? "";
  const consentWithheld = activeArm.loadOutcome !== "ok" && activeArm.probes.consent.status === "complete";
  const legacyConsent = activeArm.probes.consent.reason === "legacy-consent-search";
  const activeConsentIncompleteSentence = legacyConsent
    ? "This older recording cannot confirm consent search coverage" : consentWithheld
    ? "Consent result withheld because the requested page was not confirmed" : activeConsentDeadline
    ? deadlineWords.charAt(0).toUpperCase() + deadlineWords.slice(1)
    : activeArm.probes.consent.status === "partial"
      ? "Consent check did not finish"
      : "Consent check did not run";
  const activeConsentIncompleteLabel = legacyConsent || activeConsentDeadline || consentWithheld
    ? activeConsentIncompleteSentence
    : activeArm.probes.consent.status === "partial"
      ? "Check did not finish"
      : "Check did not run";
  const leadCounts = report.leadArm.summary;
  const leadNetwork = armCountDisplayV3(report.leadArm, "network");
  const leadCookies = armCountDisplayV3(report.leadArm, "cookies");

  const siteDomain = reportSiteDomainV3(report, activeArm);
  const catalogDigest = report.provenance.engineVersions.entityCatalogDigest;
  const phaseTimeline = useMemo(() => buildPhaseTimelineV3(activeArm, siteDomain, catalogDigest), [activeArm, siteDomain, catalogDigest]);
  const causalityRoots = useMemo(
    () => activeVisit.showCounts ? buildInitiatorCausalityTreeV3(activeArm, siteDomain, catalogDigest) : [],
    [activeArm, activeVisit.showCounts, siteDomain, catalogDigest]
  );
  const initiatorLimit = devMode ? 25 : 8;
  const shownRoots = allInitiators ? causalityRoots : causalityRoots.slice(0, initiatorLimit);
  const selectedInitiator = causalityRoots.find((root) => root.rootId === reqInitiatorFilter);
  const devRules = useMemo(() => devMode ? buildDeveloperRuleBreakdownV3(activeArm) : [], [activeArm, devMode]);
  const computedHighlights = useMemo(
    () => activeArmIndex === 0 ? report.highlights : buildReportHighlightsV3(activeArm, report.canonicalDomain, undefined, catalogDigest),
    [activeArmIndex, activeArm, report, catalogDigest]
  );
  const findings = visitFindings(activeArm, computedHighlights);
  const minimalFootprint = findings.visible.find(item => item.id === "minimal-footprint");
  const typing = typingEvidenceV3(activeArm);
  const unknownZero = !armCountDisplayV3(activeArm, "keystrokes").label && typing.exercised && typing.observed === null;
  const typingCount = unknownZero ? "Unknown" : formatArmProbeCountV3(activeArm, "keystrokes", s.keystrokeLeaksCount, {
    notRunLabel: "Not tested",
    forceNotRun: activeArm.keystrokes.fieldsTyped === 0 && !hasTransmissionWithoutReadbackV3(activeArm)
  });
  const fingerprinting = fingerprintCoverageV3(activeArm);
  const fingerprintStatus = countProbeStatusV3(fingerprinting);
  // Other omissions can count unread frames and worker contexts together.
  // Their event totals are unknown.
  const droppedEvents = fingerprinting.reason === "event-cap-reached" ? fingerprinting.omittedCount ?? 0 : 0;
  const activeCnameCloaks = useMemo(
    () => filterTrackingCnameCloaksV3(activeArm.cnameCloaks, siteDomain),
    [activeArm.cnameCloaks, siteDomain]
  );
  const cookiesCount = formatArmProbeCountV3(activeArm, "cookies", activeArm.cookies.length);
  const storageCount = formatArmProbeCountV3(activeArm, "storage", activeArm.storage.length);
  const legacyStorageUnits = isPreV36ScannerVersionV3(report.provenance.scannerVersion);
  const evidenceTabs: [EvidenceTab, string][] = [
    ["requests", `Requests (${formatArmProbeCountV3(activeArm, "network", activeArm.network.length)})`],
    ["beacons", `Analytics beacons (${formatArmProbeCountV3(activeArm, "beacons", activeArm.beacons.reduce((sum, group) => sum + group.requests, 0))})`],
    ["cookies", `Cookies (${cookiesCount}) & storage (${storageCount})`],
    ["privacy-signals", "Consent, typing and privacy checks"],
    ["policy", "Privacy policy"]
  ];
  const probeStats = useMemo(() => {
    const entries = Object.entries(activeArm.probes).filter(
      (entry): entry is [string, ProbeCoverageV3] => Boolean(entry[1])
    );
    const complete = entries.filter(([, p]) => countProbeStatusV3(p) === "complete").length;
    const partial = entries.filter(([, p]) => countProbeStatusV3(p) === "partial").length;
    const skipped = entries.filter(([, p]) => p.status === "skipped").length;
    const unavailable = entries.filter(([, p]) => p.status === "unavailable").length;
    return { total: entries.length, complete, partial, skipped, unavailable, entries };
  }, [activeArm]);

  // Keep one row per request. Search only the redacted URLs shown to the reader,
  // including when the report was opened from a local file.
  const requestRows = useMemo(() => {
    const site = normalizeFirstPartyRegV3(siteDomain, activeArm.network);
    const services = requestServicesV3(activeArm, siteDomain, catalogDigest);
    return activeArm.network.map((req, index) => ({
      req, index,
      related: services.get(req.id)?.filter(service => service.entity !== req.entity?.entity) ?? [],
      redirects: (req.redirectChain ?? []).map((url) => redactUrlV3(url) || "Address unavailable"),
      hasThirdPartyRedirect: extractThirdPartyRedirectHopsV3(req, site).length > 0
    }));
  }, [activeArm, siteDomain, catalogDigest]);
  const hasOtherParties = requestRows.some(row => row.req.thirdParty || row.hasThirdPartyRedirect);
  const reqOnly3p = thirdPartyChoice ?? (hasOtherParties && !reqQuery.trim());
  const filteredRequests = useMemo(() => {
    const q = reqQuery.trim().toLowerCase();
    // Start with the exact rows counted on the card, then apply the table filters.
    const rows = selectedInitiator
      ? selectedInitiator.requestIndexes.map((index) => requestRows[index])
      : requestRows;
    return rows.filter(({ req, redirects, related, hasThirdPartyRedirect }) => {
      if (reqOnly3p && !req.thirdParty && !hasThirdPartyRedirect) return false;
      if (reqOnlyShields && !req.shields.matched) return false;
      if (reqPhase !== "all" && req.phase !== reqPhase) return false;
      if (!q) return true;
      return (
        req.domain.toLowerCase().includes(q) ||
        req.url.toLowerCase().includes(q) ||
        redirects.some((url) => url.toLowerCase().includes(q)) ||
        related.some(service => service.entity.toLowerCase().includes(q) || service.parentOrg.toLowerCase().includes(q)) ||
        (req.entity?.entity.toLowerCase().includes(q) ?? false) ||
        (req.entity && serviceLabelV3(req.entity.entity, req).toLowerCase().includes(q)) ||
        (req.entity?.parentOrg.toLowerCase().includes(q) ?? false) ||
        (req.shields.rule?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [requestRows, reqQuery, reqOnly3p, reqOnlyShields, reqPhase, selectedInitiator]);

  const PAGE_SIZE = 25;
  const totalPages = Math.max(1, Math.ceil(filteredRequests.length / PAGE_SIZE));
  const currentPage = Math.min(reqPage, totalPages);
  const pageRequests = filteredRequests.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const requestRange = `Showing ${filteredRequests.length === 0 ? 0 : (currentPage - 1) * PAGE_SIZE + 1} to ` +
    `${Math.min(currentPage * PAGE_SIZE, filteredRequests.length)} of ${filteredRequests.length} matching requests`;
  const filtersApplied = Boolean(reqQuery.trim() || reqOnly3p || reqOnlyShields || reqPhase !== "all" || selectedInitiator);

  const changeVisit = useCallback((index: number) => {
    setSelectedArmIndex(index);
    setReqInitiatorFilter("");
    setAllInitiators(false);
    setExpandedRuleCells(new Set());
    setReqPage(1);
  }, []);

  // A section link never restores text filters. A request finding starts
  // with the same recorded rows as a fresh open, even after a local search.
  const openSection = useCallback((section: EvidenceSection) => {
    const tab = tabForSection(section);
    if (tab) setActiveTab(tab);
    if (section === "coverage") setScopeOpen(true);
    if (section === "requests") {
      setReqQuery("");
      setReqOnly3p(null);
      setReqOnlyShields(false);
      setReqPhase("all");
      setReqInitiatorFilter("");
      setReqPage(1);
    }
    setUnavailable(false);
    setArrival({ id: evidenceHash(section, 0).slice(1) });
  }, []);

  useEffect(() => {
    if (!standalone || typeof window === "undefined") return;
    function followLink(event?: HashChangeEvent) {
      // A pending router update can restore the previous fragment between
      // popstate and hashchange. Keep the browser's latest destination.
      if (event?.newURL && event.oldURL === window.location.href) {
        const hash = new URL(event.newURL).hash;
        if (hash.startsWith("#v3-")) window.history.replaceState(window.history.state, "", hash);
      }
      const target = readEvidenceHash(window.location.hash, allArms.length);
      if (target === "unavailable") {
        setUnavailable(true);
        setArrival({ id: "v3-link-warning" });
      } else if (target) {
        changeVisit(target.index);
        openSection(target.section);
      } else if (!window.location.hash) {
        changeVisit(0);
        setActiveTab(initialTab);
        openSection("finding");
      }
    }
    if (earlyTab.current) {
      const target = readEvidenceHash(window.location.hash, allArms.length);
      const index = target && target !== "unavailable" ? target.index : 0;
      changeVisit(index);
      setActiveTab(earlyTab.current);
      window.history.replaceState(window.history.state, "", evidenceHash(earlyTab.current, index));
    } else if (window.location.hash) {
      followLink();
    }
    window.addEventListener("hashchange", followLink);
    return () => window.removeEventListener("hashchange", followLink);
  }, [standalone, allArms.length, initialTab, changeVisit, openSection]);

  // Wait for the new panel to exist. Missing subsections in an older visit
  // must never silently land on an unrelated table.
  useEffect(() => {
    if (!arrival || typeof document === "undefined") return;
    const element = document.getElementById(arrival.id);
    if (!element) {
      if (arrival.id !== "v3-link-warning") {
        setUnavailable(true);
        setArrival({ id: "v3-link-warning" });
      }
      return;
    }
    element.focus({ preventScroll: true });
    element.scrollIntoView({ block: "start" });
  }, [arrival]);

  function remember(section: EvidenceSection, index: number, replace = false) {
    if (!standalone || typeof window === "undefined") return;
    const hash = evidenceHash(section, index);
    if (hash === window.location.hash) return;
    if (replace) window.history.replaceState(window.history.state, "", hash);
    else window.history.pushState(null, "", hash);
  }

  function selectVisit(index: number) {
    if (index !== activeArmIndex) changeVisit(index);
    setUnavailable(false);
    setReturnSection("finding");
    remember(activeTab, index);
  }

  function selectTab(tab: EvidenceTab, replace = false) {
    setActiveTab(tab);
    setUnavailable(false);
    remember(tab, activeArmIndex, replace);
  }

  function jump(section: EvidenceSection, label: string, from?: "finding" | "observations") {
    function go() {
      if (from) {
        setReturnSection(from);
        remember(from, activeArmIndex, true);
      }
      remember(section, activeArmIndex);
      openSection(section);
    }
    if (!standalone) return <button type="button" className={reportStyles.tool} onClick={go}>{label}</button>;
    return <a className={styles.link} href={evidenceHash(section, activeArmIndex)}
      onClick={(event: MouseEvent<HTMLAnchorElement>) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
        event.preventDefault();
        go();
      }}>{label}</a>;
  }

  function proof(id: string | undefined, source: "finding" | "observations") {
    const [target, label] = findingDestination(id);
    return <div className={reportStyles.jumps}>
      {jump(target, label, source)}
      {target === "policy" && jump("requests", "Check the requests", source)}
      {id === "minimal-footprint" && jump("cookies", "Check cookies and storage", source)}
    </div>;
  }

  const backToFinding = returnSection === "observations" && findings.remaining.length
    ? jump("observations", "Back to other observations")
    : jump("finding", "Back to the finding");

  const ruleKey = (row: DeveloperShieldsRuleRowV3) => JSON.stringify([
    row.list, row.rule, row.exception, row.shouldBlockStandard, row.shouldBlockAggressive, row.redirect, row.important
  ]);

  function ruleCell(row: DeveloperShieldsRuleRowV3, kind: "target hosts" | "recorded initiators") {
    const hosts = kind === "target hosts";
    const sample = hosts ? row.sampleDomains : row.initiatorScripts;
    const more = hosts ? row.additionalDomains : row.additionalInitiators;
    if (!more?.length) return <td className={styles.mono}>{sample.join(", ")}</td>;

    const key = ruleKey(row) + kind;
    const expanded = expandedRuleCells.has(key);
    const label = expanded ? "Show fewer" : `+${more.length} more`;
    return (
      <td className={styles.mono}>
        {sample.join(", ")}
        <button
          type="button"
          className={`${styles.link} ${reportStyles.ruleToggle}`}
          aria-expanded={expanded}
          aria-label={`${label} ${kind} for ${row.rule} in ${row.list}`}
          onClick={() => setExpandedRuleCells(current => {
            const next = new Set(current);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
          })}
        >
          {label}
        </button>
        {expanded && <ul>{more.map(value => <li key={value}>{value}</li>)}</ul>}
      </td>
    );
  }

  function openRequest(index: number) {
    if (activeTab !== "requests") selectTab("requests");
    clearRequestFilters();
    setReqPage(Math.floor(index / PAGE_SIZE) + 1);
    setArrival({ id: "v3-log-row-" + index });
  }

  function clearRequestFilters() {
    setReqQuery("");
    setReqOnly3p(false);
    setReqOnlyShields(false);
    setReqPhase("all");
    setReqInitiatorFilter("");
    setReqPage(1);
  }

  const maxPhaseReq = Math.max(1, ...phaseTimeline.map((p) => p.totalRequests));

  // Pre-evaluate the download plan during render using the selected File's real
  // byte size (never decoded JS UTF-16 string length) when the file is within
  // 512 KiB of the 32 MiB browser reopen ceiling, so multibyte and BOM files
  // clearly advertise "Download original JSON" before click while ordinary
  // reports pay zero serialization cost.
  const precomputedDownloadPlan = useMemo(() => {
    if (!localOnly || !originalFile) return null;
    if (originalFile.size < BROWSER_V3_SCAN_RESPONSE_MAX_BYTES - 512 * 1024) return null;
    return planV3ReportDownload(toPublicScanReportV3(rawReport), { originalFile });
  }, [localOnly, originalFile, rawReport]);

  const isOriginalDownloadFallback = precomputedDownloadPlan?.kind === "original-fallback";

  const [exportMessage, setExportMessage] = useState("");
  function tryExport(action: () => void, message: string) {
    try {
      action();
      setExportMessage(message);
    } catch {
      setExportMessage("Could not start the export. Keep the original file and try another format.");
    }
  }

  function localDownloadPlan() {
    return precomputedDownloadPlan ?? planV3ReportDownload(toPublicScanReportV3(rawReport), { originalFile });
  }

  async function downloadLocalFindings() {
    try {
      const plan = localDownloadPlan();
      // Bind to the exact bytes offered by the adjacent JSON action,
      // including a BOM in a fallback file. Never upload a local report.
      const sourceSha256 = plan.kind === "projected" ? sha256Hex(plan.content) :
        Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", await plan.file.arrayBuffer())),
          b => b.toString(16).padStart(2, "0")).join("");
      downloadReportFile(new Blob([JSON.stringify({ sourceSha256, root: "", ...privacy }) + "\n"],
        { type: "application/json;charset=utf-8" }), "visit-findings.json");
      setExportMessage("Keep the findings with the matching JSON download.");
    } catch {
      setExportMessage("Could not prepare findings. Keep the original JSON.");
    }
  }

  function downloadLocalJson() {
    if (typeof window === "undefined") return;
    const plan = localDownloadPlan();
    const safeDomain = report.canonicalDomain.replace(/[^a-z0-9.-]/gi, "_").slice(0, 80);
    const blob =
      plan.kind === "original-fallback"
        ? plan.file
        : new Blob([plan.content], {
            type: "application/json;charset=utf-8"
          });
    downloadReportFile(blob,
      plan.kind === "original-fallback"
        ? `site-behavior-lab-${safeDomain}-${report.reportId}-original.json`
        : `site-behavior-lab-${safeDomain}-${report.reportId}.json`);
  }

  function openLocalPrintView() {
    const html = renderLocalSummaryHtmlV3(rawReport, activeArm, computedHighlights, approvedUse);
    const blob = new Blob([html], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    try {
      // With noopener, a null handle does not tell us whether the tab opened.
      window.open(url, "_blank", "noopener,noreferrer");
    } finally {
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    }
  }

  return (
    <>
      {printing && V3_REPORT_ID_RE.test(report.reportId) &&
        <style>{`:root{--print-report-id:"Report ${report.reportId}"}`}</style>}
      <section className={styles.panel} data-report-v3="true">
        <div className={styles.heroHeader}>
          <div className={reportStyles.overview}>
            <p className={styles.eyebrow}>Site behavior report · {comparison.summary}</p>
            {embedded ? (
              <h2 className={styles.sectionTitle}>{report.canonicalDomain}</h2>
            ) : (
              <h1 className={styles.title}>{report.canonicalDomain}</h1>
            )}
            {unavailable && (
              <p id="v3-link-warning" tabIndex={-1} role="alert" className={styles.highlightItem}>
                This visit or evidence section is unavailable in this report. Choose a finding below.
              </p>
            )}
            <div id="v3-finding" tabIndex={-1} data-visit-finding="true" aria-live="polite" aria-atomic="true">
              <h2 className={styles.subHeading}>
                Key Observed Behaviors{allArms.length > 1 ? ` (${activeArm.label})` : ""}
              </h2>
              <p className={styles.lede}>{findings.title}</p>
              {activeVisit.showCounts && !network.label && s.thirdPartyRequests > 0 &&
                <p className={styles.highlightDetail}>
                  Third-party requests · <strong>{network.format(s.thirdPartyRequests)}</strong>
                  {!cookies.label && s.cookiesTotal > 0 && <> · Cookies recorded · <strong>{cookies.format(s.cookiesTotal)}</strong></>}
                </p>}
              <p className={styles.highlightDetail}>
                {findings.explainContacts
                  ? PARTY_SCOPE
                  : findings.detail}
              </p>
              {Boolean(observation.analytics.sameSiteRequests) &&
                <p className={styles.highlightDetail}><strong>{visitSentence(observation)}</strong> {BEACON_LIMIT}</p>}
              <p className={styles.subtitle}>{(activeVisit.configuration + activeVisit.redirects).replace("GPC ", "Global Privacy Control ")}</p>
              {activeVisit.deliveryUnconfirmed && <p className={styles.subtitle}>{UNCONFIRMED_DELIVERY_NOTE_V3}</p>}
            </div>
            <nav aria-label="Explore the evidence">
              {proof(findings.leadId, "finding")}
            </nav>
            {privacy.review && (
              <p className={styles.highlightDetail}>
                {privacy.review.finding} {privacy.review.limit}{" "}
                <a className={styles.link} href={resolveV3StaticPageUrl(privacy.review.path, STATIC_BASE_PATH)}>
                  Read the document review
                </a>
              </p>
            )}
            {activeVisit.scope && (
              <details key={activeArmIndex} className={reportStyles.counts}>
                <summary>Timing and capture limits{observation.timing.clocksDisagree ? " · clocks disagree"
                  : observation.timing.networkCutoffMs === null ? " · cutoff unknown"
                  : observation.timing.rowsStartedInFinalTwoSeconds ? " · activity near cutoff" : ""}</summary>
                <p className={styles.highlightDetail}>{activeVisit.scope.replace(/^ · /, "")}</p>
              </details>
            )}
            <ReaderNotes report={report} noteClass={styles.subtitle} disclosureClass={reportStyles.counts} />
            {findings.explainContacts && (
              <details className={reportStyles.counts}>
                <summary>How the scanner classified these requests</summary>
                <p className={styles.highlightDetail}>{findings.detail}</p>
              </details>
            )}
            <p className={styles.subtitle}>
              Measured page <span className={styles.mono} dir="ltr">{redactUrlV3(activeArm.finalUrl)}</span> · Scanned{" "}
              {formatUtcTimestamp(report.scannedAt)} · HTTP {activeArm.httpStatus ?? "n/a"} (
              {formatLoadOutcomeV3(activeArm.loadOutcome)}) · {report.provenance.scannerVersion}
            </p>
            {report.provenance.pageIdentityReduced && (
              <p className={styles.subtitle}>The stored address omits parts of the visited URL. It may represent more than one page.</p>
            )}
            {!localOnly && typeof expiresAt === "string" && Number.isFinite(Date.parse(expiresAt)) && (
              <p className={styles.subtitle}>
                Share link expires <time dateTime={expiresAt}>{formatUtcTimestamp(expiresAt)}</time>. Saved copies can outlast this link.
              </p>
            )}
            {allArms.length > 1 && (
              <div className={reportStyles.jumps}>
                {jump("visits", comparison.available > 0 ? "Compare visits" : "Why comparisons were withheld", "finding")}
              </div>
            )}
            <details className={reportStyles.exports} data-v3-exports="true">
              <summary>{localOnly ? "Export a copy" : "Share or export"}</summary>
              <p className={styles.subtitle}>
                {localOnly
                  ? "You opened a local file. Review its contents before sharing a copy."
                  : publishedFiles
                    ? "This is a published example. Each refresh replaces the examples. Earlier files remain in the repository history. Save the source JSON to verify the original file."
                    : "Anyone with the link can read the saved report while it is available. Review it before sharing."}
              </p>
              <p className={styles.subtitle}>Report ID <code>{report.reportId}</code></p>
              {isOriginalDownloadFallback ? (
                <p className={styles.subtitle} data-original-download-notice="true">
                  Projected JSON exceeds the 32 MiB reopen limit. Download original JSON keeps the bytes of the file you opened.
                </p>
              ) : null}
              <div className={styles.actionsRow}>
                {localOnly ? (
                  <>
                    <button type="button" className={styles.btn} onClick={() => tryExport(downloadLocalJson, "Check that the JSON file downloaded before leaving.")}>
                      {isOriginalDownloadFallback ? "Download original JSON" : "Download JSON"}
                    </button>
                    <button type="button" className={styles.btn} onClick={downloadLocalFindings}>Findings JSON</button>
                    <button type="button" className={styles.btn} onClick={() => tryExport(openLocalPrintView, "If no new tab opened, use Print / Save PDF to print from this tab.")}>
                      Print HTML
                    </button>
                    <button
                      type="button"
                      className={`${styles.btn} ${styles.btnPrimary}`}
                      onClick={() => tryExport(() => window.print(), "")}
                    >
                      Print / Save PDF
                    </button>
                  </>
                ) : (
                  <>
                    <a
                      href={resolveV3ApiUrl(`/api/v3/reports/${report.reportId}`, LIVE_SCAN_API_BASE)}
                      className={styles.btn}
                      target="_blank"
                      rel="noreferrer"
                    >
                      JSON
                      <span className="visually-hidden"> (opens in a new tab)</span>
                    </a>
                    <a href={resolveV3ApiUrl(`/api/v3/reports/${report.reportId}?view=findings`, LIVE_SCAN_API_BASE)}
                      className={styles.btn} target="_blank" rel="noreferrer">
                      Findings JSON<span className="visually-hidden"> (opens in a new tab)</span>
                    </a>
                    <a
                      href={resolveV3ApiUrl(`/api/v3/reports/${report.reportId}/pdf?format=html`, LIVE_SCAN_API_BASE)}
                      className={styles.btn}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Print HTML
                      <span className="visually-hidden"> (opens in a new tab)</span>
                    </a>
                    <a
                      href={resolveV3ApiUrl(`/api/v3/reports/${report.reportId}/pdf`, LIVE_SCAN_API_BASE)}
                      className={`${styles.btn} ${styles.btnPrimary}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      PDF
                      <span className="visually-hidden"> (opens in a new tab)</span>
                    </a>
                  </>
                )}
              </div>
              <p className={styles.subtitle}>
                JSON preserves the evidence. Findings JSON includes current corrections, limits and the matching file hash.
              </p>
              {localOnly
                ? <p className={styles.subtitle} role="status">{exportMessage}</p>
                : <p className={styles.subtitle}>If PDF is unavailable, open Print HTML and choose Save as PDF in your browser.
                    You can also print this tab to keep the selected visit and evidence section.</p>}
              {publishedFiles && (
                <div className={reportStyles.jumps}>
                  <a className={styles.link} href={publishedFiles.markdown} type="text/markdown">Markdown summary</a>
                  <a className={styles.link} href={publishedFiles.json} type="application/json">Source JSON</a>
                </div>
              )}
            </details>
          </div>
          <div className={reportStyles.tools}>
            <button type="button" className={reportStyles.tool} aria-expanded={typeof Inspector === "function"}
              aria-disabled={Inspector === "loading"} onClick={toggleInspector}>
              {Inspector === "loading" ? "Opening investigation…" : Inspector === "failed" ? "Retry investigation" :
                Inspector ? "Close investigation" : "Investigate this visit"}
            </button>
            <button
              type="button"
              className={reportStyles.tool}
              onClick={() => setDevMode((v) => !v)}
              aria-pressed={devMode}
            >
              {devMode ? "Developer Mode: ON" : "Developer Mode"}
            </button>
            <details className={reportStyles.counts}>
              <summary>Question a finding</summary>
              <p className={styles.highlightDetail}>
                Note the claim, the evidence you dispute and what the scanner could check on visit {activeArmIndex + 1}.
                {" "}{publishedFiles
                  ? "Cite the public snapshot ID, scan date and scanner version."
                  : "Keep local files, private notes, unlisted links and IDs out of public issues."}
              </p>
              <a className={styles.link} href={resolveV3StaticPageUrl("/corrections/", STATIC_BASE_PATH)}
                target="_blank" rel="noreferrer">
                See public and private reporting options<span className="visually-hidden"> (opens in a new tab)</span>
              </a>
            </details>
            {(!STATIC_EXPORT || LIVE_SCAN_API_BASE) && (
              <a
                href={resolveV3DynamicPageUrl(`/v3/sites/${encodeURIComponent(report.canonicalDomain)}`, {
                  staticExport: STATIC_EXPORT,
                  scanApiBase: LIVE_SCAN_API_BASE,
                  basePath: STATIC_BASE_PATH
                })}
                className={styles.link}
              >
                View public scan history
              </a>
            )}
          </div>
        </div>

        {Inspector === "failed" && <p role="alert">The investigation tools could not load. Check your connection and try again.</p>}
        {typeof Inspector === "function" && <Inspector key={activeArmIndex} source={rawReport} visit={activeArmIndex} />}

        {/* Layer 2: Compact Structured Measurement Chips + Visit Scope Drawer */}
        <div className={styles.chipsRow}>
          <span className={`${styles.chip} ${styles.chipInfo}`}>
            Scan environment: {report.provenance.egressRegion} · {activeArm.conditions.device}
          </span>
          <span className={styles.chip}>
            Phases: {activeArm.phases.filter((p) => p.status === "completed").length}/{activeArm.phases.length} completed
          </span>
          <span
            className={`${styles.chip} ${
              probeStats.partial > 0 || probeStats.unavailable > 0 ? styles.chipWarn : styles.chipOk
            }`}
          >
            Checks: {probeStats.complete}/{probeStats.total} complete
            {probeStats.skipped > 0 ? ` · ${probeStats.skipped} skipped` : ""}
            {probeStats.partial > 0 ? ` · ${probeStats.partial} partial` : ""}
            {probeStats.unavailable > 0 ? ` · ${probeStats.unavailable} unavailable` : ""}
          </span>
          <button
            type="button"
            className={`${styles.btn} ${reportStyles.screenOnly}`}
            onClick={() => setScopeOpen((v) => !v)}
            aria-expanded={scopeOpen}
          >
            {scopeOpen ? "Hide Visit Scope" : "Visit Scope & Provenance"}
          </button>
        </div>

        {(scopeOpen || printing) && (
          <div className={styles.scopeDrawer}>
            <div>
              <strong>Runtime &amp; Provenance</strong>
              <div className={styles.mono}>
                Report ID: {report.reportId}
                <br />
                Scanner: {report.provenance.scannerVersion} ({report.provenance.buildCommit})
                <br />
                Chromium: {report.provenance.engineVersions.chromium} · Playwright:{" "}
                {report.provenance.engineVersions.playwright}
                <br />
                adblock-rust: {report.provenance.engineVersions.adblockRust}
                <br />
                Locale / time zone: {report.provenance.locale} / {report.provenance.timezone}
                {printingDigest && <p style={{ overflowWrap: "anywhere" }}>Opened JSON · Canonical SHA-256 <code>{printingDigest}</code></p>}
              </div>
            </div>
            <div>
              <strong id="v3-coverage" tabIndex={-1}>Check Coverage · Visit {activeArmIndex + 1}</strong>
              <p>{formatLoadOutcomeV3(activeArm.loadOutcome)} · {activeArm.label}</p>
              <ul style={{ margin: "6px 0 0", paddingLeft: 16 }}>
                {probeStats.entries.map(([name, info]) => (
                  <li key={name}>
                    {formatProbeNameV3(name)}: <strong>{countProbeStatusV3(info)}</strong>
                    {info.reason ? ` (${formatProbeReasonV3(info.reason)})` : ""}
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <strong>Measurement Boundaries</strong>
              {printingDigest && <p>{describeConsentEvidenceV3(activeArm.consent)} {describeGpcEvidenceV3(activeArm)} {LOCAL_PRINT_LIMITS}</p>}
              <p style={{ margin: "6px 0 0", color: "var(--a-slate)" }}>
                The report omits cookie values, storage values, URL query strings and typing test values.
              </p>
            </div>
            <div className={reportStyles.jumps}>{backToFinding}</div>
          </div>
        )}
        {approvedUse && <p className={styles.subtitle}>{approvedUse}</p>}
      </section>

      <section className={`${styles.kpiGrid} ${reportStyles.measurements}`} aria-label="Measurements for this visit">
        <div className={styles.kpiCard}>
          <div className={styles.kpiValue}>
            {network.format(s.thirdPartyDomains)}
          </div>
          <div className={styles.kpiLabel}>Third-party domains</div>
          <div className={styles.kpiSub}>
            {!activeVisit.showCounts
              ? `Outcome: ${formatLoadOutcomeV3(activeArm.loadOutcome)}`
              : services.partial && s.distinctEntities === 0 && s.distinctParentOrgs === 0
                ? network.partial ? "The network log is incomplete. Service and owner counts are unknown."
                  : "Service and owner coverage is incomplete. Counts are unknown."
                : `${services.format(s.distinctEntities)} services or filter-listed domains · ${services.format(s.distinctParentOrgs)} identified parent ${s.distinctParentOrgs === 1 ? "organization" : "organizations"} in this visit`}
          </div>
        </div>
        <div className={styles.kpiCard}>
          <div className={styles.kpiValue}>
            {tracking.label || unknownTracking
              ? tracking.format(s.trackingRequests)
              : `${tracking.format(s.trackingRequests)} of ${network.format(s.totalRequests)}`}
          </div>
          <div className={styles.kpiLabel}>Requests classified as tracking</div>
          <div className={styles.kpiSub}>
            {TRACKING_SCOPE}{" "}{unknownTracking ? `${requestTotalNote} ` : null}
            {network.label
              ? network.label === "Unavailable" ? "Shields matching unavailable" : network.label
              : lists.label
                ? `Shields filter lists ${lists.label.toLowerCase()}. Total requests: ${network.format(s.totalRequests)}.`
                : `Shields rule matches: ${lists.format(s.shieldsBlockedStandard)} standard, ${lists.format(s.shieldsBlockedAggressive)} aggressive.`}
          </div>
        </div>
        <div className={styles.kpiCard}>
          <div className={styles.kpiValue}>
            {cookies.format(s.cookiesTotal)}
          </div>
          <div className={styles.kpiLabel}>Cookies</div>
          <div className={styles.kpiSub}>
            {activeArm.probes.cookies.status === "unavailable"
              ? "Cookie capture unavailable"
              : cookies.label
                ? cookies.label
                : `${cookies.format(s.thirdPartyCookies)} third-party · ${cookies.format(s.partitionedCookies)} partitioned · ${cookies.format(s.longLivedCookies)} lasting over 30 days`}
          </div>
        </div>
        <div className={styles.kpiCard}>
          <div className={styles.kpiValue}>
            {formatArmProbeCountV3(activeArm, "beacons", s.beaconPlatforms)}
          </div>
          <div className={styles.kpiLabel}>Analytics and ad platforms</div>
          <div className={styles.kpiSub}>
            {activeArm.probes.beacons.status === "unavailable" || activeArm.probes.network.status === "unavailable"
              ? "Beacon check unavailable"
              : !activeVisit.showCounts
                ? "Not measured"
                : `Same-site endpoint groups (GA4, Meta, TikTok or Zaraz): ${formatArmProbeCountV3(activeArm, "beacons", s.serverSideTaggingEndpoints)}`}
          </div>
        </div>
        <div className={styles.kpiCard}>
          <div className={styles.kpiValue}>
            {consentWithheld ? "Withheld" : activeArm.consent.banner.detected
              ? "Found"
              : activeConsentComplete
                ? "None"
                : activeArm.probes.consent.status === "partial"
                  ? "Incomplete"
                  : "Not run"}
          </div>
          <div className={styles.kpiLabel}>Consent Controls</div>
          <div className={styles.kpiSub}>
            {consentWithheld ? activeConsentIncompleteSentence : activeArm.consent.banner.detected
              ? activeArm.consent.banner.cmp ?? "Consent control detected"
              : activeConsentComplete
                ? "Not detected by this scanner"
                : activeConsentIncompleteSentence}
          </div>
        </div>
        <div className={styles.kpiCard}>
          <div className={styles.kpiValue}>{typingCount}</div>
          <div className={styles.kpiLabel}>Typing test transmissions</div>
          <div className={styles.kpiSub}>{typingSummaryV3(activeArm, typingTestNote(activeArm))}</div>
        </div>
        <div className={styles.kpiCard}>
          <div className={styles.kpiValue}>{formatArmProbeCountV3(activeArm, "cname", activeCnameCloaks.length)}</div>
          <div className={styles.kpiLabel}>Tracking aliases</div>
          <div className={styles.kpiSub}>Site subdomains pointing to tracking services through a CNAME record.</div>
        </div>
        <div className={styles.kpiCard}>
          <div className={styles.kpiValue}>
            {formatArmProbeCountV3(activeArm, "fingerprinting", countElevatedFingerprintKindsV3(activeArm.fingerprinting))}
          </div>
          <div className={styles.kpiLabel}>Elevated fingerprinting or replay signals</div>
          <div className={styles.kpiSub}>Activity that can distinguish browsers or monitor page changes for possible session replay.</div>
        </div>
      </section>

      {/* Visit comparisons */}
      {allArms.length > 1 && (
        <section className={styles.panel} id="v3-visits" tabIndex={-1}>
          <h2 className={styles.sectionTitle}>Visit comparisons</h2>
          {comparison.available === 0 && (
            <p className={styles.highlightDetail}>
              <strong>{[...new Set(comparison.rows.map(row => row.note))].join(". ")}.</strong>{" "}
              Select a visit below to inspect its evidence and limits.
            </p>
          )}
          <p className={styles.subtitle}>
            {comparison.limits}
            {comparison.available > 0 ? " Differences are relative to the baseline. Blocked counts are totals for each visit." : ""}
            {!localOnly && allArms.some(a => a.conditions.gpcEnabled !== allArms[0].conditions.gpcEnabled) && <>
              {" "}<a className={styles.link} href={publicLibraryUrl("/investigate/live/#review=signals")}
                target="_blank" rel="noreferrer">Plan repeated signal checks (new tab)</a> with permission.
              This link carries no website or report ID.
            </>}
          </p>
          <div className={styles.interventionGrid}>
            <button
              type="button"
              aria-pressed={activeArmIndex === 0}
              className={`${styles.interventionCard} ${activeArmIndex === 0 ? styles.interventionCardActive : ""}`}
              onClick={() => selectVisit(0)}
            >
              <strong>{report.leadArm.label}</strong>
              <div className={styles.highlightDetail}>Baseline · {comparison.baseline.description}</div>
              {comparison.baseline.deliveryUnconfirmed && <div className={styles.highlightDetail}>Delivery unconfirmed for some requests.</div>}
              {allArms.some((a) => a.conditions.gpcEnabled) && (
                <div className={styles.highlightDetail}>{comparison.baseline.gpcEvidence}</div>
              )}
              <div className={styles.deltaRow}>
                {report.leadArm.probes.network.status === "unavailable" ? (
                  <span>Capture unavailable</span>
                ) : !comparison.baseline.showCounts ? (
                  <span>Not measured</span>
                ) : (
                  <>
                    <span>{leadNetwork.format(leadCounts.totalRequests)} {leadCounts.totalRequests === 1 ? "request" : "requests"}</span>
                    <span>
                      {leadNetwork.format(leadCounts.thirdPartyDomains)} third-party {leadCounts.thirdPartyDomains === 1 ? "domain" : "domains"}
                    </span>
                    <span>
                      {report.leadArm.probes.cookies.status === "unavailable"
                        ? "Cookies unavailable"
                        : report.leadArm.probes.cookies.status === "skipped"
                          ? "Cookies not checked"
                          : `${leadCookies.format(leadCounts.cookiesTotal)} ${leadCounts.cookiesTotal === 1 ? "cookie" : "cookies"}`}
                    </span>
                  </>
                )}
              </div>
            </button>
            {comparison.rows.map(({ arm, delta, visit, note }, index) => (
              <button
                key={index}
                type="button"
                aria-pressed={activeArmIndex === index + 1}
                className={`${styles.interventionCard} ${activeArmIndex === index + 1 ? styles.interventionCardActive : ""}`}
                onClick={() => selectVisit(index + 1)}
              >
                <strong>{arm.label}</strong>
                <div className={styles.highlightDetail}>Visit {index + 2} · {visit.description}</div>
                {visit.deliveryUnconfirmed && <div className={styles.highlightDetail}>Delivery unconfirmed for some requests.</div>}
                {(arm.conditions.gpcEnabled || report.leadArm.conditions.gpcEnabled) && (
                  <div className={styles.highlightDetail}>{visit.gpcEvidence}</div>
                )}
                {arm.consent.mode !== "observe" && (
                  <div className={styles.highlightDetail}>{describeConsentEvidenceV3(arm.consent)}</div>
                )}
                {delta ? (
                  <div className={styles.deltaRow}>
                    <span>Requests: {formatDeltaV3(delta.requestsDelta)}</span>
                    <span>Third-party domains: {formatDeltaV3(delta.thirdPartyDomainsDelta)}</span>
                    <span>Cookies: {formatDeltaV3(delta.cookiesDelta)}</span>
                    {delta.shieldsBlockedCount > 0 && <span>Blocked {delta.shieldsBlockedCount}</span>}
                    {note && <span>{note}</span>}
                  </div>
                ) : (
                  <div className={styles.deltaRow}>
                    <span>{note}</span>
                  </div>
                )}
              </button>
            ))}
          </div>
          <div className={reportStyles.jumps}>
            {jump("finding", `Read the finding for visit ${activeArmIndex + 1}`)}
            {jump(activeTab, `Visit ${activeArmIndex + 1} · ${evidenceTabs.find(([id]) => id === activeTab)?.[1]}`)}
          </div>
        </section>
      )}

      {findings.remaining.length > 0 && (
        <section className={styles.panel} id="v3-observations" tabIndex={-1}>
          <h2 className={styles.sectionTitle}>Other observations</h2>
          <ul className={styles.highlightsList}>
            {findings.remaining.map((h) => (
              <li key={h.id} className={styles.highlightItem}>
                <div className={styles.highlightTitle}>{h.title}</div>
                <div className={styles.highlightDetail}>{h.detail}</div>
                {proof(h.id, "observations")}
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* On-Screen Phase Waterfall Timeline */}
      <section className={styles.panel}>
        <h2 className={styles.sectionTitle}>Requests by stage of the visit ({activeArm.label})</h2>
        <div className={styles.waterfallList}>
          <div className={styles.waterfallLegend}>
            <span><i className={styles.waterfallSeg1p} />First-party</span>
            <span><i className={styles.waterfallSeg3p} />{lists.label ? "Third-party" : "Other third-party"}</span>
            {!lists.label && <span><i className={styles.waterfallSegTrack} />Third-party tracking</span>}
          </div>
          <p>Requests are grouped by the stage recorded in the log. Traffic can continue while a step is skipped.
            A stage label does not establish what caused a request.</p>
          {phaseTimeline.map((row) => {
            const netUnavailable = activeArm.probes.network.status === "unavailable";
            const visitUnmeasured = !activeVisit.showCounts;
            const trackUnavailable = Boolean(lists.label);
            const trackCount =
              netUnavailable || visitUnmeasured || trackUnavailable
                ? 0
                : Math.min(row.totalRequests, row.trackingRequests);
            // Tracking requests are a subset of the phase's third-party
            // requests, so the third-party segment draws only the rest.
            const nonTrack3p =
              netUnavailable || visitUnmeasured
                ? 0
                : Math.max(0, Math.min(row.thirdPartyRequests, row.totalRequests) - trackCount);
            const firstParty =
              netUnavailable || visitUnmeasured
                ? 0
                : Math.max(0, row.totalRequests - trackCount - nonTrack3p);
            const p1 = (firstParty / maxPhaseReq) * 100;
            const p3 = (nonTrack3p / maxPhaseReq) * 100;
            const pt = (trackCount / maxPhaseReq) * 100;
            const reqLabel = network.format(row.totalRequests);
            const trkLabel = trackingLabel(row.trackingRequests);
            const bcnLabel = row.beacons > 0
              ? ` · ${formatArmProbeCountV3(activeArm, "beacons", row.beacons)} analytics endpoint ${row.beacons === 1 ? "group" : "groups"}`
              : "";
            const status = row.status === "skipped" ? "Skipped" : row.status === "partial" ? "Did not finish"
              : row.status === "failed" ? "Failed" : "";
            const gap = row.phase === "policy-check" && !row.totalRequests && !row.beacons
              ? "Policy page traffic is not recorded"
              : row.status === "skipped" && !row.totalRequests && !row.beacons ? "Step skipped" : null;
            const breakdown = `${network.format(firstParty)} first-party · ${network.format(nonTrack3p)} ${trackUnavailable ? "third-party" : "other third-party"}`;
            return (
              <div key={row.phase} className={styles.waterfallRow}>
                <div>
                  <strong>{row.label}</strong>{" "}
                  <span style={{ color: "var(--a-slate)" }}>
                    {status}
                    {row.status !== "skipped" && (row.durationMs !== undefined
                      ? ` (${row.durationMs}ms)`
                      : typingWithheld && row.phase === "active-input"
                        ? "(status withheld: older or unrecognized scanner version)"
                        : "(phase not recorded)")}
                  </span>
                </div>
                <div
                  className={styles.waterfallBarTrack}
                  title={
                    gap ?? (netUnavailable
                      ? "Network capture unavailable"
                      : visitUnmeasured
                        ? "Visit not measured"
                        : `${reqLabel} requests (${trkLabel})`)
                  }
                >
                  <div className={styles.waterfallSeg1p} style={{ width: `${p1}%` }} />
                  <div className={styles.waterfallSeg3p} style={{ width: `${p3}%` }} />
                  <div className={styles.waterfallSegTrack} style={{ width: `${pt}%` }} />
                </div>
                <div className={styles.mono}>
                  {gap ?? (netUnavailable
                    ? "Capture unavailable"
                    : visitUnmeasured
                      ? "Not measured"
                      : `${reqLabel} ${row.totalRequests === 1 ? "request" : "requests"} · ${trkLabel} · ${breakdown}${bcnLabel}`)}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Request Initiator Breakdown */}
      <section className={styles.panel} tabIndex={-1} aria-label="Request initiators">
        <div className={styles.heroHeader}>
          <div>
            <h2 className={styles.sectionTitle}>
              What started the requests?
            </h2>
            {causalityRoots.length > 0 && (
              <p className={styles.subtitle}>
                Choose a script or tag manager to see requests linked to it. {SCRIPT_NAME_LIMIT_V3}
                {causalityRoots.length > initiatorLimit && (
                  <>
                    {" "}Showing {shownRoots.length} of {causalityRoots.length} initiators, most tracking requests first.{" "}
                    <button type="button" className={styles.btn} aria-expanded={allInitiators}
                      onClick={() => setAllInitiators(value => !value)}>
                      {allInitiators ? "Show fewer initiators" : "Show all initiators"}
                    </button>
                  </>
                )}
              </p>
            )}
          </div>
          {selectedInitiator && (
            <button
              type="button"
              className={`${styles.btn} ${reportStyles.initiatorButton}`}
              onClick={(event) => {
                event.currentTarget.closest<HTMLElement>("section")?.focus();
                setReqInitiatorFilter("");
                setReqPage(1);
              }}
            >
              Clear initiator filter ({selectedInitiator.label})
            </button>
          )}
        </div>

        {causalityRoots.length === 0 ? (
          <div className={styles.emptyState}>
            {minimalFootprint
              ? `${minimalFootprint.title}.`
              : "Third-party request data is unavailable or incomplete for this visit."}
          </div>
        ) : (
          <div className={styles.causalityGrid} style={{ marginTop: 12 }}>
            {shownRoots.map((root) => (
              <div key={root.rootId} className={styles.causalityCard}>
                <div className={styles.causalityHead}>
                  <div>
                    <button
                      type="button"
                      id={selectedInitiator === root ? "v3-selected-source" : undefined}
                      aria-pressed={selectedInitiator === root}
                      className={`${styles.btn} ${reportStyles.initiatorButton} ${selectedInitiator === root ? styles.btnActive : ""}`}
                      onClick={() => {
                        setReqInitiatorFilter(selectedInitiator === root ? "" : root.rootId);
                        selectTab("requests");
                        setReqPage(1);
                      }}
                    >
                      <span className={styles.mono}>
                        {root.label}
                        {devMode && root.line !== null ? `:${root.line}` : ""}
                      </span>
                    </button>{" "}
                    <span className={styles.chip}>
                      {root.attribution === "unknown"
                        ? "Unknown initiator"
                        : root.isFirstPartyScript
                          ? "1st-party trigger"
                          : "3rd-party chain"}
                    </span>
                  </div>
                  {selectedInitiator === root && (
                    <button type="button" className={`${styles.btn} ${reportStyles.screenOnly}`}
                      onClick={() => {
                        selectTab("requests");
                        setReqPage(1);
                        setArrival({ id: "v3-matching-requests" });
                      }}>
                      View {filteredRequests.length} matching {filteredRequests.length === 1 ? "request" : "requests"}
                    </button>
                  )}
                  <div className={styles.mono} style={{ fontSize: 12 }}>
                    {network.format(root.totalRequests)} {root.totalRequests === 1 ? "request" : "requests"} ·{" "}
                    {trackingLabel(root.trackingRequests)}{" "}
                    · {network.format(root.distinctEntities)} {root.distinctEntities === 1 ? "service" : "services"}
                  </div>
                </div>
                <div className={styles.causalityEntities}>
                  {root.entities.map((ent) => {
                    const label = `${serviceLabelV3(ent.entity)} (${ent.parentOrg}) · ${ent.requests}` +
                      (!lists.label && ent.trackingRequests > 0 ? ` · ${trackingLabel(ent.trackingRequests)}` : "");
                    const chip = `${styles.chip} ${!lists.label && ent.trackingRequests > 0 ? styles.chipLoud : styles.chipInfo}`;
                    if (!ent.attributed || serviceLabelV3(ent.entity) !== ent.entity) return <span key={ent.entity} className={chip}>{label}</span>;
                    return (
                      <a
                        key={ent.entity}
                        href={resolveV3StaticPageUrl(`/catalog/?entity=${encodeURIComponent(ent.entity)}#vendor-simulator`, STATIC_BASE_PATH)}
                        className={chip}
                        style={{ textDecoration: "none" }}
                      >
                        {label}
                      </a>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Developer Mode Panel: Exact Brave Shields Filter Rules & Rewrites */}
      {devMode && (
        <section className={styles.panel}>
          <h2 className={styles.sectionTitle}>
            Developer Mode: Exact Matched Brave Shields Rules &amp; $removeparam Diffs ({lists.format(devRules.length)})
          </h2>
          {devRules.length === 0 ? (
            <div className={styles.emptyState}>
              {lists.label
                ? "Filter matching was unavailable for this visit."
                : "No matching rules appear in the recorded requests."}
            </div>
          ) : (
            <div ref={watchTableWidth} className={styles.tableWrap} role="region" aria-label="Blocking rule matches" tabIndex={0}>
              <table className={`${styles.table} ${reportStyles.ruleTable}`}>
                <thead>
                  <tr>
                    <th>Filter Rule</th>
                    <th>Filter List</th>
                    <th>Action</th>
                    <th className={styles.num}>Hits</th>
                    <th>Target Hosts</th>
                    <th>Recorded Script(s)</th>
                  </tr>
                </thead>
                <tbody>
                  {devRules.map((r) => (
                    <tr key={ruleKey(r)}>
                      <td className={styles.mono}>
                        {r.rule}
                        {r.exception ? <div style={{ color: "var(--a-prussian)" }}>Exception: {r.exception}</div> : null}
                      </td>
                      <td>{r.list}</td>
                      <td className={styles.mono}>
                        {r.shouldBlockStandard
                          ? "Matched (Std)"
                          : r.shouldBlockAggressive
                            ? "Matched (Agg)"
                            : r.hasUrlRewrite
                              ? "$removeparam"
                              : "Matched"}
                        {r.redirect ? ` · redirect:${r.redirect}` : ""}
                      </td>
                      <td className={styles.num}>{lists.format(r.matchedRequests)}</td>
                      {ruleCell(r, "target hosts")}
                      {ruleCell(r, "recorded initiators")}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      <section className={styles.panel}>
        <h2 className={styles.sectionTitle}>Evidence for this visit</h2>
        <div className={`${styles.tabs} ${reportStyles.screenOnly}`} role="tablist" aria-label="Evidence sections" data-evidence-tabs ref={connectEvidenceTabs}>
          {evidenceTabs.map(([id, label], index) => (
            <button
              key={id}
              id={`v3-tab-${id}`}
              type="button"
              value={id}
              role="tab"
              tabIndex={activeTab === id ? 0 : -1}
              aria-selected={activeTab === id}
              aria-controls={activeTab === id ? `v3-panel-${id}` : undefined}
              className={`${styles.tabBtn} ${activeTab === id ? styles.tabBtnActive : ""}`}
              onClick={() => selectTab(id)}
              onKeyDown={(event) => {
                const count = evidenceTabs.length;
                const next = event.key === "Home" ? 0
                  : event.key === "End" ? count - 1
                  : event.key === "ArrowRight" ? (index + 1) % count
                  : event.key === "ArrowLeft" ? (index + count - 1) % count
                  : null;
                if (next === null) return;
                event.preventDefault();
                const nextTab = evidenceTabs[next][0];
                selectTab(nextTab, true);
                event.currentTarget.parentElement?.querySelector<HTMLButtonElement>(`#v3-tab-${nextTab}`)?.focus();
              }}
            >
              {label}
            </button>
          ))}
        </div>
        {printing && <p>Printed evidence section · {evidenceTabs.find(([id]) => id === activeTab)?.[1]}.
          Only the selected visit and section are expanded in this copy.</p>}

        <div role="tabpanel" id={`v3-panel-${activeTab}`} aria-labelledby={`v3-tab-${activeTab}`}
          tabIndex={0} className={reportStyles.evidencePanel}>
          <div className={reportStyles.jumps}>
            <span className={reportStyles.visitLabel}>Visit {activeArmIndex + 1} · {activeArm.label}</span>
            {backToFinding}
          </div>

        {activeTab === "requests" && (
          <>
            <p className={reportStyles.evidenceIntro}>
              The log includes attempts the browser blocked or handled locally. The totals above exclude those
              destinations but include earlier third-party redirects.
              {" "}Search includes first-party rows unless you select the third-party filter. One row can match several services through redirects or site aliases.
              {activeVisit.deliveryUnconfirmed && " “Delivery unconfirmed” means the scanner could not verify a response from the final server. The request may still have arrived."}
              {" "}A rule match alone does not show that Shields blocked a request.
              {!lists.label && activeVisit.showCounts && unmatchedBlocks > 0 && (
                <> {unmatchedBlocks} recorded {unmatchedBlocks === 1 ? "row matched" : "rows matched"} the {shields} rules without a recorded block.</>
              )}
            </p>
            <RequestBreakdown arm={activeArm} counts={observation.requestBreakdown} openRequest={openRequest} />
            {!!activeArm.probes.network.preconnectionFailures && (
              <p>{activeArm.probes.network.preconnectionFailures} attempted requests failed before connection and are excluded from the log.</p>
            )}
            {countProbeStatusV3(activeArm.probes.network) !== "complete" && (
              <div className={styles.highlightItem} style={{ marginBottom: 12 }}>
                Network capture coverage: <strong>{countProbeStatusV3(activeArm.probes.network)}</strong>
                {activeArm.probes.network.reason ? ` (${formatProbeReasonV3(activeArm.probes.network.reason)})` : ""}
                {activeArm.probes.network.omittedCount
                  ? `, ${activeArm.probes.network.omittedCount} record(s) omitted or dropped.`
                  : "."}
              </div>
            )}
            <div className={`${styles.formGrid} ${reportStyles.screenOnly}`} style={{ marginBottom: 12 }}>
              <label className={styles.fieldLabel}>
                Search host, path, redirect, entity, or Shields rule
                <input
                  className={styles.input}
                  value={reqQuery}
                  onChange={(e) => {
                    setReqQuery(e.target.value);
                    setReqPage(1);
                  }}
                  placeholder="e.g. doubleclick, Meta, ||google-analytics..."
                />
              </label>
              <label className={styles.fieldLabel}>
                Visit stage
                <select
                  className={styles.select}
                  value={reqPhase}
                  onChange={(e) => {
                    setReqPhase(e.target.value as ScanPhaseName | "all");
                    setReqPage(1);
                  }}
                >
                  <option value="all">All stages</option>
                  {(["passive-load", "consent-choice", "scroll-interaction", "active-input"] as const).map(name =>
                    <option key={name} value={name}>{stageLabel(name)}</option>)}
                </select>
              </label>
              <div className={styles.checkboxRow} style={{ marginTop: 0 }}>
                <label className={styles.checkboxLabel}>
                  <input
                    type="checkbox"
                    checked={reqOnly3p}
                    onChange={(e) => {
                      setReqOnly3p(e.target.checked);
                      setReqPage(1);
                    }}
                  />
                  Third-party only
                </label>
                <label className={styles.checkboxLabel}>
                  <input
                    type="checkbox"
                    checked={reqOnlyShields}
                    onChange={(e) => {
                      setReqOnlyShields(e.target.checked);
                      setReqPage(1);
                    }}
                  />
                  Shields-matched only
                </label>
              </div>
            </div>
            {requestRows.length > 0 && !hasOtherParties && !reqOnly3p && (
              <p className={styles.subtitle}>
                No third-party requests or redirects appear in the recorded rows. First-party requests are shown.
              </p>
            )}
            {selectedInitiator && (
              <div className={reportStyles.matchSummary}>
                <h3 className={styles.subHeading} tabIndex={-1} id="v3-matching-requests">
                  Requests from {selectedInitiator.label}
                </h3>
                <p>{[reqOnly3p && "Third-party only", reqOnlyShields && "Shields-matched only",
                  reqPhase !== "all" && stageLabel(reqPhase), reqQuery.trim() && "Search applied"].filter(Boolean).join(" · ")}</p>
                <div className={reportStyles.jumps}>
                  <button type="button" className={reportStyles.tool} onClick={() => {
                    if (!shownRoots.includes(selectedInitiator)) setAllInitiators(true);
                    setArrival({ id: "v3-selected-source" });
                  }}>Back to selected source</button>
                </div>
              </div>
            )}
            {filtersApplied && activeArm.network.length > 0 && (
              <div className={styles.actionsRow}>
                <span>{filteredRequests.length} of {activeArm.network.length} recorded rows match the filters.</span>
                <button
                  type="button"
                  className={`${styles.btn} ${reportStyles.screenOnly}`}
                  onClick={(event) => {
                    // This button disappears on reset. Leave focus in the same panel.
                    event.currentTarget.closest<HTMLElement>('[role="tabpanel"]')?.focus();
                    clearRequestFilters();
                  }}
                >
                  Show all requests
                </button>
              </div>
            )}
            {activeArm.network.length > 0 && !filteredRequests.length && (
              <p className={styles.subtitle}>No recorded rows match these filters. Change the filters or show all requests.</p>
            )}
            {printing && <p>{requestRange}. {filtersApplied ? "The request list is filtered." : ""}</p>}
            <ResultStatusV3 message={requestRange} />
            <div tabIndex={-1} id="v3-page-range" className={reportStyles.screenOnly}>
              {totalPages > 1 && <p className={styles.subtitle}>{requestRange}</p>}
            </div>
            <div ref={watchTableWidth} className={styles.tableWrap} role="region" aria-label="Request log" tabIndex={0}>
              <table className={`${styles.table} ${styles.reflow}`} role="table" aria-label="Requests">
                <thead role="rowgroup">
                  <tr role="row">
                    <th role="columnheader" scope="col" id="v3-log-0">Method / Status</th>
                    <th role="columnheader" scope="col" id="v3-log-1">Domain &amp; URL</th>
                    <th role="columnheader" scope="col" id="v3-log-2">Party, service and owner</th>
                    <th role="columnheader" scope="col" id="v3-log-3">Visit stage</th>
                    <th role="columnheader" scope="col" id="v3-log-4">Shields rule match</th>
                    {devMode && <th role="columnheader" scope="col" id="v3-log-5">Initiator &amp; Headers</th>}
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  {pageRequests.map(({ req, index, redirects, related }) => (
                    <tr key={req.id} id={"v3-log-row-" + index} tabIndex={-1} role="row">
                      <td className={styles.mono} role="cell" data-label="Method / Status" headers="v3-log-0">
                        {req.method} {req.status ?? "-"}{req.preflightAnsweredLocally ? " (local permission check)" : ""}
                        {hasUnconfirmedDeliveryV3(req) && <div>Delivery unconfirmed</div>}
                        <div style={{ color: "var(--a-slate)" }}>{req.resourceType}</div>
                      </td>
                      <td className={styles.mono} role="cell" data-label="Domain & URL" headers="v3-log-1">
                        <strong>{req.domain}</strong>
                        <div style={{ color: "var(--a-slate)" }}>{req.url}</div>
                        {req.postBodyKnownEmpty && <div>Outgoing Content-Length confirmed an empty POST.</div>}
                        {redirects.length > 0 && (
                          <div className={reportStyles.redirects}>
                            Redirected from
                            <ol>
                              {redirects.map((url, index) => <li key={index}>{redirectLabelV3(req.redirectHops?.[index])} · {url}</li>)}
                            </ol>
                          </div>
                        )}
                      </td>
                      <td role="cell" data-label="Party, service and owner" headers="v3-log-2">
                        {req.entity ? (
                          <>
                            <div>{req.thirdParty ? "Third-party" : "First-party"}</div>
                            <strong>{serviceLabelV3(req.entity.entity, req)}</strong>
                            <div style={{ color: "var(--a-slate)" }}>
                              {req.entity.parentOrg} · {req.entity.category}
                            </div>
                          </>
                        ) : (
                          <span style={{ color: "var(--a-slate)" }}>
                            {req.thirdParty ? "Unidentified third party" : "First-party"}
                          </span>
                        )}
                        {related.map(service => <div key={service.entity}>
                          Redirect or site alias · <strong>{serviceLabelV3(service.entity)}</strong>
                          {service.parentOrg !== service.entity && <> · {service.parentOrg}</>}
                        </div>)}
                      </td>
                      <td className={styles.mono} role="cell" data-label="Visit stage" headers="v3-log-3">{stageLabel(req.phase)}</td>
                      <td className={styles.mono} role="cell" data-label="Shields rule match" headers="v3-log-4">
                        {req.shields.matched ? (
                          <>
                            <span className={`${styles.chip} ${styles.chipLoud}`}>
                              {req.shields.blocked
                                ? "Blocked"
                                : req.shields.shouldBlockStandard
                                  ? "Matched (Std)"
                                  : req.shields.shouldBlockAggressive
                                    ? "Matched (Agg)"
                                    : "Matched"}
                            </span>
                            {req.shields.rule && <div style={{ marginTop: 4 }}>{req.shields.rule}</div>}
                            {req.shields.list && <div style={{ color: "var(--a-slate)" }}>{req.shields.list}</div>}
                          </>
                        ) : (
                          "-"
                        )}
                      </td>
                      {devMode && (
                        <td className={styles.mono} role="cell" data-label="Initiator & Headers" headers="v3-log-5">
                          <div>
                            {req.initiator?.scriptUrl ??
                              (req.initiator?.type === "parser"
                                ? "HTML Document Parser"
                                : req.initiator?.type
                                  ? `unknown (${req.initiator.type})`
                                  : "unknown")}
                          </div>
                          {req.requestHeaders && Object.keys(req.requestHeaders).length > 0 && (
                            <div style={{ color: "var(--a-slate)", marginTop: 4 }}>
                              Req: {Object.entries(req.requestHeaders).map(([k, v]) => `${k}=${v}`).join("; ")}
                            </div>
                          )}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className={styles.pagination}>
              <span>{requestRange}</span>
              <div className={`${styles.actionsRow} ${reportStyles.screenOnly}`}>
                <button
                  type="button"
                  className={styles.btn}
                  aria-disabled={currentPage <= 1}
                  onClick={() => {
                    if (currentPage > 1) {
                      setReqPage(currentPage - 1);
                      setArrival({ id: "v3-page-range" });
                    }
                  }}
                >
                  Prev
                </button>
                <span>
                  Page {currentPage} / {totalPages}
                </span>
                <button
                  type="button"
                  className={styles.btn}
                  aria-disabled={currentPage >= totalPages}
                  onClick={() => {
                    if (currentPage < totalPages) {
                      setReqPage(currentPage + 1);
                      setArrival({ id: "v3-page-range" });
                    }
                  }}
                >
                  Next
                </button>
              </div>
            </div>
          </>
        )}

        {activeTab === "beacons" && (
          <div ref={watchTableWidth} className={styles.tableWrap} role="region" aria-label="Analytics requests" tabIndex={0}>
            <p className={reportStyles.evidenceIntro}>
              Beacons are requests that report events such as page views or scrolling to analytics and advertising services.
            </p>
            {activeArm.beacons.length === 0 ? (
              <div className={styles.emptyState}>
                {activeArm.probes.beacons.status === "complete" && activeVisit.measured && !network.partial
                  ? "The scanner decoded no analytics or advertising beacons during this visit."
                  : "The scanner could not fully check for beacons during this visit."}
              </div>
            ) : (
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>Platform</th>
                    <th>Endpoint Host</th>
                    <th>Endpoint Mode</th>
                    <th>Events &amp; Scroll</th>
                    <th>Consent Mode</th>
                    <th>Contact-Data Fields</th>
                    <th className={styles.num}>Requests</th>
                  </tr>
                </thead>
                <tbody>
                  {activeArm.beacons.map((b, i) => {
                    const contactIds = getContactIdentifierCategoriesV3(b.identifierCategories);
                    const empty = b.complete ? "none" : "Not fully read";
                    const names = beaconDisplayNamesV3(b);
                    const response = responses.get(i);
                    return (
                      <tr key={`${b.platform}-${b.endpointHost}-${i}`}>
                        <td>
                          <strong>{names.platform}</strong>
                          <div style={{ color: "var(--a-slate)" }}>{names.product}</div>
                        </td>
                        <td className={styles.mono}>{b.endpointHost}
                          {response !== undefined && <div><button type="button" className={reportStyles.tool}
                            onClick={() => openRequest(response)}>View 2xx response · row {response + 1}</button></div>}
                        </td>
                        <td>
                          {(() => {
                            const mode = beaconEndpointModeLabelV3(b);
                            if (mode !== "Third-party") {
                              return <span className={`${styles.chip} ${styles.chipInfo}`}>{mode}</span>;
                            }
                            return mode;
                          })()}
                        </td>
                        <td className={styles.mono}>
                          {b.events.join(", ") || (b.complete ? "No event identified" : empty)}
                          {b.scrollDepths.length > 0 ? ` (scroll: ${b.scrollDepths.join("%, ")}%)` : ""}
                        </td>
                        <td className={styles.mono}>
                          {b.consentModeSignals.length > 0
                            ? [...new Set(b.consentModeSignals.map(c =>
                                `${c.gcs ?? "gcd"} (ad:${c.adStorage}, an:${c.analyticsStorage})`))].join("; ")
                            : empty}
                        </td>
                        <td className={styles.mono}>
                          {contactIds.length > 0 ? (
                            <span className={`${styles.chip} ${styles.chipLoud}`}>
                              {contactIds.join(", ")}
                            </span>
                          ) : empty}
                        </td>
                        <td className={styles.num}>{b.requests}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        )}

        {activeTab === "cookies" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
            <div ref={watchTableWidth} className={styles.tableWrap} role="region" aria-label="Recorded cookies" tabIndex={0}>
              <h3 style={{ margin: "0 0 8px", fontSize: 14 }}>Cookies ({cookiesCount})</h3>
              {activeArm.cookies.some((cookie) => cookie.setVia === "js") && (
                <p className={reportStyles.evidenceIntro}>
                  Earlier reports matched script write attempts by cookie name. A matching name alone cannot
                  establish who set a stored cookie.
                </p>
              )}
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Domain</th>
                    <th>Party and partition</th>
                    <th>Source</th>
                    <th className={styles.num}>Lifetime (days)</th>
                    <th>Flags</th>
                  </tr>
                </thead>
                <tbody>
                  {activeArm.cookies.map((c, idx) => (
                    <tr key={`${c.domain}-${c.name}-${idx}`}>
                      <td className={styles.mono}>{c.name}</td>
                      <td className={styles.mono}>{c.domain}</td>
                      <td>
                        {c.thirdParty ? "Third-party" : "First-party"}
                        {c.partitionKey ? ` · Partitioned (${c.partitionKey})` : ""}
                      </td>
                      <td>{c.httpOnly ? "HTTP" : "Unknown"}</td>
                      <td className={styles.num}>{c.session ? "Session" : c.ttlDays === 0 ? "0 (rounded, non-session)" : c.ttlDays ?? "-"}</td>
                      <td className={styles.mono}>
                        {[c.secure ? "Secure" : "", c.httpOnly ? "HttpOnly" : "", c.sameSite]
                          .filter(Boolean)
                          .join(" · ")}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div ref={watchTableWidth} className={styles.tableWrap} role="region" aria-label="Storage keys and stores" tabIndex={0}>
              <h3 style={{ margin: "0 0 8px", fontSize: 14 }}>
                Browser storage ({storageCount})
              </h3>
              <p className={reportStyles.evidenceIntro}>
                The phase shows when the scanner first saw a key. The page may have written it earlier.
                Earlier snapshots sample up to 12 frames. Other keys can first appear in the final read.
                IndexedDB and cache names are checked only at the end. Separate storage partitions can contain the same name.
              </p>
              <p className={reportStyles.evidenceIntro}>
                WebSocket attempts ({formatArmProbeCountV3(activeArm, "websockets", s.websocketsTotal)}) ·
                Service workers ({formatArmProbeCountV3(activeArm, "serviceWorkers", s.serviceWorkersTotal)})
              </p>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>Area</th>
                    <th>Origin</th>
                    <th>Key / Store (values redacted)</th>
                    <th>First observed</th>
                    <th className={styles.num}>Value size or entry count</th>
                  </tr>
                </thead>
                <tbody>
                  {activeArm.storage.map((st, idx) => (
                    <tr key={`${st.origin}-${st.area}-${st.keyOrStore}-${idx}`}>
                      <td className={styles.mono}>{st.area}</td>
                      <td className={styles.mono}>{st.origin}</td>
                      <td className={styles.mono}>{st.keyOrStore}</td>
                      <td className={styles.mono}>{stageLabel(st.phase)}</td>
                      <td className={styles.num}>{storageMeasurement(st, legacyStorageUnits)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {activeArm.websockets.length > 0 && (
              <div ref={watchTableWidth} className={styles.tableWrap} role="region" aria-label="WebSocket attempts" tabIndex={0}>
                <h3 style={{ margin: "0 0 8px", fontSize: 14 }}>
                  WebSocket attempts
                </h3>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th>Endpoint</th>
                      <th>Party / Service</th>
                      <th>Phase</th>
                      <th className={styles.num}>Frames (sent / recv)</th>
                      <th className={styles.num}>Bytes (sent / recv)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {activeArm.websockets.map((ws) => (
                      <tr key={`ws-${ws.id}-${ws.url}`}>
                        <td className={styles.mono}>
                          <div>{ws.domain}</div>
                          {!confirmedWebSocketHostV3(ws) && <div>Connection unconfirmed</div>}
                          <div style={{ fontSize: 11, color: "var(--a-slate)", wordBreak: "break-all" }}>{ws.url}</div>
                        </td>
                        <td>
                          {ws.thirdParty ? "Third-party" : "First-party"}
                          {ws.entity ? ` · ${serviceLabelV3(ws.entity.entity)}` : ""}
                        </td>
                        <td className={styles.mono}>{stageLabel(ws.phase)}</td>
                        <td className={styles.num}>
                          {ws.framesSent} / {ws.framesReceived}
                        </td>
                        <td className={styles.num}>
                          {ws.bytesSent.toLocaleString("en-US")} / {ws.bytesReceived.toLocaleString("en-US")} B
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {(activeArm.serviceWorkers.length > 0 || activeArm.network.some(row => row.fromServiceWorker)) && (
              <p>Responses marked as served by a service worker in the recorded rows · {activeArm.network.filter(row => row.fromServiceWorker).length}.
                {" "}{isPreV331ScannerVersionV3(report.provenance.scannerVersion)
                  ? "Older per-script counts used the request address and can miss or misattribute responses."
                  : isPreV332ScannerVersionV3(report.provenance.scannerVersion)
                    ? "A waiting worker update could hide responses handled by the active script. Check the recorded network rows."
                    : "Per-script counts use the client’s scope. Responses with missing or ambiguous attribution stay unassigned."}
              </p>
            )}
            {activeArm.serviceWorkers.length > 0 && (
              <div ref={watchTableWidth} className={styles.tableWrap} role="region" aria-label="Service workers" tabIndex={0}>
                <h3 style={{ margin: "0 0 8px", fontSize: 14 }}>
                  Service workers
                </h3>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th>Domain</th>
                      <th>Scope</th>
                      <th>Script</th>
                      <th>State</th>
                      <th className={styles.num}>Attributed responses</th>
                    </tr>
                  </thead>
                  <tbody>
                    {activeArm.serviceWorkers.map((sw, idx) => (
                      <tr key={`sw-${sw.scope}-${sw.scriptUrl}-${idx}`}>
                        <td className={styles.mono}>{sw.domain}</td>
                        <td className={styles.mono} style={{ wordBreak: "break-all" }}>
                          {sw.scope || "Not recorded"}
                        </td>
                        <td className={styles.mono} style={{ wordBreak: "break-all" }}>
                          {sw.scriptUrl}
                        </td>
                        <td className={styles.mono}>{sw.state}</td>
                        <td className={styles.num}>{sw.interceptedRequests}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {activeTab === "privacy-signals" && (
          <div style={{ display: "grid", gap: 16 }}>
            <p className={reportStyles.evidenceIntro}>{activeVisit.gpcEvidence}</p>
            <p className={reportStyles.evidenceIntro}>
              Tracking aliases via CNAME ({formatArmProbeCountV3(activeArm, "cname", activeCnameCloaks.length)}) ·{" "}
              Fingerprinting signals ({formatArmProbeCountV3(activeArm, "fingerprinting", activeArm.fingerprinting.length)}) ·{" "}
              Typing test transmissions ({typingCount})
            </p>
            <div className={styles.causalityCard}>
              <strong>
                Consent Controls (
                {consentWithheld ? "withheld" : activeArm.consent.banner.detected
                  ? activeArm.consent.banner.cmp ?? "consent control detected"
                  : activeConsentComplete
                    ? "not detected by this scanner"
                    : activeConsentIncompleteLabel.toLowerCase()}
                )
              </strong>
              {activeArm.probes.consent.status !== "complete" && (
                <p className={styles.subtitle}>
                  Consent check {activeArm.probes.consent.status}
                  {activeArm.probes.consent.reason
                    ? ` (${formatProbeReasonV3(activeArm.probes.consent.reason)})`
                    : ""}
                  ; consent control observations may be incomplete.
                </p>
              )}
              {consentWithheld ? <p>{activeConsentIncompleteSentence}.</p> : (
                <div className={styles.chipsRow}>
                  <span className={styles.chip}>
                    Consent control:{" "}
                    {activeArm.consent.banner.detected
                      ? "Found"
                      : activeConsentComplete
                        ? "Not detected by this scanner"
                        : activeConsentIncompleteLabel}
                  </span>
                  <span className={styles.chip}>
                    Accept control:{" "}
                    {activeArm.consent.banner.hasFirstLayerAccept
                      ? "Found"
                      : activeConsentComplete
                        ? "Not detected by this scanner"
                        : activeConsentIncompleteLabel}
                  </span>
                  <span className={styles.chip}>
                    Reject control:{" "}
                    {rejectControlLabelV3(activeArm.consent.banner,
                      activeConsentComplete ? "Not detected by this scanner" : activeConsentIncompleteLabel)}
                  </span>
                  <span className={styles.chip}>
                    Settings entry:{" "}
                    {activeArm.consent.banner.hasSettingsEntry
                      ? "Found"
                      : activeConsentComplete
                        ? "Not detected by this scanner"
                        : activeConsentIncompleteLabel}
                  </span>
                  <span className={styles.chip}>
                    Verification:{" "}
                    {isWithheldOlderScannerReasonV3(activeArm.consent.verification.reason) ? (
                      activeArm.consent.mode === "observe"
                        ? "not checked (observe-only visit); TCF and GPP readings withheld (older or unrecognized scanner version)"
                        : "withheld (older or unrecognized scanner version)"
                    ) : (
                      <>
                        {activeArm.consent.mode === "observe"
                            ? "not checked (observe-only visit)"
                            : describeConsentEvidenceV3(activeArm.consent)}{" "}
                        (TCF:{activeArm.consent.verification.tcf.state}, GPP:{activeArm.consent.verification.gpp.state})
                      </>
                    )}
                  </span>
                </div>
              )}
            </div>

            {activeCnameCloaks.length > 0 && (
              <div ref={watchTableWidth} className={styles.tableWrap} role="region" aria-label="First-party CNAME delegations" tabIndex={0}>
                <h3 id="v3-aliases" tabIndex={-1} style={{ margin: "0 0 8px", fontSize: 14 }}>Tracking aliases via CNAME</h3>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th>First-Party Subdomain</th>
                      <th>CNAME Chain</th>
                      <th>Uncloaked Entity</th>
                      <th className={styles.num}>Requests</th>
                    </tr>
                  </thead>
                  <tbody>
                    {activeCnameCloaks.map((c) => (
                      <tr key={c.host}>
                        <td className={styles.mono}>{c.host}</td>
                        <td className={styles.mono}>{c.cnameChain.join(" → ")}</td>
                        <td>
                          {serviceLabelV3(c.entity.entity)} ({c.entity.parentOrg})
                        </td>
                        <td className={styles.num}>{c.requestCount === 0 ? "WebSocket only" : c.requestCount}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {activeArm.fingerprinting.length > 0 && (
              <div ref={watchTableWidth} className={styles.tableWrap} role="region" aria-label="Fingerprinting and replay signals" tabIndex={0}>
                <h3 id="v3-fingerprinting" tabIndex={-1} style={{ margin: "0 0 8px", fontSize: 14 }}>Fingerprinting &amp; DOM Replay Signals</h3>
                <p className={reportStyles.evidenceIntro}>{FINGERPRINT_COUNT_SCOPE_V3} {SCRIPT_NAME_LIMIT_V3}</p>
                <table className={`${styles.table} ${reportStyles.fingerprintTable}`}>
                  <thead>
                    <tr>
                      <th scope="col">Signal kind</th>
                      <th scope="col">Recorded activity</th>
                      <th scope="col">Level</th>
                      <th scope="col">Realms</th>
                      <th scope="col">Script domains</th>
                      <th scope="col">APIs</th>
                    </tr>
                  </thead>
                  <tbody>
                    {activeArm.fingerprinting.map((f) => {
                      const { activity, limitation, realms, scriptDomains } = describeFingerprintEvidenceV3(f, report.provenance.scannerVersion);
                      return (
                        <tr key={f.kind}>
                          <td className={styles.mono}>{f.kind}</td>
                          <td>{activity.map(item => <div key={item}>{item}</div>)}</td>
                          <td>{isElevatedFingerprintDetectionV3(f) ? "Elevated" : "Informational"}</td>
                          {limitation ? (
                            <td colSpan={2}>{limitation}</td>
                          ) : (
                            <>
                              <td className={styles.mono}>{realms.join(", ")}</td>
                              <td className={styles.mono}>{scriptDomains.join(", ") || "No script attributed"}</td>
                            </>
                          )}
                          <td className={styles.mono}>{f.apis.join(", ")}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {activeArm.probes.cname.status !== "complete" && (
              <div className={styles.highlightItem}>
                CNAME uncloaking check {activeArm.probes.cname.status}
                {activeArm.probes.cname.reason
                  ? ` (${formatProbeReasonV3(activeArm.probes.cname.reason)})`
                  : ""}
                {activeArm.probes.cname.omittedCount
                  ? `, ${activeArm.probes.cname.omittedCount} host lookup(s) omitted or failed.`
                  : "."}
              </div>
            )}

            {fingerprintStatus !== "complete" && (
              <div className={styles.highlightItem}>
                Fingerprinting check {fingerprintStatus}
                {fingerprinting.reason ? ` (${formatProbeReasonV3(fingerprinting.reason)})` : ""}
                {fingerprintStatus === "partial" && Number.isSafeInteger(droppedEvents) && droppedEvents > 0
                  ? `, ${droppedEvents} ${droppedEvents === 1 ? "event" : "events"} omitted from the log.`
                  : "."}
                {(fingerprintStatus === "partial" || activeArm.fingerprinting.length > 0) && " Counts and script lists may be incomplete."}
              </div>
            )}

            <div className={styles.causalityCard} id="v3-typing" tabIndex={-1}>
              <strong>
                {activeArm.probes.keystrokes.reason === "recorded-by-older-scanner" ? (
                  "The typing test (withheld)"
                ) : activeArm.keystrokes.fieldsTyped === 0 && activeArm.probes.keystrokes.reason === "input-readback-failed" ? (
                  "The typing test (values not retained)"
                ) : (
                  <>
                    The typing test ({activeArm.keystrokes.fieldsTyped}{" "}
                    {activeArm.keystrokes.fieldsTyped === 1 ? "field" : "fields"} typed:{" "}
                    {activeArm.keystrokes.iframeFieldsTyped} iframe, {activeArm.keystrokes.shadowDomFieldsTyped} Shadow DOM)
                  </>
                )}
              </strong>
              {activeArm.probes.keystrokes.reason === "recorded-by-older-scanner" ? (
                <p className={styles.subtitle}>
                  Typing test results are withheld because this visit was recorded by an older or unrecognized scanner version.
                </p>
              ) : activeArm.keystrokes.leaks.length > 0 ? (
                <ul style={{ margin: "8px 0 0", paddingLeft: 18 }}>
                  {activeArm.keystrokes.leaks.map((l, idx) => (
                    <li key={idx} className={styles.mono}>
                      {l.domain} ({typingTransportLabelV3(l.transport)}, {l.encoding}
                      {l.additionalMatches?.map(m => ` · ${typingTransportLabelV3(m.transport)}, ${m.encoding}`).join("")}
                      {l.cnameTarget ? `, CNAME→${l.cnameTarget}` : ""})
                    </li>
                  ))}
                </ul>
              ) : activeArm.keystrokes.fieldsTyped === 0 ? (
                <p className={styles.subtitle}>
                  {["input-search-excluded", "probe-disabled", "input-scenario-missing", ...INPUT_DISCOVERY_LIMITS].includes(activeArm.probes.keystrokes.reason ?? "") ? (
                    <>No field was exercised. {formatProbeReasonV3(activeArm.probes.keystrokes.reason)}.</>
                  ) : activeArm.probes.keystrokes.reason === "input-readback-failed" ? (
                    "The typing test could not finish because the test values it typed did not stay in the form fields."
                  ) : (
                    <>
                      No eligible input fields were exercised during this visit, so the typing test could not check
                      pre-submission transmission
                      {activeArm.probes.keystrokes.reason &&
                      activeArm.probes.keystrokes.reason !== "no-eligible-input-fields"
                        ? ` (${formatProbeReasonV3(activeArm.probes.keystrokes.reason)})`
                        : ""}
                      .
                    </>
                  )}
                </p>
              ) : !typing.covered ? (
                <p className={styles.subtitle}>{incompleteTypingNoticeV3(activeArm)}</p>
              ) : (
                <p className={styles.subtitle}>
                  The typing test exercised {activeArm.keystrokes.fieldsTyped} input{" "}
                  {activeArm.keystrokes.fieldsTyped === 1 ? "field" : "fields"} and recorded no pre-submission
                  transmission to third-party hosts.
                </p>
              )}
            </div>
          </div>
        )}

        {activeTab === "policy" && (
          <div>
            {!activeArm.policy ? (
              <div className={styles.emptyState}>
                {formatMissingPolicyNotice(activeArm.probes.policy)}
              </div>
            ) : (
              <div style={{ display: "grid", gap: 14 }}>
                <div>
                  <strong>Policy URL:</strong> <span className={styles.mono}>{activeArm.policy.url}</span> (lang:{" "}
                  {activeArm.policy.language ?? "unknown"}, {activeArm.policy.textLength} chars
                  {activeArm.policy.fromIframe ? ", discovered in iframe" : ""})
                </div>
                <p>{policy.summary}</p>
                {(policy.passages.length > 0 || policy.review.length > 0) && (
                  <div>
                    <strong>Policy excerpts</strong>
                    <p>These passages describe the policy. This visit cannot establish compliance.</p>
                    <ul>
                      {policy.passages.map(({quote, offset}, i) => (
                        <li key={i}>&ldquo;{quote}&rdquo;{offset !== undefined && <> · offset {offset}</>}</li>
                      ))}
                      {policy.review.map(({quote, offset}) => (
                        <li key={"review-" + offset}><strong>For review only</strong> · &ldquo;{quote}&rdquo; · offset {offset}</li>
                      ))}
                    </ul>
                  </div>
                )}
                <PolicyVerification key={activeArmIndex + "-" + activeArm.policy.textSha256} policy={activeArm.policy} />
                {activeArm.policy.truncated && (
                  <p>Only the first part of this policy was read. An unlisted name could appear later in the policy.</p>
                )}
                {policyNamesMayBeCappedV3(activeArm.policy) && (
                  <p className={styles.subtitle}>
                    This scan recorded up to 30 missing service names. More may have been missing.
                  </p>
                )}
                <p>These checks look for known names in the text. A policy may use a different name or describe a category of services.</p>
                <div className={styles.chipsRow}>
                  {activeArm.policy.mentionedEntities.map((m) => (
                    <span key={m} className={`${styles.chip} ${styles.chipOk}`}>
                      Mentioned: {m}
                    </span>
                  ))}
                  {policy.comparable && activeArm.policy.unmentionedEntities.map((u) => (
                    <span key={u} className={styles.chip}>
                      No match on this page · {u}
                    </span>
                  ))}
                  {activeArm.policy.uncertainEntities?.map((u) => (
                    <span key={u} className={styles.chip}>Name check inconclusive: {u}</span>
                  ))}
                </div>
                <p>A separate vendor list or cookie notice may answer the question.{" "}
                  <a className={styles.link} href={resolveV3StaticPageUrl("/investigate/", STATIC_BASE_PATH)}>
                    Investigate linked disclosures
                  </a>
                </p>
              </div>
            )}
          </div>
        )}
        </div>
      </section>
    </>
  );
}

function typingTestNote(arm: ScanArmV3): string {
  const { fieldsTyped } = arm.keystrokes;
  const { reason } = arm.probes.keystrokes;
  if (reason === "recorded-by-older-scanner") return "The typing test: withheld (older or unrecognized scanner version)";
  if (reason === "input-readback-failed") {
    if (hasTransmissionWithoutReadbackV3(arm)) {
      return "The scanner observed a transmission even though no field kept the test value. Coverage is partial.";
    }
    return fieldsTyped === 0
      ? "The test could not finish because the form did not keep the typed values."
      : `Tested ${fieldsTyped} ${fieldsTyped === 1 ? "field" : "fields"}. Other fields did not keep the typed values.`;
  }
  if (fieldsTyped === 0) {
    if (reason === "no-eligible-input-fields") return "The scanner found no eligible input fields.";
    return reason ? `No fields were tested (${formatProbeReasonV3(reason)}).` : "No fields were tested.";
  }
  return `Tested ${fieldsTyped} ${fieldsTyped === 1 ? "field" : "fields"} before submission.`;
}

function formatMissingPolicyNotice(probe: ProbeCoverageV3): string {
  if (probe.status === "skipped") {
    return `Privacy policy check was skipped during this visit${probe.reason ? ` (${formatProbeReasonV3(probe.reason)})` : ""}.`;
  }
  if (probe.reason === "arm-deadline-exceeded") {
    return "The visit reached its time limit before the privacy policy check could finish.";
  }
  if (probe.reason === "policy-link-timeout") {
    return "The search for a privacy policy link timed out.";
  }
  if (probe.reason === "legacy-policy-search") {
    return "This older recording cannot confirm the policy link search finished.";
  }
  if (probe.status === "unavailable" && probe.reason === "no-policy-link-found") {
    return "The scanner found no eligible privacy policy link among the links it checked.";
  }
  if (probe.reason === "policy-link-off-site") {
    return "A privacy policy link led to another domain outside the scope of this check, so the scanner did not read it.";
  }
  if (probe.reason === "policy-fetch-failed") {
    return "A privacy policy link was discovered, but fetching the policy page failed during this visit.";
  }
  if (probe.reason === "policy-destination-unverified") {
    return "The scanner could not confirm that the page it reached was this site’s privacy policy.";
  }
  if (probe.reason === "policy-coverage-unverified") {
    return "The full policy could not be confirmed. The page may have been a directory or still loading. Check the original policy before drawing conclusions.";
  }
  if (probe.reason === "policy-text-unreadable") {
    return "A privacy policy page was fetched, but readable policy text could not be extracted.";
  }
  if (probe.reason === "policy-probe-error") {
    return "Privacy policy inspection could not complete due to an error during this visit.";
  }
  return "No privacy policy result is available for this visit.";
}

function escapeLocalHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const LOCAL_PRINT_LIMITS = "This visit describes one browser session. Missing observations cannot establish absence or compliance. A hash can identify data. It cannot verify the publisher or the accuracy of a measurement.";

export function renderLocalSummaryHtmlV3(
  report: ScanReportV3,
  arm: ScanArmV3,
  highlights: readonly ReportHighlightV3[],
  approvedUse?: string | null
): string {
  const display = toPublicScanReportV3(report, "display");
  const comparison = describeVisitComparisonsV3(display);
  const interpretation = findingsV3(display);
  const review = interpretation.review;
  const { scannerVersion, buildCommit, engineVersions: engines, egressRegion, locale, timezone, acquisition } = report.provenance;
  const provenance = [
    `${scannerVersion} · commit ${buildCommit} · ${acquisition}`,
    `Chromium ${engines.chromium} · Playwright ${engines.playwright} · adblock-rust ${engines.adblockRust}`,
    `${egressRegion} · ${locale} · ${timezone} · ${arm.conditions.device} · ${arm.durationMs} ms`,
    `Service catalog digest ${engines.entityCatalogDigest}`,
    `Filter lists digest ${engines.filterListsDigest}`
  ];
  const coverage = Object.entries(arm.probes).flatMap(([key, probe]) => {
    if (!probe) return [];
    const detail = [formatProbeReasonV3(probe.reason), probe.omittedCount ? `${probe.omittedCount} omitted` : ""]
      .filter(Boolean).join(" · ");
    return [`<tr><th scope="row">${escapeLocalHtml(formatProbeNameV3(key))}</th><td>${escapeLocalHtml(countProbeStatusV3(probe) ?? "unknown")}</td><td>${escapeLocalHtml(detail)}</td></tr>`];
  }).join("");
  const notes = [
    ...readerNoticesV3(display), describeConsentEvidenceV3(arm.consent), describeGpcEvidenceV3(arm),
    describeUnknownStorageSizesV3(arm, scannerVersion), typingScopeV3(arm)
  ].filter(Boolean);
  const deliveryUnconfirmed = !armCountDisplayV3(arm, "network").label && arm.network.some(hasUnconfirmedDeliveryV3);
  const thirdPartyDomainsText = formatArmProbeCountV3(arm, "network", arm.summary.thirdPartyDomains);
  const totalRequestsText = formatArmProbeCountV3(arm, "network", arm.summary.totalRequests);
  const cookiesText = formatArmProbeCountV3(arm, "cookies", arm.summary.cookiesTotal);
  const entitiesText = formatArmProbeCountV3(arm, "network", arm.summary.distinctEntities);
  const highlightItems = printedFindings(arm, highlights)
    .map((h) => `<li><strong>${escapeLocalHtml(h.title)}</strong><div>${escapeLocalHtml(h.detail)}</div></li>`)
    .join("");
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'" />
  <title>Site Behavior Lab — ${escapeLocalHtml(report.canonicalDomain)}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; max-width: 820px; margin: 24px auto; padding: 0 16px; color: #0f172a; }
    h1 { font-size: 22px; margin: 0 0 6px; }
    p, li { font-size: 14px; line-height: 1.45; }
    .meta { color: #475569; font-size: 13px; margin-bottom: 18px; }
    .grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; margin: 16px 0; }
    .card { border: 1px solid #cbd5e1; border-radius: 8px; padding: 10px; }
    .card strong { display: block; font-size: 18px; }
    body { overflow-wrap: anywhere; }
    h2 { break-after: avoid; font-size: 17px; }
    .comparisons, tr, footer { break-inside: avoid; }
    @media screen and (max-width: 560px) { .grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    caption, th, td { text-align: left; padding: 6px; }
    th, td { border-bottom: 1px solid #cbd5e1; }
    .num { text-align: right; font-variant-numeric: tabular-nums; }
  </style>
</head>
<body>
  <h1>${escapeLocalHtml(report.canonicalDomain)} — ${escapeLocalHtml(arm.label)}</h1>
  ${comparison.rows.length ? "" : `<p class="meta">${escapeLocalHtml(comparison.summary)} ${escapeLocalHtml(comparison.baseline.description)}</p>`}
  <p class="meta">${escapeLocalHtml(redactUrlV3(arm.finalUrl))} · Scanned ${escapeLocalHtml(formatUtcTimestamp(report.scannedAt))} · Report ${escapeLocalHtml(report.reportId)} · HTTP ${escapeLocalHtml(String(arm.httpStatus ?? "n/a"))} (${escapeLocalHtml(formatLoadOutcomeV3(arm.loadOutcome))})</p>
  <div class="grid">
    <div class="card"><span>Third-party domains</span><strong>${escapeLocalHtml(thirdPartyDomainsText)}</strong></div>
    <div class="card"><span>Total Requests</span><strong>${escapeLocalHtml(totalRequestsText)}</strong></div>
    <div class="card"><span>Cookies</span><strong>${escapeLocalHtml(cookiesText)}</strong></div>
    <div class="card"><span>Entities</span><strong>${escapeLocalHtml(entitiesText)}</strong></div>
  </div>${deliveryUnconfirmed ? `<p>${escapeLocalHtml(UNCONFIRMED_DELIVERY_NOTE_V3)}</p>` : ""}
  <h2>Analytics across visits</h2>
  <p>${escapeLocalHtml(PARTY_SCOPE)} ${escapeLocalHtml(TRACKING_SCOPE)}</p>
  ${interpretation.visits.map(v => `<p>Visit ${v.visit} · ${escapeLocalHtml(visitSentence(v))}</p>`).join("")}
  <p>${escapeLocalHtml(BEACON_LIMIT)}</p>
  <h2>Key Observed Behaviors</h2>
  <ul>${highlightItems}</ul>
  ${review ? `<p>${escapeLocalHtml(review.finding)} ${escapeLocalHtml(review.limit)} https://sitebehavior.org${escapeLocalHtml(review.path)}</p>` : ""}
  ${printPolicyEvidence(arm, escapeLocalHtml)}
  ${renderVisitComparisonsHtmlV3(comparison, escapeLocalHtml)}
  <h2>Check coverage for the selected visit</h2>
  <table>
    <thead><tr><th scope="col">Check</th><th scope="col">Coverage</th><th scope="col">Limits</th></tr></thead>
    <tbody>${coverage}</tbody>
  </table>
  ${notes.map(note => `<p>${escapeLocalHtml(note)}</p>`).join("")}
  <footer>
    <h2>Report provenance</h2>
    <p class="meta">${provenance.map(escapeLocalHtml).join("<br>")}</p>
    <p>Opened JSON · Canonical SHA-256 <code>${storedReportV3Digest(report)}</code></p>
    <p>${LOCAL_PRINT_LIMITS}</p>
    ${approvedUse ? `<p>${escapeLocalHtml(approvedUse)}</p>` : ""}
  </footer>
</body>
</html>`;
}

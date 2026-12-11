"use client";

import { useMemo, useState } from "react";
import { LIVE_SCAN_API_BASE, STATIC_BASE_PATH, STATIC_EXPORT } from "@/app/client-runtime";
import styles from "@/app/v3/v3.module.css";
import {
  resolveV3ApiUrl,
  resolveV3DynamicPageUrl,
  resolveV3StaticPageUrl
} from "@/lib/v3/client-urls";
import {
  buildDeveloperRuleBreakdownV3,
  buildInitiatorCausalityTreeV3,
  buildPhaseTimelineV3,
  PARSER_INITIATOR_KEY_V3,
  rootInitiatorDomainV3,
  UNKNOWN_INITIATOR_KEY_V3
} from "@/lib/v3/dev-mode";
import { BROWSER_V3_SCAN_RESPONSE_MAX_BYTES } from "@/lib/report-resource-limits";
import { planV3ReportDownload, toPublicScanReportV3 } from "@/lib/v3/public-report";
import {
  buildReportHighlightsV3,
  canCompareArmsV3,
  countThirdPartyTrackingRequestsV3,
  formatArmProbeCountV3,
  formatCountWithCoverageV3,
  isPartialNetworkCoverageV3,
  isVisitMeasuredV3
} from "@/lib/v3/scanner/summary";
import {
  beaconEndpointModeLabelV3,
  countElevatedFingerprintKindsV3,
  filterTrackingCnameCloaksV3,
  formatLoadOutcomeV3,
  formatProbeNameV3,
  formatProbeReasonV3,
  getContactIdentifierCategoriesV3,
  inferFirstPartySiteDomainV3,
  isAdblockListsUnavailableV3,
  isConsentClickTimeUnavailableV3,
  isElevatedFingerprintDetectionV3,
  isPreV31ScannerVersionV3,
  isServerSideTaggingBeaconV3,
  isTypingTestWithheldV3,
  isWithheldOlderScannerReasonV3,
  type ProbeCoverageV3,
  type ScanArmV3,
  type ScanPhaseName,
  type ScanReportV3
} from "@/lib/v3/schema";

type EvidenceTab = "requests" | "beacons" | "cookies" | "privacy-signals" | "policy";

export function ReportViewV3({
  report: rawReport,
  embedded = false,
  localOnly = false,
  originalFile = null,
  initialArmId,
  initialTab = "requests",
  initialScopeOpen = false,
  initialDevMode = false
}: {
  report: ScanReportV3;
  embedded?: boolean;
  localOnly?: boolean;
  originalFile?: File | null;
  initialArmId?: string;
  initialTab?: EvidenceTab;
  initialScopeOpen?: boolean;
  initialDevMode?: boolean;
}) {
  const olderScanner = isPreV31ScannerVersionV3(rawReport.provenance.scannerVersion);
  const typingWithheld = isTypingTestWithheldV3(rawReport.provenance.scannerVersion);
  // Always project through the public view so stored reports (including
  // locally opened files and committed seeds) render consistent derived
  // ownership counts, coverage-gated comparison deltas, and highlights.
  const report = useMemo(() => toPublicScanReportV3(rawReport), [rawReport]);
  const allArms = useMemo(
    () => [report.leadArm, ...report.comparisonArms],
    [report]
  );
  const [selectedArmId, setSelectedArmId] = useState(() =>
    initialArmId && allArms.some((arm) => arm.armId === initialArmId)
      ? initialArmId
      : report.leadArm.armId
  );
  const [scopeOpen, setScopeOpen] = useState(initialScopeOpen);
  const [devMode, setDevMode] = useState(initialDevMode);
  const [activeTab, setActiveTab] = useState<EvidenceTab>(initialTab);

  // Request table filters
  const [reqQuery, setReqQuery] = useState("");
  const [reqOnly3p, setReqOnly3p] = useState(true);
  const [reqOnlyShields, setReqOnlyShields] = useState(false);
  const [reqPhase, setReqPhase] = useState<ScanPhaseName | "all">("all");
  const [reqInitiatorFilter, setReqInitiatorFilter] = useState<string>("");
  const [reqPage, setReqPage] = useState(1);

  const activeArm: ScanArmV3 =
    allArms.find((a) => a.armId === selectedArmId) ?? report.leadArm;
  const s = activeArm.summary;
  const activeMeasured = isVisitMeasuredV3(activeArm);
  const activePartialNet = isPartialNetworkCoverageV3(activeArm);
  const activeAdblockUnavailable = isAdblockListsUnavailableV3(activeArm);
  const activePartialCookies = activeArm.probes.cookies.status === "partial" || activeArm.loadOutcome === "timeout";
  const activePartialStorage = activeArm.probes.storage.status === "partial" || activeArm.loadOutcome === "timeout";
  const activeConsentComplete =
    activeArm.loadOutcome === "ok" && activeArm.probes.consent.status === "complete";
  // A late arm deadline marks a consent check that ran as partial, so the
  // stored reason (not the load outcome) says why it is incomplete.
  const activeConsentDeadline =
    activeArm.probes.consent.status === "partial" && activeArm.probes.consent.reason === "arm-deadline-exceeded";
  const deadlineWords = formatProbeReasonV3("arm-deadline-exceeded") ?? "";
  const activeConsentIncompleteSentence = activeConsentDeadline
    ? deadlineWords.charAt(0).toUpperCase() + deadlineWords.slice(1)
    : activeArm.probes.consent.status === "partial"
      ? "Consent check did not finish"
      : "Consent check did not run";
  const activeConsentIncompleteLabel = activeConsentDeadline
    ? activeConsentIncompleteSentence
    : activeArm.probes.consent.status === "partial"
      ? "Check did not finish"
      : "Check did not run";
  const leadMeasured = isVisitMeasuredV3(report.leadArm);
  const leadPartialNet = isPartialNetworkCoverageV3(report.leadArm);
  const leadPartialCookies =
    report.leadArm.probes.cookies.status === "partial" || report.leadArm.loadOutcome === "timeout";

  const phaseTimeline = useMemo(() => buildPhaseTimelineV3(activeArm), [activeArm]);
  const causalityRoots = useMemo(() => buildInitiatorCausalityTreeV3(activeArm), [activeArm]);
  const devRules = useMemo(() => buildDeveloperRuleBreakdownV3(activeArm), [activeArm]);
  const computedHighlights = useMemo(
    () => buildReportHighlightsV3(activeArm, report.canonicalDomain),
    [activeArm, report.canonicalDomain]
  );
  const activeCnameCloaks = useMemo(
    () =>
      filterTrackingCnameCloaksV3(
        activeArm.cnameCloaks,
        inferFirstPartySiteDomainV3({ canonicalDomain: report.canonicalDomain, finalUrl: activeArm.finalUrl })
      ),
    [activeArm.cnameCloaks, activeArm.finalUrl, report.canonicalDomain]
  );
  const activeSgtmEndpoints = useMemo(
    () => activeArm.beacons.filter((b) => isServerSideTaggingBeaconV3(b)).length,
    [activeArm.beacons]
  );
  const activeTrackingRequests = useMemo(
    () =>
      activeArm.network.length > 0
        ? countThirdPartyTrackingRequestsV3(activeArm.network)
        : s.trackingRequests,
    [activeArm.network, s.trackingRequests]
  );

  const probeStats = useMemo(() => {
    const entries = Object.entries(activeArm.probes).filter(
      (entry): entry is [string, ProbeCoverageV3] => Boolean(entry[1])
    );
    const complete = entries.filter(([, p]) => p.status === "complete").length;
    const partial = entries.filter(([, p]) => p.status === "partial").length;
    const skipped = entries.filter(([, p]) => p.status === "skipped").length;
    const unavailable = entries.filter(([, p]) => p.status === "unavailable").length;
    return { total: entries.length, complete, partial, skipped, unavailable, entries };
  }, [activeArm]);

  const filteredRequests = useMemo(() => {
    const q = reqQuery.trim().toLowerCase();
    return activeArm.network.filter((req) => {
      if (reqOnly3p && !req.thirdParty) return false;
      if (reqOnlyShields && !req.shields.matched) return false;
      if (reqPhase !== "all" && req.phase !== reqPhase) return false;
      if (reqInitiatorFilter && rootInitiatorDomainV3(req) !== reqInitiatorFilter) {
        return false;
      }
      if (!q) return true;
      return (
        req.domain.toLowerCase().includes(q) ||
        req.url.toLowerCase().includes(q) ||
        (req.entity?.entity.toLowerCase().includes(q) ?? false) ||
        (req.entity?.parentOrg.toLowerCase().includes(q) ?? false) ||
        (req.shields.rule?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [activeArm, reqQuery, reqOnly3p, reqOnlyShields, reqPhase, reqInitiatorFilter]);

  const PAGE_SIZE = 25;
  const totalPages = Math.max(1, Math.ceil(filteredRequests.length / PAGE_SIZE));
  const currentPage = Math.min(reqPage, totalPages);
  const pageRequests = filteredRequests.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  const maxPhaseReq = Math.max(1, ...phaseTimeline.map((p) => p.totalRequests));

  // Pre-evaluate the download plan during render using the selected File's real
  // byte size (never decoded JS UTF-16 string length) when the file is within
  // 512 KiB of the 32 MiB browser reopen ceiling, so multibyte and BOM files
  // clearly advertise "Download original JSON" before click while ordinary
  // reports pay zero serialization cost.
  const precomputedDownloadPlan = useMemo(() => {
    if (!localOnly || !originalFile) return null;
    if (originalFile.size < BROWSER_V3_SCAN_RESPONSE_MAX_BYTES - 512 * 1024) return null;
    return planV3ReportDownload(report, { originalFile });
  }, [localOnly, originalFile, report]);

  const isOriginalDownloadFallback = precomputedDownloadPlan?.kind === "original-fallback";

  function downloadLocalJson() {
    if (typeof window === "undefined") return;
    const plan = precomputedDownloadPlan ?? planV3ReportDownload(report, { originalFile });
    const safeDomain = report.canonicalDomain.replace(/[^a-z0-9.-]/gi, "_").slice(0, 80);
    const blob =
      plan.kind === "original-fallback"
        ? plan.file
        : new Blob([plan.content], {
            type: "application/json;charset=utf-8"
          });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download =
      plan.kind === "original-fallback"
        ? `site-behavior-lab-${safeDomain}-${report.reportId}-original.json`
        : `site-behavior-lab-${safeDomain}-${report.reportId}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function openLocalPrintView(autoPrint: boolean) {
    if (typeof window === "undefined") return;
    if (autoPrint) {
      window.print();
      return;
    }
    const html = renderLocalSummaryHtmlV3(report, activeArm, computedHighlights);
    const blob = new Blob([html], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    window.open(url, "_blank", "noopener,noreferrer");
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }

  return (
    <>
      {/* Layer 1: Hero & Behavior-First Actions */}
      <section className={styles.panel} data-report-v3="true">
        <div className={styles.heroHeader}>
          <div>
            <p className={styles.eyebrow}>Multi-arm behavior report</p>
            {embedded ? (
              <h2 className={styles.sectionTitle}>{report.canonicalDomain}</h2>
            ) : (
              <h1 className={styles.title}>{report.canonicalDomain}</h1>
            )}
            <p className={styles.subtitle}>
              <span className={styles.mono}>{report.finalUrl}</span> · Scanned{" "}
              {formatUtcTimestamp(report.scannedAt)} · HTTP {activeArm.httpStatus ?? "n/a"} (
              {formatLoadOutcomeV3(activeArm.loadOutcome)})
            </p>
            {isOriginalDownloadFallback ? (
              <p className={styles.subtitle} data-original-download-notice="true">
                Projected JSON exceeds the 32 MiB reopen limit; Download original JSON preserves the unmodified opened
                file bytes.
              </p>
            ) : null}
          </div>
          <div className={styles.actionsRow}>
            <button
              type="button"
              className={`${styles.btn} ${devMode ? styles.btnActive : ""}`}
              onClick={() => setDevMode((v) => !v)}
              aria-pressed={devMode}
            >
              {devMode ? "Developer Mode: ON" : "Developer Mode"}
            </button>
            <a
              href={resolveV3DynamicPageUrl(`/v3/sites/${encodeURIComponent(report.canonicalDomain)}`, {
                staticExport: STATIC_EXPORT,
                scanApiBase: LIVE_SCAN_API_BASE,
                basePath: STATIC_BASE_PATH
              })}
              className={styles.btn}
            >
              Site History &amp; Diff
            </a>
            {localOnly ? (
              <>
                <button type="button" className={styles.btn} onClick={downloadLocalJson}>
                  {isOriginalDownloadFallback ? "Download original JSON" : "Download JSON"}
                </button>
                <button type="button" className={styles.btn} onClick={() => openLocalPrintView(false)}>
                  Print HTML
                </button>
                <button
                  type="button"
                  className={`${styles.btn} ${styles.btnPrimary}`}
                  onClick={() => openLocalPrintView(true)}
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
        </div>

        {/* Layer 2: Compact Structured Measurement Chips + Visit Scope Drawer */}
        <div className={styles.chipsRow}>
          <span className={`${styles.chip} ${styles.chipInfo}`}>
            Region: {report.provenance.egressRegion} · {activeArm.conditions.device}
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
            className={styles.btn}
            onClick={() => setScopeOpen((v) => !v)}
            aria-expanded={scopeOpen}
          >
            {scopeOpen ? "Hide Visit Scope" : "Visit Scope & Provenance"}
          </button>
        </div>

        {scopeOpen && (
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
                Locale / TZ: {report.provenance.locale} / {report.provenance.timezone}
              </div>
            </div>
            <div>
              <strong>Check Coverage</strong>
              <ul style={{ margin: "6px 0 0", paddingLeft: 16 }}>
                {probeStats.entries.map(([name, info]) => (
                  <li key={name}>
                    {formatProbeNameV3(name)}: <strong>{info.status}</strong>
                    {info.reason ? ` (${formatProbeReasonV3(info.reason)})` : ""}
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <strong>Measurement Boundaries</strong>
              <p style={{ margin: "6px 0 0", color: "var(--a-slate)" }}>
                Observations reflect one controlled unauthenticated visit per arm. Cookie values, storage values, query
                strings, and typing test values are stripped at the persistence boundary and never stored.
              </p>
            </div>
          </div>
        )}
      </section>

      {/* Layer 1: KPI Strip */}
      <section className={styles.kpiGrid} aria-label="Key behavioral metrics">
        <div className={styles.kpiCard}>
          <div className={styles.kpiValue}>
            {activeArm.probes.network.status === "unavailable"
              ? "Unavailable"
              : !activeMeasured && activeArm.loadOutcome !== "timeout"
                ? "Not measured"
                : formatCountWithCoverageV3(s.thirdPartyDomains, activePartialNet)}
          </div>
          <div className={styles.kpiLabel}>Third-Party Domains</div>
          <div className={styles.kpiSub}>
            {activeMeasured || activeArm.loadOutcome === "timeout"
              ? `${formatCountWithCoverageV3(s.distinctEntities, activePartialNet)} entities · ${formatCountWithCoverageV3(s.distinctParentOrgs, activePartialNet)} parent orgs`
              : `Outcome: ${formatLoadOutcomeV3(activeArm.loadOutcome)}`}
          </div>
        </div>
        <div className={styles.kpiCard}>
          <div className={styles.kpiValue}>
            {activeArm.probes.network.status === "unavailable"
              ? "Unavailable"
              : !activeMeasured && activeArm.loadOutcome !== "timeout"
                ? "Not measured"
                : activeAdblockUnavailable
                  ? `Unavailable / ${formatCountWithCoverageV3(s.totalRequests, activePartialNet)}`
                  : `${formatCountWithCoverageV3(activeTrackingRequests, activePartialNet)} / ${formatCountWithCoverageV3(s.totalRequests, activePartialNet)}`}
          </div>
          <div className={styles.kpiLabel}>Tracking / Total Req</div>
          <div className={styles.kpiSub}>
            {activeArm.probes.network.status === "unavailable"
              ? "Shields matching unavailable"
              : activeAdblockUnavailable
                ? "Shields filter lists unavailable"
                : !activeMeasured && activeArm.loadOutcome !== "timeout"
                  ? "Not measured"
                  : `Shields matched: ${formatCountWithCoverageV3(s.shieldsBlockedStandard, activePartialNet)} std / ${formatCountWithCoverageV3(s.shieldsBlockedAggressive, activePartialNet)} agg`}
          </div>
        </div>
        <div className={styles.kpiCard}>
          <div className={styles.kpiValue}>
            {activeArm.probes.cookies.status === "unavailable"
              ? "Unavailable"
              : !activeMeasured && activeArm.loadOutcome !== "timeout"
                ? "Not measured"
                : formatCountWithCoverageV3(s.cookiesTotal, activePartialCookies)}
          </div>
          <div className={styles.kpiLabel}>
            Cookies
            {activeMeasured || activeArm.loadOutcome === "timeout"
              ? ` (${formatCountWithCoverageV3(s.longLivedCookies, activePartialCookies)} >30d)`
              : ""}
          </div>
          <div className={styles.kpiSub}>
            {activeArm.probes.cookies.status === "unavailable"
              ? "Cookie capture unavailable"
              : !activeMeasured && activeArm.loadOutcome !== "timeout"
                ? "Not measured"
                : `${formatCountWithCoverageV3(s.thirdPartyCookies, activePartialCookies)} 3P · ${formatCountWithCoverageV3(s.partitionedCookies, activePartialCookies)} CHIPS · ${formatCountWithCoverageV3(s.storageKeysTotal, activePartialStorage)} storage keys`}
          </div>
        </div>
        <div className={styles.kpiCard}>
          <div className={styles.kpiValue}>
            {formatArmProbeCountV3(activeArm, "beacons", s.beaconPlatforms)}
          </div>
          <div className={styles.kpiLabel}>Beacon Platforms</div>
          <div className={styles.kpiSub}>
            {activeArm.probes.beacons.status === "unavailable" || activeArm.probes.network.status === "unavailable"
              ? "Beacon check unavailable"
              : !activeMeasured && activeArm.loadOutcome !== "timeout"
                ? "Not measured"
                : `${formatArmProbeCountV3(activeArm, "beacons", activeSgtmEndpoints)} first-party sGTM / CAPI`}
          </div>
        </div>
        <div className={styles.kpiCard}>
          <div className={styles.kpiValue}>
            {activeArm.consent.banner.detected
              ? "Found"
              : activeConsentComplete
                ? "None"
                : activeArm.probes.consent.status === "partial"
                  ? "Incomplete"
                  : "Not run"}
          </div>
          <div className={styles.kpiLabel}>Consent Controls</div>
          <div className={styles.kpiSub}>
            {activeArm.consent.banner.detected
              ? activeArm.consent.banner.cmp ?? "Consent control detected"
              : activeConsentComplete
                ? "Not detected by this scanner"
                : activeConsentIncompleteSentence}
          </div>
        </div>
        <div className={styles.kpiCard}>
          <div className={styles.kpiValue}>
            {formatArmProbeCountV3(activeArm, "keystrokes", s.keystrokeLeaksCount, {
              notRunLabel: "Not tested",
              forceNotRun: activeArm.keystrokes.fieldsTyped === 0
            })}{" "}
            / {formatArmProbeCountV3(activeArm, "cname", activeCnameCloaks.length)} /{" "}
            {formatArmProbeCountV3(activeArm, "fingerprinting", countElevatedFingerprintKindsV3(activeArm.fingerprinting))}
          </div>
          <div className={styles.kpiLabel}>Typing Test / CNAME / Elevated FP</div>
          <div className={styles.kpiSub}>
            {activeArm.probes.keystrokes.reason === "recorded-by-older-scanner"
              ? "The typing test: withheld (older or unrecognized scanner version)"
              : activeArm.keystrokes.fieldsTyped === 0
                ? "The typing test: 0 fields (not run)"
                : `The typing test: ${activeArm.keystrokes.fieldsTyped} ${activeArm.keystrokes.fieldsTyped === 1 ? "field" : "fields"}`}{" "}
            · {formatArmProbeCountV3(activeArm, "websockets", s.websocketsTotal)} WS ·{" "}
            {formatArmProbeCountV3(activeArm, "serviceWorkers", s.serviceWorkersTotal)} SW
          </div>
        </div>
      </section>

      {/* Intervention Strip (Concurrent Arms) */}
      {allArms.length > 1 && (
        <section className={styles.panel}>
          <h2 className={styles.sectionTitle}>Intervention Strip (Concurrent Arm Comparison)</h2>
          <div className={styles.interventionGrid}>
            <button
              type="button"
              className={`${styles.interventionCard} ${activeArm.armId === report.leadArm.armId ? styles.interventionCardActive : ""}`}
              onClick={() => {
                setSelectedArmId(report.leadArm.armId);
                setReqPage(1);
              }}
            >
              <strong>{report.leadArm.label}</strong>
              <div className={styles.deltaRow}>
                {report.leadArm.probes.network.status === "unavailable" ? (
                  <span>Capture unavailable</span>
                ) : !leadMeasured && report.leadArm.loadOutcome !== "timeout" ? (
                  <span>Not measured</span>
                ) : (
                  <>
                    <span>{formatCountWithCoverageV3(report.leadArm.summary.totalRequests, leadPartialNet)} req</span>
                    <span>
                      {formatCountWithCoverageV3(report.leadArm.summary.thirdPartyDomains, leadPartialNet)} 3P domains
                    </span>
                    <span>
                      {report.leadArm.probes.cookies.status === "unavailable"
                        ? "Cookies unavailable"
                        : `${formatCountWithCoverageV3(report.leadArm.summary.cookiesTotal, leadPartialCookies)} cookies`}
                    </span>
                  </>
                )}
              </div>
            </button>
            {report.comparisonArms.map((arm) => {
              const comparable = canCompareArmsV3(report.leadArm, arm);
              const delta = comparable ? report.comparisons.find((c) => c.variantArmId === arm.armId) : undefined;
              return (
                <button
                  key={arm.armId}
                  type="button"
                  className={`${styles.interventionCard} ${activeArm.armId === arm.armId ? styles.interventionCardActive : ""}`}
                  onClick={() => {
                    setSelectedArmId(arm.armId);
                    setReqPage(1);
                  }}
                >
                  <strong>{arm.label}</strong>
                  {delta ? (
                    <div className={styles.deltaRow}>
                      <span>Req: {signed(delta.requestsDelta)}</span>
                      <span>3P: {signed(delta.thirdPartyDomainsDelta)}</span>
                      <span>Cookies: {delta.cookiesDelta === null ? "Not comparable" : signed(delta.cookiesDelta)}</span>
                      {delta.shieldsBlockedCount > 0 && <span>Blocked {delta.shieldsBlockedCount}</span>}
                    </div>
                  ) : (
                    <div className={styles.deltaRow}>
                      <span>
                        {/* The same arms and order as canCompareArmsV3: load, then consent, then capture. */}
                        {arm.loadOutcome !== "ok"
                          ? `Not compared (${formatLoadOutcomeV3(arm.loadOutcome)})`
                          : report.leadArm.loadOutcome !== "ok"
                            ? `Not compared (${formatLoadOutcomeV3(report.leadArm.loadOutcome)})`
                            : olderScanner &&
                                (arm.conditions.consentMode !== "observe" ||
                                  report.leadArm.conditions.consentMode !== "observe")
                              ? "Not compared (older or unrecognized scanner version)"
                              : [arm, report.leadArm].some(
                                    (a) => a.conditions.consentMode !== "observe" && !a.consent.interaction.clicked
                                  )
                                ? "Not compared (no control clicked)"
                                : "Not compared (incomplete capture)"}
                      </span>
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Behavior-First Highlights */}
      <section className={styles.panel}>
        <h2 className={styles.sectionTitle}>
          Key Observed Behaviors{allArms.length > 1 ? ` (${activeArm.label})` : ""}
        </h2>
        <ul className={styles.highlightsList}>
          {computedHighlights.length === 0 ? (
            <li className={styles.highlightItem}>No elevated behavioral signals observed during this visit.</li>
          ) : (
            computedHighlights.map((h) => (
              <li key={h.id} className={styles.highlightItem}>
                <div className={styles.highlightTitle}>{h.title}</div>
                <div className={styles.highlightDetail}>{h.detail}</div>
              </li>
            ))
          )}
        </ul>
      </section>

      {/* On-Screen Phase Waterfall Timeline */}
      <section className={styles.panel}>
        <h2 className={styles.sectionTitle}>Visit Phase Waterfall ({activeArm.label})</h2>
        <div className={styles.waterfallList}>
          {phaseTimeline.map((row) => {
            const netUnavailable = activeArm.probes.network.status === "unavailable";
            const visitUnmeasured = !activeMeasured && activeArm.loadOutcome !== "timeout";
            const trackUnavailable = activeAdblockUnavailable || row.trackingUnavailable === true;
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
            const reqLabel = formatCountWithCoverageV3(row.totalRequests, activePartialNet);
            const trkLabel = trackUnavailable
              ? "tracking unavailable"
              : `${formatCountWithCoverageV3(row.trackingRequests, activePartialNet)} trk`;
            const bcnLabel =
              row.beacons > 0 ? ` · ${formatCountWithCoverageV3(row.beacons, activePartialNet)} bcn` : "";
            return (
              <div key={row.phase} className={styles.waterfallRow}>
                <div>
                  <strong>{row.label}</strong>{" "}
                  <span style={{ color: "var(--a-slate)" }}>
                    {row.durationMs !== undefined
                      ? `(${row.durationMs}ms)`
                      : typingWithheld
                        ? "(status withheld: older or unrecognized scanner version)"
                        : "(phase not recorded)"}
                  </span>
                </div>
                <div
                  className={styles.waterfallBarTrack}
                  title={
                    netUnavailable
                      ? "Network capture unavailable"
                      : visitUnmeasured
                        ? "Visit not measured"
                        : trackUnavailable
                          ? `${reqLabel} requests (tracking unavailable)`
                          : `${reqLabel} requests (${formatCountWithCoverageV3(row.trackingRequests, activePartialNet)} tracking)`
                  }
                >
                  <div className={styles.waterfallSeg1p} style={{ width: `${p1}%` }} />
                  <div className={styles.waterfallSeg3p} style={{ width: `${p3}%` }} />
                  <div className={styles.waterfallSegTrack} style={{ width: `${pt}%` }} />
                </div>
                <div className={styles.mono}>
                  {netUnavailable
                    ? "Capture unavailable"
                    : visitUnmeasured
                      ? "Not measured"
                      : `${reqLabel} req · ${trkLabel}${bcnLabel}`}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Request Initiator Breakdown */}
      <section className={styles.panel}>
        <div className={styles.heroHeader}>
          <div>
            <h2 className={styles.sectionTitle}>
              Request Initiator Breakdown ({causalityRoots.length} recorded initiators)
            </h2>
            <p className={styles.subtitle}>
              Click any recorded script or tag manager to filter the request evidence log below.
            </p>
          </div>
          {reqInitiatorFilter && (
            <button type="button" className={styles.btn} onClick={() => setReqInitiatorFilter("")}>
              Clear initiator filter (
              {reqInitiatorFilter === UNKNOWN_INITIATOR_KEY_V3
                ? "Unknown initiator"
                : reqInitiatorFilter === PARSER_INITIATOR_KEY_V3
                  ? "HTML Document Parser"
                  : reqInitiatorFilter}
              )
            </button>
          )}
        </div>

        {causalityRoots.length === 0 ? (
          <div className={styles.emptyState}>
            {activeArm.loadOutcome !== "ok" || activeArm.probes.network.status !== "complete"
              ? "Third-party request data is unavailable or incomplete for this visit."
              : // The tree skips first-party rows and Shields-blocked rows, which were never sent.
                // WebSocket connections are recorded apart from HTTP requests and never enter it.
                "No third-party HTTP requests were sent in this arm."}
          </div>
        ) : (
          <div className={styles.causalityGrid} style={{ marginTop: 12 }}>
            {causalityRoots.slice(0, devMode ? 25 : 8).map((root) => (
              <div key={root.rootId} className={styles.causalityCard}>
                <div className={styles.causalityHead}>
                  <div>
                    <button
                      type="button"
                      className={`${styles.btn} ${reqInitiatorFilter === root.scriptDomain ? styles.btnActive : ""}`}
                      onClick={() => {
                        setReqInitiatorFilter((cur) => (cur === root.scriptDomain ? "" : root.scriptDomain));
                        setActiveTab("requests");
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
                  <div className={styles.mono} style={{ fontSize: 12 }}>
                    {root.totalRequests} req ·{" "}
                    {activeAdblockUnavailable || root.trackingUnavailable
                      ? "tracking unavailable"
                      : `${root.trackingRequests} tracking`}{" "}
                    · {root.distinctEntities} entities
                  </div>
                </div>
                <div className={styles.causalityEntities}>
                  {root.entities.map((ent) => (
                    <a
                      key={ent.entity}
                      href={resolveV3StaticPageUrl(`/catalog/?entity=${encodeURIComponent(ent.entity)}#vendor-simulator`, STATIC_BASE_PATH)}
                      className={`${styles.chip} ${!activeAdblockUnavailable && !root.trackingUnavailable && ent.trackingRequests > 0 ? styles.chipLoud : styles.chipInfo}`}
                      style={{ textDecoration: "none" }}
                    >
                      {ent.entity} ({ent.parentOrg}) · {ent.requests}
                    </a>
                  ))}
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
            Developer Mode: Exact Matched Brave Shields Rules &amp; $removeparam Diffs ({devRules.length})
          </h2>
          {devRules.length === 0 ? (
            <div className={styles.emptyState}>No filter rules matched in this arm.</div>
          ) : (
            <div className={styles.tableWrap}>
              <table className={styles.table}>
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
                    <tr key={`${r.list}-${r.rule}-${r.exception ?? ""}`}>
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
                      <td className={styles.num}>{r.matchedRequests}</td>
                      <td className={styles.mono}>{r.sampleDomains.join(", ")}</td>
                      <td className={styles.mono}>{r.initiatorScripts.join(", ") || "unknown initiator"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* Layer 3: Filterable, Paginated Deep Evidence Tabs */}
      <section className={styles.panel}>
        <div className={styles.tabs} role="tablist" aria-label="Evidence sections">
          {(
            [
              ["requests", `Requests (${formatArmProbeCountV3(activeArm, "network", activeArm.network.length)})`],
              ["beacons", `Beacons & sGTM (${formatArmProbeCountV3(activeArm, "beacons", activeArm.beacons.length)})`],
              [
                "cookies",
                `Cookies (${formatArmProbeCountV3(activeArm, "cookies", activeArm.cookies.length)}) & Storage (${formatArmProbeCountV3(activeArm, "storage", activeArm.storage.length)})`
              ],
              [
                "privacy-signals",
                `Consent, CNAME (${formatArmProbeCountV3(activeArm, "cname", activeCnameCloaks.length)}), FP (${formatArmProbeCountV3(activeArm, "fingerprinting", activeArm.fingerprinting.length)}) & Typing Test (${formatArmProbeCountV3(activeArm, "keystrokes", activeArm.keystrokes.leaks.length, { notRunLabel: "Not tested", forceNotRun: activeArm.keystrokes.fieldsTyped === 0 })})`
              ],
              ["policy", "Privacy Policy"]
            ] as [EvidenceTab, string][]
          ).map(([id, label]) => (
            <button
              key={id}
              id={`v3-tab-${id}`}
              type="button"
              role="tab"
              aria-selected={activeTab === id}
              aria-controls={activeTab === id ? `v3-panel-${id}` : undefined}
              className={`${styles.tabBtn} ${activeTab === id ? styles.tabBtnActive : ""}`}
              onClick={() => setActiveTab(id)}
            >
              {label}
            </button>
          ))}
        </div>

        <div role="tabpanel" id={`v3-panel-${activeTab}`} aria-labelledby={`v3-tab-${activeTab}`}>

        {activeTab === "requests" && (
          <>
            {activeArm.probes.network.status !== "complete" && (
              <div className={styles.highlightItem} style={{ marginBottom: 12 }}>
                Network capture coverage: <strong>{activeArm.probes.network.status}</strong>
                {activeArm.probes.network.reason ? ` (${formatProbeReasonV3(activeArm.probes.network.reason)})` : ""}
                {activeArm.probes.network.omittedCount
                  ? `, ${activeArm.probes.network.omittedCount} record(s) omitted or dropped.`
                  : "."}
              </div>
            )}
            <div className={styles.formGrid} style={{ marginBottom: 12 }}>
              <label className={styles.fieldLabel}>
                Search host, path, entity, or Shields rule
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
                Phase
                <select
                  className={styles.select}
                  value={reqPhase}
                  onChange={(e) => {
                    setReqPhase(e.target.value as ScanPhaseName | "all");
                    setReqPage(1);
                  }}
                >
                  <option value="all">All phases</option>
                  <option value="passive-load">Passive Load</option>
                  <option value="consent-choice">Consent Choice</option>
                  <option value="scroll-interaction">Scroll</option>
                  <option value="active-input">Active Input</option>
                  <option value="policy-check">Policy Check</option>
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

            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>Method / Status</th>
                    <th>Domain &amp; URL</th>
                    <th>Entity &amp; Parent</th>
                    <th>Phase</th>
                    <th>Shields Attribution</th>
                    {devMode && <th>Initiator &amp; Headers</th>}
                  </tr>
                </thead>
                <tbody>
                  {pageRequests.map((req) => (
                    <tr key={req.id}>
                      <td className={styles.mono}>
                        {req.method} {req.status ?? "-"}
                        <div style={{ color: "var(--a-slate)" }}>{req.resourceType}</div>
                      </td>
                      <td className={styles.mono}>
                        <strong>{req.domain}</strong>
                        <div style={{ color: "var(--a-slate)" }}>{req.url}</div>
                      </td>
                      <td>
                        {req.entity ? (
                          <>
                            <strong>{req.entity.entity}</strong>
                            <div style={{ color: "var(--a-slate)" }}>
                              {req.entity.parentOrg} · {req.entity.category}
                            </div>
                          </>
                        ) : (
                          <span style={{ color: "var(--a-slate)" }}>
                            {req.thirdParty ? "Unattributed 3P" : "First-party"}
                          </span>
                        )}
                      </td>
                      <td className={styles.mono}>{req.phase}</td>
                      <td className={styles.mono}>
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
                        <td className={styles.mono}>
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
              <span>
                Showing {filteredRequests.length === 0 ? 0 : (currentPage - 1) * PAGE_SIZE + 1} to{" "}
                {Math.min(currentPage * PAGE_SIZE, filteredRequests.length)} of {filteredRequests.length} matching
                requests
              </span>
              <div className={styles.actionsRow}>
                <button
                  type="button"
                  className={styles.btn}
                  disabled={currentPage <= 1}
                  onClick={() => setReqPage((p) => Math.max(1, p - 1))}
                >
                  Prev
                </button>
                <span>
                  Page {currentPage} / {totalPages}
                </span>
                <button
                  type="button"
                  className={styles.btn}
                  disabled={currentPage >= totalPages}
                  onClick={() => setReqPage((p) => Math.min(totalPages, p + 1))}
                >
                  Next
                </button>
              </div>
            </div>
          </>
        )}

        {activeTab === "beacons" && (
          <div className={styles.tableWrap}>
            {activeArm.beacons.length === 0 ? (
              <div className={styles.emptyState}>No structured analytics or ad beacons decoded.</div>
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
                    return (
                      <tr key={`${b.platform}-${b.endpointHost}-${i}`}>
                        <td>
                          <strong>{b.platform}</strong>
                          <div style={{ color: "var(--a-slate)" }}>{b.product}</div>
                        </td>
                        <td className={styles.mono}>{b.endpointHost}</td>
                        <td>
                          {(() => {
                            const mode = beaconEndpointModeLabelV3(b);
                            if (mode === "Server-side tagging") {
                              return <span className={`${styles.chip} ${styles.chipWarn}`}>{mode}</span>;
                            }
                            if (mode === "First-party proxy") {
                              return <span className={`${styles.chip} ${styles.chipInfo}`}>{mode}</span>;
                            }
                            return mode;
                          })()}
                        </td>
                        <td className={styles.mono}>
                          {b.events.join(", ") || "none"}
                          {b.scrollDepths.length > 0 ? ` (scroll: ${b.scrollDepths.join("%, ")}%)` : ""}
                        </td>
                        <td className={styles.mono}>
                          {b.consentModeSignals.length > 0
                            ? b.consentModeSignals
                                .map((c) => `${c.gcs ?? "gcd"} (ad:${c.adStorage}, an:${c.analyticsStorage})`)
                                .join("; ")
                            : "none"}
                        </td>
                        <td className={styles.mono}>
                          {contactIds.length > 0 ? (
                            <span className={`${styles.chip} ${styles.chipLoud}`}>
                              {contactIds.join(", ")}
                            </span>
                          ) : (
                            "none"
                          )}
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
            <div className={styles.tableWrap}>
              <h3 style={{ margin: "0 0 8px", fontSize: 14 }}>Cookies ({activeArm.cookies.length})</h3>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Domain</th>
                    <th>Party / CHIPS</th>
                    <th>Set Via</th>
                    <th className={styles.num}>TTL (days)</th>
                    <th>Flags</th>
                  </tr>
                </thead>
                <tbody>
                  {activeArm.cookies.map((c, idx) => (
                    <tr key={`${c.domain}-${c.name}-${idx}`}>
                      <td className={styles.mono}>{c.name}</td>
                      <td className={styles.mono}>{c.domain}</td>
                      <td>
                        {c.thirdParty ? "3P" : "1P"}
                        {c.partitionKey ? ` · CHIPS (${c.partitionKey})` : ""}
                      </td>
                      <td className={styles.mono}>{c.setVia}</td>
                      <td className={styles.num}>{c.session ? "Session" : c.ttlDays ?? "-"}</td>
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

            <div className={styles.tableWrap}>
              <h3 style={{ margin: "0 0 8px", fontSize: 14 }}>
                Multi-Origin Storage ({activeArm.storage.length}) · WebSockets ({activeArm.websockets.length}) · Service
                Workers ({activeArm.serviceWorkers.length})
              </h3>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>Area</th>
                    <th>Origin</th>
                    <th>Key / Store (values redacted)</th>
                    <th className={styles.num}>Value Bytes / Entries</th>
                  </tr>
                </thead>
                <tbody>
                  {activeArm.storage.map((st, idx) => (
                    <tr key={`${st.origin}-${st.area}-${st.keyOrStore}-${idx}`}>
                      <td className={styles.mono}>{st.area}</td>
                      <td className={styles.mono}>{st.origin}</td>
                      <td className={styles.mono}>{st.keyOrStore}</td>
                      <td className={styles.num}>
                        {st.entryCount !== undefined ? `${st.entryCount} entries` : `${st.valueBytes} B`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {activeArm.websockets.length > 0 && (
              <div className={styles.tableWrap}>
                <h3 style={{ margin: "0 0 8px", fontSize: 14 }}>
                  WebSockets ({activeArm.websockets.length})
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
                          <div style={{ fontSize: 11, color: "var(--a-slate)", wordBreak: "break-all" }}>{ws.url}</div>
                        </td>
                        <td>
                          {ws.thirdParty ? "3P" : "1P"}
                          {ws.entity ? ` · ${ws.entity.entity}` : ""}
                        </td>
                        <td className={styles.mono}>{ws.phase}</td>
                        <td className={styles.num}>
                          {ws.framesSent} / {ws.framesReceived}
                        </td>
                        <td className={styles.num}>
                          {ws.bytesSent.toLocaleString()} / {ws.bytesReceived.toLocaleString()} B
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {activeArm.serviceWorkers.length > 0 && (
              <div className={styles.tableWrap}>
                <h3 style={{ margin: "0 0 8px", fontSize: 14 }}>
                  Service Workers ({activeArm.serviceWorkers.length})
                </h3>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th>Domain</th>
                      <th>Scope</th>
                      <th>Script</th>
                      <th>State</th>
                      <th className={styles.num}>Intercepted Req</th>
                    </tr>
                  </thead>
                  <tbody>
                    {activeArm.serviceWorkers.map((sw, idx) => (
                      <tr key={`sw-${sw.scope}-${sw.scriptUrl}-${idx}`}>
                        <td className={styles.mono}>{sw.domain}</td>
                        <td className={styles.mono} style={{ wordBreak: "break-all" }}>
                          {sw.scope}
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
            <div className={styles.causalityCard}>
              <strong>
                Consent Controls (
                {activeArm.consent.banner.detected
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
                  {activeArm.consent.banner.hasFirstLayerReject
                    ? "Found"
                    : activeConsentComplete
                      ? "Not detected by this scanner"
                      : activeConsentIncompleteLabel}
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
                      {isConsentClickTimeUnavailableV3(activeArm.consent)
                        ? "the choice could not be verified because the click time could not be read"
                        : activeArm.consent.mode === "observe"
                          ? "not checked (observe-only visit)"
                          : !activeArm.consent.interaction.clicked
                            ? "not checked (no consent control clicked)"
                            : activeArm.consent.verification.consistency}{" "}
                      (TCF:{activeArm.consent.verification.tcf.state}, GPP:{activeArm.consent.verification.gpp.state})
                    </>
                  )}
                </span>
              </div>
            </div>

            {activeCnameCloaks.length > 0 && (
              <div className={styles.tableWrap}>
                <h3 style={{ margin: "0 0 8px", fontSize: 14 }}>First-Party CNAME Delegation to Tracking Services</h3>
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
                          {c.entity.entity} ({c.entity.parentOrg})
                        </td>
                        <td className={styles.num}>{c.requestCount}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {activeArm.fingerprinting.length > 0 && (
              <div className={styles.tableWrap}>
                <h3 style={{ margin: "0 0 8px", fontSize: 14 }}>Fingerprinting &amp; DOM Replay Signals</h3>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th>Signal Kind</th>
                      <th>Level</th>
                      <th>Realms</th>
                      <th>Calling Scripts</th>
                      <th className={styles.num}>Calls</th>
                      <th>APIs</th>
                    </tr>
                  </thead>
                  <tbody>
                    {activeArm.fingerprinting.map((f) => (
                      <tr key={f.kind}>
                        <td className={styles.mono}>{f.kind}</td>
                        <td>{isElevatedFingerprintDetectionV3(f) ? "Elevated" : "Informational"}</td>
                        <td className={styles.mono}>{f.realms.join(", ")}</td>
                        <td className={styles.mono}>
                          {f.scriptDomains.length > 0 ? f.scriptDomains.join(", ") : "No script attributed"}
                        </td>
                        <td className={styles.num}>{f.count}</td>
                        <td className={styles.mono}>{f.apis.join(", ")}</td>
                      </tr>
                    ))}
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

            {activeArm.probes.fingerprinting.status !== "complete" && (
              <div className={styles.highlightItem}>
                Fingerprinting check {activeArm.probes.fingerprinting.status}
                {activeArm.probes.fingerprinting.reason
                  ? ` (${formatProbeReasonV3(activeArm.probes.fingerprinting.reason)})`
                  : ""}
                {activeArm.probes.fingerprinting.omittedCount
                  ? `, ${activeArm.probes.fingerprinting.omittedCount} event(s) omitted.`
                  : "."}
              </div>
            )}

            <div className={styles.causalityCard}>
              <strong>
                {activeArm.probes.keystrokes.reason === "recorded-by-older-scanner" ? (
                  "The typing test (withheld)"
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
                      {l.domain} ({l.transport}, {l.encoding}
                      {l.cnameTarget ? `, CNAME→${l.cnameTarget}` : ""})
                    </li>
                  ))}
                </ul>
              ) : activeArm.keystrokes.fieldsTyped === 0 ? (
                <p className={styles.subtitle}>
                  {activeArm.probes.keystrokes.reason === "input-readback-failed" ? (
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
              ) : activeArm.probes.keystrokes.status === "partial" || activeArm.probes.keystrokes.status === "unavailable" ? (
                <p className={styles.subtitle}>
                  The typing test was {activeArm.probes.keystrokes.status}
                  {activeArm.probes.keystrokes.reason
                    ? ` (${formatProbeReasonV3(activeArm.probes.keystrokes.reason)})`
                    : ""}
                  ;{" "}
                  {activeArm.keystrokes.fieldsTyped}{" "}
                  {activeArm.keystrokes.fieldsTyped === 1 ? "field was" : "fields were"} exercised with no observed
                  pre-submission transmission, but capture may be incomplete.
                </p>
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
                {activeArm.policy.claims.length > 0 && (
                  <div>
                    <strong>Extracted Claims</strong>
                    <ul>
                      {activeArm.policy.claims.map((cl, i) => (
                        <li key={i}>
                          <code>{cl.kind}</code>: &ldquo;{cl.quote}&rdquo;
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                <div className={styles.chipsRow}>
                  {activeArm.policy.mentionedEntities.map((m) => (
                    <span key={m} className={`${styles.chip} ${styles.chipOk}`}>
                      Mentioned: {m}
                    </span>
                  ))}
                  {activeArm.policy.unmentionedEntities.map((u) => (
                    <span key={u} className={`${styles.chip} ${styles.chipWarn}`}>
                      Not found in page: {u}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
        </div>
      </section>
    </>
  );
}

function formatMissingPolicyNotice(probe: { status: string; reason?: string }): string {
  if (probe.reason === "policy-fetch-failed") {
    return "A privacy policy link was discovered, but fetching the policy page failed during this visit.";
  }
  if (probe.reason === "policy-text-unreadable") {
    return "A privacy policy page was fetched, but readable policy text could not be extracted.";
  }
  if (probe.status === "skipped") {
    return `Privacy policy check was skipped during this visit${probe.reason ? ` (${formatProbeReasonV3(probe.reason)})` : ""}.`;
  }
  if (probe.reason === "policy-probe-error") {
    return "Privacy policy inspection could not complete due to an error during this visit.";
  }
  return "No privacy policy link was discovered on this page during this visit.";
}

function signed(n: number): string {
  if (n === 0) return "no change";
  return n > 0 ? `+${n}` : String(n);
}

function formatUtcTimestamp(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : `${d.toISOString().replace("T", " ").slice(0, 19)} UTC`;
}

function escapeLocalHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function renderLocalSummaryHtmlV3(
  report: ScanReportV3,
  arm: ScanArmV3,
  highlights: readonly { title: string; detail: string }[]
): string {
  const thirdPartyDomainsText = formatArmProbeCountV3(arm, "network", arm.summary.thirdPartyDomains);
  const totalRequestsText = formatArmProbeCountV3(arm, "network", arm.summary.totalRequests);
  const cookiesText = formatArmProbeCountV3(arm, "cookies", arm.summary.cookiesTotal);
  const entitiesText = formatArmProbeCountV3(arm, "network", arm.summary.distinctEntities);
  const highlightItems = highlights.length
    ? highlights
        .map(
          (h) =>
            `<li><strong>${escapeLocalHtml(h.title)}</strong><div>${escapeLocalHtml(h.detail)}</div></li>`
        )
        .join("")
    : isVisitMeasuredV3(arm) && !isPartialNetworkCoverageV3(arm)
      ? "<li>No elevated behavioral signals observed during this visit.</li>"
      : "<li>No additional highlight items were generated for this visit; inspect the load outcome and check coverage above.</li>";
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Site Behavior Lab — ${escapeLocalHtml(report.canonicalDomain)}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; max-width: 820px; margin: 24px auto; padding: 0 16px; color: #0f172a; }
    h1 { font-size: 22px; margin: 0 0 6px; }
    p, li { font-size: 14px; line-height: 1.45; }
    .meta { color: #475569; font-size: 13px; margin-bottom: 18px; }
    .grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; margin: 16px 0; }
    .card { border: 1px solid #cbd5e1; border-radius: 8px; padding: 10px; }
    .card strong { display: block; font-size: 18px; }
  </style>
</head>
<body>
  <h1>${escapeLocalHtml(report.canonicalDomain)} — ${escapeLocalHtml(arm.label)}</h1>
  <p class="meta">${escapeLocalHtml(report.finalUrl)} · Scanned ${escapeLocalHtml(formatUtcTimestamp(report.scannedAt))} · Report ${escapeLocalHtml(report.reportId)} · HTTP ${escapeLocalHtml(String(arm.httpStatus ?? "n/a"))} (${escapeLocalHtml(formatLoadOutcomeV3(arm.loadOutcome))})</p>
  <div class="grid">
    <div class="card"><span>3P Domains</span><strong>${escapeLocalHtml(thirdPartyDomainsText)}</strong></div>
    <div class="card"><span>Total Requests</span><strong>${escapeLocalHtml(totalRequestsText)}</strong></div>
    <div class="card"><span>Cookies</span><strong>${escapeLocalHtml(cookiesText)}</strong></div>
    <div class="card"><span>Entities</span><strong>${escapeLocalHtml(entitiesText)}</strong></div>
  </div>
  <h2>Key Observed Behaviors</h2>
  <ul>${highlightItems}</ul>
</body>
</html>`;
}

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  LIVE_SCAN_API_BASE,
  LIVE_SCAN_TURNSTILE_SITE_KEY,
  STATIC_BASE_PATH,
  STATIC_EXPORT
} from "@/app/client-runtime";
import styles from "@/app/v3/v3.module.css";
import {
  buildV3ScanBody,
  buildV3ScanHeaders,
  parseV3ScannerHealth,
  prepareV3FormScanUrl,
  resolveV3ApiUrl,
  resolveV3DynamicPageUrl,
  type V3ScannerHealthSummary
} from "@/lib/v3/client-urls";
import { v3MaxComparisons } from "@/lib/v3/comparison-limits";
import { createCorpusQueryGuardV3 } from "@/lib/v3/corpus-query-guard";
import {
  filterStaticCorpusSnapshotV3,
  loadStaticCorpusSnapshotV3
} from "@/lib/v3/corpus-snapshot-client";
import { formatIndexedCountV3 } from "@/lib/v3/scanner/summary";
import {
  hasCurrentDerivedCountsV3,
  hasCurrentTypingCountsV3,
  type ComparisonAxisV3,
  type CorpusOverviewStatsV3,
  type IndexedReportRowV3,
  type ScanDeviceV3,
  type ScanRegionIdV3,
  type ScanReportV3
} from "@/lib/v3/schema";
import { ReportViewV3 } from "./ReportViewV3";
import { CORPUS_EXPLORER_CARD_LABELS_V3, CorpusSummaryCardsV3 } from "./CorpusSummaryCardsV3";
import { TurnstileCheckV3 } from "./TurnstileCheckV3";

const V3_LOCATION = {
  staticExport: STATIC_EXPORT,
  scanApiBase: LIVE_SCAN_API_BASE,
  basePath: STATIC_BASE_PATH
};

export function CorpusExplorerV3({
  initialItems,
  initialStats = null
}: {
  initialItems?: IndexedReportRowV3[];
  initialStats?: CorpusOverviewStatsV3 | null;
} = {}) {
  // Live scanner form state
  const [scanUrl, setScanUrl] = useState("");
  const [device, setDevice] = useState<ScanDeviceV3>("desktop");
  const [region, setRegion] = useState<ScanRegionIdV3>("auto");
  const [comparisons, setComparisons] = useState<ComparisonAxisV3[]>(["shields-standard", "gpc"]);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [liveResult, setLiveResult] = useState<{ report: ScanReportV3; sharePath: string } | null>(null);

  // Edge health, Cloudflare Turnstile & optional operator token state
  const [health, setHealth] = useState<V3ScannerHealthSummary | null>(null);
  const [healthStatus, setHealthStatus] = useState<"loading" | "ready" | "error">("loading");
  const [turnstileToken, setTurnstileToken] = useState("");
  const [turnstileError, setTurnstileError] = useState<string | null>(null);
  const [turnstileResetNonce, setTurnstileResetNonce] = useState(0);
  const [accessToken, setAccessToken] = useState("");

  // Faceted corpus search state
  const [stats, setStats] = useState<CorpusOverviewStatsV3 | null>(initialStats);
  const [items, setItems] = useState<IndexedReportRowV3[]>(initialItems ?? []);
  const [total, setTotal] = useState(initialItems?.length ?? 0);
  const [loadingCorpus, setLoadingCorpus] = useState(initialItems === undefined);
  const [loadingMore, setLoadingMore] = useState(false);
  const [corpusError, setCorpusError] = useState<string | null>(null);
  const [fallbackRows, setFallbackRows] = useState<IndexedReportRowV3[] | null>(null);
  const [q, setQ] = useState("");
  const [entity, setEntity] = useState("");
  const [parentOrg, setParentOrg] = useState("");
  const [sort, setSort] = useState("newest");
  const [hasKeystrokes, setHasKeystrokes] = useState(false);
  const [hasCname, setHasCname] = useState(false);
  const [hasSgtm, setHasSgtm] = useState(false);
  const [hasFp, setHasFp] = useState(false);

  const turnstileRequired = health?.turnstileRequired === true;
  const turnstileSiteKeyConfigured = Boolean(LIVE_SCAN_TURNSTILE_SITE_KEY);
  const awaitingTurnstile = turnstileRequired && turnstileSiteKeyConfigured && !turnstileToken;
  const turnstileUnavailable = turnstileRequired && !turnstileSiteKeyConfigured;
  const maxComparisons = v3MaxComparisons(health?.authenticated === true);

  const loadHealth = useCallback(async (signal?: AbortSignal) => {
    setHealthStatus("loading");
    try {
      const resp = await fetch(resolveV3ApiUrl("/api/health", LIVE_SCAN_API_BASE), { signal });
      if (resp.ok) {
        const data = (await resp.json()) as unknown;
        if (!signal?.aborted) {
          setHealth(parseV3ScannerHealth(data));
          setHealthStatus("ready");
        }
        return;
      }
      if (!signal?.aborted) {
        setHealth(null);
        setHealthStatus("error");
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      if (!signal?.aborted) {
        setHealth(null);
        setHealthStatus("error");
      }
    }
  }, []);

  const loadStats = useCallback(async (signal?: AbortSignal) => {
    try {
      const resp = await fetch(resolveV3ApiUrl("/api/v3/corpus?view=stats", LIVE_SCAN_API_BASE), { signal });
      if (resp.ok) {
        const d = (await resp.json()) as { stats?: CorpusOverviewStatsV3 };
        if (d.stats) {
          setStats(d.stats);
          return;
        }
      }
    } catch {}
    if (signal?.aborted) return;
    const fallback = await loadStaticCorpusSnapshotV3(STATIC_BASE_PATH);
    if (fallback && !signal?.aborted) setStats(fallback.stats);
  }, []);

  const buildCorpusQuery = useCallback(
    (offset = 0) => {
      const qs = new URLSearchParams();
      if (q.trim()) qs.set("q", q.trim());
      if (entity.trim()) qs.set("entity", entity.trim());
      if (parentOrg.trim()) qs.set("parentOrg", parentOrg.trim());
      if (sort) qs.set("sort", sort);
      if (hasKeystrokes) qs.set("keystrokes", "1");
      if (hasCname) qs.set("cname", "1");
      if (hasSgtm) qs.set("sgtm", "1");
      if (hasFp) qs.set("fingerprinting", "1");
      qs.set("limit", "50");
      if (offset > 0) qs.set("offset", String(offset));
      return qs;
    },
    [q, entity, parentOrg, sort, hasKeystrokes, hasCname, hasSgtm, hasFp]
  );

  const queryGuardRef = useRef<ReturnType<typeof createCorpusQueryGuardV3> | null>(null);
  if (!queryGuardRef.current) {
    queryGuardRef.current = createCorpusQueryGuardV3();
  }

  const loadCorpusList = useCallback(
    async (signal?: AbortSignal) => {
      const handle = queryGuardRef.current!.beginList(signal);
      setLoadingCorpus(true);
      setLoadingMore(false);
      setCorpusError(null);
      setFallbackRows(null);
      try {
        try {
          const qs = buildCorpusQuery(0);
          const listResp = await fetch(
            resolveV3ApiUrl(`/api/v3/corpus?${qs.toString()}`, LIVE_SCAN_API_BASE),
            { signal: handle.signal }
          );
          if (listResp.ok) {
            const d = (await listResp.json()) as { items?: IndexedReportRowV3[]; total?: number };
            if (handle.isCurrent()) {
              setItems(d.items ?? []);
              setTotal(d.total ?? 0);
            }
            return;
          }
        } catch (err) {
          if (err instanceof DOMException && err.name === "AbortError") return;
        }

        if (!handle.isCurrent()) return;
        const fallback = await loadStaticCorpusSnapshotV3(STATIC_BASE_PATH);
        if (!handle.isCurrent()) return;
        if (fallback) {
          const filtered = filterStaticCorpusSnapshotV3(fallback, {
            q,
            entity,
            parentOrg,
            sort,
            hasKeystrokes,
            hasCname,
            hasSgtm,
            hasFp
          });
          setFallbackRows(filtered);
          setItems(filtered.slice(0, 50));
          setTotal(filtered.length);
          setStats((prev) => prev ?? fallback.stats);
        } else {
          setItems([]);
          setTotal(0);
          setCorpusError("Corpus index API is unavailable on this surface.");
        }
      } finally {
        handle.cleanup();
        if (handle.isCurrent()) setLoadingCorpus(false);
      }
    },
    [buildCorpusQuery, q, entity, parentOrg, sort, hasKeystrokes, hasCname, hasSgtm, hasFp]
  );

  const loadCorpusListRef = useRef(loadCorpusList);
  loadCorpusListRef.current = loadCorpusList;
  const loadStatsRef = useRef(loadStats);
  loadStatsRef.current = loadStats;

  const loadMoreCorpus = useCallback(async () => {
    if (loadingMore || items.length >= total) return;
    if (fallbackRows) {
      setItems(fallbackRows.slice(0, items.length + 50));
      return;
    }
    const handle = queryGuardRef.current!.beginLoadMore();
    setLoadingMore(true);
    try {
      const qs = buildCorpusQuery(items.length);
      const listResp = await fetch(
        resolveV3ApiUrl(`/api/v3/corpus?${qs.toString()}`, LIVE_SCAN_API_BASE),
        { signal: handle.signal }
      );
      if (!handle.isCurrent()) return;
      if (!listResp.ok) {
        setCorpusError("Could not load additional corpus rows.");
        return;
      }
      const d = (await listResp.json()) as { items?: IndexedReportRowV3[]; total?: number };
      if (!handle.isCurrent()) return;
      const incoming = d.items ?? [];
      setItems((prev) => {
        const seen = new Set(prev.map((row) => row.reportId));
        return [...prev, ...incoming.filter((row) => !seen.has(row.reportId))];
      });
      if (typeof d.total === "number") setTotal(d.total);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      if (handle.isCurrent()) {
        setCorpusError("Could not load additional corpus rows.");
      }
    } finally {
      handle.cleanup();
      if (handle.isCurrent()) setLoadingMore(false);
    }
  }, [buildCorpusQuery, fallbackRows, items.length, loadingMore, total]);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      queryGuardRef.current?.abortAll();
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadHealth(controller.signal);
    void loadStats(controller.signal);
    return () => controller.abort();
  }, [loadHealth, loadStats]);

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void loadCorpusList(controller.signal);
    }, 200);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [loadCorpusList]);

  function toggleComparison(axis: ComparisonAxisV3) {
    setComparisons((prev) => {
      if (prev.includes(axis)) return prev.filter((a) => a !== axis);
      if (prev.length >= maxComparisons) return prev;
      return [...prev, axis];
    });
  }

  async function handleRunScan(e: React.FormEvent) {
    e.preventDefault();
    if (!scanUrl.trim() || healthStatus !== "ready" || awaitingTurnstile || turnstileUnavailable) return;
    // The query string, fragment and credentials never leave the browser: the
    // home form's own rule, which the privacy page promises for every form.
    const prepared = prepareV3FormScanUrl(scanUrl);
    if (!prepared.ok) {
      setScanError(prepared.error);
      return;
    }
    setScanUrl(prepared.url);
    setScanning(true);
    setScanError(null);
    const activeTurnstileToken = turnstileRequired ? turnstileToken : "";
    try {
      const resp = await fetch(resolveV3ApiUrl("/api/v3/scan", LIVE_SCAN_API_BASE), {
        method: "POST",
        headers: buildV3ScanHeaders({
          turnstileToken: activeTurnstileToken,
          accessToken: health?.authenticated ? accessToken : undefined
        }),
        body: JSON.stringify(
          buildV3ScanBody({
            url: prepared.url,
            device,
            region,
            comparisons: comparisons.slice(0, maxComparisons),
            turnstileToken: activeTurnstileToken
          })
        )
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        error?: string;
        report?: ScanReportV3;
        sharePath?: string;
      };
      if (!resp.ok || !data.ok || !data.report) {
        setScanError(data.error ?? `Scan failed (HTTP ${resp.status})`);
        return;
      }
      if (!mountedRef.current) return;
      setLiveResult({ report: data.report, sharePath: data.sharePath ?? `/v3/reports/${data.report.reportId}` });
      void loadStatsRef.current();
      void loadCorpusListRef.current();
    } catch (err) {
      setScanError(err instanceof Error ? err.message : "Network error submitting v3 scan");
    } finally {
      setScanning(false);
      if (turnstileRequired) {
        setTurnstileToken("");
        setTurnstileResetNonce((n) => n + 1);
      }
    }
  }

  return (
    <>
      {/* Live v3 Scanner */}
      <section className={styles.panel}>
        <h1 className={styles.title}>Live v3 Privacy &amp; Behavior Scanner</h1>
        <p className={styles.subtitle}>
          Runs isolated concurrent browser visits with Brave Shields rule attribution, CNAME uncloaking,
          18-protocol beacon decoding, the typing test across open Shadow DOM fields, and consent control checks.
        </p>

        <form onSubmit={handleRunScan} style={{ marginTop: 16 }}>
          <div className={styles.formGrid}>
            <label className={styles.fieldLabel} style={{ gridColumn: "span 2" }}>
              Website URL
              <input
                className={styles.input}
                type="url"
                required
                placeholder="https://example.com"
                value={scanUrl}
                onChange={(e) => setScanUrl(e.target.value)}
              />
            </label>
            <label className={styles.fieldLabel}>
              Locale &amp; Timezone Profile
              <select
                className={styles.select}
                value={region}
                onChange={(e) => setRegion(e.target.value as ScanRegionIdV3)}
              >
                <option value="auto">Auto (Default Egress)</option>
                <option value="us-east">US East Profile (en-US)</option>
                <option value="eu-central">EU Frankfurt Profile (de-DE)</option>
                <option value="ap-northeast">APAC Tokyo Profile (ja-JP)</option>
              </select>
            </label>
            <label className={styles.fieldLabel}>
              Device
              <select
                className={styles.select}
                value={device}
                onChange={(e) => setDevice(e.target.value as ScanDeviceV3)}
              >
                <option value="desktop">Desktop</option>
                <option value="mobile">Mobile</option>
              </select>
            </label>
            <button
              type="submit"
              className={`${styles.btn} ${styles.btnPrimary}`}
              disabled={
                scanning ||
                healthStatus !== "ready" ||
                awaitingTurnstile ||
                turnstileUnavailable ||
                health?.scansAvailable === false
              }
            >
              {scanning
                ? "Scanning concurrently..."
                : healthStatus === "loading"
                  ? "Checking scanner status..."
                  : healthStatus === "error"
                    ? "Scanner status unavailable"
                    : awaitingTurnstile
                      ? "Complete check below..."
                      : "Run v3 Scan"}
            </button>
          </div>

          <div className={styles.checkboxRow}>
            <span>Concurrent intervention arms (up to {maxComparisons}):</span>
            {(
              [
                ["shields-standard", "Brave Shields (Standard)"],
                ["shields-aggressive", "Brave Shields (Aggressive)"],
                ["gpc", "Global Privacy Control (GPC)"],
                ["consent-reject", "Consent: Reject All"]
              ] as [ComparisonAxisV3, string][]
            ).map(([axis, label]) => {
              const checked = comparisons.includes(axis);
              const disabled = !checked && comparisons.length >= maxComparisons;
              return (
                <label key={axis} className={styles.checkboxLabel} style={disabled ? { opacity: 0.6 } : undefined}>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={disabled}
                    onChange={() => toggleComparison(axis)}
                  />
                  {label}
                </label>
              );
            })}
          </div>

          {health?.authenticated && (
            <div style={{ marginTop: 12, maxWidth: 360 }}>
              <label className={styles.fieldLabel}>
                Scanner Access Token
                <input
                  className={styles.input}
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="Enter access key"
                  value={accessToken}
                  onChange={(e) => setAccessToken(e.target.value)}
                />
              </label>
            </div>
          )}

          {turnstileRequired && turnstileSiteKeyConfigured && (
            <TurnstileCheckV3
              siteKey={LIVE_SCAN_TURNSTILE_SITE_KEY}
              resetNonce={turnstileResetNonce}
              onToken={setTurnstileToken}
              onError={setTurnstileError}
            />
          )}

          {awaitingTurnstile && !turnstileError && (
            <p className={styles.subtitle} role="status" style={{ marginTop: 8 }}>
              Complete the Cloudflare browser check above to enable live scanning.
            </p>
          )}

          {turnstileError && (
            <div className={`${styles.highlightItem} ${styles.hlHigh}`} role="alert" style={{ marginTop: 10 }}>
              {turnstileError}
            </div>
          )}

          {healthStatus === "error" && (
            <div
              className={`${styles.highlightItem} ${styles.hlHigh}`}
              role="alert"
              style={{
                marginTop: 10,
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 12,
                flexWrap: "wrap"
              }}
            >
              <span>Could not verify scanner access and Turnstile status.</span>
              <button type="button" className={styles.btn} onClick={() => void loadHealth()}>
                Retry status check
              </button>
            </div>
          )}

          {turnstileUnavailable && (
            <div className={`${styles.highlightItem} ${styles.hlHigh}`} role="alert" style={{ marginTop: 10 }}>
              Live public scanning requires a Turnstile site key in this build.
            </div>
          )}
        </form>

        {scanError && (
          <div className={`${styles.highlightItem} ${styles.hlCritical}`} style={{ marginTop: 12 }}>
            {scanError}
          </div>
        )}
      </section>

      {liveResult && (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <div className={styles.panel} style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <strong>Live Scan Complete: Report {liveResult.report.reportId}</strong>
            <a href={resolveV3DynamicPageUrl(liveResult.sharePath, V3_LOCATION)} className={`${styles.btn} ${styles.btnPrimary}`}>
              Open Permalink
            </a>
          </div>
          <ReportViewV3 key={liveResult.report.reportId} embedded report={liveResult.report} />
        </div>
      )}

      {/* O(1) SQL Corpus Overview KPIs */}
      {stats && (
        <CorpusSummaryCardsV3
          stats={stats}
          labels={CORPUS_EXPLORER_CARD_LABELS_V3}
          ariaLabel="Corpus overview statistics"
          asSection
        />
      )}

      {/* Faceted Searchable Corpus Explorer */}
      <section className={styles.panel}>
        <h2 className={styles.sectionTitle}>Searchable Evidence Corpus ({total} matching sites)</h2>
        <div className={styles.formGrid}>
          <label className={styles.fieldLabel}>
            Search domain
            <input
              className={styles.input}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="e.g. example.com"
            />
          </label>
          <label className={styles.fieldLabel}>
            Filter by Entity
            <input
              className={styles.input}
              value={entity}
              onChange={(e) => setEntity(e.target.value)}
              placeholder="e.g. Google Analytics, Meta Pixel"
            />
          </label>
          <label className={styles.fieldLabel}>
            Parent Org
            <input
              className={styles.input}
              value={parentOrg}
              onChange={(e) => setParentOrg(e.target.value)}
              placeholder="e.g. Alphabet, Meta, ByteDance"
            />
          </label>
          <label className={styles.fieldLabel}>
            Sort by
            <select className={styles.select} value={sort} onChange={(e) => setSort(e.target.value)}>
              <option value="newest">Most recent</option>
              <option value="third-parties">Most 3P domains</option>
              <option value="tracking-requests">Most tracking requests</option>
              <option value="cookies">Most cookies</option>
            </select>
          </label>
        </div>

        <div className={styles.checkboxRow}>
          <label className={styles.checkboxLabel}>
            <input type="checkbox" checked={hasKeystrokes} onChange={(e) => setHasKeystrokes(e.target.checked)} />
            Typing test transmissions
          </label>
          <label className={styles.checkboxLabel}>
            <input type="checkbox" checked={hasCname} onChange={(e) => setHasCname(e.target.checked)} />
            CNAME cloaking
          </label>
          <label className={styles.checkboxLabel}>
            <input type="checkbox" checked={hasSgtm} onChange={(e) => setHasSgtm(e.target.checked)} />
            Server-side tagging (sGTM/CAPI)
          </label>
          <label className={styles.checkboxLabel}>
            <input type="checkbox" checked={hasFp} onChange={(e) => setHasFp(e.target.checked)} />
            Fingerprinting / DOM replay
          </label>
        </div>

        <div className={styles.tableWrap} style={{ marginTop: 14 }}>
          {corpusError && (
            <div className={`${styles.highlightItem} ${styles.hlHigh}`} style={{ marginBottom: 12 }}>
              {corpusError}
            </div>
          )}
          {loadingCorpus ? (
            <div className={styles.emptyState}>Querying D1/SQLite corpus index...</div>
          ) : items.length === 0 ? (
            // A list that could not load is not a list with no match.
            !corpusError && (
              <div className={styles.emptyState}>
                No v3 reports match these filters yet. Run a live scan above or populate the corpus with{" "}
                <code>node scripts/seed-v3-corpus.mjs</code>.
              </div>
            )
          ) : (
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>Site</th>
                  <th>Region</th>
                  <th className={styles.num}>3P Domains</th>
                  <th className={styles.num}>Tracking Req</th>
                  <th className={styles.num}>Cookies</th>
                  <th>Signals</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {items.map((row) => (
                  <tr key={row.reportId}>
                    <td>
                      <a
                        href={resolveV3DynamicPageUrl(`/v3/reports/${row.reportId}`, V3_LOCATION)}
                        style={{ fontWeight: 600, color: "var(--a-link)" }}
                      >
                        {row.canonicalDomain}
                      </a>
                    </td>
                    <td className={styles.mono}>{row.egressRegion}</td>
                    <td className={styles.num}>{formatIndexedCountV3(row, "network", row.thirdPartyDomains)}</td>
                    <td className={styles.num}>{formatIndexedCountV3(row, "lists", row.trackingRequests)}</td>
                    <td className={styles.num}>{formatIndexedCountV3(row, "cookies", row.cookiesTotal)}</td>
                    <td>
                      <div className={styles.chipsRow} style={{ marginTop: 0 }}>
                        {hasCurrentTypingCountsV3(row) && row.keystrokeLeaksCount > 0 && (
                          <span className={`${styles.chip} ${styles.chipLoud}`}>
                            {row.keystrokeLeaksCount} typing test{" "}
                            {row.keystrokeLeaksCount === 1 ? "transmission" : "transmissions"}
                          </span>
                        )}
                        {hasCurrentDerivedCountsV3(row) && row.cnameCloaksCount > 0 && (
                          <span className={`${styles.chip} ${styles.chipWarn}`}>{row.cnameCloaksCount} CNAME</span>
                        )}
                        {hasCurrentDerivedCountsV3(row) && row.serverSideTaggingEndpoints > 0 && (
                          <span className={`${styles.chip} ${styles.chipWarn}`}>sGTM</span>
                        )}
                        {hasCurrentDerivedCountsV3(row) && row.fingerprintKindsCount > 0 && (
                          <span className={`${styles.chip} ${styles.chipInfo}`}>{row.fingerprintKindsCount} elevated FP</span>
                        )}
                      </div>
                    </td>
                    <td>
                      <div className={styles.actionsRow}>
                        <a href={resolveV3DynamicPageUrl(`/v3/reports/${row.reportId}`, V3_LOCATION)} className={styles.btn}>
                          Report
                        </a>
                        <a
                          href={resolveV3DynamicPageUrl(`/v3/sites/${encodeURIComponent(row.canonicalDomain)}`, V3_LOCATION)}
                          className={styles.btn}
                        >
                          History
                        </a>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {!loadingCorpus && items.length > 0 && items.length < total && (
            <div className={styles.actionsRow} style={{ marginTop: 12 }}>
              <button
                type="button"
                className={styles.btn}
                disabled={loadingMore}
                onClick={() => void loadMoreCorpus()}
              >
                {loadingMore
                  ? "Loading more sites…"
                  : `Load more sites (${items.length} of ${total} shown)`}
              </button>
            </div>
          )}
        </div>
      </section>
    </>
  );
}

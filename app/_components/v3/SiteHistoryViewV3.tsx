"use client";

import { serviceLabelV3 } from "@/lib/v3/policy-names";
import { formatUtcTimestamp } from "./report-files";

import { useEffect, useState } from "react";
import { LIVE_SCAN_API_BASE, STATIC_BASE_PATH, STATIC_EXPORT } from "@/app/client-runtime";
import styles from "@/app/v3/v3.module.css";
import { ResultStatusV3 } from "./ResultStatusV3";
import { useLoadMoreV3 } from "./useLoadMoreV3";
import { isRecord } from "@/lib/guards";
import { clientReadMessage, fetchJsonResponseWithPolicy, fetchJsonWithPolicy, MAX_DIRECTORY_JSON_BYTES } from "@/lib/client-fetch-policy";
import { resolveV3ApiUrl, resolveV3DynamicPageUrl } from "@/lib/v3/client-urls";
import { formatDeltaV3, formatIndexedCountV3 } from "@/lib/v3/count-format";
import type { PublicDiffV3 } from "@/lib/v3/runtime/public-diff";
import { formatDiffFamilyNameV3, type IndexedReportRowV3 } from "@/lib/v3/schema";

const V3_LOCATION = {
  staticExport: STATIC_EXPORT,
  scanApiBase: LIVE_SCAN_API_BASE,
  basePath: STATIC_BASE_PATH
};

type ComparisonResult = {
  previousId: string;
  currentId: string;
} & ({ diff: PublicDiffV3; error?: never } | { error: string; diff?: never });

// Check the fields the history panel reads before accepting a live response.
// A missing family still withholds its card. A missing count is never zero.
function hasDiffDisplayFields(diff: PublicDiffV3): boolean {
  const { comparability: evidence, metrics } = diff;
  const strings = (value: unknown) => Array.isArray(value) && value.every((item) => typeof item === "string");
  const withheld = (family: "network" | "cookies" | "entities") =>
    evidence.reasons.length > 0 || evidence.status === "insufficient-evidence" ||
    evidence.families[family]?.status !== "comparable";
  const metric = (value: unknown, family: "network" | "cookies") =>
    Number.isSafeInteger(value) || (value === null && withheld(family));
  const entities = (value: unknown) => strings(value) || (value === null && withheld("entities"));
  return isRecord(evidence) && isRecord(evidence.families) &&
    ["comparable", "partial", "insufficient-evidence"].includes(evidence.status) &&
    strings(evidence.reasons) && strings(evidence.notes) &&
    Array.isArray(evidence.insufficientEvidence) && evidence.insufficientEvidence.every((item) =>
      typeof item?.family === "string" && typeof item.reason === "string" &&
      typeof formatDiffFamilyNameV3(item.family) === "string") &&
    isRecord(metrics) && metric(metrics.thirdPartyDomainsDelta, "network") &&
    metric(metrics.thirdPartyRequestsDelta, "network") && metric(metrics.cookiesDelta, "cookies") &&
    Array.isArray(diff.regressions) && diff.regressions.every((item) =>
      typeof item?.kind === "string" && typeof item.title === "string" && typeof item.detail === "string") &&
    strings(diff.improvements) && entities(diff.entitiesAdded) && entities(diff.entitiesRemoved);
}

export function SiteHistoryViewV3({
  domain,
  history,
  totalHistoryCount,
  initialDiff = null
}: {
  domain: string;
  history: IndexedReportRowV3[];
  totalHistoryCount?: number;
  initialDiff?: PublicDiffV3 | null;
}) {
  const [loadedHistory, setLoadedHistory] = useState<IndexedReportRowV3[]>(history);
  const totalCount = Math.max(history.length, totalHistoryCount ?? history.length);
  const hasPair = loadedHistory.length >= 2;
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const [currentId, setCurrentId] = useState(history[0]?.reportId ?? "");
  const [previousId, setPreviousId] = useState(history[1]?.reportId ?? "");
  // Bind results to the ordered selection during render. Effects run after paint.
  const [result, setResult] = useState<ComparisonResult | null>(
    initialDiff ? { previousId, currentId, diff: initialDiff } : null
  );
  const comparing = Boolean(previousId && currentId && previousId !== currentId);
  const selected = comparing && result?.previousId === previousId && result.currentId === currentId ? result : null;
  const diffLoading = comparing && !selected;
  const received = selected?.diff;
  const matchesSnapshot = (id: string, scannedAt: string) =>
    loadedHistory.some(row => row.reportId === id && row.scannedAt === scannedAt);
  const diff = received?.previousReportId === previousId && received.currentReportId === currentId &&
    matchesSnapshot(previousId, received.previousScannedAt) && matchesSnapshot(currentId, received.currentScannedAt) &&
    typeof received.canonicalDomain === "string" && received.canonicalDomain.toLowerCase() === domain ? received : null;
  const diffError = received && !diff
    ? "Insufficient evidence. This comparison does not match the selected snapshots."
    : selected?.error;

  const nextPage = useLoadMoreV3<HTMLTableSectionElement>(loadedHistory.length, loadingMore, loadMoreSnapshots);

  async function loadMoreSnapshots() {
    if (loadingMore || loadedHistory.length >= totalCount) return;
    setLoadingMore(true);
    setLoadMoreError(null);
    try {
      const data = await fetchJsonWithPolicy(
        resolveV3ApiUrl(
          `/api/v3/corpus?domain=${encodeURIComponent(domain)}&limit=30&offset=${loadedHistory.length}`,
          LIVE_SCAN_API_BASE
        ),
        { credentials: "omit", redirect: "error", referrerPolicy: "no-referrer" },
        {
          label: "Older snapshots", maxBytes: MAX_DIRECTORY_JSON_BYTES,
          httpError: resp => new Error(`Could not load older snapshots (HTTP ${resp.status}).`)
        }
      ) as {
        ok?: boolean;
        domain?: string;
        history?: IndexedReportRowV3[];
        total?: number;
      };
      // Offset pages can overlap or skip rows when the index changes. A new
      // total or a repeated ID means we can no longer claim a complete list.
      const seen = new Set(loadedHistory.map((row) => row.reportId));
      if (
        data.ok !== true || data.domain !== domain || data.total !== totalCount ||
        !Array.isArray(data.history) || data.history.length !== Math.min(30, totalCount - loadedHistory.length) ||
        data.history.some((row) => {
          if (typeof row?.reportId !== "string" || !/^\d{8}-[a-f0-9]{16,64}$/.test(row.reportId) ||
              typeof row.canonicalDomain !== "string" || row.canonicalDomain.toLowerCase() !== domain ||
              !Number.isFinite(Date.parse(row.scannedAt)) || seen.has(row.reportId)) return true;
          seen.add(row.reportId);
          return false;
        })
      ) {
        setLoadMoreError("The available snapshots changed or the page was incomplete. Reload the history to continue.");
        return;
      }
      setLoadedHistory([...loadedHistory, ...data.history]);
    } catch (err) {
      setLoadMoreError(clientReadMessage(err, "Could not reach the scanner. Check your connection and try again."));
    } finally {
      setLoadingMore(false);
    }
  }

  useEffect(() => {
    setResult(null);
    if (!previousId || !currentId || previousId === currentId) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function loadDiff() {
      try {
        const { response: resp, payload } = await fetchJsonResponseWithPolicy(
          resolveV3ApiUrl(
            `/api/v3/watches/diff?previous=${encodeURIComponent(previousId)}&current=${encodeURIComponent(currentId)}`,
            LIVE_SCAN_API_BASE
          ),
          { signal, credentials: "omit", redirect: "error", referrerPolicy: "no-referrer" },
          { label: "Saved comparison", maxBytes: MAX_DIRECTORY_JSON_BYTES, acceptResponse: () => true }
        );
        const data = payload as { ok?: boolean; diff?: PublicDiffV3; error?: string };
        if (signal.aborted) return;
        if (!resp.ok || data?.ok !== true || !data.diff || !hasDiffDisplayFields(data.diff)) {
          const message = typeof data?.error === "string" && data.error;
          setResult({ previousId, currentId, error: message || "Could not compare these visits." });
        } else {
          setResult({ previousId, currentId, diff: data.diff });
        }
      } catch (err) {
        if (!signal.aborted) setResult({ previousId, currentId, error: clientReadMessage(err, "Could not reach the scanner. Check your connection and try again.") });
      }
    }
    void loadDiff();
    return () => controller.abort();
  }, [previousId, currentId]);

  function visitPicker(label: string, detailId: string, value: string, change: (id: string) => void) {
    const visit = loadedHistory.find(row => row.reportId === value);
    return (
      <div>
        <label className={styles.fieldLabel}>
          {label}
          <select className={styles.select} value={value} aria-describedby={visit ? detailId : undefined}
            onChange={event => change(event.target.value)}>
            {loadedHistory.map((h, index) => (
              <option key={h.reportId} value={h.reportId}>
                #{index + 1} · {formatUtcTimestamp(h.scannedAt)}
              </option>
            ))}
          </select>
        </label>
        {visit && (
          <p id={detailId} className={styles.subtitle}>
            {visit.device} · {visit.egressRegion} · ID ending in {visit.reportId.slice(-8)}
          </p>
        )}
      </div>
    );
  }

  return (
    <>
      <section className={styles.panel}>
        <h1 className={styles.title}>Public scan history for {domain}</h1>
        <p className={styles.subtitle}>
          {totalCount} archived v3 snapshot{totalCount === 1 ? "" : "s"}
          {loadedHistory.length < totalCount ? ` (showing ${loadedHistory.length})` : ""}.{" "}
          {hasPair
            ? "Choose two different scans to see which results can be compared."
            : "A comparison needs two public scans."}{" "}
          Unlisted scans do not appear here.
        </p>

        <ResultStatusV3 message={loadingMore ? "Loading older snapshots…"
          : `Showing ${loadedHistory.length} of ${totalCount} archived snapshots.`} />
        <ResultStatusV3 message={diffLoading ? "Comparing the selected snapshots…" :
          diff ? `Comparison ready. Evidence is ${diff.comparability.status}.` :
          hasPair && !comparing ? "Choose two different scans to compare." : ""} />
        {hasPair && !comparing && <p className={styles.subtitle}>Choose two different scans to compare.</p>}
        {hasPair && (
          <div className={styles.formGrid} style={{ marginTop: 14, alignItems: "start" }}>
            {visitPicker("Baseline visit", "baseline-detail", previousId, setPreviousId)}
            {visitPicker("Compare with", "comparison-detail", currentId, setCurrentId)}
          </div>
        )}
      </section>

      {diffLoading && (
        <section className={styles.panel}>
          <div className={styles.emptyState}>Comparing the selected visits…</div>
        </section>
      )}

      {diffError && (
        <section className={styles.panel}>
          <div className={`${styles.highlightItem} ${styles.hlCritical}`} role="alert">{diffError}</div>
        </section>
      )}

      {diff && (
        <section className={styles.panel}>
          <div className={styles.heroHeader}>
            <h2 className={styles.sectionTitle}>Differences between these visits</h2>
            <span
              className={`${styles.chip} ${
                diff.comparability.status === "comparable"
                  ? styles.chipOk
                  : diff.comparability.status === "partial"
                    ? styles.chipWarn
                    : styles.chipLoud
              }`}
            >
              {diff.comparability.status === "comparable"
                ? "Comparable evidence"
                : diff.comparability.status === "partial"
                  ? `Partial comparability (${diff.comparability.insufficientEvidence.length} unevaluable)`
                  : diff.comparability.reasons.length > 0
                    ? "Not comparable"
                    : "Insufficient evidence"}
            </span>
          </div>

          <p className={styles.subtitle}>
            Changes are relative to the baseline you chose. Two visits cannot establish a trend or explain what caused a difference.
          </p>

          {diff.comparability.reasons.length > 0 && (
            <div className={`${styles.highlightItem} ${styles.hlHigh}`} style={{ marginTop: 12 }}>
              <div className={styles.highlightTitle}>
                These two visits are not comparable
              </div>
              <div className={styles.highlightDetail}>
                Metric deltas and entity changes are hidden because these visits cannot be compared directly:
                <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                  {diff.comparability.reasons.map((reason, idx) => (
                    <li key={idx}>{reason}</li>
                  ))}
                </ul>
              </div>
            </div>
          )}

          {diff.comparability.reasons.length === 0 && diff.comparability.insufficientEvidence.length > 0 && (
            <div className={`${styles.highlightItem} ${styles.hlMedium}`} style={{ marginTop: 12 }}>
              <div className={styles.highlightTitle}>
                Insufficient evidence for {diff.comparability.insufficientEvidence.length} probe{" "}
                {diff.comparability.insufficientEvidence.length === 1 ? "family" : "families"}
              </div>
              <div className={styles.highlightDetail}>
                <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                  {diff.comparability.insufficientEvidence.map((item) => (
                    <li key={item.family}>
                      <strong>{formatDiffFamilyNameV3(item.family)}:</strong> {item.reason}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}

          {diff.comparability.notes.length > 0 && (
            <div className={styles.chipsRow} style={{ marginTop: 10 }}>
              {diff.comparability.notes.map((note, idx) => (
                <span key={idx} className={`${styles.chip} ${styles.chipInfo}`}>
                  {note}
                </span>
              ))}
            </div>
          )}

          {diff.comparability.reasons.length === 0 && (
            <div className={styles.kpiGrid} style={{ marginTop: 12 }}>
              <div className={styles.kpiCard}>
                <div className={styles.kpiValue}>
                  {formatDeltaV3(diff.comparability.families.network?.status === "comparable"
                    ? diff.metrics.thirdPartyDomainsDelta
                    : null)}
                </div>
                <div className={styles.kpiLabel}>Change in third-party domains</div>
              </div>
              <div className={styles.kpiCard}>
                <div className={styles.kpiValue}>
                  {formatDeltaV3(diff.comparability.families.network?.status === "comparable"
                    ? diff.metrics.thirdPartyRequestsDelta
                    : null)}
                </div>
                <div className={styles.kpiLabel}>Change in third-party requests</div>
              </div>
              <div className={styles.kpiCard}>
                <div className={styles.kpiValue}>
                  {formatDeltaV3(diff.comparability.families.cookies?.status === "comparable"
                    ? diff.metrics.cookiesDelta
                    : null)}
                </div>
                <div className={styles.kpiLabel}>Change in cookies</div>
              </div>
            </div>
          )}

          {diff.regressions.length > 0 ? (
            <div style={{ marginTop: 16 }}>
              <h3 style={{ margin: "0 0 8px", fontSize: 15 }}>Observed additions or increases ({diff.regressions.length})</h3>
              <ul className={styles.highlightsList}>
                {diff.regressions.map((r, i) => (
                  <li key={`${r.kind}-${i}`} className={styles.highlightItem}>
                    <div className={styles.highlightTitle}>{r.title}</div>
                    <div className={styles.highlightDetail}>{r.detail}</div>
                  </li>
                ))}
              </ul>
            </div>
          ) : diff.comparability.status === "comparable" ? (
            <p className={styles.subtitle} style={{ marginTop: 14 }}>
              The checks identified no additions or increases for this pair of visits.
            </p>
          ) : diff.comparability.status === "partial" ? (
            <p className={styles.subtitle} style={{ marginTop: 14 }}>
              The comparable checks identified no additions or increases. See the gaps above for checks without a result.
            </p>
          ) : null}

          {diff.improvements.length > 0 && (
            <div style={{ marginTop: 16 }}>
              <h3 style={{ margin: "0 0 8px", fontSize: 15 }}>Observed decreases</h3>
              <ul className={styles.highlightsList}>
                {diff.improvements.map((imp, i) => (
                  <li key={i} className={`${styles.highlightItem}`}>
                    {imp}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {diff.comparability.reasons.length === 0 && diff.comparability.families.entities?.status === "comparable" && (
            <div className={styles.chipsRow} style={{ marginTop: 14 }}>
              {diff.entitiesAdded?.map((e) => (
                <span key={`add-${e}`} className={`${styles.chip} ${styles.chipLoud}`}>
                  + Entity: {serviceLabelV3(e)}
                </span>
              ))}
              {diff.entitiesRemoved?.map((e) => (
                <span key={`rem-${e}`} className={`${styles.chip} ${styles.chipOk}`}>
                  - Entity: {serviceLabelV3(e)}
                </span>
              ))}
            </div>
          )}
        </section>
      )}

      {totalCount > 0 && <section className={styles.panel}>
        <h2 className={styles.sectionTitle}>All Snapshots</h2>
        <div className={styles.tableWrap}>
          <table className={`${styles.table} ${styles.reflow} ${styles.indexTable}`} role="table" aria-label="All snapshots">
            <thead role="rowgroup">
              <tr role="row">
                <th role="columnheader" scope="col" id="v3-history-0">Scanned at</th>
                <th role="columnheader" scope="col" id="v3-history-1">Environment / device</th>
                <th className={styles.num} role="columnheader" scope="col" id="v3-history-2">Third-party domains</th>
                <th className={styles.num} role="columnheader" scope="col" id="v3-history-3">Tracking requests</th>
                <th className={styles.num} role="columnheader" scope="col" id="v3-history-4">Cookies</th>
                <th role="columnheader" scope="col" id="v3-history-5">Actions</th>
              </tr>
            </thead>
            <tbody role="rowgroup" ref={nextPage.rows}>
              {loadedHistory.map((row, index) => (
                <tr role="row" key={row.reportId}>
                  <td role="cell" headers="v3-history-0">#{index + 1} · {formatUtcTimestamp(row.scannedAt)}</td>
                  <td className={styles.mono} role="cell" headers="v3-history-1" data-label="Environment / device">
                    {row.egressRegion} / {row.device}
                  </td>
                  <td className={styles.num} role="cell" headers="v3-history-2" data-label="Third-party domains">{formatIndexedCountV3(row, "network", row.thirdPartyDomains)}</td>
                  <td className={styles.num} role="cell" headers="v3-history-3" data-label="Tracking requests">{formatIndexedCountV3(row, "lists", row.trackingRequests)}</td>
                  <td className={styles.num} role="cell" headers="v3-history-4" data-label="Cookies">{formatIndexedCountV3(row, "cookies", row.cookiesTotal)}</td>
                  <td role="cell" headers="v3-history-5">
                    <a href={resolveV3DynamicPageUrl(`/v3/reports/${row.reportId}`, V3_LOCATION)}
                      aria-label={`Open Report ${index + 1} for ${domain}, ${formatUtcTimestamp(row.scannedAt)}, ${row.egressRegion}`}
                      className={styles.btn}>
                      Open Report
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {loadMoreError && (
          <div className={`${styles.highlightItem} ${styles.hlHigh}`} role="alert" style={{ marginTop: 12 }}>
            {loadMoreError}
          </div>
        )}
        {loadedHistory.length < totalCount && (
          <div className={styles.actionsRow} style={{ marginTop: 12 }}>
            <button
              type="button"
              className={styles.btn}
              {...nextPage.trigger}
            >
              {loadingMore
                ? "Loading older snapshots…"
                : `Load more snapshots (${loadedHistory.length} of ${totalCount} shown)`}
            </button>
          </div>
        )}
      </section>}
    </>
  );
}

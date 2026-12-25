"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { LatestClientOperation, fetchBytesResponseWithPolicy, fetchJsonWithPolicy } from "@/lib/client-fetch-policy";
import { isRecord } from "@/lib/guards";
import { PAGES_DEPLOYMENT_RECEIPT_MAX_BYTES } from "@/lib/live-deployment-status-client";
import { archiveStatus, corpusFreshnessCounts, readStatusSnapshot, verifyStatusSource, type StatusSnapshot } from "@/lib/status-snapshot";
import {
  freshnessExpiryDelayMs,
  PUBLIC_STATUS_MAX_CORPUS_AGE_MS,
  PUBLIC_STATUS_MAX_FILTER_LIST_AGE_MS,
  PUBLIC_STATUS_UI_REFRESH_MS
} from "@/lib/public-status";
import { STATIC_EXPORT, staticAssetPath } from "../client-runtime";
import { StatusFreshness } from "./status-freshness";

const manifestPath = staticAssetPath("/v3/manifest.json");

async function refreshSnapshot(signal: AbortSignal, runtimeRevision: string | null) {
  const request: RequestInit = { cache: "no-store", redirect: "error" };
  const next = readStatusSnapshot(await fetchJsonWithPolicy(
    staticAssetPath("/status/snapshot.json"), request,
    { signal, label: "Published status evidence", maxBytes: 64 * 1024 }
  ));
  // Pages publishes a receipt alongside the snapshot. The runtime has no
  // receipt, so only accept evidence from the build which served this page.
  const [receipt, manifest] = await Promise.all([
    STATIC_EXPORT ? fetchJsonWithPolicy(staticAssetPath("/deployment.json"), request, {
      signal, label: "Public deployment receipt", maxBytes: PAGES_DEPLOYMENT_RECEIPT_MAX_BYTES
    }) : null,
    next.v3Corpus ? fetchBytesResponseWithPolicy(manifestPath, request, {
      signal, label: "Published v3 manifest", maxBytes: 1024 * 1024
    }) : null
  ]);
  const pagesRevision = isRecord(receipt) && receipt.schemaVersion === 1 ? receipt.deployment : null;
  verifyStatusSource(next, STATIC_EXPORT ? pagesRevision : runtimeRevision, manifest?.bytes);
  return next;
}

export function StatusEvidence({ initial }: { initial: StatusSnapshot }) {
  const [snapshot, setSnapshot] = useState(initial);
  const [verified, setVerified] = useState(false);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);
  const [now, setNow] = useState<number | null>(null);
  const operation = useRef(new LatestClientOperation()).current;
  useEffect(() => {
    const check = () => {
      setNow(Date.now());
      void operation.run((signal) => refreshSnapshot(signal, initial.sourceRevision), {
        onSuccess: (next) => {
          const time = Date.now();
          setSnapshot(next);
          setVerified(true);
          setNow(time);
          setCheckedAt(new Date(time).toISOString());
        },
        onError: () => setVerified(false)
      });
    };
    check();
    const visibleCheck = () => { if (document.visibilityState === "visible") check(); };
    const timer = window.setInterval(visibleCheck, PUBLIC_STATUS_UI_REFRESH_MS);
    document.addEventListener("visibilitychange", visibleCheck);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", visibleCheck); operation.cancel(); };
  }, [initial.sourceRevision, operation]);

  // Use one clock for the badges and site counts, including transitions that
  // fall between checks of the published snapshot.
  const verifiedNow = verified ? now : null;
  useEffect(() => {
    if (verifiedNow === null) return;
    let delay = freshnessExpiryDelayMs(snapshot.filterFetchedAt, PUBLIC_STATUS_MAX_FILTER_LIST_AGE_MS, verifiedNow);
    for (const date of snapshot.v3Corpus?.siteDates ?? []) {
      const next = freshnessExpiryDelayMs(date, PUBLIC_STATUS_MAX_CORPUS_AGE_MS, verifiedNow);
      if (next !== null && (delay === null || next < delay)) delay = next;
    }
    if (delay === null) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(1, verifiedNow + delay - Date.now()));
    return () => window.clearTimeout(timer);
  }, [snapshot, verifiedNow]);

  const { v3Corpus, latestAggregateEvidence, latestEligibleEvidence, newerEligibleOutsideAggregate,
    mostPagesRankElsewhere, categoryCohortCount } = snapshot;
  const v3Coverage = corpusFreshnessCounts(v3Corpus?.siteDates ?? [], verifiedNow);
  const archiveDates = archiveStatus(snapshot, now);
  const archive = verified ? archiveDates : "unknown";
  return <>
    <p className="status-note" aria-live="polite">{verified
      ? "Published evidence is checked every minute and when this tab becomes visible."
      : "The latest published evidence has not been verified from this browser. The last available snapshot is shown below."}</p>
    <p className="status-note">Snapshot source {snapshot.sourceRevision ? <code title={snapshot.sourceRevision}>{snapshot.sourceRevision.slice(0, 12)}</code> : "Unknown"}. Last successful retrieval {formatUtc(checkedAt)}. Retrieval time does not change the observation dates below.</p>
    <section className="legal-section" aria-labelledby="freshness-heading">
      <p className="eyebrow">Publication freshness</p>
      <h2 id="freshness-heading">Evidence and measurement inputs</h2>
      <div className="status-card-grid">
        <article className="status-card" id="v3-corpus-status">
          <div className="status-heading-row">
            <h3>Published v3 scans</h3>
            <StatusFreshness timestamp={v3Corpus?.oldestScannedAt ?? null} maxAgeMs={PUBLIC_STATUS_MAX_CORPUS_AGE_MS}
              now={v3Coverage.unknown ? null : verifiedNow} />
          </div>
          {v3Corpus ? <>
            <p className="status-value">{v3Corpus.reportCount.toLocaleString("en-US")} reports across {v3Corpus.siteCount.toLocaleString("en-US")} distinct sites</p>
            <p>{v3Coverage.current} current, {v3Coverage.stale} stale, {v3Coverage.unknown} unknown.</p>
            <p>Each site contributes its newest scan. These range from {formatUtc(v3Corpus.oldestScannedAt)} to {formatUtc(v3Corpus.latestScannedAt)}.</p>
            <p className="status-note"><a href={manifestPath}>V3 manifest</a>{" "}
              <code title={v3Corpus.manifestSha256}>{v3Corpus.manifestSha256.slice(0, 12)}</code>
            </p>
          </> : <p>Verified v3 reports are unavailable. Site counts and scan dates are unknown.</p>}
          <p className="status-note">
            Current means every site in the published v3 manifest has a scan no more than eight days old.
            Each canonical domain counts once, including incomplete visits. A recent scan does not establish a successful page load.
          </p>
        </article>

        <article className="status-card" id="brave-lists-status">
          <div className="status-heading-row">
            <h3>Brave default-list snapshot</h3>
            <StatusFreshness timestamp={snapshot.filterFetchedAt} maxAgeMs={PUBLIC_STATUS_MAX_FILTER_LIST_AGE_MS} now={verifiedNow} />
          </div>
          <p className="status-value">{formatUtc(snapshot.filterFetchedAt)}</p>
          <p>
            {snapshot.filterSourceCount.toLocaleString("en-US")} source files · manifest{" "}
            <code title={snapshot.filterManifestDigest}>{snapshot.filterManifestDigest.slice(0, 12)}</code>
          </p>
          <p className="status-note">Current means no more than eight days old. A failed refresh never replaces the last validated snapshot.</p>
        </article>
      </div>
    </section>

    <section className="legal-section" aria-labelledby="archive-heading">
      <p className="eyebrow">Archive</p>
      <h2 id="archive-heading">Historical v1/v2 aggregates</h2>
      <p>
        This benchmark has no refresh schedule. Its aggregates exclude v3 reports.
        See <a href="#v3-corpus-status">Published v3 scans</a> for the active sample.
      </p>
      <article className="status-card" id="archive-status">
        <div className="status-heading-row">
          <h3>Newest eligible visit in this benchmark</h3>
          <span className={`status-badge state-${archive}`}>{archive === "archived" ? "Archived" : "Unknown"}</span>
        </div>
        {now !== null && archiveDates === "unknown" ? <p className="status-note">The archive dates could not be verified.</p> : <>
          <p className="status-value">{formatUtc(latestAggregateEvidence)}</p>
          <p>
            {snapshot.siteCount.toLocaleString("en-US")}{" "}distinct sites make up the measurement cohort this
            page&apos;s aggregates describe, and the date above is the newest eligible evidence inside that same
            cohort. Across all archived cohorts, {snapshot.coverageSiteCount.toLocaleString("en-US")} sites have at least one successful load.
          </p>
          <p className="status-note">
            {newerEligibleOutsideAggregate
              ? `Eligible evidence as new as ${formatUtc(latestEligibleEvidence)} sits in cohorts this aggregate excludes. The date above covers the aggregate cohort only.`
              : latestAggregateEvidence !== null
                ? "The aggregate cohort also holds the newest eligible evidence in the archive."
                : "No archived report is eligible for these aggregates."}
          </p>
        </>}
        <p className="status-note">
          Each archived report ranks against its own exact cohort{mostPagesRankElsewhere ? ", and most committed pages carry a different one than this" : ""}.
          A page compares only against scans that share its schema revision, methodology, tracker catalog, role taxonomy,
          metric contract, producer and requested-GPC state. Where no cohort reaches fifty sites, that page falls back to fixed thresholds instead.
          Each percentile card names its own denominator, and the <a href={staticAssetPath("/methodology/#corpus")}>methodology</a> states the rule.
        </p>
        <p className="status-note">
          {categoryCohortCount > 1
            ? `Category medians are published one cohort per category and span ${categoryCohortCount} cohorts in total, so no single cohort backs every published aggregate.`
            : snapshot.categoriesUseAggregateCohort
              ? "Category medians are published one cohort per category, and today that is this same cohort."
              : "Category medians do not currently use this aggregate cohort."}
        </p>
        <p className="status-note">
          A site whose request evidence was cut short, by the request cap or a censored request family, is counted as covered and never as measured. A site with other censored evidence still counts toward request metrics. Coverage also includes visits in other cohorts.
          {" "}{snapshot.v1ReportCount.toLocaleString("en-US")} committed reports use frozen schema v1 and {snapshot.v2ReportCount.toLocaleString("en-US")} use schema v2.
          The <a href={staticAssetPath("/methodology/#corpus")}>methodology</a> states what v1 evidence can and cannot support.
        </p>
      </article>
    </section>

    <section className="legal-section" aria-labelledby="toolchain-heading">
      <p className="eyebrow">Recorded toolchain</p>
      <h2 id="toolchain-heading">Versions that shape the measurement</h2>
      <dl className="status-fact-grid">
        <div><dt>Playwright</dt><dd><code>{snapshot.playwrightVersion}</code></dd></div>
        <div><dt>Ad-block engine</dt><dd><code>{snapshot.adblockEngineVersion}</code></dd></div>
        <div><dt>Historical v1/v2 catalog</dt><dd><code>{snapshot.catalogVersion}</code></dd></div>
        <div><dt>Historical catalog entries</dt><dd>{snapshot.catalogEntries.toLocaleString("en-US")}</dd></div>
      </dl>
      <p>
        The historical catalog labels v1/v2 reports. See the <Link href="/catalog/" prefetch={false}>v3 service catalog</Link> for current scans. Upstream projects may have newer releases. <a href="https://github.com/iAnonymous3000/site-behavior-lab/issues/9">Toolchain update status</a>. Exact browser versions and per-report toolchain identities remain attached to each report. See the{" "}
        <Link href="/methodology/" prefetch={false}>methodology</Link> for what these inputs can and cannot establish.
      </p>
    </section>
  </>;
}

function formatUtc(value: string | null): string {
  if (!value || !Number.isFinite(Date.parse(value))) return "Unknown";
  // Locale-dependent punctuation differs between the server and WebKit.
  return new Date(value).toISOString().slice(0, 16).replace("T", " ") + " UTC";
}

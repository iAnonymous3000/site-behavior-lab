"use client";

import { useEffect, useState } from "react";
import { LIVE_SCAN_API_BASE, STATIC_BASE_PATH, STATIC_EXPORT } from "@/app/client-runtime";
import { fetchJsonWithPolicy, MAX_DIRECTORY_JSON_BYTES } from "@/lib/client-fetch-policy";
import { resolveV3ApiUrl } from "@/lib/v3/client-urls";
import {
  filterStaticCorpusSnapshotV3,
  loadStaticCorpusSnapshotV3,
  type CorpusSnapshotFilterStateV3 as Filters
} from "@/lib/v3/corpus-snapshot-client";
import type { CorpusOverviewStatsV3, IndexedReportRowV3 } from "@/lib/v3/schema";

const PAGE_SIZE = 50;

type Page = {
  items: IndexedReportRowV3[];
  total: number;
  snapshot?: { rows: IndexedReportRowV3[]; stats: CorpusOverviewStatsV3 };
};

type Request = { filters: Filters; previous?: Page; editing?: boolean };
type Outcome = Page | "index-changed" | "invalid-filter" | null;

function summaryStats(stats: CorpusOverviewStatsV3 | null | undefined) {
  if (!stats || !Number.isFinite(stats.medianThirdPartyDomains) || stats.medianThirdPartyDomains < 0) return null;
  const counts = [
    stats.distinctSites, stats.totalReports, stats.sitesWithKeystrokeLeaks,
    stats.sitesWithCnameCloaks, stats.sitesWithServerSideTagging
  ];
  return counts.every((n) => Number.isSafeInteger(n) && n >= 0) && stats.totalReports >= stats.distinctSites
    ? stats : null;
}

// Keep pasted paths and credentials out of both the live index request
// and the fallback search. Parse before the API's 128-character bound.
function publicFilters(filters: Filters): Filters | null {
  let q = filters.q.trim();
  const entity = filters.entity.trim();
  const parentOrg = filters.parentOrg.trim();
  if ([entity, parentOrg].some(value => value.length > 128 || /[\/\\?#@:%=\p{C}]/u.test(value.replaceAll(" / ", " ")))) return null;
  if (q) {
    if (/^https?:\/\/[^/\\]/i.test(q)) {
      try {
        const host = new URL(q).hostname;
        if (!host.includes(".")) return null;
        q = host;
      } catch {
        return null;
      }
    } else if (!/^[\p{L}\p{M}\p{N}.-]+$/u.test(q)) return null;
    if (/[^\x00-\x7f]/.test(q)) {
      try { q = new URL("https://" + q).hostname; } catch { return null; }
    }
    q = q.toLowerCase().replace(/^www\./, "");
    if (q.length > 128 || !/^[a-z0-9.-]+$/.test(q) || !/[a-z0-9]/.test(q) || q.includes("..")) return null;
  }
  return { ...filters, q, entity, parentOrg };
}

function queryString(filters: Filters, offset: number) {
  const params = new URLSearchParams();
  for (const key of ["q", "entity", "parentOrg"] as const) {
    const value = filters[key].trim();
    if (value) params.set(key, value);
  }
  params.set("sort", filters.sort);
  if (filters.hasKeystrokes) params.set("keystrokes", "1");
  if (filters.hasCname) params.set("cname", "1");
  if (filters.hasSgtm) params.set("sgtm", "1");
  if (filters.hasFp) params.set("fingerprinting", "1");
  params.set("limit", String(PAGE_SIZE));
  if (offset) params.set("offset", String(offset));
  return params;
}

async function fetchCorpus<T>(query: URLSearchParams | string, signal: AbortSignal): Promise<T | null> {
  try {
    const data = await fetchJsonWithPolicy(
      resolveV3ApiUrl(`/api/v3/corpus?${query}`, LIVE_SCAN_API_BASE),
      { signal, credentials: "omit", redirect: "error", referrerPolicy: "no-referrer" },
      { label: "Public scan index", maxBytes: MAX_DIRECTORY_JSON_BYTES }
    ) as (T & { ok?: boolean }) | null;
    return data?.ok === false ? null : data;
  } catch {
    // Offline, interrupted, or a static host serving HTML for an unknown path.
    return null;
  }
}

async function loadPage({ filters: input, previous }: Request, signal: AbortSignal): Promise<Outcome> {
  const filters = publicFilters(input);
  if (!filters) return "invalid-filter";
  const offset = previous?.items.length ?? 0;
  let snapshot = previous?.snapshot;
  if (!snapshot) {
    // A static-only copy has no live filter endpoint. Never put an entered
    // name into a request to a static file server.
    const local = STATIC_EXPORT && !LIVE_SCAN_API_BASE && (filters.q || filters.entity || filters.parentOrg);
    const data = local ? null : await fetchCorpus<{ items: IndexedReportRowV3[]; total: number }>(queryString(filters, offset), signal);
    if (signal.aborted) return null;
    if (
      Array.isArray(data?.items) && Number.isSafeInteger(data.total) && data.total >= 0 &&
      data.items.every((row) => typeof row?.reportId === "string" && row.reportId &&
        typeof row.canonicalDomain === "string" && row.canonicalDomain)
    ) {
      // The public index returns one report per site. Dropping a duplicate
      // and advancing the offset would silently skip another site.
      const items = previous ? [...previous.items, ...data.items] : data.items;
      if (
        (!previous || data.total === previous.total) &&
        items.length <= data.total && (data.items.length > 0 || data.total === 0) &&
        new Set(items.map((row) => row.reportId)).size === items.length &&
        new Set(items.map((row) => row.canonicalDomain)).size === items.length
      ) return { items, total: data.total };
      if (previous) return "index-changed";
    }
    // Never append a page from a different dataset to live results.
    if (previous) return null;
    const fallback = await loadStaticCorpusSnapshotV3(STATIC_BASE_PATH);
    if (signal.aborted || !fallback) return null;
    snapshot = { rows: filterStaticCorpusSnapshotV3(fallback, filters), stats: fallback.stats };
  }
  const items = snapshot.rows.slice(0, offset + PAGE_SIZE);
  return { items, total: snapshot.rows.length, snapshot };
}

export function useCorpusSearchV3(
  initialItems: IndexedReportRowV3[] | undefined,
  initialStats: CorpusOverviewStatsV3 | null,
  initialSort: "newest" | "third-parties",
  debounceMs: number
) {
  // Server-rendered controls must stay disabled if the scripts never load.
  const [interactive, setInteractive] = useState(false);
  useEffect(() => setInteractive(true), []);
  const [request, setRequest] = useState<Request>({
    filters: {
      q: "", entity: "", parentOrg: "", sort: initialSort,
      hasKeystrokes: false, hasCname: false, hasSgtm: false, hasFp: false
    }
  });
  const [result, setResult] = useState<{ request: Request; page: Outcome } | null>(
    initialItems ? { request, page: { items: initialItems, total: initialItems.length } } : null
  );
  const [stats, setStats] = useState(() => summaryStats(initialStats));
  const [revision, setRevision] = useState(0);
  const [initialRequest] = useState(initialItems ? request : null);

  useEffect(() => {
    if (!revision && summaryStats(initialStats)) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function loadStats() {
      const data = await fetchCorpus<{ stats?: CorpusOverviewStatsV3 }>("view=stats", signal);
      if (!signal.aborted) setStats(summaryStats(data?.stats));
    }
    void loadStats();
    return () => controller.abort();
  }, [revision, initialStats]);

  useEffect(() => {
    if (request === initialRequest || request.editing) return;
    const controller = new AbortController();
    async function load() {
      const page = await loadPage(request, controller.signal);
      if (!controller.signal.aborted) setResult({ request, page });
    }
    // Cleanup runs on the filter change, before the next debounce starts.
    // This also cancels a pending pagination request on filter edits.
    const timer = request.previous ? undefined : setTimeout(load, debounceMs);
    if (request.previous) void load();
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [request, debounceMs, initialRequest]);

  // A new filter hides stale rows immediately. Only pagination (including a
  // failed page fetch) may keep displaying the previous page of this query.
  const current = result?.request === request ? result : null;
  const outcome = current?.page;
  const indexChanged = outcome === "index-changed";
  const page = typeof outcome === "string" ? undefined : outcome ?? request.previous;
  const hasMore = !!page && page.items.length < page.total;
  return {
    filters: request.filters,
    interactive,
    editing: Boolean(request.editing),
    update: (patch: Partial<Filters>) => setRequest((prev) => ({ editing: true, filters: { ...prev.filters, ...patch } })),
    apply() {
      // Reflect the submitted public host in the field. Keep invalid input
      // editable without sending a query.
      if (request.editing) setRequest({ filters: publicFilters(request.filters) ?? request.filters });
    },
    stats: indexChanged ? null : page?.snapshot ? summaryStats(page.snapshot.stats) : stats,
    fromSnapshot: !!page?.snapshot,
    items: page?.items ?? [],
    total: page?.total,
    loading: !request.editing && !current && !page,
    loadingMore: !current && !!page,
    filterError: outcome === "invalid-filter" ? "Check the domain and filters. Use a site name or a vendor name without private details." : null,
    failed: current?.page === null,
    indexChanged,
    refresh() {
      setStats(null);
      setRevision((n) => n + 1);
      setRequest({ filters: request.filters });
    },
    hasMore,
    loadMore() {
      if (hasMore && current) setRequest({ filters: request.filters, previous: page });
    }
  };
}

import { NextResponse } from "next/server";
import { partyKey } from "@/lib/domain-utils";
import { toPublicError } from "@/lib/public-errors";
import { assertReportReadRateLimit, clientKeyFromRequest } from "@/lib/scan-limits";
import { getV3RuntimeContext } from "@/lib/v3/runtime/store-context";
import { isSiteHistoryDomainV3, type ServiceCategoryV3 } from "@/lib/v3/schema";
import type { CorpusQueryFiltersV3 } from "@/lib/v3/storage/report-index";
import { corsPreflight, withScanCors } from "../../cors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const VALID_CATEGORIES = new Set<ServiceCategoryV3>([
  "advertising",
  "analytics",
  "session-replay",
  "cdp",
  "consent-platform",
  "anti-bot",
  "tag-manager",
  "social-widget",
  "cdn-infra",
  "error-monitoring",
  "marketing-automation",
  "identity-broker",
  "server-side-tagging",
  "other"
]);

const VALID_SORTS = new Set<NonNullable<CorpusQueryFiltersV3["sort"]>>([
  "newest",
  "third-parties",
  "tracking-requests",
  "cookies"
]);

const FLAG_FILTERS = new Set(["allHistory", "keystrokes", "cname", "sgtm", "fingerprinting"]);
const LIST_FILTERS = new Set(["q", "entity", "parentOrg", "region", "category", "sort", "limit", "offset",
  "minThirdPartyDomains", ...FLAG_FILTERS]);

// Each view has its own parameters. Never present an unfiltered answer as
// the result of a misspelled, repeated or incompatible filter.
function validQuery(params: URLSearchParams): boolean {
  const allowed = params.has("view") ? new Set(["view"])
    : params.has("domain") ? new Set(["domain", "limit", "offset"])
    : params.has("footprint") ? new Set(["footprint", "limit"]) : LIST_FILTERS;
  const seen = new Set<string>();
  for (const [key, raw] of params) {
    if (seen.has(key) || !allowed.has(key)) return false;
    seen.add(key);
    if (key === "view" && raw !== "stats") return false;
    if (key === "footprint" && !raw.trim()) return false;
    if (key === "category" && !VALID_CATEGORIES.has(raw.trim() as ServiceCategoryV3)) return false;
    if (key === "sort" && !VALID_SORTS.has(raw.trim() as NonNullable<CorpusQueryFiltersV3["sort"]>)) return false;
    if (FLAG_FILTERS.has(key) && raw !== "1" && raw !== "0") return false;
    if ((key === "limit" || key === "minThirdPartyDomains") &&
        (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)) || (key === "limit" && !Number(raw)))) return false;
  }
  return true;
}

export function OPTIONS(request: Request): Response {
  return corsPreflight(request);
}

export async function GET(request: Request): Promise<Response> {
  return withScanCors(request, await handleCorpusQueryV3(request));
}

async function handleCorpusQueryV3(request: Request): Promise<Response> {
  try {
    assertReportReadRateLimit(clientKeyFromRequest(request));
    const params = new URL(request.url).searchParams;
    const offsets = params.getAll("offset");
    const offset = Number(offsets[0] ?? 0);
    if (offsets.length > 1 || (offsets.length && !/^[0-9]+$/.test(offsets[0])) || !Number.isSafeInteger(offset)) {
      return NextResponse.json({ ok: false, error: "The offset must be a single non-negative safe integer." }, {
        status: 400, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" }
      });
    }
    if (!validQuery(params)) {
      return NextResponse.json({ ok: false, error: "Invalid corpus filter or view." }, {
        status: 400, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" }
      });
    }
    const ctx = await getV3RuntimeContext();
    const pending = await ctx.ensureSeedCorpus?.();
    if (pending) {
      return NextResponse.json(
        { ok: false, error: "The corpus index is incomplete. Try again later." },
        {
          status: 503,
          headers: {
            "cache-control": "no-store",
            "x-content-type-options": "nosniff",
            "retry-after": String(pending.retryAfterSeconds)
          }
        }
      );
    }

    const view = params.get("view");
    if (view === "stats") {
      const stats = await ctx.reportIndex.getCorpusOverviewStats();
      return NextResponse.json({ ok: true, stats });
    }

    const footprintEntity = params.get("footprint")?.trim().slice(0, 128);
    if (footprintEntity) {
      const limit = parsePositiveInt(params.get("limit"), 100, 500);
      const footprint = await ctx.reportIndex.getEntityFootprint(footprintEntity, limit);
      return NextResponse.json({ ok: true, footprint });
    }

    const requestedHost = params.get("domain")?.trim().toLowerCase();
    if (requestedHost !== undefined) {
      if (!isSiteHistoryDomainV3(requestedHost)) {
        return NextResponse.json({ ok: false, error: "Invalid site history domain." }, { status: 400 });
      }
      const domain = partyKey(requestedHost);
      const limit = parsePositiveInt(params.get("limit"), 25, 100);
      const now = new Date().toISOString();
      const [history, total] = await Promise.all([
        ctx.reportIndex.getSiteHistory(domain, limit, now, offset),
        ctx.reportIndex.countSiteHistory(domain, now)
      ]);
      return NextResponse.json({ ok: true, domain, history, total });
    }

    const category = params.get("category")?.trim() as ServiceCategoryV3 | undefined;
    const sort = (params.get("sort")?.trim() ?? "newest") as NonNullable<CorpusQueryFiltersV3["sort"]>;

    const filters: CorpusQueryFiltersV3 = {
      query: params.get("q")?.trim().slice(0, 128) || undefined,
      entity: params.get("entity")?.trim().slice(0, 128) || undefined,
      parentOrg: params.get("parentOrg")?.trim().slice(0, 128) || undefined,
      category,
      region: params.get("region")?.trim().slice(0, 32) || undefined,
      latestPerSite: params.get("allHistory") === "1" ? false : true,
      hasKeystrokeLeaks: params.get("keystrokes") === "1",
      hasCnameCloaks: params.get("cname") === "1",
      hasServerSideTagging: params.get("sgtm") === "1",
      hasFingerprinting: params.get("fingerprinting") === "1",
      minThirdPartyDomains: params.has("minThirdPartyDomains") ? Number(params.get("minThirdPartyDomains")) : undefined,
      sort,
      limit: parsePositiveInt(params.get("limit"), 50, 200),
      offset
    };

    const result = await ctx.reportIndex.queryCorpus(filters);
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    const publicError = toPublicError(error);
    const headers: Record<string, string> = { "x-content-type-options": "nosniff" };
    if (publicError.status === 429) headers["retry-after"] = "60";
    return NextResponse.json({ ok: false, error: publicError.message }, { status: publicError.status, headers });
  }
}

function parsePositiveInt(raw: string | null, fallback: number, max: number): number {
  return raw === null ? fallback : Math.min(max, Number(raw));
}

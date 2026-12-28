import { sameWebsiteName } from "../website-name";
import directory from "./federal.json";
import { directoryAgency, federalRegistration } from "../federal-registry";
import type index from "./publications.json";
import { reviewedCase, sourceAt, type PublicCase } from "./questions";
import type { Example } from "./examples";
import type { Study } from "./action-studies";
import type { Family } from "../coverage";

export type Earlier = {
  id: string; measured: string; scanner: string; sha256: string; revision: string;
  current: string; comparable: boolean; reason: string;
};
type Edition = typeof index.items[number];
type Question = Omit<Edition["questions"][number], "examples"> & { examples: Example[] };
// A particular edition can have no eligible typing tests, no partial counts,
// or no witnessed signals. Don't infer nullability from today's examples.
export type Observations = {
  checks: Record<Family, { status: string; eligible: boolean; gaps: string[] }>;
  typing: { fieldsTyped: number; observedTransmissions: number | null };
  recordedRequests: number | null; outsideHosts: number | null;
  tracked: number | null; trackingComplete: boolean; cookies: number | null; cookiesComplete: boolean;
  visits: {
    path: string; comparisonRow: string | null; gapRows?: string[]; localPreflight: string | null; sameSiteRequests: number | null;
    analyticsComplete: boolean; examples: string[];
    gpc: { requested: boolean; page: boolean | null; headerRows: number; recordedRequests: number; evidence: string[] };
  }[];
};
export type Published = Omit<Edition, "revision" | "earlier" | "questions" | "observations"> & {
  revision: string | null; earlier: Earlier | null; questions: Question[]; observations: Observations;
};
export type CaseRows = Record<string, Record<string, string>>;

// Only the fields rendered by the private, offline search. The public
// connector also uses the complete publication index and raw row counts.
export type Baseline = Omit<Published, "destinations" | "networkTotalsComplete" | "networkStatus" | "visitGaps" | "questions" | "observations"> & {
  questions: (Pick<Question, "answer" | "evidence" | "examples"> & {
    prompt: Pick<Question, "topic" | "question" | "limit">;
  })[];
};
export type Library<T extends Baseline | Published = Baseline> = {
  publications: T[];
  history: typeof index.history;
  reviewEvents: Record<string, string[]>;
  activities: Pick<Study, "domain" | "id" | "title" | "coverage" | "measured" | "published">[];
};

// Only the server-to-page transfer omits repeated field names. Restore
// ordinary rows for the existing offline lookup, including both dates.
export type PageEdition = Omit<Library, "history" | "activities"> & {
  history: [domain: string, path: string, count: number, date: string][];
  activities: [domain: string, id: string, title: string, coverage: Study["coverage"],
    measured: string | null, published: string | null][];
};

export function packEdition(edition: Library): PageEdition {
  return { ...edition,
    history: edition.history.map(h => [h.domain, h.path, h.count, h.date]),
    activities: edition.activities.map(a => [a.domain, a.id, a.title, a.coverage, a.measured, a.published ?? null]) };
}

export function unpackEdition(page: PageEdition): Library {
  return { ...page,
    history: page.history.map(([domain, path, count, date]) => ({ domain, path, count, date })),
    activities: page.activities.map(([domain, id, title, coverage, measured, published]) =>
      ({ domain, id, title, coverage, measured, published: published ?? undefined })) };
}

export const archiveScope = "The count and latest date exclude corrected, superseded or withdrawn reports. The site page also lists those reports.";
export const federalCount = Object.keys(directory.roots).length;
export const sourceUrl = (entry: Pick<Published, "id" | "revision">) =>
  entry.revision ? sourceAt(entry.revision, "public/v3/reports/" + entry.id + ".json")
    : "https://sitebehavior.org/v3/reports/" + entry.id + ".json";

export function reviewIn({ publications, reviewEvents }: Library<Baseline | Published>, item: PublicCase) {
  return {
    corrections: reviewEvents[item.slug],
    archived: !!item.reportId && !publications.some(p => p.id === item.reportId && p.sha256 === item.sha256)
  };
}

export const matchesDomain = sameWebsiteName;

export function lookupIn<T extends Baseline | Published>({ publications, history, activities }: Library<T>, domain: string) {
  const report = publications.find(row => matchesDomain(domain, row.domain));
  const root = domain.replace(/^www\./, "");
  const agency = directoryAgency(root);
  const federal = agency ? {
    root, agency, scanned: directory.scanned, retrieved: directory.retrieved,
    source: directory.source, sha256: directory.sha256
  } : undefined;
  const archive = history.find(site => matchesDomain(domain, site.domain));
  return { domain, report, review: reviewedCase(domain), federal, registration: federalRegistration(root), archive,
    activities: activities.filter(s => matchesDomain(domain, s.domain)) };
}

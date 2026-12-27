import { sameWebsiteName } from "../website-name";
import directory from "./federal.json";
import { directoryAgency, federalRegistration } from "../federal-registry";
import type index from "./publications.json";
import { reviewedCase, sourceAt, type PublicCase } from "./questions";
import type { Example } from "./examples";

export type Earlier = {
  id: string; measured: string; scanner: string; sha256: string; revision: string;
  current: string; comparable: boolean; reason: string;
};
type Edition = typeof index.items[number];
type Question = Omit<Edition["questions"][number], "examples"> & { examples: Example[] };
export type Published = Omit<Edition, "revision" | "earlier" | "questions"> & {
  revision: string | null; earlier: Earlier | null; questions: Question[];
};
export type CaseRows = Record<string, Record<string, string>>;

// Only the fields rendered by the private, offline search. The public
// connector also uses the complete publication index and raw row counts.
export type Baseline = Omit<Published, "destinations" | "networkTotalsComplete" | "networkStatus" | "visitGaps" | "questions"> & {
  questions: (Pick<Question, "answer" | "evidence" | "examples"> & {
    prompt: Pick<Question, "topic" | "question" | "limit">;
  })[];
};
export type Library<T extends Baseline | Published = Baseline> = {
  publications: T[];
  history: typeof index.history;
  reviewEvents: Record<string, string[]>;
};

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

export function lookupIn<T extends Baseline | Published>({ publications, history }: Library<T>, domain: string) {
  const report = publications.find(row => matchesDomain(domain, row.domain));
  const root = domain.replace(/^www\./, "");
  const agency = directoryAgency(root);
  const federal = agency ? {
    root, agency, scanned: directory.scanned, retrieved: directory.retrieved,
    source: directory.source, sha256: directory.sha256
  } : undefined;
  const archive = history.find(site => matchesDomain(domain, site.domain));
  return { domain, report, review: reviewedCase(domain), federal, registration: federalRegistration(root), archive };
}

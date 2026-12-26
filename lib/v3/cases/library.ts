import { sameWebsiteName } from "../website-name";
import directory from "./federal.json";
import { directoryAgency, federalRegistration } from "../federal-registry";
import index from "./publications.json";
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
export type Lookup = ReturnType<typeof lookup>;

export const publications: Published[] = index.items;
export const manifestDigest = index.manifest;
export const reviewEvents: Record<string, string[]> = index.reviewEvents;
export const history = index.history;
export const archiveScope = "The count and latest date exclude corrected, superseded or withdrawn reports. The site page also lists those reports.";
export const federalCount = Object.keys(directory.roots).length;
export const sourceUrl = (entry: Pick<Published, "id" | "revision">) =>
  entry.revision ? sourceAt(entry.revision, "public/v3/reports/" + entry.id + ".json")
    : "https://sitebehavior.org/v3/reports/" + entry.id + ".json";

export function reviewMetadata(item: PublicCase) {
  return {
    corrections: reviewEvents[item.slug],
    archived: !!item.reportId && !publications.some(p => p.id === item.reportId && p.sha256 === item.sha256)
  };
}

export const matchesDomain = sameWebsiteName;

export function lookup(domain: string) {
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

import { lookupIn, reviewIn, type Library, type Published } from "./edition";
import index from "./publications.json";
import type { PublicCase } from "./questions";
import { studies } from "./action-studies";

export { archiveScope, federalCount, matchesDomain, sourceUrl, type CaseRows, type Earlier, type Published } from "./edition";

export type Lookup = ReturnType<typeof lookup>;

export const publications: Published[] = index.items;
export const manifestDigest = index.manifest;
export const reviewEvents: Record<string, string[]> = index.reviewEvents;
export const history = index.history;
export const archivedVisits = index.archivedVisits;
const activities = studies.map(({ domain, id, title, coverage, measured, published }) =>
  ({ domain, id, title, coverage, measured, published }));
const edition: Library<Published> = { publications, history, reviewEvents, activities };
export const lookup = (domain: string) => lookupIn(edition, domain);
export const reviewMetadata = (item: PublicCase) => reviewIn(edition, item);

// React can send the same value by reference across reports. Share only
// complete, byte-identical rows from the public edition, never local files.
export function publicEdition(): Library {
  const values = new Map<string, object>();
  function share<T extends object>(value: T): T {
    const key = JSON.stringify(value);
    // The serialized path to an earlier question can cost over 100 bytes.
    // Empty arrays and short lists are cheaper to repeat.
    if (key.length < 120) return value;
    const seen = values.get(key);
    if (seen) return seen as T;
    values.set(key, value);
    return value;
  }
  const entries = publications.map(({ id, domain, measured, scanner, sha256, revision, events,
    analyticsNote, summary, coverageNote, earlier, questions, comparisons }) => ({
    id, domain, measured, scanner, sha256, revision, events, analyticsNote, summary, coverageNote, earlier,
    questions: questions.map(({ topic, question, answer, limit, evidence, examples }) =>
      share({ prompt: share({ topic, question, limit }), answer, evidence: share(evidence), examples: share(examples) })),
    comparisons: comparisons.map(c => share({ ...c, evidence: share(c.evidence) }))
  }));
  return { ...edition, publications: entries };
}

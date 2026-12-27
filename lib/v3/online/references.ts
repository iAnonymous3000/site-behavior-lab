import type { Reference } from "./observations";
import { check } from "../journey/shape";

/** Always point into the original study envelope. A scheduled but missing
 * visit has a slot ID and a gap, never a pointer to an imaginary row. */
export function evidenceRows({ sample, matches, recipients, initiators, flows, contexts }: Reference) {
  const v = sample.visit;
  if (!v) return [];
  const paths: string[] = [];
  function add<T>(suffix: string, rows: T[] | undefined, selected: T[] = []) {
    for (const row of selected) {
      const index = rows?.indexOf(row) ?? -1;
      check(index >= 0);
      paths.push(sample.path + suffix + index);
    }
  }
  add("/observed/requests/", v.observed.requests, matches);
  add("/recipients/", v.recipients, recipients);
  add("/detail/initiators/", v.detail?.initiators, initiators);
  add("/detail/review/flows/", v.detail?.review?.flows, flows);
  if (contexts && v.detail?.review?.contexts !== undefined) paths.push(sample.path + "/detail/review/contexts");
  return paths.length ? paths : [sample.path];
}

export function cited(refs: Reference[]) {
  return [...new Set(refs.flatMap(evidenceRows))];
}

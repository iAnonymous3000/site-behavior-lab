import directory from "../cases/federal.json";
import { response } from "../journey/findings";
import type { Finding } from "./outcomes";
import type { Reference, Sample } from "./observations";

/** A dated public directory can suggest a records office. It cannot tell
 * us which department authorized a request or identify a data controller. */
export function publicService(domain: string) {
  const key = domain.replace(/^www\./, "");
  const exact = Object.hasOwn(directory.roots, key);
  if (!exact && !domain.endsWith(".gov") && !domain.endsWith(".mil")) return null;
  const match = exact ? {
    domain: key, agency: directory.agencies[directory.roots[key as keyof typeof directory.roots]],
    scanned: directory.scanned, source: directory.source, sha256: directory.sha256
  } : null;
  return {
    match, task: "Identify the office responsible for this page. Separate shared government analytics, agency tags and embedded third-party services.",
    records: "Request the approved tag inventory, field filtering rules, property access list and retention settings in force on the study date. Exclude individual visitor records.",
    limit: "A directory match is a lead. Confirm the current operator and records process before sending a request."
  };
}

export function publicServiceFindings(rows: Sample[]): Finding[] {
  const refs: Reference[] = [];
  let links = 0, loads = 0, containers = 0, events = 0;
  for (const s of rows) {
    if (!s.usable || s.profile < 0 || !s.visit || s.mode !== "default") continue;
    const v = s.visit;
    const flows = (v.detail?.review?.flows ?? []).filter(f => f.route === "federal-analytics" || f.route === "tag-manager");
    const candidates = flows.filter(f => f.route === "federal-analytics" && !f.via);
    const matches = v.observed.requests.filter(r => r.kind === "ga4" && response(r));
    // Never infer a federal program from a shared host or timing.
    const initiators = (v.detail?.initiators ?? []).filter(a => matches.some(m => a.request === m.position) &&
      candidates.some(f => a.source === f.position && a.site === f.site));
    loads += candidates.length;
    containers += flows.filter(f => f.route === "tag-manager").length;
    events += matches.length;
    links += initiators.length;
    refs.push({ sample: s, flows, matches, initiators });
  }
  if (!loads && !containers && !events) return [];
  return [{
    key: "public-analytics", question: "Can these requests be tied to a shared government analytics script?",
    answer: "In usable default visits, " + loads + " main-page script responses matched a federal analytics filename. " +
      "Tag Manager container responses · " + containers + ". GA4 responses · " + events + ". " +
      links + " of those GA4 requests had a direct caller matching a unique earlier federal script load in the same visit.",
    limit: "A filename or a script label can be misleading. Other tags and indirect callers may be missing. A matching load cannot identify the receiving account or prove federal program participation.",
    refs
  }];
}

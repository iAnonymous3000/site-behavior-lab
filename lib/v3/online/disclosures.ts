import { lookupEntityV3 } from "../entity-catalog";
import { isTrackingServiceCategoryV3 } from "../schema";
import { ROUTE } from "./flow-findings";
import { at, noticeCandidate, noticeCoverage, type Reference, type Sample } from "./observations";
import { policyResults } from "./policy-results";
import { explainScope } from "./notice";
import { ambiguous } from "./notice-names";
import type { Route } from "./review";

const routeNames: Partial<Record<Route, string>> = {
  "google-analytics-tag": "Google Analytics", "tag-manager": "Google Tag Manager",
  "google-ads-tag": "Google Ads / DoubleClick", "ads-conversion": "Google Ads / DoubleClick",
  "ads-remarketing": "Google Ads / DoubleClick", "bing-uet": "Microsoft Advertising",
  "meta-pixel": "Meta Pixel / Facebook", "linkedin-insight": "LinkedIn"
};
type Observation = { name: string; basis: string; pointer: string; ref: Reference; category?: string };

// A script URL with a recognised product ID may be more specific than
// the registrable domain. A shared tag host on its own names no product.
function observations(sample: Sample): Observation[] {
  const visit = sample.visit;
  if (!sample.usable || !visit) return [];
  const routes = (visit.detail?.review?.flows ?? []).flatMap((f, index) => {
    const name = routeNames[f.route];
    return name ? [{ name, basis: ROUTE[f.route] + " · " + f.site + " · request " + f.position + " · HTTP " + f.status,
      category: f.route === "google-analytics-tag" ? "analytics" : f.route === "tag-manager" ? undefined : "advertising",
      pointer: sample.path + "/detail/review/flows/" + index, ref: { sample, matches: [], flows: [f] } }] : [];
  });
  const recipients = visit.recipients.flatMap((r, index) => {
    const entity = lookupEntityV3(r.site);
    if (!r.responses || !entity || !isTrackingServiceCategoryV3(entity.category) || r.site === "googletagmanager.com") return [];
    return [{ name: entity.entity, category: entity.category, basis: r.site + " · " + r.responses + " successful " +
      (r.responses === 1 ? "response" : "responses"), pointer: sample.path + "/recipients/" + index,
      ref: { sample, matches: [] } }];
  });
  return [...routes, ...recipients];
}

const unique = (s: string[]) => [...new Set(s)];
const ids = (docs: Sample[]) => docs.map(d => d.id).join(", ");

export function disclosures(rows: Sample[], host: string) {
  const docs = rows.filter(s => s.profile < 0 && s.usable && s.visit?.notice?.identified);
  const full = docs.filter(s => s.visit!.notice!.mentioned !== null);
  // Settings can identify a cookie document. Like a vendor list it can
  // supply a positive match, but cannot stand in for the site's notice.
  const { identified, incomplete } = noticeCoverage(rows);
  const linked = (d: Sample) => !noticeCandidate(d);
  const required = docs.flatMap(d => d.visit!.detail?.review?.links ?? []);
  const openLinks = required.some(role => !full.some(d => d.step.document === role));
  const primary = full.some(noticeCandidate);
  const comparable = primary && !incomplete && full.length === docs.length && !openLinks &&
    !docs.some(d => d.visit!.incompleteLinks);
  const mentioned = unique(full.flatMap(d => d.visit!.notice!.mentioned ?? []));
  const observationsByName = new Map<string, Observation[]>();
  for (const sample of at(rows, "default", "entry")) {
    for (const item of observations(sample)) {
      if (!observationsByName.has(item.name)) observationsByName.set(item.name, []);
      observationsByName.get(item.name)!.push(item);
    }
  }
  const services = [...observationsByName].map(([name, observations]) => {
    const evidence = observations[0];
    const found = full.filter(s => s.visit!.notice!.mentioned!.includes(name));
    const terms = full.flatMap(d => (d.visit!.detail?.review?.names ?? []).flatMap((hit, i) =>
      hit.name === name ? [{ ...hit, id: d.id, weak: ambiguous(hit.alias),
        pointer: d.path + "/detail/review/names/" + i }] : []));
    const uncertain = terms.some(t => t.weak);
    const direct = found.filter(noticeCandidate);
    const extra = found.filter(linked);
    const area = evidence.category;
    const topics = (area === "analytics" || area === "advertising") ?
      full.filter(d => d.visit!.notice!.topics.includes(area)) : [];
    const parts: string[] = [];
    if (direct.length) parts.push("Name matched in the notice · " + ids(direct) + ".");
    if (extra.length) parts.push("Name matched in a linked document · " + ids(extra) + ".");
    if (uncertain) parts.push("An ordinary word also matches a catalog alias. Check the context before attributing it to a service.");
    if (comparable && !found.length && !uncertain && topics.length) parts.push("The " + area + " topic appeared in " + ids(topics) +
      ". No matching product name was found in the checked text.");
    if (!parts.length) parts.push(comparable ? "No matching name in the checked text." : "Name comparison withheld.");
    if (!found.length && !comparable) parts.push("Coverage is incomplete. Check the remaining material manually.");
    const checked = found.length && !uncertain ? found : full;
    return {
      name, evidence, terms, uncertain, answer: parts.join(" "), visits: unique(observations.map(o => o.ref.sample.id)),
      references: [evidence.ref, ...checked.map(sample => ({ sample, matches: [] }))] as Reference[],
      pointers: [evidence.pointer, ...terms.map(t => t.pointer), ...checked.map(d => d.path + "/notice/mentioned"),
        ...(!found.length && !uncertain ? topics.map(d => d.path + "/notice/topics") : [])]
    };
  });
  const withheld = docs.flatMap(sample => (sample.visit!.notice?.withheld ?? []).map((item, index) => ({
    ...item, sample, id: sample.id + ".W" + (index + 1), reasonText: explainScope(item.reason),
    pointer: sample.path + "/notice/withheld/" + index
  })));
  return {
    withheld, statements: policyResults(rows, host), noticeFound: identified.length > 0, mentioned, services,

    unmatched: comparable ? services.filter(s => !s.uncertain && !mentioned.includes(s.name)).map(s => s.name) : []
  };
}

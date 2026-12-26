import { lookupEntityV3 } from "../entity-catalog";
import { isTrackingServiceCategoryV3 } from "../schema";
import { ROUTE } from "./flow-findings";
import { at, supplementGaps, noticeCandidate, noticeCoverage, type Reference, type Sample } from "./observations";
import { localeContext, policyResults } from "./policy-results";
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

export function disclosures(rows: Sample[], host: string, current: boolean, day: string) {
  const docs = rows.filter(s => s.profile < 0 && s.usable && s.visit?.notice?.identified);
  const full = docs.filter(s => s.visit!.notice!.mentioned !== null);
  // Settings can identify a cookie document. Like a vendor list it can
  // supply a positive match, but cannot stand in for the site's notice.
  const { identified, incomplete } = noticeCoverage(rows);
  const limited = full.filter(d => d.visit!.notice!.scope);
  const verified = full.filter(d => !d.visit!.notice!.scope);
  const gaps = supplementGaps(rows, current);
  const primary = verified.some(noticeCandidate);
  const comparable = primary && !incomplete && !limited.length && full.length === docs.length && !gaps.length &&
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
    const direct = found.filter(d => identified.includes(d));
    const extra = found.filter(d => !noticeCandidate(d) && verified.includes(d));
    const possible = found.filter(d => limited.includes(d));
    const area = evidence.category;
    const topics = (area === "analytics" || area === "advertising") ?
      full.filter(d => d.visit!.notice!.topics.includes(area)) : [];
    const parts: string[] = [];
    if (direct.length) parts.push((current ? "Name matched in the notice · " :
      "Name matched in earlier text with unverified scope · ") + ids(direct) + ".");
    if (extra.length) parts.push("Name matched in a linked document · " + ids(extra) + ".");
    if (possible.length) parts.push("Name matched in an unverified document · " + ids(possible) + ". Comparison withheld.");
    if (uncertain) parts.push("An ordinary word also matches a catalog alias. Check the context before attributing it to a service.");
    if (comparable && !found.length && !uncertain && topics.length) parts.push("The " + area + " topic appeared in " + ids(topics) +
      ". No matching product name was found in the checked text.");
    if (!parts.length) parts.push(comparable ? "No matching name in the checked text." : "Name comparison withheld.");
    if (!found.length && !comparable) parts.push("Coverage is incomplete. Check the remaining material manually.");
    if (gaps.length) parts.push(gaps.map(g => g.reason).join(" "));
    const checked = found.length && !uncertain ? found : full;
    return {
      name, evidence, terms, uncertain, answer: parts.join(" "), visits: unique(observations.map(o => o.ref.sample.id)),
      references: [evidence.ref, ...checked.map(sample => ({ sample, matches: [] }))] as Reference[],
      pointers: [evidence.pointer, ...terms.map(t => t.pointer), ...checked.map(d => d.path + "/notice/mentioned"),
        ...checked.filter(d => d.visit!.notice!.scope).map(d => d.path + "/notice/scope"), ...gaps.map(g => g.pointer),
        ...(!found.length && !uncertain ? topics.map(d => d.path + "/notice/topics") : [])]
    };
  });
  // Use the saved plan and point into the original. An earlier excerpt
  // cannot recover the context needed by the new scope check.
  // Resolve the comparison once. Every other excerpt still gets a reading
  // task even when the visit was incomplete or the document postdates it.
  const statements = current ? policyResults(rows, host).filter(s => !s.date || s.date.day <= day) : [];
  const compared = new Set(statements.map(s => s.pointer));
  const withheld = rows.filter(s => s.profile < 0 && s.visit?.notice).flatMap(sample => {
    const notice = sample.visit!.notice!;
    const held = (notice.withheld ?? []).map((item, index) => ({
      ...item, sample, id: sample.id + ".W" + (index + 1), reasonText: explainScope(item.reason),
      pointer: sample.path + "/notice/withheld/" + index
    }));
    const date = sample.visit!.detail?.review?.date;
    const reasonText = !current ? "This earlier study did not preserve enough context to verify whose statement this is or where it applies." :
      !notice.identified ? localeContext(sample, rows) + "The page was not verified as a notice. Check the source and who is speaking." :
      date && date.day > day ? "The document is dated after the study began. Check which version applied." :
      "The visit could not verify this passage for comparison. Check the visit gaps.";
    const unverified = notice.statements.flatMap((statement, index) => {
      const pointer = sample.path + "/notice/statements/" + index;
      if (compared.has(pointer)) return [];
      const clause = sample.visit!.detail?.clauses.find(c => c.kind === statement.kind);
      return [{
        statement, sample, pointer, id: sample.id + ".U" + (index + 1), reason: "scope" as const, reasonText,
        passage: { block: null, sha256: clause?.sha256 }, context: { block: null, sha256: undefined }
      }];
    });
    return [...held, ...unverified];
  });
  // An audience limit does not erase the recorded notice. It still
  // prevents us from applying that notice to this visitor.
  const noticeFound = identified.length > 0 || limited.some(d => noticeCandidate(d) && d.visit?.notice?.scope?.reason === "region");
  const noticeLabel = !noticeFound ? "No separate notice verified" :
    current && identified.length ? "Privacy notice identified" : "Notice page recorded · scope unverified";
  return {
    gaps, withheld, statements, noticeFound, noticeLabel, mentioned, services,
    unmatched: comparable ? services.filter(s => !s.uncertain && !mentioned.includes(s.name)).map(s => s.name) : []
  };
}

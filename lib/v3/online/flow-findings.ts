import { hasNetworkAccounting } from "./protocol";
import { isThirdParty } from "../../domain-utils";
import { response } from "../journey/findings";
import { at, count, ratio, type Reference, type Sample } from "./observations";
import type { Finding } from "./outcomes";
import type { Case, Visit } from "./record";
import type { Field, Flow, Route } from "./review";
import { adEvent, measurement } from "./collection";

export const ROUTE: Record<Route, string> = {
  "matomo-record": "Matomo-compatible recording request",
  "plausible-event": "Plausible-compatible event",
  "umami-event": "Umami-compatible event",
  "google-tag": "Google tag",
  "google-ads-tag": "Google tag with an Ads ID",
  "google-analytics-tag": "Google tag with an Analytics ID",
  "tag-manager": "Google Tag Manager container",
  "federal-analytics": "federal analytics script filename",
  "ads-conversion": "Google Ads conversion path",
  "ads-remarketing": "Google Ads remarketing path",
  "bing-uet": "Microsoft UET script",
  "meta-pixel": "Meta pixel script",
  "linkedin-insight": "LinkedIn Insight script",
  other: "other route"
};
const sensitive = new Set<Field>(["health", "financial", "benefits", "identity", "contact", "location"]);
export const adScripts: Route[] = ["google-ads-tag", "bing-uet", "meta-pixel", "linkedin-insight"];
export const analyticsScripts: Route[] = ["google-analytics-tag", "federal-analytics"];
export { adEvent };
const risk = (f: Flow) => f.fields.some(k => sensitive.has(k));
type Select = (f: Flow) => boolean;

export function flowRef(sample: Sample, flows: Flow[]): Reference {
  const positions = new Set(flows.map(f => f.position));
  const v = sample.visit;
  return { sample, flows,
    matches: v?.observed.requests.filter(r => positions.has(r.position) && response(r)) ?? [],
    initiators: v?.detail?.initiators.filter(i => positions.has(i.request)) ?? []
  };
}

// A response can be seen despite incomplete coverage. Only count a zero
// when the relevant capture was complete, including prior visits.
export function flowMetric(samples: Sample[], select: Select, needsFields = false) {
  const get = (v?: Visit | null) => v?.detail?.review?.flows.filter(select) ?? [];
  const metric = count(samples, v => {
    const data = v.detail?.review;
    if (!data) return null;
    if (get(v).length) return true;
    // A main-page-only question stays unresolved if its only matching
    // route has an uncertain sender. Never promote that row to a page hit.
    if (data.flows.some(f => f.via?.owner === "unattributed" && select({ ...f, via: undefined }))) return null;
    return data.limited || data.incompleteRoutes || v.incompleteNetwork || (needsFields && data.incompleteFields) ? null : false;
  });
  return { ...metric, refs: samples.map(s => flowRef(s, get(s.visit))) };
}

export function describeFlow(sample: Sample, f: Flow) {
  const v = sample.visit!;
  const o = v.observed;
  const after = (at: number | null) => at !== null && f.started >= at;
  const when = after(o.scroll) ? "scroll phase" : after(o.confirmed) ? "after confirmation" :
    after(o.choice) ? "choice in progress" : o.scroll === null && o.choice === null ? "during visit" : "initial load";
  const caller = v.detail!.initiators.find(i => i.request === f.position);
  const script = caller?.source && v.detail?.review?.flows.find(r => r.position === caller.source);
  const from = f.via ? f.via.owner + (f.via.site ? " at " + f.via.site : " with unknown site") : caller ? "script " + caller.script + " at " + caller.site +
    (caller.source ? " (#" + caller.source + (script ? ", " + ROUTE[script.route] : "") + ")" : "") : "caller unknown";
  const tags = [
    ...(f.fields.length ? ["nonempty field classes · " + f.fields.join(", ")] : []),
    ...(f.pageMatch ? ["exact test page address in a field"] : []),
    ...(f.setsAnalytics ? ["response included a Set-Cookie header for _ga"] : [])
  ];
  return "#" + f.position + " · " + f.started + " ms · " + when + " · " + from + " → " +
    f.method + " " + f.site + (f.route === "other" ? "" : " (" + ROUTE[f.route] + ")") +
    " → HTTP " + f.status + (tags.length ? " · " + tags.join(" · ") : "");
}

export function writerLabel(v: Visit) {
  const w = v.detail?.review?.writer;
  if (!w) return "Page cookie observer unavailable.";
  if (w.source === "none") return "No _ga assignment observed through the page cookie setter.";
  const who = w.site ? "the current script at " + w.site : w.source === "inline" ? "an inline script" : "a caller we could not identify";
  return "First observed _ga assignment through document.cookie · " + who +
    (w.appeared ? ". A nonempty _ga became visible across the call." : ". Creation was not established.");
}

export function flowFindings(file: Case, all: Sample[]): Finding[] {
  const result: Finding[] = [];
  const host = new URL(file.origin).hostname;
  const other = (f: Flow) => isThirdParty(host, f.site);
  const experiments = all.filter(s => s.profile >= 0 && s.usable && s.visit?.detail?.review);
  if (!experiments.length) return result;
  const flagged = experiments.flatMap(s => {
    const fields = s.visit!.detail!.review!.flows.filter(risk);
    return fields.length ? [flowRef(s, fields)] : [];
  });
  if (flagged.length) {
    const rows = flagged.flatMap(r => r.flows!);
    const groups = [...new Set(rows.flatMap(r => r.fields.filter(k => sensitive.has(k))))]
      .map(k => k === "benefits" && !hasNetworkAccounting(file.intent.version) ? "benefits or a generic application ID" : k);
    const sites = [...new Set(rows.map(r => r.site))];
    result.push({
      key: "field-names", question: "Did any request deserve closer review?",
      summary: "Check the meaning of nonempty fields in these categories · " + groups.join(", ") + ".",
      answer: "Requests to " + sites.slice(0, 4).join(", ") + (sites.length > 4 ? " and others" : "") +
        " included nonempty fields with names associated with " + groups.join(", ") + ". " +
        rows.filter(other).length + " of " + rows.length + " matching responses came from other sites.",
      limit: "Field names can describe a page, a test or a setting. The values were discarded. Ask for the field definitions and filtering rules before inferring anything about a person.",
      refs: flagged
    });
  }
  for (const doc of ["entry", "related"] as const) {
    const pages = at(all, "default", doc);
    const echo = flowMetric(pages, f => other(f) && f.pageMatch, true);
    if (!echo.yes) continue;
    const sites = new Set(echo.refs.flatMap(r => r.sample.usable ? r.flows!.map(f => f.site) : []));
    result.push({
      key: "page-match-" + doc, question: "Did the public page address travel to another site?",
      summary: "An outgoing field matched the full " + (doc === "entry" ? "homepage" : "second page") + " address on " + ratio(echo) + " default visits.",
      answer: "On the " + (doc === "entry" ? "homepage" : "second page") + " (" + pages[0].step.path + "), a query or body field matched the full tested address on " + ratio(echo) +
        " default visits. Responding sites included " + [...sites].slice(0, 4).join(", ") + ".",
      limit: "A public page address can reveal a topic. Its presence cannot identify the visitor, prove the purpose or show what was stored. Only selected field names are checked.",
      refs: echo.refs
    });
  }
  const recognized = experiments.flatMap(s => {
    const flows = s.visit!.detail!.review!.flows.filter(measurement);
    return flows.length ? [flowRef(s, flows)] : [];
  });
  if (recognized.length) {
    const rows = recognized.flatMap(s => s.flows!);
    const same = rows.filter(f => !other(f));
    const formats = [...new Set(rows.map(f => ROUTE[f.route] + " at " + f.site))];
    result.push({
      key: "measurement-routes", question: "Were there other signs of analytics collection?",
      summary: same.length ? "An analytics request pattern matched a same-site endpoint." : "Other analytics request patterns were observed.",
      answer: "Across usable experimental visits, " + rows.length + " responses matched documented analytics formats, including " +
        same.length + " from same-site destinations. Examples · " + formats.slice(0, 4).join(", ") + ".",
      limit: "A proxy or another implementation can use that format. The operator, purpose, forwarding and retention are unknown. The visit comparison counts a visit once even when several requests match.",
      refs: recognized
    });
  }
  const backgrounds = experiments.flatMap(s => {
    const rows = s.visit!.detail!.review!.flows.filter(f => !!f.via);
    return rows.length ? [flowRef(s, rows)] : [];
  });
  if (backgrounds.length) {
    const rows = backgrounds.flatMap(s => s.flows!);
    result.push({
      key: "background", question: "Which requests came from frames, workers or an uncertain source?",
      answer: "Recorded 2xx responses on usable experimental visits · " + rows.filter(f => f.via!.owner === "frame").length +
        " from frame requests, " + rows.filter(f => f.via!.owner === "unattributed").length +
        " from an uncertain page or worker source and " + rows.filter(f => f.via!.owner === "service-worker").length +
        " from service worker requests. Destinations included " + [...new Set(rows.map(f => f.site))].slice(0, 4).join(", ") + ".",
      limit: "Only selected fields and route patterns. Worker activity can outlive a page. A frame label does not identify a particular script or organization.",
      refs: backgrounds
    });
  }
  const entry = at(all, "default", "entry");
  const writers = entry.filter(s => s.usable && s.firstInProfile && (s.visit?.detail?.review?.writer?.appeared ||
    s.visit?.detail?.review?.flows.some(f => f.setsAnalytics) || s.visit?.observed.before?.gaPresent));
  if (writers.length) result.push({
    key: "first-writer", question: "Where could the first analytics cookie have come from?",
    answer: writers.map(s => {
      const v = s.visit!;
      const headers = v.detail!.review!.flows.filter(f => f.setsAnalytics);
      return s.id + " · " + writerLabel(v) + (headers.length ?
        " _ga also appeared in response headers from " + [...new Set(headers.map(f => f.site))].join(", ") + "." : "");
    }).join(" "),
    limit: "The page can affect script attribution. Async code, frames and other cookie APIs may be missed. A header may be rejected or delete a cookie. Order across sources is unknown.",
    refs: writers.map(s => flowRef(s, s.visit!.detail!.review!.flows.filter(f => f.setsAnalytics)))
  });
  const tag = flowMetric(entry, f => ["google-tag", "google-analytics-tag", "google-ads-tag"].includes(f.route));
  const manager = flowMetric(entry, f => f.route === "tag-manager");
  if (tag.yes || manager.yes) result.push({
    key: "google-script", question: "Which Google script did the browser request?",
    answer: "Google tag script responses · " + ratio(tag) + " default homepage visits. Tag Manager container script responses with a GTM ID · " + ratio(manager) + ".",
    limit: "Both scripts can use googletagmanager.com. A shared hostname cannot distinguish them. A script response does not establish execution, the configured destinations or a conversion.",
    refs: [...tag.refs, ...manager.refs]
  });
  return result;
}

/** Questions shared by the report, printable brief and offline clients.
 * Keep the selected example tied to one request in one visit. Cross-profile
 * IDs are never joined. Inconclusive slots stay in the coverage table. */
import { domainGuide } from "../domain-sources";
import { isThirdParty } from "../../domain-utils";
import { response } from "../journey/findings";
import type { Analysis } from "./analysis";
import type { Bundle } from "./evidence";
import { ROUTE } from "./flow-findings";
import { incomplete } from "./coverage";
import { beacon, noticeCandidate, shown, type Sample } from "./observations";
import { cited } from "./references";
import { claimChecks, readingLabel, type ScopeReview } from "./claim-check";
import type { Hint, Parameter } from "./parameters";

const unique = <T>(values: T[]) => [...new Set(values)];

export function traces(sample: Sample, host: string) {
  const v = sample.visit;
  if (!v) return [];
  const base = sample.path;
  const rows = v.observed.requests;
  const flows = v.detail?.review?.flows ?? [];
  const initiators = v.detail?.initiators ?? [];
  const events = new Map(rows.map((r, i) => [r.position, { r, i }]));
  const routes = new Map(flows.map((f, i) => [f.position, { f, i }]));
  const beacons = new Map(v.beacons.map((b, i) => [b.position, { b, i }]));
  const senders = new Map(initiators.map((a, i) => [a.request, { a, i }]));
  const positions = unique([...flows.map(f => f.position), ...rows.filter(beacon).map(r => r.position)]);
  return positions.sort((a,b) => a - b).map(position => {
    const event = events.get(position), route = routes.get(position), detail = beacons.get(position);
    const r = event?.r, f = route?.f;
    const destination = f?.site ?? r!.destination;
    const pointers: string[] = [];
    if (event) pointers.push(base + "/observed/requests/" + event.i);
    if (detail) pointers.push(base + "/beacons/" + detail.i);
    if (route) pointers.push(base + "/detail/review/flows/" + route.i);
    // Follow only a unique, earlier script match in this exact document.
    const chain = [];
    let cursor = position;
    while (chain.length < 5) {
      const source = senders.get(cursor);
      if (!source) break;
      const { a, i } = source;
      pointers.push(base + "/detail/initiators/" + i);
      const load = a.source === null ? undefined : routes.get(a.source);
      if (load?.f.script && load.f.site === a.site) pointers.push(base + "/detail/review/flows/" + load.i);
      chain.push({ site: a.site, script: a.script, source: a.source,
        route: load?.f.script && load.f.site === a.site ? load.f.route : null });
      if (a.source === null || a.source >= cursor) break;
      cursor = a.source;
    }
    const started = f?.started ?? r!.started;
    const o = v.observed;
    return {
      visit: sample.id, position, started, destination, thirdParty: isThirdParty(host, destination),
      method: f?.method ?? r!.method, status: f?.status ?? r!.status,
      delivery: r?.delivery ?? "response", answered: !!f || !!r && response(r),
      owner: r?.owner ?? f?.via?.owner ?? "page", ownerSite: f?.via?.site ?? null,
      gpcHeader: r?.wire?.gpc ?? null, dntHeader: r?.wire?.dnt ?? null, route: f?.route ?? null, format: detail?.b.format ?? null,
      script: f?.script ?? false, fields: unique([...(f?.fields ?? []), ...(detail?.b.categories ?? []), ...(r?.fields ?? [])]),
      partialFields: detail?.b.complete === false || r?.complete === false,
      pageMatch: f?.pageMatch ?? false, events: r?.events ?? [],
      afterConfirmation: o.confirmed !== null && started > o.confirmed,
      afterScroll: o.scroll !== null && started >= o.scroll,
      chain, pointers, usable: sample.usable
    };
  });
}
export type Trace = ReturnType<typeof traces>[number];
export type BriefLine = {
  id: string; question: string; answer: string; limit: string; next: string; pointers: string[]
};

/** Attach external documentation separately from the browser pointer.
 * Only a cited export may include the site or the external source URLs. */
export function destinationNotes(result: Analysis): BriefLine[] {
  const limit = "These sources cannot establish ownership, delivery or downstream use for an individual request.";
  const notes: BriefLine[] = result.recipients.flatMap((r, i) => {
    const doc = r.documentation;
    if (!doc) return [];
    const example = r.example.sample;
    return [{
      id: "destination-" + i, question: "Which sources describe " + r.site + "?",
      answer: example.id + (r.responses ? " · 2xx response recorded, possibly cached. " : " · Attempt only, no 2xx response. ") +
        (example.usable ? "" : "Inconclusive visit. ") + doc.organization + " · " + doc.basis,
      limit,
      next: "Check the host and route against the source reviewed " + domainGuide.reviewed + " · " +
        doc.url + (doc.program ? " · Program operator · " + doc.program : "") +
        (doc.registry ? " · Registry · " + doc.registry : ""),
      pointers: [r.example.pointer]
    }];
  });
  const row = result.registration;
  if (row) notes.unshift({
    id: "registration", question: "Which organization was listed for " + row.domain + "?",
    answer: "The U.S. .gov registry listed " + row.organization + " on " + row.asOf + ". Registration gives no permission to test.",
    limit, next: "Confirm the current operator. Registry CSV · " + row.source + " · SHA-256 · " + row.sha256,
    pointers: ["/evidence/origin"]
  });
  return notes;
}

const clues: Record<Hint, string> = {
  "web-address": "web address", "page-match": "matches the test page address", "event-key": "event-like key",
  "identifier-key": "ID-like key", "page-view": "page-view token", "title-key": "title-like key", "referrer-key": "referrer-like key"
};
export function describeParameters(r: Parameter) {
  return "#" + r.position + " · " + r.method + " · " + r.site + " · " + r.owner + " · " +
    (r.status ? "HTTP " + r.status : "no confirmed 2xx") + " · " + r.sources.join(", ") + " · " +
    (r.hints.map(k => clues[k]).join(", ") || "no specific match") + (r.partial ? " · partial read" : "");
}

function parameterReview(samples: Sample[]): BriefLine | null {
  const visits = samples.filter(s => s.visit?.detail?.review?.parameters);
  if (!visits.length) return null;
  let omitted = 0;
  const rows = visits.flatMap(s => {
    const data = s.visit!.detail!.review!.parameters!;
    omitted += data.omitted;
    return data.rows.map((r, i) => ({ r, s, path: s.path + "/detail/review/parameters/rows/" + i }));
  });
  const specific = rows.filter(({ r }) => r.hints.length);
  const success = specific.filter(({ r }) => r.status !== null);
  const first = success.find(({ r, s }) => s.usable && r.hints.includes("page-match")) ??
    success.find(({ s }) => s.usable) ?? success[0] ?? specific[0] ?? rows[0];
  return {
    id: "parameters", question: "What did the request fields show, regardless of vendor?",
    answer: "Across " + visits.length + " of " + samples.length + " planned visits, " + rows.length +
      " requests with parameters were retained. " + specific.length + " matched a field or value pattern, " + success.length +
      " of those with a 2xx response." + (first ? " Example · " + first.s.id + (first.s.usable ? "" : " (inconclusive visit)") +
        " · " + describeParameters(first.r) + "." : ""),
    limit: rows.filter(({ r }) => r.partial).length + " partial reads. " + omitted + " rows omitted at the limit. " +
      "Includes repeat and incomplete visits. These rows can overlap other counts. Encoded inputs and unobserved traffic may be missing.",
    next: "Check the request and its sender before attributing a purpose. A field pattern cannot identify a person or establish tracking.",
    pointers: [...(first ? [first.path] : []), ...visits.map(s => s.path + "/detail/review/parameters")]
  };
}

export function investigationBrief(bundle: Bundle, result: Analysis, paths: Trace[], reviews: ScopeReview[] = []): BriefLine[] {
  const host = new URL(bundle.evidence.origin).hostname;
  const { headline, source, study } = result;
  const all = result.all.filter(s => !s.diagnostic);
  const primary = new Set(all.map(s => s.id));
  const evidence = cited(headline.refs);
  const experiments = paths.filter(p => primary.has(p.visit) && p.usable && p.answered && p.visit.startsWith("P"));
  const partial = result.notes.find(n => n.key === "partial-requests");
  const direct = paths.find(p => p.answered && partial?.refs.some(r => r.sample.id === p.visit &&
    [...r.matches, ...(r.flows ?? [])].some(row => row.position === p.position)));
  const example = experiments.find(p => p.pageMatch && p.thirdParty) ??
    experiments.find(p => p.afterConfirmation && p.format) ??
    experiments.find(p => p.format && p.fields.length) ??
    experiments.find(p => p.fields.length) ?? experiments.find(p => p.format) ?? experiments[0] ?? direct;
  const notice = source.statements.find(s => s.review) ?? source.statements[0];
  const reading = notice && claimChecks(bundle, result, reviews).find(c => c.id === "statement-" + notice.id);
  const noticeCheck = study.notice;
  const held = source.withheld[0];
  const contacts = all.flatMap(s => s.profile < 0 || !s.usable || !s.visit ? [] :
    s.visit.recipients.flatMap((r, i) => r.responses && isThirdParty(host, r.site) ?
      [{ site: r.site, path: s.path + "/recipients/" + i }] : []));
  const responses = experiments.filter(t => t.thirdParty);
  const external = unique([...contacts.map(r => r.site), ...responses.map(t => t.destination)]);
  const active = all.filter(s => !!s.visit);
  const effective = active.filter(s => s.profile >= 0 && s.usable);
  const missed = study.untested;
  const detail = example?.fields.length ? "Field categories included " + example.fields.join(", ") + "." +
    (example.partialFields ? " Some fields could not be read." : "") :
    example?.partialFields ? "The request fields could not be fully read." : "No field category was identified for this request.";
  const limit = "A field name alone cannot identify the value or a person. This study does not type into forms or test what happens when you type. Other formats and background activity may be missing.";
  const gaps = all.filter(incomplete);
  const discoveries = all.filter(s => s.profile < 0).map(s => s.path);
  const additional = result.all.filter(s => s.diagnostic && s.visit).map(s => s.path);
  const stop = bundle.evidence.stop === "challenge";
  const sample = example && all.find(s => s.id === example.visit);
  const next = result.actions[0];
  const selected = example && sample ? (sample.usable ? "" : "Incomplete visit, excluded from comparisons · ") + result.name(sample.mode) + " · " + result.page(sample) + " · " +
    example.visit + " · request " + example.position + " · " +
    (example.format ?? (example.route && ROUTE[example.route]) ?? "selected request") + ". " : "";
  const lines: BriefLine[] = [
    { id: "result", question: "What happened?", answer: headline.answer, limit: headline.limit,
      next: "Open the cited visits. Check which profiles and controls contributed.", pointers: evidence },
    { id: "data", question: "What left the browser?",
      answer: example ? selected + detail + (example.pageMatch ? " One field matched the public test page address exactly." : "") :
        effective.length ? "No qualifying request with supported field or route details was available in the experiment." :
        "No usable experimental visit. The data sent remains unknown.",
      limit, next: example ? "Check the matched fields and response against the same page under the other conditions." :
        "Check the visit gaps and supported request formats before interpreting a missing match.",
      pointers: example?.pointers ?? effective.map(s => s.path) },
    { id: "recipient", question: "Which sites responded?",
      answer: (example ? example.destination + " returned HTTP " + example.status + " for that request. " : "") +
        (external.length ? "Outside sites included " + shown(external) + "." :
          !effective.length || gaps.length ? "Coverage is insufficient for an absence claim." :
          "No outside response was recorded in the usable experimental visits."),
      limit: "The inventory can include cache hits and grouped hosts. A response cannot establish who kept the data or where it went next.",
      next: "Trace the caller and check with the receiving service about access and forwarding.",
      pointers: unique([...(example?.pointers ?? []), ...contacts.map(r => r.path), ...responses.flatMap(t => t.pointers),
        ...(!contacts.length ? effective.map(s => s.path + "/recipients") : [])]) },
    { id: "statement", question: "What did the page say?",
      answer: notice ? (noticeCandidate(notice.sample) ? "" : result.page(notice.sample) + " · " + notice.sample.id + " · ") +
        "“" + notice.quote + "”" : held ? "A passage needs review. " + held.reasonText : noticeCheck.status === "single" ?
        "A privacy notice was identified. No supported statement from it could be compared." : noticeCheck.reason,
      limit: "The wording may depend on definitions, linked documents, dates and location.",
      next: source.noticeFound ? "Read the surrounding section and any linked provider list. Preserve the relevant wording." :
        "Check the original page and confirm which notice covers this site and region.",
      pointers: notice ? [notice.pointer] : held ? [held.pointer] : noticeCheck.samples.map(s =>
        s.usable && s.visit?.notice && noticeCandidate(s) ? s.path + "/notice" : s.path) },
    { id: "check", question: "Does the evidence support it?",
      answer: (notice && reading ? readingLabel(reading) + ". " + notice.answer : undefined) ?? (held ? "Comparison withheld until the wording and scope can be verified." : source.services[0]?.answer) ??
        "Unresolved. A browser record alone cannot establish what the website promised.",
      limit: notice?.limit ?? "A provider name or a missing match alone cannot establish a disclosure failure.",
      next: notice?.next ?? "Identify the exact promise and test its stated conditions against an unchanged control.",
      pointers: notice ? [notice.pointer, ...cited(notice.observations)] : held ? [held.pointer] : source.services[0]?.pointers ?? [] },
    { id: "follow-up", question: "What should I check next?",
      answer: next, limit: study.omissions || "The result only covers the tested pages, formats and observation windows.",
      next: stop ? "Keep the access denial as evidence of the limit. Do not work around it." :
        "Repeat only with permission under comparable conditions and retain unsuccessful trials.",
      pointers: unique([...(stop ? ["/evidence/stop"] : []), ...additional, ...gaps.filter(s => s.visit).map(s => s.path),
        ...(notice ? [notice.pointer] : []),
        ...missed.flatMap(c => c.samples.filter(s => s.visit).map(s => s.path)), ...evidence]) }
  ];
  const parameters = parameterReview(result.all);
  if (parameters) lines.push(parameters);
  return lines.map(line => ({ ...line, pointers: unique(line.pointers.length ? line.pointers :
    line.id === "statement" || line.id === "check" ? discoveries : ["/evidence/stop", ...discoveries]) }));
}

/** Hypotheses to rule out, not findings. Choose by the kind of evidence
 * available, never by searching page text or a quoted statement. */
export function alternative(line: BriefLine) {
  if (!line.pointers.length || line.pointers[0] === "/evidence/stop") return "A missing control or an interrupted visit can hide activity.";
  if (line.id.startsWith("unattributed-")) return "A worker could send this request independently of the main page.";
  if (line.id.startsWith("scope-") || line.id === "statement" || line.id === "check" || line.id.startsWith("statement-") || line.id.startsWith("service-")) {
    return "The clause may apply to another product, location or purpose. A linked document could narrow its scope.";
  }
  if (line.id === "parameters") return "Ordinary site functions can use the same field names and values.";
  if (line.id === "data") return "An apparent personal field may carry a placeholder or synthetic value.";
  if (line.id === "recipient" || line.id.startsWith("destination-")) return "A shared host may serve static content or proxy traffic for another operator.";
  return "Timing, a prior page in this profile, or a site experiment could change this observation.";
}

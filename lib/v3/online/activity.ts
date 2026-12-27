import { isThirdParty } from "../../domain-utils";
import { response } from "../journey/findings";
import type { JourneyRequest } from "../journey/evidence";
import { afterScroll, beacon, field, oldIdentifier, type Sample, type Reference, type Comparison } from "./observations";
import type { Case } from "./record";
import { collectionEvidence, inScroll, routesIncomplete } from "./collection";
import { ROUTE } from "./flow-findings";
import type { Flow } from "./review";

/** Keep clocks, event IDs and outgoing headers attached to a single request.
 * Dwell time is measured on the same document, never across navigations. */
export function timeline(all: Sample[]) {
  const examples = all.filter(s => s.mode === "analytics-off" && s.step.role === "settings" && s.visit);
  return examples.map(s => {
    const v = s.visit!;
    const o = v.observed;
    const reopened = all.find(r => r.profile === s.profile && r.step.role === "reopened");
    const rows = o.requests.filter(response);
    const preceding = rows.filter(r => (r.kind === "ga4" || r.kind === "other-beacon") && r.responded !== null && r.responded < (o.choice ?? 0));
    const paired = oldIdentifier(v);
    const first = paired[0] ?? preceding.find(r => r.events.includes("page_view")) ?? preceding[0];
    const pause = rows.find(r => (r.kind === "ga4" || r.kind === "other-beacon") &&
      o.confirmed !== null && o.scroll !== null && r.started > o.confirmed && r.started < o.scroll);
    const tied = rows.filter(r => beacon(r) && r.started === o.confirmed);
    const selection = rows.find(r => field(v, r));
    const beforeSave = rows.filter(r => r !== selection && beacon(r) && o.save !== null && o.choice !== null &&
      r.started >= o.choice && r.responded !== null && r.responded < o.save);
    const pending = rows.filter(r => r !== selection && beacon(r) && o.choice !== null && o.confirmed !== null &&
      r.started >= o.choice && r.started < o.confirmed && !beforeSave.includes(r));
    const after = rows.filter(r => afterScroll(v, r));
    const later = paired.find(r => r.destination === first?.destination && afterScroll(v, r)) ??
      after.find(r => r.events.includes("scroll") && r.wire?.refused) ?? after[0];
    function stage(label: string, ms: number | null, detail: string, request?: JourneyRequest | JourneyRequest[], source = s, flows?: Flow[]) {
      return { label, ms, detail, ref: { sample: source, flows, matches: Array.isArray(request) ? request : request ? [request] : [] } };
    }
    // Keep the decisive matched request first. A later batched POST can
    // repeat the same scroll depths. It is a request, not another trial.
    const additional = after.filter(r => r !== later);
    const batch = (rows: JourneyRequest[]) => rows.length > 6 ? [...rows.slice(0, 5), rows[rows.length - 1]] : rows;
    const describe = (rows: JourneyRequest[]) => rows.length + " other collection " +
      (rows.length === 1 ? "response" : "responses") + (rows.length > 6 ? " · first five and last shown" : "");
    const stages = [
      ...(first ? [stage("On arrival", first.started, first.events.includes("page_view") ? "Page view" : "Collection request", first)] : []),
      ...(o.choice !== null ? [stage("Choice", o.choice, v.control === "radio" ? "Selected Analytics off" : "Activated the refusal control")] : []),
      ...(selection ? [stage("Before Save", selection.started, selection.firstField === "analytics-no" ?
        "Form start named the Analytics refusal field" : "Form start", selection)] : []),
      ...(beforeSave.length ? [stage("Between choice and Save", beforeSave[0].started, describe(beforeSave), batch(beforeSave))] : []),
      ...(o.save !== null ? [stage("Save", o.save, "Save action started")] : []),
      ...(pending.length ? [stage("Before confirmation", pending[0].started,
        "Collection requests from the recorded choice time until just before confirmation · " + pending.length, batch(pending))] : []),
      ...(o.confirmed !== null ? [stage("Confirmation", o.confirmed, "Interface changed and a refusal cookie was read back")] : []),
      ...(tied.length ? [stage("Order unknown", o.confirmed,
        "Request start and confirmation in the same millisecond", batch(tied))] : []),
      ...(pause ? [stage("Before scrolling", pause.started, "Collection request after confirmation", pause)] : []),
      ...(o.scroll !== null ? [stage("Scroll", o.scroll, v.detail?.scrollMoved === false
        ? "The page did not scroll" : !o.bottom ? "Scroll attempted" : v.detail?.scrollMoved
        ? "Reached the bottom measured at the last step" : "Bottom visible at the final check")] : []),
      ...(later ? [stage("After confirmation", later.started,
        (later.events.includes("scroll") ? "Scroll event" : "Collection request") + " · " +
        ((later.started - o.confirmed!) / 1000).toFixed(3) + " s after confirmation", later)] : []),
      ...(additional.length ? [stage("Other requests after scrolling", null, describe(additional), batch(additional))] : [])
    ];
    const extra = collectionEvidence(v).flows.filter(f => !rows.some(r => r.position === f.position && beacon(r)));
    if (extra.length) {
      const first = extra[0];
      stages.push(stage("Additional measurement routes", first.started,
        ROUTE[first.route] + " at " + first.site + (extra.length > 1 ? " and " + (extra.length - 1) + " more" : ""),
        undefined, s, extra));
      stages.sort((a, b) => (a.ms ?? Infinity) - (b.ms ?? Infinity));
    }
    if (reopened?.visit) {
      const { result, matches, flows } = collectionEvidence(reopened.visit);
      stages.push(stage("New document", null, !reopened.usable ? "Persistence or measurement inconclusive" :
        result ? "Saved refusal and a matching response" : result === false ? "Saved refusal, no matching response" :
          "Saved refusal, network incomplete", matches.find(response), reopened, flows));
    }
    return { sample: s, stages };
  }).filter(group => group.stages.length && group.sample.usable);
}

export function requestSummary(row: JourneyRequest) {
  const client = row.client ? "event ID " + row.client : "no comparable event ID";
  const cookie = !row.wire ? "headers unknown" : row.wire.ga ? "cookie ID " + row.wire.ga :
    row.wire.gaPresent ? "cookie ID unknown" : row.owner === "page" ? "no _ga in header" : "_ga not seen in the available headers";
  const scroll = row.depths.length ? " · scroll " + row.depths.map(n => n + "%").join(", ") : "";
  return "#" + row.position + " · " + (row.started / 1000).toFixed(3) + " s · " + row.method + " " +
    row.destination + (row.delivery === "blocked-csp" ? " · blocked by page policy" :
      row.status === null ? " · no response recorded" : " · HTTP " + row.status) + scroll + (row.kind === "ga4" ?
    " · " + client + " · " + cookie + (row.wire?.refused ? " · refusal in header" : "") +
    (row.gcs ? " · gcs " + row.gcs : "") + (row.npa === null ? "" : " · npa " + Number(row.npa)) : "");
}

type Pattern = {
  partialFields: boolean;
  key: string; service: string; destination: string; route: boolean; thirdParty: boolean; fields: Set<string>;
  references: Map<string, Reference>; unresolved: Set<string>; profiles: Set<number>; after: Set<number>
};

/** One format and recipient can be visible in both baseline and refusal
 * trials. Do not pool disjoint vendors to explain a difference. */
export function channels(file: Case, rows: Sample[]) {
  const groups = new Map<string, Pattern>();
  const first = new URL(file.origin).hostname;
  function channel(service: string, destination: string, route: boolean): Pattern {
    const key = service + " " + destination;
    const item = groups.get(key) ?? {
      key, service, destination, route, thirdParty: isThirdParty(first, destination), partialFields: false,
      fields: new Set<string>(), references: new Map<string, Reference>(), unresolved: new Set<string>(), profiles: new Set<number>(), after: new Set<number>()
    };
    groups.set(key, item);
    return item;
  }
  for (const sample of rows) {
    const v = sample.visit;
    if (!v || !sample.usable || sample.profile < 0) continue;
    const requests = new Map(v.observed.requests.map(row => [row.position, row]));
    for (const detail of v.beacons) {
      const r = requests.get(detail.position);
      if (!r) continue;
      const item = channel(detail.format, r.destination, false);
      if (!detail.complete || !r.complete) item.partialFields = true;
      if (!response(r)) {
        item.unresolved.add(sample.id);
        continue;
      }
      for (const field of [...detail.categories, ...r.fields]) item.fields.add(field);
      const reference = item.references.get(sample.id) ?? { sample, matches: [] };
      reference.matches.push(r);
      item.references.set(sample.id, reference);
      item.profiles.add(sample.profile);
      if (afterScroll(v, r)) item.after.add(sample.profile);
    }
    for (const f of collectionEvidence(v).flows) {
      const item = channel(ROUTE[f.route], f.site, true);
      const ref: Reference = item.references.get(sample.id) ?? { sample, matches: [] };
      (ref.flows ??= []).push(f);
      for (const field of f.fields) item.fields.add(field);
      item.references.set(sample.id, ref);
      item.profiles.add(sample.profile);
      if (inScroll(v, f.started)) item.after.add(sample.profile);
    }
  }
  return [...groups.values()].filter(item => item.references.size).sort((a, b) => b.after.size - a.after.size || b.profiles.size - a.profiles.size || a.key.localeCompare(b.key));
}

export function channelCounts(channel: Pattern, trial: Comparison) {
  const eligible = trial.group.filter(s => s.usable && s.visit &&
    (channel.references.has(s.id) || !s.visit.incompleteNetwork && !channel.unresolved.has(s.id) &&
      (!channel.route || !routesIncomplete(s.visit))));
  const seen = eligible.filter(s => channel.references.has(s.id));
  return {
    yes: seen.length, tested: eligible.length, planned: trial.group.length,
    refs: trial.group.map(s => channel.references.get(s.id) ?? { sample: s, matches: [] })
  };
}

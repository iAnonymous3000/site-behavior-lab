import type { Bundle } from "../online/evidence";
import { at, collection, count, domainChange, identifiedNotice, primaryDomains, ratio, repeated, samples,
  samplesForBriefV1, STOP, type Metric, type Sample } from "../online/observations";
import { chooseControls } from "../online/schedule";
import { routesIncomplete } from "../online/collection";
import { pageConflict, pointName, stableExit, type ExitPoint } from "../online/location";
import { repeats } from "../online/protocol";
import { flowMetric, adScripts } from "../online/flow-findings";
import { isThirdParty } from "../../domain-utils";

function outcomes(bundle: Bundle, all = samples(bundle.evidence)) {
  const file = bundle.evidence;
  const host = new URL(file.origin).hostname;
  const rows = all.filter(s => s.profile >= 0 && s.round <= 2);
  const home = (mode: "gpc" | "dnt" | "default") => at(rows, mode, "entry");
  const ad = (mode: "dnt" | "default") => flowMetric(home(mode), f => !f.via && adScripts.includes(f.route) && isThirdParty(host, f.site));
  const afterChoice = rows.filter(s => s.mode === "analytics-off");
  const measures: [string, Metric][] = [
    ["Homepage · default", collection(home("default"))],
    ["Homepage · Global Privacy Control", collection(home("gpc"))],
    ["Homepage · Do Not Track", collection(home("dnt"))],
    ["Second page · default", collection(at(rows, "default", "related"))],
    ["Later scroll after confirmed refusal", collection(afterChoice.filter(s => s.step.role === "settings"), "scroll")],
    ["Reopened with saved refusal", collection(afterChoice.filter(s => s.step.role === "reopened"))],
    ["Selected ad script responses · default homepage", ad("default")],
    ["Selected ad script responses · Do Not Track homepage", ad("dnt")]
  ];
  return measures;
}

export const measureScope = "Primary rounds only. Counts show visits with recognized analytics or ad responses unless a specific script check is named. Inconclusive visits are listed separately.";

export function reviewerBrief(bundle: Bundle) {
  return renderBrief(bundle, 2);
}

// For verification only. A history entry binds the exact UTF-8 text of
// the derivative as it was saved, including the old coverage rules.
export function reviewerBriefV1(bundle: Bundle) {
  return renderBrief(bundle, 1);
}

function renderBrief(bundle: Bundle, version: 1 | 2) {
  const file = bundle.evidence;
  const all = version === 1 ? samplesForBriefV1(file) : samples(file);
  const recorded = all.filter(s => s.visit).length;
  const visits = recorded + (all.some(s => s.profile >= 0) ? "/" + all.length : "") +
    (all.length === 1 ? " visit recorded" : " visits recorded");
  return [
    "Privacy study · counts only · version " + version,
    ...(version === 2 ? [STOP[file.stop] + " · " + visits] : []),
    measureScope,
    "Scope, names, identifiers, paths, quotes, dates, notes and underlying evidence have been removed.",
    "This derivative is unsigned. Rare combinations can still be recognizable. Validate against the source file before using it.",
    "",
    ...outcomes(bundle, all).map(([name, m]) => name + " · " + ratio(m)),
    "",
    "A response does not establish processing, consent, compliance or harm. Zero concerns only the recorded windows and supported formats.", ""
  ].join("\n");
}

function comparability(a: Bundle, b: Bundle) {
  const x = a.evidence, y = b.evidence;
  if (x.origin !== y.origin || x.intent.origin !== y.intent.origin) return "Different starting sites.";
  if (x.startedAt >= y.startedAt) return "The second study must be later.";
  if (x.intent.requestId === y.intent.requestId) return "The same study identifier appears twice.";
  if (Date.parse(x.startedAt) + x.elapsed > Date.parse(y.startedAt)) return "The study windows overlap.";
  if (x.stop !== "complete" || y.stop !== "complete") return "At least one study stopped early.";
  if (x.intent.version !== y.intent.version || x.chromium !== y.chromium) return "The protocol or browser build changed.";
  if (!a.receipt || !b.receipt) return "A signed scanner build is missing.";
  if (a.receipt.claim.deployment !== b.receipt.claim.deployment) return "The scanner revision changed.";
  if (a.receipt.proof.publicKey !== b.receipt.proof.publicKey) return "The signing key changed. Check the issuer’s key history.";
  if (x.intent.choices !== y.intent.choices || x.intent.markers !== y.intent.markers || repeats(x.intent) !== repeats(y.intent)) {
    return "The authorized checks differ.";
  }
  const setup = (file: typeof x) => {
    const { settings, optOut } = chooseControls(file.discovery);
    return [file.discovery[0].path, file.related, settings?.path, settings?.visit.control, optOut?.path];
  };
  return JSON.stringify(setup(x)) !== JSON.stringify(setup(y)) ? "Pages or controls differ." : null;
}
// A region contrast is descriptive. The two sessions can still differ
// in time, routing or personalization. Do not present it as a time trend.
function geography(a: Bundle, b: Bundle): {
  axis: "page" | "unknown" | "region" | "time"; reason: string | null; x?: ExitPoint; y?: ExitPoint;
} {
  const x = stableExit(a.evidence.location);
  const y = stableExit(b.evidence.location);
  if (!a.evidence.location && !b.evidence.location) return { axis: "page" as const, reason: null };
  const withheld = (reason: string) => ({ axis: "unknown" as const, reason });
  if (!x || !y) return withheld("A scanner region is unverified or changed during collection.");
  if (pageConflict(a.evidence) || pageConflict(b.evidence)) return withheld("A page-reported region conflicts with the scanner.");
  if (x.country === y.country && !!x.state !== !!y.state) return withheld("Different state coverage between the scanner region checks.");
  if (pointName(x) === pointName(y)) return { axis: "time" as const, x, y, reason: null };
  if (x.country !== "US" && y.country !== "US") return withheld("A regional comparison needs at least one US study.");
  if (Date.parse(b.evidence.startedAt) - Date.parse(a.evidence.startedAt) > 86_400_000) {
    return withheld("The regional comparison window exceeds 24 hours.");
  }
  return { axis: "region" as const, x, y, reason: null };
}

function pairReason(a: Metric, b: Metric, first?: ExitPoint, second?: ExitPoint) {
  if (!repeated(a) || !repeated(b) || a.tested !== b.tested) return "Two complete rounds per study are required.";
  for (const [i, { sample: x }] of a.refs.entries()) {
    const y = b.refs[i].sample;
    if (x.round !== y.round || x.step.path !== y.step.path || x.firstInProfile !== y.firstInProfile ||
        x.visit?.readback !== y.visit?.readback) return "Different order, page or choice evidence.";
    const u = x.visit?.observed.region, v = y.visit?.observed.region;
    if (first && second) {
      if (!!u !== !!v || (u && u !== first.country) || (v && v !== second.country)) {
        return "Page-reported region conflicts with the scanner or has different coverage.";
      }
    } else if (!u || u !== v) return "Page-reported region missing or different.";
    if (x.visit!.incompleteNetwork || y.visit!.incompleteNetwork) return "Network coverage was incomplete.";
    if (routesIncomplete(x.visit!) || routesIncomplete(y.visit!)) return "Route or request field coverage was incomplete.";
  }
  return null;
}
// Two primary rounds per signed study. Never pool different regions or
// substitute a diagnostic visit. Preserve the boundary between studies.
function fourVisits(site: string, a: Sample[], b: Sample[], x: ExitPoint, y: ExitPoint) {
  return (["entry", "related"] as const).flatMap(doc => {
    const rows = (["default", "gpc", "dnt"] as const).flatMap(mode => {
      const primary = (all: Sample[]) => at(all, mode, doc).filter(s => s.round <= 2 && !s.diagnostic);
      const first = primary(a), second = primary(b);
      if (!first.length && !second.length) return [];
      const coverage = (g: Sample[]) => count(g, v => v.incompleteNetwork ? null : true);
      const reason = pairReason(coverage(first), coverage(second), x, y);
      const ordered = [...primaryDomains(site, first), ...primaryDomains(site, second)];
      const complete = !reason && ordered.every(set => set !== null) ? ordered : null;
      const changes = complete ? [0, 1].flatMap(i => {
        const change = domainChange(complete[i], complete[i + 2], "Earlier", "Later");
        return change ? ["Round " + (i + 1) + " · " + change + "."] : [];
      }) : null;
      return [{
        mode, first: first.map(s => s.id), second: second.map(s => s.id),
        reason: reason ?? (complete ? null : "Two complete rounds per study are required."),
        values: complete?.map(set => set.size) ?? null, changes
      }];
    });
    const baseline = rows.find(r => r.mode === "default")?.values;
    return rows.map(r => ({
      ...r, doc,
      spread: r.values ? Math.max(...r.values) - Math.min(...r.values) : null,
      differences: r.mode !== "default" && baseline && r.values ? r.values.map((v, i) => v - baseline[i]) : null
    }));
  });
}

/** The cited export and the local reader name both source slots in each
 * study. A missing value must never shift the order of a paired series. */
export function describeVariation(row: ReturnType<typeof fourVisits>[number]) {
  const page = row.doc === "entry" ? "Homepage" : "Second page";
  const condition = row.mode === "default" ? "Default" : row.mode.toUpperCase();
  const series = (start: number, slots: string[]) => row.values
    ? row.values.slice(start, start + 2).join(", ") + " (" + slots.join(", ") + ")"
    : "withheld";
  return {
    title: page + " · " + condition, first: series(0, row.first), second: series(2, row.second),
    differences: row.mode === "default" ? null :
      row.differences?.map(n => n > 0 ? "+" + n : n).join(", ") ?? "withheld",
    domains: row.changes === null ? [] : row.changes.length ? row.changes :
      [row.values?.some(n => n > 0) ? "The responding domains matched between studies in each round."
        : "Neither study recorded a third-party 2xx response in either round."],
    spread: row.spread, reason: row.reason
  };
}

export function compareStudies(a: Bundle, b: Bundle) {
  const geo = geography(a, b);
  const blocked = comparability(a, b) ?? geo.reason;
  const axis = blocked ? "unknown" : geo.axis;
  const locations = !blocked && geo.x && geo.y ? [pointName(geo.x), pointName(geo.y)] : null;
  const first = samples(a.evidence), second = samples(b.evidence);
  const variation = axis === "time" && geo.x && geo.y
    ? fourVisits(new URL(a.evidence.origin).hostname, first, second, geo.x, geo.y) : [];
  const earlier = outcomes(a, first);
  const paired = outcomes(b, second).flatMap(([question, current], index) => {
    const prior = earlier[index][1];
    if (!prior.planned && !current.planned) return [];
    const reason = blocked ?? pairReason(prior, current, geo.x, geo.y);
    const count = (v: Metric) => ratio(v) + " · " + v.refs.map(r => r.sample.id).join(", ");
    return [{
      question, first: count(prior), second: count(current), reason,
      result: reason ? "Comparison withheld" : axis === "region" ?
        prior.yes === current.yes ? "Same count across regions" : "Different counts across regions" :
        prior.yes === current.yes ? "Same recorded count" : current.yes > prior.yes ? "More matching visits" : "Fewer matching visits"
    }];
  });
  const paths = [...new Set([a, b].flatMap(study => study.evidence.discovery.flatMap(item =>
    item.visit.notice?.identified ? [item.path] : [])))];
  const notices = paths.map(path => {
    const document = (study: Bundle) => {
      const index = study.evidence.discovery.findIndex(n => n.path === path);
      const visit = study.evidence.discovery[index]?.visit;
      if (!visit?.notice?.identified) return null;
      const point = "/evidence/discovery/" + index + "/visit/notice";
      const date = visit.detail?.review?.date;
      const complete = identifiedNotice(study.evidence, visit) && !visit.notice.truncated && !visit.observed.gaps.length;
      return { role: visit.document, notice: visit.notice, point, complete, date: date ? date.label + " " + date.day : null };
    };
    const before = document(a), after = document(b);
    if (blocked || !before?.complete || !after?.complete || before.role !== after.role) return {
      path, result: before && after ? "Document comparison withheld" : "No comparable document",
      earlierDate: before?.date ?? null, laterDate: after?.date ?? null, changes: []
    };
    const kinds = new Set([...before.notice.statements, ...after.notice.statements].map(s => s.kind));
    const changes = [...kinds].map(kind => {
      const i = before.notice.statements.findIndex(s => s.kind === kind);
      const j = after.notice.statements.findIndex(s => s.kind === kind);
      const change = i < 0 ? "later match only" : j < 0 ? "earlier match only" :
        before.notice.statements[i].quote === after.notice.statements[j].quote ? "same quote" : "different quote";
      return { kind, change, earlier: i < 0 ? null : before.point + "/statements/" + i,
        later: j < 0 ? null : after.point + "/statements/" + j };
    });
    return { path, result: before.notice.sha256 === after.notice.sha256 ?
      "Same normalized text" : "Normalized text changed. Check the wording and page layout.",
      earlierDate: before.date, laterDate: after.date, changes };
  });
  return { axis, locations, blocked, paired, notices, variation };
}

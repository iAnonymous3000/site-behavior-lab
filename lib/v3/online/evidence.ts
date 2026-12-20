import { sha256BytesHex } from "../../sha256";
import { parseStrictJson } from "../../strict-json";
import { canonicalJsonV3 } from "../canonical-json";
import { choiceSaved, PAUSE_MS, signalObserved, validateRequestEvidence } from "../journey/evidence";
import { changesChoice, savesSettings, type Step, type Variant } from "../journey/plan";
import { check, distinct, object, text } from "../journey/shape";
import { readbackMatches } from "./consent";
import { allowedLanding, PURPOSES } from "./discovery";
import { FILE_BYTES, VISIT_LIMIT, type Intent } from "./protocol";
import { readRaw, readVisit, type Case, type Visit } from "./record";
import { schedule, usable } from "./schedule";

const mustReadChoice = (mode: Variant, step: Step) =>
  step.role !== "prior" && (savesSettings(mode) || mode === "telemetry-off");

export function verifyVisit(visit: Visit, site: string, mode: Variant, step: Step) {
  const o = visit.observed;
  check(o.role === step.role && o.page === step.page && !o.promises.length);
  distinct(o.gaps);
  validateRequestEvidence(o, site, mode);
  const times = [o.choice, o.save, o.confirmed, o.scroll, o.duration].filter(n => n !== null);
  check(times.every((t, i) => !i || times[i - 1] <= t));
  const action = (step.role === "settings" || step.role === "opt-out") && changesChoice(mode);
  check(o.choice === null || action);
  check(!visit.preferenceControl || visit.control === "radio");
  if (o.choice !== null) {
    check(o.before && (mode === "telemetry-off" ? visit.control === "telemetry" :
      visit.control === "radio" || visit.control === "reject-all"));
    if (visit.control === "radio") check(o.before.analyticsSelected === true);
    if (mode === "preference-off" || mode === "both-off") {
      check(visit.preferenceControl && o.before.preferenceSelected === true);
    }
  }
  check(o.save === null || (o.choice !== null && visit.control === "radio" && savesSettings(mode)));
  check(o.confirmed === null || (visit.readback !== null && o.choice !== null && mode !== "preview" &&
    (visit.control !== "radio" || (o.save !== null && visit.successMessage)) && !choiceSaved(mode, o.before)));
  if (o.confirmed !== null) {
    check((visit.readback === "opt-out") === (mode === "telemetry-off"));
    check(!readbackMatches(mode, o.before, visit.beforeChoice));
    check(visit.readback !== "onetrust" || visit.control === "reject-all");
  }
  if (visit.readback !== null) check(mustReadChoice(mode, step));
  if (visit.successMessage) check(o.choice !== null);
  check(!o.bottom || o.scroll !== null);
  if (o.confirmed !== null && o.scroll !== null) check(o.scroll - o.confirmed >= PAUSE_MS || o.gaps.includes("timing"));
  const mustPersist = mustReadChoice(mode, step);
  if (!o.gaps.length) {
    check(o.status === 200 && o.before && o.after && o.bottom && o.scroll !== null);
    check(o.scroll >= PAUSE_MS - 100 && o.duration - o.scroll >= 2000);
    check(o.choice === null || o.choice >= PAUSE_MS - 100);
    check(o.save === null || (o.choice !== null && o.save - o.choice >= 1700));
    check(o.requests.filter(r => r.kind === "document").length === 1);
    check(o.requests.find(r => r.kind === "document")?.status === 200 && signalObserved(mode, o));
    if (action) check(o.choice !== null && (mode === "preview" || o.confirmed !== null));
    if (mustPersist) {
      check(visit.readback === visit.afterChoice && readbackMatches(mode, o.after, visit.afterChoice));
      if (!action) check(visit.readback === visit.beforeChoice && readbackMatches(mode, o.before, visit.beforeChoice));
    }
  }
  if (o.matchedLinks !== null) {
    check(o.taggedLinks !== null && o.matchedLinks <= o.taggedLinks);
    check(o.requests.some(r => r.kind === "account-flow" && r.status === 200 && r.delivery === "response"));
  }
  check(o.taggedLinks === null || (o.paymentLinks !== null && o.taggedLinks <= o.paymentLinks));
  if (visit.notice) {
    distinct(visit.notice.topics);
    check(!visit.notice.identified || visit.document === "notice" || visit.document === "web-notice");
    if (visit.notice.mentioned) {
      check(visit.notice.identified && !visit.notice.truncated);
      distinct(visit.notice.mentioned);
    }
    distinct(visit.notice.statements.map(p => p.kind));
    check(!visit.notice.truncated || !visit.notice.statements.length);
  }
  for (const storage of [visit.before, visit.after]) if (storage) {
    check([storage.thirdParty, storage.insecure, storage.persistent].every(n => n <= storage.cookies));
  }
  const fp = visit.fingerprint;
  if (fp) {
    distinct(fp.signals);
    check(fp.readable <= fp.frames && (fp.limited || fp.readable === fp.frames));
  }
  check(visit.externalAttributionLinks === null || (visit.attributionLinks !== null &&
    visit.externalAttributionLinks <= visit.attributionLinks));
  distinct(visit.recipients.map(r => r.site));
  for (const r of visit.recipients) {
    check(r.responses <= r.attempts && (r.responses > 0) === (r.firstResponse !== null));
    check(r.afterDecision === 0 || o.confirmed !== null);
    check((!r.queryEchoes && !r.fragmentEchoes) || mode === "markers");
    check([r.posts, r.scripts, r.afterDecision, r.queryEchoes, r.fragmentEchoes].every(n => n <= r.responses));
  }
  const beacons = new Map(o.requests.filter(r => r.kind === "ga4" || r.kind === "other-beacon")
    .map(row => [row.position, row]));
  for (const b of visit.beacons) {
    const row = beacons.get(b.position);
    check(row && ((b.format === "ga4") === (row.kind === "ga4")));
    check(b.complete || !row.complete);
    distinct(b.categories);
    beacons.delete(b.position);
  }
  check(!beacons.size);
}

export function checkedVisit(input: unknown, site: string, mode: Variant, step: Step) {
  const visit = readVisit(input);
  verifyVisit(visit, site, mode, step);
  return visit;
}

export function readCase(value: unknown) {
  const file = readRaw(value);
  check(allowedLanding(file.intent.origin, file.origin));
  check(new Date(file.startedAt).toISOString() === file.startedAt);
  const host = new URL(file.origin).hostname;
  let last = -1;
  distinct([...file.discovery.map(d => d.path), ...(file.related ? [file.related] : [])]);
  for (const { visit } of file.discovery) {
    const index = PURPOSES.indexOf(visit.document);
    check(index > last && index < PURPOSES.indexOf("related"));
    last = index;
    verifyVisit(visit, host, "default", { page: 1, role: "page" });
  }
  const entry = file.discovery[0].visit;
  check(entry.document === "entry");
  if (!usable(entry)) check(file.discovery.length === 1 && file.stop !== "complete");
  check(file.stop !== "entry-unavailable" || !usable(entry));
  const design = schedule(file);
  check(file.profiles.length <= design.length);
  let total = file.discovery.length;
  for (const [i, profile] of file.profiles.entries()) {
    const trial = design[i];
    check(trial.variant === profile.variant && trial.round === profile.round);
    const partial = i === file.profiles.length - 1 && file.stop !== "complete";
    check(partial ? profile.visits.length <= trial.visits.length : profile.visits.length === trial.visits.length);
    total += profile.visits.length;
    for (const [j, v] of profile.visits.entries()) {
      const step = trial.visits[j];
      check(step.document === v.document && v.notice === null);
      if ((step.role === "reopened" || step.role === "opt-out-reopened" || step.role === "page") &&
        (savesSettings(trial.variant) || trial.variant === "telemetry-off") && !v.observed.gaps.length) {
        const decision = profile.visits.find(s => s.observed.confirmed !== null);
        if (decision) check(v.readback === decision.readback);
      }
      verifyVisit(v, host, trial.variant, step);
    }
  }
  check(total <= VISIT_LIMIT);
  if (file.stop === "complete") check(design.length > 0 && file.profiles.length === design.length);
  return file;
}

export function digest(value: unknown) {
  return sha256BytesHex(new TextEncoder().encode(canonicalJsonV3(value)));
}

export function seal(value: Case) {
  const evidence = readCase(value);
  const file = { evidence, sha256: digest(evidence) };
  check(new TextEncoder().encode(JSON.stringify(file)).length <= FILE_BYTES);
  return file;
}
export type Bundle = ReturnType<typeof seal>;

const envelope = object({ evidence: readCase, sha256: text(/^[a-f0-9]{64}$/) });
/** Bind a live reply to exactly what this tab authorized. A digest by
 * itself can detect damage, never authorship or the truth of a visit. */
export function openBundle(input: string, expected?: Intent): Bundle {
  const file = envelope(parseStrictJson(input, FILE_BYTES));
  check(file.sha256 === digest(file.evidence));
  if (expected) check(canonicalJsonV3(file.evidence.intent) === canonicalJsonV3(expected));
  return file;
}

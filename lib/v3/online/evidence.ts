import { sha256BytesHex } from "../../sha256";
import { partyKey, partyRegistrableDomain } from "../../domain-utils";
import { parseStrictJson } from "../../strict-json";
import { canonicalJsonV3 } from "../canonical-json";
import { choiceSaved, PAUSE_MS, signalObserved, validateRequestEvidence } from "../journey/evidence";
import { changesChoice, savesSettings, type Step, type Variant } from "../journey/plan";
import { check, distinct, object, text } from "../journey/shape";
import { readbackMatches } from "./consent";
import { allowedLanding, localeLanding, PURPOSES } from "./discovery";
import { supporting, validateReview } from "./review";
import { passageOnly, analyticsPurpose, eighthKinds, fourthKinds, newKinds, subjectMatches } from "./notice";
import { FILE_BYTES, hasReview, LEGACY_VERSION, hasNoticeScope, hasPassageTests, hasParameterReview, hasContextRequests, hasNetworkAccounting, hasPartialFields, hasLocation, repeats, requiresUS, visitCeiling, VISIT_LIMIT, type Intent } from "./protocol";
import { directRefusal, embeddedRefusal, partialBeaconFields, readRaw, readVisit, type Case, type Visit } from "./record";
import { schedule, usable } from "./schedule";
import { checkClaim, readReceipt, verifySignature, type SignedReceipt } from "./signature";

const mustReadChoice = (mode: Variant, step: Step) =>
  step.role !== "prior" && (savesSettings(mode) || mode === "telemetry-off");

function verifyDetail(visit: Visit) {
  const d = visit.detail;
  if (!d) return;
  const o = visit.observed;
  check((d.confirmedMode !== null) === (o.confirmed !== null));
  check(d.choiceSecure === null || !!o.after &&
    (visit.afterChoice === "onetrust" || o.after.analytics !== null || o.after.preference !== null));
  check(d.optOutSecure === null || o.after?.optOut != null);
  check(!d.disclosures || visit.notice);
  distinct(d.clauses.map(c => c.kind));
  check(d.clauses.length === (visit.notice?.statements.length ?? 0));
  for (const clause of d.clauses) {
    check(visit.notice?.statements.some(s => s.kind === clause.kind));
    check(clause.location !== "disclosure" || d.disclosures > 0);
  }
  const fp = visit.fingerprint;
  distinct(d.frames.map(f => f.index));
  check(d.frames.length <= (fp?.readable ?? 0));
  const observed = new Set(d.frames.flatMap(frame => {
    check(fp && frame.index <= fp.frames && frame.signals.length && (!frame.site || partyRegistrableDomain(frame.site) === frame.site));
    return distinct(frame.signals);
  }));
  check(observed.size === (fp?.signals.length ?? 0) && (!fp || fp.signals.every(kind => observed.has(kind))));
  const requests = new Map(o.requests.map(r => [r.position, r]));
  const scripts = new Map<number, string>();
  const sources = new Map<number, string>();
  let last = 0;
  for (const item of d.initiators) {
    check(item.request > last && item.request <= o.requestsSeen && item.script <= o.requestsSeen);
    last = item.request;
    check(partyRegistrableDomain(item.site) === item.site && partyRegistrableDomain(item.target) === item.target);
    check(!scripts.has(item.script) || scripts.get(item.script) === item.site);
    scripts.set(item.script, item.site);
    const row = requests.get(item.request);
    if (row) check(row.owner === "page" && row.kind !== "document" && row.method === item.method &&
      row.delivery === "response" && row.status === item.status && item.target === partyKey(row.destination));
    if (item.source !== null) {
      check(item.source < item.request && (!sources.has(item.source) || sources.get(item.source) === item.site));
      const source = requests.get(item.source);
      if (source) check(source.owner === "page" && source.kind !== "document" && source.delivery === "response" &&
        source.status !== null && source.status >= 200 && source.status < 300 && partyKey(source.destination) === item.site);
      sources.set(item.source, item.site);
    }
  }
}

export function verifyVisit(visit: Visit, site: string, mode: Variant, step: Step, version?: Intent["version"]) {
  const o = visit.observed;
  check(o.role === step.role && o.page === step.page && !o.promises.length);
  distinct(o.gaps);
  const review = visit.detail?.review;
  check(!!review?.parameters === (hasParameterReview(version) && !!review?.additionalLinks));
  if (visit.detail?.review?.additionalLinks) check(hasNoticeScope(version));
  if (visit.detail?.review?.incompleteRoutes !== undefined) check(hasNetworkAccounting(version));
  if (visit.detail?.scrollMoved !== undefined) check(hasNetworkAccounting(version) && o.scroll !== null);
  const format = hasContextRequests(version) ? "online-context" : hasNetworkAccounting(version) ? "online" : "legacy";
  if (!hasContextRequests(version)) check(!visit.detail?.review?.flows.some(f => f.via?.owner === "unattributed"));
  validateRequestEvidence(o, site, mode, hasPartialFields(version) ? row => partialBeaconFields(visit, row) : undefined, format);
  verifyDetail(visit);
  validateReview(visit);
  for (const [source, state] of [[visit.beforeChoice, o.before], [visit.afterChoice, o.after]] as const) {
    if (source === "cookieyes" || source === "complianz") {
      check(visit.detail?.review?.contexts !== undefined && state && state.analytics !== null && state.preference === null);
    }
  }
  if (visit.readback === "cookieyes" || visit.readback === "complianz") check(visit.detail?.review?.contexts !== undefined);
  if (mode === "markers") check(!visit.detail?.review?.flows.some(f => f.pageMatch));
  const times = [o.choice, o.save, o.confirmed, o.scroll, o.duration].filter(n => n !== null);
  check(times.every((t, i) => !i || times[i - 1] <= t));
  const action = (step.role === "settings" || step.role === "opt-out") && changesChoice(mode);
  check(o.choice === null || action);
  if (embeddedRefusal(visit.control) || visit.control === "embedded-unsupported") {
    check(hasContextRequests(version) && !!visit.detail?.review);
  }
  check(!visit.preferenceControl || visit.control === "radio");
  if (o.choice !== null) {
    check(o.before && (mode === "telemetry-off" ? visit.control === "telemetry" :
      visit.control === "radio" || directRefusal(visit.control)));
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
    check(visit.readback !== "onetrust" || directRefusal(visit.control));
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
    check(!visit.notice.identified || visit.document === "notice" || visit.document === "web-notice" ||
      visit.detail?.review && (supporting(visit.document) || visit.document === "settings"));
    if (!visit.detail?.review) check(!visit.notice.statements.some(s => newKinds.includes(s.kind)));
    if (visit.detail?.review?.contexts === undefined) check(!visit.notice.statements.some(s => fourthKinds.includes(s.kind)));
    if (visit.notice.mentioned) {
      check(visit.notice.identified && !visit.notice.truncated);
      distinct(visit.notice.mentioned);
    }
    if (!hasContextRequests(version)) check(!visit.notice.statements.some(s => eighthKinds.includes(s.kind)));
    const { withheld, scope } = visit.notice;
    if (!hasPassageTests(version)) {
      check(!visit.notice.statements.some(passageOnly) && !withheld?.some(w => passageOnly(w.statement)));
    }
    if (scope) check(hasNoticeScope(version) && !visit.notice.statements.length && withheld !== undefined);
    if (!hasNoticeScope(version)) {
      check(!visit.notice.statements.some(s => analyticsPurpose.test(s.quote)) &&
        !withheld?.some(w => analyticsPurpose.test(w.statement.quote)));
    }
    distinct([...visit.notice.statements.map(p => p.kind), ...(withheld ?? []).map(h => h.statement.kind)]);
    if (withheld) {
      check(hasContextRequests(version) && visit.notice.identified && !visit.notice.truncated && (!!withheld.length || !!scope));
      const blocks = new Map(visit.detail?.review?.names.map(h => [h.block, h.sha256]));
      if (scope) {
        check(!blocks.has(scope.block) || blocks.get(scope.block) === scope.sha256);
        blocks.set(scope.block, scope.sha256);
      }
      for (const item of withheld) {
        check(subjectMatches(item.statement.quote, partyKey(site)));
        check(hasNoticeScope(version) || item.reason === "competing" || Math.abs(item.passage.block - item.context.block) <= 2);
        for (const { block, sha256 } of [item.passage, item.context]) {
          check(!blocks.has(block) || blocks.get(block) === sha256);
          blocks.set(block, sha256);
        }
      }
    }
    check(visit.notice.statements.every(s => subjectMatches(s.quote, partyKey(site))));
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
    if (hasPartialFields(version) && b.format === "clarity-collect") check(!b.complete && row.destination === "clarity.ms");
    distinct(b.categories);
    beacons.delete(b.position);
  }
  check(!beacons.size);
}

export function checkedVisit(input: unknown, site: string, mode: Variant, step: Step, version?: Intent["version"]) {
  const visit = readVisit(input);
  verifyVisit(visit, site, mode, step, version);
  return visit;
}

export function readCase(value: unknown) {
  return verifyCase(readRaw(value));
}

/** For closed study shapes only. Issuance and portable evidence must
 * enforce the same cross-visit rules, including the adaptive schedule. */
export function verifyCase(file: Case) {
  check(allowedLanding(file.intent.origin, file.origin));
  check(new Date(file.startedAt).toISOString() === file.startedAt);
  const host = new URL(file.origin).hostname;
  let last = -1;
  distinct([...file.discovery.map(d => d.path), ...(file.related ? [file.related] : [])]);
  const detailed = file.intent.version !== LEGACY_VERSION;
  const reviewed = hasReview(file.intent.version);
  const extended = hasLocation(file.intent.version);
  const located = extended && file.stop !== "interrupted";
  check(!!file.location === located);
  if (located && requiresUS(file.intent)) check(file.location?.placement === "US" && file.location.before?.country === "US");
  check(file.discovery.length <= (reviewed ? repeats(file.intent) ? 6 : 7 : 5));
  for (const [i, { path, visit }] of file.discovery.entries()) {
    check(!!visit.detail === detailed && !!visit.detail?.review === reviewed);
    check((visit.detail?.review?.contexts !== undefined) === extended);
    check(!visit.detail?.review?.flows.some(f => f.pageMatch));
    const parent = visit.detail?.review?.linkedFrom;
    if (visit.document === "vendors" || visit.document === "cookie-notice") {
      check(reviewed && parent && parent <= i && file.origin.startsWith("https://"));
      const source = file.discovery[parent - 1].visit;
      check(usable(source) && source.notice?.identified && source.detail?.review?.links.includes(visit.document));
    } else check(!parent);
    if (visit.detail?.routedFrom) {
      check(file.origin.startsWith("https://") && visit.document !== "entry" &&
        visit.observed.gaps.includes("redirect") && localeLanding(visit.detail.routedFrom, path));
    }
    const index = PURPOSES.indexOf(visit.document);
    check(index > last && index < PURPOSES.indexOf("related"));
    last = index;
    verifyVisit(visit, host, "default", { page: 1, role: "page" }, file.intent.version);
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
    const { visits } = profile;
    check(trial.variant === profile.variant && trial.round === profile.round);
    const partial = i === file.profiles.length - 1 && file.stop !== "complete";
    check(partial ? visits.length <= trial.visits.length : visits.length === trial.visits.length);
    total += visits.length;
    for (const [j, v] of visits.entries()) {
      const step = trial.visits[j];
      check(step.document === v.document && v.notice === null && !v.detail?.routedFrom && !!v.detail === detailed &&
        !!v.detail?.review === reviewed && !v.detail?.review?.linkedFrom);
      if ((step.role === "reopened" || step.role === "opt-out-reopened" || step.role === "page") &&
        (savesSettings(trial.variant) || trial.variant === "telemetry-off") && !v.observed.gaps.length) {
        const decision = visits.find(s => s.observed.confirmed !== null);
        if (decision) check(v.readback === decision.readback);
      }
      check((v.detail?.review?.contexts !== undefined) === extended);
      if (v.observed.choice !== null && hasContextRequests(file.intent.version)) {
        const original = file.discovery.find(d => d.path === step.path);
        check(original && original.visit.control === v.control);
      }
      verifyVisit(v, host, trial.variant, step, file.intent.version);
    }
  }
  check(total <= (reviewed ? visitCeiling(file.intent.choices, file.intent.markers) : VISIT_LIMIT));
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
export type Bundle = ReturnType<typeof seal> & { receipt?: SignedReceipt };

const fields = { evidence: readCase, sha256: text(/^[a-f0-9]{64}$/) };
const envelope = object(fields);
const signed = object({ ...fields, receipt: readReceipt });
function checkFile(file: Bundle, expected?: Intent) {
  check(file.sha256 === digest(file.evidence));
  if (expected) check(canonicalJsonV3(file.evidence.intent) === canonicalJsonV3(expected));
  return file;
}
/** JSON files may carry one UTF-8 byte order mark. It is part of the
 * original file and byte budget, never part of the signed JSON value. */
export function parseEvidenceFile(raw: string, max: number) {
  return raw.startsWith("\ufeff") ? parseStrictJson(raw.slice(1), max - 3) : parseStrictJson(raw, max);
}

/** Bind a live reply to exactly what this tab authorized. A digest by
 * itself can detect damage, never authorship or the truth of a visit. */
export function openBundle(input: string, expected?: Intent): Bundle {
  // The synchronous reader may never bypass signature verification.
  return checkFile(envelope(parseEvidenceFile(input, FILE_BYTES)), expected);
}

export async function verifyReceipt(file: Bundle) {
  if (file.receipt) {
    checkClaim(file, file.receipt.claim);
    await verifySignature(file.receipt);
  }
  return file;
}

export async function openDownload(input: string, expected?: Intent) {
  const data = parseEvidenceFile(input, FILE_BYTES);
  const read = data && typeof data === "object" && Object.hasOwn(data, "receipt") ? signed : envelope;
  return verifyReceipt(checkFile(read(data), expected));
}

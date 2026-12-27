/** A private, portable record. The log links the original bytes and every
 * subsequent annotation. A locally computed chain needs an independently
 * preserved checkpoint to detect a complete rewrite. It never signs notes. */
import { EvidenceFileError } from "./file-feedback";
import { readClientFileArrayBuffer } from "../../client-file-policy";
import { analyze } from "../online/analysis";
import { claimChecks, decisions, type Claim, type Decision, type ScopeReview } from "../online/claim-check";
import { normalizeNotice } from "../online/notice";
import { bytesHash, checkCopy, safePlain, snapshotReview, snapshotText, SNAPSHOTS, SNAPSHOT_LIMIT } from "./snapshot";
import { check, list, number, object, oneOf, optional, text } from "../journey/shape";
import { digest, openDownload, parseEvidenceFile, type Bundle } from "../online/evidence";
import { FILE_BYTES } from "../online/protocol";
import { keyFingerprint } from "../online/signature";
import { reviewerBrief, reviewerBriefV1 } from "./retest";

export { bytesHash } from "./snapshot";

export const CASE_FORMAT = "sbl-case/1";
export const PRESERVED_CASE = "sbl-case/2";
export const REVIEWED_CASE = "sbl-case/3";
export const isCaseFormat = (value: unknown) => value === CASE_FORMAT || value === PRESERVED_CASE || value === REVIEWED_CASE;
export const INTERPRETATION = "sbl-interpretation/1";
export const MAX_STUDIES = 3;
const ORIGINAL_LIMIT = MAX_STUDIES * 2 * FILE_BYTES + 512 * 1024;
export const CASE_LIMIT = ORIGINAL_LIMIT + 3 * 1024 ** 2;
const MAX_LOG = 100;
export const NOTE_LIMIT = 1200;
const hash = text(/^[0-9a-f]{64}$/);
const dateTime = (x: unknown) => {
  check(typeof x === "string" && x.length === 24 && new Date(x).toISOString() === x);
  return x;
};
const plain = (x: unknown) => {
  check(typeof x === "string" && x.length <= NOTE_LIMIT && x.trim() === x && safePlain(x));
  return x;
};
const source = (x: unknown) => {
  check(typeof x === "string" && x.length > 0 && x.length <= FILE_BYTES && !/[\ud800-\udfff]/u.test(x));
  return x;
};
const role = oneOf("investigator", "reviewer", "custodian");
const common = {
  step: number(1, MAX_LOG), previous: optional(hash), at: dateTime, study: hash, actor: role
};
const annotation = object({
  ...common, action: oneOf("original", "note", "passage", "reply", "correction", "transfer", "timestamp", "key", "reminder", "brief"),
  note: plain, reference: optional(hash), sha256: hash
});
const snapshot = object({
  ...common, action: oneOf("snapshot"), document: number(1, 7), note: snapshotText, reference: hash, sha256: hash
});
const handover = object({
  ...common, action: oneOf("handover"), from: role, note: plain, reference: hash, sha256: hash
});
const review = object({
  ...common, action: oneOf("review"), passage: text(/^(?:statement|scope)-D[1-7]\.[UW]?[1-9]\d?$/),
  document: number(1, 7), decision: oneOf(...decisions), snapshot: optional(number(1, MAX_LOG)),
  note: oneOf(""), reference: hash, sha256: hash
});
export const manualTests = ["title", "location", "refusal", "consent", "lifetime", "dnt", "gpc", "container", "records"] as const;
const selection = object({
  ...common, action: oneOf("selection"), snapshot: number(1, MAX_LOG),
  start: number(0, SNAPSHOT_LIMIT - 1), end: number(1, SNAPSHOT_LIMIT),
  test: oneOf(...manualTests), days: optional(number(1, 999)), note: oneOf(""), reference: hash, sha256: hash
});
export type Selection = ReturnType<typeof selection>;
type Review = ReturnType<typeof review>;
function record(value: unknown) {
  check(!!value && typeof value === "object" && Object.hasOwn(value, "action") && "action" in value);
  if (value.action === "review") return review(value);
  if (value.action === "selection") return selection(value);
  if (value.action === "snapshot") return snapshot(value);
  if (value.action === "handover") return handover(value);
  return annotation(value);
}
type Entry = ReturnType<typeof record>;
export type Actor = Entry["actor"];
export type Activity = Exclude<ReturnType<typeof annotation>["action"], "original" | "brief">;
const fields = object({
  schema: oneOf(CASE_FORMAT, PRESERVED_CASE, REVIEWED_CASE), interpretation: oneOf(INTERPRETATION),
  originals: list(source, MAX_STUDIES, 1), log: list(record, MAX_LOG, 1), checkpoint: hash
});
type CaseFile = ReturnType<typeof fields>;
export type Original = { raw: string; sha256: string; bundle: Bundle };
export type Casebook = { studies: Original[]; log: Entry[]; checkpoint: string };
const utf8 = new TextEncoder();

export async function readPrivateFile(file: Pick<File, "size" | "arrayBuffer">, signal: AbortSignal, maxBytes: number) {
  const data = await readClientFileArrayBuffer(file, { label: "Private evidence", maxBytes, signal });
  check(data.byteLength === file.size);
  return new TextDecoder("utf-8", { ignoreBOM: true, fatal: true }).decode(data);
}
async function original(raw: string): Promise<Original> {
  source(raw);
  const bundle = await openDownload(raw);
  return { raw, sha256: bytesHash(raw), bundle };
}

// An existing chain upgrades only on the first new record type. A pin
// held before that entry must still match the exact version 1 prefix.
const edition = (log: Entry[], entries = log.length) =>
  log.some((e, i) => i < entries && (e.action === "review" || e.action === "selection")) ? REVIEWED_CASE :
  log.some((e, i) => i < entries && (e.action === "snapshot" || e.action === "handover")) ? PRESERVED_CASE : CASE_FORMAT;
const checkpoint = (log: Entry[], entries = log.length) => digest({
  schema: edition(log, entries), interpretation: INTERPRETATION, entries, latest: log[entries - 1].sha256
});

// Only call on a successfully reopened or locally built log. Each entry
// commits to its predecessor. An older pin covers that prefix alone.
export function pinnedEntries(book: Casebook, pin: string) {
  if (pin === book.checkpoint) return book.log.length;
  if (!/^[a-f0-9]{64}$/.test(pin)) return 0;
  for (let count = book.log.length - 1; count; count--) {
    if (checkpoint(book.log, count) === pin) return count;
  }
  return 0;
}

function related(studies: Original[], next: Original) {
  check(studies.length < MAX_STUDIES);
  if (!studies.length) return;
  const a = studies.at(-1)!.bundle.evidence;
  const b = next.bundle.evidence;
  check(a.origin === b.origin && a.startedAt < b.startedAt);
  check(!studies.some(s => s.bundle.evidence.intent.requestId === b.intent.requestId || s.bundle.sha256 === next.bundle.sha256));
}
// Resolve a selection against the full, matched document in the same
// original. Positions are UTF-16 offsets in the visible normalized copy.
function matched(log: Entry[], study: Original, step: number) {
  const row = log[step - 1];
  check(row?.action === "snapshot" && row.study === study.sha256 &&
    snapshotReview(study.bundle, row.document, row.note).match === "normalized");
  return row;
}

export function selectionText(book: Casebook, index: number, row: Selection) {
  const snap = matched(book.log, book.studies[index], row.snapshot);
  check(row.study === snap.study && row.snapshot < row.step);
  const text = normalizeNotice(snap.note).slice(row.start, row.end);
  check(row.end - row.start === text.length && bytesHash(text) === row.reference);
  return text;
}

type ReadingCache = { claims: Map<string, Claim[]>; verified: Map<number, string[]> };
function validateReview(e: Review, study: Original, log: Entry[], cache: ReadingCache) {
  const { bundle } = study;
  const claims = cache.claims.get(study.sha256) ?? claimChecks(bundle, analyze(bundle));
  cache.claims.set(study.sha256, claims);
  const item = claims.find(c => c.id === e.passage);
  check(item && e.actor === "investigator" && item.document.id === "D" + e.document &&
    item.document.normalizedSha256 === e.reference);
  if (e.decision !== "applies") return check(e.snapshot === null);
  check(e.snapshot !== null && !item.exceptions.length && item.test !== "scope");
  const snap = matched(log, study, e.snapshot);
  check(snap.document === e.document && !log.some(l => l.action === "snapshot" &&
    l.study === study.sha256 && l.document === snap.document && l.step > snap.step));
  const ids = cache.verified.get(snap.step) ?? checkCopy(bundle, snap.document, snap.note,
    claims.filter(c => c.document.id === item.document.id)).verified;
  cache.verified.set(snap.step, ids);
  check(ids.includes(item.id));
}

function validateEntry(e: Entry, study: Original, log: Entry[], copies = new Map<string, string[]>(),
  cache: ReadingCache = { claims: new Map(), verified: new Map() }) {
  check(e.study === study.sha256);
  switch (e.action) {
    case "review":
      validateReview(e, study, log, cache);
      break;
    case "selection": {
      check(e.actor === "investigator" && (e.test === "lifetime") === (e.days !== null));
      const text = normalizeNotice(matched(log, study, e.snapshot).note);
      const selected = text.slice(e.start, e.end);
      check(e.end <= text.length && selected.trim() && safePlain(selected) && bytesHash(selected) === e.reference);
      break;
    }
    case "snapshot":
      check(e.reference === bytesHash(e.note) && log.filter(row => row.action === "snapshot").length < SNAPSHOTS);
      snapshotReview(study.bundle, e.document, e.note);
      break;
    case "handover":
      check(e.from !== e.actor && e.note && e.reference === checkpoint(log));
      break;
    case "original":
      check(!e.note && e.reference === study.bundle.sha256);
      break;
    case "brief":
      if (!copies.has(study.sha256)) {
        const hashes = [bytesHash(reviewerBrief(study.bundle))];
        if (/^sbl-online\/[1-6]$/.test(study.bundle.evidence.intent.version)) {
          hashes.push(bytesHash(reviewerBriefV1(study.bundle)));
        }
        copies.set(study.sha256, hashes);
      }
      check(!e.note && e.reference && copies.get(study.sha256)?.includes(e.reference));
      break;
    case "key":
      check(study.bundle.receipt && e.reference === keyFingerprint(study.bundle.receipt.proof.publicKey) && !e.note);
      break;
    case "reminder":
      check(!e.reference && /^\d{4}-\d\d-\d\d$/.test(e.note) && new Date(e.note).toISOString().slice(0, 10) === e.note);
      break;
    case "timestamp":
      check(e.reference && e.note);
      break;
    default:
      check(!e.reference && e.note);
  }
}

function append(studies: Original[], log: Entry[], study: Original, actor: Actor, action: Entry["action"],
  note: string, reference: string | null, extra?: { document: number } | { from: Actor } |
    Pick<Review, "passage" | "decision" | "document" | "snapshot"> | SelectionInput): Casebook {
  const item = {
    step: log.length + 1, previous: log.at(-1)?.sha256 ?? null, at: new Date().toISOString(),
    study: study.sha256, actor, action, note, reference, ...extra
  };
  const entry = record({ ...item, sha256: digest(item) });
  validateEntry(entry, study, log);
  const updated = [...log, entry];
  return { studies, log: updated, checkpoint: checkpoint(updated) };
}

export async function addStudy(book: Casebook | null, raw: string): Promise<Casebook> {
  const study = await original(raw);
  const previous = book?.studies ?? [];
  related(previous, study);
  return append([...previous, study], book?.log ?? [], study, "investigator", "original", "", study.bundle.sha256);
}

export function annotate(book: Casebook, index: number, actor: Actor, action: Activity, note: string, reference: string | null = null) {
  const study = book.studies[index];
  check(study && !["original", "brief"].includes(action));
  return append(book.studies, book.log, study, actor, action, note.trim(), reference);
}

export function preserveNotice(book: Casebook, index: number, actor: Actor, document: number, raw: string) {
  return append(book.studies, book.log, book.studies[index], actor, "snapshot", raw, bytesHash(snapshotText(raw)), { document });
}

export function reviewPassage(book: Casebook, index: number, item: Claim, decision: Decision) {
  const study = book.studies[index];
  check(study && study.bundle.sha256 === item.evidenceSha256);
  const document = Number(item.document.id.slice(1));
  const latest = book.log.findLast(e => e.study === study.sha256 && e.action === "snapshot" && e.document === document);
  return append(book.studies, book.log, study, "investigator", "review", "", item.document.normalizedSha256, {
    passage: item.id, decision, document, snapshot: decision === "applies" ? latest?.step ?? null : null
  });
}

// A later copy requires a fresh decision. An objection stays in force
// until explicitly superseded, including after a transfer or a retest.
export function studyReviews(book: Casebook, index: number): ScopeReview[] {
  const study = book.studies[index];
  return book.log.flatMap(e => {
    if (e.action !== "review" || e.study !== study.sha256) return [];
    const superseded = e.decision === "applies" && book.log.some(l => l.action === "snapshot" &&
      l.study === study.sha256 && l.document === e.document && l.step > e.step);
    return [{ id: e.passage, evidence: study.bundle.sha256, document: e.reference,
      decision: e.decision, superseded }];
  });
}

type SelectionInput = Pick<Selection, "snapshot" | "start" | "end" | "test" | "days">;
export function selectPassage(book: Casebook, index: number, input: SelectionInput) {
  const study = book.studies[index], snap = matched(book.log, study, input.snapshot);
  const text = normalizeNotice(snap.note).slice(input.start, input.end);
  return append(book.studies, book.log, study, "investigator", "selection", "", bytesHash(text), input);
}

export function acceptTransfer(book: Casebook, index: number, sender: Actor, recipient: Actor, pin: string, note: string) {
  return append(book.studies, book.log, book.studies[index], recipient, "handover", note.trim(), pin, { from: sender });
}

// Only fixed labels and counts enter this derivative. Keep its binding
// private so the exported brief contains no digest or original lookup ID.
export function makeBrief(book: Casebook, index: number) {
  const study = book.studies[index];
  const body = reviewerBrief(study.bundle);
  const updated = append(book.studies, book.log, study, "investigator", "brief", "", bytesHash(body));
  return { updated, body };
}

export function encodeCase(book: Casebook) {
  const data: CaseFile = { schema: edition(book.log), interpretation: INTERPRETATION,
    originals: book.studies.map(s => s.raw), log: book.log, checkpoint: book.checkpoint };
  const raw = JSON.stringify(data);
  check(utf8.encode(raw).length <= CASE_LIMIT);
  return raw;
}

export async function openCase(raw: string, signal?: AbortSignal): Promise<Casebook> {
  signal?.throwIfAborted();
  const data = parseEvidenceFile(raw, CASE_LIMIT);
  if (data && typeof data === "object" && !("schema" in data) && "evidence" in data && "sha256" in data) {
    throw new EvidenceFileError("online");
  }
  const file = fields(data);
  check(file.schema === edition(file.log) && (file.schema !== CASE_FORMAT || utf8.encode(raw).length <= ORIGINAL_LIMIT));
  const studies: Original[] = [];
  const log: Entry[] = [];
  const copies = new Map<string, string[]>();
  const readings: ReadingCache = { claims: new Map(), verified: new Map() };
  for (const entry of file.log) {
    signal?.throwIfAborted();
    const { sha256, ...item } = entry;
    check(item.step === log.length + 1 && item.previous === (log.at(-1)?.sha256 ?? null) && digest(item) === sha256);
    if (entry.action === "original") {
      const next = await original(file.originals[studies.length]);
      signal?.throwIfAborted();
      related(studies, next);
      check(entry.study === next.sha256);
      studies.push(next);
    }
    const study = studies.find(s => s.sha256 === entry.study);
    check(study);
    validateEntry(entry, study, log, copies, readings);
    log.push(entry);
  }
  check(studies.length === file.originals.length && checkpoint(log) === file.checkpoint);
  return { studies, log, checkpoint: file.checkpoint };
}

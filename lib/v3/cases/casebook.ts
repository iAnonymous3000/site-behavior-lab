/** A private, portable record. The log links the original bytes and every
 * subsequent annotation. A locally computed chain needs an independently
 * preserved checkpoint to detect a complete rewrite. It never signs notes. */
import { readClientFileArrayBuffer } from "../../client-file-policy";
import { sha256BytesHex } from "../../sha256";
import { parseStrictJson } from "../../strict-json";
import { check, list, number, object, oneOf, optional, text } from "../journey/shape";
import { digest, openDownload, type Bundle } from "../online/evidence";
import { FILE_BYTES } from "../online/protocol";
import { keyFingerprint } from "../online/signature";
import { reviewerBrief } from "./retest";

export const CASE_FORMAT = "sbl-case/1";
export const INTERPRETATION = "sbl-interpretation/1";
export const MAX_STUDIES = 3;
export const CASE_LIMIT = MAX_STUDIES * 2 * FILE_BYTES + 512 * 1024;
const MAX_LOG = 100;
const hash = text(/^[0-9a-f]{64}$/);
const dateTime = (x: unknown) => {
  check(typeof x === "string" && x.length === 24 && new Date(x).toISOString() === x);
  return x;
};
const plain = (x: unknown) => {
  check(typeof x === "string" && x.length <= 1200 && x.trim() === x &&
    !/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff\ud800-\udfff]/u.test(x));
  return x;
};
const source = (x: unknown) => {
  check(typeof x === "string" && x.length > 0 && x.length <= FILE_BYTES && !/[\ud800-\udfff]/u.test(x));
  return x;
};
const record = object({
  step: number(1, MAX_LOG), previous: optional(hash), at: dateTime, study: hash,
  actor: oneOf("investigator", "reviewer", "custodian"),
  action: oneOf("original", "note", "passage", "reply", "correction", "transfer", "timestamp", "key", "reminder", "brief"),
  note: plain, reference: optional(hash), sha256: hash
});
type Entry = ReturnType<typeof record>;
export type Actor = Entry["actor"];
export type Activity = Exclude<Entry["action"], "original" | "brief">;
const fields = object({
  schema: oneOf(CASE_FORMAT), interpretation: oneOf(INTERPRETATION),
  originals: list(source, MAX_STUDIES, 1), log: list(record, MAX_LOG, 1), checkpoint: hash
});
type CaseFile = ReturnType<typeof fields>;
export type Original = { raw: string; sha256: string; bundle: Bundle };
export type Casebook = { studies: Original[]; log: Entry[]; checkpoint: string };
const utf8 = new TextEncoder();
export const bytesHash = (raw: string) => sha256BytesHex(utf8.encode(raw));

export async function readPrivateFile(file: Pick<File, "size" | "arrayBuffer">, signal: AbortSignal, maxBytes: number) {
  const data = await readClientFileArrayBuffer(file, { label: "Private evidence", maxBytes, signal });
  check(data.byteLength === file.size);
  return new TextDecoder("utf-8", { ignoreBOM: true, fatal: true }).decode(data);
}
async function original(raw: string): Promise<Original> {
  source(raw);
  check(utf8.encode(raw).length <= FILE_BYTES);
  // Keep a leading BOM in the original and its byte digest, if present.
  const bundle = await openDownload(raw.startsWith("\ufeff") ? raw.slice(1) : raw);
  return { raw, sha256: bytesHash(raw), bundle };
}

const checkpoint = (log: Entry[], entries = log.length) => digest({
  schema: CASE_FORMAT, interpretation: INTERPRETATION, entries, latest: log[entries - 1].sha256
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
function validateEntry(e: Entry, study: Original, copies = new Map<string, string>()) {
  check(e.study === study.sha256);
  switch (e.action) {
    case "original":
      check(!e.note && e.reference === study.bundle.sha256);
      break;
    case "brief":
      if (!copies.has(study.sha256)) copies.set(study.sha256, bytesHash(reviewerBrief(study.bundle)));
      check(!e.note && e.reference === copies.get(study.sha256));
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
  note: string, reference: string | null): Casebook {
  const item = {
    step: log.length + 1, previous: log.at(-1)?.sha256 ?? null, at: new Date().toISOString(),
    study: study.sha256, actor, action, note, reference
  };
  const entry = record({ ...item, sha256: digest(item) });
  validateEntry(entry, study);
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

// Only fixed labels and counts enter this derivative. Keep its binding
// private so the exported brief contains no digest or original lookup ID.
export function makeBrief(book: Casebook, index: number) {
  const study = book.studies[index];
  const body = reviewerBrief(study.bundle);
  const updated = append(book.studies, book.log, study, "investigator", "brief", "", bytesHash(body));
  return { updated, body };
}

export function encodeCase(book: Casebook) {
  const data: CaseFile = { schema: CASE_FORMAT, interpretation: INTERPRETATION,
    originals: book.studies.map(s => s.raw), log: book.log, checkpoint: book.checkpoint };
  const raw = JSON.stringify(data);
  check(utf8.encode(raw).length <= CASE_LIMIT);
  return raw;
}

export async function openCase(raw: string, signal?: AbortSignal): Promise<Casebook> {
  signal?.throwIfAborted();
  const file = fields(parseStrictJson(raw, CASE_LIMIT));
  const studies: Original[] = [];
  const log: Entry[] = [];
  const copies = new Map<string, string>();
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
    validateEntry(entry, study, copies);
    log.push(entry);
  }
  check(studies.length === file.originals.length && checkpoint(log) === file.checkpoint);
  return { studies, log, checkpoint: file.checkpoint };
}

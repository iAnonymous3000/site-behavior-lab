// Offline, read-only recovery of a closed case's deletion journal. This
// returns only enough information to reconcile that journal. A case with
// missing evidence must never become an OpenCase or authorize ordinary writes.
import { isDerivedActor, type OwnerActor } from "./actor";
import { hasExactly, parseCanonical, sha256Hex } from "./canonical-json";
import { GENESIS_HEAD, isCaseId, isDigest, MAX_HEAD_CHARS, readEvidence, readPurgeHistory, type LogStores } from "./case-log";
import { foldEntry, type CaseState } from "./case-store";
import type { PurgeManifest } from "./purge";

const refuse = (reason: string) => ({ ok: false, reason } as const);

function sortedDigests(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((path, i) => isDigest(path) && (i === 0 || value[i - 1] < path));
}

/** Shape and disjointness only. The caller must authenticate the bytes independently. */
export function parsePurgeReceipt(caseId: string, receipt: Uint8Array) {
  const saved = parseCanonical(receipt);
  if (!saved || typeof saved !== "object" || !("caseId" in saved) ||
      !hasExactly(saved, ["caseId", "manifestHead", "kept", "named", "orphans"]) ||
      !isDigest(saved.manifestHead) || saved.manifestHead === GENESIS_HEAD ||
      !sortedDigests(saved.kept) || !sortedDigests(saved.named) || !sortedDigests(saved.orphans)) return refuse("bad-receipt");
  if (!isCaseId(caseId) || saved.caseId !== caseId) return refuse("wrong-case");
  const { manifestHead, kept, named, orphans } = saved;
  const all = [...kept, ...named, ...orphans];
  if (new Set(all).size !== all.length) return refuse("bad-receipt");
  return { ok: true, manifestHead, kept, named, orphans } as const;
}

export type PurgeCheckpoint = Readonly<{ head: string; manifest: PurgeManifest }>;

/**
 * Assumes a single writer, a complete case-scoped listing, and a trusted
 * receipt digest saved outside the store before deletion. The log cannot
 * identify uploads that never acquired a row. Only that receipt can.
 */
export async function recoverPurgeInventory(
  stores: LogStores, caseId: string, owner: OwnerActor, atMs: number,
  receipt: Uint8Array, anchor: string, listing: Iterable<string>
) {
  if (!isDerivedActor(owner) || owner.kind !== "owner") return refuse("owner-only");
  if (!Number.isSafeInteger(atMs) || atMs < owner.iat * 1000 || atMs >= owner.exp * 1000) return refuse("owner-time");
  const bytes = new Uint8Array(receipt);
  if (await sha256Hex(bytes) !== anchor) return refuse("receipt-changed");
  const inventory = parsePurgeReceipt(caseId, bytes);
  if (!inventory.ok) return inventory;
  const { kept, named, orphans, manifestHead } = inventory;

  const history = await readPurgeHistory(stores, caseId, manifestHead);
  if (!history.ok) return refuse(history.refusal);
  let state: CaseState | null = null;
  for (const { entry } of history.entries) {
    const applied = foldEntry(state, entry);
    if (!applied.ok) return refuse(applied.refusal);
    state = applied.state;
    if (entry.seq >= history.manifestSeq) {
      const actor = entry.actor;
      if (actor.kind !== "owner" || actor.iss !== owner.iss || actor.sub !== owner.sub ||
          actor.email !== owner.email || actor.iat * 1000 > entry.atMs) return refuse("owner-mismatch");
    }
  }
  if (!state || !state.machine.purge || state.machine.closedBy === null) return refuse("case-open");
  if (atMs < history.entries[history.entries.length - 1].entry.atMs) return refuse("time-went-backward");

  // Every logged digest must be accounted for by the fold, even when its
  // bytes are missing. A receipt cannot reclassify a retained object.
  const manifest = state.machine.purge;
  const retained = new Set(state.keptObjects);
  if (kept.length !== retained.size || kept.some((path) => !retained.has(path)) ||
      named.length !== manifest.length || named.some((path, i) => path !== manifest[i].path)) return refuse("inventory-mismatch");

  const all = new Set([...kept, ...named, ...orphans]);
  const listed = new Set<string>();
  for (const path of listing) {
    if (!all.has(path) || listed.has(path)) return refuse("unknown-object");
    listed.add(path);
  }
  // Read even addresses omitted from the listing. A previously confirmed
  // deletion is no substitute for a new read on recovery.
  for (const path of all) {
    const read = await readEvidence(stores, path);
    if (read.ok !== listed.has(path) || (!read.ok && read.refusal !== "evidence-missing")) return refuse("verification-failed");
    if (!read.ok && retained.has(path)) return refuse("retained-object-missing");
  }
  // A confirmed deletion followed by a reappearance violates the single
  // writer assumption. Preserve those bytes for investigation.
  if (manifest.some(({ path, state }) => state === "absent" && listed.has(path))) return refuse("object-reappeared");
  if (await stores.head.read(MAX_HEAD_CHARS) !== history.head) return refuse("head-changed");
  return { ok: true, checkpoint: { head: history.head, manifest }, kept, named, orphans } as const;
}

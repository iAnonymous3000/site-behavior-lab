// Offline rehearsal only. Each fixture owns fresh copies of its maps. There
// is no adapter for an existing store, filesystem path, bucket or request.
import { isDerivedActor, type Actor } from "../core/actor";
import { canonicalBytes } from "../core/canonical-json";
import { isDigest, putEvidence, readEvidence } from "../core/case-log";
import { openCase, runCommand } from "../core/case-store";
import { rehearsePurge } from "./purge-rehearsal";
import { parsePurgeReceipt, type PurgeCheckpoint } from "../core/purge-recovery";
import { sha256OfBytes } from "./log-fixture";
import { memoryStores } from "./memory-log-store";
import { POLICY } from "./token-fixture";

// A listing alone can establish which objects are there. Log continuity
// and the retention tier require the separate recovery fold.
export function inspectPurgeInventory(caseId: string, receipt: Uint8Array, anchor: string, objects: ReadonlyMap<string, Uint8Array>) {
  const refuse = (reason: string) => ({ ok: false, reason } as const);
  if (sha256OfBytes(receipt) !== anchor) return refuse("receipt-changed");
  const saved = parsePurgeReceipt(caseId, receipt);
  if (!saved.ok) return saved;
  const targets = [...saved.orphans, ...saved.named];
  const known = new Set([...saved.kept, ...targets]);
  for (const [path, bytes] of objects) {
    if (!known.has(path)) return refuse("unknown-object");
    if (sha256OfBytes(bytes) !== path) return refuse("object-changed");
  }
  if (saved.kept.some((path) => !objects.has(path))) return refuse("retained-object-missing");
  return { ok: true, remaining: targets.filter((path) => objects.has(path)), absent: targets.filter((path) => !objects.has(path)) } as const;
}

export type PurgeSnapshot = Readonly<{
  receipt: Uint8Array;
  head: string | null;
  entries: ReadonlyMap<string, Uint8Array>;
  objects: ReadonlyMap<string, Uint8Array>;
}>;

export function disposablePurgeCase(caseId: string, restart?: { snapshot: PurgeSnapshot; anchor: string }) {
  const stores = Object.freeze(memoryStores());
  const objects = stores.evidence.objects;
  const uploads = new Set<string>();
  let checkpoint: PurgeCheckpoint | undefined;
  let receipt: Uint8Array<ArrayBuffer> | null = null;
  let anchor = "";
  if (restart) {
    const { snapshot } = restart;
    receipt = new Uint8Array(snapshot.receipt);
    anchor = restart.anchor;
    stores.head.value = snapshot.head;
    for (const [path, bytes] of snapshot.entries) stores.entries.objects.set(path, new Uint8Array(bytes));
    for (const [path, bytes] of snapshot.objects) objects.set(path, new Uint8Array(bytes));
  }

  // Reserve the digest before the fixture writes the object. Even a lost
  // acknowledgement leaves a record. Never adopt an unexplained object.
  async function upload(bytes: Uint8Array) {
    if (receipt) throw new Error("inventory sealed");
    const digest = sha256OfBytes(bytes);
    if (!objects.has(digest)) uploads.add(digest);
    return putEvidence(stores, bytes);
  }

  const held = (reason: string) => ({ ok: false, tier: "RAW_HELD", reason } as const);

  async function purge(actor: Actor, atMs: number) {
    if (!isDerivedActor(actor) || actor.kind !== "owner" || actor.iss !== POLICY.issuer ||
        actor.sub !== POLICY.ownerSubject || actor.email !== POLICY.ownerEmail) return held("owner-only");
    if (!Number.isSafeInteger(atMs) || atMs < actor.iat * 1000 || atMs >= actor.exp * 1000) return held("owner-time");

    if (!receipt) {
      const opened = await openCase(stores, caseId);
      if (!opened.ok) return held(opened.refusal);
      const { state, head } = opened.case;
      if (!state || state.machine.closedBy === null) return held("case-open");
      if (state.machine.purge) return held("unrecognized-manifest");
      if (stores.head.value !== head) return held("head-changed");

      const kept = new Set(state.keptObjects);
      const named = new Set([...state.controlObjects, ...state.record.rows.flatMap(({ digest }) => digest ? [digest] : [])]);
      for (const path of kept) named.delete(path);
      const orphans = [...uploads].filter((path) => !named.has(path) && !kept.has(path)).sort();
      const paths = [...named].sort();
      for (const path of objects.keys()) {
        if (!isDigest(path) || !(kept.has(path) || named.has(path) || uploads.has(path))) return held("unexplained-object");
        if (!(await readEvidence(stores, path)).ok) return held("verification-failed");
      }
      if ([...kept].some((path) => !objects.has(path))) return held("retained-object-missing");
      const event = { type: "purge-manifest-recorded", data: { paths } };
      const result = await runCommand(stores, opened.case, { actor, event, now: () => atMs });
      if (!result.ok) return held(result.refusal);
      receipt = canonicalBytes({ caseId, manifestHead: result.case.head, kept: [...kept].sort(), named: paths, orphans });
      if (!receipt) return held("missing-inventory");
      anchor = sha256OfBytes(receipt);
    }

    return rehearsePurge({
      stores,
      list: async () => [...objects.keys()],
      remove: async (path) => { objects.delete(path); },
      observe: (current) => { checkpoint = current; }
    }, caseId, actor, atMs, receipt, anchor);
  }

  return { stores, upload, purge, checkpoint: () => structuredClone(checkpoint), receipt: () => receipt?.slice() };
}

// Offline rehearsal only. Each fixture owns a new evidence map. There is no
// adapter for an existing store, filesystem path, bucket or request.
//
// A closed, quiescent case and a single writer are assumptions here. A retry
// keeps the same isolate's frozen, registered case. openCase still requires
// every historical digest and cannot reconstruct it after a real deletion.
import { isDerivedActor, type Actor } from "../core/actor";
import { canonicalBytes, hasExactly, parseCanonical } from "../core/canonical-json";
import { GENESIS_HEAD, isCaseId, isDigest, putEvidence, readEvidence, type LogEvent } from "../core/case-log";
import { retentionOf } from "../core/case-machine";
import { openCase, runCommand, type OpenCase } from "../core/case-store";
import { sha256OfBytes } from "./log-fixture";
import { memoryStores } from "./memory-log-store";
import { POLICY } from "./token-fixture";

function sortedDigests(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((path, i) => isDigest(path) && (i === 0 || value[i - 1] < path));
}

// Read only a complete copy of one fixture's evidence namespace after an
// interruption. The anchor must come from outside that copy. The manifest
// head identifies the inventory point. No log continuity or tier is inferred.
export function inspectPurgeInventory(caseId: string, receipt: Uint8Array, anchor: string, objects: ReadonlyMap<string, Uint8Array>) {
  const refuse = (reason: string) => ({ ok: false, reason } as const);
  if (sha256OfBytes(receipt) !== anchor) return refuse("receipt-changed");
  const saved = parseCanonical(receipt);
  if (!saved || typeof saved !== "object" || !("caseId" in saved) ||
      !hasExactly(saved, ["caseId", "manifestHead", "kept", "named", "orphans"]) ||
      !isDigest(saved.manifestHead) || saved.manifestHead === GENESIS_HEAD ||
      !sortedDigests(saved.kept) || !sortedDigests(saved.named) || !sortedDigests(saved.orphans)) return refuse("bad-receipt");
  if (!isCaseId(caseId) || saved.caseId !== caseId) return refuse("wrong-case");
  const targets = [...saved.orphans, ...saved.named];
  const known = new Set([...saved.kept, ...targets]);
  if (known.size !== saved.kept.length + targets.length) return refuse("bad-receipt");
  for (const [path, bytes] of objects) {
    if (!known.has(path)) return refuse("unknown-object");
    if (sha256OfBytes(bytes) !== path) return refuse("object-changed");
  }
  if (saved.kept.some((path) => !objects.has(path))) return refuse("retained-object-missing");
  return { ok: true, remaining: targets.filter((path) => objects.has(path)), absent: targets.filter((path) => !objects.has(path)) } as const;
}

export function disposablePurgeCase(caseId: string) {
  const stores = Object.freeze(memoryStores());
  const objects = stores.evidence.objects;
  const uploads = new Set<string>();
  let checkpoint: OpenCase | undefined;
  let receipt: Uint8Array<ArrayBuffer> | null = null;
  let recordedAt = 0;

  // Reserve the digest before the fixture writes the object. Even a lost
  // acknowledgement leaves a record. Never adopt an unexplained object.
  async function upload(bytes: Uint8Array) {
    if (checkpoint) throw new Error("inventory sealed");
    const digest = sha256OfBytes(bytes);
    if (!objects.has(digest)) uploads.add(digest);
    return putEvidence(stores, bytes);
  }

  const held = (reason: string) => ({ ok: false, tier: "RAW_HELD", reason } as const);

  async function purge(actor: Actor, atMs: number) {
    if (!isDerivedActor(actor) || actor.kind !== "owner" || actor.iss !== POLICY.issuer ||
        actor.sub !== POLICY.ownerSubject || actor.email !== POLICY.ownerEmail) return held("owner-only");
    if (!Number.isSafeInteger(atMs) || atMs < actor.iat * 1000 || atMs >= actor.exp * 1000) return held("owner-time");
    if (atMs < recordedAt) return held("time-went-backward");

    let current: OpenCase;
    if (checkpoint) {
      current = checkpoint;
    } else {
      const opened = await openCase(stores, caseId);
      if (!opened.ok) return held(opened.refusal);
      current = opened.case;
      if (current.state?.machine.purge) return held("unrecognized-manifest");
    }
    const state = current.state;
    if (!state || state.machine.closedBy === null) return held("case-open");
    if (stores.head.value !== current.head) return held("head-changed");

    // The fold must accept exactly the log's raw set. A separate inventory
    // covers only known fixture uploads that never acquired a row. The
    // owner's retained objects take precedence in both sets.
    const kept = new Set(state.keptObjects);
    const named = new Set([...state.controlObjects, ...state.record.rows.flatMap(({ digest }) => digest ? [digest] : [])]);
    for (const path of kept) named.delete(path);
    const orphans = [...uploads].filter((path) => !named.has(path) && !kept.has(path)).sort();
    const paths = [...named].sort();
    const targets = [...orphans, ...paths];
    const expected = new Set([...kept, ...targets]);
    for (const path of objects.keys()) {
      if (!isDigest(path) || !expected.has(path)) return held("unexplained-object");
      if (!(await readEvidence(stores, path)).ok) return held("verification-failed");
    }
    if ([...kept].some((path) => !objects.has(path))) return held("retained-object-missing");

    const record = async (event: LogEvent) => {
      const result = await runCommand(stores, current, { actor, event, now: () => atMs });
      if (!result.ok) return held(result.refusal);
      current = result.case;
      checkpoint = current;
      recordedAt = atMs;
      return null;
    };
    if (!checkpoint) {
      const error = await record({ type: "purge-manifest-recorded", data: { paths } });
      if (error) return error;
      receipt = canonicalBytes({ caseId, manifestHead: current.head, kept: [...kept].sort(), named: paths, orphans });
    }
    if (!receipt) return held("missing-inventory");

    // Finish the upload-only inventory first. A deletion result alone says
    // nothing about absence. Check the listing and the object read on every
    // attempt, including retries after deletion but before acknowledgement.
    for (const path of targets) {
      if (stores.head.value !== current.head) return held("head-changed");
      if (objects.has(path)) objects.delete(path);
      const read = await readEvidence(stores, path);
      const present = objects.has(path);
      if (read.ok !== present || (!read.ok && read.refusal !== "evidence-missing")) return held("verification-failed");
      const entry = current.state?.machine.purge?.find((item) => item.path === path);
      if (entry && entry.state !== (present ? "remains" : "absent")) {
        const error = await record({ type: present ? "purge-path-remains" : "purge-path-absent", data: { path } });
        if (error) return error;
      }
      if (present) return held("object-remains");
    }

    for (const path of kept) if (!(await readEvidence(stores, path)).ok) return held("retained-object-missing");
    if (objects.size !== kept.size || [...objects.keys()].some((path) => !kept.has(path)) ||
        stores.head.value !== current.head || !current.state || retentionOf(current.state.machine) !== "SUMMARY_ONLY") {
      return held("verification-failed");
    }
    return { ok: true, tier: "SUMMARY_ONLY", named: paths, orphans, kept: [...kept].sort() } as const;
  }

  return { stores, upload, purge, checkpoint: () => checkpoint, receipt: () => receipt?.slice() };
}

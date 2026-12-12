// Test-only reconciliation, shared by the disposable maps and local workerd.
// No production code supplies these capabilities. Only an authenticated
// inventory can provide a deletion target.
import type { OwnerActor } from "../core/actor";
import { appendCommand, MAX_HEAD_CHARS, readEvidence, type LogStores } from "../core/case-log";
import { purgeStep, retentionTier } from "../core/purge";
import { recoverPurgeInventory, type PurgeCheckpoint } from "../core/purge-recovery";

export const PURGE_CASE = "f3".repeat(16);

type TestStorage = Readonly<{
  stores: LogStores;
  list(): Promise<string[]>;
  remove(path: string): Promise<void>;
  observe?(checkpoint: PurgeCheckpoint): void;
}>;

export async function rehearsePurge(
  { stores, list, remove, observe }: TestStorage, caseId: string, actor: OwnerActor,
  atMs: number, receipt: Uint8Array, anchor: string
) {
  const held = (reason: string) => ({ ok: false, tier: "RAW_HELD", reason } as const);
  const initial = await list();
  const recovered = await recoverPurgeInventory(stores, caseId, actor, atMs, receipt, anchor, initial);
  if (!recovered.ok) return held(recovered.reason);
  let checkpoint = recovered.checkpoint;
  observe?.(checkpoint);
  const { kept, named, orphans } = recovered;
  for (const path of [...orphans, ...named]) {
    if (await stores.head.read(MAX_HEAD_CHARS) !== checkpoint.head) return held("head-changed");
    if (initial.includes(path)) await remove(path);
    const read = await readEvidence(stores, path);
    const present = (await list()).includes(path);
    if (read.ok !== present || (!read.ok && read.refusal !== "evidence-missing")) return held("verification-failed");
    const entry = checkpoint.manifest.find((item) => item.path === path);
    if (entry && entry.state !== (present ? "remains" : "absent")) {
      // The recovery cursor cannot authorize ordinary case writes. Its
      // only mutation records a verified result for a named digest.
      const type = present ? "purge-path-remains" : "purge-path-absent";
      const next = purgeStep(true, checkpoint.manifest, { type, path });
      if (!next.ok) return held(next.refusal);
      const result = await appendCommand(stores, {
        caseId, actor, events: [{ type, data: { path } }], evidence: [], expectedHead: checkpoint.head, now: () => atMs
      });
      if (!result.ok) return held(result.refusal);
      checkpoint = { head: result.digest, manifest: next.manifest };
      observe?.(checkpoint);
    }
    if (present) return held("object-remains");
  }

  // A fresh fold must see the same head and every retained byte. A
  // successful delete or a saved absent status cannot prove either.
  const remaining = await list();
  const final = await recoverPurgeInventory(stores, caseId, actor, atMs, receipt, anchor, remaining);
  if (!final.ok) return held(final.reason);
  if (remaining.length !== kept.length || final.checkpoint.head !== checkpoint.head ||
      retentionTier(final.checkpoint.manifest) !== "SUMMARY_ONLY") return held("verification-failed");
  return { ok: true, tier: "SUMMARY_ONLY", named, orphans, kept } as const;
}

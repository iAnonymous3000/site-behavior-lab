import type { CDPSession, Frame } from "playwright";
import type { CdpReadSourceV3 } from "./cdp-read";
import { waitForScanOperationV3 } from "./wait-for-operation";

export type StorageFrame = { frame: Frame; url: string; opaque?: boolean };
export type InventoryScope = { storageKey: string } | { securityOrigin: string };

/** The protocol omits fragments in Page.Frame.url. Keep query and path
 * inside this in-memory join, never in the inventory or failure reason. */
function documentUrl(url: string): string {
  return url.split("#", 1)[0];
}

async function readKey(session: CDPSession, frameId: string, signal: AbortSignal) {
  try {
    return (await waitForScanOperationV3(session.send("Storage.getStorageKey", { frameId }), signal)).storageKey;
  } catch {
    signal.throwIfAborted();
    return (await waitForScanOperationV3(session.send("Storage.getStorageKeyForFrame", { frameId }), signal)).storageKey;
  }
}

const detach = (session: CDPSession) => session.detach().catch(() => {});

/** Each Chromium target exposes its own tree of in-process frames. Resolve
 * every observed document on its owning session, then read each distinct
 * storage key once. The serialized key never leaves the collector. */
export async function readStoragePartitionsV3(
  source: CdpReadSourceV3,
  frames: readonly StorageFrame[],
  signal: AbortSignal,
  read: (session: CDPSession, origin: string, scope: InventoryScope) => Promise<void>,
  onOpaque?: () => void
): Promise<number> {
  const main = source.cdp;
  if (!main) return frames.length;
  const remaining = new Map<string, number>();
  const visited = new Set<string>();
  const partitions = new Set<string>();
  const opaque = new Map<string, number>();
  for (const { frame, url, opaque: reported } of frames) {
    const doc = documentUrl(url);
    remaining.set(doc, (remaining.get(doc) ?? 0) + 1);
    if (reported && frame.url() === url && !frame.isDetached?.()) opaque.set(doc, (opaque.get(doc) ?? 0) + 1);
  }
  const seen = (doc: string) => {
    const count = remaining.get(doc) ?? 0;
    if (count <= 1) remaining.delete(doc);
    else remaining.set(doc, count - 1);
  };

  async function collect(session: CDPSession) {
    const { frameTree } = await waitForScanOperationV3(session.send("Page.getFrameTree"), signal);
    if (!frameTree) return;
    const pending = [frameTree];
    while (pending.length && remaining.size) {
      signal.throwIfAborted();
      const { frame, childFrames } = pending.pop()!;
      if (childFrames) pending.push(...childFrames.slice().reverse());
      const doc = documentUrl(frame.url);
      if (visited.has(frame.id) || !remaining.has(doc)) continue;
      const origin = new URL(doc).origin;
      // Match multiplicities, including two embeddings of the same URL
      // with different sandbox policies. A page value alone is insufficient.
      const count = opaque.get(doc) ?? 0;
      if (count && frame.securityOrigin === "://") {
        visited.add(frame.id);
        seen(doc);
        opaque.set(doc, count - 1);
        onOpaque?.();
        continue;
      }
      if (frame.securityOrigin !== origin) continue;
      const key = await readKey(session, frame.id, signal).catch(() => null);
      if (!key || !key.startsWith(origin + "/")) continue;
      visited.add(frame.id);
      seen(doc);
      if (partitions.has(key)) continue;
      partitions.add(key);
      await read(session, origin, { storageKey: key });
    }
  }

  await collect(main).catch(() => {});
  for (const { frame, url } of frames) {
    if (!remaining.size || signal.aborted) break;
    const doc = documentUrl(url);
    if (!remaining.has(doc) || frame.url() !== url || frame.isDetached?.()) continue;
    if (frame === source.page.mainFrame?.() || (typeof frame.parentFrame === "function" && !frame.parentFrame())) {
      // An older session can still address its top-level origin. Never
      // substitute this for an unresolved embedded or opaque partition.
      const origin = new URL(url).origin;
      if (!partitions.has(origin + "/")) {
        partitions.add(origin + "/");
        seen(doc);
        await read(main, origin, { securityOrigin: origin });
      }
      continue;
    }
    let owned: CDPSession | undefined;
    try {
      owned = await waitForScanOperationV3(source.context.newCDPSession(frame), signal, detach);
      if (owned !== main) await collect(owned);
    } catch {
      // A detached target leaves its documents in the missing count below.
    } finally {
      if (owned && owned !== main) void detach(owned);
    }
  }
  return [...remaining.values()].reduce((sum, count) => sum + count, 0);
}

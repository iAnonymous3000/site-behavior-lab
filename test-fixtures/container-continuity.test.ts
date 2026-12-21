// Local workerd fixture only. Two distinct namespaces, no production bindings.
// Exercise the existing singleton services without starting either container.
import worker, { ScannerContainer } from "../cloudflare/container-worker";
import {
  admitEncryptedWatch, createEncryptedWatchAdmission, createEncryptedWatchCredential,
  deleteEncryptedWatch, importEncryptedWatchKeyring
} from "../lib/encrypted-watch-store";
import { ENCRYPTED_WATCH_CAPABILITY_HEADER } from "../lib/encrypted-watch-contract";
import { ScanAdmissionPathHarness } from "./scan-admission-path-runtime.test";
import type { Claim } from "../lib/v3/online/signature";

export class ExistingState extends ScanAdmissionPathHarness {
  async seedWatch() {
    const credential = await createEncryptedWatchCredential();
    const keyring = await importEncryptedWatchKeyring({ current: "A".repeat(43) });
    const createdAt = Date.now();
    const admission = await createEncryptedWatchAdmission(keyring, {
      credential, createdAt, payload: {
        version: 1, target: { url: "https://fixture.example/private" },
        options: { device: "desktop", gpcEnabled: false, reportMode: "r2", comparison: "none" }
      },
      initialRun: { jobId: "20260719-" + "1".repeat(32), reportId: "20260719-" + "2".repeat(32), admittedAt: createdAt }
    });
    this.ctx.storage.transactionSync(() => admitEncryptedWatch(this.ctx.storage.sql, admission));
    return { id: credential.watchId, token: credential.token };
  }
  chargeEncryptedWatchReadRateLimit(input: { clientHash: string }) {
    return ScannerContainer.prototype.chargeEncryptedWatchReadRateLimit.call(this as unknown as ScannerContainer, input);
  }
  findEncryptedWatch(id: string, capabilityHash: ArrayBuffer) {
    return ScannerContainer.prototype.findEncryptedWatch.call(this as unknown as ScannerContainer, id, capabilityHash);
  }
  deleteEncryptedWatch(watchId: string, capabilityHash: ArrayBuffer) {
    // No alarm or scheduler in this test.
    return this.ctx.storage.transactionSync(() => deleteEncryptedWatch(this.ctx.storage.sql, { watchId, capabilityHash }));
  }
}

export class ReplacementState extends ExistingState {}

export default {
  async fetch(request: Request, env: Record<"OLD" | "NEW", DurableObjectNamespace<ExistingState>>, ctx: ExecutionContext) {
    const object = (ns: typeof env.OLD) => ns.get(ns.idFromName("cf-singleton-container"));
    const old = object(env.OLD);
    const claim = await request.json<Claim>();
    const charge = { scope: "public", cost: 3, clientHash: "c".repeat(64), perMinute: 30, perDay: 60 } as const;
    const saved = await old.seedWatch();
    const watch = async (ns: typeof env.OLD, method = "GET") => {
      const req = new Request("https://scanner.invalid/api/watches/" + saved.id, {
        method, headers: { "cf-connecting-ip": "192.0.2.1", [ENCRYPTED_WATCH_CAPABILITY_HEADER]: saved.token }
      });
      const result = await worker.fetch(req, { SCANNER: ns } as unknown as Parameters<typeof worker.fetch>[1], ctx);
      await result.body?.cancel();
      return result.status;
    };
    const state = async (ns: typeof env.OLD) => ({
      key: (await object(ns).investigationPublicKey()).sha256,
      allowed: (await object(ns).investigationQuota(charge, false)).allowed,
      watch: await watch(ns)
    });
    const proof = await old.signInvestigation(claim);
    const charged = (await old.investigationQuota(charge, true)).allowed;
    const original = await state(env.OLD);
    const fresh = await state(env.NEW);
    // A 200 on another namespace can leave the original record intact.
    const wrongDelete = await watch(env.NEW, "DELETE");
    const retained = await state(env.OLD);
    const rightDelete = await watch(env.OLD, "DELETE");
    const rollback = await state(env.OLD);
    return Response.json({ proof, charged, original, fresh, wrongDelete, retained, rightDelete, rollback });
  }
};

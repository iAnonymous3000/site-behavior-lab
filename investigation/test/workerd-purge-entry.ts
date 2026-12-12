// A local fixture with no front route. Only the test's one synthetic case
// can run, using a receipt selected before the simulator starts. Neither
// the receipt digest, the case ID nor any object key comes from a request.
import { AccessKeySet } from "../core/access-token";
import { casePrefix, hostedStores, bucketObjectStore, type HostBucket, type HostStorage } from "../core/case-host-stores";
import { isDigest, MAX_HEAD_CHARS } from "../core/case-log";
import { ownerFromAssertion } from "../core/case-service";
import { workspaceConfigFrom, type WorkspaceEnv } from "../core/workspace-config";
import { PURGE_CASE, rehearsePurge } from "./purge-rehearsal";

const PREFIX = casePrefix(PURGE_CASE, "evidence");

type LocalBucket = HostBucket & {
  list(options: { prefix: string; cursor?: string; limit: number }): Promise<{
    objects: { key: string }[]; truncated: boolean; cursor?: string;
  }>;
  delete(key: string): Promise<void>;
};

type TestEnv = WorkspaceEnv & {
  INVESTIGATION_OBJECTS: LocalBucket;
  TEST_PURGE_ANCHOR: string;
  TEST_PURGE_HEAD?: string;
};

async function listAll(bucket: LocalBucket) {
  const paths: string[] = [];
  let cursor: string | undefined;
  // Two per page forces pagination even for this small fixture.
  for (let page = 0; page < 10; page++) {
    const result = await bucket.list({ prefix: PREFIX, limit: 2, cursor });
    for (const { key } of result.objects) {
      if (!key.startsWith(PREFIX)) throw new Error("unexpected prefix");
      paths.push(key.slice(PREFIX.length));
    }
    if (!result.truncated) return paths;
    if (!result.cursor || result.cursor === cursor) throw new Error("missing next page");
    cursor = result.cursor;
  }
  throw new Error("incomplete listing");
}

export class InvestigationCase {
  constructor(
    private readonly state: { id: { name?: string }; storage: HostStorage },
    private readonly env: TestEnv
  ) {}

  async fetch(request: Request): Promise<Response> {
    const { INVESTIGATION_OBJECTS: bucket, TEST_PURGE_ANCHOR: anchor, TEST_PURGE_HEAD: seed } = this.env;
    const config = workspaceConfigFrom(this.env);
    if (!config || this.state.id.name !== PURGE_CASE || !isDigest(anchor)) return new Response(null, { status: 404 });
    const { assertion } = await request.json() as { assertion?: string };
    const owner = await ownerFromAssertion({
      policy: config.policy, now: Date.now,
      keySetFor: (issuer) => new AccessKeySet(issuer, (url, init) => fetch(url, init), Date.now)
    }, assertion);
    if ("refusal" in owner) return Response.json(owner);

    const stores = hostedStores(this.state.storage, bucket, PURGE_CASE);
    if (seed !== undefined && (!isDigest(seed) || !await stores.head.compareAndSwap(null, seed))) {
      throw new Error("seed must initialize an empty journal");
    }
    const receipt = await bucketObjectStore(bucket, "test-receipts/").read(anchor, 4096);
    if (!(receipt instanceof Uint8Array)) throw new Error("missing receipt");
    const interrupted = new Error("lost response");
    const deleted: string[] = [];
    try {
      const result = await rehearsePurge({
        stores,
        list: () => listAll(bucket),
        remove: async (path) => {
          if (!isDigest(path)) throw new Error("invalid address");
          await bucket.delete(PREFIX + path);
          deleted.push(path);
          // The first instance stops after the orphan and first named
          // object. The status write for that object has not happened yet.
          if (seed !== undefined && deleted.length === 2) throw interrupted;
        }
      }, PURGE_CASE, owner, Date.now(), receipt, anchor);
      return Response.json({ result, deleted, head: await stores.head.read(MAX_HEAD_CHARS) });
    } catch (error) {
      if (error !== interrupted) throw error;
      return Response.json({ interrupted: true, deleted, head: await stores.head.read(MAX_HEAD_CHARS) });
    }
  }
}

export default { fetch: () => new Response(null, { status: 404 }) };
// Required by the local dry-run bundle. The test never reaches this class.
export class InvestigationCaseIndex {
  fetch() { return new Response(null, { status: 404 }); }
}

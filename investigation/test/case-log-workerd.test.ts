import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Log, LogLevel, type Miniflare } from "miniflare";
import { startTestWorker } from "../../test-fixtures/miniflare";
import ts from "@typescript/typescript6";
import { ATTEMPT_ONE, freshDirectory, handEntryText, runnerActorText, sha256OfBytes, sha256OfText, withDirectory } from "./log-fixture";
import { canonicalBytes } from "../core/canonical-json";
import { createLog, putEvidence } from "../core/case-log";
import { casePrefix } from "../core/case-host-stores";
import { actorsFor, CASE_SCRIPT, continueScript, digestOfRaw, logEvent, RAW_OBJECTS } from "./case-fixture";
import { CASES_BINDING, hostWorld, OBJECTS_BINDING } from "./case-host-fixture";
import { memoryStores } from "./memory-log-store";
import { generateSigningKey } from "./token-fixture";
import { ownerActorAt } from "./viewer-fixture";
import { PURGE_CASE } from "./purge-rehearsal";

/**
 * The log on real workerd, where its WebCrypto, TextDecoder and string methods
 * actually run. Node's differ in places, so a pass in the rest of this folder would
 * not show this. The bundle is made by the same tool and compatibility date as the
 * workspace's Worker, from a test entry: nothing here deploys, and no route exists.
 */

const ROOT = process.cwd();
const CONFIG_PATH = "wrangler.investigation.jsonc";
const config = ts.parseConfigFileTextToJson(CONFIG_PATH, readFileSync(path.join(ROOT, CONFIG_PATH), "utf8")).config as { compatibility_date: string };
const ENTRY = "investigation/test/workerd-case-log-entry.ts";

function bundle(outputDirectory: string): string {
  execFileSync(
    process.execPath,
    [path.join(ROOT, "node_modules", "wrangler", "bin", "wrangler.js"), "deploy", ENTRY, "--config", CONFIG_PATH, "--dry-run", "--outdir", outputDirectory],
    // The test's own bound cannot fire while this blocks the event loop. With its banner hidden,
    // wrangler skips the update check its banner runs. It still runs one when a configuration has
    // unexpected fields or it prints a possible-bug error, and that check asks the npm registry only
    // when its one-hour cache in the temp folder is stale.
    { cwd: ROOT, env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true" }, stdio: "pipe", timeout: 120_000 }
  );
  return path.join(outputDirectory, "workerd-case-log-entry.js");
}

test("on real workerd the log gives the digests Node gives, and refuses what Node refuses", { timeout: 180_000 }, async () => {
  const directory = freshDirectory("workerd");
  let miniflare: Miniflare | undefined;
  try {
    const scriptPath = bundle(directory);
    miniflare = startTestWorker({ modules: true, scriptPath, modulesRoot: directory, compatibilityDate: config.compatibility_date, log: new Log(LogLevel.ERROR) });
    const answer = await miniflare.dispatchFetch("https://workspace.invalid/");
    assert.equal(answer.status, 200);
    const evidence = "ec0a5578e135b08703e07aec1bd239a35426697ba0d8c1b4fb451f09a4f6e10a";
    const entry = handEntryText({
      actorText: runnerActorText(ATTEMPT_ONE),
      atMs: 1793534401000,
      eventsText: '[{"data":{"count":2,"nested":{"a":[1,"é"],"z":null}},"type":"capture-recorded"}]',
      evidence: [evidence],
      prev: "0".repeat(64),
      seq: 1
    });
    assert.deepEqual(await answer.json(), {
      canonical: '{"a":"é","b":"\u{1f600}"}',
      lone: true,
      evidence,
      digest: sha256OfText(entry),
      stale: "conflict",
      clean: "opened",
      otherCase: "wrong-case",
      afterEdit: "entry-edited",
      afterChange: "evidence-changed",
      summary: {
        ok: true,
        summary: {
          v: 1,
          attemptId: ATTEMPT_ONE,
          slot: "B1",
          arm: "baseline",
          phase: "usable",
          scripts: [
            { origin: "https://cdn.orchard-lane.example:8443", pathDigest: sha256OfText("/deep/path.js"), textDigest: sha256OfText("first();"), length: 8, ranges: [{ startOffset: 0, endOffset: 8, count: 1 }] },
            { origin: null, pathDigest: sha256OfText("text/javascript,second()"), textDigest: sha256OfText("second();"), length: 9, ranges: [] },
            { origin: null, pathDigest: null, textDigest: sha256OfText("third();"), length: 8, ranges: [] }
          ],
          requestCount: 2,
          requestOrigins: [
            { origin: "http://[::1]:8080", count: 1 },
            { origin: "wss://stream.orchard-lane.example", count: 1 }
          ],
          storageKeyCount: 1,
          consoleMessageCount: 0
        }
      },
      machine: "aa".repeat(32),
      mintedShape: true,
      refusedByActor: "not-planned",
      join: { reading: "position_consistent" }
    });
  } finally {
    await miniflare?.dispose();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("an interrupted purge resumes after workerd restarts with only its local SQLite head, bucket and independent receipt digest", { timeout: 180_000 }, async () => {
  const stores = memoryStores();
  const owner = await ownerActorAt(await generateSigningKey("fixture"), Date.now());
  const kept = ["raw-plan", "raw-fixture", "raw-criterion"].map(digestOfRaw).sort();
  const named = ["raw-b1-coverage", "raw-b1-network"].map(digestOfRaw).sort();
  const orphan = new TextEncoder().encode("a synthetic upload with no row");
  const orphans = [sha256OfBytes(orphan)];
  assert.ok((await createLog(stores)).ok);
  for (const label of ["raw-plan", "raw-fixture", "raw-criterion", "raw-b1-coverage", "raw-b1-network"]) {
    assert.ok((await putEvidence(stores, new TextEncoder().encode(RAW_OBJECTS[label]))).ok);
  }
  assert.ok((await putEvidence(stores, orphan)).ok);
  const end = CASE_SCRIPT.findIndex((command) => command.mark === "b1-done");
  const { last } = await continueScript({
    stores, actorOf: actorsFor(owner), caseId: PURGE_CASE, now: Date.now,
    commands: [
      ...CASE_SCRIPT.slice(0, end + 1), CASE_SCRIPT.at(-1)!,
      { as: "owner", event: logEvent("purge-manifest-recorded", { paths: named }) }
    ]
  });
  const receipt = canonicalBytes({ caseId: PURGE_CASE, manifestHead: last.head, kept, named, orphans })!;
  const anchor = sha256OfBytes(receipt);
  const prefix = casePrefix(PURGE_CASE, "evidence");
  const entries = casePrefix(PURGE_CASE, "entries");
  const neighbor = casePrefix("f4".repeat(16), "evidence") + orphans[0];
  const keys = (paths: string[]) => paths.map((digest) => prefix + digest).sort();

  await withDirectory("workerd-purge", async (persist) => {
    let finalHead: unknown;
    // The second and third instances can only find the journal by the
    // persisted Durable Object head. Neither receives a seed or case state.
    for (const phase of ["interrupt", "resume", "verify"]) {
      const local = await hostWorld("investigation/test/workerd-purge-entry.ts", "workerd-purge-entry.js", {
        persist, bindings: { TEST_PURGE_ANCHOR: anchor, ...(phase === "interrupt" ? { TEST_PURGE_HEAD: last.head } : {}) }
      });
      try {
        const bucket = await local.miniflare.getR2Bucket(OBJECTS_BINDING);
        if (phase === "interrupt") {
          for (const [digest, bytes] of stores.entries.objects) await bucket.put(entries + digest, bytes);
          for (const [digest, bytes] of stores.evidence.objects) await bucket.put(prefix + digest, bytes);
          await bucket.put("test-receipts/" + anchor, receipt);
          await bucket.put(neighbor, orphan);
        }
        const expected = phase === "interrupt" ? [...kept, ...named, ...orphans] : phase === "resume" ? [...kept, named[1]] : kept;
        assert.deepEqual(await local.keys(prefix), keys(expected));
        const before = await local.keys("");
        for (const [name, assertion] of Object.entries(local.refusedTokens)) {
          const response = await local.direct(CASES_BINDING, PURGE_CASE, { assertion });
          assert.deepEqual(response.answer, { ok: false, refusal: "access-refused" }, name);
        }
        assert.deepEqual(await local.keys(""), before);
        const { answer } = await local.direct(CASES_BINDING, PURGE_CASE, { assertion: local.ownerToken });
        if (phase === "interrupt") {
          assert.deepEqual(answer, { interrupted: true, deleted: [orphans[0], named[0]], head: last.head });
          assert.deepEqual(await local.keys(prefix), keys([...kept, named[1]]));
          assert.equal((await local.keys(entries)).length, stores.entries.objects.size);
        } else {
          assert.deepEqual(answer.result, { ok: true, tier: "SUMMARY_ONLY", kept, named, orphans });
          assert.deepEqual(answer.deleted, phase === "resume" ? [named[1]] : []);
          if (phase === "resume") finalHead = answer.head;
          assert.notEqual(answer.head, last.head);
          assert.equal(answer.head, finalHead);
          assert.equal((await local.keys(entries)).length, stores.entries.objects.size + named.length);
          assert.deepEqual(await local.keys(prefix), keys(kept));
          for (const path of [...named, ...orphans]) assert.equal(await bucket.get(prefix + path), null);
          for (const path of kept) {
            const object = await bucket.get(prefix + path);
            assert.ok(object);
            assert.deepEqual(new Uint8Array(await object.arrayBuffer()), stores.evidence.objects.get(path));
          }
        }
        const other = await bucket.get(neighbor);
        assert.ok(other);
        assert.deepEqual(new Uint8Array(await other.arrayBuffer()), orphan);
        assert.deepEqual(local.outbound.refused, []);
      } finally {
        await local.dispose();
      }
    }
  });
});

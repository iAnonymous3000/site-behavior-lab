import { readFileSync } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { ONLINE_VERSION } from "@/lib/v3/online/protocol";
import { siteUrl } from "@/lib/site-url";
import { auditV3Coverage } from "@/lib/v3/measurement-coverage";
import type { controlledPairs } from "../../research/v3-fieldwork/controlled-pairs";

export function publishedCoverage() {
  const read = (file: string) => readFileSync(path.join(process.cwd(), "public", "v3", file));
  return auditV3Coverage(read("manifest.json"), read);
}

// Recorded runs, never a claim that the latest build has repeated them.
function retained<T>(file: string, expected: string) {
  const bytes = readFileSync(path.join(process.cwd(), "research/v3-fieldwork", file));
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (digest !== expected) throw new Error("Controlled comparison file changed");
  const run: T = JSON.parse(bytes.toString("utf8"));
  return { ...run, fileSha256: digest };
}

export function controlledSample() {
  return retained<Awaited<ReturnType<typeof controlledPairs>> & { fixtureSha256: Record<string, string> }>(
    "controlled-pairs-2026-12-26.json", "376103ec664c63bdd6e8ec77b88abf7b7d5f4247d76384e415f08f42ebea63b5"
  );
}

// Keep archived versions independent of the current producer. Study
// contents are only downloaded on request.
export function receiverReplay() {
  const source = "https://github.com/iAnonymous3000/site-behavior-lab/blob/8c81f458b0381ad9a276ab883668aae669d64b9f";
  const file = (id: string, protocol: string, recording: string, expected: string) => {
    const pathname = "/verification/receiver-" + recording + ".json.gz";
    const bytes = readFileSync(path.join(process.cwd(), "public", pathname));
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    if (sha256 !== expected) throw new Error("Controlled receiver archive changed");
    return { id, protocol, date: recording.slice(0, 10), url: siteUrl(pathname), bytes: bytes.length, sha256 };
  };
  return {
    format: "sbl-loopback-replay/1", compression: "gzip", verifier: source + "/scripts/verify-receiver-samples.py",
    producer: ONLINE_VERSION, latestReplay: "sbl-online/9", sourceRevision: "8c28065b3e9f8c362bd20678a20ec0966a81d106",
    archives: [
      file("v7-core", "sbl-online/7", "2026-12-25", "60ba38cf51e79408ed592ae30da7064c38a89531fc12578649a039e1b5eab649"),
      file("v8-core", "sbl-online/8", "2026-12-26", "97a5921f8479812fa0e60f78db62f743ab546b06af42ee0c5da36a2cd7425f64"),
      file("v9-core", "sbl-online/9", "2026-12-26-v9", "3b9773f928f1c7751d7a2628fc52798e7748710401aaa31d69db6d3f074704f5"),
      file("v9-extensions", "sbl-online/9", "2026-12-26-v9-extensions", "fecaf6bcf6321e77e2d328e72ed9804cd9a5cd35cfe567c087860445cc75a64b")
    ]
  };
}

export function onlineSample() {
  return retained<typeof import("../../research/v3-fieldwork/controlled-online-2026-12-26.json")>(
    "controlled-online-2026-12-26.json", "a624f8303b6b53e39ecb6f34a8e0c36213d11cc9543a6659592b4c4b80efe171"
  );
}

export function previousOnlineSample() {
  return retained<typeof import("../../research/v3-fieldwork/controlled-online-2026-12-25.json")>(
    "controlled-online-2026-12-25.json", "f2443399c00d6d13865463daefddf259ea715cf9af1c9f31b90a334ad59eb19e"
  );
}

export function currentReplay() {
  const core = retained<typeof import("../../research/v3-fieldwork/controlled-online-2026-12-26-v9.json")>(
    "controlled-online-2026-12-26-v9.json", "1e4d7c7174adf43da60ded8ce01c4bb08ab2564421b6cbdb7f8201e0ccfaf1eb"
  );
  const extensions = retained<typeof import("../../research/v3-fieldwork/controlled-online-2026-12-26-v9-extensions.json")>(
    "controlled-online-2026-12-26-v9-extensions.json", "e30a91564968631989e5d10228f0a6289cd30d351b03c10ed00c5f6c62e28701"
  );
  const prior = onlineSample();
  return { core, extensions, comparedWith: prior.protocol,
    sameCoreEvaluator: core.evaluatorSha256 === prior.evaluatorSha256,
    sameFixture: core.fixtureSha256 === prior.fixtureSha256 };
}

// Preserve these unsigned, closed-fixture originals separately from
// both the 13-scenario replay and real publications. An agent needs
// only the identities and links until someone chooses a study.
export function policyExamples() {
  const verification = (name: string) => readFileSync(path.join(process.cwd(), "public", "verification", name));
  const hash = (data: Buffer) => createHash("sha256").update(data).digest("hex");
  const index = "policy-examples-v10.json";
  const bytes = verification(index);
  const sha256 = hash(bytes);
  if (sha256 !== "507bd75457980b1ea88107f1ab436ae9b7d620849c1ebb9fe78d4fd298f2967e") throw new Error("Controlled policy examples changed");
  const record: typeof import("../../public/verification/policy-examples-v10.json") = JSON.parse(bytes.toString());
  const examples = record.examples.map(({ id, file, sha256, notice }) => {
    const study = verification(file);
    if (hash(study) !== sha256) throw new Error("Controlled policy study changed");
    return { id, url: siteUrl("/verification/" + file), sha256, bytes: study.length, notice };
  });
  return { scope: record.scope, protocol: record.protocol, sourceRevision: record.sourceRevision,
    counterUrl: siteUrl("/verification/" + index), sha256, examples };
}

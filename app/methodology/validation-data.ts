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
  const source = "https://github.com/iAnonymous3000/site-behavior-lab/blob/4acd82e91cdfb57e19d2df9e09f866b32ec3d0fe";
  const file = (id: string, protocol: string, recording: string, expected: string) => {
    const pathname = "/verification/receiver-" + recording + ".json.gz";
    const bytes = readFileSync(path.join(process.cwd(), "public", pathname));
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    if (sha256 !== expected) throw new Error("Controlled receiver archive changed");
    return { id, protocol, date: recording.slice(0, 10), url: siteUrl(pathname), bytes: bytes.length, sha256 };
  };
  return {
    format: "sbl-loopback-replay/1", compression: "gzip", verifier: source + "/scripts/verify-receiver-samples.py",
    producer: ONLINE_VERSION, latestReplay: "sbl-online/11", sourceRevision: "9e4a10fb15e8822ebe4c62630cd0bf863b6cf01b",
    archives: [
      file("v7-core", "sbl-online/7", "2026-12-25", "60ba38cf51e79408ed592ae30da7064c38a89531fc12578649a039e1b5eab649"),
      file("v8-core", "sbl-online/8", "2026-12-26", "97a5921f8479812fa0e60f78db62f743ab546b06af42ee0c5da36a2cd7425f64"),
      file("v9-core", "sbl-online/9", "2026-12-26-v9", "3b9773f928f1c7751d7a2628fc52798e7748710401aaa31d69db6d3f074704f5"),
      file("v9-extensions", "sbl-online/9", "2026-12-26-v9-extensions", "fecaf6bcf6321e77e2d328e72ed9804cd9a5cd35cfe567c087860445cc75a64b"),
      file("v11-core", "sbl-online/11", "2026-12-27-v11", "a7725c7e51265cd419148a7c97160209e267541f88f325f80e9be285c1c779e3"),
      file("v11-extensions", "sbl-online/11", "2026-12-27-v11-extensions", "cc2ae8e979eb2991bd1795a44a690329d18f46abf5c40ab957ae1e07c06822ad")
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

export function previousReplay() {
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

export function currentReplay() {
  const core = retained<typeof import("../../research/v3-fieldwork/controlled-online-2026-12-27-v11.json")>(
    "controlled-online-2026-12-27-v11.json", "0ed0c9ec7bc080ba56558ebe39327e044b59b9d170909843c7630ca40df34c1a"
  );
  const extensions = retained<typeof import("../../research/v3-fieldwork/controlled-online-2026-12-27-v11-extensions.json")>(
    "controlled-online-2026-12-27-v11-extensions.json", "a796c8d918d7ac840e33bc552a0f9b0803135865c55226253639a0fa6d2126f0"
  );
  const prior = previousReplay().core;
  return { core, extensions, comparedWith: prior.protocol,
    sameCoreEvaluator: core.evaluatorSha256 === prior.evaluatorSha256,
    sameFixture: core.fixtureSha256 === prior.fixtureSha256 };
}

function checkedFile(name: string, expected: string) {
  const bytes = readFileSync(path.join(process.cwd(), "public", "verification", name));
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (sha256 !== expected) throw new Error("Controlled study changed");
  return { bytes, link: { url: siteUrl("/verification/" + name), sha256, bytes: bytes.length } };
}

function noticeStudy({ id, file, sha256, notice }: { id: string; file: string; sha256: string; notice: string }) {
  return { id, ...checkedFile(file, sha256).link, notice };
}

// Preserve these unsigned, closed-fixture originals separately from
// both the 13-scenario replay and real publications. An agent needs
// only the identities and links until someone chooses a study.
export function policyExamples() {
  const { bytes, link } = checkedFile("policy-examples-v10.json", "507bd75457980b1ea88107f1ab436ae9b7d620849c1ebb9fe78d4fd298f2967e");
  const record: typeof import("../../public/verification/policy-examples-v10.json") = JSON.parse(bytes.toString());
  return { scope: record.scope, protocol: record.protocol, sourceRevision: record.sourceRevision,
    counterUrl: link.url, sha256: link.sha256, examples: record.examples.map(noticeStudy) };
}

export function reviewControls() {
  const { bytes, link } = checkedFile("review-controls-v11.json", "67288e1adc8809ed3adfeff7a076ecd2d36f651dbaed3c69d974c96471aa2b2b");
  const record: typeof import("../../public/verification/review-controls-v11.json") = JSON.parse(bytes.toString());
  const { file, sha256, sourceRevision, receiver } = record.parameters;
  return { scope: record.scope, protocol: record.protocol, sourceRevision: record.sourceRevision,
    counterUrl: link.url, sha256: link.sha256, examples: record.examples.map(noticeStudy),
    parameters: { ...checkedFile(file, sha256).link, sourceRevision, visits: receiver.length,
      sent204: receiver.reduce((n, r) => n + r.inputs.sent204, 0),
      sent503: receiver.reduce((n, r) => n + r.inputs.sent503, 0) } };
}

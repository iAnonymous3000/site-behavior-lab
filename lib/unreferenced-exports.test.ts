import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

const root = process.cwd();

const EXPORT_DECLARATION =
  /^export\s+(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\*?|const|let|var|class|enum|type|interface)\s+([A-Za-z_$][\w$]*)/gm;
const IDENTIFIER = /[A-Za-z_$][\w$]*/g;
// Next.js loads these app files by name, so their exports have no importer.
const FRAMEWORK_ENTRY = /^app\/(?:.+\/)?(?:page|layout|route|loading|error|not-found|default|template|opengraph-image|twitter-image|icon|apple-icon|robots|sitemap|manifest)\.[a-z]+$/;
const SOURCE = /\.(?:ts|tsx|mjs|cjs|js)$/;
const MENTIONS = /(?:\.(?:ts|tsx|mjs|cjs|js|yml|yaml|jsonc|md)|^Dockerfile|^package\.json)$/;
const NOT_A_USE = new Set(["CHANGELOG.md", "RELEASE.md", "lib/unreferenced-exports.test.ts"]);

// Dead exports in calibration, release-evidence and formal-verification code
// that this check found on its first run. Deleting them changes what those
// protocols can still verify, so a maintainer decides. Delete an entry when its
// export is deleted; the test below fails on an entry that is no longer dead.
const DEFERRED_FOR_MAINTAINER = new Set([
  "lib/calibration-censoring-analysis.ts: censoringCasesFromStudyV3Rows",
  "lib/detector-calibration-v4.ts: DETECTOR_CALIBRATION_STUDY_V4_SCHEMA_ID",
  "lib/detector-calibration-v4.ts: analyzeDetectorCalibrationStudyV4",
  "lib/detector-calibration.ts: DETECTOR_CALIBRATION_STUDY_SCHEMA_ID",
  "lib/detector-calibration.ts: DETECTOR_CALIBRATION_STUDY_V2_SCHEMA_ID",
  "lib/detector-calibration.ts: DETECTOR_CALIBRATION_STUDY_V3_SCHEMA_ID",
  "lib/fv-worker-model-replay.ts: A_DETACH_LEAVES_THE_HOLD_BOUND_RUNNING",
  "lib/fv-worker-model-replay.ts: underReplayClock",
  "lib/fv-worker-model-replay.ts: aRealTimerSetAndCleared",
  "lib/fv-worker-model-replay.ts: DedicatedReplay",
  "lib/fv-worker-model.ts: realCodeHearsStep",
  "lib/fv-worker-model.ts: wholeOutput",
  "lib/fv-worker-model.ts: inputAutomaton",
  "lib/fv-worker-model.ts: inputSequences",
  "lib/fv-worker-model.ts: countInputSequences",
  "lib/fv-worker-model.ts: inputCover",
  "lib/fv-worker-model.ts: STREAM_WORLD_PREFIX",
  "lib/fv-worker-model.ts: DedicatedWorkerModel",
  "lib/measurement-candidate-binding.ts: MEASUREMENT_AA_PRODUCER_WORKFLOW",
  "lib/measurement-candidate-binding.ts: verifyCalibrationCensoringPolicy",
  "lib/measurement-candidate-binding.ts: measurementCalibrationPolicyDispositionSha256",
  "scripts/archive-deployment-records.mjs: keptRecordProblems",
  "scripts/archive-hosted-evidence.mjs: HOSTED_EVIDENCE_WORKFLOW_TIMEOUT_MINUTES",
  "scripts/calibration-study-lib.mjs: supersededZeroCensoringPolicyObject",
  "scripts/durable-soak-ledger.mjs: DURABLE_SOAK_MAXIMUM_PROJECTED_REST_REQUESTS",
  "scripts/durable-soak-ledger.mjs: DURABLE_SOAK_NON_COLLECTION_RESERVE_MINUTES",
  "scripts/hosted-evidence-provenance-lib.mjs: inspectHostedEvidenceArtifactZip",
  "scripts/hosted-evidence-provenance-lib.mjs: inspectHostedEvidenceJobs",
  "scripts/runner-destruction-evidence-lib.mjs: serializeRunnerDestructionEvidence",
  "scripts/staging-teardown-evidence-lib.mjs: STAGING_TEARDOWN_EVIDENCE_PATH",
  "scripts/tla-worker-hold-lib.mjs: labelCounts",
  "scripts/tla-worker-hold-lib.mjs: smallestSets",

]);

/** Exports whose name appears exactly once in all files: at their own declaration. */
function unreferencedExports(files: ReadonlyMap<string, string>): string[] {
  const mentions = new Map<string, number>();
  for (const [file, text] of files) {
    if (!MENTIONS.test(file) || NOT_A_USE.has(file)) continue;
    for (const [name] of text.matchAll(IDENTIFIER)) mentions.set(name, (mentions.get(name) ?? 0) + 1);
  }
  const orphans: string[] = [];
  for (const [file, text] of files) {
    if (!SOURCE.test(file) || file.endsWith(".d.ts") || FRAMEWORK_ENTRY.test(file)) continue;
    for (const [, name] of text.matchAll(EXPORT_DECLARATION)) {
      if (mentions.get(name) === 1) orphans.push(`${file}: ${name}`);
    }
  }
  return orphans;
}

test("the detector names an export that nothing mentions and spares one that something does", () => {
  const files = new Map([
    ["lib/a.ts", "export function usedHelper() {}\nexport const deadConstant = 1;\nexport type DeadShape = {};\n"],
    ["lib/b.ts", 'import { usedHelper } from "./a";\nusedHelper();\n'],
    ["app/page.tsx", "export default function Page() {}\nexport const dynamic = 'force-static';\n"],
    ["CHANGELOG.md", "deadConstant was added.\n"]
  ]);
  assert.deepEqual(unreferencedExports(files), ["lib/a.ts: deadConstant", "lib/a.ts: DeadShape"]);
});

test("every export is named somewhere besides its own declaration", () => {
  const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 26 })
    .split("\0")
    .filter((file) => file !== "" && (SOURCE.test(file) || MENTIONS.test(file)));
  const files = new Map(tracked.map((file) => [file, readFileSync(path.join(root, file), "utf8")] as const));
  assert.ok(files.has("lib/guards.ts"), "the tracked source files could not be listed");
  const all = unreferencedExports(files);
  const stale = [...DEFERRED_FOR_MAINTAINER].filter((entry) => !all.includes(entry));
  assert.deepEqual(stale, [], `DEFERRED_FOR_MAINTAINER lists exports that are no longer dead; delete these entries:\n${stale.join("\n")}`);
  const orphans = all.filter((entry) => !DEFERRED_FOR_MAINTAINER.has(entry));
  assert.deepEqual(
    orphans,
    [],
    `Nothing in the repo names these exports, so they are dead code that the next change will copy. ` +
      `Delete each one (and what only it used). Exports that tests alone use are not flagged.\n${orphans.join("\n")}`
  );
});

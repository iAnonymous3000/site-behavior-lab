import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

const root = process.cwd();

// investigation/ keeps its own guards: workspace-boundaries.test.ts forbids its core from importing lib.
const SOURCE_ROOTS = ["app", "calibration", "cloudflare", "lib", "research", "scripts", "tools"];
const OWNER = "lib/guards.ts";
const LOCAL_COPY = /^(?:export\s+)?(?:function\s+isRecord\b|const\s+isRecord\s*=)/m;

// Scripts that existed before this check and still define their own isRecord.
// The hosted-evidence and calibration producers pin the source files they
// reach (trustedSourcePaths), so moving a copy onto lib/guards.ts there is a
// change to what a receipt vouches for, which a maintainer decides. Delete an
// entry when its copy is deleted; the test fails on an entry with no copy.
const SCRIPT_COPIES_DEFERRED_FOR_MAINTAINER = new Set([
  "scripts/aa-study-lib.mjs",
  "scripts/aa-study-producer-lib.mjs",
  "scripts/calibration-candidate-set-lib.mjs",
  "scripts/calibration-development-exclusions-lib.mjs",
  "scripts/calibration-label-roster-lib.mjs",
  "scripts/calibration-policy-artifact-lib.mjs",
  "scripts/calibration-policy-assignments.mjs",
  "scripts/calibration-reliability-sweep-lib.mjs",
  "scripts/calibration-reliability-sweep-response-lib.mjs",
  "scripts/calibration-reliability-sweep-run-lib.mjs",
  "scripts/calibration-study-archive-lib.mjs",
  "scripts/calibration-study-lib.mjs",
  "scripts/calibration-v4-ceremony-lib.mjs",
  "scripts/calibration-v4-labels-lib.mjs",
  "scripts/calibration-v4-pilot-carrier-lib.mjs",
  "scripts/container-image-package-inventory-lib.mjs",
  "scripts/container-image-package-reviews-lib.mjs",
  "scripts/controlled-publication-receipt-lib.mjs",
  "scripts/durable-replay-receipt-lib.mjs",
  "scripts/durable-soak-ledger-lib.mjs",
  "scripts/featured-readjudication-lib.mjs",
  "scripts/formal-verification-report-lib.mjs",
  "scripts/formal-verification-report.mjs",
  "scripts/hosted-evidence-provenance-lib.mjs",
  "scripts/measurement-freeze-activation-lib.mjs",
  "scripts/measurement-freeze-artifact-lib.mjs",
  "scripts/operator-evidence-common.mjs",
  "scripts/release-readiness-lib.mjs",
  "scripts/runner-receipt-lib.mjs",
  "scripts/scanner-fidelity-study-lib.mjs",
  "scripts/smoke-deployed-scanner-report.mjs",
  "scripts/third-party-reviews-lib.mjs"
]);

function sourceFiles(directory: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(path.join(root, directory), { withFileTypes: true })) {
    const relative = `${directory}/${entry.name}`;
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules" && !entry.name.startsWith(".")) found.push(...sourceFiles(relative));
    } else if (/\.(?:ts|tsx|mjs)$/.test(entry.name) && !entry.name.endsWith(".d.ts")) {
      found.push(relative);
    }
  }
  return found;
}

test(`no isRecord is defined outside ${OWNER}, apart from the listed script copies`, () => {
  const sources = SOURCE_ROOTS.flatMap((directory) => sourceFiles(directory));
  assert.ok(sources.includes(OWNER), `${OWNER} could not be located`);
  const copies = sources.filter(
    (file) => file !== OWNER && LOCAL_COPY.test(readFileSync(path.join(root, file), "utf8"))
  );

  const stale = [...SCRIPT_COPIES_DEFERRED_FOR_MAINTAINER].filter((file) => !copies.includes(file));
  assert.deepEqual(stale, [], `${stale.join(", ")} no longer define isRecord; delete the entry from SCRIPT_COPIES_DEFERRED_FOR_MAINTAINER.`);

  const added = copies.filter((file) => !SCRIPT_COPIES_DEFERRED_FOR_MAINTAINER.has(file));
  assert.deepEqual(
    added,
    [],
    `${added.join(", ")} define isRecord locally. Delete the copy and import it: ` +
      `import { isRecord } from "<relative path>/lib/guards" (scripts/*.mjs spell it "../lib/guards.ts").`
  );
});

import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";

const root = process.cwd();
const WORKFLOW_DIRECTORY = ".github/workflows";

/**
 * Workflows that were deleted while documents still described them, with the
 * commit that removed each one.
 *
 * Commit 2bffb6d1 deleted twenty-one workflows in one change and 90e4556b
 * deleted one more. A week later the README still said the transparency log
 * was anchored through a weekly proposal, docs/operations.md still said the
 * scanner-fidelity run was daily, docs/v1-release-qualification.md still said
 * two evidence workflows "remain as an operations check", and the live
 * homepage still linked to scan.yml, which answered 404. Nothing failed,
 * because no test read a document for the workflow it names.
 *
 * A name leaves this list only when its workflow file exists again. The third
 * test below fails until that happens, so restoring a workflow forces a second
 * look at every document that says it was removed.
 */
const REMOVED_WORKFLOWS: Readonly<Record<string, string>> = {
  "aa-study.yml": "2bffb6d1",
  "activate-measurement-freeze.yml": "2bffb6d1",
  "anchor-transparency-log.yml": "2bffb6d1",
  "archive-aa-study.yml": "2bffb6d1",
  "archive-deployment-records.yml": "2bffb6d1",
  "archive-hosted-evidence.yml": "2bffb6d1",
  "calibration-label-batch.yml": "2bffb6d1",
  "calibration-label-roster.yml": "2bffb6d1",
  "calibration-study.yml": "2bffb6d1",
  "calibration-v4-pilot-commitment.yml": "2bffb6d1",
  "dependabot-bookkeeping.yml": "2bffb6d1",
  "durable-soak-exercises.yml": "2bffb6d1",
  "durable-soak-monitor.yml": "2bffb6d1",
  "durable-soak-restart.yml": "2bffb6d1",
  "r2-lifecycle-evidence.yml": "2bffb6d1",
  "runner-destruction-evidence.yml": "2bffb6d1",
  "scan-featured.yml": "90e4556b",
  "scan.yml": "2bffb6d1",
  "scanner-fidelity.yml": "2bffb6d1",
  "staging-teardown-evidence.yml": "2bffb6d1",
  "tla-checks.yml": "2bffb6d1",
  "waf-ceiling-evidence.yml": "2bffb6d1"
};

/** A document may keep describing a removed workflow only if it says so. */
const SAYS_REMOVED = /\b(?:removed|deleted|retired|no longer)\b/i;
/** How far from a mention of the name that statement may sit. */
const REMOVAL_WINDOW_CHARACTERS = 320;

function markdownFilesUnder(directory: string): string[] {
  return readdirSync(path.join(root, directory), { withFileTypes: true }).flatMap((entry) => {
    const relative = `${directory}/${entry.name}`;
    if (entry.isDirectory()) return markdownFilesUnder(relative);
    return entry.name.endsWith(".md") ? [relative] : [];
  });
}

/**
 * The documents a reader takes as a description of the project today: the
 * root Markdown files, docs/ and specs/. CHANGELOG.md is history and names
 * removed workflows on purpose. research/ and calibration/ hold
 * preregistrations and receipts, which are frozen records and are never
 * edited to match a later tree.
 */
function publishedDocuments(): string[] {
  const rootDocuments = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md") && entry.name !== "CHANGELOG.md")
    .map((entry) => entry.name);
  return [...rootDocuments, ...markdownFilesUnder("docs"), ...markdownFilesUnder("specs")].sort();
}

function escapeForPattern(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Every `.github/workflows/<file>` a document names, by file name. */
function workflowPathsNamed(document: string): string[] {
  return [...document.matchAll(/\.github\/workflows\/([A-Za-z0-9_.-]+\.ya?ml)/g)].map((match) => match[1]);
}

/**
 * Where a document mentions a removed workflow, with or without its
 * directory. The name must stand alone, so `seed-scan.yml` is not a mention
 * of `scan.yml`.
 */
function mentionsOf(document: string, workflow: string): number[] {
  const pattern = new RegExp(`(?<![A-Za-z0-9_-])${escapeForPattern(workflow)}(?![A-Za-z0-9_-])`, "g");
  return [...document.matchAll(pattern)].map((match) => match.index);
}

function saysItWasRemoved(document: string, workflow: string): boolean {
  return mentionsOf(document, workflow).some((index) =>
    SAYS_REMOVED.test(
      document.slice(Math.max(0, index - REMOVAL_WINDOW_CHARACTERS), index + workflow.length + REMOVAL_WINDOW_CHARACTERS)
    )
  );
}

/** The problems one document has, as sentences a maintainer can act on. */
function problemsIn(file: string, document: string, workflowExists: (name: string) => boolean): string[] {
  const problems: string[] = [];
  for (const workflow of new Set(workflowPathsNamed(document))) {
    if (workflowExists(workflow) || Object.hasOwn(REMOVED_WORKFLOWS, workflow)) continue;
    problems.push(
      `${file} names ${WORKFLOW_DIRECTORY}/${workflow}, which does not exist. Correct the name, or if the workflow was removed, say so in the document and add it to REMOVED_WORKFLOWS.`
    );
  }
  for (const [workflow, commit] of Object.entries(REMOVED_WORKFLOWS)) {
    if (mentionsOf(document, workflow).length === 0 || saysItWasRemoved(document, workflow)) continue;
    problems.push(
      `${file} describes ${workflow} without saying it was removed (commit ${commit}). Say so within ${REMOVAL_WINDOW_CHARACTERS} characters of one mention.`
    );
  }
  return problems;
}

function committedWorkflowExists(name: string): boolean {
  return existsSync(path.join(root, WORKFLOW_DIRECTORY, name));
}

test("no published document names a workflow that does not exist without saying it was removed", () => {
  const documents = publishedDocuments();
  assert.ok(documents.includes("README.md"), "the scan no longer reads README.md");
  assert.ok(documents.includes("docs/operations.md"), "the scan no longer reads docs/operations.md");
  assert.ok(documents.includes("specs/README.md"), "the scan no longer reads specs/README.md");
  assert.ok(documents.length > 60, "the scan found too few documents to be reading docs/");

  const problems = documents.flatMap((file) =>
    problemsIn(file, readFileSync(path.join(root, file), "utf8"), committedWorkflowExists)
  );
  assert.deepEqual(problems, []);
});

test("the documents still name the workflows the guard was written for", () => {
  // If these mentions disappear the first test passes on nothing. Each pair
  // is a document and a removed workflow it must still name and mark.
  const expected: [string, string][] = [
    ["docs/operations.md", "scanner-fidelity.yml"],
    ["docs/verify-a-report.md", "anchor-transparency-log.yml"],
    ["docs/v1-release-qualification.md", "waf-ceiling-evidence.yml"],
    ["specs/README.md", "tla-checks.yml"]
  ];
  for (const [file, workflow] of expected) {
    const document = readFileSync(path.join(root, file), "utf8");
    assert.ok(mentionsOf(document, workflow).length > 0, `${file} no longer names ${workflow}`);
    assert.ok(saysItWasRemoved(document, workflow), `${file} names ${workflow} without saying it was removed`);
  }
});

test("a workflow listed as removed is not in the tree", () => {
  const restored = Object.keys(REMOVED_WORKFLOWS).filter(committedWorkflowExists);
  assert.deepEqual(
    restored,
    [],
    "a workflow listed as removed exists again: drop it from REMOVED_WORKFLOWS and correct each document that says it was removed"
  );
});

test("the guard fires on the sentences that were wrong, and accepts a stated removal", () => {
  const exists = (name: string) => name === "ci.yml";

  // The sentence docs/operations.md carried a week after the workflow was deleted.
  assert.equal(
    problemsIn("fixture.md", "`.github/workflows/scanner-fidelity.yml` runs daily at 04:35 UTC.", exists).length,
    1
  );
  // A bare name is still a claim that the workflow runs.
  assert.equal(problemsIn("fixture.md", "The workflow `tla-checks.yml` runs TLC on every push.", exists).length, 1);
  // A path that never existed is a mistake, not history.
  assert.equal(problemsIn("fixture.md", "See `.github/workflows/does-not-exist.yml`.", exists).length, 1);

  // A stated removal is history and stays sayable.
  assert.deepEqual(
    problemsIn("fixture.md", "`.github/workflows/scanner-fidelity.yml` was removed in commit `2bffb6d1`.", exists),
    []
  );
  // A workflow that exists needs no note, and a longer name is not a mention.
  assert.deepEqual(problemsIn("fixture.md", "CI is `.github/workflows/ci.yml`.", exists), []);
  assert.deepEqual(problemsIn("fixture.md", "The script reads `seed-scan.yml` beside it.", exists), []);
  // The statement has to sit near a mention, not somewhere else in the file.
  const farAway = `\`tla-checks.yml\` runs TLC.${" filler".repeat(120)} Another thing was removed.`;
  assert.equal(problemsIn("fixture.md", farAway, exists).length, 1);
});

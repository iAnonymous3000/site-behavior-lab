#!/usr/bin/env node
// A manifest proves the bytes in one snapshot. Compare the actual Git blobs
// across snapshots too, so regenerating the manifest cannot change a permalink.
import { execFileSync } from "node:child_process";

const reports = "public/v3/reports";
// The final pre-guard seed correction, including earlier redaction repairs.
// Keep the last representation of each old ID through this exact revision.
// All later IDs are fixed on first appearance, even across a removal.
const lastLegacyCorrection = "4fcde6e096b17dbaed7cb01bda9ec9f67fa4747c";

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8", timeout: 30_000 }).trimEnd();
}

function reportBlobs(revision) {
  const entries = new Map();
  for (const row of git("ls-tree", "-r", revision, "--", reports).split("\n")) {
    if (!row) continue;
    const match = /^100(?:644|755) blob ([0-9a-f]{40})\tpublic\/v3\/reports\/(\d{8}-[a-f0-9]{16,64})\.json$/.exec(row);
    if (!match) {
      // A stray file in a failed push must not prevent a later cleanup.
      if (revision === "HEAD") throw new Error(`Unexpected v3 seed tree entry: ${row}`);
      continue;
    }
    entries.set(match[2], match[1]);
  }
  return entries;
}

function snapshots(range) {
  return git("rev-list", "--reverse", "--first-parent", range, "--", reports).split("\n").filter(Boolean);
}

function check(base) {
  if (!/^[0-9a-f]{40}$/.test(base) || git("cat-file", "-t", base) !== "commit") {
    throw new Error("Expected the full commit ID of a trusted history baseline.");
  }
  git("merge-base", "--is-ancestor", base, "HEAD");
  if (git("rev-parse", "--is-shallow-repository") !== "false") throw new Error("Full v3 seed history is required.");

  // First-parent trees are the snapshots integrated into the publication
  // branch. A deleted file leaves its ID reserved. A rejected rewrite on
  // main also leaves the original binding intact, so a repair can pass.
  const revisions = snapshots(base);
  const legacyEnd = revisions.indexOf(lastLegacyCorrection);
  // A multi-commit push may introduce and then overwrite an ID before
  // either trusted baseline has seen it. Bind those first appearances too.
  revisions.push(...snapshots(`${base}..HEAD`));
  const pinned = new Map();
  for (const [index, revision] of revisions.entries()) {
    for (const [id, blob] of reportBlobs(revision)) {
      if (index <= legacyEnd || !pinned.has(id)) pinned.set(id, blob);
    }
  }

  const candidate = reportBlobs("HEAD");
  if (!candidate.size) throw new Error("The v3 seed snapshot is empty.");
  if (git("--no-optional-locks", "status", "--porcelain", "--untracked-files=all", "--", reports)) {
    throw new Error("The checked-out v3 reports differ from the candidate commit.");
  }
  for (const [id, blob] of candidate) {
    if (pinned.has(id) && pinned.get(id) !== blob) {
      throw new Error(`V3 report ${id} changed from its published bytes. Publish a correction under a new report ID.`);
    }
  }
  console.log(`Checked ${candidate.size} v3 seeds across ${pinned.size} historical IDs with baseline ${base}.`);
}

try {
  if (process.argv.length !== 3) throw new Error("Usage: node scripts/check-v3-seed-history.mjs <baseline-commit>");
  check(process.argv[2]);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

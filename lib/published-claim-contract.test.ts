import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { COVERAGE_BOUNDARY_ENTRIES } from "./detector-coverage-boundary";

// The CI host executes both reader commands in scripts/check-report-guide.mjs.
// Here, independently check every surviving report against its release digest.

const root = process.cwd();

function source(file: string): string {
  return readFileSync(path.join(root, file), "utf8");
}

test("the release receipt agrees with every surviving report it names", () => {
  const receipt = "docs/release-receipts/0.4.0/release-receipt.json";
  const manifest = JSON.parse(source(receipt)) as {
    artifacts: { name: string; files: { path: string; sha256: string }[] }[];
  };
  assert.ok(Array.isArray(manifest.artifacts) && manifest.artifacts.length > 0);
  const canonical = manifest.artifacts
    .filter(artifact => artifact.name === "static-pages")
    .flatMap((artifact) => artifact.files)
    .filter((file) => /^reports\/[0-9]{8}-[0-9a-f]{32}\.json$/.test(file.path));
  assert.ok(canonical.length > 0, "the receipt must carry at least one canonical committed report path");
  const surviving = canonical.filter((file) => existsSync(path.join(root, "public", file.path)));

  assert.ok(
    surviving.length > 0,
    "No report named by the release receipt remains available for a digest check."
  );

  for (const file of surviving) {
    const onDisk = createHash("sha256")
      .update(readFileSync(path.join(root, "public", file.path)))
      .digest("hex");
    assert.equal(
      onDisk,
      file.sha256,
      `the receipt's digest for ${file.path} does not match the committed bytes, so the published comparison would fail for a reader`
    );
  }
});

/**
 * The generated file that breaks the static export when it is committed wrong.
 *
 * `next-env.d.ts` is tracked, and Next rewrites it differently depending on
 * which command ran last: `next typegen` (inside `npm run typecheck`) writes
 * the DEV routes path, `next build` writes the PRODUCTION one. CI runs
 * typecheck, then build, then `build:pages` -- and static deployment
 * provenance refuses to build from a dirty worktree, by design. So committing
 * the dev-path version fails `build:pages` in CI while every local gate stays
 * green, because locally the committed dev path is exactly what local typegen
 * produces.
 *
 * This landed twice in one session, both times via `git add -A` after a
 * typecheck. It is cheaper to assert the committed byte than to rediscover the
 * failure from a CI log that names only a dirty file.
 */
test("the committed next-env.d.ts carries the production routes path", () => {
  const contents = source("next-env.d.ts");
  assert.match(
    contents,
    /import "\.\/\.next\/types\/routes\.d\.ts";/,
    "next-env.d.ts must carry the production routes path that `next build` writes"
  );
  assert.doesNotMatch(
    contents,
    /\.next\/dev\/types\/routes\.d\.ts/,
    "this is the dev-typegen form; `next build` rewrites it, leaving the worktree dirty and failing build:pages"
  );
});

function unqualifiedReportClaim(text: string): boolean {
  const sweeping = /\bno report field[^.]*\b(?:at all|ever|whatsoever)\b/i.test(text) ||
    /\bno report (?:ever|never)\b/i.test(text) ||
    /\breport fields? (?:never|always)\b/i.test(text);
  return sweeping && !/\bexcept\b|\bother than\b|\bscoped\b|\bthe only\b/i.test(text);
}

test("no published boundary claim asserts a sweeping universal about report fields", () => {
  const offenders = COVERAGE_BOUNDARY_ENTRIES.filter(entry => unqualifiedReportClaim(entry.explanation))
    .map(entry => entry.id);
  assert.deepEqual(
    offenders,
    [],
    `these boundary entries claim something sweeping about the report format that no test can check; ` +
      `scope the sentence or name the exception: ${offenders.join(", ")}`
  );
});

test("the sweeping-universal guard actually fires, and tolerates a scoped claim", () => {
  // Mutation coverage. The guard's whole value is refusing a real sentence, so
  // it is shown refusing the exact one that shipped.
  const shipped = {
    id: "example",
    label: "Example",
    reason: "not-instrumented" as const,
    explanation:
      "Sites can request detailed platform and architecture hints. No report field holds request headers at all, and the in-page API is not instrumented."
  };
  assert.equal(unqualifiedReportClaim(shipped.explanation), true);

  const corrected = `${shipped.explanation} The claim is scoped to client hints on purpose: the only request-header observation any report carries is the scanner's own GPC readback.`;
  assert.equal(unqualifiedReportClaim(corrected), false);
});

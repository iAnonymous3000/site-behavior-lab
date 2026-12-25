#!/usr/bin/env node

import { execFileSync, spawn } from "node:child_process";
import {
  copyFile,
  cp,
  lstat,
  mkdir,
  readFile,
  readdir,
  readlink,
  rename,
  rm,
  symlink,
  writeFile
} from "node:fs/promises";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildDeploymentReceipt, resolveExactStaticDeploymentCommit } from "./static-deployment-provenance.mjs";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const workDir = path.join(rootDir, ".next-pages-work");
const outDir = path.join(rootDir, "out");
const workOutDir = path.join(workDir, "out");
const nodeModulesDir = path.join(rootDir, "node_modules");
const staticReportFilePattern = /^[0-9]{8}-[0-9a-f]{32}\.json$/;

const skippedNames = new Set([
  ".DS_Store",
  ".git",
  ".next",
  ".next-pages-work",
  ".site-behavior-lab",
  "coverage",
  "dist",
  "build",
  "node_modules",
  "playwright-report",
  "test-results",
  ".unit-test-dist",
  ".investigation-test-dist"
]);

const serverOnlyAppDirs = [
  path.join(rootDir, "app", "api"),
  // The printable rendering is container-only. Prerendering it would render
  // the full evidence once per committed report and inline each report's
  // payload into the RSC flight stream on top of the markup. Measure that
  // cost separately from the summary pages. The static smoke checks the
  // size of the whole export against a declared
  // ceiling. Moving it onto Pages means deleting this entry, adding the route
  // to runtimeReportRouteFiles below, updating lib/print-route-contract.test.ts
  // in the same change, and reading the gate's own number from one real build.
  path.join(rootDir, "app", "reports", "[id]", "print"),
  // Dynamic D1/R2-backed v3 report permalinks & site history routes require
  // the Node/Cloudflare runtime and stay excluded from static GitHub Pages.
  // Committed `public/v3/reports/*.json` stay included alongside
  // `public/v3/manifest.json` so every manifest path resolves with HTTP 200
  // and verifies byte-for-byte with `sbl verify --manifest`.
  path.join(rootDir, "app", "v3", "reports"),
  path.join(rootDir, "app", "v3", "sites")
];
const runtimeReportRouteFiles = [
  path.join("app", "reports", "[id]", "page.tsx"),
  path.join("app", "reports", "[id]", "opengraph-image.tsx")
];
const runtimeReportRouteMode = 'export const dynamic = "force-dynamic";';
const staticReportRouteMode = 'export const dynamic = "force-static";';
const staticReportRouteImplementation = `${staticReportRouteMode}

export async function generateStaticParams() {
  const ids = __VERIFIED_STATIC_REPORT_IDS__;
  return ids.map((id) => ({ id }));
}`;

function isInside(childPath, parentPath) {
  const relative = path.relative(parentPath, childPath);
  return relative === "" || Boolean(relative && !relative.startsWith("..") && !path.isAbsolute(relative));
}

function shouldCopy(sourcePath) {
  const name = path.basename(sourcePath);
  if (sourcePath === outDir) return false;
  if (skippedNames.has(name) || name.startsWith(".readiness-schema-")) return false;
  if (name.startsWith(".env") && name !== ".env.example") return false;
  return !serverOnlyAppDirs.some((serverDir) => isInside(sourcePath, serverDir));
}

async function copyTrackedEntry(sourcePath, destinationPath) {
  if (!shouldCopy(sourcePath)) return;
  const stats = await lstat(sourcePath);
  await mkdir(path.dirname(destinationPath), { recursive: true });
  if (stats.isSymbolicLink()) {
    await symlink(await readlink(sourcePath), destinationPath);
  } else if (stats.isFile()) {
    await copyFile(sourcePath, destinationPath);
  } else {
    throw new Error("Expected a tracked file or link in the static build inputs");
  }
}

// Only the inputs are filtered. A generated directory named build or dist
// is just as much a part of the published tree as any other asset.
export async function publishStaticExport(source, destination, keepWorkdir) {
  if (keepWorkdir) {
    await cp(source, destination, { recursive: true, verbatimSymlinks: true, errorOnExist: true, force: false });
  } else {
    await rename(source, destination);
  }
  await writeFile(path.join(destination, ".nojekyll"), "");
}

const regenerated = new Set(["reports/index.json", "corpus-stats.json"]);

export async function assertPublicAssets(publicDir, exportDir) {
  for (const entry of await readdir(publicDir, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    const file = path.join(entry.parentPath, entry.name);
    const relative = path.relative(publicDir, file).split(path.sep).join("/");
    const exported = path.join(exportDir, relative);
    if (!entry.isFile() || !(await lstat(exported)).isFile()) {
      throw new Error(`Expected a regular public asset at ${relative}`);
    }
    if (!regenerated.has(relative) && !(await readFile(file)).equals(await readFile(exported))) {
      throw new Error(`Public asset changed in the export: ${relative}`);
    }
  }
}

async function copyTrackedTree(sourceRoot, destinationRoot) {
  // A clean status proves tracked/untracked Git inputs, but ignored local files
  // (including secret-shaped operator files) are intentionally absent from
  // that status. Stage only the files named by Git so the build tree is exactly
  // attributable to HEAD and cannot inherit ignored local state.
  const output = execFileSync("git", ["ls-files", "-z"], {
    cwd: sourceRoot,
    stdio: ["ignore", "pipe", "pipe"]
  });
  const relativePaths = output.toString("utf8").split("\0").filter(Boolean);
  for (const relativePath of relativePaths) {
    const sourcePath = path.resolve(sourceRoot, relativePath);
    if (!isInside(sourcePath, sourceRoot)) {
      throw new Error(`Git returned an unsafe tracked path: ${relativePath}`);
    }
    await copyTrackedEntry(sourcePath, path.resolve(destinationRoot, relativePath));
  }
}

async function prepareStaticReportRouteMode(destinationRoot, reportIds) {
  // Runtime shares are expiry-bound and must be request-rendered. Pages has no
  // runtime store: its isolated, exact-HEAD worktree alone converts these
  // copied routes to static generation for the committed public corpus. The
  // runtime source intentionally lacks generateStaticParams so Next cannot
  // classify an expiry-bound route as SSG.
  for (const relativePath of runtimeReportRouteFiles) {
    const routePath = path.join(destinationRoot, relativePath);
    const source = await readFile(routePath, "utf8");
    const occurrences = source.split(runtimeReportRouteMode).length - 1;
    if (occurrences !== 1) {
      throw new Error(
        `Expected exactly one runtime report route-mode declaration in ${relativePath}; found ${occurrences}.`
      );
    }
    if (source.includes("export async function generateStaticParams")) {
      throw new Error(`Runtime report route unexpectedly exports static params: ${relativePath}`);
    }
    await writeFile(routePath, source.replace(runtimeReportRouteMode,
      staticReportRouteImplementation.replace("__VERIFIED_STATIC_REPORT_IDS__", JSON.stringify(reportIds))));
  }
}

function runCommand(command, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: "inherit",
      ...options
    });

    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`${command} ${args.join(" ")} exited with status ${code}`));
      }
    });
  });
}

async function staticReportCount(root) {
  const reportsDir = path.join(root, "public", "reports");

  let entries;
  try {
    entries = await readdir(reportsDir, { withFileTypes: true });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return 0;
    throw error;
  }

  return entries.filter((entry) => entry.isFile() && staticReportFilePattern.test(entry.name)).length;
}

async function main() {
  // Resolve before deleting or copying anything. A commit SHA is exact source
  // provenance only when it matches this checkout and every copied Git input is
  // clean; dirty local builds must fail instead of publishing HEAD as a lie.
  const deployment = resolveExactStaticDeploymentCommit({ cwd: rootDir });
  // The copied Pages worktree deliberately excludes .git. If a frozen
  // measurement-candidate binding exists, verify its full Git history and both
  // Sigstore bundles here on the trusted host, then pass only the bounded
  // projection into the Git-less Next build.
  const measurementCandidateProof = execFileSync(
    process.execPath,
    [path.join(rootDir, "scripts", "measurement-candidate-build-proof.mjs")],
    {
      cwd: rootDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"]
    }
  ).trim();

  if (!existsSync(nodeModulesDir)) {
    throw new Error("node_modules is missing. Run npm ci or npm install before npm run build:pages.");
  }

  await rm(workDir, { recursive: true, force: true });
  await rm(outDir, { recursive: true, force: true });
  await copyTrackedTree(rootDir, workDir);
  await symlink(nodeModulesDir, path.join(workDir, "node_modules"), "dir");

  const nextBin = path.join(workDir, "node_modules", ".bin", process.platform === "win32" ? "next.cmd" : "next");

  // Regenerate the ScanReport v2 schema + compiled validator artifact inside
  // the worktree: the copy above excludes dist/, and the published schema must
  // never go stale relative to the types (scan-report-v2-rfc.md 10.3).
  await runCommand(process.execPath, ["scripts/build-schema.mjs"], {
    cwd: workDir,
    env: {
      ...process.env,
      NEXT_TELEMETRY_DISABLED: "1"
    }
  });

  // Publication is fail-closed: every committed report must already be the
  // current sanitizer fixed point and have a matching provenance sidecar.
  // The remediation command owns the check; this build never invents a
  // fallback when the command or a sidecar is missing.
  await runCommand(process.platform === "win32" ? "npm.cmd" : "npm", ["run", "reports:remediate", "--", "--check"], {
    cwd: workDir,
    env: {
      ...process.env,
      NEXT_TELEMETRY_DISABLED: "1",
      SITE_BEHAVIOR_LAB_SCHEMA_DIST_READY: "1"
    }
  });

  await runCommand(process.execPath, ["scripts/build-static-report-manifest.mjs"], {
    cwd: workDir,
    env: {
      ...process.env,
      NEXT_TELEMETRY_DISABLED: "1",
      SITE_BEHAVIOR_LAB_SCHEMA_DIST_READY: "1"
    }
  });

  await runCommand(process.execPath, ["scripts/build-corpus-stats.mjs"], {
    cwd: workDir,
    env: {
      ...process.env,
      NEXT_TELEMETRY_DISABLED: "1",
      SITE_BEHAVIOR_LAB_SCHEMA_DIST_READY: "1"
    }
  });

  // Audit the isolated corpus once for route discovery, using the freshly
  // compiled managed reader. These routes receive these same validated
  // IDs instead of each re-reading and sanitizing the entire corpus inside
  // Next's page-data workers. Per-report rendering still uses the managed
  // reader; no admissions, report objects, or results survive this build.
  const require = createRequire(import.meta.url);
  const { listStaticReportIds } = require(path.join(workDir, "dist/schema/lib/static-report-files.js"));
  const reportIds = await listStaticReportIds(workDir);
  await prepareStaticReportRouteMode(workDir, reportIds);

  // Static Pages has no runtime health route, so publish the same exact source
  // provenance the container exposes. Production monitoring compares this
  // file and scanner health with the CI-gated `production` branch.
  // revisionCommittedAt is the COMMIT date, never the build clock: identical
  // for every rebuild of the same SHA, so the receipt stays byte-stable for
  // exact-SHA comparison. It lets the public status page distinguish "a new
  // revision is still rolling out to the slower surface" from "a deploy is
  // stuck", which a bare SHA mismatch cannot express.
  await writeFile(
    path.join(workDir, "public", "deployment.json"),
    `${JSON.stringify(buildDeploymentReceipt(deployment, { cwd: rootDir }), null, 2)}\n`
  );

  if ((await staticReportCount(workDir)) === 0) {
    await rm(path.join(workDir, "app", "reports"), { recursive: true, force: true });
  }

  // --webpack, deliberately. Next 16 makes Turbopack the default bundler, and
  // Turbopack refuses this build outright: the isolated worktree links
  // node_modules back to the repo root, which resolves outside the work dir it
  // treats as the filesystem root ("Symlink [project]/node_modules is
  // invalid"). The root build opts out too, so ONE bundler produces both the
  // container artifact and the published static export; migrating to Turbopack
  // is a separate change with its own proof, not a side effect of a framework
  // upgrade.
  await runCommand(nextBin, ["build", "--webpack"], {
    cwd: workDir,
    env: {
      ...process.env,
      NEXT_PUBLIC_SITE_BEHAVIOR_LAB_STATIC_EXPORT: "1",
      NEXT_TELEMETRY_DISABLED: "1",
      // Feed the already verified clean-HEAD identity into Next's compile-time
      // public environment. Relying on optional CI variables would make local
      // Pages builds emit an empty PageGraph producer identity.
      SITE_BEHAVIOR_LAB_BUILD_COMMIT: deployment,
      SITE_BEHAVIOR_LAB_VERIFIED_MEASUREMENT_CANDIDATE_PROOF:
        measurementCandidateProof,
      SITE_BEHAVIOR_LAB_STATIC_EXPORT: "1"
    }
  });

  const keepWorkdir = process.env.KEEP_GITHUB_PAGES_WORKDIR === "1";
  await publishStaticExport(workOutDir, outDir, keepWorkdir);
  if (!keepWorkdir) {
    await rm(workDir, { recursive: true, force: true });
  }

  console.log("GitHub Pages artifact written to out/.");
}

if (import.meta.main) main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});

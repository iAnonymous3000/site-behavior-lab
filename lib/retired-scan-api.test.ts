import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { readStoredScanReport } from "./scan-report-reader";

const root = process.cwd();

test("retired legacy scan API routes are removed or return 410 Gone pointing to /api/v3/scan", () => {
  const legacyScanRoute = readFileSync(path.join(root, "app", "api", "scan", "route.ts"), "utf8");
  assert.match(legacyScanRoute, /status:\s*410/);
  assert.match(legacyScanRoute, /migration:\s*"\/api\/v3\/scan"/);
  assert.match(legacyScanRoute, /cause:\s*"feature-unavailable"/);
  assert.match(legacyScanRoute, /"cache-control":\s*"no-store"/);
  assert.match(legacyScanRoute, /"x-content-type-options":\s*"nosniff"/);
  assert.match(legacyScanRoute, /export function OPTIONS/);
  assert.doesNotMatch(legacyScanRoute, /runScanRequest|submitScanJobRequest|prepareDurableScanJobRequest/);

  assert.equal(existsSync(path.join(root, "app", "api", "scans", "[id]", "route.ts")), false);
  assert.equal(existsSync(path.join(root, "app", "api", "internal", "durable-scans")), false);

  const worker = readFileSync(path.join(root, "cloudflare", "container-worker.ts"), "utf8");
  assert.match(worker, /function retiredLegacyScanApiResponse/);
  assert.match(worker, /status:\s*410/);
  assert.match(worker, /decodedPathname === "\/api\/scan"/);
  assert.match(worker, /decodedPathname\.startsWith\("\/api\/scans\/"\)/);
  assert.match(worker, /decodedPathname === "\/api\/v3\/scan"/);
});

test("historical committed v1/v2 archive reports remain readable after retiring legacy producers", () => {
  const indexPath = path.join(root, "public", "reports", "index.json");
  const index = JSON.parse(readFileSync(indexPath, "utf8")) as { reports: Array<{ id: string }> };
  assert.ok(index.reports.length > 0, "committed historical report index must remain populated");

  const sampleId = index.reports[0].id;
  const raw = readFileSync(path.join(root, "public", "reports", `${sampleId}.json`), "utf8");
  const parsed = readStoredScanReport(JSON.parse(raw));
  assert.equal(parsed.ok, true, `historical report ${sampleId} must remain readable`);
});

/** Every non-test source file under the given roots, as [relative path, text]. */
function liveSources(roots: readonly string[]): Array<[string, string]> {
  const found: Array<[string, string]> = [];
  const walk = (relative: string) => {
    for (const name of readdirSync(path.join(root, relative))) {
      const child = path.join(relative, name);
      if (statSync(path.join(root, child)).isDirectory()) {
        if (name !== "node_modules") walk(child);
      } else if (/\.(?:ts|tsx|mjs|js)$/.test(name) && !/\.test\.(?:ts|tsx|mjs|js)$/.test(name)) {
        found.push([child.split(path.sep).join("/"), readFileSync(path.join(root, child), "utf8")]);
      }
    }
  };
  for (const start of roots) walk(start);
  return found;
}

/** The files, other than `allowed`, that name `identifier` as a whole word. */
function namedOutside(sources: Array<[string, string]>, identifier: string, allowed: readonly string[]): string[] {
  const word = new RegExp(`\\b${identifier}\\b`);
  return sources.filter(([file, text]) => !allowed.includes(file) && word.test(text)).map(([file]) => file);
}

// Public text says these retired features no longer run. Each sentence holds
// only while the code below keeps them unreachable; a re-wire must fail here
// and name the text to revisit.
test("the text that calls the old job features retired holds only while the code keeps them unreachable", () => {
  const sources = liveSources(["app", "lib", "cloudflare"]);
  assert.ok(sources.length > 100, `only ${sources.length} source files were scanned`);

  // The tab recovery record. app/privacy/page.tsx says a live scan writes none.
  const session = readFileSync(path.join(root, "lib", "active-scan-session.ts"), "utf8");
  for (const writer of ["persistActiveScanSession", "persistPendingScanAdmissionSession"]) {
    assert.ok(session.includes(`export function ${writer}(`), `lib/active-scan-session.ts no longer defines ${writer}; if it was deleted, drop it from this list`);
    assert.deepEqual(
      namedOutside(sources, writer, ["lib/active-scan-session.ts"]),
      [],
      `${writer} has a live caller again: app/privacy/page.tsx says a live scan writes no recovery record in the tab`
    );
  }

  // Status polling and cancellation, the only other requests that carried the
  // scanner access key. app/privacy/page.tsx says the key goes only with the
  // scan request.
  const orchestration = "lib/scan-client-orchestration.ts";
  const polling = "lib/scan-job-polling.ts";
  for (const [sender, file] of [
    ["submitRuntimeScan", orchestration],
    ["recoverRuntimeScanAdmission", orchestration],
    ["recoverRuntimeScanAdmissionThroughCommitWindow", orchestration],
    ["resumeRuntimeScan", orchestration],
    ["cancelRuntimeScan", orchestration],
    ["pollAcceptedScanJob", polling]
  ] as const) {
    const definer = readFileSync(path.join(root, file), "utf8");
    assert.ok(
      new RegExp(`export (?:async )?function ${sender}\\(`).test(definer),
      `${file} no longer defines ${sender}; if it was deleted, drop it from this list`
    );
    assert.deepEqual(
      namedOutside(sources, sender, [orchestration, polling]),
      [],
      `${sender} has a live caller again: app/privacy/page.tsx says the access key is sent only with the scan request`
    );
  }

  // The private Node routes the Worker calls to prepare a restart-safe job or
  // a scheduled rescan. With none served, neither can be created.
  const pages = "app/privacy/page.tsx, app/methodology/page.tsx, README.md, docs/encrypted-watches.md, docs/operations.md and docs/scan-job-model.md";
  const contract = readFileSync(path.join(root, "lib", "durable-scan-job-contract.ts"), "utf8");
  assert.ok(contract.includes('export const DURABLE_SCAN_JOB_NODE_PATH_PREFIX = "/api/internal/durable-scans";'), "the private Node route prefix moved; re-check this guard");
  const worker = readFileSync(path.join(root, "cloudflare", "container-worker.ts"), "utf8");
  assert.ok(worker.includes("${DURABLE_SCAN_JOB_NODE_PATH_PREFIX}/prepare-watch"), "the Worker no longer asks Node to prepare a watch run; re-check this guard");
  const internal = path.join(root, "app", "api", "internal");
  const internalRoutes = existsSync(internal)
    ? liveSources([path.join("app", "api", "internal")]).map(([file]) => file).filter((file) => /\/route\.(?:ts|tsx|js|mjs)$/.test(file))
    : [];
  assert.deepEqual(internalRoutes, [], `a private Node route is served again: ${pages} say restart-safe jobs and scheduled rescans no longer run`);

  // Restart-safe admission sits behind POST /api/scan, which the Worker
  // answers with 410 first.
  const retired = worker.indexOf("return retiredLegacyScanApiResponse(request, env);");
  const isScan = worker.indexOf('const isScan = request.method === "POST" && decodedPathname === "/api/scan";');
  const forwardOthers = worker.indexOf("if (!isScan) {", isScan);
  const durableAdmission = worker.indexOf("const durableAdmission = durableScanJobsEnabled(env);");
  const admissions = worker.split("await submitDurableScanJob(").length - 1;
  const admission = worker.indexOf("await submitDurableScanJob(");
  const routeOrder = retired > 0 && isScan > retired && forwardOthers > isScan && durableAdmission > forwardOthers;
  assert.ok(routeOrder, `the Worker no longer answers POST /api/scan with 410 before restart-safe admission: ${pages} say restart-safe jobs no longer run`);
  assert.equal(admissions, 1, `restart-safe admission is reached from ${admissions} places: ${pages} say restart-safe jobs no longer run`);
  assert.ok(admission > durableAdmission, `restart-safe admission runs outside the retired POST /api/scan path: ${pages} say restart-safe jobs no longer run`);
});

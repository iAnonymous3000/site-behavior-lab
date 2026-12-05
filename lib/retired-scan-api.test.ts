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

/**
 * The text of one function or method, from its header to the next header at
 * the same indent. `indent` is the header's leading spaces.
 */
function bodyOf(text: string, header: string, indent = ""): string {
  const from = text.indexOf(header);
  assert.ok(from >= 0, `${header.trim()} is gone; re-check this guard`);
  const rest = text.slice(from + header.length);
  const next = indent === ""
    ? rest.search(/\n(?:export )?(?:async )?function /)
    : rest.search(new RegExp(`\\n${indent}(?:private |public |protected )?(?:async )?[A-Za-z]+\\(`));
  return next < 0 ? text.slice(from) : text.slice(from, from + header.length + next);
}

/** Whether a Next app route's folder segments could answer a request path. */
function routeAnswers(routeSegments: readonly string[], requestSegments: readonly string[]): boolean {
  if (routeSegments.length === 0) return requestSegments.length === 0;
  const [head, ...tail] = routeSegments;
  if (/^\[\[\.\.\..+\]\]$/.test(head)) {
    for (let taken = 0; taken <= requestSegments.length; taken += 1) {
      if (routeAnswers(tail, requestSegments.slice(taken))) return true;
    }
    return false;
  }
  if (/^\[\.\.\..+\]$/.test(head)) {
    for (let taken = 1; taken <= requestSegments.length; taken += 1) {
      if (routeAnswers(tail, requestSegments.slice(taken))) return true;
    }
    return false;
  }
  if (requestSegments.length === 0) return false;
  if (/^\[.+\]$/.test(head) || head === requestSegments[0]) return routeAnswers(tail, requestSegments.slice(1));
  return false;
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

  // No other live file writes browser session storage, so a recovery record
  // cannot be written around the two functions above.
  const sessionWriters = sources
    .filter(([file, text]) => file !== "lib/active-scan-session.ts" && /sessionStorage\??\.\s*setItem\s*\(/.test(text))
    .map(([file]) => file);
  assert.deepEqual(sessionWriters, [], "a live file writes sessionStorage again: app/privacy/page.tsx says a live scan writes no recovery record in the tab");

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

  // Any request that carries the access key builds its header with one of
  // these two helpers. Only the scan request uses the v3 one, once per file;
  // the older one serves only the dead senders above.
  const keyHeaderFiles = (helper: string) => namedOutside(sources, helper, []).sort();
  assert.deepEqual(
    keyHeaderFiles("buildV3ScanHeaders"),
    ["app/_components/v3/CorpusExplorerV3.tsx", "lib/v3/client-scan.ts", "lib/v3/client-urls.ts"],
    "a new file builds access key headers: app/privacy/page.tsx says the key is sent only with the scan request"
  );
  for (const [file, text] of sources) {
    if (file === "lib/v3/client-urls.ts") continue;
    const calls = text.split("buildV3ScanHeaders(").length - 1;
    assert.ok(calls <= 1, `${file} builds access key headers ${calls} times: app/privacy/page.tsx says the key is sent only with the scan request`);
  }
  assert.deepEqual(
    keyHeaderFiles("bearerAuthorization"),
    [orchestration, polling],
    "a new file sends the access key as a bearer header: app/privacy/page.tsx says the key is sent only with the scan request"
  );
  // A header built by hand. The known writers are the v3 scan helper, the dead
  // senders above, and two server-side fetchers that send a Cloudflare API
  // token, not the scanner access key. The exact helper list above stays
  // because a new file calling the sanctioned helper is the event to review.
  const headerName = "(?:authorization|x-site-behavior-lab-access-token|x-sbl-scan-token)";
  const headerConstant = "(?:SCAN_ACCESS_TOKEN_HEADER|LEGACY_WORKER_SCAN_TOKEN_HEADER)";
  const headerWrites = [
    /\.Authorization\s*=(?!=)/,
    new RegExp(`\\[\\s*["'\`]${headerName}["'\`]\\s*\\]\\s*=(?!=)`, "i"),
    new RegExp(`\\[\\s*${headerConstant}\\s*\\]\\s*[:=](?!=)`),
    new RegExp(`["'\`]?${headerName}["'\`]?\\s*:\\s*[\`"']?Bearer`, "i"),
    new RegExp(`["'\`](?:x-site-behavior-lab-access-token|x-sbl-scan-token)["'\`]\\s*:`, "i"),
    new RegExp(`\\.(?:set|append)\\(\\s*(?:["'\`]${headerName}["'\`]|${headerConstant})`, "i")
  ];
  const knownHeaderWriters = [
    "lib/v3/client-urls.ts",
    orchestration,
    polling,
    "lib/v3/pdf/browser-rendering-pdf.ts",
    "lib/v3/storage/report-index.ts"
  ];
  for (const known of knownHeaderWriters) {
    const code = readFileSync(path.join(root, known), "utf8");
    assert.ok(headerWrites.some((write) => write.test(code)), `${known} no longer writes the header these patterns look for; re-check this guard`);
  }
  const handBuilt = liveSources(["app", "lib"])
    .map(([file, text]): [string, string] => [file, text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")])
    .filter(([file, code]) => !knownHeaderWriters.includes(file) && headerWrites.some((write) => write.test(code)))
    .map(([file]) => file);
  assert.deepEqual(handBuilt, [], "a live file builds an access key header by hand: app/privacy/page.tsx says the key is sent only with the scan request");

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
  // Nor may any other route answer those paths: a dynamic or catch-all app
  // route, a pages/api route, a rewrite, or a middleware or proxy file.
  const privatePaths = [
    ["api", "internal", "durable-scans", "prepare"],
    ["api", "internal", "durable-scans", "prepare-watch"],
    ["api", "internal", "durable-scans", "0123456789abcdef0123456789abcdef"],
    ["api", "internal", "durable-scans", "0123456789abcdef0123456789abcdef", "reconcile"]
  ];
  const appRoutes = liveSources(["app"])
    .map(([file]) => file)
    .filter((file) => /\/route\.(?:ts|tsx|js|mjs)$/.test(file));
  assert.ok(appRoutes.length >= 5, `only ${appRoutes.length} app routes were found`);
  const answering = appRoutes.filter((file) => {
    const segments = file.split("/").slice(1, -1).filter((segment) => !/^\(.+\)$/.test(segment));
    return privatePaths.some((requestPath) => routeAnswers(segments, requestPath));
  });
  assert.deepEqual(answering, [], `an app route can answer a private Node path: ${pages} say restart-safe jobs and scheduled rescans no longer run`);
  for (const dir of ["pages", path.join("src", "pages"), path.join("src", "app")]) {
    assert.equal(existsSync(path.join(root, dir)), false, `${dir} exists and could serve the private Node paths: re-check this guard`);
  }
  for (const file of ["middleware.ts", "middleware.js", "proxy.ts", "proxy.js", path.join("src", "middleware.ts"), path.join("src", "proxy.ts")]) {
    assert.equal(existsSync(path.join(root, file)), false, `${file} exists and could answer the private Node paths: re-check this guard`);
  }
  const nextConfig = readFileSync(path.join(root, "next.config.mjs"), "utf8");
  assert.ok(!/\brewrites\b|\/api\/internal/.test(nextConfig), `next.config.mjs rewrites requests or names /api/internal: ${pages} say restart-safe jobs and scheduled rescans no longer run`);

  // Restart-safe admission sits behind POST /api/scan, which the Worker
  // answers with 410 first.
  const retiredStart = worker.indexOf("// Legacy v1/v2 live scan routes are retired");
  const retired = worker.indexOf("return retiredLegacyScanApiResponse(request, env);");
  const retiredBlock = retiredStart > 0 && retired > retiredStart ? worker.slice(retiredStart, retired) : "";
  assert.ok(
    retiredBlock.includes('decodedPathname === "/api/scan" ||') && retiredBlock.includes('decodedPathname.startsWith("/api/scans/")'),
    `the Worker's 410 block no longer covers POST /api/scan and /api/scans: ${pages} say restart-safe jobs no longer run`
  );
  const isScan = worker.indexOf('const isScan = request.method === "POST" && decodedPathname === "/api/scan";');
  const forwardOthers = worker.indexOf("if (!isScan) {", isScan);
  const durableAdmission = worker.indexOf("const durableAdmission = durableScanJobsEnabled(env);");
  const admissions = worker.split("await submitDurableScanJob(").length - 1;
  const admission = worker.indexOf("await submitDurableScanJob(");
  const routeOrder = retiredStart > 0 && retired > retiredStart && isScan > retired && forwardOthers > isScan && durableAdmission > forwardOthers;
  assert.ok(routeOrder, `the Worker no longer answers POST /api/scan with 410 before restart-safe admission: ${pages} say restart-safe jobs no longer run`);
  assert.equal(admissions, 1, `restart-safe admission is reached from ${admissions} places: ${pages} say restart-safe jobs no longer run`);
  assert.ok(admission > durableAdmission, `restart-safe admission runs outside the retired POST /api/scan path: ${pages} say restart-safe jobs no longer run`);

  // Every durable job is committed by admitDurableScanJob, in three methods.
  // The scan path above reaches one; the two watch paths need the private
  // prepare-watch route, which the route checks above keep unserved.
  const commits = worker.split("admitDurableScanJob(this.ctx.storage.sql,").length - 1;
  const committers = [
    ["admitDurablePreparation", bodyOf(worker, "  async admitDurablePreparation(", "  ")],
    ["admitEncryptedWatchPreparation", bodyOf(worker, "  async admitEncryptedWatchPreparation(", "  ")],
    ["admitEncryptedWatchClaim", bodyOf(worker, "  private async admitEncryptedWatchClaim(", "  ")]
  ] as const;
  const committed = committers.reduce((sum, [, text]) => sum + (text.split("admitDurableScanJob(this.ctx.storage.sql,").length - 1), 0);
  assert.equal(commits, 3, `durable jobs are committed in ${commits} places: ${pages} say restart-safe jobs no longer run`);
  assert.equal(committed, commits, `a durable job is committed outside the three known methods: ${pages} say restart-safe jobs no longer run`);
  const callers: Array<[string, number, string]> = [
    [".admitDurablePreparation(", 1, bodyOf(worker, "async function submitDurableScanJob(")],
    [".admitEncryptedWatchPreparation(", 1, bodyOf(worker, "async function handleEncryptedWatchCreationWithinDeadline(")],
    ["this.admitEncryptedWatchClaim(", 1, worker]
  ];
  for (const [call, expectedCount, home] of callers) {
    const total = worker.split(call).length - 1;
    assert.equal(total, expectedCount, `${call} is reached from ${total} places: ${pages} say restart-safe jobs and scheduled rescans no longer run`);
    assert.ok(home.includes(call), `${call} moved out of its known caller: re-check this guard`);
  }
  assert.ok(bodyOf(worker, "async function handleEncryptedWatchCreationWithinDeadline(").includes("/prepare-watch"), "watch creation no longer needs the private prepare-watch route: re-check this guard");
  assert.ok(committers[2][1].includes("privateEncryptedWatchPreparationRequest("), "a due watch run no longer needs the private prepare-watch route: re-check this guard");
});

// app/privacy/page.tsx and docs/encrypted-watches.md say a stored watch can
// still be read and deleted with its capability while the feature is off.
test("watch read and delete by capability answer without the feature flag or watch key", () => {
  const worker = readFileSync(path.join(root, "cloudflare", "container-worker.ts"), "utf8");
  const store = readFileSync(path.join(root, "lib", "encrypted-watch-store.ts"), "utf8");
  const body = (text: string, start: string): string => {
    const from = text.indexOf(start);
    assert.ok(from >= 0, `${start} is gone; re-check this guard`);
    const next = text.slice(from + start.length).search(/\n(?:export )?(?:async )?function /);
    return next < 0 ? text.slice(from) : text.slice(from, from + start.length + next);
  };
  const handler = body(worker, "async function handleEncryptedWatchItem(");
  const routerStart = worker.indexOf("const encryptedWatchPath = parseEncryptedWatchPublicPath(url.pathname);");
  const routerEnd = worker.indexOf("return encryptedWatchNotFoundResponse(request, env);\n    }", routerStart);
  assert.ok(routerStart > 0 && routerEnd > routerStart, "the watch routing block moved; re-check this guard");
  const router = worker.slice(routerStart, routerEnd);
  assert.ok(router.includes("handleEncryptedWatchItem(request, env, encryptedWatchPath.watchId)"), "the router no longer sends watch reads and deletes to the item handler");
  const wrappers = worker.slice(worker.indexOf("  findEncryptedWatch(watchId: string"), worker.indexOf("  chargeEncryptedWatchReadRateLimit(input"));
  assert.ok(wrappers.includes("findEncryptedWatchByCapability(") && wrappers.includes("deleteEncryptedWatch(this.ctx.storage.sql"), "the Durable Object watch read and delete wrappers moved; re-check this guard");
  assert.ok(handler.includes(".findEncryptedWatch(") && handler.includes(".deleteEncryptedWatch("), "the watch item handler no longer reads and deletes");
  const gates = /ENCRYPTED_WATCHES_ENV|encryptedWatchesFlagState|requireEncryptedWatchConfig|ENCRYPTED_WATCH_ENCRYPTION_KEY_ENV|SITE_BEHAVIOR_LAB_ENCRYPTED_WATCHES/;
  for (const [name, text] of [
    ["the watch routing block", router],
    ["the Durable Object watch wrapper code", wrappers],
    ["handleEncryptedWatchItem", handler],
    ["findEncryptedWatchByCapability", body(store, "export function findEncryptedWatchByCapability(")],
    ["deleteEncryptedWatch", body(store, "export function deleteEncryptedWatch(")]
  ] as const) {
    assert.ok(!gates.test(text), `${name} now checks the watch flag or key: app/privacy/page.tsx and docs/encrypted-watches.md say read and delete still answer while the feature is off`);
  }
});

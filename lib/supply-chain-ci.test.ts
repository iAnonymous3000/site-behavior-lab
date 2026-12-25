import assert from "node:assert/strict";
import { symlinkSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { spawnSyncBounded } from "./bounded-spawn";

const workflow = readFileSync(path.join(process.cwd(), ".github", "workflows", "ci.yml"), "utf8");
const supplyChainStart = workflow.indexOf("\n  supply-chain:");
const appStart = workflow.indexOf("\n  app:", supplyChainStart);
const typecheckStart = workflow.indexOf("\n  typecheck:");
const testsStart = workflow.indexOf("\n  tests:");
const formalVerificationStart = workflow.indexOf("\n  formal-verification:");
const pagesStart = workflow.indexOf("\n  pages:");
const smokeStart = workflow.indexOf("\n  smoke:");
const imageSourceStart = workflow.indexOf("\n  image-source:");
const imageTestsStart = workflow.indexOf("\n  image-tests:");
const dockerStart = workflow.indexOf("\n  docker:");
const attestStart = workflow.indexOf("\n  attest:");
const promoteStart = workflow.indexOf("\n  promote:");
const supplyChainJob = workflow.slice(supplyChainStart, appStart);
const workerStart = workflow.indexOf("\n  worker:");
const typecheckJob = workflow.slice(typecheckStart, workerStart);
const workerJob = workflow.slice(workerStart, testsStart);
const testsJob = workflow.slice(testsStart, formalVerificationStart);
const formalVerificationJob = workflow.slice(formalVerificationStart, pagesStart);
const pagesJob = workflow.slice(pagesStart, smokeStart);
const smokeJob = workflow.slice(smokeStart, imageSourceStart);
const imageSourceJob = workflow.slice(imageSourceStart, imageTestsStart);
const imageTestsJob = workflow.slice(imageTestsStart, dockerStart);
const publishStart = workflow.indexOf("\n  publish:");
const dockerJob = workflow.slice(dockerStart, publishStart);
const publishJob = workflow.slice(publishStart, attestStart);
const attestJob = workflow.slice(attestStart, promoteStart);
const promoteJob = workflow.slice(promoteStart);

test("only an isolated runner publishes after every review gate and attests the built module", () => {
  assert.ok(publishStart > dockerStart && publishStart < attestStart);
  assert.doesNotMatch(dockerJob, /CLOUDFLARE_CONTAINER_PUBLISH_TOKEN|publish-tested-container/);
  assert.match(dockerJob, /docker save site-behavior-lab:smoke/);
  assert.match(publishJob, /needs:\n      - supply-chain\n      - app\n      - docker\n      - smoke\n      - image-tests\n    if:/);
  assert.match(publishJob, /github\.ref == 'refs\/heads\/main'/);
  assert.match(publishJob, /docker load[\s\S]*CLOUDFLARE_CONTAINER_PUBLISH_TOKEN[\s\S]*publish-tested-container\.mjs/);
  assert.doesNotMatch(publishJob, /docker (?:run|build|exec|start)|npm run\b|release-evidence\.mjs/);
  for (const job of [imageSourceJob, dockerJob]) {
    assert.match(job, /cache-to: \$\{\{ github\.event_name != 'pull_request'/);
    assert.doesNotMatch(job, /cache-to: type=gha/);
  }
  assert.ok(typecheckStart < workerStart && workerStart < testsStart);
  assert.doesNotMatch(typecheckJob, /build-worker-bundle|tested-worker-/);
  assert.match(workerJob, /permissions:\n      contents: read\n/);
  assert.match(workerJob, /persist-credentials: false/);
  assert.match(workerJob, /package-manager-cache: false/);
  assert.doesNotMatch(workerJob, /cache: npm|actions\/cache|npm run\b|secrets\.|continue-on-error|: write/);
  assert.match(workerJob, /npm ci --ignore-scripts --no-audit --no-fund/);
  assert.match(workerJob, /sha256: \$\{\{ steps\.bundle\.outputs\.sha256 \}\}/);
  assert.match(workerJob, /node scripts\/build-worker-bundle\.mjs[\s\S]*tested-worker-\$\{\{ github\.sha \}\}/);
  assert.match(attestJob, /tested-worker-\$\{\{ github\.sha \}\}[\s\S]*subject-path: .*worker\/container-worker\.js\n/);
});

test("the independent signer verifies the one downloaded regular Worker file against the tested digest", t => {
  assert.match(attestJob, /EXPECTED_WORKER_SHA256: \$\{\{ needs\.worker\.outputs\.sha256 \}\}\n/);
  const match = /node --input-type=module <<'WORKER'\n([\s\S]+?)\n          WORKER\n/.exec(attestJob);
  assert.ok(match && match.index < attestJob.indexOf("id: attest_worker"));
  const dir = mkdtempSync(path.join(os.tmpdir(), "sbl-worker-subject-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const subject = path.join(dir, "container-worker.js");
  const sha = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
  const verify = (digest = sha) => spawnSyncBounded(process.execPath, ["--input-type=module", "-e", match[1]], {
    encoding: "utf8", env: { ...process.env, WORKER_PATH: subject, EXPECTED_WORKER_SHA256: digest }
  }).status;
  assert.notEqual(verify(), 0);
  writeFileSync(subject, "abc");
  assert.equal(verify(), 0);
  for (const other of ["", "bad", "0".repeat(64)]) assert.notEqual(verify(other), 0);
  writeFileSync(subject, "abd");
  assert.notEqual(verify(), 0);
  writeFileSync(subject, "abc");
  const extra = path.join(dir, "other");
  writeFileSync(extra, "abc");
  assert.notEqual(verify(), 0);
  rmSync(extra);
  rmSync(subject);
  const otherDir = mkdtempSync(path.join(os.tmpdir(), "sbl-worker-copy-"));
  t.after(() => rmSync(otherDir, { recursive: true, force: true }));
  const copy = path.join(otherDir, "copy.js");
  writeFileSync(copy, "abc");
  symlinkSync(copy, subject);
  assert.notEqual(verify(), 0);
});

test("supply-chain CI uses a read-only job and blocks production promotion", () => {
  assert.notEqual(supplyChainStart, -1);
  assert.notEqual(appStart, -1);
  assert.match(supplyChainJob, /runs-on: ubuntu-24\.04\n\s+timeout-minutes: 35/);
  assert.match(supplyChainJob, /permissions:\n\s+contents: read/);
  assert.doesNotMatch(supplyChainJob, /contents: write|pull-requests: write|security-events: write/);
  assert.match(promoteJob, /needs:\n\s+- supply-chain\n\s+- app\n\s+- docker\n\s+- smoke\n\s+- attest\n(?!\s*- )/);
});

test("every unit-suite and smoke job pins a budget below the 6-hour default", () => {
  assert.notEqual(smokeStart, -1);
  assert.match(typecheckJob, /\n {4}timeout-minutes: 20\n/);
  assert.match(testsJob, /\n {4}timeout-minutes: 60\n/);
  assert.match(formalVerificationJob, /\n {4}timeout-minutes: 30\n/);
  assert.match(pagesJob, /\n {4}timeout-minutes: 45\n/);
  assert.match(smokeJob, /\n {4}timeout-minutes: 45\n/);
  assert.match(imageSourceJob, /\n {4}timeout-minutes: 30\n/);
  assert.match(imageTestsJob, /\n {4}timeout-minutes: 60\n/);
  assert.match(dockerJob, /\n {4}timeout-minutes: 60\n/);
});

test("provenance attestation is isolated, immutable, and limited to exact evidence subjects", () => {
  assert.notEqual(attestStart, -1);
  assert.ok(dockerStart < attestStart && attestStart < promoteStart);
  assert.match(
    attestJob,
    /needs:\n\s+- supply-chain\n\s+- app\n\s+- docker\n\s+- smoke\n\s+- image-tests\n\s+- publish\n\s+- worker\n\s+if:/
  );
  assert.match(
    attestJob,
    /if: >-\n\s+github\.event_name != 'pull_request' &&\n\s+github\.ref == 'refs\/heads\/main'/
  );
  assert.match(
    attestJob,
    /permissions:\n\s+contents: read\n\s+id-token: write\n\s+attestations: write\n\s+artifact-metadata: write/
  );
  assert.doesNotMatch(attestJob, /contents: write|packages: write|pull-requests: write|security-events: write/);
  assert.doesNotMatch(attestJob, /actions\/checkout|npm (?:ci|run)|docker |site-behavior-lab:smoke/);

  assert.equal(
    (attestJob.match(/actions\/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8\.0\.2/g) ?? [])
      .length,
    6
  );
  assert.match(attestJob, /name: exact-sha-static-evidence-\$\{\{ github\.sha \}\}/);
  assert.match(attestJob, /name: exact-sha-container-evidence-\$\{\{ github\.sha \}\}/);
  assert.match(attestJob, /receipt\?\.source\?\.commit !== process\.env\.GITHUB_SHA/);
  assert.match(attestJob, /CONTAINER_PACKAGE_INVENTORY_PATH:/);
  assert.match(attestJob, /site-behavior-lab-container-package-inventory\.json/);
  assert.match(attestJob, /inventory\?\.source\?\.commit !== process\.env\.GITHUB_SHA/);
  assert.match(attestJob, /inventory\?\.image\?\.id !== image\.imageId/);
  assert.match(attestJob, /inventory\.packageSetDigest !== sha256\(JSON\.stringify\(inventory\.packages\)\)/);
  assert.match(attestJob, /Container package inventory is not canonical JSON/);

  assert.equal(
    (attestJob.match(/actions\/attest@1e69f48acb82d1966a394da916b4c1698aa569d6 # v4\.2\.2/g) ?? []).length,
    7
  );
  assert.match(
    attestJob,
    /subject-path: \$\{\{ runner\.temp \}\}\/site-behavior-lab-attestation-subjects\/static\/site-behavior-lab-static-release-evidence\.json/
  );
  assert.match(
    attestJob,
    /subject-path: \$\{\{ runner\.temp \}\}\/site-behavior-lab-attestation-subjects\/container\/site-behavior-lab-container-release-evidence\.json/
  );
  assert.match(
    attestJob,
    /subject-path: \$\{\{ runner\.temp \}\}\/site-behavior-lab-attestation-subjects\/container\/site-behavior-lab-container-package-inventory\.json/
  );
  assert.doesNotMatch(attestJob, /subject-path:[^\n]*(?:out|site-behavior-lab:smoke|Cloudflare)/);

  assert.match(attestJob, /steps\.attest_static\.outputs\.bundle-path/);
  assert.match(attestJob, /steps\.attest_container\.outputs\.bundle-path/);
  assert.match(attestJob, /steps\.attest_container_packages\.outputs\.bundle-path/);
  assert.match(attestJob, /container-package-inventory\.bundle\.json/);
  assert.match(attestJob, /containerPackageInventory:/);
  assert.match(attestJob, /attestation-results\.json/);
  assert.match(
    attestJob,
    /uses: actions\/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7\.0\.2/
  );
  assert.match(attestJob, /name: exact-sha-provenance-attestations-\$\{\{ github\.sha \}\}/);
  assert.match(attestJob, /path: \$\{\{ runner\.temp \}\}\/site-behavior-lab-attestations\//);
  assert.match(attestJob, /if-no-files-found: error/);
  assert.match(attestJob, /retention-days: 90/);
});

/** One step of a job, from its name line to the next step or the job's end. */
function stepOf(job: string, name: string): string {
  const start = job.indexOf(`      - name: ${name}\n`);
  assert.notEqual(start, -1, `no step named ${name}`);
  assert.equal(job.indexOf(`      - name: ${name}\n`, start + 1), -1, `two steps named ${name}`);
  const next = job.indexOf("\n      - name: ", start + 1);
  return next === -1 ? job.slice(start) : job.slice(start, next + 1);
}

test("a job of its own writes the formal verification report for its exact commit, first and unconditionally, preserves it, and the required check waits on it", () => {
  const job = formalVerificationJob;
  assert.ok(formalVerificationStart > 0 && job.length > 0, "no formal-verification job between tests and pages");
  const record = stepOf(job, "Record exact-SHA formal verification execution report");
  const preserve = stepOf(job, "Preserve exact-SHA formal verification execution report");
  const names = [...job.matchAll(/\n      - name: ([^\n]+)\n/g)].map((match) => match[1]);
  assert.deepEqual(names, [
    "Checkout",
    "Set up Node",
    "Verify exact Node and npm runtime",
    "Install dependencies",
    "Record exact-SHA formal verification execution report",
    "Preserve exact-SHA formal verification execution report"
  ]);
  assert.match(stepOf(job, "Install dependencies"), /\n        run: npm ci\n/);
  assert.match(stepOf(job, "Checkout"), /\n        with:\n          fetch-depth: 0\n/);
  assert.doesNotMatch(job, /\n {4}(?:needs|if):|continue-on-error/);
  assert.doesNotMatch(testsJob, /formal-verification-report|formal verification/i);
  assert.equal(workflow.split("npm run release:formal-verification-report").length - 1, 1, "the report is written in one place");
  assert.equal(workflow.split("\n          name: exact-sha-formal-verification-report-${{ github.sha }}\n").length - 1, 2, "one upload and one download name the report");
  const join = workflow.slice(appStart, typecheckStart);
  assert.match(join, /\n    needs:\n      - typecheck\n      - tests\n      - pages\n      - formal-verification\n      - image-tests\n      - action-smoke\n      - worker\n/);
  assert.match(join, /WORKER_RESULT: \$\{\{ needs\.worker\.result \}\}\n/);
  assert.match(join, /"\$WORKER_RESULT" != "success"/);
  assert.match(join, /FORMAL_VERIFICATION_RESULT: \$\{\{ needs\.formal-verification\.result \}\}\n/);
  assert.match(join, /"\$FORMAL_VERIFICATION_RESULT" != "success"/);
  assert.match(join, /IMAGE_TEST_RESULT: \$\{\{ needs\.image-tests\.result \}\}\n/);
  assert.match(join, /"\$IMAGE_TEST_RESULT" != "success"/);
  assert.match(join, /ACTION_SMOKE_RESULT: \$\{\{ needs\.action-smoke\.result \}\}\n/);
  assert.match(join, /"\$ACTION_SMOKE_RESULT" != "success"/);
  assert.match(
    record,
    /\n        run: >-\n          npm run release:formal-verification-report --\n          --output "\$RUNNER_TEMP\/site-behavior-lab-formal-verification-report\.json"\n/
  );
  for (const step of [record, preserve]) assert.doesNotMatch(step, /continue-on-error|\n\s+if:/);
  assert.match(preserve, /uses: actions\/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7\.0\.2/);
  assert.match(preserve, /name: exact-sha-formal-verification-report-\$\{\{ github\.sha \}\}\n/);
  assert.match(preserve, /path: \$\{\{ runner\.temp \}\}\/site-behavior-lab-formal-verification-report\.json\n/);
  assert.match(preserve, /if-no-files-found: error\n\s+retention-days: 90\n/);
  const scripts = (JSON.parse(readFileSync(path.join(process.cwd(), "package.json"), "utf8")) as { scripts: Record<string, string> }).scripts;
  assert.equal(scripts["release:formal-verification-report"], "node scripts/formal-verification-report.mjs");
  assert.doesNotMatch(scripts["test:unit"], /release:formal-verification-report|formal-verification-report\.mjs/);
});

test("the attest job signs the formal verification report as a subject of its own, and keeps its bundle apart", () => {
  const download = stepOf(attestJob, "Download exact-SHA formal verification execution report");
  const validate = stepOf(attestJob, "Validate formal verification execution report subject");
  const attest = stepOf(attestJob, "Attest formal verification execution report");
  const collect = stepOf(attestJob, "Collect formal verification report attestation bundle");
  const preserve = stepOf(attestJob, "Preserve formal verification report attestation bundle");
  const subject = "\\$\\{\\{ runner\\.temp \\}\\}\\/site-behavior-lab-attestation-subjects\\/formal-verification";
  assert.match(download, /name: exact-sha-formal-verification-report-\$\{\{ github\.sha \}\}\n/);
  assert.match(download, new RegExp(`path: ${subject}\\n`));
  assert.match(validate, new RegExp(`FORMAL_VERIFICATION_REPORT_PATH: ${subject}\\/site-behavior-lab-formal-verification-report\\.json\\n`));
  assert.match(attest, /id: attest_formal_verification\n\s+uses: actions\/attest@1e69f48acb82d1966a394da916b4c1698aa569d6 # v4\.2\.2\n/);
  assert.match(attest, new RegExp(`subject-path: ${subject}\\/site-behavior-lab-formal-verification-report\\.json\\n`));
  assert.match(collect, /FORMAL_VERIFICATION_BUNDLE: \$\{\{ steps\.attest_formal_verification\.outputs\.bundle-path \}\}/);
  assert.match(collect, /test -s "\$FORMAL_VERIFICATION_BUNDLE"/);
  assert.match(collect, /bundle_dir="\$RUNNER_TEMP\/site-behavior-lab-formal-verification-attestation"\n/);
  assert.match(collect, /install -m 600 "\$FORMAL_VERIFICATION_BUNDLE" "\$bundle_dir\/formal-verification-report\.bundle\.json"/);
  assert.match(preserve, /name: exact-sha-formal-verification-attestation-\$\{\{ github\.sha \}\}\n/);
  assert.match(preserve, /path: \$\{\{ runner\.temp \}\}\/site-behavior-lab-formal-verification-attestation\/\n/);
  assert.match(preserve, /if-no-files-found: error\n\s+retention-days: 90\n/);
  for (const step of [download, validate, attest, collect, preserve]) assert.doesNotMatch(step, /continue-on-error|\n\s+if:/);
  const at = (name: string) => attestJob.indexOf(`      - name: ${name}\n`);
  assert.ok(at("Validate formal verification execution report subject") < at("Attest static evidence manifest"));
  assert.ok(at("Attest formal verification execution report") < at("Collect formal verification report attestation bundle"));
  assert.ok(at("Collect formal verification report attestation bundle") < at("Preserve formal verification report attestation bundle"));
  const bundles = stepOf(attestJob, "Collect attestation bundles and result references");
  assert.doesNotMatch(bundles, /formal-verification|FORMAL_VERIFICATION/);
  assert.equal((bundles.match(/install -m 600 /g) ?? []).length, 3);
});

test("the attest job's check of the formal verification report accepts the producer's bytes for this commit and nothing else", async (t) => {
  const step = stepOf(attestJob, "Validate formal verification execution report subject");
  const body = step.slice(step.indexOf("        run: |\n") + "        run: |\n".length);
  assert.ok(body.length > 0 && body.split("\n").every((line) => line === "" || line.startsWith("          ")), "the step's run block is not where this test reads it");
  const controller = body
    .split("\n")
    .map((line) => line.slice(10))
    .join("\n");
  const nativeImport = new Function("specifier", "return import(specifier)") as (specifier: string) => Promise<{
    buildFormalVerificationReport: (input: unknown) => Record<string, unknown>;
    serializeFormalVerificationReport: (report: unknown) => string;
  }>;
  const lib = await nativeImport(pathToFileURL(path.join(process.cwd(), "scripts/formal-verification-report-lib.mjs")).href);
  const commit = "a".repeat(40);
  const report = lib.buildFormalVerificationReport({
    commit,
    tree: "b".repeat(40),
    suites: [
      {
        id: "lib/fv-alpha.test.ts",
        counts: { tests: 1, passed: 1, failed: 0, cancelled: 0, skipped: 0, todo: 0, expectedFailures: 0, skippedSuites: 0, todoSuites: 0, failedSuites: 0 },
        tests: [{ name: "a property holds", outcome: "passed" }],
        variants: [{ variant: "one", property: "p", caughtBy: "p" }]
      }
    ]
  });
  const directory = mkdtempSync(path.join(os.tmpdir(), "attest-fv-subject-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, "site-behavior-lab-formal-verification-report.json");
  const check = (bytes: string, sha: string = commit) => {
    writeFileSync(file, bytes);
    return spawnSyncBounded("bash", ["-c", controller], {
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "", FORMAL_VERIFICATION_REPORT_PATH: file, GITHUB_SHA: sha },
      stdio: ["ignore", "pipe", "pipe"]
    });
  };
  const good = lib.serializeFormalVerificationReport(report);
  const accepted = check(good);
  assert.equal(accepted.status, 0, accepted.stderr);

  const refused = (bytes: string, message: RegExp, sha?: string) => {
    const result = check(bytes, sha);
    assert.notEqual(result.status, 0, `accepted: ${message}`);
    assert.match(result.stderr, message);
  };
  refused(good, new RegExp(`Formal verification report identifies ${commit}, expected ${"c".repeat(40)}`), "c".repeat(40));
  refused(lib.serializeFormalVerificationReport({ ...report, source: { commit, tree: "not-a-tree" } }), /Formal verification report identifies no valid source tree/);
  refused(JSON.stringify(report), /Formal verification report is not canonical JSON/);
  refused(`${good}\n`, /Formal verification report is not canonical JSON/);
  refused(`\uFEFF${good}`, /SyntaxError|Formal verification report is not canonical JSON/);
  refused(lib.serializeFormalVerificationReport({ ...report, artifactKind: "exact-source-and-tested-artifact-manifest" }), /not the expected artifact kind and version/);
  refused(lib.serializeFormalVerificationReport({ ...report, schemaVersion: 1 }), /not the expected artifact kind and version/);
  refused(lib.serializeFormalVerificationReport({ ...report, schemaVersion: 3 }), /not the expected artifact kind and version/);
  refused(lib.serializeFormalVerificationReport({ ...report, suites: [] }), /Formal verification report names no suite/);
  refused(lib.serializeFormalVerificationReport({ ...report, source: {} }), /Formal verification report identifies no commit, expected /);
  refused("not json\n", /SyntaxError/);
  const empty = check("");
  assert.notEqual(empty.status, 0);
  assert.equal(empty.stderr, "");
});

test("npm audit is online, fail-closed, and emits validated JSON", () => {
  const start = supplyChainJob.indexOf("- name: Audit npm dependencies against the live registry");
  const end = supplyChainJob.indexOf("- name: Audit Rust dependencies", start);
  const step = supplyChainJob.slice(start, end);

  assert.match(step, /id: npm_audit\n\s+continue-on-error: true/);
  assert.match(step, /NPM_CONFIG_OFFLINE: "false"/);
  assert.match(step, /NPM_CONFIG_PREFER_OFFLINE: "false"/);
  assert.match(step, /NPM_CONFIG_PREFER_ONLINE: "true"/);
  assert.match(step, /npm ping --registry=https:\/\/registry\.npmjs\.org\//);
  assert.match(step, /npm audit \\\n[\s\S]*--json/);
  assert.match(step, /--audit-level=low/);
  assert.match(step, /--package-lock-only/);
  assert.match(step, /--ignore-scripts/);
  assert.match(step, /--registry=https:\/\/registry\.npmjs\.org\//);
  assert.match(step, /npm-audit\.json/);
  assert.match(step, /JSON\.parse/);
  assert.match(step, /exit "\$audit_status"/);
  assert.doesNotMatch(step, /--offline|NPM_CONFIG_OFFLINE: "true"/);
});

test("deterministic third-party and WASM integrity contracts are blocking gates", () => {
  assert.match(
    supplyChainJob,
    /- name: Install locked dependencies\n\s+id: supply_chain_npm_ci\n\s+continue-on-error: true\n\s+run: npm ci --ignore-scripts/
  );
  assert.match(
    supplyChainJob,
    /- name: Verify third-party supply-chain inventory\n\s+id: third_party_supply_chain\n\s+continue-on-error: true\n\s+run: npm run supply-chain:third-party:check/
  );
  assert.match(
    supplyChainJob,
    /status=blocked integrity\/provenance[\s\S]*- name: Verify vendored WASM static integrity contract\n\s+id: wasm_static_integrity\n\s+continue-on-error: true\n\s+run: npm run wasm:verify-reproducibility/
  );
  assert.match(supplyChainJob, /It intentionally does not claim local rebuild byte parity/);
});

test("RustSec audit uses an exact tool and a per-run fresh advisory database", () => {
  const start = supplyChainJob.indexOf("- name: Audit Rust dependencies against a fresh RustSec database");
  const end = supplyChainJob.indexOf("- name: Scan repository and container configuration", start);
  const step = supplyChainJob.slice(start, end);

  assert.match(step, /id: cargo_audit\n\s+continue-on-error: true/);
  assert.match(step, /rustsec-advisory-db-\$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}/);
  assert.match(step, /test ! -e "\$RUSTSEC_DB"/);
  const kernel = readFileSync(".github/workflows/trust-kernel.yml", "utf8").split("\n  trust-kernel-audit:")[1];
  const pin = JSON.parse(readFileSync("tools/cargo-audit.json", "utf8"));
  assert.equal(pin.directory, "cargo-audit-0.23.0");
  assert.equal(pin.url, `https://static.crates.io/crates/cargo-audit/${pin.directory}.crate`);
  for (const job of [step, kernel]) {
    assert.match(job, /node scripts\/install-cargo-audit\.mjs "\$tools"/);
    assert.match(job, /auditor="\$tools\/bin\/cargo-audit"/);
    assert.match(job, /cargo-audit-audit 0\.23\.0/);
    assert.match(job, /--file tools\/trust-kernel\/Cargo\.lock\s+\\\s+--deny warnings/);
    assert.doesNotMatch(job.replace(/^\s*#.*$/gm, ""), /--ignore\b|--no-yanked|--no-fetch|--stale/);
  }
  const install = readFileSync("scripts/install-cargo-audit.mjs", "utf8");
  assert.match(install, /prepareToolSource\(readPin\("cargo-audit\.json"\), root\)/);
  assert.match(install, /"cargo", \["install", "--locked", "--path", source/);
  assert.match(step, /--include-bindgen-lock/);
  assert.match(step, /for tool in cargo-audit wasm-bindgen-cli; do/);
  assert.match(step, /--file "\$tools\/\$tool\.lock" --deny yanked --format json/);
  assert.match(step, /> "\$report" \|\| audit_status=1/);
  assert.match(kernel, /--file "\$tools\/cargo-audit\.lock" --deny yanked/);
  assert.match(step, /--url https:\/\/github\.com\/RustSec\/advisory-db\.git/);
  assert.match(step, /--file tools\/adblock-wasm\/Cargo\.lock\s+\\\s+--deny warnings/);
  assert.match(step, /--format json/);
  assert.match(step, /cargo-audit\.json/);
  assert.match(step, /cargo-audit-trust-kernel\.json/);
  assert.match(step, /JSON\.parse/);
  assert.match(step, /exit "\$audit_status"/);
});

test("a bound candidate installs the locked host compiler before the image build proof", () => {
  const step = imageSourceJob.split("      - name: Resolve exact container build inputs\n")[1]?.split("\n      - name:")[0];
  assert.ok(step);
  assert.match(step, /set -euo pipefail/);
  assert.match(step, /if \[\[ -f research\/measurement-candidate-binding\.json \]\]; then\s+npm ci --ignore-scripts --include=dev --no-audit --no-fund\s+fi\s+proof=\$\(node scripts\/measurement-candidate-build-proof\.mjs\)/);
});

test("both container build jobs use the reviewed Buildx and BuildKit image", () => {
  const image = "moby/buildkit:v0.35.2@sha256:806a47f64ca083ba5729962932a9a5221cce2caf09948e20e671161835091f0c";
  for (const job of [imageSourceJob, dockerJob]) {
    const steps = job.split("\n      - name: ").filter((step) => step.includes("uses: docker/setup-buildx-action@"));
    assert.equal(steps.length, 1);
    assert.match(steps[0], /^ +version: v0\.39\.1$/m);
    assert.ok(steps[0].split("\n").some((line) => line.trim() === `driver-opts: image=${image}`));
    assert.doesNotMatch(job, /scope=scanner-(?:runner-base-)?amd64-v1,/);
  }
});

test("each job installs Trivy once and only its verified binary is reused across scans", () => {
  const install = readFileSync("scripts/install-ci-trivy.sh", "utf8");
  assert.match(install, /set -euo pipefail/);
  assert.match(install, /--retry 1 --retry-delay 2 --retry-connrefused --connect-timeout 15 --max-time 150/);
  assert.match(install, /github\.com\/aquasecurity\/trivy\/releases\/download\/v0\.77\.0\//);
  assert.match(install, /archive=trivy_0\.77\.0_Linux-64bit\.tar\.gz/);
  assert.match(install, /archive_sha=c9504e6ff8184b91e8e7266c84ad8538f76347f1e5488e07cb083855883cd9a6/);
  assert.match(install, /binary_sha=ced1c210b96d6c27142c6d08b2abcd5a818cc3248c9d98deb23e8f93ed39ac37/);
  const commands = ["curl --fail", "sha256sum --check -", "tar -xOzf", "sha256sum --check -", "chmod 500 trivy", "GITHUB_OUTPUT"];
  let cursor = 0;
  for (const command of commands) {
    const next = install.indexOf(command, cursor);
    assert.ok(next >= cursor, command);
    cursor = next + command.length;
  }
  for (const [job, count] of [[supplyChainJob, 1], [dockerJob, 3]] as const) {
    const setup = "id: trivy_install\n        run: bash scripts/install-ci-trivy.sh";
    assert.equal(job.split(setup).length, 2);
    const steps = job.split("\n      - name:").filter(step => step.includes("uses: aquasecurity/trivy-action@"));
    assert.equal(steps.length, count);
    for (const step of steps) {
      assert.ok(job.indexOf(setup) < job.indexOf(step));
      assert.match(step, /TRIVY_CMD: \$\{\{ steps\.trivy_install\.outputs\.executable \}\}/);
      assert.match(step, /skip-setup-trivy: "true"/);
      assert.match(step, /cache: "false"/);
      assert.doesNotMatch(step, /^\s*(?:skip-db-update|skip-java-db-update|TRIVY_SKIP_DB_UPDATE):/m);
    }
  }
});

test("a failed download or a changed archive exposes no Trivy path to the next step", t => {
  const temp = mkdtempSync(path.join(os.tmpdir(), "sbl-trivy-test-"));
  t.after(() => rmSync(temp, { force: true, recursive: true }));
  const output = path.join(temp, "outputs");
  writeFileSync(output, "");
  const controller = [
    'curl() {',
    '  if [[ "$FAILED" == 1 ]]; then return 28; fi',
    '  while [[ "$#" -gt 1 ]]; do',
    '    if [[ "$1" == --output ]]; then echo invalid > "$2"; return 0; fi',
    '    shift',
    '  done',
    '  return 1',
    '}',
    'tar() { echo "unexpected extraction" >> "$GITHUB_OUTPUT"; return 1; }',
    'source scripts/install-ci-trivy.sh'
  ].join("\n");
  for (const failed of ["1", "0"]) {
    const result = spawnSyncBounded("bash", ["--noprofile", "--norc", "-c", controller], {
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "", RUNNER_TEMP: temp, GITHUB_OUTPUT: output, FAILED: failed },
      stdio: ["ignore", "pipe", "pipe"]
    });
    if (failed === "1") assert.equal(result.status, 28);
    else {
      assert.notEqual(result.status, 0);
      assert.match(result.stdout + result.stderr, /FAILED|did not match|checksum mismatch/i);
    }
    assert.equal(readFileSync(output, "utf8"), "");
  }
});

test("Trivy is immutable, exact-versioned, fresh, and scans deployable configuration", () => {
  const start = supplyChainJob.indexOf("- name: Scan repository and container configuration with Trivy");
  const end = supplyChainJob.indexOf("- name: Preserve supply-chain security reports", start);
  const steps = supplyChainJob.slice(start, end);

  assert.match(steps, /id: trivy_scan\n\s+continue-on-error: true/);
  assert.match(
    steps,
    /uses: aquasecurity\/trivy-action@ed142fd0673e97e23eac54620cfb913e5ce36c25 # v0\.36\.0/
  );
  assert.match(steps, /version: v0\.77\.0\n/);
  assert.match(steps, /scan-type: fs/);
  assert.match(steps, /scan-ref: \./);
  assert.match(steps, /scanners: vuln,secret,misconfig/);
  assert.match(steps, /format: json/);
  assert.match(steps, /trivy-filesystem\.json/);
  assert.match(steps, /exit-code: "1"/);
  assert.match(steps, /severity: HIGH,CRITICAL/);
  assert.match(steps, /ignore-unfixed: "false"/);
  assert.match(steps, /cache: "false"/);
  assert.match(steps, /cache-dir: \$\{\{ runner\.temp \}\}\/trivy-cache/);
  assert.match(steps, /id: trivy_report\n\s+if: always\(\)\n\s+continue-on-error: true/);
  assert.match(steps, /test -s "\$SUPPLY_CHAIN_REPORT_DIR\/trivy-filesystem\.json"/);
  assert.match(steps, /JSON\.parse/);
});

test("all machine-readable reports upload on failure before outcomes are enforced", () => {
  const start = supplyChainJob.indexOf("- name: Preserve supply-chain security reports");
  const steps = supplyChainJob.slice(start);

  assert.match(steps, /id: supply_chain_report_upload\n\s+if: always\(\)/);
  assert.match(
    steps,
    /uses: actions\/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7\.0\.2/
  );
  assert.match(steps, /path: \$\{\{ runner\.temp \}\}\/site-behavior-lab-supply-chain\//);
  assert.match(steps, /if-no-files-found: error/);
  assert.match(steps, /retention-days: 90/);
  assert.match(steps, /- name: Enforce all supply-chain security gates\n\s+if: always\(\)/);
  assertEnforcement(supplyChainJob, "Enforce all supply-chain security gates", {
    NPM_CI_OUTCOME: "supply_chain_npm_ci",
    THIRD_PARTY_OUTCOME: "third_party_supply_chain",
    WASM_STATIC_INTEGRITY_OUTCOME: "wasm_static_integrity",
    NPM_AUDIT_OUTCOME: "npm_audit",
    CARGO_AUDIT_OUTCOME: "cargo_audit",
    TRIVY_SCAN_OUTCOME: "trivy_scan",
    TRIVY_REPORT_OUTCOME: "trivy_report",
    REPORT_UPLOAD_OUTCOME: "supply_chain_report_upload"
  });
});

test("runner OS findings stop the Docker job before application compilation", () => {
  const refresh = dockerJob.indexOf("- name: Refresh the runner-base layer cache");
  const scan = dockerJob.indexOf("id: trivy_base");
  const upload = dockerJob.indexOf("- name: Preserve failed runner scan");
  const download = dockerJob.indexOf("- name: Download the exact source image");
  const compile = dockerJob.indexOf("- name: Build the compiled stage");
  assert.ok(0 < refresh && refresh < scan && scan < upload && upload < download && download < compile);
  assert.match(dockerJob.slice(refresh, scan), /target: runner-base\s+load: true\s+tags: site-behavior-lab:runner-base\s+push: false/);
  const check = dockerJob.slice(scan, upload);
  assert.doesNotMatch(check, /continue-on-error|skip-db-update/);
  assert.match(check, /version: v0\.77\.0\s+scan-type: image\s+image-ref: site-behavior-lab:runner-base\s+scanners: vuln\s+vuln-type: os/);
  assert.match(check, /trivy-runner-base\.json\s+exit-code: "1"\s+severity: HIGH,CRITICAL\s+ignore-unfixed: "false"\s+cache: "false"/);
  assert.match(check, /cache-dir: \$\{\{ runner\.temp \}\}\/trivy-base-cache/);
  assert.match(dockerJob.slice(upload, download), /failure\(\) && steps.trivy_base.outcome == 'failure'[\s\S]+trivy-runner-base\.json/);
  assert.equal(dockerJob.split("if: always() && steps.trivy_base.outcome == 'success'").length - 1, 5);
});

test("a failed Ubuntu scan can only request a new CI attempt through an isolated job", () => {
  const proof = dockerJob.slice(dockerJob.indexOf("- name: Compare installed packages with Ubuntu releases"));
  assert.match(proof, /failure\(\) && \(steps.trivy_base.outcome == 'failure'[\s\S]+steps.trivy_image_scan.outcome == 'failure'/);
  assert.match(proof, /trivy-ubuntu-status\.mjs "\$RUNNER_TEMP\/trivy-runner-base\.json" site-behavior-lab:runner-base/);
  assert.match(proof, /trivy-ubuntu-status\.mjs "\$RUNNER_TEMP\/trivy-container-image\.json" site-behavior-lab:smoke/);
  assert.match(proof, /Confirm Ubuntu fix pending fresh Trivy data\s+if: >-\s+failure\(\) && github.event_name == 'push' && github.ref == 'refs\/heads\/main' &&\s+steps.ubuntu_status.outputs.eligible == 'true'/);
  assert.doesNotMatch(proof, /uses:|secrets\.|actions: write/);
  const retry = readFileSync(".github/workflows/retry-container-security.yml", "utf8");
  const [inspect, write] = retry.split("\n  retry:");
  assert.match(inspect, /actions: read[\s\S]+persist-credentials: false[\s\S]+node scripts\/trivy-retry\.mjs/);
  assert.doesNotMatch(inspect, /actions: write/);
  assert.match(write, /needs: inspect\s+if: needs.inspect.outputs.run_id != ''/);
  assert.match(write, /actions: write[\s\S]+\.run_attempt == \(env.ATTEMPT \| tonumber\)[\s\S]+git\/ref\/heads\/main[\s\S]+gh api --method POST "\$run\/rerun"/);
  assert.doesNotMatch(write, /uses:|checkout|artifact|node |git push/);
  assert.doesNotMatch(retry, /secrets\.|contents: write|pull_request|workflow_dispatch/);
});

test("the smoke-tested container image keeps its fresh blocking vulnerability gate", () => {
  const smoke = dockerJob.indexOf("npm run test:smoke:docker");
  const scanStart = dockerJob.indexOf("- name: Scan smoke-tested container image with Trivy");
  const scanEnd = dockerJob.indexOf("- name: Validate Trivy container machine-readable report", scanStart);
  const scan = dockerJob.slice(scanStart, scanEnd);
  const reportStart = scanEnd;
  const reportEnd = dockerJob.indexOf(
    "- name: Inventory smoke-tested container OS-package licenses with Trivy",
    reportStart
  );
  const report = dockerJob.slice(reportStart, reportEnd);
  const evidence = dockerJob.indexOf("- name: Record exact-SHA container build evidence");
  assert.ok(smoke < scanStart && scanStart < evidence);

  assert.match(scan, /id: trivy_image_scan\n\s+continue-on-error: true/);
  assert.match(
    scan,
    /uses: aquasecurity\/trivy-action@ed142fd0673e97e23eac54620cfb913e5ce36c25 # v0\.36\.0/
  );
  assert.match(scan, /version: v0\.77\.0\n/);
  assert.match(scan, /scan-type: image/);
  assert.match(scan, /image-ref: site-behavior-lab:smoke/);
  assert.match(scan, /scanners: vuln/);
  assert.match(scan, /format: json/);
  assert.match(scan, /output: \$\{\{ runner\.temp \}\}\/trivy-container-image\.json/);
  assert.match(scan, /exit-code: "1"/);
  assert.match(scan, /severity: HIGH,CRITICAL/);
  assert.match(scan, /ignore-unfixed: "false"/);
  assert.match(scan, /cache: "false"/);
  assert.match(scan, /cache-dir: \$\{\{ runner\.temp \}\}\/trivy-cache/);
  assert.match(dockerJob, /Both[\s\S]*fixed and unfixed HIGH\/CRITICAL findings are blocking/);
  assert.match(report, /id: trivy_image_report\n\s+if: always\(\) && steps\.trivy_base\.outcome == 'success'\n\s+continue-on-error: true/);
});

test("exact-image OS licenses are normalized, review-bound, preserved, and independently attested", () => {
  const licenseStart = dockerJob.indexOf(
    "- name: Inventory smoke-tested container OS-package licenses with Trivy"
  );
  const licenseEnd = dockerJob.indexOf(
    "- name: Validate Trivy container license inventory report",
    licenseStart
  );
  const licenseScan = dockerJob.slice(licenseStart, licenseEnd);
  const licenseReportEnd = dockerJob.indexOf(
    "- name: Record exact-SHA container build evidence",
    licenseEnd
  );
  const licenseReport = dockerJob.slice(licenseEnd, licenseReportEnd);
  const evidence = dockerJob.indexOf("- name: Record exact-SHA container build evidence");
  const normalize = dockerJob.indexOf("- name: Normalize exact-image OS-package license inventory");
  const review = dockerJob.indexOf("- name: Verify exact-image package review coverage");
  const evidenceUpload = dockerJob.indexOf("- name: Preserve exact-SHA container build evidence");
  const rawUpload = dockerJob.indexOf("- name: Preserve raw container security reports");
  const enforce = dockerJob.indexOf("- name: Enforce container security and package-evidence gates");

  assert.ok(
    licenseStart < evidence &&
      evidence < normalize &&
      normalize < review &&
      review < evidenceUpload &&
      evidenceUpload < rawUpload &&
      rawUpload < enforce
  );
  assert.equal(
    (
      dockerJob.match(
        /uses: aquasecurity\/trivy-action@ed142fd0673e97e23eac54620cfb913e5ce36c25 # v0\.36\.0/g
      ) ?? []
    ).length,
    3
  );
  assert.match(licenseScan, /id: trivy_image_license_scan\n\s+continue-on-error: true/);
  assert.match(licenseScan, /version: v0\.77\.0\n/);
  assert.match(attestJob, /inventory\?\.scanner\?\.version !== "0\.77\.0"/);
  assert.match(licenseScan, /scan-type: image/);
  assert.match(licenseScan, /image-ref: site-behavior-lab:smoke/);
  assert.match(licenseScan, /scanners: license/);
  assert.match(licenseScan, /vuln-type: os/);
  assert.match(licenseScan, /list-all-pkgs: "true"/);
  assert.match(licenseScan, /format: json/);
  assert.match(
    licenseScan,
    /output: \$\{\{ runner\.temp \}\}\/trivy-container-image-licenses\.json/
  );
  assert.match(licenseScan, /exit-code: "0"/);
  assert.match(licenseScan, /severity: UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL/);
  assert.match(licenseScan, /cache: "false"/);
  assert.match(
    licenseScan,
    /cache-dir: \$\{\{ runner\.temp \}\}\/trivy-license-cache/
  );
  assert.match(
    licenseReport,
    /id: trivy_image_license_report\n\s+if: always\(\) && steps\.trivy_base\.outcome == 'success'\n\s+continue-on-error: true/
  );
  assert.match(
    dockerJob,
    /npm run supply-chain:container-inventory --[\s\S]*--trivy-report "\$RUNNER_TEMP\/trivy-container-image-licenses\.json"[\s\S]*--container-evidence "\$RUNNER_TEMP\/site-behavior-lab-container-release-evidence\.json"[\s\S]*--source-commit "\$GITHUB_SHA"[\s\S]*--output "\$RUNNER_TEMP\/site-behavior-lab-container-package-inventory\.json"/
  );
  assert.match(
    dockerJob,
    /npm run supply-chain:container-reviews:check --[\s\S]*--inventory "\$RUNNER_TEMP\/site-behavior-lab-container-package-inventory\.json"/
  );
  assert.match(
    dockerJob,
    /name: exact-sha-container-evidence-\$\{\{ github\.sha \}\}[\s\S]*site-behavior-lab-container-release-evidence\.json[\s\S]*site-behavior-lab-container-package-inventory\.json/
  );
  assert.match(
    dockerJob,
    /name: container-security-\$\{\{ github\.sha \}\}[\s\S]*trivy-container-image\.json[\s\S]*trivy-container-image-licenses\.json/
  );
  const notices = dockerJob.slice(dockerJob.indexOf("- name: Record installed OS package notice hashes"), evidenceUpload);
  assert.match(notices, /docker run --rm --pull never --network none --read-only --cap-drop ALL/);
  assert.match(notices, /--security-opt no-new-privileges --user pwuser --entrypoint node -i "\$image_id"/);
  assert.match(notices, /< scripts\/container-image-package-notices\.mjs > "\$notices"/);
  assert.ok(notices.includes("identities == ($inventory[0] | identities)"));
  assert.ok(dockerJob.slice(rawUpload, enforce).includes("/container-package-notices.json"));
  assert.match(dockerJob, /id: trivy_image_report_upload\n\s+if: always\(\)/);
  assert.match(
    dockerJob,
    /uses: actions\/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7\.0\.2/
  );
  assert.match(dockerJob, /if-no-files-found: error/);
  assert.match(
    dockerJob,
    /- name: Enforce container security and package-evidence gates\n\s+if: always\(\)/
  );
  const outcomes = {
    TRIVY_IMAGE_SCAN_OUTCOME: "trivy_image_scan",
    TRIVY_IMAGE_REPORT_OUTCOME: "trivy_image_report",
    TRIVY_IMAGE_LICENSE_SCAN_OUTCOME: "trivy_image_license_scan",
    TRIVY_IMAGE_LICENSE_REPORT_OUTCOME: "trivy_image_license_report",
    CONTAINER_PACKAGE_INVENTORY_OUTCOME: "container_package_inventory",
    CONTAINER_PACKAGE_REVIEWS_OUTCOME: "container_package_reviews",
    CONTAINER_EVIDENCE_UPLOAD_OUTCOME: "container_evidence_upload",
    TRIVY_IMAGE_UPLOAD_OUTCOME: "trivy_image_report_upload"
  };
  assertEnforcement(dockerJob, "Enforce container security and package-evidence gates", outcomes);
});

function assertEnforcement(job: string, name: string, outcomes: Record<string, string>) {
  const block = job.split("\n      - name: ").find(step => step.startsWith(name + "\n"));
  assert.ok(block, name);
  const bindings = Object.fromEntries([...block.matchAll(/^          (\w+_OUTCOME): \$\{\{ steps\.(\w+)\.outcome \}\}$/gm)]
    .map(match => [match[1], match[2]]));
  assert.deepEqual(bindings, outcomes);
  for (const step of Object.values(outcomes)) assert.ok(job.includes(`\n        id: ${step}\n`), step);
  const shell = block.split("        run: |\n")[1]?.replace(/^ {10}/gm, "");
  assert.ok(shell?.startsWith("set -euo pipefail\n"), name);
  const variables = Object.keys(outcomes);
  for (const failed of [null, ...variables]) {
    const env = Object.fromEntries(variables.map(key => [key, key === failed ? "failure" : "success"]));
    const result = spawnSyncBounded("bash", ["--noprofile", "--norc", "-c", shell], { encoding: "utf8", env });
    assert.equal(result.status, failed ? 1 : 0, `${name} (${failed ?? "success"}): ${result.stderr}`);
    if (failed) assert.match(result.stdout, /finished with failure\./);
  }
}

test("every CI Node job verifies the exact reviewed Node and npm runtime", () => {
  const setupCount = (workflow.match(/uses: actions\/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce/g) ?? []).length;
  assert.equal(setupCount, 10);
  assert.equal((workflow.match(/node-version: 26\.15\.1/g) ?? []).length, setupCount);
  assert.equal((workflow.match(/test "\$\(node --version\)" = "v26\.15\.1"/g) ?? []).length, setupCount);
  assert.equal((workflow.match(/test "\$\(npm --version\)" = "11\.21\.3"/g) ?? []).length, setupCount);
});

// @typescript/typescript6 brings @typescript/old (TypeScript 6), and npm links
// its tsc into node_modules/.bin ahead of TypeScript 7's, so a bare `tsc` or
// `npx tsc` runs TypeScript 6 and passes silently. Every compile must name the
// TypeScript 7 compiler by its path.
test("every TypeScript compile runs the TypeScript 7 compiler by path, never the tsc shortcut", () => {
  const read = (file: string) => readFileSync(path.join(process.cwd(), file), "utf8");
  // A shell command: tsc as a word of its own, with or without arguments, after
  // npx, npm exec or any runner, and inside quotes.
  const bare = /(?:^|[\s&;|("'`])tsc(?:\.cmd)?(?=$|[\s&;|)"'`])/;
  const binLink = /\.bin["'`]?\s*,\s*["'`](?:tsc|tsc\.cmd)["'`]|\.bin\/tsc\b/;
  // In code, the shortcut is a child process that starts it: a command string
  // that begins with it, or a package runner given it as an argument, even
  // when the argument list spans lines. Applying `bare` to code would flag
  // the right compiler, whose path ends in "bin", "tsc". Check the commands
  // we print for operators separately below.
  const spawnsShortcut = [
    /\b(?:exec|execSync|execFile|execFileSync|spawn|spawnSync)\(\s*["'`](?:(?:npx|npm\s+exec|pnpm\s+exec|yarn)\s+(?:-\S+\s+)*)?tsc(?:\.cmd)?(?=["'`\s])/g,
    /\b(?:execFile|execFileSync|spawn|spawnSync)\(\s*["'`](?:npx|npm|pnpm|yarn)(?:\.cmd)?["'`]\s*,\s*\[[^\]]*?["'`]tsc(?:\.cmd)?["'`]/g
  ];
  const isComment = (line: string) => /^\s*(?:#|\/\/|\*|\/\*)/.test(line);
  const offenders: string[] = [];

  const scripts = (JSON.parse(read("package.json")) as { scripts: Record<string, string> }).scripts;
  assert.ok(Object.keys(scripts).length > 20, "the package scripts are read");
  assert.ok(scripts.typecheck.includes("node node_modules/typescript/bin/tsc"), "typecheck names the TypeScript 7 compiler");
  for (const [name, command] of Object.entries(scripts)) {
    if (bare.test(command) || binLink.test(command)) offenders.push(`package.json scripts.${name}`);
  }

  const workflowDir = ".github/workflows";
  const workflows = readdirSync(path.join(process.cwd(), workflowDir)).filter((file) => /\.ya?ml$/.test(file));
  assert.ok(workflows.includes("ci.yml"), "the workflows are read");
  for (const file of [...workflows.map((name) => `${workflowDir}/${name}`), "action.yml"]) {
    read(file).split("\n").forEach((line, index) => {
      if (!isComment(line) && (bare.test(line) || binLink.test(line))) offenders.push(`${file}:${index + 1}`);
    });
  }

  const codeFiles = [
    ...readdirSync(path.join(process.cwd(), "bin")).map((name) => `bin/${name}`),
    ...readdirSync(path.join(process.cwd(), "scripts")).map((name) => `scripts/${name}`)
  ].filter((file) => /\.(?:mjs|cjs|js)$/.test(file) && !/\.test\.(?:mjs|cjs|js)$/.test(file));
  assert.ok(codeFiles.includes("bin/sbl.mjs"), "the command-line launcher is read");
  for (const file of codeFiles) {
    const text = read(file);
    const lines = text.split("\n");
    lines.forEach((line, index) => {
      if (!isComment(line) && binLink.test(line)) offenders.push(`${file}:${index + 1}`);
    });
    for (const pattern of spawnsShortcut) {
      for (const match of text.matchAll(pattern)) {
        const index = text.slice(0, match.index).split("\n").length - 1;
        if (!isComment(lines[index])) offenders.push(`${file}:${index + 1}`);
      }
    }
  }

  assert.deepEqual(offenders, [], "a compile reaches the tsc shortcut, which is TypeScript 6");
});

test("compile hints in the scripts and TLA+ instructions avoid the TypeScript 6 shortcut", () => {
  const scripts = readdirSync(path.join(process.cwd(), "scripts"))
    .filter((file) => /\.[cm]?js$/.test(file))
    .map((file) => `scripts/${file}`);
  // Include test launchers, comments and diagnostics. A user copying a hint
  // must run the same compiler as CI, even if no process executes it here.
  for (const file of [...scripts, "specs/README.md"]) {
    const text = readFileSync(path.join(process.cwd(), file), "utf8");
    assert.doesNotMatch(text, /\b(?:npx|npm\s+exec)\s+(?:--\s+)?tsc\b|\.bin\/tsc\s+(?:-p|--project)\b/, file);
  }
});

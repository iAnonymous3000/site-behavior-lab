import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { reportV3Digest, serializePublicSeedReportV3 } from "./v3/redaction";
import { buildArmSummaryV3 } from "./v3/scanner/summary";
import { openNodeSqliteReportIndex } from "./v3/storage/report-index";
import { test } from "node:test";
import { planVisitArmsV3 } from "./v3/visit-plan";
import { makeSyntheticReportV3 } from "./v3-test-fixtures";

const root = process.cwd();

function source(relative: string): string {
  return readFileSync(path.join(root, relative), "utf8");
}

test("static Pages publication runs the exact historical remediation check before publishing", () => {
  const pagesBuilder = source("scripts/build-github-pages.mjs");
  assert.equal(pagesBuilder.includes('"reports:remediate", "--", "--check"'), true, "scripts/build-github-pages.mjs");
});

test("historical publication artifact validator pairs report JSON and provenance sidecars", () => {
  const artifact = source("lib/report-publication-artifact.ts");
  assert.match(artifact, /const sidecarRelative = `reports\/\$\{id\}\.provenance\.json`/);
  assert.match(artifact, /Publication artifact report and sidecar ids do not pair exactly/);
  assert.match(artifact, /await writeNewFileDurably\(sidecarPath, sidecar\)/);
});

test("official actions are pinned to reviewed Node-24-compatible releases", () => {
  const approvedPins = new Map([
    ["actions/checkout", "3d3c42e5aac5ba805825da76410c181273ba90b1"],
    ["actions/create-github-app-token", "f418cff399f7aef4c2f0ad47e25ca7a6abbdd6fc"],
    ["actions/setup-node", "8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce"],
    ["actions/upload-artifact", "cf430e030ddbb5b0abf93d22962f4752f3646cd9"]
  ]);
  const workflowsDir = path.join(root, ".github", "workflows");
  const files = [
    ...readdirSync(workflowsDir)
      .filter((entry) => entry.endsWith(".yml"))
      .map((entry) => path.join(".github", "workflows", entry)),
    "action.yml"
  ];
  const pinsChecked = new Map<string, number>();
  for (const name of files) {
    const contents = source(name);
    for (const match of contents.matchAll(
      /uses:\s*(actions\/(?:checkout|create-github-app-token|setup-node|upload-artifact))@([^\s#]+)/g
    )) {
      const [, action, ref] = match;
      assert.equal(ref, approvedPins.get(action), `${name}: ${action}`);
      pinsChecked.set(name, (pinsChecked.get(name) ?? 0) + 1);
    }
  }
  assert.ok(
    (pinsChecked.get("action.yml") ?? 0) > 0,
    "action.yml pins no official action, so this check reads nothing there"
  );
});

test("Dependabot covers every tracked dependency ecosystem at its manifest path", () => {
  const config = source(".github/dependabot.yml");
  const configuredPaths = [...config.matchAll(/- package-ecosystem: "([^"]+)"\n\s+directory: "([^"]+)"/g)].map(
    ([, ecosystem, directory]) => [ecosystem, directory]
  );

  assert.deepEqual(configuredPaths, [
    ["npm", "/"],
    ["cargo", "/tools/adblock-wasm"],
    ["cargo", "/tools/trust-kernel"],
    ["docker", "/"],
    ["github-actions", "/"]
  ]);
  assert.equal(config.match(/interval: "weekly"/g)?.length, configuredPaths.length);
});

test("automation logs do not print raw local input paths or filter rules", () => {
  const pageGraph = source("lib/pagegraph-corpus-cli.ts");
  assert.equal(pageGraph.includes("path.basename(file)"), false);
  assert.equal(pageGraph.includes("JSON.stringify(options.rule)"), false);
});

test("public v3 seeding defaults to 28 curated homepages and preserves explicit and runtime limits", async () => {
  const { parseArgs, resolveTargets } = require(path.join(root, "scripts/seed-v3-corpus.mjs"));
  const targets = (...args: string[]): Promise<string[]> => resolveTargets(parseArgs(args));
  const curated = await targets("--public-seed");
  assert.equal(curated.length, 28);
  assert.equal(new Set(curated).size, 28);
  const catalog: { sites: Array<{ domain: string; url: string }> } = JSON.parse(source("public/corpus-seed-sites.json"));
  const historical = new Map(catalog.sites.map(site => [site.domain, site.url]));
  assert.deepEqual(curated.slice(20), [
    "debian.org", "python.org", "eff.org", "creativecommons.org", "gutenberg.org", "ietf.org", "gov.uk", "xkcd.com"
  ].map(domain => historical.get(domain)));
  assert.deepEqual(await targets("--public-seed", "--limit", "20"), curated.slice(0, 20));
  assert.equal((await targets("--featured")).length, 20);
  const urls = Array.from({ length: 51 }, (_, i) => "https://test-" + i + ".example/");
  const custom = urls.flatMap(url => ["--url", url]);
  assert.deepEqual(await targets("--public-seed", ...custom), urls.slice(0, 20));
  assert.deepEqual(await targets("--public-seed", "--limit", "51", ...custom), urls.slice(0, 50));

  const workflow = source(".github/workflows/seed-v3-corpus.yml");
  assert.match(workflow, /limit:\n[^\n]+\n\s+required: false\n\s+default: "28"/);
  assert.match(workflow, /SEED_LIMIT: \$\{\{ github\.event\.inputs\.limit \|\| '28' \}\}/);
  assert.match(workflow, /node scripts\/seed-v3-corpus\.mjs --public-seed --limit "\$SEED_LIMIT"/);
});

test("artifact-only dispatch keeps offline v3 validation and skips the repository writes", () => {
  const workflow = source(".github/workflows/seed-v3-corpus.yml");
  assert.match(workflow, /artifact_only:\n[^\n]+\n\s+required: false\n\s+default: false\n\s+type: boolean/);
  const publish = workflow.indexOf("      - name: Open pull request if public/v3 changed\n");
  assert.ok(publish > 0);
  const validation = workflow.slice(0, publish);
  const writes = workflow.slice(publish);
  assert.match(validation, /persist-credentials: \$\{\{ github\.event_name != 'workflow_dispatch' \|\| !inputs\.artifact_only \}\}/);
  assert.doesNotMatch(validation, /if: .*artifact_only|git push|gh pr create/);
  assert.match(validation, /node bin\/sbl\.mjs verify/);
  assert.match(validation, /actions\/upload-artifact@/);
  assert.match(validation, /node scripts\/validate-v3-seed\.mjs/);
  const gate = source("scripts/validate-v3-seed.mjs");
  assert.match(gate, /if \(totalBytes > 25 \* 1024 \* 1024\)/);
  assert.match(gate, /if \(Buffer\.byteLength\(snapshotRaw, "utf8"\) > 1024 \* 1024\)/);
  assert.match(writes, /^.*\n        if: github\.event_name != 'workflow_dispatch' \|\| !inputs\.artifact_only\n/);
  assert.match(writes, /git push origin/);
  assert.match(writes, /gh pr create/);
});

test("scheduled v3 corpus refresh isolates untrusted scanning, keeps the Chromium sandbox enabled, and proposes updates via PR", () => {
  const workflow = source(".github/workflows/seed-v3-corpus.yml");
  const scanStart = workflow.indexOf("\n  seed-v3-corpus:");
  const proposeStart = workflow.indexOf("\n  propose-update:");
  assert.ok(scanStart >= 0 && proposeStart > scanStart);
  const scanJob = workflow.slice(scanStart, proposeStart);
  const proposeJob = workflow.slice(proposeStart);

  // Untrusted scanning stays strictly read-only with Chromium sandbox enabled.
  assert.match(scanJob, /permissions:\n\s+contents: read/);
  assert.doesNotMatch(scanJob, /contents: write|pull-requests: write|issues: write/);
  assert.match(scanJob, /SITE_BEHAVIOR_LAB_CHROMIUM_SANDBOX: "1"/);
  assert.match(scanJob, /kernel\.apparmor_restrict_unprivileged_userns=0/);
  assert.ok(
    scanJob.indexOf("kernel.apparmor_restrict_unprivileged_userns=0") <
      scanJob.indexOf("npx playwright install --with-deps chromium"),
    "the hosted runner must allow Chromium user namespaces before Chromium is installed and launched"
  );
  assert.doesNotMatch(workflow, /--no-sandbox/);
  assert.doesNotMatch(workflow, /SITE_BEHAVIOR_LAB_CHROMIUM_SANDBOX: "0"/);
  assert.match(scanJob, /node bin\/sbl\.mjs verify/);

  // Publisher validates SHA-256 digests, schema, and redaction offline and opens a PR.
  assert.match(scanJob, /outputs:\n[\s\S]*?\battempt: \$\{\{ github\.run_attempt \}\}/);
  assert.match(
    proposeJob,
    /name: v3-corpus-seed-\$\{\{ github\.run_id \}\}-\$\{\{ needs\.seed-v3-corpus\.outputs\.attempt \}\}/
  );
  assert.doesNotMatch(proposeJob, /name: v3-corpus-seed-\$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}/);
  assert.match(proposeJob, /npm ci --ignore-scripts/);
  assert.match(proposeJob, /node scripts\/validate-v3-seed\.mjs/);
  const gate = source("scripts/validate-v3-seed.mjs");
  assert.match(gate, /validateScanReportV3/);
  assert.match(gate, /qualifyPageSubjectV3\(arm, SCANNER_V3_VERSION\)\.loadOutcome !== arm\.loadOutcome/);
  assert.match(gate, /assertNoUnredactedSecretsV3/);
  assert.match(proposeJob, /PROPOSAL_BRANCH: automation\/seed-v3-corpus-/);
  assert.match(proposeJob, /gh pr create/);
  assert.doesNotMatch(proposeJob, /git push origin main|git push origin HEAD:refs\/heads\/main/);
});

test("offline seed publication discards a fabricated snapshot and rebuilds only from validated reports", async t => {
  const { validateSeedBundle } = require(path.join(root, "scripts/validate-v3-seed.mjs"));
  const dir = mkdtempSync(path.join(tmpdir(), "seed-publisher-"));
  const old = process.env.GITHUB_SHA;
  t.after(() => {
    if (old === undefined) delete process.env.GITHUB_SHA;
    else process.env.GITHUB_SHA = old;
    rmSync(dir, { recursive: true, force: true });
  });
  process.env.GITHUB_SHA = "1".repeat(40);
  mkdirSync(path.join(dir, "reports"));
  const report = makeSyntheticReportV3();
  report.provenance.acquisition = "ci-corpus";
  report.provenance.buildCommit = process.env.GITHUB_SHA;
  const arm = report.leadArm;
  arm.conditions.activeInputProbe = false;
  arm.probes.keystrokes = { status: "skipped", reason: "probe-disabled" };
  arm.phases = arm.phases.filter(phase => phase.name !== "active-input");
  arm.keystrokes = { fieldsTyped: 0, iframeFieldsTyped: 0, shadowDomFieldsTyped: 0, fieldTypes: [], leaks: [] };
  arm.summary = buildArmSummaryV3({ ...arm, firstPartyDomain: report.canonicalDomain });
  const { report: clean, serialized } = serializePublicSeedReportV3(report);
  const { store, close } = await openNodeSqliteReportIndex(":memory:");
  t.after(close);
  const reportId = clean.reportId;
  const entry = {
    reportId, canonicalDomain: clean.canonicalDomain, scannedAt: clean.scannedAt, file: `reports/${reportId}.json`,
    bytes: Buffer.byteLength(serialized), sha256: createHash("sha256").update(serialized).digest("hex"),
    reportDigest: reportV3Digest(clean), ...store.expectedChildRowCounts(clean)
  };
  const input = { schemaVersion: 1, generatedAt: "2999-01-01T00:00:00.000Z", reports: [entry], extra: "untrusted" };
  const manifestFile = path.join(dir, "manifest.json");
  writeFileSync(manifestFile, JSON.stringify(input));
  writeFileSync(path.join(dir, entry.file), serialized);
  writeFileSync(path.join(dir, "corpus-snapshot.json"), JSON.stringify({
    schemaVersion: 1, stats: { totalReports: 80 }, items: [{ reportId, canonicalDomain: "fabricated.example" }],
    entityDomains: { fabricated: ["fabricated.example"] }
  }));
  const { manifest, snapshotRaw, files } = await validateSeedBundle(dir);
  const snapshot = JSON.parse(snapshotRaw);
  assert.equal(files.get(reportId), serialized);
  assert.deepEqual(manifest.reports, [entry]);
  assert.notEqual(manifest.generatedAt, input.generatedAt);
  assert.equal(manifest.generatedAt, snapshot.generatedAt);
  assert.ok(!("extra" in manifest));
  assert.doesNotMatch(snapshotRaw, /fabricated/);
  assert.equal(snapshot.items[0].canonicalDomain, report.canonicalDomain);
  assert.equal(snapshot.items[0].totalRequests, arm.summary.totalRequests);
  writeFileSync(manifestFile, JSON.stringify({ ...input, reports: [entry, entry] }));
  await assert.rejects(validateSeedBundle(dir), /duplicate/);
  writeFileSync(manifestFile, JSON.stringify({ ...input, reports: [{ ...entry, canonicalDomain: "fabricated.example" }] }));
  await assert.rejects(validateSeedBundle(dir), /metadata/);

  // Rebind bytes and digests after each edit so the earlier integrity
  // check cannot conceal a decision by a later publication gate.
  type Seed = typeof clean;
  const controls: [string, (r: Seed) => void, RegExp][] = [
    ["wrong hash", () => {}, /byte count or SHA-256 mismatch/],
    ["wrong build", r => { r.provenance.buildCommit = "2".repeat(40); }, /does not match this producer/],
    ["typing", r => {
      const typed = makeSyntheticReportV3().leadArm;
      r.leadArm.conditions.activeInputProbe = true;
      r.leadArm.keystrokes = typed.keystrokes;
      r.leadArm.phases = typed.phases;
      r.leadArm.probes.keystrokes = typed.probes.keystrokes;
      assert.ok(typed.keystrokes.fieldsTyped);
    }, /observation-only/],
    ["extra field", r => { Object.assign(r, { unexpected: true }); }, /does not match the public projection/],
    ["invalid schema", r => { r.leadArm.network[0].id = -1; }, /schema or derived evidence mismatch/],
    ["wrong count", r => { r.leadArm.summary.totalRequests++; }, /schema or derived evidence mismatch/],
    ["unredacted query", r => { r.leadArm.network[0].url += "?ref=synthetic"; }, /unredacted query\/fragment/],
    ["unverified page", r => {
      const a = r.leadArm;
      a.network = [{ ...a.network[0], encodedBytes: 512, responseHeaders: { setCookieCount: 1 } }];
      a.summary = buildArmSummaryV3({ ...a, firstPartyDomain: r.canonicalDomain });
    }, /page outcome is unsupported/],
    ["different serialization", () => {}, /does not match the public projection/]
  ];
  for (const [name, change, reason] of controls) {
    await t.test(name, async () => {
      const sample = structuredClone(clean);
      change(sample);
      const raw = JSON.stringify(sample) + (name === "different serialization" ? "\n" : "");
      const row = {
        ...entry, bytes: Buffer.byteLength(raw), reportDigest: reportV3Digest(sample),
        sha256: name === "wrong hash" ? "0".repeat(64) : createHash("sha256").update(raw).digest("hex"),
        ...store.expectedChildRowCounts(sample)
      };
      writeFileSync(manifestFile, JSON.stringify({ ...input, reports: [row] }));
      writeFileSync(path.join(dir, row.file), raw);
      await assert.rejects(validateSeedBundle(dir), reason);
    });
  }
});

test("corpus visits disable synthetic input and consent actions before dispatch and reject contradictory evidence", () => {
  const { parseArgs, seedRequest, assertObservationOnlySeed } = require(path.join(root, "scripts/seed-v3-corpus.mjs"));
  for (const args of [[], ["--public-seed"], ["--compare", "shields-aggressive,gpc"]]) {
    const request = seedRequest("https://example.org/", parseArgs(args));
    const plans = planVisitArmsV3(request);
    assert.equal(plans.length, 3);
    for (const { conditions } of plans) {
      assert.equal(conditions.activeInputProbe, false);
      assert.equal(conditions.consentMode, "observe");
    }
  }
  for (const axis of ["consent-accept", "consent-reject", "gpc,custom"]) {
    assert.throws(() => parseArgs(["--compare", axis]), /only Shields and GPC/);
  }
  const report = makeSyntheticReportV3();
  report.provenance.acquisition = "ci-corpus";
  const arm = report.leadArm;
  arm.conditions.activeInputProbe = false;
  arm.probes.keystrokes = { status: "skipped", reason: "probe-disabled" };
  arm.phases = arm.phases.filter(phase => phase.name !== "active-input");
  arm.keystrokes = { fieldsTyped: 0, iframeFieldsTyped: 0, shadowDomFieldsTyped: 0, fieldTypes: [], leaks: [] };
  const other = structuredClone(arm);
  report.comparisonArms = [other];
  assert.doesNotThrow(() => assertObservationOnlySeed(report));
  other.consent.interaction.attempted = true;
  assert.throws(() => assertObservationOnlySeed(report), /observation-only/);
  other.consent.interaction.attempted = false;
  arm.keystrokes.fieldsTyped = 1;
  assert.throws(() => assertObservationOnlySeed(report), /observation-only/);
  const workflow = source("scripts/validate-v3-seed.mjs");
  assert.match(workflow, /assertObservationOnlySeed\(report\)/);
  assert.match(workflow, /report\.provenance\.buildCommit !== process\.env\.GITHUB_SHA/);
  assert.match(workflow, /report\.provenance\.scannerVersion !== SCANNER_V3_VERSION/);
});

test("seed help and invalid arguments terminate before selecting default sites", () => {
  const { parseArgs } = require(path.join(root, "scripts/seed-v3-corpus.mjs"));
  for (const args of [["--limt"], ["--url"], ["--url", "--featured"], ["--out-dir", ""],
      ["--region", "--limit"], ["--device", "unknown"], ["--limit", "0"], ["--limit", "x"], ["--featured", "--public-seed"]]) {
    assert.throws(() => parseArgs(args));
  }
  const run = (...args: string[]) => spawnSync(process.execPath,
    ["--permission", "--allow-fs-read=.", "scripts/seed-v3-corpus.mjs", ...args], { encoding: "utf8" });
  const help = run("--help");
  assert.equal(help.status, 0);
  assert.match(help.stdout, /^Usage:/);
  for (const result of [run("--public-seed", "--hhelp"), run("--url"), run()]) {
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Usage:/);
  }
});

test("publisher derives omissions from the curated target plan, never the downloaded manifest", async () => {
  const { parseArgs, resolveTargets, curatedSelection } = require(path.join(root, "scripts/seed-v3-corpus.mjs"));
  const [a, b] = await resolveTargets(parseArgs(["--public-seed", "--limit", "2"]));
  const report = { targetUrl: a, selection: { attempted: 1 } };
  assert.deepEqual(curatedSelection([a, b], [report]), {
    attempted: 2, omitted: [{ host: new URL(b).hostname, reason: "no-publishable-report" }]
  });
  assert.throws(() => curatedSelection([a, b], [report, report]));
  assert.throws(() => curatedSelection([b], [report]));
  assert.throws(() => curatedSelection(["https://custom.example/"], []));
});

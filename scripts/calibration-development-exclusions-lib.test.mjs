import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { before, test } from "node:test";
import { PRODUCTION_SYNTHETIC_TARGETS } from "../lib/production-synthetic.ts";
import { GPC_WORKER_WATCH_PAGE_URL } from "../lib/gpc-worker-watch-page.ts";
import {
  CLASSIFIED_WHEN_PRESENT,
  DEVELOPMENT_EXCLUSION_SCOPE,
  DEVELOPMENT_EXCLUSION_SURFACES,
  NOT_DEVELOPMENT_VISIT_RECORDS,
  deriveDevelopmentExclusions,
  developmentDomainsOf
} from "./calibration-development-exclusions-lib.mjs";
import { V1_BINDING_PATH } from "./v1-release-contract.mjs";

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(moduleDir, "..");
const BUILD_CLI = path.join(moduleDir, "calibration-candidate-universe-build.mjs");
const REPEATED_EXAMPLES = "research/v3-fieldwork/examples-2026-12-17.json";
const STATIC_V3_FIXTURE = "scripts/fixtures/smoke-v3-example.json";
const READER_STUDY = "public/verification/reader-actions-2026-12-29.json";
const JOURNEYS = [
  "docs/experiments/reference/mozilla.json",
  "docs/experiments/reference/mozilla-notices.json",
  "docs/experiments/reference/mozilla-withdrawal.json"
];

// ---------------------------------------------------------------------------
// END-TO-END against the real tree. The defect these pin: the builder read a
// config/ directory that never existed and never read the featured catalog,
// the corpus seed, or the screening rows, so development-visited news sites
// were admitted to the 2026-08 frame. These spawn the REAL build CLI with a
// synthetic external source whose first lines are domains the repository
// records as visited; every one must come back in excludedDomains.
//
// Two kinds of probe. The catalogs and the production synthetic are edited
// on purpose, so their probes are DERIVED here, by a reader independent of
// the library's (a plain JSON field, the real exported constant): a
// deliberate edit changes the probes instead of turning an unrelated suite
// red. The committed research records do not change, and the restart's named
// domains are a finding, so those stay pinned, each with what to decide if a
// deliberate edit ever drops one.
// ---------------------------------------------------------------------------

function catalogDomains(relativePath) {
  const sites = JSON.parse(readFileSync(path.join(repoRoot, relativePath), "utf8")).sites;
  assert.ok(Array.isArray(sites) && sites.length > 0, `${relativePath} lists no sites`);
  return sites.map((site, index) => {
    assert.equal(typeof site?.domain, "string", `${relativePath} sites[${index}] names no domain`);
    return site.domain;
  });
}

function v3SeedDomains() {
  const reports = JSON.parse(readFileSync(path.join(repoRoot, "public/v3/manifest.json"), "utf8")).reports;
  assert.ok(Array.isArray(reports) && reports.length > 0, "public/v3/manifest.json lists no reports");
  return reports.map((row, index) => {
    assert.equal(typeof row?.canonicalDomain, "string", `public/v3/manifest.json reports[${index}] names no domain`);
    return row.canonicalDomain;
  });
}

function derivedProbes() {
  return {
    // Every catalog entry, eligible or deferred by scanAvailability: the
    // featured refresh scans the eligible ones every run, and a deferral
    // records a refused visit. Deferral itself is pinned on the synthetic
    // tree below (featured-deferred.example).
    featured: catalogDomains("public/featured-sites.json"),
    corpusSeed: catalogDomains("public/corpus-seed-sites.json"),
    // Every site of the v3 seed corpus, read from its manifest's own field.
    // A seed refresh replaces the set, so the probe follows it.
    v3Seed: v3SeedDomains(),
    repeatedExamples: catalogDomains(REPEATED_EXAMPLES),
    staticReport: ["example.com"],
    journeys: ["mozilla.org"],
    readerStudy: ["sitebehavior.org"],
    // The hosts the hourly production synthetic scans, read from the real
    // constant rather than by the library's own literal parser.
    // The GPC worker watch page's host joins them, read from the module where
    // its URL is born.
    synthetic: [...PRODUCTION_SYNTHETIC_TARGETS, GPC_WORKER_WATCH_PAGE_URL].map((target) =>
      new URL(target).hostname.replace(/^www\./, "")
    ),
    screening: ["forbes.com"],
    screeningTcf: ["spiegel.de", "elpais.com", "telegraph.co.uk", "dailymail.co.uk"],
    pixelPilot: ["gap.com", "lowes.com"],
    registrable: ["ycombinator.com", "clevelandclinic.org", "europa.eu"],
    // The seven frame domains the 2026-10 restart analysis found admitted.
    restartNamed: [
      "cnn.com",
      "forbes.com",
      "spiegel.de",
      "elpais.com",
      "telegraph.co.uk",
      "dailymail.co.uk",
      "washingtonpost.com"
    ]
  };
}

let PROBES = null;
let cliRun = null;

before(() => {
  PROBES = derivedProbes();
  for (const [kind, domains] of Object.entries(PROBES)) {
    assert.ok(domains.length > 0, `no ${kind} probe could be derived`);
  }
  const dir = mkdtempSync(path.join(tmpdir(), "universe-exclusions-"));
  const probes = [...new Set(Object.values(PROBES).flat())];
  const filler = Array.from({ length: 101 }, (_, index) => `filler-${index}.example`);
  // Probes FIRST: the frame fills in source order, so a probe that is not
  // excluded becomes a frame member instead of being skipped unseen.
  const bytes = [...probes, ...filler].map((domain, index) => `${index + 1},${domain}`).join("\n") + "\n";
  const sourcePath = path.join(dir, "source.csv");
  const manifestPath = path.join(dir, "manifest.json");
  writeFileSync(sourcePath, bytes);
  writeFileSync(
    manifestPath,
    JSON.stringify({
      provider: "fixture-rank-provider",
      permanentId: "FIXTURE-EXCLUSIONS-1",
      url: "https://ranks.fixture.example/list/FIXTURE-EXCLUSIONS-1",
      retrievedAt: "2026-10-02T00:00:00.000Z",
      sha256: createHash("sha256").update(bytes).digest("hex")
    })
  );
  const out = (name) => path.join(dir, name);
  const build = (pool, provenance, pilot) => spawnSync(process.execPath, [
    BUILD_CLI, "fixture-exclusions", sourcePath, manifestPath, "1", out(pool), out(provenance), "--pilot", "100", out(pilot)
  ], { encoding: "utf8", cwd: repoRoot });
  const collision = build("candidates.json", "provenance.json", "./candidates.json");
  assert.notEqual(collision.status, 0);
  assert.match(collision.stderr, /outputs must be distinct/);
  const result = build("candidates.json", "provenance.json", "pilot.json");
  assert.equal(result.status, 0, `build CLI failed: ${result.stderr}`);
  const before = readFileSync(out("pilot.json"));
  const repeat = build("unused.json", "new.json", "pilot.json");
  assert.notEqual(repeat.status, 0);
  assert.match(repeat.stderr, /output already exists/);
  assert.deepEqual(readFileSync(out("pilot.json")), before);
  assert.throws(() => readFileSync(out("unused.json")), { code: "ENOENT" });
  const provenance = JSON.parse(readFileSync(out("provenance.json"), "utf8"));
  cliRun = { provenance, excluded: new Set(provenance.excludedDomains), stdout: result.stdout };
  rmSync(dir, { recursive: true, force: true });
});

function assertExcluded(domains, ifDropped = null) {
  const admitted = domains.filter((domain) => !cliRun.excluded.has(domain));
  assert.deepEqual(
    admitted,
    [],
    `development-visited domains admitted to the frame: ${admitted.join(", ")}` +
      (ifDropped === null ? "" : `. ${ifDropped}`)
  );
}

const PINNED_RECORD =
  "This probe is pinned to a committed record. If a deliberate edit removed that record, the visit it recorded still " +
  "happened: decide whether the domain still needs exclusion (a surface that records it) before changing the probe";

test("every featured catalog site is excluded, eligible or deferred", () => {
  assertExcluded(PROBES.featured);
});

test("every corpus seed catalog site is excluded", () => {
  assertExcluded(PROBES.corpusSeed);
});

test("every v3 seed corpus site is excluded", () => {
  assertExcluded(PROBES.v3Seed);
});

test("every subject of the December 17 example repeats is excluded", () => {
  assertExcluded(PROBES.repeatedExamples, PINNED_RECORD);
});

test("the pixel-events screening rows are excluded, both the main and the TCF set", () => {
  assertExcluded(PROBES.screening, PINNED_RECORD);
  assertExcluded(PROBES.screeningTcf, PINNED_RECORD);
});

test("the pixel-events calibration pilot's frame is excluded", () => {
  assertExcluded(PROBES.pixelPilot, PINNED_RECORD);
});

test("a visit recorded under a subdomain or a redacted label excludes its registrable domain", () => {
  // news.ycombinator.com, {label}.clevelandclinic.org, {label}.europa.eu:
  // matched exactly, none of these ever removed a registrable candidate.
  assertExcluded(PROBES.registrable, PINNED_RECORD);
});

test("every production synthetic target is excluded", () => {
  assertExcluded(PROBES.synthetic);
});

test("the seven frame domains the restart analysis found admitted are excluded", () => {
  // washingtonpost.com is an eligible featured entry (no scanAvailability)
  // that the featured refresh scans on every run; no committed report has
  // ever named it, so the featured catalog is its only record. cnn.com is a
  // deferred featured entry; the other five are screening rows.
  assertExcluded(PROBES.restartNamed, PINNED_RECORD);
});

test("the build prints every surface it read", () => {
  for (const surface of DEVELOPMENT_EXCLUSION_SURFACES) {
    assert.match(cliRun.stdout, new RegExp(`exclusion surface ${RegExp.escape(surface.path)}: \\d+ records`));
  }
});

test("the reading and typing study excludes the live subject from calibration", () => {
  const record = JSON.parse(readFileSync(path.join(repoRoot, READER_STUDY), "utf8"));
  assert.deepEqual([record.domain], PROBES.readerStudy);
  assertExcluded(PROBES.readerStudy, PINNED_RECORD);
});

test("published journey subjects are excluded and the rehearsal stays on loopback", () => {
  assertExcluded(PROBES.journeys, PINNED_RECORD);
  for (const file of JOURNEYS) {
    const record = JSON.parse(readFileSync(path.join(repoRoot, file), "utf8"));
    assert.equal(record.site, "www.mozilla.org");
  }
  const fixture = JSON.parse(readFileSync(path.join(repoRoot, "test-fixtures/consent-journey.json"), "utf8"));
  assert.equal(fixture.site, "127.0.0.1");
  const requests = fixture.profiles.flatMap(p => p.visits.flatMap(v => v.requests));
  assert.ok(requests.length > 0 && requests.every(r => r.destination === fixture.site));
});

// ---------------------------------------------------------------------------
// The real tree: every declared surface exists, and every entry under the
// scoped roots is either read or classified with a reason.
// ---------------------------------------------------------------------------

test("every path the builder claims to read exists in the repository", () => {
  for (const surface of DEVELOPMENT_EXCLUSION_SURFACES) {
    assert.ok(existsSync(path.join(repoRoot, surface.path)), `${surface.path} is declared but absent`);
  }
  assert.equal(existsSync(path.join(repoRoot, "config")), false, "config/ never existed; nothing may claim to read it");
});

function walk(rootDir, relativeDir) {
  const absolute = path.join(rootDir, relativeDir);
  if (!existsSync(absolute)) return [];
  if (!statSync(absolute).isDirectory()) return [relativeDir];
  return readdirSync(absolute)
    .sort()
    .flatMap((name) => walk(rootDir, path.posix.join(relativeDir, name)));
}

function coveredBy(file) {
  for (const surface of DEVELOPMENT_EXCLUSION_SURFACES) {
    if (file === surface.path) return "surface";
    if (surface.kind === "report-directory" && file.startsWith(`${surface.path}/`)) return "surface";
  }
  for (const key of Object.keys(NOT_DEVELOPMENT_VISIT_RECORDS)) {
    if (file === key) return key;
    if (key.endsWith("/") && file.startsWith(key)) return key;
    if (key.endsWith("*") && file.startsWith(key.slice(0, -1))) return key;
  }
  return null;
}

/**
 * The two refusals over one list of files: a file nothing covers, and a
 * classification that covers no file. Only a key in CLASSIFIED_WHEN_PRESENT
 * may cover nothing.
 */
function classificationProblems(files) {
  const unclassified = files.filter((file) => coveredBy(file) === null);
  const used = new Set(files.map(coveredBy));
  const stale = Object.keys(NOT_DEVELOPMENT_VISIT_RECORDS).filter(
    (key) => !used.has(key) && !CLASSIFIED_WHEN_PRESENT.includes(key)
  );
  return { unclassified, stale };
}

const scopedFiles = () => DEVELOPMENT_EXCLUSION_SCOPE.flatMap((root) => walk(repoRoot, root));

test("raw calibration captures stay out of the distribution and build context", () => {
  for (const file of [".gitignore", ".dockerignore"]) {
    const patterns = readFileSync(path.join(repoRoot, file), "utf8").split("\n").map(x => x.replace(/^\/|\/$/g, ""));
    for (const pattern of ["calibration/*/artifacts", "calibration/*/artifacts.tar*"]) assert.ok(patterns.includes(pattern));
  }
  // An allowlist expansion elsewhere must not silently admit this material.
  const files = scopedFiles().filter(file => /^calibration\/[^/]+\/artifacts(?:\/|\.tar)/.test(file));
  assert.equal(files.length, 0, "raw study evidence must be kept outside the public tree");
});

test("the synthetic online smoke study uses only the reserved example origin", () => {
  const record = JSON.parse(readFileSync(path.join(repoRoot, "scripts/fixtures/smoke-online-complete.json"), "utf8"));
  assert.equal(record.intent.origin, "https://example.org");
  assert.equal(record.origin, record.intent.origin);
  const origins = JSON.stringify(record).match(/https?:\/\/[^"\\/\s]+/gi);
  assert.deepEqual([...new Set(origins)], [record.origin]);
});

test("every entry under the scoped roots is read or classified, and no classification is stale", () => {
  const files = scopedFiles();
  assert.ok(files.length > 1000, "the scope walk found the corpus");
  const { unclassified, stale } = classificationProblems(files);
  assert.deepEqual(
    unclassified,
    [],
    "a file under a scoped root is neither a declared surface nor classified: decide whether it records a development visit"
  );
  assert.deepEqual(stale, [], "a classification names nothing in the tree");
});

test("only the release binding may be classified while absent, and every other classification still goes stale", () => {
  // The list is the 1.0 binding alone. Another entry is a decision that a
  // classification may name nothing, so it takes an edit here too.
  assert.deepEqual([...CLASSIFIED_WHEN_PRESENT], [V1_BINDING_PATH]);
  for (const key of CLASSIFIED_WHEN_PRESENT) {
    assert.ok(Object.hasOwn(NOT_DEVELOPMENT_VISIT_RECORDS, key), `${key} may be absent but is not classified`);
    assert.doesNotMatch(key, /[/*]$/, `${key} must be one exact file, not a directory or prefix key`);
  }

  // The candidate tree and the carrier tree, which differ here by that one
  // file, both pass with the one table.
  const without = scopedFiles().filter((file) => !CLASSIFIED_WHEN_PRESENT.includes(file));
  assert.deepEqual(classificationProblems(without), { unclassified: [], stale: [] });
  assert.deepEqual(classificationProblems([...without, V1_BINDING_PATH]), { unclassified: [], stale: [] });

  // The stale rule is not vacuous: take away what any other key covers and
  // that key, and no other, is reported.
  const covering = new Map(without.map((file) => [file, coveredBy(file)]));
  const others = Object.keys(NOT_DEVELOPMENT_VISIT_RECORDS).filter((key) => !CLASSIFIED_WHEN_PRESENT.includes(key));
  assert.ok(others.length >= 40, "the table holds its ordinary classifications");
  for (const key of others) {
    const rest = without.filter((file) => covering.get(file) !== key);
    assert.ok(rest.length < without.length, `${key} covers something in the tree`);
    assert.deepEqual(classificationProblems(rest).stale, [key], `${key} with its files gone`);
  }
});

// ---------------------------------------------------------------------------
// The derivation on a synthetic tree: one unique domain per surface, so
// dropping ANY surface from the declared list turns this red.
// ---------------------------------------------------------------------------

const SURFACE_PROBES = {
  "public/reports": "v1-comparison-subject.example",
  "public/reports/index.json": "index-row.example",
  "public/v3/reports": "v3-seed-subject.example",
  [REPEATED_EXAMPLES]: "former-v3-subject.example",
  [STATIC_V3_FIXTURE]: "static-request.example",
  [READER_STUDY]: "reader-study.example",
  [JOURNEYS[0]]: "journey-controls.example",
  [JOURNEYS[1]]: "journey-notices.example",
  [JOURNEYS[2]]: "journey-withdrawal.example",
  "test-fixtures/reports": "fixture-report.example",
  "test-fixtures/v3": "former-v3-control.example",
  "public/featured-sites.json": "featured-deferred.example",
  "public/corpus-seed-sites.json": "seed-entry.example",
  "public/scanner-fidelity-sites.json": "fidelity-entry.example",
  "research/ops-receipts/featured-readjudication.json": "readjudicated.example",
  "research/repeatability/urls.json": "repeat-frame.example",
  "research/repeatability/results.json": "repeat-row.example",
  "research/pixel-events-screening-2026-08-13/candidates.json": "screen-candidate.example",
  "research/pixel-events-screening-2026-08-13/results.json": "screen-row.example",
  "research/pixel-events-screening-2026-08-13/tcf-candidates.json": "tcf-candidate.example",
  "research/pixel-events-screening-2026-08-13/tcf-results.json": "tcf-row.example",
  "calibration/pixel-events-pilot-2026-07-28/frame.json": "pilot-frame.example",
  "calibration/pixel-events-pilot-2026-07-28/scan-results.json": "pilot-row.example",
  "scripts/fixtures/toolchain-canary-panel.json": "canary.example",
  "scripts/fixtures/toolchain-canary-panels/monthly-toolchain-canary-v1.json": "canary-retired.example",
  "scripts/fixtures/toolchain-canary-panels/monthly-toolchain-canary-v2.json": "canary-committed.example",
  "scripts/fixtures/toolchain-canary-qualification-panel.json": "canary-candidate.example",
  "lib/__fixtures__/pagegraph/real-wikipedia-2026-07-19.meta.json": "pagegraph-capture.example",
  "lib/production-synthetic.ts": "synthetic-target.example",
  "lib/gpc-worker-watch-page.ts": "watch-page.example"
};

function writeTreeFile(rootDir, relativePath, content) {
  const file = path.join(rootDir, relativePath);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content, null, 2));
}

function syntheticTree() {
  const rootDir = mkdtempSync(path.join(tmpdir(), "exclusion-tree-"));
  const p = SURFACE_PROBES;
  const w = (relativePath, content) => writeTreeFile(rootDir, relativePath, content);
  // Every report shape the corpus carries; the v1 comparison holds the
  // surface's unique probe, the others their own subjects.
  w("public/reports/20260625-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.json", {
    schemaVersion: 1,
    reportType: "comparison",
    requestedUrl: `https://www.${p["public/reports"]}/`,
    baseline: { summary: { firstPartyDomain: `www.${p["public/reports"]}` }, conditions: { finalUrl: `https://www.${p["public/reports"]}/` } }
  });
  w("public/reports/20260625-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.provenance.json", { reportId: "x", publicDigest: "y" });
  w("public/reports/20260714-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.json", {
    schemaVersion: 2,
    schemaRevision: 2,
    reportType: "comparison",
    baseline: { subject: { requested: { origin: "https://v2-comparison.example", registrableDomain: "v2-comparison.example" }, observed: { origin: "https://{label}.v2-comparison.example", registrableDomain: "v2-comparison.example" } } },
    variant: { subject: { requested: { origin: "https://v2-comparison.example", registrableDomain: "v2-comparison.example" } } }
  });
  w("public/reports/20260928-cccccccccccccccccccccccccccccccc.json", {
    schemaVersion: 2,
    schemaRevision: 2,
    reportType: "single",
    run: { subject: { requested: { origin: "https://news.v2-single.example", registrableDomain: "v2-single.example" } } }
  });
  w("public/reports/20260730-dddddddddddddddddddddddddddddddd.json", {
    schemaVersion: 1,
    reportType: "single",
    summary: { firstPartyDomain: "v1-single.example" },
    conditions: { requestedUrl: "https://v1-single.example/", finalUrl: "https://v1-single.example/" }
  });
  // A v1 redirect: the requested host differs from the landing host, and the
  // scanner visited both.
  w("public/reports/20260702-ffffffffffffffffffffffffffffffff.json", {
    schemaVersion: 1,
    reportType: "comparison",
    requestedUrl: "https://redirect-source.example/",
    baseline: { summary: { firstPartyDomain: "landing.example" } }
  });
  w("public/reports/.gitkeep", "");
  // A v3 seed report: requested, landed and arm landing URLs are subjects;
  // a network row and the policy page are not.
  w("public/v3/reports/20261204-1111111111111111111111111111111111111111111111111111111111111111.json", {
    schemaVersion: 3,
    targetUrl: `https://www.${p["public/v3/reports"]}/`,
    finalUrl: "https://v3-landing.example/home",
    canonicalDomain: p["public/v3/reports"],
    leadArm: {
      finalUrl: "https://v3-landing.example/home",
      network: [{ url: "https://v3-third-party.example/pixel" }],
      policy: { url: "https://v3-policy-host.example/privacy" }
    },
    comparisonArms: [{ finalUrl: "https://v3-arm-landing.example/" }]
  });
  w(STATIC_V3_FIXTURE, {
    row: { canonicalDomain: "static-index.example" },
    report: { targetUrl: `https://${p[STATIC_V3_FIXTURE]}/`, comparisonArms: [{ finalUrl: "https://static-arm.example/" }] }
  });
  w("test-fixtures/v3/20261219-ffffffffffffffffffffffffffffffff.json", {
    schemaVersion: 3,
    canonicalDomain: p["test-fixtures/v3"],
    targetUrl: `https://${p["test-fixtures/v3"]}/`
  });
  // Neither subject appears in the current publication. Keep failed slots too.
  w(REPEATED_EXAMPLES, {
    sites: [{ domain: p[REPEATED_EXAMPLES] }, { domain: "failed-v3-subject.example", eligible: false }]
  });
  w(READER_STUDY, {
    schema: "sbl-reading-summary/1", domain: p[READER_STUDY],
    pilot: { rows: [{}] }, confirmation: { rows: [{}] }, input: { rows: [{ actionRequests: 0 }] }
  });
  for (const file of JOURNEYS) {
    w(file, {
      schema: "sbl-journey/1",
      site: "www." + p[file],
      profiles: [{ visits: [{ requests: [{ destination: "journey-embedded.example" }] }] }]
    });
  }
  w("public/reports/index.json", { reports: [{ domain: p["public/reports/index.json"], requestedUrl: `https://${p["public/reports/index.json"]}/` }] });
  w("test-fixtures/reports/20260625-eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee.json", {
    schemaVersion: 1,
    reportType: "comparison",
    requestedUrl: `https://${p["test-fixtures/reports"]}/`,
    baseline: { summary: { firstPartyDomain: p["test-fixtures/reports"] } }
  });
  w("public/featured-sites.json", {
    sites: [
      {
        domain: p["public/featured-sites.json"],
        url: `https://www.${p["public/featured-sites.json"]}/`,
        scanAvailability: { status: "temporarily-unavailable" }
      }
    ]
  });
  w("public/corpus-seed-sites.json", { sites: [{ domain: p["public/corpus-seed-sites.json"], url: `https://${p["public/corpus-seed-sites.json"]}/` }] });
  w("public/scanner-fidelity-sites.json", { sites: [{ url: `https://www.${p["public/scanner-fidelity-sites.json"]}/international` }] });
  w("research/ops-receipts/featured-readjudication.json", {
    cycles: [{ outcomes: [{ domain: p["research/ops-receipts/featured-readjudication.json"], status: "unavailable" }] }],
    dispositions: [{ domain: p["research/ops-receipts/featured-readjudication.json"], status: "deferred" }]
  });
  w("research/repeatability/urls.json", [`https://${p["research/repeatability/urls.json"]}/`]);
  w("research/repeatability/results.json", { rows: [{ url: `https://${p["research/repeatability/results.json"]}/` }] });
  for (const name of ["candidates", "tcf-candidates"]) {
    const key = `research/pixel-events-screening-2026-08-13/${name}.json`;
    w(key, [{ url: `https://www.${p[key]}/`, stratum: "s" }]);
  }
  for (const name of ["results", "tcf-results"]) {
    const key = `research/pixel-events-screening-2026-08-13/${name}.json`;
    w(key, { arm: {}, rows: [{ url: `https://www.${p[key]}/` }] });
  }
  w("calibration/pixel-events-pilot-2026-07-28/frame.json", { sites: [{ caseId: "pos-01", url: `https://www.${p["calibration/pixel-events-pilot-2026-07-28/frame.json"]}/` }] });
  w("calibration/pixel-events-pilot-2026-07-28/scan-results.json", { results: [{ caseId: "pos-01", url: `https://${p["calibration/pixel-events-pilot-2026-07-28/scan-results.json"]}/` }] });
  w("scripts/fixtures/toolchain-canary-panel.json", { cases: [{ id: "c", domain: p["scripts/fixtures/toolchain-canary-panel.json"], url: `https://www.${p["scripts/fixtures/toolchain-canary-panel.json"]}/` }] });
  for (const key of [
    "scripts/fixtures/toolchain-canary-panels/monthly-toolchain-canary-v1.json",
    "scripts/fixtures/toolchain-canary-panels/monthly-toolchain-canary-v2.json",
    "scripts/fixtures/toolchain-canary-qualification-panel.json"
  ]) {
    w(key, { cases: [{ id: "c", domain: p[key], url: `https://www.${p[key]}/` }] });
  }
  w("lib/__fixtures__/pagegraph/real-wikipedia-2026-07-19.meta.json", { capture: { requestedUrl: `https://www.${p["lib/__fixtures__/pagegraph/real-wikipedia-2026-07-19.meta.json"]}/`, finalUrl: `https://www.${p["lib/__fixtures__/pagegraph/real-wikipedia-2026-07-19.meta.json"]}/` } });
  w(
    "lib/production-synthetic.ts",
    `export const PRODUCTION_SYNTHETIC_TARGETS: readonly string[] = Object.freeze([\n  "https://www.${p["lib/production-synthetic.ts"]}/domains/reserved",\n  "https://www.second-synthetic-target.example/TR/"\n]);\n`
  );
  w(
    "lib/gpc-worker-watch-page.ts",
    `export const GPC_WORKER_WATCH_PAGE_URL = "https://${p["lib/gpc-worker-watch-page.ts"]}/monitor/gpc-worker/";\n`
  );
  return rootDir;
}

test("every declared surface contributes its own domain, by the shape that surface really has", () => {
  const rootDir = syntheticTree();
  try {
    const { domains, surfaces } = deriveDevelopmentExclusions({ rootDir });
    const missing = Object.entries(SURFACE_PROBES)
      .filter(([, probe]) => !domains.includes(probe))
      .map(([surface]) => surface);
    assert.deepEqual(missing, [], "a surface this suite expects was not read");
    assert.deepEqual(
      DEVELOPMENT_EXCLUSION_SURFACES.map((surface) => surface.path).sort(),
      Object.keys(SURFACE_PROBES).sort(),
      "the declared surface list changed: give the new surface a probe here"
    );
    // Every synthetic target, not only the first: the real constant lists
    // more than one host.
    assert.ok(domains.includes("second-synthetic-target.example"), "a later synthetic target was not read");
    assert.ok(domains.includes("failed-v3-subject.example"));
    assert.deepEqual(surfaces.find(surface => surface.path === REPEATED_EXAMPLES),
      { path: REPEATED_EXAMPLES, records: 2, domains: 2 });
    for (const subject of [
      "static-index.example", "static-arm.example",
      "v2-comparison.example",
      "v2-single.example",
      "news.v2-single.example",
      "v1-single.example",
      "redirect-source.example",
      "landing.example",
      "v3-landing.example",
      "v3-arm-landing.example"
    ]) {
      assert.ok(domains.includes(subject), `report subject ${subject} was not read`);
    }
    // The 2026-10-03 ruling: only the page under test is development-visited.
    for (const loaded of ["v3-third-party.example", "v3-policy-host.example", "journey-embedded.example"]) {
      assert.ok(!domains.includes(loaded), `${loaded} was only loaded inside a visit, never opened as the page under test`);
    }
    assert.deepEqual(
      surfaces.find((surface) => surface.path === "public/reports"),
      { path: "public/reports", records: 5, domains: 7 },
      "five reports read; the provenance sidecar, the keep file, and the index are not reports"
    );
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test("this study's own pilot artifacts never feed the exclusion set", () => {
  const rootDir = syntheticTree();
  try {
    const baseline = deriveDevelopmentExclusions({ rootDir });
    writeTreeFile(rootDir, "calibration/cname-uncloaking-2026-10-prevalence-pilot/pilot-set.json", {
      studyId: "cname-uncloaking-2026-10-prevalence-pilot",
      candidates: [{ caseId: "own-pilot.example", url: "https://own-pilot.example/" }]
    });
    writeTreeFile(rootDir, "calibration/cname-uncloaking-2026-10-prevalence-pilot/universe-provenance.json", {
      excludedDomains: ["own-provenance.example"]
    });
    assert.deepEqual(deriveDevelopmentExclusions({ rootDir }), baseline, "no labeling evidence yet");
    const studyId = "cname-uncloaking-2026-10";
    const studyDir = `calibration/${studyId}-prevalence-pilot`;
    for (const file of ["pilot-labeling-authorization.json", "resolved-labels.json", "pilot-reviews.json"]) {
      writeTreeFile(rootDir, `${studyDir}/${file}`, {});
      assert.deepEqual(deriveDevelopmentExclusions({ rootDir, studyId }), baseline, "rebuild must retain own pilot");
      const next = deriveDevelopmentExclusions({ rootDir, studyId: "cname-uncloaking-next" });
      assert.ok(next.domains.includes("own-pilot.example"));
      assert.equal(next.surfaces.at(-1).path, `${studyDir}/pilot-set.json`);
      rmSync(path.join(rootDir, studyDir, file));
    }
    writeTreeFile(rootDir, `${studyDir}/resolved-labels.json`, {});
    rmSync(path.join(rootDir, studyDir, "pilot-set.json"));
    assert.throws(() => deriveDevelopmentExclusions({ rootDir, studyId: "next" }), /pilot-set.json does not exist/);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test("the derivation fails closed: a missing, unparseable, or reshaped surface refuses", () => {
  const cases = [
    {
      name: "static index cannot stand in for a missing report",
      mutate: rootDir => writeTreeFile(rootDir, STATIC_V3_FIXTURE, { row: { canonicalDomain: "row.example" } }),
      refusal: /smoke-v3-example\.json report names no domain/
    },
    {
      name: "journey without its subject",
      mutate: (rootDir) => writeTreeFile(rootDir, JOURNEYS[0], { schema: "sbl-journey/1", profiles: [{}] }),
      refusal: /mozilla\.json has no valid journey subject/
    },
    {
      name: "reading study missing its site",
      mutate: rootDir => writeTreeFile(rootDir, READER_STUDY, { schema: "sbl-reading-summary/1" }),
      refusal: /no valid reading study subject/
    },
    {
      name: "reading study missing an input record",
      mutate: rootDir => writeTreeFile(rootDir, READER_STUDY, {
        schema: "sbl-reading-summary/1", domain: "reader-study.example",
        pilot: { rows: [{}] }, confirmation: { rows: [{}] }, input: { rows: [] }
      }),
      refusal: /input has no "rows" entries/
    },
    {
      name: "journey without visits",
      mutate: (rootDir) => writeTreeFile(rootDir, JOURNEYS[2], {
        schema: "sbl-journey/1", site: "subject.example", profiles: [{ visits: [] }]
      }),
      refusal: /mozilla-withdrawal\.json has no "visits" entries/
    },
    {
      name: "example visit missing its subject",
      mutate: (rootDir) => writeTreeFile(rootDir, REPEATED_EXAMPLES, { sites: [{ url: "https://other.example/" }] }),
      refusal: /examples-2026-12-17\.json sites\[0\] names no domain/
    },
    {
      name: "missing declared surface",
      mutate: (rootDir) => rmSync(path.join(rootDir, "public/corpus-seed-sites.json")),
      refusal: /public\/corpus-seed-sites\.json does not exist/
    },
    {
      name: "unparseable report",
      mutate: (rootDir) => writeTreeFile(rootDir, "public/reports/20260701-ffffffffffffffffffffffffffffffff.json", "{not json"),
      refusal: /20260701-f+\.json is not JSON/
    },
    {
      name: "report naming no subject",
      mutate: (rootDir) => writeTreeFile(rootDir, "public/reports/20260701-ffffffffffffffffffffffffffffffff.json", { schemaVersion: 3, run: { target: "https://x.example/" } }),
      refusal: /20260701-f+\.json names no domain/
    },
    {
      name: "stray file in a report directory",
      mutate: (rootDir) => writeTreeFile(rootDir, "test-fixtures/reports/notes.txt", "x"),
      refusal: /test-fixtures\/reports\/notes\.txt is not a report/
    },
    {
      name: "catalog entry naming no domain",
      mutate: (rootDir) => writeTreeFile(rootDir, "public/featured-sites.json", { sites: [{ label: "renamed field", href: "https://x.example/" }] }),
      refusal: /public\/featured-sites\.json sites\[0\] names no domain/
    },
    {
      name: "catalog emptied",
      mutate: (rootDir) => writeTreeFile(rootDir, "public/corpus-seed-sites.json", { sites: [] }),
      refusal: /public\/corpus-seed-sites\.json has no "sites" entries/
    },
    {
      name: "catalog that lost its entries",
      mutate: (rootDir) => writeTreeFile(rootDir, "public/scanner-fidelity-sites.json", { targets: [] }),
      refusal: /public\/scanner-fidelity-sites\.json has no "sites" entries/
    },
    {
      name: "synthetic targets no longer a frozen literal",
      mutate: (rootDir) => writeTreeFile(rootDir, "lib/production-synthetic.ts", "export const TARGETS = [];\n"),
      refusal: /no longer declares PRODUCTION_SYNTHETIC_TARGETS/
    },
    {
      name: "watch page URL no longer a string literal",
      mutate: (rootDir) =>
        writeTreeFile(rootDir, "lib/gpc-worker-watch-page.ts", "export const GPC_WORKER_WATCH_PAGE_URL = PAGE;\n"),
      refusal: /no longer declares GPC_WORKER_WATCH_PAGE_URL/
    }
  ];
  for (const { name, mutate, refusal } of cases) {
    const rootDir = syntheticTree();
    try {
      mutate(rootDir);
      assert.throws(() => deriveDevelopmentExclusions({ rootDir }), refusal, name);
    } finally {
      rmSync(rootDir, { recursive: true, force: true });
    }
  }
});

test("a recorded value names its www-stripped host and its registrable domain, nothing else", () => {
  assert.deepEqual(developmentDomainsOf("https://www.bbc.com/news"), ["bbc.com"]);
  assert.deepEqual(developmentDomainsOf("https://news.ycombinator.com/"), ["news.ycombinator.com", "ycombinator.com"]);
  assert.deepEqual(developmentDomainsOf("{label}.clevelandclinic.org"), ["clevelandclinic.org"]);
  assert.deepEqual(developmentDomainsOf("https://{label}.europa.eu/{seg}"), ["europa.eu"]);
  assert.deepEqual(developmentDomainsOf("https://user@WWW2.HM.com:8443/x"), ["www2.hm.com", "hm.com"]);
  // The PSL private section is how the scanner keys parties; the ICANN-only
  // parent is broader, and this derivation errs toward exclusion.
  assert.deepEqual(developmentDomainsOf("https://someone.github.io/"), ["someone.github.io", "github.io"]);
  // www.gov.uk: the old www-strip (gov.uk) is kept and the registrable form added.
  assert.deepEqual(developmentDomainsOf("https://www.gov.uk/"), ["gov.uk", "www.gov.uk"]);
  for (const nothing of [null, undefined, "", "not a host", "https://{label}/", "localhost", 42]) {
    assert.deepEqual(developmentDomainsOf(nothing), [], String(nothing));
  }
});

// ---------------------------------------------------------------------------
// The 2026-10-03 owner ruling on the definition: "development-visited" means
// a site the scanner opened as the page under test. A host recorded only as a
// third party inside another subject's report, or named only in code or
// prose, is not one. Eight frame domains sit exactly there, and the ruling
// keeps them in the 2026-10 pool, so the universe does not change.
// ---------------------------------------------------------------------------

const BORDERLINE_POOL_DOMAINS = Object.freeze({
  thirdPartyOnly: Object.freeze(["outbrain.com", "bbc.co.uk", "foxbusiness.com", "ap.org"]),
  namedOnly: Object.freeze(["philly.com", "cbslocal.com", "inquirer.com", "cbsnews.com"])
});
const BORDERLINE = Object.freeze([...BORDERLINE_POOL_DOMAINS.thirdPartyOnly, ...BORDERLINE_POOL_DOMAINS.namedOnly]);

test("a host a report records only as a third party is not development-visited", () => {
  const rootDir = syntheticTree();
  try {
    // A v1 comparison and a v2 single, each carrying third-party hosts in the
    // places real reports carry them: request and initiator URLs, the domain
    // rows, cookies, trackers, the diff, and the v2 evidence.
    writeTreeFile(rootDir, "public/reports/20261003-11111111111111111111111111111111.json", {
      schemaVersion: 1,
      reportType: "comparison",
      requestedUrl: "https://page-under-test-v1.example/",
      baseline: {
        summary: { firstPartyDomain: "page-under-test-v1.example" },
        requests: [
          {
            url: "https://{label}.request-host.example/{seg}",
            domain: "{label}.request-host.example",
            provenance: {
              initiatorUrl: "https://initiator-host.example/{seg}",
              initiatorDomain: "initiator-host.example"
            },
            tracker: { domain: "tracker-host.example" }
          }
        ],
        domains: [{ domain: "domain-row-host.example", tracker: { domain: "tracker-host.example" } }],
        cookies: [{ domain: ".cookie-host.example" }, { domain: "host-only-cookie.example" }],
        frames: [{ url: "https://frame-host.example/embed" }]
      },
      diff: { removedDomains: [{ domain: "diff-host.example" }], removedCookies: [{ domain: ".diff-cookie-host.example" }] }
    });
    writeTreeFile(rootDir, "public/reports/20261003-22222222222222222222222222222222.json", {
      schemaVersion: 2,
      schemaRevision: 2,
      reportType: "single",
      run: {
        subject: {
          requested: { origin: "https://page-under-test-v2.example", registrableDomain: "page-under-test-v2.example" },
          observed: { origin: "https://page-under-test-v2.example", registrableDomain: "page-under-test-v2.example" }
        },
        evidence: {
          requests: [{ url: "https://v2-request-host.example/{seg}", domain: "v2-request-host.example" }],
          frames: [{ url: "https://v2-frame-host.example/" }],
          cookiesFinal: [{ domain: ".v2-cookie-host.example" }, { domain: "v2-host-only-cookie.example" }]
        }
      }
    });
    const { domains } = deriveDevelopmentExclusions({ rootDir });
    for (const subject of ["page-under-test-v1.example", "page-under-test-v2.example"]) {
      assert.ok(domains.includes(subject), `the page under test ${subject} was not excluded`);
    }
    const thirdParties = [
      "request-host.example",
      "initiator-host.example",
      "tracker-host.example",
      "domain-row-host.example",
      "cookie-host.example",
      "host-only-cookie.example",
      "frame-host.example",
      "diff-host.example",
      "diff-cookie-host.example",
      "v2-request-host.example",
      "v2-frame-host.example",
      "v2-cookie-host.example",
      "v2-host-only-cookie.example"
    ];
    assert.deepEqual(
      thirdParties.filter((host) => domains.includes(host)),
      [],
      "a host the scanner never opened as the page under test was excluded; the 2026-10-03 ruling defines development-visited by the page under test"
    );
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test("the restart section records the definition and the eight borderline domains", () => {
  const design = readFileSync(path.join(repoRoot, "docs", "reliability-sweep-cluster-design.md"), "utf8");
  const start = design.indexOf("\n## Restart (2026-10-02)");
  const end = design.indexOf("\n## ", start + 1);
  const restart = design.slice(start, end).replace(/\s+/g, " ");
  const rulings = restart.slice(restart.indexOf("**Owner rulings (2026-10-03)"));
  assert.ok(start >= 0 && rulings.length > 0, "the restart section records the 2026-10-03 rulings");
  assert.match(rulings, /"Development-visited" means a site the scanner opened as the page under test/);
  for (const domain of BORDERLINE) assert.ok(rulings.includes(domain), `the rulings name ${domain}`);
});

test("the eight borderline frame domains stay in the 2026-10 universe", () => {
  const dir = path.join(repoRoot, "calibration", "cname-uncloaking-2026-10-prevalence-pilot");
  const provenance = JSON.parse(readFileSync(path.join(dir, "universe-provenance.json"), "utf8"));
  const pilot = JSON.parse(readFileSync(path.join(dir, "pilot-set.json"), "utf8"));
  assert.equal(provenance.studyId, "cname-uncloaking-2026-10");
  assert.ok(Array.isArray(provenance.excludedDomains) && provenance.excludedDomains.length === 20);
  assert.ok(Array.isArray(pilot.candidates) && pilot.candidates.length === 100);
  for (const domain of BORDERLINE) {
    assert.equal(provenance.excludedDomains.includes(domain), false, `${domain} is in the committed exclusion list`);
    assert.equal(
      pilot.candidates.some((candidate) => candidate.caseId === domain),
      false,
      `${domain} is in the committed pilot; the restart recorded all eight in the pool`
    );
  }
  // The committed files are fixed by their digests. This is the tripwire for
  // the tree: none of the eight may become a page under test while the study
  // runs, because each is a pool case.
  const { domains } = deriveDevelopmentExclusions({ rootDir: repoRoot });
  assert.deepEqual(
    BORDERLINE.filter((domain) => domains.includes(domain)),
    [],
    "a 2026-10 pool domain is now recorded as a page under test. The study's universe is fixed by its committed digests and keeps it, " +
      "so this is a development visit to a pool case during the study: report it to the owner instead of editing this list"
  );
});

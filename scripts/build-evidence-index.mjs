// Run after compiling tsconfig.test.json. A verified publication uses full
// history. A proposed seed starts from a shallow checkout of the previous
// edition, so its new IDs are bound by digest until publication. No fetch.
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { strict as assert } from "node:assert";
const require = createRequire(import.meta.url);
const { prepareInspection, compareInspections } = require("../.unit-test-dist/lib/v3/inspect.js");
const { compilePublications, publicationComparison, requireNewPublication } = require("../.unit-test-dist/lib/v3/cases/compile.js");
const { cases } = require("../.unit-test-dist/lib/v3/cases/questions.js");
const { caseRows, selectRows } = require("../.unit-test-dist/lib/v3/cases/rows.js");
const file = "lib/v3/cases/publications.json";
const snapshot = JSON.parse(readFileSync(file, "utf8"));
const args = process.argv.slice(2);
const verify = args.length === 1 && args[0] === "--verify";
const proposed = args.length === 1 && args[0] === "--propose";
const refresh = args.length === 1 && args[0] === "--refresh";
assert.ok(verify || refresh || proposed || args.length === 2, "Specify --verify, --refresh, --propose or the current and previous publication SHAs");
const commit = verify || refresh ? snapshot.revision : proposed ? null : args[0];
const previous = verify || refresh ? snapshot.previous : proposed ? execFileSync("git", ["rev-parse", "HEAD"], {encoding:"utf8"}).trim() : args[1];
assert.match(previous, /^[a-f0-9]{40}$/);
if (commit !== null) assert.match(commit, /^[a-f0-9]{40}$/);
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const read = (sha, filename) => {
  assert.match(sha, /^[a-f0-9]{40}$/);
  return execFileSync("git", ["show", sha + ":public/v3/" + filename], { maxBuffer: 10 * 1024 * 1024 });
};
const load = (commit, item) => {
  assert.match(item.file, /^reports\/\d{8}-[a-f0-9]{32}\.json$/);
  const bytes = commit ? read(commit, item.file) : readFileSync("public/v3/" + item.file);
  assert.equal(sha(bytes), item.sha256);
  const report = prepareInspection(JSON.parse(bytes));
  assert.equal(report.reportId, item.reportId);
  assert.equal(report.canonicalDomain, item.canonicalDomain);
  assert.equal(report.scannedAt, item.scannedAt);
  return report;
};
// Historical checks must keep running after a weekly rotation. Read the
// original tree rather than copying archived redirect addresses into tests.
if (verify) {
  const { auditV3Coverage } = require("../.unit-test-dist/lib/v3/measurement-coverage.js");
  const { redactScanReportV3 } = require("../.unit-test-dist/lib/v3/redaction.js");
  const archived = "04d075d234bad63edd2bece705d873b06003cc34";
  const manifest = read(archived, "manifest.json");
  assert.equal(sha(manifest), "d4484f2d12d7d10506c1451ef1b931eb5d05f818b56c47bb0c33eee70930ca02");
  const sample = auditV3Coverage(manifest, file => read(archived, file));
  assert.equal(sample.baselines, 26);
  assert.equal(sample.interpretation.comparisonVisits, 52);
  assert.equal(sample.interpretation.supportedComparisons, 34);
  assert.equal(sample.interpretation.sameSiteAnalyticsComparisons, 26);
  const copy = JSON.parse(read(archived, "reports/20261219-38fc07de7ca03baa582b4dadd787c31e.json"));
  const chain = copy.leadArm.network[114].redirectChain;
  const original = chain[0], version = copy.provenance.scannerVersion;
  const hop = () => redactScanReportV3(copy).leadArm.network[114].redirectChain[0];
  assert.ok(hop() === original);
  chain[0] = original.slice(0, -1) + "x";
  assert.ok(hop().includes("[redacted-token]"));
  chain[0] = original;
  copy.provenance.scannerVersion = "sbl-v3.33.0";
  assert.ok(hop().includes("[redacted-token]"));
  copy.provenance.scannerVersion = version;
  copy.reportId = "20261219-" + "a".repeat(32);
  assert.ok(hop().includes("[redacted-token]"));
}
const exhibits = caseRows();
if (!proposed) {
  for (const item of cases) {
    if (!item.reportId) continue;
    assert.match(item.reportId, /^\d{8}-[a-f0-9]{32}$/);
    const original = read(item.revision, "reports/" + item.reportId + ".json");
    const reference = JSON.parse(read(item.revision, "manifest.json")).reports.find(e => e.reportId === item.reportId);
    assert.equal(reference.canonicalDomain, item.domain);
    assert.equal(reference.sha256, item.sha256);
    assert.equal(reference.scannedAt, item.measured);
    assert.deepEqual(selectRows(item, original), exhibits[item.slug]);
  }
}
const current = readFileSync("public/v3/manifest.json");
if (commit) assert.ok(current.equals(read(commit, "manifest.json")));
if (refresh) assert.equal(sha(current), snapshot.manifest, "Refresh requires the indexed manifest. Use --propose only for a new publication.");
const old = JSON.parse(read(previous, "manifest.json")).reports;
const reports = JSON.parse(current).reports;
requireNewPublication(old, reports);
const prior = Object.create(null);
for (const item of reports) {
  const before = old.filter(q => q.canonicalDomain === item.canonicalDomain && q.scannedAt < item.scannedAt)
    .sort((a, b) => a.scannedAt < b.scannedAt ? 1 : a.scannedAt === b.scannedAt ? 0 : -1)[0];
  const b = load(commit, item);
  if (!before) continue;
  const a = load(previous, before);
  const verdict = compareInspections(a, b).comparability;
  // History is a provenance aid. No before/after totals are exported.
  prior[item.canonicalDomain] = { id: a.reportId, measured: a.scannedAt, scanner: a.provenance.scannerVersion,
    sha256: before.sha256, revision: previous, current: b.reportId,
    ...publicationComparison(verdict, !a.leadArm.conditions.activeInputProbe && !b.leadArm.conditions.activeInputProbe) };
}
const edition = await compilePublications(prior, commit, previous);
const bytes = JSON.stringify(edition, null, 2) + "\n";
if (verify) assert.ok(readFileSync(file, "utf8") === bytes, "For wording changes with the same corpus, rebuild the evidence index with --refresh");
else writeFileSync(file, bytes);
console.log(edition.items.length, "publications,", Object.keys(prior).length, "earlier records,", sha(bytes));

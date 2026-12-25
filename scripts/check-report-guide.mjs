// Run the reviewed, offline portions of the reader guide on the CI host.
// The scanner image need not contain Python or jq.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const guide = readFileSync("docs/verify-a-report.md", "utf8");
function recipe(start) {
  const matches = [...guide.matchAll(/^```bash\r?\n([\s\S]*?)^```\r?$/gm)]
    .map(m => m[1]).filter(block => block.startsWith(start));
  assert.equal(matches.length, 1, `Expected one published example beginning with ${start}`);
  return matches[0];
}

const dir = mkdtempSync(path.join(tmpdir(), "sbl-guide-"));
function run(input, env = {}, refusal) {
  const result = spawnSync("bash", ["--noprofile", "--norc", "-euo", "pipefail"], {
    input, encoding: "utf8", cwd: dir, env: { PATH: process.env.PATH, HOME: dir, ...env }, timeout: 15_000
  });
  if (result.error) throw result.error;
  assert.equal(result.status, refusal ? 1 : 0, result.stderr);
  if (refusal) assert.match(result.stderr, refusal);
  else assert.equal(result.stderr, "");
  return result.stdout.trimEnd();
}

try {
  const lookup = recipe("python3 - <<");
  const source = JSON.parse(readFileSync("docs/release-receipts/0.4.0/release-receipt.json", "utf8"));
  const artifact = source.artifacts.find(a => a.name === "static-pages");
  const file = artifact.files.find(f => /^reports\/\d{8}-[a-f0-9]{32}\.json$/.test(f.path) && existsSync("public/" + f.path));
  assert.ok(file, "A receipt-listed report is required");
  const report = "public/" + file.path;
  mkdirSync(path.join(dir, "public/reports"), { recursive: true });
  copyFileSync(report, path.join(dir, report));
  const env = { report, evidence_dir: dir, sha: source.source.commit };
  const manifest = files => writeFileSync(path.join(dir, "site-behavior-lab-static-release-evidence.json"),
    JSON.stringify({ source: source.source, artifacts: [
      { name: "other", files: [file] }, { name: "static-pages", files }
    ] }));
  manifest([file]);
  assert.equal(run(lookup, env), file.path + " " + file.sha256);
  run(lookup, { ...env, sha: "0".repeat(40) }, /Unexpected source commit/);
  manifest([]);
  run(lookup, env, /Expected one entry .*found 0/);
  manifest([file, file]);
  run(lookup, env, /Expected one entry .*found 2/);
  manifest([file]);
  writeFileSync(path.join(dir, report), "changed");
  run(lookup, env, /Digest mismatch/);

  const missing = recipe("jq -r '.entries[].reportId'");
  const transparency = "public/transparency-log.json";
  const { entries } = JSON.parse(readFileSync(transparency, "utf8"));
  const ids = entries.map(entry => entry.reportId);
  const absent = ids.filter(id => !existsSync(`public/reports/${id}.json`));
  assert.ok(absent.length < ids.length);
  // Recreate file presence only. The lookup never needs report contents.
  for (const id of ids) {
    assert.match(id, /^\d{8}-[a-f0-9]{32}$/);
    if (existsSync(`public/reports/${id}.json`)) writeFileSync(path.join(dir, "public/reports", id + ".json"), "");
  }
  copyFileSync(transparency, path.join(dir, transparency));
  assert.equal(run(missing), absent.join("\n"));
  const knownMissing = "20990101-" + "f".repeat(32);
  assert.ok(!ids.includes(knownMissing));
  writeFileSync(path.join(dir, transparency), JSON.stringify({ entries: [
    { reportId: path.basename(report, ".json") }, { reportId: knownMissing }
  ] }));
  assert.equal(run(missing), knownMissing);
  console.log(`Verified the reader commands against a release receipt and ${ids.length} logged IDs, including negative controls.`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

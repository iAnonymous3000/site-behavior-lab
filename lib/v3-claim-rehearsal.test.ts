import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const receipt = "research/v3-fieldwork/model-rehearsal-2026-12-27.json";
const verify = (file: string) => spawnSync(process.execPath, [
  "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "scripts/claim-rehearsal.mjs", "verify", file
], { encoding: "utf8" });

test("synthetic comparison replays the frozen tools, inputs, answers and scores offline", () => {
  const bytes = readFileSync(receipt);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), "a4f922eb7b074b8132442b47f700d05aeda1bcd4477eec611f79b7854cee5989");
  const { registration, registrationSha256, runs, results } = JSON.parse(bytes.toString());
  assert.equal(registrationSha256, "8beb8d07c70e9f7012ac45a597f00849d4b9e83a4c93000cf0a8632d6e44cefe");
  assert.equal(registration.localOnly, true);
  assert.equal(registration.humanReview, false);
  assert.equal(registration.paidInference, false);
  assert.equal(registration.cases.length, 16);
  assert.equal(runs.length, 2);
  for (const { rows } of runs) {
    assert.equal(rows.length, 32);
    for (const { id } of registration.cases) {
      assert.deepEqual(rows.filter((r: { id: string }) => r.id === id).map((r: { method: string }) => r.method).sort(),
        ["assistant", "combined"]);
    }
    assert.equal(rows.filter((r: { method: string }, i: number) => i % 2 === 0 && r.method === "combined").length, 8);
  }
  for (const result of results) {
    assert.equal(result.pairedCases.length, 16);
    for (const arm of [result.byMethod.lab, result.byMethod.assistant, result.byMethod.combined]) {
      assert.equal(arm.trials, 16);
      assert.equal(arm.correctCitations + arm.wrongCitations + arm.missingCitations, 16);
    }
  }
  const check = verify(receipt);
  assert.equal(check.status, 0, check.stderr);
  assert.match(check.stdout, /Replayed 2 synthetic comparisons/);
});

test("missing attempts, exchanged answers, changed citations and fabricated human review cannot pass replay", t => {
  const folder = mkdtempSync(join(tmpdir(), "sbl-replay-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const candidate = join(folder, "candidate.json");
  for (const mutation of ["missing", "swapped", "cite", "human"]) {
    const data = JSON.parse(readFileSync(receipt, "utf8"));
    switch (mutation) {
      case "missing": data.runs[0].rows.pop(); break;
      case "swapped": [data.lab[0].answer, data.lab[1].answer] = [data.lab[1].answer, data.lab[0].answer]; break;
      case "cite": data.lab[0].answer.cite = "coverage"; break;
      case "human": data.registration.humanReview = true; break;
    }
    writeFileSync(candidate, JSON.stringify(data));
    const check = verify(candidate);
    assert.equal(check.status, 1, mutation);
    assert.match(check.stderr, /AssertionError/, mutation);
  }
});

const references = "research/v3-fieldwork/reference-trial-2026-12-27.json";
const verifyReferences = (file: string) => spawnSync(process.execPath, [
  "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "scripts/claim-reference-trial.mjs", "verify", file
], { encoding: "utf8" });

test("reference-only rehearsal remains replayable and every returned reading is supported", () => {
  const bytes = readFileSync(references);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), "2e41f3ef0efd4977d9b46e5c20e147198dc638d12474e724e8d19df8ccd95ed1");
  const { registration, registrationSha256, results } = JSON.parse(bytes.toString());
  assert.equal(registrationSha256, "dce21275db865fd99e2c038b1ce9d8a259e0990d8525c705b181079b8c7cb02a");
  assert.equal(registration.cases.length, 16);
  assert.equal(results.length, 2);
  const earlier = new Set(JSON.parse(readFileSync(receipt, "utf8")).registration.cases.map(
    (d: { original: string }) => d.original));
  for (const row of registration.cases) {
    assert.ok(!earlier.has(row.original));
    assert.doesNotMatch(JSON.stringify(row.index), /example|https?:|\/evidence\/|[a-f0-9]{64}|Google|conditional-conflict/);
  }
  for (const r of results) {
    assert.equal(r.onlySupported, true);
    assert.equal(r.byMethod.combined.invalidOrLate, 0);
    assert.equal(r.byMethod.combined.falseAllegations + r.byMethod.combined.falseReassurance, 0);
    assert.equal(r.byMethod.combined.supported + r.byMethod.combined.abstentions, 16);
    assert.equal(Object.values(r.selection).flat().length, 16);
  }
  const check = verifyReferences(references);
  assert.equal(check.status, 0, check.stderr);
});

test("substituting a reference or reinterpreting a withheld selection fails independent replay", t => {
  const folder = mkdtempSync(join(tmpdir(), "sbl-refs-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const candidate = join(folder, "candidate.json");
  for (const change of ["reference", "interpretation", "target"]) {
    const data = JSON.parse(readFileSync(references, "utf8"));
    const row = data.runs[0].rows.find((r: {method: string; answer: { verdict: string }}) =>
      r.method === "combined" && r.answer.verdict !== "abstain");
    if (change === "reference") row.reference = "none";
    else if (change === "interpretation") {
      // An unsupported model statement cannot silently stand in for the
      // locally precomputed, human-selected interpretation.
      const missing = data.runs[0].rows.find((r: { method: string; id: string }) => r.id === "R16" && r.method === "combined");
      missing.answer = data.registration.cases.at(-1).expected;
    } else data.registration.cases[0].target = null;
    writeFileSync(candidate, JSON.stringify(data));
    const check = verifyReferences(candidate);
    assert.equal(check.status, 1, change);
    assert.match(check.stderr, /AssertionError/, change);
  }
});

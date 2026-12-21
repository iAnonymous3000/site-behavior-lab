import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

const root = process.cwd();
const { checkRegister, requiredSuitesOfManifest } = require(path.join(root, "scripts/formal-verification-report.mjs"));
const { v1ProfileProblems } = require(path.join(root, "scripts/v1-release-contract.mjs"));
const register = readFileSync("docs/formal-verification.md", "utf8");

test("every required suite has current citations and exactly one reviewed execution scope", () => {
  const required = requiredSuitesOfManifest(root);
  assert.deepEqual(checkRegister(root, required), []);
  const manifest = JSON.parse(readFileSync("RELEASE_READINESS.json", "utf8"));
  const scopes = manifest.gates["formal-verification"].executionScopes;
  assert.deepEqual(Object.values(scopes).flat().sort(), required.map(({ id }: { id: string }) => id));
  assert.equal(scopes.production.length, 7);
  assert.equal(scopes.workspace.length, 5);
  assert.equal(scopes.legacy.length, 4);
  assert.equal(scopes.harness.length, 1);
  scopes.production.push(scopes.workspace.pop());
  assert.match(v1ProfileProblems(manifest).join("\n"), /execution scopes/);
  for (const text of ["ON1: discovery", "specs/turnstile-probe-cache/TurnstileProbeCache.tla", "EB1 catches a variant", "V3C catches a variant"]) {
    const stale = register.replaceAll(text, "retired citation");
    assert.ok(checkRegister(root, required, null, stale).length, text);
  }
});

test("the producer checks the named file, outcome and expanded family in the run", () => {
  const id = "lib/fv-online.test.ts";
  const name = "ON2 catches a lost earlier-page gap";
  const excerpt = register.split("\n").filter(line => line.includes(name) ||
    line.includes("specs/turnstile-probe-cache/TurnstileProbeCache.tla")).join("\n");
  const check = (file: string, outcome: string, title = name) =>
    checkRegister(root, [{ id }], { suites: [{ id: file, tests: [{ name: title, outcome }] }] }, excerpt);
  assert.deepEqual(check(id, "passed"), []);
  assert.match(check(id, "skipped").join(" "), /No passing test/);
  assert.match(check("lib/finite-check.test.ts", "passed").join(" "), /No passing test/);
  assert.match(check(id, "passed", name + " extended").join(" "), /No passing test/);
});

test("all ten comparison variants require exact passing results and unqualified titles are errors", () => {
  const id = "lib/fv-v3-comparisons.test.ts";
  const excerpt = register.split("\n").filter(line => line.includes("V3C catches a variant:") ||
    line.includes("specs/turnstile-probe-cache/TurnstileProbeCache.tla")).join("\n");
  const tests = Array.from(excerpt.matchAll(/"(V3C catches a variant: [^"]+)"/g), ([, name]) => ({ name, outcome: "passed" }));
  assert.equal(tests.length, 10);
  const check = (text = excerpt) => checkRegister(root, [{ id }], { suites: [{ id, tests }] }, text);
  assert.deepEqual(check(), []);
  for (const variant of tests) {
    variant.outcome = "skipped";
    assert.deepEqual(check(), ["No passing test for " + id + ": " + variant.name]);
    variant.outcome = "passed";
  }
  assert.match(check(excerpt.replace("`" + id + "`: ", "")).join("\n"), /Malformed citation/);
});

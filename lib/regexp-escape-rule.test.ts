import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

const PROJECT_ROOT = process.cwd();

// A replace whose replacement is a backslash before the match ("\\$&") or before
// a dot ("\\.") is a hand-rolled regular expression escape. Each one chose its own
// set of characters, and some chose too few: 223e6091 widened one that escaped
// only ">", and others escaped only the first dot. RegExp.escape escapes them all.
const HAND_ROLLED_ESCAPE = /\.replace(?:All)?\(\s*(?:\/(?:\\.|[^/\n\\])+\/[a-z]*|"[^"\n]*"|'[^'\n]*')\s*,\s*["'`]\\\\(?:\$&|\.)["'`]\s*\)/g;

/** Files that only Node 26 runs, where RegExp.escape always exists. */
function nodeOnlyFiles(): string[] {
  const files: string[] = [];
  const walk = (directory: string, keep: (name: string) => boolean): void => {
    for (const entry of readdirSync(path.join(PROJECT_ROOT, directory), { withFileTypes: true })) {
      const relative = path.posix.join(directory, entry.name);
      if (entry.isDirectory()) walk(relative, keep);
      else if (keep(entry.name)) files.push(relative);
    }
  };
  walk("lib", (name) => name.endsWith(".test.ts"));
  walk("scripts", (name) => name.endsWith(".mjs"));
  return files.sort();
}

function handRolledEscapesIn(source: string): string[] {
  return source.match(HAND_ROLLED_ESCAPE) ?? [];
}

test("the escape rule finds the incomplete escapes it was written for, and passes RegExp.escape", () => {
  const before223e6091 = 'new RegExp(`evaluate ${rule.replace(/[>]/g, "\\\\$&")}\\\\.`)';
  assert.deepEqual(handRolledEscapesIn(before223e6091), ['.replace(/[>]/g, "\\\\$&")']);
  assert.equal(handRolledEscapesIn('new RegExp(file.replace(".", "\\\\."))').length, 1);
  assert.equal(handRolledEscapesIn('new RegExp(version.replace(/\\./g, "\\\\."))').length, 1);
  assert.equal(handRolledEscapesIn('value.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\\\$&")').length, 1);
  assert.deepEqual(handRolledEscapesIn("new RegExp(RegExp.escape(file))"), []);
  assert.deepEqual(handRolledEscapesIn('line.replaceAll("(", "\\\\(")'), [], "a PDF string escape is not a pattern");
});

test("Node-only code escapes text for a regular expression with RegExp.escape", () => {
  const found = nodeOnlyFiles().flatMap((file) =>
    handRolledEscapesIn(readFileSync(path.join(PROJECT_ROOT, file), "utf8")).map((call) => `${file}: ${call}`)
  );
  assert.ok(nodeOnlyFiles().length > 100, "the walk must reach the test and script files");
  assert.deepEqual(found, [], "use RegExp.escape(value) instead of a hand-rolled escape");
});

test("the escape rule finishes on a long run of escaped dots", () => {
  // A backslash is consumed only with the character it escapes, so it is not
  // also an ordinary character of the run. Thirty escaped dots are not a
  // complete call: the scan matches nothing and finishes immediately.
  const bomb = ".replace(/" + "\\.".repeat(30);
  const started = process.hrtime.bigint();
  assert.deepEqual(handRolledEscapesIn(bomb), []);
  const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
  assert.ok(elapsedMs < 200, `the rule took ${elapsedMs} ms on a run of escaped dots`);
});

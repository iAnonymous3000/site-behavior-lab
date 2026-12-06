import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

const root = process.cwd();

// wasm-bindgen writes a blanket eslint directive into the declarations it generates.
const GENERATED = /^lib\/adblock-wasm\//;
const ESLINT_DIRECTIVE = /\beslint-(?:disable|enable)(?:-next-line|-line)?\b/;

test("no source file carries an eslint directive, because the repo runs no eslint", () => {
  const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 26 })
    .split("\0")
    .filter((file) => /\.(?:ts|tsx|mjs|cjs|js)$/.test(file) && !GENERATED.test(file));
  assert.ok(tracked.includes("lib/guards.ts"), "the tracked source files could not be listed");
  const offending = tracked.flatMap((file) =>
    readFileSync(path.join(root, file), "utf8")
      .split("\n")
      .flatMap((line, index) => (ESLINT_DIRECTIVE.test(line) ? [`${file}:${index + 1}: ${line.trim()}`] : []))
  );
  assert.deepEqual(
    offending,
    [],
    `Nothing reads these directives: package.json has no eslint and \`tsc --noEmit\` is the lint gate. ` +
      `Delete the comment. To allow a type error, use \`@ts-expect-error\` with the reason on the same line.\n${offending.join("\n")}`
  );
});

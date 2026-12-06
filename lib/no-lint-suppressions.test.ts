import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

const root = process.cwd();

// Walked, not listed by git: the image-Node lane runs this test in a copy with
// no .git. Every root must exist; a missing one fails the test.
const SOURCE_ROOTS = ["app", "bin", "calibration", "cloudflare", "investigation", "lib", "public", "research", "scripts", "test-fixtures"];
const SOURCE = /\.(?:ts|tsx|mjs|cjs|js)$/;
// wasm-bindgen writes a blanket eslint directive into the declarations it generates.
const GENERATED = /^lib\/adblock-wasm\//;
const ESLINT_DIRECTIVE = /\beslint-(?:disable|enable)(?:-next-line|-line)?\b/;

function sourceFiles(directory: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(path.join(root, directory), { withFileTypes: true })) {
    const relative = `${directory}/${entry.name}`;
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules" && !entry.name.startsWith(".")) found.push(...sourceFiles(relative));
    } else if (SOURCE.test(entry.name)) {
      found.push(relative);
    }
  }
  return found;
}

test("no source file carries an eslint directive, because the repo runs no eslint", () => {
  const rootFiles = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isFile() && SOURCE.test(entry.name))
    .map((entry) => entry.name);
  const sources = [...rootFiles, ...SOURCE_ROOTS.flatMap((directory) => sourceFiles(directory))].filter(
    (file) => !GENERATED.test(file)
  );
  assert.ok(sources.includes("lib/guards.ts"), "lib/guards.ts was not found under the source roots");
  const offending = sources.flatMap((file) =>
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

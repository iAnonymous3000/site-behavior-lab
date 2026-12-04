import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

/**
 * The design layer's mechanical rules, read from its own files. The judgment
 * rules (what a limit line says, what Tracer marks) stay in app/_design/README.md.
 */

const designDir = path.join(process.cwd(), "app", "_design");
const files = readdirSync(designDir).sort();
const sheets = files.filter((name) => name.endsWith(".css"));
const read = (name: string) => readFileSync(path.join(designDir, name), "utf8");
const withoutComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

/** Every custom property a sheet declares, with its value. */
function declarations(css: string): Array<{ name: string; value: string }> {
  const found: Array<{ name: string; value: string }> = [];
  for (const match of withoutComments(css).matchAll(/(?:^|[;{\s])(--[A-Za-z0-9_-]+)\s*:\s*([^;}]*)/g)) {
    found.push({ name: match[1], value: match[2].trim() });
  }
  return found;
}

test("every token the design layer defines is an --a- token", () => {
  const tokens = declarations(read("tokens.css"));
  assert.ok(tokens.length > 50, `tokens.css declares only ${tokens.length} properties`);
  const foreign = tokens.filter((token) => !token.name.startsWith("--a-")).map((token) => token.name);
  assert.deepEqual(foreign, [], "tokens.css declares a property outside the --a- namespace");
});

test("no older signal color keeps a meaning on a rebuilt page", () => {
  // base.css maps the older sheet's signal colors onto the layer's own inks,
  // so a page that still uses them shows no good or bad color.
  const signals = declarations(read("base.css")).filter((token) => token.name.startsWith("--sig-"));
  assert.ok(signals.length >= 10, `base.css bridges only ${signals.length} signal colors`);
  for (const { name, value } of signals) {
    assert.match(value, /^var\(--a-(?:carbon|slate|bench)\)$/, `${name} is ${value}, a color with a meaning`);
  }
});

test("no stylesheet or component of the design layer asks for anything from another origin", () => {
  assert.ok(sheets.length >= 10, `only ${sheets.length} stylesheets found`);
  for (const sheet of sheets) {
    const css = withoutComments(read(sheet));
    assert.doesNotMatch(css, /@import\b/, `${sheet} imports another stylesheet`);
    for (const match of css.matchAll(/url\(\s*(["']?)([^"')]*)\1\s*\)/g)) {
      const target = match[2];
      if (target.startsWith("data:")) continue;
      assert.doesNotMatch(target, /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i, `${sheet} loads ${target}`);
      assert.ok(existsSync(path.resolve(designDir, target)), `${sheet} names ${target}, which is not in the repository`);
    }
  }
  for (const source of files.filter((name) => /\.(?:tsx?|css)$/.test(name))) {
    assert.doesNotMatch(read(source), /fonts\.(?:googleapis|gstatic)\.com/, `${source} names a Google font host`);
  }
  for (const component of files.filter((name) => /\.tsx?$/.test(name))) {
    const text = read(component);
    assert.doesNotMatch(text, /\b(?:src|href)=\{?["'](?:https?:)?\/\//, `${component} loads a resource from another origin`);
    assert.doesNotMatch(text, /<link\b/, `${component} renders a link element`);
  }
});

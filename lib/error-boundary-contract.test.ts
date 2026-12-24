import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { renderTsxComponent } from "./v3-test-render";

// First-ever coverage of the two error boundaries. The unit harness compiles
// only lib/*.ts (no JSX), and Next's dev overlay swallows global-error, so
// nothing renders these components in any gate today; a deleted retry button
// or a base-path-unsafe recovery link would ship silently. These pins hold
// the RECOVERY CONTRACT in the source: every affordance a stranded reader
// needs, and the constraints each boundary documents for itself.

function boundarySource(name: string): string {
  return readFileSync(path.join(process.cwd(), "app", name), "utf8");
}

for (const name of ["error.tsx", "global-error.tsx"]) {
  test(`${name} keeps the full recovery contract`, () => {
    const source = boundarySource(name);
    // A fresh request retries server reads and failed script downloads.
    assert.match(source, /<button className="primary-button" type="button" onClick=\{\(\) => window\.location\.reload\(\)\}>Retry<\/button>/);
    // Both escape hatches, routed through staticAssetPath so they survive a
    // base-path deployment even when the app shell is the thing that broke.
    assert.match(source, /href=\{staticAssetPath\("\/"\)\}/);
    assert.match(source, /href=\{staticAssetPath\("\/directory\/"\)\}/);
    assert.doesNotMatch(
      source,
      /href="\//,
      "recovery links must never hardcode root-relative paths; base-path deployments would 404"
    );
    // Announced as an alert and labelled for assistive tech.
    assert.match(source, /role="alert"/);
    assert.match(source, /aria-labelledby="/);
    // Client component contract Next requires of boundaries.
    assert.match(source, /^"use client";/);
    assert.match(source, /can clear unsaved work/);
  });
}

test("global-error.tsx owns the document, error.tsx never does", () => {
  const globalError = boundarySource("global-error.tsx");
  // The root boundary replaces the whole document, so it must render html and
  // body itself and carry its own stylesheet import; the route boundary must
  // NOT, because it renders inside the still-mounted root layout.
  assert.match(globalError, /<html lang="en">/);
  assert.match(globalError, /<title>Page could not load · Site Behavior Lab<\/title>/);
  assert.match(globalError, /<body>/);
  assert.match(globalError, /import "\.\/_design\/tokens\.css";/);
  assert.match(globalError, /import "\.\/_design\/base\.css";/);
  assert.match(globalError, /className="app-shell route-state-shell da"/);

  const routeError = boundarySource("error.tsx");
  assert.doesNotMatch(routeError, /<html/);
  assert.doesNotMatch(routeError, /<body>/);
});

// The boundaries' rule above, held for every page and component: a plain
// anchor gets no base-path prefix, so a root-relative href on one resolves at
// the host root on a base-path deployment. Page links use next/link, which
// adds the base path; file links use staticAssetPath or sitePagesBasePath.
function appSources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return appSources(full);
    return /\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

test("no plain anchor under app/ hardcodes a root-relative href", () => {
  const files = appSources(path.join(process.cwd(), "app"));
  for (const expected of ["app/status/status-evidence.tsx", "app/methodology/page.tsx", "app/_components/v3/ReportViewV3.tsx"]) {
    assert.ok(files.includes(path.join(process.cwd(), expected)), `the scan must reach ${expected}`);
  }
  const offenders: string[] = [];
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(/href=(?:["']|\{\s*["'`])\/(?!\/)/g)) {
      // The element this attribute belongs to is the nearest tag opener before it.
      const opener = /^<([A-Za-z][\w.]*)/.exec(source.slice(source.lastIndexOf("<", match.index)));
      if (opener?.[1] === "a") {
        const line = source.slice(0, match.index).split("\n").length;
        offenders.push(`${path.relative(process.cwd(), file)}:${line}`);
      }
    }
  }
  assert.deepEqual(offenders, [], "use next/link, staticAssetPath or sitePagesBasePath instead of a root-relative plain anchor");
});

// The source scan above sees literal hrefs only. The catalog's calibration
// schema link takes its href from a variable, so render the page with a Pages
// base path and read the href it emits.
test("the catalog links the calibration study schema under the Pages base path", () => {
  const basePath = "/site-behavior-lab";
  const previous = process.env.NEXT_PUBLIC_SITE_BEHAVIOR_LAB_PAGES_BASE_PATH;
  process.env.NEXT_PUBLIC_SITE_BEHAVIOR_LAB_PAGES_BASE_PATH = basePath;
  try {
    const html = renderTsxComponent("app/catalog/page.tsx", "default", {});
    const hrefs = [...html.matchAll(/href="([^"]*detector-calibration-study\.v3\.schema\.json)"/g)].map((match) => match[1]);
    assert.equal(hrefs.length, 1, "the catalog renders one calibration schema link");
    assert.equal(hrefs[0].startsWith(`${basePath}/`), true, `the schema link ${hrefs[0]} must start with the Pages base path`);
  } finally {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_SITE_BEHAVIOR_LAB_PAGES_BASE_PATH;
    else process.env.NEXT_PUBLIC_SITE_BEHAVIOR_LAB_PAGES_BASE_PATH = previous;
  }
});

test("retry requests a fresh document without reusing a failed render", async () => {
  const { mountWithHooksV3 } = await import("./v3-test-hooks");
  let reloads = 0;
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  try {
    Object.defineProperty(globalThis, "window", { configurable: true, value: { location: { reload() { reloads++; } } } });
    for (const name of ["error.tsx", "global-error.tsx"]) {
      const view = mountWithHooksV3("app/" + name, "default", {});
      const html = view.render();
      assert.ok(html.includes("can clear unsaved work"));
      const retry = view.findElement((tag, props) => tag === "button" && props.children === "Retry");
      (retry.onClick as () => void)();
      view.unmount();
    }
    assert.equal(reloads, 2);
  } finally {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  }
});

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

const root = process.cwd();
const packageJson = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as {
  scripts: Record<string, string>;
};

function commandsReachableFrom(rootScript: string): string[] {
  const visited = new Set<string>();
  const commands: string[] = [];
  const visit = (name: string) => {
    if (visited.has(name)) return;
    visited.add(name);
    const command = packageJson.scripts[name];
    if (command === undefined) return;
    commands.push(command);
    for (const hop of command.matchAll(/npm run ([\w:-]+)/g)) visit(hop[1]);
  };
  visit(rootScript);
  return commands;
}

test("test:unit reaches every lib suite directory and its build includes every suite", (t) => {
  const reachable = commandsReachableFrom("test:unit").join("\n");
  const explicit = (JSON.parse(readFileSync(path.join(root, "tsconfig.test.json"), "utf8")) as { files?: string[] }).files ?? [];
  const directories = new Set<string>();
  const missing: string[] = [];
  // The glob still expands if the compiler silently drops one suite. Check
  // the build running this test, unless invoked directly on the TS source.
  assert.ok(t.filePath);
  const outputRoot = t.filePath.endsWith(".ts") ? null : path.dirname(path.dirname(t.filePath));
  const walk = (relative: string) => {
    for (const entry of readdirSync(path.join(root, relative), { withFileTypes: true })) {
      if (entry.isDirectory()) walk(`${relative}/${entry.name}`);
      else if (entry.name.endsWith(".test.ts") &&
        (!entry.name.startsWith("investigation-") || explicit.includes(`${relative}/${entry.name}`))) {
        directories.add(relative);
        if (outputRoot && !existsSync(path.join(outputRoot, relative, entry.name.replace(/\.ts$/, ".js")))) {
          missing.push(`${relative}/${entry.name}`);
        }
      }
    }
  };
  walk("lib");
  assert.deepEqual(missing, [], "these lib unit suites produced no test file for their glob");
  assert.ok(directories.has("lib"), "the lib suites could not be located");
  assert.ok(directories.has("lib/corpus-overview-suite"), "the shared-corpus group could not be located");

  for (const directory of directories) {
    assert.ok(
      reachable.includes(`.unit-test-dist/${directory}/*.test.js`),
      `${directory}/*.test.ts compiles but runs in no npm script reachable from test:unit`
    );
  }
});

/**
 * The unit lanes skip every investigation-*.test.ts under lib (above), and the
 * investigation build compiles them. Five such suites compiled there and ran
 * in no stage, since every stage named only files under investigation/test/.
 */
test("every investigation suite is named by a stage test:investigation:all reaches, which a workflow runs, outside test:unit", () => {
  const unitReachable = commandsReachableFrom("test:unit").join("\n");
  assert.equal(unitReachable.includes("test:investigation"), false, "investigation tests must stay outside scanner test:unit");
  const invReachable = commandsReachableFrom("test:investigation:all").join("\n");
  assert.ok(invReachable.includes("tsc -p tsconfig.investigation-test.json"));
  assert.ok(invReachable.includes("scripts/tla-case-machine-conformance.test.mjs"));
  assert.ok(workflowNpmScripts().includes("test:investigation:all"), "no workflow runs test:investigation:all");

  const suites: string[] = [];
  const walk = (relative: string, keep: (name: string) => boolean) => {
    for (const entry of readdirSync(path.join(root, relative), { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules") walk(`${relative}/${entry.name}`, keep);
      } else if (keep(entry.name)) {
        suites.push(`${relative}/${entry.name}`);
      }
    }
  };
  walk("lib", (name) => name.startsWith("investigation-") && name.endsWith(".test.ts"));
  walk("investigation", (name) => name.endsWith(".test.ts"));
  for (const known of ["lib/investigation-seam-setting.test.ts", "investigation/test/case-exploration.test.ts"]) {
    assert.ok(suites.includes(known), `${known} could not be located`);
  }
  const expected = suites.map((file) => `.investigation-test-dist/${file.replace(/\.ts$/, ".js")}`).sort();

  // Only a file the investigation stage runner is given counts as run.
  const named = new Set<string>();
  for (const command of commandsReachableFrom("test:investigation:all")) {
    for (const step of command.split("&&")) {
      if (!step.includes("scripts/investigation-test-stage.mjs")) continue;
      for (const match of step.matchAll(/\.investigation-test-dist\/\S+\.test\.js/g)) named.add(match[0]);
    }
  }
  assert.deepEqual(
    expected.filter((file) => !named.has(file)),
    [],
    "these investigation suites compile and run in no stage test:investigation:all reaches: name each in one"
  );
  assert.deepEqual(
    [...named].filter((file) => !expected.includes(file)).sort(),
    [],
    "these named investigation suites have no source file"
  );
});

test("the scripts suites that guard a fixed fault run in a stage test:unit reaches", () => {
  // A scripts suite runs in CI only through test:unit, whose tail leg runs
  // every stage chained after the lanes step. The tracker-source pattern test
  // in calibration-cname-reference-lib.test.mjs was added with its fix but ran
  // only under test:calibration-tools, which nothing in CI called then.
  const reachable = commandsReachableFrom("test:unit").join("\n");
  for (const suite of ["scripts/calibration-cname-reference-lib.test.mjs", "scripts/pdf-text-lib.test.mjs"]) {
    assert.ok(reachable.includes(suite), `${suite} runs in no npm script reachable from test:unit, so CI never runs it`);
  }
});

/**
 * Stages that need something CI does not have, each with the reason. A stage
 * listed here runs only by hand. Keep the list short: a reason must name what
 * is missing, not that the stage is slow.
 */
const STAGES_RUN_BY_HAND: Readonly<Record<string, string>> = {
  "test:smoke:scanner": "visits a running scanner at BASE_URL",
  "test:smoke:scanner-fidelity": "posts to a running scanner at BASE_URL",
  "test:smoke:durable-job-replay": "historical durable-job replay requires the retired submission route",
  "test:smoke:encrypted-watches": "needs a deployed encrypted-watch topology"
};

function workflowTexts(): string[] {
  const workflowDirectory = path.join(root, ".github", "workflows");
  return [
    ...readdirSync(workflowDirectory)
      .filter((name) => /\.ya?ml$/.test(name))
      .map((name) => readFileSync(path.join(workflowDirectory, name), "utf8")),
    readFileSync(path.join(root, "action.yml"), "utf8")
  ];
}

function workflowNpmScripts(): string[] {
  return [...new Set(workflowTexts().flatMap((text) => [...text.matchAll(/npm run ([\w:.-]+)/g)].map((match) => match[1])))];
}

/**
 * Eight test stages ran in no workflow and no gate from the 2026-11-25 CI
 * change until 2026-12-05. Their suites went on passing nowhere, and fourteen
 * of their tests had gone stale (eleven read workflows that change removed)
 * before anyone ran them again.
 */
test("every test stage runs in CI, through test:unit or a workflow, unless it names what CI lacks", () => {
  const reached = new Set<string>();
  const visit = (name: string) => {
    if (reached.has(name) || packageJson.scripts[name] === undefined) return;
    reached.add(name);
    for (const hop of packageJson.scripts[name].matchAll(/npm run ([\w:.-]+)/g)) visit(hop[1]);
  };
  for (const name of workflowNpmScripts()) visit(name);
  assert.ok(reached.has("test:unit"), "no workflow runs test:unit, so this check reads nothing");

  const stages = Object.keys(packageJson.scripts).filter((name) => name === "test" || name.startsWith("test:"));
  const unreached = stages.filter((name) => !reached.has(name) && !(name in STAGES_RUN_BY_HAND));
  assert.deepEqual(unreached, [], "these test stages run in no workflow: chain each into test:unit or a workflow");

  const staleExceptions = Object.keys(STAGES_RUN_BY_HAND).filter(
    (name) => packageJson.scripts[name] === undefined || reached.has(name)
  );
  assert.deepEqual(staleExceptions, [], "these listed stages are gone or now run in CI: remove them from the list");
});

/**
 * A stage that CI reaches still runs only the files it names. The same CI
 * change dropped scripts/v1-qualification.test.mjs from test:unit, and no
 * other stage named it, while docs/v1-release-qualification.md went on saying
 * the unit suite runs it.
 */
test("every scripts and research test file is named by a command CI runs", () => {
  const reached = new Set<string>();
  const visit = (name: string) => {
    if (reached.has(name) || packageJson.scripts[name] === undefined) return;
    reached.add(name);
    for (const hop of packageJson.scripts[name].matchAll(/npm run ([\w:.-]+)/g)) visit(hop[1]);
  };
  for (const name of workflowNpmScripts()) visit(name);
  const runText = [...reached].map((name) => packageJson.scripts[name]).join("\n");
  // The dist/schema launcher runs a suite by a name in its own table, as
  // directory and file parts; test:calibration-producer reaches it by name.
  const launcher = readFileSync(path.join(root, "scripts", "run-schema-cli.mjs"), "utf8");
  const launched = [...runText.matchAll(/node scripts\/run-schema-cli\.mjs ([\w-]+)/g)].map((match) => {
    const parts = /\[([^\]]*)\]/.exec(launcher.slice(launcher.indexOf(`"${match[1]}": [`)))?.[1] ?? "";
    return [...parts.matchAll(/"([^"]+)"/g)].map((part) => part[1]).join("/");
  });
  // A workflow may also run a suite itself, outside any npm script.
  const named = `${runText}\n${launched.join("\n")}\n${workflowTexts().join("\n")}`;

  const files: string[] = [];
  const walk = (relative: string) => {
    for (const entry of readdirSync(path.join(root, relative), { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules") walk(`${relative}/${entry.name}`);
      } else if (/\.test\.m?js$/.test(entry.name)) {
        files.push(`${relative}/${entry.name}`);
      }
    }
  };
  walk("scripts");
  walk("research");
  assert.ok(files.length > 30, `only ${files.length} scripts and research test files were found`);
  assert.ok(launched.includes("scripts/calibration-study-lib.test.mjs"), "the dist/schema launcher's suite was not resolved");
  const unnamed = files.filter((file) => !named.includes(file));
  assert.deepEqual(unnamed, [], "these test files run in no command CI reaches: name each in a stage that test:unit or a workflow runs");
});

function workflowEventPaths(yaml: string, event: "push" | "pull_request"): string[] | null {
  const lines = yaml.split(/\r?\n/);
  const onIndex = lines.findIndex((line) => /^on:\s*(?:#.*)?$/.test(line));
  if (onIndex === -1) return null;

  let onChildIndent: number | null = null;
  let eventIndex = -1;
  const eventHeader = new RegExp(`^\\s+${RegExp.escape(event)}:\\s*(?:#.*)?$`);
  for (let i = onIndex + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\s*(?:#.*)?$/.test(line)) continue;
    const indent = line.length - line.trimStart().length;
    if (indent === 0) break;
    if (onChildIndent === null) onChildIndent = indent;
    if (indent === onChildIndent && eventHeader.test(line)) {
      eventIndex = i;
      break;
    }
  }
  if (eventIndex === -1 || onChildIndent === null) return null;

  let eventChildIndent: number | null = null;
  let pathsIndex = -1;
  for (let i = eventIndex + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\s*(?:#.*)?$/.test(line)) continue;
    const indent = line.length - line.trimStart().length;
    if (indent <= onChildIndent) break;
    if (eventChildIndent === null) eventChildIndent = indent;
    if (indent === eventChildIndent && /^\s+paths:\s*(?:#.*)?$/.test(line)) {
      pathsIndex = i;
      break;
    }
  }
  if (pathsIndex === -1 || eventChildIndent === null) return null;

  const globs: string[] = [];
  for (let i = pathsIndex + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\s*(?:#.*)?$/.test(line)) continue;
    const indent = line.length - line.trimStart().length;
    if (indent < eventChildIndent || (indent === eventChildIndent && !line.trimStart().startsWith("-"))) break;
    const item = /^\s+-\s+(?:"([^"]+)"|'([^']+)'|([^#\s]+))\s*(?:#.*)?$/.exec(line);
    if (!item) continue;
    globs.push(item[1] ?? item[2] ?? item[3]);
  }
  return globs;
}

function workflowPathPattern(glob: string): RegExp {
  return new RegExp(
    `^${glob
      .split("**")
      .map((part) => part.split("*").map((piece) => RegExp.escape(piece)).join("[^/]*"))
      .join(".*")}$`
  );
}

function workflowPathsMatchFile(globs: readonly string[], file: string): boolean {
  let matched = false;
  for (const glob of globs) {
    if (glob.startsWith("!")) {
      if (workflowPathPattern(glob.slice(1)).test(file)) matched = false;
    } else if (workflowPathPattern(glob).test(file)) {
      matched = true;
    }
  }
  return matched;
}

function missingInvestigationEventTriggers(yaml: string, requiredFiles: readonly string[]): string[] {
  const missing: string[] = [];
  for (const event of ["push", "pull_request"] as const) {
    const globs = workflowEventPaths(yaml, event);
    if (!globs || globs.length === 0) {
      missing.push(`${event}: <missing paths filter>`);
      continue;
    }
    for (const file of requiredFiles) {
      if (!workflowPathsMatchFile(globs, file)) {
        missing.push(`${event}: ${file}`);
      }
    }
  }
  return missing;
}

const INVESTIGATION_SHARED_INPUTS = [
  "package.json",
  "tsconfig.json",
  "test-fixtures/miniflare.ts",
  "tools/adblock-wasm/reproducibility-contract.json",
  "scripts/guarded-test-stage.mjs",
  "scripts/unit-test-lanes.mjs",
  "scripts/unit-test-serial-lane.json",
  "scripts/tla-tools-lib.mjs",
  "lib/finite-check.ts",
  "lib/bounded-spawn.ts",
  "lib/seeded-property.ts",
  "lib/url-safety.ts",
  "lib/investigation-seam-setting.test.ts"
] as const;

const INVESTIGATION_SEAM_TRIGGER_FILES = [
  ...INVESTIGATION_SHARED_INPUTS,
  "Dockerfile",
  "package-lock.json",
  "lib/scanner.ts",
  "lib/frame-reads.ts",
  "lib/seam-visit-mark.ts",
  "cloudflare/investigation-worker.ts",
  "wrangler.investigation.jsonc"
] as const;

/**
 * The investigation seam and workspace suites live outside test:unit and run
 * only in the Investigation Workspace workflow, so edits to the scanner,
 * frame-read, seam-mark, workspace Worker entry, or workspace config files
 * they guard must start both push and pull_request runs without triggering on
 * the public container Worker.
 */
test("investigation workflow push and pull_request path filters independently cover seam and workspace files", () => {
  const workflow = readFileSync(path.join(root, ".github", "workflows", "investigation.yml"), "utf8");
  const guardSource = readFileSync(path.join(root, "lib", "investigation-seam-guard.test.ts"), "utf8");
  const seamGuardFiles = [...new Set([...guardSource.matchAll(/\bread\("(lib\/[^"]+)"\)/g)].map((match) => match[1]))].sort();
  assert.ok(
    seamGuardFiles.includes("lib/scanner.ts"),
    "the seam guard's target files could not be read"
  );

  const requiredFiles = [
    ...new Set(["lib/investigation-seam.ts", ...INVESTIGATION_SEAM_TRIGGER_FILES, ...seamGuardFiles])
  ].sort();
  for (const file of requiredFiles) {
    assert.ok(existsSync(path.join(root, file)), `${file} does not exist on disk`);
  }

  for (const event of ["push", "pull_request"] as const) {
    const globs = workflowEventPaths(workflow, event);
    assert.ok(globs && globs.length > 0, `investigation.yml ${event}.paths could not be read`);
    for (const file of requiredFiles) {
      assert.ok(
        workflowPathsMatchFile(globs, file),
        `investigation.yml ${event}.paths does not match ${file}`
      );
    }
    assert.equal(
      workflowPathsMatchFile(globs, "cloudflare/container-worker.ts"),
      false,
      `investigation.yml ${event}.paths must not trigger on cloudflare/container-worker.ts`
    );
  }
  assert.deepEqual(missingInvestigationEventTriggers(workflow, requiredFiles), []);
});

test("investigation workflow trigger check catches a missing or negated path on either event independently", () => {
  const fixture = (pushPaths: readonly string[], pullRequestPaths: readonly string[]) =>
    [
      "name: Investigation Workspace",
      "on:",
      "  push:",
      "    branches:",
      "      - main",
      "    paths:",
      ...pushPaths.map((entry) => `      - ${entry}`),
      "  pull_request:",
      "    paths:",
      ...pullRequestPaths.map((entry) => `      - ${entry}`),
      "  workflow_dispatch:"
    ].join("\n");

  const allQuoted = INVESTIGATION_SEAM_TRIGGER_FILES.map((file) => `"${file}"`);
  assert.deepEqual(
    missingInvestigationEventTriggers(fixture(allQuoted, allQuoted), INVESTIGATION_SEAM_TRIGGER_FILES),
    []
  );

  for (const file of INVESTIGATION_SEAM_TRIGGER_FILES) {
    const withoutFile = INVESTIGATION_SEAM_TRIGGER_FILES.filter((candidate) => candidate !== file).map(
      (candidate) => `"${candidate}"`
    );

    assert.deepEqual(
      missingInvestigationEventTriggers(fixture(withoutFile, allQuoted), INVESTIGATION_SEAM_TRIGGER_FILES),
      [`push: ${file}`]
    );
    assert.deepEqual(
      missingInvestigationEventTriggers(fixture(allQuoted, withoutFile), INVESTIGATION_SEAM_TRIGGER_FILES),
      [`pull_request: ${file}`]
    );
    assert.deepEqual(
      missingInvestigationEventTriggers(
        fixture([...allQuoted, `"!${file}"`], allQuoted),
        INVESTIGATION_SEAM_TRIGGER_FILES
      ),
      [`push: ${file}`]
    );
    assert.deepEqual(
      missingInvestigationEventTriggers(
        fixture(allQuoted, [...allQuoted, `"!${file}"`]),
        INVESTIGATION_SEAM_TRIGGER_FILES
      ),
      [`pull_request: ${file}`]
    );
  }

  // Formatting variations (single quotes, unquoted entries, inline comments,
  // reordered events) still parse and attribute missing paths per event.
  const reorderedMixedQuotes = [
    "on:",
    "  pull_request:",
    "    paths:",
    "      - Dockerfile",
    "      - package-lock.json",
    ...INVESTIGATION_SHARED_INPUTS.map((file) => "      - " + file),
    "      - 'lib/scanner.ts' # single-quoted",
    "      - lib/frame-reads.ts",
    '      - "lib/seam-visit-mark.ts"',
    '      - "cloudflare/investigation-*"',
    '      - "wrangler.*.jsonc"',
    "  push:",
    "    paths:",
    "      - Dockerfile",
    "      - package-lock.json",
    ...INVESTIGATION_SHARED_INPUTS.map((file) => "      - " + file),
    "      - lib/scanner.ts",
    "      - 'lib/seam-visit-mark.ts'",
    "      - cloudflare/investigation-*",
    "      - wrangler.*.jsonc"
  ].join("\n");
  assert.deepEqual(
    missingInvestigationEventTriggers(reorderedMixedQuotes, INVESTIGATION_SEAM_TRIGGER_FILES),
    ["push: lib/frame-reads.ts"]
  );
});

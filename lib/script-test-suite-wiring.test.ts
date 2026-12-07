import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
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

test("every lib test directory runs in an npm script that test:unit reaches", () => {
  const reachable = commandsReachableFrom("test:unit").join("\n");
  const directories = new Set<string>();
  const walk = (relative: string) => {
    for (const entry of readdirSync(path.join(root, relative), { withFileTypes: true })) {
      if (entry.isDirectory()) walk(`${relative}/${entry.name}`);
      else if (entry.name.endsWith(".test.ts") && !entry.name.startsWith("investigation-")) {
        directories.add(relative);
      }
    }
  };
  walk("lib");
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
  "test:smoke:durable-job-replay": "needs a deployed durable-jobs topology",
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

import { createHash } from "node:crypto";
import { chmodSync, cpSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import type { Server } from "node:http";
import { HANDLER_ORIGIN } from "../core/case-container";
import { liveAttemptRows, readCaptureRecord, type LiveOutput } from "../core/live-attempt";
import { CASES_BINDING, CREATE_FIELDS, CREATE_PLAN, hostWorld, OBJECTS_BINDING } from "./case-host-fixture";
import { canonicalBytes } from "../core/canonical-json";
import { actorsFor, ATTEMPT_IDS, IDENTITY_ALDER, logEvent, risingClock, runScript } from "./case-fixture";
import { verifiedOwnerActor } from "./log-fixture";
import { NOW_MS } from "./token-fixture";
import { memoryStores } from "./memory-log-store";
import { attemptPlanBytes } from "../core/attempt-plan";
import { putEvidence } from "../core/case-log";
import { runCommand } from "../core/case-store";
import { RUNNER_CALL_CAPS, RUNNER_CALL_HEADER, RUNNER_CASE_HEADER, RUNNER_DIGEST_HEADER, RUNNER_TOKEN_HEADER, runnerHandler } from "../core/runner-handler";
import { configurationKey, decodeEvent } from "../core/case-events";
import { CLEANUP_EVENT_TYPES, MAX_RUNNER_OBJECTS_PER_ATTEMPT, MAX_RUNNER_OBJECT_BYTES_PER_ATTEMPT, RUNNER_EVENT_TYPES } from "../core/case-runner";
import path from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSyncBounded } from "../../lib/bounded-spawn";
import { assertCaughtBy, holds } from "../../lib/finite-check";
import { RECORDER_6_8_0 } from "../core/recorder-shapes-6-8-0";

/**
 * The S4 runner folder (investigation/runner) holds a local image's Dockerfile, a fixture harness and
 * its fixture pages. Nothing that builds or serves the scanner, the site or the workspace may reach it,
 * the folder may name no real site, and its guard proxy is the fixture run's own: it allows only the
 * driver's loopback origins and is not the scanner's guard (lib/public-scan-proxy.ts), which refuses
 * loopback by design. Each check below is shown to catch a planted case.
 */
const ROOT = process.cwd();
const RUNNER = "investigation/runner";
const HARNESS = `${RUNNER}/s4/harness`;
const SELF = "investigation/test/runner-boundaries.test.ts";

/**
 * The only files outside the runner folder that may name it: the two harness suites in scripts/, which
 * load the harness to test it, and the inventory generator, which reads the runner's lockfile and its
 * Node manifest as data and imports nothing from the folder.
 */
const NAMERS = ["scripts/investigation-runner-controls.test.mjs", "scripts/investigation-runner-driver-core.test.mjs", "scripts/third-party-inventory.mjs"];

/** Every folder that holds code which builds, serves or tests anything, read for a name of the runner folder. */
const CODE_FOLDERS = ["app", "cloudflare", "lib", "scripts", "research", "calibration", "tools", "investigation/core", "investigation/local", "investigation/test"];
const CODE = /\.(?:tsx?|mjs|cjs|jsx?)$/;

type Read = (file: string) => string;
type List = () => readonly string[];
const read: Read = (file) => readFileSync(path.join(ROOT, file), "utf8");
const filesUnder = (folder: string, keep: RegExp = /./): string[] =>
  (readdirSync(path.join(ROOT, folder), { recursive: true, encoding: "utf8" }) as string[])
    .filter((name) => !name.split(path.sep).includes("node_modules") && !name.split(path.sep).includes("target") && keep.test(name))
    .map((name) => `${folder}/${name.split(path.sep).join("/")}`)
    .filter((file) => statSync(path.join(ROOT, file)).isFile())
    .sort();
const codeFiles: List = () => CODE_FOLDERS.flatMap((folder) => filesUnder(folder, CODE));
const runnerFiles: List = () => filesUnder(RUNNER);

const NAMED = "no code outside the runner folder names it, other than its two harness suites and the inventory generator";
const checkNamers = (readFile: Read = read, list: List = codeFiles) => {
  const files = list();
  holds(NAMED, files.some((file) => file.startsWith("lib/")) && files.some((file) => file.startsWith("app/")), () => "the code folders could not be located");
  for (const file of files) {
    if (file === SELF || NAMERS.includes(file)) continue;
    holds(NAMED, !/investigation\/runner|runner\/s4/.test(readFile(file)), () => file);
  }
};

test("no code outside the runner folder names it, other than its harness suites and the inventory generator that reads it as data", async () => {
  checkNamers();
  const plant = (target: string, line: string): Read => (file) => (file === target ? `${line}\n${read(file)}` : read(file));
  await assertCaughtBy("the scanner's guard importing the fixture guard", NAMED, () => checkNamers(plant("lib/public-scan-proxy.ts", 'import { startGuardProxy } from "../investigation/runner/s4/harness/guard-proxy.mjs";')));
  await assertCaughtBy("a page naming the runner", NAMED, () => checkNamers(plant("app/page.tsx", "// see investigation/runner/s4/COMMANDS.md")));
  await assertCaughtBy("a workspace core module reaching the harness", NAMED, () => checkNamers(plant("investigation/core/recorder-shapes-6-8-0.ts", 'export * from "../runner/s4/harness/driver-core.mjs";')));
});

const SELF_CONTAINED = "the harness imports only Node's own modules and its own files";
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*(?:\(\s*)?|\brequire\s*\(\s*)["']([^"']+)["']/g;
const checkImports = (readFile: Read = read) => {
  const modules = filesUnder(HARNESS, /\.mjs$/);
  holds(SELF_CONTAINED, modules.length >= 6, () => "the harness modules could not be located");
  for (const file of modules) {
    for (const [, specifier] of readFile(file).matchAll(SPECIFIER)) {
      const inside = specifier.startsWith("./") && path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier)).startsWith(`${HARNESS}/`);
      holds(SELF_CONTAINED, specifier.startsWith("node:") || inside, () => ({ file, specifier }));
    }
  }
};

test("the harness imports only Node's own modules and its own files, never the scanner's code", async () => {
  checkImports();
  const plant = (line: string): Read => (file) => (file === `${HARNESS}/run-fixtures.mjs` ? `${line}\n${read(file)}` : read(file));
  await assertCaughtBy("the driver importing the scanner", SELF_CONTAINED, () => checkImports(plant('import { scanSite } from "../../../../lib/scanner.ts";')));
  await assertCaughtBy("a side effect import in the harness", SELF_CONTAINED, () => checkImports(plant('import "foreign-package";')));
  await assertCaughtBy("the driver importing a package", SELF_CONTAINED, () => checkImports(plant('import { chromium } from "playwright-core";')));
  await assertCaughtBy("a relative import that climbs out", SELF_CONTAINED, () => checkImports(plant('import x from "./../../../core/ids.ts";')));
});

/** A host's labels joined at run time, so this file's own text holds no host it lists. */
const dotted = (...labels: readonly string[]) => labels.join(".");
/**
 * The real hosts the runner folder names on purpose, none of them a site a fixture visits: the registry
 * of the scanner's pinned base image, in the command list; and in the second Node's manifest, the
 * Node.js release site its archives and checksum file came from and the raw file host of the pinned
 * release-keys commit that signed them.
 */
const ALLOWED_HOSTS = new Set([dotted("mcr", "microsoft", "com"), dotted("nodejs", "org"), dotted("raw", "githubusercontent", "com")]);
/** Where every runner lockfile entry must come from. */
const REGISTRY = `https://${dotted("registry", "npmjs", "org")}/`;
const HOST = /\b(?:[a-z0-9-]+\.)+(?:com|net|org|io|co|gov|edu|dev|app|ai|tv|me|us|uk|de|fr|jp|cn|ru|xyz|info|biz|site|online|cloud|page)\b/gi;
const IP = /\b\d{1,3}(?:\.\d{1,3}){3}\b/g;
/** Loopback and the three documentation ranges (RFC 5737), which route nowhere. */
const harmlessIp = (ip: string) => /^127\./.test(ip) || /^192\.0\.2\./.test(ip) || /^198\.51\.100\./.test(ip) || /^203\.0\.113\./.test(ip);
/**
 * The three second-level names RFC 2606 reserves for examples, and every name under them: the S3
 * fixture hosts and the scan URL the S5c fixture runs visit, which the scanner's own proxy hands to
 * the fixture origin inside a container with no network. A name that only ends like one of them is
 * not one of them.
 */
const RESERVED_NAMES = [dotted("example", "com"), dotted("example", "org"), dotted("example", "net")];
const reservedName = (host: string) => RESERVED_NAMES.some((name) => host === name || host.endsWith(`.${name}`));
/**
 * The one address outside those ranges the folder may name, and the one file that may name it: the S5c
 * stub resolver's answer. The scanner's guard refuses a target whose address it does not read as
 * public before it connects, so the stub must answer with one that does; the container has no network,
 * so it is never contacted. lib/investigation-seam-setting.test.ts gives the same answer.
 */
const STUB_FILE = `${RUNNER}/s5/fixture/stub-resolver.mjs`;
const STUB_ADDRESS = dotted("93", "184", "216", "34");

const NO_SITE = "the runner folder names no real site: its lockfiles resolve only from the registry, and every other file names only listed hosts, reserved names and harmless addresses";
const checkRunnerHosts = (readFile: Read = read, list: List = runnerFiles) => {
  const files = list();
  holds(NO_SITE, files.some((file) => /package-lock-[0-9.]+\.json$/.test(file)) && files.some((file) => file.endsWith(".html")), () => "the runner files could not be located");
  for (const file of files) {
    const text = readFile(file);
    if (/package-lock-[0-9.]+\.json$/.test(file)) {
      const lock = JSON.parse(text) as { packages: Record<string, { resolved?: string }> };
      for (const [entry, value] of Object.entries(lock.packages)) {
        if (entry !== "") holds(NO_SITE, typeof value.resolved === "string" && value.resolved.startsWith(REGISTRY), () => ({ file, entry }));
      }
      continue;
    }
    // In code, a host can only be said in a string, a template or a comment; a chain of property reads
    // is code, not a host. Pages, the Dockerfile and the command list are read whole.
    const said = file.endsWith(".mjs") ? [...text.matchAll(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`[^`]*`|\/\/[^\n]*|\/\*[\s\S]*?\*\//g)].map(([part]) => part).join("\n") : text;
    for (const [host] of said.matchAll(HOST)) holds(NO_SITE, ALLOWED_HOSTS.has(host.toLowerCase()) || reservedName(host.toLowerCase()), () => ({ file, host }));
    for (const [ip] of text.matchAll(IP)) holds(NO_SITE, harmlessIp(ip) || (ip === STUB_ADDRESS && file === STUB_FILE), () => ({ file, ip }));
  }
};

test("the runner folder names no real site, by its lockfiles' sources and by the shape of a host or an address", async () => {
  checkRunnerHosts();
  const plant = (target: string, line: string): Read => (file) => (file === target ? `${line}\n${read(file)}` : read(file));
  await assertCaughtBy("a fixture page loading from a real host", NO_SITE, () => checkRunnerHosts(plant(`${HARNESS}/fixtures/control.html`, `<script src="https://${dotted("cdn", "lamplighter", "net")}/a.js"></script>`)));
  await assertCaughtBy("a real host in the driver's strings", NO_SITE, () => checkRunnerHosts(plant(`${HARNESS}/run-fixtures.mjs`, `const MIRROR = "https://${dotted("cdn", "lamplighter", "net")}/";`)));
  await assertCaughtBy("a fixture page reaching a routable address", NO_SITE, () => checkRunnerHosts(plant(`${HARNESS}/fixtures/egress-probe.html`, '<img src="http://8.8.4.4/x.png">')));
  const lock = `${RUNNER}/s4/package-lock-6.8.0.json`;
  const moved: Read = (file) => (file === lock ? read(file).replace(REGISTRY, `https://${dotted("mirror", "lamplighter", "net")}/`) : read(file));
  await assertCaughtBy("a lockfile entry resolved from another host", NO_SITE, () => checkRunnerHosts(moved));
  // The reserved names and the stub's address (the Q-1 ruling), each admitted narrowly.
  const page = `${RUNNER}/s5/fixture/pages/planted.html`;
  const withFile = (file: string, text: string): [Read, List] => [(name) => (name === file ? text : read(name)), () => [...runnerFiles(), file]];
  const stubText = `export const STUB_ADDRESS = "${STUB_ADDRESS}";\n`;
  checkRunnerHosts(...withFile(STUB_FILE, stubText));
  checkRunnerHosts(...withFile(page, `<img src="http://static.${RESERVED_NAMES[0]}/x.png"><script src="http://cdn.${RESERVED_NAMES[1]}/a.js"></script>`));
  await assertCaughtBy("a real host in an s5 file", NO_SITE, () => checkRunnerHosts(...withFile(page, `<script src="https://${dotted("cdn", "lamplighter", "net")}/a.js"></script>`)));
  await assertCaughtBy("a routable address other than the stub's in the stub's file", NO_SITE, () => checkRunnerHosts(...withFile(STUB_FILE, `${stubText}export const OTHER = "8.8.4.4";\n`)));
  await assertCaughtBy("the stub's address in a fixture page", NO_SITE, () => checkRunnerHosts(...withFile(page, `<img src="http://${STUB_ADDRESS}/x.png">`)));
  await assertCaughtBy("a name that only ends like a reserved one", NO_SITE, () => checkRunnerHosts(...withFile(page, `<img src="http://www.not${RESERVED_NAMES[0]}/x.png">`)));
});

const OWN_GUARD = "the fixture guard lets through only the driver's loopback origins, and is not the scanner's guard";
const checkGuard = (readFile: Read = read) => {
  const driver = readFile(`${HARNESS}/run-fixtures.mjs`);
  const guard = readFile(`${HARNESS}/guard-proxy.mjs`);
  const origins = [...driver.matchAll(/^const (ORIGIN|CDP_ORIGIN) = `([^`]+)`;$/gm)].map(([, name, value]) => ({ name, value }));
  holds(OWN_GUARD, origins.length === 2 && origins.every(({ value }) => /^http:\/\/127\.0\.0\.1:\$\{[A-Z_]+\}$/.test(value)), () => origins);
  const calls = [...driver.matchAll(/startGuardProxy\(\{([\s\S]*?)\}\);/g)].map(([, body]) => body);
  holds(OWN_GUARD, calls.length === 2 && calls.every((body) => /allowedOrigins: \[ORIGIN, CDP_ORIGIN\]/.test(body)), () => calls);
  holds(OWN_GUARD, /^export function startGuardProxy\b/m.test(guard) && !/startPublicScanProxy|public-scan-proxy\.ts"/.test(guard.replace(/^\/\/.*$/gm, "")), () => "guard-proxy.mjs");
  holds(OWN_GUARD, /lib\/public-scan-proxy\.ts\) refuses loopback/.test(guard), () => "guard-proxy.mjs no longer says it is not the scanner's guard");
};

test("the fixture guard lets through only the driver's loopback origins, and says it is not the scanner's guard", async () => {
  checkGuard();
  const edit = (target: string, find: string, replace: string): Read => (file) => (file === target ? read(file).replace(find, replace) : read(file));
  await assertCaughtBy("a fixture origin off loopback", OWN_GUARD, () => checkGuard(edit(`${HARNESS}/run-fixtures.mjs`, "const ORIGIN = `http://127.0.0.1:${FIXTURE_PORT}`;", "const ORIGIN = `http://10.0.0.8:${FIXTURE_PORT}`;")));
  await assertCaughtBy("a third origin let through", OWN_GUARD, () => checkGuard(edit(`${HARNESS}/run-fixtures.mjs`, "allowedOrigins: [ORIGIN, CDP_ORIGIN]", "allowedOrigins: [ORIGIN, CDP_ORIGIN, process.env.EXTRA]")));
  await assertCaughtBy("the guard's statement removed", OWN_GUARD, () => checkGuard(edit(`${HARNESS}/guard-proxy.mjs`, "(lib/public-scan-proxy.ts) refuses loopback", "refuses nothing")));
});

// ---------------------------------------------------------------------------------------------------
// The S5c runner (investigation/runner/s5). It may import the scanner and the core modules it reads
// events and recorder outputs with, as transpiled into its image, and the base image's S4 guard; the
// S4 harness rule above stays as it is (G-5). The list below is exact: an import added or dropped
// anywhere in the folder fails it. The four tests after it need no container (tests 13 to 16).
// ---------------------------------------------------------------------------------------------------

const S5 = `${RUNNER}/s5`;
const S5_CODE = /\.(?:mjs|cjs)$/;
/** Every specifier from outside the folder, by the file that names it. Relative imports inside the folder and node: built-ins are not listed. */
const S5_IMPORTS: Readonly<Record<string, readonly string[]>> = {
  [`${S5}/entry-production.mjs`]: [
    "/opt/harness/guard-proxy.mjs",
    "/opt/scanner/dist/investigation/core/live-attempt.js",
    "/opt/scanner/dist/investigation/core/recorder-shapes-6-8-0.js",
    "/opt/scanner/dist/investigation/core/recorder-shapes.js",
    "/opt/scanner/dist/lib/domain-utils.js",
    "/opt/scanner/dist/lib/scan-failure-causes.js",
    "/opt/scanner/dist/lib/scanner.js"
  ],
  [`${S5}/fixture/entry-fixture.mjs`]: [
    "/opt/harness/guard-proxy.mjs",
    "/opt/scanner/dist/investigation/core/case-events.js",
    "/opt/scanner/dist/investigation/core/case-runner.js",
    "/opt/scanner/dist/investigation/core/live-attempt.js",
    "/opt/scanner/dist/investigation/core/recorder-shapes-6-8-0.js",
    "/opt/scanner/dist/investigation/core/recorder-shapes.js",
    "/opt/scanner/dist/lib/domain-utils.js",
    "/opt/scanner/dist/lib/scan-failure-causes.js",
    "/opt/scanner/dist/lib/scanner.js"
  ],
  // The hand-run container test script reads stored recorder outputs with the host's compiled core.
  [`${S5}/run-container-tests.mjs`]: [
    "../../../.investigation-test-dist/investigation/core/recorder-shapes-6-8-0.js",
    "../../../.investigation-test-dist/investigation/core/recorder-shapes.js"
  ]
};

const S5_BOUNDED = "the S5c runner imports exactly its listed modules from outside its folder, and nothing outside it imports the runner";
const checkS5Imports = (readFile: Read = read, list: List = () => filesUnder(S5, S5_CODE)) => {
  const files = list();
  holds(S5_BOUNDED, files.includes(`${S5}/runner/core.mjs`) && files.includes(`${S5}/fixture/entry-fixture.mjs`) && files.includes(`${S5}/entry-production.mjs`), () => "the runner's modules could not be located");
  const named: Record<string, string[]> = {};
  for (const file of files) {
    for (const [, specifier] of readFile(file).matchAll(SPECIFIER)) {
      if (specifier.startsWith("node:")) continue;
      const inside = specifier.startsWith("./") || specifier.startsWith("../") ? path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier)).startsWith(`${S5}/`) : false;
      if (inside) continue;
      (named[file] ??= []).push(specifier);
    }
  }
  const sorted = (value: Readonly<Record<string, readonly string[]>>) => JSON.stringify(Object.keys(value).sort().map((file) => [file, [...value[file]].sort()]));
  holds(S5_BOUNDED, sorted(named) === sorted(S5_IMPORTS), () => named);
};

test("the S5c runner imports exactly what its rule lists, and the S4 harness rule is unchanged (G-5, test 14)", async () => {
  checkS5Imports();
  const plant = (target: string, line: string): Read => (file) => (file === target ? `${line}\n${read(file)}` : read(file));
  await assertCaughtBy("the runner importing a package", S5_BOUNDED, () => checkS5Imports(plant(`${S5}/runner/core.mjs`, 'import { chromium } from "playwright-core";')));
  await assertCaughtBy("a side effect import in the runner", S5_BOUNDED, () => checkS5Imports(plant(`${S5}/runner/core.mjs`, 'import "foreign-package";')));
  await assertCaughtBy("the runner reaching the S4 harness by a relative path", S5_BOUNDED, () => checkS5Imports(plant(`${S5}/runner/labels.mjs`, 'import { startFixtureServer } from "../../s4/harness/fixture-server.mjs";')));
  await assertCaughtBy("the runner requiring another core module", S5_BOUNDED, () => checkS5Imports(plant(`${S5}/runner/core.mjs`, 'const ids = require("/opt/scanner/dist/investigation/core/ids.js");')));
  await assertCaughtBy("a listed import dropped", S5_BOUNDED, () => checkS5Imports((file) => (file === `${S5}/fixture/entry-fixture.mjs` ? read(file).replace('require("/opt/scanner/dist/investigation/core/case-runner.js")', "{}") : read(file))));
});

/** Every runner module the production entry reaches through relative imports, the entry included. */
function productionGraph(readFile: Read): string[] {
  const reached = new Set<string>();
  const todo = [`${S5}/entry-production.mjs`];
  while (todo.length > 0) {
    const file = todo.pop() as string;
    if (reached.has(file)) continue;
    reached.add(file);
    for (const [, specifier] of readFile(file).matchAll(SPECIFIER)) {
      if (specifier.startsWith("./") || specifier.startsWith("../")) todo.push(path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier)));
    }
  }
  return [...reached].sort();
}

const PRODUCTION_CLEAN = "the production entry and every runner module it reaches name no test option of the scanner and nothing of the stand-in or the fixture";
const checkProductionEntry = (readFile: Read = read) => {
  const graph = productionGraph(readFile);
  holds(PRODUCTION_CLEAN, graph.includes(`${S5}/runner/core.mjs`) && graph.includes(`${S5}/runner/handler-client.mjs`), () => graph);
  for (const file of graph) {
    holds(PRODUCTION_CLEAN, !file.startsWith(`${S5}/fixture/`), () => file);
    const text = readFile(file);
    holds(PRODUCTION_CLEAN, !/ForTests/.test(text), () => ({ file, names: "a ForTests option" }));
    holds(PRODUCTION_CLEAN, !/stand-?in|standin|fixture/i.test(text.replace(/^\s*\/\/.*$/gm, "")), () => ({ file, names: "the stand-in or the fixture" }));
  }
};

test("the production entry's import graph and text name no ForTests option and no stand-in (G-6, answer 4, test 15)", async () => {
  checkProductionEntry();
  const entry = read(`${S5}/entry-production.mjs`);
  const afterLaunch = entry.indexOf("const { plan, handlerOrigin }");
  assert.ok(afterLaunch > 0);
  assert.ok(entry.includes('readLaunchFile("/run/sbl/plan.json", process.env, build)'));
  assert.doesNotMatch(entry.slice(afterLaunch), /console\.|process\.std(?:out|err)/);
  const plant = (target: string, line: string): Read => (file) => (file === target ? `${line}\n${read(file)}` : read(file));
  await assertCaughtBy("the shared core setting a test option", PRODUCTION_CLEAN, () => checkProductionEntry(plant(`${S5}/runner/core.mjs`, "const o = { connectProxyUpstreamForTests: () => null };")));
  await assertCaughtBy("the shared core importing the stand-in", PRODUCTION_CLEAN, () => checkProductionEntry(plant(`${S5}/runner/core.mjs`, 'import { startStandIn } from "../fixture/standin.mjs";')));
  await assertCaughtBy("the production entry naming the stand-in", PRODUCTION_CLEAN, () => checkProductionEntry(plant(`${S5}/entry-production.mjs`, 'const where = "the standin";')));
  const fixture = read(`${S5}/fixture/entry-fixture.mjs`);
  assert.match(fixture, /connectProxyUpstreamForTests/, "the fixture entry no longer sets the scanner's test option, so the check above holds nothing apart");
});

const PINNED_DOMAINS = "the domains table, the recorder release this image checks and the core's 6.8.0 pin name one release";
const checkDomainsTable = (readFile: Read = read) => {
  const table = JSON.parse(readFile(`${S5}/recorder-domains-6.8.0.json`)) as { release: string; label: string; commands: Record<string, unknown> };
  const dockerfile = readFile(`${S5}/Dockerfile`);
  const pinned = /^ARG RECORDER_RELEASE=([0-9.]+)$/m.exec(dockerfile)?.[1] ?? null;
  const base = /^FROM sbl-s4-runner:([0-9.]+)@sha256:[0-9a-f]{64}$/m.exec(dockerfile)?.[1] ?? null;
  holds(PINNED_DOMAINS, table.release === RECORDER_6_8_0.release && pinned === table.release && base === table.release, () => ({ table: table.release, dockerfile: pinned, base, core: RECORDER_6_8_0.release }));
  holds(PINNED_DOMAINS, table.label === "observed on the control fixture, not measured in this visit", () => table.label);
  holds(PINNED_DOMAINS, JSON.stringify(Object.keys(table.commands).sort()) === JSON.stringify(["inspect-web-page", "observe-web-execution"]), () => Object.keys(table.commands));
};

test("the domains table moves with the recorder release, or a test fails (answer 3, test 13)", async () => {
  checkDomainsTable();
  const edit = (target: string, find: string, replace: string): Read => (file) => (file === target ? read(file).replace(find, replace) : read(file));
  await assertCaughtBy("the image's recorder release moved and the table not", PINNED_DOMAINS, () => checkDomainsTable(edit(`${S5}/Dockerfile`, "ARG RECORDER_RELEASE=6.8.0", "ARG RECORDER_RELEASE=6.9.0")));
  await assertCaughtBy("the base moved to another release and the table not", PINNED_DOMAINS, () => checkDomainsTable(edit(`${S5}/Dockerfile`, "FROM sbl-s4-runner:6.8.0@", "FROM sbl-s4-runner:6.9.0@")));
  await assertCaughtBy("the table's label changed", PINNED_DOMAINS, () => checkDomainsTable(edit(`${S5}/recorder-domains-6.8.0.json`, "not measured in this visit", "measured")));
});

const TWO_COMMANDS = "the runner's recorder commands are exactly observe-web-execution and inspect-web-page, and only recorder.mjs starts the recorder";
const checkCommands = (readFile: Read = read) => {
  const recorder = readFile(`${S5}/runner/recorder.mjs`);
  const clis = [...recorder.matchAll(/\bcli: "([a-z-]+)"/g)].map(([, cli]) => cli).sort();
  holds(TWO_COMMANDS, JSON.stringify(clis) === JSON.stringify(["inspect-web-page", "observe-web-execution"]), () => clis);
  const keys = /export const COMMANDS = Object\.freeze\(\{\s*observe: Object\.freeze\(\{ cli: "observe-web-execution"[\s\S]*?\}\),\s*inspect: Object\.freeze\(\{ cli: "inspect-web-page"[\s\S]*?\}\)\s*\}\);/.test(recorder);
  holds(TWO_COMMANDS, keys, () => "COMMANDS is not exactly observe and inspect");
  holds(TWO_COMMANDS, /Object\.hasOwn\(COMMANDS, name\) \? COMMANDS\[name\] : null/.test(recorder), () => "runRecorder no longer refuses a name outside COMMANDS");
  for (const file of filesUnder(S5, S5_CODE)) {
    if (file === `${S5}/runner/recorder.mjs`) continue;
    const text = readFile(file);
    holds(TWO_COMMANDS, !/rea-agents\/scripts\/rea\.mjs|\/opt\/rea-node\/bin\/node/.test(text), () => ({ file, starts: "the recorder" }));
    holds(TWO_COMMANDS, !/"(?:observe|inspect|trace|capture)-web-[a-z-]+"/.test(text.replace(/^\s*\/\/.*$/gm, "")), () => ({ file, names: "a recorder command" }));
  }
};

test("the runner's command list is exactly observe and inspect (answer 5, test 16)", async () => {
  checkCommands();
  const edit = (target: string, find: string, replace: string): Read => (file) => (file === target ? read(file).replace(find, replace) : read(file));
  await assertCaughtBy("a third command added", TWO_COMMANDS, () => checkCommands(edit(`${S5}/runner/recorder.mjs`, '  inspect: Object.freeze({ cli: "inspect-web-page"', '  trace: Object.freeze({ cli: "trace-web-module-imports", args: () => [] }),\n  inspect: Object.freeze({ cli: "inspect-web-page"')));
  await assertCaughtBy("the refusal of other names dropped", TWO_COMMANDS, () => checkCommands(edit(`${S5}/runner/recorder.mjs`, "Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : null", "COMMANDS[name] ?? { cli: name, args: () => [] }")));
  await assertCaughtBy("another module starting the recorder", TWO_COMMANDS, () => checkCommands(edit(`${S5}/runner/core.mjs`, 'import { createHash } from "node:crypto";', 'import { createHash } from "node:crypto";\nconst cli = "/opt/rea/node_modules/rea-agents/scripts/rea.mjs";')));
});

const SAME_FIELDS = "the stand-in takes each runner call with exactly the fields the case object takes";
const checkStandInFields = (readFile: Read = read) => {
  const host = /const RUNNER_CALL_FIELDS: [^=]+= (\{[^\n]+\});/.exec(readFile("investigation/core/case-host.ts"))?.[1] ?? null;
  const standIn = /export const CALL_FIELDS = Object\.freeze\(\{\s*"runner-token": (\[[^\]]*\]),\s*runner: (\[[^\]]*\]),\s*"runner-object": (\[[^\]]*\])\s*\}\);/.exec(readFile(`${S5}/fixture/standin.mjs`));
  holds(SAME_FIELDS, host !== null && standIn !== null, () => "the field lists could not be located");
  const hostFields = JSON.parse((host as string).replace(/([{,]\s*)([a-z]+):/g, '$1"$2":')) as Record<string, string[]>;
  const [, token, runner, object] = standIn as RegExpExecArray;
  holds(SAME_FIELDS, JSON.stringify(hostFields["runner-token"]) === token.replace(/\s/g, "") && JSON.stringify(hostFields.runner) === runner.replace(/\s/g, ""), () => ({ host: hostFields, standIn: [token, runner] }));
  holds(SAME_FIELDS, object.replace(/\s/g, "") === JSON.stringify(["body", "call", "caseId", "token"]), () => object);
};

test("the stand-in's call fields are the case object's own, and O-2's for runner-object", async () => {
  checkStandInFields();
  const edit = (target: string, find: string, replace: string): Read => (file) => (file === target ? read(file).replace(find, replace) : read(file));
  await assertCaughtBy("the stand-in taking an actor beside the token", SAME_FIELDS, () => checkStandInFields(edit(`${S5}/fixture/standin.mjs`, 'runner: ["call", "caseId", "event", "token", "viewedHead"]', 'runner: ["actor", "call", "caseId", "event", "token", "viewedHead"]')));
  await assertCaughtBy("the case object changing a call and the stand-in not", SAME_FIELDS, () => checkStandInFields(edit("investigation/core/case-host.ts", '"runner-token": ["attemptId", "call", "caseId"]', '"runner-token": ["attemptId", "call", "caseId", "slot"]')));
});

type RunnerReply = { ok: boolean; token?: string; head?: string | null; digest?: string; refusal?: string; seq?: number };
type RunnerClient = {
  token(caseId: string, attemptId: string): Promise<RunnerReply>;
  write(caseId: string, token: string, viewedHead: string, event: unknown): Promise<RunnerReply>;
  object(caseId: string, token: string, bytes: Uint8Array): Promise<RunnerReply>;
};
const loadHandlerClient = () => require(path.join(ROOT, S5, "runner/handler-client.mjs")) as {
  handlerClient(origin: string): RunnerClient; CALL_CAPS: typeof RUNNER_CALL_CAPS
};
const wireProps = { caseId: "a".repeat(32), attemptId: "b".repeat(32), slot: "I1" };
const wireToken = "c".repeat(64);
const wireHead = "d".repeat(64);
const wireEvent = { type: "capture-began", data: { slot: wireProps.slot } };

test("the S5 client's three calls pass through the actual handler, including a binary subarray with its length and digest", async (t) => {
  const { handlerClient, CALL_CAPS } = loadHandlerClient();
  assert.deepEqual(CALL_CAPS, RUNNER_CALL_CAPS);
  const { caseId, attemptId } = wireProps;
  const client = handlerClient(HANDLER_ORIGIN);
  const bytes = Buffer.from([9, 0xff, 0, 0x80, 0x7b, 10, 8]).subarray(1, 6);
  const hash = createHash("sha256").update(bytes).digest("hex");
  const received: { headers: Record<string, string>; bytes: Buffer }[] = [];
  const cases = {
    idFromName: (id: string) => id,
    get: (id: string) => ({
      fetch: async (_url: string, init: { headers: Record<string, string>; body: string | ReadableStream<Uint8Array> }) => {
        assert.equal(id, caseId);
        received.push({ headers: init.headers, bytes: Buffer.from(await new Response(init.body).arrayBuffer()) });
        switch (init.headers[RUNNER_CALL_HEADER]) {
          case "runner-token": return Response.json({ ok: true, token: wireToken, head: wireHead, seq: 1 });
          case "runner": return Response.json({ ok: true, head: wireHead, seq: 2 });
          case "runner-object": return Response.json({ ok: true, digest: hash });
          default: throw new Error("unknown call");
        }
      }
    })
  };
  const requests: Request[] = [];
  t.mock.method(globalThis, "fetch", (url: string, init: RequestInit) => {
    const request = new Request(url, init);
    requests.push(request);
    return runnerHandler(request, { INVESTIGATION_CASES: cases }, wireProps);
  });
  assert.deepEqual(await client.token(caseId, attemptId), { ok: true, token: wireToken, head: wireHead, seq: 1 });
  assert.deepEqual(await client.write(caseId, wireToken, wireHead, wireEvent), { ok: true, head: wireHead, seq: 2 });
  assert.deepEqual(await client.object(caseId, wireToken, bytes), { ok: true, digest: hash });
  assert.deepEqual(JSON.parse(received[0].bytes.toString()), { call: "runner-token", caseId, attemptId });
  assert.deepEqual(JSON.parse(received[1].bytes.toString()), { call: "runner", caseId, token: wireToken, viewedHead: wireHead, event: wireEvent });
  assert.deepEqual(received[2].bytes, bytes);
  assert.deepEqual(received[2].headers, {
    [RUNNER_CALL_HEADER]: "runner-object", [RUNNER_CASE_HEADER]: caseId, [RUNNER_TOKEN_HEADER]: wireToken,
    [RUNNER_DIGEST_HEADER]: hash, "content-length": String(bytes.byteLength), "content-type": "application/octet-stream"
  });
  for (const request of requests) {
    assert.equal(request.url, HANDLER_ORIGIN + "/");
    assert.equal(request.redirect, "error");
    assert.equal(request.credentials, "omit");
  }
  assert.equal((await client.object("e".repeat(32), wireToken, bytes)).refusal, "not-this-attempt");
  assert.equal((await client.write(caseId, wireToken, wireHead, { ...wireEvent, data: { slot: "B1" } })).refusal, "not-this-attempt");
  assert.equal(received.length, 3);
  const count = requests.length;
  assert.equal((await client.token(caseId, "x".repeat(1024))).refusal, "body-too-large");
  assert.equal((await client.write(caseId, wireToken, wireHead, "é".repeat(140_000))).refusal, "body-too-large");
  assert.equal((await client.object(caseId, wireToken, new Uint8Array(CALL_CAPS["runner-object"] + 1))).refusal, "body-too-large");
  assert.equal((await client.object(caseId, wireToken + "\r\n", bytes)).refusal, "malformed-call");
  assert.equal(requests.length, count);
});

test("S5 stops reading oversized responses and never returns a server's diagnostic or a reflected token", async (t) => {
  const { handlerClient } = loadHandlerClient();
  const client = handlerClient(HANDLER_ORIGIN);
  assert.throws(() => handlerClient(HANDLER_ORIGIN + "@" + wireToken), /Invalid runner handler origin/);
  let cancelled = 0;
  const oversized = () => new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(33 * 1024)); },
    cancel() { cancelled += 1; }
  });
  const replies = [
    new Response(oversized(), { headers: { "content-length": "65537" } }),
    new Response(oversized()),
    new Response(wireToken),
    Response.json({ ok: false, refusal: wireToken, at: wireToken, head: wireToken }),
    Response.json({ ok: false, refusal: "conflict", head: wireToken }),
    Response.json({ ok: true, head: wireToken, seq: 4 }),
    Response.json({ ok: true, digest: wireToken }),
    Response.json({ ok: true, head: wireHead, seq: 3 }, { status: 503 })
  ];
  t.mock.method(globalThis, "fetch", async () => {
    if (!replies.length) throw Object.assign(new Error(wireToken), { name: wireToken });
    return replies.shift();
  });
  for (const reason of ["answer-too-large", "answer-too-large", "answer-not-json", "malformed-answer", "malformed-answer",
    "malformed-answer", "digest-mismatch", "malformed-answer", "unreachable"]) {
    const result = reason === "digest-mismatch" ? await client.object(wireProps.caseId, wireToken, new Uint8Array([1])) :
      await client.write(wireProps.caseId, wireToken, wireHead, wireEvent);
    assert.equal(result.refusal, reason);
    assert.equal(JSON.stringify(result).includes(wireToken), false);
  }
  assert.equal(cancelled, 2);
});

test("the S5 stand-in persists only admitted raw object bytes and keeps the credential out of its logs", async (t) => {
  const { handlerClient } = loadHandlerClient();
  const { startStandIn, OBJECT_LIMITS } = require(path.join(ROOT, S5, "fixture/standin.mjs"));
  assert.deepEqual(OBJECT_LIMITS, { count: MAX_RUNNER_OBJECTS_PER_ATTEMPT, bytes: MAX_RUNNER_OBJECT_BYTES_PER_ATTEMPT });
  const outDir = mkdtempSync(path.join(tmpdir(), "s5-wire-"));
  t.after(() => rmSync(outDir, { recursive: true, force: true }));
  const plan = { ...wireProps, caseId: JSON.parse(read(`${S5}/plans/plans.json`)).defaults.caseId, standin: { token: wireToken, ownerWriteBefore: 1 } };
  const { server }: { server: Server } = await startStandIn({ port: 0, outDir, plan, core: { decodeEvent, RUNNER_EVENT_TYPES, CLEANUP_EVENT_TYPES } });
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  const client = handlerClient(origin);
  const { caseId, attemptId } = plan;
  const bytes = Buffer.from([0, 1, 0xff, 0x80, 10]);
  const hash = createHash("sha256").update(bytes).digest("hex");
  assert.equal((await client.object(caseId, wireToken, bytes)).refusal, "token-refused");
  const handed = await client.token(caseId, attemptId);
  assert.ok(handed.ok && handed.head && handed.token === wireToken);
  const conflict = await client.write(caseId, wireToken, handed.head, wireEvent);
  assert.ok(conflict.refusal === "conflict" && conflict.head && conflict.head !== handed.head);
  assert.equal((await client.write(caseId, wireToken, conflict.head, wireEvent)).ok, true);
  const old = await fetch(origin, { method: "POST", body: JSON.stringify({ call: "runner-object", caseId, token: wireToken, body: bytes.toString("base64") }) });
  assert.equal(old.status, 400);
  assert.deepEqual(await old.json(), { ok: false, refusal: "malformed-call" });
  const headers = { [RUNNER_CALL_HEADER]: "runner-object", [RUNNER_CASE_HEADER]: caseId, [RUNNER_TOKEN_HEADER]: wireToken, [RUNNER_DIGEST_HEADER]: wireHead };
  const mismatch = await fetch(origin, { method: "POST", headers, body: bytes });
  assert.deepEqual(await mismatch.json(), { ok: false, refusal: "digest-mismatch" });
  assert.deepEqual(readdirSync(path.join(outDir, "objects")), []);
  for (let i = 0; i < 2; i++) assert.deepEqual(await client.object(caseId, wireToken, bytes), { ok: true, digest: hash });
  assert.deepEqual(readdirSync(path.join(outDir, "objects")), [hash]);
  assert.deepEqual(readFileSync(path.join(outDir, "objects", hash)), bytes);
  for (let i = 1; i < MAX_RUNNER_OBJECTS_PER_ATTEMPT; i++) {
    assert.equal((await client.object(caseId, wireToken, Buffer.from([i]))).ok, true);
  }
  assert.equal((await client.object(caseId, wireToken, Buffer.from([255]))).refusal, "object-bound");
  assert.equal((await client.object(caseId, wireToken, bytes)).ok, true);
  const file = path.join(outDir, "objects", hash);
  writeFileSync(file, "wrong");
  assert.equal((await client.object(caseId, wireToken, bytes)).refusal, "object-collision");
  assert.equal(readFileSync(file, "utf8"), "wrong");
  assert.equal((await client.token(caseId, attemptId)).refusal, "token-already-handed");
  assert.equal((await client.object(caseId, wireToken, bytes)).refusal, "token-refused");
  const log = readFileSync(path.join(outDir, "calls.jsonl"), "utf8");
  assert.equal(log.includes(wireToken), false);
  assert.ok(log.includes('"bytes":5'));
});

type Reference = { name: string; text: string; length: number; sha256: string };
type ReferenceSet = { minChars: number; references: Reference[] };
type Found = { method: string; reference: string; excess: number } | null;
type Identify = (text: string, references: ReferenceSet) => Found;
type LabelsModule = { CONTAINMENT_MAX_EXCESS: number; identify: Identify; labelScripts: (observe: unknown, context: unknown) => { counts: Record<string, number>; rows: Array<{ label: string; method: string | null; excess: number | null }> } };

/** The runner's labels module, loaded from the working root so a mutant copy there is the one tested. */
const loadLabels = (): LabelsModule => require(path.join(ROOT, `${S5}/runner/labels.mjs`)) as LabelsModule;

const BOUNDED_CONTAINMENT = "an empty-URL script is the scanner's by containment only when it holds at most 1,024 characters beyond the reference (L-1)";
const PLANTED_TEXT = Array.from({ length: 40 }, (_, i) => `function planted${i}(a, b) { return a + b * ${i}; }`).join("\n");
const PLANTED: ReferenceSet = {
  minChars: 40,
  references: [{ name: "init:planted", text: PLANTED_TEXT, length: PLANTED_TEXT.length, sha256: createHash("sha256").update(PLANTED_TEXT, "utf8").digest("hex") }]
};
const otherCode = (n: number) => "x".repeat(n);
const checkBoundedContainment = (identify: Identify, labelScripts: LabelsModule["labelScripts"], bound: number) => {
  holds(BOUNDED_CONTAINMENT, bound === 1024, () => ({ bound }));
  const same = identify(PLANTED_TEXT, PLANTED);
  holds(BOUNDED_CONTAINMENT, same?.method === "sha256" && same.excess === 0, () => same);
  const wrapped = `(${PLANTED_TEXT})(1, 2)`;
  const small = identify(wrapped, PLANTED);
  holds(BOUNDED_CONTAINMENT, small?.method === "containment" && small.excess === wrapped.length - PLANTED_TEXT.length, () => small);
  const atBound = identify(PLANTED_TEXT + otherCode(1024), PLANTED);
  holds(BOUNDED_CONTAINMENT, atBound?.method === "containment" && atBound.excess === 1024, () => atBound);
  holds(BOUNDED_CONTAINMENT, identify(PLANTED_TEXT + otherCode(1025), PLANTED) === null, () => "1,025 characters beyond the reference were labelled the scanner's");
  // The ruled case: a copy of a reference followed by 10,000 characters of other code.
  holds(BOUNDED_CONTAINMENT, identify(PLANTED_TEXT + otherCode(10_000), PLANTED) === null, () => "a reference plus 10,000 characters was labelled the scanner's");
  const table = labelScripts({ normalized_result: { sources: [{ script_id: "1", url: "", source: { text: PLANTED_TEXT + otherCode(10_000) } }, { script_id: "2", url: "", source: { text: wrapped } }] } }, { references: PLANTED, siteKey: "fixture.test", partyKey: (host: string) => host });
  holds(BOUNDED_CONTAINMENT, table.rows.length === 2 && table.rows[0].label === "origin-not-identified" && table.rows[0].method === null && table.rows[0].excess === null, () => table.rows[0]);
  holds(BOUNDED_CONTAINMENT, table.rows[1].label === "scanner" && table.rows[1].excess === wrapped.length - PLANTED_TEXT.length, () => table.rows[1]);
};

test("a reference plus 10,000 characters of other code is origin not identified; a small wrapper stays the scanner's, with its excess (L-1)", async () => {
  const labels = loadLabels();
  checkBoundedContainment(labels.identify, labels.labelScripts, labels.CONTAINMENT_MAX_EXCESS);
  const unbounded: Identify = (text, references) => {
    const found = labels.identify(text, references);
    if (found) return found;
    const holder = references.references.find((r) => r.length >= references.minChars && text.includes(r.text));
    return holder ? { method: "containment", reference: holder.name, excess: text.length - holder.length } : null;
  };
  await assertCaughtBy("containment with the bound removed", BOUNDED_CONTAINMENT, () => checkBoundedContainment(unbounded, labels.labelScripts, labels.CONTAINMENT_MAX_EXCESS));
  await assertCaughtBy("the bound raised", BOUNDED_CONTAINMENT, () => checkBoundedContainment(labels.identify, labels.labelScripts, 4096));
});

// Exercise persistence with previously recorded, inert fixture bytes. Only the container's HTTP
// intercept is substituted. The handler, SQLite case, bucket, Access gate and viewer all run locally.
type CaptureSlot = "B1" | "I1";
type CaptureInput = {
  slot: CaptureSlot;
  outputs: LiveOutput[];
  liveAttemptRows: typeof liveAttemptRows;
  store(bytes: Uint8Array): Promise<string>;
  write(event: unknown): Promise<void>;
};
const loadPersistence = () => require(path.join(ROOT, S5, "runner/core.mjs")) as {
  recordCapture(input: CaptureInput): Promise<{ outcome: string; objects: unknown[] }>;
  captureRecord(world: unknown, visit: unknown, labels: unknown, environment: unknown): unknown;
};

function recordedOutputs(slot: CaptureSlot, caseId: string, attemptId: string): LiveOutput[] {
  const file = (name: string) => path.join(ROOT, "investigation/test/recorded/s5c-pass5", slot === "B1" ? "s3-page-baseline" : "ref-default", name);
  const outputs: LiveOutput[] = [];
  for (const line of readFileSync(file("calls.jsonl"), "utf8").trim().split("\n")) {
    const event = JSON.parse(line).event;
    if (event?.type !== "evidence-recorded") continue;
    const { instrument, window } = event.data.row;
    let bytes = readFileSync(file(`${instrument}.json`));
    if (instrument === "runner") {
      // Bind the copy to the local case. Leave the recorded timing and script labels intact.
      const record = JSON.parse(bytes.toString());
      Object.assign(record.attempt, { caseId, attemptId });
      bytes = Buffer.from(JSON.stringify(record));
    }
    outputs.push({ instrument, bytes: new Uint8Array(bytes), window });
  }
  assert.equal(outputs.length, slot === "B1" ? 2 : 4);
  return outputs;
}

test("the current capture writer feeds the reader on both arms, including missing process and timing records", () => {
  const { captureRecord } = loadPersistence();
  for (const slot of ["B1", "I1"] as const) {
    const outputs = recordedOutputs(slot, "c".repeat(32), "a".repeat(32));
    const saved = JSON.parse(new TextDecoder().decode(outputs.find(o => o.instrument === "runner")!.bytes));
    const world = {
      plan: saved.attempt, build: { recorderRelease: saved.recorder?.release }, siteKey: saved.scope.siteKey, domains: saved.domains,
      references: { sha256: saved.scripts?.referenceSetSha256, references: Array(saved.scripts?.references ?? 0) }
    };
    const envelopeAtMs = saved.times.envelope.atMs;
    const seen = { navigationRequestAtMs: saved.times.navigationStart.atMs, envelopeAtMs, p2: saved.p2 };
    const timing = saved.times.recorder;
    const observe = timing && {
      spawnedAtMs: envelopeAtMs + timing["recorder started"].fromEnvelopeMs,
      progressLines: [{ line: "armed", atMs: envelopeAtMs + timing["recorder reported armed"].fromEnvelopeMs }]
    };
    const live = captureRecord(world, { seen, runs: { observe } }, saved.scripts, saved.environment);
    assert.ok(!("refusedAt" in readCaptureRecord(live)), slot);
    // The current writer qualifies the origin limitation that earlier captures omitted.
    if (saved.scripts) saved.scripts.worlds = "Only the main frame's default world. Observe excludes scripts with self-assigned addresses from page-loaded. Inspect lacks that flag, so HTTP(S) addresses there do not establish origin.";
    assert.deepEqual(live, saved);
    if (observe) {
      const silent = captureRecord(world, { seen, runs: { observe: { ...observe, progressLines: [] } } }, saved.scripts, {
        ...saved.environment, processes: [{ kind: "browser", readable: false, error: "unavailable" }]
      });
      const readBack = readCaptureRecord(silent);
      assert.ok(!("refusedAt" in readBack));
      assert.equal(readBack.armedFromEnvelopeMs, null);
    }
  }
});

// Test deployment only. The image and build identifiers here are synthetic.
const configuration = {
  ...IDENTITY_ALDER, reaRelease: RECORDER_6_8_0.release,
  reaIntegrity: "sha512-" + Buffer.from(RECORDER_6_8_0.integrity.slice(7), "hex").toString("base64")
};
const caseFields = CREATE_FIELDS.map(([name, value]) => [
  name, name === "rea-release" ? configuration.reaRelease : name === "rea-integrity" ? configuration.reaIntegrity : value
] as const);
const pins = { configuration, targetUrl: "https://capture.invalid/control.html", identityDigest: "f1".repeat(32) };
const testBindings = { TEST_CONTAINER: "1", TEST_LAUNCH_PINS: JSON.stringify(pins) };
const ownerPlan = (caseId: string) => ({
  version: 1, caseId, configurationDigest: createHash("sha256").update(configurationKey(configuration)).digest("hex"),
  url: pins.targetUrl, device: "desktop", gpcEnabled: false, consentMode: "observe", observeMs: 5000, visitDeadlineMs: 240000
});
const canonicalText = (value: unknown) => new TextDecoder().decode(canonicalBytes(value)!);
const loadLaunch = () => require(path.join(ROOT, S5, "runner/launch.mjs")) as {
  readLaunchFile(file: string, env: unknown, build: unknown): { handlerOrigin: string; plan: { caseId: string; attemptId: string; slot: string; identity: string } } | null;
  MAX_LAUNCH_BYTES: number;
};

test("offline handoff and persistence replay bring both exploratory arms to the private viewer with exact bytes and timing limits", { timeout: 180_000 }, async (t) => {
  const world = await hostWorld("investigation/test/workerd-case-host-entry.ts", "workerd-case-host-entry.js", { bindings: testBindings });
  t.after(() => world.dispose());
  const directory = realpathSync(mkdtempSync(path.join(tmpdir(), "sbl-staging-")));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const caseId = await world.create(caseFields);
  const root = `/cases/${caseId}`;
  const open = async () => {
    const { answer } = await world.direct(CASES_BINDING, caseId, { call: "open", caseId, assertion: world.ownerToken });
    assert.equal(answer.ok, true);
    return answer.case as {
      head: string;
      state: {
        machine: { attempts: { slot: string; attemptId: string; configuration: string; phase: string; cleanup: string }[]; closedBy: string; controlMet: boolean; exploratory: boolean };
        record: { rows: { id: string; digest: string; limits: string[] }[] };
      };
    };
  };
  const command = async (route: string, fields: [string, string][] = []) => {
    const response = await world.send(root + route, { fields: [["head", (await open()).head], ...fields] });
    assert.equal(response.status, 303, route);
  };
  await command("/plan/freeze", [["plan", canonicalText(ownerPlan(caseId))]]);
  const stage = async (head: string) => (await world.direct(CASES_BINDING, caseId, { call: "test-stage-plan", head })).answer;
  assert.deepEqual(await stage((await open()).head), { ok: false });
  const bucket = await world.miniflare.getR2Bucket(OBJECTS_BINDING);
  for (const slot of ["B1", "I1"] as const) {
    if (slot === "I1") await command("/baseline-rule", [["result", "met"]]);
    await command("/exception", [["slot", slot], ["reason", "Offline replay with no control run"]]);
    const before = await open();
    await command(`/attempts/${slot}/start`);
    const started = await open();
    const attempt = started.state.machine.attempts.find((a) => a.slot === slot)!;
    const { attemptId } = attempt;
    assert.equal(started.state.machine.controlMet, false);
    assert.equal(started.state.machine.exploratory, true);
    assert.deepEqual(await stage(before.head), { ok: false });
    const staged = await stage(started.head);
    assert.equal(staged.ok, true);
    assert.equal(typeof staged.file, "string");
    const file = path.join(directory, slot);
    writeFileSync(file, String(staged.file), { mode: 0o400, flag: "wx" });
    const { answer } = await world.direct(CASES_BINDING, caseId, { call: "test-container-calls" });
    const starts = (answer as unknown as { call: string; detail: { enableInternet: boolean; env: object } }[]).filter(row => row.call === "start");
    const { env, enableInternet } = starts.at(-1)!.detail;
    assert.equal(enableInternet, false);
    assert.equal(JSON.stringify(answer).includes(pins.targetUrl), false);
    const build = { identityDigest: pins.identityDigest, buildCommit: configuration.commit, recorderRelease: configuration.reaRelease };
    const { readLaunchFile } = loadLaunch();
    // Compare the exact launch consumed, without reopening the path.
    // Read-only mode alone cannot authenticate the supervisor's bytes.
    const verifiedLaunch = (name: string) => {
      const launch = readLaunchFile(name, env, build);
      if (!launch) return null;
      const consumed = canonicalText({ buildCommit: build.buildCommit, plan: launch.plan });
      return createHash("sha256").update(consumed).digest("hex") === staged.digest ? launch : null;
    };
    const altered = JSON.parse(String(staged.file));
    altered.plan.payload.gpcEnabled = true;
    const substitute = file + "-altered";
    writeFileSync(substitute, canonicalText(altered), { mode: 0o400, flag: "wx" });
    assert.ok(readLaunchFile(substitute, env, build), "the replacement has valid syntax and start identifiers");
    assert.equal(verifiedLaunch(substitute), null);
    const accepted = verifiedLaunch(file);
    assert.ok(accepted);
    assert.deepEqual(accepted, {
      handlerOrigin: HANDLER_ORIGIN,
      plan: {
        caseId, slot, attemptId, identity: pins.identityDigest, arm: slot === "B1" ? "baseline" : "instrumented",
        origin: "https://capture.invalid", observeMs: 5000, visitDeadlineMs: 240000,
        payload: { url: pins.targetUrl, device: "desktop", gpcEnabled: false, consentMode: "observe" }
      }
    });
    if (slot === "I1") assert.equal(readLaunchFile(path.join(directory, "B1"), env, build), null);
    const intercept = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
      assert.equal(url, HANDLER_ORIGIN + "/");
      // The test container forwards these JSON bytes through the binding registered by this start.
      const request = new Request(url, init);
      const bytes = await request.arrayBuffer();
      assert.equal(request.headers.get("content-length"), String(bytes.byteLength));
      const { answer } = await world.direct(CASES_BINDING, caseId, {
        call: "test-through-handler", headers: Object.fromEntries(request.headers),
        body: new TextDecoder("utf-8", { fatal: true }).decode(bytes)
      });
      return Response.json(answer.answer, { status: Number(answer.status) });
    });
    const { plan } = accepted;
    assert.ok(plan.slot === "B1" || plan.slot === "I1");
    const client = loadHandlerClient().handlerClient(accepted.handlerOrigin);
    const handed = await client.token(plan.caseId, plan.attemptId);
    assert.ok(handed.ok && handed.token && handed.head, handed.refusal);
    const token = handed.token;
    let head = handed.head;
    const write = async (event: unknown) => {
      const answer = await client.write(plan.caseId, token, head, event);
      assert.ok(answer.ok && answer.head, answer.refusal);
      head = answer.head;
    };
    const store = async (bytes: Uint8Array) => {
      const answer = await client.object(plan.caseId, token, bytes);
      assert.ok(answer.ok && answer.digest, answer.refusal);
      return answer.digest;
    };
    await write({ type: "capture-began", data: { slot: plan.slot } });
    assert.deepEqual(await stage(head), { ok: false });
    await write({ type: "source-recorded", data: { slot: plan.slot, commit: build.buildCommit, identity: plan.identity } });
    const outputs = recordedOutputs(plan.slot, plan.caseId, plan.attemptId);
    const result = await loadPersistence().recordCapture({ slot: plan.slot, outputs, liveAttemptRows, write, store });
    assert.equal(result.outcome, "usable");
    assert.equal(result.objects.length, outputs.length);
    await write({ type: "cleanup-confirmed", data: { slot: plan.slot } });
    intercept.mock.restore();
    const { state } = await open();
    const closed = state.machine.attempts.find((a) => a.slot === slot)!;
    assert.deepEqual([closed.phase, closed.cleanup], ["usable", "confirmed"]);
    for (const { instrument, bytes } of outputs) {
      const row = state.record.rows.find((r) => r.id === `${slot.toLowerCase()}-${instrument}`)!;
      assert.equal(row.digest, createHash("sha256").update(bytes).digest("hex"));
      const object = await bucket.get(`cases/${caseId}/evidence/${row.digest}`);
      assert.ok(object);
      assert.deepEqual(new Uint8Array(await object.arrayBuffer()), bytes);
    }
    const page = await world.send(`${root}/attempts/${slot}`);
    assert.equal(page.status, 200);
    assert.ok(!page.body.includes(token));
    if (slot === "I1") {
      assert.match(page.body, /recorder-armed-after-measurement/);
      assert.match(page.body, /script-label-by-containment/);
      assert.match(page.body, /recorder-coverage-not-reported/);
      assert.match(page.body, /recorder-inspection-exclusions/);
      assert.equal(state.machine.closedBy, "completed");
      assert.equal(state.record.rows.length, 6);
    }
    assert.notEqual((await world.send(`${root}/attempts/${slot}`, { token: null })).status, 200);
  }
});

test("a refused, partial or interrupted capture never claims successful completion", async () => {
  const { recordCapture } = loadPersistence();
  const outputs = recordedOutputs("I1", wireProps.caseId, wireProps.attemptId);
  const events: unknown[] = [];
  const stored: string[] = [];
  const input: CaptureInput = {
    slot: "I1", outputs, liveAttemptRows,
    write: async (event) => { events.push(event); },
    store: async (bytes) => {
      const digest = createHash("sha256").update(bytes).digest("hex");
      stored.push(digest);
      return digest;
    }
  };
  const failed = await recordCapture({ ...input, outputs: outputs.filter((o) => o.instrument !== "rea-inspect") });
  assert.deepEqual(failed, { outcome: "failed", objects: [] });
  assert.deepEqual(stored, []);
  assert.deepEqual(events, [{ type: "attempt-finished", data: { slot: "I1", outcome: "failed", reason: "instruments-not-of-arm" } }]);

  events.length = 0;
  await assert.rejects(recordCapture({ ...input, store: async (bytes) => stored.length === 0 ? input.store(bytes) : wireHead }), /digest mismatch/);
  assert.equal(stored.length, 1);
  assert.deepEqual(events, [{ type: "capture-finished", data: { slot: "I1" } }]);

  events.length = 0;
  const capture = outputs.find((o) => o.instrument === "runner")!;
  const record = JSON.parse(new TextDecoder().decode(capture.bytes));
  record.scripts.inspect.rows[0].url = null;
  const changed = outputs.map((item) => item === capture ? { ...capture, bytes: new TextEncoder().encode(JSON.stringify(record)) } : item);
  const partial = await recordCapture({ ...input, outputs: changed });
  assert.equal(partial.outcome, "incomplete");
  assert.deepEqual(events.at(-2), { type: "instrument-recorded", data: { slot: "I1", instrument: "runner", completeness: "partial", reason: "script-labels-inconsistent" } });
  assert.deepEqual(events.at(-1), { type: "attempt-finished", data: { slot: "I1", outcome: "incomplete", reason: "script-labels-inconsistent" } });

  const scan = outputs.find((item) => item.instrument === "scanner")!;
  const body = JSON.parse(new TextDecoder().decode(scan.bytes));
  for (const status of [401, 403, 429, 503, 404, null, 200]) {
    body.summary.status = status;
    const bytes = new TextEncoder().encode(JSON.stringify(body));
    events.length = stored.length = 0;
    const result = await recordCapture({ ...input, outputs: outputs.map((o) => o === scan ? { ...o, bytes } : o) });
    const outcome = status === 200 ? "usable" : status === 401 || status === 403 || status === 429 ? "walled" : "incomplete";
    const reason = status === 200 ? null : `main-document-${status ?? "unconfirmed"}`;
    assert.equal(result.outcome, outcome);
    assert.equal(stored.length, outputs.length);
    assert.deepEqual(events.at(-1), { type: "attempt-finished", data: { slot: "I1", outcome, reason } });
  }
});

test("the private start binds the supplied plan to its supervisor, slot, image and origin before token hand-out", () => {
  const { boundLaunch } = require(path.join(ROOT, S5, "runner/launch.mjs")) as {
    boundLaunch(env: unknown, plan: unknown, build: unknown): unknown;
  };
  const build = { identityDigest: wireHead, buildCommit: CREATE_PLAN.configuration.commit, recorderRelease: "6.8.0" };
  const env = { SBL_ATTEMPT_ID: wireProps.attemptId, SBL_CASE_ID: wireProps.caseId, SBL_HANDLER_ORIGIN: HANDLER_ORIGIN, SBL_SLOT: wireProps.slot };
  const payload = { url: "https://example.com/", device: "desktop", gpcEnabled: false, consentMode: "observe" };
  const plan = { ...wireProps, arm: "instrumented", origin: "https://example.com", payload, identity: wireHead, observeMs: 5000, visitDeadlineMs: 240000 };
  assert.deepEqual(boundLaunch(env, plan, build), { handlerOrigin: HANDLER_ORIGIN, plan });
  assert.ok(boundLaunch(env, { ...plan, observeMs: 45_000 }, build));
  for (const observeMs of [45_001, 60_000, 1.5]) assert.equal(boundLaunch(env, { ...plan, observeMs }, build), null);
  assert.ok(boundLaunch({ ...env, SBL_SLOT: "B1" }, { ...plan, slot: "B1", arm: "baseline" }, build));
  for (const key of Object.keys(env)) {
    assert.equal(boundLaunch({ ...env, [key]: undefined }, plan, build), null);
    assert.equal(boundLaunch({ ...env, [key]: "e".repeat(32) }, plan, build), null);
  }
  for (const change of [
    { token: wireToken }, { arm: "baseline" }, { arm: "no-seam" }, { identity: wireToken }, { observeMs: 0 },
    { visitDeadlineMs: plan.observeMs }, { visitDeadlineMs: 900000 }, { origin: "https://other.example" },
    { payload: { ...payload, url: "https://user@example.com/" } }, { payload: { ...payload, publicUrlAlreadyVerified: true } },
    { payload: { ...payload, url: HANDLER_ORIGIN }, origin: HANDLER_ORIGIN }
  ]) assert.equal(boundLaunch(env, { ...plan, ...change }, build), null);
  assert.equal(boundLaunch(env, null, build), null);
  assert.equal(boundLaunch(env, plan, { ...build, recorderRelease: "6.7.0" }), null);
});

test("the private scanner uses the repository browser, revision and exact locked packages", () => {
  const dockerfile = read(`${S5}/Dockerfile`);
  const publicBuild = read("Dockerfile");
  const base = /^FROM (\S+\/playwright:v[\d.]+-noble@sha256:[a-f0-9]{64}) AS playwright-base$/m.exec(publicBuild);
  assert.ok(base);
  assert.ok(dockerfile.includes(`FROM ${base[1]} AS scanner\n`));
  assert.ok(dockerfile.includes('"/usr/local/bin/node", "/opt/s5/fixture/entry-fixture.mjs"'));
  for (const match of publicBuild.matchAll(/test "\$\((?:command -v node|node --version|npm --version)\)" = [^\s]+/g)) {
    assert.ok(dockerfile.includes(match[0]), match[0]);
  }
  const nodeArm = /arm64\) sha=([0-9a-f]{64})/.exec(publicBuild);
  assert.ok(nodeArm && dockerfile.includes(nodeArm[1]));
  const shell = /^ENV SBL_CHROMIUM=(\/ms-playwright\/chromium_headless_shell-\d+)\/chrome-headless-shell-linux-arm64\/chrome-headless-shell$/m.exec(dockerfile);
  assert.ok(shell);
  assert.ok(publicBuild.includes(shell[1] + "/*/chrome-headless-shell"));
  for (const entry of ["entry-production.mjs", "fixture/entry-fixture.mjs"]) {
    assert.ok(read(`${S5}/${entry}`).includes(`const BROWSER = "${shell[0].split("=")[1]}";`), entry);
  }
  const root = JSON.parse(read("package-lock.json")).packages;
  const version = root["node_modules/playwright"].version;
  const filename = `package-lock-${version}.json`;
  assert.ok(dockerfile.includes(`COPY steps/package-${version}.json ./package.json`));
  assert.ok(dockerfile.includes(`COPY steps/${filename} ./package-lock.json`));
  const lock = JSON.parse(read(`${S5}/steps/${filename}`)).packages;
  const manifest = JSON.parse(read(`${S5}/steps/package-${version}.json`));
  assert.deepEqual(manifest.dependencies, lock[""].dependencies);
  assert.deepEqual(manifest.devDependencies, lock[""].devDependencies);
  for (const [name, expected] of Object.entries({ ...manifest.dependencies, ...manifest.devDependencies })) {
    assert.equal(lock[`node_modules/${name}`].version, expected, name);
  }
  const names = ["playwright", "playwright-core", "tldts", "tldts-core", "typescript", "undici"];
  assert.deepEqual(Object.keys(lock).filter(Boolean).sort(), names.map((name) => `node_modules/${name}`));
  for (const name of names) {
    const key = `node_modules/${name}`;
    const pinned = root[name === "typescript" ? "node_modules/@typescript/old" : key];
    for (const field of ["version", "resolved", "integrity"]) {
      assert.ok(pinned[field]);
      assert.equal(lock[key][field], pinned[field], key + " " + field);
    }
  }
});

test("the offline scanner compiles its complete import graph with only the image inputs", t => {
  const dir = mkdtempSync(path.join(tmpdir(), "s5-scanner-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dockerfile = read(`${S5}/Dockerfile`);
  const contract = "tools/adblock-wasm/reproducibility-contract.json";
  const version = JSON.parse(read("package.json")).dependencies.playwright;
  const lock = read(`${S5}/steps/package-lock-${version}.json`);
  writeFileSync(path.join(dir, "package-lock.json"), lock);
  writeFileSync(path.join(dir, "commit-package-lock.json"), read("package-lock.json"));
  mkdirSync(path.join(dir, "node_modules"));
  for (const name of Object.keys(JSON.parse(lock).packages).filter(Boolean)) {
    const installed = name === "node_modules/typescript" ? "node_modules/@typescript/old" : name;
    symlinkSync(path.join(ROOT, installed), path.join(dir, name), "dir");
  }
  for (const file of ["lib/", "investigation/core/", contract]) {
    assert.ok(dockerfile.includes(`COPY --from=src ${file} /opt/scanner/${file}\n`));
    cpSync(path.join(ROOT, file), path.join(dir, file), { recursive: true });
  }
  const compile = () => spawnSyncBounded(process.execPath, [path.join(ROOT, S5, "steps/check-and-transpile.cjs"), dir], {
    cwd: dir, encoding: "utf8"
  });
  const result = compile();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(path.join(dir, "dist", contract), "utf8"), read(contract));
  rmSync(path.join(dir, contract));
  assert.match(compile().stderr, /reproducibility-contract\.json.*resolves to no file/);
});

test("the runner refuses substituted, linked, writable or noncanonical plan files", (t) => {
  const { readLaunchFile, MAX_LAUNCH_BYTES } = loadLaunch();
  const directory = realpathSync(mkdtempSync(path.join(tmpdir(), "sbl-plan-")));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, "plan.json");
  const env = { SBL_CASE_ID: wireProps.caseId, SBL_SLOT: wireProps.slot, SBL_HANDLER_ORIGIN: HANDLER_ORIGIN, SBL_ATTEMPT_ID: wireProps.attemptId };
  const build = { buildCommit: configuration.commit, identityDigest: pins.identityDigest, recorderRelease: "6.8.0" };
  const payload = { url: pins.targetUrl, gpcEnabled: true, device: "mobile", consentMode: "reject-all" };
  const plan = { ...wireProps, origin: "https://capture.invalid", arm: "instrumented", payload, identity: pins.identityDigest, observeMs: 5000, visitDeadlineMs: 240000 };
  const wrapper = { buildCommit: build.buildCommit, plan };
  const text = canonicalText(wrapper);
  assert.equal(readLaunchFile(file, env, build), null);
  assert.equal(readLaunchFile(directory, env, build), null);
  writeFileSync(file, text, { mode: 0o600, flag: "wx" });
  assert.equal(readLaunchFile(file, env, build), null);
  chmodSync(file, 0o444);
  assert.deepEqual(readLaunchFile(file, env, build), { handlerOrigin: HANDLER_ORIGIN, plan });
  assert.equal(readLaunchFile(file, env, { ...build, buildCommit: "e".repeat(40) }), null);
  assert.equal(readLaunchFile(file, env, { ...build, identityDigest: "e".repeat(64) }), null);
  const link = path.join(directory, "alias");
  symlinkSync(file, link);
  assert.equal(readLaunchFile(link, env, build), null);
  linkSync(file, path.join(directory, "other"));
  assert.equal(readLaunchFile(file, env, build), null);
  const invalid = [
    text + "\n", canonicalText(plan), canonicalText({ ...wrapper, token: wireToken }),
    '{"buildCommit":"' + build.buildCommit + '",' + text.slice(1),
    " ".repeat(MAX_LAUNCH_BYTES + 1), Buffer.from([255, 254]),
    ...["http://capture.invalid/", "https://capture.invalid./", "https://capture.invalid:443/",
      pins.targetUrl + "?", pins.targetUrl + "#", "https://child.case-handler.internal/"].map(url =>
      canonicalText({ ...wrapper, plan: { ...plan, origin: new URL(url).origin, payload: { ...payload, url } } }))
  ];
  for (const [index, content] of invalid.entries()) {
    const bad = path.join(directory, String(index));
    writeFileSync(bad, content, { mode: 0o400, flag: "wx" });
    assert.equal(readLaunchFile(bad, env, build), null, String(index));
  }
});

test("only the owner's exact, current case and independently pinned target can produce a plan file", async () => {
  const owner = await verifiedOwnerActor();
  const start = { caseId: wireProps.caseId, slot: "B1", attemptId: ATTEMPT_IDS.B1 } as const;
  const now = risingClock(NOW_MS);
  const scenario = ownerPlan(start.caseId);
  const prepare = async (text: string, caseId = start.caseId) => {
    const stores = memoryStores();
    const saved = await putEvidence(stores, new TextEncoder().encode(text));
    assert.ok(saved.ok);
    const { last } = await runScript({ stores, caseId, actorOf: actorsFor(owner), now, commands: [
      { as: "owner", event: logEvent("case-planned", { configuration, slots: [{ slot: start.slot, attemptId: start.attemptId }] }) },
      { as: "owner", event: logEvent("plan-frozen", { planDigest: saved.digest }) },
      { as: "owner", event: logEvent("exception-recorded", { slot: start.slot, reason: "Offline test" }) },
      { as: "owner", event: logEvent("attempt-started", { slot: start.slot }) }
    ] });
    return { stores, last, digest: saved.digest };
  };
  const text = canonicalText(scenario);
  for (const invalid of [
    "Owner notes", text + "\n", '{"version":1,' + text.slice(1),
    ...[{ version: 2 }, { caseId: "5".repeat(32) }, { configurationDigest: wireHead },
      { url: "https://other.invalid/" }, { device: "unknown" }, { gpcEnabled: "false" },
      { consentMode: "default" }, { observeMs: 0 }, { observeMs: scenario.visitDeadlineMs },
      { observeMs: 45_001 }, { observeMs: 60_000 },
      { visitDeadlineMs: 900000 }, { slot: "B1" }, { token: wireToken }, { publicUrlAlreadyVerified: true }
    ].map(change => canonicalText({ ...scenario, ...change }))
  ]) {
    const { stores, last } = await prepare(invalid);
    assert.equal(await attemptPlanBytes(stores, start, last.head, pins), null);
  }
  const maximum = await prepare(canonicalText({ ...scenario, observeMs: 45_000 }));
  assert.ok(await attemptPlanBytes(maximum.stores, start, maximum.last.head, pins));
  const { stores, last } = await prepare(text);
  assert.ok(await attemptPlanBytes(stores, start, last.head, pins));
  for (const change of [{ attemptId: ATTEMPT_IDS.B2 }, { slot: "I1" as const }, { caseId: "5".repeat(32) }]) {
    assert.equal(await attemptPlanBytes(stores, { ...start, ...change }, last.head, pins), null);
  }
  for (const change of [
    { targetUrl: "https://other.invalid/" }, { identityDigest: "none" },
    { configuration: { ...configuration, runnerImage: "sha256:" + "2".repeat(64) } }
  ]) assert.equal(await attemptPlanBytes(stores, start, last.head, { ...pins, ...change }), null);
  const read = stores.head.read.bind(stores.head);
  let calls = 0;
  stores.head.read = async () => ++calls === 1 ? last.head : wireHead;
  assert.equal(await attemptPlanBytes(stores, start, last.head, pins), null);
  stores.head.read = read;
  const cancelled = await runCommand(stores, last, { actor: owner, now, event: logEvent("case-cancelled") });
  assert.ok(cancelled.ok);
  assert.equal(await attemptPlanBytes(stores, start, cancelled.case.head, pins), null);
  const zero = "0".repeat(32);
  const emptyId = await prepare(canonicalText(ownerPlan(zero)), zero);
  assert.equal(await attemptPlanBytes(emptyId.stores, { ...start, caseId: zero }, emptyId.last.head, pins), null);
  const damaged = await prepare(text);
  damaged.stores.evidence.objects.set(damaged.digest, new TextEncoder().encode(text + " "));
  assert.equal(await attemptPlanBytes(damaged.stores, start, damaged.last.head, pins), null);
});

test("a script's own sourceURL is not evidence of a download, and inspect reads the recorded artifact", () => {
  const labels = require(path.join(ROOT, S5, "runner/labels.mjs"));
  const context = { references: PLANTED, siteKey: "example.test", partyKey: (host: string) => host };
  const sources = [true, false, undefined].map((has_source_url, index) => ({
    script_id: String(index), url: "https://other.test/file.js", has_source_url, source: { state: "captured", text: "void 0" }
  }));
  const table = labels.labelScripts({ normalized_result: { sources } }, context);
  assert.deepEqual(table.rows.map(({ label, scope }: { label: string; scope: string | null }) => [label, scope]),
    [["origin-not-identified", null], ["page-loaded", "outside"], ["origin-not-identified", null]]);
  assert.equal(table.rows[0].url, null);
  let checked = 0;
  for (const folder of ["ref-default", "ref-gpc", "ref-consent"]) {
    const input = JSON.parse(read(`investigation/test/recorded/s5c-pass5/${folder}/rea-inspect.json`));
    const rows = labels.labelInspectScripts(input, context).rows;
    for (const [index, item] of input.normalized_result.scripts.items.entries()) {
      const artifact = item.source.artifact;
      assert.equal(rows[index].length, artifact.text.length);
      assert.equal(rows[index].sha256, createHash("sha256").update(artifact.text).digest("hex"));
      assert.equal(rows[index].sha256, artifact.sha256);
      assert.equal(rows[index].label, "origin-not-identified");
      checked++;
    }
  }
  assert.equal(checked, 4);
});

test("process titles keep browser children visible and an absent port file does not invalidate the capture", async () => {
  const { shellProcesses, findPortP2 } = require(path.join(ROOT, S5, "runner/port-finder.mjs"));
  const exe = "/opt/test/chrome-headless-shell";
  const args: Record<string, string> = {
    "1": `${exe}\0--remote-debugging-port=9310\0--user-data-dir=/tmp/private test\0`,
    "2": `${exe} --type=renderer --lang=en-US\0\0`,
    "3": `${exe}\0--type=zygote\0`,
    "4": "/other/browser\0",
    "5": `${exe} --type=utility\0--utility-sub-type=network\0`
  };
  const proc = (file?: string) => ({
    readdirSync: () => Object.keys(args),
    readFileSync: (name: string) => {
      if (name.startsWith("/proc/")) return args[name.split("/")[2]];
      if (name === "/tmp/private test/DevToolsActivePort" && file !== undefined) return file;
      throw new Error("absent");
    }
  });
  assert.deepEqual(shellProcesses(proc()).map(({ pid, browser }: { pid: number; browser: boolean }) => [pid, browser]),
    [[1, true], [2, false], [3, false], [5, false]]);
  for (const file of [undefined, "?", "", "9310\n/other"]) {
    const p2 = findPortP2(proc(file));
    assert.equal(p2.port, 9310);
    assert.equal(p2.activePortFile, file?.startsWith("9310") ? 9310 : null);
    assert.equal(p2.fileCheck, p2.activePortFile === null ? "absent-or-unreadable" : "agrees");
    const outputs = recordedOutputs("I1", wireProps.caseId, wireProps.attemptId);
    const runner = outputs.find(({ instrument }) => instrument === "runner")!;
    const bytes = Buffer.from(JSON.stringify({ ...JSON.parse(new TextDecoder().decode(runner.bytes)), p2 }));
    const result = await liveAttemptRows({ slot: "I1", outputs: outputs.map((item) => item === runner ? { ...item, bytes } : item) });
    assert.ok(result.ok);
  }
  assert.equal(findPortP2(proc("9311")).port, null);
});

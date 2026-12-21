import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import playwrightPackage from "playwright/package.json";
import playwrightCorePackage from "playwright-core/package.json";
import tldtsPackage from "tldts/package.json";
import { NODE_ADBLOCK_ENGINE_VERSION, NODE_PLAYWRIGHT_VERSION } from "./legacy-methodology";

type PackageManifest = {
  dependencies?: Record<string, string>;
  engines?: Record<string, string>;
  packageManager?: string;
};

type LockPackage = PackageManifest & {
  version?: string;
};

type PackageLock = {
  packages: Record<string, LockPackage>;
};

const ROOT = process.cwd();
const EXACT_VERSION = /^\d+\.\d+\.\d+$/;
const REQUIRED_NODE = "26.15.0";
const REQUIRED_NPM = "11.21.3";

function source(relativePath: string): string {
  return readFileSync(path.join(ROOT, relativePath), "utf8");
}

function exactCargoPackageVersion(packageName: string): string {
  const packageBlocks = source("tools/adblock-wasm/Cargo.lock")
    .split(/^\[\[package\]\]\s*$/m)
    .slice(1);
  const nameLine = new RegExp(`^name = "${packageName}"\\s*$`, "m");
  const matches = packageBlocks.filter((block) => nameLine.test(block));

  assert.equal(matches.length, 1, `Cargo.lock must resolve exactly one ${packageName} package`);
  const version = /^version = "([^"]+)"\s*$/m.exec(matches[0]);
  assert.ok(version, `Cargo.lock ${packageName} package must have a version`);
  assert.match(version[1], EXACT_VERSION, `Cargo.lock ${packageName} version must be exact`);
  return version[1];
}

test("published adblock provenance matches the exact locked engine version", () => {
  assert.equal(NODE_ADBLOCK_ENGINE_VERSION, `adblock-rust-${exactCargoPackageVersion("adblock")}`);
});

test("repository and non-CI workflows use one exact Node and npm toolchain", () => {
  const manifest = JSON.parse(source("package.json")) as PackageManifest;
  const lock = JSON.parse(source("package-lock.json")) as PackageLock;
  const lockRoot = lock.packages[""];

  assert.equal(manifest.engines?.node, REQUIRED_NODE);
  assert.equal(manifest.engines?.npm, REQUIRED_NPM);
  assert.equal(manifest.packageManager, `npm@${REQUIRED_NPM}`);
  assert.equal(lockRoot?.engines?.node, REQUIRED_NODE);
  assert.equal(lockRoot?.engines?.npm, REQUIRED_NPM);
  assert.equal(lockRoot?.packageManager, manifest.packageManager);
  assert.equal(source(".nvmrc").trim(), REQUIRED_NODE);
  assert.equal(source(".node-version").trim(), REQUIRED_NODE);

  const workflowDirectory = path.join(ROOT, ".github", "workflows");
  let setupNodeJobs = 0;
  for (const name of readdirSync(workflowDirectory).sort()) {
    if (name === "ci.yml" || !/\.ya?ml$/.test(name)) continue;
    const workflow = readFileSync(path.join(workflowDirectory, name), "utf8");
    const setupCount = (workflow.match(/^\s*uses:\s*actions\/setup-node@/gm) ?? []).length;
    if (setupCount === 0) continue;
    setupNodeJobs += setupCount;

    assert.equal(
      (workflow.match(/^\s*node-version:\s*26\.15\.0\s*$/gm) ?? []).length,
      setupCount,
      `${name} must pin every setup-node input to Node ${REQUIRED_NODE}`
    );
    assert.equal(
      (workflow.match(/^\s*test "\$\(node --version\)" = "v26\.15\.0"\s*$/gm) ?? []).length,
      setupCount,
      `${name} must verify the exact Node runtime before install`
    );
    assert.equal(
      (workflow.match(/^\s*test "\$\(npm --version\)" = "11\.21\.3"\s*$/gm) ?? []).length,
      setupCount,
      `${name} must verify the exact npm runtime before install`
    );
  }
  assert.ok(setupNodeJobs > 0, "at least one non-CI setup-node job must be covered");

  // The published Action sets up its own Node in a caller's workflow, where
  // no CI run of ours reaches it, and the loop above reads only workflows.
  const action = source("action.yml");
  const actionSetups = (action.match(/^\s*uses:\s*actions\/setup-node@/gm) ?? []).length;
  const actionPins = [...action.matchAll(/^\s*node-version:\s*"?([^"\s]+)"?\s*$/gm)].map((match) => match[1]);
  assert.ok(actionSetups > 0, "action.yml no longer sets up Node, so this check reads nothing");
  assert.deepEqual(
    actionPins,
    Array.from({ length: actionSetups }, () => REQUIRED_NODE),
    `action.yml must pin every setup-node input to Node ${REQUIRED_NODE}`
  );
});

test("Playwright package, lockfile, installation, and container base use one exact version", () => {
  const manifest = JSON.parse(source("package.json")) as PackageManifest;
  const lock = JSON.parse(source("package-lock.json")) as PackageLock;
  const declaredVersion = manifest.dependencies?.playwright;

  assert.ok(declaredVersion, "package.json must declare Playwright");
  assert.match(declaredVersion, EXACT_VERSION, "package.json must pin Playwright to an exact version");
  assert.equal(NODE_PLAYWRIGHT_VERSION, declaredVersion);
  assert.equal(lock.packages[""]?.dependencies?.playwright, declaredVersion);
  assert.equal(lock.packages["node_modules/playwright"]?.version, declaredVersion);
  assert.equal(lock.packages["node_modules/playwright"]?.dependencies?.["playwright-core"], declaredVersion);
  assert.equal(lock.packages["node_modules/playwright-core"]?.version, declaredVersion);
  assert.equal(playwrightPackage.version, declaredVersion);
  assert.equal(playwrightPackage.dependencies["playwright-core"], declaredVersion);
  assert.equal(playwrightCorePackage.version, declaredVersion);

  const dockerfile = source("Dockerfile");
  const fromLines = dockerfile
    .split(/\r?\n/)
    .filter((line) => line.startsWith("FROM "));
  const externalBase = fromLines.filter((line) => line.startsWith("FROM mcr.microsoft.com/playwright:"));

  assert.equal(externalBase.length, 1, "Dockerfile must declare one literal external Playwright base");
  const base =
    /^FROM mcr\.microsoft\.com\/playwright:v(\d+\.\d+\.\d+)-noble@sha256:([a-f0-9]{64}) AS playwright-base$/.exec(
      externalBase[0]
    );
  assert.ok(base, "Playwright base must use a literal version, noble, and a lowercase SHA-256 digest");
  assert.equal(base[1], declaredVersion);
  assert.equal(base[2].length, 64);
  assert.deepEqual(fromLines, [
    externalBase[0],
    "FROM playwright-base AS deps",
    "FROM deps AS source",
    "FROM source AS build",
    "FROM source AS compiled",
    "FROM playwright-base AS runner-base",
    "FROM runner-base AS runner"
  ]);

  const runtimePin =
    /&& test "\$\(node --version\)" = "v(\d+\.\d+\.\d+)" \\\n\s+&& test "\$\(npm --version\)" = "(\d+\.\d+\.\d+)"/.exec(
      dockerfile
    );
  assert.ok(runtimePin, "Dockerfile must verify Node and npm after upgrading the base's NodeSource package");
  assert.deepEqual(runtimePin.slice(1), [REQUIRED_NODE, REQUIRED_NPM]);

  // The runner stage must strip every global package manager (the base's npm
  // bundle carries its own tar/undici/sigstore copies) and assert the absence,
  // matching the release-evidence container probe's absence contract.
  const runnerDockerfile = source("Dockerfile");
  const runnerStage = runnerDockerfile.slice(runnerDockerfile.indexOf("FROM playwright-base AS runner-base"));
  assert.match(runnerStage, /rm -rf \/usr\/lib\/node_modules \/usr\/local\/lib\/node_modules/);
  assert.match(runnerStage, /apt-get purge -y gstreamer1\.0-plugins-bad libgstreamer-plugins-bad1\.0-0/);
  assert.match(runnerStage, /! command -v npm && ! command -v npx && ! command -v yarn && ! command -v corepack/);
});

function parseDpkgVersionAssertions(step: string): Map<string, string> {
  const start = step.indexOf(' \\\n  && test "$(dpkg-query ');
  assert.ok(start >= 0, "step must end with the dpkg-query version assertion chain");
  const steps = step.slice(start + " \\\n  && ".length).split(" \\\n  && ");
  assert.equal(steps.length % 3, 0, "each package needs one single-copy check, one read and one comparison");
  const asserted = new Map<string, string>();
  for (let index = 0; index < steps.length; index += 3) {
    const once = /^test "\$\(dpkg-query -W -f='\$\{db:Status-Status\}' ([a-z0-9][a-z0-9.+-]*)\)" = installed$/.exec(steps[index]);
    const read = /^v=\$\(dpkg-query -W -f='\$\{Version\}' ([a-z0-9][a-z0-9.+-]*)\)$/.exec(steps[index + 1]);
    const compare = /^dpkg --compare-versions "\$v" ge (\S+)$/.exec(steps[index + 2]);
    assert.ok(once, `assertion step ${index} must require exactly one copy of a package, with status installed: ${steps[index]}`);
    assert.ok(read, `assertion step ${index + 1} must read one package version into v: ${steps[index + 1]}`);
    assert.ok(compare, `assertion step ${index + 2} must require ge a minimum: ${steps[index + 2]}`);
    assert.equal(read[1], once[1], `the version read must name the package checked for one installed copy: ${steps[index + 1]}`);
    assert.ok(!asserted.has(read[1]), `${read[1]} must be asserted once`);
    asserted.set(read[1], compare[1]);
  }
  return asserted;
}

const APT_COMMAND_PATTERN = /\bapt-(?:get|cache)\b|\baptitude\b|(?:^|&&|\|\||;)\s*apt\b/;
const APT_CVE_FIX = "2.8.4ubuntu0.1";

test("playwright-base verifies fixed apt and libapt-pkg6.0t64 before any stage downloads packages", () => {
  // CVE-2026-109518 is remote code execution via hard link reuse during apt
  // download retries, fixed in 2.8.4ubuntu0.1. Verifying both apt and
  // libapt-pkg6.0t64 in playwright-base's single RUN protects the first
  // download in both deps and runner, allowing bounded Acquire::Retries=3
  // without adding a second layer to the base stage.
  const dockerfile = source("Dockerfile");
  const baseStage = dockerfile.slice(0, dockerfile.indexOf("FROM playwright-base AS deps"));
  const runStart = baseStage.indexOf("\nRUN ");
  assert.ok(runStart >= 0, "playwright-base must contain its single checking RUN");
  const runEnd = baseStage.indexOf("\n\n", runStart + 1);
  const baseRun = baseStage.slice(runStart + 1, runEnd > runStart ? runEnd : undefined).trimEnd();
  const asserted = parseDpkgVersionAssertions(baseRun);
  assert.deepEqual(Object.fromEntries([...asserted].sort()), {
    apt: APT_CVE_FIX,
    "libapt-pkg6.0t64": APT_CVE_FIX
  });
});

test("the runner stage fails the build unless every advisory-named package is at or past its fix", () => {
  // Check each exact revision after the purge. Retain independent minimums
  // for high-severity fixes even if a future base already ships them.
  const criticalPins = new Map([
    ...["login", "passwd"].map((name) => [name, "1:4.13+dfsg1-4ubuntu3.4"] as const),
    ...["libssl3t64", "openssl"].map((name) => [name, "3.0.13-0ubuntu3.18"] as const),
    ...["libc-bin", "libc6"].map((name) => [name, "2.39-0ubuntu8.13"] as const),
    ...["dbus", "dbus-bin", "dbus-daemon", "dbus-session-bus-common", "dbus-system-bus-common",
      "dbus-user-session", "libdbus-1-3"].map((name) => [name, "1.14.10-4ubuntu4.2"] as const)
  ]);
  const fixedInBase = new Map([
    ["libbrotli1", "1.1.0-2ubuntu0.1"],
    ["apt", APT_CVE_FIX],
    ["libapt-pkg6.0t64", APT_CVE_FIX]
  ]);
  const dockerfile = source("Dockerfile");
  const runnerStage = dockerfile.slice(dockerfile.indexOf("FROM playwright-base AS runner-base"));
  const upgrade =
    /^RUN sed -i '[^'\n]+' \/etc\/apt\/sources\.list\.d\/ubuntu\.sources \\\n {2}&& ! grep -rqsE '[^'\n]+' \/etc\/apt\/sources\.list \/etc\/apt\/sources\.list\.d \\\n {2}&& apt-get -o Acquire::Retries=(?:0|3) -o APT::Update::Error-Mode=any update \\\n {2}&& set -- \\\n((?: {4}\S.* \\\n)+) {2}&& apt-get -o Acquire::Retries=(?:0|3) install -y --no-install-recommends --only-upgrade "\$@" \\\n/m.exec(
      runnerStage
    );
  assert.ok(upgrade, "the runner stage must keep its exact-version upgrade step");
  const pinned = new Map<string, string>();
  for (const spec of upgrade[1].replace(/\\\n/g, " ").trim().split(/\s+/)) {
    const match = /^([a-z0-9][a-z0-9.+-]*)=([0-9][0-9a-zA-Z.+:~-]*)$/.exec(spec);
    assert.ok(match, "every package argument must be a literal version pin");
    assert.ok(!pinned.has(match[1]), "each package must be pinned once");
    pinned.set(match[1], match[2]);
  }
  assert.equal(pinned.size, 70);
  for (const [name, version] of criticalPins) assert.equal(pinned.get(name), version, name);
  for (const name of fixedInBase.keys()) {
    assert.ok(!pinned.has(name), `${name} is pinned and also listed as fixed in the base`);
  }

  const upgradeEnd = runnerStage.indexOf("\n\n", upgrade.index);
  assert.ok(upgradeEnd > upgrade.index, "the upgrade step must end at a blank line");
  assert.ok(upgradeEnd < runnerStage.indexOf("\nUSER pwuser\n"), "the upgrade step and its version assertion must run as root, before USER");
  const upgradeStep = runnerStage.slice(upgrade.index, upgradeEnd);
  const afterInstall = upgradeStep.slice(upgrade[0].length);
  assert.doesNotMatch(afterInstall, /\bset\s+--|\bshift\b/, "the list passed to apt must survive until verification");
  const check = [
    '&& for pin in "$@"; do',
    "installed=$(dpkg-query -W -f='${db:Status-Status}=${Version}' \"${pin%%=*}\") || exit 1;",
    'test "$installed" = "installed=${pin#*=}" || exit 1;',
    "done && test"
  ].join(" ");
  const afterPurge = afterInstall.slice(afterInstall.indexOf("&& apt-get purge "));
  assert.ok(afterPurge.replace(/ \\\n +/g, " ").includes(check), "every pin must be checked after the purge");
  const start = upgradeStep.indexOf(' \\\n  && test "$(dpkg-query ');
  assert.ok(start >= 0, "the upgrade step must end with the version assertion, not leave it to a step of its own");
  assert.ok(start >= upgrade[0].length, "the version assertion must follow the upgrade");
  const elsewhere = (runnerStage.slice(0, upgrade.index) + runnerStage.slice(upgradeEnd))
    .split("\n")
    .filter((line) => !line.startsWith("#"));
  assert.ok(
    !elsewhere.some((line) => line.includes("dpkg-query")),
    "no other runner step may read dpkg, since a step that only checks adds a second empty layer"
  );
  const asserted = parseDpkgVersionAssertions(upgradeStep);
  assert.deepEqual(
    Object.fromEntries([...asserted].sort()),
    Object.fromEntries([...criticalPins, ...fixedInBase].sort())
  );
});

test("apt downloads use bounded retries only after playwright-base verifies fixed apt, and read HTTPS sources only", () => {
  // While the base shipped vulnerable apt 2.8.3 (CVE-2026-109518), downloads
  // kept Acquire::Retries=0. With playwright-base asserting apt and
  // libapt-pkg6.0t64 >= 2.8.4ubuntu0.1 before deps or runner runs, both stages
  // may use bounded Acquire::Retries=3 (and must revert to 0 if apt is ever
  // pinned in runner again). Every apt-get update still requires
  // APT::Update::Error-Mode=any, no apt.conf/APT_CONFIG override is allowed,
  // and every downloading step must rewrite ubuntu.sources to HTTPS and reject
  // any remaining plain http:// source before apt runs.
  const dockerfile = source("Dockerfile");
  const baseStage = dockerfile.slice(0, dockerfile.indexOf("FROM playwright-base AS deps"));
  const baseRunStart = baseStage.indexOf("\nRUN ");
  const baseRunEnd = baseStage.indexOf("\n\n", baseRunStart + 1);
  const baseAptChecks = parseDpkgVersionAssertions(
    baseStage.slice(baseRunStart + 1, baseRunEnd > baseRunStart ? baseRunEnd : undefined).trimEnd()
  );
  const baseVerifiesFixedApt =
    baseAptChecks.get("apt") === APT_CVE_FIX && baseAptChecks.get("libapt-pkg6.0t64") === APT_CVE_FIX;

  const commands = dockerfile
    .split("\n")
    .filter((line) => !line.startsWith("#"))
    .join("\n");
  // One instruction per element: a line that ends in a backslash continues.
  const instructions = commands.replace(/\\\n/g, "\u0000").split("\n").map((instruction) => instruction.replaceAll("\u0000", "\\\n"));
  const apt = instructions.filter((instruction) => APT_COMMAND_PATTERN.test(instruction));
  assert.equal(apt.length, 2, "apt runs in the deps stage's step and the runner stage's upgrade step, and nowhere else");
  const pinsApt = apt.some((instruction) => /\sapt=\S+/.test(instruction));
  const allowedRetries = pinsApt || !baseVerifiesFixedApt ? "0" : "3";

  for (const setting of commands.matchAll(/Acquire::Retries\S*/g)) {
    assert.equal(
      setting[0],
      `Acquire::Retries=${allowedRetries}`,
      `apt retry count must be ${allowedRetries} (got ${setting[0]})`
    );
  }
  assert.doesNotMatch(commands, /apt\.conf|APT_CONFIG/, "no step may configure apt except by an option on its command");
  const downloads = [...commands.matchAll(/\bapt-get\b[^\n&|;]*?\b(update|install|upgrade|dist-upgrade|full-upgrade|download|source|build-dep)\b/g)].map((match) => match[0]);
  assert.deepEqual(
    downloads.map((download) => download.split(" ").at(-1)),
    ["update", "install", "update", "install"],
    "the deps stage's step and the runner upgrade step each update and install once"
  );
  for (const update of downloads.filter((download) => download.endsWith(" update"))) {
    assert.match(update, / -o APT::Update::Error-Mode=any update$/, `${update} must fail when any index fails to download`);
    assert.equal(update.split("Error-Mode").length - 1, 1, `${update} must name one error mode`);
  }
  const downloadRule = new RegExp(
    `^apt-get -o Acquire::Retries=${allowedRetries} (?:-o APT::Update::Error-Mode=any update|install)$`
  );
  for (const download of downloads) {
    assert.match(download, downloadRule, `${download} must pass Acquire::Retries=${allowedRetries} and fail closed on update errors`);
  }

  // HTTPS: the rewrite, then the refusal of any http source, then apt.
  // The https origin is Ubuntu's snapshot service (the snapshot test holds its one time).
  const rewrite = /^sed -i 's\|\^URIs: \.\*\|URIs: https:\/\/snapshot\.ubuntu\.com\/ubuntu\/\d{8}T\d{6}Z\/\|' \/etc\/apt\/sources\.list\.d\/ubuntu\.sources$/;
  const noPlainHttp = "! grep -rqsE '^[^#]*http://' /etc/apt/sources.list /etc/apt/sources.list.d";
  for (const instruction of apt) {
    const where = instruction.slice(0, 60);
    const parts = instruction.replace(/^RUN /, "").split(" \\\n  && ");
    assert.match(parts[0], rewrite, `a step that runs apt must first move the Ubuntu sources to HTTPS: ${where}`);
    assert.equal(parts[1], noPlainHttp, `then fail if any apt source still names http://: ${where}`);
    assert.match(parts[2], /^apt-get /, `and only then run apt: ${where}`);
    const rest = parts.slice(2).join("\n");
    assert.doesNotMatch(rest, /http:\/\/|sources\.list|\bsed\b|\btee\b|>/, `nothing after the check may name or write an apt source: ${where}`);
  }
});

test("every step that runs apt-get update reads Ubuntu's archive at one fixed past snapshot time", () => {
  // A pocket of Ubuntu's live archive lists only the newest version of each
  // package. An exact pin against it holds until a newer version is published
  // and then fails every build, a rebuild of a released tag among them. So
  // each step that runs apt-get update first rewrites the base's Ubuntu
  // sources to Ubuntu's snapshot service at one time, and fails the build
  // unless the indexes apt then fetched came from there. apt's own
  // --snapshot option is refused: in this base it leaves the live mirrors'
  // indexes in place on linux/amd64 and is silently ignored on linux/arm64
  // (measured 2026-11-10; the Dockerfile's comment has the detail).
  const commands = source("Dockerfile")
    .split("\n")
    .filter((line) => !line.startsWith("#"))
    .join("\n");

  // One time, in the service's form, wherever the Dockerfile names the service.
  const named = [...commands.matchAll(/snapshot\.ubuntu\.com\/([^\s|'"]*)/g)].map((match) => match[1]);
  assert.ok(named.length > 0, "the Dockerfile must name Ubuntu's snapshot service");
  const times = new Set(named);
  assert.equal(times.size, 1, `the Dockerfile must name exactly one snapshot time, not ${[...times].join(" and ")}`);
  const [archive] = [...times];
  const form = /^ubuntu\/((\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z)\/$/.exec(archive);
  assert.ok(form, `the snapshot must be named as ubuntu/YYYYMMDDTHHMMSSZ/, not ${archive}`);
  const [, time, year, month, day, hour, minute, second] = form;
  const at = Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second));
  // A real moment: a month 13 or a day 31 that rolls over does not read back.
  assert.equal(new Date(at).toISOString().replace(/[-:]|\.000/g, ""), time, "the snapshot time must be a real UTC time");
  // Fixed and past: the service has nothing for a time that has not come, and
  // a time taken from the clock at build time would name no fixed archive.
  assert.ok(at < Date.now(), "the snapshot time must be in the past");
  assert.ok(at >= Date.UTC(2023, 2, 1), "Ubuntu's snapshot service starts on 2023-03-01");
  assert.doesNotMatch(commands, /--snapshot|APT::Snapshot|\$\(date|`date/, "the time is a literal in the sources' URL, never apt's snapshot option or the build's clock");

  const rewrite = `sed -i 's|^URIs: .*|URIs: https://snapshot.ubuntu.com/ubuntu/${time}/|' /etc/apt/sources.list.d/ubuntu.sources`;
  const fromSnapshot = "ls /var/lib/apt/lists | grep -q '^snapshot\\.ubuntu\\.com_ubuntu_[0-9TZ]*_dists_noble-security_InRelease$'";
  const fromNowhereElse = "! ls /var/lib/apt/lists | grep -v '^snapshot\\.ubuntu\\.com_' | grep -q 'ubuntu\\.com'";
  // One instruction per element: a line that ends in a backslash continues.
  const instructions = commands.replace(/\\\n/g, "\u0000").split("\n").map((instruction) => instruction.replaceAll("\u0000", "\\\n"));
  const apt = instructions.filter((instruction) => APT_COMMAND_PATTERN.test(instruction));
  assert.equal(apt.length, 2, "apt runs in the deps stage's step and the runner stage's upgrade step, and nowhere else");
  for (const instruction of apt) {
    const where = instruction.slice(0, 60);
    assert.match(
      instruction,
      new RegExp(
        `^RUN ${RegExp.escape(rewrite)} \\\\\\n {2}&& ! grep -rqsE '\\^\\[\\^#\\]\\*http:\\/\\/' \\/etc\\/apt\\/sources\\.list \\/etc\\/apt\\/sources\\.list\\.d \\\\\\n {2}&& apt-get -o Acquire::Retries=(?:0|3) -o APT::Update::Error-Mode=any update \\\\\\n`
      ),
      `a step that runs apt must first rewrite the Ubuntu sources to the snapshot, then refuse plain http, then update: ${where}`
    );
    assert.equal((instruction.match(/\bapt-get [^\n&|;]*\bupdate\b/g) ?? []).length, 1, `one apt-get update per step: ${where}`);
    assert.equal(instruction.split("/etc/apt/sources.list.d/ubuntu.sources").length - 1, 1, `nothing may touch the sources after the rewrite: ${where}`);
    const parts = instruction.split(" \\\n  && ");
    const installs = parts.map((part) => /\bapt-get (?:-o \S+ )*(?:update|install)\b/.test(part)).lastIndexOf(true);
    const first = parts.indexOf(fromSnapshot);
    const second = parts.indexOf(fromNowhereElse);
    const cleared = parts.findIndex((part) => part.includes("rm -rf /var/lib/apt/lists"));
    assert.ok(first > installs, `the build must fail unless the security pocket's index came from the snapshot: ${where}`);
    assert.equal(second, first + 1, `and unless no index came from another ubuntu.com host: ${where}`);
    assert.ok(cleared > second, `both checks must read the indexes before the step removes them: ${where}`);
  }
  // The one non-apt download is the checksum-pinned NodeSource upgrade in
  // the base. Check the entire chain before exempting it from the .deb ban.
  const others = instructions.filter((instruction) => !apt.includes(instruction)).join("\n").replace(/ \\\n +/g, " ");
  const upgrade = [
    "&& arch=$(dpkg --print-architecture)",
    '&& case "$arch" in',
    "amd64) sha=5f68232f2f7bd82952211c8f2a7acabf983a8b288a42935eaa201d254e336855 ;;",
    "arm64) sha=7dfc7e786dcc92d59889339e77560a0be3ac8f53335a2df7e7b043d6be75c641 ;;",
    "*) exit 1 ;; esac",
    "&& curl --proto '=https' --fail --silent --show-error --location --retry 3 --max-time 120",
    '"https://deb.nodesource.com/node_26.x/pool/main/n/nodejs/nodejs_' + REQUIRED_NODE + '-1nodesource1_${arch}.deb" -o /tmp/nodejs.deb',
    "&& printf '%s  /tmp/nodejs.deb\\n' \"$sha\" | sha256sum -c -",
    "&& dpkg -i /tmp/nodejs.deb",
    "&& rm /tmp/nodejs.deb",
    '&& test "$(node --version)"'
  ].join(" ");
  assert.ok(others.includes(upgrade), "verify NodeSource bytes before install, then probe the runtime");
  assert.doesNotMatch(others.replace(upgrade, ""), /sources\.list|ubuntu\.com|dpkg -i|\.deb\b|deb\.nodesource\.com/);
  assert.doesNotMatch(apt.join("\n"), /dpkg -i|\.deb\b/);
});

test("the runner-base package step stays isolated from commit inputs and uses its own CI cache scope", () => {
  // The step removes and upgrades what the base ships and reads nothing the
  // build produced. Isolating it in runner-base ahead of runner's build-commit
  // ARG lets hosted CI export it under its own cache scope alongside deps,
  // without caching any per-commit layer.
  const dockerfile = source("Dockerfile");
  const runnerBaseStart = dockerfile.indexOf("FROM playwright-base AS runner-base");
  const runnerStart = dockerfile.indexOf("FROM runner-base AS runner");
  assert.ok(runnerBaseStart >= 0 && runnerStart > runnerBaseStart, "runner-base must precede runner");
  const runnerBaseStage = dockerfile.slice(runnerBaseStart, runnerStart);
  const runnerBaseInstructions = runnerBaseStage.split("\n").filter((line) => /^[A-Z]+ /.test(line));
  assert.deepEqual(
    runnerBaseInstructions.map((line) => line.split(" ")[0]),
    ["FROM", "RUN"],
    "runner-base must contain only FROM and its single commit-independent package RUN"
  );
  const firstStep = runnerBaseStage.slice(runnerBaseStage.indexOf("\nRUN ") + 1);
  assert.match(firstStep, /apt-get [^\n]*install -y --no-install-recommends --only-upgrade "\$@" \\\n/, "runner-base's single step must be the package step");
  assert.match(firstStep, /apt-get purge -y gstreamer1\.0-plugins-bad libgstreamer-plugins-bad1\.0-0 \\\n/, "the package step must keep purging the GStreamer plugins");
  assert.match(firstStep, /\n {2}&& dpkg --compare-versions "\$v" ge \S+\n\n$/, "and it must end with the version assertion");
  assert.doesNotMatch(firstStep, /SITE_BEHAVIOR_LAB|\/app\b/, "the package step must read nothing of the build");

  const runnerStage = dockerfile.slice(runnerStart);
  const runnerInstructions = runnerStage.split("\n").filter((line) => /^[A-Z]+ /.test(line));
  assert.deepEqual(
    runnerInstructions.slice(0, 2).map((line) => line.split(" ")[0]),
    ["FROM", "ARG"],
    "runner must begin directly from runner-base and declare the build commit ARG"
  );

  const ci = source(".github/workflows/ci.yml");
  const dockerStart = ci.indexOf("\n  docker:");
  const attestStart = ci.indexOf("\n  attest:");
  const dockerJob = ci.slice(dockerStart, attestStart);
  const refreshStart = dockerJob.indexOf("- name: Refresh the runner-base layer cache");
  const buildStart = dockerJob.indexOf("- name: Build exact deployable Docker image");
  const recordStart = dockerJob.indexOf("- name: Record the split build");
  assert.ok(refreshStart > 0 && buildStart > refreshStart && recordStart > buildStart, "docker must refresh runner-base before building the deployable image");
  const refreshStep = dockerJob.slice(refreshStart, buildStart);
  assert.match(refreshStep, /target: runner-base\n/);
  assert.match(refreshStep, /cache-to: \$\{\{ github\.event_name != 'pull_request' && 'type=gha,scope=scanner-runner-base-amd64-v2,version=2,mode=max' \|\| '' \}\}\n/);
  assert.doesNotMatch(refreshStep, /scope=scanner-amd64-v2,version=2,mode=max/, "runner-base must use its own cache scope separate from deps");
  const buildStep = dockerJob.slice(buildStart, recordStart);
  assert.match(buildStep, /type=gha,scope=scanner-amd64-v2,version=2\n/);
  assert.match(buildStep, /type=gha,scope=scanner-runner-base-amd64-v2,version=2\n/);
});

test("the container base's bundled scan browser is the one the installed playwright-core names", () => {
  // Production launches the headless shell in the base image's own
  // /ms-playwright: the runner stage is FROM playwright-base and copies only
  // /app. A base rebuilt with a newer patch under the same revision would ship
  // a browser CI never ran, so the base stage requires exactly one headless
  // shell in the revision folder browsers.json names, at its exact version,
  // and this ties both literals to browsers.json.
  const browsers = (JSON.parse(source("node_modules/playwright-core/browsers.json")) as {
    browsers: Array<{ name: string; revision: string; browserVersion?: string }>;
  }).browsers;
  const shell = browsers.find((browser) => browser.name === "chromium-headless-shell");
  assert.ok(shell?.browserVersion, "playwright-core must name a chromium-headless-shell version");
  const dockerfile = source("Dockerfile");
  const baseStage = dockerfile.slice(0, dockerfile.indexOf("FROM playwright-base AS deps"));
  const assertions = [...baseStage.matchAll(
    /^ {2}&& set -- \/ms-playwright\/chromium_headless_shell-(\d+)\/\*\/chrome-headless-shell \\\n {2}&& test "\$#" -eq 1 \\\n {2}&& test -x "\$1" \\\n {2}&& test "\$\("\$1" --version\)" = "Google Chrome for Testing (\d+\.\d+\.\d+\.\d+)"(?: \\)?$/gm
  )];
  assert.equal(assertions.length, 1, "the Playwright base stage must require exactly one headless shell at its exact version, once");
  assert.deepEqual(
    { revision: assertions[0][1], version: assertions[0][2] },
    { revision: shell.revision, version: shell.browserVersion }
  );
  assert.equal(dockerfile.split("/chrome-headless-shell").length - 1, 1, "only the base stage names the headless shell");
  // The Node upgrade, runtime checks and browser check share one step.
  // Extra assertion-only steps can create duplicate empty rootfs layers.
  const baseSteps = baseStage.split("\n").filter((line) => /^(RUN|COPY|ADD|WORKDIR)\b/.test(line));
  assert.deepEqual(
    baseSteps.map((line) => line.split(" ")[0]),
    ["RUN"],
    "the Playwright base stage must hold exactly one layer-adding step, its single checking RUN"
  );
  assert.match(
    baseStage,
    /^ {2}&& test "\$\(node --version\)" = "v\d+\.\d+\.\d+" \\\n {2}&& test "\$\(npm --version\)" = "\d+\.\d+\.\d+" \\\n {2}&& set -- \/ms-playwright\//m,
    "the runtime version check and the browser check must be the same step"
  );
  // The runner stages must not install or copy a browser of their own.
  const runnerStage = dockerfile.slice(dockerfile.indexOf("FROM playwright-base AS runner-base"));
  assert.doesNotMatch(runnerStage, /playwright install|ms-playwright|PLAYWRIGHT_BROWSERS_PATH/);
});

test("tldts manifest, lockfile, and installation use one exact version", () => {
  const manifest = JSON.parse(source("package.json")) as PackageManifest;
  const lock = JSON.parse(source("package-lock.json")) as PackageLock;
  const declaredVersion = manifest.dependencies?.tldts;

  assert.ok(declaredVersion, "package.json must declare tldts");
  assert.match(declaredVersion, EXACT_VERSION, "package.json must pin tldts to an exact version");
  assert.equal(lock.packages[""]?.dependencies?.tldts, declaredVersion);
  assert.equal(lock.packages["node_modules/tldts"]?.version, declaredVersion);
  assert.equal(lock.packages["node_modules/tldts"]?.dependencies?.["tldts-core"], `^${declaredVersion}`);
  assert.equal(lock.packages["node_modules/tldts-core"]?.version, declaredVersion);
  assert.equal(tldtsPackage.version, declaredVersion);
  assert.equal(tldtsPackage.dependencies["tldts-core"], `^${declaredVersion}`);
});

test("runtime container includes the module imported by next.config", () => {
  const nextConfig = source("next.config.mjs");
  const dockerfile = source("Dockerfile");

  assert.match(nextConfig, /from "\.\/scripts\/public-build-commit\.mjs"/);
  assert.match(
    dockerfile,
    /^COPY --from=build \/app\/scripts\/public-build-commit\.mjs \.\/scripts\/public-build-commit\.mjs$/m
  );
});

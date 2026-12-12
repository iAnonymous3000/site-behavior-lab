// Read-only local check. No pulls, builds, package installation or fixture visits.
// Run with --help for input directories. This checks assets only. S4's build may
// produce a different image digest even when every input is present.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

const S5 = import.meta.dirname;
const S4 = join(S5, "../s4");
const read = (dir, name) => readFileSync(join(dir, name), "utf8");
const json = (dir, name) => JSON.parse(read(dir, name));
const usage = `node investigation/runner/s5/preflight.mjs [--npm-cache PATH] [--s4-downloads DIR] [--s5-tarballs DIR]

Inspect local desktop-linux images and verify package bytes against the two locks.
By default look in ~/.npm. An explicit directory replaces the cache for that stage.
  --s4-downloads DIR   S4 dl context containing node/<archive> and npm/*.tgz
  --s5-tarballs DIR    S5 scn context containing the six scanner *.tgz files

Exit 0 means the exact S4 and scanner images and scanner packages are available.
Cache hits still need staging into the build context. Exit 1 means missing or
unverified inputs. Exit 2 means the checks could not run. A rebuild must match
the pinned S4 digest before use. No result qualifies a release.
Historical fixture inputs only. A digest match does not clear dependency advisories.`;

function docker(args) {
  // Use only Desktop's Unix socket, even if the caller has selected a remote daemon.
  return spawnSync("docker", args, {
    encoding: "utf8", timeout: 10_000, maxBuffer: 16_384,
    env: { PATH: process.env.PATH, HOME: homedir(), LANG: "C" }
  });
}

function localImages() {
  const context = docker(["context", "inspect", "desktop-linux", "--format", "{{.Endpoints.docker.Host}}"]);
  const socket = context.stdout?.trim();
  if (context.status !== 0 || !/^unix:\/\/\/[^\r\n]+$/.test(socket)) return (image) => ({ image, status: "local-context-unavailable" });
  return (image) => {
    const result = docker(["--host", socket, "image", "inspect", "--format", "{{.Id}} {{.Os}}/{{.Architecture}}", image]);
    if (result.status !== 0) return { image, status: /No such image/i.test(result.stderr) ? "missing" : "inspection-failed" };
    const expected = image.split("@")[1] + " linux/arm64";
    return { image, status: result.stdout.trim() === expected ? "verified" : "digest-or-platform-mismatch" };
  };
}

// Open only regular files and bound each read. Never unpack or run the contents.
function digest(file, algorithm) {
  let fd;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 128 * 1024 * 1024) return "invalid";
    return createHash(algorithm).update(readFileSync(fd)).digest("hex");
  } catch (error) {
    return error.code === "ENOENT" ? "missing" : "unreadable";
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function tarballs(entries, cache, directory) {
  const pins = new Map();
  for (const [key, pkg] of entries) {
    if (!/^sha512-[A-Za-z0-9+/]{86}==$/.test(pkg.integrity)) throw new Error(`Invalid SHA-512 pin for ${key}`);
    const bytes = Buffer.from(pkg.integrity.slice(7), "base64");
    if (bytes.toString("base64") !== pkg.integrity.slice(7)) throw new Error(`Noncanonical SHA-512 pin for ${key}`);
    const hash = bytes.toString("hex");
    if (pins.has(hash)) throw new Error(`Duplicate package digest for ${key}`);
    pins.set(hash, key.split("node_modules/").at(-1) + "@" + pkg.version);
  }
  const expected = pins.size;
  const invalid = [];
  if (directory) {
    // npm accepts arbitrary tarball names. Reject extra or duplicate bytes, including
    // packages excluded by the S4 build, even if all required bytes are present.
    const files = readdirSync(directory).filter((name) => !name.startsWith(".") && name.endsWith(".tgz")).sort();
    for (const name of files) {
      const hash = digest(join(directory, name), "sha512");
      if (!pins.delete(hash)) invalid.push(name);
    }
  } else {
    for (const [hash, name] of pins) {
      const file = join(cache, "_cacache", "content-v2", "sha512", hash.slice(0, 2), hash.slice(2, 4), hash.slice(4));
      const found = digest(file, "sha512");
      if (found === hash) pins.delete(hash);
      else if (found !== "missing") invalid.push(name);
    }
  }
  return {
    source: directory ? "build-context" : "npm-cache", expected, verified: expected - pins.size,
    missing: [...pins.values()].sort(), invalid, complete: pins.size === 0 && invalid.length === 0
  };
}

function preflight(options) {
  const cache = options["npm-cache"] ?? join(homedir(), ".npm");
  const dl = options["s4-downloads"];
  const file = read(S5, "Dockerfile");
  const recorder = /^FROM (sbl-s4-runner:([\d.]+)@sha256:[0-9a-f]{64})$/m.exec(file);
  const scanner = /^FROM (mcr\.microsoft\.com\/playwright:v([\d.]+)-noble@sha256:[0-9a-f]{64}) AS scanner$/m.exec(file);
  const base = /^BASE=(mcr\.microsoft\.com\/playwright@sha256:[0-9a-f]{64})$/m.exec(read(S4, "COMMANDS.md"));
  if (!recorder || !scanner || !base) throw new Error("Missing pinned image reference");
  const archive = json(S4, "node-runtime.json").assets.find((a) => a.platform === "linux-arm64");
  if (!/^node-v\d+\.\d+\.\d+-linux-arm64\.tar\.xz$/.test(archive?.archive) || !/^[0-9a-f]{64}$/.test(archive.archiveSha256)) {
    throw new Error("Invalid S4 Linux ARM64 Node archive pin");
  }
  const s4 = json(S4, `package-lock-${recorder[2]}.json`).packages;
  // The Linux ARM64 PTY is required by the S4 Dockerfile. Exclude Frida and
  // its optional graph and every other platform's native prebuild.
  const pty = "node_modules/@lydell/node-pty-linux-arm64";
  if (!s4[pty] || s4["node_modules/rea-agents"]?.version !== recorder[2] || !s4["node_modules/frida"]?.optional) {
    throw new Error("Unexpected S4 recorder or native dependencies");
  }
  const packages = Object.entries(s4).filter(([key, pkg]) => key && (!pkg.optional || key === pty));
  const s5 = Object.entries(json(S5, `steps/package-lock-${scanner[2]}.json`).packages).filter(([key]) => key);
  if (s5.length !== 6 || packages.length !== 150) throw new Error("Unexpected fixture package count. Review the pinned input set.");
  const inspect = localImages();
  const recorderImage = inspect(recorder[1]);
  const scannerImage = inspect(scanner[1]);
  const scannerPackages = tarballs(s5, cache, options["s5-tarballs"]);
  const s5AssetsVerified = [recorderImage, scannerImage].every((i) => i.status === "verified") && scannerPackages.complete;
  const report = {
    scope: "offline-fixture-only",
    dependencyNotice: "Historical recorder inputs have known advisories. See docs/supply-chain-assurance.md before reuse.",
    s5AssetsVerified, recorderImage, scannerImage, scannerPackages
  };
  if (recorderImage.status !== "verified" || dl) {
    const baseImage = inspect(base[1]);
    const found = dl ? digest(join(dl, "node", archive.archive), "sha256") : "not-supplied";
    const nodeArchive = {
      file: archive.archive, expectedSha256: archive.archiveSha256,
      status: found === archive.archiveSha256 ? "verified" : found.length === 64 ? "digest-mismatch" : found
    };
    const recorderPackages = tarballs(packages, cache, dl && join(dl, "npm"));
    const inputsVerified = baseImage.status === "verified" && nodeArchive.status === "verified" && recorderPackages.complete;
    report.s4Rebuild = { inputsVerified, baseImage, nodeArchive, recorderPackages };
  }
  return report;
}

try {
  const { values } = parseArgs({ options: {
    "npm-cache": { type: "string" }, "s4-downloads": { type: "string" }, "s5-tarballs": { type: "string" }, help: { type: "boolean" }
  } });
  if (values.help) console.log(usage);
  else {
    if (Object.values(values).includes("")) throw new Error("Empty directory argument");
    const report = preflight(values);
    console.log(JSON.stringify(report, null, 2));
    if (!report.s5AssetsVerified) process.exitCode = 1;
  }
} catch (error) {
  console.error(`Fixture preflight could not run. ${error.message}`);
  process.exitCode = 2;
}

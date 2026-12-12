// Run with node --test investigation/runner/s5/preflight.test.mjs.
// The child sees only a private cache, copied manifests and a local Docker stand-in.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

const here = import.meta.dirname;
const hash = (algorithm, bytes) => createHash(algorithm).update(bytes).digest();
function write(path, bytes) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
}
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "s5-preflight-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const s5 = join(root, "s5");
  const dl = join(root, "dl");
  const scn = join(root, "scn");
  const cache = join(root, ".npm", "_cacache", "content-v2", "sha512");
  mkdirSync(s5);
  copyFileSync(join(here, "preflight.mjs"), join(s5, "preflight.mjs"));
  const dockerfile = readFileSync(join(here, "Dockerfile"), "utf8");
  write(join(s5, "Dockerfile"), dockerfile);
  write(join(root, "s4/COMMANDS.md"), readFileSync(join(here, "../s4/COMMANDS.md")));
  const recorder = /FROM sbl-s4-runner:([\d.]+)@/.exec(dockerfile)[1];
  const scanner = /playwright:v([\d.]+)-noble@/.exec(dockerfile)[1];
  const archive = "node-v24.22.3-linux-arm64.tar.xz";
  const node = join(dl, "node", archive);
  write(node, "archive");
  const asset = { archive, platform: "linux-arm64", archiveSha256: hash("sha256", "archive").toString("hex") };
  write(join(root, "s4/node-runtime.json"), JSON.stringify({ assets: [asset] }));

  // Preserve the real lockfile graph while replacing every hash in the private
  // copies with the digest of a synthetic file. No downloaded code is needed.
  const pty = "@lydell/node-pty-linux-arm64";
  const cached = {};
  const tarballs = {};
  for (const path of [`../s4/package-lock-${recorder}.json`, `steps/package-lock-${scanner}.json`]) {
    const lock = JSON.parse(readFileSync(join(here, path), "utf8"));
    const isScanner = path.startsWith("steps/");
    for (const [key, pkg] of Object.entries(lock.packages)) {
      if (!key) continue;
      const name = key.slice("node_modules/".length);
      const bytes = path + key;
      const digest = hash("sha512", bytes);
      pkg.integrity = "sha512-" + digest.toString("base64");
      if (pkg.optional && name !== pty) continue;
      const tarball = join(isScanner ? scn : join(dl, "npm"), name.replaceAll("/", "-") + ".tgz");
      write(tarball, bytes);
      if (isScanner) {
        const hex = digest.toString("hex");
        cached[name] = join(cache, hex.slice(0, 2), hex.slice(2, 4), hex.slice(4));
        write(cached[name], bytes);
        tarballs[name] = tarball;
      } else if (name === pty) tarballs.pty = tarball;
    }
    write(join(s5, path), JSON.stringify(lock));
  }

  symlinkSync(process.execPath, join(root, "node"));
  writeFileSync(join(root, "docker"), `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const state = JSON.parse(fs.readFileSync("state.json"));
fs.appendFileSync("calls", JSON.stringify(args) + "\\n");
if (args[0] === "context") console.log(state.socket ?? "unix:///tmp/fixture.sock");
else if (args.slice(0, 4).join(" ") !== "--host unix:///tmp/fixture.sock image inspect") process.exit(64);
else if (state.missing && args.at(-1).startsWith("sbl-s4-runner:")) {
  console.error("No such image");
  process.exit(1);
} else console.log((state.digest ?? args.at(-1).split("@")[1]) + " " + (state.platform ?? "linux/arm64"));
`, { mode: 0o700 });

  function run(state, expectedExit, ...args) {
    write(join(root, "state.json"), JSON.stringify(state));
    write(join(root, "calls"), "");
    const result = spawnSync(process.execPath, [join(s5, "preflight.mjs"), ...args], {
      cwd: root, encoding: "utf8", env: { PATH: root, HOME: root, DOCKER_HOST: "tcp://remote.invalid" }
    });
    assert.equal(result.status, expectedExit, result.stderr || result.stdout);
    return result.stdout ? JSON.parse(result.stdout) : result.stderr;
  }
  return { run, root, node, dl, scn, cached, tarballs };
}

test("only the pinned Linux ARM64 images and exact scanner bytes satisfy the preflight", (t) => {
  const { run, cached } = fixture(t);
  const complete = run({}, 0);
  assert.equal(complete.s5AssetsVerified, true);
  assert.equal(complete.scope, "offline-fixture-only");
  assert.match(complete.dependencyNotice, /known advisories/);
  for (const state of [{ platform: "linux/amd64" }, { digest: "sha256:" + "0".repeat(64) }]) {
    assert.equal(run(state, 1).recorderImage.status, "digest-or-platform-mismatch");
  }
  write(cached.playwright, "corrupt");
  const bad = run({}, 1).scannerPackages;
  assert.equal(bad.verified, 5);
  assert.match(bad.invalid[0], /^playwright@/);
});

test("an explicit scanner context never falls back to cached bytes or follows links", (t) => {
  const { run, scn, cached, tarballs } = fixture(t);
  const scan = (exit) => run({}, exit, "--s5-tarballs", scn).scannerPackages;
  assert.equal(scan(0).verified, 6);
  renameSync(tarballs.undici, join(scn, ".hidden.tgz"));
  assert.equal(scan(1).verified, 5);
  symlinkSync(cached.undici, tarballs.undici);
  assert.deepEqual(scan(1).invalid, ["undici.tgz"]);
});

test("even complete S4 inputs cannot substitute for the pinned recorder image", (t) => {
  const { run, dl, node, tarballs } = fixture(t);
  const missing = run({ missing: true }, 1);
  assert.equal(missing.s4Rebuild.nodeArchive.status, "not-supplied");
  assert.equal(missing.s4Rebuild.recorderPackages.missing.length, 150);
  const inspect = () => run({ missing: true }, 1, "--s4-downloads", dl).s4Rebuild;
  assert.equal(inspect().inputsVerified, true);
  write(node, "changed");
  assert.equal(inspect().nodeArchive.status, "digest-mismatch");
  write(node, "archive");
  write(tarballs.pty, "changed");
  const bad = inspect();
  assert.equal(bad.inputsVerified, false);
  assert.match(bad.recorderPackages.missing[0], /^@lydell\/node-pty-linux-arm64@/);
});

test("an extra tarball invalidates the recorder context even with all required packages", (t) => {
  const { run, dl } = fixture(t);
  write(join(dl, "npm", "unapproved.tgz"), "unapproved");
  const { recorderPackages, inputsVerified } = run({ missing: true }, 1, "--s4-downloads", dl).s4Rebuild;
  assert.equal(recorderPackages.verified, 150);
  assert.deepEqual(recorderPackages.invalid, ["unapproved.tgz"]);
  assert.equal(inputsVerified, false);
});

test("a nonlocal Docker context stops image inspection", (t) => {
  const { run, root } = fixture(t);
  assert.equal(run({ socket: "tcp://remote.invalid" }, 1).recorderImage.status, "local-context-unavailable");
  const calls = readFileSync(join(root, "calls"), "utf8").trim().split("\n");
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(calls[0]).slice(0, 3), ["context", "inspect", "desktop-linux"]);
});

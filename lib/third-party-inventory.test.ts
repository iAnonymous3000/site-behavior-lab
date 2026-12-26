import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

const SCRIPT = path.join(process.cwd(), "scripts", "third-party-inventory.mjs");
const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);
const SHA_C = "c".repeat(64);

test("the ws override follows the direct dependency and the lockfile resolves one copy", () => {
  const manifest = JSON.parse(readFileSync("package.json", "utf8"));
  // A second literal pin breaks npm install when an updater changes the direct dependency.
  assert.equal(manifest.overrides.ws, "$ws");
  const { packages } = JSON.parse(readFileSync("package-lock.json", "utf8"));
  assert.equal(packages[""].devDependencies.ws, manifest.devDependencies.ws);
  const providers = Object.keys(packages).filter(name => /(?:^|\/)node_modules\/ws$/.test(name));
  assert.deepEqual(providers, ["node_modules/ws"]);
  assert.equal(packages["node_modules/ws"].dev, true);
});

function fixtureRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), "sbl-third-party-inventory-"));
  mkdirSync(path.join(root, "tools", "adblock-wasm"), { recursive: true });
  mkdirSync(path.join(root, "tools", "trust-kernel", "kernel"), { recursive: true });
  mkdirSync(path.join(root, "tools", "trust-kernel", "wasm"), { recursive: true });
  mkdirSync(path.join(root, "lib", "adblock-wasm"), { recursive: true });
  mkdirSync(path.join(root, "scripts"), { recursive: true });
  mkdirSync(path.join(root, "investigation", "runner", "s4"), { recursive: true });
  for (const file of ["package-lock-6.8.0.json", "node-runtime.json"]) {
    const relative = path.join("investigation", "runner", "s4", file);
    writeFileSync(path.join(root, relative), readFileSync(path.join(process.cwd(), relative), "utf8"), "utf8");
  }
  // The site's typefaces: the manifest, and every file it names, copied as committed.
  const fontManifest = path.join("scripts", "design-fonts-provenance.json");
  writeFileSync(path.join(root, fontManifest), readFileSync(path.join(process.cwd(), fontManifest)));
  for (const file of JSON.parse(readFileSync(path.join(process.cwd(), fontManifest), "utf8")).files as { path: string; licenseFile: string }[]) {
    for (const relative of [file.path, file.licenseFile]) {
      mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
      writeFileSync(path.join(root, relative), readFileSync(path.join(process.cwd(), relative)));
    }
  }

  writeFileSync(
    path.join(root, "package-lock.json"),
    `${JSON.stringify(
      {
        name: "fixture",
        version: "1.0.0",
        lockfileVersion: 3,
        requires: true,
        packages: {
          "": { name: "fixture", version: "1.0.0", license: "AGPL-3.0-or-later" },
          "node_modules/zeta-alias": {
            name: "zeta",
            version: "2.0.0",
            resolved: "https://registry.npmjs.org/zeta/-/zeta-2.0.0.tgz",
            integrity: "sha512-fixture",
            dev: true,
            license: "MIT"
          },
          "node_modules/parent/node_modules/@scope/alpha": {
            version: "1.2.3",
            resolved: "https://registry.npmjs.org/@scope/alpha/-/alpha-1.2.3.tgz",
            integrity: "sha512-fixture-two",
            optional: true
          }
        }
      },
      null,
      2
    )}\n`,
    "utf8"
  );
  writeFileSync(
    path.join(root, "tools", "adblock-wasm", "Cargo.toml"),
    `[package]\nname = "fixture-wasm"\nversion = "0.1.0"\nlicense = "MPL-2.0"\n`,
    "utf8"
  );
  writeFileSync(
    path.join(root, "tools", "adblock-wasm", "Cargo.lock"),
    `# generated\nversion = 4\n\n[[package]]\nname = "zeta-crate"\nversion = "2.0.0"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\nchecksum = "${SHA_B}"\n\n[[package]]\nname = "fixture-wasm"\nversion = "0.1.0"\n\n[[package]]\nname = "alpha-crate"\nversion = "1.0.0"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\nchecksum = "${SHA_A}"\n`,
    "utf8"
  );
  writeFileSync(
    path.join(root, "tools", "trust-kernel", "Cargo.toml"),
    `[workspace]\nresolver = "2"\nmembers = ["kernel", "wasm"]\n`,
    "utf8"
  );
  writeFileSync(
    path.join(root, "tools", "trust-kernel", "kernel", "Cargo.toml"),
    `[package]\nname = "fixture-trust-kernel"\nversion = "0.0.0"\nlicense = "AGPL-3.0-or-later"\n`,
    "utf8"
  );
  writeFileSync(
    path.join(root, "tools", "trust-kernel", "wasm", "Cargo.toml"),
    `[package]\nname = "fixture-trust-kernel-wasm"\nversion = "0.0.0"\nlicense = "AGPL-3.0-or-later"\n`,
    "utf8"
  );
  writeFileSync(
    path.join(root, "tools", "trust-kernel", "Cargo.lock"),
    `# generated\nversion = 4\n\n[[package]]\nname = "alpha-crate"\nversion = "1.0.0"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\nchecksum = "${SHA_A}"\n\n[[package]]\nname = "fixture-trust-kernel"\nversion = "0.0.0"\n\n[[package]]\nname = "fixture-trust-kernel-wasm"\nversion = "0.0.0"\n\n[[package]]\nname = "kernel-only-crate"\nversion = "3.0.0"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\nchecksum = "${SHA_C}"\n`,
    "utf8"
  );
  writeFileSync(
    path.join(root, "lib", "adblock-wasm", "brave-default-filters.meta.json"),
    `${JSON.stringify(
      {
        fetchedAt: "2035-01-01T00:00:00.000Z",
        catalog: `https://raw.githubusercontent.com/brave/adblock-resources/${"d".repeat(40)}/filter_lists/list_catalog.json`,
        catalogCommit: "d".repeat(40),
        catalogSha256: SHA_C,
        sourceCount: 2,
        sources: [
          { url: "https://example.invalid/z-list.txt", bytes: 12, sha256: SHA_B },
          { url: "https://example.invalid/a-list.txt", bytes: 7, sha256: SHA_A }
        ],
        manifestDigest: SHA_A,
        rulesDigest: SHA_B,
        rawBytes: 20,
        gzipBytes: 10
      },
      null,
      2
    )}\n`,
    "utf8"
  );
  writeFileSync(
    path.join(root, "scripts", "github-cli-build-tool-manifest.json"),
    readFileSync(
      path.join(
        process.cwd(),
        "scripts",
        "github-cli-build-tool-manifest.json"
      ),
      "utf8"
    ),
    "utf8"
  );
  return root;
}

function run(root: string, ...args: string[]) {
  return spawnSync(process.execPath, [SCRIPT, "--root", root, ...args], {
    encoding: "utf8"
  });
}

test("third-party inventory generation is deterministic and evidence-conservative", (context) => {
  const root = fixtureRoot();
  context.after(() => rmSync(root, { recursive: true, force: true }));

  const generated = run(root);
  assert.equal(generated.status, 0, generated.stderr);
  const outputPath = path.join(root, "THIRD_PARTY_INVENTORY.json");
  const firstBytes = readFileSync(outputPath, "utf8");
  const first = JSON.parse(firstBytes);

  assert.equal(first.schemaVersion, 1);
  assert.equal(first.legalReviewRequired, true);
  assert.match(first.notice, /not legal advice/);
  assert.match(first.notice, /UNKNOWN/);
  assert.equal(firstBytes.includes("2035-01-01"), false, "source timestamps must not enter the artifact");

  assert.deepEqual(
    first.npm.map((entry: { name: string }) => entry.name),
    ["@scope/alpha", "zeta"]
  );
  assert.equal(first.npm[1].lockPath, "node_modules/zeta-alias");
  assert.deepEqual(
    {
      license: first.npm[0].license,
      licenseStatus: first.npm[0].licenseStatus,
      licenseEvidence: first.npm[0].licenseEvidence
    },
    {
      license: "UNKNOWN",
      licenseStatus: "unknown-not-recorded-in-package-lock",
      licenseEvidence: null
    }
  );
  assert.equal(first.npm[1].license, "MIT");
  assert.equal(first.npm[1].licenseEvidence, "package-lock.json");

  assert.deepEqual(
    first.cargo.map((entry: { name: string }) => entry.name),
    [
      "alpha-crate",
      "fixture-trust-kernel",
      "fixture-trust-kernel-wasm",
      "fixture-wasm",
      "kernel-only-crate",
      "zeta-crate"
    ]
  );
  assert.equal(first.cargo[0].license, "UNKNOWN");
  assert.equal(first.cargo[0].checksum, SHA_A);
  assert.deepEqual(first.cargo[0].lockfiles, [
    "tools/adblock-wasm/Cargo.lock",
    "tools/trust-kernel/Cargo.lock"
  ]);
  assert.equal(first.cargo[1].kind, "workspace");
  assert.equal(first.cargo[1].license, "AGPL-3.0-or-later");
  assert.equal(first.cargo[1].licenseEvidence, "tools/trust-kernel/kernel/Cargo.toml");
  assert.equal(first.cargo[2].kind, "workspace");
  assert.equal(first.cargo[2].licenseEvidence, "tools/trust-kernel/wasm/Cargo.toml");
  assert.equal(first.cargo[3].kind, "workspace");
  assert.equal(first.cargo[3].license, "MPL-2.0");
  assert.equal(first.cargo[3].licenseEvidence, "tools/adblock-wasm/Cargo.toml");
  assert.deepEqual(first.cargo[4].lockfiles, ["tools/trust-kernel/Cargo.lock"]);
  assert.deepEqual(first.summary.cargo, {
    total: 3,
    declared: 0,
    unknown: 3,
    workspacePackages: 3
  });

  assert.deepEqual(
    first.filterLists.sources.map((entry: { sourceIndex: number; url: string }) => [entry.sourceIndex, entry.url]),
    [
      [0, "https://example.invalid/z-list.txt"],
      [1, "https://example.invalid/a-list.txt"]
    ],
    "filter ordering is provenance and must be preserved"
  );
  assert.equal(first.filterLists.sources[0].license, "UNKNOWN");
  assert.deepEqual(first.filterLists.catalog, {
    url: `https://raw.githubusercontent.com/brave/adblock-resources/${"d".repeat(40)}/filter_lists/list_catalog.json`,
    commit: "d".repeat(40),
    sha256: SHA_C
  });
  assert.deepEqual(first.summary.downloadedTools, {
    total: 1,
    declared: 1,
    unknown: 0
  });
  assert.deepEqual(first.downloadedTools, [
    {
      id: "github-cli",
      name: "GitHub CLI",
      version: "2.107.0",
      sourceUrl: "https://github.com/cli/cli/releases/tag/v2.107.0",
      checksumManifest: {
        url: "https://github.com/cli/cli/releases/download/v2.107.0/gh_2.107.0_checksums.txt",
        sha256: "2c8e0db538feb4f30477e1b160738de183f792a881cc646f07f2de64d1d244e7"
      },
      license: "MIT",
      licenseStatus: "declared-in-tagged-upstream-license",
      licenseEvidence: "https://github.com/cli/cli/blob/v2.107.0/LICENSE",
      usage: "build-only",
      runtime: false,
      redistributed: false,
      assets: [
        {
          platform: "linux-x64",
          archive: "gh_2.107.0_linux_amd64.tar.gz",
          directory: "gh_2.107.0_linux_amd64",
          format: "tar.gz",
          url: "https://github.com/cli/cli/releases/download/v2.107.0/gh_2.107.0_linux_amd64.tar.gz",
          archiveSha256: "3ff57ee1d323cf8ccb836f8fa4e59b9490aec0ebf596478e90f2ddd796bbb270",
          binarySha256: "65e098a13a11574c11336202c5fb2bf7dea32988af63786a9f70ce9e12ac7514"
        },
        {
          platform: "linux-arm64",
          archive: "gh_2.107.0_linux_arm64.tar.gz",
          directory: "gh_2.107.0_linux_arm64",
          format: "tar.gz",
          url: "https://github.com/cli/cli/releases/download/v2.107.0/gh_2.107.0_linux_arm64.tar.gz",
          archiveSha256: "2aa49071b5cc4665ae6f3af7d513f874fa9a648daf0aa4107f0630444ffbca1f",
          binarySha256: "5570224fa0dd3c12f2a4cd32118d5321674f4418c618c2438881a1154bf7bcb4"
        },
        {
          platform: "darwin-x64",
          archive: "gh_2.107.0_macOS_amd64.zip",
          directory: "gh_2.107.0_macOS_amd64",
          format: "zip",
          url: "https://github.com/cli/cli/releases/download/v2.107.0/gh_2.107.0_macOS_amd64.zip",
          archiveSha256: "fdaeb8bc75e2af94ef5beb57723c9d7521e546070479dffa370f98de95f006be",
          binarySha256: "bd80dc6703b82b40cf17cde660afbb9d2179c285ea95adf2a5333a5c04ce645a"
        },
        {
          platform: "darwin-arm64",
          archive: "gh_2.107.0_macOS_arm64.zip",
          directory: "gh_2.107.0_macOS_arm64",
          format: "zip",
          url: "https://github.com/cli/cli/releases/download/v2.107.0/gh_2.107.0_macOS_arm64.zip",
          archiveSha256: "91e143fc21df77ec3130b7e68711f71075dd6aae330296f25fc8819a2f574fbe",
          binarySha256: "9a2e84a10b145de385dd4aa8a5a70ee05cf0c960a9cdc6b392eed4017b047d4f"
        }
      ]
    }
  ]);

  const regenerated = run(root);
  assert.equal(regenerated.status, 0, regenerated.stderr);
  assert.equal(readFileSync(outputPath, "utf8"), firstBytes, "repeat generation must be byte-identical");

  const checked = run(root, "--check");
  assert.equal(checked.status, 0, checked.stderr);
  assert.match(checked.stdout, /inventory verified/);
});

test("check mode detects tampering without rewriting the generated artifact", (context) => {
  const root = fixtureRoot();
  context.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(run(root).status, 0);

  const outputPath = path.join(root, "THIRD_PARTY_INVENTORY.json");
  writeFileSync(outputPath, "{}\n", "utf8");
  const checked = run(root, "--check");

  assert.equal(checked.status, 1);
  assert.match(checked.stderr, /is stale/);
  assert.equal(readFileSync(outputPath, "utf8"), "{}\n");
});

test("generation fails closed when filter provenance is internally inconsistent", (context) => {
  const root = fixtureRoot();
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const metadataPath = path.join(root, "lib", "adblock-wasm", "brave-default-filters.meta.json");
  const metadata = JSON.parse(readFileSync(metadataPath, "utf8"));
  metadata.sourceCount = 1;
  writeFileSync(metadataPath, `${JSON.stringify(metadata, null, 2)}\n`, "utf8");

  const generated = run(root);
  assert.equal(generated.status, 1);
  assert.match(generated.stderr, /sourceCount must match sources\.length/);
  assert.equal(generated.stdout, "");
});

test("generation fails closed when a downloaded-tool byte pin is malformed", (context) => {
  const root = fixtureRoot();
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const manifestPath = path.join(
    root,
    "scripts",
    "github-cli-build-tool-manifest.json"
  );
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.assets[3].binarySha256 = "not-a-digest";
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

  const generated = run(root);
  assert.equal(generated.status, 1);
  assert.match(generated.stderr, /binarySha256 must be a lowercase SHA-256 digest/);
  assert.equal(generated.stdout, "");
});

test("one manifest drives the inventory and all GitHub CLI verifier byte pins", () => {
  const inventory = JSON.parse(
    readFileSync(path.join(process.cwd(), "THIRD_PARTY_INVENTORY.json"), "utf8")
  );
  const manifest = JSON.parse(
    readFileSync(
      path.join(
        process.cwd(),
        "scripts",
        "github-cli-build-tool-manifest.json"
      ),
      "utf8"
    )
  );
  const verifierSource = readFileSync(
    path.join(process.cwd(), "scripts", "ensure-gh-attestation-verifier.mjs"),
    "utf8"
  );
  const githubCli = inventory.downloadedTools.find(
    (tool: { id: string }) => tool.id === "github-cli"
  );

  assert.equal(githubCli.version, "2.107.0");
  assert.equal(githubCli.usage, "build-only");
  assert.equal(githubCli.runtime, false);
  assert.equal(githubCli.redistributed, false);
  const manifestTool = structuredClone(manifest);
  delete manifestTool.schemaVersion;
  delete manifestTool.artifactKind;
  assert.deepEqual(githubCli, manifestTool);
  assert.match(verifierSource, /github-cli-build-tool-manifest\.json/);
  assert.match(verifierSource, /parseGithubCliBuildToolManifest/);
  assert.match(verifierSource, /asset\.archiveSha256/);
  assert.match(verifierSource, /asset\.binarySha256/);
  assert.deepEqual(
    githubCli.assets.map((asset: { platform: string }) => asset.platform),
    ["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64"]
  );
  for (const asset of githubCli.assets) {
    assert.match(asset.archiveSha256, /^[a-f0-9]{64}$/);
    assert.match(asset.binarySha256, /^[a-f0-9]{64}$/);
  }
});

test("the deployed Container Worker dependency participates in runtime license review", () => {
  const worker = readFileSync(path.join(process.cwd(), "cloudflare/container-worker.ts"), "utf8");
  assert.match(worker, /from "@cloudflare\/containers"/);
  const inventory = JSON.parse(readFileSync(path.join(process.cwd(), "THIRD_PARTY_INVENTORY.json"), "utf8"));
  const item = inventory.npm.find((entry: { name: string }) => entry.name === "@cloudflare/containers");
  assert.ok(item, "deployed Containers SDK must be inventoried");
  assert.equal(item.developmentOnly, false, "a Worker runtime import cannot bypass runtime review as build tooling");
});

test("the investigation runner's packages and second Node are inventoried apart from the scanner's", (context) => {
  const root = fixtureRoot();
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const generated = run(root);
  assert.equal(generated.status, 0, generated.stderr);
  const inventory = JSON.parse(readFileSync(path.join(root, "THIRD_PARTY_INVENTORY.json"), "utf8"));
  const byName = (name: string) => inventory.runnerNpm.filter((entry: { name: string }) => entry.name === name);
  const [openpgp] = byName("openpgp");
  assert.deepEqual([openpgp.license, openpgp.licenseMeaning, openpgp.runnerInstall, openpgp.developmentOnly], ["LGPL-3.0+", "LGPL-3.0 or later", "required", false]);
  assert.equal(byName("rea-agents")[0].runnerInstall, "required");
  assert.equal(byName("frida")[0].runnerInstall, "optional-not-installed");
  assert.equal(byName("@lydell/node-pty-linux-arm64")[0].runnerInstall, "linux-prebuild");
  assert.equal(byName("@lydell/node-pty-darwin-arm64")[0].runnerInstall, "optional-not-installed");
  assert.ok(inventory.runnerNpm.every((entry: { developmentOnly: boolean }) => entry.developmentOnly === false));
  // Installed on at least one Linux architecture: the 149 required entries and both Linux prebuilds (one per image).
  assert.equal(inventory.summary.runnerNpm.installed, 151);
  const [node] = inventory.runnerTools;
  assert.deepEqual([node.version, node.runtime, node.checksumManifest.signature.signerFingerprint], ["24.22.3", true, "5BE8A3F6C8A5C01D106C0AD820B1A390B168D356"]);
  // The scanner's own sections do not change: the second Node is not one of its downloaded tools.
  assert.deepEqual(inventory.downloadedTools.map((tool: { id: string }) => tool.id), ["github-cli"]);
});

test("a runner Node manifest that drops its signer or pins an archive outside its source is refused", (context) => {
  const manifestPath = path.join("investigation", "runner", "s4", "node-runtime.json");
  for (const [name, edit] of [
    ["no signer", (manifest: { checksumManifest: { signature: { signerFingerprint?: string } } }) => { delete manifest.checksumManifest.signature.signerFingerprint; }],
    ["an archive elsewhere", (manifest: { assets: { url: string }[] }) => { manifest.assets[0].url = "https://example.invalid/node.tar.xz"; }]
  ] as const) {
    const root = fixtureRoot();
    context.after(() => rmSync(root, { recursive: true, force: true }));
    const manifest = JSON.parse(readFileSync(path.join(root, manifestPath), "utf8"));
    (edit as (value: unknown) => void)(manifest);
    writeFileSync(path.join(root, manifestPath), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    const result = run(root);
    assert.notEqual(result.status, 0, name);
    assert.match(result.stderr, /node-runtime\.json/, name);
  }
});

test("the site's typefaces are inventoried from their manifest, with digests measured from the files", (context) => {
  const root = fixtureRoot();
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const generated = run(root);
  assert.equal(generated.status, 0, generated.stderr);
  const inventory = JSON.parse(readFileSync(path.join(root, "THIRD_PARTY_INVENTORY.json"), "utf8"));
  const files = inventory.designFonts.files as {
    path: string; bytes: number; sha256: string; served: boolean; usage: string; weight: number | null;
    sourceUrl: string; sourceFile: string; sourceVersion: string; sourceSha256: string;
    license: string; licenseStatus: string; licenseEvidence: { path: string; sha256: string };
  }[];
  // The five served files and the four card files, each measured from its bytes.
  assert.deepEqual(files.filter((file) => file.served).map((file) => file.path), [
    "public/fonts/stix-two-text/STIXTwoText-wght.latin.woff2",
    "public/fonts/stix-two-text/STIXTwoText-Italic-wght.latin.woff2",
    "public/fonts/atkinson-hyperlegible-next/AtkinsonHyperlegibleNext-wght.latin.woff2",
    "public/fonts/atkinson-hyperlegible-next/AtkinsonHyperlegibleNext-Italic-wght.latin.woff2",
    "public/fonts/atkinson-hyperlegible-mono/AtkinsonHyperlegibleMono-wght.latin.woff2"
  ]);
  assert.deepEqual(files.filter((file) => !file.served).map((file) => [file.path, file.weight]), [
    ["lib/og-fonts/STIXTwoText-500.latin.ttf", 500],
    ["lib/og-fonts/STIXTwoText-600.latin.ttf", 600],
    ["lib/og-fonts/AtkinsonHyperlegibleNext-400.latin.ttf", 400],
    ["lib/og-fonts/AtkinsonHyperlegibleNext-600.latin.ttf", 600]
  ]);
  const sha = (relative: string) => createHash("sha256").update(readFileSync(path.join(process.cwd(), relative))).digest("hex");
  for (const file of files) {
    assert.equal(file.sha256, sha(file.path), file.path);
    assert.equal(file.bytes, readFileSync(path.join(process.cwd(), file.path)).length, file.path);
    assert.equal(file.licenseEvidence.sha256, sha(file.licenseEvidence.path), file.path);
    assert.deepEqual([file.license, file.licenseStatus], ["OFL-1.1", "declared-in-committed-license-file"], file.path);
    assert.match(file.sourceSha256, /^[a-f0-9]{64}$/, file.path);
    assert.match(file.sourceVersion, /^Version \d/, file.path);
  }
  const stix = files.find((file) => file.path === "lib/og-fonts/STIXTwoText-500.latin.ttf")!;
  assert.deepEqual([stix.sourceUrl, stix.sourceFile, stix.sourceVersion, stix.sourceSha256], [
    "https://github.com/stipub/stixfonts", "STIXTwoText.ttf", "Version 2.13 b171", "7962b8b7811e6a896c9a91a0bccbb5241047770eb24d4997c5cb5fe21d5c0df2"
  ]);
  assert.deepEqual(inventory.summary.designFonts, { total: 9, declared: 9, unknown: 0, served: 5 });

  // The committed inventory is the same section, over every font file the repository holds.
  const committed = JSON.parse(readFileSync(path.join(process.cwd(), "THIRD_PARTY_INVENTORY.json"), "utf8"));
  assert.deepEqual(committed.designFonts, inventory.designFonts);
  const onDisk = ["public/fonts", "lib/og-fonts"].flatMap((directory) =>
    (readdirSync(path.join(process.cwd(), directory), { recursive: true }) as string[])
      .filter((name) => /\.(?:woff2?|ttf|otf)$/.test(name))
      .map((name) => `${directory}/${name.split(path.sep).join("/")}`)
  ).sort();
  assert.deepEqual(onDisk, files.map((file) => file.path).sort());
});

test("a font file the manifest does not name, a named file that is missing, or a license file without the OFL text is caught", (context) => {
  const cases: [string, (root: string) => void, RegExp | null][] = [
    ["an unnamed font file", (root) => writeFileSync(path.join(root, "lib", "og-fonts", "Extra-400.ttf"), "x"), /does not name lib\/og-fonts\/Extra-400\.ttf/],
    ["a missing font file", (root) => rmSync(path.join(root, "public", "fonts", "stix-two-text", "STIXTwoText-wght.latin.woff2")), /STIXTwoText-wght\.latin\.woff2 does not exist/],
    ["a malformed source digest", (root) => {
      const file = path.join(root, "scripts", "design-fonts-provenance.json");
      const manifest = JSON.parse(readFileSync(file, "utf8"));
      manifest.files[0].sourceSha256 = "not-a-digest";
      writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
    }, /sourceSha256 must be a lowercase SHA-256 digest/],
    ["a license file without the OFL text", (root) => writeFileSync(path.join(root, "lib", "og-fonts", "STIXTwoText-OFL.txt"), "All rights reserved.\n"), null]
  ];
  for (const [name, edit, refusal] of cases) {
    const root = fixtureRoot();
    context.after(() => rmSync(root, { recursive: true, force: true }));
    edit(root);
    const result = run(root);
    if (refusal) {
      assert.notEqual(result.status, 0, name);
      assert.match(result.stderr, refusal, name);
      continue;
    }
    // A license the file does not state is recorded as unknown, never as declared.
    assert.equal(result.status, 0, result.stderr);
    const inventory = JSON.parse(readFileSync(path.join(root, "THIRD_PARTY_INVENTORY.json"), "utf8"));
    const stix = inventory.designFonts.files.filter((file: { licenseEvidence: { path: string } }) => file.licenseEvidence.path === "lib/og-fonts/STIXTwoText-OFL.txt");
    assert.equal(stix.length, 2, name);
    for (const file of stix) assert.deepEqual([file.license, file.licenseStatus], ["UNKNOWN", "unknown-license-file-does-not-state-the-declared-license"], name);
    assert.equal(inventory.summary.designFonts.unknown, 2, name);
  }
});

test("shipped trust-kernel crates are inventoried and checksum or workspace-member drift fails closed", (context) => {
  const committed = JSON.parse(readFileSync(path.join(process.cwd(), "THIRD_PARTY_INVENTORY.json"), "utf8"));
  const vstd = committed.cargo.find((entry: { name: string }) => entry.name === "vstd");
  assert.ok(vstd, "vstd from tools/trust-kernel/Cargo.lock must be inventoried");
  assert.deepEqual(vstd.lockfiles, ["tools/trust-kernel/Cargo.lock"]);
  const synstructure = committed.cargo.filter((entry: { name: string }) => entry.name === "synstructure");
  assert.equal(synstructure.length, 1, "shared Cargo crates must be deduplicated across lockfiles");
  assert.deepEqual(synstructure[0].lockfiles, [
    "tools/adblock-wasm/Cargo.lock",
    "tools/trust-kernel/Cargo.lock"
  ]);

  const conflictRoot = fixtureRoot();
  context.after(() => rmSync(conflictRoot, { recursive: true, force: true }));
  const lockPath = path.join(conflictRoot, "tools", "trust-kernel", "Cargo.lock");
  writeFileSync(lockPath, readFileSync(lockPath, "utf8").replace(SHA_A, SHA_B), "utf8");
  const conflict = run(conflictRoot);
  assert.notEqual(conflict.status, 0);
  assert.match(conflict.stderr, /conflicting checksums/);

  const memberRoot = fixtureRoot();
  context.after(() => rmSync(memberRoot, { recursive: true, force: true }));
  writeFileSync(
    path.join(memberRoot, "tools", "trust-kernel", "Cargo.toml"),
    `[workspace]\nresolver = "2"\nmembers = ["kernel", "wasm", "extra"]\n`,
    "utf8"
  );
  const badMembers = run(memberRoot);
  assert.notEqual(badMembers.status, 0);
  assert.match(badMembers.stderr, /must match inventoried members/);
});

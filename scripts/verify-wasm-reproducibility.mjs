#!/usr/bin/env node
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
export const CONTRACT_PATH = "tools/adblock-wasm/reproducibility-contract.json";

// build-pins.json is what scripts/adblock-wasm-build.mjs rebuilds the
// outputs from. It binds the toolchain, path remapping and crate metadata.
const INPUT_PATHS = [
  "tools/adblock-wasm/Cargo.toml",
  "tools/adblock-wasm/Cargo.lock",
  "tools/adblock-wasm/src/lib.rs",
  "tools/adblock-wasm/build-pins.json"
];
const OUTPUT_PATHS = [
  "lib/adblock-wasm/sbl_adblock_wasm.js",
  "lib/adblock-wasm/sbl_adblock_wasm.d.ts",
  "lib/adblock-wasm/sbl_adblock_wasm_bg.wasm",
  "lib/adblock-wasm/sbl_adblock_wasm_bg.wasm.d.ts"
];
const RUSTC_COMMIT = "31fca3adb283cc9dfd56b49cdee9a96eb9c96ffd";
const WASM_BINDGEN_VERSION = "0.2.130";
// Check the producers section independently of the pinned CLI build lock.
// A regenerated digest alone would accept a binary built with another walrus.
const WALRUS_VERSION = "0.27.3";
// The WASM has no wasm-opt marker. The build checks the pinned binary.
const WASM_OPT_VERSION = "117";

function fileRecord(root, relativePath) {
  const absolutePath = path.join(root, relativePath);
  const stat = lstatSync(absolutePath);
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error(`WASM reproducibility input must be a regular non-symlink file: ${relativePath}`);
  }
  const bytes = readFileSync(absolutePath);
  return {
    path: relativePath,
    bytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex")
  };
}

// wasm-bindgen 0.2.129 stopped embedding its own crate source path: its
// externref slab uses try_borrow_mut so no #[track_caller] location survives
// an optimized build. The `producers` custom section still names the
// wasm-bindgen CLI that processed the binary, which is what
// requiredBuild.wasmBindgenCli declares, so that entry is the marker.
export function producersProcessedBy(wasm) {
  const processedBy = new Map();
  if (!wasm.subarray(0, 4).equals(Buffer.from("\0asm", "latin1"))) return processedBy;
  let offset = 8;
  const uleb = () => {
    let value = 0;
    let shift = 0;
    let byte;
    do {
      byte = wasm[offset++] ?? 0;
      value += (byte & 0x7f) * 2 ** shift;
      shift += 7;
    } while (byte & 0x80);
    return value;
  };
  const name = () => {
    const length = uleb();
    const value = wasm.subarray(offset, offset + length).toString("utf8");
    offset += length;
    return value;
  };
  while (offset < wasm.length) {
    const id = wasm[offset++];
    const size = uleb();
    const end = offset + size;
    if (end > wasm.length) break;
    if (id === 0 && name() === "producers") {
      const fieldCount = uleb();
      for (let field = 0; field < fieldCount; field += 1) {
        const fieldName = name();
        const valueCount = uleb();
        for (let value = 0; value < valueCount; value += 1) {
          const toolName = name();
          const toolVersion = name();
          if (fieldName === "processed-by") processedBy.set(toolName, toolVersion);
        }
      }
    }
    offset = end;
  }
  return processedBy;
}

export function buildObservedWasmContract(root = ROOT) {
  const wasm = readFileSync(path.join(root, "lib/adblock-wasm/sbl_adblock_wasm_bg.wasm"));
  const wasmText = wasm.toString("latin1");
  const processedBy = producersProcessedBy(wasm);
  return {
    schemaVersion: 1,
    status: "blocked",
    claim: "integrity-only-not-reproducible-build",
    requiredBuild: {
      cargoLocked: true,
      target: "wasm32-unknown-unknown",
      wasmBindgenTarget: "nodejs",
      profile: "release",
      rustc: "1.96.1",
      rustcCommit: RUSTC_COMMIT,
      cargo: "1.96.1",
      wasmBindgenCli: WASM_BINDGEN_VERSION,
      walrus: WALRUS_VERSION,
      wasmOpt: WASM_OPT_VERSION,
      pathRemapping: "/sbl/cargo-home"
    },
    // Clean builds are checked separately. The release gate remains integrity-only.
    blockers: [
      "the-rebuild-workflow-is-not-a-required-check",
      "the-approved-disclosure-in-release-readiness-is-integrity-only"
    ],
    activationCriteria: [
      "pin-and-install-the-declared-rustc-cargo-wasm-bindgen-cli-and-wasm-opt-versions-from-reviewed-sources",
      "rebuild-with-a-fixed-remapped-source-prefix-and-cargo-locked",
      "prove-two-clean-builds-and-all-four-vendored-output-files-are-byte-identical",
      "replace-this-blocked-contract-with-reviewed-build-provenance-and-enforce-the-rebuild-in-ci"
    ],
    observedBinaryMarkers: {
      rustcCommit: wasm.includes(Buffer.from(`/rustc/${RUSTC_COMMIT}/`, "utf8")),
      wasmBindgenProducerVersion: processedBy.get("wasm-bindgen") === WASM_BINDGEN_VERSION,
      walrusProducerVersion: processedBy.get("walrus") === WALRUS_VERSION,
      remappedCargoRegistryPath: wasmText.includes("/sbl/cargo-home/registry/"),
      hostCargoRegistryPath: /\/(?:Users|home)\/[^/\0]+\/\.cargo\/registry\//.test(wasmText)
    },
    inputs: INPUT_PATHS.map((entry) => fileRecord(root, entry)),
    outputs: OUTPUT_PATHS.map((entry) => fileRecord(root, entry))
  };
}

export function assertWasmContractMatches(contract, observed) {
  assert.equal(contract?.schemaVersion, 1, "WASM reproducibility contract schema must be 1");
  assert.equal(
    contract?.status,
    "blocked",
    "WASM contract must stay explicitly blocked until a clean byte-rebuild gate replaces it"
  );
  assert.equal(contract?.claim, "integrity-only-not-reproducible-build");
  try {
    assert.deepEqual(contract, observed);
  } catch (error) {
    throw new Error(
      "WASM source, vendored output, or blocked provenance policy drifted; review the change and regenerate the deterministic contract",
      { cause: error }
    );
  }
}

export function verifyWasmContract(root = ROOT) {
  const contract = JSON.parse(readFileSync(path.join(root, CONTRACT_PATH), "utf8"));
  const observed = buildObservedWasmContract(root);
  assertWasmContractMatches(contract, observed);
  assert.equal(observed.observedBinaryMarkers.rustcCommit, true, "vendored WASM lost its recorded rustc marker");
  assert.equal(
    observed.observedBinaryMarkers.wasmBindgenProducerVersion,
    true,
    "vendored WASM's producers section does not name the locked wasm-bindgen"
  );
  assert.equal(
    observed.observedBinaryMarkers.walrusProducerVersion,
    true,
    "vendored WASM's producers section does not name the declared walrus"
  );
  assert.equal(
    observed.observedBinaryMarkers.remappedCargoRegistryPath,
    true,
    "vendored WASM lost its neutral Cargo registry path"
  );
  assert.equal(
    observed.observedBinaryMarkers.hostCargoRegistryPath,
    false,
    "vendored WASM contains a host Cargo registry path"
  );
  return observed;
}

/** Pretty contract JSON for the committed file; no key sorting, not a digest input. */
function prettyContractJson(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function main() {
  const [command] = process.argv.slice(2);
  if (command === "--print") {
    process.stdout.write(prettyContractJson(buildObservedWasmContract()));
    return;
  }
  if (command === "--verify") {
    const contract = verifyWasmContract();
    console.log(
      `WASM integrity contract OK: ${contract.inputs.length} source inputs and ${contract.outputs.length} vendored outputs are hash-bound; reproducible build remains explicitly blocked.`
    );
    return;
  }
  throw new Error("Usage: verify-wasm-reproducibility.mjs --verify | --print");
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

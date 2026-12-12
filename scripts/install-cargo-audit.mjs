#!/usr/bin/env node
// Build the auditor in a fresh prefix. Keep the exact lock(s) next to it
// for CI to scan, including wasm-bindgen when checking the main build.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { prepareToolSource } from "./rust-tool-source.mjs";

const [directory, option, ...rest] = process.argv.slice(2);
if (!directory || (option !== undefined && option !== "--include-bindgen-lock") || rest.length) {
  throw new Error("Usage: install-cargo-audit.mjs <new-directory> [--include-bindgen-lock]");
}
const root = path.resolve(directory);
mkdirSync(root);
const readPin = (file) => JSON.parse(readFileSync(new URL(`../tools/${file}`, import.meta.url), "utf8"));
const source = prepareToolSource(readPin("cargo-audit.json"), root);
execFileSync("cargo", ["install", "--locked", "--path", source, "--root", root, "--bin", "cargo-audit"], {
  stdio: "inherit"
});
copyFileSync(path.join(source, "Cargo.lock"), path.join(root, "cargo-audit.lock"));
if (option) {
  const bindgen = prepareToolSource(readPin("adblock-wasm/build-pins.json").wasmBindgenCli.crate, root);
  copyFileSync(path.join(bindgen, "Cargo.lock"), path.join(root, "wasm-bindgen-cli.lock"));
}

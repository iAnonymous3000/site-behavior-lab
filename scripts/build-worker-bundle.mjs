#!/usr/bin/env node
// CI compiles the Worker without credentials. Verify the bytes in a second
// dry-run of Wrangler's deployment path before handing the file to CI.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseConfigFileTextToJson } from "@typescript/typescript6";

const root = process.env.RUNNER_TEMP;
assert.ok(root && path.isAbsolute(root));
const build = mkdtempSync(path.join(root, "scanner-bundle-"));
const file = "wrangler.container.jsonc";
const entry = "container-worker.js";
const output = path.join(root, "tested-worker");
mkdirSync(output, { mode: 0o700 });
const bundle = path.join(output, entry);

function dryRun(...args) {
  execFileSync(process.execPath, [
    "node_modules/wrangler/bin/wrangler.js", "deploy", "--dry-run", "--containers-rollout=none", ...args
  ], { timeout: 120_000, stdio: "inherit", env: { ...process.env, WRANGLER_SEND_METRICS: "false" } });
}
dryRun("--config", file, "--outdir", build);
const code = readFileSync(path.join(build, entry), "utf8")
  .replace(/\n\/\/# sourceMappingURL=container-worker\.js\.map\s*$/, "\n");
assert.ok(code.length && Buffer.byteLength(code) < 8 * 1024 * 1024);
writeFileSync(bundle, code, { flag: "wx", mode: 0o600 });

const { config, error } = parseConfigFileTextToJson(file, readFileSync(file, "utf8"));
assert.ok(!error && config.main === "cloudflare/container-worker.ts");
config.main = bundle;
config.containers[0].image = path.resolve("Dockerfile");
const deployment = path.join(build, "pinned.json");
writeFileSync(deployment, JSON.stringify(config), { flag: "wx" });
const outfile = path.join(build, "upload.bin");
dryRun("--config", deployment, "--no-bundle", "--outfile", outfile);
// This is Wrangler's local multipart dry-run artifact. Bound the metadata
// and framing separately from the already bounded Worker source.
const expectedBytes = Buffer.byteLength(code);
assert.ok(statSync(outfile).size <= expectedBytes + 1024 * 1024);
const payload = readFileSync(outfile);
const boundary = payload.subarray(2, payload.indexOf("\r\n")).toString();
assert.match(boundary, /^[\w-]+$/);
const form = await new Response(payload, {
  headers: { "content-type": "multipart/form-data; boundary=" + boundary }
}).formData();
assert.deepEqual([...form.keys()].sort(), [entry, "metadata"]);
assert.equal(JSON.parse(form.get("metadata")).main_module, entry);
const moduleFile = form.get(entry);
assert.ok(moduleFile instanceof File && moduleFile.size === expectedBytes);
const sent = Buffer.from(await moduleFile.bytes());
assert.ok(sent.equals(readFileSync(bundle)), "Deployment changed the tested Worker bytes");
const sha256 = createHash("sha256").update(sent).digest("hex");
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `sha256=${sha256}\n`);
console.log("Verified scanner Worker SHA-256 " + sha256);

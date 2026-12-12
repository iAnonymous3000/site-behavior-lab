// Run via stdin inside the smoke-tested scanner. Only paths, sizes and
// digests leave the container. Keep license decisions in the human ledger.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join, relative } from "node:path";

function evidence(root, file, directory) {
  let resolved;
  try {
    resolved = realpathSync(join(root, file));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  const target = relative(root, resolved);
  if (!target.startsWith(directory + "/") || !/^[a-zA-Z0-9_+.\/-]+$/.test(target)) {
    throw new Error("Unexpected notice target for " + file);
  }
  const stat = statSync(resolved);
  if (!stat.isFile() || stat.size > 16 * 1024 * 1024) throw new Error("Invalid notice for " + file);
  const bytes = readFileSync(resolved);
  return {
    path: "/" + file, resolved: "/" + target, bytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex")
  };
}

export function collectNotices(root, metadata) {
  const seen = new Set();
  const packages = [];
  for (const row of metadata.trimEnd().split("\n")) {
    const fields = row.split("\t");
    if (fields.length !== 6) throw new Error("Malformed dpkg row");
    const [name, version, architecture, sourceName, sourceVersion, status] = fields;
    if (status !== "installed") continue;
    const key = name + ":" + architecture;
    if (!/^[a-z0-9][a-z0-9+.-]+$/.test(name) || !/^[a-z0-9-]+$/.test(architecture) ||
        !version || !sourceName || !sourceVersion || seen.has(key)) throw new Error("Invalid or repeated dpkg package");
    seen.add(key);
    packages.push({
      name, architecture, version, sourceName, sourceVersion,
      copyright: evidence(root, "usr/share/doc/" + name + "/copyright", "usr/share/doc")
    });
  }
  if (!packages.length) throw new Error("No installed packages");
  const common = "usr/share/common-licenses";
  const commonLicenses = readdirSync(join(root, common)).sort().map(name => {
    const record = evidence(root, common + "/" + name, common);
    if (!record) throw new Error("Missing common license " + name);
    return record;
  });
  return { packages, commonLicenses };
}

if (import.meta.main) {
  const [commit, imageId] = process.argv.slice(2);
  if (!/^[0-9a-f]{40}$/.test(commit) || commit !== process.env.SITE_BEHAVIOR_LAB_BUILD_COMMIT ||
      !/^sha256:[0-9a-f]{64}$/.test(imageId) || process.getuid() === 0) {
    throw new Error("Expected a non-root scanner at the named revision and image ID");
  }
  const format = "${Package}\\t${Version}\\t${Architecture}\\t${source:Package}\\t${source:Version}\\t${db:Status-Status}\\n";
  const metadata = execFileSync("dpkg-query", ["-W", "-f", format], {
    encoding: "utf8", timeout: 30_000, maxBuffer: 2 * 1024 * 1024
  });
  console.log(JSON.stringify({ schemaVersion: 1, commit, imageId, ...collectNotices("/", metadata) }, null, 2));
}

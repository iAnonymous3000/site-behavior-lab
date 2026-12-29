// Downloaded Rust build tools carry upstream locks that can predate security
// fixes. Verify those bytes first and require an exact, reviewed lock for the build.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** One file from the network, refused unless it has the pinned size and sha256. */
export function download(pin, file) {
  execFileSync(
    "curl",
    ["--fail", "--silent", "--show-error", "--location", "--proto", "=https", "--tlsv1.2", "--max-filesize", String(pin.bytes), "--output", file, pin.url],
    { stdio: "inherit" }
  );
  const bytes = readFileSync(file);
  if (bytes.length !== pin.bytes || sha256(bytes) !== pin.sha256) {
    throw new Error(`${pin.url} is not the pinned file: ${bytes.length} bytes, sha256 ${sha256(bytes)}`);
  }
  return bytes;
}

/** Every entry of an archive listing must sit inside the one directory the pin names. */
export function assertArchiveEntries(entries, directory) {
  if (entries.length === 0) throw new Error("the archive lists no entries");
  for (const entry of entries) {
    const parts = entry.split("/");
    if (parts[0] !== directory || parts.includes("..") || entry.startsWith("/")) {
      throw new Error(`the archive holds an entry outside ${directory}/: ${JSON.stringify(entry)}`);
    }
  }
}

export function extract(archive, directory, into) {
  const entries = execFileSync("tar", ["-tzf", archive], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).split("\n").filter(Boolean);
  assertArchiveEntries(entries, directory);
  mkdirSync(into, { recursive: true });
  execFileSync("tar", ["-xzf", archive, "-C", into], { stdio: "inherit" });
  return path.join(into, directory);
}

// To refresh, run `cargo update -p <crate> --precise <version>` on a
// scratch copy of the verified source and review the diff. Record the
// changed versions and checksums in updates, and the SHA-256 of the
// entire resulting Cargo.lock in buildLockSha256. A reviewed removal can
// name one exact dependency of this package. CI never resolves versions.
export function reviewedToolLock(original, pin) {
  if (sha256(original) !== pin.lockSha256) throw new Error("Unexpected upstream Cargo.lock");
  const pending = new Map(Object.entries(pin.updates));
  const updated = original.toString("utf8").replace(
    /^(name = "([^"]+)"\nversion = ")([^"]+)("\nsource = "registry\+[^"]+"\nchecksum = ")[0-9a-f]{64}"(\ndependencies = \[\n(?: "[^"\n]+",\n)*\])?$/gm,
    (line, start, name, version, middle, dependencies = "") => {
      const change = pending.get(name);
      if (!change || change.from !== version) return line;
      if (Object.hasOwn(change, "removeDependency")) {
        // tiny_http 0.12.2 makes log optional. Leave other packages' log
        // entries alone, and reject absent, ambiguous or qualified matches.
        const dep = change.removeDependency;
        const entry = `\n "${dep}",`;
        if (typeof dep !== "string" || !/^[A-Za-z0-9_-]+$/.test(dep) || dependencies.split(entry).length !== 2) {
          throw new Error(`Unexpected dependency removal for ${name} ${version}`);
        }
        dependencies = dependencies.replace(entry, "");
      }
      pending.delete(name);
      return `${start}${change.to}${middle}${change.checksum}"${dependencies}`;
    }
  );
  if (pending.size) throw new Error(`Missing locked dependency: ${[...pending.keys()].join(", ")}`);
  if (sha256(updated) !== pin.buildLockSha256) throw new Error("Unexpected build Cargo.lock");
  return updated;
}

export function prepareToolSource(pin, scratch) {
  const archive = path.join(scratch, `${pin.directory}.crate`);
  download(pin, archive);
  const source = extract(archive, pin.directory, scratch);
  const lock = path.join(source, "Cargo.lock");
  writeFileSync(lock, reviewedToolLock(readFileSync(lock), pin));
  return source;
}

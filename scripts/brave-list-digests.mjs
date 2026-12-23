import { createHash } from "node:crypto";

export function sha256Hex(value) {
  return createHash("sha256").update(value).digest("hex");
}

/**
 * Canonical bytes for the aggregate source manifest. Array order is
 * intentional because filter-list order can affect the resulting ruleset;
 * object key order is rebuilt here so incidental metadata or serialization
 * order cannot affect the digest.
 */
export function canonicalSourceManifest(sources) {
  return JSON.stringify(
    sources.map((source) => ({
      url: source.url,
      bytes: source.bytes,
      sha256: source.sha256
    }))
  );
}

export function sourceManifestDigest(sources) {
  return sha256Hex(canonicalSourceManifest(sources));
}

// A large aggregate can hide a missing source. One reviewed upstream
// placeholder has no rules. Only its exact bytes get that exception.
export function assertSourceCoverage(url, bytes, previousBytes) {
  if (previousBytes !== undefined &&
      (!Number.isSafeInteger(previousBytes) || previousBytes < 1 || bytes.length * 2 < previousBytes)) {
    throw new Error(`Filter source needs review after a large size change: ${url}`);
  }
  if (url === "https://raw.githubusercontent.com/brave/adblock-lists/master/brave-lists/brave-unbreak.txt" &&
      sha256Hex(bytes) === "63a1fdc6aeebbb93b8c15602b6180c85f9aadfddfab200b7c8f4e0cc8ee76159") return;
  if (!bytes.toString("utf8").split("\n").some(line => /^[^!\[\s]/.test(line.trim()))) {
    throw new Error(`Filter source has no rules: ${url}`);
  }
}

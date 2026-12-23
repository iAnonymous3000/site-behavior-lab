/**
 * Direct O(1) blob store for ScanReportV3 JSON & cached PDFs.
 *
 * Expiring shares stay under the existing provider lifecycle backstop.
 * Permanent evidence belongs outside that prefix. PDF caches are rebuildable.
 * The index and recovery leases enforce serving and cleanup independently.
 *
 * Supports:
 *  1. Cloudflare Workers R2 bucket binding (`createWorkerR2BlobStoreV3`)
 *  2. S3-compatible R2 HTTP API via `aws4fetch` (`createS3R2BlobStoreV3`)
 *  3. Local filesystem directory (`createFsBlobStoreV3`) for standalone/CLI/tests
 */

import { V3_REPORT_ID_RE } from "../report-id";
import { parseStrictJson } from "../../strict-json";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, opendir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { AwsClient } from "aws4fetch";
import { readDurableScanJobInternalResponseBytes } from "../../durable-scan-job-internal-response";
import { waitForScanOperationV3 } from "../scanner/wait-for-operation";
import { REPORT_PDF_MAX_BYTES } from "../../report-pdf-limits";
import { SERVER_STORED_REPORT_JSON_MAX_BYTES } from "../../report-resource-limits";
import { assertNoUnredactedSecretsV3, redactScanReportV3, reportV3Digest } from "../redaction";
import { PDF_RENDERER_VERSIONS_EVER_USED_V3, PDF_RENDERER_VERSION_V3 } from "../pdf-renderer-version";
import type { ScanReportV3 } from "../schema";
import { validateReportEvidenceV3 } from "../summary-evidence";

const R2_FETCH_TIMEOUT_MS = 10_000;
const R2_CONTROL_RESPONSE_MAX_BYTES = 64 * 1024;
export const R2_BLOB_JSON_MAX_BYTES = SERVER_STORED_REPORT_JSON_MAX_BYTES;
const R2_BLOB_BINARY_MAX_BYTES = REPORT_PDF_MAX_BYTES;
const R2_RETRY_DELAYS_MS = [250, 750, 1_500];
const R2_RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504]);

export type BlobListResultV3 = {
  keys: string[];
  cursor?: string;
};

export type BlobStoreV3 = {
  /** Where binary hits can come from. JSON-only stores never supply a PDF. */
  readonly binaryBackend?: "filesystem" | "r2" | "none";
  putJson(key: string, body: string, signal?: AbortSignal): Promise<void>;
  getJson(key: string, signal?: AbortSignal): Promise<string | null>;
  putBinary(key: string, bytes: Uint8Array, contentType: string): Promise<void>;
  getBinary(key: string): Promise<Uint8Array | null>;
  delete(key: string, signal?: AbortSignal): Promise<void>;
  listKeys?(prefix: string, options?: { limit?: number; cursor?: string; startAfter?: string; signal?: AbortSignal }): Promise<BlobListResultV3>;
};

/**
 * Default lifetime and upper bound for legacy reports with no index row.
 * A shorter stored deadline always takes precedence.
 */
export { V3_REPORT_RETENTION_MS } from "../share-retention";

export { PDF_RENDERER_VERSION_V3, V3_REPORT_ID_RE };

export const SHARE_REPORT_PREFIX_V3 = "v3/reports/";
export const CORPUS_REPORT_PREFIX_V3 = "v3/corpus/reports/";

export function reportBlobKeyV3(reportId: string, prefix = SHARE_REPORT_PREFIX_V3): string {
  assertSafeReportIdV3(reportId);
  return `${prefix}${reportId}.json`;
}

/**
 * Immutable key for a correction or a permanent corpus report.
 * Used by seed-corpus hydration when publishing or updating a shared report ID so
 * a paused older deployment can never overwrite a newer generation's bytes.
 */
export function reportDigestBlobKeyV3(
  reportId: string,
  reportDigest: string,
  prefix = CORPUS_REPORT_PREFIX_V3
): string {
  assertSafeReportIdV3(reportId);
  const normalized = reportDigest.trim().toLowerCase();
  if (!SEED_SHA256_RE.test(normalized)) {
    throw new Error(`Invalid v3 report digest for blob key: ${reportDigest}`);
  }
  return `${prefix}${reportId}.${normalized}.json`;
}

export function isValidReportBlobKeyForIdV3(reportId: string, key: string): boolean {
  assertSafeReportIdV3(reportId);
  if (key === reportBlobKeyV3(reportId)) return true;
  if (!key.endsWith(".json")) return false;
  return [CORPUS_REPORT_PREFIX_V3, SHARE_REPORT_PREFIX_V3].some(prefix => {
    const start = `${prefix}${reportId}.`;
    return key.startsWith(start) && SEED_SHA256_RE.test(key.slice(start.length, -".json".length));
  });
}

export const EXPIRING_RETENTION_BLOB_PREFIX_V3 = "v3/retention/expiring/";

/**
 * Positive-expiry lease marker written alongside temporary (finite-expiry)
 * reports so orphan sweeps across shared blob stores only remove reports that
 * explicitly opted into expiry, never permanent (`expires_at: null`) corpus
 * evidence owned by another local index.
 */
export function expiringRetentionBlobKeyV3(
  reportId: string,
  prefix = EXPIRING_RETENTION_BLOB_PREFIX_V3
): string {
  assertSafeReportIdV3(reportId);
  return `${prefix}${reportId}.json`;
}

export function pdfBlobKeyV3(
  reportId: string,
  prefix = "v3/pdfs/",
  rendererVersion = PDF_RENDERER_VERSION_V3,
  reportDigest?: string
): string {
  assertSafeReportIdV3(reportId);
  const safeVersion = rendererVersion.replace(/[^a-z0-9._-]/gi, "");
  if (!safeVersion) {
    throw new Error(`Invalid PDF renderer version: ${rendererVersion}`);
  }
  if (reportDigest !== undefined) {
    const normalizedDigest = reportDigest.trim().toLowerCase();
    if (!SEED_SHA256_RE.test(normalizedDigest)) {
      throw new Error(`Invalid v3 report digest for PDF cache key: ${reportDigest}`);
    }
    return `${prefix}${safeVersion}/${reportId}-${normalizedDigest}.pdf`;
  }
  return `${prefix}${safeVersion}/${reportId}.pdf`;
}

/** Canonical digest-bound PDF cache key for one report under the active renderer version. */
export function reportPdfBlobKeyV3(
  report: ScanReportV3,
  rendererVersion = PDF_RENDERER_VERSION_V3
): string {
  return pdfBlobKeyV3(report.reportId, undefined, rendererVersion, reportV3Digest(report));
}

export function legacyPdfBlobKeyV3(reportId: string, prefix = "v3/pdfs/"): string {
  assertSafeReportIdV3(reportId);
  return `${prefix}${reportId}.pdf`;
}

/**
 * Delete cached PDFs for one report across every renderer version ever used
 * (both digest-qualified and legacy undigested keys) plus the unversioned key.
 * Propagates storage errors after attempting remaining keys so callers retain
 * durable retry state when a deletion fails transiently.
 */
export async function deleteCachedReportPdfsV3(
  blobStore: Pick<BlobStoreV3, "delete"> & Partial<Pick<BlobStoreV3, "listKeys">>,
  reportId: string,
  options?: { reportDigest?: string }
): Promise<void> {
  assertSafeReportIdV3(reportId);
  const keysToDelete = new Set<string>();
  const normalizedDigest =
    typeof options?.reportDigest === "string" && SEED_SHA256_RE.test(options.reportDigest.trim())
      ? options.reportDigest.trim().toLowerCase()
      : undefined;
  for (const rendererVersion of PDF_RENDERER_VERSIONS_EVER_USED_V3) {
    if (normalizedDigest) {
      keysToDelete.add(pdfBlobKeyV3(reportId, undefined, rendererVersion, normalizedDigest));
    }
    keysToDelete.add(pdfBlobKeyV3(reportId, undefined, rendererVersion));
  }
  keysToDelete.add(legacyPdfBlobKeyV3(reportId));

  const errors: unknown[] = [];
  if (typeof blobStore.listKeys === "function") {
    for (const rendererVersion of PDF_RENDERER_VERSIONS_EVER_USED_V3) {
      const versionPrefix = `v3/pdfs/${rendererVersion}/${reportId}-`;
      let cursor: string | undefined;
      try {
        for (let page = 0; page < 10; page += 1) {
          const listed = await blobStore.listKeys(versionPrefix, { limit: 100, cursor });
          for (const key of listed.keys) {
            if (key.startsWith(versionPrefix) && /^[a-f0-9]{64}\.pdf$/.test(key.slice(versionPrefix.length))) keysToDelete.add(key);
          }
          if (!listed.cursor) break;
          if (listed.cursor === cursor || !listed.keys.length || page === 9) throw Error("Incomplete PDF list");
          cursor = listed.cursor;
        }
      } catch (err) {
        errors.push(err);
      }
    }
  }

  for (const key of keysToDelete) {
    try {
      await blobStore.delete(key);
    } catch (err) {
      errors.push(err);
    }
  }
  if (errors.length > 0) {
    throw errors[0];
  }
}

export function assertSafeReportIdV3(reportId: string): void {
  if (!V3_REPORT_ID_RE.test(reportId)) {
    throw new Error(`Invalid v3 report ID: ${reportId}`);
  }
}

export async function saveReportV3(
  store: BlobStoreV3,
  report: ScanReportV3,
  key = reportBlobKeyV3(report.reportId)
): Promise<string> {
  const clean = redactScanReportV3(report);
  assertNoUnredactedSecretsV3(clean);
  const issues = validateReportEvidenceV3(clean);
  if (issues.length > 0) {
    throw new Error(`Refusing to store invalid ScanReportV3: ${issues.join("; ")}`);
  }
  const serialized = JSON.stringify(clean);
  const byteLength = Buffer.byteLength(serialized, "utf8");
  if (byteLength > R2_BLOB_JSON_MAX_BYTES) {
    throw new Error(
      `Refusing to store ScanReportV3 larger than ${R2_BLOB_JSON_MAX_BYTES} bytes (${byteLength} bytes)`
    );
  }
  if (key !== reportBlobKeyV3(clean.reportId) && key !== reportDigestBlobKeyV3(clean.reportId, reportV3Digest(clean))) {
    throw new Error("Invalid destination for v3 report");
  }
  await store.putJson(key, serialized);
  return key;
}

export async function loadReportAtKeyV3(
  store: BlobStoreV3,
  reportId: string,
  key: string
): Promise<ScanReportV3 | null> {
  if (!isValidReportBlobKeyForIdV3(reportId, key)) {
    throw new Error(`Invalid v3 report blob key "${key}" for report ${reportId}.`);
  }
  const raw = await store.getJson(key);
  if (raw === null) return null;
  const parsed = parseStrictJson(raw) as ScanReportV3;
  const issues = validateReportEvidenceV3(parsed);
  if (issues.length > 0) {
    throw new Error(`Stored ScanReportV3 ${reportId} failed validation: ${issues.join("; ")}`);
  }
  if (parsed.reportId !== reportId) {
    throw new Error(
      `Stored ScanReportV3 ${reportId} payload mismatch (contains ${parsed.reportId}).`
    );
  }
  return parsed;
}

export async function loadReportV3(store: BlobStoreV3, reportId: string): Promise<ScanReportV3 | null> {
  return loadReportAtKeyV3(store, reportId, reportBlobKeyV3(reportId));
}

/** Cloudflare Workers native R2Bucket adapter (zero SigV4 overhead!). */
export function createWorkerR2BlobStoreV3(bucket: {
  put(key: string, value: string | ArrayBuffer | Uint8Array, opts?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
  get(key: string): Promise<{ text(): Promise<string>; arrayBuffer(): Promise<ArrayBuffer> } | null>;
  delete(key: string): Promise<void>;
  list?(options?: { prefix?: string; limit?: number; cursor?: string }): Promise<{
    objects: Array<{ key: string }>;
    truncated?: boolean;
    cursor?: string;
  }>;
}): BlobStoreV3 {
  return {
    binaryBackend: "r2",
    async putJson(key, body) {
      await bucket.put(key, body, { httpMetadata: { contentType: "application/json; charset=utf-8" } });
    },
    async getJson(key) {
      const obj = await bucket.get(key);
      return obj ? obj.text() : null;
    },
    async putBinary(key, bytes, contentType) {
      await bucket.put(key, bytes, { httpMetadata: { contentType } });
    },
    async getBinary(key) {
      const obj = await bucket.get(key);
      if (!obj) return null;
      return new Uint8Array(await obj.arrayBuffer());
    },
    async delete(key) {
      await bucket.delete(key);
    },
    ...(typeof bucket.list === "function"
      ? {
          async listKeys(prefix: string, options?: { limit?: number; cursor?: string }): Promise<BlobListResultV3> {
            const limit = Math.max(1, Math.min(1_000, options?.limit ?? 1_000));
            const res = await bucket.list!({
              prefix,
              limit,
              ...(options?.cursor ? { cursor: options.cursor } : {})
            });
            if (res.truncated && !res.cursor) throw new Error("Missing R2 continuation token");
            return {
              keys: res.objects.map((o) => o.key),
              ...(res.truncated && res.cursor ? { cursor: res.cursor } : {})
            };
          }
        }
      : {})
  };
}

function decodeS3XmlText(raw: string): string {
  return raw.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (_match, entity: string) => {
    switch (entity) {
      case "amp":
        return "&";
      case "lt":
        return "<";
      case "gt":
        return ">";
      case "quot":
        return '"';
      case "apos":
        return "'";
      default: {
        const cp = entity.startsWith("#x")
          ? Number.parseInt(entity.slice(2), 16)
          : Number.parseInt(entity.slice(1), 10);
        return Number.isSafeInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
      }
    }
  });
}

function parseS3ListObjectsV2Xml(xml: string): BlobListResultV3 {
  let doc = xml.trim();
  if (doc.startsWith("<?xml")) {
    const end = doc.indexOf("?>");
    if (end < 0) throw new Error("Malformed S3 ListObjectsV2 XML declaration");
    doc = doc.slice(end + 2).trim();
  }
  const root = /^<ListBucketResult(?:\s+[^<>]*)?>([\s\S]*)<\/ListBucketResult>$/.exec(doc);
  if (!root) {
    throw new Error("Malformed S3 ListObjectsV2 XML response");
  }
  const body = root[1];
  const keys: string[] = [];
  const keyRe = /<Contents>[\s\S]*?<Key>([\s\S]*?)<\/Key>[\s\S]*?<\/Contents>/g;
  let match: RegExpExecArray | null;
  while ((match = keyRe.exec(body)) !== null) {
    keys.push(decodeS3XmlText(match[1]));
  }
  const count = /<KeyCount>([^<]*)<\/KeyCount>/.exec(body)?.[1]?.trim();
  if ((count !== undefined && String(keys.length) !== count) ||
      keys.length !== (body.match(/<Contents>/g) ?? []).length ||
      keys.length !== (body.match(/<Key>/g) ?? []).length) {
    throw new Error("Incomplete S3 object listing");
  }
  const truncatedMatch = /<IsTruncated>\s*(true|false)\s*<\/IsTruncated>/i.exec(body);
  if (!truncatedMatch) throw new Error("Missing S3 pagination status");
  const isTruncated = truncatedMatch[1].toLowerCase() === "true";
  const tokenMatch = /<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/.exec(body);
  const cursor = isTruncated && tokenMatch ? decodeS3XmlText(tokenMatch[1].trim()) : undefined;
  if (isTruncated && !cursor) throw new Error("Missing S3 continuation token");
  return {
    keys,
    ...(cursor ? { cursor } : {})
  };
}

/** S3-compatible Cloudflare R2 HTTP adapter for Node container / CLI processes. */
export function createS3R2BlobStoreV3(config: {
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): BlobStoreV3 {
  const aws = new AwsClient({
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    service: "s3",
    region: "auto",
    retries: 0
  });
  const doFetch = config.fetchImpl ?? fetch;
  const timeoutMs = Math.max(1_000, Math.min(60_000, config.timeoutMs ?? R2_FETCH_TIMEOUT_MS));
  const baseUrl = `${config.endpoint.replace(/\/+$/, "")}/${encodeURIComponent(config.bucket)}`;
  const urlFor = (key: string) => `${baseUrl}/${key.split("/").map(encodeURIComponent).join("/")}`;

  async function signedFetchBytes(
    url: string,
    init: { method: string; headers?: Record<string, string>; body?: string | Uint8Array },
    successMaxBytes: number,
    caller?: AbortSignal
  ): Promise<{ status: number; ok: boolean; bytes: Uint8Array }> {
    // Next rebuilds signed Requests from body streams, losing the inferred
    // length. R2 can reject those chunked PUTs with HTTP 411.
    const headers = init.body === undefined
      ? init.headers
      : { ...init.headers, "content-length": String(Buffer.byteLength(init.body)) };
    // Signal-bound maintenance gets a single physical request. The next
    // scheduled sweep retries failed keys under a fresh operation budget.
    const delays = caller ? [] : R2_RETRY_DELAYS_MS;
    let lastError: unknown = null;
    for (let attempt = 0; attempt <= delays.length; attempt += 1) {
      caller?.throwIfAborted();
      const controller = new AbortController();
      const signal = caller ? AbortSignal.any([controller.signal, caller]) : controller.signal;
      const timer = setTimeout(() => controller.abort(new Error(`R2 ${init.method} timed out after ${timeoutMs}ms`)), timeoutMs);
      try {
        const reqInit: RequestInit = {
          method: init.method,
          headers,
          ...(init.body !== undefined ? { body: typeof init.body === "string" ? init.body : Buffer.from(init.body) } : {}),
          signal
        };
        const signed = await waitForScanOperationV3(aws.sign(url, reqInit), signal);
        signal.throwIfAborted();
        const resp = await waitForScanOperationV3(
          doFetch(signed, { signal, redirect: "error" }), signal, late => late.body?.cancel()
        );
        // Always drain small control/error/404 bodies through the bounded reader
        // instead of awaiting `resp.body.cancel()`, which can stall until timeout
        // on Node/undici 8 HTTP responses.
        const maxBytes = resp.ok
          ? successMaxBytes
          : Math.min(successMaxBytes, R2_CONTROL_RESPONSE_MAX_BYTES);
        const bytes = await readDurableScanJobInternalResponseBytes(resp, signal, maxBytes);
        if (R2_RETRYABLE_STATUSES.has(resp.status) && attempt < delays.length) {
          clearTimeout(timer);
          await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
          continue;
        }
        return { status: resp.status, ok: resp.ok, bytes };
      } catch (err) {
        caller?.throwIfAborted();
        lastError = err;
        if (attempt < delays.length) {
          clearTimeout(timer);
          await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
          continue;
        }
        throw err;
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastError ?? new Error(`R2 ${init.method} failed`);
  }

  return {
    binaryBackend: "r2",
    async putJson(key, body, signal) {
      const res = await signedFetchBytes(
        urlFor(key),
        {
          method: "PUT",
          headers: { "content-type": "application/json; charset=utf-8" },
          body
        },
        R2_CONTROL_RESPONSE_MAX_BYTES, signal
      );
      if (!res.ok) throw new Error(`R2 PUT ${key} failed with HTTP ${res.status}`);
    },
    async getJson(key, signal) {
      const res = await signedFetchBytes(urlFor(key), { method: "GET" }, R2_BLOB_JSON_MAX_BYTES, signal);
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`R2 GET ${key} failed with HTTP ${res.status}`);
      return new TextDecoder("utf-8", { fatal: true }).decode(res.bytes);
    },
    async putBinary(key, bytes, contentType) {
      const res = await signedFetchBytes(
        urlFor(key),
        {
          method: "PUT",
          headers: { "content-type": contentType },
          body: bytes
        },
        R2_CONTROL_RESPONSE_MAX_BYTES
      );
      if (!res.ok) throw new Error(`R2 PUT ${key} failed with HTTP ${res.status}`);
    },
    async getBinary(key) {
      const res = await signedFetchBytes(urlFor(key), { method: "GET" }, R2_BLOB_BINARY_MAX_BYTES);
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`R2 GET ${key} failed with HTTP ${res.status}`);
      return res.bytes;
    },
    async delete(key, signal) {
      const res = await signedFetchBytes(urlFor(key), { method: "DELETE" }, R2_CONTROL_RESPONSE_MAX_BYTES, signal);
      if (!res.ok && res.status !== 404) {
        throw new Error(`R2 DELETE ${key} failed with HTTP ${res.status}`);
      }
    },
    async listKeys(prefix, options) {
      const limit = Math.max(1, Math.min(1_000, options?.limit ?? 1_000));
      const params = new URLSearchParams({ "list-type": "2", "max-keys": String(limit) });
      if (prefix) params.set("prefix", prefix);
      if (options?.cursor) params.set("continuation-token", options.cursor);
      else if (options?.startAfter) params.set("start-after", options.startAfter);
      const res = await signedFetchBytes(
        `${baseUrl}?${params.toString()}`, { method: "GET" },
        limit === 1 ? R2_CONTROL_RESPONSE_MAX_BYTES : R2_BLOB_JSON_MAX_BYTES, options?.signal
      );
      if (!res.ok) {
        throw new Error(`R2 LIST ${prefix} failed with HTTP ${res.status}`);
      }
      const xml = new TextDecoder("utf-8", { fatal: true }).decode(res.bytes);
      return parseS3ListObjectsV2Xml(xml);
    }
  };
}

/** Local filesystem blob store for standalone self-hosting, local dev, and tests. */
export function createFsBlobStoreV3(rootDir: string): BlobStoreV3 {
  const safeResolve = (key: string): string => {
    const resolved = path.resolve(rootDir, key);
    const rootResolved = path.resolve(rootDir);
    if (!resolved.startsWith(`${rootResolved}${path.sep}`)) {
      throw new Error(`Refusing path traversal key: ${key}`);
    }
    return resolved;
  };

  const writeAtomic = async (fullPath: string, data: string | Uint8Array): Promise<void> => {
    await mkdir(path.dirname(fullPath), { recursive: true });
    const tmp = `${fullPath}.${randomBytes(6).toString("hex")}.tmp`;
    try {
      await writeFile(tmp, data);
      await rename(tmp, fullPath);
    } catch (err) {
      await rm(tmp, { force: true }).catch(() => {});
      throw err;
    }
  };

  return {
    binaryBackend: "filesystem",
    async putJson(key, body) {
      await writeAtomic(safeResolve(key), body);
    },
    async getJson(key) {
      try {
        return await readFile(safeResolve(key), "utf8");
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return null;
        throw err;
      }
    },
    async putBinary(key, bytes) {
      await writeAtomic(safeResolve(key), bytes);
    },
    async getBinary(key) {
      try {
        return new Uint8Array(await readFile(safeResolve(key)));
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return null;
        throw err;
      }
    },
    async delete(key) {
      const fullPath = safeResolve(key);
      await rm(fullPath, { force: true });
      // A process that died before rename could leave the full report in
      // a sibling. Only claim this writer's exact temporary filename.
      const directory = path.dirname(fullPath);
      const prefix = path.basename(fullPath) + ".";
      try {
        for await (const entry of await opendir(directory)) {
          if (entry.isFile() && entry.name.startsWith(prefix) && /^[a-f0-9]{12}\.tmp$/.test(entry.name.slice(prefix.length))) {
            await rm(path.join(directory, entry.name), { force: true });
          }
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") throw error;
      }
    },
    async listKeys(prefix, options) {
      const rootResolved = path.resolve(rootDir);
      const normalizedPrefix = prefix.replace(/^\/+/, "");
      const lastSlash = normalizedPrefix.lastIndexOf("/");
      const dirPrefix = lastSlash >= 0 ? normalizedPrefix.slice(0, lastSlash) : "";
      const walkRoot = dirPrefix ? safeResolve(dirPrefix) : rootResolved;
      const limit = Math.max(1, Math.min(1_000, options?.limit ?? 1_000));
      const matched: string[] = [];

      const walk = async (dirPath: string): Promise<void> => {
        let entries;
        try {
          entries = await readdir(dirPath, { withFileTypes: true });
        } catch (err) {
          if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return;
          throw err;
        }
        for (const entry of entries) {
          const full = path.join(dirPath, entry.name);
          if (entry.isDirectory()) {
            await walk(full);
          } else if (entry.isFile()) {
            const relKey = path.relative(rootResolved, full).split(path.sep).join("/");
            if (relKey.startsWith(normalizedPrefix)) {
              matched.push(relKey);
            }
          }
        }
      };

      await walk(walkRoot);
      matched.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      const after = options?.cursor ?? options?.startAfter;
      const filtered = after ? matched.filter(k => k > after) : matched;
      const page = filtered.slice(0, limit);
      return {
        keys: page,
        ...(filtered.length > page.length && page.length > 0 ? { cursor: page[page.length - 1] } : {})
      };
    }
  };
}

const SEED_REPORT_KEY_RE = /^v3\/reports\/(\d{8}-[a-f0-9]{16,64})\.json$/;
const SEED_SHA256_RE = /^[a-f0-9]{64}$/i;

export type V3SeedManifestEntryV3 = {
  reportId: string;
  canonicalDomain: string;
  scannedAt: string;
  file: string;
  sha256: string;
  bytes?: number;
  reportDigest?: string;
  entityCount?: number;
  beaconCount?: number;
};

export type V3SeedManifestV3 = {
  schemaVersion: 1;
  generatedAt: string;
  reports: V3SeedManifestEntryV3[];
};

// One active local bundle. An atomic replacement, in-place rewrite or
// disappearance invalidates it even when the path or file length is unchanged.
let manifestCache: { identity: string; read: Promise<V3SeedManifestV3 | null> } | undefined;

/** Read and structurally check `manifest.json` from a v3 seed directory. */
export async function readSeedManifestV3(seedV3Dir: string): Promise<V3SeedManifestV3 | null> {
  const manifestPath = path.resolve(seedV3Dir, "manifest.json");
  try {
    const file = await stat(manifestPath, { bigint: true });
    if (!file.isFile()) return null;
    const identity = [manifestPath, file.dev, file.ino, file.mtimeNs, file.ctimeNs, file.size].join("|");
    const entry = manifestCache?.identity === identity ? manifestCache :
      manifestCache = { identity, read: loadSeedManifest(manifestPath) };
    const result = await entry.read;
    if (!result && entry === manifestCache) manifestCache = undefined;
    return structuredClone(result);
  } catch {
    return null;
  }
}

async function loadSeedManifest(manifestPath: string): Promise<V3SeedManifestV3 | null> {
  let parsed: unknown;
  try {
    parsed = parseStrictJson(await readFile(manifestPath, "utf8")) as unknown;
  } catch {
    return null;
  }
  if (
    !parsed ||
    typeof parsed !== "object" ||
    (parsed as { schemaVersion?: unknown }).schemaVersion !== 1 ||
    !Array.isArray((parsed as { reports?: unknown }).reports)
  ) {
    return null;
  }
  return parsed as V3SeedManifestV3;
}

/**
 * Read one committed seed report file and return its raw JSON only when its
 * path is canonical and its SHA-256 matches the manifest entry's digest.
 * Shared by both cold-start seed hydration and the read-only seed blob store.
 */
export async function readVerifiedSeedReportJsonV3(
  seedV3Dir: string,
  entry: Pick<V3SeedManifestEntryV3, "reportId" | "file" | "sha256">
): Promise<string | null> {
  if (
    !entry ||
    typeof entry.reportId !== "string" ||
    typeof entry.file !== "string" ||
    typeof entry.sha256 !== "string" ||
    !SEED_SHA256_RE.test(entry.sha256)
  ) {
    return null;
  }
  try {
    assertSafeReportIdV3(entry.reportId);
  } catch {
    return null;
  }
  const expectedFile = `reports/${entry.reportId}.json`;
  if (entry.file !== expectedFile) {
    return null;
  }
  const reportsRoot = path.resolve(seedV3Dir, "reports");
  const target = path.resolve(reportsRoot, `${entry.reportId}.json`);
  if (!target.startsWith(`${reportsRoot}${path.sep}`)) {
    return null;
  }
  let raw: string;
  try {
    raw = await readFile(target, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return null;
    throw err;
  }
  const digest = createHash("sha256").update(raw, "utf8").digest("hex");
  if (digest !== entry.sha256.toLowerCase()) {
    return null;
  }
  return raw;
}

/**
 * Read-only blob store backed by committed redacted v3 seed reports under
 * `public/v3/reports/`. Strictly scoped to canonical `v3/reports/<id>.json`
 * keys whose bytes match `manifest.json`'s SHA-256 digest.
 * A single report read can supply the manifest it checked for freshness
 * (including null on a miss). Long-lived stores must reread it on each lookup.
 */
export function createReadOnlySeedBlobStoreV3(
  seedV3Dir: string,
  manifestSnapshot?: V3SeedManifestV3 | null
): BlobStoreV3 {
  return {
    binaryBackend: "none",
    async putJson() {
      throw new Error("Read-only v3 seed blob store does not accept writes.");
    },
    async getJson(key) {
      const match = SEED_REPORT_KEY_RE.exec(key);
      if (!match) return null;
      const reportId = match[1];
      assertSafeReportIdV3(reportId);
      const manifest = manifestSnapshot === undefined ? await readSeedManifestV3(seedV3Dir) : manifestSnapshot;
      if (!manifest) return null;
      const matches = manifest.reports.filter(
        (entry) => entry && typeof entry.reportId === "string" && entry.reportId === reportId
      );
      if (matches.length !== 1) return null;
      return readVerifiedSeedReportJsonV3(seedV3Dir, matches[0]);
    },
    async putBinary() {
      throw new Error("Read-only v3 seed blob store does not accept writes.");
    },
    async getBinary() {
      return null;
    },
    async delete() {
      throw new Error("Read-only v3 seed blob store does not accept deletes.");
    }
  };
}

export const SEED_MANIFEST_WATERMARK_BLOB_KEY_V3 = "v3/meta/seed-manifest-watermark.json";
export const SEED_MANIFEST_WATERMARK_PREFIX_V3 = "v3/meta/seed-manifest-watermarks/";
const SEED_MANIFEST_WATERMARK_KEY_RE =
  /^v3\/meta\/seed-manifest-watermarks\/(\d{16})-[a-f0-9]{16}\.json$/;
// Emergency fallback for an absent/stale rolling-upgrade marker. The
// normal R2 path starts at its lower bound, independent of history length.
const WATERMARK_PAGE_SIZE = 1_000;
const MAX_WATERMARK_LIST_PAGES = 128;

export type SharedSeedManifestWatermarkV3 = {
  schemaVersion: 1;
  effectiveAt: string;
  manifestReportIds: string[];
  manifestReportDigests?: Record<string, string>;
};

const WATERMARK_DIGEST_RE = /^[a-f0-9]{64}$/i;

function normalizeWatermarkDigestsV3(
  raw: unknown,
  allowedIds?: ReadonlySet<string>
): Record<string, string> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const entries: Array<[string, string]> = [];
  for (const [id, digest] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof id !== "string" || typeof digest !== "string") continue;
    if (allowedIds && !allowedIds.has(id)) continue;
    if (!WATERMARK_DIGEST_RE.test(digest)) continue;
    entries.push([id, digest.toLowerCase()]);
  }
  if (entries.length === 0) return undefined;
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return Object.fromEntries(entries);
}

function parseSharedSeedWatermarkJsonV3(raw: string | null): SharedSeedManifestWatermarkV3 | null {
  if (!raw) return null;
  try {
    const parsed = parseStrictJson(raw) as Partial<SharedSeedManifestWatermarkV3>;
    if (
      !parsed ||
      parsed.schemaVersion !== 1 ||
      typeof parsed.effectiveAt !== "string" ||
      !Number.isFinite(Date.parse(parsed.effectiveAt)) ||
      !Array.isArray(parsed.manifestReportIds) ||
      !parsed.manifestReportIds.every((id) => typeof id === "string")
    ) {
      return null;
    }
    const sortedIds = [...new Set(parsed.manifestReportIds)].sort();
    const digests = normalizeWatermarkDigestsV3(parsed.manifestReportDigests, new Set(sortedIds));
    return {
      schemaVersion: 1,
      effectiveAt: new Date(Date.parse(parsed.effectiveAt)).toISOString(),
      manifestReportIds: sortedIds,
      ...(digests ? { manifestReportDigests: digests } : {})
    };
  } catch {
    return null;
  }
}

/**
 * Immutable, generation-addressed blob key for a seed-manifest watermark.
 * Each `(effectiveAt, manifestReportIds, manifestReportDigests)` tuple writes to
 * its own key under `v3/meta/seed-manifest-watermarks/`, so a paused older
 * deployment resuming an unconditional PUT can never overwrite a newer
 * generation's watermark.
 */
export function seedManifestWatermarkBlobKeyV3(
  effectiveAtIso: string,
  manifestReportIds: readonly string[],
  manifestReportDigests?: Readonly<Record<string, string>>
): string {
  const nextMs = Date.parse(effectiveAtIso);
  if (!Number.isFinite(nextMs) || nextMs < 0) {
    throw new Error(`Invalid seed manifest effectiveAt timestamp: ${effectiveAtIso}`);
  }
  const normalizedIso = new Date(nextMs).toISOString();
  const sortedIds = [...new Set(manifestReportIds)].sort();
  const normalizedDigests = normalizeWatermarkDigestsV3(manifestReportDigests, new Set(sortedIds));
  const hash16 = createHash("sha256")
    .update(
      JSON.stringify({
        schemaVersion: 1,
        effectiveAt: normalizedIso,
        manifestReportIds: sortedIds,
        ...(normalizedDigests ? { manifestReportDigests: normalizedDigests } : {})
      }),
      "utf8"
    )
    .digest("hex")
    .slice(0, 16);
  return `${SEED_MANIFEST_WATERMARK_PREFIX_V3}${String(Math.floor(nextMs)).padStart(16, "0")}-${hash16}.json`;
}

/**
 * Read the newest valid shared seed-manifest generation watermark across both
 * immutable generation-keyed objects under `v3/meta/seed-manifest-watermarks/`
 * (including every possible tie and later generation) and the legacy single key
 * `v3/meta/seed-manifest-watermark.json`.
 *
 * A completed lookup with no markers returns null. Transport errors and
 * incomplete listings reject, since the missing page could contain a newer
 * generation. Migration can recover the newest valid marker from damaged
 * data. Serving and hydrating a seed also require every relevant marker to
 * parse. On ties, generation objects win, then lexicographically higher keys.
 */
export async function readSharedSeedWatermarkV3(
  store: Pick<BlobStoreV3, "getJson"> & Partial<Pick<BlobStoreV3, "listKeys">>,
  options?: { requireComplete?: boolean }
): Promise<SharedSeedManifestWatermarkV3 | null> {
  let best: SharedSeedManifestWatermarkV3 | null = null;
  let bestMs = Number.NEGATIVE_INFINITY;
  let bestFromGenerationKey = false;
  let bestKey = "";

  const consider = async (key: string, fromGenerationKey: boolean): Promise<void> => {
    const raw = await store.getJson(key);
    // Legacy metadata can legitimately be absent. An immutable marker that
    // just appeared in a listing must be readable before trusting older data.
    if (raw === null && !fromGenerationKey) return;
    const candidate = parseSharedSeedWatermarkJsonV3(raw);
    if (!candidate) {
      if (options?.requireComplete) throw new Error("Shared seed generation could not be verified.");
      return;
    }
    const ms = Date.parse(candidate.effectiveAt);
    if (!Number.isFinite(ms)) return;
    if (
      !best ||
      ms > bestMs ||
      (ms === bestMs && fromGenerationKey && !bestFromGenerationKey) ||
      (ms === bestMs && fromGenerationKey === bestFromGenerationKey && key > bestKey)
    ) {
      best = candidate;
      bestMs = ms;
      bestFromGenerationKey = fromGenerationKey;
      bestKey = key;
    }
  };

  // Never trust the mutable compatibility key as a latest pointer. Its
  // time is only a lower bound: an older paused writer can replace it. Read
  // all immutable markers at or above that time on every serving check.
  await consider(SEED_MANIFEST_WATERMARK_BLOB_KEY_V3, false);
  if (typeof store.listKeys === "function") {
    const startAfter = Number.isFinite(bestMs) && bestMs >= 0
      ? SEED_MANIFEST_WATERMARK_PREFIX_V3 + String(bestMs).padStart(16, "0") + "-" : undefined;
    const listedKeys: string[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < MAX_WATERMARK_LIST_PAGES; page += 1) {
      const listed = await store.listKeys(SEED_MANIFEST_WATERMARK_PREFIX_V3, {
        limit: WATERMARK_PAGE_SIZE, cursor, startAfter: cursor ? undefined : startAfter
      });
      if (listed.keys.length > WATERMARK_PAGE_SIZE) throw new Error("Oversized shared seed generation page.");
      for (const key of listed.keys) {
        if (key.startsWith(SEED_MANIFEST_WATERMARK_PREFIX_V3) && key.endsWith(".json")) {
          listedKeys.push(key);
        }
      }
      if (!listed.cursor) break;
      if (seen.has(listed.cursor) || page + 1 === MAX_WATERMARK_LIST_PAGES) {
        throw new Error("Incomplete shared seed generation listing.");
      }
      cursor = listed.cursor;
      seen.add(cursor);
    }

    // Separate timestamp-prefixed keys (inspected newest-first with early stop
    // once filename timestamps fall strictly below our best valid watermark)
    // from any non-standard JSON keys under the prefix.
    const standardKeys: Array<{ key: string; encodedMs: number }> = [];
    const nonStandardKeys: string[] = [];
    for (const key of new Set(listedKeys)) {
      const m = SEED_MANIFEST_WATERMARK_KEY_RE.exec(key);
      if (m) {
        standardKeys.push({ key, encodedMs: Number(m[1]) });
      } else {
        nonStandardKeys.push(key);
      }
    }
    standardKeys.sort((a, b) =>
      a.encodedMs !== b.encodedMs ? b.encodedMs - a.encodedMs : a.key < b.key ? 1 : a.key > b.key ? -1 : 0
    );
    for (const entry of standardKeys) {
      if (best && entry.encodedMs < bestMs) break;
      await consider(entry.key, true);
    }
    nonStandardKeys.sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
    for (const key of nonStandardKeys) {
      await consider(key, true);
    }
  }

  return best;
}

/**
 * Monotonically publish a shared seed-manifest generation watermark in primary
 * object storage so independent runtime instances with separate local SQLite
 * indexes cannot reinstate or serve retired seed bundles.
 *
 * Writes an immutable generation-keyed object under
 * `v3/meta/seed-manifest-watermarks/` first, so an older writer resuming a
 * paused PUT cannot overwrite a newer generation's key. Best-effort updates
 * the legacy single key (`v3/meta/seed-manifest-watermark.json`) only while no
 * newer generation exists, so pre-migration binaries still observe promotions
 * during rolling deployments; upgraded readers resolve the maximum valid
 * watermark across both locations and therefore remain immune even if an older
 * binary overwrites the legacy key backward.
 */
export async function writeSharedSeedWatermarkV3(
  store: Pick<BlobStoreV3, "getJson" | "putJson"> & Partial<Pick<BlobStoreV3, "listKeys">>,
  effectiveAtIso: string,
  manifestReportIds: readonly string[],
  manifestReportDigests?: Readonly<Record<string, string>>
): Promise<boolean> {
  const nextMs = Date.parse(effectiveAtIso);
  if (!Number.isFinite(nextMs) || nextMs < 0) return false;
  const normalizedIso = new Date(nextMs).toISOString();
  const sortedIds = [...new Set(manifestReportIds)].sort();
  const normalizedDigests = normalizeWatermarkDigestsV3(manifestReportDigests, new Set(sortedIds));
  const payload = JSON.stringify({
    schemaVersion: 1,
    effectiveAt: normalizedIso,
    manifestReportIds: sortedIds,
    ...(normalizedDigests ? { manifestReportDigests: normalizedDigests } : {})
  });
  const generationKey = seedManifestWatermarkBlobKeyV3(normalizedIso, sortedIds, normalizedDigests);

  const existing = await readSharedSeedWatermarkV3(store);
  if (existing) {
    const existingMs = Date.parse(existing.effectiveAt);
    if (existingMs > nextMs) return false;
    const sameIds =
      existing.manifestReportIds.length === sortedIds.length &&
      existing.manifestReportIds.every((id, idx) => id === sortedIds[idx]);
    const sameDigests =
      JSON.stringify(existing.manifestReportDigests ?? null) === JSON.stringify(normalizedDigests ?? null);
    if (existingMs === nextMs && sameIds && sameDigests) {
      // Ensure the immutable generation key exists during migration from legacy-only state.
      const existingGen = await store.getJson(generationKey).catch(() => null);
      if (existingGen !== null) return true;
    }
  }
  try {
    await store.putJson(generationKey, payload);
    // Best-effort legacy-key sync for rolling deployments where older binaries
    // only read `v3/meta/seed-manifest-watermark.json`.
    const latestAfterGen = await readSharedSeedWatermarkV3(store);
    // A newer publisher may have won while this PUT was in flight. Our
    // immutable object exists but cannot qualify the old index for serving.
    if (latestAfterGen && Date.parse(latestAfterGen.effectiveAt) > nextMs) return false;
    await store.putJson(SEED_MANIFEST_WATERMARK_BLOB_KEY_V3, payload).catch(() => {});
    return true;
  } catch {
    return false;
  }
}

/**
 * Layered blob store: all mutations go strictly to `primary` (R2 or writable FS),
 * while reads check `primary` first and fall back to `fallbackReadOnly` (committed seed files).
 */
export function createLayeredBlobStoreV3(
  primary: BlobStoreV3,
  fallbackReadOnly: BlobStoreV3,
  options?: { shouldSuppressFallback?: (key: string) => Promise<boolean> }
): BlobStoreV3 {
  const first = primary.binaryBackend;
  const second = fallbackReadOnly.binaryBackend;
  return {
    binaryBackend: first === "none" ? second : second === "none" || first === second ? first : undefined,
    async putJson(key, body, signal) {
      await primary.putJson(key, body, signal);
    },
    async getJson(key, signal) {
      const primaryHit = await primary.getJson(key, signal);
      // Maintenance reads only the store being swept, never the seed fallback.
      if (signal || primaryHit !== null) return primaryHit;
      if (await options?.shouldSuppressFallback?.(key)) return null;
      return fallbackReadOnly.getJson(key);
    },
    async putBinary(key, bytes, contentType) {
      await primary.putBinary(key, bytes, contentType);
    },
    async getBinary(key) {
      const primaryHit = await primary.getBinary(key);
      if (primaryHit !== null) return primaryHit;
      return fallbackReadOnly.getBinary(key);
    },
    async delete(key, signal) {
      await primary.delete(key, signal);
    },
    ...(typeof primary.listKeys === "function"
      ? {
          listKeys(prefix: string, options?: { limit?: number; cursor?: string; startAfter?: string; signal?: AbortSignal }) {
            return primary.listKeys!(prefix, options);
          }
        }
      : {})
  };
}

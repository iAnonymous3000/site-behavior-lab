import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { Script } from "node:vm";
import ts from "@typescript/typescript6";
import {
  accountR2RemediationInventoryPage,
  EMPTY_R2_REMEDIATION_INVENTORY_USAGE,
  R2_REMEDIATION_INVENTORY_MAX_KEY_BYTES,
  R2_REMEDIATION_INVENTORY_MAX_OBJECTS,
  R2_REMEDIATION_INVENTORY_MAX_PAGES,
  R2_REMEDIATION_REPORT_MAX_BYTES,
  R2_REMEDIATION_SIDECAR_MAX_BYTES,
  R2RemediationDecodeError,
  R2RemediationResourceLimitError,
  readR2RemediationObjectText
} from "./r2-remediation-resource-limits";

test("R2 remediation rejects an oversized report before reading its body", async () => {
  let reads = 0;
  await assert.rejects(
    readR2RemediationObjectText(
      {
        size: R2_REMEDIATION_REPORT_MAX_BYTES + 1,
        async arrayBuffer() {
          reads += 1;
          return new ArrayBuffer(0);
        }
      },
      "report"
    ),
    (error: unknown) =>
      error instanceof R2RemediationResourceLimitError && error.resource === "report-object"
  );
  assert.equal(reads, 0);
});

test("R2 remediation rejects an oversized sidecar before reading its body", async () => {
  let reads = 0;
  await assert.rejects(
    readR2RemediationObjectText(
      {
        size: R2_REMEDIATION_SIDECAR_MAX_BYTES + 1,
        async arrayBuffer() {
          reads += 1;
          return new ArrayBuffer(0);
        }
      },
      "sidecar"
    ),
    (error: unknown) =>
      error instanceof R2RemediationResourceLimitError && error.resource === "sidecar-object"
  );
  assert.equal(reads, 0);
});

test("R2 remediation preserves exact-size valid UTF-8 reads", async () => {
  let reads = 0;
  const bytes = new TextEncoder().encode("{}");
  const arrayBuffer = async () => {
    reads += 1;
    return bytes.slice().buffer;
  };

  assert.equal(
    await readR2RemediationObjectText({ size: bytes.byteLength, arrayBuffer }, "report"),
    "{}"
  );
  assert.equal(
    await readR2RemediationObjectText({ size: bytes.byteLength, arrayBuffer }, "sidecar"),
    "{}"
  );
  assert.equal(reads, 2);
});

test("R2 remediation preserves a leading BOM for strict JSON rejection", async () => {
  const bytes = new Uint8Array([0xef, 0xbb, 0xbf, 0x7b, 0x7d]);
  for (const kind of ["report", "sidecar"] as const) {
    assert.equal(
      await readR2RemediationObjectText(
        { size: bytes.byteLength, async arrayBuffer() { return bytes.slice().buffer; } },
        kind
      ),
      "\uFEFF{}"
    );
  }
});

test("R2 remediation rejects invalid object sizes before reading", async () => {
  for (const size of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    let reads = 0;
    await assert.rejects(
      readR2RemediationObjectText(
        {
          size,
          async arrayBuffer() {
            reads += 1;
            return new ArrayBuffer(0);
          }
        },
        "report"
      ),
      R2RemediationResourceLimitError
    );
    assert.equal(reads, 0);
  }
});

test("R2 remediation rejects declared and returned byte-count disagreement", async () => {
  for (const kind of ["report", "sidecar"] as const) {
    await assert.rejects(
      readR2RemediationObjectText(
        { size: 1, async arrayBuffer() { return new Uint8Array([0x7b, 0x7d]).buffer; } },
        kind
      ),
      (error: unknown) =>
        error instanceof R2RemediationResourceLimitError &&
        error.resource === (kind === "report" ? "report-object" : "sidecar-object")
    );
  }
});

test("R2 remediation rejects malformed UTF-8 report and sidecar bytes", async () => {
  const malformed = new Uint8Array([0x7b, 0x22, 0x78, 0x22, 0x3a, 0x22, 0xc3, 0x28, 0x22, 0x7d]);
  for (const kind of ["report", "sidecar"] as const) {
    await assert.rejects(
      readR2RemediationObjectText(
        { size: malformed.byteLength, async arrayBuffer() { return malformed.slice().buffer; } },
        kind
      ),
      (error: unknown) => error instanceof R2RemediationDecodeError && error.kind === kind
    );
  }
});

test("R2 remediation inventory accounting preserves finite legitimate pages", () => {
  const first = accountR2RemediationInventoryPage(EMPTY_R2_REMEDIATION_INVENTORY_USAGE, [
    "reports/20260721-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.json",
    "reports/20260721-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.json.provenance.json"
  ]);
  const second = accountR2RemediationInventoryPage(first, ["reports/unknown"]);

  assert.deepEqual(second, {
    pages: 2,
    objects: 3,
    keyBytes: new TextEncoder().encode(
      "reports/20260721-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.json" +
        "reports/20260721-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.json.provenance.json" +
        "reports/unknown"
    ).byteLength
  });
});

test("R2 remediation inventory preserves the exact aggregate ceilings", () => {
  assert.deepEqual(
    accountR2RemediationInventoryPage(
      {
        pages: R2_REMEDIATION_INVENTORY_MAX_PAGES - 1,
        objects: R2_REMEDIATION_INVENTORY_MAX_OBJECTS - 1,
        keyBytes: R2_REMEDIATION_INVENTORY_MAX_KEY_BYTES - 1
      },
      ["x"]
    ),
    {
      pages: R2_REMEDIATION_INVENTORY_MAX_PAGES,
      objects: R2_REMEDIATION_INVENTORY_MAX_OBJECTS,
      keyBytes: R2_REMEDIATION_INVENTORY_MAX_KEY_BYTES
    }
  );
});

test("R2 remediation inventory fails closed at the page ceiling", () => {
  assert.throws(
    () =>
      accountR2RemediationInventoryPage(
        { pages: R2_REMEDIATION_INVENTORY_MAX_PAGES, objects: 0, keyBytes: 0 },
        []
      ),
    (error: unknown) =>
      error instanceof R2RemediationResourceLimitError && error.resource === "inventory-pages"
  );
});

test("R2 remediation inventory fails closed at the object ceiling", () => {
  assert.throws(
    () =>
      accountR2RemediationInventoryPage(
        { pages: 0, objects: R2_REMEDIATION_INVENTORY_MAX_OBJECTS, keyBytes: 0 },
        ["reports/next"]
      ),
    (error: unknown) =>
      error instanceof R2RemediationResourceLimitError && error.resource === "inventory-objects"
  );
});

test("R2 remediation inventory fails closed at the aggregate UTF-8 key-byte ceiling", () => {
  assert.throws(
    () =>
      accountR2RemediationInventoryPage(
        { pages: 0, objects: 0, keyBytes: R2_REMEDIATION_INVENTORY_MAX_KEY_BYTES - 1 },
        ["é"]
      ),
    (error: unknown) =>
      error instanceof R2RemediationResourceLimitError && error.resource === "inventory-key-bytes"
  );
});

test("the privileged remediation Worker wires every R2 body read and list page through the limits", async () => {
  const source = await readFile(path.join(process.cwd(), "cloudflare", "r2-remediation-worker.ts"), "utf8");

  assert.doesNotMatch(source, /\.(?:text|json|arrayBuffer)\s*\(/);
  assert.equal(source.match(/await readR2RemediationObjectText\(/g)?.length, 6);
  assert.match(source, /limit: R2_REMEDIATION_LIST_PAGE_SIZE/);
  assert.match(source, /usage = accountR2RemediationInventoryPage\(usage, pageKeys\);\s+keys\.push\(\.\.\.pageKeys\);/);
  assert.match(source, /seenCursors\.has\(nextCursor\)/);
  assert.match(
    source,
    /reportContents !== expectedReportWire \|\| sidecarContents !== expectedSidecarWire/
  );
});

test("a blocked R2 preflight counts unreadable expired objects privately and never applies", async () => {
  // Importing Worker globals into the unit TS program changes DOM types.
  // Execute the real entry point with the same compiled lib modules instead.
  const source = await readFile("cloudflare/r2-remediation-worker.ts", "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2018 }
  });
  const exports: { default?: { fetch(request: Request, env: unknown): Promise<Response> } } = {};
  new Script(`(function (require, exports) { ${outputText}\n})`).runInThisContext()(require, exports);
  const worker = exports.default;
  assert.ok(worker);
  const report = (n: string) => "reports/20260601-" + n.repeat(32) + ".json";
  const objects = new Map([
    [report("a"), new Uint8Array([255])],
    [report("b"), new Uint8Array([123, 125])],
    [report("b") + ".provenance.json", new Uint8Array([254])],
    [report("c"), new Uint8Array()],
    ["reports/_retention-debt/private-marker", new Uint8Array()]
  ]);
  let writes = 0;
  const bucket = {
    list: async () => ({ objects: [...objects.keys()].map((key) => ({ key })), truncated: false }),
    get: async (key: string) => {
      const bytes = objects.get(key)!;
      return {
        key, size: bytes.length || Number.MAX_SAFE_INTEGER, arrayBuffer: async () => bytes.buffer,
        uploaded: new Date(0), customMetadata: { "created-at": new Date(0).toISOString(), "expires-at": new Date(1).toISOString() }
      };
    },
    put: async () => { writes++; }
  };
  const token = "fixture-".repeat(6);
  for (const apply of [false, true]) {
    const response = await worker.fetch(new Request("https://local.invalid/" + (apply ? "apply" : ""), {
      method: apply ? "POST" : "GET", headers: { authorization: "Bearer " + token }
    }), { REPORTS: bucket, SITE_BEHAVIOR_LAB_R2_REMEDIATION_APPLY_TOKEN: token });
    assert.equal(response.status, apply ? 409 : 200);
    const wire = await response.text();
    assert.doesNotMatch(wire, /20260601-|reports\/|private-marker/);
    const receipt = JSON.parse(wire);
    assert.equal(receipt.ready, false);
    assert.deepEqual(receipt.issueCounts, {
      "report-invalid-utf8": 1, "sidecar-invalid-utf8": 1, "report-object-resource-limit": 1, "retention-cleanup-pending": 1
    });
  }
  assert.equal(writes, 0);
});

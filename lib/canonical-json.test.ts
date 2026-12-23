import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { CANONICALIZATION_VERSION, canonicalJson, publicReportDigest } from "./canonical-json";

test("canonical JSON refuses sparse arrays and non-record objects", () => {
  for (const input of [new Date(0), new Map(), new Set(), Array(2)]) {
    assert.throws(() => canonicalJson({ input }), /plain JSON object|undefined array element/);
  }
  assert.equal(canonicalJson(Object.assign(Object.create(null), { n: 1 })), '{"n":1}');
});

test("canonical JSON sorts keys, strips whitespace, and is stable across formatting", () => {
  const a = { b: 1, a: { d: [1, 2], c: "x" } };
  const b = { a: { c: "x", d: [1, 2] }, b: 1 };
  assert.equal(canonicalJson(a), '{"a":{"c":"x","d":[1,2]},"b":1}');
  assert.equal(canonicalJson(a), canonicalJson(b));
  // A pretty-printed committed report and a compact R2 object digest identically.
  assert.equal(publicReportDigest(JSON.parse(JSON.stringify(a, null, 2))), publicReportDigest(b));
});

test("strings normalize to NFC so byte-different composed forms digest identically", () => {
  const composed = "café";
  const decomposed = "café";
  assert.notEqual(composed, decomposed);
  assert.equal(canonicalJson({ v: composed }), canonicalJson({ v: decomposed }));
});

test("ASCII fast path retains control escaping and all non-ASCII normalization cases", () => {
  const strings = Array.from({ length: 128 }, (_, n) => String.fromCharCode(n));
  strings.push("\u0080", "e\u0301", "\u1100\u1161", "😀", "\ud800", "\udfff", "\u2028\u2029");
  for (const text of strings) {
    assert.equal(canonicalJson(text), JSON.stringify(text.normalize("NFC")));
  }
  // Canonical key order is lexical, including keys JSON.stringify itself
  // would reorder numerically. Faster native serialization must not change it.
  assert.equal(canonicalJson({ "2": "b", "10": "a", "1": "z" }), '{"1":"z","10":"a","2":"b"}');
});

test("object keys must already be NFC; colliding and non-normalized keys are refused", () => {
  const composed = "caf\u00e9";
  const decomposed = "cafe\u0301";
  assert.notEqual(composed, decomposed);
  assert.equal(decomposed.normalize("NFC"), composed);

  // COLLISION. Two distinct own properties that normalize to one member name.
  // Normalizing at emit produced an object carrying that name twice, which
  // parseStrictJson rejects on the way back in, so the digest was taken over
  // bytes nothing could reparse.
  assert.throws(
    () => canonicalJson({ [composed]: 1, [decomposed]: 2 }),
    /object key is not NFC-normalized/
  );

  // ORDER. A non-NFC key alone is refused too: keys sorted before
  // normalization and emitted after it, so this key sorted under one string
  // and emitted as another, and two objects with identical logical content
  // digested differently depending on which form the caller happened to hold.
  assert.throws(() => canonicalJson({ [decomposed]: 1 }), /object key is not NFC-normalized/);

  // Already-NFC keys are unaffected, non-ASCII included, and what canonicalJson
  // accepts always reparses to the same members it was given.
  assert.equal(canonicalJson({ [composed]: 1 }), `{"${composed}":1}`);
  assert.deepEqual(JSON.parse(canonicalJson({ [composed]: 1, b: 2 })), { [composed]: 1, b: 2 });
});

test("undefined members are omitted; an absent and an undefined field digest identically", () => {
  assert.equal(canonicalJson({ a: 1, b: undefined }), canonicalJson({ a: 1 }));
});

test("non-JSON values are rejected loudly, never coerced", () => {
  assert.throws(() => canonicalJson({ v: Number.NaN }), /non-finite number/);
  assert.throws(() => canonicalJson({ v: [1, undefined, 2] }), /undefined array element/);
  assert.throws(() => canonicalJson({ v: () => 1 }), /unsupported function/);
});

test("repeated keys retain their encoding, values and full failure paths", () => {
  const value = { rows: [{ "quote\"": "e\u0301", n: 1 }, { "quote\"": "second", n: 2 }] };
  assert.equal(canonicalJson(value), '{"rows":[{"n":1,"quote\\\"":"é"},{"n":2,"quote\\\"":"second"}]}');
  value.rows[0].n = 3;
  assert.equal(canonicalJson(value), '{"rows":[{"n":3,"quote\\\"":"é"},{"n":2,"quote\\\"":"second"}]}');
  assert.throws(() => canonicalJson({ rows: [{ n: 1 }, { n: NaN }] }), /non-finite number at \$\.rows\.1\.n$/);
  assert.throws(() => canonicalJson({ rows: [[], [undefined]] }), /undefined array element at \$\.rows\.1\.0$/);
});

test("large key vocabularies retain canonical order and NFC rejection", () => {
  const entries = Array.from({ length: 300 }, (_, index) => [`k${String(index).padStart(3, "0")}`, index] as const);
  const value = Object.fromEntries([...entries].reverse());
  const expected = `{${entries.map(([key, n]) => `"${key}":${n}`).join(",")}}`;
  assert.equal(canonicalJson(value), expected);
  assert.throws(() => canonicalJson({ ...value, "z\u0301": 1 }), /object key is not NFC-normalized/);
});

test("the canonicalization version is pinned; changing the rules must change it", () => {
  assert.equal(CANONICALIZATION_VERSION, "canon-v1");
  // A frozen digest of a fixed value. Every committed provenance sidecar
  // carries a publicDigest produced by these exact rules, so a silent change
  // to the canonical form would orphan them; this literal fails first.
  assert.equal(
    publicReportDigest({ reportType: "single", schemaVersion: 1 }),
    "982655edf95cbd97825f20ad2f1fbd8b5ba9b299498fa248e5c6248d81810362"
  );
  assert.equal(
    publicReportDigest({ reportType: "single", schemaVersion: 1 }),
    publicReportDigest({ schemaVersion: 1, reportType: "single" })
  );
  assert.equal(canonicalJson({ z: true, a: null }), '{"a":null,"z":true}');
});

test("exactly one module defines the canonicalizer", async () => {
  // This repository's recurring defect is one contract restated in two files,
  // each with its own passing tests. A second canonicalJson existed in
  // lib/scan-report-v2-fingerprints.ts and silently disagreed on non-finite
  // numbers and undefined array elements, either of which digests two
  // different states identically. Keep the definition singular.
  const roots = ["lib", "scripts", "cloudflare", "app"];
  const definition = /(?:export\s+)?(?:async\s+)?function\s+canonicalJson\b|(?:const|let|var)\s+canonicalJson\s*=/;
  const definingFiles: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const entryPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(entryPath);
      } else if (/\.(ts|tsx|mjs|js)$/.test(entry.name)) {
        if (definition.test(await readFile(entryPath, "utf8"))) definingFiles.push(entryPath);
      }
    }
  };
  for (const root of roots) await walk(path.join(process.cwd(), root));
  assert.deepEqual(
    definingFiles.map((file) => path.relative(process.cwd(), file)).sort(),
    ["lib/canonical-json.ts"]
  );
});

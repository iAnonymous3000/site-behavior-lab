import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import {
  CORPUS_REPORT_PREFIX_V3, EXPIRING_RETENTION_BLOB_PREFIX_V3, SEED_MANIFEST_WATERMARK_PREFIX_V3,
  SHARE_REPORT_PREFIX_V3, pdfBlobKeyV3
} from "./v3/storage/blob-store";

const { validateReportsLifecycleRules, validateV3LifecycleRules } =
  require(path.resolve("scripts/r2-lifecycle-lib.mjs"));

const deletion = (prefix: string, days = 8) => ({
  id: "expiry", conditions: { prefix }, enabled: true,
  deleteObjectsTransition: { condition: { type: "Age", maxAge: days * 86_400 } }
});

test("production lifecycle readback requires backstops and excludes evidence, watermarks and cleanup records", () => {
  const legacy = deletion("reports/");
  const share = deletion("v3/reports/");
  const pdf = deletion("v3/pdfs/");
  const rules = [legacy, share, pdf];
  assert.equal(validateReportsLifecycleRules([legacy]).ok, true, "legacy verdict stays reproducible");
  assert.equal(validateV3LifecycleRules([legacy]).ok, false);
  assert.equal(validateV3LifecycleRules(rules).ok, true);
  assert.equal(share.conditions.prefix, SHARE_REPORT_PREFIX_V3);
  assert.ok(pdfBlobKeyV3("20261219-1234567890abcdef").startsWith(pdf.conditions.prefix));
  for (const prefix of ["", "v3/", "v3/rep", "v3/reports/2", "v3/pdfs/", "v3/corpus/",
    CORPUS_REPORT_PREFIX_V3, SEED_MANIFEST_WATERMARK_PREFIX_V3, EXPIRING_RETENTION_BLOB_PREFIX_V3]) {
    assert.equal(validateV3LifecycleRules([...rules, deletion(prefix, 30)]).ok, false, prefix);
    assert.equal(validateV3LifecycleRules([...rules, { ...deletion(prefix), enabled: false }]).ok, true);
  }
  for (const invalid of [
    [pdf], [share], [deletion(SHARE_REPORT_PREFIX_V3, 7), pdf],
    [...rules, { enabled: true, deleteObjectsTransition: "unknown" }],
    [share, { ...pdf, deleteObjectsTransition: { condition: { type: "Date" } } }]
  ]) assert.equal(validateV3LifecycleRules(invalid).ok, false);
});

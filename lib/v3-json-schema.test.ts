import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import Ajv from "ajv";
import { createGenerator } from "ts-json-schema-generator";
import { makeSyntheticReportV3 } from "./v3-test-fixtures";
import type { ScanReportV3 } from "./v3/schema";
import { toPublicScanReportV3 } from "./v3/public-report";

const wire = readFileSync("public/schemas/scan-report.v3.schema.json", "utf8");
const validate = new Ajv({ strict: true }).compile<ScanReportV3>(JSON.parse(wire));

test("the published v3 schema matches the producer type and keeps the historical alias on v2 r2", () => {
  const schema = createGenerator({
    path: path.resolve("lib/v3/schema.ts"),
    type: "ScanReportV3",
    skipTypeCheck: true,
    additionalProperties: false,
    topRef: true
  }).createSchema("ScanReportV3");
  const generated = { $id: "https://sitebehavior.org/schemas/scan-report.v3.schema.json", ...schema };
  assert.equal(wire, JSON.stringify(generated, null, 2) + "\n");
  assert.equal(readFileSync("public/scan-report.schema.json", "utf8"),
    readFileSync("public/schemas/scan-report.v2.r2.schema.json", "utf8"));
});

test("the v3 schema checks producer JSON and published projections", () => {
  const report = JSON.parse(JSON.stringify(makeSyntheticReportV3()));
  assert.ok(validate(report), JSON.stringify(validate.errors));
  const { reports } = JSON.parse(readFileSync("public/v3/manifest.json", "utf8"));
  assert.ok(reports.length);
  for (const { reportId } of reports) {
    assert.match(reportId, /^\d{8}-[a-f0-9]{16,64}$/);
    const raw = JSON.parse(readFileSync(`public/v3/reports/${reportId}.json`, "utf8"));
    assert.ok(validate(raw), reportId);
    assert.ok(validate(JSON.parse(JSON.stringify(toPublicScanReportV3(raw)))), reportId);
  }
});

test("the v3 schema rejects incomplete visits, type changes, unknown properties and other generations", () => {
  const report = makeSyntheticReportV3();
  assert.equal(validate({ ...report, schemaVersion: 2 }), false);
  assert.equal(validate({ ...report, comparisonArms: [{}] }), false);
  assert.equal(validate({ ...report, leadArm: { ...report.leadArm, network: null } }), false);
  assert.equal(validate({ ...report, provenance: { ...report.provenance, extra: true } }), false);
  assert.equal(validate({ ...report, comparisons: undefined }), false);
});

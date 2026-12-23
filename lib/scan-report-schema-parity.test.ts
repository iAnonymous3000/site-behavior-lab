/**
 * Differential harness (docs/scan-report-v2-rfc.md, 10.3): the hand-written
 * runtime validator and the generated JSON Schema agree on the structural
 * cases below. Some numeric and string constraints are runtime-only even
 * where JSON Schema could express them. Regeneration must stay byte-exact.
 *
 * Two mutant classes, kept separate on purpose:
 * - STRUCTURAL: expressible in JSON Schema (unknown keys, missing required
 *   fields, enum/const violations). Runtime and Ajv must BOTH reject.
 * - RUNTIME-ONLY: constraints absent from the published schema, including
 *   cross-field consistency, canonical timestamps and selected ranges.
 *   Check that the reader rejects these cases even when Ajv accepts them.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import Ajv from "ajv";
import { createGenerator } from "ts-json-schema-generator";
import {
  makeDescriptiveComparisonReportV2,
  makeEphemeralSingleReport,
  makeInterventionComparisonReportV2,
  makePublicSingleReportV2,
  makeTemporalComparisonReportV2
} from "./scan-report-v2-fixtures";
import { isPublicScanReportV2 } from "./scan-report-v2-validation";
import { readStoredScanReport } from "./scan-report-reader";

const rootDir = process.cwd();
const SCHEMA_ID = "https://sitebehavior.org/schemas/scan-report.v2.r1.schema.json";

// Keep in sync with scripts/build-schema.mjs (ESM, not importable from this
// CJS-compiled test); the drift test below fails if the two ever diverge in
// output.
function generateSchema(): Record<string, unknown> {
  const schema = createGenerator({
    path: path.join(rootDir, "lib", "scan-report-v2.ts"),
    type: "PublicScanReportV2",
    skipTypeCheck: true,
    additionalProperties: false,
    topRef: true
  }).createSchema("PublicScanReportV2");
  return { $id: SCHEMA_ID, ...schema } as Record<string, unknown>;
}

const generated = generateSchema();
const ajv = new Ajv({ strict: false, allowUnionTypes: true });
const validateWithSchema = ajv.compile(generated);

function mutate<T>(fixture: T, apply: (draft: T) => void): T {
  const draft = structuredClone(fixture);
  apply(draft);
  return draft;
}

type AnyRecord = Record<string, any>;

test("the committed schema files equal a fresh generation from the types", () => {
  const committed = JSON.parse(readFileSync(path.join(rootDir, "public", "schemas", "scan-report.v2.r1.schema.json"), "utf8"));
  assert.deepEqual(committed, generated, "run `npm run build:schema` and commit the result");
  // r1 remains immutable and revision-addressable after the stable alias moves
  // to r2. Guard against accidentally repointing the alias back to historical
  // r1; the r2 parity harness pins its exact current bytes.
  const aliasBytes = readFileSync(path.join(rootDir, "public", "scan-report.schema.json"));
  const revisionedBytes = readFileSync(path.join(rootDir, "public", "schemas", "scan-report.v2.r1.schema.json"));
  assert.equal(aliasBytes.equals(revisionedBytes), false, "the stable alias must not point back to historical r1");
});

// THE r1 freeze, executable (RFC 10.2). This pin includes the 2026-07-14
// numeric-domain validator-parity backport; new shapes still belong in a new
// revision's schema file.
const R1_SCHEMA_SHA256 = "018584cefeebedfe2d17ba0117216257865637fc23ba7aafbf2092fee2898821";

test("the published r1 schema file is frozen byte-for-byte", () => {
  const bytes = readFileSync(path.join(rootDir, "public", "schemas", "scan-report.v2.r1.schema.json"));
  assert.equal(createHash("sha256").update(bytes).digest("hex"), R1_SCHEMA_SHA256);
});

test("every valid fixture passes both the runtime validator and the generated schema", () => {
  const fixtures = [
    makePublicSingleReportV2(),
    makeInterventionComparisonReportV2(),
    makeTemporalComparisonReportV2(),
    makeDescriptiveComparisonReportV2()
  ];
  for (const fixture of fixtures) {
    assert.equal(isPublicScanReportV2(fixture), true);
    assert.equal(
      validateWithSchema(fixture),
      true,
      `schema rejected a valid fixture: ${JSON.stringify(validateWithSchema.errors?.slice(0, 3))}`
    );
  }
});

test("structural mutants are rejected by BOTH validators", () => {
  const structuralMutants: Array<[string, unknown]> = [
    ["ephemeral block at the root", makeEphemeralSingleReport()],
    ["unknown root key", mutate(makePublicSingleReportV2(), (draft) => ((draft as AnyRecord).extra = 1))],
    [
      "unknown key inside a request record",
      mutate(makePublicSingleReportV2(), (draft) => ((draft.run.evidence.requests[0] as AnyRecord).rawHeaders = { cookie: "SECRET" }))
    ],
    [
      "unknown key under diff",
      mutate(makeInterventionComparisonReportV2(), (draft) => ((draft.diff.families["raw-counts"] as AnyRecord).screenshot = "SECRET"))
    ],
    ["missing required run block", mutate(makePublicSingleReportV2(), (draft) => delete (draft.run as AnyRecord).summary)],
    [
      "missing detector ledger entry",
      mutate(makePublicSingleReportV2(), (draft) => delete (draft.run.detectors as AnyRecord)["cname-uncloaking"])
    ],
    ["enum violation on shields condition", mutate(makePublicSingleReportV2(), (draft) => (((draft.run.conditions as AnyRecord).shields = "on")))],
    ["schemaRevision const violation", mutate(makePublicSingleReportV2(), (draft) => (((draft as AnyRecord).schemaRevision = 2)))],
    ["quality status below HTTP range", mutate(makePublicSingleReportV2(), (draft) => (draft.run.qualityFacts.status = 99))],
    ["summary status above HTTP range", mutate(makePublicSingleReportV2(), (draft) => (draft.run.summary.status = 600))],
    ["fractional request status", mutate(makePublicSingleReportV2(), (draft) => (draft.run.evidence.requests[0].status = 200.5))],
    ["nonpositive request id", mutate(makePublicSingleReportV2(), (draft) => (draft.run.evidence.requests[0].id = 0))],
    ["fractional phase timing", mutate(makePublicSingleReportV2(), (draft) => (draft.run.phases[0].startedAtMs = 0.5))],
    ["fractional request timing", mutate(makePublicSingleReportV2(), (draft) => (draft.run.evidence.requests[0].startedAtMs = 0.5))],
    ["negative duration", mutate(makePublicSingleReportV2(), (draft) => (draft.run.summary.durationMs = -1))],
    [
      "verification smuggled onto a temporal experiment",
      mutate(makeTemporalComparisonReportV2(), (draft) => (((draft.experiment as AnyRecord).verification = {})))
    ]
  ];
  for (const [label, mutant] of structuralMutants) {
    assert.equal(isPublicScanReportV2(mutant), false, `runtime accepted structural mutant: ${label}`);
    assert.equal(validateWithSchema(mutant), false, `schema accepted structural mutant: ${label}`);
  }
});

test("runtime-only semantic mutants are rejected by the reader even though the schema accepts them", () => {
  const semanticMutants: Array<[string, unknown]> = [
    [
      "phase reference out of range",
      mutate(makePublicSingleReportV2(), (draft) => ((draft.run.evidence.requests[0] as AnyRecord).phaseId = 7))
    ],
    [
      "non-canonical timestamp",
      mutate(makePublicSingleReportV2(), (draft) => ((draft.run as AnyRecord).startedAt = "2026-07-09T10:00:00Z"))
    ],
    [
      "forged interventionVerified",
      mutate(makeInterventionComparisonReportV2(), (draft) => {
        if (draft.experiment.kind === "intervention") {
          draft.experiment.verification.variant.observed = null;
          draft.experiment.verification.variant.outcome = "inconclusive";
        }
      })
    ],
    [
      "forged diff delta",
      mutate(makeInterventionComparisonReportV2(), (draft) => {
        draft.diff.families["raw-counts"].metrics.totalRequests.delta = 999;
      })
    ],
    [
      "intervention with no condition delta on its axis",
      mutate(makeInterventionComparisonReportV2(), (draft) => {
        draft.variant.conditions.shields = "classification";
      })
    ]
  ];
  for (const [label, mutant] of semanticMutants) {
    const read = readStoredScanReport(mutant);
    assert.equal(read.ok, false, `reader accepted semantic mutant: ${label}`);
    // Pin the exact boundary of the published schema on these fixtures.
    assert.equal(validateWithSchema(mutant), true, `expected the schema to accept (runtime-only): ${label}`);
  }
});

test("the frozen r1 schema alone cannot validate counts and nonempty site identities", () => {
  for (const change of ["count", "domain"]) {
    const report = makePublicSingleReportV2();
    if (change === "count") report.run.summary.counts.totalRequests = -1;
    else report.run.subject.requested.registrableDomain = "";
    assert.equal(validateWithSchema(report), true, change);
    assert.equal(isPublicScanReportV2(report), false, change);
    assert.equal(readStoredScanReport(report).ok, false, change);
  }
});

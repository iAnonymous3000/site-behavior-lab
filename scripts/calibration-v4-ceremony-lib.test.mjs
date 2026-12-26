import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { gitFixtureEnv, removeFixtureTree, runFixtureGit } from "../lib/git-fixture.ts";
import { createHash, generateKeyPairSync } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  calibrationLabelPublicKeyIdentity,
  openCalibrationLabelSourceEnvelope
} from "./calibration-label-source-envelope-lib.mjs";
import {
  describeAuthenticatedCalibrationCommitments,
  validateCalibrationLabelCommitmentGithubMetadata
} from "./calibration-label-sources-lib.mjs";
import {
  CALIBRATION_V4_PILOT_LABEL_WORKFLOW_PATH,
  canonicalPrettyJson,
  canonicalizeCalibrationValue,
  sha256Hex
} from "./calibration-study-lib.mjs";
import {
  V4_REFERENCE_TASK_KIND,
  buildV4FrameTasksArtifact,
  buildV4PilotLabelingAuthorization,
  buildV4ResolvedLabelsArtifact,
  computeV4PilotSizingArtifact,
  deepValidateV4StudyIdentity,
  parseV4FrameTasksBytes,
  revealAuthenticatedV4LabelBatches,
  revealAuthenticatedV4PilotLabelBatches,
  sealV4LabelBatch,
  validateV4PilotLabelingAuthorization,
  validateV4ResolvedLabelsArtifact,
  verifyV4TaskBytes
} from "./calibration-v4-ceremony-lib.mjs";
import {
  V4_LABEL_BATCH_SCHEMA_VERSION,
  assembleV4ReferenceCases,
  padV4LabelBatch,
  validateV4LabelBatch
} from "./calibration-v4-labels-lib.mjs";

const fixtureRoots = new Set();
function temporaryRoot(prefix) {
  const root = mkdtempSync(path.join(tmpdir(), prefix));
  fixtureRoots.add(root);
  return root;
}
afterEach(() => {
  for (const root of fixtureRoots) removeFixtureTree(root);
  fixtureRoots.clear();
});

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
const requireFromHere = createRequire(import.meta.url);

const sha = (value) => createHash("sha256").update(value).digest("hex");
const CANDIDATE = "d".repeat(40);
const STUDY = "cname-uncloaking-v4-ceremony-test";
const DETECTOR = "cname-uncloaking";
const PROTOCOL = "cname-independent-v1";

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const keyId = calibrationLabelPublicKeyIdentity(publicKeyPem).keyId;

test("a public key file can contain only its canonical public PEM", () => {
  for (const pem of [privateKeyPem, publicKeyPem + privateKeyPem, privateKeyPem + publicKeyPem, publicKeyPem + "extra"]) {
    assert.throws(() => calibrationLabelPublicKeyIdentity(pem), /SPKI public key PEM/);
  }
});

const PROTOCOL_BYTES = "# fixture labeling protocol\n";
const PROTOCOL_SHA = createHash("sha256").update(PROTOCOL_BYTES).digest("hex");
// The pinned definitions are REAL bytes the reviewer instrument can be run
// against, not opaque digests: the pipeline test writes exactly these files,
// so the frame's pins and the worksheet's recorded digests agree the way they
// must agree in the ceremony.
const FIXTURE_TRACKER_BYTES = "# fixture tracker definition\ntracker.example\n";
const FIXTURE_PSL_BYTES = "// fixture public suffix list\nexample\n";
const FIXTURE_PINS = {
  trackerDefinition: {
    provider: "fixture-trackers",
    permanentId: "FIXTURE-TRACKERS-1",
    url: "https://pins.fixture.example/trackers",
    sha256: sha(FIXTURE_TRACKER_BYTES)
  },
  publicSuffixDefinition: {
    provider: "fixture-suffixes",
    permanentId: "FIXTURE-SUFFIXES-1",
    url: "https://pins.fixture.example/suffixes",
    sha256: sha(FIXTURE_PSL_BYTES)
  }
};

function builtFrame(cases = [
  { caseId: "case-0001", url: "https://alpha-news.example/" },
  { caseId: "case-0002", url: "https://beta-news.example/" }
]) {
  return buildV4FrameTasksArtifact({
    studyId: STUDY,
    detector: DETECTOR,
    candidateCommit: CANDIDATE,
    referenceProtocolId: PROTOCOL,
    referenceProtocolSha256: PROTOCOL_SHA,
    externalDefinitions: FIXTURE_PINS,
    cases
  });
}

function batchFor(built, role, values, who) {
  return padV4LabelBatch({
    schemaVersion: V4_LABEL_BATCH_SCHEMA_VERSION,
    artifactKind: "site-behavior-detector-calibration-label-batch-source",
    role,
    studyId: STUDY,
    detector: DETECTOR,
    candidateCommit: CANDIDATE,
    referenceProtocolId: PROTOCOL,
    frameTasksSha256: built.frameTasksSha256,
    cases: built.frameTasks.cases.map((entry, index) => ({
      caseId: entry.caseId,
      value: values[index],
      // Each reviewer's evidence is their OWN: distinct digests must be
      // acceptable end to end (the v3 byte-identity rule is forbidden here).
      evidence: {
        sha256: sha(`${who}:${entry.caseId}`),
        provenance: `har://${who}/${entry.caseId}`
      }
    }))
  }, built.frameTasks);
}

function commitmentEntryFor(built, role, values, actor, createdAt) {
  const batchBytes = canonicalPrettyJson(batchFor(built, role, values, actor));
  const sealed = sealV4LabelBatch({
    batchBytes,
    frameTasks: built.frameTasks,
    taskBytesByCaseId: built.taskBytesByCaseId,
    role,
    reviewerLogin: actor,
    publicKeyPem,
    keyId
  });
  return {
    metadata: {
      actor,
      artifactCreatedAt: createdAt,
      runId: 1000 + actor.length,
      runAttempt: 1,
      headSha: "e".repeat(40),
      artifactId: 2000 + actor.length,
      artifactName: `site-behavior-calibration-label-commitment-${role}-${STUDY}-1-1`,
      archiveSha256: sha(`archive:${actor}`)
    },
    commitment: {
      role,
      source: { commit: "f".repeat(40), tree: "b".repeat(40), path: `calibration-labels/${STUDY}/sources.json`, sha256: sha(actor) },
      keyId,
      envelopeSha256: sha256Hex(canonicalPrettyJson(sealed.envelope)),
      envelope: sealed.envelope
    }
  };
}

function rosterFor(commitments) {
  const { authenticatedCommitments, commitmentSetSha256 } =
    describeAuthenticatedCalibrationCommitments(commitments);
  return {
    authorizationPath: `calibration/${STUDY}/label-roster-authorization.json`,
    authorizationSha256: sha("authorization"),
    selectionLedgerPath: `calibration/${STUDY}/roster-selection-ledger.json`,
    selectionLedgerSha256: sha("selection"),
    candidateCommit: CANDIDATE,
    carrierCommit: "c".repeat(40),
    authenticatedCommitments,
    commitmentSetSha256
  };
}

const BOUNDARIES = {
  acquisitionRunStartedAt: "2026-08-24T12:00:00.000Z",
  acquisitionJobStartedAt: "2026-08-24T12:05:00.000Z"
};
const BEFORE = "2026-08-22T00:00:00.000Z";

test("frame tasks build canonically, bind by digest, and refuse non-subject URLs", () => {
  const built = builtFrame();
  assert.equal(built.frameTasks.cases.length, 2);
  assert.equal(built.frameTasksSha256, sha256Hex(built.frameTasksBytes));
  for (const [caseId, bytes] of built.taskBytesByCaseId) {
    const parsed = JSON.parse(bytes);
    assert.equal(bytes, canonicalPrettyJson(parsed));
    assert.equal(parsed.artifactKind, V4_REFERENCE_TASK_KIND);
    assert.equal(parsed.caseId, caseId);
    assert.equal(
      built.frameTasks.cases.find((entry) => entry.caseId === caseId).taskSha256,
      sha256Hex(bytes)
    );
  }
  // Determinism: the same inputs produce the same bytes.
  assert.equal(builtFrame().frameTasksSha256, built.frameTasksSha256);
  // The file reader accepts only the canonical bytes: a re-serialized file
  // whose value-derived digest would disagree with its byte digest refuses.
  assert.equal(parseV4FrameTasksBytes(built.frameTasksBytes).studyId, STUDY);
  assert.throws(
    () => parseV4FrameTasksBytes(JSON.stringify(built.frameTasks)),
    /not canonical serialized JSON/
  );
  assert.throws(
    () => builtFrame([{ caseId: "case-0001", url: "http://insecure.example/" }]),
    /must use HTTPS/
  );
  assert.throws(
    () => builtFrame([{ caseId: "case-0001", url: "https://user:pw@x.example/" }]),
    /cannot carry credentials/
  );
  assert.throws(
    () =>
      builtFrame([
        { caseId: "case-0001", url: "https://a.example/" },
        { caseId: "case-0001", url: "https://b.example/" }
      ]),
    /duplicate frame case/
  );
  // caseIds become file names; anything path-shaped is refused.
  for (const evil of ["../escape", "a/b", ".hidden", "a..b"]) {
    assert.throws(
      () => builtFrame([{ caseId: evil, url: "https://a.example/" }]),
      /not a safe file-name token/
    );
  }
});

test("task-byte verification is exact: a flipped byte, a missing task, or a foreign identity refuses", () => {
  const built = builtFrame();
  assert.equal(
    verifyV4TaskBytes({ frameTasks: built.frameTasks, taskBytesByCaseId: built.taskBytesByCaseId }),
    built.frameTasks
  );
  const flipped = new Map(built.taskBytesByCaseId);
  flipped.set("case-0001", flipped.get("case-0001").replace("alpha", "alpha-tampered"));
  assert.throws(
    () => verifyV4TaskBytes({ frameTasks: built.frameTasks, taskBytesByCaseId: flipped }),
    /task bytes do not match the frame's taskSha256/
  );
  const missing = new Map(built.taskBytesByCaseId);
  missing.delete("case-0002");
  assert.throws(
    () => verifyV4TaskBytes({ frameTasks: built.frameTasks, taskBytesByCaseId: missing }),
    /coverage is exact/
  );
  // A task whose bytes digest correctly for ANOTHER frame's header cannot
  // satisfy this frame: identity fields are inside the digested bytes.
  const foreign = buildV4FrameTasksArtifact({
    studyId: "another-study",
    detector: DETECTOR,
    candidateCommit: CANDIDATE,
    referenceProtocolId: PROTOCOL,
    referenceProtocolSha256: PROTOCOL_SHA,
    externalDefinitions: FIXTURE_PINS,
    cases: [
      { caseId: "case-0001", url: "https://alpha-news.example/" },
      { caseId: "case-0002", url: "https://beta-news.example/" }
    ]
  });
  assert.throws(
    () =>
      verifyV4TaskBytes({
        frameTasks: built.frameTasks,
        taskBytesByCaseId: foreign.taskBytesByCaseId
      }),
    /task identity does not match the frame/
  );
  const notCanonical = new Map(built.taskBytesByCaseId);
  notCanonical.set(
    "case-0001",
    JSON.stringify(JSON.parse(notCanonical.get("case-0001")))
  );
  assert.throws(
    () => verifyV4TaskBytes({ frameTasks: built.frameTasks, taskBytesByCaseId: notCanonical }),
    /not canonical serialized JSON/
  );
});

test("sealing validates the batch and the tasks BEFORE encrypting, and round-trips", () => {
  const built = builtFrame();
  const good = canonicalPrettyJson(batchFor(built, "labeler", ["present", "uncertain"], "alice"));
  const sealed = sealV4LabelBatch({
    batchBytes: good,
    frameTasks: built.frameTasks,
    taskBytesByCaseId: built.taskBytesByCaseId,
    role: "labeler",
    reviewerLogin: "alice",
    publicKeyPem,
    keyId
  });
  const opened = openCalibrationLabelSourceEnvelope(sealed.envelope, privateKeyPem, {
    schemaVersion: 1,
    artifactKind: "site-behavior-detector-calibration-label-source-envelope",
    studyId: STUDY,
    detector: DETECTOR,
    role: "labeler",
    candidateCommit: CANDIDATE,
    reviewerLogin: "alice",
    algorithm: "rsa-oaep-sha256+a256gcm",
    keyId
  });
  assert.equal(opened.text, good);
  // Role mismatch refuses before any sealing.
  assert.throws(
    () =>
      sealV4LabelBatch({
        batchBytes: good,
        frameTasks: built.frameTasks,
        taskBytesByCaseId: built.taskBytesByCaseId,
        role: "tiebreaker",
        reviewerLogin: "alice",
        publicKeyPem,
        keyId
      }),
    /does not match the sealing role/
  );
  // A batch for OTHER frame bytes refuses at validation: the content binding.
  const otherBuilt = buildV4FrameTasksArtifact({
    studyId: STUDY,
    detector: DETECTOR,
    candidateCommit: CANDIDATE,
    referenceProtocolId: PROTOCOL,
    referenceProtocolSha256: PROTOCOL_SHA,
    externalDefinitions: FIXTURE_PINS,
    cases: [
      { caseId: "case-0001", url: "https://gamma-news.example/" },
      { caseId: "case-0002", url: "https://delta-news.example/" }
    ]
  });
  const otherBatch = canonicalPrettyJson(
    batchFor(otherBuilt, "labeler", ["present", "uncertain"], "alice")
  );
  assert.throws(
    () =>
      sealV4LabelBatch({
        batchBytes: otherBatch,
        frameTasks: built.frameTasks,
        taskBytesByCaseId: built.taskBytesByCaseId,
        role: "labeler",
        reviewerLogin: "alice",
        publicKeyPem,
        keyId
      }),
    /frameTasksSha256 does not match the frame-tasks artifact/
  );
  // Non-canonical plaintext bytes refuse even when the parsed VALUE passes
  // every check: the seal encrypts raw bytes, and formatting variance
  // would reopen the ciphertext length channel the padding closed.
  assert.throws(
    () =>
      sealV4LabelBatch({
        batchBytes: JSON.stringify(JSON.parse(good), null, 4),
        frameTasks: built.frameTasks,
        taskBytesByCaseId: built.taskBytesByCaseId,
        role: "labeler",
        reviewerLogin: "alice",
        publicKeyPem,
        keyId
      }),
    /canonical serialized JSON/
  );
  // Tampered task bytes refuse the seal outright: never seal against
  // unverified tasks.
  const tampered = new Map(built.taskBytesByCaseId);
  tampered.set("case-0001", tampered.get("case-0001").replace("alpha", "omega"));
  assert.throws(
    () =>
      sealV4LabelBatch({
        batchBytes: good,
        frameTasks: built.frameTasks,
        taskBytesByCaseId: tampered,
        role: "labeler",
        reviewerLogin: "alice",
        publicKeyPem,
        keyId
      }),
    /task bytes do not match/
  );
});

test("the v4 reveal composes the v3 custody rules, then feeds the untouched bridge", () => {
  const built = builtFrame();
  const commitments = [
    commitmentEntryFor(built, "labeler", ["present", "uncertain"], "alice", BEFORE),
    commitmentEntryFor(built, "labeler", ["present", "absent"], "bob", BEFORE),
    commitmentEntryFor(built, "tiebreaker", ["present", "absent"], "carol", BEFORE)
  ];
  const roster = rosterFor(commitments);
  let keyReads = 0;
  const revealed = revealAuthenticatedV4LabelBatches({
    roster,
    commitments,
    readPrivateKey: () => {
      keyReads += 1;
      return privateKeyPem;
    },
    candidate: { studyId: STUDY, detector: DETECTOR, labelSealingKey: { keyId } },
    candidateCommit: CANDIDATE,
    frameTasks: built.frameTasks,
    taskBytesByCaseId: built.taskBytesByCaseId,
    ...BOUNDARIES
  });
  assert.equal(keyReads, 1);
  assert.equal(revealed.labelerBatches.length, 2);
  assert.equal(revealed.tiebreakerBatch.labelerId, "github-carol");
  assert.equal(revealed.commitmentSetSha256, roster.commitmentSetSha256);
  // Reviewers supplied DIFFERENT evidence digests per case and the pipeline
  // accepted them: reintroducing the v3 byte-identity rule fails this test.
  const [a, b] = revealed.labelerBatches.map((entry) => entry.batch.cases[0].evidence.sha256);
  assert.notEqual(a, b);
  // The untouched bridge consumes the revealed batches directly.
  const cases = assembleV4ReferenceCases({
    frame: built.frameTasks,
    labelerBatches: revealed.labelerBatches,
    tiebreakerBatch: revealed.tiebreakerBatch
  });
  assert.equal(cases.get("case-0001").referenceSide.status, "known");
  assert.equal(cases.get("case-0001").referenceSide.value, "present");
  // Disagreement on case-0002 resolves to the tiebreaker's own value.
  assert.equal(cases.get("case-0002").referenceSide.status, "known");
  assert.equal(cases.get("case-0002").referenceSide.value, "absent");
  assert.equal(
    cases.get("case-0002").referenceSide.adjudication.status,
    "disagreement-resolved-by-blind-tiebreaker"
  );
});

test("reveal custody refusals fire BEFORE the key thunk is invoked", () => {
  const built = builtFrame();
  const commitments = [
    commitmentEntryFor(built, "labeler", ["present", "uncertain"], "alice", BEFORE),
    commitmentEntryFor(built, "labeler", ["present", "absent"], "bob", BEFORE),
    commitmentEntryFor(built, "tiebreaker", ["present", "absent"], "carol", BEFORE)
  ];
  const roster = rosterFor(commitments);
  const reveal = (overrides) => {
    let keyReads = 0;
    const input = {
      roster,
      commitments,
      readPrivateKey: () => {
        keyReads += 1;
        return privateKeyPem;
      },
      candidate: { studyId: STUDY, detector: DETECTOR, labelSealingKey: { keyId } },
      candidateCommit: CANDIDATE,
      frameTasks: built.frameTasks,
      taskBytesByCaseId: built.taskBytesByCaseId,
      ...BOUNDARIES,
      ...overrides
    };
    try {
      revealAuthenticatedV4LabelBatches(input);
      return { threw: null, keyReads };
    } catch (error) {
      return { threw: error.message, keyReads };
    }
  };

  // A commitment created ONE HOUR after the boundary: chronology refusal.
  const late = [
    commitments[0],
    commitments[1],
    commitmentEntryFor(built, "tiebreaker", ["present", "absent"], "carol", "2026-08-24T13:00:00.000Z")
  ];
  const lateResult = reveal({ commitments: late, roster: rosterFor(late) });
  assert.match(lateResult.threw, /must exist before the authenticated acquisition run and job start/);
  assert.equal(lateResult.keyReads, 0, "a custody failure must never cost an envelope its secrecy");

  // A replayed ciphertext: uniqueness refusal, key untouched.
  const replayed = [commitments[0], { ...commitments[1], commitment: { ...commitments[0].commitment, role: "labeler" }, metadata: { ...commitments[1].metadata } }, commitments[2]];
  const replayResult = reveal({ commitments: replayed, roster: rosterFor(replayed) });
  assert.match(replayResult.threw, /cross-actor replay is forbidden/);
  assert.equal(replayResult.keyReads, 0);

  // A substituted commitment that authenticates and opens cleanly but was
  // never authorized: the revealed set must EXACTLY equal the roster.
  const substituted = [
    commitments[0],
    commitmentEntryFor(built, "labeler", ["absent", "absent"], "mallory", BEFORE),
    commitments[2]
  ];
  const substitutionResult = reveal({ commitments: substituted });
  assert.match(
    substitutionResult.threw,
    /do not exactly equal the pre-acquisition authorized roster/
  );
  assert.equal(substitutionResult.keyReads, 0);

  // Tampered task bytes refuse before the key.
  const tampered = new Map(built.taskBytesByCaseId);
  tampered.set("case-0001", tampered.get("case-0001").replace("alpha", "omega"));
  const taskResult = reveal({ taskBytesByCaseId: tampered });
  assert.match(taskResult.threw, /task bytes do not match/);
  assert.equal(taskResult.keyReads, 0);

  // A frame for a different candidate refuses before the key.
  const frameResult = reveal({ candidateCommit: "9".repeat(40) });
  assert.ok(frameResult.threw !== null);
  assert.equal(frameResult.keyReads, 0);

  // An absent or malformed boundary would make every NaN comparison false
  // and silently disable the chronology refusal: refused up front instead.
  const missingBoundary = reveal({ acquisitionRunStartedAt: undefined });
  assert.match(missingBoundary.threw, /must be an ISO-8601 UTC instant/);
  assert.equal(missingBoundary.keyReads, 0);
  const malformedBoundary = reveal({ acquisitionJobStartedAt: "yesterday" });
  assert.match(malformedBoundary.threw, /must be an ISO-8601 UTC instant/);
  assert.equal(malformedBoundary.keyReads, 0);
});

test("deep identity validation refuses release and design drift through ONE comparator home", () => {
  const calibration = requireFromHere(
    path.join(moduleDir, "..", "dist", "schema", "lib", "detector-calibration.js")
  );
  const legacy = requireFromHere(
    path.join(moduleDir, "..", "dist", "schema", "lib", "legacy-methodology.js")
  );
  const pkg = JSON.parse(readFileSync(path.join(moduleDir, "..", "package.json"), "utf8"));
  const runtime = {
    observer: "node-playwright",
    nodeVersion: pkg.engines.node,
    playwrightVersion: legacy.NODE_PLAYWRIGHT_VERSION,
    runtimeDigest: sha("runtime")
  };
  const release = calibration.currentDetectorCalibrationReleaseIdentity(
    DETECTOR,
    CANDIDATE,
    runtime
  );
  const design = {
    sampling: "simple-random",
    samplingFrame: `calibration/${STUDY}/frame-tasks.json`,
    samplingFrameDigest: sha("frame-tasks"),
    selectionProtocol: "seeded draw from the swept eligible pool",
    referenceProtocol: "independent reviewer capture and resolvers",
    referenceProtocolDigest: sha("reference-protocol"),
    adjudicationProtocol: "blind precommitted tiebreaker",
    adjudicationProtocolDigest: sha("adjudication-protocol"),
    measurementCondition: calibration.detectorCalibrationMeasurementCondition(DETECTOR),
    independentUnits: true,
    predictionBlindedToReference: true,
    referenceBlindedToPrediction: true
  };
  const study = Object.freeze({
    schemaVersion: 4,
    studyId: STUDY,
    detector: DETECTOR,
    release,
    design
  });
  const expectations = {
    expectedBuildCommit: CANDIDATE,
    expectedRuntimeDigest: runtime.runtimeDigest,
    expectedDesign: {
      samplingFrameSha256: sha("frame-tasks"),
      referenceProtocolSha256: sha("reference-protocol"),
      adjudicationProtocolSha256: sha("adjudication-protocol"),
      sampling: "simple-random",
      independentUnits: true,
      predictionBlindedToReference: true,
      referenceBlindedToPrediction: true
    }
  };
  assert.deepEqual(
    deepValidateV4StudyIdentity({ study, ...expectations }, calibration),
    []
  );
  // Release drift: the v3 vocabulary arrives verbatim from the ONE comparator.
  const drifted = deepValidateV4StudyIdentity(
    {
      study: { ...study, release: { ...release, buildCommit: "1".repeat(40) } },
      ...expectations
    },
    calibration
  );
  // The implementation digest is computed from the EXPECTED commit, so a
  // mutated release.buildCommit alone yields exactly one reason.
  assert.deepEqual(drifted, ["build-commit-mismatch"]);
  // Design drift, one reason per field.
  // EVERY design field drifts to exactly its own reason: deleting any one
  // comparison in the validator fails one of these.
  const designDrifts = [
    [{ samplingFrameDigest: sha("other") }, "sampling-frame-digest-mismatch"],
    [{ referenceProtocolDigest: sha("other") }, "reference-protocol-digest-mismatch"],
    [{ adjudicationProtocolDigest: sha("other") }, "adjudication-protocol-digest-mismatch"],
    [{ sampling: "census" }, "sampling-design-mismatch"],
    [{ independentUnits: false }, "independent-units-mismatch"],
    [{ predictionBlindedToReference: false }, "prediction-blinding-mismatch"],
    [{ referenceBlindedToPrediction: false }, "reference-blinding-mismatch"]
  ];
  for (const [drift, reason] of designDrifts) {
    assert.deepEqual(
      deepValidateV4StudyIdentity(
        { study: { ...study, design: { ...design, ...drift } }, ...expectations },
        calibration
      ),
      [reason]
    );
  }
  const conditionDrift = deepValidateV4StudyIdentity(
    {
      study: {
        ...study,
        design: {
          ...design,
          measurementCondition: { ...design.measurementCondition, gpcEnabled: true }
        }
      },
      ...expectations
    },
    calibration
  );
  assert.deepEqual(conditionDrift, ["measurement-condition-mismatch"]);
  // An absent expectation is a caller error, never a vacuous pass.
  assert.throws(
    () =>
      deepValidateV4StudyIdentity(
        {
          study,
          ...expectations,
          expectedDesign: { ...expectations.expectedDesign, samplingFrameSha256: undefined }
        },
        calibration
      ),
    /requires expectedDesign.samplingFrameSha256/
  );
  // Unknown detector: a precise refusal, not a digest over undefined.
  const unknown = deepValidateV4StudyIdentity(
    { study: { ...study, detector: "not-a-detector" }, ...expectations },
    calibration
  );
  assert.deepEqual(unknown, ["unknown detector not-a-detector; no canonical measurement arm exists"]);
});


function pilotBuilt() {
  return buildV4FrameTasksArtifact({
    studyId: `${STUDY}-prevalence-pilot`,
    detector: DETECTOR,
    candidateCommit: CANDIDATE,
    referenceProtocolId: PROTOCOL,
    referenceProtocolSha256: PROTOCOL_SHA,
    externalDefinitions: FIXTURE_PINS,
    cases: [
      { caseId: "pilot-alpha.example", url: "https://pilot-alpha.example/" },
      { caseId: "pilot-beta.example", url: "https://pilot-beta.example/" },
      { caseId: "pilot-gamma.example", url: "https://pilot-gamma.example/" }
    ]
  });
}

function pilotBatchFor(built, role, values, who) {
  return padV4LabelBatch({
    schemaVersion: V4_LABEL_BATCH_SCHEMA_VERSION,
    artifactKind: "site-behavior-detector-calibration-label-batch-source",
    role,
    studyId: built.frameTasks.studyId,
    detector: DETECTOR,
    candidateCommit: CANDIDATE,
    referenceProtocolId: PROTOCOL,
    frameTasksSha256: built.frameTasksSha256,
    cases: built.frameTasks.cases.map((entry, index) => ({
      caseId: entry.caseId,
      value: values[index],
      evidence: {
        sha256: sha(`${who}:${entry.caseId}`),
        provenance: `har://${who}/${entry.caseId}`
      }
    }))
  }, built.frameTasks);
}

function pilotCommitmentFor(built, role, values, actor, createdAt) {
  const batchBytes = canonicalPrettyJson(pilotBatchFor(built, role, values, actor));
  const sealed = sealV4LabelBatch({
    batchBytes,
    frameTasks: built.frameTasks,
    taskBytesByCaseId: built.taskBytesByCaseId,
    role,
    reviewerLogin: actor,
    publicKeyPem,
    keyId
  });
  return {
    metadata: {
      actor,
      artifactCreatedAt: createdAt,
      runId: 5000 + actor.length,
      runAttempt: 1,
      headSha: "e".repeat(40),
      artifactId: 6000 + actor.length,
      artifactName: `site-behavior-calibration-label-commitment-${role}-${built.frameTasks.studyId}-1-1`,
      archiveSha256: sha(`pilot-archive:${actor}`)
    },
    commitment: {
      role,
      source: {
        commit: "f".repeat(40),
        tree: "b".repeat(40),
        path: `calibration-labels/${built.frameTasks.studyId}/sources.json`,
        sha256: sha(actor)
      },
      keyId,
      envelopeSha256: sha256Hex(canonicalPrettyJson(sealed.envelope)),
      envelope: sealed.envelope
    }
  };
}

const CLOSE = "2026-08-23T00:00:00.000Z";

test("the pilot pipeline: close, reveal, resolve, and size from resolved labels only", () => {
  const built = pilotBuilt();
  const commitments = [
    pilotCommitmentFor(built, "labeler", ["present", "absent", "uncertain"], "alice", BEFORE),
    pilotCommitmentFor(built, "labeler", ["present", "absent", "absent"], "bob", BEFORE),
    pilotCommitmentFor(built, "tiebreaker", ["present", "absent", "uncertain"], "carol", BEFORE)
  ];
  const closed = buildV4PilotLabelingAuthorization({
    frameTasks: built.frameTasks,
    keyId,
    labelingClosedAt: CLOSE,
    commitments
  });
  assert.equal(validateV4PilotLabelingAuthorization(closed.authorization), closed.authorization);

  let keyReads = 0;
  const revealed = revealAuthenticatedV4PilotLabelBatches({
    authorizationBytes: closed.text,
    commitments,
    readPrivateKey: () => {
      keyReads += 1;
      return privateKeyPem;
    },
    candidate: {
      studyId: built.frameTasks.studyId,
      detector: DETECTOR,
      labelSealingKey: { keyId }
    },
    candidateCommit: CANDIDATE,
    frameTasks: built.frameTasks,
    taskBytesByCaseId: built.taskBytesByCaseId
  });
  assert.equal(keyReads, 1);
  assert.equal(revealed.labelerBatches.length, 2);
  assert.equal(revealed.tiebreakerBatch.labelerId, "github-carol");

  const resolved = buildV4ResolvedLabelsArtifact({
    frameTasks: built.frameTasks,
    labelerBatches: revealed.labelerBatches,
    tiebreakerBatch: revealed.tiebreakerBatch,
    commitmentSetSha256: revealed.commitmentSetSha256
  });
  assert.equal(resolved.artifact.commitmentSetSha256, revealed.commitmentSetSha256);
  // Resolved labels without their authorizing set digest are unanchored.
  assert.throws(
    () =>
      buildV4ResolvedLabelsArtifact({
        frameTasks: built.frameTasks,
        labelerBatches: revealed.labelerBatches,
        tiebreakerBatch: revealed.tiebreakerBatch
      }),
    /need the authorized commitmentSetSha256/
  );
  assert.equal(validateV4ResolvedLabelsArtifact(resolved.artifact), resolved.artifact);
  // The unknown-reason vocabulary is CLOSED: a future reason must be
  // adjudicated into the sizing rule before it can exist, or the sizing
  // denominator would silently shrink.
  assert.throws(
    () =>
      validateV4ResolvedLabelsArtifact({
        ...resolved.artifact,
        cases: resolved.artifact.cases.map((entry) =>
          entry.status === "unknown" ? { ...entry, reason: "reference-capture-lost" } : entry
        )
      }),
    /the closed vocabulary is exactly reference-label-uncertain/
  );
  // The artifact is a PURE projection of the bridge: unanimity stands, the
  // disagreement resolves to the tiebreaker's own tri-state, and a resolved
  // uncertain is UNKNOWN, never a class.
  const byCase = new Map(resolved.artifact.cases.map((entry) => [entry.caseId, entry]));
  assert.deepEqual(byCase.get("pilot-alpha.example"), {
    caseId: "pilot-alpha.example",
    status: "known",
    value: "present",
    resolvedBy: "unanimous",
    tiebreakerId: null,
    adjudicationSha256: null
  });
  assert.equal(byCase.get("pilot-beta.example").value, "absent");
  const gamma = byCase.get("pilot-gamma.example");
  assert.equal(gamma.status, "unknown");
  assert.equal(gamma.reason, "reference-label-uncertain");
  assert.equal(gamma.resolvedBy, "tiebreaker");
  assert.match(gamma.adjudicationSha256, /^[0-9a-f]{64}$/);
  // Direct-projection equality: rebuilding from the same batches is
  // byte-identical, so resolution has exactly one home.
  assert.equal(
    buildV4ResolvedLabelsArtifact({
      frameTasks: built.frameTasks,
      labelerBatches: revealed.labelerBatches,
      tiebreakerBatch: revealed.tiebreakerBatch,
      commitmentSetSha256: revealed.commitmentSetSha256
    }).text,
    resolved.text
  );

  // The sizing producer binds case for case: an alien roster with the right
  // COUNT but foreign caseIds refuses before anything is counted.
  const alien = {
    ...resolved.artifact,
    cases: resolved.artifact.cases.map((entry, index) => ({ ...entry, caseId: `alien-${index}.example` }))
  };
  assert.throws(
    () =>
      computeV4PilotSizingArtifact({
        resolvedLabelsBytes: `${JSON.stringify(alien, null, 2)}\n`,
        frameTasksBytes: built.frameTasksBytes,
        minimumPerClass: 100
      }),
    /case for case in frame order/
  );

  // Sizing consumes ONLY the artifacts. Three cases is below the pilot
  // minimum, so the producer must refuse: no prevalence estimate from a
  // toy pilot.
  assert.throws(
    () =>
      computeV4PilotSizingArtifact({
        resolvedLabelsBytes: resolved.text,
        frameTasksBytes: built.frameTasksBytes,
        minimumPerClass: 100
      }),
    /preregistered minimum of 100/
  );
});

test("pilot custody refusals: late commitments, substituted records, and free boundaries are impossible", () => {
  const built = pilotBuilt();
  const commitments = [
    pilotCommitmentFor(built, "labeler", ["present", "absent", "absent"], "alice", BEFORE),
    pilotCommitmentFor(built, "labeler", ["present", "absent", "absent"], "bob", BEFORE),
    pilotCommitmentFor(built, "tiebreaker", ["present", "absent", "absent"], "carol", BEFORE)
  ];
  // A commitment AFTER the close cannot even be authorized.
  const late = pilotCommitmentFor(built, "tiebreaker", ["present", "absent", "absent"], "carol", "2026-08-23T01:00:00.000Z");
  assert.throws(
    () =>
      buildV4PilotLabelingAuthorization({
        frameTasks: built.frameTasks,
        keyId,
        labelingClosedAt: CLOSE,
        commitments: [commitments[0], commitments[1], late]
      }),
    /must exist before the authorized labeling close/
  );
  const closed = buildV4PilotLabelingAuthorization({
    frameTasks: built.frameTasks,
    keyId,
    labelingClosedAt: CLOSE,
    commitments
  });
  const reveal = (overrides) => {
    let keyReads = 0;
    try {
      revealAuthenticatedV4PilotLabelBatches({
        authorizationBytes: closed.text,
        commitments,
        readPrivateKey: () => {
          keyReads += 1;
          return privateKeyPem;
        },
        candidate: {
          studyId: built.frameTasks.studyId,
          detector: DETECTOR,
          labelSealingKey: { keyId }
        },
        candidateCommit: CANDIDATE,
        frameTasks: built.frameTasks,
        taskBytesByCaseId: built.taskBytesByCaseId,
        ...overrides
      });
      return { threw: null, keyReads };
    } catch (error) {
      return { threw: error.message, keyReads };
    }
  };
  // A commitment sealed cleanly but AFTER the authorized close: the
  // chronology refusal fires with the pilot boundary noun, key untouched.
  const lateSet = [commitments[0], commitments[1], late];
  const lateResult = reveal({ commitments: lateSet });
  assert.match(lateResult.threw, /must exist before the authorized labeling close|do not exactly equal/);
  assert.equal(lateResult.keyReads, 0);
  // A substituted record that seals and authenticates but was never
  // authorized: the revealed set must EXACTLY equal the authorization.
  const substituted = [
    commitments[0],
    pilotCommitmentFor(built, "labeler", ["absent", "absent", "absent"], "mallory", BEFORE),
    commitments[2]
  ];
  const substitution = reveal({ commitments: substituted });
  assert.match(substitution.threw, /do not exactly equal the pre-acquisition authorized roster/);
  assert.equal(substitution.keyReads, 0);
  // A NaN-shaped createdAt cannot slip past the chronology comparison.
  const nan = [
    { ...commitments[0], metadata: { ...commitments[0].metadata, artifactCreatedAt: "not-a-time" } },
    commitments[1],
    commitments[2]
  ];
  const nanResult = reveal({ commitments: nan });
  assert.match(nanResult.threw, /must be an ISO-8601 UTC instant/);
  assert.equal(nanResult.keyReads, 0);
  // A non-pilot studyId cannot enter the pilot path at all.
  assert.throws(
    () =>
      buildV4PilotLabelingAuthorization({
        frameTasks: { ...built.frameTasks, studyId: STUDY },
        keyId,
        labelingClosedAt: CLOSE,
        commitments
      }),
    /must name a prevalence pilot/
  );
  // THE CLOSE IS THE IRREVERSIBLE STEP, so it runs the set custody the reveal
  // runs, and it checks the sealed bytes rather than the record's claims
  // about them. Before this, each of these froze cleanly and only failed at
  // reveal, with the authorization already committed.
  const closeWith = (entries) =>
    buildV4PilotLabelingAuthorization({
      frameTasks: built.frameTasks,
      keyId,
      labelingClosedAt: CLOSE,
      commitments: entries
    });
  // One labeler, or no tiebreaker, or two reviewers who are the same person.
  assert.throws(() => closeWith([commitments[0], commitments[2]]), /2 through 10 distinct/);
  assert.throws(() => closeWith([commitments[0], commitments[1]]), /exactly one distinct blind tiebreaker/);
  assert.throws(
    () =>
      closeWith([
        commitments[0],
        pilotCommitmentFor(built, "labeler", ["present", "absent", "absent"], "alice", BEFORE),
        commitments[2]
      ]),
    /2 through 10 distinct/
  );
  // A malformed record names itself, rather than dying as a TypeError from
  // inside a custody helper.
  assert.throws(
    () => closeWith([commitments[0], { metadata: {} }, commitments[2]]),
    /commitment record 2 must carry a metadata record and a commitment record/
  );
  assert.throws(
    () => closeWith([commitments[0], { metadata: {}, commitment: { role: "labeler" } }, commitments[2]]),
    /commitment record 2 carries no sealed envelope/
  );

  // A correct outer digest cannot rescue a different dispatch or an unpadded batch.
  for (const [field, replacement] of [
    ["candidateCommit", "8".repeat(40)], ["role", "tiebreaker"],
    ["reviewerLogin", "mallory"], ["studyId", "another-pilot"], ["ciphertext", "YQ=="]
  ]) {
    const records = structuredClone(commitments);
    const { commitment } = records[1];
    commitment.envelope[field] = replacement;
    commitment.envelopeSha256 = sha256Hex(canonicalPrettyJson(commitment.envelope));
    assert.throws(() => closeWith(records), /identity does not match|padded ciphertext length/, field);
  }

  // Even a recomputed summary digest cannot replace the required set of reviewers.
  for (const alter of [
    entries => entries.splice(1),
    entries => { entries[2].role = "reviewer"; },
    entries => { entries[1].actor = entries[0].actor.toUpperCase(); },
    ...["source", "envelopeSha256", "ciphertextSha256"].map(field =>
      entries => { entries[1][field] = entries[0][field]; })
  ]) {
    const changed = structuredClone(closed.authorization);
    alter(changed.authenticatedCommitments);
    changed.commitmentSetSha256 = sha256Hex(canonicalizeCalibrationValue(changed.authenticatedCommitments));
    assert.throws(() => validateV4PilotLabelingAuthorization(changed), /2 through 10 distinct|unique source/);
  }

  // A record whose self-reported envelope digest is not its envelope's.
  const forgedDigest = JSON.parse(JSON.stringify(commitments[1]));
  forgedDigest.commitment.envelopeSha256 = sha("some other envelope");
  assert.throws(
    () => closeWith([commitments[0], forgedDigest, commitments[2]]),
    /is not its envelope's digest/
  );
  // A record that restates a keyId its sealed envelope does not carry.
  const forgedKey = JSON.parse(JSON.stringify(commitments[1]));
  forgedKey.commitment.envelope = { ...forgedKey.commitment.envelope, keyId: sha("other key") };
  forgedKey.commitment.envelopeSha256 = sha256Hex(canonicalPrettyJson(forgedKey.commitment.envelope));
  assert.throws(
    () => closeWith([commitments[0], forgedKey, commitments[2]]),
    /disagrees with the keyId inside its sealed envelope/
  );
  // Two records carrying the same sealed envelope (replay across actors).
  const replayed = JSON.parse(JSON.stringify(commitments[1]));
  replayed.commitment.envelope = commitments[0].commitment.envelope;
  replayed.commitment.envelopeSha256 = commitments[0].commitment.envelopeSha256;
  assert.throws(
    () => closeWith([commitments[0], replayed, commitments[2]]),
    /unique source, envelope, and ciphertext commitments/
  );

  // A substituted entry inside the authorization itself fails the set's
  // own digest: the authorization cannot disagree with itself.
  const forged = {
    ...closed.authorization,
    authenticatedCommitments: closed.authorization.authenticatedCommitments.map((entry, index) =>
      index === 0 ? { ...entry, actor: "mallory" } : entry
    )
  };
  assert.throws(
    () => validateV4PilotLabelingAuthorization(forged),
    /does not match its own commitment set/
  );
  // A close moved BEFORE the authorized commitments is refused by the
  // authorization's own per-commitment chronology, timelessly (a close
  // moved to a LATER past instant is indistinguishable in-artifact by
  // design; the repository commit of the authorization is the protection
  // there, and the postdate rule covers future instants).
  const tampered = closed.text.replace(CLOSE, "2026-08-21T00:00:00.000Z");
  const tamperedResult = reveal({ authorizationBytes: tampered });
  assert.match(tamperedResult.threw, /must predate the labeling close/);
  assert.equal(tamperedResult.keyReads, 0);
  // A close instant in the FUTURE relative to the reveal is refused by the
  // postdate rule regardless of the run date.
  const future = closed.text.replace(
    CLOSE,
    new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, ".000Z")
  );
  const futureResult = reveal({ authorizationBytes: future });
  assert.ok(futureResult.threw !== null);
  assert.equal(futureResult.keyReads, 0);
  // A keyId that disagrees with the sealed commitments refuses at CLOSE
  // time, key-free, before the authorization can ever be committed.
  assert.throws(
    () =>
      buildV4PilotLabelingAuthorization({
        frameTasks: built.frameTasks,
        keyId: sha("f"),
        labelingClosedAt: CLOSE,
        commitments
      }),
    /sealed under the authorization's own keyId/
  );
});

/**
 * A GOVERNED fixture world for spawn tests: the real scripts, a
 * producer-generated policy artifact with fixture pins, and a
 * RELEASE_READINESS decision in the requested state. Production code
 * carries no bypass: the CLIs resolve governance from their own script
 * location, so the world copies the scripts wholesale.
 */
async function governedWorld(status, { dist = true } = {}) {
  const { buildCalibrationPolicyAssignmentsArtifact } = await import(
    "./calibration-policy-artifact-lib.mjs"
  );
  const root = temporaryRoot("v4-governed-");
  const scriptsDir = path.join(root, "scripts");
  mkdirSync(scriptsDir, { recursive: true });
  for (const file of readdirSync(moduleDir)) {
    if (file.endsWith(".mjs") && !file.endsWith(".test.mjs")) {
      writeFileSync(path.join(scriptsDir, file), readFileSync(path.join(moduleDir, file)));
    }
  }
  const produced = buildCalibrationPolicyAssignmentsArtifact({
    protocolBytes: PROTOCOL_BYTES,
    trackerDefinition: FIXTURE_PINS.trackerDefinition,
    publicSuffixDefinition: FIXTURE_PINS.publicSuffixDefinition
  });
  // The copied scripts resolve their compiled contracts relative to the
  // world root; share the repo's dist read-only.
  if (dist) symlinkSync(path.join(moduleDir, "..", "dist"), path.join(root, "dist"));
  const artifactDir = path.join(root, "research", "measurement-candidate");
  mkdirSync(artifactDir, { recursive: true });
  writeFileSync(
    path.join(artifactDir, "calibration-censoring-policy-assignments.json"),
    produced.text
  );
  const decision = {
    currentlySupportedSelections: ["per-detector-censoring-assignments-v1"],
    recommendedDisposition: "human-decision-required-before-labeling",
    selected: "per-detector-censoring-assignments-v1",
    policyArtifactPath:
      "research/measurement-candidate/calibration-censoring-policy-assignments.json",
    policyArtifactSha256: produced.policyArtifactSha256,
    dispositionSha256: produced.dispositionSha256,
    status,
    ...(status === "approved"
      ? { decidedBy: "fixture-approver", decidedAt: "2026-08-24T00:00:00.000Z" }
      : {})
  };
  writeFileSync(
    path.join(root, "RELEASE_READINESS.json"),
    `${JSON.stringify({ decisions: { calibrationCensoringPolicy: decision } }, null, 2)}\n`
  );
  const protocolPath = path.join(root, "protocol.md");
  writeFileSync(protocolPath, PROTOCOL_BYTES);
  return { root, scriptsDir, protocolPath, produced };
}






/**
 * Worksheets under test are built by the REAL reference instrument, never
 * hand-authored here. A fixture that restates the worksheet shape agrees with
 * whatever the producer happens to require and proves nothing about the file
 * a reviewer can actually make: that is exactly how the producer came to
 * demand an artifactKind no worksheet has ever carried. Only the DNS answers
 * are injected, because the reviewer's resolver is the one thing a test may
 * not reach.
 */
async function realWorksheet(built, { overrides = {}, tracker, suffix, studyId } = {}) {
  const { buildCaseWorksheet, worksheetHeader } = await import("./calibration-cname-reference-lib.mjs");
  const pins = built.frameTasks.externalDefinitions;
  const publicSuffixes = new Set(["example"]);
  const trackerSuffixes = new Set(["tracker.example"]);
  // case 0 matches a tracker chain (PRESENT), case 1 resolves with no match
  // (ABSENT), case 2 has a candidate this resolver could not resolve
  // (UNCERTAIN).
  const answers = [
    { chain: ["cloak.tracker.example"], terminated: true, failureCode: null },
    { chain: ["edge.cdn-other.example"], terminated: true, failureCode: null },
    { chain: [], terminated: false, failureCode: "SERVFAIL" }
  ];
  const uncoveredCaseId = built.frameTasks.cases.at(-1)?.caseId;
  const cases = [];
  for (const [index, frameCase] of built.frameTasks.cases.entries()) {
    const task = JSON.parse(built.taskBytesByCaseId.get(frameCase.caseId));
    const worksheetCase = await buildCaseWorksheet(
      {
        caseId: frameCase.caseId,
        url: task.subjectUrl,
        hosts: [`sub.${frameCase.caseId}`],
        captureSha256: sha(`capture:${frameCase.caseId}`),
        subjectLoaded: true
      },
      {
        resolverAddress: "9.9.9.9",
        trackerSuffixes,
        publicSuffixes,
        maxHops: 10,
        timeoutMs: 5_000,
        resolve: async () => answers[index % answers.length]
      }
    );
    cases.push({ ...worksheetCase, ...(overrides[frameCase.caseId] ?? {}) });
  }
  const worksheet = {
    ...worksheetHeader({
      studyId: studyId ?? built.frameTasks.studyId,
      resolverAddress: "9.9.9.9",
      trackerSourcePath: "trackers.txt",
      trackerSourceDigest: tracker ?? pins.trackerDefinition.sha256,
      trackerSourceRejectedRows: [],
      publicSuffixSourcePath: "psl.dat",
      publicSuffixSourceDigest: suffix ?? pins.publicSuffixDefinition.sha256,
      capturedAt: "2026-08-25T00:00:00.000Z"
    }),
    cases
  };
  return { worksheet, bytes: canonicalPrettyJson(worksheet) };
}

test("the reviewer-batch producer maps the protocol, binds everything, and refuses every forgery", async () => {
  const { buildV4ReviewerBatchFromWorksheet } = await import("./calibration-v4-ceremony-lib.mjs");
  const built = pilotBuilt();
  const { bytes } = await realWorksheet(built);
  const produced = buildV4ReviewerBatchFromWorksheet({
    worksheetBytes: bytes,
    frameTasks: built.frameTasks,
    taskBytesByCaseId: built.taskBytesByCaseId,
    role: "labeler",
    reviewerLogin: "alice"
  });
  // Protocol value mapping, straight off the real instrument's output: a
  // matched chain is PRESENT, an all-resolved no-match is ABSENT, and a case
  // with a candidate the resolver could not answer is UNCERTAIN.
  assert.deepEqual(
    produced.batch.cases.map((entry) => entry.value),
    ["present", "absent", "uncertain"]
  );
  assert.equal(produced.batch.cases[0].evidence.sha256, sha("capture:pilot-alpha.example"));
  assert.match(
    produced.batch.cases[0].evidence.provenance,
    /^worksheet:[0-9a-f]{16}#pilot-alpha\.example@alice$/
  );
  assert.equal(validateV4LabelBatch(produced.batch, { frame: built.frameTasks }), produced.batch);

  const produce = (worksheetBytes, extra = {}) =>
    buildV4ReviewerBatchFromWorksheet({
      worksheetBytes,
      frameTasks: built.frameTasks,
      taskBytesByCaseId: built.taskBytesByCaseId,
      role: "labeler",
      reviewerLogin: "alice",
      ...extra
    });

  // A reviewer may downgrade any case to uncertain.
  assert.equal(
    produce(bytes, { decisions: [{ caseId: "pilot-alpha.example", value: "uncertain" }] }).batch.cases[0]
      .value,
    "uncertain"
  );
  // THE ABSENT PRECONDITION, enforced against the override on BOTH of the
  // states the protocol excludes: a case with unresolved candidates, and a
  // case whose own evidence records a matched chain. The protocol conditions
  // ABSENT on "every candidate was resolved and no chain matched"; a reviewer
  // who disbelieves the match downgrades to uncertain, never to absent.
  assert.throws(
    () => produce(bytes, { decisions: [{ caseId: "pilot-gamma.example", value: "absent" }] }),
    /may not be labeled absent[\s\S]*unresolved candidate/
  );
  assert.throws(
    () => produce(bytes, { decisions: [{ caseId: "pilot-alpha.example", value: "absent" }] }),
    /may not be labeled absent[\s\S]*matched chain/
  );

  for (const caseId of ["pilot-beta.example", "pilot-gamma.example"]) {
    assert.throws(() => produce(bytes, { decisions: [{ caseId, value: "present" }] }),
      /without a recorded matching chain/);
  }
  for (const damage of [
    row => row.resolutions.pop(),
    row => row.hostsExamined.push("another.example"),
    row => { row.resolutions[0].host = "other.example"; },
    row => { row.resolutions[0].matchedExternalSuffix = "tracker.example"; }
  ]) {
    const worksheet = JSON.parse(bytes);
    damage(worksheet.cases[1]);
    assert.throws(() => produce(canonicalPrettyJson(worksheet)), /per examined host|recorded chain/);
  }
  const hidden = JSON.parse(bytes);
  hidden.cases[0].resolutions[0].matchedExternalSuffix = null;
  hidden.cases[0].proposedLabel = "absent";
  assert.throws(() => produce(canonicalPrettyJson(hidden)), /recorded chain/);

  // THE SUMMARY IS NOT EVIDENCE. Editing one well-formed field, exactly the
  // route a forger would take, used to yield a determined ABSENT for a case
  // whose own resolutions record a matched tracker chain: the ABSENT
  // precondition was testable only against the decisions file. Both summary
  // fields are re-derived from the resolutions recorded beside them.
  const flippedLabel = await realWorksheet(built, {
    overrides: { "pilot-alpha.example": { proposedLabel: "absent" } }
  });
  assert.throws(
    () => produce(flippedLabel.bytes),
    /proposedLabel "absent" disagrees with its own resolutions, which record a matched chain/
  );
  const flippedDetermined = await realWorksheet(built, {
    overrides: { "pilot-gamma.example": { determined: true } }
  });
  assert.throws(
    () => produce(flippedDetermined.bytes),
    /determined true disagrees with its own resolutions, which record an unresolved candidate/
  );
  // ...including the reverse direction, so the check is not one-sided.
  const hiddenMatch = await realWorksheet(built, {
    overrides: { "pilot-beta.example": { proposedLabel: "present" } }
  });
  assert.throws(
    () => produce(hiddenMatch.bytes),
    /proposedLabel "present" disagrees with its own resolutions, which record no match/
  );
  const strippedEvidence = await realWorksheet(built);
  delete strippedEvidence.worksheet.cases[0].resolutions;
  assert.throws(
    () => produce(canonicalPrettyJson(strippedEvidence.worksheet)),
    /carries no resolutions array/
  );

  // A subject that never answered on its own registrable domain: the
  // resolutions array is EMPTY, so a derivation that read only the failure
  // codes would call the emptiest possible evidence determined and let it be
  // labelled absent. It maps to uncertain, and absent is refused for it.
  const uncoveredWorksheet = await realWorksheet(built, {
    overrides: {
      "pilot-beta.example": { subjectLoaded: false, determined: false, resolutions: [], hostsExamined: [] }
    }
  });
  const uncoveredBatch = produce(uncoveredWorksheet.bytes);
  assert.equal(uncoveredBatch.batch.cases[1].value, "uncertain");
  assert.throws(
    () => produce(uncoveredWorksheet.bytes, { decisions: [{ caseId: "pilot-beta.example", value: "absent" }] }),
    /may not be labeled absent/
  );
  // COVERAGE GATES PRESENT TOO. A 301 leaves the subject's own subdomain
  // requests in the HAR, so a capture that never loaded the subject can still
  // carry a matched chain. `anyMatch` short-circuited ahead of the coverage
  // test, and that case sealed as PRESENT on evidence about another page.
  const matchedButMoved = await realWorksheet(built, {
    overrides: { "pilot-alpha.example": { subjectLoaded: false, determined: false } }
  });
  assert.equal(produce(matchedButMoved.bytes).batch.cases[0].value, "uncertain");
  assert.throws(
    () => produce(matchedButMoved.bytes, { decisions: [{ caseId: "pilot-alpha.example", value: "present" }] }),
    /may not be labeled present[\s\S]*never loaded the subject/
  );

  const skippedName = await realWorksheet(built);
  skippedName.worksheet.cases[1].refusedHostEntries = [1];
  assert.throws(() => produce(canonicalPrettyJson(skippedName.worksheet)), /determined true disagrees/);
  delete skippedName.worksheet.cases[1].refusedHostEntries;
  assert.throws(() => produce(canonicalPrettyJson(skippedName.worksheet)), /must disclose refused HAR positions/);

  // ...and a worksheet that omits the coverage record at all refuses.
  const noCoverage = await realWorksheet(built);
  delete noCoverage.worksheet.cases[0].subjectLoaded;
  assert.throws(
    () => produce(canonicalPrettyJson(noCoverage.worksheet)),
    /does not record whether the capture reached the subject/
  );

  // Malformed worksheet fields refuse before they are read as meaning: a
  // truthy "false" and a capitalized label would otherwise manufacture the
  // protocol's most consequential value out of a hand-edited file.
  const capitalized = await realWorksheet(built, {
    overrides: { "pilot-alpha.example": { proposedLabel: "Present" } }
  });
  assert.throws(() => produce(capitalized.bytes), /proposedLabel must be present or absent/);
  const stringDetermined = await realWorksheet(built, {
    overrides: { "pilot-gamma.example": { determined: "false" } }
  });
  assert.throws(() => produce(stringDetermined.bytes), /determined must be a boolean/);

  // Wrong subject: the reviewer's own candidate file named a different page
  // than the frame assigned for this case.
  const wrongSubject = await realWorksheet(built, {
    overrides: { "pilot-beta.example": { subjectUrl: "https://pilot-beta.example/other" } }
  });
  assert.throws(() => produce(wrongSubject.bytes), /worksheet subject .* is not the task's/);

  // Frame coverage: missing, duplicated, and extra cases each refuse.
  const missing = await realWorksheet(built);
  missing.worksheet.cases = missing.worksheet.cases.slice(0, 2);
  assert.throws(() => produce(canonicalPrettyJson(missing.worksheet)), /missing frame case/);
  const duplicated = await realWorksheet(built);
  duplicated.worksheet.cases.push(duplicated.worksheet.cases[0]);
  assert.throws(() => produce(canonicalPrettyJson(duplicated.worksheet)), /duplicates case/);
  const extra = await realWorksheet(built);
  extra.worksheet.cases.push({ ...extra.worksheet.cases[0], caseId: "pilot-extra.example" });
  assert.throws(() => produce(canonicalPrettyJson(extra.worksheet)), /cases outside the frame/);

  // A worksheet from another study, a divergent classification definition on
  // either side, non-canonical bytes, and a worksheet that is not this
  // instrument's artifact at all.
  const wrongStudy = await realWorksheet(built, { studyId: "another-study-prevalence-pilot" });
  assert.throws(() => produce(wrongStudy.bytes), /does not match the frame's/);
  const alteredTracker = await realWorksheet(built, { tracker: sha("7") });
  assert.throws(() => produce(alteredTracker.bytes), /tracker definition does not equal the frame's/);
  const alteredSuffix = await realWorksheet(built, { suffix: sha("8") });
  assert.throws(
    () => produce(alteredSuffix.bytes),
    /public-suffix definition does not equal the frame's/
  );
  assert.throws(() => produce(`${bytes}\n`), /canonical serialized JSON/);
  const foreign = await realWorksheet(built);
  foreign.worksheet.artifactKind = "site-behavior-some-other-worksheet";
  assert.throws(() => produce(canonicalPrettyJson(foreign.worksheet)), /worksheets, saw/);
  const oldTool = await realWorksheet(built);
  oldTool.worksheet.toolVersion = "cname-reference@0";
  assert.throws(() => produce(canonicalPrettyJson(oldTool.worksheet)), /toolVersion/);

  // The reviewer's decisions file is itself a closed input.
  assert.throws(
    () => produce(bytes, { decisions: [{ caseId: "not-in-frame.example", value: "uncertain" }] }),
    /names unknown case/
  );
  assert.throws(
    () => produce(bytes, { decisions: [{ caseId: "pilot-beta.example", value: "PRESENT" }] }),
    /must be present, absent, or uncertain/
  );
  assert.throws(
    () =>
      produce(bytes, {
        decisions: [
          { caseId: "pilot-beta.example", value: "uncertain" },
          { caseId: "pilot-beta.example", value: "present" }
        ]
      }),
    /duplicate reviewer decision/
  );
  assert.throws(() => produce(bytes, { decisions: ["pilot-beta.example"] }), /must be a record/);
});

test("the reviewer pipeline runs by EXECUTION from the real instrument's own worksheet", async () => {
  const world = await governedWorld("approved");
  const spawnIn = (args) =>
    spawnSync(process.execPath, [path.join(world.scriptsDir, args[0]), ...args.slice(1)], {
      cwd: world.root,
      encoding: "utf8"
    });
  const studyId = `${STUDY}-prevalence-pilot`;
  const caseIds = ["pilot-alpha.example", "pilot-beta.example", "pilot-gamma.example"];
  // The SAME candidate-set file the frame producer consumes; the runbook
  // hands reviewers exactly this file, and both CLIs must read it.
  const casesPath = path.join(world.root, "pilot-set.json");
  writeFileSync(
    casesPath,
    canonicalPrettyJson({
      studyId,
      candidates: caseIds.map((caseId) => ({ caseId, url: `https://${caseId}/` }))
    })
  );
  const frameRoot = path.join(world.root, "frame");
  const build = spawnIn([
    "calibration-v4-frame-tasks.mjs", "build",
    "--study-id", studyId,
    "--detector", DETECTOR,
    "--candidate-commit", CANDIDATE,
    "--protocol-id", "independent-labeling-protocol@1",
    "--protocol-file", world.protocolPath,
    "--cases", casesPath,
    "--output-root", frameRoot
  ]);
  assert.equal(build.status, 0, build.stderr);

  // Run the REAL reviewer instrument. Captures with no first-party subdomain
  // need no DNS at all: every candidate is resolved (there are none), nothing
  // matched, so the instrument proposes ABSENT and marks the case determined.
  const harDir = path.join(world.root, "har");
  mkdirSync(harDir, { recursive: true });
  for (const caseId of caseIds) {
    // pilot-gamma's subject answers on ANOTHER registrable domain, exactly as
    // philly.com and cbslocal.com do in the committed pilot set. The run must
    // continue and record it as undetermined, not refuse a hundred cases for
    // one.
    if (caseId === "pilot-gamma.example") {
      writeFileSync(
        path.join(harDir, `${caseId}.har`),
        `${JSON.stringify({
          log: {
            entries: [
              { request: { url: `https://${caseId}/` }, response: { status: 301 } },
              { request: { url: "https://moved-elsewhere.example/" }, response: { status: 200 } }
            ]
          }
        })}\n`
      );
      continue;
    }
    writeFileSync(
      path.join(harDir, `${caseId}.har`),
      // A real capture shape: the subject answered on its own domain, and a
      // third-party asset loaded. No first-party subdomain was contacted, so
      // the instrument proposes ABSENT with no DNS at all.
      `${JSON.stringify({
        log: {
          entries: [
            { request: { url: `https://${caseId}/` }, response: { status: 200 } },
            { request: { url: "https://cdn-other.example/asset.js" }, response: { status: 200 } }
          ]
        }
      })}\n`
    );
  }
  const trackerPath = path.join(world.root, "trackers.txt");
  const pslPath = path.join(world.root, "psl.dat");
  writeFileSync(trackerPath, FIXTURE_TRACKER_BYTES);
  writeFileSync(pslPath, FIXTURE_PSL_BYTES);
  const worksheetPath = path.join(world.root, "worksheet.json");
  const reference = spawnIn([
    "calibration-cname-reference.mjs",
    "--study-id", studyId,
    "--cases", casesPath,
    "--har-dir", harDir,
    "--frame-tasks", path.join(frameRoot, "frame-tasks.json"),
    "--tracker-source", trackerPath,
    "--tracker-source-sha256", FIXTURE_PINS.trackerDefinition.sha256,
    "--public-suffix-source", pslPath,
    "--public-suffix-sha256", FIXTURE_PINS.publicSuffixDefinition.sha256,
    "--resolver", "9.9.9.9",
    "--out", worksheetPath
  ]);
  assert.equal(reference.status, 0, reference.stderr);
  // The instrument's own file, unedited, is what the producer consumes.
  const worksheet = JSON.parse(readFileSync(worksheetPath, "utf8"));
  assert.equal(worksheet.cases.length, 3);
  assert.deepEqual(
    worksheet.cases.map((entry) => entry.determined),
    [true, true, false]
  );
  assert.equal(worksheet.cases[2].subjectLoaded, false);
  assert.match(reference.stdout, /never answered on their own registrable domain/);

  writeFileSync(
    path.join(world.root, "decisions.json"),
    canonicalPrettyJson([{ caseId: "pilot-gamma.example", value: "uncertain" }])
  );
  const batchPath = path.join(world.root, "batch.json");
  const producer = spawnIn([
    "calibration-v4-reviewer-batch.mjs",
    "--worksheet", worksheetPath,
    "--frame-tasks", path.join(frameRoot, "frame-tasks.json"),
    "--tasks-dir", path.join(frameRoot, "tasks"),
    "--role", "labeler",
    "--actor", "alice",
    "--decisions", path.join(world.root, "decisions.json"),
    "--out", batchPath
  ]);
  assert.equal(producer.status, 0, producer.stderr);
  // The moved subject maps to UNCERTAIN, from the instrument's own record.
  assert.deepEqual(
    JSON.parse(readFileSync(batchPath, "utf8")).cases.map((entry) => entry.value),
    ["absent", "absent", "uncertain"]
  );

  const keyPath = path.join(world.root, "public.pem");
  writeFileSync(keyPath, publicKeyPem);
  const sealArgs = (actor, out) => [
    "calibration-v4-seal-label-batch.mjs",
    "--role", "labeler",
    "--actor", actor,
    "--public-key", keyPath,
    "--frame-tasks", path.join(frameRoot, "frame-tasks.json"),
    "--tasks-dir", path.join(frameRoot, "tasks"),
    "--input", batchPath,
    "--output", path.join(world.root, out)
  ];
  // WRONG REVIEWER: bob cannot seal alice's produced batch.
  const wrongReviewer = spawnIn(sealArgs("bob", "sealed-bob.json"));
  assert.notEqual(wrongReviewer.status, 0);
  assert.match(wrongReviewer.stderr, /was produced for reviewer alice, not --actor bob/);
  const seal = spawnIn(sealArgs("alice", "sealed-alice.json"));
  assert.equal(seal.status, 0, seal.stderr);
  assert.match(seal.stdout, /plaintext was not copied/);

  // A reviewer gets a NAMED refusal, never a stack trace: a worksheet that
  // covers fewer cases than the frame says which case is missing.
  const short = JSON.parse(readFileSync(worksheetPath, "utf8"));
  short.cases = short.cases.slice(0, 1);
  const shortPath = path.join(world.root, "short-worksheet.json");
  writeFileSync(shortPath, canonicalPrettyJson(short));
  const named = spawnIn([
    "calibration-v4-reviewer-batch.mjs",
    "--worksheet", shortPath,
    "--frame-tasks", path.join(frameRoot, "frame-tasks.json"),
    "--tasks-dir", path.join(frameRoot, "tasks"),
    "--role", "labeler",
    "--actor", "alice",
    "--out", path.join(world.root, "never-batch.json")
  ]);
  assert.notEqual(named.status, 0);
  assert.match(named.stderr, /calibration:v4-reviewer-batch: worksheet is missing frame case/);
  assert.doesNotMatch(named.stderr, /at ModuleJob|at file:/);

  // The instrument refuses a candidate set from another study, and the
  // producer refuses a worksheet built against a different frame.
  writeFileSync(
    path.join(world.root, "other-set.json"),
    canonicalPrettyJson({
      studyId: "other-study-prevalence-pilot",
      candidates: caseIds.map((caseId) => ({ caseId, url: `https://${caseId}/` }))
    })
  );
  const wrongSet = spawnIn([
    "calibration-cname-reference.mjs",
    "--study-id", studyId,
    "--cases", path.join(world.root, "other-set.json"),
    "--har-dir", harDir,
    "--frame-tasks", path.join(frameRoot, "frame-tasks.json"),
    "--tracker-source", trackerPath,
    "--tracker-source-sha256", FIXTURE_PINS.trackerDefinition.sha256,
    "--public-suffix-source", pslPath,
    "--public-suffix-sha256", FIXTURE_PINS.publicSuffixDefinition.sha256,
    "--resolver", "9.9.9.9",
    "--out", path.join(world.root, "never.json")
  ]);
  assert.notEqual(wrongSet.status, 0);
  assert.match(wrongSet.stderr, /candidate set studyId other-study-prevalence-pilot does not match/);
});


test("every reviewer-facing CLI runs on a bare clone: no dist, no install", async () => {
  // The seal CLI's own comment promises a "committed-bytes check only; no
  // build is required on a fresh clone". It was false: the frame-vs-approval
  // comparison reached for the compiled canonical-JSON module, so both
  // reviewer CLIs died on import-time module resolution before any refusal
  // they could act on. A reviewer is not a developer and must not need a
  // TypeScript toolchain to seal a label.
  const world = await governedWorld("approved", { dist: false });
  assert.equal(existsSync(path.join(world.root, "dist")), false);
  const spawnBuild = (args) =>
    spawnSync(process.execPath, [path.join(world.scriptsDir, args[0]), ...args.slice(1)], {
      cwd: world.root,
      encoding: "utf8"
    });
  const studyId = `${STUDY}-prevalence-pilot`;
  const casesPath = path.join(world.root, "pilot-set.json");
  writeFileSync(
    casesPath,
    canonicalPrettyJson({
      studyId,
      candidates: ["pilot-alpha.example", "pilot-beta.example", "pilot-gamma.example"].map((caseId) => ({
        caseId,
        url: `https://${caseId}/`
      }))
    })
  );
  const frameRoot = path.join(world.root, "frame");
  const tasksDir = path.join(frameRoot, "tasks");
  // The frame itself is built without dist too: the whole pilot path is
  // reachable from a clone with nothing installed.
  const frameBuild = spawnBuild([
    "calibration-v4-frame-tasks.mjs", "build",
    "--study-id", studyId,
    "--detector", DETECTOR,
    "--candidate-commit", CANDIDATE,
    "--protocol-id", "independent-labeling-protocol@1",
    "--protocol-file", world.protocolPath,
    "--cases", casesPath,
    "--output-root", frameRoot
  ]);
  assert.equal(frameBuild.status, 0, frameBuild.stderr);
  assert.doesNotMatch(frameBuild.stderr, /dist\/schema/);
  const built = {
    frameTasks: JSON.parse(readFileSync(path.join(frameRoot, "frame-tasks.json"), "utf8")),
    taskBytesByCaseId: new Map(
      readdirSync(tasksDir).map((file) => [
        file.replace(/\.json$/, ""),
        readFileSync(path.join(tasksDir, file), "utf8")
      ])
    )
  };
  const { bytes } = await realWorksheet(built);
  const worksheetPath = path.join(world.root, "worksheet.json");
  writeFileSync(worksheetPath, bytes);
  const spawnIn = (args) =>
    spawnSync(process.execPath, [path.join(world.scriptsDir, args[0]), ...args.slice(1)], {
      cwd: world.root,
      encoding: "utf8"
    });
  const batchPath = path.join(world.root, "batch.json");
  const produced = spawnIn([
    "calibration-v4-reviewer-batch.mjs",
    "--worksheet", worksheetPath,
    "--frame-tasks", path.join(frameRoot, "frame-tasks.json"),
    "--tasks-dir", tasksDir,
    "--role", "labeler",
    "--actor", "alice",
    "--out", batchPath
  ]);
  assert.equal(produced.status, 0, produced.stderr);
  assert.doesNotMatch(produced.stderr, /dist\/schema/);
  const keyPath = path.join(world.root, "public.pem");
  writeFileSync(keyPath, publicKeyPem);
  const sealed = spawnIn([
    "calibration-v4-seal-label-batch.mjs",
    "--role", "labeler",
    "--actor", "alice",
    "--public-key", keyPath,
    "--frame-tasks", path.join(frameRoot, "frame-tasks.json"),
    "--tasks-dir", tasksDir,
    "--input", batchPath,
    "--output", path.join(world.root, "sealed.json")
  ]);
  assert.equal(sealed.status, 0, sealed.stderr);
  assert.doesNotMatch(sealed.stderr, /dist\/schema/);
  // The gate still bites without dist: it is a committed-bytes check.
  const pending = await governedWorld("pending", { dist: false });
  const refused = spawnSync(
    process.execPath,
    [
      path.join(pending.scriptsDir, "calibration-v4-reviewer-batch.mjs"),
      "--worksheet", worksheetPath,
      "--frame-tasks", path.join(frameRoot, "frame-tasks.json"),
      "--tasks-dir", tasksDir,
      "--role", "labeler",
      "--actor", "alice",
      "--out", path.join(pending.root, "never.json")
    ],
    { cwd: pending.root, encoding: "utf8" }
  );
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /not approved by a named human/);
  assert.doesNotMatch(refused.stderr, /dist\/schema/);
});

test("the gate refuses artifact-vs-approval divergence and stale frames, at the lib level", async () => {
  const { requireApprovedCensoringPolicyAssignments, requireFrameMatchesApprovedArtifact } =
    await import("./calibration-v4-ceremony-lib.mjs");
  const { buildCalibrationPolicyAssignmentsArtifact } = await import(
    "./calibration-policy-artifact-lib.mjs"
  );
  const produced = buildCalibrationPolicyAssignmentsArtifact({
    protocolBytes: PROTOCOL_BYTES,
    trackerDefinition: FIXTURE_PINS.trackerDefinition,
    publicSuffixDefinition: FIXTURE_PINS.publicSuffixDefinition
  });
  const root = temporaryRoot("v4-gate-divergence-");
  const artifactDir = path.join(root, "research", "measurement-candidate");
  mkdirSync(artifactDir, { recursive: true });
  const artifactPath = path.join(artifactDir, "calibration-censoring-policy-assignments.json");
  writeFileSync(artifactPath, produced.text);
  const writeDecision = (overrides = {}) =>
    writeFileSync(
      path.join(root, "RELEASE_READINESS.json"),
      `${JSON.stringify(
        {
          decisions: {
            calibrationCensoringPolicy: {
              selected: "per-detector-censoring-assignments-v1",
              policyArtifactPath:
                "research/measurement-candidate/calibration-censoring-policy-assignments.json",
              policyArtifactSha256: produced.policyArtifactSha256,
              dispositionSha256: produced.dispositionSha256,
              status: "approved",
              decidedBy: "fixture-approver",
              decidedAt: "2026-08-24T00:00:00.000Z",
              ...overrides
            }
          }
        },
        null,
        2
      )}\n`
    );
  writeDecision();
  assert.equal(
    requireApprovedCensoringPolicyAssignments({ rootDir: root, detector: DETECTOR }).artifact.id,
    "per-detector-censoring-assignments-v1"
  );
  // Committed artifact bytes swapped AFTER approval: labeling under bytes
  // no named human approved refuses.
  const tamperedArtifact = JSON.parse(produced.text);
  tamperedArtifact.analyzerVersion = "calibration-censoring-analysis-v999";
  writeFileSync(artifactPath, `${JSON.stringify(tamperedArtifact, null, 2)}\n`);
  assert.throws(
    () => requireApprovedCensoringPolicyAssignments({ rootDir: root, detector: DETECTOR }),
    /do not match the approved digest/
  );
  writeFileSync(artifactPath, produced.text);
  // A decision approving a DIFFERENT policy id refuses by name.
  writeDecision({ selected: "some-other-policy" });
  assert.throws(
    () => requireApprovedCensoringPolicyAssignments({ rootDir: root, detector: DETECTOR }),
    /approves a different policy/
  );
  writeDecision();
  // A frame built under a superseded approval refuses at every consumer.
  const currentFrame = buildV4FrameTasksArtifact({
    studyId: STUDY,
    detector: DETECTOR,
    candidateCommit: CANDIDATE,
    referenceProtocolId: produced.artifact.referenceProtocol.id,
    referenceProtocolSha256: produced.artifact.referenceProtocol.sha256,
    externalDefinitions: produced.artifact.detectors[DETECTOR].externalDefinitions,
    cases: [{ caseId: "case-0001", url: "https://a.example/" }]
  }).frameTasks;
  assert.equal(
    requireFrameMatchesApprovedArtifact(currentFrame, produced.artifact),
    currentFrame
  );
  assert.throws(
    () =>
      requireFrameMatchesApprovedArtifact(
        { ...currentFrame, referenceProtocolSha256: sha("9") },
        produced.artifact
      ),
    /a frame built under a superseded approval must be rebuilt/
  );
  assert.throws(
    () =>
      requireFrameMatchesApprovedArtifact(
        {
          ...currentFrame,
          externalDefinitions: {
            ...currentFrame.externalDefinitions,
            trackerDefinition: {
              ...currentFrame.externalDefinitions.trackerDefinition,
              sha256: sha("8")
            }
          }
        },
        produced.artifact
      ),
    /external definition pins do not equal the currently approved artifact/
  );
});

test("sealing, close, reveal and sizing refuse a pending decision by execution", async () => {
  const approvedWorld = await governedWorld("approved");
  const pendingWorld = await governedWorld("pending-named-human-approval");
  const spawnIn = (world, args) =>
    spawnSync(process.execPath, [path.join(world.scriptsDir, args[0]), ...args.slice(1)], {
      cwd: world.root,
      encoding: "utf8"
    });
  writeFileSync(
    path.join(approvedWorld.root, "cases.json"),
    `${JSON.stringify({ studyId: `${STUDY}-prevalence-pilot`, candidates: [{ caseId: "case-0001", url: "https://a.example/" }] }, null, 2)}\n`
  );
  const frameRoot = path.join(approvedWorld.root, "frame");
  const build = spawnIn(approvedWorld, [
    "calibration-v4-frame-tasks.mjs",
    "build",
    "--study-id", `${STUDY}-prevalence-pilot`,
    "--detector", DETECTOR,
    "--candidate-commit", CANDIDATE,
    "--protocol-id", "independent-labeling-protocol@1",
    "--protocol-file", approvedWorld.protocolPath,
    "--cases", path.join(approvedWorld.root, "cases.json"),
    "--output-root", frameRoot
  ]);
  assert.equal(build.status, 0, build.stderr);
  const framePath = path.join(frameRoot, "frame-tasks.json");
  const tasksDir = path.join(frameRoot, "tasks");
  const dummy = path.join(pendingWorld.root, "dummy.json");
  writeFileSync(dummy, "{}\n");
  const keyPath = path.join(pendingWorld.root, "public.pem");
  writeFileSync(keyPath, publicKeyPem);
  const refusals = [
    ["calibration-v4-seal-label-batch.mjs", "--role", "labeler", "--actor", "alice", "--public-key", keyPath, "--frame-tasks", framePath, "--tasks-dir", tasksDir, "--input", dummy, "--output", path.join(pendingWorld.root, "sealed.json")],
    ["calibration-v4-pilot-close.mjs", "--frame-tasks", framePath, "--commitments-dir", tasksDir, "--public-key", keyPath, "--out", path.join(pendingWorld.root, "auth.json")],
    ["calibration-v4-reveal.mjs", "--frame-tasks", framePath, "--tasks-dir", tasksDir, "--authorization", path.join(pendingWorld.root, "calibration", `${STUDY}-prevalence-pilot`, "pilot-labeling-authorization.json"), "--commitments-dir", tasksDir, "--out-dir", path.join(pendingWorld.root, "out")],
    ["calibration-v4-pilot-sizing.mjs", "--resolved-labels", dummy, "--frame-tasks", framePath, "--swept-eligible-pool", "1126", "--out", path.join(pendingWorld.root, "sizing.json")]
  ];
  for (const [cli, ...args] of refusals) {
    const result = spawnIn(pendingWorld, [cli, ...args]);
    assert.notEqual(result.status, 0, `${cli} must refuse under a pending decision`);
    assert.match(result.stderr, /not approved by a named human/, cli);
  }
});

test("the binding's assignments verifier refuses a proposition whose digest disagrees with its text", async () => {
  const binding = requireFromHere(
    path.join(moduleDir, "..", "dist", "schema", "lib", "measurement-candidate-binding.js")
  );
  const { buildCalibrationPolicyAssignmentsArtifact } = await import(
    "./calibration-policy-artifact-lib.mjs"
  );
  const produced = buildCalibrationPolicyAssignmentsArtifact({
    protocolBytes: PROTOCOL_BYTES,
    trackerDefinition: FIXTURE_PINS.trackerDefinition,
    publicSuffixDefinition: FIXTURE_PINS.publicSuffixDefinition
  });
  const root = temporaryRoot("v4-assignments-verify-");
  const artifactPath = path.join(root, "research", "measurement-candidate");
  mkdirSync(artifactPath, { recursive: true });
  const write = (value) => {
    const text = `${JSON.stringify(value, null, 2)}\n`;
    writeFileSync(
      path.join(artifactPath, "calibration-censoring-policy-assignments.json"),
      text
    );
    return createHash("sha256").update(text).digest("hex");
  };
  const goodSha = write(produced.artifact);
  assert.equal(
    typeof binding.verifyCalibrationCensoringPolicyAssignments(
      root,
      "test",
      "d".repeat(40),
      goodSha,
      false
    ),
    "object"
  );
  const tampered = JSON.parse(JSON.stringify(produced.artifact));
  tampered.detectors["cname-uncloaking"].proposition.text += " and something else";
  const tamperedSha = write(tampered);
  assert.throws(
    () =>
      binding.verifyCalibrationCensoringPolicyAssignments(
        root,
        "test",
        "d".repeat(40),
        tamperedSha,
        false
      ),
    /proposition.sha256 does not digest its own text/
  );
});
test("the proposed CNAME policy changes only the shared destination definition", async () => {
  const { buildCalibrationPolicyAssignmentsArtifact } = await import("./calibration-policy-artifact-lib.mjs");
  const { DESTINATION_POLICY, DESTINATION_DISPOSITION } = await import("./calibration-v4-pilot-preflight.mjs");
  const readJson = file => JSON.parse(readFileSync(file, "utf8"));
  const root = "research/measurement-candidate";
  const trackerDefinition = readJson("docs/cname-destination-proposal.json");
  const proposal = buildCalibrationPolicyAssignmentsArtifact({
    protocolBytes: readFileSync("docs/calibration-prereg-drafts/labeling-protocol.md", "utf8"),
    trackerDefinition, publicSuffixDefinition: readJson(`${root}/cname-public-suffix-definition.json`)
  });
  const expected = readJson(`${root}/calibration-censoring-policy-assignments.json`);
  expected.detectors["cname-uncloaking"].externalDefinitions.trackerDefinition = trackerDefinition;
  assert.deepEqual(proposal.artifact, expected);
  assert.equal(proposal.policyArtifactSha256, DESTINATION_POLICY);
  assert.equal(proposal.dispositionSha256, DESTINATION_DISPOSITION);
  assert.equal(proposal.artifact.publicationProfiles["two-class-accuracy"].minimumPerClaimedClass, 100);
});


test("the committed policy artifact IS the derivation from the step-3 table, by EXECUTION", () => {
  // The producer --check byte-compares the committed artifact against a
  // fresh derivation from DETECTOR_POLICY_ASSIGNMENTS plus the committed
  // protocol bytes and pins: desynchronizing the table from the artifact
  // (editing either without regenerating) fails this spawn.
  const result = spawnSync(
    process.execPath,
    [
      "scripts/calibration-policy-artifact.mjs",
      "check",
      "--tracker-manifest",
      "research/measurement-candidate/cname-tracker-definition.json",
      "--public-suffix-manifest",
      "research/measurement-candidate/cname-public-suffix-definition.json"
    ],
    { cwd: path.join(moduleDir, ".."), encoding: "utf8" }
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /censoring-policy assignments verified/);
  // And the repository's OWN decision block pins exactly those digests.
  const readiness = JSON.parse(
    readFileSync(path.join(moduleDir, "..", "RELEASE_READINESS.json"), "utf8")
  );
  const decision = readiness.decisions.calibrationCensoringPolicy;
  const digests = result.stdout.match(/sha256 ([0-9a-f]{64}), disposition ([0-9a-f]{64})/);
  assert.equal(decision.policyArtifactSha256, digests[1]);
  assert.equal(decision.dispositionSha256, digests[2]);
});

test("the governance gate refuses pending decisions and held detectors by EXECUTION", async () => {
  const pendingWorld = await governedWorld("pending-named-human-approval");
  const spawnIn = (world, args) =>
    spawnSync(process.execPath, [path.join(world.scriptsDir, args[0].replace(/^scripts\//, "")), ...args.slice(1)], {
      cwd: world.root,
      encoding: "utf8"
    });
  const casesPath = path.join(pendingWorld.root, "cases.json");
  writeFileSync(
    casesPath,
    `${JSON.stringify({ studyId: STUDY, candidates: [{ caseId: "case-0001", url: "https://a.example/" }] }, null, 2)}\n`
  );
  // A pending decision blocks the frame producer outright: no labels can be
  // generated before the named-human approval commit exists.
  const pendingBuild = spawnIn(pendingWorld, [
    "scripts/calibration-v4-frame-tasks.mjs",
    "build",
    "--study-id", STUDY,
    "--detector", DETECTOR,
    "--candidate-commit", CANDIDATE,
    "--protocol-id", "independent-labeling-protocol@1",
    "--protocol-file", pendingWorld.protocolPath,
    "--cases", casesPath,
    "--output-root", path.join(pendingWorld.root, "frame")
  ]);
  assert.notEqual(pendingBuild.status, 0);
  assert.match(pendingBuild.stderr, /not approved by a named human/);

  // A HELD detector cannot be framed even under an approved decision.
  const approvedWorld = await governedWorld("approved");
  writeFileSync(
    path.join(approvedWorld.root, "cases.json"),
    `${JSON.stringify({ studyId: STUDY, candidates: [{ caseId: "case-0001", url: "https://a.example/" }] }, null, 2)}\n`
  );
  const heldBuild = spawnIn(approvedWorld, [
    "scripts/calibration-v4-frame-tasks.mjs",
    "build",
    "--study-id", STUDY,
    "--detector", "fingerprint-heuristics",
    "--candidate-commit", CANDIDATE,
    "--protocol-id", "independent-labeling-protocol@1",
    "--protocol-file", approvedWorld.protocolPath,
    "--cases", path.join(approvedWorld.root, "cases.json"),
    "--output-root", path.join(approvedWorld.root, "frame")
  ]);
  assert.notEqual(heldBuild.status, 0);
  assert.match(heldBuild.stderr, /dispositioned "hold" and cannot enter a ceremony/);

  // A wrong protocol file refuses against the approved artifact's pin.
  const wrongProtocol = path.join(approvedWorld.root, "wrong-protocol.md");
  writeFileSync(wrongProtocol, "# a different protocol\n");
  const wrongBuild = spawnIn(approvedWorld, [
    "scripts/calibration-v4-frame-tasks.mjs",
    "build",
    "--study-id", STUDY,
    "--detector", DETECTOR,
    "--candidate-commit", CANDIDATE,
    "--protocol-id", "independent-labeling-protocol@1",
    "--protocol-file", wrongProtocol,
    "--cases", path.join(approvedWorld.root, "cases.json"),
    "--output-root", path.join(approvedWorld.root, "frame")
  ]);
  assert.notEqual(wrongBuild.status, 0);
  assert.match(wrongBuild.stderr, /does not equal the approved artifact's referenceProtocol.sha256/);
});

test("both CLIs work by EXECUTION: build, check, seal, and refuse tampered tasks", async () => {
  const world = await governedWorld("approved");
  const root = temporaryRoot("v4-ceremony-");
  const casesPath = path.join(root, "cases.json");
  writeFileSync(
    casesPath,
    `${JSON.stringify(
      {
        studyId: STUDY,
        candidates: [
          { caseId: "case-0001", url: "https://alpha-news.example/" },
          { caseId: "case-0002", url: "https://beta-news.example/" }
        ]
      },
      null,
      2
    )}\n`
  );
  const outRoot = path.join(root, "frame");
  const run = (args, env = {}) =>
    spawnSync(process.execPath, [path.join(world.scriptsDir, args[0].replace(/^scripts\//, "")), ...args.slice(1)], {
      cwd: world.root,
      encoding: "utf8",
      env: { ...process.env, ...env }
    });
  const build = run([
    "scripts/calibration-v4-frame-tasks.mjs",
    "build",
    "--study-id",
    STUDY,
    "--detector",
    DETECTOR,
    "--candidate-commit",
    CANDIDATE,
    "--protocol-id",
    "independent-labeling-protocol@1",
    "--protocol-file",
    world.protocolPath,
    "--cases",
    casesPath,
    "--output-root",
    outRoot
  ]);
  assert.equal(build.status, 0, build.stderr);
  assert.match(build.stdout, /frame tasks written: 2 cases/);
  const check = run([
    "scripts/calibration-v4-frame-tasks.mjs",
    "check",
    "--frame-tasks",
    path.join(outRoot, "frame-tasks.json"),
    "--tasks-dir",
    path.join(outRoot, "tasks")
  ]);
  assert.equal(check.status, 0, check.stderr);
  assert.match(check.stdout, /frame tasks verified: 2 cases/);

  const frameTasks = JSON.parse(readFileSync(path.join(outRoot, "frame-tasks.json"), "utf8"));
  const frameTasksSha256 = sha256Hex(readFileSync(path.join(outRoot, "frame-tasks.json"), "utf8"));
  const keyPath = path.join(root, "public.pem");
  writeFileSync(keyPath, publicKeyPem);
  const batchPath = path.join(root, "batch.json");
  writeFileSync(
    batchPath,
    canonicalPrettyJson(
      padV4LabelBatch(
        {
          schemaVersion: V4_LABEL_BATCH_SCHEMA_VERSION,
          artifactKind: "site-behavior-detector-calibration-label-batch-source",
          role: "labeler",
          studyId: STUDY,
          detector: DETECTOR,
          candidateCommit: CANDIDATE,
          referenceProtocolId: frameTasks.referenceProtocolId,
          frameTasksSha256,
          cases: frameTasks.cases.map((entry) => ({
            caseId: entry.caseId,
            value: "uncertain",
            evidence: { sha256: sha(`cli:${entry.caseId}`), provenance: `har://cli/${entry.caseId}` }
          }))
        },
        frameTasks
      )
    )
  );
  const sealOut = path.join(root, "sealed.json");
  const seal = run([
    "scripts/calibration-v4-seal-label-batch.mjs",
    "--role",
    "labeler",
    "--actor",
    "alice",
    "--public-key",
    keyPath,
    "--frame-tasks",
    path.join(outRoot, "frame-tasks.json"),
    "--tasks-dir",
    path.join(outRoot, "tasks"),
    "--input",
    batchPath,
    "--output",
    sealOut
  ]);
  assert.equal(seal.status, 0, seal.stderr);
  assert.match(seal.stdout, /plaintext was not copied/);

  // Tamper one task file on disk: check mode and seal mode both refuse.
  const taskPath = path.join(outRoot, "tasks", "case-0001.json");
  writeFileSync(taskPath, readFileSync(taskPath, "utf8").replace("alpha", "omega"));
  const failedCheck = run([
    "scripts/calibration-v4-frame-tasks.mjs",
    "check",
    "--frame-tasks",
    path.join(outRoot, "frame-tasks.json"),
    "--tasks-dir",
    path.join(outRoot, "tasks")
  ]);
  assert.notEqual(failedCheck.status, 0);
  assert.match(failedCheck.stderr, /task bytes do not match/);
  // FULL PILOT PIPELINE BY EXECUTION: a 100-case pilot frame, three padded
  // sealed batches, close, reveal (env key), and sizing, all through the
  // real CLIs.
  const pilotRoot = temporaryRoot("v4-pilot-smoke-");
  const pilotStudy = `${STUDY}-prevalence-pilot`;
  writeFileSync(
    path.join(pilotRoot, "cases.json"),
    `${JSON.stringify(
      {
        studyId: pilotStudy,
        candidates: Array.from({ length: 100 }, (_, index) => ({
          caseId: `pilot-${String(index + 1).padStart(4, "0")}.example`,
          url: `https://pilot-${String(index + 1).padStart(4, "0")}.example/`
        }))
      },
      null,
      2
    )}\n`
  );
  const pilotFrameRoot = path.join(pilotRoot, "frame");
  assert.equal(
    run([
      "scripts/calibration-v4-frame-tasks.mjs",
      "build",
      "--study-id", pilotStudy,
      "--detector", DETECTOR,
      "--candidate-commit", CANDIDATE,
      "--protocol-id", "independent-labeling-protocol@1",
      "--protocol-file", world.protocolPath,
      "--cases", path.join(pilotRoot, "cases.json"),
      "--output-root", pilotFrameRoot
    ]).status,
    0
  );
  const pilotFrame = JSON.parse(readFileSync(path.join(pilotFrameRoot, "frame-tasks.json"), "utf8"));
  const pilotFrameSha = sha256Hex(readFileSync(path.join(pilotFrameRoot, "frame-tasks.json"), "utf8"));
  const pilotKeyPath = path.join(pilotRoot, "public.pem");
  writeFileSync(pilotKeyPath, publicKeyPem);
  const commitDir = path.join(pilotRoot, "commitments");
  const reviewers = [
    ["labeler", "alice", 25],
    ["labeler", "bob", 30],
    ["tiebreaker", "carol", 25]
  ];
  for (const [index, [role, actor, presentCount]] of reviewers.entries()) {
    // UNPADDED reviewer-authored batch: the seal CLI pads it.
    const batchPath = path.join(pilotRoot, `${actor}.json`);
    writeFileSync(
      batchPath,
      `${JSON.stringify(
        {
          schemaVersion: V4_LABEL_BATCH_SCHEMA_VERSION,
          artifactKind: "site-behavior-detector-calibration-label-batch-source",
          role,
          studyId: pilotStudy,
          detector: DETECTOR,
          candidateCommit: CANDIDATE,
          referenceProtocolId: pilotFrame.referenceProtocolId,
          frameTasksSha256: pilotFrameSha,
          cases: pilotFrame.cases.map((entry, caseIndex) => ({
            caseId: entry.caseId,
            value: caseIndex < presentCount ? "present" : caseIndex < 95 ? "absent" : "uncertain",
            evidence: {
              sha256: sha(`${caseIndex === 0 || (caseIndex === 1 && actor !== "bob") ? "shared" : actor}:${entry.caseId}`),
              provenance: `har://${actor}/${entry.caseId}`
            }
          }))
        },
        null,
        2
      )}\n`
    );
    const sealedPath = path.join(pilotRoot, `${actor}-sealed.json`);
    const sealRun = run([
      "scripts/calibration-v4-seal-label-batch.mjs",
      "--role", role,
      "--actor", actor,
      "--public-key", pilotKeyPath,
      "--frame-tasks", path.join(pilotFrameRoot, "frame-tasks.json"),
      "--tasks-dir", path.join(pilotFrameRoot, "tasks"),
      "--input", batchPath,
      "--output", sealedPath
    ]);
    assert.equal(sealRun.status, 0, sealRun.stderr);
    const envelope = JSON.parse(readFileSync(sealedPath, "utf8"));
    mkdirSync(commitDir, { recursive: true });
    writeFileSync(
      path.join(commitDir, `${String(index).padStart(2, "0")}-${actor}.json`),
      `${JSON.stringify(
        {
          metadata: {
            actor,
            artifactCreatedAt: BEFORE,
            runId: 9000 + index,
            runAttempt: 1,
            headSha: "e".repeat(40),
            artifactId: 9100 + index,
            artifactName: `site-behavior-calibration-label-commitment-${role}-${pilotStudy}-1-1`,
            archiveSha256: sha(`smoke-archive:${actor}`)
          },
          commitment: {
            role,
            source: { commit: "f".repeat(40), tree: "b".repeat(40), path: `calibration-labels/${pilotStudy}/sources.json`, sha256: sha(actor) },
            keyId,
            envelopeSha256: sha256Hex(canonicalPrettyJson(envelope)),
            envelope
          }
        },
        null,
        2
      )}\n`
    );
  }
  const authDir = path.join(pilotRoot, "repo", "calibration", pilotStudy);
  const authPath = path.join(authDir, "pilot-labeling-authorization.json");
  const close = run([
    "scripts/calibration-v4-pilot-close.mjs",
    "--frame-tasks", path.join(pilotFrameRoot, "frame-tasks.json"),
    "--commitments-dir", commitDir,
    // The keyId is DERIVED from the ceremony's own committed public key.
    "--public-key", pilotKeyPath,
    "--out", authPath
  ]);
  assert.equal(close.status, 0, close.stderr);
  assert.match(close.stdout, /3 authorized commitments/);
  // A mistyped --key-id used to make the reviewers' commitments look wrong.
  // The committed public key is the authority; a disagreeing flag refuses by
  // name, and an agreeing one is accepted.
  const mistyped = run([
    "scripts/calibration-v4-pilot-close.mjs",
    "--frame-tasks", path.join(pilotFrameRoot, "frame-tasks.json"),
    "--commitments-dir", commitDir,
    "--public-key", pilotKeyPath,
    "--key-id", "0".repeat(64),
    "--out", path.join(pilotRoot, "never-auth.json")
  ]);
  assert.notEqual(mistyped.status, 0);
  assert.match(mistyped.stderr, /is not the keyId of --public-key/);
  assert.equal(JSON.parse(readFileSync(authPath, "utf8")).labelSealingKey.keyId, keyId);

  const outDir = path.join(pilotRoot, "revealed");
  const revealArgs = [
    "scripts/calibration-v4-reveal.mjs",
    "--frame-tasks", path.join(pilotFrameRoot, "frame-tasks.json"),
    "--tasks-dir", path.join(pilotFrameRoot, "tasks"),
    "--authorization", authPath,
    "--commitments-dir", commitDir,
    "--out-dir", outDir
  ];
  for (const file of [authPath, path.join(commitDir, readdirSync(commitDir)[0])]) {
    const bytes = readFileSync(file);
    writeFileSync(file, "{private-synthetic");
    const invalid = run(revealArgs);
    assert.notEqual(invalid.status, 0);
    assert.match(invalid.stderr, /unreadable or not JSON/);
    assert.doesNotMatch(invalid.stderr, /private-synthetic|SyntaxError|at file:/);
    assert.ok(!existsSync(outDir));
    writeFileSync(file, bytes);
  }
  const reveal = run(revealArgs, { CALIBRATION_LABEL_REVEAL_PRIVATE_KEY: privateKeyPem });
  assert.equal(reveal.status, 0, reveal.stderr);
  assert.match(reveal.stdout, /resolved 100 cases/);
  const warnings = reveal.stderr.split("\n").filter(line => line.startsWith("Review shared evidence"));
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /pilot-0001.example.*github-alice.*github-bob.*github-carol/);
  assert.match(warnings[1], /pilot-0002.example.*github-alice.*github-carol/);
  assert.doesNotMatch(warnings[1], /github-bob/);
  assert.doesNotMatch(reveal.stderr, /har:\/\/|[a-f0-9]{64}/);
  // Disagreements (cases 25..29: alice absent vs bob present) resolved by
  // carol with adjudication artifacts on disk.
  assert.ok(readdirSync(path.join(outDir, "adjudications")).length > 0);
  // THE ANCHOR IS THE KEY IN HAND. A different, perfectly valid sealing key
  // is refused by name: the reveal used to take the expected keyId from the
  // very authorization it was checking, so that comparison could not fail.
  const otherKey = generateKeyPairSync("rsa", { modulusLength: 3072 })
    .privateKey.export({ type: "pkcs8", format: "pem" })
    .toString();
  const wrongKey = run(
    [
      "scripts/calibration-v4-reveal.mjs",
      "--frame-tasks", path.join(pilotFrameRoot, "frame-tasks.json"),
      "--tasks-dir", path.join(pilotFrameRoot, "tasks"),
      "--authorization", authPath,
      "--commitments-dir", commitDir,
      "--out-dir", path.join(pilotRoot, "revealed-wrong-key")
    ],
    { CALIBRATION_LABEL_REVEAL_PRIVATE_KEY: otherKey }
  );
  assert.notEqual(wrongKey.status, 0);
  assert.match(wrongKey.stderr, /this is the wrong key for this pilot/);

  // Custody refusals from inside the reveal reach the operator as a NAMED
  // message, not a stack trace: an incomplete commitment set is something
  // they can act on.
  const partialDir = path.join(pilotRoot, "commitments-partial");
  mkdirSync(partialDir, { recursive: true });
  for (const file of readdirSync(commitDir).sort().slice(0, 2)) {
    writeFileSync(path.join(partialDir, file), readFileSync(path.join(commitDir, file), "utf8"));
  }
  const partial = run(
    [
      "scripts/calibration-v4-reveal.mjs",
      "--frame-tasks", path.join(pilotFrameRoot, "frame-tasks.json"),
      "--tasks-dir", path.join(pilotFrameRoot, "tasks"),
      "--authorization", authPath,
      "--commitments-dir", partialDir,
      "--out-dir", path.join(pilotRoot, "revealed-partial")
    ],
    { CALIBRATION_LABEL_REVEAL_PRIVATE_KEY: privateKeyPem }
  );
  assert.notEqual(partial.status, 0);
  assert.match(partial.stderr, /calibration:v4-reveal: /);
  assert.doesNotMatch(partial.stderr, /at ModuleJob|at file:/);

  // A destination that already holds a reveal is refused BEFORE the key is
  // read: discovering it afterwards costs the plaintext its secrecy for
  // nothing. No key is supplied here, and the refusal still names the
  // directory rather than the missing key.
  const occupied = run(
    [
      "scripts/calibration-v4-reveal.mjs",
      "--frame-tasks", path.join(pilotFrameRoot, "frame-tasks.json"),
      "--tasks-dir", path.join(pilotFrameRoot, "tasks"),
      "--authorization", authPath,
      "--commitments-dir", commitDir,
      "--out-dir", outDir
    ],
    {}
  );
  assert.notEqual(occupied.status, 0);
  assert.match(occupied.stderr, /already contains resolved-labels\.json/);
  assert.doesNotMatch(occupied.stderr, /CALIBRATION_LABEL_REVEAL_PRIVATE_KEY is required/);

  const sizing = run([
    "scripts/calibration-v4-pilot-sizing.mjs",
    "--resolved-labels", path.join(outDir, "resolved-labels.json"),
    "--frame-tasks", path.join(pilotFrameRoot, "frame-tasks.json"),
    "--minimum-per-class", "100",
    "--swept-eligible-pool", "1126",
    "--out", path.join(pilotRoot, "pilot-sizing.json")
  ]);
  assert.equal(sizing.status, 0, sizing.stderr);
  const sizingArtifact = JSON.parse(readFileSync(path.join(pilotRoot, "pilot-sizing.json"), "utf8"));
  // Exact bin counts pinned to the constructed label distribution: alice 25
  // present, bob 30 (disagreements on 25..29 tiebroken by carol to absent),
  // unanimous uncertain on 95..99. A bin swap or merge changes these.
  assert.deepEqual(sizingArtifact.counts, { present: 25, absent: 70, uncertain: 5, total: 100 });
  assert.equal(typeof sizingArtifact.derivedN, "number");
  assert.equal(sizingArtifact.feasibility.sweptEligiblePool, 1126);
  // THE GATE IS A GATE: an INFEASIBLE determination writes its artifact (the
  // evidence the study most needs) and FAILS the process, so the next
  // ceremony step cannot run on it. A pool one short of the derived N is the
  // smallest honest infeasibility.
  const infeasible = run([
    "scripts/calibration-v4-pilot-sizing.mjs",
    "--resolved-labels", path.join(outDir, "resolved-labels.json"),
    "--frame-tasks", path.join(pilotFrameRoot, "frame-tasks.json"),
    "--swept-eligible-pool", String(sizingArtifact.derivedN - 1),
    "--out", path.join(pilotRoot, "pilot-sizing-infeasible.json")
  ]);
  assert.notEqual(infeasible.status, 0);
  assert.match(infeasible.stderr, /INFEASIBLE[\s\S]*enlarge the universe and sweep it afresh/);
  const infeasibleArtifact = JSON.parse(
    readFileSync(path.join(pilotRoot, "pilot-sizing-infeasible.json"), "utf8")
  );
  assert.equal(infeasibleArtifact.feasibility.feasible, false);

  // An estimate that admits NO frame size is recorded as INFEASIBLE evidence,
  // not raised as a stack trace: an all-uncertain pilot is precisely the
  // result the study must be able to point at afterwards.
  const allUncertain = JSON.parse(readFileSync(path.join(outDir, "resolved-labels.json"), "utf8"));
  allUncertain.cases = allUncertain.cases.map((entry) => ({
    caseId: entry.caseId,
    status: "unknown",
    reason: "reference-label-uncertain",
    resolvedBy: "unanimous",
    tiebreakerId: null,
    adjudicationSha256: null
  }));
  const allUncertainPath = path.join(pilotRoot, "resolved-labels-all-uncertain.json");
  writeFileSync(allUncertainPath, canonicalPrettyJson(allUncertain));
  const unsizable = run([
    "scripts/calibration-v4-pilot-sizing.mjs",
    "--resolved-labels", allUncertainPath,
    "--frame-tasks", path.join(pilotFrameRoot, "frame-tasks.json"),
    "--swept-eligible-pool", "1126",
    "--out", path.join(pilotRoot, "pilot-sizing-unsizable.json")
  ]);
  assert.notEqual(unsizable.status, 0);
  assert.match(unsizable.stderr, /INFEASIBLE[\s\S]*cannot support this study's claimed classes/);
  assert.doesNotMatch(unsizable.stderr, /at ModuleJob|at file:/);
  const unsizableArtifact = JSON.parse(
    readFileSync(path.join(pilotRoot, "pilot-sizing-unsizable.json"), "utf8")
  );
  assert.equal(unsizableArtifact.derivedN, null);
  assert.equal(unsizableArtifact.feasibility.feasible, false);
  assert.match(unsizableArtifact.unsizableReason, /cannot support this study's claimed classes/);
  assert.deepEqual(unsizableArtifact.counts, { present: 0, absent: 0, uncertain: 100, total: 100 });

  // The pool is REQUIRED: a run that skipped the preregistered gate must not
  // read like a run that passed it.
  const noPool = run([
    "scripts/calibration-v4-pilot-sizing.mjs",
    "--resolved-labels", path.join(outDir, "resolved-labels.json"),
    "--frame-tasks", path.join(pilotFrameRoot, "frame-tasks.json"),
    "--out", path.join(pilotRoot, "pilot-sizing-nopool.json")
  ]);
  assert.notEqual(noPool.status, 0);
  assert.match(noPool.stderr, /Missing required argument --swept-eligible-pool/);

  // The claimed-class floor comes from the APPROVED artifact, not the
  // operator's keyboard: a disagreeing flag refuses by name, and the value
  // the runbook publishes agrees.
  const wrongFloor = run([
    "scripts/calibration-v4-pilot-sizing.mjs",
    "--resolved-labels", path.join(outDir, "resolved-labels.json"),
    "--frame-tasks", path.join(pilotFrameRoot, "frame-tasks.json"),
    "--minimum-per-class", "10",
    "--swept-eligible-pool", "1126",
    "--out", path.join(pilotRoot, "pilot-sizing-floor.json")
  ]);
  assert.notEqual(wrongFloor.status, 0);
  assert.match(wrongFloor.stderr, /is not the approved artifact's pinned 100/);
  assert.equal(sizingArtifact.minimumPerClass, 100);

  // A nonsense pool refuses through the one validation home.
  const badPool = run([
    "scripts/calibration-v4-pilot-sizing.mjs",
    "--resolved-labels", path.join(outDir, "resolved-labels.json"),
    "--frame-tasks", path.join(pilotFrameRoot, "frame-tasks.json"),
    "--minimum-per-class", "100",
    "--swept-eligible-pool", "-5",
    "--out", path.join(pilotRoot, "pilot-sizing-bad.json")
  ]);
  assert.notEqual(badPool.status, 0);
  assert.match(badPool.stderr, /swept eligible pool count/);

  const failedSeal = run([
    "scripts/calibration-v4-seal-label-batch.mjs",
    "--role",
    "labeler",
    "--actor",
    "alice",
    "--public-key",
    keyPath,
    "--frame-tasks",
    path.join(outRoot, "frame-tasks.json"),
    "--tasks-dir",
    path.join(outRoot, "tasks"),
    "--input",
    batchPath,
    "--output",
    path.join(root, "sealed-2.json")
  ]);
  assert.notEqual(failedSeal.status, 0);
  assert.match(failedSeal.stderr, /task bytes do not match/);
});

test("the v4 commitment producer mints an authenticated record, by EXECUTION, and refuses every forgery", async () => {
  const world = await governedWorld("approved", { dist: false });
  const studyId = `${STUDY}-prevalence-pilot`;
  const studyDir = path.join(world.root, "calibration", studyId);
  mkdirSync(studyDir, { recursive: true });
  const casesPath = path.join(world.root, "pilot-set.json");
  const caseIds = ["pilot-alpha.example", "pilot-beta.example", "pilot-gamma.example"];
  writeFileSync(
    casesPath,
    canonicalPrettyJson({
      studyId,
      candidates: caseIds.map((caseId) => ({ caseId, url: `https://${caseId}/` }))
    })
  );
  // The carrier IS the frame's candidateCommit, and pilotBatchFor seals to it.
  const carrier = CANDIDATE;
  const spawnIn = (args, env = {}) =>
    spawnSync(process.execPath, [path.join(world.scriptsDir, args[0]), ...args.slice(1)], {
      cwd: world.root,
      encoding: "utf8",
      env: { ...gitFixtureEnv(), ...env }
    });
  const build = spawnIn([
    "calibration-v4-frame-tasks.mjs", "build",
    "--study-id", studyId,
    "--detector", DETECTOR,
    "--candidate-commit", carrier,
    "--protocol-id", "independent-labeling-protocol@1",
    "--protocol-file", world.protocolPath,
    "--cases", casesPath,
    "--output-root", studyDir
  ]);
  assert.equal(build.status, 0, build.stderr);
  writeFileSync(path.join(studyDir, "pilot-carrier.txt"), `${carrier}\n`);
  writeFileSync(path.join(studyDir, "label-sealing-public-key.pem"), publicKeyPem);

  // A reviewer's REAL sealed envelope, produced by the real seal CLI.
  const frameTasks = JSON.parse(readFileSync(path.join(studyDir, "frame-tasks.json"), "utf8"));
  const built = {
    frameTasks,
    taskBytesByCaseId: new Map(
      readdirSync(path.join(studyDir, "tasks")).map((file) => [
        file.replace(/\.json$/, ""),
        readFileSync(path.join(studyDir, "tasks", file), "utf8")
      ])
    )
  };
  const batch = padV4LabelBatch(
    {
      schemaVersion: V4_LABEL_BATCH_SCHEMA_VERSION,
      artifactKind: "site-behavior-detector-calibration-label-batch-source",
      role: "labeler",
      studyId: frameTasks.studyId,
      detector: frameTasks.detector,
      candidateCommit: frameTasks.candidateCommit,
      referenceProtocolId: frameTasks.referenceProtocolId,
      frameTasksSha256: sha(`${JSON.stringify(frameTasks, null, 2)}\n`),
      cases: frameTasks.cases.map((entry, index) => ({
        caseId: entry.caseId,
        value: index === 0 ? "present" : "absent",
        evidence: { sha256: sha(`capture:${entry.caseId}`), provenance: "fixture@alice" }
      }))
    },
    frameTasks
  );
  const batchPath = path.join(world.root, "batch.json");
  writeFileSync(batchPath, canonicalPrettyJson(batch));
  // The reviewer's source is a real git worktree, as the workflow materializes
  // it: the producer records which commit and tree the sealed bytes came from.
  const sourceRoot = path.join(world.root, "reviewer-source");
  mkdirSync(sourceRoot, { recursive: true });
  const inSource = (args) => runFixtureGit(sourceRoot, args);
  inSource(["init", "--initial-branch", "main"]);
  inSource(["config", "user.email", "reviewer@example.com"]);
  inSource(["config", "user.name", "reviewer"]);
  const seal = spawnIn([
    "calibration-v4-seal-label-batch.mjs",
    "--role", "labeler",
    "--actor", "alice",
    "--public-key", path.join(studyDir, "label-sealing-public-key.pem"),
    "--frame-tasks", path.join(studyDir, "frame-tasks.json"),
    "--tasks-dir", path.join(studyDir, "tasks"),
    "--input", batchPath,
    "--output", path.join(sourceRoot, "sealed.json")
  ]);
  assert.equal(seal.status, 0, seal.stderr);
  const unpadded = JSON.parse(readFileSync(path.join(sourceRoot, "sealed.json"), "utf8"));
  unpadded.ciphertext = "YQ==";
  writeFileSync(path.join(sourceRoot, "short.json"), canonicalPrettyJson(unpadded));
  writeFileSync(path.join(sourceRoot, "mistake.json"), "private-worksheet-fixture");
  inSource(["add", "-A"]);
  inSource(["commit", "-m", "sealed envelope"]);
  const sourceCommit = inSource(["rev-parse", "HEAD"]).trim();
  const detached = path.join(world.root, "sealed-source");
  inSource(["worktree", "add", "--detach", "--no-checkout", detached, sourceCommit]);
  assert.equal(existsSync(path.join(detached, "sealed.json")), false);

  const hostedEnv = (over = {}) => ({
    GITHUB_REF: "refs/heads/main",
    GITHUB_ACTOR: "alice",
    GITHUB_TRIGGERING_ACTOR: "alice",
    GITHUB_REPOSITORY: "iAnonymous3000/site-behavior-lab",
    GITHUB_RUN_ID: "9001",
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_SHA: "b".repeat(40),
    CALIBRATION_SOURCE_COMMIT: sourceCommit,
    ...over
  });
  const mint = (over = {}, args = {}) =>
    spawnIn(
      [
        "calibration-v4-pilot-commitment-build.mjs",
        "--study-id", args.studyId ?? studyId,
        "--role", args.role ?? "labeler",
        "--source-root", detached,
        "--source-path", args.sourcePath ?? "sealed.json",
        "--output-dir", args.outputDir ?? path.join(world.root, `commitment-${Math.abs(JSON.stringify(over).length)}-${args.tag ?? "x"}`)
      ],
      hostedEnv(over)
    );

  const minted = mint({}, { tag: "ok", outputDir: path.join(world.root, "commitment-ok") });
  assert.equal(minted.status, 0, minted.stderr);
  assert.match(minted.stdout, /The plaintext was not opened/);
  const record = JSON.parse(readFileSync(path.join(world.root, "commitment-ok", "commitment.json"), "utf8"));
  // The record is the SHARED shape, bound to the pilot's own facts.
  assert.equal(record.role, "labeler");
  assert.equal(record.studyId, studyId);
  assert.equal(record.candidateCommit, carrier);
  assert.equal(record.keyId, keyId);
  assert.equal(record.producer.workflowPath, ".github/workflows/calibration-v4-pilot-commitment.yml");
  assert.equal(record.producer.actor, "alice");
  assert.equal(record.source.commit, sourceCommit);

  // A delegated dispatch is not an authenticated reviewer.
  const delegated = mint({ GITHUB_TRIGGERING_ACTOR: "mallory" }, { tag: "delegated" });
  assert.notEqual(delegated.status, 0);
  assert.match(delegated.stderr, /dispatch actor and triggering actor must be identical/);

  for (const ref of ["refs/heads/other", ""]) {
    const otherBranch = mint({ GITHUB_REF: ref }, { tag: "wrongref" });
    assert.notEqual(otherBranch.status, 0);
    assert.match(otherBranch.stderr, /GITHUB_REF/);
  }
  // Someone else's envelope: the envelope names alice, the dispatcher is bob.
  const wrongActor = mint({ GITHUB_ACTOR: "bob", GITHUB_TRIGGERING_ACTOR: "bob" }, { tag: "wrongactor" });
  assert.notEqual(wrongActor.status, 0);
  assert.match(wrongActor.stderr, /identity does not match|reviewerLogin/i);

  // A tiebreaker dispatch cannot wrap a labeler's sealed envelope.
  const wrongRole = mint({}, { role: "tiebreaker", tag: "wrongrole" });
  assert.notEqual(wrongRole.status, 0);

  const invalid = mint({}, { sourcePath: "mistake.json", tag: "mistake" });
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /valid JSON/);
  assert.doesNotMatch(invalid.stderr + invalid.stdout, /private-worksheet-fixture/);

  const short = mint({}, { sourcePath: "short.json", tag: "short" });
  assert.notEqual(short.status, 0);
  assert.match(short.stderr, /padded ciphertext length/);

  // A carrier record that disagrees with the committed frame refuses.
  writeFileSync(path.join(studyDir, "pilot-carrier.txt"), `${"e".repeat(40)}\n`);
  const wrongCarrier = mint({}, { tag: "wrongcarrier" });
  assert.notEqual(wrongCarrier.status, 0);
  assert.match(wrongCarrier.stderr, /the committed frame binds/);
  writeFileSync(path.join(studyDir, "pilot-carrier.txt"), `${carrier}\n`);

  // A tampered task byte refuses: a commitment cannot be minted against a
  // frame whose tasks drifted.
  const taskPath = path.join(studyDir, "tasks", `${caseIds[0]}.json`);
  const task = JSON.parse(readFileSync(taskPath, "utf8"));
  writeFileSync(taskPath, canonicalPrettyJson({ ...task, subjectUrl: "https://elsewhere.example/" }));
  const tamperedTask = mint({}, { tag: "task" });
  assert.notEqual(tamperedTask.status, 0);
  rmSync(taskPath);
  writeFileSync(taskPath, canonicalPrettyJson(task));

  // A pending approval refuses, like every other pilot entrypoint.
  const pending = await governedWorld("pending");
  cpSync(studyDir, path.join(pending.root, "calibration", studyId), { recursive: true });
  cpSync(sourceRoot, path.join(pending.root, "reviewer-source"), { recursive: true });
  const refused = spawnSync(
    process.execPath,
    [
      path.join(pending.scriptsDir, "calibration-v4-pilot-commitment-build.mjs"),
      "--study-id", studyId,
      "--role", "labeler",
      "--source-root", path.join(pending.root, "reviewer-source"),
      "--source-path", "sealed.json",
      "--output-dir", path.join(pending.root, "commitment")
    ],
    { cwd: pending.root, encoding: "utf8", env: { ...process.env, ...hostedEnv() } }
  );
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /not approved by a named human/);
});

// The hosted producer's hardening lives in YAML that no other test reads, and
// its artifact name restates a template the shared validator derives on its
// own. Both are checked against the workflow file itself, so a drift in either
// fails here instead of at the first real dispatch. There is no YAML parser in
// the tree, so each step is read by indentation and every check looks only at
// the step that owns the line.
function workflowSteps(workflow) {
  const lines = workflow.split("\n");
  const start = lines.findIndex((line) => line === "    steps:");
  assert.ok(start >= 0, "the workflow has one steps list");
  const steps = [];
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith("      - ")) steps.push([line]);
    else if (line.trim() === "" || line.startsWith("        ") || line.trimStart().startsWith("#")) steps.at(-1)?.push(line);
    else break;
  }
  return steps.map((stepLines) => {
    const field = (key) => {
      const at = stepLines.findIndex((line) => line.replace(/^ {6}- /, "        ").startsWith(`        ${key}:`));
      if (at < 0) return undefined;
      const inline = stepLines[at].slice(stepLines[at].indexOf(`${key}:`) + key.length + 1).trim();
      if (inline !== "|") return inline;
      const body = [];
      for (const line of stepLines.slice(at + 1)) {
        if (line.trim() !== "" && !line.startsWith("          ")) break;
        body.push(line);
      }
      return body.join("\n");
    };
    const block = (key) => {
      const at = stepLines.findIndex((line) => line === `        ${key}:`);
      const entries = new Map();
      if (at < 0) return entries;
      for (const line of stepLines.slice(at + 1)) {
        const match = /^ {10}([A-Za-z0-9_-]+): (.*)$/.exec(line);
        if (!match) break;
        entries.set(match[1], match[2]);
      }
      return entries;
    };
    return { name: field("name"), uses: field("uses"), run: field("run"), if: field("if"), with: block("with"), env: block("env") };
  });
}

function topLevelKeys(workflow, key) {
  const lines = workflow.split("\n");
  const start = lines.indexOf(`${key}:`);
  assert.ok(start >= 0, `the workflow has a top-level ${key}`);
  const keys = [];
  for (const line of lines.slice(start + 1)) {
    if (line.trim() !== "" && !line.startsWith(" ")) break;
    const match = /^ {2}(\S.*)$/.exec(line);
    if (match) keys.push(match[1]);
  }
  return keys;
}

test("the v4 pilot commitment workflow keeps v3's hardening and names the artifact the fetch derives", () => {
  const repoRoot = path.join(moduleDir, "..");
  const workflow = readFileSync(path.join(repoRoot, ...CALIBRATION_V4_PILOT_LABEL_WORKFLOW_PATH.split("/")), "utf8");
  const steps = workflowSteps(workflow);
  const stepNamed = (name) => {
    const found = steps.filter((step) => step.name === name);
    assert.equal(found.length, 1, `exactly one step is named ${name}`);
    return found[0];
  };

  // Dispatch only, read-only, no secret and no environment to reach.
  assert.deepEqual(topLevelKeys(workflow, "on"), ["workflow_dispatch:"]);
  assert.deepEqual(topLevelKeys(workflow, "permissions"), ["contents: read"]);
  assert.doesNotMatch(workflow, /^ +permissions:/m, "no job widens the workflow's permissions");
  assert.doesNotMatch(workflow, /:\s*write\b/);
  assert.doesNotMatch(workflow, /secrets\./);
  assert.doesNotMatch(workflow, /^\s*environment:/m);
  assert.match(workflow, /^ {4}runs-on: ubuntu-24\.04$/m);

  // The trusted tree is the dispatched commit, checked out with no credentials.
  const checkouts = steps.filter((step) => step.uses?.startsWith("actions/checkout@"));
  assert.equal(checkouts.length, 1);
  assert.equal(checkouts[0].with.get("ref"), "${{ github.sha }}");
  assert.equal(checkouts[0].with.get("persist-credentials"), "false");

  // Every free string reaches a shell through env, never by interpolation.
  const runBodies = steps.filter((step) => step.run !== undefined);
  assert.ok(runBodies.length >= 6, "the step reader found the workflow's run steps");
  for (const step of runBodies) {
    assert.doesNotMatch(step.run, /\$\{\{/, `${step.name} interpolates an expression into its shell`);
  }

  // The closed identity check runs before anything installs or reads the
  // reviewer's commit, and refuses a delegated dispatch and a non-pilot study.
  const identity = stepNamed("Verify closed dispatch identity");
  for (const line of [
    '[[ "$CALIBRATION_STUDY_ID" =~ ^[a-z0-9][a-z0-9._-]{0,99}$ ]]',
    '[[ "$CALIBRATION_STUDY_ID" == *-prevalence-pilot ]]',
    '[[ "$SOURCE_REF" =~ ^[0-9a-f]{40}$ ]]',
    '[[ "$SOURCE_PATH" != *..* ]]',
    'test "$ROLE" = "labeler" || test "$ROLE" = "tiebreaker"',
    'test "$GITHUB_ACTOR" = "$GITHUB_TRIGGERING_ACTOR"'
  ]) {
    assert.ok(identity.run.split("\n").some((bodyLine) => bodyLine.trim() === line), `the identity check runs ${line}`);
  }
  const install = stepNamed("Install trusted verifier dependencies");
  assert.equal(install.run, "npm ci --ignore-scripts --no-audit --no-fund");
  const materialize = stepNamed("Materialize the reviewer's sealed source as data only");
  const produce = stepNamed("Validate and wrap the ciphertext commitment");
  assert.ok(steps.indexOf(identity) < steps.indexOf(install));
  const check = stepNamed("Check the approved study and reproduce its committed frame");
  assert.match(workflow, /^    if: github\.repository == 'iAnonymous3000\/site-behavior-lab' && github\.ref == 'refs\/heads\/main'$/m);
  assert.equal(checkouts[0].with.get("fetch-depth"), "0");
  assert.match(identity.run, /test "\$\(git rev-parse HEAD\)" = "\$GITHUB_SHA"/);
  assert.match(check.run, /node scripts\/calibration-v4-pilot-preflight\.mjs --check "\$CALIBRATION_STUDY_ID"/);
  assert.match(check.run, /node scripts\/calibration-v4-pilot-carrier-check\.mjs .*?\n\s*--study-dir "calibration\/\$CALIBRATION_STUDY_ID" --upstream-ref "\$GITHUB_SHA"/);
  assert.match(materialize.run, /git worktree add --detach --no-checkout "\$RUNNER_TEMP\/calibration-v4-pilot-source" "\$SOURCE_REF"/);
  assert.ok(steps.indexOf(install) < steps.indexOf(check));
  assert.ok(steps.indexOf(check) < steps.indexOf(materialize));
  assert.ok(steps.indexOf(materialize) < steps.indexOf(produce));
  assert.match(produce.run, /CALIBRATION_SOURCE_COMMIT="\$SOURCE_REF" node scripts\/calibration-v4-pilot-commitment-build\.mjs /);
  assert.ok(existsSync(path.join(repoRoot, "scripts", "calibration-v4-pilot-commitment-build.mjs")));
  assert.match(produce.run, /--output-dir "\$RUNNER_TEMP\/calibration-v4-pilot-commitment"$/m);
  const cleanup = stepNamed("Remove the data-only worktree");
  assert.equal(cleanup.if, "always()");

  // The one upload carries the producer's record, under the name the shared
  // validator derives from the reviewer's coordinates. Substituting concrete
  // values into the workflow's own template and authenticating the result
  // binds the two without restating either.
  const uploads = steps.filter((step) => step.uses?.startsWith("actions/upload-artifact@"));
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].with.get("path"), "${{ runner.temp }}/calibration-v4-pilot-commitment/commitment.json");
  assert.equal(uploads[0].with.get("if-no-files-found"), "error");
  assert.equal(uploads[0].with.get("overwrite"), "false");
  assert.equal(uploads[0].with.get("include-hidden-files"), "false");
  const template = uploads[0].with.get("name");
  const expression = /\$\{\{ ([a-z_.]+) \}\}/g;
  assert.deepEqual(
    [...template.matchAll(expression)].map((match) => match[1]).sort(),
    ["github.run_attempt", "github.run_id", "inputs.role", "inputs.study_id"]
  );
  const studyId = `${STUDY}-prevalence-pilot`;
  const headSha = "c".repeat(40);
  for (const role of ["labeler", "tiebreaker"]) {
    const coordinate = { role, runId: 4242, runAttempt: 2, artifactId: 77, archiveSha256: "1".repeat(64) };
    const values = {
      "inputs.role": role,
      "inputs.study_id": studyId,
      "github.run_id": String(coordinate.runId),
      "github.run_attempt": String(coordinate.runAttempt)
    };
    const uploadedName = template.replace(expression, (_, name) => values[name]);
    const authenticated = validateCalibrationLabelCommitmentGithubMetadata({
      studyId,
      coordinate,
      expectedWorkflowPath: CALIBRATION_V4_PILOT_LABEL_WORKFLOW_PATH,
      run: {
        id: coordinate.runId,
        run_attempt: coordinate.runAttempt,
        event: "workflow_dispatch",
        path: CALIBRATION_V4_PILOT_LABEL_WORKFLOW_PATH,
        head_branch: "main",
        head_sha: headSha,
        conclusion: "success",
        run_started_at: "2026-10-29T10:00:00Z",
        updated_at: "2026-10-29T10:05:00Z",
        actor: { login: "alice" },
        triggering_actor: { login: "alice" },
        repository: { full_name: "iAnonymous3000/site-behavior-lab" }
      },
      artifacts: {
        total_count: 1,
        artifacts: [
          {
            id: coordinate.artifactId,
            name: uploadedName,
            expired: false,
            size_in_bytes: 1_024,
            digest: `sha256:${coordinate.archiveSha256}`,
            created_at: "2026-10-29T10:04:00Z",
            expires_at: "2027-01-27T10:04:00Z",
            workflow_run: { id: coordinate.runId, head_sha: headSha }
          }
        ]
      }
    });
    assert.equal(authenticated.artifactName, uploadedName);
  }
});

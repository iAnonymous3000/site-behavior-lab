import { readFileSync } from "node:fs";
import path from "node:path";
import {
  addAssembledCalibrationToMeasurementBinding,
  canonicalPrettyJson,
  readJsonFile,
  sha256Hex,
  validateCalibrationCandidateFiles
} from "./calibration-study-lib.mjs";

/**
 * Historical binding helper. Records the supplied attestation bytes for
 * independent verification. It does not establish that the signature
 * or producer identity is valid. See the release verifier.
 * Retained to exercise the archived file contract.
 */
export function finalizeCalibrationStudy({ rootDir, studyId, detector, candidateCommit, bundleSource, producerCommit }) {
  const options = { studyId, detector, candidateCommit, bundleSource };
  const absolute = (relative) => repositoryFile(rootDir, relative);
  const candidate = validateCalibrationCandidateFiles(
    rootDir,
    options.studyId
  );
  if (candidate.preregistration.detector !== options.detector) {
    throw new Error("finalization detector does not match the preregistered study");
  }

  const studyRoot = `calibration/${options.studyId}`;
  const corePaths = {
    study: `${studyRoot}/study.json`,
    analysis: `${studyRoot}/analysis.json`,
    runtimeReceipt: `${studyRoot}/runtime-receipt.json`,
    artifactManifest: `${studyRoot}/artifact-manifest.json`,
    labelsManifest: `${studyRoot}/labels-manifest.json`,
    bundle: `${studyRoot}/runtime-receipt.sigstore.json`
  };
  // The custody files the assembler wrote beside the study: the study names
  // each by its digest, and the binding requires all three.
  const custodyFiles = [
    ["labelRosterAuthorizationSha256", `${studyRoot}/label-roster-authorization.json`],
    ["rosterSelectionLedgerSha256", `${studyRoot}/roster-selection-ledger.json`],
    ["acquisitionAttemptLedgerSha256", `${studyRoot}/acquisition-attempt-ledger.json`]
  ].map(([field, custodyPath]) => ({ field, path: custodyPath, read: readJsonFile(absolute(custodyPath), custodyPath) }));
  const studyRead = readJsonFile(
    absolute(corePaths.study),
    corePaths.study
  );
  const analysisRead = readJsonFile(
    absolute(corePaths.analysis),
    corePaths.analysis
  );
  const receiptRead = readJsonFile(
    absolute(corePaths.runtimeReceipt),
    corePaths.runtimeReceipt
  );
  const manifestRead = readJsonFile(
    absolute(corePaths.artifactManifest),
    corePaths.artifactManifest
  );
  const labelsManifestRead = readJsonFile(
    absolute(corePaths.labelsManifest),
    corePaths.labelsManifest
  );
  for (const [label, read] of [
    ["study", studyRead],
    ["analysis", analysisRead],
    ["runtime receipt", receiptRead],
    ["artifact manifest", manifestRead],
    ["labels manifest", labelsManifestRead],
    ...custodyFiles.map((custody) => [custody.path, custody.read])
  ]) {
    if (read.text !== canonicalPrettyJson(read.value)) {
      throw new Error(`${label} is not canonical pretty JSON`);
    }
  }
  if (
    studyRead.value?.release?.buildCommit !== options.candidateCommit ||
    receiptRead.value?.candidateCommit !== options.candidateCommit ||
    receiptRead.value?.producerCommit !== producerCommit
  ) {
    throw new Error(
      "prepared calibration carrier does not bind candidate C and its trusted producer parent"
    );
  }
  const outputs = receiptRead.value?.outputs;
  if (
    outputs?.studySha256 !== sha256Hex(studyRead.text) ||
    outputs?.analysisSha256 !== sha256Hex(analysisRead.text) ||
    outputs?.artifactManifestSha256 !== sha256Hex(manifestRead.text) ||
    outputs?.labelsManifestSha256 !== sha256Hex(labelsManifestRead.text)
  ) {
    throw new Error("prepared calibration outputs do not match the attested receipt");
  }
  verifyManifestArtifacts(manifestRead.value, studyRoot, options.studyId, absolute);
  for (const custody of custodyFiles) {
    if (studyRead.value?.[custody.field] !== sha256Hex(custody.read.text)) {
      throw new Error(`${custody.path} is not the one the study binds`);
    }
  }

  const bundleBytes = readFileSync(options.bundleSource);
  if (bundleBytes.byteLength < 2 || bundleBytes.byteLength > 32 * 1024 * 1024) {
    throw new Error("calibration attestation bundle is outside the byte bound");
  }
  const assembled = {
    study: studyRead.value,
    files: [
      { path: corePaths.study, text: studyRead.text },
      { path: corePaths.analysis, text: analysisRead.text },
      { path: corePaths.runtimeReceipt, text: receiptRead.text },
      { path: corePaths.artifactManifest, text: manifestRead.text },
      { path: corePaths.labelsManifest, text: labelsManifestRead.text },
      ...custodyFiles.map((custody) => ({ path: custody.path, text: custody.read.text }))
    ]
  };
  const entry = addAssembledCalibrationToMeasurementBinding(
    rootDir,
    candidate,
    assembled,
    {
      path: corePaths.bundle,
      bytes: bundleBytes,
      sha256: sha256Hex(bundleBytes)
    }
  );
  return entry;
}

function verifyManifestArtifacts(manifest, expectedRoot, studyId, absolute) {
  if (
    manifest?.schemaVersion !== 1 ||
    manifest?.artifactKind !==
      "site-behavior-detector-calibration-artifact-manifest" ||
    manifest?.studyId !== studyId ||
    !Array.isArray(manifest.artifacts)
  ) {
    throw new Error("calibration artifact manifest identity is invalid");
  }
  const expected = [];
  for (const artifact of manifest.artifacts) {
    if (
      typeof artifact?.path !== "string" ||
      !artifact.path.startsWith(`${expectedRoot}/artifacts/`) ||
      typeof artifact.sha256 !== "string" ||
      !/^[0-9a-f]{64}$/.test(artifact.sha256)
    ) {
      throw new Error("calibration artifact manifest contains an invalid path or digest");
    }
    const bytes = readFileSync(absolute(artifact.path));
    if (sha256Hex(bytes) !== artifact.sha256) {
      throw new Error(`calibration artifact digest mismatch at ${artifact.path}`);
    }
    expected.push(artifact.path);
  }
  if (
    new Set(expected).size !== expected.length ||
    JSON.stringify(expected) !== JSON.stringify([...expected].sort((a, b) => a.localeCompare(b)))
  ) {
    throw new Error("calibration artifact manifest paths must be unique and sorted");
  }
}

function repositoryFile(rootDir, relative) {
  const resolved = path.resolve(rootDir, ...relative.split("/"));
  if (!resolved.startsWith(`${rootDir}${path.sep}`)) {
    throw new Error("calibration finalization path escapes the repository");
  }
  return resolved;
}

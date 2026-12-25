import { createHash } from "node:crypto";
import { canonicalPrettyJson, sha256Hex } from "./calibration-study-lib.mjs";

/**
 * Deterministic frame draw for a calibration study.
 *
 * The seed is the SHA-256 of the committed plan with an empty cases
 * array. The frame and final preregistration are outputs of later steps.
 * For a fixed seed and pool, sort by sha256(seed + "\n" + url) and take
 * the first N entries. Independent review of the frozen inputs is needed
 * to establish that nobody selected those inputs after trying draws.
 */

export const CALIBRATION_FRAME_DRAW_VERSION = "sha256-key-sort@2";

/** Case ids are opaque and non-identifying: nothing about the site leaks in. */
export function caseIdForIndex(index) {
  return `case-${String(index + 1).padStart(4, "0")}`;
}

export function drawKey(seed, url) {
  return createHash("sha256").update(`${seed}\n${url}`).digest("hex");
}

/**
 * Draw exactly `count` candidates from `pool`.
 *
 * Refuses a pool with duplicate URLs. A duplicate would carry two draw keys for
 * one site, giving it two chances and quietly breaking both the
 * equal-probability claim and the study's `independentUnits` declaration.
 */
export function drawFrame(pool, seed, count) {
  if (!Array.isArray(pool) || pool.length === 0) {
    throw new Error("pool must be a non-empty array");
  }
  if (!/^[0-9a-f]{64}$/.test(seed)) {
    throw new Error("seed must be 64 lowercase hex characters");
  }
  if (!Number.isSafeInteger(count) || count <= 0) {
    throw new Error("count must be a positive integer");
  }
  if (count > pool.length) {
    throw new Error(`cannot draw ${count} cases from a pool of ${pool.length}`);
  }
  const urls = new Set();
  const keyed = pool.map((entry) => {
    const url = typeof entry === "string" ? entry : entry?.url;
    const parsed = typeof url === "string" && url.startsWith("https://") && URL.parse(url);
    if (!parsed || parsed.username || parsed.password) {
      throw new Error("pool entry is not an https url without credentials");
    }
    // A fragment is not sent on the wire. Keep the submitted spelling for
    // the frozen draw key but compare the parsed target for uniqueness.
    parsed.hash = "";
    if (urls.has(parsed.href)) throw new Error("pool contains the same URL more than once");
    urls.add(parsed.href);
    return { url, key: drawKey(seed, url) };
  });
  // Ties on a 256-bit key do not occur in practice; the url tiebreak keeps the
  // ordering total anyway, so the draw stays deterministic by construction
  // rather than by luck.
  keyed.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : a.url < b.url ? -1 : 1));
  return keyed.slice(0, count).map((entry, index) => ({
    caseId: caseIdForIndex(index),
    url: entry.url,
    drawKey: entry.key
  }));
}

export function selectionArtifact({ studyId, detector, caseId, url }) {
  return {
    schemaVersion: 1,
    artifactKind: "site-behavior-detector-calibration-selection",
    studyId,
    detector,
    caseId,
    url
  };
}

export function conditionArtifact({ studyId, detector, caseId, measurementCondition }) {
  return {
    schemaVersion: 1,
    artifactKind: "site-behavior-detector-calibration-condition",
    studyId,
    detector,
    caseId,
    // Only the three request axes; `interpretation` belongs to the plan's
    // measurement condition and is not part of what the runner is handed.
    request: {
      device: measurementCondition.device,
      gpcEnabled: measurementCondition.gpcEnabled,
      consentMode: measurementCondition.consentMode
    }
  };
}

/**
 * Build every case's exact frozen bytes and the plan rows that digest them.
 *
 * Serialization is `canonicalPrettyJson`, matching what the acquisition-side
 * validator recomputes; a different indent would produce a different SHA-256
 * and fail closed at acquisition, after the ceremony had already started.
 */
export function buildFrameArtifacts({ drawn, studyId, detector, measurementCondition }) {
  return drawn.map((entry) => {
    const selection = selectionArtifact({ studyId, detector, caseId: entry.caseId, url: entry.url });
    const condition = conditionArtifact({
      studyId,
      detector,
      caseId: entry.caseId,
      measurementCondition
    });
    const selectionText = canonicalPrettyJson(selection);
    const conditionText = canonicalPrettyJson(condition);
    return {
      caseId: entry.caseId,
      url: entry.url,
      drawKey: entry.drawKey,
      selectionText,
      conditionText,
      selectionDigest: sha256Hex(selectionText),
      conditionDigest: sha256Hex(conditionText)
    };
  });
}

export { sha256Hex };

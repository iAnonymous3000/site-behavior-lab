import { canonicalJson } from "./scan-report-v2-fingerprints";
import { sha256Hex } from "./sha256";
import {
  DETECTOR_REASON_CODES,
  DETECTOR_STATUS_REASON_CODES,
  detectorStatusReasonIsValid,
  isDetectorReasonCode
} from "./detector-status-contract";
import {
  DETECTOR_OBLIGATION_CONTRACT_VERSION,
  DETECTOR_OBLIGATION_REGISTRY_DIGEST
} from "./detector-obligations";
import {
  SERVICE_ROLE_TAXONOMY_DIGEST,
  SERVICE_ROLE_TAXONOMY_VERSION
} from "./service-role";
import {
  DETECTOR_IDS,
  type CaptureLossEntry,
  type CookieMutation,
  type DetectorId,
  type DetectorLedger,
  type DetectorStatus,
  type EvidenceFamily,
  type PhaseId,
  type PhaseKind,
  type PhaseSpan,
  type QualityFacts,
  type StorageMutation
} from "./scan-report-v2";
import type { CookieRecord, StorageRecord } from "./types";

/**
 * Internal measurement kernel for the Node producer. It records facts only:
 * sequential phase clocks, request-to-phase attribution, detector outcomes,
 * budget/capture loss, and boundary-state mutations. Wire quality and claims
 * remain derived by the versioned evaluators.
 */

export {
  DETECTOR_REASON_CODES,
  DETECTOR_STATUS_REASON_CODES,
  isDetectorReasonCode,
  isDetectorReasonForStatus
} from "./detector-status-contract";

export const DETECTOR_REGISTRY_VERSION = "node-detectors-v30";

export const DETECTOR_VERSIONS: Readonly<Record<DetectorId, string>> = {
  "fingerprint-heuristics": "fingerprint-observer@16",
  "keystroke-exfiltration": "synthetic-sentinel@7",
  "cname-uncloaking": "dns-cname-chain@6",
  "pixel-events": "pixel-request-decoder@7",
  "consent-banner": "consent-control-and-state@6",
  "privacy-policy": "policy-text-cross-check@17"
};

export const FINGERPRINT_EVENT_APIS = [
  "canvas.convertToBlob",
  "canvas.getImageData",
  "canvas.measureText",
  "canvas.toBlob",
  "canvas.toDataURL",
  "webgl.getParameter.UNMASKED_RENDERER_WEBGL",
  "webgl.getParameter.UNMASKED_VENDOR_WEBGL",
  "webgl.readPixels",
  "webgl2.getParameter.UNMASKED_RENDERER_WEBGL",
  "webgl2.getParameter.UNMASKED_VENDOR_WEBGL",
  "webgl2.readPixels",
  "audio.OfflineAudioContext.createAnalyser",
  "audio.OfflineAudioContext.createDynamicsCompressor",
  "audio.OfflineAudioContext.createOscillator",
  "audio.OfflineAudioContext.startRendering",
  "audio.createAnalyser",
  "webrtc.RTCPeerConnection",
  "webrtc.RTCPeerConnection.createDataChannel",
  "webrtc.RTCPeerConnection.createOffer",
  "webrtc.RTCPeerConnection.setLocalDescription"
] as const;
export const CANVAS_READ_APIS = ["canvas.convertToBlob", "canvas.getImageData", "canvas.toBlob", "canvas.toDataURL"] as const;
export const WEBGL_READ_APIS = ["webgl.readPixels", "webgl2.readPixels"] as const;
export const WEBGL_PARAMETERS = [
  "webgl.getParameter.UNMASKED_RENDERER_WEBGL",
  "webgl.getParameter.UNMASKED_VENDOR_WEBGL",
  "webgl2.getParameter.UNMASKED_RENDERER_WEBGL",
  "webgl2.getParameter.UNMASKED_VENDOR_WEBGL"
] as const;
export const AUDIO_FINGERPRINT_APIS = [
  "audio.OfflineAudioContext.createAnalyser",
  "audio.OfflineAudioContext.createDynamicsCompressor",
  "audio.OfflineAudioContext.createOscillator",
  "audio.OfflineAudioContext.startRendering",
  "audio.createAnalyser"
] as const;
export const SESSION_RECORDING_EVENTS = [
  "click", "input", "keydown", "keyup", "mousedown", "mousemove", "mouseup", "pointerdown", "pointermove",
  "pointerup", "scroll", "selectionchange", "touchmove", "touchstart", "visibilitychange", "wheel"
] as const;
export const INPUT_MONITORING_EVENTS = ["beforeinput", "change", "input", "keydown", "keypress", "keyup", "paste"] as const;
export const LISTENER_TARGETS = ["body", "contenteditable", "document", "documentElement", "input", "other", "textarea", "window"] as const;
export const KEYSTROKE_ENCODINGS = ["plain", "hex", "base64", "base64url", "md5", "sha1", "sha256"] as const;
export const KEYSTROKE_FIELD_TYPES = [
  "contenteditable", "date", "datetime-local", "email", "month", "number", "password", "search", "tel", "text",
  "textarea", "time", "url", "week", "other"
] as const;

export const DETECTOR_REGISTRY_DIGEST = sha256Hex(
  canonicalJson({
    version: DETECTOR_REGISTRY_VERSION,
    detectors: DETECTOR_VERSIONS,
    reasonCodes: [...DETECTOR_REASON_CODES].sort(),
    statusReasonCodes: DETECTOR_STATUS_REASON_CODES,
    detectorObligations: {
      version: DETECTOR_OBLIGATION_CONTRACT_VERSION,
      digest: DETECTOR_OBLIGATION_REGISTRY_DIGEST
    },
    serviceRoleTaxonomy: {
      version: SERVICE_ROLE_TAXONOMY_VERSION,
      digest: SERVICE_ROLE_TAXONOMY_DIGEST
    },
    fingerprintVocabulary: {
      eventApis: FINGERPRINT_EVENT_APIS,
      canvasReadApis: CANVAS_READ_APIS,
      webglReadApis: WEBGL_READ_APIS,
      webglParameters: WEBGL_PARAMETERS,
      audioApis: AUDIO_FINGERPRINT_APIS,
      sessionEvents: SESSION_RECORDING_EVENTS,
      inputEvents: INPUT_MONITORING_EVENTS,
      listenerTargets: LISTENER_TARGETS,
      keystrokeEncodings: KEYSTROKE_ENCODINGS,
      keystrokeFieldTypes: KEYSTROKE_FIELD_TYPES
    }
  })
);

type Clock = () => number;

export class MeasurementKernel<RequestT extends object = object> {
  private readonly phases: PhaseSpan[] = [];
  private readonly requestPhases = new WeakMap<RequestT, PhaseId>();
  private readonly losses: CaptureLossEntry[] = [];
  private readonly exhausted = new Set<string>();
  private readonly detectorState: DetectorLedger;
  private active: PhaseSpan | null = null;
  private finished = false;

  constructor(
    private readonly startedAtMs: number,
    private readonly now: Clock = Date.now
  ) {
    this.detectorState = Object.fromEntries(
      DETECTOR_IDS.map((id) => [
        id,
        { version: DETECTOR_VERSIONS[id], status: "skipped" as const, reason: "not-requested" }
      ])
    ) as DetectorLedger;
  }

  beginPhase(kind: PhaseKind): PhaseId {
    this.assertOpen();
    const at = this.elapsed();
    this.closeActive(at);
    const phaseId = this.phases.length;
    const phase: PhaseSpan = { phaseId, kind, startedAtMs: at, endedAtMs: at };
    this.phases.push(phase);
    this.active = phase;
    return phaseId;
  }

  endPhase(): void {
    this.assertOpen();
    this.closeActive(this.elapsed());
  }

  currentPhaseId(): PhaseId {
    if (!this.active) throw new Error("No measurement phase is active.");
    return this.active.phaseId;
  }

  elapsed(): number {
    return Math.max(0, Math.floor(this.now() - this.startedAtMs));
  }

  tagRequest(request: RequestT): PhaseId {
    const phaseId = this.currentPhaseId();
    this.requestPhases.set(request, phaseId);
    return phaseId;
  }

  phaseForRequest(request: RequestT): PhaseId | null {
    return this.requestPhases.get(request) ?? null;
  }

  setDetector(id: DetectorId, status: DetectorStatus, input: { reason?: string; phaseId?: PhaseId } = {}): void {
    this.assertOpen();
    if (input.reason !== undefined && !isDetectorReasonCode(input.reason)) {
      throw new Error(`Unknown detector reason code: ${input.reason}`);
    }
    assertDetectorStatusReason(status, input.reason);
    this.detectorState[id] = {
      version: DETECTOR_VERSIONS[id],
      status,
      ...(input.reason ? { reason: input.reason } : {}),
      ...(input.phaseId !== undefined ? { phaseId: input.phaseId } : {})
    };
  }

  recordCaptureLoss(entry: CaptureLossEntry): void {
    this.assertOpen();
    if (!Number.isInteger(entry.count) || entry.count <= 0) {
      throw new Error("Capture loss count must be a positive integer.");
    }
    this.losses.push({ ...entry });
  }

  exhaustBudget(input: {
    name: string;
    family: EvidenceFamily;
    phaseId?: PhaseId | null;
    kind?: CaptureLossEntry["kind"];
    count?: number;
  }): void {
    this.assertOpen();
    const name = input.name.trim();
    if (!name) throw new Error("Budget name is required.");
    if (this.exhausted.has(name)) return;
    this.exhausted.add(name);
    this.recordCaptureLoss({
      family: input.family,
      phaseId: input.phaseId === undefined ? this.active?.phaseId ?? null : input.phaseId,
      kind: input.kind ?? "cap",
      count: input.count ?? 1,
      detail: name
    });
  }

  finish(): { phases: PhaseSpan[]; detectors: DetectorLedger; budgetsExhausted: string[]; captureLoss: CaptureLossEntry[] } {
    if (!this.finished) {
      this.closeActive(this.elapsed());
      this.finished = true;
    }
    return {
      phases: this.phases.map((phase) => ({ ...phase })),
      detectors: cloneDetectorLedger(this.detectorState),
      budgetsExhausted: [...this.exhausted].sort(),
      captureLoss: this.losses.map((entry) => ({ ...entry }))
    };
  }

  qualityFacts(input: {
    status: number | null;
    botWallTitleMatched: boolean;
    navigationSettled: boolean;
  }): QualityFacts {
    const measurement = this.finish();
    return {
      status: input.status,
      botWallTitleMatched: input.botWallTitleMatched,
      navigationSettled: input.navigationSettled,
      budgetsExhausted: measurement.budgetsExhausted,
      captureLoss: measurement.captureLoss
    };
  }

  private closeActive(at: number): void {
    if (!this.active) return;
    this.active.endedAtMs = Math.max(this.active.startedAtMs, at);
    this.active = null;
  }

  private assertOpen(): void {
    if (this.finished) throw new Error("Measurement kernel is already finished.");
  }
}

function assertDetectorStatusReason(status: DetectorStatus, reason: string | undefined): void {
  if (detectorStatusReasonIsValid({ status, reason })) return;
  if (status === "complete") throw new Error("A complete detector cannot carry a failure/skip reason.");
  if (reason === undefined) throw new Error(`A ${status} detector must carry a reason code.`);
  throw new Error(`Detector reason ${reason} is incompatible with status ${status}.`);
}

export function deriveCookieMutations(
  snapshots: ReadonlyArray<{ phaseId: PhaseId; records: readonly CookieRecord[] }>
): CookieMutation[] {
  return deriveMutations(
    snapshots,
    (cookie) => JSON.stringify([cookie.name, cookie.domain, cookie.path]),
    (phaseId, op, cookie) => ({ phaseId, op, cookie: { ...cookie } })
  );
}

export function deriveStorageMutations(
  snapshots: ReadonlyArray<{ phaseId: PhaseId; records: readonly StorageRecord[] }>,
  truncatedPhases: ReadonlySet<PhaseId> = new Set()
): StorageMutation[] {
  return deriveMutations(
    snapshots,
    (entry) => `${entry.area}\u0000${entry.key}`,
    (phaseId, op, entry) => ({ phaseId, op, entry: { ...entry } }),
    truncatedPhases
  );
}

function deriveMutations<T, Mutation>(
  snapshots: ReadonlyArray<{ phaseId: PhaseId; records: readonly T[] }>,
  keyOf: (record: T) => string,
  mutation: (phaseId: PhaseId, op: "added" | "changed" | "removed", record: T) => Mutation,
  truncatedPhases?: ReadonlySet<PhaseId>
): Mutation[] {
  const result: Mutation[] = [];
  let previous: readonly T[] = [];
  let previousIncomplete = false;
  for (const { phaseId, records } of snapshots) {
    const incomplete = truncatedPhases?.has(phaseId) === true;
    if (!incomplete && !previousIncomplete) {
      // A browser may return several cookies with the same public key.
      // Cancel unchanged copies first so enumeration order cannot turn a
      // removal into a change. No raw values or partition IDs are needed.
      const oldCopies = new Map<string, number[]>();
      previous.forEach((record, index) => {
        const signature = canonicalJson(record);
        const indices = oldCopies.get(signature) ?? [];
        indices.push(index);
        oldCopies.set(signature, indices);
      });
      const matched = new Set<number>();
      const unmatched = records.filter(record => {
        const index = oldCopies.get(canonicalJson(record))?.pop();
        if (index === undefined) return true;
        matched.add(index);
        return false;
      });
      const candidates = new Map<string, number[]>();
      previous.forEach((record, index) => {
        if (matched.has(index)) return;
        const key = keyOf(record);
        const indices = candidates.get(key) ?? [];
        indices.push(index);
        candidates.set(key, indices);
      });
      for (const record of unmatched) {
        const index = candidates.get(keyOf(record))?.pop();
        if (index !== undefined) matched.add(index);
        result.push(mutation(phaseId, index === undefined ? "added" : "changed", record));
      }
      previous.forEach((record, index) => {
        if (!matched.has(index)) result.push(mutation(phaseId, "removed", record));
      });
    }
    previous = records;
    previousIncomplete = incomplete;
  }
  return result;
}

function cloneDetectorLedger(source: DetectorLedger): DetectorLedger {
  return Object.fromEntries(
    DETECTOR_IDS.map((id) => [id, { ...source[id] }])
  ) as DetectorLedger;
}

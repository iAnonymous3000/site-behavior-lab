import type { FingerprintDetectionSummary } from "./types";

/** v1 tolerates extra keys on import. Carry only the declared evidence across public boundaries. */
export function copyDetection(detection: FingerprintDetectionSummary): FingerprintDetectionSummary {
  switch (detection.kind) {
    case "canvas-fingerprinting":
      return {
        kind: detection.kind,
        heuristic: detection.heuristic,
        count: detection.count,
        evidence: {
          readApis: [...detection.evidence.readApis],
          maxCanvasWidth: detection.evidence.maxCanvasWidth,
          maxCanvasHeight: detection.evidence.maxCanvasHeight,
          maxDistinctTextCharacters: detection.evidence.maxDistinctTextCharacters,
          maxTextWriteCalls: detection.evidence.maxTextWriteCalls
        }
      };
    case "canvas-font-fingerprinting":
      return {
        kind: detection.kind,
        heuristic: detection.heuristic,
        count: detection.count,
        evidence: {
          measureTextCalls: detection.evidence.measureTextCalls,
          maxDistinctFonts: detection.evidence.maxDistinctFonts,
          maxDistinctTextSamples: detection.evidence.maxDistinctTextSamples,
          maxTextLength: detection.evidence.maxTextLength
        }
      };
    case "webgl-fingerprinting":
      return {
        kind: detection.kind,
        heuristic: detection.heuristic,
        count: detection.count,
        evidence: {
          readApis: [...detection.evidence.readApis],
          parameters: [...detection.evidence.parameters],
          getParameterCalls: detection.evidence.getParameterCalls,
          readPixelsCalls: detection.evidence.readPixelsCalls
        }
      };
    case "audio-fingerprinting":
      return {
        kind: detection.kind,
        heuristic: detection.heuristic,
        count: detection.count,
        evidence: {
          apis: [...detection.evidence.apis],
          offlineRenderCalls: detection.evidence.offlineRenderCalls,
          oscillatorCalls: detection.evidence.oscillatorCalls,
          compressorCalls: detection.evidence.compressorCalls,
          analyserCalls: detection.evidence.analyserCalls
        }
      };
    case "webrtc-fingerprinting":
      return {
        kind: detection.kind,
        heuristic: detection.heuristic,
        count: detection.count,
        evidence: {
          constructorCalls: detection.evidence.constructorCalls,
          createDataChannelCalls: detection.evidence.createDataChannelCalls,
          createOfferCalls: detection.evidence.createOfferCalls,
          setLocalDescriptionCalls: detection.evidence.setLocalDescriptionCalls
        }
      };
    case "session-recording":
      return {
        kind: detection.kind,
        heuristic: detection.heuristic,
        count: detection.count,
        evidence: {
          eventTypes: [...detection.evidence.eventTypes],
          listenerTargets: [...detection.evidence.listenerTargets],
          thirdPartyOrigins: [...detection.evidence.thirdPartyOrigins],
          totalListenerCalls: detection.evidence.totalListenerCalls
        }
      };
    case "input-monitoring":
      return {
        kind: detection.kind,
        heuristic: detection.heuristic,
        count: detection.count,
        evidence: {
          eventTypes: [...detection.evidence.eventTypes],
          listenerTargets: [...detection.evidence.listenerTargets],
          thirdPartyOrigins: [...detection.evidence.thirdPartyOrigins],
          totalListenerCalls: detection.evidence.totalListenerCalls
        }
      };
    case "keystroke-exfiltration":
      return {
        kind: detection.kind,
        heuristic: detection.heuristic,
        count: detection.count,
        evidence: {
          recipients: [...detection.evidence.recipients],
          encodings: [...detection.evidence.encodings],
          fieldsTyped: detection.evidence.fieldsTyped,
          fieldTypes: [...detection.evidence.fieldTypes]
        }
      };
  }
}

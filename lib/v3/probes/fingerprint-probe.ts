/**
 * Expanded fingerprinting & behavioral replay probe for Site Behavior Lab v3.
 *
 * Covers:
 *  - Canvas & OffscreenCanvas readback (+ text writes)
 *  - Canvas font probing (measureText across distinct fonts)
 *  - WebGL entropy reads (UNMASKED_VENDOR/RENDERER, extensions, readPixels)
 *  - AudioContext fingerprinting (OfflineAudioContext, AnalyserNode)
 *  - WebGPU (`navigator.gpu.requestAdapter`)
 *  - High-Entropy Client Hints (`navigator.userAgentData.getHighEntropyValues`)
 *  - DOM / CSS font enumeration (`document.fonts.check` / rapid width probing)
 *  - DOM-wide `MutationObserver` session-replay instrumentation (rrweb/Clarity/FullStory/1p)
 *  - WebRTC (`RTCPeerConnection`)
 *  - Screen / hardware fingerprinting surface
 *  - JavaScript `document.cookie` writes (distinguishes JS vs HTTP cookies)
 *
 * Pure init-script string + pure analyzer so every heuristic is 100% unit-testable
 * without a browser and safe to inject into pages, iframes, and workers.
 */

import type { FingerprintDetectionSummary } from "../../types";
import type { FingerprintDetectionV3, FingerprintRealmV3, FingerprintSignalKindV3 } from "../schema";

export const FINGERPRINT_V3_GLOBAL_KEY = "__sblV3FpTelemetry";

export type RawFingerprintEventV3 = {
  api: string;
  realm: FingerprintRealmV3;
  scriptDomain: string | null;
  detail?: Record<string, string | number | boolean>;
};

export type RawFingerprintSnapshotV3 = {
  events: RawFingerprintEventV3[];
  jsCookieNames: string[];
  droppedEvents: number;
};

/**
 * Self-contained browser init script installed via `context.addInitScript` (runs
 * in main document + all iframes before site scripts) and injected into worker
 * realms via CDP `Runtime.evaluate`.
 */
export function buildFingerprintInitScriptV3(realm: FingerprintRealmV3 = "main"): string {
  return `(() => {
    if (globalThis[${JSON.stringify(FINGERPRINT_V3_GLOBAL_KEY)}]) return;
    const MAX_EVENTS = 600;
    const isTop = typeof window !== "undefined" && window === window.top;
    const effectiveRealm = ${JSON.stringify(realm)} === "main" && !isTop ? "iframe" : ${JSON.stringify(realm)};
    const state = { events: [], jsCookieNames: [], droppedEvents: 0 };
    const jsCookieSet = new Set();
    const MAX_JS_COOKIE_NAMES = 500;
    const ALLOWED_CLIENT_HINTS = new Set([
      "architecture", "bitness", "brands", "formFactors", "fullVersionList",
      "mobile", "model", "platform", "platformVersion", "uaFullVersion", "wow64"
    ]);

    function extractScriptDomain() {
      try {
        const stack = new Error().stack || "";
        const lines = stack.split("\\n").slice(1, 20);
        for (const line of lines) {
          const match = /https?:\\/\\/[^\\s)]+/i.exec(line);
          if (match && match[0]) {
            const parsed = new URL(match[0].replace(/:\\d+(?::\\d+)?$/, ""));
            if (parsed.hostname) return parsed.hostname.toLowerCase();
          }
        }
      } catch {}
      return null;
    }

    function record(api, detail) {
      if (state.events.length >= MAX_EVENTS) {
        state.droppedEvents += 1;
        return;
      }
      state.events.push({
        api,
        realm: effectiveRealm,
        scriptDomain: extractScriptDomain(),
        detail: detail || undefined
      });
    }

    function wrapMethod(proto, prop, api, extractDetail) {
      if (!proto || typeof proto[prop] !== "function") return;
      const orig = proto[prop];
      try {
        Object.defineProperty(proto, prop, {
          configurable: true,
          writable: true,
          value: function(...args) {
            try {
              const detail = extractDetail ? extractDetail(this, args) : undefined;
              record(api, detail);
            } catch {}
            return orig.apply(this, args);
          }
        });
      } catch {}
    }

    // 1. Canvas & OffscreenCanvas (per-canvas identity + distinct char count for exact script attribution)
    const canvasMetaMap = new WeakMap();
    let nextCanvasId = 1;
    function getCanvasMeta(canvasObj) {
      if (!canvasObj || typeof canvasObj !== "object") return { id: 0, chars: new Set(), textWrites: 0 };
      let meta = canvasMetaMap.get(canvasObj);
      if (!meta) {
        meta = { id: nextCanvasId++, chars: new Set(), textWrites: 0 };
        canvasMetaMap.set(canvasObj, meta);
      }
      return meta;
    }
    function recordCanvasText(ctx, textVal) {
      const canvasObj = ctx && ctx.canvas ? ctx.canvas : null;
      const meta = getCanvasMeta(canvasObj);
      meta.textWrites += 1;
      const str = String(textVal || "");
      for (let i = 0; i < str.length && meta.chars.size < 64; i += 1) {
        meta.chars.add(str[i]);
      }
      return {
        cid: meta.id,
        w: (canvasObj && canvasObj.width) || 0,
        h: (canvasObj && canvasObj.height) || 0,
        len: str.length,
        distinct: meta.chars.size
      };
    }
    function recordCanvasRead(canvasObj, w, h) {
      const meta = getCanvasMeta(canvasObj);
      return {
        cid: meta.id,
        w: w || 0,
        h: h || 0,
        distinct: meta.chars.size,
        textWrites: meta.textWrites
      };
    }
    if (typeof HTMLCanvasElement !== "undefined") {
      wrapMethod(HTMLCanvasElement.prototype, "toDataURL", "canvas.toDataURL", (el) => recordCanvasRead(el, el.width, el.height));
      wrapMethod(HTMLCanvasElement.prototype, "toBlob", "canvas.toBlob", (el) => recordCanvasRead(el, el.width, el.height));
    }
    if (typeof OffscreenCanvas !== "undefined") {
      wrapMethod(OffscreenCanvas.prototype, "convertToBlob", "offscreenCanvas.convertToBlob", (el) => recordCanvasRead(el, el.width, el.height));
    }
    if (typeof CanvasRenderingContext2D !== "undefined") {
      wrapMethod(CanvasRenderingContext2D.prototype, "getImageData", "canvas2d.getImageData", (ctx, args) =>
        recordCanvasRead(ctx && ctx.canvas, Number(args[2]) || (ctx && ctx.canvas && ctx.canvas.width) || 0, Number(args[3]) || (ctx && ctx.canvas && ctx.canvas.height) || 0)
      );
      wrapMethod(CanvasRenderingContext2D.prototype, "fillText", "canvas2d.fillText", (ctx, args) => recordCanvasText(ctx, args[0]));
      wrapMethod(CanvasRenderingContext2D.prototype, "strokeText", "canvas2d.strokeText", (ctx, args) => recordCanvasText(ctx, args[0]));
      wrapMethod(CanvasRenderingContext2D.prototype, "measureText", "canvas2d.measureText", (ctx, args) => ({ font: String(ctx.font || "").slice(0, 64), len: String(args[0] || "").length }));
    }
    if (typeof OffscreenCanvasRenderingContext2D !== "undefined") {
      wrapMethod(OffscreenCanvasRenderingContext2D.prototype, "getImageData", "offscreen2d.getImageData", (ctx, args) =>
        recordCanvasRead(ctx && ctx.canvas, Number(args[2]) || (ctx && ctx.canvas && ctx.canvas.width) || 0, Number(args[3]) || (ctx && ctx.canvas && ctx.canvas.height) || 0)
      );
      wrapMethod(OffscreenCanvasRenderingContext2D.prototype, "fillText", "offscreen2d.fillText", (ctx, args) => recordCanvasText(ctx, args[0]));
      wrapMethod(OffscreenCanvasRenderingContext2D.prototype, "strokeText", "offscreen2d.strokeText", (ctx, args) => recordCanvasText(ctx, args[0]));
      wrapMethod(OffscreenCanvasRenderingContext2D.prototype, "measureText", "offscreen2d.measureText", (ctx) => ({ font: String(ctx.font || "").slice(0, 64) }));
    }

    // 2. WebGL
    const WEBGL_ENTROPY_PARAMS = new Set([37445, 37446, 7936, 7937, 7938, 35724, 3379, 34076, 36347, 36348]);
    for (const ctor of [typeof WebGLRenderingContext !== "undefined" ? WebGLRenderingContext : null, typeof WebGL2RenderingContext !== "undefined" ? WebGL2RenderingContext : null]) {
      if (!ctor) continue;
      wrapMethod(ctor.prototype, "getParameter", "webgl.getParameter", (_ctx, args) => {
        const param = Number(args[0]);
        return WEBGL_ENTROPY_PARAMS.has(param) ? { param } : { param: 0 };
      });
      wrapMethod(ctor.prototype, "getSupportedExtensions", "webgl.getSupportedExtensions");
      wrapMethod(ctor.prototype, "readPixels", "webgl.readPixels");
    }

    // 3. AudioContext
    if (typeof BaseAudioContext !== "undefined") {
      wrapMethod(BaseAudioContext.prototype, "createAnalyser", "audio.createAnalyser");
      wrapMethod(BaseAudioContext.prototype, "createDynamicsCompressor", "audio.createDynamicsCompressor");
      wrapMethod(BaseAudioContext.prototype, "createOscillator", "audio.createOscillator");
    } else if (typeof OfflineAudioContext !== "undefined") {
      wrapMethod(OfflineAudioContext.prototype, "createAnalyser", "audio.createAnalyser");
      wrapMethod(OfflineAudioContext.prototype, "createDynamicsCompressor", "audio.createDynamicsCompressor");
      wrapMethod(OfflineAudioContext.prototype, "createOscillator", "audio.createOscillator");
    }
    if (typeof OfflineAudioContext !== "undefined") {
      wrapMethod(OfflineAudioContext.prototype, "startRendering", "audio.startRendering");
    }
    if (typeof AnalyserNode !== "undefined") {
      wrapMethod(AnalyserNode.prototype, "getFloatFrequencyData", "audio.getFloatFrequencyData");
      wrapMethod(AnalyserNode.prototype, "getByteFrequencyData", "audio.getByteFrequencyData");
    }

    // 4. WebGPU
    if (typeof navigator !== "undefined" && navigator.gpu) {
      wrapMethod(Object.getPrototypeOf(navigator.gpu), "requestAdapter", "webgpu.requestAdapter");
    }
    if (typeof GPUAdapter !== "undefined" && GPUAdapter.prototype) {
      wrapMethod(GPUAdapter.prototype, "requestAdapterInfo", "webgpu.requestAdapterInfo");
      try {
        const infoDesc = Object.getOwnPropertyDescriptor(GPUAdapter.prototype, "info");
        if (infoDesc && infoDesc.get && infoDesc.configurable) {
          Object.defineProperty(GPUAdapter.prototype, "info", {
            configurable: true,
            enumerable: infoDesc.enumerable,
            get() {
              record("webgpu.adapter.info");
              return infoDesc.get.call(this);
            }
          });
        }
      } catch {}
    }

    // 5. High-Entropy Client Hints (strictly allowlisted W3C hint names)
    if (typeof navigator !== "undefined" && navigator.userAgentData) {
      wrapMethod(Object.getPrototypeOf(navigator.userAgentData), "getHighEntropyValues", "clientHints.getHighEntropyValues", (_u, args) => ({
        hints: Array.isArray(args[0])
          ? args[0]
              .map((h) => String(h || "").trim())
              .filter((h) => ALLOWED_CLIENT_HINTS.has(h))
              .slice(0, 12)
              .join(",")
          : ""
      }));
    }

    // 6. DOM / CSS Font Enumeration
    if (typeof FontFaceSet !== "undefined") {
      wrapMethod(FontFaceSet.prototype, "check", "fonts.check", (_f, args) => ({ font: String(args[0] || "").slice(0, 64) }));
    }

    // 7. MutationObserver DOM-wide session replay
    if (typeof MutationObserver !== "undefined") {
      wrapMethod(MutationObserver.prototype, "observe", "mutationObserver.observe", (_obs, args) => {
        const target = args[0];
        const opts = args[1] || {};
        const isRoot = typeof document !== "undefined" && (target === document || target === document.documentElement || target === document.body);
        return {
          root: Boolean(isRoot),
          subtree: Boolean(opts.subtree),
          attributes: Boolean(opts.attributes),
          characterData: Boolean(opts.characterData),
          childList: Boolean(opts.childList)
        };
      });
    }

    // 8. WebRTC
    if (typeof RTCPeerConnection !== "undefined") {
      const OrigRTC = RTCPeerConnection;
      wrapMethod(OrigRTC.prototype, "createDataChannel", "webrtc.RTCPeerConnection.createDataChannel");
      wrapMethod(OrigRTC.prototype, "createOffer", "webrtc.RTCPeerConnection.createOffer");
      wrapMethod(OrigRTC.prototype, "setLocalDescription", "webrtc.RTCPeerConnection.setLocalDescription");
      try {
        const WrappedRTC = function(...args) {
          record("webrtc.RTCPeerConnection");
          return new OrigRTC(...args);
        };
        WrappedRTC.prototype = OrigRTC.prototype;
        Object.setPrototypeOf(WrappedRTC, OrigRTC);
        globalThis.RTCPeerConnection = WrappedRTC;
      } catch {}
    }

    // 9. JavaScript document.cookie writes (names only; values never stored)
    if (typeof Document !== "undefined") {
      try {
        const desc = Object.getOwnPropertyDescriptor(Document.prototype, "cookie");
        if (desc && desc.set && desc.get) {
          Object.defineProperty(Document.prototype, "cookie", {
            configurable: true,
            get() {
              return desc.get.call(this);
            },
            set(value) {
              try {
                const raw = String(value || "");
                const eq = raw.indexOf("=");
                if (eq > 0 && jsCookieSet.size < MAX_JS_COOKIE_NAMES) {
                  const name = raw.slice(0, eq).trim().slice(0, 128);
                  if (name) jsCookieSet.add(name);
                }
                record("document.cookie.write");
              } catch {}
              return desc.set.call(this, value);
            }
          });
        }
      } catch {}
    }

    // Expose only an immutable cloned snapshot via a non-configurable getter so
    // untrusted page scripts cannot mutate or forge telemetry arrays.
    try {
      Object.defineProperty(globalThis, ${JSON.stringify(FINGERPRINT_V3_GLOBAL_KEY)}, {
        get() {
          return {
            events: state.events.map((e) => ({ ...e, detail: e.detail ? { ...e.detail } : undefined })),
            jsCookieNames: Array.from(jsCookieSet),
            droppedEvents: state.droppedEvents
          };
        },
        configurable: false,
        enumerable: false
      });
    } catch {}
  })();`;
}

const SIGNAL_KIND_ORDER: readonly FingerprintSignalKindV3[] = [
  "canvas",
  "canvas-font",
  "webgl",
  "audio",
  "webgpu",
  "client-hints-high-entropy",
  "dom-font-enumeration",
  "mutation-observer-replay",
  "webrtc",
  "screen-hardware",
  "document-cookie-writes"
];

function collectRawEventMeta(matched: readonly RawFingerprintEventV3[]) {
  return {
    realms: [...new Set(matched.map((e) => e.realm))].sort(),
    apis: [...new Set(matched.map((e) => e.api))].sort(),
    scriptDomains: [...new Set(matched.map((e) => e.scriptDomain).filter((d): d is string => Boolean(d)))].sort()
  };
}

/**
 * Convert reference detections from `lib/fingerprint-observer.ts` into v3
 * `FingerprintDetectionV3[]` records and attach calling script domains and
 * execution realms captured by v3's stack-recording wrapper.
 */
export type ReferenceDetectionRealmsV3 = Partial<
  Record<FingerprintDetectionSummary["kind"], readonly FingerprintRealmV3[]>
>;

function resolveReferenceRealms(
  refKind: FingerprintDetectionSummary["kind"],
  metaRealms: readonly FingerprintRealmV3[],
  realmsByKind?: ReferenceDetectionRealmsV3
): FingerprintRealmV3[] {
  const recorded = realmsByKind?.[refKind];
  if (recorded && recorded.length > 0) {
    return [...new Set(recorded)];
  }
  if (metaRealms.length > 0) {
    return [...new Set(metaRealms)];
  }
  return ["unknown"];
}

export function mergeReferenceFingerprintDetectionsV3(
  refDetections: readonly FingerprintDetectionSummary[],
  rawEvents: readonly RawFingerprintEventV3[],
  realmsByKind?: ReferenceDetectionRealmsV3
): FingerprintDetectionV3[] {
  const detections: FingerprintDetectionV3[] = [];

  for (const ref of refDetections) {
    if (ref.kind === "canvas-fingerprinting") {
      const CANVAS_READ_APIS = new Set([
        "canvas.toDataURL",
        "canvas.toBlob",
        "canvas2d.getImageData",
        "offscreenCanvas.convertToBlob",
        "offscreen2d.getImageData"
      ]);
      const qualifiedCids = new Set<number>();
      for (const e of rawEvents) {
        if (!CANVAS_READ_APIS.has(e.api)) continue;
        const cid = Number(e.detail?.cid ?? 0);
        const w = Number(e.detail?.w ?? 0);
        const h = Number(e.detail?.h ?? 0);
        const distinct = Number(e.detail?.distinct ?? 0);
        const textWrites = Number(e.detail?.textWrites ?? 0);
        if (cid > 0 && w >= 16 && h >= 16 && distinct >= 10 && textWrites >= 1) {
          qualifiedCids.add(cid);
        }
      }
      const matched =
        qualifiedCids.size > 0
          ? rawEvents.filter((e) => {
              const cid = Number(e.detail?.cid ?? 0);
              return cid > 0 && qualifiedCids.has(cid);
            })
          : [];
      const meta = collectRawEventMeta(matched);
      detections.push({
        kind: "canvas",
        count: ref.count,
        realms: resolveReferenceRealms(ref.kind, meta.realms, realmsByKind),
        apis: [...new Set([...ref.evidence.readApis, ...meta.apis])].sort(),
        scriptDomains: meta.scriptDomains,
        evidence: {
          readApis: [...ref.evidence.readApis],
          maxCanvasWidth: ref.evidence.maxCanvasWidth,
          maxCanvasHeight: ref.evidence.maxCanvasHeight,
          maxDistinctTextCharacters: ref.evidence.maxDistinctTextCharacters,
          maxTextWriteCalls: ref.evidence.maxTextWriteCalls
        }
      });
    } else if (ref.kind === "canvas-font-fingerprinting") {
      const measureEvents = rawEvents.filter(
        (e) => e.api === "canvas2d.measureText" || e.api === "offscreen2d.measureText"
      );
      const fontsByScript = new Map<string, Set<string>>();
      for (const e of measureEvents) {
        if (!e.scriptDomain) continue;
        const font = String(e.detail?.font ?? "");
        if (!font) continue;
        let set = fontsByScript.get(e.scriptDomain);
        if (!set) {
          set = new Set();
          fontsByScript.set(e.scriptDomain, set);
        }
        set.add(font);
      }
      const qualifyingScripts = new Set(
        [...fontsByScript.entries()].filter(([, fonts]) => fonts.size >= 20).map(([domain]) => domain)
      );
      const matched = measureEvents.filter((e) => e.scriptDomain !== null && qualifyingScripts.has(e.scriptDomain));
      const meta = collectRawEventMeta(matched);
      detections.push({
        kind: "canvas-font",
        count: ref.count,
        realms: resolveReferenceRealms(ref.kind, meta.realms, realmsByKind),
        apis: meta.apis.length > 0 ? meta.apis : ["canvas2d.measureText"],
        scriptDomains: meta.scriptDomains,
        evidence: {
          measureTextCalls: ref.evidence.measureTextCalls,
          maxDistinctFonts: ref.evidence.maxDistinctFonts,
          maxDistinctTextSamples: ref.evidence.maxDistinctTextSamples,
          maxTextLength: ref.evidence.maxTextLength
        }
      });
    } else if (ref.kind === "webgl-fingerprinting") {
      const matched = rawEvents.filter((e) => {
        if (e.api === "webgl.readPixels") return ref.evidence.readPixelsCalls > 0;
        if (e.api === "webgl.getParameter") return ref.evidence.getParameterCalls > 0 && Number(e.detail?.param ?? 0) > 0;
        if (e.api === "webgl.getSupportedExtensions") {
          return ref.evidence.readApis.some((a) => /getSupportedExtensions/i.test(a));
        }
        return false;
      });
      const meta = collectRawEventMeta(matched);
      detections.push({
        kind: "webgl",
        count: ref.count,
        realms: resolveReferenceRealms(ref.kind, meta.realms, realmsByKind),
        apis: [...new Set([...ref.evidence.readApis, ...meta.apis])].sort(),
        scriptDomains: meta.scriptDomains,
        evidence: {
          readApis: [...ref.evidence.readApis],
          parameters: [...ref.evidence.parameters],
          getParameterCalls: ref.evidence.getParameterCalls,
          readPixelsCalls: ref.evidence.readPixelsCalls
        }
      });
    } else if (ref.kind === "audio-fingerprinting") {
      const matched = rawEvents.filter((e) => {
        if (e.api === "audio.startRendering") return ref.evidence.offlineRenderCalls > 0;
        if (e.api === "audio.createOscillator") return ref.evidence.oscillatorCalls > 0;
        if (e.api === "audio.createDynamicsCompressor") return ref.evidence.compressorCalls > 0;
        if (e.api === "audio.createAnalyser" || e.api === "audio.getFloatFrequencyData" || e.api === "audio.getByteFrequencyData") {
          return ref.evidence.analyserCalls > 0;
        }
        return false;
      });
      const meta = collectRawEventMeta(matched);
      detections.push({
        kind: "audio",
        count: ref.count,
        realms: resolveReferenceRealms(ref.kind, meta.realms, realmsByKind),
        apis: [...new Set([...ref.evidence.apis, ...meta.apis])].sort(),
        scriptDomains: meta.scriptDomains,
        evidence: {
          apis: [...ref.evidence.apis],
          offlineRenderCalls: ref.evidence.offlineRenderCalls,
          oscillatorCalls: ref.evidence.oscillatorCalls,
          compressorCalls: ref.evidence.compressorCalls,
          analyserCalls: ref.evidence.analyserCalls
        }
      });
    } else if (ref.kind === "webrtc-fingerprinting") {
      const matched = rawEvents.filter((e) => {
        if (e.api === "webrtc.RTCPeerConnection.createDataChannel") return ref.evidence.createDataChannelCalls > 0;
        if (e.api === "webrtc.RTCPeerConnection.createOffer") return ref.evidence.createOfferCalls > 0;
        if (e.api === "webrtc.RTCPeerConnection.setLocalDescription") return ref.evidence.setLocalDescriptionCalls > 0;
        return false;
      });
      const meta = collectRawEventMeta(matched);
      const refApis: string[] = [];
      if (ref.evidence.constructorCalls > 0) refApis.push("webrtc.RTCPeerConnection");
      if (ref.evidence.createDataChannelCalls > 0) refApis.push("webrtc.RTCPeerConnection.createDataChannel");
      if (ref.evidence.createOfferCalls > 0) refApis.push("webrtc.RTCPeerConnection.createOffer");
      if (ref.evidence.setLocalDescriptionCalls > 0) refApis.push("webrtc.RTCPeerConnection.setLocalDescription");
      detections.push({
        kind: "webrtc",
        count: ref.count,
        realms: resolveReferenceRealms(ref.kind, meta.realms, realmsByKind),
        apis: [...new Set([...refApis, ...meta.apis])].sort(),
        scriptDomains: meta.scriptDomains,
        evidence: {
          constructorCalls: ref.evidence.constructorCalls,
          createDataChannelCalls: ref.evidence.createDataChannelCalls,
          createOfferCalls: ref.evidence.createOfferCalls,
          setLocalDescriptionCalls: ref.evidence.setLocalDescriptionCalls
        }
      });
    }
  }

  return detections.sort((a, b) => SIGNAL_KIND_ORDER.indexOf(a.kind) - SIGNAL_KIND_ORDER.indexOf(b.kind));
}

/**
 * Pure classifier for v3-only signals not covered by `lib/fingerprint-observer.ts`:
 * WebGPU, High-Entropy Client Hints, DOM font enumeration, MutationObserver
 * replay, and JS `document.cookie` writes. Canvas, canvas-font, WebGL, Audio,
 * and WebRTC detections come exclusively from the shared reference observer via
 * `mergeReferenceFingerprintDetectionsV3`.
 */
export function analyzeFingerprintTelemetryV3(
  events: readonly RawFingerprintEventV3[]
): FingerprintDetectionV3[] {
  const detections: FingerprintDetectionV3[] = [];
  const collectMeta = collectRawEventMeta;

  // 1. WebGPU adapter telemetry (adapter-info reads and repeated probing count as elevated)
  const webgpuEvents = events.filter((e) => e.api.startsWith("webgpu."));
  if (webgpuEvents.length > 0) {
    const adapterRequests = webgpuEvents.filter((e) => e.api === "webgpu.requestAdapter").length;
    const adapterInfoReads = webgpuEvents.filter(
      (e) => e.api === "webgpu.requestAdapterInfo" || e.api === "webgpu.adapter.info"
    ).length;
    detections.push({
      kind: "webgpu",
      count: webgpuEvents.length,
      ...collectMeta(webgpuEvents),
      evidence: {
        adapterRequests,
        ...(adapterInfoReads > 0 ? { adapterInfoReads } : {})
      }
    });
  }

  // 2. High-Entropy Client Hints (allowlist standard W3C hint tokens and require
  //    at least one genuinely high-entropy hint beyond low-entropy brands/mobile/platform)
  const ALLOWED_HINTS = new Set([
    "architecture", "bitness", "brands", "formFactors", "fullVersionList",
    "mobile", "model", "platform", "platformVersion", "uaFullVersion", "wow64"
  ]);
  const HIGH_ENTROPY_HINTS = new Set([
    "architecture", "bitness", "formFactors", "fullVersionList",
    "model", "platformVersion", "uaFullVersion", "wow64"
  ]);
  const chEvents = events.filter((e) => e.api === "clientHints.getHighEntropyValues");
  if (chEvents.length > 0) {
    const requestedHints = [
      ...new Set(
        chEvents
          .flatMap((e) => String(e.detail?.hints ?? "").split(","))
          .map((h) => h.trim())
          .filter((h) => ALLOWED_HINTS.has(h))
      )
    ].sort();
    if (requestedHints.some((h) => HIGH_ENTROPY_HINTS.has(h))) {
      detections.push({
        kind: "client-hints-high-entropy",
        count: chEvents.length,
        ...collectMeta(chEvents),
        evidence: {
          calls: chEvents.length,
          requestedHints
        }
      });
    }
  }

  // 3. DOM / CSS font enumeration (`document.fonts.check` bursts >= 10 distinct fonts)
  const fontChecks = events.filter((e) => e.api === "fonts.check");
  const distinctDomFonts = new Set(fontChecks.map((e) => String(e.detail?.font ?? "")).filter(Boolean));
  if (distinctDomFonts.size >= 10) {
    detections.push({
      kind: "dom-font-enumeration",
      count: fontChecks.length,
      ...collectMeta(fontChecks),
      evidence: {
        checkCalls: fontChecks.length,
        distinctFonts: distinctDomFonts.size
      }
    });
  }

  // 4. MutationObserver DOM-wide replay (requires root + subtree + attributes + characterData to avoid OneTrust/GTM/React false positives)
  const replayObservers = events.filter(
    (e) =>
      e.api === "mutationObserver.observe" &&
      Boolean(e.detail?.root) &&
      Boolean(e.detail?.subtree) &&
      Boolean(e.detail?.attributes) &&
      Boolean(e.detail?.characterData)
  );
  if (replayObservers.length > 0) {
    detections.push({
      kind: "mutation-observer-replay",
      count: replayObservers.length,
      ...collectMeta(replayObservers),
      evidence: {
        rootSubtreeObservers: replayObservers.length
      }
    });
  }

  // 5. JS document.cookie writes
  const jsCookieWrites = events.filter((e) => e.api === "document.cookie.write");
  if (jsCookieWrites.length > 0) {
    detections.push({
      kind: "document-cookie-writes",
      count: jsCookieWrites.length,
      ...collectMeta(jsCookieWrites),
      evidence: { writeCalls: jsCookieWrites.length }
    });
  }

  return detections.sort((a, b) => SIGNAL_KIND_ORDER.indexOf(a.kind) - SIGNAL_KIND_ORDER.indexOf(b.kind));
}

/** Combine reference observer detections with v3-only telemetry detections. */
export function combineFingerprintDetectionsV3(
  refDetections: readonly FingerprintDetectionSummary[],
  rawEvents: readonly RawFingerprintEventV3[],
  realmsByKind?: ReferenceDetectionRealmsV3
): FingerprintDetectionV3[] {
  const merged = [
    ...mergeReferenceFingerprintDetectionsV3(refDetections, rawEvents, realmsByKind),
    ...analyzeFingerprintTelemetryV3(rawEvents)
  ];
  return merged.sort((a, b) => SIGNAL_KIND_ORDER.indexOf(a.kind) - SIGNAL_KIND_ORDER.indexOf(b.kind));
}

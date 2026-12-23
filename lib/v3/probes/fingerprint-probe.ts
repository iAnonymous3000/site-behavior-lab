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
 *  - Distinct primary font families tested by one caller with `document.fonts.check`
 *  - DOM-wide `MutationObserver` session-replay instrumentation (rrweb/Clarity/FullStory/1p)
 *  - WebRTC (`RTCPeerConnection`)
 *  - JavaScript `document.cookie` setter attempts
 *
 * WebGL, audio and WebRTC come only from the reference observer. The
 * bounded auxiliary queue holds evidence that its own consumer uses.
 */

import type { FingerprintDetectionSummary } from "../../types";
import type { FingerprintDetectionV3, FingerprintRealmV3, FingerprintSignalKindV3 } from "../schema";

export const FINGERPRINT_V3_GLOBAL_KEY = "__sblV3FpTelemetry";
const FONT_FAMILY_THRESHOLD = 10;
const HIGH_ENTROPY_HINTS = new Set([
  "architecture", "bitness", "formFactors", "fullVersionList",
  "model", "platformVersion", "uaFullVersion", "wow64"
]);
const ALLOWED_CLIENT_HINTS = new Set(["brands", "mobile", "platform", ...HIGH_ENTROPY_HINTS]);

export type RawFingerprintEventV3 = {
  api: string;
  realm: FingerprintRealmV3;
  scriptDomain: string | null;
  detail?: Record<string, string | number | boolean>;
};

export type RawFingerprintSnapshotV3 = {
  events: RawFingerprintEventV3[];
  droppedEvents: number;
  /** Calls supporting a threshold that are no longer in the raw log. */
  thresholdEvidence?: RawFingerprintEventV3[];
};

export function fingerprintEvidenceV3(snapshot: RawFingerprintSnapshotV3): RawFingerprintEventV3[] {
  return snapshot.thresholdEvidence?.length
    ? snapshot.events.concat(snapshot.thresholdEvidence)
    : snapshot.events;
}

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
    const state = { events: [], droppedEvents: 0 };
    const append = Function.prototype.call.bind(Array.prototype.push);
    const map = Function.prototype.call.bind(Array.prototype.map);
    const StackError = Error;
    const Address = URL;
    const keptByApi = new Map();
    // Keep attempted names out of the public event log. An attempt need
    // not succeed. Only report a name if this document can also read it.
    const cookieWrites = new WeakMap();
    const saveCookieName = cookieWrites.set.bind(cookieWrites);
    const readCookieName = cookieWrites.get.bind(cookieWrites);
    let visibleCookieNames;
    const hasVisibleName = Function.prototype.call.bind(Set.prototype.has);
    const fontSources = new Map();
    const familyOf = (${checkedFontFamily.toString()});
    const minFamilies = ${FONT_FAMILY_THRESHOLD};
    const fontExamples = new Map();
    let familySlots = MAX_EVENTS;
    // Bound the extra stack reads on pages that check the same font in a loop.
    let extraFontReads = MAX_EVENTS * minFamilies;
    const highEntropy = new Set(${JSON.stringify([...HIGH_ENTROPY_HINTS])});
    const hintExamples = new Set();
    const allowedHints = new Set(${JSON.stringify([...ALLOWED_CLIENT_HINTS])});

    function extractScriptDomain(fontDetail) {
      try {
        const stack = new StackError().stack || "";
        const lines = stack.split("\\n").slice(1, 20);
        for (const line of lines) {
          // Match only the final source location. Function names can look
          // like URLs, including names a page assigns to inline functions.
          const match = /(?:^\\s*at\\s+|\\()(https?:\\/\\/[^\\s()]+):\\d+:\\d+\\)?$/i.exec(line);
          if (match) {
            const parsed = new Address(match[1]);
            // Different scripts can share a CDN. Keep only a realm-local
            // source number in telemetry, never the URL from the stack.
            if (fontDetail && parsed.href.length <= 2048) {
              if (!fontSources.has(parsed.href) && fontSources.size < MAX_EVENTS) {
                fontSources.set(parsed.href, fontSources.size + 1);
              }
              fontDetail.source = fontSources.get(parsed.href);
            }
            if (parsed.hostname) return parsed.hostname.toLowerCase();
          }
        }
      } catch {}
      return null;
    }

    // The first distinct families per script establish the threshold even
    // if unrelated traffic later displaces them. Keep references to the
    // actual calls so an observation can never be counted twice.
    function rememberFont(event) {
      if (!familySlots || !event.scriptDomain || !event.detail.source) return;
      const source = event.detail.source;
      let examples = fontExamples.get(source);
      if (examples && examples.size === minFamilies) return;
      const family = familyOf(event.detail.font);
      if (!family) return;
      if (!examples) {
        examples = new Map();
        fontExamples.set(source, examples);
      }
      if (!examples.has(family)) {
        examples.set(family, event);
        familySlots--;
      }
    }

    function record(api, detail) {
      const kept = keptByApi.get(api) || 0;
      let retain = true;
      if (state.events.length >= MAX_EVENTS) {
        // Always count one loss. Let a less frequent API take the last
        // slot of the busiest one only if this reduces the imbalance.
        // Keys are the fixed hook names, never page-controlled strings.
        state.droppedEvents += 1;
        let donor = null;
        let largest = kept + 1;
        for (const [name, count] of keptByApi) {
          if (count > largest) {
            donor = name;
            largest = count;
          }
        }
        if (donor === null) retain = false;
        else {
          state.events.splice(state.events.findLastIndex(e => e.api === donor), 1);
          keptByApi.set(donor, largest - 1);
        }
      }
      const font = api === "fonts.check";
      let newHint = false;
      if (api === "clientHints.getHighEntropyValues" && highEntropy.size) {
        for (const h of detail.hints.split(",")) if (highEntropy.delete(h)) newHint = true;
      }
      if (!retain && !newHint) {
        if (!font || !familySlots || !extraFontReads) return;
        extraFontReads--;
      }
      // Reserve the slot before stack formatting can run page code.
      const event = { api, realm: effectiveRealm, scriptDomain: null, detail: detail || undefined };
      if (retain) {
        append(state.events, event);
        keptByApi.set(api, kept + 1);
      }
      event.scriptDomain = extractScriptDomain(font ? detail : undefined);
      if (font) rememberFont(event);
      if (newHint) hintExamples.add(event);
      return event;
    }

    function wrapMethod(proto, prop, api, extractDetail) {
      if (!proto || typeof proto[prop] !== "function") return;
      const orig = proto[prop];
      try {
        Object.defineProperty(proto, prop, {
          configurable: true,
          writable: true,
          value: function(...args) {
            // A rejected observation never took effect.
            const observing = api === "mutationObserver.observe";
            const result = observing ? orig.apply(this, args) : undefined;
            try {
              const detail = extractDetail ? extractDetail(this, args) : undefined;
              if (detail !== null) record(api, detail);
            } catch {}
            return observing ? result : orig.apply(this, args);
          }
        });
      } catch {}
    }

    // 1. Canvas & OffscreenCanvas (per-canvas identity + per-context namespace for exact script attribution)
    const canvasContextId =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : Math.random().toString(36).slice(2) + "_" + Date.now().toString(36);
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
      const str = typeof textVal === "string" ? textVal : "";
      for (const character of str) {
        if (meta.chars.size >= 64) break;
        meta.chars.add(character);
      }
      return {
        ctx: canvasContextId,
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
        ctx: canvasContextId,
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

    // 2. WebGPU
    if (typeof navigator !== "undefined" && navigator.gpu) {
      wrapMethod(Object.getPrototypeOf(navigator.gpu), "requestAdapter", "webgpu.requestAdapter");
    }

    // 3. High-Entropy Client Hints (strictly allowlisted W3C hint names)
    if (typeof navigator !== "undefined" && navigator.userAgentData) {
      wrapMethod(Object.getPrototypeOf(navigator.userAgentData), "getHighEntropyValues", "clientHints.getHighEntropyValues", (_u, args) => {
        // Bound the set by the vocabulary. A duplicate must not displace
        // another requested name, even within a single call.
        const hints = new Set();
        if (Array.isArray(args[0])) {
          args[0].forEach(hint => {
            if (allowedHints.has(hint)) hints.add(hint);
          });
        }
        return { hints: [...hints].join(",") };
      });
    }

    // 4. Only record valid checks. The native parser throws on invalid CSS.
    if (typeof FontFaceSet !== "undefined") {
      const check = FontFaceSet.prototype.check;
      if (typeof check === "function") {
        try {
          Object.defineProperty(FontFaceSet.prototype, "check", {
            configurable: true,
            writable: true,
            value: function(...args) {
              const result = check.apply(this, args);
              try {
                const font = args[0];
                if (typeof font === "string" && font.length <= 256) {
                  record("fonts.check", { font, ctx: canvasContextId });
                }
              } catch {}
              return result;
            }
          });
        } catch {}
      }
    }

    // 5. Only the root + subtree + attributes + characterData combination
    // is evidence for the replay heuristic. Skip other observers before
    // reading a stack or using an event slot. childList is optional.
    if (typeof MutationObserver !== "undefined") {
      wrapMethod(MutationObserver.prototype, "observe", "mutationObserver.observe", (_obs, args) => {
        const [target, opts] = args;
        if (!target || typeof document === "undefined" ||
            (target !== document && target !== document.documentElement && target !== document.body)) return null;
        if (!opts) return null;
        // Avoid reading option getters again after native IDL conversion.
        const option = key => {
          for (let obj = opts, depth = 0; obj && depth < 8; depth++, obj = Object.getPrototypeOf(obj)) {
            const d = Object.getOwnPropertyDescriptor(obj, key);
            if (d) {
              if (!("value" in d)) throw new TypeError();
              return d.value;
            }
          }
        };
        if (!option("subtree")) return null;
        const a = option("attributes"), c = option("characterData");
        const attributes = a === undefined ? option("attributeOldValue") !== undefined || option("attributeFilter") !== undefined : a;
        const characterData = c === undefined ? option("characterDataOldValue") !== undefined : c;
        if (!attributes || !characterData) return null;
        return { root: true, subtree: true, attributes: true, characterData: true };
      });
    }

    // 6. Never coerce an argument twice or keep a value. Names are
    // optional positive hints, separate from the count of all attempts.
    if (typeof Document !== "undefined") {
      try {
        const desc = Object.getOwnPropertyDescriptor(Document.prototype, "cookie");
        if (desc && desc.set && desc.get) {
          const read = desc.get.bind(document);
          const slice = Function.prototype.call.bind(String.prototype.slice);
          const find = Function.prototype.call.bind(String.prototype.indexOf);
          const Names = Set;
          const add = Function.prototype.call.bind(Names.prototype.add);
          // Never feed a value to a page-overridable string method or leave
          // it in the realm's legacy RegExp input and capture properties.
          function cookieName(line, pos) {
            const limit = pos + 96;
            while (pos < limit && (line[pos] === " " || line[pos] === "\\t")) pos++;
            const start = pos;
            for (; pos < line.length && pos < limit && pos - start <= 80; pos++) {
              const ch = line[pos];
              if (ch === "=" && pos > start) return slice(line, start, pos);
              if (!(ch >= "A" && ch <= "Z" || ch >= "a" && ch <= "z" || ch >= "0" && ch <= "9" ||
                  ch === "_" || ch === "." || ch === "-")) return;
            }
          }
          visibleCookieNames = () => {
            const names = new Names();
            const line = read();
            if (line.length <= 32768) {
              for (let pos = 0; pos < line.length;) {
                const name = cookieName(line, pos);
                if (name) add(names, name);
                const end = find(line, ";", pos);
                if (end < 0) break;
                pos = end + 1;
              }
            }
            return names;
          };
          Object.defineProperty(Document.prototype, "cookie", {
            configurable: true,
            get() {
              return desc.get.call(this);
            },
            set(value) {
              try {
                const event = record("document.cookie.write");
                if (event && this === document && typeof value === "string") {
                  const name = cookieName(value, 0);
                  if (name) saveCookieName(event, name);
                }
              } catch {}
              return desc.set.call(this, value);
            }
          });
        }
      } catch {}
    }

    // Return copies of both lists. Mutating one read cannot change the next.
    try {
      Object.defineProperty(globalThis, ${JSON.stringify(FINGERPRINT_V3_GLOBAL_KEY)}, {
        get() {
          let visible;
          if (visibleCookieNames && keptByApi.has("document.cookie.write")) {
            try { visible = visibleCookieNames(); } catch {}
          }
          const copy = e => {
            const name = readCookieName(e);
            const detail = name && visible && hasVisibleName(visible, name) ? { cookieName: name } : e.detail;
            return { ...e, detail: detail ? { ...detail } : undefined };
          };
          const thresholdEvidence = [];
          if (state.droppedEvents) {
            const retained = new Set(state.events);
            for (const examples of fontExamples.values()) {
              if (examples.size !== minFamilies) continue;
              for (const e of examples.values()) if (!retained.has(e)) append(thresholdEvidence, copy(e));
            }
            for (const e of hintExamples) if (!retained.has(e)) append(thresholdEvidence, copy(e));
          }
          return {
            events: map(state.events, copy),
            thresholdEvidence,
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
      const canvasScopeKey = (e: RawFingerprintEventV3): string | null => {
        const cid = e.detail?.cid;
        if (cid === undefined || cid === null || cid === 0 || cid === "") return null;
        const ctx = typeof e.detail?.ctx === "string" && e.detail.ctx.length > 0 ? e.detail.ctx : "";
        return `${e.realm}|${ctx}|${String(cid)}`;
      };
      const qualifiedCanvasKeys = new Set<string>();
      for (const e of rawEvents) {
        if (!CANVAS_READ_APIS.has(e.api)) continue;
        const scopeKey = canvasScopeKey(e);
        const w = Number(e.detail?.w ?? 0);
        const h = Number(e.detail?.h ?? 0);
        const distinct = Number(e.detail?.distinct ?? 0);
        const textWrites = Number(e.detail?.textWrites ?? 0);
        if (scopeKey && w >= 16 && h >= 16 && distinct >= 10 && textWrites >= 1) {
          qualifiedCanvasKeys.add(scopeKey);
        }
      }
      const matched =
        qualifiedCanvasKeys.size > 0
          ? rawEvents.filter((e) => {
              const scopeKey = canvasScopeKey(e);
              return scopeKey !== null && qualifiedCanvasKeys.has(scopeKey);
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
      detections.push({
        kind: "webgl",
        count: ref.count,
        realms: resolveReferenceRealms(ref.kind, [], realmsByKind),
        apis: [...new Set(ref.evidence.readApis)].sort(),
        scriptDomains: [],
        evidence: {
          readApis: [...ref.evidence.readApis],
          parameters: [...ref.evidence.parameters],
          getParameterCalls: ref.evidence.getParameterCalls,
          readPixelsCalls: ref.evidence.readPixelsCalls
        }
      });
    } else if (ref.kind === "audio-fingerprinting") {
      detections.push({
        kind: "audio",
        count: ref.count,
        realms: resolveReferenceRealms(ref.kind, [], realmsByKind),
        apis: [...new Set(ref.evidence.apis)].sort(),
        scriptDomains: [],
        evidence: {
          apis: [...ref.evidence.apis],
          offlineRenderCalls: ref.evidence.offlineRenderCalls,
          oscillatorCalls: ref.evidence.oscillatorCalls,
          compressorCalls: ref.evidence.compressorCalls,
          analyserCalls: ref.evidence.analyserCalls
        }
      });
    } else if (ref.kind === "webrtc-fingerprinting") {
      const refApis: string[] = [];
      if (ref.evidence.constructorCalls > 0) refApis.push("webrtc.RTCPeerConnection");
      if (ref.evidence.createDataChannelCalls > 0) refApis.push("webrtc.RTCPeerConnection.createDataChannel");
      if (ref.evidence.createOfferCalls > 0) refApis.push("webrtc.RTCPeerConnection.createOffer");
      if (ref.evidence.setLocalDescriptionCalls > 0) refApis.push("webrtc.RTCPeerConnection.setLocalDescription");
      detections.push({
        kind: "webrtc",
        count: ref.count,
        realms: resolveReferenceRealms(ref.kind, [], realmsByKind),
        apis: [...new Set(refApis)].sort(),
        scriptDomains: [],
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

/** Enough distinct fonts for a possible finding in a single execution
 * context, but a missing source could prevent the caller test. */
export function hasUnassignedFontChecksV3(events: readonly RawFingerprintEventV3[]): boolean {
  const contexts = new Map<unknown, { families: Set<string>; unknown: boolean }>();
  for (const e of events) {
    if (e.api !== "fonts.check") continue;
    const family = checkedFontFamily(e.detail?.font);
    if (!family) continue;
    const ctx = e.detail?.ctx;
    const entry = contexts.get(ctx) ?? { families: new Set<string>(), unknown: false };
    contexts.set(ctx, entry);
    entry.families.add(family);
    entry.unknown ||= !e.scriptDomain || !e.detail?.source;
    if (entry.unknown && entry.families.size >= FONT_FAMILY_THRESHOLD) return true;
  }
  return false;
}

// Chromium already validated the shorthand in FontFaceSet.check. Accept only
// an unambiguous size and primary family. Weight, size, line height and the
// fallback stack must never turn one family into multiple probes.
function checkedFontFamily(font: unknown): string | null {
  if (typeof font !== "string" || font.length > 256 || /[\\()]/.test(font)) return null;
  const size = /(?:^|\s)(?:\d*\.?\d+(?:px|pt|em|rem|%|pc|in|cm|mm|ex|ch|vh|vw)|0|(?:xx?-)?(?:small|large)|medium|smaller|larger)(?:\s*\/\s*(?:normal|\d*\.?\d+(?:px|pt|em|rem|%)?))?\s+/i.exec(font);
  if (!size) return null;
  const families = font.slice(size.index + size[0].length);
  const first = /^(?:"([^"]+)"|'([^']+)'|([^,"'/]+))\s*(?:,|$)/.exec(families);
  if (!first) return null;
  const family = (first[1] ?? first[2] ?? first[3]).trim().replace(/\s+/g, " ").toLowerCase();
  return family || null;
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

  // 1. WebGPU adapter telemetry (a single capability check stays telemetry-only)
  const webgpuEvents = events.filter((e) => e.api === "webgpu.requestAdapter");
  if (webgpuEvents.length > 0) {
    detections.push({
      kind: "webgpu",
      count: webgpuEvents.length,
      ...collectMeta(webgpuEvents),
      evidence: {
        adapterRequests: webgpuEvents.length
      }
    });
  }

  // Qualify each call before combining evidence. One script's request for
  // a model must not implicate another script that only asked for platform.
  const hintRequests: RawFingerprintEventV3[] = [];
  const requestedHints = new Set<string>();
  for (const event of events) {
    if (event.api !== "clientHints.getHighEntropyValues" || typeof event.detail?.hints !== "string") continue;
    const names = event.detail.hints.split(",");
    if (!names.some(name => HIGH_ENTROPY_HINTS.has(name))) continue;
    hintRequests.push(event);
    for (const name of names) if (ALLOWED_CLIENT_HINTS.has(name)) requestedHints.add(name);
  }
  if (hintRequests.length) {
    detections.push({
      kind: "client-hints-high-entropy",
      count: hintRequests.length,
      ...collectMeta(hintRequests),
      evidence: { calls: hintRequests.length, requestedHints: [...requestedHints].sort() }
    });
  }

  // 3. Require ten primary families from one script in one context. Only
  // qualifying groups contribute callers, realms and counts to the finding.
  const callers = new Map<string, { families: Set<string>; checks: RawFingerprintEventV3[] }>();
  for (const event of events) {
    if (event.api !== "fonts.check" || !event.scriptDomain) continue;
    const { ctx, source, font } = event.detail ?? {};
    if (typeof ctx !== "string" || !ctx || typeof source !== "number" || !Number.isSafeInteger(source) || source < 1) continue;
    const family = checkedFontFamily(font);
    if (!family) continue;
    const id = JSON.stringify([event.realm, ctx, event.scriptDomain, source]);
    let caller = callers.get(id);
    if (!caller) {
      caller = { families: new Set(), checks: [] };
      callers.set(id, caller);
    }
    caller.families.add(family);
    caller.checks.push(event);
  }
  const qualified = [...callers.values()].filter((caller) => caller.families.size >= FONT_FAMILY_THRESHOLD);
  if (qualified.length > 0) {
    const fontChecks = qualified.flatMap((caller) => caller.checks);
    const distinctDomFonts = new Set(qualified.flatMap((caller) => [...caller.families]));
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

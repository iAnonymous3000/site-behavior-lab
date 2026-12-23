import { readFrameBatch } from "./frame-reads";
import type { FingerprintDetectionSummary, FingerprintEventSummary } from "./types";
import { isRecord } from "./guards";
import { isFingerprintDetectionSummary } from "./fingerprint-detection-guard";

export type FingerprintFrameLike = {
  evaluate(pageFunction: () => unknown): Promise<unknown>;
};

export type FingerprintObservations = {
  events: FingerprintEventSummary[];
  detections: FingerprintDetectionSummary[];
};

export type FingerprintObservationCollection = {
  observations: FingerprintObservations;
  attemptedFrames: number;
  readableFrames: number;
  /**
   * Readable frames whose listener attribution was bounded: at least one
   * tracked registration could not be attributed, so the frame's
   * session-recording and input-monitoring summaries were withheld while its
   * other detections and event counts were kept. Detector coverage is
   * incomplete whenever this is non-zero, even with every frame readable.
   */
  listenerAttributionLostFrames: number;
  /**
   * Readable frames that withheld their canvas-fingerprinting summary because
   * a canvas evidence bound overflowed: more canvases than the observer
   * tracks, more distinct characters on one canvas than it keeps, or a drawn
   * string longer than it keeps (fingerprint-observer@7). Their other
   * detections and event counts were kept.
   */
  canvasEvidenceBoundedFrames: number;
  /**
   * Readable frames that withheld their canvas-font summary because a
   * font-measurement bound overflowed: more distinct measured strings or
   * fonts than the observer keeps, or a measured string or font longer than
   * it keeps. Their other detections and event counts were kept.
   */
  canvasFontEvidenceBoundedFrames: number;
  /**
   * Readable frames that withheld at least one heuristic summary, for any of
   * the three causes above; a frame with two causes counts once. Detector
   * coverage is incomplete whenever this is non-zero.
   */
  summaryWithheldFrames: number;
  /**
   * Worker realms that ran page code: the dedicated and shared ones credited
   * to current documents, readable or not, those read in full whose document
   * could not be shown current and that recorded something, and every shared
   * worker the scanner could not hold before its first statement
   * (lib/worker-fingerprint-realm.ts decides which is which).
   */
  attemptedWorkerRealms: number;
  /** Worker realms whose one cumulative snapshot this collection merged. */
  readableWorkerRealms: number;
  /**
   * Shared workers the page started that the scanner never reached and that
   * ended within SHARED_WORKER_ENDED_AT_ONCE_MS of their creation
   * (fingerprint-observer@10). Never in `attemptedWorkerRealms`: whether they
   * ran any code is not known, so they are reported apart from the realms
   * that ran unread, and the fingerprinting evidence is still incomplete when
   * there is one.
   */
  sharedWorkersEndedAtOnce: number;
};

/**
 * What the worker realms hold at one freeze, as lib/worker-fingerprint-realm.ts
 * reads it back. The snapshots are the realms' own text, unparsed: this module
 * alone normalizes and merges them, through the same functions a frame's
 * snapshot goes through.
 */
export type FingerprintWorkerRealmReadout = {
  /** One cumulative closed snapshot per worker realm that can be read. */
  readonly readableSnapshots: readonly string[];
  /**
   * One cumulative closed snapshot per worker realm read in full whose owner
   * document could be shown neither current nor replaced at the freeze: most
   * often a worker that went away before it could vouch for its owner read.
   * Its evidence cannot be credited to the visit, so the collection counts it
   * unread, unless the snapshot records nothing at all.
   */
  readonly unscopedSnapshots: readonly string[];
  /** Worker realms that ran page code but cannot be read in full. */
  readonly unreadRealms: number;
  /**
   * Shared workers the scanner never reached that ended within
   * SHARED_WORKER_ENDED_AT_ONCE_MS of their creation: not unread realms, and
   * reported apart from them.
   */
  readonly sharedWorkersEndedAtOnce: number;
};

/**
 * The realm the observer is installed into when it is not a document. Only
 * the host builds this: a document gets no second argument (Playwright's
 * init script passes one), and the worker realm installer
 * (lib/worker-fingerprint-realm.ts) passes it while the worker is still
 * paused before its first statement: a dedicated worker held at its start,
 * or a shared worker held at its main script (fingerprint-observer@10). The
 * observer runs the same way in both; the realm names only which kind of
 * worker the host held.
 */
export type FingerprintObserverRealmArgs = {
  realm: "dedicated-worker" | "shared-worker";
  /**
   * The name the host gave its `Runtime.addBinding` sink on the worker's
   * session. The observer captures the sink and deletes it from the global
   * before the worker's first statement.
   */
  sinkName: string;
  /** Per-scan capability that opens every emission, so the host ignores anything else on the sink. */
  capability: string;
};

/**
 * Injected into every page before navigation (Playwright serializes the
 * function; `firstPartySiteKey` travels as the init-script argument), and into
 * every dedicated worker of the measured page before the worker's first
 * statement (the same function, serialized by lib/worker-fingerprint-realm.ts,
 * with `realmArgs`). One source for both realms: the wrappers, thresholds and
 * heuristics below are the only ones, and a worker's calls are recorded by
 * them exactly as a document's are. `fingerprint-observer@5`
 * (node-detectors-v11) is the first version with this reach: OffscreenCanvas
 * 2D work in a document, and every dedicated worker realm. Reports recording
 * @4 or earlier observed neither. `@6` (node-detectors-v12) keeps this script
 * and changes only the detector status the scanner records, in two branches
 * that @5 recorded failed and @6 records partial. A visit that read no frame
 * but read a worker realm is one, with or without evidence from that realm. A
 * consent-mode visit that lost its subject after a passive read that read a
 * frame but was incomplete is the other; that read's record publishes in
 * place of the unread state. In either branch, when the record held evidence,
 * the r2 builder refused @5's report for the visit. `@7` (node-detectors-v15)
 * stops discarding a frame for its canvas and font-measurement bounds: an
 * overflowed bound withholds only the canvas or canvas-font summary it limits
 * and flags the frame, as bounded listener attribution has since @4. Through
 * @6 those bounds nulled the frame's whole snapshot, and a recommendation
 * widget's headline layout (Taboola's ellipsis code measures thousands of
 * one- and two-character strings) discarded every fingerprint finding of the
 * main frame it ran in. `@8` (node-detectors-v16) takes a listener
 * registration's stack once more, 512 frames deep, when the 64-frame capture
 * fills with no third-party frame, and attributes a chain that ends inside it.
 * From @4 through @7 such a registration withheld its frame's
 * session-recording and input-monitoring summaries and marked the visit's
 * fingerprinting evidence incomplete, and the frame's own framework code
 * (React 19's commit traversal, YouTube's embed render, Preact's diff)
 * registers that deep on ordinary news pages. A chain that fills 512 frames
 * still bounds the frame's listener attribution. `@9` (node-detectors-v17)
 * keeps this script and changes how the collection counts a worker realm read
 * in full whose owner document could be shown neither current nor replaced:
 * unread when its snapshot records anything, and no realm at all when it
 * records nothing. Through @8 every such realm was unread, and on news pages
 * most were blob workers that ended within a second, before they could vouch
 * for the owner read the page's busy main thread held, having recorded no
 * call. `@10` (node-detectors-v21) also runs in shared workers: the scanner
 * holds each shared worker of the visit at its main script on a thread of its
 * own (lib/shared-worker-attacher.ts) and installs this same function there
 * with the "shared-worker" realm, which behaves exactly as the dedicated one.
 * Through @9 no shared worker was observed: each one the page started was an
 * unread realm whatever it did. @10 also reports a shared worker the scanner
 * never reached that ended within 10 ms of its creation apart from the realms
 * that ran unread, since whether it ran any code is not known. `@11`
 * (node-detectors-v22) keeps this script and counts a shared worker the
 * readout saw held, whose attacher channel then closed before the worker made
 * another move, as unread. Through @10 it was excluded as having run nothing
 * before the readout, although the hold it was last seen in may already have
 * broken. `@12` (node-detectors-v23) keeps this script. A shared worker gone
 * while held at its main script with its install unanswered is unread: a hold
 * another client broke resumes it, and that resume can be overtaken by the
 * detach, so whether it ran is not known. Through @11 it was excluded as
 * having run nothing. One gone after its install answered, before the
 * release's answer, is read from its stream; through @11 it was excluded and
 * its evidence dropped. `@13` (node-detectors-v24) keeps this script. The
 * shared-worker attacher asks a worker, behind its breakpoint, which scripts
 * it has compiled, where through @12 it read the order of the main script's
 * parse and the breakpoint's answer. A worker reached after one of its
 * scripts began to run is unread as one reached late, whichever way the
 * browser reports that script's parse and whatever name the script gave
 * itself. Through @12 one whose parse was not heard ahead of the answer as
 * the main script's waited for a pause that could not come, with the debugger
 * on, and was unread only at the readout's bound. On a browser that holds a
 * running script's parse back (Chromium 158), one that went away within
 * 10 ms had no parse heard at all and read as ended at once; under @13 it is
 * late if it answers the question before it goes, and still reads as ended
 * at once if it goes first. On Chromium 156 a parse is heard under whatever
 * name its script has, so such a worker did not read as ended at once under
 * @12 either. @13 also acts on what the attacher's connection brings in the
 * order it arrived, and counts a worker whose breakpoint was refused, or
 * left unanswered for the command's bound, as reached late. `@14`
 * (node-detectors-v25) keeps this script. The readout no longer excludes a
 * shared worker as having run nothing before the freeze: one the readout's
 * view saw held at its main script, or first heard of after the freeze, and
 * then released or still held when the drain ended, is unread, since its
 * release may have been in flight at the freeze or its hold already broken.
 * Through @13 it was excluded. A dedicated worker already running when it
 * attached is unread wherever its attach fell: inside the round trip that
 * arms the recursion, gone before the channel's resume, or in the drain.
 * Through @13 the first was excluded as held, the second as died paused, and
 * the third was counted nowhere. A dedicated worker held at an attach that
 * arrives in the drain is excluded as paused at the readout, where through
 * @13 it was counted nowhere. `@15` (node-detectors-v26) keeps this script.
 * The readout joins the browser-side witness to the channel's dedicated
 * attaches by script address: a witnessed worker no attach of its own
 * address pairs with is unread, where through @14 an attach of any address,
 * the witness had seen it or not, stood in for it. Within one address the
 * two are still matched by number.
 *
 * `firstPartySiteKey` is the scanned site's registrable domain (computed with
 * the real public-suffix list in Node, e.g. "capitalone.com"), so the in-page
 * listener-origin classification can recognize same-site siblings such as
 * verified.capitalone.com vs www.capitalone.com without shipping a
 * public-suffix list into the page. Hosts outside the key still fall back to
 * the plain suffix rule.
 *
 * INSTALL-TIME RULE for the worker realm. A worker paused before its first
 * statement has a partly initialized global. Reading a lazily initialized
 * worker global there (`self.location` is the known one) or creating a WebGL
 * context crashes the renderer, and with it the measured page and all its
 * workers, in every arm. Everything this function does before it returns runs
 * in that state, so it reads only interface objects, prototypes and
 * intrinsics, and never touches `location`, `isSecureContext`, `caches`,
 * `GPU`, `queueMicrotask`, `setTimeout` or `structuredClone`, and never calls
 * `getContext`. lib/worker-fingerprint-realm.test.ts installs the compiled
 * function into paused workers of every shape in real Chromium and fails on a
 * crash.
 *
 * READBACK in the worker realm. A document is read by evaluating its snapshot
 * surface; a worker realm has no such surface and streams instead, through
 * the host's sink, with an edge protocol. The first recording of a task sends
 * a small synchronous "open", and the task's microtask checkpoint sends
 * "closed" with the realm's whole cumulative snapshot. A realm whose last word
 * is "open" was cut off mid-task, for example by the page terminating it, and
 * the host reads it as unread, never as clean.
 *
 * Returns `true` at the end of a worker realm install, once it holds the sink
 * and has sent its first closed snapshot (sequence 1), which is the host's
 * evidence that the whole function ran inside the realm and that the realm
 * can reach it, and nothing in a document.
 */
export function fingerprintObserverInitScript(
  firstPartySiteKey?: string | { listeners: false },
  realmArgs?: FingerprintObserverRealmArgs
): boolean | undefined {
  // Declared by the host, never read from the realm. A shared worker held at
  // its main script runs exactly as a dedicated worker held at its start.
  const workerRealmArgs =
    realmArgs !== undefined &&
    realmArgs !== null &&
    (realmArgs.realm === "dedicated-worker" || realmArgs.realm === "shared-worker")
      ? realmArgs
      : null;
  const workerRealm = workerRealmArgs !== null;
  // Capture the few intrinsics used while collecting the final snapshot. The
  // observed page is adversarial input and can replace globals such as
  // Object.keys or JSON.stringify after this init script has run.
  const arrayIsArray = Array.isArray;
  const arraySort = Array.prototype.sort;
  const jsonStringify = JSON.stringify;
  const mapForEach = Map.prototype.forEach;
  const mapGet = Map.prototype.get;
  const mapSet = Map.prototype.set;
  const mathAbs = Math.abs;
  const mathMax = Math.max;
  const numberIsFinite = Number.isFinite;
  const objectCreate = Object.create;
  const defineProperty = Object.defineProperty;
  const setPrototypeOf = Object.setPrototypeOf;
  // Inherited descriptor fields can make a data descriptor invalid.
  const objectDefineProperty = (target: object, key: PropertyKey, descriptor: PropertyDescriptor) =>
    defineProperty(target, key, setPrototypeOf(descriptor, null));
  const objectFreeze = Object.freeze;
  const objectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
  const objectGetPrototypeOf = Object.getPrototypeOf;
  const objectKeys = Object.keys;
  const mapSizeGetter = objectGetOwnPropertyDescriptor(Map.prototype, "size")?.get;
  const promiseThen = Promise.prototype.then;
  const reflectApply = Reflect.apply;
  const reflectConstruct = Reflect.construct;
  const reflectDeleteProperty = Reflect.deleteProperty;
  const setAdd = Set.prototype.add;
  const setForEach = Set.prototype.forEach;
  const setHas = Set.prototype.has;
  const setSizeGetter = objectGetOwnPropertyDescriptor(Set.prototype, "size")?.get;
  const TrustedPromise = Promise;
  const TrustedSet = Set;
  const stringEndsWith = String.prototype.endsWith;
  const stringIncludes = String.prototype.includes;
  const stringSlice = String.prototype.slice;
  const codePointAt = String.prototype.codePointAt;
  const stringSplit = String.prototype.split;
  const stringToLowerCase = String.prototype.toLowerCase;
  const stringTrim = String.prototype.trim;
  const stringConstructor = String;
  const weakMapGet = WeakMap.prototype.get;
  const weakMapSet = WeakMap.prototype.set;
  const UrlConstructor = URL;
  const urlHostnameGetter = objectGetOwnPropertyDescriptor(URL.prototype, "hostname")?.get;
  const urlOriginGetter = objectGetOwnPropertyDescriptor(URL.prototype, "origin")?.get;
  const urlProtocolGetter = objectGetOwnPropertyDescriptor(URL.prototype, "protocol")?.get;
  const regExpExec = RegExp.prototype.exec;
  const stackUrlPattern = /(?:^\s*at\s+|\()(https?:\/\/[^\s()]+):\d+:\d+(?=\)|,\s*<anonymous>|$)/;
  const rawSiteKey =
    typeof firstPartySiteKey === "string" ? (reflectApply(stringTrim, firstPartySiteKey, []) as string) : "";
  const siteKey = reflectApply(stringToLowerCase, rawSiteKey, []) as string;
  const eventCounts = objectCreate(null) as Record<string, number>;
  const objectIsPrototypeOf = Object.prototype.isPrototypeOf;
  const StackError = Error as ErrorConstructor & {
    captureStackTrace?: (target: object, constructor?: Function) => void;
    prepareStackTrace?: unknown;
    stackTraceLimit?: number;
  };
  const errorCaptureStackTrace = StackError.captureStackTrace;
  // The first capture is deep enough that ordinary synchronous framework
  // wrappers keep the real registrant inside it. One that fills its bound with
  // no third-party frame is taken again at the deeper bound
  // (fingerprint-observer@8): on news pages React 19's commit traversal,
  // YouTube's embed render and Preact's diff register listeners 67 to 275
  // frames below their task, every frame the registering frame's own code.
  // Both bounds keep one registration from allocating an arbitrarily deep
  // stack, and a chain that fills the deeper one without resolving
  // attribution records listener-attribution loss, never a clean read.
  const observerStackTraceLimit = mathMax(
    64,
    typeof StackError.stackTraceLimit === "number" ? StackError.stackTraceLimit : 0
  );
  const observerDeepStackTraceLimit = mathMax(512, observerStackTraceLimit);
  const maxTrackedCanvases = 256;
  const maxUniqueCanvasFontValues = 128;
  const maxUniqueCanvasTextCharacters = 256;
  const maxUniqueCanvasTextSamples = 128;
  const maxRetainedCanvasTextLength = 4096;
  const maxRetainedScriptOriginLength = 2048;
  const maxUniqueThirdPartyOrigins = 128;
  type PrototypeConstructor = { prototype: object };
  type FingerprintObserverWindow = Window & {
    CanvasRenderingContext2D?: PrototypeConstructor;
    Document?: PrototypeConstructor;
    Element?: PrototypeConstructor;
    EventTarget?: PrototypeConstructor;
    HTMLCanvasElement?: PrototypeConstructor;
    ImageData?: PrototypeConstructor;
    HTMLInputElement?: PrototypeConstructor;
    HTMLScriptElement?: PrototypeConstructor;
    HTMLTextAreaElement?: PrototypeConstructor;
    OffscreenCanvas?: PrototypeConstructor;
    OffscreenCanvasRenderingContext2D?: PrototypeConstructor;
    WebGL2RenderingContext?: PrototypeConstructor;
    WebGLRenderingContext?: PrototypeConstructor;
    location?: Location;
  };
  // The realm's global: the document's window, or the worker's global scope.
  // Chosen by the declared realm rather than by probing for `window`, and the
  // worker path never names `window` at all. Every read of the realm global
  // below goes through this one binding.
  const observerWindow = (workerRealm ? globalThis : window) as unknown as FingerprintObserverWindow;
  // The worker realm's only output. The host's Runtime.addBinding put the
  // sink on the worker's global; it is captured and deleted here, before the
  // worker's first statement, so worker code can neither find it nor call it.
  // Read through its descriptor, so no getter runs, and kept only when it is a
  // function and the delete took: a sink the worker could still reach would
  // let it forge the stream, so the install then answers false instead.
  const realmSink = ((): ((payload: string) => void) | null => {
    if (!workerRealmArgs) return null;
    const descriptor = objectGetOwnPropertyDescriptor(observerWindow, workerRealmArgs.sinkName);
    const sink = descriptor ? (descriptor.value as unknown) : undefined;
    if (typeof sink !== "function") return null;
    if (!reflectDeleteProperty(observerWindow, workerRealmArgs.sinkName)) return null;
    return sink as (payload: string) => void;
  })();
  const canvasElementPrototype = observerWindow.HTMLCanvasElement?.prototype;
  const canvasContextPrototype = observerWindow.CanvasRenderingContext2D?.prototype;
  const offscreenCanvasPrototype = observerWindow.OffscreenCanvas?.prototype;
  const offscreenContextPrototype = observerWindow.OffscreenCanvasRenderingContext2D?.prototype;
  const documentPrototype = observerWindow.Document?.prototype;
  const elementPrototype = observerWindow.Element?.prototype;
  const eventTargetPrototype = observerWindow.EventTarget?.prototype;
  const inputElementPrototype = observerWindow.HTMLInputElement?.prototype;
  const imageDataPrototype = observerWindow.ImageData?.prototype;
  const scriptElementPrototype = observerWindow.HTMLScriptElement?.prototype;
  const textAreaElementPrototype = observerWindow.HTMLTextAreaElement?.prototype;
  const webgl2Prototype = observerWindow.WebGL2RenderingContext?.prototype;
  const webglPrototype = observerWindow.WebGLRenderingContext?.prototype;
  const documentValue = observerWindow.document;
  // Never read in a worker realm: `self.location` read while the worker is
  // paused before its first statement crashes the renderer. Its only reader
  // is listener attribution, which a worker realm does not run.
  const locationValue = workerRealm ? undefined : observerWindow.location;
  // `window.top` is unforgeable per the HTML standard, so a page script cannot
  // fake it; it is still read here, before any page script has run. A harness
  // window without `top` is treated as the top frame, since a missing `top` is
  // not evidence that the observer is running inside a subframe. A worker
  // realm has no `top` and is not a frame, so it is not read there.
  const topWindowValue = (() => {
    if (workerRealm) return null;
    try {
      return observerWindow.top;
    } catch {
      return null;
    }
  })();
  const observerInSubframe = Boolean(topWindowValue) && topWindowValue !== observerWindow;
  const canvasGetter = canvasContextPrototype
    ? objectGetOwnPropertyDescriptor(canvasContextPrototype, "canvas")?.get
    : undefined;
  const canvasFontGetter = canvasContextPrototype
    ? objectGetOwnPropertyDescriptor(canvasContextPrototype, "font")?.get
    : undefined;
  const canvasWidthGetter = canvasElementPrototype
    ? objectGetOwnPropertyDescriptor(canvasElementPrototype, "width")?.get
    : undefined;
  const canvasHeightGetter = canvasElementPrototype
    ? objectGetOwnPropertyDescriptor(canvasElementPrototype, "height")?.get
    : undefined;
  // OffscreenCanvasRenderingContext2D is its own interface: its prototype
  // chain goes straight to Object.prototype, and the page getters above reject
  // its instances, so the offscreen surface keeps its own captured getters.
  const offscreenCanvasGetter = offscreenContextPrototype
    ? objectGetOwnPropertyDescriptor(offscreenContextPrototype, "canvas")?.get
    : undefined;
  const offscreenFontGetter = offscreenContextPrototype
    ? objectGetOwnPropertyDescriptor(offscreenContextPrototype, "font")?.get
    : undefined;
  const offscreenWidthGetter = offscreenCanvasPrototype
    ? objectGetOwnPropertyDescriptor(offscreenCanvasPrototype, "width")?.get
    : undefined;
  const offscreenHeightGetter = offscreenCanvasPrototype
    ? objectGetOwnPropertyDescriptor(offscreenCanvasPrototype, "height")?.get
    : undefined;
  const imageDataWidthGetter = imageDataPrototype
    ? objectGetOwnPropertyDescriptor(imageDataPrototype, "width")?.get
    : undefined;
  const imageDataHeightGetter = imageDataPrototype
    ? objectGetOwnPropertyDescriptor(imageDataPrototype, "height")?.get
    : undefined;
  const documentBodyGetter = documentPrototype
    ? objectGetOwnPropertyDescriptor(documentPrototype, "body")?.get
    : undefined;
  const documentElementGetter = documentPrototype
    ? objectGetOwnPropertyDescriptor(documentPrototype, "documentElement")?.get
    : undefined;
  const currentScriptGetter = documentPrototype
    ? objectGetOwnPropertyDescriptor(documentPrototype, "currentScript")?.get
    : undefined;
  const elementGetAttribute = elementPrototype
    ? objectGetOwnPropertyDescriptor(elementPrototype, "getAttribute")?.value
    : undefined;
  const scriptSrcGetter = scriptElementPrototype
    ? objectGetOwnPropertyDescriptor(scriptElementPrototype, "src")?.get
    : undefined;
  // Document-only, like `locationValue` above: a worker has WorkerLocation,
  // and listener attribution, the only reader, does not run there.
  const locationHostnameGetter =
    !workerRealm && typeof Location !== "undefined"
      ? objectGetOwnPropertyDescriptor(Location.prototype, "hostname")?.get
      : undefined;
  const locationHrefGetter =
    !workerRealm && typeof Location !== "undefined"
      ? objectGetOwnPropertyDescriptor(Location.prototype, "href")?.get
      : undefined;
  let observerCoverageLost = false;
  // Scoped to listener attribution. A saturated stack capture or an
  // overflowed listener-origin bound leaves unknown which scripts registered
  // listeners; it says nothing about the canvas, font, WebGL, audio and WebRTC
  // observations or the event counters, none of which read a stack or an
  // origin. Only the two listener-coverage summaries are withheld.
  let listenerAttributionLost = false;
  // Scoped the same way, one canvas heuristic each (fingerprint-observer@7).
  // The canvas bounds (256 tracked canvases, 256 distinct characters kept per
  // canvas, 4,096 characters kept per drawn string) limit only what the
  // canvas-fingerprinting summary can say, and the font-measurement bounds
  // (128 distinct measured strings, 128 distinct fonts, 4,096 characters kept
  // per measured string or font) only the canvas-font summary. Overflowing one
  // withholds exactly that summary and flags the frame; the other detections
  // and every event count, which no bound limits, are kept. A recommendation
  // widget that measures thousands of one- and two-character strings to fit
  // its headlines overflows the measured-string bound on ordinary text layout.
  let canvasEvidenceBounded = false;
  let canvasFontEvidenceBounded = false;
  type CanvasState = {
    matchedCharacters: number;
    matchedWrites: number;
    maxReadHeight: number;
    maxReadWidth: number;
    readApis: Set<string>;
    textCharacters: Set<string>;
    textWriteCalls: number;
  };
  type CanvasFontState = {
    fontValues: Set<string>;
    maxMeasuredTextLength: number;
    measuredTextSamples: Set<string>;
    measureTextCalls: number;
  };
  type CanvasTextProvenance = {
    textCharacters: Set<string>;
    textWriteCalls: number;
  };
  type ListenerCoverageState = {
    thirdPartyEventTypes: Set<string>;
    thirdPartyListenerTargets: Set<string>;
    thirdPartyOrigins: Set<string>;
    thirdPartyListenerCalls: number;
  };
  type WebglState = {
    getParameterCalls: number;
    parameters: Set<string>;
    readApis: Set<string>;
    readPixelsCalls: number;
  };
  type AudioState = {
    analyserCalls: number;
    apis: Set<string>;
    compressorCalls: number;
    offlineRenderCalls: number;
    oscillatorCalls: number;
  };
  type RtcState = {
    constructorCalls: number;
    createDataChannelCalls: number;
    createOfferCalls: number;
    setLocalDescriptionCalls: number;
  };
  type TrackedCanvas = HTMLCanvasElement | OffscreenCanvas;
  // Page and offscreen canvases share one map and one cap, so offscreen
  // canvases cannot exhaust tracking without failing the frame closed.
  const canvasStates = new Map<TrackedCanvas, CanvasState>();
  const imageBitmapProvenance = new WeakMap<object, CanvasTextProvenance>();
  // A page canvas whose control transferControlToOffscreen moved to an
  // OffscreenCanvas (its placeholder) shows what that OffscreenCanvas draws.
  // The link is kept apart from canvasStates, so the two stay two states and
  // a read of the placeholder counts one canvas, not both.
  const placeholderOffscreenCanvases = new WeakMap<object, TrackedCanvas>();
  const canvasFontState: CanvasFontState = {
    fontValues: new TrustedSet(),
    maxMeasuredTextLength: 0,
    measuredTextSamples: new TrustedSet(),
    measureTextCalls: 0
  };
  // Keep partial pairs per context without retaining the context. Once a
  // pair qualifies, subsequent calls on it can contribute to the totals.
  const graphics = new WeakMap<object, WebglState>();
  const audioContexts = new WeakMap<object, AudioState>();
  const emptyGraphics = (): WebglState => ({
    getParameterCalls: 0, parameters: new TrustedSet(), readApis: new TrustedSet(), readPixelsCalls: 0
  });
  const emptyAudio = (): AudioState => ({
    analyserCalls: 0, apis: new TrustedSet(), compressorCalls: 0, offlineRenderCalls: 0, oscillatorCalls: 0
  });
  const webglState = emptyGraphics();
  const audioState = emptyAudio();
  const rtcState: RtcState = {
    constructorCalls: 0,
    createDataChannelCalls: 0,
    createOfferCalls: 0,
    setLocalDescriptionCalls: 0
  };
  const patchedRtcPrototypes = new TrustedSet<object>();
  const sessionRecordingEvents = new TrustedSet([
    "click",
    "input",
    "keydown",
    "keyup",
    "mousedown",
    "mousemove",
    "mouseup",
    "pointerdown",
    "pointermove",
    "pointerup",
    "scroll",
    "selectionchange",
    "touchmove",
    "touchstart",
    "visibilitychange",
    "wheel"
  ]);
  const inputMonitoringEvents = new TrustedSet(["beforeinput", "change", "input", "keydown", "keypress", "keyup", "paste"]);
  const broadListenerTargets = new TrustedSet(["body", "document", "documentElement", "window"]);
  const inputListenerTargets = new TrustedSet(["contenteditable", "input", "textarea"]);
  const sessionRecordingState: ListenerCoverageState = {
    thirdPartyEventTypes: new TrustedSet(),
    thirdPartyListenerTargets: new TrustedSet(),
    thirdPartyOrigins: new TrustedSet(),
    thirdPartyListenerCalls: 0
  };
  const inputMonitoringState: ListenerCoverageState = {
    thirdPartyEventTypes: new TrustedSet(),
    thirdPartyListenerTargets: new TrustedSet(),
    thirdPartyOrigins: new TrustedSet(),
    thirdPartyListenerCalls: 0
  };

  const safeMapGet = <K, V>(map: Map<K, V>, key: K): V | undefined => reflectApply(mapGet, map, [key]) as V | undefined;
  const safeMapSet = <K, V>(map: Map<K, V>, key: K, value: V): void => {
    reflectApply(mapSet, map, [key, value]);
  };
  const safeMapSize = (map: Map<unknown, unknown>): number =>
    mapSizeGetter ? (reflectApply(mapSizeGetter, map, []) as number) : 0;
  const safeSetAdd = <T>(set: Set<T>, value: T): void => {
    reflectApply(setAdd, set, [value]);
  };
  const safeSetHas = <T>(set: Set<T>, value: T): boolean => reflectApply(setHas, set, [value]) as boolean;
  const safeSetSize = (set: Set<unknown>): number =>
    setSizeGetter ? (reflectApply(setSizeGetter, set, []) as number) : 0;
  const safeSortStrings = (values: string[]): string[] => reflectApply(arraySort, values, []) as string[];
  const webIdlDomString = (value: unknown): string => `${value}`;
  const safeArrayAppend = <T>(values: T[], value: T): void => {
    objectDefineProperty(values, stringConstructor(values.length), {
      configurable: true,
      enumerable: true,
      value,
      writable: true
    });
  };
  const copyStringSet = (values: Set<string>): Set<string> => {
    const copy = new TrustedSet<string>();
    reflectApply(setForEach, values, [
      (value: string) => {
        safeSetAdd(copy, value);
      }
    ]);
    return copy;
  };
  const sortedSetValues = (values: Set<string>): string[] => {
    const result: string[] = [];
    reflectApply(setForEach, values, [
      (value: string) => {
        safeArrayAppend(result, value);
      }
    ]);
    return safeSortStrings(result);
  };
  const markObserverCoverageLost = (): void => {
    observerCoverageLost = true;
  };
  const markListenerAttributionLost = (): void => {
    listenerAttributionLost = true;
  };
  const markCanvasEvidenceBounded = (): void => {
    canvasEvidenceBounded = true;
  };
  const markCanvasFontEvidenceBounded = (): void => {
    canvasFontEvidenceBounded = true;
  };
  // Every bounded set names the summary it limits, so an overflow withholds
  // that summary alone and never the frame.
  const addBoundedUniqueString = (
    values: Set<string>,
    value: string,
    limit: number,
    onOverflow: () => void
  ): void => {
    if (safeSetHas(values, value)) return;
    if (safeSetSize(values) >= limit) {
      onOverflow();
      return;
    }
    safeSetAdd(values, value);
  };
  // Promise.prototype.then looks up its receiver's constructor and that
  // constructor's Symbol.species before it registers anything, and a page can
  // swap either around a call, which makes then throw. The throw comes before
  // registration, so the retry cannot register twice: it gives the native
  // promise, which the page has not seen yet, an own constructor of undefined
  // for the length of the call, so then falls back to the intrinsic Promise.
  // The plain call goes first because defining that property disables the
  // engine's promise fast path for the whole page.
  const observeSettlement = (
    value: unknown,
    onFulfilled: (fulfilled: unknown) => void,
    onRejected: (reason: unknown) => void
  ): boolean => {
    try {
      reflectApply(promiseThen, value, [onFulfilled, onRejected]);
      return true;
    } catch {
      /* retried below against the intrinsic Promise */
    }
    try {
      objectDefineProperty(value as object, "constructor", { configurable: true, value: undefined });
    } catch {
      return false;
    }
    try {
      reflectApply(promiseThen, value, [onFulfilled, onRejected]);
      return true;
    } catch {
      return false;
    } finally {
      reflectDeleteProperty(value as object, "constructor");
    }
  };

  // Runs onFulfilled once a native promise call fulfills, and returns the
  // promise the page gets in its place. Observing the native promise marks
  // its rejection handled, so handing that promise back would keep a
  // rejection the page never handles from reaching unhandledrejection (and
  // the error monitoring that listens for it). The page gets a promise of its
  // own instead, which settles as the native one does, one microtask later,
  // and is unhandled exactly when the page leaves it so. A native promise API
  // always returns a promise; if what came back cannot be observed, the page
  // gets it untouched and the frame fails closed rather than reading quiet.
  // The recording itself runs inside a reaction whose own promise nothing
  // handles, so a throw there (a page trap met while recording) would surface
  // in the page as an unhandled rejection the page never caused; it fails the
  // frame closed instead.
  const settleAfterNative = (value: unknown, onFulfilled: (fulfilled: unknown) => void): unknown => {
    let resolvePage: (fulfilled: unknown) => void = () => undefined;
    let rejectPage: (reason: unknown) => void = () => undefined;
    const pagePromise = new TrustedPromise<unknown>((resolve, reject) => {
      resolvePage = resolve;
      rejectPage = reject;
    });
    const observed = observeSettlement(
      value,
      (fulfilled) => {
        resolvePage(fulfilled);
        try {
          onFulfilled(fulfilled);
        } catch {
          markObserverCoverageLost();
        }
        // This recording lands after the wrapped call returned, so the call's
        // own notice has passed; a worker realm's host hears of it here.
        notifyChanged();
      },
      (reason) => {
        rejectPage(reason);
      }
    );
    if (observed) return pagePromise;
    markObserverCoverageLost();
    return value;
  };

  const snapshotEventCounts = () => {
    const snapshot = objectCreate(null) as Record<string, number>;
    const keys = objectKeys(eventCounts);
    for (let index = 0; index < keys.length; index += 1) {
      const key = keys[index];
      objectDefineProperty(snapshot, key, {
        configurable: false,
        enumerable: true,
        value: eventCounts[key],
        writable: false
      });
    }
    return objectFreeze(snapshot);
  };

  const getCanvasState = (canvas: TrackedCanvas): CanvasState | null => {
    let state = safeMapGet(canvasStates, canvas);
    if (!state) {
      // An untracked canvas could be the one that qualified, so the canvas
      // summary is withheld; its reads still count as events.
      if (safeMapSize(canvasStates) >= maxTrackedCanvases) {
        markCanvasEvidenceBounded();
        return null;
      }
      state = {
        matchedCharacters: 0,
        matchedWrites: 0,
        maxReadHeight: 0,
        maxReadWidth: 0,
        readApis: new TrustedSet(),
        textCharacters: new TrustedSet(),
        textWriteCalls: 0
      };
      safeMapSet(canvasStates, canvas, state);
    }
    return state;
  };

  const hasPrototype = (value: unknown, prototype: object | undefined): boolean =>
    Boolean(
      prototype &&
        (typeof value === "object" || typeof value === "function") &&
        value !== null &&
        (reflectApply(objectIsPrototypeOf, prototype, [value]) as boolean)
    );

  type NativeGetter = ((this: unknown) => unknown) | undefined;
  // A canvas interface with its 2D context. Page canvases and OffscreenCanvas
  // are separate interfaces whose getters reject each other's instances, so
  // every canvas wrapper is installed with the family whose methods it wraps.
  type CanvasFamily = {
    canvasPrototype: object | undefined;
    contextCanvasGetter: NativeGetter;
    contextFontGetter: NativeGetter;
    heightGetter: NativeGetter;
    widthGetter: NativeGetter;
  };
  const pageCanvasFamily: CanvasFamily = {
    canvasPrototype: canvasElementPrototype,
    contextCanvasGetter: canvasGetter,
    contextFontGetter: canvasFontGetter,
    heightGetter: canvasHeightGetter,
    widthGetter: canvasWidthGetter
  };
  const offscreenCanvasFamily: CanvasFamily = {
    canvasPrototype: offscreenCanvasPrototype,
    contextCanvasGetter: offscreenCanvasGetter,
    contextFontGetter: offscreenFontGetter,
    heightGetter: offscreenHeightGetter,
    widthGetter: offscreenWidthGetter
  };

  // The captured native getters and methods are the brand check. Each reads
  // its receiver's internal slots, runs no page code and throws for a receiver
  // of any other interface, so branding walks no prototype chain: a page can
  // put a Proxy whose getPrototypeOf trap throws anywhere in one, and
  // re-prototyping a canvas or context does not change what it is. A
  // context's canvas getter returns a canvas of its family, and a native
  // canvas method that returned has checked its receiver (convertToBlob
  // reports a wrong receiver by rejecting, and its read is recorded only once
  // its promise fulfills). The prototype test stands in only where the
  // family's getters were not captured, which no browser that has the
  // interface does.
  const receiverCanvas = (family: CanvasFamily, receiver: unknown): TrackedCanvas | null => {
    if (!receiver || typeof receiver !== "object") return null;
    if (family.widthGetter) return receiver as TrackedCanvas;
    return hasPrototype(receiver, family.canvasPrototype) ? (receiver as TrackedCanvas) : null;
  };

  const contextCanvas = (family: CanvasFamily, context: unknown): TrackedCanvas | null => {
    if (!context || typeof context !== "object") return null;
    try {
      if (family.contextCanvasGetter) return reflectApply(family.contextCanvasGetter, context, []) as TrackedCanvas;
      const canvas = (context as { canvas?: unknown }).canvas;
      return hasPrototype(canvas, family.canvasPrototype) ? (canvas as TrackedCanvas) : null;
    } catch {
      return null;
    }
  };

  const readCanvasDimension = (family: CanvasFamily, canvas: TrackedCanvas, key: "height" | "width") => {
    const getter = key === "width" ? family.widthGetter : family.heightGetter;
    try {
      const value = getter ? reflectApply(getter, canvas, []) : (canvas as unknown as Record<string, unknown>)[key];
      return typeof value === "number" && numberIsFinite(value) && value >= 0 ? value : 0;
    } catch {
      return 0;
    }
  };

  const isAtLeast16By16 = (width: unknown, height: unknown) =>
    typeof width === "number" &&
    typeof height === "number" &&
    numberIsFinite(width) &&
    numberIsFinite(height) &&
    mathAbs(width) >= 16 &&
    mathAbs(height) >= 16;

  const placeholderOffscreenCanvas = (canvas: unknown): TrackedCanvas | undefined =>
    reflectApply(weakMapGet, placeholderOffscreenCanvases, [canvas]) as TrackedCanvas | undefined;

  // Found by identity, so any value can be asked: only a canvas the observer
  // admitted has a state. A placeholder carries its OffscreenCanvas's text,
  // since it can have no context of its own to draw with.
  const copyCanvasTextProvenance = (canvas: unknown): CanvasTextProvenance | undefined => {
    const state = safeMapGet(canvasStates, (placeholderOffscreenCanvas(canvas) ?? canvas) as TrackedCanvas);
    if (!state) return undefined;
    return {
      textCharacters: copyStringSet(state.textCharacters),
      textWriteCalls: state.textWriteCalls
    };
  };

  const inheritTextProvenance = (state: CanvasState, provenance: CanvasTextProvenance): void => {
    reflectApply(setForEach, provenance.textCharacters, [
      (character: string) => {
        addBoundedUniqueString(state.textCharacters, character, maxUniqueCanvasTextCharacters, markCanvasEvidenceBounded);
      }
    ]);
    state.textWriteCalls = mathMax(state.textWriteCalls, provenance.textWriteCalls);
  };

  const imageDataDimension = (
    value: unknown,
    getter: ((this: unknown) => unknown) | undefined,
    key: "height" | "width"
  ): unknown => {
    if (!value || typeof value !== "object") return undefined;
    try {
      return getter ? reflectApply(getter, value, []) : (value as Record<string, unknown>)[key];
    } catch {
      return undefined;
    }
  };

  const summarizeCanvasDetections = (): FingerprintDetectionSummary[] => {
    const matches: CanvasState[] = [];
    reflectApply(mapForEach, canvasStates, [
      (state: CanvasState) => {
        if (safeSetSize(state.readApis)) safeArrayAppend(matches, state);
      }
    ]);

    if (matches.length === 0) return [];

    const readApis = new TrustedSet<string>();
    let maxCanvasWidth = 0;
    let maxCanvasHeight = 0;
    let maxDistinctTextCharacters = 0;
    let maxTextWriteCalls = 0;

    for (let matchIndex = 0; matchIndex < matches.length; matchIndex += 1) {
      const state = matches[matchIndex];
      const stateReadApis = sortedSetValues(state.readApis);
      for (let apiIndex = 0; apiIndex < stateReadApis.length; apiIndex += 1) {
        safeSetAdd(readApis, stateReadApis[apiIndex]);
      }
      maxCanvasWidth = mathMax(maxCanvasWidth, state.maxReadWidth);
      maxCanvasHeight = mathMax(maxCanvasHeight, state.maxReadHeight);
      maxDistinctTextCharacters = mathMax(maxDistinctTextCharacters, state.matchedCharacters);
      maxTextWriteCalls = mathMax(maxTextWriteCalls, state.matchedWrites);
    }

    const readApiValues: string[] = [];
    reflectApply(setForEach, readApis, [
      (api: string) => {
        safeArrayAppend(readApiValues, api);
      }
    ]);

    return [
      {
        kind: "canvas-fingerprinting",
        heuristic: "openwpm-canvas-v1",
        count: matches.length,
        evidence: {
          readApis: safeSortStrings(readApiValues),
          maxCanvasWidth,
          maxCanvasHeight,
          maxDistinctTextCharacters,
          maxTextWriteCalls
        }
      }
    ];
  };

  const summarizeCanvasFontDetections = (): FingerprintDetectionSummary[] => {
    const distinctFonts = safeSetSize(canvasFontState.fontValues);
    const distinctTextSamples = safeSetSize(canvasFontState.measuredTextSamples);
    if (canvasFontState.measureTextCalls < 8 || distinctFonts < 4 || distinctTextSamples < 1) return [];

    return [
      {
        kind: "canvas-font-fingerprinting",
        heuristic: "canvas-font-probing-v1",
        count: 1,
        evidence: {
          measureTextCalls: canvasFontState.measureTextCalls,
          maxDistinctFonts: distinctFonts,
          maxDistinctTextSamples: distinctTextSamples,
          maxTextLength: canvasFontState.maxMeasuredTextLength
        }
      }
    ];
  };

  const summarizeHighEntropyDetections = (): FingerprintDetectionSummary[] => {
    const detections: FingerprintDetectionSummary[] = [];
    const webglParameters = sortedSetValues(webglState.parameters);
    const webglReadApis = sortedSetValues(webglState.readApis);
    const audioApis = sortedSetValues(audioState.apis);

    if (webglParameters.length > 0 && webglState.readPixelsCalls > 0) {
      safeArrayAppend(detections, {
        kind: "webgl-fingerprinting",
        heuristic: "webgl-entropy-read-v1",
        count: 1,
        evidence: {
          readApis: webglReadApis,
          parameters: webglParameters,
          getParameterCalls: webglState.getParameterCalls,
          readPixelsCalls: webglState.readPixelsCalls
        }
      });
    }

    if (audioState.offlineRenderCalls > 0 && audioApis.length >= 2) {
      safeArrayAppend(detections, {
        kind: "audio-fingerprinting",
        heuristic: "audio-rendering-v1",
        count: 1,
        evidence: {
          apis: audioApis,
          offlineRenderCalls: audioState.offlineRenderCalls,
          oscillatorCalls: audioState.oscillatorCalls,
          compressorCalls: audioState.compressorCalls,
          analyserCalls: audioState.analyserCalls
        }
      });
    }

    if (
      rtcState.constructorCalls > 0 &&
      (rtcState.createDataChannelCalls > 0 || rtcState.createOfferCalls > 0 || rtcState.setLocalDescriptionCalls > 0)
    ) {
      safeArrayAppend(detections, {
        kind: "webrtc-fingerprinting",
        heuristic: "webrtc-peerconnection-v1",
        count: 1,
        evidence: {
          constructorCalls: rtcState.constructorCalls,
          createDataChannelCalls: rtcState.createDataChannelCalls,
          createOfferCalls: rtcState.createOfferCalls,
          setLocalDescriptionCalls: rtcState.setLocalDescriptionCalls
        }
      });
    }

    return detections;
  };

  const summarizeInteractionDetections = (): FingerprintDetectionSummary[] => {
    const detections: FingerprintDetectionSummary[] = [];
    // Every frame's detections merge into one page-level summary that carries no
    // frame provenance, and listeners registered inside a subframe can only
    // observe that subframe's own document. Publishing them would restate a
    // frame-scope fact as a page-scope claim about the scanned page, so a
    // subframe contributes no interaction coverage. The scanned document's own
    // coverage is unaffected: cross-realm registrations against the top document
    // run through the top frame's own wrapper.
    if (observerInSubframe) return detections;
    // A worker's listeners can observe only the worker's own messages, never
    // user input, and a worker realm registers none through the observer.
    if (workerRealm) return detections;
    const sessionEventTypes = sortedSetValues(sessionRecordingState.thirdPartyEventTypes);
    const sessionTargets = sortedSetValues(sessionRecordingState.thirdPartyListenerTargets);
    const sessionOrigins = sortedSetValues(sessionRecordingState.thirdPartyOrigins);
    const inputEventTypes = sortedSetValues(inputMonitoringState.thirdPartyEventTypes);
    const inputTargets = sortedSetValues(inputMonitoringState.thirdPartyListenerTargets);
    const inputOrigins = sortedSetValues(inputMonitoringState.thirdPartyOrigins);
    let broadSessionTargets = false;
    for (let index = 0; index < sessionTargets.length; index += 1) {
      if (safeSetHas(broadListenerTargets, sessionTargets[index])) broadSessionTargets = true;
    }
    let inputTargetMatched = false;
    for (let index = 0; index < inputTargets.length; index += 1) {
      const target = inputTargets[index];
      if (safeSetHas(inputListenerTargets, target) || safeSetHas(broadListenerTargets, target)) inputTargetMatched = true;
    }
    let inputEventsIncludeTextSignals = false;
    for (let index = 0; index < inputEventTypes.length; index += 1) {
      if (safeSetHas(inputMonitoringEvents, inputEventTypes[index]) && inputEventTypes[index] !== "change") {
        inputEventsIncludeTextSignals = true;
      }
    }

    if (
      sessionRecordingState.thirdPartyListenerCalls >= 8 &&
      sessionEventTypes.length >= 5 &&
      broadSessionTargets &&
      sessionOrigins.length > 0
    ) {
      safeArrayAppend(detections, {
        kind: "session-recording",
        heuristic: "interaction-listener-coverage-v1",
        count: 1,
        evidence: {
          eventTypes: sessionEventTypes,
          listenerTargets: sessionTargets,
          thirdPartyOrigins: sessionOrigins,
          totalListenerCalls: sessionRecordingState.thirdPartyListenerCalls
        }
      });
    }

    if (
      inputMonitoringState.thirdPartyListenerCalls >= 4 &&
      inputEventTypes.length >= 2 &&
      inputOrigins.length > 0 &&
      inputTargetMatched &&
      inputEventsIncludeTextSignals
    ) {
      safeArrayAppend(detections, {
        kind: "input-monitoring",
        heuristic: "input-listener-coverage-v1",
        count: 1,
        evidence: {
          eventTypes: inputEventTypes,
          listenerTargets: inputTargets,
          thirdPartyOrigins: inputOrigins,
          totalListenerCalls: inputMonitoringState.thirdPartyListenerCalls
        }
      });
    }

    return detections;
  };

  const trustedJsonSnapshot = (value: unknown): string => {
    if (value === null) return "null";
    if (typeof value === "string") {
      const encoded = jsonStringify(value);
      return typeof encoded === "string" ? encoded : '""';
    }
    if (typeof value === "number") return numberIsFinite(value) ? stringConstructor(value) : "null";
    if (typeof value === "boolean") return value ? "true" : "false";
    if (arrayIsArray(value)) {
      let encoded = "[";
      for (let index = 0; index < value.length; index += 1) {
        if (index > 0) encoded += ",";
        encoded += trustedJsonSnapshot(value[index]);
      }
      return `${encoded}]`;
    }
    if (typeof value === "object") {
      const recordValue = value as Record<string, unknown>;
      const keys = objectKeys(recordValue);
      let encoded = "{";
      for (let index = 0; index < keys.length; index += 1) {
        if (index > 0) encoded += ",";
        const key = keys[index];
        encoded += `${trustedJsonSnapshot(key)}:${trustedJsonSnapshot(recordValue[key])}`;
      }
      return `${encoded}}`;
    }
    return "null";
  };

  // The realm's whole cumulative observation as one snapshot text: what a
  // document's read surface returns, and what a worker realm's closed
  // emission carries.
  const buildSnapshot = (): string | null => {
    // The scanner treats a non-snapshot as an unreadable frame and records
    // detector coverage loss. Never turn a compromised stack reader, a
    // promise call the observer could not follow or a broken worker stream
    // into a publishable zero.
    if (observerCoverageLost) return null;
    const detections: FingerprintDetectionSummary[] = [];
    const appendDetections = (items: FingerprintDetectionSummary[]) => {
      for (let index = 0; index < items.length; index += 1) safeArrayAppend(detections, items[index]);
    };
    // A bounded heuristic withholds exactly the summaries its evidence feeds
    // and flags the frame, so the scanner records the loss instead of reading
    // a clean frame: a canvas or font-measurement bound its canvas summary,
    // bounded listener attribution the two summaries built from attributed
    // registrations.
    if (!canvasEvidenceBounded) appendDetections(summarizeCanvasDetections());
    if (!canvasFontEvidenceBounded) appendDetections(summarizeCanvasFontDetections());
    appendDetections(summarizeHighEntropyDetections());
    if (!listenerAttributionLost) appendDetections(summarizeInteractionDetections());
    const snapshot: Record<string, unknown> = { detections, events: snapshotEventCounts() };
    // Defined, never assigned, so a setter the page put on Object.prototype
    // cannot swallow a flag.
    const flagSnapshot = (key: string) => {
      objectDefineProperty(snapshot, key, { configurable: true, enumerable: true, value: true, writable: true });
    };
    if (listenerAttributionLost) flagSnapshot("listenerAttributionLost");
    if (canvasEvidenceBounded) flagSnapshot("canvasEvidenceBounded");
    if (canvasFontEvidenceBounded) flagSnapshot("canvasFontEvidenceBounded");
    return trustedJsonSnapshot(snapshot);
  };

  if (!workerRealm) {
    objectDefineProperty(observerWindow, "__siteBehaviorLabFingerprintSnapshot", {
      configurable: false,
      value: buildSnapshot
    });
  }

  // Worker realm emission, the edge protocol. Every emission carries the
  // capability and a sequence number that rises by one per emission, so the
  // host sees a lost emission as a gap. Past the emission cap the realm sends
  // one final closed `null` and falls silent: an emission flood becomes a
  // disclosed loss, never unbounded host work, like every other overflow here.
  const maxWorkerRealmEmissions = 100_000;
  let realmEmissionSequence = 0;
  let realmStreamEnded = false;
  let realmClosedEmissionPending = false;
  const emitToRealmHost = (state: "open" | "closed"): void => {
    if (!workerRealmArgs || !realmSink || realmStreamEnded) return;
    realmEmissionSequence += 1;
    let emittedState = state;
    if (realmEmissionSequence >= maxWorkerRealmEmissions) {
      observerCoverageLost = true;
      realmStreamEnded = true;
      emittedState = "closed";
    }
    let payload = `${workerRealmArgs.capability}\n${realmEmissionSequence}\n${emittedState}`;
    if (emittedState === "closed") {
      let snapshot: string | null = null;
      try {
        snapshot = buildSnapshot();
      } catch {
        snapshot = null;
      }
      payload += `\n${snapshot === null ? "null" : snapshot}`;
    }
    try {
      reflectApply(realmSink, undefined, [payload]);
    } catch {
      // Not delivered. The next emission shows the host a gap, and a realm
      // that never emits again leaves its last word open or stale-sequenced;
      // the host reads either as unread.
    }
  };
  const emitClosedToRealmHost = (): void => {
    realmClosedEmissionPending = false;
    emitToRealmHost("closed");
  };
  // The task's microtask checkpoint, reached without a lookup the page can
  // intercept. Resolving a fresh intrinsic promise with this thenable of the
  // observer's own queues exactly one job, which calls its own `then`. A
  // promise's `then` would not do: it looks up the promise's constructor and
  // that constructor's species, which worker code can replace with getters and
  // so watch the observer run, where a document's wrappers schedule nothing.
  // The job never throws: a throw would reject that promise, which nothing
  // handles, and surface in the worker as a rejection the page never caused.
  const closedCheckpoint = objectCreate(null) as { then: () => void };
  objectDefineProperty(closedCheckpoint, "then", {
    value: () => {
      try {
        emitClosedToRealmHost();
      } catch {
        observerCoverageLost = true;
      }
    }
  });
  // Called after every recording. A document has nothing to send. In a worker
  // realm the first recording of a task says "open" at once, and the task's
  // microtask checkpoint sends the closed snapshot, which then covers every
  // later recording of the same task. The checkpoint is reached through the
  // captured promise constructor, never queueMicrotask, which a worker paused
  // before its first statement does not have yet and which its code can
  // replace.
  const notifyChanged = (): void => {
    if (!workerRealm || realmClosedEmissionPending || realmStreamEnded) return;
    realmClosedEmissionPending = true;
    emitToRealmHost("open");
    try {
      new TrustedPromise<unknown>((resolve) => resolve(closedCheckpoint));
      return;
    } catch {
      /* no checkpoint was scheduled */
    }
    // No checkpoint could be scheduled: say so now rather than leave the
    // realm's evidence to a closed emission that will never come.
    observerCoverageLost = true;
    emitClosedToRealmHost();
  };

  const record = (api: string) => {
    eventCounts[api] = (eventCounts[api] || 0) + 1;
  };

  const defineWrappedMethod = (
    target: object,
    key: string,
    descriptor: PropertyDescriptor,
    value: (...args: unknown[]) => unknown
  ) => {
    // Every wrapper is defined here, so in a worker realm this one wrapper
    // tells the host after each wrapped call, whatever the call recorded or
    // threw. A document keeps the recording wrapper itself.
    const installed = workerRealm
      ? function notifyingWrapper(this: unknown, ...args: unknown[]) {
          try {
            return reflectApply(value, this, args);
          } finally {
            notifyChanged();
          }
        }
      : value;
    objectDefineProperty(target, key, {
      configurable: descriptor.configurable,
      enumerable: descriptor.enumerable,
      value: installed,
      writable: true
    });
  };

  const wrapCanvasReadMethod = (
    target: object | undefined,
    key: string,
    api: "canvas.convertToBlob" | "canvas.getImageData" | "canvas.toBlob" | "canvas.toDataURL",
    family: CanvasFamily,
    canvasForThis: (family: CanvasFamily, thisValue: unknown) => TrackedCanvas | null,
    qualifies: (args: unknown[], result: unknown) => boolean = () => true
  ) => {
    if (!target) return;
    const descriptor = objectGetOwnPropertyDescriptor(target, key);
    if (!descriptor || typeof descriptor.value !== "function" || !descriptor.configurable) return;

    defineWrappedMethod(target, key, descriptor, function wrappedCanvasReadMethod(this: unknown, ...args: unknown[]) {
      const result = reflectApply(descriptor.value, this, args);
      const canvas = canvasForThis(family, this);
      // Sized at the call: convertToBlob encodes the bitmap as it was then,
      // and the page can resize the canvas before the promise settles.
      const readWidth = canvas ? readCanvasDimension(family, canvas, "width") : 0;
      const readHeight = canvas ? readCanvasDimension(family, canvas, "height") : 0;
      // Latch the text at read time, including asynchronous exports.
      // A later draw, reset or resize cannot affect this bitmap.
      const source = canvas ? safeMapGet(canvasStates, placeholderOffscreenCanvas(canvas) ?? canvas) : undefined;
      const characters = source ? safeSetSize(source.textCharacters) : 0;
      const writes = source?.textWriteCalls ?? 0;
      const recordSuccessfulRead = () => {
        record(api);
        if (!canvas || characters < 10 || readWidth < 16 || readHeight < 16 || !qualifies(args, result)) return;
        const state = getCanvasState(canvas);
        if (!state) return;
        safeSetAdd(state.readApis, api);
        state.maxReadWidth = mathMax(state.maxReadWidth, readWidth);
        state.maxReadHeight = mathMax(state.maxReadHeight, readHeight);
        state.matchedCharacters = mathMax(state.matchedCharacters, characters);
        state.matchedWrites = mathMax(state.matchedWrites, writes);
      };
      // convertToBlob rejects for a canvas it cannot export (zero-size,
      // without a rendering context, detached or origin-tainted), so only a
      // fulfilled export is a read.
      if (api === "canvas.convertToBlob") return settleAfterNative(result, recordSuccessfulRead);
      recordSuccessfulRead();
      return result;
    });
  };

  const wrapCanvasTextMethod = (target: object | undefined, key: "fillText" | "strokeText", family: CanvasFamily) => {
    if (!target) return;
    const descriptor = objectGetOwnPropertyDescriptor(target, key);
    if (!descriptor || typeof descriptor.value !== "function" || !descriptor.configurable) return;

    defineWrappedMethod(target, key, descriptor, function wrappedCanvasTextMethod(this: unknown, ...args: unknown[]) {
      // A receiver whose canvas the family getter rejects goes straight to
      // the native call, which throws before converting any argument.
      const canvas = args.length < 3 ? null : contextCanvas(family, this);
      if (!canvas) return reflectApply(descriptor.value, this, args);
      const text = webIdlDomString(args[0]);
      args[0] = text;
      const result = reflectApply(descriptor.value, this, args);
      const state = getCanvasState(canvas);
      if (state) {
        state.textWriteCalls += 1;
        const retainedLength = text.length > maxRetainedCanvasTextLength ? maxRetainedCanvasTextLength : text.length;
        if (retainedLength !== text.length) markCanvasEvidenceBounded();
        for (let index = 0; index < retainedLength;) {
          const end = index + ((reflectApply(codePointAt, text, [index]) as number) > 0xffff ? 2 : 1);
          if (end > retainedLength) break;
          const character = reflectApply(stringSlice, text, [index, end]) as string;
          addBoundedUniqueString(state.textCharacters, character, maxUniqueCanvasTextCharacters, markCanvasEvidenceBounded);
          index = end;
        }
      }
      return result;
    });
  };

  const clearDrawnText = (canvas: TrackedCanvas) => {
    const state = safeMapGet(canvasStates, canvas);
    if (!state) return;
    state.textCharacters = new TrustedSet();
    state.textWriteCalls = 0;
  };

  const wrapCanvasResets = (family: CanvasFamily, context: object | undefined) => {
    const target = family.canvasPrototype;
    if (target) {
      for (const key of ["width", "height"]) {
        const descriptor = objectGetOwnPropertyDescriptor(target, key);
        if (!descriptor?.configurable || !descriptor.set) continue;
        const setter = descriptor.set;
        objectDefineProperty(target, key, {
          ...descriptor,
          set(this: TrackedCanvas, value: unknown) {
            reflectApply(setter, this, [value]);
            clearDrawnText(this);
          }
        });
      }
    }
    if (!context) return;
    const transform = objectGetOwnPropertyDescriptor(context, "getTransform")?.value;
    for (const key of ["reset", "clearRect"]) {
      const descriptor = objectGetOwnPropertyDescriptor(context, key);
      if (!descriptor?.configurable || typeof descriptor.value !== "function") continue;
      defineWrappedMethod(context, key, descriptor, function clearText(this: unknown, ...args: unknown[]) {
        const result = reflectApply(descriptor.value, this, args);
        const canvas = contextCanvas(family, this);
        if (!canvas || !safeMapGet(canvasStates, canvas)) return result;
        if (key === "clearRect") {
          // Only recognize a full untransformed clear. Never re-coerce
          // objects the browser just converted or invoke page getters.
          const [x, y, w, h] = args;
          if (typeof x !== "number" || typeof y !== "number" || typeof w !== "number" || typeof h !== "number" ||
              !numberIsFinite(x) || !numberIsFinite(y) || !numberIsFinite(w) || !numberIsFinite(h)) return result;
          if (x > 0 && x + w > 0 || y > 0 && y + h > 0 ||
              mathMax(x, x + w) < readCanvasDimension(family, canvas, "width") ||
              mathMax(y, y + h) < readCanvasDimension(family, canvas, "height")) return result;
          if (transform) {
            try {
              if (!(reflectApply(transform, this, []) as DOMMatrix).isIdentity) return result;
            } catch { return result; }
          }
        }
        clearDrawnText(canvas);
        return result;
      });
    }
  };
  wrapCanvasResets(pageCanvasFamily, canvasContextPrototype);
  wrapCanvasResets(offscreenCanvasFamily, offscreenContextPrototype);

  const wrapCanvasDrawImageMethod = (target: object | undefined, family: CanvasFamily) => {
    if (!target) return;
    const descriptor = objectGetOwnPropertyDescriptor(target, "drawImage");
    if (!descriptor || typeof descriptor.value !== "function" || !descriptor.configurable) return;

    defineWrappedMethod(target, "drawImage", descriptor, function wrappedCanvasDrawImage(this: unknown, ...args: unknown[]) {
      const result = reflectApply(descriptor.value, this, args);
      const targetCanvas = contextCanvas(family, this);
      const source = args[0];
      if (targetCanvas && source !== targetCanvas) {
        // A canvas source of either family and a bitmap are both found by
        // identity, so an image source costs two map lookups and no brand
        // check at all.
        let provenance = copyCanvasTextProvenance(source);
        if (!provenance && (typeof source === "object" || typeof source === "function") && source !== null) {
          provenance = reflectApply(weakMapGet, imageBitmapProvenance, [source]) as CanvasTextProvenance | undefined;
        }

        if (provenance) {
          const targetState = getCanvasState(targetCanvas);
          if (targetState) inheritTextProvenance(targetState, provenance);
        }
      }
      return result;
    });
  };

  // Wrapped on the object that defines it: the global itself in a document,
  // WorkerGlobalScope.prototype, two levels up, in a worker. A wrapper defined
  // as an own property of a worker's global would shadow the native method
  // rather than replace it, so one `delete self.createImageBitmap` would bring
  // the native method back and strip text provenance from every bitmap made
  // after it. The owner is found once, here, before any page statement has
  // run; no call-time path walks a prototype chain.
  const wrapCreateImageBitmap = () => {
    let owner: object | null = observerWindow;
    let ownerDescriptor: PropertyDescriptor | undefined;
    while (owner !== null) {
      ownerDescriptor = objectGetOwnPropertyDescriptor(owner, "createImageBitmap");
      if (ownerDescriptor) break;
      owner = objectGetPrototypeOf(owner) as object | null;
    }
    if (owner === null || !ownerDescriptor) return;
    const originalCreateImageBitmap = ownerDescriptor.value as unknown;
    if (typeof originalCreateImageBitmap !== "function" || !ownerDescriptor.configurable) return;

    objectDefineProperty(owner, "createImageBitmap", {
      configurable: ownerDescriptor.configurable,
      enumerable: ownerDescriptor.enumerable,
      value: function wrappedCreateImageBitmap(this: unknown, ...args: unknown[]) {
        const source = args[0];
        let provenance = copyCanvasTextProvenance(source);
        if (!provenance && (typeof source === "object" || typeof source === "function") && source !== null) {
          const inherited = reflectApply(weakMapGet, imageBitmapProvenance, [source]) as CanvasTextProvenance | undefined;
          if (inherited) {
            provenance = {
              textCharacters: copyStringSet(inherited.textCharacters),
              textWriteCalls: inherited.textWriteCalls
            };
          }
        }

        const result = reflectApply(originalCreateImageBitmap, this, args);
        return settleAfterNative(result, (bitmap) => {
          if (provenance && (typeof bitmap === "object" || typeof bitmap === "function") && bitmap !== null) {
            reflectApply(weakMapSet, imageBitmapProvenance, [bitmap, provenance]);
          }
        });
      },
      writable: true
    });
  };

  // transferToImageBitmap is not a read. It moves the offscreen bitmap into an
  // ImageBitmap the page can draw into another canvas, so, like
  // createImageBitmap, it only carries the canvas's text provenance along.
  const wrapCanvasTransferToImageBitmap = (target: object | undefined) => {
    if (!target) return;
    const descriptor = objectGetOwnPropertyDescriptor(target, "transferToImageBitmap");
    if (!descriptor || typeof descriptor.value !== "function" || !descriptor.configurable) return;

    defineWrappedMethod(target, "transferToImageBitmap", descriptor, function wrappedTransferToImageBitmap(this: unknown, ...args: unknown[]) {
      const result = reflectApply(descriptor.value, this, args);
      // The native call succeeded, so the receiver is an OffscreenCanvas; its
      // state is found by identity, whatever the page did to its prototype.
      if ((typeof result === "object" || typeof result === "function") && result !== null) {
        const provenance = copyCanvasTextProvenance(this as OffscreenCanvas);
        if (provenance) reflectApply(weakMapSet, imageBitmapProvenance, [result, provenance]);
        clearDrawnText(this as OffscreenCanvas);
      }
      return result;
    });
  };

  const wrapCanvasTransferControlToOffscreen = (target: object | undefined) => {
    if (!target) return;
    const descriptor = objectGetOwnPropertyDescriptor(target, "transferControlToOffscreen");
    if (!descriptor || typeof descriptor.value !== "function" || !descriptor.configurable) return;

    defineWrappedMethod(
      target,
      "transferControlToOffscreen",
      descriptor,
      function wrappedTransferControlToOffscreen(this: unknown, ...args: unknown[]) {
        const result = reflectApply(descriptor.value, this, args);
        // The native call succeeded, so the receiver is a page canvas and the
        // result the OffscreenCanvas that now draws it.
        reflectApply(weakMapSet, placeholderOffscreenCanvases, [this, result]);
        return result;
      }
    );
  };

  const wrapCanvasMeasureTextMethod = (target: object | undefined, family: CanvasFamily) => {
    if (!target) return;
    const descriptor = objectGetOwnPropertyDescriptor(target, "measureText");
    if (!descriptor || typeof descriptor.value !== "function" || !descriptor.configurable) return;

    defineWrappedMethod(target, "measureText", descriptor, function wrappedCanvasMeasureText(this: unknown, ...args: unknown[]) {
      const canvas = args.length < 1 ? null : contextCanvas(family, this);
      if (!canvas) return reflectApply(descriptor.value, this, args);
      const measuredText = webIdlDomString(args[0]);
      args[0] = measuredText;
      const result = reflectApply(descriptor.value, this, args);
      record("canvas.measureText");
      canvasFontState.measureTextCalls += 1;
      canvasFontState.maxMeasuredTextLength = mathMax(canvasFontState.maxMeasuredTextLength, measuredText.length);
      if (measuredText.length > maxRetainedCanvasTextLength) {
        markCanvasFontEvidenceBounded();
      } else {
        addBoundedUniqueString(
          canvasFontState.measuredTextSamples,
          measuredText,
          maxUniqueCanvasTextSamples,
          markCanvasFontEvidenceBounded
        );
      }

      let contextFont: unknown;
      try {
        contextFont = family.contextFontGetter
          ? reflectApply(family.contextFontGetter, this, [])
          : (this as { font?: unknown })?.font;
      } catch {
        contextFont = undefined;
      }
      const normalizedFont = typeof contextFont === "string" ? (reflectApply(stringTrim, contextFont, []) as string) : "";
      if (normalizedFont) {
        if (normalizedFont.length > maxRetainedCanvasTextLength) {
          markCanvasFontEvidenceBounded();
        } else {
          addBoundedUniqueString(
            canvasFontState.fontValues,
            normalizedFont,
            maxUniqueCanvasFontValues,
            markCanvasFontEvidenceBounded
          );
        }
      }
      return result;
    });
  };

  const classifyListenerTarget = (target: unknown): string => {
    if (target === observerWindow) return "window";
    if (documentValue && target === documentValue) return "document";
    try {
      const documentElement = documentValue
        ? documentElementGetter
          ? reflectApply(documentElementGetter, documentValue, [])
          : documentValue.documentElement
        : null;
      if (documentElement && target === documentElement) return "documentElement";
      const body = documentValue
        ? documentBodyGetter
          ? reflectApply(documentBodyGetter, documentValue, [])
          : documentValue.body
        : null;
      if (body && target === body) return "body";
    } catch {
      /* continue with trusted prototype brands */
    }
    if (hasPrototype(target, inputElementPrototype)) return "input";
    if (hasPrototype(target, textAreaElementPrototype)) return "textarea";
    if (hasPrototype(target, elementPrototype) && typeof elementGetAttribute === "function") {
      try {
        const contentEditable = reflectApply(elementGetAttribute, target, ["contenteditable"]);
        if (contentEditable === "true" || contentEditable === "") return "contenteditable";
      } catch {
        /* a failed classification is not allowed to break native registration */
      }
    }

    return "other";
  };

  const belongsToSiteKey = (host: string) =>
    siteKey !== "" && (host === siteKey || (reflectApply(stringEndsWith, host, [`.${siteKey}`]) as boolean));

  // Same-site when one host is a subdomain of the other, or when BOTH sit
  // under the scanned site's registrable domain (sibling subdomains like
  // verified.example.com vs www.example.com share no suffix relationship but
  // are the same site). Hosts outside the site key keep the suffix rule only.
  const sameSiteHost = (left: string, right: string) =>
    left === right ||
    (reflectApply(stringEndsWith, left, [`.${right}`]) as boolean) ||
    (reflectApply(stringEndsWith, right, [`.${left}`]) as boolean) ||
    (belongsToSiteKey(left) && belongsToSiteKey(right));

  const trustedLocationValue = (getter: ((this: unknown) => unknown) | undefined, key: "hostname" | "href") => {
    if (!locationValue) return "";
    try {
      const value = getter
        ? reflectApply(getter, locationValue, [])
        : (locationValue as unknown as Record<string, unknown>)[key];
      return typeof value === "string" ? value : "";
    } catch {
      return "";
    }
  };

  const trustedUrlValue = (
    url: URL,
    getter: ((this: unknown) => unknown) | undefined,
    key: "hostname" | "origin" | "protocol"
  ): string => {
    try {
      const value = getter ? reflectApply(getter, url, []) : (url as unknown as Record<string, unknown>)[key];
      return typeof value === "string" ? value : "";
    } catch {
      return "";
    }
  };

  const currentScriptOrigin = (): string | null => {
    if (!documentValue || !currentScriptGetter) return null;
    try {
      const script = reflectApply(currentScriptGetter, documentValue, []);
      if (!script) return null;
      if (hasPrototype(script, scriptElementPrototype) && scriptSrcGetter) {
        const src = reflectApply(scriptSrcGetter, script, []);
        if (typeof src === "string" && src !== "") {
          return trustedUrlValue(new UrlConstructor(src), urlOriginGetter, "origin") || null;
        }
      }
      const href = trustedLocationValue(locationHrefGetter, "href");
      return href === "" ? null : trustedUrlValue(new UrlConstructor(href), urlOriginGetter, "origin") || null;
    } catch {
      return null;
    }
  };

  // "unavailable": no trustworthy stack could be read at all (prepareStackTrace
  // not neutralized, stackTraceLimit unusable, an empty stack). That is an
  // integrity signal about the frame and still withholds its whole snapshot.
  // "saturated": a stack was read, but the deepest capture taken filled its
  // bound with first-party frames only, so this registration's registrant is
  // unknown. Nothing else the frame recorded depends on that answer.
  type StackAttribution =
    | { status: "resolved"; origins: string[] }
    | { status: "saturated" }
    | { status: "unavailable" };

  // One capture of the registration's stack below `skipUntil`, at most `limit`
  // frames deep, with the page's prepareStackTrace neutralized and its
  // stackTraceLimit pinned for the capture alone. Null when no trustworthy
  // stack could be read.
  const captureBoundedStack = (limit: number, skipUntil?: Function): string | null => {
    const previousPrepareStackTraceDescriptor = objectGetOwnPropertyDescriptor(StackError, "prepareStackTrace");
    const previousStackTraceLimitDescriptor = objectGetOwnPropertyDescriptor(StackError, "stackTraceLimit");
    let prepareStackTraceNeutralized = false;
    let raisedStackTraceLimit = false;
    let stackTraceLimitUsable = false;
    let stack = "";

    try {
      if (
        previousPrepareStackTraceDescriptor &&
        "value" in previousPrepareStackTraceDescriptor &&
        previousPrepareStackTraceDescriptor.value === undefined
      ) {
        prepareStackTraceNeutralized = true;
      } else if (!previousPrepareStackTraceDescriptor || previousPrepareStackTraceDescriptor.configurable) {
        objectDefineProperty(StackError, "prepareStackTrace", {
          configurable: true,
          enumerable: previousPrepareStackTraceDescriptor?.enumerable ?? false,
          value: undefined,
          writable: true
        });
        prepareStackTraceNeutralized = true;
      } else if ("value" in previousPrepareStackTraceDescriptor && previousPrepareStackTraceDescriptor.writable) {
        objectDefineProperty(StackError, "prepareStackTrace", {
          value: undefined
        });
        prepareStackTraceNeutralized = true;
      }

      const currentStackTraceLimit =
        previousStackTraceLimitDescriptor && "value" in previousStackTraceLimitDescriptor
          ? previousStackTraceLimitDescriptor.value
          : (StackError.stackTraceLimit as unknown);
      // Pin stack capture to the observer's bounded depth. Accepting a larger
      // page-controlled value lets one listener registration allocate an
      // arbitrarily deep stack.
      if (typeof currentStackTraceLimit !== "number" || currentStackTraceLimit !== limit) {
        if (!previousStackTraceLimitDescriptor || previousStackTraceLimitDescriptor.configurable) {
          objectDefineProperty(StackError, "stackTraceLimit", {
            configurable: true,
            enumerable: previousStackTraceLimitDescriptor?.enumerable ?? false,
            value: limit,
            writable: true
          });
          raisedStackTraceLimit = true;
        } else if ("value" in previousStackTraceLimitDescriptor && previousStackTraceLimitDescriptor.writable) {
          objectDefineProperty(StackError, "stackTraceLimit", {
            value: limit
          });
          raisedStackTraceLimit = true;
        }
      } else {
        stackTraceLimitUsable = true;
      }
      if (raisedStackTraceLimit) stackTraceLimitUsable = true;
    } catch {
      /* restoration below; the caller decides what a missing stack means */
    }

    try {
      if (prepareStackTraceNeutralized && stackTraceLimitUsable) {
        const stackTarget = new StackError();
        if (typeof errorCaptureStackTrace === "function" && skipUntil) {
          reflectApply(errorCaptureStackTrace, StackError, [stackTarget, skipUntil]);
        }
        const candidateStack = stackTarget.stack;
        stack = typeof candidateStack === "string" ? candidateStack : "";
      }
    } catch {
      /* the caller records explicit coverage loss */
    } finally {
      if (raisedStackTraceLimit) {
        try {
          if (previousStackTraceLimitDescriptor) {
            objectDefineProperty(StackError, "stackTraceLimit", previousStackTraceLimitDescriptor);
          } else {
            reflectDeleteProperty(StackError, "stackTraceLimit");
          }
        } catch {
          /* best-effort restoration for hostile page globals */
        }
      }
      if (prepareStackTraceNeutralized) {
        try {
          if (previousPrepareStackTraceDescriptor) {
            objectDefineProperty(StackError, "prepareStackTrace", previousPrepareStackTraceDescriptor);
          } else {
            reflectDeleteProperty(StackError, "prepareStackTrace");
          }
        } catch {
          /* best-effort restoration for hostile page globals */
        }
      }
    }

    return prepareStackTraceNeutralized && stackTraceLimitUsable && stack !== "" ? stack : null;
  };

  // What one capture holds: every distinct third-party origin in the captured
  // chain, the nearest origin of any party, and how many frames it holds.
  const readCapturedChain = (stack: string) => {
    const stackLines = reflectApply(stringSplit, stack, ["\n"]) as string[];
    let nearestOrigin: string | null = null;
    const chainThirdPartyOrigins: string[] = [];
    let frameLineCount = 0;
    for (let index = 0; index < stackLines.length; index += 1) {
      const line = stackLines[index];
      if (reflectApply(stringIncludes, line, ["    at "]) as boolean) frameLineCount += 1;
      if (
        typeof errorCaptureStackTrace !== "function" &&
        ((reflectApply(stringIncludes, line, ["wrappedAddEventListener"]) as boolean) ||
          (reflectApply(stringIncludes, line, ["recordListenerCoverage"]) as boolean))
      ) {
        continue;
      }
      const match = reflectApply(regExpExec, stackUrlPattern, [line]) as RegExpExecArray | null;
      if (!match) continue;
      const rawUrl = match[1];
      try {
        const parsed = new UrlConstructor(rawUrl);
        const origin = trustedUrlValue(parsed, urlOriginGetter, "origin");
        if (origin === "") continue;
        // Frameworks such as Zone.js wrap addEventListener synchronously. The
        // nearest stack frame is then the first-party framework wrapper, while
        // the script that registered the listener can appear farther up the
        // same bounded stack. Record EVERY distinct third-party origin in the
        // captured chain: the published claim is chain presence, not sole
        // registrant, so a vendor delegating through a helper on a second CDN
        // (two third parties in one benign chain) is a detection naming both
        // origins, never censored coverage. Retain the nearest origin as the
        // first-party answer when the whole captured chain is same-site.
        if (nearestOrigin === null) nearestOrigin = origin;
        if (isThirdPartyOrigin(origin)) {
          let alreadyRecorded = false;
          for (let seen = 0; seen < chainThirdPartyOrigins.length; seen += 1) {
            if (chainThirdPartyOrigins[seen] === origin) {
              alreadyRecorded = true;
              break;
            }
          }
          if (!alreadyRecorded) safeArrayAppend(chainThirdPartyOrigins, origin);
        }
      } catch {
        /* keep looking */
      }
    }
    return { chainThirdPartyOrigins, frameLineCount, nearestOrigin };
  };

  const scriptOriginFromStack = (skipUntil?: Function): StackAttribution => {
    const stack = captureBoundedStack(observerStackTraceLimit, skipUntil);
    if (stack === null) return { status: "unavailable" };
    let chain = readCapturedChain(stack);
    // No third-party frame inside a capture that filled its bound: the walk
    // exhausted the captured frames without resolving attribution, and the
    // registrant may sit beyond the truncation point. The chain is captured
    // once more at the deeper bound, and only then, so every registration the
    // first capture attributes keeps exactly that capture's answer. A page
    // that keeps the second capture from going deeper (a stackTraceLimit it
    // locked at the first bound) leaves the registration bounded, as the
    // first capture alone did, never the integrity exit: that capture was
    // trustworthy. A wrapper chain deeper than the deeper bound must read as
    // bounded listener coverage, never as a clean first-party registration.
    if (chain.chainThirdPartyOrigins.length === 0 && chain.frameLineCount >= observerStackTraceLimit) {
      const deeperStack = captureBoundedStack(observerDeepStackTraceLimit, skipUntil);
      if (deeperStack === null) return { status: "saturated" };
      chain = readCapturedChain(deeperStack);
      if (chain.chainThirdPartyOrigins.length === 0 && chain.frameLineCount >= observerDeepStackTraceLimit) {
        return { status: "saturated" };
      }
    }
    if (chain.chainThirdPartyOrigins.length > 0) {
      return { status: "resolved", origins: chain.chainThirdPartyOrigins };
    }
    // A healthy stack may contain only non-HTTP frames in harnesses or browser
    // internals. That is unattributed, not evidence that stack capture itself
    // was disabled.
    return { status: "resolved", origins: chain.nearestOrigin === null ? [] : [chain.nearestOrigin] };
  };

  const isThirdPartyOrigin = (origin: string | null): origin is string => {
    if (!origin) return false;

    try {
      const script = new UrlConstructor(origin);
      const protocol = trustedUrlValue(script, urlProtocolGetter, "protocol");
      if (protocol !== "http:" && protocol !== "https:") return false;
      const locationHostname = trustedLocationValue(locationHostnameGetter, "hostname");
      if (!locationHostname) return false;
      const scriptHostname = trustedUrlValue(script, urlHostnameGetter, "hostname");
      return scriptHostname !== "" && !sameSiteHost(scriptHostname, locationHostname);
    } catch {
      return false;
    }
  };

  const recordCoverage = (state: ListenerCoverageState, eventType: string, targetType: string, thirdPartyOrigins: string[]) => {
    if (thirdPartyOrigins.length === 0) return;
    // Both origin bounds below limit only what the listener-coverage summaries
    // can retain, so overflowing either one bounds listener attribution alone.
    for (let index = 0; index < thirdPartyOrigins.length; index += 1) {
      if (thirdPartyOrigins[index].length > maxRetainedScriptOriginLength) {
        listenerAttributionLost = true;
        return;
      }
    }
    safeSetAdd(state.thirdPartyEventTypes, eventType);
    safeSetAdd(state.thirdPartyListenerTargets, targetType);
    for (let index = 0; index < thirdPartyOrigins.length; index += 1) {
      addBoundedUniqueString(
        state.thirdPartyOrigins,
        thirdPartyOrigins[index],
        maxUniqueThirdPartyOrigins,
        markListenerAttributionLost
      );
    }
    // One registration call, however many chain origins it recorded: the
    // thresholds count listener registrations, not origins.
    state.thirdPartyListenerCalls += 1;
  };

  const recordListenerCoverage = (eventTypeValue: unknown, target: unknown, skipUntil?: Function) => {
    if (typeof eventTypeValue !== "string") return;
    if (eventTypeValue.length > 32) return;
    const eventType = reflectApply(stringToLowerCase, eventTypeValue, []) as string;
    const sessionRecordingEvent = safeSetHas(sessionRecordingEvents, eventType);
    const inputMonitoringEvent = safeSetHas(inputMonitoringEvents, eventType);
    if (!sessionRecordingEvent && !inputMonitoringEvent) return;
    const targetType = classifyListenerTarget(target);
    const activeScriptOrigin = currentScriptOrigin();
    // A first-party script can synchronously call a third-party recorder.
    // Use the current script as fallback when the stack is unavailable.
    const stackAttribution: StackAttribution = isThirdPartyOrigin(activeScriptOrigin)
      ? { status: "resolved", origins: [activeScriptOrigin] }
      : scriptOriginFromStack(skipUntil);
    if (activeScriptOrigin && stackAttribution.status !== "resolved") return;
    if (stackAttribution.status === "unavailable") {
      observerCoverageLost = true;
      return;
    }
    if (stackAttribution.status === "saturated") {
      listenerAttributionLost = true;
      return;
    }
    const chainThirdPartyOrigins: string[] = [];
    for (let index = 0; index < stackAttribution.origins.length; index += 1) {
      const origin = stackAttribution.origins[index];
      if (isThirdPartyOrigin(origin)) safeArrayAppend(chainThirdPartyOrigins, origin);
    }

    if (sessionRecordingEvent) {
      recordCoverage(sessionRecordingState, eventType, targetType, chainThirdPartyOrigins);
    }

    if (inputMonitoringEvent) {
      recordCoverage(inputMonitoringState, eventType, targetType, chainThirdPartyOrigins);
    }
  };

  const wrapEventTargetAddEventListener = () => {
    if (!eventTargetPrototype) return;
    const descriptor = objectGetOwnPropertyDescriptor(eventTargetPrototype, "addEventListener");
    if (!descriptor || typeof descriptor.value !== "function" || !descriptor.configurable) return;

    defineWrappedMethod(eventTargetPrototype, "addEventListener", descriptor, function wrappedAddEventListener(this: unknown, ...args: unknown[]) {
      if (!hasPrototype(this, eventTargetPrototype) || args.length < 1) {
        return reflectApply(descriptor.value, this, args);
      }
      const eventType = webIdlDomString(args[0]);
      args[0] = eventType;
      const result = reflectApply(descriptor.value, this, args);
      try {
        recordListenerCoverage(eventType, this, wrappedAddEventListener);
      } catch {
        listenerAttributionLost = true;
      }
      return result;
    });
  };

  const recordGraphics = (context: unknown, parameter: string | null, read?: string) => {
    const s = (reflectApply(weakMapGet, graphics, [context]) as WebglState | undefined) ?? emptyGraphics();
    if (read) { safeSetAdd(s.readApis, read); s.readPixelsCalls++; }
    else {
      s.getParameterCalls++;
      if (parameter) safeSetAdd(s.parameters, parameter);
    }
    if (s === webglState) return;
    if (!s.readPixelsCalls || !safeSetSize(s.parameters)) {
      reflectApply(weakMapSet, graphics, [context, s]);
      return;
    }
    webglState.getParameterCalls += s.getParameterCalls;
    webglState.readPixelsCalls += s.readPixelsCalls;
    reflectApply(setForEach, s.parameters, [(name: string) => safeSetAdd(webglState.parameters, name)]);
    reflectApply(setForEach, s.readApis, [(name: string) => safeSetAdd(webglState.readApis, name)]);
    reflectApply(weakMapSet, graphics, [context, webglState]);
  };

  const wrapWebglGetParameter = (target: object | undefined, key: string, api: string) => {
    if (!target) return;
    const descriptor = objectGetOwnPropertyDescriptor(target, key);
    if (!descriptor || typeof descriptor.value !== "function" || !descriptor.configurable) return;

    defineWrappedMethod(target, key, descriptor, function wrappedWebglGetParameter(this: unknown, ...args: unknown[]) {
      // Mirror Web IDL's unsigned long conversion exactly once. A missing
      // argument still reaches the native method as a missing argument.
      if (args.length) args[0] = (args[0] as number) >>> 0;
      const result = reflectApply(descriptor.value, this, args);
      const parameter = args[0] === 37445 ? `${api}.UNMASKED_VENDOR_WEBGL`
        : args[0] === 37446 ? `${api}.UNMASKED_RENDERER_WEBGL` : null;
      if (parameter) record(parameter);
      recordGraphics(this, typeof result === "string" ? parameter : null);
      return result;
    });
  };

  const wrapWebglReadPixels = (target: object | undefined, key: string, api: string) => {
    if (!target) return;
    const descriptor = objectGetOwnPropertyDescriptor(target, key);
    if (!descriptor || typeof descriptor.value !== "function" || !descriptor.configurable) return;

    defineWrappedMethod(target, key, descriptor, function wrappedWebglReadPixels(this: unknown, ...args: unknown[]) {
      const result = reflectApply(descriptor.value, this, args);
      record(api);
      // Do not consume GL errors or coerce a page object a second time.
      // This is a call, not proof that the requested pixels were returned.
      const dimension = (v: unknown) => typeof v === "string" || typeof v === "number" ? (v as number) >> 0 : 0;
      if (dimension(args[2]) >= 16 && dimension(args[3]) >= 16) recordGraphics(this, null, api);
      return result;
    });
  };

  const recordAudio = (context: unknown, api: string, key: string) => {
    record(api);
    if (api === "audio.createAnalyser") return;
    const s = (reflectApply(weakMapGet, audioContexts, [context]) as AudioState | undefined) ?? emptyAudio();
    safeSetAdd(s.apis, api);
    if (key === "createAnalyser") s.analyserCalls++;
    if (key === "createDynamicsCompressor") s.compressorCalls++;
    if (key === "createOscillator") s.oscillatorCalls++;
    if (key === "startRendering") s.offlineRenderCalls++;
    if (s === audioState) return;
    if (!s.offlineRenderCalls || safeSetSize(s.apis) < 2) {
      reflectApply(weakMapSet, audioContexts, [context, s]);
      return;
    }
    audioState.analyserCalls += s.analyserCalls;
    audioState.compressorCalls += s.compressorCalls;
    audioState.oscillatorCalls += s.oscillatorCalls;
    audioState.offlineRenderCalls += s.offlineRenderCalls;
    reflectApply(setForEach, s.apis, [(name: string) => safeSetAdd(audioState.apis, name)]);
    reflectApply(weakMapSet, audioContexts, [context, audioState]);
  };

  const wrapAudioMethod = (
    target: object | undefined,
    key: "createAnalyser" | "createDynamicsCompressor" | "createOscillator" | "startRendering",
    apiForContext: string | ((context: unknown) => string | null)
  ) => {
    if (!target) return;
    const descriptor = objectGetOwnPropertyDescriptor(target, key);
    if (!descriptor || typeof descriptor.value !== "function" || !descriptor.configurable) return;

    defineWrappedMethod(target, key, descriptor, function wrappedAudioMethod(this: unknown, ...args: unknown[]) {
      const result = reflectApply(descriptor.value, this, args);
      const api = typeof apiForContext === "function" ? apiForContext(this) : apiForContext;
      const recordSuccessfulCall = () => { if (api) recordAudio(this, api, key); };
      if (key === "startRendering") return settleAfterNative(result, recordSuccessfulCall);
      recordSuccessfulCall();
      return result;
    });
  };

  const wrapRtcMethod = (
    target: object | undefined,
    key: "createDataChannel" | "createOffer" | "setLocalDescription",
    api: string
  ) => {
    if (!target) return;
    const descriptor = objectGetOwnPropertyDescriptor(target, key);
    if (!descriptor || typeof descriptor.value !== "function" || !descriptor.configurable) return;

    defineWrappedMethod(target, key, descriptor, function wrappedRtcMethod(this: unknown, ...args: unknown[]) {
      const result = reflectApply(descriptor.value, this, args);
      const recordSuccessfulCall = () => {
        if (!hasPrototype(this, target)) return;
        record(api);
        if (key === "createDataChannel") rtcState.createDataChannelCalls += 1;
        if (key === "createOffer") rtcState.createOfferCalls += 1;
        if (key === "setLocalDescription") rtcState.setLocalDescriptionCalls += 1;
      };
      if (key === "createOffer" || key === "setLocalDescription") return settleAfterNative(result, recordSuccessfulCall);
      recordSuccessfulCall();
      return result;
    });
  };

  if (canvasElementPrototype) {
    wrapCanvasReadMethod(canvasElementPrototype, "toDataURL", "canvas.toDataURL", pageCanvasFamily, receiverCanvas);
    wrapCanvasReadMethod(canvasElementPrototype, "toBlob", "canvas.toBlob", pageCanvasFamily, receiverCanvas);
    wrapCanvasTransferControlToOffscreen(canvasElementPrototype);
  }

  const imageDataCoversAtLeast16By16 = (_args: unknown[], result: unknown) =>
    isAtLeast16By16(
      imageDataDimension(result, imageDataWidthGetter, "width"),
      imageDataDimension(result, imageDataHeightGetter, "height")
    );

  if (canvasContextPrototype) {
    wrapCanvasReadMethod(
      canvasContextPrototype,
      "getImageData",
      "canvas.getImageData",
      pageCanvasFamily,
      contextCanvas,
      imageDataCoversAtLeast16By16
    );
    wrapCanvasDrawImageMethod(canvasContextPrototype, pageCanvasFamily);
    wrapCanvasTextMethod(canvasContextPrototype, "fillText", pageCanvasFamily);
    wrapCanvasTextMethod(canvasContextPrototype, "strokeText", pageCanvasFamily);
    wrapCanvasMeasureTextMethod(canvasContextPrototype, pageCanvasFamily);
  }

  // An OffscreenCanvas exports through convertToBlob, a read recorded under
  // its own token (never as canvas.toBlob, which the page did not call), and
  // hands its bitmap on through transferToImageBitmap.
  if (offscreenCanvasPrototype) {
    wrapCanvasReadMethod(offscreenCanvasPrototype, "convertToBlob", "canvas.convertToBlob", offscreenCanvasFamily, receiverCanvas);
    wrapCanvasTransferToImageBitmap(offscreenCanvasPrototype);
  }

  // The offscreen 2D context runs the same wrappers into the same per-canvas
  // and document-wide state under the same tokens: each token names a
  // 2D-context method, and that method is identical on both contexts.
  if (offscreenContextPrototype) {
    wrapCanvasReadMethod(
      offscreenContextPrototype,
      "getImageData",
      "canvas.getImageData",
      offscreenCanvasFamily,
      contextCanvas,
      imageDataCoversAtLeast16By16
    );
    wrapCanvasDrawImageMethod(offscreenContextPrototype, offscreenCanvasFamily);
    wrapCanvasTextMethod(offscreenContextPrototype, "fillText", offscreenCanvasFamily);
    wrapCanvasTextMethod(offscreenContextPrototype, "strokeText", offscreenCanvasFamily);
    wrapCanvasMeasureTextMethod(offscreenContextPrototype, offscreenCanvasFamily);
  }
  wrapCreateImageBitmap();

  // Listener coverage attributes user-input listeners in a document; a
  // worker realm has no user input to listen to, so its addEventListener stays
  // native and no registration there captures a stack.
  if (!workerRealm && (typeof firstPartySiteKey !== "object" || firstPartySiteKey?.listeners !== false)) {
    wrapEventTargetAddEventListener();
  }

  if (webglPrototype) {
    wrapWebglGetParameter(webglPrototype, "getParameter", "webgl.getParameter");
    wrapWebglReadPixels(webglPrototype, "readPixels", "webgl.readPixels");
  }

  if (webgl2Prototype) {
    wrapWebglGetParameter(webgl2Prototype, "getParameter", "webgl2.getParameter");
    wrapWebglReadPixels(webgl2Prototype, "readPixels", "webgl2.readPixels");
  }

  type AudioContextConstructor = { prototype: object };
  type AudioObserverWindow = Window & {
    AudioContext?: AudioContextConstructor;
    BaseAudioContext?: AudioContextConstructor;
    OfflineAudioContext?: AudioContextConstructor;
  };
  const audioWindow = observerWindow as unknown as AudioObserverWindow;
  const audioContextConstructor = audioWindow.AudioContext;
  const baseAudioContextConstructor = audioWindow.BaseAudioContext;
  const offlineAudioContextConstructor = audioWindow.OfflineAudioContext;
  const audioContextPrototype = audioContextConstructor?.prototype;
  const offlineAudioContextPrototype = offlineAudioContextConstructor?.prototype;
  const chooseAudioApi = (offlineApi: string, onlineApi?: string) => (context: unknown) => {
    if (hasPrototype(context, offlineAudioContextPrototype)) return offlineApi;
    if (onlineApi && hasPrototype(context, audioContextPrototype)) return onlineApi;
    return null;
  };

  if (baseAudioContextConstructor) {
    wrapAudioMethod(
      baseAudioContextConstructor.prototype,
      "createAnalyser",
      chooseAudioApi("audio.OfflineAudioContext.createAnalyser", "audio.createAnalyser")
    );
    wrapAudioMethod(
      baseAudioContextConstructor.prototype,
      "createDynamicsCompressor",
      chooseAudioApi("audio.OfflineAudioContext.createDynamicsCompressor")
    );
    wrapAudioMethod(
      baseAudioContextConstructor.prototype,
      "createOscillator",
      chooseAudioApi("audio.OfflineAudioContext.createOscillator")
    );
  } else if (offlineAudioContextConstructor) {
    // Compatibility fallback for older engines without a public BaseAudioContext constructor.
    wrapAudioMethod(
      offlineAudioContextConstructor.prototype,
      "createAnalyser",
      "audio.OfflineAudioContext.createAnalyser"
    );
    wrapAudioMethod(
      offlineAudioContextConstructor.prototype,
      "createDynamicsCompressor",
      "audio.OfflineAudioContext.createDynamicsCompressor"
    );
    wrapAudioMethod(
      offlineAudioContextConstructor.prototype,
      "createOscillator",
      "audio.OfflineAudioContext.createOscillator"
    );
  }

  if (offlineAudioContextConstructor) {
    wrapAudioMethod(
      offlineAudioContextConstructor.prototype,
      "startRendering",
      "audio.OfflineAudioContext.startRendering"
    );
  }

  if (!baseAudioContextConstructor && audioContextConstructor) {
    wrapAudioMethod(audioContextConstructor.prototype, "createAnalyser", "audio.createAnalyser");
  }

  // One replacement for all names referring to the same constructor.
  // A proxy preserves the native name, static properties and subclassing.
  const constructors = new Map<Function, Function>();
  const observeConstructor = (key: string, created: (args: unknown[]) => void) => {
    const global = observerWindow as unknown as Record<string, unknown>;
    const original = global[key];
    if (typeof original !== "function") return;
    const installed = safeMapGet(constructors, original);
    if (installed) { global[key] = installed; return; }
    const wrapped: Function = new Proxy(original, {
      construct(target, args, newTarget) {
        const result = reflectConstruct(target, args, newTarget === wrapped ? target : newTarget);
        try { created(args); } catch { observerCoverageLost = true; }
        return result;
      }
    });
    safeMapSet(constructors, original, wrapped);
    const descriptor = objectGetOwnPropertyDescriptor(original.prototype, "constructor");
    if (descriptor?.value === original && descriptor.configurable) {
      objectDefineProperty(original.prototype, "constructor", { ...descriptor, value: wrapped });
    }
    global[key] = wrapped;
  };
  if (offlineAudioContextPrototype) {
    for (const [name, method] of [
      ["OscillatorNode", "createOscillator"], ["DynamicsCompressorNode", "createDynamicsCompressor"],
      ["AnalyserNode", "createAnalyser"]
    ]) {
      observeConstructor(name, args => {
        if (hasPrototype(args[0], offlineAudioContextPrototype)) {
          recordAudio(args[0], `audio.OfflineAudioContext.${method}`, method);
        } else if (name === "AnalyserNode" && hasPrototype(args[0], audioContextPrototype)) {
          record("audio.createAnalyser");
        }
      });
    }
  }

  const patchPeerConnection = (name: "RTCPeerConnection" | "webkitRTCPeerConnection") => {
    const OriginalPeerConnection = (observerWindow as unknown as Record<string, typeof RTCPeerConnection>)[name];
    if (!OriginalPeerConnection) return;
    const peerConnectionPrototype = OriginalPeerConnection.prototype;
    if (!safeSetHas(patchedRtcPrototypes, peerConnectionPrototype)) {
      safeSetAdd(patchedRtcPrototypes, peerConnectionPrototype);
      wrapRtcMethod(peerConnectionPrototype, "createDataChannel", "webrtc.RTCPeerConnection.createDataChannel");
      wrapRtcMethod(peerConnectionPrototype, "createOffer", "webrtc.RTCPeerConnection.createOffer");
      wrapRtcMethod(peerConnectionPrototype, "setLocalDescription", "webrtc.RTCPeerConnection.setLocalDescription");
    }
    observeConstructor(name, () => {
      record("webrtc.RTCPeerConnection");
      rtcState.constructorCalls += 1;
      notifyChanged();
    });
  };

  patchPeerConnection("RTCPeerConnection");
  patchPeerConnection("webkitRTCPeerConnection");

  if (!workerRealm) return undefined;
  // The worker install's testimony: it holds the sink, and its first closed
  // snapshot, empty, went out as sequence 1. The host also requires that
  // emission to have arrived before this answer did.
  if (!realmSink) return false;
  emitClosedToRealmHost();
  return realmEmissionSequence === 1;
}

/**
 * The page's fingerprint observations at one freeze: every frame's snapshot,
 * read now, and, when given, every worker realm's snapshot at the same freeze
 * (lib/worker-fingerprint-realm.ts), awaited after the frames are read. Both
 * kinds of snapshot go through the same normalization and the same merge.
 * Each realm contributes one cumulative snapshot and realms are disjoint (a
 * call runs in exactly one of them), so nothing is counted twice; heuristics
 * stay per realm, as they are per frame.
 */
export async function collectFingerprintObservationsWithCoverage(
  frames: FingerprintFrameLike[],
  workerRealms?: FingerprintWorkerRealmReadout | Promise<FingerprintWorkerRealmReadout>,
  onDetection?: (kind: FingerprintDetectionSummary["kind"], source: "frame" | "worker", index: number) => void
): Promise<FingerprintObservationCollection> {
  const merged = new Map<string, number>();
  const detections = new Map<FingerprintDetectionSummary["kind"], FingerprintDetectionSummary>();
  let readableFrames = 0;
  let listenerAttributionLostFrames = 0;
  let canvasEvidenceBoundedFrames = 0;
  let canvasFontEvidenceBoundedFrames = 0;
  let summaryWithheldFrames = 0;
  const mergeSnapshot = (normalized: NormalizedFingerprintSnapshot, source: "frame" | "worker", index: number) => {
    for (const [api, count] of Object.entries(normalized.events)) {
      merged.set(api, (merged.get(api) ?? 0) + count);
    }
    for (const detection of normalized.detections) {
      onDetection?.(detection.kind, source, index);
      mergeFingerprintDetection(detections, detection);
    }
  };

  const snapshots = await readFrameBatch(frames, frame => frame.evaluate(() => {
    type FingerprintWindow = Window & {
      __siteBehaviorLabFingerprintSnapshot?: () => unknown;
    };
    const fingerprintWindow = window as FingerprintWindow;
    return typeof fingerprintWindow.__siteBehaviorLabFingerprintSnapshot === "function"
      ? fingerprintWindow.__siteBehaviorLabFingerprintSnapshot()
      : null;
  }), 2_000);
  for (const [index, snapshot] of snapshots.entries()) {
    const normalized = normalizeFingerprintSnapshot(snapshot);
    if (!normalized) continue;
    readableFrames += 1;
    if (normalized.listenerAttributionLost) listenerAttributionLostFrames += 1;
    if (normalized.canvasEvidenceBounded) canvasEvidenceBoundedFrames += 1;
    if (normalized.canvasFontEvidenceBounded) canvasFontEvidenceBoundedFrames += 1;
    if (snapshotWithheldSummary(normalized)) summaryWithheldFrames += 1;
    mergeSnapshot(normalized, "frame", index);
  }

  let attemptedWorkerRealms = 0;
  let readableWorkerRealms = 0;
  let sharedWorkersEndedAtOnce = 0;
  if (workerRealms !== undefined) {
    const readout = await workerRealms;
    attemptedWorkerRealms = readout.readableSnapshots.length + readout.unreadRealms;
    // Passed through as counted: not a realm, so it moves neither term above.
    sharedWorkersEndedAtOnce = readout.sharedWorkersEndedAtOnce;
    for (const [index, snapshot] of readout.readableSnapshots.entries()) {
      const normalized = normalizeFingerprintSnapshot(snapshot);
      // A worker realm registers no listeners through the observer, so a
      // snapshot flagging bounded listener attribution is not one it produces.
      // A worker realm whose canvas or font-measurement evidence overflowed a
      // bound stays unread, as its null snapshot made it before
      // fingerprint-observer@7: worker evidence has no per-summary loss of
      // its own, and the realm's unread count already discloses it.
      if (!normalized || snapshotWithheldSummary(normalized)) continue;
      readableWorkerRealms += 1;
      mergeSnapshot(normalized, "worker", index);
    }
    // A realm read in full whose document could be shown neither current nor
    // replaced cannot have its evidence credited to the visit, so it is
    // unread. A whole snapshot that records nothing is the exception:
    // whichever document the realm belonged to, it contributed nothing to it,
    // and nothing of it is unread. Such a realm is neither attempted nor
    // read, as a replaced document's is not, so it cannot make a visit that
    // read no frame look read. A snapshot that does not normalize stays
    // unread.
    for (const snapshot of readout.unscopedSnapshots) {
      const normalized = normalizeFingerprintSnapshot(snapshot);
      if (normalized && snapshotRecordsNothing(normalized)) continue;
      attemptedWorkerRealms += 1;
    }
  }

  return {
    observations: {
      events: Array.from(merged.entries())
        .map(([api, count]) => ({ api, count }))
        .sort((a, b) => b.count - a.count || a.api.localeCompare(b.api)),
      detections: Array.from(detections.values()).sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind))
    },
    attemptedFrames: frames.length,
    readableFrames,
    listenerAttributionLostFrames,
    canvasEvidenceBoundedFrames,
    canvasFontEvidenceBoundedFrames,
    summaryWithheldFrames,
    attemptedWorkerRealms,
    readableWorkerRealms,
    sharedWorkersEndedAtOnce
  };
}

type NormalizedFingerprintSnapshot = {
  detections: FingerprintDetectionSummary[];
  events: Record<string, number>;
  listenerAttributionLost: boolean;
  canvasEvidenceBounded: boolean;
  canvasFontEvidenceBounded: boolean;
};

function snapshotWithheldSummary(snapshot: NormalizedFingerprintSnapshot): boolean {
  return snapshot.listenerAttributionLost || snapshot.canvasEvidenceBounded || snapshot.canvasFontEvidenceBounded;
}

/** No call recorded, no detection, no summary withheld: a realm that observed nothing. */
function snapshotRecordsNothing(snapshot: NormalizedFingerprintSnapshot): boolean {
  return (
    snapshot.detections.length === 0 && Object.keys(snapshot.events).length === 0 && !snapshotWithheldSummary(snapshot)
  );
}

// Each flag names the detection kinds its frame withheld.
const WITHHELD_DETECTION_KINDS = {
  listenerAttributionLost: ["session-recording", "input-monitoring"],
  canvasEvidenceBounded: ["canvas-fingerprinting"],
  canvasFontEvidenceBounded: ["canvas-font-fingerprinting"]
} as const satisfies Record<string, readonly FingerprintDetectionSummary["kind"][]>;

function normalizeFingerprintSnapshot(snapshot: unknown): NormalizedFingerprintSnapshot | null {
  if (typeof snapshot !== "string") return null;
  let candidate: unknown;
  try {
    candidate = JSON.parse(snapshot);
  } catch {
    return null;
  }
  if (!isRecord(candidate)) return null;
  if (!isRecord(candidate.events) || !Array.isArray(candidate.detections)) return null;
  const events = numericRecord(candidate.events);
  if (!events) return null;
  // The observer writes each flag only as `true`. Any other value, or a
  // flagged frame that still carries a summary its flag withheld, is not a
  // snapshot the observer produces and reads as an unreadable frame.
  const flags = { listenerAttributionLost: false, canvasEvidenceBounded: false, canvasFontEvidenceBounded: false };
  const withheldKinds = new Set<FingerprintDetectionSummary["kind"]>();
  for (const flag of Object.keys(WITHHELD_DETECTION_KINDS) as (keyof typeof WITHHELD_DETECTION_KINDS)[]) {
    if (!(flag in candidate)) continue;
    if (candidate[flag] !== true) return null;
    flags[flag] = true;
    for (const kind of WITHHELD_DETECTION_KINDS[flag]) withheldKinds.add(kind);
  }
  const detections: FingerprintDetectionSummary[] = [];
  for (const detection of candidate.detections) {
    if (!isFingerprintDetectionSummary(detection)) return null;
    if (withheldKinds.has(detection.kind)) return null;
    detections.push(detection);
  }
  return {
    detections,
    events,
    ...flags
  };
}

function numericRecord(value: Record<string, unknown>): Record<string, number> | null {
  const result: Record<string, number> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item !== "number" || !Number.isSafeInteger(item) || item <= 0) return null;
    result[key] = item;
  }
  return result;
}

// Fingerprint-detection validation lives in ./fingerprint-detection-guard (shared
// with report-validation) so the in-page snapshot and uploaded reports validate
// detections identically. The shared module uses the stricter finite-number and
// http(s)-origin checks; the in-page observer only ever emits finite counts and
// http(s) script origins, so genuine detections still pass.

/** Disjoint document counters add. With a possible surviving frame or
 * worker, count each API at least as often as the larger snapshot. */
export function joinDocumentObservations(
  first: FingerprintObservations, last: FingerprintObservations, disjoint: boolean
): FingerprintObservations {
  const events = new Map<string, number>();
  const detections = new Map<FingerprintDetectionSummary["kind"], FingerprintDetectionSummary>();
  for (const read of [first, last]) {
    for (const e of read.events) {
      const earlier = events.get(e.api) ?? 0;
      events.set(e.api, disjoint ? earlier + e.count : Math.max(earlier, e.count));
    }
    for (const d of read.detections) {
      if (disjoint) mergeFingerprintDetection(detections, d);
      else if ((detections.get(d.kind)?.count ?? -1) < d.count) detections.set(d.kind, cloneFingerprintDetection(d));
    }
  }
  return {
    events: Array.from(events, ([api, count]) => ({ api, count })).sort((a,b) => b.count - a.count || a.api.localeCompare(b.api)),
    detections: [...detections.values()].sort((a,b) => b.count - a.count || a.kind.localeCompare(b.kind))
  };
}

function mergeFingerprintDetection(
  detections: Map<FingerprintDetectionSummary["kind"], FingerprintDetectionSummary>,
  detection: FingerprintDetectionSummary
) {
  const existing = detections.get(detection.kind);
  if (!existing) {
    detections.set(detection.kind, cloneFingerprintDetection(detection));
    return;
  }

  if (existing.kind === "canvas-fingerprinting" && detection.kind === "canvas-fingerprinting") {
    detections.set(detection.kind, {
      ...existing,
      count: existing.count + detection.count,
      evidence: {
        readApis: Array.from(new Set([...existing.evidence.readApis, ...detection.evidence.readApis])).sort(),
        maxCanvasWidth: Math.max(existing.evidence.maxCanvasWidth, detection.evidence.maxCanvasWidth),
        maxCanvasHeight: Math.max(existing.evidence.maxCanvasHeight, detection.evidence.maxCanvasHeight),
        maxDistinctTextCharacters: Math.max(
          existing.evidence.maxDistinctTextCharacters,
          detection.evidence.maxDistinctTextCharacters
        ),
        maxTextWriteCalls: Math.max(existing.evidence.maxTextWriteCalls, detection.evidence.maxTextWriteCalls)
      }
    });
    return;
  }

  if (existing.kind === "canvas-font-fingerprinting" && detection.kind === "canvas-font-fingerprinting") {
    detections.set(detection.kind, {
      ...existing,
      count: existing.count + detection.count,
      evidence: {
        measureTextCalls: existing.evidence.measureTextCalls + detection.evidence.measureTextCalls,
        maxDistinctFonts: Math.max(existing.evidence.maxDistinctFonts, detection.evidence.maxDistinctFonts),
        maxDistinctTextSamples: Math.max(existing.evidence.maxDistinctTextSamples, detection.evidence.maxDistinctTextSamples),
        maxTextLength: Math.max(existing.evidence.maxTextLength, detection.evidence.maxTextLength)
      }
    });
    return;
  }

  if (existing.kind === "webgl-fingerprinting" && detection.kind === "webgl-fingerprinting") {
    detections.set(detection.kind, {
      ...existing,
      count: existing.count + detection.count,
      evidence: {
        readApis: Array.from(new Set([...existing.evidence.readApis, ...detection.evidence.readApis])).sort(),
        parameters: Array.from(new Set([...existing.evidence.parameters, ...detection.evidence.parameters])).sort(),
        getParameterCalls: existing.evidence.getParameterCalls + detection.evidence.getParameterCalls,
        readPixelsCalls: existing.evidence.readPixelsCalls + detection.evidence.readPixelsCalls
      }
    });
    return;
  }

  if (existing.kind === "audio-fingerprinting" && detection.kind === "audio-fingerprinting") {
    detections.set(detection.kind, {
      ...existing,
      count: existing.count + detection.count,
      evidence: {
        apis: Array.from(new Set([...existing.evidence.apis, ...detection.evidence.apis])).sort(),
        offlineRenderCalls: existing.evidence.offlineRenderCalls + detection.evidence.offlineRenderCalls,
        oscillatorCalls: existing.evidence.oscillatorCalls + detection.evidence.oscillatorCalls,
        compressorCalls: existing.evidence.compressorCalls + detection.evidence.compressorCalls,
        analyserCalls: existing.evidence.analyserCalls + detection.evidence.analyserCalls
      }
    });
    return;
  }

  if (existing.kind === "webrtc-fingerprinting" && detection.kind === "webrtc-fingerprinting") {
    detections.set(detection.kind, {
      ...existing,
      count: existing.count + detection.count,
      evidence: {
        constructorCalls: existing.evidence.constructorCalls + detection.evidence.constructorCalls,
        createDataChannelCalls: existing.evidence.createDataChannelCalls + detection.evidence.createDataChannelCalls,
        createOfferCalls: existing.evidence.createOfferCalls + detection.evidence.createOfferCalls,
        setLocalDescriptionCalls: existing.evidence.setLocalDescriptionCalls + detection.evidence.setLocalDescriptionCalls
      }
    });
    return;
  }

  if (
    (existing.kind === "session-recording" || existing.kind === "input-monitoring") &&
    (detection.kind === "session-recording" || detection.kind === "input-monitoring")
  ) {
    detections.set(detection.kind, {
      ...existing,
      count: existing.count + detection.count,
      evidence: {
        eventTypes: Array.from(new Set([...existing.evidence.eventTypes, ...detection.evidence.eventTypes])).sort(),
        listenerTargets: Array.from(new Set([...existing.evidence.listenerTargets, ...detection.evidence.listenerTargets])).sort(),
        thirdPartyOrigins: Array.from(new Set([...existing.evidence.thirdPartyOrigins, ...detection.evidence.thirdPartyOrigins])).sort(),
        totalListenerCalls: existing.evidence.totalListenerCalls + detection.evidence.totalListenerCalls
      }
    });
  }
}

function cloneFingerprintDetection(detection: FingerprintDetectionSummary): FingerprintDetectionSummary {
  if (detection.kind === "canvas-fingerprinting") {
    return {
      ...detection,
      evidence: {
        ...detection.evidence,
        readApis: [...detection.evidence.readApis].sort()
      }
    };
  }

  if (detection.kind === "canvas-font-fingerprinting") {
    return {
      ...detection,
      evidence: {
        ...detection.evidence
      }
    };
  }

  if (detection.kind === "webgl-fingerprinting") {
    return {
      ...detection,
      evidence: {
        ...detection.evidence,
        parameters: [...detection.evidence.parameters].sort(),
        readApis: [...detection.evidence.readApis].sort()
      }
    };
  }

  if (detection.kind === "audio-fingerprinting") {
    return {
      ...detection,
      evidence: {
        ...detection.evidence,
        apis: [...detection.evidence.apis].sort()
      }
    };
  }

  if (detection.kind === "webrtc-fingerprinting") {
    return {
      ...detection,
      evidence: {
        ...detection.evidence
      }
    };
  }

  // The in-page observer never emits keystroke-exfiltration (it is network-side,
  // built in the scanner), but the union now includes it, so clone it verbatim
  // to keep the listener-coverage fallback narrowed.
  if (detection.kind === "keystroke-exfiltration") {
    return { ...detection, evidence: { ...detection.evidence } };
  }

  return {
    ...detection,
    evidence: {
      ...detection.evidence,
      eventTypes: [...detection.evidence.eventTypes].sort(),
      listenerTargets: [...detection.evidence.listenerTargets].sort(),
      thirdPartyOrigins: [...detection.evidence.thirdPartyOrigins].sort()
    }
  };
}

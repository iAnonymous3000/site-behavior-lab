import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import { collectFingerprintObservationsWithCoverage, fingerprintObserverInitScript } from "./fingerprint-observer";
import { makeSyntheticReportV3 } from "./v3-test-fixtures";
import { evaluateFailOnRulesV3 } from "./v3/cli/formatters";
import { reportToSarifV3 } from "./v3/cli/sarif";
import {
  analyzeFingerprintTelemetryV3, buildFingerprintInitScriptV3, FINGERPRINT_V3_GLOBAL_KEY,
  mergeReferenceFingerprintDetectionsV3, type RawFingerprintSnapshotV3
} from "./v3/probes/fingerprint-probe";
import { resolveFingerprintingProbeCoverageV3 } from "./v3/scanner/probe-coverage";
import { buildArmSummaryV3, buildReportHighlightsV3 } from "./v3/scanner/summary";
import type { FingerprintSignalKindV3 } from "./v3/schema";

test("unrelated browser calls leave room for late evidence and genuine overflow still limits coverage", async t => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route("**/*", route => route.fulfill({ contentType: "text/html", body: "<main>Fixture</main>" }));
  await page.addInitScript(fingerprintObserverInitScript, "fixture.example");
  await page.goto("https://fixture.example/");
  // Supply a predictable API on machines without a GPU. Keep the native
  // MutationObserver, cookie setter, WebRTC and WebGL implementations.
  await page.evaluate(() => {
    class FakeGPU { requestAdapter() { return Promise.resolve(null); } }
    Object.defineProperty(navigator, "gpu", { value: new FakeGPU() });
  });
  await page.evaluate(buildFingerprintInitScriptV3());
  const read = () => page.evaluate(key => Reflect.get(window, key) as RawFingerprintSnapshotV3, FINGERPRINT_V3_GLOBAL_KEY);
  const webgl = await page.evaluate(async () => {
    const observer = new MutationObserver(() => {});
    const options = { subtree: true, characterData: true, attributes: true };
    const target = document.querySelector("main")!;
    const gl = document.createElement("canvas").getContext("webgl");
    for (let i = 0; i < 1_200; i++) {
      observer.observe(target, options);
      observer.observe(document.body, { childList: true, subtree: true });
      gl?.getParameter(gl.MAX_TEXTURE_SIZE);
    }
    const debug = gl?.getExtension("WEBGL_debug_renderer_info");
    if (gl && debug) {
      gl.getParameter(debug.UNMASKED_RENDERER_WEBGL);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    }
    const peer = new RTCPeerConnection({ iceServers: [] });
    peer.createDataChannel("fixture");
    peer.close();
    observer.observe(document, options);
    await Reflect.get(navigator, "gpu").requestAdapter();
    document.cookie = "observed=1";
    return Boolean(debug);
  });
  const snapshot = await read();
  assert.equal(snapshot.droppedEvents, 0);
  assert.deepEqual(snapshot.events.map(e => e.api), [
    "mutationObserver.observe", "webgpu.requestAdapter", "document.cookie.write"
  ]);
  const kinds = analyzeFingerprintTelemetryV3(snapshot.events).map(fp => fp.kind);
  assert.ok(kinds.includes("mutation-observer-replay"));
  assert.ok(kinds.includes("webgpu"));
  const reference = await collectFingerprintObservationsWithCoverage(page.frames());
  const merged = mergeReferenceFingerprintDetectionsV3(reference.observations.detections, snapshot.events);
  assert.ok(merged.some(fp => fp.kind === "webrtc"));
  if (webgl) assert.ok(merged.some(fp => fp.kind === "webgl"));

  await page.evaluate(() => {
    const observer = new MutationObserver(() => {});
    for (let i = 0; i < 600; i++) {
      observer.observe(document, { subtree: true, attributes: true, characterData: true });
    }
  });
  const full = await read();
  assert.equal(full.events.length, 600);
  assert.equal(full.droppedEvents, 3);
  assert.deepEqual(resolveFingerprintingProbeCoverageV3({
    observerReadReturned: true, unreadWorkerRealms: 0, unobservedServiceWorkers: 0, unreadableFrames: 0,
    canvasWithheldFrames: 0, workerChannelUnavailable: false, deadlineExceeded: false,
    droppedFingerprintEvents: full.droppedEvents
  }), { status: "partial", reason: "event-cap-reached", omittedCount: 3 });
});

test("summary, highlights, SARIF and the strict gate agree on every fingerprint kind", () => {
  const expectations: Record<FingerprintSignalKindV3, "warning" | "note" | undefined> = {
    canvas: "warning", "canvas-font": "warning", audio: "warning", webgl: "warning", webgpu: "warning",
    "dom-font-enumeration": "warning", "mutation-observer-replay": "warning",
    webrtc: "warning", "screen-hardware": "warning", "client-hints-high-entropy": "note",
    "document-cookie-writes": undefined
  };
  for (const kind of Object.keys(expectations) as FingerprintSignalKindV3[]) {
    for (const count of kind === "webgpu" ? [1, 2] : [1]) {
      const level = kind === "webgpu" && count === 1 ? "note" : expectations[kind];
      const report = makeSyntheticReportV3();
      const arm = report.leadArm;
      arm.fingerprinting = [{ kind, count, apis: [kind], realms: ["main"], scriptDomains: [], evidence: {} }];
      arm.summary = buildArmSummaryV3(arm);
      const elevated = level === "warning";
      assert.equal(arm.summary.fingerprintKindsCount, Number(elevated), kind);
      assert.equal(buildReportHighlightsV3(arm).some(h => h.id === "fingerprinting-and-replay"), elevated, kind);
      assert.equal(evaluateFailOnRulesV3(report, null, ["fingerprinting"]).length, Number(elevated), kind);
      const item = reportToSarifV3(report).runs[0].results.find(r => r.ruleId === "SBL-FINGERPRINTING");
      assert.equal(item?.level, level, kind);
    }
  }
});

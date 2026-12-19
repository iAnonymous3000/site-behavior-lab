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

test("busy canvas and font APIs cannot displace every observation of a different API", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const busy of ["measureText", "fillText", "strokeText", "fonts.check", "offscreen", "cookie"]) {
    await t.test(busy, async t => {
      const page = await browser.newPage();
      t.after(() => page.close());
      await page.route("**/*", route => route.fulfill({ contentType: "text/html", body: "<main>Chart</main>" }));
      await page.goto("https://chart.example/");
      await page.evaluate(() => {
        class FakeGPU { requestAdapter() { return Promise.resolve(null); } }
        Object.defineProperty(navigator, "gpu", { value: new FakeGPU() });
      });
      await page.evaluate(buildFingerprintInitScriptV3());
      const read = () => page.evaluate(key => Reflect.get(window, key) as RawFingerprintSnapshotV3, FINGERPRINT_V3_GLOBAL_KEY);
      await page.evaluate(kind => {
        const ctx = document.createElement("canvas").getContext("2d")!;
        const off = new OffscreenCanvas(32, 32).getContext("2d")!;
        for (let i = 0; i < 600; i++) {
          if (kind === "measureText") ctx.measureText("label");
          else if (kind === "fillText") ctx.fillText("label", 0, 0);
          else if (kind === "strokeText") ctx.strokeText("label", 0, 0);
          else if (kind === "fonts.check") document.fonts.check("12px Arial");
          else if (kind === "offscreen") off.measureText("label");
          else document.cookie = "chart=1";
        }
      }, busy);
      const boundary = await read();
      assert.equal(boundary.events.length, 600);
      assert.equal(boundary.droppedEvents, 0);
      const firstApi = boundary.events[0].api;
      assert.ok(boundary.events.every(event => event.api === firstApi));
      await page.evaluate(async () => {
        const observer = new MutationObserver(() => {});
        observer.observe(document, { subtree: true, attributes: true, characterData: true });
        await Reflect.get(navigator, "gpu").requestAdapter();
        await Reflect.get(navigator, "gpu").requestAdapter();
        await Reflect.get(navigator, "userAgentData").getHighEntropyValues(["architecture"]);
        document.cookie = "after=1";
        document.createElement("canvas").toDataURL();
      });
      const result = await read();
      assert.equal(result.events.length, 600);
      assert.equal(result.droppedEvents, 6);
      const counts = new Map<string, number>();
      for (const event of result.events) counts.set(event.api, (counts.get(event.api) ?? 0) + 1);
      assert.equal(counts.get(firstApi), busy === "cookie" ? 595 : 594);
      assert.equal(counts.get("canvas.toDataURL"), 1);
      const findings = analyzeFingerprintTelemetryV3(result.events);
      assert.deepEqual(findings.map(f => [f.kind, f.count]), [
        ["webgpu", 2], ["client-hints-high-entropy", 1], ["mutation-observer-replay", 1],
        ["document-cookie-writes", busy === "cookie" ? 595 : 1]
      ]);
    });
  }
});

test("several overflowing APIs share the same cap while retaining their earliest evidence", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.addInitScript({ content: buildFingerprintInitScriptV3() });
  await page.route("**/*", route => route.fulfill({
    contentType: "text/html",
    body: `<script>
      const ctx = document.createElement("canvas").getContext("2d");
      for (let i = 0; i < 800; i++) ctx.measureText("a".repeat(i + 1));
      for (let i = 0; i < 700; i++) document.fonts.check("12px Face" + i);
      for (let i = 0; i < 900; i++) ctx.fillText("chart", 0, 0);
      for (let i = 0; i < 500; i++) ctx.measureText("later");
    </script>`
  }));
  await page.goto("https://chart.example/");
  const result = await page.evaluate(key => Reflect.get(window, key) as RawFingerprintSnapshotV3, FINGERPRINT_V3_GLOBAL_KEY);
  assert.equal(result.events.length, 600);
  assert.equal(result.droppedEvents, 2_300);
  assert.deepEqual(result.events.map(e => e.api), [
    ...Array(200).fill("canvas2d.measureText"), ...Array(200).fill("fonts.check"), ...Array(200).fill("canvas2d.fillText")
  ]);
  assert.equal(result.events[199].detail?.len, 200);
  const [fonts] = analyzeFingerprintTelemetryV3(result.events);
  assert.equal(fonts.kind, "dom-font-enumeration");
  assert.deepEqual(fonts.scriptDomains, ["chart.example"]);
  assert.deepEqual(fonts.evidence, { checkCalls: 200, distinctFonts: 200 });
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

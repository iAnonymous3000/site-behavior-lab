import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import { collectFingerprintObservationsWithCoverage, fingerprintObserverInitScript } from "./fingerprint-observer";
import { makeSyntheticReportV3 } from "./v3-test-fixtures";
import { evaluateFailOnRulesV3 } from "./v3/cli/formatters";
import { reportToSarifV3 } from "./v3/cli/sarif";
import {
  analyzeFingerprintTelemetryV3, buildFingerprintInitScriptV3, FINGERPRINT_V3_GLOBAL_KEY,
  fingerprintEvidenceV3, hasUnassignedFontChecksV3, mergeReferenceFingerprintDetectionsV3, type RawFingerprintEventV3, type RawFingerprintSnapshotV3
} from "./v3/probes/fingerprint-probe";
import { CdpWorkersV3 } from "./v3/scanner/cdp-workers";
import { resolveFingerprintingProbeCoverageV3 } from "./v3/scanner/probe-coverage";
import { buildArmSummaryV3, buildReportHighlightsV3 } from "./v3/scanner/summary";
import type { FingerprintSignalKindV3 } from "./v3/schema";
import { armCountDisplayV3 } from "./v3/count-format";
import { qualifyRecordedVisitV3 } from "./v3/page-subject";
import { watchFrameLoss } from "./frame-reads";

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
      gl.readPixels(0, 0, 16, 16, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(1024));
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

test("a full log cannot erase a script's ten distinct primary families or merge callers", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.addInitScript({ content: buildFingerprintInitScriptV3() });
  const scripts = new Map<string, string>();
  await page.route("**/*", route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/") return route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><link rel="icon" href="data:,">' +
        [...scripts.keys()].map(src => `<script src="${src}"></script>`).join("")
    });
    return route.fulfill({ contentType: "text/javascript", body: scripts.get(path) ?? "" });
  });
  const repeat = (n: number) => `for(let i=0;i<${n};i++) document.fonts.check("12px Inter");`;
  const families = (start: number, count: number) =>
    `for(let i=${start};i<${start + count};i++) document.fonts.check("12px Candidate"+i);`;
  const chart = (n: number) =>
    `const ctx=document.createElement("canvas").getContext("2d"); for(let i=0;i<${n};i++) ctx.measureText("label");`;
  const cases = [
    { name: "last qualifying check displaced", a: repeat(590), b: families(0, 10), c: chart(1), total: 601, count: 10 },
    { name: "all qualifying checks displaced", a: repeat(300), b: families(0, 10), c: chart(300), total: 610, count: 10 },
    { name: "one API already full", a: repeat(600), b: families(0, 20), c: "", total: 620, count: 10 },
    { name: "partial overlap", a: repeat(591), b: families(0, 10), c: "", total: 601, count: 10 },
    { name: "exact threshold with no loss", a: repeat(590), b: families(0, 10), c: "", total: 600, count: 10 },
    { name: "same CDN, two scripts", a: repeat(600), b: families(0, 5), c: families(5, 5), total: 610, count: 0 },
    { name: "styling and fallback changes", a: repeat(600), b: families(0, 9),
      c: 'for(let i=0;i<20;i++) document.fonts.check((12+i)+"px Inter, Fallback"+i);', total: 629, count: 0 },
    { name: "multiple scripts count separately", a: repeat(600), b: families(0, 10),
      c: families(0, 10), total: 620, count: 20 },
    { name: "one family with varying sizes", a: repeat(600),
      b: 'for(let i=0;i<20;i++) document.fonts.check((12+i)+"px Inter, Fallback"+i);', c: "", total: 620, count: 0 },
    { name: "last extra stack read", a: repeat(6590), b: families(0, 10), c: "", total: 6600, count: 10 },
    { name: "extra stack reads exhausted", a: repeat(6591), b: families(0, 10), c: "", total: 6601, count: 0 },
    { name: "below threshold", a: "", b: families(0, 9), c: "", total: 9, count: 0 }
  ];
  for (const { name, a, b, c, total, count } of cases) {
    scripts.set("/layout.js", a);
    scripts.set("/probe.js", b);
    scripts.set("/next.js", c);
    await page.goto("https://fixture.example/");
    const snapshot = await page.evaluate(key => Reflect.get(window, key) as RawFingerprintSnapshotV3, FINGERPRINT_V3_GLOBAL_KEY);
    assert.equal(snapshot.events.length, Math.min(600, total), name);
    assert.equal(snapshot.droppedEvents, Math.max(0, total - 600), name);
    assert.doesNotMatch(JSON.stringify(snapshot), /\.js|https?:/);
    const report = makeSyntheticReportV3();
    const arm = report.leadArm;
    arm.fingerprinting = analyzeFingerprintTelemetryV3(fingerprintEvidenceV3(snapshot));
    const fonts = arm.fingerprinting.find(f => f.kind === "dom-font-enumeration");
    assert.equal(fonts?.count ?? 0, count, name);
    if (count) {
      assert.deepEqual(fonts?.scriptDomains, ["fixture.example"]);
      assert.deepEqual(fonts?.evidence, { checkCalls: count, distinctFonts: 10 }, name);
    }
    arm.probes.fingerprinting = resolveFingerprintingProbeCoverageV3({
      observerReadReturned: true, unreadWorkerRealms: 0, unobservedServiceWorkers: 0, unreadableFrames: 0,
      canvasWithheldFrames: 0, workerChannelUnavailable: false, deadlineExceeded: false,
      droppedFingerprintEvents: snapshot.droppedEvents
    });
    arm.summary = buildArmSummaryV3(arm);
    assert.equal(arm.probes.fingerprinting.status, total > 600 ? "partial" : "complete", name);
    assert.equal(evaluateFailOnRulesV3(report, null, ["fingerprinting"])[0]?.kind,
      count ? "policy-violation" : total > 600 ? "insufficient-evidence" : undefined, name);
  }
});

test("the worker collector carries displaced calls without combining separate workers", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const script = buildFingerprintInitScriptV3("dedicated-worker");
  await page.route("**/*", route => route.request().url().endsWith("/plot.js")
    ? route.fulfill({ contentType: "text/javascript", body: `${script}
        const chart = new OffscreenCanvas(20, 20).getContext("2d");
        for(let i=0;i<600;i++)chart.measureText("axis");
        for(let i=0;i<600;i++)self.fonts.check("12px Family0");
        self.onmessage = ({data}) => {
          for(let i=data;i<data+5;i++)self.fonts.check("12px Family"+i);
          self.postMessage("done");
        }` })
    : route.fulfill({ contentType: "text/html", body: "<main>Charts</main>" }));
  await page.goto("https://fixture.example/");
  const send = (index: number, start: number) => page.evaluate(({ index, start }) => {
    const plots: Worker[] = Reflect.get(window, "plots") ?? [];
    Reflect.set(window, "plots", plots);
    const plot = plots[index] ??= new Worker("/plot.js");
    return new Promise<void>((resolve, reject) => {
      plot.onmessage = () => resolve();
      plot.onerror = () => reject(new Error("worker failed"));
      plot.postMessage(start);
    });
  }, { index, start });
  await send(0, 0);
  await send(1, 5);
  const workers = new CdpWorkersV3(page, page.context(), new AbortController().signal);
  const read = async (expectedDrops: number) => {
    const events: RawFingerprintEventV3[] = [];
    assert.equal(await workers.collectTelemetry(events), expectedDrops);
    return analyzeFingerprintTelemetryV3(events).find(f => f.kind === "dom-font-enumeration");
  };
  assert.equal(await read(1210), undefined);
  await send(0, 5);
  const match = await read(1215);
  assert.deepEqual(match?.realms, ["dedicated-worker"]);
  // 300 retained checks of Family0 plus the nine other primary families.
  assert.deepEqual(match?.evidence, { checkCalls: 309, distinctFonts: 10 });
});

test("the font reserve is bounded across callers and snapshots never share mutable data", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.addInitScript({ content: buildFingerprintInitScriptV3() });
  await page.route("**/*", route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/") return route.fulfill({
      contentType: "text/html",
      body: '<script>for(let i=0;i<600;i++)document.cookie="test=1"</script>' +
        Array.from({ length: 61 }, (_, i) => `<script src="/${i}.js"></script>`).join("")
    });
    return route.fulfill({
      contentType: "text/javascript",
      body: `for(let i=0;i<10;i++)document.fonts.check("12px Family${Number.parseInt(path.slice(1))}_"+i);`
    });
  });
  await page.goto("https://fixture.example/");
  const snapshot = await page.evaluate(key => {
    const first = Reflect.get(window, key) as RawFingerprintSnapshotV3;
    first.thresholdEvidence![0].detail!.font = "changed";
    first.thresholdEvidence!.pop();
    return Reflect.get(window, key) as RawFingerprintSnapshotV3;
  }, FINGERPRINT_V3_GLOBAL_KEY);
  assert.equal(snapshot.events.length, 600);
  assert.equal(snapshot.droppedEvents, 610);
  assert.equal(snapshot.thresholdEvidence?.length, 300);
  assert.doesNotMatch(JSON.stringify(snapshot), /changed|Family60_|\.js/);
  const found = analyzeFingerprintTelemetryV3(fingerprintEvidenceV3(snapshot));
  assert.deepEqual(found.find(f => f.kind === "dom-font-enumeration")?.evidence,
    { checkCalls: 600, distinctFonts: 600 });
});

test("only calls requesting a recognized high-entropy hint contribute callers, realms and names", () => {
  function request(scriptDomain: string | null, hints: string, realm: RawFingerprintEventV3["realm"]): RawFingerprintEventV3 {
    return { api: "clientHints.getHighEntropyValues", realm, scriptDomain, detail: { hints } };
  }
  const unrelated = [
    request("layout.example", "platform,mobile", "main"),
    request("other.example", "unknown", "dedicated-worker"),
    request("malformed.example", " model ,MODEL", "main"),
    request("empty.example", "", "iframe")
  ];
  assert.deepEqual(analyzeFingerprintTelemetryV3(unrelated), []);
  const calls = [
    ...unrelated,
    request("device.example", "brands,model,model,private", "iframe"),
    request(null, "architecture,model", "iframe")
  ];
  for (const events of [calls, [...calls].reverse()]) {
    assert.deepEqual(analyzeFingerprintTelemetryV3(events), [{
      kind: "client-hints-high-entropy", count: 2,
      realms: ["iframe"], scriptDomains: ["device.example"], apis: ["clientHints.getHighEntropyValues"],
      evidence: { calls: 2, requestedHints: ["architecture", "brands", "model"] }
    }]);
  }
});

test("a script requesting no recognized high-entropy hints stays out of the finding even when it fills the log", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: "block", offline: true });
  await page.addInitScript({ content: buildFingerprintInitScriptV3() });
  await page.route("**/*", route => {
    const { hostname, pathname } = new URL(route.request().url());
    if (hostname === "layout.example") {
      const n = pathname === "/busy.js" ? 600 : 1;
      return route.fulfill({ contentType: "text/javascript", body:
        `for (let i = 0; i < ${n}; i++) navigator.userAgentData.getHighEntropyValues(["platform", " model "]);` });
    }
    if (hostname === "device.example") {
      return route.fulfill({ contentType: "text/javascript", body:
        'navigator.userAgentData.getHighEntropyValues(["model", "model", "architecture"]);' });
    }
    return route.fulfill({ contentType: "text/html", body:
      `<script src="https://layout.example${pathname}"></script><script src="https://device.example/app.js"></script>` });
  });
  for (const file of ["small.js", "busy.js"]) {
    await page.goto(`https://fixture.example/${file}`);
    const snapshot = await page.evaluate(key => Reflect.get(window, key) as RawFingerprintSnapshotV3, FINGERPRINT_V3_GLOBAL_KEY);
    assert.equal(snapshot.droppedEvents, file === "busy.js" ? 1 : 0);
    assert.equal(snapshot.events[0].scriptDomain, "layout.example");
    const report = makeSyntheticReportV3();
    const arm = report.leadArm;
    arm.fingerprinting = analyzeFingerprintTelemetryV3(fingerprintEvidenceV3(snapshot));
    if (snapshot.droppedEvents) arm.probes.fingerprinting = { status: "partial", reason: "event-cap-reached", omittedCount: 1 };
    arm.summary = buildArmSummaryV3(arm);
    const [finding] = arm.fingerprinting;
    assert.equal(finding.count, 1);
    assert.deepEqual(finding.evidence, { calls: 1, requestedHints: ["architecture", "model"] });
    assert.deepEqual(finding.scriptDomains, ["device.example"]);
    assert.equal(arm.summary.fingerprintKindsCount, 0);
    const [failure] = evaluateFailOnRulesV3(report, null, ["fingerprinting"]);
    assert.equal(failure?.kind, snapshot.droppedEvents ? "insufficient-evidence" : undefined);
    const row = reportToSarifV3(report).runs[0].results.find(r => r.ruleId === "SBL-FINGERPRINTING");
    assert.ok(row);
    assert.equal(row.level, "note");
    assert.deepEqual(row.properties?.scriptDomains, ["device.example"]);
    assert.match(row.message.text, /1 call requesting high-entropy hints/);
    assert.doesNotMatch(row.message.text, /layout\.example/);
    assert.equal(row.message.text.includes("may be incomplete"), !!snapshot.droppedEvents);
  }
});

test("repeated low-entropy names cannot crowd out a later hint in the same request", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route("**/*", route => route.fulfill({ contentType: "text/html", body: "<main>Test</main>" }));
  await page.goto("https://fixture.example/");
  await page.evaluate(buildFingerprintInitScriptV3());
  const high = [
    "architecture", "bitness", "formFactors", "fullVersionList",
    "model", "platformVersion", "uaFullVersion", "wow64"
  ];
  const [before, after] = await page.evaluate(async ({ key, high }) => {
    const hints = Reflect.get(navigator, "userAgentData");
    const read = () => Reflect.get(window, key) as RawFingerprintSnapshotV3;
    const prefix = Array(16).fill("platform");
    for (let i = 0; i < 600; i++) await hints.getHighEntropyValues(prefix);
    const full = read();
    for (const hint of high) {
      await hints.getHighEntropyValues([...prefix, "private", hint, hint]);
      await hints.getHighEntropyValues([...prefix, hint]);
    }
    return [full, read()];
  }, { key: FINGERPRINT_V3_GLOBAL_KEY, high });
  assert.deepEqual(analyzeFingerprintTelemetryV3(fingerprintEvidenceV3(before)), []);
  assert.equal(after.events.length, 600);
  assert.equal(after.droppedEvents, high.length * 2);
  assert.deepEqual(after.thresholdEvidence?.map(e => e.detail?.hints), high.map(h => "platform," + h));
  const [found] = analyzeFingerprintTelemetryV3(fingerprintEvidenceV3(after));
  assert.equal(found.kind, "client-hints-high-entropy");
  assert.equal(found.count, high.length);
  assert.equal(found.evidence.calls, high.length);
  assert.deepEqual(found.evidence.requestedHints, ["platform", ...high].sort());
});

test("one high-entropy client hint survives a busy hint API without duplicating calls", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route("**/*", route => route.fulfill({ contentType: "text/html", body: "<main>Test</main>" }));
  await page.goto("https://fixture.example/");
  await page.evaluate(() => {
    class Hints { getHighEntropyValues() { return Promise.resolve({}); } }
    Object.defineProperty(navigator, "userAgentData", { value: new Hints() });
  });
  await page.evaluate(buildFingerprintInitScriptV3());
  const snapshots = await page.evaluate(key => {
    const hints = Reflect.get(navigator, "userAgentData");
    const read = () => Reflect.get(window, key) as RawFingerprintSnapshotV3;
    for (let i = 0; i < 599; i++) hints.getHighEntropyValues(["platform"]);
    hints.getHighEntropyValues(["model", "bitness", "private"]);
    const full = read();
    document.cookie = "seen=1";
    hints.getHighEntropyValues(["model", "bitness"]);
    hints.getHighEntropyValues(["architecture"]);
    return [full, read()];
  }, FINGERPRINT_V3_GLOBAL_KEY);
  assert.equal(snapshots[0].thresholdEvidence?.length, 0);
  assert.equal(snapshots[1].thresholdEvidence?.length, 2);
  assert.equal(snapshots[1].droppedEvents, 3);
  for (const [index, snapshot] of snapshots.entries()) {
    const [found] = analyzeFingerprintTelemetryV3(fingerprintEvidenceV3(snapshot));
    assert.equal(found.kind, "client-hints-high-entropy");
    assert.equal(found.count, index ? 2 : 1);
    assert.equal(found.evidence.calls, found.count);
    assert.deepEqual(found.evidence.requestedHints, index
      ? ["architecture", "bitness", "model"] : ["bitness", "model"]);
    assert.doesNotMatch(JSON.stringify(snapshot), /private/);
  }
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

test("page array overrides, URL-shaped names and missing script locations do not conceal gaps or misname callers", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.addInitScript({ content: buildFingerprintInitScriptV3() });
  await page.route("**/*", route => route.fulfill({ contentType: "text/html", body: `<!doctype html><script>
    const run = function() {
      for (let i=0;i<12;i++) document.fonts.check("12px Family"+i);
      const o = new MutationObserver(()=>{});
      o.observe(document, {subtree:true, attributeOldValue:true, characterDataOldValue:true});
      o.observe(document, {subtree:true, attributeFilter:["type"], characterDataOldValue:false});
      o.observe(document, {subtree:true, attributes:false, attributeOldValue:false, characterData:true});
      try {o.observe(document, {subtree:true, attributes:true, characterData:false, characterDataOldValue:true})} catch {}
      let reads = 0;
      o.observe(document, {subtree:true, get attributes(){ reads++; return true; }, characterData:true});
      window.reads = reads;
    };
    Object.defineProperty(run, "name", {value:"https://unrelated.example/test"});
    if (location.pathname === "/limited") Error.stackTraceLimit = 1;
    const {push, map} = Array.prototype;
    Array.prototype.push = () => 0;
    Array.prototype.map = () => [];
    try { run(); window.copy = window[${JSON.stringify(FINGERPRINT_V3_GLOBAL_KEY)}]; }
    finally { Array.prototype.push = push; Array.prototype.map = map; }
  </script>` }));
  for (const limited of [false, true]) {
    await page.goto("https://fixture.example/" + (limited ? "limited" : ""));
    const raw = await page.evaluate("window.copy") as RawFingerprintSnapshotV3;
    assert.equal(await page.evaluate("window.reads"), 1);
    assert.equal(raw.events.filter(e => e.api === "mutationObserver.observe").length, 2);
    assert.equal(hasUnassignedFontChecksV3(raw.events), limited);
    assert.equal(hasUnassignedFontChecksV3(raw.events.slice(0,9)), false);
    assert.ok(!raw.events.some(e => e.scriptDomain === "unrelated.example"));
    const fonts = analyzeFingerprintTelemetryV3(raw.events).find(f => f.kind === "dom-font-enumeration");
    assert.deepEqual(fonts?.scriptDomains, limited ? undefined : ["fixture.example"]);
  }
});

test("frame removal and replacement limit final observations even when remaining frames read successfully", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const change of ["remove", "reload", "hash", "main"]) {
    const page = await browser.newPage();
    await page.route("**/*", route => route.fulfill({ contentType: "text/html", body:
      route.request().url().endsWith("/frame") ? "<body>Frame" : '<iframe src="/frame"></iframe>' }));
    const lostChildren = watchFrameLoss(page, false);
    const lost = watchFrameLoss(page, true);
    await page.goto("https://fixture.example/");
    const child = page.frames()[1];
    assert.equal(lost(), false);
    if (change === "remove") await page.evaluate(() => document.querySelector("iframe")!.remove());
    if (change === "reload") await child.goto("https://fixture.example/frame");
    if (change === "hash") await child.goto("https://fixture.example/frame#section");
    if (change === "main") await page.reload();
    assert.equal(lost(), change !== "hash", change);
    assert.equal(lostChildren(), change !== "hash", change);
    if (change === "remove") {
      // A frame may arrive after one loss but before the next phase.
      // Its identity must survive the checkpoint and a later reload.
      const next = page.waitForEvent("framenavigated", frame => frame.url().endsWith("/frame"));
      await page.evaluate(() => {
        const fresh = document.createElement("iframe");
        fresh.src = "/frame";
        document.body.append(fresh);
      });
      const fresh = await next;
      assert.equal(lost("next-phase"), true);
      assert.equal(lost(), false);
      await fresh.goto("https://fixture.example/frame");
      assert.equal(lost(), true);
      assert.equal(lostChildren(), true, "an independent visit-wide observer keeps its original loss");
    }
    await page.close();
  }
});

test("complete historical fingerprint counts require one verifiable document", () => {
  for (const reason of ["document-changed", "document-unverified"] as const) {
    const arm = makeSyntheticReportV3().leadArm;
    arm.probes.fingerprinting = { status: "complete" };
    arm.gpcPageReadbackReason = reason;
    assert.equal(armCountDisplayV3(arm, "fingerprinting").format(0), "Unknown");
    assert.equal(armCountDisplayV3(arm, "fingerprinting").format(2), "at least 2");
    assert.equal(qualifyRecordedVisitV3(arm, "sbl-v3.32.0").probes.fingerprinting.status, "partial");
    assert.equal(arm.probes.fingerprinting.status, "complete");
  }
});

test("v3 keeps graphics in the same read even when listener stacks are unavailable", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.addInitScript(fingerprintObserverInitScript, { listeners: false } as const);
  await page.route("**/*", route => route.fulfill({ contentType: "text/html", body: `
    <input id="text"><canvas></canvas><script>
      const c = document.querySelector("canvas"), ctx = c.getContext("2d");
      ctx.fillText("abcdefghijklm", 1, 20);
      c.toDataURL();
      Object.defineProperty(Error,"stackTraceLimit",{ value:0, writable:false, configurable:false });
      document.querySelector("input").addEventListener("input", () => {});
    </script>` }));
  await page.goto("https://fixture.example/");
  let reads = 0;
  const seen: string[] = [];
  const fp = await collectFingerprintObservationsWithCoverage([{
    evaluate: fn => { reads++; return page.evaluate(fn); }
  }], undefined, (kind, source, index) => seen.push([kind, source, index].join("/")));
  assert.equal(fp.readableFrames, 1);
  assert.equal(reads, 1);
  assert.deepEqual(seen, ["canvas-fingerprinting/frame/0"]);
});

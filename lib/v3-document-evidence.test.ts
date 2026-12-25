import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { test } from "node:test";
import { chromium, type Page } from "playwright";
import { findPolicyLinkV3, readPassivePageV3, runConsentPhaseInPage, runScanArmV3 } from "./v3/scanner/run-arm";
import { qualifyPageSubjectV3 } from "./v3/page-subject";
import { makeSyntheticReportV3 } from "./v3-test-fixtures";
import { buildReportHighlightsV3, canCompareArmsV3 } from "./v3/scanner/summary";
import { armCountDisplayV3 } from "./v3/count-format";

function passivePage() {
  const reply = Promise.withResolvers<boolean | undefined>();
  const title = Promise.withResolvers<string>();
  const text = Promise.withResolvers<{ available: boolean; value: string }>();
  const titleStarted = Promise.withResolvers<void>();
  const textStarted = Promise.withResolvers<void>();
  const calls: string[] = [];
  const page = {
    evaluate(_fn: unknown, enabled?: boolean) {
      if (enabled !== undefined) {
        calls.push("signal");
        return reply.promise;
      }
      calls.push("text");
      textStarted.resolve();
      return text.promise;
    },
    title() {
      calls.push("title");
      titleStarted.resolve();
      return title.promise;
    }
  } as unknown as Pick<Page, "evaluate" | "title">;
  const stop = new AbortController();
  const observation = readPassivePageV3(page, true, () => !stop.signal.aborted);
  return { reply, title, text, titleStarted, textStarted, calls, stop, observation };
}

const body = { available: true, value: "Example text" };

for (const during of ["title", "text"] as const) {
  for (const result of [true, false, undefined, "rejected"] as const) {
    test(`original GPC observation during ${during} collection, ${result}`, async t => {
      t.mock.timers.enable({ apis: ["setTimeout"] });
      const p = passivePage();
      t.mock.timers.tick(1_000);
      await p.titleStarted.promise;
      if (during === "text") {
        p.title.resolve("Example");
        await p.textStarted.promise;
      }
      if (result === "rejected") p.reply.reject(new Error("private browser error"));
      else p.reply.resolve(result);
      if (during === "title") p.title.resolve("Example");
      p.text.resolve(body);
      assert.deepEqual(await p.observation, {
        pageTitle: "Example",
        pageTextRead: body,
        signal: typeof result === "boolean" ? result : "evaluation-failed"
      });
      assert.deepEqual(p.calls, ["signal", "title", "text"]);
    });
  }
}

for (const end of ["completed", "failed", "timed out"] as const) {
  test(`the original GPC observation cannot change after the text read ${end}`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const p = passivePage();
    t.mock.timers.tick(1_000);
    await p.titleStarted.promise;
    if (end === "timed out") t.mock.timers.tick(2_000);
    else p.title.resolve("Example");
    await p.textStarted.promise;
    if (end === "timed out") t.mock.timers.tick(3_000);
    else if (end === "failed") p.text.reject(new Error("text unavailable"));
    else p.text.resolve(body);
    // No extra wait for the GPC reply, even if the text read ends immediately.
    const observation = await p.observation;
    if (end === "failed") p.reply.reject(new Error("late browser error"));
    else p.reply.resolve(true);
    await Promise.resolve();
    assert.deepEqual(p.calls, ["signal", "title", "text"]);
    assert.deepEqual(observation, {
      pageTitle: end === "timed out" ? "" : "Example",
      pageTextRead: end === "completed" ? body : { available: false, value: "" },
      signal: "read-timeout"
    });
  });
}

for (const during of ["signal", "title"] as const) {
  test(`ending a visit during the ${during} check stops further reads`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const p = passivePage();
    if (during === "title") {
      t.mock.timers.tick(1_000);
      await p.titleStarted.promise;
    }
    p.stop.abort();
    p.reply.resolve(true);
    p.title.resolve("Example");
    assert.deepEqual(await p.observation, {
      signal: null,
      pageTitle: during === "title" ? "Example" : "",
      pageTextRead: { available: false, value: "" }
    });
    assert.deepEqual(p.calls, during === "title" ? ["signal", "title"] : ["signal"]);
  });
}

test("ending a visit during text collection preserves only evidence from before that wait", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const early of [true, false]) {
    const p = passivePage();
    if (early) p.reply.resolve(false);
    else t.mock.timers.tick(1_000);
    await p.titleStarted.promise;
    p.title.resolve("Example");
    await p.textStarted.promise;
    p.stop.abort();
    if (!early) p.reply.resolve(true);
    p.text.reject(new Error("context closed"));
    assert.equal((await p.observation).signal, early ? false : "read-timeout");
    assert.deepEqual(p.calls, ["signal", "title", "text"]);
  }
});

function consentPage(...reads: Array<() => Promise<unknown>>) {
  const frames = reads.map(evaluateHandle => ({
    evaluateHandle, url: () => "https://shop.example/", parentFrame: () => null, isDetached: () => false
  }));
  return { frames: () => frames, mainFrame: () => frames[0] } as unknown as Pick<Page, "frames" | "mainFrame">;
}

test("a timed-out consent search discards a late handle and keeps the incomplete result", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const late = Promise.withResolvers<unknown>();
  const search = runConsentPhaseInPage(consentPage(() => late.promise), "observe", async () => null);
  t.mock.timers.tick(4_000);
  const result = await search;
  assert.equal(result.reason, "consent-probe-timeout");
  const disposed = Promise.withResolvers<void>();
  late.resolve({ dispose: disposed.resolve });
  await disposed.promise;
  assert.equal(result.consent.banner.detected, false);
});

for (const stage of ["handle", "selection"] as const) {
  test(`cancellation during consent ${stage} releases the handle without activating a control`, async () => {
    const stop = new AbortController();
    const entered = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const calls: string[] = [];
    const pause = () => { entered.resolve(); return resume.promise; };
    const controls = {
      metrics: { detected: true, cmp: "OneTrust", hasFirstLayerAccept: true },
      async select() {
        calls.push("select");
        if (stage === "selection") await pause();
        return { actionable: true, settings: false, point: { x: 1, y: 1 }, label: "Accept All" };
      },
      activate() { calls.push("activate"); return true; }
    };
    const banner = async () => {
      if (stage === "handle") await pause();
      return {
        evaluate: async (fn: (p: typeof controls) => unknown) => fn(controls),
        dispose: async () => { calls.push("dispose"); }
      };
    };
    const search = runConsentPhaseInPage(consentPage(banner), "accept-all", async () => 100, stop.signal);
    await entered.promise;
    stop.abort(new Error("visit cancelled"));
    resume.resolve();
    await assert.rejects(search, stop.signal.reason);
    assert.deepEqual(calls, stage === "handle" ? ["dispose"] : ["select", "dispose"]);
  });
}

test("an empty consent search is complete only if all eligible frames fit within the limit", async () => {
  let inspected = 0;
  const empty = async () => {
    inspected++;
    return { evaluate: async () => ({ detected: false }), dispose: async () => {} };
  };
  for (const children of [8, 9]) {
    inspected = 0;
    const page = consentPage(empty, ...Array.from({ length: children }, () => empty));
    const result = await runConsentPhaseInPage(page, "observe", async () => null);
    assert.equal(inspected, 9);
    assert.equal(result.reason, children === 8 ? undefined : "consent-frame-limit");
    assert.equal(result.consent.banner.detected, false);
  }
});

test("a lost consent click response preserves the banner and never retries in another frame", async () => {
  let activations = 0;
  let framesRead = 0;
  const banner = async () => {
    framesRead++;
    const controls = {
      metrics: { detected: true, cmp: "OneTrust", hasFirstLayerAccept: true },
      select: () => ({ actionable: true, settings: false, point: { x: 1, y: 1 }, label: "Accept All" }),
      activate() {
        activations++;
        throw new Error("document closed");
      }
    };
    return {
      evaluate: async (fn: (p: typeof controls) => unknown) => fn(controls),
      dispose: async () => {}
    };
  };
  const result = await runConsentPhaseInPage(consentPage(banner, banner), "accept-all", async () => 100);
  assert.equal(result.reason, "consent-probe-error");
  assert.ok(result.consent.banner.detected && result.consent.banner.hasFirstLayerAccept);
  assert.equal(result.consent.interaction.clicked, false);
  assert.equal(activations, 1);
  assert.equal(framesRead, 1);
});

test("a pending settings fallback is released even when the preferred click fails", async () => {
  const calls: string[] = [];
  const handle = (name: string, direct: boolean) => async () => {
    const controls = {
      metrics: {
        detected: true, cmp: null, hasFirstLayerAccept: false, hasFirstLayerReject: direct, hasSettingsEntry: !direct
      },
      select: () => ({ actionable: true, settings: !direct, point: { x: 1, y: 1 }, label: direct ? "Reject all" : "Cookie settings" }),
      activate() { calls.push("activate " + name); throw new Error("lost click response"); }
    };
    return {
      evaluate: async (fn: (p: typeof controls) => unknown) => fn(controls),
      dispose: async () => { calls.push("dispose " + name); }
    };
  };
  const result = await runConsentPhaseInPage(
    consentPage(handle("footer", false), handle("choices", true), handle("other", true)), "reject-all", async () => 10
  );
  assert.deepEqual(calls, ["dispose footer", "activate choices", "dispose choices"]);
  assert.equal(result.reason, "consent-probe-error");
  assert.equal(result.consent.banner.hasFirstLayerReject, true);
  assert.equal(result.consent.interaction.clicked, false);
});

test("a settings entry cannot hide an incomplete consent search", async () => {
  const settings = async () => ({
    evaluate: async () => ({
      detected: true, cmp: null, hasFirstLayerAccept: false, hasFirstLayerReject: false, hasSettingsEntry: true
    }),
    dispose: async () => {}
  });
  const broken = async () => { throw new Error("frame closed"); };
  const result = await runConsentPhaseInPage(consentPage(settings, broken), "observe", async () => null);
  assert.equal(result.reason, "consent-probe-error");
  assert.equal(result.consent.banner.hasSettingsEntry, true);
  assert.equal(result.consent.interaction.clicked, false);
});

function policyPage(...reads: Array<() => Promise<{ href: string; text: string }[]>>) {
  const frames = reads.map(read => ({ evaluate: async () => ({ candidates: await read(), incomplete: false }) }));
  return { frames: () => frames, mainFrame: () => frames[0] } as unknown as Pick<Page, "frames" | "mainFrame">;
}

test("a long catalogue cannot crowd a privacy link out of the footer", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<base href="https://shop.example/">' + '<a href="/sale">Item</a>'.repeat(800) +
    '<footer><a href="/notice">Privacy Policy</a></footer>');
  const result = await findPolicyLinkV3(page, "shop.example");
  assert.equal(result.selected?.url, "https://shop.example/notice");
  await page.setContent('<base href="https://shop.example/">' + '<a href="/sale">Item</a>'.repeat(10_000) +
    '<a href="/privacy">Privacy Policy</a>');
  assert.deepEqual(await findPolicyLinkV3(page, "shop.example"), { selected: null, reason: "policy-probe-error" });
  await page.setContent('<base href="https://shop.example/">' + '<a href="/sale">Item</a>'.repeat(10_000) +
    '<footer><a href="/privacy">Privacy Policy</a></footer>');
  assert.equal((await findPolicyLinkV3(page, "shop.example")).selected?.url, "https://shop.example/privacy");
});

test("a policy link search that times out stays incomplete even if another frame is empty", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = policyPage(() => new Promise<never>(() => {}), async () => []);
  const search = findPolicyLinkV3(page, "shop.example");
  t.mock.timers.tick(4_000);
  assert.deepEqual(await search, { selected: null, reason: "policy-link-timeout" });
});

test("a failed policy link search is distinct from a successful empty search", async () => {
  const failed = policyPage(async () => { throw new Error("frame detached"); });
  assert.deepEqual(await findPolicyLinkV3(failed, "shop.example"), { selected: null, reason: "policy-probe-error" });
  const empty = policyPage(async () => []);
  assert.deepEqual(await findPolicyLinkV3(empty, "shop.example"), { selected: null, reason: "no-policy-link-found" });
});

test("a policy link in an iframe survives a failed main frame search", async () => {
  const url = "https://shop.example/privacy";
  const page = policyPage(
    async () => { throw new Error("frame unavailable"); },
    async () => [{ href: url, text: "Privacy policy" }]
  );
  assert.deepEqual(await findPolicyLinkV3(page, "shop.example"), { selected: { url, fromIframe: true }, reason: null });
});

test("a replacement after a successful reading cannot borrow the previous document's GPC or HTTP status", async t => {
  let requests = 0;
  let reloadDuringPolicy: (() => Promise<unknown>) | undefined;
  const server = http.createServer((req, res) => {
    if (req.url === "/privacy" && reloadDuringPolicy) {
      void reloadDuringPolicy().then(
        () => res.end("Privacy policy for the local example."),
        () => res.writeHead(500).end()
      );
      return;
    }
    if (req.url === "/start") {
      res.writeHead(302, { location: "/" }).end();
      return;
    }
    if (req.url !== "/" && req.url !== "/second") {
      res.writeHead(404).end();
      return;
    }
    const first = ++requests === 1;
    res.writeHead(first ? 200 : 203, { "content-type": "text/html", "cache-control": "no-store" });
    res.end(`<!doctype html><title>Example</title><link rel="icon" href="data:,">
      <p>Welcome to our local example site.</p><a href="/privacy">Privacy policy</a>
      <script>${first ? 'history.replaceState(null, "", "#test")' : "delete Navigator.prototype.globalPrivacyControl"}</script>`);
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const change of ["none", "reload", "path", "policy"] as const) {
    requests = 0;
    let before: boolean | undefined;
    // Synchronize a real document commit between the signal and the end of
    // passive loading. A URL string or Playwright Frame alone misses a reload.
    browser.once("context", context => context.once("page", page => {
      if (change === "policy") reloadDuringPolicy = () => page.reload();
      const title = page.title.bind(page);
      page.title = async () => {
        page.title = title;
        before = await page.evaluate(() =>
          "globalPrivacyControl" in navigator && navigator.globalPrivacyControl === true);
        if (change === "reload") await page.reload();
        if (change === "path") await page.goto(origin + "/second");
        return title();
      };
    }));
    const { arm } = await runScanArmV3({
      browser, armId: "baseline", label: "Local document", targetUrl: origin + "/start",
      conditions: {
        device: "desktop", gpcEnabled: true, shieldsMode: "off", consentMode: "observe",
        scrollCheck: false, activeInputProbe: false, policyCheck: change === "policy"
      },
      allowLoopbackFixture: true, passiveDwellMs: 50, adblockEngine: null,
      resolveCnameChain: async () => ({ chain: [], terminated: true })
    });
    assert.equal(before, true);
    assert.equal(arm.loadOutcome, "ok");
    assert.equal(requests, change === "none" ? 1 : 2);
    // A later change while reading policy invalidates comparisons without
    // relabeling the earlier network window.
    assert.equal(arm.httpStatus, change === "none" || change === "policy" ? 200 : 203);
    assert.equal(new URL(arm.finalUrl).pathname, change === "path" ? "/second" : "/");
    assert.equal(arm.gpcPageReadback, change === "none" ? true : null);
    assert.equal(arm.gpcPageReadbackReason, change === "none" ? undefined : "document-changed");
    if (change !== "none") {
      const off = { ...arm, conditions: { ...arm.conditions, gpcEnabled: false } };
      assert.equal(canCompareArmsV3(off, off), false);
    }
  }
});

test("a state-setting intermediate response cannot establish absence, including in 3.23 records", () => {
  const arm = makeSyntheticReportV3().leadArm;
  arm.httpStatus = 200;
  arm.loadOutcome = "ok";
  arm.probes.network = { status: "complete" };
  arm.phases = [{ name: "passive-load", startedAtMs: 0, endedAtMs: 100, status: "completed" }];
  const document = {
    ...arm.network[0], status: 200, resourceType: "document", redirectChain: [],
    encodedBytes: 649, responseHeaders: { setCookieCount: 4 }
  };
  for (const encodedBytes of [641, 649, 2048]) {
    for (const setCookieCount of [1, 4]) {
      const source = { ...arm, network: [{ ...document, encodedBytes, responseHeaders: { setCookieCount } }] };
      const result = qualifyPageSubjectV3(source, "sbl-v3.23.0");
      assert.equal(result.loadOutcome, "page-unverified");
      assert.equal(result.phases[0].reason, "minimal-document-state");
      assert.equal(armCountDisplayV3(result, "network").label, "Not measured");
      assert.equal(source.phases[0].status, "completed");
      assert.equal(source.loadOutcome, "ok");
      assert.equal(qualifyPageSubjectV3(result, "sbl-v3.23.0"), result);
    }
  }
  for (const network of [
    [{ ...document, encodedBytes: 2049 }],
    [{ ...document, responseHeaders: {} }],
    [{ ...document, responseHeaders: { setCookieCount: 0 } }],
    [document, { ...document, resourceType: "image" }]
  ]) {
    const source = { ...arm, network };
    assert.equal(qualifyPageSubjectV3(source, "sbl-v3.23.0"), source);
  }
});

test("a 200 response needs readable content and must be distinguished from a consent wall", async t => {
  const bodies = [
    ["wall", "<p>Consent is required to continue.</p>", "consent-wall"],
    ["unreadable", '<p>' + "Page text. ".repeat(256) +
      '</p><script>Object.defineProperty(document.body, "innerText", {get() {throw Error("fixture")}})</script>', "page-unverified"],
    ["blank", "", "page-unverified"],
    ["shell", "<script>window.ready=true</script><p>Loading…</p>", "page-unverified"],
    ["prose", "<p>Hello.</p>", "ok"],
    ["intermediate", "<p>Hello.</p>", "page-unverified"],
    ["form", '<input name="email" oninput="fetch(\'/interaction\')"><div role="dialog">Cookie preferences <button onclick="fetch(\'/interaction\')">Accept all</button></div>', "ok"]
  ] as const;
  const { assertObservationOnlySeed } = require(path.resolve("scripts/seed-v3-corpus.mjs"));
  let interactions = 0;
  const server = http.createServer((req, res) => {
    if (req.url === "/interaction") interactions++;
    const entry = bodies.find(([path]) => "/" + path === req.url);
    if (!entry) return void res.writeHead(404).end();
    if (entry[0] === "intermediate") {
      res.setHeader("Set-Cookie", ["locale=en", "session=1; HttpOnly", "step=1", "region=a"]);
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    const title = entry[0] === "wall" ? "Before you continue" : "Fixture";
    res.end(('<!doctype html><title>' + title + '</title><link rel="icon" href="data:,"><body>' + entry[1]).padEnd(480));
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const [path, , expected] of bodies) {
    const { arm } = await runScanArmV3({
      browser, armId: "baseline", label: "Document subject", targetUrl: "http://127.0.0.1:" + addr.port + "/" + path,
      conditions: {
        device: "desktop", gpcEnabled: false, shieldsMode: "off", consentMode: "observe",
        scrollCheck: false, activeInputProbe: false, policyCheck: false
      },
      allowLoopbackFixture: true, passiveDwellMs: 80, adblockEngine: null,
      resolveCnameChain: async () => ({ chain: [], terminated: true })
    });
    assert.equal(arm.httpStatus, 200);
    assert.equal(arm.network.length, 1);
    assert.ok(arm.network[0].encodedBytes > 0);
    assert.equal(arm.network[0].encodedBytes > 2048, path === "unreadable", path);
    assert.equal(arm.loadOutcome, expected, path);
    if (path === "wall" || path === "unreadable") {
      const passive = arm.phases.find(p => p.name === "passive-load");
      assert.equal(passive?.status, "partial");
      assert.equal(passive?.reason, path === "wall" ? "consent-wall" : "page-subject-unverified");
      continue;
    }
    if (path === "form") {
      assert.equal(interactions, 0);
      assertObservationOnlySeed({ provenance: { acquisition: "ci-corpus" }, leadArm: arm, comparisonArms: [] });
    }
    const headlines = buildReportHighlightsV3(arm).map(h => h.title).join(" ");
    if (expected !== "ok") {
      assert.equal(arm.phases.find(p => p.name === "passive-load")?.reason,
        path === "intermediate" ? "minimal-document-state" : "minimal-document-shell");
      if (path === "intermediate") {
        assert.equal(arm.network[0].responseHeaders.setCookieCount, 4);
        assert.equal(arm.cookies.length, 4, "keep positive observations");
        assert.match(buildReportHighlightsV3(arm)[0].detail, /cookie/i);
      }
      assert.equal(armCountDisplayV3(arm, "network").label, "Not measured");
      assert.doesNotMatch(headlines, /No third-party|challenge|bot wall/i);
      assert.match(headlines, /not verified/i);
    } else {
      assert.equal(qualifyPageSubjectV3(arm, "sbl-v3.23.0").loadOutcome, "ok");
      // Reconstruct the archived shape independently of local worker
      // availability. The old capture reported complete network coverage.
      const archived = qualifyPageSubjectV3({
        ...arm, probes: { ...arm.probes, network: { status: "complete" } },
        network: [{ ...arm.network[0], encodedBytes: 641 }]
      }, "sbl-v3.15.0");
      assert.equal(archived.loadOutcome, "page-unverified");
      assert.equal(arm.loadOutcome, "ok", "reader qualification never changes the source");
    }
  }
});

test("navigation evidence distinguishes blank, visual, replaced, refused, interrupted and failed pages", async t => {
  const server = http.createServer((req, res) => {
    const route = req.url;
    if (route === "/redirect") return void res.writeHead(302, { location: "/blank" }).end();
    if (route === "/background") return void res.writeHead(204).end();
    const status = route === "/replace" || route === "/error" || route === "/stall" ? 403 : route === "/pending" ? 202 : 200;
    res.writeHead(status, { "Content-Type": "text/html" });
    res.write('<!doctype html><link rel="icon" href="data:,"><body>');
    if (route === "/stall") return;
    if (route === "/replace") res.end('<script>location.replace("/ready")</script>');
    else if (route === "/visual") res.end('<canvas width="120" height="80"></canvas>');
    else if (route === "/consent") res.end('<title>Consent required</title>Consent is required to continue');
    else if (route === "/challenge") res.end('<title>Robot or human?</title>Press and hold to confirm<script>fetch("/background")</script>');
    else if (route === "/pending" || route === "/blank") {
      res.end('Please enable JavaScript<script>fetch("/background")</script>'.padEnd(3000));
    } else res.end("<main>News and research</main>");
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const origin = "http://127.0.0.1:" + address.port;
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const visit = async (route: string) => {
    let observed: Page | undefined;
    const { arm } = await runScanArmV3({
      browser, armId: "baseline", label: "Document subject", targetUrl: origin + route,
      conditions: {
        device: "desktop", gpcEnabled: false, shieldsMode: "off",
        consentMode: route === "/error" ? "reject-all" : "observe",
        scrollCheck: route === "/error", activeInputProbe: false, policyCheck: false
      },
      localScriptProbe: route !== "/crash" ? undefined : {
        async start(page) { observed = page; },
        async sample(window) {
          if (window === "beforeScroll") (observed as unknown as { emit(name: string): void }).emit("crash");
        },
        match() {}
      },
      allowLoopbackFixture: true, passiveDwellMs: 130, adblockEngine: null,
      navigationTimeoutMs: route === "/stall" ? 900 : 3000,
      resolveCnameChain: async () => ({ chain: [], terminated: true })
    });
    return arm;
  };
  for (const [path, outcome, status] of [
    ["/redirect", "page-unverified", 200], ["/pending", "page-unverified", 202],
    ["/visual", "ok", 200], ["/challenge", "bot-wall", 200], ["/consent", "consent-wall", 200],
    ["/replace", "ok", 200], ["/error", "http-error", 403], ["/stall", "timeout", 403],
    ["/crash", "page-unverified", 200]
  ] as const) {
    const arm = await visit(path);
    assert.equal(arm.loadOutcome, outcome, path);
    assert.equal(arm.httpStatus, status, path);
    assert.ok(arm.network.length, path);
    if (outcome !== "ok") {
      assert.notEqual(arm.probes.network.status, "complete");
      assert.equal(buildReportHighlightsV3(arm).some(h => h.id === "minimal-footprint"), false);
    }
    if (path === "/replace") assert.equal(arm.finalUrl, origin + "/ready");
    if (path === "/error") {
      assert.equal(arm.consent.interaction.attempted, false);
      assert.equal(arm.phases.find(p => p.name === "scroll-interaction")?.reason, "http-error");
    }
    if (path === "/crash") assert.match(buildReportHighlightsV3(arm)[0].title, /crashed/);
  }
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
  const failed = await visit("/timeout-in-path");
  assert.equal(failed.loadOutcome, "navigation-error");
  assert.equal(failed.finalUrl, origin + "/timeout-in-path");
});

test("a missing passive observation or pending HTTP response cannot justify a clean comparison", () => {
  const report = makeSyntheticReportV3();
  for (const [status, complete] of [[202, true], [200, false]] as const) {
    const arm = report.leadArm;
    arm.httpStatus = status;
    arm.network = arm.network.slice(0, 1);
    arm.phases = complete ? [{ name: "passive-load", startedAtMs: 0, endedAtMs: 1, status: "completed" }] : [];
    arm.summary.thirdPartyDomains = arm.summary.thirdPartyRequests = arm.summary.trackingRequests = 0;
    assert.equal(buildReportHighlightsV3(arm).some(h => h.id === "minimal-footprint"), false);
    assert.equal(canCompareArmsV3(arm, arm), false);
  }
});

test("a policy link outside the allowed hosts is distinguished from an empty or incomplete search", async () => {
  const off = { href: "https://outside.test/privacy", text: "Privacy policy" };
  const local = { href: "https://shop.example/privacy", text: "Privacy policy" };
  const search = (...links: (typeof off)[]) => findPolicyLinkV3(policyPage(async () => links), "shop.example");
  assert.deepEqual(await search(off), { selected: null, reason: "policy-link-off-site" });
  assert.equal((await search(off, local)).selected?.url, local.href);
  assert.equal((await search({ ...off, text: "Privacy policy examples" })).reason, "no-policy-link-found");
  assert.equal((await search({ href: "https://outside.test/", text: "Help" })).reason, "no-policy-link-found");
  const failed = policyPage(async () => [off], async () => { throw new Error("detached"); });
  assert.equal((await findPolicyLinkV3(failed, "shop.example")).reason, "policy-probe-error");
});

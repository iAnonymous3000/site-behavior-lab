import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { chromium, type Page } from "playwright";
import { readPageSignalAndTitleV3, runScanArmV3 } from "./v3/scanner/run-arm";
import { canCompareArmsV3 } from "./v3/scanner/summary";

for (const result of [true, false, "rejected", "too late"] as const) {
  test(`original GPC observation during title collection, ${result}`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const reply = Promise.withResolvers<boolean>();
    const title = Promise.withResolvers<string>();
    const started = Promise.withResolvers<void>();
    let reads = 0;
    const page = {
      evaluate() { reads++; return reply.promise; },
      title() { started.resolve(); return title.promise; }
    } as unknown as Pick<Page, "evaluate" | "title">;
    const pending = readPageSignalAndTitleV3(page, true);
    t.mock.timers.tick(1_000);
    await started.promise;
    if (result === "rejected") reply.reject(new Error("private browser error"));
    else if (result !== "too late") reply.resolve(result);
    title.resolve("Example");
    const observation = await pending;
    reply.resolve(true);
    await Promise.resolve();
    assert.equal(reads, 1);
    assert.deepEqual(observation, {
      pageTitle: "Example",
      signal: result === "rejected" ? "evaluation-failed" : result === "too late" ? "read-timeout" : result
    });
  });
}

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

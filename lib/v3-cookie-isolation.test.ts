import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { chromium } from "playwright";
import { CdpSessionCollectorV3 } from "./v3/scanner/cdp-session";

async function fixture(t: TestContext) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.route("**/*", route => route.fulfill({ contentType: "text/html", body: "<title>shop</title>" }));
  const collector = new CdpSessionCollectorV3({
    page, context, firstPartyHost: "shop.test", shieldsMode: "off", adblockEngine: null, startedAtEpochMs: Date.now()
  });
  assert.ok(await collector.attach());
  await page.goto("https://shop.test/");
  return { browser, context, page, collector };
}

test("the browser's default cookie jar cannot displace the visit's own cookies", async t => {
  const { browser, page, collector } = await fixture(t);
  const root = await browser.newBrowserCDPSession();
  await root.send("Storage.setCookies", {
    cookies: [{ name: "outside", value: "fixture", domain: "other.test", path: "/", secure: true }]
  });
  await root.detach();
  await page.evaluate(() => { document.cookie = "inside=fixture; Secure; Path=/"; });
  const result = await collector.collectStorageCookiesAndTelemetry();
  assert.equal(result.cookieReadSucceeded, true);
  assert.deepEqual(result.cookies.map(c => c.name), ["inside"]);
  await collector.detach();
});

test("same-name cookies keep separate phases and only the page's partition supplies consent", async t => {
  const { context, page, collector } = await fixture(t);
  await page.evaluate(() => { document.cookie = "OptanonConsent=plain; Secure; Path=/; SameSite=None"; });
  await collector.snapshotPhaseState();
  collector.setPhase("consent-choice");
  await page.evaluate(() => { document.cookie = "OptanonConsent=here; Secure; Path=/; SameSite=None; Partitioned"; });
  await collector.snapshotPhaseState();
  collector.setPhase("scroll-interaction");
  await context.addCookies(["https://other.test", "https://shop.test"].map(partitionKey => ({
    name: "OptanonConsent", value: partitionKey === "https://other.test" ? "away" : "nested",
    domain: "shop.test", path: "/", secure: true, partitionKey
  })));
  await collector.snapshotPhaseState();
  collector.setPhase("active-input");

  // Use the actual top page as an independent witness. The second shop.test
  // partition has a cross-site ancestor and must stay separate from "here".
  const visible = await page.evaluate(() => document.cookie.split("; ").sort());
  assert.deepEqual(visible, ["OptanonConsent=here", "OptanonConsent=plain"]);
  assert.equal((await context.cookies()).length, 4);
  const result = await collector.collectStorageCookiesAndTelemetry();
  assert.deepEqual(result.rawCmpCookies.filter(c => c.appliesToPage).map(c => c.value).sort(), ["here", "plain"]);
  assert.deepEqual(result.cookies.map(c => [c.partitionKey, c.phase]).sort(), [
    [null, "passive-load"],
    ["https://shop.test", "consent-choice"],
    ["https://other.test", "scroll-interaction"],
    ["https://shop.test", "scroll-interaction"]
  ].sort());
  assert.ok(result.cookies.every(c => !("value" in c)));
  await collector.detach();
});

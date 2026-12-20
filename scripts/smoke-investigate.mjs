// Run on the actual static export in a fresh context. Fail on attempted
// requests, including requests the offline browser would have blocked.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

export async function checkInvestigation(browser, baseUrl, report, checkAccessibility) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 920 } });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const requests = [];
    const failures = [];
    const button = name => page.getByRole("button", { name, exact: true });
    const open = async (name, buffer) => {
      const picked = page.waitForEvent("filechooser");
      await button(name).click();
      await (await picked).setFiles({ name: "private-marker.json", mimeType: "application/json", buffer });
    };
    let loaded = false;
    context.on("request", request => {
      const url = new URL(request.url());
      if (loaded || url.origin !== new URL(baseUrl).origin ||
          !(url.pathname.endsWith("/investigate/") || url.pathname.includes("/_next/static/") ||
            /\.(?:woff2|ico|svg|png)$/.test(url.pathname))) requests.push(request.resourceType());
    });
    page.on("pageerror", () => failures.push("script error"));
    page.on("websocket", () => failures.push("socket"));
    page.on("popup", () => failures.push("popup"));
    const checkWidth = async () => {
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.ok(overflow <= 1, "Investigation has horizontal overflow");
    };
    const storage = async () => ({
      cookies: await context.cookies(),
      ...await page.evaluate(async () => ({
        local: { ...localStorage }, session: { ...sessionStorage }, databases: await indexedDB.databases(),
        caches: await caches.keys(), workers: (await navigator.serviceWorker.getRegistrations()).length
      }))
    });
    const location = baseUrl + "/investigate/";
    await page.goto(location, { waitUntil: "networkidle" });
    await page.getByRole("heading", { name: "Investigate a visit" }).waitFor();
    await page.evaluate(() => document.fonts.ready);
    await checkWidth();
    await checkAccessibility(page, "the investigation example");
    await page.emulateMedia({ colorScheme: "dark" });
    await checkAccessibility(page, "the investigation example in dark mode");
    const before = await storage();
    loaded = true;
    await context.setOffline(true);

    const input = structuredClone(report);
    const request = input.leadArm.network.find(r => r.initiator?.type === "script") ?? input.leadArm.network.at(-1);
    assert.ok(request, "Investigation smoke test requires a request");
    request.initiator = {
      type: "script", scriptDomain: "test.invalid",
      scriptUrl: "https://test.invalid/case-marker.js?secret=private-value",
      callStack: [{ url: "https://test.invalid/a.js", domain: "test.invalid",
        functionName: "<img src='https://test.invalid/never' onerror='alert(1)'>" }]
    };
    const bytes = Buffer.from(JSON.stringify(input));
    await open("Open report", bytes);
    await page.getByText("Local report", { exact: true }).waitFor();
    await page.getByText("Check SHA-256", { exact: true }).click();
    const digest = createHash("sha256").update(bytes).digest("hex");
    const expected = page.getByLabel("Expected digest from a trusted source");
    await expected.fill("0".repeat(64));
    await page.getByText(/Digest mismatch/).waitFor();
    await expected.fill(digest);
    await page.getByText("Digest matches.", { exact: true }).waitFor();

    await page.getByLabel("Find a request").fill("case-marker.js");
    await page.getByText(/^1 of \d+ request rows$/).waitFor();
    await page.getByText("1 stack frame", { exact: true }).click();
    assert.equal(await page.locator("main img, main iframe, main a").count(), 0);
    assert.ok(!(await page.locator("main").innerText()).includes("private-value"));
    const download = page.waitForEvent("download");
    await button("Export filtered notes").click();
    const notes = await readFile(await (await download).path(), "utf8");
    assert.doesNotMatch(notes, /case-marker|private|\.invalid|https?:|\.js/i);
    assert.equal(JSON.parse(notes).selected.length, 1);
    assert.equal(JSON.parse(notes).selected[0].position, input.leadArm.network.indexOf(request) + 1);
    await button("Reset filters").click();
    await page.getByRole("combobox", { name: "Show", exact: true }).selectOption({ label: "Third party" });
    await button("Hosts").click();
    await checkAccessibility(page, "investigation host buttons");
    await page.getByRole("button", { name: /^\d+ requests? to / }).first().click();
    await page.locator("div:has(> bdi)").filter({ hasText: /^Destination ·/ }).waitFor();
    await button("Cookies & storage").click();
    await page.getByRole("heading", { name: "Cookie snapshots" }).waitFor();
    if (input.leadArm.cookies.length) {
      assert.equal(await page.locator("article").filter({ hasText: /Path \// }).count(), input.leadArm.cookies.length);
    }
    await button("Signals").click();
    await page.getByRole("heading", { name: "Browser API activity" }).waitFor();
    if (input.comparisonArms.length) {
      await button("Compare visits").click();
      await page.getByRole("heading", { name: "Compared with visit 1" }).waitFor();
      await page.getByRole("button", { name: /^Visit 2/ }).click();
      await page.getByRole("heading", { name: /^Visit 2 ·/ }).waitFor();
    }
    await open("Compare another file", bytes);
    await page.getByText(/both inputs refer to the same report/).waitFor();
    await button("Remove comparison").click();
    await page.setViewportSize({ width: 320, height: 740 });
    await checkWidth();
    await page.getByRole("group", { name: "Requests by start time" }).getByRole("button").first().click();
    await checkWidth();
    await button("↑ Back to requests").click();

    await open("Open report", Buffer.from('{"schemaVersion":3,"schemaVersion":3}'));
    await page.getByRole("alert").filter({ hasText: "Could not open" }).waitFor();
    assert.equal(await page.getByText("Local report", { exact: true }).count(), 0);
    await open("Open report", bytes);
    await page.getByText("Local report", { exact: true }).waitFor();
    await button("Clear all").click();
    assert.equal(await page.getByRole("region", { name: "Visit investigation" }).count(), 0);
    // A delayed browser read cannot restore a cleared file over the next case.
    await page.evaluate(() => {
      const read = File.prototype.arrayBuffer;
      File.prototype.arrayBuffer = function () {
        File.prototype.arrayBuffer = read;
        const bytes = read.call(this);
        return new Promise(resolve => { window.finishTestRead = () => resolve(bytes); });
      };
    });
    await open("Open report", bytes);
    await page.getByText("Reading locally…").waitFor();
    await button("Clear all").click();
    await page.evaluate(async () => {
      window.finishTestRead();
      delete window.finishTestRead;
      await new Promise(requestAnimationFrame);
    });
    assert.equal(await page.getByText("Local report", { exact: true }).count(), 0);
    await open("Open report", bytes);
    await page.getByText("Local report", { exact: true }).waitFor();
    await page.evaluate(() => dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
    assert.equal(await page.getByRole("region", { name: "Visit investigation" }).count(), 0);
    assert.equal(await page.locator("input[type=file]").evaluateAll(inputs => inputs.some(i => i.files.length)), false);
    assert.doesNotMatch(await page.locator("main").innerText(), /case-marker|private-marker|test\.invalid/i);
    assert.equal(page.url(), location);
    assert.deepEqual(await storage(), before);
    assert.deepEqual(failures, []);
    assert.deepEqual(requests, [], "Unexpected network activity in the investigation page");
  } finally {
    await context.close();
  }
}

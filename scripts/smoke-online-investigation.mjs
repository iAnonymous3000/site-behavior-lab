import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { readFile } from "node:fs/promises";
import { canonicalJsonV3 } from "../lib/v3/canonical-json.ts";
import { challengeRequired } from "./static-smoke-checks.mjs";

// The static browser test exercises both a refused entry and a synthetic
// two-page study. The separate loopback rehearsal also measures real visits.
function stopped(intent) {
  const visit = {
    detail: { routedFrom: null, disclosures: 0, clauses: [], confirmedMode: null,
      choiceSecure: null, optOutSecure: null, frames: [], initiators: [], limitedInitiators: false,
      review: { contexts: null, linkedFrom: null, date: null, names: [], links: [], flows: [],
        limited: false, incompleteFields: false, writer: null } },
    document: "entry", control: "none", preferenceControl: false, beforeChoice: null, afterChoice: null, readback: null, successMessage: false,
    before: null, after: null, recipients: [], incompleteNetwork: false, beacons: [], fingerprint: null, notice: null,
    incompleteLinks: false, attributionLinks: null, externalAttributionLinks: null,
    observed: {
      role: "page", page: 1, status: 403, region: null, needsConsent: null, bannerVisible: null, gpc: null, dnt: null,
      before: null, after: null, choice: null, save: null, confirmed: null, scroll: null, bottom: false, duration: 50,
      paymentLinks: null, taggedLinks: null, matchedLinks: null, paymentOpened: false, promises: [], requestsSeen: 0,
      requests: [], gaps: ["navigation"]
    }
  };
  return {
    location: { placement: null, before: null, after: null },
    intent, origin: intent.origin, startedAt: "2026-12-01T00:00:00.000Z", chromium: "150.0.0.0", elapsed: 65,
    discovery: [{ path: "/", visit }], related: null, profiles: [], stop: "entry-unavailable"
  };
}

// Exercise the production parser with an independent, throwaway Node signer.
// No scanner keys or private fixture key material are written to disk.
export function testIssuer() {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const { x, y } = publicKey.export({ format: "jwk" });
  const point = Buffer.concat([Buffer.of(4), Buffer.from(x, "base64url"), Buffer.from(y, "base64url")]);
  const key = { algorithm: "ECDSA-P256-SHA256", publicKey: point.toString("hex"), sha256: createHash("sha256").update(point).digest("hex") };
  const prove = claim => ({ publicKey: key.publicKey,
    signature: sign("sha256", Buffer.from(canonicalJsonV3(claim)), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("hex") });
  return { key, prove };
}

export function responseFixture(intent, evidence, issuer) {
  const file = evidence ? { ...evidence, intent } : stopped(intent);
  const rows = [
    ...file.discovery.map(({ visit, path }) => ({ visit, path, phase: "discovery", variant: "default", round: 1 })),
    ...file.profiles.flatMap(p => p.visits.map(visit => ({ visit, phase: "experiment", variant: p.variant, round: p.round })))
  ];
  const hash = value => createHash("sha256").update(canonicalJsonV3(value)).digest("hex");
  const { origin, startedAt, chromium, elapsed, related, stop } = file;
  let previous = hash(intent);
  const frames = [{ begin: intent.requestId }];
  for (const [i, { visit, path, phase, variant, round }] of rows.entries()) {
    const step = { phase, variant, round, role: visit.observed.role, document: visit.document, number: i + 1 };
    const capture = { origin, startedAt, chromium, elapsed, related: phase === "discovery" ? null : related, path: path ?? null, visit };
    const chain = hash({ previous, step, capture });
    frames.push({ progress: step }, { capture, chain });
    previous = chain;
  }
  const end = { elapsed, related, stop, sha256: hash(file), ...(file.location && { location: file.location }) };
  if (issuer) {
    const claim = { version: "sbl-investigation-receipt/1", study: intent.version, deployment: "c".repeat(40),
      startedAt, scopeSha256: hash(intent), evidenceSha256: end.sha256 };
    frames.push({ end, claim }, { proof: issuer.prove(claim) });
  } else frames.push({ end });
  return frames.map(item => JSON.stringify(item)).join("\n") + "\n";
}

// Watch the browser itself so a write cleared before the final assertion
// still fails the Chromium smoke test. Keep only a count, never keys or values.
export async function watchWebStorage(page) {
  const session = await page.context().newCDPSession(page);
  let writes = 0;
  session.on("DOMStorage.domStorageItemAdded", () => writes++);
  session.on("DOMStorage.domStorageItemUpdated", () => writes++);
  await session.send("DOMStorage.enable");
  return async () => {
    assert.deepEqual(await page.evaluate(() => [localStorage.length, sessionStorage.length]), [0, 0]);
    assert.equal(writes, 0, "unexpected Web Storage write during a scan or investigation");
  };
}

export async function checkOnline(browser, baseUrl, api, accessibility, evidence) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  const page = await context.newPage();
  const assertNoWrites = await watchWebStorage(page);
  const failures = [];
  page.on("pageerror", () => failures.push("uncaught script error"));
  page.setDefaultTimeout(12_000);
  let starts = 0, checks = 0, keyRequests = 0;
  const issuer = testIssuer(), other = testIssuer();
  let mode = "ready";
  const external = [];
  const button = name => page.getByRole("button", { name, exact: true });
  const width = async () => assert.ok(await page.evaluate(() => Math.max(document.body.scrollWidth, document.documentElement.scrollWidth) <= innerWidth + 1), "investigation overflow");
  const save = async (name) => {
    const pending = page.waitForEvent("download");
    await button(name).click();
    return readFile(await (await pending).path());
  };
  const open = async (buffer, name = "Open report") => {
    const pick = page.waitForEvent("filechooser");
    await button(name).click();
    await (await pick).setFiles({ name: "synthetic.json", mimeType: "application/json", buffer });
  };
  const warnsOnLeave = () => page.evaluate(() =>
    !window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
  const focusedError = () => page.waitForFunction(() => document.activeElement?.getAttribute("role") === "alert");
  let continueRequest;
  const slow = new Promise(resolve => { continueRequest = resolve; });
  try {
    await context.route("**/*", async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin === new URL(baseUrl).origin) return route.continue();
      if (url.hostname === "challenges.cloudflare.com" && url.pathname.endsWith("/api.js")) {
        checks++;
        return route.fulfill({
          contentType: "application/javascript",
          body: 'window.turnstile={render:(el,opts)=>{setTimeout(()=>opts.callback("local-only"),5);return "widget"},reset(){},remove(){}}'
        });
      }
      if (url.href === api + "/.well-known/sitebehavior-investigation-key.json" && request.method() === "GET") {
        keyRequests++;
        assert.equal(request.headers().cookie, undefined);
        assert.equal(request.headers().referer, undefined);
        return route.fulfill({ headers: { "Access-Control-Allow-Origin": "*" },
          json: keyRequests === 1 ? other.key : issuer.key });
      }
      if (url.href === api + "/api/v3/investigate" && request.method() === "POST") {
        starts++;
        const { turnstileToken, ...intent } = request.postDataJSON();
        assert.equal(intent.version, "sbl-online/11");
        assert.equal(intent.origin, "https://example.org");
        assert.ok(intent.authorized);
        assert.equal(intent.choices, mode === "ready");
        assert.equal(intent.markers, mode === "ready");
        if (checks) assert.equal(turnstileToken, "local-only");
        assert.equal(request.headers().cookie, undefined);
        assert.equal(request.headers().referer, undefined);
        if (mode === "busy") return route.fulfill({ status: 503, headers: {
          "Access-Control-Allow-Origin": new URL(baseUrl).origin,
          "Access-Control-Expose-Headers": "Retry-After", "Retry-After": "120"
        } });
        if (mode === "hold") await slow;
        const content = responseFixture(intent, evidence, issuer);
        return route.fulfill({
          headers: { "Access-Control-Allow-Origin": new URL(baseUrl).origin },
          contentType: "application/x-ndjson; charset=utf-8",
          body: mode === "invalid" ? content.replace('"chromium":"', '"chromium":"1') : content
        }).catch(() => { });
      }
      external.push(url.hostname);
      return route.abort();
    });
    await page.goto(baseUrl + "/investigate/live/#review=refusal", { waitUntil: "networkidle" });
    await page.getByText(/Proposed question/).waitFor();
    assert.equal(new URL(page.url()).hash, "");
    assert.equal(await page.getByLabel("Public website", { exact: true }).inputValue(), "");
    assert.equal(await page.getByRole("checkbox", { checked: true }).count(), 0);
    assert.ok(await button("Start investigation").isDisabled());
    assert.equal(starts + checks, 0);
    await width();
    await accessibility(page, "review a proposed study");
    const topic = page.getByLabel("Choose a question (optional)");
    await topic.selectOption("refusal");
    await page.getByText(/What continues after a refusal/).waitFor();
    assert.equal(await page.getByRole("checkbox", { checked: true }).count(), 0);
    await page.goto(baseUrl + "/investigate/", { waitUntil: "networkidle" });
    const search = page.getByLabel("Find evidence for a website");
    await search.fill("http://example.org");
    await search.press("Enter");
    await button("Review a new investigation").click();
    await page.waitForURL("**/investigate/live/");
    assert.equal(await page.getByLabel("Public website", { exact: true }).inputValue(), "http://example.org");
    assert.ok(await page.getByRole("checkbox", { name: /Test supported refusals/ }).isDisabled());
    await button("Observe only, without refusals or markers").click();
    await page.getByText(/Up to 25 visits/).waitFor();
    assert.ok(await button("Start investigation").isDisabled());
    assert.equal(starts + checks, 0);
    await page.goto(baseUrl + "/investigate/", { waitUntil: "networkidle" });
    await search.fill("https://secret@example.org/account");
    await button("Investigate online").click();
    await page.getByText(/Enter a public domain only/).waitFor();
    await search.fill("example.org");
    await button("Investigate online").click();
    await page.waitForURL("**/investigate/live/");
    const input = page.getByLabel("Public website", { exact: true });
    assert.equal(await input.inputValue(), "https://example.org");
    assert.equal(starts, 0);
    assert.equal(checks, 0);
    assert.ok(await button("Start investigation").isDisabled());
    await width();
    await page.getByText(/If the scanner revision changes/).waitFor();
    await accessibility(page, "online permissions");
    const permission = page.getByRole("checkbox", { name: /permission to test/ });
    const choices = page.getByRole("checkbox", { name: /Test supported refusals/ });
    const markers = page.getByRole("checkbox", { name: /random URL markers/ });
    const repeat = page.getByRole("checkbox", { name: /Prioritize repetition/ });
    const usOnly = page.getByRole("checkbox", { name: /Require a US scanner/ });
    assert.equal(await page.getByRole("checkbox", { checked: true }).count(), 0);
    await page.getByText(/Up to 25 visits/).waitFor();
    await permission.check();
    await choices.check();
    assert.ok(!await permission.isChecked());
    await markers.check();
    await permission.check();
    await topic.selectOption("policy");
    await page.getByText(/Does a notice describe the activity/).waitFor();
    assert.ok(!await permission.isChecked() && !await markers.isChecked() && !await choices.isChecked());
    assert.equal(await input.inputValue(), "https://example.org");
    await choices.check();
    await markers.check();
    await permission.check();
    await usOnly.check();
    assert.ok(!await permission.isChecked());
    assert.ok(await button("Start investigation").isDisabled());
    await usOnly.uncheck();
    await permission.check();
    await repeat.check();
    assert.ok(!await permission.isChecked());
    await repeat.uncheck();
    await permission.check();
    await markers.uncheck();
    assert.ok(!await permission.isChecked());
    assert.ok(await button("Start investigation").isDisabled());
    await markers.check();
    await permission.check();
    await input.fill("example.net");
    assert.ok(!await markers.isChecked() && !await choices.isChecked());
    assert.ok(!await permission.isChecked());
    assert.ok(await button("Start investigation").isDisabled());
    assert.equal(starts, 0);
    await input.fill("example.org");
    await choices.check();
    await markers.check();
    if (evidence?.intent.repeat) await repeat.check();
    await permission.check();
    await button("Start investigation").click();
    const report = page.getByRole("article", { name: "Investigation report", exact: true });
    await report.waitFor();
    assert.equal(starts, 1);
    if (challengeRequired(api)) assert.ok(checks > 0, "online investigation did not load its required browser challenge");
    if (!evidence) {
      await report.getByRole("paragraph").filter({ hasText: /No comparative finding is available/ }).waitFor();
      assert.equal(await page.getByRole("table").count(), 0);
    }
    await width();
    await accessibility(page, "online investigation result");
    await page.emulateMedia({ media: "print" });
    assert.ok(await report.getByRole("heading", { level: 2 }).first().isVisible());
    assert.ok(await report.getByText(/Printed selection/).isVisible());
    assert.equal(await button("Save report").count(), 0);
    await page.emulateMedia({ media: "screen" });
    assert.equal(await button("Start a private case").count(), 0, "no private file controls on the bot-check page");
    assert.equal(await page.locator("input[type=file]").count(), 0);
    assert.ok(await warnsOnLeave());
    assert.equal(await page.getByRole("link", { name: "Investigation desk (new tab)" }).first().getAttribute("target"), "_blank");
    const note = await save("Save report");
    assert.ok(await warnsOnLeave(), "the written summary cannot replace the evidence");
    let protectedReport = false;
    page.once("dialog", async dialog => {
      protectedReport = dialog.type() === "confirm" && dialog.message().includes("evidence JSON");
      await dialog.dismiss();
    });
    await button("Clear and start over").click();
    assert.ok(protectedReport && await report.isVisible());
    const data = await save("Save evidence JSON");
    assert.ok(await warnsOnLeave(), "a requested download can be blocked or cancelled");
    protectedReport = false;
    page.once("dialog", async dialog => {
      protectedReport = dialog.type() === "confirm" && dialog.message().includes("evidence JSON");
      await dialog.dismiss();
    });
    await button("Clear and start over").click();
    assert.ok(protectedReport && await report.isVisible());
    const saved = page.getByRole("checkbox", { name: /I checked that the evidence JSON was saved/ });
    await saved.check();
    assert.equal(await warnsOnLeave(), false);
    await saved.uncheck();
    assert.ok(await warnsOnLeave());
    await saved.check();
    const digest = JSON.parse(data.toString()).sha256;
    assert.ok(note.includes(digest));
    await page.getByText("Check evidence integrity", { exact: true }).click();
    const expected = page.getByLabel("Expected evidence SHA-256");
    await expected.fill("0".repeat(64));
    await page.getByText(/Digest mismatch/).waitFor();
    await expected.fill(digest);
    await page.getByText("Digest matches.", { exact: true }).waitFor();
    assert.equal(keyRequests, 0);
    const pin = page.getByLabel("Trusted public key SHA-256 for an offline check");
    await pin.fill(other.key.sha256.slice(0, 20));
    await page.getByText("Enter a complete SHA-256 digest.").waitFor();
    await pin.fill(other.key.sha256);
    await page.getByText("Key fingerprint mismatch.").waitFor();
    await pin.fill(issuer.key.sha256.match(/../g).join(":"));
    await page.getByText("Signature matches the supplied key fingerprint.").waitFor();
    if (api.startsWith("https://")) {
      await button("Check scanner key").click();
      await page.getByText(/Different key/).waitFor();
      await button("Check scanner key").click();
      await page.getByText("Signature matches the published scanner key.").waitFor();
      assert.equal(keyRequests, 2);
    }
    await accessibility(page, "online verification");
    await page.getByText("Check evidence integrity", { exact: true }).click();
    if (evidence) {
      const filter = page.getByLabel("Inspect one request format and destination");
      await filter.selectOption({ index: 1 });
      const table = page.getByRole("region", { name: "Visits by condition" });
      assert.equal(await table.getByRole("columnheader").count(), 2);
      if (evidence.related) {
        await table.getByText(/Both pages · Visits with a match/).waitFor();
        const count = await table.getByRole("row").count();
        await page.getByRole("button", { name: /^Second page ·/ }).click();
        await table.getByText(/Second page · Visits with a match/).waitFor();
        assert.ok(await table.getByRole("row").count() < count);
      }
      await filter.selectOption({ index: 0 });
      assert.ok(await table.getByRole("columnheader").count() > 2);
      await page.getByText("Inspected documents and coverage", { exact: true }).click();
      await page.getByText(/Normalized text SHA-256/).first().waitFor();
    }
    await page.setViewportSize({ width: 360, height: 800 });
    await width();
    await page.emulateMedia({ colorScheme: "dark" });
    await accessibility(page, "online result on a dark phone");
    for (const [label, id] of [["Quick answers", "investigation-answers"], ["Site statements", "site-statements"], ["All findings", "report-findings"], ["Next steps", "report-next"]]) {
      await button(label).click();
      assert.equal(await page.evaluate(() => document.activeElement.id), id);
    }
    await page.getByRole("button", { name: /^Inspect (?:P|D)/ }).first().click();
    await page.getByRole("heading", { name: /Visit evidence ·/ }).waitFor();
    await page.waitForFunction(() => document.activeElement?.matches("h3") && /Visit evidence/.test(document.activeElement.textContent));
    await width();
    await button("Back to finding").click();
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label")?.startsWith("Inspect "));
    await button("Clear and start over").click();
    assert.equal(await input.inputValue(), "");
    // Clearing a result remounts the form. Focus must survive that
    // transition without another click or carrying over authorization.
    assert.ok(await input.evaluate(el => el.matches(":enabled:focus")), "the new website field did not receive focus on reset");
    assert.equal(await permission.isChecked(), false);
    assert.ok(await button("Start investigation").isDisabled());
    await width();
    mode = "invalid";
    await input.fill("example.org");
    await page.getByRole("checkbox", { name: /permission to test/ }).check();
    await button("Start investigation").click();
    await page.getByText(/evidence could not be verified/).waitFor();
    await focusedError();
    assert.equal(await warnsOnLeave(), false);
    mode = "busy";
    await permission.check();
    await button("Start investigation").click();
    await page.getByText(/busy.*2 minutes/).waitFor();
    await focusedError();
    assert.equal(await report.count(), 0);
    mode = "hold";
    await page.getByRole("checkbox", { name: /permission to test/ }).check();
    await button("Start investigation").click();
    await button("Stop investigation").waitFor();
    assert.ok(await warnsOnLeave());
    await button("Stop investigation").click();
    continueRequest();
    await page.getByText(/requested cancellation/).waitFor();
    await focusedError();
    assert.equal(await warnsOnLeave(), false);
    assert.equal(await report.count(), 0);
    const before = starts;
    await assertNoWrites();
    await page.goto(baseUrl + "/investigate/", { waitUntil: "networkidle" });
    const requests = [];
    context.on("request", r => requests.push(r.resourceType()));
    await context.setOffline(true);
    if (evidence) {
      await checkPassage({ page, evidence, open, width, save, button, accessibility });
      await button("Clear all").click();
      await checkScopeHistory({ page, open, width, save, button, accessibility });
      await checkFieldExample({ page, open, width, save, button, accessibility });
    }
    await open(data);
    await report.waitFor();
    await page.getByText(/Imported evidence/).first().waitFor();
    await page.getByText(/Signed receipt included/).waitFor();
    await width();
    for (let i = 0; i < 2; i++) {
      await page.getByRole("button", { name: /^Inspect (?:P|D)/ }).first().click();
      await button("Back to finding").click();
      assert.equal(await button("Start a private case").count(), 1, "case controls stay unique after reviewing the evidence");
      assert.equal(await page.locator("#site-statements").count(), 1, "one document review per imported study");
    }
    await button("Start a private case").click();
    await page.getByRole("heading", { name: /Private case/ }).waitFor();
    await page.getByText(/Automatic comparisons require the same signed scanner revision/).waitFor();
    await page.getByText("Add a note, source or custody record").click();
    const draft = page.getByLabel("Private entry");
    const longDraft = "x".repeat(1200) + " end";
    await draft.fill(longDraft);
    await page.getByText(/whole draft is still here/).waitFor();
    assert.equal(await draft.inputValue(), longDraft);
    assert.ok(await button("Append entry").isDisabled());
    await draft.fill("Never export this note · hidden-marker");
    await page.emulateMedia({ media: "print" });
    assert.ok(await page.getByRole("heading", { name: /Private case/ }).isVisible());
    assert.ok(await page.getByText(/Original file SHA-256/).first().isVisible());
    assert.equal(await draft.isVisible(), false);
    await page.emulateMedia({ media: "screen" });
    assert.ok(await button("Save private case").isDisabled());
    assert.ok(await button("Add a later study").isDisabled());
    assert.ok(await page.getByLabel("Study to review").isDisabled());
    let protectedDraft = false;
    page.once("dialog", async dialog => {
      protectedDraft = dialog.type() === "confirm" && dialog.message().includes("unsaved case");
      await dialog.dismiss();
    });
    await button("Clear all").click();
    assert.ok(protectedDraft);
    assert.match(await page.getByLabel("Private entry").inputValue(), /hidden-marker/);
    await button("Append entry").click();
    await page.getByText(/Added to the local history/).waitFor();
    await page.getByText("Preview a redacted copy").click();
    const brief = await save("Save counts only");
    assert.doesNotMatch(brief.toString(), /hidden-marker|example\.org|[0-9a-f]{64}|https?:/i);
    const privateCase = await save("Save private case");
    assert.equal(JSON.parse(privateCase.toString()).originals[0], data.toString());
    assert.ok(privateCase.includes("hidden-marker"));
    await open(Buffer.from("{}"), "Verify downloaded case");
    await page.getByText(/copy does not match/).waitFor();
    await open(privateCase, "Verify downloaded case");
    await page.getByText("Saved file matches the current case.").waitFor();
    await width();
    await accessibility(page, "private investigation case");
    await open(data, "Add a later study");
    await page.getByText(/existing case was kept/).waitFor();
    await page.getByText("Saved file matches the current case.").waitFor();
    await button("Clear all").click();
    await open(privateCase, "Open private case");
    await page.getByText(/Check history · 3 entries/).click();
    await page.getByText(/hidden-marker/).waitFor();
    const checkpoint = (await save("Save checkpoint")).toString().trim();
    assert.equal(checkpoint, JSON.parse(privateCase).checkpoint);
    await page.getByLabel("Independent case checkpoint").fill(checkpoint);
    await page.getByText("Checkpoint matches this edition.").waitFor();
    assert.ok((await save("Save exact original")).equals(data));
    await open(data, "Add a later study");
    await page.getByText(/existing case was kept/).waitFor();
    await button("Read selected report").click();
    await report.waitFor();
    await report.getByText("What happened?", { exact: true }).first().click();
    await report.locator("summary:visible").filter({ hasText: /Evidence references/ }).first().click();
    await report.locator("code:visible").filter({ hasText: /^\/evidence\// }).first().waitFor();
    const copy = report.locator("summary").filter({ hasText: /Prepare a copy for review/ });
    await copy.click();
    const modeSelector = report.getByLabel("Information to include");
    assert.equal(await modeSelector.inputValue(), "reduced");
    await button("Preview JSON").click();
    const preview = report.getByLabel("Copy preview");
    const minimal = await save("Save reduced JSON copy");
    assert.equal(minimal.toString(), await preview.textContent());
    assert.doesNotMatch(minimal.toString(), /example\.org|hidden-marker|[a-f0-9]{64}/);
    assert.equal(JSON.parse(minimal).studies[0].source, null);
    await modeSelector.selectOption("cited");
    assert.equal(await preview.count(), 0);
    await button("Preview JSON").click();
    const full = await save("Save cited JSON copy");
    assert.equal(full.toString(), await preview.textContent());
    const study = JSON.parse(full).studies[0];
    assert.equal(study.originalSha256, createHash("sha256").update(data).digest("hex"));
    assert.equal(study.source.evidenceSha256, digest);
    assert.ok(study.questions.length >= 6);
    assert.ok(!full.includes("hidden-marker"));
    await button("Preview Markdown").click();
    const reading = await save("Save cited Markdown copy");
    assert.ok(reading.includes(digest) && !reading.includes("hidden-marker"));
    await width();
    await accessibility(page, "private findings copy");
    await copy.click();
    await preview.waitFor({ state: "detached" });
    await copy.click();
    assert.equal(await modeSelector.inputValue(), "reduced");
    await width();
    if (evidence) {
      // Use the same throwaway signer, a new intent and a later study.
      // The context stays offline, including while verifying both originals.
      const later = JSON.parse(data.toString());
      // One responding domain in each round. Only its identity changes.
      const home = later.evidence.profiles[0].visits[0];
      assert.equal(home.recipients[0].site, "example.net");
      assert.equal(home.observed.requests[1].destination, "example.net");
      home.recipients[0].site = home.observed.requests[1].destination = "example.com";
      later.evidence.startedAt = "2026-01-02T00:00:00.000Z";
      later.evidence.intent.requestId = later.evidence.intent.requestId === "2".repeat(32) ? "3".repeat(32) : "2".repeat(32);
      const hash = value => createHash("sha256").update(canonicalJsonV3(value)).digest("hex");
      later.sha256 = hash(later.evidence);
      Object.assign(later.receipt.claim, { startedAt: later.evidence.startedAt,
        scopeSha256: hash(later.evidence.intent), evidenceSha256: later.sha256 });
      later.receipt.proof = issuer.prove(later.receipt.claim);
      await open(Buffer.from(JSON.stringify(later)), "Add a later study");
      const settings = page.locator("details").filter({ has: page.locator("summary").filter({ hasText: /Compare the browser/ }) });
      await settings.locator("summary").click();
      assert.equal(await settings.getByText(/Desktop Chromium 150\.0\.0\.0/).count(), 2);
      assert.equal(await settings.getByText(/US-CA at both checks/).count(), 2);
      assert.equal(await settings.getByText(/Signed revision/).count(), 2);
      const series = page.locator("details").filter({ has: page.locator("summary").filter({ hasText: /setting vary across four visits/ }) });
      await series.locator("summary").click();
      assert.equal(await series.getByText(/Spread · 0$/).count(), 6);
      await series.getByText(/Round 1 · 0 in both\. Earlier only · example\.net\. Later only · example\.com/).waitFor();
      assert.equal(await series.getByText(/Neither study recorded a third-party/).count(), 2);
      assert.equal(await series.getByText(/Differences from default/).count(), 4);
      await width();
      await accessibility(page, "four matched visits per setting");
      const updated = await save("Save private case");
      await open(updated, "Verify downloaded case");
      await page.getByText("Saved file matches the current case.").waitFor();
    }
    await button("Clear all").click();
    await open(Buffer.from(privateCase.toString().replace("hidden-marker", "tampered-marker")), "Open private case");
    await page.getByText(/Could not verify the case/).waitFor();
    assert.equal(await page.getByText(/tampered-marker/).count(), 0);
    await button("Clear all").click();
    const invalid = JSON.parse(data.toString());
    invalid.receipt.claim.deployment = "f".repeat(40);
    await open(Buffer.from(JSON.stringify(invalid)));
    await page.getByText(/Could not verify this online evidence file/).waitFor();
    await open(data, "Open private case");
    await page.getByText(/Choose Open report to verify/).waitFor();
    await open(privateCase);
    await page.getByText(/Choose Open private case to verify/).waitFor();
    assert.equal(await report.count(), 0);
    // A missing browser capability cannot turn a signed file into an
    // unsigned one or send a private study to the scanner for verification.
    await page.evaluate(() => { Object.defineProperty(crypto, "subtle", { value: undefined, configurable: true }); });
    await open(data);
    await page.getByText(/This browser cannot verify signed evidence here/).waitFor();
    assert.equal(await report.count(), 0);
    await page.evaluate(() => { Reflect.deleteProperty(crypto, "subtle"); });
    assert.equal(starts, before);
    assert.deepEqual(requests, []);
    assert.deepEqual(external, []);
    assert.deepEqual(failures, []);
    await assertNoWrites();
  } finally {
    continueRequest();
    await context.close();
  }
}

// Derive a new unsigned fixture, never change the recorded v7 file. Match
// the actual entry document in both page orders, including the third pair.
export function passageFixture(evidence) {
  const file = structuredClone(evidence);
  const hash = text => createHash("sha256").update(text).digest("hex");
  file.intent.version = "sbl-online/10";
  const doc = file.discovery[1].visit;
  const q = doc.notice.statements[0];
  q.quote = q.quote.replace("on the website.", "on the site.");
  assert.ok(q.quote.endsWith("on the site."));
  doc.notice.sha256 = doc.detail.clauses[0].sha256 = hash(q.quote);
  for (const { visits, variant } of file.profiles) {
    if (variant !== "default" && variant !== "dnt") continue;
    const v = visits.find(v => v.document === "entry");
    v.detail.review.flows.push({
      site: "googletagmanager.com", position: ++v.observed.requestsSeen, script: true, route: "google-ads-tag",
      status: 200, method: "GET", started: 200, pageMatch: false, setsAnalytics: false, fields: []
    });
  }
  return { evidence: file, sha256: hash(canonicalJsonV3(file)) };
}

async function checkPassage({ page, evidence, open, width, save, button, accessibility }) {
  const zoom = page.viewportSize();
  const file = passageFixture(evidence);
  await open(Buffer.from(JSON.stringify(file)));
  await button("Site statements").press("Enter");
  await page.waitForFunction(() => document.activeElement?.id === "site-statements");
  const article = page.locator('[id="passage-D2.1"]');
  const status = article.getByRole("status");
  await article.getByText("Browser observation recorded", { exact: true }).waitFor();
  await article.getByText("Inspect the supporting row", { exact: true }).press("Enter");
  const direct = article.getByRole("region", { name: "Supporting row for statement-D2.1" });
  assert.equal(JSON.parse(await direct.innerText()).route, "google-ads-tag");
  await article.getByText("/evidence/profiles/2/visits/0/detail/review/flows/0", { exact: true }).first().waitFor();
  await article.getByText("Review or challenge this comparison", { exact: true }).press("Enter");
  const reason = article.getByLabel("Reason to withhold this reading");
  // A single arrow can open a native menu without committing a choice.
  await reason.focus();
  await page.keyboard.type("Another");
  assert.equal(await reason.inputValue(), "scope");
  assert.match(await status.innerText(), /Inconclusive.*Investigator objection.*Another page/);
  await reason.selectOption("");
  assert.match(await status.innerText(), /Browser observation recorded/);
  const copy = page.getByLabel("Policy text", { exact: true });
  await page.getByText("Check a policy copy against the recorded text", { exact: true }).press("Enter");
  await copy.fill(file.evidence.discovery[1].visit.notice.statements[0].quote);
  await button("Check text").press("Enter");
  await page.getByText(/Verified passage anchors · statement-D2.1/).waitFor();
  await copy.fill("withheld-private-fixture");
  await button("Check text").press("Enter");
  assert.match(await status.innerText(), /Inconclusive.*supplied copy/);
  for (const w of [1280, 320]) {
    await page.setViewportSize({ width: w, height: 800 });
    await width();
    await accessibility(page, "offline passage review at " + w + "px");
  }
  const challenge = article.getByText("Review or challenge this comparison", { exact: true });
  await challenge.press("Enter"); // Closed disclosures are expanded again by the print stylesheet.
  await page.emulateMedia({ media: "print" });
  assert.equal(await copy.isVisible(), false);
  assert.equal(await reason.locator("..").isVisible(), false);
  assert.equal(await article.getByText(/Your objection appears in the report/).isVisible(), false);
  assert.equal(await article.evaluate(el => getComputedStyle(el).breakInside), "avoid");
  assert.ok(await status.isVisible() && await direct.isVisible());
  assert.ok(await article.getByText(/Normalized document SHA-256/).isVisible());
  await page.emulateMedia({ media: "screen" });
  const exported = (await save("Save report")).toString();
  assert.doesNotMatch(exported, /withheld-private-fixture/);
  assert.match(exported, /Comparison paused. The supplied copy/);
  assert.deepEqual(JSON.parse((await save("Save evidence JSON")).toString()), file);
  await button("Clear copy and result").press("Enter");
  assert.equal(await copy.inputValue(), "");
  assert.match(await status.innerText(), /Browser observation recorded/);
  await page.setViewportSize(zoom);
}

async function checkMenuText(control) {
  const result = await control.evaluate(select => {
    const style = getComputedStyle(select);
    const canvas = document.createElement("canvas").getContext("2d");
    canvas.font = style.fontWeight + " " + style.fontSize + " " + style.fontFamily;
    const available = select.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    return [...select.options].filter(option => canvas.measureText(option.text).width > available)
      .map(option => option.value);
  });
  assert.deepEqual(result, [], "Choice labels must fit inside the closed menu");
}

// Exercise the published direct notice offline. Report copies carry
// decisions while selected private text stays in the case.
export async function checkScopeHistory({ page, open, save, width, button, accessibility }) {
  const size = page.viewportSize();
  const source = name => readFile(new URL("../public/verification/" + name, import.meta.url));
  const raw = await source("policy-direct-v11.json");
  const { notice } = JSON.parse(await source("review-controls-v11.json")).examples[0];
  const title = page.locator('[id="passage-D2.2"]');
  const status = title.getByRole("status");
  const record = title.getByText("Review or challenge this comparison", { exact: true });
  const choose = title.getByLabel("Reason to withhold this reading");
  const copy = page.getByLabel("Policy text", { exact: true });
  const preview = page.getByLabel("Copy preview", { exact: true });
  async function cited() {
    await page.locator("summary").filter({ hasText: /Prepare a copy for review/ }).click();
    await page.getByLabel("Information to include").selectOption("cited");
    await button("Preview JSON").click();
    await preview.waitFor();
    return preview.textContent();
  }

  await open(raw);
  await button("Site statements").press("Enter");
  await status.waitFor();
  assert.match(await status.innerText(), /Scope not checked/);
  assert.doesNotMatch((await save("Save report")).toString(), /Possible conflict/);
  await record.press("Enter");
  await choose.selectOption("scope");
  assert.match((await save("Save report")).toString(), /Investigator objection/);
  await button("Start a private case").click();
  await page.getByRole("heading", { name: /Private case/ }).waitFor();
  assert.match(await status.innerText(), /Another page, product or audience/);
  await record.press("Enter");
  assert.equal(await title.getByText("Confirm scope for this passage").count(), 0);
  await page.getByText("Check a policy copy against the recorded text", { exact: true }).press("Enter");
  await copy.fill(notice);
  await button("Check text").press("Enter");
  await button("Keep this copy in the private case").click();
  await title.getByRole("button", { name: "Confirm scope for this passage" }).click();
  assert.match(await status.innerText(), /Possible conflict.*Investigator confirmed/);
  assert.match(await cited(), /Possible conflict/);
  await copy.fill("different-private-copy");
  await button("Check text").click();
  assert.equal(await preview.count(), 0);
  assert.doesNotMatch((await save("Save report")).toString(), /Possible conflict|different-private-copy/);
  await button("Clear copy and result").click();
  assert.match(await status.innerText(), /Possible conflict/);
  await choose.selectOption("exception");
  assert.equal(await choose.evaluate(e => document.getElementById(e.getAttribute("aria-describedby"))?.innerText),
    "An exception or date may change the meaning");
  await title.getByRole("button", { name: "Record objection" }).click();
  assert.match(await status.innerText(), /Inconclusive.*exception or date/);
  const exported = await cited();
  assert.match(exported, /Investigator objection/);
  assert.doesNotMatch(exported, /Possible conflict|All requests stay in the local test/);

  await page.getByText("Check a passage you choose", { exact: true }).press("Enter");
  const selected = page.getByLabel("Highlight a passage in the matched text");
  await selected.focus();
  await selected.press("ControlOrMeta+a");
  await selected.press("ArrowRight");
  for (const _ of "local test.") await selected.press("Shift+ArrowLeft");
  const question = page.getByLabel("Question about these visits");
  await question.selectOption("records");
  assert.match(await question.evaluate(e => document.getElementById(e.getAttribute("aria-describedby"))?.innerText),
    /identity beyond browser evidence/);
  await button("Check selection and add to case").press("Enter");
  await page.getByText(/Selected by the investigator from entry/).waitFor();
  const manual = page.locator("article").filter({ hasText: "Selected by the investigator from entry" }).last();
  assert.match(await manual.innerText(), /local test\./);
  await manual.getByRole("heading", {level: 3, name: /Entry 6/}).waitFor();
  for (const w of [1280, 320]) {
    await page.setViewportSize({ width: w, height: 800 });
    await width();
    await checkMenuText(question);
    await checkMenuText(choose);
    await accessibility(page, "selected passage at " + w + "px");
  }
  await page.emulateMedia({ media: "print" });
  assert.equal(await manual.isVisible(), false);
  assert.equal(await copy.isVisible(), false);
  await page.emulateMedia({ media: "screen" });
  assert.deepEqual(await save("Save exact original"), raw);
  const saved = await save("Save private case");
  const history = JSON.parse(saved);
  assert.equal(history.schema, "sbl-case/3");
  assert.deepEqual(history.log.map(e => e.action), ["original","review","snapshot","review","review","selection"]);
  await open(saved, "Verify downloaded case");
  await page.getByText("Saved file matches the current case.").waitFor();
  await button("Clear all").click();
  await open(saved, "Open private case");
  await button("Read selected report").click();
  await status.waitFor();
  assert.match(await status.innerText(), /Inconclusive.*Investigator objection.*exception or date/);
  assert.doesNotMatch(await status.innerText(), /You questioned/);
  await page.getByText("Check a policy copy against the recorded text", { exact: true }).press("Enter");
  await copy.fill("a separate private note");
  await button("Check text").click();
  assert.match(await status.innerText(), /Investigator objection.*exception or date/);
  await button("Clear copy and result").click();
  const reopened = (await save("Save report")).toString();
  assert.doesNotMatch(reopened, /Possible conflict|All requests stay in the local test/);
  assert.match(reopened, /Investigator objection/);
  await page.getByText("Check a passage you choose", { exact: true }).press("Enter");
  await page.getByText(/Selected by the investigator from entry/).waitFor();

  // The combined download must use the same decision as the active report.
  // A new, distinct intent makes this a second unsigned local fixture.
  await record.press("Enter");
  await title.getByRole("button", { name: "Confirm scope for this passage" }).click();
  const later = JSON.parse(await source("policy-qualified-v11.json"));
  later.evidence.intent.requestId = "2".repeat(32);
  later.sha256 = createHash("sha256").update(canonicalJsonV3(later.evidence)).digest("hex");
  await open(Buffer.from(JSON.stringify(later)), "Add a later study");
  const group = page.getByRole("region", { name: "Private case", exact: true });
  const all = group.locator("summary").filter({ hasText: "Prepare a copy for review · all 2 studies" });
  await all.waitFor();
  await page.getByLabel("Study to review").selectOption("0");
  await button("Read selected report").click();
  async function combined() {
    await all.click();
    await group.getByLabel("Information to include").selectOption("cited");
    await group.getByRole("button", { name: "Preview JSON", exact: true }).click();
    return group.getByLabel("Copy preview").textContent();
  }
  assert.match(await combined(), /Possible conflict/);
  await page.getByText("Check a policy copy against the recorded text", { exact: true }).press("Enter");
  await copy.fill("different-private-copy");
  await button("Check text").click();
  assert.equal(await preview.count(), 0);
  const paused = await combined();
  assert.doesNotMatch(paused, /Possible conflict|different-private-copy/);
  assert.match(paused, /Comparison paused/);
  await open(await save("Save private case"), "Verify downloaded case");
  await page.getByText("Saved file matches the current case.").waitFor();
  await button("Clear all").click();
  await page.setViewportSize(size);
}

// Reproduce the displayed example from the archived protocol 11 study.
// The receiver knows the control returned 503. A reader sees only the
// absence of a confirmed 2xx for this request.
export async function checkFieldExample({ page, open, width, save, button, accessibility }) {
  const raw = await readFile(new URL("../public/verification/parameter-shapes-v11.json", import.meta.url));
  await open(raw);
  const question = page.getByText("What did the request fields show, regardless of vendor?", { exact: true });
  const answer = question.locator("..");
  await question.press("Enter");
  assert.match(await answer.innerText(), /45 requests.*36 matched.*27 of those with a 2xx/);
  assert.match(await answer.innerText(), /9 partial reads/);
  await answer.getByText(/Evidence references/).press("Enter");
  const example = answer.getByRole("button", { name: "Open P1.1 · example", exact: true });
  await example.press("Enter");
  const fields = page.getByText("Request fields across vendors · 5 retained", { exact: true }).locator("..");
  const hit = fields.locator("p").filter({ hasText: "Referenced by this finding" });
  await hit.waitFor();
  assert.match(await hit.innerText(), /example\.net.*HTTP 204.*matches the test page address/);
  assert.match(await hit.innerText(), /\/profiles\/0\/visits\/0\/detail\/review\/parameters\/rows\/\d+/);
  assert.match(await fields.innerText(), /no confirmed 2xx.*page-view token/);
  assert.match(await fields.innerText(), /partial read/);
  const initial = page.viewportSize();
  for (const size of [320, 1280]) {
    await page.setViewportSize({ width: size, height: 800 });
    await width();
    await accessibility(page, "request fields at " + size + "px");
  }
  await page.setViewportSize(initial);
  await button("Back to finding").press("Enter");
  assert.equal(await example.evaluate(el => el === document.activeElement), true);
  const report = (await save("Save report")).toString();
  assert.match(report, /9 partial reads/);
  assert.match(report, /no confirmed 2xx/);
  assert.doesNotMatch(report, /fixture-secret|\/not-ok|\/local-metric/);
  await button("Clear all").click();
}

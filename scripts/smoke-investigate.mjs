// Run on the actual static export in a fresh context. Fail on attempted
// requests, including requests the offline browser would have blocked.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { readResponseBytesWithinLimit, withHttpOperationDeadline } from "./http-response.mjs";
import { parseStrictJson } from "../lib/strict-json.ts";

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
      const overflow = await page.evaluate(() => Math.max(document.body.scrollWidth, document.documentElement.scrollWidth) - innerWidth);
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
    await page.getByRole("heading", { name: "Investigate a website", level: 1, exact: true }).waitFor();
    await page.evaluate(() => document.fonts.ready);
    await checkWidth();
    await checkAccessibility(page, "the investigation example");
    await page.emulateMedia({ media: "print" });
    assert.ok(await page.getByRole("region", { name: "Visit investigation" }).isVisible());
    assert.ok(await page.getByText(/Report ID ·/).first().isVisible());
    assert.equal(await button("Open report").count(), 0);
    await page.emulateMedia({ media: "screen" });
    await page.emulateMedia({ colorScheme: "dark" });
    await checkAccessibility(page, "the investigation example in dark mode");
    const before = await storage();
    loaded = true;
    await context.setOffline(true);

    const search = page.getByLabel("Find evidence for a website");
    await search.fill("cdc.gov");
    await search.press("Enter");
    await page.getByText(/separate list that names Google Analytics/).waitFor();
    assert.match(await page.evaluate(() => document.activeElement.textContent), /^Results for cdc.gov/);
    await page.getByText("Verify the original file", {exact:true}).click();
    await open("Check saved copy", Buffer.from("changed"));
    await page.getByText(/Digest mismatch. Check the file/).waitFor();
    const questionList = page.getByRole("navigation", { name: "Questions about cdc.gov" });
    const questionPicker = page.getByRole("combobox", { name: "Choose a question" });
    assert.equal(await questionList.count(), 1);
    assert.equal(await questionPicker.count(), 0, "Hide the narrow-screen picker alongside the desktop list");
    await button("Was there a collection request before the scroll?").click();
    await page.getByText(/first Google Analytics POST during page load, before scrolling/).waitFor();
    await page.getByText(/different clock origins for requests and phases/).waitFor();
    await page.getByText("Inspect 3 source rows", { exact: true }).click();
    await page.getByText("/leadArm/network/48", { exact: true }).first().click();
    await page.getByRole("region", { name: "Source row /leadArm/network/48" }).waitFor();
    await page.getByText("Draft a question or records request").click();
    await page.getByLabel("Intended recipient").selectOption("federal");
    const draft = page.getByRole("group", { name: "Draft text" });
    assert.match(await draft.innerText(), /Department of Health and Human Services/);
    assert.match(await draft.innerText(), /existing records/);
    await checkWidth();
    await checkAccessibility(page, "case evidence and federal request");
    const { items } = JSON.parse(await readFile("lib/v3/cases/publications.json", "utf8"));
    await page.setViewportSize({ width: 320, height: 740 });
    await checkWidth();
    assert.equal(await questionList.count(), 0);
    assert.equal(await questionPicker.count(), 1);
    assert.equal(await questionPicker.inputValue(), "1", "Keep the chosen question across layout changes");
    await checkAccessibility(page, "mobile question picker and federal request in dark mode");
    await page.emulateMedia({ colorScheme: "light" });
    await checkAccessibility(page, "mobile question picker and federal request in light mode");
    await page.emulateMedia({ colorScheme: "dark" });
    await search.fill("medicare.gov");
    await search.press("Enter");
    await page.getByText(/comparison did not test Do Not Track/).waitFor();
    await questionPicker.selectOption("1");
    await page.getByText(/No. The network recording was partial/).waitFor();
    await checkWidth();
    // Curated reviews above are frozen. The following baselines rotate. Read
    // the signal and coverage fields, never a previous release's report IDs.
    let analytics = 0, scroll = 0, partial = 0;
    for (const row of items) {
      const named = row.destinations.filter(d => d.label.startsWith("Google Analytics domain · "));
      const unverifiedScroll = row.visitGaps.includes("scroll");
      const partialCapture = row.networkStatus === "partial";
      if (!named.length && !unverifiedScroll && !partialCapture) continue;
      await search.fill(row.domain);
      await search.press("Enter");
      const heading = page.getByRole("heading", { name: "Public scan of " + row.domain, exact: true });
      await heading.waitFor();
      const article = page.getByRole("article").filter({ has: heading }).last();
      if (unverifiedScroll) {
        await article.getByText(/The planned scroll could not be verified/).waitFor();
        if (row.networkStatus === "complete") assert.equal(await article.getByText(/Network capture was partial/).count(), 0);
        scroll++;
      }
      if (partialCapture) {
        assert.match(row.coverageNote, /Network capture was partial/);
        await article.getByText(row.coverageNote, { exact: true }).waitFor();
        partial++;
      }
      if (named.length) {
        const question = row.questions.find(q => q.topic === "destinations");
        const examples = question.examples.filter(e => named.some(d => d.pointer === e.pointer));
        if (!examples.length) continue;
        await article.getByText("Which outside hosts had successful responses?", { exact: true }).click();
        for (const example of examples) {
          assert.match(example.fact, /^Google Analytics domain · .+ · Request \d+ · .+ · HTTP 2\d\d$/);
          await article.getByRole("listitem").filter({ hasText: example.fact + " · " + example.pointer }).waitFor();
          analytics++;
        }
      }
    }
    for (const [label, count] of Object.entries({ analytics, scroll, partial })) {
      console.log(count ? `PASS current investigation ${label} examples: ${count}` : `SKIP no current ${label} example`);
    }
    await page.setViewportSize({ width: 1280, height: 920 });
    await search.fill("youtube.com");
    await search.press("Enter");
    const banner = page.getByRole("link", { name: "Cookie banner before and after a choice" });
    await banner.waitFor();
    assert.match(await banner.getAttribute("href"), /\/investigate\/actions\/#choices-youtube\.com$/);
    await page.getByText(/Operator statement/).first().waitFor();
    await checkWidth();
    await search.fill("Mozilla.org");
    await button("Find evidence").click();
    await page.getByText("Verify the original file", {exact:true}).click();
    await open("Check saved copy", await readFile("docs/experiments/reference/mozilla.json"));
    await page.getByText("File matches the source used in this review.", {exact:true}).waitFor();
    if (items.some(row => row.domain === "mozilla.org")) {
      await page.getByText(/Public scan of mozilla\.org/).waitFor();
    }
    assert.match(await page.getByRole("link",{name:"Inspect the Mozilla study"}).getAttribute("href"),/\/investigate\/mozilla\/$/);
    assert.equal(await page.getByText("Published example",{exact:true}).count(),0);
    await search.fill("https://private-value:secret@example.org/");
    await button("Find evidence").click();
    await page.getByText(/Enter a public domain only/).waitFor();
    await search.fill("outside-the-index.example.org");
    await button("Find evidence").click();
    await page.getByText(/No matching public scan/).waitFor();
    assert.ok(!await page.locator("a[href*='outside-the-index']").count());
    await button("Clear search").click();
    assert.equal(await search.inputValue(),"");
    await page.getByText("Published example",{exact:true}).waitFor();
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
    const brief=page.getByRole("region",{name:"Privacy findings"});
    await brief.getByText("Was Global Privacy Control visible?",{exact:true}).click();
    await brief.getByRole("button",{name:"Inspect signals →"}).click();
    await page.getByRole("heading",{name:"Consent and privacy signals"}).waitFor();
    await button("Requests").click();
    await brief.locator("summary").filter({hasText:"Evidence and limits"}).click();
    const answersDownload=page.waitForEvent("download");
    await button("Export findings for all visits").click();
    const answers=await readFile(await (await answersDownload).path(),"utf8");
    assert.equal(JSON.parse(answers).sourceSha256,digest);
    assert.equal(JSON.parse(answers).root,"");
    assert.ok(JSON.parse(answers).visits[0].questions.length>=7);
    assert.doesNotMatch(answers,/case-marker|private-value|\.invalid|https?:/i);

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
    const malformed = Buffer.from('{"schemaVersion":3,"schemaVersion":3}');
    for (const [action, failure] of [
      ["Compare another file", "Could not open the comparison"],
      ["Open private case", "Could not verify the case"]
    ]) {
      await open(action, malformed);
      await page.getByRole("alert").filter({ hasText: failure }).filter({ hasText: "previous evidence is still displayed" }).waitFor();
      assert.equal(await page.getByText(/both inputs refer to the same report/).count(), 1);
    }
    await button("Remove comparison").click();
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), "H2");
    await page.setViewportSize({ width: 320, height: 740 });
    await checkWidth();
    await page.getByRole("group", { name: "Requests by start time" }).getByRole("button").first().click();
    await checkWidth();
    await button("↑ Back to requests").click();

    await open("Open report", malformed);
    await page.getByRole("alert").filter({ hasText: "Could not open" }).waitFor();
    assert.equal(await page.getByText("Local report", { exact: true }).count(), 1);
    await open("Open report", bytes);
    await page.getByText(/Opened report for/).waitFor();
    await button("Clear all").click();
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), "H1");
    assert.equal(await page.getByRole("region", { name: "Visit investigation" }).count(), 0);
    // Exercise the same private reader the user gets, not a rendered fixture.
    const journey = await readFile("test-fixtures/consent-journey.json");
    await open("Open report", journey);
    const study = page.getByRole("region", { name:"Journey findings" });
    await study.waitFor();
    await study.locator("summary").filter({hasText:"Did the old analytics cookie accompany a different event ID"}).click();
    await study.getByRole("button", {name:/Profile 1 · Observed/}).click();
    await study.locator('[data-match="true"]').filter({hasText:"service-worker"}).waitFor();
    await checkWidth();
    await checkAccessibility(page, "local consent journey at 320px");
    await page.emulateMedia({ media: "print" });
    assert.ok(await study.getByRole("heading", { name: "Inspect a visit" }).isVisible());
    await page.emulateMedia({ media: "screen" });
    await study.locator("summary").filter({hasText:"Coverage and exports"}).click();
    const reportDownload = page.waitForEvent("download");
    await button("Export Markdown").click();
    const reportText = await readFile(await (await reportDownload).path(), "utf8");
    assert.ok(reportText.startsWith("# Local privacy investigation"));
    assert.match(reportText, /profiles\/0\/visits\/0\/requests\/4/);
    const columns = "| Page | Condition | Analytics or ad pattern | GA4 page view | Mozilla account flow | Stripe POST | Tag Manager script (/gtm.js) |";
    assert.ok(reportText.split("\n").includes(columns));
    // Only the fixed metric header names the path. No visited script can appear in a row.
    assert.doesNotMatch(reportText.replace(columns, ""), /127\.|secretCookie|neverPublish|https?:|[.]js/i);
    const jsonDownload = page.waitForEvent("download");
    await button("Export findings JSON").click();
    const exported = JSON.parse(await readFile(await (await jsonDownload).path(), "utf8"));
    assert.equal(exported.sourceSha256,createHash("sha256").update(journey).digest("hex"));
    assert.equal(exported.checks.find(r => r.key === "prior-id").yes,1);
    assert.equal(exported.checks.find(r => r.key === "reused-id").yes,0);
    assert.equal(exported.checks.find(r => r.key === "reopen").yes,0);
    await button("Clear all").click();
    assert.equal(await study.count(),0);
    const damaged = JSON.parse(journey);
    damaged.profiles[0].visits.pop();
    await open("Open report",Buffer.from(JSON.stringify(damaged)));
    await page.getByText(/Could not open/).waitFor();
    assert.equal(await study.count(),0);
    await button("Clear all").click();
    await page.getByText("Plan a private, multi-page test").click();
    await page.getByLabel("HTTPS pages, one per line").fill("https://example.org/\nhttps://example.org/about/");
    const planDownload = page.waitForEvent("download");
    await button("Save test plan").click();
    const planned = JSON.parse(await readFile(await (await planDownload).path(), "utf8"));
    assert.deepEqual(planned.pages,["/","/about/"]);
    assert.equal(planned.settings,null);
    assert.deepEqual(planned.variants,["default","gpc","dnt"]);
    await button("Use example").click();
    assert.equal(await page.getByLabel("HTTPS pages, one per line").inputValue(),"");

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

// The response must stay bounded even when the declared length is missing,
// the content is compressed or a server stalls after returning headers.
async function studyDownload(url, maxBytes) {
  const label="Published study download";
  return withHttpOperationDeadline({timeoutMs:10000,label},async signal=>{
    const response=await fetch(url,{signal,redirect:"error",credentials:"omit"});
    const bytes=await readResponseBytesWithinLimit(response,{maxBytes,label});
    assert.equal(response.status,200);
    return Buffer.from(bytes);
  });
}

export async function checkActivityStudies(browser, baseUrl, checkAccessibility) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 960 } });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const external = [];
    await context.route("**/*", route => {
      if (new URL(route.request().url()).origin === new URL(baseUrl).origin) return route.continue();
      external.push(route.request().resourceType());
      return route.abort();
    });
    const response = await page.goto(baseUrl + "/investigate/actions/", { waitUntil: "networkidle" });
    assert.equal(response.status(), 200);
    const table = page.getByRole("table", { name: "Publisher tracker counts by homepage and choice" });
    await table.waitFor();
    const bbc = table.getByRole("row").filter({ hasText: "bbc.com" });
    assert.deepEqual(await bbc.getByRole("cell").allTextContents(), ["1", "8", "40"]);
    assert.equal(await table.getByText("cnn.com").count(), 0);
    await checkAccessibility(page, "activity library");
    await page.setViewportSize({ width: 320, height: 700 });
    await page.emulateMedia({ colorScheme: "dark" });
    await bbc.getByRole("link").click();
    await page.locator('[id="choices-bbc.com"]').waitFor();
    assert.equal(new URL(page.url()).hash, "#choices-bbc.com");
    assert.ok(await page.evaluate(() => Math.max(document.body.scrollWidth, document.documentElement.scrollWidth) <= innerWidth + 1),
      "Activity studies must reflow at 320px");
    const checklist = page.locator('[id="choices-bbc.com"]');
    await checklist.getByText("Privacy checklist · Keep a cookie refusal in place").press("Enter");
    assert.equal(await checklist.locator("ol li").count(), 3);
    assert.ok(await checklist.getByText(/Reopen the page and check/).isVisible());
    assert.ok(await checklist.getByText(/Reject optional uses again/).isVisible());
    assert.match(await checklist.getByRole("link", { name: "See limits, checks and sources" }).getAttribute("href"), /#cookie_choice$/);
    await checkAccessibility(page, "mobile activity library");
    await page.getByRole("link", { name: "Practical privacy steps", exact: true }).click();
    const tasks = page.getByRole("navigation", { name: "Choose a privacy task" });
    const ads = tasks.getByRole("link", { name: "Limit ads for a product you viewed" });
    await ads.focus();
    await ads.press("Enter");
    await page.waitForURL("**/investigate/privacy-steps/#repeat_ads");
    const advice = page.locator("#repeat_ads");
    assert.ok(await advice.getByText(/recheck any cookie-based opt-out/).isVisible());
    const check = advice.getByRole("group", { name: /hide the ad and keep/ });
    await check.getByText("Yes · What to keep", { exact: true }).press("Enter");
    assert.ok(await check.getByText(/Another copy of the ad/).isVisible());
    await check.getByText("No or unsure · What to try", { exact: true }).press("Enter");
    assert.equal(await check.getByText(/Another copy of the ad/).isVisible(), false);
    assert.ok(await check.getByText(/renew lost opt-outs/).isVisible());
    assert.ok(await check.getByText(/An ad repeats/).isVisible());
    assert.equal(await check.locator("input, textarea, form").count(), 0);
    await advice.getByText("What happened in our browser test?", { exact: true }).press("Enter");
    await advice.getByRole("link", { name: "Read both rounds (JSON)" }).waitFor();
    assert.ok(await advice.getByText(/did not test ad delivery/).isVisible());
    await advice.getByText("Sources for this advice", { exact: true }).press("Enter");
    await advice.getByRole("link", { name: /AdChoices/ }).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      "Privacy steps must reflow at 320px with sources open");
    await checkAccessibility(page, "mobile privacy steps");
    await advice.getByRole("link", { name: "Back to all tasks" }).click();
    await page.waitForURL("**/investigate/privacy-steps/#tasks");
    await tasks.getByRole("link", { name: "Keep an advertising opt-out" }).click();
    await page.waitForURL("**/investigate/privacy-steps/#keep_opt_out");
    const optOut = page.locator("#keep_opt_out");
    assert.ok(await optOut.getByText(/set any missing opt-out again/).isVisible());
    await optOut.getByText("No or unsure · What to try", { exact: true }).press("Enter");
    assert.ok(await optOut.getByText(/describe only what changed/).isVisible());
    assert.ok(await check.getByText(/An ad repeats/).isVisible());
    const lesson = page.locator("#broken_page");
    await lesson.getByText("No or unsure · What to try", { exact: true }).press("Enter");
    assert.ok(await lesson.getByText(/Restore protection even if playback failed/).isVisible());
    await optOut.getByText("What happened in our browser test?", { exact: true }).press("Enter");
    assert.ok(await optOut.getByText(/Setting it again restored it/).isVisible());
    await page.setViewportSize({ width: 1280, height: 960 });
    await page.emulateMedia({ colorScheme: "light" });
    await checkAccessibility(page, "privacy steps");
    assert.deepEqual(external, []);
  } finally { await context.close(); }
}

export async function checkPublishedStudy(browser,baseUrl,checkAccessibility) {
  const context=await browser.newContext({viewport:{width:1280,height:960}});
  const requests=[], failures=[];
  const root=baseUrl+"/investigate/mozilla/";
  try {
    let loaded=false;
    const page=await context.newPage();
    page.setDefaultTimeout(10000);
    page.on("pageerror",err=>failures.push(err.name));
    context.on("request",r=>{
      if(loaded || new URL(r.url()).origin!==new URL(baseUrl).origin) requests.push(r.resourceType());
    });
    const res=await page.goto(root,{waitUntil:"networkidle"});
    assert.equal(res.status(),200);
    await page.getByRole("heading",{level:1,name:/after declining Analytics/}).waitFor();
    await checkAccessibility(page,"Mozilla case study");
    const checkWidth=async()=>assert.ok(await page.evaluate(()=>Math.max(document.body.scrollWidth, document.documentElement.scrollWidth)-innerWidth<=1),
      "The study must reflow on a narrow screen");
    await checkWidth();
    const downloads=await page.locator('article a[download]').evaluateAll(links=>links.map(a=>[a.download,a.href]));
    assert.equal(downloads.length,9);
    const utf8=new TextDecoder("utf-8",{fatal:true});
    const index=parseStrictJson(utf8.decode(await studyDownload(root+"index.json",32*1024)));
    assert.equal(index.schema,"sbl-study-index/1");
    assert.equal(new URL(index.url).pathname,new URL(root).pathname);
    assert.equal(index.experiments.reduce((n,r)=>n+r.visits,0),90);
    assert.equal(index.experiments.reduce((n,r)=>n+r.profiles,0),32);
    const indexed=index.experiments.flatMap(r=>r.files);
    assert.equal(indexed.length,downloads.length);
    for(const [id,name] of [["controls","mozilla"],["notices","mozilla-notices"],["withdrawal","mozilla-withdrawal"]]){
      const source=await readFile("docs/experiments/reference/"+name+".json");
      const plan=await readFile("docs/experiments/"+name+".json");
      for(const suffix of [".json","-plan.json","-findings.json"]){
        const link=id+suffix;
        const url=root+link;
        assert.equal(downloads.filter(([label,href])=>label===link && href===url).length,1);
        const limit=suffix===".json"?source.length:suffix==="-plan.json"?plan.length:1024*1024;
        const data=await studyDownload(url,limit);
        const matching=indexed.filter(f=>f.url===index.url+link);
        assert.equal(matching.length,1);
        assert.equal(matching[0].bytes,data.length);
        assert.equal(matching[0].sha256,createHash("sha256").update(data).digest("hex"));
        if(suffix==="-findings.json"){
          const result=parseStrictJson(utf8.decode(data));
          assert.equal(result.sourceSha256,createHash("sha256").update(source).digest("hex"));
          assert.equal(result.withGaps,0);
          assert.equal(result.plannedVisits,JSON.parse(source).profiles.flatMap(p=>p.visits).length);
        } else assert.ok(data.equals(suffix===".json"?source:plan),link);
      }
    }
    loaded=true;
    await context.setOffline(true);
    await page.getByRole("link",{name:"6.42 seconds"}).click();
    const picker=page.getByRole("combobox",{name:"Profile and page"});
    const chosen=async()=>picker.locator("option:checked").textContent();
    await page.getByText("/profiles/3/visits/0",{exact:true}).waitFor();
    assert.match(await chosen(),/Profile 4 · Analytics off · Settings/);
    await page.getByText(/Event client · ID 2 · storage code G100/).first().waitFor();
    await page.getByRole("link",{name:"later homepage requests"}).click();
    await page.getByText("/profiles/0/visits/3",{exact:true}).waitFor();
    assert.match(await chosen(),/prior visit · Homepage/);
    await page.getByRole("button",{name:"Other pages",exact:true}).click();
    await page.getByRole("button",{name:"Website notice",exact:true}).click();
    const count=page.getByRole("button",{name:/0\/2 · Default · GA4 page view/});
    await count.click();
    await page.getByRole("group",{name:"Inspect contributing visits"}).getByRole("button").last().click();
    assert.match(await chosen(),/Profile 4 · Default · Website notice/);
    await page.setViewportSize({width:320,height:760});
    await page.emulateMedia({colorScheme:"dark"});
    await checkWidth();
    await checkAccessibility(page,"Mozilla study and evidence at 320px");
    assert.deepEqual(failures,[]);
    assert.deepEqual(requests,[],"The study must work offline without third-party requests");
  } finally {
    await context.close();
  }
}

export async function checkPractice(browser, baseUrl, checkAccessibility) {
  const context = await browser.newContext({viewport:{width:320,height:810},colorScheme:"dark"});
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(7000);
    const requests = [];
    const root = baseUrl + "/investigate/verify/";
    let loaded = false;
    page.on("pageerror", () => requests.push("error"));
    context.on("request", request => {
      if (loaded || new URL(request.url()).origin !== new URL(root).origin) requests.push(request.resourceType());
    });
    await page.goto(root, {waitUntil:"networkidle"});
    await page.evaluate(() => document.fonts.ready);
    loaded = true;
    await context.setOffline(true);
    const button = name => page.getByRole("button",{name,exact:true});
    const pick = page.getByRole("combobox",{name:/Choose an example/});
    await pick.selectOption("1");
    await page.getByText("/leadArm/network/48",{exact:true}).click();
    await page.getByRole("region",{name:"Evidence row /leadArm/network/48"}).waitFor();
    await button("Supported").click();
    await page.getByText(/Your reading agrees/).waitFor();
    await checkAccessibility(page, "narrow evidence exercise in dark mode");
    assert.ok(await page.evaluate(()=> Math.max(document.body.scrollWidth, document.documentElement.scrollWidth) <= innerWidth + 1));
    const claimFocused = () => page.waitForFunction(() => {
      const h = document.querySelector("article h2");
      if (!h || document.activeElement !== h) return false;
      const box = h.getBoundingClientRect();
      return box.top >= 0 && box.bottom <= innerHeight;
    });
    await button("Next example").click();
    await claimFocused();
    assert.equal(await pick.inputValue(), "2");
    await button("Previous example").click();
    await claimFocused();
    await page.getByText(/Your reading agrees/).waitFor();
    await button("Next example").click();
    await claimFocused();
    await button("Supported").click();
    await page.getByText(/a different answer · Unresolved/).waitFor();
    await button("Clear answers").click();
    await claimFocused();
    assert.equal(await page.locator("button[aria-pressed=true]:visible").count(),0);
    await page.setViewportSize({width:1280,height:860});
    await page.emulateMedia({colorScheme:"light"});
    const saved = page.waitForEvent("download");
    await button("Save all questions and evidence").click();
    const file = await saved;
    const data = parseStrictJson(await readFile(await file.path(),"utf8"), 150000);
    assert.equal(data.questions.length,10);
    assert.equal(data.questions[1].rows["/leadArm/network/48"].status,204);
    assert.ok(data.questions.every(q => q.verdict === undefined && q.answer === undefined));
    await checkAccessibility(page, "public evidence exercise");
    assert.deepEqual(requests, []);
  } finally { await context.close(); }
}

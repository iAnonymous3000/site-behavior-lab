import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { chromium, type BrowserContext } from "playwright";
import { browserProcessEnvironment } from "./browser-process-env";
import { partitionedStorageProfileV3 } from "./v3/scanner/chromium-profile";
import { decline, inspectControls } from "./v3/online/controls";
import { openDownload } from "./v3/online/evidence";
import { analyze } from "./v3/online/analysis";
import { blankVisit } from "./v3/online/record";
import { snapshot } from "./v3/online/capture";
import { runVisit } from "./v3/online/visit";
import { ONLINE_VERSION } from "./v3/online/protocol";
import { ProfileAliases } from "./v3/journey/reduce";
import { startTrace } from "./v3/journey/trace";

test("Chromium and a loopback receiver distinguish an empty Blob from an unavailable large upload", {timeout: 30_000}, async t => {
  const received: number[] = [];
  const server = createServer((request, response) => {
    if (request.method !== "POST") {
      response.writeHead(200, { "content-type": "text/html" }).end("<title>Local test</title>");
      return;
    }
    let bytes = 0;
    request.on("data", chunk => { bytes += chunk.length; });
    request.on("end", () => {
      received.push(bytes);
      response.writeHead(204).end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject).listen(0, "127.0.0.1", resolve);
  });
  t.after(() => { server.close(); server.closeAllConnections(); });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const origin = "http://127.0.0.1:" + address.port;
  const browser = await chromium.launch({ headless: true, env: browserProcessEnvironment(), ...partitionedStorageProfileV3() });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const aliases = new ProfileAliases();
  t.after(() => aliases.dispose());
  const o = blankVisit("entry", { role: "page", page: 1 }).observed;
  const accounting = { emptyPosts: [] as number[], contextExcess: 0 };
  const trace = await startTrace(page, o, "127.0.0.1", aliases, null, null, g => o.gaps.push(g), { accounting });
  await page.goto(origin);
  await page.evaluate(async () => {
    for (const body of [new Blob([]), new Blob(["private-example" + "k".repeat(70000)])]) {
      const response = await fetch("/g/collect?tid=G-FI12345678&en=page_view&v=2&cid=112233445.776655443", {method:"POST", body});
      if (response.status !== 204) throw new Error("Missing fixture response");
    }
  });
  await trace.finish();
  assert.deepEqual(received, [0, 70015]);
  const hits = o.requests.filter(r => r.kind === "ga4");
  assert.deepEqual(hits.map(r => [r.status, r.events, r.complete]), [[204, ["page_view"], true], [204, ["page_view"], false]]);
  assert.deepEqual(accounting.emptyPosts, [hits[0].position]);
  assert.ok(o.gaps.includes("decoding"));
  assert.doesNotMatch(JSON.stringify(o), /private-example|112233445|G-FI12345678/);
});

test("a rehearsal refuses an existing packet or counter file before opening Chromium", async t => {
  const directory = await mkdtemp(join(tmpdir(), "sbl-reserved-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  for (const [i, suffix] of ["", ".receiver.json"].entries()) {
    const study = join(directory, "reserved-" + i + ".json");
    await writeFile(study + suffix, "preserve");
    await assert.rejects(promisify(execFile)(process.execPath, ["scripts/rehearse-online-investigation.mjs", study], {
      signal: t.signal, timeout: 10000, env: { ...process.env, SBL_RECEIVER_COUNTS: "1" }
    }), /Choose a new rehearsal output path/);
    assert.equal(await readFile(study + suffix, "utf8"), "preserve");
    if (suffix) await assert.rejects(readFile(study), { code: "ENOENT" });
  }
});

test("online studies distinguish delivered GPC and DNT headers from page, frame and worker properties", { timeout: 240_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), "sbl-contexts-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const study = join(directory, "contexts.json");
  await promisify(execFile)(process.execPath, ["scripts/rehearse-online-investigation.mjs", study, "--contexts"], {
    signal: t.signal, env: { ...process.env, SBL_RECEIVER_COUNTS: "1" }
  });
  const { rows } = JSON.parse(await readFile(study + ".receiver.json", "utf8"));
  assert.equal(rows.length, 9);
  for (const row of rows) {
    assert.deepEqual([row.home, row.page, row.frame, row.worker, row.forbidden], [1, 1, 1, 1, 0]);
  }
  const { compareReceiver } = require(join(process.cwd(), "scripts/rehearse-investigation-evaluation.mjs"));
  const report = analyze(await openDownload(await readFile(study, "utf8")));
  const samples = report.all.filter(s => s.visit);
  const check = (variant = "contexts") => compareReceiver(variant, rows, samples, report.matrix);
  const result = check();
  assert.equal(result.matchingRouteChecks, 72);
  assert.deepEqual(result.gaps, []);
  assert.equal(result.matchedRequests.pageViews, 2);
  assert.throws(() => check("standard"), /Receiver disagreement/);
  rows[3].pageViews = 0;
  assert.throws(() => check());
  rows[3].pageViews = 1;
  rows[3].scrolls++;
  assert.throws(() => check(), /Receiver disagreement/);
  rows[3].scrolls--;
  const worker = samples[3].visit!.observed.requests.find(r => r.owner === "unattributed")!;
  worker.owner = "page";
  assert.throws(() => check(), /Receiver disagreement/);
  worker.owner = "unattributed";
  samples[3].visit!.incompleteNetwork = true;
  assert.throws(() => check(), /Receiver disagreement/);
  samples[3].visit!.incompleteNetwork = false;
  report.matrix.find(g => g.mode === "dnt")!.metrics.pageView.tested = 0;
  assert.throws(() => check(), /Receiver disagreement/);
});

const url = "https://example.org/";
const banner = '<section role=dialog aria-label="Cookies"><p>Optional analytics cookies</p>' +
  '<button type=button id=no>Reject all</button><button id=yes>Accept all</button></section>';
const form = '<form><fieldset><legend>Analytics</legend><input type=radio name=analytics id=yes value=yes checked>' +
  '<input type=radio name=analytics id=no value=no><label for=no>Off</label></fieldset>' +
  '<button type=submit>Save changes</button></form>';

const unrelated = form.replaceAll("analytics", "email").replace("Analytics", "Opt out of emails?")
  .replace("id=yes", "id=mailYes").replace("id=no", "id=mailNo").replace("for=no", "for=mailNo");
const wrapped = form.replace('<input type=radio name=analytics id=no value=no><label for=no>Off',
  '<label for=no><input type=radio name=analytics id=no value=no>I do not agree');
async function fixture(context: BrowserContext, body: string | (() => string)) {
  const page = await context.newPage();
  // Each request can be answered only by this local fixture.
  await page.route("**/*", route => route.fulfill({
    contentType: "text/html", body:
      '<!doctype html><meta charset=utf-8><title>Cookie settings</title><body>' + (typeof body === 'string' ? body : body()) +
      '<script>window.activated=[];window.addEventListener("click",event=>window.activated.push(event.target.id),true)</script></body>'
  }));
  await page.goto(url);
  return page;
}

test("online activation is limited to one clear negative control and cannot credit a disappearing banner alone", { timeout: 30000 }, async t => {
  const browser = await chromium.launch({ headless: true, env: browserProcessEnvironment(), ...partitionedStorageProfileV3() });
  t.after(() => browser.close());
  const context = await browser.newContext({ serviceWorkers: "block" });
  const aliases = new ProfileAliases();
  t.after(() => aliases.dispose());
  const signal = new AbortController().signal;
  const now = async () => Math.floor(performance.now());
  // Each passive check gets a new local document. Reuse just the tab so
  // starting 24 renderers cannot consume the action test's time budget.
  let markup = "";
  const passive = await fixture(context, () => markup);
  for (const [html, label] of [
    [banner.replace("Reject all", "Reject all optional cookies"), "reject-all"],
    [banner.replace("Reject all", "Use only strictly necessary cookies"), "reject-all"],
    [banner.replace("Reject all", "Allow all optional cookies"), "unsupported"],
    [banner, "reject-all"], [banner.replace("Reject all", "Tout refuser"), "reject-all"],
    [banner.replace("Optional analytics cookies", "Confidentialité.").replace("Reject all", "Tout refuser"), "reject-all"],
    [banner.replace("Reject all", "Allow all"), "none"], [banner + banner, "ambiguous"],
    [banner.replace("id=no", 'id=no aria-label="Accept all"'), "unsupported"],
    [banner.replace("id=no", "id=no hidden"), "none"],
    ["<form action=/buy>" + banner + "</form>", "unsupported"],
    [banner.replace("Optional analytics cookies", "Subscription"), "unsupported"],
    ["<form><button type=submit>Save settings</button><input type=password></form>", "none"],
    [wrapped, "radio"], [wrapped.replace("I do not agree", '<input type=hidden>I do not agree'), "none"],
    [wrapped.replace("id=no", "id=no aria-label=Accept"), "none"],
    [wrapped.replace("I do not agree", '<a href="/checkout">I do not agree</a>'), "none"],
    [banner + unrelated, "reject-all"],
    [unrelated + form, "radio"],
    [form.replace("</form>", unrelated.slice(6, unrelated.indexOf("<button")) + "</form>"), "unsupported"],
    [form, "radio"], [form.replace("<form>", "<form action=/purchase>"), "unsupported"],
    [form.replace("Analytics", "Opt out of analytics?"), "unsupported"],
    [form.replace("Analytics", "Do not allow analytics?"), "unsupported"],
    [form.replace("<form>", "<form><input type=email>"), "unsupported"],
    [form.replace("Save changes", "Continue"), "unsupported"],
    [form.replace(">Off<", ">On<"), "none"],
    ["<section><p>Disable first-party analytics</p><button type=button>Opt out</button></section>", "telemetry"]
  ]) {
    markup = html;
    await passive.goto(url);
    const read = await inspectControls(passive, url);
    assert.equal(read.kind, label, html);
    assert.deepEqual(await passive.evaluate("window.activated"), []);
  }
  await passive.close();
  const nested = await fixture(context, wrapped);
  const control = await inspectControls(nested, url);
  await inspectControls(nested, url, "analytics", control);
  assert.ok(await nested.locator("#no").isChecked());
  assert.ok(!await nested.locator("#yes").isChecked());
  await nested.close();
  for (const suppliesCookie of [false, true]) {
    const page = await fixture(context, banner);
    const c = await inspectControls(page, url);
    const read = () => snapshot(page, c, aliases, false);
    const v = blankVisit("entry", { role: "settings", page: 0 });
    v.control = c.kind;
    v.observed.before = (await read()).state;
    await page.evaluate(withCookie => {
      document.getElementById("no")!.onclick = () => {
        document.querySelector("section")!.remove();
        if (withCookie) document.cookie = "analytics_consent=denied; Secure; path=/";
      };
    }, suppliesCookie);
    await decline(page, url, v, c.kind, c, "analytics-off", now, read, signal);
    assert.deepEqual(await page.evaluate("window.activated"), ["no"]);
    assert.equal(v.observed.confirmed !== null, suppliesCookie);
    assert.equal(v.readback, suppliesCookie ? "explicit" : null);
    await page.close();
    const reopened = await fixture(context, "<p>New document</p>");
    assert.equal((await snapshot(reopened, c, aliases, false)).state.analytics, suppliesCookie ? false : null);
    await reopened.close();
  }
  const changed = await fixture(context, banner);
  const original = await inspectControls(changed, url);
  await changed.locator("#no").evaluate(el => el.textContent = "Accept all");
  await assert.rejects(inspectControls(changed, url, "refuse", original));
  assert.deepEqual(await changed.evaluate("window.activated"), []);
});

test("embedded refusals require one visible same-origin pair and a fresh match at activation", { timeout: 55_000 }, async t => {
  const browser = await chromium.launch({ headless: true, env: browserProcessEnvironment(), ...partitionedStorageProfileV3() });
  t.after(() => browser.close());
  const context = await browser.newContext({ serviceWorkers: "block" });
  const page = await context.newPage();
  const frame = '<iframe title="Cookie choices" src="/consent"></iframe>';
  const pair = banner.replace('id=no', 'id=no onclick="top.choices.push(0)"')
    .replace('id=yes', 'id=yes onclick="top.choices.push(1)"');
  let top = frame, inner = pair;
  await page.route("**/*", route => route.fulfill({ contentType: "text/html",
    body: "<!doctype html><body>" + (route.request().url() === url ? "<script>window.choices=[]</script>" + top : inner) }));
  async function inspect() {
    await page.goto(url);
    const result = await inspectControls(page, url);
    assert.deepEqual(await page.evaluate("window.choices"), []);
    return result;
  }
  const original = await inspect();
  assert.equal(original.kind, "frame-reject");
  assert.equal((await inspectControls(page, url, "inspect", null, true, false)).kind, "unsupported");
  await inspectControls(page, url, "refuse", original);
  assert.deepEqual(await page.evaluate("window.choices"), [0]);
  for (const [outer, contents] of [
    [frame.replace("/consent", "https://example.net/consent"), pair],
    [frame.replace("/consent", "/consent?a=1"), pair],
    [frame.replace("<iframe", "<iframe hidden"), pair],
    [frame.replace("<iframe", "<iframe sandbox"), pair],
    [frame + frame, pair], [frame + banner, pair], [frame, pair + pair],
    [frame + '<div style="position:fixed;inset:0;background:black"></div>', pair],
    [frame, pair.replace("id=no", 'id=no aria-label="Accept all"')],
    [frame, pair.replace("Accept all", "Purchase")],
    [frame, pair.replace("Reject all", "Subscribe")],
    [frame, "<form>" + pair + "</form>"], [frame, pair.replace("id=no", "id=no disabled")],
    [frame, pair.replace("type=button", "type=submit")],
    [frame, pair.replace("analytics cookies", "payment cookies")]
  ]) {
    top = outer;
    inner = contents;
    const observed = await inspect();
    assert.ok(["unsupported", "embedded-unsupported", "none", "ambiguous"].includes(observed.kind), outer + observed.kind);
    await assert.rejects(inspectControls(page, url, "refuse", original));
    assert.deepEqual(await page.evaluate("window.choices"), []);
  }
  top = frame.replace("/consent", "/privacy/choices");
  inner = pair;
  assert.equal((await inspect()).kind, "frame-reject");
  await assert.rejects(inspectControls(page, url, "refuse", original));
  assert.deepEqual(await page.evaluate("window.choices"), []);
  top = '<div id="surface"></div>';
  await inspect();
  await page.evaluate(markup => {
    document.querySelector("#surface")!.attachShadow({ mode: "open" }).innerHTML = markup;
  }, pair);
  const shadow = await inspectControls(page, url);
  assert.equal(shadow.kind, "shadow-reject");
  await assert.rejects(inspectControls(page, url, "refuse", original));
  await inspectControls(page, url, "refuse", shadow);
  assert.deepEqual(await page.evaluate("window.choices"), [0]);
  await page.evaluate(() => {
    document.querySelector("#surface")!.shadowRoot!.querySelector("#no")!.textContent = "Accept all";
  });
  await assert.rejects(inspectControls(page, url, "refuse", shadow));
  assert.deepEqual(await page.evaluate("window.choices"), [0]);
});

test("online consent is confined to the document's top-level partition", { timeout: 20_000 }, async t => {
  const browser = await chromium.launch({ headless: true, env: browserProcessEnvironment(), ...partitionedStorageProfileV3() });
  t.after(() => browser.close());
  const context = await browser.newContext({ serviceWorkers: "block" });
  const aliases = new ProfileAliases();
  t.after(() => aliases.dispose());
  const page = await fixture(context, banner);
  const controls = await inspectControls(page, url);
  const read = async () => (await snapshot(page, controls, aliases, false)).state;
  for (const partitionKey of ["https://unrelated.test", "https://example.org"]) {
    // Playwright's addCookies creates a partition with a cross-site ancestor.
    const scope = { domain: "example.org", path: "/", secure: true, partitionKey };
    await context.addCookies([
      { name: "analytics_consent", value: "denied", ...scope },
      { name: "_ga", value: "GA1.2.12345.98765", ...scope }
    ]);
    assert.equal(await page.evaluate(() => document.cookie), "");
    const state = await read();
    assert.equal(state.analytics, null);
    assert.equal(state.gaPresent, false);
    assert.equal(state.ga, null);
  }
  await page.evaluate(() => { document.cookie = "analytics_consent=granted; Secure; Path=/; Partitioned"; });
  assert.equal(await page.evaluate(() => document.cookie), "analytics_consent=granted");
  assert.equal((await read()).analytics, true);
  await page.evaluate(() => { document.cookie = "_ga=GA1.2.12345.98765; Secure; Path=/; Partitioned"; });
  assert.equal((await read()).gaPresent, true);
  await page.evaluate(() => { document.cookie = "analytics_consent=denied; Secure; Path=/"; });
  assert.equal((await read()).analytics, null, "two applicable copies are ambiguous");
});

test("online navigation preserves a nonstandard status and honors challenge or backoff signals on 503", { timeout: 30_000 }, async t => {
  const browser = await chromium.launch({ headless: true, env: browserProcessEnvironment(), ...partitionedStorageProfileV3() });
  t.after(() => browser.close());
  for (const [status, title, retry, stop] of [
    [503, "Service unavailable", true, true], [503, "Robot Check", false, true],
    [503, "Service unavailable", false, false], [999, "Request denied", false, true]
  ] as const) {
    const context = await browser.newContext({ serviceWorkers: "block" });
    const aliases = new ProfileAliases();
    context.on("page", page => void page.route("**/*", r => r.fulfill({ status, contentType: "text/html",
      headers: retry ? { "retry-after": "120" } : {}, body: "<title>" + title + "</title><p>Test</p>" })));
    const { visit } = await runVisit(context, {
      origin: "https://example.invalid", variant: "default", step: { document: "entry", role: "page", path: "/", page: 1 },
      controls: null, aliases, discovery: false, detailed: true, reviewed: true, extended: true,
      signal: t.signal, version: ONLINE_VERSION
    });
    aliases.dispose();
    await context.close();
    assert.equal(visit.observed.status, status);
    assert.equal(visit.observed.gaps.includes("challenge"), stop);
    assert.ok(!visit.observed.gaps.includes("closed"));
  }
});

test("a regional default is unknown until updated and hidden inline policy text is not visible text", { timeout: 25_000 }, async t => {
  const { browserState, describePage } = await import("./v3/journey/browser-state");
  const { passivePlan } = await import("./v3/journey/plan");
  const browser = await chromium.launch({ headless: true, env: browserProcessEnvironment(), ...partitionedStorageProfileV3() });
  t.after(() => browser.close());
  const context = await browser.newContext({ serviceWorkers: "block" });
  const aliases = new ProfileAliases();
  t.after(() => aliases.dispose());
  const page = await fixture(context,
    '<p style="text-transform:uppercase">We protect visitor data.</p>' +
    '<details><summary>Policy</summary>We never share data with <a>our partners</a>, even when you ask.</details>' +
    '<script>window.dataLayer=[["consent","default",{analytics_storage:"granted",ad_storage:"denied"}],' +
    '["consent","default",{analytics_storage:"denied",region:["DE"]}]]</script>');
  const plan = passivePlan([url]);
  const before = await browserState(page, plan, aliases);
  assert.equal(before.mode.analytics, null);
  assert.equal(before.mode.ads, false);
  await page.evaluate('window.dataLayer.push(["consent","update",{analytics_storage:"granted"}])');
  assert.equal((await browserState(page, plan, aliases)).mode.analytics, true);
  const o = blankVisit("entry", { role: "page", page: 1 }).observed;
  o.status = 200;
  plan.promises = ["We protect visitor data.", "We never share data with our partners, even when you ask."].map(
    phrase => ({ path: "/", kind: "no-cookies", phrase }));
  assert.ok(await describePage(page, plan, o));
  assert.deepEqual(o.promises.map(p => [p.found, p.visible]), [[true, true], [true, false]]);
  await page.evaluate("document.body.replaceChildren()");
  assert.equal(await describePage(page, plan, o), false);
  assert.ok(o.gaps.includes("state"));
});

// Acceptance exists only in this closed, in-memory fixture. The online
// workflow can attempt only refusal. The intercepted 204 is a simulated
// response, never evidence of a real server receiving or retaining data.
test("fresh acceptance and refusal profiles separate confirmed choices from later traffic", { timeout: 45_000 }, async t => {
  const browser = await chromium.launch({ headless: true, env: browserProcessEnvironment(), ...partitionedStorageProfileV3() });
  t.after(() => browser.close());
  const variants = ["accept", "refuse", "continues"] as const;
  for (const order of [variants, [...variants].reverse()]) for (const variant of order) {
    const context = await browser.newContext({ serviceWorkers: "block" });
    const aliases = new ProfileAliases();
    try {
      const allowed = variant === "accept";
      const sent = allowed || variant === "continues";
      const events: string[] = [];
      await context.route("**/*", route => {
        const request = route.request();
        const target = new URL(request.url());
        if (request.method() !== "GET" || target.origin !== new URL(url).origin) return route.abort();
        if (target.pathname === "/g/collect") {
          events.push(target.searchParams.get("en")!);
          return route.fulfill({ status: 204 });
        }
        if (request.url() !== url) return route.abort();
        return route.fulfill({ contentType: "text/html", body: banner + `<script>
          const record = async (event) => {
            if (document.cookie.includes("analytics_consent=granted") || ${variant === "continues"})
              await fetch("/g/collect?tid=G-FI12345678&v=2&cid=112233445.776655443&en=" + event);
            document.title = event;
          };
          const dialog = document.querySelector("section");
          if (document.cookie.includes("analytics_consent=")) { dialog.remove(); record("page_view"); }
          else dialog.onclick = e => {
            document.cookie = "analytics_consent=" + (e.target.id === "yes" ? "granted" : "denied") + "; Secure; Path=/";
            dialog.remove();
            record("choice");
          };
        </script>` });
      });
      for (const open of [true, false]) {
        const page = await context.newPage();
        const v = blankVisit("entry", { role: open ? "settings" : "reopened", page: 0 });
        const o = v.observed;
        const trace = await startTrace(page, o, "example.org", aliases, null, null, gap => o.gaps.push(gap));
        await page.goto(url);
        const controls = await inspectControls(page, url);
        const read = () => snapshot(page, controls, aliases, false);
        if (open) {
          v.control = controls.kind;
          o.before = (await read()).state;
          assert.equal(o.before.analytics, null);
          assert.deepEqual(events, []);
          if (allowed) await page.getByRole("button", { name: "Accept all", exact: true }).click();
          else {
            await decline(page, url, v, controls.kind, controls, "analytics-off",
              async () => Math.floor(performance.now()), read, AbortSignal.timeout(5000));
            assert.notEqual(o.confirmed, null);
          }
        }
        const event = open ? "choice" : "page_view";
        await page.waitForFunction(expected => document.title === expected, event, { timeout: 3000 });
        assert.equal((await read()).state.analytics, allowed);
        await trace.finish();
        assert.deepEqual(o.requests.filter(r => r.kind === "ga4").map(r => [r.events, r.status]), sent ? [[[open ? "other" : event], 204]] : []);
        assert.deepEqual(events, !sent ? [] : open ? ["choice"] : ["choice", "page_view"]);
        assert.doesNotMatch(JSON.stringify(o), /112233445|G-FI12345678|analytics_consent=/);
        await page.close();
      }
    } finally {
      aliases.dispose();
      await context.close();
    }
  }
});

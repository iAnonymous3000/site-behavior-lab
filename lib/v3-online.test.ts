import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireInvestigationSlot, acquireScanSlot, resetScanLimitStateForTests, scanLimitStateForTests } from "./scan-limits";
import { canonicalJsonV3 } from "./v3/canonical-json";
import { parseHostedScanPlan } from "./v3/hosted-scan-plan";
import { openInvestigation, openInspectionFile } from "./v3/inspect";
import { sendsDnt, sendsGpc, type Variant } from "./v3/journey/plan";
import type { JourneyRequest, Snapshot } from "./v3/journey/evidence";
import { analyze } from "./v3/online/analysis";
import { channelCounts } from "./v3/online/activity";
import { requestInvestigation, readStream } from "./v3/online/client";
import { carriedRefusal, preferenceState, readPreference } from "./v3/online/consent";
import { allowedLanding, chooseDocument, localeLanding, publicPath, type Purpose } from "./v3/online/discovery";
import { openBundle, openDownload, readCase, seal } from "./v3/online/evidence";
import { captureInitiators } from "./v3/online/initiators";
import { keyFingerprint, makeClaim } from "./v3/online/signature";
import { markdown } from "./v3/online/markdown";
import { inspectNotice } from "./v3/online/notice";
import { studyAssets } from "./v3/mozilla-study";
import { LEGACY_VERSION, ONLINE_VERSION, parseInvestigation, VISIT_LIMIT, websiteOrigin, type Intent } from "./v3/online/protocol";
import { makeCapture, extendChain } from "./v3/online/receipt";
import { blankVisit, type Case, type Progress } from "./v3/online/record";
import { schedule, type VisitStep } from "./v3/online/schedule";
import { investigationStream } from "./v3/online/stream";

const intent: Intent = {
  version: LEGACY_VERSION, origin: "https://example.org", requestId: "1".repeat(32),
  authorized: true, choices: true, markers: true
};
const signal = new AbortController().signal;

test("online admission is a closed domain-only protocol, separate from ordinary observe-only scans", () => {
  assert.equal(websiteOrigin("ExAmPlE.Org/"), intent.origin);
  assert.equal(websiteOrigin("http://Example.org"), "http://example.org");
  assert.equal(websiteOrigin("bücher.de"), "https://xn--bcher-kva.de");
  for (const value of ["user:p@example.org", "data:,test", "file:///etc", "http://localhost", "mail.invalid",
    "https://example.org:443", "example.org?search=a", "example.org#payment", "www.example.org/admin", "example.org//",
    "127.0.0.1", "0x7f000001", "[::1]", "foo.local", "https://example.org\\@bad.org", "example.org."]) {
    assert.equal(websiteOrigin(value), null, value);
  }
  const raw = JSON.stringify(intent);
  const accepted = parseInvestigation(raw);
  assert.ok(accepted.ok);
  assert.deepEqual(accepted.intent, intent);
  const live = { ...intent, version: ONLINE_VERSION, repeat: true };
  assert.equal(parseInvestigation(JSON.stringify(live)).ok, true);
  for (const change of [{ choices: false }, { repeat: 1 }, { version: LEGACY_VERSION },
    { origin: "http://example.org" }, { repeat: undefined }, { scheduled: ["custom"] }]) {
    assert.equal(parseInvestigation(JSON.stringify({ ...live, ...change })).ok, false);
  }
  for (const extra of [{ authorized: false }, { markers: 0 }, { choices: null }, { requestId: "abc" }, { version: "sbl-online/9" },
  { origin: "https://example.org/" }, { visibility: "public" }, { settings: {} }, { url: "https://example.org" }, { script: "open" },
  { turnstileToken: "t".repeat(2049) }, { selector: "body" }, { steps: [] }, { headers: {} }]) {
    assert.equal(parseInvestigation(JSON.stringify({ ...intent, ...extra })).ok, false);
  }
  assert.equal(parseInvestigation(raw.replace('"choices":', '"choices":false,"choices":')).ok, false);
  assert.equal(parseHostedScanPlan(raw, true).ok, false);
  assert.equal(parseHostedScanPlan('{"url":"https://example.org","consentMode":"reject"}', true).ok, false);
});

test("discovery follows safe same-origin documents and never sends credentials, marker-bearing or transactional links", () => {
  for (const path of ["/", "/en-US/", "/en-US/privacy/websites/cookie-settings/", "/productos/", "/opt-out/", "/privacy.html"]) {
    assert.ok(publicPath(path), path);
  }
  for (const path of ["//a.com", "/auth/confirm", "/a/../x", "/redirect/", "/payment?key=a", "/purchases/checkout", "/admin",
    "/account/", "/oauth/token/", "/unsubscribe", "/priv%61cy", "/%2Fpublic", "/%7A", "/customer-1729", "/%2e%2e/private", "/pay/", "/price#plan", "/delete/"]) {
    assert.ok(!publicPath(path), path);
  }
  const { origin } = intent;
  assert.ok(allowedLanding(origin, "https://www.example.org"));
  assert.ok(!allowedLanding(origin, "https://foo.example.org"));
  assert.ok(!allowedLanding(origin, "http://www.example.org"));
  assert.ok(!allowedLanding("https://github.io", "https://www.github.io"));
  const links = ["https://a.example.org/privacy", "https://me@example.org/privacy", origin + "/profile", origin + "/a?access=42",
    origin + "/a#name", origin + "/sign-in", "https://example.net/privacy"].map(href => ({ href, label: "Privacy policy" }));
  assert.equal(chooseDocument(origin, links, "notice", new Set()), null);
  links.push({ href: origin + "/privacy-policy", label: "Privacy notice" });
  assert.equal(chooseDocument(origin, links, "notice", new Set())?.path, "/privacy-policy");
  assert.equal(chooseDocument(origin, links, "notice", new Set(["/privacy-policy"])), null);
});

test("cookies require explicit boolean state, do not confuse the jar with an outgoing header, and reject collisions", () => {
  const name = "privacy-choice", value = encodeURIComponent('{"analytics":false,"preference":true}');
  assert.equal(preferenceState([{ name, value }]).analytics, false);
  assert.equal(carriedRefusal(["_ga=GA1.2.123.456"]), null);
  assert.equal(carriedRefusal([name + "=" + value]), true);
  assert.equal(carriedRefusal([name + "=" + value, name + "=bad"]), null);
  assert.equal(carriedRefusal(["analytics_consent=yes", name + "=" + value]), null);
  assert.equal(carriedRefusal(["analytics_consent=1"]), false);
  const groups = "groups=C0001%3A1%2CC0002%3A0";
  assert.equal(carriedRefusal(["OptanonConsent=" + groups]), null);
  assert.equal(preferenceState([{ name: "OptanonConsent", value: groups }]).source, "onetrust");
  assert.equal(preferenceState([{ name: "OptanonConsent", value: groups + ",C0003:1" }]).source, null);
  assert.equal(carriedRefusal(["CookieConsent={necessary:true,statistics:false,marketing:false}"]), true);
  assert.equal(carriedRefusal(["CookieConsent={stamp:'abc',necessary:true,statistics:false,ver:1}"]), true);
  assert.equal(carriedRefusal(["CookieConsent={necessary:true,statistics:false,statistics:true}"]), null);
  assert.equal(carriedRefusal(["CookieConsent={necessary:true,stamp:'a,statistics:false,b'}"]), null);
  assert.equal(carriedRefusal(["CookieConsent={necessary:true,statistics:false,necessary:false}"]), null);
  assert.equal(carriedRefusal(["Consent={\"analytics\":false,\"analytics\":true}"]), null);
  assert.equal(carriedRefusal(["Consent={\"analytics\":\"false\"}"]), null);
  assert.equal(carriedRefusal(["any=" + value]), null);
  assert.equal(preferenceState([{ name: "first-party-data-opt-out", value: "true" }], true).optOut, true);
});

test("quotes need complete statements and do not retain arbitrary body text, identifiers or qualifiers", () => {
  const quote = "We will only collect analytics information and set Analytics Cookies with your consent.";
  const body = "My private key 1234\n\n" + quote + "\n\nWe honor GPC.";
  const notice = inspectNotice(body, false);
  assert.ok(notice.statements.some(s => s.quote === quote));
  assert.ok(!JSON.stringify(notice).includes("private key"));
  assert.deepEqual(inspectNotice(body, true).statements, []);
  assert.deepEqual(inspectNotice("Somebody else says " + quote, false).statements, []);
  assert.deepEqual(inspectNotice(quote + "\n\nHowever, this applies only in some states.", false).statements, []);
  assert.deepEqual(inspectNotice("We do not use cookies except on Tuesdays.", false).statements, []);
});

const state = (): Snapshot => ({
  ga: null, gaPresent: false, session: false, stripeMid: false, stripeSid: false, stripeDomainCookie: false,
  analytics: null, preference: null, optOut: null, gcl: false, ttl: { ga: null, consent: null, stripeMid: null, stripeSid: null, optOut: null },
  mode: { analytics: null, ads: null, adData: null, personalization: null }, analyticsSelected: null, preferenceSelected: null
});
const step = (document: Purpose): VisitStep => ({ document, path: "/", role: "page", page: 1 });
function clean(s: VisitStep, mode: Variant = "default") {
  const v = blankVisit(s.document, { role: s.role, page: s.page });
  const r: JourneyRequest = {
    owner: "page", position: 1, kind: "document", destination: "example.org", sameSite: true, started: 1, responded: 100,
    status: 200, delivery: "response", method: "GET", wire: {
      ga: null, gaPresent: false, refused: null, stripeMid: false,
      stripeSid: false, gpc: sendsGpc(mode), dnt: sendsDnt(mode)
    }, client: null, gcs: null, npa: null, events: [], depths: [],
    fields: [], firstField: null, queryMarker: false, fragmentMarker: false, complete: true
  };
  Object.assign(v.observed, {
    status: 200, before: state(), after: state(), scroll: 6100, bottom: true, duration: 10_000,
    requestsSeen: 1, requests: [r], gpc: mode === "gpc", dnt: mode === "dnt"
  });
  return v;
}
function base(): Case {
  return {
    intent: { ...intent }, origin: intent.origin, chromium: "150.0.0.0", startedAt: "2026-01-01T00:00:00.000Z",
    elapsed: 128000, discovery: [{ path: "/", visit: clean(step("entry")) }], related: null, profiles: [], stop: "complete"
  };
}
function measured() {
  const file = base();
  file.profiles = schedule(file).map(t => ({ variant: t.variant, round: t.round, visits: t.visits.map(s => clean(s, t.variant)) }));
  return file;
}

test("discovery, not the host name, decides the bounded protocol, reversing both condition and page order", () => {
  const f = base();
  f.related = "/products";
  for (const document of ["notice", "web-notice", "settings", "opt-out"] as const) {
    const v = clean(step(document));
    if (document === "settings") { v.control = "radio"; v.preferenceControl = true; }
    if (document === "opt-out") v.control = "telemetry";
    f.discovery.push({ path: "/" + document, visit: v });
  }
  const plans = schedule(f);
  assert.equal(plans.flatMap(t => t.visits).length + f.discovery.length, VISIT_LIMIT);
  assert.deepEqual(plans[0].visits.map(v => v.page), [1, 2]);
  assert.deepEqual(plans.find(t => t.round === 2 && t.variant === "default")?.visits.map(v => v.page), [2, 1]);
  assert.equal(plans.find(t => t.round === 2)?.variant, "analytics-off");
  assert.equal(plans.find(t => t.variant === "withdraw")?.visits[0].role, "prior");
  assert.ok(plans.some(t => t.variant === "telemetry-off"));
  f.intent.choices = false;
  f.intent.markers = false;
  assert.deepEqual(schedule(f).map(t => t.variant), ["default", "gpc", "dnt", "dnt", "gpc", "default", "gpc-header", "dnt-header"]);
  f.intent.choices = true;
  f.origin = "http://example.org";
  assert.ok(!schedule(f).some(t => t.variant === "analytics-off"));
});

test("a missing, redacted or incomplete observation cannot become an absence, even with a fresh digest", () => {
  const file = measured();
  assert.equal(analyze(seal(file)).matrix[0].metrics.collection.tested, 2);
  const first = file.profiles[0].visits[0];
  first.incompleteNetwork = true;
  assert.equal(analyze(seal(file)).matrix[0].metrics.collection.tested, 1);
  first.observed.gaps.push("requests");
  file.profiles.length = 2;
  assert.throws(() => seal(file));
  file.stop = "time";
  const view = analyze(seal(file));
  assert.equal(view.matrix[0].metrics.collection.tested, 0);
  assert.equal(view.matrix[0].metrics.collection.planned, 2);
  assert.match(view.headline.answer, /incomplete/);
  assert.ok(view.all.some(s => !s.visit));
  assert.throws(() => readCase({ ...file, profiles: file.profiles.reverse() }));
});

test("comparison schedule, action permissions, clocks, signal readback and packet fields are verified before display", () => {
  for (const mutate of [
    (file: Case) => { file.intent.markers = false; },
    (file: Case) => { file.profiles[0].visits[0].observed.choice = 6500; },
    (file: Case) => { file.profiles[0].visits[0].observed.scroll = 50; },
    (file: Case) => { file.profiles[1].visits[0].observed.gpc = false; },
    (file: Case) => { file.profiles[1].visits[0].observed.requests[0].wire!.gpc = false; },
    (file: Case) => { file.discovery[0].visit.observed.requests[0].sameSite = false; },
    (file: Case) => { file.discovery[0].path = "/private/token"; },
    (file: Case) => { file.origin = "https://example.net"; },
    (file: Case) => { file.profiles[0].visits[0].beacons.push({ position: 1, format: "ga4", categories: [], complete: true }); },
    (file: Case) => { file.profiles[0].visits[0].observed.requests[0].client = 1; },
    (file: Case) => { Object.assign(file.discovery[0].visit, { secret: "raw" }); },
    (file: Case) => { file.profiles[0].visits[0].observed.requests[0].responded = 0; }
  ]) {
    const file = measured();
    mutate(file);
    const sha256 = createHash("sha256").update(canonicalJsonV3(file)).digest("hex");
    assert.throws(() => openBundle(JSON.stringify({ evidence: file, sha256 })));
  }
});

test("an online download reopens as data only and independently hashes canonical evidence", async () => {
  const file = measured();
  const bundle = seal(file);
  const sha = createHash("sha256").update(canonicalJsonV3(bundle.evidence)).digest("hex");
  assert.equal(sha, bundle.sha256);
  const raw = JSON.stringify(bundle);
  const blob = new Blob([raw]);
  const opened = await openInvestigation(blob, signal);
  assert.ok("online" in opened);
  assert.equal(opened.online.sha256, sha);
  await assert.rejects(openInspectionFile(blob, signal));
  await assert.rejects(openInvestigation(blob, AbortSignal.abort()));
  assert.throws(() => openBundle(raw, { ...file.intent, choices: false }));
  assert.throws(() => openBundle(raw.replace("2026", "2025")));
  assert.throws(() => openBundle(raw.replace('"origin":', '"origin":"x","origin":')));
  assert.throws(() => openBundle(raw.slice(0, -2)));
  const report = markdown(bundle, analyze(bundle));
  assert.ok(report.includes(sha) && report.includes("/evidence/profiles/0/visits/0"));
  assert.ok(!report.includes("turnstileToken"));
});

const discovery: Progress = { phase: "discovery", document: "entry", role: "page", variant: "default", round: 1, number: 1 };
test("an interrupted stream still binds every progress update to one validated result", async () => {
  const file = base();
  file.stop = "time";
  const packet = seal(file);
  let released = 0;
  const response = investigationStream(intent, signal, async (_intent, _signal, update, record) => {
    update(discovery);
    record(discovery, makeCapture(file, discovery));
    return packet;
  }, () => released++);
  const raw = await response.text();
  assert.equal(released, 1);
  assert.match(response.headers.get("cache-control")!, /private, no-store/);
  assert.equal(response.headers.has("location"), false);
  const decode = (value: string) => {
    const reader = readStream(intent, () => { });
    const bytes = new TextEncoder().encode(value);
    for (let i = 0; i < bytes.length; i += 3) reader.onChunk(bytes.subarray(i, i + 3));
    return reader.finish(bytes);
  };
  assert.equal(decode(raw).sha256, packet.sha256);
  assert.equal(decode(raw.replace("\n", "\n\n\n")).sha256, packet.sha256);
  assert.throws(() => decode(raw.replace('"number":1', '"number":2')));
  assert.throws(() => decode(raw.replace('"entry"', '"settings"')));
  assert.throws(() => decode(raw.replace(intent.requestId, "e".repeat(32))));
  assert.throws(() => decode(raw.slice(0, -1)));
  assert.throws(() => decode(raw + "{}\n"));
  const partial = readStream(intent, () => { });
  partial.onChunk(new TextEncoder().encode(raw.slice(0, raw.indexOf('{"end":'))));
  const retained = partial.interrupted()!;
  const earlyEnd = decode(raw.slice(0, raw.indexOf('{"end":')));
  assert.equal(earlyEnd.evidence.stop, "interrupted");
  assert.equal(earlyEnd.sha256, retained.sha256);
  assert.throws(() => decode(raw.slice(0, raw.indexOf('{"capture":'))));
  assert.throws(() => decode(raw.slice(0, raw.indexOf('{"end":')) + '{"error":"unavailable"}\n'));
  assert.equal(retained.evidence.stop, "interrupted");
  assert.equal(retained.evidence.discovery.length, 1);
  const discoveryOnly = analyze(retained);
  assert.equal(discoveryOnly.matrix.length, 0);
  assert.equal(discoveryOnly.all.length, 1);
  assert.match(discoveryOnly.study.line, /no comparison scheduled/);
  assert.equal(discoveryOnly.visitor, null);
  assert.notEqual(retained.sha256, packet.sha256);
  const broken = readStream(intent, () => { });
  assert.throws(() => broken.onChunk(new TextEncoder().encode(raw.replace("2026-01", "2026-02"))));
  assert.equal(broken.interrupted(), null);
});

test("reader cancellation reaches the browser owner and keeps the slot until cleanup", async () => {
  const complete = Promise.withResolvers<void>();
  const cleanup = Promise.withResolvers<void>();
  let stopped = false;
  const stream = investigationStream(intent, signal, async (_intent, stop) => {
    stop.addEventListener("abort", () => { stopped = true; });
    await cleanup.promise;
    throw new Error("site-controlled message");
  }, complete.resolve);
  await stream.body!.cancel();
  assert.ok(stopped);
  cleanup.resolve();
  await complete.promise;
  const fails = investigationStream(intent, signal, async () => { throw new Error("private-value"); }, () => { });
  const raw = await fails.text();
  assert.ok(!raw.includes("private-value") && raw.includes('"error":"unavailable"'));
});

test("investigations share scan slots and never run two long sessions in parallel", async t => {
  resetScanLimitStateForTests();
  t.after(resetScanLimitStateForTests);
  const one = await acquireInvestigationSlot(signal);
  await assert.rejects(acquireInvestigationSlot(signal), /busy/);
  const two = await acquireScanSlot();
  assert.equal(scanLimitStateForTests().activeScans, 2);
  one(); one();
  const again = await acquireInvestigationSlot(signal);
  one();
  await assert.rejects(acquireInvestigationSlot(signal));
  again(); two();
  assert.equal(scanLimitStateForTests().activeScans, 0);
  await assert.rejects(acquireInvestigationSlot(AbortSignal.abort()));
  (await acquireInvestigationSlot(signal))();
});

// Regression oracle only. Project a subset of the pinned observations into
// the new fixed schedule in memory. Never publish this projection or use it
// to answer an online request. Discovery and confirmation metadata below
// are fixture inputs, independent of the recorded request and cookie fields.
test("the online analysis recovers the Mozilla field, cookie, reopening and signal distinctions from pinned rows", () => {
  const controls = studyAssets("controls").file;
  const withdrawal = studyAssets("withdrawal").file;
  const historical = [...controls.profiles, ...withdrawal.profiles];
  const file = base();
  file.origin = file.intent.origin = "https://www.mozilla.org";
  file.related = "/products";
  for (const document of ["settings", "opt-out"] as const) {
    const v = clean(step(document));
    v.observed.requests[0].destination = "mozilla.org";
    v.control = document === "settings" ? "radio" : "telemetry";
    v.preferenceControl = document === "settings";
    file.discovery.push({ path: "/" + document, visit: v });
  }
  file.discovery[0].visit.observed.requests[0].destination = "mozilla.org";
  file.profiles = schedule(file).map(t => {
    const profile = historical.find(h => h.variant === t.variant && h.round === t.round)!;
    return {
      variant: t.variant, round: t.round, visits: t.visits.map((s, i) => {
        const v = blankVisit(s.document, { role: s.role, page: s.page });
        const o = structuredClone(profile.visits[i]);
        assert.equal(o.role, s.role);
        assert.equal(o.page, s.page);
        o.promises = [];
        v.observed = o;
        v.beacons = o.requests.filter(r => r.kind === "ga4").map(r => ({
          position: r.position, format: "ga4" as const, categories: [], complete: r.complete
        }));
        if (s.document === "settings") { v.control = "radio"; v.preferenceControl = true; }
        if (s.document === "opt-out") v.control = "telemetry";
        if (o.confirmed !== null && v.control === "radio") v.successMessage = true;
        if (o.after?.analytics === false || o.after?.preference === false) v.readback = "json";
        if (o.after?.optOut === true) v.readback = "opt-out";
        if (o.before?.analytics === false || o.before?.preference === false) v.beforeChoice = "json";
        if (o.before?.optOut === true) v.beforeChoice = "opt-out";
        v.afterChoice = v.readback;
        return v;
      })
    };
  });
  const answer = analyze(seal(file));
  assert.equal(answer.headline.key, "identifier");
  const earlier = answer.headline.refs.filter(r => r.sample.step.role === "settings");
  assert.equal(earlier.length, 2);
  assert.ok(earlier.every(r => r.matches.some(m => m.wire?.ga && m.wire.refused)));
  assert.equal(answer.headline.refs.filter(r => r.sample.step.role === "reopened").length, 2);
  const q = (name: string) => answer.notes.find(n => n.key === name)!;
  assert.match(q("post").answer, /2\/2.*2\/2.*0\/2/);
  assert.match(q("first-field").answer, /2\/2.*1\/1.*0\/2.*2\/2/);
  assert.match(q("permissions-preference-off").answer, /later sample · 1\/1.*ad storage 1\/1.*G101\/1 → G111\/0/);
  assert.match(q("documents-withdraw").answer, /_ga.*2\/2.*__stripe_mid.*2\/2.*0\/2/);
  assert.match(q("payments-related").answer, /GPC · account 2\/2.*4\/4 payment links.*Stripe POST 2\/2/);
  assert.match(q("payments-entry").answer, /GPC · account 0\/2, Stripe POST 0\/2/);
  assert.ok(q("payments-entry").refs.every(r => r.sample.step.document === "entry"));
  assert.ok(q("payments-related").refs.every(r => r.sample.step.document === "related"));
  assert.match(answer.visitor!.answer, /one diagnostic profile/);
  for (const doc of ["entry", "related"]) {
    const cells = (mode: string) => answer.matrix.find(row => row.mode === mode && row.document === doc)!.metrics;
    assert.equal(cells("default").pageView.yes, 2);
    for (const mode of ["gpc", "dnt", "analytics-off"]) {
      assert.equal(cells(mode).pageView.tested, 2);
      assert.equal(cells(mode).pageView.yes, 0);
    }
    for (const mode of ["gpc-header", "dnt-header"]) assert.equal(cells(mode).pageView.yes, 1);
  }
  for (const key of ["account", "stripe"] as const) {
    assert.equal(answer.matrix.find(m => m.mode === "gpc" && m.document === "related")!.metrics[key].yes, 2);
    assert.equal(answer.matrix.find(m => m.mode === "analytics-off" && m.document === "related")!.metrics[key].yes, 0);
  }
  // A changed client ID or a cookie in the jar cannot establish that the
  // original cookie traveled. Remove only the actual header matches.
  for (const p of file.profiles.filter(p => p.variant === "analytics-off")) {
    for (const m of p.visits[0].observed.requests) if (m.wire?.refused) m.wire.ga = null;
  }
  assert.notEqual(analyze(seal(file)).headline.key, "identifier");
});

test("a lost HTTP body keeps only completed receipts, rejects a bad chain and never retries the external submission", async t => {
  const file = base();
  const capture = makeCapture(file, discovery);
  const hash = (input: unknown) => createHash("sha256").update(canonicalJsonV3(input)).digest("hex");
  const chain = hash({ previous: hash(intent), step: discovery, capture });
  assert.equal(chain, extendChain(hash(intent), discovery, capture));
  let tamper = false;
  let count = 0;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    count++;
    assert.equal(url, "https://scanner.invalid/api/v3/investigate");
    assert.equal(init.credentials, "omit");
    assert.equal(init.redirect, "error");
    assert.equal(init.cache, "no-store");
    assert.equal(init.referrerPolicy, "no-referrer");
    assert.equal(new Headers(init.headers).get("x-site-behavior-lab-access-token"), "operator-fixture");
    assert.equal(new Headers(init.headers).get("cf-turnstile-response"), "turnstile-fixture");
    assert.ok(!String(init.body).includes("operator-fixture"));
    const records = [{ begin: intent.requestId }, { progress: discovery }, { capture, chain: tamper ? "0".repeat(64) : chain }];
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (records.length) controller.enqueue(new TextEncoder().encode(JSON.stringify(records.shift()) + "\n"));
        else controller.error(new TypeError("connection closed"));
      }
    });
    return new Response(body, { headers: { "content-type": "application/x-ndjson" } });
  });
  const start = () => requestInvestigation(path => "https://scanner.invalid" + path, intent, "turnstile-fixture", "operator-fixture", signal, () => { });
  const prefix = await start();
  assert.equal(prefix.evidence.stop, "interrupted");
  assert.equal(prefix.evidence.discovery.length, 1);
  assert.ok(!JSON.stringify(prefix).includes("fixture"));
  tamper = true;
  await assert.rejects(start());
  assert.equal(count, 2);
});

test("notice matching is suppressed for missing, short, cut-off or unidentified notices", () => {
  const file = measured();
  for (const trial of file.profiles.filter(p => p.variant === "default")) trial.visits[0].recipients.push({
    site: "google-analytics.com", attempts: 1, responses: 1, scripts: 1, posts: 0, firstResponse: 300, afterDecision: 0,
    queryEchoes: 0, fragmentEchoes: 0
  });
  const v = clean(step("notice"));
  file.discovery.push({ path: "/privacy", visit: v });
  const generic = "The full notice covers visitors to this public service. ".repeat(10);
  for (const notice of [null, inspectNotice("Brief", false, true), inspectNotice(generic, true, true), inspectNotice(generic, false, false)]) {
    v.notice = notice;
    assert.deepEqual(analyze(seal(file)).source.unmatched, []);
  }
  v.notice = inspectNotice(generic, false, true);
  assert.deepEqual(analyze(seal(file)).source.unmatched, ["Google Analytics"]);
  v.notice = inspectNotice(generic + "We use Google Analytics.", false, true);
  assert.deepEqual(analyze(seal(file)).source.named, ["Google Analytics"]);
  assert.deepEqual(analyze(seal(file)).source.unmatched, []);
});

function pixel(v: ReturnType<typeof blankVisit>, destination: string, success = true) {
  const position = ++v.observed.requestsSeen;
  const row: JourneyRequest = {
    ...v.observed.requests[0], position, kind: "other-beacon", destination,
    started: 400, responded: 600, wire: null, sameSite: false, status: success ? 204 : 503
  };
  v.observed.requests.push(row);
  v.beacons.push({ position, format: "meta-pixel", categories: ["email"], complete: true });
  v.recipients.push({
    site: destination, responses: success ? 1 : 0, attempts: 1, firstResponse: success ? 600 : null,
    scripts: 0, posts: 0, afterDecision: 0, queryEchoes: 0, fragmentEchoes: 0
  });
  return row;
}

test("a second vendor cannot hide a repeated change, and a failed response is not a negative control", () => {
  const f = measured();
  for (const p of f.profiles) {
    pixel(p.visits[0], "example.net");
    if (p.variant !== "gpc") pixel(p.visits[0], "example.com");
  }
  const changed = analyze(seal(f));
  assert.equal(changed.headline.key, "categories");
  assert.match(changed.headline.answer, /example\.com \(email\)/);
  assert.ok(changed.recipients.every(r => r.formats.has("meta-pixel")));
  const compare = changed.notes.filter(q => q.key.startsWith("channel-"));
  assert.equal(compare.length, 1);
  assert.match(compare[0].question, /example\.com/);
  assert.match(compare[0].answer, /Default · 2\/2.*GPC · 0\/2/);
  assert.equal(changed.matrix.find(row => row.mode === "gpc")!.metrics.collection.yes, 2);
  const gpc = f.profiles.find(p => p.variant === "gpc")!.visits[0];
  pixel(gpc, "example.com", false);
  const incomplete = analyze(seal(f));
  assert.ok(!incomplete.notes.some(q => q.key.startsWith("channel-")));
  const row = incomplete.matrix.find(m => m.mode === "gpc")!;
  assert.equal(channelCounts(incomplete.patterns.find(c => c.destination === "example.com")!, row).tested, 1);
  assert.equal(channelCounts(incomplete.patterns.find(c => c.destination === "example.net")!, row).tested, 2);
  gpc.beacons[0].position = 1;
  assert.throws(() => seal(f));
});

test("a cookie pledge is compared with first-document storage, never an inherited jar or a GA4 ping", () => {
  const f = base();
  f.related = "/products";
  const homepage = f.discovery[0].visit;
  homepage.notice = inspectNotice("We only use analytics cookies with your consent.", false);
  assert.equal(homepage.notice.statements.length, 1);
  f.profiles = schedule(f).map(t => ({ variant: t.variant, round: t.round, visits: t.visits.map(s => clean(s, t.variant)) }));
  const defaults = f.profiles.filter(p => p.variant === "default");
  const first = defaults[0].visits[0];
  const inherited = defaults[1].visits[1];
  inherited.observed.before!.gaPresent = true;
  first.observed.requests.push({ ...first.observed.requests[0], kind: "ga4", events: ["page_view"], position: 2 });
  first.observed.requestsSeen = 2;
  first.beacons = [{ position: 2, format: "ga4", complete: true, categories: [] }];
  const q = () => analyze(seal(f)).source.statements[0];
  assert.equal(q().review, false);
  assert.equal(q().observations.length, 1);
  assert.equal(q().observations[0].sample.firstInProfile, true);
  first.observed.before!.gaPresent = true;
  assert.equal(q().review, true);
});

function declineCase() {
  const f = base();
  f.discovery[0].visit.control = "reject-all";
  f.profiles = schedule(f).map(t => ({
    variant: t.variant, round: t.round, visits: t.visits.map(s => {
      const v = clean(s, t.variant);
      if (t.variant === "gpc-analytics-off") v.observed.gpc = true;
      if (s.role === "settings") {
        v.control = "reject-all";
        v.observed.choice = 6200;
        v.observed.confirmed = 6500;
        v.observed.scroll = 12600;
        v.observed.duration = 20000;
        pixel(v, "example.net");
      }
      if (s.role === "settings" || s.role === "reopened") {
        v.afterChoice = v.readback = "explicit";
        v.observed.after!.analytics = false;
        if (s.role === "reopened") {
          v.beforeChoice = "explicit";
          v.observed.before!.analytics = false;
        }
      }
      return v;
    })
  }));
  return f;
}

test("a quiet scroll cannot hide an earlier post-confirmation event or an uncertain reopening", () => {
  const f = declineCase();
  const get = () => analyze(seal(f));
  assert.match(get().headline.answer, /no matching requests after confirmation/);
  const trial = f.profiles.find(t => t.variant === "analytics-off")!;
  trial.visits[1].incompleteNetwork = true;
  assert.doesNotMatch(get().headline.answer, /no matching requests after confirmation/);
  trial.visits[1].incompleteNetwork = false;
  const row = pixel(trial.visits[0], "example.com");
  row.started = 7800;
  row.responded = 8100;
  const changed = get();
  assert.match(changed.headline.answer, /example\.com.*1\/2/);
  assert.ok(changed.sequence.some(x => x.stages.some(s => s.label === "Before scrolling")));
  assert.doesNotMatch(changed.headline.answer, /no matching requests after confirmation/);
});

test("an incomplete page can retain a direct observation without entering a comparison", () => {
  const f = measured();
  const v = f.profiles[0].visits[0];
  const r = pixel(v, "example.net");
  v.observed.gaps.push("scroll");
  const partial = analyze(seal(f));
  assert.equal(partial.headline.key, "partial-requests");
  assert.match(partial.headline.answer, /example\.net.*incomplete/);
  assert.equal(partial.matrix[0].metrics.collection.tested, 1);
  assert.equal(partial.matrix[0].metrics.collection.yes, 0);
  assert.equal(partial.patterns.length, 0);
  r.status = 503;
  assert.ok(!analyze(seal(f)).notes.some(q => q.key === "partial-requests"));
  r.status = 204;
  v.observed.gaps.push("wrong-page");
  assert.ok(!analyze(seal(f)).notes.some(q => q.key === "partial-requests"));
});

test("baseline headlines cite only the two default home visits in the viewer and the Markdown report", () => {
  const f = measured();
  for (const positive of [false, true]) {
    if (positive) {
      const v = f.profiles[0].visits[0];
      pixel(v, "example.net");
      v.beacons[0].categories = []; // A personal-data category has its own lead finding.
    }
    const file = seal(f);
    const report = analyze(file);
    assert.equal(report.headline.key, "baseline");
    assert.equal(report.headline.refs.length, 2);
    const header = markdown(file, report).split("## Findings")[0];
    const pointers = [...header.matchAll(/\/evidence\/profiles\/(\d+)\/visits\/(\d+)/g)];
    assert.equal(pointers.length, 2);
    for (const [i, ref] of report.headline.refs.entries()) {
      assert.equal(ref.sample.mode, "default");
      assert.equal(ref.sample.step.document, "entry");
      assert.ok(header.includes(ref.sample.path));
      assert.equal(Number(pointers[i][1]), ref.sample.profile);
    }
  }
});

test("a different pre-choice destination is never named as receiving an earlier cookie after refusal", () => {
  const f = declineCase();
  for (const profile of f.profiles.filter(p => p.variant === "analytics-off")) {
    const visit = profile.visits[0];
    const o = visit.observed;
    o.requests.splice(1);
    o.requestsSeen = 1;
    visit.recipients = [];
    visit.beacons = [];
    o.before!.gaPresent = o.after!.gaPresent = true;
    o.before!.ga = o.after!.ga = 1;
    function event(destination: string, start: number, saved: boolean, cookie: number) {
      const row: JourneyRequest = {
        ...o.requests[0], kind: "ga4", destination, position: ++o.requestsSeen,
        started: start, responded: start + 50, client: saved ? 2 : 1,
        events: [saved ? "scroll" : "page_view"], gcs: saved ? "G100" : "G101",
        wire: { ...o.requests[0].wire!, ga: cookie, gaPresent: true, refused: saved }
      };
      o.requests.push(row);
      visit.beacons.push({ position: row.position, format: "ga4", categories: [], complete: true });
    }
    event("gtm.example.org", 300, false, 1);
    event("example.org", 400, false, 1);
    event("gtm.example.org", 13000, true, 2);
    event("example.org", 13300, true, 1);
  }
  const file = seal(f);
  const report = analyze(file);
  assert.equal(report.headline.key, "identifier");
  assert.doesNotMatch(report.headline.answer, /gtm\.example\.org/);
  const header = markdown(file, report).split("## Findings")[0];
  assert.doesNotMatch(header, /\/requests\/[13]`/);
  for (const ref of report.headline.refs.filter(x => x.sample.step.role === "settings")) {
    assert.deepEqual(ref.matches.map(r => r.position), [3, 5]);
    assert.match(header, /\/requests\/2`/);
    assert.match(header, /\/requests\/4`/);
  }
  assert.equal(report.sequence.length, 2);
  for (const trial of report.sequence) {
    const paired = trial.stages.filter(stage => ["On arrival", "After confirmation"].includes(stage.label));
    assert.deepEqual(paired.map(s => s.ref.matches[0].position), [3, 5]);
  }
});

function asCurrent(file: Case) {
  file.intent = { ...file.intent, version: ONLINE_VERSION, repeat: false };
  for (const visit of [...file.discovery.map(d => d.visit), ...file.profiles.flatMap(p => p.visits)]) {
    const detail = blankVisit(visit.document, visit.observed, true).detail!;
    if (visit.observed.confirmed !== null) detail.confirmedMode = state().mode;
    visit.detail = detail;
  }
  return file;
}

test("a repeated investigation precommits whole profiles within the same traffic ceiling", () => {
  for (const settings of ["none", "banner", "radio", "preference"] as const) {
    for (let mask = 0; mask < 32; ++mask) {
      const file = asCurrent(base());
      file.intent = { ...file.intent, version: ONLINE_VERSION, repeat: true, markers: !!(mask & 2) };
      if (mask & 1) file.related = "/pricing";
      if (settings === "banner") file.discovery[0].visit.control = "reject-all";
      for (const doc of ["notice", "web-notice", "settings", "opt-out"] as const) {
        if (doc === "notice" && !(mask & 4) || doc === "web-notice" && !(mask & 8) || doc === "opt-out" && !(mask & 16) ||
          doc === "settings" && (settings === "none" || settings === "banner")) continue;
        const visit = clean(step(doc));
        if (doc === "settings") { visit.control = "radio"; visit.preferenceControl = settings === "preference"; }
        if (doc === "opt-out") visit.control = "telemetry";
        file.discovery.push({ path: "/" + doc, visit });
      }
      const trials = schedule(file);
      const byName = (variant: Variant) => trials.filter(t => t.variant === variant);
      const total = file.discovery.length + trials.flatMap(t => t.visits).length;
      assert.ok(total <= VISIT_LIMIT);
      const required: Variant[] = ["default", "gpc", "dnt"];
      if (settings !== "none") required.push("analytics-off", "gpc-analytics-off");
      if (settings === "preference") required.push("preference-off");
      if (mask & 16) required.push("telemetry-off");
      for (const variant of required) {
        const pair = byName(variant);
        assert.deepEqual(pair.map(p => p.round), [1, 2]);
        const pages = (i: number) => pair[i].visits.filter(s => s.role === "page").map(s => s.path);
        assert.deepEqual(pages(0), pages(1).reverse());
      }
      assert.equal(byName("markers").length, Number(!!(mask & 2)));
      assert.equal(byName("gpc-header").length, byName("dnt-header").length);
      assert.notEqual(byName("untouched").length, 1);
      if (settings === "preference" && mask === 31) {
        assert.equal(total, VISIT_LIMIT);
        assert.equal(byName("withdraw").length, 0);
      }
    }
  }
});

test("control links outrank a privacy prefix and locale routing cannot authorize a different resource", () => {
  const links = ["/privacy/cookie-settings/", "/privacy/data-preferences/", "/privacy/websites/", "/privacy/"]
    .map(path => ({ href: intent.origin + path, label: "Privacy" }));
  const pick = (role: Purpose) => chooseDocument(intent.origin, links, role, new Set())?.path;
  assert.equal(pick("settings"), "/privacy/cookie-settings/");
  assert.equal(pick("opt-out"), "/privacy/data-preferences/");
  assert.equal(pick("web-notice"), "/privacy/websites/");
  assert.equal(pick("notice"), "/privacy/");
  const target = "/privacy/data-preferences/";
  assert.equal(localeLanding(target, "/en-US" + target), true);
  for (const bad of [target, "//other.org" + target, "/fr/login", "/fr" + target + "?mail=id",
    "/us" + target + "#hidden", "/de/settings", "/en/confirm/", "/arbitrary" + target, "/de/%2e%2e" + target]) {
    assert.equal(localeLanding(target, bad), false, bad);
  }
  const file = asCurrent(measured());
  const control = clean(step("opt-out"));
  control.detail = blankVisit("opt-out", control.observed, true).detail;
  control.observed.gaps.push("redirect", "navigation");
  file.discovery.push({ visit: control, path: "/fr" + target });
  const coverage = analyze(seal(file)).study;
  assert.ok(coverage.untested.some(check => check.status === "untested" && /D2.*redirect/.test(check.reason)));
  control.detail!.routedFrom = "/other";
  assert.throws(() => seal(file));
  control.detail!.routedFrom = target;
  seal(file);
  control.observed.gaps = [];
  assert.throws(() => seal(file));
});

test("scoped disclosure claims keep section and digest, reject another actor and withhold qualified text", () => {
  const detail = blankVisit("notice", step("notice"), true).detail!;
  const quote = "If your browser sends Do Not Track, Example will not use the tools described in the Metrics section.";
  const notice = (block: string) => inspectNotice("Website privacy notice", false, true,
    { domain: "example.org", blocks: [block], detail });
  const result = notice(quote + " Private address susan@example.org.");
  assert.deepEqual(result.statements, [{ kind: "dnt-metrics", quote }]);
  assert.equal(detail.clauses[0].section, "metrics");
  assert.equal(detail.clauses[0].location, "disclosure");
  assert.match(detail.clauses[0].sha256, /^[0-9a-f]{64}$/);
  assert.doesNotMatch(JSON.stringify([result, detail]), /susan/);
  for (const block of [quote.replace("Example", "Other"), quote + " Unless another provision applies.",
    quote + " " + quote, "For residents of a single country. " + quote, quote + " This applies only to support pages."]) {
    assert.deepEqual(notice(block).statements, [], block);
  }
  const cookie = { name: "consent", value: '{"preference":false}', secure: false, expires: Date.now() / 1000 + 3600 };
  const single = readPreference([cookie]);
  assert.equal(single.secure, false);
  assert.ok(single.lifetime! > 3595 && single.lifetime! <= 3601);
  assert.equal(readPreference([cookie, cookie]).secure, null);
  assert.equal(readPreference([{ ...cookie, expires: -1 }]).lifetime, null);
});

test("the browser can attribute a direct caller without copying script or target URLs, and drops ambiguous support", () => {
  const visit = clean(step("entry"));
  const caller = { scriptId: "3328", url: "https://cdn.example.org/raw.js?token=private", lineNumber: 13, columnNumber: 5 };
  const target = "https://assets.example.net/collect?secret=hidden";
  function record(duplicate: boolean, cached: boolean) {
    const detail = blankVisit("entry", visit.observed, true).detail!;
    const trace = captureInitiators(detail);
    trace.request(2, "script", caller.url, "GET", "Script");
    if (duplicate) trace.request(3, "again", caller.url, "GET", "Script");
    trace.request(4, "request", target, "POST", "Fetch", caller);
    trace.request(5, "invalid", target, "GET", "Image", { ...caller, url: "data:,private" });
    trace.finish(visit.observed, id => cached && id === "request" ? null : 200);
    assert.doesNotMatch(JSON.stringify(detail), /private|hidden|raw\.js|3328/);
    assert.equal(detail.limitedInitiators, true);
    return detail;
  }
  const matched = record(false, false);
  assert.deepEqual(matched.initiators, [{ request: 4, source: 2, script: 1, site: "example.org", target: "example.net",
    resource: "fetch", method: "POST", status: 200, line: 14, column: 6 }]);
  assert.equal(record(true, false).initiators[0].source, null);
  assert.deepEqual(record(false, true).initiators, []);
  const file = asCurrent(measured());
  file.discovery[0].visit.detail = matched;
  assert.throws(() => seal(file));
  file.discovery[0].visit.observed.requestsSeen = 5;
  seal(file);
  matched.initiators[0].source = 4;
  assert.throws(() => seal(file));
});

test("confirmation, later tag changes and quiet recommendations are specific to the verified trial", () => {
  const file = asCurrent(declineCase());
  const pair = file.profiles.filter(t => t.variant === "analytics-off").map(t => t.visits[0]);
  for (const v of pair) {
    v.observed.before!.mode = { ads: false, adData: false, personalization: false, analytics: true };
    v.detail!.confirmedMode = { ...v.observed.before!.mode, analytics: false };
    v.observed.after!.mode = { ...v.detail!.confirmedMode };
  }
  pair[0].detail!.confirmedMode!.ads = true;
  pair[1].observed.after!.mode.personalization = true;
  const get = () => analyze(seal(file)).notes.find(n => n.key === "permissions-analytics-off")!;
  assert.match(get().summary!, /at confirmation · ad storage.*later sample · ad personalization/);
  assert.match(get().answer, /ad storage 1\/2.*ad personalization 0\/2/);
  assert.match(get().answer, /ad storage denied/);
  pair[0].observed.before!.mode.ads = null;
  assert.doesNotMatch(get().summary!, /at confirmation · ad storage/);
  for (const p of file.profiles.filter(t => t.variant === "default")) pixel(p.visits[0], "example.net");
  assert.match(analyze(seal(file)).visitor!.answer, /Enable Global Privacy Control/);
  for (const p of file.profiles.filter(t => t.variant === "gpc")) pixel(p.visits[0], "example.net");
  assert.match(analyze(seal(file)).visitor!.answer, /use the refusal control/);
  for (const p of file.profiles.filter(t => t.variant === "gpc-analytics-off")) {
    p.visits[0].observed.before!.mode.ads = false;
    p.visits[0].detail!.confirmedMode!.ads = true;
  }
  assert.match(analyze(seal(file)).visitor!.answer, /do not support a recommendation/);
  file.stop = "interrupted";
  assert.match(analyze(seal(file)).visitor!.answer, /incomplete/);
});

function issued(file: Case) {
  const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const { x, y } = pair.publicKey.export({ format: "jwk" });
  const point = Buffer.concat([Buffer.of(4), Buffer.from(x!, "base64url"), Buffer.from(y!, "base64url")]);
  const publicKey = point.toString("hex");
  const trusted = { algorithm: "ECDSA-P256-SHA256", publicKey, sha256: createHash("sha256").update(point).digest("hex") };
  const bundle = seal(file);
  const claim = makeClaim(bundle, "1".repeat(40));
  const signature = sign("sha256", Buffer.from(canonicalJsonV3(claim)),
    { key: pair.privateKey, dsaEncoding: "ieee-p1363" }).toString("hex");
  return { trusted, bundle: { ...bundle, receipt: { claim, proof: { publicKey, signature } } } };
}

test("offline signature verification binds the deployment and exact scope, including the independent CLI", async t => {
  const folder = mkdtempSync(join(tmpdir(), "sbl-verify-investigation-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const path = join(folder, "evidence.json"), key = join(folder, "public.json");
  const file = asCurrent(measured());
  const { trusted, bundle } = issued(file);
  const other = issued(file);
  const verify = (text: string, pinned = trusted) => {
    writeFileSync(path, text);
    writeFileSync(key, JSON.stringify(pinned));
    const result = spawnSync(process.execPath, ["scripts/verify-investigation-receipt.mjs", path, key], { encoding: "utf8" });
    assert.equal(result.error, undefined);
    assert.ok(result.status === 0 || result.status === 1);
    if (result.status === 0) assert.deepEqual(JSON.parse(result.stdout).keySha256, pinned.sha256);
    else assert.match(result.stderr, /could not be verified/);
    return result.status === 0;
  };
  assert.equal(keyFingerprint(trusted.publicKey), trusted.sha256);
  const raw = JSON.stringify(bundle);
  assert.equal(verify(raw), true);
  assert.equal(verify(raw, other.trusted), false);
  assert.equal(verify(JSON.stringify(other.bundle)), false);
  assert.deepEqual(await openDownload(raw, file.intent), bundle);
  assert.throws(() => openBundle(raw));
  await assert.rejects(openDownload(raw, { ...file.intent, requestId: "9".repeat(32) }));
  const changed = structuredClone(file);
  changed.intent.requestId = "3".repeat(32);
  const modified = seal(changed);
  for (const text of [
    raw.replace(/"deployment":"1{40}"/, '"deployment":"' + "2".repeat(40) + '"'),
    raw.replace('"receipt":', '"receipt":null,"receipt":'),
    JSON.stringify({ ...bundle, ...modified }),
    JSON.stringify({ ...modified, receipt: { ...bundle.receipt, claim: makeClaim(modified, bundle.receipt.claim.deployment) } }),
    JSON.stringify({ ...bundle, receipt: { ...bundle.receipt, proof: { ...bundle.receipt.proof, publicKey: other.trusted.publicKey } } })
  ]) {
    assert.equal(verify(text), false);
    await assert.rejects(openDownload(text));
  }
  assert.throws(() => makeClaim(seal(measured()), bundle.receipt.claim.deployment));
  assert.throws(() => makeClaim(seal({ ...file, stop: "interrupted" }), bundle.receipt.claim.deployment));
  delete file.discovery[0].visit.detail;
  assert.throws(() => seal(file));
});

test("a hosted stream cannot drop its proof, change it or silently fall back to a standalone checksum", async t => {
  const file = asCurrent(base());
  file.stop = "time";
  const { bundle } = issued(file);
  const response = investigationStream(file.intent, signal, async (_, __, update, record) => {
    update(discovery);
    record(discovery, makeCapture(file, discovery));
    return bundle;
  }, () => {}, bundle.receipt.claim.deployment);
  const pending = await response.text();
  const signed = pending + JSON.stringify({ proof: bundle.receipt.proof }) + "\n";
  let raw = signed;
  t.mock.method(globalThis, "fetch", async () => {
    const bytes = new TextEncoder().encode(raw);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < bytes.length; i += 17) controller.enqueue(bytes.subarray(i, i + 17));
        controller.close();
      }
    });
    return new Response(body, { headers: { "content-type": "application/x-ndjson" } });
  });
  const run = () => requestInvestigation(path => "https://scan.sitebehavior.org" + path, file.intent, "", "", signal, () => {});
  assert.deepEqual(await run(), bundle);
  raw = pending;
  const partial = await run();
  assert.equal(partial.evidence.stop, "interrupted");
  assert.equal(partial.receipt, undefined);
  raw = signed.replace(bundle.receipt.proof.signature, "0".repeat(128));
  await assert.rejects(run());
  raw = pending.replace(/,"claim":\{[^\n]+\}\}\n$/, "}\n");
  assert.doesNotMatch(raw, /"claim"/);
  await assert.rejects(run());
  const standalone = await requestInvestigation(path => "https://scanner.invalid" + path,
    file.intent, "", "", signal, () => {}, false);
  assert.equal(standalone.receipt, undefined);
  assert.equal(standalone.evidence.stop, "time");
  raw = signed + signed;
  await assert.rejects(run());
});

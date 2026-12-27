import { intent, step, clean, base, pixel, asCurrent, adsPromise, policyFile, declineCase } from "./v3-online-fixtures";
import { EventEmitter } from "node:events";
import { network as observeNetwork, readPage } from "./v3/online/capture";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireInvestigationSlot, acquireScanSlot, resetScanLimitStateForTests, scanLimitStateForTests } from "./scan-limits";
import { canonicalJsonV3 } from "./v3/canonical-json";
import { parseHostedScanPlan } from "./v3/hosted-scan-plan";
import { openInvestigation, openInspectionFile } from "./v3/inspect";
import type { Variant } from "./v3/journey/plan";
import { ProfileAliases, reduceHeaders, reduceRequest } from "./v3/journey/reduce";
import type { JourneyRequest } from "./v3/journey/evidence";
import Ajv2020 from "ajv/dist/2020";
import { portable, portableMarkdown, studyView } from "./v3/cases/portable";
import { privateService, serve } from "./v3/cli/private-mcp";
import { MCP_BYTES } from "./v3/cases/mcp-rpc";
import { findingsCommand } from "./v3/cli/journey";
import { publicService } from "./v3/online/public-service";
import { analyze } from "./v3/online/analysis";
import { domainGuide, domainSource } from "./v3/domain-sources";
import { renderTsxComponent } from "./v3-test-render";
import { channelCounts, requestSummary } from "./v3/online/activity";
import { startTrace } from "./v3/journey/trace";
import { observedAddress } from "./v3/online/visit";
import { readForIssuance } from "./v3/online/frames";
import { requestInvestigation, readStream } from "./v3/online/client";
import { carriedRefusal, preferenceState, readPreference } from "./v3/online/consent";
import { allowedLanding, chooseDocument, directoryNotice, localeLanding, publicPath, type Purpose } from "./v3/online/discovery";
import { digest as studyDigest, openBundle, openDownload, readCase, seal } from "./v3/online/evidence";
import { captureFlows, classifyFields, measurementRoute, routeOf } from "./v3/online/flows";
import { decodeBeaconRequestV3 } from "./v3/probes/beacons";
import { newReview, type Flow } from "./v3/online/review";
import { captureInitiators } from "./v3/online/initiators";
import { keyFingerprint, makeClaim } from "./v3/online/signature";
import { markdown } from "./v3/online/markdown";
import { inspectNotice, statedDate } from "./v3/online/notice";
import { documents, snapshotReview } from "./v3/cases/snapshot";
import { acceptTransfer, preserveNotice, addStudy, annotate, bytesHash, encodeCase, makeBrief, openCase, pinnedEntries, readPrivateFile } from "./v3/cases/casebook";
import { digestInput } from "./v3/cases/digest-input";
import { evidenceFileMessage } from "./v3/cases/file-feedback";
import { compareStudies, reviewerBrief, reviewerBriefV1 } from "./v3/cases/retest";
import { studyAssets } from "./v3/mozilla-study";
import { PublicScanError } from "./public-errors";
import { checkExit, LocationUnavailable } from "./v3/online/check-exit";
import { exitResponse, EXIT_COUNTRY, EXIT_HEADER, EXIT_PATH, EXIT_STATE, stableExit } from "./v3/online/location";
import { hasLocation, hasReview, signedVersions, ISSUER_FRAME_BYTES, LEGACY_VERSION, ONLINE_VERSION, SECOND_VERSION, THIRD_VERSION, parseInvestigation, visitCeiling, VISIT_LIMIT, websiteOrigin, type Intent } from "./v3/online/protocol";
import { makeCapture, extendChain } from "./v3/online/receipt";
import { blankVisit, type Case, type Progress } from "./v3/online/record";
import { schedule } from "./v3/online/schedule";
import { investigationStream } from "./v3/online/stream";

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
  for (const extra of [{ authorized: false }, { markers: 0 }, { choices: null }, { requestId: "abc" }, { version: "sbl-online/11" },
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
  assert.ok(allowedLanding("https://gov.uk", "https://www.gov.uk"));
  assert.ok(allowedLanding("https://www.gov.uk", "https://gov.uk"));
  assert.ok(!allowedLanding("https://gov.uk", "https://other.gov.uk"));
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
  const closed = { name: "OptanonAlertBoxClosed", value: "2026-05-16T08:00:00.000Z" };
  const active = { name: "OptanonConsent", value: groups + "&interactionCount=1" };
  assert.equal(preferenceState([closed, active]).source, "onetrust");
  assert.equal(preferenceState([active]).source, null);
  assert.equal(preferenceState([closed, { ...active, value: groups + "&interactionCount=0" }]).source, null);
  assert.equal(preferenceState([closed, { ...active, value: groups }]).source, null);
  assert.equal(preferenceState([{ name: "OptanonConsent", value: groups + ",C0003:1" }]).source, null);
  assert.equal(carriedRefusal(["CookieConsent={necessary:true,statistics:false,marketing:false}"]), null);
  assert.equal(carriedRefusal(["CookieConsent={stamp:'-1',necessary:true,statistics:false}"]), null);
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

test("an internally consistent hash cannot certify a refusal contradicted by the visit", () => {
  const file = declineCase();
  const profile = file.profiles.find(p => p.variant === "analytics-off")!;
  const observed = profile.visits.find(v => v.observed.choice !== null)!.observed;
  const open = () => {
    const sha256 = createHash("sha256").update(canonicalJsonV3(file)).digest("hex");
    return openBundle(JSON.stringify({ evidence: file, sha256 }));
  };
  assert.equal(observed.before!.analytics, null);
  assert.equal(observed.after!.analytics, false);
  const document = observed.requests.find(r => r.kind === "document")!;
  assert.doesNotThrow(open);
  observed.before!.analytics = false;
  assert.throws(open);
  observed.before!.analytics = null;
  observed.after!.analytics = true;
  assert.throws(open);
  observed.after!.analytics = false;
  document.status = 500;
  assert.throws(open);
  document.status = 200;
  observed.bottom = false;
  assert.throws(open);
  observed.bottom = true;
  assert.doesNotThrow(open);
});

test("the v3 interoperability vector preserves index ordering and decomposed text", () => {
  const input = JSON.parse(String.raw`{"z":"e\u0301","4294967295":true,"a":[{"10":1,"2":2}],"02":0,"4294967294":false,"10":"ten","2":"two"}`);
  const bytes = canonicalJsonV3(input);
  assert.equal(bytes, '{"2":"two","10":"ten","4294967294":false,"02":0,"4294967295":true,"a":[{"2":2,"10":1}],"z":"e\u0301"}');
  assert.equal(Buffer.byteLength(bytes), 97);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), "9593d79185d92ff2aa8a105e135cb8c8ba3eaf2c6334657a36bb6d860206b85e");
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

test("reader cancellation reaches the browser owner and keeps the slot until cleanup", async t => {
  const log = t.mock.method(console, "error", () => {});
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
  for (const error of [new LocationUnavailable(), new PublicScanError("Bad target", 400)]) {
    await investigationStream(intent, signal, async () => { throw error; }, () => {}).text();
  }
  assert.deepEqual(log.mock.calls.map(call => call.arguments),
    [["[v3/investigate] unexpected failure", { stage: "stream", kind: "unexpected" }]]);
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

test("notice coverage distinguishes an examined page, missing text and failed discovery in every reading", () => {
  const file = policyFile("Privacy and data handling");
  const page = file.discovery[1].visit;
  function read() {
    const bundle = seal(file);
    const before = JSON.stringify(bundle);
    const report = analyze(bundle);
    const check = report.study.checks.find(c => c.title === "Privacy notice")!;
    const cited = studyView(bundle, "cited", report);
    const answer = cited.questions.find(q => q.id === "statement")!;
    assert.equal(report.source.noticeFound, false);
    assert.equal(check.status, "incomplete");
    assert.ok(answer.answer.includes(check.reason));
    assert.ok(answer.pointers.some(p => p.startsWith("/evidence/discovery/1/visit")));
    assert.ok(markdown(bundle, report).includes(check.reason));
    assert.equal(JSON.stringify(bundle), before);
    return check.reason;
  }
  page.notice = inspectNotice("How we handle your data. We use analytics.", false, false);
  assert.match(read(), /D2.*checked.*text.*could not confirm/i);
  page.notice = inspectNotice("Partial text", true, false);
  assert.match(read(), /D2.*cut short/);
  page.notice = null;
  assert.match(read(), /D2.*text.*unavailable/i);
  page.observed.gaps.push("navigation");
  assert.match(read(), /D2.*did not load/);
});

test("a cookie settings document can name a service but cannot establish a privacy notice or a missing name", () => {
  const file = policyFile("Cookie policy\n\nWe store preferences for one day.");
  const doc = file.discovery[1];
  doc.path = "/cookie-policy";
  doc.visit.document = "settings";
  file.profiles[0].visits[0].recipients.push({
    site: "google-analytics.com", attempts: 1, responses: 1, scripts: 1, posts: 0, firstResponse: 300, afterDecision: 0,
    queryEchoes: 0, fragmentEchoes: 0
  });
  const bundle = seal(file);
  const report = analyze(bundle);
  assert.equal(report.source.noticeFound, false);
  assert.deepEqual(report.source.unmatched, []);
  assert.match(report.source.services[0].answer, /withheld/);
  assert.equal(report.study.checks.find(c => c.title === "Privacy notice")?.status, "unsupported");
  assert.doesNotMatch(markdown(bundle, report), /Privacy notice identified|A notice was identified|No matching name/);
  doc.visit.notice = inspectNotice("Cookie policy\n\nWe use Google Analytics.\n\nWe retain analytics data for 90 days.", false, true,
    { domain: "example.org", blocks: [], detail: doc.visit.detail! });
  const named = seal(file);
  const result = analyze(named);
  assert.equal(result.source.noticeFound, false);
  assert.deepEqual(result.source.mentioned, ["Google Analytics"]);
  assert.match(result.source.services[0].answer, /linked document · D2/);
  const { questions } = studyView(named, "cited", result);
  assert.match(questions.find(q => q.id === "statement")!.answer, /Cookie settings · D2/);
  assert.match(questions.find(q => q.id === "statement-D2.1")!.question, /^Cookie settings/);
  assert.match(markdown(named, result), /notice\/statements\/0. · Cookie settings/);
  assert.doesNotMatch(JSON.stringify(studyView(named, "reduced")), /cookie-policy|Google Analytics|example\.org/);
});

test("notice matching is suppressed for missing, short, cut-off or unidentified notices", () => {
  const file = policyFile("Privacy");
  for (const trial of file.profiles.filter(p => p.variant === "default")) trial.visits[0].recipients.push({
    site: "google-analytics.com", attempts: 1, responses: 1, scripts: 1, posts: 0, firstResponse: 300, afterDecision: 0,
    queryEchoes: 0, fragmentEchoes: 0
  });
  const v = file.discovery[1].visit;
  const generic = "The full notice covers visitors to this public service. ".repeat(10);
  for (const notice of [null, inspectNotice("Brief", false, true), inspectNotice(generic, true, true), inspectNotice(generic, false, false)]) {
    v.notice = notice;
    assert.deepEqual(analyze(seal(file)).source.unmatched, []);
  }
  v.notice = inspectNotice(generic, false, true);
  assert.deepEqual(analyze(seal(file)).source.unmatched, ["Google Analytics"]);
  const web = structuredClone(v);
  web.document = "web-notice";
  file.discovery.push({ path: "/privacy/websites", visit: web });
  web.notice = inspectNotice("Select a service", false, false);
  const unresolved = analyze(openBundle(JSON.stringify(seal(file))));
  assert.deepEqual(unresolved.source.unmatched, []);
  assert.equal(unresolved.study.checks.find(c => c.title === "Privacy notice")?.status, "incomplete");
  web.notice = v.notice;
  v.notice = inspectNotice("Privacy Center", false, false);
  const resolved = analyze(openBundle(JSON.stringify(seal(file))));
  assert.deepEqual(resolved.source.unmatched, ["Google Analytics"]);
  assert.equal(resolved.study.checks.find(c => c.title === "Privacy notice")?.status, "single");
  file.discovery.pop();
  v.notice = inspectNotice(generic + "We use Google Analytics.", false, true,
    { domain: "example.org", blocks: [], detail: v.detail! });
  assert.deepEqual(analyze(seal(file)).source.mentioned, ["Google Analytics"]);
  assert.deepEqual(analyze(seal(file)).source.unmatched, []);
});

test("partial Clarity and Zaraz fields retain independent responses, never evidence of absent fields", async () => {
  for (const format of ["clarity-collect", "cloudflare-zaraz"] as const) {
    const file = policyFile("We store preferences for one day.", "/about");
    const defaults = file.profiles.filter(p => p.variant === "default");
    const attach = (v: Case["discovery"][number]["visit"]) => {
      pixel(v, format === "clarity-collect" ? "clarity.ms" : "metrics.example");
      Object.assign(v.observed.requests.at(-1)!, { method: "POST", complete: false });
      Object.assign(v.beacons.at(-1)!, { format, complete: false, categories: format === "clarity-collect" ? [] : ["email"] });
    };
    attach(file.discovery[1].visit);
    for (const profile of defaults) {
      const v = profile.visits.find(v => v.document === "entry")!;
      const o = v.observed;
      o.requests.push({ ...o.requests[0], position: ++o.requestsSeen, kind: "ga4", events: ["page_view"], status: 204 });
      v.beacons.push({ position: o.requestsSeen, format: "ga4", complete: true, categories: [] });
      attach(v);
    }
    assert.equal(schedule(file).length, file.profiles.length);
    const bundle = await openDownload(JSON.stringify(issued(file).bundle));
    const report = analyze(bundle);
    const home = report.matrix.find(row => row.document === "entry" && row.mode === "default")!;
    for (const metric of [home.metrics.collection, home.metrics.pageView]) {
      assert.deepEqual([metric.yes, metric.tested, metric.planned], [2, 2, 2]);
    }
    assert.equal(report.source.noticeFound, true);
    assert.ok(report.all.filter(s => s.profile >= 0 && s.mode === "default").every(s => s.usable));
    assert.equal(report.study.gaps, 3);
    const cited = studyView(bundle, "cited");
    assert.equal(cited.checks.find(c => c.check === "Beacon fields")?.slots.length, 3);
    assert.equal(cited.traces.some(t => "partialFields" in t), false);
    const text = markdown(bundle, report);
    assert.match(text, format === "clarity-collect" ? /Fields · Not fully read/ : /Fields · email · partial reading/);
    assert.match(text, /incomplete beacon fields/);
    const incompatible = structuredClone(file);
    incompatible.intent = { ...file.intent, version: "sbl-online/5", repeat: false };
    assert.throws(() => seal(incompatible));
    const unrelated = structuredClone(file);
    unrelated.discovery[1].visit.beacons[0].format = "meta-pixel";
    assert.throws(() => seal(unrelated));
    const broken = structuredClone(file);
    broken.discovery[1].visit.observed.requests[0].complete = false;
    assert.throws(() => seal(broken));
    file.discovery[1].visit.observed.gaps.push("decoding");
    assert.equal(analyze(seal(file)).source.noticeFound, false);
  }
});

test("a saved notice identified under the earlier rules stays verifiable without new missing-name claims", async () => {
  const file = policyFile("Privacy Center\nChoose your regional notice.");
  const home = file.profiles[0].visits[0];
  home.recipients.push({ site: "google-analytics.com", attempts: 1, responses: 1, scripts: 1, posts: 0,
    firstResponse: 300, afterDecision: 0, queryEchoes: 0, fragmentEchoes: 0 });
  file.intent = { ...file.intent, version: "sbl-online/5", repeat: false };
  const raw = JSON.stringify(issued(file).bundle);
  const original = await openDownload(raw);
  const report = analyze(original);
  assert.equal(original.receipt?.claim.study, "sbl-online/5");
  assert.equal(original.evidence.discovery[1].visit.notice?.identified, true);
  assert.equal(report.source.noticeFound, false);
  assert.match(report.study.notice.reason, /D2.*earlier study.*address alone/);
  assert.equal(studyView(original, "cited").documents[0].identified, false);
  assert.equal(compareStudies(original, original).notices[0].result, "Document comparison withheld");
  assert.deepEqual(report.source.unmatched, []);
  assert.match(report.source.services[0].answer, /withheld/);
  assert.doesNotMatch(markdown(original, report), /No matching (?:product )?name/i);
  assert.equal(JSON.stringify(original), raw);
});

test("an earlier complete flag cannot establish absence in Clarity or Zaraz fields", async () => {
  for (const format of ["clarity-collect", "cloudflare-zaraz"] as const) {
    const file = policyFile("We store preferences for one day.");
    for (const profile of file.profiles) {
      const home = profile.visits[0];
      pixel(home, format === "clarity-collect" ? "clarity.ms" : "metrics.example");
      home.observed.requests.at(-1)!.method = "POST";
      Object.assign(home.beacons.at(-1)!, { format, categories: [] });
    }
    if (format === "clarity-collect") assert.throws(() => seal(file));
    file.intent = { ...file.intent, version: "sbl-online/5", repeat: false };
    const raw = JSON.stringify(issued(file).bundle);
    const original = await openDownload(raw);
    const report = analyze(original);
    const sample = report.all.find(s => s.id === "P1.1")!;
    assert.equal(sample.usable, true);
    assert.equal(sample.visit?.beacons.at(-1)?.complete, false);
    assert.equal(sample.visit?.observed.requests.at(-1)?.complete, false);
    assert.match(markdown(original, report), /Fields · Not fully read/);
    assert.equal(JSON.stringify(original), raw);
  }
});

test("dated sources stay separate from contacts and point to a response when the first attempt failed", () => {
  const file = measured();
  const visits = file.profiles.filter(p => p.variant === "default").map(p => p.visits[0]);
  const entry = (site: string, yes: boolean) => ({
    site, attempts: 1, responses: Number(yes), scripts: 0, posts: 0, firstResponse: yes ? 200 : null,
    afterDecision: 0, queryEchoes: 0, fragmentEchoes: 0
  });
  for (const [index, visit] of visits.entries()) {
    visit.recipients.push(entry("digitalgov.gov", index === 1), entry("googletagmanager.com", false));
  }
  const bundle = seal(file);
  const before = JSON.stringify(bundle);
  const result = analyze(bundle);
  const row = result.recipients.find(r => r.site === "digitalgov.gov")!;
  assert.equal(row.responses, 1);
  assert.equal(row.example.sample.round, 2);
  const cited = studyView(bundle, "cited", result);
  const reference = cited.questions.find(q => q.question.includes("digitalgov.gov"))!;
  assert.deepEqual(reference.pointers, [row.example.pointer]);
  assert.match(reference.answer, /U.S. General Services Administration/);
  assert.match(reference.next, /digital.gov\/guides\/dap/);
  assert.match(cited.questions.find(q => q.question.includes("googletagmanager.com"))!.answer, /Attempt only.*cannot distinguish/);
  const full = markdown(bundle, result);
  assert.ok(full.includes(row.example.pointer) && full.includes("https://digital.gov/guides/dap/"));
  const view = renderTsxComponent("app/investigate/online-report.tsx", "OnlineReport", { bundle });
  assert.match(view, /Source · U.S. General Services Administration/);
  assert.match(view, /rel="noopener noreferrer"/);
  assert.ok(view.includes("2xx response · " + row.example.sample.id));
  assert.doesNotMatch(JSON.stringify(studyView(bundle, "reduced", result)), /digitalgov|github|digital.gov|googletagmanager|General Services/);
  assert.equal(JSON.stringify(bundle), before);
  for (const fake of ["__proto__", "constructor", "google.com.example.org", "notgoogle.com", "sub.google.com"]) {
    assert.equal(domainSource(fake), null);
  }
  for (const source of Object.values(domainGuide.sources)) {
    for (const url of [source.url, source.program].filter(Boolean)) {
      const parsed = new URL(url!);
      assert.equal(parsed.protocol, "https:");
      assert.equal(parsed.username + parsed.password, "");
    }
  }
});

test("repeat evidence keeps paired counts, missing rounds and secondary diagnostics separate", () => {
  const file = measured();
  const row = (site: string) => ({
    site, attempts: 3, responses: 2, scripts: 1, posts: 0, firstResponse: 300, afterDecision: 0,
    queryEchoes: 0, fragmentEchoes: 0
  });
  for (const p of file.profiles) {
    if (p.variant === "default") p.visits[0].recipients.push(row("example.com"));
    if (p.variant === "default" && p.round === 2) p.visits[0].recipients.push(row("example.net"));
    if (p.variant === "gpc-header") p.visits[0].recipients.push(row("example.net"));
  }
  function reading() {
    const bundle = seal(file);
    const analysis = analyze(bundle);
    const variation = analysis.notes.find(n => n.key === "variation-entry")!;
    assert.ok(markdown(bundle, analysis).includes(variation.answer));
    assert.equal(new Set(variation.refs.map(r => r.sample.profile)).size, 6);
    assert.ok(variation.refs.every(r => !r.sample.diagnostic));
    return variation;
  }
  const variation = reading();
  assert.match(variation.answer, /Default · 1 then 2 \(spread 1\).*GPC · 0 then 0 \(spread 0\), differences from default -1 and -2/);
  assert.match(variation.limit, /cannot establish a normal range/);
  file.profiles.find(p => p.variant === "default" && p.round === 2)!.visits[0].incompleteNetwork = true;
  const incomplete = reading();
  assert.match(incomplete.answer, /1 then unknown \(spread unknown\)/);
  assert.doesNotMatch(incomplete.answer, /differences from default/);
});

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
  assert.match(compare[0].limit, /2 of 6 placements.*no probability for this site/);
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
  const f = policyFile("We only use analytics cookies with your consent.", "/products");
  assert.equal(f.discovery[1].visit.notice!.statements.length, 1);
  const defaults = f.profiles.filter(p => p.variant === "default");
  const first = defaults[0].visits[0];
  const inherited = defaults[1].visits[1];
  inherited.observed.before!.gaPresent = true;
  first.observed.requests.push({ ...first.observed.requests[0], kind: "ga4", events: ["page_view"], position: 2 });
  first.observed.requestsSeen = 2;
  first.beacons = [{ position: 2, format: "ga4", complete: true, categories: [] }];
  for (const p of schedule(f).slice(f.profiles.length)) {
    const v = clean(p.visits[0], p.variant);
    v.detail = blankVisit("entry", v.observed, true).detail;
    f.profiles.push({ variant: p.variant, round: p.round, visits: [v] });
  }
  const q = () => analyze(seal(f)).source.statements[0];
  assert.equal(q().review, false);
  assert.equal(q().observations.length, 1);
  assert.equal(q().observations[0].sample.firstInProfile, true);
  first.observed.before!.gaPresent = true;
  assert.equal(q().review, true);
});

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
  notice("A separate disclosure.\n\n" + quote);
  assert.equal(detail.clauses[0].sha256, createHash("sha256").update(quote).digest("hex"));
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

test("confirmation, later tag changes and descriptive contrasts are specific to the verified trial", () => {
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
  assert.ok(analyze(seal(file)).visitor!.sections.find(s => s.mode === "gpc")!.contrast);
  for (const p of file.profiles.filter(t => t.variant === "gpc")) pixel(p.visits[0], "example.net");
  assert.match(analyze(seal(file)).visitor!.answer, /Reject all.*advertising permission changed/);
  for (const p of file.profiles.filter(t => t.variant === "gpc-analytics-off")) {
    p.visits[0].observed.before!.mode.ads = false;
    p.visits[0].detail!.confirmedMode!.ads = true;
  }
  assert.match(analyze(seal(file)).visitor!.answer, /GPC then reject all.*advertising permission changed/);
  file.stop = "interrupted";
  assert.throws(() => seal(file)); // A prefix has no final location check.
  delete file.location;
  assert.match(analyze(seal(file)).visitor!.answer, /incomplete/);
});

function issued(file: Case, pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" }), deployment = "1".repeat(40)) {
  const { x, y } = pair.publicKey.export({ format: "jwk" });
  const point = Buffer.concat([Buffer.of(4), Buffer.from(x!, "base64url"), Buffer.from(y!, "base64url")]);
  const publicKey = point.toString("hex");
  const trusted = { algorithm: "ECDSA-P256-SHA256", publicKey, sha256: createHash("sha256").update(point).digest("hex") };
  const bundle = seal(file);
  const claim = makeClaim(bundle, deployment);
  const signature = sign("sha256", Buffer.from(canonicalJsonV3(claim)),
    { key: pair.privateKey, dsaEncoding: "ieee-p1363" }).toString("hex");
  return { trusted, bundle: { ...bundle, receipt: { claim, proof: { publicKey, signature } } } };
}

test("when signature checks are unavailable, a signed import stays closed and a hosted request never leaves the browser", async t => {
  const file = asCurrent(measured());
  const { bundle } = issued(file);
  const outbound = t.mock.method(globalThis, "fetch", async () => assert.fail("unexpected traffic"));
  t.mock.getter(globalThis.crypto, "subtle", () => undefined);
  await assert.rejects(openDownload(JSON.stringify(bundle)), /HTTPS or localhost/);
  await assert.rejects(requestInvestigation(path => "https://scanner.invalid" + path,
    file.intent, "", "", new AbortController().signal, () => {}), /HTTPS or localhost/);
  assert.equal(outbound.mock.callCount(), 0);
  assert.deepEqual(await openDownload(JSON.stringify(seal(file))), seal(file));
});

test("an independently supplied trusted key requires every original to be signed", async t => {
  const folder = mkdtempSync(join(tmpdir(), "sbl-originals-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const file = asCurrent(measured());
  const book = await addStudy(null, JSON.stringify(seal(file)));
  const path = join(folder, "book.json"), pin = join(folder, "trusted.json");
  const { trusted, bundle } = issued(file);
  writeFileSync(path, encodeCase(book));
  writeFileSync(pin, JSON.stringify(trusted));
  const verify = (value: typeof book, ...keys: string[]) => spawnSync(process.execPath,
    ["scripts/verify-investigation-case.mjs", path, value.checkpoint, ...keys], { encoding: "utf8" });
  const bytes = verify(book);
  assert.equal(bytes.status, 0, bytes.stderr);
  assert.equal(JSON.parse(bytes.stdout).studies[0].signature, "unsigned");
  assert.equal(verify(book, pin).status, 1);
  const signed = await addStudy(null, JSON.stringify(bundle));
  writeFileSync(path, encodeCase(signed));
  const broken = join(folder, "broken.json");
  writeFileSync(broken, "{}");
  assert.equal(verify(signed, pin).status, 0);
  assert.equal(verify(signed, pin, broken).status, 1);
  assert.match(verify(signed).stderr, /Study 1.*trusted key/);
  assert.equal(verify(signed, "--mixed", pin).status, 1);

  const later = structuredClone(file);
  later.startedAt = new Date(Date.parse(file.startedAt) + 86_400_000).toISOString();
  later.intent.requestId = "b".repeat(32);
  const mixed = await addStudy(signed, JSON.stringify(seal(later)));
  writeFileSync(path, encodeCase(mixed));
  assert.equal((await openCase(encodeCase(mixed))).studies.length, 2);
  const strict = verify(mixed, pin);
  assert.equal(strict.status, 1);
  assert.match(strict.stderr, /Study 2.*unsigned/);
  assert.doesNotMatch(strict.stderr, /example\.org|scanner\.invalid/);
  assert.equal(verify(mixed, "--mixed").status, 1);
  const checked = verify(mixed, "--mixed", pin);
  assert.equal(checked.status, 0, checked.stderr);
  const result = JSON.parse(checked.stdout);
  assert.deepEqual(result.studies.map((s: { signature: string }) => s.signature), ["verified against supplied key", "unsigned"]);
  assert.match(result.scope, /unsigned/i);
  assert.equal(verify({ ...mixed, checkpoint: "0".repeat(64) }, "--mixed", pin).status, 1);
  writeFileSync(pin, JSON.stringify(issued(file).trusted));
  assert.equal(verify(mixed, "--mixed", pin).status, 1);
});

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
  const linked = join(folder, "linked-key.json");
  symlinkSync(key, linked);
  assert.equal(spawnSync(process.execPath, ["scripts/verify-investigation-receipt.mjs", path, linked]).status, 1);
  assert.equal(verify("\ufeff" + raw), true);
  assert.deepEqual(await openDownload("\ufeff" + raw), bundle);
  assert.equal(verify("\ufeff\ufeff" + raw), false);
  await assert.rejects(openDownload("\ufeff\ufeff" + raw));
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

test("the edge checks the portable digest, schedule and visit meanings before forwarding terminal bytes", async () => {
  const file = asCurrent(measured());
  const deployment = "a".repeat(40);
  const encoder = new TextEncoder();
  const wire = async () => {
    // Construct a fresh chain and matching claim even for the invalid cases.
    const stream = investigationStream(file.intent, signal, async (_, __, update, record) => {
      const { origin, startedAt, chromium, elapsed, related } = file;
      const metadata = { origin, startedAt, chromium, elapsed };
      update(discovery);
      record(discovery, { ...metadata, path: "/", related: null, visit: file.discovery[0].visit });
      let number = 1;
      for (const { round, variant, visits } of file.profiles) {
        for (const visit of visits) {
          const step: Progress = {
            phase: "experiment", round, variant, number: ++number, document: visit.document, role: visit.observed.role
          };
          update(step);
          record(step, { ...metadata, related, path: null, visit });
        }
      }
      return { evidence: file, sha256: studyDigest(file) };
    }, () => {}, deployment);
    return stream.text();
  };
  const packet = await wire();
  const terminal = packet.indexOf('{"end":');
  assert.ok(terminal > 0);
  for (const width of [1, 73, packet.length]) {
    const reader = readForIssuance(file.intent, deployment);
    const bytes = encoder.encode(packet);
    const frames: Uint8Array[] = [];
    for (let i = 0; i < bytes.length; i += width) reader.onChunk(bytes.subarray(i, i + width), line => frames.push(line));
    assert.equal(Buffer.concat(frames).toString(), packet);
    assert.deepEqual(reader.verifiedClaim()?.claim, makeClaim(seal(file), deployment));
    reader.discard();
    assert.throws(() => reader.verifiedClaim());
  }
  const mismatch = readForIssuance(file.intent, "b".repeat(40));
  const forwarded: Uint8Array[] = [];
  const receive = (line: Uint8Array) => forwarded.push(line);
  mismatch.onChunk(encoder.encode(packet.slice(0, -1)), receive);
  assert.throws(() => mismatch.onChunk(Uint8Array.of(10), receive));
  assert.equal(Buffer.concat(forwarded).toString(), packet.slice(0, terminal));
  assert.throws(() => mismatch.verifiedClaim());
  const oversized = readForIssuance(file.intent, deployment);
  oversized.onChunk(new Uint8Array(ISSUER_FRAME_BYTES));
  assert.throws(() => oversized.onChunk(Uint8Array.of(32)));
  assert.throws(() => oversized.verifiedClaim());

  const invalid = async () => {
    const body = encoder.encode(await wire());
    const attempt = readForIssuance(file.intent, deployment);
    assert.throws(() => attempt.onChunk(body));
    assert.throws(() => attempt.verifiedClaim());
  };
  const original = file.profiles[0].round;
  file.profiles[0].round = 3;
  await invalid();
  file.profiles[0].round = original;
  file.profiles[0].visits[0].observed.requestsSeen = 0;
  await invalid();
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
  const issue = (wire: string) => {
    const frames = readForIssuance(file.intent, bundle.receipt.claim.deployment);
    for (const byte of new TextEncoder().encode(wire)) frames.onChunk(Uint8Array.of(byte));
    return frames.verifiedClaim()?.claim ?? null;
  };
  const prefix = pending.slice(0, pending.indexOf('{"end":'));
  assert.deepEqual(issue(pending), bundle.receipt.claim);
  assert.deepEqual(issue(pending.replace('{"end":', '{' + " ".repeat(3000) + '"end":')), bundle.receipt.claim);
  assert.equal(issue(prefix + '{"error":"unavailable"}\n'), null);
  for (const wire of [prefix, pending.slice(0, -1), signed, pending + "\n", pending + pending,
    pending.replace(/,"claim":.*\n/, "}\n"), pending.replace("2026-01", "2026-02"),
    pending.replaceAll(bundle.sha256, "0".repeat(64)), prefix + '{"error":"unexpected"}\n']) {
    assert.throws(() => issue(wire));
  }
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

  // Deliver the final frame before dropping the transport. A zero-sized
  // queue makes the drop happen only when the caller requests another read.
  let reset: "abort" | "drop" = "drop";
  const disconnected = (wire: string) => {
    const stop = new AbortController();
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (reset === "abort") stop.abort();
        controller.error(new Error("connection reset after last frame"));
      },
      start(controller) { controller.enqueue(new TextEncoder().encode(wire)); }
    }, { highWaterMark: 0 });
    t.mock.method(globalThis, "fetch", async () =>
      new Response(body, { headers: { "content-type": "application/x-ndjson" } }));
    return requestInvestigation(path => "https://scanner.invalid" + path, file.intent, "", "", stop.signal, () => {});
  };
  for (reset of ["drop", "abort"] as const) {
    assert.deepEqual(await disconnected(signed), bundle);
    assert.equal((await disconnected(pending)).evidence.stop, "interrupted");
    await assert.rejects(disconnected(signed.replace(bundle.receipt.proof.signature, "0".repeat(128))));
    await assert.rejects(disconnected(signed + "x"));
    await assert.rejects(disconnected(signed + signed));
    await assert.rejects(disconnected(pending.replace(/,"claim":\{[^\n]+\}\}\n$/, "}\n")));
  }
});

test("a complete claim keeps its own subject, conditions, section and stated date distinct from retrieval", () => {
  const f = policyFile("Last updated December 19, 2026\n\nOur settings affect “retargeting.” " + adsPromise,
    null, undefined, "2026-12-20T09:00:00.000Z");
  const report = analyze(seal(f));
  const [s] = report.source.statements;
  assert.equal(s.kind, "dnt-ads");
  assert.equal(s.quote, adsPromise);
  assert.equal(s.id, "D2.1");
  assert.equal(s.pointer, "/evidence/discovery/1/visit/notice/statements/0");
  assert.deepEqual(s.date, { label: "updated", day: "2026-12-19" });
  assert.deepEqual(statedDate("Effective date: 2024-02-29"), { label: "effective", day: "2024-02-29" });
  for (const value of ["2026-12-19", "Updated February 30, 2026", "Effective 2025-03-12\nUpdated 2024-01-01"]) {
    assert.equal(statedDate(value), null);
  }
  for (const value of [adsPromise.replace("Example.org", "Somebody.org"), adsPromise + " Except in certain states.",
    "Applies only to residents of California. " + adsPromise, adsPromise + " " + adsPromise,
    "An example: " + adsPromise, adsPromise.replace("third-party", "first-party")]) {
    assert.equal(analyze(seal(policyFile(value))).source.statements.length, 0, value);
  }
  f.discovery[1].visit.notice!.statements[0].quote = adsPromise.replace("Example.org", "Another.org");
  assert.throws(() => seal(f));
});

function addFlow(visit: ReturnType<typeof clean>, source: Partial<Flow> = {}) {
  const flow: Flow = {
    site: "googletagmanager.com", position: ++visit.observed.requestsSeen, script: true, route: "google-ads-tag", status: 200,
    method: "GET", started: 200, pageMatch: false, setsAnalytics: false, fields: [], ...source
  };
  visit.detail!.review!.flows.push(flow);
  return flow;
}

test("require an order-matched positive control and the same tool, separate delivery from loading, preserve omissions", () => {
  const f = policyFile();
  const result = () => analyze(seal(f)).source.statements[0];
  const visits = (mode: Variant) => f.profiles.filter(p => p.variant === mode).map(p => p.visits[0]);
  assert.deepEqual(f.profiles.filter(p => p.round === 3).map(p => p.variant), ["default", "dnt"]);
  visits("gpc").forEach(v => addFlow(v));
  visits("dnt-header").forEach(v => addFlow(v));
  visits("dnt").forEach(v => addFlow(v, { site: "doubleclick.net", script: false, route: "ads-remarketing" }));
  assert.match(result().answer, /No positive default control/);
  assert.match(result().answer, /with Do Not Track 0\/3.*paths with Do Not Track 3\/3/);
  assert.equal(result().review, false);
  const controls = visits("default").map(v => addFlow(v));
  controls[1].site = "bing.com";
  controls[1].route = "bing-uet";
  assert.match(result().answer, /Variation across visits/);
  assert.equal(result().review, false);
  controls[1].site = "googletagmanager.com";
  controls[1].route = "google-ads-tag";
  assert.doesNotMatch(result().answer, /consistent with suppression/);
  assert.match(result().answer, /remarketing requests still received responses/);
  const quiet = structuredClone(f);
  for (const p of quiet.profiles.filter(p => p.variant === "dnt")) p.visits[0].detail!.review!.flows.length = 0;
  assert.match(analyze(seal(quiet)).source.statements[0].answer, /consistent with suppression/);
  const other = visits("dnt").map(v => addFlow(v));
  other[2].site = "bing.com";
  other[2].route = "bing-uet";
  assert.equal(result().review, false);
  other[2].site = "googletagmanager.com";
  other[2].route = "google-ads-tag";
  assert.ok(result().review);
  const matched = analyze(seal(f));
  assert.equal(matched.headline.key, "dnt-ads");
  assert.match(matched.headline.answer, /3\/3 default visits and 3\/3 visits with Do Not Track/);
  assert.equal(matched.headline.refs.length, 7);
  assert.ok(matched.headline.refs.slice(1).every(r => r.flows?.length === 1 && r.flows[0].route === "google-ads-tag"));
  assert.match(markdown(seal(f), matched), /\/detail\/review\/flows\/1/);
  visits("default")[1].detail!.review!.limited = true;
  assert.equal(result().review, false);
  assert.match(result().answer, /incomplete/);
  visits("default")[1].detail!.review!.limited = false;
  visits("dnt")[0].observed.gaps.push("signal");
  assert.match(result().answer, /inconclusive/);
  assert.equal(result().review, false);
});

test("classify only supported paths and nonempty field names, never emit values, URL parameters or dynamic keys", () => {
  const host = "www.googletagmanager.com";
  assert.equal(routeOf(host, "/gtag/js", true, ["G-ABC123"]), "google-analytics-tag");
  assert.equal(routeOf(host, "/gtag/js", true, ["AW-123456"]), "google-ads-tag");
  assert.equal(routeOf(host, "/gtag/js", true, ["AW-123456", "G-ABC123"]), "google-tag");
  assert.equal(routeOf(host, "/gtm.js", true, ["GTM-AB123"]), "tag-manager");
  assert.equal(routeOf(host, "/gtm.js", false, ["GTM-AB123"]), "other");
  assert.equal(routeOf("some." + host, "/gtag/js", true), "other");
  assert.equal(routeOf("googleads.g.doubleclick.net", "/pagead/viewthroughconversion/123/", false), "ads-remarketing");
  const group = new URLSearchParams("dl=https://example.org/&ep.diagnosis=test-unpublished&symptom=&ssn=&is_email=false");
  assert.deepEqual(classifyFields(group, '{"x":{"ep.phone":"test-unpublished","accountNumber":0}}', "https://example.org/"),
    { fields: ["page-address", "health", "financial", "contact"], pageMatch: true, limited: false });
  assert.equal(classifyFields(group, undefined, "https://example.org/page").pageMatch, false);
  assert.deepEqual(classifyFields(new URLSearchParams(), '{"email":"a","email":"b"}'),
    { fields: [], limited: true, pageMatch: false });
  assert.ok(classifyFields(new URLSearchParams("query=x&".repeat(512))).limited);
  const review = newReview();
  const capture = captureFlows(review, "https://example.org/");
  capture.request(1, "a", "https://secret.example.org/path?" + group.toString(), "POST", false, 120, "benefit_id=dont-keep");
  capture.request(2, "b", "https://example.net/unavailable?ssn=dont-keep", "POST", false, 250);
  capture.response("a", { "sET-cOOkie": "prefix_ga=bad\n_ga=secret; Secure" });
  capture.finish((id, time) => id === "a" && time === 120 ? 204 : null);
  assert.deepEqual(review.flows, [{ position: 1, started: 120, site: "example.org", method: "POST", route: "other",
    script: false, fields: ["page-address", "health", "benefits"], pageMatch: true, setsAnalytics: true, status: 204 }]);
  assert.equal(review.limited, true);
  assert.doesNotMatch(JSON.stringify(review), /secret|unpublished|dont-keep|diagnosis|_ga/);
});

test("only a verified predecessor can introduce linked documents and a newer format cannot be smuggled into an older file", () => {
  const f = policyFile("We retain analytics data for 90 days.");
  const parent = f.discovery[1].visit;
  const visit = structuredClone(parent);
  visit.document = "vendors";
  parent.detail!.review!.links = ["vendors"];
  visit.detail!.review!.linkedFrom = 2;
  visit.notice = inspectNotice("Third-Party Tools and Sites\n\nGoogle Analytics", false, true,
    { domain: "example.org", blocks: [], detail: visit.detail! });
  f.discovery.push({ path: "/vendors", visit });
  const home = f.profiles[0].visits[0];
  home.recipients.push({ site: "googletagmanager.com", attempts: 1, responses: 1, scripts: 1, posts: 0, firstResponse: 50,
    afterDecision: 0, queryEchoes: 0, fragmentEchoes: 0 });
  const g = addFlow(home, { route: "google-analytics-tag" });
  const result = analyze(seal(f));
  assert.deepEqual(result.source.mentioned, ["Google Analytics"]);
  assert.deepEqual(result.source.mentioned, ["Google Analytics"]);
  assert.match(result.source.services[0].answer, /linked document · D3/);
  assert.equal(result.source.services[0].terms[0].block, 2);
  assert.match(result.source.services[0].pointers[0], /review\/flows\/0$/);
  assert.match(markdown(seal(f), result), /Name matched in a linked document · D3/);
  assert.deepEqual(result.source.unmatched, []);
  assert.equal(result.source.statements[0].task, "Request records");
  assert.match(result.source.statements[0].answer, /Server retention is unknown/);
  g.pageMatch = true;
  assert.throws(() => seal(f));
  g.pageMatch = false;
  g.script = false;
  assert.throws(() => seal(f));
  g.script = true;
  for (const from of [1, 3, null]) {
    visit.detail!.review!.linkedFrom = from;
    assert.throws(() => seal(f));
  }
  visit.detail!.review!.linkedFrom = 2;
  parent.detail!.review!.links = [];
  assert.throws(() => seal(f));
  const v2 = asCurrent(measured());
  v2.intent = { ...intent, version: SECOND_VERSION, repeat: false };
  assert.throws(() => seal(v2));
  delete v2.location;
  assert.throws(() => seal(v2));
  for (const v of [...v2.discovery.map(d => d.visit), ...v2.profiles.flatMap(p => p.visits)]) delete v.detail!.review;
  assert.equal(seal(v2).evidence.intent.version, SECOND_VERSION);
});

test("all policy follow-up plans preserve both primary rounds and the visit ceiling", () => {
  for (let mask = 0; mask < 256; mask++) {
    const f = policyFile();
    const repeat = !!(mask & 1);
    f.intent = { ...intent, version: ONLINE_VERSION, choices: !!(mask & 2), markers: !!(mask & 4), repeat };
    f.related = mask & 8 ? "/products" : null;
    for (const name of ["web-notice", "settings", "opt-out", "vendors", "cookie-notice"] as const) {
      if (name === "settings" && !(mask & 16) || name === "opt-out" && !(mask & 32) ||
        name === "vendors" && !(mask & 64) || name === "cookie-notice" && !(mask & 128) ||
        repeat && f.discovery.length === 6) continue;
      const v = clean(step(name));
      if (name === "settings") { v.control = "radio"; v.preferenceControl = true; }
      if (name === "opt-out") v.control = "telemetry";
      f.discovery.push({ visit: v, path: "/" + name });
    }
    const design = schedule(f);
    const ceiling = visitCeiling(f.intent.choices, f.intent.markers);
    assert.equal(ceiling, f.intent.choices ? VISIT_LIMIT : f.intent.markers ? 27 : 25);
    assert.ok(design.flatMap(t => t.visits).length + f.discovery.length <= ceiling, String(mask));
    for (const mode of ["default", "dnt", "gpc"]) {
      assert.deepEqual(design.filter(t => t.variant === mode && t.round < 3).map(t => t.round), [1, 2]);
    }
    const extra = design.filter(t => t.round === 3);
    assert.deepEqual(extra.map(t => t.variant), extra.length ? ["default", "dnt"] : []);
    assert.ok(extra.every(t => t.visits.length === 1 && t.visits[0].document === "entry"));
  }
});

test("private case round trips original file bytes, including whitespace and BOM, without granting the notes an issuer", async t => {
  const folder = mkdtempSync(join(tmpdir(), "sbl-case-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const { bundle, trusted } = issued(policyFile());
  const raw = "\ufeff  " + JSON.stringify(bundle, null, 2) + "\r\n";
  const file = new Blob([raw]);
  const source = await readPrivateFile(file, signal, file.size);
  assert.equal(source, raw);
  const imported = await openInvestigation(file, signal);
  assert.ok("online" in imported && imported.original === raw);
  const first = await addStudy(null, source);
  assert.equal(first.studies[0].sha256, createHash("sha256").update(raw).digest("hex"));
  const note = "Unpublished claim https://private.example.org/#identifier";
  let book = annotate(first, 0, "reviewer", "note", note);
  book = annotate(book, 0, "reviewer", "correction", "The previous hypothesis could not be confirmed.");
  book = annotate(book, 0, "custodian", "transfer", "Study 1 received by custodian.");
  book = annotate(book, 0, "custodian", "timestamp", "Receipt kept separately", "4".repeat(64));
  book = annotate(book, 0, "reviewer", "key", "", trusted.sha256);
  assert.throws(() => annotate(book, 0, "reviewer", "key", "", "0".repeat(64)));
  assert.throws(() => annotate(book, 0, "reviewer", "reminder", "2026-02-30"));
  assert.throws(() => annotate(book, 0, "reviewer", "note", "x\u202ey"));
  const { updated, body } = makeBrief(book, 0);
  assert.doesNotMatch(body, /example|private|claim |https?:|_ga|2026-|[a-f0-9]{32}/i);
  assert.equal(updated.log.at(-1)?.reference, bytesHash(body));
  const saved = encodeCase(updated);
  const restored = await openCase(saved);
  assert.deepEqual(restored, updated);
  assert.equal(restored.studies[0].raw, raw);
  assert.equal(first.log.length, 1);
  assert.notEqual(first.checkpoint, updated.checkpoint);
  assert.equal(pinnedEntries(updated, first.checkpoint), 1);
  assert.equal(pinnedEntries(updated, updated.checkpoint), updated.log.length);
  assert.equal(pinnedEntries(updated, "0".repeat(64)), 0);
  assert.equal(pinnedEntries(first, updated.checkpoint), 0);
  await assert.rejects(openCase(saved, AbortSignal.abort()));
  await assert.rejects(openCase(saved.replace("Unpublished", "Disputed")));
  await assert.rejects(openCase(saved.replace('{"schema":', '{"schema":"sbl-case/1","schema":')));
  await assert.rejects(openCase(saved.replace("sbl-interpretation/1", "sbl-interpretation/2")));
  const forged = JSON.parse(saved);
  forged.originals[0] = raw + " ";
  await assert.rejects(openCase(JSON.stringify(forged)));
  const cut = JSON.parse(saved);
  cut.log.pop();
  await assert.rejects(openCase(JSON.stringify(cut)));
  await assert.rejects(readPrivateFile(file, signal, file.size - 1));
  await assert.rejects(readPrivateFile(new Blob([Uint8Array.of(255)]), signal, 16));

  const name = join(folder, "file.json");
  const key = join(folder, "issuer.json");
  writeFileSync(name, saved);
  writeFileSync(key, JSON.stringify(trusted));
  const verify = (pin: string) => spawnSync(process.execPath, ["scripts/verify-investigation-case.mjs", name, pin, key],
    { encoding: "utf8" });
  const run = verify(restored.checkpoint);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(JSON.parse(run.stdout).studies[0].signature, "verified against supplied key");
  assert.doesNotMatch(run.stdout, /example|private|Unpublished/);
  assert.equal(verify(first.checkpoint).status, 1);
  writeFileSync(name, "\ufeff" + saved);
  assert.equal(verify(restored.checkpoint).status, 0);
  assert.deepEqual(await openCase("\ufeff" + saved), restored);
  writeFileSync(name, "\ufeff\ufeff" + saved);
  assert.equal(verify(restored.checkpoint).status, 1);
  await assert.rejects(openCase("\ufeff\ufeff" + saved));
  writeFileSync(name, saved.replace("Unpublished", "Altered"));
  assert.equal(verify(restored.checkpoint).status, 1);
});

test("compare only chronological studies on the same origin, preserving prior evidence when a retest cannot be interpreted", async () => {
  const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const input = policyFile();
  for (const p of input.profiles) for (const v of p.visits) v.observed.region = "US";
  const a = issued(input, pair).bundle;
  const initial = await addStudy(null, JSON.stringify(a));
  await assert.rejects(addStudy(initial, JSON.stringify(a)));
  const next = structuredClone(input);
  next.startedAt = "2026-01-02T00:00:00.000Z";
  await assert.rejects(addStudy(initial, JSON.stringify(issued(next, pair).bundle)));
  next.intent.requestId = "2".repeat(32);
  const b = issued(next, pair).bundle;
  const book = await addStudy(initial, JSON.stringify(b));
  assert.equal((await openCase(encodeCase(book))).studies.length, 2);
  // Recomputing the local log must not let an earlier study stand in
  // for the next original. The new bytes must be bound to their own row.
  const misbound = JSON.parse(encodeCase(book));
  const event = misbound.log[1];
  event.study = misbound.log[0].study;
  event.reference = misbound.log[0].reference;
  delete event.sha256;
  event.sha256 = studyDigest(event);
  misbound.checkpoint = studyDigest({
    schema: misbound.schema, interpretation: misbound.interpretation, entries: 2, latest: event.sha256
  });
  await assert.rejects(openCase(JSON.stringify(misbound)));
  const result = compareStudies(a, b);
  assert.equal(result.blocked, null);
  assert.equal(result.paired[0].result, "Same recorded count");
  assert.match(result.notices[0].result, /Same normalized text/);
  assert.equal(result.notices[0].changes[0].change, "same quote");
  const changed = structuredClone(next);
  const doc = changed.discovery[1].visit;
  doc.notice = inspectNotice("Updated January 1, 2026\n\nWe do not use Google Analytics.", false, true,
    { domain: "example.org", blocks: [], detail: doc.detail! });
  changed.profiles = changed.profiles.filter(p => p.round !== 3);
  const notice = compareStudies(a, issued(changed, pair).bundle).notices[0];
  assert.equal(notice.laterDate, "updated 2026-01-01");
  assert.deepEqual(notice.changes.map(x => x.change), ["earlier match only", "later match only"]);
  assert.equal(notice.changes[1].earlier, null);
  assert.equal(notice.changes[1].later, "/evidence/discovery/1/visit/notice/statements/0");
  assert.match(compareStudies(a, issued(next).bundle).blocked!, /signing key changed/);
  assert.match(compareStudies(a, seal(next)).blocked!, /signed scanner/);
  assert.equal(compareStudies(a, seal(next)).notices[0].result, "Document comparison withheld");
  const otherBuild = issued(changed, pair, "3".repeat(40)).bundle;
  const withheld = compareStudies(a, otherBuild);
  assert.match(withheld.blocked!, /revision changed/);
  assert.equal(withheld.notices[0].result, "Document comparison withheld");
  assert.equal(withheld.notices[0].laterDate, "updated 2026-01-01");
  assert.deepEqual(withheld.notices[0].changes, []);
  const incomplete = structuredClone(changed);
  const partial = incomplete.discovery[1].visit;
  partial.observed.gaps.push("decoding");
  const gapped = compareStudies(a, await openDownload(JSON.stringify(issued(incomplete, pair).bundle)));
  assert.equal(gapped.notices[0].result, "Document comparison withheld");
  assert.equal(gapped.notices[0].laterDate, "updated 2026-01-01");
  assert.deepEqual(gapped.notices[0].changes, []);
  partial.observed.gaps = [];
  partial.notice = inspectNotice("Updated January 1, 2026", true, true,
    { domain: "example.org", blocks: [], detail: partial.detail! });
  const clipped = compareStudies(a, await openDownload(JSON.stringify(issued(incomplete, pair).bundle)));
  assert.equal(clipped.notices[0].result, "Document comparison withheld");
  assert.equal(clipped.notices[0].laterDate, null);
  assert.deepEqual(clipped.notices[0].changes, []);
  incomplete.discovery.pop();
  assert.equal(compareStudies(a, issued(incomplete, pair).bundle).notices[0].result, "No comparable document");
  next.profiles[0].visits[0].observed.region = "CA";
  assert.match(compareStudies(a, issued(next, pair).bundle).paired[0].reason!, /region/);
  next.profiles[0].visits[0].observed.region = "US";
  next.profiles[0].visits[0].observed.gaps.push("signal");
  assert.equal(compareStudies(a, issued(next, pair).bundle).paired[0].result, "Comparison withheld");
  next.chromium = "152.0.0.0";
  assert.match(compareStudies(a, issued(next, pair).bundle).blocked!, /browser build/);
  assert.equal(initial.studies.length, 1);
});

test("withheld passages keep both block anchors without publishing the exception text", () => {
  const phrase = "We do not use Google Analytics.";
  const outer = "For registered users. Code private-synthetic-value.";
  const value = outer + "\n\nWeb statistics\n\n" + phrase;
  const file = policyFile(phrase);
  const visit = file.discovery[1].visit;
  const inspect = (body: string, truncated = false) => inspectNotice(body, truncated, true,
    { domain: "example.org", detail: visit.detail!, blocks: [], scope: true });
  for (const [input, reason] of [
    [phrase + " Except for some tools.", "exception"],
    ["California residents\n\n" + phrase, "region"],
    ["Previous policy\n\n" + phrase, "example"],
    [phrase + "\n\n" + phrase, "repeated"],
    ["We use Google Analytics.\n\n" + phrase, "competing"]
  ]) {
    const record = inspect(input);
    assert.deepEqual(record.statements, []);
    assert.equal(record.withheld?.[0]?.reason, reason, input);
  }
  assert.equal(inspect(value, true).withheld, undefined);
  assert.equal(inspect("Someone says " + phrase).withheld, undefined);
  visit.notice = inspect(value);
  const release = () => openBundle(JSON.stringify(seal(file)));
  const bundle = release(), report = analyze(bundle);
  assert.equal(report.source.statements.length, 0);
  const [w] = report.source.withheld;
  assert.equal(w.reason, "region");
  assert.equal(w.passage.block, 3);
  assert.equal(w.context.block, 1);
  assert.equal(w.passage.sha256, bytesHash(phrase));
  assert.equal(w.context.sha256, bytesHash(outer));
  assert.equal(w.pointer, "/evidence/discovery/1/visit/notice/withheld/0");
  assert.equal(snapshotReview(bundle, 2, phrase).match, "unmatched");
  assert.deepEqual(snapshotReview(bundle, 2, value).context, ["no-google-analytics"]);
  assert.match(markdown(bundle, report), /Withheld from comparison/);
  assert.ok(studyView(bundle, "cited").questions.some(q => q.pointers.includes(w.pointer)));
  assert.doesNotMatch(JSON.stringify(bundle), /private-synthetic-value/);
  assert.doesNotMatch(JSON.stringify(studyView(bundle, "reduced")), /Google Analytics|private-synthetic|withheld|no-google/);
  file.intent.version = "sbl-online/7";
  assert.throws(release);
  file.intent.version = ONLINE_VERSION;
  const row = visit.notice.withheld![0];
  row.context.block = row.passage.block;
  assert.throws(release);
  row.context.block = 1;
  row.statement.quote = "This is untrusted prose.";
  assert.throws(release);
});

test("new policy checks distinguish container responses from analytics tags and separate DNT from GPC", () => {
  for (const [text, kind] of [
    ["We do not use Google Tag Manager.", "no-tag-manager"],
    ["This website uses Google Tag Manager (GTM).", "tag-manager-use"],
    ["We use Google Analytics 4.", "google-analytics-use"],
    ["We do not respond to Do Not Track signals.", "dnt-unsupported"]
  ]) {
    const file = policyFile(text);
    const v = file.discovery[1].visit;
    v.notice = inspectNotice(text, false, true, { domain: "example.org", detail: v.detail!, blocks: [], scope: true });
    const defaults = file.profiles.filter(p => p.variant === "default");
    for (const p of defaults) addFlow(p.visits[0], { route: "google-analytics-tag" });
    const result = () => analyze(openBundle(JSON.stringify(seal(file)))).source.statements[0];
    assert.equal(result().kind, kind);
    assert.equal(result().review, false);
    if (kind === "no-tag-manager") {
      assert.match(result().answer, /container responses.*0\/2/);
      for (const p of defaults) addFlow(p.visits[0], { route: "tag-manager" });
      assert.match(result().answer, /container responses.*2\/2/);
      assert.equal(result().review, true);
    }
    file.intent.version = "sbl-online/7";
    assert.throws(result);
  }
});

test("adjacent qualifications suppress general cookie and DNT conclusions", () => {
  for (const phrase of ["We do not use cookies.", "We honor Global Privacy Control.", adsPromise]) {
    assert.equal(analyze(seal(policyFile(phrase))).source.statements.length, 1);
    for (const text of [
      "California residents\n\n" + phrase, "For example. " + phrase,
      "Previous policy\n\n" + phrase, phrase + " Some exceptions apply.",
      phrase + " These provisions apply only to visitors from this region.",
      phrase + " The policy does not apply to our account portal."
    ]) assert.equal(analyze(seal(policyFile(text))).source.statements.length, 0, text);
  }
});

test("shared tag hosts, precise script routes, topic-only text and missing supplements remain distinct", () => {
  const f = policyFile("This notice addresses advertising and analytics.");
  const home = f.profiles[0].visits[0];
  const notice = f.discovery[1].visit;
  const inspect = () => analyze(seal(f)).source;
  home.recipients.push({ site: "googletagmanager.com", attempts: 1, responses: 1, scripts: 1, posts: 0,
    firstResponse: 200, afterDecision: 0, queryEchoes: 0, fragmentEchoes: 0 });
  assert.deepEqual(inspect().services, []);
  const flow = addFlow(home, { route: "google-tag" });
  assert.deepEqual(inspect().services, []);
  flow.route = "google-analytics-tag";
  assert.match(inspect().services[0].answer, /analytics topic appeared in D2/);
  assert.ok(inspect().services[0].pointers.includes("/evidence/discovery/1/visit/notice/topics"));
  assert.deepEqual(inspect().unmatched, ["Google Analytics"]);
  notice.detail!.review!.links.push("outside");
  assert.deepEqual(inspect().unmatched, []);
  assert.match(inspect().services[0].answer, /Coverage is incomplete/);
  notice.notice = inspectNotice("We also discuss using GA4.", false, true, {domain: "example.org", blocks: [], detail: notice.detail!});
  assert.match(inspect().services[0].answer, /Name matched in the notice · D2/);
  assert.equal(inspect().services[0].terms[0].alias, "ga4");
  flow.route = "tag-manager";
  assert.equal(inspect().services[0].name, "Google Tag Manager");
  assert.ok(!inspect().mentioned.includes("Google Tag Manager"));
});

test("ordinary words are withheld from both named and missing service lists, and no surrounding prose leaves the page", () => {
  const f = policyFile("For clarity, adjust the font size of this segment. Private marker xyz987.");
  const home = f.profiles[0].visits[0];
  const notice = f.discovery[1].visit;
  home.recipients.push({ site: "clarity.ms", attempts: 1, responses: 1, scripts: 1, posts: 0,
    firstResponse: 200, afterDecision: 0, queryEchoes: 0, fragmentEchoes: 0 });
  const answer = analyze(seal(f)).source;
  assert.ok(!answer.mentioned.includes("Microsoft Clarity"));
  assert.deepEqual(answer.unmatched, []);
  assert.ok(answer.services[0].uncertain);
  assert.match(answer.services[0].answer, /ordinary word/);
  assert.match(markdown(seal(f), analyze(seal(f))), /“clarity” \(ambiguous\) · Text block 1/);
  assert.doesNotMatch(JSON.stringify(seal(f)), /xyz987|font size/);
  notice.notice = inspectNotice("For clarity, read the next block.\n\nWe use Microsoft Clarity.", false, true,
    { domain: "example.org", blocks: [], detail: notice.detail! });
  const direct = analyze(seal(f)).source;
  assert.ok(direct.mentioned.includes("Microsoft Clarity"));
  assert.deepEqual(direct.unmatched, []);
  assert.equal(direct.services[0].terms[0].alias, "microsoft clarity");
  assert.equal(direct.services[0].terms[0].block, 2);
  const hit = notice.detail!.review!.names[0];
  hit.alias = "google analytics";
  assert.throws(() => seal(f));
  hit.alias = "clarity";
  assert.throws(() => seal(f));
  hit.alias = "microsoft clarity";
  notice.notice.mentioned = [];
  assert.throws(() => seal(f));
});

test("portable findings use bounded per-study citations, distinguish a page address from an identity and keep reduced data separate", async () => {
  const file = policyFile();
  const first = file.profiles[0].visits[0];
  const script = addFlow(first);
  const sent = addFlow(first, { site: "collect.net", route: "other", script: false, fields: ["page-address"],
    pageMatch: true, started: 400, method: "POST" });
  first.detail!.initiators.push({ request: sent.position, script: 1, site: script.site, source: script.position,
    target: sent.site, resource: "fetch", method: sent.method, status: sent.status, line: 2, column: 3 });
  addFlow(file.profiles[1].visits[0], { ...sent, position: 2 });
  const raw = "\ufeff " + JSON.stringify(issued(file).bundle) + "\r\n";
  const book = annotate(await addStudy(null, raw), 0, "reviewer", "note", "PRIVATE-ANNOTATION");
  const schema = JSON.parse(readFileSync("public/schemas/investigation-findings.v1.schema.json", "utf8"));
  const valid = new Ajv2020({ strict: true }).compile(schema);
  const cited = portable(book.studies, "cited");
  assert.equal(valid(cited), true, JSON.stringify(valid.errors));
  assert.doesNotMatch(JSON.stringify(cited), /PRIVATE-ANNOTATION|requestId|publicKey"|signature":"[0-9a-f]/);
  const study = cited.studies[0];
  assert.equal(study.originalSha256, bytesHash(raw));
  assert.ok(portableMarkdown(cited).includes(bytesHash(raw)));
  const [claim] = study.statements;
  assert.equal(claim.kind, "dnt-ads");
  assert.equal(claim.experiments[0].support, "mixed");
  assert.equal(claim.experiments[0].matched, 1);
  assert.deepEqual(claim.experiments[0].slots, file.profiles.flatMap((p, i) => p.variant === "default" ? ["P" + (i + 1) + ".1"] : []));
  assert.ok(study.questions.some(q => q.id === claim.id && q.pointers.includes(claim.pointer)));
  assert.equal(claim.context?.sha256, bytesHash(claim.quote));
  assert.match(study.questions[1].answer, /matched the public test page address/);
  assert.equal(study.traces.find(t => t.visit === "P1.1" && t.position === sent.position)?.chain[0].route, script.route);
  assert.deepEqual(study.traces.find(t => t.visit === "P2.1" && t.position === 2)?.chain, []);
  assert.match(portableMarkdown(cited), /Alternative to rule out/);
  const original = JSON.parse(raw.trim());
  for (const row of [...study.traces, ...study.questions, ...study.counts]) {
    for (const path of row.pointers) {
      assert.doesNotMatch(path, /-1/);
      assert.notEqual(path.split("/").slice(1).reduce((v, k) => v[k], original), undefined, path);
    }
  }
  const reduced = portable(book.studies, "reduced");
  assert.equal(valid(reduced), true, JSON.stringify(valid.errors));
  assert.doesNotMatch(JSON.stringify(reduced) + portableMarkdown(reduced),
    /PRIVATE-ANNOTATION|example\.org|collect\.net|googletagmanager\.com|2026-01|\/privacy|[a-f0-9]{64}/i);
  assert.equal(valid({ ...cited, disclosure: "reduced" }), false);
  assert.equal(valid({ ...reduced, freeText: "leak" }), false);
  file.stop = "time";
  file.profiles.length = 1;
  const stopped = portable([{ bundle: seal(file) }], "cited").studies[0];
  assert.ok(stopped.visits.some(v => !v.reached && v.pointer === null));
  assert.ok(stopped.counts.some(m => m.planned && !m.tested && m.matched === null && m.support === "unknown"));
});

test("study CLI verifies byte and issuer pins, fails closed on a different case edition and never exports notes", async t => {
  const folder = mkdtempSync(join(tmpdir(), "portable-study-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const path = join(folder, "study.json"), key = join(folder, "key.json");
  const { bundle, trusted } = issued(policyFile());
  const text = "\ufeff  " + JSON.stringify(bundle) + "\n";
  writeFileSync(path, text);
  writeFileSync(key, JSON.stringify(trusted));
  const call = async (...args: string[]) => {
    let out = "", err = "";
    const status = await findingsCommand([path, ...args], s => { out += s; }, s => { err += s; });
    assert.doesNotMatch(err + out, /PRIVATE-ANNOTATION|private-folder-name/);
    if (status) {
      assert.equal(out, "");
      assert.doesNotMatch(err, /example\.org|study.json|key.json/);
      return null;
    }
    assert.equal(err, "");
    return JSON.parse(out);
  };
  const hash = bytesHash(text);
  const reduced = await call("--expected-sha256", hash, "--trusted-key", key);
  assert.equal(reduced.integrity.pinnedIssuer, true);
  assert.equal(reduced.disclosure, "reduced");
  assert.equal((await call("--disclosure", "cited")).studies[0].originalSha256, hash);
  assert.equal(await call("--checkpoint", hash), null);
  assert.equal(await call("--expected-sha256", bytesHash(text.trim())), null);
  assert.equal(await call("--disclosure", "cited", "--disclosure", "reduced"), null);
  const original = await addStudy(null, text);
  const updated = annotate(original, 0, "reviewer", "note", "PRIVATE-ANNOTATION");
  writeFileSync(path, encodeCase(updated));
  assert.equal(await call("--checkpoint", original.checkpoint), null);
  const read = await call("--checkpoint", updated.checkpoint, "--trusted-key", key, "--disclosure", "cited");
  assert.equal(read.integrity.pinnedCheckpoint, true);
  assert.equal(read.studies[0].originalSha256, hash);
  writeFileSync(key, JSON.stringify(issued(policyFile()).trusted));
  assert.equal(await call("--trusted-key", key), null);
  writeFileSync(path, '{"schema":"sbl-case/1","schema":"sbl-case/1"}');
  assert.equal(await call(), null);
});

test("local evidence transport confines sections, recovers after invalid frames and permits proposals without authorization", async () => {
  const projection = portable([{ bundle: seal(policyFile()) }], "reduced");
  const service = privateService(projection);
  const read = { study: 1, offset: 0, section: "counts" };
  for (const fields of [{ ...read, path: "secret" }, { ...read, study: 2 }, { ...read, section: "source" },
    { ...read, offset: -1 }, { ...read, offset: 20_001 }, { ...read, section: "__proto__" }]) {
    assert.ok(service.call("read_section", fields).error);
  }
  for (const payload of [{ topic: "policy", authorized: true }, { topic: "signals", domain: "example.org" },
    { topic: "refusal&site=example.org" }, { topic: "constructor" }]) assert.ok(service.call("propose", payload).error);
  assert.equal(service.call("propose", { topic: "refusal" }).data?.review,
    "https://sitebehavior.org/investigate/live/#review=refusal");
  assert.deepEqual(service.call("read_section", read).data?.rows, projection.studies[0].counts.slice(0, 12));
  const rpc = (method: string, id?: number, params = {}) => JSON.stringify({ jsonrpc: "2.0", method, params, id }) + "\n";
  const meta = { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} } };
  const input = Buffer.concat([Buffer.from('{"a":1,"a":2}\n'), Buffer.of(0xff, 10), Buffer.alloc(MCP_BYTES + 1, 32),
    Buffer.from("\n" + rpc("notifications/initialized") + rpc("server/discover", 5, meta) +
      rpc("tools/call", 6, { name: "read_section", arguments: read }) +
      rpc("tools/call", 7, { name: "visit", arguments: {} }) + rpc("tools/list", 8) +
      rpc("tools/call", 9, { name: "overview" }) + rpc("tools/call", 10, { name: "compare", ...meta }) +
      rpc("tools/call", 11, { name: "read_section" }) +
      [null, [], true, "secret"].map((value, i) => rpc("tools/call", 12 + i, { name: "overview", arguments: value })).join(""))]);
  async function* frames() {
    for (let pos = 0; pos < input.length; pos += 47) yield input.subarray(pos, pos + 47);
  }
  const messages: string[] = [];
  await serve(service, frames(), async text => { messages.push(text); });
  const replies = messages.map(line => JSON.parse(line));
  assert.equal(replies.length, 14);
  assert.deepEqual(replies.slice(0, 3).map(reply => reply.error.code), [-32700, -32700, -32700]);
  assert.equal(replies[3].result.resultType, "complete");
  assert.equal(replies[4].result.structuredContent.nextOffset, 12);
  assert.equal(replies[5].error.code, -32602);
  assert.deepEqual(replies[6].result.tools.map((t: { name: string }) => t.name), ["overview", "read_section", "compare", "propose"]);
  assert.deepEqual(replies[7].result.structuredContent, service.call("overview", {}).data);
  assert.deepEqual(replies[8].result.structuredContent.comparisons, []);
  assert.equal(replies[8].result.resultType, "complete");
  assert.equal(replies[9].result.isError, true);
  assert.deepEqual(replies.slice(10).map(r => r.error.code), [-32602, -32602, -32602, -32602]);
  assert.doesNotMatch(messages.join(""), /example\.org|secret|2026-01/);
});

test("only provider metadata and a fixed scanner probe can establish a US start, never target or visitor headers", async t => {
  const env = {
    CLOUDFLARE_REGION: "enam", CLOUDFLARE_LOCATION: "east", CLOUDFLARE_COUNTRY_A2: "US",
    SITE_BEHAVIOR_LAB_SCANNER_EGRESS: "cloudflare-containers"
  } as NodeJS.ProcessEnv;
  const current: Intent = { ...intent, version: ONLINE_VERSION, repeat: false, requireUS: true as const };
  assert.ok(parseInvestigation(JSON.stringify(current)).ok);
  for (const extra of [{ requireUS: false }, { requireUS: "true" }, { location: "US" }, { version: THIRD_VERSION }]) {
    assert.equal(parseInvestigation(JSON.stringify({ ...current, ...extra })).ok, false);
  }
  let calls = 0;
  let expectedOrigin = "https://scan.sitebehavior.org";
  let country = "US";
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    calls++;
    assert.equal(url, expectedOrigin + EXIT_PATH);
    assert.deepEqual(init.headers, { [EXIT_HEADER]: "1" });
    assert.equal(init.credentials, "omit");
    assert.equal(init.redirect, "error");
    assert.equal(init.method, "HEAD");
    assert.equal(init.body, undefined);
    return exitResponse(new Request(url, init), { country, regionCode: "IL" });
  });
  await assert.rejects(checkExit(current, signal, { ...env, SITE_BEHAVIOR_LAB_SCANNER_EGRESS_REGION: "US" }), LocationUnavailable);
  await assert.rejects(checkExit(current, signal, { ...env, CLOUDFLARE_LOCATION: "" }), LocationUnavailable);
  assert.equal(await checkExit(intent, signal, env), undefined);
  assert.equal(calls, 0);
  const after = await checkExit(current, signal, env);
  assert.deepEqual(stableExit(await after!()), { country: "US", state: "IL" });
  assert.equal(calls, 2);
  expectedOrigin = "https://staging.example.org";
  const early = new AbortController();
  const configured = { ...env, SITE_BEHAVIOR_LAB_INVESTIGATION_EXIT_ORIGIN: expectedOrigin };
  const ending = await checkExit(current, early.signal, configured, signal);
  early.abort();
  assert.deepEqual(stableExit(await ending!()), { country: "US", state: "IL" });
  const invalid = { ...configured, SITE_BEHAVIOR_LAB_INVESTIGATION_EXIT_ORIGIN: expectedOrigin + "/unexpected" };
  await assert.rejects(checkExit(current, signal, invalid), LocationUnavailable);
  assert.equal(calls, 4);
  expectedOrigin = "https://scan.sitebehavior.org";
  const change = await checkExit(current, signal, env);
  country = "CA";
  assert.equal(stableExit(await change!()), null);
  await assert.rejects(checkExit(current, signal, env), LocationUnavailable);
  const response = (headers: Record<string,string>, cf?: unknown, method = "HEAD", query = "") =>
    exitResponse(new Request("https://scanner.invalid" + EXIT_PATH + query, { method, headers }), cf);
  const accepted = { [EXIT_HEADER]: "1" };
  for (const h of ["origin", "cookie", "authorization", "referer"]) {
    assert.equal(response({ ...accepted, [h]: "x" }).status, 404);
  }
  assert.equal(response({}).status, 404);
  assert.equal(response(accepted, {}, "GET").status, 404);
  assert.equal(response(accepted, {}, "HEAD", "?site=x").status, 404);
  const unknown = response({ ...accepted, "cf-ipcountry": "US", [EXIT_COUNTRY]: "US" });
  assert.equal(unknown.headers.get(EXIT_COUNTRY), null);
  const result = response(accepted, { country: "US", regionCode: "INVALID", city: "SECRET" });
  assert.equal(result.headers.get(EXIT_COUNTRY), "US");
  assert.equal(result.headers.get(EXIT_STATE), null);
  assert.equal(result.headers.get("access-control-allow-origin"), null);
  assert.match(result.headers.get("cache-control")!, /no-store/);
  assert.doesNotMatch(JSON.stringify([...result.headers]), /SECRET|INVALID/);
  assert.equal(await result.text(), "");
});

test("equal counts cannot conceal different domains in either the original or a matched retest", async () => {
  const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const early = policyFile(), late = structuredClone(early);
  late.startedAt = "2026-01-02T00:00:00.000Z";
  late.intent.requestId = "2".repeat(32);
  const home = (f: Case, round: number) => f.profiles.find(p => p.variant === "default" && p.round === round)!.visits[0];
  pixel(home(early, 1), "example.net");
  pixel(home(early, 2), "example.com");
  pixel(home(late, 1), "example.com");
  pixel(home(late, 2), "example.com");
  const signed = (file: Case) => openDownload(JSON.stringify(issued(file, key).bundle));
  const a = await signed(early), b = await signed(late);
  const shown = analyze(a).notes.find(n => n.key === "variation-entry")!;
  assert.match(shown.answer, /Default · 1 then 1 \(spread 0\)\. 0 in both\. Round 1 only · example\.net\. Round 2 only · example\.com/);
  assert.deepEqual(shown.refs.filter(ref => ref.sample.mode === "default").map(ref => ref.sample.round), [1, 2]);
  const [row, noResponses] = compareStudies(a, b).variation;
  assert.equal(row.spread, 0);
  assert.deepEqual(row.changes, ["Round 1 · 0 in both. Earlier only · example.net. Later only · example.com."]);
  assert.deepEqual(noResponses.changes, []);
  const studies = [{ bundle: a }, { bundle: b }];
  const cited = portable(studies, "cited");
  const text = portableMarkdown(cited);
  assert.match(text, /Round 1 · 0 in both\. Earlier only · example\.net\. Later only · example\.com/);
  assert.match(text, /Neither study recorded a third-party 2xx response/);
  const reduced = portable(studies, "reduced");
  assert.doesNotMatch(JSON.stringify(reduced) + portableMarkdown(reduced), /example\.(org|net|com)|Earlier only|Round 1 only/);
  assert.doesNotMatch(reviewerBrief(a), /example\.(org|net|com)/);
  home(late, 1).incompleteNetwork = true;
  const gap = await signed(late);
  assert.equal(compareStudies(a, gap).variation[0].changes, null);
  assert.doesNotMatch(JSON.stringify(portable([{ bundle: a }, { bundle: gap }], "cited").comparisons), /example\.net|Earlier only/);
  late.chromium = "152.0.0.0";
  assert.deepEqual(compareStudies(a, await signed(late)).variation, []);
});

test("the domain inventory groups subdomains and excludes attempts and first-party responses", () => {
  const file = measured();
  const receipt = (site: string, success = true) => ({
    site, attempts: 1, responses: success ? 1 : 0, scripts: 0, posts: 0, firstResponse: success ? 100 : null,
    afterDecision: 0, queryEchoes: 0, fragmentEchoes: 0
  });
  for (const profile of file.profiles.filter(p => p.variant === "default")) {
    profile.visits[0].recipients.push(receipt("sub.example.org"), receipt("only-attempted.net", false),
      receipt("a.example.com"), receipt("b.example.com"), receipt(profile.round === 1 ? "first.net" : "last.net"));
  }
  const note = analyze(seal(file)).notes.find(n => n.key === "variation-entry")!;
  assert.match(note.answer, /Default · 2 then 2 \(spread 0\)\. 1 in both\. Round 1 only · first\.net\. Round 2 only · last\.net/);
  assert.doesNotMatch(note.answer, /only-attempted|example\.(org|com)/);
});

test("a saved retest can show four ordered visits per setting without filling gaps or pooling regions", async () => {
  const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const initial = policyFile(undefined, "/second");
  const next = structuredClone(initial);
  next.startedAt = "2026-01-02T00:00:00.000Z";
  next.intent.requestId = "2".repeat(32);
  const home = (file: Case, mode: string, round: number) =>
    file.profiles.find(p => p.variant === mode && p.round === round)!.visits.find(v => v.document === "entry")!;
  pixel(home(initial, "default", 1), "example.net");
  pixel(home(next, "gpc", 2), "example.net");
  const a = await openDownload(JSON.stringify(issued(initial, pair).bundle));
  const b = await openDownload(JSON.stringify(issued(next, pair).bundle));
  const result = compareStudies(a, b).variation;
  assert.equal(result.length, 6);
  const gpc = result.find(r => r.mode === "gpc" && r.doc === "entry")!;
  assert.deepEqual(gpc.values, [0, 0, 0, 1]);
  assert.deepEqual(gpc.differences, [-1, 0, 0, 1]);
  assert.equal(gpc.spread, 1);
  assert.deepEqual(result.find(r => r.mode === "gpc" && r.doc === "related")!.differences, [0, 0, 0, 0]);
  const studies = [{ bundle: a }, { bundle: b }];
  const cited = portable(studies, "cited");
  const schema = JSON.parse(readFileSync("public/schemas/investigation-findings.v1.schema.json", "utf8"));
  const valid = new Ajv2020({ strict: true }).compile(schema);
  assert.ok(valid(cited), JSON.stringify(valid.errors));
  const series = cited.comparisons[0].pairs.filter(p => p.test.includes("per primary visit"));
  assert.equal(series.length, 6);
  const row = series.find(p => p.test.startsWith("Homepage · GPC"))!;
  assert.equal(row.first, "0, 0 (" + gpc.first.join(", ") + ")");
  assert.equal(row.second, "0, 1 (" + gpc.second.join(", ") + ")");
  assert.match(portableMarkdown(cited), /Spread 1\. Differences from default -1, 0, 0, \+1/);
  assert.doesNotMatch(JSON.stringify(portable(studies, "reduced")), /per primary visit/);
  const compare = () => compareStudies(a, issued(next, pair).bundle);
  next.location!.before!.state = next.location!.after!.state = "NY";
  assert.deepEqual(compare().variation, []);
  next.location = structuredClone(initial.location);
  next.startedAt = "2026-01-01T00:00:00.050Z";
  assert.match(compare().blocked!, /overlap/);
  next.startedAt = b.evidence.startedAt;
  next.intent.requestId = initial.intent.requestId;
  assert.match(compare().blocked!, /identifier/);
  next.intent.requestId = b.evidence.intent.requestId;
  home(next, "default", 2).incompleteNetwork = true;
  const incomplete = compare().variation;
  assert.equal(incomplete[0].values, null);
  assert.equal(incomplete[0].spread, null);
  assert.equal(incomplete[1].differences, null);
  assert.deepEqual(incomplete[1].values, gpc.values);
  const missing = portable([{ bundle: a }, { bundle: issued(next, pair).bundle }], "cited")
    .comparisons[0].pairs.filter(p => p.test.includes("per primary visit"));
  assert.equal(missing[0].result, "Comparison withheld");
  assert.ok(missing[0].reason);
  assert.match(missing[1].result, /Differences from default withheld/);
});

test("signed geography separates comparable retests from regional contrasts and refuses incomplete or conflicting labels", async () => {
  const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const initial = policyFile();
  const first = issued(initial, pair).bundle;
  const second = structuredClone(initial);
  second.intent.requestId = "2".repeat(32);
  second.startedAt = "2026-01-02T00:00:00.000Z";
  const compare = () => compareStudies(first, issued(second, pair).bundle);
  assert.equal(compare().axis, "time");
  const blocked = (a: Case, b: Case, reason: string) => {
    const result = compareStudies(issued(a, pair).bundle, issued(b, pair).bundle);
    assert.equal(result.blocked, reason);
    assert.equal(result.axis, "unknown");
    assert.ok(result.paired.length && result.paired.every(p => p.result === "Comparison withheld" && p.reason === reason));
  };
  for (const [reason, change] of [
    ["The second study must be later.", (c: Case) => { c.startedAt = initial.startedAt; }],
    ["At least one study stopped early.", (c: Case) => { c.stop = "time"; c.profiles.pop(); }],
    ["The authorized checks differ.", (c: Case) => { c.intent.choices = true; }],
    ["Pages or controls differ.", (c: Case) => { c.discovery[0].path = "/info"; }],
    ["Different state coverage between the scanner region checks.", (c: Case) => {
      c.location!.before!.state = c.location!.after!.state = null;
    }]
  ] as const) {
    const changed = structuredClone(second);
    change(changed);
    blocked(initial, changed, reason);
  }
  const outsideUS = (file: Case, country: string) => {
    const point = { country, state: null };
    return { ...file, location: { placement: country, before: point, after: point } };
  };
  blocked(outsideUS(initial, "GB"), outsideUS(second, "DE"), "A regional comparison needs at least one US study.");
  const point = { country: "US", state: "VA" };
  second.location = { placement: "US", before: point, after: point };
  assert.equal(compare().axis, "region");
  assert.match(compare().paired[0].result, /across regions/);
  const exported = portable([{ bundle: first }, { bundle: issued(second, pair).bundle }], "reduced");
  assert.equal(exported.comparisons[0].locations, null);
  assert.doesNotMatch(JSON.stringify(exported), /US-CA|US-VA|country|placement|requireUS/);
  second.startedAt = "2026-01-02T00:00:00.001Z";
  assert.match(compare().blocked!, /24 hours/);
  second.startedAt = "2026-01-01T00:30:00.000Z";
  second.location.after = null;
  assert.match(compare().blocked!, /unverified/);
  second.location.after = { ...point, state: "MD" };
  assert.match(compare().blocked!, /changed/);
  second.location = { placement: "GB", before: { country: "GB", state: null }, after: { country: "GB", state: null } };
  assert.equal(compare().axis, "region");
  second.profiles[0].visits[0].observed.region = "US";
  assert.match(compare().paired[0].reason!, /conflicts/);
  assert.equal(compare().axis, "unknown");
  assert.match(analyze(seal(second)).region, /Conflicting/);
  const changed = structuredClone(first);
  changed.evidence.location!.after!.state = "NY";
  await assert.rejects(openDownload(JSON.stringify(changed)));
  second.intent = { ...intent, version: ONLINE_VERSION, repeat: false, requireUS: true };
  assert.throws(() => seal(second));
  delete second.location;
  assert.throws(() => seal(second));
  const older = policyFile();
  older.intent = { ...intent, choices: false, markers: false, repeat: false, version: THIRD_VERSION };
  assert.throws(() => seal(older));
  delete older.location;
  for (const v of [...older.discovery.map(d => d.visit), ...older.profiles.flatMap(p => p.visits)]) delete v.detail!.review!.contexts;
  const legacy = issued(older);
  assert.deepEqual(await openDownload(JSON.stringify(legacy.bundle)), legacy.bundle);
});

test("consent readers require explicit actions, consistent categories and unique cookies", () => {
  const yes = { name: "cookieyes-consent", value: "consentid:private,action:yes,consent:no,necessary:yes,performance:no,analytics:no,advertisement:no" };
  assert.equal(preferenceState([yes]).source, "cookieyes");
  assert.equal(carriedRefusal([yes.name + "=" + encodeURIComponent(yes.value)]), true);
  assert.equal(readPreference([yes], false, false).state.source, null);
  for (const value of [yes.value + ",analytics:yes", yes.value.replace("action:yes", "action:no"),
    yes.value.replace("analytics:no", "analytics:yes"), yes.value.replace("necessary:yes", "necessary:no"),
    yes.value.replace("advertisement:no", "advertisement:yes"), yes.value + ",custom:yes"]) {
    assert.equal(preferenceState([{ ...yes, value }]).source, null);
  }
  const stats = { name: "cmplz_statistics", value: "deny" };
  const choice = { name: "cmplz_banner-status", value: "dismissed" };
  assert.equal(preferenceState([stats, choice]).source, "complianz");
  for (const items of [[stats], [stats, choice, choice], [stats, choice, yes], [stats, { ...choice, value: "visible" }]]) {
    assert.equal(preferenceState(items).source, null);
  }
});

test("compatible analytics formats need both the endpoint and the required request shape", () => {
  const url = (path: string) => new URL(path, "https://example.org");
  const plausible = JSON.stringify({ name: "pageview", url: "https://example.org/secret", domain: "example.org" });
  const umami = JSON.stringify({ type: "event", payload: { website: "marker", hostname: "example.org", url: "/" } });
  assert.equal(measurementRoute(url("/api/event"), "POST", plausible), "plausible-event");
  assert.equal(measurementRoute(url("/api/event"), "GET", plausible), null);
  assert.equal(measurementRoute(url("/api/send"), "POST", plausible), null);
  assert.equal(measurementRoute(url("/api/send"), "POST", umami), "umami-event");
  assert.equal(measurementRoute(url("/api/send"), "POST", umami.replace("event", "identify")), null);
  assert.equal(measurementRoute(url("/matomo.php?idsite=12&rec=1"), "GET"), "matomo-record");
  assert.equal(measurementRoute(url("/matomo.php?idsite=12&rec=1"), "POST", "idsite=12"), null);
  assert.equal(measurementRoute(url("/matomo.php?rec=1"), "GET"), null);
  assert.equal(measurementRoute(url("/other"), "POST", plausible), null);
  assert.equal(measurementRoute(url("/api/event"), "POST", '{"name":"x",' + plausible.slice(1)), null);
});

test("a homepage-only third pair is counted once and does not invent a third related visit", () => {
  const f = policyFile("We do not load third-party advertising tags when your browser sends a GPC signal.", "/info");
  assert.deepEqual(f.profiles.filter(p => p.round === 3).map(p => p.variant), ["default", "gpc"]);
  for (const p of f.profiles.filter(p => p.variant === "default")) {
    for (const v of p.visits) {
      const o = v.observed;
      o.requests.push({ ...o.requests[0], position: ++o.requestsSeen, kind: "ga4", events: ["page_view"], client: 1 });
      v.beacons.push({ position: 2, format: "ga4", complete: true, categories: [] });
    }
  }
  const report = analyze(seal(f));
  assert.ok(report.visitor!.sections.find(s => s.mode === "gpc")!.contrast);
  assert.match(report.notes.find(n => n.key === "payload")!.answer, /both pages · 2\/2\./);
  const related = f.profiles.find(p => p.variant === "gpc")!.visits.find(v => v.document === "related")!;
  related.observed.gaps.push("signal");
  assert.equal(analyze(seal(f)).visitor!.sections.find(s => s.mode === "gpc")!.contrast, false);
});

test("a profile gap propagates to an entry but an incomplete capture cannot negate a positive", () => {
  const f = policyFile("We retain analytics data for 12 months.", "/info");
  const primary = f.profiles.length;
  const reversed = f.profiles.find(p => p.round === 2 && p.variant === "gpc")!;
  assert.equal(reversed.visits[0].document, "related");
  reversed.visits[0].observed.gaps.push("requests");
  assert.equal(schedule(f).length, primary + 2);
  const historical = structuredClone(f);
  historical.intent = { ...intent, version: "sbl-online/4", choices: false, markers: false, repeat: false };
  assert.equal(schedule(historical).length, primary);
  const archived = issued(historical).bundle;
  assert.equal(archived.receipt.claim.study, "sbl-online/4");
  assert.equal(seal(archived.evidence).sha256, archived.sha256);
  reversed.visits[0].observed.gaps = [];
  for (const p of f.profiles.filter(p => p.variant === "gpc")) {
    const v = p.visits.find(v => v.document === "entry")!;
    pixel(v, "example.net");
    v.incompleteNetwork = true;
  }
  assert.equal(schedule(f).length, primary);
  assert.equal(seal(f).evidence.profiles.length, primary);
});

test("a settled network failure keeps the attempt and a pending request still prevents a negative", () => {
  for (const failed of [true, false]) {
    const v = clean(step("entry"));
    const context = new EventEmitter();
    const finish = observeNetwork({ context: () => context } as unknown as import("playwright").Page, v, null);
    const request = { url: () => "https://pixel.example.net/pixel", method: () => "GET" };
    context.emit("request", request);
    if (failed) context.emit("requestfailed", request);
    finish();
    assert.equal(v.recipients[0].attempts, 1);
    assert.equal(v.recipients[0].responses, 0);
    assert.equal(v.incompleteNetwork, !failed);
    assert.equal(context.listenerCount("requestfailed"), 0);
  }
});

test("a diagnostic pair is replayed from the original trials and never pooled into their counts", () => {
  const file = policyFile("We retain analytics data for 12 months.");
  const primary = file.profiles.length;
  const first = file.profiles.find(p => p.variant === "gpc")!.visits[0];
  pixel(first, "example.net");
  assert.equal(schedule(file).length, primary + 2);
  assert.throws(() => seal(file)); // A complete run may not silently omit the pair.
  file.stop = "time";
  const stopped = analyze(seal(file));
  assert.equal(stopped.all.filter(s => s.diagnostic && !s.visit).length, 2);
  assert.equal(stopped.matrix.find(m => m.mode === "gpc")?.metrics.collection.planned, 2);
  const extra = schedule(file).slice(primary);
  for (const p of extra) {
    const v = clean(p.visits[0], p.variant);
    v.detail = blankVisit("entry", v.observed, true).detail;
    file.profiles.push({ variant: p.variant, round: p.round, visits: [v] });
  }
  file.stop = "complete";
  const report = analyze(seal(file));
  assert.ok(report.notes.some(n => n.key === "diagnostic" && n.answer.includes("inconsistent")));
  assert.equal(report.all.filter(s => s.diagnostic).length, 2);
  assert.equal(report.study.checks.find(c => c.title === "Additional signal test")?.status, "single");
  assert.equal(report.matrix.find(m => m.mode === "gpc")?.metrics.collection.tested, 2);
  assert.equal(report.matrix.find(m => m.mode === "gpc")?.metrics.collection.yes, 1);
  const altered = structuredClone(file);
  altered.profiles.at(-1)!.variant = "dnt";
  assert.throws(() => seal(altered));
  first.observed.gaps.push("challenge");
  assert.equal(schedule(file).length, primary);
  assert.throws(() => seal(file));
  first.observed.gaps = ["missing-headers"];
  assert.equal(schedule(file).length, primary + 2);
});

test("compare only the claimed signal, program and request owner and leave qualifications untested", () => {
  const statements = [
    "We do not load third-party advertising tags when your browser sends a GPC signal.",
    "We do not use Google Analytics on our website.",
    "We participate in the Digital Analytics Program (DAP).",
    "We do not use third-party advertising pixels.",
    "We do not share analytics data with third parties."
  ];
  const f = policyFile(statements.join("\n\n"));
  assert.deepEqual(f.profiles.filter(p => p.round === 3).map(p => p.variant), ["default", "gpc"]);
  for (const p of f.profiles) {
    if (p.variant === "default") {
      addFlow(p.visits[0]);
      addFlow(p.visits[0], { site: "example.org", route: "federal-analytics" });
    }
    if (p.variant === "gpc") addFlow(p.visits[0], { via: { owner: "frame", site: "example.net" } });
  }
  const disclosures = () => analyze(seal(f)).source.statements;
  const checks = disclosures();
  assert.equal(checks.length, statements.length);
  assert.equal(checks[0].kind, "gpc-ads");
  assert.equal(checks[0].review, false);
  assert.match(checks[2].answer, /filename · 3\/3.*GA4 responses.*0\/3/);
  assert.equal(checks[4].task, "Request records");
  for (const p of f.profiles.filter(p => p.variant === "gpc")) addFlow(p.visits[0]);
  const report = analyze(seal(f));
  assert.equal(report.headline.key, "gpc-ads");
  assert.match(report.headline.answer, /3\/3 visits with Global Privacy Control/);
  assert.doesNotMatch(markdown(seal(f), report).split("## Findings")[0], /Do Not Track/);
  const qualified = policyFile("For California residents only:\n\n" + statements[1]);
  assert.equal(analyze(seal(qualified)).source.statements.length, 0);
  const other = policyFile("A vendor may report that it does not use Google Analytics.");
  assert.equal(analyze(seal(other)).source.statements.length, 0);
});

test("a public directory entry is a lead and a federal analytics filename alone cannot attribute an event", () => {
  const f = policyFile("We participate in the Digital Analytics Program.");
  f.origin = "https://www.medicare.gov";
  f.intent.origin = f.origin;
  for (const v of [...f.discovery.map(d => d.visit), ...f.profiles.flatMap(p => p.visits)]) {
    v.observed.requests[0].destination = "medicare.gov";
  }
  const v = f.profiles[0].visits[0];
  const script = addFlow(v, { site: "medicare.gov", route: "federal-analytics" });
  const row = pixel(v, "example.net");
  row.kind = "ga4";
  v.beacons[0].format = "ga4";
  const other = f.profiles.find(p => p.variant === "default" && p.round === 2)!.visits[0];
  pixel(other, "example.net");
  assert.equal(schedule(f).length, f.profiles.length);
  assert.throws(() => seal(f));
  row.wire = { ...v.observed.requests[0].wire! };
  const result = () => analyze(seal(f));
  assert.equal(result().government?.match?.agency, "Department of Health and Human Services");
  const evidence = () => result().notes.find(n => n.key === "public-analytics")!;
  assert.match(evidence().answer, /0 of those/);
  v.detail!.initiators.push({ request: row.position, script: 1, source: script.position, site: script.site,
    target: row.destination, method: row.method, resource: "fetch", status: row.status!, line: 1, column: 1 });
  assert.match(evidence().answer, /1 of those/);
  assert.doesNotMatch(JSON.stringify(portable([{ bundle: seal(f) }], "reduced")), /medicare|Human Services|digital\.gov/i);
  assert.equal(publicService("medicare.gov.example.org"), null);
  const cms = pixel(v, "cms.gov");
  cms.wire = { ...v.observed.requests[0].wire! };
  const bundle = seal(f);
  const report = analyze(bundle);
  const contact = report.recipients.find(r => r.site === "cms.gov")!;
  assert.ok(contact.thirdParty);
  assert.equal(contact.responses, 1);
  assert.match(contact.documentation!.basis, /same organization listed/);
  assert.doesNotMatch(domainSource("digitalgov.gov", report.registration)!.basis, /same organization listed/);
  assert.equal(domainSource("other.cms.gov", report.registration), null);
  assert.equal(report.registration?.domain, "medicare.gov");
  assert.match(markdown(bundle, report), /current-federal\.csv/);
  const html = renderTsxComponent("app/investigate/online-report.tsx", "OnlineReport", { bundle });
  assert.match(html, /Federal registration · Department of Health and Human Services/);
  assert.match(html, /same organization listed/);
  const cited = portable([{ bundle }], "cited");
  const valid = new Ajv2020({ strict: true }).compile(JSON.parse(readFileSync("public/schemas/investigation-findings.v1.schema.json", "utf8")));
  assert.ok(valid(cited), JSON.stringify(valid.errors));
  const note = cited.studies[0].questions.find(q => q.id === "registration")!;
  assert.deepEqual(note.pointers, ["/evidence/origin"]);
  assert.ok(note.next.includes(report.registration!.sha256));
  assert.doesNotMatch(JSON.stringify(portable([{ bundle }], "reduced")), /medicare|cms\.gov|Human Services|cisagov|current-federal/i);
});

test("preserve a notice, a qualified copy and a verified handover without reissuing old checkpoints or exporting private text", async t => {
  const content = "Privacy notice\n\n" + adsPromise + "\n\nContact the privacy office.";
  const { bundle, trusted } = issued(policyFile(content));
  const v1 = await addStudy(null, JSON.stringify(bundle));
  const verified = encodeCase(v1);
  assert.match(verified, /sbl-case\/1/);
  assert.equal(encodeCase(await openCase(verified)), verified);
  assert.deepEqual(documents(bundle), [{ document: 2, path: "/privacy" }]);
  const exact = content.replace("Privacy notice", " Privacy    notice ");
  const withNote = "Private attribution\n\n" + adsPromise + "\n\nTerms differ.";
  assert.equal(snapshotReview(bundle, 2, exact).match, "normalized");
  assert.equal(snapshotReview(bundle, 2, withNote).match, "passage");
  assert.equal(snapshotReview(bundle, 2, "Private attribution").match, "unmatched");
  assert.throws(() => preserveNotice(v1, 0, "reviewer", 1, exact));
  assert.throws(() => preserveNotice(v1, 0, "reviewer", 2, "\u202e" + exact));
  assert.throws(() => preserveNotice(v1, 0, "reviewer", 2, "x".repeat(120001)));
  const extended = preserveNotice(v1, 0, "investigator", 2, exact);
  assert.throws(() => acceptTransfer(extended, 0, "investigator", "custodian", v1.checkpoint, "Earlier edition"));
  assert.throws(() => acceptTransfer(v1, 0, "investigator", "investigator", v1.checkpoint, "Same role"));
  const accepted = acceptTransfer(extended, 0, "investigator", "custodian", extended.checkpoint, "Private handover");
  const last = preserveNotice(accepted, 0, "reviewer", 2, withNote);
  const pin = last.checkpoint;
  assert.equal(pinnedEntries(last, v1.checkpoint), 1);
  assert.equal(pinnedEntries(last, accepted.checkpoint), 3);
  const raw = encodeCase(last);
  assert.match(raw, /sbl-case\/2/);
  assert.deepEqual(await openCase(raw), last);
  assert.equal(encodeCase(v1), verified);
  await assert.rejects(openCase(raw.replace("sbl-case/2", "sbl-case/1")));
  await assert.rejects(openCase(raw.replace("Terms differ.", "Terms replaced.")));
  await assert.rejects(openCase(verified.replace("sbl-case/1", "sbl-case/2")));
  const folder = mkdtempSync(join(tmpdir(), "sbl-preserved-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const name = join(folder, "case.json");
  const key = join(folder, "issuer.json");
  writeFileSync(key, JSON.stringify(trusted));
  writeFileSync(name, raw);
  const independent = (value: string) => spawnSync(process.execPath,
    ["scripts/verify-investigation-case.mjs", name, value, key], { encoding: "utf8" });
  const result = independent(pin);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).transfers, 1);
  assert.deepEqual(JSON.parse(result.stdout).snapshots, [
    { step: 2, normalizedMatch: true, matchingPassages: 1 },
    { step: 4, normalizedMatch: false, matchingPassages: 1 }
  ]);
  assert.doesNotMatch(result.stdout, /attribution|Private|handover/);
  assert.equal(independent(v1.checkpoint).status, 1);
  let output = "";
  assert.equal(await findingsCommand([name, "--disclosure", "cited", "--trusted-key", key, "--checkpoint", pin],
    s => { output += s; }, () => {}), 0);
  assert.doesNotMatch(output, /Private attribution|Terms differ|Private handover/);
  assert.match(output, /retargeting/);
  const spoof = JSON.parse(raw);
  const e = spoof.log.pop();
  const { sha256: prior, ...edited } = { ...e, reference: bytesHash("other") };
  const updated = studyDigest(edited);
  assert.notEqual(prior, updated);
  spoof.log.push({ ...edited, sha256: updated });
  spoof.checkpoint = studyDigest({ schema: spoof.schema, interpretation: spoof.interpretation, entries: 4, latest: updated });
  writeFileSync(name, JSON.stringify(spoof));
  assert.equal(independent(spoof.checkpoint).status, 1);
  await assert.rejects(openCase(JSON.stringify(spoof)));
});

test("measurement routes count once per visit, preserve request citations and cannot make continued activity look quiet", () => {
  const file = policyFile("We retain analytics data for 12 months.");
  for (const p of file.profiles) {
    const visit = p.visits[0];
    addFlow(visit, { site: "example.org", script: false, route: "plausible-event", method: "POST" });
    addFlow(visit, { site: "example.org", script: false, route: "matomo-record", via: { owner: "frame", site: "example.org" } });
    addFlow(visit, { site: "example.org", script: false, route: "umami-event", method: "POST",
      via: { owner: "service-worker", site: "example.org" } });
  }
  const bundle = seal(file);
  const report = analyze(bundle);
  assert.match(report.visitor!.answer, /GPC · Matching responses on the homepage 2\/2/);
  assert.equal(report.patterns.length, 3);
  assert.doesNotMatch(report.visitor!.answer, /refusal|telemetry/);
  const copy = portable([{ bundle }], "cited").studies[0];
  assert.match(copy.questions[1].answer, /^Default · Home · P1\.1/);
  assert.match(copy.questions[1].limit, /does not type into forms/);
  assert.equal(copy.questions.find(q => q.question === report.visitor!.question)?.answer, report.visitor!.answer);
  const gpc = copy.counts.find(c => c.test === "collection" && c.condition === "gpc")!;
  assert.equal(gpc.matched, 2);
  assert.equal(gpc.tested, 2);
  assert.equal(gpc.pointers.filter(x => x.includes("/flows/")).length, 6);
  const signals = copy.visits.find(v => v.condition === "gpc")!.signals!;
  assert.equal(signals.documentGpc, true);
  assert.equal(signals.requests, 3);
  assert.equal(signals.withGpc, 0);
  assert.equal(signals.unreadable, 3);
  const regular = file.profiles.filter(p => p.variant === "gpc");
  regular.forEach(p => { p.visits[0].detail!.review!.flows = []; });
  assert.ok(analyze(seal(file)).visitor!.sections.find(s => s.mode === "gpc")!.contrast);
  const n = file.profiles.length;
  regular[0].visits[0].detail!.review!.limited = true;
  assert.equal(schedule(file).length, n + 2);
  file.stop = "time";
  assert.equal(analyze(seal(file)).matrix.find(r => r.mode === "gpc")!.metrics.collection.tested, 1);
  regular[0].visits[0].detail!.review!.limited = false;
  regular[0].visits[0].detail!.review!.incompleteFields = true;
  const partial = analyze(seal(file));
  assert.equal(partial.matrix.find(r => r.mode === "gpc")!.metrics.collection.tested, 1);
  assert.equal(partial.study.checks.find(c => c.title === "GPC")!.status, "incomplete");
});

test("a compatible request after a saved refusal stays visible in the timeline, scroll and reopening", () => {
  const file = asCurrent(declineCase());
  const trial = file.profiles.find(p => p.variant === "analytics-off")!;
  addFlow(trial.visits[0], { site: "example.org", script: false, route: "matomo-record", started: 13000 });
  addFlow(trial.visits[1], { site: "example.org", script: false, route: "plausible-event", method: "POST" });
  const report = analyze(seal(file));
  assert.match(report.headline.answer, /1\/2 trials.*example\.org/);
  assert.doesNotMatch(report.headline.answer, /no matching requests|no further matching/);
  const stages = report.sequence[0].stages;
  assert.match(stages.at(-1)!.detail, /matching response/);
  assert.doesNotMatch(stages.at(-1)!.detail, /no matching/);
  assert.equal(stages.at(-1)!.ref.flows![0].route, "plausible-event");
  assert.equal(stages.find(s => s.ms === 13000)?.ref.flows?.[0].route, "matomo-record");
  const counts = report.notes.find(n => n.key === "post")!;
  assert.match(counts.answer, /scroll check at least six seconds after confirmation · 1\/2.*choice saved · 1\/2/);
});

test("a failed request carrying a query or fragment marker cannot establish a clean negative", () => {
  const markers = { query: "sbl-query", fragment: "sbl-fragment" };
  for (const key of ["query", "fragment"] as const) {
    for (const outcome of ["abort", "service-worker", "denied", "ok"]) {
      const v = clean(step("entry"));
      const context = new EventEmitter();
      const finish = observeNetwork({ context: () => context } as unknown as import("playwright").Page, v, markers);
      const request = {
        url: () => "https://pixel.example.net/x" + (key === "query" ? "?value=" + markers.query : ""),
        method: () => "POST", resourceType: () => "fetch", isNavigationRequest: () => false,
        postDataBuffer: () => key === "fragment" ? Buffer.from(markers.fragment) : null
      };
      context.emit("request", request);
      if (outcome === "abort") context.emit("requestfailed", request);
      else context.emit("response", {
        request: () => request, fromServiceWorker: () => outcome === "service-worker", status: () => outcome === "denied" ? 403 : 204
      });
      finish();
      assert.equal(v.recipients[0].attempts, 1);
      assert.equal(v.recipients[0][key === "query" ? "queryEchoes" : "fragmentEchoes"], Number(outcome === "ok"));
      assert.equal(v.incompleteNetwork, outcome !== "ok", outcome);
      assert.doesNotMatch(JSON.stringify(v), /sbl-query|sbl-fragment/);
    }
  }
});

test("a privacy directory cannot support unmatched names and can only supply one eligible website notice", async () => {
  const origin = "https://example.org";
  const visited = new Set(["/", "/privacy"]);
  const link = { href: origin + "/legal/privacy-policy", label: "Privacy Policy" };
  const topic = { href: origin + "/issues/privacy", label: "Privacy" };
  const guide = { href: origin + "/guide/privacy-policy", label: "How to write a privacy policy" };
  assert.equal(chooseDocument(origin, [guide, link], "notice", visited)?.path, "/legal/privacy-policy");
  assert.equal(chooseDocument(origin, [{ href: origin + "/topics/privacy-policy", label: "Privacy Policy" }], "notice", visited), null);
  assert.equal(chooseDocument(origin, [topic], "notice", visited), null);
  assert.equal(chooseDocument(origin, [topic, link], "notice", visited)?.path, "/legal/privacy-policy");
  const ignored = ["/privacy", "/account", "/notice?secret=1", "/notice#section"].map(path => ({ ...link, href: origin + path }));
  ignored.push({ ...link, href: "https://other.example/privacy" });
  assert.equal(directoryNotice(origin, ignored, visited), null);
  assert.deepEqual(directoryNotice(origin, [link, link, ...ignored], visited), { path: "/legal/privacy-policy", purpose: "web-notice" });
  assert.equal(directoryNotice(origin, [link, { ...link, href: origin + "/other-privacy-policy" }], visited), null);
  for (const [directory, complete] of [[true, true], [false, false], [false, true]]) {
    const file = policyFile("Privacy");
    const visit = file.discovery[1].visit;
    const title = directory ? "Privacy Center" : "Privacy Policy";
    const body = directory ? "Select a policy for your product. Privacy policy." : "We store visitor preferences for one day.";
    await readPage({
      url: () => origin + "/privacy",
      evaluate: async () => ({ title, headings: [title], text: body, complete, truncated: false, blocks: [],
        links: directory ? [link] : [], country: null, gpc: false, dnt: false, needsConsent: null, banner: false, clipped: false })
    } as unknown as Parameters<typeof readPage>[0], visit, true);
    for (const p of file.profiles) if (p.variant === "default") {
      p.visits[0].recipients.push({ site: "google-analytics.com", attempts: 1, responses: 1, scripts: 1, posts: 0,
        firstResponse: 200, afterDecision: 0, queryEchoes: 0, fragmentEchoes: 0 });
    }
    const result = analyze(openBundle(JSON.stringify(seal(file))));
    assert.equal(visit.notice?.identified, complete && !directory);
    assert.equal(result.source.unmatched.length, complete && !directory ? 1 : 0);
    if (directory || !complete) assert.match(result.source.services[0].answer, /incomplete/);
  }
});

test("ambiguous, missing and unreadable cookie IDs stay out of the match denominator after reopening", () => {
  for (const [cookie,expected] of [
    ["_ga=GA1.2.1234.5678","2/2"], ["_ga=GA1.2.2345.6789","0/2"],
    ["_ga=GA1.2.1234.5678; _ga=GA1.1.2345.6789","Unknown · 2 inconclusive"],
    ["_ga=unreadable","Unknown · 2 inconclusive"], ["","Unknown · 2 inconclusive"]
  ]) {
    const f = base();
    f.profiles = schedule(f).map(t => ({ variant: t.variant, round: t.round, visits: t.visits.map(s => clean(s, t.variant)) }));
    asCurrent(f);
    for (const p of f.profiles) if (p.variant === "default") {
      const v = p.visits[0], aliases = new ProfileAliases();
      const row = reduceRequest({ url: "https://example.org/g/collect?v=2&tid=G-ABCD1234&en=page_view&cid=1234.5678",
        method: "GET" }, ++v.observed.requestsSeen, 400, false, "example.org", aliases, null, null,
        (position, format, categories, complete) => v.beacons.push({ position, format: format as typeof v.beacons[number]["format"],
          categories: [...categories] as typeof v.beacons[number]["categories"], complete }));
      assert.ok(row);
      Object.assign(row, { responded: 600, delivery: "response", status: 204, wire: reduceHeaders({ cookie }, null, aliases) });
      v.observed.requests.push(row);
      v.recipients.push({ site: "example.org", responses: 1, attempts: 1, firstResponse: 600, scripts: 0, posts: 0,
        afterDecision: 0, queryEchoes: 0, fragmentEchoes: 0 });
      aliases.dispose();
    }
    const reopened = openBundle(JSON.stringify(seal(f)));
    const analysis = analyze(reopened);
    const answer = analysis.notes.find(n => n.key === "payload")!.answer;
    assert.ok(answer.includes("outgoing _ga cookie · " + expected), answer);
    assert.ok(markdown(reopened, analysis).includes(answer));
  }
});

test("signal descriptions agree with the precommitted third trial", () => {
  const f = policyFile();
  for (const p of f.profiles) if (p.variant === "default") pixel(p.visits[0], "facebook.com");
  const answer = analyze(openBundle(JSON.stringify(seal(f)))).notes.find(n => n.key === "signals-entry")!.answer;
  assert.match(answer, /Default · 3\/3/);
  assert.doesNotMatch(answer, /both default visits/);
});

test("investigation refusals show only bounded retry delays and never resubmit", async t => {
  let status = 429, wait = "600", requests = 0;
  t.mock.method(globalThis, "fetch", async () => {
    requests++;
    return new Response("internal refusal", { status, headers: { "Retry-After": wait } });
  });
  const start = () => requestInvestigation(path => "https://scanner.invalid" + path, intent, "", "", signal, () => {});
  await assert.rejects(start(), /limit was reached.*10 minutes/);
  status = 503;
  wait = "1";
  await assert.rejects(start(), /busy.*1 second\./);
  wait = "";
  await assert.rejects(start(), /busy.*visits may already have run.*Try again later/);
  for (wait of ["0", "86401", "30.1", "+2", "internal refusal"]) await assert.rejects(start(), /Try again later\.$/);
  assert.equal(requests, 8);
  status = 400;
  await assert.rejects(start(), /did not accept this plan.*domain and permissions.*different versions.*verify again/);
  assert.equal(requests, 9, "never downgrade or retry a refused plan");
});

test("online observations flag a robot check even on HTTP success", async () => {
  const visit = policyFile("Privacy").discovery[1].visit;
  const title = "Robot Check";
  visit.observed.status = 200;
  await readPage({
    url: () => "https://example.org/privacy",
    evaluate: async () => ({ title, headings: [], text: "Continue", complete: true, truncated: false,
      blocks: [], links: [], country: null, gpc: false, dnt: false, needsConsent: null, banner: false, clipped: false })
  } as unknown as Parameters<typeof readPage>[0], visit, false);
  assert.ok(visit.observed.gaps.includes("challenge"));
});

test("quiet refusal conclusions require every sampled later page and both saved readbacks", () => {
  const file = asCurrent(declineCase("/info"));
  const get = () => analyze(openBundle(JSON.stringify(seal(file))));
  const trial = file.profiles.find(t => t.variant === "analytics-off")!;
  const reopened = trial.visits.find(v => v.observed.role === "reopened")!;
  const next = trial.visits.find(v => v.document === "related")!;
  assert.match(get().headline.answer, /no matching requests after confirmation/);
  next.incompleteNetwork = true;
  assert.doesNotMatch(get().headline.answer, /no matching requests/);
  next.incompleteNetwork = false;
  reopened.observed.gaps.push("persistence");
  reopened.observed.before!.analytics = true;
  assert.match(get().notes.find(n => n.key === "choice")!.answer, /Analytics on after a confirmed refusal/);
  assert.doesNotMatch(get().headline.answer, /no matching requests/);
  reopened.observed.before!.analytics = false;
  reopened.observed.gaps.pop();
  pixel(next, "example.net");
  const report = get();
  assert.match(report.headline.answer, /later pages.*example\.net.*1\/2/);
  assert.ok(report.headline.refs.some(ref => ref.sample.step.document === "related" && ref.matches.length));
  assert.doesNotMatch(report.headline.answer, /no matching requests/);
});

test("before-choice activity, changes between action and confirmation and later persistence are distinct", () => {
  const f = asCurrent(declineCase("/info"));
  for (const p of f.profiles.filter(p => p.variant === "default" || p.variant === "gpc" || p.variant === "dnt")) {
    pixel(p.visits.find(v => v.document === "entry")!, "example.net");
  }
  const visitor = () => analyze(seal(f)).visitor!.answer;
  assert.match(visitor(), /before the choice/);
  const first = f.profiles.find(t => t.variant === "analytics-off")!.visits[0];
  const late = pixel(first, "example.com");
  late.started = 6300;
  late.responded = 6400;
  assert.match(visitor(), /between the choice and confirmation 1\/2/);
});

test("a script-only baseline distinguishes events, incomplete routes and the second sampled page", () => {
  const f = policyFile("We retain analytics data for 12 months.", "/info");
  const samples = f.profiles.filter(p => p.variant === "default");
  for (const p of samples) addFlow(p.visits[0]);
  const next = samples[0].visits[1];
  pixel(next, "example.net");
  next.beacons[0].categories = [];
  const get = () => analyze(openBundle(JSON.stringify(seal(f))));
  assert.match(get().headline.answer, /no supported.*event.*script requests.*second sampled page · 1\/2/i);
  assert.ok(get().headline.refs.some(r => r.sample.step.document === "related" && r.matches.length));
  const partial = samples[0].visits[0];
  partial.observed.gaps.push("scroll");
  addFlow(partial, { site: "example.org", script: false, route: "matomo-record" });
  assert.equal(get().notes.find(n => n.key === "partial-requests")!.refs[0].flows![0].route, "matomo-record");
});

test("marker checks include embedded document loads and exclude the test's own navigation", () => {
  for (const embedded of [true, false]) {
    const context = new EventEmitter();
    const top = { page: () => page };
    const page = { mainFrame: () => top, context: () => context };
    const v = clean(step("entry"));
    const stop = observeNetwork(page as unknown as import("playwright").Page, v, { query: "query-test", fragment: "hash-test" });
    const req = { url: () => "https://other.example.net/?v=query-test", resourceType: () => "document",
      frame: () => embedded ? { page: () => page } : top, isNavigationRequest: () => true, method: () => "POST",
      postDataBuffer: () => Buffer.from("hash-test") };
    context.emit("request", req);
    context.emit("response", { request: () => req, status: () => 200, fromServiceWorker: () => false });
    stop();
    assert.equal(v.recipients[0].queryEchoes, Number(embedded));
    assert.equal(v.recipients[0].fragmentEchoes, Number(embedded));
    assert.doesNotMatch(JSON.stringify(v), /query-test|hash-test/);
  }
});

function gaView(v: ReturnType<typeof clean>, destination: string, owner: "frame" | "page" = "page") {
  const row = pixel(v, destination);
  row.kind = "ga4";
  row.wire = v.observed.requests[0].wire;
  row.owner = owner;
  row.events = ["page_view"];
  row.client = 1;
  v.beacons[v.beacons.length - 1] = { position: row.position, format: "ga4", categories: [], complete: true };
  return row;
}

test("GA4 alias comparison spans destinations but an unreadable page view cannot prove difference", () => {
  const f = policyFile("We do not use Google Analytics.", "/info");
  const trials = f.profiles.filter(p => p.variant === "default");
  for (const p of trials) {
    gaView(p.visits.find(v => v.document === "entry")!, "example.net", "frame");
    gaView(p.visits.find(v => v.document === "related")!, "example.com");
  }
  const get = () => analyze(openBundle(JSON.stringify(seal(f))));
  const payload = () => get().notes.find(n => n.key === "payload")!.answer;
  assert.match(payload(), /across both pages · 2\/2/);
  assert.equal(get().source.statements[0].review, false);
  assert.match(get().source.statements[0].answer, /Embedded-frame GA4 responses · 2\/2/);
  for (const p of trials) p.visits.find(v => v.document === "entry")!.observed.requests[1].owner = "page";
  assert.equal(get().source.statements[0].review, true);
  for (const p of trials) p.visits.find(v => v.document === "related")!.observed.requests[1].client = null;
  assert.match(payload(), /across both pages · Unknown · 2 inconclusive/);
});

test("supported ad pixels, GA4 after refusal and DNT cookies get their own policy checks", () => {
  for (const quote of ["We do not use third-party advertising pixels.", "We do not use advertising pixels without consent."]) {
    const f = policyFile(quote);
    for (const p of f.profiles.filter(p => p.variant === "default")) pixel(p.visits[0], "example.net");
    const report = analyze(openBundle(JSON.stringify(seal(f))));
    assert.ok(report.source.statements[0].review, quote);
    assert.match(report.notes.find(n => n.key === "categories")!.answer, /email\) · 2 visits/);
  }
  const saved = asCurrent(declineCase());
  saved.discovery.push(policyFile("If you reject analytics cookies, we will not use Google Analytics.").discovery[1]);
  for (const p of saved.profiles.filter(p => p.variant === "analytics-off")) gaView(p.visits[1], "example.net");
  const clause = analyze(openBundle(JSON.stringify(seal(saved)))).source.statements[0];
  assert.ok(clause.review);
  assert.match(clause.answer, /GA4 responses outside embedded frames · 2\/2/);
  const f = policyFile("We do not use analytics cookies when you send a Do Not Track signal.");
  for (const p of f.profiles.filter(p => p.variant === "dnt")) p.visits[0].observed.before!.gaPresent = true;
  assert.ok(analyze(seal(f)).source.statements[0].review);
});

test("signal failures stay in document coverage and long cookie lifetimes use independent units", () => {
  const f = policyFile("We retain analytics data for 12 months.");
  for (const p of f.profiles.filter(p => p.variant === "gpc")) {
    const v = p.visits[0];
    v.observed.requests[0].wire!.gpc = false;
    v.observed.gaps.push("signal");
  }
  for (const p of f.profiles.filter(p => p.variant === "default")) {
    const after = p.visits[0].observed.after!;
    after.gaPresent = true;
    after.ttl.ga = p.round === 1 ? 31 : 86397;
  }
  for (const p of schedule(f).slice(f.profiles.length)) {
    const v = clean(p.visits[0], p.variant);
    v.detail = blankVisit("entry", v.observed, true).detail;
    f.profiles.push({ variant: p.variant, round: p.round, visits: [v] });
  }
  const notes = analyze(openBundle(JSON.stringify(seal(f)))).notes;
  assert.match(notes.find(n => n.key === "gpc-transmission")!.answer, /Excluded because the signal was unconfirmed · 2/);
  assert.match(notes.find(n => n.key === "lifetimes")!.answer, /31 seconds to 1 day/);
});

test("a positive diagnostic signal visit qualifies the summary without changing primary totals", () => {
  const f = policyFile("We retain analytics data for 12 months.");
  const base = f.profiles.filter(p => p.variant === "default");
  for (const p of base) {
    const o = p.visits[0].observed;
    o.requests.push({ ...o.requests[0], position: ++o.requestsSeen, sameSite: false,
      kind: "account-flow", destination: "accounts.firefox.com" });
  }
  pixel(base[0].visits[0], "example.net");
  const pair = schedule(f).slice(f.profiles.length);
  assert.equal(pair.length, 2);
  for (const p of pair) {
    const v = clean(p.visits[0], p.variant);
    v.detail = blankVisit("entry", v.observed, true).detail;
    if (p.variant === "gpc") pixel(v, "example.net");
    f.profiles.push({ variant: p.variant, round: p.round, visits: [v] });
  }
  const report = analyze(openBundle(JSON.stringify(seal(f))));
  assert.equal(report.matrix.find(m => m.mode === "gpc")!.metrics.collection.yes, 0);
  assert.match(report.visitor!.answer, /Separate extra GPC diagnostic · on the page 1\/1/);
  assert.ok(report.visitor!.refs.some(r => !!r.sample.diagnostic));
  assert.match(report.headline.answer, /Separate follow-up.*GPC 1\/1/);
  assert.ok(report.headline.refs.some(r => !!r.sample.diagnostic && r.matches.some(m => m.status === 204)));
});

function traceFixture() {
  const context = new EventEmitter();
  const cdp = Object.assign(new EventEmitter(), {
    send: async (key: string) => key === "Performance.getMetrics" ? { metrics: [{ name: "Timestamp", value: 1 }] }
      : key === "Page.getFrameTree" ? { frameTree: { frame: { id: "top" } } } : {}
  });
  const top = {};
  const page = Object.assign(new EventEmitter(), { context: () => Object.assign(context, { newCDPSession: async () => cdp }),
    mainFrame: () => top, evaluate: async () => [] });
  return { context, cdp, page };
}

test("Ads path recognition agrees between the flow list and the beacon decoder", () => {
  for (const [url, method, route] of [
    ["https://www.google.com/rmkt/collect/123/", "POST", "ads-remarketing"],
    ["https://ad.doubleclick.net/pagead/conversion/123/", "GET", "ads-conversion"],
    ["https://ad.doubleclick.net/pagead/1p-conversion/123", "POST", "ads-conversion"],
    ["https://www.googleadservices.com/pagead/viewthroughconversion/123/", "GET", "ads-remarketing"],
    ["https://www.google.com/pagead/1p-user-list/123/", "GET", "ads-remarketing"],
    ["https://www.google.com/rmkt/collect/123/", "GET", "other"],
    ["https://nondoubleclick.net/pagead/conversion/123/", "GET", "other"]
  ] as const) {
    const u = new URL(url);
    assert.equal(routeOf(u.hostname, u.pathname, false, [], method), route);
    const beacon = decodeBeaconRequestV3({ url, method, thirdParty: true, phase: "passive-load" });
    assert.equal(beacon?.format === "google-ads", route !== "other", url);
  }
});

test("page and frame recorders keep form categories and discard both raw headers and values", async () => {
  const { context, cdp, page } = traceFixture();
  const observed = blankVisit("entry", step("entry"), true).observed;
  const aliases = new ProfileAliases();
  const seen: unknown[] = [];
  const recorder = await startTrace(page as unknown as import("playwright").Page, observed, "example.org", aliases,
    null, null, gap => observed.gaps.push(gap), {
      refusal: () => null, beacon: (_, format, categories, complete) => seen.push([format, categories, complete])
    });
  const url = "https://www.google.com/rmkt/collect/123/";
  const postData = "email=private-value";
  const form = "application/x-www-form-urlencoded; charset=UTF-8";
  cdp.emit("Network.requestWillBeSent", {
    requestId: "page", frameId: "top", timestamp: 2, type: "XHR",
    request: { url, method: "POST", hasPostData: true, postData, headers: { "Content-Type": form, "X-Private": "sensitive-header" } }
  });
  const req = { serviceWorker: () => null, frame: () => ({ page: () => page }),
    url: () => url, method: () => "POST", postDataBuffer: () => Buffer.from(postData),
    timing: () => ({ startTime: Date.now() }), headers: () => ({ "content-type": form, "x-private": "sensitive-header" }),
    redirectedFrom: () => null, redirectedTo: () => null, allHeaders: async () => ({}) };
  context.emit("request", req);
  context.emit("response", { request: () => req, status: () => 204, fromServiceWorker: () => false });
  await recorder.finish();
  aliases.dispose();
  assert.deepEqual(seen, Array(2).fill(["google-ads", ["email"], true]));
  assert.ok(!observed.gaps.includes("decoding"));
  assert.doesNotMatch(JSON.stringify(observed), /private-value|sensitive-header|urlencoded/);
});

test("a stalled redirected frame cannot discard settled frame headers, requests or beacon positions", async () => {
  const { context, page } = traceFixture();
  const v = blankVisit("entry", step("entry"), true);
  const o = v.observed, aliases = new ProfileAliases();
  const trace = await startTrace(page as unknown as import("playwright").Page, o, "example.org", aliases, null, null,
    g => { if (!o.gaps.includes(g)) o.gaps.push(g); }, {
      refusal: () => null, beacon: position => v.beacons.push({ position, format: "ga4", categories: [], complete: true })
    });
  for (const stalled of [false, true]) {
    const startTime = Date.now();
    const req = { serviceWorker: () => null, frame: () => ({ page: () => page }),
      url: () => "https://example.net/g/collect?v=2&tid=G-TEST&en=page_view&cid=1.2",
      postDataBuffer: () => null, headers: () => ({}), method: () => "GET", timing: () => ({ startTime }),
      redirectedFrom: () => stalled ? {} : null, redirectedTo: () => null,
      allHeaders: () => stalled ? new Promise(() => {}) : Promise.resolve({}) };
    context.emit("request", req);
    if (!stalled) context.emit("response", { request: () => req, status: () => 204, fromServiceWorker: () => false });
  }
  await trace.finish();
  aliases.dispose();
  assert.ok(o.gaps.includes("missing-headers") && o.gaps.includes("redirect"));
  assert.deepEqual(o.requests.map(r => [r.position, r.delivery, !!r.wire]), [[1, "response", true], [2, "redirected", false]]);
  assert.deepEqual(v.beacons.map(b => b.position), [1, 2]);
  assert.match(requestSummary(o.requests[0]), /_ga not seen in the available headers/);
  assert.equal(context.listenerCount("request"), 0);
});

test("only independent context requests can fill trace gaps without guessing a sender", async () => {
  for (const scenario of ["positive", "local", "busy", "redirect", "cache", "unset", "ambiguous", "duplicate", "v7"]) {
    const { context, cdp, page } = traceFixture();
    const v = blankVisit("entry", step("entry"), true);
    const o = v.observed, aliases = new ProfileAliases();
    const review = newReview(true);
    const recorder = await startTrace(page as unknown as import("playwright").Page, o, "example.org", aliases, null, null,
      g => { if (!o.gaps.includes(g)) o.gaps.push(g); }, {
        recoverRequests: scenario !== "v7", incomplete: () => { v.incompleteNetwork = true; },
        flows: captureFlows(review), refusal: () => null
      });
    const url = "https://example.net/g/collect?v=2&tid=G-TEST&en=page_view&cid=1.2&email=private-value";
    const startTime = Date.now();
    const req = { serviceWorker: () => null, frame: page.mainFrame,
      url: () => url, method: () => "GET", resourceType: () => "fetch",
      postDataBuffer: () => null, headers: () => ({}), timing: () => ({ startTime, requestStart: scenario === "cache" ? -1 : 1 }),
      isNavigationRequest: () => false, redirectedFrom: () => scenario === "redirect" ? {} : null,
      redirectedTo: () => null, allHeaders: async () => ({ DNT: "1", Cookie: "token=private-value" }) };
    context.emit("request", req);
    if (scenario === "ambiguous") {
      context.emit("request", { ...req });
      cdp.emit("Network.requestWillBeSent", {
        requestId: "page", frameId: "top", timestamp: 1, type: "Fetch", initiator: { type: "other" },
        request: { url: url + "#different", method: "GET" }
      });
    }
    const reply = { request: () => scenario === "unset" ? { ...req } : req, status: () => 204,
      fromServiceWorker: () => scenario === "local" };
    if (scenario !== "busy") context.emit("response", reply);
    if (scenario === "duplicate") context.emit("response", reply);
    await recorder.finish();
    aliases.dispose();
    assert.equal(v.incompleteNetwork, !["positive", "local"].includes(scenario), scenario);
    assert.equal(o.requests.some(r => r.delivery === "response"), scenario === "positive", scenario);
    assert.equal(review.flows.length, scenario === "positive" ? 1 : 0, scenario);
    if (scenario === "positive") {
      assert.equal(o.requests[0].wire?.dnt, true);
      assert.equal(o.requests[0].owner, "unattributed");
      assert.deepEqual(review.flows[0].via, { owner: "unattributed", site: null });
      assert.deepEqual(review.flows[0].fields, ["contact"]);
    } else if (scenario === "local") assert.equal(o.requests[0].delivery, "local");
    assert.doesNotMatch(JSON.stringify([review, o]), /private-value|token=|G-TEST/);
  }
});

test("a context-only response supports collection but cannot establish policy scope or be backdated", () => {
  const file = policyFile("We do not use Google Analytics.");
  const trials = file.profiles.filter(p => p.variant === "default");
  const get = () => analyze(openBundle(JSON.stringify(seal(file))));
  for (const p of trials) gaView(p.visits[0], "example.net").owner = "unattributed";
  const result = get();
  assert.equal(result.matrix[0].metrics.pageView.yes, 2);
  const studies = [{ bundle: seal(file) }];
  const cited = portable(studies, "cited");
  const validate = new Ajv2020({ strict: true }).compile(JSON.parse(readFileSync("public/schemas/investigation-findings.v1.schema.json", "utf8")));
  assert.ok(validate(cited), JSON.stringify(validate.errors));
  const uncertain = cited.studies[0].questions.filter(q => q.id.startsWith("unattributed-"));
  assert.equal(uncertain.length, 2);
  assert.ok(uncertain.every(q => q.pointers.some(p => p.includes("/observed/requests/"))));
  assert.equal(cited.studies[0].traces.length, 0);
  assert.doesNotMatch(JSON.stringify(portable(studies, "reduced")), /example.net|unattributed/);
  assert.equal(result.source.statements[0].review, false);
  assert.match(result.source.statements[0].answer, /Unknown · 2 inconclusive/);
  file.intent.version = "sbl-online/7";
  assert.throws(get);
  for (const p of trials) p.visits[0].observed.requests[1].owner = "page";
  assert.equal(get().source.statements.length, 0); // The earlier file has no new scope check.
  file.intent.version = ONLINE_VERSION;
  assert.equal(get().source.statements[0].review, true);
});

test("blocked CSP attempts are cited, never counted as responses or retrofitted into earlier studies", () => {
  const f = policyFile("We retain analytics data for 12 months.");
  const v = f.profiles[0].visits[0], r = gaView(v, "example.net");
  r.status = r.responded = r.wire = null;
  r.delivery = "blocked-csp";
  v.recipients[0].responses = 0;
  v.recipients[0].firstResponse = null;
  const m = () => analyze(openBundle(JSON.stringify(seal(f)))).matrix[0].metrics.collection;
  assert.equal(m().yes, 0);
  assert.equal(m().tested, 2);
  assert.ok(m().refs[0].matches.some(row => row.delivery === "blocked-csp"));
  assert.match(requestSummary(r), /blocked by page policy/);
  r.status = 200;
  assert.throws(m);
  r.status = null;
  f.intent.version = "sbl-online/6";
  assert.throws(m);
  const previous = policyFile("We retain analytics data for 12 months.");
  previous.intent.version = "sbl-online/6";
  previous.profiles[0].visits[0].detail!.review!.contexts = { rows: [{ kind: "dedicated-worker", site: "example.org", gpc: "off" }], limited: false };
  const original = JSON.stringify(previous);
  assert.equal(analyze(openBundle(JSON.stringify(seal(previous)))).matrix[0].metrics.collection.tested, 1);
  assert.equal(JSON.stringify(previous), original);
});

test("the document check keeps paths, queries and marker fragments exact and reports a stationary window", () => {
  const page = "https://example.org/news?p=1";
  assert.equal(observedAddress(page + "#top", false), page);
  assert.equal(observedAddress(page + "#marker", true), page + "#marker");
  assert.notEqual(observedAddress(page + "2#top", false), page);
  assert.notEqual(observedAddress(page.replace("news", "new") + "#top", false), page);
  const f = asCurrent(declineCase());
  const v = f.profiles.find(p => p.variant === "analytics-off")!.visits[0];
  v.detail!.scrollMoved = false;
  const report = analyze(openBundle(JSON.stringify(seal(f))));
  assert.match(report.sequence[0].stages.find(s => s.label === "Scroll")!.detail, /did not scroll/);
  f.intent.version = "sbl-online/6";
  assert.throws(() => seal(f));
});

test("blank text is unverified, while ordinary articles with a challenge-like prefix remain eligible", async () => {
  for (const [title, text, expected] of [["Home", "   ", "state"], ["Robot Check Explained", "Article", ""]]) {
    const visit = clean(step("entry"));
    await readPage({
      url: () => "https://example.org/",
      evaluate: async () => ({ title, headings: [], text, complete: true, truncated: false, blocks: [], links: [],
        country: null, gpc: false, dnt: false, needsConsent: null, banner: false, clipped: false })
    } as unknown as Parameters<typeof readPage>[0], visit, false);
    assert.deepEqual(visit.observed.gaps, expected ? [expected] : []);
  }
});

test("recognize bounded compact and bulk requests while separating missing fields from route coverage", () => {
  const site = "https://example.org";
  const plausible = JSON.stringify({ n: "pageview", u: "https://www.example.org/news", d: "example.org" });
  const bulk = JSON.stringify({ requests: ["?idsite=2&rec=1", "?rec=1&idsite=3"] });
  const check = (path: string, body: string, route: string | null, partial: boolean) => {
    const f = policyFile("We retain analytics data for 12 months.");
    const v = f.profiles[0].visits[0], review = v.detail!.review!;
    const capture = captureFlows(review, site, true);
    capture.request(++v.observed.requestsSeen, "request", site + path, "POST", false, 200, body, true);
    capture.finish(() => 204);
    assert.equal(review.flows[0]?.route ?? null, route);
    assert.equal(review.incompleteRoutes, partial);
    assert.doesNotMatch(JSON.stringify(review), /secret|idsite|pageview|\/news/);
    if (schedule(f).length > f.profiles.length) f.stop = "time"; // Extra diagnostic pair was not run.
    const collected = analyze(openBundle(JSON.stringify(seal(f)))).matrix[0].metrics.collection;
    assert.equal(collected.yes, Number(route !== null && route !== "other"));
    assert.equal(collected.tested, partial ? 1 : 2);
    return review;
  };
  assert.ok(check("/api/event", plausible, "plausible-event", false).incompleteFields);
  assert.ok(check("/matomo.php", bulk, "matomo-record", false).incompleteFields);
  check("/api/event", plausible.replace("www.", "other."), null, true);
  check("/api/event", plausible.replace('"n":', '"name":"x","n":'), null, true);
  check("/piwik.php", bulk.replace("idsite=3", "idsite=3&idsite=5"), null, true);
  check("/matomo.php", '{"requests":[]}', null, true);
  assert.ok(check("/sessions", "opaque-secret", null, false).incompleteFields);
  assert.ok(check("/api/send", "opaque-secret", null, true).incompleteFields);
});

test("application identifiers alone cannot trigger a benefits finding or an extra pair", () => {
  const f = policyFile("We retain analytics data for 12 months.");
  const v = f.discovery[0].visit, review = v.detail!.review!;
  const initial = schedule(f).length;
  const capture = captureFlows(review, undefined, true);
  capture.request(++v.observed.requestsSeen, "app", "https://example.org/?application_id=secret", "POST",
    false, 200, '{"applicationId":"secret"}', true);
  capture.finish(() => 204);
  assert.deepEqual(review.flows, []);
  assert.equal(schedule(f).length, initial);
  const fields = classifyFields(new URLSearchParams(), JSON.stringify({
    benefit_id: ["secret"], email: ["", "secret"], symptoms: [{ unknown: "secret" }], diagnosis: [null, []]
  }));
  assert.deepEqual(fields.fields.sort(), ["benefits", "contact"]);
  assert.doesNotMatch(JSON.stringify(fields), /secret/);
});

test("notice discovery allows a terminal year or short version and still excludes topic, account and opaque paths", () => {
  const at = (path: string) => chooseDocument(intent.origin, [{ href: intent.origin + path, label: "" }], "notice", new Set());
  for (const path of ["/legal/privacy-policy-2026.html", "/privacy_notice_v2", "/privacy-2030/"]) assert.equal(at(path)?.path, path);
  for (const path of ["/topics/privacy-2026", "/users/privacy-123456", "/account/privacy-2026",
    "/privacy-2026/login", "/privacy-2026?x=2", "/privacy-v1234", "/archive-2026"]) assert.equal(at(path), null, path);
  assert.ok(inspectNotice("Publicité. Voici la politique.", false).topics.includes("advertising"));
  assert.ok(!inspectNotice("Publicités.", false).topics.includes("advertising"));
});

test("a counts-only copy records early stops, and a saved version 1 entry still requires its exact original digest", async () => {
  const refusal = base();
  refusal.stop = "challenge";
  refusal.discovery[0].visit.observed.status = 403;
  refusal.discovery[0].visit.observed.gaps = ["challenge"];
  const stopped = reviewerBrief(seal(refusal));
  assert.match(stopped, /denied access.*1 visit recorded/);
  assert.doesNotMatch(stopped, /1\/1 visits|example\.org/);
  const done = declineCase();
  const gap = declineCase();
  gap.profiles[0].visits[0].observed.gaps = ["decoding"];
  // A changed rendering needs another version and a reader for both earlier formats.
  for (const [file, earlier, latest] of [
    [done, "ed80212a336b598c4308d364d7f3bd12082d8ab2a3dba3da79565ba7c7f76500", "f84264a973920ab71fec990ef00b8b6f33a69a4933d45201b535d83bedc11471"],
    [gap, "459e6333e9daa4c8615650ada55b49f9a5dbce16714f305819b8f2ee4a1c9abf", "f8fc8c917afea545c78a9487e2348d5659215cb2bddef649d6687db5bad58b32"]
  ] as const) {
    const bundle = seal(file);
    assert.equal(bytesHash(reviewerBriefV1(bundle)), earlier);
    assert.equal(bytesHash(reviewerBrief(bundle)), latest);
    const book = await addStudy(null, JSON.stringify(bundle));
    const current = JSON.parse(encodeCase(makeBrief(book, 0).updated));
    // Reconstruct the entry and checkpoint independently so that a false
    // derivative hash cannot pass just by having an internally valid log.
    const withReference = (reference: string) => {
      const { sha256: _, ...entry } = current.log[1];
      entry.reference = reference;
      const sha256 = studyDigest(entry);
      current.log[1] = { ...entry, sha256 };
      current.checkpoint = studyDigest({ schema: current.schema, interpretation: current.interpretation, entries: 2, latest: sha256 });
      return JSON.stringify(current);
    };
    const restored = await openCase(withReference(earlier));
    assert.equal(restored.log[1].reference, earlier);
    assert.equal(makeBrief(restored, 0).updated.log[2].reference, latest);
    await assert.rejects(openCase(withReference("f".repeat(64))));
  }
});

test("incomplete values are not mismatches and an invalid evidence file never supplies its own error text", async () => {
  const good = "ab".repeat(32);
  assert.equal(digestInput("  "), "");
  assert.equal(digestInput("ab"), null);
  assert.equal(digestInput("💡" + good), null);
  assert.equal(digestInput(good + ":00"), null);
  assert.equal(digestInput(Array(32).fill("AB").join(":")), good);
  const raw = JSON.stringify(seal(declineCase()));
  const saved = encodeCase(await addStudy(null, raw));
  const feedback = async (action: Promise<unknown>) => {
    await action.then(() => assert.fail("unexpected opening"), issue => {
      const message = evidenceFileMessage(issue, "unknown");
      assert.doesNotMatch(message, /sensitive|example\.org/i);
      assert.notEqual(message, "unknown");
    });
  };
  await feedback(openCase(raw));
  await feedback(openInvestigation(new Blob([saved]), signal));
  await feedback(openInvestigation(new Blob([raw.replace("example.org", "sensitive.example.org")]), signal));
  await feedback(openInvestigation({ size: 1024 ** 3, arrayBuffer: () => assert.fail("must check size first") }, signal));
});

test("unread fields preserve a measured visitor comparison but lost routes or network rows do not", () => {
  // Precommit the follow-up pair so genuine gaps do not add another pair.
  const f = policyFile();
  for (const p of f.profiles.filter(p => p.variant === "default")) {
    const v = p.visits[0];
    pixel(v, "clarity.ms").complete = false;
    Object.assign(v.beacons[0], { format: "clarity-collect", complete: false, categories: [] });
  }
  const read = () => analyze(openBundle(JSON.stringify(seal(f))));
  const result = read();
  assert.ok(result.visitor!.sections.find(s => s.mode === "gpc")!.contrast);
  assert.match(result.visitor!.limit, /unreadable/i);
  assert.equal(result.study.checks.find(c => c.title === "Default")?.status, "incomplete");
  const baseline = f.profiles.find(p => p.variant === "default")!.visits[0];
  const changed = f.profiles.find(p => p.variant === "gpc")!.visits[0];
  for (const visit of [baseline, changed]) {
    const review = visit.detail!.review!;
    review.incompleteFields = true;
    review.incompleteRoutes = false;
    assert.ok(analyze(seal(f)).visitor!.sections.find(s => s.mode === "gpc")!.contrast);
    delete review.incompleteRoutes;
    assert.equal(analyze(seal(f)).visitor!.sections.find(s => s.mode === "gpc")!.contrast, false);
    review.incompleteFields = false;
    review.incompleteRoutes = true;
    assert.equal(analyze(seal(f)).visitor!.sections.find(s => s.mode === "gpc")!.contrast, false);
    delete review.incompleteRoutes;
    review.limited = true;
    assert.equal(analyze(seal(f)).visitor!.sections.find(s => s.mode === "gpc")!.contrast, false);
    review.limited = false;
    visit.incompleteNetwork = true;
    assert.equal(analyze(seal(f)).visitor!.sections.find(s => s.mode === "gpc")!.contrast, false);
    visit.incompleteNetwork = false;
  }
});

test("the screen and Markdown distinguish missing visits from gaps and disclose the comparison window", () => {
  const file = policyFile();
  file.stop = "time";
  file.profiles.length = 1;
  pixel(file.profiles[0].visits[0], "outside.example", false);
  file.discovery[0].visit.incompleteNetwork = true;
  const bundle = seal(file);
  const report = analyze(bundle);
  const page = renderTsxComponent("app/investigate/online-report.tsx", "OnlineReport", { bundle });
  const missing = report.all.filter(s => !s.visit).length;
  assert.ok(missing > 0);
  assert.ok(page.includes(missing + " scheduled visits missing · 1 recorded visit with gaps"));
  assert.match(page, /D1 · \/ · Network inventory incomplete/);
  for (const text of [page, markdown(bundle, report)]) {
    assert.match(text, /Attempts include requests without a confirmed response/);
  }
});

test("request traces distinguish confirmation on this page from saved refusal on the next two visits", () => {
  const file = declineCase("/info");
  const [control, reopened, later] = file.profiles.find(p => p.variant === "analytics-off")!.visits;
  Object.assign(pixel(control, "after.example"), { started: 7000, responded: 7130 });
  pixel(reopened, "reopened.example");
  pixel(later, "later.example");
  const bundle = seal(file);
  const html = renderTsxComponent("app/investigate/online-report.tsx", "OnlineReport", { bundle });
  assert.match(html, /after confirmation on the same page/);
  assert.match(html, /opened with a saved choice/);
  assert.match(html, /exclude the visit where the choice was made/);
  assert.match(markdown(bundle, analyze(bundle)), /exclude the visit where the choice was made/);
  const copy = portable([{ bundle }], "cited").studies[0];
  for (const destination of ["after.example", "reopened.example", "later.example"]) {
    const trace = copy.traces.find(t => t.destination === destination);
    assert.ok(trace);
    assert.equal(trace.afterConfirmation, destination === "after.example");
  }
});

test("a brief names four responding destinations and counts the rest", () => {
  const file = policyFile();
  for (let i = 0; i < 6; i++) pixel(file.profiles[0].visits[0], "outside" + i + ".example");
  const bundle = seal(file);
  const report = analyze(bundle);
  assert.match(markdown(bundle, report), /Outside sites included .* and 2 more\./);
});

test("a confirmed response on the open page and quiet returns stay separate in every cited view", () => {
  const file = asCurrent(declineCase());
  for (const p of file.profiles) {
    if (["default", "gpc", "gpc-analytics-off"].includes(p.variant)) pixel(p.visits.at(-1)!, "example.net");
    if (p.variant !== "analytics-off") continue;
    const settings = p.visits[0];
    const r = settings.observed.requests[1];
    r.started = 6750;
    r.responded = settings.recipients[0].firstResponse = 6850;
    settings.recipients[0].afterDecision = 1;
  }
  const bundle = openBundle(JSON.stringify(seal(file)));
  const report = analyze(bundle);
  assert.match(report.headline.answer, /After confirmation.*2\/2.*reopening.*0\/2/);
  for (const text of [report.visitor!.answer, markdown(bundle, report), portableMarkdown(portable([{ bundle }], "cited"))]) {
    assert.match(text, /after confirmation on the open page 2\/2.*on reopening 0\/2/i);
    assert.doesNotMatch(text, /use the refusal control|enable global privacy control|use the telemetry opt-out/i);
  }
  const q = studyView(bundle, "cited").questions.find(line => line.question === report.visitor!.question)!;
  for (const [i, p] of file.profiles.entries()) {
    if (p.variant !== "analytics-off") continue;
    assert.ok(q.pointers.includes("/evidence/profiles/" + i + "/visits/0/observed/requests/1"));
    assert.ok(q.pointers.includes("/evidence/profiles/" + i + "/visits/1"));
  }
});

test("the reader keeps the request when a millisecond tie prevents ordering it", () => {
  for (const boundary of ["choice", "confirmed"] as const) {
    const file = asCurrent(declineCase());
    for (const p of file.profiles) if (p.variant === "analytics-off") {
      const settings = p.visits[0];
      const r = settings.observed.requests[1];
      r.started = settings.observed[boundary]!;
      r.responded = settings.recipients[0].firstResponse = 6850;
      settings.recipients[0].afterDecision = 1;
    }
    const bundle = openBundle(JSON.stringify(seal(file)));
    const report = analyze(bundle);
    const visit = report.visitor!.windows.find(w => w.mode === "analytics-off" && w.step.role === "settings")!;
    assert.equal(visit.cells.find(c => c.window === "pending")!.inconclusive, 2);
    assert.equal(visit.cells.find(c => c.window === (boundary === "choice" ? "before" : "confirmed"))!.inconclusive, 2);
    assert.equal(visit.cells.find(c => c.window === "whole")!.metric.yes, 2);
    const study = studyView(bundle, "cited");
    const rows = study.traces.filter(t => t.started === (boundary === "choice" ? 6200 : 6500));
    assert.equal(rows.length, 2);
    assert.ok(rows.every(t => !t.afterConfirmation && t.answered));
    assert.match(report.visitor!.answer, /same millisecond/);
    assert.match(markdown(bundle, report), /same millisecond/);
    if (boundary === "confirmed") {
      assert.doesNotMatch(report.headline.answer, /After confirmation, the still-open page/);
      const html = renderTsxComponent("app/investigate/online-report.tsx", "OnlineReport", { bundle });
      assert.doesNotMatch(html, /0\.000 s after confirmation/);
      assert.match(html, /Order unknown/);
    }
  }
});

test("outside domains retain a citation on every page under GPC without leaking through reduced views", () => {
  const f = policyFile("We retain analytics data for 12 months.", "/info");
  for (const p of f.profiles) for (const v of p.visits) {
    if (p.variant === "default") pixel(v, "example.net");
    if (p.variant !== "gpc") continue;
    for (const site of ["one.example.net", "two.example.com"]) {
      v.observed.requestsSeen++;
      v.recipients.push({ site, responses: 1, attempts: 1, firstResponse: 700, scripts: 0, posts: 0,
        afterDecision: 0, queryEchoes: 0, fragmentEchoes: 0 });
    }
  }
  const bundle = openBundle(JSON.stringify(seal(f)));
  const visitor = analyze(bundle).visitor!;
  assert.match(visitor.answer, /GPC.*one\.example\.net.*two\.example\.com/);
  const cited = studyView(bundle, "cited");
  const pointers = new Set(cited.questions.flatMap(q => q.pointers));
  for (const v of cited.visits.filter(v => v.condition === "gpc")) for (const i of [0, 1]) {
    assert.ok(pointers.has(v.pointer + "/recipients/" + i));
  }
  const reduced = portable([{ bundle }], "reduced");
  assert.doesNotMatch(JSON.stringify(reduced) + portableMarkdown(reduced), /example\.(?:net|com|org)|\/info/);
});

test("each study version reopens through both case formats with original bytes, briefs and applicable signatures", async t => {
  const folder = mkdtempSync(join(tmpdir(), "study-versions-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const path = join(folder, "evidence.json"), pin = join(folder, "public.json");
  const versions = [LEGACY_VERSION, ...signedVersions] as const;
  assert.deepEqual(versions, Array.from({ length: 11 }, (_, i) => "sbl-online/" + (i + 1)));
  for (const version of versions) {
    const file = measured();
    let raw: string;
    if (version === LEGACY_VERSION) raw = JSON.stringify(seal(file));
    else {
      asCurrent(file);
      file.intent = { ...intent, version, repeat: false };
      if (!hasLocation(version)) {
        delete file.location;
        for (const v of [...file.discovery.map(d => d.visit), ...file.profiles.flatMap(p => p.visits)]) {
          if (hasReview(version)) delete v.detail!.review!.contexts;
          else delete v.detail!.review;
        }
      }
      const { trusted, bundle } = issued(file);
      raw = JSON.stringify(bundle);
      writeFileSync(path, raw);
      writeFileSync(pin, JSON.stringify(trusted));
      const result = spawnSync(process.execPath, ["scripts/verify-investigation-receipt.mjs", path, pin], { encoding: "utf8" });
      assert.equal(result.status, 0, version + " · " + result.stderr);
      assert.equal(JSON.parse(result.stdout).keySha256, trusted.sha256);
    }
    const imported = await openDownload(raw);
    assert.equal(imported.evidence.intent.version, version);
    const { updated, body } = makeBrief(await addStudy(null, raw), 0);
    const newer = acceptTransfer(updated, 0, "investigator", "custodian", updated.checkpoint, "Controlled transfer");
    for (const [i, book] of [updated, newer].entries()) {
      const bytes = encodeCase(book);
      assert.equal(JSON.parse(bytes).schema, "sbl-case/" + (i + 1));
      const restored = await openCase(bytes);
      assert.equal(encodeCase(restored), bytes);
      assert.equal(restored.studies[0].raw, raw);
      assert.equal(restored.studies[0].bundle.sha256, imported.sha256);
      assert.equal(makeBrief(restored, 0).body, body);
    }
  }
});

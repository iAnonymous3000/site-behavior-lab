import assert from "node:assert/strict";
import test from "node:test";
import { mergeReferenceFingerprintDetectionsV3 } from "./v3/probes/fingerprint-probe";
import type { FingerprintDetectionV3, ProbeCoverageV3, ScanReportV3 } from "./v3/schema";
import { evaluateFailOnRulesV3, formatReportMarkdownV3 } from "./v3/cli/formatters";
import { reportToSarifV3 } from "./v3/cli/sarif";
import { resolveFingerprintingProbeCoverageV3 } from "./v3/scanner/probe-coverage";
import { renderReportV3PrintHtml } from "./v3/pdf/browser-rendering-pdf";
import { toPublicScanReportV3 } from "./v3/public-report";
import { makeLegacyStoredReportV3, makeSyntheticArmV3, makeSyntheticReportV3 } from "./v3-test-fixtures";
import { mountWithHooksV3 } from "./v3-test-hooks";
import { evidenceHash, findingDestination, readEvidenceHash } from "./v3/evidence-links";
import { renderTsxComponent } from "./v3-test-render";

const component = "app/_components/v3/ReportViewV3.tsx";

function render(report: ScanReportV3, initialTab = "requests") {
  return renderTsxComponent(component, "ReportViewV3", { report, initialTab });
}

test("a signal retest link shares only a question and a failed visit cannot claim the retained counts", () => {
  const report = makeLegacyStoredReportV3();
  const html = render(report);
  const link = html.match(/<a [^>]+>Plan repeated signal checks \(new tab\)<\/a>/)?.[0] ?? "";
  const url = new URL(link.match(/href="([^"]+)"/)![1]);
  assert.equal(url.pathname + url.search + url.hash, "/investigate/live/#review=signals");
  assert.match(link, /rel="noreferrer"/);
  assert.match(html, /Third-party requests · <strong>1<\/strong> · Cookies recorded · <strong>1<\/strong>/);
  assert.doesNotMatch(renderTsxComponent(component, "ReportViewV3", { report, localOnly: true }), /#review=signals/);
  report.leadArm.loadOutcome = "http-error";
  assert.doesNotMatch(render(report), /Third-party requests · <strong>/);
});

test("evidence links contain only a known section and a recorded visit position", () => {
  for (const section of ["requests", "policy", "cookies", "beacons", "privacy-signals", "coverage",
    "aliases", "fingerprinting", "typing", "visits", "finding", "observations"] as const) {
    for (const index of [0, 1, 2]) {
      assert.deepEqual(readEvidenceHash(evidenceHash(section, index), 3), { section, index });
    }
  }
  assert.equal(evidenceHash("policy", 0), "#v3-tab-policy");
  for (const hash of ["#v3-tab-policy-visit-0", "#v3-tab-policy-visit-3", "#v3-tab-unknown",
    "#v3-tab-policy-visit-1e2", "#v3-tab-requests?query=private", "#v3-tab-requests-visit-99999999999999999"]) {
    assert.equal(readEvidenceHash(hash, 2), "unavailable");
  }
  assert.equal(readEvidenceHash("#v3-visits", 1), "unavailable");
  assert.equal(readEvidenceHash("#main", 2), null);
});

test("opening a linked visit changes the panel and a missing section gives a safe explanation", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  const location = new URL("https://example.org/report#v3-tab-policy-visit-2");
  const target = Object.assign(new EventTarget(), {
    location,
    history: { replaceState(_state: unknown, _title: string, hash: string) { location.hash = hash; } }
  });
  Object.defineProperty(globalThis, "window", { configurable: true, value: target });
  try {
    const report = makeLegacyStoredReportV3();
    const before = JSON.stringify(report);
    const view = mountWithHooksV3(component, "ReportViewV3", { report });
    const html = view.render();
    assert.ok(html.includes(`Key Observed Behaviors (${report.comparisonArms[0].label})`));
    assert.match(html, /id="v3-panel-policy"/);
    target.location.hash = "#v3-coverage";
    target.dispatchEvent(new Event("hashchange"));
    assert.match(view.render(), /Check Coverage · Visit 1/);
    target.location.hash = "#v3-tab-private-detail";
    target.dispatchEvent(new Event("hashchange"));
    const invalid = view.render();
    assert.match(invalid, /This visit or evidence section is unavailable/);
    assert.doesNotMatch(invalid, /private-detail/);
    target.location.hash = "#v3-tab-beacons";
    target.dispatchEvent(new Event("hashchange"));
    assert.match(view.render(), /id="v3-panel-beacons"/);
    // A router render restored the old hash while a second link was opening.
    target.dispatchEvent(Object.assign(new Event("hashchange"), {
      oldURL: location.href, newURL: "https://example.org/report#v3-tab-cookies-visit-2"
    }));
    assert.equal(location.hash, "#v3-tab-cookies-visit-2");
    assert.match(view.render(), /id="v3-panel-cookies"/);
    view.unmount();
    for (const props of [{ localOnly: true }, { embedded: true }]) {
      const local = mountWithHooksV3(component, "ReportViewV3", { report, ...props });
      assert.match(local.render(), /id="v3-panel-requests"/);
      local.unmount();
    }
    assert.equal(JSON.stringify(report), before);
  } finally {
    if (original) Object.defineProperty(globalThis, "window", original);
    else Reflect.deleteProperty(globalThis, "window");
  }
});

test("each observation offers the matching evidence and unknown claims go to coverage", () => {
  for (const [id, section] of Object.entries({
    "policy-unmentioned-entities": "policy", "typing-test-transmission": "typing",
    "cname-cloaking": "aliases", "fingerprinting-and-replay": "fingerprinting",
    "beacon-identifiers": "beacons", "server-side-tagging": "beacons",
    "third-party-footprint": "requests", "minimal-footprint": "requests",
    "network-unavailable": "coverage", "partial-capture": "coverage", "visit-incomplete": "coverage",
    "unknown": "coverage"
  })) assert.equal(findingDestination(id)[0], section);
  const report = makeSyntheticReportV3();
  report.leadArm.probes.network = { status: "skipped" };
  const html = render(report);
  assert.match(html, /href="#v3-coverage">Check what this visit measured/);
});

test("the report and SARIF distinguish fingerprint matches from recorded API calls", () => {
  const report = makeSyntheticReportV3();
  report.provenance.scannerVersion = "sbl-v3.24.0";
  const examples: [FingerprintDetectionV3["kind"], FingerprintDetectionV3["evidence"], string][] = [
    ["canvas", { maxTextWriteCalls: 7 }, "1 matching canvas"],
    ["canvas-font", { measureTextCalls: 58 }, "1 match, 58 measureText calls"],
    ["webgl", { getParameterCalls: 25, readPixelsCalls: 12 }, "1 match, 25 getParameter calls, 12 readPixels calls"],
    ["audio", { offlineRenderCalls: 1, analyserCalls: 2, oscillatorCalls: 0 }, "1 match, 1 startRendering call, 2 createAnalyser calls"],
    ["webrtc", { constructorCalls: 1, createOfferCalls: 1 }, "1 match, 1 RTCPeerConnection constructor call, 1 createOffer call"],
    ["webgpu", { adapterRequests: 1 }, "1 requestAdapter call"]
  ];
  report.leadArm.fingerprinting = examples.map(([kind, evidence]) => ({
    kind, count: 1, evidence, apis: [kind], scriptDomains: [], realms: ["main"]
  }));
  const original = JSON.stringify(report);
  const html = render(report, "privacy-signals");
  const results = reportToSarifV3(report).runs[0].results;
  for (const [kind, , expected] of examples) {
    for (const item of expected.split(", ")) assert.ok(html.includes(`>${item}<`), item);
    const row = results.find(r => r.ruleId === "SBL-FINGERPRINTING" && r.properties?.kind === kind);
    assert.ok(row, kind);
    assert.ok(row.message.text.includes(expected), kind);
    assert.doesNotMatch(row.message.text, /1 calls/);
  }
  assert.doesNotMatch(html, />Calls<|0 createOscillator/);
  assert.equal(JSON.stringify(report), original);
});

test("a single listed domain need not account for every recorded canvas font measurement", () => {
  const report = makeSyntheticReportV3();
  report.leadArm.fingerprinting = [{
    kind: "canvas-font", count: 1, realms: ["main"], apis: ["canvas2d.measureText"],
    scriptDomains: ["chart.example"], evidence: { measureTextCalls: 58 }
  }];
  const row = reportToSarifV3(report).runs[0].results.find(r => r.ruleId === "SBL-FINGERPRINTING");
  assert.ok(row);
  for (const text of [render(report, "privacy-signals"), row.message.text]) {
    assert.match(text, /58 measureText calls/);
    assert.match(text, /chart\.example/);
    assert.match(text, /A listed script domain may account for only part of the activity/);
  }
  const warning = () => evaluateFailOnRulesV3(report, null, ["fingerprinting"])[0].message;
  assert.match(warning(), /\(1 kind\)/);
  report.leadArm.fingerprinting.push({ kind: "canvas", count: 2, realms: ["main"], apis: [], scriptDomains: [], evidence: {} });
  assert.match(warning(), /\(2 kinds\)/);
});

test("missing or invalid method counts never turn a matching context into an API call", () => {
  const report = makeSyntheticReportV3();
  for (const value of [undefined, 0, -1, 2.5, Number.MAX_SAFE_INTEGER + 1, "12", false]) {
    report.leadArm.fingerprinting = [{
      kind: "canvas-font", count: 2, realms: ["main"], apis: ["canvas2d.measureText"],
      scriptDomains: [], evidence: value === undefined ? {} : { measureTextCalls: value }
    }];
    const row = reportToSarifV3(report).runs[0].results.find(r => r.ruleId === "SBL-FINGERPRINTING");
    assert.ok(row);
    assert.match(row.message.text, /2 matches/);
    assert.doesNotMatch(row.message.text, /calls?\b/);
  }
});

test("historical Client Hints evidence stays pooled in JSON and cannot name high-entropy callers in readers", () => {
  const report = makeSyntheticReportV3();
  report.leadArm.fingerprinting = [{
    kind: "client-hints-high-entropy", count: 2, realms: ["main", "iframe"],
    scriptDomains: ["layout.example", "device.example"], apis: ["clientHints.getHighEntropyValues"],
    evidence: { calls: 2, requestedHints: ["model", "platform"] }
  }];
  for (const version of ["sbl-v3.24.0", "sbl-v3.26.0", "sbl-v3.27.0-rc.1"]) {
    report.provenance.scannerVersion = version;
    const original = JSON.stringify(report);
    const html = render(report, "privacy-signals");
    const row = reportToSarifV3(report).runs[0].results.find(r => r.ruleId === "SBL-FINGERPRINTING");
    assert.ok(row);
    assert.equal(row.level, "note");
    for (const output of [html, row.message.text]) {
      assert.match(output, /2 total Client Hints calls/);
      assert.match(output, /high-entropy requests/i);
      assert.doesNotMatch(output, /layout\.example|device\.example|main, iframe/);
    }
    assert.deepEqual(row.properties?.scriptDomains, []);
    assert.deepEqual(row.properties?.realms, []);
    assert.deepEqual(toPublicScanReportV3(report, "json").leadArm.fingerprinting, report.leadArm.fingerprinting);
    assert.equal(JSON.stringify(report), original);
  }
});

test("the reader and SARIF preserve attribution for a high-entropy request and warn about unread contexts", () => {
  const report = makeSyntheticReportV3();
  report.leadArm.fingerprinting = [{
    kind: "client-hints-high-entropy", count: 1, realms: ["iframe"], scriptDomains: ["device.example"],
    apis: ["clientHints.getHighEntropyValues"], evidence: { calls: 1, requestedHints: ["model"] }
  }];
  report.leadArm.probes.fingerprinting = { status: "partial", reason: "unreadable-frame" };
  const row = reportToSarifV3(report).runs[0].results.find(r => r.ruleId === "SBL-FINGERPRINTING");
  assert.ok(row);
  for (const text of [render(report, "privacy-signals"), row.message.text]) {
    assert.match(text, /1 call requesting high-entropy hints/);
    assert.match(text, /iframe/);
    assert.match(text, /device\.example/);
    assert.match(text, /Counts and script lists may be incomplete/);
    assert.doesNotMatch(text, /grouped all calls/);
  }
});

function finding(html: string) {
  const start = html.indexOf('data-visit-finding="true"');
  assert.ok(start >= 0 && start < html.indexOf("Developer Mode"), "the finding precedes the actions");
  return html.slice(start, html.indexOf("</div>", start));
}

test("the measured page, acquisition conditions and expiry precede a closed export section", () => {
  const report = makeSyntheticReportV3();
  const expiresAt = "2026-12-20T09:12:00.000Z";
  const html = renderTsxComponent(component, "ReportViewV3", { report, expiresAt });
  const exportsAt = html.indexOf('data-v3-exports="true"');
  for (const visible of ["Measured page", report.provenance.scannerVersion, "Scanned", "Share link expires", "Explore the evidence"]) {
    assert.ok(html.indexOf(visible) > 0 && html.indexOf(visible) < exportsAt, visible);
  }
  assert.match(html, /<details[^>]+data-v3-exports="true"><summary>Share or export<\/summary>/);
  assert.doesNotMatch(html, /<details[^>]*open[^>]*data-v3-exports|data-v3-exports[^>]*open/);
  assert.ok(html.indexOf("/pdf?format=html") > exportsAt);
  const local = renderTsxComponent(component, "ReportViewV3", { report, localOnly: true });
  assert.match(local, /<summary>Export a copy<\/summary>/);
  assert.doesNotMatch(local, /Anyone with the link|Share link expires/);
});

test("a request without a recorded response counts without implying delivery or failure", () => {
  const report = makeSyntheticReportV3();
  report.leadArm.probes.adblockLists = { status: "complete" };
  const request = report.leadArm.network[1];
  Object.assign(request, { status: null, protocol: null, durationMs: null });
  const original = JSON.stringify(report);
  const html = render(report);
  assert.match(html, /Recorded requests to 1 third-party domain/);
  assert.match(html, /1 of 2 recorded requests/);
  assert.match(finding(html), /delivery to the final server is unconfirmed/);
  assert.match(formatReportMarkdownV3(report), /delivery to the final server is unconfirmed/);
  assert.match(html, /POST .*?Delivery unconfirmed/);
  assert.doesNotMatch(html, /that reached a server|Contacted 1 third-party|contacted requests|Delivery failed/);
  assert.equal(JSON.stringify(report), original);
  assert.deepEqual(toPublicScanReportV3(report, "display").leadArm.summary, report.leadArm.summary);

  report.provenance.acquisition = "ci-corpus";
  report.provenance.scannerVersion = "sbl-v3.5.0";
  const footprint = (view: "json" | "display" | "seed") =>
    toPublicScanReportV3(report, view).highlights.find(h => h.id === "third-party-footprint");
  assert.match(footprint("seed")!.title, /Contacted 1 third-party domain/);
  assert.match(footprint("json")!.title, /Recorded requests to 1 third-party domain/);
  assert.match(footprint("display")!.title, /Recorded requests to 1 third-party domain/);
});

test("the delivery note follows the final hop and excludes blocked or locally served requests", () => {
  const report = makeSyntheticReportV3();
  const request = report.leadArm.network[1];
  request.redirectChain = ["https://ads.example/start"];
  request.status = null;
  request.responseHeaders = { cacheControl: "private" };
  assert.match(render(report), /Delivery unconfirmed/);
  for (const change of [
    { status: 204 }, { encodedBytes: 42 }, { redirectChain: [] },
    { fromServiceWorker: true }, { shields: { ...request.shields, blocked: true } }
  ]) {
    const copy = structuredClone(report);
    Object.assign(copy.leadArm.network[1], change);
    assert.doesNotMatch(render(copy), /Delivery unconfirmed|delivery to the final server is unconfirmed/);
  }
});

test("only the affected visit and its comparison card carry a delivery caveat", () => {
  const report = makeLegacyStoredReportV3();
  const variant = report.comparisonArms[0];
  variant.network[1].status = null;
  const md = formatReportMarkdownV3(report);
  assert.doesNotMatch(md, /delivery to the final server is unconfirmed/);
  assert.equal(md.match(/Delivery unconfirmed for some requests/g)?.length, 1);
  for (const arm of [report.leadArm, variant]) {
    const html = renderTsxComponent(component, "ReportViewV3", { report, initialArmId: arm.armId });
    assert.equal(html.match(/Delivery unconfirmed for some requests/g)?.length, 1);
    assert.equal(finding(html).includes("delivery to the final server is unconfirmed"), arm === variant);
  }
});

test("visit overview follows the selected conditions and presents the leading finding once", () => {
  const report = makeLegacyStoredReportV3();
  const variant = report.comparisonArms[0];
  variant.loadOutcome = "bot-wall";
  const original = JSON.stringify(report);
  const view = mountWithHooksV3(component, "ReportViewV3", { report });
  const before = view.render();
  assert.match(finding(before), /Global Privacy Control off/);
  assert.equal(before.match(/Contacted 1 third-party domain/g)?.length, 1);
  assert.equal(before.match(/of 2 visits measured/g)?.length, 1);
  const visit = view.findElement((type, { children }) =>
    type === "button" && Array.isArray(children) && children[0]?.props?.children === variant.label
  );
  (visit.onClick as () => void)();
  const after = finding(view.render());
  assert.match(after, /Global Privacy Control on/);
  assert.match(after, /challenge or block page/);
  assert.doesNotMatch(after, /Contacted|No third-party|No elevated/);
  assert.equal(JSON.stringify(report), original);
  view.unmount();
});

test("report links open public history by domain only, when the host serves it", () => {
  const report = makeSyntheticReportV3();
  for (const [localOnly, base] of [[true, ""], [true, "https://scan.example"], [false, ""]] as const) {
    const view = mountWithHooksV3(component, "ReportViewV3", { report, localOnly }, {
      "@/app/client-runtime": { STATIC_EXPORT: localOnly, STATIC_BASE_PATH: "/lab", LIVE_SCAN_API_BASE: base }
    });
    const html = view.render();
    assert.doesNotMatch(html, /Compare past scans/);
    assert.equal(html.includes("View public scan history"), !localOnly || Boolean(base));
    assert.equal(html.includes(`href="${base}/v3/sites/${report.canonicalDomain}"`), !localOnly || Boolean(base));
    if (localOnly) assert.ok(html.includes("Print / Save PDF"));
    view.unmount();
  }
});

test("a policy name check does not count services as separate companies", () => {
  const report = makeSyntheticReportV3({ leadArm: makeSyntheticArmV3({ policy: {
    url: "https://shop.example/privacy", language: "en", textLength: 2000, fromIframe: false,
    claims: [], mentionedEntities: [], unmentionedEntities: ["Google Analytics", "Google Tag Manager"]
  } }) });
  const original = JSON.stringify(report);
  const html = render(report);
  assert.match(html, /Check linked notices for 1 unmatched service name/);
  assert.match(html, /one page read for Google Analytics\./);
  assert.doesNotMatch(html, /one page read for [^.]*Google Tag Manager/);
  assert.match(render(report, "policy"), /Name check inconclusive: Google Tag Manager/);
  assert.match(html, /a different name or describe a category/);
  assert.doesNotMatch(html, /2 observed tracking companies/);
  assert.equal(JSON.stringify(report), original);
});

test("the privacy policy tab distinguishes a timeout from an unsuccessful link search", () => {
  const report = makeSyntheticReportV3();
  const arm = report.leadArm;
  function notice(probe: typeof arm.probes.policy) {
    arm.probes.policy = probe;
    const panel = render(report, "policy").split('id="v3-panel-policy"')[1];
    assert.ok(panel);
    return panel;
  }

  arm.loadOutcome = "timeout";
  for (const status of ["partial", "unavailable"] as const) {
    const panel = notice({ status, reason: "arm-deadline-exceeded" });
    assert.match(panel, /visit reached its time limit before the privacy policy check could finish/i);
    assert.doesNotMatch(panel, /no privacy policy link/i);
  }
  assert.match(notice({ status: "skipped", reason: "arm-deadline-exceeded" }), /skipped.*time limit/i);

  arm.loadOutcome = "ok";
  const unavailable = (reason?: string) => notice({ status: "unavailable", reason });
  assert.match(unavailable("policy-link-timeout"), /search for a privacy policy link timed out/i);
  assert.match(unavailable("no-policy-link-found"), /no eligible privacy policy link/i);
  assert.match(unavailable("policy-link-off-site"), /another domain.*did not read/i);
  assert.match(unavailable("policy-fetch-failed"), /fetching the policy page failed/i);
  assert.match(unavailable("policy-text-unreadable"), /readable policy text could not be extracted/i);
  assert.match(unavailable("policy-probe-error"), /error during this visit/i);
  for (const reason of ["adblock-engine-unavailable", "unknown-reason", undefined]) {
    assert.doesNotMatch(unavailable(reason), /no privacy policy link|unknown-reason/i);
  }
});

test("network gaps prevent an empty capture from becoming a finding of absence", () => {
  const report = makeSyntheticReportV3({ leadArm: makeSyntheticArmV3({ network: [] }) });
  assert.match(finding(render(report)), /No third-party HTTP requests recorded during this visit/);
  report.leadArm.websockets.push({
    id: 1, phase: "passive-load", url: "wss://socket.example/chat", domain: "socket.example",
    registrableDomain: "socket.example", thirdParty: true, framesSent: 1, framesReceived: 1, bytesSent: 9,
    bytesReceived: 10, entity: null, startedAtMs: 100, closedAtMs: 500
  });
  assert.match(finding(render(report)), /separate third-party WebSocket/);
  assert.doesNotMatch(render(report), /No third-party domains contacted/);
  for (const network of [
    { status: "skipped" },
    { status: "unavailable" },
    { status: "partial", omittedCount: 1 },
    { status: "complete", omittedCount: 1 }
  ] as const) {
    report.leadArm.probes.network = network;
    const html = render(report);
    assert.match(finding(html), /incomplete|unavailable|did not run/i);
    assert.doesNotMatch(html, /No third-party domains|No third-party HTTP requests|No elevated behavioral/);
  }
});

test("blocked and locally handled requests stay visible without becoming third-party contacts", () => {
  const { network: [doc, request], conditions } = makeSyntheticArmV3();
  const blocked = { ...request, status: null, shields: { ...request.shields, blocked: true } };
  const local = { ...request, id: 3, fromServiceWorker: true as const };
  for (const [rows, title] of [
    [[doc], "No third-party HTTP requests recorded during this visit"],
    [[doc, blocked], "Shields blocked all recorded third-party HTTP requests"],
    [[doc, local], "Service workers handled all recorded third-party HTTP requests"],
    [[doc, local, blocked], "Third-party HTTP requests were blocked or handled locally"]
  ] as const) {
    const leadArm = makeSyntheticArmV3({ conditions: { ...conditions, shieldsMode: "standard" }, network: [...rows] });
    const report = makeSyntheticReportV3({ leadArm });
    report.provenance.scannerVersion = "sbl-v3.5.0";
    report.provenance.acquisition = "ci-corpus";
    const archived = toPublicScanReportV3(report, "seed");
    const html = render(report);
    assert.ok(html.includes(title));
    assert.equal(archived.highlights.find(h => h.id === "minimal-footprint")?.title,
      "No third-party domains contacted during this visit");
    assert.equal(toPublicScanReportV3(report).highlights.find(h => h.id === "minimal-footprint")?.title, title);
    assert.deepEqual(toPublicScanReportV3(report, "seed"), archived);
    assert.equal(leadArm.summary.thirdPartyDomains, 0);

    leadArm.probes.network = { status: "partial", reason: "service-worker-response-unresolved" };
    const partial = render(report);
    assert.match(partial, /Third-party request data is unavailable or incomplete/);
    assert.ok(!partial.includes(title));
  }
});

test("a zero summary cannot turn an unconfirmed third-party attempt into a block", () => {
  const [doc, request] = makeSyntheticArmV3().network;
  const leadArm = makeSyntheticArmV3({ network: [doc] });
  leadArm.network.push({ ...request, status: null, durationMs: null, protocol: null });
  const report = makeSyntheticReportV3({ leadArm });
  assert.equal(report.highlights.some(h => h.id === "minimal-footprint"), false);
  assert.match(render(report), /Delivery unconfirmed/);
});

test("report metrics keep unavailable storage separate from a measured cookie and an untested field", () => {
  const report = makeSyntheticReportV3();
  report.leadArm.probes.storage = { status: "unavailable" };
  report.leadArm.probes.keystrokes = { status: "skipped", reason: "no-eligible-input-fields" };
  report.leadArm.keystrokes.fieldsTyped = 0;
  const html = render(report, "cookies");
  assert.match(html, /Cookies \(1\) &amp; storage \(Unavailable\)/);
  assert.match(html, /Browser storage \(Unavailable\)/);
  assert.doesNotMatch(html, /0 storage keys|Browser storage \(0\)/);
  assert.match(html, />Not tested<\/div><div class="kpiLabel">Typing test transmissions/);
  report.leadArm.probes.beacons = { status: "unavailable" };
  assert.match(render(report, "beacons"), /could not fully check for beacons/);
});

test("cookie source is unknown for earlier same-name script attempts and HTTP for HttpOnly", () => {
  const report = makeSyntheticReportV3();
  report.provenance.scannerVersion = "sbl-v3.5.0";
  const cookie = report.leadArm.cookies[0];
  cookie.setVia = "js";
  report.leadArm.cookies.push({ ...cookie, path: "/other", httpOnly: true, setVia: "http" });
  const original = JSON.stringify(report);
  const html = render(report, "cookies");
  assert.match(html, /script write attempts by cookie name/);
  assert.match(html, /<td>Unknown<\/td>/);
  assert.match(html, /<td>HTTP<\/td>/);
  assert.doesNotMatch(html, />js<\/td>/);
  assert.equal(JSON.stringify(report), original);
});

test("storage uses the scanner's string units, distinguishes true zero and keeps name-only sizes unknown", () => {
  const report = makeSyntheticReportV3();
  const origin = { origin: "https://shop.example", domain: "shop.example", thirdParty: false,
    phase: "passive-load" as const, entity: null };
  report.leadArm.storage = [
    { ...origin, area: "indexedDB", keyOrStore: "db", valueBytes: 0 },
    { ...origin, area: "cacheStorage", keyOrStore: "cache", valueBytes: null },
    { ...origin, area: "cacheStorage", keyOrStore: "counted", valueBytes: null, entryCount: 1 },
    { ...origin, area: "localStorage", keyOrStore: "empty", valueBytes: 0 },
    { ...origin, area: "sessionStorage", keyOrStore: "theme", valueBytes: 1 }
  ];
  for (const version of ["sbl-v3.5.0", "sbl-v3.6.0"]) {
    report.provenance.scannerVersion = version;
    const original = JSON.stringify(report);
    const html = render(report, "cookies");
    assert.equal(html.match(/Size not measured/g)?.length, 2);
    assert.match(html, />1 entry<\/td>/);
    assert.doesNotMatch(html, />(?:null|0) B<\/td>/);
    const unit = version === "sbl-v3.5.0" ? "UTF-16 code unit" : "UTF-8 byte";
    assert.ok(html.includes(">0 " + unit + "s</td>"));
    assert.ok(html.includes(">1 " + unit + "</td>"));
    assert.equal(JSON.stringify(report), original);
  }
});

test("report tabs have a single tab stop and follow arrow, Home and End keys", () => {
  const view = mountWithHooksV3(component, "ReportViewV3", { report: makeSyntheticReportV3() });
  let current = "requests";
  for (const [key, next] of [
    ["ArrowLeft", "policy"], ["ArrowRight", "requests"], ["ArrowRight", "beacons"],
    ["End", "policy"], ["Home", "requests"]
  ]) {
    const html = view.render();
    const tabs = html.match(/<button[^>]*role="tab"[^>]*>/g) ?? [];
    assert.equal(tabs.length, 5);
    assert.equal(tabs.filter((tab) => /tabindex="0"/i.test(tab)).length, 1);
    assert.equal(tabs.filter(tab => tab.includes('aria-selected="true"')).length, 1);
    const tab = view.findElement((_, props) => props.id === `v3-tab-${current}`);
    assert.equal(tab.tabIndex, 0);
    assert.equal(tab["aria-selected"], true);
    assert.equal(tab["aria-controls"], `v3-panel-${current}`);
    let focused = "";
    let prevented = false;
    const parentElement = { querySelector: (selector: string) => ({ focus() { focused = selector; } }) };
    (tab.onKeyDown as (event: unknown) => void)({
      key, currentTarget: { parentElement }, preventDefault() { prevented = true; }
    });
    assert.ok(prevented);
    assert.equal(focused, `#v3-tab-${next}`);
    assert.ok(view.render().includes(`id="v3-panel-${next}"`));
    current = next;
  }
  view.unmount();
});

test("a first-party-only visit exposes every row by default but respects an explicit empty filter", () => {
  const [first] = makeSyntheticArmV3().network;
  const network = Array.from({ length: 6 }, (_, n) => ({ ...first, id: n + 1, url: "https://shop.example/asset-" + n }));
  const report = makeSyntheticReportV3({ leadArm: makeSyntheticArmV3({ network }) });
  const view = mountWithHooksV3(component, "ReportViewV3", { report });
  const html = view.render();
  assert.match(html, /Showing 1 to 6 of 6 matching requests/);
  assert.match(html, /No third-party requests or redirects appear in the recorded rows/);
  const table = view.findElement((tag, props) => tag === "div" && props["aria-label"] === "Request log");
  assert.equal(table.tabIndex, 0);
  assert.equal(table.role, "region");
  const toggle = view.findElement((tag, props) => tag === "input" && props.type === "checkbox");
  assert.equal(toggle.checked, false);
  (toggle.onChange as (event: unknown) => void)({ target: { checked: true } });
  assert.match(view.render(), /0 of 6 recorded rows match/);
  view.unmount();
});

test("unavailable comparisons explain why and preserve access to each visit", () => {
  const variant = makeSyntheticArmV3({ armId: "other", label: "Changed page", finalUrl: "https://shop.example/different" });
  const report = makeSyntheticReportV3({ comparisonArms: [variant] });
  const html = render(report);
  assert.match(html, /Why comparisons were withheld/);
  const destination = html.slice(html.indexOf('id="v3-visits"'));
  assert.match(destination.slice(0, destination.indexOf("cause and effect")), /Not compared \(.+?\)/);
  assert.match(html, /Changed page/);
  assert.match(html, /0 of 1 comparison available/);
  assert.doesNotMatch(html, />Compare visits</);
});

test("filtered request rows can be restored without resetting the visit", () => {
  const view = mountWithHooksV3(component, "ReportViewV3", { report: makeSyntheticReportV3() });
  const before = view.render();
  assert.match(before, /1 of 2 recorded rows match the filters/);
  const reset = view.findElement((type, props) => type === "button" && props.children === "Show all requests");
  let focused = "";
  const closest = (selector: string) => ({ focus() { focused = selector; } });
  (reset.onClick as (event: unknown) => void)({ currentTarget: { closest } });
  assert.equal(focused, '[role="tabpanel"]');
  const after = view.render();
  assert.match(after, /Showing 1 to 2 of 2 matching requests/);
  assert.equal(finding(before), finding(after));
  view.unmount();
});

test("request search follows redacted redirects even when the final URL is first-party", () => {
  const [doc] = makeSyntheticArmV3().network;
  const leadArm = makeSyntheticArmV3({ network: [
    { ...doc, redirectChain: ["https://shop.example/welcome"] },
    { ...doc, id: 2, resourceType: "fetch", url: "https://shop.example/receipt",
      redirectChain: ["https://relay.example/Start?key=private-query", "https://partner.example/Next#private-fragment"] }
  ] });
  const report = makeSyntheticReportV3({ leadArm });
  const original = JSON.stringify(report);
  const view = mountWithHooksV3(component, "ReportViewV3", { report, localOnly: true });
  const initial = view.render();
  assert.match(initial, /1 of 2 recorded rows match/);
  assert.doesNotMatch(initial, /No third-party HTTP requests recorded|private-query|private-fragment|shop\.example\/welcome/);
  const search = (value: string) => {
    const input = view.findElement((type, props) => type === "input" && typeof props.value === "string");
    (input.onChange as (event: unknown) => void)({ target: { value } });
    return view.render();
  };
  for (const query of ["RELAY.EXAMPLE", "/nExT", "/receipt"]) {
    const html = search(query);
    assert.match(html, /1 of 2 recorded rows match/);
    assert.match(html, /relay\.example\/Start[\s\S]*partner\.example\/Next/);
    assert.ok(html.includes("https://shop.example/receipt"));
    assert.doesNotMatch(html, /private-query|private-fragment/);
  }
  assert.match(search("private-query"), /0 of 2 recorded rows match/);
  assert.match(search("welcome"), /1 of 2 recorded rows match[\s\S]*shop\.example\/welcome/);
  const checkbox = view.findElement((type, props) => type === "input" && props.type === "checkbox" && props.checked === false);
  (checkbox.onChange as (event: unknown) => void)({ target: { checked: true } });
  assert.match(search("welcome"), /0 of 2 recorded rows match/);
  const reset = view.findElement((type, props) => type === "button" && props.children === "Show all requests");
  (reset.onClick as (event: unknown) => void)({ currentTarget: { closest: () => null } });
  assert.match(view.render(), /shop\.example\/welcome/);
  assert.equal(JSON.stringify(report), original);
  view.unmount();
});

test("a disabled typing test has one explanation in the visit card and print summary", () => {
  const report = makeSyntheticReportV3();
  const arm = report.leadArm;
  arm.conditions.activeInputProbe = false;
  arm.probes.keystrokes = { status: "skipped", reason: "probe-disabled" };
  arm.keystrokes = { ...arm.keystrokes, fieldsTyped: 0, fieldTypes: [] };
  const note = "Typing was disabled for this visit.";
  const card = render(report).match(/>Not tested<\/div><div class="kpiLabel">Typing test transmissions<\/div><div class="kpiSub">([^<]*)/);
  assert.equal(card?.[1], note);
  assert.ok(renderReportV3PrintHtml(report).includes(`<p>${note}</p>`));
});

test("the typing summary distinguishes failed readback from an unattempted test and preserves successful fields", () => {
  const report = makeSyntheticReportV3();
  const arm = report.leadArm;
  arm.keystrokes.fieldsTyped = 0;
  arm.probes.keystrokes = { status: "skipped", reason: "input-readback-failed", omittedCount: 2 };
  const failed = render(report, "privacy-signals");
  assert.match(failed, />Not tested<\/div><div class="kpiLabel">Typing test transmissions/);
  assert.match(failed, /The test could not finish because the form did not keep the typed values/);
  assert.doesNotMatch(failed, /0 fields \(not run\)|0 fields typed|no eligible input fields/i);

  arm.probes.keystrokes = { status: "skipped", reason: "no-eligible-input-fields" };
  assert.match(render(report), /The scanner found no eligible input fields/);
  arm.probes.keystrokes = { status: "partial", reason: "input-frame-unchecked" };
  assert.match(render(report), /No fields were tested \(one or more frames/);

  arm.keystrokes.fieldsTyped = 1;
  arm.probes.keystrokes = { status: "partial", reason: "input-readback-failed", omittedCount: 1 };
  assert.match(render(report), /Tested 1 field\. Other fields did not keep the typed values/);
});

test("both typing summaries show a confirmed send when no field kept its value", () => {
  const report = makeSyntheticReportV3();
  const arm = report.leadArm;
  arm.keystrokes.fieldsTyped = 0;
  arm.keystrokes.leaks = [{
    domain: "tracker.example", registrableDomain: "tracker.example", thirdParty: true,
    transport: "http-body", encoding: "plain", phase: "active-input"
  }];
  arm.summary.keystrokeLeaksCount = 1;
  arm.probes.keystrokes = { status: "partial", reason: "input-readback-failed", omittedCount: 1 };
  const html = render(report, "privacy-signals");
  assert.match(html, />at least 1<\/div><div class="kpiLabel">Typing test transmissions/);
  assert.match(html, /Typing test transmissions \(at least 1\)/);
  assert.match(html, /even though no field kept the test value/);
  assert.match(html, /tracker\.example \(http-body, plain\)/);
  assert.doesNotMatch(html, /Not tested|no eligible input fields|0 fields typed/i);
});

test("the privacy tab distinguishes unread frames and workers from dropped fingerprinting events", () => {
  const report = makeSyntheticReportV3();
  const input = {
    observerReadReturned: true, unreadWorkerRealms: 0, unobservedServiceWorkers: 0, unreadableFrames: 0,
    canvasWithheldFrames: 0, workerChannelUnavailable: false, droppedFingerprintEvents: 0, deadlineExceeded: false
  };
  function note(probe: ProbeCoverageV3) {
    report.leadArm.probes.fingerprinting = probe;
    const html = render(report, "privacy-signals");
    return html.match(/Fingerprinting check [^<]+/)?.[0] ?? "";
  }
  for (const [changes, reason] of [
    [{ unreadWorkerRealms: 1, unobservedServiceWorkers: 1 }, /background workers/],
    [{ canvasWithheldFrames: 2 }, /a frame produced/],
    [{ unreadableFrames: 1 }, /frames could not be read/],
    [{ unreadableFrames: 1, deadlineExceeded: true }, /time limit/]
  ] as const) {
    const message = note(resolveFingerprintingProbeCoverageV3({ ...input, ...changes }));
    assert.match(message, reason);
    assert.doesNotMatch(message, /[0-9]+ event/);
  }
  assert.doesNotMatch(note({ status: "partial", omittedCount: 3 }), /3 event/);
  for (const omittedCount of [undefined, 0, -1, 1.5]) {
    assert.doesNotMatch(note({ status: "partial", reason: "event-cap-reached", omittedCount }), /event[s]? omitted/);
  }
  assert.match(note(resolveFingerprintingProbeCoverageV3({ ...input, droppedFingerprintEvents: 1 })), /1 event omitted/);
  const capped = note(resolveFingerprintingProbeCoverageV3({ ...input, droppedFingerprintEvents: 4 }));
  assert.match(capped, /4 events omitted from the log\. Counts and script lists may be incomplete\./);
  assert.match(capped, /a document or worker reached its fingerprinting event limit/);
  assert.equal(note(resolveFingerprintingProbeCoverageV3(input)), "");
});

test("browser print expands provenance for every report and identifies only opened files as local", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  const target = Object.assign(new EventTarget(), { location: { hash: "" } });
  Object.defineProperty(globalThis, "window", { configurable: true, value: target });
  try {
    for (const localOnly of [true, false]) {
      const report = makeSyntheticReportV3();
      const view = mountWithHooksV3(component, "ReportViewV3", { report, localOnly });
      const before = view.render();
      assert.doesNotMatch(before, /Runtime &amp; Provenance/);
      target.dispatchEvent(new Event("beforeprint"));
      const print = view.render();
      assert.match(print, /Runtime &amp; Provenance/);
      assert.match(print, /Check Coverage/);
      assert.ok(print.includes(`--print-report-id:"Report ${report.reportId}"`));
      assert.equal(print.includes("Opened JSON · Canonical SHA-256"), localOnly);
      target.dispatchEvent(new Event("afterprint"));
      assert.equal(view.render(), before);
      view.unmount();
    }
  } finally {
    if (original) Object.defineProperty(globalThis, "window", original);
    else Reflect.deleteProperty(globalThis, "window");
  }
});

test("an inspector download failure keeps the selected report open and can retry in place", async t => {
  let loads = 0;
  const report = makeLegacyStoredReportV3();
  const view = mountWithHooksV3(component, "ReportViewV3", {
    report, localOnly: true, initialArmId: report.comparisonArms[0].armId
  }, {
    "../../investigate/inspector": {
      get EmbeddedInspector() {
        if (++loads === 1) throw new TypeError("chunk at private-url");
        return ({ visit }: { visit: number }) => "Recovered inspector on visit " + visit;
      }
    }
  });
  t.after(() => view.unmount());
  function toggle(label: string) {
    const button = view.findElement((tag, props) => tag === "button" && props.children === label);
    return (button.onClick as () => Promise<void>)();
  }
  view.render();
  const first = toggle("Investigate this visit");
  assert.match(view.render(), /Opening investigation/);
  await first;
  const failed = view.render();
  assert.match(failed, /role="alert">The investigation tools could not load/);
  assert.doesNotMatch(failed, /private-url/);
  assert.ok(failed.includes(report.canonicalDomain));
  await toggle("Retry investigation");
  assert.match(view.render(), /Recovered inspector on visit 1/);
  await toggle("Close investigation");
  assert.doesNotMatch(view.render(), /Recovered inspector/);
  assert.equal(loads, 2);
});

test("earlier canvas matches retain counts, attribution and the cleared-text limitation", () => {
  const report = makeSyntheticReportV3();
  report.leadArm.fingerprinting = [{
    kind: "canvas", count: 1, apis: ["getImageData"], scriptDomains: ["widget.example"], realms: ["main"],
    evidence: { maxDistinctTextCharacters: 17, maxTextWriteCalls: 7 }
  }];
  report.provenance.scannerVersion = "sbl-v3.32.0";
  for (const text of [render(report, "privacy-signals"),
    reportToSarifV3(report).runs[0].results.find(row => row.properties?.kind === "canvas")!.message.text]) {
    assert.match(text, /17 distinct UTF-16 units/);
    assert.match(text, /7 text draws/);
    assert.match(text, /emoji support check/);
    assert.match(text, /widget\.example/);
  }
  report.provenance.scannerVersion = "sbl-v3.33.0";
  const html = render(report, "privacy-signals");
  assert.match(html, /17 distinct code points/);
  assert.doesNotMatch(html, /emoji support check/);
});

test("canvas font detection and attribution have separate thresholds", () => {
  for (const n of [4, 19, 20]) {
    const calls = Math.max(n, 8);
    const [row] = mergeReferenceFingerprintDetectionsV3([{
      kind: "canvas-font-fingerprinting", count: 1, heuristic: "canvas-font-probing-v1",
      evidence: { measureTextCalls: calls, maxDistinctFonts: n, maxDistinctTextSamples: 1, maxTextLength: 3 }
    }], Array.from({ length: calls }, (_, i) => ({
      api: "canvas2d.measureText", realm: "main", scriptDomain: "widget.example",
      detail: { font: "12px sample" + (i % n) }
    })));
    assert.equal(row.evidence.measureTextCalls, calls);
    assert.deepEqual(row.scriptDomains, n === 20 ? ["widget.example"] : []);
  }
});

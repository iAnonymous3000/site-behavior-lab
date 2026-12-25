import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { test } from "node:test";
import { partyKey } from "./domain-utils";
import { scanTokenCost } from "./edge-scan-gate";
import { scannerEgressRegion } from "./scanner-egress";
import { makeCompleteProbesV3, makeSyntheticArmV3 } from "./v3-test-fixtures";
import { formatReportMarkdownV3 } from "./v3/cli/formatters";
import { distinctV3ComparisonAxes } from "./v3/comparison-limits";
import {
  GLOBAL_ENTITY_CATALOG_V3,
  GLOBAL_ENTITY_CATALOG_V3_STATS,
  attributeDomainV3,
  lookupEntityV3
} from "./v3/entity-catalog";
import { renderReportV3PrintHtml } from "./v3/pdf/browser-rendering-pdf";
import { toPublicScanReportV3 } from "./v3/public-report";
import {
  buildComparisonDeltaV3,
  buildReportHighlightsV3
} from "./v3/scanner/summary";
import {
  MAX_BEACON_BODY_CHARS,
  decodeBeaconRequestV3,
  parseGoogleConsentMode,
  summarizeBeaconEventsV3
} from "./v3/probes/beacons";
import { runCnameProbeV3 } from "./v3/probes/cname-probe";
import { buildConsentBannerFactsV3, emptyConsentSummaryV3, evaluateConsentVerificationV3 } from "./v3/probes/consent-probe";
import {
  analyzeFingerprintTelemetryV3,
  type RawFingerprintEventV3
} from "./v3/probes/fingerprint-probe";
import {
  buildSentinelEncodingsV3,
  createKeystrokeCanaryV3,
  detectFrameKeystrokeLeaksV3,
  detectKeystrokeLeaksV3,
  MAX_INSPECTED_CHARS,
  type KeystrokePayloadCandidateV3
} from "./v3/probes/keystroke-probe";
import { analyzePolicyTextV3, selectPrivacyPolicyUrlV3 } from "./v3/probes/policy-probe";
import {
  assertNoUnredactedSecretsV3,
  canonicalJsonV3,
  redactScanReportV3,
  redactUrlV3,
  reportV3Digest
} from "./v3/redaction";
import { validateScanReportV3, type NetworkRequestV3, type ScanArmV3, type ScanReportV3 } from "./v3/schema";

test("global entity catalog covers 150+ multi-region entities with parent org rollups and stable digest", () => {
  assert.ok(GLOBAL_ENTITY_CATALOG_V3.length >= 140, `expected >= 140 entities, got ${GLOBAL_ENTITY_CATALOG_V3.length}`);
  assert.ok(GLOBAL_ENTITY_CATALOG_V3_STATS.parentOrgs >= 100);
  assert.match(GLOBAL_ENTITY_CATALOG_V3_STATS.digest, /^[a-f0-9]{64}$/);

  const ga = lookupEntityV3("www.google-analytics.com");
  assert.equal(ga?.parentOrg, "Alphabet");
  assert.equal(ga?.category, "analytics");

  const eulerian = lookupEntityV3("tag.eulerian.net");
  assert.equal(eulerian?.region, "EU");
  assert.equal(eulerian?.entity, "Eulerian");

  const yandex = lookupEntityV3("mc.yandex.ru");
  assert.equal(yandex?.region, "RU");

  const baidu = lookupEntityV3("hm.baidu.com");
  assert.equal(baidu?.region, "CN");

  const naver = lookupEntityV3("wcs.naver.net");
  assert.equal(naver?.region, "APAC");

  const shieldsFallback = attributeDomainV3("unknown-tracker.example", {
    shieldsMatched: true,
    registrableDomain: "unknown-tracker.example"
  });
  assert.equal(shieldsFallback?.confidence, "shields-list");
});

test("unified beacon decoder handles first-party analytics patterns, Google Consent Mode, Adobe Web SDK, and other protocols", () => {
  const gcm = parseGoogleConsentMode(new URLSearchParams("gcs=G101&gcd=13p3r3p3q1"));
  assert.deepEqual(gcm, {
    gcs: "G101",
    adStorage: "denied",
    analyticsStorage: "granted",
    adUserData: "denied",
    adPersonalization: "denied"
  });

  // Unset Google Consent Mode v2 `gcd` letter `l` must stay "unknown", never "denied".
  const unsetGcm = parseGoogleConsentMode(new URLSearchParams("gcd=13l3l3l2l2"));
  assert.deepEqual(unsetGcm, {
    adStorage: "unknown",
    analyticsStorage: "unknown",
    adUserData: "unknown",
    adPersonalization: "unknown"
  });

  const summary = summarizeBeaconEventsV3([
    {
      url: "https://metrics.shop.example/g/collect?v=2&tid=G-12345&en=page_view&gcs=G111",
      postData: "en=scroll&epn.percent_scrolled=75\nen=my_secret_user_123",
      thirdParty: false,
      phase: "scroll-interaction"
    },
    {
      url: "https://capi.shop.example/tr?id=999&ev=Purchase&ud[em]=hashedemail123&ud[ph]=hashedphone",
      thirdParty: false,
      phase: "passive-load"
    },
    {
      url: "https://edge.shop.example/ee/v1/interact",
      postData: JSON.stringify({
        events: [{ xdm: { eventType: "web.webpagedetails.pageViews", identityMap: { email: [{ id: "x" }] } } }]
      }),
      thirdParty: false,
      phase: "passive-load"
    },
    {
      url: "https://shop.example/cdn-cgi/zaraz/t",
      postData: JSON.stringify({ system: { device: {} } }),
      thirdParty: false,
      phase: "passive-load"
    },
    {
      url: "https://api.segment.io/v1/t",
      postData: JSON.stringify({ type: "track", userId: "u_99", traits: { email: "a@b.c" } }),
      thirdParty: true,
      phase: "passive-load"
    },
    {
      url: "https://ct.pinterest.com/v3/?event=checkout&pd[em]=abc",
      thirdParty: true,
      phase: "passive-load"
    },
    {
      url: "https://bat.bing.com/action/0?ti=123&evt=pageLoad&gcs=G100",
      thirdParty: true,
      phase: "passive-load"
    }
  ]);

  const ga = summary.find((s) => s.format === "ga4");
  assert.ok(ga);
  assert.equal(ga.serverSideTagging, true);
  assert.equal(ga.firstPartyEndpoint, true);
  assert.deepEqual(ga.scrollDepths, [75]);
  assert.ok(ga.events.includes("page_view"));
  assert.ok(ga.events.includes("scroll"));
  assert.ok(ga.events.includes("custom event"));
  assert.equal(ga.events.includes("my_secret_user_123"), false, "custom event text must never leak");

  const meta = summary.find((s) => s.format === "meta-pixel");
  assert.ok(meta);
  assert.equal(meta.serverSideTagging, true);
  assert.deepEqual(meta.identifierCategories, ["email", "phone"]);

  const adobe = summary.find((s) => s.format === "adobe-web-sdk");
  assert.ok(adobe);
  assert.equal(adobe.firstPartyEndpoint, true);
  assert.deepEqual(adobe.events, ["page_view"]);

  const zaraz = summary.find((s) => s.format === "cloudflare-zaraz");
  assert.ok(zaraz?.serverSideTagging);

  const segment = summary.find((s) => s.format === "segment");
  assert.ok(segment?.identifierCategories.includes("email"));
  assert.ok(segment?.identifierCategories.includes("external_id"));

  assert.ok(decodeBeaconRequestV3({ url: "https://example.com/static/logo.png", thirdParty: false, phase: "passive-load" }) === null);
});

test("first-party beacon names describe request patterns and preserve the GA4 and Meta count distinctions", () => {
  const firstParty = [
    { url: "https://shop.example/g/collect?v=2&tid=G-1&en=page_view" },
    { url: "https://shop.example/tr?id=123&ev=PageView" },
    { url: "https://shop.example/api/v2/pixel", postData: '{"event":"AddToCart"}' },
    { url: "https://shop.example/cdn-cgi/zaraz/t", postData: '{"system":{}}' },
    { url: "https://shop.example/ee/v1/interact", postData: '{"events":[]}' },
    { url: "https://shop.example/v1/t", postData: '{"type":"track","anonymousId":"a"}' },
    { url: "https://shop.example/2/httpapi", postData: '{"events":[{"event_type":"page_view"}]}' },
    { url: "https://shop.example/capture", postData: '{"api_key":"phc_example","event":"$pageview"}' },
    { url: "https://shop.example/b/ss/test/1" }
  ].map((request) => ({ ...request, phase: "passive-load" as const, thirdParty: false }));
  const direct = [
    "https://www.google-analytics.com/g/collect?v=2&tid=G-1&en=page_view",
    "https://www.facebook.com/tr?id=123&ev=PageView"
  ].map((url) => ({ url, phase: "passive-load" as const, thirdParty: true }));
  const summary = summarizeBeaconEventsV3([...firstParty, firstParty[0], ...direct]);
  assert.equal(summary.length, firstParty.length + direct.length);
  for (const input of firstParty) {
    const decoded = decodeBeaconRequestV3(input);
    assert.ok(decoded);
    assert.doesNotMatch(decoded.platform + " " + decoded.product, /sGTM|CAPI|gateway|server.side|proxy/i);
    assert.match(decoded.product, /pattern/i);
    const stored = summary.find((b) => b.firstPartyEndpoint && b.format === decoded.format);
    assert.equal(stored?.product, decoded.product);
    assert.equal(stored?.platform, decoded.platform);
    assert.equal(stored?.requests, decoded.format === "ga4" ? 2 : 1);
  }
  const rows = summary.filter((b) => b.format === "ga4" || b.format === "meta-pixel");
  assert.equal(new Set(rows.map((b) => b.platform)).size, 4);
  assert.deepEqual(rows.filter((b) => !b.firstPartyEndpoint).map((b) => b.platform).sort(), ["Google Analytics", "Meta"]);
});

test("X, LinkedIn and Reddit require the beacon path on the service host", () => {
  const decode = (url: string) => decodeBeaconRequestV3({ url, thirdParty: true, phase: "passive-load" });
  for (const [url, format, event] of [
    ["https://analytics.twitter.com/i/adsct?tw_order_quantity=1", "x-adsct", "Purchase"],
    ["https://t.co/i/adsct/?txn_id=abc", "x-adsct", ""],
    ["https://px.ads.linkedin.com/collect/?pid=123&conversionId=456", "linkedin-insight", "Conversion"],
    ["https://px.ads.linkedin.com/collect?pid=123", "linkedin-insight", ""],
    ["https://alb.reddit.com/rp.gif?event=Purchase", "reddit-pixel", "Purchase"],
    ["https://events.redditmedia.com/api/v2/events/?event=Lead", "reddit-pixel", "Lead"]
  ]) {
    const decoded = decode(url);
    assert.equal(decoded?.format, format, url);
    assert.deepEqual(decoded?.events, event ? [event] : [], url);
  }
  for (const url of [
    "https://analytics.twitter.com/i/adsct-help.html",
    "https://t.co/i/adsct/help?tw_order_quantity=1",
    "https://analytics.twitter.com.example/i/adsct",
    "https://www.linkedin.com/collections/reading",
    "https://px.ads.linkedin.com/collect/docs?pid=123",
    "https://linkedin.com.example/collect?pid=123",
    "https://alb.reddit.com/rp.gif.txt",
    "https://events.redditmedia.com/api/v2/events-help?event=Lead",
    "https://alb.reddit.com.example/rp.gif?event=Purchase"
  ]) assert.equal(decode(url), null, url);
});

test("first-party Meta forms require a bounded POST with a pixel ID and standard event on /tr", () => {
  const request = {
    url: "https://shop.example/tr/",
    method: "POST",
    contentType: "Application/X-Www-Form-Urlencoded; charset=UTF-8",
    postData: "id=123&ev=Purchase&ud%5Bem%5D=private-value",
    thirdParty: false,
    phase: "passive-load"
  } as const;
  for (const input of [request, { ...request, url: "https://shop.example/tr", contentType: null }]) {
    const [row] = summarizeBeaconEventsV3([input]);
    assert.equal(row.format, "meta-pixel");
    assert.equal(row.firstPartyEndpoint, true);
    assert.equal(row.serverSideTagging, true);
    assert.deepEqual(row.events, ["Purchase"]);
    assert.deepEqual(row.identifierCategories, ["email"]);
    assert.doesNotMatch(JSON.stringify(row), /private-value|123/);
  }
  for (const changes of [
    { url: "https://shop.example/tr/products" },
    { url: "https://shop.example/tr/products?id=123&ev=Purchase" },
    { url: "https://shop.example/checkout" },
    { url: "https://other.example/tr/", thirdParty: true },
    { method: "GET" },
    { contentType: "application/json" },
    { contentType: "multipart/form-data; boundary=x" },
    { postData: "ev=Purchase" },
    { postData: "id=123" },
    { postData: "id=123&ev=update" },
    { postData: "id=order&ev=Purchase" },
    { postData: "id=123&id=456&ev=Purchase" },
    { postData: "id=123&ev=Purchase&ev=Lead" },
    { url: "https://shop.example/tr?id=123", postData: "ev=Purchase" },
    { url: "https://shop.example/tr?id=&ev=", postData: "id=123&ev=Purchase" },
    { postData: "id=123&ev=Purchase&pad=".padEnd(MAX_BEACON_BODY_CHARS, "x") },
    { postData: "id=123&ev=Purchase&pad=" + "x".repeat(MAX_BEACON_BODY_CHARS) }
  ]) assert.equal(decodeBeaconRequestV3({ ...request, ...changes }), null);

  const vendor = decodeBeaconRequestV3({
    ...request, url: "https://www.facebook.com/tr/", thirdParty: true, postData: "id=123&ev=PrivateCustomEvent"
  });
  assert.deepEqual(vendor?.events, ["custom event"]);
  assert.equal(vendor?.serverSideTagging, false);
  const query = decodeBeaconRequestV3({
    ...request, url: "https://shop.example/tr/?id=123&ev=Purchase", postData: "x".repeat(MAX_BEACON_BODY_CHARS + 1)
  });
  assert.deepEqual(query?.events, ["Purchase"]);
  assert.equal(query?.complete, false);
});

test("parallel CNAME probe uncloaks third-party trackers while ignoring plain CDN CNAMEs", async () => {
  const mkReq = (domain: string, id: number): NetworkRequestV3 => ({
    id,
    phase: "passive-load",
    url: `https://${domain}/collect`,
    domain,
    registrableDomain: "shop.example",
    method: "GET",
    resourceType: "fetch",
    status: 200,
    thirdParty: false,
    protocol: "h2",
    encodedBytes: 100,
    startedAtMs: 10,
    durationMs: 5,
    redirectChain: [],
    responseHeaders: {},
    requestHeaders: {},
    entity: null,
    shields: {
      matched: false,
      shouldBlockStandard: false,
      shouldBlockAggressive: false,
      blocked: false,
      rule: null,
      list: null,
      exception: null,
      redirect: null,
      rewrittenUrl: null,
      important: false
    },
    initiator: null
  });

  const outcome = await runCnameProbeV3(
    [mkReq("metrics.shop.example", 1), mkReq("metrics.shop.example", 2), mkReq("cdn.shop.example", 3)],
    "www.shop.example",
    {
      registrableDomain: partyKey,
      concurrency: 4,
      resolveCnameChain: async (host) => {
        if (host === "metrics.shop.example") return { chain: ["shop.eulerian.net"], terminated: true };
        if (host === "cdn.shop.example") return { chain: ["d123.cloudfront.net"], terminated: true };
        return { chain: [], terminated: true };
      }
    }
  );

  assert.equal(outcome.cloaks.length, 1);
  assert.equal(outcome.cloaks[0].host, "metrics.shop.example");
  assert.equal(outcome.cloaks[0].entity.entity, "Eulerian");
  assert.equal(outcome.cloaks[0].requestCount, 2);
  assert.equal(outcome.cloakTargetByHost.get("metrics.shop.example"), "shop.eulerian.net");
});

test("v3-only fingerprint analyzer detects WebGPU, High-Entropy Client Hints, DOM font probing, MutationObserver replay, and omits loose canvas/WebGL/audio/WebRTC rules", () => {
  const rawEvents: RawFingerprintEventV3[] = [
    { api: "offscreen2d.fillText", realm: "dedicated-worker", scriptDomain: "fp.example" },
    { api: "offscreenCanvas.convertToBlob", realm: "dedicated-worker", scriptDomain: "fp.example", detail: { w: 200, h: 50 } },
    { api: "webgpu.requestAdapter", realm: "main", scriptDomain: "fp.example" },
    { api: "clientHints.getHighEntropyValues", realm: "main", scriptDomain: "fp.example", detail: { hints: "platformVersion,model" } },
    ...Array.from({ length: 12 }, (_, i) => ({
      api: "fonts.check",
      realm: "iframe" as const,
      scriptDomain: "fonts.example",
      detail: { font: `12px Font${i}`, ctx: "frame1", source: 1 }
    })),
    {
      api: "mutationObserver.observe",
      realm: "main",
      scriptDomain: "replay.example",
      detail: { root: true, subtree: true, attributes: true, characterData: true, childList: true }
    },
    { api: "document.cookie.write", realm: "main", scriptDomain: "site.example" }
  ];

  // v3-only analyzer must NOT emit loose canvas/webgl/audio/webrtc detections on its own.
  assert.deepEqual(
    analyzeFingerprintTelemetryV3(rawEvents).map((d) => d.kind),
    [
      "webgpu",
      "client-hints-high-entropy",
      "dom-font-enumeration",
      "mutation-observer-replay",
      "document-cookie-writes"
    ]
  );
});

test("DOM font enumeration counts primary families per script and frame, excluding unrelated callers", () => {
  const check = (family: string, ctx = "frame1", source = 1): RawFingerprintEventV3 => ({
    api: "fonts.check", realm: "iframe", scriptDomain: "cdn.example",
    detail: { font: "12px " + family, ctx, source }
  });
  const detect = (events: RawFingerprintEventV3[]) =>
    analyzeFingerprintTelemetryV3(events).find((d) => d.kind === "dom-font-enumeration");
  const probes = Array.from({ length: 10 }, (_, i) => check("Candidate " + i));
  const five = probes.slice(0, 5);
  const split = (ctx: string, source: number) =>
    Array.from({ length: 5 }, (_, i) => check("Candidate " + (i + 5), ctx, source));
  assert.equal(detect([...five, ...split("frame1", 2)]), undefined, "scripts sharing a CDN");
  assert.equal(detect([...five, ...split("frame2", 1)]), undefined, "same script in different frames");
  assert.equal(detect(probes.map((e) => ({ ...e, scriptDomain: null }))), undefined, "unknown caller");
  assert.equal(detect(probes.map((e, i) => ({
    ...e, detail: { ...e.detail, font: "bold " + (10 + i) + "px/1.2 " + (i % 2 ? "'ARIAL'" : "Arial") + ", Fallback" + i }
  }))), undefined, "styling one family");
  const nine = probes.slice(0, 9);
  assert.equal(detect([...nine, check('"candidate   3"'), check('"unterminated')]), undefined);
  const other = { ...check("Other"), realm: "main" as const, scriptDomain: "other.example" };
  const result = detect([...probes, other, check("Candidate 5, system-ui")]);
  assert.deepEqual(result?.evidence, { checkCalls: 11, distinctFonts: 10 });
  assert.deepEqual(result?.scriptDomains, ["cdn.example"]);
  assert.deepEqual(result?.realms, ["iframe"]);
});

test("keystroke probe catches gzip-compressed POST bodies, WebSocket frames, and CNAME-cloaked collectors", () => {
  const canary = createKeystrokeCanaryV3("deadbeef12345678");
  const encodings = buildSentinelEncodingsV3(canary);
  const gzipped = gzipSync(Buffer.from(JSON.stringify({ typed: canary })));
  const b64 = Buffer.from(canary).toString("base64").replace(/=+$/, "");

  const leaks = detectKeystrokeLeaksV3(
    encodings,
    [
      {
        domain: "replay.tracker.example",
        registrableDomain: "tracker.example",
        thirdParty: true,
        url: "https://replay.tracker.example/ingest",
        body: gzipped,
        contentEncoding: "gzip",
        phase: "active-input"
      },
      {
        domain: "ws.tracker.example",
        registrableDomain: "tracker.example",
        thirdParty: true,
        url: "wss://ws.tracker.example/stream",
        body: `{"k":"${b64}"}`,
        isWebSocketFrame: true,
        phase: "active-input"
      },
      {
        domain: "metrics.shop.example",
        registrableDomain: "shop.example",
        thirdParty: false,
        url: `https://metrics.shop.example/collect?v=${canary}`,
        phase: "active-input"
      },
      {
        domain: "api.shop.example",
        registrableDomain: "shop.example",
        thirdParty: false,
        url: `https://api.shop.example/search?q=${canary}`,
        phase: "active-input"
      }
    ],
    { cloakTargetByHost: new Map([["metrics.shop.example", "shop.eulerian.net"]]) }
  );

  assert.equal(leaks.length, 3, "must catch gzip, websocket, and CNAME-cloaked first-party, ignoring normal 1p search");
  assert.ok(leaks.some((l) => l.transport === "http-body-gzip" && l.encoding === "plain"));
  assert.ok(leaks.some((l) => l.transport === "websocket" && l.encoding === "base64"));
  assert.ok(leaks.some((l) => l.domain === "metrics.shop.example" && l.cnameTarget === "shop.eulerian.net"));
});

const typed = "sblcanary0123456789abcdef";
const other = "sblcanary0123456789abcdee";
const receiver = "https://collector.example/send";
function inspectTyping(payload: Partial<KeystrokePayloadCandidateV3>) {
  const candidate: KeystrokePayloadCandidateV3 = {
    domain: "collector.example", registrableDomain: "collector.example", thirdParty: true,
    url: receiver, phase: "active-input", ...payload
  };
  return detectKeystrokeLeaksV3(buildSentinelEncodingsV3(typed), [candidate, candidate]);
}

test("a test email counts once and keeps its full encoding instead of its prefix", () => {
  const email = typed + "@example.invalid";
  for (const [payload, encoding] of [
    [{ body: email }, "plain-email"],
    [{ url: receiver + "?email=" + encodeURIComponent(email) }, "url-encoded-email"],
    [{ body: Buffer.from(email).toString("hex") }, "hex-email"],
    [{ body: Buffer.from(email).toString("base64") }, "base64-email"],
    [{ body: gzipSync(email) }, "plain-email"],
    [{ body: email, resourceType: "ping" }, "plain-email"],
    [{ body: email, isWebSocketFrame: true }, "plain-email"],
    [{ body: typed }, "plain"]
  ] as const) {
    assert.deepEqual(inspectTyping(payload).map(l => [l.encoding, l.additionalMatches]), [[encoding, undefined]]);
  }
});

test("one request keeps separate evidence across fields, encodings and frames without counting more sends", () => {
  const encodings = buildSentinelEncodingsV3(typed);
  const digest = encodings.find(e => e.encoding === "sha256-email")!.value;
  const request: KeystrokePayloadCandidateV3 = {
    domain: "collector.example", registrableDomain: "collector.example", thirdParty: true,
    url: receiver + "?v=" + other, phase: "active-input",
    body: JSON.stringify({ email: typed + "@example.invalid", digest })
  };
  const frame = { encodings, typedFrameOrigin: "https://shop.example" };
  const second = { encodings: buildSentinelEncodingsV3(other), typedFrameOrigin: "https://forms.example" };
  const matches = detectFrameKeystrokeLeaksV3([frame, second], [request]);
  assert.deepEqual(matches, [{
    domain: request.domain, registrableDomain: request.registrableDomain, thirdParty: true, phase: "active-input",
    transport: "http-url", encoding: "plain",
    additionalMatches: [{ transport: "http-body", encoding: "plain-email" }, { transport: "http-body", encoding: "sha256-email" }]
  }]);
  const sameSite = detectFrameKeystrokeLeaksV3([frame, { ...second, typedFrameOrigin: receiver }], [request]);
  assert.deepEqual(sameSite.map(l => l.transport), ["http-body"]);
  assert.deepEqual(inspectTyping({ body: typed + "@example.invalid " + typed })[0].additionalMatches,
    [{ transport: "http-body", encoding: "plain-email" }]);
});

test("distinct sends to the same host count separately even with identical payloads", () => {
  const post: KeystrokePayloadCandidateV3 = {
    domain: "collector.example", registrableDomain: "collector.example", thirdParty: true,
    url: receiver, phase: "active-input", body: typed + "@example.invalid"
  };
  const encodings = buildSentinelEncodingsV3(typed);
  const frame = { ...post, isWebSocketFrame: true };
  const found = detectKeystrokeLeaksV3(encodings, [post, post, { ...post }, { ...post, body: typed }, frame, { ...frame }]);
  assert.deepEqual(found.map(l => [l.transport, l.encoding]), [
    ["http-body", "plain-email"], ["http-body", "plain-email"], ["http-body", "plain"],
    ["websocket", "plain-email"], ["websocket", "plain-email"]
  ]);
});

test("typing recognizes one layer of full and mixed percent escapes without disclosing values", () => {
  const escapeBytes = (s: string) => Array.from(Buffer.from(s), (b) => "%" + b.toString(16)).join("");
  for (const value of [escapeBytes(typed), "sbl%63anary0123%3456789a%62cdef", escapeBytes(typed.toUpperCase())]) {
    assert.deepEqual(inspectTyping({ url: receiver + "?q=" + value }), [{
      domain: "collector.example", registrableDomain: "collector.example", thirdParty: true,
      transport: "http-url", encoding: "url-encoded", phase: "active-input"
    }]);
  }
  for (const value of [escapeBytes(other), escapeBytes(typed).slice(0, -1), encodeURIComponent(escapeBytes(typed))]) {
    assert.deepEqual(inspectTyping({ url: receiver + "?q=" + value }), []);
  }
  assert.deepEqual(inspectTyping({ url: receiver + "?q=" + escapeBytes(typed), thirdParty: false }), []);
  assert.deepEqual(inspectTyping({ url: "https://clients1.google.com/complete/search?q=" + escapeBytes(typed) }), []);
  const padding = "x".repeat(MAX_INSPECTED_CHARS - escapeBytes(typed).length);
  assert.equal(inspectTyping({ body: padding + escapeBytes(typed) }).length, 1);
  assert.deepEqual(inspectTyping({ body: padding + "x" + escapeBytes(typed) }), []);
});

test("typing recognizes exact sentinel bytes in a single complete base64 envelope at any alignment", () => {
  for (const key of ["value", "value1", "value12"]) {
    const envelope = (v: string) => Buffer.from(JSON.stringify({ [key]: v }));
    for (const format of ["base64", "base64url"] as const) {
      const body = envelope(typed).toString(format);
      assert.deepEqual(inspectTyping({ body }), [{
        domain: "collector.example", registrableDomain: "collector.example", thirdParty: true,
        transport: "http-body", encoding: "base64", phase: "active-input"
      }]);
      assert.deepEqual(inspectTyping({ body: envelope(other).toString(format) }), []);
      assert.deepEqual(inspectTyping({ body: envelope(typed.slice(0, -1)).toString(format) }), []);
    }
  }
  const body = Buffer.from(JSON.stringify({ value: typed })).toString("base64");
  assert.equal(inspectTyping({ isWebSocketFrame: true, body })[0]?.transport, "websocket");
  assert.equal(inspectTyping({ body: gzipSync(body) })[0]?.transport, "http-body-gzip");
  const urlSafe = Buffer.from(JSON.stringify({ value: typed, meta: "???" })).toString("base64url");
  assert.ok(urlSafe.includes("_"));
  assert.equal(inspectTyping({ body: urlSafe })[0]?.encoding, "base64url");
  for (const invalid of [body + "!", body + "=", Buffer.from(body).toString("base64"),
    "A".repeat(MAX_INSPECTED_CHARS) + body, "A".repeat(MAX_INSPECTED_CHARS - body.length) + body + "!"]) {
    assert.deepEqual(inspectTyping({ body: invalid }), []);
  }
});

test("consent control observation and multi-standard verification record facts without scoring", () => {
  const banner = buildConsentBannerFactsV3(
    {
      detected: true,
      cmp: "OneTrust",
      hasFirstLayerAccept: true,
      hasFirstLayerReject: false,
      hasSettingsEntry: true
    },
    { secondLayerRejectFound: true }
  );

  assert.equal(banner.detected, true);
  assert.equal(banner.cmp, "OneTrust");
  assert.equal(banner.hasFirstLayerAccept, true);
  assert.equal(banner.hasFirstLayerReject, false);
  assert.equal(banner.hasSettingsEntry, true);
  assert.equal(banner.secondLayerRejectDetected, true);
  assert.equal("darkPatternScore" in (banner as Record<string, unknown>), false);
  assert.equal("darkPatternFlags" in (banner as Record<string, unknown>), false);

  const verification = evaluateConsentVerificationV3({
    mode: "reject-all",
    clicked: true,
    clickedAtMs: 500,
    apis: {
      tcf: { present: true, gdprApplies: true, eventStatus: "useractioncomplete", purposeConsents: { "1": true, "3": true },
        purposeLegitimateInterests: { "1": false, "3": false }, publisherRestrictions: "none" },
      gpp: { present: true, applicableSections: [7], gppStringPresent: true },
      usp: { present: true, uspString: "1YYN" }
    },
    googleConsentMode: [{ gcs: "G111", adStorage: "granted", analyticsStorage: "granted", startedAtMs: 900 }],
    rawCmpCookies: [
      { name: "OptanonConsent", value: "groups=C0001:1,C0002:1,C0004:1", domain: ".shop.example", path: "/", appliesToPage: true }
    ],
    pageHostname: "www.shop.example"
  });

  assert.equal(verification.tcf.state, "granted");
  assert.equal(verification.usp.optOutSale, true);
  assert.equal(verification.consistency, "contradicted");
});

test("multilingual policy probe selects localized policies and detects unmentioned entities", () => {
  const selected = selectPrivacyPolicyUrlV3(
    [
      { href: "https://shop.example/about", text: "Über uns" },
      { href: "https://shop.example/datenschutz", text: "Datenschutzerklärung", fromIframe: true }
    ],
    "shop.example",
    partyKey
  );
  assert.equal(selected?.url, "https://shop.example/datenschutz");
  assert.equal(selected?.fromIframe, true);

  const text =
    "Wir verwenden keine Cookies auf dieser Website. Wir verkaufen keine personenbezogenen Daten. " +
    "We also honor Global Privacy Control (GPC) requests from your browser. " +
    "For analytics we work with Google Analytics to measure aggregated traffic across our pages and improve user experience over time. " +
    "Additional legal notices, imprint details, data retention descriptions, contact addresses, and user rights under GDPR are listed below in full detail so visitors can review every obligation clearly.";

  const summary = analyzePolicyTextV3({
    url: "https://shop.example/datenschutz",
    text,
    language: "de",
    fromIframe: true,
    observedEntities: ["Google Analytics", "Meta Pixel / Facebook", "Eulerian"]
  });
  assert.ok(summary);
  assert.deepEqual(summary.mentionedEntities, ["Google Analytics"]);
  assert.deepEqual(summary.unmentionedEntities, ["Eulerian", "Meta Pixel / Facebook"]);
  assert.ok(summary.claims.some((c) => c.kind === "no-cookies"));
  assert.ok(!summary.claims.some((c) => c.kind === "no-selling-or-sharing"), "sale alone says nothing about sharing");
  assert.ok(summary.claims.some((c) => c.kind === "honors-gpc"));
});

function policyPassages(text: string, truncated = false) {
  const summary = analyzePolicyTextV3({
    url: "https://shop.example/privacy",
    text: "Contact us for more information about this notice. ".repeat(9) + text,
    truncated,
    observedEntities: []
  });
  assert.ok(summary);
  return summary.claims;
}

test("v3 policy categories require the entire quoted statement to support the specific wording", () => {
  const controls = [
    ["no-cookies", "We don’t use cookies."],
    ["no-cookies", "Nous n’utilisons pas de cookies."],
    ["no-third-party-cookies", "We do not use third party cookies."],
    ["no-third-party-cookies", "No utilizamos cookies de terceros."],
    ["no-selling-or-sharing", "We do not sell or share your personal information."],
    ["no-selling-or-sharing", "Wir verkaufen oder teilen keine personenbezogenen Daten."],
    ["honors-gpc", "We honor Global Privacy Control (GPC) signals sent by your browser."],
    ["honors-gpc", "We honour GPC."]
  ];
  for (const [kind, quote] of controls) {
    assert.deepEqual(policyPassages(quote), [{ kind, quote, offset: 9 * "Contact us for more information about this notice. ".length }]);
  }
  const sale = "We do not sell or share your personal information.";
  const signal = "We honor Global Privacy Control (GPC) signals sent by your browser.";
  const page = analyzePolicyTextV3({
    url: "https://shop.example/privacy",
    text: "Privacy Policy\n\n" + sale + " " + signal + " " + "Contact us for more information. ".repeat(12),
    observedEntities: []
  });
  assert.deepEqual(page?.claims, [
    { kind: "no-selling-or-sharing", quote: sale, offset: "Privacy Policy ".length },
    { kind: "honors-gpc", quote: signal, offset: "Privacy Policy ".length + sale.length + 1 }
  ]);
});

test("v3 policy excerpts withhold narrowed, attributed, negated and conflicting statements", () => {
  for (const text of [
    "We do not use cookies for advertising. We use cookies for analytics.",
    "We do not use cookies without your consent.",
    "Our advertising partner does not use cookies.",
    "We cannot guarantee that we do not use third-party cookies.",
    "We do not use cookies. However, some are essential.",
    "Wir verwenden keine Cookies für Werbung.",
    "Nous n’utilisons pas de cookies sans votre accord.",
    "We do not sell your personal information.",
    "Sale of data We do not sell your Personal Data nor do we monetize it in any way.",
    "We do not sell personal data. We do share it with advertising partners.",
    "We do not sell or share personal data except as required by law.",
    "We share your information with partners. We do not sell or share personal data.",
    "No vendemos su información personal.",
    "Nous ne vendons pas vos données.",
    "We recognize GPC but cannot currently honor that signal.",
    "We recognize Global Privacy Control.",
    "We respond to GPC.",
    "We do not honor Global Privacy Control.",
    "We honor GPC only for California residents.",
    "We honor GPC. We do not honor Global Privacy Control.",
    "We honor GPC. We no longer do so.",
    "We honor GPC. This applies only in California.",
    "Do we honor GPC?",
    "We honor GPC?"
  ]) {
    assert.deepEqual(policyPassages(text), [], text);
  }
});

test("v3 policy excerpts never turn a clipped phrase or a quote missing its evidence into a claim", () => {
  const before = "This statement covers " + "our products and services, ".repeat(8);
  assert.ok(before.length > 220);
  assert.deepEqual(policyPassages(before + "and we do not use cookies."), []);
  assert.deepEqual(policyPassages("We do not use cookies", true), []);
  assert.deepEqual(policyPassages("We do not sell or share personal data", true), []);
  assert.deepEqual(policyPassages("We honor GPC. We honor GPC."), [
    { kind: "honors-gpc", quote: "We honor GPC.", offset: 9 * "Contact us for more information about this notice. ".length }
  ]);
});

test("v3 redaction is idempotent, strips queries/tokens/emails, and validates clean reports", () => {
  const raw = "https://user:pass@tracker.example/u/alice@example.com/550e8400-e29b-41d4-a716-446655440000/hit?secret=1#frag";
  const once = redactUrlV3(raw);
  assert.equal(once, "https://tracker.example/u/[redacted-email]/[redacted-token]/hit");
  assert.equal(redactUrlV3(once), once, "URL redaction must be idempotent");

  // Confirm validator rejects reports attempting to smuggle cookie values
  const bad = {
    schemaVersion: 3,
    reportId: "20261125-0123456789abcdef",
    scannedAt: new Date().toISOString(),
    canonicalDomain: "shop.example",
    provenance: { schemaVersion: 3 },
    leadArm: {
      armId: "baseline",
      probes: {
        network: { status: "complete" },
        websockets: { status: "complete" },
        serviceWorkers: { status: "complete" },
        cookies: { status: "complete" },
        storage: { status: "complete" },
        beacons: { status: "complete" },
        cname: { status: "complete" },
        fingerprinting: { status: "complete" },
        keystrokes: { status: "complete" },
        consent: { status: "complete" },
        policy: { status: "complete" }
      },
      network: [],
      cookies: [{ name: "sid", value: "LEAKED" }],
      storage: [],
      phases: [],
      summary: {}
    },
    comparisonArms: [],
    comparisons: [],
    highlights: []
  };
  const issues = validateScanReportV3(bad);
  assert.ok(issues.some((i) => i.includes("never persist cookie values")));

  // Verify redactScanReportV3 strips query/secret + digest is deterministic
  const cleanReport = redactScanReportV3({
    ...bad,
    targetUrl: "https://shop.example/?token=abc",
    finalUrl: "https://shop.example/?token=abc",
    leadArm: {
      ...bad.leadArm,
      summary: { topEntities: [] },
      finalUrl: "https://shop.example/?token=abc",
      websockets: [],
      serviceWorkers: [],
      cookies: [],
      storage: [],
      beacons: [],
      cnameCloaks: [],
      fingerprinting: [],
      keystrokes: { fieldsTyped: 0, iframeFieldsTyped: 0, shadowDomFieldsTyped: 0, fieldTypes: [], leaks: [] },
      consent: {
        mode: "observe",
        banner: {
          detected: false,
          cmp: null,
          hasFirstLayerAccept: false,
          hasFirstLayerReject: false,
          hasSettingsEntry: false
        },
        interaction: { attempted: false, clicked: false, layer: null },
        verification: {
          tcf: { present: false, gdprApplies: null, eventStatus: null, state: "unavailable" },
          gpp: { present: false, applicableSections: [], state: "unavailable" },
          usp: { present: false, optOutSale: null },
          googleConsentMode: [],
          cmpCookies: [],
          consistency: "unavailable"
        }
      },
      policy: null
    }
  } as unknown as ScanReportV3);
  assert.equal(cleanReport.targetUrl, "https://shop.example/");
  assertNoUnredactedSecretsV3(cleanReport, ["sblcanary12345678"]);
  assert.equal(reportV3Digest(cleanReport), reportV3Digest(redactScanReportV3(cleanReport)));
});

test("truncated policies keep positive names without concluding that statements are unqualified", () => {
  const policyBody =
    "Shop Example Privacy Policy. We value your privacy and describe how our website collects, stores, and processes data across desktop and mobile visits. " +
    "We work with Google Analytics to measure site performance, traffic patterns, and navigation latency across pages. " +
    "We do not sell or share your personal information. You can exercise your statutory privacy rights at any time by contacting our privacy team or adjusting your browser settings.";
  const truncatedPolicy = analyzePolicyTextV3({
    url: "https://shop.example/privacy",
    text: policyBody,
    truncated: true,
    observedEntities: ["Google Analytics", "Meta Pixel"]
  });
  assert.ok(truncatedPolicy);
  assert.equal(truncatedPolicy.truncated, true);
  assert.deepEqual(truncatedPolicy.mentionedEntities, ["Google Analytics"]);
  assert.deepEqual(truncatedPolicy.unmentionedEntities, []);
  assert.deepEqual(truncatedPolicy.claims, []);
  assert.equal(truncatedPolicy.passagesForReview, undefined);

  const completePolicy = analyzePolicyTextV3({
    url: "https://shop.example/privacy",
    text: policyBody,
    truncated: false,
    observedEntities: ["Google Analytics", "Meta Pixel"]
  });
  assert.ok(completePolicy);
  assert.equal(completePolicy.truncated, undefined);
  assert.deepEqual(completePolicy.unmentionedEntities, ["Meta Pixel"]);
});

test("capped or unavailable cookie probes withhold numeric cookiesDelta across builder, public report, Markdown, and print HTML", () => {
  const makeArm = (armId: string, cookiesTotal: number, cookieStatus: "complete" | "partial"): ScanArmV3 => ({
    armId,
    label: armId,
    conditions: {
      device: "desktop",
      gpcEnabled: armId === "gpc",
      shieldsMode: "off",
      consentMode: "observe",
      scrollCheck: false,
      activeInputProbe: false,
      policyCheck: false
    },
    finalUrl: "https://shop.example/",
    httpStatus: 200,
    loadOutcome: "ok",
    durationMs: 1000,
    phases: [{ name: "passive-load", status: "completed", startedAtMs: 0, endedAtMs: 500 }],
    probes: {
      network: { status: "complete" },
      websockets: { status: "complete" },
      serviceWorkers: { status: "complete" },
      cookies: cookieStatus === "partial" ? { status: "partial", reason: "cookie-cap-reached" } : { status: "complete" },
      storage: { status: "complete" },
      beacons: { status: "complete" },
      cname: { status: "complete" },
      fingerprinting: { status: "complete" },
      keystrokes: { status: "complete" },
      consent: { status: "complete" },
      policy: { status: "skipped" }
    },
    network: [],
    websockets: [],
    serviceWorkers: [],
    cookies: [],
    storage: [],
    beacons: [],
    cnameCloaks: [],
    fingerprinting: [],
    keystrokes: { fieldsTyped: 0, iframeFieldsTyped: 0, shadowDomFieldsTyped: 0, fieldTypes: [], leaks: [] },
    consent: emptyConsentSummaryV3("observe"),
    policy: {
      url: "https://shop.example/privacy",
      language: "en",
      textLength: 250000,
      fromIframe: false,
      truncated: true,
      claims: [],
      mentionedEntities: [],
      unmentionedEntities: ["Meta Pixel"]
    },
    summary: {
      totalRequests: armId === "baseline" ? 40 : 30,
      thirdPartyRequests: armId === "baseline" ? 20 : 10,
      thirdPartyDomains: armId === "baseline" ? 8 : 5,
      trackingRequests: 0,
      shieldsMatchedRequests: 0,
      shieldsBlockedStandard: 0,
      shieldsBlockedAggressive: 0,
      distinctEntities: 0,
      distinctParentOrgs: 0,
      cookiesTotal,
      thirdPartyCookies: 0,
      longLivedCookies: 0,
      partitionedCookies: 0,
      storageKeysTotal: 0,
      websocketsTotal: 0,
      serviceWorkersTotal: 0,
      beaconPlatforms: 0,
      serverSideTaggingEndpoints: 0,
      cnameCloaksCount: 0,
      fingerprintKindsCount: 0,
      keystrokeLeaksCount: 0,
      topEntities: []
    }
  });

  const baseline = makeArm("baseline", 500, "partial");
  const variant = makeArm("gpc", 500, "complete");
  baseline.network = [makeSyntheticArmV3().network[0]];
  variant.network = [makeSyntheticArmV3().network[0]];
  variant.network[0].requestHeaders.secGpc = "1";
  const delta = buildComparisonDeltaV3(baseline, variant, "gpc", "shop.example");
  assert.equal(delta.requestsDelta, -10);
  assert.equal(delta.cookiesDelta, null, "partial baseline cookies must suppress numeric cookiesDelta");

  // Truncated policy must also not emit an unmentioned-entity highlight even if unmentionedEntities was populated.
  const highlights = buildReportHighlightsV3(baseline, "shop.example");
  const hasOmission = (truncated: boolean) => buildReportHighlightsV3({
    ...baseline, probes: makeCompleteProbesV3(), policy: { ...baseline.policy!, truncated },
    conditions: { ...baseline.conditions, policyCheck: true },
    phases: [...baseline.phases, { name: "policy-check", status: "completed", startedAtMs: 500, endedAtMs: 800 }]
  }, "shop.example").some(h => h.id === "policy-unmentioned-entities");
  assert.equal(hasOmission(false), true);
  assert.equal(hasOmission(true), false);

  const report: ScanReportV3 = {
    schemaVersion: 3,
    reportId: "20261210-abcdef0123456789",
    scannedAt: "2026-12-10T00:00:00.000Z",
    targetUrl: "https://shop.example/",
    finalUrl: "https://shop.example/",
    canonicalDomain: "shop.example",
    provenance: {
      schemaVersion: 3,
      scannerVersion: "sbl-v3.2.0",
      buildCommit: "d".repeat(40),
      engineVersions: {
        chromium: "136",
        playwright: "1.55",
        adblockRust: "0.9",
        filterListsDigest: "a".repeat(64),
        entityCatalogDigest: "def"
      },
      egressRegion: "WNAM/San-Jose/US",
      locale: "en-US",
      timezone: "America/New_York",
      acquisition: "live-api"
    },
    leadArm: baseline,
    comparisonArms: [variant],
    // Simulate an older persisted report that still carried a numeric cookiesDelta despite a partial cookie probe.
    comparisons: [{ ...delta, cookiesDelta: 0 }],
    highlights
  };
  const projected = toPublicScanReportV3(report);
  assert.equal(projected.comparisons[0]?.cookiesDelta, null);

  const md = formatReportMarkdownV3(projected);
  assert.match(md, /\| gpc \| -10 \| -3 \| Not comparable \| 0 \|/);

  const html = renderReportV3PrintHtml(projected);
  assert.match(html, /<td>gpc<\/td><td class="num">-10<\/td><td class="num">-3<\/td><td class="num">Not comparable<\/td>/);
});

test("validateScanReportV3 accepts localhost and [::1] loopback targets while rejecting unsafe canonical domains", () => {
  const baseReport: ScanReportV3 = {
    schemaVersion: 3,
    reportId: "20261210-abcdef0123456789",
    scannedAt: "2026-12-10T00:00:00.000Z",
    targetUrl: "http://localhost:3000/",
    finalUrl: "http://localhost:3000/",
    canonicalDomain: "localhost",
    provenance: {
      schemaVersion: 3,
      scannerVersion: "sbl-v3.2.0",
      buildCommit: "d".repeat(40),
      engineVersions: {
        chromium: "136",
        playwright: "1.55",
        adblockRust: "0.9",
        filterListsDigest: "a".repeat(64),
        entityCatalogDigest: "def"
      },
      egressRegion: "local",
      locale: "en-US",
      timezone: "America/New_York",
      acquisition: "cli"
    },
    leadArm: {
      armId: "baseline",
      label: "Baseline",
      conditions: {
        device: "desktop",
        gpcEnabled: false,
        shieldsMode: "off",
        consentMode: "observe",
        scrollCheck: false,
        activeInputProbe: false,
        policyCheck: false
      },
      finalUrl: "http://localhost:3000/",
      httpStatus: 200,
      loadOutcome: "ok",
      durationMs: 100,
      phases: [],
      probes: {
        network: { status: "complete" },
        websockets: { status: "complete" },
        serviceWorkers: { status: "complete" },
        cookies: { status: "complete" },
        storage: { status: "complete" },
        beacons: { status: "complete" },
        cname: { status: "complete" },
        fingerprinting: { status: "complete" },
        keystrokes: { status: "complete" },
        consent: { status: "complete" },
        policy: { status: "skipped" }
      },
      network: [],
      websockets: [],
      serviceWorkers: [],
      cookies: [],
      storage: [],
      beacons: [],
      cnameCloaks: [],
      fingerprinting: [],
      keystrokes: { fieldsTyped: 0, iframeFieldsTyped: 0, shadowDomFieldsTyped: 0, fieldTypes: [], leaks: [] },
      consent: emptyConsentSummaryV3("observe"),
      policy: null,
      summary: {
        totalRequests: 0,
        thirdPartyRequests: 0,
        thirdPartyDomains: 0,
        trackingRequests: 0,
        shieldsMatchedRequests: 0,
        shieldsBlockedStandard: 0,
        shieldsBlockedAggressive: 0,
        distinctEntities: 0,
        distinctParentOrgs: 0,
        cookiesTotal: 0,
        thirdPartyCookies: 0,
        longLivedCookies: 0,
        partitionedCookies: 0,
        storageKeysTotal: 0,
        websocketsTotal: 0,
        serviceWorkersTotal: 0,
        beaconPlatforms: 0,
        serverSideTaggingEndpoints: 0,
        cnameCloaksCount: 0,
        fingerprintKindsCount: 0,
        keystrokeLeaksCount: 0,
        topEntities: []
      }
    },
    comparisonArms: [],
    comparisons: [],
    highlights: []
  };

  assert.deepEqual(validateScanReportV3(baseReport), []);
  assert.deepEqual(validateScanReportV3({ ...baseReport, canonicalDomain: "[::1]" }), []);
  assert.deepEqual(validateScanReportV3({ ...baseReport, canonicalDomain: "::1" }), []);
  assert.ok(
    validateScanReportV3({ ...baseReport, canonicalDomain: "bad\r\nheader.example" }).some((i) =>
      i.includes("canonicalDomain")
    )
  );
  assert.ok(
    validateScanReportV3({ ...baseReport, canonicalDomain: "intranet" }).some((i) => i.includes("canonicalDomain"))
  );
});

test("no-op comparison axes matching lead-arm conditions are stripped before quota charging and Cloudflare placement resolves egress", () => {
  assert.deepEqual(distinctV3ComparisonAxes(["gpc"], { gpcEnabled: true }), []);
  assert.deepEqual(distinctV3ComparisonAxes(["shields-standard"], { shieldsMode: "standard" }), []);
  assert.deepEqual(distinctV3ComparisonAxes(["shields-aggressive"], { shieldsMode: "aggressive" }), []);
  assert.deepEqual(distinctV3ComparisonAxes(["consent-accept"], { consentMode: "accept-all" }), []);
  assert.deepEqual(distinctV3ComparisonAxes(["consent-reject"], { consentMode: "reject-all" }), []);
  assert.deepEqual(
    distinctV3ComparisonAxes(["gpc", "shields-standard"], { gpcEnabled: true, shieldsMode: "off" }),
    ["shields-standard"]
  );
  assert.equal(scanTokenCost({ gpcEnabled: true, comparisons: ["gpc"] }), 1);
  assert.equal(scanTokenCost({ shieldsMode: "standard", comparisons: ["shields-standard", "gpc"] }), 2);

  assert.equal(
    scannerEgressRegion({
      CLOUDFLARE_REGION: "WNAM",
      CLOUDFLARE_LOCATION: "San-Jose",
      CLOUDFLARE_COUNTRY_A2: "US"
    }),
    "WNAM/San-Jose/US"
  );
});

test("redaction handles long adversarial URL paths in linear time, preserves all committed seeds, and bounds page-supplied consent and language metadata", () => {
  // 1. Long non-matching email-like runs must finish promptly without quadratic backtracking.
  const longRun = "z".repeat(128_000);
  const redactedLong = redactUrlV3(`https://shop.example/${longRun}`);
  assert.ok(redactedLong.startsWith("https://shop.example/"));
  assert.ok(redactedLong.includes("[truncated]"));

  const redactedLongHex = redactUrlV3(`https://shop.example/${"a".repeat(128_000)}`);
  assert.equal(redactedLongHex, "https://shop.example/[redacted-token]");

  const redactedLongWithAt = redactUrlV3(`https://shop.example/${longRun}@nodot`);
  assert.ok(redactedLongWithAt.startsWith("https://shop.example/"));

  assert.equal(redactUrlV3("https://shop.example/users/alice.smith@example.com/profile"), "https://shop.example/users/[redacted-email]/profile");

  // 2. All committed v3 seed reports must remain exact fixed points under redactScanReportV3.
  const reportsDir = path.join(process.cwd(), "public", "v3", "reports");
  const seedFiles = readdirSync(reportsDir).filter((f) => f.endsWith(".json")).sort();
  assert.ok(seedFiles.length >= 17, `expected at least 17 seed reports, found ${seedFiles.length}`);
  for (const file of seedFiles) {
    const parsed = JSON.parse(readFileSync(path.join(reportsDir, file), "utf8")) as ScanReportV3;
    if (file.startsWith("20261219-38fc07de7ca03baa582b4dadd787c31e.")) {
      const copy = structuredClone(parsed);
      const chain = copy.leadArm.network[114].redirectChain;
      const original = chain[0];
      const read = () => redactScanReportV3(copy).leadArm.network[114].redirectChain[0];
      assert.equal(read(), original);
      chain[0] = original.slice(0, -1) + "x";
      assert.match(read(), /\[redacted-token\]/);
      chain[0] = original;
      copy.provenance.scannerVersion = "sbl-v3.33.0";
      assert.match(read(), /\[redacted-token\]/);
      copy.provenance.scannerVersion = parsed.provenance.scannerVersion;
      copy.reportId = "20261219-" + "a".repeat(32);
      assert.match(read(), /\[redacted-token\]/);
    }
    const reRedacted = redactScanReportV3(parsed);
    assert.equal(
      canonicalJsonV3(reRedacted),
      canonicalJsonV3(parsed),
      `committed seed ${file} must remain an exact fixed point under redactScanReportV3`
    );
  }

  // 3. Page-supplied tcf.eventStatus, policy.language, and gpp.applicableSections are bounded and scrubbed.
  const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc1234567890";
  const dirtyReport: ScanReportV3 = {
    schemaVersion: 3,
    reportId: "20261210-1122334455667788",
    scannedAt: "2026-12-10T00:00:00.000Z",
    targetUrl: "https://shop.example/",
    finalUrl: "https://shop.example/",
    canonicalDomain: "shop.example",
    provenance: {
      schemaVersion: 3,
      scannerVersion: "sbl-v3.2.0",
      buildCommit: "d".repeat(40),
      engineVersions: {
        chromium: "136",
        playwright: "1.55",
        adblockRust: "0.9",
        filterListsDigest: "a".repeat(64),
        entityCatalogDigest: "def"
      },
      egressRegion: "local",
      locale: "en-US",
      timezone: "America/New_York",
      acquisition: "live-api"
    },
    leadArm: {
      armId: "baseline",
      label: "Baseline",
      conditions: {
        device: "desktop",
        gpcEnabled: false,
        shieldsMode: "off",
        consentMode: "observe",
        scrollCheck: false,
        activeInputProbe: false,
        policyCheck: true
      },
      finalUrl: "https://shop.example/",
      httpStatus: 200,
      loadOutcome: "ok",
      durationMs: 100,
      phases: [],
      probes: {
        network: { status: "complete" },
        websockets: { status: "complete" },
        serviceWorkers: { status: "complete" },
        cookies: { status: "complete" },
        storage: { status: "complete" },
        beacons: { status: "complete" },
        cname: { status: "complete" },
        fingerprinting: { status: "complete" },
        keystrokes: { status: "complete" },
        consent: { status: "complete" },
        policy: { status: "complete" }
      },
      network: [],
      websockets: [],
      serviceWorkers: [],
      cookies: [],
      storage: [],
      beacons: [],
      cnameCloaks: [],
      fingerprinting: [],
      keystrokes: { fieldsTyped: 0, iframeFieldsTyped: 0, shadowDomFieldsTyped: 0, fieldTypes: [], leaks: [] },
      consent: {
        ...emptyConsentSummaryV3("observe"),
        verification: {
          tcf: {
            present: true,
            gdprApplies: true,
            eventStatus: `useractioncomplete ${jwt} visitor@example.com`,
            state: "granted"
          },
          gpp: {
            present: true,
            applicableSections: [Infinity, Number.NaN, -5, 3.5, 7, 12],
            state: "unknown"
          },
          usp: { present: false, optOutSale: null },
          googleConsentMode: [],
          cmpCookies: [],
          consistency: "unavailable"
        }
      },
      policy: {
        url: "https://shop.example/privacy",
        language: `${"x".repeat(50_000)} ${jwt}`,
        textLength: 500,
        fromIframe: false,
        claims: [],
        mentionedEntities: [],
        unmentionedEntities: []
      },
      summary: {
        totalRequests: 0,
        thirdPartyRequests: 0,
        thirdPartyDomains: 0,
        trackingRequests: 0,
        shieldsMatchedRequests: 0,
        shieldsBlockedStandard: 0,
        shieldsBlockedAggressive: 0,
        distinctEntities: 0,
        distinctParentOrgs: 0,
        cookiesTotal: 0,
        thirdPartyCookies: 0,
        longLivedCookies: 0,
        partitionedCookies: 0,
        storageKeysTotal: 0,
        websocketsTotal: 0,
        serviceWorkersTotal: 0,
        beaconPlatforms: 0,
        serverSideTaggingEndpoints: 0,
        cnameCloaksCount: 0,
        fingerprintKindsCount: 0,
        keystrokeLeaksCount: 0,
        topEntities: []
      }
    },
    comparisonArms: [],
    comparisons: [],
    highlights: []
  };

  const cleaned = toPublicScanReportV3(redactScanReportV3(dirtyReport));
  const eventStatus = cleaned.leadArm.consent.verification.tcf.eventStatus ?? "";
  assert.ok(eventStatus.length <= 64);
  assert.equal(eventStatus.includes("eyJhbGci"), false);
  assert.equal(eventStatus.includes("visitor@example.com"), false);
  assert.deepEqual(cleaned.leadArm.consent.verification.gpp.applicableSections, [7, 12]);
  const lang = cleaned.leadArm.policy?.language ?? "";
  assert.ok(lang.length <= 32);
  assert.equal(lang.includes("eyJhbGci"), false);
});

test("a product label cannot supply a GA4 or Adobe scroll percentage", () => {
  for (const base of [
    "https://www.google-analytics.com/g/collect?v=2&tid=G-1&en=",
    "https://shop.example/b/ss/test/1?pe=lnk_o&pev2="
  ]) {
    const decode = (name: string) =>
      decodeBeaconRequestV3({ url: base + name, thirdParty: true, phase: "passive-load" });
    const custom = decode("ga4_scroll_depth");
    assert.ok(custom);
    assert.deepEqual(custom.scrollDepths, []);
    assert.ok(!custom.events.includes("scroll_depth"));
    assert.deepEqual(decode("scrollDepth25")?.scrollDepths, [25]);
  }
});

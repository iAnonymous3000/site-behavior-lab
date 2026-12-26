/**
 * Offline challenge set for the two request decoders. Each case is one
 * independently constructed request or frame, not a site or a browser visit.
 * Expected outcomes come from what the fixture sender put on the wire.
 * Never derive them from the scanner's encodings, catalogs or saved reports.
 */
import { createHash } from "node:crypto";
import { brotliCompressSync, deflateSync, gzipSync } from "node:zlib";
import { summarizeBeaconEventsV3 } from "./v3/probes/beacons";
import {
  buildSentinelEncodingsV3,
  detectKeystrokeLeaksV3,
  type KeystrokePayloadCandidateV3
} from "./v3/probes/keystroke-probe";
import { getContactIdentifierCategoriesV3 } from "./v3/schema";

type Signal = "present" | "absent" | "unknown";
type Detector = "typing" | "beacon" | "contact";
type Group = "control" | "challenge" | "limited";
type Observation = {
  id: string;
  detector: Detector;
  group: Group;
  expected: Signal;
  observed: Signal;
  incompleteInspection?: boolean;
  expectedLabel?: string;
  labels: string[];
};

// Keep both forms of missingness out of the four scored cells. A known
// positive with a partial decode is different from an unlabeled capture.
export function countDetectorCases(cases: readonly Pick<Observation, "expected" | "observed">[]) {
  const counts = {
    total: cases.length, scored: 0,
    truePositive: 0, falsePositive: 0, trueNegative: 0, falseNegative: 0,
    unknownReference: 0, unknownPrediction: 0
  };
  for (const { expected, observed } of cases) {
    if (expected === "unknown") counts.unknownReference++;
    else if (observed === "unknown") counts.unknownPrediction++;
    else {
      counts.scored++;
      if (expected === "present") {
        if (observed === "present") counts.truePositive++;
        else counts.falseNegative++;
      } else {
        if (observed === "present") counts.falsePositive++;
        else counts.trueNegative++;
      }
    }
  }
  return counts;
}

// The two values differ in the final byte. Send adjacent negative controls
// through exactly the same transformations as the positives.
const typed = "sblcanary0123456789abcdef";
const unrelated = "sblcanary0123456789abcdee";
const receiver = "https://collector.example/receive";
type Payload = Pick<KeystrokePayloadCandidateV3, "url"> & Partial<KeystrokePayloadCandidateV3>;

function typingCases(): Observation[] {
  const results: Observation[] = [];
  function send(
    id: string, expected: Signal, payload: Payload, group: Group = "control", cnameTarget?: string, canary = typed,
    expectedLabel?: string
  ) {
    const domain = new URL(payload.url).hostname;
    const candidate: KeystrokePayloadCandidateV3 = {
      domain, registrableDomain: domain, thirdParty: true, phase: "active-input", ...payload
    };
    let incompleteInspection = false;
    const matches = detectKeystrokeLeaksV3(buildSentinelEncodingsV3(canary), [candidate], {
      typedFrameOrigin: "https://shop.example",
      onIncompleteActivePayload: () => { incompleteInspection = true; },
      cloakTargetByHost: cnameTarget ? new Map([[domain, cnameTarget]]) : undefined
    });
    results.push({
      id, detector: "typing", group, expected,
      ...(expectedLabel ? { expectedLabel } : {}),
      // Keep known misses in the scored set even when the report correctly
      // warns that a payload could not be inspected completely.
      incompleteInspection,
      observed: matches.length ? "present" : "absent",
      labels: matches.map((match) => `${match.transport}:${match.encoding}`)
    });
  }

  function pair(id: string, encode: (value: string) => Payload, group: Group = "control", label?: string) {
    send(`${id}-sent`, "present", encode(typed), group, undefined, typed, label);
    send(`${id}-other`, "absent", encode(unrelated), group);
  }

  pair("url", (value) => ({ url: `${receiver}?q=${value}` }));
  pair("email-form", (value) => ({ url: receiver, body: new URLSearchParams({ email: `${value}@example.invalid` }).toString() }));
  pair("beacon", (value) => ({ url: receiver, resourceType: "ping", body: JSON.stringify({ value }) }));
  pair("websocket", (value) => ({ url: "wss://collector.example/socket", isWebSocketFrame: true, body: value }),
    "control", "websocket:plain");
  pair("websocket-binary-gzip", value => ({
    url: "wss://collector.example/socket", isWebSocketFrame: true, isCdpBinaryFrame: true,
    body: gzipSync(JSON.stringify({ email: value + "@example.invalid" })).toString("base64")
  }), "challenge", "websocket:plain-email");
  pair("websocket-opening", value => ({
    url: "wss://collector.example/socket?email=" + encodeURIComponent(value + "@example.invalid"),
    isWebSocketHandshake: true
  }), "challenge", "websocket-url:url-encoded-email");
  // A later frame carries the same socket URL as context, not as a second send.
  send("websocket-frame-after-opening", "absent", {
    url: `wss://collector.example/socket?email=${typed}`, isWebSocketFrame: true, body: "ping"
  }, "challenge");
  pair("hex", (value) => ({ url: receiver, body: Buffer.from(value).toString("hex") }));
  pair("base64", (value) => ({ url: receiver, body: Buffer.from(value).toString("base64") }));
  pair("email-sha256", (value) => ({
    url: receiver, body: createHash("sha256").update(`${value}@example.invalid`).digest("hex")
  }));
  pair("gzip", (value) => ({ url: receiver, body: gzipSync(value), contentEncoding: "gzip" }), "control", "http-body-gzip:plain");
  pair("brotli", (value) => ({ url: receiver, body: brotliCompressSync(value), contentEncoding: "br" }), "control", "http-body-gzip:plain");
  pair("deflate", (value) => ({ url: receiver, body: deflateSync(value), contentEncoding: "deflate" }), "control", "http-body-gzip:plain");

  const sameSite = {
    url: "https://forms.shop.example/save", registrableDomain: "shop.example", body: typed, thirdParty: false
  };
  send("same-site", "absent", sameSite);
  send("cloaked-recipient", "present", sameSite, "control", "collector.example");
  // A base64 envelope shifts byte alignment. An escaped string is still the
  // value a receiver obtains after decoding the request.
  pair("base64-json", (value) => ({
    url: receiver, body: Buffer.from(JSON.stringify({ value })).toString("base64")
  }), "challenge");
  const encodedEmail = (value: string) =>
    Buffer.from(JSON.stringify({ email: value + "@example.invalid" })).toString("base64");
  const form = (value: string) => new URLSearchParams({ v: "1", data: encodedEmail(value) }).toString();
  pair("base64-query-field", value => ({ url: receiver + "?" + form(value) }), "challenge");
  pair("base64-form-field", value => ({
    url: receiver, contentType: "application/x-www-form-urlencoded", body: form(value)
  }), "challenge");
  pair("base64-json-field", value => ({
    url: receiver, contentType: "application/json", body: JSON.stringify({ data: encodedEmail(value) })
  }), "challenge");
  pair("base64-multipart-field", value => ({
    url: receiver, contentType: "multipart/form-data; boundary=fixture",
    body: ['--fixture', 'Content-Disposition: form-data; name="data"', '', encodedEmail(value), '--fixture--', ''].join("\r\n")
  }), "challenge");
  pair("percent-bytes", (value) => ({
    url: receiver + "?q=" + Array.from(Buffer.from(value), (byte: number) => "%" + byte.toString(16)).join("")
  }), "challenge");
  // The usual fixture's email digest uses only letters and digits. Both
  // members of this adjacent pair exercise the distinct '/' and '_' alphabets.
  const hashCanary = "sblcanary0000000000000001";
  for (const [suffix, expected, value] of [
    ["sent", "present", hashCanary], ["other", "absent", "sblcanary0000000000000002"]
  ] as const) {
    const digest = createHash("sha256").update(value + "@example.invalid").digest();
    for (const format of ["base64", "base64url"] as const) {
      const fields = { email_sha256: digest.toString(format) };
      send(`email-sha256-${format}-json-${suffix}`, expected, {
        url: receiver, contentType: "application/json", body: JSON.stringify(fields)
      }, "challenge", undefined, hashCanary);
      send(`email-sha256-${format}-form-${suffix}`, expected, {
        url: receiver, contentType: "application/x-www-form-urlencoded", body: new URLSearchParams(fields).toString()
      }, "challenge", undefined, hashCanary);
    }
  }
  // Keep known sends beyond a capture bound visible as misses, distinct
  // from unscored cases where the fixture does not supply the payload.
  send("late-body", "present", { url: receiver, body: "x".repeat(130_000) + typed }, "limited");
  send("beyond-large-text", "present", { url: receiver, contentType: "text/plain", body: "x".repeat(262_144) + typed }, "limited");
  // Fixed wire sizes, independent of the scanner's current limit. Keep the
  // earlier 256 KiB challenge above so future panels can still compare it.
  for (const bytes of [524_288, 524_289]) {
    pair(`plain-${bytes}`, value => ({
      url: receiver, contentType: "text/plain", body: "x".repeat(bytes - Buffer.byteLength(value)) + value
    }), "limited");
  }
  send("missing-body", "unknown", { url: receiver, body: null, incompleteBody: true }, "limited");
  return results;
}

const metaUrl = "https://www.facebook.com/tr/";
const adobeCollect = "https://edge.adobedc.net/ee/v2/collect?datastreamId=fixture";
const multipartType = "multipart/form-data; boundary=fixture";
const nestedLink = "https://shop.example/?v=1&ev=Lead&ud[ph]=fixture-phone&source=page";

function multipartBody(fields: Record<string, string>) {
  const parts = Object.entries(fields).map(([key, value]) =>
    `--fixture\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`);
  return parts.join("") + "--fixture--\r\n";
}

function beaconCases(): Observation[] {
  // The sender stipulates a protocol and event independently of the decoder.
  // null denotes an ordinary resource with no event. Missing evidence has its
  // own row. Domain names are inert strings, never destinations for I/O.
  type Message = [id: string, event: string | null, url: string, body?: string, contentType?: string, method?: string];
  const controls: Message[] = [
    ["ga4-query", "ga4:page_view", "https://www.google-analytics.com/g/collect?v=2&tid=G-123&en=page_view"],
    ["ga4-proxy", "ga4:purchase", "https://shop.example/g/collect?v=2&tid=G-123", "en=purchase"],
    ["meta-query", "meta-pixel:Purchase", "https://www.facebook.com/tr/?id=123&ev=Purchase"],
    ["meta-form", "meta-pixel:Purchase", "https://www.facebook.com/tr/", "id=123&ev=Purchase"],
    ["meta-proxy", "meta-pixel:Purchase", "https://shop.example/tr/?id=123&ev=Purchase"],
    ["tiktok-json", "tiktok-pixel:AddToCart", "https://analytics.tiktok.com/api/v2/pixel", '{"event":"AddToCart"}'],
    ["tiktok-proxy", "tiktok-pixel:AddToCart", "https://shop.example/api/v2/pixel", '{"batch":[{"event":"AddToCart"}]}'],
    ["x-order", "x-adsct:Purchase", "https://analytics.twitter.com/i/adsct?tw_order_quantity=1"],
    ["linkedin", "linkedin-insight:Conversion", "https://px.ads.linkedin.com/collect/?pid=123&conversionId=456"],
    ["reddit", "reddit-pixel:Purchase", "https://alb.reddit.com/rp.gif?event=Purchase"],
    ["static-image", null, "https://shop.example/logo.gif?event=Purchase"],
    ["wrong-version", null, "https://shop.example/g/collect?v=1&en=page_view"],
    ["translated-path", null, "https://shop.example/tr/products?id=123"],
    ["similar-host", null, "https://analytics.twitter.com.example/i/adsct?tw_order_quantity=1"],
    ["similar-path", null, "https://shop.example/collections/summer"],
    ["unrelated-json", null, "https://shop.example/api/v2/cart", '{"event":"AddToCart"}'],
    ["library", null, "https://www.facebook.com/assets/client.js"]
  ];
  const challenges: Message[] = [
    ["ga4-preflight", null, "https://shop.example/g/collect?v=2&tid=G-123&en=purchase", undefined, undefined, "OPTIONS"],
    ["segment-preflight", null, "https://api.segment.io/v1/identify", undefined, undefined, "OPTIONS"],
    ["adobe-docs", null, "https://shop.example/docs/b/ss/tutorial"],
    ["adobe-classic", "adobe-classic:page_view", "https://shop.example/b/ss/store/1/JS-2.22.0/s1"],
    ["clarity-stylesheet", null, "https://www.clarity.ms/collection.css"],
    ["clarity-collect", "clarity-collect:session_replay_batch", "https://c.clarity.ms/collect", "sample"],
    ["mixpanel-guide", null, "https://api.mixpanel.com/tracking-guide"],
    ["mixpanel-track", "mixpanel:page_view", "https://api.mixpanel.com/track/", '{"event":"Page View"}'],
    ["posthog-enterprise", null, "https://posthog.com/enterprise"],
    ["posthog-proxy-settings", null, "https://shop.example/capture-settings", '{"api_key":"phc_fixture","event":"$pageview"}'],
    ["posthog-proxy", "posthog:page_view", "https://shop.example/capture/", '{"api_key":"phc_fixture","event":"$pageview"}'],
    ["pinterest-library", null, "https://ct.pinterest.com/v3.js"],
    ["pinterest-tag", "pinterest-tag:checkout", "https://ct.pinterest.com/v3/?event=checkout"],
    ["bing-help", null, "https://bat.bing.com/action/help"],
    ["bing-uet", "bing-uet:PageLoad", "https://bat.bing.com/action/0?ti=123&evt=pageLoad"],
    ["amplitude-home", null, "https://amplitude.com/"],
    ["amplitude-empty", null, "https://shop.example/2/httpapi", '{"events":[]}'],
    ["amplitude-proxy", "amplitude:page_view", "https://shop.example/2/httpapi", '{"events":[{"event_type":"page_view"}]}'],
    ["segment-empty", null, "https://shop.example/v1/batch", '{"batch":[]}'],
    ["segment-batch", "segment:identify", "https://shop.example/v1/batch", '{"batch":[{"type":"identify","anonymousId":"a"}]}'],
    ["google-library", null, "https://www.googleadservices.com/pagead/conversion.js"],
    ["google-async-library", null, "https://www.googleadservices.com/pagead/conversion_async.js"],
    ["google-conversion", "google-ads:Conversion", "https://www.googleadservices.com/pagead/conversion/123/?label=Lead"],
    ["google-viewthrough", "google-ads", "https://googleads.g.doubleclick.net/pagead/viewthroughconversion/123/"],
    ["google-remarketing", "google-ads:Remarketing request", "https://www.google.com/rmkt/collect/123/", undefined, undefined, "POST"],
    ["google-user-list", "google-ads:User list request", "https://www.google.com/pagead/1p-user-list/123/?label=demo"],
    ["google-remarketing-preflight", null, "https://www.google.com/rmkt/collect/123/", undefined, undefined, "OPTIONS"],
    ["google-user-list-asset", null, "https://www.google.com/pagead/1p-user-list/123.js"],
    ["adobe-collect", "adobe-web-sdk:page_view", adobeCollect,
      '{"events":[{"xdm":{"eventType":"web.webpagedetails.pageViews"}}]}'],
    ["adobe-preflight", null, "https://edge.adobedc.net/ee/v2/interact", undefined, undefined, "OPTIONS"],
    ["unrelated-collect", null, "https://shop.example/ee/v2/collect", '{"events":[{"name":"open"}]}'],
    ["pixel-settings", null, "https://shop.example/api/v2/pixel-settings", '{"user":{"email":"fixture@example.invalid"}}'],
    ["pixel-no-event", null, "https://shop.example/api/v2/pixel", '{"viewMode":"compact"}'],
    ["segment-identify", "segment:identify", "https://api.segment.io/v1/identify", '{"anonymousId":"fixture","traits":{}}'],
    ["segment-page", "segment:page", "https://api.segment.io/v1/page", '{"anonymousId":"fixture","name":"Home"}'],
    ["meta-proxy-form", "meta-pixel:Purchase", "https://shop.example/tr/", "id=123&ev=Purchase"],
    ["meta-multipart", "meta-pixel:Purchase", metaUrl, multipartBody({ id: "123", ev: "Purchase" }), multipartType],
    ["meta-multipart-link", "meta-pixel:Purchase", metaUrl,
      multipartBody({ id: "123", ev: "Purchase", dl: nestedLink }), multipartType],
    ["linkedin-collection", null, "https://www.linkedin.com/collections/reading"],
    ["x-help", null, "https://analytics.twitter.com/i/adsct-help.html"],
    ["snap-form", "snap-pixel:PURCHASE", "https://tr.snapchat.com/p", "ev=PURCHASE"],
    ["reddit-backup", null, "https://alb.reddit.com/rp.gif.txt"]
  ];
  function observe([id, event, url, postData, contentType, method]: Message, group: Group, unknown = false): Observation {
    const rows = summarizeBeaconEventsV3([{
      url, postData, method: method ?? (postData ? "POST" : "GET"),
      contentType: contentType ?? (!postData ? null : postData.startsWith("{") ? "application/json" : "application/x-www-form-urlencoded"),
      phase: "passive-load", thirdParty: new URL(url).hostname !== "shop.example"
    }]);
    // A complete endpoint match is a positive even without a named
    // event. Keep its format distinct from a claimed event or purpose.
    const labels = rows.flatMap(row => row.events.length
      ? row.events.map(name => `${row.format}:${name}`)
      : row.complete ? [row.format] : []);
    return {
      id, detector: "beacon", group,
      expected: unknown ? "unknown" : event ? "present" : "absent",
      ...(event ? { expectedLabel: event } : {}),
      observed: labels.length ? "present" : rows.length ? "unknown" : "absent",
      labels
    };
  }
  return [
    ...controls.map((fixture) => observe(fixture, "control")),
    ...challenges.map((fixture) => observe(fixture, "challenge")),
    observe(["over-limit", "ga4:purchase", "https://shop.example/g/collect?v=2&tid=G-123", "p=" + "x".repeat(65_000) + "&en=purchase"], "limited"),
    observe(["truncated-json", null, "https://analytics.tiktok.com/api/v2/pixel", '{"event":'], "limited", true)
  ];
}

// Event recognition alone does not show whether a contact field was populated.
// Use the same event in each pair, varying only the sender's field value.
function contactCases(): Observation[] {
  const results: Observation[] = [];
  function observe(
    id: string, expected: "present" | "absent", category: string, url: string, postData: string, contentType: string
  ) {
    const rows = summarizeBeaconEventsV3([{
      url, method: "POST", postData, contentType, phase: "passive-load", thirdParty: true
    }]);
    const labels = rows.flatMap(row => getContactIdentifierCategoriesV3(row.identifierCategories));
    results.push({
      id, detector: "contact", group: "challenge", expected,
      ...(expected === "present" ? { expectedLabel: category } : {}),
      observed: labels.length ? "present" : rows.length && rows.every(row => row.complete) ? "absent" : "unknown",
      labels
    });
  }
  function pair(id: string, url: string, message: (value: string) => unknown, category: "email" | "name" | "address" = "email") {
    const sample = { email: "fixture@example.invalid", name: "Taylor", address: "1 Example Lane" }[category];
    for (const [expected, value] of [["present", sample], ["absent", "  "]] as const) {
      observe(id + "-" + expected, expected, category, url, JSON.stringify(message(value)), "application/json");
    }
  }
  const ga4 = "https://www.google-analytics.com/g/collect?v=2&tid=G-123";
  observe("ga4-event-email", "present", "email", ga4 + "&en=sign_up&ep.email=fixture%40example.invalid", "", "text/plain");
  observe("ga4-property-email", "present", "email", ga4, "en=page_view\nen=sign_up&up.email=fixture%40example.invalid", "text/plain");
  observe("ga4-blank", "absent", "email", ga4, "en=sign_up&up.email=%20&ep.email=", "text/plain");
  observe("ga4-preference", "absent", "email", ga4, "en=sign_up&ep.email_opt_in=true", "text/plain");
  for (const [id, url, event] of [
    ["ads", "https://www.google.com/pagead/1p-conversion/123/", "label=Lead"],
    ["x", "https://analytics.twitter.com/i/adsct", "tw_order_quantity=1"],
    ["linkedin", "https://px.ads.linkedin.com/collect/", "conversionId=456"],
    ["snap", "https://tr.snapchat.com/p", "ev=PURCHASE"],
    ["pinterest", "https://ct.pinterest.com/v3/", "event=checkout"],
    ["bing", "https://bat.bing.com/action/0", "evt=pageLoad"],
    ["reddit", "https://alb.reddit.com/rp.gif", "event=Lead"]
  ]) {
    const format = "application/x-www-form-urlencoded";
    observe(id + "-form-email", "present", "email", url, event + "&email=fixture%40example.invalid", format);
    observe(id + "-form-blank", "absent", "email", url, event + "&email=%20&email_opt_in=true", format);
  }
  pair("adobe-identity", "https://edge.adobedc.net/ee/v1/interact", email => ({
    events: [{ xdm: { identityMap: { email: [{ id: email, authenticatedState: "ambiguous" }] } } }]
  }));
  pair("adobe-collect-identity", adobeCollect, email => ({
    events: [{ xdm: { eventType: "web.webpagedetails.pageViews", identityMap: { email: [{ id: email }] } } }]
  }));
  pair("segment-array", "https://api.segment.io/v1/i", email => ({ traits: { email: [null, email] } }));
  pair("segment-name", "https://api.segment.io/v1/identify", firstName => ({
    anonymousId: "fixture", traits: { firstName }
  }), "name");
  pair("segment-street", "https://api.segment.io/v1/identify", street => ({
    anonymousId: "fixture", traits: { address: { street } }
  }), "address");
  for (const operation of ["$set", "$setOnce"]) {
    pair("amplitude-" + operation.slice(1), "https://api2.amplitude.com/2/httpapi", email => ({
      api_key: "fixture", events: [{ event_type: "$identify", user_id: "fixture", user_properties: { [operation]: { email } } }]
    }));
  }
  pair("mixpanel-profile", "https://api.mixpanel.com/engage", email => [{ $set: { $email: email } }]);
  pair("posthog-profile", "https://us.i.posthog.com/capture/", email => ({
    event: "$identify", properties: { $set: { email } }
  }));
  const event = { id: "456", ev: "PageView" };
  observe("meta-multipart-email", "present", "email", metaUrl,
    multipartBody({ ...event, "ud[em]": "fixture@example.invalid" }), multipartType);
  observe("meta-multipart-blank", "absent", "email", metaUrl,
    multipartBody({ ...event, "ud[em]": "  " }), multipartType);
  observe("meta-multipart-nested-link", "absent", "email", metaUrl,
    multipartBody({ ...event, dl: nestedLink }), multipartType);
  return results;
}

export function evaluateV3Detectors() {
  const cases = [...typingCases(), ...beaconCases(), ...contactCases()];
  const summaries = (["typing", "beacon", "contact"] as const).map((detector) => {
    const rows = cases.filter((row) => row.detector === detector);
    return {
      detector,
      counts: countDetectorCases(rows),
      groups: (["control", "challenge", "limited"] as const).map((group) => ({
        group, ...countDetectorCases(rows.filter((row) => row.group === group))
      })),
      wrongLabels: rows.filter((row) =>
        row.expectedLabel && row.observed === "present" && (row.labels.length !== 1 || row.labels[0] !== row.expectedLabel)
      ).map((row) => row.id)
    };
  });
  return {
    scope: "Offline constructed requests only. No browser, delivery observation, human labels or site population estimates.",
    typing: "Does a synthetic typed value reach an external recipient in the supplied payload, including an assigned CNAME target?",
    beacon: "Was the request classified as analytics or advertising? Event label agreement is checked separately.",
    contact: "Does a recognized analytics message contain the expected populated contact field?",
    scoring: "Each request counts once. Unknown reference takes precedence over unknown prediction. Limited cases are reported separately.",
    summaries,
    cases
  };
}

if (require.main === module) {
  console.log(JSON.stringify(evaluateV3Detectors(), null, 2));
}

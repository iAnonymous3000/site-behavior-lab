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
  const encodings = buildSentinelEncodingsV3(typed);
  function send(id: string, expected: Signal, payload: Payload, group: Group = "control", cnameTarget?: string) {
    const domain = new URL(payload.url).hostname;
    const candidate: KeystrokePayloadCandidateV3 = {
      domain, registrableDomain: domain, thirdParty: true, phase: "active-input", ...payload
    };
    let incompleteInspection = false;
    const matches = detectKeystrokeLeaksV3(encodings, [candidate], {
      typedFrameOrigin: "https://shop.example",
      onIncompleteActivePayload: () => { incompleteInspection = true; },
      cloakTargetByHost: cnameTarget ? new Map([[domain, cnameTarget]]) : undefined
    });
    results.push({
      id, detector: "typing", group, expected,
      // Keep known misses in the scored set even when the report correctly
      // warns that a payload could not be inspected completely.
      incompleteInspection,
      observed: matches.length ? "present" : "absent",
      labels: matches.map((match) => `${match.transport}:${match.encoding}`)
    });
  }

  function pair(id: string, encode: (value: string) => Payload, group: Group = "control") {
    send(`${id}-sent`, "present", encode(typed), group);
    send(`${id}-other`, "absent", encode(unrelated), group);
  }

  pair("url", (value) => ({ url: `${receiver}?q=${value}` }));
  pair("email-form", (value) => ({ url: receiver, body: new URLSearchParams({ email: `${value}@example.invalid` }).toString() }));
  pair("beacon", (value) => ({ url: receiver, resourceType: "ping", body: JSON.stringify({ value }) }));
  pair("websocket", (value) => ({ url: "wss://collector.example/socket", isWebSocketFrame: true, body: value }));
  pair("hex", (value) => ({ url: receiver, body: Buffer.from(value).toString("hex") }));
  pair("base64", (value) => ({ url: receiver, body: Buffer.from(value).toString("base64") }));
  pair("email-sha256", (value) => ({
    url: receiver, body: createHash("sha256").update(`${value}@example.invalid`).digest("hex")
  }));
  pair("gzip", (value) => ({ url: receiver, body: gzipSync(value), contentEncoding: "gzip" }));
  pair("brotli", (value) => ({ url: receiver, body: brotliCompressSync(value), contentEncoding: "br" }));
  pair("deflate", (value) => ({ url: receiver, body: deflateSync(value), contentEncoding: "deflate" }));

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
  const form = (value: string) => new URLSearchParams({
    v: "1", data: Buffer.from(JSON.stringify({ email: value + "@example.invalid" })).toString("base64")
  }).toString();
  pair("base64-query-field", value => ({ url: receiver + "?" + form(value) }), "challenge");
  pair("base64-form-field", value => ({
    url: receiver, contentType: "application/x-www-form-urlencoded", body: form(value)
  }), "challenge");
  pair("percent-bytes", (value) => ({
    url: receiver + "?q=" + Array.from(Buffer.from(value), (byte: number) => "%" + byte.toString(16)).join("")
  }), "challenge");
  // Keep known sends beyond a capture bound visible as misses, distinct
  // from unscored cases where the fixture does not supply the payload.
  send("late-body", "present", { url: receiver, body: "x".repeat(130_000) + typed }, "limited");
  send("missing-body", "unknown", { url: receiver, body: null, incompleteBody: true }, "limited");
  return results;
}

function beaconCases(): Observation[] {
  // The sender stipulates a protocol and event independently of the decoder.
  // null denotes an ordinary resource with no event. Missing evidence has its
  // own row. Domain names are inert strings, never destinations for I/O.
  type Message = [id: string, event: string | null, url: string, body?: string];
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
    ["meta-proxy-form", "meta-pixel:Purchase", "https://shop.example/tr/", "id=123&ev=Purchase"],
    ["linkedin-collection", null, "https://www.linkedin.com/collections/reading"],
    ["x-help", null, "https://analytics.twitter.com/i/adsct-help.html"],
    ["reddit-backup", null, "https://alb.reddit.com/rp.gif.txt"]
  ];
  function observe([id, event, url, postData]: Message, group: Group, unknown = false): Observation {
    const rows = summarizeBeaconEventsV3([{
      url, postData, method: postData ? "POST" : "GET",
      contentType: !postData ? null : postData.startsWith("{") ? "application/json" : "application/x-www-form-urlencoded",
      phase: "passive-load", thirdParty: new URL(url).hostname !== "shop.example"
    }]);
    const labels = rows.flatMap((row) => row.events.map((name) => `${row.format}:${name}`));
    return {
      id, detector: "beacon", group,
      expected: unknown ? "unknown" : event ? "present" : "absent",
      ...(event ? { expectedLabel: event } : {}),
      observed: labels.length ? "present" : rows.some((row) => !row.complete) ? "unknown" : "absent",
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
  function pair(id: string, url: string, message: (email: string) => unknown) {
    for (const [expected, email] of [["present", "fixture@example.invalid"], ["absent", "  "]] as const) {
      const rows = summarizeBeaconEventsV3([{
        url, method: "POST", postData: JSON.stringify(message(email)),
        contentType: "application/json", phase: "passive-load", thirdParty: true
      }]);
      const labels = rows.flatMap(row => row.identifierCategories);
      results.push({
        id: id + "-" + expected, detector: "contact", group: "challenge", expected,
        ...(expected === "present" ? { expectedLabel: "email" } : {}),
        observed: labels.length ? "present" : rows.length && rows.every(row => row.complete) ? "absent" : "unknown",
        labels
      });
    }
  }
  pair("adobe-identity", "https://edge.adobedc.net/ee/v1/interact", email => ({
    events: [{ xdm: { identityMap: { email: [{ id: email, authenticatedState: "ambiguous" }] } } }]
  }));
  pair("segment-array", "https://api.segment.io/v1/i", email => ({ traits: { email: [null, email] } }));
  pair("mixpanel-profile", "https://api.mixpanel.com/engage", email => [{ $set: { $email: email } }]);
  pair("posthog-profile", "https://us.i.posthog.com/capture/", email => ({
    event: "$identify", properties: { $set: { email } }
  }));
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
        row.expectedLabel && row.observed === "present" && !row.labels.includes(row.expectedLabel)
      ).map((row) => row.id)
    };
  });
  return {
    scope: "Offline constructed requests only. No browser, delivery observation, human labels or site population estimates.",
    typing: "Does a synthetic typed value reach an external recipient in the supplied payload, including an assigned CNAME target?",
    beacon: "Does the request carry an analytics or advertising event? Event label agreement is checked separately.",
    contact: "Does a recognized analytics message contain a populated email field?",
    scoring: "Each request counts once. Unknown reference takes precedence over unknown prediction. Limited cases are reported separately.",
    summaries,
    cases
  };
}

if (require.main === module) {
  console.log(JSON.stringify(evaluateV3Detectors(), null, 2));
}

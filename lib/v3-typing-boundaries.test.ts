import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { partyKey } from "./domain-utils";
import { makeSyntheticReportV3 } from "./v3-test-fixtures";
import { MAX_TRANSIENT_BODY_CHARS } from "./v3/capture-limits";
import { evaluatePolicyGatesV3 } from "./v3/cli/formatters";
import { runCnameProbeV3 } from "./v3/probes/cname-probe";
import { MAX_INSPECTED_CHARS, type KeystrokePayloadCandidateV3 } from "./v3/probes/keystroke-probe";
import { detectTypedTransmissionsV3 } from "./v3/scanner/typing-phase";

const frame = { origin: "https://shop.example", canary: "sblcanary0123456789abcdef" };
const recipient: KeystrokePayloadCandidateV3 = {
  domain: "tracker.example", registrableDomain: "tracker.example",
  url: "https://tracker.example/send", thirdParty: true, phase: "active-input"
};
const gap = { status: "partial", reason: "payload-inspection-incomplete" };

function parameterEnvelope(format: "base64" | "base64url", value = frame.canary) {
  return Buffer.from(JSON.stringify({ email: value + "@example.invalid", meta: "???~~~" })).toString(format);
}

test("complete query and form envelopes prove exact canary bytes without storing values or duplicating sends", () => {
  for (const format of ["base64", "base64url"] as const) {
    const encoded = parameterEnvelope(format);
    const escaped = encodeURIComponent(encoded).replace(/[a-z]/g, c => "%" + c.charCodeAt(0).toString(16));
    const pairs = `empty=&data=${escaped}&data=${encodeURIComponent(encoded)}`;
    const url = recipient.url + "?" + pairs;
    for (const [candidate, transport] of [
      [{ ...recipient, url }, "http-url"],
      [{ ...recipient, body: pairs }, "http-body"],
      [{ ...recipient, body: gzipSync(pairs), contentEncoding: "gzip" }, "http-body-gzip"],
      [{ ...recipient, body: pairs, resourceType: "ping" }, "beacon"]
    ] as const) {
      const leaks = detectTypedTransmissionsV3([frame], [candidate], {
        cloakTargetByHost: new Map(), unresolvedHosts: new Set()
      }, makeSyntheticReportV3().leadArm.probes);
      assert.deepEqual(leaks.map(l => [l.transport, l.encoding, l.additionalMatches]), [[transport, format, undefined]]);
      assert.ok(!JSON.stringify(leaks).includes(encoded));
    }
    const both = { ...recipient, url, body: pairs };
    assert.deepEqual(inspect([both]).recipients, [recipient.domain]);
    assert.deepEqual(inspect([both, { ...both }]).recipients, [recipient.domain, recipient.domain]);
  }
});

test("parameter inspection rejects malformed, nested and unrelated data and keeps delivery checks", () => {
  const encoded = parameterEnvelope("base64");
  const query = (value: string) => ({ ...recipient, url: recipient.url + "?data=" + value });
  const direct = Buffer.from(frame.canary + "@example.invalid").toString("base64");
  assert.equal(inspect([query(encodeURIComponent(direct))]).gate, "policy-violation");
  for (const ignored of [
    encodeURIComponent(encoded) + "!", encodeURIComponent(encoded) + "=", encodeURIComponent(encoded) + "%",
    encodeURIComponent(parameterEnvelope("base64", frame.canary.slice(0, -1))),
    Buffer.from(encoded).toString("base64"), encodeURIComponent(encodeURIComponent(encoded)),
    "X" + direct, direct + "!", direct + "=", "prefix%26data%3D" + direct
  ]) {
    assert.equal(inspect([query(ignored), { ...recipient, body: "data=" + ignored }]).gate, "pass");
  }
  const valid = query(encodeURIComponent(encoded));
  assert.equal(inspect([{ ...valid, dispatchUnconfirmed: true }]).coverage.reason, "typing-dispatch-unconfirmed");
  assert.equal(inspect([{ ...valid, thirdParty: false }]).gate, "pass");
  assert.equal(inspect([{ ...valid, thirdParty: false }], new Set([recipient.domain])).coverage.reason,
    "typing-cname-unresolved");
  assert.equal(inspect([{ ...recipient, url: "https://clients1.google.com/complete/search?q=" + direct }]).gate, "pass");
  assert.equal(inspect([{ ...recipient, url: recipient.url + "#?data=" + direct }]).gate, "pass");
  assert.equal(inspect([{ ...recipient, body: "data=" + encodeURIComponent(encoded), contentType: "application/json" }]).gate, "pass");
});

test("a clipped final parameter is inconclusive while an earlier complete parameter remains visible", () => {
  const encoded = parameterEnvelope("base64url");
  for (const [prefix, limit] of [["x=", MAX_TRANSIENT_BODY_CHARS], [recipient.url + "?x=", MAX_INSPECTED_CHARS]] as const) {
    const candidate = (message: string) => prefix === "x=" ? { ...recipient, body: message } : { ...recipient, url: message };
    const capped = prefix + ".".repeat(limit - prefix.length - encoded.length - 6) + "&data=" + encoded;
    assert.deepEqual(inspect([candidate(capped)]), { coverage: gap, recipients: [], gate: "insufficient-evidence" });
    const complete = prefix + encoded + "&pad=" + ".".repeat(limit);
    assert.deepEqual(inspect([candidate(complete)]).recipients, [recipient.domain]);
  }
  const incomplete = { ...recipient, body: "data=" + encoded, incompleteBody: true };
  assert.equal(inspect([incomplete]).gate, "insufficient-evidence");
  assert.equal(inspect([{ ...incomplete, url: recipient.url + "?data=" + encoded }]).gate, "policy-violation");
});

function inspect(candidates: KeystrokePayloadCandidateV3[], unresolvedHosts = new Set<string>()) {
  const report = makeSyntheticReportV3();
  const arm = report.leadArm;
  const leaks = detectTypedTransmissionsV3([frame], candidates, {
    cloakTargetByHost: new Map(), unresolvedHosts
  }, arm.probes);
  arm.keystrokes.leaks = leaks;
  arm.summary.keystrokeLeaksCount = leaks.length;
  const [decision] = evaluatePolicyGatesV3(report, null, ["keystrokes"]).decisions;
  return { coverage: arm.probes.keystrokes, recipients: leaks.map(l => l.domain), gate: decision.kind };
}

// The leading byte shifts the value out of alignment with its standalone Base64 encoding.
function envelope(length: number, value = frame.canary) {
  return Buffer.from(("x" + value).padEnd(length * 3 / 4, ".")).toString("base64");
}

for (const transport of ["POST", "WebSocket", "gzip"] as const) {
  test(`a withheld ${transport} envelope at the exact limit cannot pass the typing gate`, () => {
    const limit = transport === "gzip" ? MAX_INSPECTED_CHARS : MAX_TRANSIENT_BODY_CHARS;
    function send(body: string): KeystrokePayloadCandidateV3 {
      if (transport === "gzip") return { ...recipient, body: gzipSync(body), contentEncoding: "gzip" };
      if (transport === "WebSocket") return { ...recipient, body, isWebSocketFrame: true };
      return { ...recipient, body };
    }
    const capped = send(envelope(limit));
    assert.deepEqual(inspect([capped]), { coverage: gap, recipients: [], gate: "insufficient-evidence" });
    const hit = send(envelope(limit - 4));
    assert.deepEqual(inspect([{ ...hit, incompleteBody: true }]), {
      coverage: gap, recipients: [], gate: "insufficient-evidence"
    });
    assert.deepEqual(inspect([hit, capped]), {
      coverage: gap, recipients: [recipient.domain], gate: "policy-violation"
    });
    const unrelated = send(envelope(limit, "sblcanary0123456789abcdee"));
    assert.deepEqual(inspect([unrelated, { ...capped, phase: "passive-load" }]), {
      coverage: { status: "complete" }, recipients: [], gate: "pass"
    });
  });
}

for (const lookup of ["fails", "is omitted"] as const) {
  test(`an unread body stays inconclusive when the CNAME lookup ${lookup}`, async () => {
    const domain = "checkout.shop.example";
    const request = { ...makeSyntheticReportV3().leadArm.network[0], domain, url: `https://${domain}/send` };
    const { unresolvedHosts } = await runCnameProbeV3([request], "shop.example", {
      registrableDomain: partyKey,
      maxHosts: lookup === "fails" ? 1 : 0,
      resolveCnameChain: async () => ({ chain: [], terminated: false })
    });
    assert.ok(unresolvedHosts.has(domain));
    const alias = { ...recipient, domain, url: request.url, registrableDomain: "shop.example", thirdParty: false };
    const missing = { ...alias, incompleteBody: true };
    assert.deepEqual(inspect([missing], unresolvedHosts), {
      coverage: gap, recipients: [], gate: "insufficient-evidence"
    });
    assert.deepEqual(inspect([{ ...alias, body: "unrelated" }], unresolvedHosts), {
      coverage: { status: "complete" }, recipients: [], gate: "pass"
    });
    assert.equal(inspect([missing]).gate, "pass");
    const matchingUrl = { ...missing, url: `${request.url}?q=${frame.canary}` };
    assert.equal(inspect([matchingUrl], unresolvedHosts).coverage.reason, "typing-cname-unresolved");
  });
}

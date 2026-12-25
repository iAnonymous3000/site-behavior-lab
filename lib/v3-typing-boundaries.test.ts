import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { test } from "node:test";
import { gzipSync, deflateSync, deflateRawSync, brotliCompressSync } from "node:zlib";
import { partyKey } from "./domain-utils";
import { makeSyntheticReportV3 } from "./v3-test-fixtures";
import { MAX_TRANSIENT_BODY_CHARS } from "./v3/capture-limits";
import { evaluatePolicyGatesV3 } from "./v3/cli/formatters";
import { runCnameProbeV3 } from "./v3/probes/cname-probe";
import { MAX_INSPECTED_CHARS, MAX_TYPING_FIELD_CHECKS_V3, type KeystrokePayloadCandidateV3 } from "./v3/probes/keystroke-probe";
import { detectTypedTransmissionsV3 } from "./v3/scanner/typing-phase";

const frame = { origin: "https://shop.example", canary: "sblcanary0123456789abcdef" };
const recipient: KeystrokePayloadCandidateV3 = {
  domain: "tracker.example", registrableDomain: "tracker.example",
  url: "https://tracker.example/send", thirdParty: true, phase: "active-input"
};
const gap = { status: "partial", reason: "payload-inspection-incomplete" };

test("complete SHA-256 values in either Base64 alphabet count once per send without exposing the digest", async () => {
  // Both digests use '/' in standard Base64 and '_' in its URL-safe equivalent.
  const typed = { ...frame, canary: "sblcanary0000000000000001" };
  for (const suffix of ["", "-email"]) {
    const input = typed.canary + (suffix ? "@example.invalid" : "");
    const digest = await webcrypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
    const standard = btoa(String.fromCharCode(...new Uint8Array(digest)));
    const safe = standard.replaceAll("+", "-").replaceAll("/", "_");
    assert.notEqual(standard, safe);
    for (const value of [standard, safe, standard.slice(0, -1), safe.slice(0, -1)]) {
      const encoding = `sha256-${value.includes("_") ? "base64url" : "base64"}${suffix}`;
      const json = JSON.stringify({ hash: value, repeated: [value] });
      const form = new URLSearchParams({ hash: value, copy: value }).toString();
      for (const [candidate, transport] of [
        [{ ...recipient, body: json, contentType: "application/json" }, "http-body"],
        [{ ...recipient, body: form, contentType: "application/x-www-form-urlencoded" }, "http-body"],
        [{ ...recipient, url: recipient.url + "?" + form }, "http-url"],
        [{ ...recipient, body: gzipSync(json), contentEncoding: "gzip" }, "http-body-gzip"],
        [{ ...recipient, body: value, isWebSocketFrame: true }, "websocket"],
        [{ ...recipient, body: value, resourceType: "ping" }, "beacon"]
      ] as const) {
        const leaks = detectTypedTransmissionsV3([typed], [candidate], {
          cloakTargetByHost: new Map(), unresolvedHosts: new Set()
        }, makeSyntheticReportV3().leadArm.probes);
        assert.deepEqual(leaks.map(l => [l.transport, l.encoding, l.additionalMatches]), [[transport, encoding, undefined]]);
        assert.ok(!JSON.stringify(leaks).includes(value));
      }
    }
  }
});

test("Base64 hashes need exact bytes, a complete field and confirmed third-party dispatch", () => {
  const digest = createHash("sha256").update(frame.canary).digest("base64");
  const hash = digest.slice(0, -1);
  assert.ok(digest.includes("+"));
  const query = (value: string) => ({ ...recipient, url: recipient.url + "?" + new URLSearchParams({ hash: value }) });
  for (const invalid of [
    digest.toLowerCase(), hash + "==", "x" + digest, digest + "!", hash.slice(0, -1),
    hash.slice(0, -1) + "Z", createHash("sha256").update(frame.canary + "x").digest("base64")
  ]) {
    assert.equal(inspect([query(invalid), { ...recipient, body: JSON.stringify({ hash: invalid }) }]).gate, "pass");
  }
  assert.equal(inspect([{ ...recipient, body: JSON.stringify({ [digest]: "key" }) }]).gate, "pass");
  assert.equal(inspect([{ ...recipient, body: "hash=" + digest }]).gate, "pass");
  const hit = query(digest);
  assert.equal(inspect([{ ...hit, dispatchUnconfirmed: true }]).coverage.reason, "typing-dispatch-unconfirmed");
  assert.equal(inspect([{ ...hit, thirdParty: false }]).gate, "pass");
  assert.equal(inspect([{ ...hit, thirdParty: false }], new Set([hit.domain])).coverage.reason, "typing-cname-unresolved");
  const capped = { ...recipient, body: "hash=" + encodeURIComponent(digest), incompleteBody: true };
  assert.deepEqual(inspect([capped]), { coverage: gap, recipients: [], gate: "insufficient-evidence" });
  assert.equal(inspect([hit, capped]).gate, "policy-violation");
  assert.deepEqual(inspect([{ ...hit, body: JSON.stringify({ hash }) }]).recipients, [recipient.domain]);
});

function parameterEnvelope(format: "base64" | "base64url", value = frame.canary) {
  return Buffer.from(JSON.stringify({ email: value + "@example.invalid", meta: "???~~~" })).toString(format);
}

test("JSON and multipart text values carry one confirmed transmission across repeated fields", async () => {
  for (const format of ["base64", "base64url"] as const) {
    const encoded = parameterEnvelope(format);
    const form = new FormData();
    form.append("data", encoded);
    form.append("data", encoded);
    const request = new Request(recipient.url, { method: "POST", body: form });
    const received = await request.clone().formData();
    assert.deepEqual(received.getAll("data"), [encoded, encoded]);
    assert.equal(JSON.parse(Buffer.from(encoded, "base64").toString()).email, frame.canary + "@example.invalid");
    const json = JSON.stringify({ events: [{ data: encoded }, { data: encoded }] });
    for (const [candidate, transport] of [
      [{ ...recipient, body: await request.text(), contentType: request.headers.get("content-type") }, "http-body"],
      [{ ...recipient, body: json, contentType: "application/json; charset=utf-8" }, "http-body"],
      [{ ...recipient, body: gzipSync(json), contentEncoding: "gzip", contentType: "application/report+json" }, "http-body-gzip"],
      [{ ...recipient, body: json, isWebSocketFrame: true }, "websocket"]
    ] as const) {
      const leaks = detectTypedTransmissionsV3([frame], [candidate], {
        cloakTargetByHost: new Map(), unresolvedHosts: new Set()
      }, makeSyntheticReportV3().leadArm.probes);
      assert.deepEqual(leaks.map(l => [l.transport, l.encoding, l.additionalMatches]), [[transport, format, undefined]]);
      assert.ok(!JSON.stringify(leaks).includes(encoded));
      assert.equal(inspect([{ ...candidate, dispatchUnconfirmed: true }]).coverage.reason, "typing-dispatch-unconfirmed");
      assert.equal(inspect([{ ...candidate, thirdParty: false }]).gate, "pass");
      assert.equal(inspect([{ ...candidate, thirdParty: false }], new Set([recipient.domain])).coverage.reason,
        "typing-cname-unresolved");
      const closedParts = "contentType" in candidate && candidate.contentType?.startsWith("multipart/");
      assert.deepEqual(inspect([{ ...candidate, incompleteBody: true }]), closedParts
        ? { coverage: gap, recipients: [recipient.domain], gate: "policy-violation" }
        : { coverage: gap, recipients: [], gate: "insufficient-evidence" });
    }
  }
});

test("a closed multipart text field stays visible before a file or a truncated second part", async () => {
  const form = new FormData();
  form.set("field", parameterEnvelope("base64"));
  form.set("file", new Blob(["unread file data"]), "test.txt");
  const request = new Request(recipient.url, { method: "POST", body: form });
  const contentType = request.headers.get("content-type");
  const body = await request.text();
  const expected = { coverage: gap, recipients: [recipient.domain], gate: "policy-violation" };
  assert.deepEqual(inspect([{ ...recipient, contentType, body }]), expected);
  assert.deepEqual(inspect([{
    ...recipient, contentType, body: body.slice(0, body.indexOf("unread file")), incompleteBody: true
  }]), expected);
  const damaged = body.replace(/(\r\n--[^\r]+)\r\n/, "$1invalid!");
  assert.deepEqual(inspect([{ ...recipient, contentType, body: damaged }]), {
    coverage: gap, recipients: [], gate: "insufficient-evidence"
  });
  assert.deepEqual(inspect([{
    ...recipient, body: JSON.stringify({ value: frame.canary }), incompleteBody: true
  }]), expected);
});

test("structured inspection excludes names, file data, invalid envelopes and unfinished values", async () => {
  const direct = Buffer.from(frame.canary).toString("base64");
  const json = (body: string) => ({ ...recipient, contentType: "application/json", body });
  const other = parameterEnvelope("base64", frame.canary.slice(0, -1));
  for (const value of [other, "X" + direct, direct + "!", Buffer.from(direct).toString("base64")]) {
    assert.deepEqual(inspect([json(JSON.stringify({ [direct]: value }))]), value.includes(direct)
      ? { coverage: gap, recipients: [], gate: "insufficient-evidence" }
      : { coverage: { status: "complete" }, recipients: [], gate: "pass" });
  }
  const file = new FormData();
  file.append(direct, "unrelated");
  file.append("attachment", new Blob([direct]), "input.txt");
  const request = new Request(recipient.url, { method: "POST", body: file });
  const contentType = request.headers.get("content-type");
  const body = await request.text();
  const malformed = new FormData();
  malformed.append("data", direct);
  const truncated = new Request(recipient.url, { method: "POST", body: malformed });
  for (const candidate of [
    { ...recipient, body, contentType },
    { ...recipient, body: (await truncated.text()).slice(0, -8), contentType: truncated.headers.get("content-type") },
    json(`{"data":"${direct}"`),
    json(`{"data":"${direct}","data":"other"}`),
    json("[".repeat(150) + JSON.stringify(direct) + "]".repeat(150)),
    json(JSON.stringify({ data: direct }).padEnd(MAX_TRANSIENT_BODY_CHARS))
  ]) {
    assert.deepEqual(inspect([candidate]), { coverage: gap, recipients: [], gate: "insufficient-evidence" });
  }
});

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
    const result = inspect([query(ignored), { ...recipient, body: "data=" + ignored }]);
    assert.deepEqual(result.recipients, []);
    const wrapped = ignored.includes(direct) || ignored.startsWith(encodeURIComponent(encoded)) ||
      ignored === encodeURIComponent(encodeURIComponent(encoded));
    assert.equal(result.gate, wrapped ? "insufficient-evidence" : "pass", ignored.slice(-3));
  }
  const valid = query(encodeURIComponent(encoded));
  assert.equal(inspect([{ ...valid, dispatchUnconfirmed: true }]).coverage.reason, "typing-dispatch-unconfirmed");
  assert.equal(inspect([{ ...valid, thirdParty: false }]).gate, "pass");
  assert.equal(inspect([{ ...valid, thirdParty: false }], new Set([recipient.domain])).coverage.reason,
    "typing-cname-unresolved");
  assert.equal(inspect([{ ...recipient, url: "https://clients1.google.com/complete/search?q=" + direct }]).gate, "insufficient-evidence");
  assert.equal(inspect([{ ...recipient, url: recipient.url + "#?data=" + direct }]).gate, "pass");
  assert.equal(inspect([{ ...recipient, body: "data=" + encodeURIComponent(encoded), contentType: "application/json" }]).gate, "insufficient-evidence");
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

test("structured failures preserve literal matches and never turn malformed envelopes into positives", () => {
  for (const body of [
    '{"x":"' + frame.canary + '"}\n{}',
    '{"broken":"' + frame.canary,
    '[{"v":"' + frame.canary + '"},]',
    '{"x":"' + createHash("sha256").update(frame.canary).digest("hex") + '"'
  ]) {
    assert.deepEqual(inspect([{ ...recipient, body }]), {
      coverage: gap, recipients: [recipient.domain], gate: "policy-violation"
    });
  }
  const body = JSON.stringify({ [frame.canary]: "value" });
  assert.equal(inspect([{ ...recipient, body }]).gate, "policy-violation");
  assert.equal(inspect([{ ...recipient, body: JSON.stringify({ [Buffer.from(frame.canary).toString("hex")]: 1 }) }]).gate, "pass");
});

test("undeclared zlib is readable and opaque sends cannot clear the input check", () => {
  for (const compressed of [deflateSync, deflateRawSync, brotliCompressSync]) {
    const bytes = compressed(JSON.stringify({ field: frame.canary }));
    for (const candidate of [
      { ...recipient, body: bytes },
      { ...recipient, isWebSocketFrame: true, isCdpBinaryFrame: true, body: bytes.toString("base64") }
    ]) {
      const result = inspect([candidate]);
      if (compressed === deflateSync) assert.equal(result.gate, "policy-violation");
      else assert.notEqual(result.gate, "pass");
    }
  }
  assert.equal(inspect([{ ...recipient, body: Buffer.from("the café is open") }]).gate, "pass");
});

test("an exact marker inside an unsupported wrapper is a gap, including path and multipart-token separators", () => {
  const value = parameterEnvelope("base64url");
  for (const candidate of [
    { ...recipient, url: recipient.url + "/" + value },
    { ...recipient, body: JSON.stringify({ token: "abc." + value + ".sig" }) },
    { ...recipient, url: recipient.url + "?data=" + encodeURIComponent("data:application/json;base64," + value) }
  ]) {
    assert.deepEqual(inspect([candidate]), { coverage: gap, recipients: [], gate: "insufficient-evidence" });
  }
});

test("URL exemptions record one excluded send, keep body matches and do not expose the address", () => {
  const arm = makeSyntheticReportV3().leadArm;
  const discovery = { limits: [], searchExcluded: 0 };
  const search = { ...recipient, url: "https://clients1.google.com/complete/search?q=" + frame.canary,
    domain: "clients1.google.com", registrableDomain: "google.com" };
  const leaks = detectTypedTransmissionsV3([frame], [search, { ...search, body: frame.canary }],
    { cloakTargetByHost: new Map(), unresolvedHosts: new Set() }, arm.probes, discovery);
  assert.equal(leaks.length, 1);
  assert.equal(leaks[0].transport, "http-body");
  assert.deepEqual(discovery, { limits: [], searchExcluded: 0, excludedSearchSends: 2 });
  assert.deepEqual(arm.probes.keystrokes, { status: "partial", reason: "typing-search-send-excluded" });
  assert.doesNotMatch(JSON.stringify({ discovery, leaks }), /sblcanary|complete\/search/);
});

test("typing shares one field allowance across sends without turning a gap into a clean result", () => {
  const count = 1024;
  const forms = Array.from({ length: MAX_TYPING_FIELD_CHECKS_V3 / count }, () => ({
    ...recipient, contentType: "application/x-www-form-urlencoded", body: "k=abcdefgh&".repeat(count)
  }));
  const echo = { ...recipient, isWebSocketFrame: true, body: JSON.stringify([frame.canary]) };
  assert.equal(inspect(forms).coverage.status, "complete");
  assert.deepEqual(inspect([...forms, echo]), { coverage: gap, recipients: [], gate: "insufficient-evidence" });
  assert.equal(inspect([...forms, { ...echo, thirdParty: false }]).coverage.status, "complete");
  assert.deepEqual(inspect([echo, ...forms]), {
    coverage: gap, recipients: [recipient.domain], gate: "policy-violation"
  });
  assert.equal(inspect([echo]).coverage.status, "complete");
});

test("repeated typed values count once per send, including at the field limit", () => {
  const size = 512;
  const body = JSON.stringify(Array(size).fill(frame.canary));
  const group = Array.from({ length: MAX_TYPING_FIELD_CHECKS_V3 / size }, (_, i) => i % 2
    ? { ...recipient, isWebSocketFrame: true, body }
    : { ...recipient, contentEncoding: "gzip", contentType: "application/json", body: gzipSync(body) });
  const exact = inspect(group);
  assert.equal(exact.coverage.status, "complete");
  assert.equal(exact.recipients.length, group.length);
  assert.deepEqual(inspect([...group, { ...group[0] }]), { ...exact, coverage: gap });
});

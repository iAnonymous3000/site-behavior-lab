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

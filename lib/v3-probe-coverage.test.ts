import assert from "node:assert/strict";
import { test } from "node:test";
import { makeCompleteProbesV3 } from "./v3-test-fixtures";
import {
  finishProbeCoverageV3,
  resolveCnameCoverageV3,
  resolveNetworkCoverageV3
} from "./v3/scanner/probe-coverage";

const clean = {
  omittedRequests: 0,
  omittedWs: 0,
  omittedActiveInputWs: 0,
  omittedRedirectHops: 0,
  incompleteBeaconPayload: false,
  cacheDisableFailed: false,
  hasUnobservedWorkers: false,
  workerChannelUnavailable: false,
  fieldsTyped: 1
};

test("a request cap wins over cache and worker gaps while each probe keeps its own omissions", () => {
  const initial = makeCompleteProbesV3({
    keystrokes: { status: "partial", reason: "input-readback-failed", omittedCount: 1 },
    policy: { status: "skipped", reason: "probe-disabled" }
  });
  const before = structuredClone(initial);
  const captured = resolveNetworkCoverageV3(initial, {
    ...clean,
    omittedRequests: 5,
    omittedWs: 3,
    omittedActiveInputWs: 2,
    omittedRedirectHops: 4,
    incompleteBeaconPayload: true,
    cacheDisableFailed: true,
    hasUnobservedWorkers: true,
    workerChannelUnavailable: true
  });
  assert.deepEqual(initial, before);
  assert.deepEqual(captured.cname, { status: "partial", reason: "request-cap-reached" });
  const cname = resolveCnameCoverageV3(captured.cname, {
    timedOut: true, failedLookups: 1, omittedCandidateCount: 2
  }, false);
  const final = finishProbeCoverageV3({ ...captured, cname }, {
    cacheDisableFailed: true, deadlineExceeded: true, loadOutcome: "timeout"
  });
  const deadline = { status: "partial", reason: "arm-deadline-exceeded" };
  const cache = { status: "partial", reason: "cache-disable-failed" };
  assert.deepEqual(final, {
    network: { status: "partial", reason: "request-cap-reached", omittedCount: 5 },
    websockets: { status: "partial", reason: "websocket-cap-reached", omittedCount: 3 },
    serviceWorkers: deadline,
    cookies: cache,
    storage: deadline,
    beacons: { status: "partial", reason: "request-cap-reached" },
    cname: { ...deadline, omittedCount: 3 },
    fingerprinting: cache,
    keystrokes: { status: "partial", reason: "input-readback-failed", omittedCount: 7 },
    consent: cache,
    policy: before.policy
  });
});

test("worker and cache gaps reach only dependent probes, in precedence order", () => {
  for (const [flags, reason, socketReason] of [
    [{ workerChannelUnavailable: true }, "worker-channel-unavailable", "worker-channel-unavailable"],
    [{ hasUnobservedWorkers: true }, "worker-requests-unobserved", "worker-requests-unobserved"],
    [{ workerChannelUnavailable: true, hasUnobservedWorkers: true }, "worker-requests-unobserved", "worker-requests-unobserved"],
    [{ hasUnobservedWorkers: true, cacheDisableFailed: true }, "cache-disable-failed", "worker-requests-unobserved"],
    [{ unresolvedRoute: true }, "route-outcome-unresolved", undefined],
    [{ unresolvedServiceInterception: true }, "service-worker-response-unresolved", undefined],
    [{ cacheDisableFailed: true }, "cache-disable-failed", undefined]
  ] as const) {
    const captured = resolveNetworkCoverageV3(makeCompleteProbesV3(), { ...clean, ...flags });
    const partial = { status: "partial", reason } as const;
    assert.deepEqual(captured, makeCompleteProbesV3({
      network: partial, beacons: partial, cname: partial, keystrokes: partial,
      websockets: socketReason ? { status: "partial", reason: socketReason } : { status: "complete" }
    }));
  }
});

test("the HTTP request cap neither hides a worker socket gap nor implies one", () => {
  const capped = { ...clean, omittedRequests: 3 };
  const probes = makeCompleteProbesV3();
  assert.deepEqual(resolveNetworkCoverageV3(probes, capped).websockets, { status: "complete" });
  const gap = { ...capped, hasUnobservedWorkers: true };
  const captured = resolveNetworkCoverageV3(probes, gap);
  assert.deepEqual(captured.network, { status: "partial", reason: "request-cap-reached", omittedCount: 3 });
  assert.deepEqual(captured.websockets, { status: "partial", reason: "worker-requests-unobserved" });
  const prior = makeCompleteProbesV3({
    websockets: { status: "partial", reason: "websocket-cap-reached", omittedCount: 2 }
  });
  assert.deepEqual(resolveNetworkCoverageV3(prior, gap).websockets, prior.websockets);
});

test("missing network data, disabled typing and specific probe failures survive load errors", () => {
  const unavailable = { status: "unavailable", reason: "cdp-attach-failed" } as const;
  const probes = makeCompleteProbesV3({
    network: unavailable, websockets: unavailable, beacons: unavailable,
    serviceWorkers: unavailable, cname: unavailable,
    keystrokes: { status: "skipped", reason: "probe-disabled" },
    cookies: { status: "unavailable", reason: "cookie-read-failed" },
    storage: { status: "partial", reason: "storage-read-failed", omittedCount: 2 }
  });
  const captured = resolveNetworkCoverageV3(probes, {
    ...clean, fieldsTyped: 0, workerChannelUnavailable: true, incompleteBeaconPayload: true
  });
  const cname = resolveCnameCoverageV3(captured.cname, {
    timedOut: false, failedLookups: 0, omittedCandidateCount: 0
  }, false);
  const final = finishProbeCoverageV3({ ...captured, cname }, {
    cacheDisableFailed: false, deadlineExceeded: false, loadOutcome: "http-error"
  });
  const error = { status: "partial", reason: "http-error" };
  assert.deepEqual(final, { ...probes, consent: error, policy: error, fingerprinting: error });
});

test("incomplete payloads and omitted typing frames stay local when network capture succeeded", () => {
  const probes = makeCompleteProbesV3();
  assert.deepEqual(resolveNetworkCoverageV3(probes, clean), probes);
  const captured = resolveNetworkCoverageV3(probes, {
    ...clean, incompleteBeaconPayload: true, omittedActiveInputWs: 1, omittedRedirectHops: 2
  });
  assert.deepEqual(captured, makeCompleteProbesV3({
    beacons: { status: "partial", reason: "payload-inspection-incomplete" },
    keystrokes: { status: "partial", reason: "websocket-frame-cap-reached", omittedCount: 3 }
  }));
  assert.deepEqual(resolveCnameCoverageV3(captured.cname, {
    timedOut: false, failedLookups: 1, omittedCandidateCount: 2
  }, false), { status: "partial", reason: "dns-lookup-failures", omittedCount: 3 });
});

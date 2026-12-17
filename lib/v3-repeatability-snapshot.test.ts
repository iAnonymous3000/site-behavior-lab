import assert from "node:assert/strict";
import { test } from "node:test";
import { summarizeRepeatabilitySnapshot as summarize } from "./v3-repeatability-snapshot";

const header = {
  schemaVersion: 1, scannerVersion: "sbl-v3.15.0", buildCommit: "a".repeat(40),
  startedAt: "2026-12-17T14:00:00.000Z", finishedAt: "2026-12-17T14:30:00.000Z",
  manifestSha256: "b".repeat(64), planSha256: "c".repeat(64), ledgerSha256: "d".repeat(64),
  producerAndConditionsSha256: "e".repeat(64)
};

function site(first = 1, stride = 1, domains = 1) {
  const slots = [first, first + stride, first + 2 * stride];
  const thirdPartyRequests = domains ? 1 : 0;
  const visits = slots.map(slot => ({ slot, totalRequests: 2, thirdPartyRequests, thirdPartyDomains: domains }));
  const pairs = [[0, 1], [0, 2], [1, 2]].map(([from, to]) => ({
    fromSlot: slots[from], toSlot: slots[to], common: domains, added: 0, removed: 0,
    union: domains, bothEmpty: !domains, jaccard: 1
  }));
  const ranges = { totalRequests: 0, thirdPartyRequests: 0, thirdPartyDomains: 0 };
  return {
    domain: `site${first}.example`,
    attempts: slots.map(slot => ({ slot, status: "recorded", reasons: [] as string[] })),
    network: { eligible: true, reasons: [] as string[], metrics: { visits, pairs, ranges, minimumJaccard: 1 } }
  };
}

test("three rounds separate equal counts, unchanged nonempty domains, and all-empty pairs", () => {
  const changing = site(1, 3, 2), empty = site(2, 3, 0), redirects = site(3, 3, 2);
  // The last visit replaces one of two third-party domains without changing the count.
  for (const pair of changing.network.metrics.pairs.slice(1)) {
    Object.assign(pair, { common: 1, added: 1, removed: 1, union: 3, jaccard: 1 / 3 });
  }
  changing.network.metrics.minimumJaccard = 1 / 3;
  redirects.network.metrics.visits[1].totalRequests = 9;
  redirects.network.metrics.ranges.totalRequests = 7;
  assert.deepEqual(summarize({ ...header, sites: [changing, empty, redirects] }), {
    sites: 3, planned: 9, recorded: 9, eligible: 3, failed: 0, missing: 0,
    stableRequests: 2, changedRequests: 1, largestRange: 7, stableDomains: 2,
    varyingDomains: 1, allEmpty: 1, stableNonempty: 1
  });
});

test("ineligible triplets retain every slot without contributing a measured zero", () => {
  const sites = ["incomplete", "network", "destination-changed"].map((reason, i) => ({
    ...site(i + 1, 3), network: { eligible: false, reasons: [reason], metrics: null }
  }));
  sites[0].attempts.forEach((row, i) => { row.status = ["missing", "timeout", "refused"][i]; });
  sites[0].network.reasons.push("missing", "timeout", "refused");
  sites[1].attempts[0].status = "scan-failed";
  sites[1].attempts[1].reasons = ["network"];
  sites[1].attempts[2].status = "isolation-unconfirmed";
  sites[1].network.reasons.push("scan-failed", "isolation-unconfirmed", "incomplete");
  assert.deepEqual(summarize({ ...header, sites }), {
    sites: 3, planned: 9, recorded: 4, eligible: 0, failed: 3, missing: 1,
    stableRequests: 0, changedRequests: 0, largestRange: 0, stableDomains: 0,
    varyingDomains: 0, allEmpty: 0, stableNonempty: 0
  });
  sites[0].attempts[0].reasons = ["network"];
  assert.throws(() => summarize({ ...header, sites }));
});

test("the published exclusions must explain the slots without passing through diagnostic text", () => {
  const row = site();
  row.attempts[0].reasons = ["scroll"];
  const check = (reasons: string[]) => summarize({ ...header, sites: [
    { ...row, network: { eligible: false, reasons, metrics: null } }
  ] });
  assert.equal(check(["scroll"]).eligible, 0);
  for (const reasons of [["load"], ["incomplete"], ["scroll", "private detail"], ["pair-incomparable"]]) {
    assert.throws(() => check(reasons), /site reasons/);
  }
  const empty = site(1, 1, 0);
  empty.network.metrics.visits.forEach(visit => { visit.totalRequests = 0; });
  assert.throws(() => summarize({ ...header, sites: [empty] }), /visit/);
});

test("every stored range, intersection, difference, union and score must agree", () => {
  for (const change of [{ common: 2 }, { added: 1 }, { removed: 1 }, { union: 3 },
    { bothEmpty: true }, { jaccard: 0.5 }, { fromSlot: 2 }, { toSlot: 3 }]) {
    const row = site();
    Object.assign(row.network.metrics.pairs[0], change);
    assert.throws(() => summarize({ ...header, sites: [row] }));
  }
  for (const key of ["totalRequests", "thirdPartyRequests", "thirdPartyDomains"] as const) {
    const row = site();
    row.network.metrics.ranges[key]++;
    assert.throws(() => summarize({ ...header, sites: [row] }));
  }
  const row = site();
  row.network.metrics.minimumJaccard = 0;
  assert.throws(() => summarize({ ...header, sites: [row] }));
  // Each pair works on its own, yet the first two identical sets cannot disagree about the third.
  Object.assign(row.network.metrics.pairs[1], { common: 0, added: 1, removed: 1, union: 2, jaccard: 0 });
  assert.throws(() => summarize({ ...header, sites: [row] }), /intersections/);
});

test("a missing slot, invalid identity or unsupported visit cannot look eligible", () => {
  const row = site();
  const input = { ...header, sites: [row] };
  for (const change of [{ sites: [] }, { buildCommit: "main" }, { planSha256: "x".repeat(64) },
    { finishedAt: header.startedAt }, { directory: "/private" }, { sites: [site(1, 2), { ...site(2, 2), domain: row.domain }] }]) {
    assert.throws(() => summarize({ ...input, ...change }));
  }
  for (const change of [{ slot: 2 }, { status: "missing" }, { status: "unknown" }, { reasons: ["load"] }]) {
    const copy = structuredClone(input);
    Object.assign(copy.sites[0].attempts[0], change);
    assert.throws(() => summarize(copy));
  }
  for (const change of [{ eligible: false }, { reasons: ["network"] }, { metrics: null }]) {
    assert.throws(() => summarize({ ...header, sites: [{ ...row, network: { ...row.network, ...change } }] }));
  }
  for (const change of [{ totalRequests: 0 }, { thirdPartyRequests: -1 }, { thirdPartyDomains: 0.5 }, { slot: 3 }]) {
    const copy = structuredClone(input);
    Object.assign(copy.sites[0].network.metrics.visits[0], change);
    assert.throws(() => summarize(copy));
  }
});

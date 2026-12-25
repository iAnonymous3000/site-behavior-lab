import assert from "node:assert/strict";
import { test } from "node:test";
import { PUBLISHED_CATALOG_DIGEST_V3 } from "./v3/published-catalog";
import { buildDeveloperRuleBreakdownV3, buildInitiatorCausalityTreeV3, buildPhaseTimelineV3 } from "./v3/dev-mode";
import type { NetworkRequestV3, ScanArmV3 } from "./v3/schema";
import { makeSyntheticArmV3, makeSyntheticReportV3 } from "./v3-test-fixtures";
import { assertPageMatchV3, assertPageNoMatchV3, renderTsxComponent } from "./v3-test-render";
import { summarizeBeaconEventsV3 } from "./v3/probes/beacons";
import { inspectRequests } from "./v3/inspect";

// The visit phase waterfall draws each phase as three segments: first-party,
// third-party that is not tracking, and tracking. Tracking requests are a
// subset of the phase's third-party requests, so each request belongs to
// exactly one segment.

const template = makeSyntheticArmV3();
const FIRST_PARTY = template.network[0];
const TRACKING = template.network[1];

function request(base: NetworkRequestV3, id: number, overrides: Partial<NetworkRequestV3> = {}): NetworkRequestV3 {
  return { ...structuredClone(base), id, phase: "passive-load", url: `${base.url}?n=${id}`, ...overrides };
}

const NON_TRACKING_THIRD_PARTY: Partial<NetworkRequestV3> = {
  url: "https://cdn.fonts.example/font.woff2",
  domain: "cdn.fonts.example",
  registrableDomain: "fonts.example",
  entity: null,
  shields: { ...TRACKING.shields, matched: false, shouldBlockStandard: false, shouldBlockAggressive: false, rule: null, list: null }
};

/** One phase with 4 first-party, 2 non-tracking third-party and 4 tracking requests. */
function makeWaterfallArm(): ScanArmV3 {
  let id = 0;
  const network: NetworkRequestV3[] = [
    ...Array.from({ length: 4 }, () => request(FIRST_PARTY, ++id)),
    ...Array.from({ length: 2 }, () => request(TRACKING, ++id, NON_TRACKING_THIRD_PARTY)),
    ...Array.from({ length: 4 }, () => request(TRACKING, ++id))
  ];
  return makeSyntheticArmV3({ network, beacons: [] });
}

function waterfallRow(html: string, label: string): string {
  const start = html.indexOf(`<strong>${label}</strong>`);
  assert.ok(start >= 0, `the waterfall has a ${label} row`);
  const end = html.indexOf("<strong>", start + 1);
  return html.slice(start, end === -1 ? undefined : end);
}

function segmentWidths(row: string): { firstParty: string; thirdParty: string; tracking: string } {
  const width = (cls: string) => {
    const match = new RegExp(`class="${cls}" style="width:([^"]*)"`).exec(row);
    assert.ok(match, `the row draws a ${cls} segment`);
    return match[1];
  };
  return { firstParty: width("waterfallSeg1p"), thirdParty: width("waterfallSeg3p"), tracking: width("waterfallSegTrack") };
}

test("phase timeline counts tracking requests only among third-party requests", () => {
  const arm = makeWaterfallArm();
  // A first-party request on a block list is still not a tracking request.
  arm.network.push(request(FIRST_PARTY, 99, { shields: { ...TRACKING.shields } }));
  const passive = buildPhaseTimelineV3(arm).find((row) => row.phase === "passive-load");
  assert.ok(passive);
  assert.deepEqual(
    { total: passive.totalRequests, thirdParty: passive.thirdPartyRequests, tracking: passive.trackingRequests },
    { total: 11, thirdParty: 6, tracking: 4 }
  );
  for (const row of buildPhaseTimelineV3(arm)) {
    assert.ok(row.trackingRequests <= row.thirdPartyRequests, `${row.phase}: tracking is a subset of third-party`);
  }
});

test("the phase waterfall draws each request in one segment and prints the same counts", () => {
  const leadArm = makeWaterfallArm();
  leadArm.probes.adblockLists = { status: "complete" };
  const html = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
    report: makeSyntheticReportV3({ leadArm })
  });
  const row = waterfallRow(html, "1. Passive Load");

  // 10 requests in the largest phase: 4 first-party, 2 other third-party, 4 tracking.
  assert.deepEqual(segmentWidths(row), { firstParty: "40%", thirdParty: "20%", tracking: "40%" });

  // The printed numbers beside and on the bar.
  assert.match(row, /title="10 requests \(4 tracking\)"/);
  assert.match(row, />10 requests · 4 tracking · 4 first-party · 2 other third-party</);
});

test("the waterfall and script cards count contacted redirects once and attribute tracking to the right service", () => {
  const redirects = ["https://www.google-analytics.com/a", "https://region1.google-analytics.com/b"];
  const returned = { ...FIRST_PARTY, initiator: TRACKING.initiator, redirectChain: redirects };
  const blocked = {
    ...TRACKING, ...NON_TRACKING_THIRD_PARTY,
    domain: "blocked.example", registrableDomain: "blocked.example",
    shields: { ...TRACKING.shields, blocked: true }
  };
  const arm = makeSyntheticArmV3({ network: [
    request(FIRST_PARTY, 1),
    request(returned, 2),
    request(TRACKING, 3, { ...NON_TRACKING_THIRD_PARTY, redirectChain: redirects }),
    request(blocked, 4, { redirectChain: redirects }),
    request(blocked, 5),
    request(returned, 6, { fromServiceWorker: true }),
    request(blocked, 7, { redirectChain: ["https://cdn.shop.example/first"] }),
    request(returned, 8, { redirectChain: ["https://relay.example/start"] })
  ] });
  const [phase] = buildPhaseTimelineV3(arm);
  const [root] = buildInitiatorCausalityTreeV3(arm);
  assert.equal(phase.totalRequests, 5);
  assert.equal(phase.thirdPartyRequests, 4);
  assert.equal(phase.trackingRequests, 3);
  assert.equal(phase.shieldsBlocked, 3);
  assert.deepEqual(root.requestIndexes, [1, 2, 3, 7]);
  assert.equal(root.totalRequests, phase.thirdPartyRequests);
  assert.equal(root.trackingRequests, phase.trackingRequests);
  assert.deepEqual(root.entities.map(e => [e.entity, e.requests, e.trackingRequests]), [
    ["Google Analytics", 3, 3], ["fonts.example", 1, 0], ["relay.example", 1, 0]
  ]);
  assert.deepEqual(root.entities[0].domains, ["region1.google-analytics.com", "www.google-analytics.com"]);
  const report = makeSyntheticReportV3({ leadArm: arm });
  const render = () => renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", { report });
  assertPageNoMatchV3(render(), /catalog\/\?entity=Google%20Analytics#vendor-simulator/);
  report.provenance.engineVersions.entityCatalogDigest = PUBLISHED_CATALOG_DIGEST_V3;
  const html = render();
  assertPageMatchV3(html, /catalog\/\?entity=Google%20Analytics#vendor-simulator/);
  assertPageMatchV3(html, /fonts\.example \(Owner not identified\) · 1/);
  assertPageMatchV3(html, /relay\.example \(Owner not identified\) · 1/);
  assertPageNoMatchV3(html, /catalog\/\?entity=(fonts|relay)\.example/);
  arm.probes.adblockLists = { status: "unavailable" };
  for (const row of [buildPhaseTimelineV3(arm)[0], buildInitiatorCausalityTreeV3(arm)[0]]) {
    assert.equal(row.trackingUnavailable, true);
    assert.equal(row.trackingRequests, 0);
  }
});

test("a list attribution keeps the vendor link even if an earlier request only supplied the domain", () => {
  const unattributed = request(TRACKING, 2, NON_TRACKING_THIRD_PARTY);
  const listed = request(TRACKING, 3, {
    ...NON_TRACKING_THIRD_PARTY,
    shields: TRACKING.shields,
    entity: {
      entity: "fonts.example", parentOrg: "fonts.example", matchedDomain: "fonts.example",
      confidence: "shields-list", category: "other", region: "GLOBAL"
    }
  });
  const leadArm = makeSyntheticArmV3({ network: [FIRST_PARTY, unattributed, listed] });
  const html = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
    report: makeSyntheticReportV3({ leadArm })
  });
  assertPageMatchV3(html, /catalog\/\?entity=fonts\.example#vendor-simulator/);
  assertPageMatchV3(html, /fonts\.example \(fonts\.example\) · 2/);
});

test("redirect classification follows the recorded catalog and withholds unknown ownership", () => {
  const arm = makeSyntheticArmV3();
  arm.network = [request(FIRST_PARTY, 1, { redirectChain: ["https://cdn.shopify.com/a.js"] })];
  const source = (digest: string) => buildInitiatorCausalityTreeV3(arm, "shop.example", digest)[0].entities[0];
  assert.equal(source(PUBLISHED_CATALOG_DIGEST_V3).attributed, true);
  assert.equal(source("0".repeat(64)).parentOrg, "Owner not identified");
});

test("a single rule keeps distinct first- and third-party filtering outcomes", () => {
  const arm = makeSyntheticArmV3();
  arm.network = [false, true].map((standard, i) => request(standard ? TRACKING : FIRST_PARTY, i + 1, {
    shields: { ...TRACKING.shields, matched: true, shouldBlockStandard: standard, shouldBlockAggressive: true }
  }));
  const rows = buildDeveloperRuleBreakdownV3(arm);
  assert.deepEqual(rows.map(r => r.shouldBlockStandard).sort(), [false, true]);
  assert.ok(rows.every(r => r.matchedRequests === 1));
});

test("a stage tag does not imply an action ran or that policy traffic was measured", () => {
  const hits = [2, 3, 4].map(id => request(TRACKING, id, {
    phase: id === 2 ? "passive-load" : "active-input",
    url: "https://" + TRACKING.domain + "/g/collect?v=2&tid=G-FIXTURE1&en=page_view"
  }));
  const beacons = summarizeBeaconEventsV3(hits);
  assert.deepEqual(beacons.map(b => b.requests), [3]);
  const leadArm = makeSyntheticArmV3({ network: [FIRST_PARTY, ...hits], beacons });
  const [, consent, scroll, typing] = leadArm.phases;
  consent.status = "partial";
  scroll.status = "failed";
  typing.status = "skipped";
  typing.endedAtMs = typing.startedAtMs;
  const report = makeSyntheticReportV3({ leadArm });
  const html = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", { report });
  assert.match(html, /Analytics beacons \(3\)/);
  assert.match(waterfallRow(html, "2. Consent Choice"), /Did not finish/);
  assert.match(waterfallRow(html, "3. Scroll"), /Failed/);
  const skipped = waterfallRow(html, "4. Typing Test");
  assert.match(skipped, /Skipped/);
  assert.doesNotMatch(skipped, /0ms/);
  assert.match(skipped, /2 requests.*1 analytics endpoint group/);
  const policy = waterfallRow(html, "5. Privacy Policy");
  assert.match(policy, /Policy page traffic is not recorded/);
  assert.doesNotMatch(policy, /0 requests · 0 tracking/);
  assert.doesNotMatch(html, /option value="policy-check"/);
  const pane = renderTsxComponent("app/investigate/requests.tsx", "RequestBrowser", {
    rows: inspectRequests(report, leadArm), arm: leadArm, visit: 1
  });
  assert.match(pane, /Policy page traffic is not recorded/);
  assert.doesNotMatch(pane, /completed · 0 rows/);
  assert.match(html, /<div>Third-party<\/div><strong>Google Analytics/);
  assert.match(html, /<td [^>]*data-label="Visit stage"[^>]*headers="v3-log-3"[^>]*>Typing Test<\/td>/);
  assert.doesNotMatch(html, />active-input</);
  report.leadArm.probes.beacons = { status: "partial", reason: "payload-inspection-incomplete" };
  const partial = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", { report });
  assert.match(partial, /Analytics beacons \(at least 3\)/i);
});

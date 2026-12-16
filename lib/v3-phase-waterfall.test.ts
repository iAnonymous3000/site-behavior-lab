import assert from "node:assert/strict";
import { test } from "node:test";
import { buildPhaseTimelineV3 } from "./v3/dev-mode";
import type { NetworkRequestV3, ScanArmV3 } from "./v3/schema";
import { makeSyntheticArmV3, makeSyntheticReportV3 } from "./v3-test-fixtures";
import { renderTsxComponent } from "./v3-test-render";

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
  assert.match(row, />10 requests · 4 tracking</);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateFailOnRulesV3, formatDiffMarkdownV3 } from "./v3/cli/formatters";
import { diffScanReportsV3 } from "./v3/runtime/watch-diff";
import { makeIndexedRowV3, makeSyntheticReportV3 } from "./v3-test-fixtures";
import { assertPageNoMatchV3, renderTsxComponent } from "./v3-test-render";

function makeShieldsOnListChangePairV3() {
  const prev = makeSyntheticReportV3({
    reportId: "20261204-d3000000000000000000000000000001",
    scannedAt: "2026-12-04T01:00:00.000Z"
  });
  const curr = makeSyntheticReportV3({
    reportId: "20261204-d3000000000000000000000000000002",
    scannedAt: "2026-12-04T02:00:00.000Z"
  });
  prev.leadArm.conditions.shieldsMode = "standard";
  curr.leadArm.conditions.shieldsMode = "standard";
  prev.provenance.engineVersions.filterListsDigest = "lists-digest-v1";
  curr.provenance.engineVersions.filterListsDigest = "lists-digest-v2";
  const catalogReq = {
    ...prev.leadArm.network[0],
    url: "https://static.criteo.net/js/ld/ld.js",
    domain: "static.criteo.net",
    registrableDomain: "criteo.net",
    thirdParty: true,
    entity: {
      entity: "Criteo",
      parentOrg: "Criteo",
      category: "advertising" as const,
      region: "EU" as const,
      matchedDomain: "criteo.net",
      confidence: "curated" as const
    },
    shields: {
      ...prev.leadArm.network[0].shields,
      matched: false,
      shouldBlockStandard: false,
      shouldBlockAggressive: false,
      blocked: false
    }
  };
  prev.leadArm.network = [catalogReq];
  curr.leadArm.network = [
    {
      ...catalogReq,
      shields: { ...catalogReq.shields, matched: true, shouldBlockStandard: true, shouldBlockAggressive: true, blocked: true }
    }
  ];
  return { prev, curr };
}

test("a non-comparable entity diff keeps its entity lists while the comparability flag hides them from every reader surface", () => {
  const { prev, curr } = makeShieldsOnListChangePairV3();
  const diff = diffScanReportsV3(prev, curr);

  assert.equal(diff.comparability.families.entities.status, "insufficient-evidence");
  assert.ok(
    diff.comparability.families.entities.reasons.some((r) => /Brave Shields was enabled/.test(r)),
    `the Shields-on list-change marking must stay, got ${JSON.stringify(diff.comparability.families.entities.reasons)}`
  );
  assert.deepEqual(diff.entitiesRemoved, ["Criteo"], "a non-comparable diff must not empty entitiesRemoved");
  assert.deepEqual(diff.entitiesAdded, []);

  const historyHtml = renderTsxComponent("app/_components/v3/SiteHistoryViewV3.tsx", "SiteHistoryViewV3", {
    domain: "shop.example",
    history: [
      makeIndexedRowV3({ reportId: curr.reportId, scannedAt: curr.scannedAt }),
      makeIndexedRowV3({ reportId: prev.reportId, scannedAt: prev.scannedAt })
    ],
    initialDiff: diff
  });
  assertPageNoMatchV3(historyHtml, /Entity: Criteo/);

  const markdown = formatDiffMarkdownV3(diff);
  assert.doesNotMatch(markdown, /Entities removed/);
  assert.doesNotMatch(markdown, /Criteo/);

  const violations = evaluateFailOnRulesV3(curr, diff, ["new-entities"]);
  assert.deepEqual(
    violations.map((v) => v.kind),
    ["insufficient-evidence"],
    `new-entities must read insufficient evidence on a non-comparable diff, got ${JSON.stringify(violations)}`
  );
  assert.doesNotMatch(violations[0].message, /Criteo/);
});

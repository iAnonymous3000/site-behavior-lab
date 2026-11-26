import assert from "node:assert/strict";
import { test } from "node:test";
import { diffScanReportsV3 } from "./v3/runtime/watch-diff";
import { SCANNER_V3_VERSION } from "./v3/scanner";
import { makeIndexedRowV3, makeSyntheticReportV3 } from "./v3-test-fixtures";
import { renderTsxComponent } from "./v3-test-render";

test("scanner version bumped past sbl-v3.0.0 and watch-diff marks mismatched scanner version or digests not comparable and hides deltas and entity chips", () => {
  assert.notEqual(SCANNER_V3_VERSION, "sbl-v3.0.0", "SCANNER_V3_VERSION must be bumped after rule changes");

  const previous = makeSyntheticReportV3({
    reportId: "20261120-11111111111111111111111111111111",
    scannedAt: "2026-11-20T12:00:00.000Z"
  });
  previous.provenance.scannerVersion = "sbl-v3.0.0";
  previous.leadArm.fingerprinting = [
    {
      kind: "canvas",
      count: 1,
      realms: ["main"],
      apis: ["canvas.toDataURL"],
      scriptDomains: [],
      evidence: {}
    }
  ];
  previous.leadArm.summary.fingerprintKindsCount = 1;

  const current = makeSyntheticReportV3({
    reportId: "20261126-22222222222222222222222222222222",
    scannedAt: "2026-11-26T12:00:00.000Z"
  });
  current.provenance.scannerVersion = SCANNER_V3_VERSION;
  current.leadArm.network = [
    ...current.leadArm.network,
    {
      ...current.leadArm.network[1],
      id: 3,
      domain: "static.criteo.net",
      registrableDomain: "criteo.net",
      url: "https://static.criteo.net/js/ld/ld.js",
      entity: {
        entity: "Criteo",
        parentOrg: "Criteo",
        category: "advertising",
        region: "EU",
        confidence: "curated",
        matchedDomain: "criteo.net"
      }
    }
  ];
  current.leadArm.summary.thirdPartyDomains = 2;
  current.leadArm.summary.thirdPartyRequests = 2;

  const versionDiff = diffScanReportsV3(previous, current);
  assert.equal(versionDiff.comparability.status, "insufficient-evidence");
  assert.ok(
    versionDiff.comparability.reasons.some((r) => /not comparable/i.test(r) && /scanner version/i.test(r)),
    `expected scanner-version not-comparable reason, got ${JSON.stringify(versionDiff.comparability.reasons)}`
  );
  assert.equal(versionDiff.regressions.length, 0);
  assert.equal(versionDiff.improvements.length, 0);

  // Filter list digest mismatch must also be not comparable.
  const listChanged = makeSyntheticReportV3({
    reportId: "20261126-33333333333333333333333333333333",
    scannedAt: "2026-11-26T13:00:00.000Z"
  });
  listChanged.provenance.engineVersions.filterListsDigest = "lists-digest-v2";
  const listDiff = diffScanReportsV3(current, listChanged);
  assert.equal(listDiff.comparability.status, "insufficient-evidence");
  assert.ok(listDiff.comparability.reasons.some((r) => /not comparable/i.test(r) && /filter[- ]list/i.test(r)));
  assert.equal(listDiff.regressions.length, 0);

  // Entity catalog digest mismatch must also be not comparable.
  const catalogChanged = makeSyntheticReportV3({
    reportId: "20261126-44444444444444444444444444444444",
    scannedAt: "2026-11-26T14:00:00.000Z"
  });
  catalogChanged.provenance.engineVersions.entityCatalogDigest = "catalog-digest-v2";
  const catalogDiff = diffScanReportsV3(current, catalogChanged);
  assert.equal(catalogDiff.comparability.status, "insufficient-evidence");
  assert.ok(catalogDiff.comparability.reasons.some((r) => /not comparable/i.test(r) && /entity[- ]catalog/i.test(r)));
  assert.equal(catalogDiff.regressions.length, 0);

  // SiteHistoryViewV3 must hide raw delta cards and +Entity/-Entity chips when visits are not comparable.
  const historyRows = [
    makeIndexedRowV3({ reportId: current.reportId, scannedAt: current.scannedAt }),
    makeIndexedRowV3({ reportId: previous.reportId, scannedAt: previous.scannedAt })
  ];
  const notComparableHtml = renderTsxComponent("app/_components/v3/SiteHistoryViewV3.tsx", "SiteHistoryViewV3", {
    domain: "shop.example",
    history: historyRows,
    initialDiff: versionDiff
  });
  assert.match(notComparableHtml, /not comparable/i);
  assert.doesNotMatch(notComparableHtml, /3P Domains Δ/);
  assert.doesNotMatch(notComparableHtml, /3P Requests Δ/);
  assert.doesNotMatch(notComparableHtml, /Cookies Δ/);
  assert.doesNotMatch(notComparableHtml, /\+ Entity:/);
  assert.doesNotMatch(notComparableHtml, /Entity: Criteo/);
});

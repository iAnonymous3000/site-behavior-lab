import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { evaluateFailOnRulesV3, formatDiffMarkdownV3 } from "./v3/cli/formatters";
import { diffScanReportsV3 } from "./v3/runtime/watch-diff";
import { closeSharedBrowserV3, SCANNER_V3_VERSION, scanSiteV3 } from "./v3/scanner";
import {
  DERIVED_COUNTS_VERSION_V3,
  formatProbeReasonV3,
  isPreV31ScannerVersionV3,
  isPreV32ScannerVersionV3,
  validateScanReportV3,
  type CorpusOverviewStatsV3,
  type ScanReportV3
} from "./v3/schema";
import { serializePublicSeedReportV3 } from "./v3/redaction";
import { decideTypingTestCoverageV3, tallyTypingFrameOutcomeV3 } from "./v3/scanner/run-arm";
import { formatReportMarkdownV3 } from "./v3/cli/formatters";
import { renderReportV3PrintHtml } from "./v3/pdf/browser-rendering-pdf";
import { reportToSarifV3 } from "./v3/cli/sarif";
import { buildArmSummaryV3, buildReportHighlightsV3 } from "./v3/scanner/summary";
import { buildPhaseTimelineV3 } from "./v3/dev-mode";
import { toPublicScanReportV3 } from "./v3/public-report";
import {
  evaluateConsentVerificationV3,
  type RawCmpCookieV3,
  type RawConsentApisSnapshotV3
} from "./v3/probes/consent-probe";
import { makeIndexedRowV3, makeSyntheticReportV3 } from "./v3-test-fixtures";
import { assertPageMatchV3, assertPageNoMatchV3, loadTsxModule, renderTsxComponent, renderTsxElement } from "./v3-test-render";
import { D1ReportIndexStoreV3, V3_INDEX_SCHEMA_STATEMENTS } from "./v3/storage/report-index";
import { reportBlobKeyV3 } from "./v3/storage/blob-store";
import { filterStaticCorpusSnapshotV3 } from "./v3/corpus-snapshot-client";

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
  prev.provenance.engineVersions.filterListsDigest = "a".repeat(64);
  curr.provenance.engineVersions.filterListsDigest = "b".repeat(64);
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

test("every fail-on insufficient-evidence message for a check reads grammatically with no capital after a colon", () => {
  // Each rule that reports an incomplete check, and the checks it reads.
  const ruleProbes: [string, "keystrokes" | "cname" | "network" | "beacons" | "fingerprinting"][] = [
    ["keystrokes", "keystrokes"],
    ["cname", "cname"],
    ["cname", "network"],
    ["sgtm", "beacons"],
    ["sgtm", "network"],
    ["fingerprinting", "fingerprinting"],
    ["beacon-pii", "beacons"],
    ["beacon-pii", "network"],
    ["third-parties>99", "network"]
  ];
  const statuses: { status: "partial" | "unavailable" | "skipped"; reason?: string }[] = [
    { status: "partial", reason: "arm-deadline-exceeded" },
    { status: "partial" },
    { status: "unavailable", reason: "cdp-attach-failed" },
    { status: "skipped", reason: "probe-disabled" }
  ];
  let checked = 0;
  for (const [rule, probe] of ruleProbes) {
    for (const coverage of statuses) {
      const report = makeSyntheticReportV3();
      report.leadArm.loadOutcome = "ok";
      report.leadArm.summary.keystrokeLeaksCount = 0;
      report.leadArm.fingerprinting = [];
      report.leadArm.cnameCloaks = [];
      report.leadArm.beacons = [];
      report.leadArm.probes[probe] = { ...coverage };
      const violations = evaluateFailOnRulesV3(report, null, [rule]);
      assert.equal(violations.length, 1, `${rule} on ${probe} ${coverage.status}: ${JSON.stringify(violations)}`);
      const message = violations[0].message;
      assert.equal(violations[0].kind, "insufficient-evidence");
      assert.doesNotMatch(message, / was (?:partial|unavailable|skipped)/, `no "<label> was <status>" phrasing: ${message}`);
      assert.doesNotMatch(message, /[^.]: [A-Z]/, `no capital letter after a colon mid-sentence: ${message}`);
      assert.match(
        message,
        new RegExp(`^Insufficient evidence to evaluate ${RegExp.escape(rule)}\\. [A-Z][^:]*: ${coverage.status}(?: \\([^()]+\\))?\\.$`),
        `message shape: ${message}`
      );
      checked += 1;
    }
  }
  assert.equal(checked, ruleProbes.length * statuses.length);

  const typing = makeSyntheticReportV3();
  typing.leadArm.probes.keystrokes = { status: "partial", reason: "arm-deadline-exceeded" };
  assert.equal(
    evaluateFailOnRulesV3(typing, null, ["keystrokes"])[0].message,
    "Insufficient evidence to evaluate keystrokes. The typing test: partial (the visit reached its time limit before finishing)."
  );
  const beacons = makeSyntheticReportV3();
  beacons.leadArm.beacons = [];
  beacons.leadArm.probes.beacons = { status: "partial", reason: "arm-deadline-exceeded" };
  assert.equal(
    evaluateFailOnRulesV3(beacons, null, ["beacon-pii"])[0].message,
    "Insufficient evidence to evaluate beacon-pii. Beacons: partial (the visit reached its time limit before finishing)."
  );
});

function makeSummaryOnlyPairV3() {
  const prev = makeSyntheticReportV3({
    reportId: "20261204-d6000000000000000000000000000001",
    scannedAt: "2026-12-04T01:00:00.000Z"
  });
  const curr = makeSyntheticReportV3({
    reportId: "20261204-d6000000000000000000000000000002",
    scannedAt: "2026-12-04T02:00:00.000Z"
  });
  prev.leadArm.network = [];
  prev.leadArm.summary = { ...prev.leadArm.summary, topEntities: [] };
  curr.leadArm.network = [];
  curr.leadArm.summary = {
    ...curr.leadArm.summary,
    topEntities: [{ entity: "listonly.example", parentOrg: "listonly.example", category: "other", requests: 2, domains: 1 }]
  };
  return { prev, curr };
}

test("the entity reason for a visit without requests names a list change only when the lists changed and names unavailable lists when they were", () => {
  const entityReason = (prev: ReturnType<typeof makeSyntheticReportV3>, curr: ReturnType<typeof makeSyntheticReportV3>) => {
    const diff = diffScanReportsV3(prev, curr);
    assert.equal(diff.comparability.families.entities.status, "insufficient-evidence");
    const matches = diff.comparability.families.entities.reasons.filter((r) => /without the requests behind them/.test(r));
    assert.equal(matches.length, 1, `exactly one such reason, got ${JSON.stringify(diff.comparability.families.entities.reasons)}`);
    for (const reason of diff.comparability.families.entities.reasons) {
      assert.doesNotMatch(reason, /summary entities|network rows/, `no internal terms: ${reason}`);
    }
    return matches[0];
  };

  const changed = makeSummaryOnlyPairV3();
  changed.prev.provenance.engineVersions.filterListsDigest = "a".repeat(64);
  changed.curr.provenance.engineVersions.filterListsDigest = "b".repeat(64);
  assert.equal(
    entityReason(changed.prev, changed.curr),
    "Insufficient evidence for entities: the current visit recorded its entities without the requests behind them, and the Brave Shields filter lists changed between visits, so entities known only from Brave Shields filter-list matches could not be left out of the comparison."
  );

  const unavailable = makeSummaryOnlyPairV3();
  unavailable.prev.leadArm.probes.adblockLists = { status: "unavailable", reason: "adblock-engine-unavailable" };
  const unavailableReason = entityReason(unavailable.prev, unavailable.curr);
  assert.doesNotMatch(unavailableReason, /changed/, "unavailable lists are not a list change");
  assert.equal(
    unavailableReason,
    "Insufficient evidence for entities: the current visit recorded its entities without the requests behind them, and Brave Shields filter-list matching was unavailable in the baseline visit, so entities known only from Brave Shields filter-list matches could not be left out of the comparison."
  );

  const both = makeSummaryOnlyPairV3();
  both.prev.provenance.engineVersions.filterListsDigest = "a".repeat(64);
  both.curr.provenance.engineVersions.filterListsDigest = "b".repeat(64);
  both.prev.leadArm.probes.adblockLists = { status: "unavailable", reason: "adblock-engine-unavailable" };
  both.curr.leadArm.probes.adblockLists = { status: "unavailable", reason: "adblock-engine-unavailable" };
  both.prev.leadArm.summary = { ...both.curr.leadArm.summary };
  assert.equal(
    entityReason(both.prev, both.curr),
    "Insufficient evidence for entities: both visits recorded their entities without the requests behind them, and the Brave Shields filter lists changed between visits and Brave Shields filter-list matching was unavailable in both visits, so entities known only from Brave Shields filter-list matches could not be left out of the comparison."
  );

  // Control: with the same lists and matching available, no such reason is given.
  const same = makeSummaryOnlyPairV3();
  const sameDiff = diffScanReportsV3(same.prev, same.curr);
  assert.equal(
    sameDiff.comparability.families.entities.reasons.some((r) => /without the requests behind them/.test(r)),
    false
  );
});

test("corpus summary cards use the singular for one site in every count they print", () => {
  const { buildCorpusSummaryCardsV3 } = loadTsxModule<{
    buildCorpusSummaryCardsV3: (stats: CorpusOverviewStatsV3) => { value: string; label: string; sub: string }[];
  }>("app/_components/v3/CorpusSummaryCardsV3.tsx");
  const base: CorpusOverviewStatsV3 = {
    totalReports: 2,
    distinctSites: 2,
    knownNetworkStatusSites: 1,
    measuredNetworkSites: 1,
    knownKeystrokeStatusSites: 1,
    sitesWithKeystrokePartialCapture: 0,
    sitesWithKeystrokeProbeExercised: 1,
    derivedCountsCurrentSites: 1,
    measuredCnameSites: 1,
    medianThirdPartyDomains: 4,
    sitesWithKeystrokeLeaks: 0,
    sitesWithCnameCloaks: 0,
    sitesWithServerSideTagging: 0,
    topEntities: [],
    topParentOrgs: []
  };
  const subs = (stats: CorpusOverviewStatsV3) => buildCorpusSummaryCardsV3(stats).map((c) => c.sub);
  assert.match(subs({ ...base, includesExampleControl: true })[0], /example\.com control page/);
  assert.doesNotMatch(subs(base)[0], /control page/);

  // One site of two has an unknown status: measured branches.
  const measured = subs(base);
  assert.equal(measured[1], "1 of 1 site loaded with complete network logs. Capture status unknown for 1 other site.");
  assert.equal(measured[2], "1 complete · 0 partial · 0 untested · 1 unknown");

  // One site of two has an unknown status: nothing measured or tested yet.
  const unmeasured = subs({ ...base, measuredNetworkSites: 0, derivedCountsCurrentSites: 0, sitesWithKeystrokeProbeExercised: 0 });
  assert.equal(unmeasured[1], "0 of 1 site loaded with complete network logs. Capture status unknown for 1 other site.");
  assert.equal(unmeasured[2], "0 complete · 0 partial · 1 untested · 1 unknown");
  assert.equal(unmeasured[3], "0 of 1 site loaded with complete network logs. Capture status unknown for 1 other site.");

  // One indexed site, counted under current rules.
  const single = subs({ ...base, distinctSites: 1, totalReports: 1 });
  assert.equal(single[3], "Counted on 1 of 1 site (complete network logs under current rules). Only analytics messages the scanner could read are counted. Tracking aliases (CNAME) on 0/1 complete check.");

  // Plurals stay plural.
  const plural = subs({ ...base, distinctSites: 3, totalReports: 3 });
  assert.equal(plural[1], "1 of 1 site loaded with complete network logs. Capture status unknown for 2 other sites.");
  assert.equal(plural[2], "1 complete · 0 partial · 0 untested · 2 unknown");
  assert.equal(plural[3], "Counted on 1 of 3 sites (complete network logs under current rules). Only analytics messages the scanner could read are counted. Tracking aliases (CNAME) on 0/1 complete check.");
});

test("a loopback scan target carrying credentials is still refused before any visit", async () => {
  await assert.rejects(
    scanSiteV3(
      { url: "http://user:secret@127.0.0.1:9/", consentMode: "observe" },
      { allowTargetLoopback: true }
    ),
    (err: unknown) => err instanceof Error && err.message === "Credentials in URLs are not supported."
  );
});

async function serveBannerFixtureV3(t: { after: (fn: () => Promise<void>) => void }, body: string) {
  const hits: string[] = [];
  const server = http.createServer((req, res) => {
    if (req.url && req.url.startsWith("/clicked/")) {
      hits.push(req.url);
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await closeSharedBrowserV3();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  return { url: `http://127.0.0.1:${addr.port}/`, hits };
}

test("a reject control labelled in another language reads Found and is not clicked", async (t) => {
  const { url, hits } = await serveBannerFixtureV3(
    t,
    `<!doctype html><html lang="fr"><body>
      <main><h1>Boutique</h1><p>Contenu de la page pour le test du bandeau.</p></main>
      <div class="qc-cmp2-summary-buttons" style="position:fixed;bottom:0;left:0;right:0;background:#fff;padding:16px;">
        <p>Nous utilisons des cookies.</p>
        <button id="qc-reject" mode="secondary" style="width:160px;height:40px;">Tout refuser</button>
        <button id="qc-accept" mode="primary" style="width:160px;height:40px;">Tout accepter</button>
      </div>
      <script>
        document.getElementById("qc-reject").addEventListener("click", () => { fetch("/clicked/reject"); });
        document.getElementById("qc-accept").addEventListener("click", () => { fetch("/clicked/accept"); });
      </script>
    </body></html>`
  );

  const report = await scanSiteV3(
    { url, consentMode: "reject-all", scrollCheck: false, activeInputProbe: false, policyCheck: false },
    { allowLoopbackFixture: true, passiveDwellMs: 250, resolveCnameChain: async () => ({ chain: [], terminated: true }) }
  );

  const banner = report.leadArm.consent.banner;
  assert.equal(banner.detected, true);
  assert.equal(banner.cmp, "Quantcast Choice");
  assert.equal(banner.hasFirstLayerReject, true, "detection uses the original match");
  assert.equal(
    report.leadArm.consent.interaction.clicked,
    false,
    `only an explicit reject label may be clicked, got ${JSON.stringify(report.leadArm.consent.interaction)}`
  );
  assert.deepEqual(hits, [], "neither button may be clicked on a reject arm");

  const pageHtml = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
    report,
    initialTab: "privacy-signals"
  });
  assertPageMatchV3(pageHtml, /Reject control: Found/);
  assertPageNoMatchV3(pageHtml, /Reject control: Not detected by this scanner/);
});

async function serveTypingFixtureV3(
  t: { after: (fn: () => Promise<void>) => void },
  pages: { main: string; frame?: string }
) {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(req.url === "/frame" && pages.frame ? pages.frame : pages.main);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await closeSharedBrowserV3();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  return `http://127.0.0.1:${addr.port}/`;
}

async function scanTypingFixtureV3(url: string) {
  const report = await scanSiteV3(
    { url, consentMode: "observe", scrollCheck: false, activeInputProbe: true, policyCheck: false },
    {
      allowLoopbackFixture: true,
      passiveDwellMs: 250,
      inputDwellMs: 100,
      resolveCnameChain: async () => ({ chain: [], terminated: true })
    }
  );
  return {
    probe: report.leadArm.probes.keystrokes,
    phase: report.leadArm.phases.find((p) => p.name === "active-input"),
    keystrokes: report.leadArm.keystrokes,
    report
  };
}

const FIELD_STYLE = "width:220px;height:28px;display:block;margin:8px";
// A frame whose own page breaks the document query the typing test runs, so its check throws.
const THROWING_FRAME = `<!doctype html><html><body>
  <input type="text" name="name" style="${FIELD_STYLE}">
  <script>Document.prototype.querySelectorAll = function () { throw new Error("refused"); };</script>
</body></html>`;

test("a frame that typed a field and refused another makes the typing test partial", async (t) => {
  const url = await serveTypingFixtureV3(t, {
    main: `<!doctype html><html><body><main><h1>Contact</h1><p>Contact form page for the typing test.</p>
      <input type="text" name="name" style="${FIELD_STYLE}">
      <input type="email" id="refuses" name="email" style="${FIELD_STYLE}">
      <script>
        document.getElementById("refuses").addEventListener("input", (e) => { e.target.value = ""; });
      </script>
    </main></body></html>`
  });
  const { probe, phase, keystrokes } = await scanTypingFixtureV3(url);
  assert.equal(keystrokes.fieldsTyped, 1, "the field that kept its value was typed");
  assert.deepEqual(probe, { status: "partial", reason: "input-readback-failed", omittedCount: 1 });
  assert.equal(phase?.status, "partial");
  assert.equal(phase?.reason, "input-readback-failed");
});

test("a frame whose typing check threw makes the typing test partial with a recorded reason", async (t) => {
  const url = await serveTypingFixtureV3(t, {
    main: `<!doctype html><html><body><main><h1>Contact</h1><p>Contact form page for the typing test.</p>
      <input type="text" name="name" style="${FIELD_STYLE}">
      <iframe src="/frame" style="width:400px;height:200px"></iframe>
    </main></body></html>`,
    frame: THROWING_FRAME
  });
  const { probe, phase, keystrokes, report } = await scanTypingFixtureV3(url);
  assert.equal(report.leadArm.loadOutcome, "ok");
  assert.equal(keystrokes.fieldsTyped, 1, "the main frame field was typed");
  assert.deepEqual(probe, { status: "partial", reason: "input-frame-unchecked" });
  assert.equal(phase?.status, "partial");
  assert.equal(phase?.reason, "input-frame-unchecked");
});

test("with no field typed, a frame whose typing check threw is partial rather than a finding of no fields", async (t) => {
  const url = await serveTypingFixtureV3(t, {
    main: `<!doctype html><html><body><main><h1>Article</h1><p>An article page with an embedded form frame.</p>
      <iframe src="/frame" style="width:400px;height:200px"></iframe>
    </main></body></html>`,
    frame: THROWING_FRAME
  });
  const { probe, phase, keystrokes, report } = await scanTypingFixtureV3(url);
  assert.equal(report.leadArm.loadOutcome, "ok");
  assert.equal(keystrokes.fieldsTyped, 0);
  assert.deepEqual(probe, { status: "partial", reason: "input-frame-unchecked" });
  assert.equal(phase?.status, "partial");
  assert.notEqual(phase?.reason, "no-eligible-input-fields");
  const violations = evaluateFailOnRulesV3(report, null, ["keystrokes"]);
  assert.deepEqual(violations.map((v) => v.kind), ["insufficient-evidence"], "fail-on must not pass an unchecked frame");
});

test("typing frame tallies mark a refused value in a frame that also typed, and mark a timed-out or thrown check as unchecked", () => {
  const result = (fieldsTyped: number, readbackFailedFields: number) => ({
    fieldsTyped,
    fieldsAttempted: fieldsTyped + readbackFailedFields,
    readbackFailedFields,
    shadowDomFieldsTyped: 0,
    fieldTypes: fieldsTyped > 0 ? ["text"] : []
  });
  const table: [Parameters<typeof tallyTypingFrameOutcomeV3>[0], ReturnType<typeof tallyTypingFrameOutcomeV3>][] = [
    [result(2, 0), { fieldsTyped: 2, readbackFailedFields: 0, readbackFailedFrame: false, uncheckedFrame: false }],
    [result(1, 1), { fieldsTyped: 1, readbackFailedFields: 1, readbackFailedFrame: true, uncheckedFrame: false }],
    [result(0, 2), { fieldsTyped: 0, readbackFailedFields: 2, readbackFailedFrame: true, uncheckedFrame: false }],
    [result(0, 0), { fieldsTyped: 0, readbackFailedFields: 0, readbackFailedFrame: false, uncheckedFrame: false }],
    ["timeout", { fieldsTyped: 0, readbackFailedFields: 0, readbackFailedFrame: false, uncheckedFrame: true }],
    ["error", { fieldsTyped: 0, readbackFailedFields: 0, readbackFailedFrame: false, uncheckedFrame: true }]
  ];
  for (const [outcome, expected] of table) {
    assert.deepEqual(tallyTypingFrameOutcomeV3(outcome), expected, JSON.stringify(outcome));
  }
});

test("typing test coverage is partial for a refused value or an unchecked frame and never reads as no eligible fields when a frame went unchecked", () => {
  const base = { fieldsTyped: 0, deadlineExceeded: false, readbackFailedFields: 0, readbackFailedFrames: 0, uncheckedFrames: 0 };
  const table: [Partial<typeof base>, ReturnType<typeof decideTypingTestCoverageV3>][] = [
    [{ fieldsTyped: 2 }, { probe: null, phaseStatus: "completed" }],
    [
      { fieldsTyped: 1, readbackFailedFields: 1, readbackFailedFrames: 1 },
      { probe: { status: "partial", reason: "input-readback-failed", omittedCount: 1 }, phaseStatus: "partial", phaseReason: "input-readback-failed" }
    ],
    [
      { fieldsTyped: 1, uncheckedFrames: 1 },
      { probe: { status: "partial", reason: "input-frame-unchecked" }, phaseStatus: "partial", phaseReason: "input-frame-unchecked" }
    ],
    [
      { fieldsTyped: 1, readbackFailedFields: 2, readbackFailedFrames: 1, uncheckedFrames: 1 },
      { probe: { status: "partial", reason: "input-readback-failed", omittedCount: 2 }, phaseStatus: "partial", phaseReason: "input-readback-failed" }
    ],
    [
      { fieldsTyped: 1, uncheckedFrames: 1, deadlineExceeded: true },
      { probe: { status: "partial", reason: "arm-deadline-exceeded" }, phaseStatus: "partial", phaseReason: "arm-deadline-exceeded" }
    ],
    [
      { deadlineExceeded: true },
      { probe: { status: "partial", reason: "arm-deadline-exceeded" }, phaseStatus: "partial", phaseReason: "arm-deadline-exceeded" }
    ],
    [
      { uncheckedFrames: 1 },
      { probe: { status: "partial", reason: "input-frame-unchecked" }, phaseStatus: "partial", phaseReason: "input-frame-unchecked" }
    ],
    [
      { readbackFailedFields: 1, readbackFailedFrames: 1, uncheckedFrames: 1 },
      { probe: { status: "skipped", reason: "input-readback-failed", omittedCount: 1 }, phaseStatus: "skipped", phaseReason: "input-readback-failed" }
    ],
    [
      {},
      { probe: { status: "skipped", reason: "no-eligible-input-fields" }, phaseStatus: "skipped", phaseReason: "no-eligible-input-fields" }
    ]
  ];
  for (const [overrides, expected] of table) {
    assert.deepEqual(decideTypingTestCoverageV3({ ...base, ...overrides }), expected, JSON.stringify(overrides));
  }
});

test("the unchecked-frame typing test reason has a reader label and no surface prints the raw token", () => {
  const label = formatProbeReasonV3("input-frame-unchecked");
  assert.equal(label, "one or more frames of the page could not be checked for input fields");
  assert.notEqual(label, formatProbeReasonV3("an-unknown-token"), "must not fall back to the generic label");

  for (const fieldsTyped of [0, 2]) {
    const report = makeSyntheticReportV3({ reportId: `20261204-d9000000000000000000000000000${fieldsTyped}0${fieldsTyped}` });
    report.leadArm.keystrokes = { ...report.leadArm.keystrokes, fieldsTyped, leaks: [] };
    report.leadArm.summary.keystrokeLeaksCount = 0;
    report.leadArm.probes.keystrokes = { status: "partial", reason: "input-frame-unchecked" };
    const pageHtml = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
      report,
      initialTab: "privacy-signals"
    });
    const pdfHtml = renderReportV3PrintHtml(report);
    const markdown = formatReportMarkdownV3(report);
    for (const [surface, text] of [["page", pageHtml], ["PDF", pdfHtml], ["Markdown", markdown]] as const) {
      assert.doesNotMatch(text, /input-frame-unchecked/, `${surface} must not print the raw token (fields typed ${fieldsTyped})`);
    }
    assertPageMatchV3(pageHtml, /could not be checked for input fields/);
    assertPageMatchV3(pdfHtml, /could not be checked for input fields/);
  }
});

test("the PDF does not say a page had no eligible input fields when the typing test could not check for them", () => {
  for (const probe of [
    { status: "partial", reason: "input-frame-unchecked" },
    { status: "partial", reason: "arm-deadline-exceeded" },
    { status: "partial", reason: "input-probe-error" }
  ] as const) {
    const report = makeSyntheticReportV3({ reportId: "20261206-d9000000000000000000000000000001" });
    report.leadArm.keystrokes = { ...report.leadArm.keystrokes, fieldsTyped: 0, leaks: [] };
    report.leadArm.summary.keystrokeLeaksCount = 0;
    report.leadArm.probes.keystrokes = probe;
    const pdfHtml = renderReportV3PrintHtml(report);
    assertPageNoMatchV3(pdfHtml, /0 eligible input fields/, `${probe.reason} is not a count of eligible fields`);
    assertPageMatchV3(pdfHtml, /The typing test: partial \(/);
    assertPageMatchV3(pdfHtml, /no field was exercised, so pre-submission transmission could not be tested/);
  }

  // A page checked in full with no eligible field keeps the count.
  const none = makeSyntheticReportV3({ reportId: "20261206-d9000000000000000000000000000002" });
  none.leadArm.keystrokes = { ...none.leadArm.keystrokes, fieldsTyped: 0, leaks: [] };
  none.leadArm.summary.keystrokeLeaksCount = 0;
  none.leadArm.probes.keystrokes = { status: "skipped", reason: "no-eligible-input-fields" };
  assertPageMatchV3(renderReportV3PrintHtml(none), /The typing test: not exercised \(0 eligible input fields/);
});

test("an older report keeps typing test phase requests counted in the waterfall while the phase status and reason stay withheld", () => {
  const older = makeSyntheticReportV3({ reportId: "20261204-d2000000000000000000000000000001" });
  older.leadArm.probes.adblockLists = { status: "complete" };
  older.provenance.scannerVersion = "sbl-v3.0.0";
  older.leadArm.phases = [
    { name: "passive-load", startedAtMs: 0, endedAtMs: 1_000, status: "completed" },
    { name: "consent-choice", startedAtMs: 1_000, endedAtMs: 1_500, status: "completed" },
    { name: "scroll-interaction", startedAtMs: 1_500, endedAtMs: 2_000, status: "completed" },
    { name: "active-input", startedAtMs: 2_000, endedAtMs: 2_100, status: "skipped", reason: "no-eligible-input-fields" },
    { name: "policy-check", startedAtMs: 2_100, endedAtMs: 2_500, status: "completed" }
  ];
  const template = older.leadArm.network[0];
  older.leadArm.network = [
    { ...template, id: 1, phase: "passive-load", shields: { ...template.shields, blocked: false } },
    { ...template, id: 2, phase: "active-input", shields: { ...template.shields, blocked: false } },
    { ...template, id: 3, phase: "active-input", shields: { ...template.shields, blocked: false } }
  ];

  const pub = toPublicScanReportV3(older);
  assert.equal(pub.leadArm.phases.some((p) => p.name === "active-input"), false, "the phase record stays withheld");

  const rows = buildPhaseTimelineV3(pub.leadArm);
  const total = rows.reduce((sum, row) => sum + row.totalRequests, 0);
  assert.equal(total, 3, `every recorded request stays counted, got ${JSON.stringify(rows)}`);
  const typingRow = rows.find((row) => row.phase === "active-input");
  assert.ok(typingRow, "the typing test phase keeps a waterfall row for its requests");
  assert.equal(typingRow.totalRequests, 2);
  assert.equal(typingRow.status, undefined, "no status is made up for a withheld phase");
  assert.equal(typingRow.durationMs, undefined, "no duration is made up for a withheld phase");
  assert.deepEqual(
    rows.map((row) => row.phase),
    ["passive-load", "consent-choice", "scroll-interaction", "active-input", "policy-check"],
    "rows stay in visit order"
  );

  const pageHtml = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", { report: older });
  assertPageMatchV3(pageHtml, /Phases: 4\/4 completed/);
  assertPageMatchV3(
    pageHtml,
    /<strong>4\. Typing Test<\/strong> <span[^>]*>\(status withheld: older or unrecognized scanner version\)<\/span>/
  );
  assertPageMatchV3(pageHtml, /2 requests · 0 tracking/);
  assertPageNoMatchV3(pageHtml, /no-eligible-input-fields/);
  assertPageNoMatchV3(pageHtml, /4\. Typing Test<\/strong> <span[^>]*>\(\d+ms\)/);

  // Control: a current report keeps its recorded phase row with its duration and no withheld note.
  const current = structuredClone(older);
  current.provenance.scannerVersion = SCANNER_V3_VERSION;
  const currentRows = buildPhaseTimelineV3(current.leadArm);
  assert.equal(currentRows.find((row) => row.phase === "active-input")?.durationMs, 100);
  assert.equal(currentRows.find((row) => row.phase === "active-input")?.status, "skipped");
});

async function serveCookieFixtureV3(t: { after: (fn: () => Promise<void>) => void }, routes: Record<string, string>) {
  const server = http.createServer((req, res) => {
    const pathOnly = (req.url ?? "/").split("?")[0];
    res.writeHead(routes[pathOnly] ? 200 : 404, { "content-type": "text/html; charset=utf-8" });
    const port = (server.address() as { port: number }).port;
    res.end((routes[pathOnly] ?? "not found").replaceAll("PORT_PLACEHOLDER", String(port)));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await closeSharedBrowserV3();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  return addr.port;
}

const ONETRUST_GRANTED = "groups=C0001%3A1%2CC0002%3A1%2CC0004%3A1&interactionCount=1";
const ONETRUST_DENIED = "groups=C0001%3A1%2CC0002%3A0%2CC0004%3A0&interactionCount=1";

test("consent cookies count only when they apply to the page, belong to the scanned site and are the one applicable copy", async (t) => {
  const port = await serveCookieFixtureV3(t, {
    "/shop/": `<!doctype html><html><body><main><h1>Shop</h1><p>Shop page for the consent cookie rule.</p></main>
      <script>
        // A first-party Cookiebot cookie scoped to another path of the site.
        document.cookie = "CookieConsent=" + encodeURIComponent("{stamp:'saved',necessary:true,marketing:true,statistics:true}") + "; path=/other";
        // Exactly one applicable first-party Didomi cookie (the control).
        document.cookie = "didomi_token=abc; path=/";
      </script>
      <!-- Another site's consent cookie, set from its own frame. -->
      <iframe src="http://localhost:PORT_PLACEHOLDER/vendor" style="width:300px;height:100px"></iframe>
    </body></html>`,
    "/vendor": `<!doctype html><html><body><p>Vendor frame</p>
      <script>document.cookie = "OptanonConsent=${ONETRUST_GRANTED}; path=/; SameSite=None; Secure";</script>
    </body></html>`,
    "/twin/": `<!doctype html><html><body><main><h1>Twin</h1><p>Page with two applicable consent cookies.</p></main>
      <script>
        document.cookie = "OptanonConsent=${ONETRUST_GRANTED}; path=/";
        document.cookie = "OptanonConsent=${ONETRUST_DENIED}; path=/twin";
        document.cookie = "OptanonAlertBoxClosed=2026-05-16T08:00:00.000Z; path=/";
        document.cookie = "CookieConsent=" + encodeURIComponent("{stamp:'saved',necessary:true,marketing:false,statistics:false}") + "; path=/";
      </script>
    </body></html>`
  });

  const scan = (path: string) =>
    scanSiteV3(
      { url: `http://127.0.0.1:${port}${path}`, consentMode: "observe", scrollCheck: false, activeInputProbe: false, policyCheck: false },
      { allowLoopbackFixture: true, passiveDwellMs: 400, resolveCnameChain: async () => ({ chain: [], terminated: true }) }
    );

  const shop = await scan("/shop/");
  const jar = shop.leadArm.cookies.map((c) => `${c.name}@${c.domain}${c.path}:${c.thirdParty ? "3p" : "1p"}`).sort();
  assert.ok(jar.includes("OptanonConsent@localhost/:3p"), `the vendor cookie must be in the jar, got ${JSON.stringify(jar)}`);
  assert.ok(jar.includes("CookieConsent@127.0.0.1/other:1p"), `the other-path cookie must be in the jar, got ${JSON.stringify(jar)}`);
  assert.deepEqual(
    shop.leadArm.consent.verification.cmpCookies.map((c) => c.cookieName),
    ["didomi_token"],
    "only the one applicable first-party consent cookie is published"
  );

  const twin = await scan("/twin/");
  assert.deepEqual(
    twin.leadArm.consent.verification.cmpCookies,
    [{ cmp: "Cookiebot", cookieName: "CookieConsent", state: "denied" }],
    "two applicable OptanonConsent copies give no answer; the single CookieConsent still counts"
  );
});

test("consent verification applies the older party, applicability and single-copy rule to every CMP cookie and the settled-status gate to TCF", () => {
  const noApis: RawConsentApisSnapshotV3 = {
    tcf: { present: false, gdprApplies: null, eventStatus: null, purposeConsents: {} },
    gpp: { present: false, applicableSections: [], gppStringPresent: false },
    usp: { present: false, uspString: null }
  };
  const granted = "groups=C0001:1,C0002:1,C0004:1&interactionCount=1";
  const cookie = (overrides: Partial<RawCmpCookieV3>): RawCmpCookieV3 => ({
    name: "OptanonConsent",
    value: granted,
    domain: ".shop.example",
    path: "/",
    appliesToPage: true,
    ...overrides
  });
  const verify = (rawCmpCookies: RawCmpCookieV3[], pageHostname: string | null = "www.shop.example", apis = noApis) =>
    evaluateConsentVerificationV3({
      mode: "reject-all",
      clicked: true,
      clickedAtMs: 500,
      apis,
      googleConsentMode: [],
      rawCmpCookies,
      pageHostname
    });

  // One applicable first-party copy speaks for the page.
  const closed = cookie({ name: "OptanonAlertBoxClosed", value: "2026-05-16T08:00:00.000Z" });
  assert.equal(verify([cookie({}), { ...closed, appliesToPage: false }]).consistency, "inconclusive");
  assert.equal(verify([cookie({}), { ...closed, domain: "vendor.example" }]).consistency, "inconclusive");
  const single = verify([cookie({}), closed]);
  assert.deepEqual(single.cmpCookies, [{ cmp: "OneTrust", cookieName: "OptanonConsent", state: "granted" }]);
  assert.equal(single.consistency, "contradicted");

  // Another site's cookie, a cookie that does not apply to the page, two applicable copies, or no page: no answer.
  const cases: [string, RawCmpCookieV3[], string | null][] = [
    ["another site's cookie", [cookie({ domain: "vendor.example" })], "www.shop.example"],
    ["a cookie that does not apply to the page", [cookie({ path: "/other", appliesToPage: false })], "www.shop.example"],
    ["two applicable copies", [cookie({}), cookie({ domain: "www.shop.example", value: "groups=C0001:1,C0002:0,C0004:0" })], "www.shop.example"],
    ["no page hostname", [cookie({})], null]
  ];
  for (const [label, cookies, host] of cases) {
    const result = verify(cookies, host);
    assert.deepEqual(result.cmpCookies, [], `${label}: no cmpCookies entry`);
    assert.equal(result.consistency, "inconclusive", `${label}: no signal, so no verdict`);
  }

  // Cookiebot's CookieConsent follows the same rule.
  const cookiebotValue = encodeURIComponent("{stamp:'saved',necessary:true,marketing:true,statistics:true}");
  assert.deepEqual(verify([cookie({ name: "CookieConsent", value: cookiebotValue })]).cmpCookies, [
    { cmp: "Cookiebot", cookieName: "CookieConsent", state: "granted" }
  ]);
  assert.deepEqual(verify([cookie({ name: "CookieConsent", value: cookiebotValue, domain: "vendor.example" })]).cmpCookies, []);
  assert.deepEqual(
    verify([
      cookie({ name: "CookieConsent", value: cookiebotValue }),
      cookie({ name: "CookieConsent", value: cookiebotValue, domain: "www.shop.example" })
    ]).cmpCookies,
    []
  );

  // TCF purpose values count only when GDPR applies and the status is settled.
  const tcf = (gdprApplies: boolean | null, eventStatus: string | null): RawConsentApisSnapshotV3 => ({
    ...noApis,
    tcf: { present: true, gdprApplies, eventStatus, purposeConsents: { "1": true, "3": true },
        purposeLegitimateInterests: { "1": false, "3": false }, publisherRestrictions: "none" }
  });
  assert.equal(verify([], "www.shop.example", tcf(true, "useractioncomplete")).tcf.state, "granted");
  assert.equal(verify([], "www.shop.example", tcf(true, "tcloaded")).tcf.state, "granted");
  assert.equal(verify([], "www.shop.example", tcf(false, "useractioncomplete")).tcf.state, "unknown");
  assert.equal(verify([], "www.shop.example", tcf(null, "useractioncomplete")).tcf.state, "unknown");
  assert.equal(verify([], "www.shop.example", tcf(true, "cmpuishown")).tcf.state, "unknown");
  assert.equal(verify([], "www.shop.example", tcf(true, null)).tcf.state, "unknown");
  assert.equal(verify([], "www.shop.example", tcf(true, "cmpuishown")).consistency, "inconclusive");
  assert.equal(verify([], "www.shop.example", tcf(true, "useractioncomplete")).consistency, "contradicted");
});

function makeConsentRulesReportV3(scannerVersion: string, reportId: string): ScanReportV3 {
  const report = makeSyntheticReportV3({ reportId, canonicalDomain: "shop.example", finalUrl: "https://shop.example/" });
  report.provenance.scannerVersion = scannerVersion;
  report.leadArm.conditions.consentMode = "reject-all";
  report.leadArm.consent = {
    mode: "reject-all",
    banner: { detected: true, cmp: "OneTrust", hasFirstLayerAccept: true, hasFirstLayerReject: true, hasSettingsEntry: true },
    interaction: { attempted: true, clicked: true, layer: 1, clickedAtMs: 400, matchedText: "Reject all" },
    verification: {
      tcf: { present: true, gdprApplies: true, eventStatus: "useractioncomplete", state: "granted" },
      gpp: { present: false, applicableSections: [], state: "unavailable" },
      usp: { present: false, optOutSale: null },
      googleConsentMode: [],
      cmpCookies: [{ cmp: "OneTrust", cookieName: "OptanonConsent", state: "granted" }],
      consistency: "contradicted"
    }
  };
  report.leadArm.keystrokes = { ...report.leadArm.keystrokes, fieldsTyped: 2, fieldTypes: ["text"] };
  report.leadArm.probes.keystrokes = { status: "complete" };
  return report;
}

const CONSENT_AND_TYPING_NOTICE =
  "This visit was recorded by an older or unrecognized scanner version whose consent verification and typing test rules have since changed, so consent verification and typing test results are not shown.";
const CONSENT_AND_TYPING_DIFF_REASON =
  "Insufficient evidence: at least one visit was recorded by an older or unrecognized scanner version, whose consent verification and typing test rules have since changed.";

function passiveVisit(report: ScanReportV3): ScanReportV3 {
  // A historical active choice cannot establish that its control was activated.
  // Use passive visits to isolate the individual detector version boundaries.
  report.leadArm.conditions.consentMode = "observe";
  report.leadArm.consent = makeSyntheticReportV3().leadArm.consent;
  return report;
}

test("sbl-v3.1.0 reports withhold consent verification and the typing test", () => {

  const stored = makeConsentRulesReportV3("sbl-v3.1.0", "20261204-d8000000000000000000000000000001");
  const pub = toPublicScanReportV3(stored);
  assert.deepEqual(pub.leadArm.consent.verification, {
    tcf: { present: false, gdprApplies: null, eventStatus: null, state: "unavailable" },
    gpp: { present: false, applicableSections: [], state: "unavailable" },
    usp: { present: false, optOutSale: null },
    googleConsentMode: [],
    cmpCookies: [],
    consistency: "unavailable",
    reason: "recorded-by-older-scanner"
  });
  // The typing test completeness rule also changed in sbl-v3.2.0, so the typing test is withheld too.
  assert.deepEqual(pub.leadArm.probes.keystrokes, { status: "unavailable", reason: "recorded-by-older-scanner" });
  assert.equal(pub.leadArm.keystrokes.fieldsTyped, 0);
  // Fingerprinting, the click and the arm label stay as recorded after sbl-v3.1.0.
  assert.equal(pub.leadArm.consent.interaction.clicked, true);
  assert.equal(pub.leadArm.label, stored.leadArm.label);
  const notices = pub.highlights.filter((h) => h.id === "older-scanner-withheld");
  assert.equal(notices.length, 1);
  assert.equal(notices[0].detail, CONSENT_AND_TYPING_NOTICE);

  assert.deepEqual(validateScanReportV3(pub), [], "the public view of a sbl-v3.1.0 report validates");
  assert.doesNotThrow(() => serializePublicSeedReportV3(stored));
  const badProbe = structuredClone(pub);
  badProbe.leadArm.probes.fingerprinting = { status: "unavailable", reason: "recorded-by-older-scanner" };
  assert.ok(
    validateScanReportV3(badProbe).some((issue) => /probes\.fingerprinting\.reason/.test(issue)),
    "fingerprinting withheld for an older scanner is allowed only before sbl-v3.1.0"
  );
  const current = makeConsentRulesReportV3(SCANNER_V3_VERSION, "20261204-d8000000000000000000000000000002");
  current.leadArm.consent.verification.reason = "recorded-by-older-scanner";
  current.leadArm.consent.verification.consistency = "unavailable";
  assert.ok(
    validateScanReportV3(current).some((issue) => /consent\.verification\.reason/.test(issue)),
    "a current report may not carry the withheld consent verification reason"
  );

  const pageHtml = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
    report: stored,
    initialTab: "privacy-signals"
  });
  assertPageMatchV3(pageHtml, /Verification: withheld \(older or unrecognized scanner version\)/);
  assertPageNoMatchV3(pageHtml, /contradicted/);
  assertPageMatchV3(pageHtml, /The typing test \(withheld\)/);

  // Control: the current scanner's report keeps its verdict.
  const currentPub = toPublicScanReportV3(makeConsentRulesReportV3(SCANNER_V3_VERSION, "20261204-d8000000000000000000000000000003"));
  assert.equal(currentPub.leadArm.consent.verification.consistency, "contradicted");
  assert.equal(currentPub.highlights.some((h) => h.id === "older-scanner-withheld"), false);
});

test("a diff of two sbl-v3.1.0 visits withholds the consent and typing test families with a reason naming both rules", () => {
  // Visits from different scanner versions are already not comparable as a whole.
  const previous = makeConsentRulesReportV3("sbl-v3.1.0", "20261204-d8000000000000000000000000000004");
  previous.scannedAt = "2026-12-01T01:00:00.000Z";
  const current = makeConsentRulesReportV3("sbl-v3.1.0", "20261204-d8000000000000000000000000000005");
  current.scannedAt = "2026-12-01T02:00:00.000Z";
  const diff = diffScanReportsV3(passiveVisit(previous), passiveVisit(current));
  assert.equal(diff.comparability.families.consent.status, "insufficient-evidence");
  assert.deepEqual(diff.comparability.families.consent.reasons, [CONSENT_AND_TYPING_DIFF_REASON]);
  assert.deepEqual(diff.comparability.families.keystrokes.reasons, [CONSENT_AND_TYPING_DIFF_REASON]);
  assert.equal(
    diff.comparability.families.fingerprinting.reasons.some((r) => /older or unrecognized scanner version/.test(r)),
    false,
    "fingerprinting is not withheld after sbl-v3.1.0"
  );
});

test("the older-version predicates share one parse, hold the pre-release rule at each step and never call the current scanner older", () => {
  const table: [string | undefined, boolean, boolean][] = [
    // version, before sbl-v3.1.0, before sbl-v3.2.0
    ["sbl-v3.0.0", true, true],
    ["sbl-v3.1.0-rc.1", true, true],
    ["sbl-v3.1.0", false, true],
    ["sbl-v3.1.4", false, true],
    ["sbl-v3.1.0+build", false, true],
    ["sbl-v3.2.0-rc.1", false, true],
    ["sbl-v3.2.0", false, false],
    ["sbl-v3.2.0+build", false, false],
    ["sbl-v3.2.1", false, false],
    ["sbl-v3.10.0", false, false],
    ["sbl-v4.0.0", false, false],
    ["sbl-v2.9.0", true, true],
    ["", true, true],
    [undefined, true, true],
    ["scanner-build-1234", true, true]
  ];
  for (const [version, pre31, pre32] of table) {
    assert.equal(isPreV31ScannerVersionV3(version), pre31, `isPreV31ScannerVersionV3(${JSON.stringify(version)})`);
    assert.equal(isPreV32ScannerVersionV3(version), pre32, `isPreV32ScannerVersionV3(${JSON.stringify(version)})`);
  }
  assert.equal(isPreV31ScannerVersionV3(SCANNER_V3_VERSION), false);
  assert.equal(isPreV32ScannerVersionV3(SCANNER_V3_VERSION), false);
});


/** A report carrying a typing test transmission, a fingerprinting row and a typing test phase with its requests. */
function makeTypingRulesReportV3(scannerVersion: string, reportId: string): ScanReportV3 {
  const report = makeConsentRulesReportV3(scannerVersion, reportId);
  report.leadArm.keystrokes = {
    fieldsTyped: 2,
    iframeFieldsTyped: 0,
    shadowDomFieldsTyped: 0,
    fieldTypes: ["email"],
    leaks: [
      {
        domain: "leak.tracker.example",
        registrableDomain: "tracker.example",
        thirdParty: true,
        transport: "http-body",
        encoding: "raw",
        phase: "active-input"
      }
    ]
  };
  report.leadArm.summary.keystrokeLeaksCount = 1;
  report.leadArm.fingerprinting = [
    {
      kind: "canvas",
      count: 3,
      realms: ["main"],
      apis: ["canvas2d.toDataURL"],
      scriptDomains: ["fp.tracker.example"],
      evidence: {}
    }
  ];
  report.leadArm.summary.fingerprintKindsCount = 1;
  report.leadArm.phases = [
    { name: "passive-load", startedAtMs: 0, endedAtMs: 1_000, status: "completed" },
    { name: "consent-choice", startedAtMs: 1_000, endedAtMs: 1_500, status: "completed" },
    { name: "scroll-interaction", startedAtMs: 1_500, endedAtMs: 2_000, status: "completed" },
    { name: "active-input", startedAtMs: 2_000, endedAtMs: 2_300, status: "completed" },
    { name: "policy-check", startedAtMs: 2_300, endedAtMs: 2_500, status: "completed" }
  ];
  const template = report.leadArm.network[0];
  report.leadArm.network = [
    { ...template, id: 1, phase: "passive-load", shields: { ...template.shields, blocked: false } },
    { ...template, id: 2, phase: "active-input", shields: { ...template.shields, blocked: false } }
  ];
  report.leadArm.summary = buildArmSummaryV3(report.leadArm);
  report.highlights = buildReportHighlightsV3(report.leadArm, report.canonicalDomain);
  return report;
}

test("the current scanner preserves older results and separates measurements across the scroll and proxy changes", () => {
  const older = makeTypingRulesReportV3("sbl-v3.4.0", "20261204-da0000000000000000000000000000a1");
  const current = makeTypingRulesReportV3(SCANNER_V3_VERSION, "20261204-da0000000000000000000000000000a2");
  const previous = toPublicScanReportV3(older);
  assert.equal(previous.provenance.scannerVersion, "sbl-v3.4.0");
  assert.deepEqual(previous.leadArm.keystrokes.leaks, older.leadArm.keystrokes.leaks);
  current.scannedAt = "2026-12-04T02:00:00.000Z";
  const diff = diffScanReportsV3(previous, current);
  for (const family of ["keystrokes", "beacons"] as const) {
    assert.equal(diff.comparability.families[family].status, "insufficient-evidence");
    assert.ok(diff.comparability.families[family].reasons.some((reason) => /scanner version changed/.test(reason)));
  }
  assert.deepEqual(diff.regressions, []);
});

test("a report from sbl-v3.1.0 to before sbl-v3.2.0 withholds its typing test on every surface and keeps fingerprinting", () => {
  for (const version of ["sbl-v3.1.0", "sbl-v3.1.4", "sbl-v3.2.0-rc.1"]) {
    const stored = makeTypingRulesReportV3(version, "20261204-d9000000000000000000000000000001");
    const withComparison = structuredClone(stored);
    withComparison.comparisonArms = [
      {
        ...structuredClone(stored.leadArm),
        armId: "gpc-enabled",
        label: "GPC enabled",
        conditions: { ...stored.leadArm.conditions, gpcEnabled: true },
        fingerprinting: [
          ...stored.leadArm.fingerprinting,
          { kind: "audio", count: 1, realms: ["main"], apis: ["AudioBuffer.getChannelData"], scriptDomains: [], evidence: {} }
        ],
        summary: { ...stored.leadArm.summary, fingerprintKindsCount: 2 }
      }
    ];
    withComparison.comparisons = [
      {
        baselineArmId: "baseline",
        variantArmId: "gpc-enabled",
        axis: "gpc",
        requestsDelta: 0,
        thirdPartyRequestsDelta: 0,
        thirdPartyDomainsDelta: 0,
        cookiesDelta: 0,
        beaconsDelta: 0,
        fingerprintKindsDelta: 1,
        keystrokeLeaksDelta: 1,
        entitiesRemoved: [],
        entitiesAdded: [],
        shieldsBlockedCount: 0
      }
    ];

    // 1. Public view: the typing test is withheld with the same token as before sbl-v3.1.0.
    const pub = toPublicScanReportV3(withComparison);
    assert.deepEqual(pub.leadArm.probes.keystrokes, { status: "unavailable", reason: "recorded-by-older-scanner" }, version);
    assert.deepEqual(pub.leadArm.keystrokes, {
      fieldsTyped: 0,
      iframeFieldsTyped: 0,
      shadowDomFieldsTyped: 0,
      fieldTypes: [],
      leaks: []
    });
    assert.equal(pub.leadArm.summary.keystrokeLeaksCount, 0);
    // The historic consent choice lacks evidence of activation. Its other
    // observations remain readable even though we suppress the whole pair.
    assert.deepEqual(pub.comparisons, []);
    assert.equal(pub.leadArm.phases.some((p) => p.name === "active-input"), false, "the typing test phase status stays withheld");
    // Fingerprinting, the click and the label keep the sbl-v3.1.0 threshold.
    assert.equal(pub.leadArm.fingerprinting.length, 1, version);
    assert.deepEqual(pub.leadArm.probes.fingerprinting, stored.leadArm.probes.fingerprinting);
    assert.equal(pub.leadArm.summary.fingerprintKindsCount, 1);
    const observe = structuredClone(withComparison);
    for (const arm of [observe.leadArm, ...observe.comparisonArms]) {
      arm.conditions.consentMode = "observe";
      arm.consent = makeSyntheticReportV3().leadArm.consent;
      delete arm.gpcPageReadback;
    }
    observe.comparisonArms[0].network[0].requestHeaders.secGpc = "1";
    const [delta] = toPublicScanReportV3(observe).comparisons;
    assert.equal(delta.keystrokeLeaksDelta, null);
    assert.equal(delta.fingerprintKindsDelta, 1);
    assert.equal(pub.leadArm.consent.interaction.clicked, true);
    assert.equal(pub.leadArm.label, stored.leadArm.label);
    const notices = pub.highlights.filter((h) => h.id === "older-scanner-withheld");
    assert.equal(notices.length, 1);
    assert.equal(notices[0].title, "Recorded by an older or unrecognized scanner version");
    assert.equal(notices[0].detail, CONSENT_AND_TYPING_NOTICE, version);
    assert.equal(pub.highlights.some((h) => h.id === "typing-test-transmission"), false);
    assert.deepEqual(validateScanReportV3(pub), [], `the public view of a ${version} report validates`);
    assert.doesNotThrow(() => serializePublicSeedReportV3(stored));

    // 2. Report page.
    const pageHtml = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
      report: stored,
      initialTab: "privacy-signals"
    });
    assert.ok(pageHtml.includes("The typing test: withheld (older or unrecognized scanner version)"), version);
    assert.ok(
      pageHtml.includes("Typing test results are withheld because this visit was recorded by an older or unrecognized scanner version.")
    );
    assertPageNoMatchV3(pageHtml, /leak\.tracker\.example/);
    assertPageMatchV3(pageHtml, /fp\.tracker\.example/);
    const waterfallHtml = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", { report: stored });
    assertPageMatchV3(
      waterfallHtml,
      /<strong>4\. Typing Test<\/strong> <span[^>]*>\(status withheld: older or unrecognized scanner version\)<\/span>/
    );

    // 3. PDF print HTML.
    const pdfHtml = renderReportV3PrintHtml(stored);
    assertPageMatchV3(pdfHtml, /The typing test: withheld \(recorded by an older or unrecognized scanner version\)\./);
    assertPageNoMatchV3(pdfHtml, /leak\.tracker\.example/);
    assert.ok(pdfHtml.includes(CONSENT_AND_TYPING_NOTICE), "the PDF names what is withheld");

    // 4. Markdown and fail-on.
    const md = formatReportMarkdownV3(stored);
    assertPageMatchV3(
      md,
      /\| Typing test transmissions \/ CNAME cloaks \/ Elevated fingerprinting kinds \| Withheld \(older or unrecognized scanner version\) \/ [^|]+ \/ 1 \|/
    );
    assertPageNoMatchV3(md, /leak\.tracker\.example/);
    assert.ok(md.includes(CONSENT_AND_TYPING_NOTICE), "Markdown names what is withheld");
    const failOn = evaluateFailOnRulesV3(stored, null, ["keystrokes", "fingerprinting"]);
    assert.deepEqual(
      failOn.map((v) => [v.rule, v.kind]),
      [
        ["keystrokes", "insufficient-evidence"],
        ["fingerprinting", "policy-violation"]
      ]
    );

    // 5. SARIF.
    const sarif = reportToSarifV3(stored);
    const ruleIds = new Set(sarif.runs[0].results.map((r) => r.ruleId));
    assert.equal(ruleIds.has("SBL-KEYSTROKE-EXFIL"), false, "SARIF omits a withheld typing test transmission");
    assert.equal(ruleIds.has("SBL-FINGERPRINTING"), true, "SARIF keeps fingerprinting after sbl-v3.1.0");
    const note = sarif.runs[0].results.find((r) => r.ruleId === "SBL-OLDER-SCANNER");
    assert.ok(note, "SARIF says a result is withheld");
    assert.equal(note.message.text, CONSENT_AND_TYPING_NOTICE);
  }

  // 6. Control: the current scanner's report keeps its typing test everywhere.
  const current = makeTypingRulesReportV3(SCANNER_V3_VERSION, "20261204-d9000000000000000000000000000002");
  const currentPub = toPublicScanReportV3(current);
  assert.equal(currentPub.leadArm.keystrokes.leaks.length, 1);
  assert.deepEqual(currentPub.leadArm.probes.keystrokes, { status: "complete" });
  assert.equal(currentPub.leadArm.phases.some((p) => p.name === "active-input"), true);
  assert.equal(currentPub.highlights.some((h) => h.id === "older-scanner-withheld"), false);
  const currentSarif = new Set(reportToSarifV3(current).runs[0].results.map((r) => r.ruleId));
  assert.equal(currentSarif.has("SBL-KEYSTROKE-EXFIL"), true);
  assert.equal(currentSarif.has("SBL-OLDER-SCANNER"), false);
  assertPageMatchV3(formatReportMarkdownV3(current), /Elevated fingerprinting kinds \| 1 \(2 fields\) \/ /);
  assert.equal(evaluateFailOnRulesV3(current, null, ["keystrokes"])[0]?.kind, "policy-violation");
});

test("the validator allows the withheld typing test reason before sbl-v3.2.0 and refuses it from sbl-v3.2.0", () => {
  const withheld = { status: "unavailable" as const, reason: "recorded-by-older-scanner" };
  const keystrokeIssue = (issues: string[]) => issues.some((issue) => /probes\.keystrokes\.reason/.test(issue));
  const fingerprintIssue = (issues: string[]) => issues.some((issue) => /probes\.fingerprinting\.reason/.test(issue));
  for (const [version, keystrokesAllowed, fingerprintingAllowed] of [
    ["sbl-v3.0.0", true, true],
    ["sbl-v3.1.0", true, false],
    ["sbl-v3.1.4", true, false],
    ["sbl-v3.2.0-rc.1", true, false],
    ["sbl-v3.2.0", false, false],
    ["sbl-v3.2.1", false, false]
  ] as const) {
    const report = makeTypingRulesReportV3(version, "20261204-d9000000000000000000000000000003");
    report.leadArm.probes.keystrokes = { ...withheld };
    report.leadArm.probes.fingerprinting = { ...withheld };
    const issues = validateScanReportV3(report);
    assert.equal(keystrokeIssue(issues), !keystrokesAllowed, `keystrokes withheld on ${version}`);
    assert.equal(fingerprintIssue(issues), !fingerprintingAllowed, `fingerprinting withheld on ${version}`);
  }
});

test("a diff with a visit from before sbl-v3.2.0 withholds the typing test and consent families with one reason naming both rules", () => {
  // Visits from different scanner versions are already not comparable as a whole.
  const pairs: [string, string][] = [
    ["sbl-v3.1.0", "sbl-v3.1.0"],
    ["sbl-v3.1.4", "sbl-v3.1.4"],
    ["sbl-v3.2.0-rc.1", "sbl-v3.2.0-rc.1"]
  ];
  for (const [prevVersion, currVersion] of pairs) {
    const previous = makeTypingRulesReportV3(prevVersion, "20261204-d9000000000000000000000000000004");
    previous.scannedAt = "2026-12-01T01:00:00.000Z";
    const current = makeTypingRulesReportV3(currVersion, "20261204-d9000000000000000000000000000005");
    current.scannedAt = "2026-12-01T02:00:00.000Z";
    current.leadArm.keystrokes.leaks.push({ ...current.leadArm.keystrokes.leaks[0], domain: "leak2.tracker.example" });
    current.leadArm.summary.keystrokeLeaksCount = 2;
    const diff = diffScanReportsV3(passiveVisit(previous), passiveVisit(current));
    const label = `${prevVersion} to ${currVersion}`;
    for (const family of ["keystrokes", "consent"] as const) {
      assert.equal(diff.comparability.families[family].status, "insufficient-evidence", `${family}, ${label}`);
      assert.deepEqual(diff.comparability.families[family].reasons, [CONSENT_AND_TYPING_DIFF_REASON], `${family}, ${label}`);
    }
    assert.equal(
      diff.comparability.families.fingerprinting.reasons.some((r) => /older or unrecognized scanner version/.test(r)),
      false,
      `fingerprinting is not withheld after sbl-v3.1.0, ${label}`
    );
    assert.equal(diff.regressions.some((r) => r.kind === "new-keystroke-leak"), false, label);
  }

  // Control: a pair before sbl-v3.1.0 keeps the reason that names all three rules.
  const old = makeTypingRulesReportV3("sbl-v3.0.0", "20261204-d9000000000000000000000000000006");
  const followup = makeTypingRulesReportV3("sbl-v3.0.0", "20261204-d9000000000000000000000000000007");
  followup.scannedAt = "2026-12-04T02:00:00.000Z";
  const oldDiff = diffScanReportsV3(passiveVisit(old), passiveVisit(followup));
  assert.deepEqual(oldDiff.comparability.families.keystrokes.reasons, [
    "Insufficient evidence: at least one visit was recorded by an older or unrecognized scanner version, whose typing test, fingerprinting and consent rules have since changed."
  ]);
  // Control: two current visits compare their typing tests.
  const a = makeTypingRulesReportV3(SCANNER_V3_VERSION, "20261204-d9000000000000000000000000000008");
  const b = makeTypingRulesReportV3(SCANNER_V3_VERSION, "20261204-d9000000000000000000000000000009");
  b.scannedAt = "2026-12-04T02:00:00.000Z";
  b.leadArm.keystrokes.leaks.push({ ...b.leadArm.keystrokes.leaks[0], domain: "leak2.tracker.example" });
  b.leadArm.summary.keystrokeLeaksCount = 2;
  // The original consent fixture deliberately contradicts the reject action.
  // Even a real typing difference cannot be attributed across those visits.
  const unverified = diffScanReportsV3(a, b);
  assert.equal(unverified.comparability.families.keystrokes.status, "insufficient-evidence");
  assert.deepEqual(unverified.regressions, []);
  for (const report of [a, b]) {
    const { verification } = report.leadArm.consent;
    verification.tcf.state = "denied";
    verification.cmpCookies[0].state = "denied";
    verification.consistency = "verified";
  }
  const currentDiff = diffScanReportsV3(a, b);
  assert.equal(currentDiff.comparability.families.keystrokes.status, "comparable");
  assert.equal(currentDiff.regressions.some((r) => r.kind === "new-keystroke-leak"), true);
});

async function openSqliteIndexForTestV3() {
  const { DatabaseSync } = await import("node:sqlite");
  const sqlite = new DatabaseSync(":memory:");
  const store = new D1ReportIndexStoreV3({
    exec: (sql: string) => {
      sqlite.exec(sql);
    },
    run: (sql: string, params: readonly unknown[] = []) => {
      const res = sqlite.prepare(sql).run(...(params as (string | number | null | Uint8Array)[]));
      return { changes: Number(res.changes ?? 0) };
    },
    all: <T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []) =>
      sqlite.prepare(sql).all(...(params as (string | number | null | Uint8Array)[])) as T[],
    first: <T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []) =>
      (sqlite.prepare(sql).get(...(params as (string | number | null | Uint8Array)[])) as T | undefined) ?? null
  });
  return { sqlite, store };
}

test("the corpus index counts no typing test result from a report before sbl-v3.2.0, including rows indexed before this rule", async () => {
  const { sqlite, store } = await openSqliteIndexForTestV3();
  try {
    await store.init();
    const older = makeTypingRulesReportV3("sbl-v3.1.0", "20261204-da000000000000000000000000000001");
    older.canonicalDomain = "older.example";
    const current = makeTypingRulesReportV3(SCANNER_V3_VERSION, "20261204-da000000000000000000000000000002");
    current.canonicalDomain = "current.example";
    for (const report of [older, current]) {
      await store.indexReport(report, { r2Key: reportBlobKeyV3(report.reportId), visibility: "corpus" });
    }
    // A row a sbl-v3.1.0 report wrote before this rule: typing values and the derived-counts version, nothing more.
    sqlite.exec(`INSERT INTO reports (
      report_id, canonical_domain, final_url, scanned_at, visibility, egress_region, device,
      load_outcome, http_status, total_requests, third_party_requests, third_party_domains,
      tracking_requests, cookies_total, fingerprint_kinds_count, keystroke_leaks_count, keystroke_fields_typed,
      network_probe_status, cookies_probe_status, adblock_lists_probe_status, keystroke_probe_status,
      derived_counts_version, r2_key, report_digest
    ) VALUES (
      '20261202-da000000000000000000000000000003', 'legacy.example', 'https://legacy.example/',
      '2026-12-02T12:00:00.000Z', 'corpus', 'us-east', 'desktop', 'ok', 200, 20, 10, 4, 6, 3, 1, 2, 3,
      'complete', 'complete', 'complete', 'partial', '${DERIVED_COUNTS_VERSION_V3}',
      'v3/reports/20261202-da000000000000000000000000000003.json', '${"d".repeat(64)}'
    )`);

    const olderRow = await store.getReportMeta(older.reportId);
    assert.ok(olderRow);
    assert.equal(olderRow.keystrokeLeaksCount, 0, "a withheld typing test indexes no transmission");
    assert.equal(olderRow.keystrokeFieldsTyped, 0);
    assert.equal(olderRow.keystrokeProbeStatus, undefined);
    assert.equal((olderRow as Record<string, unknown>).typingCountsVersion, undefined);
    assert.equal(olderRow.fingerprintKindsCount, 1, "fingerprinting keeps the sbl-v3.1.0 threshold");
    assert.equal(olderRow.derivedCountsVersion, DERIVED_COUNTS_VERSION_V3);
    const currentRow = await store.getReportMeta(current.reportId);
    assert.ok(currentRow);
    assert.equal(currentRow.keystrokeLeaksCount, 1);
    assert.equal(typeof (currentRow as Record<string, unknown>).typingCountsVersion, "string");

    const stats = await store.getCorpusOverviewStats();
    assert.equal(stats.knownKeystrokeStatusSites, 1, "only the current row has a known typing test status");
    assert.equal(stats.sitesWithKeystrokeLeaks, 1);
    assert.equal(stats.sitesWithKeystrokeProbeExercised, 1);
    assert.equal(stats.sitesWithKeystrokePartialCapture, 0);
    assert.equal((await store.queryCorpus({ hasFingerprinting: true })).total, 3, "typing rules do not hide recorded fingerprint matches");

    const filtered = await store.queryCorpus({ hasKeystrokeLeaks: true });
    assert.deepEqual(filtered.items.map((r) => r.canonicalDomain), ["current.example"]);
  } finally {
    sqlite.close();
  }

  // Rows read back from the index or the static snapshot: a row without the typing version renders no typing chip.
  const legacyRow = makeIndexedRowV3({
    reportId: "20261202-da000000000000000000000000000003",
    canonicalDomain: "legacy.example",
    finalUrl: "https://legacy.example/",
    keystrokeLeaksCount: 2
  });
  delete (legacyRow as Record<string, unknown>).typingCountsVersion;
  const currentRow = makeIndexedRowV3({
    reportId: "20261204-da000000000000000000000000000002",
    canonicalDomain: "current.example",
    finalUrl: "https://current.example/",
    keystrokeLeaksCount: 2
  });
  const CHIP = "2 typing test";
  for (const [file, name] of [
    ["app/_components/v3/CorpusExplorerV3.tsx", "CorpusExplorerV3"],
    ["app/_components/v3/DeepCorpusSection.tsx", "DeepCorpusSection"]
  ] as const) {
    assert.equal(renderTsxComponent(file, name, { initialItems: [legacyRow] }).includes(CHIP), false, name);
    assert.equal(renderTsxComponent(file, name, { initialItems: [currentRow] }).includes(CHIP), true, `${name} control`);
  }
  // The deep section draws a chip row only for a chip it shows, and a CNAME chip does not bring the typing chip back.
  const deepHtml = renderTsxComponent("app/_components/v3/DeepCorpusSection.tsx", "DeepCorpusSection", {
    initialItems: [legacyRow]
  });
  assert.equal(deepHtml.includes('class="chipsRow" style="margin-top:8px"'), false, "no empty chip row");
  const legacyWithCname = { ...legacyRow, cnameCloaksCount: 1 };
  const deepCnameHtml = renderTsxComponent("app/_components/v3/DeepCorpusSection.tsx", "DeepCorpusSection", {
    initialItems: [legacyWithCname]
  });
  assert.equal(deepCnameHtml.includes("1 CNAME"), true);
  assert.equal(deepCnameHtml.includes(CHIP), false);
  const renderSiteLine = async (snapshot: typeof legacyRow) => {
    const sitePageMod = loadTsxModule<{
      default: (props: { params: Promise<{ domain: string }> }) => Promise<import("react").ReactElement>;
    }>("app/sites/[domain]/page.tsx", {
      "@/lib/corpus-overview": {
        entryEligibleForCorpusRollups: () => false,
        loadCorpusOverview: async () => ({
          entries: [
            {
              id: "2026-11-20-example-com",
              siteKey: "example.com",
              domain: "example.com",
              requestedUrl: "https://example.com/",
              scannedAt: snapshot.scannedAt,
              headline: "Contacted 4 third-party domains.",
              device: "desktop",
              thirdPartyRequests: 5,
              trackerRequests: 2,
              thirdPartyCookies: 1,
              requestEvidenceComplete: true,
              cookieEvidenceComplete: true,
              capped: false,
              runOutcome: "complete",
              consentMode: "passive",
              gpc: false,
              shieldsMode: "none",
              reportKind: "corpus",
              corpusCohort: { id: "v2-r2" },
              sinceLastScan: null
            }
          ]
        })
      },
      "@/lib/report-source": { readStoredReportForId: async () => ({ outcome: "missing" }) },
      "@/lib/current-scan-cohort": { loadCommittedCorpusStats: async () => ({ sites: 1 }) },
      "@/lib/v3/public-seed-snapshot": { findSeededV3SiteSnapshot: () => snapshot }
    });
    const html = renderTsxElement(await sitePageMod.default({ params: Promise.resolve({ domain: "example.com" }) }));
    const start = html.indexOf("Measured ");
    assert.ok(start >= 0, "site page must render the deep snapshot line");
    return html.slice(start, html.indexOf("</p>", start));
  };
  assert.equal((await renderSiteLine(legacyRow)).includes("typing test transmission"), false);
  // This index row lacks typing coverage. A positive count survives as
  // a lower bound. Only a complete visit supports an exact count.
  assert.match(await renderSiteLine(currentRow), / · at least 2 typing test transmissions(?: ·|$)/);
  const complete = { ...currentRow, keystrokeProbeStatus: "complete" as const };
  assert.match(await renderSiteLine(complete), / · 2 typing test transmissions(?: ·|$)/);
  assert.match(await renderSiteLine({ ...complete, keystrokeLeaksCount: 1 }), / · 1 typing test transmission(?: ·|$)/);
  assert.match(await renderSiteLine({ ...complete, networkProbeStatus: "partial" }), / · at least 2 typing test transmissions(?: ·|$)/);
  for (const keystrokeProbeStatus of ["skipped", "unavailable"] as const) {
    assert.doesNotMatch(await renderSiteLine({ ...currentRow, keystrokeProbeStatus }), /typing test transmission/);
  }
  const snapshotFiltered = filterStaticCorpusSnapshotV3(
    { schemaVersion: 1 as const, generatedAt: "2026-12-04T00:00:00.000Z", stats: undefined as never, items: [legacyRow, currentRow] },
    { q: "", entity: "", parentOrg: "", sort: "newest", hasKeystrokes: true, hasCname: false, hasSgtm: false, hasFp: false }
  );
  assert.deepEqual(snapshotFiltered.map((r) => r.canonicalDomain), ["current.example"]);
});

test("an index created before the typing counts column gains it on init and keeps its older typing values out of every count", async () => {
  const { sqlite, store } = await openSqliteIndexForTestV3();
  try {
    const typingColumn = /^\s*typing_counts_version TEXT,\n/m;
    assert.match(V3_INDEX_SCHEMA_STATEMENTS[0], typingColumn);
    sqlite.exec(V3_INDEX_SCHEMA_STATEMENTS[0].replace(typingColumn, ""));
    sqlite.exec(`INSERT INTO reports (
      report_id, canonical_domain, final_url, scanned_at, visibility, egress_region, device,
      load_outcome, http_status, total_requests, third_party_requests, third_party_domains,
      tracking_requests, cookies_total, fingerprint_kinds_count, keystroke_leaks_count, keystroke_fields_typed,
      network_probe_status, cookies_probe_status, adblock_lists_probe_status, keystroke_probe_status,
      derived_counts_version, r2_key, report_digest
    ) VALUES (
      '20261202-db000000000000000000000000000001', 'legacy.example', 'https://legacy.example/',
      '2026-12-02T12:00:00.000Z', 'corpus', 'us-east', 'desktop', 'ok', 200, 20, 10, 4, 6, 3, 1, 2, 3,
      'complete', 'complete', 'complete', 'complete', '${DERIVED_COUNTS_VERSION_V3}',
      'v3/reports/20261202-db000000000000000000000000000001.json', '${"d".repeat(64)}'
    )`);
    await store.init();
    const current = makeTypingRulesReportV3(SCANNER_V3_VERSION, "20261204-db000000000000000000000000000002");
    current.canonicalDomain = "current.example";
    await store.indexReport(current, { r2Key: reportBlobKeyV3(current.reportId), visibility: "corpus" });

    const stats = await store.getCorpusOverviewStats();
    assert.equal(stats.knownKeystrokeStatusSites, 1);
    assert.equal(stats.sitesWithKeystrokeLeaks, 1);
    assert.equal((await store.queryCorpus({ hasFingerprinting: true })).total, 2);
    const filtered = await store.queryCorpus({ hasKeystrokeLeaks: true });
    assert.deepEqual(filtered.items.map((r) => r.canonicalDomain), ["current.example"]);
    const legacy = await store.getReportMeta("20261202-db000000000000000000000000000001");
    assert.equal(legacy?.keystrokeLeaksCount, 2, "the stored value stays as written");
    assert.equal((legacy as Record<string, unknown> | null)?.typingCountsVersion, undefined);
  } finally {
    sqlite.close();
  }
});

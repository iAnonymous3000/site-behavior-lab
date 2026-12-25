import assert from "node:assert/strict";
import { spawnSyncBounded } from "./bounded-spawn";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { link, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fixtureReceiptV3, makeRecordedVisitV3 } from "./v3-test-fixtures";
import {
  evaluateFailOnRulesV3,
  formatDiffMarkdownV3,
  formatReportMarkdownV3,
  verifyReportV3Json
} from "./v3/cli/formatters";
import { runSblCli } from "./v3/cli/index";
import { diffToSarifV3, reportToSarifV3 } from "./v3/cli/sarif";
import {
  BROWSER_PUBLIC_REPORT_JSON_MAX_BYTES,
  BROWSER_V3_LIVE_SCAN_ENVELOPE_MAX_BYTES,
  BROWSER_V3_SCAN_RESPONSE_MAX_BYTES
} from "./report-resource-limits";
import { ClientFileTooLargeError, readClientFileText } from "./client-file-policy";
import { parseJsonTextWithPolicy } from "./client-fetch-policy";
import { submitV3RuntimeScan } from "./v3/client-scan";
import { buildPhaseTimelineV3 } from "./v3/dev-mode";
import { renderReportV3PrintHtml } from "./v3/pdf/browser-rendering-pdf";
import { planV3ReportDownload, serializeV3ReportForDownload, toPublicScanReportV3 } from "./v3/public-report";
import { redactScanReportV3, reportV3Digest } from "./v3/redaction";
import {
  getV3RuntimeContext,
  loadServableReportV3,
  resetV3RuntimeContextForTests
} from "./v3/runtime/store-context";
import { diffScanReportsV3 } from "./v3/runtime/watch-diff";
import { SCANNER_V3_VERSION, type ScanSiteV3Deps } from "./v3/scanner";
import { buildArmContextOptionsV3 } from "./v3/scanner/run-arm";
import { buildArmSummaryV3 } from "./v3/scanner/summary";
import { validateScanReportV3, type ScanReportV3 } from "./v3/schema";
import { validateReportEvidenceV3 } from "./v3/summary-evidence";
import { assertPageMatchV3, assertPageNoMatchV3, loadTsxModule } from "./v3-test-render";

function makeFixtureReport(opts: {
  reportId: string;
  scannedAt?: string;
  domain: string;
  thirdPartyDomains: number;
  darkPatternScore: number;
  keystrokeLeaks?: number;
  cnameCloaks?: number;
  sgtm?: boolean;
  beaconPii?: boolean;
  fingerprinting?: boolean;
  extraEntity?: string;
}): ScanReportV3 {
  const ks = opts.keystrokeLeaks ?? 0;
  const cn = opts.cnameCloaks ?? 0;
  const sgtm = opts.sgtm ?? false;
  const fp = opts.fingerprinting ?? false;
  const topEntities: ScanReportV3["leadArm"]["summary"]["topEntities"] = [
    {
      entity: "Google Analytics",
      parentOrg: "Alphabet",
      category: "analytics",
      requests: 4,
      domains: 1
    }
  ];
  if (opts.extraEntity) {
    topEntities.push({
      entity: opts.extraEntity,
      parentOrg: opts.extraEntity,
      category: "advertising",
      requests: 3,
      domains: 1
    });
  }

  return redactScanReportV3({
    schemaVersion: 3,
    reportId: opts.reportId,
    scannedAt: opts.scannedAt ?? `${opts.reportId.slice(0, 4)}-${opts.reportId.slice(4, 6)}-${opts.reportId.slice(6, 8)}T12:00:00.000Z`,
    targetUrl: `https://${opts.domain}/`,
    finalUrl: `https://${opts.domain}/`,
    canonicalDomain: opts.domain,
    provenance: {
      schemaVersion: 3,
      scannerVersion: SCANNER_V3_VERSION,
      buildCommit: "d".repeat(40),
      engineVersions: {
        chromium: "159.0.0.0",
        playwright: "1.65.1",
        adblockRust: "0.12.5",
        filterListsDigest: "a".repeat(64),
        entityCatalogDigest: "def"
      },
      egressRegion: "us-east",
      locale: "en-US",
      timezone: "America/New_York",
      acquisition: "cli"
    },
    leadArm: makeRecordedVisitV3(opts.domain, opts.thirdPartyDomains, topEntities, {
      armId: "baseline",
      label: "Baseline visit",
      conditions: {
        device: "desktop",
        gpcEnabled: false,
        shieldsMode: "off",
        consentMode: "observe",
        scrollCheck: true,
        activeInputProbe: true,
        policyCheck: true
      },
      finalUrl: `https://${opts.domain}/`,
      httpStatus: 200,
      loadOutcome: "ok",
      durationMs: 2100,
      phases: [
        { name: "passive-load", startedAtMs: 0, endedAtMs: 1200, status: "completed" },
        { name: "scroll-interaction", startedAtMs: 1200, endedAtMs: 1800, status: "completed" },
        { name: "active-input", startedAtMs: 1800, endedAtMs: 2100, status: "completed" }
      ],
      probes: {
        network: { status: "complete" },
        websockets: { status: "complete" },
        serviceWorkers: { status: "complete" },
        cookies: { status: "complete" },
        storage: { status: "complete" },
        beacons: { status: "complete" },
        cname: { status: "complete" },
        fingerprinting: { status: "complete" },
        keystrokes: { status: "complete" },
        consent: { status: "complete" },
        policy: { status: "complete" }
      },
      websockets: [],
      serviceWorkers: [],
      beacons: [
        {
          platform: "Google Analytics 4",
          product: "GA4",
          format: "ga4",
          endpointHost: sgtm ? `metrics.${opts.domain}` : "www.google-analytics.com",
          firstPartyEndpoint: sgtm,
          serverSideTagging: sgtm,
          phases: ["passive-load"],
          events: ["page_view"],
          scrollDepths: [75],
          consentModeSignals: [],
          identifierCategories: opts.beaconPii ? ["email", "external_id"] : ["external_id"],
          requests: 2,
          complete: true
        }
      ],
      cnameCloaks: Array.from({ length: cn }, () => ({
        host: `t.${opts.domain}`,
        cnameChain: [`t.${opts.domain}`, "collector.criteo.com"],
        targetDomain: "collector.criteo.com",
        entity: {
          entity: "Criteo",
          parentOrg: "Criteo",
          category: "advertising",
          region: "EU",
          confidence: "cname-uncloaked",
          matchedDomain: "criteo.com"
        },
        shieldsMatched: true,
        requestCount: 3
      })),
      fingerprinting: fp
        ? [
            {
              kind: "mutation-observer-replay",
              count: 4,
              realms: ["main"],
              apis: ["MutationObserver.observe"],
              scriptDomains: ["cdn.replay.example"],
              evidence: { wholeDocument: true }
            }
          ]
        : [],
      keystrokes: {
        discovery: { limits: [], searchExcluded: 0 },
        fieldsTyped: 1,
        iframeFieldsTyped: 0,
        shadowDomFieldsTyped: 1,
        fieldTypes: ["email"],
        leaks: Array.from({ length: ks }, () => ({
          domain: "collect.replay.example",
          registrableDomain: "replay.example",
          thirdParty: true,
          transport: "http-body-gzip",
          encoding: "plain",
          phase: "active-input"
        }))
      },
      consent: {
        mode: "observe",
        banner: {
          detected: opts.darkPatternScore > 0,
          cmp: opts.darkPatternScore > 0 ? "OneTrust" : null,
          hasFirstLayerAccept: opts.darkPatternScore > 0,
          hasFirstLayerReject: opts.darkPatternScore < 25,
          hasSettingsEntry: opts.darkPatternScore > 0
        },
        interaction: { attempted: false, clicked: false, layer: null },
        verification: {
          tcf: { present: false, gdprApplies: null, eventStatus: null, state: "unavailable" },
          gpp: { present: false, applicableSections: [], state: "unavailable" },
          usp: { present: false, optOutSale: null },
          googleConsentMode: [],
          cmpCookies: [],
          consistency: "unavailable"
        }
      },
      policy: {
        url: `https://${opts.domain}/privacy`,
        language: "en",
        textLength: 1500,
        fromIframe: false,
        claims: [],
        mentionedEntities: ["Google Analytics"],
        unmentionedEntities: opts.extraEntity ? [opts.extraEntity] : []
      }
    }),
    comparisonArms: [],
    comparisons: [],
    highlights: [
      {
        id: "h1",
        severity: ks > 0 ? "critical" : "medium",
        category: ks > 0 ? "keystrokes" : "third-parties",
        title: `${opts.domain} contacted ${opts.thirdPartyDomains} third-party domains`,
        detail: "Observed in controlled visit."
      }
    ]
  });
}

test("SARIF 2.1.0 exporter emits valid rules & results for reports and regressions", () => {
  const base = makeFixtureReport({
    reportId: "20261120-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    domain: "app.example",
    thirdPartyDomains: 4,
    darkPatternScore: 0
  });
  const risky = makeFixtureReport({
    reportId: "20261125-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    domain: "staging.app.example",
    thirdPartyDomains: 14,
    darkPatternScore: 55,
    keystrokeLeaks: 1,
    cnameCloaks: 1,
    sgtm: true,
    beaconPii: true,
    fingerprinting: true,
    extraEntity: "Criteo"
  });

  const diff = diffScanReportsV3(base, risky, { baseline: base.targetUrl, current: risky.targetUrl });
  const sarif = reportToSarifV3(risky, diff);
  assert.equal(sarif.version, "2.1.0");
  assert.equal(sarif.runs.length, 1);
  assert.equal(sarif.runs[0].tool.driver.name, "Site Behavior Lab");

  const ruleIds = new Set(sarif.runs[0].results.map((r) => r.ruleId));
  assert.ok(ruleIds.has("SBL-KEYSTROKE-EXFIL"));
  const typing = sarif.runs[0].results.find(r => r.ruleId === "SBL-KEYSTROKE-EXFIL");
  assert.match(typing!.message.text, /compressed HTTP body \(plain\)/);
  assert.doesNotMatch(typing!.message.text, /gzip/);
  assert.ok(ruleIds.has("SBL-CNAME-CLOAK"));
  assert.ok(ruleIds.has("SBL-SGTM-ENDPOINT"));
  assert.ok(ruleIds.has("SBL-BEACON-PII"));
  assert.ok(ruleIds.has("SBL-FINGERPRINTING"));
  assert.equal(ruleIds.has("SBL-DARK-PATTERNS"), false);
  assert.ok(ruleIds.has("SBL-POLICY-GAP"));
  assert.ok(ruleIds.has("SBL-REGRESSION"));

  const diffOnlySarif = diffToSarifV3(diff);
  assert.equal(diffOnlySarif.version, "2.1.0");
  assert.ok(diffOnlySarif.runs[0].results.length > 0);
});

test("Markdown, PDF and SARIF limit an older backend label to the observed first-party request pattern", () => {
  const report = makeFixtureReport({
    reportId: "20261125-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    domain: "app.example", thirdPartyDomains: 3, darkPatternScore: 0, sgtm: true, beaconPii: true
  });
  const [beacon] = report.leadArm.beacons;
  beacon.platform = "Legacy sGTM server";
  beacon.product = "Unverified forwarding service";
  const [violation] = evaluateFailOnRulesV3(report, null, ["sgtm"]);
  assert.equal(violation.kind, "policy-violation");
  assert.match(violation.message, /same-site GA4, Meta, TikTok or Zaraz endpoint groups/i);
  const markdown = formatReportMarkdownV3(report);
  const pdf = renderReportV3PrintHtml(report);
  const [run] = reportToSarifV3(report).runs;
  assert.match(markdown, /same-site GA4, Meta, TikTok or Zaraz groups\) \| 1 \(1\)/i);
  assert.match(pdf, /<td>Google Analytics \(first-party pattern\)<\/td><td>metrics\.app\.example<\/td><td>First-party analytics pattern<\/td>/);
  const finding = run.results.find(({ ruleId }) => ruleId === "SBL-SGTM-ENDPOINT");
  assert.ok(finding);
  assert.match(finding.message.text, /metrics\.app\.example matched the GA4 request pattern/);
  assert.equal(run.results.find(({ ruleId }) => ruleId === "SBL-BEACON-PII")?.properties?.platform, "Google Analytics (first-party pattern)");
  for (const text of [violation.message, markdown, pdf, JSON.stringify(run)]) {
    assert.doesNotMatch(text, /Legacy sGTM|Unverified forwarding|server-side tagging detected|forwarding service/i);
  }
  assert.equal(beacon.platform, "Legacy sGTM server");
});

test("policy exports quote the redacted excerpt without endorsing its category or inferring a missing disclosure", () => {
  const report = makeFixtureReport({
    reportId: "20261125-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    domain: "app.example", thirdPartyDomains: 3, darkPatternScore: 0, extraEntity: "Criteo"
  });
  const policy = report.leadArm.policy!;
  policy.claims = [{ kind: "honors-gpc", quote: "GPC applies in some regions. <b>Details</b> https://example.org/help?secret=yes" }];
  for (const text of [formatReportMarkdownV3(report), renderReportV3PrintHtml(report)]) {
    assert.match(text, /Policy excerpts/);
    assert.match(text, /GPC applies in some regions\. &lt;b&gt;Details/);
    assert.doesNotMatch(text, /honors-gpc|secret=yes|<b>Details/i);
  }
  const [run] = reportToSarifV3(report).runs;
  assert.ok(run.results.some(({ ruleId }) => ruleId === "SBL-POLICY-GAP"));
  assert.doesNotMatch(JSON.stringify(run), /UndisclosedTracking|honors-gpc/);
  for (const fault of ["truncated", "partial policy", "partial network"]) {
    const copy = structuredClone(report);
    if (fault === "truncated") copy.leadArm.policy!.truncated = true;
    if (fault === "partial policy") copy.leadArm.probes.policy.status = "partial";
    if (fault === "partial network") copy.leadArm.probes.network.status = "partial";
    const results = reportToSarifV3(copy).runs[0].results;
    assert.ok(!results.some(({ ruleId }) => ruleId === "SBL-POLICY-GAP"), fault);
    if (fault !== "partial network") {
      assert.doesNotMatch(formatReportMarkdownV3(copy), /Policy excerpts/, fault);
      assert.doesNotMatch(renderReportV3PrintHtml(copy), /Policy excerpts/, fault);
    }
  }
});

test("Markdown and print separate configured GPC, consent activation, signals and unknown storage sizes", () => {
  const report = makeFixtureReport({
    reportId: "20261125-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    domain: "app.example", thirdPartyDomains: 3, darkPatternScore: 10
  });
  const arm = report.leadArm;
  arm.network = [];
  arm.conditions.gpcEnabled = true;
  arm.gpcPageReadback = false;
  arm.conditions.consentMode = arm.consent.mode = "reject-all";
  arm.consent.interaction = { attempted: true, clicked: true, layer: 1, clickedAtMs: 100 };
  arm.consent.verification.consistency = "verified";
  arm.consent.verification.cmpCookies = [{ cmp: "OneTrust", cookieName: "OptanonConsent", state: "denied" }];
  arm.storage = [{
    origin: "https://app.example", domain: "app.example", thirdParty: false, area: "localStorage",
    keyOrStore: "empty", valueBytes: 0, phase: "passive-load", entity: null
  }];
  arm.storage.push({ ...arm.storage[0], area: "indexedDB", keyOrStore: "db", valueBytes: null });
  arm.summary = buildArmSummaryV3({ ...arm, firstPartyDomain: report.canonicalDomain });
  for (const text of [formatReportMarkdownV3(report), renderReportV3PrintHtml(report)]) {
    assert.match(text, /configured with GPC on/i);
    assert.match(text, /No request rows were available to check Sec-GPC/);
    assert.match(text, /The page signal was off or absent/);
    assert.match(text, /activated the Reject All control/);
    assert.match(text, /observed signals matched the choice/);
    assert.match(text, /Whether the site registered it is unknown/);
    assert.match(text, /size is unknown for 1 of 2 recorded storage entries/);
  }
  arm.consent.verification.cmpCookies = [];
  for (const text of [formatReportMarkdownV3(report), renderReportV3PrintHtml(report)]) {
    assert.match(text, /activated the Reject All control/);
    assert.doesNotMatch(text, /observed signals matched/, "the stored verdict alone cannot establish a match");
  }
  arm.consent.interaction = { attempted: true, clicked: false, layer: null };
  delete arm.gpcPageReadback;
  report.provenance.scannerVersion = "sbl-v3.5.0";
  arm.storage[1].valueBytes = 0;
  for (const text of [formatReportMarkdownV3(report), renderReportV3PrintHtml(report)]) {
    assert.match(text, /no activation of the Reject All control/);
    assert.match(text, /The page signal was not recorded/);
    assert.doesNotMatch(text, /signals matched the choice|page signal was off or absent/i);
    assert.match(text, /size is unknown for 2 of 2 recorded storage entries/);
  }
});

test("evaluateFailOnRulesV3 enforces every CI privacy gate cleanly", () => {
  const clean = makeFixtureReport({
    reportId: "20261120-11111111111111111111111111111111",
    domain: "shop.example",
    thirdPartyDomains: 3,
    darkPatternScore: 0
  });
  assert.deepEqual(
    evaluateFailOnRulesV3(clean, null, [
      "keystrokes",
      "cname",
      "sgtm",
      "fingerprinting",
      "beacon-pii",
      "third-parties>10"
    ]),
    []
  );

  const risky = makeFixtureReport({
    reportId: "20261125-22222222222222222222222222222222",
    domain: "shop.example",
    thirdPartyDomains: 15,
    darkPatternScore: 45,
    keystrokeLeaks: 1,
    cnameCloaks: 1,
    sgtm: true,
    beaconPii: true,
    fingerprinting: true,
    extraEntity: "Criteo"
  });
  const diff = diffScanReportsV3(clean, risky);
  const violations = evaluateFailOnRulesV3(risky, diff, [
    "keystrokes",
    "cname",
    "sgtm",
    "fingerprinting",
    "beacon-pii",
    "third-parties>10",
    "new-entities",
    "regressions"
  ]);
  assert.equal(violations.length, 8);
});

test("verifyReportV3Json passes redacted reports and rejects unredacted secrets", () => {
  const clean = makeFixtureReport({
    reportId: "20261125-33333333333333333333333333333333",
    domain: "verify.example",
    thirdPartyDomains: 4,
    darkPatternScore: 0
  });
  const res = verifyReportV3Json(JSON.stringify(clean));
  assert.equal(res.ok, true, res.issues.join("; "));
  assert.equal(res.redactionIdempotent, true);
  assert.match(res.digest ?? "", /^[a-f0-9]{64}$/);

  // Tamper by injecting a raw query string secret
  const tampered = structuredClone(clean);
  tampered.finalUrl = "https://verify.example/checkout?token=secret_abc123";
  const badRes = verifyReportV3Json(JSON.stringify(tampered));
  assert.equal(badRes.ok, false);
  assert.ok(badRes.issues.length > 0);
});

test("a comparison arm that is not an object is a schema issue, not a thrown TypeError", () => {
  const clean = makeFixtureReport({
    reportId: "20261125-34343434343434343434343434343434",
    domain: "verify.example",
    thirdPartyDomains: 4,
    darkPatternScore: 0
  });
  for (const arm of [null, "arm", 7, []]) {
    const broken = { ...structuredClone(clean), comparisonArms: [arm] };
    const res = verifyReportV3Json(JSON.stringify(broken));
    assert.equal(res.ok, false);
    assert.ok(
      res.issues.includes("comparisonArms[0] must be an object"),
      `expected an issue naming the arm, got ${JSON.stringify(res.issues)}`
    );
  }
});

test("typing totals must agree with retained rows in each visit under both counting rules", () => {
  for (const rows of [0, 1]) {
    const report = makeFixtureReport({
      reportId: "20261216-11112222333344445555666677778888",
      domain: "shop.example", thirdPartyDomains: 2, darkPatternScore: 0, keystrokeLeaks: rows
    });
    const variant = structuredClone(report.leadArm);
    variant.armId = "gpc-enabled";
    variant.conditions.gpcEnabled = true;
    variant.keystrokes.countingUnit = "request-or-frame";
    if (rows) variant.keystrokes.leaks[0].additionalMatches = [{ transport: "http-url", encoding: "plain-email" }];
    report.comparisonArms = [variant];
    for (const [prefix, arm] of [["leadArm", report.leadArm], ["comparisonArms[0]", variant]] as const) {
      for (const total of [0, 1, 2]) {
        arm.summary.keystrokeLeaksCount = total;
        const bytes = JSON.stringify(report);
        const result = verifyReportV3Json(bytes, { expectedSha256: createHash("sha256").update(bytes).digest("hex") });
        assert.equal(result.ok, total === rows, JSON.stringify(result.issues));
        if (total !== rows) {
          assert.ok(result.issues.some(issue => issue.includes(`${prefix}.summary.keystrokeLeaksCount`)));
          if (arm === report.leadArm) {
            assert.equal(evaluateFailOnRulesV3(report, null, ["keystrokes"])[0]?.kind, "insufficient-evidence");
          }
        }
      }
      arm.summary.keystrokeLeaksCount = rows;
    }
  }
});

test("verification checks the fingerprint observations consumed by readers on both visits", () => {
  const report = makeFixtureReport({
    reportId: "20261216-22223333444455556666777788889999",
    domain: "shop.example", thirdPartyDomains: 2, darkPatternScore: 0, fingerprinting: true
  });
  const variant = structuredClone(report.leadArm);
  variant.armId = "gpc-enabled";
  report.comparisonArms = [variant];
  assert.ok(verifyReportV3Json(JSON.stringify(report)).ok);
  assert.ok(reportToSarifV3(report).runs[0].results.some(result => result.ruleId === "SBL-FINGERPRINTING"));
  for (const [prefix, arm] of [["leadArm", report.leadArm], ["comparisonArms[0]", variant]] as const) {
    const valid = arm.fingerprinting[0];
    for (const [field, value] of [
      ["realms", undefined], ["realms", "main"], ["realms", []], ["realms", ["invalid"]],
      ["apis", undefined], ["apis", [null]], ["scriptDomains", null], ["scriptDomains", [{}]],
      ["evidence", undefined], ["evidence", []], ["evidence", { readApis: [7] }],
      ["kind", "invented"], ["count", 0], ["count", -1], ["count", 1.5]
    ] as const) {
      arm.fingerprinting[0] = { ...valid, [field]: value };
      const result = verifyReportV3Json(JSON.stringify(report));
      assert.equal(result.ok, false);
      assert.ok(result.issues.some(issue => issue.includes(`${prefix}.fingerprinting[0].${field}`)), result.issues.join(", "));
    }
    arm.fingerprinting[0] = valid;
  }
  // The retired scanner's discarded results do not have to meet today's
  // reader contract and cannot appear in the public report or SARIF.
  report.provenance.scannerVersion = "sbl-v3.0.0";
  report.leadArm.summary.keystrokeLeaksCount = 2;
  Reflect.deleteProperty(report.leadArm.fingerprinting[0], "realms");
  assert.ok(verifyReportV3Json(JSON.stringify(report)).ok);
  assert.equal(toPublicScanReportV3(report).leadArm.summary.keystrokeLeaksCount, 0);
  assert.deepEqual(reportToSarifV3(report).runs[0].results.map(result => result.ruleId), ["SBL-OLDER-SCANNER"]);
});

test("diff refuses a baseline with an unsupported typing count before it can produce an improvement", async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-typing-count-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const base = makeFixtureReport({
    reportId: "20261216-33334444555566667777888899990000",
    domain: "shop.example", thirdPartyDomains: 2, darkPatternScore: 0
  });
  const before = path.join(dir, "before.json");
  const after = path.join(dir, "after.json");
  const clean = structuredClone(base);
  clean.reportId = "20261216-44445555666677778888999900001111";
  clean.scannedAt = "2026-12-16T15:00:00.000Z";
  await writeFile(after, JSON.stringify(clean));
  base.leadArm.summary.keystrokeLeaksCount = 1;
  await writeFile(before, JSON.stringify(base));
  for (const [previous, current] of [[base, clean], [clean, { ...base, scannedAt: "2026-12-16T16:00:00.000Z" }]]) {
    const diff = diffScanReportsV3(previous, current);
    assert.equal(diff.comparability.families.keystrokes.status, "insufficient-evidence");
    assert.equal(diff.comparability.families.network.status, "comparable");
    assert.deepEqual(diff.improvements, []);
    assert.deepEqual(diff.regressions, []);
  }
  let output = "";
  const code = await runSblCli(["diff", before, after, "--fail-on-regression"], {
    stdout: () => assert.fail("unexpected diff"), stderr: text => { output += text; }
  });
  assert.equal(code, 1);
  assert.match(output, /leadArm\.summary\.keystrokeLeaksCount/);
});

test("runSblCli executes scan, diff, verify, catalog, and CI exit codes end-to-end", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-cli-test-"));
  try {
    const baseline = makeFixtureReport({
      reportId: "20261120-44444444444444444444444444444444",
      domain: "shop.example",
      thirdPartyDomains: 5,
      darkPatternScore: 10
    });
    const staging = makeFixtureReport({
      reportId: "20261125-55555555555555555555555555555555",
      domain: "staging.shop.example",
      thirdPartyDomains: 12,
      darkPatternScore: 45,
      keystrokeLeaks: 1,
      extraEntity: "Criteo"
    });

    const baselinePath = path.join(dir, "baseline.json");
    const stagingPath = path.join(dir, "staging.json");
    const sarifPath = path.join(dir, "out.sarif");
    await writeFile(baselinePath, JSON.stringify(baseline), "utf8");

    let stdout = "";
    let stderr = "";
    const code = await runSblCli(
      [
        "scan",
        "https://staging.shop.example/",
        "--region",
        "eu-central",
        "--compare",
        "shields-standard,gpc",
        "--map-pages",
        baseline.targetUrl,
        staging.targetUrl,
        "--diff",
        baselinePath,
        "--format",
        "sarif",
        "--output",
        sarifPath,
        "--save-report",
        stagingPath,
        "--fail-on",
        "keystrokes,regressions"
      ],
      {
        scanImpl: async (req) => {
          assert.equal(req.locale, "de-DE");
          assert.deepEqual(req.comparisons, ["shields-standard", "gpc"]);
          return staging;
        },
        closeBrowserImpl: async () => {},
        stdout: (s) => {
          stdout += s;
        },
        stderr: (s) => {
          stderr += s;
        }
      }
    );

    assert.equal(code, 2, "Expected exit code 2 when --fail-on gate triggers");
    assertPageMatchV3(stderr, /Policy gate failed/);
    const sarifWritten = JSON.parse(await readFile(sarifPath, "utf8"));
    assert.equal(sarifWritten.version, "2.1.0");
    assert.ok(sarifWritten.runs[0].results.some((r: { ruleId: string }) => r.ruleId === "SBL-KEYSTROKE-EXFIL"));

    // Verify saved report offline
    stdout = "";
    stderr = "";
    const verifyCode = await runSblCli(["verify", stagingPath, "--json"], {
      stdout: (s) => {
        stdout += s;
      },
      stderr: (s) => {
        stderr += s;
      }
    });
    assert.equal(verifyCode, 0, stderr);
    const verifyOut = JSON.parse(stdout);
    assert.equal(verifyOut.ok, true);
    assert.equal(verifyOut.reportId, staging.reportId);

    // Diff command with markdown output + regression exit code
    stdout = "";
    stderr = "";
    const diffCode = await runSblCli(["diff", baselinePath, stagingPath, "--map-pages", baseline.targetUrl, staging.targetUrl, "--fail-on-regression"], {
      stdout: (s) => {
        stdout += s;
      },
      stderr: (s) => {
        stderr += s;
      }
    });
    assert.equal(diffCode, 2);
    assertPageMatchV3(stdout, /Baseline Diff/);
    assertPageMatchV3(stdout, /Regression Alerts/);

    // Catalog CLI search
    stdout = "";
    const catCode = await runSblCli(["catalog", "Alphabet", "--json"], {
      stdout: (s) => {
        stdout += s;
      }
    });
    assert.equal(catCode, 0);
    const catJson = JSON.parse(stdout);
    assert.ok(catJson.total >= 5);

    // Markdown formatter smoke check
    const md = formatReportMarkdownV3(staging, diffScanReportsV3(baseline, staging, { baseline: baseline.targetUrl, current: staging.targetUrl }));
    assertPageMatchV3(md, /Site Behavior Lab v3/);
    assertPageMatchV3(formatDiffMarkdownV3(diffScanReportsV3(baseline, staging, { baseline: baseline.targetUrl, current: staging.targetUrl })), /Entities added.*Criteo/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("scan refuses flag-like option values before it can start a visit", async () => {
  for (const args of [
    ["--save-report", "--no-typing"], ["--output", "--allow-loopback"], ["--diff", "--index"],
    ["--typing-scenario", "signup", "--fail-on", "KEYSTROKES-IF-PRESENT"]
  ]) {
    let started = false;
    let error = "";
    const result = await runSblCli(["scan", "shop.example", ...args], {
      scanImpl: async () => { started = true; throw Error("Unexpected scan"); },
      stdout: () => {}, stderr: s => { error += s; }
    });
    assert.equal(result, 1);
    assert.equal(started, false);
    assert.match(error, /requires? (an exercised field|a value)/);
  }
});

test("action.yml defines the reusable composite GitHub Action backed by bin/sbl.mjs", async () => {
  const root = process.cwd();
  const actionYml = await readFile(path.join(root, "action.yml"), "utf8");
  assertPageMatchV3(actionYml, /using:\s*"composite"/);
  assert.match(actionYml, /SBL_ACTION_REF: \$\{\{ github\.action_ref \}\}/);
  assert.match(actionYml, /actions\/setup-node@[^\n]+\n\s+with:\n\s+node-version: .+\n\s+package-manager-cache: false/);
  assert.match(actionYml, /npm ci --ignore-scripts --include=dev/);
  assertPageMatchV3(actionYml, /bin\/sbl\.mjs/);
  assertPageMatchV3(actionYml, /--format sarif/);
  assertPageMatchV3(actionYml, /GITHUB_STEP_SUMMARY/);

  const pkg = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
  assert.equal(pkg.bin?.sbl, "./bin/sbl.mjs");
  assertPageMatchV3(actionYml, /fail-on-insufficient-evidence/);
  assertPageMatchV3(actionYml, /baseline-comparability/);
  assertPageMatchV3(actionYml, /--fail-on-insufficient-evidence/);
  assertPageMatchV3(actionYml, /insufficient-evidence/);
});

test("CLI, SARIF, and Markdown make unevaluable baselines explicit with exit code 3 instead of a silent pass", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-cli-unevaluable-"));
  try {
    const leakBaseline = makeFixtureReport({
      reportId: "20261120-aaaa1111111111111111111111111111",
      domain: "shop.example",
      thirdPartyDomains: 5,
      darkPatternScore: 10,
      keystrokeLeaks: 1
    });
    const zeroFieldsCurrent = makeFixtureReport({
      reportId: "20261125-bbbb2222222222222222222222222222",
      domain: "shop.example",
      thirdPartyDomains: 5,
      darkPatternScore: 10,
      keystrokeLeaks: 0
    });
    zeroFieldsCurrent.leadArm.keystrokes.fieldsTyped = 0;
    zeroFieldsCurrent.leadArm.keystrokes.shadowDomFieldsTyped = 0;
    zeroFieldsCurrent.leadArm.probes.keystrokes = { status: "skipped", reason: "no-eligible-input-fields" };

    const baselinePath = path.join(dir, "baseline.json");
    const currentPath = path.join(dir, "current.json");
    const sarifPath = path.join(dir, "unevaluable.sarif");
    await writeFile(baselinePath, JSON.stringify(leakBaseline), "utf8");
    await writeFile(currentPath, JSON.stringify(zeroFieldsCurrent), "utf8");

    // 1. sbl diff --fail-on-regression MUST exit 3 (not 0) when keystroke comparison has insufficient evidence
    let stdout = "";
    let stderr = "";
    const diffCode = await runSblCli(["diff", baselinePath, currentPath, "--fail-on-regression"], {
      stdout: (s) => {
        stdout += s;
      },
      stderr: (s) => {
        stderr += s;
      }
    });
    assert.equal(diffCode, 3, `Expected exit code 3 for unevaluable baseline diff, got ${diffCode}`);
    assertPageMatchV3(stdout, /#### Insufficient Evidence/);
    assertPageMatchV3(stdout, /typed into 0 fields/i);
    assertPageNoMatchV3(stdout, /No privacy regressions detected relative to baseline\./);
    assertPageMatchV3(stderr, /insufficient evidence/i);

    // 2. Reverse order (0 fields -> leak) with sbl diff --fail-on-regression also exits 3 (insufficient evidence)
    stderr = "";
    const reverseDiffCode = await runSblCli(["diff", currentPath, baselinePath, "--fail-on-regression"], {
      stdout: () => {},
      stderr: (s) => {
        stderr += s;
      }
    });
    assert.equal(reverseDiffCode, 3);
    assertPageMatchV3(stderr, /strictly later/i);

    // 3. sbl scan --diff --fail-on regressions exits 3 and emits SBL-DIFF-INSUFFICIENT-EVIDENCE in SARIF
    stdout = "";
    stderr = "";
    const scanCode = await runSblCli(
      [
        "scan",
        "https://shop.example/",
        "--diff",
        baselinePath,
        "--format",
        "sarif",
        "--output",
        sarifPath,
        "--fail-on",
        "regressions"
      ],
      {
        scanImpl: async () => zeroFieldsCurrent,
        closeBrowserImpl: async () => {},
        stdout: (s) => {
          stdout += s;
        },
        stderr: (s) => {
          stderr += s;
        }
      }
    );
    assert.equal(scanCode, 3, `Expected exit code 3 for unevaluable --fail-on regressions, got ${scanCode}`);
    assertPageMatchV3(stderr, /insufficient evidence/i);
    const sarif = JSON.parse(await readFile(sarifPath, "utf8"));
    assert.ok(
      sarif.runs[0].results.some((r: { ruleId: string }) => r.ruleId === "SBL-DIFF-INSUFFICIENT-EVIDENCE"),
      "SARIF must emit SBL-DIFF-INSUFFICIENT-EVIDENCE warning"
    );

    // 4. --fail-on-insufficient-evidence exits 3 even when --fail-on only checks single-report rules (as in action.yml)
    const actionModeCode = await runSblCli(
      [
        "scan",
        "https://shop.example/",
        "--diff",
        baselinePath,
        "--fail-on",
        "keystrokes,cname",
        "--fail-on-insufficient-evidence"
      ],
      {
        scanImpl: async () => zeroFieldsCurrent,
        closeBrowserImpl: async () => {},
        stdout: () => {},
        stderr: () => {}
      }
    );
    assert.equal(actionModeCode, 3);

    // 5. Standalone diffToSarifV3 also carries SBL-DIFF-INSUFFICIENT-EVIDENCE
    const standaloneSarif = diffToSarifV3(diffScanReportsV3(leakBaseline, zeroFieldsCurrent));
    assert.ok(
      standaloneSarif.runs[0].results.some((r) => r.ruleId === "SBL-DIFF-INSUFFICIENT-EVIDENCE")
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("L12: action.yml names a --fail-on check only when the cause of exit 3 is known", async () => {
  const actionYml = await readFile(path.join(process.cwd(), "action.yml"), "utf8");
  // Run the step's own outcome block in bash for each case, so the test reads what the action prints.
  const from = actionYml.indexOf('        OUTCOME="error"\n');
  const to = actionYml.indexOf('\n        if [ "$SCAN_EXIT" -eq 0 ] && [ "$COMPARABILITY" != "none" ]', from);
  assert.ok(from >= 0 && to > from, "action.yml must keep its outcome block");
  const block = actionYml.slice(from, to);
  const CHECK =
    "::error title=Site Behavior Lab check unevaluable::A --fail-on check lacked evidence. The step log names the check and the reason.";
  const BASELINE = "::error title=Site Behavior Lab evidence incomplete::A requested check or baseline comparison lacked evidence. See the step log for the reason. Baseline comparability is ";
  const run = (comparability: string, failOnInsufficient: string): string => {
    const out = spawnSyncBounded("bash", ["-c", `set -euo pipefail\n${block}\necho "OUTCOME=$OUTCOME"`], {
      encoding: "utf8",
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        SCAN_EXIT: "3",
        COMPARABILITY: comparability,
        SBL_FAIL_ON_INSUFFICIENT: failOnInsufficient
      }
    });
    assert.equal(out.status, 0, `bash failed: ${out.stderr}`);
    assert.equal(out.signal, null);
    assert.ok(out.stdout.includes("OUTCOME=insufficient-evidence"), out.stdout);
    return out.stdout;
  };
  for (const [comparability, gate] of [
    ["none", "true"],
    ["comparable", "true"],
    ["partial", "false"],
    ["insufficient-evidence", "false"]
  ]) {
    const printed = run(comparability, gate);
    assert.ok(printed.includes(CHECK), `${comparability}/${gate}: ${printed}`);
    assert.equal(printed.includes(BASELINE), false, `${comparability}/${gate}: ${printed}`);
  }
  for (const comparability of ["partial", "insufficient-evidence"]) {
    const printed = run(comparability, "true");
    assert.ok(printed.includes(`${BASELINE}'${comparability}'.`), printed);
    assert.equal(printed.includes(CHECK), false, printed);
  }
});

test("buildArmContextOptionsV3 sets explicit <-loopback> proxy bypass and throws without proxy outside fixture path", () => {
  const withProxy = buildArmContextOptionsV3({
    device: "desktop",
    gpcEnabled: false,
    proxyServer: "http://127.0.0.1:45678"
  });
  assert.deepEqual(withProxy?.proxy, {
    server: "http://127.0.0.1:45678",
    bypass: "<-loopback>"
  });

  assert.throws(
    () =>
      buildArmContextOptionsV3({
        device: "desktop",
        gpcEnabled: false
      }),
    /proxy/i
  );

  const fixtureOnly = buildArmContextOptionsV3({
    device: "desktop",
    gpcEnabled: false,
    allowLoopbackFixture: true
  });
  assert.equal(fixtureOnly?.proxy, undefined);
});

test("runSblCli --allow-loopback keeps the proxy path and does not pass allowLoopbackFixture", async () => {
  let capturedDeps: ScanSiteV3Deps | undefined;
  const fixture = makeFixtureReport({
    reportId: "20261203-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    domain: "127.0.0.1",
    thirdPartyDomains: 0,
    darkPatternScore: 0
  });
  const code = await runSblCli(["scan", "http://127.0.0.1:4321/", "--allow-loopback", "--format", "json"], {
    scanImpl: async (_req, deps) => {
      capturedDeps = deps;
      return fixture;
    },
    closeBrowserImpl: async () => {},
    stdout: () => {},
    stderr: () => {}
  });
  assert.equal(code, 0);
  assert.notEqual(capturedDeps?.allowLoopbackFixture, true, "--allow-loopback must not disable the proxy via allowLoopbackFixture");
  assert.equal(capturedDeps?.allowTargetLoopback, true);
});

test("regression gate exits 0 on a cookies-only comparability gap while exiting 3 on a keystrokes gap", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-p10-cookies-gate-"));
  try {
    const baseline = makeFixtureReport({
      reportId: "20261203-d0000000000000000000000000000001",
      domain: "shop.example",
      thirdPartyDomains: 3,
      darkPatternScore: 0
    });
    const cookiesGapCurrent = makeFixtureReport({
      reportId: "20261203-d0000000000000000000000000000002",
      domain: "shop.example",
      thirdPartyDomains: 3,
      darkPatternScore: 0
    });
    cookiesGapCurrent.scannedAt = "2026-12-03T13:00:00.000Z";
    cookiesGapCurrent.leadArm.probes.cookies = {
      status: "partial",
      reason: "cookie-cap-reached",
      omittedCount: 4
    };

    const keystrokesGapCurrent = makeFixtureReport({
      reportId: "20261203-d0000000000000000000000000000003",
      domain: "shop.example",
      thirdPartyDomains: 3,
      darkPatternScore: 0
    });
    keystrokesGapCurrent.scannedAt = "2026-12-03T13:00:00.000Z";
    keystrokesGapCurrent.leadArm.probes.keystrokes = {
      status: "partial",
      reason: "input-readback-failed"
    };

    const baselinePath = path.join(dir, "baseline.json");
    const cookiesGapPath = path.join(dir, "cookies-gap.json");
    const keystrokesGapPath = path.join(dir, "keystrokes-gap.json");
    await writeFile(baselinePath, JSON.stringify(baseline), "utf8");
    await writeFile(cookiesGapPath, JSON.stringify(cookiesGapCurrent), "utf8");
    await writeFile(keystrokesGapPath, JSON.stringify(keystrokesGapCurrent), "utf8");

    // 1. Cookies-only gap: still "partial" / Not comparable in output, but exits 0 with gate on.
    let cookiesMd = "";
    const cookiesScanExit = await runSblCli(
      ["scan", "https://shop.example/", "--diff", baselinePath, "--fail-on", "regressions", "--fail-on-insufficient-evidence"],
      {
        scanImpl: async () => cookiesGapCurrent,
        closeBrowserImpl: async () => {},
        stdout: (s) => {
          cookiesMd += s;
        },
        stderr: () => {}
      }
    );
    assert.equal(cookiesScanExit, 0, "cookies-only partial pair must exit 0 under --fail-on-insufficient-evidence");
    assertPageMatchV3(cookiesMd, /\| Cookies \| Not comparable \|/);

    let cookiesJsonOut = "";
    const cookiesDiffExit = await runSblCli(
      ["diff", baselinePath, cookiesGapPath, "--format", "json", "--fail-on-regression"],
      {
        stdout: (s) => {
          cookiesJsonOut += s;
        },
        stderr: () => {}
      }
    );
    assert.equal(cookiesDiffExit, 0, "sbl diff --fail-on-regression must exit 0 on cookies-only gap");
    const parsedCookiesDiff = JSON.parse(cookiesJsonOut) as ReturnType<typeof diffScanReportsV3>;
    assert.equal(parsedCookiesDiff.comparability.status, "partial");
    assert.equal(parsedCookiesDiff.comparability.families.cookies.status, "insufficient-evidence");

    // 2. Keystrokes-family gap: still exits 3 under --fail-on-insufficient-evidence and --fail-on-regression.
    const keystrokesScanExit = await runSblCli(
      ["scan", "https://shop.example/", "--diff", baselinePath, "--fail-on-insufficient-evidence"],
      {
        scanImpl: async () => keystrokesGapCurrent,
        closeBrowserImpl: async () => {},
        stdout: () => {},
        stderr: () => {}
      }
    );
    assert.equal(keystrokesScanExit, 3, "keystrokes-family gap must still exit 3 under --fail-on-insufficient-evidence");

    const keystrokesDiffExit = await runSblCli(["diff", baselinePath, keystrokesGapPath, "--fail-on-regression"], {
      stdout: () => {},
      stderr: () => {}
    });
    assert.equal(keystrokesDiffExit, 3, "sbl diff --fail-on-regression must still exit 3 on keystrokes-family gap");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("sbl diff refuses a --format value it cannot write, in the scan command's words", async () => {
  // diff used to keep Markdown for any value it did not know and exit 0, so a
  // typo in a CI step handed a JSON or SARIF reader Markdown with no error.
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-cli-diff-format-"));
  try {
    const beforePath = path.join(dir, "before.json");
    const afterPath = path.join(dir, "after.json");
    for (const [file, reportId] of [
      [beforePath, "20261206-f0000000000000000000000000000001"],
      [afterPath, "20261206-f0000000000000000000000000000002"]
    ]) {
      const report = makeFixtureReport({ reportId, domain: "shop.example", thirdPartyDomains: 3, darkPatternScore: 0 });
      await writeFile(file, JSON.stringify(report), "utf8");
    }
    const run = async (argv: string[]) => {
      let stdout = "";
      let stderr = "";
      let scanned = false;
      const code = await runSblCli(argv, {
        scanImpl: async () => {
          scanned = true;
          throw new Error("an invocation error must stop before the scan");
        },
        closeBrowserImpl: async () => {},
        stdout: (s) => {
          stdout += s;
        },
        stderr: (s) => {
          stderr += s;
        }
      });
      return { code, stdout, stderr, scanned };
    };

    const scanTypo = await run(["scan", "https://shop.example/", "--format", "sarf"]);
    const expected = "Invalid --format value: sarf (expected json, markdown, or sarif)\n";
    assert.deepEqual(scanTypo, { code: 1, stdout: "", stderr: expected, scanned: false });
    for (const argv of [
      ["diff", beforePath, afterPath, "--format", "sarf"],
      ["diff", beforePath, afterPath, "--format", "sarf", "--fail-on-regression"]
    ]) {
      assert.deepEqual(await run(argv), { code: 1, stdout: "", stderr: expected, scanned: false }, argv.join(" "));
    }
    // Missing values must not swallow --fail-on-regression and pass.
    assert.deepEqual(await run(["diff", beforePath, afterPath, "--format", "--fail-on-regression"]), {
      code: 1,
      stdout: "",
      stderr: "--format requires a value.\n",
      scanned: false
    });

    // --format with nothing after it is an option the command cannot read, in
    // both commands alike.
    for (const argv of [
      ["scan", "https://shop.example/", "--format"],
      ["diff", beforePath, afterPath, "--format"]
    ]) {
      assert.deepEqual(await run(argv), { code: 1, stdout: "", stderr: "--format requires a value.\n", scanned: false }, argv.join(" "));
    }

    // Each value it can write still writes that format.
    const json = await run(["diff", beforePath, afterPath, "--format", "json"]);
    assert.equal(json.code, 0, json.stderr);
    assert.equal(JSON.parse(json.stdout).currentReportId, "20261206-f0000000000000000000000000000002");
    const sarif = await run(["diff", beforePath, afterPath, "--format", "sarif"]);
    assert.equal(sarif.code, 0, sarif.stderr);
    assert.equal(JSON.parse(sarif.stdout).version, "2.1.0");
    const markdown = await run(["diff", beforePath, afterPath, "--format", "markdown"]);
    assert.equal(markdown.code, 0, markdown.stderr);
    assertPageMatchV3(markdown.stdout, /Baseline Diff/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("sbl verify rejects reports missing leadArm.conditions or required summary counters with field-specific issues", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-verify-required-fields-"));
  try {
    const base = makeFixtureReport({
      reportId: "20261209-f1000000000000000000000000000001",
      domain: "shop.example",
      thirdPartyDomains: 4,
      darkPatternScore: 0
    });

    const missingConditions = structuredClone(base) as unknown as Record<string, Record<string, unknown>>;
    delete missingConditions.leadArm.conditions;
    const missingConditionsPath = path.join(dir, "missing-conditions.json");
    await writeFile(missingConditionsPath, JSON.stringify(missingConditions), "utf8");

    const missingSummaryField = structuredClone(base) as unknown as {
      leadArm: { summary: Record<string, unknown> };
    };
    delete missingSummaryField.leadArm.summary.thirdPartyDomains;
    const missingSummaryPath = path.join(dir, "missing-summary-field.json");
    await writeFile(missingSummaryPath, JSON.stringify(missingSummaryField), "utf8");

    const runVerify = async (filePath: string) => {
      let stdout = "";
      let stderr = "";
      const code = await runSblCli(["verify", filePath, "--json"], {
        stdout: (s) => {
          stdout += s;
        },
        stderr: (s) => {
          stderr += s;
        }
      });
      return { code, stdout, stderr };
    };

    const resConditions = await runVerify(missingConditionsPath);
    assert.equal(resConditions.code, 2);
    const parsedConditions = JSON.parse(resConditions.stdout) as { ok: boolean; issues: string[] };
    assert.equal(parsedConditions.ok, false);
    assert.ok(
      parsedConditions.issues.some((issue) => issue.includes("leadArm.conditions")),
      `expected leadArm.conditions issue, got: ${parsedConditions.issues.join("; ")}`
    );

    const resSummary = await runVerify(missingSummaryPath);
    assert.equal(resSummary.code, 2);
    const parsedSummary = JSON.parse(resSummary.stdout) as { ok: boolean; issues: string[] };
    assert.equal(parsedSummary.ok, false);
    assert.ok(
      parsedSummary.issues.some((issue) => issue.includes("leadArm.summary.thirdPartyDomains")),
      `expected leadArm.summary.thirdPartyDomains issue, got: ${parsedSummary.issues.join("; ")}`
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("CLI protects baseline from aliased --save-report, keeps --index local, forwards SARIF artifact URI, and fails fast on invalid --fail-on", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-cli-hardening-"));
  const savedEnv = {
    SITE_BEHAVIOR_LAB_V3_DATA_DIR: process.env.SITE_BEHAVIOR_LAB_V3_DATA_DIR,
    CLOUDFLARE_ACCOUNT_ID: process.env.CLOUDFLARE_ACCOUNT_ID,
    CLOUDFLARE_D1_DATABASE_ID: process.env.CLOUDFLARE_D1_DATABASE_ID,
    CLOUDFLARE_D1_API_TOKEN: process.env.CLOUDFLARE_D1_API_TOKEN,
    CLOUDFLARE_API_BASE_URL: process.env.CLOUDFLARE_API_BASE_URL,
    SITE_BEHAVIOR_LAB_R2_ENDPOINT: process.env.SITE_BEHAVIOR_LAB_R2_ENDPOINT,
    SITE_BEHAVIOR_LAB_R2_BUCKET: process.env.SITE_BEHAVIOR_LAB_R2_BUCKET,
    SITE_BEHAVIOR_LAB_R2_ACCESS_KEY_ID: process.env.SITE_BEHAVIOR_LAB_R2_ACCESS_KEY_ID,
    SITE_BEHAVIOR_LAB_R2_SECRET_ACCESS_KEY: process.env.SITE_BEHAVIOR_LAB_R2_SECRET_ACCESS_KEY
  };
  try {
    const baseline = makeFixtureReport({
      reportId: "20261210-c1000000000000000000000000000001",
      domain: "shop.example",
      thirdPartyDomains: 2,
      darkPatternScore: 0
    });
    const fresh = makeFixtureReport({
      reportId: "20261210-c1000000000000000000000000000002",
      domain: "shop.example",
      thirdPartyDomains: 3,
      darkPatternScore: 0,
      keystrokeLeaks: 1
    });
    const baselinePath = path.join(dir, "baseline.json");
    const baselineRaw = `${JSON.stringify(baseline, null, 2)}\n`;
    await writeFile(baselinePath, baselineRaw, "utf8");
    const aliasPath = path.join(dir, "baseline-link.json");
    await symlink(baselinePath, aliasPath);

    // 1. Aliased --save-report and --diff refuses with exit 1 before scanning and leaves baseline intact
    let scanCalled = false;
    let stderr = "";
    const aliasCode = await runSblCli(
      ["scan", "https://shop.example/", "--diff", baselinePath, "--save-report", aliasPath],
      {
        scanImpl: async () => {
          scanCalled = true;
          return fresh;
        },
        closeBrowserImpl: async () => {},
        stdout: () => {},
        stderr: (s) => {
          stderr += s;
        }
      }
    );
    assert.equal(aliasCode, 1);
    assert.equal(scanCalled, false, "aliased baseline/--save-report must fail before running scan");
    assert.match(stderr, /Refusing to overwrite baseline/);
    assert.equal(await readFile(baselinePath, "utf8"), baselineRaw, "baseline file must remain intact");

    // 2. Unknown or malformed --fail-on fails with exit 1 BEFORE running scan (never exit 2 policy-violation)
    for (const badRule of ["unknown-rule", "third-parties>abc"]) {
      let ran = false;
      let badErr = "";
      const badCode = await runSblCli(["scan", "https://shop.example/", "--fail-on", badRule], {
        scanImpl: async () => {
          ran = true;
          return fresh;
        },
        closeBrowserImpl: async () => {},
        stdout: () => {},
        stderr: (s) => {
          badErr += s;
        }
      });
      assert.equal(badCode, 1, `bad rule ${badRule} must exit 1`);
      assert.equal(ran, false, `bad rule ${badRule} must fail before scanning`);
      assert.match(badErr, /Invalid --fail-on rule/);
    }

    // 3. --index stays strictly local even when remote D1/R2 credentials exist in env, and custom --save-report reaches SARIF
    const localDataDir = path.join(dir, "local-v3-data");
    process.env.SITE_BEHAVIOR_LAB_V3_DATA_DIR = localDataDir;
    process.env.CLOUDFLARE_ACCOUNT_ID = "00000000000000000000000000000000";
    process.env.CLOUDFLARE_D1_DATABASE_ID = "00000000-0000-0000-0000-000000000000";
    process.env.CLOUDFLARE_D1_API_TOKEN = "unused-remote-token";
    process.env.CLOUDFLARE_API_BASE_URL = "http://127.0.0.1:1/unreachable-d1";
    process.env.SITE_BEHAVIOR_LAB_R2_ENDPOINT = "http://127.0.0.1:1/unreachable-r2";
    process.env.SITE_BEHAVIOR_LAB_R2_BUCKET = "unused-bucket";
    process.env.SITE_BEHAVIOR_LAB_R2_ACCESS_KEY_ID = "unused-key";
    process.env.SITE_BEHAVIOR_LAB_R2_SECRET_ACCESS_KEY = "unused-secret";

    const customReportPath = path.join(dir, "custom-report.v3.json");
    const sarifOutPath = path.join(dir, "custom.sarif");
    let indexErr = "";
    const indexCode = await runSblCli(
      [
        "scan",
        "https://shop.example/",
        "--format",
        "sarif",
        "--output",
        sarifOutPath,
        "--save-report",
        customReportPath,
        "--index"
      ],
      {
        scanImpl: async () => fresh,
        closeBrowserImpl: async () => {},
        stdout: () => {},
        stderr: (s) => {
          indexErr += s;
        }
      }
    );
    assert.equal(indexCode, 0, indexErr);
    assert.equal(existsSync(path.join(localDataDir, "v3-index.sqlite")), true, "--index must write local SQLite");
    assert.equal(
      existsSync(path.join(localDataDir, "blobs", "v3", "reports", `${fresh.reportId}.json`)),
      true,
      "--index must write report blobs under <dataDir>/blobs so the local web server can serve them"
    );
    const sarif = JSON.parse(await readFile(sarifOutPath, "utf8")) as {
      runs: { results: { locations: { physicalLocation: { artifactLocation: { uri: string } } }[] }[] }[];
    };
    const uris = sarif.runs[0].results.flatMap((r) =>
      r.locations.map((l) => l.physicalLocation.artifactLocation.uri)
    );
    assert.ok(uris.length > 0);
    assert.ok(
      uris.every((uri) => uri.endsWith("custom-report.v3.json")),
      `SARIF artifactLocation.uri must reflect --save-report path, got: ${JSON.stringify(uris)}`
    );

    // 3b. Local web server runtime context against the same SITE_BEHAVIOR_LAB_V3_DATA_DIR loads the CLI-indexed report
    delete process.env.CLOUDFLARE_ACCOUNT_ID;
    delete process.env.CLOUDFLARE_D1_DATABASE_ID;
    delete process.env.CLOUDFLARE_D1_API_TOKEN;
    delete process.env.CLOUDFLARE_API_BASE_URL;
    delete process.env.SITE_BEHAVIOR_LAB_R2_ENDPOINT;
    delete process.env.SITE_BEHAVIOR_LAB_R2_BUCKET;
    delete process.env.SITE_BEHAVIOR_LAB_R2_ACCESS_KEY_ID;
    delete process.env.SITE_BEHAVIOR_LAB_R2_SECRET_ACCESS_KEY;
    await resetV3RuntimeContextForTests();
    const webCtx = await getV3RuntimeContext({
      SITE_BEHAVIOR_LAB_V3_DATA_DIR: localDataDir,
      SITE_BEHAVIOR_LAB_V3_SEED_DIR: "none"
    });
    try {
      const servable = await loadServableReportV3(webCtx, fresh.reportId);
      assert.equal(servable?.report.reportId, fresh.reportId, "local web server must read report indexed by CLI --index");
    } finally {
      await resetV3RuntimeContextForTests();
    }

    // 4. Hard-linked --save-report / --output on scan and --output on diff refuse before writing
    const hardlinkPath = path.join(dir, "baseline-hardlink.json");
    await link(baselinePath, hardlinkPath);
    let hlScanned = false;
    let hlErr = "";
    const hlScanCode = await runSblCli(
      ["scan", "https://shop.example/", "--diff", baselinePath, "--save-report", hardlinkPath],
      {
        scanImpl: async () => {
          hlScanned = true;
          return fresh;
        },
        closeBrowserImpl: async () => {},
        stdout: () => {},
        stderr: (s) => {
          hlErr += s;
        }
      }
    );
    assert.equal(hlScanCode, 1);
    assert.equal(hlScanned, false, "hard-linked baseline/--save-report must fail before scanning");
    assert.match(hlErr, /Refusing to overwrite baseline/);
    assert.equal(await readFile(baselinePath, "utf8"), baselineRaw);

    const freshPath = path.join(dir, "after.json");
    const freshRaw = `${JSON.stringify(fresh, null, 2)}\n`;
    await writeFile(freshPath, freshRaw, "utf8");
    for (const targetOut of [baselinePath, freshPath, hardlinkPath]) {
      let diffErr = "";
      const diffCode = await runSblCli(["diff", baselinePath, freshPath, "--output", targetOut], {
        stdout: () => {},
        stderr: (s) => {
          diffErr += s;
        }
      });
      assert.equal(diffCode, 1, `sbl diff --output ${targetOut} must refuse to overwrite input`);
      assert.match(diffErr, /Refusing to overwrite input report/);
    }
    assert.equal(await readFile(baselinePath, "utf8"), baselineRaw);
    assert.equal(await readFile(freshPath, "utf8"), freshRaw);

    // 5. action.yml prevents baseline collision (including hard links), removes stale report before scanning, and gates outputs/summary strictly on completed exits 0|2|3
    const actionYml = await readFile(path.join(process.cwd(), "action.yml"), "utf8");
    assertPageMatchV3(actionYml, /rm -f -- "\$SBL_REPORT_OUT"/);
    assertPageMatchV3(actionYml, /case "\$SCAN_EXIT" in[\s\S]*0\|2\|3\)/);
    assertPageMatchV3(actionYml, /"\$COMPLETED_RUN" -eq 1.*-f "\$SBL_REPORT_OUT"/);
    assertPageMatchV3(actionYml, /report-output and baseline resolve to the same file/);
    assertPageMatchV3(actionYml, /sameInode/);
  } finally {
    for (const [key, val] of Object.entries(savedEnv)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
    await rm(dir, { recursive: true, force: true });
  }
});

test("sbl verify rejects missing nested structures that would crash summary or diff, and CNAME-partial diffs withhold policy disclosure regressions", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-verify-policy-gate-"));
  try {
    const base = makeFixtureReport({
      reportId: "20261210-d1000000000000000000000000000001",
      domain: "shop.example",
      thirdPartyDomains: 2,
      darkPatternScore: 0
    });
    const validPath = path.join(dir, "valid.json");
    await writeFile(validPath, `${JSON.stringify(base, null, 2)}\n`, "utf8");

    // 1. Removing leadArm.consent.banner must fail verify AND fail summary cleanly (exit 1, not crash)
    const noBanner = structuredClone(base) as unknown as Record<string, unknown>;
    delete ((noBanner.leadArm as Record<string, unknown>).consent as Record<string, unknown>).banner;
    const noBannerPath = path.join(dir, "no-banner.json");
    await writeFile(noBannerPath, `${JSON.stringify(noBanner)}\n`, "utf8");

    let verifyBannerOut = "";
    assert.equal(
      await runSblCli(["verify", noBannerPath, "--json"], {
        stdout: (s) => {
          verifyBannerOut += s;
        },
        stderr: () => {}
      }),
      2
    );
    const parsedBanner = JSON.parse(verifyBannerOut) as { ok: boolean; issues: string[] };
    assert.equal(parsedBanner.ok, false);
    assert.ok(parsedBanner.issues.some((i) => i.includes("leadArm.consent.banner")));

    let summaryErr = "";
    assert.equal(
      await runSblCli(["summary", noBannerPath], {
        stdout: () => {},
        stderr: (s) => {
          summaryErr += s;
        }
      }),
      1
    );
    assert.match(summaryErr, /leadArm\.consent\.banner/);

    // 2. Removing provenance.engineVersions must fail verify AND fail diff cleanly (exit 1, not crash)
    const noEngineVersions = structuredClone(base) as unknown as Record<string, unknown>;
    delete (noEngineVersions.provenance as Record<string, unknown>).engineVersions;
    const noEvPath = path.join(dir, "no-engine-versions.json");
    await writeFile(noEvPath, `${JSON.stringify(noEngineVersions)}\n`, "utf8");

    let verifyEvOut = "";
    assert.equal(
      await runSblCli(["verify", noEvPath, "--json"], {
        stdout: (s) => {
          verifyEvOut += s;
        },
        stderr: () => {}
      }),
      2
    );
    const parsedEv = JSON.parse(verifyEvOut) as { ok: boolean; issues: string[] };
    assert.equal(parsedEv.ok, false);
    assert.ok(parsedEv.issues.some((i) => i.includes("provenance.engineVersions")));

    let diffEvErr = "";
    assert.equal(
      await runSblCli(["diff", noEvPath, validPath], {
        stdout: () => {},
        stderr: (s) => {
          diffEvErr += s;
        }
      }),
      1
    );
    assert.match(diffEvErr, /provenance\.engineVersions/);

    // 3. Unchanged site where baseline DNS CNAME lookup failed and current succeeded:
    //    both entities and policy disclosure must be insufficient-evidence, so --fail-on regressions
    //    never emits a policy-disclosure violation (exit 2).
    const prevVisit = makeFixtureReport({
      reportId: "20261210-d2000000000000000000000000000001",
      domain: "shop.example",
      thirdPartyDomains: 2,
      darkPatternScore: 0,
      cnameCloaks: 0
    });
    prevVisit.leadArm.probes.cname = { status: "partial", reason: "dns-lookup-failures", omittedCount: 1 };
    prevVisit.leadArm.policy = {
      url: "https://shop.example/privacy",
      language: "en",
      textLength: 4200,
      fromIframe: false,
      claims: [],
      mentionedEntities: ["Google Analytics"],
      unmentionedEntities: []
    };

    const currVisit = makeFixtureReport({
      reportId: "20261210-d2000000000000000000000000000002",
      domain: "shop.example",
      thirdPartyDomains: 2,
      darkPatternScore: 0,
      cnameCloaks: 1
    });
    currVisit.leadArm.policy = {
      url: "https://shop.example/privacy",
      language: "en",
      textLength: 4200,
      fromIframe: false,
      claims: [],
      mentionedEntities: ["Google Analytics"],
      unmentionedEntities: ["Adobe Experience Cloud"]
    };

    const diff = diffScanReportsV3(prevVisit, currVisit);
    assert.equal(diff.comparability.families.entities.status, "insufficient-evidence");
    assert.equal(diff.comparability.families.policy.status, "insufficient-evidence");
    assert.equal(
      diff.regressions.some((r) => r.kind === "policy-disclosure-regression"),
      false,
      "partial CNAME check must suppress policy-disclosure-regression"
    );
    assert.equal(diff.regressions.length, 0);
    const gateResults = evaluateFailOnRulesV3(currVisit, diff, ["regressions"]);
    assert.ok(gateResults.length > 0);
    assert.equal(
      gateResults.every((v) => v.kind === "insufficient-evidence"),
      true,
      `--fail-on regressions must report insufficient-evidence, not a policy violation: ${JSON.stringify(gateResults)}`
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("F11 and F12: verify rejects conflicting or canonical-hash manifests and malformed arm phase arrays", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-f11-f12-"));
  try {
    const base = makeFixtureReport({
      reportId: "20261210-f1100000000000000000000000000001",
      domain: "verify-strict.example",
      thirdPartyDomains: 2,
      darkPatternScore: 0
    });
    const rawJson = `${JSON.stringify(base, null, 2)}\n`;
    const reportPath = path.join(dir, `${base.reportId}.json`);
    await writeFile(reportPath, rawJson, "utf8");
    const rawSha = createHash("sha256").update(rawJson, "utf8").digest("hex");
    const canonicalDigest = reportV3Digest(base);
    assert.notEqual(rawSha, canonicalDigest, "pretty-printed JSON raw SHA must differ from canonical digest");

    // 1. Valid manifest entry passes.
    const validEntry = {
      reportId: base.reportId,
      canonicalDomain: base.canonicalDomain,
      scannedAt: base.scannedAt,
      file: `reports/${base.reportId}.json`,
      sha256: rawSha,
      bytes: Buffer.byteLength(rawJson, "utf8"),
      reportDigest: canonicalDigest
    };
    const asManifest = (reports: unknown[]) => JSON.stringify({ schemaVersion: 1, reports });
    const validVerify = verifyReportV3Json(rawJson, { manifestJson: asManifest([validEntry]) });
    assert.equal(validVerify.ok, true, validVerify.issues.join("; "));
    assert.equal(validVerify.manifestMatched, true);

    // 2. Duplicate conflicting reportId entries in manifest must fail.
    const dupVerify = verifyReportV3Json(rawJson, {
      manifestJson: asManifest([validEntry, { ...validEntry, sha256: "f".repeat(64) }])
    });
    assert.equal(dupVerify.ok, false);
    assert.equal(dupVerify.manifestMatched, false);
    assert.ok(dupVerify.issues.some((i) => /duplicate entries/i.test(i)));

    // 3. Manifest sha256 containing canonical digest instead of raw file SHA-256 must fail.
    const canonicalAsRawVerify = verifyReportV3Json(rawJson, {
      manifestJson: asManifest([{ ...validEntry, sha256: canonicalDigest }])
    });
    assert.equal(canonicalAsRawVerify.ok, false);
    assert.equal(canonicalAsRawVerify.manifestMatched, false);

    // 4. Manifest metadata mismatch (reportDigest, scannedAt, file) must fail.
    const wrongDigestVerify = verifyReportV3Json(rawJson, {
      manifestJson: asManifest([{ ...validEntry, reportDigest: "0".repeat(64) }])
    });
    assert.equal(wrongDigestVerify.ok, false);
    const wrongScannedAtVerify = verifyReportV3Json(rawJson, {
      manifestJson: asManifest([{ ...validEntry, scannedAt: "2026-12-01T00:00:00.000Z" }])
    });
    assert.equal(wrongScannedAtVerify.ok, false);

    // 5. F12: phases: [null] must fail validateScanReportV3 and CLI sbl verify, while buildPhaseTimelineV3 stays crash-free.
    const badPhase = structuredClone(base) as unknown as Record<string, unknown>;
    (badPhase.leadArm as Record<string, unknown>).phases = [null];
    const issues = validateScanReportV3(badPhase);
    assert.ok(issues.some((i) => i.includes("leadArm.phases[0]")), `expected phases[0] issue, got ${JSON.stringify(issues)}`);

    const badPhasePath = path.join(dir, "bad-phase.json");
    await writeFile(badPhasePath, JSON.stringify(badPhase), "utf8");
    let verifyOut = "";
    assert.equal(
      await runSblCli(["verify", badPhasePath, "--json"], {
        stdout: (s) => {
          verifyOut += s;
        },
        stderr: () => {}
      }),
      2
    );
    const parsedBad = JSON.parse(verifyOut) as { ok: boolean; issues: string[] };
    assert.equal(parsedBad.ok, false);
    assert.ok(parsedBad.issues.some((i) => i.includes("leadArm.phases[0]")));

    // Defensive check on buildPhaseTimelineV3 with malformed phases
    assert.doesNotThrow(() => buildPhaseTimelineV3((badPhase.leadArm as unknown) as ScanReportV3["leadArm"]));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("F22: browser report import accepts 8-32 MiB v3 reports regardless of key order, handles near-limit downloads, and keeps non-v3 capped at 8 MiB", async () => {
  const makeMemFile = (text: string): Pick<File, "size" | "arrayBuffer"> => {
    const bytes = new TextEncoder().encode(text);
    return {
      size: bytes.byteLength,
      arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
    };
  };

  // Helper matching app/site-behavior-app.tsx's exact upload path (bounded strict parse, no header sniff).
  const openUploadedReport = async (file: Pick<File, "size" | "arrayBuffer">): Promise<{ kind: "v3"; report: ScanReportV3 } | { kind: "other"; payload: unknown }> => {
    const contents = await readClientFileText(file, {
      label: "This report JSON",
      maxBytes: BROWSER_V3_SCAN_RESPONSE_MAX_BYTES
    });
    const payload = parseJsonTextWithPolicy(contents, "This report JSON");
    if (payload && typeof payload === "object" && (payload as { schemaVersion?: unknown }).schemaVersion === 3) {
      const issues = validateReportEvidenceV3(payload);
      assert.deepEqual(issues, [], `valid v3 upload failed evidence validation: ${issues.join("; ")}`);
      return { kind: "v3", report: toPublicScanReportV3(payload as ScanReportV3) };
    }
    const utf8Bytes = Math.max(file.size, new TextEncoder().encode(contents).byteLength);
    if (utf8Bytes > BROWSER_PUBLIC_REPORT_JSON_MAX_BYTES) {
      throw new ClientFileTooLargeError(utf8Bytes, BROWSER_PUBLIC_REPORT_JSON_MAX_BYTES, "This report JSON");
    }
    return { kind: "other", payload };
  };

  // Build an actual ~11.6 MiB multi-arm v3 report AND a near-limit ~23 MiB compact report
  // whose pretty-printed JSON exceeds 32 MiB.
  const base = makeFixtureReport({
    reportId: "20261210-f2200000000000000000000000000001",
    domain: "large-import.example",
    thirdPartyDomains: 2,
    darkPatternScore: 0
  });
  base.leadArm.gpcPageReadback = false;
  // The size fixture replaces the entire trace with script requests.
  base.leadArm.beacons = [];
  const benignUrl = `https://cdn.large-import.example/${"segment/item/".repeat(20)}app.js`;
  const makeArmReqs = (count: number, redirectHops: number): ScanReportV3["leadArm"]["network"] => {
    const hops = Array.from({ length: redirectHops }, (_, h) => `https://hop${h}.large-import.example/${"r/seg/".repeat(18)}h.js`);
    const rows: ScanReportV3["leadArm"]["network"] = Array.from({ length: count }, (_, i) => ({
      id: i + 1,
      phase: "passive-load" as const,
      url: `${benignUrl}?idx=${i}`,
      domain: "cdn.large-import.example",
      registrableDomain: "large-import.example",
      method: "GET",
      resourceType: "script",
      status: 200,
      thirdParty: false,
      protocol: "h2",
      encodedBytes: 512,
      startedAtMs: 10,
      durationMs: 15,
      redirectChain: hops,
      responseHeaders: {},
      requestHeaders: {},
      entity: null,
      shields: {
        matched: false,
        shouldBlockStandard: false,
        shouldBlockAggressive: false,
        blocked: false,
        rule: null,
        list: null,
        exception: null,
        redirect: null,
        rewrittenUrl: null,
        important: false
      },
      initiator: {
        type: "script" as const,
        scriptUrl: benignUrl,
        scriptDomain: "cdn.large-import.example",
        callStack: Array.from({ length: 4 }, (_, f) => ({
          functionName: `fn_${f}`,
          url: benignUrl,
          domain: "cdn.large-import.example",
          lineNumber: f + 1,
          columnNumber: 4
        }))
      }
    }));
    // The GPC comparison checks the navigation itself, independent of
    // subresource evidence and the padding used for the byte-limit cases.
    rows[0] = {
      ...rows[0], url: base.finalUrl, domain: base.canonicalDomain, resourceType: "document",
      redirectChain: [], initiator: { type: "other" }, startedAtMs: 0
    };
    return rows;
  };
  const makeGpcArm = (baseline: ScanReportV3["leadArm"]) => {
    const variant = structuredClone(baseline);
    variant.armId = "gpc-on";
    variant.conditions.gpcEnabled = true;
    variant.gpcPageReadback = true;
    for (const request of variant.network) request.requestHeaders.secGpc = "1";
    return variant;
  };

  // 1. ~11.6 MiB report: pretty-printed download stays under 32 MiB and reopens cleanly
  //    even when schemaVersion is placed at the VERY END of the JSON object.
  const midReport = structuredClone(base);
  midReport.leadArm.network = makeArmReqs(1_000, 8);
  midReport.leadArm.summary = buildArmSummaryV3({ ...midReport.leadArm, firstPartyDomain: midReport.canonicalDomain });
  midReport.comparisonArms = [
    { ...structuredClone(midReport.leadArm), armId: "shields-standard" },
    makeGpcArm(midReport.leadArm)
  ];
  const midDownload = serializeV3ReportForDownload(midReport);
  const midBytes = Buffer.byteLength(midDownload, "utf8");
  assert.ok(midBytes > BROWSER_PUBLIC_REPORT_JSON_MAX_BYTES, `expected >8 MiB download, got ${midBytes}`);
  assert.ok(midBytes < BROWSER_V3_SCAN_RESPONSE_MAX_BYTES, `expected <32 MiB download, got ${midBytes}`);
  // Re-serialize putting provenance and top-level schemaVersion LAST (far past 64 KiB) to prove key order is unrestricted.
  const { schemaVersion, provenance, ...restMid } = midReport;
  const lateKeyJson = JSON.stringify({ ...restMid, provenance, schemaVersion });
  assert.ok(lateKeyJson.indexOf('"schemaVersion":3') > 65_536, "schemaVersion must appear after 64 KiB");
  const openedLate = await openUploadedReport(makeMemFile(lateKeyJson));
  assert.equal(openedLate.kind, "v3");
  assert.equal(openedLate.report.reportId, midReport.reportId);

  // 2. Near-limit report (~22-28 MiB compact, >32 MiB pretty-printed):
  //    serializeV3ReportForDownload falls back to compact JSON <= 32 MiB so download -> reopen succeeds!
  const nearLimit = structuredClone(base);
  nearLimit.leadArm.network = makeArmReqs(1_300, 12);
  nearLimit.leadArm.summary = buildArmSummaryV3({ ...nearLimit.leadArm, firstPartyDomain: nearLimit.canonicalDomain });
  nearLimit.comparisonArms = [
    { ...structuredClone(nearLimit.leadArm), armId: "shields-standard" },
    { ...structuredClone(nearLimit.leadArm), armId: "shields-aggressive" },
    makeGpcArm(nearLimit.leadArm),
    { ...structuredClone(nearLimit.leadArm), armId: "consent-reject" }
  ];
  const compactSize = Buffer.byteLength(`${JSON.stringify(nearLimit)}\n`, "utf8");
  const prettySize = Buffer.byteLength(`${JSON.stringify(nearLimit, null, 2)}\n`, "utf8");
  assert.ok(compactSize < BROWSER_V3_SCAN_RESPONSE_MAX_BYTES, `compact size ${compactSize} should be <32 MiB`);
  assert.ok(prettySize > BROWSER_V3_SCAN_RESPONSE_MAX_BYTES, `pretty size ${prettySize} should exceed 32 MiB`);
  const nearLimitDownload = serializeV3ReportForDownload(nearLimit);
  assert.ok(
    Buffer.byteLength(nearLimitDownload, "utf8") <= BROWSER_V3_SCAN_RESPONSE_MAX_BYTES,
    "near-limit download must fit within browser reopen ceiling"
  );
  const openedNearLimit = await openUploadedReport(makeMemFile(nearLimitDownload));
  assert.equal(openedNearLimit.kind, "v3");
  assert.equal(openedNearLimit.report.reportId, nearLimit.reportId);

  // 3. Exact-limit 32 MiB (33,554,432-byte) valid v3 report:
  //    (a) accepted in POST /api/v3/scan response envelope via submitV3RuntimeScan,
  //    (b) serialized by serializeV3ReportForDownload at exact 33,554,432 bytes (no newline overflow),
  //    (c) written by CLI `sbl scan --save-report` at exact 33,554,432 bytes,
  //    (d) reopened cleanly through the real ReportUploadButton `<input type="file">` picker.
  // The archive case above contains older consent arms. A fresh receipt must
  // match today's single visit, even exactly at the byte ceiling.
  const exactReport = toPublicScanReportV3({
    ...structuredClone(nearLimit), comparisonArms: [], comparisons: [], scannedAt: new Date().toISOString(),
    provenance: { ...nearLimit.provenance, acquisition: "live-api" }
  });
  const currentCompactBytes = Buffer.byteLength(JSON.stringify(exactReport), "utf8");
  assert.ok(currentCompactBytes < BROWSER_V3_SCAN_RESPONSE_MAX_BYTES, "seed exact-limit report must start under 32 MiB");
  const paddingNeeded = BROWSER_V3_SCAN_RESPONSE_MAX_BYTES - currentCompactBytes;
  assert.ok(paddingNeeded > 0);
  // Extend a script URL by an exact ASCII byte count so JSON.stringify(exactReport) === 33,554,432 bytes.
  exactReport.leadArm.network[1].url += `&pad=${"a".repeat(paddingNeeded - 5)}`;
  const exactCompact = JSON.stringify(exactReport);
  assert.equal(
    Buffer.byteLength(exactCompact, "utf8"),
    BROWSER_V3_SCAN_RESPONSE_MAX_BYTES,
    "exact-limit fixture must serialize to exact 32 MiB (33,554,432 bytes)"
  );
  assert.deepEqual(validateReportEvidenceV3(exactReport), []);

  // (a) Live API response envelope ({ ok, backend, reportId, sharePath, apiPath, pdfPath, report })
  const liveEnvelope = JSON.stringify(fixtureReceiptV3(exactReport, "0".repeat(32)));
  const liveEnvelopeBytes = Buffer.byteLength(liveEnvelope, "utf8");
  assert.ok(
    liveEnvelopeBytes > BROWSER_V3_SCAN_RESPONSE_MAX_BYTES && liveEnvelopeBytes <= BROWSER_V3_LIVE_SCAN_ENVELOPE_MAX_BYTES,
    `live API envelope (${liveEnvelopeBytes} B) must exceed 32 MiB raw report size while staying within envelope headroom`
  );
  const liveScanRes = await submitV3RuntimeScan({
    targetUrl: "https://large-import.example/",
    form: {
      activeInputProbe: true,
      device: "desktop",
      region: "auto",
      gpcEnabled: false,
      compareGpc: false,
      compareShields: false,
      shieldsStrength: "standard",
      compareConsent: false,
      accessKey: ""
    },
    gpcComparisonEnabled: false,
    shieldsComparisonEnabled: false,
    consentComparisonEnabled: false,
    scannerRequiresAccessKey: false,
    turnstileRequired: false,
    turnstileToken: "",
    resolveApiUrl: (p) => `https://scan.example${p}`,
    fetcher: async (_, init) =>
      new Response(liveEnvelope.replace('"requestId":"' + "0".repeat(32), '"requestId":"' + JSON.parse(String(init.body)).requestId), {
        status: 200,
        headers: { "content-type": "application/json; charset=utf-8" }
      })
  });
  assert.equal(liveScanRes.reportId, exactReport.reportId);
  assert.equal(liveScanRes.report.reportId, exactReport.reportId);

  // (b) Browser JSON download hits exact 33,554,432 bytes without trailing newline overflow.
  const exactDownload = serializeV3ReportForDownload(exactReport);
  assert.equal(Buffer.byteLength(exactDownload, "utf8"), BROWSER_V3_SCAN_RESPONSE_MAX_BYTES);

  // (c) CLI `sbl scan --save-report` writes exact 33,554,432 bytes (and stays <= 32 MiB on near-limit reports).
  const cliDir = await mkdtemp(path.join(tmpdir(), "sbl-v3-f22-cli-"));
  try {
    const cliSavedPath = path.join(cliDir, "exact-limit.v3.json");
    const cliCode = await runSblCli(
      ["scan", "https://large-import.example/", "--format", "markdown", "--save-report", cliSavedPath],
      {
        scanImpl: async () => exactReport,
        closeBrowserImpl: async () => {},
        stdout: () => {},
        stderr: () => {}
      }
    );
    assert.equal(cliCode, 0);
    const cliBytes = await readFile(cliSavedPath);
    assert.equal(cliBytes.byteLength, BROWSER_V3_SCAN_RESPONSE_MAX_BYTES);

    // (d) Reopen the exact-limit 32 MiB file through the real ReportUploadButton `<input type="file">` picker!
    const uploadMod = loadTsxModule<{
      ReportUploadButton: (props: {
        onUploadReport: (file: File | null) => Promise<void>;
        onError?: (message: string) => void;
        children: unknown;
      }) => { props: Record<string, unknown> };
      FileUploadButton: (props: Record<string, unknown>) => { props: { children: unknown[] } };
    }>("app/_components/file-upload-button.tsx");

    type OpenedReportResult = { kind: "v3"; report: ScanReportV3 } | { kind: "other"; payload: unknown } | null;
    const triggerRealPicker = async (
      file: File
    ): Promise<{ opened: OpenedReportResult; errorMessage: string | null; inputValueAfter: string }> => {
      let opened: OpenedReportResult = null;
      let errorMessage: string | null = null;
      let doneResolve!: () => void;
      const done = new Promise<void>((resolve) => {
        doneResolve = resolve;
      });
      const reportBtnEl = uploadMod.ReportUploadButton({
        onUploadReport: async (picked) => {
          assert.ok(picked, "picker must pass selected File to onUploadReport");
          opened = await openUploadedReport(picked);
          doneResolve();
        },
        onError: (msg) => {
          errorMessage = msg;
          doneResolve();
        },
        children: "Open report JSON"
      });
      const fileBtnEl = uploadMod.FileUploadButton(reportBtnEl.props);
      const children = Array.isArray(fileBtnEl.props.children) ? fileBtnEl.props.children : [fileBtnEl.props.children];
      const inputEl = children.find(
        (child): child is { type: string; props: { type?: string; onChange?: (ev: unknown) => void } } =>
          Boolean(child && typeof child === "object" && (child as { type?: unknown }).type === "input")
      );
      assert.ok(inputEl && typeof inputEl.props.onChange === "function", "ReportUploadButton must render <input type='file'> with onChange");
      const fakeInput = { files: [file], value: `C:\\fakepath\\${file.name}` };
      inputEl.props.onChange({ currentTarget: fakeInput });
      await done;
      // Flush the `.finally(() => { input.value = ""; })` microtask chain cleanly without timers.
      for (let i = 0; i < 4; i += 1) {
        await Promise.resolve();
      }
      return { opened, errorMessage, inputValueAfter: fakeInput.value };
    };

    const exactFile = new File([cliBytes], "exact-limit.v3.json", { type: "application/json" });
    assert.equal(exactFile.size, BROWSER_V3_SCAN_RESPONSE_MAX_BYTES);
    const pickerOk = await triggerRealPicker(exactFile);
    assert.equal(pickerOk.errorMessage, null, `exact-limit 32 MiB picker failed: ${pickerOk.errorMessage}`);
    assert.equal(pickerOk.inputValueAfter, "", "picker must reset input.value after selection");
    assert.equal(pickerOk.opened?.kind, "v3");
    assert.equal(pickerOk.opened?.kind === "v3" ? pickerOk.opened.report.reportId : "", exactReport.reportId);

    // (e) Open -> download -> reopen round-trip on an exact 33,554,432-byte v3 file whose
    //     unavailable typing delta is `null` and whose highlights array starts empty so
    //     `toPublicScanReportV3` expands it past 32 MiB: downloading must export projected
    //     bytes (with `keystrokeLeaksDelta === null`, NOT `0`) at <= 32 MiB and reopen cleanly!
    const exactNoHighlights = structuredClone(nearLimit);
    exactNoHighlights.highlights = [];
    const compArmNull = makeGpcArm(exactNoHighlights.leadArm);
    exactNoHighlights.leadArm.probes.keystrokes = { status: "unavailable", reason: "not-tested" };
    compArmNull.probes.keystrokes = { status: "unavailable", reason: "not-tested" };
    exactNoHighlights.comparisonArms = [compArmNull];
    exactNoHighlights.comparisons = [
      {
        baselineArmId: exactNoHighlights.leadArm.armId,
        variantArmId: "gpc-on",
        axis: "gpc",
        requestsDelta: 0,
        thirdPartyRequestsDelta: 0,
        thirdPartyDomainsDelta: 0,
        cookiesDelta: 0,
        beaconsDelta: 0,
        fingerprintKindsDelta: 0,
        keystrokeLeaksDelta: null,
        entitiesRemoved: [],
        entitiesAdded: [],
        shieldsBlockedCount: 0
      }
    ];
    const noHlBytes = Buffer.byteLength(JSON.stringify(exactNoHighlights), "utf8");
    const noHlPad = BROWSER_V3_SCAN_RESPONSE_MAX_BYTES - noHlBytes;
    assert.ok(noHlPad > 16);
    exactNoHighlights.leadArm.network[1].url += `&hlp=${"b".repeat(noHlPad - 5)}`;
    const exactNoHlJson = JSON.stringify(exactNoHighlights);
    assert.equal(Buffer.byteLength(exactNoHlJson, "utf8"), BROWSER_V3_SCAN_RESPONSE_MAX_BYTES);
    assert.deepEqual(validateReportEvidenceV3(exactNoHighlights), []);

    // Open through real picker (runs toPublicScanReportV3 which regenerates highlights -> >32 MiB in memory).
    const openedRoundtrip1 = await triggerRealPicker(
      new File([exactNoHlJson], "exact-no-highlights.v3.json", { type: "application/json" })
    );
    assert.equal(openedRoundtrip1.errorMessage, null);
    assert.equal(openedRoundtrip1.opened?.kind, "v3");
    const projectedAfterOpen = openedRoundtrip1.opened!.kind === "v3" ? openedRoundtrip1.opened!.report : null;
    assert.ok(projectedAfterOpen);
    assert.equal(projectedAfterOpen.comparisons[0].keystrokeLeaksDelta, null);
    assert.ok(projectedAfterOpen.highlights.length > 0, "projection must regenerate highlights on open");
    assert.ok(
      Buffer.byteLength(JSON.stringify(projectedAfterOpen), "utf8") > BROWSER_V3_SCAN_RESPONSE_MAX_BYTES,
      "regenerated highlights must push projected JSON past 32 MiB to exercise download ceiling protection"
    );

    // Download via planV3ReportDownload -> projected export stays <= 32 MiB, schema-valid,
    // and preserves `keystrokeLeaksDelta: null` inside the downloaded bytes BEFORE reopening.
    const exactNoHlFile = new File([exactNoHlJson], "exact-no-highlights.v3.json", { type: "application/json" });
    const projectedDownloadPlan = planV3ReportDownload(projectedAfterOpen, {
      maxBytes: BROWSER_V3_SCAN_RESPONSE_MAX_BYTES,
      originalFile: exactNoHlFile
    });
    assert.equal(projectedDownloadPlan.kind, "projected");
    assert.equal(projectedDownloadPlan.fitsReopenLimit, true);
    assert.equal(projectedDownloadPlan.omittedDerivedHighlights, true);
    const exportedJson = projectedDownloadPlan.content;
    const exportedBytes = Buffer.byteLength(exportedJson, "utf8");
    assert.ok(
      exportedBytes <= BROWSER_V3_SCAN_RESPONSE_MAX_BYTES,
      `open -> download must stay <= 32 MiB (got ${exportedBytes} bytes)`
    );
    const parsedProjectedDownload = JSON.parse(exportedJson) as ScanReportV3;
    assert.deepEqual(validateReportEvidenceV3(parsedProjectedDownload), []);
    assert.equal(
      parsedProjectedDownload.comparisons[0].keystrokeLeaksDelta,
      null,
      "downloaded projected JSON bytes must preserve unavailable typing delta as null before reopening"
    );

    // Reopen the downloaded file through the real picker -> succeeds with regenerated highlights!
    const reopenedRoundtrip2 = await triggerRealPicker(
      new File([exportedJson], "reexported.v3.json", { type: "application/json" })
    );
    assert.equal(reopenedRoundtrip2.errorMessage, null, `reopen after download failed: ${reopenedRoundtrip2.errorMessage}`);
    assert.equal(reopenedRoundtrip2.opened?.kind, "v3");
    assert.equal(reopenedRoundtrip2.opened?.kind === "v3" ? reopenedRoundtrip2.opened.report.reportId : "", exactNoHighlights.reportId);
    assert.ok(
      reopenedRoundtrip2.opened?.kind === "v3" && reopenedRoundtrip2.opened.report.highlights.length > 0,
      "reopened report must regenerate highlights cleanly"
    );

    // (f) Historical exact 33,554,432-byte file containing a UTF-8 BOM + multibyte UTF-8 text
    //     and stored `keystrokeLeaksDelta: 0` across two comparisons (+6 B on 0 -> null projection,
    //     exceeding the 3 B BOM so even highlight-stripped projected JSON exceeds 32 MiB):
    //     - `serializeV3ReportForDownload` must NEVER silently revert `null` back to `0`.
    //     - `planV3ReportDownload` uses the File's true byte size (not JS string `.length`),
    //       marks `kind: "original-fallback"`, and serves the exact selected `File` untouched
    //       so the UTF-8 BOM, multibyte bytes, and SHA-256 hash are preserved byte-for-byte.
    const exactWithDeltaExpansion = structuredClone(nearLimit);
    exactWithDeltaExpansion.highlights = [];
    const compArm1 = makeGpcArm(exactWithDeltaExpansion.leadArm);
    const compArm2 = structuredClone(exactWithDeltaExpansion.leadArm);
    compArm2.armId = "shields-standard";
    compArm2.conditions.shieldsMode = "standard";
    for (const arm of [exactWithDeltaExpansion.leadArm, compArm1, compArm2]) {
      arm.probes.keystrokes = { status: "unavailable", reason: "not-tested" };
    }
    exactWithDeltaExpansion.comparisonArms = [compArm1, compArm2];
    exactWithDeltaExpansion.comparisons = [
      {
        baselineArmId: exactWithDeltaExpansion.leadArm.armId,
        variantArmId: "gpc-on",
        axis: "gpc",
        requestsDelta: 0,
        thirdPartyRequestsDelta: 0,
        thirdPartyDomainsDelta: 0,
        cookiesDelta: 0,
        beaconsDelta: 0,
        fingerprintKindsDelta: 0,
        keystrokeLeaksDelta: 0,
        entitiesRemoved: [],
        entitiesAdded: [],
        shieldsBlockedCount: 0
      },
      {
        baselineArmId: exactWithDeltaExpansion.leadArm.armId,
        variantArmId: "shields-standard",
        axis: "shields-standard",
        requestsDelta: 0,
        thirdPartyRequestsDelta: 0,
        thirdPartyDomainsDelta: 0,
        cookiesDelta: 0,
        beaconsDelta: 0,
        fingerprintKindsDelta: 0,
        keystrokeLeaksDelta: 0,
        entitiesRemoved: [],
        entitiesAdded: [],
        shieldsBlockedCount: 0
      }
    ];
    assert.ok(validateReportEvidenceV3(exactWithDeltaExpansion).some(issue => issue.includes("keystrokeLeaksDelta")),
      "current reports must not claim zero change without a typing measurement");
    exactWithDeltaExpansion.provenance.scannerVersion = "sbl-v3.1.0";
    // Hold all other historical projections constant so the byte difference
    // measures just the two retired deltas.
    const historical = toPublicScanReportV3(exactWithDeltaExpansion);
    exactWithDeltaExpansion.leadArm = historical.leadArm;
    exactWithDeltaExpansion.comparisonArms = historical.comparisonArms;
    assert.deepEqual(validateReportEvidenceV3(exactWithDeltaExpansion), []);
    const utf8Bom = Buffer.from([0xef, 0xbb, 0xbf]);
    const deltaBaseBytes = Buffer.byteLength(JSON.stringify(exactWithDeltaExpansion), "utf8");
    const deltaPadBytes = BROWSER_V3_SCAN_RESPONSE_MAX_BYTES - utf8Bom.byteLength - deltaBaseBytes;
    assert.ok(deltaPadBytes > 16);
    const multibyteRem = deltaPadBytes - 4; // "&dp=" is 4 ASCII bytes
    const multibytePad = `${"あ".repeat(Math.floor(multibyteRem / 3))}${"c".repeat(multibyteRem % 3)}`;
    exactWithDeltaExpansion.leadArm.network[1].url += `&dp=${multibytePad}`;
    const exactOriginalJsonNoBom = JSON.stringify(exactWithDeltaExpansion);
    const exactOriginalBuf = Buffer.concat([utf8Bom, Buffer.from(exactOriginalJsonNoBom, "utf8")]);
    assert.equal(exactOriginalBuf.byteLength, BROWSER_V3_SCAN_RESPONSE_MAX_BYTES);
    assert.ok(
      exactOriginalJsonNoBom.length < BROWSER_V3_SCAN_RESPONSE_MAX_BYTES - 512 * 1024,
      "multibyte UTF-8 text must keep JS string .length far below the 32 MiB byte threshold"
    );
    const exactOriginalFile = new File([exactOriginalBuf], "exact-bom-multibyte.v3.json", {
      type: "application/json"
    });
    assert.equal(exactOriginalFile.size, BROWSER_V3_SCAN_RESPONSE_MAX_BYTES);
    const projectedDelta = toPublicScanReportV3(exactWithDeltaExpansion);
    assert.equal(projectedDelta.comparisons[0].keystrokeLeaksDelta, null);
    assert.equal(projectedDelta.comparisons[1].keystrokeLeaksDelta, null);
    assert.ok(
      Buffer.byteLength(JSON.stringify({ ...projectedDelta, highlights: [] }), "utf8") >
        BROWSER_V3_SCAN_RESPONSE_MAX_BYTES,
      "even without highlights and without BOM, projected report must exceed 32 MiB to exercise explicit original-file fallback"
    );
    const projectedOnlySerialized = JSON.parse(
      serializeV3ReportForDownload(projectedDelta, BROWSER_V3_SCAN_RESPONSE_MAX_BYTES)
    ) as ScanReportV3;
    assert.equal(
      projectedOnlySerialized.comparisons[0].keystrokeLeaksDelta,
      null,
      "serializeV3ReportForDownload must never silently revert projected null delta back to 0"
    );
    const fallbackPlan = planV3ReportDownload(projectedDelta, {
      maxBytes: BROWSER_V3_SCAN_RESPONSE_MAX_BYTES,
      originalFile: exactOriginalFile
    });
    assert.equal(fallbackPlan.kind, "original-fallback");
    assert.equal(fallbackPlan.reason, "projected-exceeds-reopen-limit");
    assert.equal(fallbackPlan.byteLength, BROWSER_V3_SCAN_RESPONSE_MAX_BYTES);
    assert.equal(fallbackPlan.file, exactOriginalFile, "original-file fallback must serve the exact selected File object");
    const fallbackBytes = Buffer.from(await fallbackPlan.file.arrayBuffer());
    assert.equal(fallbackBytes.byteLength, BROWSER_V3_SCAN_RESPONSE_MAX_BYTES);
    assert.deepEqual(fallbackBytes.subarray(0, 3), utf8Bom, "original-file fallback must preserve the UTF-8 BOM");
    assert.equal(
      createHash("sha256").update(fallbackBytes).digest("hex"),
      createHash("sha256").update(exactOriginalBuf).digest("hex"),
      "original-file fallback must match selected File SHA-256 identically"
    );
    const reopenedDelta = await triggerRealPicker(
      new File([fallbackBytes], "reexported-original.v3.json", { type: "application/json" })
    );
    assert.equal(reopenedDelta.errorMessage, null, `reopen after original fallback download failed: ${reopenedDelta.errorMessage}`);
    assert.equal(reopenedDelta.opened?.kind, "v3");
    assert.equal(reopenedDelta.opened?.kind === "v3" ? reopenedDelta.opened.report.comparisons[0].keystrokeLeaksDelta : 0, null);

    // 1 byte over 32 MiB must be rejected cleanly by the real ReportUploadButton picker before onUploadReport runs.
    const overFile = new File([cliBytes, " "], "over-limit.v3.json", { type: "application/json" });
    assert.equal(overFile.size, BROWSER_V3_SCAN_RESPONSE_MAX_BYTES + 1);
    const pickerOver = await triggerRealPicker(overFile);
    assert.equal(pickerOver.opened, null);
    assert.match(pickerOver.errorMessage ?? "", /too large|limit|32/i);
    assert.equal(pickerOver.inputValueAfter, "");
  } finally {
    await rm(cliDir, { recursive: true, force: true });
  }

  // 4. Non-v3 JSON > 8 MiB is still rejected at BROWSER_PUBLIC_REPORT_JSON_MAX_BYTES.
  const oversizedV2 = JSON.stringify({ schemaVersion: 2, padding: "x".repeat(BROWSER_PUBLIC_REPORT_JSON_MAX_BYTES + 1024) });
  await assert.rejects(() => openUploadedReport(makeMemFile(oversizedV2)), ClientFileTooLargeError);
});

// F23 now drives both actual search components in v3-corpus-explorer-state.test.ts.

test("F24: action.yml removes stale SARIF on operational failure, preserves fresh SARIF on exits 2/3, blocks unexpected exits after partial writes, and blocks path collisions", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-v3-f24-action-"));
  const fakeActionDir = path.join(dir, "action");
  const workDir = path.join(dir, "work");
  await mkdir(path.join(fakeActionDir, "bin"), { recursive: true });
  await mkdir(workDir, { recursive: true });

  // Extract the exact bash script of the `id: scan` step from action.yml.
  const actionYml = await readFile(path.join(process.cwd(), "action.yml"), "utf8");
  assert.match(actionYml, /^  scope:\n(?:    .*\n)*    default: "lead"$/m);
  assert.ok(actionYml.includes("SBL_SCOPE: ${{ inputs.scope }}"));
  const runIdx = actionYml.indexOf("      run: |\n", actionYml.indexOf("id: scan"));
  assert.ok(runIdx > 0, "expected run script in action.yml scan step");
  const scanScript = actionYml
    .slice(runIdx + "      run: |\n".length)
    .split("\n")
    .map((line) => (line.startsWith("        ") ? line.slice(8) : line))
    .join("\n");

  // Fake sbl.mjs driven by FAKE_SBL_MODE env var:
  //   pass (0), policy (2), insufficient (3), error (1), crash-137 (writes report only then exits 137), crash-4 (writes report only then exits 4)
  await writeFile(
    path.join(fakeActionDir, "bin", "sbl.mjs"),
    `
import fs from "node:fs";
const args = process.argv.slice(2);
const cmd = args[0];
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
};
if (process.env.FAKE_SBL_MODE === "mapped") {
  const start = args.indexOf("--map-pages");
  if (start < 0 || args[start + 1] !== "https://live.example/cart" || args[start + 2] !== "https://example.com") process.exit(1);
  if (cmd === "scan" && !args.includes("--no-typing")) process.exit(1);
}
if (cmd === "scan") {
  const mode = process.env.FAKE_SBL_MODE || "pass";
  if (mode === "error") {
    console.error("Invalid --device value: bogus");
    process.exit(1);
  }
  const sarifOut = flag("--output");
  const reportOut = flag("--save-report");
  if (mode === "crash-137" || mode === "crash-4") {
    if (reportOut) fs.writeFileSync(reportOut, JSON.stringify({ partial: true }) + "\\n");
    process.exit(mode === "crash-137" ? 137 : 4);
  }
  if (sarifOut) fs.writeFileSync(sarifOut, JSON.stringify({ run: mode }) + "\\n");
  if (reportOut) fs.writeFileSync(reportOut, JSON.stringify({ report: mode, scope: flag("--scope"), build: process.env.SITE_BEHAVIOR_LAB_BUILD_COMMIT }) + "\\n");
  process.exit(mode === "policy" ? 2 : mode === "insufficient" ? 3 : 0);
}
if (cmd === "diff" && process.env.FAKE_SBL_MODE === "diff-failed") process.exit(1);
if (cmd === "diff" && flag("--format") === "markdown" && process.env.FAKE_SBL_MODE === "mapped") {
  console.log("Declared environment comparison.");
  process.exit(0);
}
if (cmd === "diff" || cmd === "summary") {
  console.log(cmd === "diff" ? JSON.stringify({ comparability: { status: "comparable" } }) : "summary");
  process.exit(0);
}
process.exit(0);
`,
    "utf8"
  );

  const runActionStep = async (opts: {
    mode: "pass" | "policy" | "insufficient" | "error" | "crash-137" | "crash-4" | "mapped" | "diff-failed";
    typing?: string;
    scope?: "lead" | "all";
    baseline?: string;
    reportOut?: string;
    sarifOut?: string;
    allowLoopback?: string;
    insufficient?: string;
    ref?: string;
  }) => {
    const ghOutput = path.join(dir, `gh-out-${Math.random().toString(16).slice(2)}`);
    const ghSummary = path.join(dir, `gh-sum-${Math.random().toString(16).slice(2)}`);
    await writeFile(ghOutput, "", "utf8");
    await writeFile(ghSummary, "", "utf8");
    const res = spawnSyncBounded("bash", ["-c", scanScript], {
      cwd: workDir,
      encoding: "utf8",
      env: {
        ...process.env,
        FAKE_SBL_MODE: opts.mode,
        SBL_TYPING: opts.typing ?? "true",
        SBL_MAPPED_BASELINE_PAGE: opts.mode === "mapped" ? "https://live.example/cart" : "",
        SBL_ACTION_PATH: fakeActionDir,
        SBL_ACTION_REF: opts.ref ?? "v1",
        SITE_BEHAVIOR_LAB_BUILD_COMMIT: "c".repeat(40),
        SBL_URL: "https://example.com",
        SBL_DEVICE: "desktop",
        SBL_REGION: "auto",
        SBL_COMPARE: "gpc",
        SBL_SCOPE: opts.scope,
        SBL_BASELINE: opts.baseline ?? "",
        SBL_FAIL_ON: "keystrokes,cname",
        SBL_FAIL_ON_INSUFFICIENT: opts.insufficient ?? "true",
        SBL_REPORT_OUT: opts.reportOut ?? "sbl-report.v3.json",
        SBL_SARIF_OUT: opts.sarifOut ?? "sbl-results.sarif",
        SBL_ALLOW_LOOPBACK: opts.allowLoopback ?? "false",
        GITHUB_OUTPUT: ghOutput,
        GITHUB_STEP_SUMMARY: ghSummary
      }
    });
    const outputs = Object.fromEntries(
      (await readFile(ghOutput, "utf8"))
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const idx = line.indexOf("=");
          return [line.slice(0, idx), line.slice(idx + 1)];
        })
    );
    const summary = await readFile(ghSummary, "utf8");
    return { status: res.status, stdout: res.stdout, stderr: res.stderr, outputs, summary };
  };

  try {
    const sarifFile = path.join(workDir, "sbl-results.sarif");
    const reportFile = path.join(workDir, "sbl-report.v3.json");

    await writeFile(reportFile, "original");
    for (const bad of [
      { reportOut: "--version" }, { baseline: "-v" }, { sarifOut: "-q" },
      { reportOut: "line\nbreak" }, { sarifOut: "name\r.sarif" }, { baseline: "a\nb" },
      { allowLoopback: "yes" }, { insufficient: "no" }, { reportOut: "" }, { reportOut: "." }, { sarifOut: "." }
    ]) {
      const rejected = await runActionStep({ mode: "pass", ...bad });
      assert.equal(rejected.status, 1, JSON.stringify(bad));
      assert.deepEqual(rejected.outputs, { outcome: "error", baseline_comparability: "none", report_path: "", sarif_path: "" });
      assert.equal(await readFile(reportFile, "utf8"), "original");
    }
    const spaced = await runActionStep({ mode: "pass", ref: "b".repeat(40), reportOut: "my report.json", sarifOut: "run = 1.sarif" });
    assert.equal(spaced.status, 0);
    assert.match(spaced.summary, /Gate outcome.*pass/);
    assert.doesNotMatch(spaced.summary, /Baseline comparability|affected checks/);
    assert.equal(JSON.parse(await readFile(path.join(workDir, "my report.json"), "utf8")).build, "b".repeat(40));
    assert.equal(spaced.outputs.report_path, "my report.json");
    assert.equal(spaced.outputs.sarif_path, "run = 1.sarif");

    const mapped = await runActionStep({ mode: "mapped", baseline: "before.json", typing: "false" });
    assert.equal(mapped.status, 0, mapped.stderr);
    assert.equal(mapped.outputs.baseline_comparability, "comparable");
    assert.match(mapped.summary, /Declared environment comparison/);
    const unreadable = await runActionStep({ mode: "diff-failed", baseline: "before.json" });
    assert.equal(unreadable.status, 3);
    assert.equal(unreadable.outputs.baseline_comparability, "insufficient-evidence");
    assert.equal(unreadable.outputs.outcome, "insufficient-evidence");
    const malformed = await runActionStep({ mode: "pass", typing: "no" });
    assert.equal(malformed.status, 1);
    assert.equal(malformed.outputs.outcome, "error");

    // 1. Policy exit 2 preserves fresh SARIF and report outputs.
    const r2 = await runActionStep({ mode: "policy", scope: "all" });
    assert.equal(r2.status, 2);
    assert.equal(r2.outputs.outcome, "policy-violation");
    assert.equal(r2.outputs.sarif_path, "sbl-results.sarif");
    assert.equal(r2.outputs.report_path, "sbl-report.v3.json");
    assert.equal(JSON.parse(await readFile(sarifFile, "utf8")).run, "policy");
    assert.equal(JSON.parse(await readFile(reportFile, "utf8")).scope, "all");
    assert.equal(JSON.parse(await readFile(reportFile, "utf8")).build, undefined);
    assert.match(r2.summary, /Gate outcome.*policy-violation[\s\S]*step log and SARIF/);

    // 2. Insufficient-evidence exit 3 preserves fresh SARIF and report outputs.
    const r3 = await runActionStep({ mode: "insufficient" });
    assert.equal(r3.status, 3);
    assert.equal(r3.outputs.outcome, "insufficient-evidence");
    assert.match(r3.summary, /Gate outcome.*insufficient-evidence[\s\S]*step log and SARIF/);
    assert.equal(r3.outputs.sarif_path, "sbl-results.sarif");
    assert.equal(JSON.parse(await readFile(sarifFile, "utf8")).run, "insufficient");
    assert.equal(JSON.parse(await readFile(reportFile, "utf8")).scope, "lead");

    // 3. Operational failure exit 1 in the SAME workspace removes stale SARIF + report and emits empty output paths.
    const rErr = await runActionStep({ mode: "error" });
    assert.equal(rErr.status, 1);
    assert.equal(rErr.outputs.outcome, "error");
    assert.equal(rErr.outputs.sarif_path, "");
    assert.equal(rErr.outputs.report_path, "");
    assert.equal(rErr.outputs.baseline_comparability, "none");
    assert.equal(rErr.summary, "", "exit 1 must not write step summary");
    assert.equal(existsSync(sarifFile), false, "stale SARIF must be removed on operational failure");
    assert.equal(existsSync(reportFile), false, "stale report JSON must be removed on operational failure");

    // 3b. Unexpected exits (137, 4) after a partial report file is written must delete partial artifacts,
    //     emit empty output paths, outcome=error, baseline_comparability=none, and skip step summary.
    for (const [mode, expectedExit] of [
      ["crash-137", 137],
      ["crash-4", 4]
    ] as const) {
      const rCrash = await runActionStep({ mode });
      assert.equal(rCrash.status, expectedExit);
      assert.equal(rCrash.outputs.outcome, "error");
      assert.equal(rCrash.outputs.report_path, "");
      assert.equal(rCrash.outputs.sarif_path, "");
      assert.equal(rCrash.outputs.baseline_comparability, "none");
      assert.equal(rCrash.summary, "", `unexpected exit ${expectedExit} must not write step summary`);
      assert.equal(existsSync(reportFile), false, `partial report file must be deleted on unexpected exit ${expectedExit}`);
      assert.equal(existsSync(sarifFile), false, `SARIF file must be absent on unexpected exit ${expectedExit}`);
    }

    // 4. Path collision between baseline and sarif-output fails without deleting baseline.
    const baselineFile = path.join(workDir, "baseline.json");
    await writeFile(baselineFile, '{"baseline":true}\n', "utf8");
    const rColl = await runActionStep({ mode: "pass", baseline: "baseline.json", sarifOut: "baseline.json" });
    assert.equal(rColl.status, 1);
    assert.equal(rColl.outputs.sarif_path, "");
    assert.equal(existsSync(baselineFile), true, "baseline must never be deleted on path collision");

    // 5. Hosted CI defines the clean Ubuntu 24.04 smoke job executing `uses: ./`.
    const ciWorkflow = await readFile(path.join(process.cwd(), ".github/workflows/ci.yml"), "utf8");
    assertPageMatchV3(ciWorkflow, /action-smoke:\s*\n\s*name:\s*Composite Action Ubuntu Smoke/);
    assertPageMatchV3(ciWorkflow, /uses:\s*\.\/\s*\n\s*with:/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("changing the typing counting rule cannot create an improvement or regression", () => {
  const options = { domain: "typing.example", thirdPartyDomains: 2, darkPatternScore: 0 };
  const older = makeFixtureReport({ ...options, reportId: "20261210-e1000000000000000000000000000001", keystrokeLeaks: 2 });
  const current = makeFixtureReport({ ...options, reportId: "20261210-e1000000000000000000000000000002", keystrokeLeaks: 1 });
  current.scannedAt = "2026-12-10T13:00:00.000Z";
  older.leadArm.keystrokes.leaks[1].encoding = "plain-email";
  current.leadArm.keystrokes.countingUnit = "request-or-frame";
  current.leadArm.keystrokes.leaks[0].encoding = "plain-email";
  const diff = diffScanReportsV3(older, current);
  assert.equal(diff.comparability.families.keystrokes.status, "insufficient-evidence");
  assert.ok(!diff.improvements.some(text => text.includes("typing test")));
  assert.ok(!diffScanReportsV3(current, older).regressions.some(r => r.kind === "new-keystroke-leak"));
  assert.equal(evaluateFailOnRulesV3(current, diff, ["keystrokes"])[0]?.kind, "policy-violation");

  const clean = makeFixtureReport({ ...options, reportId: "20261210-e1000000000000000000000000000003", keystrokeLeaks: 0 });
  assert.ok(diffScanReportsV3(clean, current).regressions.some(r => r.kind === "new-keystroke-leak"));
  older.leadArm.keystrokes.countingUnit = "request-or-frame";
  assert.ok(diffScanReportsV3(older, current).improvements.some(text => text.includes("typing test")));
});

test("documented V1 typing diff rule compares leak counts while --fail-on keystrokes catches any recipient", () => {
  const baseline = makeFixtureReport({
    reportId: "20261210-f24a0000000000000000000000000001",
    domain: "typing-swap.example",
    thirdPartyDomains: 2,
    darkPatternScore: 0,
    keystrokeLeaks: 1
  });
  const current = makeFixtureReport({
    reportId: "20261210-f24b0000000000000000000000000002",
    domain: "typing-swap.example",
    thirdPartyDomains: 2,
    darkPatternScore: 0,
    keystrokeLeaks: 1
  });
  current.scannedAt = "2026-12-10T13:00:00.000Z";
  baseline.leadArm.keystrokes.leaks[0].domain = "evil-a.example";
  current.leadArm.keystrokes.leaks[0].domain = "evil-b.example";

  // Count-only V1 diff rule: 1 -> 1 produces 0 count regression.
  const diff = diffScanReportsV3(baseline, current);
  assert.equal(diff.metrics.keystrokeLeaksDelta, 0);
  assert.equal(diff.regressions.some((r) => r.kind === "new-keystroke-leak"), false);

  // Pairing --fail-on keystrokes catches the transmission directly.
  const violations = evaluateFailOnRulesV3(current, diff, ["keystrokes"]);
  assert.equal(violations.length, 1);
  assert.equal(violations[0].rule, "keystrokes");
});

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { link, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  evaluateFailOnRulesV3,
  formatDiffMarkdownV3,
  formatReportMarkdownV3,
  verifyReportV3Json
} from "./v3/cli/formatters";
import { runSblCli } from "./v3/cli/index";
import { diffToSarifV3, reportToSarifV3 } from "./v3/cli/sarif";
import { redactScanReportV3 } from "./v3/redaction";
import {
  getV3RuntimeContext,
  loadServableReportV3,
  resetV3RuntimeContextForTests
} from "./v3/runtime/store-context";
import { diffScanReportsV3 } from "./v3/runtime/watch-diff";
import { SCANNER_V3_VERSION, type ScanSiteV3Deps } from "./v3/scanner";
import { buildArmContextOptionsV3 } from "./v3/scanner/run-arm";
import type { ScanReportV3 } from "./v3/schema";
import { assertPageMatchV3, assertPageNoMatchV3 } from "./v3-test-render";

function makeFixtureReport(opts: {
  reportId: string;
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
    scannedAt: "2026-11-25T15:00:00.000Z",
    targetUrl: `https://${opts.domain}/`,
    finalUrl: `https://${opts.domain}/`,
    canonicalDomain: opts.domain,
    provenance: {
      schemaVersion: 3,
      scannerVersion: SCANNER_V3_VERSION,
      buildCommit: "test-sha",
      engineVersions: {
        chromium: "159.0.0.0",
        playwright: "1.65.1",
        adblockRust: "0.12.5",
        filterListsDigest: "abc",
        entityCatalogDigest: "def"
      },
      egressRegion: "us-east",
      locale: "en-US",
      timezone: "America/New_York",
      acquisition: "cli"
    },
    leadArm: {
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
      phases: [{ name: "passive-load", startedAtMs: 0, endedAtMs: 1200, status: "completed" }],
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
      network: [],
      websockets: [],
      serviceWorkers: [],
      cookies: [],
      storage: [],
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
        targetDomain: "criteo.com",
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
      },
      summary: {
        totalRequests: 20,
        thirdPartyRequests: 10,
        thirdPartyDomains: opts.thirdPartyDomains,
        trackingRequests: 8,
        shieldsMatchedRequests: 8,
        shieldsBlockedStandard: 7,
        shieldsBlockedAggressive: 8,
        distinctEntities: topEntities.length,
        distinctParentOrgs: topEntities.length,
        cookiesTotal: 4,
        thirdPartyCookies: 1,
        longLivedCookies: 2,
        partitionedCookies: 0,
        storageKeysTotal: 2,
        websocketsTotal: 0,
        serviceWorkersTotal: 0,
        beaconPlatforms: 1,
        serverSideTaggingEndpoints: sgtm ? 1 : 0,
        cnameCloaksCount: cn,
        fingerprintKindsCount: fp ? 1 : 0,
        keystrokeLeaksCount: ks,
        topEntities
      }
    },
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

  const diff = diffScanReportsV3(base, risky);
  const sarif = reportToSarifV3(risky, diff);
  assert.equal(sarif.version, "2.1.0");
  assert.equal(sarif.runs.length, 1);
  assert.equal(sarif.runs[0].tool.driver.name, "Site Behavior Lab");

  const ruleIds = new Set(sarif.runs[0].results.map((r) => r.ruleId));
  assert.ok(ruleIds.has("SBL-KEYSTROKE-EXFIL"));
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

test("evaluateFailOnRulesV3 enforces every CI privacy gate cleanly", () => {
  const clean = makeFixtureReport({
    reportId: "20261120-11111111111111111111111111111111",
    domain: "clean.example",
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
    domain: "risky.example",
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
    const diffCode = await runSblCli(["diff", baselinePath, stagingPath, "--fail-on-regression"], {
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
    const md = formatReportMarkdownV3(staging, diffScanReportsV3(baseline, staging));
    assertPageMatchV3(md, /Site Behavior Lab v3/);
    assertPageMatchV3(formatDiffMarkdownV3(diffScanReportsV3(baseline, staging)), /Entities added.*Criteo/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("action.yml defines the reusable composite GitHub Action backed by bin/sbl.mjs", async () => {
  const root = process.cwd();
  const actionYml = await readFile(path.join(root, "action.yml"), "utf8");
  assertPageMatchV3(actionYml, /using:\s*"composite"/);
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
      domain: "staging.shop.example",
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
    assertPageMatchV3(stderr, /baseline typed into 0 fields/i);

    // 3. sbl scan --diff --fail-on regressions exits 3 and emits SBL-DIFF-INSUFFICIENT-EVIDENCE in SARIF
    stdout = "";
    stderr = "";
    const scanCode = await runSblCli(
      [
        "scan",
        "https://staging.shop.example/",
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
        "https://staging.shop.example/",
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

test("L12: action.yml names a --fail-on check, not the baseline, when exit 3 comes with no baseline gate", async () => {
  const actionYml = await readFile(path.join(process.cwd(), "action.yml"), "utf8");
  // Run the step's own outcome block in bash for each case, so the test reads what the action prints.
  const from = actionYml.indexOf('        OUTCOME="error"\n');
  const to = actionYml.indexOf('\n        if [ "$SCAN_EXIT" -eq 0 ] && [ "$COMPARABILITY" != "none" ]', from);
  assert.ok(from >= 0 && to > from, "action.yml must keep its outcome block");
  const block = actionYml.slice(from, to);
  const CHECK =
    "::error title=Site Behavior Lab check unevaluable::A --fail-on check lacked the evidence to decide; the step log names the check and the reason.";
  const BASELINE = "::error title=Site Behavior Lab baseline comparison unevaluable::Baseline comparability is ";
  const run = (comparability: string, failOnInsufficient: string): string => {
    const out = spawnSync("bash", ["-c", `set -euo pipefail\n${block}\necho "OUTCOME=$OUTCOME"`], {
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
    // A flag in the value's place is a value it cannot write, not a format
    // to skip: diff used to swallow --fail-on-regression here and pass.
    assert.deepEqual(await run(["diff", beforePath, afterPath, "--format", "--fail-on-regression"]), {
      code: 1,
      stdout: "",
      stderr: "Invalid --format value: --fail-on-regression (expected json, markdown, or sarif)\n",
      scanned: false
    });

    // --format with nothing after it is an option the command cannot read, in
    // both commands alike.
    for (const argv of [
      ["scan", "https://shop.example/", "--format"],
      ["diff", beforePath, afterPath, "--format"]
    ]) {
      assert.deepEqual(await run(argv), { code: 1, stdout: "", stderr: "Unknown option: --format\n", scanned: false }, argv.join(" "));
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

    // 5. action.yml prevents baseline collision (including hard links), removes stale report before scanning, and skips summary on exit 1
    const actionYml = await readFile(path.join(process.cwd(), "action.yml"), "utf8");
    assertPageMatchV3(actionYml, /rm -f -- "\$SBL_REPORT_OUT"/);
    assertPageMatchV3(actionYml, /"\$SCAN_EXIT" -ne 1.*-f "\$SBL_REPORT_OUT"/);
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

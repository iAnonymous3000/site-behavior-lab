import assert from "node:assert/strict";
import { test } from "node:test";
import { isDeepStrictEqual } from "node:util";
import { assertCaughtBy, holds, loadVariant } from "./finite-check";
import { makeSyntheticArmV3, makeSyntheticReportV3 } from "./v3-test-fixtures";
import { verifyReportV3Json } from "./v3/cli/formatters";
import type { RequestableComparisonAxisV3 } from "./v3/comparison-limits";
import { serializeV3ReportForDownload, toPublicScanReportV3 } from "./v3/public-report";
import { redactScanReportV3 } from "./v3/redaction";
import { buildComparisonDeltaV3, resolveArmComparisonsV3 } from "./v3/scanner/summary";
import { validateScanReportV3, type ComparisonDeltaV3, type ScanArmV3, type ScanReportV3 } from "./v3/schema";

/**
 * V3C. Bounded slices of comparisons within one report. The oracle reads
 * the input plans directly, never the generated summaries or comparison gates.
 * These visits have one entity per contacted third-party host and no redirects,
 * service workers or CNAMEs. This tests recorded claims, not browser capture.
 */
const visits = {
  quiet:  { own: 1, hosts: [],                        blocked: 0, cookies: 0, platforms: [],              canvas: false, leaks: 0 },
  single: { own: 2, hosts: ["Alpha"],                 blocked: 0, cookies: 2, platforms: ["A"],           canvas: false, leaks: 1 },
  repeat: { own: 1, hosts: ["Beta", "Beta"],          blocked: 2, cookies: 0, platforms: ["B", "B"],      canvas: true,  leaks: 0 },
  mixed:  { own: 1, hosts: ["Gamma", "Beta", "Beta"], blocked: 1, cookies: 1, platforms: ["C", "B", "B"], canvas: true,  leaks: 2 }
};
type Visit = keyof typeof visits;
const names = Object.keys(visits) as Visit[];
const families = [
  ["cookies", "cookiesDelta", "cookiesTotal"],
  ["beacons", "beaconsDelta", "beaconPlatforms"],
  ["fingerprinting", "fingerprintKindsDelta", "fingerprintKindsCount"],
  ["keystrokes", "keystrokeLeaksDelta", "keystrokeLeaksCount"]
] as const;

// Keep the observed treatment aligned with the planned one even when a case
// changes the intervention. A missing signal must not mask the intended fault.
function setGpc(visit: ScanArmV3, enabled: boolean) {
  visit.conditions.gpcEnabled = enabled;
  visit.gpcPageReadback = enabled;
  visit.network[0].requestHeaders = enabled ? { secGpc: "1" } : {};
}

function setChoice(visit: ScanArmV3, accept: boolean) {
  visit.conditions.consentMode = visit.consent.mode = accept ? "accept-all" : "reject-all";
  visit.consent.interaction = { attempted: true, clicked: true, layer: accept ? 1 : 2, clickedAtMs: 1_250 };
  if (!accept) visit.consent.banner.secondLayerRejectDetected = true;
  visit.consent.verification.tcf = {
    present: true, gdprApplies: true, eventStatus: "useractioncomplete", state: accept ? "granted" : "denied"
  };
  visit.consent.verification.consistency = "verified";
}

function arm(name: Visit, variant: boolean): ScanArmV3 {
  const plan = visits[name];
  const template = makeSyntheticArmV3();
  const [own, remote] = template.network;
  assert.ok(remote.entity);
  const network = Array.from({ length: plan.own }, (_, i) => ({ ...own, id: i + 1 }));
  for (const entity of [...plan.hosts, ...Array<string>(plan.blocked).fill("Blocked")]) {
    const domain = entity.toLowerCase() + ".example";
    network.push({
      ...remote, id: network.length + 1, phase: network.length - plan.own < plan.leaks ? "active-input" : "passive-load",
      url: "https://" + domain + "/", domain, registrableDomain: domain,
      entity: { ...remote.entity, entity, matchedDomain: domain },
      shields: { ...remote.shields, blocked: entity === "Blocked" }
    });
  }
  const visit = makeSyntheticArmV3({
    armId: variant ? "signal" : "control",
    conditions: { ...template.conditions, shieldsMode: "standard" },
    network,
    cookies: Array.from({ length: plan.cookies }, (_, i) => ({ ...template.cookies[0], name: "cookie" + i })),
    beacons: plan.platforms.map((platform, i) => ({
      platform, product: platform, format: "test", endpointHost: plan.hosts[i].toLowerCase() + ".example",
      firstPartyEndpoint: false, serverSideTagging: false, phases: [i < plan.leaks ? "active-input" : "passive-load"], events: [], scrollDepths: [],
      consentModeSignals: [], identifierCategories: [], requests: 1, complete: true
    })),
    fingerprinting: [{
      kind: plan.canvas ? "canvas" : "webgpu", count: 1, realms: ["main"], apis: [], scriptDomains: [], evidence: {}
    }],
    keystrokes: {
      ...template.keystrokes,
      leaks: Array.from({ length: plan.leaks }, (_, i) => ({
        domain: plan.hosts[i].toLowerCase() + ".example", registrableDomain: plan.hosts[i].toLowerCase() + ".example",
        thirdParty: true,
        transport: "http-body", encoding: "plain", phase: "active-input"
      }))
    }
  });
  setGpc(visit, variant);
  return visit;
}

function expected(from: Visit, to: Visit): ComparisonDeltaV3 {
  const a = visits[from];
  const b = visits[to];
  const before = new Set<string>(a.hosts);
  const after = new Set<string>(b.hosts);
  return {
    baselineArmId: "control", variantArmId: "signal", axis: "gpc",
    requestsDelta: (b.own + b.hosts.length) - (a.own + a.hosts.length),
    thirdPartyRequestsDelta: b.hosts.length - a.hosts.length,
    thirdPartyDomainsDelta: after.size - before.size,
    cookiesDelta: b.cookies - a.cookies,
    beaconsDelta: new Set(b.platforms).size - new Set(a.platforms).size,
    fingerprintKindsDelta: Number(b.canvas) - Number(a.canvas),
    keystrokeLeaksDelta: b.leaks - a.leaks,
    shieldsBlockedCount: b.blocked,
    entitiesAdded: [...after].filter((name) => !before.has(name)).sort(),
    entitiesRemoved: [...before].filter((name) => !after.has(name)).sort()
  };
}

function pair(from: Visit, to: Visit) {
  return makeSyntheticReportV3({
    leadArm: arm(from, false), comparisonArms: [arm(to, true)], comparisons: [expected(from, to)]
  });
}

function checkProjection(report: ScanReportV3, rows: ComparisonDeltaV3[], input: unknown, project = toPublicScanReportV3) {
  const projected = project(report);
  holds("supported-public-claims", isDeepStrictEqual(projected.comparisons, rows),
    () => ({ input, expected: rows, actual: projected.comparisons }));
  holds("stable-public-claims", isDeepStrictEqual(project(projected).comparisons, rows), () => input);
  return projected;
}

function checkOffline(
  report: ScanReportV3, valid: boolean, input: unknown, verify = verifyReportV3Json,
  issuePrefix = "comparisons["
) {
  const result = verify(JSON.stringify(report));
  holds("offline-comparison-verdict", result.ok === valid &&
    // Some mutations contradict a visit as well as its comparison. Require the specific diagnosis.
    (valid || result.issues.some((issue) => issue.startsWith(issuePrefix))),
    () => ({ input, valid, issues: result.issues }));
}

function arithmetic(build = buildComparisonDeltaV3) {
  let cases = 0;
  for (const from of names) for (const to of names) {
    const report = pair(from, to);
    const actual = build(report.leadArm, report.comparisonArms[0], "gpc", report.canonicalDomain);
    const row = expected(from, to);
    holds("visit-arithmetic", isDeepStrictEqual(actual, row), () => ({ from, to, actual, row }));
    report.comparisons = [actual];
    checkProjection(report, [row], { from, to });
    checkOffline(report, true, { from, to });
    cases++;
  }
  return cases;
}

test("V3C: measured differences and blocked counts match all ordered visit pairs", () => {
  assert.equal(arithmetic(), 16);
});

// Cross every subset of four families on each side, once per loss status
// for the whole pair. Retain the raw numbers to test projection of a stale
// claim independently from the producer's handling of the same loss.
function coverage(build = buildComparisonDeltaV3, project = toPublicScanReportV3) {
  let cases = 0;
  for (const to of ["quiet", "mixed"] as const) {
    for (const status of ["partial", "unavailable", "skipped"] as const) {
      for (let left = 0; left < 16; left++) for (let right = 0; right < 16; right++) {
        const report = pair("quiet", to);
        const row = expected("quiet", to);
        const [variant] = report.comparisonArms;
        families.forEach(([probe, field], index) => {
          const bit = 1 << index;
          if (left & bit) report.leadArm.probes[probe] = { status };
          if (right & bit) variant.probes[probe] = { status };
          if ((left | right) & bit) row[field] = null;
        });
        const actual = build(report.leadArm, variant, "gpc", report.canonicalDomain);
        const input = { to, status, left, right };
        holds("family-eligibility", isDeepStrictEqual(actual, row), () => ({ input, actual, row }));
        checkProjection(report, [row], input, project);
        cases++;
      }
    }
  }
  return cases;
}

test("V3C: either visit losing a family withholds only that delta, including zero", () => {
  assert.equal(coverage(), 1536);
});

// Each mutation starts from a fresh schema-valid pair. A contradictory
// required claim drops its row. Withholding an optional claim is allowed,
// and no reader should recreate a row or field the writer withheld.
function mutations(project = toPublicScanReportV3, verify = verifyReportV3Json) {
  let cases = 0;
  function check(
    name: string,
    change: (report: ScanReportV3, row: ComparisonDeltaV3) => void,
    field?: (typeof families)[number][1],
    valid = false,
    invalidSummary?: string
  ) {
    const report = pair("single", "mixed");
    change(report, report.comparisons[0]);
    // An inflated typing total contradicts its own visit even in a report
    // without comparisons. Still exercise projection on the raw pair below.
    const issues = validateScanReportV3(report);
    if (invalidSummary) {
      assert.equal(issues.length, 1, name);
      assert.ok(issues[0].startsWith(invalidSummary), name);
    } else {
      assert.deepEqual(issues, [], name);
    }
    const before = structuredClone(report);
    const rows = field ? [{ ...expected("single", "mixed"), [field]: null }] : [];
    checkProjection(report, rows, name, project);
    holds("stored-claims-preserved", isDeepStrictEqual(before, report), () => name);
    checkOffline(report, valid, name, verify, invalidSummary);
    cases++;
  }
  check("missing row", (r) => { r.comparisons = []; }, undefined, true);
  check("duplicate row", (r, row) => r.comparisons.push({ ...row }));
  check("duplicate baseline", (r) => r.comparisonArms.push(structuredClone(r.leadArm)));
  check("duplicate variant", (r) => r.comparisonArms.push(structuredClone(r.comparisonArms[0])));
  check("unknown baseline", (_, row) => { row.baselineArmId = "unknown"; });
  check("unknown variant", (_, row) => { row.variantArmId = "unknown"; });
  check("unchanged intervention", (r) => setGpc(r.comparisonArms[0], false));
  for (const side of ["lead", "variant"] as const) {
    const visit = (r: ScanReportV3) => side === "lead" ? r.leadArm : r.comparisonArms[0];
    check(side + " timeout", (r) => { visit(r).loadOutcome = "timeout"; });
    check(side + " network", (r) => { visit(r).probes.network = { status: "partial" }; });
    check(side + " omitted request", (r) => { visit(r).probes.network.omittedCount = 1; });
    check(side + " missing lists", (r) => { visit(r).probes.adblockLists = { status: "unavailable" }; });
    check(side + " cache", (r) => { visit(r).probes.beacons = { status: "partial", reason: "cache-disable-failed" }; });
    check(side + " no click", (r) => {
      setChoice(r.leadArm, true);
      setChoice(r.comparisonArms[0], true);
      visit(r).consent.interaction = { attempted: true, clicked: false, layer: null };
    });
    check(side + " no typing", (r) => { visit(r).keystrokes.fieldsTyped = 0; }, "keystrokeLeaksDelta");
    // Unlike an empty field set, turning typing off on just one visit changes the experiment.
    check(side + " typing off", (r) => { visit(r).conditions.activeInputProbe = false; });
    // Move summary and row together. The two still agree with each other,
    // so only checking against the retained observations can catch this.
    const sign = side === "lead" ? -1 : 1;
    for (const [count, field] of [
      ["totalRequests", "requestsDelta"], ["thirdPartyRequests", "thirdPartyRequestsDelta"],
      ["thirdPartyDomains", "thirdPartyDomainsDelta"]
    ] as const) {
      check(side + " inflated " + count, (r, row) => {
        visit(r).summary[count]++;
        row[field] += sign;
      });
    }
    for (const [probe, field, count] of families) {
      check(side + " " + probe, (r) => { visit(r).probes[probe] = { status: "unavailable" }; }, field);
      check(side + " omitted " + probe, (r) => { visit(r).probes[probe].omittedCount = 1; }, field);
      const invalidSummary = count === "keystrokeLeaksCount"
        ? `${side === "lead" ? "leadArm" : "comparisonArms[0]"}.summary.keystrokeLeaksCount`
        : undefined;
      check(side + " inflated " + count, (r, row) => {
        visit(r).summary[count]++;
        const value = row[field];
        assert.ok(value !== null);
        row[field] = value + sign;
      }, field, false, invalidSummary);
    }
  }
  for (const field of ["requestsDelta", "thirdPartyRequestsDelta", "thirdPartyDomainsDelta", "shieldsBlockedCount"] as const) {
    check(field, (_, row) => { row[field] = 0; });
  }
  for (const field of ["entitiesAdded", "entitiesRemoved"] as const) {
    check(field + " missing", (_, row) => { row[field] = []; });
    check(field + " extra", (_, row) => row[field].push("Invented"));
    check(field + " duplicate", (_, row) => row[field].push(row[field][0]));
  }
  for (const [, field] of families) {
    check(field + " false zero", (_, row) => { row[field] = 0; }, field);
    check(field + " absent", (_, row) => { row[field] = null; }, field, true);
  }
  return cases;
}

test("V3C: public projection and offline verification distinguish missing and contradictory claims", () => {
  assert.equal(mutations(), 71);
});

test("V3C: historical withholding preserves supported measurements", () => {
  for (const [version, fingerprint, typing] of [
    ["sbl-v3.0.0", false, false], ["sbl-v3.1.0", true, false],
    ["sbl-v3.2.0", true, true], ["unknown", false, false]
  ] as const) {
    const report = pair("quiet", "mixed");
    report.provenance.scannerVersion = version;
    const row = expected("quiet", "mixed");
    if (!fingerprint) row.fingerprintKindsDelta = null;
    if (!typing) row.keystrokeLeaksDelta = null;
    checkProjection(report, [row], version);
    checkOffline(report, true, version);
  }
});

// A shared control and two visits, within the public scan limit. Each named
// intervention appears in both positions. Opaque visit IDs and reverse row
// order force readers to associate evidence by ID, independently of the axis.
const plans = {
  gpc: "single", "shields-standard": "repeat", "shields-aggressive": "mixed",
  "consent-accept": "quiet", "consent-reject": "single"
} as const satisfies Record<RequestableComparisonAxisV3, Visit>;
const axes = Object.keys(plans) as RequestableComparisonAxisV3[];

function sharedControl(axis: RequestableComparisonAxisV3) {
  const leadArm = arm("single", false);
  leadArm.conditions.shieldsMode = "off";
  const selected = [axis, axes[(axes.indexOf(axis) + 1) % axes.length]];
  const rows = selected.map((axis, i) => ({
    ...expected("single", plans[axis]), axis, variantArmId: "visit-" + i
  }));
  const comparisonArms = rows.map(({ axis, variantArmId }) => {
    const visit = arm(plans[axis], axis === "gpc");
    visit.armId = variantArmId;
    visit.conditions.policyCheck = false;
    visit.conditions.shieldsMode = axis === "shields-standard" ? "standard" :
      axis === "shields-aggressive" ? "aggressive" : "off";
    visit.probes.adblockLists = { status: "complete" };
    if (axis === "consent-accept" || axis === "consent-reject") {
      setChoice(visit, axis === "consent-accept");
    }
    return visit;
  });
  const report = makeSyntheticReportV3({ leadArm, comparisonArms, comparisons: structuredClone(rows).reverse() });
  return { report, rows };
}

function interventions(resolve = resolveArmComparisonsV3) {
  let cases = 0;
  for (const axis of axes) {
    function check(name: string, change: (visit: ScanArmV3, row: ComparisonDeltaV3) => void, valid = false) {
      const { report, rows: [first, second] } = sharedControl(axis);
      change(report.comparisonArms[0], report.comparisons[1]);
      const actual = resolve(report).map(({ delta }) => delta);
      const input = { axis, name };
      holds("isolated-intervention", isDeepStrictEqual(actual, [valid ? first : null, second]),
        () => ({ input, actual }));
      checkProjection(report, valid ? [second, first] : [second], input);
      checkOffline(report, valid, input);
      cases++;
    }
    for (const label of axes) check(label, (_, row) => { row.axis = label; }, label === axis);
    check("device", (v) => { v.conditions.device = "mobile"; });
    check("scroll", (v) => { v.conditions.scrollCheck = false; });
    check("second intervention", (v) => {
      if (axis === "gpc") v.conditions.shieldsMode = "aggressive";
      else setGpc(v, true);
    });
    check("inconsistent attempt", (v) => { v.consent.interaction.attempted = !v.consent.interaction.attempted; });
    check("unchanged", (v) => {
      setGpc(v, false);
      v.conditions.shieldsMode = "off";
      v.conditions.consentMode = "observe";
      v.consent = makeSyntheticArmV3().consent;
    });
  }
  return cases;
}

test("V3C: named interventions reject a wrong label or mixed conditions only on the affected visit", () => {
  assert.equal(interventions(), 50);
});

// Every subset of four optional families on the lead and first visit.
// The second visit loses the complementary subset, under different statuses.
function sharedCoverage(project = toPublicScanReportV3) {
  let cases = 0;
  for (const axis of axes) for (let lead = 0; lead < 16; lead++) for (let first = 0; first < 16; first++) {
    const { report, rows } = sharedControl(axis);
    const masks = [first, first ^ 15];
    const input = { axis, lead, first };
    families.forEach(([probe, field], index) => {
      const bit = 1 << index;
      if (lead & bit) report.leadArm.probes[probe] = { status: "partial" };
      report.comparisonArms.forEach((visit, i) => {
        if (masks[i] & bit) visit.probes[probe] = i ? { status: "unavailable" } : { status: "complete", omittedCount: 1 };
        if ((lead | masks[i]) & bit) rows[i][field] = null;
      });
    });
    const actual = report.comparisonArms.map((visit, i) =>
      buildComparisonDeltaV3(report.leadArm, visit, rows[i].axis, report.canonicalDomain));
    holds("shared-family-eligibility", isDeepStrictEqual(actual, rows), () => ({ input, actual, rows }));
    const projected = checkProjection(report, [rows[1], rows[0]], input, project);
    // Complementary losses leave at least one stale number in every input.
    checkOffline(report, false, input);
    checkOffline(projected, true, input);
    cases++;
  }
  return cases;
}

test("V3C: shared and visit-specific family losses preserve each sibling's measured zeros", () => {
  assert.equal(sharedCoverage(), 1280);
});

function roundTrips(serialize = serializeV3ReportForDownload) {
  let cases = 0;
  for (const axis of axes) {
    function check(name: string, change: (report: ScanReportV3, rows: ComparisonDeltaV3[]) => void, valid = false) {
      const { report, rows } = sharedControl(axis);
      change(report, rows);
      const input = { axis, name };
      const marker = "synthetic-cookie-marker";
      report.leadArm.cookies[0].name = marker;
      const stored = redactScanReportV3(report, [marker]);
      checkOffline(stored, valid, input);
      const projected = toPublicScanReportV3(stored);
      const bytes = serialize(projected);
      const reopened: ScanReportV3 = JSON.parse(bytes);
      const expected = rows.reverse();
      holds("downloaded-comparisons", !bytes.includes(marker) &&
        isDeepStrictEqual(projected.comparisons, expected) && isDeepStrictEqual(reopened.comparisons, expected),
        () => ({ input, expected, actual: reopened.comparisons }));
      const verified = verifyReportV3Json(bytes);
      holds("reopened-comparisons", verified.ok && verified.redactionIdempotent &&
        isDeepStrictEqual(toPublicScanReportV3(reopened).comparisons, expected), () => ({ input, issues: verified.issues }));
      cases++;
    }
    check("complete", () => {}, true);
    check("withheld", (r, rows) => { r.comparisons[1].cookiesDelta = rows[0].cookiesDelta = null; }, true);
    check("omitted", (r, rows) => { r.comparisons.pop(); rows.shift(); }, true);
    check("duplicate visit", (r, rows) => { r.comparisonArms.push(structuredClone(r.comparisonArms[0])); rows.shift(); });
    check("duplicate row", (r, rows) => { r.comparisons.push({ ...r.comparisons[1] }); rows.shift(); });
    check("wrong baseline", (r, rows) => { r.comparisons[1].baselineArmId = r.comparisonArms[1].armId; rows.shift(); });
    check("wrong total", (r, rows) => { r.comparisons[1].requestsDelta++; rows.shift(); });
    check("incomplete comparison", (r, rows) => {
      const [visit] = r.comparisonArms;
      if (axis === "gpc") visit.loadOutcome = "timeout";
      else if (axis === "shields-standard" || axis === "shields-aggressive") visit.probes.adblockLists = { status: "unavailable" };
      else {
        visit.consent.interaction = { attempted: true, clicked: false, layer: null };
        visit.consent.verification = makeSyntheticArmV3().consent.verification;
      }
      rows.shift();
    });
    check("shared network loss", (r, rows) => { r.leadArm.probes.network = { status: "partial" }; rows.length = 0; });
    check("combined losses", (r, rows) => {
      r.leadArm.probes.cookies = { status: "unavailable" };
      r.comparisonArms[0].probes.network = { status: "complete", omittedCount: 1 };
      r.comparisonArms[1].probes.keystrokes = { status: "partial", reason: "input-readback-failed" };
      rows.shift();
      rows[0].cookiesDelta = rows[0].keystrokeLeaksDelta = null;
    });
  }
  return cases;
}

test("V3C: redacted multi-visit downloads reopen with exactly the supported comparisons", () => {
  assert.equal(roundTrips(), 50);
});

function producer(find: string, replace: string) {
  return loadVariant<typeof import("./v3/scanner/summary")>(require.resolve("./v3/scanner/summary"), [
    { find, replace }
  ]).buildComparisonDeltaV3;
}

test("V3C catches a variant: adds request counts", async () => {
  const build = producer("variant.summary.totalRequests - baseline.summary.totalRequests",
    "variant.summary.totalRequests + baseline.summary.totalRequests");
  await assertCaughtBy("adds request counts", "visit-arithmetic", () => arithmetic(build));
});

test("V3C catches a variant: counts matches as blocks", async () => {
  const build = producer("variant.network.filter((r) => r.shields.blocked)", "variant.network.filter((r) => r.shields.matched)");
  await assertCaughtBy("counts matches as blocks", "visit-arithmetic", () => arithmetic(build));
});

test("V3C catches a variant: reports zero after cookie loss", async () => {
  const build = producer("variant.summary.cookiesTotal - baseline.summary.cookiesTotal : null",
    "variant.summary.cookiesTotal - baseline.summary.cookiesTotal : 0");
  await assertCaughtBy("reports zero after cookie loss", "family-eligibility", () => coverage(build));
});

function projection(replace: string) {
  return loadVariant<typeof import("./v3/public-report")>(require.resolve("./v3/public-report"), [
    { find: "        comparisons,", replace }
  ]).toPublicScanReportV3;
}

test("V3C catches a variant: hides genuine zero cookie changes", async () => {
  const project = projection("comparisons: comparisons.map(row => ({ ...row, cookiesDelta: row.cookiesDelta || null })),");
  await assertCaughtBy("hides genuine zero cookie changes", "supported-public-claims", () => coverage(undefined, project));
});

test("V3C catches a variant: publishes unverified rows", async () => {
  const project = projection("comparisons: report.comparisons,");
  await assertCaughtBy("publishes unverified rows", "supported-public-claims", () => mutations(project));
});

test("V3C catches a variant: accepts contradictory rows offline", async () => {
  const { verifyReportV3Json: verify } = loadVariant<typeof import("./v3/cli/formatters")>(require.resolve("./v3/cli/formatters"), [
    { find: "issues.push(...(0, summary_evidence_1.reportIssuesAfterSchemaV3)(parsed));",
      replace: 'issues.push(...(0, summary_evidence_1.reportIssuesAfterSchemaV3)(parsed).filter(issue => !issue.startsWith("comparisons[")));' }
  ]);
  await assertCaughtBy("accepts contradictory rows offline", "offline-comparison-verdict", () => mutations(undefined, verify));
});

test("V3C catches a variant: accepts a device change as part of an intervention", async () => {
  const { resolveArmComparisonsV3: resolve } = loadVariant<typeof import("./v3/scanner/summary")>(
    require.resolve("./v3/scanner/summary"), [{ find: "from.device !== to.device ||", replace: "" }]);
  await assertCaughtBy("ignores device changes", "isolated-intervention", () => interventions(resolve));
});

test("V3C catches a variant: reorders rows by visit", async () => {
  const project = projection("comparisons: Array.from(eligible.values()),");
  await assertCaughtBy("reorders rows by visit", "supported-public-claims", () => sharedCoverage(project));
});

test("V3C catches a variant: shares one visit's cookie claim with its sibling", async () => {
  const project = projection("comparisons: comparisons.map(row => ({ ...row, cookiesDelta: comparisons[0].cookiesDelta })),");
  await assertCaughtBy("shares cookies across visits", "supported-public-claims", () => sharedCoverage(project));
});

test("V3C catches a variant: exports a withheld measurement as zero", async () => {
  const { serializeV3ReportForDownload: serialize } = loadVariant<typeof import("./v3/public-report")>(
    require.resolve("./v3/public-report"), [{
      find: "planV3ReportDownload(report, { maxBytes })",
      replace: "planV3ReportDownload({ ...report, comparisons: report.comparisons.map(row => ({ ...row, cookiesDelta: row.cookiesDelta ?? 0 })) }, { maxBytes })"
    }]);
  await assertCaughtBy("exports withheld cookies as zero", "downloaded-comparisons", () => roundTrips(serialize));
});

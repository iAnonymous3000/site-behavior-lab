import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { COVERAGE_BOUNDARY_ENTRIES } from "./detector-coverage-boundary";
import {
  COVERAGE_BOUNDARY_V3_DIFFERENCES,
  coverageBoundaryV3DifferenceProblems,
  coverageBoundaryV3UnrecordedInstrumentation,
  type CoverageBoundaryV3Difference
} from "./v3/coverage-boundary-differences";

const root = process.cwd();
const DIFFERENCES_MODULE = "lib/v3/coverage-boundary-differences.ts";

/**
 * The coverage boundary was written for the v1 and v2 scanner, and its guard
 * reads that scanner's sources. When v3 became the default live scanner the
 * catalog page kept saying "the visit does not scroll" and "the in-page API
 * is not instrumented" for surfaces v3 records, and the methodology page kept
 * describing a visit that never scrolls. Nothing failed, because no test read
 * the v3 sources against the published boundary.
 *
 * These tests are that reading, in both directions: every v3 note cites lines
 * that must exist, and every absence the boundary claims must also be absent
 * from v3 unless a note says otherwise.
 */

function readSource(file: string): string | undefined {
  const absolute = path.join(root, file);
  return existsSync(absolute) ? readFileSync(absolute, "utf8") : undefined;
}

function typescriptSourcesUnder(directory: string): string[] {
  return readdirSync(path.join(root, directory), { withFileTypes: true }).flatMap((entry) => {
    const relative = `${directory}/${entry.name}`;
    if (entry.isDirectory()) return typescriptSourcesUnder(relative);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [relative] : [];
  });
}

/**
 * Everything under lib/v3 except the differences module itself, whose notes
 * name the surfaces in prose. A deliberate superset of the modules that reach
 * the page, for the reason the boundary gives for its own list: reading extra
 * text can only make an absence claim stricter.
 */
function v3ScannerSources(): string[] {
  return typescriptSourcesUnder("lib/v3").filter((file) => file !== DIFFERENCES_MODULE);
}

const boundaryEntryIds = COVERAGE_BOUNDARY_ENTRIES.map((entry) => entry.id);

test("every v3 difference names a boundary entry and cites v3 source text that exists", () => {
  assert.ok(COVERAGE_BOUNDARY_V3_DIFFERENCES.length > 0, "the list of differences is empty");
  assert.deepEqual(
    coverageBoundaryV3DifferenceProblems(COVERAGE_BOUNDARY_V3_DIFFERENCES, boundaryEntryIds, readSource),
    []
  );
  for (const difference of COVERAGE_BOUNDARY_V3_DIFFERENCES) {
    for (const evidence of difference.evidence) {
      assert.match(evidence.file, /^lib\/v3\//, `${difference.entryId} must cite the v3 scanner, not ${evidence.file}`);
    }
  }
});

test("the boundary's absence claims hold for the v3 scanner too, or a difference says what v3 records", () => {
  const sources = v3ScannerSources();
  // If the walk stops finding the scanner, the check below passes on nothing.
  for (const required of [
    "lib/v3/scanner/run-arm.ts",
    "lib/v3/scanner/cdp-session.ts",
    "lib/v3/probes/fingerprint-probe.ts",
    "lib/v3/probes/keystroke-probe.ts"
  ]) {
    assert.ok(sources.includes(required), `the v3 source walk no longer reads ${required}`);
  }
  const sourceText = sources.map((file) => readFileSync(path.join(root, file), "utf8")).join("\n");

  const absentIdentifiersByEntryId = Object.fromEntries(
    COVERAGE_BOUNDARY_ENTRIES.filter((entry) => (entry.absentIdentifiers?.length ?? 0) > 0).map((entry) => [
      entry.id,
      entry.absentIdentifiers ?? []
    ])
  );
  assert.ok(Object.keys(absentIdentifiersByEntryId).length >= 10, "too few boundary entries carry identifiers");

  assert.deepEqual(
    coverageBoundaryV3UnrecordedInstrumentation(
      absentIdentifiersByEntryId,
      COVERAGE_BOUNDARY_V3_DIFFERENCES,
      sourceText
    ),
    []
  );

  // The client-hints difference exists because this identifier is in v3. If
  // it leaves, the difference is stale in the other direction.
  assert.ok(
    sourceText.includes("userAgentData"),
    "v3 no longer references userAgentData: retire the client-hints difference"
  );
});

test("the catalog page renders the differences and says which scanner the boundary describes", () => {
  const catalog = readFileSync(path.join(root, "app/catalog/page.tsx"), "utf8");
  assert.match(catalog, /COVERAGE_BOUNDARY_V3_DIFFERENCES\.map\(/, "the catalog page must render every v3 difference");
  assert.match(catalog, /v1 and v2 scanner/, "the boundary section must name the scanner it was written for");
  // The anchor a v3 note is linked by, from the entry it corrects.
  assert.match(catalog, /id=\{`v3-\$\{entry\.id\}`\}/);
});

test("the methodology page describes a v3 visit from the same facts", () => {
  const methodology = readFileSync(path.join(root, "app/methodology/page.tsx"), "utf8");
  const v3Start = methodology.indexOf('id="v3-visit"');
  const historicalStart = methodology.indexOf('id="historical-scanner"');
  assert.ok(v3Start > 0, "the methodology page has no v3 visit section");
  assert.ok(historicalStart > v3Start, "the historical scanner must be described after the live one");
  // Whitespace is collapsed so a statement may wrap across source lines.
  const v3Part = methodology.slice(v3Start, historicalStart).replace(/\s+/g, " ");

  // The sentence that was false for every new scan: it now belongs only to
  // the historical part of the page.
  assert.doesNotMatch(v3Part, /does not scroll/i);
  assert.match(methodology.slice(historicalStart).replace(/\s+/g, " "), /did not scroll, click, or log in/);

  // Each number the v3 part states is the scanner's own.
  const runArm = readFileSync(path.join(root, "lib/v3/scanner/run-arm.ts"), "utf8");
  const scanner = readFileSync(path.join(root, "lib/v3/scanner/index.ts"), "utf8");
  const cdpSession = readFileSync(path.join(root, "lib/v3/scanner/cdp-session.ts"), "utf8");
  const dispatch = readFileSync(path.join(root, "lib/v3/runtime/worker-dispatch.ts"), "utf8");
  const armDeadline = readFileSync(path.join(root, "lib/v3/scanner/arm-deadline.ts"), "utf8");
  const comparisonLimits = readFileSync(path.join(root, "lib/v3/comparison-limits.ts"), "utf8");
  const stated: [RegExp, string, string, string][] = [
    [/1366 by 860/, runArm, "const DESKTOP_VIEWPORT = { width: 1366, height: 860 };", "desktop viewport"],
    [/390 by 844/, runArm, "const MOBILE_VIEWPORT = { width: 390, height: 844 };", "mobile viewport"],
    [/America\/New_York/, runArm, 'timezoneId: options.timezone ?? "America/New_York",', "default timezone"],
    [/en-US/, runArm, 'locale: options.locale ?? "en-US",', "default locale"],
    [/Europe\/Berlin/, dispatch, 'timezone: "Europe/Berlin",', "European Union profile"],
    [/Asia\/Tokyo/, dispatch, 'timezone: "Asia/Tokyo",', "Asia-Pacific profile"],
    [/20 seconds/, runArm, "const navTimeoutMs = options.navigationTimeoutMs ?? 20_000;", "navigation limit"],
    [/45 seconds/, armDeadline, "export const V3_ARM_DEADLINE_MS = 45_000;", "visit deadline"],
    [/45 seconds/, runArm, "const armDeadlineMs = options.armDeadlineMs ?? V3_ARM_DEADLINE_MS;", "visit deadline in the arm runner"],
    [/35%, 70%, and 100%/, runArm, "const steps = [0.35, 0.7, 1.0];", "scroll steps"],
    [/stopping once six fields have accepted it/, runArm, "maxFields: 6 - fieldsTyped", "typing-test field limit"],
    [/three at a time/, scanner, "const MAX_CONCURRENT_ARMS_PER_SCAN = 3;", "visit concurrency"],
    [/1,500 requests/, cdpSession, "export const MAX_V3_REQUESTS = 1_500;", "request cap"],
    [/64 WebSocket connections/, cdpSession, "export const MAX_V3_WEBSOCKETS = 64;", "WebSocket cap"],
    [/500 cookies/, cdpSession, "export const MAX_V3_COOKIES = 500;", "cookie cap"],
    [/1,000 storage records/, cdpSession, "export const MAX_V3_STORAGE = 1_000;", "storage cap"],
    [/at most two comparison visits/, comparisonLimits, "export const V3_PUBLIC_MAX_COMPARISONS = 2;", "public comparison limit"],
    [/Service Workers are allowed to run/, runArm, 'serviceWorkers: "allow",', "Service Worker policy"]
  ];
  for (const [statement, source, sourceText, label] of stated) {
    assert.match(v3Part, statement, `the v3 part of the methodology page no longer states the ${label}`);
    assert.ok(
      source.includes(sourceText),
      `the methodology page states the ${label}, but the scanner no longer contains ${JSON.stringify(sourceText)}`
    );
  }
});

test("no v3 note renders an em or en dash", () => {
  for (const difference of COVERAGE_BOUNDARY_V3_DIFFERENCES) {
    for (const dash of [String.fromCodePoint(0x2014), String.fromCodePoint(0x2013)]) {
      assert.equal(difference.note.includes(dash), false, `${difference.entryId} renders U+${dash.codePointAt(0)?.toString(16)}`);
    }
  }
});

test("the guards fire on a stale citation, an unknown entry, and an unrecorded surface", () => {
  const sources: Record<string, string> = { "lib/v3/example.ts": "window.scrollTo(0, 100);" };
  const read = (file: string) => sources[file];
  const good: CoverageBoundaryV3Difference = {
    entryId: "below-fold-and-lazy-loaded",
    note: "A v3 visit scrolls by script after the page loads, and records what it then requests.",
    evidence: [{ file: "lib/v3/example.ts", text: "window.scrollTo(0, 100);" }]
  };
  const ids = ["single-page-depth", "below-fold-and-lazy-loaded", "client-hints"];

  assert.deepEqual(coverageBoundaryV3DifferenceProblems([good], ids, read), []);

  // The cited line was removed from the scanner.
  const stale = { ...good, evidence: [{ file: "lib/v3/example.ts", text: "window.scrollBy(0, 100);" }] };
  assert.equal(coverageBoundaryV3DifferenceProblems([stale], ids, read).length, 1);
  // The cited file was deleted.
  const missingFile = { ...good, evidence: [{ file: "lib/v3/gone.ts", text: "window.scrollTo(0, 100);" }] };
  assert.equal(coverageBoundaryV3DifferenceProblems([missingFile], ids, read).length, 1);
  // A note with no citation proves nothing.
  assert.equal(coverageBoundaryV3DifferenceProblems([{ ...good, evidence: [] }], ids, read).length, 1);
  // The boundary entry was renamed or removed.
  assert.equal(coverageBoundaryV3DifferenceProblems([{ ...good, entryId: "no-such-entry" }], ids, read).length, 1);
  // The same entry corrected twice.
  assert.equal(coverageBoundaryV3DifferenceProblems([good, good], ids, read).length, 1);
  // Out of the boundary's order.
  const later: CoverageBoundaryV3Difference = { ...good, entryId: "client-hints" };
  assert.equal(coverageBoundaryV3DifferenceProblems([later, good], ids, read).length, 1);

  // v3 starts to hook a surface the boundary lists as unmeasured.
  const absent = { "battery-status": ["getBattery"], "client-hints": ["userAgentData"] };
  assert.equal(
    coverageBoundaryV3UnrecordedInstrumentation(absent, [], "navigator.getBattery(); navigator.userAgentData;").length,
    2
  );
  // A recorded difference answers for its own entry and no other.
  assert.deepEqual(
    coverageBoundaryV3UnrecordedInstrumentation(absent, [later], "navigator.userAgentData;"),
    []
  );
  assert.equal(
    coverageBoundaryV3UnrecordedInstrumentation(absent, [later], "navigator.getBattery(); navigator.userAgentData;").length,
    1
  );
});

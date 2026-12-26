import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { COVERAGE_BOUNDARY_ENTRIES } from "./detector-coverage-boundary";
import { renderTsxComponent } from "./v3-test-render";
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
    RUN_ARM_FILE,
    CDP_SESSION_FILE,
    CONSENT_PHASE_FILE,
    SCROLL_PHASE_FILE,
    TYPING_PHASE_FILE,
    POLICY_PHASE_FILE,
    CDP_NETWORK_FILE,
    CDP_COOKIES_FILE,
    CDP_STORAGE_FILE,
    "lib/v3/scanner/cdp-workers.ts",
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

test("the typing-test glossary link distinguishes live coverage from historical limits", () => {
  const html = renderTsxComponent("app/glossary/page.tsx", "default", {});
  const entry = html.match(/id="keystroke-capture"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  assert.ok(entry, "the existing report anchor must still resolve");
  const [live, historical] = entry.replace(/\s+/g, " ").split(/historical v1 and v2/i);
  assert.ok(historical, "scope top-document coverage to the historical scanner");
  assert.match(live, /v3\b.*\bsix fields\b/i);
  assert.match(live, /\bframes\b.*\bopen shadow roots\b/i);
  assert.match(live, /\boutgoing WebSocket frames\b/i);
  assert.match(historical, /\beight fields\b.*\btop document\b.*\bviewport\b/i);
  assert.match(historical, /\bHTTP requests only\b/i);
});

/** One statement on the page and the scanner text that makes it true. */
type MethodologyFact = { statement: RegExp; file: string; text: string; label: string };

/**
 * The problems with the v3 part of the methodology page, given the sources.
 *
 * `stated` facts must be on the page, and their source text must exist.
 * `claimedOnlyIf` facts may be absent from the page, but where the page states
 * one its source text must exist: the fingerprinting list once named screen
 * and hardware properties, which no v3 code observes. `retracted` sentences
 * were false for every v3 visit and must not come back.
 *
 * Every number pattern is bounded by \b and tied to its noun, so "120 seconds"
 * or "up to sixteen" cannot pass for the scanner's own number.
 */
function methodologyProblems(
  v3Part: string,
  facts: {
    stated: readonly MethodologyFact[];
    claimedOnlyIf: readonly MethodologyFact[];
    retracted: readonly { statement: RegExp; label: string }[];
  },
  readSource: (file: string) => string | undefined
): string[] {
  const problems: string[] = [];
  const sourceHolds = (fact: MethodologyFact) => readSource(fact.file)?.includes(fact.text) === true;
  for (const fact of facts.stated) {
    if (!fact.statement.test(v3Part)) problems.push(`the v3 part of the methodology page no longer states the ${fact.label}`);
    if (!sourceHolds(fact)) {
      problems.push(`the methodology page states the ${fact.label}, but ${fact.file} no longer contains ${JSON.stringify(fact.text)}`);
    }
  }
  for (const fact of facts.claimedOnlyIf) {
    if (fact.statement.test(v3Part) && !sourceHolds(fact)) {
      problems.push(`the methodology page claims the ${fact.label}, but ${fact.file} does not contain ${JSON.stringify(fact.text)}`);
    }
  }
  for (const sentence of facts.retracted) {
    if (sentence.statement.test(v3Part)) problems.push(`the methodology page states the retracted ${sentence.label} again`);
  }
  return problems;
}

const RUN_ARM_FILE = "lib/v3/scanner/run-arm.ts";
const VISIT_TARGETS_FILE = "lib/v3/scanner/visit-targets.ts";
const SCANNER_FILE = "lib/v3/scanner/index.ts";
const CDP_SESSION_FILE = "lib/v3/scanner/cdp-session.ts";
const CONSENT_PHASE_FILE = "lib/v3/scanner/consent-phase.ts";
const SCROLL_PHASE_FILE = "lib/v3/scanner/scroll-phase.ts";
const TYPING_PHASE_FILE = "lib/v3/scanner/typing-phase.ts";
const POLICY_PHASE_FILE = "lib/v3/scanner/policy-phase.ts";
const CDP_NETWORK_FILE = "lib/v3/scanner/cdp-network.ts";
const CDP_COOKIES_FILE = "lib/v3/scanner/cdp-cookies.ts";
const CDP_STORAGE_FILE = "lib/v3/scanner/cdp-storage.ts";
const CAPTURE_LIMITS_FILE = "lib/v3/capture-limits.ts";
const VISIT_PLAN_FILE = "lib/v3/visit-plan.ts";
const FINGERPRINT_FILE = "lib/v3/probes/fingerprint-probe.ts";
const REFERENCE_OBSERVER = "lib/fingerprint-observer.ts";
const KEYSTROKE_FILE = "lib/v3/probes/keystroke-probe.ts";
const BEACONS_FILE = "lib/v3/probes/beacons.ts";

const METHODOLOGY_FACTS: {
  stated: readonly MethodologyFact[];
  claimedOnlyIf: readonly MethodologyFact[];
  retracted: readonly { statement: RegExp; label: string }[];
} = {
  stated: [
    { statement: /\b1366 by 860\b/, file: RUN_ARM_FILE, text: "const DESKTOP_VIEWPORT = { width: 1366, height: 860 };", label: "desktop viewport" },
    { statement: /\b390 by 844\b/, file: RUN_ARM_FILE, text: "const MOBILE_VIEWPORT = { width: 390, height: 844 };", label: "mobile viewport" },
    { statement: /\bAmerica\/New_York\b/, file: RUN_ARM_FILE, text: 'timezoneId: options.timezone ?? "America/New_York",', label: "default timezone" },
    { statement: /\bdefault locale is en-US\b/, file: RUN_ARM_FILE, text: 'locale: options.locale ?? "en-US",', label: "default locale" },
    { statement: /\bde-DE and Europe\/Berlin\b/, file: VISIT_PLAN_FILE, text: 'locale: "de-DE",', label: "European Union profile locale" },
    { statement: /\bde-DE and Europe\/Berlin\b/, file: VISIT_PLAN_FILE, text: 'timezone: "Europe/Berlin",', label: "European Union profile timezone" },
    { statement: /\bja-JP and Asia\/Tokyo\b/, file: VISIT_PLAN_FILE, text: 'locale: "ja-JP",', label: "Asia-Pacific profile locale" },
    { statement: /\bja-JP and Asia\/Tokyo\b/, file: VISIT_PLAN_FILE, text: 'timezone: "Asia/Tokyo",', label: "Asia-Pacific profile timezone" },
    {
      statement: /\bany other visit records the label its deployment set, or <code>local<\/code>/,
      file: SCANNER_FILE,
      text: "scannerEgressRegion() ||",
      label: "egress label of a visit not dispatched to a regional worker"
    },
    { statement: /\bup to five phases\b/, file: "lib/v3/schema.ts", text: '| "policy-check";', label: "phase count" },
    { statement: /\bup to 20 seconds for the document to be parsed\b/, file: RUN_ARM_FILE, text: "const navTimeoutMs = options.navigationTimeoutMs ?? 20_000;", label: "navigation limit" },
    { statement: /\bdeadline of 45 seconds\b/, file: "lib/v3/scanner/arm-deadline.ts", text: "export const V3_ARM_DEADLINE_MS = 45_000;", label: "visit deadline" },
    { statement: /\bdeadline of 45 seconds\b/, file: RUN_ARM_FILE, text: "const armDeadlineMs = options.armDeadlineMs ?? V3_ARM_DEADLINE_MS;", label: "visit deadline in the arm runner" },
    {
      statement: /\bup to 2\.2 seconds for the network to go quiet and a further 1\.5 seconds\b/,
      file: RUN_ARM_FILE,
      text: "const passiveDwellMs = options.passiveDwellMs ?? 2_200;",
      label: "network-quiet wait"
    },
    {
      statement: /\bup to 2\.2 seconds for the network to go quiet and a further 1\.5 seconds\b/,
      file: RUN_ARM_FILE,
      text: "await sleep(Math.min(passiveDwellMs, 1_500), stopped.signal);",
      label: "wait after the network-quiet wait"
    },
    {
      statement: /\bin up to eight of\s+its frames\b/,
      file: CONSENT_PHASE_FILE,
      text: "const frameLimit = 8;\n  const candidateFrames = [main, ...children.slice(0, frameLimit)];",
      label: "consent frame limit"
    },
    {
      statement: /\bAfter a click the scanner waits 1\.2 seconds\b/,
      file: CONSENT_PHASE_FILE,
      text: "if (consent.interaction.clicked) {\n      await sleep(1_200, phase.signal);",
      label: "wait after a consent click"
    },
    { statement: /\b35%, 70%, and 100%/, file: SCROLL_PHASE_FILE, text: "const steps = [0.35, 0.7, 1.0];", label: "scroll steps" },
    {
      statement: /\bpausing 200 milliseconds at each step, and then waits three seconds\b/,
      file: SCROLL_PHASE_FILE,
      text: "await sleep(200, signal);",
      label: "scroll pause"
    },
    {
      statement: /\bpausing 200 milliseconds at each step, and then waits three seconds\b/,
      file: RUN_ARM_FILE,
      text: "const scrollDwellMs = options.scrollDwellMs ?? SCROLL_DWELL_MS;",
      label: "wait after the scroll"
    },
    {
      statement: /\ba final check within five seconds\b/,
      file: SCROLL_PHASE_FILE,
      text: "const timeoutMs = 5_000;",
      label: "scroll command deadline"
    },
    {
      statement: /\bthe original document must acknowledge all three commands and a final check\b/,
      file: SCROLL_PHASE_FILE,
      text: "const acknowledged = await step.evaluate(() => true);",
      label: "final acknowledgement from the original document"
    },
    {
      statement: /\bchecks the position with Chromium before the commands and after the wait\b/,
      file: CDP_SESSION_FILE,
      text: 'cdp.send("Page.getLayoutMetrics")',
      label: "browser measurement of scroll depth"
    },
    {
      statement: /\bunverified final position leaves the scroll partial and rules out a comparison\b/,
      file: SCROLL_PHASE_FILE,
      text: 'reason: "scroll-depth-unverified"',
      label: "incomplete scroll when the endpoint cannot be confirmed"
    },
    {
      statement: /\bEach frame gets only the remaining attempts\b/,
      file: TYPING_PHASE_FILE,
      text: "maxFields: 6 - attempts",
      label: "typing-test field limit per frame"
    },
    {
      statement: /\bit attempts at most six fields per visit, including failed entries\b/,
      file: TYPING_PHASE_FILE,
      text: "if (attempts >= 6) {",
      label: "typing-test field limit across frames"
    },
    {
      statement: /\bup to 1,500 field candidates\b/,
      file: KEYSTROKE_FILE,
      text: "if (++candidates > 1500) {",
      label: "eligible field search budget"
    },
    {
      statement: /\bup to 1,500 elements for open shadow roots\b/,
      file: KEYSTROKE_FILE,
      text: "if (++hosts > 1500) {",
      label: "shadow host search budget"
    },
    {
      statement: /\bWhen it attempts to enter a value, the scanner then waits 1\.2\s+seconds\b/,
      file: RUN_ARM_FILE,
      text: "const inputDwellMs = options.inputDwellMs ?? 1_200;",
      label: "wait after the typing test"
    },
    {
      statement: /\ba 10-second navigation limit, and reads up to 250,000 characters\b/,
      file: POLICY_PHASE_FILE,
      text: 'const resp = await policyPage.goto(url, { waitUntil: "domcontentloaded", timeout: 10_000 });',
      label: "policy page load limit"
    },
    {
      statement: /\ba 10-second navigation limit, and reads up to 250,000 characters\b/,
      file: POLICY_PHASE_FILE,
      text: "text: fullText.slice(0, 250_000),",
      label: "policy text limit"
    },
    {
      statement: /\ballows up to four more seconds to check\b/,
      file: POLICY_PHASE_FILE,
      text: "}, POLICY_SHELL_SUSPECT_MAX_CHARS),\n      4_000,",
      label: "policy evaluation deadline"
    },
    {
      statement: /\bstay the same for 750 milliseconds, or 1\.5 seconds for text under 3,000 characters\b/,
      file: POLICY_PHASE_FILE,
      text: 'stable >= (short ? 6 : 3) && document.readyState === "complete"',
      label: "policy stability intervals"
    },
    {
      statement: /\bstay the same for 750 milliseconds\b/,
      file: POLICY_PHASE_FILE,
      text: "setTimeout(resolve, 250)",
      label: "policy sample interval"
    },
    {
      statement: /\b1\.5 seconds for text under 3,000 characters\b/,
      file: "lib/privacy-policy.ts",
      text: "export const POLICY_SHELL_SUSPECT_MAX_CHARS = 3_000;",
      label: "short policy threshold"
    },
    { statement: /\bUp to 1,500 requests\b/, file: CDP_NETWORK_FILE, text: "export const MAX_V3_REQUESTS = 1_500;", label: "request cap" },
    { statement: /\bUp to 64 WebSocket attempts\b/, file: CDP_NETWORK_FILE, text: "export const MAX_V3_WEBSOCKETS = 64;", label: "WebSocket cap" },
    { statement: /\bUp to 500 cookies\b/, file: CDP_COOKIES_FILE, text: "export const MAX_V3_COOKIES = 500;", label: "cookie cap" },
    {
      statement: /\bknown only for HttpOnly cookies\b/,
      file: CDP_COOKIES_FILE,
      text: 'const setVia: CookieRecordV3["setVia"] = httpOnly ? "http" : "unknown";',
      label: "rule for attributing an HttpOnly cookie without inferring a setter from its name"
    },
    { statement: /\bUp to 1,000 storage records\b/, file: CDP_STORAGE_FILE, text: "export const MAX_V3_STORAGE = 1_000;", label: "storage cap" },
    ...["Local", "Session"].map(area => ({
      statement: /\bup to 200 local and 200 session storage keys\b/,
      file: CDP_STORAGE_FILE,
      text: `Math.min(total${area}, 200)`,
      label: `per-frame ${area} storage name limit`
    })),
    {
      statement: /\bup to 50 IndexedDB databases and 50 Cache Storage caches per partition\b/,
      file: CDP_STORAGE_FILE,
      text: "names.slice(0, 50)",
      label: "database and cache names per partition"
    },
    ...["local", "session"].map((area) => ({
      statement: /\bUTF-8 byte size of each measured value\b/,
      file: CDP_STORAGE_FILE,
      text: `${area}.push({ key: k, bytes: encoder.encode(v).byteLength });`,
      label: `UTF-8 length for ${area} storage`
    })),
    ...["IndexedDB.requestDatabaseNames", "CacheStorage.requestCacheNames"].map(method => ({
      statement: /\bwe record names only and leave size unmeasured\b/,
      file: CDP_STORAGE_FILE,
      text: `session.send("${method}", scope)`,
      label: `name inventory for ${method}`
    })),
    {
      statement: /\bwe record names only and leave size unmeasured\b/,
      file: CDP_STORAGE_FILE,
      text: "valueBytes: null, phase: this.source.currentPhase, entity",
      label: "unmeasured sizes and observation time for database and cache names"
    },
    {
      statement: /\bin request bodies of up to 64,000 bytes\b/,
      file: CAPTURE_LIMITS_FILE,
      text: "export const MAX_TRANSIENT_BODY_CHARS = 64_000;",
      label: "request body limit"
    },
    {
      statement: /\bin request bodies of up to 64,000 bytes\b/,
      file: CDP_SESSION_FILE,
      text: 'cdp.send("Network.enable", { maxPostDataSize: MAX_TRANSIENT_BODY_CHARS }),',
      label: "request body limit as the browser applies it"
    },
    {
      statement: /\bplain text uploads up to 256 KiB\b/,
      file: CAPTURE_LIMITS_FILE,
      text: "export const MAX_ACTIVE_TEXT_BYTES = 256 * 1024;",
      label: "large literal-only text checks"
    },
    {
      statement: /\bdecompressed up to 1 MiB\b/,
      file: KEYSTROKE_FILE,
      text: "export const MAX_DECOMPRESSED_BODY_BYTES = 1024 * 1024;",
      label: "typing-test decompression ceiling"
    },
    {
      statement: /\bsearched up to 128,000 characters\b/,
      file: KEYSTROKE_FILE,
      text: "export const MAX_INSPECTED_CHARS = 128_000;",
      label: "typing-test post-decompression search limit"
    },
    {
      statement: /16,384 individual field checks/,
      file: KEYSTROKE_FILE,
      text: "export const MAX_TYPING_FIELD_CHECKS_V3 = 16_384;",
      label: "typing-test field inspection budget across eligible messages"
    },
    {
      statement: /\bbodies stop being kept once a visit holds 12 MiB of them\b/,
      file: CDP_NETWORK_FILE,
      text: "const MAX_TOTAL_POST_DATA_BYTES = 12 * 1024 * 1024;",
      label: "request body total per visit"
    },
    {
      statement: /\bup to 200 outgoing frames during the typing phase\b/,
      file: CDP_NETWORK_FILE,
      text: "if (this.wsActiveInputKeystrokeCandidates.length < 200) {",
      label: "WebSocket frame limit during typing"
    },
    {
      statement: /\bup to 200 more across all other phases combined\b/,
      file: CDP_NETWORK_FILE,
      text: "if (payload && this.wsKeystrokeCandidates.length < 200) {",
      label: "WebSocket frame limit outside typing"
    },
    { statement: /\bat most 220\s+characters\b/, file: "lib/v3/redaction.ts", text: "quote: redactProseString(c.quote, 220, sentinels)", label: "policy quote limit" },
    { statement: /\b128 random bits\b/, file: SCANNER_FILE, text: "const reportId = `${ymd}-${randomBytes(16).toString(\"hex\")}`;", label: "report id entropy" },
    {
      statement: /\bexpires within seven days of the scan\b/,
      file: "lib/v3/share-retention.ts",
      text: "export const DEFAULT_V3_REPORT_MAX_AGE_DAYS = 7;",
      label: "default report expiry period"
    },
    {
      statement: /\bexpires within seven days of the scan\b/,
      file: "app/api/v3/scan/route.ts",
      text: "latestShareExpiryMsV3(parseReportExpiryMsV3(report.scannedAt), issued, policy.maxAgeDays)",
      label: "report expiry the scan route sets"
    },
    {
      statement: /\bexpires within seven days of the scan\b/,
      file: "app/api/v3/scan/route.ts",
      text: "const issued = Date.now();",
      label: "the operator window starts at save time"
    },
    {
      statement: /\bexpires within seven days of the scan\b/,
      file: "lib/v3/share-retention.ts",
      text: "Math.min(issued + maxAgeDays * 86_400_000, scannedAtMs + V3_REPORT_RETENTION_MS)",
      label: "expiry honors both the scan and save limits"
    },
    { statement: /\bthree at a time\b/, file: SCANNER_FILE, text: "const MAX_CONCURRENT_ARMS_PER_SCAN = 3;", label: "visit concurrency" },
    {
      statement: /\bat most two comparison visits\b/,
      file: "lib/v3/comparison-limits.ts",
      text: "export const V3_PUBLIC_MAX_COMPARISONS = 2;",
      label: "public comparison limit"
    },
    {
      statement: /\bComparison visits\s+skip the policy check\b/,
      file: VISIT_PLAN_FILE,
      text: "conditions: { ...leadConditions, gpcEnabled: true, policyCheck: false }",
      label: "policy check on comparison visits"
    },
    {
      statement: /\bThey share DNS answers for the CNAME check and the address the\s+scan&apos;s proxy resolved for each host\b/,
      file: RUN_ARM_FILE,
      text: "let promise = sharedCaches?.cnameByHost.get(key);",
      label: "CNAME answers shared between visits"
    },
    {
      statement: /\bthe address the\s+scan&apos;s proxy resolved for each host\b/,
      file: "lib/public-scan-proxy.ts",
      text: "const pinnedTargets = new Map<string, Promise<PinnedTarget>>();",
      label: "proxy addresses shared between visits"
    },
    { statement: /\bService Workers are allowed\s+to run\b/, file: RUN_ARM_FILE, text: 'serviceWorkers: "allow",', label: "Service Worker policy" },
    {
      statement: /\bWebSocket connections are not evaluated or\s+blocked\b/,
      file: VISIT_TARGETS_FILE,
      text: 'if (!/^https?:\\/\\//.test(url)) return allow();',
      label: "Shields route passing non-HTTP requests through"
    },
    {
      statement: /inert local replacement/,
      file: VISIT_TARGETS_FILE,
      text: "const local = shieldsReplacementV3(detail.redirect, method);",
      label: "local replacement of supported blocked requests"
    },
    {
      statement: /before <code>sbl-v3\.21\.0<\/code>, a missing control may reflect a search limit/,
      file: "lib/v3/schema.ts",
      text: "return isScannerVersionBeforeV3(scannerVersion, 21);",
      label: "the earlier consent search limit"
    },
    {
      statement: /Before <code>sbl-v3\.7\.0<\/code>, a missing policy link could reflect a timeout/,
      file: "lib/v3/page-subject.ts",
      text: "isPreV37ScannerVersionV3(version)",
      label: "the earlier policy search timeout"
    },
    {
      statement: /mixed Google Consent Mode signals before <code>sbl-v3\.29\.0<\/code>/,
      file: "lib/v3/schema.ts",
      text: "isPreV329ScannerVersionV3(version) && observed.googleConsentMode.some",
      label: "the earlier mixed consent mode readings"
    },
    {
      statement: /OneTrust and Cookiebot states before <code>sbl-v3\.30\.0<\/code>/,
      file: "lib/v3/schema.ts",
      text: "isScannerVersionBeforeV3(version, 30) && observed.cmpCookies.some",
      label: "the earlier consent cookie judgments"
    },
    {
      statement: /\bBefore <code>sbl-v3\.2\.0<\/code> the reader withholds consent verification and typing results\b/,
      file: "lib/v3/schema.ts",
      text: "return isScannerVersionBeforeV3(scannerVersion, 2);",
      label: "version before which consent verification and the typing test are withheld"
    },
    {
      statement: /\bBefore <code>sbl-v3\.1\.0<\/code> it also withholds fingerprinting, the result of the consent click and consent mode signals read from beacons\b/,
      file: "lib/v3/schema.ts",
      text: "return isScannerVersionBeforeV3(scannerVersion, 1);",
      label: "version before which fingerprinting and the consent click result are withheld"
    },
    {
      statement: /\bthe result of the consent click and consent mode signals read from beacons\b/,
      file: "lib/v3/public-report.ts",
      text: "consentModeSignals: olderScanner ? [] : b.consentModeSignals,",
      label: "consent mode signals withheld before sbl-v3.1.0"
    },
    {
      statement: /\bthe result of the consent click\b/,
      file: "lib/v3/public-report.ts",
      text: "const interaction = olderScanner",
      label: "consent click result withheld before sbl-v3.1.0"
    },
    {
      statement: /\bseed workflow&apos;s scan runs \(weekly, or started by a maintainer\)/,
      file: ".github/workflows/seed-v3-corpus.yml",
      text: "workflow_dispatch:",
      label: "seed workflow's manual start"
    },
    // The fingerprinting list, surface by surface.
    { statement: /\bcanvas readback\b/, file: FINGERPRINT_FILE, text: 'wrapMethod(HTMLCanvasElement.prototype, "toDataURL", "canvas.toDataURL"', label: "canvas readback hook" },
    { statement: /\bcanvas font measurement\b/, file: FINGERPRINT_FILE, text: '"canvas2d.measureText"', label: "canvas font measurement hook" },
    { statement: /20 distinct settings for that domain/, file: FINGERPRINT_FILE, text: "fonts.size >= 20", label: "canvas font attribution threshold" },
    { statement: /eight\s+measurements with four distinct font settings/, file: REFERENCE_OBSERVER, text: "canvasFontState.measureTextCalls < 8 || distinctFonts < 4", label: "canvas font measurement threshold" },
    { statement: /\bWebGL\b/, file: REFERENCE_OBSERVER, text: '"webgl.getParameter"', label: "WebGL hook" },
    { statement: /\baudio, WebGPU\b/, file: REFERENCE_OBSERVER, text: '"audio.OfflineAudioContext.createOscillator"', label: "audio hook" },
    { statement: /\baudio, WebGPU\b/, file: FINGERPRINT_FILE, text: '"webgpu.requestAdapter"', label: "WebGPU hook" },
    { statement: /\bhigh-entropy client hints\b/, file: FINGERPRINT_FILE, text: '"clientHints.getHighEntropyValues"', label: "client hints hook" },
    { statement: /\bDOM font enumeration\b/, file: FINGERPRINT_FILE, text: '"fonts.check"', label: "font enumeration hook" },
    { statement: /\bpage-wide DOM observation\b/, file: FINGERPRINT_FILE, text: '"mutationObserver.observe"', label: "DOM observation hook" },
    { statement: /\bsession-replay scripts use, WebRTC\b/, file: REFERENCE_OBSERVER, text: '"webrtc.RTCPeerConnection.createOffer"', label: "WebRTC hook" },
    { statement: /\bscript writes to\s*(?:\{" "\}\s*)?<code>document\.cookie<\/code>/, file: FINGERPRINT_FILE, text: 'Object.defineProperty(Document.prototype, "cookie", {', label: "document.cookie hook" },
    // The beacon protocols decoded only at their own service's hosts.
    {
      statement: /\bThe other nine are recognized only\s+at their own service&apos;s hosts\b/,
      file: "lib/v3/google-beacon.ts",
      text: String.raw`if (!/(?:^|\.)(?:googleadservices\.com|doubleclick\.net|google\.com)$/.test(host)) return null;`,
      label: "Google Ads host boundary"
    },
    // These anchors identify the hosts. v3-core and v3-beacon-decoding
    // exercise endpoint boundaries and unrelated lookalike hosts.
    ...[
      'hostMatches(host, "clarity.ms")',
      'hostMatches(host, "mixpanel.com")',
      'hostMatches(host, "bat.bing.com")',
      'hostMatches(host, "ct.pinterest.com")',
      'hostMatches(host, "tr.snapchat.com")',
      'hostMatches(host, "linkedin.com")',
      'hostMatches(host, "analytics.twitter.com")',
      'hostMatches(host, "alb.reddit.com")',
      'hostMatches(host, "events.redditmedia.com")',
      'const adPath = googleAdsPathV3(host, path, input.method);',
      'host === "t.co"'
    ].map((text) => ({
      statement: /\bThe other nine are recognized only\s+at their own service&apos;s hosts\b/,
      file: BEACONS_FILE,
      text,
      label: "list of beacon protocols recognized only at their own service's hosts"
    })),
    // And the eight recognized by the shape of the request.
    ...[
      '(pathLower === "/cdn-cgi/zaraz/t" || pathLower === "/cdn-cgi/zaraz/t/") &&',
      'if (pathLower.endsWith("/g/collect") && params.get("v") === "2") {',
      'const pixelMethod = input.method === undefined || /^(?:GET|POST)$/i.test(input.method);',
      'if (pixelMethod && matchesEndpoint(pathLower, "/tr")) {',
      'if (!isMetaHost && !(query.get("ev")?.trim() && query.get("id")?.trim())) {',
      'const pixelPath = matchesEndpoint(pathLower, "/api/v2/pixel") ||',
      'if (pixelPath && (input.method === undefined || input.method.toUpperCase() === "POST")) {',
      'if (isTikTokHost || (rawName && (label !== CUSTOM_EVENT_LABEL || populatedString(rec.pixel_code)))) {',
      'if (/^\\/b\\/ss\\/[^/]+\\/\\d+(?:\\/|$)/.test(pathLower)) {',
      '(hostMatches(host, "segment.io") || hostMatches(host, "segment.com") || looksLikeJson(input.postData)) &&',
      'matchesEndpoint(pathLower, "/2/httpapi")',
      'const capture = matchesEndpoint(pathLower, "/e") || matchesEndpoint(pathLower, "/capture");'
    ].map((text) => ({
      statement: /\bEight of them \(GA4,\s+Meta, TikTok, Adobe, Segment, Amplitude, PostHog, and Cloudflare Zaraz\) are recognized by the shape of\s+the request\b/,
      file: BEACONS_FILE,
      text,
      label: "list of beacon protocols decoded at any host"
    })),
    {
      statement: /\beach third-party or aliased destination whose outgoing request carried the value\b/,
      file: KEYSTROKE_FILE,
      text: "const effectivelyThirdParty = candidate.thirdParty || Boolean(cnameTarget);",
      label: "typing-test destination rule"
    }
  ],
  claimedOnlyIf: [
    { statement: /\bscreen and hardware properties\b/i, file: FINGERPRINT_FILE, text: 'kind: "screen-hardware"', label: "screen and hardware detection" },
    { statement: /\bcompressed bodies up to 1 MiB\b/, file: CAPTURE_LIMITS_FILE, text: "export const MAX_TRANSIENT_BODY_CHARS = 1_048_576;", label: "1 MiB request body limit" }
  ],
  retracted: [
    { statement: /\bdecoded whether they go to a\s+third party or to a first-party host\b/, label: "claim that every listed beacon protocol is decoded at a first-party host" },
    { statement: /\bThey do share two lookups\b/, label: "count of lookups the visits share" },
    { statement: /\bthe fetched policy text\b/, label: "claim that comparison visits share the policy text" },
    { statement: /\bthree short pieces of\s+text\b/, label: "count of page text a report keeps" },
    { statement: /\bread from the browser at the end of each phase\b/, label: "claim that cookies are read after every phase" },
    { statement: /\bA site that refuses an automated browser is reported as a challenge or bot wall\b/, label: "claim that every refusal is reported as a bot wall" },
    { statement: /\beach destination the value reached\b/, label: "claim that the typing test sees delivery" },
    { statement: /\bwhich optional steps ran\b/, label: "claim that the conditions record which steps ran" },
    { statement: /\bno form is submitted\b/, label: "outcome the scanner does not control" },
    { statement: /\bby a weekly refresh\b/, label: "claim that the weekly run commits the corpus" },
    { statement: /\bstopping once six fields have accepted it\b/, label: "claim that the typing test keeps trying fields in a frame until six accept" },
    { statement: /\bfirst 64,000 characters of each request body\b/, label: "claim that a longer request body is checked in part" },
    { statement: /\bcome from a weekly scan run\b/, label: "claim that only the weekly run feeds the corpus" }
  ]
};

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

  // Each number the v3 part states is the scanner's own, beside its noun.
  assert.deepEqual(methodologyProblems(v3Part, METHODOLOGY_FACTS, readSource), []);
});

test("the methodology guard fires on a wrong number, an unbacked surface, and a retracted sentence", () => {
  const methodology = readFileSync(path.join(root, "app/methodology/page.tsx"), "utf8");
  const v3Part = methodology
    .slice(methodology.indexOf('id="v3-visit"'), methodology.indexOf('id="historical-scanner"'))
    .replace(/\s+/g, " ");
  assert.deepEqual(methodologyProblems(v3Part, METHODOLOGY_FACTS, readSource), []);

  // A number one digit longer is not the scanner's number.
  for (const [from, to] of [
    ["up to 20 seconds", "up to 120 seconds"],
    ["a 10-second navigation limit", "a 12-second navigation limit"],
    ["up to 250,000 characters", "up to 500,000 characters"],
    ["four more seconds", "six more seconds"],
    ["750 milliseconds", "500 milliseconds"],
    ["1.5 seconds for text under 3,000", "1.5 seconds for text under 2,000"],
    ["The other nine are recognized only", "The other nine are decoded only"],
    ["deadline of 45 seconds", "deadline of 145 seconds"],
    ["a final check within five seconds", "a final check within fifteen seconds"],
    ["Up to 500 cookies", "Up to 1,500 cookies"],
    ["up to 200 local", "up to 500 local"],
    ["200 session storage keys", "400 session storage keys"],
    ["50 IndexedDB databases", "70 IndexedDB databases"],
    ["50 Cache Storage caches", "60 Cache Storage caches"],
    ["1,500 field candidates", "1,501 field candidates"],
    ["1,500 elements for open shadow roots", "15,000 elements for open shadow roots"],
    ["it attempts at most six fields per visit, including failed entries", "it attempts at most sixteen fields per visit, including failed entries"],
    ["bodies of up to 64,000 bytes", "bodies of up to 164,000 bytes"],
    ["up to 200 outgoing frames", "up to 400 outgoing frames"],
    ["up to 200 more", "up to 400 more"]
  ]) {
    assert.ok(v3Part.includes(from), `the fixture expects the page to say ${from}`);
    assert.notDeepEqual(methodologyProblems(v3Part.replace(from, to), METHODOLOGY_FACTS, readSource), [], `${to} passed`);
  }
  // A surface named with no hook behind it.
  assert.equal(
    methodologyProblems(
      v3Part.replace("WebRTC, and attempted script writes", "WebRTC, screen and hardware properties, and attempted script writes"),
      METHODOLOGY_FACTS,
      readSource
    ).length,
    1
  );
  // A retracted sentence put back.
  assert.equal(
    methodologyProblems(`${v3Part} They do share two lookups made during the scan.`, METHODOLOGY_FACTS, readSource).length,
    1
  );
  // The scanner changes under a stated fact.
  const read = (file: string) =>
    file === TYPING_PHASE_FILE ? readSource(file)?.replace("maxFields: 6 - attempts", "maxFields: 8 - attempts") : readSource(file);
  assert.equal(methodologyProblems(v3Part, METHODOLOGY_FACTS, read).length, 1);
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

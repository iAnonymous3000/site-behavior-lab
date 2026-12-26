import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { COVERAGE_BOUNDARY_ENTRIES, coverageBoundaryMetadata } from "./detector-coverage-boundary";
import {
  DEFAULT_PUBLIC_SCAN_RATE_LIMIT_PER_DAY,
  DEFAULT_PUBLIC_SCAN_RATE_LIMIT_PER_MINUTE
} from "./edge-scan-gate";
import { NODE_SCANNER_METHODOLOGY_VERSION } from "./legacy-methodology";
import { MAX_POLICY_PDF_BYTES, MAX_POLICY_PDF_PAGES } from "./policy-pdf";
import {
  DEFAULT_PUBLIC_SCAN_PROXY_RESPONSE_BYTE_LIMIT,
  DEFAULT_PUBLIC_SCAN_PROXY_TRANSACTION_LIMIT,
  DEFAULT_PUBLIC_SCAN_PROXY_UNIQUE_TARGET_LIMIT,
  DEFAULT_PUBLIC_SCAN_PROXY_UPLOAD_BYTE_LIMIT
} from "./public-scan-proxy";
import { PUBLIC_STRING_POLICY_VERSION } from "./redact-scan-report-v1";
import {
  MAX_BODY_BYTES,
  MAX_CONCURRENT_SCANS,
  MAX_QUEUED_SCANS,
  QUEUE_TIMEOUT_MS,
  RATE_LIMIT_MAX,
  REPORT_PDF_RATE_LIMIT_MAX,
  REPORT_READ_RATE_LIMIT_MAX,
  clientKeyFromRequest
} from "./scan-limits";
import { NODE_SCAN_REPORT_V2_R2_METHODOLOGY_VERSION } from "./scan-report-v2-r2-producer-contract";
import { MAX_RECORDED_REQUESTS } from "./scan-runtime";
import { MAX_SCAN_DURATION_MS } from "./scan-deadlines";
import { V3_SINGLE_SCAN_DEADLINE_MS, V3_COMPARISON_SCAN_DEADLINE_MS } from "./v3/scan-deadlines";
import { V3_ARM_DEADLINE_MS } from "./v3/scanner/arm-deadline";
import { MAX_V3_REQUESTS } from "./v3/scanner/cdp-network";
import { SCROLL_DWELL_MS } from "./v3/scanner/scroll-phase";
import { INVESTIGATION_COST, INVESTIGATION_LIMITS } from "./v3/online/protocol";

const root = process.cwd();
const readme = readFileSync(path.join(root, "README.md"), "utf8");
const methodology = readFileSync(path.join(root, "app/methodology/page.tsx"), "utf8");

/**
 * The README is a published claim surface, so it gets the same treatment as the
 * report copy: assertions against the code, not against a snapshot of itself.
 *
 * An audit of all 515 lines found six false or overstated statements. Each test
 * below fails against the sentence that shipped. The shape matters as much as
 * the coverage: these assert that a named thing EXISTS and that a stated fact
 * re-derives from its source of truth. They deliberately avoid pinning exact
 * prose, which is how the About-footer and setUrlError guards ended up breaking
 * on refactors while missing the defects they existed to catch.
 */

test("the quick guide gives the current post-scroll wait", () => {
  const guide = readme.replace(/\s+/g, " ");
  const declared = /waits ([0-9]+(?:\.[0-9]+)?) seconds after the final scroll step\b/.exec(guide);
  assert.ok(declared, "missing scroll timing in the quick guide");
  assert.equal(Number(declared[1]) * 1_000, SCROLL_DWELL_MS);
});

/**
 * The README claimed the WAF and log-retention follow-ups were closed. Both
 * gates report open, because their canonical receipts are not committed. A
 * release-readiness claim in prose must not contradict the evaluator.
 */
test("the README never claims a release gate is closed while its receipt is absent", () => {
  const gateReceipts: Record<string, string> = {
    "waf-ceilings": "research/ops-evidence/waf-ceilings.json",
    "log-retention": "research/ops-evidence/log-retention.json",
    "egress-backstop": "research/ops-evidence/egress-backstop.json"
  };
  for (const [gate, receipt] of Object.entries(gateReceipts)) {
    if (existsSync(path.join(root, receipt))) continue;
    // The receipt is missing, so the gate is open. The README may DESCRIBE the
    // observation; it may not say the follow-up is closed or the gate is met.
    const closedClaim = new RegExp(
      `(close[sd]?|closes out|satisfie[sd]|meets?) the [^.]*${gate.replace("-", "[ -]")}`,
      "i"
    );
    assert.doesNotMatch(
      readme,
      closedClaim,
      `${receipt} does not exist, so the ${gate} gate is open and the README must not call it closed`
    );
  }
  // The specific sentence that shipped, kept as a named regression.
  assert.doesNotMatch(
    readme,
    /close the WAF and historical log-query follow-ups/,
    "this sentence claimed two open gates were closed"
  );
});

/**
 * Anchors cover a PREFIX. The log had 676 entries and three anchors, all for
 * the same head at 478, so 198 entries had no external time bound. The README
 * said heads carry anchors "covering the entries beneath them", which reads as
 * total coverage.
 */
test("the README describes transparency-log anchoring as a prefix while a gap exists", () => {
  const log = JSON.parse(readFileSync(path.join(root, "public/transparency-log.json"), "utf8")) as {
    entries: unknown[];
    anchors?: { entryCount: number }[];
  };
  const entryCount = log.entries.length;
  const anchored = Math.max(0, ...(log.anchors ?? []).map((anchor) => anchor.entryCount));
  if (anchored >= entryCount) return; // fully anchored: a total claim would be fair

  assert.match(
    readme,
    /anchors cover a prefix|most recently anchored head|no external time bound/i,
    `${entryCount - anchored} entries sit beyond the last anchor, so the README must say anchoring covers a prefix`
  );
});

/**
 * The anchoring workflow never wrote the published log. It submitted the head
 * to the calendars and pushed the proof to an automation/* proposal branch, so
 * the gap above the newest anchor closed only when a human merged a proposal.
 * The README and three docs said the gap closed at "the next anchoring run"
 * while two weekly runs passed, both proposals stayed open, and entries 932 to
 * 1026 carried no anchor in the published log.
 *
 * That workflow was removed in commit 2bffb6d1, and nothing opens a proposal
 * now: `npm run transparency:log:anchor` appends anchors to the local log and
 * asks the operator to commit it (lib/transparency-log-anchor-cli.ts). The gap
 * closes only when a maintainer anchors a later head and commits the result.
 */
test("published docs say an anchor reaches the log when a maintainer commits it, not by a run", () => {
  for (const file of ["README.md", "docs/limitations.md", "docs/verify-a-report.md", "docs/evidence-custody.md"]) {
    const document = readFileSync(path.join(root, file), "utf8");
    assert.doesNotMatch(
      document,
      /until the next (?:weekly )?anchoring run|head is anchored weekly/i,
      `${file} says a workflow run anchors the log, but the run only opens a proposal a human must merge`
    );
    assert.match(
      document,
      /anchors\s+a\s+later\s+head\s+and\s+commits\s+the\s+result/i,
      `${file} must say the unanchored gap closes when a maintainer anchors a later head and commits the result`
    );
    assert.doesNotMatch(
      document,
      /merges?[\s\S]{0,80}anchor\s+proposals?|anchor\s+proposals?[\s\S]{0,80}merged/i,
      `${file} says an anchor proposal closes the gap, but no workflow opens one since commit 2bffb6d1`
    );
  }
});

test("the report checking guide does not credit the attested run with the visit", () => {
  // For a CI-lane scan, one run visits the site and proposes the report and a
  // later run on main builds what is attested, so the attestation shows the
  // bytes, not the visit, and nothing in a sidecar records the lane.
  const guide = readFileSync(path.join(root, "docs/verify-a-report.md"), "utf8").replace(/\s+/g, " ");
  assert.ok(
    guide.includes(
      "The attestation shows CI built these bytes at this SHA. It does not show that the same run performed the visit: for CI-lane scans an earlier run visited the site and proposed the report, and a later run on main built what is attested."
    ),
    "the guide says the attested run did not perform the visit"
  );
  assert.doesNotMatch(guide, /the same run performed the visit;|the receipt states which lane produced it/i, "the guide no longer credits one run with both");
});

/**
 * The catalog page publishes both kinds of boundary entry: test-enforced and
 * review-only. The README said the blind spots are published "with the test
 * that keeps each claim honest", implying every entry is enforced. It is 10 of
 * 17.
 */
test("the README does not imply every coverage-boundary entry is test-enforced", () => {
  const enforced = coverageBoundaryMetadata.checkedClaims;
  const total = COVERAGE_BOUNDARY_ENTRIES.length;
  assert.ok(enforced < total, "if every entry became enforced, this guard and the README copy should be revisited");

  assert.doesNotMatch(
    readme,
    /blind spots are published on the\s*\[catalog page\]\([^)]*\) with the test that keeps each\s*claim honest/,
    `only ${enforced} of ${total} entries are test-enforced, so "the test that keeps each claim honest" overstates`
  );
  assert.match(
    readme,
    /whether a test enforces it against the scanner source or it rests on review/,
    "the README must distinguish enforced entries from reviewed ones"
  );
});

/**
 * Every header the scan gate actually accepts must be listed, or an operator
 * locking down a deployment will not know a third one opens it.
 */
test("the README lists every header that satisfies the scan access token", () => {
  const gate = readFileSync(path.join(root, "lib/scan-token.ts"), "utf8");
  const headers = [...gate.matchAll(/["'`](x-[a-z0-9-]*(?:token|access)[a-z0-9-]*)["'`]/gi)].map((m) =>
    m[1].toLowerCase()
  );
  const unique = [...new Set(headers)];
  assert.ok(unique.length > 0, "no access header literals found; this guard is not testing anything");
  for (const header of unique) {
    assert.ok(
      readme.toLowerCase().includes(header),
      `lib/scan-token.ts accepts ${header} but the README does not mention it`
    );
  }
});

/**
 * The README and docs/limitations.md name the public-string policy that governs
 * what a saved report may publish. A narrowing moves that name, so a document
 * left on the old one would describe rules the sanitizer no longer applies.
 */
test("published docs name the current public-string policy and no other", () => {
  for (const file of ["README.md", "docs/limitations.md"]) {
    const text = readFileSync(path.join(root, file), "utf8");
    const named = [...new Set(text.match(/public-string-policy-v\d+/g) ?? [])];
    assert.deepEqual(named, [PUBLIC_STRING_POLICY_VERSION], `${file} must name ${PUBLIC_STRING_POLICY_VERSION}`);
  }
});

/**
 * The methodology identity enumerated five suffixes while the producer emitted
 * eight. A reader comparing a report's provenance against the README would
 * conclude their report was malformed.
 *
 * docs/limitations.md restates the same enumeration and later omitted
 * active-probe and auxiliary-context-block while this guard, run on the README
 * alone, stayed green. Its earlier form could not have caught that anywhere:
 * the window ran from 600 characters before `provenance.methodologyVersion` to
 * the END of the file, and any one word of a component satisfied it, so
 * "active" further down and "context" from the quoted base's
 * shields-request-context covered both missing components. Each enumeration
 * is now only the text between the quoted base methodology and
 * `provenance.methodologyVersion`, and every alphabetic word of every emitted
 * component must appear there in order. Components come from the runtime
 * constant, so the interpolated taxonomy version and consent-r2-v4 count too.
 */
const METHODOLOGY_ENUMERATION_DOCUMENTS = ["README.md", "docs/limitations.md"] as const;

function r2MethodologyComponents(): string[] {
  const prefix = `${NODE_SCANNER_METHODOLOGY_VERSION}+`;
  assert.ok(
    NODE_SCAN_REPORT_V2_R2_METHODOLOGY_VERSION.startsWith(prefix),
    "the r2 methodology no longer extends the Node base; revisit how the docs describe it"
  );
  return NODE_SCAN_REPORT_V2_R2_METHODOLOGY_VERSION.slice(prefix.length).split("+");
}

function methodologyEnumeration(document: string): string {
  const base = `\`${NODE_SCANNER_METHODOLOGY_VERSION}\``;
  const from = document.indexOf(base);
  if (from < 0) return "";
  const end = document.indexOf("provenance.methodologyVersion", from);
  return end < 0 ? "" : document.slice(from + base.length, end);
}

function unnamedMethodologyComponents(enumeration: string): string[] {
  return r2MethodologyComponents().filter((component) => {
    // Prose writes consent-r2-v4 as "consent" and may write the taxonomy as
    // "ServiceRole-taxonomy": digit-bearing segments are qualifiers, and the
    // remaining words may be joined by a hyphen, whitespace, or nothing.
    const words = component
      .replace(/-v\d+$/, "")
      .split("-")
      .filter((segment) => /^[a-z]+$/.test(segment));
    return words.length === 0 || !new RegExp(words.join("[\\s-]*"), "i").test(enumeration);
  });
}

test("the README and docs/limitations.md enumerate every methodology component the r2 producer emits", () => {
  const components = r2MethodologyComponents();
  assert.ok(
    components.length > 1 && components.every((component) => /^[a-z][a-z0-9-]*-v\d+$/.test(component)),
    `unexpected r2 methodology components: ${components.join(", ")}`
  );
  for (const file of METHODOLOGY_ENUMERATION_DOCUMENTS) {
    const enumeration = methodologyEnumeration(readFileSync(path.join(root, file), "utf8"));
    assert.ok(
      enumeration.length > 0,
      `${file} must quote the base methodology and then name provenance.methodologyVersion`
    );
    assert.ok(
      enumeration.length < 600,
      `${file}: ${enumeration.length} characters separate the quoted base from provenance.methodologyVersion, so they are no longer one enumeration`
    );
    assert.deepEqual(
      unnamedMethodologyComponents(enumeration),
      [],
      `${file}'s methodology enumeration omits components the r2 producer emits`
    );
  }
});

/**
 * The scanner returns before adding a typed-field warning when no field took
 * the sentinel. Once at least one field took it, both the ordinary path and
 * the failure/timeout paths preserve the live count. Published explanations
 * must therefore describe a conditional disclosure, not promise a count in
 * every report.
 */
test("published interaction copy matches the scanner's conditional typed-field disclosure", () => {
  const scanner = readFileSync(path.join(root, "lib/scanner.ts"), "utf8");
  const zeroFieldReturn = scanner.indexOf("if (typed.count === 0)");
  const ordinaryDisclosure = scanner.indexOf(
    "addKeystrokeProbeDisclosure(warnings, typed.count);",
    zeroFieldReturn
  );
  assert.ok(zeroFieldReturn >= 0, "the scanner's zero-field branch was not found");
  assert.ok(
    ordinaryDisclosure > zeroFieldReturn,
    "the scanner must return the zero-field outcome before adding the ordinary typed-field disclosure"
  );
  assert.match(
    scanner,
    /typedFieldCount\s*>\s*0[\s\S]{0,160}addKeystrokeProbeDisclosure\(warnings,\s*keystrokeProbeLifecycle\.typedFieldCount\)/,
    "a timed-out probe must preserve the count after at least one field accepted the sentinel"
  );

  for (const [label, document] of [
    ["README", readme],
    ["methodology page", methodology]
  ] as const) {
    assert.doesNotMatch(
      document,
      /every report discloses (?:exactly what was typed|how many fields were typed)/i,
      `${label} must not promise a typed-field count in reports where the probe had no accepted field`
    );
    assert.match(
      document,
      /at least one field accepts?|at least one field accepted/i,
      `${label} must scope the count to visits where a field accepted the synthetic value`
    );
    assert.match(
      document,
      /no field accepted[\s\S]{0,100}no (?:such statement|typed-field count)/i,
      `${label} must disclose that a zero-accepted-field visit carries no count`
    );
  }
});

/**
 * Every path and npm script the README names must exist. Two npm scripts were
 * deleted as dead code in the same session this guard was written, and the
 * check that they were undocumented was scoped to the removal rather than to
 * the whole README.
 */
test("every repository path and npm script the README names exists", () => {
  const scripts = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).scripts as Record<
    string,
    string
  >;

  const named = [...readme.matchAll(/`npm run ([a-z0-9:_-]+)`/g)].map((m) => m[1]);
  for (const script of [...new Set(named)]) {
    assert.ok(scripts[script], `README documents \`npm run ${script}\` but package.json has no such script`);
  }

  // Backticked repo paths: lib/x.ts, docs/y.md, scripts/z.mjs, public/w.json.
  // A path named while describing something RETIRED is history, not a claim
  // that the file exists. README:418 names cloudflare/worker.ts precisely to
  // say it was deleted, which is true and must stay sayable.
  const retired = /retired|deleted|removed|used to ship|no longer/i;
  const paths = [...readme.matchAll(/`((?:lib|docs|scripts|public|app|cloudflare|research)\/[A-Za-z0-9._/-]+)`/g)]
    .filter((m) => {
      const around = readme.slice(Math.max(0, m.index! - 260), m.index! + 260);
      return !retired.test(around);
    })
    .map((m) => m[1]);
  const missing = [...new Set(paths)].filter((relative) => !existsSync(path.join(root, relative)));
  assert.deepEqual(missing, [], `the README names paths that do not exist: ${missing.join(", ")}`);
});

/**
 * The limits table restates the scanner's constants, and nothing held it to
 * them. It listed no scan limit for the Node scanner at all, bounded a visit
 * at numbers an after-scrolling check exceeds, and called limits "per client"
 * that every caller shares until the proxy setting is on. Each row is found by
 * its label and must carry the value the code enforces, so a constant that
 * moves fails here instead of leaving a self-hoster sizing against a stale
 * number.
 */
function readmeLimitsSection(): string {
  const from = readme.indexOf("## Limits you should know before depending on it");
  const to = readme.indexOf("**No longer run.**", from);
  assert.ok(from >= 0 && to > from, "the README no longer has its limits section");
  return readme.slice(from, to);
}

function readmeLimitsTable(): Map<string, string> {
  const rows = new Map<string, string>();
  for (const line of readmeLimitsSection().split("\n")) {
    const cells = /^\|([^|]+)\|([^|]+)\|$/.exec(line.trim());
    if (!cells || /^-+$/.test(cells[1].trim()) || cells[1].trim() === "Bound") continue;
    assert.ok(!rows.has(cells[1].trim()), `duplicate README limit ${cells[1]}`);
    rows.set(cells[1].trim(), cells[2].trim());
  }
  return rows;
}

test("the README limits table carries the bounds the Node scanner enforces", () => {
  const rows = readmeLimitsTable();
  const value = (label: RegExp): string => {
    const found = [...rows].filter(([bound]) => label.test(bound));
    assert.equal(found.length, 1, `the README limits table must have exactly one row matching ${label}`);
    rows.delete(found[0][0]);
    return found[0][1];
  };
  const count = (n: number) => n.toLocaleString("en-US");
  const mebibytes = (bytes: number) => `${bytes / (1024 * 1024)} MiB`;
  const seconds = (ms: number) => `${ms / 1_000} s`;

  const legacy = readFileSync(path.join(root, "lib/scanner.ts"), "utf8");
  const current = readFileSync(path.join(root, "lib/v3/scanner/run-arm.ts"), "utf8");
  assert.match(legacy, /const NAVIGATION_TIMEOUT_MS = 30_000;/);
  assert.match(current, /const navTimeoutMs = options\.navigationTimeoutMs \?\? 20_000;/);
  assert.equal(MAX_SCAN_DURATION_MS, V3_ARM_DEADLINE_MS);
  assert.equal(
    value(/^Scan duration, per visit$/),
    `${seconds(V3_ARM_DEADLINE_MS)} (navigation 20 s in a v3 visit, 30 s in the historical v1/v2 scanner)`
  );
  assert.equal(
    value(/^Whole v3 scan, including any browser retry$/),
    `${seconds(V3_SINGLE_SCAN_DEADLINE_MS)} without comparisons, ${seconds(V3_COMPARISON_SCAN_DEADLINE_MS)} with comparisons`
  );
  assert.equal(
    value(/^Recorded requests, per visit$/),
    `${count(MAX_RECORDED_REQUESTS)} in the historical v1/v2 scanner; ${count(MAX_V3_REQUESTS)} in a v3 visit`
  );
  assert.equal(
    value(/^Proxy transactions \/ unique targets, per v3 scan \(per visit in the historical v1\/v2 scanner\)$/),
    `${count(DEFAULT_PUBLIC_SCAN_PROXY_TRANSACTION_LIMIT)} / ${count(DEFAULT_PUBLIC_SCAN_PROXY_UNIQUE_TARGET_LIMIT)}`
  );
  assert.equal(
    value(/^Response bytes \/ upload bytes through the proxy, per v3 scan \(per visit in the historical v1\/v2 scanner\)$/),
    `${mebibytes(DEFAULT_PUBLIC_SCAN_PROXY_RESPONSE_BYTE_LIMIT)} / ${mebibytes(DEFAULT_PUBLIC_SCAN_PROXY_UPLOAD_BYTE_LIMIT)}`
  );
  assert.equal(
    value(/^Concurrent scans per Node process, queued waiters, queue wait$/),
    `${MAX_CONCURRENT_SCANS}, ${MAX_QUEUED_SCANS}, ${seconds(QUEUE_TIMEOUT_MS)}`
  );
  // The async job queue ran only behind the retired POST /api/scan route.
  assert.equal([...rows.keys()].filter((bound) => /^Async job queue/.test(bound)).length, 0, "the README lists the retired async job queue again");
  assert.equal(value(/^Scan request body$/), `${MAX_BODY_BYTES / 1024} KiB`);
  assert.ok(
    value(/^Report JSON reads, PDF renders, per client per minute$/).startsWith(
      `${REPORT_READ_RATE_LIMIT_MAX}, ${REPORT_PDF_RATE_LIMIT_MAX} `
    )
  );
  assert.equal(
    value(/^Privacy-policy PDF, historical v1\/v2 scanner only \(a v3 visit reads the policy page's text\)$/),
    `${mebibytes(MAX_POLICY_PDF_BYTES)}, ${MAX_POLICY_PDF_PAGES} pages`
  );
  assert.match(
    value(/^Public instance, per client/),
    new RegExp(
      `^${DEFAULT_PUBLIC_SCAN_RATE_LIMIT_PER_MINUTE} scan(?: token)?s per minute, ${DEFAULT_PUBLIC_SCAN_RATE_LIMIT_PER_DAY} per day;`
    )
  );

  const { clientDay, clientMinutes, worldDay } = INVESTIGATION_LIMITS;
  assert.equal(
    value(/^Public online investigation/),
    `${INVESTIGATION_COST} shared tokens per start, ${clientDay} starts per client per rolling day at least ${clientMinutes} minutes apart, ${worldDay} starts per rolling day overall`
  );

  // The Node scanner's own scan limit was the one bound with no row.
  assert.ok(
    value(/^Scan tokens, per client per minute$/).startsWith(`${RATE_LIMIT_MAX};`),
    `the Node scanner admits ${RATE_LIMIT_MAX} scan tokens per client per minute, and the table must say so`
  );
  assert.deepEqual([...rows.keys()], [], "every limit in the README needs a check");
});

test("the README says the Node scanner's per-client limits are shared until proxy trust is on", () => {
  const variable = "SITE_BEHAVIOR_LAB_TRUST_PROXY_HEADERS";
  const saved = process.env[variable];
  delete process.env[variable];
  try {
    const caller = (address: string) =>
      clientKeyFromRequest(
        new Request("http://127.0.0.1/api/scan", { method: "POST", headers: { "x-forwarded-for": address } })
      );
    // Re-derive the behavior: two different callers are one rate-limit client.
    assert.equal(caller("203.0.113.9"), caller("198.51.100.7"));
  } finally {
    if (saved === undefined) delete process.env[variable];
    else process.env[variable] = saved;
  }
  assert.ok(
    readmeLimitsSection().includes(variable),
    "every caller shares one bucket by default, so the limits section must name the setting that separates them"
  );
});

test("the methodology guard detects omitted components in the old limitations text", () => {
  // The enumeration docs/limitations.md shipped with: nine components, two of
  // them abbreviated, and no active-probe or auxiliary-context-block.
  const shippedLimitations =
    " base methodology (production r2 reports record the full extended identity, this base plus the phase-kernel, boundary-state, consent, budget, proxy-traffic, service-worker-block, accountability, ServiceRole-taxonomy, and GPC worker-application suffixes, in `";
  const unnamed = unnamedMethodologyComponents(shippedLimitations);
  assert.ok(unnamed.includes("active-probe-v3"), "the shipped limitations enumeration omitted active-probe");
  assert.ok(
    unnamed.includes("auxiliary-context-block-v1"),
    "the shipped limitations enumeration omitted auxiliary-context-block"
  );
});

/**
 * The README and RELEASE.md say that a tagged release builds from source only
 * for the life of its browser, that the current release is built after that,
 * and that nothing skips the check. Each part is a fact about another file.
 * They are held here, so the two paragraphs fail together with those facts
 * instead of going quietly false.
 */
test("the README and RELEASE.md say a tagged release builds from source for the life of its browser, and the build has no switch for it", () => {
  const paragraph = (file: string, from: string, to: string): string => {
    const text = readFileSync(path.join(root, file), "utf8").replace(/\s+/g, " ");
    const start = text.indexOf(from);
    const end = text.indexOf(to, start);
    assert.ok(start >= 0 && end > start, `${file} no longer carries its paragraph on building a tagged release`);
    return text.slice(start, end + to.length);
  };
  const inReadme = paragraph("README.md", "Build a tagged release from source only during the life of its browser.", "states the rule.");
  const inRelease = paragraph(
    "RELEASE.md",
    "A tag does not claim that its revision can be built from source for ever.",
    "do not carry the check."
  );
  for (const [file, text] of [["README.md", inReadme], ["RELEASE.md", inRelease]] as const) {
    assert.ok(text.includes("`lib/scan-browser-hsts-preload.test.ts`"), `${file} must name the test that fails`);
    assert.match(text, /70 days after/, `${file} must give the browser's 70 days`);
    assert.match(text, /build the current release/, `${file} must say what to build afterwards`);
    assert.ok(text.includes("no build argument or setting skips the check"), `${file} must say there is no override`);
    assert.ok(
      text.includes("`node scripts/chromium-hsts-preload-cutoff.mjs`"),
      `${file} must point at the command that prints the estimate`
    );
  }
  // The README's short form says the same, and leaves out nothing that makes
  // the rest of it true.
  for (const claim of [
    "A plain image build runs the unit suite",
    "the `Dockerfile` has no override",
    "Any Docker build can replace a stage from outside the `Dockerfile`; hosted CI does so in one way only.",
    "without running the suite a second time",
    "that build still runs the HSTS test",
    "the image is attested only if every one of those jobs passed"
  ]) {
    assert.ok(inReadme.includes(claim), `README.md must say: ${claim}`);
  }
  // RELEASE.md says what hosted CI does instead of running the suite in the
  // image build, and that the deployable image still waits for that suite.
  for (const claim of [
    "A plain image build runs the unit suite",
    "The `Dockerfile` has no override, by the owner's decision",
    "Hosted CI does that in one way only",
    "named by its digest, without running the suite a second time",
    "That build still runs the HSTS test",
    "only if every one of those jobs passed on that source image"
  ]) {
    assert.ok(inRelease.includes(claim), `RELEASE.md must say: ${claim}`);
  }
  // The cutoff is pointed at, never written: it moves with every toolchain
  // epoch. The two dates allowed are history: the day the test file arrived,
  // then expecting the list not applied, and the day its expectation became
  // the one that fails an old browser.
  const dates = (text: string) => text.match(/\b20\d\d-\d\d-\d\d\b/g) ?? [];
  assert.deepEqual(dates(inReadme), []);
  assert.deepEqual(dates(inRelease), ["2026-11-03", "2026-11-04"]);
  // The build-times file holds tag commit times, and RELEASE.md must not call
  // them more than that.
  assert.match(inRelease, /records the commit time of each browser's version tag, which is taken as its build time on an assumption/);

  // The image build runs the whole unit suite, with no condition on it and no
  // build argument that names it.
  const dockerfile = readFileSync(path.join(root, "Dockerfile"), "utf8");
  assert.match(dockerfile, /^RUN npm run check && /m);
  // A build argument is suspect when one whole word of its NAME, split on
  // underscores, is one of these. Matching the letters anywhere on the line
  // would fail an innocent argument such as an ATTESTATION digest or a value
  // of "latest".
  const checkSwitch = /^ARG\s+(?:[A-Z0-9]+_)*(?:SKIP|HSTS|CHECKS?|TESTS?)(?:_[A-Z0-9]+)*\s*(?:=|$)/im;
  for (const innocent of ['ARG ATTESTATION_BUNDLE=""', "ARG BASE_IMAGE=node:latest", 'ARG CHECKSUM=""', "ARG CONTEST=1"]) {
    assert.doesNotMatch(innocent, checkSwitch, innocent);
  }
  for (const suspect of ['ARG SKIP_CHECK=""', "ARG RUN_TESTS=0", "ARG HSTS_PROBE=off", "arg skip_unit_test", "ARG TEST"]) {
    assert.match(suspect, checkSwitch, suspect);
  }
  assert.doesNotMatch(dockerfile, checkSwitch);
  const scripts = (JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { scripts: Record<string, string> })
    .scripts;
  assert.match(scripts.check, /(?:^| )npm run test:unit(?: |$)/);
  assert.ok(scripts["test:unit"].includes(".unit-test-dist/lib/*.test.js"), "the unit suite runs every lib test");

  // The test is one of them, expects the list applied, and reads nothing that
  // could turn it off.
  const probe = readFileSync(path.join(root, "lib", "scan-browser-hsts-preload.test.ts"), "utf8");
  assert.match(probe, /^const PRELOAD_APPLIED = true;$/m);
  assert.doesNotMatch(probe, /process\.env|\bskip\b|\btodo\b/);
  // The two files the paragraphs point at for the estimate.
  for (const file of ["scripts/chromium-hsts-preload-cutoff.mjs", "scripts/chromium-build-times.json", "docs/toolchain-epoch.md"]) {
    assert.ok(existsSync(path.join(root, file)), `${file} is named by the paragraphs and must exist`);
  }
});

test("the scan job model says how long each store keeps a job, store by store", () => {
  // The registry stops answering at 75 minutes but deletes its rows only at an
  // admission or at a status or cancel request for a job the container no
  // longer holds, so "for 75 minutes" and "at most 75 minutes" overstated it.
  const model = readFileSync(path.join(root, "docs/scan-job-model.md"), "utf8").replace(/\s+/g, " ");
  for (const sentence of [
    "the front Worker keeps the job ID, separate report ID, run count, and admission timestamp in Durable Object SQLite and answers from them for 75 minutes. It deletes expired rows at the next admission, or at the next status or cancel request for a job the container no longer holds; a period with neither keeps them, up to the registry's 500-row bound, until one comes.",
    "Terminal job metadata in the Node process, and Phase 2's durable rows, are deleted once 75 minutes from admission have passed: the Node process by a timer, Phase 2 by a wake scheduled for that time. The IDs-only registry's capability linkage stops answering after 75 minutes but is deleted only at the next admission, or at the next status or cancel request for a job the container no longer holds; a period with neither keeps it, up to its 500-row bound. Sensitive active payload ciphertext is deleted on every terminal outcome and is also hard-bounded by that window.",
    "TTL 75 minutes (job max age + expired retention), pruned on write and at a status or cancel request for a job the container no longer holds, hard row cap with oldest-first eviction."
  ]) {
    assert.ok(model.includes(sentence), `the scan job model states: ${sentence.slice(0, 60)}`);
  }
  assert.doesNotMatch(model, /Durable Object SQLite for 75 minutes|retained for at most 75 minutes from admission|pruned on write, hard row cap/, "no store is said to be kept for exactly or at most 75 minutes");
});

/** The number of lines of `text` that hold `sentence` whole, so a sentence broken across lines counts 0. */
function linesHolding(text: string, sentence: string): number {
  return text.split("\n").filter((line) => line.includes(sentence)).length;
}

test("the limitations say the policy check reads one sentence at a time", () => {
  // The policy matcher classes each sentence alone, so a limit stated in a
  // neighbouring sentence is not applied to a matched statement.
  const limitations = readFileSync(path.join(root, "docs/limitations.md"), "utf8");
  const sentence =
    "The check also reads one sentence at a time: a limit stated in the sentence before or after a matched statement, such as a notice that applies only to job applicants, is not applied, so a limited statement can be compared as if it were unconditional.";
  assert.equal(limitations.split(sentence).length, 2, "the limitations state the sentence once");
  assert.equal(linesHolding(limitations, sentence), 1, "the sentence is unbroken on one line");
  assert.ok(limitations.includes(`never legal conclusions. ${sentence}`), "it follows the policy check's paragraph");
});

test("the limitations say a heading without end punctuation joins the next policy sentence", () => {
  // The policy matcher collapses whitespace before it splits, and the page
  // collector adds no sentence end at an element edge, so a heading or list
  // item with no end mark is read as part of the sentence after it.
  const limitations = readFileSync(path.join(root, "docs/limitations.md"), "utf8");
  const sentence =
    "The check also ends a sentence only after a period, question mark, or exclamation mark, so a heading or list item without one is read as part of the sentence after it: its words can appear in the quote and can change whether that statement matches.";
  assert.equal(limitations.split(sentence).length, 2, "the limitations state the sentence once");
  assert.equal(linesHolding(limitations, sentence), 1, "the sentence is unbroken on one line");
  assert.ok(limitations.includes(`as if it were unconditional. ${sentence}`), "it follows the one-sentence-at-a-time sentence");
});

test("the limitations do not say a v1 report with no method token missed worker fingerprinting", () => {
  // A v1 report that records no methodology token does not say which
  // fingerprint surface it observed, so the limitations may not file it with
  // the reports known to predate OffscreenCanvas and worker observation.
  const limitations = readFileSync(path.join(root, "docs/limitations.md"), "utf8");
  const older =
    "and its fingerprint event counts omit that work.";
  const sentence =
    "A v1 report that records no token does not say whether it observed that work, so it may read quiet, and its counts may omit that work, in the same way.";
  assert.equal(limitations.split(sentence).length, 2, "the limitations state the sentence once");
  assert.equal(linesHolding(limitations, sentence), 1, "the sentence is unbroken on one line");
  assert.ok(limitations.includes(`${older} ${sentence}`), "it follows the sentence on older reports");
  const documents = ["README.md", ...readdirRecursive(path.join(root, "docs")).map((file) => path.relative(root, file))];
  for (const file of documents.filter((name) => name.endsWith(".md"))) {
    assert.ok(
      !readFileSync(path.join(root, file), "utf8").includes("(or that records no token)"),
      `${file} files a report with no token with the older reports`
    );
  }
});

function readdirRecursive(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? readdirRecursive(path.join(dir, entry.name)) : [path.join(dir, entry.name)]
  );
}

/**
 * The README names the toolchain twice, in Quick start and in Run it locally.
 * Only CONTRIBUTING.md was held to package.json, so a pin could move and
 * leave either README line telling a reader to install the previous Node.
 * The Quick start line was written at 24.14.1 on the day the pin moved to
 * 26.14.0, and nothing would have said so.
 *
 * The first version of this guard read only "Node.js X.Y.Z" and "npm X.Y.Z",
 * so "Node 24.14.1", "Node.js v24.14.1" or "npm@10.9.0" passed it. Every
 * spelling is read now. A version may name less than the pin ("Node 26",
 * "Node.js 26.15") where it agrees with the pin as far as it goes; a range
 * ("Node >= 22") is not the pin and is refused.
 */
const TOOLCHAIN_VERSION_SPELLINGS = {
  node: /\bnode(?:\.?js)?(?:\s+version)?[\s:@]*(>=|<=|>|<|=|\^|~|≥)?\s*v?(\d+(?:\.\d+){0,2})\b/gi,
  npm: /\bnpm(?:\s+version)?[\s:@]*(>=|<=|>|<|=|\^|~|≥)?\s*v?(\d+(?:\.\d+){0,2})\b/gi
} as const;

function statedToolchainVersions(text: string, tool: keyof typeof TOOLCHAIN_VERSION_SPELLINGS) {
  return [...text.matchAll(TOOLCHAIN_VERSION_SPELLINGS[tool])].map((match) => ({
    text: match[0],
    range: match[1] !== undefined,
    version: match[2]
  }));
}

function versionsDisagreeingWithPin(text: string, tool: keyof typeof TOOLCHAIN_VERSION_SPELLINGS, pin: string) {
  return statedToolchainVersions(text, tool)
    .filter(({ range, version }) => range || !(version === pin || pin.startsWith(`${version}.`)))
    .map(({ text: stated }) => stated);
}

test("the README version reader sees every spelling of a Node or npm version", () => {
  const stale = [
    "Use Node 24.14.1.",
    "Use Node.js v24.14.1.",
    "Use node v24.",
    "Use Nodejs 24.14.",
    "Use Node version 24.14.1.",
    "FROM node:24.14.1-slim",
    "Use Node >= 22.",
    "Use Node 26.14.0."
  ];
  for (const line of stale) {
    assert.equal(versionsDisagreeingWithPin(line, "node", "26.15.0").length, 1, `the reader misses "${line}"`);
  }
  for (const line of ["Use npm 10.9.0.", "Use npm v10.9.0.", "packageManager npm@10.9.0", "Use npm 11.22.", "Use npm ^11."]) {
    assert.equal(versionsDisagreeingWithPin(line, "npm", "11.21.3").length, 1, `the reader misses "${line}"`);
  }
  const agreeing = "Use Node.js 26.15.0, Node 26, node v26.15 and npm 11.21.3, npm@11.21.3 or npm 11.";
  assert.deepEqual(versionsDisagreeingWithPin(agreeing, "node", "26.15.0"), []);
  assert.deepEqual(versionsDisagreeingWithPin(agreeing, "npm", "11.21.3"), []);
  assert.equal(statedToolchainVersions(agreeing, "node").length, 3);
  assert.equal(statedToolchainVersions(agreeing, "npm").length, 3);
  // Commands and paths are not versions.
  assert.deepEqual(statedToolchainVersions("node scripts/seed-v3-corpus.mjs, node_modules, npm run test:unit", "node"), []);
  assert.deepEqual(statedToolchainVersions("npm ci, npm run build:pages", "npm"), []);
});

test("every Node.js and npm version the README states is the pinned one", () => {
  const engines = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).engines as {
    node: string;
    npm: string;
  };
  assert.match(engines.node, /^\d+\.\d+\.\d+$/, "package.json no longer pins an exact Node version");
  assert.match(engines.npm, /^\d+\.\d+\.\d+$/, "package.json no longer pins an exact npm version");

  // If the README stops stating the exact pins, the comparison below passes on nothing.
  const exactNode = statedToolchainVersions(readme, "node").filter(({ range, version }) => !range && version === engines.node);
  const exactNpm = statedToolchainVersions(readme, "npm").filter(({ range, version }) => !range && version === engines.npm);
  assert.ok(exactNode.length >= 2, "the README no longer states the Node version in both places");
  assert.ok(exactNpm.length >= 2, "the README no longer states the npm version in both places");
  assert.deepEqual(
    versionsDisagreeingWithPin(readme, "node", engines.node),
    [],
    "the README states a Node version package.json does not pin"
  );
  assert.deepEqual(
    versionsDisagreeingWithPin(readme, "npm", engines.npm),
    [],
    "the README states an npm version package.json does not pin"
  );
});

test("the corrections ledger's invariants say a clarification never lifts a correction", () => {
  // The ledger model keeps a disposition that is not active standing once
  // published; a later active event is a clarification beside it.
  const ledger = readFileSync(path.join(root, "docs/corrections-ledger.md"), "utf8");
  const item =
    "- A disposition that is not active stands once published. A later active event may sit beside it as a clarification and never lifts it.";
  assert.equal(ledger.split(item).length, 2, "the invariants state the item once");
  assert.ok(
    ledger.includes(
      `- Never edit or delete a published event. Append a new event and set\n  supersedesEventId when a prior disposition needs qualification.\n${item}\n`
    ),
    "the item follows the append-only item"
  );
});

// Restart-safe jobs, scheduled rescans and container sharding ran only on the
// retired POST /api/scan route and its private Node routes.
// lib/retired-scan-api.test.ts ties these sentences to the code that keeps
// them unreachable.
test("the README and the job design notes say the retired job features no longer run", () => {
  const flat = (text: string) => text.replace(/\s+/g, " ");
  const documents: Array<[string, string, readonly string[], readonly string[]]> = [
    [
      "README.md",
      flat(readme),
      [
        "**No longer run.** Durable (restart-safe) scan jobs were admitted through the retired `POST /api/scan` route, and encrypted scheduled rescans were created at `/api/watches`. Both ran through private Node routes removed with that route, so neither runs.",
        "Container sharding routed only those jobs, so it has nothing to route.",
        "The reference deployment keeps their flags committed at `0`."
      ],
      ["are implemented behind flags", "**Off in the reference deployment.**", "the allowed origin, and async scans.", "depended on the retired `POST /api/scan` route and its private routes"]
    ],
    [
      "docs/encrypted-watches.md",
      flat(readFileSync(path.join(root, "docs/encrypted-watches.md"), "utf8")),
      [
        "Encrypted watches no longer run.",
        "No feature flag can create a new watch.",
        "A valid creation request can recover an existing watch by capability.",
        "Reading or deleting a watch with its capability still answers while the flag is off."
      ],
      ["ships the storage, scheduling, private preparation, health, and API foundation", "Do not activate production until durable jobs"]
    ],
    [
      "docs/scan-job-model.md",
      flat(readFileSync(path.join(root, "docs/scan-job-model.md"), "utf8")),
      [
        "**Status: retired.**",
        "so none of it runs.",
        "This section described the implementation before the routes were removed; none of it runs now",
        "Since the retirement, every admission, status, and cancel request on these routes is answered with `410` before it reaches the registry, so rows written before 2026-11-26 have no deletion trigger left."
      ],
      []
    ]
  ];
  for (const [file, text, says, retracted] of documents) {
    for (const sentence of says) assert.ok(text.includes(sentence), `${file} no longer says: ${sentence}`);
    for (const sentence of retracted) assert.ok(!text.includes(sentence), `${file} says again: ${sentence}`);
  }
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { isPublicIpAddress } from "./ip-safety";
import { normalizeScanUrl } from "./scan-prefill";
import { shieldsFilterMatchDetail, type ShieldsRunMeasurement } from "./report-insights";
import { assertOrdered, requireIndex, sliceBetween, sliceToNext } from "./source-markers";

/**
 * Regression guards for the 12 Aug serious-use audit.
 *
 * Each test below fails against the code as it shipped. They live together
 * because the findings share one shape: the scanner said something about a
 * visit that the visit did not support, or acted on a site in a way the
 * project does not claim to.
 */

const root = process.cwd();

function source(file: string): string {
  return readFileSync(path.join(root, file), "utf8");
}

test("a URL carrying credentials is refused in the browser, before any request", () => {
  // The server rejects these too, but by then the password is already in the
  // POST body and can reach a WAF or an access log.
  for (const value of [
    "https://user:pass@example.com/path?token=secret",
    "user:pass@example.com/path",
    "https://user@example.com/",
    "https://:pass@example.com/"
  ]) {
    assert.equal(normalizeScanUrl(value), null, `${value} must not normalize into a scannable URL`);
  }

  // The stripping this boundary already did must still work, and a plain URL
  // must not be mistaken for a credentialed one.
  assert.equal(
    normalizeScanUrl("https://example.com/path?token=secret#frag"),
    "https://example.com/path"
  );

  // No credential-specific message: the homepage gzip budget had no room for
  // one. The refusal itself is unconditional above, which is the property that
  // matters, and this asserts the client cannot be made to send one anyway.
  // An @ in a path or query is not userinfo and must still scan.
  assert.equal(normalizeScanUrl("https://example.com/a@b"), "https://example.com/a@b");
});

// The policy deliberately excludes two identifier ranges marked globally
// reachable by IANA. A new allocation must not widen the allowed set.
test("IPv6 protocol-assignment space defaults to refused, with scanner exceptions allowed", () => {
  for (const address of [
    "2001::1", // Teredo
    "2001:1::4", // unallocated inside 2001:1::/32
    "2001:2::1", // BMWG benchmarking
    "2001:10::1", // deprecated ORCHID
    "2001:20::1", // ORCHIDv2 (excluded by policy)
    "2001:30::1", // Drone Remote ID (excluded by policy)
    "2001:4:113::1", // neighbour of AS112-v6, not allocated
    "2001:db8::1" // documentation, and OUTSIDE the /23, so it needs its own rule
  ]) {
    assert.equal(isPublicIpAddress(address), false, `${address} should be refused`);
  }

  // Refusing these would be a real regression: IANA marks them reachable.
  for (const address of [
    "2001:1::1", // Port Control Protocol anycast
    "2001:1::2", // TURN anycast
    "2001:1::3", // DNS-SD service registration anycast
    "2001:3::1", // AMT
    "2001:4:112::1", // AS112-v6
    "2001:200::1", // ordinary global unicast above the block
    "2606:4700::1111"
  ]) {
    assert.equal(isPublicIpAddress(address), true, `${address} is globally reachable and must scan`);
  }
});

/**
 * The caller turns ANY rejection from the consent probe into clicked:false. The
 * settle wait could reject after a real click, so a published report could say
 * nothing was clicked while post-click cookies sat in the log.
 */
test("a post-click settle failure cannot be published as an un-clicked consent probe", () => {
  const scanner = source("lib/scanner.ts");
  assert.match(
    scanner,
    /await page\.waitForTimeout\(settleMs\)\.catch\(\(\) => \{\s*settleInterrupted = true;/,
    "the settle wait must not be able to reject after a click"
  );
  // Swallowing it must not silently promote the run to a complete observation.
  assert.match(scanner, /settleInterrupted\?: boolean;/, "the outcome must carry the interruption");
  assert.match(
    scanner,
    /consentProbe\?\.settleInterrupted === true/,
    "the caller must record capture loss when the settle was cut short"
  );
});

/**
 * `extras` is computed once from the baseline arm, so appending it to a
 * pair-framed sentence presents one visit's signals as part of the comparison.
 */
test("the Shields pair subhead carries no baseline-only extras", () => {
  const headline = source("lib/report-headline.ts");
  const label = "lib/report-headline.ts";
  const shieldsSubhead = headline.slice(
    requireIndex(headline, "recorded ${plural(removed, \"fewer third-party request\")} in the visit configured", label),
    requireIndex(headline, "story: \"comparison\"", label, requireIndex(headline, "Brave's ad-block engine", label))
  );
  assert.ok(shieldsSubhead.length > 0, "the Shields pair branch must still be findable");
  assert.doesNotMatch(
    shieldsSubhead,
    /\$\{extraNote\}/,
    "a pair-framed subhead must not append baseline-arm extras"
  );
});

test("a transient corpus-stats failure stays retryable for the next mount", () => {
  const overview = source("app/_components/report-overview.tsx");
  const label = "app/_components/report-overview.tsx";
  const onError = overview.slice(
    requireIndex(overview, "onError: () => {", label),
    requireIndex(overview, "setCorpus(null);\n        }", label) + 40
  );
  assert.ok(onError.length > 0);
  assert.doesNotMatch(
    onError,
    /corpusStatsCache = null;/,
    "a transport failure must not be cached, or percentiles stay off for the whole tab"
  );
  // The success branch's negative cache is deliberate and must stay: a served
  // but malformed payload cannot become valid on a refetch.
  assert.match(overview, /corpusStatsCache = isCorpusStats\(payload\) \? payload : null;/);
});

test("releasing a durable preparation slot is fenced on the reservation it holds", () => {
  const worker = source("cloudflare/container-worker.ts");
  assert.match(
    worker,
    /releaseDurablePreparationSlot\(input: \{ capabilityHash: ArrayBuffer; reservedExpiresAt: number \}\)/,
    "the RPC must take the reservation expiry"
  );
  assert.match(
    worker,
    /releaseDurablePreparationInStore\(\s*this\.ctx\.storage\.sql,\s*input\.capabilityHash,\s*input\.reservedExpiresAt\s*\)/,
    "the Durable Object must pass the reservation expiry through to the store"
  );
});

test("the third-party badge names every metric that set the card's level", () => {
  const findings = source("lib/report-findings.ts");
  assert.match(findings, /const entityBenchmarkAlsoDrivesLevel/);
  assert.match(
    findings,
    /entityBenchmarkAlsoDrivesLevel\s*\?\s*`\$\{domainsBenchmark\.label\} \$\{benchmarkLabel\("trackerEntities"/,
    "when entities drive the level the badge must say so alongside the domains percentile"
  );
});

test("a browser that cannot open a context leaves the cache and closes after its last lease, and a cancel keeps it", () => {
  // The behaviour is held by the real-Chromium cases in
  // lib/scanner-resource-lifecycle.test.ts. This pins the half of the guard
  // they cannot stage: a budget spent before the browser was asked.
  const scanner = source("lib/scanner.ts");
  const block = sliceToNext(
    scanner,
    "context = await withSetupTimeoutDisposing(",
    "throwIfScanAborted(options.signal);",
    "lib/scanner.ts"
  );
  assert.match(
    block,
    /contextCreationStarted = true;\s*return browser\.newContext\(/,
    "the flag must be set inside the factory, right before the browser is asked"
  );
  // A cancel, or a budget gone before the browser was asked, says nothing
  // about the browser, so it rethrows before anything is retired.
  assertOrdered(
    block,
    [
      "if (options.signal?.aborted || !contextCreationStarted) throw error;",
      "if (sharedBrowser === browser)",
      "retireSharedBrowser(browser);"
    ],
    "lib/scanner.ts context creation"
  );
  assert.match(block, /sharedBrowser = null;/, "a wedged browser must leave the cache");
  assert.match(block, /browserLaunchPromise = null;/);
  // Never close it here: a sibling scan may still hold contexts on it.
  assert.doesNotMatch(block, /browser\.close\(\)/, "closing would break an in-flight sibling scan");
  assert.match(block, /if \(sharedBrowser === browser\)/, "only drop the instance that actually failed");
  // The close belongs to the last lease of a retired browser.
  const close = sliceToNext(scanner, "function closeRetiredSharedBrowserIfIdle(", "\n}\n", "lib/scanner.ts");
  assert.match(close, /if \(!state\.retired \|\| state\.leases > 0 \|\| state\.closing\) return;/);
});

/**
 * The Shields stat paired a numerator measured at the passive-load boundary
 * with the RETAINED request total. Those are different populations: later
 * straggler rows are retained and deliberately excluded from the frozen
 * counter, so "240 ... of 390 requests" described a ratio over requests the
 * engine never evaluated.
 */
test("the Shields stat is denominated by requests the engine actually evaluated", () => {
  const overview = source("app/_components/report-overview.tsx");
  const shields = sliceToNext(
    overview,
    'label: "Matched Shields lists"',
    "icon: shieldsMeasurement.origin",
    "app/_components/report-overview.tsx"
  );
  assert.ok(shields.length > 0, "the Shields stat block must still be findable");
  // The detail line lives in one shared builder now; the stat must render
  // through it (an inline restatement is how the legacy branch drifted), and
  // the builder's recorded branch must denominate by the evaluated count.
  assert.match(
    shields,
    /shieldsFilterMatchDetail\(shieldsMeasurement\)/,
    "the stat's detail must come from the shared builder"
  );
  const insights = source("lib/report-insights.ts");
  const recorded: ShieldsRunMeasurement = {
    origin: "recorded", kind: "filter-matches", count: 2, evaluated: 7
  };
  const legacy: ShieldsRunMeasurement = {
    origin: "legacy-derived", kind: "filter-matches", count: 2, evaluated: null
  };
  assert.match(shieldsFilterMatchDetail(recorded), /verified over 7 requests/);
  assert.match(shieldsFilterMatchDetail(legacy), /no engine readback recorded/);
  // @ts-expect-error A recorded measurement requires the evaluated denominator.
  const invalid: ShieldsRunMeasurement = { ...recorded, evaluated: null };
  void invalid;
  assert.doesNotMatch(
    shields,
    /retainedCountLabel\(\s*run\.counts\.totalRequests/,
    "the retained request total is the wrong population for this stat's detail"
  );
  // The measurement must actually carry it, or the UI has nothing honest to use.
  assert.match(insights, /evaluated: facts\.requestsEvaluated/);
  assert.match(insights, /evaluated: null/, "a legacy-derived measurement records no evaluation");
});

/**
 * A censored detector family does not make every count a lower bound. The
 * notice said it did, on runs whose requests, cookies, storage and
 * fingerprinting all completed.
 */
test("the degraded-run notice scopes its lower-bound claim to what was censored", () => {
  const views = source("lib/scan-report-censorship.ts");
  const notice = sliceBetween(
    views,
    "export function degradedRunNotice",
    "export function runQualitySummary",
    "lib/scan-report-censorship.ts"
  );
  assert.ok(notice.length > 0);
  assert.match(notice, /failed\.length > 0/, "a failed visit and a censored family must read differently");
  // Matches the contract, not the sentence: the censored branch must say the
  // completed families are NOT lower bounds. Pinning the exact wording is how
  // guards in this repo have repeatedly broken on correct edits.
  assert.match(
    notice,
    /families that completed/,
    "a run whose other families completed must not be told every count is a floor"
  );
});

/**
 * A multi-page evidence document with no bookmarks is navigated by scrolling,
 * which is how a reader misses the interpretation limits sitting between the
 * summary and the tables. An untagged PDF also gives a screen reader no
 * reading order or table structure, which contradicts the accessibility this
 * project already enforces on screen.
 *
 * Both are single Playwright options that were simply never enabled. Verified
 * in a real render: the output gained /Outlines with 35 entries plus
 * /StructTreeRoot and /MarkInfo.
 */
test("the exported PDF is navigable and tagged", () => {
  const pdf = source("lib/report-pdf.ts");
  // Bound the slice FROM the call site: assertRenderedPdfWithinCeiling is also
  // defined earlier in the file, so an unanchored indexOf returns a position
  // before the call and yields an empty slice that matches nothing.
  const call = sliceToNext(pdf, "await opened.pdf({", "});", "lib/report-pdf.ts");
  assert.ok(call.length > 0, "the pdf() call must still be findable");
  assert.match(call, /outline: true/, "bookmarks come from the document's own headings");
  assert.match(call, /tagged: true/, "a screen reader needs the structure tree");
  // The structural type must admit them, or production silently drops both.
  const browser = source("lib/local-pdf-browser.ts");
  assert.match(browser, /outline: boolean;/);
  assert.match(browser, /tagged: boolean;/);
});

/**
 * `overflow-wrap: anywhere` is correct for a long URL and wrong for a value
 * with a unit: it split "1,234ms" between the number and "ms". And with
 * table-layout: fixed and no width hints, seven columns divided the page
 * evenly, so URLs shattered across many lines.
 */
test("the printed request log keeps units whole and gives the URL column room", () => {
  const css = source("app/globals.css");
  const print = css.slice(requireIndex(css, "@media print", "app/globals.css"));
  assert.match(print, /\.request-table td\.time-cell[\s\S]{0,200}white-space: nowrap/);
  assert.match(print, /\.request-table td\.time-cell[\s\S]{0,200}overflow-wrap: normal/);
  assert.match(print, /\.request-table td\.url-cell[\s\S]{0,80}width: 4\d%/);
  // The class the rule targets must exist on the cell it means to reach.
  assert.match(source("app/_components/report-tables.tsx"), /className="mono time-cell"/);
});

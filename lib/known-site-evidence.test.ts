import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { HomepageKnownSite } from "./homepage-discovery";
import {
  isScanAgainArrival,
  knownEvidenceDifference,
  knownEvidenceReport,
  matchesSavedPage,
  leadsWithExistingReport,
  matchingKnownSite,
  scanShareNotice
} from "./known-site-evidence";
import { LIVE_RESCAN_HISTORY_CLAUSE } from "./live-rescan-copy";
import { RUN_MODE_LABELS, type RunMode } from "./run-mode-copy";
import { deriveScanRuntimePolicy, fetchRuntimeScannerHealth } from "./scan-client-orchestration";
import { isScanRuntimeHealth, type ScanRuntimeHealth } from "./scan-runtime-health";

const RUN_MODES = Object.keys(RUN_MODE_LABELS) as RunMode[];

function site(overrides: Partial<HomepageKnownSite> = {}): HomepageKnownSite {
  return {
    domain: "webmd.com",
    latestReportId: "20261019-15e17f5580e627c7722f78669ec706a7",
    scannedAt: "2026-10-19T11:01:25.616Z",
    requestedUrl: "https://www.webmd.com/",
    headline: "webmd.com loaded 41 fewer third-party requests with Shields on.",
    runMode: "shields",
    ...overrides
  };
}

function policyFor(health: ScanRuntimeHealth | null, healthError: string | null = null) {
  return deriveScanRuntimePolicy({
    liveScanEnabled: true,
    staticExport: true,
    staticLiveScanEnabled: true,
    openAccessBuild: true,
    reportPage: false,
    turnstileSiteKeyConfigured: true,
    turnstileToken: "",
    health,
    healthError
  });
}

test("the share retention is the scanner's own, and with no usable value no number is stated", async () => {
  const store = { healthy: true, schemaReady: true, blobBackend: "filesystem", indexBackend: "sqlite" } as const;
  const valid = policyFor({
    ok: true, status: "ok", scansAvailable: true,
    checks: { v3ReportStore: { ...store, maxAgeDays: 7 }, reportStore: { maxAgeDays: 2 } }
  });
  assert.equal(valid.shareReportMaxAgeDays, 7);
  assert.equal(policyFor({ ok: true, checks: { reportStore: { maxAgeDays: 7 } } }).shareReportMaxAgeDays, null);
  assert.match(scanShareNotice(valid.shareReportMaxAgeDays), /The link expires after 7 days\.$/);

  // Pending: health has not answered.
  const pending = policyFor(null);
  assert.equal(pending.awaitingScannerHealth, true);
  assert.equal(pending.shareReportMaxAgeDays, null);

  // Failed: the health request itself failed.
  const fetched = await fetchRuntimeScannerHealth({
    fetcher: async () => new Response("unavailable", { status: 503 }),
    resolveApiUrl: (route) => route
  });
  assert.equal(fetched.health, null);
  const failed = policyFor(fetched.health, fetched.error);
  assert.equal(failed.scannerUnavailable, true);
  assert.equal(failed.shareReportMaxAgeDays, null);

  // Invalid: health answered, but its retention is unusable. The payload is
  // still healthy (scans stay available); only the number is withheld.
  const invalid: [string, string][] = [
    ["zero", '{"maxAgeDays":0}'],
    ["fractional", '{"maxAgeDays":0.5}'],
    ["more than seven days", '{"maxAgeDays":8}'],
    ["negative", '{"maxAgeDays":-7}'],
    ["not finite (JSON reads 1e400 as Infinity)", '{"maxAgeDays":1e400}'],
    ["non-number", '{"maxAgeDays":"7"}'],
    ["null", '{"maxAgeDays":null}'],
    ["missing value", "{}"]
  ];
  for (const [name, reportStore] of invalid) {
    const payload: unknown = {
      ok: true, status: "ok", scansAvailable: true,
      checks: { v3ReportStore: { ...store, ...JSON.parse(reportStore) } }
    };
    assert.equal(isScanRuntimeHealth(payload), true, name);
    const policy = policyFor(payload as ScanRuntimeHealth);
    assert.equal(policy.scannerUnavailable, false, name);
    assert.equal(policy.scanBlocked, false, `${name}: scans stay available`);
    assert.equal(policy.shareReportMaxAgeDays, null, name);
  }
  // NaN cannot cross JSON, but a value read some other way must not pass either.
  assert.equal(policyFor({ ok: true, checks: { v3ReportStore: { ...store, maxAgeDays: Number.NaN } } }).shareReportMaxAgeDays, null);
  assert.equal(policyFor({ ok: true, checks: {} }).shareReportMaxAgeDays, null, "missing store");
  assert.equal(policyFor({ ok: true }).shareReportMaxAgeDays, null, "missing checks");

  // The no-number line states no number at all: never the build's default.
  const none = scanShareNotice(null);
  assert.match(none, /The link is temporary\.$/);
  assert.doesNotMatch(none, /\d/);
});

test("every check explains permission, link access and expiry without promising deletion", () => {
  for (const maxAgeDays of [1, 3, 7, null]) {
    const notice = scanShareNotice(maxAgeDays);
    assert.match(notice, /Only scan public URLs you have permission to test\./);
    assert.match(notice, /Anyone with the link can read the unlisted report\./);
    assert.doesNotMatch(notice, /delete|purge/i);
    if (maxAgeDays === null) {
      assert.doesNotMatch(notice, /\d/);
    } else {
      const unit = maxAgeDays === 1 ? "day" : "days";
      assert.ok(notice.endsWith(`The link expires after ${maxAgeDays} ${unit}.`));
    }
  }
});

test("the known-site note adds visit count and site history without a second expiry claim", () => {
  for (const comparison of [false, true]) {
    const line = knownEvidenceDifference({ comparison });
    assert.match(line, comparison ? /runs two visits\./ : /runs one visit\./);
    assert.ok(line.endsWith(`${LIVE_RESCAN_HISTORY_CLAUSE}.`));
    assert.doesNotMatch(line, /expires|kept for|second|minute|hour|takes|wait/i);
  }
});

test("an arrival from the site's own Scan again link keeps the usual button until the field changes", () => {
  const prefilled = "https://www.webmd.com/";
  assert.equal(isScanAgainArrival(prefilled, prefilled), true);
  assert.equal(isScanAgainArrival(prefilled, "https://www.webmd.com/x"), false, "the first edit ends the arrival");
  assert.equal(isScanAgainArrival(null, prefilled), false, "typing is never an arrival");

  const leads = (siteMatched: boolean, scanAgainArrival: boolean, scanBusy: boolean) =>
    leadsWithExistingReport({ siteMatched, scanAgainArrival, scanBusy });
  assert.equal(leads(true, false, false), true);
  assert.equal(leads(true, true, false), false, "the visitor asked to scan again");
  assert.equal(leads(true, false, true), false, "a running or retained scan keeps the usual button");
  assert.equal(leads(false, false, false), false, "no site, no change");
  assert.equal(leads(false, true, true), false);
});

test("a local site match cannot establish the same page when an address was reduced", () => {
  const saved = "https://www.webmd.com/";
  for (const typed of [saved, "www.webmd.com", "https://WWW.WEBMD.COM:443/"]) {
    assert.equal(matchesSavedPage(typed, saved), true);
  }
  for (const typed of ["blog.webmd.com", "webmd.com", saved + "guide", saved + "?mode=private",
    saved + "#section", "http://www.webmd.com/", "https://www.webmd.com:8443/", "https://name@www.webmd.com/"]) {
    assert.equal(matchesSavedPage(typed, saved), false, typed);
  }
  for (const part of ["%7Bseg%7D", "{seg}", "[redacted]", "%5Btruncated%5D"]) {
    assert.equal(matchesSavedPage(saved + part, saved + part), false);
  }
  assert.equal(matchesSavedPage(saved, null), false);
});

test("the closest known host wins independently of corpus order", () => {
  const host = site({ domain: "shop.webmd.com" });
  for (const sites of [[site(), host], [host, site()]]) {
    assert.equal(matchingKnownSite("shop.webmd.com", sites), host);
    assert.equal(matchingKnownSite("a.shop.webmd.com", sites), host);
  }
});

test("a typed host matches its corpus site by suffix, as before", () => {
  const sites = [site(), site({ domain: "ycombinator.com", requestedUrl: "https://news.ycombinator.com/" })];
  assert.equal(matchingKnownSite("webmd.com", sites)?.domain, "webmd.com");
  assert.equal(matchingKnownSite("blog.webmd.com/path?q=1", sites)?.domain, "webmd.com");
  assert.equal(matchingKnownSite("https://WWW.WEBMD.COM./x", sites)?.domain, "webmd.com");
  assert.equal(matchingKnownSite("news.ycombinator.com", sites)?.domain, "ycombinator.com");
  for (const value of ["", "   ", "notwebmd.com", "webmd.com.evil.example", "ftp://webmd.com", "webmd"]) {
    assert.equal(matchingKnownSite(value, sites), null, value);
  }
});

test("the note names the report's kind by the Run control's label, then its headline verbatim", () => {
  assert.equal(
    knownEvidenceReport(site()),
    "Run: Blocker. Lead finding: webmd.com loaded 41 fewer third-party requests with Shields on."
  );
  for (const mode of RUN_MODES) {
    assert.equal(knownEvidenceReport(site({ runMode: mode, headline: "A headline." })), `Run: ${RUN_MODE_LABELS[mode]}. Lead finding: A headline.`);
  }
  assert.equal(knownEvidenceReport(site({ runMode: null, headline: "A headline." })), "Lead finding: A headline.");
});

test("the site states what becomes of a live rescan one way", () => {
  const source = (file: string) => readFileSync(path.join(process.cwd(), file), "utf8");
  assert.ok(source("app/sites/[domain]/page.tsx").includes("{LIVE_RESCAN_HISTORY_CLAUSE}."), "expected the site page to render the shared clause");
  // No other source restates it.
  const restated = ["app/sites/[domain]/page.tsx", "app/_components/scan-controls.tsx", "lib/known-site-evidence.ts"].filter((file) =>
    source(file).includes("A live rescan creates a temporary")
  );
  assert.deepEqual(restated, []);
});

test("the form wires the note, the one submit button and the arrival as the copy module decides", () => {
  const source = (file: string) => readFileSync(path.join(process.cwd(), file), "utf8");
  const holds = (text: string, pattern: RegExp, expectation: string) => assert.ok(pattern.test(text), `expected ${expectation}`);
  const controls = source("app/_components/scan-controls.tsx");
  assert.equal(controls.match(/type="submit"/g)?.length, 1, "Enter performs the lookup action");
  holds(controls, /scanAgainArrival: isScanAgainArrival\(prefilledUrl, form\.url\),\s*scanBusy: loading/, "the arrival and a busy scan decide whether the report leads");
  holds(controls, /if \(leadsWithReport && knownHref\) window\.location\.assign\(knownHref\);\s*else onPlan\(\)/, "keyboard lookup agrees with the visible action");
  holds(controls, /useEffect\(\(\) => \{ setReady\(true\); \}, \[\]\)/, "hydration enables lookup regardless of scanner state");
  holds(controls, /type="submit"\s*disabled=\{!ready \|\| loading\}/, "scanner availability cannot block a read");
  holds(controls, /"Read JSON" : "Read report"\) : "Plan visit"/, "lookup names the action");
  holds(controls, /type="button" className="secondary-button" onClick=\{onPlan\}>Plan a new visit/, "new visits use a separate action");
  holds(controls, /<VisitReview[\s\S]*disabled=\{scanBlocked \|\| \(scannerRequiresAccessKey/, "confirmation retains the gates");
  const field = controls.slice(controls.indexOf('id="url"'), controls.indexOf('value={form.url}'));
  holds(field, /aria-describedby=\{[^}]*"scan-share-line"/, "the URL field describes lookup");
  const review = source("app/_components/visit-review.tsx");
  holds(review, /scanShareNotice\(maxAgeDays\)/, "confirmation states the scanner's expiry");
  holds(review, /type="button" disabled=\{disabled\} onClick=\{onConfirm\}/, "confirmation is never an implicit form submission");
  const note = controls.slice(controls.indexOf('id="saved-page-match">'), controls.indexOf('<div className="run-mode-row"'));
  holds(note, /formatKnownEvidenceDate\(knownSite\.scannedAt\)/, "the report names its date");
  holds(note, /displayPublicUrl\(savedPage\)/, "the measured address is visible");
  holds(note, /knownEvidenceDifference\(\{ comparison \}\)/, "the difference reflects the chosen mode");
  assert.ok(!/form\.url/.test(note), "no typed text in the live region");
  const hook = source("app/_hooks/use-scan-runtime.ts");
  holds(
    hook,
    /if \(navigation\.targetUrl\) \{\s*setForm\(\(current\) => \(\{\s*\.\.\.current,\s*url: navigation\.targetUrl \?\? current\.url\s*\}\)\);\s*setReviewInput\(null\);\s*setUrlNotice\(navigation\.inspect\s*\? "[^"]+inspection[^"]*"\s*:\s*navigation\.check\s*\? "[^"]+scroll check[^"]*"\s*:\s*""\);\s*setUrlError\(""\);\s*setPrefilledUrl\(navigation\.targetUrl\);\s*setHeldMode\(navigation\.mode\);\s*\}/,
    "the hook records the address and holds the mode a prefill asked for inside the accepted-target branch"
  );
  assert.equal(hook.match(/setForm\(\(current\) => \(\{ \.\.\.current, url: normalized \}\)\)/g)?.length, 1, "one normalization of the URL in the form");
  holds(hook, /setReviewInput\(\{ url: normalized, removed, settings \}\)/, "the review records whether parameters were removed");
  holds(controls, /removed=\{reviewRemoved\}/, "the review does not infer URL changes from its translated notice");
  const held = hook.slice(hook.indexOf("if (heldMode === null || !scannerHealth) return;"), hook.indexOf("function resetTurnstileIfRequired"));
  holds(held, /heldRunModeOutcome\(\{\s*requested: heldMode,\s*awaitingScannerHealth: policy\.awaitingScannerHealth,/, "the held mode waits for the scanner's health");
  holds(held, /if \(outcome === "hold"\) return;\s*setHeldMode\(null\);/, "the held mode is applied once");
  assert.ok(!/runScan|handleSubmit|requestSubmit|submitV3RuntimeScan|\.click\(/.test(held), "expected applying a held mode never to submit");
  holds(source("app/site-behavior-app.tsx"), /prefilledUrl=\{prefilledUrl\}\s*shareReportMaxAgeDays=\{shareReportMaxAgeDays\}/, "the app hands the form the arrival and the scanner's retention");
});

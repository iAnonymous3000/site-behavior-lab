import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  evaluateFailOnRulesV3,
  formatDiffMarkdownV3,
  formatReportMarkdownV3,
  verifyReportV3Json
} from "./v3/cli/formatters";
import { reportToSarifV3 } from "./v3/cli/sarif";
import { renderReportV3PrintHtml } from "./v3/pdf/browser-rendering-pdf";
import { diffScanReportsV3 } from "./v3/runtime/watch-diff";
import { buildReportHighlightsV3 } from "./v3/scanner/summary";
import { validateScanReportV3, type ScanReportV3 } from "./v3/schema";
import { openNodeSqliteReportIndex } from "./v3/storage/report-index";

test("stored v3 reports with legacy dark-pattern scores and highlights render factual consent controls without scores, flags, or stored titles", async () => {
  const reportPath = path.join(
    process.cwd(),
    "public",
    "v3",
    "reports",
    "20261126-3d225e053b2d250434eabde46b050aa4.json"
  );
  const raw = readFileSync(reportPath, "utf8");
  const stored = JSON.parse(raw) as ScanReportV3;

  // Stored report still validates and verifies cleanly without rewriting bytes.
  assert.deepEqual(validateScanReportV3(stored), []);
  const verified = verifyReportV3Json(raw);
  assert.equal(verified.ok, true, verified.issues.join("; "));
  assert.equal(verified.redactionIdempotent, true);

  // Rebuilt highlights omit dark-pattern scores and flags.
  const highlights = buildReportHighlightsV3(stored.leadArm);
  assert.equal(
    highlights.some((h) => h.id === "consent-dark-patterns" || /dark[- ]pattern|\/100/i.test(`${h.title} ${h.detail}`)),
    false,
    `unexpected dark-pattern highlight: ${JSON.stringify(highlights)}`
  );

  // Print HTML / PDF recomputes from recorded facts and omits stored titles, scores, and flags.
  const html = renderReportV3PrintHtml(stored);
  assert.doesNotMatch(html, /dark[- ]pattern/i);
  assert.doesNotMatch(html, /75\/100/);
  assert.doesNotMatch(html, /reject-hidden-in-settings|asymmetric-clicks|cookie-wall/);

  // CLI Markdown omits dark-pattern scores, flags, severity prefixes, and stored highlight titles.
  const md = formatReportMarkdownV3(stored);
  assert.doesNotMatch(md, /dark[- ]pattern/i);
  assert.doesNotMatch(md, /75\/100/);
  assert.doesNotMatch(md, /reject-hidden-in-settings/);
  assert.doesNotMatch(md, /\*\*\[(CRITICAL|HIGH|MEDIUM)\]\*\*/);

  // SARIF omits SBL-DARK-PATTERNS.
  const sarif = reportToSarifV3(stored);
  assert.equal(
    sarif.runs[0].results.some((r) => r.ruleId === "SBL-DARK-PATTERNS"),
    false,
    "SARIF must not emit SBL-DARK-PATTERNS"
  );

  // CLI --fail-on no longer evaluates dark-pattern scores; rejects as unknown rule.
  const failOn = evaluateFailOnRulesV3(stored, null, ["dark-patterns>=35"]);
  assert.equal(failOn.length, 1);
  assert.match(failOn[0].message, /Unknown --fail-on policy rule/i);

  // Site-history diff emits no dark-pattern regression or darkPatternScoreDelta.
  const baseline = structuredClone(stored);
  baseline.reportId = "20261120-00000000000000000000000000000001";
  (baseline.leadArm.summary as Record<string, unknown>).darkPatternScore = 0;
  (baseline.leadArm.consent.banner as Record<string, unknown>).darkPatternScore = 0;
  (baseline.leadArm.consent.banner as Record<string, unknown>).darkPatternFlags = [];
  const diff = diffScanReportsV3(baseline, stored);
  assert.equal(
    diff.regressions.some((r) => (r.kind as string) === "dark-pattern-regression"),
    false
  );
  assert.equal("darkPatternScoreDelta" in diff.metrics, false);
  assert.doesNotMatch(formatDiffMarkdownV3(diff), /dark[- ]pattern/i);

  // Index reads and stores without surfacing darkPatternScore, topHighlight, or sitesWithDarkPatterns.
  const { store, close } = await openNodeSqliteReportIndex(":memory:");
  try {
    await store.indexReport(stored, { r2Key: "v3/reports/test.json", visibility: "corpus" });
    const meta = await store.getReportMeta(stored.reportId);
    assert.ok(meta);
    assert.equal("darkPatternScore" in (meta as Record<string, unknown>), false);
    assert.equal("topHighlight" in (meta as Record<string, unknown>), false);
    const stats = await store.getCorpusOverviewStats();
    assert.equal("sitesWithDarkPatterns" in (stats as Record<string, unknown>), false);
  } finally {
    close();
  }
});

import assert from "node:assert/strict";
import test from "node:test";
import { makeSyntheticReportV3 } from "./v3-test-fixtures";
import { renderTsxComponent } from "./v3-test-render";
import { formatReportMarkdownV3 } from "./v3/cli/formatters";
import { formatIndexedCountV3 } from "./v3/count-format";
import { renderReportV3PrintHtml } from "./v3/pdf/browser-rendering-pdf";
import type { ProbeCoverageV3, ScanReportV3 } from "./v3/schema";
import { reportBlobKeyV3 } from "./v3/storage/blob-store";
import { openNodeSqliteReportIndex } from "./v3/storage/report-index";

function render(report: ScanReportV3) {
  const page = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", { report });
  const pdf = renderReportV3PrintHtml(report);
  const markdown = formatReportMarkdownV3(report);
  return {
    page, pdf, markdown,
    card: page.match(/<div class="kpiValue">([^<]*)<\/div><div class="kpiLabel">Requests classified as tracking/)?.[1],
    printed: pdf.match(/<div class="val">([^<]*)<\/div><div class="lbl">Tracking \/ Total Req/)?.[1],
    summary: markdown.split("\n").find(line => line.startsWith("| Tracking / total requests |"))
  };
}

test("list coverage qualifies tracking and Shields counts without reducing an independent request total", async t => {
  const { store, close } = await openNodeSqliteReportIndex(":memory:");
  t.after(close);
  const cases: [ProbeCoverageV3 | undefined, string, string][] = [
    [{ status: "complete" }, "1", "1 / 1"],
    [{ status: "partial" }, "at least 1", "at least 1 / at least 1"],
    [{ status: "complete", omittedCount: 1 }, "at least 1", "at least 1 / at least 1"],
    [{ status: "complete", reason: "arm-deadline-exceeded" }, "at least 1", "at least 1 / at least 1"],
    [{ status: "skipped" }, "Not run", "Not run"],
    [{ status: "unavailable" }, "Unavailable", "Unavailable"],
    [undefined, "Unknown", "Unknown"]
  ];
  for (const [i, [probe, tracking, matches]] of cases.entries()) {
    const report = makeSyntheticReportV3({ reportId: `20261216-${String(i).padStart(32, "0")}` });
    if (probe) report.leadArm.probes.adblockLists = probe;
    const stored = structuredClone(report);
    const { page, pdf, markdown, card, printed, summary } = render(report);
    const numeric = tracking === "1" || tracking === "at least 1";
    assert.equal(card, numeric ? `${tracking} of 2` : tracking);
    assert.equal(printed, `${tracking} / 2`);
    assert.equal(summary, `| Tracking / total requests | ${numeric ? `**${tracking}**` : tracking} / 2 |`);
    assert.ok(markdown.includes(`| Shields matched (Std / Agg) | ${matches} |`));
    if (numeric) {
      assert.ok(page.includes(`2 requests · ${tracking} tracking`));
      assert.ok(page.includes(`Shields rule matches: ${tracking} standard, ${tracking} aggressive`));
      assert.ok(markdown.includes(`(1 req, ${tracking} tracking)`));
      for (const text of [page, pdf, markdown]) {
        assert.ok(text.includes(`Brave Shields matched ${tracking} standard / ${tracking} aggressive`));
      }
    } else {
      assert.match(page, /Total requests: 2\./);
      for (const text of [page, pdf, markdown]) {
        assert.doesNotMatch(text, /1 tracking|1 of 2 contacted requests|matched 1 standard/);
      }
    }
    await store.indexReport(report, { r2Key: reportBlobKeyV3(report.reportId), visibility: "corpus" });
    const row = await store.getReportMeta(report.reportId);
    assert.ok(row);
    assert.equal(formatIndexedCountV3(row, "lists", row.trackingRequests), tracking);
    const history = renderTsxComponent("app/_components/v3/SiteHistoryViewV3.tsx", "SiteHistoryViewV3", {
      domain: report.canonicalDomain, history: [row]
    });
    assert.ok(history.includes(`<td class="num">1</td><td class="num">${tracking}</td><td class="num">1</td>`));
    assert.deepEqual(report, stored);
  }
});

test("network omissions qualify both request counts, while cookies retain their own coverage", async t => {
  const { store, close } = await openNodeSqliteReportIndex(":memory:");
  t.after(close);
  const report = makeSyntheticReportV3();
  const { probes } = report.leadArm;
  probes.adblockLists = { status: "complete" };
  probes.network = { status: "complete", omittedCount: 1 };
  const { page, card, printed, summary, markdown } = render(report);
  assert.equal(card, "at least 1 of at least 2");
  assert.equal(printed, "at least 1 / at least 2");
  assert.equal(summary, "| Tracking / total requests | **at least 1** / at least 2 |");
  assert.match(markdown, /\(at least 1 req, at least 1 tracking\)/);
  assert.match(page, /at least 2 requests · at least 1 tracking/);
  assert.match(page, /Requests \(at least 2\)/);
  assert.match(page, /Cookies \(1\)/);
  probes.cookies = { status: "complete", reason: "cookie-cap-reached" };
  const partial = render(report);
  assert.match(partial.page, /Cookies \(at least 1\)/);
  assert.match(partial.markdown, /CHIPS\) \| at least 1 \(at least 1 \/ at least 0\)/);
  assert.match(partial.pdf, /at least 1 \(at least 1 &gt;30d\)/);
  await store.indexReport(report, { r2Key: reportBlobKeyV3(report.reportId), visibility: "corpus" });
  const row = await store.getReportMeta(report.reportId);
  assert.equal(row?.networkProbeStatus, "partial");
  assert.equal(row?.cookiesProbeStatus, "partial");
  assert.equal(row?.adblockListsProbeStatus, "complete");
});

test("a skipped check stays unmeasured during a timeout and a failed visit never reports a count", () => {
  const report = makeSyntheticReportV3();
  const { leadArm: arm } = report;
  arm.probes.adblockLists = { status: "skipped" };
  arm.loadOutcome = "timeout";
  const timed = render(report);
  assert.equal(timed.card, "Not run");
  assert.equal(timed.printed, "Not run / at least 2");
  assert.equal(timed.summary, "| Tracking / total requests | Not run / at least 2 |");
  arm.probes.network = { status: "skipped" };
  assert.equal(render(report).printed, "Not run");
  arm.loadOutcome = "bot-wall";
  const failed = render(report);
  assert.equal(failed.card, "Not measured");
  assert.equal(failed.printed, "Not measured");
  assert.equal(failed.summary, "| Tracking / total requests | Not measured |");
});

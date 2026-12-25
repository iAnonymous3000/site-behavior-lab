import assert from "node:assert/strict";
import test from "node:test";
import { makeIndexedRowV3, makeSyntheticArmV3, makeSyntheticReportV3 } from "./v3-test-fixtures";
import { renderTsxComponent } from "./v3-test-render";
import { formatReportMarkdownV3 } from "./v3/cli/formatters";
import { formatIndexedCountV3 } from "./v3/count-format";
import { renderReportV3PrintHtml } from "./v3/pdf/browser-rendering-pdf";
import type { IndexedReportRowV3, ProbeCoverageV3, ScanReportV3 } from "./v3/schema";
import { reportBlobKeyV3 } from "./v3/storage/blob-store";
import { openNodeSqliteReportIndex } from "./v3/storage/report-index";

function render(report: ScanReportV3, initialTab: "requests" | "cookies" = "requests") {
  const page = renderTsxComponent("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", { report, initialTab });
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
    const counts = [...history.matchAll(/<td class="num"[^>]*data-label="([^"]+)">([^<]+)<\/td>/g)];
    assert.deepEqual(counts.map(match => match.slice(1)), [
      ["Third-party domains", "1"], ["Tracking requests", tracking], ["Cookies", "1"]
    ]);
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
  assert.match(partial.markdown, /CHIPS\) \| at least 1 \(at least 1 \/ Unknown\)/);
  assert.match(partial.pdf, /at least 1 \(at least 1 &gt;30d\)/);
  await store.indexReport(report, { r2Key: reportBlobKeyV3(report.reportId), visibility: "corpus" });
  const row = await store.getReportMeta(report.reportId);
  assert.equal(row?.networkProbeStatus, "partial");
  assert.equal(row?.cookiesProbeStatus, "partial");
  assert.equal(row?.adblockListsProbeStatus, "complete");
});

test("an unknown tracking count stands alone without hiding the independent request count", () => {
  const [first] = makeSyntheticArmV3().network;
  for (const [rows, status, total] of [
    [[first], "complete", "1 request"],
    [[first, { ...first, id: first.id + 1 }], "partial", "at least 2 requests"],
    [[], "partial", null]
  ] as const) {
    const arm = makeSyntheticArmV3({ network: [...rows] });
    arm.probes.network = { status };
    arm.probes.adblockLists = { status: "partial" };
    const report = makeSyntheticReportV3({ leadArm: arm });
    const { card, page } = render(report);
    assert.equal(card, "Unknown");
    const note = page.match(/Requests classified as tracking<\/div><div class="kpiSub">([^<]*)/)?.[1];
    assert.ok(note);
    assert.ok(note.includes(total ? `The scanner recorded ${total}.` : "The total request count is also unknown."));
    assert.match(note, /Shields rule matches/);
    assert.doesNotMatch(page, /Unknown of |Unknown identified services/);
    if (status === "partial") assert.match(page, /The network log is incomplete/);
    else {
      arm.probes.adblockLists = { status: "complete" };
      assert.equal(render(report).card, "0 of 1");
    }
  }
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

test("corpus badges qualify partial and unknown coverage without inferring fingerprint coverage from the network", () => {
  const row = makeIndexedRowV3({
    cnameCloaksCount: 1, cnameProbeStatus: "complete",
    keystrokeLeaksCount: 2, keystrokeProbeStatus: "complete",
    fingerprintKindsCount: 3
  });
  const badges = (changes: Partial<IndexedReportRowV3> = {}) => renderTsxComponent(
    "app/_components/v3/CorpusSignalsV3.tsx", "CorpusSignalsV3", { row: { ...row, ...changes }, marginTop: 0 }
  );
  assert.match(badges(), />1 CNAME tracking alias</);
  assert.match(badges(), />2 typing test transmissions</);
  for (const changes of [
    {}, { networkProbeStatus: "partial" }, { networkProbeStatus: undefined }, { loadOutcome: "timeout" }
  ] as const) {
    assert.match(badges(changes), />3 elevated fingerprinting or replay signals observed</);
    if (Object.keys(changes).length) {
      assert.match(badges(changes), />at least 1 CNAME tracking alias</);
      assert.match(badges(changes), />at least 2 typing test transmissions</);
    }
  }
  for (const status of ["partial", undefined] as const) {
    assert.match(badges({ cnameProbeStatus: status }), />at least 1 CNAME tracking alias</);
    assert.match(badges({ keystrokeProbeStatus: status }), />at least 2 typing test transmissions</);
  }
  for (const status of ["unavailable", "skipped"] as const) {
    assert.doesNotMatch(badges({ cnameProbeStatus: status }), /CNAME/);
    assert.doesNotMatch(badges({ keystrokeProbeStatus: status }), /typing test/);
    assert.doesNotMatch(badges({ networkProbeStatus: status }), /typing test|CNAME/);
    assert.match(badges({ networkProbeStatus: status }), /3 elevated fingerprinting or replay signals observed/);
  }
  assert.equal(badges({ derivedCountsVersion: undefined }), "");
  assert.equal(badges({ loadOutcome: "bot-wall" }), "");
  assert.doesNotMatch(badges({ typingCountsVersion: undefined }), /typing test/);
});

test("the index preserves omissions and coverage reasons for CNAME and typing checks", async t => {
  const { store, close } = await openNodeSqliteReportIndex(":memory:");
  t.after(close);
  const report = makeSyntheticReportV3();
  const { probes } = report.leadArm;
  probes.cname = { status: "complete", omittedCount: 1 };
  probes.keystrokes = { status: "complete", reason: "input-frame-unchecked" };
  await store.indexReport(report, { r2Key: reportBlobKeyV3(report.reportId), visibility: "corpus" });
  const row = await store.getReportMeta(report.reportId);
  assert.equal(row?.cnameProbeStatus, "partial");
  assert.equal(row?.keystrokeProbeStatus, "partial");
  assert.equal(row?.networkProbeStatus, "complete");
});

test("missing fingerprint or CNAME coverage cannot establish a zero", () => {
  const report = makeSyntheticReportV3();
  const arm = report.leadArm;
  arm.cnameCloaks = [];
  arm.fingerprinting = [];
  for (const status of ["complete", "partial"] as const) {
    arm.probes.fingerprinting = { status };
    arm.probes.cname = { status };
    const { markdown, page, pdf } = render(report);
    assert.ok(markdown.includes(status === "complete" ? " / 0 / 0 |" : " / Unknown / Unknown |"));
    for (const text of [markdown, page, pdf]) assert.doesNotMatch(text, /at least 0\b/);
  }
});

test("an incomplete alias check and incomplete scroll qualify different measurements across outputs", () => {
  const report = makeSyntheticReportV3();
  const arm = report.leadArm;
  arm.probes.cname = { status: "unavailable" };
  arm.probes.adblockLists = { status: "complete" };
  arm.conditions.scrollCheck = true;
  arm.phases = arm.phases.filter(p => p.name !== "scroll-interaction");
  const { page, card, printed, pdf, summary } = render(report);
  assert.match(page, /at least 1 service/);
  assert.match(card!, /at least 1/);
  assert.match(printed!, /at least 1/);
  assert.match(summary!, /at least 1/);
  assert.match(pdf, /The scroll check did not finish/);
  assert.doesNotMatch(pdf, /checks reported complete coverage/);
  arm.conditions.scrollCheck = false;
  assert.match(render(report).pdf, /Scrolling was turned off/);
});

test("a challenged HTTP 200 cannot turn a completed consent check into a skipped check", () => {
  const report = makeSyntheticReportV3();
  const arm = report.leadArm;
  arm.httpStatus = 200;
  arm.loadOutcome = "page-unverified";
  const { page, pdf, markdown } = render(report);
  for (const text of [page, pdf, markdown]) {
    assert.match(text, /withheld because the requested page was not confirmed/);
    assert.doesNotMatch(text, /[Cc]onsent check did not run|load did not complete with HTTP 200|checks reported complete coverage/);
  }
});

test("a footprint separates blocked destinations, owners and third-party sockets", () => {
  const report = makeSyntheticReportV3();
  const arm = report.leadArm;
  const source = arm.network[1];
  arm.probes.adblockLists = { status: "complete" };
  arm.conditions.shieldsMode = "standard";
  arm.network.push({ ...source, id: 99, shields: { ...source.shields, matched: true, blocked: true } });
  arm.websockets = [{
    ...arm.websockets[0], id: 1, phase: "passive-load", domain: source.domain, registrableDomain: source.registrableDomain,
    thirdParty: true, url: "wss://" + source.domain + "/", framesSent: 1, framesReceived: 1, bytesSent: 1, bytesReceived: 1,
    entity: source.entity
  }];
  const { pdf } = render(report);
  assert.match(pdf, /Shields blocked 1 third-party request/);
  assert.match(pdf, /separate third-party WebSocket was recorded/);
  assert.doesNotMatch(pdf, /third-party domains? across/);
});

test("a socket attempt with neither frames nor a verified handshake stays unconfirmed", () => {
  const report = makeSyntheticReportV3({ leadArm: makeSyntheticArmV3({ network: [] }) });
  const arm = report.leadArm;
  arm.websockets = [{
    id: 1, phase: "passive-load", url: "wss://socket.example/chat", domain: "socket.example",
    registrableDomain: "socket.example", thirdParty: true, framesSent: 0, framesReceived: 0, bytesSent: 0,
    bytesReceived: 0, entity: null, startedAtMs: 100, closedAtMs: 500
  }];
  const { page, pdf, markdown } = render(report, "cookies");
  assert.match(page, /Connection unconfirmed/);
  for (const text of [page, pdf, markdown]) assert.match(text, /WebSocket attempt was recorded/);
  arm.websockets[0].handshakeConfirmed = true;
  const confirmed = render(report, "cookies");
  assert.doesNotMatch(confirmed.page, /Connection unconfirmed/);
  assert.match(confirmed.markdown, /separate third-party WebSocket was recorded/);
});

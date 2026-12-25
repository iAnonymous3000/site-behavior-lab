import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { parseCorrectionsLedger, reportCorrections } from "./corrections-ledger-model";
import { publishedReportCorrections, publishedReportCorrectionWire } from "./published-report-corrections";
import { committedReportCreatedAt } from "./committed-report-created-at";
import { readStoredScanReport } from "./scan-report-reader";
import { toReportView, publicWireForExportOrPersistence, readScanTransportPayload } from "./scan-report-view";
import { asLocalReport, shareForLoadedReport } from "./client-report-reader";
import { buildReportHeadline } from "./report-headline";
import { buildFindings } from "./report-findings";
import { buildRunFacts } from "./report-facts";
import { requestLogToCsv, requestLogRecordingState } from "./csv-export";
import ledger from "../public/corrections.json";

test("corrected archived purchase claims cannot lead the headline, findings or CSV without correction context", () => {
  const event = ledger.entries.find(e => e.state === "corrected")!;
  assert.ok(event);
  for (const id of event.reportIds) {
    const read = readStoredScanReport(JSON.parse(readFileSync(`public/reports/${id}.json`, "utf8")));
    assert.ok(read.ok);
    if (!read.ok) continue;
    const view = toReportView(read.stored);
    const context = publishedReportCorrections(id);
    assert.equal(context.suppressIndexing, true);
    const headline = buildReportHeadline(view);
    assert.equal(headline.semantic.story, "correction");
    assert.equal(headline.semantic.reassuring, false);
    assert.deepEqual(headline.stats, []);
    assert.match(headline.shareText, /correction/);
    assert.deepEqual(buildFindings(view, null).map(f => f.id), ["public-correction"]);
    const initial = readScanTransportPayload(read.stored.report);
    assert.equal(initial.kind, "report");
    if (initial.kind !== "report") continue;
    const local = asLocalReport(initial.loaded);
    assert.equal(shareForLoadedReport(local), null);
    const reopened = readScanTransportPayload(JSON.parse(JSON.stringify(publicWireForExportOrPersistence(local))));
    assert.equal(reopened.kind, "report");
    if (reopened.kind !== "report") continue;
    assert.equal(reopened.loaded.view.reportId, id);
    assert.equal(buildReportHeadline(reopened.loaded.view).semantic.story, "correction");
    assert.deepEqual(buildFindings(reopened.loaded.view, null).map(f => f.id), ["public-correction"]);
    const run = view.runs[0];
    const csv = requestLogToCsv(run.evidence.requests, requestLogRecordingState(run), context);
    assert.match(csv, /correction_event,correction_state,correction_summary,correction_url/);
    for (const correction of context.subjectEvents) assert.ok(csv.includes(correction.eventId));
  }
});


test("historical policy alias misses are unknown, not evidence that Amazon or Oracle was omitted", () => {
  const event = ledger.entries.find(e => e.eventId.endsWith("002"))!;
  assert.ok(event);
  let checked = 0;
  let withheld = 0;
  for (const id of event.reportIds) {
    if (publishedReportCorrections(id).suppressIndexing) continue;
    const read = readStoredScanReport(JSON.parse(readFileSync(`public/reports/${id}.json`, "utf8")));
    assert.ok(read.ok);
    if (!read.ok) continue;
    const view = toReportView(read.stored);
    for (const run of view.runs) {
      if (!run.evidence.privacyPolicy?.unmentionedEntities.some(name => name === "Amazon Ads" || name === "Oracle Advertising")) continue;
      const singleView = { ...view, runs: [run] };
      const finding = buildFindings(singleView, null).find(f => f.id === "privacy-policy");
      if (!finding) continue;
      // Some older visits now withhold the entire cross-check because
      // the recorded text may include executable page content.
      if (buildRunFacts(run).signals.policy.read === "code-possible") {
        assert.equal(finding.title, "Privacy-policy cross-check not established");
        assert.match(finding.lead, /page code as policy text/);
        assert.match(finding.detail ?? "", /Company mentions and policy statements recorded from that text are not used/);
        withheld++;
      } else {
        assert.match(finding.evidence ?? "", /historical alias matcher was incomplete/);
      }
      assert.doesNotMatch(finding.lead, /(?:Amazon Ads|Oracle Advertising).*sent requests.*matched none/);
      checked++;
    }
  }
  assert.ok(withheld > 0 && checked > withheld, "exercise full withholding and individual alias gaps");
});

test("a privacy replacement carries its removed original's correction context on every surface", () => {
  // Every replacement a privacy-superseded event names is checked. The floor
  // is the committed event: expected and checked both come from the parsed
  // ledger, so a refactor that stopped parsing the state would otherwise
  // leave both at zero and pass.
  const events = parseCorrectionsLedger(ledger).entries.filter(event => event.state === "privacy-superseded");
  assert.deepEqual(
    events.map(event => [event.eventId, event.reportIds.map((id, index) => [id, event.replacementReportIds?.[index]])]),
    [["SBL-CORR-2026-004", [
      ["20260727-f378d41658184b8e1b014ae2e41b8541", "20260727-4006618d80dc779268592042b119010e"],
      ["20260817-693b5bc1c455e1be2d0b42b4d8efa292", "20260817-8d7ada3c1897a6c494396ed15db32a53"]
    ]]]
  );
  const expected = events.reduce((count, event) => count + (event.replacementReportIds?.length ?? 0), 0);
  let checked = 0;
  for (const event of events) {
    for (const [index, originalId] of event.reportIds.entries()) {
      const replacementId = event.replacementReportIds?.[index] ?? "";
      // The pairing: a redacted copy keeps its original's scan date, and its
      // sidecar keeps the scan's creation clock, which falls on that date.
      assert.equal(replacementId.slice(0, 9), originalId.slice(0, 9), replacementId);
      for (const suffix of [".json", ".provenance.json"]) {
        assert.equal(existsSync(`public/reports/${originalId}${suffix}`), false, `${originalId}${suffix} is still published`);
      }
      const inherited = ledger.entries
        .filter(item => item.state !== "privacy-superseded" && item.reportIds.includes(originalId))
        .map(item => item.eventId);
      const context = publishedReportCorrections(replacementId);
      assert.equal(context.privacyReplacementOf, originalId);
      assert.deepEqual(context.subjectEvents.map(item => item.eventId), inherited);
      const wire = JSON.parse(publishedReportCorrectionWire(replacementId));
      assert.equal(wire.privacyReplacementOf, originalId);
      assert.deepEqual(wire.replacementEvents.map((item: { eventId: string }) => item.eventId), [event.eventId]);

      const read = readStoredScanReport(JSON.parse(readFileSync(`public/reports/${replacementId}.json`, "utf8")));
      assert.ok(read.ok);
      if (!read.ok) continue;
      const sidecar = JSON.parse(readFileSync(`public/reports/${replacementId}.provenance.json`, "utf8"));
      assert.equal(sidecar.createdAt, committedReportCreatedAt(read.stored), replacementId);
      assert.equal(sidecar.createdAt.slice(0, 10).replaceAll("-", ""), originalId.slice(0, 8), replacementId);
      const view = toReportView(read.stored);
      // Every surface keys its correction lookup on the identity inside the
      // wire, so a replacement that still names its original would show the
      // removal notice instead of the inherited context.
      assert.equal(view.reportId, replacementId);
      const current = context.currentSubjectEvent;
      if (current) assert.ok(buildReportHeadline(view).subhead.includes(current.eventId));
      const run = view.runs[0];
      const csv = requestLogToCsv(run.evidence.requests, requestLogRecordingState(run), context);
      for (const eventId of inherited) assert.ok(csv.includes(eventId), `${replacementId} CSV lost ${eventId}`);
      checked++;
    }
  }
  assert.equal(checked, expected);
  assert.equal(checked, 2);
});

// A literal `import()` would be downleveled to require() in the CommonJS test
// build, which cannot load file:// URLs; the Function wrapper keeps it native.
const nativeImport = new Function("specifier", "return import(specifier)") as (
  specifier: string
) => Promise<unknown>;

type StaticReportCorrections = {
  reportSubjectCorrectionEvents(corrections: unknown, reportId: string): { eventId: string }[];
  reportCorrectionSuppressesIndexing(corrections: unknown, reportId: string): boolean;
};

test("the static smoke expects every report's correction context the site gives it", async () => {
  // The smoke checks the built sitemap and exports against its own reading of
  // the ledger. It must read inheritance the way the site does, or a correct
  // build fails CI (or a wrong one passes).
  const smoke = (await nativeImport(
    pathToFileURL(path.join(process.cwd(), "scripts", "static-report-corrections.mjs")).href
  )) as StaticReportCorrections;
  const agree = (wire: typeof ledger, ids: Iterable<string>) => {
    const parsed = parseCorrectionsLedger(wire);
    let compared = 0;
    for (const id of ids) {
      const site = reportCorrections(parsed, id);
      assert.deepEqual(
        smoke.reportSubjectCorrectionEvents(wire, id).map(event => event.eventId),
        site.subjectEvents.map(event => event.eventId),
        id
      );
      assert.equal(smoke.reportCorrectionSuppressesIndexing(wire, id), site.suppressIndexing, id);
      compared++;
    }
    return compared;
  };
  const committed = readdirSync(path.join(process.cwd(), "public", "reports"))
    .filter(name => /^\d{8}-[a-f0-9]{32}\.json$/.test(name))
    .map(name => name.slice(0, -".json".length));
  const named = ledger.entries.flatMap(event => [...event.reportIds, ...(event.replacementReportIds ?? [])]);
  assert.ok(agree(ledger, new Set([...committed, ...named])) >= committed.length);

  // The only way to correct a privacy replacement is to name its removed
  // original. The site then keeps the replacement out of the sitemap, and the
  // smoke must expect that rather than fail the build that did it.
  const privacy = ledger.entries.find(event => event.state === "privacy-superseded")!;
  const replacementId = privacy.replacementReportIds![0];
  // The appended event takes the ID after the last committed one and a later
  // date. A fixed ID and date stop parsing as soon as the ledger publishes
  // that ID, or any event dated after them.
  const last = ledger.entries.at(-1)!;
  const publishedAt = new Date(Date.parse(last.publishedAt) + 1_000).toISOString();
  const year = publishedAt.slice(0, 4);
  const sequence = last.eventId.startsWith(`SBL-CORR-${year}-`)
    ? Number(last.eventId.slice(last.eventId.lastIndexOf("-") + 1)) + 1
    : 1;
  const later = {
    ...ledger,
    entries: [...ledger.entries, {
      eventId: `SBL-CORR-${year}-${String(sequence).padStart(3, "0")}`,
      publishedAt,
      state: "corrected",
      reportIds: [privacy.reportIds[0]],
      summary: "A later correction of the measurement both IDs record.",
      detailsUrl: "https://sitebehavior.org/corrections/"
    }]
  };
  assert.equal(reportCorrections(parseCorrectionsLedger(later), replacementId).suppressIndexing, true);
  assert.equal(smoke.reportCorrectionSuppressesIndexing(later, replacementId), true);
  agree(later, new Set(named));
});

test("a later clarification never lifts a correction, on the site, in a CSV or in the smoke", async () => {
  // The latest event alone used to decide: an active clarification appended
  // after a correction, for any reason, put the corrected report back in the
  // sitemap, the corpus and the findings board. A disposition stands until
  // something lifts it, and no event does.
  const smoke = (await nativeImport(
    pathToFileURL(path.join(process.cwd(), "scripts", "static-report-corrections.mjs")).href
  )) as StaticReportCorrections;
  const published = ledger.entries.find(event => event.state === "active")!.reportIds[0];
  assert.equal(reportCorrections(parseCorrectionsLedger(ledger), published).suppressIndexing, false);
  const last = ledger.entries.at(-1)!;
  const year = new Date(Date.parse(last.publishedAt) + 1_000).toISOString().slice(0, 4);
  let sequence = last.eventId.startsWith(`SBL-CORR-${year}-`)
    ? Number(last.eventId.slice(last.eventId.lastIndexOf("-") + 1))
    : 0;
  const appended = (offsetMs: number, state: "corrected" | "active", summary: string) => {
    sequence += 1;
    return {
      eventId: `SBL-CORR-${year}-${String(sequence).padStart(3, "0")}`,
      publishedAt: new Date(Date.parse(last.publishedAt) + offsetMs).toISOString(),
      state,
      reportIds: [published],
      summary,
      detailsUrl: "https://sitebehavior.org/corrections/"
    };
  };
  const correction = appended(1_000, "corrected", "A correction of one claim in this report.");
  const clarification = appended(2_000, "active", "A clarification about a different finding.");
  const later = { ...ledger, entries: [...ledger.entries, correction, clarification] };
  const site = reportCorrections(parseCorrectionsLedger(later), published);
  const csv = requestLogToCsv([{
    id: 1, domain: "shop.example", method: "GET", resourceType: "document", status: 200,
    thirdParty: false, url: "https://shop.example/", tracker: null, startedAtMs: 0
  }], "complete", site);
  const [header, row] = csv.split("\r\n");
  const column = (name: string) => row.split(",")[header.split(",").indexOf(name)];
  assert.equal(column("correction_state"), "corrected");
  assert.equal(column("correction_event"), site.subjectEvents.map(event => event.eventId).join(" "));
  assert.ok(csv.includes(correction.summary) && csv.includes(clarification.summary));
  assert.deepEqual(
    {
      suppressIndexing: site.suppressIndexing,
      current: site.currentSubjectEvent?.eventId,
      smoke: smoke.reportCorrectionSuppressesIndexing(later, published),
      subjectEvents: site.subjectEvents.at(-1)?.eventId
    },
    { suppressIndexing: true, current: correction.eventId, smoke: true, subjectEvents: clarification.eventId },
    "a later clarification never lifts a correction"
  );
});

test("the reviewed privacy hubs cannot support an omission claim, including on redacted replacements", () => {
  const ids = new Set<string>();
  for (const name of readdirSync("public/reports")) {
    if (!/^\d{8}-[a-f0-9]{32}\.json$/.test(name)) continue;
    const id = name.slice(0, -5);
    const correction = publishedReportCorrections(id);
    if (!correction.subjectEvents.some(e => e.eventId === "SBL-CORR-2026-005")) continue;
    ids.add(correction.privacyReplacementOf ?? id);
    const read = readStoredScanReport(JSON.parse(readFileSync(`public/reports/${name}`, "utf8")));
    assert.ok(read.ok);
    const view = toReportView(read.stored);
    const card = buildFindings(view, null).find(f => f.id === "privacy-policy");
    assert.equal(card?.claim?.mode, "unavailable", id);
    assert.match(card?.lead ?? "", /privacy hub.*SBL-CORR-2026-005/, id);
    assert.equal(card?.lookCloser, undefined);
  }
  assert.deepEqual(ids, new Set(ledger.entries.find(e => e.eventId === "SBL-CORR-2026-005")!.reportIds));
});

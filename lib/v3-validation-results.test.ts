import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import React from "react";
import { siteUrl } from "./site-url";
import { ONLINE_VERSION } from "./v3/online/protocol";
import { claimChecks } from "./v3/online/claim-check";
import { studyView } from "./v3/cases/portable";
import { checkCopy } from "./v3/cases/snapshot";
import { analyze } from "./v3/online/analysis";
import { openDownload } from "./v3/online/evidence";
import { summarizeRepeatabilitySnapshot } from "./v3-repeatability-snapshot";
import { countDetectorCases, evaluateV3Detectors } from "./v3-detector-evaluation";
import { loadTsxModule, renderTsxElement } from "./v3-test-render";
import { auditV3Coverage } from "./v3/measurement-coverage";
import { SCANNER_V3_VERSION } from "./v3/scanner/version";

test("agent validation separates field accuracy from constructed cases and replays the original coverage", async () => {
  const route = loadTsxModule<{ dynamic: string; GET(): Response }>("app/agents/validation.json/route.ts");
  assert.equal(route.dynamic, "force-static");
  const response = await route.GET().json();
  assert.equal(response.schema, "sbl-validation/1");
  assert.equal(response.fieldAccuracy, null);
  const online = response.onlineReceiver;
  const totals = readFileSync("research/v3-fieldwork/controlled-online-2026-12-26.json");
  const earlier = response.priorOnlineReceiver;
  assert.equal(earlier.fileSha256, createHash("sha256").update(
    readFileSync("research/v3-fieldwork/controlled-online-2026-12-25.json")).digest("hex"));
  assert.equal(earlier.protocol, "sbl-online/7");
  assert.equal(online.protocol, "sbl-online/8");
  assert.equal(earlier.gaps.length, 2);
  assert.equal(earlier.received.pageViews - earlier.observed.pageViews, 2);
  assert.deepEqual(earlier.received, online.received);
  assert.equal(online.visits, 254);
  assert.equal(online.matchingNonzero, 181);
  assert.equal(online.matchingZeros, 1851);
  assert.equal(online.headerChecks, 324);
  assert.equal(online.collectionComparisons, 96);
  assert.equal(online.fileSha256, createHash("sha256").update(totals).digest("hex"));
  assert.equal(online.visits * Object.keys(online.received).length, online.routeChecks);
  assert.equal(online.matchingZeros + online.matchingNonzero + online.gaps.length, online.routeChecks);
  assert.deepEqual(online.gaps, []);
  assert.deepEqual(online.received, online.observed);
  assert.doesNotMatch(totals.toString(), /https?:|sblcanary|localhost|127\.0\.0\.1|requestId|studySha256|checkpoints/i);
  const control = response.controlledPairs;
  assert.equal(control.chromiumSandboxRequested, true);
  const previous = readFileSync("research/v3-fieldwork/controlled-pairs-2026-12-25.json");
  assert.equal(createHash("sha256").update(previous).digest("hex"),
    "8b6c349759070d8d9cee57af6d43646dcce53315430be54be905de1c8b02eaa6");
  const retained = readFileSync("research/v3-fieldwork/controlled-pairs-2026-12-26.json");
  assert.equal(control.scannerVersion, "sbl-v3.37.0");
  assert.deepEqual(control.cases, JSON.parse(previous.toString()).cases);
  assert.equal(control.fileSha256, createHash("sha256").update(retained).digest("hex"));
  assert.ok(!/https?:|sblcanary|localhost|127\.0\.0\.1/i.test(retained.toString()));
  for (const { family, ...measured } of control.detectors) {
    const cases = control.cases.filter((r: { family: string }) => r.family === family);
    assert.equal(cases.length, family === "cname" ? 2 : family === "policy" ? 4 : 8);
    assert.deepEqual(measured, countDetectorCases(cases));
    assert.equal(measured.truePositive, cases.length / 2);
    assert.equal(measured.trueNegative, cases.length / 2);
  }
  assert.equal(control.detectors.length, 7);
  const windows = control.scrollWindows;
  assert.deepEqual(windows.timersMs, [300, 1000, 1800, 2700, 4500]);
  assert.deepEqual(windows.pairs.map((p: { waitMs: number }) => p.waitMs), [2000, 3000, 3000, 2000, 3000, 2000, 2000, 3000]);
  for (const { waitMs, visits } of windows.pairs) {
    assert.deepEqual(visits.map((v: { gpc: boolean }) => v.gpc), [false, true]);
    for (const v of visits) {
      assert.deepEqual(v.receivedTimersMs, waitMs === 2000 ? [300, 1000, 1800] : [300, 1000, 1800, 2700]);
      assert.equal(v.counted, v.receivedTimersMs.length);
      assert.equal(v.countedInLast500Ms, waitMs === 2000 ? 1 : 0);
      assert.ok(v.windowFromScrollStartMs >= waitMs);
    }
  }
  assert.deepEqual(control.pairs.map((p: { difference: number }) => p.difference), [0, -1, 1, 0]);
  for (const { visits, difference } of control.pairs) {
    assert.equal(visits.length, 2);
    assert.equal(visits[1].received - visits[0].received, difference);
    for (const visit of visits) {
      assert.equal(visit.received, visit.counted);
      assert.equal(visit.timing.countedRows, visit.counted);
      assert.equal(visit.timing.countedOffsetsAboveInputMarker, 0);
      assert.ok(!("countedRowsAfterInputPhase" in visit.timing));
      assert.equal(visit.timing.countedRowsStartedInFinalTwoSeconds, 1);
    }
  }
  const file = readFileSync("public/v3/manifest.json");
  assert.equal(response.publication.manifestSha256, createHash("sha256").update(file).digest("hex"));
  assert.equal(response.constructedMessages.scannerVersion, SCANNER_V3_VERSION);
  assert.deepEqual(response.constructedMessages.summaries, evaluateV3Detectors().summaries);
  const index = JSON.parse(readFileSync("lib/v3/cases/publications.json", "utf8"));
  assert.equal(index.manifest, response.publication.manifestSha256);
  assert.equal(index.items.flatMap((site: { comparisons: { supported: boolean }[] }) => site.comparisons)
    .filter((c: { supported: boolean }) => c.supported).length, response.publication.interpretation.sameSiteAnalyticsComparisons);
  if (response.publication.manifestSha256 === "3c61be0c607ce62363d76324d9a4c9e80c32c6b3839fbdfe1310e24a895cf751") {
    const { interpretation: run, selection } = response.publication;
    assert.equal(selection.attempted, 28);
    assert.equal(selection.omitted.length, 6);
    assert.equal(selection.omitted.filter((o: { reason: string }) => o.reason === "withheld after redaction review").length, 3);
    assert.deepEqual([run.visits, run.comparisonVisits, run.recordedComparisons,
      run.supportedComparisons, run.sameSiteAnalyticsComparisons], [66, 44, 34, 31, 24]);
  }
  // These counts describe a specific publication. A replacement sample
  // must never inherit its numbers.
  if (response.publication.manifestSha256 === "d4484f2d12d7d10506c1451ef1b931eb5d05f818b56c47bb0c33eee70930ca02") {
    assert.deepEqual(response.publication.interpretation, {
      visits: 78, withCutoff: 0, offsetsAboveMarker: 62, visitsAboveMarker: 6, reportsAboveMarker: 5,
      completeRequalified: 28, reportsRequalified: 10, recordedComparisons: 38,
      supportedComparisons: 34, comparisonVisits: 52, sameSiteAnalyticsComparisons: 26,
      byRecordedThirdPartyDomains: {
        belowFive: { baselines: 16, visitOrNetworkGaps: 1, visits: 32, supported: 29, noneSupported: 1 },
        fiveOrMore: { baselines: 10, visitOrNetworkGaps: 4, visits: 20, supported: 5, noneSupported: 6 },
        unknown: { baselines: 0, visitOrNetworkGaps: 0, visits: 0, supported: 0, noneSupported: 0 }
      }
    });
  }
});

test("published visitor counts replay from every named set of loopback studies and socket receipts", async () => {
  const route = loadTsxModule<{ GET(): Response }>("app/agents/validation.json/route.ts");
  const { priorOnlineReceiver, onlineReceiver, receiverReplay, replayResults, previousReplayResults, fieldAccuracy } = await route.GET().json();
  assert.equal(fieldAccuracy, null);
  assert.equal(receiverReplay.format, "sbl-loopback-replay/1");
  assert.equal(receiverReplay.producer, ONLINE_VERSION);
  assert.equal(receiverReplay.latestReplay, replayResults.core.protocol);
  assert.equal(replayResults.sameFixture, false);
  assert.equal(replayResults.sameCoreEvaluator, true);
  assert.equal(replayResults.comparedWith, previousReplayResults.core.protocol);
  assert.equal(replayResults.core.protocol, ONLINE_VERSION);
  assert.equal(replayResults.core.scenarios + replayResults.extensions.scenarios, 17);
  assert.equal(replayResults.core.visits + replayResults.extensions.visits, 313);
  assert.deepEqual(replayResults.core.gaps, []);
  assert.deepEqual(replayResults.extensions.gaps, []);
  const recordings = new Map([
    ["v7-core", priorOnlineReceiver], ["v8-core", onlineReceiver],
    ["v9-core", previousReplayResults.core], ["v9-extensions", previousReplayResults.extensions],
    ["v11-core", replayResults.core], ["v11-extensions", replayResults.extensions]
  ]);
  assert.deepEqual(receiverReplay.archives.map((a: { id: string }) => a.id).sort(), [...recordings.keys()].sort());
  for (const archive of receiverReplay.archives) {
    const expected = recordings.get(archive.id)!;
    assert.equal(archive.protocol, expected.protocol);
    const file = "public" + new URL(archive.url).pathname.replace(/^.*\/verification\//, "/verification/");
    assert.equal(archive.url, siteUrl(file.slice("public".length)));
    const bytes = readFileSync(file);
    assert.equal(bytes.length, archive.bytes);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), archive.sha256);
    const raw = gunzipSync(bytes, { maxOutputLength: 1024 * 1024 }).toString("utf8");
    assert.doesNotMatch(raw, /sblcanary|localhost|127\.0\.0\.1|bearer |@|\/Users\/|\/private\//i);
    const { schema, totals, scenarios } = JSON.parse(raw);
    assert.equal(schema, receiverReplay.format);
    const { fileSha256, ...stored } = expected;
    assert.deepEqual(totals, stored);
    assert.equal(createHash("sha256").update(JSON.stringify(totals, null, 2) + "\n").digest("hex"), fileSha256);
    assert.equal(scenarios.length, totals.scenarios);
    const subjects = new Set<string>();
    let visits = 0, comparisons = 0;
    for (const { id, study, receiver } of scenarios) {
      const text = JSON.stringify(study);
      assert.equal(createHash("sha256").update(text).digest("hex"), receiver.studySha256);
      const original = await openDownload(text);
      assert.equal(original.evidence.intent.version, expected.protocol);
      assert.equal(original.evidence.origin, "https://example.org");
      assert.equal(original.evidence.intent.requestId, "1".repeat(32));
      assert.ok(!original.receipt);
      subjects.add(id);
      const { matrix, all } = analyze(original);
      const slots = all.filter(s => s.visit);
      assert.equal(slots.length, receiver.rows.length);
      visits += slots.length;
      for (const { group, metrics, mode } of matrix) {
        const covered = group.filter(s => s.usable);
        const positive = covered.filter(s => {
          const i = slots.indexOf(s);
          assert.equal(receiver.rows[i].visit, i + 1);
          const row = receiver.rows[i];
          return row.pageViews || row.scrolls || row.frame || row.page || row.worker || row.pixel || row.conversion ||
            (id === "partial-fields" && (row.clarity || row.zaraz));
        });
        assert.equal(metrics.collection.tested, covered.length);
        assert.equal(metrics.collection.yes, positive.length);
        comparisons++;
        if (id === "contexts" && mode === "dnt") {
          const { planned, tested, yes } = metrics.pageView;
          assert.deepEqual([planned, tested, yes], archive.id === "v7-core" ? [2, 0, 0] : [2, 2, 2]);
        }
      }
      assert.equal(JSON.stringify(original), text);
    }
    if (archive.id.endsWith("-extensions")) {
      assert.deepEqual([...subjects].sort(), ["directory", "frame-banner", "partial-fields", "shadow-banner"]);
      assert.deepEqual([totals.visits, totals.matchingNonzero, totals.matchingZeros, totals.routeChecks], [59, 54, 438, 492]);
    } else assert.ok(subjects.has("contexts"));
    assert.equal(subjects.size, totals.scenarios);
    assert.equal(visits, totals.visits);
    assert.equal(comparisons, totals.collectionComparisons);
  }
});

test("the public validation section distinguishes decoder cases, eligible baselines and repeated visits", () => {
  const read = (file: string) => readFileSync("public/v3/" + file);
  const sample = auditV3Coverage(read("manifest.json"), read);
  const panel = evaluateV3Detectors();
  const controls = panel.cases.filter(row => row.group !== "limited");
  const { ValidationResults } = loadTsxModule<{ ValidationResults: React.FC }>(
    "app/methodology/validation-results.tsx", {
      "@/lib/v3-detector-evaluation": { evaluateV3Detectors: () => panel },
      "./validation-data": {
        ...loadTsxModule<Record<string, unknown>>("app/methodology/validation-data.ts"),
        publishedCoverage: () => sample
      }
    }
  );
  const render = () => renderTsxElement(React.createElement(ValidationResults));
  const html = render();
  const comparison = sample.interpretation;
  const groups = Object.values(comparison.byRecordedThirdPartyDomains);
  assert.equal(groups.reduce((n, g) => n + g.visits, 0), comparison.comparisonVisits);
  assert.equal(groups.reduce((n, g) => n + g.supported, 0), comparison.supportedComparisons);
  assert.equal(comparison.visits, sample.baselines + sample.comparisonArmsIgnored);
  assert.ok(html.includes(`${comparison.supportedComparisons} comparisons`));
  if (comparison.comparisonVisits) {
    assert.ok(html.includes(`<strong>${comparison.sameSiteAnalyticsComparisons} of ${comparison.comparisonVisits}</strong>`));
  }
  for (const { counts: c } of panel.summaries) {
    assert.ok(html.includes(`<td>${c.falseNegative} / ${c.truePositive + c.falseNegative}</td>`));
    assert.ok(html.includes(`<td>${c.falsePositive} / ${c.trueNegative + c.falsePositive}</td>`));
  }
  if (sample.selection) {
    assert.ok(html.includes(`We published ${sample.baselines} of ${sample.selection.attempted} attempted`));
    for (const { host, reason } of sample.selection.omitted) assert.ok(html.includes(host + " (" + reason + ")"));
  }
  assert.ok(html.includes(`Controlled tests · <code>${SCANNER_V3_VERSION}</code>`));
  assert.ok(html.includes(`Published examples · <code>${sample.scannerVersion}</code>`));
  assert.ok(html.includes(`${controls.length} of ${controls.length} examples`));
  assert.ok(html.includes("After a 2-second wait · 0 of 8 visits"));
  assert.ok(html.includes("After a 3-second wait · 8 of 8 visits"));
  assert.ok(html.includes("4.5 seconds"));
  for (const name of ["direct", "qualified", "examples"]) assert.ok(html.includes("policy-" + name + "-v10.json"));
  for (const file of ["policy-direct-v11.json", "policy-qualified-v11.json", "parameter-shapes-v11.json",
    "review-controls-v11.json", "receiver-2026-12-27-v11.json.gz", "receiver-2026-12-27-v11-extensions.json.gz"]) {
    assert.ok(html.includes("/verification/" + file));
  }
  assert.ok(html.includes("verify-receiver-samples.py --review"));
  assert.ok(html.includes("verify-receiver-samples.py --policy"));
  assert.ok(html.includes("receiver-2026-12-26-v9.json.gz"));
  assert.ok(html.includes("receiver-2026-12-26-v9-extensions.json.gz"));
  assert.ok(html.includes("The December 25 run missed two page views"));
  for (const day of [25, 26]) assert.ok(html.includes("/verification/receiver-2026-12-" + day + ".json.gz"));
  assert.ok(html.includes("found a literal value after 130,000 characters"));
  assert.ok(html.includes("found the test value at the end of a 512 KiB plain text upload"));
  assert.ok(html.includes("missed the value in a 524,289-byte upload, one byte over the limit"));
  assert.equal(html.split("<dt>").length - 1, sample.coverage.length);
  for (const row of sample.coverage) assert.ok(html.includes(`${row.coveredBaselines} of ${sample.baselines}</dd>`));
  assert.equal(html.includes("No site in this sample"), sample.candidateTriplets === 0);
  assert.equal(html.includes("The typing test was switched off"), sample.typingOff);

  // This dated development sample is independent of future seed rotations.
  const bytes = readFileSync("research/v3-fieldwork/examples-2026-12-17.json");
  assert.equal(createHash("sha256").update(bytes).digest("hex"),
    "73f1504f212d1cbbc9799b1732f3431eb957b8153267d6405653361091b1663f");
  const snapshot = JSON.parse(bytes.toString("utf8"));
  const result = summarizeRepeatabilitySnapshot(snapshot);
  assert.equal(result.sites, 27);
  assert.equal(snapshot.buildCommit, "10dc5829f0a5110ace4fd813f575cd38a3375bcc");
  assert.equal(snapshot.planSha256, "077957e5d12dcbfe0ee89d3eacc95d9e430bc39d6d709e1cf885b7df2b348c3c");
  assert.equal(snapshot.manifestSha256, "941317ca8f00f3b7e59e81ce13a278e52dfcf441619a9c487c44e55f412df810");
  assert.ok(html.includes(`<strong>${result.eligible} of ${result.sites} sites</strong>`));
  assert.ok(html.includes(`<strong>${result.changedRequests}</strong> <span>sites varied in total requests`));
  assert.ok(html.includes(`<strong>${result.varyingDomains}</strong> <span>sites varied in third-party domains`));
  assert.equal(html.split("Excluded · ").length - 1, result.sites - result.eligible);
  assert.equal(html.split("<td>None recorded</td>").length - 1, result.allEmpty);
  assert.equal(html.split("<td>Same set</td>").length - 1, result.stableNonempty);
  assert.equal(html.split("<td>Changed</td>").length - 1, result.varyingDomains);
  for (const site of snapshot.sites) {
    assert.ok(html.includes(`<th scope="row">${site.domain}</th>`));
    if (site.network.metrics) {
      const counts = site.network.metrics.visits.map((visit: { totalRequests: number }) => visit.totalRequests);
      assert.ok(html.includes(`<th scope="row">${site.domain}</th><td>${counts.join(" / ")}</td>`));
    }
  }

  // A detected event with the wrong label is a miss. A complete policy
  // retrieval alone cannot support a comparison with the network log.
  const event = controls.find(row => row.expectedLabel)!;
  event.labels = ["wrong-event"];
  panel.cases.find(row => row.id === "plain-524288-sent")!.observed = "absent";
  panel.cases.find(row => row.id === "plain-524289-sent")!.observed = "present";
  const network = sample.coverage.find(row => row.family === "network")!;
  network.reported.complete = 7;
  network.coveredBaselines = 5;
  const policy = sample.coverage.find(row => row.family === "policy")!;
  policy.reported.complete = 3;
  policy.coveredBaselines = 2;
  const changed = render();
  assert.ok(!changed.includes("found the test value at the end"));
  assert.ok(!changed.includes("missed the value in a 524,289-byte upload"));
  assert.ok(changed.includes(`${controls.length - 1} of ${controls.length} examples`));
  assert.ok(changed.includes("recorded 7 complete network logs. Only 5 visits"));
  assert.ok(changed.includes("read 3 policies. Only 2 visits"));
});

for (const version of [10, 11]) test("policy examples bind the text, receiver counts and reader answers in protocol " + version, async () => {
  const route = loadTsxModule<{ GET(): Response }>("app/agents/validation.json/route.ts");
  const data = await route.GET().json();
  const index = version === 10 ? data.policyExamples : data.reviewControls;
  const metadata = version === 10 ? "policy-examples-v10.json" : "review-controls-v11.json";
  const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
  const manifest = readFileSync("public/verification/" + metadata);
  assert.equal(index.sha256, digest(manifest));
  assert.equal(index.protocol, "sbl-online/" + version);
  assert.match(index.sourceRevision, /^[0-9a-f]{40}$/);
  assert.equal(index.counterUrl, siteUrl("/verification/" + metadata));
  const entries = JSON.parse(manifest.toString()).examples;
  assert.equal(entries.length, 2);
  assert.equal(index.examples.length, 2);
  assert.deepEqual(entries[0].receiver.slice(0, 10), entries[1].receiver);
  assert.equal(entries[0].notice.replace("this service.", "a fictional service."), entries[1].notice);
  for (const [i, example] of entries.entries()) {
    const item = index.examples[i];
    const qualified = !!i;
    assert.equal(item.id, qualified ? "qualified" : "direct");
    assert.equal(example.file, "policy-" + item.id + "-v" + version + ".json");
    assert.equal(item.url, siteUrl("/verification/" + example.file));
    assert.ok(!("notice" in item));
    const data = readFileSync("public/verification/" + example.file);
    assert.equal(item.sha256, digest(data));
    assert.equal(item.bytes, data.length);
    const raw = data.toString("utf8");
    assert.doesNotMatch(raw, /fixture-secret|1903376424|238572|1436613790|\/Users\/|127\.0\.0\.1|@|[?&]dt=/);
    const study = await openDownload(raw);
    assert.equal(study.evidence.origin, "https://example.org");
    assert.equal(study.evidence.intent.version, index.protocol);
    assert.ok(!study.receipt);
    const report = analyze(study);
    const checks = claimChecks(study, report);
    const copy = checkCopy(study, 2, example.notice, checks);
    assert.equal(copy.match, "normalized");
    assert.equal(copy.verified.length, qualified ? 0 : 4);
    assert.equal(checkCopy(study, 2, entries[1 - i].notice, checks).verified.length, 0);
    assert.deepEqual(Object.fromEntries(checks.map(c => [c.kind, c.status])), {
      "ga-field": qualified ? "inconclusive" : "scope-unchecked",
      "ga-expiry": qualified ? "inconclusive" : "scope-unchecked",
      "dnt-ads": qualified ? "inconclusive" : "observed", "identity-use": qualified ? "inconclusive" : "outside"
    });
    assert.equal(report.all.some(s => s.diagnostic), false);
    if (qualified) {
      assert.ok(checks.every(c => c.test === "scope" && c.document.context.block === 6));
      assert.equal(report.headline.key, "baseline");
      assert.ok(!report.flagged);
    } else {
      assert.equal(report.headline.key, "dnt-ads");
      const signal = checks.find(c => c.kind === "dnt-ads")!;
      assert.deepEqual(signal.measured.map(m => [m.yes, m.tested, m.planned]), [[3, 3, 3], [3, 3, 3], [0, 3, 3]]);
    }
    assert.equal(report.all.length, qualified ? 10 : 12);
    assert.equal(example.receiver.length, report.all.length);
    for (const [j, sample] of report.all.entries()) {
      assert.ok(sample.usable && sample.visit);
      const v = sample.visit;
      const requests = v.observed.requests;
      const matched = requests.filter(r => r.kind === "ga4" && r.owner === "page" && r.delivery === "response" && r.status === 204);
      const doc = requests.find(r => r.kind === "document")!;
      assert.deepEqual(example.receiver[j], {
        visit: j + 1, home: +(v.document === "entry"), dnt: +(doc.wire?.dnt === true), gpc: +(doc.wire?.gpc === true),
        tag: v.detail!.review!.flows.filter(f => f.route === "google-ads-tag" && f.status === 200).length,
        pageViews: matched.filter(r => r.events.includes("page_view")).length,
        titles: matched.filter(r => r.fields.includes("page-title")).length
      });
      if (v.document === "entry") {
        assert.equal(matched.length, 1);
        assert.ok(v.observed.after!.ttl.ga! > 12 * 86400 + 1);
      }
    }
  }
});

test("online request controls separate arrival, successful response, unknown status and opaque fields", async () => {
  const route = loadTsxModule<{ GET(): Response }>("app/agents/validation.json/route.ts");
  const { reviewControls, fieldAccuracy } = await route.GET().json();
  const { parameters: link } = reviewControls;
  const index = JSON.parse(readFileSync("public/verification/review-controls-v11.json", "utf8"));
  const data = readFileSync("public/verification/parameter-shapes-v11.json");
  assert.equal(fieldAccuracy, null);
  assert.equal(link.sha256, createHash("sha256").update(data).digest("hex"));
  assert.equal(link.bytes, data.length);
  assert.equal(link.url, siteUrl("/verification/parameter-shapes-v11.json"));
  assert.deepEqual([link.visits, link.sent204, link.sent503], [9, 36, 9]);
  assert.equal(index.parameters.sha256, link.sha256);
  assert.deepEqual(index.parameters.receiver.length, 9);
  assert.match(link.sourceRevision, /^[0-9a-f]{40}$/);
  const raw = data.toString("utf8");
  const bundle = await openDownload(raw);
  assert.equal(bundle.evidence.intent.version, ONLINE_VERSION);
  assert.equal(bundle.evidence.origin, "https://example.org");
  assert.ok(!bundle.receipt);
  const visits = analyze(bundle).all;
  assert.equal(visits.length, 9);
  for (const [i, sample] of visits.entries()) {
    assert.ok(sample.usable);
    const fields = sample.visit!.detail!.review!.parameters!;
    assert.equal(fields.omitted, 0);
    assert.equal(fields.rows.length, 5);
    const hints = (kind: (typeof fields.rows)[number]["hints"][number]) =>
      fields.rows.filter(r => r.hints.includes(kind));
    const successes = fields.rows.filter(r => r.status === 204);
    const missing = fields.rows.filter(r => r.status === null);
    assert.equal(hints("page-match").length, Number(i > 0));
    assert.deepEqual(hints("page-view").map(r => r.status).sort(), [204, null]);
    assert.equal(hints("web-address")[0].site, "example.net");
    assert.equal(hints("title-key")[0].sources[0], "path");
    const opaque = successes.filter(r => r.partial && r.sources.includes("body") && !r.hints.length);
    assert.deepEqual(index.parameters.receiver[i], { visit: i + 1, inputs: {
      address: hints("web-address").length, identifier: hints("identifier-key").length, title: hints("title-key").length,
      opaque: opaque.length, unconfirmed: missing.length, sent204: successes.length, sent503: 1
    } });
  }
  const cited = studyView(bundle, "cited");
  const line = cited.questions.find(q => q.id === "parameters")!;
  assert.match(line.answer, /45 requests with parameters were retained\. 36 matched a field or value pattern, 27 of those with a 2xx response/);
  assert.match(line.pointers[0], /\/detail\/review\/parameters\/rows\/\d+$/);
  for (const pointer of line.pointers) {
    const target = pointer.split("/").slice(1).reduce((v, key) => v[key], JSON.parse(raw));
    assert.ok(target.hints?.includes("page-match") || target.rows?.length === 5);
  }
  assert.doesNotMatch(JSON.stringify(studyView(bundle, "reduced")), /example\.net|parameters\/rows|page-view token/);
  // Development can serve the four download links on localhost. Allow only
  // those exact links in this index. The underlying evidence gets no exception.
  const links = new Set(["review-controls", "policy-direct", "policy-qualified", "parameter-shapes"]
    .map(name => siteUrl("/verification/" + name + "-v11.json")));
  const metadata = JSON.stringify(reviewControls, (_, value) => links.has(value) ? null : value);
  for (const text of [raw, metadata, JSON.stringify(cited), JSON.stringify(index)]) {
    assert.doesNotMatch(text, /some_key|fixture-secret|accountId|localhost|127\.0\.0\.1|\/private\/|\/Users\//);
  }
});

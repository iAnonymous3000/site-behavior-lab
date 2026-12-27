import { analyticsResponseRowsV3 } from "./v3/analytics-evidence";
import { agentMethodologyV3 } from "./v3/agent-methodology";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { findingsMarkdown, findingsV3, visitFindings, visitSentence } from "./v3/findings";
import { renderReportV3PrintHtml } from "./v3/pdf/browser-rendering-pdf";
import { prepareInspection } from "./v3/inspect";
import { describeVisitComparisonsV3, renderVisitComparisonsHtmlV3 } from "./v3/comparison-presentation";
import { readPublishedManifest, readAgentReport } from "./v3/agent-reports";
import { runSblCli } from "./v3/cli";
import { countProbeStatusV3 } from "./v3/count-format";
import { cases, reviewPath } from "./v3/cases/questions";
import { validateScanReportV3 } from "./v3/schema";
import { timingDescription, visitTiming } from "./v3/visit-timing";
import { requestBreakdown } from "./v3/request-breakdown";
import { toPublicScanReportV3 } from "./v3/public-report";
import { makeSyntheticReportV3 } from "./v3-test-fixtures";
import { SCANNER_V3_VERSION } from "./v3/scanner/version";

const id = "20261219-165fce3fb1e07ca3bed5fc3312339e8f";
// Raw v3 bytes from the December 19 manifest, independent of weekly refreshes.
const path = `test-fixtures/v3/${id}.json`;
const sha = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");
const example = () => prepareInspection(JSON.parse(readFileSync(path,"utf8")));

test("the summary distinguishes network comparisons from incomplete analytics totals", () => {
  const report = example();
  const describe = () => describeVisitComparisonsV3(report);
  assert.doesNotMatch(describe().summary, /withheld/);
  report.comparisonArms[0].probes.beacons = { status: "partial", reason: "payload-inspection-incomplete" };
  const one = describe();
  assert.match(one.summary, /Network comparisons available · 2 of 2\. Analytics totals withheld in 1 of 2 available pairs/);
  assert.match(one.rows[0].note, /Analytics comparison withheld/);
  assert.doesNotMatch(one.rows[1].note, /Analytics comparison withheld/);
  report.leadArm.probes.beacons = { status: "partial", reason: "payload-inspection-incomplete" };
  const both = describe();
  assert.match(both.summary, /Analytics totals withheld in 2 of 2 available pairs/);
  assert.ok(renderVisitComparisonsHtmlV3(both, s => s).includes(both.summary));
  report.comparisons = report.comparisons.slice(0, 1);
  assert.match(describe().summary, /Network comparisons available · 1 of 2\. Analytics totals withheld for this pair/);
  report.comparisons = [];
  assert.equal(describe().available, 0);
  assert.doesNotMatch(describe().summary, /available pairs/);
});

test("partial analytics keeps only linked responses, separately for each arm", () => {
  const report = example();
  const arms = [report.leadArm, report.comparisonArms[0]];
  for (const arm of arms) arm.probes.beacons = {status:"partial", reason:"payload-inspection-incomplete"};
  const comparison = () => findingsV3(report).comparisons[0];
  // An older aggregate has several successful responses at the same host, including ordinary scripts.
  assert.doesNotMatch(comparison().analyticsGap!, /its 2xx response/);
  const responseRows = () => findingsV3(report).visits.map(v => analyticsResponseRowsV3(v.analytics));
  assert.ok(responseRows().every(rows => rows.size === 0));
  const links = arms.map(arm => arm.network.findIndex(row =>
    row.domain === arm.beacons[0].endpointHost && new URL(row.url).pathname === "/g/collect" && row.status === 200));
  report.provenance.scannerVersion = SCANNER_V3_VERSION;
  for (const [i,arm] of arms.entries()) arm.beacons[0].responseRequestId = arm.network[links[i]].id;
  assert.deepEqual(responseRows().slice(0,2).map(rows => rows.get(0)), links);
  assert.match(visitSentence(findingsV3(report).visits[0]), /At least .*matching request received a 2xx response/);
  const both = comparison();
  assert.equal(both.answer, null);
  assert.match(both.analyticsGap!, /its 2xx response were recorded in both visits/);
  assert.match(both.analyticsGap!, /Visit 1 had incomplete request body inspection.*Visit 2 had incomplete request body inspection/);
  assert.ok(both.evidence.includes("/leadArm/network/" + links[0]));
  assert.ok(both.evidence.includes("/comparisonArms/0/network/" + links[1]));
  assert.ok(findingsMarkdown(report).join("\n").includes(both.analyticsGap!));
  const exported = JSON.parse(JSON.stringify(toPublicScanReportV3(report)));
  for (const view of ["json", "display", "seed"] as const) {
    const copy = toPublicScanReportV3(exported, view);
    assert.equal(copy.leadArm.beacons[0].responseRequestId, arms[0].network[links[0]].id);
    assert.equal(copy.comparisonArms[0].beacons[0].responseRequestId, arms[1].network[links[1]].id);
    assert.equal(findingsV3(copy).comparisons[0].analyticsGap, both.analyticsGap);
  }
  const print = renderReportV3PrintHtml(exported);
  assert.match(print, /matching request received a 2xx response/);
  assert.match(print, /its 2xx response were recorded in both visits/);
  const row = arms[1].network[links[1]];
  const original = structuredClone(row);
  for (const change of [{status:null}, {status:503}, {fromServiceWorker:true}, {method:"OPTIONS"},
    {shields:{...original.shields,blocked:true}}]) {
    Object.assign(row, original, change);
    assert.equal(responseRows()[1].has(0), false);
    assert.doesNotMatch(visitSentence(findingsV3(report).visits[1]), /2xx response/);
    const one = comparison();
    assert.equal(one.answer, null);
    assert.match(one.analyticsGap!, /its 2xx response were recorded in visit 1\./);
    assert.ok(!one.evidence.includes("/comparisonArms/0/network/" + links[1]));
    assert.ok(validateScanReportV3(report).some(issue => issue.includes("responseRequestId")));
  }
  arms[1].network[links[1]] = original;
  assert.ok(!validateScanReportV3(report).some(issue => issue.includes("responseRequestId")));
  arms[1].beacons[0].responseRequestId = arms[1].network[0].id;
  assert.ok(validateScanReportV3(report).some(issue => issue.includes("responseRequestId")));
  delete arms[0].beacons[0].responseRequestId;
  assert.doesNotMatch(comparison().analyticsGap!, /its 2xx response/);
});

test("the domain breakdown partitions counted rows, without assigning a redirect to a blocked host", () => {
  const arm = makeSyntheticReportV3().leadArm;
  const [own, third] = arm.network;
  const redirectChain = ["https://first.test/", "https://second.test/"];
  const blocked = { ...third, shields: { ...third.shields, blocked: true } };
  arm.network = [own, { ...third, resourceType: "image", status: null },
    { ...third, resourceType: "script", redirectChain }, { ...blocked, redirectChain },
    blocked, { ...third, fromServiceWorker: true }, { ...third, preflightAnsweredLocally: true }];
  arm.summary.thirdPartyRequests = 3;
  assert.deepEqual(requestBreakdown(arm, own.domain), { recorded: 3, redirectOnly: 1, otherFinal: 0,
    largest: [{ index: 1, rows: 2, visualResources: 1, scripts: 1, unconfirmed: 1 }] });
  for (let i = 0; i < 6; i++) {
    arm.network.push({ ...third, registrableDomain: i + ".test" });
    arm.summary.thirdPartyRequests++;
  }
  const many = requestBreakdown(arm, own.domain)!;
  assert.deepEqual(many.largest.map(g => g.index), [1, 7, 8, 9, 10]);
  assert.equal(many.otherFinal, 2);
  assert.doesNotMatch(JSON.stringify(many), /\.test|google/i);
  arm.summary.thirdPartyRequests++;
  assert.equal(requestBreakdown(arm, own.domain), null);
  arm.summary.thirdPartyRequests--;
  arm.probes.network = { status: "unavailable" };
  assert.equal(requestBreakdown(arm, own.domain), null);
});

test("the request window ends at capture, never at an interaction or the last request", () => {
  const report = makeSyntheticReportV3();
  const arm = report.leadArm;
  arm.durationMs = 9000;
  arm.network[0].startedAtMs = 100;
  arm.network[1].startedAtMs = 4100;
  const prior = visitTiming(arm);
  assert.equal(prior.networkCutoffMs, null);
  assert.equal(prior.rowsStartedInFinalTwoSeconds, null);
  assert.equal(prior.lastRecordedStartMs, 4100);
  assert.match(timingDescription(arm), /cutoff unknown.*4\.100 s/);
  arm.capture = { networkCutoffMs: 6100, initialIdle: "not-observed", startOffsetMs: 500, browser: "headless-chromium",
    navigationAgent: "headless-chrome", launchOrder: 1, attempt: 1 };
  const overlap = structuredClone(arm);
  overlap.capture!.startOffsetMs = 5100;
  const current = visitTiming(overlap, arm);
  assert.equal(current.overlapWithBaselineMs, 1500);
  assert.equal(current.rowsStartedInFinalTwoSeconds, 1);
  assert.equal(current.countedRowsStartedInFinalTwoSeconds, 1);
  assert.equal(current.countedRowsStartedInFinalHalfSecond, 0);
  const ongoing = structuredClone(overlap);
  ongoing.network[1].startedAtMs = 5600;
  assert.equal(visitTiming(ongoing).countedRowsStartedInFinalHalfSecond, 1);
  assert.match(timingDescription(ongoing), /1 counted request began in the last half second/);
  ongoing.network[1].fromServiceWorker = true;
  assert.equal(visitTiming(ongoing).countedRowsStartedInFinalHalfSecond, 0);
  assert.match(timingDescription(overlap, arm), /6\.100 s.*quiet network.*1\.500 s/);
  assert.deepEqual(toPublicScanReportV3(report).leadArm.capture, arm.capture);
  assert.equal(findingsV3(report).visits[0].timing.countedRows, arm.summary.totalRequests);
  overlap.capture!.startOffsetMs = 6600;
  assert.equal(visitTiming(overlap, arm).overlapWithBaselineMs, 0);
  overlap.network[1].startedAtMs = 6200;
  assert.equal(visitTiming(overlap).clocksDisagree, true);
  assert.equal(visitTiming(overlap).countedRowsStartedInFinalTwoSeconds, null);
  assert.equal(visitTiming(overlap).countedRowsStartedInFinalHalfSecond, null);
  for (const n of [-1, 2.3, 9001, NaN]) {
    arm.capture.networkCutoffMs = n;
    assert.ok(validateScanReportV3(report).some(s => s.includes("capture")));
  }
});

test("capture metadata cannot mix attempts, duplicate a launch or carry a raw header", () => {
  const report = makeSyntheticReportV3();
  const timing = { networkCutoffMs: 20, initialIdle: "observed", startOffsetMs: 0, browser: "headless-chromium",
    navigationAgent: "headless-chrome", launchOrder: 1, attempt: 1 } as const;
  report.leadArm.capture = { ...timing, launchOrder: 2 };
  const second = structuredClone(report.leadArm);
  second.armId = "gpc-enabled";
  report.comparisonArms = [second];
  second.capture = timing;
  const issues = () => validateScanReportV3(report).filter(s => s.includes("capture"));
  assert.deepEqual(issues(), []);
  for (const invalid of [{ launchOrder: 2 }, { launchOrder: 3 }, { startOffsetMs: null }, { attempt: 2 },
    { attempt: 0 }, { startOffsetMs: Number.MAX_SAFE_INTEGER }, { navigationAgent: "full header" },
    { userAgent: "full header" }, { browser: "unknown" }, { initialIdle: "probably" }]) {
    second.capture = Object.assign({}, timing, invalid);
    assert.ok(issues().length, JSON.stringify(invalid));
  }
  delete second.capture;
  assert.equal(visitTiming(second, report.leadArm).overlapWithBaselineMs, null);
});

test("the archived Mozilla comparison separates same-site beacons from third-party tracking",async()=>{
  const input = readFileSync(path);
  assert.equal(sha(input),"4f84c033931a6e558386f1e1f1a851f5c8d91686473e319bb36baf3b04e0c3f9");
  const report = example();
  const result = findingsV3(report);
  assert.equal(result.interpretationVersion, 5);
  assert.ok(agentMethodologyV3().interpretation.version.includes("interpretationVersion " + result.interpretationVersion));
  assert.ok(result.comparisons.every(c => c.analyticsGap === null));
  assert.deepEqual(result.visits.map(v=>v.analytics.sameSiteRequests),[8,8,0]);
  assert.deepEqual(result.visits.map(v=>v.tracked),[1,0,0]);
  assert.deepEqual(result.visits.map(v=>v.cookies),[2,2,0]);
  assert.match(result.visits[1].answer,/same-site/i);
  assert.match(result.comparisons[0].answer!,/both visits/);
  assert.match(result.comparisons[1].answer!,/Only the baseline visit/);
  assert.ok(!result.visits.some(v=>v.clicked));
  assert.ok(result.visits[0].analytics.groups[0].events.includes("page_view"));
  let text = "";
  assert.equal(await runSblCli(["findings",path,"--expected-sha256",sha(input)],{stdout:s=>text+=s}),0);
  assert.deepEqual(JSON.parse(text),{sourceSha256:sha(input),root:"",...result});
  assert.equal(sha(readFileSync(path)),sha(input));
});

test("missing observations cannot support absence or a clean comparison",()=>{
  for(const probe of ["network","beacons"] as const){
    for(const status of ["partial","unavailable","skipped"] as const){
      const report=example();
      report.comparisonArms[1].probes[probe]={status};
      const answers=findingsV3(report);
      assert.equal(answers.visits[2].analytics.sameSiteRequests,null);
      assert.equal(answers.comparisons[1].answer,null);
      const gap = answers.comparisons[1].analyticsGap;
      assert.ok(gap && findingsMarkdown(report).join("\n").includes(gap));
      assert.ok(answers.comparisons[1].evidence.includes("/comparisonArms/1/probes"));
      if (probe === "beacons") assert.match(gap, /visit 3, the analytics check was incomplete/);
      assert.match(visitSentence(answers.visits[2]),/unknown/);
    }
  }
  const report=example();
  report.leadArm.probes.beacons.omittedCount=1;
  const floor=findingsV3(report);
  assert.match(visitSentence(floor.visits[0]),/At least 8/);
  assert.ok(floor.comparisons.every(c=>c.answer===null));
  report.leadArm.probes.network.status="unavailable";
  const withheld=findingsV3(report).visits[0];
  assert.equal(withheld.tracked,null);
  assert.equal(withheld.analytics.sameSiteRequests,null);
  assert.equal(withheld.analytics.groups.length,0);
  const outside=withheld.questions.find(q=>q.topic==="destinations")!;
  assert.match(outside.answer,/insufficient/);
  assert.deepEqual(outside.exampleRequests,[]);
});

test("a contradicted host, blocked requests, preflights and service-worker responses cannot substantiate a group",()=>{
  for(const change of ["host","party","blocked","preflight","worker","count"]){
    const r=example(),a=r.leadArm,group=a.beacons[0];
    for(const item of a.network){
      if(change==="blocked")item.shields.blocked=true;
      if(change==="worker")item.fromServiceWorker=true;
      if(change==="preflight")item.method="OPTIONS";
    }
    if(change==="host")group.endpointHost="missing.example.org";
    if(change==="party")group.firstPartyEndpoint=false;
    if(change==="count")group.requests=1e9;
    const f=findingsV3(r);
    assert.equal(f.visits[0].analytics.sameSiteRequests,null,change);
    assert.equal(f.visits[0].analytics.unsupported,true,change);
    assert.equal(f.comparisons[0].answer,null,change);
  }
});

test("answers project a closed vocabulary and point into the exact published evidence",()=>{
  const marker="privateMarker123";
  const r=example(),b=r.leadArm.beacons[0];
  b.events.push(marker);
  r.highlights[0].title = marker;
  r.leadArm.network[0].url="https://example.org/"+marker;
  const safe=JSON.stringify([findingsV3(r),findingsMarkdown(r)]);
  assert.ok(!safe.includes(marker) && !safe.includes("mozilla.org"));
  for(const entry of readPublishedManifest().reports){
    const bytes=readFileSync("public/v3/"+entry.file);
    assert.equal(sha(bytes),entry.sha256);
    const report=prepareInspection(JSON.parse(bytes.toString()));
    const findings=findingsV3(report);
    const review=cases.find(c=>c.reportId===entry.reportId && c.sha256===entry.sha256);
    assert.equal(findings.review?.path,review && reviewPath(review));
    if(review){
      assert.equal(findings.review?.reviewed, review.reviewed);
      const copy=structuredClone(report);
      copy.leadArm.network[0].status=418;
      assert.equal(findingsV3(copy).review,null,"a copied ID is not a reviewed observation");
    }
    const agent=readAgentReport(entry.reportId)!;
    assert.equal(findings.visits[0].lead.title, visitFindings(report.leadArm, report.highlights).title);
    assert.ok(agent.markdown.includes(findings.visits[0].lead.title));
    for (const v of findings.visits) {
      const key = v.lead.path.slice(v.path.length + 1);
      const arm = v.visit === 1 ? report.leadArm : report.comparisonArms[v.visit - 2];
      assert.ok(Object.hasOwn(arm, key));
    }
    assert.equal(sha(agent.findings),agent.entry.findingsSha256);
    assert.deepEqual(Object.keys(agent.entry).sort(), Object.keys(agentMethodologyV3().reportFields).sort());
    assert.deepEqual(JSON.parse(agent.findings),{sourceUrl:agent.entry.sourceUrl,sourceSha256:entry.sha256,...findings});
    const arms=[report.leadArm,...report.comparisonArms];
    assert.equal(arms.length,findings.visits.length);
    for(const [i,arm] of arms.entries()){
      const v=findings.visits[i];
      assert.equal(v.timing.recordedRows,arm.network.length);
      assert.equal(v.timing.countedRows,arm.summary.totalRequests,entry.reportId);
      assert.equal(v.probes.length,12);
      for(const reading of v.probes){
        const source=arm.probes[reading.probe];
        assert.equal(reading.status,countProbeStatusV3(source)??null);
        if(source)assert.equal(reading.path,v.path+"/probes/"+reading.probe);
      }
      assert.equal(v.path,i===0?"/leadArm":"/comparisonArms/"+(i-1));
      if(!v.analytics.complete)assert.notEqual(v.analytics.sameSiteRequests,0);
      if(!v.trackingComplete)assert.notEqual(v.tracked,0);
      if(v.tracked && !v.analytics.allRequests && v.analytics.complete){
        assert.ok(v.answer.includes(String(v.tracked)) && v.answer.includes("tracking criteria"));
      }
      assert.ok(v.questions.length>=7);
      for(const q of v.questions){
        for(const path of q.evidence){
          let object:unknown=report;
          for(const k of path.slice(1).split("/")) object=Reflect.get(object as object,k);
          assert.notEqual(object,undefined,path);
        }
        for(const n of q.exampleRequests){
          const r=arm.network[n];
          assert.ok(r.thirdParty && !r.shields.blocked && !r.fromServiceWorker && r.method!=="OPTIONS");
          assert.ok(r.status && r.status>=200 && r.status<300);
        }
      }
      for(const g of v.analytics.groups){
        const group=arm.beacons[g.index];
        assert.equal(group.requests,g.requests);
        for(const p of g.exampleResponsesAtHost){
          const row=arm.network[Number(p.split("/").pop())];
          assert.ok(row.status && !row.shields.blocked && !row.fromServiceWorker && row.method!=="OPTIONS");
          assert.equal(row.domain,group.endpointHost);
        }
      }
    }
    assert.equal(findings.comparisons.filter(c=>c.comparable).length,report.comparisons.length);
    for(const c of findings.comparisons){
      if(c.answer)assert.ok(c.comparable && findings.visits[0].analytics.complete && findings.visits[c.visit-1].analytics.complete);
      assert.equal(c.delta===null,!c.comparable);
      assert.equal(Boolean(c.reason),!c.comparable);
      assert.equal(Boolean(c.analyticsGap), c.answer === null);
      for (const path of c.evidence) {
        assert.notEqual(path.split("/").slice(1).reduce<unknown>((o, k) =>
          (o as Record<string, unknown>)[k], report), undefined);
      }
      if(c.delta)assert.equal(c.delta.requests,arms[c.visit-1].summary.totalRequests-arms[0].summary.totalRequests);
    }
  }
});

test("outside hosts without a beacon summary remain inspectable without a guessed request join", () => {
  const report = makeSyntheticReportV3();
  const arm = report.leadArm;
  const third = arm.network[1];
  const row = { ...third, domain: "outside.test", registrableDomain: "outside.test", status: 200,
    url: "https://outside.test/", thirdParty: true, method: "POST" };
  arm.network.push(row, { ...row, id: 2000 }, { ...row, domain: "failed.test", status: 503 },
    { ...row, domain: "worker.test", fromServiceWorker: true },
    { ...row, domain: "preflight.test", method: "OPTIONS" });
  const coverage = () => findingsV3(report).visits[0].hostCoverage!;
  const c = coverage();
  assert.ok(c.withoutSummary && c.withoutSummary <= c.responding);
  assert.equal(c.examples.filter(e => arm.network[e.index].domain === row.domain).length, 1);
  assert.ok(c.examples.every(e => !/worker|preflight|failed/.test(arm.network[e.index].domain)));
  assert.ok(c.examples.every(e => e.path === "/leadArm/network/" + e.index));
  assert.doesNotMatch(JSON.stringify(c), /outside\.test/);
  arm.probes.beacons = { status: "unavailable" };
  assert.equal(coverage().withoutSummary, null);
  arm.probes.network = { status: "unavailable" };
  assert.equal(coverage(), null);
});

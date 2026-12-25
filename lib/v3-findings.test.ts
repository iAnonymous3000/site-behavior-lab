import { agentMethodologyV3 } from "./v3/agent-methodology";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { findingsMarkdown, findingsV3, visitSentence } from "./v3/findings";
import { prepareInspection } from "./v3/inspect";
import { readPublishedManifest, readAgentReport } from "./v3/agent-reports";
import { runSblCli } from "./v3/cli";

const id = "20261219-165fce3fb1e07ca3bed5fc3312339e8f";
// Raw v3 bytes from the December 19 manifest, independent of weekly refreshes.
const path = `test-fixtures/v3/${id}.json`;
const sha = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");
const example = () => prepareInspection(JSON.parse(readFileSync(path,"utf8")));

test("the archived Mozilla comparison separates same-site beacons from third-party tracking",async()=>{
  const input = readFileSync(path);
  assert.equal(sha(input),"4f84c033931a6e558386f1e1f1a851f5c8d91686473e319bb36baf3b04e0c3f9");
  const report = example();
  const result = findingsV3(report);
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
  r.leadArm.network[0].url="https://example.org/"+marker;
  const safe=JSON.stringify([findingsV3(r),findingsMarkdown(r)]);
  assert.ok(!safe.includes(marker) && !safe.includes("mozilla.org"));
  for(const entry of readPublishedManifest().reports){
    const bytes=readFileSync("public/v3/"+entry.file);
    assert.equal(sha(bytes),entry.sha256);
    const report=prepareInspection(JSON.parse(bytes.toString()));
    const findings=findingsV3(report);
    const agent=readAgentReport(entry.reportId)!;
    assert.equal(sha(agent.findings),agent.entry.findingsSha256);
    assert.deepEqual(Object.keys(agent.entry).sort(), Object.keys(agentMethodologyV3().reportFields).sort());
    assert.deepEqual(JSON.parse(agent.findings),{sourceUrl:agent.entry.sourceUrl,sourceSha256:entry.sha256,...findings});
    const arms=[report.leadArm,...report.comparisonArms];
    assert.equal(arms.length,findings.visits.length);
    for(const [i,arm] of arms.entries()){
      const v=findings.visits[i];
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
    for(const c of findings.comparisons)if(c.answer)
      assert.ok(c.comparable && findings.visits[0].analytics.complete && findings.visits[c.visit-1].analytics.complete);
  }
});

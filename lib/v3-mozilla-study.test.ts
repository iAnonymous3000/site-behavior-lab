import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { publishedStudies, studyAssets, studyIndex } from "./v3/mozilla-study";
import { runSblCli } from "./v3/cli";
import { openInvestigation } from "./v3/inspect";
import { readJourney } from "./v3/journey/evidence";
import { journeyFindings } from "./v3/journey/findings";

test("the offline verifier, CLI, private file reader and public findings agree on all three digests and 90 visits", async t=>{
  const dir=await mkdtemp(join(tmpdir(),"public-study-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const index=studyIndex();
  let profiles=0, visits=0;
  for(const id of publishedStudies) {
    const {file,result,files}=studyAssets(id);
    for(const asset of files) {
      assert.equal(createHash("sha256").update(asset.text).digest("hex"),asset.sha256);
      assert.equal(Buffer.byteLength(asset.text),asset.size);
      const published=index.experiments.find(s=>s.id===id)!.files.find(f=>f.url===index.url+asset.name);
      assert.equal(published?.bytes,asset.size);
      assert.equal(published?.sha256,asset.sha256);
      await writeFile(join(dir,asset.name),asset.text,{flag:"wx"});
    }
    const [input,plan,output]=files;
    const opened=await openInvestigation(new File([input.text],input.name),new AbortController().signal);
    assert.ok("journey" in opened);
    assert.equal(opened.sha256,input.sha256);
    assert.deepEqual(opened.journey,file);
    assert.deepEqual(journeyFindings(opened.journey),result);
    assert.equal(result.withGaps,0);
    profiles+=result.profiles;
    visits+=result.plannedVisits;
    let out="";
    assert.equal(await runSblCli(["findings",join(dir,input.name),"--expected-sha256",input.sha256,
      "--plan",join(dir,plan.name)],{stdout:str=>out+=str}),0);
    assert.equal(out,output.text);
    for(const c of [...result.checks,...result.controls.flatMap(r=>r.cells)]) {
      assert.equal(c.unknown,0);
      for(const receipt of c.records) {
        for(const pointer of [receipt.path,...receipt.rows]) {
          const value=pointer.slice(1).split("/").reduce((item,key)=>Reflect.get(item,key),file as object);
          assert.ok(value);
        }
      }
    }
  }
  assert.deepEqual([profiles,visits],[32,90]);
  const script="scripts/verify-mozilla-study.mjs";
  const run=(...extra:string[])=>execFileSync(process.execPath,[script,...extra],{encoding:"utf8"});
  assert.match(run(),/PASS · 90 visits/);
  assert.equal(run(),run(dir));
  for(const asset of studyAssets("controls").files.slice(0,2)){
    await writeFile(join(dir,asset.name),asset.text+" ");
    assert.equal(spawnSync(process.execPath,[script,dir]).status,1);
    await writeFile(join(dir,asset.name),asset.text);
  }
});

test("the reproducible results include both negative controls and the pre-existing cookie visit",()=>{
  const {result}=studyAssets("controls");
  const counted=Object.fromEntries(result.checks.map(c=>[c.key,[c.yes,c.tested]]));
  assert.deepEqual(counted,{
    "prior-id":[2,2],"reused-id":[0,2],"saved-refusal":[2,2],"open-scroll":[2,2],reopen:[0,2],"first-field":[4,4],"field-control":[4,4],
    untouched:[0,2],preselected:[10,10],"pre-choice":[10,10],advertising:[2,2],
    "refusal-cookie":[2,2],"cross-page":[2,2],telemetry:[2,2],combined:[0,2],
    "queryMarker-1":[2,2],"fragmentMarker-1":[0,2],"attribution-2":[6,6],"link-control-2":[0,2],
    "queryMarker-2":[2,2],"fragmentMarker-2":[0,2]
  });
  assert.deepEqual(result.split.map(r=>[r.variant,r.channel,r.page]),
    [["gpc","account",2],["gpc","stripe",2],["dnt","account",2],["dnt","stripe",2]]);
  assert.equal(result.differences.some(c=>c.variant==="gpc-header" || c.variant==="dnt-header"),false);
  const prior=studyAssets("withdrawal").result;
  assert.deepEqual(prior.checks.map(c=>[c.key,c.yes,c.tested]),[["withdraw-analytics",2,2],["withdraw-stripe",2,2]]);
  assert.ok(prior.controls.flatMap(r=>r.cells).every(c=>!c.yes && c.tested===2));
  assert.throws(()=>studyAssets("__proto__" as never));
});

test("a missing signal, uncertain ID or unobservable visit cannot turn into a verified difference",()=>{
  const {file}=studyAssets("controls");
  const dnt=file.profiles.find(p=>p.variant==="dnt")!;
  dnt.visits[0].requests[0].wire!.dnt=false;
  assert.throws(()=>readJourney(file));
  dnt.visits[0].gaps.push("signal");
  const saved=file.profiles.filter(p=>p.variant==="analytics-off");
  for(const p of saved){
    const o=p.visits[0];
    for(const r of o.requests)if(r.started>=o.scroll!)r.wire!.refused=null;
  }
  const facts=journeyFindings(readJourney(file));
  assert.equal(facts.checks.find(c=>c.key==="prior-id")?.unknown,2);
  assert.equal(facts.differences.filter(c=>c.variant==="dnt").length,0);
  assert.equal(facts.split.filter(c=>c.variant==="dnt").length,0);
});

test("a signal split requires positive complete GA4 controls for the same page", () => {
  const { file } = studyAssets("controls");
  const split = () => journeyFindings(readJourney(file)).split;
  assert.ok(split().length > 0);
  const controls = file.profiles.filter(p => p.variant === "default");
  controls[0].visits[0].gaps.push("requests");
  assert.equal(split().length, 0);
  controls[0].visits[0].gaps.pop();
  for (const p of controls) for (const v of p.visits) {
    for (const r of v.requests) r.events = r.events.filter(e => e !== "page_view");
  }
  assert.equal(split().length, 0);
});

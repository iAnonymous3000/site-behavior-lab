import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readFile, mkdtemp, rm, writeFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { chromium } from "playwright";
import * as publicProxy from "./public-scan-proxy";
import * as urlSafety from "./url-safety";
import { runSblCli } from "./v3/cli";
import { runJourney } from "./v3/journey/run";
import * as trace from "./v3/journey/trace";
import { openInvestigation, openInspectionFile } from "./v3/inspect";
import { design, parsePlan, passivePlan, planSha256 } from "./v3/journey/plan";
import { JOURNEY, readJourney, type Journey } from "./v3/journey/evidence";
import { journeyFindings, journeyMarkdown } from "./v3/journey/findings";
import { ProfileAliases, preference, reduceHeaders, reduceRequest } from "./v3/journey/reduce";
import { HeaderMatches } from "./v3/journey/trace";

const filename = "test-fixtures/consent-journey.json";
const source = readFileSync(filename,"utf8");
const study = () => readJourney(JSON.parse(source));
const settings = () => parsePlan(JSON.parse(readFileSync("docs/experiments/mozilla.json","utf8")));
const signal = new AbortController().signal;
const hex = (s:string) => createHash("sha256").update(s).digest("hex");

test("a later page failure cannot erase the earlier cross-page comparison", () => {
  const file = study();
  file.pageCount = 3;
  file.variants = ["default"];
  const page = file.profiles[0].visits[2];
  const item = (pageNumber: number) => ({
    ...page, page: pageNumber,
    requests: [{ ...page.requests[0], destination: "example.org", kind: "ga4" as const, events: ["page_view" as const],
      delivery: "response" as const, status: 200, client: 1 }]
  });
  file.profiles = [{ variant: "default", round: 1, visits: [item(1), item(2), { ...item(3), gaps: ["navigation"] }] }];
  const check = journeyFindings(file).checks.find(c => c.key === "cross-page")!;
  assert.ok(check.records.length > 0);
  assert.ok(check.records.every(r => r.result && r.path.endsWith("/visits/1")));
  file.profiles[0].visits.reverse();
  const reversed = journeyFindings(file).checks.find(c => c.key === "cross-page")!;
  assert.equal(reversed.records[0].result, null, "an earlier gap still withholds the comparison");
  assert.ok(reversed.records[0].path.endsWith("/visits/2"));
});

test("a recipe has fixed denominators and reversed page and condition order, with no implicit interaction", () => {
  const p = settings();
  const runs = design(p.variants,p.rounds,p.pages.length);
  assert.equal(runs.length,26);
  assert.equal(runs.flatMap(r=>r.steps).length,68);
  assert.equal(planSha256(p),planSha256(parsePlan(JSON.parse(JSON.stringify(p)))));
  const q = passivePlan(["https://example.org","https://example.org/info/"]);
  assert.deepEqual(q.variants,["default","gpc","dnt"]);
  assert.equal(q.settings,null);
  const tests = design(q.variants,q.rounds,q.pages.length);
  assert.deepEqual(tests.map(t=>t.variant),["default","gpc","dnt","dnt","gpc","default"]);
  assert.deepEqual(tests[5].steps.map(s=>s.page),[2,1]);
  assert.deepEqual(runs.find(p=>p.variant==="analytics-off")?.steps.map(s=>s.role),["settings","reopened","page","page"]);
});

test("recipes reject unbounded runs, unknown actions, hidden fields and ambiguous destinations",()=>{
  for(const pages of [[],["http://example.org/"],["https://me@example.org/"],["https://example.org/?a=secret"],
    ["https://example.org/private#case"], ["https://site.test/","https://elsewhere.test/"],
    ["https://site.test/","https://site.test/"], ["https://site.test/../other"]]) {
    assert.throws(()=>passivePlan(pages));
  }
  const p=settings();
  for(const extra of [{pages:["//hidden.test"]},{pages:["/a/../b"]},{variants:["default","default"]},
    {variants:["run-script"]},{script:"disallowed"},{rounds:4},{settings:null},{rounds:3},
    {settings:{...p.settings,analyticsNo:"#click"}},{promises:[{kind:"gpc",phrase:"a phrase that appears",path:"/unvisited"}]}]){
    assert.throws(()=>parsePlan({...p,...extra}));
  }
});

test("the independent receiver case separates a rotating event ID, the old cookie and a new document", async()=>{
  const file=study();
  const findings=journeyFindings(file);
  const count=(k:string)=>findings.checks.find(h=>h.key===k)?.yes;
  assert.equal(count("prior-id"),1);
  assert.equal(count("open-scroll"),1);
  assert.equal(count("reopen"),0);
  assert.equal(count("refusal-cookie"),1);
  assert.equal(count("first-field"),1);
  assert.ok(findings.checks[0].records[0].rows.some(s=>s.endsWith("/requests/4")));
  assert.deepEqual(findings.controls[0].cells.map(c=>c.yes),[0,0,0,0,0]);
  assert.ok(journeyMarkdown(findings).includes("/profiles/0/visits/0"));
  assert.doesNotMatch(JSON.stringify(findings),/127\.0\.0|859381|case-worker|cookie-radio|moz-consent/);
  const opened=await openInvestigation(new Blob([source]),signal);
  assert.ok("journey" in opened);
  assert.equal(opened.sha256,hex(source));
  await assert.rejects(openInspectionFile(new Blob([source]),signal));
  await assert.rejects(openInvestigation(new Blob([source.replace('"site":','"site":"shadow","site":')]),signal));
  await assert.rejects(openInvestigation(new Blob([source]),AbortSignal.abort()));
  assert.throws(()=>readJourney(file,settings()));
});

test("withhold a match when the earlier cookie did not travel, the worker response was local, or the header is missing",()=>{
  for(const change of ["old","local","missing","wrong-flag","same-client","not-yet-scrolled"]){
    const f=study();
    const o=f.profiles[0].visits[0],r=o.requests[4];
    assert.ok(r.wire);
    if(change==="old")r.wire.ga=9;
    if(change==="local"){r.delivery="local";r.wire=null;}
    if(change==="missing"){r.wire=null;o.gaps=["missing-headers"];}
    if(change==="wrong-flag")r.gcs="G101";
    if(change==="same-client")r.client=r.wire!.ga;
    if(change==="not-yet-scrolled")r.started=o.confirmed!+1;
    const facts=journeyFindings(readJourney(f));
    assert.equal(facts.checks[0].yes,0,change);
    if(change==="missing"){
      assert.equal(facts.checks[0].tested,0);
      assert.equal(facts.controls[0].cells[0].unknown,1);
      assert.equal(facts.controls[0].cells[0].tested,0);
    }
  }
});

test("malformed files cannot silently drop a profile, switch a condition, invent confirmation or smuggle headers",()=>{
  const edits: ((f:Journey)=>unknown)[] = [
    f=>f.profiles.pop(),f=>f.profiles[0].visits.splice(1,1),f=>f.profiles[0].variant="default",
    f=>f.profiles[0].visits[0].confirmed=0,f=>f.profiles[0].visits[1].before!.analytics=true,
    f=>f.profiles[0].visits[0].save=f.profiles[0].visits[0].choice,
    f=>f.profiles[0].visits[0].after!.preference=false,
    f=>f.profiles[0].visits[0].before!.ttl.stripeMid=123,
    f=>f.profiles[0].visits[0].requests.reverse(),
    f=>f.profiles[0].visits[0].requests[0].wire=null,f=>f.profiles[0].visits[0].requests[0].sameSite=false,
    f=>f.profiles[0].visits[0].requests[1].position=1,
    f=>f.profiles[0].visits[0].requests[4].responded=0,
    f=>f.profiles[0].visits[0].requests[4].wire!.ga=Number.MAX_SAFE_INTEGER,
    f=>f.profiles[0].visits[0].requests[3].events=[],
    f=>f.profiles[0].visits[0].scroll=f.profiles[0].visits[0].confirmed!+5900,
    f=>f.profiles[0].visits[0].requests[3].destination="https://bad.test/path?secret",
    f=>Object.assign(f.profiles[0].visits[0].before!,{headers:{"cookie":"redaction-test"}}),
    f=>Object.assign(f,{findings:"unearned"})
  ];
  for(const edit of edits){const f=study();edit(f);assert.throws(()=>readJourney(f),String(edit));}
});

test("join extra headers in either order and discard duplicates, redirects and non-network responses",()=>{
  const wire=study().profiles[0].visits[0].requests[1].wire!;
  const h=new HeaderMatches();
  h.headers("a",wire);h.request("a",false);
  h.request("b",false);h.headers("b",wire);
  assert.deepEqual(h.read("a",true),wire);
  assert.deepEqual(h.read("b",true),wire);
  assert.equal(h.read("b",false),null);
  h.headers("a",wire);
  assert.equal(h.read("a",true),null);
  h.request("b",true);
  assert.equal(h.read("b",true),null);
  assert.equal(h.read("other",true),null);
});

test("undecodable Zaraz candidates leave a gap without inventing events or contact fields", () => {
  const url = "https://example.org/cdn-cgi/zaraz/t";
  let gaps = 0;
  const reduce = (method: string, postData: string) =>
    reduceRequest({ method, url, postData }, 1, 0, false, "example.org",
      new ProfileAliases(), settings().settings, null, undefined, () => { gaps++; });
  assert.equal(reduce("GET", "unrelated"), null);
  assert.equal(reduce("POST", ""), null);
  assert.equal(gaps, 0);
  assert.equal(reduce("POST", '{"client":'), null);
  assert.equal(reduce("POST", "x".repeat(64_001)), null);
  assert.equal(gaps, 2);
  const field = reduce("POST", '{"client":{"email":"fixture@example.org"}}');
  assert.equal(field?.complete, false);
  assert.deepEqual(field?.events, []);
  assert.doesNotMatch(JSON.stringify(field), /fixture@/);
});

test("reduce fields in memory, reject duplicate identity and preflight matches and keep aliases local",()=>{
  const p=settings(), a=new ProfileAliases(), b=new ProfileAliases();
  const wire=reduceHeaders({Cookie:"_ga=GA1.1.997766.555555; secret=privateMarker"},p.settings,a)!;
  assert.equal(wire.ga,1);
  assert.equal(a.client("997766.555555"),1);
  assert.equal(b.client("888888.444444"),1);
  assert.equal(b.client("997766.555555"),2);
  assert.equal(a.client("privateMarker"),null);
  assert.equal(reduceHeaders({Cookie:"_ga=GA1.1.1.2; _ga=GA1.1.1.2"},null,a)!.ga,null);
  assert.equal(reduceHeaders({"Sec-GPC":"1","sec-gpc":"0"},null,a),null);
  assert.equal(reduceHeaders({DNT:"0, 1"},null,a),null);
  assert.equal(preference(encodeURIComponent('{"analytics":true,"analytics":false}'),"analytics"),null);
  assert.equal(preference(encodeURIComponent('{"analytics":false}'),"analytics"),false);
  const url = "https://gtm.example.org/g/collect?v=2&tid=G-TEST&en=page_view&cid=997766.555555&dl=queryMarker&dt=privateMarker";
  const read=(method:string,postData?:string)=>reduceRequest({method,url,postData},1,0,false,"example.org",a,p.settings,
    {query:"queryMarker",fragment:"fragmentMarker"});
  assert.equal(read("OPTIONS"),null);
  const row=read("GET")!;
  assert.equal(row.client,wire.ga);
  assert.equal(row.queryMarker,true);
  assert.equal(row.fragmentMarker,false);
  assert.deepEqual(row.fields,["page-location","page-title"]);
  assert.doesNotMatch(JSON.stringify([row,wire,a]),/997766|privateMarker|queryMarker":"/);
  const repeated = reduceRequest({ method: "GET", url: url.replace("dl=", "dl=&dl=") }, 1, 0, false,
    "example.org", a, p.settings, { query: "queryMarker", fragment: "fragmentMarker" })!;
  assert.ok(repeated.queryMarker && repeated.fields.includes("page-location"));
  const ambiguous=read("POST","cid=333.888&en=scroll")!;
  assert.equal(ambiguous.complete,false);
  assert.equal(ambiguous.client,null);
  a.dispose();b.dispose();
});

test("the offline CLI binds exact bytes, refuses modified file or recipe and never runs a case as a plan",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"sbl-journey-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  let out="",err="";
  const run=(...argv:string[])=>runSblCli(argv,{stdout:x=>out+=x,stderr:x=>err+=x});
  assert.equal(await run("findings",filename,"--expected-sha256",hex(source)),0);
  assert.equal(JSON.parse(out).sourceSha256,hex(source));
  out="";
  assert.equal(await run("findings",filename,"--expected-sha256","1".repeat(64)),1);
  assert.equal(await run("findings",filename,"--plan","docs/experiments/mozilla.json"),1);
  const target=join(dir,"case.json");
  assert.equal(await run("journey","--plan","docs/experiments/mozilla.json","--output",target),1);
  assert.match(err,/--allow-choices/);
  assert.equal(await run("journey","--plan",filename,"--output",target),1);
  assert.deepEqual(await readdir(dir),[]);
  await writeFile(target,"sentinel");
  assert.equal(await run("journey","https://example.org/","--output",target),1);
  assert.equal(await readFile(target,"utf8"),"sentinel");
  assert.equal(out,"");
});

test("journey rejects a robot check even without boilerplate in the body", async () => {
  const { describePage } = await import("./v3/journey/browser-state");
  const visit = study().profiles[0].visits[0];
  const check = (title: string) => describePage({
    evaluate: async () => ({ title, text: "Continue", matches: [] })
  } as unknown as Parameters<typeof describePage>[0], { ...settings(), promises: [] }, visit);
  assert.equal(await check("Robot Check"), false);
  assert.equal(await check("Robot Checklist"), true);
});

test("journey evidence scopes inconclusive traffic to the affected timing, cookie or request row", () => {
  const file = study(), [start, opened, home] = file.profiles[0].visits;
  const check = (key: string) => journeyFindings(readJourney(file)).checks.find(c => c.key === key)!;
  start.requests[3].responded = start.save! + 400;
  assert.equal(check("first-field").unknown, 1);
  for (const row of start.requests.filter(r => r.events.includes("page_view"))) row.responded = start.choice! + 1;
  assert.equal(check("pre-choice").unknown, 1);
  home.requests[0].wire!.refused = null;
  assert.equal(check("refusal-cookie").unknown, 1);
  opened.before!.analytics = true;
  opened.gaps.push("persistence");
  assert.equal(check("saved-refusal").tested, 1);
  assert.equal(check("saved-refusal").yes, 0);
  assert.equal(check("reopen").unknown, 1);
  opened.before!.analytics = null;
  assert.equal(check("saved-refusal").unknown, 1);
  assert.match(journeyMarkdown(journeyFindings(file)), /## Gaps and statements/);
});

test("local v2 can disclose a partial or redirected independent beacon without erasing a GA4 answer", () => {
  const file = study();
  const start = file.profiles[0].visits[0];
  const row = { ...start.requests[0], position: ++start.requestsSeen, kind: "other-beacon" as const,
    complete: false, wire: null, delivery: "redirected" as const, responded: null, status: null };
  start.requests.push(row);
  assert.throws(() => readJourney(file));
  file.schema = JOURNEY;
  assert.equal(journeyFindings(readJourney(file)).checks.find(c => c.key === "prior-id")?.yes, 1);
  const scroll = start.requests[4];
  scroll.client = scroll.wire!.ga;
  const checks = journeyFindings(readJourney(file)).checks;
  assert.equal(checks.find(c => c.key === "prior-id")?.yes, 0);
  assert.equal(checks.find(c => c.key === "reused-id")?.yes, 1);
  const doc = start.requests[0];
  doc.status = start.status = 999;
  start.gaps.push("navigation");
  assert.equal(readJourney(file).profiles[0].visits[0].status, 999);
  file.schema = "sbl-journey/1";
  start.requests.pop();
  assert.throws(() => readJourney(file));
  file.schema = JOURNEY;
  doc.status = start.status = 200;
  start.gaps.pop();
  scroll.complete = false;
  assert.throws(() => readJourney(file));
});

test("a stop during the second page retains the first response, with every unvisited page accounted for", async t => {
  const plan = passivePlan(["https://sample.example/", "https://sample.example/second"], 1);
  t.mock.method(urlSafety, "assertPublicHttpUrl", async () => {});
  t.mock.method(publicProxy, "startPublicScanProxy", async () => ({
    server: "http://127.0.0.1:1",
    getDiagnostics: () => ({ trafficBudget: {}, responseByteBudget: {}, uploadByteBudget: {}, invalidUpstreamResponseCount: 0 }),
    close: async () => {}
  }));
  t.mock.method(trace, "startTrace", async () => ({ finish: async () => {} }));
  const stop = new AbortController();
  let interrupt = false;
  let pageCount = 0;
  let closed = 0;
  const launch = t.mock.method(chromium, "launch", async () => ({
    version: () => "1.2.3.4", close: async () => { closed++; },
    newContext: async () => ({
      close: async () => {},
      newPage: async () => {
        if (++pageCount === 2) {
          if (interrupt) process.emit("SIGINT", "SIGINT");
          else stop.abort(new DOMException("Expired", "TimeoutError"));
          throw new Error("Page creation stopped");
        }
        return { on() {}, setDefaultTimeout() {}, goto: async () => ({ status: () => 503 }), close: async () => {} };
      }
    })
  }));
  const file = await runJourney(plan, false, undefined, stop.signal);
  assert.equal(launch.mock.calls[0].arguments[0]?.handleSIGINT, false);
  assert.ok(launch.mock.calls[0].arguments[0]?.args?.includes("--force-webrtc-ip-handling-policy=disable_non_proxied_udp"));
  assert.equal(pageCount, 2);
  assert.equal(closed, 1);
  const [saved, ...missing] = file.profiles.flatMap(p => p.visits);
  assert.equal(saved.status, 503);
  assert.deepEqual(saved.gaps, ["navigation", "signal"]);
  assert.equal(missing.length, 5);
  for (const row of missing) assert.deepEqual(row.gaps, ["deadline"]);

  interrupt = true;
  pageCount = 0;
  const dir = await mkdtemp(join(tmpdir(), "sbl-stop-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const destination = join(dir, "partial.json");
  const exit = await runSblCli(["journey", plan.origin, plan.origin + "/second", "--output", destination], {
    stdout: () => {}, stderr: () => {}
  });
  assert.equal(exit, 3);
  assert.equal(pageCount, 2);
  assert.equal(closed, 2);
  assert.deepEqual(await readdir(dir), ["partial.json"]);
  const journey = readJourney(JSON.parse(await readFile(destination, "utf8")));
  const [first, ...rest] = journey.profiles.flatMap(p => p.visits);
  assert.equal(first.status, 503);
  assert.equal(rest.length, 11);
  for (const row of rest) assert.deepEqual(row.gaps, ["closed"]);
});

test("journey form evidence needs an unambiguous content type and keeps no cleartext", () => {
  const record = (headers?: Record<string,string>) => {
    const aliases = new ProfileAliases();
    const decoded: unknown[] = [];
    const row = reduceRequest({
      method: "POST", url: "https://ad.doubleclick.net/pagead/conversion/123/",
      postData: "email=synthetic-private-value", hasPostData: true, headers
    }, 1, 0, false, "example.org", aliases, settings().settings, null,
      (_, format, fields, complete) => decoded.push([format, fields, complete]));
    aliases.dispose();
    assert.doesNotMatch(JSON.stringify({ row, decoded }), /synthetic-private-value|sensitive-header|urlencoded/);
    return decoded;
  };
  const form = "application/x-www-form-urlencoded";
  assert.deepEqual(record({ "Content-Type": form, Cookie: "sensitive-header" }), [["google-ads", ["email"], true]]);
  const ambiguous: (Record<string, string> | undefined)[] = [undefined, { "content-type": "text/plain" },
    { "CONTENT-TYPE": form, "content-type": "application/json" }];
  for (const headers of ambiguous) {
    assert.deepEqual(record(headers), [["google-ads", [], false]]);
  }
});

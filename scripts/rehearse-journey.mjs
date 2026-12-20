// A controlled receiver. Compare what the page sent and what the recorder
// recovered independently. No external services or real user identifiers.
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { once } from "node:events";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { chromium } from "playwright";
import { resolve } from "node:path";

const require = createRequire(import.meta.url);
const fromBuild = file => require(resolve(".unit-test-dist/lib/v3/journey", file + ".js"));
const { observeProfile } = fromBuild("run");
const { planSha256 } = fromBuild("plan");
const { readJourney, JOURNEY } = fromBuild("evidence");
const { choose } = fromBuild("browser-state");
const evidence = [];
const source = JSON.parse(await readFile("docs/experiments/mozilla.json","utf8"));
const output = process.argv[2];
const baselineId = "859381.70012001", changedId = "238725.77491290";

const server = createServer((req,res) => {
  const url = new URL(req.url,"http://127.0.0.1");
  if (url.pathname === "/case-worker.js") {
    res.writeHead(200, {"Content-Type":"text/javascript"});
    res.end('self.onmessage=e=>e.waitUntil(fetch(e.data,{method:"POST",body:"en=scroll&epn.percent_scrolled=25\\nen=scroll&epn.percent_scrolled=90"}));');
    return;
  }
  if (url.pathname === "/frame") {
    res.writeHead(200, {"Content-Type":"text/html"}).end('<script>fetch("/g/collect?v=2&tid=G-TEST&en=fixture")</script>');
    return;
  }
  if (url.pathname === "/g/collect") {
    const data = [];
    req.on("data", d => data.push(d));
    req.on("end", () => {
      const cookie = req.headers.cookie ?? "";
      evidence.push({
        kind: url.searchParams.get("en") ?? new URLSearchParams(Buffer.concat(data).toString()).get("en"),
        oldId: cookie.includes("_ga=GA1.1." + baselineId),
        refusal: decodeURIComponent(cookie).includes('"analytics":false'),
        clientChanged: url.searchParams.get("cid") === changedId
      });
      res.writeHead(200, {"Content-Type":"text/plain"}).end("ok");
    });
    return;
  }
  if (![source.settings.path,"/"].includes(url.pathname)) { res.writeHead(404).end(); return; }
  const prior = /moz-consent-pref=/.test(req.headers.cookie ?? "");
  res.writeHead(200,{"Content-Type":"text/html;charset=UTF-8","Cache-Control":"no-store"});
  res.end('<!doctype html><html lang="en" data-country-code="US" data-needs-consent="False">' +
    '<title>Local cookie test</title><body style="height:3300px"><form><input id="yes" name="a" type="radio" checked>' +
    '<input id="cookie-radio-analytics-no" type="radio" name="a" value="no"><label for="cookie-radio-analytics-no">No</label>' +
    '<input id="pref" name="p" type="radio" checked><input id="cookie-radio-preference-no" type="radio" name="p" value="no">' +
    '<button type="submit">Save</button></form><p hidden class="cookie-consent-form-submit-success">Saved</p><script>' +
    'const prior=' + prior + ';' +
    'const before="/g/collect?v=2&tid=G-TEST&gcs=G101&cid=' + baselineId + '&en=";' +
    'const after="/g/collect?v=2&tid=G-TEST&gcs=G100&cid=' + changedId + '";' +
    'const no=document.querySelector("#cookie-radio-analytics-no");' +
    'if(prior){no.checked=true} else {' +
    'document.cookie="_ga=GA1.1.' + baselineId + ';path=/";' +
    'document.cookie="secretCookie=neverPublishThisMarker;path=/";' +
    'window.dataLayer=[["consent","default",{analytics_storage:"granted"}]];' +
    'navigator.serviceWorker.register("/case-worker.js");' +
    'fetch(before+"page_view&dt=neverPublishThisMarker").then(()=>{const f=document.createElement("iframe");f.src="/frame";document.body.appendChild(f)});' +
    'no.onchange=()=>fetch(before+"form_start&ep.first_field_id="+no.id);' +
    'document.querySelector("form").onsubmit=e=>{ e.preventDefault();' +
    'document.cookie="moz-consent-pref="+encodeURIComponent(JSON.stringify({analytics:false,preference:true}))+";path=/";' +
    'document.querySelector("p").hidden=false; dataLayer.push(["consent","update",{analytics_storage:"denied"}]);' +
    'window.addEventListener("scroll",()=>navigator.serviceWorker.ready.then(reg=>reg.active.postMessage(after)),{once:true})};' +
    '}</script></body></html>');
});
server.listen(0,"127.0.0.1");
await once(server,"listening");
let browser;
try {
  const origin = "http://127.0.0.1:" + server.address().port;
  // Test code owns the browser and the sole allowed origin. No production
  // switch can enable loopback or shorten the evidence windows.
  const plan = {...source,origin,variants:["analytics-off"],rounds:1,pages:["/"],promises:[]};
  const startedAt = new Date().toISOString();
  browser = await chromium.launch({headless:true});
  const context = await browser.newContext({serviceWorkers:"allow"});
  await context.route("**/*",route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const p = await observeProfile(context,plan,"analytics-off",1,AbortSignal.timeout(65000));
  await context.close();
  const file = readJourney({
    schema:JOURNEY, site:"127.0.0.1", startedAt, chromium:browser.version(), pageCount:1,
    variants:plan.variants, rounds:1, profiles:[p], planSha256:planSha256(plan)
  },plan);
  console.log(p.visits.map(v=>[v.role,v.gaps,v.requests.length]));
  assert.deepEqual(evidence,[
    {kind:"page_view",oldId:true,refusal:false,clientChanged:false},
    {kind:"fixture",oldId:true,refusal:false,clientChanged:false},
    {kind:"form_start",oldId:true,refusal:false,clientChanged:false},
    {kind:"scroll",oldId:true,refusal:true,clientChanged:true}
  ]);
  assert.deepEqual(p.visits.map(v=>v.gaps),[[],[],[]]);
  const [start,reopened,home] = p.visits;
  const [view,frame,field,scroll] = start.requests.filter(r=>r.kind==="ga4");
  assert.deepEqual([view.owner,frame.owner,field.owner,scroll.owner],["page","frame","page","service-worker"]);
  assert.equal(frame.wire.ga,view.client);
  const findings=fromBuild("findings").journeyFindings(file);
  assert.equal(findings.checks.find(c=>c.key==="prior-id").yes,1);
  assert.equal(findings.checks.find(c=>c.key==="reopen").yes,0);
  assert.equal(field.firstField,"analytics-no");
  assert.ok(field.responded < start.save && start.scroll - start.confirmed >= 6000);
  assert.ok(scroll.started >= start.scroll && scroll.status === 200);
  assert.equal(scroll.gcs,"G100");
  assert.ok(view.client && scroll.client && view.client !== scroll.client);
  assert.equal(scroll.wire.ga,view.client);
  assert.equal(scroll.wire.refused,true);
  assert.deepEqual(scroll.depths,[25,90]);
  assert.equal(start.before.mode.analytics,true);
  assert.equal(start.after.mode.analytics,false);
  for(const o of [reopened,home]){
    assert.equal(o.requests.filter(r=>r.kind==="ga4").length,0);
    assert.equal(o.before.analytics,false);
    assert.equal(o.requests[0].wire.ga,view.client);
  }
  const json=JSON.stringify(file);
  for(const secret of [baselineId,changedId,"neverPublishThisMarker","secretCookie","cookie-radio-analytics-no","moz-consent-pref","/g/collect"]){
    assert.equal(json.includes(secret),false);
  }
  // A reviewed selector is insufficient if the page changed meaning. Verify
  // rejection before the first click, including affirmative and submit forms.
  const guarded = await browser.newContext({serviceWorkers:"block"});
  const screen = await guarded.newPage();
  let html;
  await guarded.route("**/*", route => route.fulfill({status:200,contentType:"text/html",body:html}));
  for (const [value,label,submit,extra] of [
    ["yes","No","Save",""],["no","Yes","Save",""],["no","No","Buy",""],
    ["no","No","Save","<input name=email type=email>"],
    ["no","No","Save","<input id=cookie-radio-analytics-no type=radio value=no>"]
  ]) {
    html='<body onclick="document.title=\'clicked\'"><form><input id=cookie-radio-analytics-no name=a type=radio value='+value+'>'+
      '<label for=cookie-radio-analytics-no>'+label+'</label>'+extra+
      '<button type=submit>'+submit+'</button></form><p hidden class=cookie-consent-form-submit-success>Saved</p></body>';
    await screen.goto(origin+plan.settings.path);
    await assert.rejects(choose(screen,plan,"analytics-off",{...start,choice:null,save:null,confirmed:null},
      async()=>9000,async()=>start.after,AbortSignal.timeout(4000)));
    assert.equal(await screen.title(),"");
  }
  for (const [label,valid] of [["Opt in",false],["Opt-out of first-party data collection",true]]) {
    html='<button type=button class=js-opt-out-button onclick="document.title=\'clicked\'">'+label+'</button>';
    await screen.goto(origin+plan.optOut.path);
    const action={...start,role:"opt-out",choice:null,save:null,confirmed:null};
    const task=choose(screen,plan,"telemetry-off",action,async()=>9000,
      async()=>({...start.after,optOut:true}),AbortSignal.timeout(4000));
    if(valid)await task;
    else await assert.rejects(task);
    assert.equal(await screen.title(),valid?"clicked":"");
    assert.equal(action.confirmed,valid?9000:null);
  }
  await guarded.close();
  console.log("PASS opt-out readback and six changed or ambiguous controls rejected without a click.");
  if(output)await writeFile(output,json+"\n",{mode:0o600,flag:"wx"});
  console.log("PASS receiver, frame, worker, matched aliases, rotated event ID, confirmation interval, same-document scroll, reload and next page.");
}finally{
  await browser?.close();
  server.closeAllConnections();
  server.close();
}

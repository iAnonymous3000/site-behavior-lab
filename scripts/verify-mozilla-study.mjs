// Standalone audit of the publication. No application imports, dependencies,
// network, browser, inference model, or saved interpretations. The digests bind
// the exact reviewed observations. They cannot authenticate the original run.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";

const hashes = {
  controls: ["mozilla","0d4772b71526bd5f9f9b9d203a4019958d46ee13d52b7d115ca3e209872ba357"],
  notices: ["mozilla-notices","7fc9648f799d5bf9b1d4ad20bac9c50d8a3000a8e9895cf7bbcebada68ae39fd"],
  withdrawal: ["mozilla-withdrawal","2af254a0b641db91472df767a4f254ccc51a28c4e30ab256bbceefc7dd615f48"]
};
const plans = {
  controls:"4a49e879aa86296f675a09c7874313286ca9de0585c3582f08e7b5dcbc78a986",
  notices:"d704be6c1cd6453b9fb3c3949caa1fd628eb8bda25ceb67a952471e506357421",
  withdrawal:"c4a7a511e79d58f3a00c5f4f7b32d1a7bcafe35e870f1ea4fd9c7a231acf0fa3"
};
const downloaded = process.argv[2];
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const ordered = v => Array.isArray(v) ? v.map(ordered) : v === null || typeof v !== "object" ? v :
  Object.fromEntries(Object.keys(v).sort().map(k => [k,ordered(v[k])]));
const event = (o,name) => o.requests.filter(r => r.kind === "ga4" && r.events.includes(name));
const contact = (o,kind) => o.requests.filter(r => r.kind === kind);
const page = (p,k) => p.visits.find(o => o.role === "page" && o.page === k);
const doc = o => contact(o,"document")[0].wire;
const destination = {
  document:"mozilla.org",ga4:"gtm.mozilla.org","account-flow":"accounts.firefox.com",
  "stripe-js":"js.stripe.com","stripe-signal":"m.stripe.com","tag-script":"www.googletagmanager.com"
};
function study(id,profiles,visits) {
  const [name,expected] = hashes[id];
  const input = readFileSync(downloaded ? join(downloaded,id+".json") : "docs/experiments/reference/"+name+".json");
  assert.equal(sha(input),expected);
  const planBytes = readFileSync(downloaded ? join(downloaded,id+"-plan.json") : "docs/experiments/"+name+".json");
  assert.equal(sha(planBytes),plans[id]);
  const plan = JSON.parse(planBytes);
  const file = JSON.parse(input);
  assert.equal(file.planSha256,sha(JSON.stringify(ordered(plan))));
  assert.equal(plan.origin,"https://www.mozilla.org");
  assert.equal(file.site,"www.mozilla.org");
  assert.equal(file.schema,"sbl-journey/1");
  assert.equal(file.chromium,"159.0.8154.6");
  assert.equal(file.rounds,2);
  assert.equal(file.profiles.length,profiles);
  assert.deepEqual(file.profiles.map(p=>p.variant),[...plan.variants,...plan.variants.toReversed()]);
  const all = file.profiles.flatMap(p=>p.visits);
  assert.equal(all.length,visits);
  for (const [i,p] of file.profiles.entries()) {
    assert.equal(p.round,i<profiles/2 ? 1 : 2);
    const v=p.variant;
    const pages = ["untouched","preview"].includes(v) ? [] : plan.pages.map((_,k)=>k+1);
    if(p.round===2)pages.reverse();
    assert.deepEqual(p.visits.filter(o=>o.role==="page").map(o=>o.page),pages);
    for(const o of p.visits){
      assert.deepEqual(o.gaps,[]);
      assert.equal(o.status,200);
      assert.equal(o.region,"US");
      assert.equal(contact(o,"document").length,1);
      assert.ok(o.bottom && o.scroll>=6000 && o.duration-o.scroll>=6000);
      assert.ok(!o.paymentOpened);
      assert.equal(doc(o).gpc,v==="gpc" || v==="gpc-header" || v==="gpc-analytics-off");
      assert.equal(doc(o).dnt,v==="dnt" || v==="dnt-header");
      assert.equal(o.gpc,v==="gpc" || v==="gpc-analytics-off");
      assert.equal(o.dnt,v==="dnt");
      for(const r of o.requests){
        assert.ok(r.complete && r.delivery==="response" && r.status===200);
        assert.ok(Object.hasOwn(destination,r.kind));
        assert.equal(r.destination,destination[r.kind]);
        assert.ok(r.started<=r.responded && r.responded<=o.duration);
      }
    }
  }
  console.log(id,profiles,"profiles",visits,"visits",all.reduce((n,o)=>n+o.requests.length,0),"selected requests",expected);
  return file.profiles;
}

const controls=study("controls",26,68);
const notices=study("notices",4,12);
const withdrawal=study("withdrawal",2,10);
const trials=(...names)=>controls.filter(p=>names.includes(p.variant));
const outcomes = {
// [homepage GA4 page view, VPN GA4 page view, VPN account flow, VPN Stripe POST]
  default:[1,1,1,1], dnt:[0,0,1,1], gpc:[0,0,1,1],
  "analytics-off":[0,0,0,0],"gpc-analytics-off":[0,0,0,0],"both-off":[0,0,0,0],
  "preference-off":[1,1,1,1],"telemetry-off":[1,1,1,1],
  "gpc-header":[1,1,1,1],"dnt-header":[1,1,1,1],markers:[1,1,1,1]
};
for(const [name,counts] of Object.entries(outcomes)){
  assert.equal(trials(name).length,2);
  for(const p of trials(name)){
    const first=page(p,1), vpn=page(p,2);
    assert.deepEqual([event(first,"page_view").length,event(vpn,"page_view").length,
      contact(vpn,"account-flow").length,contact(vpn,"stripe-signal").length],counts);
    if(!counts[0])for(const o of [first,vpn]){
      assert.equal(contact(o,"ga4").length,0);
      assert.equal(contact(o,"tag-script").length,0);
    }
    assert.equal(vpn.paymentLinks,2);
    if(counts[2]){
      assert.equal(contact(vpn,"account-flow")[0].method,"GET");
      assert.deepEqual(contact(vpn,"account-flow")[0].fields,["entrypoint","campaign"]);
      assert.equal(vpn.matchedLinks,2);
      assert.equal(contact(vpn,"stripe-js").length,1);
      assert.equal(contact(vpn,"stripe-signal")[0].method,"POST");
      assert.ok(vpn.after.stripeMid && vpn.after.stripeSid && vpn.after.stripeDomainCookie);
      assert.ok(Math.abs(vpn.after.ttl.stripeMid-31536000)<180 && Math.abs(vpn.after.ttl.stripeSid-1800)<180);
    }else assert.equal(vpn.taggedLinks,0);
  }
  console.log(name,counts.map(n=>2*n+"/2").join("  "));
}

for(const p of trials("untouched","preview","analytics-off","preference-off","both-off")){
  const o=p.visits[0], b=o.before;
  assert.ok(!o.needsConsent && o.bannerVisible===false && b.analyticsSelected && b.preferenceSelected);
  assert.ok(b.ga && b.session && b.mode.analytics && Math.abs(b.ttl.ga-34560000)<180);
  assert.deepEqual(o.promises,[{index:0,kind:"analytics-consent",found:true,visible:false}]);
  const first=event(o,"page_view")[0];
  assert.ok(first.responded<(o.choice??o.scroll) && b.ga===first.client && first.wire.ga===b.ga);
  assert.ok(first.gcs==="G101" && first.npa===true);
  const forms=event(o,"form_start");
  if(p.variant==="untouched"){
    assert.equal(forms.length,0);
    assert.ok(event(o,"scroll").length>0);
    continue;
  }
  assert.equal(forms.length,1);
  const r=forms[0];
  assert.ok(o.choice!==null && r.started>=o.choice && r.responded<(o.save??o.scroll));
  assert.equal(r.firstField,["both-off","preference-off"].includes(p.variant)?"preference-no":"analytics-no");
  assert.equal(r.client,first.client);
  if(p.variant==="preview")assert.equal(o.save,null);
}
for(const p of trials("analytics-off")){
  const [o,next]=p.visits;
  assert.ok(o.save!==null && o.confirmed>=o.save && o.scroll-o.confirmed>=6000);
  assert.ok(o.after.analytics===false && o.after.preference===true && o.after.mode.analytics===false);
  assert.equal(o.before.ga,1);
  assert.ok(o.after.ga===o.before.ga && o.after.session && Math.round(o.after.ttl.consent/86400)===182);
  const scroll=event(o,"scroll");
  assert.deepEqual(scroll.filter(r=>r.started<o.save).flatMap(r=>r.depths),[25]);
  const after=scroll.filter(r=>r.started>=o.scroll);
  assert.deepEqual(after.map(r=>[r.method,...r.depths]),[["GET",50],["GET",75],["GET",90],["POST",75,90]]);
  for(const r of after){
    assert.ok(r.owner==="service-worker" && r.started-o.confirmed>=6000 && r.gcs==="G100" && r.npa);
    assert.ok(r.wire.refused===true && r.wire.ga===o.before.ga && r.client===2 && r.client!==r.wire.ga);
  }
  assert.equal(next.role,"reopened");
  assert.equal(contact(next,"ga4").length,0);
  assert.ok(next.before.analytics===false && next.after.analytics===false && doc(next).ga===o.before.ga);
  console.log("Profile",controls.indexOf(p)+1,"first delayed scroll after",after[0].started-o.confirmed,"ms");
}
const adFlags=s=>[s.mode.ads,s.mode.adData,s.mode.personalization];
for(const p of trials("preference-off")){
  const [o,next]=p.visits;
  assert.equal(o.after.analytics,true);
  assert.equal(o.after.preference,false);
  assert.deepEqual(adFlags(o.before),[false,false,false]);
  for(const s of [o.after,next.before,...p.visits.slice(2).map(v=>v.before)])assert.deepEqual(adFlags(s),[true,true,true]);
  assert.ok(!o.before.gcl && next.before.gcl);
  assert.ok(event(next,"page_view").some(r=>r.gcs==="G111" && r.npa===false));
}
for(const p of trials("telemetry-off")){
  const [o,next]=p.visits;
  assert.ok(o.after.optOut && next.before.optOut && Math.abs(next.before.ttl.optOut-31536000)<180);
  assert.deepEqual(o.promises,[{index:1,kind:"telemetry-opt-out",found:true,visible:true}]);
}
for(const p of trials("gpc-analytics-off"))for(const o of p.visits){
  assert.ok(!contact(o,"ga4").length && !contact(o,"account-flow").length && !contact(o,"stripe-signal").length);
}
for(const p of trials("default")){
  const ids=p.visits.map(o=>{
    const r=event(o,"page_view")[0];
    assert.ok(r.client && r.wire.ga===r.client && r.sameSite);
    assert.deepEqual(r.fields,["page-location","page-title","session","screen","language","platform"]);
    assert.equal(contact(o,"tag-script").length,1);
    assert.ok(o.needsConsent===false && o.bannerVisible===false);
    return r.client;
  });
  assert.equal(ids[0],ids[1]);
}
for(const p of trials("markers"))for(const o of p.visits){
  assert.ok(event(o,"page_view")[0].queryMarker);
  assert.ok(!o.requests.some(r=>r.fragmentMarker));
}
for(const p of notices){
  assert.deepEqual([1,2,3].map(i=>event(page(p,i),"page_view").length),p.variant==="default"?[1,1,0]:[0,0,0]);
  assert.deepEqual(page(p,3).promises,[{index:0,kind:"dnt-metrics",found:true,visible:false}]);
}
for(const p of withdrawal){
  const [prior,settings]=p.visits;
  assert.equal(prior.role,"prior");
  assert.ok(prior.after.ga && prior.after.stripeMid && prior.after.stripeSid);
  assert.ok(settings.after.analytics===false && settings.confirmed!==null);
  for(const o of p.visits.slice(2)){
    const w=doc(o);
    assert.ok(w.refused && w.ga===prior.after.ga && w.stripeMid && w.stripeSid);
    assert.deepEqual(o.requests.map(r=>r.kind),["document"]);
  }
}
console.log("PASS · 90 visits across 32 profiles · recorded browser observations only");

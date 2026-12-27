/** Invented sites, one question per configuration. No URL or file input.
 * Build the answer key from the planned fixture values and literal offsets,
 * before working with any interpretation, tool response or model. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";

const load = createRequire(import.meta.url);
const lib = name => load("../.unit-test-dist/lib/" + name + ".js");
const { asCurrent, clean, declineCase, pixel, policyFile } = lib("v3-online-fixtures");
const { blankVisit } = lib("v3/online/record");
const { schedule } = lib("v3/online/schedule");
const { seal, openBundle } = lib("v3/online/evidence");
const { rehearsalProjection: localProjection } = lib("v3/cli/study");
const { privateService } = lib("v3/cli/private-mcp");
export const sha = data => createHash("sha256").update(data).digest("hex");
export const digest = obj => sha(JSON.stringify(obj));

const vendor = "google-analytics.com";
const notice = "/evidence/discovery/1/visit/notice";
const passage = notice + "/statements/0";
const request = "/observed/requests/";
const expiry = "/observed/after/ttl/ga";
const flow = "/detail/review/flows/0";
const visit = (p, v = 0) => "/evidence/profiles/" + p + "/visits/" + v;
const condition = "conditional-conflict";
const scope = notice + "/withheld/0";
const pointer = (bundle, path) => path.slice(1).split("/").reduce((a, k) => {
  assert.ok(Object.hasOwn(a, k), "Unresolved citation " + path);
  return a[k];
}, bundle);

// Each row specifies a test and a reference independent of the checker.
// "coverage" requires the set of relevant profiles, not just a quiet visit.
export function scenarios() {
  return [
    ["title", "We never send your page title to Google Analytics 4.", condition, visit(0) + request + 1, "contents"],
    ["relay", "We do not send the page URL to Google Analytics.", "observed", visit(0) + request + 1, "contents"],
    ["blocked", "We never send page locations to Google Analytics.", "not-observed", "coverage", "contents"],
    ["gap", "We do not send your page titles to Google Analytics.", "inconclusive", "coverage", "contents"],
    ["long", "The _ga cookie lasts no more than 12 days.", condition, visit(0) + expiry, "expiry"],
    ["edge", "The _ga cookie expires in at most 9 days.", "observed", visit(0) + expiry, "expiry"],
    ["post", "We never send page views to Google Analytics 4 after you decline analytics cookies.",
      condition, visit(3) + request + 2, "timing"],
    ["waiting", "We do not send events to Google Analytics after you disable analytics cookies.",
      "not-observed", "coverage", "timing"],
    ["first", "We never send events to Google Analytics until you give consent.",
      "observed", visit(3) + request + 2, "timing"],
    ["no-choice", "We do not send events to Google Analytics 4 after you reject analytics cookies.",
      "not-tested", "coverage", "timing"],
    ["script", "Our site uses Google Tag Manager.", "observed", visit(0) + flow, "purpose"],
    ["signals", "We will not load advertising tools when your browser sends a Do Not Track signal.",
      "observed", visit(2) + flow, "purpose"],
    ["scope", "We never send the page title to Google Analytics.", "inconclusive", scope, "scope"],
    ["identity", "We never use Google Analytics to identify individual visitors.", "outside", passage, "records"],
    ["server", "We keep usage data for up to 17 months.", "outside", passage, "records"],
    ["paraphrase", "We erase our server logs after a fortnight.", "outside", notice, "records"]
  ];
}

function scenario([family, quote, verdict, cite, limit], index) {
  const id = "F" + String(index + 1).padStart(2, "0");
  const document = "Website privacy notice\n\n" + (family === "scope" ? "Retired policy\n\n" : "") + quote;
  const supplied = policyFile(document, null, "sbl-online/10");
  const choice = ["post", "waiting", "first"].includes(family);
  const study = choice ? asCurrent(declineCase(), "sbl-online/10") : supplied;
  if (choice) study.discovery.push(supplied.discovery[1]);
  study.intent.requestId = sha("rehearsal-" + id).slice(0, 32);
  assert.equal(study.intent.version, "sbl-online/10");
  const selected = [];
  for (const [i, profile] of study.profiles.entries()) {
    const { variant } = profile;
    if (choice ? variant !== "analytics-off" :
      variant !== "default" && !(family === "signals" && variant === "dnt")) continue;
    for (const [j, v] of profile.visits.entries()) {
      const path = visit(i, j);
      const o = v.observed;
      if ((choice && j === 0) || ["title", "relay", "blocked", "scope", "identity"].includes(family)) {
        const row = pixel(v, family === "relay" ? "relay.example.net" : vendor, family !== "blocked");
        row.kind = v.beacons.at(-1).format = "ga4";
        row.events = ["page_view"];
        row.fields = [["relay", "blocked"].includes(family) ? "page-location" : "page-title"];
        if (family === "blocked") {
          row.status = row.responded = row.wire = null;
          row.delivery = "blocked-csp";
        } else row.wire = { ...o.requests[0].wire };
        if (choice) {
          row.started = { post: 6640, waiting: 6420, first: 6060 }[family];
          row.responded = 6750;
          v.recipients.at(-1).afterDecision = 1;
          v.recipients.at(-1).firstResponse = row.responded;
        }
      }
      if (family === "gap" && !selected.length) v.incompleteNetwork = true;
      if (["edge", "long"].includes(family)) {
        o.after.gaPresent = true;
        o.after.ttl.ga = (family === "edge" ? 9 * 86400 + 1 : 12 * 86400 + 47) - selected.length;
      }
      if (["signals", "script"].includes(family)) {
        v.detail.review.flows.push({
          site: "googletagmanager.com", position: ++o.requestsSeen, script: true,
          route: family === "signals" ? "google-ads-tag" : "tag-manager", status: 200,
          method: "GET", started: 210, pageMatch: false, setsAnalytics: false, fields: []
        });
      }
      const obs = o.requests.flatMap((r, k) => r.kind !== "ga4" ? [] : [{
        path: path + request + k, owner: r.owner, format: r.kind, to: r.destination,
        started: r.started, responded: r.responded, delivery: r.delivery, http: r.status, fields: r.fields, events: r.events
      }]);
      const scripts = v.detail.review.flows.map(f => ({ path: path + flow, route: f.route, http: f.status, site: f.site }));
      if (o.after.ttl.ga !== null) obs.push({ path: path + expiry, secondsLeft: o.after.ttl.ga });
      const time = choice ? { click: o.choice, confirmed: o.confirmed,
        analyticsBefore: o.before.analytics, analyticsAfter: o.after.analytics, saved: v.afterChoice } : {};
      selected.push({ path, variant, round: profile.round, role: o.role, gap: v.incompleteNetwork,
        ...time, ...(family === "signals" && { header: o.requests[0].wire.dnt, browser: o.dnt }),
        rows: [...obs, ...scripts] });
    }
  }
  for (const p of schedule(study).slice(study.profiles.length)) {
    assert.ok(p.diagnostic);
    const v = clean(p.visits[0], p.variant);
    v.detail = blankVisit("entry", v.observed, true).detail;
    study.profiles.push({ variant: p.variant, round: p.round, visits: [v] });
  }
  const raw = JSON.stringify(seal(study));
  const bundle = openBundle(raw);
  const source = family === "scope" ? scope : family === "paraphrase" ? notice : passage;
  const anchor = pointer(bundle, source);
  if (source !== notice) assert.equal((anchor.statement ?? anchor).quote, quote);
  const rows = selected.flatMap(s => s.rows);
  for (const row of rows) assert.ok(pointer(bundle, row.path));
  const citations = [source, "coverage", ...rows.map(r => r.path)];
  assert.ok(citations.includes(cite));
  const material = { document, source, choices: study.intent.choices, selected, citations };
  return { id, site: id, family, material, raw, expected: { verdict, cite, limit } };
}

export const cases = () => scenarios().map(scenario);

// Timed end-to-end locally from a selected synthetic study to a
// precomputed read-only answer. Only the named check reaches a model.
export async function assisted(test) {
  const { raw } = test;
  const { deck, view } = await localProjection({
    raw, size: Buffer.byteLength(raw), sourceSha256: sha(raw), input: JSON.parse(raw)
  }, { disclosure: "cited" });
  const tools = privateService(view, deck);
  const ids = tools.call("overview", {}).data.studies[0].passages;
  assert.ok(ids.length <= 1);
  if (!ids.length) return null;
  const result = tools.call("check_claim", { study: 1, ...ids[0] });
  assert.ok(result.data?.check);
  return result.data.check;
}

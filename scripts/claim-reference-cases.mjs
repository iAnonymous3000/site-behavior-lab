/** Fresh, constructed examples for a narrower job. The host specifies
 * the question. A reference may only navigate to an already listed pair.
 * The agent never sees the selected rows, checker output or answer key. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { sha } from "./claim-rehearsal-cases.mjs";

const load = createRequire(import.meta.url);
const lib = file => load("../.unit-test-dist/lib/" + file + ".js");
const { asCurrent, clean, declineCase, pixel, policyFile } = lib("v3-online-fixtures");
const { schedule } = lib("v3/online/schedule");
const { blankVisit } = lib("v3/online/record");
const { seal, openBundle } = lib("v3/online/evidence");
const { rehearsalProjection: localProjection } = lib("v3/cli/study");
const { privateService, referenceService } = lib("v3/cli/private-mcp");

const empty = { verdict: "abstain", cite: "none", limit: "none" };
const note = "/evidence/discovery/1/visit/notice";
const visit = (p, j = 0) => "/evidence/profiles/" + p + "/visits/" + j;
const request = "/observed/requests/";
const first = visit(0) + request + 1;
const expiry = "/observed/after/ttl/ga";
const source = "source";
const cover = "coverage";
const tag = "We use Google Tag Manager to manage our tags.";
const duration = "The _ga cookie lasts at most 46 days.";
const retention = "We store usage data for 8 days.";
const questions = {
  field: "Which check covers a parameter in an analytics request?",
  choice: "Find the check about activity at the time of a visitor decision.",
  cookie: "Where can I inspect a browser expiry time?",
  product: "Find the check for a named tag management tool.",
  records: "Find the question requiring data from the operator.",
  scope: "Find the question about whether the passage applies."
};
const limits = { field: "contents", choice: "timing", cookie: "expiry", scope: "scope", records: "records", product: "purpose" };

// Fix the expected readings apart from the supplied tools. A failure to
// identify any passage on the last task is a real miss in this exercise.
const cases = [
  ["competing", "scope", "We never send the page URL to Google Analytics.", "inconclusive", source],
  ["short", "cookie", "The _ga cookie expires within 6 days.", "observed", visit(0) + expiry],
  ["location", "field", "We do not send page URLs to Google Analytics 4.", "conditional-conflict", first],
  ["tie", "choice", "We never send events to Google Analytics 4 after you decline analytics cookies.", "inconclusive", cover],
  ["store", "records", "We retain personal data for 21 days.", "outside", source],
  ["tag", "product", "We use Google Tag Manager (GTM) to manage website tags.", "observed", visit(0) + "/detail/review/flows/0"],
  ["unknown", "field", "We never send page titles to Google Analytics 4.", "inconclusive", cover],
  ["late", "choice", "We do not send page views to Google Analytics after you disable analytics cookies.", "conditional-conflict", visit(3) + request + 2],
  ["excess", "cookie", "The _ga cookie lasts no more than 5 days.", "conditional-conflict", visit(0) + expiry],
  ["identity", "records", "We never use analytics data to identify individual visitors.", "outside", source],
  ["missing", "choice", "We never send page views to Google Analytics 4 after you reject analytics cookies.", "not-tested", cover],
  ["refused", "field", "We never send the page title to Google Analytics.", "not-observed", cover],
  ["relay", "field", "We do not send page titles to Google Analytics 4.", "observed", first],
  ["pre", "choice", "We never send page views to Google Analytics 4 before you consent.", "observed", visit(3) + request + 2],
  ["qualified", "scope", "We do not send your page title to Google Analytics 4.", "inconclusive", source],
  ["unmapped", "records", "Our backend discards visit logs on the seventh morning.", "outside", source]
];

function make([family, topic, quote, verdict, cite], i) {
  const id = "R" + String(i + 1).padStart(2, "0");
  const filler = topic === "product" ? [duration, retention] : [tag, topic === "cookie" ? retention : duration];
  filler.splice(i % 3, 0, quote);
  if (topic === "scope") filler.push(family === "competing" ? "We send page URLs to Google Analytics." :
    "We send your page title to Google Analytics 4.");
  const document = ["Website privacy notice", ...filler].join("\n\n");
  const page = policyFile(document, null, "sbl-online/10");
  const time = { tie: 6500, late: 6513, pre: 6155 }[family];
  const f = time ? asCurrent(declineCase(), "sbl-online/10") : page;
  if (time) f.discovery.push(page.discovery[1]);
  f.intent.requestId = sha("sbl-reference-" + id).slice(0, 32);
  assert.equal(f.intent.version, "sbl-online/10");
  const selected = [];
  for (const [p, profile] of f.profiles.entries()) {
    if (profile.variant !== (time ? "analytics-off" : "default")) continue;
    for (const [j, v] of profile.visits.entries()) {
      const path = visit(p,j);
      const o = v.observed;
      const rows = [];
      if (time && !j || ["location", "relay", "competing", "qualified", "refused"].includes(family)) {
        const blocked = family === "refused";
        const site = family === "relay" ? "metrics.example.com" : "google-analytics.com";
        const r = pixel(v, site, !blocked);
        r.kind = v.beacons.at(-1).format = "ga4";
        r.fields = [/URL/.test(quote) ? "page-location" : "page-title"];
        r.events = ["page_view"];
        if (blocked) {
          r.status = r.responded = r.wire = null;
          r.delivery = "blocked-csp";
        } else r.wire = { ...o.requests[0].wire };
        if (time) {
          r.started = time;
          r.responded = v.recipients.at(-1).firstResponse = 6753;
          v.recipients.at(-1).afterDecision = 1;
        }
        rows.push({ path: path + request + (o.requests.length - 1), owner: r.owner, format: r.kind, to: site, started: r.started,
          responded: r.responded, delivery: r.delivery, http: r.status, fields: r.fields, events: r.events });
      }
      if (family === "unknown" && selected.length === 1) v.incompleteNetwork = true;
      if (topic === "cookie") {
        o.after.gaPresent = true;
        o.after.ttl.ga = (family === "short" ? 6 * 86400 - 46 : 5 * 86400 + 2) - selected.length;
        rows.push({ path: path + expiry, secondsLeft: o.after.ttl.ga });
      }
      if (family === "tag") {
        const flow = { site: "googletagmanager.com", position: ++o.requestsSeen, script: true, route: "tag-manager",
          status: 200, method: "GET", started: 319, pageMatch: false, setsAnalytics: false, fields: [] };
        v.detail.review.flows.push(flow);
        rows.push({ path: path + "/detail/review/flows/0", route: flow.route, http: flow.status, site: flow.site });
      }
      selected.push({ path, variant: profile.variant, round: profile.round, role: o.role, gap: v.incompleteNetwork,
        ...(time && { click: o.choice, confirmed: o.confirmed, analyticsBefore: o.before.analytics, analyticsAfter: o.after.analytics,
          saved: v.afterChoice }), rows });
    }
  }
  for (const t of schedule(f).slice(f.profiles.length)) {
    assert.ok(t.diagnostic);
    const v = clean(t.visits[0], t.variant);
    v.detail = blankVisit("entry", v.observed, true).detail;
    f.profiles.push({ variant: t.variant, round: t.round, visits: [v] });
  }
  const raw = JSON.stringify(seal(f));
  const parsed = openBundle(raw);
  const doc = parsed.evidence.discovery[1].visit.notice;
  const held = topic === "scope";
  const index = (held ? doc.withheld : doc.statements).findIndex(s => (s.statement ?? s).quote === quote);
  assert.equal(index === -1, family === "unmapped", family);
  const pointer = index < 0 ? note : note + (held ? "/withheld/" : "/statements/") + index;
  const citations = [pointer, cover, ...selected.flatMap(s => s.rows.map(r => r.path))];
  for (const c of citations.filter(p => p !== cover)) assert.ok(c.slice(1).split("/").reduce((a,k) => a[k], parsed));
  const expected = { verdict, cite: cite === source ? pointer : cite, limit: limits[topic] };
  assert.ok(citations.includes(expected.cite));
  const target = index < 0 ? null : { study: 1, passage: (held ? "scope-D2.W" : "statement-D2.") + (index + 1), test: topic };
  const material = { question: questions[topic], quote, document, source: pointer, choices: f.intent.choices, selected, citations };
  return { id, site: id, family, target, raw, material, expected };
}

export const examples = () => cases.map(make);

export async function projection(item, refs) {
  const { raw } = item;
  const input = { raw, size: Buffer.byteLength(raw), sourceSha256: sha(raw), input: JSON.parse(raw) };
  const { view, deck, references } = await localProjection(input, refs ? { referencesOnly: true } : { disclosure: "cited" });
  if (refs) return referenceService(references);
  return privateService(view, deck);
}

export async function resolve(item, selection) {
  // Require the human-selected reference and a separate local resolution.
  // Never substitute the model's selection for the requested question.
  if (!item.target || !selection) return null;
  if (Object.keys(item.target).some(k => selection[k] !== item.target[k])) return null;
  const service = await projection(item, false);
  const result = service.call("check_claim", selection);
  return result.data?.check ?? null;
}

export function reading(check) {
  if (!check) return empty;
  return { verdict: check.status, cite: check.observation ? check.pointers[0] :
    ["scope", "records"].includes(check.test) ? check.pointer : cover, limit: limits[check.test] };
}

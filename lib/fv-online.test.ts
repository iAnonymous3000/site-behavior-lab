import assert from "node:assert/strict";
import { test } from "node:test";
import { assertCaughtBy, holds, loadVariant } from "./finite-check";
import { adsPromise, asCurrent, base, clean, declineCase, pixel, policyFile, step } from "./v3-online-fixtures";
import { portable, portableMarkdown } from "./v3/cases/portable";
import { PURPOSES } from "./v3/online/discovery";
import { issueAtEnd, publicSigningKey, signStudy } from "../cloudflare/investigation-issuer";
import { makeClaim, verifySignature } from "./v3/online/signature";
import { readForIssuance, readStream } from "./v3/online/frames";
import { makeCapture } from "./v3/online/receipt";
import { investigationStream } from "./v3/online/stream";

import { seal } from "./v3/online/evidence";
import { collection, comparison, samples } from "./v3/online/observations";
import { visitorFinding } from "./v3/online/outcomes";
import { ONLINE_VERSION, STREAM_BYTES } from "./v3/online/protocol";
import type { Case } from "./v3/online/record";
import { schedule } from "./v3/online/schedule";

const gpc = "We do not load third-party advertising tags when your browser sends a GPC signal.";
const quiet = "We retain analytics data for 12 months.";
const bit = [false, true];
const budget = "ON1: every authorized plan stays inside its disclosed visit limit";
const pairing = "ON2: diagnostics use the first unresolved or inconsistent pair";
const denominators = "ON3: each page has its own planned profiles";
const disclosure = "ON4: reduced output omits identifiers from the source study";

// Over-approximate the scheduler inputs, including controls which might
// not be discoverable together. The oracle uses the published ceilings,
// independently of the constants, predicate and fit logic under test.
function plans(run: typeof schedule) {
  const signals = [null, policyFile(gpc), policyFile(adsPromise)];
  let cases = 0, peak = 0;
  for (const mode of ["observe", "standard", "repeat"])
    for (const second of bit) for (const markers of bit) for (const control of ["none", "reject", "radio", "preference"])
      for (const homepage of bit) for (const telemetry of bit) for (const signal of signals)
        for (let count = 1; count <= (mode === "repeat" ? 6 : 7); count++) {
          const f = asCurrent(base());
          f.intent = { ...f.intent, version: ONLINE_VERSION, choices: mode !== "observe", repeat: mode === "repeat", markers };
          if (second) f.related = "/related";
          for (const d of PURPOSES.slice(1, count)) f.discovery.push({ path: "/" + d, visit: clean(step(d)) });
          const settings = f.discovery[homepage ? 0 : 3]?.visit;
          if (settings && control !== "none") {
            settings.control = control === "reject" ? "reject-all" : "radio";
            settings.preferenceControl = control === "preference";
          }
          if (telemetry && count >= 5) f.discovery[4].visit.control = "telemetry";
          if (signal) f.discovery[0].visit.notice = signal.discovery[1].visit.notice;
          const plan = run(f);
          const total = count + plan.reduce((sum, t) => sum + t.visits.length, 0);
          const extra = plan.filter(p => p.round === 3);
          const describe = () => ({ mode, second, markers, control, homepage, telemetry, count, total });
          holds(budget, total <= (mode === "observe" ? markers ? 27 : 25 : 52), describe);
          holds(budget, extra.length === 0 || (extra.length === 2 && extra.every(p =>
            p.visits.length === 1 && p.visits[0].document === "entry")), describe);
          holds(budget, plan.filter(t => t.variant === "markers").length === Number(markers), describe);
          holds(budget, mode !== "observe" || plan.every(p =>
            ["default", "gpc", "dnt", "gpc-header", "dnt-header", "markers"].includes(p.variant)), describe);
          // A complete prefix with one inconclusive GPC trial exercises
          // the separate, post-primary allocation in the current protocol.
          if (!signal) {
            f.profiles = plan.map(p => ({ variant: p.variant, round: p.round, visits: p.visits.map(s => clean(s, p.variant)) }));
            const gpc = f.profiles.find(p => p.variant === "gpc")?.visits.find(v => v.document === "entry");
            assert.ok(gpc);
            gpc.incompleteNetwork = true;
            const final = run(f);
            const limit = mode === "observe" ? markers ? 27 : 25 : 52;
            const tail = final.slice(plan.length);
            holds(budget, tail.length === (total + 2 <= limit ? 2 : 0) &&
              tail.every(p => !!p.diagnostic && p.round === 3 && p.visits.length === 1) &&
              total + tail.length <= limit, describe);
            assert.deepEqual(final.slice(0, plan.length), plan);
          }
          peak = Math.max(peak, total);
          cases++;
        }
  return { cases, peak };
}

test("ON1: discovery, repetition, permission and follow-up combinations fit the public ceiling", () => {
  assert.deepEqual(plans(schedule), { cases: 3840, peak: 52 });
});

// Six ordered trial outcomes per study. The fourth outcome is a positive
// despite incomplete coverage. It must count as a positive. Missing
// coverage alone can never justify a negative.
function diagnostic(run: typeof schedule) {
  const modes = ["gpc", "dnt", "default"] as const;
  const f = policyFile(quiet, "/info");
  const plan = schedule(f);
  const ordered = modes.flatMap(m => f.profiles.filter(p => p.variant === m));
  assert.equal(ordered.length, 6);
  const fixtures = ordered.map(p => ["quiet", "matched", "pending", "partial", "gap"].map(result => {
    const visits = structuredClone(p.visits);
    const v = visits.find(row => row.document === "entry")!;
    if (result === "matched" || result === "partial") pixel(v, "example.net");
    v.incompleteNetwork = result === "pending" || result === "partial";
    if (result === "gap") visits[0].observed.gaps.push("requests");
    return { visits, yes: result === "matched" || result === "partial" ? 1 : result === "quiet" ? 0 : null };
  }));
  for (let n = 0; n < 5 ** 6; n++) {
    const values = ordered.map((p, i) => {
      const chosen = fixtures[i][Math.floor(n / 5 ** i) % 5];
      p.visits = chosen.visits;
      return chosen.yes;
    });
    const want = modes.find((_, i) => values[2 * i] === null || values[2 * i] !== values[2 * i + 1]);
    const tail = run(f).slice(plan.length);
    const describe = () => ({ values, want, got: tail.map(p => p.variant) });
    holds(pairing, !want ? tail.length === 0 : tail.length === 2 && tail[0].variant === "default" &&
      tail[1].variant === (want === "dnt" ? "dnt" : "gpc") && tail.every(t => !!t.diagnostic), describe);
    if (run !== schedule) continue;
    const rows = samples(f);
    for (const [i, mode] of modes.entries()) {
      const actual = collection(rows.filter(s => s.profile >= 0 && !s.diagnostic && s.mode === mode &&
        s.step.document === "entry"));
      const pair = values.slice(i * 2, i * 2 + 2);
      holds(pairing, actual.planned === 2 && actual.tested === pair.filter(x => x !== null).length &&
        actual.yes === pair.filter(x => x === 1).length, describe);
    }
  }
}

test("ON2: every one of 15,625 primary response patterns agrees with diagnostic selection and coverage", () => {
  diagnostic(schedule);
});

function precommitted(choose: typeof visitorFinding, project: typeof portable) {
  for (const related of [null, "/study-info"]) for (const notice of [quiet, adsPromise, gpc]) {
    const f = policyFile(notice, related);
    for (const p of f.profiles.filter(p => p.variant === "default")) {
      for (const v of p.visits) pixel(v, "example.net");
    }
    const group = f.profiles.filter(p => p.variant === "gpc").flatMap(p => p.visits);
    assert.equal(group.length, (related ? 4 : 2) + Number(notice === gpc));
    for (let mask = 0; mask < 2 ** group.length; mask++) {
      group.forEach((v, i) => { v.observed.gaps = mask & (1 << i) ? ["signal"] : []; });
      const copy: Case = structuredClone(f);
      // Signal loss may call for a diagnostic pair. Here only the already
      // scheduled visits are available, so stop honestly at that prefix.
      if (schedule(copy).length > copy.profiles.length) copy.stop = "time";
      const bundle = seal(copy);
      const all = samples(copy).filter(s => !s.diagnostic);
      const matrix = comparison(copy, all);
      const pick = choose(copy, all, matrix);
      const why = () => ({ related, notice, mask });
      holds(denominators, !!pick?.sections.find(s => s.mode === "gpc")?.contrast === (mask === 0) &&
        !/Enable Global Privacy Control|use the refusal control/i.test(pick?.answer ?? ""), why);
      for (const row of matrix.filter(m => m.mode === "gpc")) {
        holds(denominators, row.metrics.collection.planned ===
          (row.document === "entry" && notice === gpc ? 3 : 2), why);
      }
      const reduced = project([{ bundle, sha256: "b".repeat(64) }], "reduced");
      const rendered = JSON.stringify(reduced) + portableMarkdown(reduced);
      holds(disclosure, !/example\.(?:org|net)|\/privacy|\/study-info|2026-01|[a-f0-9]{32}|third-party advertising tags|conversion tracking and retargeting|retain analytics data/i.test(rendered), why);
    }
  }
}

test("ON3 and ON4: withhold unsafe advice and identifying material across the 80 notice and signal-gap cases", () => {
  precommitted(visitorFinding, portable);
});

const binding = "ON5: only a complete claim for the admitted evidence and deployment is eligible";
async function eligibility(issuer: typeof readForIssuance) {
  const file = asCurrent(base());
  file.stop = "time";
  const bundle = seal(file);
  const deployment = "1".repeat(40);
  const step = { phase: "discovery", document: "entry", role: "page", variant: "default", round: 1, number: 1 } as const;
  const response = investigationStream(file.intent, new AbortController().signal, async (_, __, update, record) => {
    update(step);
    record(step, makeCapture(file, step));
    return bundle;
  }, () => {}, deployment);
  const lines = (await response.text()).trimEnd().split("\n");
  assert.equal(lines.length, 4);
  // Independently vary every combination of claim, scope, deployment, chain,
  // final evidence, completeness and framing. The signer never runs here.
  for (let mask = 0; mask < 128; mask++) {
    const terminal = JSON.parse(lines[3]);
    const snapshot = JSON.parse(lines[2]);
    if (mask & 1) terminal.claim.evidenceSha256 = "e".repeat(64);
    if (mask & 2) terminal.claim.scopeSha256 = "d".repeat(64);
    if (mask & 4) terminal.claim.deployment = "3".repeat(40);
    if (mask & 8) snapshot.chain = "4".repeat(64);
    if (mask & 16) terminal.end.elapsed++;
    const body = [lines[0], lines[1], JSON.stringify(snapshot), JSON.stringify(terminal)].join("\n") + "\n";
    const bytes = new TextEncoder().encode(mask & 32 ? body.slice(0, -1) : body);
    const intent = mask & 64 ? { ...file.intent, markers: !file.intent.markers } : file.intent;
    for (const width of [1, 37, bytes.length]) {
      const receiver = issuer(intent, deployment);
      let eligible = false;
      try {
        for (let pos = 0; pos < bytes.length; pos += width) receiver.onChunk(bytes.subarray(pos, pos + width));
        eligible = !!receiver.verifiedClaim();
      } catch (error) {
        // Parser failures must be ordinary rejections, not crashes.
        assert.match(String(error), /Invalid journey evidence or plan/);
      }
      holds(binding, eligible === (mask === 0), () => ({ mask, width }));
    }
  }
}

test("ON5: only the original study can reach issuance in 384 scope, content and framing cases", async () => {
  await eligibility(readForIssuance);
});

test("ON5 catches a reader that trusts the upstream evidence digest", async () => {
  const { readForIssuance: broken } = loadVariant<typeof import("./v3/online/frames")>(require.resolve("./v3/online/frames"),
    [{ find: "(0, signature_1.checkClaim)(complete, claim);", replace: "void claim;" }]);
  await assertCaughtBy("accept the supplied claim without checking it", binding, () => eligibility(broken));
});

test("ON1 catches lost diagnostic capacity accounting", async () => {
  const { schedule: broken } = loadVariant<typeof import("./v3/online/schedule")>(require.resolve("./v3/online/schedule"),
    [{ find: "trials.length = start;", replace: "void start;" }]);
  await assertCaughtBy("retain over-budget diagnostics", budget, () => plans(broken));
});

test("ON2 catches a lost earlier-page gap", async () => {
  const { schedule: broken } = loadVariant<typeof import("./v3/online/schedule")>(require.resolve("./v3/online/schedule"),
    [{ find: "previousGap || (previousGap = o.gaps.length > 0);", replace: "previousGap = o.gaps.length > 0;" }]);
  await assertCaughtBy("forget earlier-page gaps", pairing, () => diagnostic(broken));
});

test("ON3 catches pooling the related page with a homepage-only third trial", async () => {
  const { visitorFinding: broken } = loadVariant<typeof import("./v3/online/outcomes")>(require.resolve("./v3/online/outcomes"),
    [{ find: "measured.group.length !== planned.size", replace: "measured.group.length !== trials" }]);
  await assertCaughtBy("third profile expected on every page", denominators, () => precommitted(broken, portable));
});

test("ON4 catches disclosing study details in reduced output", async () => {
  const { portable: broken } = loadVariant<typeof import("./v3/cases/portable")>(require.resolve("./v3/cases/portable"),
    [{ find: 'const include = disclosure === "cited";', replace: "const include = true;" }]);
  await assertCaughtBy("cited material in a reduced file", disclosure, () => precommitted(visitorFinding, broken));
});

test("ON1 catches overrunning the ceiling after completing the primary trials", async () => {
  const { schedule: broken } = loadVariant<typeof import("./v3/online/schedule")>(require.resolve("./v3/online/schedule"),
    [{ find: "if (used + 2 >", replace: "if (false && used + 2 >" }]);
  await assertCaughtBy("add an unbudgeted post-primary pair", budget, () => plans(broken));
});

const veto = "ON6: refusal advice cannot ignore a switch from denied to granted";
function advice(choose: typeof visitorFinding) {
  let count = 0;
  for (const key of ["ads", "adData", "personalization"] as const)
    for (const moment of ["confirmed", "after", "reopened"] as const)
      for (const changed of bit) for (const round of [1, 2]) {
        const f = asCurrent(declineCase());
        for (const p of f.profiles) {
          if (["default", "gpc", "gpc-analytics-off"].includes(p.variant)) pixel(p.visits.at(-1)!, "example.net");
          if (p.variant !== "analytics-off" || p.round !== round) continue;
          const settings = p.visits.find(v => v.observed.role === "settings")!;
          const reopened = p.visits.find(v => v.observed.role === "reopened")!;
          settings.observed.before!.mode[key] = false;
          const at = moment === "confirmed" ? settings.detail!.confirmedMode :
            moment === "after" ? settings.observed.after!.mode : reopened.observed.before!.mode;
          at![key] = changed;
        }
        const all = samples(f).filter(s => !s.diagnostic);
        const pick = choose(f, all, comparison(f, all));
        holds(veto, pick?.sections.find(s => s.mode === "analytics-off")?.permission === changed &&
          pick.sections.find(s => s.mode === "analytics-off")?.contrast === !changed &&
          !/use the refusal control/i.test(pick.answer),
          () => ({ key, moment, round, changed, answer: pick?.answer }));
        count++;
      }
  return count;
}

test("ON6: recommendation safety at confirmation, after the action and on reopening in 36 cases", () => {
  assert.equal(advice(visitorFinding), 36);
});

test("ON6 catches advice that ignores an advertising permission change", async () => {
  const { visitorFinding: broken } = loadVariant<typeof import("./v3/online/outcomes")>(require.resolve("./v3/online/outcomes"),
    [{ find: "if (changed.some(s => names.some", replace: "if (false && changed.some(s => names.some" }]);
  await assertCaughtBy("ignore a switch to granted", veto, () => advice(broken));
});

const deployed = "1".repeat(40);
const otherBuild = "2".repeat(40);
function localIssuer() {
  const records = new Map<string, unknown>();
  return {
    kv: {
      get<T>(key: string) { return records.get(key) as T | undefined; },
      put(key: string, value: unknown) { records.set(key, value); }
    },
    transactionSync<T>(fn: () => T) { return fn(); }
  };
}

test("pinned receipt signing checks storage continuity and never initializes a missing key", async () => {
  const store = localIssuer();
  const key = await publicSigningKey(store);
  const file = policyFile();
  file.startedAt = new Date().toISOString();
  const claim = makeClaim(seal(file), deployed);
  assert.deepEqual(await publicSigningKey(store, key.sha256), key);
  const proof = await signStudy(store, claim, deployed, key.sha256);
  assert.equal(await verifySignature({ claim, proof }), key.sha256);
  const lost = localIssuer();
  let writes = 0;
  lost.kv.put = () => { writes++; };
  for (const state of [lost, store]) {
    const pin = state === lost ? key.sha256 : "0".repeat(64);
    await assert.rejects(publicSigningKey(state, pin));
    await assert.rejects(signStudy(state, claim, deployed, pin));
  }
  assert.equal(writes, 0);
});

async function signedPair(project: typeof portable) {
  const store = localIssuer();
  const key = await publicSigningKey(store);
  const end = Date.now();
  const studies = await Promise.all([0, 1].map(async i => {
    const file = policyFile(i ? quiet : adsPromise, "/study-info");
    file.startedAt = new Date(end - file.elapsed * (2 - i)).toISOString();
    file.intent.requestId = (i ? "a" : "b").repeat(32);
    if (i === 1) for (const p of file.profiles) if (p.variant === "default") {
      pixel(p.visits.find(v => v.document === "entry")!, "example.net");
    }
    const bundle = seal(file);
    const claim = makeClaim(bundle, deployed);
    const proof = await signStudy(store, claim, deployed);
    const receipt = { claim, proof };
    assert.equal(await verifySignature(receipt), key.sha256);
    return { bundle: { ...bundle, receipt }, sha256: (i ? "c" : "d").repeat(64) };
  }));
  const text = JSON.stringify(studies);
  const cited = portable(studies, "cited");
  assert.ok(cited.studies.every(s => s.source?.keySha256 === key.sha256 && s.source.deployment === deployed));
  // An ineligible comparison has no locations to remove. Prove this
  // fixture exercises the disclosure boundary before checking reduction.
  assert.equal(cited.comparisons[0].blocked, null);
  assert.deepEqual(cited.comparisons[0].locations, ["US-CA", "US-CA"]);
  const reduced = project(studies, "reduced");
  const rendered = JSON.stringify(reduced) + portableMarkdown(reduced);
  holds(disclosure, reduced.comparisons.length === 1 &&
    reduced.comparisons[0].locations === null && !reduced.comparisons[0].notices.length &&
    reduced.studies.every(s => !s.source && !s.originalSha256) &&
    !/example\.(?:org|net)|\/study-info|\/privacy|[a-f0-9]{32}|third-party conversion|retain analytics data|\d{4}-\d\d-\d\dT/i.test(rendered),
    () => ({ studies: reduced.studies.length, pairs: reduced.comparisons.length }));
  assert.equal(JSON.stringify(studies), text);
}

test("ON4: reduced comparisons of two signed studies retain no citation, location or receipt identifiers", async () => {
  await signedPair(portable);
});

test("ON4 catches a comparison disclosing locations even with redacted studies", async () => {
  const { portable: broken } = loadVariant<typeof import("./v3/cases/portable")>(require.resolve("./v3/cases/portable"),
    [{ find: "locations: included ? comparison.locations : null", replace: "locations: comparison.locations" }]);
  await assertCaughtBy("disclose comparison locations", disclosure, () => signedPair(broken));
});

const signRule = "ON7: the signer accepts only the active deployment";
async function signerScope(sign: typeof signStudy) {
  const file = asCurrent(base());
  file.stop = "time";
  file.startedAt = new Date().toISOString();
  const claim = makeClaim(seal(file), deployed);
  const store = localIssuer();
  const active = await sign(store, claim, deployed);
  assert.equal(await verifySignature({ claim, proof: active }), (await publicSigningKey(store)).sha256);
  for (const build of [otherBuild, undefined]) {
    const accepted = await sign(store, claim, build).then(() => true, () => false);
    holds(signRule, !accepted, () => ({ build }));
  }
}

test("ON7: the production stream issues exactly one verifiable proof only on a clean, bounded end", async () => {
  await signerScope(signStudy);
  const store = localIssuer();
  const file = asCurrent(base());
  file.intent.choices = file.intent.markers = false;
  file.profiles = schedule(file).map(p => ({
    variant: p.variant, round: p.round, visits: p.visits.map(s => clean(s, p.variant))
  }));
  asCurrent(file);
  file.startedAt = new Date().toISOString();
  const bundle = seal(file);
  const step = { phase: "discovery", document: "entry", role: "page", variant: "default", round: 1, number: 1 } as const;
  const wire = await investigationStream(file.intent, new AbortController().signal, async (_, __, update, record) => {
    update(step);
    record(step, makeCapture(file, step));
    let number = 1;
    const { origin, startedAt, elapsed, chromium, related } = file;
    for (const trial of file.profiles) for (const visit of trial.visits) {
      const progress = { phase: "experiment" as const, document: visit.document, role: visit.observed.role,
        variant: trial.variant, round: trial.round, number: ++number };
      update(progress);
      record(progress, { origin, startedAt, elapsed, chromium, related, path: null, visit });
    }
    return bundle;
  }, () => {}, deployed).text();
  const encode = (s: string) => new TextEncoder().encode(s);
  assert.ok(wire.includes(deployed));
  const original = encode(wire);
  const finalAt = wire.indexOf('{"end":');
  assert.ok(finalAt > 0);
  const complete = new Response(original, { headers: { "content-type": "application/x-ndjson" } });
  let calls = 0;
  const issue = (input: Response) => issueAtEnd(input, file.intent, deployed, claim => {
    calls++;
    return signStudy(store, claim, deployed);
  });
  const bytes = new Uint8Array(await issue(complete).arrayBuffer());
  assert.equal(calls, 1);
  assert.deepEqual(bytes.slice(0, original.length), original);
  const checked = readStream(file.intent, () => {});
  checked.onChunk(bytes);
  const reread = checked.finish(bytes);
  assert.equal(reread.sha256, bundle.sha256);
  assert.ok(reread.receipt);
  assert.equal(await verifySignature(reread.receipt), (await publicSigningKey(store)).sha256);
  // Valid JSON whitespace fills the input byte allowance while leaving
  // insufficient space for a proof. Every line is within its own cap.
  const lines = wire.trimEnd().split("\n");
  const extra = STREAM_BYTES - original.byteLength;
  const full = lines.map((line, i) =>
    line + " ".repeat(Math.floor(extra / lines.length) + Number(i < extra % lines.length)) + "\n").join("");
  const receiver = readForIssuance(file.intent, deployed);
  receiver.onChunk(encode(full));
  assert.equal(receiver.verifiedClaim()?.remaining, 0);
  for (const input of [wire.slice(0, -1), wire + "\n", wire.replace(deployed, otherBuild), wire.slice(0, finalAt), full]) {
    const response = new Response(encode(input), { headers: { "content-type": "application/x-ndjson" } });
    await assert.rejects(issue(response).arrayBuffer(), /receipt could not be completed/);
    assert.equal(calls, 1);
  }
});

test("ON7 catches signing for another deployment", async () => {
  const { signStudy: broken } = loadVariant<typeof import("../cloudflare/investigation-issuer")>(
    require.resolve("../cloudflare/investigation-issuer"),
    [{ find: "claim.deployment === deployment", replace: "true" }]);
  await assertCaughtBy("accept the other build at signing", signRule, () => signerScope(broken));
});

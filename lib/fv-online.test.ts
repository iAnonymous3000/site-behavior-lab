import assert from "node:assert/strict";
import { test } from "node:test";
import { assertCaughtBy, holds, loadVariant } from "./finite-check";
import { adsPromise, asCurrent, base, clean, pixel, policyFile, step } from "./v3-online-fixtures";
import { portable, portableMarkdown } from "./v3/cases/portable";
import { PURPOSES } from "./v3/online/discovery";
import { readForIssuance } from "./v3/online/frames";
import { makeCapture } from "./v3/online/receipt";
import { investigationStream } from "./v3/online/stream";

import { seal } from "./v3/online/evidence";
import { collection, comparison, samples } from "./v3/online/observations";
import { visitorFinding } from "./v3/online/outcomes";
import { ONLINE_VERSION } from "./v3/online/protocol";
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
      holds(denominators, !!pick?.answer.includes("Enable Global Privacy Control") === (mask === 0), why);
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

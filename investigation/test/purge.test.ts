import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { serialize } from "node:v8";
import ts from "@typescript/typescript6";
import { spawnSyncBounded } from "../../lib/bounded-spawn";
import { assertCaughtBy, holds, loadVariant, type SourceEdit } from "../../lib/finite-check";
import type { OwnerActor } from "../core/actor";
import { canonicalBytes, parseCanonical } from "../core/canonical-json";
import { createLog, putEvidence } from "../core/case-log";
import * as machine from "../core/case-machine";
import { recoverPurgeInventory } from "../core/purge-recovery";
import { retentionOf, step, type MachineEvent, type MachineState } from "../core/case-machine";
import { openCase } from "../core/case-store";
import * as production from "../core/purge";
import { purgeStep, retentionTier, type PathState, type PurgeEvent, type PurgeManifest } from "../core/purge";
import {
  actorsFor, CAPTURE_LABELS, captureOf, CASE_SCRIPT, confirmOf, continueScript, controlMet, digestOfRaw,
  driven, finishOf, frozen, IDENTITY_ALDER, logEvent, OWNER, planOf, RAW_OBJECTS, risingClock, runnerOf,
  runScript, startOf
} from "./case-fixture";
import { disposablePurgeCase, inspectPurgeInventory, type PurgeSnapshot } from "./disposable-purge";
import { CASE_A, CASE_B, encode, sha256OfBytes, sha256OfText, verifiedOwnerActor } from "./log-fixture";
import { NOW_MS } from "./token-fixture";

/**
 * What the raw tier still holds, as a read. No purge route exists. The reducer's
 * domain covers up to three paths, each read as absent or as remaining,
 * in every order to a stated depth, against a
 * plain map kept here.
 */

type PurgeModule = typeof production;
const variant = (...edits: SourceEdit[]) => loadVariant<PurgeModule>(require.resolve("../core/purge"), edits);

const PATH_ONE = "01".repeat(32);
const PATH_TWO = "02".repeat(32);
const PATH_THREE = "03".repeat(32);
const NOT_LISTED = "0f".repeat(32);

const SUMMARY = "SUMMARY_ONLY holds only with a manifest and every path on it absent, and an empty manifest has none that is not";

/** Every assignment of every length, so the read is held to the whole table and not to the paths a walk happened to reach. */
const checkEveryManifest = (module: PurgeModule) => {
  const states: readonly PathState[] = ["present", "absent", "remains"];
  let summaryOnly = 0;
  let total = 0;
  const paths = [PATH_ONE, PATH_TWO, PATH_THREE];
  const visit = (prefix: PurgeManifest, left: number): void => {
    const expected = prefix.every(({ state }) => state === "absent");
    const tier = module.retentionTier(prefix);
    holds(SUMMARY, tier === (expected ? "SUMMARY_ONLY" : "RAW_HELD"), () => ({ prefix, tier }));
    total += 1;
    if (expected) summaryOnly += 1;
    if (left === 0) return;
    for (const state of states) visit([...prefix, { path: paths[paths.length - left], state }], left - 1);
  };
  visit([], 3);
  // 1 + 3 + 9 + 27 manifests, and exactly one per length is all absent, the empty one among them.
  holds(SUMMARY, total === 40 && summaryOnly === 4, () => ({ total, summaryOnly }));
  // No manifest is not an empty one: nothing was listed, so nothing is known to be gone.
  holds(SUMMARY, module.retentionTier(null) === "RAW_HELD", () => "no manifest");
};

test("SUMMARY_ONLY, over every manifest of up to three paths", async () => {
  checkEveryManifest(production);
  assert.equal(retentionTier(null), "RAW_HELD");
  assert.equal(retentionTier([]), "SUMMARY_ONLY");
  await assertCaughtBy("a remaining path treated as purged", SUMMARY, () => checkEveryManifest(variant({ find: 'entry.state === "absent"', replace: 'entry.state !== "present"' })));
  await assertCaughtBy("an unchecked path treated as purged", SUMMARY, () => checkEveryManifest(variant({ find: 'entry.state === "absent"', replace: 'entry.state !== "remains"' })));
  await assertCaughtBy("one path absent being enough", SUMMARY, () => checkEveryManifest(variant({ find: "manifest.every((entry)", replace: "manifest.some((entry)" })));
  await assertCaughtBy("no manifest reading as purged", SUMMARY, () => checkEveryManifest(variant({ find: 'if (manifest === null)\n        return "RAW_HELD";', replace: 'if (manifest === null)\n        return "SUMMARY_ONLY";' })));
  await assertCaughtBy("an empty manifest reading as still held", SUMMARY, () => checkEveryManifest(variant({ find: 'if (manifest === null)\n        return "RAW_HELD";', replace: 'if (manifest === null || manifest.length === 0)\n        return "RAW_HELD";' })));
});

const WALK = "every order of purge events matches a plain map of what each path last read as";

const EVENTS: readonly PurgeEvent[] = [
  { type: "purge-manifest-recorded", paths: [PATH_ONE, PATH_TWO, PATH_THREE] },
  { type: "purge-manifest-recorded", paths: [] },
  { type: "purge-path-absent", path: PATH_ONE },
  { type: "purge-path-absent", path: PATH_TWO },
  { type: "purge-path-absent", path: PATH_THREE },
  { type: "purge-path-remains", path: PATH_ONE },
  { type: "purge-path-remains", path: PATH_TWO },
  { type: "purge-path-absent", path: NOT_LISTED },
  { type: "purge-path-remains", path: NOT_LISTED }
];

type Model = Map<string, PathState> | null;

/** The plain model: no manifest, or a map of each listed path to what it last read as. */
function expect(model: Model, event: PurgeEvent, closed: boolean): Readonly<{ refusal: string }> | Readonly<{ next: Model }> {
  if (!closed) return { refusal: "case-open" };
  if (event.type === "purge-manifest-recorded") {
    if (model !== null) return { refusal: "manifest-already-recorded" };
    return { next: new Map(event.paths.map((name) => [name, "present"])) };
  }
  if (model === null || !model.has(event.path)) return { refusal: "no-such-path" };
  const state = event.type === "purge-path-absent" ? "absent" : "remains";
  if (model.get(event.path) === state) return { refusal: "path-status-unchanged" };
  return { next: new Map(model).set(event.path, state) };
}

const checkWalk = (module: PurgeModule, depth: number, closed = true): number => {
  let pairs = 0;
  const descend = (manifest: PurgeManifest | null, model: Model, left: number): void => {
    if (left === 0) return;
    for (const event of EVENTS) {
      pairs += 1;
      const answer = module.purgeStep(closed, manifest, event);
      const expected = expect(model, event, closed);
      if ("refusal" in expected) {
        holds(WALK, !answer.ok && answer.refusal === expected.refusal, () => ({ manifest, event, answer }));
        continue;
      }
      holds(WALK, answer.ok, () => ({ manifest, event, answer }));
      if (!answer.ok) continue;
      const nextModel = expected.next as Map<string, PathState>;
      holds(WALK, answer.manifest.length === nextModel.size && answer.manifest.every(({ path: name, state }) => nextModel.get(name) === state), () => ({ manifest, event, answer }));
      // The tier follows the listing, including when a path reads as back.
      const tier = module.retentionTier(answer.manifest);
      const allGone = [...nextModel.values()].every((state) => state === "absent");
      holds(WALK, tier === (allGone ? "SUMMARY_ONLY" : "RAW_HELD"), () => ({ answer, tier }));
      descend(answer.manifest, nextModel, left - 1);
    }
  };
  descend(null, null, depth);
  return pairs;
};

test("every order of purge events to depth 7, against a plain map", () => {
  // Past the manifest a path moves only to a state it is not in, so the fan is what that leaves.
  assert.equal(checkWalk(production, 7), PURGE_WALK_PAIRS);
});

const PURGE_WALK_PAIRS = 6192;

test("a manifest is declared once, of distinct paths, and only a closed case has one", async () => {
  const closedOnly = (module: PurgeModule) => {
    for (const event of EVENTS) {
      const answer = module.purgeStep(false, [{ path: PATH_ONE, state: "present" }], event);
      holds(WALK, !answer.ok && answer.refusal === "case-open", () => ({ event, answer }));
    }
  };
  closedOnly(production);
  await assertCaughtBy("purging an open case", WALK, () => closedOnly(variant({ find: 'if (!closed)\n        return { ok: false, refusal: "case-open" };', replace: "" })));

  const malformed = "a manifest holds each path once, and whether it should list them is the fold's to say";
  const checkShape = (module: PurgeModule) => {
    for (const paths of [[PATH_ONE, PATH_ONE], [PATH_ONE, PATH_TWO, PATH_ONE]]) {
      const answer = module.purgeStep(true, null, { type: "purge-manifest-recorded", paths });
      holds(malformed, !answer.ok && answer.refusal === "manifest-malformed", () => ({ paths, answer }));
    }
    holds(malformed, module.purgeStep(true, null, { type: "purge-manifest-recorded", paths: [PATH_ONE, PATH_TWO] }).ok, () => "two distinct paths");
    // An empty one is a manifest: the path events find nothing on it, and a second is refused like any other.
    const empty = module.purgeStep(true, null, { type: "purge-manifest-recorded", paths: [] });
    holds(malformed, JSON.stringify(empty) === '{"ok":true,"manifest":[]}', () => empty);
    const again = module.purgeStep(true, [], { type: "purge-manifest-recorded", paths: [PATH_ONE] });
    holds(malformed, !again.ok && again.refusal === "manifest-already-recorded", () => again);
    const none = module.purgeStep(true, [], { type: "purge-path-absent", path: PATH_ONE });
    holds(malformed, !none.ok && none.refusal === "no-such-path", () => none);
  };
  checkShape(production);
  await assertCaughtBy("an empty manifest refused", malformed, () => checkShape(variant({ find: "if (new Set(event.paths).size !== event.paths.length)", replace: "if (event.paths.length === 0 || new Set(event.paths).size !== event.paths.length)" })));
  await assertCaughtBy("a repeated path accepted", malformed, () => checkShape(variant({ find: 'if (new Set(event.paths).size !== event.paths.length)\n                return { ok: false, refusal: "manifest-malformed" };', replace: "" })));
  await assertCaughtBy("an empty manifest taken as none, so a second can follow", malformed, () => checkShape(variant({ find: "if (manifest !== null)\n                return", replace: "if (manifest !== null && manifest.length > 0)\n                return" })));
});

for (const [name, depth, edits] of [
  ["a manifest recorded twice", 2, [{ find: 'if (manifest !== null)\n                return { ok: false, refusal: "manifest-already-recorded" };', replace: "" }]],
  ["a path not on the manifest accepted", 2, [{ find: 'if (entry === undefined)\n        return { ok: false, refusal: "no-such-path" };', replace: "if (entry === undefined)\n        return { ok: true, manifest };" }]],
  ["a repeat of a path's status accepted", 3, [{ find: 'if (entry.state === state)\n        return { ok: false, refusal: "path-status-unchanged" };', replace: "" }]],
  ["absent and remains swapped", 2, [{ find: 'return withPath(manifest, event.path, "remains");', replace: 'return withPath(manifest, event.path, "absent");' }]],
  ["absent changing every path", 3, [{ find: "candidate.path === path ? { path, state } : candidate", replace: "({ path: candidate.path, state })" }]],
  ["absent for good", 4, [{ find: "candidate.path === path ? { path, state } : candidate", replace: 'candidate.path === path ? { path, state: candidate.state === "absent" ? "absent" : state } : candidate' }]],
  ["a path starting as absent", 1, [{ find: 'event.paths.map((path) => ({ path, state: "present" }))', replace: 'event.paths.map((path) => ({ path, state: "absent" }))' }]]
] as const) {
  test(`the walk catches ${name}`, async () => {
    await assertCaughtBy(name, WALK, () => checkWalk(variant(...(edits as readonly SourceEdit[])), depth));
  });
}

test("the reducer's signature is the closed flag, the manifest and the event, and its answer reads nothing else", () => {
  // The separate exploration rests on this, so widening it must fail here.
  assert.equal(purgeStep.length, 3);
  const source = readFileSync(path.join(process.cwd(), "investigation/core/purge.ts"), "utf8");
  const file = ts.createSourceFile("purge.ts", source, ts.ScriptTarget.Latest, true);
  let parameters: string[] | null = null;
  ts.forEachChild(file, (node) => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === "purgeStep") parameters = node.parameters.map((parameter) => parameter.getText());
  });
  assert.deepEqual(parameters, ["closed: boolean", "manifest: PurgeManifest | null", "event: PurgeEvent"]);
  checkSlice(machine);
});

const SLICE = "a purge reads the closed flag and the manifest, and nothing else of a closed case";

/** Closed cases that differ in everything a purge could read, each closed its own way. */
const closedStates = (module: typeof machine): readonly (readonly [string, MachineState])[] => [
  ["cancelled before anything", driven(module, SLICE, planOf("B1", "I1"), { type: "case-cancelled", by: OWNER })],
  ["cancelled after a visit", driven(module, SLICE, planOf("B1", "I1"), frozen, controlMet(), startOf("B1"), ...captureOf("B1"), finishOf("B1"), confirmOf("B1"), { type: "case-cancelled", by: OWNER })],
  ["cancelled with cleanup open", driven(module, SLICE, planOf("B1", "I1"), frozen, controlMet(), startOf("B1"), { type: "case-cancelled", by: OWNER })],
  ["exploratory, on an exception", driven(module, SLICE, planOf("B1", "I1"), frozen, { type: "exception-recorded", slot: "B1", by: OWNER }, startOf("B1"), { type: "case-cancelled", by: OWNER })],
  ["completed", driven(module, SLICE, planOf("B1"), frozen, controlMet(), startOf("B1"), ...captureOf("B1"), finishOf("B1"), confirmOf("B1"))],
  ["a case deadline", driven(module, SLICE, planOf("B1", "I1"), frozen, { type: "case-deadline", by: OWNER })],
  ["baseline not met", driven(module, SLICE, planOf("B1", "I1"), frozen, controlMet(), startOf("B1"), ...captureOf("B1"), finishOf("B1"), confirmOf("B1"), { type: "baseline-rule-recorded", result: "not_met", by: OWNER })]
];

const EVENT_LIST = [
  { type: "purge-path-absent", path: PATH_ONE },
  { type: "purge-manifest-recorded", paths: [PATH_ONE, PATH_TWO] },
  { type: "purge-manifest-recorded", paths: [PATH_THREE] },
  { type: "purge-path-absent", path: NOT_LISTED },
  { type: "purge-path-absent", path: PATH_ONE },
  { type: "purge-path-absent", path: PATH_ONE },
  { type: "purge-path-remains", path: PATH_ONE },
  { type: "purge-path-absent", path: PATH_TWO },
  { type: "purge-path-absent", path: PATH_ONE }
] as const;

/** What those events come to, spelled from the rule, on a closed case of any history. */
const SLICE_ANSWERS = [
  "no-such-path",
  [PATH_ONE, "present", PATH_TWO, "present"],
  "manifest-already-recorded",
  "no-such-path",
  [PATH_ONE, "absent", PATH_TWO, "present"],
  "path-status-unchanged",
  [PATH_ONE, "remains", PATH_TWO, "present"],
  [PATH_ONE, "remains", PATH_TWO, "absent"],
  [PATH_ONE, "absent", PATH_TWO, "absent"]
];

const checkSlice = (module: typeof machine) => {
  const closures = new Set<string>();
  const marks = new Set<boolean>();
  for (const [name, closed] of closedStates(module)) {
    holds(SLICE, closed.closedBy !== null, () => ({ name, closed }));
    closures.add(closed.closedBy as string);
    marks.add(closed.exploratory);
    let state = closed;
    EVENT_LIST.forEach((event, index) => {
      const answer = module.step(state, { ...event, by: OWNER } as MachineEvent);
      const seen = answer.ok ? (answer.state.purge as PurgeManifest).flatMap((entry) => [entry.path, entry.state]) : answer.refusal;
      holds(SLICE, JSON.stringify(seen) === JSON.stringify(SLICE_ANSWERS[index]), () => ({ name, index, event, seen }));
      if (!answer.ok) return;
      // Nothing but the manifest moved: not the mark, not the closure, not an attempt.
      holds(SLICE, JSON.stringify({ ...answer.state, purge: null }) === JSON.stringify({ ...closed, purge: null }), () => ({ name, index, state: answer.state }));
      state = answer.state;
    });
    holds(SLICE, module.retentionOf(state) === "SUMMARY_ONLY", () => ({ name, state }));
    // No manifest yet reads as held, however it closed, and an empty one as nothing held.
    holds(SLICE, module.retentionOf(closed) === "RAW_HELD", () => ({ name, closed }));
    const empty = module.step(closed, { type: "purge-manifest-recorded", paths: [], by: OWNER });
    holds(SLICE, empty.ok && module.retentionOf(empty.state) === "SUMMARY_ONLY", () => ({ name, empty }));
  }
  // The states really did differ: each closure, and both values of the mark.
  holds(SLICE, [...closures].sort().join() === "baseline_not_met,cancelled,completed,deadline", () => [...closures]);
  holds(SLICE, marks.size === 2, () => [...marks]);
};

test("a purge answers the same on every closed case, however it closed and whatever it held", async () => {
  checkSlice(machine);
  const broken = (...edits: SourceEdit[]) => () => checkSlice(loadVariant<typeof machine>(require.resolve("../core/case-machine"), edits));
  await assertCaughtBy("a purge needing a cancelled case", SLICE, broken({ find: "(0, purge_1.purgeStep)(state.closedBy !== null, state.purge, event)", replace: '(0, purge_1.purgeStep)(state.closedBy === "cancelled", state.purge, event)' }));
  await assertCaughtBy("a purge needing nothing pending", SLICE, broken({ find: "(0, purge_1.purgeStep)(state.closedBy !== null, state.purge, event)", replace: "(0, purge_1.purgeStep)(isTerminal(state), state.purge, event)" }));
  await assertCaughtBy("a purge refused on an exploratory case", SLICE, broken({ find: "(0, purge_1.purgeStep)(state.closedBy !== null, state.purge, event)", replace: "(0, purge_1.purgeStep)(state.closedBy !== null && !state.exploratory, state.purge, event)" }));
  await assertCaughtBy("a purge clearing the exploratory mark", SLICE, broken({ find: "accept({ ...state, purge: result.manifest })", replace: "accept({ ...state, purge: result.manifest, exploratory: false })" }));
});

test("through the machine a purge is the owner's: a variant that lets anyone is caught", async () => {
  const property = "a purge event is the owner's";
  const check = (module: typeof machine) => {
    const closedState = driven(module, property, planOf("B1"), { type: "case-cancelled", by: OWNER });
    const answer = module.step(closedState, { type: "purge-manifest-recorded", paths: [PATH_ONE, PATH_TWO], by: runnerOf("B1") });
    holds(property, !answer.ok && answer.refusal === "owner-only", () => answer);
  };
  check(machine);
  const variantMachine = loadVariant<typeof machine>(require.resolve("../core/case-machine"), [{ find: 'function purgeEvent(state, event) {\n    if (!isOwner(event.by))\n        return refuse("owner-only");', replace: "function purgeEvent(state, event) {" }]);
  await assertCaughtBy("a purge from anyone", property, () => check(variantMachine));
  const closedFlag = loadVariant<typeof machine>(require.resolve("../core/case-machine"), [{ find: "(0, purge_1.purgeStep)(state.closedBy !== null, state.purge, event)", replace: "(0, purge_1.purgeStep)(true, state.purge, event)" }]);
  const open = driven(closedFlag, "the path runs", planOf("B1"), frozen);
  assert.deepEqual(step(driven(machine, "the path runs", planOf("B1"), frozen), { type: "purge-manifest-recorded", paths: [PATH_ONE], by: OWNER }), { ok: false, refusal: "case-open" });
  assert.equal(closedFlag.step(open, { type: "purge-manifest-recorded", paths: [PATH_ONE], by: OWNER }).ok, true, "this is what that test holds off");
});

test("through the machine a purge is the owner's, needs a closed case, and leaves evidence and attempts alone", () => {
  const open = driven(machine, "the path runs", planOf("B1", "I1"), frozen, controlMet(), startOf("B1"), { type: "evidence-recorded", slot: "B1", id: "row-kept", by: runnerOf("B1") });
  const manifest: MachineEvent = { type: "purge-manifest-recorded", paths: [PATH_ONE, PATH_TWO], by: OWNER };
  const asked = step(open, manifest);
  assert.deepEqual(asked, { ok: false, refusal: "case-open" });
  const closedAnswer = step(open, { type: "case-cancelled", by: OWNER });
  assert.ok(closedAnswer.ok);
  const closed = closedAnswer.state;
  assert.deepEqual(step(closed, { ...manifest, by: runnerOf("B1") }), { ok: false, refusal: "owner-only" });
  const listed = step(closed, manifest);
  assert.ok(listed.ok);
  const firstGone = step(listed.state, { type: "purge-path-absent", path: PATH_ONE, by: OWNER });
  assert.ok(firstGone.ok);
  const stillThere = retentionOf(firstGone.state);
  assert.equal(stillThere, "RAW_HELD", "one of two paths gone is not all of them");
  const secondGone = step(firstGone.state, { type: "purge-path-absent", path: PATH_TWO, by: OWNER });
  assert.ok(secondGone.ok);
  assert.equal(retentionOf(secondGone.state), "SUMMARY_ONLY");
  assert.deepEqual(step(secondGone.state, { type: "purge-path-absent", path: PATH_TWO, by: OWNER }), { ok: false, refusal: "path-status-unchanged" }, "a repeat of a status has nothing to say, so no event leaves a state where it was");
  assert.deepEqual(secondGone.state.attempts, closed.attempts, "purging touches no attempt and no evidence id");
  assert.deepEqual(secondGone.state.attempts[0].evidence, ["row-kept"]);
  assert.deepEqual(step(secondGone.state, { type: "purge-path-remains", path: NOT_LISTED, by: OWNER }), { ok: false, refusal: "no-such-path" });
  const back = step(secondGone.state, { type: "purge-path-remains", path: PATH_ONE, by: OWNER });
  assert.ok(back.ok);
  assert.equal(retentionOf(back.state), "RAW_HELD", "a later listing that finds it takes SUMMARY_ONLY back");
  // What remains: a path can read absent, remains and absent again, so a purge state can return. Only the capture events cannot.
  const again = step(back.state, { type: "purge-path-absent", path: PATH_ONE, by: OWNER });
  assert.ok(again.ok);
  assert.deepEqual(again.state, secondGone.state);
});

// Storage checks use disposable maps only. These cases exercise a verified
// fixture owner and the actual fold. They say nothing about durable recovery,
// remote storage, concurrent writes, or when a purge should be scheduled.
const purgeTime = NOW_MS + 180_000;
const retained = ["raw-plan", "raw-fixture", "raw-criterion", "raw-patch"];
const controlOnly = "a fixture named only by a missed control";
const namedRaw = [...CAPTURE_LABELS.map(digestOfRaw), sha256OfText(controlOnly)].sort();

async function closedFixture(owner: OwnerActor, caseId = CASE_A) {
  const trial = disposablePurgeCase(caseId);
  // A later owner event keeps this digest. Its earlier upload cannot
  // authorize deleting it as a stranded capture.
  await trial.upload(encode(RAW_OBJECTS["raw-patch"]));
  const control = await putEvidence(trial.stores, encode(controlOnly));
  assert.ok(control.ok);
  const commands = CASE_SCRIPT.map((command) => command.mark !== "control-failed" ? command : {
    ...command, event: logEvent("control-recorded", {
      configuration: { ...IDENTITY_ALDER, fixtureDigest: control.digest }, result: "not_met"
    })
  });
  await runScript({ stores: trial.stores, caseId, actorOf: actorsFor(owner), now: risingClock(NOW_MS), commands });
  return trial;
}

test("only a verified owner can purge a closed fixture, and a started visit forbids an empty manifest", async () => {
  const owner = await verifiedOwnerActor();
  for (const started of [false, true]) {
    const trial = disposablePurgeCase(CASE_A);
    const { stores } = trial;
    assert.ok((await createLog(stores)).ok);
    for (const label of retained.slice(0, 3)) assert.ok((await putEvidence(stores, encode(RAW_OBJECTS[label]))).ok);
    const world = { stores, caseId: CASE_A, actorOf: actorsFor(owner), now: risingClock(NOW_MS) };
    await continueScript({ ...world, commands: CASE_SCRIPT.slice(0, started ? 6 : 2) });
    assert.deepEqual(await trial.purge(owner, purgeTime), { ok: false, tier: "RAW_HELD", reason: "case-open" });
    if (started) await trial.upload(encode("interrupted without a row"));
    await continueScript({ ...world, commands: [CASE_SCRIPT.at(-1)!] });
    const before = structuredClone(stores.evidence.objects);
    const head = stores.head.value;
    for (const actor of [actorsFor(owner)("B1"), { ...owner }]) {
      assert.deepEqual(await trial.purge(actor, purgeTime), { ok: false, tier: "RAW_HELD", reason: "owner-only" });
    }
    assert.deepEqual(await trial.purge(owner, owner.exp * 1000), { ok: false, tier: "RAW_HELD", reason: "owner-time" });
    assert.equal(stores.head.value, head);
    const result = await trial.purge(owner, purgeTime);
    if (started) {
      assert.deepEqual(result, { ok: false, tier: "RAW_HELD", reason: "manifest-empty-after-a-visit" });
      assert.equal(stores.head.value, head);
    } else {
      assert.deepEqual(result, { ok: true, tier: "SUMMARY_ONLY", kept: [...before.keys()].sort(), named: [], orphans: [] });
    }
    assert.deepEqual(stores.evidence.objects, before);
  }
});

test("exact inventory includes an unacknowledged upload, keeps owner objects and isolates equal digests in another case", async () => {
  const owner = await verifiedOwnerActor();
  const trial = await closedFixture(owner);
  const other = await closedFixture(owner, CASE_B);
  const untouched = structuredClone(other.stores.evidence.objects);
  const { evidence, entries } = trial.stores;
  const history = structuredClone(entries.objects);
  const orphan = "only the upload landed";
  const write = evidence.createOnly.bind(evidence);
  evidence.createOnly = async (...args) => {
    await write(...args);
    throw new Error("write acknowledgement lost");
  };
  await assert.rejects(trial.upload(encode(orphan)), /write acknowledgement lost/);
  evidence.createOnly = write;
  assert.equal(evidence.objects.size, retained.length + namedRaw.length + 1);
  const result = await trial.purge(owner, purgeTime);
  assert.deepEqual(result, {
    ok: true, tier: "SUMMARY_ONLY", kept: retained.map(digestOfRaw).sort(), named: namedRaw, orphans: [sha256OfText(orphan)]
  });
  assert.deepEqual(evidence.objects, new Map(retained.map((key) => [digestOfRaw(key), encode(RAW_OBJECTS[key])])));
  for (const [path, bytes] of history) assert.deepEqual(entries.objects.get(path), bytes);
  const final = trial.checkpoint()!;
  assert.deepEqual(final.manifest, namedRaw.map((path) => ({ path, state: "absent" })));
  assert.deepEqual(await trial.purge(owner, purgeTime), result);
  assert.equal(trial.checkpoint()?.head, final.head, "a retry writes no repeated confirmation");
  assert.deepEqual(other.stores.evidence.objects, untouched);
  assert.ok((await openCase(other.stores, CASE_B)).ok);
  // The ordinary reader still requires all historical capture bytes.
  const cold = await openCase(trial.stores, CASE_A);
  assert.ok(!cold.ok && cold.refusal === "evidence-missing");
});

test("an object with no upload record or a damaged retained object blocks deletion", async () => {
  const owner = await verifiedOwnerActor();
  for (const reason of ["unexplained-object", "evidence-changed"]) {
    const trial = await closedFixture(owner);
    const { stores } = trial;
    if (reason === "unexplained-object") await putEvidence(stores, encode("no known writer"));
    else stores.evidence.objects.set(digestOfRaw("raw-plan"), encode("edited"));
    const before = structuredClone(stores.evidence.objects);
    const head = stores.head.value;
    assert.deepEqual(await trial.purge(owner, purgeTime), { ok: false, tier: "RAW_HELD", reason });
    assert.equal(stores.head.value, head);
    assert.deepEqual(stores.evidence.objects, before);
  }
});

test("a delete acknowledgement or a failed read cannot confirm absence", async () => {
  const owner = await verifiedOwnerActor();
  const trial = await closedFixture(owner);
  const { evidence } = trial.stores;
  const remove = evidence.objects.delete.bind(evidence.objects);
  evidence.objects.delete = () => true;
  assert.deepEqual(await trial.purge(owner, purgeTime), { ok: false, tier: "RAW_HELD", reason: "object-remains" });
  const manifest = () => trial.checkpoint()!.manifest;
  assert.deepEqual(manifest()[0], { path: namedRaw[0], state: "remains" });
  evidence.objects.delete = remove;
  const read = evidence.read.bind(evidence);
  evidence.read = async (path, bound) => evidence.objects.has(path) ? read(path, bound) : "not-an-object";
  assert.deepEqual(await trial.purge(owner, purgeTime), { ok: false, tier: "RAW_HELD", reason: "verification-failed" });
  assert.equal(manifest()[0].state, "remains");
  evidence.read = read;
  assert.equal((await trial.purge(owner, purgeTime)).tier, "SUMMARY_ONLY");
});

function snapshotOf(trial: ReturnType<typeof disposablePurgeCase>): PurgeSnapshot {
  return {
    receipt: trial.receipt()!, head: trial.stores.head.value,
    entries: new Map(trial.stores.entries.objects), objects: new Map(trial.stores.evidence.objects)
  };
}

test("journal recovery itself checks the actor, time and exact receipt before trusting an inventory", async () => {
  const owner = await verifiedOwnerActor();
  const trial = await closedFixture(owner);
  assert.equal((await trial.purge(owner, purgeTime)).ok, true);
  const saved = snapshotOf(trial);
  const recover = (actor: OwnerActor, time: number, receipt = saved.receipt) =>
    recoverPurgeInventory(trial.stores, CASE_A, actor, time, receipt, sha256OfBytes(receipt), saved.objects.keys());
  assert.equal((await recover(owner, purgeTime)).ok, true);
  for (const actor of [actorsFor(owner)("B1"), { ...owner }]) {
    assert.deepEqual(await recover(actor as OwnerActor, purgeTime), { ok: false, reason: "owner-only" });
  }
  assert.deepEqual(await recover(owner, owner.exp * 1000), { ok: false, reason: "owner-time" });
  assert.deepEqual(await recover(owner, purgeTime - 1), { ok: false, reason: "time-went-backward" });
  const receipt = parseCanonical(saved.receipt) as { named: string[] };
  for (const changed of [{ ...receipt, extra: true }, { ...receipt, orphans: [receipt.named[0]] }]) {
    assert.deepEqual(await recover(owner, purgeTime, canonicalBytes(changed)!), { ok: false, reason: "bad-receipt" });
  }
});

test("each lost delete response recovers in a fresh process with only the anchored receipt and copied stores", async () => {
  const owner = await verifiedOwnerActor();
  const orphan = "arrived before a row";
  const paths = [sha256OfText(orphan), ...namedRaw];
  for (const lost of paths) {
    const trial = await closedFixture(owner);
    await trial.upload(encode(orphan));
    const objects = trial.stores.evidence.objects;
    const remove = objects.delete.bind(objects);
    const deleted: string[] = [];
    let anchor = "";
    objects.delete = (path) => {
      // Model a trusted digest saved separately before the first delete.
      if (!deleted.length) {
        const receipt = trial.receipt()!;
        assert.deepEqual(parseCanonical(receipt), {
          caseId: CASE_A, manifestHead: trial.stores.head.value, kept: retained.map(digestOfRaw).sort(),
          named: namedRaw, orphans: [sha256OfText(orphan)]
        });
        anchor = sha256OfBytes(receipt);
      }
      deleted.push(path);
      const removed = remove(path);
      if (path === lost) throw new Error("delete acknowledgement lost");
      return removed;
    };
    await assert.rejects(trial.purge(owner, purgeTime), /delete acknowledgement lost/);
    assert.equal(objects.has(lost), false);
    assert.equal(retentionTier(trial.checkpoint()!.manifest), "RAW_HELD");

    // A fresh reader receives only receipt bytes, the independent anchor,
    // case ID and a complete snapshot. Even the last loss permits only a
    // statement about these objects until the log is separately verified.
    const receipt = trial.receipt()!;
    const copy = structuredClone(new Map(objects));
    const cut = paths.indexOf(lost) + 1;
    assert.deepEqual(inspectPurgeInventory(CASE_A, receipt, anchor, copy), {
      ok: true, remaining: paths.slice(cut), absent: paths.slice(0, cut)
    });
    assert.deepEqual(copy, new Map(objects));
    assert.deepEqual(inspectPurgeInventory(CASE_B, receipt, anchor, copy), { ok: false, reason: "wrong-case" });
    const edited = canonicalBytes({ caseId: CASE_A, manifestHead: PATH_ONE, kept: [], named: [], orphans: [] })!;
    assert.deepEqual(inspectPurgeInventory(CASE_A, edited, anchor, copy), { ok: false, reason: "receipt-changed" });
    const extra = new Map(copy).set(sha256OfText("unknown"), encode("unknown"));
    assert.deepEqual(inspectPurgeInventory(CASE_A, receipt, anchor, extra), { ok: false, reason: "unknown-object" });
    if (cut < paths.length) {
      const damaged = new Map(copy).set(paths[cut], encode("changed capture"));
      assert.deepEqual(inspectPurgeInventory(CASE_A, receipt, anchor, damaged), { ok: false, reason: "object-changed" });
    }
    const plan = digestOfRaw("raw-plan");
    copy.get(plan)![0] ^= 1;
    assert.deepEqual(inspectPurgeInventory(CASE_A, receipt, anchor, copy), { ok: false, reason: "object-changed" });
    copy.delete(plan);
    assert.deepEqual(inspectPurgeInventory(CASE_A, receipt, anchor, copy), { ok: false, reason: "retained-object-missing" });

    const snapshot = snapshotOf(trial);
    const child = spawnSyncBounded(process.execPath, [require.resolve("./purge-restart-child")], {
      input: serialize({ snapshot, anchor, atMs: purgeTime }), encoding: "utf8"
    });
    assert.equal(child.status, 0, child.stderr);
    const head = trial.stores.head.value;
    assert.equal((await trial.purge(actorsFor(owner)("B1"), purgeTime)).ok, false);
    assert.deepEqual(await trial.purge(owner, purgeTime - 1), { ok: false, tier: "RAW_HELD", reason: "time-went-backward" });
    assert.equal(trial.stores.head.value, head);
    assert.equal((await trial.purge(owner, purgeTime)).tier, "SUMMARY_ONLY");
    assert.deepEqual(deleted, paths, "a retry only deletes objects it still finds");
    assert.deepEqual([...objects.keys()].sort(), retained.map(digestOfRaw).sort());
    assert.deepEqual(JSON.parse(child.stdout), {
      checkpoint: trial.checkpoint(), deleted: paths.slice(cut), remaining: [...objects.keys()].sort()
    }, "recovery in another process must produce the same exact journal head");
  }
});


test("recovery checks the saved manifest, attribution, retained bytes and case history before touching another object", async () => {
  const owner = await verifiedOwnerActor();
  const trial = await closedFixture(owner);
  const previousHead = trial.stores.head.value;
  const objects = trial.stores.evidence.objects;
  const original = objects.get(namedRaw[0])!;
  let anchor = "";
  const remove = objects.delete.bind(objects);
  objects.delete = (path) => {
    if (!anchor) anchor = sha256OfBytes(trial.receipt()!);
    if (path === namedRaw[1]) throw new Error("interrupted");
    return remove(path);
  };
  await assert.rejects(trial.purge(owner, purgeTime), /interrupted/);
  const saved = snapshotOf(trial);
  const receipt = JSON.parse(new TextDecoder().decode(saved.receipt));
  const latest = JSON.parse(new TextDecoder().decode(saved.entries.get(saved.head!)!));

  async function refuses(reason: string, changes: Partial<PurgeSnapshot>, digest = anchor) {
    const snapshot = { ...saved, ...changes };
    const next = disposablePurgeCase(CASE_A, { snapshot, anchor: digest });
    assert.deepEqual(await next.purge(owner, purgeTime), { ok: false, tier: "RAW_HELD", reason });
    assert.deepEqual(snapshotOf(next), snapshot, "a refused restart must preserve every byte and the head");
  }

  await refuses("receipt-changed", { receipt: encode("{}") });
  await refuses("purge-manifest-missing", { head: previousHead });
  await refuses("entry-edited", { entries: new Map(saved.entries).set(receipt.manifestHead, encode("{}")) });
  await refuses("entry-missing", { entries: new Map() });
  await refuses("object-reappeared", { objects: new Map(saved.objects).set(namedRaw[0], original) });
  await refuses("unknown-object", { objects: new Map(saved.objects).set(sha256OfText("extra"), encode("extra")) });
  await refuses("verification-failed", { objects: new Map(saved.objects).set(namedRaw[1], encode("damaged")) });
  const missing = new Map(saved.objects);
  missing.delete(digestOfRaw("raw-plan"));
  await refuses("retained-object-missing", { objects: missing });

  // Even a matching digest cannot make a differently classified inventory
  // agree with the log, or make the actor of a later entry its owner.
  const changed = canonicalBytes({ ...receipt, kept: [], orphans: receipt.kept })!;
  await refuses("inventory-mismatch", { receipt: changed }, sha256OfBytes(changed));
  for (const [reason, altered] of [
    ["owner-mismatch", { ...latest, actor: { ...latest.actor, sub: "another-owner" } }],
    ["unexpected-purge-history", { ...latest, events: [logEvent("case-cancelled", {})] }],
    ["no-such-path", { ...latest, events: [logEvent("purge-path-absent", { path: PATH_ONE })] }]
  ] as const) {
    const bytes = canonicalBytes(altered)!;
    const head = sha256OfBytes(bytes);
    await refuses(reason, { head, entries: new Map(saved.entries).set(head, bytes) });
  }
});

test("a restart after a committed status loses no progress or duplicates when the head acknowledgement is lost", async () => {
  const owner = await verifiedOwnerActor();
  const trial = await closedFixture(owner);
  const { head } = trial.stores;
  const commit = head.compareAndSwap.bind(head);
  let anchor = "";
  head.compareAndSwap = async (expected, next) => {
    const updated = await commit(expected, next);
    if (updated && trial.receipt()) throw new Error("commit acknowledgement lost");
    return updated;
  };
  const objects = trial.stores.evidence.objects;
  const remove = objects.delete.bind(objects);
  objects.delete = (path) => {
    anchor = sha256OfBytes(trial.receipt()!);
    return remove(path);
  };
  await assert.rejects(trial.purge(owner, purgeTime), /commit acknowledgement lost/);
  const snapshot = snapshotOf(trial);
  assert.notEqual(snapshot.head, trial.checkpoint()?.head, "the cached status missed the commit");
  const recovered = disposablePurgeCase(CASE_A, { snapshot, anchor });
  assert.equal((await recovered.purge(owner, purgeTime)).tier, "SUMMARY_ONLY");
  assert.equal(recovered.stores.entries.objects.size, snapshot.entries.size + namedRaw.length - 1);
  assert.deepEqual(recovered.checkpoint()?.manifest, namedRaw.map((path) => ({ path, state: "absent" })));
  assert.deepEqual(snapshotOf(trial), snapshot, "the restart mutates only its own disposable copies");
});

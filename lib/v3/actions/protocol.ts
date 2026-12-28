/** Offline-only action experiment. No executable steps, supplied text,
 * arbitrary selectors, accounts, form submission or private report lookup. */
import { sha256BytesHex } from "../../sha256";
import { canonicalJsonV3 } from "../canonical-json";
import { websiteOrigin } from "../online/protocol";
import { bool, check, distinct, list, number, object, oneOf, optional, text } from "../journey/shape";

const id = text(/^[A-Za-z][A-Za-z0-9_-]{0,79}$/);
const path = text(/^\/(?!\/)[A-Za-z0-9._~/-]{0,199}$/);
const tasks = ["article", "game", "form", "search"] as const;
const plan = object({
  schema: oneOf("sbl-action-plan/1"),
  origin: text(/^(?:https:\/\/[a-z0-9.-]{1,253}|http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4})$/),
  rounds: number(1, 2),
  consent: optional(object({ path, acceptId: id, rejectId: id, cookie: text(/^[A-Za-z_-][A-Za-z0-9_.-]{0,79}$/) })),
  tasks: list(object({ kind: oneOf(...tasks), path, controlId: optional(id), confirmationId: optional(id) }), 4)
});
export type ActionPlan = ReturnType<typeof plan>;
export type Task = ActionPlan["tasks"][number];
export const experiment = "sbl-actions/1";
export const isFixture = (p: ActionPlan) => p.origin.startsWith("http://");
export const planDigest = (p: ActionPlan) => sha256BytesHex(new TextEncoder().encode(canonicalJsonV3(p)));

export function parseActionPlan(input: unknown) {
  const p = plan(input);
  const url = new URL(p.origin);
  check(url.origin === p.origin && (isFixture(p) ? !!url.port && Number(url.port) >= 1024 : websiteOrigin(p.origin) === p.origin));
  check(p.consent || p.tasks.length > 0);
  if (p.consent) distinct([p.consent.acceptId, p.consent.rejectId]);
  for (const step of p.tasks) {
    check((step.kind === "article") === (step.controlId === null));
    check((step.kind === "game") === (step.confirmationId !== null));
    if (step.confirmationId) check(step.confirmationId !== step.controlId);
  }
  for (const s of [...p.tasks, p.consent]) {
    if (s) check(!s.path.includes("//") && new URL(s.path, url).pathname === s.path);
  }
  distinct(p.tasks.map(t => t.kind + " " + t.path));
  return p;
}

const condition = oneOf("untouched", "reject", "accept");
export type Condition = ReturnType<typeof condition>;
export type Step = { kind: Task["kind"] | "choice" | "reopen"; task: number };
export function schedule(p: ActionPlan) {
  const profiles = [];
  const order: Condition[] = p.consent ? ["untouched", "reject", "accept"] : ["untouched"];
  for (let round = 1; round <= p.rounds; round++) {
    const steps: Step[] = p.tasks.map(({ kind }, i) => ({ kind, task: i + 1 }));
    if (round === 2) steps.reverse();
    if (p.consent) steps.unshift({ kind: "choice", task: 0 }, { kind: "reopen", task: 0 });
    for (const choice of round === 1 ? order : [...order].reverse()) profiles.push({ round, condition: choice, steps });
  }
  return profiles;
}

export const cap = 2000;
const count = number(0, cap);
const positive = optional(number(1, cap));
const windowCounts = object({
  requests: count, replies2xx: count, outside: count, outside2xx: count, failed: count,
  pending: count, literalRequests: positive, literal2xx: positive
});
export type Counts = ReturnType<typeof windowCounts>;
const reason = oneOf("skipped", "stopped", "navigation", "challenge", "control", "setting", "activity",
  "request-limit", "incomplete", "proxy", "unexpected-navigation", "browser");
const setting = optional(oneOf("absent", "on", "off", "unknown"));
const step = object({
  kind: oneOf("choice", "reopen", ...tasks), task: number(0, 4), status: optional(number(100, 599)),
  before: optional(windowCounts), after: optional(windowCounts), verified: bool,
  priorSetting: setting, finalSetting: setting, gap: optional(reason)
});
export type Observation = ReturnType<typeof step>;
export type Gap = NonNullable<Observation["gap"]>;
export type Setting = ReturnType<typeof setting>;
export type Profile = { round: number; condition: Condition; visits: Observation[] };
const recording = object({
  schema: oneOf(experiment), planSha256: text(/^[a-f0-9]{64}$/),
  started: text(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/), chromium: text(/^\d{1,4}(?:\.\d{1,7}){3}$/),
  fixture: bool, profiles: list(object({ round: number(1, 2), condition, visits: list(step, 6, 1) }), 6, 1)
});
export type Recording = ReturnType<typeof recording>;

export function emptyStep(s: Step, gap: Gap | null): Observation {
  return { ...s, status: null, before: null, after: null, priorSetting: null, finalSetting: null, verified: false, gap };
}

export const expectedSetting = (condition: Condition): Setting =>
  condition === "untouched" ? "absent" : condition === "accept" ? "on" : "off";

function validCounts(c: Counts, typed: boolean) {
  check(c.replies2xx + c.failed + c.pending <= c.requests && c.outside <= c.requests &&
    c.outside2xx <= Math.min(c.replies2xx, c.outside) && c.replies2xx - c.outside2xx <= c.requests - c.outside);
  check((c.literal2xx ?? 0) <= Math.min(c.literalRequests ?? 0, c.replies2xx) &&
    (c.literalRequests ?? 0) <= (typed ? c.requests : 0) &&
    (c.literalRequests ?? 0) - (c.literal2xx ?? 0) <= c.requests - c.replies2xx);
}

// Re-derive the matrix from the reviewed plan. Missing steps stay explicit,
// including after a refusal or cancellation. A valid shape is not a signature.
export function readActions(input: unknown, p: ActionPlan): Recording {
  const file = recording(input);
  const expected = schedule(p);
  check(file.planSha256 === planDigest(p) && file.fixture === isFixture(p) &&
    new Date(file.started).toISOString() === file.started && file.profiles.length === expected.length);
  let stopped = false;
  file.profiles.forEach((profile, i) => {
    const planned = expected[i];
    check(profile.condition === planned.condition && profile.round === planned.round && profile.visits.length === planned.steps.length);
    profile.visits.forEach((v, j) => {
      const s = planned.steps[j];
      check(s.kind === v.kind && s.task === v.task);
      if (stopped) {
        check(canonicalJsonV3(v) === canonicalJsonV3(emptyStep(s, "skipped")));
        return;
      }
      check(v.gap !== "skipped");
      if (v.before) validCounts(v.before, false);
      if (v.after) validCounts(v.after, ["form", "search"].includes(v.kind));
      check(!v.after || (v.before && v.kind !== "reopen"));
      if (!p.consent) check(v.priorSetting === null && v.finalSetting === null);
      if (v.gap) { stopped = true; return; }
      check(v.verified && v.status === 200 && v.before && v.before.replies2xx >= 1 &&
        !v.before.failed && !v.before.pending && !v.after?.failed && !v.after?.pending);
      check((v.kind === "reopen") === (v.after === null));
      if (p.consent) {
        const expected = expectedSetting(profile.condition);
        check(v.priorSetting === (v.kind === "choice" ? "absent" : expected) && v.finalSetting === expected);
      }
    });
  });
  return file;
}

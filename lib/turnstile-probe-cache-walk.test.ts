import assert from "node:assert/strict";
import { test } from "node:test";
import { TURNSTILE_CONFIGURATION_PROBE_TIMEOUT_MS } from "./edge-scan-gate";
import {
  TURNSTILE_PROBE_MAX_IN_FLIGHT,
  TURNSTILE_PROBE_SETTLED_TTL_MS,
  TURNSTILE_PROBE_UNAVAILABLE_TTL_MS,
  createTurnstileProbeCache,
  type TurnstileProbeResult
} from "./turnstile-probe-cache";

// Every schedule of a few requests against the real cache, checked against
// the properties of specs/turnstile-probe-cache/TurnstileProbeCache.tla.
// The clock moves only to the instants where the code's comparisons change
// (each answer's hold and hold plus one probe deadline, each probe's
// deadline, and one millisecond on), so every region of the clock the cache
// can tell apart is reached. A hung probe never settles: its request was
// cancelled and took its I/O with it.

// The cache branches only on whether a result is "unavailable", so
// "misconfigured" behaves as "verified" does and the walk settles probes with
// these two alone.
const RESULTS: readonly TurnstileProbeResult[] = ["verified", "unavailable"];
const PROBE_BOUND_MS = TURNSTILE_CONFIGURATION_PROBE_TIMEOUT_MS;
const holdOf = (result: TurnstileProbeResult) =>
  result === "unavailable" ? TURNSTILE_PROBE_UNAVAILABLE_TTL_MS : TURNSTILE_PROBE_SETTLED_TTL_MS;

type Step =
  | { kind: "arrive"; request: number }
  | { kind: "settle"; request: number; result: TurnstileProbeResult }
  | { kind: "hang"; request: number }
  | { kind: "advance"; to: number };

type Probe = { order: number; startedAt: number; settledAt?: number; result?: TurnstileProbeResult; hung?: boolean };
type Request = { arrivedAt?: number; probe?: Probe; answer?: TurnstileProbeResult; answeredAt?: number };
type World = { now: number; requests: Request[]; settles: Probe[]; violations: string[] };

const flush = async () => {
  for (let i = 0; i < 4; i += 1) await null;
};

async function replay(
  steps: readonly Step[],
  requestCount: number,
  makeCache: typeof createTurnstileProbeCache
): Promise<World> {
  const world: World = {
    now: 0,
    requests: Array.from({ length: requestCount }, () => ({})),
    settles: [],
    violations: []
  };
  const resolvers = new Map<number, (result: TurnstileProbeResult) => void>();
  let sequence = 0;
  let arriving: number | undefined;
  const cache = makeCache({
    now: () => world.now,
    probe: () =>
      new Promise<TurnstileProbeResult>((resolve) => {
        const request = world.requests[arriving!];
        request.probe = { order: ++sequence, startedAt: world.now };
        resolvers.set(arriving!, resolve);
      })
  });
  for (const step of steps) {
    if (step.kind === "advance") {
      world.now = step.to;
    } else if (step.kind === "hang") {
      world.requests[step.request].probe!.hung = true;
    } else if (step.kind === "arrive") {
      const request = world.requests[step.request];
      const before = snapshot(world);
      arriving = step.request;
      request.arrivedAt = world.now;
      void cache.get("secret").then((answer) => {
        request.answer = answer;
        request.answeredAt = world.now;
      });
      arriving = undefined;
      await flush();
      checkArrival(world, step.request, before);
    } else {
      const request = world.requests[step.request];
      const probe = request.probe!;
      probe.settledAt = world.now;
      probe.result = step.result;
      world.settles.push(probe);
      resolvers.get(step.request)!(step.result);
      await flush();
      if (request.answer !== step.result || request.answeredAt !== world.now) {
        world.violations.push(`OwnIO: request ${step.request} did not return its own probe's ${step.result} when it settled`);
      }
    }
  }
  return world;
}

type Snapshot = { counted: number; usable: Probe | undefined; fresh: boolean };

function snapshot(world: World): Snapshot {
  const last = world.settles.reduce<Probe | undefined>((best, p) => best && best.order > p.order ? best : p, undefined);
  const counted = world.requests.filter((request) => request.probe && request.probe.settledAt === undefined &&
    request.probe.startedAt + PROBE_BOUND_MS >= world.now).length;
  const age = last ? world.now - last.settledAt! : Infinity;
  const fresh = last !== undefined && age < holdOf(last.result!);
  const usable = last && age <= holdOf(last.result!) + PROBE_BOUND_MS ? last : undefined;
  return { counted, usable, fresh };
}

function checkArrival(world: World, index: number, before: Snapshot) {
  const request = world.requests[index];
  const probed = request.probe !== undefined;
  if (!probed) {
    if (request.answer === undefined) {
      world.violations.push(`OwnIO: request ${index} started no probe and is still waiting`);
      return;
    }
    if (before.usable && before.usable.result !== request.answer && world.settles.some(p => p.result === request.answer)) {
      world.violations.push(`Latest: request ${index} read a result older than the newest completed probe`);
    }
    // NoInventedAnswer and BoundedAge: an answer read without a probe of its
    // own is one a probe returned, settled inside that answer's bound.
    const source = world.settles.findLast((probe) => probe.result === request.answer);
    if (!source) {
      world.violations.push(`NoInventedAnswer: request ${index} read ${request.answer}, which no probe returned`);
    } else if (world.now - source.settledAt! > holdOf(source.result!) + PROBE_BOUND_MS) {
      world.violations.push(
        `BoundedAge: request ${index} read ${request.answer} settled ${world.now - source.settledAt!} ms ago`
      );
    }
  } else if (before.fresh) {
    world.violations.push(`CapStep: request ${index} probed while a fresh answer stood`);
  } else if (before.usable && before.counted >= TURNSTILE_PROBE_MAX_IN_FLIGHT) {
    world.violations.push(`CapStep: request ${index} probed with ${before.counted} probes counted and an answer to read`);
  }
}

function nextSteps(world: World, steps: readonly Step[], maxAdvances: number): Step[] {
  const out: Step[] = [];
  // All callers are identical. As in TLC, assign each new one its order
  // of arrival and still enumerate all probe completion permutations.
  const next = world.requests.findIndex(request => request.arrivedAt === undefined);
  world.requests.forEach((request, index) => {
    if (index === next) out.push({ kind: "arrive", request: index });
    const probe = request.probe;
    if (probe && probe.settledAt === undefined && !probe.hung) {
      for (const result of RESULTS) out.push({ kind: "settle", request: index, result });
      out.push({ kind: "hang", request: index });
    }
  });
  if (steps.filter((step) => step.kind === "advance").length >= maxAdvances) return out;
  const running = world.requests
    .map((request) => request.probe)
    .filter((probe): probe is Probe => probe !== undefined && probe.settledAt === undefined && !probe.hung);
  const latest = Math.min(...running.map((probe) => probe.startedAt + PROBE_BOUND_MS), Infinity);
  const instants = new Set<number>([world.now + 1]);
  for (const { probe } of world.requests) {
    if (probe && probe.settledAt === undefined) {
      instants.add(probe.startedAt + PROBE_BOUND_MS);
      instants.add(probe.startedAt + PROBE_BOUND_MS + 1);
    }
  }
  for (const probe of world.settles) {
    const hold = holdOf(probe.result!);
    for (const at of [hold - 1, hold, hold + PROBE_BOUND_MS, hold + PROBE_BOUND_MS + 1]) instants.add(probe.settledAt! + at);
  }
  for (const to of [...instants].sort((a, b) => a - b)) {
    if (to > world.now && to <= latest) out.push({ kind: "advance", to });
  }
  return out;
}

function key(world: World): string {
  const order = new Map(world.settles.map((probe, index) => [probe, index]));
  return JSON.stringify([
    world.now,
    world.requests.map((request) => [
      request.arrivedAt,
      request.answer,
      request.probe && [request.probe.order, request.probe.startedAt, request.probe.settledAt, request.probe.result, request.probe.hung, order.get(request.probe)]
    ])
  ]);
}

/**
 * Walks every schedule, depth first, replaying each prefix on a fresh cache.
 * A schedule that breaks a property is recorded and not extended, so the walk
 * names every property some schedule breaks, each with its shortest-found trace.
 */
async function walkTurnstileProbeCache(options: {
  requests: number;
  maxAdvances: number;
  makeCache?: typeof createTurnstileProbeCache;
}): Promise<{ states: number; broken: Map<string, { violation: string; trace: Step[] }> }> {
  const makeCache = options.makeCache ?? createTurnstileProbeCache;
  const seen = new Set<string>();
  const broken = new Map<string, { violation: string; trace: Step[] }>();
  const stack: Step[][] = [[]];
  while (stack.length > 0) {
    const steps = stack.pop()!;
    const world = await replay(steps, options.requests, makeCache);
    if (world.violations.length > 0) {
      for (const violation of world.violations) {
        const property = violation.slice(0, violation.indexOf(":"));
        const known = broken.get(property);
        if (!known || known.trace.length > steps.length) broken.set(property, { violation, trace: steps });
      }
      continue;
    }
    const id = key(world);
    if (seen.has(id)) continue;
    seen.add(id);
    for (const step of nextSteps(world, steps, options.maxAdvances)) stack.push([...steps, step]);
  }
  return { states: seen.size, broken };
}

const brokenNames = (broken: Map<string, unknown>) => [...broken.keys()].sort();

test("every schedule of four requests against the real cache keeps the specification's properties", async () => {
  const { states, broken } = await walkTurnstileProbeCache({ requests: 4, maxAdvances: 2 });
  assert.deepEqual(brokenNames(broken), [], JSON.stringify([...broken.values()]));
  assert.ok(states > 1_000, `the walk reached only ${states} states`);
});

// The two forms the cache had before 844eddf9, held to the same walk: each
// must be caught, or the walk proves nothing about the bugs it was written for.
function cappedBefore844eddf9(options: {
  probe: (secret: string) => Promise<TurnstileProbeResult>;
  now?: () => number;
}): { get(secret: string): Promise<TurnstileProbeResult> } {
  const now = options.now ?? Date.now;
  let settled: { expiresAt: number; result: TurnstileProbeResult; secret: string } | undefined;
  let inFlight = 0;
  return {
    async get(secret) {
      const known = settled?.secret === secret ? settled : undefined;
      if (known && known.expiresAt > now()) return known.result;
      if (inFlight >= TURNSTILE_PROBE_MAX_IN_FLIGHT) return known?.result ?? "unavailable";
      inFlight += 1;
      let result: TurnstileProbeResult;
      try {
        result = await options.probe(secret);
      } catch {
        result = "unavailable";
      } finally {
        inFlight -= 1;
      }
      settled = { expiresAt: now() + holdOf(result), result, secret };
      return result;
    }
  };
}

test("the walk catches the capped cache 844eddf9 replaced", async () => {
  // A cold isolate's third caller read an "unavailable" no probe returned,
  // and a caller the cap turned away read an answer however old.
  // A late unavailable result could also replace a newer success and cause
  // a new probe while that success should have remained fresh.
  const { broken } = await walkTurnstileProbeCache({ requests: 4, maxAdvances: 2, makeCache: cappedBefore844eddf9 });
  assert.deepEqual(brokenNames(broken), ["BoundedAge", "CapStep", "Latest", "NoInventedAnswer"]);
});

function pendingBefore974626e0(options: {
  probe: (secret: string) => Promise<TurnstileProbeResult>;
  now?: () => number;
}): { get(secret: string): Promise<TurnstileProbeResult> } {
  const now = options.now ?? Date.now;
  let cached: { expiresAt: number; result: Promise<TurnstileProbeResult>; secret: string } | undefined;
  return {
    get(secret) {
      if (cached && cached.secret === secret && cached.expiresAt > now()) return cached.result;
      const result = options.probe(secret);
      cached = { expiresAt: now() + TURNSTILE_PROBE_SETTLED_TTL_MS, result, secret };
      return result;
    }
  };
}

test("the walk catches the pending-promise cache 974626e0 replaced", async () => {
  // A second request awaited the first request's probe, and an "unavailable"
  // stood for the whole minute.
  const { broken } = await walkTurnstileProbeCache({ requests: 4, maxAdvances: 2, makeCache: pendingBefore974626e0 });
  // It also measured its minute from the probe's start, so it probed again
  // while an answer that settled later still stood.
  assert.deepEqual(brokenNames(broken), ["BoundedAge", "CapStep", "OwnIO"]);
});

// A seeded fault of the current code: the cap removed, so every caller past
// the hold probes. Only the cost bound can catch it.
function uncapped(options: {
  probe: (secret: string) => Promise<TurnstileProbeResult>;
  now?: () => number;
}): { get(secret: string): Promise<TurnstileProbeResult> } {
  const now = options.now ?? Date.now;
  let sequence = 0;
  let settled: { ticket: number; settledAt: number; result: TurnstileProbeResult } | undefined;
  return {
    async get() {
      if (settled && now() - settled.settledAt < holdOf(settled.result)) return settled.result;
      const ticket = ++sequence;
      let result: TurnstileProbeResult;
      try {
        result = await options.probe("secret");
      } catch {
        result = "unavailable";
      }
      if (!settled || ticket > settled.ticket) settled = { ticket, settledAt: now(), result };
      return result;
    }
  };
}

test("the walk catches the cache with its cap removed", async () => {
  const { broken } = await walkTurnstileProbeCache({ requests: 4, maxAdvances: 2, makeCache: uncapped });
  assert.deepEqual(brokenNames(broken), ["CapStep"]);
});

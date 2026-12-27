/** Pure, offline comparison. See visit-order-plan.md for assumptions. */
import { seededRandom } from "../../lib/seeded-property";
import { decide, design } from "./comparison-design";

type Experiment = Parameters<typeof decide>[0];
type Profile = Experiment["primary"][number];
const modes = ["default", "gpc", "dnt", "refusal", "combined", "telemetry"] as const;
const candidates = ["gpc", "refusal", "combined", "telemetry"] as const;
const slots = [0, 1, 2, 3, 4, 5];
const layouts = ["fixed", "mirrored", "independent"] as const;
const square = (x: number) => x * x;
const round = (x: number) => +x.toFixed(9);

function permutations(xs: number[]): number[][] {
  return xs.length ? xs.flatMap(x => permutations(xs.filter(y => x !== y)).map(v => [x, ...v])) : [[]];
}
const orders = permutations(slots);
const sets = Array.from({ length: 15 }, (_, i) => candidates.flatMap((mode, j) =>
  ((i + 1) & (1 << j)) ? [modes.indexOf(mode)] : []));

// Entries are per-position probabilities for one page. Conditional on the
// phase, the two pages and all visits are independent for this calculation.
// Use complement products for fixed/mirrored orders. For independent rounds
// each intersection factors into two permutation averages.
export function exact(a: number[], b: number[], end: number[]) {
  const both = (p: number[], q: number[]) => square(p[0] * q[0]) * (1 -
    candidates.reduce((product, c) => {
      const i = modes.indexOf(c);
      return product * (1 - square((1 - p[i]) * (1 - q[i])));
    }, 1));
  const forward = orders.map(order => order.map(pos => a[pos]));
  const backward = orders.map(order => order.map(pos => b[5 - pos]));
  const mean = (list: number[]) => list.reduce((x, y) => x + y, 0) / list.length;
  const independent = sets.reduce((total, required) => {
    const chance = (all: number[][]) => mean(all.map(p => required.reduce(
      (product, i) => product * square(1 - p[i]), square(p[0]))));
    return total + (required.length % 2 ? 1 : -1) * chance(forward) * chance(backward);
  }, 0);
  const retest = (square(end[0] * (1 - end[1])) + square(end[1] * (1 - end[0]))) / 2;
  const mirrored = mean(forward.map((p, i) => both(p, backward[i])));
  return [both(a, [...b].reverse()), mirrored, independent].map((raw, i) =>
    ({ order: layouts[i], raw, confirmed: raw * retest }));
}

function scenario(name: string, phases: ReturnType<typeof exact>[]) {
  return { name, phases: phases.length, rates: layouts.map((order, i) => {
    const values = phases.map(group => group[i]);
    const stats = (k: "raw" | "confirmed") => {
      const rates = values.map(v => v[k]);
      return { mean: round(rates.reduce((x, y) => x + y, 0) / rates.length), worst: round(Math.max(...rates)) };
    };
    return { order, raw: stats("raw"), confirmed: stats("confirmed") };
  }) };
}

function analytical() {
  const reset = (name: string, p: number[]) => scenario(name, [exact(p, p, p.slice(0,2))]);
  return [
    reset("constant", slots.map(() => .5)),
    reset("drift-reset", slots.map(i => .97 - .15 * i)),
    reset("burst-reset", slots.map(i => i % 5 === 0 ? .95 : .18)),
    ...Array.from({ length: 11 }, (_, k) => {
      const period = k + 2;
      return scenario("cycle-" + period, Array.from({ length: period }, (_, phase) => {
        const p = Array.from({ length: 14 }, (_, i) => (i + phase) % period === 0 ? .95 : .18);
        return exact(p.slice(0,6), p.slice(6,12), p.slice(12));
      }));
    })
  ];
}

const families = ["active", "silent", "cycle-ms", "drift-ms", "incomplete", "deadline", "gpc", "refusal"] as const;
type Family = typeof families[number];
const seed = 0x1750b24f;
const truth = (kind: Family, mode: Profile["mode"]) =>
  kind === "gpc" && (mode === "gpc" || mode === "combined") ||
  kind === "refusal" && (mode === "refusal" || mode === "combined");

function paired(family: Family, cases: number, index: number) {
  const random = seededRandom(seed + index);
  const counts = layouts.map(order => ({
    order, complete: 0, attempts: 0, rejected: 0, raw: 0, correct: 0, wrong: 0, visits: 0, ms: 0
  }));
  for (let n = 0; n < cases; n++) {
    const phase = random.int(90000);
    const delay = family === "deadline" ? 13500 + random.int(7000) : 9300;
    const flip = random.chance(.5);
    const initial = random.pick(orders);
    const separate = random.pick(orders);
    const first = random.chance(.5);
    const draws = Array.from({ length: 14 }, () => ({
      lag: random.int(1400), pages: [random.next(), random.next()], drop: random.next(), refusal: random.next()
    }));
    for (const result of counts) {
      const one = result.order === "fixed" ? slots : initial;
      const two = result.order === "independent" ? separate : [...one].reverse();
      let elapsed = 3 * delay, used = 3;
      const primary: Profile[] = [];
      function profile(mode: Profile["mode"], position: number, start: number): Profile {
        const draw = draws[position];
        const choice = mode === "refusal" || mode === "combined" || mode === "telemetry";
        const visits = choice ? 4 : 2;
        const ms = delay * visits + (choice ? 6000 : 0) + draw.lag;
        const reversed = position < 6 ? flip : !flip;
        function activity(page: number) {
          if (truth(family, mode) || family === "silent") return false;
          const t = start + (choice ? 2 * delay + 6000 : 0) + (reversed ? 1 - page : page) * delay;
          const rate = family === "drift-ms" ? Math.max(.05, .95 - t / design.deadlineMs) :
            family === "cycle-ms" || family === "incomplete" || family === "deadline"
              ? (t + phase) % 90000 < 25000 ? .95 : .18 : 1;
          return draw.pages[page] < rate;
        }
        const a = activity(0), b = activity(1);
        return { mode, visits, ms, active: a && b, quiet: !a && !b,
          known: family !== "incomplete" || (draw.drop >= .05 && (!choice || draw.refusal >= .15)) };
      }
      for (const [i, slot] of [...one, ...two].entries()) {
        const p = profile(modes[slot], i, elapsed);
        if (elapsed + p.ms <= design.deadlineMs) { elapsed += p.ms; used += p.visits; }
        else { elapsed = design.deadlineMs; p.known = false; }
        primary.push(p);
      }
      const input: Experiment = { primary, used, elapsed, baseline: profile("default", 12, elapsed), confirmations: new Map() };
      // The original routine picks solely on primary visits. Only that
      // candidate is timed and retried. Never shop for a second candidate.
      const choice = decide(input, "select-confirm").picked;
      if (choice) {
        const a = profile(first ? "default" : choice, 12, elapsed);
        const b = profile(first ? choice : "default", 13, elapsed + a.ms);
        input.baseline = first ? a : b;
        input.confirmations.set(choice, first ? b : a);
      }
      const r = decide(input, "select-confirm");
      if (r.visits > design.ceiling || r.ms > design.deadlineMs) throw Error("Budget exceeded");
      if (r.completeDescription) result.complete++;
      if (r.picked) result.raw++;
      if (r.fits) result.attempts++;
      if (r.picked && !r.fits) result.rejected++;
      if (r.guidance) result[truth(family, r.guidance) ? "correct" : "wrong"]++;
      result.visits += r.visits;
      result.ms += r.ms;
    }
  }
  return { family, cases, counts };
}

export function compareOrders(cases = 32768) {
  return {
    schema: "sbl-visit-order/1", seed, orders: orders.length, fieldAccuracy: null,
    exact: analytical(), simulated: families.map((name, i) => paired(name, cases, i))
  };
}

if (require.main === module) process.stdout.write(JSON.stringify(compareOrders(), null, 2) + "\n");

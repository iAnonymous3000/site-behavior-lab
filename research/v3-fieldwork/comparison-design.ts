/**
 * Offline design exercise only. The generated profiles are hypothetical.
 * There is no browser, live schedule change, field label or serving path.
 * One case belongs to one generated site, with a common primary record
 * across all three decisions. A confirmation can only veto a selection.
 */
import { seededRandom, type SeededRandom } from "../../lib/seeded-property";

export const design = {
  version: "sbl-comparison-simulation/1", seed: 0x49fb3014, perFamily: 32768,
  deadlineMs: 720000, ceiling: 52, alpha: .05, maxError: .02, minimumGain: .05,
  limit: "Synthetic cases only. Times and visits are simulated. No actual bill or field accuracy estimate."
};
const families = [
  "always", "silent", "random", "shared-session", "uneven-load", "time-drift", "bursts",
  "gpc", "refusal", "page-specific", "reversal", "on-reopening", "declined", "deadline", "missing"
] as const;
export type Family = typeof families[number];
const methods = ["describe", "fixed-gpc", "select-confirm"] as const;
const modes = ["default", "gpc", "dnt", "refusal", "combined", "telemetry"] as const;
type Mode = typeof modes[number];
const candidates = ["gpc", "refusal", "combined", "telemetry"] as const;
type Candidate = typeof candidates[number];
type Profile = { mode: Mode; active: boolean; quiet: boolean; known: boolean; visits: number; ms: number };
const action = (mode: Mode) => mode === "refusal" || mode === "combined" || mode === "telemetry";

function effective(family: Family, mode: Mode) {
  if (family === "gpc" || family === "deadline" || family === "missing") return mode === "gpc" || mode === "combined";
  if (family === "refusal" || family === "declined") return mode === "refusal" || mode === "combined";
  return false;
}

function generated(family: Family, random: SeededRandom) {
  const offset = random.chance(.5);
  const session = random.next();
  const delay = family === "deadline" ? 13500 + random.int(7000) : 9300;
  let used = 3, elapsed = 3 * delay; // discovery pages
  function profile(mode: Mode, round: number, position: number, reversed: boolean): Profile {
    const choice = action(mode);
    const visits = choice ? 4 : 2; // choice and reopening precede the two content pages
    const ms = visits * delay + (choice ? 6000 : 0) + random.int(1400);
    const shared = random.next();
    const dropped = family === "missing" && random.chance(.14);
    const refused = family === "declined" && choice && random.chance(.35);
    const load = (page: number, first: boolean) => {
      if (effective(family, mode)) return false;
      switch (family) {
        case "silent": return false;
        case "random": return random.chance(.5);
        case "shared-session": return shared < session;
        case "uneven-load": return random.chance(first ? .85 : .25);
        case "time-drift": return random.chance(.97 - .15 * position);
        case "bursts": return random.chance(position % 5 === 0 ? .95 : .18);
        case "page-specific": return mode !== "gpc" || page !== 0;
        case "reversal": return mode !== "gpc" || round === 3;
        case "on-reopening": return !choice;
        default: return true;
      }
    };
    const entry = load(0, !reversed), other = load(1, reversed);
    const afterChoice = choice && (family === "on-reopening" || family === "always");
    return { mode, active: entry && other, quiet: !entry && !other && !afterChoice,
      known: !dropped && !refused, visits, ms };
  }
  const primary: Profile[] = [];
  for (const round of [1, 2]) {
    const ordered = round === 1 ? modes : [...modes].reverse();
    for (const [i, mode] of ordered.entries()) {
      const p = profile(mode, round, i, round === 1 ? offset : !offset);
      if (elapsed + p.ms <= design.deadlineMs) {
        used += p.visits;
        elapsed += p.ms;
      } else {
        elapsed = design.deadlineMs;
        p.known = false;
      }
      primary.push(p);
    }
  }
  // Fresh profiles, fresh page order, reversed ordering of arms on half
  // of the pairs. Keep the site's latent conditions across rounds.
  const reversed = random.chance(.5);
  const first = random.chance(.5);
  const baseline = profile("default", 3, first ? 0 : 1, reversed);
  const confirmations = new Map(candidates.map(c => [c, profile(c, 3, first ? 1 : 0, reversed)]));
  return { primary, used, elapsed, baseline, confirmations };
}

export function decide(caseFile: ReturnType<typeof generated>, method: typeof methods[number]) {
  const { primary, baseline, confirmations } = caseFile;
  const all = (mode: Mode, flag: "active" | "quiet") => {
    const group = primary.filter(p => p.mode === mode);
    return group.length === 2 && group.every(p => p.known && p[flag]);
  };
  const known = primary.every(p => p.known);
  let visits = caseFile.used, ms = caseFile.elapsed;
  const ok = (m: Candidate) => all("default", "active") && all(m, "quiet");
  const fixed = method === "fixed-gpc";
  const picked = fixed ? "gpc" : method === "describe" ? undefined : candidates.find(ok);
  const extra = picked && confirmations.get(picked);
  const fits = !!extra && visits + baseline.visits + extra.visits <= design.ceiling &&
    ms + baseline.ms + extra.ms <= design.deadlineMs;
  let guidance: Candidate | null = null;
  if (extra && fits && picked) {
    visits += baseline.visits + extra.visits;
    ms += baseline.ms + extra.ms;
    if (known && ok(picked) && baseline.known && baseline.active && extra.known && extra.quiet) guidance = picked;
  }
  return { guidance, visits, ms, completeDescription: known, picked: picked ?? null, fits };
}

const rate = (n: number, d: number) => d ? +(n / d).toFixed(6) : null;
// Bonferroni over two one-sided error bounds and one gain bound per
// family and procedure. Only the independent generated site is a unit.
function bound(success: number, n: number, upper: boolean) {
  if (!n) return null;
  const radius = Math.sqrt(Math.log(families.length * methods.length * 3 / design.alpha) / (2 * n));
  const v = success / n + (upper ? radius : -radius);
  return upper ? Math.min(1, Math.ceil(v * 1e6) / 1e6) : Math.max(0, Math.floor(v * 1e6) / 1e6);
}

export function compareDesigns(n = design.perFamily) {
  const random = seededRandom(design.seed);
  const results = families.map(family => {
    const positive = candidates.some(mode => effective(family, mode));
    const arms = methods.map(method => ({ method, visits: 0, ms: 0, advice: 0, wrong: 0, correct: 0,
      incomplete: 0, noBudget: 0, vetoed: 0, gained: 0, lost: 0 }));
    for (let i = 0; i < n; i++) {
      const file = generated(family, random);
      for (const arm of arms) {
        const { visits, ms, guidance, completeDescription, fits, picked } = decide(file, arm.method);
        if (visits > design.ceiling || ms > design.deadlineMs) throw Error("Exceeded the synthetic budget");
        arm.visits += visits;
        arm.ms += ms;
        if (!completeDescription) arm.incomplete++;
        if (picked && !fits) arm.noBudget++;
        if (picked && fits && !guidance) arm.vetoed++;
        if (guidance) {
          arm.advice++;
          if (effective(family, guidance)) { arm.correct++; arm.gained++; }
          else { arm.wrong++; arm.lost++; }
        }
      }
    }
    return { family, positive, cases: n, arms: arms.map(arm => {
      const supported = n - arm.incomplete + arm.correct;
      return { ...arm, abstained: n - arm.advice, missed: positive ? n - arm.correct : 0,
        supported, visitsPerSupported: rate(arm.visits, supported), msPerSupported: rate(arm.ms, supported),
        error: rate(arm.wrong, n), conditionalError: rate(arm.wrong, arm.advice),
        errorUpper: bound(arm.wrong, n, true), conditionalUpper: bound(arm.wrong, arm.advice, true),
        gainLower: positive ? bound(arm.gained, n, false) : null };
    }) };
  });
  return { design: { ...design, perFamily: n }, results, fieldAccuracy: null };
}

if (require.main === module) process.stdout.write(JSON.stringify(compareDesigns(), null, 2) + "\n");

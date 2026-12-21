import { check, number, object, optional, text } from "../journey/shape";
import { checkedPath } from "./discovery";
import { digest, seal } from "./evidence";
import { readLocation } from "./location";
import { ONLINE_VERSION, readOrigin, type Intent } from "./protocol";
import { readVisit, stopReason, type Case, type Progress } from "./record";

const checksum = text(/^[a-f0-9]{64}$/);
const elapsed = number(0, 900_000);
const capture = object({
  origin: readOrigin, startedAt: text(/^[0-9TZ.:-]{24}$/), chromium: text(/^\d{1,4}(?:\.\d{1,6}){3}$/),
  elapsed, related: optional(checkedPath), path: optional(checkedPath), visit: readVisit
});
export type Capture = ReturnType<typeof capture>;
const record = object({ capture, chain: checksum });
const ending = { stop: stopReason, elapsed, related: optional(checkedPath), sha256: checksum };
const final = object({ end: object(ending) });
const finalLocated = object({ end: object({ ...ending, location: readLocation }) });

/** Each claim-bearing record commits to the request, all earlier records
 * and the announced step. The final checksum is over the whole portable
 * evidence object, independent of transport chunking or heartbeat timing. */
export function makeCapture(file: Case, step: Progress) {
  const { origin, startedAt, chromium, elapsed, related } = file;
  const discovery = step.phase === "discovery" ? file.discovery.at(-1) : null;
  const visit = discovery?.visit ?? file.profiles.at(-1)?.visits.at(-1);
  check(visit);
  return { origin, startedAt, chromium, elapsed, related, path: discovery?.path ?? null, visit };
}

export function extendChain(previous: string, step: Progress, capture: Capture) {
  return digest({ previous, step, capture });
}

/** Each complete visit contributes just once to the wire. On interruption
 * only the verified prefix can be shown. It receives a different digest
 * and a distinct stop reason even if the very last frame was the only loss. */
export class ReceiptReader {
  private chain: string;
  private evidence: Case | null = null;
  private completed = 0;
  constructor(private readonly intent: Intent) { this.chain = digest(intent); }

  add(input: unknown, step: Progress) {
    const { capture: c, chain } = record(input);
    check(step.number === this.completed + 1 && extendChain(this.chain, step, c) === chain);
    check(c.visit.document === step.document && c.visit.observed.role === step.role);
    if (!this.evidence) {
      check(step.phase === "discovery" && step.document === "entry");
      this.evidence = {
        intent: this.intent, origin: c.origin, startedAt: c.startedAt, chromium: c.chromium,
        elapsed: 0, related: null, discovery: [], profiles: [], stop: "interrupted"
      };
    }
    const file = this.evidence;
    check(file.origin === c.origin && file.startedAt === c.startedAt && file.chromium === c.chromium && c.elapsed >= file.elapsed);
    if (step.phase === "discovery") {
      check(c.path && !file.profiles.length && step.round === 1 && step.variant === "default" && c.related === null);
      file.discovery.push({ path: c.path, visit: c.visit });
    } else {
      check(c.path === null && (!file.profiles.length || file.related === c.related));
      file.related = c.related;
      const last = file.profiles.at(-1);
      if (last && last.round === step.round && last.variant === step.variant) last.visits.push(c.visit);
      else file.profiles.push({ variant: step.variant, round: step.round, visits: [c.visit] });
    }
    file.elapsed = c.elapsed;
    this.chain = chain;
    this.completed++;
  }

  finish(input: unknown) {
    const { end } = this.intent.version === ONLINE_VERSION ? finalLocated(input) : final(input);
    const file = this.evidence;
    check(file && file.elapsed <= end.elapsed && (!file.profiles.length || file.related === end.related));
    check(end.stop !== "interrupted");
    const { sha256, ...rest } = end;
    const verified = seal({ ...file, ...rest });
    check(verified.sha256 === sha256);
    return verified;
  }

  partial() {
    return this.evidence ? seal(this.evidence) : null;
  }
}

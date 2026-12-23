// The narrow seam between the viewer and wherever cases live. Today an in-process service
// over the log's stores answers it. A Durable Object can later sit behind the same three
// calls, since each takes plain data and gives plain data back.
//
// Each call takes the Access assertion the gate verified, as the raw token, and verifies it
// again here with the same verifier and the same policy. An actor cannot be handed across:
// actor.ts derives one by membership of a set in one isolate, and a Durable Object is another
// isolate. So the actor is derived here, from this verification, and never leaves. Nor does a
// folded case: what goes back is a structured copy of its data, so the registration case-store.ts
// keeps on the object it folded stays on this side, and nothing a caller holds can be sent back
// to runCommand.
//
// Writes are claims and nothing else: a fact, an assertion, an interpretation, a supersede, a
// retraction and a reaffirm. Every other event the log can hold is refused here by type, before a
// case is opened, so a later caller of this seam cannot drive the machine through it. There is
// no approve, publish or export call.
//
// A write names the head its writer viewed. A case whose head has moved since is refused as a
// conflict, with the current case handed back, and nothing is written: so a reaffirm can bind
// only fact versions its writer saw. The log's own compare-and-swap still stands behind that,
// for a write that lands between this open and the append.

import { verifyAccessToken, type AccessKeySet, type AccessPolicy } from "./access-token";
import { ownerActorFrom, runnerActorFrom, type Actor, type OwnerActor } from "./actor";
import type { EvidenceSeen, LogEvent, LogStores } from "./case-log";
import { MAX_RUNNER_ROWS_PER_ATTEMPT, RUNNER_EVENT_TYPES, tokenRefusalFor, type TokenHolder } from "./case-runner";
import { openCase, runCommand, type CaseState, type CommandRefusal, type OpenCase, type OpenCaseResult } from "./case-store";

/** The only events this seam writes. A test holds that every other type the log knows is refused. */
export const CLAIM_EVENT_TYPES: readonly string[] = ["fact-recorded", "fact-superseded", "fact-retracted", "assertion-recorded", "assertion-retracted", "interpretation-recorded", "interpretation-reaffirmed"];

/**
 * The owner's commands a hosted case takes beside claims: what plans a case, freezes its plan,
 * records an exception or the baseline rule, starts the next attempt, cancels, ends an attempt or
 * the case by deadline, reconciles, and answers for an attempt's cleanup. Each is the owner's
 * in the machine. A runner's events, a control, a changed configuration, a row and everything
 * about a purge are not here, so this seam cannot write them. A test holds the two lists apart
 * and holds that every other type is refused by each.
 */
export const OWNER_COMMAND_EVENT_TYPES: readonly string[] = ["case-planned", "plan-frozen", "exception-recorded", "baseline-rule-recorded", "attempt-started", "case-cancelled", "attempt-deadline", "case-deadline", "reconcile", "cleanup-confirmed", "cleanup-unconfirmed", "environment-destroyed"];

/** How many bytes of an evidence object one page shows. */
export const EVIDENCE_PAGE_BYTES = 32 * 1024;

/** A case as plain data: what the log folded to, at the head it was folded at. */
export type CaseView = Readonly<{ caseId: string; head: string; seq: number; state: CaseState | null }>;

export type AccessAnswer = Readonly<{ ok: false; refusal: "access-refused" | "unavailable" }>;
export type CaseRefusal = Readonly<{ ok: false; refusal: Extract<OpenCaseResult, { ok: false }>["refusal"]; at: string | null }>;

export type OpenAnswer = Readonly<{ ok: true; case: CaseView }> | AccessAnswer | CaseRefusal;

export type ClaimAnswer =
  | Readonly<{ ok: true; case: CaseView }>
  | AccessAnswer
  | CaseRefusal
  | Readonly<{ ok: false; refusal: "not-a-claim" }>
  | Readonly<{ ok: false; refusal: "conflict"; case: CaseView }>
  | Readonly<{ ok: false; refusal: Exclude<CommandRefusal, "conflict">; at: string | null; case: CaseView }>;

/**
 * One page of an evidence object, as text decoded from its bytes. Offsets are bytes. A page ends
 * before a character its last bytes would cut, when it can, so only a page that starts inside a
 * character, or one at the end of bytes that are cut short, holds part of one: those bytes are
 * handed back on their own, for a reader to show as bytes, and the text holds whole characters.
 */
export type EvidencePage = Readonly<{
  digest: string;
  offset: number;
  end: number;
  total: number;
  /** Where the page before this one starts, or null for the first page. From an offset no page starts at, the page that holds it. */
  previous: number | null;
  /** Continuation bytes at the start, up to three. */
  leadingBytes: readonly number[];
  /** Whether the page before ends with the lead of a character these leading bytes complete. False for the first page, or for stray bytes that finish nothing. */
  leadingEndsCharacter: boolean;
  text: string;
  /** Bytes at the end that begin a character the page does not hold. */
  trailingBytes: readonly number[];
  /** Whether the whole object is UTF-8. False means each bad sequence in the text shows as a replacement character. */
  validUtf8: boolean;
}>;

export type EvidenceAnswer =
  | Readonly<{ ok: true; page: EvidencePage }>
  | AccessAnswer
  | CaseRefusal
  | Readonly<{ ok: false; refusal: "not-named-by-this-case" | "offset-past-end" }>;

/** What a command answers: a claim's answers, with its own name for an event that is no command. */
export type CommandAnswer = Exclude<ClaimAnswer, Readonly<{ ok: false; refusal: "not-a-claim" }>> | Readonly<{ ok: false; refusal: "not-a-command" }>;

/** The seam for the owner's commands. It is apart from the case service, so what serves claims alone cannot drive the machine. */
export type CaseCommands = Readonly<{
  command(assertion: string, caseId: string, viewedHead: string, event: LogEvent): Promise<CommandAnswer>;
}>;

/**
 * What a runner's write answers. The token it presented, any token, and why a token was refused are
 * in none of them: a forged token, another case's, and one ended by a stop, a destroy record, a second
 * request or the owner's close all read as token-refused.
 */
export type RunnerAnswer =
  | Readonly<{ ok: true; case: CaseView }>
  | CaseRefusal
  | Readonly<{ ok: false; refusal: "token-refused" | "not-a-runner-event" | "not-this-attempt" | "attempt-ended" | "row-bound" }>
  | Readonly<{ ok: false; refusal: "conflict"; case: CaseView }>
  | Readonly<{ ok: false; refusal: Exclude<CommandRefusal, "conflict">; at: string | null; case: CaseView }>;

/** The seam for a runner's events, apart from the owner's: it takes a token where they take an assertion. */
export type CaseRunner = Readonly<{
  write(token: string, caseId: string, viewedHead: string, event: LogEvent): Promise<RunnerAnswer>;
}>;

export type CaseService = Readonly<{
  open(assertion: string, caseId: string): Promise<OpenAnswer>;
  evidence(assertion: string, caseId: string, digest: string, offset: number): Promise<EvidenceAnswer>;
  claim(assertion: string, caseId: string, viewedHead: string, event: LogEvent): Promise<ClaimAnswer>;
}>;

/** What verifying an assertion needs: the policy, the team's keys and a clock. */
export type AccessWorld = Readonly<{
  policy: AccessPolicy;
  keySetFor: (issuer: string) => Pick<AccessKeySet, "keyFor">;
  now: () => number;
}>;

export type CaseServiceWorld = AccessWorld &
  Readonly<{
    /** The stores holding this case's log, or null when none does, which reads as a log never created. */
    storesFor: (caseId: string) => LogStores | null;
  }>;

/**
 * The owner's actor from this assertion, verified here, or why there is none. Every call that
 * reaches a case derives its actor through this one function, in the isolate that will use it:
 * the three calls below, and the host's own calls in case-host.ts.
 */
export async function ownerFromAssertion(world: AccessWorld, assertion: unknown): Promise<OwnerActor | AccessAnswer> {
  const decision = await verifyAccessToken(typeof assertion === "string" ? assertion : null, world.policy, world.keySetFor(world.policy.issuer), world.now);
  if (!decision.ok) return { ok: false, refusal: decision.refusal === "keys-unavailable" ? "unavailable" : "access-refused" };
  // A service token's identity gives no actor, so it reaches no case.
  return ownerActorFrom(decision.identity) ?? { ok: false, refusal: "access-refused" };
}

const NO_LOG: CaseRefusal = Object.freeze({ ok: false, refusal: "head-missing", at: null });

/** A plain copy, so nothing this side registered goes with it. */
function viewOf(opened: OpenCase): CaseView {
  return structuredClone({ caseId: opened.caseId, head: opened.head, seq: opened.seq, state: opened.state });
}

/** Every object the log names: what rows name, what the case keeps, and what a control named. */
function digestsOfCase(state: CaseState | null): ReadonlySet<string> {
  if (state === null) return new Set();
  return new Set([...state.record.rows.flatMap(({ digest }) => (digest === null ? [] : [digest])), ...state.keptObjects, ...state.controlObjects]);
}

function isContinuationByte(byte: number | undefined): boolean {
  return byte !== undefined && (byte & 0xc0) === 0x80;
}

/** How many bytes the character a lead byte begins takes, or 1 for a byte that begins none. */
function sequenceLength(byte: number): number {
  if (byte >= 0xf0 && byte <= 0xf4) return 4;
  if (byte >= 0xe0) return byte <= 0xef ? 3 : 1;
  return byte >= 0xc2 ? 2 : 1;
}

/**
 * Where the page starting here ends: a full page, backed off a character it would cut, at most the
 * three bytes a UTF-8 sequence can trail by. A page is far longer than three bytes, so a page always
 * ends past where it starts.
 */
function pageEnd(bytes: Uint8Array, start: number): number {
  let end = Math.min(bytes.length, start + EVIDENCE_PAGE_BYTES);
  for (let back = 0; back < 3 && end < bytes.length && isContinuationByte(bytes[end]); back += 1) end -= 1;
  return end;
}

/** Whether these bytes are UTF-8, read a slice at a time so no string of the whole object is ever built. */
function isUtf8(bytes: Uint8Array): boolean {
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  try {
    for (let at = 0; at < bytes.length; at += EVIDENCE_PAGE_BYTES) decoder.decode(bytes.subarray(at, at + EVIDENCE_PAGE_BYTES), { stream: true });
    decoder.decode();
    return true;
  } catch {
    return false;
  }
}

/** Whether the bytes before `offset` begin a character that exactly `lead` continuation bytes from `offset` finish. */
function endsCharacter(bytes: Uint8Array, offset: number, lead: number): boolean {
  if (lead === 0) return false;
  for (let back = 1; back <= 3 && offset - back >= 0; back += 1) {
    const byte = bytes[offset - back];
    if (isContinuationByte(byte)) continue;
    return sequenceLength(byte) === back + lead;
  }
  return false;
}

function pageOf(digest: string, bytes: Uint8Array, offset: number): EvidencePage {
  const total = bytes.length;
  const end = pageEnd(bytes, offset);
  // Pages run from the start, each from the end of the one before, so the one before this is found the same way.
  let previous: number | null = null;
  for (let at = 0; at < offset; at = pageEnd(bytes, at)) previous = at;
  let lead = 0;
  while (lead < 3 && offset + lead < end && isContinuationByte(bytes[offset + lead])) lead += 1;
  // A character begun in the page's last bytes and not finished there.
  let trail = 0;
  for (let back = 1; back <= 3 && end - back >= offset + lead; back += 1) {
    const byte = bytes[end - back];
    if (isContinuationByte(byte)) continue;
    if (sequenceLength(byte) > back) trail = back;
    break;
  }
  const text = new TextDecoder("utf-8", { fatal: false, ignoreBOM: true }).decode(bytes.subarray(offset + lead, end - trail));
  return {
    digest,
    offset,
    end,
    total,
    previous,
    leadingBytes: [...bytes.subarray(offset, offset + lead)],
    leadingEndsCharacter: endsCharacter(bytes, offset, lead),
    text,
    trailingBytes: [...bytes.subarray(end - trail, end)],
    validUtf8: isUtf8(bytes)
  };
}

function isEventOf(types: readonly string[], event: unknown): event is LogEvent {
  return typeof event === "object" && event !== null && types.includes((event as { type?: unknown }).type as string);
}

function isClaimEvent(event: unknown): event is LogEvent {
  return isEventOf(CLAIM_EVENT_TYPES, event);
}

type Opened = Readonly<{ ok: true; stores: LogStores; case: OpenCase }> | CaseRefusal;

async function openedIn(world: CaseServiceWorld, caseId: string, seen: EvidenceSeen | null = null): Promise<Opened> {
  const stores = world.storesFor(caseId);
  if (stores === null) return NO_LOG;
  const result = await openCase(stores, caseId, seen);
  return result.ok ? { ok: true, stores, case: result.case } : { ok: false, refusal: result.refusal, at: result.at };
}

type Written = Exclude<ClaimAnswer, AccessAnswer | Readonly<{ ok: false; refusal: "not-a-claim" }>>;

/**
 * One event written against the head its writer viewed, by an actor already derived here. A claim
 * and a command are both written this way, and neither any other.
 */
async function writeViewed(world: CaseServiceWorld, actor: Actor, caseId: string, viewedHead: string, event: LogEvent): Promise<Written> {
  const result = await openedIn(world, caseId);
  return result.ok ? writeOpened(world, actor, result, viewedHead, event) : result;
}

/** The same write, on a case this call has just opened, so a caller that checked the case first does not open it twice. */
async function writeOpened(world: CaseServiceWorld, actor: Actor, result: Extract<Opened, { ok: true }>, viewedHead: string, event: LogEvent): Promise<Written> {
  const { caseId } = result.case;
  // The head the writer viewed must still be the head. Otherwise what they read is not
  // what they would be writing against, and nothing is written.
  if (result.case.head !== viewedHead) return { ok: false, refusal: "conflict", case: viewOf(result.case) };
  const written = await runCommand(result.stores, result.case, { actor, event, now: world.now });
  if (written.ok) return { ok: true, case: viewOf(written.case) };
  if (written.refusal === "conflict") {
    const current = await openedIn(world, caseId);
    return current.ok ? { ok: false, refusal: "conflict", case: viewOf(current.case) } : current;
  }
  return { ok: false, refusal: written.refusal, at: written.at, case: viewOf(result.case) };
}

/**
 * The owner's commands over the log's stores, each verified and written as a claim is: the
 * assertion again, here, and the head the owner viewed. Only the types listed above pass.
 */
export function caseCommandsOver(world: CaseServiceWorld): CaseCommands {
  return {
    async command(assertion, caseId, viewedHead, event) {
      const owner = await ownerFromAssertion(world, assertion);
      if ("ok" in owner) return owner;
      if (!isEventOf(OWNER_COMMAND_EVENT_TYPES, event)) return { ok: false, refusal: "not-a-command" };
      return writeViewed(world, owner, caseId, viewedHead, event);
    }
  };
}

export type CaseRunnerWorld = AccessWorld &
  Readonly<{
    /** The hosted head checks revocation again in the transaction that publishes the command. */
    storesFor: (caseId: string, holder: TokenHolder) => LogStores | null;
    /** Whom a token speaks for, from the object's own table, or null for a token it does not hold. */
    holderOf: (token: unknown) => Promise<TokenHolder | null>;
  }>;

const TOKEN_REFUSED = Object.freeze({ ok: false, refusal: "token-refused" } as const);

/** The slot an event of the runner's list speaks for. A row names it inside the row. */
function slotOfRunnerEvent(event: LogEvent): unknown {
  const data = (event as { data?: unknown }).data;
  if (typeof data !== "object" || data === null) return undefined;
  if (event.type === "evidence-recorded") {
    const row = (data as { row?: unknown }).row;
    return typeof row === "object" && row !== null ? (row as { slot?: unknown }).slot : undefined;
  }
  return (data as { slot?: unknown }).slot;
}

/**
 * A runner's events over the log's stores. The token is the only thing a runner presents. Whom it
 * speaks for comes from the object's own table, and the runner's actor is derived here from that
 * attempt's id, so it never crosses into or out of the object. The token's attempt is held against
 * the case's own plan, the event's slot against the token's, and each event is written against the
 * head the runner viewed, through runCommand as the owner's are.
 *
 * Refused here, beside what the machine refuses: an event of the owner's or anyone's but the
 * runner's, another slot's event, whatever tokenRefusalFor in case-runner.ts refuses (so a late row
 * is refused here though the machine would keep it, ruling D-7), and a row, or an instrument record,
 * past the attempt's bound, each counted from the case's own state and never from anything the
 * runner sends (G-4, C-2, S-1).
 */
export function caseRunnerOver(world: CaseRunnerWorld): CaseRunner {
  return {
    async write(token, caseId, viewedHead, event) {
      const holder = await world.holderOf(token);
      if (holder === null) return TOKEN_REFUSED;
      if (!isEventOf(RUNNER_EVENT_TYPES, event)) return { ok: false, refusal: "not-a-runner-event" };
      if (slotOfRunnerEvent(event) !== holder.slot) return { ok: false, refusal: "not-this-attempt" };
      const scoped = { ...world, storesFor: (id: string) => world.storesFor(id, holder) };
      const result = await openedIn(scoped, caseId);
      if (!result.ok) return result;
      const attempt = result.case.state?.machine.attempts.find(({ slot }) => slot === holder.slot);
      // A second wall: the object's table holds only this case's planned attempts, so no test reaches it.
      if (attempt === undefined || attempt.attemptId !== holder.attemptId || result.case.state === null) return TOKEN_REFUSED;
      const refusal = tokenRefusalFor(holder, result.case.state.machine, attempt, event.type);
      if (refusal !== null) return refusal === "token-refused" ? TOKEN_REFUSED : { ok: false, refusal };
      if (event.type === "evidence-recorded" && attempt.evidence.length >= MAX_RUNNER_ROWS_PER_ATTEMPT) return { ok: false, refusal: "row-bound" };
      // The record refuses only a repeated instrument name, so a runner varying the name would write without end. Counted from the record.
      if (event.type === "instrument-recorded" && result.case.state.record.instruments.filter(({ slot }) => slot === holder.slot).length >= MAX_RUNNER_ROWS_PER_ATTEMPT) return { ok: false, refusal: "row-bound" };
      const runner = runnerActorFrom(holder.attemptId);
      if (runner === null) return TOKEN_REFUSED;
      return writeOpened(scoped, runner, result, viewedHead, event);
    }
  };
}

/** The in-process service over the log's stores. */
export function caseServiceOver(world: CaseServiceWorld): CaseService {
  const ownerFrom = (assertion: unknown): Promise<OwnerActor | AccessAnswer> => ownerFromAssertion(world, assertion);

  const opened = (caseId: string, seen: EvidenceSeen | null = null): Promise<Opened> => openedIn(world, caseId, seen);

  return {
    async open(assertion, caseId) {
      const owner = await ownerFrom(assertion);
      if ("ok" in owner) return owner;
      const result = await opened(caseId);
      return result.ok ? { ok: true, case: viewOf(result.case) } : result;
    },

    async evidence(assertion, caseId, digest, offset) {
      const owner = await ownerFrom(assertion);
      if ("ok" in owner) return owner;
      // Opening the case reads and hashes every object its log names, once for each entry that
      // names it, this one included. The bytes the last of those reads hashed are the ones shown,
      // so the page itself reads and hashes nothing again.
      let bytes: Uint8Array | null = null;
      const result = await opened(caseId, (named, held) => {
        if (named === digest) bytes = held;
      });
      if (!result.ok) return result;
      // Only what this case's log names. One evidence store can serve several cases, so
      // anything wider would read another case's bytes through this one.
      if (!digestsOfCase(result.case.state).has(digest) || bytes === null) return { ok: false, refusal: "not-named-by-this-case" };
      const held: Uint8Array = bytes;
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > held.length || (offset === held.length && offset > 0)) return { ok: false, refusal: "offset-past-end" };
      return { ok: true, page: pageOf(digest, held, offset) };
    },

    async claim(assertion, caseId, viewedHead, event) {
      const owner = await ownerFrom(assertion);
      if ("ok" in owner) return owner;
      if (!isClaimEvent(event)) return { ok: false, refusal: "not-a-claim" };
      return writeViewed(world, owner, caseId, viewedHead, event);
    }
  };
}

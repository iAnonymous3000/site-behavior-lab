import assert from "node:assert/strict";
import { runnerActorFrom, type Actor } from "../core/actor";
import { configurationKey, type ConfigurationIdentity } from "../core/case-events";
import { openLog, putEvidence } from "../core/case-log";
import { createCase, openCase, runCommand } from "../core/case-store";
import { decodeJson, isShapeRefusal } from "../core/recorder-shapes";
import { readObserveOutput680, RECORDER_6_8_0 } from "../core/recorder-shapes-6-8-0";
import { risingClock } from "./case-fixture";
import { encode, sha256OfBytes, sha256OfText } from "./log-fixture";
import { memoryStores } from "./memory-log-store";
import { NOW_MS } from "./token-fixture";

// B2-6.8.0, 01-control-observe, as pinned in recorded/README.md. The second
// digest covers the inline script alone. The 6.5.0 evidence-id recipe does
// not apply to this release. No captured script is ever executed.
const ARCHIVE = "58c8d00674ef474b5d71c21eeaa1871d95fb6d4d3bbdc892766d261e7d1dab7d";
const ARCHIVE_BYTES = 8_225;
const SCRIPT = "be945e57f06b34c54e997bfffafe6de9d1589798fef471efbd38d50b98028ad2";
const CRITERION = "S4 archive replay only. Confirm cleanup, a full window and a positive branchy count in the pinned script. No inference about once.";
const PLAN = `Test replay of ${ARCHIVE} only. No visit.`;
const CASE = "s4-archive-replay-only";
const CONTROL = sha256OfText(`${CASE}-control`).slice(0, 32);
const SLOT = sha256OfText(`${CASE}-unused-slot`).slice(0, 32);

// An invented test identity. Zeroes stand for unavailable build metadata.
// Neither a current runner image nor a historical deployment is asserted.
export const REPLAY_CONFIGURATION: ConfigurationIdentity = Object.freeze({
  commit: "0".repeat(40),
  runnerImage: `sha256:${"0".repeat(64)}`,
  reaRelease: "6.8.0",
  reaIntegrity: "sha512-9QDeRnGqEDzABZyr04eLnBXBv/c6I9/TWu/6M0MD4pEfkySI/BIgwTODIbAReX3C1x6hjw9+Jlx4A2yUSPZ9ww==",
  scannerNode: "0",
  reaNode: "0",
  chromium: "158.0.8127.18",
  instruments: Object.freeze(["s4-archive-replay"]),
  grammarVersion: 1,
  fixtureDigest: SCRIPT,
  criterionDigest: sha256OfText(CRITERION)
});

/**
 * Exercise the real writer in a disposable test log. The case id cannot
 * name a hosted case. No caller supplies a store, runner identity or result,
 * and neither the log nor a usable case handle leaves this function.
 */
export async function replayArchivedControl(
  owner: Actor,
  observation: Uint8Array,
  { configuration = REPLAY_CONFIGURATION, viewedHead }: { configuration?: ConfigurationIdentity; viewedHead?: string } = {}
) {
  const integrity = Buffer.from(REPLAY_CONFIGURATION.reaIntegrity.slice("sha512-".length), "base64").toString("hex");
  if (RECORDER_6_8_0.release !== REPLAY_CONFIGURATION.reaRelease || RECORDER_6_8_0.integrity !== `sha512:${integrity}`) {
    return { ok: false, refusal: "recorder-mismatch" } as const;
  }
  if (observation.byteLength !== ARCHIVE_BYTES) return { ok: false, refusal: "archive-changed" } as const;
  const bytes = new Uint8Array(observation);
  if (sha256OfBytes(bytes) !== ARCHIVE) return { ok: false, refusal: "archive-changed" } as const;
  const file = "observe-control.json";
  const view = readObserveOutput680(file, decodeJson(file, bytes));
  if (isShapeRefusal(view) || view.endReason !== "window_elapsed" || view.cleanup !== "confirmed" || view.sources.length !== 1) {
    return { ok: false, refusal: "archive-unreadable" } as const;
  }
  const source = view.sources[0];
  if (source.state !== "captured" || source.sha256 !== SCRIPT || sha256OfText(source.text) !== SCRIPT) {
    return { ok: false, refusal: "script-mismatch" } as const;
  }
  const calls = view.coverage.get(source.scriptId)?.filter((fn) => fn.name === "branchy");
  if (calls?.length !== 1 || !(calls[0].ranges[0]?.count > 0)) return { ok: false, refusal: "execution-unverified" } as const;

  const stores = memoryStores();
  const now = risingClock(NOW_MS);
  for (const text of [source.text, CRITERION, PLAN]) assert.ok((await putEvidence(stores, encode(text))).ok);
  const ids = [SLOT, CONTROL];
  const planned = await createCase(stores, { caseId: CASE, actor: owner, slots: ["B1"], configuration, now, mint: () => ids.shift() ?? "" });
  if (!planned.ok) return planned;
  const planDigest = sha256OfText(PLAN);
  const frozen = await runCommand(stores, planned.case, { actor: owner, now, event: { type: "plan-frozen", data: { planDigest } } });
  if (!frozen.ok) return frozen;
  const opened = await openCase(stores, CASE);
  assert.ok(opened.ok && opened.case.state !== null);
  const machine = opened.case.state.machine;
  if (viewedHead !== undefined && opened.case.head !== viewedHead) return { ok: false, refusal: "conflict" } as const;
  if (machine.planDigest !== planDigest || machine.controlRunId !== CONTROL || machine.configuration !== configurationKey(REPLAY_CONFIGURATION)) {
    return { ok: false, refusal: "replay-mismatch" } as const;
  }
  const actor = runnerActorFrom(machine.controlRunId);
  assert.ok(actor);
  const written = await runCommand(stores, opened.case, {
    actor, now, event: { type: "control-recorded", data: { configuration: REPLAY_CONFIGURATION, result: "met" } }
  });
  if (!written.ok) return written;
  const reopened = await openCase(stores, CASE);
  const log = await openLog(stores, CASE);
  assert.ok(reopened.ok && reopened.case.state !== null && log.ok);
  const author = log.log.entries.at(-1)?.entry.actor;
  return {
    ok: true,
    replay: CASE,
    entries: reopened.case.seq,
    replayCriterionMet: reopened.case.state.machine.controlMet,
    recordedByControl: author?.kind === "system:runner" && author.attemptId === CONTROL,
    visitsStarted: reopened.case.state.record.visitBases.length
  } as const;
}

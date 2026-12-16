import type { CnameProbeOutcomeV3 } from "../probes/cname-probe";
import {
  buildSentinelEncodingsV3,
  createKeystrokeCanaryV3,
  detectFrameKeystrokeLeaksV3,
  typeCanaryInDocument,
  type KeystrokePayloadCandidateV3
} from "../probes/keystroke-probe";
import type { KeystrokeSummaryV3, ScanArmV3 } from "../schema";
import type { CdpSessionCollectorV3 } from "./cdp-session";
import { sleep, withEvalTimeout, type InteractionPhaseV3 } from "./interaction-phase";
import { decideTypingTestCoverageV3, tallyTypingFrameOutcomeV3, type TypingFrameOutcomeV3 } from "./probe-coverage";

// The sentinels and the frame where each one was accepted stay separate
// from the report. A timeout must still return every sentinel for redaction.
type TypedFrameV3 = { canary: string; origin: string };

export async function runTypingPhaseV3(phase: InteractionPhaseV3, input: {
  enabled: boolean;
  dwellMs: number;
  collector: Pick<CdpSessionCollectorV3, "snapshotPhaseState">;
  probes: Pick<ScanArmV3["probes"], "network" | "keystrokes">;
  keystrokes: KeystrokeSummaryV3;
  sentinelsUsed: string[];
}): Promise<TypedFrameV3[]> {
  const { enabled, dwellMs, collector, probes, keystrokes, sentinelsUsed } = input;
  const { page } = phase;
  if (!enabled || phase.loadOutcome !== "ok" || phase.deadlineExceeded || probes.network.status === "unavailable") {
    const reason = !enabled
      ? "probe-disabled"
      : probes.network.status === "unavailable"
        ? (probes.network.reason ?? "cdp-attach-failed")
        : phase.deadlineExceeded ? "arm-deadline-exceeded" : phase.loadOutcome;
    if (probes.keystrokes.status !== "unavailable") probes.keystrokes = { status: "skipped", reason };
    phase.finish({ status: "skipped", reason });
    return [];
  }

  let readbackFailedFields = 0;
  let readbackFailedFrames = 0;
  let uncheckedFrames = 0;
  const typedFrames: TypedFrameV3[] = [];
  const fieldTypes = new Set<string>();
  try {
    for (const frame of page.frames()) {
      const { fieldsTyped } = keystrokes;
      if (fieldsTyped >= 6 || phase.signal.aborted) break;
      const url = frame.url();
      if (!url.startsWith("http://") && !url.startsWith("https://")) continue;
      let frameOrigin: string;
      try {
        frameOrigin = new URL(url).origin;
      } catch {
        continue;
      }
      const frameCanary = createKeystrokeCanaryV3();
      sentinelsUsed.push(frameCanary);
      let outcome: TypingFrameOutcomeV3;
      try {
        outcome = (await withEvalTimeout(
          frame.evaluate(typeCanaryInDocument, { canary: frameCanary, maxFields: 6 - fieldsTyped }),
          5_000,
          null
        )) ?? "timeout";
      } catch {
        outcome = "error";
      }
      const tally = tallyTypingFrameOutcomeV3(outcome);
      readbackFailedFields += tally.readbackFailedFields;
      if (tally.readbackFailedFrame) readbackFailedFrames += 1;
      if (tally.uncheckedFrame) uncheckedFrames += 1;
      if (typeof outcome !== "object" || outcome.fieldsTyped === 0) continue;

      // Publish each acknowledged frame before the next browser wait.
      typedFrames.push({ canary: frameCanary, origin: frameOrigin });
      keystrokes.fieldsTyped += outcome.fieldsTyped;
      keystrokes.shadowDomFieldsTyped += outcome.shadowDomFieldsTyped;
      if (frame !== page.mainFrame()) keystrokes.iframeFieldsTyped += outcome.fieldsTyped;
      for (const fieldType of outcome.fieldTypes) fieldTypes.add(fieldType);
      keystrokes.fieldTypes = [...fieldTypes].sort();
    }
    if (keystrokes.fieldsTyped > 0) {
      await sleep(dwellMs, phase.signal);
      if (!phase.signal.aborted) await collector.snapshotPhaseState();
    }
    const coverage = decideTypingTestCoverageV3({
      fieldsTyped: keystrokes.fieldsTyped,
      deadlineExceeded: phase.deadlineExceeded,
      readbackFailedFields,
      readbackFailedFrames,
      uncheckedFrames
    });
    if (coverage.probe) probes.keystrokes = coverage.probe;
    phase.finish({
      status: coverage.phaseStatus,
      ...(coverage.phaseReason ? { reason: coverage.phaseReason } : {})
    });
  } catch {
    phase.assertNotAborted();
    const reason = phase.deadlineExceeded ? "arm-deadline-exceeded" : "input-probe-error";
    probes.keystrokes = { status: "partial", reason };
    phase.finish({ status: "partial", reason });
  }
  return typedFrames;
}

/** Resolve recipients only after the arm has completed its CNAME checks. */
export function detectTypedTransmissionsV3(
  typedFrames: readonly TypedFrameV3[],
  candidates: readonly KeystrokePayloadCandidateV3[],
  cname: Pick<CnameProbeOutcomeV3, "cloakTargetByHost" | "unresolvedHosts">,
  probes: Pick<ScanArmV3["probes"], "keystrokes">
): KeystrokeSummaryV3["leaks"] {
  if (!typedFrames.length) return [];
  const markPartial = (reason: string) => {
    if (probes.keystrokes.status === "complete") probes.keystrokes = { status: "partial", reason };
  };
  return detectFrameKeystrokeLeaksV3(
    typedFrames.map(tf => ({ encodings: buildSentinelEncodingsV3(tf.canary), typedFrameOrigin: tf.origin })),
    candidates,
    {
      cloakTargetByHost: cname.cloakTargetByHost,
      unresolvedCnameHosts: cname.unresolvedHosts,
      onUnresolvedCname: () => markPartial("typing-cname-unresolved"),
      onUnconfirmedDispatch: () => markPartial("typing-dispatch-unconfirmed"),
      onIncompleteActivePayload: () => markPartial("payload-inspection-incomplete")
    }
  );
}

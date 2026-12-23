import { sha256Hex } from "../../sha256";
import type { Frame } from "playwright";
import type { CnameProbeOutcomeV3 } from "../probes/cname-probe";
import {
  buildSentinelEncodingsV3,
  createKeystrokeCanaryV3,
  detectFrameKeystrokeLeaksV3,
  typeCanaryInDocument,
  type KeystrokePayloadCandidateV3
} from "../probes/keystroke-probe";
import type { InputDiscoveryLimitV3, KeystrokeSummaryV3, ScanArmV3 } from "../schema";
import type { CdpSessionCollectorV3 } from "./cdp-session";
import { inlineDocumentOrigin, isInlineDocument, sleep, withEvalTimeout, type InteractionPhaseV3 } from "./interaction-phase";
import { decideTypingTestCoverageV3, tallyTypingFrameOutcomeV3, type TypingFrameOutcomeV3 } from "./probe-coverage";

// The sentinels and the frame where each one was attempted stay separate
// from the report. A timeout must still return every sentinel for redaction.
type TypedFrameV3 = { canary: string; origin: string };

// A cross-origin document cannot inspect its embedding element. Check each
// owner in its own document before dispatching any events in the child.
async function visibleFrameOwners(frame: Frame, main: Frame): Promise<boolean> {
  while (frame !== main) {
    const parent = frame.parentFrame();
    if (!parent) throw new Error("Typing frame detached");
    const owner = await frame.frameElement();
    try {
      const visible = await owner.evaluate(el => {
        if (!(el instanceof HTMLElement) || !el.isConnected) throw new Error("Typing frame detached");
        if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 1 || rect.height <= 1) return false;
        for (let node: Element | null = el; node;) {
          if (node.hasAttribute("inert")) return false;
          const root = node.getRootNode();
          node = node.assignedSlot ?? node.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
        }
        return true;
      });
      if (!visible) return false;
    } finally {
      await owner.dispose().catch(() => {});
    }
    frame = parent;
  }
  return true;
}

export async function runTypingPhaseV3(phase: InteractionPhaseV3, input: {
  enabled: boolean;
  scenario?: string;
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
  let attempts = 0;
  let searchExcluded = 0;
  const limits = new Set<InputDiscoveryLimitV3>();
  const typedFrames: TypedFrameV3[] = [];
  const fieldTypes = new Set<string>();
  try {
    for (const frame of page.frames()) {
      if (phase.signal.aborted) break;
      if (attempts >= 6) {
        limits.add("input-field-limit");
        break;
      }
      const url = frame.url();
      const inline = isInlineDocument(url);
      if (!inline && !url.startsWith("http://") && !url.startsWith("https://")) continue;
      let frameOrigin: string | undefined;
      const frameCanary = createKeystrokeCanaryV3();
      let outcome: TypingFrameOutcomeV3;
      try {
        let remaining = 5_000;
        if (frame !== page.mainFrame()) {
          const start = performance.now();
          const visible = await withEvalTimeout(visibleFrameOwners(frame, page.mainFrame()), remaining, null);
          if (phase.signal.aborted) break;
          if (visible === false) continue;
          remaining -= performance.now() - start;
          if (visible === null || remaining <= 0) {
            uncheckedFrames++;
            continue;
          }
        }
        if (inline) {
          const start = performance.now();
          const origin = await withEvalTimeout(inlineDocumentOrigin(frame), remaining, null);
          if (phase.signal.aborted) break;
          remaining -= performance.now() - start;
          if (!origin || remaining <= 0) {
            uncheckedFrames++;
            continue;
          }
          frameOrigin = origin;
        } else {
          frameOrigin = new URL(url).origin;
        }
        sentinelsUsed.push(frameCanary);
        outcome = (await withEvalTimeout(
          frame.evaluate(typeCanaryInDocument, { canary: frameCanary, maxFields: 6 - attempts, scenario: input.scenario }),
          remaining,
          null
        )) ?? "timeout";
      } catch {
        outcome = "error";
      }
      const tally = tallyTypingFrameOutcomeV3(outcome);
      readbackFailedFields += tally.readbackFailedFields;
      if (tally.readbackFailedFrame) readbackFailedFrames += 1;
      if (tally.uncheckedFrame) uncheckedFrames += 1;
      if (!frameOrigin || typeof outcome !== "object") {
        // The operation may still have run. Retain the matcher and avoid
        // sending another six values after an indeterminate frame.
        if (frameOrigin) typedFrames.push({ canary: frameCanary, origin: frameOrigin });
        break;
      }
      for (const limit of outcome.limits ?? []) limits.add(limit);
      searchExcluded += outcome.searchExcluded ?? 0;
      attempts += outcome.fieldsAttempted;
      if (!outcome.fieldsAttempted) continue;

      // A handler can send the test value and clear it in the same input
      // event. Retain the matcher without crediting a successful readback.
      typedFrames.push({ canary: frameCanary, origin: frameOrigin });
      keystrokes.fieldsTyped += outcome.fieldsTyped;
      keystrokes.shadowDomFieldsTyped += outcome.shadowDomFieldsTyped;
      if (frame !== page.mainFrame()) keystrokes.iframeFieldsTyped += outcome.fieldsTyped;
      for (const fieldType of outcome.fieldTypes) fieldTypes.add(fieldType);
      keystrokes.fieldTypes = [...fieldTypes].sort();
    }
    if (typedFrames.length > 0) {
      await sleep(dwellMs, phase.signal);
      if (!phase.signal.aborted) await collector.snapshotPhaseState();
    }
    if (uncheckedFrames) limits.add("input-frame-unchecked");
    keystrokes.discovery = {
      limits: [...limits], searchExcluded,
      ...(input.scenario ? { scenarioSha256: sha256Hex(input.scenario) } : {})
    };
    const coverage = decideTypingTestCoverageV3({
      discovery: keystrokes.discovery,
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
  probes: Pick<ScanArmV3["probes"], "keystrokes">,
  discovery?: KeystrokeSummaryV3["discovery"]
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
      onExcludedSearchSend: () => {
        markPartial("typing-search-send-excluded");
        if (discovery) discovery.excludedSearchSends = (discovery.excludedSearchSends ?? 0) + 1;
      },
      onIncompleteActivePayload: () => markPartial("payload-inspection-incomplete")
    }
  );
}

import type { Frame, JSHandle, Page } from "playwright";
import {
  CMP_RULES_V3,
  buildConsentBannerFactsV3,
  detectCmpFromDomainsAndCookies,
  emptyConsentSummaryV3,
  evaluateConsentVerificationV3,
  prepareConsentControlsInPage,
  type RawConsentApisSnapshotV3
} from "../probes/consent-probe";
import type { ConsentSummaryV3, ScanArmV3 } from "../schema";
import type { CdpSessionCollectorV3, CollectedStorageAndCookiesV3 } from "./cdp-session";
import { inlineDocumentOrigin, isInlineDocument, sleep, withEvalTimeout, type InteractionPhaseV3 } from "./interaction-phase";

export async function runConsentChoicePhaseV3(
  phase: InteractionPhaseV3,
  collector: Pick<CdpSessionCollectorV3, "nowCdpTimestampMs" | "snapshotPhaseState">,
  evidence: Pick<ScanArmV3, "consent">,
  probes: Pick<ScanArmV3["probes"], "consent">
): Promise<void> {
  if (phase.loadOutcome !== "ok" || phase.deadlineExceeded) {
    const reason = phase.deadlineExceeded ? "arm-deadline-exceeded" : phase.loadOutcome;
    probes.consent = { status: "skipped", reason };
    phase.finish({ status: "skipped", reason });
    return;
  }
  let reason: string | undefined;
  try {
    const { consent, reason: observedReason } = await runConsentPhaseInPage(
      phase.page, evidence.consent.mode, () => collector.nowCdpTimestampMs(), phase.signal
    );
    // The deadline can interrupt the dwell after a witnessed click.
    evidence.consent = consent;
    reason = observedReason;
    if (consent.interaction.clicked) {
      await sleep(1_200, phase.signal);
      if (!phase.signal.aborted) await collector.snapshotPhaseState();
    }
  } catch {
    phase.assertNotAborted();
    reason ??= "consent-probe-error";
  }
  if (phase.deadlineExceeded) reason = "arm-deadline-exceeded";
  if (reason) probes.consent = { status: "partial", reason };
  phase.finish(reason ? { status: "partial", reason } : { status: "completed" });
}

/** Use the settled APIs and cookies with the same frozen request evidence
 * as the rest of the visit. A click alone cannot establish verification. */
export function verifyConsentChoiceV3(
  { consent, network, beacons }: Pick<ScanArmV3, "consent" | "network" | "beacons">,
  apis: RawConsentApisSnapshotV3,
  collected: Pick<CollectedStorageAndCookiesV3, "rawCmpCookies" | "cmpCookiePageHostname">
): void {
  consent.verification = evaluateConsentVerificationV3({
    mode: consent.mode,
    clicked: consent.interaction.clicked,
    clickedAtMs: consent.interaction.clickedAtMs,
    apis,
    googleConsentMode: beacons.flatMap(b => b.consentModeSignals),
    rawCmpCookies: collected.rawCmpCookies,
    pageHostname: collected.cmpCookiePageHostname
  });
  if (!consent.banner.cmp) {
    consent.banner.cmp = detectCmpFromDomainsAndCookies(
      network.filter(r => !r.shields.blocked && !r.fromServiceWorker).map(r => r.domain),
      consent.verification.cmpCookies
    );
  }
}

// A hit inside a frame is insufficient when the frame is hidden or covered
// in its parent. Use the same point all the way out to the top document.
async function consentPointExposed(frame: Frame, point: { x: number; y: number }): Promise<boolean> {
  while (frame.parentFrame()) {
    const parent = frame.parentFrame();
    if (!parent) return false;
    const owner = await frame.frameElement();
    try {
      const next = await owner.evaluate((el, pt) => {
        if (!(el instanceof HTMLElement) ||
          !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) ||
          el.closest("[inert], [hidden], [aria-hidden='true' i], [aria-disabled='true' i]")) return null;
        const rect = el.getBoundingClientRect();
        if (Math.abs(rect.width - el.offsetWidth) > 1 || Math.abs(rect.height - el.offsetHeight) > 1) return null;
        const x = rect.left + el.clientLeft + pt.x;
        const y = rect.top + el.clientTop + pt.y;
        return document.elementFromPoint(x, y) === el ? { x, y } : null;
      }, point);
      if (!next) return false;
      point = next;
    } finally {
      await owner.dispose().catch(() => {});
    }
    frame = parent;
  }
  return !frame.isDetached();
}

type ConsentPhaseResultV3 = {
  consent: ConsentSummaryV3;
  reason?: "consent-probe-error" | "consent-probe-timeout" | "consent-frame-limit" |
    "consent-control-limit" | "consent-frame-unchecked";
};

export async function runConsentPhaseInPage(
  page: Pick<Page, "mainFrame" | "frames">,
  mode: ConsentSummaryV3["mode"],
  sampleClickClockMs: () => Promise<number | null>,
  signal?: AbortSignal
): Promise<ConsentPhaseResultV3> {
  const consent = emptyConsentSummaryV3(mode);
  consent.interaction.attempted = mode !== "observe";
  const result: ConsentPhaseResultV3 = { consent };

  // False, null and an empty list can all be successful observations. Keep
  // failures separate so a later read cannot turn them into a clean absence.
  async function read<T>(pending: Promise<T>, ms: number): Promise<T | undefined> {
    try {
      const value = await withEvalTimeout<T | undefined>(pending, ms, undefined);
      if (value !== undefined) return value;
      result.reason ??= "consent-probe-timeout";
    } catch {
      result.reason ??= "consent-probe-error";
    }
  }

  const main = page.mainFrame();
  const children = page.frames().filter((frame) => frame !== main);
  const eligible = (frame: Frame) => /^https?:\/\//.test(frame.url()) || isInlineDocument(frame.url());
  const frameLimit = 8;
  const candidateFrames = [main, ...children.slice(0, frameLimit)];
  let choice: { frame: Frame; probe: JSHandle<ReturnType<typeof prepareConsentControlsInPage>> } | undefined;
  let direct = false;
  let canOpenSettings = false;
  try {
    for (const frame of candidateFrames) {
      signal?.throwIfAborted();
      if (frame !== main && !eligible(frame)) continue;
      if (frame !== main && isInlineDocument(frame.url())) {
        const origin = await read(inlineDocumentOrigin(frame), 1_000);
        if (!origin) {
          result.reason ??= "consent-frame-unchecked";
          continue;
        }
        signal?.throwIfAborted();
      }
      const pending = frame.evaluateHandle(prepareConsentControlsInPage, { rules: CMP_RULES_V3, mode });
      const probe = await read(pending, 4_000);
      if (!probe) {
        // A handle can still arrive after the timeout.
        void pending.then((late) => late.dispose()).catch(() => {});
        continue;
      }
      try {
        signal?.throwIfAborted();
        const metrics = await read(probe.evaluate((p) => p.metrics), 1_000);
        if (metrics?.searchIncomplete) result.reason ??= "consent-control-limit";
        if (!metrics?.detected) continue;
        signal?.throwIfAborted();
        if (frame.parentFrame()) {
          // An iframe can have internally visible controls even when a top-level
          // overlay hides it. Apply the same test to observations and actions.
          const points = await read(probe.evaluate((p) => p.controlPoints()), 1_000);
          if (!points) continue;
          signal?.throwIfAborted();
          const visible = await Promise.all(points.map((pt) =>
            pt ? read(consentPointExposed(frame, pt), 1_000) : false));
          if (!visible.some(Boolean)) continue;
          [metrics.hasFirstLayerAccept, metrics.hasFirstLayerReject, metrics.hasSettingsEntry] = visible.map(Boolean);
        }
        // Retain the first fallback without opening settings. A later frame
        // can supply a direct choice, but only one frame may ever be acted on.
        if (mode === "observe") {
          direct = metrics.hasFirstLayerAccept || metrics.hasFirstLayerReject;
          if (!direct && choice) continue;
        } else {
          // An observed link, form control or obscured frame must not eclipse
          // another frame's actionable choice or a safe settings fallback.
          const candidate = await read(probe.evaluate(p => p.select(false)), 1_000);
          const available = candidate?.actionable && (!frame.parentFrame() ||
            await read(consentPointExposed(frame, candidate.point), 1_000));
          direct = !!available && !candidate?.settings;
          if (!direct && choice && (canOpenSettings || !available)) continue;
          canOpenSettings = !!available && !!candidate?.settings;
        }
        void choice?.probe.dispose().catch(() => {});
        choice = { frame, probe };
        consent.banner = buildConsentBannerFactsV3(metrics);
        if (direct) break;
      } finally {
        if (choice?.probe !== probe) void probe.dispose().catch(() => {});
      }
    }
    if (!direct && children.slice(frameLimit).some(eligible)) {
      result.reason ??= "consent-frame-limit";
    }
    if (choice && mode !== "observe") {
      const { frame, probe } = choice;

      // Keep the observed banner even if the action fails. An uncertain click
      // must never be retried on a different frame.
      for (const layer of [1, 2] as const) {
        signal?.throwIfAborted();
        const selection = await read(probe.evaluate(async (p, second) => ({
          action: await p.select(second), incomplete: second && p.searchIncomplete()
        }), layer === 2), 2_000);
        if (!selection) break;
        const { action, incomplete } = selection;
        if (incomplete) result.reason ??= "consent-control-limit";
        signal?.throwIfAborted();
        const exposed = action ? await read(consentPointExposed(frame, action.point), 1_000) : false;
        if (exposed === undefined) break;
        if (layer === 2 && (exposed || !incomplete)) consent.banner.secondLayerRejectDetected = exposed;
        if (!action?.actionable || !exposed) break;
        signal?.throwIfAborted();
        const witnessed = await read(probe.evaluate((p, pt) => p.activate(pt), action.point), 1_000);
        if (!witnessed) break;
        if (action.settings) {
          await sleep(500, signal);
          continue;
        }
        signal?.throwIfAborted();
        const clickedAtMs = await sampleClickClockMs();
        consent.interaction = {
          attempted: true, clicked: true, layer,
          ...(clickedAtMs !== null ? { clickedAtMs } : {}),
          ...(action.selector ? { selector: action.selector } : {}),
          matchedText: action.label,
          ...(frame !== main && /^https?:\/\//.test(frame.url()) ? { frameUrl: frame.url() } : {})
        };
        break;
      }
    }
    return result;
  } finally {
    void choice?.probe.dispose().catch(() => {});
  }
}

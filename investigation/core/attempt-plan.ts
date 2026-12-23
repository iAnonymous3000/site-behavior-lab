// A supervisor may stage these bytes for one start. Nothing reachable from a
// viewer or runner request supplies the deployment pins or receives this file.
// The current workspace has no production mount or container binding.
import { canonicalBytes, hasExactly, parseCanonical, sha256Hex } from "./canonical-json";
import type { HandlerProps } from "./case-container";
import { configurationKey, isConfigurationIdentity, MAX_TEXT_CHARS, type ConfigurationIdentity } from "./case-events";
import { isDigest, MAX_HEAD_CHARS, readEvidence, type LogStores } from "./case-log";
import { openCase } from "./case-store";
import { isHandlerProps } from "./runner-handler";

// The image and supervisor ship separately. Both boundaries are exercised at
// the last allowed millisecond and the next one by runner-boundaries.test.ts.
const MAX_OBSERVE_MS = 45_000; // 60 s command deadline less 15 s for setup and output

// Independently pinned by the supervisor. The build identity is embedded *in*
// the image and cannot be the image digest or depend on the final image ID.
export type LaunchPins = Readonly<{
  configuration: ConfigurationIdentity;
  identityDigest: string;
  targetUrl: string;
}>;

function targetOrigin(url: string): string | null {
  if (typeof url !== "string" || !URL.canParse(url)) return null;
  const target = new URL(url);
  if (target.protocol !== "https:" || target.hostname === "case-handler.internal" ||
      target.hostname.endsWith(".case-handler.internal") || target.hostname.endsWith(".") ||
      target.port || target.username || target.password ||
      url !== target.origin + target.pathname) return null;
  return target.origin;
}

// Free-form owner notes and unknown versions have no executable meaning.
// The file is projected from the verified case, never from an owner-supplied
// slot, attempt, build, event, command, token, or scanner options object.
export async function attemptPlanBytes(
  stores: LogStores, start: HandlerProps, head: string, pins: LaunchPins
): Promise<Uint8Array<ArrayBuffer> | null> {
  if (!isHandlerProps(start) || start.caseId === "0".repeat(32) || !isDigest(head) || !isConfigurationIdentity(pins.configuration) ||
      pins.configuration.reaRelease !== "6.8.0" || !isDigest(pins.identityDigest)) return null;
  const { caseId, slot, attemptId } = start;
  const { identityDigest, targetUrl } = pins;
  const origin = targetOrigin(targetUrl);
  if (origin === null) return null;
  const buildCommit = pins.configuration.commit;
  const configuration = configurationKey(pins.configuration);
  const opened = await openCase(stores, caseId);
  if (!opened.ok || opened.case.head !== head || opened.case.state === null) return null;
  const { machine } = opened.case.state;
  const attempt = machine.attempts.find(a => a.slot === slot);
  if (machine.closedBy !== null || machine.planDigest === null || machine.configuration !== configuration ||
      attempt?.phase !== "starting" || attempt.attemptId !== attemptId || attempt.configuration !== configuration) return null;

  const frozen = await readEvidence(stores, machine.planDigest);
  if (!frozen.ok || frozen.bytes.length > MAX_TEXT_CHARS) return null;
  const owner = parseCanonical(frozen.bytes);
  if (owner === null || typeof owner !== "object" || Array.isArray(owner) || !("version" in owner) ||
      !hasExactly(owner, ["version", "caseId", "configurationDigest", "url", "device", "gpcEnabled", "consentMode", "observeMs", "visitDeadlineMs"])) return null;
  const { version, configurationDigest, url, device, gpcEnabled, consentMode, observeMs, visitDeadlineMs } = owner;
  if (version !== 1 || owner.caseId !== caseId || url !== targetUrl ||
      configurationDigest !== await sha256Hex(new TextEncoder().encode(configuration)) ||
      (device !== "desktop" && device !== "mobile") || typeof gpcEnabled !== "boolean" ||
      (consentMode !== "observe" && consentMode !== "accept-all" && consentMode !== "reject-all") ||
      typeof observeMs !== "number" || typeof visitDeadlineMs !== "number" ||
      !Number.isSafeInteger(observeMs) || !Number.isSafeInteger(visitDeadlineMs) ||
      observeMs <= 0 || observeMs > MAX_OBSERVE_MS || observeMs >= visitDeadlineMs || visitDeadlineMs >= 900_000) return null;

  // Recheck after reading the bucket. The registered handler still enforces
  // cancellation, deadlines and single token hand-out at execution time.
  if (await stores.head.read(MAX_HEAD_CHARS) !== head) return null;
  return canonicalBytes({
    buildCommit,
    plan: {
      caseId, slot, attemptId, arm: attempt.arm, identity: identityDigest, origin,
      payload: { url, device, gpcEnabled, consentMode }, observeMs, visitDeadlineMs
    }
  });
}

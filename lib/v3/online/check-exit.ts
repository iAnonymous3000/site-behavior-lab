import { resolveScannerEgressRegion } from "../../scanner-egress";
import { EXIT_COUNTRY, EXIT_HEADER, EXIT_PATH, EXIT_STATE, exitPoint, type ExitPoint, type LocationProof } from "./location";
import { readOrigin, hasLocation, requiresUS, type Intent } from "./protocol";

/** Never pass a target, user headers, study ID or page data into this
 * probe. No retries and no third-party IP lookup service. */
async function probe(signal: AbortSignal, origin: string) {
  try {
    signal.throwIfAborted();
    if (!readOrigin(origin).startsWith("https://")) return null;
    const response = await fetch(origin + EXIT_PATH, {
      method: "HEAD", redirect: "error", credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer",
      headers: { [EXIT_HEADER]: "1" }, signal: AbortSignal.any([signal, AbortSignal.timeout(3000)])
    });
    return response.status === 204 && !response.redirected ?
      exitPoint(response.headers.get(EXIT_COUNTRY), response.headers.get(EXIT_STATE)) : null;
  } catch { return null; }
}

export class LocationUnavailable extends Error {}

export async function checkExit(intent: Intent, signal: AbortSignal, env = process.env, parent = signal) {
  if (!hasLocation(intent.version)) return;
  const region = resolveScannerEgressRegion(env);
  const placement = env.SITE_BEHAVIOR_LAB_SCANNER_EGRESS === "cloudflare-containers" &&
    region.status === "configured" && region.source === "cloudflare-placement" ?
    exitPoint(region.value.slice(-2), null)?.country ?? null : null;
  const origin = env.SITE_BEHAVIOR_LAB_INVESTIGATION_EXIT_ORIGIN?.trim() || "https://scan.sitebehavior.org";
  const observe = (stop: AbortSignal): Promise<ExitPoint | null> => placement ? probe(stop, origin) : Promise.resolve(null);
  const before = await observe(signal);
  signal.throwIfAborted();
  if (requiresUS(intent) && (placement !== "US" || before?.country !== "US")) throw new LocationUnavailable();
  return async (): Promise<LocationProof> => ({ placement, before, after: await observe(parent) });
}

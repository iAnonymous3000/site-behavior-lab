import { visitFirstPartyV3 } from "./entity-evidence";
import { contactedRequestV3, hasUnconfirmedDeliveryV3 } from "./visit-evidence";
import type { ScanArmV3 } from "./schema";

/** The active-input phase can end before the network snapshot. A timestamp
 * on a request is a lower bound on that snapshot, never its actual cutoff. */
export function visitTiming(arm: ScanArmV3, reference?: ScanArmV3) {
  const c = arm.capture;
  const start = c?.startOffsetMs ?? null;
  const end = c?.networkCutoffMs ?? null;
  const other = reference?.capture;
  const overlapMs = start !== null && end !== null && other && other.startOffsetMs !== null
    ? Math.max(0, Math.min(start + end, other.startOffsetMs + other.networkCutoffMs) -
        Math.max(start, other.startOffsetMs))
    : null;
  let last: number | null = null;
  let near = 0;
  const inputPhase = arm.phases.find(p => p.name === "active-input");
  let afterInput = 0;
  let counted = 0;
  let lateCounted = 0;
  let finalHalfSecond = 0;
  let deliveryUnconfirmed = 0;
  const firstSeen = new Map<string, number>();
  const seen = (domain: string, ms: number) => firstSeen.set(domain, Math.min(firstSeen.get(domain) ?? ms, ms));
  const site = visitFirstPartyV3(arm, "");
  for (const row of arm.network) {
    last = Math.max(last ?? 0, row.startedAtMs);
    const late = end !== null && row.startedAtMs >= end - 2000;
    if (late) near++;
    const contact = contactedRequestV3(row, site);
    if (contact) {
      counted++;
      if (inputPhase && row.startedAtMs > inputPhase.endedAtMs) afterInput++;
      if (contact.finalThirdPartyContact) seen(row.registrableDomain, row.startedAtMs);
      for (const hop of contact.redirectHops) seen(hop.registrableDomain, row.startedAtMs);
      if (late) lateCounted++;
      if (end !== null && row.startedAtMs >= end - 500) finalHalfSecond++;
      if (hasUnconfirmedDeliveryV3(row)) deliveryUnconfirmed++;
    }
  }
  // The browser and the host use different clocks. Don't manufacture a
  // later cutoff, lose rows or estimate the tail if those clocks disagree.
  const clocksDisagree = end !== null && last !== null && last > end;
  const knownTail = end !== null && end >= 2000 && !clocksDisagree;
  return {
    browser: c?.browser ?? null, initialIdle: c?.initialIdle ?? null, startOffsetMs: start,
    navigationAgent: c?.navigationAgent ?? null, launchOrder: c?.launchOrder ?? null, attempt: c?.attempt ?? null,
    networkCutoffMs: end, lastRecordedStartMs: last, clocksDisagree,
    overlapWithBaselineMs: overlapMs,
    recordedRows: arm.network.length, countedRows: counted, deliveryUnconfirmed,
    countedOffsetsAboveInputMarker: inputPhase ? afterInput : null,
    rowsStartedInFinalTwoSeconds: knownTail ? near : null,
    countedRowsStartedInFinalHalfSecond: end !== null && end >= 500 && !clocksDisagree ? finalHalfSecond : null,
    countedRowsStartedInFinalTwoSeconds: knownTail ? lateCounted : null,
    // A redirect has no separate timestamp. Use the first row containing
    // each domain and never claim this is when a server received it.
    thirdPartyDomainsFirstInFinalRows: knownTail
      ? [...firstSeen.values()].filter(ms => ms >= end - 2000).length : null
  };
}

const seconds = (n: number) => (n / 1000).toFixed(3) + " s";

export function timingDescription(arm: ScanArmV3, reference?: ScanArmV3) {
  const t = visitTiming(arm, reference);
  if (t.networkCutoffMs === null) {
    return t.lastRecordedStartMs === null ? "" : " · Network cutoff unknown. Latest recorded request offset · " +
      seconds(t.lastRecordedStartMs) + "." +
      (t.countedOffsetsAboveInputMarker ? " Some request offsets exceed the typing phase marker. Earlier scanners could use different clock origins. The phase marker cannot tell us when network capture ended." : "");
  }
  const parts = [
    t.browser === "headless-chromium" ? "Headless Chromium." : "Externally supplied browser.",
    "Network snapshot " + seconds(t.networkCutoffMs) + " after visit start."
  ];
  if (t.launchOrder !== null && t.startOffsetMs !== null) {
    parts.push("Launch " + t.launchOrder + ", " + seconds(t.startOffsetMs) + " after the attempt began.");
  }
  if (t.attempt === 2) parts.push("A browser disconnect prompted a fresh attempt. Earlier activity is outside this record.");
  if (t.navigationAgent === "headless-chrome") parts.push("The navigation header identified HeadlessChrome.");
  if (t.clocksDisagree) parts.push("Request and capture clocks disagree. Late activity cannot be timed reliably.");
  else if (t.rowsStartedInFinalTwoSeconds) {
    const n = t.rowsStartedInFinalTwoSeconds;
    parts.push(n + (n === 1 ? " request row began" : " request rows began") +
      " in the final two seconds. " + t.countedRowsStartedInFinalTwoSeconds + " counted toward the total.");
    const added = t.thirdPartyDomainsFirstInFinalRows;
    if (added) parts.push(added + " third-party " + (added === 1 ? "domain first appeared" : "domains first appeared") +
      " in those rows. Later activity is unknown.");
  }
  if (t.countedRowsStartedInFinalHalfSecond) {
    const n = t.countedRowsStartedInFinalHalfSecond;
    parts.push(n + (n === 1 ? " counted request began" : " counted requests began") +
      " in the last half second. Traffic may have continued after recording stopped.");
  }
  if (t.initialIdle === "not-observed") parts.push("The initial wait did not confirm a quiet network.");
  if (t.overlapWithBaselineMs !== null) {
    parts.push(t.overlapWithBaselineMs
      ? "This visit and the baseline ran together for " + seconds(t.overlapWithBaselineMs) + " before capture ended."
      : "This capture did not overlap the baseline.");
  }
  return " · " + parts.join(" ");
}

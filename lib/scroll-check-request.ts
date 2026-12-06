/**
 * The request side of "Check after scrolling": the one value a scan request
 * names, and the refusal sentences the scan API, the edge and the browser
 * share (owner's approval, 2026-10-23, section 4 of the build brief). No
 * imports, so the homepage bundle and the edge Worker can read it.
 */

/** The value of a scan body's `check` field that asks for the after-scrolling check. */
export const SCROLL_CHECK_REQUEST_VALUE = "scroll";

/**
 * While the scanner admits scans as durable jobs, whose exact-keyed admission
 * commitment has no place for a check. The browser says it before minting an
 * admission credential, and the edge and the Node durable preparation say
 * the same.
 */
export const SCROLL_CHECK_DURABLE_REFUSAL =
  "This deployment queues scans, and an after-scrolling check cannot run from the queue.";

/**
 * Whether a scan request body names a check at all, whatever its value: the
 * durable edge refuses any such body before it looks for an admission
 * capability, which such a body could never carry.
 */
export function scanBodyNamesScrollCheck(body: string): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return false;
  }
  return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) && Object.prototype.hasOwnProperty.call(parsed, "check");
}

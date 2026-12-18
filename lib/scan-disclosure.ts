/**
 * What a scan does to the page, stated under the URL field before anyone
 * presses Scan.
 *
 * The homepage's server component renders it and hands the client form the
 * markup, so none of it ships in the homepage's JavaScript.
 */

/** The homepage lets the reader request one visit or one comparison. */
export const SCAN_DISCLOSURE_VISIT =
  "Single mode requests one automated, headless Chromium visit. The scanner scrolls to observe lazy-loaded traffic and records requests, cookie names, storage keys and script signals.";

export const SCAN_DISCLOSURE_VISIT_REST =
  "Typing is off unless you enable it. A page can send a made-up value as soon as it is typed. Only the lead visit checks for a linked privacy policy.";

export const SCAN_DISCLOSURE: readonly string[] = Object.freeze([
  `${SCAN_DISCLOSURE_VISIT} ${SCAN_DISCLOSURE_VISIT_REST}`,
  "Comparison modes run two isolated visits. The scanner observes consent controls without choosing for you. If Chromium disconnects, the scanner may repeat all visits once.",
  "Only scan public URLs you have permission to test. Anyone with the link can read the unlisted report while the link is active."
]);

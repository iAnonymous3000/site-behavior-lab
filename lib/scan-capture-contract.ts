// The record cap and fixed warning strings also identify historical producers.
// Validators can check them without importing the visit runtime.
export const MAX_RECORDED_REQUESTS = 1_000;

/**
 * The scan deadline arrived while a routed request handler was still running.
 *
 * v1 has no quality block, so without this line a visit whose final request
 * evidence was cut short is indistinguishable on the wire from one that saw
 * everything. The alternative the scanner used to take was rejecting the whole
 * visit, which discarded a finished measurement over one slow route.
 */
export const UNSETTLED_ROUTED_REQUEST_WARNING =
  "The scan deadline arrived while one or more requests were still being handled, so this visit's request evidence is incomplete.";
export const INVALID_UPSTREAM_RESPONSE_WARNING =
  "The scan proxy rejected one or more invalid upstream responses; request evidence may be incomplete.";
export const KEYSTROKE_PROBE_INCOMPLETE_WARNING =
  "The synthetic form-input probe ended before it finished. Synthetic typing may have occurred; requests emitted near the cutoff may be missing from the recorded request log and counts, and input-capture conclusions are incomplete.";
/**
 * The probe stopped a navigation that would have carried the test value to a
 * third party, or could not read in full a request (or a stopped navigation)
 * that may have carried it: one whose URL or body it could not read, one it
 * cut at its capture bounds (a URL or body past the bound), or one past its
 * request bound, which it did not read at all. r2 records these as the
 * keystroke detector ending `partial` (`scan-failed` for the first two,
 * `evidence-cap-reached` for the bounds) with a `keystroke-probe` or
 * `keystroke-probe-capture` detector-output loss; v1 has no detector ledger,
 * so this line is its only channel. It is added only for a loss after the
 * probe dispatched its first keystroke: the page has not seen the value
 * before then, so an earlier loss takes KEYSTROKE_PROBE_TEST_INCOMPLETE_WARNING.
 * v1 readers censor only the keystroke-exfiltration claim for it: the request
 * log and every other detector product stand as measured. A stopped navigation's lost request
 * coverage has its own line, KEYSTROKE_PROBE_NAVIGATION_STOPPED_WARNING, and
 * a field the probe could not test is KEYSTROKE_PROBE_TEST_INCOMPLETE_WARNING.
 * It must never contain the incomplete-probe line's recognition fragment,
 * which censors whole families.
 */
export const KEYSTROKE_PROBE_REQUEST_UNREAD_WARNING =
  "The synthetic form-input probe stopped, or could not read in full, one or more requests that may have carried its test value, so input-capture conclusions for this visit are incomplete.";
/**
 * The probe did not complete its test for a cause other than a request that
 * may have carried its test value: the scan had too little time left to start
 * it, a field it found was left untested (past the candidate or typed-field
 * bound, a type it does not type into, a focus or blur that failed) or refused
 * the value, the probe's own work threw, or it lost a request (in any of the
 * unread-request line's ways) before its first keystroke, when the page had
 * not seen the value. r2 records each as the keystroke detector ending other
 * than `complete` (skipped or partial with `budget-unavailable`, partial with
 * `evidence-cap-reached` or `scan-failed`, failed with `scan-failed`) and a
 * `keystroke-probe` or `keystroke-probe-capture` detector-output loss. v1 has
 * no detector ledger, so this line is its only channel, and v1 readers censor
 * only the keystroke-exfiltration claim for it: the probe's requests are in
 * the log. It says nothing about fields existing, since the probe may not
 * have started. It is not the incomplete-probe line, whose deadline can also
 * cut the request log, and must never contain another probe line's
 * recognition fragment.
 */
export const KEYSTROKE_PROBE_TEST_INCOMPLETE_WARNING =
  "The synthetic form-input probe did not complete its test, so input-capture conclusions for this visit are incomplete.";
/**
 * While the probe ran, the page route stopped at least one navigation (main
 * frame or child frame, whatever started it). A stopped navigation never
 * loads and leaves the request log and its counts, so r2 records each one as
 * a `dropped` requests-family capture loss, which censors that family. v1 has
 * no quality block, so this line is its only channel; v1 readers read it like
 * UNSETTLED_ROUTED_REQUEST_WARNING (request-family censoring,
 * runRequestEvidenceCapped and comparison eligibility). It says nothing about
 * the test value: a stopped navigation that may have carried it also adds
 * KEYSTROKE_PROBE_REQUEST_UNREAD_WARNING. It must never contain another probe
 * line's recognition fragment.
 */
export const KEYSTROKE_PROBE_NAVIGATION_STOPPED_WARNING =
  "The synthetic form-input probe stopped one or more navigations started while it ran, so this visit's request evidence is incomplete.";
/**
 * The page left the recorded site while the input probe ran: at the probe's
 * start check, while it typed, or during its wait. The scan then leaves the
 * probe's requests out of the log and publishes no keystroke detection, and
 * r2 records a `dropped` capture loss on the request and fingerprinting
 * families at the probe's phase. v1 has no quality block, so this line is its
 * only channel for those two families: the probe's subject line
 * (ACTIVE_PROBE_SUBJECT_WARNING), added beside it, is also added where r2
 * records no family loss, and the typed-field disclosure's omitted tail is
 * written only when a field kept the value and says nothing about
 * fingerprinting. v1 readers censor the request and fingerprinting families
 * for it, and it enters runRequestEvidenceCapped and comparison eligibility;
 * the keystroke claim is the subject line's. It must never contain another
 * line's recognition fragment.
 */
export const KEYSTROKE_PROBE_PAGE_LEFT_WARNING =
  "The page left the recorded site during the synthetic form-input probe, so this visit's request and fingerprinting evidence is incomplete.";
/**
 * The page left the recorded site before the scanner finished reading its
 * state, with no consent interaction to blame (that is
 * CONSENT_INTERACTION_LEFT_SUBJECT_WARNING). The scan then keeps requests up
 * to the passive Shields boundary and the passive cookie, storage and
 * fingerprint reads when it took them (none in observe mode, which then
 * publishes no cookies and no storage), and r2 records a `dropped` capture
 * loss on the request, cookie, storage and fingerprinting families and ends
 * the fingerprint detector partial or failed. v1 has no quality block, so this
 * line is its only channel; the probe's subject line, added beside it, is also
 * added where r2 records no family loss. v1 readers censor those four families
 * for it, it enters runRequestEvidenceCapped and comparison eligibility, and
 * the listener claim takes it through its `legacyReasons`, as for the consent
 * line. It must never contain another line's recognition fragment.
 */
export const PAGE_LEFT_SUBJECT_BEFORE_STATE_WARNING =
  "The page left the recorded site before the scanner finished reading its state, so this visit's request, cookie, storage and fingerprinting evidence is incomplete.";
/**
 * The page opened another window or tab (a popup, or a link or form aimed at
 * a new one) while its requests were measured. The context route blocks every
 * request such a page makes and the popup is closed, so those requests never
 * load and are not in the request log, and r2 records each one as a `dropped`
 * requests-family capture loss. The page's own frames and workers go through
 * the page route, not this one. v1 has no quality block, so this line is its
 * only channel; v1 readers read it like UNSETTLED_ROUTED_REQUEST_WARNING
 * (request-family censoring, runRequestEvidenceCapped and comparison
 * eligibility). It must never contain another line's recognition fragment.
 */
export const AUXILIARY_PAGE_REQUESTS_BLOCKED_WARNING =
  "The page opened one or more new windows or tabs whose requests were blocked and left out of the request log, so this visit's request evidence is incomplete.";
/**
 * The in-page fingerprint observer could not read every frame it attempted.
 *
 * v2 records this as a `fingerprinting` capture loss in its quality facts, but
 * v1 has no quality block at all: its run quality is derived entirely from the
 * HTTP status and the scanner's warnings. Without this line a run whose
 * observer never executed is indistinguishable on the v1 wire from a run that
 * looked and found nothing, and the report publishes "No fingerprint-like API
 * calls observed" as an unhedged absence claim.
 */
export const FINGERPRINT_OBSERVER_CAPTURE_LOSS_WARNING =
  "The in-page fingerprint observer could not read one or more frames, so fingerprint-like API calls and heuristics for this visit are incomplete.";
/**
 * Every frame was read, but at least one could not attribute every event
 * listener to the script that registered it (fingerprint-observer@4 bounds
 * listener attribution instead of discarding the frame). Its canvas, WebGL,
 * audio and WebRTC evidence and its event counts were kept; only the
 * session-recording and input-monitoring summaries were withheld.
 *
 * The frame warning above would be false here, since the frame was read. v1
 * readers still censor the whole fingerprinting family for this line exactly
 * as they do for that one, so the published population is unchanged. It must
 * never contain the frame warning's recognition fragment.
 */
export const FINGERPRINT_LISTENER_ATTRIBUTION_LOSS_WARNING =
  "The in-page fingerprint observer read every frame but could not attribute every event listener to the script that registered it, so session-recording and input-monitoring findings for this visit are incomplete.";
/**
 * The observer could not read one or more worker realms the page's code ran
 * in: a dedicated or shared worker whose evidence could not be read in full
 * at one of the visit's evidence reads (lib/worker-fingerprint-realm.ts),
 * among them a shared worker the scanner could not hold at its main script
 * before its first statement (fingerprint-observer@10; through @9 every
 * shared worker was one).
 *
 * Independent of the two lines above, since a run can carry either beside
 * it, and neither is true of a worker: the frame line says a frame was not
 * read, and the listener line says every frame was. v1 readers censor the
 * fingerprinting family for it exactly as for them. It must never contain
 * either line's recognition fragment.
 */
export const FINGERPRINT_WORKER_REALM_CAPTURE_LOSS_WARNING =
  "The fingerprint observer could not read one or more Web Workers the page started, so fingerprint-like API calls and heuristics for this visit are incomplete.";
/**
 * The page started shared workers the scanner never reached that ended
 * within 10 ms of their creation (fingerprint-observer@10, owner call 3): a
 * line of its own, apart from the worker line above, since whether they ran
 * any code is not known, so "could not read" would say more than the scanner
 * knows. It counts them: "The page started 2 shared workers that ended within
 * 10 ms, before the fingerprint observer could reach them, so whether they ran
 * any code is not known." The words live in lib/shared-worker-ended-at-once.ts,
 * which the readers share. v1 readers still censor the fingerprinting family
 * for it exactly as for the lines above (owner call 3b), and r2 records it as
 * its own capture-loss detail.
 */
export { sharedWorkersEndedAtOnceWarning as fingerprintSharedWorkersEndedAtOnceWarning } from "./shared-worker-ended-at-once";
/**
 * Every frame was read, but at least one overflowed a canvas evidence bound:
 * more canvases than the observer tracks, more distinct characters on one
 * canvas than it keeps, or a drawn string longer than it keeps
 * (fingerprint-observer@7 withholds that frame's canvas-fingerprinting
 * summary instead of discarding the frame). Its other detections and event
 * counts were kept.
 *
 * Like the listener line, it says the frame was read, so it is emitted only
 * when every frame was, and v1 readers censor the whole fingerprinting family
 * for it exactly as for the frame line, so the published population is
 * unchanged. It must never contain another fingerprint line's recognition
 * fragment.
 */
export const FINGERPRINT_CANVAS_EVIDENCE_BOUNDED_WARNING =
  "The in-page fingerprint observer read every frame, but one or more used more canvases or drew more canvas text than it keeps, so canvas fingerprinting findings for this visit are incomplete.";
/**
 * Every frame was read, but at least one overflowed a font-measurement bound:
 * more distinct measured strings or fonts than the observer keeps, or a
 * measured string or font longer than it keeps (fingerprint-observer@7
 * withholds that frame's canvas-font summary instead of discarding the
 * frame). A recommendation widget fitting its headlines can do this with
 * ordinary text layout. Its other detections and event counts, the measured
 * call count included, were kept.
 *
 * Emitted, censored and kept apart from the other lines exactly as the
 * canvas line above is.
 */
export const FINGERPRINT_CANVAS_FONT_EVIDENCE_BOUNDED_WARNING =
  "The in-page fingerprint observer read every frame, but one or more measured more canvas text or fonts than it keeps, so canvas font fingerprinting findings for this visit are incomplete.";
/**
 * The v1 sanitizer withheld a session-recording or input-monitoring detection
 * because a script origin it named redacted to the invalid-URL marker (a
 * path-style S3 host, a bare-IP CDN, a host that is itself a public suffix, a
 * special-use suffix), which the shared detection guard refuses. Naming the
 * origin is that detection's evidence, so nothing honest is left to publish.
 *
 * r2 records the same drop as a `detector-output` capture loss with detail
 * `public-fingerprint-detections`; v1 has no quality block, so this line is
 * its only channel. v1 readers censor only the listener claim for it, not the
 * fingerprinting or detector-output family. It must never contain the
 * listener-attribution line's recognition fragment (the two share a tail).
 */
export const LISTENER_DETECTION_WITHHELD_WARNING =
  "One or more session-recording or input-monitoring detections were withheld from this report because a script origin they named has no publishable registrable domain, so session-recording and input-monitoring findings for this visit are incomplete.";
/**
 * A recognized advertising-pixel request carried a body that the scanner
 * could not read or interpret completely. v2 records the same fact in the
 * `detector-output` capture-loss ledger; v1 needs this stable warning so its
 * report reader does not turn a partial decode into a definitive absence of
 * advanced-matching fields.
 */
export const PIXEL_DECODE_CAPTURE_LOSS_WARNING =
  "One or more recognized advertising-pixel request bodies could not be read in full, so pixel event and advanced-matching detection for this visit are incomplete.";
/**
 * The scanner's end-of-visit storage read, the one v1 publishes, failed or was
 * cut at its capture bounds (a key past the key bound, or the record, key or
 * value totals reached). v1 then publishes the empty or cut list, and r2
 * records a `storage-snapshot` capture loss on the storage family at the state
 * read's phase, which censors that family. v1 has no quality block, so this
 * line is its only channel; v1 readers censor the storage family for it and
 * nothing else, so it never enters runRequestEvidenceCapped or comparison
 * eligibility. The storage read taken after the verification reload is never
 * published on v1. The one a consent-mode visit takes just before its consent
 * click is published on v1 only when the page then left the recorded site
 * before its state was kept, and the line for that departure already censors
 * storage there. Neither adds this line. It must never contain another line's
 * recognition fragment.
 */
export const STORAGE_SNAPSHOT_CAPTURE_LOSS_WARNING =
  "The scanner could not read this page's storage in full at the end of the visit, so storage evidence for this visit is incomplete.";
/**
 * Observe mode's one banner-visibility read, taken when consent verification
 * is on, did not complete: no frame could be read, a frame it could not read
 * left the result unusable, or the scan's time ran out. r2 records the
 * consent-banner detector as failed, partial or skipped with a
 * `consent-banner` detector-output loss, and withholds the consent-banner
 * claim, which the calm headline requires. v1 has no detector ledger and
 * carries no consent evidence in observe mode, so this line is its only
 * channel; v1 readers censor the consent-banner claim alone for it, as for the
 * consent modes' failure sentences (consentInteractionWarning). It must never
 * contain another line's recognition fragment.
 */
export const CONSENT_BANNER_CHECK_INCOMPLETE_WARNING =
  "The scanner could not complete its check for a visible cookie/consent banner on this page, so consent-banner findings for this visit are incomplete.";
/**
 * The scanner's search of the page for privacy-policy links stopped before it
 * covered every link: more links than it inspects, a link it could not read
 * or bound, a label cut before a match could be ruled out, or the candidate
 * bound reached with links left. A link it did not reach may be the policy,
 * so r2 records a `policy-link-candidates` detector-output loss, scoped to the
 * privacy-policy claim, which it withholds whether or not a policy was then
 * read. v1 has no quality block, so this line is its only channel; v1 readers
 * censor the privacy-policy claim alone for it. A failed load, where the
 * policy probe is withheld on purpose, adds neither. It must never contain
 * another line's recognition fragment.
 */
export const POLICY_LINK_SEARCH_INCOMPLETE_WARNING =
  "The scanner's search of this page for a privacy-policy link did not cover every link, so privacy-policy findings for this visit are incomplete.";
/**
 * The CNAME probe reached its lookup bound with first-party subdomains of the
 * page's requests left unresolved (omittedCandidateCount). One of them may be
 * a cloaked tracker, so r2 records a `cname-lookups` cap loss, scoped to the
 * cname-cloaking claim, ends the detector partial and withholds the claim,
 * also beside a cloak it found. v1 has no quality block and publishes found
 * cloaks with their own line, so this line is its only channel; v1 readers
 * censor the cname-cloaking claim alone for it. A failed lookup is a
 * different cause with its own line (CNAME_LOOKUP_FAILED_WARNING) and does not
 * add this one. It must never contain another line's recognition fragment.
 */
export const CNAME_CANDIDATES_OMITTED_WARNING =
  "The scanner looked up CNAME records for only some of the first-party subdomains this page contacted, so CNAME cloaking findings for this visit are incomplete.";
/**
 * One or more of the CNAME probe's lookups failed, or the probe itself did
 * (cnameProbeFailed). The subdomain a failed lookup was for may be a cloaked
 * tracker, so r2 records a dropped `cname-lookups` loss, scoped to the
 * cname-cloaking claim, and withholds the claim, also beside a cloak another
 * lookup found (the detector then ends partial, otherwise failed). v1 has no
 * quality block and publishes found cloaks with their own line, so this line
 * is its only channel; v1 readers censor the cname-cloaking claim alone for
 * it. Candidates left past the lookup bound are a different cause with their
 * own line; a visit can carry both. It must never contain another line's
 * recognition fragment.
 */
export const CNAME_LOOKUP_FAILED_WARNING =
  "The scanner could not complete one or more CNAME lookups for the first-party subdomains this page contacted, so CNAME cloaking findings for this visit are incomplete.";

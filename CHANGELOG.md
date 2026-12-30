# Changelog

All notable changes to Site Behavior Lab are documented here.

The format is based on [Keep a Changelog]. The project declares no stable public
API, and a release tag never declares one.

## Unreleased

- Scanner `sbl-v3.40.0` evaluates filter lists with adblock-rust 0.14.0.
  Rules that name popups together with another request type now apply to
  that type. [The review](docs/toolchain-review-2026-12-29.md) compares
  both engines on the same inputs.
- New online plans use `sbl-online/10`. An additional Do Not Track
  wording can select a different follow-up within the existing budget.
  A disclaimer about a fictional service can withhold all passages
  and remove the follow-up they would have selected. Earlier studies
  retain their own discovery and visit schedule.
- [Check a policy passage](docs/online-investigation.md#check-a-policy-passage)
  against recorded rows, challenge its scope in the tab, and reproduce
  the built-in reading through [`sbl check` or `check_claim`](docs/private-evidence.md#check-one-statement).
  Reduced copies exclude quoted text and site identifiers.
- [Passage references](docs/private-evidence.md#ask-an-assistant-to-find-a-passage)
  let a local client locate a check by study, passage and test category
  while keeping the evidence and interpretation with the investigator.
- [Controlled comparisons](research/v3-fieldwork/README.md#synthetic-interpretation-rehearsal)
  record both model errors and the limitations of automatic interpretation.
- [Scanner `sbl-v3.39.0`](docs/limitations.md#reading-a-v339-visit) masks
  additional date, phone and identifier shapes and identity-labelled paths.
  Earlier evidence stays bound to its stored bytes.

- Online reader `sbl-reader/2` separates the time of a choice, its
  confirmation, the open page, reopening and later pages. It shows
  counterexamples and outside responses without ranking privacy settings.
- Visit interpretation 5 and PDF renderer v34 expose responding hosts
  without beacon summaries, with separate limits for host-level matches.

- A refusal read on return is now reported separately from the number
  of eligible comparisons. Earlier studies reopen with their recorded
  visits and missing slots. Quotes without verifiable scope remain
  available for review with their source evidence.
- [Online investigation version 9](docs/online-investigation.md#reading-a-version-9-study)
  screens for additional policy qualifications and unvisited linked lists.
  It distinguishes confirmed empty uploads from missing content and
  accounts for overlapping page and browser-context requests.
- [Scanner `sbl-v3.38.0`](docs/limitations.md#reading-a-v338-visit) records
  redirect methods and statuses where available, checks empty upload
  evidence and recognizes additional consent wording during observation.
  During synthetic typing the literal check can reach 512 KiB per plain
  text upload. Failed reads also consume the 12 MiB visit budget.
  [Pixel route rules](docs/v3-pixel-reference.md) distinguish a request,
  a recognized event and a response. Visit interpretation 4 can cite an
  analytics response even when the comparison remains incomplete. PDF
  renderer v33 keeps each visit with its comparison limits. Use
  matching measurement versions for comparisons.
- Scanner `sbl-v3.37.0` uses a three-second wait after scrolling. It also
  checks omitted plain text uploads up to 256 KiB for literal test values
  during typing. Coverage stays partial. Use matching versions for comparisons.
  Versions 3.35 and 3.36 updated the [filters and parser pins](docs/toolchain-review-2026-12-26.md).
- Online studies distinguish context-only requests from known page and
  worker senders. They preserve short qualified policy passages and can
  verify a refusal in an eligible same-origin frame or open shadow root.
- The [December 21 sample](research/v3-fieldwork/README.md#december-21-publication-review)
  retains 22 of 28 attempted homepages. Visit interpretation 3 explains
  why a general comparison can lack a same-site analytics answer.
- Readers can [replay two dated receiver samples](research/investigation-evaluation.md#replay-the-saved-receiver-observations-offline)
  offline, compare which domains changed between paired visits and
  distinguish a federal domain registration from an observed request.
- Both live submission routes share the outer rate limit. The scanner
  configuration requests query-string redaction and disables container
  log collection. See the [dated settings review](docs/provider-review.md)
  for scope and limits.

- Investigations start with saved evidence or an observation-only plan.
  Active checks require an explicit choice. Repeated studies show
  variation across rounds and leave incomplete comparisons unknown.
- Scanner `sbl-v3.34.0` records the network cutoff, profile and randomized
  launch order. After scrolling it waits two seconds on both sides of a
  comparison. The home form now starts with Global Privacy Control off.
  A single comparison cannot establish an effect. Earlier visits keep
  their original times and evidence. See the [measurement limits](docs/limitations.md#reading-a-v334-visit).
- Readers distinguish shared Google script hosting from container evidence
  and link reviewed notices to their source visits. New policy readings
  separate qualified passages and support local text verification.
  The [validation data](https://sitebehavior.org/agents/validation.json)
  distinguish constructed messages, controlled visits and published coverage.
- The reader applies [SBL-CORR-2026-005](https://sitebehavior.org/corrections/policy-hub-reads/)
  to all 52 archived reports in the clarification, including the two
  replacement copies. It withdraws 24 unsupported company-name findings
  and identifies the hub on 28 reports already missing a usable policy
  check. No other card or stored report changed in this correction.

- Archived reports now rank the top third parties in print by recorded request
  count. The order changes on 863 of 2,058 visits, including 243 where the
  previous selection left out a busiest host. Stored reports are unchanged.

- Correction to the 1.0.0-rc.1 address-check entry. The TypeScript policy in
  `lib/ip-safety.ts` still runs. Both that policy and the WebAssembly classifier
  must allow a public address. Verus checks the Rust value functions only.

- The v3 corpus API and snapshot omit `sitesWithFingerprinting`. A complete
  network log cannot establish whether the fingerprint check finished.
  Individual recorded matches remain searchable. Site and vendor summaries
  identify when their sample includes the example.com control page.

- All 63 published revision-2 comparisons omit the network region. The
  compatibility match in corpus exports is now unknown (JSON null, empty
  CSV field), even where the stored digests agree. Lead request figures
  draw just the described visit when the request-count comparison is
  unavailable. Both visits and their original evidence remain accessible.
  Repeated-effect analysis v2 applies the same reader exclusions.

- `sbl-v3.33.0` records additional network coverage limits. Compare results
  within the same scanner version. The guarded proxy distinguishes DNS
  failures from absent names, bounds plain HTTP headers and can try another
  verified address before sending data. Older measurements stay unchanged.
- The same scanner version preserves the browser's cross-origin permission
  checks during Shields simulations, captures traffic in isolated frames
  when possible and distinguishes local upgrades from answered redirects.
  It reports coverage gaps for separate targets, aligns HTTP time offsets
  with the visit and checks bounded Blob bodies and sends before stalled
  readback. The reader identifies earlier simulated checks, flags possible
  cache reuse and withholds comparisons affected by simulated checks.
  See [measurement limits](docs/limitations.md#filtering-and-network-coverage-in-v333).
- Temporal comparisons withhold changes when the scanner's proxy
  interrupted either visit. A positive fingerprint observation survives.
  A negative gate needs an uninterrupted visit.
- The [service catalog review](docs/v3-service-labels.md) updates organization
  groupings and withdraws unsupported labels. Five published v3 reports
  receive catalog notes. Three reports have six policy name results
  withheld because older searches could miss alternate names. Six distinct
  reports are affected across both changes. Stored bytes stay unchanged.
  New readings distinguish ambiguous names, policies outside the permitted
  hosts and missing links. The private catalog drops one unrelated host.
- The [filter review](docs/filter-engine-review-2026-12-23.md) covers
  compiled regular expressions and overlapping Standard matches. Event
  streams now use XHR rules. Older filter totals and downstream page activity
  can differ. Alias labels require destination-specific filter evidence
  or a catalog match. No published v3 seed met the old ping exclusion.
- Beacon checks distinguish Google Ads field types and empty envelopes,
  flag unread collection paths, ignore common placeholders and recognize
  more pixel fields. Bare pixel requests no longer supply default events.
  Readers withhold ambiguous older labels without changing recorded JSON.
  Off-domain formats are labeled as patterns. Excess
  consent messages make coverage partial while retaining conflicting votes.
  Compare these measurements within the same scanner version.
- Blank or unverified pages, crashes and skipped checks have distinct limits.
  The v3 scanner, journeys and online investigations recognize additional
  challenge screens. Hosted studies use `sbl-online/7`. Earlier files retain
  their study versions. Hosted marker tests now include requests that load
  embedded pages. The reader checks later pages and contradictory evidence
  before summarizing refusals, separates script and event responses and
  distinguishes embedded Google Analytics traffic in policy comparisons.
  The scanner recognizes short labels on known consent
  controls without clicking them. Consent provider identification checks
  the applicability of cookies and recognizes more catalogued providers.
  Visible consent links and form buttons are recorded separately from
  controls the scanner can activate. Consent and typing checks include
  same-origin blank and blob frames. Typing checks read zlib messages,
  recover literals in broken JSON and disclose excluded search sends.
  Earlier negatives cannot rule out activity in those frames or messages.

- Private Node detector generation 30 revises consent, input, policy,
  fingerprint and pixel coverage. It retains observations across document
  replacement, marks gaps in short policy pages, tests policy PDF content
  and discloses input attempts even if a field rejected the test value.
  A frame lost before consent limits the passive phase. A document that
  disappears during the interaction limits the later phase independently.
  The previous producer identities and warning text remain readable.

- PDF renderer v26 identifies reject controls found in settings. The
  report page and Markdown use the same evidence. Renderer v25 added
  findings and incomplete checks for each visit.
  All 26 committed v3 reports gain comparison coverage and scope notes.
  Temporary shares include the expiry but omit the access address. The
  vendor explorer distinguishes group matches from individual services.

Historical reader review on 2026-12-23

- In 17 of the 26 committed v3 reports the lead footprint stops implying
  that identified owners account for all third-party domains. Across two
  reports, three visits with tracking matches but no decoded messages now
  report both observations. Shields findings distinguish simulated blocks
  from rules that matched requests left unblocked.

- One of the 26 committed v3 reports changes its contact-field finding.
  In the BBC report `20261219-288d3c6905aa34c76cc717c3a49e0a2f`, three
  groups in the lead visit carried an ambiguous Google Ads label. The
  reader withdraws the email inference. The original values were discarded.

- Corrected how the reader attributes service responses, labels hosts and
  interprets policy and comparison evidence. Of 1,029 committed historical
  reports, 1,023 have a changed finding or headline presentation. The
  gallery updates 47 headlines and four severity labels. No recorded visit,
  report ID, evidence digest or provenance sidecar changed.
- The reader now flags three reports with sparse visits that cannot
  establish the page identity. These visits no longer qualify for paired
  comparisons or ranking. The original evidence remains available.
  Additional consent hosts add 58 consent-tooling cards and revise two.
  More conservative alias and policy quote checks revise 56 policy cards.
  Two summary cards now include the recorded loss of short-lived workers.
  In 29 GPC comparisons the change card identifies the setting affected
  by missing evidence. Platform links now open only relevant rows. Pixel
  summaries identify platforms but cannot identify the exact event row.
  PageGraph imports make no claim about when a choice occurred.
- Older reports distinguish missing initiators from measured attribution
  and separate initial Shields counts from later flagged rows. A v1
  fingerprint-observer loss no longer suppresses independent checks.
  The Node v39 observation update ignores Chromium permission checks in
  the initiator join. Earlier recordings can credit the destination
  itself or omit a script. The original rows cannot be rejoined reliably.
- The Node v39 producer counts duplicate cookie keys separately and
  records coverage loss when a request hop has no publishable site
  boundary. Earlier ledgers may merge cookies. One stored visit
  (`20260814-732681c2f634d7adbe61bd041aada9d2`, baseline) has a
  net ledger count of 276 against 277 final cookies. The reader warns
  about the difference and keeps both records. V2 readers also check
  that subject domains agree with their recorded origins and identify
  visits without a recorded HTTP status.
- Retired the unused Node follow-up visits. Historical immediate-result
  validation remains available. The private capture hooks now use
  `investigation-seam@2` without the obsolete scroll callback.
- Clarified the coverage of older policy reads and of visits that ended
  before the network settled. See the [historical limits](docs/limitations.md#historical-v1v2-measurements).
- Restore opening of four saved v1 comparisons published before the pixel
  diff fields. Rebuild capped lists with the publishing locale. New temporal
  comparisons require enough information to identify the subject. A v1
  export that would silently invent visit details or discard policy or pixel
  evidence is refused. Keep the original file.

### Added

- The [investigation desk](docs/investigate.md) traces service names to
  linked notices, offers dated reviews of CDC, Medicare and Mozilla, and
  prepares questions for operators, records offices or independent review.
  Private cases preserve original studies, notes, checkpoints and retests.
  [Private evidence](docs/private-evidence.md) supports reduced and cited
  review copies. `sbl evidence-mcp` gives a local reader access to a
  selected file.
- Hosted `sbl-online/3` studies check selected script routes, cookie write
  attempts, field categories and a discovery-selected privacy signal under
  the same limits. Earlier studies retain their original bytes and scope.
- A read-only [public evidence connector](docs/public-evidence.md) and an
  [offline evaluation kit](research/investigation-evaluation.md) share
  source pointers with the website.
- [Online investigations](docs/online-investigation.md) compare tested pages,
  distinguish saved preferences from advertising commands and check which
  cookies still travel on ordinary requests. Optional repeated trials share
  the original visit limit. Each report identifies missing checks, links
  findings to observations and explains the limits of visitor advice.
  Hosted v2 and v3 results include verifiable receipts. Earlier files still open
  offline and retain their original evidence and digest.
- Investigate now answers questions about same-site analytics and
  third-party requests separately. The public domain lookup works offline.
  Published v3 scans include machine-readable findings with source digests
  and evidence paths. The original scans and archived PDF versions are unchanged.
- Local `sbl journey` runs bounded multi-page trials with fresh profiles,
  simulated browser signals and optional reviewed settings changes. Open the
  reduced case privately or run `sbl findings` offline. The
  [Mozilla study](https://sitebehavior.org/investigate/mozilla/) publishes
  three plans, 90 observed visits and a standalone verification script.
- [Investigate](https://sitebehavior.org/investigate/) reviews a saved v3
  visit in the browser. Filter the original request rows, follow a script or
  redirect, check the SHA-256 digest, compare eligible visits and export
  notes without addresses. Existing reports open the same request viewer.
- [Local recordings](docs/investigate.md#record-one-visit-locally) can pair
  script activity with request rows before and during a scroll. Profiling
  runs only through the opt-in `record` command.
- `sbl repeat` checks two later visits against one baseline and reports
  which alert rules fired twice.
- Scanner `sbl-v3.28.0` can show direct Set-Cookie rejections, same-name
  response and document write clues, and the first observed value change.
  These observations leave unknown setters unknown. Archived files retain
  their original evidence.

- The [agent guide](https://sitebehavior.org/agents/) links to a versioned
  index, Markdown summaries and machine-readable measurement rules for the
  published v3 reports. Each published report links to its summary and source JSON.
- An [offline consent rehearsal](research/v3-fieldwork/PILOT.md#rehearse-the-consent-tally-offline)
  checks how twelve synthetic cases are scored when observations or labels are uncertain.
- [Validation and reliability](https://sitebehavior.org/methodology/#validation)
  separates controlled detector results from coverage of published examples.
- [Repeatability rehearsals](research/v3-fieldwork/README.md#run-a-controlled-rehearsal)
  run three visits per site in separate browser processes and record timing,
  profile checks, failures and report hashes. The default uses local fixtures.
  In the [December 17 study](research/v3-fieldwork/README.md#december-17-2026-results),
  all three visits were comparable on 19 of 27 sites.

- The CLI and GitHub Action can check every requested visit with
  `--scope all` and `scope: all`. The default is the lead visit. SARIF
  identifies the visit behind each finding in all-visit mode and reports
  checks that could not be decided. Baseline rules compare the lead pair.
- The [health CLI](docs/production-health-monitor.md) shows gaps between
  scheduled checks even after delivery resumes.
- CI records [installed package versions and copyright file hashes](docs/supply-chain-assurance.md#exact-container-os-package-inventory)
  for reviewers of the scanner image.
- [Self-hosted scanners](docs/v3-share-retention.md) can limit new v3 shares
  to one through seven days and cap the number of live and pending shares.
  The public scanner keeps its seven-day window and no count cap.
- Restored reviewer-approved staging cleanup and signed evidence for
  [toolchain comparisons](docs/operator-evidence-capture.md#toolchain-comparisons).
  The trusted workflow and the build under test have separate identities.
- An optional [scheduled observer](docs/production-health-monitor.md) can
  detect missed GitHub checks. It requires separate setup and alert testing.
- Release and archive checks support stable 1.0.x patches and require
  qualification for the selected patch.
- A [staging comparison](docs/toolchain-epoch.md) exercises the v3 scan API.
  The toolchain report includes the estimated Chromium preload deadline.
- A [field study preflight](research/v3-fieldwork/README.md) checks which
  published visits could support calibration. The repeatability check
  accounts for failed and missing visits against a fixed plan.

### Security

- V3 reports now record nonstandard request methods as `OTHER`, remove
  more key material from addresses and replace oversized storage keys.
  Older files can retain those values and may fail `sbl verify`. Review
  them before sharing.
- Offline timestamp verification displays the time from the verified token.
  Evidence readers reject overflowing numbers. The production issuer and
  monitor check continuity against the published receipt key. Static export
  refuses index flags that hide source changes.
- Removed a historical pilot's raw capture archive from current distributions
  because screenshots can include network identifiers. Original study records
  and digests are unchanged. Older revisions and release archives retain
  their original bytes. See the [pilot review](docs/calibration-findings.md#pilot-review).
- The scan action separates Node options from scan arguments and validates
  inputs and outputs. The Worker rejects malformed path segments before
  dispatch and enforces a single bounded public-ingress decision.
- The receipt issuer reconstructs streamed evidence and checks the scope and
  deployed revision before signing. Offline verification with a trusted key
  requires signed originals.
- CI now tests and attests the exact Worker script, publishes tested images
  on a separate runner and checks both deployment records. New schema 3
  release receipts bind the immutable image reference and Worker digest.
- The scanner verifies filter assets before loading them. The production
  address module contains only the numerical classification functions.
  If verification fails, new scans fail closed and the loader retries.

- Updated the scanner image to Ubuntu's December 17 snapshot and pinned
  `login` and `passwd` to the versions that fix
  [CVE-2026-150246](https://ubuntu.com/security/notices/USN-9867-1).
- Applied 59 additional Ubuntu security updates from the December 12
  snapshot. The scanner build verifies each pinned package version after
  removing unused plugins.
- Pinned BuildKit 0.35.2 by digest, rotated the Docker caches and updated
  Buildx, Trivy and the GitHub CLI attestation verifier. CI also audits the
  dependencies used to build cargo-audit and the wasm-bindgen CLI.
- The offline investigation preflight flags the historical recorder's
  [dependency advisories](docs/supply-chain-assurance.md#offline-investigation-fixtures).

### Changed

- The December 19 sample of 26 homepages (`sbl-v3.24.0`) replaces the
  December 12 and 17 samples of 27 sites. CNN's response could not be
  verified as a page. The earlier report IDs remain in Git history.
- Scanner `sbl-v3.30.0` checks frame navigations against the parent
  document and distinguishes service-worker blocks and local responses
  from remote contacts. The scanner, online investigations and local
  journeys restrict consent readings to the top page’s cookie partition.
  Renderer `v22` refreshes previously cached PDFs while preserving the
  recorded files.
- The hosted issuer validates one bounded frame at a time and releases
  the terminal record only after checking the complete stream and
  signing it. The public readiness quota now uses a private per-store
  key and minute-specific groups.
- The scanner uses Chromium 161.0.8219.4 with Playwright 1.66.1 and Node
  26.15.1. Both image stages use Ubuntu's December 21 snapshot. The
  image build verifies the base image's Node binary against a pinned
  digest for its architecture. Older reports keep their original
  measurement identities.
  The [qualification record](docs/chromium-161-loopback/README.md)
  describes the controlled comparison and one-time staging exception.

- Scanner `sbl-v3.29.0` attributes filtering to the initiating document,
  handles supported inert replacements locally and reports more missing
  evidence in redirects, frames, service workers and beacon bodies.
  Rerun both visits with the same scanner version to compare them. Early cookie
  decisions now survive out-of-order browser events without retaining values.
- Online investigation `sbl-online/5` separates entry-page follow-ups from
  related-page results, accounts for each visit's network losses and
  checks recorded choices before treating a refusal as confirmed. Older
  studies reopen using their original scheduling rules.
- The [verification register](docs/formal-verification.md) separates active
  scanner, workspace, legacy and harness checks. The producer checks that
  each cited test or family ran in the named file.

- Scanner `sbl-v3.26.0` preserves evidence of a script checking ten
  distinct font families and requests for high-entropy client hints when
  other calls fill the log. [Capture limits](docs/limitations.md) still
  apply. Lost log entries keep coverage partial.
- If GitHub refuses a production ref read, the [observer](docs/production-health-monitor.md)
  can verify the branch through Git. This cannot clear a schedule alert.
- Scanner `sbl-v3.25.0` continues checking open shadow roots after an
  unresolved label. A busy canvas or font API can no longer fill the
  auxiliary log to the exclusion of other APIs. Both incomplete field
  discovery and lost events still limit conclusions. The report and PDF
  identify the event limit as applying to a document or worker.
- The scanner edge rejects malformed report and site history addresses
  before starting the container. Legacy JSON, provenance files and the
  archive index remain available under the JSON read quota.
- Scanner `sbl-v3.24.0` marks a lone small HTTP 200 response with cookie
  headers as unverified. Visible text alone could still be an intermediate
  message. The reader applies the same rule to earlier records and the
  index excludes these visits from measured baselines.
- Scanner `sbl-v3.23.0` checks whether a tiny, single-document response
  reached a recognizable page, observes storage in Chromium frame partitions
  and filters unrelated activity before it consumes the fingerprinting
  capture budget. Its [service catalog](docs/v3-service-labels.md) separates
  shared infrastructure from tracking services and corrects affiliate labels.
- The scheduled corpus job disables synthetic typing and consent choices
  across all visits. The publishing job checks those conditions and the exact
  source and scanner version. An older sample keeps its original settings.
- The homepage starts with one GPC-enabled visit. Compare starts with GPC
  off and shows the additional visits. Browser clients negotiate the live
  receipt format and scanner version before starting a scan.
- Permanent corpus objects now use a separate [storage prefix](docs/v3-share-retention.md).
  New uncapped shares require a completion record even on the writing
  container. Scan admission checks quota before redeeming a challenge.
- The [independent observer](docs/production-health-monitor.md) can check a
  rotating report file directly and record when each signal was acknowledged.
- Hosted scans observe banners without clicking. Typing now requires an
  explicit choice. Review the page, settings, possible retry and sharing
  window before starting a new visit. Reading a saved report is separate.
  The CLI and Action no longer accept `consent-accept` or `consent-reject`
  as comparison options. Use a permitted local `sbl journey` plan with
  `--allow-choices` for an explicit choice.
- Scanner `sbl-v3.22.0` records limits on finding fields and attempts up to
  six per visit. A confirmed transmission remains visible with incomplete
  coverage. The strict `keystrokes` rule requires an exercised field.
  Under the Action's default rules a page with no eligible field could
  pass in 1.0.0. That skip now gives insufficient evidence (exit 3).
  Use `keystrokes-if-present` to permit an eligible no-field skip.
  An unfinished scroll or unverified page can also prevent a pass.
- Saved comparisons check the requested and final pages, order, settings
  and method. The CLI and Action support an explicit staging pair, a
  public comparison scenario and named typing checks on marked fields.
  A baseline from another host now gives exit 3 unless the intended
  pair is declared with `--map-pages` or the Action's `mapped-baseline-page`.
- The methodology opens with a short guide and a worked example. The
  technical reference and links to earlier methods remain available.
- The corpus separates complete, partial and untested visits. Reports
  describe first-party analytics request patterns and policy excerpts
  without inferring server behavior or policy compliance.
- Updated the measurement engine to adblock-rust 0.13.7 with destination
  filtering (`$to=`) and embedded suffix data from psl 2.1.277. The
  rebuilt WebAssembly uses a fixed Cargo path.
- The December 17 Brave snapshot changed 19 of 31 filter lists relative to
  December 12. Earlier reports keep their recorded list identities.
- Updated tldts to 7.6.8 in the scanner and offline investigation
  environment. Historical reports retain their original identities.
  [Worker timing tests](docs/toolchain-epoch.md#browser-qualification)
  ruled out Playwright 1.66.0. That update retained Playwright 1.65.1
  with Chromium 159.0.8154.6 until the Chromium 161 upgrade above.
- Updated undici to 8.14.1 for policy PDF requests. That update introduced
  `policy-text-cross-check@15` and `node-detectors-v28` for Node calibration.
  The public v3 scanner uses its own policy detector.

### Fixed

- Node policy detector `policy-text-cross-check@16` in `node-detectors-v29`
  recognizes multiword service names separated by PDF text items or HTML
  whitespace. Older negative results for those names are now shown as
  unknown. This changed the policy card in 168 of 1,029 committed reports
  at `37cc0fc6`. Original report bytes and positive matches are unchanged.
  Detector findings cannot be compared across this change.
- The investigation desk keeps its leave warning until the investigator
  confirms the evidence file was saved. Clearing returns keyboard focus
  to the website field. A lost case-creation reply now directs the
  investigator to check Cases before trying again.
- `sbl-v3.32.0` waits through the last sample for short policies, checks
  for selection pages and proxy refusals, and recognizes more French
  and combined privacy and cookie titles. It also keeps an active service
  worker eligible while an update waits. Rerun both visits on the same
  scanner version to compare policy coverage or per-script counts.
- Current JSON, web and print readers withhold unsupported policy
  highlights and flag older Zaraz requests that could lack a decoded
  group. The published files remain byte-verifiable. A CNAME target
  rotation within the same service and registrable domain now appears in
  comparison notes. A new alias, service or domain still raises an alert.
- Online studies (`sbl-online/6`) preserve independent observations
  alongside incomplete Clarity and Zaraz fields. Older notice
  identifications cannot support new missing-name claims. Retests
  distinguish an incomplete document from a missing one and keep
  recorded dates. More scan errors warn when retrying could visit
  the site again. A matching receipt that appears expired on the
  device suggests checking the clock and still opens no links.
- Scanner `sbl-v3.31.0` checks the identity and stability of a linked policy,
  checks nested Zaraz fields, marks opaque Clarity payloads incomplete and
  attributes service worker responses using the requesting client. Rerun
  both visits on the same scanner version for a comparison.
- A plain HTTP typing attempt can reach the scanner’s proxy and stop there.
  From `sbl-v3.31.0`, a final HTTP destination needs a recorded response
  before the typing test counts a transmission. Older reports remain
  verifiable. Readers withhold ambiguous matches at affected hosts.
  All 78 visits in the 26 published reports skipped typing. The sample
  cannot show how often this ambiguity occurs.
- Of 26 published v3 reports, four have short policy reads without a settling
  check (The Guardian, Healthline, Khan Academy and Project Gutenberg). The
  reader withholds these cross-checks, including 40 unmatched service names
  across the first three. One further report (EFF) read a topic page at
  `/issues/privacy`. The reader withholds that policy check as well.
  The web report marks empty event and contact-field lists as “Not fully
  read” in five incomplete GA4 groups across NPR, WebMD and Creative
  Commons. The PDF lists only the lead visit’s groups, so two rows change
  there (WebMD and Creative Commons). No published v3 report contained
  a Clarity or Zaraz group. Recorded reports and their digests remain intact.
- The investigation desk counts cookies with an explicit expiry even when
  the lifetime rounds to zero. This affects 128 cookie records in 37 visits
  across 14 published reports. Coverage limits still apply.
- Online studies distinguish unverified notices from missing service names
  and inconclusive cookie matches from mismatches. Watch alerts detect
  changed tracking delegations and policy names even when totals agree.
  Retests flag a different scanner build.
- Online investigations warn before leaving unsaved evidence when the
  browser allows it. A confirmed refusal for lack of a browser slot can
  restore the start allowance. The attempt limit stays in force. Scan
  errors distinguish clock differences and failures after a visit.
- The private case verifier can explicitly check a mix of signed and unsigned
  inputs. Workspace recovery distinguishes uncertain writes from confirmed
  saves. Report cleanup retains malformed reservations for review and
  reports a failed pass. Routine failure logs omit untrusted error text.
- The reader withholds consent judgments based on OneTrust or Cookiebot
  states recorded before `sbl-v3.30.0` and mixed Google Consent Mode
  signals recorded before `sbl-v3.29.0`. This affects eight visits in
  four of the 26 December 19 reports. Earlier typing summaries retain
  their original counting rules. Failed marker-bearing requests limit
  negative results.
- PDF capacity failures return a retryable response. Idle renderers yield
  to scans. Interrupted index cleanup retains its recovery record, and a
  failed inventory no longer skips a batch of expired reports.
- Expiring public shares stay out of search until completion. Cleanup
  shares one bounded object inventory across a pass. Health exposes
  cleanup failures and the estimated browser preload window.
- Report reopening checks comparison and request evidence. Local print and
  server PDFs use the same finding suppression rules. The saved-report
  digest refers to the served JSON. The PDF source header distinguishes
  filesystem cache hits from R2.
- The investigation desk explains when the browser cannot check a signed
  file. An investigation requiring a signature stops before submission if
  verification is unavailable.
- CLI compilation publishes complete, content-addressed output. Flag
  parsing, mapped-host diffs, SARIF and browser imports handle previously
  ambiguous inputs.

- Scanner `sbl-v3.27.0` counts only Client Hints calls that request a
  recognized high-entropy hint when identifying the scripts and realms
  behind that finding. Earlier reports retain their original JSON. The
  reader and SARIF omit those earlier script and realm attributions
  because the counts combined all Client Hints calls. This affects
  42 visits in 17 of the 26 December 19 reports.
- Fingerprinting rows in reports and SARIF distinguish matches from API
  calls. For example, a single canvas font match can include many recorded
  `measureText` calls. [How to read the counts](docs/limitations.md).
- Rechecked the 27 examples collected on December 17 by `sbl-v3.15.0`
  against their original manifest. All 81 visits retain their original evidence. The
  updated print template changes the text of all 27 reports, and the CLI
  Markdown changes for 16. The template distinguishes the public JSON
  digest from the redacted source digest. The verifier identifies whether
  an expected digest matched the file bytes, canonical JSON or both.
- Eight of those 27 reports have different reader highlights, including
  six with revised fingerprinting warnings. The CLI, SARIF and reader now
  apply the same elevated-signal test. Two reports include catalog corrections
  for NPR and USA Today. Seven visits in three reports omit historical
  consent judgments that cannot be reconstructed.
- All three CNN visits in that sample retain a single 641-byte response
  without proof of page content. Readers withhold absence claims. Rebuilding
  the derived index changed measured baselines from 18 to 17. Nine had
  partial network logs and one had an unverified page. The median third-party
  domain count remained zero.
- JSON comparisons now withhold unsupported deltas and lists. A partial
  count of zero is unknown. The public report page shares repeated evidence
  across rows without changing the JSON projection.
- The Worker answers retired job paths before reading or charging for
  reports. Regional responses and PDF generation have time and byte limits.
  CI verifies the Trivy download and executable once per job.

- Invalid scan settings and ambiguous JSON are rejected. The web client
  checks the reply against its request, report digest, paths and expiry.
  Stopping the wait leaves the save outcome uncertain. New uncapped shares
  require a confirmed recovery record before returning a link. The link
  keeps the same deadline if a replacement scanner starts with an empty
  index.
- Keyboard navigation reaches the scanner and wide evidence tables.
  First-party-only request logs open with their rows visible. A withheld
  comparison points to its explanation.
- Scanner `sbl-v3.21.0` checks the surrounding text before acting on a generic
  consent choice. Unrelated links no longer authorize a click. A truncated
  control search leaves consent coverage partial.
- Consent and typing checks now cover inline `srcdoc` frames with a verified
  origin. The typing test also recognizes multi-line search controls and
  search hints in field names such as `search_query`.
- Seven analytics integrations now check URL-encoded form bodies. Unreadable
  bodies leave coverage partial and preserve independently observed URL fields.
- Reports keep unattributed domains visible without linking them to empty
  vendor lookups. Vendor filters accept “Meta Pixel” and “Google Ads”.
- Report verification checks WebSocket typing findings against outbound
  frame counts for scanners with a shared recording cutoff.
- Scanner `sbl-v3.20.0` checks gzip data in binary WebSocket messages for
  the typing test value. It prioritizes a visible first-layer consent choice
  over a separate settings link, including when the banner is in a frame.
- The directory separates CNAME matches on complete and partial visits.
  Repeatability pilot plans now exclude sites used during development.
- Scanner `sbl-v3.19.0` skips disabled, inert and transparent controls.
  A confirmed transmission stays visible even when the field immediately
  clears itself. The typing result remains partial in that case.
- The scanner recognizes populated GA4 contact fields in event parameters
  and user properties, plus Google Ads remarketing and user list requests.
  Reports distinguish blocked attempts from an empty request log. Existing
  report files and counts stay unchanged.
- Scanner `sbl-v3.18.0` excludes browser permission checks from analytics
  counts while retaining network and typing evidence. It rejects lookalike
  paths and empty batches. Unreadable messages at recognized endpoints
  keep coverage partial. Saved reports retain their original results.
- Reports link to public scan history and explain when comparison is
  available. The directory identifies which network logs enter the median.
- Scanner `sbl-v3.17.0` keeps queued requests visible when service worker
  interception can be ruled out. Delivery remains unconfirmed without
  separate evidence. An uncertain redirect destination no longer hides
  the earlier server response or receives credit for it.
- Scanner `sbl-v3.16.0` records service worker startup scripts and checks
  worker requests against a second browser log. It also records shared
  worker traffic after attachment. Shared workers keep request and
  WebSocket coverage partial because their earliest activity can be missed.
- Scanner `sbl-v3.15.0` checks WebSocket opening URLs separately from outgoing
  messages. It excludes Google Ads library downloads and Adobe preflight
  requests from event counts and recognizes Adobe Edge collection messages.
  Comparisons across scanner versions remain withheld.
- Reports flag requests where the final server's receipt is uncertain.
  Historical counts stay unchanged. The research pilot excludes visits with
  contradictory durations or phase timings from repeatability estimates.
- Scanner `sbl-v3.14.0` reads Meta Pixel multipart contact fields and ignores
  contact parameters embedded in links in those forms. The typing test recognizes
  SHA-256 hashes sent as Base64 or URL-safe Base64 values in JSON and forms.
  Comparisons across scanner versions remain withheld.
- Developer mode can show all recorded hosts and initiators for a matched rule.
  The pilot planner rejects unsupported URLs before creating a plan.
- Scanner `sbl-v3.13.0` checks Base64 messages in JSON strings and multipart
  text fields. It distinguishes TikTok Pixel events from unrelated settings
  requests and recognizes contact fields in Amplitude and Segment profiles.
  Comparisons across scanner versions remain withheld.
- Report verification rejects successful visits with error responses and
  contradictory first-party classifications. A failed subresource alone
  does not invalidate a successful page load.
- Fingerprinting warnings give a missing event count only when the scanner
  recorded how many events it dropped. Research coverage excludes visits
  that could not be tied to a single document.
- Scanner `sbl-v3.12.0` checks Base64 values in query strings and form
  fields. It recognizes contact data in Mixpanel and PostHog profile
  updates and ignores empty contact fields, including blank Adobe identity
  entries. Comparisons across scanner versions remain withheld.
- Verification rejects analytics groups with impossible request counts
  or unknown identifier categories. Results keep independently supported
  findings when another group lacks usable evidence.
- Public summaries qualify counts when capture is incomplete and
  distinguish a failed typing attempt from a test that never ran.
- The repeatability pilot retains visits that land on another site in
  the attempt log and excludes them from the comparison.
- Scanner `sbl-v3.11.0` reads Mixpanel form fields in any order and checks
  tracking aliases seen only in WebSocket traffic. Incomplete beacon
  decoding no longer supports a clean contact-data check or a claim that
  a contact field is new. Comparisons across scanner versions are withheld.
- The visit timeline and request initiators now count tracking redirects
  consistently with the summary. PDF service totals and table counts
  show lower bounds when the visit captured only part of the traffic.
- Report verification checks tracking, alias and analytics endpoint totals
  from `sbl-v3.4.0` onward. From `sbl-v3.6.0`, it also checks consent
  judgments against recorded signals and requires a tested field for a
  complete typing result.
- Scanner `sbl-v3.10.0` marks typing checks partial when a capture limit
  prevents confirming a Base64 message, a send falls beyond the WebSocket
  connection limit or an incomplete payload coincides with an unresolved
  alias. SARIF reports these gaps, and confirmed transmissions still count.
- Verification rejects contradictory cookie lifetimes, sources or phases
  in saved reports from `sbl-v3.4.0` onward. The production scan check
  also verifies which build and scanner version generated the fresh report.
- Scanner `sbl-v3.9.0` reads each visit's own cookie jar, keeps partition
  keys and tracks when each cookie first appeared. Consent checks exclude
  cookies from other partitions. Comparisons across this change are withheld.
  Earlier scanners, including the version in 1.0.0, did not record partition
  keys. A recorded zero for partitioned cookies cannot establish absence.
- A browser command that stalls after a page loads no longer erases the
  recorded status and requests at the visit deadline. The visit still
  shows a timeout and remains ineligible for comparison.
- Report reads and cleanup agree on expiry times with time-zone offsets.
  Share links that expire during rendering also withhold the report and
  its page metadata.
- New scans and unlisted share reads can proceed while the published
  catalog initializes. Catalog queries still wait for the index.
- Scanner `sbl-v3.8.0` checks that generic consent controls belong to a
  consent banner or its settings panel before activating them. Comparisons
  across this measurement change remain unavailable.
- Report readers check service names, owners and counts against the recorded
  visits. History, browser reports, Markdown and PDF now distinguish partial
  filtering evidence from a complete request count.
- Shields visits flag redirected subresources that matched a blocking rule
  but have no recorded block.

- A retired public report stays hidden if the scanner cannot verify the
  shared catalog. Site history distinguishes an outage from zero visits.
- Browser setup and cleanup respect scan cancellation. Late browser
  resources are released, including partially attached worker sessions.
- Cleanup resumes across bounded passes so expired shares beyond the
  first 2,000 leases can be removed even after a local index restart.
- Production checks verify the active v3 store and seven-day share policy,
  compare saved results with the original scan, and read the expected
  site and report ID from PDF exports.
- Scanner `sbl-v3.7.0` uses one cutoff for the request log, typing
  findings, beacons and WebSocket observations. A later response during
  alias resolution cannot change just the typing result.
  A matching HTTP request or WebSocket frame counts once. An HTTP
  match needs evidence of transmission. A policy must name the service
  itself, and the scanner retains each unmatched name.
- Scanners through `sbl-v3.6.0`, including release 1.0.0, could save
  skipped frames or consent timeouts as complete checks and timed-out
  policy searches as missing links. The reader now marks those absences
  unknown and qualifies consent searches through `sbl-v3.20.0` for
  unrecorded limits. Recheck with a current scanner. The new warnings
  affect all 27 December 12 reports (26 for consent, six for policy)
  and 25 of 27 December 17 reports (consent only). The December 19
  sample is unaffected. Renderer `v29` refreshes earlier PDFs.
- Saved-report comparisons check the measured destination, requested GPC
  signal, consent action and coverage before reporting changes. The
  reader and verifier check visit totals against retained observations
  under the applicable counting rules.
- Scanner `sbl-v3.6.0` checks final pages and interaction settings before
  comparing visits. GPC comparisons use both navigation headers and a page
  reading. Consent comparisons require an observed click and consistent
  signals. Totals can include activity before a choice.
- A busy page can finish answering the original GPC check while the
  scanner reads the page text. The scanner still samples once and
  withholds the comparison if the answer is missing or inconsistent.
- Storage sizes use UTF-8 for local and session values. Database and cache
  names carry no size. Script write attempts no longer identify a stored
  cookie's source. Font checks count distinct primary families per script
  and execution context.
- Incomplete request bodies and outgoing frames can now mark typing or
  beacon coverage partial. A redirect no longer transfers an earlier
  request's GPC header to a different destination.
- Scanner `sbl-v3.6.0` checks the final scroll position with Chromium.
  A page can acknowledge a scroll command without moving. A timeout,
  error or unverified endpoint leaves the scroll partial and rules out
  comparisons in reports, history and repeatability checks. The optional
  `scrollTimeoutAt` field names the last wait when a scroll times out.
- A shared proxy failure marks affected coverage partial without assigning
  a loss count to each visit. The report, CLI summary and PDF hide ambiguous
  counts in three of the 27 published v3 examples. The original JSON and
  manifest stay intact. See [recording gaps](docs/limitations.md#gaps-in-a-v3-recording).
- Cancelling a scan during startup releases its slot while other callers
  can still finish the shared initialization.
- Report tabs remember taps and keyboard choices made while the page
  scripts load. Concurrent PDF requests for the same stored report share
  the cache lookup and rendering work.
- Narrowed the Brave-list comparison wording on 254 of 1,029 historical
  reports. The selected metrics were unchanged, but 115 pairs had different
  request totals and 114 recorded direct blocks. The stored reports,
  calculations and approved caution are unchanged.
- The calibration pilot check now rejects leftover tasks or later evidence
  when both the frame and its carrier are missing.
- The production monitor measures rollout time from the protected push.
  A promotion hold no longer consumes the rollout window, and rerunning
  CI cannot extend it.
- The status page marks the historical v1/v2 benchmark as archived. The
  eight-day freshness checks still apply to v3 scans and Brave filter lists.
- The [first corpus request](docs/corpus-startup.md) rebuilds the SQLite
  index in bounded batches. An incomplete load returns 503 and can recover
  on a later request without publishing partial totals.
- Evidence review links omit unlisted report details. Local web data and
  the example CLI report stay out of Git and container build contexts.
- The scanner configuration disables automatic Worker invocation logs while
  keeping application diagnostics. The [provider review](docs/provider-review.md)
  records the deployed settings and the checks needed after promotion.
- The offline investigation runner can resume interrupted evidence deletion
  after checking the case owner and the recorded evidence digests.

## [1.0.0] - 2026-12-12

The date above records the declaration. The release workflow created
the protected tag `v1.0.0` on 2026-12-12 UTC. See the
[archived receipt](docs/release-receipts/1.0.0/release-receipt.json)
and [release status](RELEASE.md#current-release-state).

### Fixed

- The [status page](https://sitebehavior.org/status/) separates published v3
  scans from the historical v1/v2 benchmark. The browser checks the Pages
  revision and v3 manifest. Every site must have a recent measurement for
  the whole sample to show as current.
- The December 12 Brave filter snapshot updates 24 of 31 source lists.
  Earlier measurements retain their original identities and rule digests.
- Historical site profiles now link to the latest v3 example when the
  scanner records a www alias such as `www.gov.uk`.
- The typing test recognizes percent-escaped test values and values inside
  complete Base64 messages. It separates Chromium's binary WebSocket transport
  encoding from the bytes sent by the page. The advertising event decoder
  rejects lookalike paths and recognizes a bounded first-party Meta form.
  These changes advance the scanner to `sbl-v3.5.0`. Comparisons across the
  detector change are withheld.
- The private runner sends raw evidence bytes to the case handler, verifies the
  receipts and preserves recording limits in the viewer. An incomplete capture
  cannot count as a usable baseline. The hosted workspace remains closed.
- Production health failures identify the affected read, elapsed time and
  whether the probe was waiting for headers or reading the body. Formal test
  reporting now shares one event stream with the test count checks.

### Added

- The [December 12 v3 sample](docs/post-rc1-checks.md#public-examples)
  covers 27 of 28 attempted homepages with `sbl-v3.5.0`. Twenty baseline
  visits had complete network coverage. Seven were partial.
- The [offline investigation rehearsal](docs/post-rc1-checks.md#what-the-offline-rehearsal-checks)
  checks the frozen visit plan, replays recorded evidence and tests recovery
  from lost deletion responses in a disposable store. The fixture preflight
  checks local image digests and package bytes before a run.
- An independent [production health check](scripts/check-production-health.mjs)
  compares public revisions with the production branch, checks scanner and
  corpus health, and reports gaps in scheduled checks. It submits no scan
  and distinguishes failures from observations it could not verify.
- [Local v3 detector and repeatability checks](docs/post-rc1-checks.md) cover
  known messages, fresh browser visits, deliberately changing responses and
  missing evidence. Field accuracy and repeatability remain unmeasured.

## [1.0.0-rc.1] - 2026-11-24

This release candidate passed the nine required
[`investigative-v1` checks](docs/v1-release-qualification.md). The date above
records its declaration. The release workflow created the protected tag
`v1.0.0-rc.1` on 2026-12-12 UTC.
See the [archived receipt](docs/release-receipts/1.0.0-rc.1/release-receipt.json)
and [release status](RELEASE.md#current-release-state).

The owner-only investigation workspace remains a separate milestone before
1.0.0. The public API remains provisional and npm publication stays disabled.
Detector calibration and A/A repeatability are deferred to 1.1.0. This release
makes no accuracy or detector error rate claims. The v1 report contract remains
frozen, and v2/r1 and v2/r2 remain byte-immutable.

### Landed after the declaration

#### Fixed

- R2 uploads now set the byte count before signing JSON and binary report
  writes. This prevents HTTP 411 when Next.js streams a v3 report upload.

#### Changed

- Retried v3 visits start with fresh alias and policy lookups. Comparison reports distinguish measured zeros from missing coverage across the web, print, PDF and CLI. The public disclosure describes retries and v3 retention.
- CI now compares controlled visits with server observations, checks previously published seed IDs and rehearses v1 qualification. The release workflow defaults to rehearsal and checks signed CI artifacts, production and health evidence before signing. Publishing still requires the protected tag job.

- **v3 is now the default live scan path across the site, monitors, smoke tests, and weekly refresh:** the homepage scan workbench (`#scan`) submits directly to `POST /api/v3/scan` and renders the interactive v3 report viewer inline with shareable `/v3/reports/<id>` permalinks; local Chromium smoke (`test:smoke`), deployed scanner smoke (`test:smoke:scanner`), Docker runtime/R2 smoke (`test:smoke:docker`), and hourly `Production Health` (`test:smoke:production-v3-synthetic`) all exercise the live v3 scan-to-persist-to-HTML-and-PDF flow; weekly corpus refreshes run through `.github/workflows/seed-v3-corpus.yml` into `public/v3/` while keeping `public/reports/` and `public/corpus-stats.json` intact as read-only historical evidence.
- **Release contract and formal-verification gate aligned to shipped code:** updated `docs/compatibility-promise.md` (with refreshed digest in `RELEASE_READINESS.json`), `RELEASE_READINESS.json`, `scripts/v1-release-contract.mjs`, and `docs/formal-verification.md` to cover the 12 active formal verification suites (shared trust-kernel/IP-safety/harness, historical archive readers/consistency, and investigation suites), dropping the 9 suites that verified retired v1/v2 live-scan producers.
- **README corrected for the v3 default visit and for anchoring:** the README said a live scan's default visit does not scroll, while `lib/v3/scanner/index.ts` and `app/api/v3/scan/route.ts` run the bounded scroll phase unless `scrollCheck` is `false`. It now says so, lists `scrollCheck`, `activeInputProbe` and `policyCheck` in the API body, states what a v3 report records in `provenance`, names `lib/v3/entity-catalog.ts` as the v3 catalog, and says a maintainer anchors the transparency log by hand since the weekly proposal workflow was removed in `2bffb6d1`. It gains a quick start and sections for the `sbl` command line and the composite Action, which no document described.
- **Documents no longer describe removed workflows as running:** seventeen documents under `docs/`, `specs/` and `RELEASE.md` named workflows deleted in `2bffb6d1` and `90e4556b` in the present tense, among them the daily scanner-fidelity run in `docs/operations.md`, the hosted TLC run in `specs/README.md`, and two evidence workflows that `docs/v1-release-qualification.md` said "remain as an operations check". Each now says the workflow was removed and names the commit. `docs/operations.md` lists the three workflows that still run on a schedule.
- **Methodology page and coverage boundary rewritten for the v3 scanner:** `/methodology/` described every new scan as a visit that "does not scroll, click, or log in", in a UTC timezone, with Service Workers blocked and no WebSocket, IndexedDB or Cache Storage evidence. That is the v1 and v2 scanner, which no longer runs scans. The page now describes a v3 visit first (its conditions, its five phases, what a report records, comparison visits, Brave Shields visits, redaction and retention) and keeps the historical scanner's description under headings that say which reports it applies to; the `#comparisons`, `#corpus`, `#trust-boundaries`, `#detector-calibration` and `#schema-errata` anchors are unchanged. The catalog page's coverage boundary now says it was written for the v1 and v2 scanner and lists first the five entries a v3 report differs on (scrolling, initiator call stacks, response-header facts, redirect chains, and in-page client hints), each with what a v3 report records instead.
- **Public text corrected against the v3 scanner:** the methodology page no longer lists screen and hardware properties among the observed fingerprinting surfaces, says which eight of the seventeen named beacon protocols are also decoded at a first-party host, says request bodies over 64,000 bytes are not checked, says a refusal the scanner does not recognize can appear as an HTTP error or an ordinary page, and names both scanner versions before which results are withheld. The catalog now lists seven entries a v3 report differs on, not five: a v3 visit lets Service Workers run, which the cross-realm canvas entry says never happens, and reports as a refusal only a challenge page it recognizes. The README describes the v3 visit where it described the older one, names only API routes that exist, and says a maintainer can anchor the transparency log by hand and commit the result, not that one does. The older scanner SARIF rule names each withheld result beside the version before which it is withheld. The home page example hint says aliased subdomain instead of cloaked tracker.
- **Public text no longer says retired job features run:** the privacy and methodology pages, the footer caveat on every page and the printed report, the README, `.env.example`, and documents under `docs/` (among them `limitations.md`, `deployment-topology.md`, `runtime-boundaries.md`, `encrypted-watches.md`, `scan-job-model.md`, `operations.md`, `configuration.md` and three deployment runbooks) described restart-safe jobs and their retries, encrypted scheduled rescans, container sharding, the async job queue and the tab recovery record as running, kept, or implemented behind flags. `ac24536e` retired `POST /api/scan`, `/api/scans` and the private Node routes that restart-safe jobs and scheduled rescans ran through, and `efbfcc14` removed the last code that wrote the tab recovery record. Each passage now says so and keeps its description in the past tense or as the design record. The privacy page also says the scanner access key goes only with the scan request, and still says a stored watch can be read or deleted with its capability. `docs/runtime-boundaries.md` no longer says the seam setting test runs in the unit tests. `lib/retired-scan-api.test.ts` now fails if any route, rewrite or middleware could answer the private Node paths, if restart-safe admission or a durable job commit is reached outside the known paths, if watch read or delete starts to check the feature flag, if the recovery record writers or the status and cancel senders gain a live caller, or if a live file builds an access key header by hand.
- **Guards tightened:** `lib/docs-workflow-references.test.ts` checks every mention of a removed workflow, not one per file. `lib/v3-coverage-boundary-differences.test.ts` ties each number on the v3 methodology page to its noun, and each listed fingerprinting surface and beacon protocol to the code that handles it. `scripts/calibration-cname-reference-lib.test.mjs` runs in the tail of `npm run test:unit`.

#### Removed

- **Retired legacy v1/v2 live-scan producers and workflows:** `POST /api/scan` now returns HTTP `410 Gone` JSON pointing callers to `POST /api/v3/scan` at both the Cloudflare Worker edge and the Next.js route; removed `/api/scans/[id]`, internal `/api/internal/durable-scans/*` routes, `.github/workflows/scan-featured.yml`, legacy featured-scan scripts, dormant scheduled-rescan UI panels, `"Inspect this connection"`, `"Check after scrolling"`, and exclusively retired v1/v2 live-scan producer modules (`lib/scan-api.ts`, `lib/scan-jobs.ts`, `lib/scan-gate.ts`, `lib/durable-scan-job-node.ts`, `lib/encrypted-watch-client.ts`, `lib/scan-report-v2-emission.ts`, and obsolete tests). All historical committed reports under `public/reports/`, permalinks (`/reports/[id]/`), offline verification (`npm run verify:report`), transparency log, and corrections ledger remain intact.
- **Dead "Maintainer scan" button:** the homepage linked to `actions/workflows/scan.yml`, which was deleted in `2bffb6d1` and answered 404. The button, `SCAN_WORKFLOW_URL`, and the `NEXT_PUBLIC_SITE_BEHAVIOR_LAB_GITHUB_REPOSITORY` build variable that only it read are gone.

#### Added

- **Restored tested release-receipt archival workflow:** restored `.github/workflows/archive-release-receipt.yml` with behavioral test coverage (`lib/archive-release-receipt.test.ts`) verifying strict `release.yml` run validation, unambiguous version-named artifact matching, JSON/SHA-256 verification, and PR-only proposal onto `automation/release-receipt-<version>`.
- **Site Behavior Lab v3 scanner and report schema (`ScanReportV3`):** concurrent CDP multi-arm browser scanning (`baseline`, `shields-standard`, `shields-aggressive`, `gpc`, `consent-reject`), detailed rule-attributed `adblock-wasm`, 187-entity global tracker catalog (`US`/`EU`/`UK`/`APAC`/`CN`/`RU`/`LATAM`), 18-protocol beacon and server-side tagging (`sGTM` / Meta CAPI / Google Consent Mode v2) decoder, parallel DNS CNAME uncloaking, 11-kind fingerprinting and DOM-replay probe, Shadow DOM / gzip / WebSocket keystroke exfiltration auditing, 2-layer CMP dark-pattern scoring, and multilingual privacy-policy disclosure matching.
- **v3 storage, APIs, and corpus seeding:** Cloudflare D1 HTTP REST and local `node:sqlite` corpus index (`lib/v3/storage/report-index.ts`), O(1) R2 / layered read-through blob storage (`lib/v3/storage/blob-store.ts`), cold-start SHA-verified hydration of curated redacted public seed scans under `public/v3/`, Cloudflare Browser Rendering offloaded PDF generation, HMAC-signed regional worker dispatch, temporal regression diffs with comparability guards, v3 REST endpoints (`/api/v3/*`), and a weekly scheduled seeding workflow (`.github/workflows/seed-v3-corpus.yml`).
- **v3 web UI:** unified live cross-origin Turnstile-gated scanner on the homepage, layered report viewer (`/v3/reports/[id]`) with Developer Mode and SVG causality graph, reverse vendor catalog and block-impact simulator (`/v3/catalog/`), and site history timeline with temporal regression diffs (`/v3/sites/[domain]`).
- **Standalone CLI (`sbl`) and CI Action:** `bin/sbl.mjs` (`scan`, `diff`, `verify`, `catalog`) with SARIF 2.1.0 output and `--fail-on` policy gates, plus composite GitHub Action (`action.yml`).
- **Guard for workflow names in documents:** `lib/docs-workflow-references.test.ts` fails when a Markdown file at the repository root, under `docs/` or under `specs/` names a workflow that does not exist without saying it was removed, and when a workflow it lists as removed exists again.
- **Guard tying the published v3 description to the v3 scanner:** `lib/v3/coverage-boundary-differences.ts` records each coverage-boundary entry the v3 scanner differs on, with the scanner source text that makes its note true. `lib/v3-coverage-boundary-differences.test.ts` fails when a note cites text the scanner no longer contains, when the v3 scanner starts to instrument a surface the boundary lists as unmeasured without a note, and when a number the methodology page states for a v3 visit (viewports, default locale and timezone, time limits, scroll steps, field and recording caps, comparison limits) is no longer the scanner's.
- **Guard for the toolchain versions the README states:** `lib/readme-truth-contract.test.ts` fails when a Node.js or npm version in the README is not the one `package.json` pins. Only `CONTRIBUTING.md` was held to the pin before.

#### Security & Infrastructure

- Replaced the unverified TypeScript CIDR blocklist with the live Verus-verified `trust-kernel` WASM IP safety check (79% smaller binary), fixed pre-Turnstile global DoS rate accounting and container shard capacity caps, separated `investigation/` tests into `.github/workflows/investigation.yml`, removed retired legacy ceremony workflows, and updated `actions/create-github-app-token` to `v3.4.0`.
- Dependabot ignores `adblock` in `tools/adblock-wasm`. It is a measurement pin that moves only with a WASM rebuild, so a lockfile-only bump arrived red (#298) and closing a grouped pull request did not stop the proposal.
- PageGraph import refuses a GraphML file whose XML comment is never closed or is nested inside another (`PAGEGRAPH_MALFORMED_COMMENT_REFUSAL`). One pass of comment removal turned `<!-<!-- x -->- <edge .../> -->` into a standing `<!-- <edge .../> -->`, and the element patterns read the edge inside it: the legacy reader returned six requests for a capture of five, against the parser's own rule that a comment can neither hide a record nor invent one. Removing until nothing changed would have hidden records instead, so the file is refused, as an XML parser refuses it (CodeQL `js/incomplete-multi-character-sanitization`, alert 45).
- `scripts/calibration-cname-reference-lib.mjs` no longer backtracks exponentially on a long dotted tracker-source row that ends in a stray character: 28 labels took four seconds and each two further labels quadrupled it. The pattern is replaced by an equivalent one, so the rows it accepts are unchanged (CodeQL `js/redos`, alert 4).
- `serde_json` in `tools/adblock-wasm/Cargo.lock` moves from 1.0.150 to 1.0.157, and the vendored WASM is rebuilt from the new lock (`sbl_adblock_wasm_bg.wasm` `d18598ff` to `3991bc4b`, 2,015,326 to 2,014,955 bytes; the other three vendored files are byte-identical to the outgoing ones). `cargo audit` in the supply-chain gate refused the outgoing lock on RUSTSEC-2026-0649 and RUSTSEC-2026-0650, both issued on 2026-12-07 and both patched in 1.0.157. Both describe `RawValue`, which `serde_json` compiles only under its `raw_value` feature, and this build enables only `default` and `std`: the bump clears the gate, and the code the advisories describe was not in the outgoing module. adblock-rust stays at 0.13.5 and the disclosed engine version does not move. The outgoing and the rebuilt module, loaded side by side with the committed list snapshot, gave the same answer to 4,710,969 questions; that is an old-versus-new differential, not a replay of recorded decisions. No staging A/B was run for this rebuild, and it is not part of a toolchain epoch.

### Added

- The investigation workspace's case object can start and stop its
  runner's container, in tests only: no container is bound in any deployed
  configuration, so in production nothing starts. A start is launched only
  after the case has written `attempt-started`. It registers a handler for
  that one attempt at one internal address, starts the container with four
  environment names, no token and no internet, and watches it; a run still
  live from an earlier attempt is destroyed first. The alarm's stop, the
  runner's own cleanup event, an exit and the owner's ending commands each
  stop and destroy the container, and the owner can record an environment
  as destroyed only after the object's own destroy has resolved. The
  handler acts only for its start's case, slot and attempt and keeps
  nothing between calls. Every body is bounded by its declared length
  before it is read; an object is stored under the SHA-256 worked out from
  its bytes, one at a time, and an attempt may store at most 40 objects and
  128 MiB. Limits: everything ran on local workerd with a stand-in
  container; hosted behaviour, a real container, its start time and its
  network are not shown. No scanner code, scan or report changes.

- One function now makes a live attempt's evidence rows and instrument
  records in the investigation workspace (`investigation/core/live-attempt.ts`):
  one row per stored output, each naming the SHA-256 of exactly the bytes it
  was given, and one instrument record per instrument. It reads the
  runner's capture record strictly and refuses an attempt whose record has
  an unknown version or field. A recorder failure, or an observation that
  did not end cleanly, leaves no rows, each failure kept apart. Three limits
  become slugs on the rows: the recorder was ready only after the scanner
  had finished measuring; a script was labelled the scanner's by containing
  the scanner's text, with up to 1,024 characters beyond it; and a capture
  record that describes a script in a way that contradicts itself, which
  keeps its rows and marks the labels as not settled. Its tests read four
  recorded attempts from fixture pages and a snapshot of the scanner's
  injected script text, committed as data. Limits: the runner does not call
  this function yet, the case machine is not shown to accept the order, and
  nothing here ran on a real site. No scanner code, scan or report changes.

- The investigation workspace has a runner for a one-attempt container, in
  fixture mode only (`investigation/runner/s5`). It asks the case service
  for its token once, runs one scanner visit through the private
  connection point, attaches the recorder (REA 6.8.0, its observe and
  inspect commands only) to the scanner's own browser, and sends what it
  saw to a stand-in handler: each recorder output byte for byte, the scan
  result and a capture record, one evidence row for each. Script ownership
  is not taken at the recorder's word: a script with an address is marked
  inside or outside the visited site, and a script with none is the
  scanner's only when its text equals one of the scanner's injected
  scripts or holds one with at most 1,024 characters beyond it; otherwise
  its origin is not identified. A page that crashes, or that ends the
  observation, leaves a failed attempt with no rows. Limits: test pages in
  a local arm64 image with no network; no real site, no hosted handler and
  no logger; CI runs the tests that need no container and none that do; the
  stand-in reads each event but does not run the case machine; on a fast
  page the recorder is ready only after the scanner has finished measuring
  (0.5 to 2.0 s after navigation start on test pages), so it reads the page
  afterwards, and each capture records which it was. No scanner code, scan
  or report changes.

- A case in the owner-only investigation workspace can take events from a
  runner, beside the owner's commands (`investigation/core/case-runner.ts`).
  A runner proves which attempt it speaks for with a token the case object
  hands over once, with the case's head, and keeps only as a SHA-256
  digest. The runner writes its own nine events for that attempt only, as
  an actor the object derives. After the attempt's outcome the token is
  good for cleanup events only; it is refused for everything after a stop,
  after the destroy record, after a second request for the token, and
  after the owner cancels the case, its deadline passes or the baseline
  is recorded not met. An attempt is bounded at 32 evidence rows and 32
  instrument records, counted by the object. A second request for a token
  revokes it and flags the attempt; the owner's reconcile then fails it.
  Limits: no front Worker route sends a runner's calls and no runner
  exists yet, so nothing here has run outside local tests in workerd; the
  destroy record has no writer until a container exists; the owner's
  environment-destroyed is not yet held to that record; 32 is a default,
  not a measured bound. No scanner code, scan or report changes.

- The investigation workspace's recorder release is REA 6.8.0, chosen by
  the owner after fixture runs on local test pages only, in a runner image
  built by hand on linux/arm64 with no network, on the scanner's own pinned
  Chromium (158). The runner folder (`investigation/runner/s4`) holds that
  image's Dockerfile, its harness and fixture pages, both candidates' locks
  and the command list; `investigation/core/recorder-shapes-6-8-0.ts` reads
  6.8.0's outputs strictly, and a failed call as one of six typed outcomes,
  so its 32 MiB source refusal reads as a budget refusal, apart from
  6.7.0's unreadable output for the same page. CI runs the harness tests
  and the adapter tests on recorded output; it does not build the runner
  image or run any fixture. Limits: arm64 only, and nothing here shows
  behaviour on amd64; not shown are the October negative-column defect (not
  reproduced on two pages), the POST budget fix (a large POST ended the
  observation in both releases, at the recorder's 64 MiB protocol budget),
  and the worker inventory (the inspect command has no switch for it);
  6.5.0's evidence-id recipe does not recompute 6.8.0's ids, so none is
  checked. No scanner code, scan or report changes.

- Tests that set the scanner's private connection point (the investigation
  seam) on a local fixture server and hold five things of such a visit: the
  order its script runs in, bounded hooks, that the visit records what an
  ordinary visit records apart from the mark and named clock fields, that
  every publishing step refuses a marked visit, and the readback of what was
  set (`lib/investigation-seam-setting.test.ts`, described in
  `docs/runtime-boundaries.md`). One test holds the limit of the third: a
  page that reads something the seam's script defines acts differently, and
  its visit records that. They run with the other browser tests on every
  push. They are not a required suite of the formal-verification gate and
  the claims register has no row for them; no scanner code, scan or report
  changes.

- The owner-only investigation workspace can hold cases on Durable Objects,
  built and tested locally only: nothing is deployed, no bucket or object
  exists, and the public scanner and site are unchanged. One object for each
  case is its single writer, with the log's head in the object's own storage
  and entries and evidence as content-addressed objects in a private bucket;
  one more object lists the cases. The front Worker mints each case id and a
  typed name is refused. The owner's commands (plan and freeze, exception,
  baseline rule, start, deadline, reconcile, cleanup, cancel, and the release
  of a case id whose create never finished) are signed requests, each a
  button. A timer marks a deadline as
  due and asks for the runner to be stopped; it writes nothing to the case
  log, and the owner writes the deadline or reconcile entry afterwards. The
  case machine, the log's shape and their specification are unchanged.
  Limits: no runner exists, so the stop is a seam that nothing fills, and a
  visit can start only on an exception; the three waits (15 minutes for an
  attempt, 30 before reconcile is due, 24 hours for a case) are defaults no
  ruling sets; a command sent again after a lost answer reads as a conflict;
  the fixture and criterion of a new case are text of at most 4,096
  characters; the list holds 512 cases and nothing removes a created one; no
  bound on a case's size is enforced; no route deletes; and the hosted
  bucket's refusal of a second write at one address is shown on the local
  simulator only.

- Finite checks of producer identity, coverage loss and request accounting
  (`lib/fv-*.test.ts`). Each holds for all inputs in a stated domain at its
  commit and names broken variants it must catch; none proves anything of
  other inputs or of what a browser does.
- Finite checks of what one call stack publishes, the attribution refusal rule,
  Inspect's stability under pairing, and which warning lines each loss predicate
  reads.
- The worker readout's classifier and term partition as pure kernels, held with the
  scroll producer to finite checks. No report, count or identity moves, and six
  findings stay pinned open for the owner.
- A bounded model of the shared-worker hold and readout, with an axiom table over
  A1 to A5 and conformance by trace through the attacher thread's program. Its
  findings stay pinned open for the owner, and no report or identity moves.
- Every state the private workspace's case machine reaches on five named plans,
  and its case store's fold on three bounded instances, walked whole and held to
  the plan's properties (the fold's properties are held on each state the walk
  adds, as its key rebuilds it; see F5-F in docs/formal-verification.md). Each thread that checks a range of states must answer it
  as sent, with its count and a digest of those states. Tests in a stage of their
  own, plus one export of the fold step; no rule moves.
- A public register of what each bounded check holds
  (`docs/formal-verification.md`): each claim over a stated domain, bounds and
  axioms, with its tests, the variants they must catch or why there are none,
  and a commit whose tree holds its tests and whose first parent holds none of
  them. Open findings are pinned as the code behaves and claim nothing. A unit
  test, run in CI, checks the register's names and numbers against the suites
  and git, and its words against a closed list, not its meaning; it is meant to
  catch honest drift, not deliberate evasion. The `formal-verification`
  release gate (next entry) names the test files its rows cite. The
  filter-list refresh job now checks out the whole history, which that test
  reads.
- A `formal-verification` release gate for 1.0. `RELEASE_READINESS.json`
  names the 16 test files the register's rows cite, each with the least its
  run must show (tests passed, catches recorded), and the release contract
  pins the same list, so a manifest that drops the gate, changes its kind,
  drops a file or asks one for less is refused.
  `npm run release:formal-verification-report` runs those files again, each
  alone, and writes a canonical execution report for the exact clean commit
  it ran at: the test runner's counts, each test by name with its outcome,
  and each catch the harness recorded, with the property the suite named and
  the property the counterexample carried. A CI job of its own writes that
  report for every commit CI tests, and the attest job signs it on main as a fifth
  subject. The gate passes only when a release candidate's evidence carrier
  binds a signed report for the candidate commit, and the report shows every
  listed file ran with no test or describe block skipped, left todo or
  failed, no test that failed as expected, and each minimum met. The report
  reads from the test runner's events three things its counts leave out, and
  that the exit status of the pinned Node (24.14.1) leaves out too: a
  describe block that fails as a block, a test marked as expected to fail,
  and an empty block left todo. That reading was derived on the pinned Node
  and checked on the image's (24.22.1, and 26.13.0 from the image's
  v1.65.0-noble base), and must be derived again when the pin moves. It
  fails today, because no
  carrier exists: with this gate the readiness check evaluated 15 gates, 9
  of them unsatisfied (nine gates and 3 since the removals below). A pass shows that these files ran and passed at the
  candidate. It adds nothing to what each test claims over its own domain, a
  count a suite pins inside a test stays inside that test, and the minimums
  are change detectors, not evidence. The catches are lines the suite's own
  process appended to a log, so they are not independent of the suite, and
  the gate holds their number and that none names two properties, not that
  variant names are distinct. The harness records a catch only where
  `SITE_BEHAVIOR_LAB_FV_CATCH_LOG` names a log, as that command does. No
  scan, report or identity changes.
- A fixture test of what a page's script can see of the fingerprint
  observer, and three paragraphs in docs/limitations.md written from what
  it measured on Chromium 156: a page's scripts can find and call the
  observer's function and see that wrapped methods are not native, and
  looking is not recorded; a script that detects the observer can behave
  differently, and a report cannot show that it did; canvas work that a page
  splits between two frames is counted as calls and is not flagged by the
  canvas heuristic. A call made through a newly created frame in the same
  task was counted. Not tested: real sites, other evidence families, popups
  and other-origin frames, other browser builds.
- README.md and RELEASE.md say that a tagged release builds from source for
  the life of its browser: the image build runs the check that the bundled
  Chromium still applies its HSTS preload list, which Chromium stops doing 70
  days after its build, and there is no switch to skip it. After that, build
  the current release.
- The start of a private, owner-only investigation workspace: a Cloudflare
  Worker that verifies a Cloudflare Access token on every request and denies
  everything else. Nothing deploys it and it has no hostname, and no public
  report, export or scanner artifact includes its code.
- The private workspace now validates its configuration, pins the owner's subject
  and email, answers on one hostname, and holds a hash-chained case log whose
  appends were tested with real process kills. Opening the log refuses an
  entry or evidence object edited or removed under its head. It does not
  detect anyone holding the account who rewrites the log and its head
  together, moves the head back to an earlier entry or to an orphan one, or
  copies another case's events into new entries. A head saved outside the
  account would catch a log that no longer passes through it, but says nothing
  of entries added after it, and nothing offers one yet. Nothing is deployed,
  and public behavior is unchanged.
- The private workspace now has a case and attempt machine, an evidence model,
  observation and join readings, keyed aggregates, an allow-list summary tier and
  a case store folded from its log, with M1's A2, A3, A4, A7, A9, A10 and A12
  passing on a synthetic case. No route or deployment, and public behavior is
  unchanged.
- The private workspace now has an owner-only viewer: pages rendered whole in its
  Worker that run no script and write only claims, each write from the
  workspace's own origin. Stored text shows control, format, private-use and
  unassigned code points as tokens, and a space or tab as itself only alone
  inside a line or in indentation of one kind up to 64. The production entry
  configures no case service, so its case routes answer 503, and nothing is
  deployed.
- The private workspace can now import a recorded run as an imported case, a
  record kind of its own with no plan or machine that is never pooled with a
  planned case, through a versioned adapter that pins REA 6.5.0 and each file
  shape it reads. The import reads the run and assesses it against a stated
  question itself, refuses unless that assessment supports importing it, and
  records the question's id and digests, the verdict and the run's digest on
  the case. Raw bytes stay where the run left them, named by digest.
  Import and correction run in memory: persistence and viewing are deferred, and
  public behavior is unchanged.
- An investigation seam in the scanner, for the private workspace's capture,
  off unless a visit sets it. One optional visit option (`investigationSeam`,
  `lib/investigation-seam.ts`) carries five hooks (the page before the visit
  starts, an init script, readings once the result is built, the scroll
  check's four boundaries, and a copy of the scanner's own final fingerprint
  read) and two bounds of its own, in place of the patch the first
  investigation applied to a copy of the scanner. With the option absent a
  visit runs the statements it always ran: every use sits behind one value, a
  test pins what a visit registers on its context, page and session, and no
  report byte, producer row, identity entry or version string moves. Nothing
  public can set it: the scan API refuses options that carry it, and a test
  refuses any other module that names it. A visit that used it is marked, by
  identity and by one key, and refused wherever a report is built, sanitized,
  read, saved or emitted (docs/runtime-boundaries.md lists each step and its
  test). The mark does not survive a caller who removes it on purpose. Each
  visit can read back which hooks were set, its bounds, the init script's
  digest and how long each hook took. Nothing uses the seam yet: the runner
  that would is not built.
- Two designs stated in TLA+ and model-checked with TLC (`specs/`): the
  private workspace's case machine and the shared-worker hold. TLC's checking
  is exhaustive over each configuration's bounds and says nothing outside
  them. CI has no Java: it reads a committed export of what TLC computed and
  fails when a specification, a configuration or an export script has changed
  since. The real case machine's whole reachable relation is compared with
  the specification's on five plans; the real hold code is replayed only on
  kept traces. In the stream world four hold rows have nothing to judge and
  are not listed there, and the age row is listed only there. The register
  (`docs/formal-verification.md`) is unchanged, its wording rule stands, and
  no report, count or identity moves.
- A trust kernel crate (`tools/trust-kernel`): canonical JSON in Rust, built
  to a WebAssembly module that nothing in the scanner, the Worker or the site
  calls. For its encoder, the Verus checker accepts that it returns bytes
  exactly for the admitted value trees, that those bytes are what a written
  specification gives, and that two different admitted trees never share
  bytes. That covers the encoder only and trusts Verus, Z3, the vstd library,
  the compiler and the specification. Parsing, number text, Unicode
  normalization and agreement with `lib/canonical-json.ts` are tested, not
  checked that way. Two clean builds gave the same module on macOS arm64 and
  in a Linux x86-64 container. The checks run in a workflow of their own
  (`trust-kernel.yml`) whose conclusion no release or promotion reads, and no
  hosted runner had run it when this entry was written. The third-party
  inventory does not cover the crate's lock file. No report, count or
  identity moves.
- Two more finite checks on the real TypeScript, with rows in
  `docs/formal-verification.md`. The IPv4 side of the address classifier
  (`lib/ip-safety.ts`) is held to a hand-written table of 16 non-public
  blocks: every three-octet prefix at three fourth octets, every address of
  the 59 prefixes at a block edge, and the textual forms a caller can hand
  it. That is not all of IPv4, and the IPv6 space is not claimed. The table
  was compared by hand with the IANA special-purpose registry as fetched on
  2026-11-12; no test holds it to the registry. The report consistency rules
  are held over 107,232 built views in four slices, which is a product of
  written-out classes and not every report. Both suites join the suites the
  `formal-verification` release gate requires (16 to 18).
- Three findings from those checks, pinned open as the code behaves and not
  fixed here: the classifier refuses 192.0.0.9 and 192.0.0.10, which the
  registry marks globally reachable (a refused target, not an opening); a
  calm headline can stand over a policy conflict when the only cookie is the
  site's own; and a calm headline can stand over a consent platform served
  from the site's own host.
- A pinned rebuild of the vendored ad-block WebAssembly module
  (`scripts/adblock-wasm-build.mjs`, pins in
  `tools/adblock-wasm/build-pins.json`). Two clean builds from pinned tools
  gave the four committed files byte for byte on macOS arm64 and in a Linux
  x86-64 container; no committed byte changed. The rebuild runs in a workflow
  of its own (`adblock-wasm.yml`) that no release or promotion reads, and no
  hosted runner had run it when this entry was written. The reproducibility
  contract still reads "blocked" and the disclosure stays integrity-only: the
  recorded decision has not changed, and the module still names the cargo
  home of the machine that built it, which a later toolchain epoch can
  remove.
- TLC now runs on a hosted runner, in a workflow of its own
  (`tla-checks.yml`). On every push to `main` it checks the hold export
  byte for byte against what TLC writes from the commit's files and runs the
  hold specification's seeded faults; weekly and by hand it does the same for
  the case machine, which takes hours there. The jar and the Java runtime are
  downloaded by pinned size and SHA-256. The run writes a receipt and a
  second job, which runs none of the commit's code, signs it. Nothing reads
  the workflow's conclusion: it is not a required check, no release gate
  reads the receipt, and a push does not check the case machine. No hosted
  runner had run it when this entry was written. Both exports were
  regenerated because the scripts they record changed (comments, and a
  `--heap` option); apart from those recorded digests every byte TLC computed
  is the same.
- An address classifier in the trust kernel (`tools/trust-kernel`), which
  nothing in the scanner, the Worker or the site calls: the live boundary is
  still `lib/ip-safety.ts`. For every 32-bit and every 128-bit value, the
  Verus checker accepts that the classifier answers as a written
  specification says: an IPv4 table of sixteen address ranges, and an IPv6
  rule of prefixes. That is about values and trusts Verus, Z3, the vstd
  library, the compiler and the specification. Reading a text into a value,
  and agreement with the TypeScript classifier, are tested (64,826,675 texts
  with no difference), not checked that way. The IPv4 table was compared by
  hand with the IANA special-purpose registry as fetched on 2026-11-12 and
  the IPv6 rule with it as fetched on 2026-11-13; in each, every difference
  is a refusal of space the registry marks reachable. Writing the kernel's
  reader is what found the dotted quad defect fixed below.
- The first hosted check of the case machine export failed: after 83 minutes
  TLC on the runner wrote an export that differs from the committed one,
  with every printed count equal. The cause is not known. Regenerating the
  large plan here with four workers gives the committed bytes, and the four
  small plans match under the pinned Java 21 on Linux. A failed export check
  now names the lines that differ, its log prints the depth TLC reports for
  each plan, and the workflow keeps what TLC wrote. Both exports were
  regenerated because their scripts changed; only the recorded digests
  differ. Until the difference is read, the case machine export is what TLC
  writes on the maintainer's machine and is not confirmed on a hosted runner.
- The difference is read. Of three hosted checks of the case machine export,
  the second matched byte for byte and the third differed on 1 of 4,481
  lines: the search depth TLC reports for the smallest plan, 16 in the
  committed file and 17 on the runner, with every count, state and trace
  equal. The first run kept no copy, so its difference stays unread. With
  more than one worker the depth TLC reports depends on the order its
  workers reach states in, so it is not a function of the specification.
  Both exports no longer record it (the hold export held it too and could
  have failed the same way); each log still prints it. The suites now fail
  on an export that records anything beside TLC's two counts. Both exports
  were regenerated; beside the recorded digests, only the depth entries are
  gone.
- Comparison mode for the address decision. `lib/ip-safety.ts` still decides
  whether an address is public, at all three places that ask. Beside each
  decision the trust kernel's checked function now answers for the same
  address, taken as a value, and the two answers are compared and counted.
  Nothing the kernel says, and no failure of the kernel or of the comparison,
  reaches a decision; no scan record and no report byte changes. The kernel
  module is a second vendored WebAssembly file
  (`lib/trust-kernel-wasm/sbl_trust_kernel_wasm.wasm`, 114,113 bytes),
  refused before it is compiled unless its SHA-256 is the one the kernel's
  reproducibility contract records. The contract's digest changed because
  the module gained two entry points that take a value. What is proved is
  unchanged and narrow: Verus accepts the two Rust functions against the
  written table and rule for every value. Reading a text into a value
  (Node's readers), the two entry points, the compiler that made the bytes
  and the WebAssembly engine are tested or trusted, not proved. The
  comparison writes log lines in the scan container only: the first 10
  records of each kind other than agreement at each place, and a totals line
  under a random process id when comparisons go quiet for 5 seconds and at
  every thousandth. No line holds an address or a host. The counts are a
  floor, since a process stopped inside those 5 seconds loses its last
  comparisons. `docs/address-kernel-flip-criteria.md` says what must be seen
  before the kernel's answer may decide; that change is not made here.
- Register rows for the two TLA+ specifications and for the Rust trust
  kernel (`docs/formal-verification.md`). The register held only finite
  checks the unit suite runs. It now has two more methods. A `model checked`
  row rests on TLC, which walked a specification, and names a further method
  that says how far the code is held to that specification. A
  `machine-checked argument` row rests on Verus, which accepted a statement
  about a Rust function for every value of a type. The unit suite runs
  neither tool: each such row says where the tool runs (the hosted workflows
  `tla-checks.yml` and `trust-kernel.yml`), what the unit suite holds in its
  place, and what the tool was trusted for. No release gate reads either
  workflow. The words the register refuses stay refused, for these rows too.
  The rows are TLA-HOLD, TLA-HOLD-L, TLA-HOLD-N, TLA-HOLD-R, TLA-CASE and
  TLA-EXPORT for the specifications, and TK-A4, TK-A6, TK-ENC and TK-MOD for
  the kernel. No row says that a scan's address decision rests on the
  kernel; it rests on `lib/ip-safety.ts`. The register's guard holds the new
  rows as it holds the others, and learns a `Checked by` field that only a
  kernel row has. Release contract: the `formal-verification` gate now
  requires 21 test files, 3 more than before
  (`lib/address-kernel.test.ts`,
  `scripts/tla-case-machine-conformance.test.mjs` and
  `scripts/tla-worker-hold-conformance.test.mjs`), and
  `npm run release:formal-verification-report` runs a suite under `scripts`
  as it is written, after both test compiles. No scan, report or identity
  changes.
- A producer for the 1.0 release binding, `npm run release:v1-binding`. It
  writes `research/v1-release-binding.json` for a candidate commit and a
  governance receipt: the candidate's tree from Git, the six fixed evidence
  paths and their categories from the release contract (which now exports
  them, with its row rule and its bounded read), and the sha256 of each file
  in the working tree. The file was written by hand before. The command
  stages and commits nothing and starts no process but reading git
  subcommands. It refuses, and writes nothing, on a candidate that is not an
  ancestor of `HEAD` or that already holds a carrier file, a missing file or
  receipt, a receipt not named by its sha256, an existing binding, and any
  change in the working tree or since the candidate other than the carrier's
  files, each added once. `--check` writes nothing and holds an existing
  binding to the producer's bytes. A refusal is early notice: the contract's
  verifier still decides, and the producer runs neither content verifier and
  no attestation check. Tests on fixture histories hold that the contract
  accepts the carrier the producer writes, with those three hosted checks
  stubbed, and hold the contract's carrier rules to their exact refusals
  (the binding added once, in the final carrier commit). No rule of the
  contract moves, and no scan, report or identity changes.
- A findings card can carry its limit in two parts. `Finding.limit` holds one
  sentence that says what the card's claim does not establish, and the rest of
  the card's explanatory string as the text behind it
  (`lib/finding-limits.ts`). 37 limits are one sentence taken whole from the
  card's own string, so the two parts are exactly that string's sentences, in
  order. One more taken whole carries counts, so its form is held: the
  sentence that counts the third-party hosts no source identified, on the
  services card that named no service. Where a string ends with the cut-short
  sentence, that sentence is the limit of a card that claims an absence or
  reports a check as not made. One limit, on the Tag Manager card, is a
  sentence of the string with "Tag Manager" in place of "It", in front of
  the rest of the string. Five limits
  are sentences written for cards whose string restates the claim or states no
  limit that bounds it: the ranked bottom line, no service matched with no
  third-party host on record, no Google Analytics, Analytics with no
  remarketing sync, and a policy read with no checked statement contradicted.
  A card with no approved limit carries none and prints its full string.
  `detail` is unchanged on every card. The findings list prints the limit
  sentence beside the claim, with the rest of the string behind it.
  No report, count or identity moves.

### Removed

- Fourteen pieces of code that nothing used, found by a read-only audit and
  each checked again before removal: three npm aliases nothing runs
  (`cf:container:verify`, `cf:r2-delete-canary:deploy`,
  `calibration:v4-pilot-commitment-build`; the scripts and the workflow that
  runs the last stay), two launcher scripts folded into
  `scripts/run-schema-cli.mjs` under their unchanged npm names, six unused
  type aliases and three unused exports, one local copy of `isRecord`, three
  CSS selectors no page emits, and comments that narrated removed code. A
  static export before and after differs only by those selectors and by the
  build's own variation between two runs. No scanner code, scan or report
  changes.

- The recorder's 6.7.0 fallback package files in the runner folder,
  `investigation/runner/s4/package-6.7.0.json` and its lock. The owner chose
  6.8.0, so the folder now holds the 6.8.0 lock only and can no longer build
  a 6.7.0 image. The recorded 6.7.0 runs remain, in
  `investigation/test/recorded/rea-6.7.0/`, and the adapter tests still read
  them. No scanner code, scan or report changes.

- The second social card route, `twitter-image`, at the site root and for
  each report. It published the same bytes as `opengraph-image`: 1,030 files
  and 100.2 MiB of the 641.0 MiB static export. Each page's `twitter:image`
  tag now names the one card image. The old addresses,
  `/twitter-image` and `/reports/<id>/twitter-image`, no longer answer; a
  consumer that reads a page again finds the image through its tags. No
  report or report page text changes.

- Five dated working documents that no tracked file cited:
  `docs/audit-prompt.md`, `docs/ux-overhaul-2026-09-05.md` with its two
  images, `docs/status-freshness-2026-09-07.md`,
  `docs/real-site-acceptance-2026-09-06.md` and
  `docs/ci-performance-audit-2026-09-25.md`. Git history keeps them.
- The aggregate-metrics pipeline. It was added on 2026-07-21 as an edge route
  that would count a fixed set of product events into an Analytics Engine
  dataset, and it stayed disabled: the flag was "0" in every committed
  configuration, and no page ever imported the browser module that would
  have sent an event, so nothing could send to the route. The three modules,
  their tests, the `SITE_BEHAVIOR_LAB_AGGREGATE_METRICS` variable, the
  `AGGREGATE_METRICS` binding and docs/privacy-safe-observability.md are
  gone. The front Worker still answers `/api/metrics` itself with the bare
  404 it gave while the flag was off, so no response changes. Operator note:
  the next production deploy drops the binding and the variable from the
  Worker, and leaves the dataset, if one exists, in the account.
- Six release gates and two deferral records, on the owner's instruction of
  2026-11-11 to keep only the gates the release needs. A 1.0 gate now stays
  only if it protects a user or a public claim, a machine can check it at
  every release, and nothing else already enforces it. Removed:
  `legal-review` and `container-package-review` (two ledgers of 269 and 513
  rows, every row unreviewed, each waiting for a human license
  determination), `container-image-licensing` (an operator's attestation of
  a legal review), `mode-qualification` (a named human's review of five
  reports against that human's own references), `r2-lifecycle` and
  `waf-ceilings` (readbacks of provider settings, which can change the day
  after a release), and the deferral records of `egress-backstop` and
  `log-retention`. Nine gates remain: `decisions-approved`,
  `release-tag-governance`, `release-candidate-binding`,
  `compatibility-surface-pinned`, `errata-resolution`,
  `published-corpus-consistency`, `release-receipt-archive`, `durable-soak`
  and `formal-verification`. None of the nine asks for less than it did;
  the binding gate's set of admitted evidence shrank with the removals. The
  contract refuses a manifest that puts a removed gate back, live or
  deferred, and the 1.0
  binding refuses evidence of a removed category, operator evidence, and
  hosted evidence archives, which no remaining gate reads.
  `THIRD_PARTY_REVIEWS.json`, its tool, its CI step and its two npm scripts
  are gone. What this means for a reader: no human license review of the
  third-party items or of the container's packages has been performed, and
  no release check now looks at a report by hand, at the bucket lifecycle
  rule or at the provider's rate rule. docs/supply-chain-assurance.md and
  docs/v1-release-qualification.md say so. What stays:
  `THIRD_PARTY_INVENTORY.json` and its check; the signed container package
  inventory and its attestation, still bound by the release;
  `CONTAINER_IMAGE_PACKAGE_REVIEWS.json` and its CI check, now a record of
  the image's package set and not a release requirement; the two provider
  capture workflows, as operations checks run by hand; every evidence
  producer and research evaluator. The `detector-calibration` and
  `aa-repeatability` deferral records stay as they were, because the
  research binding reads them; they establish nothing for 1.0 and block
  nothing. No scan, report byte or identity changes.

### Changed

- The privacy-policy cross-check reads a direct PDF policy with pdf.js
  6.5.438 and fetches it with undici 8.12.4, where it used 6.3.289 and
  8.12.3, so it moves to `policy-text-cross-check@14` and the registry to
  `node-detectors-v27`, recomputed from the kernel. pdf.js 6.5.438 moves its
  optional native dependency `@napi-rs/canvas` from 1.0.6 to 1.1.1, which the
  runtime image loads in the policy PDF worker. No other detector moves, and
  no methodology, normalization, obligation, public string, catalog, list or
  engine. The two live v33 rows close to frozen literals and two v34 rows
  open; every earlier producer row is byte for byte unchanged. A temporal
  comparison across the move refuses detector findings.
- Three routine dependencies move: lucide-react 1.71.0 to 1.73.0,
  `@cloudflare/workers-types` 5.20261110.1 to 5.20261113.1 and Wrangler
  4.159.0 to 4.162.0 (with its nested miniflare 5.20261113.0-beta and workerd
  1.20261113.1); the last two are each the newest release at least 72 hours
  old. The go-live
  runbook names the new Wrangler, and the options of every Wrangler command
  the scripts call are unchanged. The same landing anchors the current
  transparency-log head. The packages a report's identity names do not move,
  and nothing a scan records changes.
- Hosted CI runs the unit suite as six legs on separate machines, and once
  more on the image's Node in six legs from one exact source image, built
  once. The release image is built from that source image, named by its
  digest, without running the suite a second time; that build still runs
  the HSTS preload test. The attest job signs the release image only when a
  split build record binds it to that source image and every image-Node leg
  passed on it in the same commit and run. A plain `docker build` is
  unchanged and still runs the whole suite, and `RELEASE.md` says so. The
  source image is kept as an Actions artifact for one day. On its pull
  request the jobs a release waits on finished in about 15 minutes; on
  main's last run before it they took about 41 (one run each). No scanner
  code, scan or report changes.

- The README is shorter and reordered: what a report proves and does not
  prove comes before the start instructions, its operating state (the
  hourly synthetic, the R2 delete canary, disabled previews and
  non-production builds, the Brave list refresh, the disabled featured
  rescan) moves word for word into `docs/operations.md`, and its picture is
  retaken from the released design. It also says that the image's Turnstile
  site key defaults to the project's own key and names two causes of a 503
  the API list lacked. The tests that pinned the moved sentences in the
  README now pin them where they are.

- Three guards for rules that were stated in two places. The fast-forward
  step that moves production is held equal in `ci.yml` and in the fallback
  `promote-production.yml`, with one concurrency group and the pause test in
  both. The Worker's public body limit is held equal to the container's.
  The durable-soak collector validates a listed artifact with the ledger
  verifier's own function and no longer keeps copies of five of its
  helpers, so an artifact the verifier would refuse is refused before its
  download is spent, where it was refused after. No workflow changes.

- A first-glance pass over the new design. A report's actions sit under
  its finding sentence, above the figure: "View site history" is a filled
  button, a new visit an open one, and a link named "What this visit
  means" lands on the findings board. The homepage's "One controlled visit
  records" block is on its first screen, as server markup, with its text
  unchanged; the list under a running scan no longer carries icons. The
  site has a mark, the request figure in small, in the header, the tab icon
  and both share cards, and the homepage's share card and the
  missing-report card are set in direction A. No sentence is new or
  reworded. Costs: on a wide screen the action row moves a report's figure
  down about 50px, and on a phone the second button's label wraps. Nothing
  in the scanner, a scan or a report's evidence changes; every committed
  report's share card is drawn again with the mark.

- The whole site, the printed report and the share card are rebuilt in one
  design layer (`app/_design`), called direction A. It has its own tokens
  for light, dark and paper, and three self-hosted typefaces (STIX Two Text,
  Atkinson Hyperlegible Next and Mono; Latin subsets under the SIL Open Font
  License in `public/fonts` and `lib/og-fonts`). No request leaves the
  site's own hosts, and no colour means good or bad. A claim's limit sits
  beside it without a click, on screen and on paper. What changes in what a
  reader is told: the share card drops its tagline, its kicker and "open
  source, reproducible" and keeps its limit sentence; the attribution
  section on screen is headed "Request attribution" and speaks of
  relationships shown where it spoke of a map drawn (paper keeps the map
  wording); the Focus map control is removed; paper prints the record, the
  finding sentence with its limits and the request figure first, prints
  table limits before each table and on every table page, and takes its
  severity sentence from the same summary as the screen. Opening the
  evidence explorer keeps the report in place. Limits: Firefox, a real
  phone and a screen reader were not run; paper is Letter only; no report
  made under the current detector exists to render in it.
- The bounds on the published static export are stated once, in
  `scripts/static-export-bounds.mjs`, and read by both the static smoke and
  the deploy path's receipt check, which each restated them before. Two of
  them are the host's published limits, read on 2026-11-14: 20,000 files and
  25 MiB for one file. The static smoke now measures both; before, only the
  receipt check read the file count and nothing read the size of one file.
  The third, the ceiling on total size, goes from 700 MiB to 800 MiB. The
  host states no limit on total size. The old value was set under another
  host's 1 GB limit from an estimate of 554 MiB for a full corpus; the export
  measures 641.0 MiB over 1,029 reports today, and the new value is that
  measurement with a quarter added. It guards against a change that
  multiplies the export by accident. No report, page or published byte moves.
- The static smoke holds every report page to the 200 KB HTML budget. It read
  the budget from one page before, the first in the index. All 1,029 pages are
  inside it today; the largest is 125,917 bytes.
- The toolchain canary panel is version 2 (`monthly-toolchain-canary-v2`).
  One qualifying capture ran on isolated staging on 2026-11-11, on build
  b554198e with Chromium 156, under rule `panel-qualification-2026-11-10`,
  which was committed before the capture: bumble.com, ssa.gov and who.int
  at five repetitions, 15 scans, all recorded. Its receipt is
  docs/toolchain-canary-qualification-2026-11/qualification-receipt.json.
  The verdict the rule gives: ssa.gov takes gov.uk's place, and the
  Guardian stays. bumble.com was stable but is not a signal case (median
  known tracker requests 5 and Shields-blocked requests 7, where the rule
  asks for 8), so it does not replace the Guardian. The tracker and
  Shields signal of the panel now rests on theguardian.com and ssa.gov.
  Repetitions, conditions and tolerances are those of version 1. Receipts
  captured on version 1 are read with `replay`, never `compare`; each
  dated epoch record carries an addendum that says so. No scan, report
  byte or identity changes.
- The edge now meters the report JSON and the PDF. `GET` and `HEAD` on
  `/api/reports/:id` and `/api/reports/:id/pdf` used to reach the container
  with no edge check: Node metered them per client, and nothing bounded what
  the world could make the container read. The front Worker now charges each
  in the scanner's Durable Object before forwarding: the JSON at 120 a minute
  per client, the PDF at 10 a minute per client, and both against one world
  budget of 1,200 a minute, separate from the report pages' own. A refusal is
  a 429 with `retry-after`, and a failure to charge fails closed with a 503.
  Other methods on those paths are answered at the edge. The Worker's own
  reads of a saved report and the PDF renderer's loopback read are not
  charged. The trade, stated in docs/go-live-public-scanner.md and
  docs/limitations.md: a world budget is shared, so about ten addresses at
  their own caps can use it up and other readers then get 429 on the
  evidence JSON and the PDF until the minute turns, as has been true of the
  report pages since their cap was added.
- The toolchain canary can change its panel. Every panel is a committed file
  under `scripts/fixtures/toolchain-canary-panels/`; `compare` runs on the
  current panel only, and a new `replay` command reads two receipts on the
  committed panel both carry, marking every line it prints as a replay that
  is not a release comparison. A `qualify` command captures a committed
  qualification panel once on one build (three candidate sites, five runs
  each, 15 scans), writing its receipt before every scan to one fixed,
  create-only path under `docs/`, so a second capture is refused, and
  recording a blocked or failed case without discarding the others. A
  `verdict` command applies a rule fixed in code before any capture
  (`panel-qualification-2026-11-10`: every run complete, on the candidate's
  own site, with no loss in a family a canary metric reads and each metric's
  spread within tolerance) and prints the next panel or says the panel does
  not change; a test requires any committed panel past version 1 to equal
  that verdict on the committed receipt. No capture has been made and the
  current panel is unchanged. Both receipt kinds now require one scan per
  run. Shared with `capture`: a health read is retried only when the read
  itself fails, and its gate is applied once, to the first health read; a
  status or saved-report read that fails counts as one poll of the existing
  window and no longer ends the capture by itself. The playbook
  (docs/toolchain-epoch.md) describes the procedure and says that more
  repetitions do not help a page that has two states.
- CI's tests job and Docker job have 60 minutes each, up from 45. The image
  build repeats the whole check, and on 2026-11-10 the Docker job took 39 to
  44 minutes, up from 26 to 32 in late October, so a slow runner could have
  failed a sound commit by timeout. The pages and smoke jobs keep 45.
- Five routine dependencies move to their latest releases: Wrangler 4.151.1
  to 4.159.0 (with workerd 1.20261109.1 and miniflare 5.20261109.0-beta),
  `@cloudflare/workers-types` 5.20261018.1 to 5.20261110.1, Next.js 16.4.2
  to 16.4.6, lucide-react 1.59.0 to 1.71.0 and `@types/node` 26.6.5 to
  26.6.6. The Wrangler update waited until the 2026-11 toolchain epoch was
  released, so every staging deploy of that epoch and its release ran on
  4.151.1. The go-live runbook names the new version, and the container list
  command's paging options read the same under it. The packages a report's
  identity names (Playwright, tldts, pdfjs-dist, undici) do not move, and
  nothing a scan records changes.

### Fixed

- A dedicated worker the browser reported but the scanner never reached can
  no longer be hidden by a worker of another address that the scanner reached
  but the browser did not report (fingerprint-observer@15,
  node-detectors-v26). The scanner now pairs the two by each worker's script
  address, where through @14 it compared one count with the other, so such a
  pair read complete; a visit with one now reads incomplete, with the worker
  line a report already carries for an unread realm. On loopback fixture
  pages the two addresses were the same string on each worker kind where
  both sides saw the worker, `blob:` and `data:` workers and workers in
  frames included, so such a visit pairs every worker as before. What stays open: two workers
  from the same address are paired by number only, so an extra worker from
  that address the browser did not report can still stand in for one the
  scanner never reached; a worker neither side saw has nothing to pair; and
  the GPC arm's own count of unattached workers still compares totals. No
  public string, normalization or methodology moves. Published reports are
  unchanged and are not read again; reports made from node-detectors-v26 on
  are a new corpus cohort.
- The limitations page said three things about worker evidence that the
  formal verification register's open findings contradict. It said a
  dedicated worker the browser reported and the scanner never reached
  "never lets the visit read clean", that a worker is "never read at an
  earlier state", and that every shared worker of a visit the attacher could
  not serve marks the evidence incomplete. The page now states the gaps:
  dedicated workers are compared by number and not by which ones, so one
  the browser did not report can stand in for one the scanner never
  reached; a worker that has ended is read at the last state received, and
  whether the browser can report its end ahead of its last message is not
  measured; and a shared worker can be counted nowhere when the scanner's
  page connection is lost while the evidence is read, or if the browser
  answers the frame query before it reports the worker (0 of 1,114 runs on
  test pages). In each case a visit can read complete. No scanner code,
  scan or report changes; the findings stay open in the register.

- The report share card no longer cuts its own limit sentence. The block
  with the visit date, the tagline and the limit sentence ("Observed in two
  automated visits: evidence to check, not a verdict.") sat beside the
  number boxes in a row that could not wrap, so on 122 of the 1,029
  committed reports' cards it ran off the right edge, and on 116 more a
  long headline pushed text into the bottom padding. The row now wraps, no
  section shrinks, and the card's vertical padding and inner gaps are
  smaller. No sentence, label, number, colour or type size changed. A new
  test (`lib/og-report-card-fit.test.ts`) renders every committed report's
  card and fails when text reaches the card's padding. Limit: the test
  holds the committed reports only; a future report with three boxes and a
  long headline can fail it, which is the intended signal.
- A worker the readout cannot place before or after its freeze is counted as
  an unread realm, where it read as having run nothing
  (fingerprint-observer@14, node-detectors-v25). What a report now says: when
  a visit meets one of the cases below, its fingerprinting coverage reads
  incomplete, with the worker line a report already carries for an unread
  realm, where through @13 it read complete. For a shared worker the cases
  are these: the readout saw it held at its main script and then heard its
  release, or still saw it held when its wait ended; the readout saw it
  attached and not yet held, then heard its release; or the readout first
  heard of it after the freeze. In each the release can already be in flight
  at the freeze, with the worker running and the readout one message behind,
  and nothing the readout holds tells that worker from one that ran nothing.
  For a dedicated worker the cases are one already running when the scanner
  attached to it, read while the scanner's own set-up for it was still in
  flight, gone inside that window, or attached while the readout waited. A
  dedicated worker held at an attach that arrives while the readout waits is
  now counted as paused, where it was counted in no term; that moves no
  report. No stored report changes: a report is not read again, and the term
  a worker landed in is saved nowhere. For the same reason an earlier report
  whose visit met one of these cases read complete with no record that it
  did, so which earlier reports were affected cannot be recovered. The cost
  falls on a page that starts a shared worker while its results are being
  read: a local fixture page that starts one every 200 ms read incomplete in
  40 of 40 visits, where it read complete in 40 of 40 before (macOS, Chromium
  156) and in 39 of 40 (Linux arm64, Chromium 158). Six other fixture pages,
  one with no workers, read the same before and after. Those are counts on
  local fixture pages on one machine, not a rate on real sites, and no
  dedicated worker already running at its attach was seen in them, so that
  half of the change is unmeasured. A page with no workers records what it
  did, apart from the detector version and registry, which every report
  records. The register (`docs/formal-verification.md`) moves five findings out
  of its open list into rows CL8b, CL7-D, F4-NOEXCL and F4-LATE, and three
  stay open because counting a worker as unread cannot close them: a witness
  count has nothing to join it to the workers that attached (OPEN-F3.4), a
  worker the readout never heard of has no term to move (OPEN-F4.3), and a
  detach that overtakes a worker's last emission leaves a read short of its
  last task, which only reading every gone worker as unread would change
  (OPEN-F4.5). The pinned minimums of the formal-verification gate rise: the
  worker model suite to 131 tests and 107 caught variants, the worker readout
  suite to 154 tests and 139 caught variants, and the hold specification's
  conformance suite to 73 tests.
- The site's content security policy no longer allows
  `cloudflareinsights.com` or `static.cloudflareinsights.com`. Web Analytics
  is off for the site, so nothing loads from either host; the policy now
  refuses them.
- Four slips in finding-card wording. No stored report, evaluator or detector
  changes, no stored headline changes, and no correction event is taken.
  - A card titled "Session-replay vendor observed" with no listener detection
    stored said the evidence "shows the page was instrumented to observe
    interaction". Such a card holds one fact, a request to a catalogued
    vendor. Its explanation now states that match alone and closes with the
    review-prompt sentence. This narrows the claim on 30 cards of the
    committed reports; the 485 cards with a listener detection keep their
    text.
  - Four sentences of the services card agree with a count of one ("Google
    was named", "the 1 third-party domain"), on 76 fields.
  - A title or sentence that opens with a censored count opens "At least",
    on 743 card fields and 11 subhead sentences.
  - An incomplete-visit note joins its reason with a colon, on 107 notes of
    41 committed reports.
  - The printed report's visit heading and the title line of a saved
    report's README join with a colon, and a site feed summary that opens
    with a hedged count opens "At least". No stored file or digest holds
    any of the three.
  - Each counted noun in a site feed summary agrees with its count ("1
    third-party cookie"), on 125 feed entries.
- Report wording that said less, or other, than the stored record. No stored
  report, evaluator or detector changes, and no correction event is taken:
  each change names or narrows what a sentence already said.
  - A two-visit report's headline named "this visit" without saying which.
    It now gives the label the report shows for that visit. The headline
    changes on 143 committed comparison reports, and the report index
    (`public/reports/index.json`) is regenerated for them. The subhead
    clause "It also looks like ..." names the visit the same way, on 153
    committed two-visit reports.
  - Where a comparison withholds its exact fingerprinting or ad-pixel delta,
    the note said that a visit "did not complete" the measurement, on every
    such pair. It now states the recorded cause: v1 recorded no detector
    versions, the pair recorded no egress region, a visit's record lacks the
    measurement, or a named visit did not finish it. The note changes on the
    877 committed comparisons with an allowed pair; no delta opens.
  - On comparison rows, a host's catalog label now says how many of the
    host's requests carry the match where only some do, counted from the
    retained request rows.
  - The Site history picker no longer offers a report that Compare then
    refuses for its published correction context, and says so. On the
    committed index it offers 337 reports in 110 histories, where it offered
    598 in 188.
  - A scan submitted after editing a check or inspection link no longer
    shows "not saved" beside a scan whose report is saved.
  - The consent registration sentence sets a contradicted state against a
    click only when the record holds an activation. No page showed the other
    form.
- On the Cloudflare Containers topology, a `HEAD` of a scan job
  (`/api/scans/:id`) is answered 405 at the edge with the allowed methods. It
  was forwarded to the container past the job's access check, status quota
  and job lookup, which the Worker applies to `GET` and `DELETE` only.
- The Worker no longer forwards a client's `cf-container-target-port` header
  to the container. The container library reads that header to choose the
  port inside the container. Whether Cloudflare's edge removes it first is
  not known, and production was not probed.
- The repository metadata test reads the release version rule from the
  release producer, and the 1.0 release binding is classified in the
  development exclusion table as a file a tree may lack. Before, no 1.0
  candidate and carrier pair could pass the unit suite. The release guide
  names the 1.0 binding file in three ceremony steps.
- The release guide states four things about a 1.0 ceremony that the code
  enforced and the guide did not say. After a `1.0.0-rc.N` release the final
  `1.0.0` candidate must delete the six evidence files and the binding,
  because a carrier that rewrites them is refused. The governance receipt's
  one day covers a chain (the capture, the carrier's CI run, promotion, the
  two Actions variables, the dispatch and the tag job), and an expired
  receipt is recovered by a new candidate; the recapture the guide described
  is refused under `investigative-v1`. After a 1.0 release,
  `npm run release:readiness` on later commits of `main` reports three gates
  failing by design, because the binding holds only at its carrier.
  `CITATION.cff` returns to `0.6.0` in the commit that declares `1.0.0` after
  a release candidate. No code changes.
- The address classifier no longer reads a dotted quad before a closing `::`
  as an address (`2600:8.8.8.8::`, for one). It read the text as an address
  and judged the words before the quad alone, so it could call such a text
  public. Node reads no such text as an address; hosts reach the classifier
  from a parsed URL and addresses from a resolver, and the scan proxy already
  refused, as a resolver failure, any string Node does not read as a literal.
  The proxy's test for that case now sees the guard's own refusal.
- A calm headline can no longer stand over a policy conflict or over a consent
  card. A policy that says cookies are not used, beside a cookie of the site's
  own, made the policy card warn while the headline stayed calm; a consent
  platform matched on the site's own host put a consent card under a calm
  headline. The policy card's count comparison and the choice of consent
  platform now live in the report facts, which the headline's severity ranks
  and the cards read, and a consent platform is read from the hosts of other
  sites only. No public string changes and no recorded field is read
  differently. Rendered before and after, the headline and board of each
  committed report read the same. The register's two open findings on this
  are closed as row RC-A (`docs/formal-verification.md`), and the suite's
  pinned minimums rise to 20 tests and 11 caught variants.
- A shared worker the scanner reached only after one of its scripts began to
  run is counted late whichever way the browser reports that script
  (fingerprint-observer@13, node-detectors-v24). The shared-worker attacher
  read the order of two messages: the main script's parse ahead of its
  breakpoint's answer meant the script may have run first, and a parse
  behind the answer meant the worker would pause. Chromium 158, the next
  toolchain epoch's browser, holds a script's parse back until the worker
  next returns to its message loop or pauses, and sends answers at once. A
  worker reached while its main script ran was then left waiting for a pause
  that could not come: the debugger stayed on, the readout counted the
  worker unread only after waiting 500 ms at each read, and one that went
  away within 10 ms, with no parse of it ever heard, was reported as one
  that ended before the observer could reach it. On Chromium 156 a worker
  whose main script names itself with a `sourceURL` comment was left waiting
  the same way, but was not reported as ended at once, since its parse is
  heard under the name it gave itself. The attacher now asks: behind its
  breakpoint, in the same step, it sets a breakpoint on the first line of
  every script with a condition that is never true, and reads from the
  answer which scripts the worker had compiled. A worker with any is late
  unless it pauses at its main script first, and a question refused, or left
  unanswered by a worker that is still there, counts as a script that may
  have been there. This helps a worker that answers. One that ends before it
  answers is still reported as one that ended before the observer could
  reach it: on Chromium 158, a worker that lives 3 ms and is reached 2 or
  4 ms late read so in 25 of 400 visits, against 191 of 400 before, in one
  run, and the share moves with the machine's timing. Two more rules come
  with it. The attacher acts on what its connection brings in the order it
  arrived. A socket can hand over an answer and an event behind it in one
  task, and the event was acted on first, so a worker that listed a script
  and then went away, both in one read, could still be reported as ended
  before the observer could reach it. And a breakpoint the browser refuses,
  or leaves unanswered for the command's bound of 5 seconds, makes the
  worker late with the debugger off, where it was left waiting with the
  debugger on. The two published sentences about the debugger's time on
  ("for a few milliseconds") are unchanged. A real-browser test reaches a
  worker mid-script and holds it to this: marked late, and its next command
  answered, within 250 ms, and not stopped by a `debugger;` statement at its
  script's end, which a debugger left on would stop it at for good. That the
  debugger goes off in the step that marks it late is held by the scripted
  tests of the same thread. The measurement epoch below says what moves.
- The image build no longer lets a vulnerable apt retry or fetch over plain
  HTTP. The apt that downloads during the build is the base's 2.8.3, the one
  CVE-2026-109518 names (remote code execution via hard link reuse during
  package download retries). The runtime image has been upgraded past it
  since 2026-11-06, but the two build steps that download ran that apt with
  its built-in default of three retries, from the base's plain http sources.
  Both steps now move the Ubuntu sources to https and fail if any source
  still names http, pass `Acquire::Retries=0` to every download, and pass
  `APT::Update::Error-Mode=any` to every index update, which otherwise exits
  0 when an index fails to download. A failed download now fails the build,
  and nothing retries it in place. The installed packages are unchanged.
  Nothing shows that a build was attacked.
- A cross-origin reader of the scan API can now read `Retry-After`. The CORS
  headers exposed no response header, so the static site's reader of a fresh
  report could not see how long a refusal would last, fell back to a few
  seconds of its own backoff and gave up while a one-minute window still
  stood. Every scan API answer now exposes that header.
- Two release gates that could not pass as written no longer block 1.0.
  `egress-backstop` and `log-retention` were first deferred to 1.1.0 by
  name, with their definitions, evidence producers and tests kept, and
  their deferral records were then removed with six gates (see Removed
  above). The rest of this entry describes the deferral as it first
  landed. Each accepted only a
  GitHub-hosted provider capture, which the readiness check reports as
  unavailable, and refused a hand attestation, so no evidence could satisfy
  either. Release 1.0 therefore claims neither protection: it verifies no
  egress boundary independent of the application's own guard, and it does
  not re-verify log retention. docs/v1-release-qualification.md says so, as
  do the README, RELEASE.md and the operations documents. With this change
  the readiness check evaluated 14 gates (15 since the `formal-verification`
  gate above) and listed the four deferred ones as deferred, with no verdict.
  The verdict and reasons of each remaining gate were unchanged (8
  unsatisfied then). The contract refused a manifest that dropped either
  deferral record or listed either gate beside its record. The 1.0 binding
  stopped requiring the two gates' evidence, and evidence bound for a
  deferred gate was still evaluated in full and counted against readiness.
  The readiness check now evaluates nine gates and lists two deferred.
- The toolchain comparison no longer reports a page's own variation as a
  toolchain failure, or as a pass. `toolchain:canary compare` judged each
  metric by the medians of three repetitions alone. In the committed 2026-09
  and 2026-10 receipts the guardian case's runs fall in two groups inside a
  single build, so two builds could fail or pass on how many of their runs
  drew each group. A metric now has three outcomes, decided in this order. It
  fails when every run of one build differs from every run of the other by
  more than the tolerance. It is inconclusive when either build's own runs
  spread by more than the tolerance. Otherwise the medians decide, as before.
  The command prints the rule, `median-with-within-arm-spread-v2`, and exits
  0 for a pass, 1 for a failure and 2 for an inconclusive result, which is
  never a pass. docs/toolchain-epoch.md says an epoch completes on exit 0,
  and that on exit 2 the record names each inconclusive metric and the
  release needs the owner's recorded decision. With the present panel at
  three repetitions most comparisons will be inconclusive on that case; the
  remedy is a panel change made before a capture. Results recorded earlier
  were judged by the earlier rule and are not judged again: the 2026-09 and
  2026-10 records each carry a dated line saying what their command prints
  from this rule on. The schema launcher now exits 1 for a failed compile,
  which had exited 2.
- The runtime image no longer lists one layer twice on a native build. That
  failed the container package inventory, and with it the Docker job of the
  first hosted run of the 2026-11 epoch (`6b2360cc`): nothing was published,
  attested or promoted from that run. The Playwright base stage held two
  steps that only check (`70d948a9` added the browser check beside the Node
  and npm version check). A step that changes no file adds the same empty
  layer each time, and every image built from that stage inherits both. The
  emulated linux/amd64 builds that qualified the epoch did not show it: there
  the step's commands leave Node's compile cache in /tmp, so one of the two
  layers is not empty. `f1047730` had fixed the same defect in the runner
  stage, and its test took the base stage to add one such layer. The two
  checks are now one step, and lib/toolchain-provenance.test.ts holds the
  base stage to that single step. Built natively for linux/arm64, the base
  stage went from 10 layers with the empty one twice to 9 distinct layers. No
  scanner behavior, report or identity changes.
- Claim texts corrected after a review. The formal verification register
  (`docs/formal-verification.md`), the bounded checks' docblocks and test
  titles, the private workspace's comments, docs/limitations.md and this
  file's entries for the case log and the policy PDF fix now state what each
  check or bound holds and where it stops. Some test titles and property
  strings say so too: the workspace's aggregates, import and gate tests, the
  CI cutoff-warning guard, the register's completeness test, four pins of the
  worker model, and the fold walk's F.domain property with the test named
  after it. No scanner behavior, test logic, report or identity
  changes.
- A policy PDF's parse kept its memory bound only while every memory reading
  succeeded (`59402b6d`). The parse runs on a thread of its own, bounded by
  an 8 s deadline (clamped to what remains of the scan), by V8's heap limit
  on the thread, and by 256 MiB of the thread's heap and external memory,
  which the scanner reads every 100 ms. A refused or unanswered reading
  switched that poll off for the rest of the parse, and Node refuses a
  reading taken before the thread has started, so a thread slower to start
  than the first poll ran watched only by the deadline and V8's heap limit,
  which does not cover decoded streams. The defect dates from the parse
  thread itself (`bb6806a9`, still `policy-text-cross-check@5`), so every
  build from it until this fix carried it. The earlier @5 builds parsed PDFs
  on the scanner's own thread, with no memory bound at all. A refused reading
  now clears and the poll reads again; once the thread runs, five refused
  readings end the parse as not read, and so does any reading left
  unanswered for 20 polls (at least 2 s). Parses whose every reading is
  answered within 20 polls end exactly as before. Outcomes move only one
  way, from read to not read (privacy-policy failed, load-failed, with the
  existing dropped policy-visit loss): a document past the memory bound that
  the old code read to the end is now not read; one that ran to the deadline
  now ends sooner, at the memory, stall or refusal bound; and a document
  inside the bound whose thread stops answering readings while it still
  parses is now not read where the old code read it. None of the parser
  tests' policy fixtures (the small, 64-page and CID-keyed policies) changed
  outcome under any condition forced in that commit's measurements; its
  synthetic stress documents did. The committed corpus cannot show which of
  its 1,395 policy reads (in 711 of its 1,029 reports) were PDFs, because
  publication replaces every path segment that is not a known route word,
  file extension included, and drops the segments past the sixth. Every committed report was scanned by 2026-10-19,
  before `policy-text-cross-check@13` reached production on 2026-10-24, so
  the corpus holds no @13 read, and no report outside it was checked. The
  detector version stays `policy-text-cross-check@13` for this fix because
  it is a resource bound: it restores the existing memory bound to parses
  that lost it and ends a parse whose memory stops answering, both in the
  existing not-read outcome, and adds no rule about what read text means
  (@13 itself came from a library move, which
  lib/policy-pdf-libraries.test.ts binds to the version; this fix moves no
  library). Resource bounds have kept their versions before: the parse
  thread and its bounds (`bb6806a9`) and the keystroke probe's bounded waits
  (`daca85ce`) reached production under `node-detectors-v6`, and the proxy
  DNS deadline (`acb70055`) under `node-detectors-v9`. Fixes that corrected
  what a published result claimed moved the version instead, such as
  `policy-text-cross-check@7` (`node-detectors-v9`, `8078dd73`) for a policy
  summary built from the wrong page and `policy-text-cross-check@12`
  (`node-detectors-v19`, `ac79ce96`) for reads cut short. The cost: r2
  reports this changes are told apart from earlier ones by their build
  commit, and v1 reports, which record none, only by the toolchain epoch's
  methodology, with which this fix reaches production and which names the
  Playwright move rather than this fix; and the 20-poll stall bound could in
  principle end a legitimate parse whose thread answers no reading for 2 s
  (the slowest answer observed was 303 ms).
- A visit whose page's renderer crashed now ends as a failed scan (HTTP 503,
  no declared cause) instead of a report. The scanner had no crash listener:
  after a crash each later read degraded on its own and nothing recorded a
  requests or cookies loss, so the visit returned a result whose request and
  cookie evidence read complete, and a pair with one crashed arm was published
  as an effect of the compared condition. A crash inside an after-scrolling
  check cuts the check short, where its final wait would have reported a
  window with no new host. The featured-scan runner retries a crashed page
  once. A visit that does not crash records exactly what it did before, so no
  report and no identity moves.
- A report carrying the scanner's own "Blocked a request that could not be
  verified as public" line now reads its request evidence as incomplete, in
  both report generations. The route guard removes a refused request's row and
  no producer records a loss for it, so the log read complete under a line
  naming a request the scanner had stopped (a green "No Google Analytics
  observed" over a refused Analytics request), and a pair in which the resolver
  failed on one visit published the missing requests as the condition's effect.
  Counts are worded as floors, request-based absences are qualified, the visit
  is not ranked or added to a distribution, and a pair refuses every delta that
  reads the request log. 104 visits in 77 committed reports carry the line. No
  saved report changes. The published statistics do: the primary cohort goes
  from 90 to 85 sites, every cohort stays above 50, and the 90th-percentile
  mark for third-party requests moves from 184 to 147, because three of the
  five sites that leave are among the heaviest. 48 index headlines now say
  "retained request log". Recording the loss in the scanner, or keeping the
  row as the proxy does, changes what a scan records and waits for a detector
  epoch.
- A consent comparison whose phase tags place every tracker request of the
  Reject-all visit in page load now says the services were contacted before
  the scanner clicked, at info, and says what the report cannot show about
  afterward. It read "contacted N ... in the visit that clicked Reject all" at
  warn. An untagged row, a row in the consent phase, a v1 report or an
  incomplete request log keeps the whole-visit wording.
- The Google Analytics card no longer asserts "no DoubleClick remarketing
  sync" over a report that cannot tell. The public sanitizer writes the sync
  host, stats.g.doubleclick.net, the same way as DoubleClick's ad-serving
  hosts, so the card's marker can never match a published report (none of the
  1,029 committed reports shows the detected card) and its absence was
  unsupported wherever such a row exists. On those reports (364 committed) the
  card now says the sync cannot be told, at info. Keeping the sync host's name
  through the sanitizer would be a change to the public string policy.
- Eight reader sentences that said more than the rows show: "Google Analytics
  was observed" for a request to googletagmanager.com alone (130 committed
  reports); a visit that "sent" the Global Privacy Control signal on the
  configured flag alone (173); "No requests to major-platform domains were
  recorded" without the lead's "catalogued"; a GPC pair's "Both visits still
  recorded review-worthy activity" when one did; "Off-site requests to
  <site>"; the Shields "remaining difference" when direct blocks exceeded the
  reduction (69, and now equally on the social card); "This failed or
  incomplete evidence" over a complete visit that is merely outside the ranked
  population; and "1 third-party requests" on the homepage cards. Also: the
  pixel card called any incomplete evidence a pixel decoding failure (24
  committed reports where the loss was in the request log), and the
  same-organization headline had no wording for an incomplete request log.
- The browser-signals table no longer names a host the report's own domain
  table lists as first party as an outside listener origin, which happened
  after a cross-site redirect. The cards already dropped such origins.
- The third-party cookie card states a count from an incomplete cookie
  snapshot as the snapshot's, not the visit's (30 committed reports).
- A reviewed clarification now joins a headline's own qualification instead of
  replacing it (484 committed reports).
- Every percentile scope now says that visits with capped or incomplete
  request evidence are left out of each mark and tend to be the heaviest
  pages, so a mark can sit lower than the cohort's true one, and
  [docs/limitations.md](docs/limitations.md) works the figures. This states
  the limit and does not remove it.
- A visit with no recorded main-document status is no longer ranked against a
  distribution the corpus builder leaves it out of. No committed report is
  affected.
- The scanner refuses every IPv6 destination outside global unicast
  (2000::/3). A list of named exclusions treated the rest of the reserved
  space as public and dialed it, including ranges overlay networks borrow. It
  also reads no IPv4 octet with a leading zero as decimal, and the scan proxy
  pins the address literal it verified, never the string it was handed, so
  "8.8.8.8." cannot be resolved a second time unchecked.
- The page waits for a synchronous scan's answer as long as the server may
  take to give it (queue wait, one visit budget per visit, a check's own
  phase, and a margin), from one module both sides read. It gave up after 10
  seconds, which ended most scans in the documented default mode after the
  visit had been charged.
- An after-scrolling check that an asynchronous scanner ran as a job now shows
  its result. The poller refused every completed check as not matching its
  reserved report, because a check saves nothing and so has no share. A check
  result that can no longer be shown after a reload says so.
- A request that gets no usable answer says so in the page's own words, and
  an answer with no readable reason is named with its HTTP status, instead of
  "Failed to fetch" or "invalid JSON". The page offers an unreachable scanner
  as one possible cause and does not state it, because a refused redirect and
  a lost answer look the same to it; a scan request or a cancellation adds
  that it may or may not have been received. An access key holding a
  character a request header cannot carry (a pasted zero-width space) is
  refused before anything is sent, with a sentence that names the key.
- A result opened from a file says so at the top, and the result surface and
  the comparison panel state when each visit started. They print a start only
  when the file holds one canonical instant, the form the scanner writes;
  anything else reads "not recorded in a readable form", so an opened file
  holding "1" or a bare date no longer prints a time that depends on the
  reader's time zone. Category pages call a row an included visit, not the
  latest one, and count one site as "1 site". A comparison list says it was
  cut only when it holds more changes than it shows (a list of exactly 100 was
  called cut), and says the rest can be worked out from the JSON instead of
  calling it unrecoverable.
- The managed read path refuses a schema v2 revision 1 report. No producer
  writes one and a genuine one was already refused, so the branch only ever
  served a planted report on its declared redaction version alone. A Node
  run's egress label and a v1 comparison's run names are held to their closed
  lists on read. A file a person opens still reads revision 1.
- `verify:report` opens every anchor's proof and fails when one does not
  commit to its head, says whether the log names an anchor over the report's
  entry (as the log's claim, with the command that checks it, never as a
  witness) or names none yet, no longer calls the log append-only, and exits 2
  for "Consistent" (0 only for "Verified", which never means an anchor was
  checked).
- CI runs both append-only history gates against the last promoted revision
  as well as the previous tip of main. The previous tip alone let a rewrite
  pushed in a failing run be compared with itself on the next push. The
  transparency-log gate refuses a non-empty log that is absent at its base.
  A run whose commit is behind production is refused by name, because the
  release gate accepts a green run of any commit reachable from production.
  Not yet run on GitHub.
- With `SITE_BEHAVIOR_LAB_TRUST_PROXY_HEADERS=1` the Node scanner keys its
  limits on the rightmost `X-Forwarded-For` entry and ignores `X-Real-IP`,
  which a caller behind an appending proxy could set to choose a new identity
  per request. Upgrade note: a proxy that sets only `X-Real-IP` and passes the
  caller's own `X-Forwarded-For` through was safe under the old rule and is
  not under this one; it must now write or append `X-Forwarded-For` itself.
  Every rate limit and quota counts an IPv6 /64 as one client, and a peer
  written with a port, in brackets or with an interface zone is keyed as its
  bare address (a proxy that records the peer's port gave one client a new
  allowance on every connection).
- `/api/health` no longer reports scans as unavailable while a routine
  retention backlog drains; it takes the rule publication uses and reports a
  pending continuation in its own field.
- `/api/health` reports scans as unavailable while the report store is full.
  It said available while every finished scan's publication was refused,
  because its pass asked the capacity question with nothing incoming. The
  pass now answers for one publication made after it, in a new field,
  `checks.reportStore.capacityExhausted`, apart from `retentionHealthy`
  (a full store has lost nothing). `scansAvailable` and
  `capabilities.savedReports` are false while it is true. Operator note: the
  production-health monitor requires `scansAvailable`, so a full production
  store now fails that monitor instead of passing it. The verdict can lag the
  commit path by one cached probe (30 seconds).
- The private durable-job preparation and activation routes refuse while the
  durable flag is off.
- Reader-facing statements corrected to match the code: the glossary's
  provenance and catalog-match entries, the input test's and the Shields
  match's scope, the privacy page's account of the rate limit's stored hash,
  the scan form's visit order, the README's limits and configuration tables,
  the runtime image's package managers, and the single-node runbook's
  commands. [docs/limitations.md](docs/limitations.md) gains the subframe
  limit of the listener findings, favicon requests the automation layer
  aborts, the disabled HTTP cache, guard-refused requests, and a v1 report's
  silence when the CNAME step had no time. SECURITY.md warns that a scanner
  with no access token answers any web page its operator's browser visits.
- The producer suites under `scripts/` and `research/` run through the lanes'
  own guard (`scripts/guarded-test-stage.mjs`). Bare `node --test` passes a
  stage with a named suite missing, and passes a suite whose process exited 0
  before delivering all its results, which dropped 45 results of a lib test on
  2026-10-21; the lib lanes were guarded against both and these ten stages
  were not. The corpus-overview group and the stage that tests the lanes
  themselves still run bare, and a test names them as the only two.
- The methodology page, the README and [docs/limitations.md](docs/limitations.md)
  now say which storage a visit reads: local and session storage keys in the
  top frame. IndexedDB and Cache Storage are not read, and no public page said
  so; the three places said only "storage". Nothing a scan records changes.
- Tests the suite lacked, each shown to fail with its guard removed: a pair
  the claim policy refused never tells the consent story; the strict history
  key changes with each fingerprint it is built from; an admitted scan runs
  through the real front Worker.
- The policy test that counts proxy transactions no longer depends on the scan
  browser's build age. Chromium stops applying its built-in HSTS preload list 70
  days after its build, and Playwright 1.63.0's Chromium passed that point on
  2026-11-03, so the test's Google pixel stopped being upgraded to https and the
  homepage cost one transaction less. That test's pixel is now on a name outside
  the list. A new test records, through a local proxy, whether the scan browser
  applies the list. It first recorded the lapsed state; the 2026-11 toolchain
  epoch flips its expectation to applied, so a browser that stops applying the
  list fails by name. [docs/limitations.md](docs/limitations.md) says what the lapse changes in a
  report, and the 2026-09 toolchain record notes that its two builds also
  differed in it. That fix itself moved no scanner behavior, report or
  identity.
- A check after scrolling no longer gives a request a call stack when the page
  requested the same URL again after the scroll window: a worker's request could
  take the stack of the page's later one. Every counted request to such a URL now
  reads as not observed, so a URL polled across the window's end loses what it had,
  and a check that lost a page request to a bound carries no call stacks. Two cases
  stay open and are pinned as they behave: an observation the page never reported,
  and a later request whose page event comes after the evidence is built.
- Corpus cohorts are keyed on the detector registry too, so a refresh can
  no longer pool one methodology's detector epochs: thirteen registries
  (node-detectors-v11 to v23) share one methodology. The key leaves
  the registry to the methodology only for node-detectors-v2 to v4 and the
  one PageGraph registry, none of which ever shared a methodology with
  another, so every committed cohort keeps its id and every published
  number is unchanged. The corpus artifact and export carry the registry
  (null where the key leaves it out), and the corpus refresh stays paused
  until the next one is reviewed under this key.
- The consent probe counts a hit on light-DOM content slotted into a control
  as a hit on the control (consent-control-and-state@5, node-detectors-v23).
  The hit test names the slotted label itself, which is neither the
  control's descendant nor a shadow host, so through @4 such a control read
  as not visible and was never clicked, while a real click on its label
  reaches it. The slots are read from the control's side, so closed roots
  count too.
- The fingerprint observer no longer drops a shared worker that went away
  while held (fingerprint-observer@12, node-detectors-v23). One that went
  away before the observer's install answered is unread, so the evidence
  reads as incomplete: the automation layer's release can let a held worker
  run, and that resume can be reported after the worker is gone or not at
  all. One that went away after the install answered is read from what the
  observer recorded. Through @11 both were excluded as having run nothing,
  and the second one's evidence was dropped. Older reports keep their
  identity; a comparison across the epoch refuses detector findings and
  consent verification.
- A check after scrolling no longer hands one request another request's
  call stack when a URL was observed more often than its scroll window
  requested it (it keeps observations until it builds its evidence, so a
  later request to the URL can be observed too); unless every such
  observation adds the same stack, its requests are shown with none.
  Inspect's stacks are unchanged.
- The Shields copy says the list-blocking numbers come from Site Behavior
  Lab's list-based simulation, which can differ from Brave Standard on a
  page's requests to its own site. The simulation applies every list to every
  request; Brave's default Standard setting skips most of these lists for
  such requests (brave-core `c664e847`, confirmed natively on one site). The
  classification card no longer says "An actual Shields visit blocks these".
  The report details, methodology page, glossary, scan-mode hint and
  limitations change; no stored report, count or identity does. The
  limitations page also names the iOS-only default list the snapshot
  carries, which desktop Brave never loads.
- The synthetic-input card's title says the test value appeared in requests
  to its recipients, as its lead already did, instead of that it "reached"
  them. A request the scanner's own guard refused still names its recipient
  (the page sent the value), so "reached" claimed a receipt the evidence does
  not show. Filed by the external review of 2026-10-28 (item 1); the
  measured evidence and the report's other wording are unchanged.
- The consent probe reads a control as CSS does (consent-control-and-state@4,
  node-detectors-v22). A control set back to `visibility: visible` inside a
  hidden ancestor, or to `pointer-events: auto` inside one that takes no
  pointer input, is visible and clickable, as a real click finds it; through
  @3 either ancestor value hid or disabled it. And a hit on a shadow root's
  host is followed into that root, level by level, until it names the
  control: an overlay inside the root retargets to the same host, so through
  @3 a covered control in a known CMP's shadow root read as visible and was
  clicked. Filed by the external review of 2026-10-28 (items 3 and 4).
- A shared worker the fingerprint readout saw held, whose attacher channel
  then closed before the worker made another move, is an unread realm and
  leaves the fingerprinting evidence incomplete (fingerprint-observer@11,
  node-detectors-v22). Through @10 it was excluded as having run nothing,
  although the hold last seen may already have broken, while the same loss
  before the readout counted it unread. Item 5 of that review.
- node-detectors-v22 moves the fingerprint observer and the consent probe
  with the registry (`8e5f4258...a5f9` to `e4367c5d...ff68`). The two v26
  producer rows close to frozen literals that hash as they ran, every other
  Node and PageGraph row is unchanged, and two v27 rows open; the
  obligations, public strings, normalization and methodology do not move. A
  temporal comparison across the epoch refuses detector findings and consent
  verification.
- The scroll check no longer names a page request's script host for a
  dedicated worker's request to the same URL. When a URL has more requests
  than the page's DevTools session observed and only some are counted, none
  of its counted requests takes a call stack, and each counts as not
  observed. Inspect's output is unchanged. Item 2.
- The comparison panel's "entities only with" lists read each request's own
  catalog match, as each visit's own report does, so request order on a host
  with two entities no longer moves an entity between the lists, and a host
  redaction merged (one Google row among nine on `{label}.google.com`) no
  longer counts its unmatched requests for the entity. The stored v1 diff
  keeps the domain-summary rule the v1 reader reconciles it with, so every
  stored v1 comparison still reads. Item 6.
- The request log keeps an applied resource-type filter visible after
  switching to a comparison visit with no request of that type: the select
  shows "ping (none here)" over the empty table instead of "All types". Item 7.
- A finished in-process scan job leaves memory when its 75-minute window
  from admission ends, with or without another job call; before, only a job
  call pruned it. Item 8.
- Two history visits recorded at the same instant get no since-last delta,
  nor does a newest visit with two visits tied just before it; the direction,
  or the visit compared with, had come from which report id sorts first. No
  committed report is tied. Item 9.

- The disclosures say what fingerprint-observer@10 does with shared workers
  (owner call 6). docs/limitations.md, the methodology page and the coverage
  boundary's cross-realm entry, which said through @9 that shared-worker code
  goes unobserved, now say that the scanner holds each shared worker at its
  main script and reads its canvas, font and WebGL use with the page's own
  observer, credited by the ownership rule; that a shared worker reached
  late, one started before the hold could land, one the automation layer's
  own DevTools session let run while it was held, or a module shared worker
  with a static import, is never read and marks the evidence incomplete;
  that one which ended within 10 ms of starting has its own sentence, quoted
  word for word; that Chromium gives a shared worker no Worker constructor;
  that worklets are still not instrumented; and which reports read no shared
  worker (`fingerprint-observer@9` or earlier). The limitations page also
  gives the hold's cost in every arm (a median of 6 to 11 ms before a held
  shared worker's first statement in local measurements, at most 51 ms with
  the attacher alone under load and 11 ms in 40 whole scans), says no arm
  installs the GPC signal into a shared worker, and words the counts caveat
  as traffic: "SharedWorker traffic and WebSocket activity are not recorded
  beyond the disclosed boundaries". It also gives the debugger window as wide
  as it is: a worker held at its main script is let run with the debugger
  off, and every late shared worker but one already running when reached (its first pause at another script or not the breakpoint's, its
  main script run before the breakpoint took effect, or its hold broken by
  the automation layer's release) runs with the debugger on for a few
  milliseconds, until the attacher's `Debugger.disable` lands, so a
  `debugger;` statement in that window pauses it until then (about 1.7 ms,
  once, in local runs). The methodology page says so in a clause, and the
  attacher's docblock no longer says the debugger goes off at once for a lost
  race. The README and docs/capabilities.md make no claim about shared-worker
  code, and their traffic lines stay true, so they are unchanged; the GPC
  disclosure is unchanged. Two boundary tests pin each claim to the code that
  makes it true (the observer version, the bound, the late reasons the thread
  classifies, the readout's unread rule, markLate's `debuggerOn` for every
  late class and the broken hold's own disable, the GPC installer's one worker
  kind), and a scanner test holds the ended-at-once line and its quality line
  to both contexts: the fresh result's v1 and public r2 reports, and the
  store's sanitized report that saved, shared and exported reports read.
- A shared worker whose hold at its main script ended before the
  fingerprint observer was installed is an unread realm, not a read one
  (fingerprint-observer@10; the defect never shipped). Any DevTools client's
  release of a worker, `Runtime.runIfWaitingForDebugger` or a waiting
  session's detach, ends a pause the worker is in, instrumentation pauses
  included, and Playwright's browser session detaches every shared worker as
  it attaches. When that detach reached a worker the attacher had just
  paused, the worker ran its main script with no observer, the install
  evaluated only at its next pause or task, and the attacher reported it
  installed and released, so the readout read the realm complete on the
  install's empty snapshot. In local loads of a page whose shared worker reads
  the unmasked WebGL renderer and a canvas, that happened in 3 to 9 of 50 to
  60 unloaded loads and 2 or 3 of 200 concurrent ones, each with a hold of 37
  to 118 ms against a median of 5 to 9. The attacher's thread now treats a
  resume of a held worker, or a pause at one of its statements, before every
  install command answered as a broken hold: the worker is late
  (`resumed-while-held`), the debugger is sent off at once, and nothing
  reports it installed or released; the main thread never presents a late
  worker as held, installed or released. A resume behind the answers is the
  hold's own end. In two runs of 120 unloaded loads, each of the 24 broken
  holds came 0.4 to 1.8 ms after the pause, with the attacher's own release
  already answered before it, so the release was Playwright's; in the second
  run the debugger stayed on for 2.5 to 5.3 ms after the resume. The readout
  no longer settles on that lagging view either: a shared worker the main
  thread sees held, at the freeze, after reaching, or attached during the
  drain, waits for its next move within the drain's bound, since the thread
  may already have broken the hold with its "late" report still in flight.
  Late reads unread; released, died while held, or still held at the bound is
  excluded as before, so the change only ever turns an exclusion into an
  unread realm. With the fix, every held worker of 200 loaded, 200 concurrent
  and 120 unloaded loads had its calls read (200, 195 and 112 held), and every
  broken hold read unread; in the production base image (linux/arm64), 199 of
  200 loaded single and 199 of 200 concurrent loads held in each of two
  passes, and 117 then 120 of 120 unloaded, every miss `resumed-while-held`
  and unread. A real-Chromium case makes the break certain: a second DevTools
  client releases the worker inside a test-only wait in the hold.
- The scanner reads a page's shared workers (fingerprint-observer@10,
  node-detectors-v21; shared-worker coverage brief, approved 2026-10-26,
  calls 1 to 6). Each visit registers its browser context with the shared
  browser's one shared-worker attacher, which holds the visit's shared
  workers at their main script while the fingerprint observer is installed,
  so a shared worker's canvas and WebGL calls now publish as the visit's
  evidence, its unmasked WebGL vendor and renderer reads included,
  credited to the page when its script is of the main document's origin and
  that document was current at its creation, and read unscoped otherwise.
  Through @9 every shared worker was an unread realm: the visit carried the
  Web Workers line, a fingerprinting capture loss and a partial detector. A
  shared worker the attacher reached late, or one the attacher could not
  serve (a start or a registration that failed), is still an unread realm.
  A shared worker the attacher never reached that ended within 10 ms of its
  creation, by the attacher's own receive times, has its own line, "The
  page started 1 shared worker that ended within 10 ms, before the
  fingerprint observer could reach it, so whether it ran any code is not
  known." (with a count of 2 or more, "The page started <n> shared workers
  that ended within 10 ms, before the fingerprint observer could reach them,
  so whether they ran any code is not known."), and its own r2 capture-loss
  detail, `fingerprint-shared-worker-ended`, under the fingerprinting family
  and apart from `fingerprint-observer`; it is not a budget. Readers still
  treat the visit's fingerprinting evidence as incomplete for it (owner call
  3b), so the line censors exactly what the Web Workers line censors, and
  the r2 reader's note words it as the line does. Its bound, detail and
  words live in one dependency-free module, lib/shared-worker-ended-at-once.ts,
  which the scanner, the loss contract, the presentation, the censorship
  notes, the comparison rules and the v1 store's sanitizer share. The
  detector is partial on that loss alone, which detector-obligations-v3
  admits (an alternative loss on the partial fingerprint row); v12 to v20
  keep detector-obligations-v2. In a consent visit, a shared worker read at
  the read just before the click no longer makes that boundary incomplete,
  so the page's own fingerprint detections are placed by phase again; one
  that ended at once makes it incomplete, with its loss at that read's
  phase. GPC stays dedicated-only. Identity: the registry moves from
  node-detectors-v20 (`30f7aa03...ae75a`) to node-detectors-v21
  (`8e5f4258...a5f9`), and recomputing it with only the registry version, the
  observer version and the obligation contract restored reproduces
  `30f7aa03...ae75a`; detector-obligations-v2 (`502d1490...0f2b`) to v3
  (`f023d19e...18b2`); the public string policy (public-string-policy-v4)
  from `bc719d41...844e` to `3a2328d7...a1a1` through its pattern label,
  scanner-warning-patterns-v9 to v10, alone, which admits the line's two
  forms and nothing else. The Node and PageGraph normalizations move with
  it, and `bc719d41...844e` joins SUPERSEDED_R2_NORMALIZATIONS for both, so,
  as at node-detectors-v15, no report published before this epoch compares
  over time with one after it, for any family. The two v25 producer rows
  close to frozen literals that hash as they ran (`5c649d27...6ce4`, the
  parent's live pair), the PageGraph canvas-evidence row closes the same way
  (`5608cd93...3ae8`), and two v26 rows and a PageGraph row open; dumped as
  canonical JSON at 83e21bbd and here, all 85 Node and 21 PageGraph rows of
  the parent are byte for byte unchanged, ids and order included. Reports
  already published keep their detector version. Tests: the scanner suite
  runs each shared-worker case with the attacher on and off (a test-only
  switch that leaves the scanner as it was through @9), reads a shared
  worker's canvas and another's WebGL in two concurrent visits of one
  browser, takes a shared worker that ends at once through the real r2
  builder, the obligations, the evaluator and the store's sanitizer, in
  observe and consent visits, and shows that with the attacher on and off
  every evidence family but the shared worker's fingerprint evidence, every
  other detector and loss, and the dedicated worker's counts are the same;
  the v1 and r2 parity property models both reads of a shared worker that
  ended at once; the validation matrix gains two real-Chromium cases (38).
- The scanner can now hold a shared worker at its main script and install
  the fingerprint observer there (shared-worker coverage brief, approved
  2026-10-26, calls 1, 1b, 4 and 6). New in lib/shared-worker-attacher.ts:
  one attacher per shared browser, on a worker_threads thread of its own,
  with its own DevTools client and a browser-level auto-attach filtered to
  shared workers. A shared worker of a context no visit registered is
  detached in its attach event's own step and nothing else is sent to it.
  For a registered visit's worker the thread sends `Debugger.enable`, an
  instrumentation breakpoint before any script and the release of its own
  start-up hold in that step, and on the first pause, only when it is at the
  worker's main script, the fingerprint installer's own commands, then turns
  the debugger off, which resumes the worker. A worker reached late (its
  first pause at another script, a main script parsed before the breakpoint
  with no pause ahead of a later answer, or already running) gets nothing
  installed and reads unread. The installer
  (lib/worker-fingerprint-realm.ts) hands the thread its commands with a new
  "shared-worker" realm of the observer, judges the answers by the
  dedicated install's own rule, reads the stream and the barrier through the
  thread in the order its connection received them, and credits a shared
  worker to the visit's main document only when its script's origin is that
  document's and the document current at its attach, read on the thread's
  own connection, is the main frame's at the freeze; otherwise it is
  unscoped, never excluded. The readout's shared terms stand apart from the
  dedicated ones, which they never move, and a shared worker the thread
  never reached that ended within 10 ms of its attach is counted apart from
  the realms that ran unread. GPC stays dedicated-only: the GPC installer
  names dedicated workers as its only kind, and a shared construction is a
  GPC loss whether or not a shared attach exists. The scanner does not use
  the attacher yet, so no report changes in this step. Real-Chromium cases
  install the observer at the main-script pause of a classic blob, an http,
  a module, an importing and a closing shared worker and of one that tries
  to start a dedicated worker (Chromium 153 gives a shared worker no Worker
  constructor, natively), with no crash; a module worker with a static import
  is reported late; a deliberately late attacher reads unread; two
  concurrent visits each read only their own worker.
- A check after scrolling's result now shows its answers and labels (build
  brief approved 2026-10-25, section 4, owner calls 2, 3, 4 and 6). The line
  for requests that got no answer sits after the traffic line, before the
  analytics events. A labelled window's hosts split under up to three
  headings, each list labelled by its own heading. In the events section
  each destination carries its state in brackets before its colon, and
  Brave's own account of its Standard setting follows the note for an
  address on the site itself, once. The caveats begin with the report's
  matching caveat and the approved blocking caveat when a label shows, or
  with "This check could not compare its requests with the default filter
  lists of Brave Shields." when the scanner's list engine was not loaded. A
  result without labels, an older container's included, shows exactly the
  panel it did. The panel and its copy stay in the evidence explorer's lazy
  chunk (client-boundary test). The below-the-fold coverage-boundary entry,
  README, docs/capabilities.md and the methodology page say a check counts
  only answered requests and can show the same visit's list matches, pinned
  by the boundary test, and docs/limitations.md names the new fields beside
  the divergence from the RFC it records; docs/scan-report-v2-rfc.md is
  unchanged. The static smoke renders the panel from the shells the real
  scanner wrote for the answers and labels fixtures' pages, and for the
  labels page with its list engine unavailable, on a desktop and a phone.
- A check after scrolling now labels each host it lists, and each analytics
  destination, with how its counted requests compared with the default
  filter lists of Brave Shields in the same visit (build brief approved
  2026-10-25, part B, owner calls 3, 4 and 6): matched, no match, or not
  compared, the strongest across them. The labels read only what the
  scanner's page route already records for every request, check requests
  included: the requests its metered engine wrapper ran on
  (`shieldsClassifiedRequests`) and the decisions it stored
  (`shieldsMatches`). No engine is called for them, and a request outside
  the classified set reads as not compared even when a decision was stored
  for it, as an ineligible request's `false` is. A listed host takes the
  strongest state across every raw host it stands for, through the raw-host
  mapping the call-stack join uses, and a destination the strongest across
  the beacons grouped into it. The evidence carries an optional
  `filterLists`, "compared" or "unavailable" (the engine not loaded), only
  beside a listed host or an event destination; with "compared", every
  window that ran carries `matchedHosts` and `uncomparedHosts`, the listed
  hosts in those states in listed order, and every destination its `lists`.
  A part the closed validator refuses is dropped alone, and a result
  without labels, an older container's included, still validates. The
  result's copy splits a labelled window's hosts under up to three
  headings, brackets each destination's state before its colon, adds
  Brave's own account of its Standard setting once beside a labelled
  destination on the site itself, and adds the report's matching caveat and
  the approved blocking caveat once when a label shows, or, without the
  engine, "This check could not compare its requests with the default
  filter lists of Brave Shields." The heading for hosts not compared is a
  corrected draft: the approved "`<i>` were reached only through redirects,
  which this check does not compare with the lists:" names a reason the
  evidence does not carry, so it reads "`<i>` had no request this check
  compared with the lists; it does not compare requests that followed a
  redirect:", the approved text beside it. A serial-lane fixture, through
  the real scanner, its engine and the vendored lists, shows all three
  states, a listed host over two raw hosts in different states, and the
  site's own GA4 address matched.
- A check after scrolling now counts a request only once its host answered
  it, with a response at any status (build brief approved 2026-10-25, part A,
  owner calls 1 and 2). Until now the check took a request the scanner sent
  as reached, so a host that never answered was still listed, and its
  requests still counted toward the call-stack counts, the event counts and
  the traffic line. The scanner now feeds the check its page's response and
  requestfailed events, attached in runScrollCheckPhase once the envelope is
  built and detached in its finally, so neither listener exists during the
  ordinary visit, and no failure's error text is read. A host is listed when
  its first request started in the window and the scanner sent it, and one
  of its requests there was answered, so a failed first try followed by a
  good retry still lists it; the request counts, the call-stack join and the
  decoded analytics beacons count answered requests only. Each window
  carries an optional `unanswered` count, only when above 0: the requests
  the scanner sent, other than the page's own navigation, that got no
  answer, among those it would otherwise have counted (a third-party
  request, or a beacon in a decoded format, the site's own hosts included),
  each once; a request the scanner refused is never one of them. The settle
  after the windows now waits, under its one bound of at most 5 seconds
  within the deadline, for the routing decisions in flight and then for an
  answer or a failure for every request the scanner sent in the windows it
  reports, and ends as soon as everything is in. The result's copy gains one
  line, "`<n>` requests got no answer before the check ended, so they are not
  listed or counted." (approved, as the single total; the singular is
  drafted). A serial-lane fixture shows, through the scanner's route, that a
  sendBeacon beacon, a keepalive fetch, an image, a 204, a 404, a 302 and its
  hop to a new host, and a dedicated worker's fetch each receive a response;
  that a refused plain-HTTP connection, a refused tunnel and the scanner's
  own refusal reach the page as failures; that an answer landing after the
  scroll window but within the settle counts; and that one past the bound
  does not. The check's invariant tests pass unchanged.
- A check after scrolling's result now shows the analytics events it
  records, in one section folded by default like the call-stack section,
  after the lists and right before how the check ended, under "Analytics
  events the page sent" (build brief approved 2026-10-25, section 4, owner
  calls 2 and 3). Opened, it reads the window without input as one count
  line ("In 10 seconds without scrolling, the page sent 1 analytics
  event."), then the scroll window by destination ("While scrolling, it
  sent 9:", then "GA4 events to *.example.com, an address on this site:
  page_view twice, scroll (90%), scroll depth 20%, 40%, 60%, and 1 custom
  event whose name this check does not show."), a note for each format that
  an address on the site itself receives, naming no company, the requests
  not read in full, and the scope and timing caveats, in the approved words.
  Lines the approved copy has no text for are drafted and await the owner: a
  scroll window that sent none ("While scrolling, it sent no analytics
  event."), an event sent more than once ("page_view twice", "load 13
  times"), and a destination whose events are all custom (the approved
  custom clause without its "and"). And where a bound could have applied,
  the approved "`<n>` requests could not be read in full, so some events may
  be missing." would be false for requests read in full and only not listed,
  so it reads "... could not be read in full or were past this check's
  limits, ..."; the approved text sits beside the draft. The section and its
  copy live in the evidence explorer's lazy chunk, and the decoder and the
  builder reach no client bundle (client-boundary test). The copy test runs
  a truth table over the evidence shapes the validator admits and pins the
  section the real check writes for the fixture page. The below-the-fold
  coverage-boundary entry, README, docs/capabilities.md and the methodology
  page say a check can show the GA4 and Adobe Analytics events it saw sent,
  in its immediate result only, pinned by the boundary test;
  docs/limitations.md and the README's limits name what recognizing the two
  formats by path misses, a renamed collection endpoint and Adobe's newer
  Web SDK; and the static
  smoke renders the section from the check shell the real scanner wrote:
  folded before the outcome, opened in the approved words and axe-clean,
  absent without events, and on a phone a 44 px summary with no sideways
  scroll.
- A check after scrolling now records the GA4 and Adobe Analytics events its
  page sent in each window, the site's own collection addresses included, in
  its immediate result only (build brief approved 2026-10-25, owner calls 1
  to 3: names under option c, both windows, first-party addresses labelled by
  format). Only the check's own recorder decides which requests count, by its
  window and decision rules: one that started inside the window, that the
  scanner sent, that is neither the page's own navigation nor a redirect hop,
  and whose address is in a decoded format. Unlike the host lists, the site's
  own hosts count, since that is where its collection addresses are. The
  scanner hands the recorder its own bounded body helper, which the check
  calls only for those requests, when it builds its evidence, keeping
  nothing. Each window decodes at most 200 beacons and lists at most 10
  destinations and 20 event lines per destination; what a bound leaves out,
  and any body truncated, unreadable or in no recognized shape, is counted
  once in `notDecoded`. The check's `scrollCheck` block gains an optional,
  closed `events` with a `control` and a `scroll` part, each null exactly when
  its window is, carried only when a window received an event or could not
  read one in full: per destination, its format, its published host, whether
  it is on the visited site, its beacons, its events by name and percent with
  counts, and its custom events. The validator admits only the shared
  vocabulary's words, a percent only on GA4's scroll event or a scroll depth,
  at most one event per Adobe beacon, and the order rules the builder sorts
  by; events that fail it are dropped and the rest of the check kept.
  lib/scroll-check-events.test.ts pins the rules over the real check on a
  virtual clock, and the serial-lane lib/scroll-check-events-fixture.test.ts
  runs the real scanner over a local page (a timer's GA4 beacon without
  input; while scrolling, GA4 batches by sendBeacon to the site's own tagging
  host, one body past the scanner's cap, and Adobe links by image and by
  POST) and through the scan API, where the client reads the shell and
  nothing is saved. The check's existing suites, its invariant tests
  included, pass unchanged, and docs/limitations.md names the new field.
- A new decoder, lib/analytics-events.ts, reads the GA4 and Adobe Analytics
  events a request carried, for a check after scrolling (build brief approved
  2026-10-25, owner call 1, option c). It recognizes the two formats by path
  and format parameters, never by host, so a collection address on the site's
  own domain is decoded too: GA4's `/g/collect` with `v=2` and a `G-`
  measurement id, whose URL's `en` is one event and each line of a batched
  body another; and Adobe's classic `/b/ss/` beacons, from the URL or from a
  urlencoded body, each one event named by its link type. A GA4 name in
  Google's documented vocabulary (lib/analytics-event-vocabulary.ts, which
  the evidence validator will read too) is shown as catalogued; every other
  GA4 name, and every Adobe link name, is generalized to "custom event" unless
  it reads as a scroll depth (it contains "scroll", also "depth", "tracking",
  "percent" or a % sign, and exactly one integer from 0 to 100), which is
  shown in the scanner's own words as "scroll depth <N>%". Only two values are
  read: GA4's percent_scrolled on its scroll event, kept only as an integer
  from 0 to 100, and Adobe's link name, for that test alone. A body is read
  only for a request in a decoded format, through a reader the caller hands
  in, and a truncated, unreadable or unrecognized body is reported as not read
  in full, never guessed at. The decoder reuses lib/pixel-events.ts's
  isSafeEventToken, buildEventVocabulary, catalogEventName and
  CUSTOM_EVENT_LABEL, the first three now exported unchanged; the report's
  own pixel-events detector (pixel-request-decoder@6) gives byte-identical
  output, by its unit tests and by a seeded harness over 40,000 pixel inputs
  run at the parent and at this commit. Nothing uses the decoder yet;
  lib/analytics-events.test.ts pins both formats, the batched lines, the
  vocabulary rule, the matcher's positive and negative cases, the one value
  read, the body's coverage, and that no other parameter or value reaches its
  output.
- A check after scrolling's result now shows the call-stack hosts it records,
  in one section that follows the scroll window's host list, folded by
  default under "Which scripts asked for them" (owner call 2, 2026-10-24),
  and only when the list carries stacks. Opened, it reads each host's stacks
  in Inspect's approved words prefixed by the host ("pixel.charlie.com: 1
  request. Scripts on the call stack, innermost first: static.bravo.org then
  cdn.alpha.net."), the hosts that came with no call stack once, the redirect,
  no-named-script and unobserved cases once each, worded for "these hosts'
  requests", and Inspect's caveat verbatim. Two lines are not the approved
  text and await the owner: the approved "`<host>`: `<n>` more requests had
  other call stacks, not listed here." would be false for requests past a
  bound of the recording, which the same count holds, so it reads "...
  more requests are not broken down here, because the check shows at most 3
  call stacks per host and keeps a bounded number of them." (the cap clause
  only beside three listed stacks); and requests with no stack to hosts that
  also had stacks, which the approved copy has no line for, read "`<n>` more
  requests to these hosts came with no call stack, so no script is named for
  them." The section and its copy live in the evidence explorer's lazy chunk,
  never in the homepage's own code (client-boundary test). The
  script-to-request-causality and below-the-fold coverage-boundary entries,
  README, docs/capabilities.md and the methodology page say a check can show
  call-stack hosts for the hosts it first contacted while scrolling, in its
  immediate result only, and the static smoke renders the section from check
  shells the real scanner wrote, folded, opened and absent.
- A check after scrolling now records, for each host its scroll window lists
  as first contacted (at most 20), which scripts were on the call stack of
  the requests the check counted for it, under Inspect's rules, in its
  immediate result only (build brief approved 2026-10-24: the scroll window
  only; hosts only, at most 3 stacks per host, no script addresses). The
  stacks come from the CDP session the scanner already opens for attribution,
  which stays attached until cleanup, after the check; no session, page
  listener, command or domain is added, and the ordinary result is equal with
  and without the check, thrown or timed out, as before. Only the check's own
  page-request recorder decides which requests belong to the window and
  counts them; the stack recorder notes the scripts and documents requested
  from the navigation's start to the end of the window, keeps the session's
  third-party observations from one second before the window opens until the
  check builds its evidence, bounded by the check's 500-request allowance,
  and joins them per URL, in arrival order, to every request the window
  recorded for each listed host, counted or not, so a refused request never
  hands its stack to a later one. An observation a bound drops is counted as
  not listed, never as unobserved, and a listed host covers every raw host
  first contacted in the window that publishes as it. Each entry's counts
  add up to its requests, the entries never exceed the window's requests to
  new hosts, and the closed validator holds both; stacks that would not
  validate, or a session that never opened, cost the check its stacks and
  nothing else. lib/scroll-check-stacks.test.ts and the serial-lane
  lib/scroll-check-stacks-fixture.test.ts (a loader that inserts a tag on
  scroll whose fetch names the tag, then the loader; an image a script draws;
  a redirect hop; a worker's request; self-named scripts; two raw hosts that
  publish as one) pin it, and a test holds the check and Inspect to the one
  publisher. The RFC divergence note in docs/limitations.md says the block can
  carry call-stack hosts; docs/scan-report-v2-rfc.md is unchanged.
- How a visit publishes a call stack now lives in one module,
  lib/call-stack-publisher.ts, instead of in Inspect this connection's
  recorder alone, so the check after scrolling can show call-stack hosts
  under the same rules without restating them. The module holds the rules
  the owner ruled on 2026-10-22 (a frame names its script only when its
  address is a Script or Document the same visit had requested, at most four
  hosts innermost first through the report's hostname redaction, redirect
  hops and requests with no stack counted apart, preflights left out) and
  the per-URL join of the page's requests to the session's observations, in
  arrival order. It holds no state: each recorder keeps its own requested
  addresses, stacks and counts, and stops at its own boundary. Inspect's
  evidence is byte for byte what it was, and its unit tests and serial-lane
  fixture pass unchanged. lib/call-stack-publisher.test.ts pins the shared
  rules and holds the recorder to the module, and lib/client-boundary.test.ts
  keeps the module, which reads the redaction pass and sha256, out of every
  client bundle. The import walk that test uses (lib/client-import-graph.ts)
  now follows side-effect imports too, which it had missed: a mutation that
  added `import "./call-stack-publisher";` to a client module passed it.
- The scan form no longer tells a check after scrolling that it makes a share
  report. On a site that already has reports, the note under the form kept
  its usual line during a check, "A new check runs one visit in the selected
  mode and makes a separate share report, kept for up to about 7 days. It is
  not added to this site's history: ...", beside the check's own "What it
  finds shows here only and is not saved."; a check saves nothing, so the
  line now reads "A check after scrolling runs one visit and saves nothing,
  so it makes no share report and is never added to this site's history."
  while the check's arrival holds, and returns to the usual line once an
  edit or a comparison ends it. Found by following the entry on the live
  site at d098bba0; the static smoke now reads the note during a check.
- The privacy-policy reader fetches a direct PDF policy with undici 8.12.3
  (from 8.11.2), as node-detectors-v20. 8.12.2 patches CVE-2026-109869
  (GHSA-xjj6-f33q-929c, high: an unhandled error on a response with
  excessive content-encodings) and two moderate advisories,
  GHSA-4qv8-2p9j-2685 (unbounded memory in the EventSource parser) and
  GHSA-f72v-6w45-q472 (a Subresource Integrity bypass through non-lowercase
  algorithm tokens), all published after main's last green run at 89432413;
  main CI's `npm audit` and Trivy (repository and runtime image) then
  refused every build on 8.11.2, 25a99b95's included, so production stayed
  on 89432413. The detector moves with the library, as
  lib/policy-pdf-libraries.test.ts requires since 8cd1e8e2, so no policy read
  under 8.12.3 shares a version with one under 8.11.2:
  policy-text-cross-check@13 gets its row there, the registry is
  node-detectors-v20, the two v24 producer rows (the October 19 list row and
  the no-list row) close to frozen literals that hash as they ran, and the
  two v25 rows open with only the cross-check and the registry moved. pdf.js
  stays at 6.3.289, and the methodology, normalization, lists, toolchain and
  public strings are unchanged. Beside it, fast-uri moves from 3.1.8 to 3.1.9
  through a new override (GHSA-w74x-v6f9-j3xg and GHSA-wjr9-j795-jxcr,
  moderate; GHSA-xhq7-xmqj-769h and GHSA-333x-w4r6-6crp, low); it reaches the
  lock only through ajv, a development dependency, so the pruned runtime
  image contains none of it.
- A check after scrolling whose page as a whole fit the window now says it in
  those words: "The page as a whole fit in the window, so there was nothing
  to scroll; any box inside it that scrolls on its own was not scrolled." The
  approved sentence, "The page fit in the window, so there was nothing to
  scroll.", was false for a page that scrolls inside a box of its own, whose
  document fits the window while its content runs on (the fixture's
  inner-scroller page ends this way). It is a corrected draft pending the
  owner's review, with the approved text beside it in
  lib/scroll-check-copy.ts.
- A check after scrolling's own result now shows, at its top, what the check
  recorded: "What this page first contacted after scrolling began", then what
  the page first contacted in 10 seconds without scrolling and in the next 10
  seconds while the visit scrolled, the hosts listed by site ("lazy.net:
  cdn.lazy.net, *.lazy.net"), the requests it sent to third parties it had
  already contacted, how the check ended, whether the page changed its own
  address, what cut the lists, the timing, mechanism and consent caveats,
  where the check began, and that nothing from the visit is saved, shared,
  exported or printed, with the separation sentence and "Open the earlier
  result" when the link named one. One sentence then says what the ordinary
  report beneath covers: "The report below covers the visit before the check
  began." Every sentence is the approved one, a count of one in the
  singular, and a line that does not apply is left out; where an approved
  sentence would be false for what a result records, a corrected draft
  stands in its place pending the owner's review, with the approved text
  beside it in lib/scroll-check-copy.ts: a page that turned scrolling off or
  stopped moving after the visit had scrolled some screens, a check that
  stopped early for a reason other than its time, the not-saved line for a
  visit that never scrolled, and the line above the report of a check that
  did not run. "N more are not listed." is drafted. The result offers no
  share, no CSV, JSON or PDF export, no "Post on X" or "Copy post", and no new
  visit of its own (no Inspect this connection, no Blocker follow-up); on
  paper the whole result, its ordinary report included, stays off the page.
  It renders only from the result the tab's own submit received: a resumed,
  restored or recovered job's result that carries a check shows nothing, and
  neither does a reload. The panel and its copy live in the evidence
  explorer's lazy chunk, and the homepage's own code reads only the type-only
  result reader, so the scanner's recorder never reaches a client bundle.
  The coverage boundary's below-the-fold entry, the README, the capabilities
  list, the methodology page and the limitations page now say that an
  on-demand check can show, in its immediate result only, the third-party
  hosts its page first contacted after scrolling began; the scanner's own "no
  scrolling" sentences stay as they are, since they remain true of every
  saved report. The static smoke follows a check link and presses Check
  against a test answer; the Chromium smoke sends the refusals and follows a
  check link, and scans nothing.
- A fresh result now offers "Check after scrolling" in its visit summary,
  under "Anything that loads only after interaction or consent" (or "after
  further interaction"), with the approved sentence beside it: "Opens the
  scan form ready for a new visit that lets this page settle and then
  scrolls it, checking scrolling only; nothing runs until you press Check."
  It follows the rule the Blocker follow-up and Inspect this connection
  follow: only a runtime share's permalink offers it, for the page and the
  share its board's other follow-ups name (gate G4), from a visit that
  established that page (gate G3), and only on a report of revision 2,
  since only that scanner can carry a check. A committed report, the
  printable route, a file opened from disk and an archive comparison offer
  none, and print hides it. The homepage's own live result shows no visit
  summary, so it offers none either; its share's permalink does. The link
  is `/#scan?url=<page>&check=scroll`, with `&from=<share id>` when the
  result has a share, and like every scan link it fills the form and
  submits nothing. The form takes at most one of a mode, an inspection or a
  check, and exactly the value "scroll"; any other value, a repeat, or a
  check beside a mode or an inspection refuses the whole link, target
  included, and the address bar keeps none of it. While its arrival holds
  (the field still holds the link's page and no comparison is selected, as
  for an inspection), the form selects Single, its one button reads
  "Check", and a status line the button names says: "Checking after
  scrolling. A new visit to <page> runs as a single scan, lets the page
  settle, watches it for 10 seconds without input, then scrolls down up to
  8 screens. What it finds shows here only and is not saved. It takes about
  a minute." The disclosure under the field then starts "A check is one
  automated, headless Chromium visit from a fixed en-US / UTC profile: a
  single scan, then up to 8 screens of scrolling, with no clicking." in
  place of the single scan's sentence; the server renders both and the
  form's state picks one, so the swap costs HTML, not homepage JavaScript,
  and a page without JavaScript keeps the single scan's. Only then does a
  scan request ask for the check, and a deployment that queues scans
  refuses it in the browser, in the approved words, before the submit is
  claimed.
- The scan API now accepts an optional `check: "scroll"` on a single scan:
  an after-scrolling check. It reaches the scanner as a visit option and
  never the recorded payload, and nothing from such a visit is saved (owner
  call 2): the scan API returns its immediate result without a share, a
  shadow copy or a publication boundary, so no report store, export or
  printed page ever holds it. The check's evidence travels only in that
  result's ephemeral block, in a new optional `scrollCheck` key of the
  single-report r2 shell, closed and validated like the rest of the block,
  never beside `inspection` and never on a comparison shell; every other
  ephemeral key stays refused. That key departs from the RFC's section 15.2
  a second time; the RFC text is unchanged and docs/limitations.md records
  the divergence beside the first, as does a comment at the type, and the
  published schemas are regenerated unchanged. At most one check runs at a
  time in a container (owner call 3), so one scan slot always stays free:
  the synchronous path refuses a second check before it takes a slot or is
  charged, and the async path at admission, before it charges, holding the
  check until its job ends however it ends. A check costs two rate-limit
  tokens, as a comparison does, by one rule: the container's charge now
  derives from the edge's, so the two never price a request differently.
  Each refusal is one sentence the visitor reads: beside a comparison or an
  inspection, "A check after scrolling runs on a single scan only."; on a
  scanner that writes version 1 reports, "This deployment's scanner cannot
  carry an after-scrolling check."; while another runs, "Another
  after-scrolling check is running; try again in a minute."; and while scans
  run as durable jobs, refused by the browser before it mints a credential,
  by the edge before any capability lookup and by the Node durable
  preparation, "This deployment queues scans, and an after-scrolling check
  cannot run from the queue." Any other value of `check` is refused with a
  drafted sentence, "The only check a scan can ask for is the after-scrolling
  check." A fixture test runs one check through the scan API's own
  execution path, the real scanner and the real report store: the immediate
  result carries the evidence, the client's reader accepts it, and the
  store holds nothing.
- A scan visit can now, only when asked, run a "Check after scrolling" on
  the same page once its ordinary result is complete: the groundwork for
  the check the owner approved on 2026-10-23. With the new `scrollCheck`
  visit option, a hostnames-only recorder listens on the page's own request
  events from before the navigation, refused requests included, and stays
  attached past the evidence boundary, so it holds the visit's whole host
  history. The scanner builds the envelope first (its result, its r2
  measurement, its duration and its proxy diagnostics, frozen as today);
  only then does the check switch the page route to its own allowance of
  500 routed requests, so the visit's 1,000-request budget and its capture
  loss never move, let the page settle until 25 s after the navigation
  began, watch it for 10.5 s with no input, and scroll it by script for
  10.5 s: up to 8 steps of one window height, 1 s after each, 2 s at the
  deepest point, one jump back to the top, padded to the window's length.
  The scroll reads and sets the scrolling element's position through the
  bounded page collector's accessors, captured before page script runs, with
  no pointer, wheel or input into any frame, and checks before every step
  whether the root or the body has scrolling turned off; a locked page is
  never scrolled. It ends as reached-end, depth-limit, did-not-move,
  nothing-to-scroll, left-site, cut-short, locked, or not-run when the page
  subject was not valid, by the gate the consent click and the typing probe
  use. A host is listed in a window when the page's first request to it
  started there and the scanner sent it, compared by raw hostname and the
  report's own third-party rule, published through the report's hostname
  redaction and grouped by site, at most twenty in all with full counts; a
  window that did not run to its end lists nothing. What cut collection
  (the visit's own budget used up before the check, the check's allowance,
  the proxy's per-visit budgets, a refusal, the recorder's bounds) is
  named. The check has a 45 s budget of its own, which never falls before
  its fixed sequence, run on time, has ended, and a cancellation stops it
  within the step it lands in. It never throws into the visit: every
  failure ends as an outcome inside its evidence, which travels beside the
  envelope, keyed by that exact object; nothing uses it yet. Without the
  option nothing attaches and nothing waits. A fixture test drives the real
  scanner over local pages: a timer pixel lists in the window without
  input, a lazy third-party frame, an in-view pixel, two depth beacons and
  a consent tool's vendor list while scrolling, a host contacted before the
  window lists in neither, an overflow lock under a modal is never
  scrolled, a page that snaps back does not move, an endless feed reaches
  the depth limit, a page that fits or scrolls inside its own container has
  nothing to scroll, a page that leaves its site ends the check there, a
  page that changes its own address while scrolling is said to, and a page
  past 1,000 requests keeps the same capture loss with or without the check
  while the check still loads within its own allowance. The same page,
  scanned with and without the check, and with the check made to throw or
  to hang, yields the same report, and the visit's result and measurement
  read the same before and after its own check.
- An "Inspect this connection" visit's own result now shows, at its top,
  what that visit recorded: "Which scripts asked for <address> in this new
  visit", then one line per call-stack group ("2 requests. Scripts on the
  call stack, innermost first: <host> then <host>."), the redirect hops,
  the requests with no call stack, the stacks with no script the visit
  requested and anything a bound kept from being broken down, each in its
  own sentence and in the singular for one; then the caveat ("A call stack
  shows which scripts were running when a request was made, not which one
  decided to make it. Requests made by workers are not observed."), the
  requests the call-stack recording never observed, and the separation
  sentence ("This new visit is a different observation from the report you
  came from, so it can neither confirm nor refute that report's row.") with
  "Open the earlier result" when the link named one. A visit that made no
  request to the address says so instead: "This new visit made no request
  to <address>. Connections can change between visits, so this does not
  show the earlier one did not happen." The approved sentence for requests
  with no call stack said they were started "not by a script"; Chromium
  reports an image a script created exactly as it reports one in the page's
  markup, so the panel says instead: "<n> requests came with no call stack,
  so no script is named; the browser gives none for requests the page's
  HTML starts, nor for images a script creates." The panel renders only from
  the result this tab's own Inspect press received, never on a resume, a
  restore, a reload, a share permalink, an export or paper, and only when
  that result carries evidence for the address asked about, so a result
  without it never reads as one that made no request. The ordinary result
  follows below it unchanged. Once per inspection, a frame after the result
  region takes focus, the panel's top is brought just below the sticky
  strips: on a phone, an inspection that replaced an earlier result arrived
  with the panel above the viewport, since focus scrolls only when none of
  the region is on screen. Focus stays on the result. The coverage
  boundary's causality entry, the README and docs/capabilities.md now say
  an on-demand inspection visit can show call-stack hosts in its immediate
  result only, and that a request it shows with no call stack is not shown
  to have been started without a script. The static smoke stands a
  committed comparison's baseline visit in for a fresh single result: its
  third-party rows, and none of its first-party rows, offer the link with
  the right address, page and share, which the committed permalink, its
  explorer and an opened file never do; following it fills the form with
  Single and Inspect and the line on screen and sends nothing, an edit or a
  comparison ends it, Inspect sends the address, the answer's panel shows
  its groups and its counts at the top of its result, a second inspection
  shows the did-not-recur state, a reload shows none, an unusable
  inspection link is scrubbed, and on a phone an inspection that replaces
  an earlier result arrives with its heading on screen below the sticky
  strips. The Chromium smoke follows an inspection link against the Node
  app's own build, presses nothing, and checks that the API refuses
  malformed inspections, and a version 1 scanner every inspection, before
  any visit.
- Each third-party row of a fresh result's request log now offers "Inspect
  this connection", whose accessible name adds the row's address as the log
  shows it. It is offered on the homepage's own live result and that scan's
  runtime share permalink, decided by the same freshness the Blocker
  follow-up uses, and only where that follow-up's page can be visited again
  (reportNewVisitTarget, gates G3 and G4): never on a committed report, a
  file opened from disk, a comparison built in the archive, a visit that did
  not establish its page, a report from a scanner whose results cannot carry
  an inspection, a first-party row, a row redaction could not publish, or
  paper, where the print stylesheet hides it too. The link is
  `/#scan?url=<page>&inspect=<address>&from=<share report id>`, the address
  being the row's published URL without its query, minted by one function
  the explorer's lazy chunk renders. The scan link parser accepts `inspect`
  beside an address it accepts, never beside a mode, once, and only in the
  shape the redaction pass writes, checked syntactically so the homepage
  bundle reads no public-suffix list; `from` may now sit beside an
  inspection as beside a mode. Anything else refuses the whole link, and
  every link is still scrubbed from the address bar. Following one fills
  the form with the page, selects Single, labels the button "Inspect", and
  shows "Inspecting <address>. A new visit to <page> will record which
  scripts were running when each request to this address was made. The
  details show here only and are not saved." Editing the address or picking
  a comparison ends it, as the back-link's arrival rule does, and putting
  both back restores it. Nothing submits on its own; Turnstile and the rate
  limit apply unchanged. Pressing Inspect sends the address in the scan
  request, and a scanner running durable jobs is refused before the submit
  is claimed, so the browser check is not spent. A unit test walks every
  committed row through the row link's minter, the form's parser and the
  gate's check, and all three agree.
- The scan API now accepts an optional `inspect` field: the published
  address, query dropped, of the connection an "Inspect this connection"
  visit asks about. It is accepted only on a single scan, only as an address
  the redaction pass would leave unchanged, and is refused otherwise before
  quota, DNS or Chromium; it costs one rate-limit token like any single
  scan. It reaches the scanner as a visit option and never the recorded
  payload, so the visit's conditions, methodology and saved report are an
  ordinary single scan's: a test saves an inspected and an ordinary scan of
  the same visit and finds the same bytes apart from the ids each mints, and
  the seven identity constants print byte-identical before and after. The
  evidence travels only in the immediate result, in a new optional
  `inspection` key of the single-report r2 shell's ephemeral block beside the
  screenshot, which persistence, export and the published schema never
  carry; the schema generator's digests are unchanged, every other ephemeral
  key stays refused, and comparison shells take none. That key departs from
  the RFC's section 15.2, which calls its r2 wire-type graph complete; the
  RFC text is unchanged and docs/limitations.md records the divergence, as
  does a comment at the type. An inspection is refused with one sentence of
  its own on a scanner that writes version 1 reports, whose result has no
  ephemeral block: "Inspecting a connection needs a scanner that writes
  revision 2 reports, and this one writes version 1 reports, so no visit was
  made." It is refused with another while scans run as durable jobs, whose
  exact-keyed admission commitment has no place for it, by the browser
  before it mints a credential, by the edge before any capability lookup,
  and by the Node durable preparation instead of being dropped:
  "Inspecting a connection is not available while this scanner runs scans
  as recoverable jobs, so no visit was made." Both are undeclared, so the
  visitor reads the sentence itself. The browser's scan request carries the
  field only when the form hands one over, so every other request is byte
  for byte the one it was. An in-process test runs one inspection through
  the scan API's own execution path, the real scanner over a local fixture
  and the real report store: the immediate result carries the evidence and
  the client's reader accepts it, and the saved share holds none of it.
- A scan visit can now record, for one published address and only when
  asked, which scripts were on the call stack when its requests to that
  address were made: the groundwork for "Inspect this connection". The
  scanner's request attribution session already receives each request's
  synchronous initiator stack; with the new `inspect` visit option its
  existing handler also feeds a recorder, and the page request count it
  already keeps feeds the same recorder, so no session, command, domain or
  browser behavior is added and a visit without the option keeps nothing
  new. Both stop at the visit's evidence boundary. The evidence holds counts,
  published hosts and published addresses only: requests whose published
  address, query dropped, equals the inspected one are counted from the
  page's own request events, a dedicated worker's included; the session's
  observations of the same URLs are joined to them, at most as many as the
  page reported; redirect hops, requests with no stack, and stacks with no
  frame whose address the visit requested as a script or document are
  counted apart; a stack names at most four hosts, innermost first,
  consecutive repeats collapsed, and the addresses of the scripts behind
  them; a sourceURL name counts only when it is an address the visit
  requested; and anything a bound keeps from being broken down is counted
  as not listed. The counts always add up, and a closed validator, built
  without the public-suffix list so a client reader can use it, holds the
  shape and the sum. It travels only beside the visit's envelope, keyed by
  that exact object, so no builder, shadow emission, clone or serialization
  carries it; nothing uses it yet. A fixture test drives the real scanner
  over a local page: a tag's function called by its loader groups as the
  tag host then the loader host, an image in the HTML and an image a
  script created both arrive with no stack (Chromium 153 reports a
  script-created image as the parser's), a self-named script is named only
  when its name is an address the visit requested, a redirect hop counts
  apart, and a worker's fetch counts as unobserved.
- The comparison that "Compare with blocking on" opens now links back to
  the result it came from. The form keeps the earlier result's id while the
  field still holds exactly the address the link put there and the one
  comparison selected is the mode it asked for, the arrival rule the form
  already uses; editing the address or changing the mode ends it, and
  putting both back as the link set them restores it. A scan that starts
  with the connection intact carries it to its result in this tab only, by
  whichever path shows that result in this page load; a reload, another tab,
  an opened file and the scan request itself never carry it, and the form's
  state never holds it. That result, on the homepage only, shows "Open the
  earlier result", a link to the earlier result's share permalink, with one
  sentence: "This comparison and the earlier result are different visits,
  so this pair can neither confirm nor refute what the earlier card
  showed." It sits under the result's header, ahead of its headline, and
  says nothing about the earlier card's numbers, title or level. The link
  resolves as any freshly produced report's share does, on the scan API's
  own origin behind a static build, and nothing shows where that API serves
  no report pages. It renders in the explorer's lazy chunk, never on a
  report page or the printable route, and the print stylesheet hides it.
  Nothing in any saved report, report identity, index, social card or
  permalink changes, so a share permalink of the new comparison shows no
  link back.
- "Compare with blocking on" now names the fresh result it is offered on:
  its link is `/#scan?url=<page>&mode=shields&from=<share report id>`, the
  id of that result's own share, the one its share permalink is addressed
  by. A fresh result without a share, and every report that is not fresh,
  names none, and its link is exactly the one it was; the label and the
  sentence are unchanged. Both boards of a runtime share permalink and the
  homepage's explorer read the id from the same view and the same freshness
  as the page they visit again, through one function, so the permalink's
  two boards name the same share and its client gains no prop. Committed
  report pages are unchanged. The form fills the address and Blocker as
  before and does not use the id yet.
- A scan link that asks for a comparison can now also name the result it
  came from: `#scan?url=<address>&mode=shields&from=<share report id>`. The
  form accepts `from` only beside an address and a mode it accepts, and only
  as one share report id written exactly as that share's own address shows
  it; `from` alone, `from` without a mode, a repeated `from`, an empty one or
  any other value refuses the whole link, address and mode included, as an
  unknown key always has, and every link is still scrubbed from the address
  bar. A link with only an address, or an address and a mode, resolves
  exactly as before. The link builder adds `from` only beside a mode and
  only for a valid id, so it never mints a link the form would refuse, and
  without one the link is exactly the one it was. The fragment never
  reaches a server, and the id is already public in the share's own
  address. Nothing mints it yet, and the form does not use it yet.
- The Chromium smoke now follows a scan link that asks for Blocker against
  the Node scanner's own health, at the start of its UI checks: the form
  must keep the address, select Blocker once health offers it, or keep
  Single when it does not, and send no scan request. It presses nothing and
  scans nothing. The follow-up on a fresh result is not pinned there, since
  that smoke's only scan target, example.com, matches no Brave-list request;
  the static smoke shows it on a fresh result its test answers with a
  committed report.
- A fresh Single or GPC result whose requests matched Brave's lists now
  offers "Compare with blocking on" in its Brave-list card's Look closer
  group, with the sentence that says the scan form opens ready to visit the
  page twice and nothing runs until you press Compare. Following it fills
  the form with the page and Blocker, beside the result, and runs nothing.
  A fresh result is the homepage's own live scan, for as long as the result
  shown is the one that scan returned, and that scan's runtime share
  permalink, whose server decides it from where it read the report and hands
  the same answer to the evidence explorer, so both boards offer the same
  follow-up. A committed report and its explorer, a file opened from disk
  and a comparison built in the archive offer none, and neither the
  printable page nor the PDF renders it. It is built in the explorer's lazy
  chunk and on the server; the homepage's own code gains only the flag that
  says its result is fresh. Committed report pages are unchanged.
- A findings card can now decide a new visit beside its Look closer view: a
  link that opens the scan form ready for a comparison and never runs one.
  The only one minted is on the Brave-list card when requests matched on a
  normal load: "Compare with blocking on. Opens the scan form ready to visit
  this page twice, once simulating Brave's default filter-list blocking;
  nothing runs until you press Compare." It links to
  `/#scan?url=<page>&mode=shields`. The card's branch decides it, never its
  level, and only where the Look closer draft's gates pass: the report is a
  single visit or a GPC comparison, never a Blocker or consent comparison or
  another kind of pair; the visit's request evidence is complete; the visit
  established the requested page; it is not a PageGraph import; and the page
  can be visited again, by its exact route or, where only a shape of the
  route was kept, because the report requested a front page on its own site.
  That front page is visited as itself, so a report that requested
  `https://www.<domain>/` compares `https://www.<domain>/`, not the bare
  domain, and "this page" stays true. Every target comes from one module,
  the one behind the report header's "Scan this site again" and "Scan this
  exact route again" links, which keep their own targets. It is for fresh results
  only, the homepage's own live scan and that scan's runtime share: no
  committed report offers it, since every corpus site already holds newer
  Blocker comparisons, and 52 committed GPC comparisons would offer it if
  they were fresh. Nothing renders it yet.
- A scan link can now ask the form for a comparison mode
  (`#scan?url=<address>&mode=shields`, or `gpc` or `consent`). The form
  keeps the address and holds the mode while the scanner's health is
  pending, when the run modes read "checking", then selects that comparison
  if health offers it, or keeps Single beside the run control's note that
  the comparison is not available. The link never submits anything: nothing
  runs until the visitor presses the button. A link with only an address
  behaves exactly as before. Any other key, a repeated key or any other mode
  refuses the whole link, address included, as an unknown key always has,
  and every link is scrubbed from the address bar as before. Once a link's
  comparison is selected for an address with no evidence on record, a line
  under the field says what the comparison makes: "A new check runs two
  visits in the selected mode and makes a separate share report, kept for
  up to about N days", N from the scanner's own health, or "for a limited
  time" without one. That is the first sentence of the known-site note's
  line, and a corpus site keeps the whole note, history clause included.
  Nothing on the site links with a mode yet.
- The runner's test that every lib test file's process writes to a blocking
  stdout now reads the descriptor's flags from /proc on Linux. Its WASI
  reading never showed O_NONBLOCK on CI's Linux runners or in the container
  build, so the test failed there although both lanes passed; macOS keeps
  the WASI reading.
- A lib test file's last results are no longer dropped when node --test falls
  behind reading them. With --test-force-exit, a file's process could exit
  while results it had written were still queued for node --test, and the
  check that every file's summary arrived then failed the lane, as it did in
  3 of 6 runs of five real files at load 6 to 13. Both lanes now preload the
  runner into every test file's process, where it makes stdout blocking, so a
  write waits for node --test instead of queueing. In 6 runs of those files
  at load 5 to 14, no result was ever left queued, while one of 3 runs
  without the preload came up 4 tests short. A node program that shares a
  test's stdout and writes to it, or a signal during a large write, can still
  leave results queued, and the summary check names the file either way; no
  lib test shares its stdout today. Which tests run, and what each asserts,
  is unchanged.
- The unit test lanes now fail when a lib test file's results stop short.
  node --test passes a file whose process exits 0 on whatever results reached
  it, and with --test-force-exit a file's process can exit before node --test
  has read the results it wrote last. On 2026-10-21 a local gate's parallel
  lane passed with the last 45 of measurement-candidate-binding's 96 results
  missing, and nothing in its log said so; its count read 2,691 tests, 45
  short. Each lane now records, through a second reporter beside spec, the
  summary every file's process writes last, and fails and names any file
  whose summary never arrived. Which tests run, and what each asserts, is
  unchanged.
- The privacy page and the page shown for an unavailable report now say a
  live share can be deleted before about 7 days. They stated only the age,
  but the store keeps the newest 500 shares and deletes older ones to make
  room once each has lasted its minimum survival time, as the README's
  retention note already said. Both numbers come from the store's own
  defaults, now declared side by side, and a test holds the reference
  deployment's configuration to those defaults, since both pages describe
  that deployment.
- While the browser check runs, the note under the scan form now says
  scanning turns on once the check passes. It said "Scan", but the button
  beside the address can read Scan, Compare, Check now or Compare now.
- On the homepage, an address whose site already has evidence now leads with
  that evidence instead of a one-line hint. The note under the field offers
  "Read the report from <date>" as the primary action, keeps "View history",
  names the report's kind in the Run control's own label and gives its
  headline ("Run: Blocker. Lead finding: ..."), and, when the typed host or
  path is not the page that report requested, says which page the evidence
  is for. The one submit button reads "Check now", or "Compare now" in a
  comparison mode, in the secondary style, with every gate it had; a second
  submit control would have duplicated them. A line under the note, which
  also describes the button, says what it does: a new check runs one visit,
  or two for a comparison, in the selected mode and makes a separate share
  report, kept for up to about the number of days the scanner's own health
  reports, or "for a limited time" when it reports none; it is not added to
  the site's history, in the site history page's own words. A visitor who
  followed a site's own "Scan this site again" link keeps the usual primary
  Scan button, with the note, until the field is edited, and a running scan
  keeps it too. An address with no evidence changes nothing.
- The scan form now holds what it needs to say, for a site that already has
  evidence, what reading that evidence gives and what a new check would do
  instead. Each corpus site the form recognizes carries its newest report's
  requested URL, its headline and its run mode, all from the report index;
  the run mode names a report's kind in the Run control's own labels, and a
  temporal or custom comparison gets no kind. The browser reads the share
  retention the scanner itself reports in its health
  (`checks.reportStore.maxAgeDays`), and only as a finite positive number:
  while health is pending, after it fails, and for zero, negative, non-finite,
  non-numeric or missing values it has no number, and nothing falls back to
  the build's default. A value it cannot use never fails the health check
  itself, since the Node scanner reports 0 when its store cannot be built.
  The site history page's sentence about live rescans now comes from one
  shared clause, so the form can say it in the same words. Nothing renders
  differently yet.
- The coverage boundary, the README, the capabilities doc and the request
  attribution map now say what a recorded initiator can stand for beyond a
  loader that was told what to fetch. A script that wraps fetch or
  XMLHttpRequest is credited with every request it relays: 217 committed
  rows in 24 runs credit Datadog's browser agent, among them requests to
  Google Analytics, Amazon Ads, Permutive and Lotame. A script can give
  itself any name with a sourceURL comment, and is credited under that
  name. Requests made by dedicated workers are not observed. The boundary
  and the map's coverage note add the rows the join now refuses, a URL
  requested more times than the scan received an initiator for it, and the
  boundary says that a report made before that rule can show the page's
  initiator on a worker's row, with nothing in its methodology to say
  which rule it was made under. A report adapted from PageGraph keeps its
  map subtitle and coverage note. Report JSON is unchanged. All 1,029
  committed reports draw the map, so each shows the new subtitle in the
  evidence explorer and on the printable page and PDF the scanner serves,
  and 730 of them also show the new coverage note. The static permalink
  does not render the map, since the explorer loads lazily.
- A live scan no longer credits a dedicated worker's request with the
  page's initiator. The initiator join pairs the request log's rows with
  Chromium's initiator reports by URL, and the session it reads sees only
  the page's own target, never a worker's. So when a worker and the page
  requested one URL, both rows published the page's initiator, as the
  fixture test of 2026-10-19 observed. The join now counts every request
  the page reported, kept in the log or not, and claims a URL only when it
  observed no fewer requests for it than the page made and every
  observation names one initiator. Requests the log leaves out are counted
  too, so a reload whose traffic the log excludes cannot stand in for a
  worker's row. Every row of such a URL is now "Not attributed". The
  scanner counts these refusals but does not publish the count. No
  methodology component marks the change, so a report's methodology does
  not say which rule it was made under. The report wire, the public-string
  policy and both r2 normalization identities are unchanged, and so are
  committed reports.
- Report pages now show each findings card's "Look closer" view at the
  foot of the card: the link, which names its card, and the sentence that
  says what it opens. The permalink renders it before any script runs, and
  the evidence explorer renders the same view in the same place. Views
  never print: the printable page and the PDF render none, and a printed
  permalink hides them with the other controls. The cookie card's history
  view needs to know that the site's history lists another report, which
  only the committed corpus can say, so the static export decides it while
  it builds and hands the same answer to the explorer. A report served by
  the scanner itself offers no history view, since there that read would
  cost a first request about 12 seconds. The views live in the explorer's
  lazy chunk, so the homepage's initial JavaScript gains no code; only its
  reference to that chunk is renumbered. The report JSON and the social
  cards are byte-identical, and so is the report index apart from its build
  time. 694 of 1,029 committed reports gain a view.
- Findings cards no longer stop at an explanation and an evidence link.
  Six kinds of card now decide one "Look closer" view each: a link the
  reader could already follow, aimed at fewer rows, with one sentence
  saying what it opens. A view establishes nothing new. It is keyed by its
  card's branch, never by its level, so a severity decision moves none. A
  view of the request log is offered only when its filter keeps a retained
  row on the visit it opens, asked with the log's own predicates, which the
  table and the cards now share. A filtered log over-matches by design, so
  its sentence says "filtered to", never "the requests that carried". The
  bottom line gets no view, and a shared consent framework endpoint gets no
  platform view, since it is not one platform. Counts are committed reports.
  - The typing test's card filters the request log to its first recipient
    (15).
  - The consent-banner card opens its catalog-matched requests, or with no
    tracking-related service the platform's own requests (185 and 4).
  - The listener card moves to the typing test's card, or filters the log
    to a catalogued replay vendor, or to the first script origin in a
    listener's call chain (1, 113 and 401).
  - The policy card that lists companies the policy does not appear to
    name opens the catalog-matched requests (344).
  - The Reject-all card opens that visit's catalog matches (1), as a
    conclusive GPC pair's card does for the visit with the signal (none
    committed).
  - The cookie card opens the site's history, which lists each retained
    report's cookie count, wherever that history holds another report
    (532).
- The scan form no longer says a comparison is unavailable before the
  scanner has answered. Until its health check returned, the published site
  showed "GPC comparison is not available from this scanner" and two "requires
  the Node scanner" lines on first paint, then offered all three a moment
  later; a dynamic build offered them before the scanner could refuse. While
  health is pending the comparison buttons now stay off under one line,
  "Checking which comparisons this scanner offers.", and each mode is offered
  or refused only once health has answered. No report page changes.
- A report's bottom line now says what its own level means. The title had
  two forms over five levels, so 694 committed reports printed "this visit
  has review-worthy signals" under a "Worth checking" (497) or "Context"
  (197) label. Those now read "this visit has signals worth checking" and
  "this visit has signals, none ranked worth checking": Context is an
  observation, neither an all-clear nor review-worthy. "Review-worthy"
  (198), "few review signals" (127) and the cut-short title (4) are
  unchanged, and the bottom line still names no finding. The headline
  banner keeps the headline's own tone on every surface; whether it should
  follow the bottom line waits on the headline and severity decisions.
  694 reports change.
- The scan form now says what a scan does to the page before anyone presses
  Scan. Under the URL field, in the scanner's own words: a single scan is one
  automated, headless Chromium visit from a fixed en-US / UTC profile, with no
  scrolling, clicking or consent interaction; each visit types a made-up test
  value into form fields, never submitting the form, and reads the site's
  privacy policy when it finds one; comparison modes run two visits, and
  consent mode tries to click the banner's Accept all in one and Reject all in
  the other.
  The homepage used to say only that the visit reads "what the page actually
  loaded", and the typing test was disclosed only after submission, under the
  progress bar. The copy is rendered on the server and handed to the form as
  markup, so it adds HTML, not homepage JavaScript. The operator status line
  (rate limits, storage, the comparison list) moves under More options; a
  scanner failure and its Retry status button stay under the field, in a live
  region that is always mounted so the failure is still announced. No report
  page changes.
- A report page now says what was checked and what the visit could not
  see, directly after its bottom line and before any card that counts or
  ranks what the visit recorded. "What was checked" gives the page (the
  requested address, and where the visit landed when that was another
  address: 94 reports, most of them a redirect to another path), when the
  visit ran, the setup (headless Chromium, the recorded window size, en-US
  and UTC, where it ran from, that its network region was not recorded, and
  whether it sent GPC), one visit or two and what they were configured to
  differ in, what the scanner did to the page, and the outcome in plain
  words. The typing test is named from the scanner's own disclosure, and a
  visit without one says no typing was recorded, never that the page had no
  form fields, since a visit that typed into nothing writes no line. A banner
  choice reads as a click only where the consent facts record an activated
  control. "What this visit could not see" names other pages, signed-in
  visitors and other regions, anything that loads after interaction, and
  services the US-biased catalog does not name, each only where every visit
  carries the warning that says so, then each check whose evidence was
  incomplete, linked to its card where the board describes the visit that
  lost it. Apart from the date, these facts appeared only in the evidence
  explorer, about 16,000 px down a phone. The lists follow the verdict
  rather than lead the page, so the headline banner and the bottom line
  keep their place: the identity block above them only loses its
  machine-worded run-quality line, whose "recorded by the scanner" or
  "derived from status and warnings" the receipt already states beside each
  visit's exact quality, and no banner starts lower than it did. Every
  committed report page changes (1,029); 359 of them list incomplete checks.
  The explorer, the printable page and the PDF carry the lists in the same
  place. No report, warning or admitted string changes.
- Three detectors stop reporting more than they measured
  (node-detectors-v19). The privacy-policy cross-check kept an HTML policy
  read the collector cut short, at 400,000 characters or after visiting
  20,000 page nodes, and compared it as the whole policy, so a company the
  policy names past the cut was published as one it does not appear to name
  while the check read as complete. policy-text-cross-check@12 records such a
  read as a failed policy read, with the existing lost policy visit, as a
  policy PDF whose text runs past the limit already was, and compares none of
  it. Read the way the scanner reads them, none of the 313 reference policy
  pages reaches either bound at desktop or phone width: the longest read is
  134,185 characters, and linkedin.com, the nearest to the node bound, has
  about 16,500 nodes. The reader's rule that a stored read within 5% of the
  limit lists no unnamed company now covers only cross-checks before @12 and
  v1 reports, which record no cross-check version, so an r2 @12 read of a
  long policy keeps its omissions. The input probe matched every request
  the page started before the scanner's route had decided on it, so in a
  Brave Shields block simulation it named a recipient whose requests the
  engine had stopped, and the comparison showed no change.
  synthetic-sentinel@6 waits for the route's decisions and leaves out the
  requests the engine stopped. A request the scanner's own guard refused, to
  an address that is not public or could not be verified, at a URL that is not
  HTTP, or past the request budget, still names its recipient: no loss leaves
  the input claim incomplete for it, so leaving it out would read as a
  complete finding that the value stayed. No committed report shows the
  defect: the 11 block-simulation reports with an input detection name
  weather.gov's arcgis host with a retained response each. The CNAME probe
  followed three lookups and reported every chain it cut as a whole one.
  dns-cname-chain@6 follows ten, the bound of the reviewer-side reference, and
  a test pins the two equal; a chain still going at ten names, or one that
  loops, with no tracker among the names followed, is recorded as a failed
  lookup with the existing loss and v1 line, and a tracker found within the
  bound stands as a cloak. Ten lookups over up to ten subdomains is up to
  150 s of DNS at 1.5 s a lookup, which the scan's 45 s deadline still
  bounds; a chain the deadline cuts records the failed-lookup loss as before.
  The wire keeps no chain, so how many reports the hop bound changed cannot
  be counted, and the stopped cname-uncloaking reliability sweep must
  restart on this build. The registry digest moves from `5d13b8ac...b95e` to
  `c6d25284...942d`; no warning or admitted string changes, the
  normalization, methodology and every other producer field are unchanged,
  and the two live `node-v23-detectors-v18` rows are closed to their exact
  literals. Reports already published keep their detector versions.
- Production Health no longer calls a rollout stale when production
  advances while a run is polling. Each run pins the production revision
  when it starts and used to accept a live revision only if it was that one
  or an earlier one, so a newer promotion whose Pages deploy (one to two
  minutes) landed inside the run's six polls failed the run and reopened
  the canonical issue. When both live revisions are reported and the pin is
  inside its rollout budget, the run now re-reads production, and if
  production has fast-forwarded from the pin and both live revisions equal
  or precede it, it reports the rollout as pending with a "Production
  advanced during the probe" warning and leaves the posture checks to the
  runs the newer revision's deploys request. A forked, force-moved or
  unpromoted revision still fails. None of the 13 failed runs among 1,000
  from August 21 to October 20 was this case. Release readiness requires
  this workflow's bytes to match between a durable-jobs soak and its
  candidate, so this lands before any durable-enable candidate.
- A report that records supporting visit pairs is no longer exported as a
  printable page or PDF that leaves them out. Both documents print a
  comparison's two primary visits and say they carry the evidence for every
  recorded visit, but an r2 intervention report can also embed supporting
  pairs, complete replication visits that neither printed. Both now refuse
  that shape: the PDF and the evidence package answer 422 before the render
  limit is charged or a browser starts, the printable page says why and
  links the report and its JSON, and the report hides its printable-version
  and PDF controls. No committed report has supporting pairs and the public
  scanner never records them, though the committed publisher accepts them,
  so no committed report, page or PDF changes.
- Evidence links in a report opened on the home page no longer stop
  working while a scheduled-rescan management link is in the address. The
  scheduled-rescan panel handles a fragment change first and, in the same
  event, puts its retained `#watch=` link back, so the request log, the
  domain table and the evidence switcher, reading the address after it, saw
  the capability instead of the link: a findings link left the request log
  closed and unfiltered, and a comparison link left the switcher on the
  other visit. They now take each link's target from the event and read the
  address only when a report opens. Encrypted watches are off in
  production, so only a hand-made management link reaches this, and report
  pages never show the panel. Client only: no stored report changes.
- Cancelling a scan while Chromium was opening its browsing context no
  longer leaves a whole browser running. The scanner read the cancel as a
  stuck browser, dropped that browser from its cache without closing it and
  launched a new one, so each such cancel held about 150 MB until the
  container restarted; a browser that really was stuck was left running the
  same way. A cancel now keeps the browser, and a stuck one closes once the
  last scan using it finishes. A scan still finishing on a replaced browser
  also dialed the new browser's DevTools port, lost its worker channel and
  reported the page's dedicated workers as unread; each scan now dials its
  own browser. Runtime only: no detector version or stored report changes.
- A burst of saved scans can no longer stop the scanner saving reports for
  a week. The R2 retention listing refused to read more than 1,000 report
  objects, and saving a report prunes first, so once a burst of new shares,
  each exempt from count pruning for 75 minutes, pushed the store past
  1,000, every save, maintenance pass and health probe failed until the
  bucket's 8-day lifecycle rule emptied it. A save that would leave more
  than 936 shares count pruning cannot yet remove, or more than 1,000 report
  objects, is now refused before anything is written, and an async scan job
  reports it as "Scanner is busy. Try again shortly." A listing past 1,000
  reads the oldest 1,000 and leaves the rest for a later pass, so retention
  keeps draining. Reaching the bound takes 1,001 saved scans within 75
  minutes, which the per-client limits and the scanner's throughput leave
  to deliberate abuse. Runtime only: no stored report changes.
- A privacy-policy read that may have stopped at the scanner's
  400,000-character limit no longer lists the observed companies it did not
  find as ones the policy does not appear to name. An HTML read stops at
  that limit, or after visiting 20,000 page nodes, without recording that it
  did, so a company the policy names past that point was never seen. Six
  cvs.com reports from August 7 to September 7, 2026 stored reads of 399,900
  to 400,000 characters and listed 34 omissions across 6 companies, Google
  in every one, although the complete CVS reads of July 21 (28,494
  characters) and September 28 (32,683) name Google. The September 28 read
  leaves the other five unnamed too, but a read that may be cut cannot
  establish that. A stored read within 5% of the limit now says those companies'
  mentions are unknown. This changes the privacy-policy card of 6 of the
  1,029 committed reports and no headline. No stored report changes and the
  withdrawn omissions no longer render, so it takes no corrections event; a
  PDF saved before this change still lists them. A read stopped by the node
  bound can be shorter and still reads as complete, which only a scanner
  change can fix. docs/limitations.md said HTML policy text, like a PDF's,
  was used only when it fit the limit in full; it now says what happens.
- A v1 comparison no longer shows a storage-key delta when either visit's
  storage read was incomplete. The comparison panel took storage from the
  request-count gate, which a v1 storage-snapshot loss leaves open on
  purpose, since it is not request loss. So two abcya.com Shields pairs whose
  storage reads were both cut showed "Storage keys" with no change, empty
  storage change lists and a note that the deltas include every
  observation, beside per-visit tiles that call each snapshot incomplete.
  Storage tiles and lists now also need both visits' storage measurements
  exact, and the panel says why storage is withheld; r2 pairs already gated
  storage this way. This changes the evidence explorer, printable view and
  PDF of 2 of the 1,029 committed reports (20261012-1f2f9090 and
  20261019-aed823a4), none of it in the static export. No stored report
  changes and the withdrawn claim no longer renders, so it takes no
  corrections event; a PDF saved before this change still shows the tile.
- The privacy-policy cross-check no longer reads Walgreens' privacy center
  as the policy (policy-text-cross-check@11, node-detectors-v18). @10
  withholds an unlabeled page with under 3,000 characters of prose that
  links to another policy document, and it counted that prose in the
  page's whole text. walgreens.com's privacy center keeps most of its prose
  in a consent manager's preference center it has not opened and in two
  tabs it has not selected, 7,457 characters in all, so each weekly gallery
  leg read it as the policy and published the companies its cards never
  name as ones the policy does not appear to name. In this change's own
  scans before it, @10 listed 6 to 12 of them, among them Adobe, Google,
  Criteo and Microsoft. Prose is now counted without the page's closed
  panels: a dialog it has not opened (a dialog element, the dialog or
  alertdialog role, or aria-modal) and a tab panel it has not selected, as
  the browser reports whether each renders, read through the same bounded
  collector. A section the page folds in place still counts, as a policy's
  folded text must. A measure of only what the page renders was tried first
  and withheld Cleveland Clinic's policy at a phone's width, where it
  renders 195 of its 37,327 characters of prose. A read that fails or is cut
  short, or that leaves no letter, is measured on the whole text as before.
  Judged by both builds on the same render of each of the 313 reference
  pages, at desktop and phone widths, only Walgreens changes: 935
  characters of prose outside its closed panels, 894 at a phone's width.
  The Guardian, Discover, Capital One and Home Depot stay withheld, and the
  nearest unlabeled page that links to another policy document and is not a
  hub carries 3,463 to 3,755 (EFF's privacy issue page, from render to
  render). Real sites, both builds back to back over two rounds:
  walgreens.com moves from complete to withheld at both widths, the four
  other hubs stay withheld, and lbpost.com, naver.com, Cleveland Clinic and
  the USA TODAY Network policy (augusta.com, usatoday.com) read the same
  policies under both wherever the scan's proxy budget let both visits reach
  them. The registry digest moves from `40b13770...b9f8` to
  `5d13b8ac...b95e`; the normalization, methodology and every other producer
  field are unchanged, and the two live `node-v22-detectors-v17` rows are
  closed to their exact literals. Reports already published keep their
  detector version, and the reports `SBL-CORR-2026-005` cites keep its
  notice.
- The Browser Behavior Signals list in the evidence explorer prints the
  hosts a synthetic test value reached with "*" for a hidden subdomain
  label, as the keystroke card does. It printed the stored token, as in
  "typed value was sent to {label}.arcgis.com as plain, from 2 fields". The
  fingerprinting card quotes the same evidence lines only for its canvas,
  WebGL, audio and WebRTC heuristics, so no card changes. A test fails on
  any sanitizer token in that list on any visit of a committed report. This
  changes the rendered text of 15 of the 1,029 committed reports at
  d437e995, all of it in this list, which renders in the browser and not in
  the static export. No stored report changes and no claim is corrected, so
  it takes no corrections event.
- No findings-card sentence runs past 30 words, the length of the bottom-line
  card's method sentence. The 35-word pass left sentences of 31 to 35 words:
  the Brave Shields filter-list card's detail on 1,023 of the 1,029 committed
  reports, the privacy-policy card's leads where no policy text was compared
  and its lead naming companies the policy does not, and the consent-banner
  and Brave-list comparison caveats. Each is now two sentences, and every
  clause, caveat and count still renders. A card that names a list now names
  it in sentences of its own, so no list can carry a sentence past the limit:
  each DNS alias, pixel and unclassified service has a sentence, and the
  keystroke card's lead states how many domains received the test value, then
  names them and the encodings. A sentence that follows a list no longer opens
  with a numeral. Branches no committed report reaches were split too, among
  them a consent framework endpoint with no tracker, a GPC pair that moved
  every metric and a listener lead naming all ten event categories. The
  consent card's Reject-all lead names that visit as its title does, so three
  long service names that recorded no response stay within the limit. The test
  that builds every committed report's cards fails on any sentence over 30
  words, and fixtures built from the catalog's longest names, every keystroke
  encoding and every identifier label hold each list template under it. This
  changes the rendered text of 1,023 of the 1,029 committed reports at
  7ceac3be. No stored report changes and no claim is corrected, so it takes no
  corrections event.
- A comparison report's permalink says which visit ran first, or that the
  order was not recorded, before the evidence explorer opens and without
  JavaScript. The line added for the comparison section reached a permalink
  only once the explorer opened; the compact page a shared link opens showed
  each visit's start time only inside the collapsed provenance receipt. The
  same line, with the same methodology link when no order was recorded, now
  follows the summary's caveat, and the comparison section takes it over
  when the explorer opens, so the page states it once either way. The static
  smoke checks a recorded and an unrecorded order without JavaScript, and
  that the explorer then states the same words. This changes the rendered
  text of 1,028 of the 1,029 committed reports at a0223c82, the commit
  that last changed the corpus: 1,008 with a recorded order and 20 without
  one. No stored report changes and no claim is corrected, so it takes no
  corrections event.
- Findings cards print a hidden part of a host or URL the way the evidence
  tables do: "*" for a subdomain label and one ellipsis for path segments.
  The sanitizer stores these as "{label}", "{seg}" and "{n}", and several
  cards printed the stored form, as in "{label}.nike.com →
  {label}.{label}.omtrdc.net" in the DNS-alias evidence. The privacy-policy
  evidence, the consent platform's host and the hosts a synthetic test value
  reached did the same. So did the reasons an inconclusive comparison lists
  on its card and in the comparison panel. Where two compared pages differ
  only in hidden parts, a reason now says both are shown as one URL rather
  than printing it twice. The stored reports and their JSON keep the tokens.
  A test fails on any sanitizer token in a committed report's card text or
  comparison reasons. This changes the rendered text of 526 of the 1,029
  committed reports at d920a91d. No stored report changes and no claim is
  corrected, so it takes no corrections event.
- Findings cards no longer carry sentences of up to 62 words. On 970 of the
  1,029 committed reports, at least one card sentence ran past 35 words. Some
  cards joined whole sentences into one list. On 103 reports an inconclusive
  comparison's reasons read "...never counts as matching., The baseline
  visit ... totals. and The variant visit ...". The fingerprinting and
  listener cards ran each detection's evidence together, so the numbers no
  longer said which heuristic they belonged to. Other cards held a caveat in
  a parenthetical or after a semicolon, as in the Brave-list blocking card's
  lead of up to 47 words. Each long sentence is now two or more shorter
  ones, and nothing is dropped: every clause, caveat and count still
  renders, and each evidence sentence names its detection. Branches no
  committed report reaches were split too, among them a one-sided consent
  pair, a privacy policy contradicted on two counts or on advertising
  identifiers, and a cut-short visit with several recorded causes. A test
  builds every committed report's cards the way its permalink does. It fails
  on any sentence over 35 words or any list of joined sentences. This
  changes the rendered text of 1,007 of the 1,029 committed reports at
  a2f4077a. No stored report changes and no claim is corrected, so it takes
  no corrections event.
- A report's header names its format in plain words. The chip beside a v1
  report's eyebrow read "v1 schema · facts legacy-derived · descriptive
  report", which names a wire generation and a derivation step rather than
  what they mean for a reader. It now reads "Older format: some facts
  reconstructed, descriptive only", and an r1 report's reads "Earlier format:
  limited, descriptive only" (no committed report is r1). Both still state
  what RFC 10.1 and 15.7 require the interface to carry, and the precise label
  stays in the evidence receipt's and the methodology block's Schema fields. A
  current r2 report has no caveat to state, so its header carries no chip.
  This changes the rendered header of all 1,029 committed reports at a1686ebe
  (966 v1 and 63 r2); no stored report changes.
- The bottom-line card's method sentence no longer runs 88 words. On 880
  committed reports one sentence named the report's exact schema,
  methodology, tracker-catalog, ServiceRole-taxonomy, metric-contract,
  producer and Global Privacy Control cohort, then the corpus coverage in a
  parenthetical. The card keeps the not-a-random-sample caveat and the
  per-card denominator, and its longest sentence is now 30 words. The cohort
  and its coverage are stated in the methodology block and, on a report
  permalink, whose methodology block waits for the evidence explorer, in the
  evidence receipt. Both read them from the card, so they appear exactly when
  the card ranks against a cohort. This changes the rendered text of 880 of
  the 1,029 committed reports at a1686ebe and drops nothing from the page; no
  stored report changes.
- The unavailable-report page renders in the site shell, so a reader who
  follows an expired or mistyped link keeps the navigation, the footer and
  the skip link, and it says that shared links to live scan reports expire
  after about 7 days on the reference deployment. The number comes from
  lib/report-share-retention.ts, which the report store uses as its default
  and the privacy page now reads instead of a hand copy. No report changes.
- The printable report fits a phone screen. Its guide printed the
  64-character correction-context SHA-256 as unbreakable inline code, which
  made /reports/<id>/print/ 513 px wide at a 375 px viewport; the print-only
  CSS was not the cause. The guide's digests now wrap on screen only, and the
  Chromium smoke checks the printable page at phone width. Exporter PDFs of
  four committed reports (175 pages) render identical page images at 150 dpi
  with and without the rule. No report changes.
- Every comparison report now says which visit ran first, or that the order
  was not recorded. The order was recorded but easy to miss or not shown at
  all: a v1 report carried it as one row among its measurement caveats, and
  the r2 `experiment.order` field rendered nowhere. The comparison section now states it beside the two
  visits' durations, in the scan result, the evidence explorer, the printed
  report and the PDF. "Ran first" names the visit the record names; a
  comparison captured before order randomization shipped recorded no order,
  so it reads "order not recorded" with the visit whose recorded start time
  is earlier, and links the methodology page. A before/after pair states no
  order, because its labels already give it. Every recorded order agrees with
  its visits' start times, which a new corpus test checks. This changes the
  rendered text of 1,028 of the 1,029 committed reports at a1686ebe (861 v1
  and 63 r2 comparisons with a recorded order, and 104 without one; the
  corpus holds no before/after pair). No stored report changes and no claim
  is corrected, so it takes no corrections event. docs/limitations.md and the
  methodology page describe the line.
- An absence card no longer leads with the absence its title withholds.
  When a card's absence claim was not established (evidence collection was
  cut short, a detector did not finish, or the visit returned an error or
  block page), its title said so, as in "Incomplete evidence: No Google
  Analytics observed in retained evidence before collection stopped", while
  its lead stated the absence as fact: "This visit did not contact Google
  Analytics." The title and lead of the seven absence cards now come from
  one eligibility decision, the lead confines the absence to the retained
  evidence ("No Google Analytics request appears in the retained
  evidence."), and the report-consistency gate checks the recorded choice
  against the claim's fact gate on every committed report. This changes the
  rendered text of 222 of the 1,029 committed reports at c45a9fba; no stored
  report changes.
- The input probe's loss notes no longer say a readback "did not finish".
  The `keystroke-probe-capture` count mixes request rows the probe could not
  read in full with candidate fields it skipped (offscreen, an unsupported
  type, past its field bound) or could not finish testing, so its note now
  names both causes, and the `keystroke-probe` note says the probe did not
  complete its test. The rendered notes of 8 committed reports change; no
  stored report changes. docs/limitations.md now also says that hidden and
  zero-size fields are never probe candidates.
- CSV exports neutralize a formula character that follows a semicolon or a
  tab, past any spaces or quotes, as they already did for a leading one.
  Excel opens a .csv with the locale's list separator, a semicolon in much of
  Europe, so "ok;=HYPERLINK(1)" became a field beginning "=HYPERLINK(1)".
  No committed export changes.
- A dedicated Web Worker that ends before the scanner can tie it to its
  document, having recorded nothing, no longer marks the visit's
  fingerprinting evidence incomplete (fingerprint-observer@9,
  node-detectors-v17). A worker's evidence is credited to the visit only when
  the worker, still running, answers a command sent after the page's frame
  tree came back; on a busy news page that tree comes back hundreds of
  milliseconds late, and a blob worker that runs one job and ends within a
  second is gone by then. Through @8 every such worker was an unread realm:
  the report carried the Web Workers line, a fingerprinting capture loss and
  a partial detector. In the October news sweep 41 of 500 reports carry the
  line. On 2026-10-18 a build that logs every worker's readout made 54
  visits to those sites and four others, and the line came from two causes
  alone: 45 workers on 19 visits that ended before they could vouch for their
  owner, every one of which had recorded no call at all, and shared workers
  on 6 visits (a blob SharedWorker on abc10.com and on a wthr.com frame, and
  AdScore's `js.ad-score.com` on thehour.com, lifezette.com and
  theintelligencer.com), which are never instrumented and still mark the
  evidence incomplete. A worker read in full whose document can be shown
  neither current nor replaced now counts as no realm when its whole
  snapshot records nothing, and stays one unread realm, its evidence never
  credited, when it records anything. In before and after scans of 14 sites
  the same hour, the line fell from 15 of 27 visits to 5 of 28, all 5 on
  abc10.com, lifezette.com or thehour.com, whose logged visits started a
  shared worker. The registry digest moves from `fe7a02dd...c129` to
  `40b13770...b9f8`; the normalization, methodology and every other producer
  field are unchanged, and the `node-v21-detectors-v16` rows are closed to
  their exact literals. Reports already published keep their detector
  version.
- The fingerprint observer no longer reads a frame's own deep framework code
  as unattributable listener registrations (fingerprint-observer@8,
  node-detectors-v16). A registration whose script is not the running one is
  attributed from its call stack, which the observer captured 64 frames deep;
  a capture that filled with no third-party frame counted the frame as lost,
  withheld its session-recording and input-monitoring findings and marked the
  visit's fingerprinting evidence incomplete. In the October news sweep that
  happened on 30 of 500 reports. On the 11 of those sites revisited two weeks
  later, the registrant was the lost frame's own code (React 19's commit
  traversal in Next.js pages, YouTube's embedded player, Sourcepoint's Preact
  privacy manager and an Acast player), registering 67 to 275 frames below
  its task with no third-party frame anywhere in the chain; markers seen only
  in listener-line reports (a YouTube embed, Hearst's platform scripts, a
  Sourcepoint frame) place the other 19 with them. On thehour.com the
  withheld top frame held 20 third-party origins on the session-recording
  list and 11 on the input-monitoring list. A capture that fills its 64 frames with no
  third-party frame is now taken once more, 512 frames deep: a chain that ends
  inside it reads as the frame's own registration, or as its third-party
  registrant when one sits past frame 64, and a chain that fills 512 frames
  still bounds the frame's listener attribution. A registration the first
  capture attributes keeps exactly that capture's answer, and a page that
  keeps the second capture from going deeper stays bounded, never unreadable.
  Rescanned on 2026-10-18, thehour.com and myplainview.com published their
  top frames' session-recording (17 to 21 origins) and input-monitoring (10
  to 13) findings, and attn.com, colorlines.com, kxxv.com and
  dailynorthwestern.com moved from a partial detector to complete.
  The registry digest moves from `940c0c9e...59e0` to `fe7a02dd...c129`; the
  normalization, methodology and every other producer field are unchanged,
  and the `node-v20-detectors-v15` rows are closed to their exact literals.
  Reports already published keep their detector version.
- The fingerprint observer no longer discards a whole frame when one of its
  canvas or font-measurement bounds overflows (fingerprint-observer@7,
  node-detectors-v15). Through @6 more than 128 distinct strings measured with
  `measureText`, more than 128 fonts, more than 256 canvases, more than 256
  distinct characters drawn on one canvas, or a drawn or measured string or
  font longer than 4,096 characters nulled the frame's snapshot, and the
  report published no fingerprint call or finding from that frame. Taboola's
  recommendation widget fits its headlines by measuring every character and
  character pair in the widget's fonts (1,482 to 4,993 calls on four news
  pages across three of its publisher networks). In the October news sweep
  all 121 pages that rendered the widget lost a frame, against 1 of the other
  379; on the four pages rescanned it was the main frame, and abc10.com's
  held a canvas fingerprinting and an offline audio fingerprinting finding
  the report omitted. An
  overflowed bound now withholds only the finding it limits (the
  canvas-fingerprinting finding for the canvas bounds, the canvas-font
  finding for the measurement bounds); the frame's other findings and every
  API call count publish, the fingerprinting family stays censored and the
  detector partial, and v1 reports carry one of two new lines saying which
  finding is incomplete. The canvas-font finding is never published from
  overflowed measurements: making the frames readable without that rule
  would have reported canvas font fingerprinting on every widget page from
  text layout. A dedicated worker that overflows a bound stays unread, as
  before. The two admitted lines widen the public-string policy (digest
  `344fdfdf...1563` to `bc719d41...844e`); the outgoing Node and PageGraph
  normalizations stay readable as superseded identities, and the
  `node-v19-detectors-v14` rows and `pagegraph-v4-tldts7416-active` are
  closed to their exact literals. Reports already published keep their
  detector version.
- The privacy-policy cross-check no longer reads a privacy hub as the policy
  (policy-text-cross-check@10, node-detectors-v14). A site's policy link can
  lead to a landing page whose policy is on another page it links to:
  theguardian.com's reaches /info/privacy, link cards around no prose, and
  its September report's policy card listed nine companies the policy does
  not name, among them The Trade Desk, LiveRamp, Criteo and Comscore, all
  four named at /help/privacy-policy. Rendering every page the committed
  corpus and the October news sweep read as a policy found five such hubs
  (the Guardian, Discover, Capital One, Home Depot, Walgreens), all in the
  committed corpus. At a0223c82, 56 of its reports read one as the policy
  and 52 of them still show an omission card; those cards list 245
  omissions in all, 100 of them companies the site's own policy names.
  None of the 238 sweep reports that could be
  classified read a hub. A read is now withheld (failed/`load-failed` with a
  `policy-visit` drop) when its title and h1 headings name no policy,
  notice, statement, terms or practices, its text carries under 3,000
  characters of prose sentences, and it links to another document the
  selector would read as the site's policy. The policy-page link search
  leaves out links into the page itself, which filled its twelve candidates
  on Discover's privacy center. Over the same pages this withholds the
  Guardian, Discover, Capital One and Home Depot and no policy: unlabeled
  policies that link to another policy document carry 37,327 (Cleveland
  Clinic) or 50,424 (every USA TODAY Network page) characters of prose, and
  short ones call themselves policies. Walgreens' privacy center, whose
  cards hide 7,457 characters of dialog prose, is still read. The linked
  page is not read in place of a hub: Home Depot's links first to a summary.
  Only a page whose letters are mostly Latin script is judged, since the
  prose measure reads no other script, and a link to the page itself over
  http or on its www host is the same document. Both were added before this
  version was first published, after it withheld naver.com's
  34,003-character Korean policy, which policy-text-cross-check@9 had read.
  Stored reports are unchanged.
- `SBL-CORR-2026-005`, a reviewed clarification (active), names the 52
  committed reports at a0223c82 whose privacy-policy card lists companies
  the policy does not appear to name from a privacy hub read; its record is
  https://sitebehavior.org/corrections/policy-hub-reads/. The claim is wrong
  and still renders, which docs/corrections-ledger.md says takes an event.
  The cards render unchanged, and the clarification becomes each report's
  current notice in its subhead, share text, social card and site feed, in
  place of `SBL-CORR-2026-001` on 22 reports and `SBL-CORR-2026-002` on 6.
  Every cited report is retention-pinned, and the 24 that no earlier event
  cited now refuse temporal comparison. Two of the 52 are privacy
  replacements, which the event names through their removed originals, the
  only form the ledger accepts. No stored report, corpus statistic or
  manifest changes.
- The privacy-policy cross-check no longer publishes a page shell as the
  policy (policy-text-cross-check@9, node-detectors-v13). The read waited a
  fixed second after DOMContentLoaded, so a client-rendered policy (a
  OneTrust privacy notice fetches its text over three requests) was read
  before it arrived, and the scan proxy's shared traffic budget, once spent
  by the scanned page, refused the policy page's requests. In the October
  news sweep, 19 USA TODAY Network reports published 688 characters of
  navigation as the policy, listing every observed tracker as one the policy
  does not name, beside a 62,512-character policy that names Google and
  Facebook; 52 more failed in about 90 ms, published as a policy that
  failed to load, consistent with the proxy refusing the policy's own host
  (a rescan of press-citizen.com recorded exactly that `resource-limit`
  refusal of its cm. host). The read now also waits,
  within the scan budget and at most 4 s, for the policy page's network to
  go quiet, which adds up to about 3 s to a scan whose policy page never
  does; withholds a read under 3,000 characters taken while a document,
  script or data request was still open, or after the proxy refused or cut
  short a request during the visit; and skips the visit as
  `budget-unavailable` with a `policy-visit` cap loss when the proxy would
  refuse the policy document itself. A long read stands even while tracking
  or chat fetches stay open, and a capped proxy that can still reach the
  policy's host reads it (24 such sweep visits read full policies).
- Reports from those earlier cross-checks no longer publish an omission or
  a "policy read" result from a read under 3,000 characters: the policy card
  says the cross-check was not established, as it already did for a policy
  link that led to the homepage. No stored report changes. At c45a9fba this
  withdraws 21 "does not appear to name" cards (Khan Academy's 612-character
  read named Google as unnamed; its policy names it) and 12 "made no
  statement this scan can check" cards, one per report. It takes no
  corrections-ledger event because it only withdraws a claim, which
  docs/corrections-ledger.md now states; docs/limitations.md describes the
  rule.
- The reassuring severity badge reads "Not flagged" instead of "Nothing
  observed", which sat above cards that report what was observed, such as
  "Google Analytics present, no remarketing signal".
- While the browser check runs, the scan field names the note that says why
  Scan is off: the button is disabled and takes no focus, so pressing Enter
  in the field was silent for a keyboard or screen-reader user. Each
  directory category chip names its count as sites ("Banking & money 9
  sites").
- A request, cookie or CNAME alias on a deep subdomain no longer leaves a
  finished scan unpublishable. Generalizing short labels lengthened a valid
  253-character host past the managed reader's hostname cap, and from 17
  generalized labels the re-read refused the host as invalid, so the bundle
  failed as `report-resource-limit` (a cause-less 500) or
  `redaction-not-idempotent`. Hosts that fit before are unchanged.
- The managed reader reads the sanitizer's two code-point caps (policy
  quotes, warnings) in code points, so a quote of emoji or CJK Extension B
  text with a scrubbed address no longer refuses its report; and a
  resource-limit refusal names the limit and path it broke in the server
  log.
- Security: the container build turns off Next's unused image optimizer,
  whose `/_next/image` route rendered a report's print page per request
  outside the report-read quota; the transport reader unwraps exactly one
  job envelope, so a doubly wrapped import cannot skip the per-family caps;
  a consent result naming an `Object.prototype` member is refused instead of
  throwing; and a Turnstile transport failure answers with a fixed sentence,
  logging the transport text.
- Security: next moves to 16.3.8, the sharp override to 0.35.5 and
  source-map-js to 1.2.2, past GHSA-cjq9-62q9-8jv4 (CVE-2026-94483, high,
  server-side request forgery in Image Optimization) and five moderate or
  low Next.js advisories fixed in the same release, GHSA-wq5f-xc86-pv6w
  (high, bundled librsvg) and GHSA-68fv-2mgg-jv7q (CVE-2026-93749, high,
  event-loop denial of service through postcss's source maps), which made
  main CI's `npm audit` and both Trivy scans fail at `ab164b80`. next stays
  on the 16.3 line, and no other package changes version except next's and
  sharp's platform binaries and @next/env. No measurement identity moves.
- Five scan refusals that reached the visitor without a declared cause now
  carry one, with their own notice: a host lookup that ran past its 5 s
  deadline (`host-lookup-timeout`, 503, worded to blame neither the address
  nor the site; the scanner's direct entrypoint, which called the same
  timeout `target-unreachable`, now declares it too), a public-suffix host
  (`public-suffix-target`, 400), a token-shaped tenant under a private suffix
  (`generalized-tenant-target`, 400), a host with more than 64 addresses
  (`address-fanout-target`, 400), and a finished r2 report the scanner
  withheld because its own content is not a fixed point of redaction
  (`report-redaction-unstable`, 500; this was the generic "could not
  complete" error, and the reason still goes to the server log). The same
  refusal produced by the build on every report alike (a normalization
  identity or redaction version the reader cannot read, an exception in the
  sanitizer), every other persistence refusal, and a resolver failure such
  as `EAI_AGAIN` still have no declared cause. The synchronous scan route
  carries the cause; a scan job, durable or in-process, records only a
  message, so its failed status carries the declared refusal's sentence and
  no cause. A page built before this change renders the server's own
  sentence for the new causes, as for any unknown cause.
- A visit whose requested address, or the address its redirects ended on,
  has no name an r2 report can carry now declares `unnameable-subject-target`
  (400) with its own notice. An IP literal or a public suffix there was the
  builder's generic 500, and a generalized tenant was refused at persistence
  as a redaction failure; nothing is published in either case, as before.
- A scan budget that runs out in the scanner's own setup (browser, Shields
  engine, scan proxy, context and page), before the page is requested, now
  declares `service-error` (503) instead of `page-load-timeout`, whose notice
  told the visitor the page was slow; so does a navigation that times out
  inside a window the setup cut below the 30-second navigation timeout.
  Both sentences keep the phrase the featured-scan retry recognizes.
- A failed page load the scanner can attribute to the site now declares
  `page-load-failed` (502) with its own notice: Chromium named a network
  error from the site's side (TLS, HTTP, a refused, reset or timed-out
  connection), and the scan proxy recorded only refusals it reads as the
  site's answer on the target or a redirect hop. A refused, reset or
  timed-out upstream connection is read that way although the network
  between, or an outage of the scanner's own egress, produces the same.
  Every other navigation failure stays a cause-less 502, and its sentence
  no longer blames the site: the proxy's resolver failure, traffic bound or
  a socket error the scanner's own host raised (`EMFILE`, `ENOBUFS`,
  `EADDRNOTAVAIL` and the like, now recorded apart from the site's upstream
  failure) on the navigation, any proxy budget refusal during the visit, a
  full proxy block record, Chromium's generic or machine-side network
  errors (`ERR_FAILED`, `ERR_NETWORK_CHANGED`, `ERR_NAME_NOT_RESOLVED` and
  the like), the scanner's own route abort, a browser that closed. The scan
  proxy records the resolver's authoritative no-such-name (`ENOTFOUND`,
  `ENODATA`, or an empty answer) as `name-not-found`, apart from other
  resolution failures, the reading the scan target check already gave it.
  The featured-corpus refresh's failure taxonomy, which reads the sentence,
  now counts the cause-less navigation failure against the scanner (an
  unrecognized failure) instead of excusing it as a site that refused an
  automated visit, and retries it once as transient, since its sentence
  advises trying again shortly. Only the failure attributed to the site
  still leaves the scanner's success-rate denominator.
- A page address the site answers with a file to download (an attachment,
  or a PDF, which headless Chromium does not render) now declares
  `page-is-download` (422) with its own notice and no retry advice. It was
  the cause-less 502 that said the site may be down, unreachable, or
  blocking automated visits, although the site had answered. The featured
  refresh counts it against the scanner and never retries it.
- When the page route's own re-check of the navigation's host, made
  seconds after the scan gate's, refuses it as private, unresolvable, past
  its lookup deadline, or with too many addresses, the scan now ends with
  the gate's own declared refusal (`private-target`, `target-unreachable`,
  `host-lookup-timeout` or `address-fanout-target`) instead of the cause-less
  502 that said the site may be down, unreachable, or blocking automated
  visits. A resolver failure on that re-check stays a cause-less 502, with
  the sentence that blames neither side.
- A scan whose privacy-policy link read threw before any policy visit, for a
  reason other than the scan budget, no longer fails to publish on r2. The
  scanner records that as a failed policy detector with no policy phase, which
  the detector obligations admit, and the builder had refused it; the built
  report now persists and reads back like any other.
- A scanner quota refusal (HTTP 429) now reaches the visitor as the declared
  `rate-limited` notice instead of raw server text. The notice says the scanner
  reached a request limit, blames no one (the quota store merges per-visitor and
  global windows, so it cannot know whose traffic fired it), and states the
  server's wait when the response carries one. An older page talking to a newer
  scanner, or the reverse, still renders a true sentence.
- A completed scan could fail to publish (a 500) when a request with an
  unrepresentable HTTP status sat on a row that publication later drops; the
  markers are now counted over the retained rows. Grounding drops (a CNAME cloak
  whose host was not retained, an ungrounded policy entity) are recorded as
  dropped evidence instead of as a budget that was never reached.
- The leading-dot invalid-host marker is terminal in the hostname redactor, so
  redaction stays idempotent for it.
- Static builds offer the evidence explorer's PDF control on committed reports
  only when `NEXT_PUBLIC_SITE_BEHAVIOR_LAB_PDF_EXPORT_ENABLED=1`, matching the
  receipt, and the saved-page explorer's PDF link now binds the source and
  correction hashes as the receipt link does. An undeclared self-hosted build
  that fronts a container loses that control; set the flag to restore it.
- The print route renders the site scope caveat from the footer's constant, so
  the PDF no longer omits the restart-safe retry sentence.
- A release attest job re-run alone now finds prepare's artifacts (they are named
  by prepare's attempt, bounded to 1 through 100) instead of refusing as a
  substitution. `release:governance:verify-selection` and three sibling operator
  scripts compile `dist/schema` before loading it, so a fresh clone runs them and
  a stale build cannot pass.
- An anchoring run that pushed its proposal branch but could not open the pull
  request no longer finishes green on the re-run with no pull request; the
  re-run opens it after checking the branch is one log-only commit on main.
- Retention: a second container's in-flight delete no longer refuses a finished
  publication on another container. Durable jobs (disabled in production): the
  admission time is bounded by the Durable Object's clock, and a refused
  preparation is remembered for its admission window so a replayed Turnstile
  token buys no second preparation.
- Each proxy DNS lookup has a 35 s backstop past a default resolver's own retry
  schedule, and the container raises the libuv pool from 4 to 16 threads so slow
  lookups in one scan cannot queue another scan's preflight into a refusal.
- The CNAME reference research instrument applies public-suffix wildcard,
  exception and IDN rules (`cname-reference@2`). Nothing committed was produced
  with `@1`.
- Test hygiene: the policy PDF stop check bounds the parse thread's own CPU work
  instead of a wall window, and the print request cap is pinned to the scanner's
  recording cap.
- A Shields filter-match count could include a request the engine had not yet
  evaluated at the passive-load boundary, and on a small page exceed the
  evaluated count, which failed the r2 report. The count now covers only
  requests classified by that boundary, so it can only go down; v1 counts are
  unchanged.
- After a script redirect, the recorded HTTP status described the first
  document instead of the page the report measures, so a 200 loader that
  redirected to a 403 block page read as a normal load (consent was clicked,
  the input probe typed and the block page's policy was followed), and a
  static host's 404 that redirected to its 200 app shell read as a failed load.
  The status is now the newest main-frame document on the frozen subject's
  origin (redirect hops and 204/205 responses excluded), and v1
  `summary.status`, r2 `qualityFacts.status`, the HTTP warning, the subject
  classifier and the consent, keystroke and policy gating all read it. Detector
  outcomes on redirected visits change without a detector version bump.
- A navigation the input probe blocked stayed in the request log and in the
  probe's own capture. A child-frame navigation carrying the test value then
  published a third-party document row that never loaded and a keystroke
  finding naming a host that never received anything. Once the abort succeeds,
  a blocked navigation now leaves the log and its counts, keeps its lost request
  coverage record, and names no recipient. One that would have carried the test
  value to a third party leaves the input check incomplete, so the report does
  not state that the value stayed on the page. v1 reports have no quality
  block, so the scanner now also emits a fixed warning whenever it stops a
  navigation while the probe runs, carrying the value or not, and v1 readers
  read it like a request deadline, as r2 reads the loss: the request evidence
  is incomplete, the visit leaves the corpus population and is not compared or
  benchmarked on third-party services, and the keystroke claim is left to the
  probe's own lines (next entry). The route stops every navigation started
  while the probe runs, an ad frame rotating during its wait included, and a
  v1 visit with such a stop now leaves the corpus population and the
  third-party benchmark, as r2 visits already did. None of the 30 runs of the
  2026-09 toolchain canary (five sites, theguardian.com among them) recorded
  one, so this is expected to be uncommon; where it happens, a refreshed v1
  aggregate pools fewer runs for that reason, not because the sites changed.
- A v1 report stated that no typed value left the page whenever the input probe
  did not complete its test in a way r2 records only in the detector's status:
  a navigation it stopped that would have carried the value to a third party,
  a request whose URL or body it could not read in full (one past its capture
  bounds included), a field it left untested or that refused the value, its
  own work failing, too little time to start it, and a page that left the
  recorded site before or during it. v1 reports have no detector status. The
  scanner now adds one of two fixed warnings in each of the first five cases,
  an unread-request line for a request it stopped or could not read in full
  after its first keystroke and an incomplete-test line for the rest (a
  request lost before any keystroke included, since the page had not yet seen
  the value), and v1 readers treat the
  keystroke claim, and only that claim, as incomplete for either line and for
  the existing lines that say the page left the recorded site before or during
  the probe. Request evidence, comparisons and the corpus population stay as v1
  measured them. More new v1 visits therefore lose the calm headline, each
  one where r2 already withheld the claim: 15 of the 126 committed r2 runs
  (recorded under earlier probe versions) and all 6 github.com runs of the
  2026-09 toolchain canary ended with the keystroke check incomplete. The two lines and the stopped-navigation line
  above join the listener-withheld warning below in this release's
  public-string policy widening.
- A v1 consent visit whose click left the recorded site says so, and keeps its
  requests, cookies, storage and fingerprinting at the pre-click boundary, but
  v1 readers read all four as complete: third-party services (benchmarked),
  cookies, storage keys and fingerprint and session-recording findings were
  allowed where r2, which records a dropped loss for each, withholds them. v1
  readers now read that line as lost coverage in those four families. The input
  probe's disclosure that its requests were omitted from the log, written when
  the page left the recorded site after the probe typed, is now read as lost
  request coverage, like a stopped navigation. Both are reader changes: no
  committed report carries either line, and no string or digest moves.
- Three more losses that r2 reports record had no v1 line, so v1 readers read
  the lost families as complete: a page that left the recorded site before the
  scanner finished reading its state (requests, cookies, storage and
  fingerprinting; an observe-mode visit then published no cookies and no
  storage, read as a complete absence), a page that left the site while the
  input probe ran (requests and fingerprinting; the probe's subject line is
  also added where r2 records no loss, and its omitted-requests disclosure says
  nothing about fingerprinting), and a window or tab the page opened, whose
  requests the scanner blocks and leaves out of the log (requests, in any
  phase). The scanner now adds a fixed warning beside each r2 loss, and v1
  readers censor the families r2 drops for that loss: such a visit leaves the
  corpus population and is not compared or benchmarked on third-party
  services, and a page that left before its state was read also withholds its
  listener findings, as r2 does over its fingerprint detector. One residue
  stays: for a probe that lost the page, r2 also marks `detector-output`
  censored over the keystroke detector, which v1 records only through the
  keystroke claim's own reason. No v1 surface shows that family, so no claim
  r2 withholds stands on v1. No committed report
  carries any of the three lines. They are new admitted public strings, so
  they move the public-string policy digest with this release's redaction
  change.
- The input probe's block of a main-frame navigation (a form submitted through
  another frame's `submit`, for example) replaced the page with an error page,
  so the scanner's own block read as the page leaving the recorded site: the
  probe was discarded and fingerprinting was censored. The probe now stops
  these navigations the way a cancelled navigation stops, the page stays in
  place, and the probe completes on the rest of what it observed.
- On a GPC visit, a worker started by another worker, or built through
  `Worker.prototype.constructor`, could stand in for a page worker the
  verification channel never reached, so a worker that ran without the signal
  went undisclosed. Attaches are now tagged by the session they arrive on, and
  checked against the browser's own record of the page's dedicated workers as
  well as the page-side construction count. A visit whose channel never opened
  now discloses the larger of the two counts. Two narrow gaps remain: a worker
  in a frame the automation layer cannot place is missing from the browser's
  record, and a dedicated worker started inside a `SharedWorker` is in neither
  record.
- A consent banner read that lost a frame was recorded as "banner not visible",
  so a banner that could have been in the unread frame completed a
  visible-then-hidden transition and published a weak signal of the chosen
  consent. Such a moment is now left out, as a read of no frame already was;
  without the after-click moment the choice state is unavailable. It records
  no capture loss, so a choice the TCF API or OneTrust readback verified stays
  verified and uncensored, and a frame that detached during the read, which
  shows nothing, does not count as unread.
- A v1 report dropped a session-recording or input-monitoring detection without
  a trace when a script origin it named had no publishable registrable domain
  (a path-style S3 host, a bare IP address, a host that is itself a public
  suffix), and then stated that no listener signals were observed. The v1
  sanitizer now adds a fixed warning when it withholds such a detection, and v1
  readers treat the listener claim, and only that claim, as incomplete. r2
  already recorded the drop as a capture loss, which also censors the keystroke
  claim; a v1 keystroke recipient redacts to a host marker the sanitizer
  accepts, so the v1 line leaves that claim alone. The new admitted warning
  moves the public-string policy digest and both r2 normalization identities;
  the outgoing ones are closed with this release's identity bookkeeping. No
  committed report changes. Reports whose detection was dropped before this
  change cannot be identified, because raw evidence is not retained.

### Measurement epoch

- The node-detectors-v10 measurement epoch declares, in one step, the
  identities the fixes above move, so no report presents new behavior under
  the old identity. It moves no toolchain input: Playwright 1.63.0,
  adblock-rust 0.13.3, tldts 7.4.13 and the September 21 Brave lists stay.
  Recorded identities, old to new:
  - Base Node methodology, which is also the v1 methodology token and the
    corpus cohort key:
    `shields-request-context-v2-adblock-rust-0.13.3-request-method-v1-playwright-1.63.0+subject-validity-v3+detector-coverage-v2`
    to
    `shields-request-context-v2-adblock-rust-0.13.3-request-method-v1-playwright-1.63.0+subject-validity-v4+detector-coverage-v2`,
    for the subject's HTTP status.
  - r2 methodology suffix: `consent-r2-v4` to `consent-r2-v5` (a banner
    moment read from only some frames), `gpc-worker-application-v2` to
    `gpc-worker-application-v3` (worker attach accounting) and
    `active-probe-v2` to `active-probe-v3` (probe-blocked navigations), with
    the new base in front.
  - Detectors: `synthetic-sentinel@4` to `synthetic-sentinel@5`, because a
    navigation the probe blocks is no longer searched for the test value or
    counted toward the probe's capture cap (one that would have carried the
    value to a third party leaves the probe incomplete instead), and a probe
    whose own main-frame block used to end it now runs to the end.
    `DETECTOR_REGISTRY_VERSION` moves from `node-detectors-v9` to
    `node-detectors-v10`, and its digest from `b15c8281...4715` to
    `6f8d32c3...5657`. Recomputing the v9 digest from the current inputs
    with only the keystroke version and the registry label restored
    reproduces `b15c8281...4715`, so nothing else moved. The obligation
    target registries keep v9 as a closed epoch and enforce v10.
    No other detector version moves: the subject status changes consent and
    policy outcomes on redirected visits the way subject-validity-v3 did,
    without a detector version bump, and the keystroke outcomes it changes
    ride on `synthetic-sentinel@5`.
  - Node and PageGraph r2 normalization: public-string-policy-v3
    `cb7064a1...059d` to `b40a333a...3d51` under the same `tldts@7.4.13`, a
    widening by four admitted warnings, the listener-withheld line and the
    input probe's unread-request, incomplete-test and stopped-navigation lines.
- The probe and GPC worker revisions also change what v1 reports record (v1
  request rows after a probe-blocked navigation, the input probe's
  unread-request, incomplete-test and stopped-navigation warnings, and when
  the GPC worker warning appears), but their components stay in the r2 suffix
  where their earlier revisions were declared. The v1 token still moves in this epoch,
  through subject-validity-v4, so no v1 cohort mixes reports from before and
  after either change.
- The reviewed corpus line advances to the new base. No committed report is
  on the outgoing line, so its replayed handoff moves nothing, and the
  published aggregate changes only when a refresh on the new line passes the
  handoff gate.
- Published reports keep their recorded identities. The deployed producer
  rows `node-v12-toolchain-2026-09-active-lists-2026-09-21`,
  `node-v12-toolchain-2026-09-active-no-adblock` and
  `pagegraph-v4-tldts7413-active` are closed to their exact literals (the v12
  methodology, the cb7064 normalization, node-detectors-v9 and a frozen copy
  of the September 21 lists under adblock-rust 0.13.3), byte for byte what
  the deployed source produced. The outgoing normalizations stay readable as
  superseded identities, and v1 reports that name the outgoing base stay
  fixed points of the sanitizer. The new active rows are
  `node-v13-detectors-v10-active-lists-2026-09-21`,
  `node-v13-detectors-v10-active-no-adblock` and
  `pagegraph-v4-listener-withheld-active`.

### Redaction v5

- Two kinds of string a saved report could publish are now withheld. A hosting
  tenant label under a shared provider suffix (the first label of a
  registrable domain under a private public suffix, such as `akamaihd.net`) is
  generalized to `{label}` when it holds a dashed or underscored IPv4 address,
  when it is at least 32 characters long with five or more separate digit
  runs, or when a segment of it (split on `-` and `_`) is a Unix timestamp in
  seconds or milliseconds, a run of sixteen or more digits, a hex token of
  sixteen or more characters mixing digits and letters, or a token of sixteen
  or more characters with at least three digit runs, wherever a host or
  registrable domain is published:
  request, provenance, cookie, CNAME, consent-frame and policy hosts, a
  Shields-list tracker's domain and entity, and policy entities. Akamai's EUM
  beacon hosts put the scanner's egress address, a visit timestamp and
  per-visit tokens there. A site whose own host has such a label is refused
  before the scan. An email address, obfuscated address (`[at]` or `(at)`),
  `@` handle, URL with a scheme, `www.` host or host with a path inside a
  quoted policy sentence becomes `[redacted]`, and so does any run of nine or
  more digits (seven or more after `+`) with at most two separators between
  digits: a phone number, but also a statute range joined by a dash or slash
  such as `1798.100-1798.199`, or a date followed by a time. The quote is then
  marked incomplete, so its claim is kept but never checked. A bare hostname
  and a shorter number are kept. The shapes cover the per-visit patterns
  seen in published reports, not every identifier: a dashed IPv6 address, a
  shorter token, a sparse token whose label has fewer than five digit runs,
  and a numeric id that is neither a timestamp nor sixteen digits long
  survive. Platform default hostnames, such as Heroku's
  `example-app-1234567890ab.herokuapp.com` and a Cloud Run service URL, stay
  verbatim and scannable.
- Identities, old to new. `REDACTION_VERSION` stays 4: every committed sidecar
  and logged r2 wire pins revision 4, so the narrowing is named by the
  public-string policy instead. `PUBLIC_STRING_POLICY_VERSION` moves from
  `public-string-policy-v3` to `public-string-policy-v4`, and the policy digest
  from `b40a333a...3d51` to `359b216f...e9bc`, which now also hashes the tenant
  shapes and the quote spans. The same move admits the three v1 warnings for
  a page that left the site or opened a window, which `b40a333a` replaced with
  the redacted-warning marker, so it is a narrowing that also carries a
  widening. Both r2 normalization identities move with it; `tldts@7.4.13` and
  the allowlists do not.
- The outgoing Node and PageGraph normalizations stay readable as superseded
  identities, recorded as the second kind of owner exception the superseded
  list admits: a reviewed sanitizer narrowing, with its removed strings and
  their positions, the three admitted warnings, the committed-corpus proof,
  the retention bound and the owner's acceptance on 2026-09-25 in the entry. The outgoing producer rows
  `node-v13-detectors-v10-active-lists-2026-09-21`,
  `node-v13-detectors-v10-active-no-adblock` and
  `pagegraph-v4-listener-withheld-active` are closed to their exact literals
  (the v13 methodology, the `b40a333a` normalization, node-detectors-v10 and a
  frozen copy of the September 21 lists under adblock-rust 0.13.3), byte for
  byte what the epoch's source produced. The new active rows are
  `node-v14-public-string-policy-v4-active-lists-2026-09-21`,
  `node-v14-public-string-policy-v4-active-no-adblock` and
  `pagegraph-v4-public-string-policy-v4-active`.
- The methodology does not move, and neither does the v1 token. The three v1
  lines above for a page that left the site or opened a window change what v1
  reports record and how v1 readers censor inside the current reviewed line
  (the `subject-validity-v4` base). No committed report carries that line, so
  no committed cohort can mix reports from before and after the change.
- Stored shares are not rewritten. The reader re-runs the current sanitizer,
  so a share saved under the outgoing identity that holds a string v4 removes
  is no longer served, and the remediation planner refuses to rewrite it. The
  application stops serving a share at seven days and the bucket deletes it at
  eight, so this affects at most the shares saved in the eight days before the
  deploy. The owner accepted that instead of a migration.
- Two committed reports published such tenant hosts:
  `20260727-f378d41658184b8e1b014ae2e41b8541` and
  `20260817-693b5bc1c455e1be2d0b42b4d8efa292`, both Shields comparisons of one
  site with two affected hosts each. They are replaced for privacy: redacted
  copies are published as `20260727-4006618d80dc779268592042b119010e` and
  `20260817-8d7ada3c1897a6c494396ed15db32a53`, the originals are removed, and
  `SBL-CORR-2026-004` (privacy-superseded) names both pairs. Each copy is the
  current sanitizer's output with only its share moved: the two hosts become one
  `{label}.akamaihd.net` row, so the unblocked run counts one fewer
  third-party domain (44 to 43, and 43 to 42), and every earlier correction
  event applies to the copy. No committed quote changes, and no comparison
  decision in the corpus moves. `npm run reports:remediate -- --privacy-replace
  <report-id>` produced them and refuses during a measurement freeze, as the
  pruner does. This reduces what is served only: git history and the archived
  earlier releases still hold the original bytes, and the earlier release
  receipts and the transparency log still list their digests.

### OffscreenCanvas and Web Workers

- The fingerprint observer now reads OffscreenCanvas 2D work in the page.
  Text drawing, `drawImage`, `getImageData` and `measureText` on an
  OffscreenCanvas 2D context feed the canvas readback and font-probing
  heuristics with the same thresholds as a page canvas, and page and offscreen
  canvases share the one 256-canvas tracking cap. An export through
  `convertToBlob` is recorded as its own API, `canvas.convertToBlob`, only when
  its promise fulfills, never as `canvas.toBlob`, so an export still pending
  when the visit's evidence is collected is not recorded. Text drawn offscreen
  is traced into another canvas only through `drawImage`, including
  `drawImage` of a bitmap made by `transferToImageBitmap` or
  `createImageBitmap`, and a page canvas whose control moved to an
  OffscreenCanvas with `transferControlToOffscreen` is read as showing that
  OffscreenCanvas's text. Any other route, such as an ImageBitmap handed to a
  `bitmaprenderer` context or a pattern made with `createPattern`, is not
  traced, for either kind of canvas. Before this, a page that
  fingerprinted only on an OffscreenCanvas left no event and no detection, so
  its fingerprint card read quiet. WebGL on an OffscreenCanvas was already
  observed. The observer captures the OffscreenCanvas intrinsics at init, so a
  page that later replaces its constructors, methods or getters cannot hide
  the work, and it brands canvases and contexts with their native getters
  rather than their prototype chains, so re-prototyping a canvas or context,
  or planting a throwing prototype trap, neither hides the work nor breaks
  the page's calls.
- Every promise call the observer records (`convertToBlob`,
  `createImageBitmap`, `OfflineAudioContext.startRendering`,
  `RTCPeerConnection.createOffer` and `setLocalDescription`) now hands the
  page a promise of its own that settles as the native one does, one
  microtask later. A rejection the page leaves unhandled reaches
  `unhandledrejection` as it does unobserved, where the audio and WebRTC calls
  used to mark it handled, and a page that swaps `Promise[Symbol.species]` or
  the promise constructor around a call no longer keeps a fulfilled call from
  being recorded.
- Every arm now opens the scanner's DevTools channel to the measured page and
  holds each dedicated worker, workers started by other workers included,
  paused before its first statement while the arm's installers run in order,
  then resumes it once. Only the GPC arm used to open this channel. Its
  installer is unchanged: it still installs and reads back the signal inside
  each worker first in the pause, and its accounting and disclosure are the
  same. Every arm then installs the fingerprint observer in the same pause
  (next item). Playwright already holds every worker paused until its own
  setup finishes, so this lengthens an existing pause rather than adding the
  first one, but the lengthening is a change to the visit in every arm,
  baseline included. In the design's local measurements of a prototype of
  this install (one macOS machine, headless Chromium 153, before the install
  landed), a dedicated worker's start took 3 to 6 ms longer than under
  Playwright alone, a burst of eight workers 7 to 8 ms longer, and each
  wrapped call inside a worker 0.6 to 1.5 microseconds longer. A worker whose
  script arrives late pays the same, because the pause comes after the fetch.
  The pause waits only for the installs on the worker's own session: nothing
  answered on the page's main thread holds it, so a page busy in a long task,
  or waiting on a pending navigation, does not hold its workers for that
  time. The design measured on idle pages only.
  The GPC arm still pays about 0.4 ms per worker more than the others for its
  own handshake, now small beside the install every arm pays; what grows is
  every arm's distance from an ordinary visit. A visit whose channel cannot
  be established still proceeds without it, as the GPC arm already did.
- In every arm, each dedicated worker now gets the page's own fingerprint
  observer, the same function with the same wrappers and heuristics, installed
  in the pause above before the worker's first statement. The install runs
  where a read of `self.location` or a WebGL context creation would crash the
  renderer, so the observer never does either in a worker, and a real-Chromium
  test installs it into paused workers of nine shapes, including ones whose
  script 404s, fails an import or fails to parse, and fails on a crash.
- Canvas, font and WebGL work inside each dedicated worker now reaches the
  report, in every arm, read back at the same two moments as the page's own
  evidence: the passive boundary and the final state read. A worker has no
  read surface. In its pause the scanner adds a DevTools binding that the
  observer captures and deletes from the worker's global before the worker's
  first statement, and the worker streams over it: the first recording of a
  task sends "open" at once, and the task's microtask checkpoint sends the
  worker's whole cumulative snapshot. Delivery can lag the worker by seconds
  when emissions queue up, so a read of a running worker first sends it a
  DevTools query that it answers on its own thread, between two statements
  even inside a long task or an `Atomics.wait`, and whose answer arrives
  behind everything the worker sent before answering. The worker's state is
  its last word when that answer arrives. A worker whose last word then is
  "open" is still inside a task, and the read waits up to half a second in all
  for the answers and for that task's snapshot, rather than taking the state
  from before the task; a worker without either by then is unread, never read
  at an older state. Each worker's snapshot is normalized and merged by the
  same functions as a frame's, once per worker, so nothing is counted twice,
  and heuristics apply per worker as they do per frame. A worker is credited
  only while its document is current. Its owner frame and loader are read
  from the page's frame tree beside the install, never holding the worker;
  since that tree is answered on the page's main thread, possibly only after
  a pending navigation has committed, a loader counts as the owner's only
  when the worker itself answers a DevTools query sent after the tree
  arrived, which a worker whose document was replaced no longer does. Each
  read then counts a worker, attached or gone, only if that document is in
  the page's frames read at the moment of the read, so an interstitial that
  fingerprints in a worker and then navigates to the site is not credited to
  the site, and a frame that navigates while the read is still waiting on
  another worker does not take back a worker its document had at that moment.
  That holds whatever state the navigation left the worker's stream in: a
  busy worker it ended mid-task is excluded with its document, not counted
  unread. A worker whose evidence cannot be read in full (its install failed,
  it was still mid-task or its evidence was still queued when the wait ended,
  its stream broke, the DevTools channel went away while it ran, its owner
  document could not be recorded or the worker could not vouch for it, or the
  browser reported it and the channel never attached it) is an unread realm
  (next item). A worker a document starts while its own navigation is
  pending is one of these: its owner can only be read after the commit, when
  the worker has gone, so it is neither credited to the next document nor
  excluded.
- An unread worker realm now marks the visit's fingerprinting evidence
  incomplete, never clean. It adds to the existing `fingerprinting` capture
  loss under the existing `fingerprint-observer` detail, whose count is now
  the observer realms (frames and workers) whose evidence is incomplete, at
  the read where it was unread, and the detector reads partial, never failed,
  when every frame was read. A new fixed warning says so on v1: "The
  fingerprint observer could not read one or more Web Workers the page
  started, so fingerprint-like API calls and heuristics for this visit are
  incomplete." Neither existing observer line is true of a worker (one says a
  frame was not read, the other that every frame was), so the new line stands
  beside them, and it follows both reads: a worker unread only at the passive
  boundary, which r2 records as that boundary's loss, still carries it, so
  v1 withholds what r2 withholds. v1 readers censor the fingerprinting and
  detector-output families for it exactly as for the frame line, and the
  reader notes on both wires say which loss it was, the frame line first,
  then the worker line, then the listener line. A page's `terminate()` costs
  evidence only when a read falls inside it: Chromium lets the worker's task
  run for about two seconds and still delivers its last snapshot as it ends
  the worker, so a worker terminated well before a read is read in full.
- A shared worker the page starts now marks the visit's fingerprinting
  evidence incomplete, in every arm: the owner's call is that a page that ran
  code in a realm the observer cannot see never reads clean. The observer is
  not installed in shared workers (Chromium does not attach them to a
  page-scoped session), so the scanner's DevTools channel watches for them
  instead, with browser-level target discovery filtered to shared workers of
  the scan's own browser context, which neither attaches nor pauses them.
  Each one counts as one unread realm for the whole visit, with the worker
  line above. Discovery rides the same channel, so on a visit whose channel is
  unavailable no shared worker is seen; the channel is established only with
  discovery armed, so it never holds dedicated workers without it. In a
  consent comparison, r2 places fingerprint detections and call counts
  before or after the click only when the read just before the click covered
  every realm, so a shared worker the page started by then, like a frame or
  a dedicated worker unread at that moment, withholds every r2 fingerprint
  detection and call count of that visit, the page's own included; v1, which
  has no phases, keeps them. A shared worker started after the click marks
  the evidence incomplete without withholding them.
- The coverage boundary entry for OffscreenCanvas 2D work is now
  `cross-realm-canvas`, and covers what stays unobserved: canvas and font
  work split across the page and a worker (text drawn in a worker and read
  from an image the page receives, or drawn by a worker on a canvas the page
  transferred to it and exported by the page), and shared workers and
  worklets. It says that a dedicated worker whose evidence cannot be read in
  full, and a shared worker the scanner sees start, mark the visit's evidence
  incomplete rather than clean, and that a visit without the DevTools
  connection cannot see a shared worker start. It still
  names the page-realm routes above that are not traced and the pending
  export, and says that reports measured before node-detectors-v11 observed
  neither OffscreenCanvas 2D work in the page nor any canvas, font or WebGL
  work inside a worker, with the markers a reader finds on one (an r2 report
  whose fingerprint detector is `fingerprint-observer@4` or earlier and whose
  methodology lacks `+worker-fingerprint-v1`, or a v1 report without
  `+fingerprint-surface-v2`), so a quiet canvas, font or WebGL finding on one
  does not rule that work out.
- Recorded identities, old to new:
  - Base Node methodology, which is also the v1 methodology token and the
    corpus cohort key:
    `shields-request-context-v2-adblock-rust-0.13.3-request-method-v1-playwright-1.63.0+subject-validity-v4+detector-coverage-v2`
    to
    `shields-request-context-v2-adblock-rust-0.13.3-request-method-v1-playwright-1.63.0+subject-validity-v4+detector-coverage-v2+fingerprint-surface-v2`.
    `fingerprint-surface-v2` names the whole surface the observer now reads:
    OffscreenCanvas 2D work in the page and canvas, font and WebGL work in
    every dedicated worker, together with the every-arm worker pause that
    reaching the workers takes and the new v1 worker line. The earlier
    surface, page canvases only, was unnamed, so only the revision carries a
    component, as with `gpc-worker-application-v2`. Both halves land before
    any deploy, so the v1 token moves once.
  - r2 methodology: the base move above, and one new component,
    `worker-fingerprint-v1`, appended after `auxiliary-context-block-v1`. It
    names the every-arm paused attach, the observer installed in each
    dedicated worker, the streamed readback behind a barrier at both reads,
    owner-document scope, and the accounting that makes an unread worker
    realm, or a shared worker the channel sees start, a fingerprinting
    capture loss (a visit whose channel was never established sees no shared
    worker, as above). Earlier
    methodologies observed no worker realm, so only this revision carries a
    component. `gpc-worker-application-v3` does not move: its installer runs
    first in the same pause with the same readback and loss definition.
  - Detectors: `fingerprint-observer@4` to `fingerprint-observer@5`, which
    covers both the page's OffscreenCanvas work and the worker realms: @5
    was never deployed (`main` and `production` still carry @4), so the
    worker realm does not need a version of its own.
    `DETECTOR_REGISTRY_VERSION` moves from `node-detectors-v10` to
    `node-detectors-v11`, and its digest from `6f8d32c3...5657` to
    `80209bf7...e22a`. The digest also hashes the fingerprint vocabulary, so
    recomputing it from the current inputs with the registry label and the
    observer version restored and the `canvas.convertToBlob` token removed
    from both vocabulary arrays reproduces `6f8d32c3...5657`, and nothing else
    moved. Keeping the token gives `6d76e9d9...ce13`, a value no deployment
    carried. The worker realm adds no event token, reason code or
    obligation, so the digest stays `80209bf7...e22a`. The obligation target
    registries keep v10 as a closed epoch and enforce v11.
  - Node and PageGraph r2 normalization: public-string-policy-v4
    `359b216f...e9bc` to `63947670...7366` under the same `tldts@7.4.13`, a
    widening by two admissions: the `canvas.convertToBlob` token and the new
    worker realm line. Removing both from the current policy inputs
    reproduces `359b216f...e9bc`, and a test holds that. The token alone gave
    `7fd4ef76...69f5`, a value no deployment carried, so it has no
    superseded entry. The policy name stays `public-string-policy-v4`: a
    widening is not a policy revision, as the v9 and v10 detector epochs'
    widenings kept v3.
- The reviewed corpus line advances to the new base. No committed report is on
  the outgoing line, so its replayed handoff moves nothing, and the published
  aggregate changes only when a refresh on the new line passes the handoff
  gate. New v1 reports count OffscreenCanvas work and dedicated worker work
  in `fingerprintEvents` and may carry canvas, font and WebGL detections the
  outgoing line could not, so they are not pooled with it. A new v1 run with
  a worker the observer could not read, or with a shared worker its DevTools
  channel saw start, carries the worker line, so its `fingerprintEvents` is
  not counted in its cohort, as for the frame line; a site that starts a
  shared worker on every visit therefore contributes no `fingerprintEvents`
  on the new line from any visit whose channel was established. A visit
  whose channel was not established cannot see a shared worker start, so it
  carries no line for one and its `fingerprintEvents` is counted. A canary panel
  site that uses OffscreenCanvas or fingerprints in a worker can move the
  toleranced `fingerprintEvents` metric legitimately.
- Published reports keep their recorded identities. The deployed producer rows
  `node-v14-public-string-policy-v4-active-lists-2026-09-21`,
  `node-v14-public-string-policy-v4-active-no-adblock` and
  `pagegraph-v4-public-string-policy-v4-active` are closed to their exact
  literals (the v13 methodology, the `359b216f` normalization,
  node-detectors-v10 and a frozen copy of the September 21 lists under
  adblock-rust 0.13.3), byte for byte what `89ae341f` produced. The outgoing
  normalizations stay readable as superseded identities, and v1 reports that
  name the outgoing base stay fixed points of the sanitizer. The new active
  rows are `node-v15-detectors-v11-active-lists-2026-09-21`,
  `node-v15-detectors-v11-active-no-adblock` and
  `pagegraph-v4-convert-to-blob-active`; they follow the live methodology and
  normalization, so they carry `worker-fingerprint-v1` and `63947670` with no
  further row, and the PageGraph row keeps the name of the epoch's first
  admission.

### Brave Shields lists

- The Shields simulation uses the Brave default filter lists fetched
  2026-11-16 (31 lists, manifest `b7bf174e`), adopted from the weekly refresh
  proposal as a fresh commit on main, so the status page's snapshot is
  current again. The October 19 snapshot stays readable as a closed producer
  identity: the node-detectors-v26 list row is closed to its exact literals
  as `node-v33-detectors-v26-active-lists-2026-10-19`, byte for byte what
  `3f78df9d` produced, and the new active list row is
  `node-v33-detectors-v26-active-lists-2026-11-16`. The no-list row, the
  methodology, the normalization, the detectors and the engine do not move,
  corpus cohorts do not key on the lists, and reports production wrote with
  the October 19 lists read as before. The adoption count found no
  committed report under the outgoing list identity (0 of 63 r2 reports;
  0 of 966 v1 reports, a floor, since v1 records no manifest).
- The Shields simulation uses the Brave default filter lists fetched
  2026-10-19 (31 lists, manifest `25bef053`), adopted from the weekly refresh
  proposal, so the status page's snapshot stays current past October 26. The
  October 18 snapshot stays readable as a closed producer identity: the
  node-detectors-v18 list row is closed to its exact literals as
  `node-v23-detectors-v18-active-lists-2026-10-18`, byte for byte what
  `a1ec8a55` produced, and the new active list row is
  `node-v23-detectors-v18-active-lists-2026-10-19`. The no-list row, the
  methodology, the normalization and the corpus cohorts do not move, and
  reports production wrote with the October 18 lists read as before.
- The Shields simulation uses the Brave default filter lists fetched
  2026-10-18 (31 lists, manifest `01437eff`), replacing the September 28
  snapshot the status page had marked stale. The September 28 snapshot stays
  readable as a closed producer identity: the node-detectors-v17 list row is
  closed to its exact literals as
  `node-v22-detectors-v17-active-lists-2026-09-28`, byte for byte what
  `3e885607` produced, and the new active list row is
  `node-v22-detectors-v17-active-lists-2026-10-18`. The no-list row, the
  methodology, the normalization and the corpus cohorts do not move, and
  reports production wrote with the September 28 lists read as before.
- The Shields simulation uses the Brave default filter lists fetched
  2026-09-28 (31 lists, manifest `2e8c9278`), adopted from the weekly refresh
  proposal. The September 21 snapshot stays readable as a closed producer
  identity: the node-detectors-v11 list row is closed to its exact literals as
  `node-v15-detectors-v11-active-lists-2026-09-21`, byte for byte what
  `d8a9560e` produced, and the new active list row is
  `node-v15-detectors-v11-active-lists-2026-09-28`. The no-list row, the
  methodology, the normalization and the corpus cohorts do not move, and the
  95 committed v1 reports measured under the September 21 lists read and pair
  as before.

### Measurement epoch node-detectors-v12

One epoch, declared before any deploy, covers the policy PDF path, three
detectors that now end partial beside the evidence they kept, and five v1
lines for claims r2 withholds.

#### Policy PDF path

- The privacy-policy reader fetches a direct PDF policy with undici 8.11.2
  (from 7.29.1, the 7.x security patch for GHSA-3wwx-pv8p-q78v that main took
  first, f0c45978) and reads it with pdf.js 6.3.289 (from 6.2.108), landed as
  one declared change. undici 8 offers HTTP/2 in ALPN by default, through the scan
  proxy's CONNECT tunnel too, so the policy fetch now sets `allowH2: false` and
  still asks the site for HTTP/1.1 alone, as it did under undici 7. The 8.x
  line also changes connection handling the fetch can meet: 8.11.1 fixes a
  hang on a 3xx response with a large body, and 8.11.2 stops reconnecting
  aborted requests. pdf.js 6.3 changes how it infers characters for some
  fonts that embed no font program and no ToUnicode map: a CID-keyed
  TrebuchetMS is now read by the Macintosh glyph order it follows, where 6.2
  read its right single quote as a middle dot and so lost the no-cookies claim
  in "We don't use cookies." The release also changes the inference for a
  CID-keyed Symbol font and three private-use math glyphs, which fixtures
  built for them did not reproduce. Every PDF the
  tests parse extracts byte-identical text under both versions except the
  TrebuchetMS fixture built to show the change, and so do all 261
  text-bearing PDFs among the 1,181 that ship with macOS and its applications
  on the maintainer's machine (12.8 million characters). The Docker smoke's
  reading-structure check now reads MarkInfo from the Map pdf.js 6.3 returns.

#### Detectors that kept evidence

Four scanner branches recorded a detector failed while the visit still
published what that detector found. The r2 builder refuses evidence from a
detector that reported no activity, so no r2 report could be built for such
a visit: a scan that publishes r2 failed with no report, and a v1 scan kept
its v1 report but lost its r2 shadow copy. Each now ends the detector
partial with the same loss it recorded before, and with the `scan-failed`
reason in the first three branches and `load-failed` in the fourth:

- consent-banner, when the banner search threw or read no frame after the
  consent interaction had begun: the consent facts already say the
  interaction was attempted, and the after-interaction reads run in that
  phase. The v1 consent line is unchanged and still names the failure; r2 no
  longer tells a search that threw from one that read no frame.
- cname-uncloaking, when a lookup failed beside another that resolved to a
  cloak: the cloak publishes with the failed lookups as the detector's loss.
  With no cloak kept the detector still fails. The failed lookup's v1 line is
  new in this epoch (below).
- fingerprint-heuristics, when no frame could be read but a worker realm
  was: the worker's evidence publishes. A realm read with no evidence in it
  now ends partial too, where its r2 report was already built. With no realm
  read the detector still fails.
- fingerprint-heuristics, when a consent-mode visit lost its subject (the
  click, or the page before its state was read, left the recorded site)
  after the read taken just before the click read a frame but was
  incomplete: a frame it could not read, bounded listener attribution, or a
  worker realm it could not read, a shared worker included. That read's
  record publishes on both wires in place of the unread state, as it already
  did beside a complete read, which already ended partial. With no frame
  read there, nothing publishes and the detector still fails.

#### v1 claims r2 withholds

For the same visit, the v1 report allowed claims the r2 report withholds.
Each cause below now leaves a v1 line where r2 records its loss, and v1
readers withhold what r2 withholds there. Other causes stay open, each named
in `lib/v1-r2-parity-property.test.ts` and listed in the 2026-09-29 update of
`docs/comprehensive-review-2026-09-22.md`. No committed v1 report carries any
of these lines, so no committed report reads differently. The consent-banner
item reads lines the scanner already wrote, so a stored v1 report outside
the committed corpus that carries one now withholds the consent-banner claim,
as intended.

- The end-of-visit storage read, the one v1 publishes, that failed or was cut
  at its bounds left v1 publishing the empty or cut list with no line, so the
  storage keys stood and were benchmarked. A new fixed warning now says the
  scanner could not read the page's storage in full, and v1 readers censor the
  storage family for it, as r2 does. The read taken after the verification
  reload, which v1 never publishes, does not add it, and neither does the one
  taken just before a consent click, which v1 publishes only when the page
  then left the recorded site before its state was kept, where the line for
  that departure already marks storage incomplete.
- A consent-banner detector that did not complete left the consent-banner
  claim, which the calm headline requires, standing on v1. In the consent
  modes the existing sentences for a banner search that ran out of time,
  failed, read no frame or not every frame, was interrupted by a page that
  moved, or clicked a control that never responded already say so, and v1
  readers now withhold the claim for each; the completed search that found no
  control does not. Observe mode's banner-visibility check had no line, so a
  new fixed warning says the scanner could not complete it. The existing line
  for a post-consent reload that left the recorded site now withholds the
  claim too, as r2's dropped consent-verification loss does.
- A privacy policy read after a link search that did not cover every link
  kept the privacy-policy claim standing on v1, although a link the search
  never reached may be the policy and r2 withholds the claim. A new fixed
  warning says the search did not cover every link, and v1 readers withhold
  the claim for it. A failed load, where the policy probe is withheld on
  purpose, adds neither the loss nor the line.
- A CNAME cloak found on a visit whose lookups stopped at their bound, with
  first-party subdomains left unresolved, kept the CNAME cloaking claim
  standing on v1, although one left unresolved may be a cloaked tracker and r2
  withholds the claim. A new fixed warning says the scanner looked up CNAME
  records for only some of those subdomains, and v1 readers withhold the
  claim for it. A failed lookup adds its own line instead (next item).
- A CNAME cloak found beside a lookup that failed kept the CNAME cloaking
  claim standing on v1, although the subdomain that lookup was for may be a
  cloaked tracker and r2 withholds the claim. A new fixed warning says the
  scanner could not complete one or more CNAME lookups, and v1 readers
  withhold the claim for it. The scanner adds it for every failed lookup, and
  for a probe that failed outright, with or without a cloak; beside
  candidates left past the bound a visit carries both lines.

#### Identities

- Recorded identities, old to new:
  - Detectors: `policy-text-cross-check@7` to `@8` (extracted text and the
    fetch can differ on some inputs), and `consent-control-and-state@2` to
    `@3`, `dns-cname-chain@4` to `@5` and `fingerprint-observer@5` to `@6`
    (the partial outcomes above; the observer script itself is unchanged).
    `DETECTOR_REGISTRY_VERSION` moves from `node-detectors-v11` to
    `node-detectors-v12`, and its digest from `80209bf7...e22a` to
    `30a670c8...da88`. Recomputing it from the current inputs with the four
    versions, the obligations identity below and the registry label restored
    reproduces `80209bf7...e22a`, so nothing else moved. `516f4eb2...eb25`,
    the policy move alone, was never deployed and has no closed epoch.
  - Obligations: `detector-obligations-v1` (`fb8bd077...22a3`) to
    `detector-obligations-v2` (`502d1490...0f2b`), which adds one row: a CNAME
    detector partial with `scan-failed`, owing the same dropped
    `cname-lookups` loss as the failed one. Readers hold node-detectors-v3 to
    v11 to the v1 registry, which still hashes to `fb8bd077...22a3`, and
    node-detectors-v12 to v2, so no closed epoch admits an outcome its
    producer never emitted. The consent banner's failed `scan-failed` row
    stays in v2 although the new producer no longer sets it, as other rows
    the producer never sets stay registered. The obligation target
    registries keep v11 as a closed epoch and enforce v12.
  - Node and PageGraph r2 normalization: public-string-policy-v4
    `63947670...7366` to `344fdfdf...1563` under the same `tldts@7.4.13`, a
    widening by the five admitted warnings above. Removing them from the
    current policy inputs reproduces `63947670...7366`, and a test holds that.
    The policy name and the `scanner-warning-patterns-v9` label stay: a
    widening is not a policy revision, and `isScannerWarning` is unchanged.
- Because the normalization moves, an r2 comparison that pairs a report
  from before this epoch with one from after it is ineligible in every
  family (an environment mismatch), where the policy move alone would have
  withheld detector findings only. The r2 corpus cohorts do not split, since
  their key does not include the normalization, and v1 pairs are unaffected.
- The methodology does not move, and neither does the v1 token (the base Node
  methodology and corpus cohort key). The corpus pools six metrics, each
  gated by the third-party services, third-party cookies or fingerprint APIs
  claim and by one population rule (a complete, pre-consent visit whose
  request evidence is neither censored nor capped). The storage line censors
  the storage family alone, and the consent-banner, policy-search and CNAME
  lines each withhold one claim, none of them pooled; none changes a run's v1
  outcome. The partial outcomes change r2 detector statuses only: a v1 scan
  published its v1 report beside the refused r2 build before and still
  does, and the r2 reports they let publish are measured the same way as any
  other. So no pooled metric changes meaning, and the 95 committed v1
  reports on the current line (`+fingerprint-surface-v2`) share a cohort
  with the reports that follow them. The corpus neutrality snapshot of all
  1028 managed comparison decisions reads `917f947e...0f64` with the code at
  `cb3ef421` and with this epoch's.
- Published reports keep their recorded identities. The deployed producer rows
  `node-v15-detectors-v11-active-lists-2026-09-28` and
  `node-v15-detectors-v11-active-no-adblock` are closed to their exact
  literals (the v15 methodology and normalization, node-detectors-v11 and a
  frozen copy of the September 28 lists under adblock-rust 0.13.3), byte for
  byte what `0cf2f128` produced, and `pagegraph-v4-convert-to-blob-active` to
  its `63947670` normalization and the 2026.08 catalog, byte for byte what
  `cb3ef421` produced. The outgoing Node and PageGraph normalizations stay
  readable as superseded identities, the Node one paired with the v15
  methodology that all three v15 rows ran. The new active rows are
  `node-v16-detectors-v12-active-lists-2026-09-28`,
  `node-v16-detectors-v12-active-no-adblock` and
  `pagegraph-v4-storage-snapshot-active`, which keeps the name of the
  epoch's first admission.

### Toolchain epoch 2026-10

- Toolchain epoch 2026-10 moves two inputs in one reviewed step and holds the
  rest: tldts 7.4.13 to 7.4.16, the registry's latest at the cut (published
  2026-09-27; 7.4.14, published 2026-09-21, and 7.4.15, published 2026-09-23,
  passed over), and wasm-bindgen 0.2.126 to 0.2.129 with the vendored adblock
  WASM rebuilt from the locked Cargo graph (`sbl_adblock_wasm_bg.wasm` `4034076e`
  to `7dda4b30`, the linked walrus 0.26.4 to 0.27.2, syn 3.0.6 added beside
  syn 2.0.118 as a proc-macro dependency). adblock-rust stays 0.13.3, and
  Playwright stays 1.63.0 with Chromium 153.0.8010.12 and the container base
  `mcr.microsoft.com/playwright:v1.63.0-noble` at index digest `eff16c30`:
  Chromium 154 waits for Playwright 1.64 to reach a stable release. The WASM
  reproducibility contract now proves the wasm-bindgen CLI from the binary's
  producers section, because 0.2.129 no longer embeds the crate's source path.
- Recorded identities, old to new: the Node and PageGraph r2 normalizations
  move from `tldts@7.4.13` to `tldts@7.4.16` under the same
  public-string-policy-v4 digest `344fdfdf...1563`. Nothing else a report
  records moves. The base Node methodology (the v1 token and corpus cohort
  key) and the r2 methodology keep their adblock-rust 0.13.3 and Playwright
  1.63.0 components, so the reviewed corpus line does not advance and no
  outgoing methodology joins the historical list; the disclosed engine
  version, the request-context identity and the September 28 list identity
  are unchanged; no detector, obligation or policy digest moves. The rebuilt
  WASM changes no recorded identity: no identity names wasm-bindgen or the
  WASM bytes, and the engine differential over the committed list snapshot
  (107,388 hosts, two sources, four resource types, GET and POST: 1,718,208
  tuples, plus 12 synthetic control tuples) found no changed block decision
  between the two builds.
- The tldts move is not a widening. tldts changes only its suffix trie: 11
  private rules added (`*.azure.databricksapps.com`, `*.compute.herokuapp.com`
  and 9 exact rules, among them `surge.sh`, `glideos.app` and three Databricks
  app suffixes) and 2 removed (`alpha-myqnapcloud.com`, `dev-myqnapcloud.com`).
  Every stored report is re-redacted with the new engine when it is read,
  whatever its era, so one holding a host whose redaction the new engine
  changes fails closed instead of being served: a non-allowlisted label below
  a removed rule (`myapp.alpha-myqnapcloud.com`), a direct child of
  `*.compute.herokuapp.com`, or a host equal to one of six added rules that is
  now a suffix itself (`surge.sh`). So does one whose stored registrable
  domain the new engine computes differently, in any of the three positions
  that store one: a scanned site at or below those six rules or under a
  removed rule, or at a direct child of `*.compute.herokuapp.com` (its stored
  `compute.herokuapp.com` stays fixed, but its origin host is now a suffix);
  and a Shields-list tracker, matched on a request or through a CNAME cloak,
  whose stored domain the new engine no longer derives from the stored host:
  at or below those six rules, anywhere under a removed rule, allowlisted or
  not, and anywhere under `*.compute.herokuapp.com` but its apex (a Surge,
  Glide or Heroku compute host is the likeliest live case). Measured over the
  committed corpus (1029 reports, their sidecars, the index and every other
  tracked text file: 30,766 host-like tokens and 5,389 URLs), both engines
  agree on every token and on every one of 3,970 stored registrable domains,
  no token sits in a changed rule's zone (the reports store a Shields-list
  tracker at 203 CNAME-cloak positions over 13 domains and at no request
  position), and `reports:remediate --check` reports every report and
  sidecar current under both engines. Of 117 synthetic probes around the
  changed rules (each changed rule as the apex and under eight label shapes),
  sanitized by the 7.4.13 engine and read back through the managed reader
  and the remediation planner under 7.4.16, 19 published host strings, 67
  stored subject keys, 78 request tracker domains and 78 cloak tracker
  domains stop being fixed points. For the live store, publishing this epoch
  is the owner's acceptance of that instead of remediating: shares expire
  after 7 days and the storage bucket deletes them at 8 (the
  `reports-retention-backstop-8d` rule, read back with wrangler for this
  epoch on 2026-09-30, enabled and unchanged), so only reports saved in the
  8 days before the deploy can be affected. The corpus neutrality snapshot of all
  1028 managed comparison decisions reads `917f947e...0f64` under both
  engines and with this epoch's identity bookkeeping applied.
- Published reports keep their recorded identities. The deployed producer
  rows `node-v16-detectors-v12-active-lists-2026-09-28` and
  `node-v16-detectors-v12-active-no-adblock` are closed to their exact
  literals (the v15 methodology, the `344fdfdf` normalization under tldts
  7.4.13, node-detectors-v12 and a frozen copy of the September 28 lists
  under adblock-rust 0.13.3), byte for byte what `f9d6c46e` produced, and
  `pagegraph-v4-storage-snapshot-active` to its `344fdfdf` normalization
  under tldts 7.4.13 and the 2026.08 catalog. The outgoing normalization
  identities stay accepted (not readable) as the recorded owner exception in
  `SUPERSEDED_R2_NORMALIZATIONS`, the Node one paired with the v15
  methodology both v16 rows ran. The new active rows are
  `node-v17-toolchain-2026-10-active-lists-2026-09-28`,
  `node-v17-toolchain-2026-10-active-no-adblock` and
  `pagegraph-v4-tldts7416-active`. Because the normalization moves, an r2
  comparison that pairs a report from before this epoch with one from after
  it is ineligible in every family; the r2 corpus cohorts do not split, and
  v1 pairs are unaffected.
- The exact-build staging A/B between `f9d6c46e` and `34d6847b` failed under
  its gate twice, each time on a detector-output capture-loss signature that
  differed between the builds: in round 1 one baseline Guardian run dropped
  the consent-banner probe, and in round 2 one candidate python.org run
  truncated the privacy-policy link search (a baseline Guardian run again
  dropped the consent-banner probe). No canary metric is counted from
  detector output, and the compared medians were within tolerance in both
  rounds (a diagnostic reimplementation of the gate's median step over the
  metric-feeding families, all 44 compared panel medians; not the gate). The
  owner published the epoch on 2026-09-30 under a recorded exception to the
  A/B gate, with the gate, its tolerances and the panel unchanged. Two
  commits followed on `main` before publication, neither staged nor
  scanned: `4dfd0ca1` patched the dev-only brace-expansion and fast-uri
  advisories that failed main CI's audit gate, and `5d908f89`, the
  published commit, upgraded the runtime image's OpenSSL past
  CVE-2026-84782, which failed main CI's image scan for every build on the
  pinned base. The full record, with all four canary receipts, is in
  [docs/toolchain-epoch-2026-10.md](docs/toolchain-epoch-2026-10.md).
- Security patches beside the epoch, as `f0c45978` took undici 7.29.1
  before the node-detectors-v12 epoch. `4dfd0ca1`: the brace-expansion
  override moves from 5.0.9 to 5.0.12 (GHSA-qhr7-859c-m2p7 and
  GHSA-6j4f-fj2g-mc7p, high; GHSA-q2hr-2g5m-vwhr, moderate) and fast-uri
  from 3.1.7 to 3.1.8 through ajv (GHSA-hrr3-gc8f-f4qj, moderate), all
  four published 2026-09-29 (UTC), after the baseline's main CI run, which
  main CI's whole-lockfile `npm audit` at `--audit-level=low` fails on;
  both are development-only in the lock, so the pruned runtime image
  contains neither. `5d908f89`: the runner stage upgrades exactly
  libssl3t64 and openssl from 3.0.13-0ubuntu3.15 to 3.0.13-0ubuntu3.16,
  past CVE-2026-84782 (HIGH, published 2026-09-29) in the pinned Playwright
  base, which main CI's Trivy image scan refuses on every build of that
  base; neither Node nor the bundled Chromium links the system OpenSSL, so
  the scanner's TLS stacks are unchanged, and the container package ledger,
  keyed by upstream version, does not move. The pin is dropped once a base
  digest ships the fix. No measurement identity moves in either commit.

### Toolchain canary gate

- The toolchain canary compares capture loss strictly only in the evidence
  families its metrics are counted from (requests, cookies, storage and
  fingerprinting): every run of a site in both builds must still record the
  same signatures there, and a shared loss still leaves out the metrics its
  family feeds. A loss in any other family, such as detector output or
  consent verification, now fails the comparison only when more than half of
  one build's runs of a site carry it and none of the other build's do;
  otherwise `compare` prints it as `NOTED` with both builds' run counts,
  recorded and not compared, including a loss every run of both builds
  carries. The 2026-10 epoch failed its A/B twice on detector-output
  signatures, each carried by 1 of 3 runs of one build and none of the
  other, while all 44 medians the gate would have compared stayed within
  tolerance. On 2026-10-02, before the next baseline capture, the owner
  chose to refine the gate along the lines of that epoch's recorded
  proposal; this rule goes beyond the proposal: it still fails a systematic
  difference, it covers every family that feeds no metric, not only
  detector output, and it notes a loss every run of both builds carries.
  Receipts and their version do not change. Under the refined gate the
  committed 2026-10 receipts pass with those signatures noted beside
  github's every-run keystroke-probe truncation; that does not change that
  epoch's record: it was published under a recorded exception, and the FAIL
  output it quotes reproduces only from a checkout that predates this
  change, such as `eecb7335`. The 2026-09 receipts pass under both rules
  with the same compared medians; the refined gate adds one `NOTED` line,
  for github's keystroke-probe truncation, and the noted count to the PASS
  line, so the output the 2026-09 record quotes also reproduces verbatim
  only from a checkout that predates this change. The rule is in
  [docs/toolchain-epoch.md](docs/toolchain-epoch.md).

### Toolchain epoch 2026-11

- Toolchain epoch 2026-11 moves Playwright 1.63.0 to 1.64.1, the registry's
  latest at the cut (published 2026-10-14), with its bundled Chromium
  153.0.8010.12 to 156.0.8078.4, to keep the scan browser within the 70 days
  in which Chromium applies its built-in HSTS preload list. adblock-rust
  0.13.3, tldts 7.4.16, wasm-bindgen 0.2.129, the vendored WASM and the
  October 19 Brave lists stay.
- Recorded identities, old to new: the base Node methodology, which is also
  the v1 methodology token and the corpus cohort key, moves only its
  Playwright component:
  `shields-request-context-v2-adblock-rust-0.13.3-request-method-v1-playwright-1.63.0+subject-validity-v4+detector-coverage-v2+fingerprint-surface-v2`
  to
  `shields-request-context-v2-adblock-rust-0.13.3-request-method-v1-playwright-1.64.1+subject-validity-v4+detector-coverage-v2+fingerprint-surface-v2`,
  and the r2 methodology carries the same move under its unchanged suffix.
  Every report also records the browser version (v1
  `conditions.chromiumVersion`, r2 `conditions.browser.version`), which moves
  from 153.0.8010.12 to 156.0.8078.4, and with it the condition, measurement
  environment and execution fingerprints that hash it. `http://` references
  to hosts on the HSTS preload list record differently too: once the epoch is
  deployed the scan browser applies the list (until about 2026-12-08 23:57
  UTC, estimated from its build date), where 153.0.8010.12 had stopped on
  2026-11-03. On local fixtures that moved request rows and statuses; for a
  reference that answers 200, the summary counts and the r2 redaction
  counters; for an `http://` policy link that answers 200, the policy URL and
  its warning; and for a typed `http://` address, the final URL, the subject
  origin, the pairing keys, `totalRequests`, `domains[]`, and the policy URL
  and its warning. No normalization (the 3a2328d7
  policy digest under tldts 7.4.16), detector or registry
  (node-detectors-v23), obligation, catalog, list identity or engine version
  moves, and every existing producer row is byte for byte unchanged. Published
  reports keep their recorded identities:
  the two outgoing Node producer rows are closed to their exact literals,
  and the outgoing methodology joins the reviewed historical list, so the
  263 committed reports that carry it stay fixed points of the v1
  sanitizer. The reviewed corpus line advances to the new methodology; the
  line it retires keeps its replayed handoff, so its committed cohorts take
  part only through it.
- Main CI's Chromium smoke job now annotates, and never fails, when fewer
  than 21 days remain before the bundled Chromium's estimated HSTS preload
  cutoff (`scripts/chromium-hsts-preload-cutoff.mjs`). Each cutoff is
  estimated as the Chromium version tag's commit time plus 70 days, from a
  committed table of those times (`scripts/chromium-build-times.json`); one
  lapse has confirmed that rule so far. A unit test fails when the installed
  Playwright bundles a Chromium the table does not hold, and checks no date.
- Once this epoch is deployed, the scan browser applies Chromium's HSTS
  preload list again: Chromium 156.0.8078.4 applies it until about
  2026-12-08 23:57 UTC, estimated from its build date. Chromium
  153.0.8010.12 stopped applying it on 2026-11-03, between two test runs, at
  about 20:20 UTC by the same estimate. The environment test now expects
  the list applied and fails by name when the browser stops applying it,
  and [docs/limitations.md](docs/limitations.md) names the epoch, the
  estimated cutoff and both lapse windows.
- The container base moves from `mcr.microsoft.com/playwright:v1.63.0-noble`
  at index digest `eff16c30` to the 2026-10-23 build of `v1.64.1-noble` at
  index digest `47b510dd`, whose Node 24.20.0 and npm 11.19.0 become Node
  24.22.1 and npm 11.19.1 and whose bundled Chrome for Testing is
  156.0.8078.4. The tag now resolves to a later rebuild (`2f05f8a7`, Node
  26.13.0, Chrome for Testing 156.0.8078.80), which this epoch does not
  adopt. The base stage now fails the image build unless the base's
  headless shell is the Chrome for Testing build playwright-core names.
- Security patches beside the epoch, as the 2026-10 epoch took them.
  `10a17293`: the runner stage upgrades exactly apt and libapt-pkg6.0t64
  from 2.8.3 to 2.8.4ubuntu0.1, past CVE-2026-109518 (HIGH, remote code
  execution via hard link reuse during package download retries), which the
  old and the new base both ship and which main CI's Trivy image scan
  refuses; `b4423b6d` moves those two rows of the container package ledger,
  which is keyed by upstream version. `10a17293` also drops the OpenSSL pin
  `5d908f89` added, since the new base already ships libssl3t64 and openssl
  3.0.13-0ubuntu3.16, the drop condition the 2026-10 entry named. The end of
  that upgrade step now fails the image build unless libssl3t64, openssl,
  libbrotli1, apt and libapt-pkg6.0t64 are each installed exactly once and
  at or past their fixes (`f1047730` folded that check into the step, since
  a step of its own added a second empty layer the container package
  inventory refuses). libbrotli1 is among them because `93cb6f72` upgraded
  it to 1.1.0-2ubuntu0.1, past CVE-2026-111497 (HIGH), on 2026-10-29 (UTC)
  without an entry here. `1aaab4ab`: the schema generator's file matching
  moves to glob 14.0.3 and minimatch 11.0.3 (from 13.0.6 and 10.2.5) through
  two `package.json` overrides, past GHSA-3g3m-2fjr-6pw4 and
  GHSA-g3hv-75wg-m249 (moderate, published 2026-10-30, after main's last
  green run at 069e8487), which main CI's whole-lockfile `npm audit` at
  `--audit-level=low` fails on. Both are development-only, reached through
  ts-json-schema-generator 2.9.0, so the pruned runtime image contains
  neither, and the generated schemas are byte for byte unchanged. No
  measurement identity moves in any of these commits.
- The epoch's record is
  [docs/toolchain-epoch-2026-11.md](docs/toolchain-epoch-2026-11.md), with
  the four staging receipts beside it. Both matched staging rounds of
  2026-11-08 are recorded FAIL on medians of the guardian case, in opposite
  directions. The comparison rule added on 2026-11-10 prints inconclusive
  for both, which is not a pass and does not judge them again. On
  2026-11-10 the owner decided to release the epoch to production under a
  recorded exception to the A/B gate. The record says what that exception
  does not establish: the commit released is later than the staged
  candidate, neither it nor its image was staged, and one later commit
  outside the epoch changes how 47 saved comparisons are read.
  The epoch was released on 2026-11-10 at `265329b9`: production was
  advanced by main CI at 10:21 UTC, and the record's Publication section
  holds the CI run, the deploys, the live readback and the Production
  Health runs.

### Measurement epoch node-detectors-v24

- The node-detectors-v24 measurement epoch moves the fingerprint observer to
  `fingerprint-observer@13` for the shared-worker fix above, so no report
  presents the new rule under the old identity. It moves no toolchain input:
  Playwright 1.64.1 with its Chromium 156.0.8078.4, adblock-rust 0.13.3,
  tldts 7.4.16 and the October 19 Brave lists stay.
- Recorded identities, old to new: the detector registry `node-detectors-v23`
  (`643765c7f4cc7d017f023161d671d886b521e9ed5ad37c9fc761fd33882b093d`) to
  `node-detectors-v24`
  (`24ac48817c142a88a9498c1de5b6104381c888c5d3a2b78f369672a03fe9ef1c`),
  recomputed from the kernel, and in it `fingerprint-heuristics` from
  `fingerprint-observer@12` to `fingerprint-observer@13`. An r2 report's
  execution and measurement-environment fingerprints hash both, so they move
  with them. No other detector moves, and no methodology, normalization
  (public-string-policy-v4 `3a2328d7...a1a1` under tldts 7.4.16), obligation
  (`detector-obligations-v3`), public string, catalog, list identity or
  engine version. The two live Node producer rows,
  `node-v29-toolchain-2026-11-active-lists-2026-10-19` and
  `node-v29-toolchain-2026-11-active-no-adblock`, close to frozen literals
  that hash as they ran. Dumped as canonical JSON before and after, all 93
  Node and 22 PageGraph rows of the commit before are byte for byte
  unchanged, ids and order included, and two v30 rows open. A temporal
  comparison across the epoch refuses detector findings.
- What can differ on the production browser, Chromium 156. A shared worker
  whose main script names itself with a `sourceURL` comment, reached only
  after it began to run: its parse comes under the name it gave itself, so
  @12 did not take it for the main script's, left the worker waiting for a
  pause with the debugger on, and counted it unread only after the readout
  had waited 500 ms (40 of 40 visits). @13 counts it late at once (40 of 40
  visits, the readout answering in 0 to 113 ms). Its realm is unread either
  way and the report counts it the same, so no published count moves
  there. One that also goes away within 10 ms is not reported as ended at
  once under either rule, since a parse is heard under whatever name the
  script has: 1 of 240 visits under @12 and 0 of 240 under @13 read so, the
  one a worker gone before anything of it was heard. Every shared worker
  that waits at its start also receives one more debugger command ahead of
  its release, and that command's removal behind the release, once it
  answers, if the worker is still waiting for its first pause. A worker
  already running when it attaches is sent nothing, as before.
- What does not differ there. With the scanner's own attacher and readout,
  over 24 cells of 20 visits (five kinds of worker and a self-named one, in
  the production order and with the breakpoint 1, 2, 4, 30 and 250 ms behind
  the release), @12 and @13 gave the same tally in 19 cells. The others are
  the two self-named cells above and three cells of a worker that lives
  3 ms, where the outcome is a race the worker's end can win and the tallies
  vary from run to run under either rule. In the production order both held
  every worker that can be held in the table's 80 visits each. Over 550 more
  visits each of one kind of worker, the hold was lost in 1 under @12 and in
  3 under @13, a difference this sample cannot tell from chance (two-sided
  Fisher exact p = 0.62); it could have shown a rise to about 2 in 100.
- Chromium 158, the next toolchain epoch's browser, is why the rule moved.
  Measured the same way, with the breakpoint 30 ms behind the release, @12
  left every kind of worker waiting, unread only after 500 ms (100 of 100
  visits), and @13 counted each late at once (100 of 100). A worker that
  lives 3 ms, reached 2 or 4 ms late, was reported as one that ended before
  the observer could reach it in 191 of 400 visits by @12 and in 25 of 400
  by @13 (alternating blocks: 30 and 8 of 200 at 2 ms, 161 and 17 of 200 at
  4 ms). @13 helps a worker that answers the question, not one that ends
  first, and how many end first moves with the machine: at 4 ms, other
  runs under @13 on the same machine gave 0 of 20, 14 of 40, 19 of 60 and 26
  of 60. In the production order both held every worker that can be held in
  the table's 80 visits each, and over 550 more visits each both lost the
  hold in 2.
- What the two further rules cost and change. Acting in arrival order was
  measured against the same thread without it, on both browsers, in the
  production order, 550 visits each in alternating blocks. A held worker's
  wait before its first statement had a median of 11.6 ms without it and
  11.5 ms with it on Chromium 156, and 11.4 and 11.5 ms on Chromium 158; the
  interval on each difference lies within 0.1 ms either way, the clock's own
  step. With the first measurement's fixture the hold was lost in 0 and 0 of
  550 visits on Chromium 156 and in 2 and 0 on Chromium 158, which could
  have shown a rise to about 1 in 100. An answer and an event behind it in
  one read were not seen to cost a worker its term in ordinary runs (0 of
  180 in an independent review); the rule is held by scripted reads. A
  refused or unanswered breakpoint was not seen with either browser for a
  worker that stayed (a worker that ends refuses whatever was still on its
  way), and is scripted too.
- Measured natively on one machine (macOS arm64) on loopback fixtures, and
  in one emulated linux/amd64 run per browser and rule, which is not native.
  Emulated, both rules held all 24 production-order visits on each browser.
  With the breakpoint 200 ms behind the release, a worker was unread only
  after 500 ms under @12 in 8 of 24 visits on Chromium 156 (the self-named
  one) and in 24 of 24 on Chromium 158, and was late at once under @13 in 24
  of 24 on each. The two further rules were measured natively only. Not
  measured: native linux/amd64, which the hosted checks run on.

### Toolchain epoch 2026-12

- Toolchain epoch 2026-12 moves three inputs in one reviewed step.
  Playwright moves from 1.64.1 to 1.65.0, the registry's latest at the cut
  (published 2026-11-05), with its bundled Chromium 156.0.8078.4 to
  158.0.8127.18, to keep the scan browser within the 70 days in which
  Chromium applies its built-in HSTS preload list. adblock-rust moves from
  0.13.3 to 0.13.5 (published 2026-10-28; 0.13.4, published the same day,
  passed over). wasm-bindgen moves from 0.2.129 to 0.2.130, with the vendored
  adblock WASM rebuilt from the locked Cargo graph (`sbl_adblock_wasm_bg.wasm`
  `7dda4b30` to `e24f4484`, the linked walrus 0.27.2 to 0.27.3; the graph
  drops url, form_urlencoded, precomputed-hash and once_cell, 70 packages to
  66). tldts 7.4.16 and the October 19 Brave lists stay. This entry covers the
  pins, the rebuilt WASM, the recorded identities and the HSTS expectations.
  When this entry was written, on 2026-11-10, the epoch had not been staged
  and its staging A/B had not run; the last entry of this section says what
  the A/B then recorded.
- Recorded identities, old to new: the base Node methodology, which is also
  the v1 methodology token and the corpus cohort key, moves its ad-block
  engine and Playwright components:
  `shields-request-context-v2-adblock-rust-0.13.3-request-method-v1-playwright-1.64.1+subject-validity-v4+detector-coverage-v2+fingerprint-surface-v2`
  to
  `shields-request-context-v2-adblock-rust-0.13.5-request-method-v1-playwright-1.65.0+subject-validity-v4+detector-coverage-v2+fingerprint-surface-v2`,
  and the r2 methodology carries the same move under its unchanged suffix. A
  report measured with the lists also records the engine in its ad-block
  identity, which moves from `adblock-rust-0.13.3` to `adblock-rust-0.13.5`
  under the unchanged October 19 list manifest. Every report also records the
  browser version (v1 `conditions.chromiumVersion`, r2
  `conditions.browser.version`), which moves from 156.0.8078.4 to
  158.0.8127.18, and with it the condition, measurement environment and
  execution fingerprints that hash it. No normalization (the 3a2328d7 policy
  digest under tldts 7.4.16), detector or registry (node-detectors-v24, the
  epoch above, which this one sits on), obligation, catalog or list snapshot
  moves, no identity names wasm-bindgen or the WASM bytes, and every existing
  producer row is byte for byte unchanged. The two outgoing Node producer
  rows (`node-v30-detectors-v24-active-lists-2026-10-19` and
  `node-v30-detectors-v24-active-no-adblock`) are closed to their exact
  literals, and `node-v31-toolchain-2026-12-active-lists-2026-10-19` and
  `node-v31-toolchain-2026-12-active-no-adblock` are declared. The outgoing
  methodology joins the v1 sanitizer's reviewed historical list, so a report
  recorded under it stays a fixed point of the sanitizer. The reviewed corpus
  line advances to the new methodology. No committed report carried the
  outgoing methodology when this was recorded, on 2026-11-10, so the line it
  retires held no cohort then.
- The new engine blocks requests the outgoing one let pass, in two shapes.
  adblock-rust 0.13.5 no longer treats `%` as part of a token, so a filter
  whose pattern starts with a percent escape is now tried on a URL that holds
  the escape after a letter or inside an escaped URL in a query; and a
  hostname anchor found inside a longer request hostname now checks the
  label boundary after the match at the right offset, so a rule with no
  closing separator also matches a hostname that holds its host between two
  label boundaries. The outgoing and the rebuilt WASM were loaded side by
  side with the committed October 19 list snapshot and asked 2,867,386
  questions. None of 1,868,064 changed for the 116,754 rule hosts as the
  document root (two sources, four request types, GET and POST). None of the
  10,750 distinct tuples from the requests the 1029 committed reports record
  changed either, but that replay cannot reach the percent-escape shape: the
  recorded URLs are redaction templates (path segments generalized to
  `{seg}`, query names and values redacted), so it exercises host-level
  matching only. 102 of 521,556 tuples synthesized from the rule patterns
  changed,
  over 99 URLs that each hold a percent escape (the snapshot's rules for
  mail-open pixels behind an image proxy), and 57 of 467,016 tuples that
  place a rule host inside a longer hostname, over 15 hosts. Every one is
  blocked by the new engine only, and 16 synthetic controls did not move.
  That is an old-versus-new differential, not a replay of recorded
  decisions. The methodology names the engine, so reports of the two engines
  fall in different corpus cohorts, and an r2 comparison across the move is
  ineligible in every family.
- The vendored WASM was built with rustc 1.96.1, wasm-pack 0.14.0, the
  wasm-bindgen CLI 0.2.130 and the cached wasm-opt 117. Two clean builds
  agreed before anything was copied, and a third, from a clean target after
  the commit, compared equal to all four committed files. The integrity
  contract binds the new Cargo lock and outputs; its blockers and its
  blocked status are unchanged. It now also declares the walrus the binary
  records in its producers section, which the unlocked install of the CLI
  resolves on the day, and verification refuses a binary that records
  another.
- The scan browser's HSTS preload list. Chromium 158.0.8127.18's version tag
  was committed on 2026-11-04 at 01:08:26 UTC, so by the estimate the
  2026-11 epoch introduced (the tag's commit time plus 70 days, which one
  lapse has confirmed so far) it applies the list until about 2027-01-13
  01:08 UTC, where 156.0.8078.4 applies it until about 2026-12-08 23:57 UTC.
  The committed table of build times holds the new build. The environment
  test, which expects the list applied, passed on Chromium 158.0.8127.18 on
  2026-11-10 on macOS, in a native linux/arm64 build of the image, whose own
  check runs it, and in an emulated linux/amd64 build of the image before
  that build failed on another test (the last entry of this section). It
  records the new estimate.
  [docs/limitations.md](docs/limitations.md) names this epoch and its
  estimated cutoff, and says that the scan browser does not apply the
  list from about 2026-12-08 23:57 UTC until this epoch is deployed, if it
  is deployed after that time. If it replaces the 2026-11 epoch's browser
  before then, the preload state does not change with this move.
- The container base moves from the 2026-10-23 build of
  `mcr.microsoft.com/playwright:v1.64.1-noble` at index digest `47b510dd`
  to `v1.65.0-noble` at index digest `6e3fb709`, built on 2026-11-05, whose
  bundled Chrome for Testing is 158.0.8127.18, the build playwright-core
  1.65.0 names. Its Node is 26.13.0 with npm 11.20.0, where the outgoing base
  ran Node 24.22.1 with npm 11.19.1: a new Node major for the container.
  Playwright's own Dockerfile at the v1.65.0 tag names Node 26. The host and
  Actions toolchain stays Node 24.14.1 with npm 11.11.0, so the scanner in
  the image runs two majors ahead of the runtime the main test jobs use, and
  the image's own check is what runs the suite on it. No scan report records
  the Node version. The runner stage still upgrades apt and libapt-pkg6.0t64
  to 2.8.4ubuntu0.1, past CVE-2026-109518, which this base ships unfixed. It
  no longer pins libbrotli1, because the base ships 1.1.0-2ubuntu0.1, past
  CVE-2026-111497, and the end of the step still fails the build on an older
  one. The container package ledger moves two rows with the base: nodejs
  24.22.1 to 26.13.0 and ca-certificates 20260816ubuntu0.24.04.1 to
  20260816ubuntu0.24.04.2.
- The runner stage's package step now runs first in its stage. The step
  removes and upgrades what the base ships and reads nothing the build
  produced, yet it followed the build commit's `ARG` and `ENV` and the
  copied application files, so its layer was rebuilt, and its packages
  downloaded again, for every commit. As the stage's first step its layer
  depends on the base and on its own text alone: with a local builder, two
  builds that differ only in the build commit reuse it, where each rebuilt it
  before. Hosted CI does not reuse it, because its build cache holds the deps
  stage's layers only, so every image build there still runs the step. The
  step's own lines do not change, and it keeps the download protections the
  entry under Fixed describes: apt's retries off, https sources with a check
  that none is plain http, and an index update that fails when an index
  does. The packages the image ships do not change: a runner stage built
  natively for linux/arm64 lists the same 509 packages at the same versions
  as before.
- The image's two package steps read Ubuntu's archive at one fixed time. The
  deps stage's `unzip` install and the runner stage's upgrade step take
  Ubuntu's packages from Ubuntu's snapshot service, as the archive stood at
  2026-11-10 00:00:00 UTC (`snapshot.ubuntu.com/ubuntu/20261110T000000Z/`),
  the security pocket included, and no longer from the live mirrors. A pocket
  of the live archive lists only the newest version of each package, so the
  upgrade step's exact pins fail every build from the day a newer version is
  published, a rebuild of a released tag among them. The pins and the step's
  version check stay, as a check on what the snapshot holds, and each step
  fails the build unless the security pocket's index came from the snapshot
  service and no index came from another ubuntu.com host. What the image
  ships does not change, and no scan report records anything this touches. A
  runner stage built natively for linux/arm64 with the snapshot lists the
  same 509 packages at the same versions as the image built from the live
  mirrors thirteen hours after the snapshot's time, and one built for
  linux/amd64 under emulation gives the package set the ledger already holds
  (513 packages, `cde067a5`). The runtime image's Ubuntu sources file now
  names the snapshot. Not covered: the NodeSource index, which `apt-get update`
  still fetches live although nothing is installed from it. Not verified: a
  full image build with these steps, and how long Ubuntu keeps a snapshot.
  On its first use this snapshot time answered a share of requests with 500,
  502, 503 or not at all for about six minutes, and answered every request
  made after that, at speeds that differed twentyfold (the same 36 MB of
  indexes in 7 s and in 145 s on one day). With apt's retries off, one bad
  answer fails a build, and hosted CI runs the runner stage's step in every
  image build.
- One test failed where the image was built under emulation, and
  node-detectors-v24 has since changed the rule it tested. Both image builds
  were made locally on 2026-11-10, from this epoch as it stood before
  node-detectors-v24, with `fingerprint-observer@12`. Natively for
  linux/arm64 the image passed its own check (7090 tests, none failed). Built
  for linux/amd64 under emulation, the check failed on one test and no image
  was produced: in `lib/worker-fingerprint-realm.test.ts`, "real Chromium: a
  shared worker the attacher reaches only after it started is late, gets
  nothing installed and is unread". The failure followed the browser, not
  Node: alone under the same emulation the test then failed 6 of 8 runs on
  Node 26.13.0 and 6 of 8 on Node 24.22.1 with Chrome for Testing
  158.0.8127.18, and passed 8 of 8 with the outgoing 156.0.8078.4. Three
  hours later it passed 8 of 8 with 158 too. A trace of the shared-worker
  attacher's steps under the same emulation (the test's visit, 20 times at
  each of four attacher delays, on both browsers) showed the difference. When
  the attacher turns the debugger on while a worker's main script is still
  running, 156 reports that script's parse before it answers
  `Debugger.enable`, and 158 reports it after its answers to
  `Debugger.enable` and the breakpoint. @12 read a parse ahead of the
  breakpoint's answer as its sign that the worker started unobserved, so on
  158 it left such a worker unclassified: 20 of 20 visits at the one delay
  that fell inside the script's run, where on 156 it classified 20 of 20
  late. At the delays before and after the script's run the two browsers
  agreed. The test's 300 ms delay falls after the script on a quiet machine
  and inside it on a slow or loaded one. node-detectors-v24 (the section
  above) answers that finding: `fingerprint-observer@13` asks the worker
  which scripts it has compiled and does not read that order, and that
  section gives what was measured of it on both browsers. This epoch sits on
  it. The image has not been built again since, for either architecture, so
  no image's check has run the new rule on Chromium 158. With Chromium 158
  the test has not been run on native linux/amd64, which is CI's and
  production's architecture, so this entry does not say what happens there.
- The epoch's record is
  [docs/toolchain-epoch-2026-12.md](docs/toolchain-epoch-2026-12.md), with
  the four staging receipts beside it. Both matched staging rounds of
  2026-11-12, the first comparison on panel version 2, are recorded FAIL on
  capture loss, each on a different site and signature: round 1 on a truncated
  privacy-policy link search that all three baseline runs of python.org
  carry and no candidate run does, round 2 on a dropped fingerprint observer
  that one guardian run of each build carries. Each comparison was refused
  before any median was judged, so the A/B compared no median. On 2026-11-12
  the owner decided to release the epoch under a recorded exception, as in
  2026-11. The record says what that exception does not establish: that the
  two browsers measure alike, anything about a commit after the staged
  candidate, and anything about the image main CI builds. It also states
  the deviations of the staging session (a stale application list accepted
  by an override in round 1, whose two captures are three hours apart, no
  bisect, a manual teardown) and what was built and run after the entries
  above were written.

### Toolchain epoch 2027-01

- Toolchain epoch 2027-01 moves Playwright from 1.65.0 to 1.65.1 (published
  2026-11-13), with its bundled Chromium 158.0.8127.18 to 159.0.8154.6, to
  keep the scan browser within the 70 days in which Chromium applies its
  built-in HSTS preload list (now until about 2027-01-20 21:11 UTC). It also
  moves tldts and tldts-core from 7.4.16 to 7.5.4 (published 2026-11-15) and
  the container base from v1.65.0-noble to v1.65.1-noble (index
  `1507cbfc`), whose Node is 26.13.1 where it was 26.13.0; npm stays 11.20.0.
  The image's two package steps read Ubuntu's snapshot of 2026-11-16. The
  base already ships the fixed apt the runner stage pins, so that upgrade now
  changes nothing; the pin and its check stay. adblock-rust 0.13.5 and the
  November 16 Brave lists stay.
- Recorded identities, old to new: the base Node methodology, which is also
  the v1 methodology token and the corpus cohort key, moves its Playwright
  component from `playwright-1.65.0` to `playwright-1.65.1`, and the r2
  methodology carries the same move. Both r2 normalizations, Node and
  PageGraph, move from `tldts@7.4.16` to `tldts@7.5.4` under the unchanged
  public-string-policy-v4 digest `3a2328d7`. The two v34 producer rows close
  to frozen literals and two v35 rows open, with one PageGraph row frozen and
  one opened; every earlier row is byte for byte unchanged. tldts 7.5.4
  removes admitted strings (hosts at its new exact rules and wildcards, under
  the TLDs it drops and under its removed private rules), so the outgoing
  normalizations are superseded as a recorded owner exception: a stored
  report holding such a host, or a stored domain in such a zone, fails
  closed on read, and no committed report holds one. The rule that bounds
  the live store was not read back for this epoch.
- The epoch's record is
  [docs/toolchain-epoch-2027-01.md](docs/toolchain-epoch-2027-01.md), with
  the four staging receipts beside it. The A/B did not pass. Round 1 of
  2026-11-17 is recorded INCONCLUSIVE: no compared median failed, and three
  guardian metrics (known-tracker requests, third-party domains and
  Shields-blocked requests) varied within the candidate build by more than
  their tolerance, from one high run. Round 2 is recorded FAIL on capture
  loss: guardian's consent-banner probe was dropped on 0 of 3 baseline runs
  and 2 of 3 candidate runs; across both rounds the same failure is on 2 of
  6 runs of the production browser and 3 of 6 of the new one. On 2026-11-18
  the owner decided to release the epoch under a recorded exception. The
  record says what that exception does not establish: that the two browsers
  measure alike, anything about a commit after the staged candidate, and
  anything about the image main CI builds.

## [0.6.0] - 2026-09-06

Declared on 2026-09-06 (the date above) and tagged `v0.6.0` on 2026-09-24 at
`ee525b5f` by Cut Release Tag run 36047081291, with its receipt archived at
[docs/release-receipts/0.6.0/release-receipt.json](docs/release-receipts/0.6.0/release-receipt.json);
see [release status](RELEASE.md#current-release-state).

This milestone brings findings and their evidence closer together, makes
incomplete observations harder to misread, and carries tested artifacts from
main CI into deployment. It preserves the report schemas and published
measurements. It does not declare 1.0 readiness, a stable public API, or measured
detector error rates.

### Highlights

- An evidence-first report interface with shared findings across server-rendered
  and interactive views, clearer comparisons, print/export actions, and site
  history. Directory search accepts URLs consistently and fits narrow screens.
- Consistent uncertainty and coverage disclosures across reports, summaries,
  comparisons, and exports, including historical pixel evidence and failed visits.
- Parallel CI builds and reuse of tested, attested container and Pages artifacts
  during production deployment. Routine maintainer changes go directly to main;
  exact-source checks, promotion authority, and live verification still apply.
- A bounded investigative-v1 qualification contract and independent capture
  workflow. Qualification remains evidence-gated; formal calibration is separate.
- A clearer repository front page, a real report screenshot, and explicit
  separation between a prepared product milestone and a completed release tag.

### Added

- The published coverage boundary now names two request-log surfaces this
  scanner does not instrument: what a site declares in its response headers,
  and which redirect led to which, in which frame. Both entries state what a
  report does carry, because the near misses are what a reader would otherwise
  mistake for the missing fact: cookie records expose flags a `Set-Cookie`
  header set, the bounded privacy-policy fetch reads `Content-Length` and
  `Location` without retaining either, and a redirect hop is published as its
  own request row with no frame identifier and no link to the hop it led to.
  Neither entry names absent identifiers, because `lib/scanner.ts` and
  `lib/scan-runtime.ts` are themselves boundary sources and a pinned token
  would fix an identifier this project's own code may legitimately use later,
  so both rest on review and the catalog page marks them as such. The heading
  for not-instrumented entries no longer says every one of them is held by a
  test, which was already untrue of four shipped entries. No detector, report
  field, or capture path changed, and no admitted public string or
  normalization identity moved.

### Changed

- A GPC-enabled visit now runs every Web Worker the site asks for and delivers
  the signal inside each dedicated worker's own realm, verified by a readback
  from that realm before the worker's first statement (a DevTools session
  scoped to the measured page pauses each worker, installs
  `navigator.globalPrivacyControl`, and reads it back in the same evaluation).
  Previously the GPC arm rewrote network worker sources at the route boundary
  and refused `blob:`/`data:` workers with a page-visible `NotSupportedError`,
  a one-arm intervention a GPC comparison had to read around; a worker spawned
  inside another worker ran with no signal and no disclosure at all. Workers
  the scanner cannot attest from inside their realm (SharedWorker, or any
  worker when the verification channel is unavailable) still run untouched and
  are disclosed through the existing capture-loss warning. This changes what
  the GPC arm does at runtime, so the Node r2 methodology gains the
  `gpc-worker-application-v2` component and the outgoing `node-detectors-v6`
  methodology is closed as an exact historical producer row pair for its
  deployed window; no committed report is affected, and no admitted public
  string or normalization identity moved.

### Fixed

- Incomplete-visit copy no longer exposes internal `capture-loss:*` reason
  codes or silently discards the recorded loss count. Historical reports whose
  warning proves the 64 MiB aggregate response-byte ceiling now say how many
  response streams or proxy tunnels were truncated or refused, without
  relabelling that number as missing requests.
- New Node r2 reports record the byte ceiling as `response-bytes`, distinct
  from the 1,000-request routing/recording ceiling; that semantic change
  advances the Node `resource-budget` methodology epoch while preserving the
  exact historical producer tuple used by the committed corpus.
- The weekly Brave Shields list refresh can complete again. It regenerated
  `THIRD_PARTY_INVENTORY.json` for the new list bytes but never synced
  `THIRD_PARTY_REVIEWS.json`, whose rows are keyed by `url@sha256`, so every
  refresh failed the unit suite on `missing ledger row` before reaching the
  proposal step and no refresh ever reached a human. New rows are created
  unreviewed, so the review gate is unchanged.
- A Brave refresh whose rules moved upstream is no longer reported as a broken
  refresh. `NODE_R2_CURRENT_ADBLOCK_IDENTITY` is a source literal no workflow
  may edit, so once the fetch overwrites the snapshot the producer-contract
  assertions have a predetermined answer: the run went red with `unknown Node
  producer tuple` and `redaction-not-idempotent`, which reads as a redaction
  bug that does not exist. `npm run lists:adoption` now names that condition
  directly, prints the exact literal to adopt, and counts the committed reports
  measured under the outgoing identity so a maintainer knows whether it must
  also be frozen. A new guard test fails first, and says so, when the pin goes
  stale. The pinned constant's own docblock still claimed the fetch timestamp
  was why the job could not self-green, which #146 had already fixed.
- The canonical featured-refresh issue says which kind of red a run is. It
  published a bare rate (`61/81 (75%)`), and a rate cannot distinguish a broken
  scanner from sites declining an undisguised automated browser, which need
  opposite responses. The failure taxonomy added in #149 existed only in the
  job log, because the alerting job receives a sanitized projection and never
  sees per-target diagnostics; the counts now travel through that projection.
  Counts only: no target names, messages, or URLs reach the public issue, and a
  taxonomy that contradicts the counts beside it is dropped rather than
  rendered. The classification itself now reads the producer's structured
  reason for the four values that name the site declining, rather than the
  English diagnostic; the fifth is its catch-all and covers three outcomes that
  are the scanner's, so it keeps going through the sentence, which separates
  them.

### Landed after the declaration

These changes landed on `main` between the 2026-09-06 declaration and the
2026-09-24 tag, so `v0.6.0` contains them. The full review behind most of these
entries is in [docs/comprehensive-review-2026-09-22.md](docs/comprehensive-review-2026-09-22.md).

#### Security

- next moves to 16.3.6 and the sharp override to 0.35.4, past
  GHSA-2xp9-vwfh-vxw4 (critical, Image Optimization API) and
  GHSA-rgj7-g3m4-5g8c (high, bundled libheif), which had made npm audit and
  both Trivy scans fail.

#### Changed

- Toolchain epoch 2026-09 (#9) moves the measurement toolchain in one
  reviewed step: Playwright 1.62.1 to 1.63.0 (bundled Chromium 151.0.7922.34
  to 153.0.8010.12), with the container base
  `mcr.microsoft.com/playwright:v1.63.0-noble` at index digest `eff16c30`
  (was v1.62.1-noble at `dcc5531e`), whose Node 24.18.1 and npm 11.16.0
  become Node 24.20.0 and npm 11.19.0; adblock-rust 0.13.2 to 0.13.3, with
  the vendored WASM rebuilt from the locked Cargo graph (`aa0df933` to
  `4034076e`); and tldts 7.4.10 to 7.4.13. The inputs are frozen as of the
  tldts 7.4.13 cut: tldts 7.4.14 (published 2026-09-21) and 7.4.15
  (2026-09-23) are excluded and wait for a later epoch. New Node reports
  record the
  `shields-request-context-v2-adblock-rust-0.13.3-request-method-v1-playwright-1.63.0+subject-validity-v3+detector-coverage-v2`
  base methodology and the `tldts@7.4.13` normalization, and the reviewed
  corpus line advances to that methodology. Detector versions do not move.
  Published reports keep their recorded identities: the outgoing Node and
  PageGraph producer rows are closed to their exact literals, the outgoing
  normalization identity stays accepted, and committed v1 reports that name
  the outgoing methodology stay fixed points. The tldts move is not a
  widening. Every stored report is re-redacted with the new engine when it is
  read, whatever its era, so one holding a host whose redaction the new
  engine changes fails closed instead of being served: a label below a
  removed suffix rule that is now generalized, a direct child of a newly
  wildcarded zone such as `*.eth.limo`, or a host that is now a suffix itself
  such as `cloud.run`. So does one whose scanned site's stored registrable
  domain is now itself a suffix, such as an Azure App Service app on a
  `<region>-01.azurewebsites.net` hostname or a Cloud Run service, or one
  whose CNAME-cloaked tracker the new engine assigns a different registrable
  domain, including an allowlisted host below a removed suffix rule such as
  `api.adaptable.app`. No committed report holds such a host. For the live
  store the owner accepted that instead of remediating: shares expire after 7
  days and the storage bucket deletes them at 8, so only reports saved in the
  8 days before the deploy can be affected. The engine differential found no
  changed block decision and the public-suffix refresh no changed parse over
  the committed corpus; neither is a replay of live traffic. The exact-build
  staging A/B passed: all 44 compared panel medians stayed within tolerance,
  and the full record is in
  [docs/toolchain-epoch-2026-09.md](docs/toolchain-epoch-2026-09.md).
- The toolchain canary compares capture loss like with like. A site may keep
  a capture loss only if every run of it in both builds records the same
  family, kind and detail, and only the metrics that family feeds are then
  left out for that site; a loss that differs between builds fails the
  comparison. Before, any capture loss refused the run, and since
  node-detectors-v9 records the fingerprint listener-attribution loss on most
  ad-heavy pages, even the baseline build could not produce a receipt.
  Receipts move to version 2.
- Detector epoch `node-detectors-v9` revises three detectors.
  `pixel-request-decoder@6` reads multipart form bodies (a page's `FormData`
  beacon) field by field instead of reading them as complete forms with no
  events, and records a multipart body it cannot read completely as a decoding
  gap. `policy-text-cross-check@7` reads a privacy policy only when the landed
  page is itself a policy, so a link that lands on the site root or back on a
  scanned page with no policy path, a redirect that drops the policy path, a
  not-found or error page, or a page with no policy wording records a failed
  policy read; it also matches mentions by catalog entity, adds trade names
  such as Yahoo, Twilio Segment (as Twilio, segment.io or segment.com, never
  the bare word), Smart AdServer, Rubicon Project and Microsoft Clarity (as
  clarity.ms or Clarity by Microsoft), and no longer counts the word
  "clarity" as naming Microsoft. It
  reads the policy text without the page's script, style, noscript and
  template content, so a vendor loader in the policy page's body (Clarity,
  Segment, Google Analytics, the Meta Pixel, Bing UET) no longer counts as
  the policy naming that vendor.
  `fingerprint-observer@4` keeps a frame's canvas, WebGL, audio and WebRTC
  evidence when only its listener attribution is bounded, withholds that
  frame's session-recording and input-monitoring findings, and says so in a
  new admitted warning that readers censor exactly like the unreadable-frame
  warning. Published reports keep their recorded detector versions: the
  outgoing producer rows are closed to their exact identities, the outgoing
  normalization identity stays readable, and a report from an earlier
  cross-check version treats a missed mention of Twilio Segment, Yahoo
  Advertising, Equativ, Magnite or Microsoft Clarity as unknown rather than as
  an omission.
- The Shields simulation uses the Brave default filter lists fetched
  2026-09-21 (31 lists, manifest `7e42412e`), adopted from the weekly refresh
  proposal. The September 7 snapshot stays readable as a closed producer
  identity.
- Subject validity v3 recognizes a network-security interstitial served with
  HTTP 200 (a denial and appeal page on a sparse document) as a suspected
  block, and the reviewed corpus line follows it. Historical cohorts keep
  their identities.
- Catalog hosting suffixes (`azurefd.net`, `azureedge.net`) survive report
  persistence under a new normalization identity, with the outgoing producer
  tuples closed.
- A Shields filter-list CNAME match no longer names an operator; only curated
  catalog matches do.
- PDF exports carry every request row in visit order and can be verified
  independently of the viewer.
- Category pages state that their rows come from the page's one measurement
  cohort and disclose when listed sites have newer eligible visits outside it.
  Category rows count a site's retained reports the way the directory and
  profile do.
- Report titles give up the date before the domain, so no committed title is
  cut; comparison kind and report reference always remain.
- A verified consent pair leads with the Reject-all visit its findings board
  describes; pair-framed share text and social cards no longer show one
  visit's unlabeled counts; a permalink discloses when the visit landed on a
  different site than requested.
- The anchoring workflow extends one proposal branch instead of opening a new
  pull request for the same log head each week, carrying pending proofs
  forward.
- React 19.3, lucide-react 1.47, and the development tooling (Node and Worker
  types, axe, Wrangler) are updated. The Worker sources are typechecked only
  in their own program, which was the cause of the type failures in #228.

#### Fixed

- Advancing the reviewed corpus line no longer hands a category page to a
  retired line's narrower cohort on recency. Each reviewed line keeps the
  handoff decision it made while current, so moving to a line with no reports
  yet leaves every published aggregate and category page as it was.
- The privacy page and homepage no longer say the input probe flushes unload
  beacons; teardown-only transmissions are not measured.
- The homepage's initial JavaScript no longer includes the report-view and
  comparison modules (198 KB to 182 KB gzip before the React update).
- The changelog heading uses the bracketed form the tag ceremony requires, and
  main CI now checks the same form.
- The release-readiness scripts build the schema contract they need, so a
  fresh checkout (including the 1.0 ceremony) no longer fails
  `decisions-approved` with a false reason.
- A consent arm's uncatalogued cross-site hosts are scored with the fixed
  thresholds instead of rendering a green bottom line; the fingerprint card
  counts distinct APIs; a pixel firing in two phases is named once; pair
  comparability reasons no longer show raw wire tokens; a v1 consent
  comparison whose click left the site is refused.
- A page that stalls after opening a loopback connection is reported as a
  load timeout, not a private-network target. Watch creation stops before
  redeeming a Turnstile token when encrypted watches are disabled.
- The homepage calls its successfully loaded site count that, not "measured";
  keyless generalized-host rows no longer date the status page's aggregate.
- The coverage boundary discloses that OffscreenCanvas 2D work is not
  observed.
- Reports from 2026-06-25 to 2026-07-06 whose WebGL detections match only the
  single-signal rule the observer dropped on 2026-07-20 label them as such and
  no longer rank them at warn level; three bing.com reports that recorded the
  homepage as the privacy policy no longer show omission cards over its text.
- Documentation: the Brave list refresh and transparency anchoring are
  described as they run, the operations runbook matches the tested-artifact
  deployment, all eleven methodology components are listed, contributors are
  told to use `npm ci`, and 37 broken links are fixed.
- Worker source-shape tests fail when a marker is missing; deadline tests no
  longer fail under load; unreachable helpers, exports and a never-emitted
  failure cause are removed.

## 0.5.0 - 2026-08-11

Historical source declaration, never tagged or receipted. Its changes are
retained here as recorded; this heading does not claim a published release.

Evidence you can print, cite, and check. A report now leaves the browser as a
document with page numbers and a running identity, says on its face when the
visit behind it was incomplete, and carries the boundary of what this
instrument does not measure onto the artifact itself rather than leaving it on
a page the reader never visits. The disclosure surfaces were corrected against
the code they describe, and two guards now hold them there.

It does not declare a stable public API, enable npm publication, or claim any
readiness gate its own evaluator reports as failing. The 1.0 readiness check
does not run for a governed 0.x ceremony and no gate here is asserted as
passed. ScanReport contracts are unchanged: v1 frozen, v2/r1 and v2/r2
byte-immutable.

### Added

- The published coverage boundary gained the three surfaces it was missing:
  timing side channels, geolocation, and the Permissions API, all verifiably
  uninstrumented and none of them previously listed for a reader consulting
  what this scanner does not measure. Its guard also widened from reading two
  scanner sources to eight, with two derivations that refuse any module able to
  reach the page but absent from that list, because three such modules already
  were.
- A research-only native Brave Shields differential (`npm run
  shields:native-diff`) that launches a pinned local Brave behind the same
  connect-time public-address proxy every scan uses, correlates Brave's sparse
  `Network.requestAdblockInfoReceived` events with CDP requests, and writes a
  bounded redacted receipt. It is deliberately not a ScanReport producer: the
  public wire is unchanged. Its receipt states that a native event is emitted
  only for a block or a matched exception, so no event is not an allow verdict
  and the stream is not a denominator for error rates.
- Every printed page carries "Page N of M" and the report id it belongs to. A
  multi-page evidence document with no page numbers cannot be cited in a
  filing, and a removed or reordered page left no trace. Done in CSS `@page`
  margin boxes rather than the PDF renderer's own footer, so a browser print
  and the generated PDF get the same running footer from one source.
- A report built on an incomplete visit says so above the numbers it
  qualifies, on screen and on paper, including why it matters: an absence
  inside a visit that did not finish is especially weak evidence. Run quality
  already recorded this, but only inside the evidence receipt, which a reader
  scrolling to the tables never opens.
- The exported PDF opens in the browser's viewer instead of downloading
  unseen, so a reader can look at the document before keeping it. Saving still
  works from the viewer, keeps the same filename, and costs no second render.
- Guards on the sentences this project publishes about itself: the manifest
  lookup in `docs/verify-a-report.md` is executed against a committed receipt
  and its digest compared to the real file, and a boundary entry may no longer
  assert a sweeping universal about what the report format contains. Both were
  mutation-tested against defects that had actually shipped.
- Printed report pages carry an evidence footer with the exact wire SHA-256 of
  the bytes they render, the verification command in both its live-site and
  `--from` forms, and a statement that the print is a rendering rather than the
  evidence. Committed reports name the transparency log; time-limited shares are
  told instead to save the bytes now, because no external anchor covers them.
- A report can be downloaded as a PDF from the scanner, at
  `/api/reports/<id>/pdf` and from the report page. The scanner renders its own
  printable page, so the file carries the same complete evidence, the same
  evidence footer and the same wire digest a browser print does, from one
  renderer and one set of copy. The render waits for the page to settle, because
  a document captured earlier states a different severity basis than the page a
  reader prints. It is a rendering and not the evidence, which the footer inside
  it says and `docs/evidence-custody.md` explains. Container-only, like the
  printable page it renders: a static deployment has no browser.
- The approved use boundary from `RELEASE_READINESS.json` is now shown to
  readers, on paper, in the report evidence receipt, and on the methodology
  page. It was an approved decision that no reader had ever been shown.
- `docs/evidence-custody.md`: what to save, and when, to keep a report you
  intend to rely on.
- A weekly workflow anchors the current transparency-log head through
  OpenTimestamps and proposes the appended log for review. Committed anchors are
  now machine-checked against the head they claim, and the unanchored gap is
  held under a declared ceiling.
- CI now verifies that the transparency log covers every committed report, and
  runs `verify:report` offline against the newest committed report, which is the
  command printed on every paper copy.
- A container-only printable report route at `/reports/<id>/print`, which
  server-renders the complete evidence rather than the summary-only rendering a
  browser print of the interactive page produces. Its `printComplete` render
  mode opens every disclosure and raises the row caps, so paper truncates only
  where the scan truncated.
- `lib/print-row-caps.ts`: print row ceilings derived from the committed
  corpus's observed per-run maxima, so a printed report is complete for every
  report the corpus has actually recorded.
- A total static-export size gate in the static smoke run. Per-page budgets
  cannot see an export made of many pages that each pass; this bounds the whole
  artifact and names the largest directories when it fails.

### Fixed

- Consent probes no longer submit a scanned site's form when an accept/reject
  control is also a submit control, and an interrupted post-click settle can no
  longer be rewritten as "nothing was clicked." Credentialed scan URLs are
  refused before leaving the browser, IPv6 protocol space now defaults closed
  around its exact globally reachable exceptions, and durable preparation
  releases are fenced to the reservation they actually hold.
- Machine-readable report metadata now names the automation that produced the
  report instead of hard-coding Chromium for PageGraph imports. The featured
  catalog validator also enforces the full committed `scanAvailability`
  contract rather than accepting malformed entries that fail later in CI.
- Removed 1,541 lines across 13 verified-dead paths, including a superseded
  calibration archive launcher and report-removal wrapper, while retaining the
  duplicate-looking controls and helpers that still have real consumers.
- Reader and operator documentation no longer describes open WAF/log gates as
  closed, an anchored transparency-log prefix as total coverage, review-only
  blind spots as test-enforced, or conditional input-probe disclosures as
  universal. Source-derived guards now hold those claims, every accepted scan
  token header, active methodology suffix, and referenced path/script to the
  contracts they describe.
- Printed reports dropped the standing scope caveat, the causal map's text
  equivalent, and the capped-evidence qualifiers, while printing search boxes
  and filter selects into the middle of the evidence. A printed comparison also
  showed one arm's numbers without naming the arm.
- The approved use boundary rendered as "not A and B", which parses as "not (A
  and B)" and permits being exactly one of them. Each excluded use is now negated
  individually.
- `SITE_BEHAVIOR_LAB_REPORT_MAX_AGE_DAYS` accepted any value, so a share could
  publish an expiry the storage bucket's own eight-day deletion rule destroyed
  first. The effective TTL is now clamped strictly below the bucket rule.
- The reader-facing verification recipe did not run. `docs/verify-a-report.md`
  told a skeptic to read a top-level `files` key that no real evidence manifest
  has, so the published snippet raised `KeyError` on every receipt. Both
  corrected commands were executed against a committed receipt before shipping.
- A published boundary entry claimed no report field holds request headers at
  all, which its own GPC readback falsifies. The claim is now scoped, and it had
  shipped inside a card the catalog page labels as enforced by test.
- The native Shields differential reported comparisons it had not made.
  Correlation required only a shared CDP request id and fell back to an
  arbitrary record, so an ordinary redirect (which reuses one id across hops)
  made it compare one engine's verdict on one URL with the other's on a
  different URL and report the difference as real. Brave's own synthetic-data
  flag reached the wire but no decision, and an unrecognised resource type was
  evaluated as a guessed one, manufacturing disagreements in exactly the cases
  the tool exists to study.
- The release runbook could send an operator to dispatch the version-declaration
  commit even though the content-addressed governance receipt is necessarily
  introduced by a later carrier. The workflow now refuses that stale selection
  in its read-only preparation job, before environment approval, and the
  capture handoff names the required commit, promotion, selector, and dispatch
  order explicitly. The runbook also distinguishes the receipt-only 0.x path
  from the measurement-bound exact-1.0 path.

## [0.4.0] - 2026-08-01

Promotes 0.4.0-rc.1 unchanged: the release-candidate rehearsal of the
prerelease tag mechanics the 1.0 ceremony will use, cut on the release-1.0
preparation batch. The rc was re-dated from 2026-07-31 after its first tag
ceremony failed before creating any tag (the ceremony can only tag the
current head of main), so this section also covers the work that landed
between those attempts. It does not declare a
stable public API, enable npm publication, or claim any readiness gate that
its own evaluator reports as failing. ScanReport contracts are unchanged
(v1 frozen, v2/r1 and v2/r2 byte-immutable).

### Added

- A machine-readable release-readiness manifest (`RELEASE_READINESS.json`)
  evaluated by `npm run release:readiness`: release decisions stay red until
  a named human approves them, derived gates re-score committed evidence on
  every run without trusting any artifact's self-declared verdict, and
  operator attestations bind a literally-true statement contract to the
  target release with per-gate freshness windows. The proposed compatibility
  promise is digest-pinned by its decision. The evaluator currently reports
  NOT READY, and a test pins that honest state.
- The corpus statistics artifact now keeps one distribution cohort per exact
  schema/revision, methodology, tracker-catalog, ServiceRole-taxonomy,
  metric-contract, producer, and requested-GPC identity, and percentile
  wording requires both the exact cohort and the named metric to reach the
  50-site floor. `metric-contract-v1` and `service-role-taxonomy-v1` are
  published as digest-pinned artifacts, separating all catalog-matched
  request rows from the read-time third-party tracking-role subset.
- A measurement-freeze switch (`SITE_BEHAVIOR_LAB_MEASUREMENT_FREEZE`)
  quiesces every corpus writer except the controlled collection lane, with a
  loud notice job on each skipped writer and a preflight refusal of both
  frozen-v1 lanes during a freeze.
- Preregistered A/A repeatability studies: a declared-before-collection
  preregistration (frame digest, repetitions, conditions, thresholds) and an
  evaluator that treats binding mismatches, including a preregistration
  declared after collection began, as identity violations rather than
  threshold failures.
- Detector-calibration readiness is derived by re-analyzing committed studies
  against the exact current release identity on every build, so a study
  bound to an earlier build, catalog, or filter-list revision demotes itself;
  the committed pixel pilot is disclosed as ineligible instead of invisible.
- Operational evidence became machine-readable receipts: controlled-runner
  destruction receipts with a fail-closed verifier, an R2 lifecycle readback
  (API-token or wrangler-OAuth sourced) that detects conflicting retention
  rules production health cannot see, a durable archive lane that copies each
  release receipt into the repository after digest review against the
  annotated tag, and a third-party review ledger with one version-keyed row
  per inventory item gated against drift in CI.
- The report-consistency gate validates rendered semantics (absence claims,
  identity conflicts, reassuring copy over loud findings, subject scope)
  against structured report facts, and report identity flows through one
  exact per-host catalog seam that never renders the lossy one-slot domain
  summary directly.

- Four service-catalog classifications, each verified against the vendor's
  own documentation before entry: HUMAN Security bot defense and Microsoft
  Azure CDN endpoints (both resolve operational-only and are never counted
  as tracking), Cloudflare Web Analytics, and Tealium's tag-serving CDN
  domain. Catalog identity `hand-curated-2026.08`, provenance
  `catalog-review-v3`; no ServiceRole taxonomy change, so corpus cohorts do
  not fragment on that axis.
- Consent-interaction reports disclose which consent control was actually
  clicked, not only the choice that was requested.
- The Sourcepoint consent-selector audit, with the result recorded next to
  the selectors it reviewed.
- An r2 normalization identity ledger: both active identities are pinned as
  reviewed literals, and any sanitizer-input change that moves them fails
  closed until the documented retirement ritual runs.
- The homepage "Try" suggestions restate one committed-corpus observation
  per domain and are rendered where a first-time visitor can see them.

### Fixed

- Five stability defects (an unbounded policy probe, a proxy
  `uncaughtException`, a silently-cancelled Brave-list refresh, a false
  weekly alarm, and a dead test) and the self-host documentation that
  described them incorrectly.
- The UI/UX audit findings: focus indicators and interactive-control
  boundaries reach WCAG 1.4.11 in both themes with forced-colors support;
  the scan field's whole visible surface is clickable; client URL
  validation now rejects in Chromium what its Node-only test wrongly
  pinned as rejected; the 404 page carries its own metadata; touch-target
  floors, keyboard-focus recovery on failure paths, and number, byte, and
  timezone formatting across report surfaces.
- Two latent identity-aliasing defects exposed by the catalog revision: a
  closed producer epoch tracked the active catalog identity instead of the
  one it published under, and the v1 redactor's reviewed-identity list
  omitted the closing catalog revision, which would have broken
  redaction idempotence for committed reports.

### Changed

- Every pressable control meets the 44px touch-target floor whenever any
  coarse pointer exists, without inheriting the narrow-viewport layout; the
  static smoke asserts computed target sizes in both a mobile and a wide
  hybrid-pointer context, and the two error boundaries gained their first
  coverage.
- Both production promotion workflows can mint their App token via the
  non-deprecated client-id input the moment the operator stores the App
  client id; the deprecated path keeps working until then.
- The thirteen 2026-07-21 featured-site deferrals were removed ahead of
  their hard expiry so the next scheduled cycles can generate fresh
  adjudication evidence; deferral-exclusion mechanics remain covered by
  synthetic tests.
- The release runbook documents rollback (revert forward through the pull
  request flow; tags and production never rewind), the identity-versus-bytes
  meaning of the committed-report freeze, quantified durable-jobs soak
  durations, and the measurement-freeze rules a repository variable cannot
  enforce.
- The v0.3.0 release receipt is durably archived in-repository with its
  digest verified against the annotated tag.

## [0.3.0] - 2026-07-30

Pre-1.0 milestone prepared for the repository's first attested tag ceremony.
It does not declare a stable public API, enable npm publication, turn automated
observations into legal conclusions, or claim that disabled operational paths
are live. The ScanReport schema contracts (v1 frozen, v2/r1, v2/r2) continue to
version independently.

### Added

- Exact-source release receipt isolation now separates candidate builds,
  hostile-data validation and attestation, and atomic tag publication. The
  release gate independently requires the exact promoted commit and all five
  named main-branch CI conclusions.
- Detector accountability records the exact detector and phase obligations for
  each metric family, preserves historical producer tuples, and refuses to use
  public output as proof that a detector ran.
- A first pixel-events calibration pilot exercises the labeled-study pipeline
  and deliberately publishes no precision or recall rate because it contains no
  representative labeled cases.
- Real-site scanner-fidelity coverage checks both supported wire generations,
  renders every returned report, and rejects contradictions between navigation,
  detector status, findings, and reader-facing summaries.
- Production-control receipts now record the bounded WAF admission ceiling,
  log-retention queries, and required R2 create/read/delete/absence canary
  without treating those observations as permanent infrastructure guarantees.

### Changed

- Report and corpus metrics now remain cohort-, methodology-, producer-, and
  detector-status-specific. Unsupported, omitted, censored, or deadline-lost
  families remain unavailable instead of silently becoming reassuring zeroes.
- Featured and one-off report publishers now propose reviewed pull requests;
  corpus floors are structural, and a stale proposal must be regenerated from
  one current tree rather than updated in place.
- Both production promotion paths authenticate with a repository-scoped GitHub
  App token and keep checkout credentials out of Git configuration. The
  production updater ruleset grants that App its sole bypass while the exact-
  SHA evidence ruleset retains none; freeze refusals and the positive
  promotion canary are recorded separately from workflow source.
- The browser and container measurement toolchain moved to Playwright 1.62,
  the application moved to Next.js 16, and reviewed GitHub Actions pins and
  dependency overrides moved with the corresponding evidence contracts.
- Evidence Library, comparison, shared-link, print, reduced-motion, live-scan,
  and narrow-screen states now expose more of their evidence and status without
  turning missing or incomplete observations into verdicts.

### Fixed

- Detector-specific failures, phase omissions, capture loss, and evidence caps
  no longer borrow another detector's success, report unmeasured rates, or use
  budget-exhaustion language for a bounded evidence cap.
- CNAME, privacy-policy, platform-request, consent, navigation, detached-frame,
  and third-party-host findings now stay aligned with the exact facts their
  detectors observed.
- Scanner setup, CNAME resolution, worker fetches, cancellation, durable-job
  pumping, and response parsing now spend and report the deadline that actually
  governs them instead of continuing work or misclassifying the stop.
- A blocked or still-working scan no longer reads as a clean result or failed
  navigation, and a widget or shared-link error no longer blanks otherwise
  valid live evidence.
- Corpus cards and rankings no longer pool incompatible cohorts, count covered
  sites as measured sites, or headline comparison deltas that the selected pair
  could not support.
- Link-state announcements, new-tab disclosure, printable evidence, reduced
  motion, mobile overflow, and representative control-state handling were
  repaired across the report and scan surfaces.

### Security

- `main` now uses a no-bypass, linear-history pull-request ruleset with strict
  candidate checks and resolved review threads; any matching `v*` release tag,
  once created, is protected from update or deletion by a separate no-bypass
  ruleset.
- Production promotion authority is separated from ordinary workflow tokens,
  while exact-SHA evidence checks stay in a distinct no-bypass boundary.
- Supply-chain CI verifies the deterministic dependency/filter inventory,
  audited registry state, Rust advisories, repository configuration, and the
  smoke-tested runtime image without suppressing blocking findings.

### Documentation

- Release and governance documentation now distinguishes source evidence,
  deployment convergence, environment approval, immutable tags, the closed
  production-updater gate, and the still administrator-bypassable,
  non-App-exclusive tag-creation path instead of presenting them as one gate.
- Evidence and calibration language states that one automated visit is a
  lower-bound observation rather than a universal or legal conclusion, and
  that a pilot with no representative labeled cases cannot emit rates.

## [0.2.0] (declared 2026-07-25; never tagged)

Milestone of the pre-1.0 development line, declared for tagging on 2026-07-25.
No `v0.2.0` tag or GitHub release was created. On 2026-07-29 the release policy
returned to development rather than retroactively tagging a later tree. The
0.3.0 milestone supersedes that untagged declaration, while this section remains
as the source-level record of what the project called 0.2.0. Neither declaration
creates a stable public API or enables npm publication. The ScanReport schema
contracts (v1 frozen, v2/r1, v2/r2) version independently of this line and are
unchanged by it.

These entries describe source-level work on the private development line. A
feature-gated path, test, canary, or runbook is not evidence that its external
activation gate has passed or that the corresponding production control is live.

### Added

- A machine-readable development release policy plus deterministic exact-clean-
  HEAD receipts for the tested static tree and local container image. CI retains
  both receipts under artifact names containing the tested commit.
- OCI source, revision, title, and license labels on the runtime image, with the
  release-evidence gate requiring its label and embedded runtime commit to agree.
- Native v2/r2 temporal-report construction for archive and uploaded singles,
  with chronology, subject/device identity, methodology, producer, toolchain,
  per-family comparability, and every diff recomputed before rendering or
  export. Mixed v1/v2 pairs and frozen v2/r1 pairs refuse explicitly.
- An active-producer contract matrix that takes Node/Playwright and request-only
  PageGraph r2 output through managed receipt validation, rendering, temporal
  comparison, and corpus shaping while separately pinning the controlled
  featured-corpus preflight. Retired Browser Run output remains outside active
  parity, and PageGraph-unsupported families remain unavailable rather than
  zero.
- Analysis-only repeated-pair and detector-calibration contracts. Repeated
  effects remain metric-scoped and descriptive, while detector rates require a
  separately labeled study with complete denominators; no representative
  calibration study, population-effect claim, or detector-accuracy claim is
  supplied by the repository today.
- A keyboard and assistive-technology contract covering replacement-region
  focus, sibling page landmarks, explicit directory submission, non-tooltip
  explanations, visible clipped-card focus, comparison announcements, text
  equivalents for request timelines, definition-list semantics, and touch
  targets. Static browser smoke also samples representative light, dark,
  archive, comparison, report, explorer, and narrow states for serious or
  critical Axe findings; that is not WCAG certification or manual screen-reader
  coverage.
- A shared browser JSON-fetch policy with connection and whole-operation
  deadlines, decompressed-response byte ceilings, caller-abort composition,
  and latest-operation ownership. Report, archive, comparison, corpus,
  scanner-health, ordinary and durable scan-submission, admission-recovery, and
  cancellation reads now cross bounded response-body contracts.
- Request-bound durable-admission recovery using a fresh 256-bit browser
  capability, canonical semantic commitment, tab-scoped pre-POST retention,
  header-only readback, and one atomic quota/work/recovery record. The browser
  enables it only when health reports a ready durable edge, and inability to
  retain the recovery capability stops the POST before any request leaves the
  tab.
- A budgeted persistent durable-job pump that prioritizes lease recovery and
  ordinary dispatch, isolates optional scheduled-rescan failures, aborts hung
  work, and persists a successor before yielding. Durable execution and its
  sharding path remain disabled in the committed production configuration.
- Accountless encrypted scheduled rescans with bounded cadence, TTL, attempts,
  history, atomic quota/admission, capability-only management, Worker-only
  encryption and key rotation, and fresh target validation. The post-durability
  feature flag remains off in production and still requires the staged canaries
  and operator receipts in its runbook.
- A fixed-prefix, independently authenticated R2 create/read/delete/absence
  canary plus a production-health lane. Its Worker, secrets, URL, and required
  gate are not configured live, so the implementation does not prove deletion
  of production report objects.
- Crawlable, canonical per-site profiles, paginated directory pages, qualified
  category summaries, corpus exports, and a searchable detector catalog.
- Compact evidence receipts, report breadcrumbs, exact-rescan and history
  paths, social cards, and an evidence-problem reporting link.
- A public status page that fails closed across current, stale, degraded, and
  unknown deployment or artifact evidence.
- Public security and corrections pages, RFC 9116 security.txt discovery, and
  an append-only machine-readable corrections ledger contract.
- Truthful scan stages and tab-scoped recovery for accepted jobs without
  persisting scanner access keys.
- A disabled-by-default, enum-only aggregate observability boundary with
  Global Privacy Control and Do Not Track opt-outs.
- Contribution, conduct, code ownership, issue-form, pull-request, citation,
  and source-package metadata.

### Changed

- The homepage now leads with the scan task, delays archive and full-report
  code until requested, and offers server-selected examples plus known-site
  history without downloading the full manifest on first load.
- Saved report pages server-render a compact summary and load the full evidence
  explorer only after the reader requests it.
- Canonical, Open Graph, Twitter, robots, and sitemap output now uses one
  fail-closed public HTTPS origin and respects the configured base path.
- Runtime scanner pages and expiring runtime report URLs are excluded from
  search indexing while currently retained, versioned static evidence remains
  discoverable.
- Featured-corpus refreshes use bounded transient-only retries and require at
  least 80 percent active-catalog coverage across at least 50 sites; temporary
  deferrals are versioned, time-bounded, and publicly explained.
- Revision-2 featured-corpus publication is gated on an attested stable-region
  self-hosted runner, exact clean-checkout provenance, consent verification,
  and persistence checks. Automated schedule and repository dispatches require
  that controlled r2 lane once the runner label is configured; until then the
  weekly refresh continues on a loudly disclosed frozen v1 fallback (workflow
  warning annotation, distinct commit message) instead of failing against
  unprovisioned infrastructure. Legacy v1 otherwise remains an explicit manual
  dispatch lane, and manual v1 cannot reconcile the authoritative refresh state.
- Corpus statistics, category summaries, leaderboards, and researcher exports
  now select exact schema/methodology/recorded-producer cohorts. R2 and legacy
  v1 data are never silently pooled; rows expose provenance, quality,
  consent-verification, comparison-decision, compatibility, inclusion, and
  cohort-denominator metadata while excluded rows remain auditable.
- Node r2 facts now travel with the frozen-v1 compatibility result in an owned,
  process-local, non-serializable measurement envelope, so cloning, queuing,
  and async execution cannot silently detach evidence before public or shadow
  emission.
- Valid HTTP 600-999 observations now cross the frozen r2 boundary as `null`
  plus explicit request-family capture-loss facts instead of a fabricated 599.
  Readers remain strict, and affected navigation claims are treated as failed
  or incomplete rather than reassuring privacy results.
- Comparison changes are presented as signed variant-minus-baseline
  observations, including per-domain request contributions, without treating
  either direction as inherently better or upgrading descriptive differences
  into causal claims.
- Encrypted-watch creation shares the ordinary Turnstile or scanner-token gate
  and atomic quota path; an optional separate edge-only factor is confined to
  isolated operator staging canaries and never reaches the public browser.

### Fixed

- Single-column mobile grid collapses now use `minmax(0, 1fr)` like their
  desktop counterparts, so an item whose font-dependent minimum content width
  exceeds the viewport (as on CI's font set at 390px) can no longer blow the
  track out and force page-level horizontal overflow.
- The runtime container image no longer ships the base image's global package
  managers (npm, npx, yarn, corepack, whose bundled tar, undici, and sigstore
  copies carried fixed-upstream HIGH/CRITICAL advisories the app never
  executes) or the WebKit-only GStreamer "bad" plugins. Container release
  evidence now asserts the package-manager absence instead of a version, and
  the blocking Trivy image gate passes on real findings removal, not
  suppression.
- A consent control identified by a known CMP selector keeps its CMP
  attribution when its page-owned click handler throws on the first dispatch
  and the control only reacts to the later generic-tier retry; the report no
  longer downgrades that click to a generic text match.
- The promotion smoke and the hourly production synthetic no longer hard-depend
  on one third party: both walk an ordered list of fixed, independently hosted
  candidate targets (iana.org, then w3.org; the synthetic's candidates stay
  server-allowlisted for the monitor credential), fall through only on a
  target-attributable scan failure with a logged warning, and stay red when
  every candidate fails, which indicates scanner-side breakage.
- Directory search now normalizes pasted URLs and `www` hosts, keeps one
  current profile per canonical site, and selects the newest eligible Shields
  comparison independently of the latest general report.
- Public-suffix-apex sites such as `gov.uk` remain discoverable, and pasted
  subdomain URLs resolve to their canonical site profile.
- Corrections-linked original and replacement reports are protected from age
  and count pruning, with malformed or dangling ledger references failing
  closed before deletion.
- Correction events now render on the public ledger and affected report pages;
  corrected, superseded, or withdrawn reports are `noindex`, and CI enforces
  unchanged event history plus byte-identical previously pinned bundles.
- Scanner workflows reject stale local processes and fail safely on a
  non-fast-forward publication race instead of rebasing already validated
  retention output.
- Status freshness expires in the browser instead of leaving a stale positive
  badge, and status copy no longer implies that endpoint alignment proves a
  successful scan or storage round trip.
- Evidence-problem links open the required GitHub form with safe report fields,
  and runtime status reads the canonical public deployment receipt rather than
  a missing scanner-local file.
- Mobile evidence receipts wrap safely at 320 CSS pixels, and source links for
  validation fixtures are pinned to the exact public build commit.
- Stale or superseded browser reads can no longer overwrite newer report state
  or clear its busy indicator, and oversized or stalled JSON responses fail at
  the shared bounded transport boundary.
- Ordinary scan submission, scanner-health, and cancellation responses now
  bound stalled headers, stalled bodies, malformed JSON, and decompressed size;
  caller cancellation remains distinct from a transport deadline.
- Outcome-unknown durable submissions retain one request-bound admission across
  reload and use a bounded, header-only GET window to recover exact accepted
  identifiers without another POST. Exact retries converge without charging
  quota or admitting work twice; changed semantics fail before the network,
  definitive rejections clear the pending record, and uncertain failures keep
  it available through the accessible recovery UI.
- Turnstile validation derives a retry UUID from the admission capability hash
  and exact challenge token: the same token converges on one Siteverify
  operation, while a refreshed challenge receives a distinct identity.
- Failed r2 navigations whose exact status is unrepresentable now lead report
  headlines and findings with an explicit incomplete-load explanation; quiet
  or positive absence cards are downgraded instead of becoming false claims.
- The CONNECT egress proxy preserves already queued response bytes through a
  graceful tunnel half-close instead of truncating them when one side ends
  first.

### Security

- A direct GitHub private vulnerability reporting path replaces ambiguous
  disclosure instructions.
- Public canonical-origin validation requires a public DNS-style hostname and
  rejects IP literals plus local or special-use names; recovery state stores
  only opaque job capabilities and bounded timestamps.
- Routed GPC initialization binds script and worker instrumentation to the
  measured first-party request, preserves worker/module semantics, and refuses
  redirects or request-metadata drift. Unparseable modules keep their original
  bytes and produce disclosed, bounded capture loss rather than aborting or
  silently overstating GPC coverage.
- Durable admission and encrypted-watch capabilities stay in headers or URL
  fragments rather than request paths and queries; authoritative stores retain
  only bounded identifiers, hashes, encrypted targets, and required recovery
  metadata rather than raw browser bearers or caller identity.

### Documentation

- A correction-review workflow requires immutable report identities and
  append-only dispositions.
- Operator guides document the revision-2 corpus rollout and the disclosure,
  infrastructure, and review gates required before aggregate observability can
  be enabled.
- Release and operator runbooks separate clean-source artifact receipts from
  live deployment proof and record the still-open governance, preview-access,
  Node-version, delete-canary, and independent-egress gates.
- The research evidence model documents why repeated directional observations
  are not replication or causal claims and why source-pinned acceptance
  fixtures are not detector calibration data.
- Durable-job, encrypted-watch, and R2 delete-canary runbooks require isolated
  staging, distinct credentials, explicit teardown, exact-source readback, and
  a separately reviewed production activation; none of those documents
  authorizes enabling the currently off feature flags.

[Keep a Changelog]: https://keepachangelog.com/en/1.1.0/
[1.0.0]: https://github.com/iAnonymous3000/site-behavior-lab/releases/tag/v1.0.0
[1.0.0-rc.1]: https://github.com/iAnonymous3000/site-behavior-lab/releases/tag/v1.0.0-rc.1
[0.6.0]: https://github.com/iAnonymous3000/site-behavior-lab/releases/tag/v0.6.0
[0.4.0]: https://github.com/iAnonymous3000/site-behavior-lab/releases/tag/v0.4.0
[0.4.0-rc.1]: https://github.com/iAnonymous3000/site-behavior-lab/releases/tag/v0.4.0-rc.1
[0.3.0]: https://github.com/iAnonymous3000/site-behavior-lab/releases/tag/v0.3.0
[0.2.0]: https://github.com/iAnonymous3000/site-behavior-lab/commit/4240d32d1fa987e8d61d74fe719f6a8382422efa

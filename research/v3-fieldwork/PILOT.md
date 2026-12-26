# Proposed feasibility pilot for v3

This draft authorizes no collection. The proposed sample sizes limit the
work needed to test the procedure. Neither exercise can support a release
decision or a population estimate.

The [full local rehearsal](README.md#run-a-controlled-rehearsal) tests the
30-slot schedule against fixed loopback pages. Its results stay separate
from both proposed samples below.

## Repeated visits on ten sites

1. Before acquisition, freeze an ordered list of ten permitted HTTPS
   homepages outside the published examples and development cases. Fix
   target permissions, a stop rule for withdrawn permission, the CLI
   build and dependencies, browser, egress, locale, device, dwell times
   and recording limits. Use the desktop CLI baseline without comparisons,
   with Shields and GPC off and consent in observe mode. The CLI enables
   scrolling, synthetic typing and policy retrieval. Use controlled sites
   that permit these probes and cannot submit forms. Preserve the exact
   [plan bytes](README.md#rehearse-the-attempt-ledger-offline) and a dated
   copy of these choices separately from the results.
2. Reserve three consecutive slots per site. Start each visit five minutes
   after the previous one finishes, with a new browser process and empty
   profile. Log actual times, process and storage checks, and deviations
   separately. Stop after the 30 slots. Keep failures, missing visits and
   partial reports in their original positions. Never substitute a retry.
   After HTTP 401, 403, 429 or 451, a bot wall or a consent wall, leave
   later slots for that site missing. Count only the attempt that ran.
3. Run the offline ledger. If any visit finishes outside its planned
   registrable domain, retain the slot and exclude that site's triplet.
   Report the eligible count out of ten and every exclusion. For each
   eligible site, report request ranges, the lowest pairwise domain Jaccard
   score and the number of both-empty pairs. Inspect deviations before
   drawing conclusions. The three pairs share visits and count as one site.
   A changed site and an unstable instrument can produce the same variation.

## First-layer consent visibility on twelve separate cases

Use four held-out top-level controls, four embedded controls and four
lookalikes on controlled pages. A separate fixture author freezes the
pages before review. Keep every case, including incomplete captures.
Test only whether a first-layer consent control was visible at the fixed
observation time. Loading a consent platform alone cannot answer this.

* Freeze the proposed prediction rule before looking at labels. Read
  `leadArm.consent.banner.detected` only with complete consent evidence.
  A failed visit, missing report or unusable consent phase leaves the
  prediction unknown. Keep the scanner output hidden from reviewers.
* Following the [v4 reference contract](../../docs/calibration-v4-reference-architecture.md),
  two reviewers independently retain timestamped visual evidence, its digest
  and provenance. Each chooses present, absent or uncertain. A preselected
  blind third reviewer resolves disagreements with their own label. An
  unresolved view stays uncertain. Before labeling, verify a hosted commitment covering this exact
  consent protocol and frame. The existing
  [CNAME producer](../../docs/calibration-pilot-runbook.md) covers a
  different study and cannot authorize this one.
* Tabulate the four outcomes for known predictions and references, plus
  unknown prediction only, unknown reference only and both unknown. The
  seven counts must sum to twelve. Use disagreements to refine the next
  protocol and retire these cases from future evaluation. A separate
  [accuracy study](../measurement-candidate/calibration-censoring-policy-assignments.json)
  needs a power calculation and at least 100 cases per claimed class.

### Rehearse the consent tally offline

Run `npm run --silent test:v3:fieldwork -- --rehearse-consent` from the
repository root. The command accepts no inputs and opens no browser.
It uses twelve invented cases on reserved example URLs, four per group.
The synthetic labels include disagreements, and the reports include
deliberate mistakes and missing visits. The v4 rule resolves the labels
independently of the reports. The scorer checks the case IDs, visit
conditions and report addresses before counting the seven outcomes above.

Use the tally to test the scoring procedure only. It measures no detector
accuracy. Independent review, evidence commitments and permission to
collect real cases remain prerequisites for a field study.

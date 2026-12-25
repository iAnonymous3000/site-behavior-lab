# Screening a `pixel-events` study before collecting it

**Result: a `pixel-events` study is not worth collecting under its canonical
measurement arm from this scanner's egress. No rate is published, and the reason
is not the one the pilot recorded.**

The two screens made 60 visits to 58 sites. Only four visits, on three
sites, reached a verified consent choice. None of those four recorded a
pixel. Targeting consent platforms increased the fraction of served pages
with a verified choice, but the study still lacks enough scoreable visits.

This is a feasibility screen, run before any preregistration exists, to decide
whether a study is worth the collection budget. It is allowed to see detector
output precisely because nothing it produces may become a frame. The
pre-qualification sweep that selects a sealed frame is a different pass and must
be a bare load check.

**Reader clarification (2026-12-25).** The historical files are unchanged.
New screens record activation and status from the v2 report, require the
calibration evaluator for scoring, and identify rows by candidate-file digest
and position. They need a fresh private output path. Compare these screens
separately from the August results. No new visits were made for this correction.

The historical screening command was `scripts/pixel-events-screening.mjs`.
The first screen used 36 candidates on 2026-08-13, one machine, one US egress, under the
canonical arm the analyzer requires a pixel study to declare: desktop, GPC
disabled, `consentMode: accept-all`.

## What the screen measured

Three gates, kept apart because they fail for different reasons and only the
third is about the detector.

| gate | result | |
|---|---|---|
| **served** a page to an honest automated browser | 23 / 36 | 63.9% |
| **armed**: reached a *verified* accept-all registration | 1 / 23 | 4.3% of served |
| **scoreable** (served and armed) | 1 / 36 | 2.8% |
| **fired** a pixel among scoreable cases | 0 / 1 | — |

Why cases were lost:

- **Not served (13).** `http-error-status` on 11, of which 6 also matched a bot
  wall title; one `capture-loss:page-subject-validity`; one transport failure
  (`ERR_HTTP2_PROTOCOL_ERROR`). These are the same properties the pilot lost, and
  several are literally the same sites.
- **Not armed (22).** `choice-unavailable` on 21, `choice-weak-signal` on 1.
  On those 21 visits the scanner read no verifiable registration. The saved
  rows do not establish whether a control was activated. These remain
  `eligibility-criteria-not-met` censored attempts.

## A second screen: targeting consent platforms does not rescue it

The first screen's single armed case was bankrate, which runs a TCF consent
platform. That suggested an obvious rescue: draw the pool from sites that run
TCF CMPs, since European publishers render them to all visitors rather than only
to EEA addresses. A second screen tested it on 24 candidates — 16 EU publishers,
bankrate as a positive control, and 7 US ad-funded media.

| | general pool (36) | TCF-targeted pool (24) |
|---|---|---|
| served | 23 (63.9%) | 20 (83.3%) |
| armed | 1 (4.3% of served) | 3 (15.0% of served) |
| scoreable | 1 (2.8%) | 3 (12.5%) |
| fired a pixel | 0 / 1 | 0 / 3 |

The two samples overlap. The TCF screen recorded a verified choice on
three of 20 served visits, compared with one of 23 in the first screen.
These samples cannot establish why the proportions differ. The four
scoreable visits are too few to estimate population prevalence.

## An open question this screen did not settle

Thirteen served sites in the TCF pool returned `choice-unavailable`, including
theguardian.com and spiegel.de, which do run TCF platforms. Two readings fit:

1. Those sites serve a non-TCF US privacy flow to a US visitor, so there is
   genuinely no registration to read. The account above stands as written.
2. A registration exists and the readback did not see it — a limit of the
   instrument. Two `choice-weak-signal` results (mirror.co.uk and
   repubblica.it) likewise did not establish a verified registration.

**December 25, 2026 clarification.** Two other served sites, corriere.it
and androidauthority.com, returned `choice-failed`. A TCF or OneTrust
check errored or timed out. The rows cannot identify which one or explain
the underlying choice. A controlled diagnostic should record just the
method, activation and outcome categories, without cookie values.

## The pilot's diagnosis was wrong, and this matters

The committed pilot concluded:

> A sensitivity measurement for `pixel-events` is therefore not obtainable under
> `consentMode: observe` with GPC enabled. The conditions that make a scan
> privacy-respecting are the same conditions that suppress the behaviour the
> detector exists to catch.

The [corpus evidence](calibration-findings.md) records 17 runs across
five hosts and three dates under `observe` with GPC on. That evidence
answers the pilot's categorical claim.

**December 25, 2026 correction.** Both screens requested `accept-all`
with GPC off. They cannot test the pilot's claim. In the first screen,
8 of 23 served visits listed a pixel platform. All eight lacked a verified
registration and have `fired: null`. The second screen also had six such
visits among 20 served. Keep these observations separate from scored
results and from the passive corpus observations.

## Why no frame size rescues it

Per candidate, P(scoreable) is 1/36 ≈ 2.8%. If the pixel rate inside the armed
population resembled the rate among served pages (8/23 ≈ 35%), a candidate yields
a scoreable positive about 1% of the time, so `referencePresent ≥ 100` needs on
the order of **10,000 candidates**. The screen cannot even estimate that inner
rate: it produced one armed case, and that case fired no pixel.

The TCF-targeted pool is the favourable case and does not change the verdict.
At 12.5% scoreable per candidate it would need about 800 candidates to reach 100
scoreable cases, before any of them is required to be a positive -- and the
positive rate inside that population is still unmeasured, at 0 of 4.

Then zero censoring has to hold across every case in the sealed frame.
Pre-qualification would have to remove the great majority of candidates before
sealing, and the study's target population would become "sites that expose a
machine-readable consent registration to this scanner" -- a population so
unrepresentative that a rate over it describes almost nothing a reader cares
about.

Even the optimistic reading fails. With 1 armed case in 23, the Wilson 95%
interval on the arming rate runs from 0.8% to 21.0%. Even at the *upper* bound,
and assuming the served-page pixel rate held inside it, reaching 100 armed
positives needs about 2,100 candidates, every one of which must complete
cleanly.

## What would actually make this study collectable

None of these is a relaxation of a criterion, and none is a change to the
detector.

1. **Egress where consent banners appear.** The arm requires a registration to
   read back. An EEA/UK egress is where CMPs render and register. This is an
   operator change; it also moves the declared population, which the study must
   then state.
2. **Or a different declared arm.** The corpus recorded pixels under
   `observe`. These screens did not measure that condition.
   `detectorCalibrationMeasurementCondition("pixel-events")` currently hardcodes
   `accept-all`, and a Layer A check binds every future pixel study to it.
   Changing it is a preregistration decision for the *next* study, not a patch
   justified by this screen. This screen is the evidence such a proposal would
   cite; it is not permission to edit the constant.
3. **Pre-qualification that screens the arm, not the detector.** Checking that a
   candidate exposes a readable consent registration is a property of the site,
   not a detector prediction, so it is legitimate before sealing. It does not fix
   the population problem in (1); it only stops the frame from censoring.

## What this screen did not establish

It is 36 sites from one machine, one egress, one afternoon, chosen to be
pixel-rich rather than sampled from any population. Every rate here is a
feasibility estimate for deciding whether to collect, not a measurement of the
web, and none of it may enter a frame.

It also says nothing about the detector's accuracy. Zero scoreable positives
means precision and recall remain exactly as unmeasured as before, which is what
every report already tells its reader.

## One harness defect worth recording

The first version of this screen ran through `tsx` and reported **every** case as
`run-failed` with `capture-loss:page-subject-validity` — a clean 0% serve rate
that reads exactly like "the open web refuses this scanner". It was esbuild's
`__name` wrapper breaking the bounded page collector serialized into the page.
Running the compiled build took the same sites from 0% to 100% served.

A second version posted to `/api/scan`, which never passes a consent mode on the
single-scan path, so accept-all requests silently ran `observe`. That would have
measured the wrong arm and reported a base rate no study could ever collect.

Both failures produce confident, publishable-looking numbers. Both are recorded
in the harness docblock so the next person does not spend the hour twice.

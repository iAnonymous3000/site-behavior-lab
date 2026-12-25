# Calibration censoring policy: decision package

The [technical decision](../../docs/calibration-censoring-policy-decision.md)
was approved on August 25, 2026. The
[release record](../../RELEASE_READINESS.json) selects
`per-detector-censoring-assignments-v1`. The analysis below compares
alternatives to the previous global zero-censoring rule. It records the
evidence used for that decision and does not authorize collection.

Reproduce with:

```bash
node research/calibration-censoring/analyze-corpus-censoring.mjs
```

Output is committed as [corpus-censoring-findings.txt](corpus-censoring-findings.txt).

## Boundaries

These bind every number below and are enforced in the script's own comments.

1. **Development evidence, not frame-selection evidence.** These reports are a
   policy dataset. Nothing here may choose the confirmatory frame. Only
   aggregates are emitted; no per-site result is printed or written. The sites
   represented here should be excluded from a confirmatory frame, or the frame
   fixed from an independently defined universe before site-level results are
   examined.
2. **Prediction availability only.** Scanner-produced DNS evidence is never
   treated as a reference. Whether an independent reviewer could obtain a
   reference is not answerable from a committed report. "Scoreable" here means
   the scanner side is scoreable and nothing more, so the fourth clause of the
   full definition is deliberately absent.
3. **Failures are not i.i.d.** The corpus behind
   [corpus-censoring-findings.txt](corpus-censoring-findings.txt) spans two scan
   dates and **three** builds, and it is severely unbalanced: one build carries
   120 of the 126 runs, the other two carry 4 and 2. Those counts describe that
   committed artifact, whose CLUSTER STRUCTURE section records them; the test
   suite holds this paragraph to the artifact, so they go stale together with
   the `--check` stage rather than silently. No pooled `q^N` is computed.
   Cluster intervals print their cluster count on every row, and in the primary
   arm there are too few clusters to bootstrap at all. This corpus cannot
   support cluster-robust inference; that is a finding, not an oversight.

   Both halves of this were wrong when first written, in the section that
   certifies the package's honesty. It said "two builds" while provenance
   recorded three, and it promised a visible cluster count that `rateRow`
   printed only in the too-few-clusters branch, so the four pooled rows, the
   only ones whose bootstrap actually ran, never showed theirs. The
   concentration above is the fact that makes those intervals weak, and it was
   the one a reader could not see.

## The correction that decides the package

**A finished detector stage is not a complete prediction.** `cname-uncloaking`
builds its candidate hosts from `publicRequests` (`lib/scanner.ts`), so a
censored requests family hides candidate hostnames *before the detector runs*. A
complete ledger proves DNS resolution finished for the requests that survived,
not that the input was whole.

The calibration seam has the same gap today: `detectorPredictionFromRun`
(`scripts/calibration-study-lib.mjs`) checks the run outcome and the detector
ledger and never checks request completeness.

So three quantities must be kept apart:

| | CNAME arm (n=61) |
|---|---|
| generic all-family zero-loss | 27/61 · 44.3% |
| CNAME scoreable, inputs whole | 54/61 · 88.5% |
| CNAME stage finished | 60/61 · 98.4% |
| of which **indeterminate** (inputs cut) | 6/61 · 9.8% |

An earlier version of this analysis reported the 98.4% figure as
"component-recoverable" and concluded the bounded tier cost under 1% of bound
width. That was wrong: those cases are predictions of unknown completeness, and
they must enter conservative bounds as indeterminate.

## Primary analysis is arm-restricted

The CNAME study declares `desktop / GPC off / observe`
(`lib/detector-calibration.ts`). Pooling conditions was measuring an
instrumentation artifact: all 24 null-detail `requests` losses in the corpus are
GPC-on runs carrying the GPC-worker warning, and none appear in the arm. Pooled
CNAME-scoreable is 73.8%; in the declared arm it is **88.5%**.

That null-detail attribution is **compatibility-derived** from warning text. The
frozen r2 ledger carries no structured detail for it, which is why the sweep's
own receipt must require structured loss reasons rather than inheriting this
limitation.

## Bare-load validity is not the problem

100% of arm runs are bare-load sound: every one loaded, settled, verified its
subject, matched no bot wall, and agreed with its own recorded status. **Every
rejection is downstream evidence censoring**, not a failed visit. Screening
candidates for load reliability will not move these rates.

## What zero-censoring discards

27 arm cases are CNAME-scoreable but rejected by zero-censoring, lost only to
`detector-output` (16), `fingerprinting` (15), `storage` (1). A CNAME reference
is a DNS chain; none of those families touch it. These are genuine recoveries,
not a relaxation of evidence.

## Policy definitions

The first draft conflated A and B. They are different *shapes* of rule:

- **A `zero-censoring` (current).** Publishes only if the study censored
  **nothing**. One censored case and there is no rate at all.
- **B `detector-scoped-complete-case`.** Analyses cases whose detector-required
  inputs are whole and reports the rest as coverage loss. This is a
  complete-case analysis; calling it "detector-scoped zero-censoring" would
  claim a study-level guarantee it does not make.
- **C `bounded-censoring-with-sensitivity-analysis`.** Admits all bare-load-valid
  cases, assigning indeterminate predictions adversarially to produce bounds.

## Policy simulation

Bounds are a **Wilson envelope over realizable 2x2 assignments**: each assignment
gets its own interval on its own denominator, and the envelope runs min-lower to
max-upper. Missing cases carry constraint classes — a known-present case can only
reach TP or FN; one missing both is unconstrained.

Floors and intervals are read from the **same conserved matrix**. Recomputing
expected margins separately disagreed with it by one (`referenceAbsent` 100 for
the floor where the matrix held 99), which let a short class pass.

| operating point | policy | N=350 | N=500 |
|---|---|---|---|
| prev .50 · recall .90 | A | ✗ all-or-nothing (44.3% usable) | ✗ all-or-nothing |
| | B | ✓ 4.7% *numerically* — scope unresolved | ✓ 4.0% — scope unresolved |
| | C, references unknown | ✗ 15.1% | ✗ 14.3% |
| | C, references obtained, worst composition | ✗ 15.1% | ✗ 14.3% |

Both C rows take the **exhaustively worst realizable composition** over every
integer allocation, not a sampled corner. Sampling three corners is not the same
thing: at 100 usable / 15 missing / prevalence .2 / recall .5 the true maximum
sits at one reference-present case, which all-present, all-absent and balanced
all miss.

### C does not clear, at any N modelled

An earlier draft reported C clearing at N=500 with 9.9%. That number assumed the
missing rows split evenly between reference-present and reference-absent.
**Obtaining references reveals the composition; it does not make it balanced.**
At N=500:

| missing-reference composition | widest | clears |
|---|---:|---|
| balanced | 9.9% | yes |
| all reference-present | 14.3% | no |
| all reference-absent | 14.0% | no |

Prospective sizing must bound over the composition, so the worst realizable one
governs and C clears nowhere. Publication could instead be preregistered as
contingent on the realized rows, but that is a different commitment and must be
written as one.

### Scoreability is itself estimated

Every row above sizes from the arm's point estimate of 88.5% CNAME-scoreable,
whose Wilson interval is 78.2%–94.3% on n=61 with two clusters. At that endpoint,
C at N=350 with balanced references is **16.0%**.

That 78.2% is a **per-case Wilson endpoint and therefore an iid-only
diagnostic** — this arm has two clusters, so it is not a defensible design lower
bound. It shows only that sizing on the point estimate assumes a quantity the
corpus does not pin down; a real design bound needs a cluster-aware estimate the
corpus cannot currently supply.

## B's inference scope

Complete-case analysis is **potentially selected on measurement difficulty**: the
cases B drops are exactly the ones the instrument found hard, and nothing
justifies assuming the detector behaves the same on them. So a B rate describes
the **scoreable subpopulation**, not the randomized frame.

The preregistration must pick one resolution:

1. **Define the target population before sampling** as sites that pass
   detector-input screening — making B a target-population estimate for a
   narrower, explicitly stated population; or
2. **Publish B as descriptive** scoreable-subpopulation evidence and let C carry
   the target-population claim through its bounds.

This is recorded as `inferenceScope` on the policy object and asserted by a test,
so it cannot be quietly dropped.

## What the evidence supports

- **B recovers 27 genuinely usable historical runs** in the arm.
- Unrelated-family losses should not censor CNAME.
- Six arm predictions are indeterminate from incomplete request inputs.
- Bare-load-only screening is insufficient; screening must measure
  **detector-input readiness** without reading prediction values.

It does **not** support B as a target-population claim without resolution (1),
nor any statement that C clears at a given N.

## Reducing the sizing circularity

**Which rate binds varies by operating point and by missing-reference
composition** — `sensitivity` in most rows here, `precision` when the missing
rows are all reference-absent, `falseNegativeRate` at the smaller Ns. An earlier
draft asserted precision binds everywhere; that was an artifact of adding a
half-range to a half-width rather than enveloping.

What is stable is that the binding class is whichever is smallest, and
`predictedDetected` depends on the detector's own recall, which is unknown until
a study runs. That is reducible rather than circular:

- Estimate **predicted-positive prevalence** on a **disjoint development pool**
  under the exact arm, exclude that pool from the confirmatory frame, and size
  from a conservative lower confidence bound.
- **Reference prevalence** still requires an independent labeled pilot or a
  preregistered minimum operating point. It cannot come from the scanner.

## Not settled here

- Reference availability, which is an independent-reviewer question.
- Whether the 10-host lookup cap (`MAX_CNAME_LOOKUPS` in the historical
  [scanner](../../lib/scanner.ts)) should become a bounded work queue. It fired
  once in the arm (`cname-uncloaking: partial(evidence-cap-reached) = 1`), so it
  is not currently a yield problem, but cap-exceeded must publish as "no
  measurement", never "not detected".
- The representative stratified study that must follow the enriched
  instrument-validation study before any broader claim.

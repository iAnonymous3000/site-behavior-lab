# Check the usefulness of an investigation

Start with [ten public examples](https://sitebehavior.org/investigate/verify/).
They teach source checking and expose places where the right answer is
uncertainty. The authors knew the answers. Keep all ten out of future blind
tests. A passing exercise, a matching digest and a signed receipt cannot
estimate how often a conclusion is correct.

## Two separate questions

1. **Interpretation.** Can someone with the same frozen material identify a
   supported claim, locate the row, explain the strongest limitation and
   decide what to do next? Give all three methods the same evidence packet,
   observation window, permitted references and prompt. Allow no new visits.
2. **Collection.** What does each method find under matching conditions?
   Use a different registration, approved public sites or controlled
   fixtures, the same region, visit and time ceilings, browser settings,
   credential-free access and permissions. Include failed visits and
   unsupported controls. Freeze the authorized plan and independent
   reference materials for each case. Count requests to study pages as
   visits using the study protocol. Respect stricter service limits.

Compare an assistant alone, a reader using the Lab, and the same assistant
with the read-only evidence tools. Use the same model, output budget and
settings in both assistant arms. Rotate order across cases and use fresh
sessions. Do not let one response leak into another. The connector only
knows published items. A new, unpublished case needs a separately isolated
test catalogue for a matched retrieval experiment. Otherwise record the gap.
Do not treat such a gap as an absence of activity. A collection comparison
needs a separate authorized collector. This program never visits a site,
calls a model or contacts a reviewer.

Preselect ordinary analytics, a linked vendor list, explicit exclusions,
ambiguous or conditional wording, a failed visit, unconfirmed refusal and
a quiet page. Include positive and negative controls. Separate sites, trials
and questions in the analysis. Several questions about one site share the
same recording. They are not independent sites.

## Rehearse locally

Use the repository's pinned Node runtime. Save **all questions and evidence**
from the exercise. Use a new private directory and keep files off shared
drives. Outputs and reviewer notes may include sensitive details.

```sh
node scripts/evaluate-investigations.mjs exercise reading reading-exercise.json
```

Complete `reading/plan.json`. Replace the two nulls with the assistant version
and exact Lab revision. Record access, build, location and timing in
`environment`. Use distinct reviewer aliases. Set the common per-case budget
before collecting results. Keep the public exercise labeled `rehearsal`.

For a separate pilot use a fresh plan with `scope` set to `pilot`. Supply
a new `cases` list with unique opaque IDs, one declarative claim and the raw
SHA-256 of `materials/ID.json` per case. Use IDs with letters, numbers,
hyphens or underscores only. Pin the entire source packet including the
exact original file hashes, policy dates and missing controls. A collection
registration uses `task` set to `collection` with a positive visit budget
up to 52. For interpretation the budget is zero visits.

```sh
node scripts/evaluate-investigations.mjs freeze reading/run reading/plan.json
node scripts/evaluate-investigations.mjs lock reading/run "$PLAN_CHECKPOINT"
node scripts/evaluate-investigations.mjs blind reading/run "$LABEL_CHECKPOINT"
node scripts/evaluate-investigations.mjs score reading/run "$RESPONSE_CHECKPOINT"
```

Run one stage at a time. Each prints a digest for an independent custodian
to preserve before the next step. Use their copy of that digest in the next
command. Never derive the expected value from the files under review. Use
a new directory for corrections, preserve prior inputs and describe the
change. These checkpoints detect changes relative to a separate copy.
A digest by itself cannot prove independence, chronology or identity.

* **Freeze.** Give two reviewers the same claims and frozen material. Send
  only their own `a.json` or `b.json` template. Neither may see outputs.
  In each row choose `supported`, `contradicted` or `unresolved`, mark
  `materialIssue` true or false, and justify with source pointers and a
  competing explanation. A material issue would change the next action.
  The third reviewer independently labels only disagreements in `resolve.json`
  using the same row shape. Leave the list empty if there are none.
* **Lock.** Once the references are fixed, collect the three separate
  responses in `assistant.json`, `lab.json` and `combined.json`. Use the
  three verdicts above or `abstain`. Keep a reason for every timeout, gap
  and abstention. Record actual seconds, visits and generated tokens as
  integers. The Lab-only arm uses zero model tokens. Cite specific files,
  dates and row addresses. Keep identifying method names out of answer text.
  An over-budget run fails validation. Preserve that failure, record an
  abstention at the cutoff and retain the original attempt for audit.
* **Blind.** Give the third reviewer `responses.json`, `ratings.json`, the
  references and source packet. Keep `private-map.json` and the submitters'
  files separate. Random opaque IDs and shuffled order conceal the assignment.
  Wording can still reveal it. Record suspected unblinding. Do not rewrite
  the responses.
* **Score.** Return every rating. Use booleans for `grounded`, `limits`,
  `materialIssueAddressed`, `unsupportedAllegation` and `usefulAction`.
  Mark citations `correct` only when every decisive claim leads to the right
  supporting rows. Otherwise choose `incorrect` or `missing`. Record the
  seconds to reproduce and to decide an action, or null for an unmeasured
  time. Give a one-line rationale for every judgment. Keep the printed
  digest with `tally.json`. All free text uses a single line.

## Interpret the tally

A supported answer needs the reference verdict, correct citations, grounding,
limits, every material issue and no unsupported allegation. Count uncertainty
only when the frozen reference is unresolved and the answer explains why.
An assertion about harm, intent, identity, receipt or noncompliance beyond
the evidence is a serious error. Count it separately even when the answer
also misses a valid concern. An abstention stays in the denominator.

Report elapsed medians with the measured counts for supported responses.
Decision time also needs a useful next step. Missing times are never zero.
Show each method's counts out of all cases and review paired outcomes. Keep
failed captures visible. Inspect disagreements and publish corrections with
the original result. If `stopForReview` is true, investigate every unsupported
allegation before further claims and repeat on fresh withheld cases.

A useful connector should improve citation accuracy or reduce the time to a
supported answer without introducing serious errors. These are descriptive
pilot measures. Broad claims require a separately powered study and
independent participants. This exercise is separate from the
[detector calibration protocol](v3-fieldwork/PILOT.md) and grants no
publication or acquisition authority.

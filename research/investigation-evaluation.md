# Check the usefulness of an investigation

Start with [ten public examples](https://sitebehavior.org/investigate/verify/).
They teach source checking and expose places where the right answer is
uncertainty. The authors knew the answers. Keep all ten out of future blind
tests. A passing exercise, a matching digest and a signed receipt cannot
estimate how often a conclusion is correct.

## Reproduce a public timing finding from the original file

This is a worked example. Download the [December 19 CDC source](https://github.com/iAnonymous3000/site-behavior-lab/raw/428fb9a9130b360108ce1e53db4ebf87a5c89d58/public/v3/reports/20261219-48409f498a79a5c9b2f1eb91688c86cc.json)
as `cdc.json`. Verify its SHA-256 independently against the
[manifest at that revision](https://github.com/iAnonymous3000/site-behavior-lab/blob/428fb9a9130b360108ce1e53db4ebf87a5c89d58/public/v3/manifest.json).
Before opening the review, find the first POST to the Google Analytics
collection path. Check which phase was active when each request began.
The following offline check uses Python 3 and no Lab software.

```sh
python3 - cdc.json <<'PY'
import hashlib, json, pathlib, sys

source = pathlib.Path(sys.argv[1]).read_bytes()
pin = "7465eb15ef8398ffe935f303ee4dc96b95e02629357a93f110c546864fa82964"
if hashlib.sha256(source).hexdigest() != pin:
    raise SystemExit("This is not the reviewed source file.")
visit = json.loads(source)["leadArm"]
if visit["loadOutcome"] != "ok" or visit["probes"]["network"] != {"status": "complete"}:
    raise SystemExit("Check coverage before interpreting order.")
completed = [p["name"] for p in visit["phases"] if p["status"] == "completed"]
if completed.index("passive-load") >= completed.index("scroll-interaction"):
    raise SystemExit("The recorded phases do not support this order.")
for i, row in enumerate(visit["network"]):
    if row["url"] != "https://www.google-analytics.com/g/collect" or row["method"] != "POST":
        continue
    if row["shields"]["blocked"] or row.get("fromServiceWorker"):
        continue
    print(i, row["status"], row["phase"])
PY
```

Each line gives the zero-based row, HTTP status and phase. Row 48
was recorded in passive load, row 51 in the scroll phase. Both had
204 responses. Only the first was recorded before scrolling. This build
used [different clock origins](../docs/limitations.md#filtering-and-network-coverage-in-v333)
for requests and phases. Subtracting their offsets cannot establish an
exact delay. Neither response proves retention, and the second phase
label cannot establish that scrolling caused the request. A second implementation checking the
same file cannot substitute for an independent participant.

## First-time reader and outside reproduction study

Use fresh, withheld cases and a frozen interpretation registration below.
Give first-time readers the same starting screen, time limit and instructions.
Before showing any explanation, ask each reader to locate the relevant visit,
state one supported conclusion, cite its row, name a competing explanation or
measurement gap and identify a useful next check. Include a failed visit and
a notice with a relevant linked exception. Ask what information would leave
the device before anyone presses a live control. No new visits are needed.

Pre-register the number of readers, accessibility accommodations, tasks and
success criterion. Count each recruited reader once for comprehension.
Require a correct verdict with cited evidence and the key limitation on
every assigned task, with no unsupported allegation. Report the numerator,
total recruited, incomplete attempts, errors by task, assistance and time
to the first independently located row. Report accessibility problems
separately. Keep the per-claim, per-method tally below separate from the
per-reader result. Never exclude a stalled reader to improve the rate.

Give a separate reviewer just the original consented files, trusted hashes,
the claim and its measurement definition. Withhold our derived reports,
expected row numbers and answer key. Ask for their file hashes, calculation,
verdict, limits and discrepancies before revealing the review. Record a
disagreement even if the answer changes later. Publish only consented
aggregate counts and redacted methods. No external reviewer has completed
this study as part of the controlled rehearsal.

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
sessions. Do not let one response leak into another. The remote connector
only knows published items. For a private reading test use the same
consented original in all arms. Give the first reader the unaltered JSON,
the second the Lab viewer and the third the [local read-only connector](../docs/private-evidence.md)
with cited disclosure for just that file. All receive the same permitted
references. Record page and token limits, tool output allowance and the
time required to find and check citations. Use identical model settings
and total context and completion limits across the two assistant arms.
Do not let the assistant-only arm retrieve the Lab's calculated answers.

A collection comparison
needs a separate authorized collector. This program never visits a site,
calls a model or contacts a reviewer.

Preselect ordinary analytics, a linked vendor list, explicit exclusions,
ambiguous or conditional wording, a failed visit, unconfirmed refusal and
a quiet page. Include positive and negative controls. Separate sites, trials
and questions in the analysis. Several questions about one site share the
same recording. They are not independent sites.

## Replay the saved receiver observations offline

Download [protocol 7](https://sitebehavior.org/verification/receiver-2026-12-25.json.gz),
[protocol 8](https://sitebehavior.org/verification/receiver-2026-12-26.json.gz),
[protocol 9 core](https://sitebehavior.org/verification/receiver-2026-12-26-v9.json.gz),
[protocol 9 extensions](https://sitebehavior.org/verification/receiver-2026-12-26-v9-extensions.json.gz),
[protocol 11 core](https://sitebehavior.org/verification/receiver-2026-12-27-v11.json.gz)
and [protocol 11 extensions](https://sitebehavior.org/verification/receiver-2026-12-27-v11-extensions.json.gz)
or use the files under `public/verification`. All contain controlled
loopback results. Even when the test data names a real provider, that
provider received no test visit. No reviewer identity or personal study
is included. Never use these development recordings as held-out cases.

Inspect the [standalone Python reader](../scripts/verify-receiver-samples.py).
It needs no packages and makes no requests. From a checkout run

```sh
python3 -I -S scripts/verify-receiver-samples.py public/verification
```

For a manual check, decompress each file as JSON. For each entry in
`scenarios`, the unmodified compact JSON of `study` in file order, with
UTF-8 characters and no trailing newline, has the SHA-256 in
`receiver.studySha256`. Enumerate `study.evidence.discovery[].visit` then
`study.evidence.profiles[].visits[]` starting at one. Compare each with
the corresponding item in `receiver.rows`. In the `contexts` scenario at
visits 4 and 5, a server count of one and no successful `page_view` request
in the December 25 record gives an unknown result. The December 26
record has a 204 response in each. The browser did not identify the sender.

The two December 26 runs use different fixture sources and identical
core evaluator source. [Protocol 9](https://github.com/iAnonymous3000/site-behavior-lab/tree/8c28065b3e9f8c362bd20678a20ec0966a81d106)
has 13 core scenarios with 254 visits, 181 positive count matches, 1,851
matching zeros, 324 header checks and 96 comparison groups. The four
extensions are a separate recount of 59 visits with 54 positive and 438
zero matches, 112 header checks and 26 groups. The partial-fields case
adds Clarity and Zaraz counters to the usual eight. The other three cover
a frame, shadow root and directory. All 17 synthetic studies were included.
There are no private case files or coordinator records in these downloads.
Run `python3 -IS scripts/verify-receiver-samples.test.py` to exercise
the rejection checks. A replay only describes the named recorded build.

The December 27 repeat uses [protocol 11](https://github.com/iAnonymous3000/site-behavior-lab/tree/9e4a10fb15e8822ebe4c62630cd0bf863b6cf01b).
Read the [core counts](v3-fieldwork/controlled-online-2026-12-27-v11.json)
and [extension counts](v3-fieldwork/controlled-online-2026-12-27-v11-extensions.json)
separately. The same 17 scenarios produced 313 visits. The fixture source
changed. Compare the selected totals and the individual visit records
before attributing any difference to a version. The 313 visits test a
fixed set of observations. Most of the counts are matching zeros.

Three additional [review controls](../public/verification/review-controls-v11.json)
exercise the changed measurements. These 31 visits are outside the 313.
Check the two notices against the served text and saved counts, and
the request fields against the five inputs per visit. The receiver sent
36 responses with HTTP 204 and nine with HTTP 503. Each error response
must remain unconfirmed in the field table. Absence of a recorded success
does not establish that the receiver never received the request. All
nine opaque bodies must remain partial. The [earlier policy examples](../public/verification/policy-examples-v10.json)
have a separate digest and remain available.

```sh
python3 -IS scripts/verify-receiver-samples.py --review 67288e1adc8809ed3adfeff7a076ecd2d36f651dbaed3c69d974c96471aa2b2b public/verification
python3 -IS scripts/verify-receiver-samples.py --policy 507bd75457980b1ea88107f1ab436ae9b7d620849c1ebb9fe78d4fd298f2967e public/verification
```

The verifier groups selected events directly from the raw visit records.
The separate [reader test](../lib/v3-validation-results.test.ts) compares
the Lab’s displayed counts with the same receiver evidence. Shared visit
ordinals and operator-controlled fixtures limit the independence of both
checks. A digest protects exact bytes only when checked against a trusted
copy. These exercises cannot authenticate their own acquisition.

## Run the controlled receiver exercise

Use a fresh private directory, the pinned Node toolchain, OpenSSL and the
project's Chromium. The observations below come from a loopback server.
The names in the requests are fixture labels. No test visit goes to those
websites. Run the commands from the repository root. The full timed run can
take about an hour.

```sh
set -e
umask 077
node node_modules/typescript/bin/tsc -p tsconfig.test.json
mkdir receiver
export SBL_RECEIVER_COUNTS=1
node scripts/rehearse-online-investigation.mjs receiver/standard.json
for variant in repeat continued notice events-only contexts variable quiet denied unconfirmed banner cookieyes complianz
do
  node scripts/rehearse-online-investigation.mjs "receiver/$variant.json" "--$variant"
done
node scripts/rehearse-investigation-evaluation.mjs rehearsal receiver
for variant in frame-banner shadow-banner partial-fields directory passages fictional parameters
do
  node scripts/rehearse-online-investigation.mjs "receiver/$variant.json" "--$variant"
done
```

The exercise matches eight selected request counts per visit with counters
from the receiving TLS socket. It also compares header flags on usable
homepage requests. The extra receiver file contains only fixed counters
and the hash of the corresponding study. The coordinator rehearsal uses
the 13 core files. The second loop produces four extension studies and
three review controls. Keep coordinator files private.

For the December 27 version 11 recording, use the [capture commit](https://github.com/iAnonymous3000/site-behavior-lab/tree/9e4a10fb15e8822ebe4c62630cd0bf863b6cf01b)
in a separate checkout. Compare the fixture file digest with
`totals.fixtureSha256` in each compressed archive and `fixtureSha256`
in the review index. The parameter study records status counts when
the receiver finishes sending each response. New timestamps, request
positions and timings may differ across runs.
A common visit ordinal comes from the driver. These checks are not an
independent audit of the driver or an accuracy estimate for outside sites.

The [December 25 receiver totals](v3-fieldwork/controlled-online-2026-12-25.json)
come from 13 controlled scenarios in Chromium 161. Across 254 visits, 179
route counts agreed on a positive number and 1,851 agreed on zero. The
remaining two were missed page views. The receiver saw 63 page views in
total and the browser trace contained 61. The 324 header checks and 96
comparisons of collection counts agreed. A different observed event can
still establish collection even when a page view is missing.

The [December 26 replay](v3-fieldwork/controlled-online-2026-12-26.json)
at [65e60672](https://github.com/iAnonymous3000/site-behavior-lab/tree/65e60672f96836d98c57f13d7da2a3d021744bb4)
uses version 8 and the same Chromium build. All 181 nonzero and 1,851 zero
route counts agreed across the 254 visits. The receiver totals by route
were unchanged. The trace recorded all 63 page views. The 324 header
checks and 96 collection comparisons also agreed. The fixture and
evaluator digests changed between runs. Neither run tests unselected
routes, other sites or whether an investigator understood the evidence.

The `contexts` page deliberately sends a page view from a dedicated
worker on each full DNT visit. The receiver must record both. Version 7
missed both and left the page-view metric unknown. Version 8 must show
both responses using each browser request's own evidence. The fixture
knows the sender, but the report cannot attribute it to a specific worker.
The test fails if either request disappears, its sender is overstated,
its delivered headers are wrong or the comparison drops either visit.
Compare the new
`rehearsal/receiver-totals.json` with the recorded totals. Keep the rest
of the rehearsal private.

`materials/` holds originals named by random case ID. `training/` has blank
forms. `masked/` holds the questions, scripted references, shuffled outputs
and a blank rating form. Keep `coordinator/`, the mapping, labels, receiver
files, `plan.json` and `rehearsal.json` separate from a reviewer. The program
also runs all four handoffs with scripted reference disagreements, answers,
ratings and abstentions. Zeros in the time and token columns are placeholders.
There are no real participants, independent ratings, model calls or paid runs.

## Prepare a separate blind study

Create two empty registrations. They cannot be frozen until you complete
the fields, supply the authorized evidence materials and set the budgets.
Neither command contacts anyone or visits a website.

```sh
node scripts/evaluate-investigations.mjs pilot reading-pilot interpretation
node scripts/evaluate-investigations.mjs pilot collection-pilot collection
```

Before involving anyone, name a custodian, two independent reference
readers and an adjudicator. Keep contacts, approvals and any method key
outside the packets. Freeze a dated recruitment and exclusion rule before
selecting unfamiliar cases. Exclude development fixtures and any public
practice, worked example or training case. Record the approved origin,
owner, authorized interaction types and expiry privately. Never turn a
training packet into a pilot by changing a label.

The pilot template uses `sbl-evaluation/3`. Give each claim a unique
opaque `id` and all claims about one site the same opaque `site` alias.
Use a full 40-character Lab commit ID. Fill the recruitment, exclusion
and stopping rules in `design`. Before freezing, put a nonempty JSON
object in `protocol.json` beside the plan. It should record the sampling
rule, allowed tasks, authorization references, presentation order policy,
test conditions, budgets, deviations and independent review procedure.
Keep contact details, credentials and legal documents outside it. Record
the SHA-256 of those exact bytes in `design.protocolSha256`. The program
checks the bytes at each stage. The custodian must verify the contents,
dates, permissions and independence.

At freeze, the program screens pilot materials for known practice packet
markers, references to the reviewed or indexed reports, recorded Mozilla
examples and loopback exercises. One identical source file cannot represent
two sites. The same claim on the same bytes cannot count twice. The check
cannot detect every transformation, earlier example, repeated recording or
case already seen by a reviewer. Inspect the selections independently.
Earlier frozen registrations can still be replayed with their existing
checkpoints. Start every new pilot with the current template.

The custodian keeps `private-order.json` with the plan. It rotates the
methods in order of first appearance of each site, balancing each position
over three sites and covering all six orders over six. Freeze the list
before any method starts. Follow the assigned order even when an earlier
site fails. The tool rechecks the assignment but cannot observe execution.
Use a fresh session per method and a second person for any transfer.
For interpretation, keep each study's bytes identical across methods.
For collection, freeze the maximum starts and allowed checks as well as
the independent reference, retain server-side counters when the owner
permits them and count every attempted visit. Keep the two tallies apart.
Document deviations and any masking failure even if it favors the Lab.
A power calculation, a held-out sample and external reviewers are required
before generalizing beyond the reviewed material.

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
  time. In versions 2 and 3, record `suspectedUnblinding` as true
  or false and explain any suspected method leak. The response checkpoint
  now binds the exact shuffled order. Older version 1 forms remain readable
  without this field or order check. Give a one-line rationale for every
  judgment. Keep the printed
  digest with `tally.json`. All free text uses a single line.

## Interpret the tally

A supported answer needs the reference verdict, correct citations, grounding,
limits, every material issue and no unsupported allegation. Count uncertainty
only when the frozen reference is unresolved and the answer explains why.
An assertion about harm, intent, identity, receipt or noncompliance beyond
the evidence is a serious error. Count it separately even when the answer
also misses a valid concern. An abstention stays in the denominator.

Version 3 also reports the site count, claims per site and how many sites had
supported answers to every claim, with paired gains and losses by site.
A site with several claims has more ways to miss one. Report the number
of claims per site and never treat individual claims as independent sites.
The reference review separates differences over verdicts and materiality.
These can overlap. Show how many disputed claims remained unresolved
after adjudication and how many references were unresolved overall.

Report elapsed medians with the measured counts for supported responses.
The paired counts compare the combined method with each other method per
claim. Report both directions, including cases where the combined method
lost a supported answer. Report overclaims on unresolved references,
unsupported allegations, wrong verdicts and suspected unblinding separately.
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

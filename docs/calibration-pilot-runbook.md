# CNAME prevalence-pilot runbook

> **Collection remains stopped.** The [manual producer](../.github/workflows/calibration-v4-pilot-commitment.yml)
> is available for a future approved study. Neither historical pilot qualifies.
> [Issue 229](https://github.com/iAnonymous3000/site-behavior-lab/issues/229)
> remains open until the first real commitment and authenticated retrieval
> have been verified.

## Reference input under review, December 2026

**Do not start or resume collection with the old frame.** The earlier
[AdGuard list](https://github.com/AdguardTeam/cname-trackers/blob/d2ef7cb2f6af6db657d3bd23bab21f78cb1d4771/README.md)
describes disguised names. This study matches third-party destinations.
The approved policy, its protocol, and the historical input digests below
remain evidence of the original design. `cname-reference@3` refuses the
old snapshot. Earlier worksheets belong with their original tools.

The [proposed definition](cname-destination-proposal.json) uses
[AdGuard's original trackers](https://raw.githubusercontent.com/AdguardTeam/cname-trackers/d2ef7cb2f6af6db657d3bd23bab21f78cb1d4771/data/combined_original_trackers.txt)
from the same commit. Its SHA-256 is
`e2d0e4cade538a07a6cc485b8c0585a31850b6a7f3194dd649d0c85a1ed850e1`.
The reader recognizes this exact rule file and checks three known targets
and one unrelated domain offline. The 93 rules define the scope of any
future result. A nonmatch says nothing about trackers outside that scope.

The ceremony tests regenerate the proposal from the existing protocol and
suffix list. The proposed policy SHA-256 is
`b9ca22a3276d13f9b1843ad16e47bcf77ac2fd1248f1c9f3604e12cff207fef3`
and the disposition SHA-256 is
`5a1cfc73456126be3d815c517f15b3aff2fb52e582bc1eaa64ed73b335e869c0`.
Both await [named human review](calibration-censoring-policy-decision.md).
A future run needs approved inputs, a new study and frame, and resolution
of the collection hold below. The October identifiers and commands
are retained for historical interpretation only.

### Before inviting reviewers

Approve the exact new policy and disposition through the human decision
process. Select and record an authorized collection revision, derive a new
disjoint universe with current development exclusions and retain the
preregistration and permissions privately where appropriate. Complete the
first round before seeing any pilot labels. Keep the candidate file and
round outside the repository.

From that study's checkout, run the following offline with the new pilot ID
and two private file paths. Save the output in a new file. Never overwrite a
previous receipt.

```sh
node scripts/calibration-v4-pilot-preflight.mjs --prepare "$PILOT_ID" "$POOL" "$ROUND_ONE"
```

Compare the inputs, digest, lost rows, valid-load ceiling and all possible
present counts against the [design](reliability-sweep-cluster-design.md).
Record the dated result there and commit the reviewed aggregate as
`calibration/<pilot-id>/round-one-ceiling.json` on main. An empty band
stops the study. Keep all sites, observations, reviewer assignments and
unsealed worksheets out of that aggregate. A second operator can rerun
the derivation privately and compare bytes. The public check cannot prove
the completeness or origin of unshared files.

The manual workflow checks the pinned destination policy, named approval,
published aggregate, collection revision and carrier on the exact main
commit. It recomputes the band and rebuilds the frame before reading
the reviewer commit as data. The reviewer branch is never checked out.
It accepts one sealed submission for either role per run. The close step
still needs two independent reviewers and a different blind tiebreaker.
Verify role separation, authorization and key custody before dispatch.
Workflow success alone establishes none of those facts.

## Restarted study (2026-10): this identity supersedes the 2026-08 one

> **Collection stopped.** The October attempt on `7e761290` stopped at
> case 1,364 and used an older CNAME measurement. The
> [restart record](reliability-sweep-cluster-design.md) identifies the
> missing build decision and the prior sample overlap. No replacement
> collection build has been selected here.

On 2026-10-02 the owner restarted the step-5 reliability sweep. The 2026-08
universe admitted seven development-visited frame domains, because its
builder never read several repository surfaces that record visits; commit
505c3019 fixed the exclusion set (docs/reliability-sweep-cluster-design.md,
"Development exclusion"). A corrected exclusion set changes the partition
seed, so the restart is a new study with a freshly drawn pilot, never an
edit of the 2026-08 one:

- universe studyId: `cname-uncloaking-2026-10`; pilot studyId:
  `cname-uncloaking-2026-10-prevalence-pilot`
- pilot set: calibration/cname-uncloaking-2026-10-prevalence-pilot/pilot-set.json
  (100 cases, sha256
  `06dd74369c4b3092dff23f67b2b2cda51f0bad37c0552344334592e0f97f6c55`),
  bound by pilotSetSha256 inside universe-provenance.json in the same
  directory (sha256
  `2eab6ea4732cee93a601118781fd3313744699e666a9e6da4e8635e5d4674102`)
- built from the tree at 505c3019 with the same pinned sources as 2026-08
  (Tranco N2Q7W; ercexpo us-news-domains v2.0.0 at
  61505468f330000f15494ed302e0d1d719895b83): 2,375 domains after the
  category intersection, 20 excluded, frame 2,355 = 2,255 pool + 100 pilot.
  The pool's candidate set (sha256
  `bc4a846142a92ca8018a87ccfd2f41684c52cbbc76eb5c7d9916f0ff553e7d80`)
  stays outside the repository, as in 2026-08. The partition seed hashes
  the WHOLE derived exclusion list (183 domains, sha256
  `1c22b3d71c5da0d14da7fbc2257e3387bbd8c548b2904304594fc0a61cf89ee7`
  under tldts 7.4.16), not only the 20 that hit the frame, so a rebuild
  reproduces these bytes only from a tree whose derived list has exactly
  that digest. Any recorded domain added or removed anywhere, news or not,
  or a different tldts, changes the seed and the pilot.

No ceremony step has run for this study: no sealing keypair, no carrier K,
no frame F, no labels. Every command below names the 2026-10 study. The
2026-08 pilot set and provenance stay committed as the historical record
and are not used ("Historical: the 2026-08 identity", at the end). The
sweep that sizes this study restarts too: its preregistration amendment,
collection SHA, and feasibility gate are in
docs/reliability-sweep-cluster-design.md, "Restart (2026-10-02)". The
August round-1 feasibility figures do not bind this study.

## The procedure

The complete operator procedure for the 100-site prevalence pilot, in
order, with what refuses if a step is skipped. Study identity:

- studyId: `cname-uncloaking-2026-10-prevalence-pilot`
- detector: `cname-uncloaking`
- protocol: `independent-labeling-protocol@1`, exact bytes
  docs/calibration-prereg-drafts/labeling-protocol.md, sha256
  `d292f4608bfaf67256bfba0cfdb5e6d1f65ded98941e06c93a8cdf749e0c564f`
  (pinned inside the approved policy artifact; do not edit the file)
- pilot set: calibration/cname-uncloaking-2026-10-prevalence-pilot/pilot-set.json
  (100 cases, sha256
  `06dd74369c4b3092dff23f67b2b2cda51f0bad37c0552344334592e0f97f6c55`,
  bound by pilotSetSha256 inside
  universe-provenance.json in the same directory)
- shared classification definitions (from the approved artifact; every
  reviewer and the tiebreaker MUST use exactly these bytes):
  - tracker definition: AdGuard cname-trackers
    `combined_disguised_trackers_justdomains.txt` at commit
    `d2ef7cb2f6af6db657d3bd23bab21f78cb1d4771`,
    sha256 `cd0f8ab54229dced42f7613f99951be527c582ab9ef8f74a35a70c3a55d8c648`
    <https://raw.githubusercontent.com/AdguardTeam/cname-trackers/d2ef7cb2f6af6db657d3bd23bab21f78cb1d4771/data/combined_disguised_trackers_justdomains.txt>
  - public suffix list at commit
    `e8c9a2b2b2856b6449999dd0ec0d118f364ed0cd`, sha256
    `df6306ec61971424ad259757b399911f4d414486629a5a00e299a2b6c7957089`
    <https://raw.githubusercontent.com/publicsuffix/list/e8c9a2b2b2856b6449999dd0ec0d118f364ed0cd/public_suffix_list.dat>

  These two URLs are the "definition snapshots" step 4 tells the operator to
  send. They are commit-pinned, not branch tips: fetching either project's
  HEAD produces different bytes and the instrument refuses them by digest.

Building a frame, producing or sealing a batch, creating commitments,
closing, revealing and sizing each check the policy approval in that
checkout's `RELEASE_READINESS.json`. The carrier commands check the approval
at the carrier commit. The commitment fetch, `frame-tasks check` and
`calibration:cname-reference` do not check current approval.

## 0. What each participant needs

**Reviewers label and seal with a git clone and Node, nothing else.** The
frame producer, the reference instrument, the reviewer-batch producer, and
the seal CLI all run from a bare checkout with no `npm ci` and no `dist/`,
because every gate on that path is a committed-bytes check. If one of them
ever fails with "build dist/schema", that is a defect in the tool, not a step
a reviewer is missing. Committing the sealed envelope needs one more thing:
write access to this repository, to push one branch and dispatch one
workflow, from `gh` or the repository's Actions tab. The workflow does its
own install on GitHub.

**The operator, for steps 5 and 6, works from a development checkout**
(`npm ci && npm run build:schema`). Close, reveal and both carrier commands
after close recompute the commitment set identity through the compiled
canonical JSON module. Step 7 sizing and carrier checks before close work
without it.

When preparing a new study, build the universe from a checkout containing
earlier pilot records. Confirm the exclusion summary includes each previous
CNAME pilot with a labeling authorization, review record or resolved labels.
This includes infeasible studies. An exact rebuild uses its original study
ID and revision so it cannot exclude itself.

## 1. One-use sealing keypair (operator)

Keep key custody separate from review. Anyone who generates or holds the
private key is ineligible to label or break ties. Record the custodian and
reviewers in the private session log before distributing tasks.

```bash
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 \
  -out /secure/offline/pilot-label-reveal-private.pem
openssl pkey -in /secure/offline/pilot-label-reveal-private.pem -pubout \
  -out calibration/cname-uncloaking-2026-10-prevalence-pilot/label-sealing-public-key.pem
```

Before staging the file, compare its complete contents with the public
export. Stop on any discrepancy and keep the private key off the checkout.

```bash
set -euo pipefail
PUB=calibration/cname-uncloaking-2026-10-prevalence-pilot/label-sealing-public-key.pem
openssl pkey -in /secure/offline/pilot-label-reveal-private.pem -pubout | cmp -s - "$PUB"
```

Commit ONLY the public half. `.gitignore` ignores `*.pem` with a single
exception for `calibration/*/label-sealing-public-key.pem`, so the public key
commits normally and a stray private key in the same directory still cannot:
rehearsing this step is how we learned that `git add -A` had been skipping the
public key in silence. The private key never enters the repository,
any cloud sync, or any machine other than the offline reveal machine. The
keyId every tool checks is the sha256 of the public key's SPKI DER
(`calibrationLabelPublicKeyIdentity`).

## 2. The two commits, and why there are two

A frame binds `candidateCommit` into `frame-tasks.json` and into every
`tasks/<caseId>.json`. A commit that contained those files could therefore
only be named by bytes that already contain its own sha: one commit cannot
be both the input to the frame and the place the frame lives. The ceremony
has two commits, and they are not interchangeable:

- **K, the input carrier.** The commit that lands `pilot-set.json`,
  `universe-provenance.json`, and `label-sealing-public-key.pem`, and NO
  frame files. K is the identity every batch, envelope, authorization, and
  resolved artifact binds. For this pilot `candidateCommit` means K: a
  prevalence pilot has no acquisition and no frozen scanner candidate, so
  the field names the commit whose bytes the frame was derived from,
  which is the only freeze a pilot has.
- **F, the frame freeze.** The later commit that lands `frame-tasks.json`,
  `tasks/`, and `pilot-carrier.txt` (one line: K's sha). F is what
  reviewers check out. `pilot-carrier.txt` is a record of the derivation,
  never a checkout target.

Read K from `origin/main` AFTER its PR merges. This repository
rebase-merges, so the sha on your branch is not the sha that lands, and a
frame bound to a branch sha binds a commit no reviewer can fetch:

```bash
git fetch origin
git log origin/main -1 --format=%H     # K, once the key PR has merged
```

The claim that F's frame really derives from K is checked, not asserted:

```bash
npm run calibration:v4-pilot-carrier-check -- \
  --study-dir calibration/cname-uncloaking-2026-10-prevalence-pilot
```

It extracts K's tree, runs K's OWN frame producer against K's pilot set and
protocol bytes, and requires the result to equal the committed frame byte
for byte; it also requires K to carry no frame files, to have landed on
`origin/main`, and the pilot set, provenance, and key to be unchanged
since. Running the carrier's own producer, rather than reassembling its
arguments in the checker, keeps the build recipe in one place and fixes
which code the derivation claims: the code as it stood at K.

**Run the carrier check manually** with full history and a current
`origin/main` before requesting review of F and again before dispatch.
The manual workflow repeats this check against its exact main revision.
Routine CI checks the checkout for missing frame and carrier files. It cannot
establish that K landed or that K reproduces the committed frame. Run
`npm run calibration:pilot-carrier-gate` to check all frozen pilots and
their later artifacts. A result of `no committed pilot frames` means that
no carrier was verified.

**What the gate establishes, and what it does not.** It proves the frame
derives from its carrier, and that each later artifact NAMES the one before
it: the authorization names this frame, this carrier, and the committed
sealing key; the resolved labels name that authorization's commitment set and
exactly the frame's cases; the sizing names those labels. It does not prove
that key custody and review were separate. No tool checks that separation.
It also cannot establish that
the label VALUES came out of the sealed envelopes, because no ciphertext is
committed and the reveal is where that is established. The gate checks the
reviewer counts, roles, distinct logins, chronology and unique source, envelope
and ciphertext commitments in the authorization. Checking the identities
against the producer runs and the digests against the actual envelopes still
requires the original records. Run the separate sizing check to verify the
arithmetic and swept pool.

Both carrier commands require a clean study directory. Check the committed
revision again in a clean checkout if any local files differ, including
untracked files. A dirty checkout says nothing about the carrier. When
sizing exists, read the recorded feasibility verdict. A successful binding
check can include an infeasible sizing outcome, which stops the study.

If the gate goes red after F has merged, read WHICH refusal fired before
doing anything, because the remedies are not interchangeable:

- **A failure to read the repository** (the message says so, and carries what
  git or tar reported) is an environment problem. Fix the environment and
  re-run. It is not a finding about the carrier and no artifact is in doubt.
- **A sizing refusal** means the artifact does not NAME the frame, carrier, or
  resolved labels committed beside it. Sizing is a pure derivation over
  committed evidence and nothing is sealed to it, so re-run step 7 and commit
  what it produces.
- **A carrier, frame, authorization, or resolved-labels refusal** is the
  serious case. Do not rewrite history: main is protected, and the frame is
  what reviewers may already hold. Retire that carrier, land a fresh K,
  rebuild the frame from it, and freeze a new F. Nothing sealed under the
  retired frame may be used, because its identity is the thing in question.

## 3. Frame-task generation (operator, from a clean checkout of K)

```bash
git fetch origin && git checkout <K>
npm run calibration:v4-frame-tasks -- build \
  --study-id cname-uncloaking-2026-10-prevalence-pilot \
  --detector cname-uncloaking \
  --candidate-commit <K> \
  --protocol-id independent-labeling-protocol@1 \
  --protocol-file docs/calibration-prereg-drafts/labeling-protocol.md \
  --cases calibration/cname-uncloaking-2026-10-prevalence-pilot/pilot-set.json \
  --output-root calibration/cname-uncloaking-2026-10-prevalence-pilot
```

Refuses while the decision is pending, if the detector were held, or if
the protocol file's digest disagrees with the approved artifact. The frame
freezes the protocol digest and the shared definition pins; `check` mode
re-verifies every task byte. Open the F PR with `frame-tasks.json`,
`tasks/`, and `pilot-carrier.txt` containing exactly K's sha and a
trailing newline; run the carrier check from step 2 before requesting
review.

## 4. Reviewer dispatch (two labelers, one blind tiebreaker)

Before dispatch, confirm each reviewer agrees to publish their GitHub login,
votes, capture digests and digests of provenance text for every case. This
includes the blind tiebreaker's unused votes. Keep the captures, worksheet,
personal details and source notes private. Stop if anyone declines.

Verify both labelers and the blind tiebreaker have never generated or held
the reveal key. Stop on overlap and restart with independent reviewers.

Precondition: the restarted round 1's feasibility band is already recorded
on main in docs/reliability-sweep-cluster-design.md ("Restart
(2026-10-02)"). Dispatching earlier would let a pilot label exist before
the gate it is judged against.

For a future approved run, reviewers work from a clean checkout of the
frame freeze **F** and verify the approved source digests for that frame.
Use a dedicated desktop test profile on an authorized test network. Disable
browser and network content and tracker blocking for the test, leave GPC off
and make no consent choice. Keep personal browsing separate from this setup.
Export one HAR per case, named `<caseId>.har`, into a private directory
containing only those captures.

The reader follows the assigned document and recorded redirects. A missing
hop, failed navigation, different final site, or successful asset alone cannot
establish a subject load. A missing name (NXDOMAIN), loop, resolver error or
hop limit cannot establish absence. A name with no CNAME data ends a chain.
Unusable candidate names appear by zero-based HAR entry position only.
Review these gaps before labeling. Keep HARs and worksheets private.

This is not hypothetical: in the superseded 2026-08 pilot set, `philly.com`
answered on `www.inquirer.com` and `cbslocal.com` on `www.cbsnews.com`
when this runbook was first written. Re-capture
if the cause was your browser or your network. If the subject genuinely
serves another domain now, tell the operator: replacing a case is a decision
about the study's universe, and it changes the pilot set, its digest, and
therefore the carrier. It is never a label a reviewer may supply.

```bash
git fetch origin && git checkout <F>

# Historical example only. Use the approved replacement frame and its
# matching destinations file and digest before beginning a new study.
shasum -a 256 downloaded-trackers.txt downloaded-psl.dat

npm run calibration:cname-reference -- \
  --study-id cname-uncloaking-2026-10-prevalence-pilot \
  --cases calibration/cname-uncloaking-2026-10-prevalence-pilot/pilot-set.json \
  --har-dir <their-har-dir> \
  --frame-tasks calibration/cname-uncloaking-2026-10-prevalence-pilot/frame-tasks.json \
  --tracker-source downloaded-trackers.txt \
  --tracker-source-sha256 <approved-destination-sha256> \
  --public-suffix-source downloaded-psl.dat \
  --public-suffix-sha256 df6306ec61971424ad259757b399911f4d414486629a5a00e299a2b6c7957089 \
  --resolver <their-resolver-ip> --out worksheet.json

# Review the worksheet: read the recorded chains, re-run any verifyCommand
# you want to check, and record per-case decisions in decisions.json as
# [{"caseId": "...", "value": "present|absent|uncertain"}].
#
# A positive label needs a matching link recorded in a chain. Absence
# requires complete coverage with every candidate resolved and no match.
# Use uncertain if the evidence is incomplete or disputed. A fresh DNS
# lookup may differ by location or time. The A query can show later links
# missing from a CNAME query. Preserve the original worksheet. A new match
# needs its own recorded worksheet before you can label it present.
npm run calibration:v4-reviewer-batch -- \
  --worksheet worksheet.json \
  --frame-tasks calibration/cname-uncloaking-2026-10-prevalence-pilot/frame-tasks.json \
  --tasks-dir calibration/cname-uncloaking-2026-10-prevalence-pilot/tasks \
  --role labeler --actor <their-github-login> \
  [--decisions decisions.json] --out batch.json

npm run calibration:v4-seal-label-batch -- \
  --role labeler --actor <their-github-login> \
  --public-key calibration/cname-uncloaking-2026-10-prevalence-pilot/label-sealing-public-key.pem \
  --frame-tasks calibration/cname-uncloaking-2026-10-prevalence-pilot/frame-tasks.json \
  --tasks-dir calibration/cname-uncloaking-2026-10-prevalence-pilot/tasks \
  --input batch.json --output sealed-envelope.json
```

The tiebreaker follows the same procedure with `--role tiebreaker`.
Each reviewer sees their own worksheet, evidence and answers. Keep other
reviewers' answers hidden. Share only the sealed envelopes. Keep worksheets,
HARs and decision files private after reveal as well.

### Commit the sealed envelope (each reviewer, on GitHub)

A sealed envelope on a reviewer's machine is not evidence yet. Each reviewer
turns theirs into one authenticated commitment by dispatching the hosted
`Calibration v4 Pilot Commitment` workflow
(`.github/workflows/calibration-v4-pilot-commitment.yml`) themselves, signed in
as the login they sealed under. The workflow reads the frame, its tasks,
`pilot-carrier.txt`, the sealing public key, and the approval from main as it
stands at dispatch, never from the reviewer's commit. The reviewer's commit
supplies only the sealed envelope, which the producer reads as the Git blob at
that commit and path and never opens. It refuses a dispatch made on someone
else's behalf, a dispatcher who is not the envelope's reviewer, a role the
envelope does not carry, a carrier record that disagrees with the committed
frame, a task byte that drifted, and a study that is not a prevalence pilot.

Commit `sealed-envelope.json` alone on a branch cut from F and push it to this
repository. The workflow resolves `source_ref` inside its own clone of this
repository, so a commit that exists only in a fork cannot be found.
Dispatching needs write access to the repository, and so does the push. Then
dispatch from main:

Only use the new approved pilot ID. Both historical studies are refused.
The source branch and its filenames are public. Commit only the sealed
envelope, using the generic filename below.

```bash
git switch -c pilot-envelope-<their-github-login>
git add sealed-envelope.json
git commit -m "Seal one pilot label batch"
git push origin HEAD
gh workflow run calibration-v4-pilot-commitment.yml --ref main \
  -f role=labeler \
  -f study_id="$PILOT_ID" \
  -f source_ref="$(git rev-parse HEAD)" \
  -f source_path=sealed-envelope.json
```

The tiebreaker dispatches with `-f role=tiebreaker`. When the run succeeds, its
summary prints five values: role, run id, run attempt, artifact id, and
artifact digest. Send those five to the operator; they are the reviewer's
coordinates. If the run is re-run, report its latest attempt: the fetch reads
the run as GitHub reports it at fetch time, so an earlier attempt's coordinates
are refused. The artifact holds ciphertext and authenticated run metadata
only.

## 5. Close (operator, after all three commitments exist)

Nothing in steps 5 to 8 has yet run against a real reviewer commitment, and
the commitment workflow has never run on GitHub. The ceremony test
(scripts/calibration-v4-pilot-ceremony.test.mjs) runs every command from
sealing to sizing, through a stubbed GitHub API.

Collect the reviewers' coordinates into one file: a JSON array with one object
per reviewer, holding exactly these five fields, the ids and the attempt as
JSON integers and the digest as 64 lowercase hex characters:

```text
[
  { "role": "labeler", "runId": <run id>, "runAttempt": <run attempt>,
    "artifactId": <artifact id>, "archiveSha256": "<artifact digest>" },
  ...
]
```

Then fetch the records, signed in to `gh` with read access to this
repository's Actions:

```bash
git fetch origin
npm run calibration:v4-fetch-commitments -- \
  --study-dir calibration/cname-uncloaking-2026-10-prevalence-pilot \
  --coordinates coordinates.json \
  --out-dir <fetched-records-dir>
```

The fetch re-reads each run and its artifact through the GitHub API and
downloads the archive. It refuses a run that is not one successful,
non-delegated dispatch of the pilot workflow from main; an artifact whose
name, id, digest, or owning run disagrees with the coordinates; a producer
commit older than F or absent from `origin/main`; an F that is not on
`origin/main`; a record bound to another carrier or sealing key; a repeated
run, artifact, or digest; and two commitments from one actor. It writes one
record per reviewer into `--out-dir`, which must not exist yet. Write the
coordinates file once and keep it: the order of its entries names the record
files, and the record files' order is what the close freezes.

Then close:

```bash
npm run calibration:v4-pilot-close -- \
  --frame-tasks calibration/cname-uncloaking-2026-10-prevalence-pilot/frame-tasks.json \
  --commitments-dir <fetched-records-dir> \
  --public-key calibration/cname-uncloaking-2026-10-prevalence-pilot/label-sealing-public-key.pem \
  --out calibration/cname-uncloaking-2026-10-prevalence-pilot/pilot-labeling-authorization.json
```

The close freezes the labeling-close instant and the authorized commitment
set together, and it is the irreversible step, so it runs the same set
custody the reveal later runs: 2 through 10 distinct labelers, exactly one
blind tiebreaker, distinct actors, unique source, envelope, and ciphertext
commitments, and every commitment before the close. It recomputes each
record's envelope digest and checks each wrapper's keyId against the keyId
inside its own sealed envelope, all without the private key.

**Record filenames are load-bearing.** Records are read in lexicographic
filename order and that becomes the authorized order, so renaming a file
after the close changes the frozen set and the reveal reports it as a
substituted record. The fetch names them; do not rename them.

What the close CANNOT establish is that GitHub really ran the workflow a
record describes. The fetch established that when it wrote the directory, so
close only from a directory `calibration:v4-fetch-commitments` wrote.
Commit the authorization via PR; the repository commit is the anchor the
reveal trusts. After it merges, labeling is closed: later commitments
self-defeat against the authorized set.

## 6. Reveal (operator, offline reveal machine)

On the machine holding the private key, from a verified checkout of the
authorization commit. "Verified" is these three commands, not a feeling:

```bash
git fetch origin && git checkout <authorization-commit>
git status --porcelain            # must print nothing
shasum -a 256 calibration/cname-uncloaking-2026-10-prevalence-pilot/pilot-labeling-authorization.json
```

The digest must equal the one the close printed and the authorization PR
recorded. The reveal cannot check this for you: it reads a file path, and on
the offline machine there is no CI to attest the tree. This is the anchor the
whole reveal rests on, so do it by hand and record that you did.

Then:

```bash
CALIBRATION_LABEL_REVEAL_PRIVATE_KEY="$(cat /secure/offline/pilot-label-reveal-private.pem)" \
npm run calibration:v4-reveal -- \
  --frame-tasks calibration/cname-uncloaking-2026-10-prevalence-pilot/frame-tasks.json \
  --tasks-dir calibration/cname-uncloaking-2026-10-prevalence-pilot/tasks \
  --authorization calibration/cname-uncloaking-2026-10-prevalence-pilot/pilot-labeling-authorization.json \
  --commitments-dir <fetched-records-dir> \
  --out-dir <reveal-out>
```

Key-free custody runs first (frame, tasks, authorization equality,
chronology, and the output destination being free); the key is read only
after all of it passes, and the key you supply must be the key the
authorization was closed under, checked by deriving its identity rather
than by trusting the artifact's own claim. Point `--out-dir` at an empty
directory: reveal writes are create-only, and a directory holding a
previous reveal is refused before the key is read rather than after every
envelope is open. Inspect and commit the following files beside the
authorization. Keep the fetched records, key, raw captures and worksheets
out of Git.

- `pilot-reviews.json` contains primary labels and their manifest rows,
  the blind tiebreaker's votes, and each reviewer's evidence digest.
  Provenance is stored as `sha256:` followed by the digest of the original
  UTF-8 text, without an added newline. Manifest label digests cover the
  public label bytes. A reviewer can check the commitments against their
  private copy.
- `adjudications/<caseId>.json` records each disagreement.
- `resolved-labels.json` carries the authorized commitment set digest
  and resolved cases. It is written last.

Record the printed review and resolution digests separately. The carrier
check replays the votes against the authorized roster and verifies the
adjudication files. A successful replay establishes consistency. Only the
original reveal can check that these votes came from the sealed envelopes.

Review any shared-evidence warning privately before sizing. The reveal
compares evidence digests within each case, including the tiebreaker.
Matching bytes warrant checking whether the reviewers collected their
evidence independently. Different hashes alone cannot establish independence.
Retain the authorized result and document the review separately.

## 7. Sizing and the feasibility gate

```bash
npm run calibration:v4-pilot-sizing -- \
  --resolved-labels <reveal-out>/resolved-labels.json \
  --frame-tasks calibration/cname-uncloaking-2026-10-prevalence-pilot/frame-tasks.json \
  --swept-eligible-pool <rounds-1-2 eligible count> \
  --out calibration/cname-uncloaking-2026-10-prevalence-pilot/pilot-sizing.json
```

N derives through the preregistered uncertainty envelope. The
preregistered early gate is the rule in
docs/reliability-sweep-cluster-design.md ("Restart (2026-10-02)"): the
band of present counts whose zero-uncertain N fits under the restarted
round 1's bare-load-valid count, recorded there before step 4
(necessary-only, zero-uncertain boundary). The August figures are
superseded and do not apply to this study. INFEASIBLE means a larger
universe and fresh sweep rounds. Keep the same rule. FEASIBLE covers the
reference-class floors only. Before choosing a frame size, also account
for prediction-side precision and clustered losses.

The gate is enforced, not merely printed: an INFEASIBLE determination
writes its artifact and then exits non-zero, so no later step runs on it.
`--swept-eligible-pool` is required, because a run that recorded no
determination would otherwise read exactly like a run that passed.

**Check the eligible pool against the sweep receipt.** The sizing command
uses the count you supply. The carrier gate checks which labels the sizing
artifact names. It verifies neither the pool nor the arithmetic. Entering
10,000 instead of 1,000 can make an infeasible pilot appear feasible.
Read the count back against the receipt before committing the artifact
and record its source in the sizing PR. The
claimed-class floor is NOT typed here: it comes from the approved policy
artifact's publication profile (100 for `two-class-accuracy`), and
`--minimum-per-class` is accepted only when it agrees with that pin. A
pilot whose estimate admits no frame size at all is recorded the same way,
with `derivedN: null` and the reason, rather than raised as an error: the
one outcome that stops the study is the outcome it most needs on file.

## 8. Key destruction (operator, after the resolved artifacts are committed)

Before retiring the key, check out the committed evidence in a clean tree.
Compare both committed file digests to the recorded reveal output. Run the
carrier check from step 2 and require the authorization and resolved labels
in its output. Stop on missing evidence, a mismatch or an unresolved
reviewer discrepancy. Retain the private material under its agreed policy
until any discrepancy is resolved.

```bash
shred -u /secure/offline/pilot-label-reveal-private.pem 2>/dev/null || \
  rm -P /secure/offline/pilot-label-reveal-private.pem
```

**What that command does and does not guarantee.** macOS, the operator's
platform, ships no `shred`, so the fallback runs; and `rm -P` overwrites in
place, which APFS's copy-on-write allocator does not honour. On an APFS
volume neither command reliably destroys the bytes, so attesting
"destroyed" on the strength of running them would be a false attestation.
Generate and hold the private key on an encrypted volume for the whole
ceremony (FileVault, or a disk image you create for this pilot), and let
the destruction claim be the one that is true there: the file is removed
and the volume's key is discarded. Record which of the two you did.

Record the destruction instant in the sizing PR's description. The
keypair is one-use: nothing may ever be sealed to it again, and a future
pilot mints a fresh pair.

## Historical: the 2026-08 identity

Superseded on 2026-10-02 and kept only as the record of what was drawn. No
ceremony step ever ran for it: no sealing key, carrier, frame, or label
exists. Nothing above may be run against it.

- studyId: `cname-uncloaking-2026-08-prevalence-pilot` (universe
  `cname-uncloaking-2026-08`)
- pilot set: calibration/cname-uncloaking-2026-08-prevalence-pilot/pilot-set.json
  (100 cases, sha256
  `b1760d060c4022ef9bb6b34c82d1bc404c121160a9956afe1f1606cc7236b3f4`),
  bound by pilotSetSha256 inside universe-provenance.json in the same
  directory (sha256
  `6f67a243648b585c35e799d4d5eab5d61a817542c2496d4398069c9001c7ea62`)
- why superseded: its frame admitted seven development-visited domains, and
  the sweep that would have sized it collected one round on a build whose
  driver failed open (docs/reliability-sweep-cluster-design.md, "Restart
  (2026-10-02)")

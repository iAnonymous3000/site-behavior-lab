# Verify a report

Identify the report format before choosing a command. Work from the
repository root after [installing the pinned dependencies](../CONTRIBUTING.md#development).
Save the original JSON without reformatting it. A PDF or screenshot alone
cannot reproduce its digest.

| Report | What you can check |
|---|---|
| [Live or local v3](#live-or-local-v3) | Internal consistency and, if you have an independent reference, a digest match |
| [Published v3 sample](#published-v3-sample) | A specific report against the matching sample manifest |
| [Historical v1/v2 reports](#historical-v1v2-reports) | Report bytes, provenance sidecar, index and local transparency log |
| [Files in a static build](#what-is-covered) | The exact file path and SHA-256 against a CI manifest attested for a specific commit |

## Live or local v3

For a live share, save the report JSON from `GET /api/v3/reports/:id`
before the deadline shown on the report. Public scanner links expire
within seven days of the scan. [Self-hosted scanners](v3-share-retention.md)
can set a shorter lifetime. Keep the link and report ID private.
For a CLI scan, use the file written by `--save-report`.

```sh
node bin/sbl.mjs verify sbl-report.v3.json
```

The [v3 JSON Schema](../public/schemas/scan-report.v3.schema.json)
describes the current producer's fields. The unversioned schema still
describes v2 revision 2. Some older v3 examples include retired consent
scores and click counts outside the current schema. Use the CLI to
check a historical report against the rules for its scanner version.

The [verifier](../lib/v3/cli/formatters.ts) checks the schema and comparison
claims against the recorded visits. It reapplies redaction and checks that
the canonical digest remains unchanged. This cannot rule out sensitive
data the redactor misses.

- **Raw SHA-256** covers the saved UTF-8 JSON. Whitespace matters.
- **Canonical SHA-256** covers a deterministic serialization of the parsed
  report. Different files can represent the same data.

Add `--expected-sha256` with an independently obtained digest. The verifier
accepts a match against **either** hash. With `--json`, `matchedDigestKind`
identifies `canonical`, `raw`, `both` or `none`. Without a supplied digest
it is `null`. For exact file identity require `raw` or `both`, or use
`shasum -a 256 sbl-report.v3.json`. Supply each reference only once.

Exit `0` means the requested checks passed. Exit `2` means the report or a
reference failed verification. Exit `1` indicates a command or read error,
including a v1 or v2 report passed to this v3 command. For a published
historical report, use `npm run verify:report -- <report-id>`.
Without a trusted reference, a successful check establishes internal
consistency only. Live shares have no per-scan CI attestation.

### Earlier v3 examples

A file can match its published digest and still fail today's verification.
An offline check of the last committed bytes of each of the 191 example
paths through `2a9aecf5` with the verifier at `84532d2a` found:

- Of 76 examples from `sbl-v3.0.0`, 16 passed. In 48, the service lists
  included blocked requests. Recomputing those lists without blocked
  requests reconciled the comparison in memory. In 12 more, capture was
  incomplete. In 32 of the 60 rejected examples, reapplying redaction
  also changed the report.
- Of 115 later examples, 105 passed. In the other 10, reapplying redaction
  changed redirect paths. This check alone cannot establish what the
  paths contained or whether someone was identified.

Keep the original private if redaction changes it. Treat a failed comparison
as unsupported, even if an older scanner's counting rule explains it.
For a separate file identity check, compare the raw SHA-256 with the
manifest from the same commit. Do not edit the report to make it pass.

## Published v3 sample

To check the first report in the [sample manifest](../public/v3/manifest.json)
without contacting the scanned website, run the following.

```sh
report=$(node -p "'public/v3/' + require('./public/v3/manifest.json').reports[0].file")
node bin/sbl.mjs verify "$report" --manifest public/v3/manifest.json
```

The manifest must contain exactly one entry for this report ID. Its
`sha256` must match the raw file. The verifier also checks the supplied
`reportDigest` against the canonical digest and compares the sample's
domain, scan time, filename and byte count. Use files from the same
snapshot. Reformatting a report can break a raw match without changing
its canonical digest.

The PDF prints two canonical hashes. Compare **Public JSON** to `digest`
from verifying the JSON served by `/api/v3/reports/<id>`. **Redacted
source report** identifies the evidence before public projection. They
can differ when an older field or an unsupported comparison is removed.
Local Print HTML identifies the parsed report opened in the viewer. Use
the input file for that check, since a new download can change fields.
Current readers can withhold an unsupported claim without changing the
downloaded sample. In particular, the network omission counts in older
JSON files can include a shared proxy failure more than once. See
[gaps in a v3 recording](limitations.md#gaps-in-a-v3-recording).

A report and manifest from one source can be changed together. To
authenticate the exact files, check each against the
[attested static build](#what-is-covered). The historical transparency
log and provenance sidecars below do not cover the v3 sample.

## Historical v1/v2 reports

This command is for [historical reports](../public/reports/) only.
The example fetches a published report from the static site.

```bash
npm run verify:report -- 20260803-8850a5695425835ae562ece2431a2de6
```

The verifier checks the raw digest against `reports/index.json` and the
canonical digest against the provenance sidecar. It runs the site's managed
reader. All three files come from the same origin.

It also compares the raw and canonical report digests with the transparency log in your
clone (`public/transparency-log.json`). It recomputes the chain and checks
that each stored anchor proof commits to the head it names.

Use the exit status to distinguish the three outcomes.

| Verdict | Exit status | Meaning |
| --- | --- | --- |
| `Verified` | 0 | The checks passed and the local log records these bytes for this ID. |
| `NOT VERIFIED` | 1 | A check failed. For example, the bytes differ from the index, the sidecar or the log, a present index does not list the id, the report is not readable as published, or the log cannot be used. A usage or read error also exits 1. |
| `Consistent` | 2 | The bytes agree with the sidecar and any supplied index. No log entry was available to cross-check because the working directory has no log, or the log does not list this id. Provenance is not established. An altered report with a recomputed sidecar is consistent, so do not treat this status as a pass. |

Exit `0` can include a historical report that was corrected, withdrawn
or removed for privacy. Check the reviewed dispositions and clarifications
before relying on a claim. A missing local ledger means corrections were
not checked. A malformed local ledger stops verification.

Exit `0` does not verify a timestamp against an external witness. Read
the anchor message separately.

- `Anchor named, not checked: anchors[i] in this log names the head at K
  entries, and entry N is beneath it.` The log holds an anchor row over the
  entry. The output says what that row's stored proof is shaped like: an
  OpenTimestamps proof for that head with a Bitcoin attestation, or with only
  a calendar's pending promise. The command reads those bytes and does not
  replay the proof against a calendar or Bitcoin, so this is the log's claim
  and not a witness. Whoever rewrites a log can write the new heads into the
  stored proofs as well, and they read the same here. The output prints the
  `ots` commands that do check a proof. A proof committed while pending stays
  pending in the file, because a committed anchor is never rewritten;
  `ots upgrade` fetches the attestation.
- `No external witness yet.` The entry is after the newest head an anchor
  names, or the log holds no anchor. The log records the bytes, and nothing
  outside the log file bounds when that entry was written.

The command reads one log file. It does not prove that the file is this
project's log, unaltered: that rests on where your clone came from, on Git
history, and on replaying an anchor's proof with `ots`. It refuses a log in
which an anchor's proof does not commit to the head the anchor names, which
catches a careless rewrite and not a careful one.

A full historical report URL may include a section link. The network origin
must match the URL. The default is `https://sitebehavior.org`. To use another
trusted deployment, specify `--origin` with its scheme and host, without a
path. Use `--from <dir>` for offline verification. These options are exclusive. In local mode, save the JSON and provenance
sidecar in the same directory. A missing local `index.json` skips the index
check. See [keeping the evidence](evidence-custody.md).

The command checks the historical report and publication log. To verify
the build separately, follow the steps below with the report path and,
if needed, repeat the file check for its sidecar.

## What is covered

The [CI workflow](../.github/workflows/ci.yml) hashes the static export in
`Build and Static Export`. A separate job, `Attest exact-SHA evidence manifests`,
runs on main without checking out candidate code. Its Sigstore attestation
covers the evidence manifest. That manifest lists files by path and digest
under the `static-pages` artifact.

The same chain can cover a published v3 sample, its manifest, a historical
report or a historical sidecar **if the file appears in that build**.
An unlisted live scan falls outside this chain. A report's scanner build may differ
from the commit that published its bytes.

## Steps

1. Select the published file at the revision being checked. This example
   uses the first v3 sample in your checkout. For the sample manifest use
   `report=public/v3/manifest.json`. For historical files, select a path
   under `public/reports/`. Keep the shell variables across steps.

```bash
export sha=$(git rev-parse HEAD)
export report=$(node -p "'public/v3/' + require('./public/v3/manifest.json').reports[0].file")
shasum -a 256 "$report"
```

2. Use an authenticated GitHub CLI to find a successful main CI run for
   that full commit. Choose a push or manual dispatch. Set `run_id` to the
   matching ID and download its manifest into an empty temporary directory.

```bash
repo=iAnonymous3000/site-behavior-lab
gh api "repos/$repo/actions/workflows/ci.yml/runs?head_sha=$sha&branch=main" \
  --jq '.workflow_runs[] | [.id, .head_sha, .event, .conclusion] | @tsv'
```

```bash
export evidence_dir=$(mktemp -d)
gh run download "${run_id:?Set run_id to the selected CI run ID}" --repo "$repo" --dir "$evidence_dir" \
  --name "exact-sha-static-evidence-$sha"
```

   The workflow requests 90 days of artifact retention. If the manifest is
   no longer available, record the gap. For tagged releases you can also
   compare file digests with the [archived receipt](release-receipts/).
   A local receipt alone cannot replace the attestation check.

3. Verify the signature against the expected repository, workflow, branch
   and commit. These are the [production verifier's constraints](../scripts/production-ci-lib.mjs).
   Stop if verification fails.

```bash
gh attestation verify "$evidence_dir/site-behavior-lab-static-release-evidence.json" \
  --repo "$repo" --signer-workflow "$repo/.github/workflows/ci.yml" \
  --source-ref refs/heads/main --source-digest "$sha" --signer-digest "$sha" \
  --deny-self-hosted-runners
```

4. Require one exact path match and compare the file's SHA-256. Use the
   manifest just verified.

```bash
python3 - <<'EOF'
import hashlib, json, os
from pathlib import Path

report = Path(os.environ["report"])
want = report.relative_to("public").as_posix()
manifest = Path(os.environ["evidence_dir"]) / "site-behavior-lab-static-release-evidence.json"
m = json.loads(manifest.read_text())
if m["source"]["commit"] != os.environ["sha"]:
    raise SystemExit("Unexpected source commit")
matches = []
for artifact in m["artifacts"]:
    if artifact["name"] == "static-pages":
        matches.extend(f for f in artifact["files"] if f["path"] == want)
if len(matches) != 1:
    raise SystemExit(f"Expected one entry for {want}, found {len(matches)}")
digest = hashlib.sha256(report.read_bytes()).hexdigest()
if matches[0]["sha256"] != digest:
    raise SystemExit(f"Digest mismatch for {want}")
print(want, digest)
EOF
```

A match after step 3 ties those file bytes to the selected static build.
It cannot establish that a deployment served them or that the scanner
captured every request.

## A printed copy

A v3 PDF is a rendering of the report. Retain the JSON separately.
The following print behavior applies to the **historical v1/v2 viewer**.

The print carries the evidence, the standing scope
caveat, the approved use boundary, and a footer with the exact wire SHA-256 of
the bytes it renders, plus the historical verification command. It states in its own first
sentence that it is a rendering and that the JSON wire is canonical, because a
printed page is where evidence most easily detaches from its provenance.

On the static site, a print omits interactive controls, request-log filters
and evidence the reader never expanded. Disclosures that were
already rendered print open, but the interactive evidence explorer mounts on
demand, so a print taken without opening it carries the summary and the receipt
rather than the request rows. The page says so on the paper. For a printed
comparison report, the arm shown is named explicitly, since the tables render
one arm and paper cannot switch.

The scanner container additionally serves a printable rendering at
`/reports/<id>/print`, linked from the report's evidence receipt as "Printable
version". It renders disclosures on the server and raises the row caps.
This route exists only on the scanner.

## Verification limits

- **Live reports.** An operator can record a build commit in a report
  without cryptographically binding that scan to a running image.
  [Production monitoring](operations.md#health-checks-and-provider-controls)
  samples deployment health. It cannot authenticate an individual visit.
- **Static builds.** The attestation shows CI built these bytes at this SHA. It does not show that the same run performed the visit: for CI-lane scans an earlier run visited the site and proposed the report, and a later run on main built what is attested.
  The visit time comes from the scanner's clock. Signing published bytes
  cannot validate the time recorded inside them.

### Historical transparency log

- **A log entry outlives the report it names.** The transparency log is
  append-only. The former retention policy removed some report bundles.
  The archive no longer prunes by age or count. To identify logged IDs
  absent from this checkout, compare the log with the published files.

```bash
jq -r '.entries[].reportId' public/transparency-log.json | while read -r id; do
  [ -f "public/reports/$id.json" ] || echo "$id"
done
```

  A 404 alone cannot establish why a report is missing. Check
  `public/corrections.json` for withdrawals and `privacy-superseded` events.
  For a privacy removal, the event names the redacted replacement. Given
  a saved copy of a privacy-superseded report and `--from <dir>`,
  `verify:report` still checks the bytes against the log and the sidecar, says
  which event removed the report and names its copy, and does not count the
  index's silence or the current sanitizer changing the report as failures,
  since those are why it was removed. Log membership is evidence that a
  report was published, never that it still is.
- **Anchors cover a prefix of the log, not all of it.** An OpenTimestamps anchor
  bounds only the entries beneath the head it names. Entries published after the
  newest anchor carry no anchor in the published log until a maintainer
  anchors a later head and commits the result. The workflow that proposed an
  anchor every week, `.github/workflows/anchor-transparency-log.yml`, was
  removed in commit `2bffb6d1`, so anchoring happens only when a maintainer
  runs `npm run transparency:log:anchor` by hand.
- **Timestamp checks.** A verified OpenTimestamps proof with a Bitcoin
  attestation can bound when a log head already existed. Check that
  the selected anchor covers your report's entry. The example uses the
  first anchor.

```bash
jq -r '.anchors[0].proof' public/transparency-log.json | base64 -d > head.ots
ots upgrade head.ots
ots verify -d "$(jq -r '.anchors[0].head' public/transparency-log.json)" head.ots
```

  The `-d` form is required because the proof anchors a digest rather than a
  file on disk; a bare `ots verify head.ots` looks for a file named `head` and
  fails. The final block-header check needs a local Bitcoin node; without one,
  `ots info head.ots` prints the complete operation tree and attestations.
  Both commands were exercised against the committed anchors with the
  reference client (opentimestamps-client 0.7.2).

  A fresh anchor can still be pending. Run
  `npm run transparency:log:anchor:status` to inspect the state recorded
  in each committed proof.

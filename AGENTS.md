# Working on Site Behavior Lab

Site Behavior Lab helps people investigate website privacy. A reader should be
able to trace each finding to a recorded visit, see what the scanner missed
and challenge the interpretation.

Stay within the current assignment. For a read-only review, leave files,
settings and Git state unchanged and do not initiate scans or releases.

Establish the intended behavior, trace the current code and check existing
safeguards. Test assumptions from earlier reviews against current evidence.
Choose the smallest change that solves the whole problem. Preserve unrelated
work. Use the [documentation index](docs/README.md) to find the relevant guide.

## Evidence and measurement

- Distinguish attempted requests from confirmed contact. Keep failed visits,
  skipped checks and partial coverage visible in reports, comparisons and
  exports. Missing evidence cannot establish absence.
- Describe what the visit recorded. Browser observations alone cannot establish
  intent, causation or a legal violation.
- Treat changes to what a visit does, observes or counts as measurement
  changes, even when optimizing for speed. When a v3 scanner change affects
  what is recorded or how reports compare, update
  [`SCANNER_V3_VERSION`](lib/v3/scanner/version.ts),
  test how readers handle older reports and document the effect on comparisons.
  Follow the [toolchain procedure](docs/toolchain-epoch.md) for pinned inputs.
- Preserve published report IDs and their recorded bytes, including historical
  reports outside the corrections ledger and published v3 seeds. Protect pinned
  provenance sidecars. The corrections ledger and transparency log are
  append-only.
- A corrected measurement needs a new ID. A reader fix leaves stored evidence
  unchanged. Follow the
  [historical corrections process](docs/corrections-ledger.md) for reviewed
  replacements, removals and disclosures. Flag conflicting guidance before
  acting. Honor the [compatibility promise](docs/compatibility-promise.md).

## Privacy and scanning

- Prefer local fixtures. Scan only sites the user owns or has permission to
  test, within the authorized scope. Respect refusals and challenges. Even
  against a local app, `npm run test:smoke` requests real visits to
  `sitebehavior.org`. Use the static fixture for offline checks.
  See [SECURITY.md](SECURITY.md#scope-and-acceptable-use).
- Preserve the public scanner's URL checks and guarded proxy. The CLI's
  `--allow-loopback` keeps the proxy and allows only the target's loopback host
  and port.
- Keep secrets, personal data, sensitive URLs and raw cookie or storage values
  out of reports, logs and public issues. Use synthetic test data. Check
  redaction on new storage and export paths. Respect the
  [runtime boundaries](docs/runtime-boundaries.md).

## Verification

- Match checks to the change. For a bug, reproduce it where practical and
  cover relevant failure cases. For performance, compare the same workload
  before and after and verify that evidence and coverage are preserved.
- Follow [local validation](CONTRIBUTING.md#development). CI covers more than
  `npm run check`. For the private investigation workspace or its scanner
  interface, also run
  [`npm run test:investigation:all`](.github/workflows/investigation.yml).
  Static export requires a clean, committed revision.
- Report what you verified, what failed and what remains untested.

## Maintainer workflow

Commit routine changes directly to `main` after local validation. Create a
branch or pull request only when the user requests one or when archiving a
successful, authorized release.

Push or merge only when the assignment authorizes it. Updating `main` either
way can trigger deployment. Production requires the main CI checks,
exact-source attestation, the promotion App and live verification. Preserve
those gates and their evidence for every change, including direct pushes to
`main`. Check [live release proof](RELEASE.md#live-release-proof) before
declaring a rollout complete.

To move work from an existing pull request onto `main`, make a fresh commit. A
reused pull request head SHA brings the PR's cancelled checks with it and
blocks GitHub's required checks on the production candidate.

Commits carry the maintainer's authorship. Credit no AI assistant or model in
commits, pull requests or release text. The
[CI attribution check](scripts/check-commit-attribution.mjs) covers commits only.

## Rollbacks and tagged releases

For a [rollback](RELEASE.md#rollback), revert through a pull request that passes
the required checks. If the assignment does not authorize that branch and
pull request, ask first. Never rewrite published history.

For tags, follow [RELEASE.md](RELEASE.md) and the
[release qualification procedure](docs/v1-release-qualification.md).

After a protected tag succeeds, follow
[After a successful tag](RELEASE.md#after-a-successful-tag).
Use the Archive Release Receipt workflow to open the archive pull request.
Check the generated receipt against the annotated tag, keep its bytes intact,
and commit the release metadata separately on the same branch. Merge only
after the required checks pass. Archiving grants no deployment authority.

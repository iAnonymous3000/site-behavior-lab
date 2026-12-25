# V1 release qualification

V1 lets a user investigate a visit, inspect the recorded evidence and
share conclusions that stay within that evidence.

### Decision history

The named approvals in `RELEASE_READINESS.json` date the original decisions.
The August 2 compatibility promise is preserved at `6b094bef`. The September 6
investigative scope at `bb032ca2` had 16 gates. On November 11 the maintainer
narrowed the scope to nine gates and two research deferrals (`65c548e9`).
The November 26 compatibility update (`9fb380e7`) made v3 the live default
and kept the historical v1/v2 readers. Both changes shipped in 1.0.0.

On December 25, 2026, the maintainer delegated the choice of how to retain
these decisions. We kept the shipped contract because the current readers
still need those compatibility guarantees and the release checks still cover
the same claims. The manifest separates each original approval from the
later revision. Readiness checks the decision history against the original
commits and the shipped source (`fe96bdde`). The scope is identified by the
gates and deferrals, so an editorial change to this guide cannot redefine it.

This maintenance decision records no new personal review of the revised text,
authorizes no release and certifies no uncollected evidence.

`RELEASE_READINESS.json` selects `investigative-v1`. Its complete gate set is
enforced: deleting a gate or changing its kind is a refusal. It has nine
gates. Live public scans default to ScanReport v3 (`POST /api/v3/scan`, served
at `/v3/reports/<id>`); the legacy `POST /api/scan` producer is retired (`410 Gone`),
while the committed historical v1/v2 corpus under `public/reports/` stays
readable and checked by `published-corpus-consistency`. Two research gates
(`detector-calibration` and `aa-repeatability`) are
deferred to 1.1.0 and held by name in `deferredGates`: removing a deferral
record, or restoring one of those gates without the reviewed edit to
`scripts/v1-release-contract.mjs`, is also a refusal. So is a manifest that
names any other gate, live or deferred, including each gate removed on
2026-11-11. The previous
research contract is preserved verbatim in
`docs/release-gate-history/research-program-2026-09-05.json`. Existing research
verifiers and historical reports, schemas, receipts and approvals remain intact.

## What must hold

Decide on eight outcomes. The nine entries in `RELEASE_READINESS.json` are
evidence controls. Some protect the same outcome, and several outcomes also
depend on CI or production. Never average these into a score or trade a failed
check against a passing one.

| Outcome | What would block release | Where to check |
| --- | --- | --- |
| A visit records what happened | A controlled server saw different traffic, an intervention leaked between visits or a retry reused abandoned evidence | Chromium observations, scanner lifecycle and retry tests |
| Comparisons respect uncertainty | Missing coverage becomes zero, a changed condition gets the wrong label, or a partial visit supports a stronger conclusion than its evidence | Bounded V3C suite, independent observations and the signed `formal-verification` report |
| Readers get the same meaning | Reopening, JSON, print, PDF or CLI changes a count, caveat or withheld difference | Chromium smoke test, controlled report acceptance and `compatibility-surface-pinned` |
| Published evidence stays traceable | An old ID acquires new bytes, a correction disappears or a benchmark changes under its reader | Seed history against both baselines, `errata-resolution`, `published-corpus-consistency` and `release-receipt-archive` for earlier tags |
| Privacy and operating limits are explicit | The public disclosure contradicts the scanner, retained data exceeds the stated application lifetime or disabled features are enabled without qualification | Disclosure, redaction and expiry tests, `decisions-approved` and the disabled scope checked by `durable-soak` |
| The exact source is identifiable | CI evidence spans attempts, an unrelated change enters the evidence commit, or the release export differs from the tested bytes | `release-candidate-binding`, signature and manifest checks for the two revisions below |
| The deployed service works | Either deployment lacks a matching readback, the live scan or storage check was deferred, or production has moved | Promotion App, deploy records and completed production health jobs for each revision |
| Only an approved release can be tagged | Stale governance, a missing external digest, an unapproved actor or a missing release App | `release-tag-governance`, protected tag job and final production check |

Run `npm run release:rehearse` with the pinned toolchain, installed dependencies
and Playwright Chromium. It recompiles the tests, so run it separately from
`npm run check` and the formal report. Missing, empty, skipped, unfinished or
failing suites refuse the rehearsal. CI also starts the built application and
runs `npm run test:smoke` separately. Both steps must complete successfully.
Local fixture success cannot select evidence, promote source or authorize a tag.

At approval, review the current provider rate rule for both spellings of the
v3 submission path, report deletion policy, logging, promotion pause and
recovery plan against the public claims. Record gaps explicitly. The automated
contract does not attest these settings. A public ingress preflight checks
configuration without solving a visitor challenge or consuming a scan token.
The monitored scan exercises a separate path. Neither demonstrates general
availability to every visitor.

## Operational protections 1.0 does not verify

Two operator gates were removed from the 1.0 contract on 2026-11-11. They had
been deferred to 1.1.0 the day before. Neither could pass as written: each accepts
only a GitHub-hosted provider capture, no such capture lane exists for either,
and a hand attestation is refused. A gate that cannot pass is not a condition
on a release, so 1.0 states the limit here instead of carrying a record.

- **Independent egress boundary (`egress-backstop`, removed 2026-11-11).** Release 1.0 does not
  verify an egress boundary that is independent of application code. The
  application's own egress guard is the only boundary that exists. A review
  on 2026-11-01 found no documented configuration of the hosting platform, on
  the current plan, that offers an independent one. If the application guard
  fails, nothing that 1.0 verifies
  stops a scan from reaching a private, link-local or metadata address.
- **Log retention (`log-retention`, removed 2026-11-11).** Release 1.0 does not re-verify the
  log-retention window and does not re-capture a redacted log query for the
  candidate. The configured retention and the redaction tests are what exist.
  The dated operator receipts in the runbooks are not release evidence.

Their evidence producers and verifiers remain as operations and research
tooling, and the research contract preserved in
`docs/release-gate-history/research-program-2026-09-05.json` still defines
both gates. A 1.0 evidence carrier that binds a receipt or attestation for
either is refused, and `npm run release:readiness` does not mention them.
Meeting either would need a capture lane first, and `egress-backstop` a
platform boundary as well.

## Provider settings 1.0 does not read back

- **Report storage lifecycle (`r2-lifecycle`, removed 2026-11-11).** Release
  1.0 reads no lifecycle receipt, and a 1.0 evidence carrier that binds one is
  refused. Live v3 reports expire after seven days. The application refuses
  expired reports and separates expiring storage from published seeds.
  Historical v1/v2 age and count rules do not define v3 retention. The
  bucket's eight-day deletion rule in the dated receipt is a separate
  provider setting. Application expiry alone cannot prove physical deletion.
  `.github/workflows/r2-lifecycle-evidence.yml` was kept as an operations
  check, dispatched by hand, and was then removed with the other evidence
  workflows in commit `2bffb6d1`, so no hosted readback runs now. The dated
  receipt at
  `research/ops-receipts/r2-lifecycle-readback.json` remains as a record, and
  `lib/report-store.test.ts` holds the application's retention ceiling below
  the rule that receipt recorded.
- **Provider rate rules (`waf-ceilings`, removed 2026-11-11).** Release 1.0
  reads no WAF receipt and no operator attestation of one, and a 1.0 evidence
  carrier that binds either is refused. The scanner's own admission limits
  are in code and held by its tests. The provider rule is a separate control.
  Check its current scope against `POST /api/v3/scan` and `POST /api/v3/investigate`. Evidence about the
  retired submission and admission routes cannot establish coverage for v3.
  `.github/workflows/waf-ceiling-evidence.yml` was kept as an operations
  check, dispatched by hand, and was then removed with the other evidence
  workflows in commit `2bffb6d1`, so no hosted readback runs now.

## Formal verification suites

Release 1.0 requires the `formal-verification` gate.
[`docs/formal-verification.md`](formal-verification.md) lists what the bounded
suites hold, each claim over a stated domain. The gate requires evidence that
those suites ran at the candidate.

- **The required suites.** The gate's `requiredSuites` in
  `RELEASE_READINESS.json` names the files listed in the
  [formal verification register](formal-verification.md), including the trust
  kernel, historical and v3 evidence, online investigations and the
  private workspace. Each file has minimum counts
  for passing tests and recorded catches. `minimumVariants` counts catches.
  Nine v1/v2 live producer suites retired with `/api/scan`.
  `scripts/v1-release-contract.mjs` pins the same list. Removing the gate,
  changing its kind, dropping an entry or lowering a minimum is a refusal.
  The gate refuses counts below the pinned minimums. Counts alone cannot detect
  a replacement test or prove that the tests cover every relevant behavior.
- **The report.** `npm run release:formal-verification-report -- --output <file>`
  runs each required file alone at a clean commit and writes one canonical
  execution report: for each file, the test runner's counts, its own counts
  of what those leave out, every test by name with its outcome, and every
  catch the harness recorded, with the variant's name, the property the suite
  named and the property that caught it. It writes
  nothing if a test was skipped, left todo, failed, cancelled or failed as
  expected, if a describe block was skipped, left todo or failed as a block,
  or if a minimum was not met. Node counts a test that failed as expected
  as a pass. A failing describe block can leave the failure count at zero.
  The reporter checks both outcomes in the test events.

  Node 24.14.1 and 26.14.0 differed in two fixtures and five unused event
  fields (darwin/arm64, 2026-12-03). The
  [reporter](../scripts/formal-verification-report-lib.mjs) records the
  differences and the earlier container checks. On 2026-12-12, all 52
  reporter tests passed on Node 26.15.0 (darwin/arm64). The 19 fixtures
  that leave the checkout unchanged produced 457 matching events on 26.14.0
  and 26.15.0, excluding durations and stack traces. Exit codes and catch logs
  also matched. Repeat this comparison when the pin moves. `--dry-run`
  judges the same run on a working tree and writes nothing.
- **The binding.** The carrier commits the report and its Sigstore bundle at
  `research/measurement-candidate/site-behavior-lab-formal-verification-report.json`
  and `research/measurement-candidate/formal-verification-report.bundle.json`.
  The binding requires both and authenticates the bundle against the report's
  exact bytes, signed by CI on `main` at the candidate commit. The gate then
  requires the report to name the candidate's commit and tree and to meet
  every entry.

CI's `formal-verification` job writes the report for every commit CI tests and keeps it for
90 days as `exact-sha-formal-verification-report-<sha>`. On `main`, the
`attest` job checks that the report names that commit and is in its canonical
bytes, signs it, and keeps the bundle as
`exact-sha-formal-verification-attestation-<sha>`. The producer and the gate
judge a report with one function against one list, so the report of a green
`main` commit meets the gate's content rule. Until a carrier binds a signed
report for a candidate, the gate fails, and `npm run release:readiness` shows
it as failing today.

What a pass does not establish. The report shows that the cited tests ran and
passed at the candidate. It holds no count a suite pins inside a test and no
method. Its catches are lines the harness appended to a log during the run:
the suite's own process writes that log, so the catches are not independent of
the suite, the gate holds only their number and that none names another
property, and a variant caught for two properties counts twice. The report's
counts, outcomes and catches are the producer's signed statement of one run;
the gate re-derives its verdict from them and does not run the suites again.
  The gate does not compare the report's test names with the register's
  citations. Review those references when changing a suite. A pass
adds nothing to what a row of the register claims, and a row claims nothing
outside its stated domain, bounds and axioms.

## Independent observations and their limits

The signed suites include [V3C](formal-verification.md#v3c-comparison-evidence-within-a-v3-report).
Its oracle derives expected differences from synthetic visit plans. It checks
what the report can claim when inputs agree, conflict or lose coverage.

The rehearsal runs `lib/v3-independent-observations.test.ts` with real
Chromium and an independent loopback request log. It covers repeated visits,
fresh storage, mobile conditions, asymmetric GPC responses, capture limits,
a fixed blocking rule, an unavailable engine, consent choices, policy traffic
and incomplete visits. A separate smoke test exercises the saved report and
compares the meaning of controlled observations across browser, JSON, print,
PDF and CLI. These are required CI checks outside the signed suite report.

The fixtures cannot establish current filter list accuracy, behavior on an
arbitrary site, equivalence to a native browser or whether a site honored a
choice. A repeat under controlled conditions cannot estimate population noise.

Release 1.0 has no mode review. The `mode-qualification` gate was removed on
2026-11-11. It asked a named person to review five reports (one visit, the
GPC, blocker and consent comparisons, and an incomplete visit) against
references that the same person had collected. A machine could check that the
reports parsed, that their producer was the candidate and that every cited
byte was bound. It could not check that a reference was independent or true,
and in a project with one maintainer the review was that maintainer's own
sign-off.

So a 1.0 release does not establish that any person compared a report with an
independent reference, for any mode. Consent comparison remains experimental.
A 1.0 evidence carrier may not bind anything under `research/v1-qualification/`:
the binding refuses those paths.

The optional historical reference capture below exercises a different reader.
It is separate from the required v3 CI checks.

## Source and evidence sequence

1. Finish source, release metadata, configuration and compatibility decisions.
   Set `targetRelease` in `RELEASE_READINESS.json` to the exact declared
   patch version. The original `1.0.0-rc.N` candidates target
   `1.0.0`. Patches retain all nine gates, the two research deferrals and
   the `investigative-v1` profile. No patch prereleases are supported.
   Select **C**, a commit on `main` with every required job successful. Keep
   durable jobs, sharding and watches disabled. With deployment approval,
   promote the exact commit using the promotion App. Check both deployments,
   signed container record, Pages readback and full production health result.
   A timeout leaves that check unresolved until a complete run succeeds.
2. Use the container evidence, inventory and formal report with their three
   signature bundles from one successful CI run and attempt for C. Verify each
   signature and the common invocation. Capture fresh governance only after
   the candidate is qualified. The 24-hour window includes the next commit's
   CI, promotion, verification and review. Keep provider operations records
   separate from the binding.
3. Add `research/v1-release-binding.json` in the final evidence carrier **S**.
   It has schema version 1, kind `site-behavior-v1-release-binding`, repository,
   the exact readiness target, C's full `candidateCommit` and `candidateTree`,
   and an `evidence` array of `{category, path, change, sha256}` entries. The verifier
   restricts entries to the fixed evidence paths and checks every C..S commit.
   All evidence is introduced once, and no bound file may be modified after C.
   Code, configuration, existing reports, policies and workflows
   cannot change after C. A source fix requires a new candidate and recollection.
   When a prior carrier exists, remove its six fixed evidence files and
   binding by the new declaration commit. Keep earlier receipts, tags and
   their history. See [Preparing another 1.0 release](../RELEASE.md#preparing-another-10-release).
4. Require a successful main CI run for **S** and, with separate deployment
   approval, promote and verify S as well. Independently verify the binding,
   select its SHA-256 in `RELEASE_MEASUREMENT_BINDING_SHA256` and select the
   fresh receipt in `RELEASE_TAG_GOVERNANCE_RECEIPT_SHA256`. Run
   `npm run release:readiness:check` at S with the selected receipt digest.
5. Rehearse **Cut Release Tag** with the version and exact S, leaving
   `publish` off. It checks the signed CI and deployment evidence for both
   revisions, tests the selected CI export again and recomputes the static
   manifest in a fresh job. It skips signing and the protected tag job.
   Missing or expired artifacts block this path. The tested export has a
   one-day lifetime. Investigate any mismatch before selecting new evidence.
6. Only with explicit publication approval, start a fresh dispatch with
   `publish` on. It repeats verification and signs the receipt. The protected
   tag job then checks the release author, binding, live governance and current
   production tip before creating a tag. See [RELEASE.md](../RELEASE.md) for
   expiry, retries and archival. A rehearsal never substitutes for approval.

The binding holds only at S. The verifier requires the binding to be added in
the commit it is run at, so `npm run release:readiness` on any later commit of
`main` shows the binding gate failing. That is by design, and it is the state
of `main` after a release.

This smaller binding does not feed calibration readers or authorize calibrated
claims. The old `research/measurement-candidate-binding.json` remains the
research programme's separate contract. Its freeze, controlled-runner,
publication, calibration and durable prerequisites are not silently relaxed.

## Benchmarks and research

The existing 50-site per-metric floor still governs whether a benchmark can be
shown. It is not an accuracy threshold or a universal v1 prerequisite. The
`published-corpus-consistency` gate recomputes the historical v1 and v2
corpus through the canonical managed reader and compares every cohort,
denominator, percentile and coverage field. It does not check the separately
published v3 sample. Small or unavailable cohorts are valid when they remain unavailable to
benchmark consumers. Historical data need not be recollected to stay readable.

Formal error-rate calibration and A/A remain a separate 1.1 milestone. Scheduled
research publication and durable activation retain their own qualification
requirements. No additional report redaction or measurement schema revision is
introduced here.

## Evidence for the next patch

The [1.0.0 archive](release-receipts/1.0.0/release-receipt.json) identifies
the completed release. Each patch requires fresh CI evidence, a matching
source binding and new external digest selections. For a `1.0.1` patch,
the declaration, readiness target and binding must all name `1.0.1`.
The release workflow rejects a `1.0.0` binding for that patch, even if its
digest is pinned. CI signs a fresh formal report for the candidate. The
carrier binds that report alongside the container evidence and inventory.

## Collect controlled reference cases (historical `v2/r2` pipeline)

This capture is a tool exercising the historical **`ScanReport v2/r2`** builder
and managed reader (not live `ScanReport v3`), and is not release evidence. No
gate reads its output, and a 1.0 evidence carrier cannot bind it. It checks the
historical `v2/r2` scanner against a server whose request log is recorded
independently of the scanner. The unit suite tests its reference checks on
synthetic reports (`scripts/v1-qualification.test.mjs`) and does not run the
capture itself.

Run `npm run release:qualification:capture -- --output /private/tmp/v1-capture-<unique-name>`
from committed, clean source. The parent directory must exist; the output must
be a new directory outside the checkout. The command recompiles the production
modules, binds their Git commit, and refuses changed source. It never overwrites
an earlier attempt or writes reports into the published corpus.

The controlled server records incoming HTTP requests before seeing any scanner
output. Real Chromium visits five fixed scenarios through the existing explicit
loopback transport seam. The capture checks the server's document status, script
and image delivery, GPC header and page-realm observations, the delivered versus
prevented analytics request, consent choices and scanner-induced input traffic.
The input beacon proves an active probe caused traffic; it does not establish
that typed data was transmitted. The blocking reference uses a reserved example
domain and a generic filter rule, so no third-party analytics server is contacted.

The same run commits each report through the managed filesystem store, reopens
it, compares JSON export with stored bytes, and evaluates presentation meaning.
For the failed document, an explicit non-reassuring load-failure headline is
required. For the single visit, whose cross-site requests all follow the
scanner's typing, the headline must record that every one of them was recorded
during the scanner's typing test. The frozen `blockedByShields` field denotes a filter match in
classification mode; successful aborts are absent from delivered-request rows
and counted in the explicit verification facts. The reference checks those
meanings separately.

Each case retains `report.json` when construction succeeds, `reference.json`,
and `review-evidence.json` when the consumer checks complete. `capture.json`
records every attempted case, contradiction and artifact digest. A failed case
causes a nonzero exit, but its available evidence remains. The capture
approves no reference. Public DNS, TLS,
Cloudflare ingress, R2 and actual browser rendering remain separate validation
obligations. These examples do not establish population accuracy or error rates.


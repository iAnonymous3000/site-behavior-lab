# Planning a v3 measurement study

**No field study has been registered or collected here.** The coverage check
reads the local v3 examples. A separate offline ledger measures variation
across three visits supplied by the operator. The [pilot proposal](PILOT.md)
describes how to test repeatability and detector validation separately. The earlier
[repeatability design](../repeatability-2/PREREGISTRATION.md) specifies a
different instrument. Its assumptions and thresholds do not transfer to v3.

## Reproduce the coverage counts

From the repository root, with the pinned Node version and dependencies
installed, run the following commands together. The output directory is
temporary. The test also runs in the normal unit suite.

```sh
out=$(mktemp -d) &&
node node_modules/typescript/bin/tsc -p research/v3-fieldwork --outDir "$out" &&
NODE_PATH="$PWD/node_modules" node --test "$out/lib/v3-fieldwork.test.js" &&
NODE_PATH="$PWD/node_modules" node "$out/research/v3-fieldwork/coverage.js"
```

The [reader](coverage.ts) checks file bytes, stored report digests, unique
IDs, metadata and baseline summaries. It rejects mixed producer identities
or visit conditions. The output binds the exact manifest and the canonical
JSON pair of producer provenance and baseline conditions. These hashes help
compare runs. They cannot authenticate how a visit was made.

### December 12, 2026 example

The [v1.0.0 manifest](https://github.com/iAnonymous3000/site-behavior-lab/blob/v1.0.0/public/v3/manifest.json)
has SHA-256 `5824312476f4b4d0d3a83d48bfa5408df847ba3ba183b799364fcbc07f8f321b`.
It contains 27 sites with one baseline each, produced by `sbl-v3.5.0` at
`280c2305`. The [acquisition log](../../docs/post-rc1-checks.md#public-examples)
records a 28th target that returned HTTP 403. That attempt is absent from
the published data. Later rotations can change every count below.

| Baseline probe | Complete | Partial | Unavailable | Skipped | Also meets prerequisites |
| --- | ---: | ---: | ---: | ---: | ---: |
| Network | 20 | 7 | 0 | 0 | 20 |
| Typing | 4 | 4 | 0 | 19 | 4 |
| Events | 20 | 7 | 0 | 0 | 20 |
| Consent | 27 | 0 | 0 | 0 | 27 |
| Fingerprinting | 22 | 5 | 0 | 0 | 22 |
| CNAME | 20 | 7 | 0 | 0 | 20 |
| Policy | 17 | 0 | 10 | 0 | 14 |

Probe completion alone can overstate coverage. Three visits with complete
policy probes lacked the network and CNAME coverage needed to compare the
policy with observed contacts. The JSON lists each excluded report ID and
every missing prerequisite. A skipped typing test supplies no evidence of
what would happen if someone typed.

The 54 additional visits changed Shields or GPC. They contribute **zero**
A/A repetitions. The check looks for exactly three distinct, single-visit
reports per site with the same recorded target and destination, then asks
the [production comparison reader](../../lib/v3/runtime/watch-diff.ts)
about all three pairs. Even three comparable pairs share visits. They
cannot establish independent observations or a repeatability rate.

## Rehearse the attempt ledger offline

The [ledger reader](attempt-ledger.ts) accepts local files from a controlled
rehearsal. It never launches a browser. With the build above, run

```sh
NODE_PATH="$PWD/node_modules" node "$out/research/v3-fieldwork/attempt-ledger.js" plan.json ledger.json
```

Before the rehearsal, fix the exact bytes of both plan fields in a JSON
object. `targets` lists one canonical HTTPS homepage per site, in order.
`producerAndConditionsSha256` hashes the canonical JSON array
`[provenance, leadArm.conditions]` expected from the CLI. Keep the original
plan independently. Each target owns three consecutive slots starting at 1.

The ledger has two fields. `planSha256` hashes the entire original plan
file. `attempts` lists the following records in increasing slot order.

| Outcome | Required fields |
| --- | --- |
| Report | `slot`, `reportId`, `sha256` of the exact bytes in `reports/<reportId>.json` beside the ledger |
| Failure | `slot`, `failure` with one of `refused`, `timeout` or `scan-failed` |

Missing slots remain visible. Extra slots, reused reports, non-increasing
scan times and mismatched hashes invalidate the input. Changed conditions,
changed targets and multiple arms exclude the entire triplet. A probe gap
can exclude one family while leaving the others comparable. Inspect the
returned slots and family lists even when the command exits successfully.
The [fixture tests](../../lib/v3-fieldwork.test.ts) exercise these outcomes.
This format cannot prove when the plan was chosen or whether a browser
started fresh. It produces no acceptance verdict.

### Read the network measurements

`networkEligibleSites` counts sites with three usable visits and three
comparable network pairs. Each site retains its slots and exclusion reasons.
An excluded site has `network.metrics` set to `null`, even if two visits
would have been comparable on their own.

For an eligible site, `visits` gives total requests, third-party requests
and distinct third-party domains by slot. Each `ranges` value is the maximum
minus the minimum. The [scanner's counting rules](../../lib/v3/scanner/summary.ts)
include prior third-party redirect contacts and exclude blocked final hops
and service-worker responses.

In `pairs`, `added` and `removed` count registrable domains that changed
between the earlier and later slots. Jaccard similarity is the size of the
intersection divided by the size of the union. Two complete empty sets
score 1 with `bothEmpty: true`. One empty set against a nonempty set scores
0. A visit with no request records cannot qualify. `minimumJaccard` is the
lowest of the three pair scores. Equal counts can hide complete turnover.
The output omits domain names.

## Decisions before collecting new evidence

1. **Separate development and evaluation.** Reserve these examples and the
   [local detector cases](../../lib/v3-detector-evaluation.ts) for development.
   Freeze an independently selected frame, exclusions, target permissions,
   detector definitions, build, runtime, capture limits, network conditions
   and retention plan before visiting a new target.
2. **Keep a complete attempt ledger.** Preassign every visit. Record refusals,
   failed loads, partial probes, missing reference evidence and deviations.
   Never replace failed cases with successful ones. For A/A, preregister
   repetition count, spacing, fresh browser checks, target-level measures,
   minimum coverage and acceptance thresholds. Measure changes in the
   contacted set as well as the count. Preserve the
   [earlier correction](../repeatability/RESULT.md).
3. **Define each calibration claim separately.** The
   [censoring assignments](../measurement-candidate/calibration-censoring-policy-assignments.json)
   call for at least 100 cases per claimed class for two-class consent
   visibility and CNAME accuracy. Even 27 fully labeled visits could not
   meet that floor. Typing uses a synthetic-positive sensitivity protocol.
   Pixel events test conformance to specific endpoint rules. Fingerprinting
   and policy rates remain on hold. Reconcile each proposition with the v3
   producer and fix sample sizes and uncertainty analysis before labeling.
4. **Preserve an independent reference.** Follow the
   [v4 calibration contract](../../docs/calibration-v4-reference-architecture.md)
   for sealed evidence, independent reviewers and a blind tiebreaker.
   [Issue #229](https://github.com/iAnonymous3000/site-behavior-lab/issues/229)
   tracks the hosted commitment pilot. Neither the report contents nor the
   coverage check supply ground truth.

This check emits no release verdict. The
[research evidence requirements](../../docs/research-evidence-model.md)
and separate [1.1 milestones](../../RELEASE_READINESS.json) still apply.

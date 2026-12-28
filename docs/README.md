# Site Behavior Lab documentation

Start with the [quick start](../README.md#quick-start) to verify a report
from a clone without visiting a website. For a new scan, check the
[visit limits](../README.md#limits-you-should-know-before-depending-on-it)
and [privacy notice](https://sitebehavior.org/privacy/) before submitting a URL.

## Read or challenge a finding

For cookie choices and visits beyond a homepage, read the
[action studies and local experiment guide](action-studies.md).

Try the [CDC example with Python alone](../research/investigation-evaluation.md#reproduce-a-public-timing-finding-from-the-original-file).
Check the [validation data](https://sitebehavior.org/agents/validation.json)
for sample sizes, missing evidence and controlled results.
For recent measurements, see [reading a v3.39 visit](limitations.md#reading-a-v339-visit),
[the pixel reference](v3-pixel-reference.md) and
[online investigation versions](online-investigation.md#reading-a-version-11-study).
Use [the local passage checker](private-evidence.md#check-one-statement) to trace a quoted promise to the evidence.

The project release and the report format have separate versions. Release
1.0.0 writes **ScanReport v3**. Choose instructions by the report you have.

| Collection | What to check | How to verify it |
|---|---|---|
| [Online investigation](online-investigation.md) | Conditions, document coverage, refusal readback and the individual requests behind each finding. | Save the JSON and reopen it in [Investigate](https://sitebehavior.org/investigate/) to verify the digest and recompute results in the tab. |
| Live v3 share | Visit conditions, outcome, coverage and the [expiry time](v3-share-retention.md) shown on the report. Anyone with the link can read it until then. | Save the JSON before expiry. [Verify it locally](../README.md#verify-a-report) and compare with a trusted digest if available. |
| Published v3 example | Report ID and snapshot revision. Examples can rotate. | Use the [manifest](../public/v3/manifest.json) from the same revision as the report. |
| Historical v1/v2 directory | The measurement identity recorded at the time, including missing fields. | Check the [index, provenance and transparency log](verify-a-report.md) and the [corrections ledger](corrections-ledger.md). |

For historical v2 reports, read the [current RFC notes](scan-report-v2-notes.md)
before using the frozen specification. Section 9.6 is superseded.

A digest can establish that you have the same bytes. To assess a finding,
check what the visit could observe and what the detector counted. The
[methodology](https://sitebehavior.org/methodology/) explains those limits.
If you dispute a claim, follow the [correction process](https://sitebehavior.org/corrections/).
Use [private reporting](../SECURITY.md) for exposed data or vulnerabilities.

## Work on the project

| Task | Where to start |
|---|---|
| Reproduce a bug or propose a change | [Contributing](../CONTRIBUTING.md), [configuration](configuration.md), [runtime boundaries](runtime-boundaries.md) |
| Compare browser or detector versions | [Toolchain changes](toolchain-epoch.md), [December 26 pin review](toolchain-review-2026-12-26.md), [native Shields comparison](native-shields-differential.md) |
| Assess a verification claim | [Formal claims and assumptions](formal-verification.md), [model checks](../specs/README.md), [build provenance](supply-chain-assurance.md) |
| Review historical performance | [Validation and deployment timings from September 2026](validation-performance.md#measured-bottlenecks) |
| Evaluate a proposed study | [v3 coverage and repeated visits](../research/v3-fieldwork/README.md), [blind review and reproduction](../research/investigation-evaluation.md), [research evidence](research-evidence-model.md), [calibration findings](calibration-findings.md) |
| Review the private workspace | [Offline tests and remaining prerequisites](post-rc1-checks.md#owner-only-workspace). Hosted private capture remains disabled. |

## Run and maintain a service

- [Operations](operations.md) maps the live components and includes
  [single-node setup](operations.md#single-node-deployment). For the reference
  deployment, also read the [Cloudflare guide](deploy-cloudflare-containers.md).
- For a slow first request, use the [corpus benchmark](corpus-startup.md).
  For missing checks, compare the [scheduled runs](operations.md#health-checks-and-provider-controls)
  with the [independent observer](production-health-monitor.md). The
  [provider review](provider-review.md) records what was checked and when.
- Before publishing, follow [release integrity](../RELEASE.md),
  [compatibility](compatibility-promise.md) and [qualification](v1-release-qualification.md).
  Use the [archived receipts](release-receipts/) to check past releases.
  Dated audits, study plans and receipts describe their own revisions.

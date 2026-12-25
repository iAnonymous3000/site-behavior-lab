# Reading the frozen v2 specification

The [approved RFC](scan-report-v2-rfc.md) records the original design and
the published schema errata. The release manifest pins its exact bytes.
Keep later guidance here unless the maintainer approves a new disposition.

## Erratum E2

The [approved erratum](scan-report-v2-rfc.md) is the correction for
release 1.0. Its body still describes the proposal as pending. The
[release decision](../RELEASE_READINESS.json) for `reportRevisionR3`
on August 2, 2026 selected `no-r3-for-1.0`. A third revision was
deferred. The r1 and r2 schema bytes remain frozen.

## Handling published reports

**Superseded guidance in RFC section 9.6.** Do not re-redact published
reports in place. Follow the [current release rules](../RELEASE.md#what-may-change-in-a-committed-report)
and [corrections workflow](corrections-ledger.md#review-workflow).
Preserve published bytes, identifiers, provenance sidecars and Git history.
Report suspected exposures [privately](../SECURITY.md). A reviewed
replacement receives a new ID. Only the documented privacy removal
procedure permits removal of the original from the current tree.

## Reading comparison rows

For the comparison fields in section 6.2, missing environment inputs leave
`compatibility_fingerprint_matched` unknown even when both stored digests
agree. Detector activity is evaluated separately from detector version.
Check the individual evidence families in the linked report.

## Checking a report

The differential tests described in section 10.3 cover selected examples of
required keys, unknown fields, enums, types and numeric bounds in both
revisions. The immutable schemas accept some negative counts and empty
identifiers. A schema pass alone cannot establish a valid report. Use the
runtime validator for full field checks and the report reader for consistency
between fields, derived results and visit identity. Follow the
[verification guide](../README.md#verify-a-report).

# Saved v3 reports on a self-hosted scanner

The public scanner serves a new live share for up to seven days from scan
time with no count cap. A self-hosted scanner can shorten the lifetime or limit the
number of live shares. Set these variables on the Node scanner, or on the
container Worker that passes them to Node.

| Setting | Default | Allowed values |
| --- | --- | --- |
| `SITE_BEHAVIOR_LAB_V3_REPORT_MAX_AGE_DAYS` | `7` | Whole days from `1` through `7`. Each day is 24 hours. |
| `SITE_BEHAVIOR_LAB_V3_REPORT_MAX_COUNT` | Unset, no cap | A positive decimal integer. Unset or clear the variable to remove the cap. |

A scanner with a one-day window and up to 100 live shares would use

```dotenv
SITE_BEHAVIOR_LAB_V3_REPORT_MAX_AGE_DAYS=1
SITE_BEHAVIOR_LAB_V3_REPORT_MAX_COUNT=100
```

Configure all writers together. For a local installation, keep the SQLite
index and blobs on persistent storage. For a cap with R2, all writers must
use the same D1 index. An R2 bucket with a container-local SQLite index
supports age expiry only. A cap requires a complete index. Before enabling
one, preserve the index of existing shares or let any unindexed shares
expire first. With a cap, an unindexed live share cannot be served.

After restarting the scanner, check `GET /api/health` under
`checks.v3ReportStore`. For this example, expect `healthy: true`,
`maxAgeDays: 1` and `maxCount: 100`. An uncapped store reports
`maxCount: null`. The separate `checks.reportStore` policy covers legacy
v1/v2 links. Invalid settings, including a cap with R2 and no D1, disable
new shares and report `share-policy-invalid` on an otherwise healthy
store. Existing indexed shares can still be read and cleaned up.

## What readers see

`POST /api/v3/scan` returns the saved deadline in `expiresAt`. The report
page shows that time in UTC. Changing the policy affects new saves. Each
existing indexed share keeps its recorded deadline. At that instant the
JSON, report page, printable HTML and PDF become unavailable. Readers get
the same response as for a missing report. Downloaded copies can survive.

For new links the deadline is the earlier of the configured window from
the start of saving and seven days from the report's scan time. The
response, index and recovery record use the same instant, even if a
replacement container starts with an empty index.

New saves use UTC timestamps with milliseconds. The index, report readers
and cleanup compare the same instant even when an older timestamp includes
a numeric time-zone offset. An invalid deadline cannot authorize a read or
prove that a report is safe to delete.

The cap counts expiring public and unlisted shares, including unfinished
index writes. The scanner refuses a new share with HTTP 503 when full.
It checks before visiting a site and again when saving. A concurrent save
can take the last slot after the visit begins. Lowering a cap does not
evict earlier shares. Space returns at expiry even if physical deletion
has failed. Pending writes abandoned in a crash can occupy a slot until
their own expiry.

Permanent corpus entries and local CLI archives consume no slots. Published
examples, historical reports and correction records retain their separate
publication and removal rules.

## Storage and cleanup

Keep the blob store private and serve links through the scanner. Do not
cache unlisted responses at a proxy.

New saves first write a version 2 lease that requires the index. A failed
save cannot make its leftover blob readable by itself. Only after the index
commits can an uncapped share acquire a recovery record binding its ID,
report digest and deadline. If that last write cannot be confirmed,
preserve the index and withhold the link. A byte-for-byte readback can
confirm a lost write response.
A lost HTTP response leaves the save outcome unknown to the client. Never
infer deletion from a timeout. Preserve the lease, JSON and committed index
together when migrating. Older version 1 leases retain their original rules.

For an eligible uncapped share with a missing index row, the scanner checks
the stored deadline and the seven-day limit
from scan time, whichever comes first. Only IDs dated before December 12,
2026 UTC can use the old scan-time fallback without a lease. From the
1.0.0 release day onward, losing both the lease and index row makes a share
unavailable. Restore the lease with the JSON when recovering a backup.
A share created under a cap always requires a committed
index row, even if a later configuration removes the cap.

The scanner starts bounded cleanup at startup and after successful saves.
It resumes large backlogs across passes. For a local SQLite index backed
by shared blobs, `v3/retention/lease-position-v1.json` records where to
resume listing leases after an index restart. Losing that position can
delay cleanup. It cannot extend a link or authorize a deletion.

The scanner retries failed deletions on later passes. The time of physical erasure
depends on traffic, storage availability and backlog. Check these separately
when testing in an isolated store.

- Keep `v3/retention/expiring/` leases until cleanup deletes them. They drive
  recovery when a writer loses its index or a rollback fails.
- Cleanup removes cached PDFs under `v3/pdfs/` before the corresponding
  JSON under `v3/reports/`, then removes the lease and index row. A failed
  PDF deletion keeps cleanup state for a retry. New transient PDFs are
  rendered on demand without a persistent cache.
- Keep any storage lifecycle backstop longer than the longest outstanding
  deadline. The [provider review](provider-review.md) recorded eight-day
  rules for report JSON and PDFs. Check the rules on your own bucket and
  account for each object's creation time. Exclude permanent
  evidence from deletion rules and avoid bucket-wide expiry. A shorter
  application window does not shorten an external lifecycle rule.

To verify a policy change, save a harmless test report, confirm the displayed
deadline matches the response, restart the scanner and check that deadline
again. At expiry, test the report page, JSON, PDF and `/pdf?format=html`
separately. Verify deletion in storage after a cleanup pass. A missing link
alone cannot establish that stored copies were erased.

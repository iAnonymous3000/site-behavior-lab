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

For an otherwise ready R2 store, `r2ListProbe` reports `passed` or
`failed`. It checks a signed listing of at most one retention key, with
a 2.5 second deadline. Concurrent requests share the result for up to 30
seconds on success or five seconds on failure. A failure disables the
offer to run a scan. A successful list cannot prove that writes, readback
or deletion work. Verify those separately using the deployment checks.

Read `checks.v3Maintenance.cleanup` alongside `checks.v3Readiness`.
`lastDelete` records the most recent pass with a deletion attempt in this
process. A failed attempt remains visible through idle passes until another
pass with successful deletes, or a process restart. An unobserved result
does not prove delete access. A separate canary checks its own credentials.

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

### Large report pages

The server renders a report from the public projection. When at least 32
requests have the same ordered keys, the page sends the keys once and a
column of values for each. The browser reconstructs the original rows
before displaying them. The page rejects truncated columns.
Mixed shapes travel as rows. This saves page bytes without another fetch
for a private link. Storage, the JSON download and its digest are unchanged.

A local test of the December 19 NPR and WebMD examples compared the
production build at `f6d22825` with only this transport change. In Chromium,
use a fresh 390 × 830 mobile context with cache disabled, 4× CPU slowdown,
150 ms latency and 200,000 download bytes per second. Click Cookies on the
first animation frame after the tab appears. Stop once its panel exists
and the tab is selected. Alternate builds in the order B A A B A B B A
(B uses columns). The four-run medians per build were:

| Saved example | Encoded HTML bytes, before → after | Click to selected panel, before → after |
| --- | ---: | ---: |
| NPR | 152,932 → 124,973 | 2,792 → 2,608 ms |
| WebMD | 147,059 → 120,088 | 2,781 → 2,625 ms |

Scripts grew by 295 encoded bytes on both pages. An early click still
waited over two seconds. These controlled observations do not predict
timing on a physical phone or in a deployed region.

## Short expiry exercise

Compile with the pinned toolchain. The local command uses a new temporary
directory and no network. The second mode requires a deliberately configured
R2 store and permission to list, read, write and delete synthetic objects.
It performs real storage operations and can incur provider charges.

```sh
node node_modules/typescript/bin/tsc -p tsconfig.test.json
node scripts/rehearse-share-expiry.mjs --local
# Only for an authorized, private R2 bucket
node scripts/rehearse-share-expiry.mjs --r2
```

The [exercise](../scripts/rehearse-share-expiry.mjs) uses a random
`health/retention-test/` subdirectory. It checks for an empty prefix and
limits deletion to keys it attempted to create there. It uses an isolated
SQLite index and a second empty index. R2 mode sets a two-minute deadline
only on this synthetic record. Allow it to finish and check for a final
empty listing. If interrupted, inspect only the test prefix before cleaning
up the synthetic keys. Never use this command to expire an existing share.

The [December observation](provider-review.md#synthetic-share-expiry-on-december-27-2026)
used the same exercise with an API relay and a 130-second deadline.
Public unlisted URLs, real document generation, scheduled cleanup and
provider lifecycle rules require separate evidence.

## Storage and cleanup

Keep the blob store private and serve links through the scanner. Do not
cache unlisted responses at a proxy.

A save intended for public listing first creates an unlisted index entry.
A capped save promotes the entry only after the index acknowledges it.
An uncapped save also needs a matching completion lease before promotion.
If the promotion response is lost, the writer preserves the committed
objects so that an already listed report remains readable.

A capped save requires a committed index. New uncapped saves start with a
pending version 2 lease. Both indexed and unindexed readers withhold the
report until the writer replaces that lease with a record binding the ID,
digest and deadline. An interrupted final write leaves the index available
for cleanup. A matching readback can confirm a lost write response. If the
outcome remains uncertain the scanner withholds the link. During rollout,
older readers can still honor their own committed index. Earlier version 2
leases that require the index have no separate pending state.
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

The first v3 request that opens the store after startup starts bounded
cleanup. Health checks alone do not open it. Successful saves also request
a pass. An open server checks every ten minutes without a new save. A stopped
or suspended container resumes when the store reopens. Each pass processes at
most 100 reports per pass and resumes large backlogs across passes.
A single pass has a budget of 384 object operations, including the shared
checkpoint, and a 25-second abort signal. It inventories cached PDFs only
when needed. An already running pass in the same process is shared.
For a local SQLite index backed
by shared blobs, `v3/retention/lease-position-v1.json` records where to
resume listing leases after an index restart. Losing that position can
delay cleanup. It cannot extend a link or authorize a deletion.

The optional D1 index timestamps new capacity reservations. After one hour,
a sweep can release a stale reservation only if its unfinished lease and
index entry still agree. At most four claims run per pass. Later passes
resume from the saved position. Cleanup leaves report bytes and leases
for their actual expiry. Older reservations with no reliable start time
retain their original deadline. A successful cleanup of a retired sample
records completion without removing the tombstone that prevents fallback.

The scanner retries failed deletions on later passes. The time of physical erasure
depends on traffic, storage availability and backlog. Check these separately
when testing in an isolated store.

- Keep `v3/retention/expiring/` leases until cleanup deletes them. They drive
  recovery when a writer loses its index or a rollback fails.
- Cleanup removes cached PDFs under `v3/pdfs/` before the corresponding
  JSON under `v3/reports/`, then removes the lease and index row. A failed
  PDF deletion keeps cleanup state for a retry. New transient PDFs are
  rendered on demand without a persistent cache.
- A permanent report's PDF response uses `x-sbl-pdf-source` to indicate
  what served this request. A hit can be `filesystem-cache`, `r2-cache`
  or `cache` for a store with an ambiguous origin. Fresh renders identify
  the renderer. A cache hit alone cannot identify the original renderer.
- Keep any storage lifecycle backstop longer than the longest outstanding
  deadline. The [provider review](provider-review.md) recorded eight-day
  rules for report JSON and PDFs. Check the rules on your own bucket and
  account for each object's creation time. Exclude permanent
  evidence from deletion rules and avoid bucket-wide expiry. A shorter
  application window does not shorten an external lifecycle rule.

Local SQLite uses secure deletion for new changes. Expiry is a serving
and application cleanup boundary. Old database pages, journals, write-ahead
logs, backups or filesystem snapshots can retain site names, page addresses
and report IDs. Protect those copies and apply a retention policy to them.

If health reports `sqlite-unreadable` or `sqlite-corrupt`, stop the scanner,
check access and free space, and restore the index from a known good backup.
Preserve the original database and matching journal files during recovery.
An empty database cannot recover all private links from stored blobs.

## Moving permanent evidence

Permanent R2 saves need D1 or a retained SQLite volume. They have no recovery
lease, so replacing a container-local index can lose the link while keeping
the bytes.

New permanent corpus objects and corrections use
`v3/corpus/reports/<id>.<digest>.json`. Bundled examples still have a
manifest-verified file in the application. Hydration moves older indexed
digest keys in the current manifest to the permanent prefix. If a stale
mutable copy already exists, a corrected cache copy can remain under
`v3/reports/` while older readers finish. A finite deadline always wins.
Readers verify the report ID and digest at either location.

For the bucket named `site-behavior-lab-reports` only, run
`npm run ops:r2-lifecycle` with [read access](deploy-cloudflare-containers.md).
The account comes from the environment. Setting another bucket name makes
the command refuse. For a different bucket, run
[`npx wrangler r2 bucket lifecycle list <bucket>`](https://developers.cloudflare.com/workers/wrangler/commands/r2/#r2-bucket-lifecycle-list)
with your bucket name and compare each rule manually.

Require one enabled age-based deletion rule of at least eight days for
each of `reports/`, `v3/reports/` and `v3/pdfs/`. Reject any other
enabled deletion rule overlapping those prefixes, including child and
bucket-wide rules. Reject deletion rules touching `v3/corpus/`, `v3/meta/`
or `v3/retention/`. The command exit status and version 3 receipts cover
both policies. Older receipts alone cannot establish these conditions.

Inventory older operator-published objects against their authoritative
index before their original backstop. For records outside the active
manifest, verify corpus visibility, a null deadline, ID and canonical
digest before copying the exact bytes to the new digest key. Verify the
readback and update the matching index pointer before draining old readers.
Preserve the index backup. Never infer permanence from a filename, a missing
lease or an empty replacement index. Reconcile unknown objects against
publication and withdrawal records first.

To verify a policy change, save a harmless test report, confirm the displayed
deadline matches the response, restart the scanner and check that deadline
again. At expiry, test the report page, JSON, PDF and `/pdf?format=html`
separately. Verify deletion in storage after a cleanup pass. A missing link
alone cannot establish that stored copies were erased.

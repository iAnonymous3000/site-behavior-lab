# Keeping a report you intend to rely on

Save the original JSON, its SHA-256 and the retrieval time together. Record
the source URL privately. Keep any printed copy or PDF alongside the JSON.
A matching hash can show that your copy has stayed unchanged. Authenticating
who published it requires separate evidence.

## Live and published v3 reports

- **Live share.** Save the JSON from `GET /api/v3/reports/:id` on the
  scanner before the link expires. Keep the unlisted ID and URL private.
  A CLI scan can save the file directly with `--save-report sbl-report.v3.json`.
- **Published sample.** Save the original file under `public/v3/reports/`
  and the matching `public/v3/manifest.json`. Record the exact Git commit
  or release. A later snapshot can contain different reports.

For a file saved as `sbl-report.v3.json`, keep the output of both commands.

```sh
shasum -a 256 sbl-report.v3.json
node bin/sbl.mjs verify sbl-report.v3.json
```

For a published sample, add `--manifest` with the saved manifest path.
The [verification guide](verify-a-report.md) explains the raw and canonical
digests and how to check a file against the attested static build.

### Before a share expires

Save the evidence before the UTC deadline shown on the report. The public
scanner gives you seven days from the time it saves the report.
[Self-hosted scanners](v3-share-retention.md) can use a shorter window.
Cleanup of stored objects and cached PDFs can take longer. A live share
does not enter the historical transparency log or carry an individual
build attestation.

## Historical v1/v2 reports

The four-item procedure below applies to reports from the
[historical directory](https://sitebehavior.org/directory/). V3 uses the
procedure above.

### What to save

1. **The file** at `/reports/<id>.json` on the static site. Preserve the
   downloaded bytes, including whitespace.
2. **Its raw SHA-256**, computed with `shasum -a 256` and the filename.
   The historical `reports/index.json` records this digest.
3. **The sidecar** at `/reports/<id>.provenance.json`. Save it beside the
   report under its original filename. It carries the canonical digest.
   The transparency log binds the report bytes and canonical digest.
   Check the sidecar itself against the
   [attested static build](verify-a-report.md#steps) if its timestamps matter.
4. **The source URL and retrieval time** from your own records. Include the
   publication revision when known.

To check those files offline, set `id` to the report ID and `dir` to the
directory containing the saved files.

```bash
npm run verify:report -- "$id" --from "$dir"
```

If you saved the matching `index.json`, keep it in that directory too.
Without a local index the verifier skips the index comparison. Without
`--from` it fetches the report from the site instead of checking your copy.

### Checking a printed copy

A historical report's print footer can carry a digest of the underlying
JSON. Check the digest against the original JSON. If you need to track a
PDF too, hash it separately. Interactive sections that were never opened
can be missing from a browser print.

### Publication history

The [historical verification guide](verify-a-report.md#historical-v1v2-reports)
explains the publication log and its limits.

- **Retention.** A log entry can outlive the report it names. A missing
  file alone cannot explain why it disappeared. Check
  [the corrections ledger](corrections-ledger.md) for withdrawals or
  privacy replacements.
- **Time bounds.** An OpenTimestamps anchor covers the entries beneath its
  head. Later entries lack an anchor in the published log until a maintainer
  anchors a later head and commits the result. A pending calendar promise
  still needs an independently verified Bitcoin attestation.

## Independent timestamps

An independent timestamping service can help establish when you already
held a digest. Keep that receipt with the original file. A timestamp cannot
validate a report's account of the visit.

## Keeping records

Both the report and the scanned page can disappear or change. Retain the
bytes you used and any later corrections as separate records. Protect
unlisted links and sensitive material when sharing or archiving evidence.

## What a preserved copy can establish

Preserving a report cannot establish detector accuracy, site intent or
legal compliance. See the [measurement limits](limitations.md) and
[approved use boundary](../RELEASE_READINESS.json).

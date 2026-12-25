# Downloadable reports

The primary document download is a ZIP containing `report.pdf`, the exact public
`<report-id>.json` bytes, the original provenance sidecar for committed reports, the export-time `corrections.json` context, `export.json`,
`SHA256SUMS`, and a short verification guide. Committed reports use the original
filenames so `npm run verify:report -- <report-id> --from <extracted-directory>`
works from a trusted repository checkout. Runtime shares claim no such publication chain. A separate **Open PDF** control
retains browser preview. The package adds no PDF-writing dependency or hosted
service: it preserves Chromium's tagged PDF and bookmarks without rewriting it.

The PDF starts with the findings and limits, followed by evidence for every
recorded visit and the provenance receipt. Comparisons print both arms in source
order. A comparison that also embeds supporting pairs (replication visits, RFC
15.6) gets no PDF and no printable page, because both print only the two
primary visits: the export answers 422, the printable page says why, and the
report hides its printable-version and PDF controls. No committed report has
supporting pairs. Request tables use landscape pages and 9-point text.
References such as
`B:R0001` identify the baseline's first retained request; `V` means variant and
`S` means single. These are presentation references, not new recorded facts.
The JSON array order defines them. The scanner's collection limits still apply.

Saved pages retain their verified source bytes so JSON and CSV downloads still
work after the remote share expires. Other managed views retrieve the source
bytes and refuse if that source no longer matches the open report. Local imports still cross the public
projection boundary and cannot fetch an imported share URL. Existing published
JSON, schemas, corrections, and provenance history are not rewritten.

The saved-page export URL binds the expected source hash. A renderer holding a
different measurement answers 409 rather than exporting the wrong evidence.
The PDF binds the report and correction-context hashes; the package records the
renderer commit separately from the scanner identity. Package hashes establish
byte consistency. They are not a signature, independent verification of the
measurement, or proof of legal compliance. Check for later public corrections
before relying on an old download.

Static builds advertise PDF capability only when
`NEXT_PUBLIC_SITE_BEHAVIOR_LAB_PDF_EXPORT_ENABLED=1` and a public HTTPS
`NEXT_PUBLIC_SITE_BEHAVIOR_LAB_SCAN_API_BASE` identify a full container renderer.
Static sites without a renderer and API-only deployments keep the control hidden.
The renderer retains its independent browser, concurrency limit, deadlines,
cancellation handling and PDF size ceiling. A failed export never truncates a
PDF to fit the byte ceiling.

## V3 report PDFs

The v3 PDF endpoint checks the stored report and its retention deadline before
consulting the PDF cache. Only permanent corpus reports use persistent PDF
storage. Their cache key includes the renderer version, report ID and the
canonical digest of the redacted report. The print body uses the current
public view. The renderer retains the exact JSON used to calculate the
digest until the lookup finishes. It parses that JSON only for a render.
This keeps the print body and key together if the caller changes its copy.

An ordinary cache miss takes one binary lookup. Concurrent requests in one
process for the same key and store share that lookup, any retry for a read
error or invalid PDF bytes, and the render through completion of the cache
write. Each caller that encounters a miss uses its own render quota. One
caller disconnecting leaves the others and an active cache fill running.

Renderer v26 distinguishes a reject control in settings from a control on the
initial banner. The scanner reports activation and verification separately.
Renderer v25 adds visit-specific findings and gaps, scroll status, reduced
address notices and the limits of a single visit. A permanent report prints
the report path. An expiring one prints the deadline and omits its share
address. Hosted and local requests ask for tags and bookmarks. The hosted
response is independent of a slow R2 write. A local filesystem export waits
for its write so that a process can exit immediately afterward. A failed
write emits a fixed message with no report or request data. The current
version and cleanup list are in [pdf-renderer-version.ts](../lib/v3/pdf-renderer-version.ts).

Renderer v10 prevented reuse of PDFs that showed exact tracking counts when
filter-list evidence was incomplete or unknown. Total request counts depend
on network coverage independently. Renderer v9 prevented reuse of
earlier PDFs that could attribute shared proxy
losses to individual visits or show a comparison despite an incomplete scroll
check. Earlier cache versions remain in the deletion list.

## Release validation

The existing Docker CI smoke now runs `scripts/report-export-acceptance.mjs`
against r2 comparison, request-capped comparison, and corrected legacy
comparison witnesses, each pinned by the corrections ledger so retention cannot
remove it. Their expected request populations are fixed independently
of the rendering code. The printable route and PDF checks use the first
committed comparison, require its archive verification footer and reject
the unavailable-corpus warning. The suite has no pinned single-visit
witness for a historical export. It uses PDF.js, standard unzip and Node's SHA-256
to verify every request reference once, recorded timing and resource type,
portable links, document tags and bookmarks, minimum request-reference text size,
source/correction hashes, and every packaged file. Browser checks cover the
ordinary JSON download and distinct anchors for both printed visits. Source
mismatches must refuse export. Existing scanner, CI and promotion gates remain.

Run against a local production server:

```sh
node scripts/report-export-acceptance.mjs http://127.0.0.1:3000
```

Visual inspection remains necessary for changed layout: text extraction does not
establish legible columns, sensible page breaks, or correct reading order in every
PDF reader. Passing this suite establishes the exercised export behavior, not
real-world detector accuracy. Independent report qualification and formal
error-rate calibration retain their separate evidence requirements.

# Corrections ledger

The public/corrections.json file is the machine-readable, append-only record of
reviewed evidence corrections. Its contract is
public/corrections.schema.json.

## Invariants

This procedure supersedes the proposal to edit published reports in place
in section 9.6 of the frozen v2 specification. See the
[current RFC notes](scan-report-v2-notes.md).

- Never edit or delete a published event. Append a new event and set
  supersedesEventId when a prior disposition needs qualification.
- A disposition that is not active stands once published. A later active event may sit beside it as a clarification and never lifts it.
- Never replace a report artifact in place. A corrected measurement receives a
  new report ID and is listed in replacementReportIds.
- The one exception that removes published evidence is privacy-superseded,
  for a report that published data redaction should have removed. Each
  reportIds entry is paired, by position, with its redacted copy in
  replacementReportIds under a new report ID, so both arrays have the same
  length. A replacement keeps its original's scan-date prefix, which the
  parser checks. The same change removes the original report and provenance
  sidecar and adds the replacement, and the history gate requires the
  replacement to be exactly the original's redacted copy: the same creation
  clock, and the bytes the current sanitizer writes for the original at the
  base with only the share moved. The history gate
  (`npm run corrections:verify-history`) accepts only that removal, and still
  refuses any changed pinned byte, a removal with no privacy event, and an
  original left published. An original is removed for privacy at most once,
  and a privacy replacement appears in no other event.
- A privacy replacement is a redacted copy of the same measurement, so every
  other event recorded against its original applies to it, including events
  appended later that name the original. The removal reduces live exposure
  only: Git history and archived releases keep the original's bytes, removed
  values included, and release receipts and the transparency log keep its
  digests.
- Every reportIds and replacementReportIds reference is a retention pin, except
  an original removed for privacy. Keep both the questioned evidence and any
  replacement. The static archive has no scheduled or manual age or count
  pruning command.
- Every pinned report must resolve to a valid committed static report plus
  provenance sidecar. An original removed for privacy must have neither file.
- Tests rehearse the former retention policy only on temporary copies. They
  check the full ledger and stop before removal if any pin is invalid or the
  ledger is missing, malformed or violates its contract.
- Use active when review found no artifact correction but a public
  clarification is warranted, corrected for a claim or metadata correction,
  superseded when newer evidence replaces the report, withdrawn when the
  evidence should no longer support a claim, and privacy-superseded when a
  redacted copy replaces a report for privacy.
- The summary must explain the disposition without implying that one automated
  visit proves universal site behavior. The detailsUrl must link to the public
  review record, a page under https://sitebehavior.org/corrections/ that this
  site builds: an event is permanent, and a link to a file view on a branch
  can change or break under it. A privacy-superseded summary and review
  record name the defect class, never the removed value.
- Event IDs are sequential within a calendar year:
  SBL-CORR-YYYY-NNN.
- A reader change that only withdraws or narrows a claim for a class of
  reports, leaving every stored report unchanged, takes no event. It is
  disclosed in CHANGELOG.md with the number of committed reports whose
  rendered text it changes, and in docs/limitations.md when it states a
  lasting limit of what those reports can show. The short-read rule for
  policy reads before policy-text-cross-check@9 and the retained-evidence
  leads of absence cards were disclosed this way. A claim that is wrong and
  still renders as stated takes an event.

## Review workflow

1. Open an evidence-problem issue with the report ID, scan date, disputed
   statement, expected statement, and supporting evidence.
2. Reproduce the rendered claim from the immutable report and provenance
   sidecar. Record whether the problem is an artifact defect, presentation
   defect, catalog issue, or ordinary visit variation.
3. Add the ledger event and any replacement report in one reviewed change.
   A privacy replacement is produced by
   `npm run reports:remediate -- --privacy-replace <report-id>`, never by
   hand. It accepts only a committed v1 report whose sidecar attests its exact
   bytes and which the current sanitizer changes, writes the redacted copy
   under a new ID with the original's scan-date prefix, and removes the
   original only after the copy reads back. Like the pruner, it refuses during
   a measurement freeze. Then append the event and regenerate
   `npm run reports:manifest`, `npm run corpus:stats` and
   `npm run transparency:log`.
4. Validate the JSON against the checked-in schema, run the retention tests,
   build the static site, and verify the public corrections page before
   publication. Report IDs must use the canonical YYYYMMDD- plus 32-lowercase-
   hex format so retention can pin their exact immutable bundles.

Security vulnerabilities, personal data, tokens, or sensitive unredacted URLs
must use GitHub private vulnerability reporting instead of a public issue.

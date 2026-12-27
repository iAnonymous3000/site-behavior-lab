# Investigate a website or a saved visit

[Open the viewer](https://sitebehavior.org/investigate/) to try the public
example. Opening a file never starts a scan. If you already have a report
open in the Lab, **Investigate this visit** opens the same evidence view
for its selected visit. Use the dedicated viewer for private files.

## Start with a question

Enter a public domain under **Find evidence for a website**. Choose
**Investigate online** to [review a new study](online-investigation.md).
The review step can open with the domain in a URL fragment. Nothing is
submitted until you choose the checks, confirm permission and start.
Afterward, save the evidence JSON. Use **Open report** here to verify its
digest and recompute conclusions without another visit.

**Find evidence** searches the published snapshot in the tab.
A matching result describes a dated
scan and can concern a different path. A new scan opens a review form with
the domain in the URL fragment. It starts only on submission. Avoid private
addresses. The separate **Plan a private, multi-page test** option saves
the paths locally without visiting them.

The desk separates an automatically generated baseline, a historical
archive, a dated U.S. agency directory and a reviewed question. See the
[publication and source rules](public-evidence.md). If the site is absent
there is no privacy conclusion. Try the [ten public exercises](https://sitebehavior.org/investigate/verify/).
They include a vendor named on a different page and a test of the wrong
signal for a policy question.

**Draft a question or records request** prepares text in the tab.
Check the recipient and date. Read the [federal public records guide](https://www.foia.gov/faq.html)
before seeking existing federal records. Check local procedures separately
for state and municipal sites. No draft, notice or file is sent automatically.

## Keep a private case

Save the original online evidence JSON. Open the investigation desk in a
fresh tab and disconnect after it loads. Choose **Open report** and then
**Start a private case**. Case work stays off the live page that loads
Turnstile. Choose **Save private case** and **Verify downloaded case**.
Select the downloaded file to confirm its bytes match before clearing the
tab. The browser cannot assume that a requested download succeeded.
The file is unencrypted. Protect it like any other sensitive record.
See [Use your own evidence](private-evidence.md) for policy snapshots,
checkpoint handoffs, independent timestamps, JSON and Markdown copies,
and the local read-only connector. A case can be up to 51.5 MiB.

- Preserve the original evidence bytes. Keep each issuer key and its
  independently obtained fingerprint, any timestamp-service receipt, the
  case checkpoint and your copy of the applicable policy separately.
  The [receipt checks](online-investigation.md#verify-the-scanner-receipt)
  cover the original measurement. The Lab does not certify the local log.
- Append a note, dated policy excerpt, source, operator response, transfer,
  key check, independent timestamp reference, correction or next review date.
  Tie the note to the selected study and relevant visit IDs. Time and role
  are self-reported. A reminder is a saved date, without scheduled activity.
- For a policy comparison, keep the matching document and use
  [Review or challenge this comparison](online-investigation.md#check-a-policy-passage).
  An objection travels with the saved case. Confirming one statement
  cannot apply it to other pages or studies.
- **Check a passage you choose** lets you highlight text in the matched
  copy and ask a supported question of the existing visits. This is a
  private reading aid. No new visit runs. An unanswered question remains
  unanswered even if the highlighted words sound conclusive.
- **Add a later study** accepts up to three distinct originals in time order
  at the same final origin. Each new measurement requires permission. Pair
  only matched profiles with comparable settings, signed builds, browser,
  pages, choice evidence and reported regions. Review a withheld result
  independently. A changed document digest alone cannot explain why it changed.
- A counts-only brief removes names, paths, dates, notes, IDs and the
  underlying records. Preview it before sharing. A rare pattern could
  still identify a case. Its digest is recorded in the private history.
  Keep the unredacted case private.
- Up to 100 log entries and three 8 MiB originals fit a case. Reopen it
  with **Open private case**. The viewer rechecks the history, original
  signatures where present and calculated copies. Compare the checkpoint
  with one saved independently. **Save checkpoint** downloads a text
  file containing only this edition's digest. Keep it private and separate
  from the case. An older checkpoint can confirm the history through a
  particular entry. Later entries need their own verification.
  A rewritten local history can be rehashed.

A second person can verify the exact bytes and checkpoint offline with
the project's pinned Node runtime. Supply the independent checkpoint and
a trusted public key file for every signing key in the case.

```sh
node scripts/verify-investigation-case.mjs investigation-case.json "$CHECKPOINT" scanner-key.json
```

This command requires the current checkpoint and checks the byte and receipt links.
For a case with both signed and unsigned originals, see the
[verification modes](private-evidence.md). Use the viewer to verify
the observation schema and reproduce what a redacted copy contains.
A successful check does not authenticate what a reviewer wrote or
establish admissibility.

## Inspect a single visit

Compare the classified third-party tracking count with same-site analytics.
A request to a site’s own subdomain can use an analytics protocol. Check
which event names, phases and fields the decoder recognized. A redirect can
contribute to a group and redaction can merge addresses. A response from the
same host cannot by itself identify a particular event.

Each question links to supporting evidence. Inspect outside hosts, consent
timing, stored cookies, typing coverage, GPC, browser API calls and DNS
aliases separately. A missing comparison is inconclusive. A positive count
with partial coverage is a lower bound. For a machine-readable answer,
run `node bin/sbl.mjs findings <file.json>` in a trusted checkout or open
the published scan’s `findingsUrl` from the [index](https://sitebehavior.org/v3/summaries/index.json).
Use the original source JSON to resolve the evidence paths. For a local
recording prefix them with `/report`.

For a question about a saved refusal, use a
[multi-page journey](experiments/README.md). It can revisit the same
settings page in one profile and compare a saved cookie with outgoing
request evidence. The [Mozilla example](https://sitebehavior.org/investigate/mozilla/)
has a separate standalone verifier. Journey files up to 8 MiB open in
the viewer. They contain their own control comparisons. The viewer never
runs a plan, accepts raw network archives or contacts a site named in a file.

## Check the file before interpreting it

1. Save the v3 JSON from a report and keep the original bytes. The viewer
   accepts individual v3 reports and local recordings up to 32 MiB each.
   It cannot inspect live tabs, raw network archives or authenticated sessions.
2. Load the viewer, then disconnect if the material is sensitive. Open
   the file. Compare **Check SHA-256** with the exact file digest from a
   trusted channel. A canonical JSON digest can differ from the file digest
   after changes to whitespace or key order.
3. Confirm the page, UTC time, scanner version, visit and coverage. Check
   any published corrections. A matching digest establishes equality to
   the expected bytes. A file can be internally consistent and still be
   fabricated. For published data, also check the release and provenance.
4. Use **Clear all** to remove the case from the interface. Delete any
   copies you control when you no longer need them. A browser, extension,
   operating system or backup service may keep a record of file activity.
   Redacted reports can still expose hosts, ordinary paths and key names.

The [reader](../lib/v3/inspect.ts) rejects duplicate JSON keys and checks
structure and evidence consistency. It reapplies current redaction and
historical display rules without modifying the source file. It never
follows URLs in a report. The static viewer comes with its example. Opening files needs
no scanner, account, external catalog, hosted recorder or API key. Loading
the page itself makes ordinary web requests to the site. For a sensitive
case, use an audited build on a trusted, isolated computer. Going offline
does not establish the integrity of code you already downloaded.

## Follow an observed request

- Select a phase, then filter by host, script, service, delivery state or
  cookie evidence. Numbers start at one in the original request array.
  Sorting preserves repeated requests, including identical URLs. A redirect
  chain shares a row with its final request. Headers can belong to an earlier hop.
- The recorded phase tells you when the scanner assigned a request to a
  step. Chromium request offsets and the scanner's phase clock can have
  different origins. On visits with a recorded consent action, the scanner
  samples Chromium's clock **after** activation. A request that preceded
  the sample could still have run during the click.
- A stack can suggest which script initiated a request. Addresses can
  collapse after redaction. A list match or catalog label can be wrong,
  and a label may come from the same list. Check the host and DNS alias
  evidence separately. Shared infrastructure can serve unrelated sites.
- The request list includes blocked attempts and service worker responses.
  The report's contact counts use narrower rules. To claim that particular
  data reached a recipient, obtain independent evidence such as a controlled
  receiver log. A missing row cannot establish that nothing happened.
- **Compare visits** uses the report's qualified comparisons against visit
  one. **Compare another file** compares the first visits in input order,
  second file minus first. Incomplete evidence can withhold individual
  measures or the whole comparison. Repeat the observation before
  attributing differences to a change in the site.
- **Export filtered notes** includes all matches, even those beyond the
  visible page, with visit and request positions, phase, outcome, party,
  redirect and stack counts, click timing category and network coverage.
  It omits report identifiers, digests, addresses, search text, names and
  header contents. A person with the report may still recognize the case.
  Keep your own link between file and notes privately.

## Interpret cookie evidence

From `sbl-v3.28.0` the scanner can add these observations to a visit.

| Observation | Supported interpretation |
| --- | --- |
| `responseHeaders.setCookieCount` | Recorded Set-Cookie lines. Count alone cannot show which writes succeeded. |
| `responseHeaders.blockedSetCookieCount` | Chromium explicitly rejected this many lines on a direct response. Missing rejection evidence cannot prove acceptance. |
| `cookie.observations.responseId` | A response in this visit carried a matching host and case-sensitive name. The UI links to the corresponding request position. |
| `cookie.observations.scriptAttempt` | An observed document setter attempted a matching name on that host. A match requires a readable name at observation time. It does not timestamp the write. |
| `cookie.observations.changedIn` | First phase where the sampled value differed for this name, domain, path and partition. Intermediate writes or deletions can go unseen. |

The scanner compares values in memory. It retains neither values nor their
comparison hashes in reports. Name matching is deliberately narrow. It skips
partitioned cookies, duplicate scoped rows, redacted names, ambiguous
responses, redirect chains, service worker responses and batches with
explicit rejections. Script clues require a string setter argument and
a matching name visible to that document. Both sources use a short token
alphabet and bounded inputs. HttpOnly supports an HTTP source. Other
setters can remain unknown even with multiple clues.

## Record one visit locally

Use a trusted checkout with the repository's pinned Node.js and npm. Choose
a new file in a private directory outside the checkout. Avoid URLs with
sensitive paths. Only visit public pages you have permission to test.

```sh
npm ci
npx playwright install chromium
node bin/sbl.mjs record https://example.org/ --output "$HOME/visit.json"
```

The target and the services it uses may see your IP address. The command
uses the local scanner's destination protections and a fresh Chromium
context. It loads and scrolls once without synthetic typing, consent clicks,
a separate policy fetch, automatic retries or a public share. The page can
itself initiate network traffic. The command rejects credentials, queries
and fragments in the supplied address. It creates a new owner-only file on
POSIX systems that support hard links and refuses to overwrite an existing
destination. Check file permissions on other systems.

The CLI requires Chromium's process sandbox for local recording. If
Chromium cannot launch with that setting, the command stops. Use an
isolated, disposable environment with sandbox support for untrusted pages.

Exit code 3 means the file was saved with a gap in the load, request
capture, scroll step or script samples. Exit code 0 checks those same
conditions only. Inspect the other probes separately. Exit code 1 means
the command failed. An interrupted visit may leave no recording. If the
final hard link fails, the command prints the name and SHA-256 digest of
the completed, private `.sbl-*.tmp` file in the output directory. Check that
digest before moving it to a new private JSON file. A forced exit may leave
an incomplete temporary file without a digest.

Open the resulting `sbl-local-visit/1` file in the viewer and check the
printed file digest. It wraps one reduced v3 report and two script activity
samples. This wrapper is separate from the reports used by `sbl verify`,
`sbl diff` and the public scanner.

**Script activity** uses [V8 precise coverage](https://v8.dev/blog/javascript-code-coverage)
on the page target before the scroll and again at the end of the scroll
window. A row needs positive execution evidence and one matching script
response at the same full address in the recorded network trace before
redaction. The added data contains only sample states and request IDs.
The recorder never requests JavaScript source from the debugger. Function
names and coverage ranges in the profiler response stay out of the file.
Ordinary v3 reports can include frame names in request initiators. The
local recorder removes those names and keeps limited stack locations.

A script can supply its own address. URL agreement cannot prove that exact
bytes ran. Inline code, duplicate URLs, workers, frames, late actions and
unavailable samples can leave gaps. Background activity can run during a
scroll. Profiling can change performance. The viewer keeps profiled visits
separate from ordinary ones in file comparisons.

## Reproduce the controls

Run the following after installing the locked dependencies and Chromium.
The tests use local fixtures. They include a receiver that checks cookie
names after a swapped HTTP and JavaScript write, a script preload that never
runs, a script loaded while scrolling and negative controls for malformed
evidence. Use the pinned toolchain described in the [README](../README.md).

```sh
node node_modules/typescript/bin/tsc -p tsconfig.test.json
node --test --test-concurrency=1 .unit-test-dist/lib/v3-inspect.test.js \
  .unit-test-dist/lib/v3-cookie-observations.test.js \
  .unit-test-dist/lib/v3-local-recording.test.js
```

The [static browser check](../scripts/smoke-investigate.mjs) additionally
disconnects after loading, imports a marked case, checks its digest, filters,
compares, exports and clears it, and checks network attempts and browser
storage. The production-style static build runs it in CI.

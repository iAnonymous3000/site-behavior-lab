# Investigate a public website online

[Enter a domain](https://sitebehavior.org/investigate/live/), choose the
checks, confirm permission and start. Keep the tab open for several minutes.
The Lab runs Chromium on the scanner. You need no local software, account,
API key or test plan on the public site. The investigator does not type
into forms or sign in. Seeing a form event or a contact field cannot
establish that the site recorded anything a visitor typed.

Start with [saved evidence](https://sitebehavior.org/investigate/) when
available. Choosing a question gives guidance without authorizing a visit.
The initial live plan observes in fresh profiles, with up to 25 visits.
Refusal tests and random URL markers each require an explicit choice.
Changing the website or question clears those checks and permission.
Changing any study option requires confirming permission again.

A useful first question is whether a request starts after a refusal, while
an old identifier is still in its Cookie header. Check the original event,
the saved choice, the later event and a second document in the same profile.
Seeing the cookie in storage alone cannot answer that question.

## What to expect

- **A finding you can inspect.** Each question links to numbered visits.
  D marks a discovery document. P5.2 means visit two of the fifth trial
  profile. Aliases such as ID 1 have meaning only within one profile.
- **A comparison by page.** Select a destination and request format to see
  whether the same pattern continued. A cell counts visits with a match out
  of conclusive visits. A single visit can contain many events.
- **Variation under one setting.** Read the two rounds in order. The spread
  is the absolute difference between their counts of distinct third-party
  registrable domains with a 2xx response. Each change uses the default
  visit for the same page and round. A missing or incomplete visit leaves
  the full paired comparison unknown. Header-only diagnostics and return
  visits cannot fill those gaps. The reader compares the actual sets as
  well as the counts. For example, if two domains responded in each round
  but only one was common to both, it shows the two different domains.
  It lists up to four names per side with the number omitted. Cache reuse
  can affect counts. A domain can belong to the same owner as another.
  If two matches were randomly assigned to four visits, two of the six
  possible placements put both under one setting. The real study has
  ordered trials and many checks. This illustration supplies no probability
  for a specific site and two rounds cannot establish a normal range.
- **What changed in these visits?** Reader `sbl-reader/2` shows each
  condition, page and time window. A request is grouped by its start.
  If a request and a choice or confirmation fall in the same millisecond,
  their order is unknown. The whole visit still shows the request.
  A response can arrive later or come from cache. Inspect the choice,
  confirmation and saved state separately from traffic. Whole-visit domain
  counts cannot identify a specific field or when it was sent. The report
  labels single profiles and shows extra diagnostics separately. Repeated
  differences describe this run and cannot recommend a protective setting.
  Prior evidence, signatures and saved counts-only briefs remain unchanged.
- **Limits beside the evidence.** A blocked page, incomplete capture,
  ambiguous choice or unreadable signal can prevent a comparison. The
  timeline retains available evidence even when a visit cannot contribute.
- **Questions about the study.** Check the event, field categories, responding sites,
  statement, experiment and next investigation. Open the source visits to
  trace a specific response. A matched field class does not reveal its value.
- **A portable result.** Save the Markdown report and the evidence JSON
  before leaving. The service creates no report link. Treat both files as
  sensitive. [Prepare a copy](private-evidence.md) for a reader, use the
  local connector or preserve an original with a separate timestamp.

## How to check a report

1. Save the evidence digest separately if you want to check the file later.
2. Load the [investigation desk](https://sitebehavior.org/investigate/).
   You can disconnect once the viewer has loaded.
3. Choose **Open report**. The desk checks the closed evidence format, the
   SHA-256 digest, trial order, coverage, request and timing relationships.
   It reconstructs the schedule and computes the report again. Opening a
   file cannot submit a site, run a plan or load its links.
4. Open **Check evidence integrity** and enter your saved digest. The
   digest covers the canonical JSON of the `evidence` member with sorted
   object keys, array order preserved and UTF-8 encoding. Formatting of
   the outer file can change without changing this digest.
5. Inspect the request rows behind a finding. Compare their timings,
   delivery, status, marker flags and identifiers with the claimed result.
   To reproduce the behavior, run another authorized investigation.
   Websites change with region, time, traffic source and experiments.

A self-contained digest detects accidental changes. Someone who can
rewrite the file can recompute it. Earlier `sbl-online/1` evidence, local
standalone studies and interrupted prefixes are unsigned. Reopening them
never adds observations or a signature.

## Verify the scanner receipt

Hosted studies from `sbl-online/2` through `sbl-online/11` include a signed receipt when the scanner
finishes the stream, including when it reports a blocked or incomplete
study. Start with **Check evidence integrity**. The viewer verifies the
signature with the key in the JSON. An attacker could sign a replacement
with a different key, so check the key independently.

New hosted runs allow up to 8 MiB for the signed file and 1 MiB per
streamed frame. The scanner reserves space for framing and the receipt.
If a visit cannot fit, it records a coverage gap and stops with
`evidence-limit`. A lost or rejected stream has no verified terminal
record. Previously saved files keep their original format and limits.

A failed marker-bearing request can leave the browser without confirming
delivery. New captures count the attempt and withhold a negative finding
when that uncertainty remains. Earlier files may lack the failed attempt.

The Worker verifies the final evidence digest, the admitted scope and the
deployment revision before signing. It cannot certify what the browser or
a remote server really did. Identify the evidence by its recorded digest,
scope and deployment, then verify the issuer. Different signatures can
refer to the same evidence.

- **Online** · Select **Check scanner key**. This requests the configured
  scanner’s fixed [public key](https://scan.sitebehavior.org/.well-known/sitebehavior-investigation-key.json).
  The request omits cookies, referrer, report, site and digest. The scanner
  sees a normal public document request, including the caller’s IP address.
- **Offline** · Compare the fingerprint against one obtained through a
  trusted channel. Save a separate copy of the public key when archiving
  a case. If the current key changes, verify the historical key before
  relying on an old signature. A mismatch alone cannot explain the change.
- **Independent calculation** · From a checkout with the project’s Node
  version, run the following with your JSON and separately saved key.
  The [verifier](../scripts/verify-investigation-receipt.mjs) makes no
  network requests and exits unsuccessfully on a mismatch.

```sh
node scripts/verify-investigation-receipt.mjs study.json trusted-key.json
```

The signed message is the UTF-8 canonical JSON of `receipt.claim`. It binds
the receipt format, study version, scanner build commit, scanner-reported
start time, SHA-256 of `evidence.intent` and SHA-256 of `evidence`. The
scope includes the submitted origin, options, authorization and a random
request ID. ECDSA uses P-256 and SHA-256, with a 64-byte `r || s` signature.
The key fingerprint hashes the 65-byte uncompressed public point. Both
point and signature use lowercase hexadecimal in the JSON.

The signature authenticates these observations under the checked key.
It does not cover the Markdown narrative, later analysis code or a trusted
external clock. Check the claimed revision against deployment evidence.
The receipt cannot prove that every visit succeeded, that a detector was
correct, or what a recipient did with the data.

## How the study adapts

| Step | What the browser checks |
|---|---|
| Discovery | Start at the domain root. Allow a canonical www or HTTPS landing. Select ordinary same-origin public links for a privacy notice, a website-specific notice, settings, a possible opt-out and one other content page. A ranking rule chooses among candidates. If the first candidate is a directory and no website-specific notice was selected, exactly one eligible, explicitly labeled policy destination from that directory can fill the existing website notice slot. |
| Linked notices | An identified notice can supply one vendor list and one cookie document on the same HTTPS origin, subject to the discovery limit. The browser reads those documents without clicking their controls. External lists and skipped documents remain open questions. |
| Baseline | Start signed out with empty storage. Read the page after six seconds, scroll in four steps, check the bottom and allow another observation window. The second page shares the profile. |
| Signals | Repeat with simulated [Global Privacy Control](https://www.w3.org/TR/gpc/) and [Do Not Track](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/DNT). Check both the outgoing document header and JavaScript property. Reverse trial and page order on the second round. A separate diagnostic pair sends just the headers if space allows. DNT is a historical diagnostic. |
| Refusal | If authorized and a supported choice is available over HTTPS, try the negative control in two fresh profiles. Test an untouched form separately. On a supported radio form, separate selection from Save by at least 1.7 seconds. |
| Confirmation | Require an independently read negative cookie state and a change in the interface. Wait at least six seconds before scrolling. Compare with a newly opened document and check saved state again. |
| Other controls | When supported, try selecting without saving, changing field order, leaving Analytics on while turning Preference off, turning off both, withdrawing after a previous visit, a separate telemetry opt-out and GPC with a refusal. These additional trials are diagnostics. |
| Markers | If authorized, add independent random markers in the URL query and fragment. Check supported requests for echoes. The query reaches the original web server. Scripts can read both markers. |

Standard mode favors breadth. **Prioritize repetition** reserves two fresh
profiles each for supported Preference-only changes, separate telemetry
opt-outs and GPC followed by refusal. Both modes repeat the main baseline,
signal and eligible Analytics refusal trials. The planner budgets entire
diagnostics before testing. An untouched pair, withdrawal, unsaved
selection, both fields off or the header-only pair can be omitted. A
failure consumes its slot. Repetition uses the same limits and requires
permission for HTTPS choice tests.

Starting with `sbl-online/3`, discovery can reserve one more fresh pair of homepage
visits. A recognized Do Not Track clause takes priority, then a Global
Privacy Control clause, then selected advertising routes and sensitive
field names. The extra pair repeats the default and selected condition
if both fit. It is chosen before experiment outcomes are known. The report
identifies the choice and which checks did not fit. A study can observe
a signal without establishing that a server honored it.

Starting with version 4, the study can also use a spare pair after the entire primary plan. This
only applies if the earlier rule did not select a pair, the original
visits fit, and two more fit. Check GPC, DNT, then default homepage trials
for an inconclusive or inconsistent recognized event response. Repeat
default and that signal, using GPC for inconsistent default results.
Neither visit changes the original denominator. There is no loop, retry of
an access denial, or new choice or marker test.

From version 5, the report counts each planned page in its own condition. A precommitted
third visit counts toward the entry page's total. The related page still
has two planned trials. Diagnostic visits stay outside those totals.
Earlier gaps in a profile
carry forward to later observations. If the capture is incomplete, a
confirmed response can still show that an event occurred. An incomplete
capture cannot establish that it was quiet. A browser failure closes the
pending request without counting it as a response. A request still in
flight at the observation cutoff leaves a gap. Per-visit proxy incidents
belong to that visit. A blocked private address, port or protocol upgrade
marks network capture incomplete. Confirmed observations remain usable.
A resolver failure can also prevent the page from loading. An authoritative
answer that the name has no address is different from a resolver failure.
The overall resource budget still covers the run.

From `sbl-online/8`, a request observed by the browser context but missing
from the page trace can supply its own evidence. Its response must identify
the original browser request object. An overlap by method and URL with any
page request bars recovery. The reader labels these rows **unattributed**.
They may originate in a worker. A matching event with a response can establish
collection without identifying the script that sent it. Redirects, ambiguous
overlaps, missing send timing, limits and unresolved requests leave gaps.
Earlier files keep their original scope. Recovery makes no extra request.

Version 4 introduced discovery of disclosure links in the footer, selected document
metadata and public service paths within the same link and origin rules.
Link truncation still appears as missing coverage. A recognized clause
can select a script comparison for GPC or DNT. The report distinguishes
use of Google Analytics, third-party ad tools, federal analytics and data
sharing. Server use, onward transfer and purpose may require records.
For government sites, an exact federal directory match is a lead for
finding the responsible office. A filename alone cannot attribute a GA4
request to a program. The report looks for a direct script caller and a
unique earlier matching load in the same visit.

The [federal registry](public-evidence.md#federal-registration) gives a
second, dated lead. The target must match a listed domain or its `www.`
spelling. Destination rows use the exact registrable domain. A shared
organization label can help identify a common office to ask, even for
two domains counted separately. It changes no request, response or party
count. A registry entry cannot establish the current operator, the service
behind a request or what it did with data. The local lookup makes no
request to the registry. Only cited exports include the references.

During discovery, a language or country prefix can change on a short
public path on the same HTTPS origin. The scanner checks the redirect
chain, rejects queries and keeps both paths. The redirected visit stays
out of traffic comparisons. Testing a choice requires a new direct visit
and a fresh match for the control. A rejected route stays untested.

Version 8 can distinguish a statement about Google Tag Manager from
one about Google Analytics. A container requires a recognized container
script route, identifier shape and response. A GA4 event is a separate
observation. A statement that a site ignores Do Not Track gets a
descriptive comparison, never a conclusion about server processing.

For identified, complete notices, version 8 also shows selected sentences
withheld from comparison. Each must match the same narrow grammar when
read alone. Repeated wording, competing statements about a named product,
scope or exception language, examples and earlier versions can change its
meaning. The reader checks the sentence's own normalized block and two
blocks on each side for selected cues. It can miss distant or differently
worded exceptions, and unrelated nearby language can trigger review.
The evidence preserves the matched sentence, a fixed reason and block
numbers and digests. Surrounding text stays out of the study. Check both
blocks against a separate dated copy. A match establishes text agreement
only. It cannot identify the author or prove which policy applied.

Several steps can be absent. A refusal test needs a clear negative choice.
The current adapters handle selected top-level reject buttons, simple
paired cookie radios and explicit telemetry buttons. They check control
text, context and form shape again before acting. They use simulated DOM
activation. A site can ignore it. Other settings may remain at their
existing defaults. These checks never deliberately choose acceptance,
type personal data, sign in, click checkout or try to defeat a challenge.
With version 8 the same opt-in can test a visible pair of explicit
accept and reject buttons in a single direct HTTPS frame on the same
origin at a recognized consent path, or an open web component. It
activates only the refusal. The scanner rechecks the surface, form
boundaries, visibility, competing controls and labels at the point of
activation. It does not open a settings menu or act across origins.
The frame path is transient. Discovery and the choice must match.
A cookie transition and a fresh document are separate checks.
Cross-origin frames, nested dialogs, closed roots, delayed or unusual
controls may need a separate study. A possible control left untouched
does not establish whether a visitor would see a choice.
The browser blocks a choice that reloads or navigates away from the page.
It cannot verify that choice or infer that a refusal failed.
The scroll check moves the top-level window only. Nested panels can stay
in place. Since `sbl-online/7`, it reports observed movement and checks the
height targeted at the last step. Content loaded later can extend the page.

The [Mozilla study](https://sitebehavior.org/investigate/mozilla/) is a
dated investigation with its own plans, 90 visits and manually reviewed
sources. The online system uses the same distinctions between events,
headers, confirmations and later documents. It has a smaller adaptive
budget. It does not consult a prewritten verdict, infer hidden settings,
review a site's source repository or guarantee identical findings.

## Scanner region

A hosted scanner with complete [container placement metadata](https://developers.cloudflare.com/containers/configuration/environment-variables/)
checks its own route to the Lab edge before and after collection. The
fixed HEAD request to `/api/v3/investigate/egress` carries no target, client
address, credentials, cookies, case identifier or report. The edge sees
the scanner connection and returns a coarse country and, when recognized,
US state or DC from [Cloudflare request metadata](https://developers.cloudflare.com/workers/runtime-apis/request/).
The Worker serves this route directly. A managed self-host can set
`SITE_BEHAVIOR_LAB_INVESTIGATION_EXIT_ORIGIN` to its own HTTPS origin.
The final check has its own three-second deadline after browser work ends.
Cancelling the investigation also cancels the check. No third-party location service, dedicated regional
pool, state selection or automatic retry is involved.

**Require a US scanner network at the start** requires both placement and
the first edge observation to indicate the US before resolving the target.
An unavailable check ends the attempt, which can consume quota. The
signed result records available checks. A stable label requires both
checks and placement to agree on the country, and matching state coverage.
A website can see a different route. A page's label is a separate hint.

For a regional comparison, at least one study must be in the US. The
24-hour maximum between starts is a conservative comparison rule. It
cannot isolate geography from time, routing, personalization or experiments.
The studies also need matched signed builds, key, browser, origin, options,
pages, controls, order, usable rounds and compatible page region evidence.
For two matching studies with a stable, matching scanner region, open
the four-visit comparison in the private case. Check the two browser
builds, options, regions and start times even when comparison is withheld.
For eligible pairs the reader also shows which domains responded only
in one study, matching the same round in the other. Each row shows the
number of distinct third-party domains with a 2xx response on one page
under one setting. Differences subtract the default in the same round
and study. An incomplete setting cannot supply a spread. Missing baseline
coverage also withholds the differences. The studies must have separate
identifiers and nonoverlapping time windows. Diagnostic visits and
regional contrasts never fill a slot. A spread describes these visits
only. Saving or opening a case does not schedule another study.

A conflicting page label, changing exit or incomplete location evidence
withholds the comparison. Earlier studies without these checks retain
their page-label comparison and cannot establish a verified scanner region.

## Reading a version 11 study

`sbl-online/11` changes the measurements available to online investigations.
The public form requests this protocol. Earlier files retain their original format.
Read the version inside each downloaded file. The single-page scanner
has its own version. The two formats answer different questions.

- A menu heading or a statement about an ad placed on another website
  need not disqualify an entire notice. The planner checks additional
  wording about apps, audiences, replaced policies and future dates.
  An inline date label can pause a comparison even when it cannot
  establish the document date. Check the date on the original notice.
  These hints can change the recorded passages and which follow-up fits.
  They cannot confirm that the notice applies. Compare the actual
  schedule and gaps before comparing outcomes across versions.
- **Request fields across vendors** shows selected query, body and
  semicolon path parameter patterns even without a recognized service.
  For example, a web address can match the tested page. A page-view
  token can occur under an event key. An ID-like key might contain a
  placeholder. The evidence keeps fixed labels, site, owner, method,
  position and a 2xx status when available. It never saves the parameter
  name or value here. A missing 2xx does not prove a request failed.
- These rows can overlap route matches and destination counts. Never add
  the totals together. The separate 48-row limit per visit prioritizes
  specific matches, then responses. Each visit records the number omitted.
  Partial reads, missed traffic, ambiguous fields and encoded bodies
  limit interpretation. A missing section on an older visit is unknown.
  This review adds no visits, cannot trigger a follow-up, and cannot
  identify the operator or establish downstream use.

## Reading a version 10 study

The reader and receipt verifier still accept `sbl-online/10` files. Version 10 recognizes a DNT clause ending in
“on the site” as well as “on the website”. This can select a previously budgeted DNT follow-up or
change which other comparison fits. It also recognizes a small set of
exact sentences about GA4 events, page title or location parameters,
the maximum lifetime of `_ga` and identity. Scope warnings can withhold
a comparison, including one selected by an older reader. A fictional
service named in a distant paragraph can disqualify the entire notice
and remove the follow-up it would have triggered. An app-only heading,
a limited audience or a competing sentence about sending the same field
can also withhold a reading. This is a limited set of
English patterns. A separate paragraph or a different formulation can
still change the meaning without triggering a warning.

Version 10 keeps the existing document, profile, time, traffic and
file limits. It collects no additional raw values. Reconstruct the
schedule from that study's own discovery, preserving the original
protocol and any incomplete or additional visits. Compare like pages,
conditions and time windows. Never backfill a missed passage or trial
in an earlier study. To obtain a different measurement, start a new
authorized study and retain both originals.

### Check a policy passage

Try the [two downloadable policy studies](https://sitebehavior.org/methodology/#policy-examples)
or open the [current index](../public/verification/review-controls-v11.json)
and [version 10 index](../public/verification/policy-examples-v10.json)
from the repository. The current index also links a separate request
field test. To [check the counts offline](../research/investigation-evaluation.md#replay-the-saved-receiver-observations-offline),
use the digest for that version. These unsigned examples use a local fixture.
The sender names are test labels. No visitor or real vendor took part.

In the report, open **Site statements**. Read the quote, study date,
page and applicable condition together. Follow **Inspect the supporting
row** to see the actual request, script response or lifetime. A listed
site, an attempted request, a response and a server record are different
kinds of evidence. Check the source against the original study and
[verify its receipt](#verify-the-scanner-receipt) separately.

For example, an exact prohibition on sending page titles to Google
Analytics can be tested against a page-owned GA4 request carrying a
nonempty title parameter and a 2xx response at the named destination.
The parameter could contain a placeholder. A relay leaves the recipient
uncertain. A blocked attempt is visible even though it had no successful
response. A missing or opaque recording leaves the comparison open.

- For refusal, compare the start of each event with the recorded choice
  and confirmation. Check analytics state after confirmation and again
  on reopening. A reply after confirmation can belong to an earlier request.
- For a cookie maximum, compare the remaining `_ga` lifetime at the closing
  snapshot. Allow one second for rounding. Original lifetime, renewal and
  server retention are separate questions.
- A signal comparison needs the same script route in matching rounds,
  pages and order with the signal observed. An ad event alone cannot
  identify a script. A response cannot establish execution or purpose.

**Check a policy copy** accepts up to 120,000 characters of plain text
in the tab. Use blank lines between paragraphs. A normalized full-text
match can confirm the captured passage in that copy. A partial match
cannot. A version, region, translation or exception can change the
meaning. A missing sentence can also mean the reader did not recognize
the wording. Inspect the page and linked documents yourself.

The updated reader applies to older studies too. The quote and the
browser observation are separate from **Scope not checked**. A matching
copy confirms wording only. To record a decision, start a private case,
open the report, check the complete text and choose **Keep this copy in
the private case**. Use **Review or challenge this comparison** on the
passage. Verify the issuer, date, audience, page and exceptions before
confirming. A later saved copy requires a fresh decision. Unavailable
or withheld evidence stays withheld.

An objection pauses the interpretation in the report and cited copies.
A temporary mismatch lasts until the pasted copy changes or is cleared.
Use **Record objection** inside a case to keep the decision, then save
the new case file and checkpoint. A new download cannot change a file
already shared. The original study never changes. The
[local checker](private-evidence.md#check-one-statement) can read a
saved decision without a browser or external service.

## Reading a version 9 study

The investigation protocol and the single-page v3 scanner have separate
versions. Use the same protocol and plan to compare new measurements.
Reopening a stored study uses its original plan, evidence and digest.

**Saved choices.** Count planned returns, eligible comparisons and
directly observed refusals separately. For example, the browser can
confirm a refusal and read it again on both returns while an earlier
gap leaves zero eligible comparisons. A missing or changed state stays
unverified. A click, a quiet page or a stored identifier cannot establish
that the choice was saved. Inspect the original choice, confirmation,
source and readings before and after the return.

**Requests.** The page trace and recipient inventory have different
boundaries. For example, the inventory excludes preflights. Version 9
counts distinct context requests in excess of page observations with
the same method and address. It marks ambiguous overlaps incomplete
without guessing the sender or assigning a response to an individual
overlapping request. The count can still be a lower bound.

The browser can omit the content of a POST whether it was empty or too
large to read. For an omitted body the reader can show the request
positions where the outgoing headers established zero length with a
matching network response. A reused request ID, ambiguous headers, a
cache indication or absent response prevents that inference. A recognized
event and response can survive a field inspection gap. Complete counts,
absence and effects of a signal or choice require separate evidence.

**Policy wording.** Version 9 checks for selected document-wide disclaimers
as well as nearby exceptions, including example statements and restricted
audiences. It can recognize “We use Google Analytics to measure visits to
this website.” A name elsewhere in the text cannot establish that claim.
A document-wide warning also leaves the notice unverified when there
is no supported sentence to quote. The report keeps the name match
as a text observation and gives the block number and digest behind
the warning. It does not retain the surrounding private text.

A notice can be genuine and still describe a different audience. For
example, an exception for registered accounts leaves the page recorded
with its scope unverified. The reader keeps the statement for review and
withholds the comparison. A separate disclaimer about a fictional or
earlier policy takes precedence over an audience label.

A direct trial can confirm the destination of a locale redirect. It cannot
turn a settings page into a verified notice. The report keeps a quote
from an unverified page with its source, digest when available and reason
for review. It reports the observed control and any saved preference
separately.

The reader withholds a comparison if a recorded document date falls
after the study start day in UTC. A date label alone cannot establish
when the rule took effect. Check a separate copy for the author, version,
audience and any exceptions the reader missed.

For versions 1 through 8 the reader preserves matching quotations,
available block digests and pointers for manual review. Those studies
cannot establish that the newer scope checks passed. Changing the
reading leaves the original bytes and recorded schedule intact.
For a linked list the study can follow only one selected path per role.
Additional candidates, an unverified destination or unknown coverage in
an earlier study can leave the missing-name check open. Positive name
matches remain available. Follow remaining links separately where authorized.

## Coverage and interpretation

- A decoded match needs a recognized format and a qualifying 2xx response.
  A preflight, redirect, failed request, cache or worker-local answer is
  insufficient for the strict event checks. The separate domain inventory
  can include cache hits. Attempts and responses are shown separately.
- Version 4 checks selected requests compatible with
  [Matomo](https://developer.matomo.org/api-reference/tracking-api),
  [Plausible](https://plausible.io/docs/events-api) and
  [Umami](https://docs.umami.is/docs/api/sending-stats), including first-party
  routes. Both path and structure must match. A compatible format alone
  cannot identify a vendor, account or recipient. The visit comparison counts
  recognized beacons, these event routes and selected ad conversion and
  remarketing responses once per visit. Missing network, route or field
  coverage withholds a zero. The header check counts each matching request
  once and reports missing headers separately. Route records alone cannot
  establish when a response arrived relative to a choice. A service worker can
  answer locally. The request view separates owners, recorded header
  evidence and responses. Up to 32 frames and workers per visit can be
  sampled for their exposed GPC property. A late sample can miss short-lived
  contexts or reflect a property changed by the page. Missing observations
  remain unknown. Script links stop at the limit of the recorded chain.
- Selected CookieYes negative action states and Complianz statistics denial
  with a dismissed banner are supported alongside the earlier signals.
  These checks cover particular cookie formats. A click or vanished dialog
  alone is insufficient. Ambiguity or a lost state withholds the comparison.
  Page-level cookie checks use the document URL and top-level site. For
  partitioned cookies, the browser must also confirm that the cookie has
  no cross-site ancestor. Storage totals cover the whole visit context.
  Earlier files retain their saved readings. They lack the raw cookie
  scope needed to apply this check retrospectively.
- The browser reduces GA4 fields, supported analytics and advertising
  formats, selected attribution and payment activity, storage counts,
  tag commands and frame-level behavior. A catalog label is an attribution
  hint. A third-party contact does not prove tracking. A same-site address
  does not rule out collection. Unknown payloads, worker realms, background
  activity between documents, server forwarding and later storage can escape
  observation.
- A missing response, incomplete decoding or unverified signal can remove
  a trial from the denominator. A gap can also withhold later comparisons
  in the same profile. A missing request cannot prove the site never sends
  that data. Each repeat uses a fresh browser context. A site may still
  link visits through a shared public IP address or rate-limit later visits.
- `sbl-online/7` recognizes compact [Plausible event fields](https://github.com/plausible/analytics/blob/master/tracker/npm_package/plausible.d.ts)
  and bounded [Matomo bulk requests](https://developer.matomo.org/api-reference/tracking-api#bulk-tracking).
  They count as format matches. Neither service identity nor server processing
  is established. A batch counts once. An unrelated opaque body limits field
  coverage without ruling out a comparison of supported endpoints. Unreadable
  candidate routes still limit that comparison. Earlier studies retain the
  combined limit. Their benefits category can include generic application IDs.
  Discovery accepts notice names with a short version or year suffix. It
  still skips account links, parameters and identifiers.
- Version 7 uses the form media type for page and frame submissions, then
  discards the headers and values. Both views recognize the same Google Ads
  routes, including remarketing posts and conversion paths on DoubleClick
  subdomains. Earlier versions can miss these requests or their fields.
  A path match describes a request. It cannot confirm a sale or ad targeting.
- A consent default limited to a region leaves the corresponding state
  unknown unless an explicit update establishes it. Earlier snapshots can
  reflect a region-specific command that did not apply to the visitor.
- In `sbl-online/7`, the browser reports a main-page request blocked by
  Content Security Policy separately from unanswered traffic. This requires
  an explicit browser event with no response and no ambiguous redirect.
  The attempt remains in evidence. It does not count as confirmed contact.
  A worker can send traffic visible to the browser context but missing from
  the page trace. A surplus in the request counts makes coverage partial.
  Older trials with an observed dedicated worker are also treated as partial.
  Frame and worker headers may omit partitioned cookies.
- From `sbl-online/8`, a browser context request missing from the page
  stream can retain its own response and headers. It has an unknown sender
  unless a specific source is supported. The reader never transfers a
  response between equal URLs. The [two controlled runs](../research/investigation-evaluation.md#run-the-controlled-receiver-exercise)
  compare the saved rows with an independent HTTPS receiver.
- During ordinary visits, a change to the fragment alone no longer means
  the browser left the page. Marker trials and the address check immediately
  before a click still require an exact match. Marker checks now include
  embedded document addresses and posts. An HTTP 503 with a challenge or
  Retry-After stops the study, as does a nonstandard status such as 999.
  Blank text alone leaves the page unverified.
- From `sbl-online/7`, a challenge title must match the whole title. Journey
  and online observations also check bounded page text for known refusal
  messages. The text used for this check stays out of the evidence file.
- From `sbl-online/6`, an opaque Clarity payload or a partially decoded
  Zaraz POST with a recognized contact category leaves the fields
  incomplete. This alone does not disqualify a separately recorded
  response, invalidate a notice or trigger additional trials. Both the
  request and its beacon retain their incomplete flags. An empty list
  cannot establish absence. The findings export lists affected visit IDs
  under **Beacon fields**. Check the cited rows for individual requests.
  Earlier files retain their recorded gaps and original trial plans.
  The viewer treats earlier Clarity and Zaraz field lists as incomplete
  even if the original decoder marked them complete.
- Compare the form defaults, cookie state, advertising commands at
  confirmation and at the later sample, and state on reopening. Earlier
  files only have the later sample. A granted command cannot establish
  ad delivery. For ordinary document requests, an earlier `_ga` match
  requires the same identifier alias in the outgoing header. A GA4
  page-view comparison with an unreadable, missing or ambiguous cookie
  ID is inconclusive. Only readable pairs enter the match rate. Stripe
  checks report cookie names only. Expiry estimates describe remaining
  browser lifetimes. The Secure flag does not establish server use.
- The browser can report the top synchronous script frame of a successful
  main-frame request, with a visit-local alias, reduced site, line and
  column. A unique earlier script load supports a URL match. A site can
  supply a script label. Frame signals and co-occurrence with account or
  payment requests cannot establish the sender, author or purpose.
- A small grammar recognizes complete statements. It can read existing
  text in closed `details` elements and explicitly linked collapsed panels
  without activating them. The report records a coarse topic, location,
  passage digest and normalized document digest. A reference to a metrics
  section needs review of which tools the section actually covers. Service names
  use the Lab's catalog aliases. A missing name can reflect a vendor list,
  a different name, localization or uninspected content. Check definitions,
  exceptions, scope and regional defaults in the original source. There is
  no automatic legal verdict.

## Check a possible discrepancy

Start with the statement's speaker, precise wording, linked definitions,
covered pages, effective date, applicable jurisdiction and exceptions.
An identified notice, page text outside a notice and a linked vendor list
are separate sources. A labeled date is recorded only when unambiguous.
The report has the study start time, normalized text hash, location and
selected exact statements. It cannot reconstruct a complete policy or
certify that it was in force. Record the surrounding wording separately
in a [private case](investigate.md#keep-a-private-case).

Compare the proposed promise with the right observation.

- **Name check.** A product-specific script route or a responding service
  domain is compared with names and catalog aliases in checked documents.
  For each match the study can keep one catalog term, a block number
  (starting at one) and the SHA-256 of that normalized text block. The
  reader can separate an ambiguous word such as “clarity” from the more
  specific phrase “Microsoft Clarity”. Ambiguous matches alone count
  toward neither the named nor the unmatched list. This rule covers
  selected terms. Ordinary language can still resemble a product name.
  The notice must identify itself in its title or first visible, unlinked
  main heading. The investigator skips recognized tutorials and templates.
  A directory is a lead. An unverified website notice leaves the name
  check incomplete even if the general policy was readable. A linked
  vendor list alone cannot establish which privacy notice applies.
  The same applies to a cookie document reached through settings. It
  can name a service, but by itself cannot support a missing-name result.
  When the reader cannot confirm a notice, check the discovery visits
  under **Statements and discovery**. A page can respond and yield text even
  when the scanner cannot identify that text as the site's notice.
  Version 6 also requires the browser to report a complete document at
  the time of reading. A script can still change its text later. When
  reopening versions 1 through 5, the viewer treats primary notice
  identification as unverified because older runs could accept an
  address alone. The signed file, document digests, quotes and recorded
  dates remain available. Compare the original notice manually.
  A topic hit, brand mention or missing match cannot prove that a service
  is in use, absent or undisclosed. Inspect the source, including exclusions.
- **Browser check.** For a Do Not Track script clause, compare fresh
  profiles, document order and positive default controls. A repeated
  pattern needs the same script class and site across complete pairs.
  Separate a tag loader from a conversion or remarketing request. IDs
  are discarded, so two matching routes can serve different accounts.
- **Cookie check.** The top document can record the first observed `_ga`
  setter call, whether a nonempty cookie became visible and a reduced
  current-script domain when available. A server header can also delete
  a cookie or be rejected. Pages affect attribution. Deferred code, other
  frames and other storage APIs can escape this check.
- **Field check.** For selected successful requests the Lab reports
  nonempty field categories and whether a supported page field exactly
  matched the test address. A field name cannot establish that the value
  identified a person. No value or full script URL is retained.
- **Request records.** Server retention, onward uses, sale, access and
  deletion can require separate evidence. Use a narrowly scoped draft,
  review the recipient and decide whether to send it yourself.

Report uncertainty if an exact condition was missing. A test browser
cannot document a specific person's visit or harm. Study evidence and
issuer verification answer separate questions.

## Data handling and limits

The review screen can receive the domain in a URL fragment and removes
it on load. Browser history and extensions can see it. Turnstile runs on
the separate live page after permission. The scanner receives the origin,
selected checks and a random request ID. The edge verifies the challenge.
The target and its providers can log visits from the scanner, button
activations and synthetic markers.

The scanner uses disposable profiles and a public-address proxy. It
reduces traffic in memory and streams progress and a final file to the
caller with private, no-store caching instructions. It creates no R2
share or polling job and sends no report to a model. Downloads include
the site, selected public paths, recognized statements, timestamps and
reduced events. They omit raw cookies, headers, bodies, individual
identifiers and marker values. Review downloads before sharing.
[Privacy and data handling](https://sitebehavior.org/privacy/#online-investigation)

| Hosted limit | Bound |
|---|---|
| Work per start | Up to 52 planned top-level visits and 12 minutes of browser work. Redirects, frames and subresources can create more requests. |
| Traffic | At most two proxy windows, each up to 128 MiB downstream and 8 MiB upstream, with up to 512 distinct targets and 2,000 transactions. A new context can use the second window after 384 targets, 1,500 transactions or low remaining byte capacity. |
| Evidence | 8 MiB final file. Each issuer frame is bounded at 1 MiB, including space reserved for metadata. Up to 1,500 requests examined and 192 selected timeline rows per document. |
| Admission | Three shared scan tokens on the public path plus a separate allowance of four starts per client per rolling day, at least ten minutes apart, and 32 starts per rolling day overall. Other limits can also apply. |
| Concurrency | One long investigation per scanner process, sharing its two browser slots with ordinary scans. |
| Retention | The additional allowance stores a client hash and admission time under a random internal row number. It stores no domain or study ID. Expired rows are pruned on the next check. The scanner’s Durable Object stores a dedicated signing key, with no case index or report copy for receipts. Normal service logs and other quotas still apply. |

Starts include interrupted investigations. If the scanner confirms that
it refused a start before work began, the edge reverses that admission
and its shared scan cost in one transaction. This covers a busy slot and
a signed study where the scanner cannot confirm the Worker's build.
The Worker supplies its own revision on the internal hop. The scanner
checks it before taking a slot. The receipt still checks both revisions
when the study ends. Older containers may lack the first check.
The separate attempt limit still applies. A lost confirmation, failed
reversal or an ordinary service error can still consume the allowance.
Retry guidance does not start another investigation automatically.

Canceling signals cleanup. While the tab stays open it can preserve visits whose
receipts already arrived and verified. An interrupted report is marked
partial and has a new digest calculated in the tab. Missing or damaged
evidence cannot yield a verified final report. Leaving the page clears
the stream. If the connection drops, some visits may have run.
The page requests a browser warning while work is running and until you
confirm that the evidence JSON was saved. Starting a download cannot tell
the page whether it succeeded. Check that the file opens before confirming.
Some browsers skip the warning. Saving the summary alone leaves the evidence
unsaved. The site does not auto-save it.
A per-run resource limit cannot guarantee an account-wide billing ceiling.

## Implementation and verification

The static browser smoke uses a refused entry and a completed, synthetic
two-page study. `scripts/fixtures/smoke-online-complete.json` is a controlled
`sbl-online/7` case built from the notice in `lib/v3-online-fixtures.ts`,
with marker and repeat trials, a second path and synthetic pixel responses
for the default and Do Not Track visits. The test signs it with a fresh
in-memory test key. It checks rendering, filters, integrity, export and
offline import. The separate loopback rehearsal exercises the browser
recorder and receiver. Neither estimates field accuracy.

The public scan controls use a frozen copy of the published December 19
example.com report and its index row in `scripts/fixtures/smoke-v3-example.json`.
This keeps import and download checks independent of example rotation.

- [Browser, edge and Node contract](../lib/v3/online/protocol.ts) and
  [quota transaction](../lib/v3/online/budget.ts)
- [Discovery](../lib/v3/online/discovery.ts), [schedule](../lib/v3/online/schedule.ts)
  and [browser execution](../lib/v3/online/run.ts)
- [Evidence checks](../lib/v3/online/evidence.ts) and
  [report calculations](../lib/v3/online/analysis.ts)
- [Tests, including the pinned Mozilla regression](../lib/v3-online.test.ts)

The dedicated route `POST /api/v3/investigate` takes a versioned intent.
It accepts no plan, arbitrary URL path, selectors, injected code, region
routing or publishing options. Version 4 accepts an optional `requireUS: true`
start condition. It streams newline-delimited progress and visit
receipts followed by a final digest or a terminal error. Each receipt
binds the submitted intent, previous receipt, visit and announced step.
The tab checks the chain and the digest of the entire reconstructed file. Public scans on
`POST /api/v3/scan` retain their separate observe-only contract.
A standalone Node deployment needs a configured scanner access key.
The managed deployment requires admission at the existing Worker. The
[issuer](../cloudflare/investigation-issuer.ts) checks each frame and
[holds the reduced visits as canonical bytes](../lib/v3/online/issuance.ts)
in memory for the duration of the stream. It reconstructs the study digest
and checks the visit sequence, admission scope and scanner revision. It
withholds the terminal record until the stream ends and signing succeeds.
A visit that cannot fit within the scanner's evidence budget stops
collection and leaves a coverage gap.
The public key endpoint accepts only a fixed path with GET or HEAD.
Only the public document is cached, for up to five minutes per cache.
An interrupted stream without a proof can only produce a partial report.

Maintainers can check the independent receiver after compiling the unit
build and installing the pinned Chromium. The rehearsal requires OpenSSL.
It runs the full timed experiment against a loopback HTTPS fixture. The
synthetic server independently checks the actual requests. No website,
Cloudflare credential or remote challenge is needed for the rehearsal.

```sh
node node_modules/typescript/bin/tsc -p tsconfig.test.json
node --test .unit-test-dist/lib/v3-online.test.js
node scripts/rehearse-online-investigation.mjs
node scripts/rehearse-online-investigation.mjs standard-repeat.json --repeat
node scripts/rehearse-online-investigation.mjs banner.json --banner
node scripts/rehearse-online-investigation.mjs contexts.json --contexts
node scripts/rehearse-online-investigation.mjs directory.json --directory
SBL_RECEIVER_COUNTS=1 node scripts/rehearse-online-investigation.mjs fields.json --partial-fields
node scripts/rehearse-online-investigation.mjs matched.json --notice
node scripts/rehearse-online-investigation.mjs continued.json --continued
node scripts/rehearse-online-investigation.mjs events.json --events-only
```

For the partial-fields fixture, compare each visit with the correspondingly
numbered row in `fields.json.receiver.json`. Each of the ten rows should
have one page view, one Clarity request and one Zaraz request. The latter
two field lists are incomplete. Only the Zaraz email category is visible.
The receiver saves counts and the study digest, without request bodies.

The nine-visit contexts fixture also runs in the serial browser tests. It
checks Sec-GPC and DNT at the receiver for the page, cross-site frame and
service worker. Full GPC sets the page and frame properties. The dedicated
and service workers keep their native value, which is false on Chromium
161. The header-only trial preserves native properties everywhere. A
receiver can observe headers that the portable file could not capture.

The final three controls expect a script suppressed with Do Not Track,
the same route class responding under both conditions, and a conversion
request with no matching script control. A local HTTPS server records
what reached it. All names in this fixture route to the loopback receiver.
These are regression checks. See the [independent review protocol](../research/investigation-evaluation.md)
before evaluating accuracy.

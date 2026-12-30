# Limitations and acceptable use in detail

A report describes what the scanner observed during a particular visit.
Start with the [v3 checks](#important-limitations) for new scans and the
[published sample](../public/v3/manifest.json). The
[historical notes](#historical-v1v2-measurements) describe reports in
`public/reports/` and the instruments that produced them.

## Acceptable Use

Scan public pages you own or have permission to test. Respect challenges
and access restrictions. Do not use the scanner for abusive crawling,
brute force or unauthorized access. Never submit a sensitive URL. Anyone
with an unlisted report link can read the result. Use the
[private reporting channel](../SECURITY.md) for security issues.

**Expect real interaction.** A hosted [v3 visit](../lib/v3/scanner/run-arm.ts)
loads the page, observes the consent banner without clicking, scrolls and
may open a policy page. Hosted typing requires an explicit opt-in. The
local CLI tries synthetic typing by default. Use `--no-typing` to skip it.
Page scripts can respond to input or scrolling, transmit data or take
actions even when the scanner does not submit a form.

Automated corpus visits from `sbl-v3.23.0` disable typing and observe
consent without choosing an option. Scrolling and reading a policy can
still cause requests. Earlier samples can contain typing. Disabled typing
cannot establish that a site would keep typed values local.

Comparisons add visits. A browser disconnect can trigger one retry of
the entire scan within its deadline. The site can see both attempts,
while the report contains evidence from the final attempt only.
Resubmitting after an interrupted response starts a new scan.

### Reading a v3.39 visit

From `sbl-v3.39.0` the scanner reduces additional identifying path segments
before saving. The [path checks](provider-review.md#path-and-retention-checks)
describe the exact coverage and the limits. Browser actions and the request
counting rules are unchanged. Comparing reduced paths cannot establish page
identity. Use matching scanner versions and the same declared scenario for
a pair with a reduced address. Each new measurement gets a new ID.
The reader checks originally stored bytes before applying current masking.
A changed projection cannot carry the old digest as its own.

Visit interpretation 5 counts the distinct final third-party hosts with
a recorded 2xx response and shows which lack a beacon summary at the same
host. A cached response can count. A match cannot decode a particular
request. Missing summaries can reflect unsupported formats or incomplete
capture. Examples point to the original rows without exporting addresses.
The short historical catalog captions retain their two original counts.

### Reading a v3.38 visit

Match the scanner version, visit plan and coverage before comparing counts.
The v3 schema still reads older files. A new scan needs its own report ID.
Opening an older report leaves its evidence and digest intact.

- One network row can group several requests. In `sbl-v3.38.0`,
  `redirectHops[i]` describes `redirectChain[i]`. It records a bounded
  method, a redirect status when attributable and any observed cache
  indication. A null status means unknown. A negative cache flag cannot
  establish that the origin received the request. Browser upgrades and
  service worker redirects can lack a network step. Older rows preserve
  the earlier addresses only. Earlier methods, statuses and bodies are
  unknown. Apply the final response only to the final address.
- A browser message can omit both empty and large request bodies.
  `postBodyKnownEmpty` records a resolved empty POST only when a single
  outgoing header record establishes zero bytes and a corresponding
  response exists. Missing content can still block complete counts.
- A beacon group may point to one final response via `responseRequestId`
  in that arm. Visit interpretation 4 can cite that request while
  withholding the comparison. It cannot assign every event or identifier
  in the group to the successful request. A host match in an earlier file
  cannot supply this link. See [the three pixel questions](v3-pixel-reference.md).
- Observation can recognize additional negative labels and short paired
  replies in a visible cookie question, including in open shadow roots.
  A possible prompt may lack a classified choice. A match does not expand
  the controls any active experiment can use. Hidden, late or closed
  controls can still be missed. Check the page and the recorded gaps.

### Reading a v3.34 visit

From `sbl-v3.34.0` the home form starts with Global Privacy Control (GPC)
off, matching the comparison baseline. The setting belongs to a fresh
test profile. It says nothing about your own browser. Check the recorded
header and the page's JavaScript reading separately.

The scanner shuffles the launch order once, before any results. It keeps
the same assignment if a browser disconnect requires a fresh attempt.
No automatic retry fills in a partial visit, refusal or challenge.
The report always presents the baseline first. Visits can overlap, share
a Chromium process, network and resolver, and influence each other.
One difference cannot establish cause. Compare repeated, matched visits
before interpreting a change. A different site's variation or a range
from an older scanner cannot supply a noise threshold.

Each recorded `capture` object gives elapsed milliseconds to the main
network snapshot, the initial idle check, browser profile, a short
navigation header classification and attempt number. No raw user agent
is needed. Launch number and start offset within that attempt can be
unknown. Overlap measures simultaneous capture intervals including setup.
It cannot establish simultaneous delivery.

After the last scroll step, v3.37 waits three seconds. From v3.34 through
v3.36 it waited two seconds. Earlier visits waited 1.2 seconds. A busy page cannot earn a longer wait than a quiet one. Using an idle
event to end each side of a comparison at a different time would let the
traffic under investigation affect the size of its observation window.
Navigation and later checks can still take different amounts of time.
The reader flags counted requests starting in the final 500 ms. Keep
this version separate from earlier visits in comparisons.

The scrolling and typing phase markers, final request start and total
duration all measure different events. A skipped phase can have a timestamp.
The network log can still grow after it. Earlier reports lack a precise
cutoff. The reader leaves it unknown. The final two seconds count starts
of retained rows and, separately, rows contributing to the total. A redirect
chain has one start time. A domain first seen in these rows may have
answered later. Short windows and clocks that disagree cannot yield this
count. Even a quiet ending cannot rule out later activity.

The fixed observation budgets limit cost and keep the tested conditions
consistent. A busy page receives no extra time for generating more traffic.
Use a new report ID for a new visit. Keep older reports as measured and
check the recorded scanner versions before comparing them.

### Local multi-page tests

The [journey recorder](experiments/README.md) is a separate local instrument.
It limits each recipe to one HTTPS origin, six ordinary page paths and 96
planned visits, including controls. It cannot test every form or identify
arbitrary payloads. It uses Chromium with simulated signals. Site scripts
can react to any visit, control change or scroll. Use public pages you
have permission to test. An observed request with a response cannot
establish retention, purpose, onward disclosure or legal compliance.

### What this is ready for

Use the report to investigate a specific observation and decide what to
check next. For example, a request that carried the typing test value before
submission is worth investigating. Preserve the request phase, destination,
coverage and visit conditions. Repeat the measurement independently before
drawing a broader conclusion.

- **Accuracy.** The [local controls](post-rc1-checks.md) exercise known
  cases. They do not estimate field error rates or repeatability. The
  [v3 study plan](../research/v3-fieldwork/README.md) describes what
  remains to be measured.
- **Use in decisions.** Findings need independent corroboration.
  [Release policy](../RELEASE_READINESS.json) excludes standalone legal
  determinations and sole use as a court exhibit.
- **Service labels.** Read [how the catalogs differ](v3-service-labels.md).
  An organization can operate several registrable domains. A shared host
  alone cannot prove the purpose of a request. Older JSON retains its
  original labels, including disputed ones. Without the original catalog,
  a redirect recorded only as a URL can leave the tracking count incomplete.
- **Verification.** [Verify the JSON](verify-a-report.md) and record
  where and when you obtained it. A matching hash can show that two
  copies agree. It cannot establish what the website served.

## Important Limitations

### Reading a v3 visit

Read `leadArm` and each entry in `comparisonArms` separately. The [schema](../lib/v3/schema.ts)
distinguishes a failed load from a measurement that did not run.

1. **Check the page.** Compare `finalUrl`, `httpStatus` and `loadOutcome`.
   Even a successful HTTP response can contain a challenge or consent wall.
   From `sbl-v3.23.0`, a lone HTTP 200 document of up to 2,048 encoded bytes
   with empty or placeholder text during passive loading leaves the page
   unverified. From `sbl-v3.24.0` the scanner also withholds this judgment
   if that lone response sends a `Set-Cookie` header, even with visible
   text. The evidence cannot distinguish a working page that sets cookies
   from a message shown while the site sets up a session. This can exclude
   legitimate pages. A self-contained text page without those headers can
   still qualify. A cookie header alone cannot establish a challenge.
   For earlier complete traces the reader can replay the header rule.
   Before `sbl-v3.23.0` it also lacks a recorded content check, so it
   withholds absence claims for any such single small document. Those
   visits stay outside measured-site counts. The original JSON keeps its
   original conclusion. Neither the presence nor the absence of these
   signals establishes that the browser reached the intended page.
2. **Check each probe.** A probe can be `complete`, `partial`, `skipped` or
   `unavailable`. Read the reason and any omitted count. A skipped typing
   test with `no-eligible-input-fields` says nothing about what the site
   would send if a visitor typed.
3. **Check the phase.** A request during the initial load can precede a
   consent choice. Check `consent.interaction` and `consent.verification`
   separately. A recorded click alone cannot establish registration.
4. **Check the comparison.** Look for changes in the browser, scanner,
   catalogs, filter lists, region, device and visit conditions. A fresh
   browser context cannot control timing, site experiments or bot detection.
   List-based Shields simulation in Chromium can differ from native Brave.
   After a redirect, Chromium can send the follow-up request without
   giving the scanner another chance to block it. A filter rule can
   match that destination even though the scanner did not block it.

### Opening early v3 examples

On December 25 we checked the original Git blobs for 191 published report
IDs through `5d1f616e`. All 191 passed the structural check. Strict offline
verification passed for 121 files. In 60 of the earliest files at least
one comparison lacked support. Ten other files changed under current
redaction. These counts include superseded examples and say nothing about
the accuracy of a detector.

The investigation reader and `sbl findings` can inspect those 60 original
`sbl-v3.0.0` files by [exact file SHA-256](../lib/v3/archived-v30-files.json).
They check each retained visit, reapply current redaction and withhold
72 of 120 comparison rows. A changed byte, a copied ID or an embedded
report cannot activate this path. The original bytes stay unchanged.
`sbl verify` still rejects unsupported comparisons. Opening the file
does not authenticate its publisher or justify sharing an older file
under today's redaction rules.

### Report addresses and evidence readers in v3.33

For public v3 visits, use a DNS hostname or public IPv4 address. The report
site key cannot represent a literal IPv6 address. A DNS name can still resolve
to public IPv6. If the browser leaves for a blank or error page after a
redirect, the report keeps the last observed web destination. A change of
document still limits coverage.

Secret-like host labels, relative addresses inside storage keys and long
cookie paths lose detail during redaction. Starting with `sbl-v3.33.0`, the
writer also masks encoded nested addresses with credentials, a search or a
fragment, segments still encoded after three passes and more email addresses
using non-ASCII letters. Path, cookie and storage key comparisons across this
boundary can therefore differ. Earlier reports can still contain these
strings. Check paths and keys before sharing a file. A literal `null` origin header
is distinct from a missing header. The verifier checks build and list
identifier syntax. Older archives with informal local build labels can
still be opened. Neither syntax nor a digest supplied with the report
establishes who ran a scan.

Visit comparisons include services seen on confirmed third-party WebSockets.
The HTTP domain count stays separate. Missing socket coverage limits service
comparisons. A spike from zero requires three new third-party domains. A
combined spike and service alert still counts toward both repeat checks.

### Filtering and network coverage in v3.33

The [engine review](filter-engine-review-2026-12-23.md) covers the regex
and same-site fixes. Chromium classifies EventSource as XHR in
[request conversion](https://github.com/chromium/chromium/blob/main/third_party/blink/renderer/platform/loader/fetch/url_loader/request_conversion.cc).
The scanner uses that type from `sbl-v3.33.0`. Our wrapper adds exact-host
`strict1p` and `strict3p` handling to adblock-rust 0.13.7. It keeps
the Facebook and Twitter embed exception tags off and passes list lines
through without evaluating `!#if` branches. These choices describe the
simulation only. The historical first-party comparison below predates v3.

The December 21 filter snapshot applies from `sbl-v3.35.0`. From
`sbl-v3.36.0`, the wrapper uses adblock-rust 0.13.11 and the site
classifier uses tldts 7.6.10. [The controlled comparison](toolchain-review-2026-12-26.md)
covers the same inputs before and after that upgrade. From `sbl-v3.40.0`,
the wrapper uses adblock-rust 0.14.0. A filter rule that names popups
together with a page, frame or script type now applies to that type. Earlier
engines dropped the whole rule. [The engine review](toolchain-review-2026-12-29.md)
records the comparison. Compare results
within one version. List and suffix changes can change party and block counts
even if a site is unchanged.

In older Shields simulations, Playwright could approve a cross-origin
permission check locally. A recorded 204 on that check does not establish
contact. A later upload may have reached the server even if the server
would have refused permission. The reader identifies those rows, keeps
their positions for inspection, excludes them from contact totals and
withholds the affected comparisons. Original JSON retains the measurements.
New simulations use Chromium's own permission exchange. Filtering applies
to the measured page and attached frames, including eligible redirects.
The separate policy lookup is outside this simulation. A shared worker can
already be running when observed. Its traffic makes the visit partial.

The scanner tries to collect traffic from isolated frames and worklets.
Attachment can miss early traffic, so a separate target still makes network
coverage partial. A new window can send data before the scanner closes it.
A browser-generated HTTP upgrade does not count as a remote redirect.
When a server answers with a redirect the browser cannot follow, the source
can still have received data. The contact log excludes attempts Chromium
identified as failing before connection and reports an aggregate count.

Missing bodies, including some Blob uploads, can sometimes be read back from
Chromium. The scanner checks a browser-reported length, skips multipart
recovery and limits follow-up reads to 64 per visit within the same
12 MiB transient budget. The general decode limit remains 64,000 bytes.
When the scanner has attempted synthetic input, unambiguous outgoing
headers can also authorize a literal check of an omitted, uncompressed
text/plain upload through 512 KiB in v3.38 (256 KiB in v3.37). Chromium
returns the whole body or nothing. It must match the declared byte
length. In v3.38 each follow-up spends its declared length at dispatch,
even on a failed or discarded read. At most 24 full 512 KiB checks fit
in the same 12 MiB visit budget, fewer when other requests use it.
Only matches to this visit's known test values survive the read.
Recipient and dispatch checks still apply.

This check leaves typing and analytics coverage partial. It does not
decode encoded values or apply to sockets. A larger body can contain a
test value beyond coverage. Compare like scanner versions only. A stalled
field read can leave evidence of a send without a confirmed field count.

Before v3.33, HTTP times usually start at browser attachment while socket
times include setup. New HTTP offsets include setup too. Socket times
use the scanner's receipt of events, so close timings cannot prove order.
In Chromium 159 and 160, repeated rows with zero bytes and zero duration
can reflect reuse across frames. Earlier positive transfers still count.

### Gaps in a v3 recording

- **Network.** A visit records up to 1,500 requests. The visits share
  [proxy and time budgets](../README.md#limits-you-should-know-before-depending-on-it).
  From `sbl-v3.33.0`, a resolver failure, blocked port, refused upgrade or
  request header overflow makes affected network coverage incomplete.
  The proxy is shared across a scan's visits, so a gap can qualify several
  arms. Earlier reports can lack this warning. A recorded navigation error
  alone cannot identify where the connection failed. Plain HTTP header
  blocks are bounded at 256 KiB. Before any request bytes are sent, the
  proxy can try up to four validated addresses from one DNS answer under
  the same connection deadline. Non-proxied WebRTC UDP is disabled. A
  WebRTC relay can use TCP through the proxy and its traffic and host
  are outside the report's HTTP observations.
  Before `sbl-v3.6.0`, a single proxy refusal could contribute twice to
  `probes.network.omittedCount` and appear in every visit. Ignore that
  field and any corresponding loss count in older JSON highlights.
  A partial visit still gives a lower bound. The original JSON remains
  available for verification against its manifest.
  Service Workers may register. Before `sbl-v3.16.0`, their presence always
  made network coverage partial. The scanner now requires the startup script,
  matching worker identities and agreement between Chromium and Playwright
  on each service worker's requests, including repeated sends. These two
  observations come from the same browser. They cannot prove delivery.
  From `sbl-v3.17.0`, a queued subresource request can stay in the log
  when the scanner verifies its document, frame and loader and finds
  that no service worker for that origin had started loading. The check
  uses the requesting document's origin, including its port. A worker
  controlling that document can also handle requests to other origins.
  A logged attempt alone cannot establish a typing leak. An unresolved
  interception still keeps HTTP coverage partial. The scanner withholds
  the uncertain destination and retains any verified earlier redirect.
  From `sbl-v3.31.0`, the scanner uses the client's address and observed
  registration scopes to attribute a service worker response. A worker
  can handle a request to a different host. A missing or ambiguous scope
  can leave a response unattributed. Chromium can also report a response
  before the scanner observes the worker's activation. In both cases the
  network row keeps its service worker flag. A later activation does not
  assign the earlier response to a script. A count of zero for a script
  therefore does not rule out a locally handled request.
  Earlier per-worker counts can miss or misattribute responses.
  From `sbl-v3.32.0`, an activated script remains eligible while a new
  version waits. Version 3.31 could undercount responses during an update.
  Compare the underlying network rows before interpreting a change.
  No count can establish whether the worker contacted a remote server.
  Shared worker traffic
  is recorded only after attachment. Shared workers and missed worker
  sessions keep HTTP and WebSocket coverage partial. A complete network
  record does not establish complete fingerprinting coverage.
  WebSocket observations include frame counts and bytes in each direction
  without message contents. They are separate from HTTP totals. A request
  row alone does not show delivery. The same-site endpoint count covers GA4, Meta,
  TikTok and Zaraz patterns outside their usual collection hosts. A same-site
  request count includes all supported formats and can include several requests
  per endpoint group. Neither count can establish server-side processing or forwarding.
  From `sbl-v3.21.0`, Google Ads, X, LinkedIn, Snap, Pinterest, Bing and
  Reddit checks read explicitly URL-encoded forms. An undecoded body
  leaves the result partial even when the URL supplies an event or a
  contact field. Older scanners could report complete coverage in this case.
  Before `sbl-v3.33.0`, those seven checks could assign an event to a bare
  request. Earlier reports cannot distinguish a default from an explicit
  event with the same label. Current views omit those labels and retain
  requests and separate field evidence. The recorded JSON is unchanged.
  Comparing event names across that boundary can suggest a false change.
  From `sbl-v3.31.0`, the scanner checks supported contact fields within
  nested Zaraz JSON. A contact field in a client object does not establish
  an event. An unreadable POST body on the collection path leaves coverage
  incomplete without assigning an event. The scanner recognizes Clarity
  collection requests without decoding the opaque payload. The reader
  treats older Zaraz groups and all such Clarity groups as incomplete.
  Before `sbl-v3.31.0` a Zaraz POST could leave no event group at all.
  The reader flags this gap from the recorded request path without
  inferring any particular field was sent.
  An empty identifier list on a partially read message cannot establish
  absence.
- **Browser state.** Cookies and storage are snapshots. Values can appear
  and disappear between reads. A cookie with an explicit expiry can have
  less than half a tenth of a day remaining and round to zero. Its session
  flag determines whether an expiry was recorded. Browser expiry cannot
  establish server retention. A key's phase records when the scanner first
  saw it. The page may have written it earlier. The report includes storage keys, IndexedDB
  database names and Cache Storage names across frames, omitting values.
  Earlier snapshots sample up to 12 frames for local and session storage.
  Keys outside that sample can first appear at the final read.
  From `sbl-v3.33.0` we exclude a frame that has no storage partition only
  when the page and browser agree it has an opaque origin and both web
  storage reads fail. Its script behavior still matters.
  Database and cache names are read only at the end, in the default bucket.
  Earlier visits can miss stores in embedded frames. From `sbl-v3.23.0`,
  the scanner removes [Playwright's partitioning override](https://github.com/microsoft/playwright/blob/v1.66.1/packages/playwright-core/src/server/chromium/chromiumSwitches.ts)
  on its own browser. It resolves the [Chromium storage key](https://github.com/ChromeDevTools/devtools-protocol/blob/master/pdl/domains/Storage.pdl)
  on each frame's browser connection and reads each partition once.
  The same origin and name can occur in multiple partitions. Their
  serialized keys stay in memory. Missing frame connections, unreadable
  keys and the five-second inventory deadline limit coverage. Scans
  supplied with another browser retain that browser's configuration.
  From `sbl-v3.6.0`, local and session value sizes use UTF-8 bytes. Older
  sizes count UTF-16 code units. A name-only database or cache has no
  measured size, even if an older report lists zero. HttpOnly identifies
  an HTTP-set cookie. A script write attempt cannot identify which cookie
  survived or whether the browser accepted the write.
  From `sbl-v3.28.0`, [investigation clues](investigate.md#interpret-cookie-evidence)
  can identify matching names and hosts, explicit rejections and changes
  between snapshots. A missing clue cannot rule out a write. A local
  recording can add page script activity. Its two windows cannot cover
  every frame or worker, and enabling the profiler can change the visit.
  Browser API calls alone cannot establish an intent to fingerprint.
- **Document coverage.** A page can detect the observer and behave
  differently. A quiet result cannot tell us what another visitor would see.
  A canvas drawn in one frame and read through another can leave two sets
  of calls without a match. A final read cannot recover documents that left
  earlier. From `sbl-v3.33.0` the scanner limits coverage for lost documents,
  including a possible frame replacement after a history update. A changed
  top document also limits counts when reading earlier reports.
  The v3 observer leaves listener inspection to the separate investigation
  checks. It recognizes implied mutation flags and avoids replaying option
  getters. Stack locations are evidence supplied by the page environment.
  They can be missing or misleading. Enough font checks with unknown callers
  to affect a match now limit coverage.
- **Fingerprinting events.** Each instrumented document or worker has
  600 slots for auxiliary observations. Earlier scanners could miss every
  later signal after a chart filled the log with text measurements. From
  `sbl-v3.25.0`, a less frequent API can replace the latest retained event
  from the busiest API if that brings their counts closer. Within each
  API the earliest events survive. In 3.25 a later chart measurement
  could displace the tenth font family from one script and remove a finding.
- **Font and client hint evidence.** From `sbl-v3.26.0`, each document or
  worker also keeps the first check of up to ten distinct primary families
  per script. It tracks at most 600 script addresses and 600 script and
  family pairs in total. It can read the calling stack for up to 6,000
  additional font checks refused a log slot. Scripts sharing a host keep
  separate identities when their addresses differ. Calls without a usable
  script address cannot qualify. For array arguments, the probe keeps
  the first request for each of the eight recognized high-entropy hints.
  Repeated names in one array count once. Only calls missing from
  the log contribute extra evidence. Neither script addresses from stacks
  nor font names appear in the finding.
  Each dropped or replaced log event counts once toward loss even if it
  helped establish a finding. Call counts can be lower bounds. Exhausting
  the extra capacity can still hide late activity. Any log loss keeps
  coverage partial and blocks a clean negative fingerprinting decision.
  The separate observer for WebGL, audio and WebRTC has its own limits.
- **Matching related calls.** From `sbl-v3.33.0` and private observer 16,
  a canvas must have at least ten distinct text code points when it is
  read at 16 by 16 or larger. We discard pending text on observed dimension
  assignments, reset, bitmap transfer or an untransformed full clear.
  The earlier rule counted text cleared before the read, so a routine emoji
  support check could match. Earlier counts use UTF-16 units. A single
  character can use two units. The recorded maxima can come from different
  canvases. Neither the drawn text nor the purpose of the script is known.
  This is a call history. It cannot establish which pixels still contain
  text. Clipping, transforms, attribute changes and copying between
  drawing surfaces can make it miss work or overcount.
  WebGL needs a returned unmasked vendor or renderer string and a
  `readPixels` call at least 16 by 16 on the same context. Other exports,
  smaller samples and object-valued dimensions can go undetected. The
  observer leaves GL errors to the page and cannot confirm pixel delivery.
  Offline audio requires another measured operation on the same rendered
  context. Live analysers still count as calls. Node constructors and
  factory methods map to the same operation. Earlier totals cannot establish
  order or context identity, so do not compare these counts across versions.
- **Reading fingerprint counts.** In v3 JSON, `count` depends on the signal.
  For canvas readback it counts matching canvases. For canvas font measurement,
  WebGL, audio and WebRTC it counts matches across observed contexts. A single
  match can involve many calls. The report and SARIF show matches alongside
  available method counters, such as `evidence.measureTextCalls`. A missing
  counter cannot establish zero calls. Counts group activity by signal for
  the visit. For example, the canvas font count includes measurements in
  matching contexts. The scanner lists a script domain separately when its
  log shows at least 20 distinct font settings for that domain. Other scripts
  can contribute to the measurement count even when just one domain is listed.
  A read after `drawImage` can have no named script, even when the observer
  traced the copied drawing to a canvas with text.
- **Client Hints attribution.** From `sbl-v3.27.0`, a call to
  `getHighEntropyValues` qualifies once if its array contains at least one
  recognized high-entropy name. Only qualifying calls contribute to `count`,
  `evidence.calls`, `scriptDomains`, `realms` and `evidence.requestedHints`.
  The names can include a low-entropy hint requested alongside a high-entropy
  one. The record does not link each name to a particular caller or include
  returned values. When the log fills, later callers requesting an already
  recorded hint can be absent. Earlier scanners combined all calls when any
  one qualified. Their original JSON retains the pooled evidence. The report
  and SARIF withhold high-entropy caller and realm attribution for those scans.
- **Scrolling.** The scanner normally requests scrolls to 35, 70 and 100
  percent of the initial document height. From `sbl-v3.6.0`, the original
  document must acknowledge all three commands and a final check within
  five seconds. Chromium reports the page dimensions and position before
  the commands and after the observation period. The viewport height must
  match. A long page must end farther down than it started, at or beyond
  the original bottom. A page that fit at the start must still fit.
  The scanner scrolls the top-level document only. It does not scroll
  inside nested panels or follow new content below the original target.
  These checks cannot establish which intermediate sections were visible,
  whether all deferred content loaded or what a person intended.
  A timeout, error or unverified endpoint leaves the phase partial and
  rules out a comparison. The report omits the page dimensions and offsets.
  On timeout, `scrollTimeoutAt` may identify the last operation the scanner
  was waiting for. It cannot explain the delay. Earlier scanners could
  mark a timed-out scroll complete.
- **Typing.** From `sbl-v3.22.0`, six attempts per visit include entries
  that did not persist. Discovery looks at up to 1,500 field candidates
  and searches up to 1,500 elements for open shadow roots per document.
  A larger document cannot yield a complete typing result. The scanner
  sets a field value by script and dispatches input, keyup and change.
  It can miss listeners requiring keydown, keypress or trusted events.
  The transmission count excludes matching request addresses for Google
  search suggestions, ArcGIS address lookup, Nominatim search, Bing
  suggestions and Algolia indexes. This exemption excludes neither a
  request body nor an alias. From `sbl-v3.33.0` excluded sends make the
  result partial and are counted separately. A truncated search is
  partial. Older reports can lack that information. A complete test
  describes only the exercised fields and qualifying third-party or
  aliased traffic. Fields that could not be exercised and transmissions outside the recording window can
  leave gaps, including sends during page teardown. From `sbl-v3.19.0`,
  the scanner checks field and frame visibility, disabled fieldsets and
  inert ancestors. From `sbl-v3.21.0`, search hints include multi-line fields
  and compound names. Ambiguous labels can still lead to misclassification.
  A missing label reference can leave a test partial. In `sbl-v3.23.0`
  and `sbl-v3.24.0` it could also prevent discovery of later shadow roots.
  From `sbl-v3.25.0`, that field stays untested and discovery continues
  within the remaining budget.
  These checks cannot establish that a person could reach
  a particular field. A handler may send the value and clear the field
  before readback. A confirmed send remains visible with partial coverage,
  even when no field retained the value. From `sbl-v3.6.0`, if a
  relevant outgoing message during typing could only be partly inspected,
  the result is partial. Known matches remain visible. From `sbl-v3.20.0`,
  the scanner checks gzip data in binary WebSocket messages within its
  decompression limits. Earlier versions could miss these transmissions
  even when the typing test appeared complete. An HTTP body the
  scanner could not fully capture can also make beacon coverage partial.
  From `sbl-v3.33.0` the typing test allows 16,384 individual checks of
  decoded fields across eligible addresses, bodies and socket messages
  per visit. The scanner can rule out a group of fields together, then
  checks possible matches individually. Repeated values can consume the
  allowance. A skipped check leaves coverage partial, even without a match.
  Compare coverage before drawing conclusions about a change in traffic.
  Starting with `sbl-v3.7.0`, requests, typing evidence, WebSocket messages
  and beacons share one cutoff before DNS enrichment. A later response
  cannot confirm a dispatch that was uncertain at that cutoff.
  From `sbl-v3.31.0`, a match on a plain HTTP request needs a recorded
  response from that hop. The scanner can read a status from Chromium’s
  [responseReceivedExtraInfo event](https://github.com/ChromeDevTools/devtools-protocol/blob/master/pdl/domains/Network.pdl#L1641-L1663)
  when a single response is unambiguous and there is no redirect. This
  includes responses hidden from the page by cross-origin rules. A status
  cannot establish that page scripts could read the response. Chromium
  can report outgoing headers even if the proxy never connects.
  A server can also receive a request and close
  without replying. Both can leave an inconclusive result. An earlier
  redirect with its own reply still counts. Older reports lack a link
  between a specific request and its typing match, so the reader withholds
  HTTP matches to a host with an unanswered plain HTTP typing attempt.
  Comparisons across scanner versions are withheld.
- **Comparisons.** A visit window runs from initial load through the typing
  phase, excluding separate policy retrieval. The windows can differ.
  Visits can overlap and appear to come from the same public IP address.
  The site may link them, throttle requests or change what it returns.
  Separate browser profiles cannot isolate that effect.
  We require matching recorded final origins and paths, devices, scroll
  and typing settings. Query values, fragments and changes to page content
  cannot be compared. For saved reports check the original targets, final
  pages, visit order, profile and method as well. A declared scenario or
  staging pair calls for independent confirmation that the two pages
  served the intended task. Consent choices in older reports and controlled
  studies require an observed activation and
  matching signals after it. A matching default can persist across a click.
  The comparison includes activity before the click. Older scanners lack
  the activation check, so the reader withholds consent comparisons.
  Scanners through `sbl-v3.6.0` could record a skipped frame or consent
  timeout as a complete search, or a timed-out policy search as a missing
  link. Some 3.6 builds fixed this without a version change. The reader
  treats those negative results as unknown. It also limits consent
  coverage through `sbl-v3.20.0` because a control search could stop early.
  Recorded controls remain visible. Rerun a permitted visit with a current
  scanner to check for missing controls or a policy.
  Before `sbl-v3.20.0`, a separate cookie settings link could obscure a
  visible first-layer choice in the same page or in an embedded frame.
  Before `sbl-v3.21.0`, incidental links could also cause unrelated clicks,
  and the control search could end early without indicating partial coverage.
  Consent and typing checks now include inline `srcdoc` frames with a
  verified inherited origin. Opaque origins preclude interaction.
  From `sbl-v3.23.0`, a generic dialog needs evidence of a privacy choice
  beyond the words “cookies” or “consent”. Some translated labels are
  recognized only for observation. A missed banner or control remains
  possible, especially in unsupported languages. The hosted scanner never
  selects a consent option. In controlled tests, TCF interpretation needs
  matching consent and legitimate-interest vectors for multiple purposes.
  Publisher restrictions limit what can be inferred. OneTrust uses
  site-specific group IDs. From `sbl-v3.30.0`, OneTrust needs a positive
  interaction count, distinct groups and one applicable banner-closure
  timestamp. Cookiebot needs a saved stamp and explicit marketing and
  statistics flags for a verdict. Either state could have predated the
  click. Ambiguous scope, changes between cookie reads and an overflow of
  the separate 500-cookie consent limit prevent a cookie verdict.
  The reader withholds earlier judgments when the original observations
  cannot establish those conditions. It still checks a stored file against
  its writer's rules, including earlier two-permission Google readings
  and typing counts on visits that would now lack coverage.
  A matching signal cannot establish compliance.
- **Policy.** Only the lead visit attempts a separate read of a linked
  policy page. Those requests are outside the main counts. Missing links,
  incomplete text and context outside a quoted passage limit the result.
  From `sbl-v3.31.0` the title or first visible, unlinked `h1` must identify
  the policy. The current scanner skips recognized tutorials, templates
  and lists of notices. These checks can still miss genuine policies or
  mistake an article for a notice. The scanner
  samples its address and up to 250,000 characters of visible text every
  250 ms for up to 13 intervals within a four-second evaluation limit.
  The last sample must show a complete document after three unchanged
  intervals, or six below 3,000 characters. From `sbl-v3.32.0`, a short
  read must reach the last of the 13 intervals. A refusal on the shared
  proxy leaves a short read unverified because the scanner cannot assign
  that refusal to a specific page. A later replacement can still escape
  detection. The reader withholds short reads from earlier versions,
  including 3.31, and excludes recognized
  topic archives such as `/issues/privacy`. Longer reads can still contain
  incomplete text. Confirm the applicable notice manually.
  From `sbl-v3.34.0`, complete readings can include a SHA-256 digest
  over the visible text with whitespace runs collapsed to one space and
  both ends trimmed. Excerpt offsets count UTF-16 code units from zero.
  A digest of truncated text cannot verify a complete notice. The local
  checker compares a separately obtained copy without uploading it.
  Wording with conflicting or qualifying context stays in a separate
  review list. Read linked disclosures and check the applicable date.
  An unmatched service name on one page cannot establish nondisclosure.
  A shared Google tag host can also serve Analytics or Ads. Only a successful
  script response on the container path qualifies for the Tag Manager
  name check. Even then, execution and the destination account are unknown.
- **CNAME comparisons.** A new first-party alias, target registrable domain
  (including private suffixes) or identified service can trigger a regression
  alert. When only the target hostname changes within that domain and
  service, the comparison lists both names in a note. A hostname change
  alone cannot establish a change in ownership or data use.
- **Global Privacy Control.** In a fresh control profile, Chromium 159 left
  the JavaScript property absent. Chromium 161 exposed a getter returning
  `false` in the page, frame and worker controls. Neither sent a GPC header.
  A site checking only for property presence can behave differently across
  these browser versions. When requested, the scanner sets the
  `Sec-GPC` header and attempts to expose `navigator.globalPrivacyControl`
  to page scripts. A GPC comparison requires the expected navigation
  header state for both visits. From `sbl-v3.6.0` the scanner also reads
  the top-level page signal once after navigation. The original reply can
  arrive while the scanner reads the title and text of that same document.
  The scanner stops accepting replies when the text check ends or the visit
  expires. A missing reading withholds a GPC comparison. A replacement
  document prevents comparisons using that visit, even at the same URL.
  Historical reports can show a header-only comparison. Neither check
  establishes the signal in worker scripts,
  delivery on every request or how a server interpreted the signal.
- **Sharing.** The public scanner expires unlisted v3 links within seven days
  of the scan and has no share-count cap. [Self-hosted scanners](v3-share-retention.md)
  can shorten the window or refuse new saves at a limit. Check the expiry
  time on the report. Stored copies and cached PDFs can persist longer.
  [Redaction](../lib/v3/redaction.ts) can miss sensitive information in
  hostnames, paths, names of cookies or storage keys and policy excerpts.
  Check the JSON before sharing. Keep unlisted IDs and links private.

### The scan browser's HSTS preload list

Chromium stops applying its built-in HSTS preload list 70 days after the
browser build. This can change whether a request starts on HTTP or HTTPS
and which redirects appear. Check the report's Chromium version and the
[toolchain record](toolchain-epoch.md). For the version in your checkout,
run `node scripts/chromium-hsts-preload-cutoff.mjs` after `npm ci`.
Its estimate uses the browser version tag's commit time. The
[preload test](../lib/scan-browser-hsts-preload.test.ts) checks behavior.

The [September 2026 comparison](toolchain-epoch-2026-09.md) included a
browser whose preload window had ended. The
[November](toolchain-epoch-2026-11.md),
[December](toolchain-epoch-2026-12.md) and
[January](toolchain-epoch-2027-01.md) records document the estimates
for later versions. A cutoff estimate alone cannot tell you which build
served a particular visit.

### Hosting and release boundaries

Follow the [self-hosting guide](../README.md#self-host). Restrict inbound
access and add independent outbound controls where the host supports them.
Release 1.0 does not verify an independent egress backstop and does not
re-verify log retention. Both gates were removed on 2026-11-11.
Review the [provider controls](operations.md#health-checks-and-provider-controls)
separately.

## Data Attribution

The [v3 entity catalog](../lib/v3/entity-catalog.ts) maps known domains
to services and organizations. Reports record its digest in
`provenance.engineVersions.entityCatalogDigest`. The historical
[tracker and service catalog](../lib/tracker-catalog.ts) is a separate,
US-biased list maintained in this repository under AGPL-3.0-or-later.
Neither catalog covers every service. A match cannot establish why a
particular request was sent.

Shields decisions use the [adblock engine](https://github.com/brave/adblock-rust)
compiled to WebAssembly and a pinned snapshot of Brave's default filter
lists. A filter match and a catalog label are independent observations.

From `sbl-v3.29.0` the simulation uses the requesting document when
available. It excludes the iOS- and Android-specific lists and keeps the
snapshot's default cookie-notice and mobile-app promotion network rules.
It can satisfy selected GET and HEAD redirects
with [inert local resources](../lib/v3/scanner/shields-replacement.ts).
From `sbl-v3.30.0`, the scanner matches a local response to the specific
visit and handles service workers and frames whose page has gone away.
Unresolved route outcomes limit coverage. In `sbl-v3.29.0` a local
response could look like a remote contact, a block could disappear or
a frame navigation could be evaluated against its own address. Repeat
those measurements before relying on the counts. The simulation never runs
replacement scripts supplied by a list. A blocked request with no
supported replacement is aborted.

CNAME checks use the observed request window, DNS results and applicable
document exceptions. The simulation applies a wildcard such as
`google.*` only at a recognized ICANN suffix. A tenant of a private
hosting suffix does not inherit that exception. These checks can identify
matching aliases after collection. In versions 3.29 through 3.32 a
generic third-party ping rule could match an unrelated hosting provider.
The reader withholds these uncertain filter-only aliases and dependent
typing labels. New visits check a substitute hostname in memory only.
They cannot undo contact or demonstrate that a particular Brave version
would have stopped it. Capture gaps, unobserved workers and truncated
network evidence limit negative findings. Compare reports within the
same scanner version and recorded conditions.

The [dependency inventory](../THIRD_PARTY_INVENTORY.json) records license
evidence. The checked lockfiles do not establish licenses for 79 third-party Cargo packages or any of the 31 filter-list sources.
Release 1.0 requires no human license review. See
[supply-chain assurance](supply-chain-assurance.md) for the scope of
dependency checks, reproducible builds and artifact attestations.

## Historical v1/v2 measurements

The rest of this document describes the **historical Node scanner and its
report formats**. Its worker instrumentation, visit order, two interactions,
PDF policy reader, percentile rules, storage limits and sanitizer apply to
those reports. Use the [v3 limits](#important-limitations) for live scans.

A historical HTTP 200 visit with no title, screenshot, storage or fingerprint
events can leave too little evidence to identify the document. For v1 the
reader withholds the page judgment in two cases. A single document with only
image or stylesheet resources, at most three requests and no cookies leaves
the content unclear. So does a redirect to another address with at most
twelve requests and multiple document records. Either pattern could describe
an ordinary site. Neither establishes a challenge. The site directory still
shows the recorded activity with the limit attached.

[Historical verification](verify-a-report.md#historical-v1v2-reports)
checks the report, sidecar, index and local transparency log.
OpenTimestamps anchors cover only the entries beneath the head they name.
Later entries have no anchor in the published log until a maintainer
anchors a later head and commits the result. The weekly workflow was removed
in `2bffb6d1`. The [catalog](https://sitebehavior.org/catalog/) describes
test coverage and the [original calibration protocol](calibration-study-operations.md)
records its study conditions.

Durable jobs, once tracked as a release gate, belonged to the retired
`POST /api/scan` route and its private Node routes, so no visit is retried that way now.
The browser retry described above is independent of that queue.

<details>
<summary>Historical worker coverage, measurements and report storage</summary>

### Which workers run, and how the GPC signal reaches them

Historical v1/v2 Node visits blocked Service Worker registration and
observed dedicated Web Worker requests. In these reports SharedWorker
traffic and WebSocket activity are not recorded. The shared worker's
entry script can still appear in the page's request log.

The historical GPC implementation permits worker scripts from several URL schemes
(`http(s):`, `blob:` and `data:`) and attempts to deliver the signal into each
dedicated worker's own realm. The
scanner attaches a DevTools session to the measured page only, pauses each
dedicated worker (including workers spawned by other workers) before its first
statement, installs `navigator.globalPrivacyControl` inside the worker realm,
and reads the property back in the same evaluation. A worker counts as carrying
the signal only when that readback from inside its own realm returned `true`;
delivery is never inferred from the injection having been attempted. A worker
the scanner could not attest this way still runs, and is not counted as
carrying the signal: the run says so in its warnings and marks its request
evidence incomplete. To find workers it
never reached, the scanner checks its attaches against two records: a count of
the workers the page's documents constructed, and the browser's own record of
the dedicated workers the automation layer reports for the page, workers of
workers included. A worker started by another worker, or built through a
constructor the page-side count cannot see, therefore no longer stands in for
one the scanner never reached. Two narrow gaps remain. A worker inside a frame
the automation layer cannot place is missing from the browser record, so its
attach can still offset a page worker the scanner never reached, and a
dedicated worker started inside a `SharedWorker` appears in neither record (the
shared worker itself is disclosed). `SharedWorker` is the standing case:
Chromium does not expose shared workers to a page-scoped DevTools session, so
on a GPC-enabled visit a shared worker's realm never carries the signal (its
network requests still carry the `Sec-GPC: 1` header), and every such
construction is disclosed as unverified.
Every arm, not only the GPC arm, attaches the same page-scoped DevTools session,
holds each dedicated worker paused before its first statement, and installs the
same fingerprint observer inside it during that pause; only the GPC arm also
installs the signal, first, so for verified workers a GPC comparison differs
between arms only in the signal itself; an unverified worker is the remaining
one-arm asymmetry and is disclosed. The pause itself is a change to the visit in
every arm, baseline included: in local measurements of a prototype of this
install on one machine, it delayed each dedicated worker's start by 3 to 6 ms,
and a burst of eight workers by 7 to 8 ms. Every arm also holds each shared
worker the page starts at its main script, through one attacher for the whole
browser with a thread and a DevTools connection of its own, installs the same
fingerprint observer there, and lets a worker it held that way run with the
debugger off; no arm installs the signal into a shared worker. That hold is a
change to the visit too: in local measurements on one machine, a held shared
worker waited a median of 6 to 11 ms before its first statement, at most 51 ms
with the attacher alone under load and 11 ms in 40 whole scans. Three kinds of
shared worker run with the debugger on for a few milliseconds, until the
attacher's `Debugger.disable` reaches them: one whose first pause was at
another script or was not the breakpoint's, one whose main script ran before
the breakpoint took effect, and one the automation layer's own DevTools
session let run while the attacher held it. A `debugger;` statement such a
worker reaches in that window pauses it until then (about 1.7 ms, once, in
local runs). Each is counted as a worker the observer could not read. A
shared worker already running when the attacher reached it is sent nothing,
the debugger included.

A busy worker can answer the script query before its queued debugger
enable. An exact disabled-debugger reply on that session also counts as a
missed hold. The attacher immediately queues a disable after the enable.
An inactive debugger during the script does not prove those queued commands
have finished. The controlled check repeats the read after the script yields.
The readout requests no live script ID, accepts only the expected protocol
error and retains no source. A timeout or an unexpected reply cannot establish
coverage. This is the compatibility scanner. The v3 scanner still reports a
shared worker that it cannot instrument as a coverage gap.

A shared worker whose main script names itself with a `sourceURL` comment is
not read. Its script is parsed, and pauses, under the name the comment gives
and not at the worker's own address, so the attacher takes the worker's first
pause for one at another script and counts the worker as one the observer
could not read, as it counts a module worker with a static import (20 of 20
visits on Chromium 156 and 20 of 20 on Chromium 158, on loopback fixtures on
one machine). Whether the attacher could hold such a worker is a separate
question, not answered here. Reached only after its script began to run, it
is counted the same way and at once, because the attacher asks the worker's
debugger which scripts it has compiled and does not go by a script's name (40
of 40 visits on Chromium 156 and 40 of 40 on Chromium 158, reached 30 ms and
250 ms after the worker was let run).

The few milliseconds named above are a worker that answers the attacher. One
whose breakpoint the browser refuses, or leaves unanswered for the bound on a
command, 5 seconds, with no pause by then, is not held: it is counted as a
worker the observer could not read, and the debugger goes off at that moment.
One that answers its breakpoint and not the question behind it waits with the
debugger on up to the same bound. One more command then decides: a worker
that answers it with no pause first is counted the same way, and one that
answers nothing more stays as it is, with the debugger on, and is counted
unread when the visit's results are read. No worker that stayed was seen in
either state with Chromium 156 or 158 in the measurements here; both are
written out against a scripted browser. The 6 to 11 ms a held worker waits
are small scripts, and the wait grows with the script: in one run on one
machine (Chromium 156, 20 visits each), a worker script of 3.2 MB waited a
median of 236 ms before its first statement with the attacher on and 66 ms
with none, where a one-line script waited 12.6 ms and 4.1 ms. An earlier run
on the same machine gave 125 ms and 35 ms for the large script: about three
and a half times the wait with no attacher both times.

### What one report covers

Site Behavior Lab reports what happened during automated Chromium visits from the configured scanner instance: one completed visit for a single report, or one completed visit per condition for a comparison. Optional durable execution, which belonged to the retired `POST /api/scan` route and no longer runs, could abandon an attempt whose execution, publication, or status coordination was lost and retry it once, so the target could see an extra visit that was partial or that completed before its result was lost; report evidence is never merged across attempts.

### What the counts describe

Retained request counts can be a lower bound for the same instrumented visit when capture is incomplete. Cookie and storage snapshots can change in either direction and are not monotonic lower bounds. None of these counts establishes what an ordinary browser visit would have done: blocking Service Workers, suppressing navigation, or typing a sentinel can change which requests occur. Requests made by a dedicated Web Worker are recorded (worker sessions attach to the page's network manager), but Service Workers are blocked at context creation so none runs, a SharedWorker's own traffic beyond its entry script is not recorded because the recorder is page-scoped, no WebSocket activity is recorded at all, neither the connection nor its messages (Chromium surfaces sockets only through a listener the scanner does not subscribe to, so the handshake never enters the HTTP request log either), and storage keys are read from local and session storage in the top frame only; IndexedDB and Cache Storage are not read. When the end-of-visit storage read fails, or is cut at its bounds (a key longer than 1,024 characters, more than 1,000 records, or the key or value totals reached), the storage evidence reads as incomplete: r2 reports record the loss, and v1 reports carry a fixed warning, though v1 reports measured before it existed carry none. The storage read taken after the verification reload is never published on v1. The one a consent-mode visit takes just before its consent click is published on v1 only when the page then left the recorded site before its state was kept, and the warning for that departure already marks storage incomplete. Neither adds the storage warning.

Two properties of the browser automation layer shape the request log as well. While request routing is active, which is the whole of a visit, it aborts any request whose URL ends in `/favicon.ico`, and any redirect that began as one. Such a request appears nowhere in a report; the same path with a query string loads and is recorded. The layer also turns the browser's HTTP cache off for the visit, so a repeat request that an ordinary browser would answer from that cache goes to the network and is recorded again.

A request the scanner's own route guard refuses is not sent and has no row in the request log. The guard refuses a host it cannot verify as public, a port other than the scheme's default, a URL longer than 16,384 characters, and a scheme other than HTTP or HTTPS. What a report records in its place is a line that begins "Blocked a request" or "Blocked a non-HTTP(S) request" and gives the address as reports publish addresses, for the first five distinct addresses of each kind, and then one line saying that more were blocked.

### The two bounded interactions

Each visit is otherwise passive (no scrolling or clicking) except for the consent-banner click and active input probe; an after-scrolling check, described below, scrolls its page only once its own report is built. The probe types a synthetic, non-personal sentinel into supported fields already in the viewport, blocks native form submission and every navigation started while it runs, whether or not the probe caused it, and watches retained requests for that value leaving the site. A blocked navigation never loads: it is left out of the request log and names no recipient, and r2 reports record it as lost request coverage, so the visit's request evidence reads as incomplete. In a Brave Shields block simulation, a request carrying the value that the engine stopped never left the browser and names no recipient either, from synthetic-sentinel@6 (earlier versions named it). A request the scanner's own guard refused, to an address that is not public or could not be verified, at a URL that is not HTTP, or past the visit's request budget, still names its recipient: the page sent the value, and the refusal is the scanner's, not the site's. One that would have carried the value to a third party, a request whose URL or body the probe could not read in full (including one past its capture bounds), a field it could not test or that refused the value, a probe that had no time to start or whose own work failed, and a page that left the recorded site before or during the probe each leave the input check incomplete rather than reporting that the value stayed. A page that leaves the recorded site keeps only the evidence from before it left: when it leaves before the scanner has read its state, the request, cookie, storage and fingerprinting evidence reads as incomplete, and when it leaves while the probe runs, the request and fingerprinting evidence does. v1 reports, which have neither a quality block nor detector status, record each of these with fixed warnings (for the input check after a page left the site, the warning that already said so). v1 reports measured before the newer warnings existed, which include every committed v1 report, carry none, so their evidence and input check can read as complete where a blocked navigation or auxiliary page, a page that left the site, or an incomplete check lost them. Focus, input and blur handlers can run and send requests. Offscreen fields, constrained number/date fields and failed attempts count as omitted coverage, not site prevention. A field the page hides or renders at zero size is never a candidate: it is neither typed into nor counted as omitted, so a page whose only fields are hidden finishes the input check as complete. Auxiliary pages (a popup, or a link or form that opens a new window or tab) are blocked and their requests left out of the request log; r2 reports record that as lost request coverage and newer v1 reports carry a fixed warning, so the visit's request evidence reads as incomplete. The scanner does not navigate away to flush recorders: teardown-only transmissions are not measured. These observations are lower bounds and do not cover login flows, later steps, untested fields or other frames.

### CNAME uncloaking

Separately, the scanner uncloaks CNAME-disguised trackers (third parties hidden behind a first-party subdomain) by resolving first-party subdomains' DNS CNAME chains to known tracking services (the curated catalog first, then the broader Brave Shields lists); this is a bounded, best-effort step that depends on current DNS resolution and that tracker coverage. It follows each subdomain's chain for at most ten CNAME lookups, the bound the reviewer-side reference instrument uses. From `dns-cname-chain@6`, a chain still going at that bound, or one that comes back to a name it has passed, has not ended: a tracking service among the names it did follow is reported as a cloak, and otherwise the chain counts as a lookup that failed, described below. Before @6 the bound was three lookups and a chain it cut was read as the whole chain, so a tracker four or more aliases down was missed while the findings read as complete. It looks up at most ten subdomains per visit; with more left, one never looked up may be a cloaked tracker, so CNAME cloaking findings read as incomplete, also beside a cloak it found (r2 reports record the loss, v1 reports carry a fixed warning, though v1 reports measured before it existed carry none). A lookup that fails leaves them incomplete too, since the subdomain it was for may be a cloaked tracker: an r2 report records the loss, and publishes any cloak another lookup found beside it (from `dns-cname-chain@5`; before that no r2 report could be built for the visit), and a v1 report carries a fixed warning for it. v1 reports measured before that warning existed carry none, so one that published a cloak beside a failed lookup reads its CNAME cloaking findings as complete unless candidates were also left past the bound. The step also needs three seconds of the visit's 45-second budget to start. With less left, no subdomain is looked up at all: an r2 report records the step as skipped and records the loss, but a v1 report carries no line for it, so a v1 report of such a visit reads its CNAME cloaking findings as complete although none was looked for.

### Advertising-pixel event decoding

Advertising-pixel event decoding reads the events Meta/TikTok/X pixels fire from the request itself; standard-vocabulary event names are stored verbatim and site-defined names are generalized to "custom event", while populated advanced-matching identifier fields are detected by checking that a known identifier parameter carries a non-empty value; the value is inspected only transiently in memory and never persisted, exposed, semantically interpreted, or hash-validated (the platforms document the values as hashed; that is not verified). Because the visit is passive and not logged in, advanced-matching identifiers usually appear only on interaction-gated flows (checkout, sign-in, form submit), so a passive visit reports the events fired far more often than the identifiers attached. A multipart form body, the shape a page's `FormData` beacon sends, is read field by field; one the decoder cannot read completely (a file part, an unexpected part header, or broken framing) keeps the fields it did read and is recorded as a decoding gap rather than as a body with no events.

From `sbl-v3.33.0` the GA4 and Adobe decoders exclude digits embedded
in unrelated words when reading scroll-depth labels. Older percentages
may reflect a product name such as `ga4_scroll_depth`. The stored summary
cannot reconstruct the original label. Compare like scanner versions.

From `sbl-v3.33.0` the Google Ads decoder reads the fields inside an
[enhanced conversions envelope](https://support.google.com/google-ads/answer/15097349).
Earlier email labels could come from a version marker, another field or a
diagnostic code. Readers withhold that inference. Other identifiers may also
be placeholders. Recognizing a parameter does not identify a person. The
new checks exclude common empty markers and their common hex digests.
Snap, Pinterest, Meta and TikTok field variants were tested with controlled
messages. These checks cannot establish which formats are in active use.
A matching request format on an unrelated host cannot establish forwarding.

From `sbl-v3.33.0`, unrecognized event or contact structures in TikTok,
Snap and Adobe Web SDK messages limit field coverage. Older summaries
cannot establish that the entire message was read. Readers keep positive
fields and withhold a clean result. X purchase labels now require a positive
decimal amount or quantity. Older reports cannot distinguish those inputs
from other numeric spellings, so readers withhold that label. A matched
request does not establish that anyone bought anything.

At more than 256 unique consent signals for a platform and host, coverage
becomes partial. The scanner retains the latest message for each distinct
combination of consent states. This preserves competing states after the
click cutoff but loses earlier timing detail. Embedded frames can contribute
signals for a different site.

### The privacy-policy cross-check

A privacy link can lead to a hub that links onward to the policy. A
company name missing from that hub tells us nothing about the policy.
The reader withholds the cross-check for the reports identified in
[SBL-CORR-2026-005](https://sitebehavior.org/corrections/policy-hub-reads/),
including their redacted replacements. Stored text results alone cannot
identify all such pages. Check the document the scanner actually read.

An archived `honors-gpc` match records nearby signal and verb text.
It can describe the signal or a conditional promise, and a shortened quote
can omit the signal. It does not establish that the site honored a request.
Only direct, unqualified combined sale and sharing denials in the retained
sentence support a cross-check. For older tables the reader treats missing
Comscore and VWO mentions as unknown because trade names could be missed.
The same applies to Meta and X in unversioned reads before the standalone
name matchers in `36c4f0f8`, including undated reads.


Historical reads made between `dca67976` (24 July 2026 UTC) and
`f7370fb5` (23 September) could include script, style, template and
noscript text. A loader can name a company without a reader seeing that
name. The stored match lists and quotes cannot identify where a match
came from. For visits in that interval before detector @7, the reader
withholds the cross-check when it sees positive name or statement matches.
This affects 220 policy cards in the 23 December review, including 218
that previously counted companies as named. It does not establish that
any particular match came from code.

A separate caution applies when another visit in the report read more
than twice as much policy text at the same displayed address. The reader
withholds the shorter read's cross-check. The ratio is a conservative
review threshold. Redacted URLs can coincide and pages can change, so
the difference alone cannot prove a partial load. A check of a selling
or sharing statement also needs usable pixel evidence before it can
report no observed contradiction.

In the Node measurement pipeline, `policy-text-cross-check@16` treats
consecutive spaces, tabs and line breaks as a single space when matching
service names. A PDF can split a name into several text items. HTML can
also contain more whitespace than a reader sees. Earlier summaries retain
the match lists without the full text. If a service could have been named
by a multiword alias, an earlier non-match is unknown. Positive matches
remain visible subject to the historical exceptions above. The new rule changes neither the recorded length nor the
limit on the original text. Compare detector findings only within the
same detector version. This change is separate from v3 policy discovery.

The privacy-policy cross-check is a bounded extra read on the Node scanner: it reads the HTML page or direct PDF the site links from the scanned page (through the scanner's connect-time SSRF guard, after the request log is closed so the read never inflates the report's counts) and runs conservative sentence-level text matches, quoting each matched sentence. Inside a quoted sentence, an email address (also one written with `[at]` or `(at)`), an `@` handle, a URL with a scheme, a `www.` host, a host with a path, and a phone-shaped run of nine or more digits (seven or more after `+`, with at most two spaces, parentheses, dots, slashes, or dashes between digits) are replaced with `[redacted]` before publication, and the quote then ends in "..." like a length-capped one: the scrubbed sentence is kept as evidence but is never compared against the visit, because removing text can change what the sentence appears to promise. The scrub can miss and can over-remove: a bare hostname is kept, because ordinary words such as "Sites.Sale" are host-shaped, and so is a shorter number, such as a seven-digit local number, or one whose digit groups are separated by a spaced dash; a statute range joined by a dash or slash (`1798.100-1798.199`) and a date followed by a time read as phone-shaped runs and are replaced, which costs the citation or the date but keeps the claim. Each PDF is parsed on its own thread, bounded by an 8 s deadline (shortened to what remains of the scan), by V8's heap limit, and by 256 MiB of the thread's heap and external memory, read every 100 ms. Since `59402b6d` (still policy-text-cross-check@13), a parse that exceeds a bound, that leaves a memory reading unanswered for 20 polls (at least 2 s, since a poll counts only when it runs), or whose thread, once running, refuses five readings, is recorded as a failed policy read, and none of its text is compared. Builds before that fix, from the parse thread's arrival (`bb6806a9`, still policy-text-cross-check@5) on and @13 included, stopped reading the thread's memory after one refused or unanswered reading, as happened whenever the thread started after the first poll. The earlier @5 builds parsed PDFs on the scanner's own thread with no memory bound at all. So a report from any build from policy-text-cross-check@5 to that fix can hold a PDF read that passed the memory bound. PDF bodies are capped at 8 MiB and 64 pages and are accepted only when the complete extracted text fits the detector's 400,000-character text ceiling. Since policy-text-cross-check@12, HTML policy text is held to the same rule: a read that stops at 400,000 characters, or after visiting 20,000 page nodes, is recorded as a policy read that failed, and none of its text is compared, so a policy that long, or one on a page that large, is not cross-checked at all rather than in part. Cross-checks before @12 kept such a read as if it were the whole policy and recorded no sign that it stopped, so a company the policy names past that point is missed. A report from one of them therefore treats a stored read within 5% of 400,000 characters as possibly cut and lists none of the observed companies it did not find as unnamed. Every v1 report does the same, new featured gallery legs included, because v1 records no cross-check version, so a v1 read that long lists no company as unnamed even from @12, where it is a whole policy. A read an earlier cross-check cut at the node bound can be shorter, and a report cannot tell it from a complete one. Only same-site policy links and known policy-hosting services (Termly, iubenda, and similar) are attributed to the site, so another company's policy (a Cloudflare challenge page's link, the reCAPTCHA badge's Google policy) is never analyzed as the site's own, and the check is skipped entirely when the page load failed. The policy text is the page body without its script, style, noscript and template content, so a vendor's loader code on the policy page (a Clarity, Segment, Google Analytics or Meta Pixel snippet) never counts as the policy naming that vendor. The read counts only when the page it lands on is itself a policy: a link that points at or redirects to the site root, or back to the scanned page when that page has no policy path, a redirect that drops the policy path, a page whose title or top-level heading announces that it was not found or that an error occurred, and a page with no policy title, heading, or policy wording are all recorded as a policy read that failed, and none of their text is compared. Only the title and top-level (h1) headings are checked for that announcement, so a missing page announced only in a smaller heading or in running text can still be read as the policy. The checks are conservative in the other direction too: a real policy can be recorded as a failed read, for example one in a language the matcher does not cover, one titled only with a compound such as Datenschutzinformationen, one served at the root of a separate privacy subdomain, or one reached through a redirect to a path the matcher does not recognize as a policy path. A failed read is disclosed as such and compares nothing. Cross-checks before policy-text-cross-check@9 read the policy page a fixed second after it began loading, so a read shorter than 3,000 characters from one of them, or from a v1 report, which records no cross-check version, can be the page before its policy arrived: such a read supports neither an omission nor a statement, and the report says the cross-check was not established. Cross-checks before policy-text-cross-check@10 can also have read a privacy hub, a page that links to the policy without containing it, as the policy, so the companies their omission cards list may be named in the policy itself. @10 and later withhold an unlabeled hub with under 3,000 characters of prose that links to another policy document, and judge only pages written mostly in Latin script. @10 counted that prose in the page's whole text, so a hub that keeps its prose in a dialog it has not opened or a tab it has not selected, as Walgreens' privacy center does with its consent manager's preference center and two of its tabs, was read as the policy. Since @11 the prose of a closed panel, a dialog (a dialog element, or an element with the dialog or alertdialog role or marked aria-modal) or a tab panel that the browser does not render, does not count; text the page folds into a collapsed section or otherwise hides in place still does, as a policy's folded sections must. So a hub with 3,000 characters of prose outside its closed panels is still read, and a policy titled with only the site's name that links to another policy document and keeps all but 3,000 characters of its prose in tabs it has not selected or dialogs it has not opened would be withheld as a hub. When the text without closed panels cannot be read in full, the whole text is measured, as @10 measured it. The link search inspects a bounded number of links and keeps at most twelve candidates; when it does not cover every link, a link it never reached may be the policy, so privacy-policy findings read as incomplete even beside a policy it read (r2 reports record the loss, v1 reports carry a fixed warning, though v1 reports measured before it existed carry none). It can miss policies without a discoverable link or hosted on an unrelated corporate domain, image-only PDFs, misread unusual phrasing, and cannot interpret legal definitions, so its findings are documented discrepancies to review, never legal conclusions. The check also reads one sentence at a time: a limit stated in the sentence before or after a matched statement, such as a notice that applies only to job applicants, is not applied, so a limited statement can be compared as if it were unconditional. The check also ends a sentence only after a period, question mark, or exclamation mark, so a heading or list item without one is read as part of the sentence after it: its words can appear in the quote and can change whether that statement matches.

### Comparison modes, and the order the two visits ran in

GPC comparison mode runs two sequential visits, one without GPC and one with it. Shields comparison mode runs one classification-only visit and one Brave Shields block-simulation visit. From the July 13, 2026 randomization release onward, the two visits of a completed comparison attempt run in randomized order so time-ordered site behavior is not systematically assigned to the same arm across scans. Post-release v1 report warnings name the visit that ran first; post-release v2 JSON records `AB` for baseline first or `BA` for variant first. Comparisons captured before that release used a fixed baseline-then-variant order and carry no order record. A report's comparison section says which visit ran first from its order record; without one, it says the order was not recorded and, when the two visits' recorded start times differ, names the visit that started first. A before/after pair states no order, because its labels already give it. A single two-visit report is not counterbalanced; only an aggregate containing independent AB and BA pairs can make that claim.

### Consent comparison

Consent comparison mode runs one visit that clicks the banner's accept-all choice and one that clicks reject-all: the click targets known CMP controls first (OneTrust, Cookiebot, Didomi, Usercentrics, TrustArc, Sourcepoint, and similar, including consent iframes and shadow-DOM hosts), then a conservative exact-label match ("Accept all", "Reject all", "Only necessary cookies", and similar whole labels only), on the banner's first layer only; choices hidden behind a settings layer are not navigated. Banner presence varies by scanner location (many CMPs only gate EEA/UK/California traffic), so a visit where no control could be clicked is disclosed as pre-consent and the report makes no claim about the choice. A banner search that did not complete (out of time, failed, unable to read every frame, or interrupted by a page that moved), a click on a control that never visibly responded, and a verification reload that left the recorded site each leave the consent-banner findings incomplete; v1 reports say so with the consent line they already carry. In observe mode with consent verification on, the scanner reads once whether a banner control is visible, and when that check cannot complete the consent-banner findings read as incomplete too (a fixed warning on v1, though v1 reports measured before it existed carry none). Early v1 reports counted a click when the scanner sent it. Later versions required a visible reaction from the control. A v1 report cannot tell you which rule applied or whether the site saved the choice. R2 reports also record bounded TCF/OneTrust readbacks and state whether registration was verified or contradicted, only a weak banner-transition signal was seen, or verification was unavailable or failed. The weak banner-transition signal needs a banner read before the click and a read after it that searched every frame able to show a banner; a frame that detached during the read counts as searched. A negative read that could not search some attached frame is left out, so it can never supply the "banner gone" half of the transition. That rule arrived with `consent-r2-v5`; an r2 report whose methodology records `consent-r2-v4` could hold such a partial read as "not visible". Even verified r2 request evidence spans before and after the click, so trackers in the reject-click visit can be pre-choice traffic, strictly-necessary vendors, or processing claimed under legitimate interest; that finding is an observation to review, not a violation ruling.

### The Brave Shields block simulation

An unchanged result applies only to the metrics named in that comparison.
For example, a page can make fewer requests overall while its third-party
request and cookie counts stay the same. Check total requests and direct
blocks separately. A direct block can also prevent later requests, so the
difference in totals need not equal the count of blocked requests.

The historical scanner used Brave's open-source
[`adblock` Rust crate](https://github.com/brave/adblock-rust), compiled to WASM,
with a snapshot of the `default_enabled` lists from Brave's filter catalog.
Use the report's own engine, Playwright and list versions when interpreting
a match. The Node compatibility code in this checkout uses the base
`shields-request-context-v2-adblock-rust-0.14.0-request-method-v1-playwright-1.66.1+subject-validity-v5+detector-coverage-v2+fingerprint-surface-v2`.
The r2 producer adds the phase-kernel, boundary-state, consent,
resource-budget, proxy-traffic, service-worker-block,
detector-accountability, ServiceRole-taxonomy, GPC worker-application,
active-probe, auxiliary-context-block and worker-fingerprint suffixes in
`provenance.methodologyVersion`.

With request-context v2 and request-method v1, the historical scanner
matched each routed request using its HTTP method and initiating document.
An ordinary subresource used its requesting frame. A subframe navigation
used the parent document, and a non-HTTP inherited frame such as `about:blank`
used its nearest HTTP(S) ancestor. Main-frame navigations were excluded
from blocking and match counts. Playwright could leave redirect follow-ups
outside the route handler. The engine used the source URL transiently and
omitted it from the public v1 report.

The simulation covers network rules only. It omits cosmetic rules and
handles CNAME cloaking in a separate DNS step. Counts describe this
combination of engine and filter lists. Establishing a relationship with
Brave's actual blocking would require paired browser measurements.

It is Site Behavior Lab's list-based simulation, and on a page's requests to its own site it can differ from Brave Standard. The simulation applies every list to every request. Brave's default Standard setting drops the matches of its two large default lists (Brave Default Adblock Filters and Brave Default Privacy Filters) for a request that is same-site with the document that made it, and keeps three small lists on for such requests (Brave First Party Adblock Filters, the cookie notice blocker and the mobile app promo blocker), per brave-core at `c664e847` (`components/brave_shields/content/browser/ad_block_engine_wrapper.cc`, with the `kBraveAdblockDefault1pBlocking` feature disabled by default). Brave's published policy says Standard applies no network-level list blocking to first-party requests at all; its Aggressive setting applies the lists to them. In the last 300 committed reports by name (2026-09-07 to 2026-10-19), 1,205 of 13,874 matched requests (8.7%, in 168 reports) were to the page's own site, and in 39 reports they were the only matches. On everydayhealth.com on 2026-10-25, Brave Stable 1.98.60 in Standard mode loaded the site's own `gtm.js`, `gtag/js` and five GA4 beacons, all of which the simulation's engine would block. Report counts are not adjusted for this difference. The snapshot also includes "Brave IOS-Specific Filters", a default-enabled list that Brave loads only on iOS and never on desktop; none of 22,298 matches in local measurements depended on it.

### What a result does not generalize to

A completed visit can end before network activity settles. The reader
flags the scanner's time-window warning and visits where more than half
of retained unblocked requests have no recorded response. A withheld
host label can stand for different destinations. Even a successful
response does not recover the name. A count of cross-site hosts uses
the labels the visit retained, including distinct subdomains. The count
of service matches may cover only part of that traffic. Ownership groups
now include linkedin.com and licdn.com, based on [LinkedIn Engineering's
account of its CDN](https://www.linkedin.com/blog/engineering/archive/connection-coalescing).
These domains still count as crossing a registrable-domain boundary.

Differences in either comparison can also reflect timing, experiments, cache state, consent state, or bot detection. Comparisons count as two rate-limit tokens and hold one scan slot until both visits finish. Results are not universal claims about what every visitor will receive. Sites can vary behavior by browser, region, IP reputation, account state, consent state, automation detection, or time.

### What a percentile mark is ranked against

A cohort's percentile marks are computed from one visit per site, and a visit whose request log hit the 1,000-row cap or was otherwise incomplete is left out of the distribution. Those visits are disproportionately the heaviest pages, so the published marks tend to sit below the marks the whole cohort would give, and a card that reads "at or above the 90th-percentile mark" can overstate where a site ranks. In the primary cohort of the statistics generated on 2026-11-09 (85 ranked sites), the newest visit of ten sites was left out, one capped and nine incomplete: three of those sites are ranked by an older visit instead and seven are not ranked at all. Counting those ten visits at the third-party request counts they did record, which are floors, moves the 90th-percentile mark from 147 to 194 and the 95th from 209 to 488; for third-party domains the 90th moves from 29 to 37. Five of the nine incomplete visits are incomplete only because the scanner's own route guard refused one or more of their requests (see the request log limits above), and they include three of the heaviest pages in the cohort. The published marks are not adjusted for this, and these figures move with every corpus refresh.

### Where reports are stored, and for how long

The historical scanner stored shareable reports on the configured report store (filesystem or Cloudflare R2) with 128-bit random IDs behind a date prefix. The JSON endpoint and the PDF export have the Node per-client limits (120 reads and 10 PDF renders a minute). On the Cloudflare Containers topology, `GET`/`HEAD` requests for runtime report HTML/RSC, the printable rendering, and both generated social cards share an additional atomic Durable Object quota of 120 requests per client and 1,200 globally per fixed minute. The JSON endpoint (`/api/reports/:id`) and the PDF export (`/api/reports/:id/pdf`) have quotas of the same kind: 120 per client for the JSON, 10 per client for the PDF, and 1,200 globally for the two together, apart from the pages' 1,200. The PDF's per-client figure counts requests, where the Node limit counts renders, so a PDF request that ends without a render still spends one. The PDF has no global figure of its own: how many PDFs render is bounded by the container's single render slot, not at the edge. A global bucket is one allowance for everyone, so about ten addresses at their own caps (an IPv6 /64 counts as one address), or a hundred at twelve requests a minute each, can use up the API routes' bucket, and every other reader then gets 429 on the evidence JSON and the PDF until the minute turns. The page routes have had the same property since their global cap was added. Before the JSON had an edge quota, no number of addresses could do that to it, and the price was that nothing bounded what the world could make the container read; the bound is the trade that was chosen. Refusals are fail-closed and `no-store`, and any other method on `/reports/*` or `/api/reports/*` is answered at the edge without reaching the container (405, or the CORS preflight for `OPTIONS` on the API routes). Those runtime routes are request-rendered and re-check store expiry every time, so Next's Full Route Cache cannot retain an expired report. The historical store pruned reports by age and count and omitted inline screenshots. The immediate result could show a screenshot. For live v3 storage see [configuration](configuration.md).

The Node scanner’s “Inspect this connection” and “Check after scrolling” options were removed in November 2026. Their immediate results could carry one of two additional fields alongside the screenshot, a departure from [RFC section 15.2](scan-report-v2-rfc.md). No published schema, stored report, export or PDF includes either field. Legacy readers still validate those immediate results.

- `inspection` summarized the call stacks of requests to one published address. The visit could save an ordinary single report without that summary.
- `scrollCheck` compared a quiet window with scripted scrolling. It could record answered hosts, unresolved request counts, call-stack hosts, bounded GA4 and Adobe event labels and filter-list matches. A match did not establish blocking. These visits saved no report.

The retired optional durable queue kept its active payload in a separate application-encrypted Durable Object record containing only scheme + host + path and scan options. It excludes IP/client hash, Turnstile and access tokens, headers, cookies, screenshots, evidence, and results. An inspection is refused while the durable queue admits scans, so no durable payload names one, and so is an after-scrolling check. Non-content scheduling metadata is unencrypted but contains no target or client identity. The active ciphertext is deleted on every terminal outcome and hard-bounded to 75 minutes; Cloudflare platform recovery snapshots may retain application-encrypted copies until their own retention window expires.

Static reports under `public/reports/` are different from filesystem share reports: they are committed, public, and retained until removed from git. They are useful for reproducible public evidence and gallery pages, not private or temporary scan results.

### What publication redaction generalizes, and what it can miss

Saved reports pass through the sanitizer described in `docs/scan-report-v2-rfc.md` section 9; its public-string rules are named in each r2 report's normalization identity (currently `public-string-policy-v4`). A hosting tenant label, the first label of a registrable domain under a shared provider suffix such as `akamaihd.net` or `netlify.app`, is generalized to `{label}` when the whole label holds a dashed or underscored IPv4 address, when the label is at least 32 characters long with five or more separate digit runs, or when one of its segments, split on `-` and `_`, is a Unix timestamp in seconds or milliseconds (ten or thirteen digits starting with 1), a run of sixteen or more digits, a hex token of sixteen or more characters holding both digits and letters, or a token of sixteen or more letters and digits with at least three separate digit runs. A shape inside a segment does not count on its own: `user12345678` and `zdeadbeef1234` stay verbatim. The RFC's section 9.1 describes generalization only for subdomain labels left of the registrable domain; r2 reports also count each generalized tenant label in `privacy.redaction.subdomainLabelsGeneralized`, so that count is not limited to labels left of the registrable domain. The shapes close the per-visit patterns seen in published reports, not every identifier a provider can mint: a dashed IPv6 address, a shorter token, a sparse token whose label has fewer than five digit runs, and a numeric id that is neither a timestamp nor sixteen digits long survive, a ten-digit id starting with 1 reads as a timestamp, and a version-like label such as `v1-2-3-4` is generalized too. Platform default hostnames, such as Heroku's `example-app-1234567890ab.herokuapp.com` and a Cloud Run service URL, are a site's stable address and stay verbatim. A site whose own host carries such a tenant label cannot be scanned, because its report could not keep a stable subject. A saved r2 report holding a string a later rule removes is no longer served and is not rewritten; the public instance stops serving saved reports at seven days and its bucket deletes them at eight. A committed report holding one is replaced for privacy under a new report ID (see `docs/corrections-ledger.md`); the replacement reduces what is served, and git history and earlier release archives still hold the original bytes.

### Reading the fingerprinting section

The fingerprinting section is an observation layer, not a definitive accusation. API calls such as canvas, WebGL, audio, or WebRTC access can be legitimate. Behavioral heuristics currently cover canvas readback after drawing, repeated canvas font measurement, WebGL entropy reads, offline audio rendering, WebRTC peer-connection setup, and third-party listener coverage; comparison runs are still required before making stronger claims. The two listener findings, session recording and input monitoring, count only event listeners registered on the scanned page's top document, its window and its elements. Listeners a frame registers on its own document add nothing to them, whether the frame is the site's own or another company's, so a recorder that runs inside an embedded frame is not reported; a frame's canvas, WebGL, audio and WebRTC evidence is still read. Fingerprinting evidence ends with the visit's last read, taken once the page goes quiet (or a short wait runs out) and the visit's bounded interactions have run, often within seconds of loading; fingerprinting that a page starts after that read is not in its report. On October 29, 2026, the report missed at least one later signal in all six walmart.com visits and missed audio in two of five npr.org visits. In a separate one-visit comparison, 47 of 48 loaded sites showed no additional kinds at the later read. See [the timing study](audit-2026-10-17.md), section 15. When the observer reads a frame but cannot attribute every event listener to the script that registered it (a call stack that fills its 512-frame bound with no third-party script in it, or more script origins than it tracks), it keeps that frame's canvas, WebGL, audio and WebRTC evidence and event counts, withholds the frame's session-recording and input-monitoring findings, and marks the fingerprinting evidence incomplete. Reports whose fingerprint detector is `fingerprint-observer@4` through `@7` read only the 64 frames nearest each registration, so a frame whose own framework registered listeners deeper than that, as React's commit traversal, YouTube's embedded player and some consent dialogs do on news pages, marked the evidence incomplete, and in the page's own frame withheld those findings, although no third-party script was involved; `fingerprint-observer@3` discarded such a frame whole. Its canvas and font-measurement bounds work the same way: a frame that uses more than 256 canvases, draws more than 256 distinct characters on one canvas, or draws a string longer than 4,096 characters keeps everything but its canvas-fingerprinting finding, and a frame that measures more than 128 distinct strings or 128 fonts, or a string or font longer than 4,096 characters, keeps everything but its canvas-font finding; either marks the fingerprinting evidence incomplete, and the API call counts are never bounded. A recommendation widget that fits its headlines by measuring each character and character pair, as Taboola's does, crosses the measured-string bound on ordinary text layout, so on such pages the canvas-font finding is withheld rather than published from layout calls. Reports whose fingerprint detector is `fingerprint-observer@6` or earlier discarded the whole frame at any of these bounds, so a page whose own frame ran such a widget published no fingerprint call or finding from that frame. A session-recording or input-monitoring finding that names a script origin with no publishable registrable domain (a path-style S3 host, a bare IP address, or a host that is itself a public suffix) is withheld whole, publishable origins included; the report says so (a fixed warning on v1, a recorded capture loss on r2) and treats listener findings as incomplete, though v1 reports sanitized before this warning existed carry none. The canvas heuristics read page canvases and OffscreenCanvas 2D contexts in the page alike: text drawing, pixel readback and font measurement on an OffscreenCanvas feed the same heuristics with the same thresholds, and an OffscreenCanvas export through convertToBlob is recorded, once its promise fulfills, as its own API, canvas.convertToBlob, never as canvas.toBlob, so an export still pending when the visit's evidence is collected is not recorded. A page canvas whose control was moved to an OffscreenCanvas with transferControlToOffscreen is read as showing that OffscreenCanvas's text. Text drawn on one canvas is traced into another canvas's readback only through drawImage, including drawImage of a bitmap made by transferToImageBitmap or createImageBitmap; any other route, such as an ImageBitmap handed to a bitmaprenderer context or a pattern made with createPattern, is not traced, for either kind of canvas. The observer hands the page its own promise for each promise call it records (convertToBlob, createImageBitmap, OfflineAudioContext startRendering, RTCPeerConnection createOffer and setLocalDescription), settling as the native one does, one microtask later, so a rejection the page leaves unhandled still reaches the page's unhandledrejection listeners. WebGL is observed on both kinds of canvas in the page. Canvas, font and WebGL use inside each dedicated worker the page starts is recorded by the same observer, installed in that worker before its first statement, and read back into the report at the same two moments as the page's own evidence, from workers whose document is still the page's current one: a worker of a document the page navigated away from is not credited. A worker the scanner cannot tie to its document, most often one that ends within a second on a busy page before it can confirm which document started it, is never credited either: it marks the visit's fingerprinting evidence incomplete when it recorded any call, and costs nothing when it recorded none. Reports whose fingerprint detector is `fingerprint-observer@8` or earlier marked the evidence incomplete for such a worker even when it recorded nothing. The heuristics apply to the page and to each worker separately, so text drawn in one and read back in another (drawn in a worker and read from an image the worker handed to the page, or drawn by a worker onto a canvas the page transferred to it and then exported by the page) counts as separate calls in each and does not by itself match a canvas heuristic, and font measurements split across them are counted the same way. A dedicated worker whose evidence cannot be read in full, for example one still in the middle of a task when the evidence is collected (a worker the page has just terminated included), one whose evidence has not all reached the scanner by then, or one the browser reported but the scanner never reached, marks the visit's fingerprinting evidence incomplete, with a fixed warning and a recorded capture loss. Two gaps remain for dedicated workers, and a visit in either can still read complete. From `fingerprint-observer@15` the scanner pairs the dedicated workers the browser reported with the ones it reached by each worker's script address, so a worker of another address no longer stands in for one it never reached. Workers from the same address are paired by number, not by which ones, so an extra worker from that address the browser did not report can still stand in for one the scanner never reached. Reports whose fingerprint detector is `fingerprint-observer@14` or earlier compared the two totals only, whatever the addresses. And a worker that has ended is read at the last state the scanner received from it: if the browser reports its end before its last message arrives, what the worker did in its last moments is missing. Whether the browser ever does that has not been measured. Canvas, font and WebGL use inside each shared worker the page starts is recorded by the same observer too, and read back at the same two moments: one attacher for the whole browser, on a thread and a DevTools connection of its own, holds each shared worker at its main script, before its first statement, while the observer is installed, then lets it run with the debugger off. A shared worker's evidence is credited to the page only when it started under the main document that is still the current one when the evidence is read, and its script is of that document's origin; otherwise it is read like a worker the scanner cannot tie to its document. A shared worker the attacher reached only after it had begun to run, for example one that started before the hold could land, or one the automation layer's own DevTools session let run while the attacher held it, had no observer before its first statement and is never read: it marks the visit's fingerprinting evidence incomplete, as does one whose evidence cannot be read in full, and so does every shared worker of a visit the attacher could not serve, as long as the scanner's own DevTools connection to the page lasts. So does one that went away while the attacher held it, before the observer's install answered: the automation layer's release can let a held worker run, and the report of that resume can arrive after the worker is gone or not at all, so whether it ran is not known (from `fingerprint-observer@12`; earlier observers excluded it as having run nothing). One that went away after the install answered had the observer in place before any statement it ran, and is read like any other (earlier observers excluded it and dropped what it recorded). A module shared worker with a static import is always reached that late, since the module it imports runs before its main script. From `fingerprint-observer@13` the attacher learns that a shared worker had begun to run before it was reached by asking the worker's debugger which scripts it had already compiled. Earlier observers went by the order in which the browser reported the main script's parse and its breakpoint's answer. On Chromium 156 that left a worker whose main script named itself, reached late, waiting with the debugger on for a pause that could not come, counted unread only when the readout stopped waiting for it. A shared worker the attacher never reached that ended within 10 ms of starting cannot be shown to have run any code or none: the report says so in a sentence of its own ("The page started 1 shared worker that ended within 10 ms, before the fingerprint observer could reach it, so whether it ran any code is not known.") and still marks the fingerprinting evidence incomplete, on r2 under a capture-loss detail of its own. Chromium gives a shared worker no Worker constructor, so a shared worker cannot start a dedicated worker. Worklets are not instrumented, and on the rare visit where the scanner's DevTools connection is unavailable, the scanner cannot see that a shared worker started at all. A gap remains when that connection is lost while the evidence is read: a shared worker the attacher had not yet reported to the scanner, and any shared worker of a visit the attacher could not serve, is then counted nowhere, and the visit's evidence can read complete. The same can happen with the connection intact if the browser answers the scanner's frame query before it reports the worker; a review saw that order in 0 of 1,114 runs on test pages, which bounds it on those pages and does not rule it out. Reports whose fingerprint detector is `fingerprint-observer@9` or earlier did not instrument shared workers at all: a shared worker the page started marked the visit's fingerprinting evidence incomplete, although what it did was not observed. In a consent comparison, an r2 report places each fingerprint detection and call count before or after the click only when the read taken just before the click covered every frame and every worker realm; a frame, dedicated worker or shared worker that could not be read at that moment, or a shared worker that ended at once by then, therefore withholds every r2 fingerprint detection and call count of that visit, the page's own included, while its v1 report, which has no phases, keeps them. One that could not be read only after the click marks the evidence incomplete without withholding them. Reports whose fingerprint detector is `fingerprint-observer@9` or earlier withheld them for every shared worker the page started before the click. Older reports did not observe OffscreenCanvas 2D work, or canvas, font and WebGL use inside a worker, at all: a v1 report whose methodology token lacks `+fingerprint-surface-v2`, and an r2 report whose fingerprint detector is `fingerprint-observer@4` or earlier (its methodology then also lacks `+worker-fingerprint-v1`), can read quiet for a page that drew, measured or read back text only on an OffscreenCanvas, or fingerprinted only inside a worker, and its fingerprint event counts omit that work. A v1 report that records no token does not say whether it observed that work, so it may read quiet, and its counts may omit that work, in the same way. Reports measured before 2026-07-20 may show a WebGL detection recorded under the earlier single-signal rule (a WebGL parameter read or a pixel readback, where the current rule requires both); report pages label it as that earlier rule and present it at info level, not as a heuristic match.

A page's scripts can tell the observer is there. It runs in each frame beside the page's own scripts, in the same JavaScript context, and the scanner does not try to hide it. On a local fixture page (measured on 2026-11-10 with the scanner's Chromium 156.0.8078.4 under Playwright 1.64.1), a script on the page found the observer's function on its window under the name `__siteBehaviorLabFingerprintSnapshot`, called it, and read back the observer's count for that frame. The same script saw that the methods the observer wraps no longer report native code, while methods the observer leaves alone still do; the ones checked were canvas `toDataURL`, `toBlob`, `getImageData`, `fillText`, `strokeText`, `measureText` and `drawImage`, `addEventListener`, and the `RTCPeerConnection` constructor. Looking is not recorded: that page's report read as a page that made no fingerprint-like call. A script that detects the observer can behave differently while it is being observed, for example by not fingerprinting, and a report cannot show that this happened. A quiet fingerprinting section therefore describes what ran during one visit by a browser a page could recognize as this scanner's, and it does not establish what the site does for other visitors.

The 2026-12-23 rerun with fingerprint-observer@16 found one change to
that visibility check. On the private scanner the wrapped `RTCPeerConnection` constructor retains its name and reports native code
when inspected with `Function.prototype.toString`. The canvas methods
and the snapshot function still reveal the observer. The returned
string cannot establish that a function was untouched.

The same fixture measured a frame that a page creates. A script appended an `<iframe>` and, before that task ended, took canvas `toDataURL` and `getImageData` from the new frame's window and applied them to a canvas of the top document, on which the top document had drawn text. The observer was already in the new frame when the script first reached its window, so both reads were counted, and the new frame was read with the page's own (two frames of two). The canvas heuristic did not match. The same drawing and reads matched it when all of them were made in the top document, and when all of them were made inside the new frame. Each frame's observer keeps its own record of a canvas, and the heuristic needs the drawn text and the read in one record; here the top document's observer recorded the text and the new frame's observer recorded the reads. That visit's report showed the two reads among its API counts, no canvas finding, and nothing marked incomplete. So canvas work that a page splits between two frames in this way is counted as calls and is not flagged by the canvas heuristic.

Not tested: whether any real site does either of these things; the font, WebGL, audio and WebRTC evidence split between frames in the same way; other ways for a script to reach a window (a popup, a `srcdoc` frame, a frame of another origin); whether a page can make the scanner read a count other than the observer's own (the scanner reads each frame's count by calling the function under that fixed name); and any browser build other than the one named. The fixture test `lib/fingerprint-observer-visibility-fixture.test.ts` repeats both measurements with each build's browser and fails if either result changes.

</details>

### Policy names and service ownership

A word in a policy may be a product name, a company name or ordinary prose.
Starting in `sbl-v3.33.0` a match on a known ambiguous word alone leaves the
name undecided. A policy can describe a category or use another trade name.
The reader withholds affected earlier name results because the original
search tokens and full policy text cannot be recovered. An older report
with no eligible policy link may have seen a link on a different domain.
See the [catalog review](v3-service-labels.md) before relying on ownership
counts or comparing historical labels.

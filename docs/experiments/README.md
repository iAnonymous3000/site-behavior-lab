# Investigate a privacy choice across pages

[Read the Mozilla example](https://sitebehavior.org/investigate/mozilla/) or
[open the private viewer](https://sitebehavior.org/investigate/). Start by
asking a question that a browser can answer. For example, after a saved
refusal, does a scroll request still carry the earlier analytics cookie?
Compare the original document with a new document in the same profile.

For a public domain you may test, [Investigate online](https://sitebehavior.org/investigate/live/)
automatically selects a bounded set of visits. It works in a browser
without local installation. [Online scope and verification](../online-investigation.md)
explains the differences from the locally planned studies below.

### Reading older and current journeys

The recorder writes `sbl-journey/2`. Readers also accept `sbl-journey/1`,
including the pinned Mozilla observations and plans. Findings are derived
from those inputs. The current reader separates a repeated event ID from a
changed one, verifies the default before highlighting a signal difference,
and reports readback on reopening separately from traffic.

Version 2 checks the form media type when reading ad fields sent by page
and frame requests. The recorder discards headers and field values. A
missing field in a version 1 form submission may reflect the old recorder.

Version 2 retains nonstandard HTTP statuses and explicitly recorded
browser policy blocks. Failed resolution or restricted proxy coverage
can withhold comparisons. A redirected non-document, non-GA4 row remains
unconfirmed. An incomplete other-beacon row cannot rule out a field.
These two row limitations no longer invalidate unrelated channels.
Regional defaults alone cannot establish which consent state applied.
Phrase checks ignore case, repeated whitespace and spaces before punctuation.
Compare measurements from like versions.

## Verify the example without visiting Mozilla

With Node 26.15.1 in this checkout, run the standalone check. It requires
no installed project dependencies.

```sh
node scripts/verify-mozilla-study.mjs
```

It verifies the exact plan and observation bytes, independently reconstructs
the conditions, checks the recorded requests, compares event IDs with cookie
aliases, and tests the published positive and negative observations. It never
uses the app's verdicts. A second route is to save the six plans and
observations from the [study index](https://sitebehavior.org/investigate/mozilla/index.json)
under their published filenames, then run `node scripts/verify-mozilla-study.mjs /path/to/downloads`.
These checks can detect substitution against the reviewed digests. Someone
who can replace both the verifier and the data can replace the expected
digests too. They do not authenticate the capture or establish current behavior.

| Plan | Reduced observations | Question | Profiles | Visits |
| --- | --- | --- | ---: | ---: |
| [Choices and signals](mozilla.json) | [controls](reference/mozilla.json) | What changes on the form, the homepage and VPN page? | 26 | 68 |
| [Other pages](mozilla-notices.json) | [notices](reference/mozilla-notices.json) | Are About and the two privacy pages alike? | 4 | 12 |
| [Prior visit](mozilla-withdrawal.json) | [withdrawal](reference/mozilla-withdrawal.json) | Which previously issued cookies accompany requests after refusal? | 2 | 10 |

All 90 scheduled document visits were retained. The series began on
2026-12-20 at 04:10, 04:28 and 04:30 UTC respectively using local headless
Chromium 159.0.8154.6, signed out. Pages reported the US. These were
development builds of the local instrument. The third series added a
pre-choice page and stricter interaction guards. The published reader
rechecks all three series. No earlier pilot, unlisted scanner report,
personal browser profile or raw network archive is part of this dataset.
Only the selected request rows are retained. The collection and current
analysis code need not have run at the same revision.

For an independent reading, look in `reference/mozilla.json` at
`/profiles/3/visits/0` and `/profiles/22/visits/0`. Follow the first
`page_view`, then the `form_start`, then the scroll rows with
`started >= scroll`. Check the response status, `wire.refused`,
`wire.ga`, `client`, `gcs`, `npa` and `started - confirmed`. Compare the
next document at `visits/1`. The 25% event preceded Save in each trial.
The later GETs carried 50%, 75% and 90%. The later POST carried 75% and
90%. Collapsing those requests into one list of depths loses the timing.

## Recompute the findings

From a trusted checkout, install the locked dependencies with npm 11.21.3.
The first CLI call compiles local TypeScript if necessary. The analysis
uses the saved file and makes no browser visits.

```sh
npm ci
node bin/sbl.mjs findings docs/experiments/reference/mozilla.json \
  --plan docs/experiments/mozilla.json \
  --expected-sha256 0d4772b71526bd5f9f9b9d203a4019958d46ee13d52b7d115ca3e209872ba357 \
  --format markdown
```

Omit `--format markdown` for JSON. `sourceSha256` covers the exact input
bytes. `planSha256` covers the plan's canonical UTF-8 JSON with sorted
object keys and original array order. Use `--plan` to bind the page indexes
and the statement tests to a separately reviewed plan. An observation file
alone cannot supply or authenticate the paths, field names or policy
sentences. A browser import does not check a separate plan. The browser
shows the digest for comparison. The published study checks both at build time.

## Test another site locally

Use only public pages you own or may test. Avoid signed-in sessions,
sensitive topics or paths, payments and real personal data. Check the
canonical address first. A redirect away from the planned document makes
that window inconclusive. The command makes real visits from your network.
The destination and embedded services can see your address. The Lab
receives no results. A temporary browser context does not make you anonymous.

```sh
npx playwright install chromium
node bin/sbl.mjs journey https://example.org/ --output first.json
node bin/sbl.mjs findings first.json --format markdown
```

The first test makes six visits, two per condition. For two pages, give
both HTTPS URLs before `--output`. Or use **Plan a private, multi-page
test** in the viewer, inspect the downloaded JSON and run the following.

```sh
node bin/sbl.mjs journey --plan journey-plan.json --output case.json
```

Use one to six distinct, simple public HTTPS paths on the same origin.
The plan rejects credentials, query strings, fragments, nonstandard ports
and executable selectors. File paths, comments and shell commands do not
belong inside a plan. Existing output files are never overwritten. Choose
a private directory outside this checkout. The writer uses an exclusive
staging file and a hard link. Use a filesystem with hard-link support.
Exit 0 means no flagged capture gaps, 3 means a case with incomplete
observations and 1 means an invalid invocation or a failed operation.
Review the saved case even after exit 0.

A profile timeout preserves earlier visits. Interrupt once to stop the run.
After browser startup the recorder can finish a partial case, marking
unfinished visits as closed. A forced exit may prevent saving it.
If the final link fails, exit 1 names the complete private `.sbl-*.tmp`
file in the output folder. Check its SHA-256 digest against the one
printed before moving it to a new private JSON file.

### Decide what to vary

- `default`, `gpc` and `dnt` run without settings actions. GPC and DNT
  pair a request header with a JavaScript property. `gpc-header` and
  `dnt-header` omit the corresponding property. The recorder checks the
  document request and the page reading. A mismatch disqualifies a trial.
- `markers` adds random test values to the URL query and fragment. The
  detector checks for those values in decoded GA4 page-location fields.
  The values are discarded. Pages can react to the added parameters.
- `untouched` scrolls the settings page without changing anything.
  `preview` selects the negative Analytics radio and leaves without Save.
  `analytics-off`, `preference-off` and `both-off` save in the page.
  The latter changes Preference first. `gpc-analytics-off` sets GPC first.
  `withdraw` visits the last planned page first, changes Analytics,
  reopens settings and then measures all planned pages again.
- `telemetry-off` uses a separate opt-out button and verifies the saved
  preference on reopening. A saved cookie cannot demonstrate which
  telemetry was actually collected.
- Use one to three rounds. The second reverses condition and ordinary page
  order. The plan must fit 96 document visits, including the controls.
  Each condition in each round gets a separate browser context. The
  order reversal helps expose carryover effects. It does not remove
  time, network, server-side assignment or regional effects.

### Review a settings plan before running it

Settings are site-specific. The supplied [example](mozilla.json) describes
two known English refusal radios, a success class and boolean keys in a
URL-encoded JSON cookie. The opt-out example uses an explicit opt-out
button and a cookie containing `true`. The adapter checks the planned URL,
radio value, visible label, restricted form shape, Save action, confirmation
and saved state. It prevents native form submission. Page JavaScript can
still make requests and act on clicks. No selector or label check can
guarantee the intent of an arbitrary page.

Never run someone else's plan without reading it. Check the current page,
all defaults and the number of visits. Saving a form can confirm other
preselected choices. In the Preference-only example Analytics stays on.
Only allow these tests when you have permission for those actions. The
following is an example for reproducing the main series after that review.

```sh
node bin/sbl.mjs journey --plan docs/experiments/mozilla.json \
  --allow-choices --output fresh-controls.json
```

A browser import has no capability to execute a plan. Unsupported dialogs,
custom widgets, other languages, redirects and challenges can require a
different test. Never work around a challenge. To study a policy, provide
the exact public sentence, its planned path and one of the supported
topics. A text match can be in a closed disclosure. The recorder reports
rendered-text and document-text matches separately. A topic supplies a
review question. It is not an automatic compliance decision.

## Read a result carefully

The recorder waits at least six seconds after DOM readiness, pauses
before Save, waits at least six seconds after confirmation, scrolls in four
steps and waits another six seconds. It records elapsed milliseconds for
the browser windows, including the starts of the choice and Save actions.
A scroll can also occur automatically when the browser focuses a control.
A timed association cannot establish what triggered a request.

The main frame uses Chromium DevTools Protocol request IDs and extra
header events. Redirected, duplicated or missing evidence cannot establish
a cookie match. Child frames and service workers use Playwright request
objects and their own headers. See [request timing](https://playwright.dev/docs/api/class-request)
and [worker request ownership](https://playwright.dev/docs/service-workers).
Clock alignment across these sources is approximate. There may be background
activity between documents. A worker serving a cached page request is
different from a worker making its own request. A 2xx observation cannot
prove downstream use or exclude all caching.

The recorder recognizes selected beacon formats, Google Tag Manager’s `/gtm.js` script,
Mozilla account flow and Stripe routes. It keeps selected GA4 event
categories, field-presence flags, page region, cookie-name presence,
approximate lifetimes and elapsed times. Within one profile, only a matching
identifier gets the same numeric alias. An ephemeral key and equality
table are discarded after the profile. Stripe values are never compared.
The account response is compared locally to parameters on visible or
hidden payment links in the document. The recorder does not follow those
links. It does not retain arbitrary request paths, cookie values, marker
values, form contents, raw payloads or header dumps.

Treat the results as sensitive. The site, reduced destinations, timing,
profile structure and digests can identify a case. Exports can be linked
to the source. A profile with a missing visit cannot silently disappear.
A gap also disqualifies later dependent windows in the same profile.
A failed or locally answered matching request cannot supply a successful
network match. Unknown results stay outside the tested denominator.
A zero covers only supported patterns within the observed windows.
Server logs, retention, redistribution and legal compliance remain unknown.

Each visit is bounded to 50 seconds, 1,500 observed requests, 192 retained
rows and an inspection budget. Each profile has three minutes and the run
has 35 minutes. The plan limit is 32 KiB and the case limit is 8 MiB.
The public destination proxy and browser sandbox remain active. Resource
limits can leave some windows inconclusive.

## Check the recorder on a controlled receiver

After the locked install and Chromium setup, run the following from the
project root. The fixture uses a loopback page, iframe and worker, with
synthetic identifiers and a separate receiver log. It compares what the
server received with what the reduced file says, including a multi-event
POST, the old cookie, a changed client ID and the new document. The
loopback exception belongs only to the fixture.

```sh
node node_modules/typescript/bin/tsc -p tsconfig.test.json
node scripts/rehearse-journey.mjs
node --test .unit-test-dist/lib/v3-journey.test.js .unit-test-dist/lib/v3-mozilla-study.test.js
```

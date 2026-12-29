# Checking what happened after an action

The [activity library](https://sitebehavior.org/investigate/actions/) and the
[public index](https://sitebehavior.org/agents/investigations.json) contain a
reviewed set of studies. The connector reads the same local snapshot. It
cannot open a target, accept a cookie, submit text or read a private file.

## Help someone choose a privacy step

Use [practical privacy steps](https://sitebehavior.org/investigate/privacy-steps/)
for a decision. The read-only `privacy_steps` tool accepts one fixed goal,
for example `{"goal":"repeat_ads"}`. Pick a goal from the advertised enum.
Never supply a URL, screen capture, account, real search or log. The static
page, tool and `privacySteps` in the index share the same reviewed text.

Start with the risk and the least disruptive action. Explain what to check
afterward and where the protection ends. For example, hiding an ad,
removing a single history item and deleting site data do different things.
Clearing a shared browser can erase someone else's preferences. A choice
stored in a cookie may need to be set again.

The optional `guidance` array in a site or activity result is separate
from the findings. An untested game can still have general advice on
preserving a save. The advice does not change `studyCoverage`. Check any
`sourceUpdates` before citing an older observation. A dated removal update
does not establish what a new visit would find. The four additional records
for forecast location, lesson playback, ad explanations and video usage are
operator documentation. They add no measured visits or eligible comparisons.

## Read the evidence

- Use `lookup` for one public domain. For a homepage observation, inspect
  `baseline`, its coverage, the dated source and request rows. An older
  visit can appear under `historicalVisit` when there is no current baseline.
  A directory entry alone establishes no behavior.
- Use `browser_controls` without arguments for a question about local
  history, cookie clearing or a private window. It returns one controlled
  [reading experiment](#what-a-shared-browser-kept) and separate Chrome
  documentation. It cannot read the caller's browser. Never count that
  experiment as evidence of a different site's practices.
- For a specific step use `check_action` with a public domain and one of
  `visit`, `consent`, `search`, `article`, `game`, `form`, `video`,
  `shopping` or `gpc`. Never send an actual query, article URL, product,
  message or identity. Use `form` for typing before submission and `search`
  for results. A skipped typing probe leaves transmission unknown.
- `studyCoverage` describes the listed action studies. A separate baseline
  or probe has its own status. Read the scope of each record. For instance,
  game page loads precede play. The historical classroom study required a
  research login. Neither answers how a current signed-out game behaves.
  The Quick, Draw! dataset documents what appeared in a published collection
  of gameplay records, without describing the underlying network requests.
  The retail studies distinguish a product view from adding the item to a
  cart. Neither step establishes a purchase or explains an individual ad.
- Look up sites separately when comparing them. A search containing two
  domains returns no records and a reminder to run separate lookups.
- `compare` with `condition` set to `consent` returns reject minus accept
  only for two completed banner trials under one method. The before-choice
  profile is independent. A button the publisher could not find leaves
  a null count. Even two completed clicks do not verify that either
  preference persisted. The Lab's Mozilla trials checked a saved analytics
  refusal separately.
- The historical Lab attempts also include eight two-visit records in which
  neither banner button was clicked. The Khan Academy record verified both
  choices on reload but lacked the region needed to compare traffic. For
  these cases, cite the original interaction or eligibility rows and withhold
  the numerical comparison.
- A `practicalStep` is a suggestion. Keep it separate from a recorded result.
  If an item has a `sourceUpdate`, check it before citing an earlier report.
  For instance, [Internet Safety Labs reported that PBS had removed a tracker](https://internetsafetylabs.org/blog/research/comscore-cross-site-tracker-found-in-pbskids-org/).
  The old observation cannot establish current use.
- `coverage` lists action studies and archive scope under `activities`.
  `aggregate` still counts only the current approved desktop baselines.
  Do not add together the publishers' tracker counts, requests, companies,
  cookies, page views and hosts. Do not count search hits as coverage.

### Recheck a citation

The [study records](../lib/v3/cases/action-studies.ts) give the publisher,
original source, exact table, trial or row, dates when available and a limit
on the claim. The first review was on 2026-12-28. A review or publication
date cannot stand in for the date of a measurement. Some source pages rotate.
Match the history ID, date, location, browser and detailed trial rows. If a
snapshot is missing, say that it could not be checked. Prefer the detailed
test outcome over a headline. Cite outside work under its original publisher.
Operator statements describe what the organization says. They are never
counted as measurements.

The [build](../lib/v3/cases/compile.ts) takes the latest eligible v1 desktop
Shields comparison per directory site key, sorted by timestamp then ID.
It excludes suppressed and inactive records and reads the verified public
bundle. It uses the classification baseline with no choice. It keeps failed
attempts and withholds totals for a different site or starting page. For a
partial visit only positive lower bounds survive. The 2xx count uses
third-party request rows with HTTP 200–299, excluding OPTIONS and rows
blocked by Shields. Selected names repeat a recorded classification only
when the reviewed domain and entity still match. The original JSON and
SHA-256 remain available. Never pool these older observations with v3.

Run `node scripts/verify-mozilla-study.mjs` for the published controls.
After compiling with `node node_modules/typescript/bin/tsc -p tsconfig.test.json`,
run `node scripts/build-evidence-index.mjs --verify` and
`node --test .unit-test-dist/lib/v3-public-mcp.test.js`. The tests check
source digests and rows, all archived request counts, and the separation
between measured zeros, missing conditions and policy statements. The
outside studies require editorial review at their linked sources.

## What a shared browser kept

On December 29, 2026, we used the live privacy and methodology guides on
sitebehavior.org. The [reduced observations](../public/verification/reader-actions-2026-12-29.json)
identify the deployed revision, Chromium version, test code and private
recording digests. The [capture command](../research/reader-actions/capture.mjs)
accepts no target or profile path. Use Node and Playwright from the project.
Run the offline version first.

```sh
node node_modules/typescript/bin/tsc -p tsconfig.test.json
node research/reader-actions/capture.mjs --fixture
```

Only a maintainer authorized to test the live guides should replace
`--fixture` with `--owned-pages`. That option makes 16 document visits in
eight disposable profiles. It requires a working Chromium sandbox, uses
the guarded proxy and allows only the two guides and same-origin static
resources needed for the exercise. It stops the series on an incomplete
step and marks later trials skipped. Exit code 3 indicates a gap. Run
outside CI, retain the private output and review each trial before making
a public projection. Never overwrite an earlier observation.

Each trial began in a fresh browser directory with a light system theme.
We opened one guide, used its theme button, scrolled to the end and closed
the tab. In the combined clearing condition we cleared the guide's local
storage just before closing the tab. Both clearing conditions then cleared
cookies. The isolated condition used a separate Playwright context for the
first guide and closed it completely. In all conditions we opened the other
guide in the ordinary profile and checked the theme control. After closing
Chromium, we checked that directory's History database for each exact test
URL and matching title, then removed the temporary directory. The second
round reversed both guide and condition order.

The pilot showed no cookies for the first guide in the clearing conditions.
The confirmation added two positive controls. A synthetic cookie was
present after the first tab closed and absent before the next navigation.
It was scoped to an unused path. The second guide appeared in ordinary
history in every trial. Only the confirmation counts toward the comparison.
The pilot measured proxy connections across both guides. The confirmation
stopped counting at the first tab close. Each trial excluded two resource
requests. The counts concern HTTPS CONNECT targets at our own forwarding
proxy. They do not establish what another network, managed browser or
employer can see. Playwright isolation does not test every private mode.
Cookie-only clearing is distinct from browser controls that bundle it
with site storage. No server-side deletion or ad system was tested.

The separate `input` rows came from two live rounds of `sbl actions` on
the same deployment. The first round scrolled the activity library, typed
in the directory search and typed in the investigation field. The second
reversed that order. The browser did not submit either field. Each row
separates page load from the action window. The observations below
describe the limits on these counters.

The publication test checks both rounds, the omitted requests, positive
controls, UI counts, citation digests and domain isolation. The test also
verifies that the archived Mozilla withdrawal record has its own source
and cannot produce a banner comparison. Recheck those visits offline with
`node scripts/verify-mozilla-study.mjs`.

## Run an authorized local experiment

Use a site you own or have permission to test. Review each path, control
and network side effect first. These tests can change a real preference,
start a game or transmit synthetic text. Use public, non-sensitive pages
with no accounts, transactions, private queries or personal details.
The plan below illustrates the expected markup. Replace the example origin,
paths and IDs with the reviewed ones. Keep the plan private.

```json
{
  "schema": "sbl-action-plan/1",
  "origin": "https://example.org",
  "rounds": 2,
  "consent": {
    "path": "/choices", "acceptId": "allow", "rejectId": "decline",
    "cookie": "analytics-consent"
  },
  "tasks": [
    { "kind": "article", "path": "/read", "controlId": null, "confirmationId": null },
    { "kind": "search", "path": "/find", "controlId": "query", "confirmationId": null },
    { "kind": "form", "path": "/form", "controlId": "field", "confirmationId": null },
    { "kind": "game", "path": "/play", "controlId": "begin", "confirmationId": "playing" }
  ]
}
```

```sh
node bin/sbl.mjs actions --plan plan.json --allow-actions --allow-choices --output observations.json
node bin/sbl.mjs findings observations.json --plan plan.json --format markdown
```

Use `--expected-sha256` on the second command with the digest kept separately
from the recording. A valid structure alone cannot authenticate the run.
`findings` is offline and requires the original plan. Output is a private,
exclusive new file. Exit 3 during capture means some steps were incomplete
or skipped. Local action files are a separate protocol from published
scanner visits and the existing journey files.

The command requires a working Chromium sandbox. Each round opens disposable
Chromium contexts behind the guarded proxy. With
consent enabled it runs untouched, reject and accept profiles. A second round
reverses both profile and task order. Each profile visits the choices page,
waits or clicks, then opens the page again in the same profile. Each task
runs in a fresh tab of that profile. Set `consent` to `null` to run only
activities and omit `--allow-choices`. Use an empty task list to test choices
alone. A challenge, failed step or missing permission stops further action.
The page can update its browser history state at the same URL. A different
URL, a second document or an unexpected reload stops the run.

- Both buttons must be visible, enabled native buttons outside a form with
  type `button`, separate IDs and the labels “Accept all” and “Reject all”
  (optionally ending in “cookies”). The named analytics cookie must start
  absent and give an unambiguous recognized value after the choice, on
  reopening and through later activities. Only the analytics flag is checked.
- An article must scroll to the end. A game requires a Play, Play game or
  Start game button and a distinct hidden element that becomes visible.
  This checks the start signal only.
- Search and form tasks type the same built-in synthetic strings in each
  condition, `waterproofbackpacks` in an empty search input and
  `examplefieldcontent` in an empty text input. They stop on a focus
  change and never press Enter. Page code may transmit text immediately.
  A positive match means the full marker appeared literally in a request URL
  or body. Partial, transformed, delayed and out-of-channel data can be missed.
- The load window runs through load and a 750 ms wait. The action window
  includes the interaction and another 750 ms wait. Count by request start.
  A browser 2xx response is different from a request attempt. OPTIONS,
  service workers and websockets are outside the count. Browser routing
  disables the HTTP cache. Gaps and pending requests withhold contrasts.
  Timing, earlier tasks and unrelated traffic can affect counts.
- The file retains a plan digest, protocol and browser versions, start time,
  fixture status, reduced settings, counters and gaps. No raw cookies,
  payloads, page text, paths, IDs or synthetic values are exported. The
  plan and output can still be sensitive. Keep them local.

For a controlled loopback fixture only, add `--allow-loopback` and use the
exact `http://127.0.0.1:PORT` origin on an unprivileged port. This keeps
the proxy and limits the test to that fixture. An off-origin resource
request leaves a proxy gap. To run the included local
experiment after compiling tests, use
`node --test .unit-test-dist/lib/v3-actions-browser.test.js`. It checks
the browser against HTTP receipts and exercises failed and skipped paths.
Fixture counts never enter the public library.

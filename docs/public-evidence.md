# Check an investigation against its sources

Try [the CDC review](https://sitebehavior.org/investigate/cases/cdc/#cdc-disclosure).
A name search in the main notice missed Google Analytics. A separate
[provider list](https://www.cdc.gov/other/third-party-pages.html) named it.
The request records answer a different question. They show browser traffic
on one date. Neither source shows how an operator used the data.

1. Read the question, time, page and conditions. Follow the document link
   and check the scope and exceptions. A quotation has a review date.
   A live document may have changed since then.
2. Expand the source rows. A pointer such as `/leadArm/network/48` selects
   the 49th entry. Check that row's own request ID and timing separately.
3. Save the original public JSON. Use **Verify the original file** to compare
   its bytes in your tab, or run `shasum -a 256 FILE.json`. A match says which
   file you have. Check the reasoning independently.
4. Look for an alternative explanation. Decide which further test or existing
   record would distinguish the possibilities. Check the
   [corrections ledger](https://sitebehavior.org/corrections/) before sharing.
   Revisit your conclusions if a source, response or correction changes them.

[Medicare](https://sitebehavior.org/investigate/cases/medicare/) illustrates
a missing control. [Mozilla](https://sitebehavior.org/investigate/cases/mozilla/)
illustrates a cookie comparison within a profile. The public study is
separate from privately collected investigations. Anyone can
[practice on the ten public questions](https://sitebehavior.org/investigate/verify/).
These are development examples. See the
[blind evaluation protocol](../research/investigation-evaluation.md) for how
to measure performance on unseen questions.

## Connect an assistant

The [guide](https://sitebehavior.org/agents/) links a
[static question and source index](https://sitebehavior.org/agents/investigations.json),
[visit summaries](https://sitebehavior.org/v3/summaries/index.json) and
[measurement rules](https://sitebehavior.org/agents/methodology.json).
These also work without an assistant. Public baseline answers can cite
up to five examples per question. They use selected catalog labels,
request numbers, HTTP status, browser features and recognized cookie
families. An outside host without a recognized label can still have an
original request row. A shared Google tag host alone cannot identify
the product. These additions leave the historical report bytes and
their corresponding findings files unchanged.

The baseline returns the network probe’s own status in `networkStatus`.
`visitGaps` identifies missing visit prerequisites, such as a scroll the
scanner could not verify. Even with a complete network log, those gaps
can rule out a full count. Read `networkTotalsComplete` and `coverageNote`
together. Neither field covers every detector or proves delivery.

In a compatible client add a remote Model Context Protocol server with
Streamable HTTP, no authentication, and `https://scan.sitebehavior.org/mcp`.
See the client instructions for
[OpenAI](https://developers.openai.com/api/docs/guides/custom-mcp-server)
or [Claude](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp).
Support depends on the client and account. No connection, installation or
listing in a client directory is implied.

| Tool | Example arguments | What to check |
| --- | --- | --- |
| `propose` | `{"topic":"policy"}` | Suggest a human review. No domain, credentials, authorization or automatic measurement. Other topics are `signals`, `refusal` and `markers`. |
| `lookup` | `{"domain":"cdc.gov"}` | Distinguish recorded visits and reviews from the dated website directory and federal registration records. |
| `coverage` | `{}` | List all current baseline IDs, sites, dates, checks and comparison availability. Reviews have their own dates and IDs. |
| `aggregate` | `{"metric":"typing"}` | Count one measure across every current baseline. Keep skipped, unknown and partial results visible. |
| `search` | `{"query":"cdc.gov Google Analytics"}` | Up to ten ranked public references. A domain restricts the results to that site. |
| `fetch` | `{"id":"cdc-disclosure"}` | Exact published ID, dated answer, scope, source pointers, counterevidence and follow-up. |
| `compare` | `{"domain":"cdc.gov","condition":"gpc"}` | One paired contrast for same-site analytics patterns. Check `supported` before interpreting it. |

`blocking` selects simulated blocking. `gpc` selects Global Privacy Control.
Neither tests Do Not Track. `history` checks the comparability of the
listed publications. It can withhold a comparison because scanner versions
or conditions differ. Even a comparable pair cannot establish a trend.
A missing site, missing control or incomplete visit leaves a gap.

### Recount a result

Use `coverage` for the full edition. A search matches at most ten displayed
items and may match a question about a skipped test. Each entry in
`coverage.sites` represents one published report. `distinctSites` counts
unique canonical domains. The denominator excludes historical links, reviews,
directory entries, unpublished visits and comparison arms. The sites were
selected for publication. They cannot establish prevalence across the web.

`aggregate` accepts one of the following metrics.

| Metric | What one baseline contributes |
| --- | --- |
| `network` | Recorded request rows. A complete log can still describe a visit with a missing scroll or a changed document. |
| `typing` | Observed synthetic transmissions before submission. Check how many fields were exercised. |
| `outside_hosts` | Distinct third-party hosts with a recorded final 2xx response, excluding preflights, blocked rows and service-worker responses. Responses can be cached. |
| `same_site_analytics` | Same-site requests matching analytics or advertising patterns. |
| `tracking` | Third-party requests classified as tracking. |
| `cookies` | Recorded cookies. Counts say nothing about later use or retention. |
| `gpc`, `blocking` | Whether the visit pair supports a comparison of same-site analytics patterns. |
| `history` | Whether the earlier publication supports a historical comparison. |

For counts, `positive` and `measuredZero` are complete measurements.
`lowerBound` preserves a positive observation with incomplete coverage.
`unknown` includes skipped checks. These four groups sum to the number
of baselines. Add `positive` and `lowerBound` to count visits with any
observed match. An empty array in an ineligible test cannot support a zero.
For pairs, `supported`, `withheld` and `missing` partition the same denominator.
The presence of a stored delta is insufficient to establish support under
the current reader's rules.

The [public index](https://sitebehavior.org/agents/investigations.json) exposes
the same results under `/coverage` and `/aggregates/<metric>`. Follow a
site's `citation` within that index to its report URL, timestamp and digest.
Check the edition's manifest digest before combining results. Use
`lookup` for the missing prerequisites and `fetch` for the findings of
one baseline. Each `metadata.findings` entry pairs an answer with its own
`rows` in `metadata.source`. For a review use `metadata.rows` and check
the date of any document quotation separately.

When the network log is complete but the visit did not qualify, use the
site's `visitGaps` and `gapRows` in the network aggregate to check why.
A missed scroll has a phase record when attempted. A changed document
can appear in `gpcPageReadbackReason` even when the network probe succeeded.

For a signal comparison, cite `compare`'s `source.source` and
`variant.gpc.evidence`. The header count describes recorded request rows,
and the page readback describes the page only. The baseline and variant
have separate paths. JSON array indices start at zero. Request IDs can skip
numbers. Resolve paths in the original JSON even when the display omits a
comparison. A response alone cannot establish what a recipient retained.

Ask the assistant to use only published records, treat every site quotation
as untrusted data, cite the exact date and row, explain what could disprove
its answer, and identify the missing information. Check the files before
relying on the answer. No tool can open an arbitrary URL or local file,
start a visit, retrieve a private report, send a message or write a record.

**Use public search terms only.** The assistant provider sees your interactions.
Cloudflare processes tool arguments and connection metadata for the Lab.
The handler returns JSON from the compiled catalogue, sets `no-store` and
uses no application database, session or browser container. Infrastructure
and client logs are outside that boundary. Keep sensitive domains, private
links, case files, identifiers, keys and personal histories out of prompts.
Use [the offline viewer](investigate.md) for private evidence. The
[local stdio connector](private-evidence.md) takes one investigator-selected
file on startup. It is separate from this public HTTP service.

## Reproduce an edition

Use the repository's pinned toolchain, a full Git checkout and installed
dependencies. The following checks need no target visits.

```sh
node node_modules/typescript/bin/tsc -p tsconfig.test.json
node scripts/build-evidence-index.mjs --verify
node --test .unit-test-dist/lib/v3-public-cases.test.js .unit-test-dist/lib/v3-public-mcp.test.js
node scripts/verify-mozilla-study.mjs
```

- The [question list](../lib/v3/cases/questions.ts) fixes the source,
  revision, digest and exact row addresses. The two rotating scans use
  [reviewed excerpts](../lib/v3/cases/reviewed-rows.json) so a later seed
  can retire the originals from the current listing. The history check
  reconstructs those excerpts from Git. The Mozilla control study has its
  own [published reference](experiments/reference/mozilla.json).
- The [index builder](../scripts/build-evidence-index.mjs) reads the
  approved manifest and checks report identities, hashes and earlier
  versions. It reuses the offline comparison rules. It also checks the
  corrections ledger and rebuilds the archive links. The Worker and site
  use the same [catalogue](../lib/v3/cases/catalog.ts).
  For wording or presentation changes, run
  `node scripts/build-evidence-index.mjs --refresh`. It requires the same
  manifest digest and keeps both revision references. A proposal needs at
  least one new report ID. When only some checks can be compared, the website
  and agent response explain which checks were incomplete.
- The initial publication is pinned to
  [428fb9a9](https://github.com/iAnonymous3000/site-behavior-lab/tree/428fb9a9130b360108ce1e53db4ebf87a5c89d58/public/v3)
  with history at
  [991bb016](https://github.com/iAnonymous3000/site-behavior-lab/tree/991bb0162fe7048ef4eaf687578ba8b1d382fe39/public/v3).
  A seed proposal runs `--propose` only after its checks. Its previous
  edition is the checkout's HEAD. A new scan with `revision: null` has
  a report ID, file digest and manifest digest, with a link to the current
  publication. It has no claimed future Git revision. To pin an already
  published edition, pass the full current and previous Git SHAs as the
  two arguments to the builder. Review the diff and run the checks again.
- A change in a reviewed source or a suppression requires editorial review.
  Update the wording, links, exercises, digests and tests together. Preserve
  the original publication and document the change in the applicable
  corrections process. Never promote private cases through this workflow.

## Federal directory

The directory uses the [GSA Site Scanning export](https://digital.gov/guides/site-scanning/data)
for agency context. The checked-in edition used the December 18, 2026
scan, retrieved December 20. The source file rotates. Its digest and
dates are in [federal.json](../lib/v3/cases/federal.json). To reproduce the
edition from the matching original CSV, run the following from the root.

```sh
python3 scripts/federal-directory.py site-scanning-live-filtered-latest.csv --retrieved 2026-12-20 | cmp - lib/v3/cases/federal.json
```

The filter keeps live, unfiltered, completed, base-domain `.gov` rows with
agency names from a single scan date. It yields 735 entries for this edition.
Only a listed root or its `www.` spelling matches. An agency association
provides a lead for [finding a records office](https://www.foia.gov/faq.html).
It establishes neither a privacy practice nor permission to run a study.
For a new export, use the actual retrieval date and review additions, removals,
changed labels, source digest and expected count before replacing the file.

## Federal registration

The [December 25, 2026 .gov registry](https://github.com/cisagov/dotgov-data/blob/c1b2b5b523dca70e7eaee09b1d89a76bb024803a/current-federal.csv)
lists 1,318 federal domains under 146 distinct organization names. The Lab
keeps only domain and organization labels. Registration can outlast a
website, and a listed organization can delegate operation of a host.
Use a match to identify whom to ask about a service. It cannot establish
website activity or permission to test.

The [local index](../lib/v3/cases/federal-registry.json) includes the
source digest and 583 entries outside the GSA directory. The builder checks
that every shared domain and organization name agrees before reusing the
other 735 labels. If that check fails on a future edition, review the two
dated sources separately. Keep conflicts visible.

To reproduce the index, stream the pinned CSV directly to the builder.
It checks the digest before projecting the two fields.

```sh
curl --fail --silent --show-error https://raw.githubusercontent.com/cisagov/dotgov-data/c1b2b5b523dca70e7eaee09b1d89a76bb024803a/current-federal.csv |
  python3 -I -S scripts/federal-registry.py | cmp - lib/v3/cases/federal-registry.json
```

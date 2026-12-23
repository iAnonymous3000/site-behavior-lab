# PageGraph Corpus: Phase 0 Spike

Working proof of the pipeline proposed in
[pagegraph-corpus-db-proposal.md](pagegraph-corpus-db-proposal.md): PageGraph
GraphML in, DuckDB-queryable fact tables out, with both flagship queries
answered end to end. This is the proposal's Phase 0 ("Pete's two queries
answered end to end"), demonstrated on the repository's PageGraph fixture; the
same command ingests real crawl exports when we have them.

## Run it

```sh
npm run corpus:pagegraph -- --out /tmp/pg-corpus \
  --rule "||tags.example.net^" \
  lib/__fixtures__/pagegraph/schema-provenance.graphml
```

Ingests each GraphML file through the existing schema-aware parser
(`lib/pagegraph-parser.ts`) and writes to `--out`:

- The fact tables from proposal section 7 as CSV: `page`, `node`, `edge`,
  `request`, `provenance_edge`, `storage_op` (value-blind: key presence and
  byte counts, never values), `js_call`.
- `bootstrap.sql`: DuckDB schema + `COPY` loads + the `closure_edge` view.
- `query-rule-impact.sql` (flagship 1) and `query-cross-site-storage.sql`
  (flagship 2).
- With `--rule`: `directly_blocked.csv` (matched by the vendored Brave adblock
  engine, the same engine Shields simulation uses) and `impact-report.json`
  (the TypeScript closure), plus a one-line summary.

The `etld1` and `third_party` columns use the scanner's party rule
(`partyRegistrableDomain` in `lib/domain-utils.ts`, with the PSL private
section), so `bar.github.io` on a `foo.github.io` page is third-party, exactly
as in scan reports. A host with no registrable domain (an IP literal or
`localhost`) exports an empty `etld1` and an unknown `third_party`.

Then:

```sh
cd /tmp/pg-corpus
duckdb corpus.duckdb < bootstrap.sql
duckdb corpus.duckdb < query-rule-impact.sql
duckdb corpus.duckdb < query-cross-site-storage.sql
```

## What the spike proves

The example has no page root. The CLI warns that it inferred the page from
the loader URL. That makes both the loader and tag script first-party under
the fixture's shared `example.net` domain. With `||tags.example.net^` the
example identifies one directly matched script, one reachable request to
Google Analytics, one storage write and one canvas call. The potential
first-party breakage flag is true. Supply a graph with its actual root to
interpret party labels.

The SQL and TypeScript counts were compared in DuckDB 2.0.1 against the
example, the saved capture, two request types sharing a resource, absent
request IDs, sibling tenants masked to the same public label, a frame rule
and a no-match control. Each directly blocked CSV row represents one
matching request. The query uses the party decision made before redaction.

## Closure semantics (and their limits)

Blocking a request removes its resource node, the script it delivered (the
derived `script_of` relation, needed because PageGraph attributes execution to
the injector rather than the resource), and everything reachable over the
structural causal edges (`execute`, `create node`, `insert node`,
`request start`). Storage writes and JS calls are removed when their acting
script is removed; their target nodes (the storage area, the web API) are
never themselves "removed".

The estimate covers links in the supplied graph. Alternative surviving
parents can still load a resource. Missing links can hide dependencies.
Ambiguous script resources contribute all candidate relationships to the
simulation. Storage is attributed only to a unique source. The CLI warns
about unlinked external scripts and rules with no matches. Keep the rule
privately with the inputs because it can contain sensitive URL text. A run
without a rule removes a previous generated impact file if its digest still
matches the export manifest.

## What Phase 0 does not include

Everything the proposal defers: real crawl data (the open Q1: reuse a Brave
PageGraph crawl of the top 1k CRUX), versioned Parquet snapshots with pinned
list/Chromium versions, the CI gate, the dashboard, and CDP breadth fallback.
The fact-table schema here is the proposal's, minus the `crawl` snapshot
dimension, which is added when ingestion moves beyond single ad hoc runs.

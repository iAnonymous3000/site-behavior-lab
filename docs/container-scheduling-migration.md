# Preserving state across a container scheduler change

The running deployment still uses `SCANNER` and `ScannerContainer`.
No replacement application has received traffic. The
[Cloudflare migration guide](https://developers.cloudflare.com/containers/guides/migrate-to-durable-object-scheduling-policy/)
requires a new application, a separate SQLite-backed Durable Object class
and namespace, and a different container lifecycle API. Existing storage
does not transfer automatically. Renaming or replacing the current class
would put access to its state at risk.

## Reproduce the storage decision locally

With the project toolchain and locked dependencies installed, run the
following from the repository root outside another test run.

```sh
node node_modules/typescript/bin/tsc -p tsconfig.test.json
node --test .unit-test-dist/lib/container-continuity.test.js
```

The [test](../lib/container-continuity.test.ts) uses a Wrangler dry run
and two temporary workerd namespaces with the same object name. It signs
a synthetic study, spends one investigation allowance and creates an
encrypted test watch. The [fixture](../test-fixtures/container-continuity.test.ts)
uses the real issuer, quota checks, watch storage and Worker read and
delete paths. It replaces the container, disables outbound requests and
does not arm alarms.

| Observation | Existing store | Fresh namespace |
| --- | --- | --- |
| Public signer fingerprint | Matches the verified receipt | Different |
| Same client immediately eligible for another investigation | No | Yes |
| Read with the original watch capability | 200 | 404 |
| Delete with the same capability | 200 | 200 |
| Read on the original after that delete | 404 | 200 |

The test first tries the wrong namespace, confirms the original still
exists, then deletes it in the original. An idempotent response alone
cannot establish a deletion. This test exercises storage boundaries.
It does not provision Cloudflare or validate provider routing.

## Cutover and rollback conditions

1. Inventory the active singleton, bindings, alarms, in-flight work,
   quota windows, recovery records and remaining watch access periods.
   Record only counts, expiry bounds, deployment IDs and the public key
   fingerprint. Check the key against an independently retained copy.
   Keep private keys, watch capabilities and client rows out of reports.
2. Keep one authoritative store for admissions, preflight charges,
   investigation receipts, legacy withdrawals and recovery throughout
   rollout and rollback. The first candidate should change only where
   container work executes. Keep the existing application available and
   test that calls to its storage methods do not start an idle container.
   Do not send the same billable visit to both backends.
3. For an authorized isolated trial, add a separate binding, class,
   application name and new migration after `v1`. Preserve the original
   migration and class. Use the managed registry digest from CI. Review
   placement, outbound controls, request cancellation, cold starts, disk,
   idle shutdown and the instance cap against the current provider API.
   Do not infer a US exit from the old placement settings. Require a
   measured US location before any US-specific study.
4. With isolated data, test admission before the switch and refusal after
   it. Reopen an old signed file against the pinned public key and validate
   a new receipt. Read and delete an existing test watch through the new
   routing, then read through the original routing and require absence.
   Repeat across a cold restart and a rollback. Compare shared JSON, PDF
   expiry, tombstones and withdrawal watermarks. Check that no new public
   object, duplicate charge or lost cancellation appears.
5. If key continuity requires rotation, first release readers that can
   verify a previously pinned key as well as the replacement. Preserve
   old public key documents and record the independently witnessed
   fingerprint change, activation time and affected revisions. Keep old
   files byte-for-byte. A key inside an uploaded study cannot authorize
   its own replacement.
6. Stop on any discrepancy. Drain new work, restore the tested application
   route, keep all charges and deletions, and recheck the old path. Never
   restore a stale database over newer withdrawals. Require main CI,
   exact-source attestations, promotion and full live verification on
   both rollout and rollback.
7. Retire the original application only after the old state is no longer
   needed or a separate transfer has reconciled every outstanding right
   and obligation. As long as the old namespace remains the authority,
   keep it reachable. Account for overlapping costs before a real trial.

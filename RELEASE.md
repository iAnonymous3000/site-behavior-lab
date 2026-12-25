# Release integrity

For the current `investigative-v1` profile, follow
[the v1 qualification contract](docs/v1-release-qualification.md). It uses
`research/v1-release-binding.json` with the existing externally selected
`RELEASE_MEASUREMENT_BINDING_SHA256`. The research binding and measurement-freeze
instructions below apply to the separate research programme. They do not impose
its calendar, controlled-collection quotas or durable enablement on lean v1.
All CI, exact-source attestation, release authority, promotion and live
verification instructions still apply.

## Current release state

Site Behavior Lab cuts curated milestones on its governed 0.x development line
and, once every readiness gate passes, on the 1.0.x patch line. It has no
blanket stable public API and no npm publication, and a tag never
changes either: `release-policy.json` keeps `stablePublicApi` and
`npmPublication` disabled in both the `development` and `released` states, and
the evidence gate refuses any policy that says otherwise. A public deployment
can be useful and production-operated without turning this source line into a
stable software release.

Do not call the project stable, generally available, or critical-software ready
from a green local checkout, or from the existence of a tag. The
machine-readable source of the current status is
[`release-policy.json`](release-policy.json). Live public scans on `main`
default to ScanReport v3 (`POST /api/v3/scan`); legacy `POST /api/scan` is
retired (`410 Gone`), while the historical `public/reports/` corpus remains
preserved read-only under its existing retention and corrections policy.

The current release is `v1.0.0`. It was declared on 2026-12-12 and
tagged on 2026-12-12 UTC at `fe96bddedab55d2685b00594a95305217585defa`
by Cut Release Tag run [`48975013527`](https://github.com/iAnonymous3000/site-behavior-lab/actions/runs/48975013527).
The [release attestation](https://github.com/iAnonymous3000/site-behavior-lab/attestations/80260268)
covers the [archived receipt](docs/release-receipts/1.0.0/release-receipt.json).
`CITATION.cff` uses the declaration date in that receipt. The
[source binding](https://github.com/iAnonymous3000/site-behavior-lab/blob/v1.0.0/research/v1-release-binding.json)
links the release to its candidate evidence and governance record.

The project declared `0.6.0` on 2026-09-06 and tagged it
on 2026-09-24 at `ee525b5fabc5ba4cc23dad4b9a7ea53f595d6217` in Cut Release Tag run
[`36047081291`](https://github.com/iAnonymous3000/site-behavior-lab/actions/runs/36047081291).
Its [archived receipt](docs/release-receipts/0.6.0/release-receipt.json)
records its declaration date.

The release candidate `v1.0.0-rc.1` remains independently verifiable.
It was declared on 2026-11-24 and tagged on 2026-12-12 UTC at
`4ce2def28cd28ce65069dc4c229e75561ac6045c` by Cut Release Tag run
[`48934646656`](https://github.com/iAnonymous3000/site-behavior-lab/actions/runs/48934646656).
The [release attestation](https://github.com/iAnonymous3000/site-behavior-lab/attestations/80172414)
covers its [archived receipt](docs/release-receipts/1.0.0-rc.1/release-receipt.json).
The [source binding](https://github.com/iAnonymous3000/site-behavior-lab/blob/v1.0.0-rc.1/research/v1-release-binding.json)
links the candidate to its signed evidence and governance record.

The earlier `0.5.0` declaration was never tagged; its dated milestone remains in
the changelog.

The governed tag authority is configured: the dedicated release App
`sbl-release-tagger-ianon` (Integration `5055694`), its private key only on the
`release-tag` environment, and the creation-only tag ruleset `23918431`. The
0.6.0 ceremony was selected by governance receipt
`research/ops-receipts/release-tag-governance/a878e7bfdb7626ec6d54c8dfbf7bbee746970210eea0f094ea1517af0b0ab913.json`.
A later release captures its own fresh receipt under step 3; never create a
tag through a manual push or weaken the existing tag protections.

One historical failure is worth keeping on the record because its recovery
path is the template for any future tag-ceremony failure. The first
`v0.4.0-rc.1` dispatch, run
[`30653749957`](https://github.com/iAnonymous3000/site-behavior-lab/actions/runs/30653749957),
was approved but its atomic tag request failed with HTTP 403 on 2026-08-01 at
12:22:43Z. Recovery was exactly the prescribed path: the distinct release-App
configuration landed through the protected PR flow, a **fresh dispatch from
the updated `main` workflow** created the tag the same day (2026-08-01 at
20:44:52Z, receipt at
[`docs/release-receipts/0.4.0-rc.1/release-receipt.json`](docs/release-receipts/0.4.0-rc.1/release-receipt.json)),
and `v0.4.0` followed on 2026-08-02. A dispatch that failed because its
workflow or configuration was wrong is never approved or rerun; the
ceremony restarts from `main`.

## What a release tag claims

A `vX.Y.Z` tag claims exactly this, and nothing else:

- the tagged revision passed every required CI gate;
- it was promoted to `production` before the tag existed;
- an exact-source release receipt was generated for it and attested through the
  same Sigstore keyless path CI already uses for exact-SHA evidence; and
- `CHANGELOG.md` carries a dated section for that version. `CITATION.cff`
  still cites the previous receipted release when the tag is created, and
  catches up to this version, with the matching `date-released`, only after
  the receipt is archived (see "After a successful tag"): the receipt this ceremony produces is what
  makes the citation truthful, so every gate that runs at the tagged revision,
  the release-evidence gate in `prepare` and the attestation validator alike,
  requires the citation to name the most recent receipted release, never the
  declared one.

It does not claim API stability, support commitments, or that any externally
operated control was activated. The ScanReport schema contracts (v1 frozen,
v2/r1, v2/r2) version independently of this line; a release never moves them.

A tag does not claim that its revision can be built from source for ever. A
plain image build runs the unit suite (`npm run check` in the `Dockerfile`), and
`lib/scan-browser-hsts-preload.test.ts` in that suite fails once the Chromium
the revision pins stops applying its built-in HSTS preload list, which
Chromium does 70 days after its own build. So a tagged release builds from
source for the life of its browser; after that, build the current release.
The `Dockerfile` has no override, by the owner's decision: no build argument or
setting skips the check. A build can still replace a stage from outside the
`Dockerfile`, as any Docker build can. Hosted CI does that in one way only: it
runs the same suite on the image's Node in separate jobs, from the exact source
image, and builds the release image from that source image, named by its
digest, without running the suite a second time. That build still runs the
HSTS test, and the image is attested, and so deployable, only if every one of
those jobs passed on that source image. The estimated cutoff is not written
here, because it moves with every toolchain epoch (`docs/toolchain-epoch.md`).
`scripts/chromium-build-times.json` records the commit time of each browser's
version tag, which is taken as its build time on an assumption one lapse has
confirmed so far, and `node scripts/chromium-hsts-preload-cutoff.mjs`, run in
a checkout after `npm ci`, prints the estimate for the browser that checkout
pins. The test file arrived on 2026-11-03 expecting the list not applied, and
has expected it applied, which is what fails an old browser, since
2026-11-04. So `v0.6.0` and the earlier tags do not carry the check.

## Cutting a release

Releases are curated, not automatic. The order matters, because the tag is
created only after the revision it names is already promoted:

1. Land a commit that sets `release-policy.json` to `status: "released"` with
   the new `version`, `releaseTag: "v<version>"`, and today's `releaseDate`;
   bumps `package.json` and `package-lock.json` to the same version; records
   `tagPending.declaredAt` so the open declare-then-tag window is explicit; and
   moves the accumulated `Unreleased`
   entries into a `## [<version>] - <date>` section, leaving an empty
   `Unreleased` heading for the next line of work.

   For a 1.0.x patch, set `targetRelease` in `RELEASE_READINESS.json` to
   the exact version in that declaration. For a `1.0.1` release, the
   declaration, binding and tag request must all name `1.0.1`. Keep the nine
   gates and two research deferrals unchanged. Follow the
   [next release procedure](#preparing-another-10-release) to retire the
   prior binding and gather fresh evidence. The existing tag and its
   archived receipt stay intact.

   Bumping the version rewrites `package-lock.json`, which is a pinned
   supply-chain input, so the same commit must regenerate the inventory or CI's
   required supply-chain gate fails on a stale digest:

   ```bash
   node scripts/third-party-inventory.mjs
   npm run supply-chain:third-party:check
   ```

   **`CITATION.cff` is NOT advanced here.** It is consumed standalone by
   citation tooling, which never sees this sequence or `release-policy.json`,
   so advancing it at declaration time asserts a release date for a version
   that has no tag and no receipt. It moves in the receipt-archive PR (see
   "After a successful tag"), once the receipt is archived. A guard enforces both halves: the cited version must lag while the
   receipt is absent, and must match once it exists.
2. Run `npm run release:rehearse`. Require the full main CI run to pass,
   including the rehearsal and cross-format Chromium smoke test. Obtain
   deployment approval for the exact candidate before promotion. Verify
   Pages, the attested scanner image, and the completed health checks.
3. Complete the governance-carrier sequence below. For 1.0, first verify all
   three candidate bundles come from that successful run and attempt. Capture
   the fresh receipt, commit it with the evidence and binding, and repeat
   CI, approved promotion and live verification for the carrier. Select both
   external digests only after independent verification. Keep the promotion
   and release Apps separate and the release key scoped to `release-tag`.
4. Rehearse **Cut Release Tag** with the version, exact 40-character carrier
   SHA and `publish` left off. The workflow checks the declaration, existing
   tags, policy, required CI jobs and production. It runs
   `release:readiness:check` for every `1.0.x` and `1.0.0-rc.N`. It downloads
   `tested-pages-<sha>` from the selected successful CI run, exercises that
   export again and generates the receipt. That export expires after one day.
   Do not substitute a rebuild for missing evidence.

   The read-only preparation job hands off the receipt and the tested
   `out/` bytes. A separate job checks signed CI artifacts, completed
   deployments and health evidence for the release revision and, for v1,
   its source candidate. It requires the release SHA at the production tip.
   Release checks use one successful CI attempt per revision. A partial rerun
   that mixes artifacts or jobs from different attempts cannot qualify.

   A fresh job downloads both by ID, independently rechecks each one's GitHub
   artifact metadata, then validates the receipt as hostile data against exact
   source inputs, CI jobs, production ancestry, canonical JSON, and manifest
   totals. The verifier walks the downloaded bytes,
   recomputes every file's sha256, and requires an exact set match against the
   manifest. A manifest describing a file the build never produced, a build
   carrying a file the manifest omits, any differing byte count or digest, a
   symlink, or a missing static handoff all refuse before anything is signed.
   It also compares the manifest with the authenticated CI manifest used for
   production. Rehearsal ends here without signing or entering the tag job.

5. With explicit publication approval, start a fresh dispatch with the same
   version and SHA and `publish` enabled. The workflow repeats the checks
   and signs the receipt before requesting protected tag approval.

   The tag job keeps its native workflow token read-only. It requires an
   approved `github.actor` *and* `github.triggering_actor`, so re-running a
   dispatch as someone else cannot publish, and it names the `release-tag`
   environment so an external protection rule can gate the only job capable of
   writing a ref. After approval and a final branch-reachability check, it
   requires the nonsecret variables `RELEASE_APP_CLIENT_ID`,
   `RELEASE_APP_INTEGRATION_ID`, `RELEASE_TAG_CREATION_RULESET_ID`,
   `RELEASE_TAG_GOVERNANCE_RECEIPT_SHA256`, and
   `PROMOTION_APP_CLIENT_ID`, `PROMOTION_APP_INTEGRATION_ID`, and
   `PROMOTION_APP_SLUG` together with the `release-tag` environment secret
   `RELEASE_APP_PRIVATE_KEY`, then refuses if either identity is absent or the
   two App identities overlap. Only the release credentials feed the token
   action, which mints a current-repository contents-write token from the
   dedicated release App. Missing or reused configuration refuses the release;
   for this release App there is no deprecated App-ID fallback, no fallback to
   `GITHUB_TOKEN`, and no fallback to the separately scoped production
   promotion App. The job confirms the exact production tip again after
   governance readback and then atomically creates the annotated tag through GitHub's Git database API, with
   no checkout, package-manager execution, OIDC, or attestation authority. The
   tag message records the receipt's sha256 so it stays identifiable after the
   uploaded artifact expires.

   Configure that authority once as a distinct GitHub App installed on this
   repository only, with metadata read and contents read/write, and no webhook.
   Make it public, and make the promotion App public too (App settings,
   Advanced, Make public). The privileged tag job reads both App identities
   with `GET /apps/{slug}` using the release App's installation token, and the
   capture below reads them the same way with the maintainer token, so a
   private App (which returns 404 there to unauthenticated and ordinary user
   requests) fails at capture instead of at the tag step. Any account can see
   and install a public App; that does not change which repositories this
   repository's installation covers.
   Do not grant Administration permission: a tag publisher must never be able
   to weaken the rulesets it is required to obey.
   Store its client ID and numeric GitHub Integration id as the nonsecret
   `RELEASE_APP_CLIENT_ID` and `RELEASE_APP_INTEGRATION_ID` variables; do not
   configure a legacy `RELEASE_APP_ID` fallback. Store its private key
   **only** as the `RELEASE_APP_PRIVATE_KEY` secret on the `release-tag`
   environment; no repository- or organization-scoped secret with that name
   may exist. The promotion App remains separate and keeps its existing
   `PROMOTION_APP_ID` path until its distinct nonsecret
   `PROMOTION_APP_CLIENT_ID` is configured; the two mutually exclusive token
   steps ensure exactly one identity input mints. Retain its
   `PROMOTION_APP_INTEGRATION_ID`, and `PROMOTION_APP_SLUG` populated for the
   equality and public-identity refusals. Do not reuse any `PROMOTION_APP_*`
   credential, give the release App
   a production-ruleset bypass, or install it on unrelated repositories.

   Installing the App is not the end of the authorization change. Leave
   `Protect immutable release tags` (ruleset `20050122`) exactly as the
   zero-bypass `refs/tags/v*` update-and-deletion boundary. Add a **second**
   active `refs/tags/v*` ruleset containing only the tag-creation restriction,
   with the release App as its sole bypass actor. Never put that bypass on the
   immutable ruleset: a ruleset bypass applies to every rule in that ruleset,
   which would let the publisher move or delete tags. Do not add the release
   App to either production ruleset: `Protect production evidence` keeps no
   bypass, and `Restrict production updates to promoter App` keeps only the
   distinct promotion App. Store the numeric id of the new creation-only
   ruleset as `RELEASE_TAG_CREATION_RULESET_ID`.

   The public detailed-ruleset API does not reveal `bypass_actors` to a
   metadata-only token. Capture them once with a maintainer credential after
   configuring all four rulesets. The capture also requires separate,
   short-lived `RELEASE_APP_JWT` and `PROMOTION_APP_JWT` environment values:
   it uses each App JWT to discover the installation and mint one deliberately
   un-narrowed, immediately revoked installation token whose repository
   enumeration must contain this repository and nothing else. Do not treat the
   release workflow's current-repository-scoped token as proof of the
   underlying installation scope.

   Install the release App private key **before capture**, only as the
   `RELEASE_APP_PRIVATE_KEY` secret on `release-tag`. The producer records a
   point-in-time secret-name inventory and refuses if that name is missing from
   the environment or exists at repository or applicable organization scope.
   Other environments are outside this inventory. Check their secret names
   separately before declaring that the key is exclusive to `release-tag`.

   The App JWTs are used only for installation discovery and for minting (then
   revoking) one installation token each. Launch the capture directly through
   the schema launcher below. It passes the credentials to the capture process
   and excludes them from compilation. The capture sends the JWTs as
   `Authorization: Bearer`, keeps them out of arguments and child environments
   and refuses `NODE_TLS_REJECT_UNAUTHORIZED=0`. To mint them, generate a temporary private
   key on each App (record every existing key's fingerprint first), sign an
   RS256 JWT with `iss` set to that App's client ID, `iat` about 60 seconds in
   the past and `exp` at most ten minutes after `iat`, and run the capture
   immediately. Afterwards delete only the temporary keys, by fingerprint; the
   release App keeps exactly the key stored as `RELEASE_APP_PRIVATE_KEY`, and
   the promotion App keeps the key CI uses. Inject the three
   short-lived credentials from a secret manager, or enter
   them silently in a disposable subshell. Never put their values in command
   arguments, inline assignments, or shell history:

   ```bash
   (
   set -euo pipefail
   cleanup_release_governance_credentials() {
     unset GH_TOKEN RELEASE_APP_JWT PROMOTION_APP_JWT
   }
   trap cleanup_release_governance_credentials EXIT

   printf 'Maintainer GitHub token: ' >&2
   IFS= read -r -s GH_TOKEN; printf '\n' >&2
   printf 'Short-lived release App JWT: ' >&2
   IFS= read -r -s RELEASE_APP_JWT; printf '\n' >&2
   printf 'Short-lived promotion App JWT: ' >&2
   IFS= read -r -s PROMOTION_APP_JWT; printf '\n' >&2
   export GH_TOKEN RELEASE_APP_JWT PROMOTION_APP_JWT

   node scripts/run-schema-cli.mjs release-tag-governance-capture \
     --repository iAnonymous3000/site-behavior-lab \
     --release-app-client-id <client-id> \
     --release-app-integration-id <numeric-id> \
     --release-app-slug <slug> \
     --promotion-app-client-id <client-id> \
     --promotion-app-integration-id <numeric-id> \
     --promotion-app-slug <slug> \
     --creation-ruleset-id <numeric-id>
   )
   ```

   The capture writes the canonical receipt once at
   `research/ops-receipts/release-tag-governance/<sha256>.json`; it will not
   overwrite an existing path. Review that receipt. For a governed `0.x`
   release, commit the new receipt as an add-only evidence carrier; the
   measurement-candidate binding is explicitly not required. For any `1.0.x`
   or `1.0.0-rc.N`, capture only after candidate `C` is selected, add the
   receipt as category `release-tag-governance-receipt` with change `added`
   and the same path and digest in the release binding, and commit both
   together. The release binding is `research/v1-release-binding.json` under
   the current `investigative-v1` profile, which refuses the other file, and
   `research/measurement-candidate-binding.json` under the research contract.
   Under `investigative-v1`, write the binding with its producer. Do not write
   it by hand. Put the six fixed evidence files and the receipt at their
   paths, change nothing else since `C`, and run this at the repository root:

   ```bash
   npm run release:v1-binding -- \
     --candidate <full-candidate-C-sha> \
     --receipt-sha256 <receipt-sha256>
   ```

   The command reads the tree of `C` from Git, takes the six paths and their
   categories from `scripts/v1-release-contract.mjs`, records the sha256 of
   each file and of the receipt, and writes the binding once as canonical
   JSON. It stages nothing, commits nothing and makes no network call. It
   refuses, and writes nothing, when `C` is not an ancestor of `HEAD`, when
   `C` already holds one of those files or a binding, when a file or the
   receipt is missing, when the receipt is not named by its sha256, when a
   binding already exists, or when the working tree or a commit after `C`
   holds any change other than those seven files, each added once. Commit the
   seven files and the binding as one carrier commit and nothing else. Then
   run the same command with `--check`: it writes nothing and confirms that
   the committed binding is byte for byte what the producer writes. A refusal
   from this command is early notice only. The readiness check and the
   offline verification below decide whether the carrier is accepted.
   Let the resulting carrier commit pass every required CI job and reach both
   `main` and `production`. Configure the GitHub Actions `vars` selector
   `RELEASE_TAG_GOVERNANCE_RECEIPT_SHA256` at repository or organization scope
   with the printed digest. Do not configure it only on the `release-tag`
   environment: `prepare` deliberately runs before any environment is entered.
   Local readiness cannot read GitHub Actions variables. Reproduce the selected
   gate locally by placing the same non-secret digest in the command's process
   environment (and use the same prefix with `release:readiness:check`):

   ```bash
   RELEASE_TAG_GOVERNANCE_RECEIPT_SHA256=<receipt-sha256> \
     npm run release:readiness
   ```

   For a `0.x` release that report still scores the 1.0 gates, so its
   release-tag-governance gate reports the missing measurement-candidate
   binding. That is expected: Cut Release Tag runs the readiness check only for
   `1.0.x` and `1.0.0-rc.N`, and a `0.x` dispatch carries the `not-required`
   binding sentinel instead. For `0.x`, the selection check below is the gate.

   Before opening the workflow UI, verify the exact carrier selection locally:

   ```bash
   npm run release:governance:verify-selection -- \
     --commit <full-governance-carrier-sha> \
     --receipt-sha256 <receipt-sha256>
   ```

   The npm script builds `dist/schema` from this checkout before it runs the
   verifier, because the receipt's canonical-JSON check uses the compiled
   shared canonicalizer and an older build would check with stale code. Run it
   through npm rather than `node scripts/verify-release-governance-selection.mjs`,
   and leave `SITE_BEHAVIOR_LAB_SCHEMA_DIST_READY` unset so the build is not
   skipped.

   Dispatch the verified carrier at the tip of both `main` and `production`.
   Keep both refs fixed through publication. If either moves, stop and
   re-evaluate the candidate and carrier. A later commit does not inherit
   a v1 binding. The workflow repeats the selection check in its
   read-only `prepare` job after the locked install; the privileged tag job
   then repeats the authoritative live App, ruleset, secret-scope, and receipt
   checks before creating the tag. If prepare or attest fails because of
   the workflow, its configuration or the candidate, start a fresh
   dispatch: a rerun keeps the old workflow definition and event SHA. A
   transient failure, such as a GitHub API outage or a Sigstore outage while
   attesting, may instead use "Re-run failed jobs". After an attest failure,
   start that rerun within the one-day handoff retention: the rerun attest
   job validates the handoff under the attempt prepare exported, bounded to
   this run and to no later attempt than its own, and refuses an expired one.
   The tag job that reruns with it still requires the exact tag ref to return
   HTTP 404, because it runs in the attestation's attempt, and the 24-hour
   governance-receipt window still applies. A tag-job failure after its
   create request may have succeeded has its own narrower recovery,
   described below.

   The static `RELEASE_READINESS.json` descriptor names that external selector
   and add-only directory, so no ceremony-time manifest edit is permitted. The
   selected receipt contains the complete bypass list for all four rulesets,
   each App's exact public permissions (`contents: write`, `metadata: read`)
   and empty event subscriptions, both selected-repository installation
   identities and full repository enumerations, and the exact promotion App
   identity that alone bypasses production updates. It also carries an
   explicitly point-in-time secret-name inventory: at capture time
   `RELEASE_APP_PRIVATE_KEY` must exist on `release-tag`, be absent at
   repository scope, and be absent at organization scope when the owner is an
   organization. Other environments and later changes are outside this check. Capture or
   recapture it only after measurement candidate `C` is selected, on the same
   UTC day immediately before **every** fresh release ceremony, and again after
   any known secret-scope change. Never merge its evidence carrier during the
   flag-only `P` to `F` freeze or before `C`. Both readiness and the
   post-environment-approval tag job enforce the same fixed 24-hour maximum
   age using their trusted current time. Readiness also requires `capturedAt`
   to be no earlier than the candidate commit and no later than the add-only
   carrier commit that introduced the retained bytes. If CI, promotion, or environment
   review carries the receipt outside that window, recapture to a new
   content-addressed path; never rewrite or re-date an old inventory. Under
   `investigative-v1` a committed binding cannot take the new path: the
   contract refuses a binding that changes after its carrier commit, and
   refuses any commit after that carrier. Select a new candidate instead.
   Make one commit that deletes the six fixed evidence files and
   `research/v1-release-binding.json`, and use a commit that no longer holds
   them as candidate `C`. Obtain the six files again for that candidate,
   recapture the receipt after it, run the binding producer, and commit one
   new carrier. The old receipt can stay at its path; the new binding does not
   name it. Under the research contract, add the new path to its binding and
   commit it. In both cases rotate the external Actions selector, let the
   carrier commit promote, and start a fresh dispatch. At publication,
   `prepare` resolves `${{ vars.RELEASE_TAG_GOVERNANCE_RECEIPT_SHA256 }}` exactly
   once outside every environment, validates one lowercase sha256, and freezes
   it as an immutable job output. Attestation and tag jobs consume only that
   output and never evaluate an environment-shadowable `vars` value. Changing
   the external selector after `prepare` therefore cannot change the active
   dispatch. The selected digest is explicit in the schema-v3 attested release
   receipt and annotated tag message. The restricted release token then reads
   that exact committed
   governance receipt and readiness manifest, resolves its own
   public App identity, and reads the public shape of all four rulesets. It
   requires every ruleset id
   and GitHub-controlled `updated_at` value, plus the complete public conditions
   and rules, to match the maintainer capture. In particular, production
   evidence must retain deletion, non-fast-forward, linear history, and the
   exact five GitHub Actions checks with Integration id `15368`; the updater's
   live canonical rule and the immutable ruleset's update rule are both the
   bare `{"type":"update"}` shape. A later bypass edit changes
   `updated_at`; any public shape change or candidate-authored receipt rewrite
   therefore refuses before the create request without granting the publisher
   ruleset-write authority. Recapture, review, commit add-only evidence, and
   deliberately rotate the external digest selector after any intentional
   governance change. The first fresh
   release is the write proof that the release App can create the intended
   immutable tag; do not create a disposable `v*` canary, because a correctly
   protected canary cannot be deleted. The proof set is therefore: the
   maintainer-pinned full-bypass capture, a live public-shape and `updated_at`
   match for all four rulesets under the restricted token, and the successful
   App-authenticated atomic tag creation.

   For every `1.0.x` or `1.0.0-rc.N` release, complete all of the following
   steps within one day. The clock starts at the
   receipt's `capturedAt`. It is read twice: by `release:readiness:check` in
   the `prepare` job, and by the tag job after the `release-tag` environment
   is approved. In order:

   1. Capture the receipt. `capturedAt` must not be earlier than the commit
      time of candidate `C`.
   2. Commit the carrier (the six evidence files, the receipt and the
      binding) and push it. `capturedAt` must not be later than that commit.
   3. Wait for the carrier's `main` CI run to pass every required job.
   4. Wait for promotion to advance `production` to the carrier.
   5. Verify the binding offline. Then set
      `RELEASE_MEASUREMENT_BINDING_SHA256` and
      `RELEASE_TAG_GOVERNANCE_RECEIPT_SHA256`.
   6. Rehearse Cut Release Tag, then dispatch again with `publish` enabled
      only with explicit publication approval. Each preparation checks time,
      reuses the tested export and generates a receipt.
   7. Review the attestation before approving the `release-tag` environment.
      The tag job checks the clock again. Rehearsal never resets either
      the governance clock or the Pages artifact lifetime.

   The evidence files of step 2 come from the `main` CI run at `C`, so `C`
   is green and promoted before the capture. Do not capture first and wait
   for `C` afterwards.

   Under `investigative-v1`, a chain that runs past one day cannot be
   recovered by the recapture described above. That recovery adds the new
   receipt to the binding, and the verifier refuses a binding that changed
   after its carrier (`v1 binding must be added once in the final carrier
   commit`). The recovery is a new candidate:

   1. Commit the deletion of the six evidence files and the binding. Keep
      the expired receipt and the declared version. This commit is the new
      candidate.
   2. Let it pass CI and reach `production`.
   3. Collect the six evidence files from its `main` CI run.
   4. Run the chain above again from step 1.

   So an expired receipt costs two more CI and promotion rounds. Start the
   chain only when steps 2 to 7 can follow without a pause.

   All `1.0.x` and `1.0.0-rc.N` releases have one additional external trust
   root: repository- or organization-scoped Actions variable
   `RELEASE_MEASUREMENT_BINDING_SHA256`. An authorized maintainer may set or
   rotate it **only after** independently verifying the complete raw bytes of
   the release binding (`research/v1-release-binding.json` under the current
   `investigative-v1` profile, `research/measurement-candidate-binding.json`
   under the research contract) offline from a clean, full-history checkout
   with trusted controller tooling. That verification must cover the
   binding's candidate/tree and carrier history, complete evidence enumeration
   and byte digests, governance receipt row, and every required Sigstore
   bundle and signer/source identity. Under the research contract it must
   also cover the durable transition and soak chronology, which the
   `investigative-v1` binding does not hold. A digest printed by candidate CI, a candidate build
   proof, or candidate-owned verifier output is not sufficient authority to
   set the variable. After the independent verification succeeds, compute the
   pin over the exact raw canonical file bytes (for example,
   `shasum -a 256 research/v1-release-binding.json`) and retain the
   reviewed verification record outside the candidate-controlled workflow.

   `prepare` reads that Actions variable exactly once in its first step, before
   checkout or package execution. After resolving the release version it
   requires a lowercase SHA-256 for every 1.0 release, while supported 0.x
   releases bind `bindingRequired=false` and the fixed
   `not-required` sentinel. The fresh tag runner performs no binding fetch for
   0.x. For every 1.0 release it fetches the raw file with its native
   read-only token, checks the hash, structure and target version, confirms the candidate
   commit/tree and ancestry plus the add-only governance row, and does all of
   that before minting the release App token. The immutable annotated tag
   records both `bindingRequired` and the selected digest or sentinel. Any
   binding-byte change requires a new independent offline verification, pin
   rotation, and fresh workflow dispatch; never accept a candidate-produced
   replacement digest during a running ceremony.

   A workflow re-run retains the original event SHA and workflow definition.
   After any change to `.github/workflows/release.yml`, start a **fresh
   workflow dispatch** from `main`; re-running an older attempt cannot pick up
   the repair. Whenever the tag job runs in the same attempt that minted the
   attestation it names (every first attempt, and any rerun that re-attested),
   it requires the exact ref preflight to return HTTP 404. There is one
   narrower recovery after a current-workflow attempt reaches publication: if
   its tag job fails after the create request may have succeeded,
   re-run the **failed tag job only**, not all jobs. The create-only path
   enters reconciliation only for exact HTTP 422 with message
   `Reference already exists`; transport errors, 403, 5xx, and every other
   response refuse. Recovery then succeeds only when the ref name, tag-object
   type, target commit, and exact message (including the same attestation URL,
   receipt digest, and workflow run id) match. Every mismatch remains a hard
   refusal.

From step 1 until the receipt-archive PR removes `tagPending`, the policy
truthfully says `released` while the tag and its archived receipt are still to
come. Step 4 rehearses the release. Only step 5 can create the tag, with
explicit publication approval. The receipt's `release.tagExists` and
`release.evidencesReleaseCommit` say whether the tag is present and whether
the evidenced commit is the tagged one, so a receipt built from a later commit
on the same version never implies it describes the released tree.

## After a successful tag

Dispatch **Archive Release Receipt** with the successful release run ID.
The Actions artifact expires after 90 days. Verify that the generated PR
adds the receipt at `docs/release-receipts/<version>/release-receipt.json`
and that its SHA-256 matches the annotated tag. Preserve the generated bytes.

If GitHub requests approval to run CI, verify the proposed change and approve
the `pull_request` run for that PR. The separate `workflow_dispatch` run
checks the proposal branch independently. Only merge after the required
checks have passed on the final PR revision.

On the automation branch, keep the generated receipt bytes untouched.
Add a separate commit with these three metadata edits.

- Advance `CITATION.cff` to the released version and the receipt's release date.
- Remove `tagPending` from `release-policy.json`.
- Update “The current release is” under [Current release state](#current-release-state)
  in this file, including the new receipt link.

The receipt-only commit fails CI until these edits accompany it. If the
archive workflow stopped after pushing the proposal, dispatch it again
on the default branch. It checks the receipt against the annotated tag
and reuses a matching branch without replacing your commits. Resolve a
reported mismatch by comparing the bytes before proceeding.

In the same PR, fold any
changelog entries recorded under `Unreleased` between the declaration and the
tag into the version's section, so `Unreleased` again holds only later work.

After a `1.0.x` or `1.0.0-rc.N` release, `npm run release:readiness`
on a later commit of `main` reports NOT READY. This is by design and is not a
regression. The binding holds only at its carrier: `verifyV1ReleaseBinding`
requires the binding to be added in the commit it is run at, and the archive
PR's merge is already a later commit. The `release-candidate-binding` gate
then fails with `v1 binding must be added once in the final carrier commit`,
and the two gates that read the binding, `release-tag-governance` and
`formal-verification`, fail with it. To read the release's own
verdict, check out the tagged commit and run the command there, with
`RELEASE_TAG_GOVERNANCE_RECEIPT_SHA256` set to the digest in the tag message.
The governance gate still fails there once the receipt is more than one day
old. The release run records the verdict at the time of tagging. An older
tree can also lack archives for tags fetched after its release. Main CI
tests the evaluators with passing and failing fixtures. It does not require
an ordinary commit to qualify as a release candidate.

The archive gate checks each receipt against its source commit, including
the required jobs as of that commit. It also checks the reverse direction.
Every fetched annotated release tag in the supported version range needs a
matching archive directory. Use a full checkout with tags. A local check
cannot detect a tag and its directory if both are absent locally.

After a successful prerelease rehearsal, close the prerelease line promptly
rather than leaving the repository indefinitely in an RC-labelled released
state. This is how `0.4.0` closed its `0.4.0-rc.1` line on 2026-08-02, through
the ordinary release commit: retitle the RC changelog section as the final
version, update the package, lockfile, and release-policy version, tag, and
date together, regenerate the third-party inventory, then repeat CI,
promotion, fresh tag dispatch, and receipt archival. `CITATION.cff` advances to
the final version only in that version's receipt-archive PR. The final tag is a
separate immutable ceremony; it does not
move or replace the RC tag.

## Preparing another 1.0 release

A patch after `1.0.0` follows the same evidence sequence as the final release
after `1.0.0-rc.N`. Each carrier adds seven files at fixed paths that remain
in the prior tag's tree.

- `research/measurement-candidate/site-behavior-lab-container-release-evidence.json`
- `research/measurement-candidate/container-evidence-manifest.bundle.json`
- `research/measurement-candidate/site-behavior-lab-container-package-inventory.json`
- `research/measurement-candidate/container-package-inventory.bundle.json`
- `research/measurement-candidate/site-behavior-lab-formal-verification-report.json`
- `research/measurement-candidate/formal-verification-report.bundle.json`
- `research/v1-release-binding.json`

`verifyV1ReleaseBinding` in `scripts/v1-release-contract.mjs` reads every
commit after candidate `C` up to carrier `S`. It accepts each bound file only
as one addition in that range, and the binding only as one addition in `S`
itself. Keeping the previous release's seven files in the new candidate
prevents the next carrier from passing verification.

- Rewriting a binding fails with
  `v1 binding must be added once in the final carrier commit`.
- Rewriting or deleting a fixed evidence file after the candidate fails with
  `post-candidate change is not single-introduction evidence`.
- Reusing the previous candidate puts the prior carrier in the verified
  range and fails the single-addition check.

To prepare a new release, follow these steps.

1. Delete the seven files in the declaration commit or before it. A deletion
   after the candidate is refused.
2. Keep all prior governance receipts and archived release receipts. Set the
   new readiness target and leave the citation on the latest receipted
   release when preparing a patch.
3. Require successful candidate CI, approved promotion and live verification.
4. Collect the six evidence files again from one successful `main` CI run and
   attempt. The verifier requires each Sigstore bundle to be signed at the
   candidate commit, so the previous release's files cannot serve.
5. Capture a new governance receipt.
6. Add the six files, the new receipt and the new binding in the final
   carrier. Repeat the CI, promotion, verification, independent digest
   selection, rehearsal, authorization and archive steps for this release.

For an RC followed by a final release the citation moves twice. The RC's
archive PR advances `CITATION.cff` to `1.0.0-rc.N` when it has a receipt. The
commit that declares `1.0.0` must set `CITATION.cff` back to the newest
stable receipted release, with that receipt's date: the declared version has
no receipt yet, and `selectCitedReceiptedVersion` in
`scripts/release-evidence.mjs` then prefers a stable receipt to a
candidate's. After `0.6.0` and `1.0.0-rc.1` that release is `0.6.0`. The
sentence "The current release is" under "Current release state" names the
cited version, so it changes in the same two commits. The final archive PR
advances both to `1.0.0`.

Between the deletion and the final carrier, `npm run release:readiness` shows
`release-candidate-binding`, `release-tag-governance` and
`formal-verification` failing. That is the state of every commit that is not
a carrier.

## Exact-source evidence

Every candidate receipt is generated by `scripts/release-evidence.mjs`. It
fails unless:

- Git `HEAD` is a full commit and the staged, tracked, untracked, and submodule
  worktree state is clean;
- any CI-provided commit identity exactly matches `HEAD`;
- package, lockfile, and release-policy versions agree, and the citation
  names the most recent receipted release (the declared version itself once
  its receipt is archived) with that receipt's recorded date;
- the evidence builder runs on exactly Node 26.15.1 with npm 11.21.3;
- the development status still has no tag, stable-API, or npm-publication
  claim; and
- each recorded artifact independently identifies that exact source commit.

The receipt contains no timestamp, branch name, runner ID, or moving URL.
Given the same source and artifact bytes, it serializes identically. Static
evidence lists every output file with its byte length and SHA-256 and validates
`deployment.json`. Container evidence records the exact local image ID, rootfs
layer IDs, OCI source/revision labels, architecture, size, embedded runtime
build commit and the independently executed Node 26.15.1 version. The runner
strips the global Node package managers. The evidence probe verifies the
absence of an npm executable on PATH. The probes use the exact image ID with
pulling and networking disabled, a read-only root filesystem, every capability
dropped, and no-new-privileges.

Generate a static receipt outside the worktree after a clean static build:

```bash
npm ci
# build:pages and test:smoke:static both fail closed without the public site
# URL: the static export refuses to guess an origin for canonical links.
export NEXT_PUBLIC_SITE_BEHAVIOR_LAB_SITE_URL=https://sitebehavior.org
# Match the public Pages build configuration in .github/workflows/ci.yml.
export SITE_BEHAVIOR_LAB_PAGES_BASE_PATH=""
export NEXT_PUBLIC_SITE_BEHAVIOR_LAB_SCAN_API_BASE=https://scan.sitebehavior.org
export NEXT_PUBLIC_SITE_BEHAVIOR_LAB_PDF_EXPORT_ENABLED=1
export NEXT_PUBLIC_SITE_BEHAVIOR_LAB_TURNSTILE_SITE_KEY=0x4AAAAAADo4etedrrGyi43a
# The browser tests stub scanner and challenge responses locally.
export STATIC_SMOKE_SCANNER_FIXTURE=1
npm run build:pages
npm run test:smoke:static
npm run release:evidence -- \
  --static-dir out \
  --output /tmp/site-behavior-lab-static-release-evidence.json
```

The output parent directory must already exist and the output path itself must
not. Receipt creation uses an exclusive, no-follow file open and rechecks the
clean commit before and after artifact inspection and output, so an existing
symlink cannot redirect a receipt write back into the checkout.

Generate a receipt for the exact image exercised by both Docker smoke lanes:

```bash
DOCKER_SMOKE_PUBLIC_R2=1 npm run test:smoke:docker
npm run release:evidence -- \
  --container-image site-behavior-lab:smoke \
  --output /tmp/site-behavior-lab-container-release-evidence.json
```

CI records those receipts after the corresponding build and smoke work, and
preserves them as `exact-sha-static-evidence-<sha>` and
`exact-sha-container-evidence-<sha>`. The container artifact also carries the
canonical `site-behavior-lab-container-package-inventory.json` generated from
the separate Trivy OS-license pass and cross-bound to the receipt's image ID,
rootfs layers, platform, and commit. A separate least-privilege job signs
these three JSON files. Their Sigstore bundles and result references are in
`exact-sha-provenance-attestations-<sha>`.

The same job signs the Worker module (`exact-sha-worker-attestation-<sha>`),
the published container receipt
(`exact-sha-published-container-attestation-<sha>`) and the split build record
and image test verdicts together (`exact-sha-split-build-attestation-<sha>`).
The eighth subject is the formal report below. The signatures cover the
named files. They do not verify the raw Trivy reports, static tree, OCI image,
registry image or the actual Cloudflare deployment. A receipt does **not** claim that a
separately deployed Cloudflare artifact has the tested image ID or static-tree
digest. Verify live identity separately. The first live `main` CI attestation receipt and independent readback
of the signed subjects for each candidate remain an external proof gate.
A static workflow test cannot satisfy that requirement.

The `formal-verification` job records `exact-sha-formal-verification-report-<sha>`, the
execution report of the suite files the `formal-verification` gate requires.
The attestation job signs it as a subject of its own and preserves its bundle
as `exact-sha-formal-verification-attestation-<sha>`. Verify the signature
and source again for each new candidate.

## Candidate gate

A release candidate is eligible for external rollout only when all of the
following refer to one reviewed commit:

1. The worktree is clean and local `HEAD`, remote `main`, the CI run SHA, and
   all commit-specific CI evidence artifact names agree exactly.
2. Fresh npm, RustSec, Trivy filesystem, and smoke-tested-image gates;
   dependency installation; app and Cloudflare typechecks; unit tests;
   production build; static build/smoke; Chromium smoke; and Docker public-R2
   smoke are green for that SHA. The image publisher and exact-SHA
   attestation jobs must pass. Preserve and verify the evidence manifests,
   package inventory, Worker module, published image reference, split
   build records and formal-verification evidence. See
   [`docs/supply-chain-assurance.md`](docs/supply-chain-assurance.md) for the
   exact claims and remaining external gates.
3. The changelog records the declared release in its dated section.
   The package, lockfile and release policy agree on the version. Every 1.0
   patch also has that exact readiness target. The citation names the most
   recent receipted release until the new receipt is archived.
4. Security review has no unresolved release-blocking finding. Any accepted
   risk has an owner, bounded scope, and expiry rather than a vague readiness
   claim.
5. Required isolated staging exercises pass on that exact SHA and their
   resources, credentials, objects, DNS, and fault hooks are then proven absent.
6. Repository rules enforce the four candidate-code gates (`supply-chain`,
   `app`, `smoke`, and `docker`) plus the reviewed-change policy before `main`
   can advance. The trusted main-only `attest` job then joins those four as the
   fifth required conclusion before `production` can advance. The actual
   Cloudflare deploy trigger is verified rather than inferred from either ref.

## Live release proof

External deployment is a separate, authority-gated operation. CI
fast-forwarding `production` identifies the eligible source; it does not by
itself prove that Cloudflare is connected to or deployed from that ref. Do not
call the rollout complete until the actual deploy path is verified and all of
these exact identities converge:

| Evidence | Required identity or receipt |
| --- | --- |
| local source | clean `HEAD` |
| GitHub source | `origin/main` and remote `main` |
| promoted source | remote `production` and successful CI SHA |
| deployment control | verified Cloudflare trigger or exact manual deploy receipt |
| scanner runtime | `/api/health` container and Worker commits, tested Worker SHA-256 and ready posture |
| Pages runtime | `/deployment.json` full deployment SHA |
| CI artifacts | attested export, image and package evidence, Worker module and published digest from the selected main run |
| live operations | canonical Production Health success for that SHA |

Wait for both deployment records and a subsequent production health
sample. `scripts/verify-release-production.mjs` checks the readbacks,
identity and chronology. Schema 3 release receipts include the immutable
container reference and Worker SHA-256 in `production`. Preserve earlier
receipts exactly as issued. The health response alone cannot establish
which bytes the provider ran.

The policy must remain `development` while unreviewed or unchecked changes can reach
production or while the Cloudflare deployment path lacks an enforceable link
to the eligible exact SHA. See the [branch rules](#working-model-under-branch-protection)
for the maintainer and contributor paths to `main`. Every production candidate
requires successful conclusions for the four candidate-code checks and the
trusted main-only attestation job. Require restricted production updates and
a current readback of the actual deployment integration.

Critical-operation claims additionally require current, separately retained
operator receipts for the WAF ceiling, bounded log query and retention,
dedicated-prefix R2 write/read/delete, egress containment or explicit reviewed
acceptance, rollback, credential ownership/rotation, and every feature-specific
staging canary. Feature flags must stay disabled until their own runbooks say
otherwise.

## Security review of the release path (2026-07-26)

An adversarial review of the release-path changes at `0e502f8`, run under the
strongest realistic threat model: an attacker who has fully compromised the
`prepare` job through a malicious dependency or malicious candidate code, and
who therefore controls the receipt bytes, every byte and file name of the built
`out/` tree, and both artifact uploads. The goal set for the attacker was to
obtain an attestation over a receipt that does not describe the real build, or a
tag over an unverified revision.

Three lenses were exercised: hostile-byte handling in the privileged verifier,
shell and expression injection across both changed workflows, and authorization
and privilege isolation. Six candidate findings were raised and all six were
refuted against the code. No trust-boundary regression was found.

Attacks specifically tried and closed, each by a named guard: path traversal and
`..` components out of the walk root; symlinks, FIFOs, sockets and other
non-regular entries; extra, missing, duplicated and lossily-decoded file names;
producer/verifier serialization divergence (executed over the real 3153-file
tree, including hidden entries); receipt key-order, duplicate-key and
numeric-format games; artifact substitution across runs or attempts; command
substitution and option smuggling through the corrections baseline; and
attacker-supplied baselines on `workflow_dispatch`.

Two limits are deliberate and documented rather than fixed. Resource exhaustion
through a single very large file fails the release rather than being rejected
early, which is a denial of service a compromised `prepare` already has by
exiting non-zero, and is not a signing bypass. And the receipt binds to the tree
the release job rebuilt, not to the bytes Cloudflare serves; the deployed SHA is
proven separately by the production-health monitor.

One real defect surfaced during the review and was fixed: the approved-actor
allowlist trimmed whitespace across the whole list after splitting on commas,
which also deleted the separators and collapsed a multi-name list into a single
name matching nobody. It failed closed, so it was never exploitable, but it
would have refused every release as soon as a second approver was added.

### Addendum: attest-only reruns (2026-09-24)

The review above counts artifact substitution across runs or attempts as
closed. One cross-attempt case is now accepted on purpose, so that "Re-run
failed jobs" after a transient attest failure validates the handoff its
prepare attempt uploaded instead of refusing it as substituted. The
boundary it keeps:

- only the attempt number comes from prepare's `handoff_run_attempt`
  output, and the validator requires it to be a canonical 1 through 100 no
  later than its own attempt;
- the run id and head SHA still come from the attest job's own environment
  and must match both immutable artifact records, so substitution across
  runs stays closed;
- every attempt of one run shares `GITHUB_SHA`, the workflow definition and
  the dispatch inputs, so a prepare job in any attempt is the same principal
  this review already treats as hostile, and the receipt and the static tree
  must name the same attempt;
- the attested and preserved path is the validator's own `receipt_file`
  output, never a prepare output; and
- the tag job's absent-ref rule is keyed to the attempt that minted the
  attestation, so it is exactly as strict as before for first attempts and
  tag-only reruns, and stricter for a full rerun.

## External control snapshot (2026-07-21)

This dated operator snapshot records what was verified; it is not evidence for
a later candidate and must be refreshed before any readiness claim:

- `origin/main`, `origin/production`, scanner `/api/health`, and Pages
  `/deployment.json` converged on
  `ea9e0f1b37388c195e045784bdcf6d40fe877ee0`;
- scanner Cloudflare Workers Builds was connected to
  `iAnonymous3000/site-behavior-lab`, root `/`, production branch `production`,
  deploy command `npm run cf:container:deploy`, include path `*`, non-production
  builds disabled, and build cache disabled; its latest verified build was the
  exact SHA above and was attributed to Dependabot;
- Cloudflare Pages was connected to the same repository with automatic
  deployments, build command `npm run build:pages`, output `out`, production
  branch `production`, include path `*`, build system v3, and build cache
  disabled. Production build variables included the scan API base, site URL,
  public Turnstile site key, Node version, and base path. Preview deployments
  remained public by default rather than Access-restricted;
- the POST `/api/scan` WAF rule was active at ten requests per ten seconds per
  IP with a ten-second block;
- Worker logs were queryable over the configured seven-day range; the inspected
  recent window showed 121 successes, zero errors, and redacted report URLs;
- GitHub governance remained below the release gate: the `main` ruleset blocked
  force-pushes and deletion but required neither status checks nor review, while
  classic `production` protection required only linear history.
- Pages still declared `NODE_VERSION=22` while this repository and CI require
  Node `24.14.1` with npm `11.11.0`; that toolchain mismatch and the public preview posture are
  release-control gaps even though the observed production SHA converged.

The digest-pinned Playwright base supplies the measured browser. The build
checks the architecture-specific binary for Node 26.15.1 with npm 11.21.3
before installing dependencies. The repository, Actions and image builds use
the same versions. The runtime stage removes global package managers. The
release-evidence probes check the Node version and absence of npm on the
tested image.

The source, deployment, WAF, and log observations are useful operational
evidence for that exact snapshot. The governance, toolchain, and public-preview
observations are release-policy blockers, and none of these receipts replaces
fresh verification for the final clean commit.

### Governance re-check (2026-07-30, read-only)

These are historical observations. For current `main` rules see the
[working model](#working-model-under-branch-protection).

- At this check, `Protect main history` (ruleset `19473770`) combined history
  protection with pull-request requirements and had no bypass actors.
- `Protect immutable release tags` (ruleset `20050122`) is active on
  `refs/tags/v*` with no bypass actors and blocks both deletion and every update.
  It makes a created release tag immutable, but does not by itself restrict who
  may create a new matching tag;
- the `release-tag` environment exists with `main` as its sole custom branch,
  requires review by `iAnonymous3000`, and allows that solo maintainer to review
  their own deployment. GitHub currently reports administrator bypass enabled,
  so the environment gate is live but is not yet an admin-proof authorization
  boundary;
- `Protect production evidence` (ruleset `20050303`) is active on
  `refs/heads/production` with no bypass actors. It requires linear,
  non-deleting, non-rewinding history and all five exact GitHub Actions checks,
  including the trusted main-only attestation job;
- `Restrict production updates to promoter App` (ruleset `20050309`) is active
  with the dedicated promotion App (`Integration` id `4436250`) as its sole
  bypass actor. During activation, a maintainer fast-forward and both the
  direct CI promotion (run `30553823520`) and independent fallback (run
  `30555628056`, attempt 1) were refused by `GH013` while the updater had no
  bypass. After the App became the sole bypass, fallback attempt 2 independently
  revalidated all five gates and advanced `production` to exact SHA
  `49b9062b845b1c5aa97ea90069083bce274fb79b`. Final readback matched `main`
  and `production`, kept the evidence ruleset's bypass list empty, and exposed
  the aggregate deletion, non-fast-forward, linear-history, status-check, and
  restricted-update rules;
- `v0.2.0` was never cut; `v0.3.0` was cut 2026-07-30 through the full
  ceremony (attestation 38013724, receipt sha256
  `0cc066fd00fb89cca23d591325de43aba37214bbf6f7118aca0cbd2fa3c7eb1b`
  embedded in the annotated tag and durably archived at
  `docs/release-receipts/0.3.0/`).

At the July re-check, tag creation was still open to other writers.
The [December 12 governance receipt](research/ops-receipts/release-tag-governance/249691ae4f01f37fd4772427feabbd62889732bbaadceb2eb24c6e26a7673519.json)
records the later creation rule. Only the release App may bypass that
restriction. The separate rule against tag updates and deletion has no
bypass actors. The `release-tag` environment still allows administrator
bypass. The [v1.0.0 run](https://github.com/iAnonymous3000/site-behavior-lab/actions/runs/48975013527)
used the required reviewer.

## Working model under branch protection

Read back both active GitHub rulesets for `refs/heads/main` on 2026-12-25.

- `Protect main history` (`19473770`) requires linear history and blocks deletion
  and non-fast-forward updates for everyone. It has no bypass actors.
- `Review contributor changes to main` (`22358093`) requires pull requests
  and checks. Only the maintainer has a standing bypass on this rule.
  For routine changes, the maintainer can push directly to `main` after
  [local validation](AGENTS.md). Scheduled publishers submit pull requests.

Every path requires successful main CI, exact-source attestation, promotion
by the dedicated App and live verification before declaring a rollout complete.

For changes submitted by pull request, including receipt archives:

1. Work lands on a topic branch (`codex/*` for the maintainer's sessions,
   `automation/*` for workflow-produced proposals, `dependabot/*` for
   dependency bookkeeping).
2. A pull request targets `main`. The ruleset requires the four candidate-code
   checks (Supply-chain Security; Typecheck, Unit Tests, Build; Chromium Smoke
   Test and Docker Runtime and Public R2 Smoke) from GitHub Actions, an
   up-to-date branch and every review thread resolved. Stale approvals are
   dismissed. Only squash and rebase merges are allowed.
3. Merge. Attestation is deliberately NOT a pull-request check: it runs only
   against trusted `main` after the merge, and the promotion path then
   advances `production` from a completed successful `main` run.

Required approvals stay at ZERO while this repository has one maintainer.
GitHub forbids approving your own pull request, so a one-approval rule would
deadlock every change; the protection value here is the required checks, the
PR surface itself, and the audit trail, not a self-review no one can perform.
Raise the approval count the day a second maintainer exists.

For incidents, keep both rulesets active. Use the same validated maintainer
path for an urgent fix and record the incident and its verification. Follow
[rollback](#rollback) for a revert. Tags and `production` retain their own gates.

## Measurement freeze

The [filter refresh](.github/workflows/update-brave-lists.yml) checks
`SITE_BEHAVIOR_LAB_MEASUREMENT_FREEZE`. Setting it to `1` suspends that
refresh. It does not stop the [v3 seed job](.github/workflows/seed-v3-corpus.yml),
in-flight runs, dependency changes or merges. A weekly seed run can open a
proposal. Publication requires review, integration and the ordinary promotion
and deployment checks. The [compatibility promise](docs/compatibility-promise.md)
describes the snapshots that reach publication.

Use the [current qualification procedure](docs/v1-release-qualification.md)
for a tag and the [v3 study requirements](research/v3-fieldwork/README.md#decisions-before-collecting-new-evidence)
for new measurements. Keep any required evidence from earlier releases.
The retired featured-gallery jobs cannot produce a new receipt.

<details>
<summary>Historical v2 collection procedure and August 2026 deferral review</summary>

The instructions below describe the original collection plan. The dated
jobs and dispatches are historical records. Do not use them to start a v3
collection or wait for them to run.

Three of the four writers listed here no longer exist:
`dependabot-bookkeeping` and `scan.yml` were removed in commit `2bffb6d1` and
`scan-featured` in commit `90e4556b`. `update-brave-lists` is the only one
still in the tree. The list is kept as the freeze's designed behavior.

- `update-brave-lists` skips its refresh (a mid-epoch filter change would move
  the Shields methodology identity under collected evidence).
- `dependabot-bookkeeping` skips its manifest regeneration.
- `scan.yml`, removed in commit `2bffb6d1`, ran the requested scan and
  uploaded its bounded artifact, but the publish job was gated off, so no
  ad-hoc report could join the corpus.
- `scan-featured` keeps running ONLY as the controlled r2 collection lane; the
  shared preflight refuses both frozen-v1 lanes (the scheduled fallback and
  the manual compatibility dispatch) while the freeze is set, and the r2 run's
  step summary discloses that it executed inside a freeze.
- `production-health` is an observer and keeps running. `scanner-fidelity`,
  also an observer, was removed in commit `2bffb6d1`.

Each quiesced workflow runs a loud `Measurement freeze notice` job instead of
skipping silently. The variable is read at run start; flipping it does not
affect in-flight runs.

Do not activate the freeze until the deferral review has completed:

1. Let the scheduled **featured-gallery** legs at 05:23 UTC on 2026-08-03 and
   2026-08-10 attempt all 13 formerly deferred sites: `coinbase.com`,
   `goodrx.com`, `mayoclinic.org`, `drugs.com`, `zocdoc.com`, `match.com`,
   `okcupid.com`, `cnn.com`, `reuters.com`, `etsy.com`, `wayfair.com`,
   `macys.com`, and `reddit.com`. Record both fresh workflow run ids and each
   site's outcome through the separate 45-day
   `featured-readjudication-outcomes-<run-id>-<attempt>` artifact. A missing,
   malformed, or early-aborted scan is `not-attempted`, never inferred as a
   deferrable site failure; both cycle artifacts must say `complete: true`.
   The 07:23 UTC seed-catalog legs do not cover these sites.
   If the controlled runner is not configured yet, the disclosed v1 fallback
   is re-adjudication evidence only; it does not satisfy the current-method r2
   corpus gate.
2. From 2026-08-11 through 2026-08-17 inclusive, land a reviewed
   re-adjudication PR. Its strict
   `research/ops-receipts/featured-readjudication.json` aggregate binds the two
   distinct scheduled-run/artifact identities, exact artifact ZIP digests and
   canonical outcomes, each exact historical cycle-catalog digest, one shared
   fixed-domain target-identity digest, and the final featured-catalog digest.
   Only `scanAvailability` metadata may change without changing that target
   identity. Re-defer only sites whose same closed unavailable reason repeated
   in both complete cycles, bind each deferral to the two fresh run ids, and
   set a new bounded `reviewAfter`; leave recovered sites active.
3. Only after that PR and every other candidate input change have landed,
   record the candidate SHA and activation time, verify the controlled r2
   runner configuration, and set
   `SITE_BEHAVIOR_LAB_MEASUREMENT_FREEZE=1`. The activation workflow fetches
   both historical run/workflow records, the historical catalog bytes at each
   run commit, and exact artifact ZIP bytes by immutable id. It verifies them
   against the aggregate, requires activation within 28 calendar days after
   the Aug 10 cycle and every retained deferral's `reviewAfter` to remain later
   than activation, and re-derives every disposition before it can mint the
   freeze receipt.

After the activation run completes, candidate readiness also authenticates the
activation receipt itself. It uses the receipt's run id/attempt to require the
completed successful exact workflow run, discovers exactly one non-expired
per-attempt artifact, re-reads its immutable metadata, verifies the bounded ZIP
digest, strict-extracts only the expected receipt filename, and byte-compares
it to the committed carrier. Release preparation performs the GitHub fetch in
a workflow-owned read-only-token step and passes candidate code only the four
bounded offline context files plus the prefetch step's domain-separated digest
of their exact names, sizes, and bytes; npm, readiness, and build steps never
receive that token.

The variable cannot police merges. An `automation/*` proposal whose
acquisition or validation began **before** freeze activation carries
pre-epoch inputs and must not be merged; close it and re-run its producer
against the frozen candidate. This does not forbid the collection lane:
post-activation `automation/featured-scan-*` proposals produced by the
controlled r2 workflow against that candidate may be reviewed and merged
during the freeze.

The two controlled runner cycles follow the ordinary proposal rule
sequentially. Merge a valid first-cycle proposal, then re-run the next cycle
from the resulting evidence carrier rather than leaving two regenerated
indexes in conflict or hand-combining them. Each report arm, A/A ledger, and
runner receipt records its actual producer commit (`C` or a later `S_i`), and
release readiness accepts it only when the verified measurement binding names
that commit on the clean `C..S` carrier chain and the producer strictly
precedes the commit that introduces its evidence. Calibration alone remains
bound to exact `C`.

**Retired A/A collection.** Commit `2bffb6d1` removed the producer and
archive workflows and the scheduled fidelity smoke. Commit `ac24536e`
removed `lib/scan-api.ts`. The obsolete acquisition script and build config
have been retired too. The following is historical procedure. Collection
requires a newly reviewed v3 driver and workflows.

A/A evidence has its own governed lane; the scheduled scanner-fidelity smoke
is not a release evidence producer. Dispatch `aa-study.yml` from protected
`main` only after the freeze is active. It runs the complete preregistered
frame in one unsharded controlled-runner job and uses an even repetition count
with deterministic AB/BA alternation for comparison studies. After that run
has concluded successfully, `archive-aa-study.yml` (removed in commit
`2bffb6d1`) independently reads back
the exact run attempt and artifact digest, verifies the frozen candidate and
frame, and signs a canonical producer receipt on a hosted runner. Its separate
write-capable job verifies the Sigstore bundle before opening the
`automation/aa-study-*` evidence proposal. The archive must retain
`attempt-ledger.json`, `evaluation.json`, `producer-receipt.json`, and
`producer-receipt.sigstore.json`; release readiness requires all four as one
study-local set and re-verifies the hosted attestation.

The binding keeps two candidate-resident contracts distinct. The candidate
input manifest digest-enumerates preregistrations, target frames, calibration
censoring policies, and the other frozen inputs at `C`; those files are not
post-candidate evidence. The separate measurement-identity manifest covers the
claim-affecting implementation, catalog, lists, and runtime identity without
including a preregistration or target frame. An A/A preregistration can
therefore bind that identity digest without forming a circular
preregistration-to-manifest hash.

</details>

The variable also quiesced only this repository's Dependabot bookkeeping,
which was removed in commit `2bffb6d1`, never GitHub's core Dependabot
service. Until a later code-enforced Dependabot pause
exists, no `dependabot/*` PR may be merged while the freeze is active. Leave
new dependency proposals unmerged (or close them) until the epoch ends; a
dependency-manifest change would move a claim-affecting candidate input.

One rule governs every stale report proposal: if the base branch advanced
after the proposal was validated, close the proposal and re-run its workflow.
That covers both the conflict case (two open proposals regenerate the report
manifest and corpus statistics from their own trees, so whichever merges
second conflicts in those generated files) and the quieter case where the
corrections-baseline ancestry check fails after a promotion lands. Do not
hand-merge regenerated output, and do not press Update branch on a report
proposal: updating merges the advanced base into the proposal and would mix
evidence generated under the old base with generator and schema code from the
new one, which is exactly the transplanted-tree hazard the proposal flow
exists to forbid. Re-running the workflow regenerates everything from one
tree and costs only machine time.

## Release 1.0 readiness manifest

`RELEASE_READINESS.json` is the single machine-readable source of the 1.0
gates; `npm run release:readiness` reports them and
`npm run release:readiness:check` fails unless every gate passes. The 1.0
release workflow requires that check for all `1.0.x` and `1.0.0-rc.N` releases.
A later commit cannot inherit the carrier's verdict. Governed `0.x` ceremonies
do not run the 1.0 gate.

Three gate families, all fail-closed (the manifest, not this prose, is the
authoritative gate list):

- **Decisions.** Recommended values are recorded in the manifest but stay
  red until a human edits the decision to `"status": "approved"` with
  `decidedBy` and `decidedAt`. The gate carries its own required-decision
  list, so deleting a pending decision is a failure, not an approval. A
  recommendation in a manifest is not a decision; approving one is a
  reviewed change like any other. The `compatibilitySurface` decision
  additionally pins the exact sha256 of `docs/compatibility-promise.md`, so
  editing the promise without re-approving it turns the gate red. The
  `reportRevisionR3` decision separately records an explicit selection; its
  recommended 1.0 disposition is to keep v2/r2, publish E1 and E2 as
  companion corrections for their immutable schema wording, and bank r3 for
  the 1.1 evidence-package design. The errata gate pins the required erratum
  ids and the exact digest of their published RFC text. Approval must copy the
  validator-reported digest of that complete disposition into the decision's
  `dispositionSha256`; changing even one required id, resolution, document,
  document digest, or selected vehicle then requires re-approval. The gate
  stays red until that disposition is selected and approved by a named human;
  approving a blank selection or merely deleting an erratum cannot satisfy
  it. The calibration decision is equally concrete: it can select only
  `per-detector-censoring-assignments-v1`, must pin the exact
  `research/measurement-candidate/calibration-censoring-policy-assignments.json`
  bytes, and must copy the producer's domain-separated `dispositionSha256`
  binding both the artifact and the per-detector analyzer semantics; the
  superseded zero-censoring approval is preserved verbatim in the decision's
  `superseded` block and its artifact stays readable at its historical path.
  A generic "settled" approval, a different path, or an unbound digest stays
  red, and the decision reads honestly as pending until the named human
  commits the approval.
- **Derived gates.** Corpus denominators,
  runner destruction receipts, controlled publication archives, the lifecycle
  readback receipt, and the release-receipt archive are all
  re-derived from committed evidence on every run (release 1.0 has only the
  last of these as a gate; the others belong to the research programme's
  contract); no artifact's
  self-declared verdict is trusted (lifecycle rules are re-validated from the
  recorded rule bytes; runner cycles are counted as distinct Actions runs;
  and each controlled publication manifest/receipt pair is matched to its
  runner artifact and governed report/provenance bytes). Missing,
  malformed, future-dated, or stale evidence is a failure with a reason,
  never a skip. Release-receipt archive verification additionally requires a
  full Git checkout with tags (`fetch-depth: 0`): it resolves the historical
  source commit/tree and input bytes, recomputes the receipt's internal static
  manifest, and requires the annotated release tag to target that commit and
  embed the archived receipt's sha256. The formal-verification gate differs
  in one respect: it does not run the suites again. It re-derives its verdict
  on every run from the execution report CI signed at the candidate, which
  the carrier binds with its bundle, and the report's counts, outcomes and
  catches are the producer's signed statement of one run, which this check
  does not recompute. The verdict needs every required suite file to have
  run there with no test or describe block skipped, left todo or failed, and
  with its pinned minimums of tests passed and catches recorded met (see
  [`docs/v1-release-qualification.md`](docs/v1-release-qualification.md)).
  It is red until a carrier binds such a report.
- **Operator attestations.** Release 1.0 requires none. Its `durable-soak`
  gate is a scope check while durable jobs stay committed off, and the WAF
  ceilings and container image licensing gates were removed on 2026-11-11:
  1.0 reads no provider receipt for the rate rules, and no human license
  review of the image has been performed. The egress backstop and log
  retention gates were removed the same day, with their deferral records:
  neither can pass as written, so 1.0 verifies no
  egress boundary independent of the application guard and does not re-verify
  log retention (see
  [`docs/v1-release-qualification.md`](docs/v1-release-qualification.md)).
  Their producers remain as operations and research tooling. A 1.0 evidence
  carrier that binds an operator receipt or attestation is refused.

  What follows describes the attestation machinery that remains, for durable
  activation and for the research programme's contract. Host truths code cannot see require a JSON attestation under
  `research/ops-receipts/`. For a post-candidate operator gate, first use the
  fixed producer in
  [`docs/operator-evidence-capture.md`](docs/operator-evidence-capture.md) to
  create the canonical receipt under `research/ops-evidence/`. Readiness
  re-parses that exact canonical file, re-runs its semantic verifier, and
  derives the attestation's candidate, deployment, and policy
  bindings from it; a hex digest typed into an attestation cannot satisfy a
  gate by itself. Generate the exact non-passing scaffold for a gate the
  committed manifest defines with the command below. It serves durable
  activation, not release 1.0, whose durable-soak gate is a scope check and
  needs no attestation, and it refuses until the transition receipt named
  below exists:

  ```bash
  npm run release:attestation-scaffold -- --gate durable-soak
  ```

  For the pre-candidate durable soak, the command directly verifies the two
  replay receipts, exact Git 0-to-1 config transition, transition receipt
  (written once by
  `npm run durable:transition-receipt -- --evidence <bundle.json>`; see the
  durable flip in
  [`docs/go-live-public-scanner.md`](docs/go-live-public-scanner.md)), and
  current enabled config, so it can fill the transition-derived durable
  bindings before candidate C exists. Copy the exact `ledger_sha256` printed by
  the authenticated soak-ledger aggregation into the scaffold's
  `ledgerSha256` placeholder; the hosted-evidence verifier re-derives and
  compares it. The attestation must also name exactly the authenticated
  monitor, restart, and exercise run/artifact digests in that order. The
  durable-soak hosted profile refuses unless the distinct exercise workflow
  ran from the exact enabled deployment inside the ledger window and proved
  normal completion, cancellation, completed-report recovery, and duplicate
  prevention; every completed report carries that deployment in its provenance
  and retained clean health responses bracket the exercise. The restart
  artifact proves the fifth behavior. Candidate verification additionally
  requires the exact digest-addressed archive to be append-only,
  carrier-resident, and digest-enumerated, while its subject attestation
  remains candidate-resident. The monitor, restart, and exercise producer
  closures must be byte-identical to candidate-approved source. A hand-entered
  digest or statement cannot replace any source artifact. For the later gates
  it loads the verified measurement
  binding and the canonical producer receipt, then fills every subject binding,
  `evidenceCapturedAt`, and the receipt's exact path-plus-digest reference. For
  egress that includes `candidateCommit`,
  `collectionEnvironmentDigest`, and `collectionProducerCommitsDigest` from
  the exact controlled-runner receipt set. It deliberately leaves
  only the named operator, attestation time, and any durable-only facts that
  cannot be derived as conspicuous `<required: ...>` placeholders. It also
  emits every claim with `"true": false`. Change a claim to true only after
  personally verifying it. The CLI refuses to guess when candidate, runner,
  replay, canonical operator, or container evidence that should be derivable
  is unavailable.
  Staging teardown is not a second post-candidate attestation gate: its
  canonical same-session receipt is captured between replay and production
  enablement, then digest-bound as part of the candidate-resident durable
  prerequisite.

  The manifest owns each gate's exact claim ids/text and required subject
  bindings. The validator refuses missing, substituted, duplicate, or soft
  claims; malformed or duplicate evidence references; noncanonical evidence
  timestamps; stale underlying evidence hidden behind a fresh signature; and
  malformed commit or digest bindings. The durable-soak gate additionally
  recomputes its minimum 24-hour window (the target remains seven days),
  requires its end to be fresh, and binds `evidenceCapturedAt` exactly to that
  end rather than accepting a duration asserted in prose. Its
  `restartObservedAt` must be a canonical instant inside that same window. A
  window at or above the 168-hour target requires no deviation and binds a
  literal `null`. A 24-to-under-168-hour window requires the separate
  non-passing approval scaffold described in
  [`docs/go-live-public-scanner.md`](docs/go-live-public-scanner.md), completed
  by a named human only after candidate selection. Anything below 24 hours is
  ineligible.

## Rollback

Nothing in this repository rewinds. `v*` tags are immutable and `production`
refuses non-fast-forward pushes, so "roll back" always means moving FORWARD to
a tree without the defect:

1. Revert the offending commits on a topic branch (`git revert`, never a
   force-push) and land the revert through the normal PR flow with all four
   required checks.
   If this restores a previous `public/v3` sample, preserve its report bytes.
   Set the restored manifest's `generatedAt` to a fresh UTC time later than the
   withdrawn sample and the index watermark. The index rejects a stale
   manifest. Commit the restored sample first. After compiling the test
   modules, run `node scripts/build-evidence-index.mjs <restored-commit> <withdrawn-publication-commit>`
   with the full publication SHAs. Commit the derived index in the same
   rollback PR and run `node scripts/build-evidence-index.mjs --verify`.
   Check the corpus API, history and restored links after promotion.
2. The merge triggers CI on `main`; a green run promotes `production` to the
   reverted tree through the ordinary App-authenticated fast-forward. No
   special rollback lane exists, on purpose: the fix travels the same gated
   path as the defect did.
3. If the defect shipped in a release, the tag stays: cut the next patch
   version from the reverted tree and note the supersession in its changelog
   section. A released tag is a historical claim about what was published,
   not a pointer to move.
4. If promotion itself must be held while the revert is prepared, set
   `vars.SITE_BEHAVIOR_LAB_PROMOTION_PAUSED=1`, and unset it when the revert
   merges.

Break-glass (above) remains the only exception, and it still cannot touch
tags or `production` directly.

## What may change in a committed report

These rules supersede section 9.6 of the frozen v2 specification. See the
[current RFC notes](docs/scan-report-v2-notes.md).

Preserve the exact bytes of published reports and their provenance
sidecars, including reports outside the corrections ledger and published
v3 seeds. Do not rewrite a report in place, even to widen redaction.
Preserve the append-only transparency log and corrections ledger.

- A corrected measurement receives a new ID and provenance. Follow the
  [corrections workflow](docs/corrections-ledger.md#review-workflow) to
  link the original and its replacement. Keep the original pinned.
- For exposed private data, use private reporting and the documented
  `privacy-superseded` process. The supported v1 replacement tool creates
  the sanitized copy under a new ID. In the same reviewed change, remove
  the original and its sidecar, append the event and verify history.
  Never put the removed value in the public record. Git history and
  archived releases may still contain it. If the format or evidence is
  unsupported, escalate privately without editing published bytes.
- If a reader correction narrows a class of claims without changing
  evidence, disclose the number of affected reports in the changelog and
  explain lasting limits in [limitations](docs/limitations.md). Check
  [when an event is required](docs/corrections-ledger.md) for disputed
  claims that still render as stated.

## Widening what a release may claim

The evidence schema accepts `development` and `released`, and it verifies the
released state rather than merely permitting it. Its version vocabulary is
bounded to the existing `0.x` line, `1.0.0`, its numbered `1.0.0-rc.N`
candidates and `1.0.x` patches with positive decimal patch numbers and no
leading zero. The workflow refuses `1.1.0`, patch prereleases such as
`1.0.1-rc.1`, build metadata, a blanket stable-API claim, npm publication
and any tag that differs from `v<version>`.

The mechanical 1.0 vocabulary does not make the release ready. The unprivileged
prepare job runs the canonical `release:readiness:check` over every gate the
manifest declares before any artifact handoff whenever the requested version is
on the 1.0 line. Each patch must pass every gate with its own evidence.
No gate of the 1.0 contract is a legal or license review. The detector-calibration and
A/A-repeatability evidence programs are recorded in the manifest's
`deferredGates` as gating the 1.1 calibrated-claims release; restoring them to
the 1.0 set is a reviewed enforcement edit. Nothing else is deferred. The
`egress-backstop` and `log-retention` operator gates were removed on
2026-11-11, with their deferral records, because neither can pass as written.
Release 1.0 therefore does not verify an
egress boundary independent of the application guard and does not re-verify
log retention; the readiness report lists the two deferred research gates by
name and does not mention the removed ones.

Never infer a tag, stable API, or general-availability claim from the `0.x`
package version or from the existence of a public production deployment.

# Contributing to Site Behavior Lab

A reader should be able to follow a finding back to a recorded visit, see
what the scanner missed and challenge the interpretation. A useful change
can be as small as correcting an ambiguous label or adding a test for an
incomplete recording.

## Report a problem

Search [existing issues](https://github.com/iAnonymous3000/site-behavior-lab/issues)
and [pull requests](https://github.com/iAnonymous3000/site-behavior-lab/pulls)
first. Choose the channel that protects the people and data involved.

| Report | What to include |
|---|---|
| [Bug or usability problem](https://github.com/iAnonymous3000/site-behavior-lab/issues/new/choose) | Steps, expected and observed behavior, version or commit, and a minimal example using public or synthetic data. |
| [Disputed finding](https://sitebehavior.org/corrections/) | The published report, scan date, exact claim or JSON field, proposed correction and supporting evidence. Keep unlisted report links and IDs out of public issues. |
| [Private security report](https://github.com/iAnonymous3000/site-behavior-lab/security/advisories/new) | Vulnerabilities, exposed personal data, secrets or sensitive URLs. Follow [SECURITY.md](SECURITY.md). |

If a second visit produced a different result, include the changed conditions
or coverage. The difference can help explain a finding even when both
recordings are accurate.

## Development

Use Node.js 26.15.1 and npm 11.21.3 as pinned in [package.json](package.json).
Install dependencies with `npm ci` and the browser with
`npx playwright install chromium`. Do not use `npm install` or `npm audit fix`
for setup. They can rewrite the pinned package-manager field in the lockfile
and invalidate the dependency inventory.

For the web app, follow the [local setup](README.md#run-it-locally).
To verify a change, start with a focused regression test. Include the case
where evidence is missing or ambiguous. Use synthetic fixtures where possible
so another contributor can reproduce the result without external traffic.

```sh
export NEXT_PUBLIC_SITE_BEHAVIOR_LAB_SITE_URL=https://example.org
npm run check
```

This checks TypeScript, Cloudflare types, the unit suite and the production
build. The build requires a public origin. The unit suite uses `jq` for
workflow checks and `unzip` for evidence packages. It recreates
`.unit-test-dist/`, so run it separately from another test build
in the same checkout.

For changes to the [reader verification guide](docs/verify-a-report.md),
run `node scripts/check-report-guide.mjs` with Bash, jq and Python 3 on
your path. CI runs these offline examples on the Ubuntu host.

For changes to static publication, run the following in the same environment
after committing the reviewed inputs. The export requires a clean Git
revision to identify the exact source. Set the scanner origin for both
steps. The fixture intercepts requests to that origin and the challenge
script. It exercises the scanner UI without launching live visits.

```sh
export SITE_BEHAVIOR_LAB_PAGES_BASE_PATH=/
export NEXT_PUBLIC_SITE_BEHAVIOR_LAB_SCAN_API_BASE=https://scan.example.org
export STATIC_SMOKE_SCANNER_FIXTURE=1
npm run build:pages
npm run test:smoke:static
```

The app and Docker smoke tests visit the project’s live homepage at
`https://sitebehavior.org/` through the guarded scanner. They exercise
the real scan, comparison and saved report paths. A failed load or challenge
stops the test. Do not run them without permission. Use the static fixture
above to test the browser interface without requesting visits.

## Changes to measurements

- Keep failed loads, challenges, skipped probes and partial coverage visible.
  Record how a change affects comparisons across scanner versions.
- Describe the observed visit. Leave intent, causation and legal conclusions
  to separate investigation.
- Use synthetic data in tests. Exclude secrets, cookie and storage values,
  personal data, sensitive URLs and screenshots from committed reports.
- Preserve published evidence. Follow the [corrections process](https://sitebehavior.org/corrections/)
  for the affected collection. The [append-only ledger](docs/corrections-ledger.md)
  covers the historical v1/v2 directory.
- For catalog entries, cite the sources for the mapping and document
  ownership, confidence, license and review date.
- Keep code, tests, documentation and any affected generated artifacts in
  sync. Check the [compatibility promise](docs/compatibility-promise.md)
  before changing report formats.

## Pull requests

Explain the problem, the affected claims and how a reviewer can verify the
change. Include the checks you ran, their results and any untested behavior.
Flag changes to privacy, storage, migration or deployment. Keep unrelated
changes separate. The [release process](RELEASE.md) governs publication.

CI rejects commits that credit an AI assistant or model. To check your
commits against the local reference for the main branch, run
`node scripts/check-commit-attribution.mjs "$(git merge-base origin/main HEAD)"`.

Contributions are licensed under [AGPL-3.0-or-later](LICENSE).

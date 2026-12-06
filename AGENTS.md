# Maintainer workflow

Commit routine changes directly to `main` after local validation. Do not create
a branch or pull request unless the user asks for one.

Production remains gated by the main CI checks, exact-source attestation, the
promotion App and live verification. Preserve those gates and their evidence:
direct to main does not mean direct to production.

To move work from an existing pull request onto `main`, make a fresh commit. A
reused pull request head SHA brings the PR's cancelled checks with it and
blocks GitHub's required checks on the production candidate.

Commits carry the maintainer's authorship. Credit no AI assistant or model in
commits, pull requests or release text. CI checks commits
(`scripts/check-commit-attribution.mjs`), not pull request or release text.

## Rules a check enforces

Each failing check names the fix. Add a row when a mistake repeats, and drop it when the mistake can no longer happen.

| Rule | Enforced by |
| --- | --- |
| No commit credits an AI assistant or model | `scripts/check-commit-attribution.mjs`, run in `ci.yml` |
| `isRecord` is defined once, in `lib/guards.ts` | `lib/shared-guards.test.ts` |
| Every export is named somewhere besides its declaration | `lib/unreferenced-exports.test.ts` |
| No eslint directives, because the repo runs no eslint | `lib/no-lint-suppressions.test.ts` |

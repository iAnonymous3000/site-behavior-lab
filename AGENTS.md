# Maintainer workflow

Commit routine changes directly to `main` after local validation. Create a
branch or pull request only when the user requests one or when archiving a
successful, authorized release as described below.

After a protected tag succeeds, follow [After a successful tag](RELEASE.md#after-a-successful-tag).
Use the Archive Release Receipt workflow to open the archive pull request.
Check the generated receipt against the annotated tag, keep its bytes intact,
and commit the release metadata separately on the same branch. Merge only
after the required checks pass. Archiving grants no deployment authority.

Production requires the main CI checks, exact-source attestation, the
promotion App and live verification. Preserve those gates and their evidence
for every change, including direct pushes to `main`.

To move work from an existing pull request onto `main`, make a fresh commit. A
reused pull request head SHA brings the PR's cancelled checks with it and
blocks GitHub's required checks on the production candidate.

Commits carry the maintainer's authorship. Credit no AI assistant or model in
commits, pull requests or release text. CI checks commits
(`scripts/check-commit-attribution.mjs`), not pull request or release text.

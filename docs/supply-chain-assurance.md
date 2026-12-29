# Supply-chain assurance gates

This document separates checks the repository can enforce automatically from
release claims that still require an externally verified build or service.

## Licenses: what is recorded and what is not

Third-party items and the container image's OS packages are inventoried with
their declared licenses, and the inventories are checked by machine. No human
license review has been performed, of the third-party items or of the
container packages. What a package's metadata or a scanner says about a
license is evidence, not a legal conclusion. No release gate asks for a
license review, and release 1.0 does not claim one. The sections below give
the detail: `THIRD_PARTY_INVENTORY.json` for source dependencies, the signed
container package inventory for the image, and
`CONTAINER_IMAGE_PACKAGE_REVIEWS.json`, which is a record of the image's
package set with every row `unreviewed`, not a release requirement.

## Enforced CI checks

Production promotion requires the `Supply-chain Security` and Docker jobs.
CI uses Node 26.15.1 and npm 11.21.3.

- The npm check contacts the live registry and audits the root lockfile at
  every severity. The investigation fixtures have separate locks.
- cargo-audit 0.23.0 checks the project locks against a fresh RustSec
  database. Vulnerabilities and warnings fail those checks.
- The [auditor](../tools/cargo-audit.json) and
  [wasm-bindgen CLI](../tools/adblock-wasm/build-pins.json) have their own
  dependency locks. The build checks each upstream archive and original
  lock digest, applies the reviewed dependency changes, verifies the
  resulting lock digest and builds with `--locked`. Each update names the
  old version, new version and checksum. A removal must match one exact
  entry in that version of the named package. The separate tool
  audits fail on vulnerabilities and yanked crates. Their JSON reports
  retain maintenance and soundness warnings for review.
- Trivy v0.77.0 runs through the pinned v0.36.0 action over the repository,
  lockfiles, secrets and configuration. Before compiling the application,
  the Docker job scans the pinned runner base for OS vulnerabilities. It
  uses a separate fresh database to scan the exact
  `site-behavior-lab:smoke` image after both runtime smoke tests. It then
  records license evidence for every OS package in that same image.
- Both Docker jobs use Buildx v0.39.1 and a digest-pinned BuildKit v0.35.2.
  The dependency and runtime base caches use separate scopes. Their v2
  keys exclude layers cached by the previous builder.

Both fixed and unfixed HIGH/CRITICAL Trivy findings fail their jobs. Scanner
steps continue only far enough to upload machine-readable JSON; explicit final
steps turn every scanner, JSON-validation, or artifact-upload failure back into
a blocking result. Action caches are disabled and database updates are
mandatory. Static workflow tests cannot demonstrate access to advisory
services or current databases. Each run records the findings and the
outcome of those checks for the revision and databases it used.

When an Ubuntu scan fails, CI compares the image's installed package versions
with Canonical's releases for Ubuntu 24.04. An outdated package requires an
image update. If every blocking finding lacks a Trivy fix version and the
image already contains every published fix, CI records possible database lag.
Uncertain results keep the gate closed and do not request a retry.

An hourly check considers only the latest push to the current main commit.
It requires the Docker job to be the only failure and a Trivy database
published after that failure. A separate job with no checkout can rerun that
same CI run up to twice within 20 hours of its creation. Each attempt must
pass the full scan, attestation and promotion checks.

The Playwright image includes [Node 26.15.1](https://nodejs.org/en/blog/release/v26.15.1).
Before executing Node, the Dockerfile verifies the path and SHA-256 of the
binary against the official archive for the target architecture. It also
checks Node, npm 11.21.3 and the bundled Chromium headless shell.
The runtime stage removes global package managers and the
WebKit-only GStreamer "bad" plugins. Release evidence runs the inspected
image by ID with `--pull=never`, networking disabled, a read-only root
filesystem, all capabilities dropped and no new privileges. It checks the
Node version and confirms that no npm binary answers.

### Offline investigation fixtures

The saved recorder inputs reproduce earlier measurements. They are
excluded from the public runtime. Check the versioned manifests under
`investigation/runner/s4` and `investigation/runner/s5/steps` separately.
Copy each pair to a fresh temporary directory as `package.json` and
`package-lock.json`, then run `npm audit --package-lock-only --ignore-scripts`
there. This requires no install or fixture execution.

On December 12, 2026 the S5 scanner lock had no reported advisories.
The S4 recorder lock for REA 6.8.0 had nine affected package entries,
including indirect findings. The two critical entries trace to
[cross-spawn on Windows](https://github.com/advisories/GHSA-ghv9-86vm-4v8m).
The fixture runs on Linux. Other entries include
[isomorphic-git](https://github.com/advisories/GHSA-pvh8-4vwp-j58p),
[ws](https://github.com/advisories/GHSA-37g9-w4hg-h9qr) and
[Zod](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5). The package
counts alone cannot establish which paths a fixture executes.

Keep these inputs for isolated reproduction only. A replacement recorder
needs a new lock, runtime pins, image digest, schema and control checks,
and a repeat of the [sealed fixture run](post-rc1-checks.md#before-a-private-visit).
Keep the prior recording and its inputs together.

## Third-party inventory

`THIRD_PARTY_INVENTORY.json` is generated deterministically from
`package-lock.json`, the Cargo locks and manifests of both Rust workspaces
(adblock-wasm and trust-kernel, including the kernel and Wasm crates),
the pinned 31-list metadata, `scripts/github-cli-build-tool-manifest.json`,
the design-font manifest and font and license files, and the S4 recorder's
`package-lock-6.8.0.json` and `node-runtime.json`.
The S5 scanner fixture has no separate inventory rows. The
[investigation tests](../investigation/test/runner-boundaries.test.ts) and
[image build](../investigation/runner/s5/steps/check-and-transpile.cjs) require
exactly six packages. Each version, registry URL and integrity hash must match
its root lock entry, including the TypeScript alias `@typescript/old`.
Shared crates are counted once when their source, version and checksum agree.
For npm aliases the inventory uses the package's name and retains the
installation path from the lockfile.
`npm run supply-chain:third-party:check` recomputes it and rejects byte drift.
It records the evidence present in those files, including package versions,
registry integrity/checksums, filter URLs, byte counts, and SHA-256 identities.

The site's own typefaces are under `designFonts`: the five WOFF2 files that
`public/fonts/` serves and the four static TTF files the share card reads from
`lib/og-fonts/`. `scripts/design-fonts-provenance.json` names each file's
upstream repository, upstream file, that file's version and SHA-256, and the
license file beside it; the generator measures each font file and license file
from the repository, refuses a font file under either folder that the manifest
does not name, and records the license as declared only where the committed
license file states it. `scripts/build-design-fonts.mjs` remakes the files from
the upstream files.

The downloaded-tool entry is GitHub CLI 2.107.0, used only to verify artifact
attestations when a build host does not provide the exact CLI. The inventory
binds the immutable upstream release and tagged MIT license, the upstream
checksum manifest, and the exact Linux x64/arm64 and macOS x64/arm64 archive
URLs, archive SHA-256 digests, and extracted `gh` binary SHA-256 digests. The
bootstrap and generated inventory both parse that same strict canonical
manifest; neither carries an independent copy of the trust pins. The entry
explicitly records `usage: "build-only"`, `runtime: false`, and
`redistributed: false`: the downloaded verifier is not part of either shipped
runtime. The declared MIT identifier is upstream evidence, like every other
declared license in the inventory, not a human legal determination.

Bootstrap reads the response stream under a 64 MiB ceiling before accepting
the archive digest, then extracts only the expected `bin/gh` bytes with the
bounded Node gzip/tar or ZIP parser; `tar`, `unzip`, and other PATH extraction
tools are never invoked. PATH candidates and the cache output must be
canonical absolute regular files. Cache parents must be owned, non-writable by
group/other, and free of symlinks; installation uses an exclusive no-follow
temporary, verifies it, and creates the final name with an atomic no-clobber
hard link. An existing file, symlink, directory, or racing destination is
refused rather than replaced.

The inventory is deliberately not named a notices file. Cargo.lock proves no
licenses for its 79 third-party packages, and the filter metadata proves no
licenses for its 31 sources; those entries remain `UNKNOWN`.

No human license review has been performed. CI checks each entry against
the inventory inputs. The generator reads filter metadata only. It does
not parse license statements inside the bundled filter lists. An
`UNKNOWN` row leaves the terms unresolved even when a list contains a
license header. Release 1.0 makes no claim that redistribution terms,
attribution or source requirements have been reviewed.

Until 2026-11-11 the repository carried `THIRD_PARTY_REVIEWS.json`, a ledger
covering npm, third-party Cargo packages, filter lists and downloaded tools,
and a 1.0 release gate that required every runtime row to be reviewed. No row was ever
reviewed. The gate and the ledger were removed together, because a gate whose
only evidence is one maintainer's sign-off adds no independent assurance.
75 of the 203 npm entries are not marked development-only in `package-lock.json`.
The development dependencies include pdf.js, its optional canvas packages
and undici. Host checks and private calibration still depend
on the reviewed versions. The S5 fixture has its own undici dependency.

The WebSocket test server and Miniflare share one patched `ws` version.
The root [npm override](https://docs.npmjs.com/cli/v11/configuring-npm/package-json/#overrides)
uses `$ws` so a direct update also moves Miniflare's copy. Two literal
versions can drift during an automated update and stop npm with
`EOVERRIDE`. Verify the resolution with `npm ls ws` and run the WebSocket
and worker tests when updating it. Historical recorder locks remain separate.

## Exact container OS-package inventory

Container system packages stay outside `THIRD_PARTY_INVENTORY.json`. That
file is a deterministic source inventory;
an OS package set is instead a property of one platform-specific final image,
its immutable base, and every runtime-stage filesystem change.

After Docker smoke, CI runs a second pinned Trivy v0.77.0 image pass with the
standard license scanner, OS-only package scope, and `list-all-pkgs`. The raw
`trivy-container-image-licenses.json` is preserved with the vulnerability JSON
as diagnostic scanner output, but it is not canonical evidence: Trivy includes
per-run fields such as `ReportID`, `CreatedAt`, target names, and moving tags.

`npm run supply-chain:container-inventory` reduces that report to
`site-behavior-lab-container-package-inventory.json`. It refuses the report
unless its exact image ID, ordered rootfs diff IDs, operating system,
architecture, and source commit match the independently generated container
release-evidence manifest. The canonical artifact records sorted package
name/version/architecture/source-package/license facts, a SHA-256 evidence
digest per row, and a SHA-256 digest over the exact package array. Timestamp,
tag, target, and scanner-report IDs are deliberately omitted.

For a human review, download the `container-security-<commit>` artifact from
the same CI attempt as the signed package inventory. Its
[`container-package-notices.json`](../scripts/container-image-package-notices.mjs)
records the full installed binary and source versions, including epochs and
distribution revisions. CI runs the reader as the scanner user in the same
image by ID with networking disabled and a read-only filesystem. It checks
the commit, image ID and complete set of binary names and architectures
against the inventory. The diagnostic file itself is unsigned.

Start with packages that have no scanner detections. Match each package to
the corresponding `dpkg` entry and read its `/usr/share/doc/<package>/copyright`
file. Verify the resolved path, byte count and SHA-256, including any referenced
texts under `/usr/share/common-licenses`. A missing file is recorded as
`null`. Investigate missing or conflicting evidence against the exact source
package. A shared source or identical notice can help group the work. Each
binary still needs its own determination and evidence references.

No human license review of these packages has been performed. The inventory
records the licenses Trivy detected for each package, and that scanner output
is evidence, not a legal conclusion. The inventory itself is checked by
machine: its producer refuses a report that does not match the image, CI signs
its exact bytes, and a 1.0 evidence carrier must bind it with that signature.

`CONTAINER_IMAGE_PACKAGE_REVIEWS.json` is the separate ledger that was meant
to hold a human determination for each of those rows. As of 2026-11-11 every
row is `unreviewed`. `npm run supply-chain:container-reviews:sync -- --inventory <path>` adds
new facts as `unreviewed`, drops absent rows, and resets a determination when
its package evidence digest changes. It never invents a license conclusion.
`npm run supply-chain:container-reviews:check -- --inventory <path>` fails CI
on a missing, orphaned, duplicate, malformed, or stale row. Tracked
`unreviewed` rows remain mergeable and are reported as incomplete. The checker
accepts only the canonical ledger, row, and obligation fields, refuses future
review dates, and exports a readiness validator that returns the exact
candidate commit, container image digest, canonical inventory digest, and
package-set digest only alongside the completeness verdict.

Release 1.0 no longer reads this ledger row by row. The
`container-package-review` gate, which required every row to be reviewed, was
removed on 2026-11-11, and a 1.0 evidence carrier no longer binds the ledger.
The `container-image-licensing` gate, which asked an operator to attest that
the review was complete and every distribution obligation met, was removed
the same day. Release 1.0 therefore requires no license review of the image,
by row or by attestation, and none has been performed. The ledger and its CI
check remain in use. CI checks the OS package identities and upstream
versions against the committed rows. The research programme's
measurement-candidate binding includes the ledger digest.

The initial 512 unreviewed rows were mechanically seeded from a
checksum-verified Trivy v0.70.0 scan of the digest-pinned Playwright base, with
the two packages explicitly purged by the runtime Dockerfile removed. That
bootstrap did not establish the contents of a final image. CI rescans the
smoke-tested image. The ledger uses Trivy's upstream version. An Ubuntu
revision or epoch change alone need not change the ledger. Inspect the
Dockerfile pins and the separate, unsigned `container-package-notices.json`
for installed distribution versions. The signed inventory binds the
specific image identity.

The ledger covers OS package-manager records. Both the OS ledger and the
source inventory omit the separately installed Node executable. The
Dockerfile checks its architecture-specific SHA-256 before running it.
The scheduled drift report compares `.node-version` with stable releases
on the same major line in the [Node release index](https://nodejs.org/dist/index.json).
These checks do not decide distribution obligations. A reviewed row must record a substantive
determination with at least one authoritative license-evidence reference,
including when no distribution obligations apply. Any obligations use
separate structured dispositions and evidence references. No release reads
those rows today: the ledger is a record of the image's package set, not a
release requirement.

Every legal evidence reference is content-addressed. The only accepted forms
are `repo:<normalized-relative-path>#sha256=<64-lowercase-hex>` and a canonical,
credential-free, query-free
`https://<dns-name>/<path>#sha256=<64-lowercase-hex>` URL. A label such as
`x`, a dashboard pointer, a moving URL, or a bare filesystem path is rejected.
The exact-image licensing producer
(`npm run ops:evidence:container-licensing`) serves the research programme's
contract only. Release 1.0 has no gate that reads its receipt, and a 1.0
evidence carrier that binds the receipt is refused. It reopens every `repo:` target beneath the
real repository root, refuses symlinks and non-files, bounds its size, and
checks its exact bytes against the reference digest. It also requires the same
path and digest to exist as a Git blob at the exact reviewed candidate commit;
an untracked, post-candidate, or disappearing working-tree file is not release
evidence. The licensing receipt enumerates the complete canonical evidence set
and binds its digest and candidate-resident repository paths. The repository
root is an explicit validator dependency and never falls back to the process
working directory. HTTPS references remain explicit content commitments for
legal review; their canonical URL and digest are bound by the review-ledger
digest, but the local producer does not fetch or runtime-authenticate the remote
HTTPS content.

The measurement-candidate binding repeats that check at the release boundary:
it digest-binds the final review ledger, enumerates a unique sorted
`packageLegalEvidence` entry for every `repo:` reference in both license and
obligation rows, and requires each entry to be byte-identical to its
candidate-resident Git blob. The review ledger is an explicitly enumerated
post-candidate evidence modification; the referenced legal files are frozen at
the candidate. A local or untracked file therefore cannot become release
evidence merely because the licensing producer could read it.

## Vendored trust kernel WASM

`lib/trust-kernel-wasm/sbl_trust_kernel_wasm.wasm` is first-party: it is
built from `tools/trust-kernel` and imports nothing. The scanner requires
both the module and TypeScript to classify an address as public. If the
module cannot load, the scanner refuses the address. See the
[decision record](address-kernel-flip-criteria.md#flip-decision-record).
Three checks bind the module to its recorded bytes.

- `lib/address-kernel.ts` refuses a file whose SHA-256 is not the pinned one
  before compiling it.
- `lib/address-kernel.test.ts` fails unless that pin is the digest
  `tools/trust-kernel/reproducibility-contract.json` records for every host
  it lists.
- The Trust Kernel workflow rebuilds the module twice from clean on a hosted
  runner and compares its build with the contract. It does not read the
  vendored file itself; the two are tied through the test above.

The deployed module exports the two numerical classifiers. The text input
buffer, readout and allocation functions belong to the separate test
harness. Build it with `node scripts/trust-kernel-build.mjs harness --out
<temporary-path>`. Pass that path as `--harness` to the address differential
runner alongside the verified production module. The runner cross-checks
the two classifiers on decoded inputs and checks the text parser against
its reference. A spelling the parser rejects can still describe bytes that
the numerical classifier accepts.

The digest binds the bytes to a build. It does not bind them to the Verus
proof, which is about the Rust source: the compiler is trusted.

## Vendored adblock WASM

`tools/adblock-wasm/reproducibility-contract.json` deterministically binds the
three checked Rust inputs, the pins of the rebuild described below, and all
four runtime WASM/JavaScript outputs by byte count and SHA-256. `npm run wasm:verify-reproducibility` fails when any bound
file or any blocker policy changes without a reviewed contract update.

The check verifies file integrity. The current binary identifies rustc
1.96.1 commit `31fca3adb283cc9dfd56b49cdee9a96eb9c96ffd` and names
wasm-bindgen 0.2.130 and walrus 0.27.3 in its `producers` section. The
December 12 rebuild of adblock-rust 0.13.7 maps Cargo registry paths to
`/sbl/cargo-home/registry/`. Verification requires that prefix and rejects
the host-specific registry paths found in earlier builds.

The vendored files have come from more than one kind of build. The
wasm-bindgen 0.2.130 rebuild of adblock-rust 0.13.5 (2026-11-10) was made
with wasm-pack on macOS arm64. It recorded its wasm-pack command and generator
versions in the commit that vendored it, and clean rebuilds with that command
on that host produced its bytes. On 2026-11-25 the four files were replaced
when `checkDetailed`, `newWithDebug` and `sourceCount` were added; that commit
does not say how they were built. On 2026-12-07, when `serde_json` moved to
1.0.157, the module was replaced and the other three files did not change. Its
commit records that the module came from the pinned rebuild described below,
and the hosted rebuild gave the same bytes. On December 12, 2026 the
pinned rebuild replaced the module with adblock-rust 0.13.7 and `psl`
2.1.277. The JavaScript and declaration files stayed byte-identical.

The December 21 rebuild adds inert redirect mappings, corrects source
line attribution and distinguishes a regular expression's end anchor from
first-party rule options. The loader checks the JavaScript and WASM
against the contract before use. It verifies the size and digest of the
decoded rules and the source order, excludes the iOS- and Android-specific
bodies, and retains their headers to preserve source numbering. Both APIs
reuse the same detailed engine. The snapshot digest identifies the inputs.
The scanner version identifies how the simulation applies them.

The [December 26 pin review](toolchain-review-2026-12-26.md) records two
clean builds of adblock-rust 0.13.11. Both matched the four vendored files.
The Rust suffix dataset stays at `psl` 2.1.277. These builds do not establish
reproducibility on every host.

The [December 29 engine review](toolchain-review-2026-12-29.md) covers the
move to adblock-rust 0.14.0 on Linux x64.

Earlier wasm-pack builds could resolve a different walrus when installing
wasm-bindgen, and could skip wasm-opt when its cache was empty. The pinned
build checks the CLI build lock and invokes the verified wasm-opt directly.
The cached copy on the host that built the 2026-11-10 set (arm64-macos), with which a
rebuild reproduced all four files of that set, has `bin/wasm-opt` SHA-256
`e541f303219f9b6caa1661daea44510249da278736b7f2e320910051e7bbd4cd` and
`lib/libbinaryen.dylib` SHA-256
`9dc88d02f1aa84de40a8e8dbe5f3a023a8b5bcafaf1308ae20926ab425c533fb`. Both were
checked against the upstream release on 2026-11-12: they are the files inside
`binaryen-version_117-arm64-macos.tar.gz`, whose SHA-256
`f2d962ff294b38ea3cfbbae8f6c728089d9375a57bac9a1880eb86779d6d3a84` is the one
the release page publishes beside it. The contract declares `wasmOpt` 117.
The WASM records no wasm-opt marker. Each build checks the executable's
digest and version before it runs the optimizer.

### The pinned rebuild

`scripts/adblock-wasm-build.mjs` rebuilds the four vendored files from
`tools/adblock-wasm` without wasm-pack, in the three steps wasm-pack ran
(cargo, wasm-bindgen, then `wasm-opt -O` on the one module), and compares the
result with the vendored files byte for byte. Its pins are in
`tools/adblock-wasm/build-pins.json`:

- rustc and Cargo 1.96.1, installed by rustup and held to the channel
  manifest's archive hashes the way the trust kernel's build holds its
  compiler. rustup itself is not pinned.
- wasm-opt from the binaryen `version_117` release archive for the host,
  by size and SHA-256 of the archive and SHA-256 of the files the build runs.
- wasm-bindgen 0.2.130 compiled from the crate archive crates.io serves
  (SHA-256 `c37f6904387d19a319525c74af274c73912f3871c35555aa49f3ea64ebb2fc7a`)
  with `--locked` after checking the upstream and updated build locks as
  described above. Both name walrus 0.27.3. The CLI build uses
  [tiny_http 0.12.2](https://rustsec.org/advisories/RUSTSEC-2026-0729.html).
  Cargo drops its optional `log` dependency in this build. Other packages
  still use `log`. This change only affects the CLI build lock.
  The prebuilt wasm-bindgen from the project's release page
  is not used: it writes its git commit into the `producers` section, so its
  output differs from the vendored module in that string.
- A neutral Cargo home under `/sbl/` and the `-C metadata` values Cargo
  assigned to the 49 target crates on macOS arm64. Cargo's values depend
  on the compiler host. Every build applies the recorded table and remaps
  the workspace, Cargo home and Rust sysroot to fixed paths. Generating
  new output no longer reads a path from the previous binary.

  `node scripts/adblock-wasm-build.mjs metadata` prints the table for the
  host it runs on; on macOS arm64 it prints the pinned one, and every build
  there checks that again.

`verify` makes two clean builds, the second from a copy of the crate at
another path with another target directory and an empty cargo home, and
requires both to equal each other and the vendored files, and neither to name
a path of the building host.

What was observed, and no more:

| Date | Host | Environment | Result |
| --- | --- | --- | --- |
| 2026-11-12 | `aarch64-apple-darwin` | macOS 27.2 on Apple silicon, native; rustup 1.29.3 | two clean builds equal the four vendored files of that day |
| 2026-11-12 | `x86_64-unknown-linux-gnu` | Ubuntu 24.04.5 container, linux/amd64, run by Docker Desktop on an arm64 Mac, so emulated; gcc 13.3.0; rustup 1.29.3; not a GitHub-hosted runner | two clean builds equal the four vendored files of that day |
| 2026-11-13 to 2026-12-07 (UTC) | `x86_64-unknown-linux-gnu` | GitHub-hosted `ubuntu-24.04` runner, in the `Ad-block Module Rebuild` workflow | each of its four runs on `main` passed: two clean builds equal the four vendored files of that commit |
| 2026-12-12 | `aarch64-apple-darwin` | macOS arm64, pinned Rust toolchain and freshly compiled wasm-bindgen CLI | two clean builds equal all four vendored files with the neutral Cargo path |

The four files of 2026-11-12 were `sbl_adblock_wasm_bg.wasm`
`e24f44849c65b429f63a88de371505d8a188fbc27230ace3b093caa0be3d3911`,
`sbl_adblock_wasm.js`
`99e31f976a0a70c68e050d6eda87648238bdb8e61ea14697a79a1d0e56acb6ed`,
`sbl_adblock_wasm.d.ts`
`919759b3a73fc490df296a07b1685273e5c2d298c315ab6996480007de246885` and
`sbl_adblock_wasm_bg.wasm.d.ts`
`23b08c5df2ecd378a3dae7890f31de2ae90e3db271c3e7653b280a3123bd26b1`. The
contract records the current four digests. The November and December
rebuilds described above each apply to their own source revision.
The hosted runs on `main` through December 7 covered the 2026-11-12 set
on 2026-11-13, the 2026-11-25 set on 2026-11-26 and 2026-12-04, and the
2026-12-07 set on 2026-12-07 (UTC).

The `Ad-block Module Rebuild` workflow runs the same three commands on a
GitHub-hosted runner when a file the build reads changes. Nothing reads that
workflow's conclusion (it is not a required check, for the reason its file
gives), so it shows whether the vendored files can be rebuilt and does not
enforce it.

The contract remains `blocked` with the claim
`integrity-only-not-reproducible-build`. Two blockers remain. The rebuild
workflow is optional and the approved `wasmReproducibility` decision in
`RELEASE_READINESS.json` covers file integrity only. Changing the claim
requires reviewed provenance, enforcement of the clean rebuild and byte
comparison in CI, and an owner decision.

The locally compiled wasm-bindgen executable can differ between hosts.
The receipt binds the executable used on one host to the checked source
archive and reviewed build lock. The rebuild compares the four final files.

Legal review is separate, and none has been performed: byte reproducibility does not establish that the
bundled engine or filter-list corpus satisfies every notice or redistribution
obligation.

## CI handoff and deployment credentials

The typecheck runner builds the front Worker and verifies a local Wrangler
`--no-bundle` upload against the exact module bytes. The Docker runner
saves its tested image as a one-day compressed artifact on main. A
separate publisher loads it without starting it, checks the image ID,
revision, tree, platform and ordered layer identities against CI evidence
and checks the registry manifest bytes by digest with `docker buildx
imagetools inspect --raw` before comparing its configuration ID. Only its
publication step receives registry write credentials. Pull requests may
read the build cache, while exports are confined to trusted runs.

The Pages job prefers `CLOUDFLARE_PAGES_DEPLOY_TOKEN`. The container
readback step prefers `CLOUDFLARE_CONTAINER_READ_TOKEN`. Both use
`CLOUDFLARE_CONTAINER_DEPLOY_TOKEN` if the narrower secret is absent.
Provision and verify separate credentials at the provider before treating
that separation as enforced. The deploy job verifies the Worker attestation
and deploys the downloaded JavaScript with bundling disabled. The version
and digest in health are deployment declarations. Only the full chain of
CI evidence, deployment readbacks and live checks supports a release.

## GitHub artifact attestations

The separate `Attest exact-SHA evidence manifests` job runs only for a
non-pull-request workflow on `main`, after the required CI jobs, image tests and
registry publication succeed. Candidate code is never checked out or executed in
that job. Its permissions are exactly `contents: read`, `id-token: write`,
`attestations: write`, and `artifact-metadata: write`, so pull-request code does
not receive OIDC or attestation authority.

The job uses `actions/download-artifact` v8.0.2 at commit
`9000827ccba6bdab643e8b6fd33ac0654aef8333` and `actions/attest` v4.2.2 at
reviewed commit `1e69f48acb82d1966a394da916b4c1698aa569d6`. It downloads the artifact
names for the current `github.sha`, parses both receipts plus the normalized
package inventory, and rejects any source mismatch. It independently
recomputes the package-row and package-set digests and cross-checks the
inventory's image ID, platform, and rootfs layers against the container
receipt. It then creates separate attestations whose exact subjects are:

- `site-behavior-lab-static-release-evidence.json`;
- `site-behavior-lab-container-release-evidence.json`; and
- `site-behavior-lab-container-package-inventory.json`.

The resulting Sigstore bundles, attestation IDs, and GitHub URLs are preserved
for 90 days as `exact-sha-provenance-attestations-<sha>`. Promotion depends on
this job.

The job separately attests the bytes of `container-worker.js`, the
published container record containing the immutable registry digest,
and the split build and image-test records. The respective bundles live
in `exact-sha-worker-attestation-<sha>`,
`exact-sha-published-container-attestation-<sha>` and
`exact-sha-split-build-attestation-<sha>`. The export, image and live
deployments are not themselves the three JSON subjects above. Each
deployment workflow separately attests its readback on an isolated runner.
`scripts/verify-release-production.mjs` ties these to successful attempts,
the same CI run, the intended image and Worker, and subsequent live health.

The same job signs one more subject and keeps it apart from those three:
`site-behavior-lab-formal-verification-report.json`, the execution report the
`formal-verification` job writes with `npm run release:formal-verification-report` and
preserves as `exact-sha-formal-verification-report-<sha>` (see
[docs/v1-release-qualification.md](v1-release-qualification.md)). The job
checks the report's kind and version, that it names the current `github.sha`,
and that its bytes are canonical, then attests it and preserves the bundle for
90 days as `exact-sha-formal-verification-attestation-<sha>`. It does not run
the suites again or judge the report's content: the producer writes a report
only after its own run met the release gate's rule, and the gate judges the
content again when a carrier binds it. The signature shows that the `attest`
job of a `main` CI run at that commit signed those exact bytes. That they are
the bytes the `formal-verification` job wrote follows from the workflow, in which the job
downloads the artifact that run uploaded, and is not something the signature
shows. Neither shows that a claim of the bounded suites holds outside its
stated domain.

The workflow contract is statically tested, but no local run can prove that
GitHub accepted, stored, and can independently return these attestations for
this repository. Before treating the gate as operational release evidence,
the first successful live `main` CI run must preserve all three bundles and an
operator must independently read back and verify all three evidence subjects
against `iAnonymous3000/site-behavior-lab`. That live receipt/readback remains
an external release gate until it actually succeeds. The same holds for the
formal verification report: until a live `main` run has signed one and an
operator has read its bundle back, that subject's workflow contract is tested
statically only.

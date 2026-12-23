# Reproducing the S5 fixture run

Use the repository's pinned Node and npm, a clean checkout of the commit to
test and an offline Docker Desktop builder for Linux ARM64. The fixture image
has no production entry. The historical S4 inputs have known advisories.
Use them only for the isolated fixtures described in
[the private visit checklist](../../../docs/post-rc1-checks.md#before-a-private-visit).
Keep the workspace private, including the reference text and capture files.

Run the blocks in order from the repository root in the same shell. The first
two work without Docker. The six scanner package archives must already be in
the default npm cache. The script verifies each against the scanner lock before
staging it. Both the host and the builder will use the same committed sources.

```sh
set -eu
umask 077
commit=$(git rev-parse HEAD)
work=$(mktemp -d "${TMPDIR:-/tmp}/sbl-s5.XXXXXXXX")
printf 'Private workspace %s\n' "$work"
mkdir "$work/src" "$work/host" "$work/scn" "$work/runs"
git archive "$commit" -- lib investigation/core investigation/runner/s5 package-lock.json tools/adblock-wasm/reproducibility-contract.json > "$work/src.tar"
tar -xf "$work/src.tar" -C "$work/src"
s5="$work/src/investigation/runner/s5"
identity=$(shasum -a 256 "$work/src.tar" | cut -d' ' -f1)
node - "$s5" "$work/scn" <<'NODE'
const fs = require("node:fs"), crypto = require("node:crypto"), path = require("node:path");
const [, , root, out] = process.argv;
const lock = require(path.join(root, "steps/package-lock-1.66.1.json"));
let files = 0;
for (const [key, entry] of Object.entries(lock.packages)) {
  if (!key) continue;
  const [algo, sum] = entry.integrity.split("-");
  if (algo !== "sha512") throw Error("Unexpected algorithm");
  const id = Buffer.from(sum, "base64").toString("hex");
  const file = path.join(require("node:os").homedir(), ".npm/_cacache/content-v2/sha512", id.slice(0,2), id.slice(2,4), id.slice(4));
  const bytes = fs.readFileSync(file);
  if (crypto.createHash(algo).update(bytes).digest("base64") !== sum) throw Error(key);
  fs.writeFileSync(path.join(out, ++files + ".tgz"), bytes, {flag:"wx"});
}
if (files !== 6) throw Error("Check the package set");
NODE
```

## Build the host reference set

The host recompiles the scanner and derives reference text independently.
The full fixture run compares the host reference digest to the digest the
image reports. The image uses the same scripts and locks.

```sh
cp -R "$work/src/lib" "$work/src/investigation" "$work/src/tools" "$work/host/"
cp "$work/src/package-lock.json" "$work/host/commit-package-lock.json"
cp "$s5/steps/package-1.66.1.json" "$work/host/package.json"
cp "$s5/steps/package-lock-1.66.1.json" "$work/host/package-lock.json"
(
  cd "$work/host"
  export npm_config_cache="$work/cache" npm_config_offline=true npm_config_ignore_scripts=true
  for archive in "$work"/scn/*.tgz; do npm cache add "$archive"; done
  npm ci --offline --ignore-scripts --no-audit --no-fund
)
node "$s5/steps/check-and-transpile.cjs" "$work/host"
node "$s5/steps/reference-set.cjs" "$work/host" "$work/references.json"
```

## Build and run the isolated fixtures

Use a local builder with both exact base images already loaded. The preflight
only inspects local inputs. If the historical S4 image is absent, consult the
[S4 build record](../s4/COMMANDS.md) and verify its full digest before use.
The build's network option applies to build steps. Keep the builder offline
too, since base image resolution is separate.

`BUILD_COMMIT` identifies the revision. `IDENTITY_DIGEST` is the 64-hex
build identity checked against the plan and written in the source event.
Fixture mode takes it directly from the build, so any such value can agree.
Here it is the SHA-256 of the input archive. The image ID is checked separately.
This fixture binding cannot establish an independently approved production
identity.

```sh
node "$s5/preflight.mjs" --s5-tarballs "$work/scn"
tag="sbl-s5-fixture:$commit"
docker --context desktop-linux buildx build --builder desktop-linux \
  --platform linux/arm64 --pull=false --network=none --load \
  --build-context "src=$work/src" --build-context "scn=$work/scn" \
  --build-arg "BUILD_COMMIT=$commit" --build-arg "IDENTITY_DIGEST=$identity" \
  --iidfile "$work/image-id" --tag "$tag" "$s5"
image=$(cat "$work/image-id")
test "$image" = "$(docker --context desktop-linux image inspect "$tag" --format '{{.Id}}')"
node node_modules/typescript/bin/tsc -p tsconfig.investigation-test.json
DOCKER_CONTEXT=desktop-linux node investigation/runner/s5/run-container-tests.mjs \
  --tag "$image" --runs "$work/runs" --references "$work/references.json"
```

Only the full run can return a passing verdict. Check exit status, all entries
and `verdict` in `$work/runs/results.json` and confirm container cleanup.
A run with `--only` is diagnostic. Retain the source revision, input digest,
image ID, reference digest and results together for review. Leave all raw
output outside the repository. This procedure grants no deployment authority.

# TLA+ specifications

TLC explores every reachable state of a model within the configuration's
bounds. These results depend on the event alphabet, initial state and
assumptions in that configuration. The checks against real code differ for
each model.

| Specification | What the checks cover |
| --- | --- |
| [Case machine](case-machine/README.md) | The investigation workspace's case and attempt transitions, authority checks and purge rules on five plans. CI compares the real machine with the committed export. |
| [Turnstile probe cache](turnstile-probe-cache/README.md) | The public ingress preflight cache. The unit suite checks five observable properties. Only TLC checks the internal count of running probes. |
| [Shared-worker hold](worker-hold/README.md) | Historical browser observation model. Commit `9fb380e7` retired the scanner that used it, the replay suite and the TLA-HOLD rows. The model and its export remain available for reproduction. |

The [formal verification register](../docs/formal-verification.md) describes
the active case machine checks under TLA-CASE and TLA-EXPORT. A passing
model cannot establish how Chromium behaves or how a hosted service handles
an actual request.

## What runs in CI

The case machine suite runs without Java. It compares the reachable states
and transitions of the implementation against counts and digests in
[`conformance.json`](case-machine/conformance.json), replays selected traces
and checks that deliberately broken variants fail. During regeneration the
exporter also compares every state and event directly with the real machine.

The separate `.github/workflows/tla-checks.yml` workflow was removed in
commit `2bffb6d1`. It used to run TLC and sign a receipt. A green CI run
today does not mean TLC ran again. The retired hosted receipt tool and its Linux runtime
pin are available in that workflow's last revision. Local runs share the
jar check in `scripts/tla-tools-lib.mjs`. A partial check reports only the
selected plans or worlds and refuses unknown names.

## Reproduce an export

Start in the repository root with dependencies installed. For the same
case machine checks as CI, run the following command.

```sh
npm run test:tla-case-machine
```

To run TLC, use Java 11 or newer and the jar listed in
[`tla-tools.json`](tla-tools.json). The scripts check its SHA-256 before
starting Java. Use an absolute jar path because TLC runs in a different
directory. The example assumes the jar is in the repository root. If Java
is outside your PATH, add `--java /absolute/path/to/java` to each exporter
or mutation command.

```sh
jar="$PWD/tla2tools.jar"

# Current case machine. Allow time for roughly three million states in the six-slot plan.
node node_modules/typescript/bin/tsc -p tsconfig.investigation-test.json
node scripts/tla-case-machine-export.mjs --jar "$jar" --workers 2 --check

# Historical shared-worker model.
node node_modules/typescript/bin/tsc -p tsconfig.test.json
node scripts/tla-worker-hold-export.mjs --jar "$jar" --workers 2 --check
```

Use the TypeScript compiler path shown above. The shortcut in
`node_modules/.bin` can select TypeScript 6, while CI compiles with
TypeScript 7.

With `--check`, any difference from the committed bytes fails the run.
Add `--candidate /absolute/path/to/output.json` to keep the differing
output for review. To regenerate an export after changing a recorded input,
omit `--check`. Run every plan or world and review the export and
`specs/tla-tools.json` together with the source change. Each export records
the SHA-256 of its scripts, specifications, configurations and jar. Even a
comment in the exporter changes its digest. Never edit a digest by hand.

## Check individual configurations and seeded faults

With the same jar, the following runs one configuration directly and then
checks that each seeded fault breaks the expected invariant. The subshell
keeps subsequent commands at the repository root.

```sh
jar="$PWD/tla2tools.jar"
(cd specs/case-machine && java -cp "$jar" tlc2.TLC -workers 2 -deadlock -config six-slots.cfg CaseMachineMC)
node scripts/tla-case-machine-mutations.mjs --jar "$jar"
node scripts/tla-worker-hold-mutations.mjs --jar "$jar"
```

The `-deadlock` flag disables TLC's default deadlock check. Both models
intentionally allow terminal states without successors. Their invariants
specify what must hold in those states.

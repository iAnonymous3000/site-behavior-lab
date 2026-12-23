// The production entry (G-6). Not copied into any image S5 builds: S5 builds a fixture image only,
// and the handler is registered for one attempt. It runs that attempt with the scanner's
// ordinary visit options and none of its test options, against the handler at the origin it is
// given. A test holds that this file and every runner module it reaches name no test option of the
// scanner and nothing of the stand-in.
//
// The supervisor gives the start its four environment values. The separate read-only plan must
// match them and the image. This entry stays closed until a trusted plan source is provisioned.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runAttempt } from "./runner/core.mjs";
import { handlerClient } from "./runner/handler-client.mjs";
import { readLaunchFile } from "./runner/launch.mjs";

const GUARD_PORT = 8899;
const BROWSER = "/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux-arm64/chrome-headless-shell";

let launch;
let build;
try {
  if (process.argv.length === 2) {
    build = JSON.parse(readFileSync("/opt/s5/build.json", "utf8"));
    launch = readLaunchFile("/run/sbl/plan.json", process.env, build);
  }
} catch {
  // No file contents or exception details in the container log.
}
if (!launch) {
  console.error("Runner start refused: no matching attempt plan");
  process.exit(64);
}
const { plan, handlerOrigin } = launch;
const require = createRequire("/opt/scanner/package.json");
const scanner = require("/opt/scanner/dist/lib/scanner.js");
const { isScanFailureCause } = require("/opt/scanner/dist/lib/scan-failure-causes.js");
const { liveAttemptRows } = require("/opt/scanner/dist/investigation/core/live-attempt.js");
const { partyKey } = require("/opt/scanner/dist/lib/domain-utils.js");
const shapes680 = require("/opt/scanner/dist/investigation/core/recorder-shapes-6-8-0.js");
const shapes = require("/opt/scanner/dist/investigation/core/recorder-shapes.js");
const { startGuardProxy } = await import("/opt/harness/guard-proxy.mjs");

const result = await runAttempt({
  plan,
  build,
  liveAttemptRows,
  client: handlerClient(handlerOrigin),
  scanner,
  isScanFailureCause,
  partyKey,
  siteKey: partyKey(new URL(plan.payload.url).hostname),
  references: JSON.parse(readFileSync("/opt/s5/reference-set.json", "utf8")),
  domains: JSON.parse(readFileSync("/opt/s5/recorder-domains-6.8.0.json", "utf8")),
  shapes: { readObserveOutput680: shapes680.readObserveOutput680, readInspectOutput680: shapes680.readInspectOutput680, readRecorderFailure: shapes680.readRecorderFailure, isShapeRefusal: shapes.isShapeRefusal },
  browserExecutable: BROWSER,
  // Internal progress can contain a target URL or a thrown message.
  // Report the exit code without printing the visit details.
  progress: () => {},
  startRecorderGuard: async ({ cdpPort, onRefusal }) => {
    const server = await startGuardProxy({ port: GUARD_PORT, allowedOrigins: [`http://127.0.0.1:${cdpPort}`], logPath: "/tmp/recorder-guard.jsonl", onRefusal });
    return { port: GUARD_PORT, close: () => server.close() };
  },
  visitOptions: {}
});
process.exit(result.exit);

// One CLI process per attempt. Report the actual browser launch separately.
// Never persist command lines, profile paths, browser logs or page contents.
import type { ChildProcess } from "node:child_process";
import { subscribe } from "node:diagnostics_channel";
import { readdirSync } from "node:fs";
import { runSblCli } from "../../lib/v3/cli";
import { scanSiteV3 } from "../../lib/v3/scanner";
import { sha256 } from "../../lib/v3/measurement-coverage";

async function acquire() {
  const [mode, url, destination] = process.argv.slice(2);
  const examples = mode === "examples" || mode === "examples-preflight";
  const local = mode === "rehearsal" || mode === "examples-preflight";
  if (local ? !/^http:\/\/(north|south)\.localhost:\d+\/$/.test(url)
    : (mode !== "pilot" && !examples) || !url.startsWith("https://")) throw new Error("Unexpected visit");

  const observation = {
    browserPid: null as number | null, profileSha256: null as string | null,
    emptyProfile: false, browserExited: false, failure: null as string | null
  };
  let launches = 0;
  subscribe("tracing:child_process.spawn:start", (data) => {
    const child = (data as { process: ChildProcess }).process;
    const prefix = "--user-data-dir=";
    const profile = child.spawnargs.find(arg => arg.startsWith(prefix))?.slice(prefix.length);
    if (!profile) return;
    launches++;
    // This synchronous callback runs before Chromium can populate its profile.
    observation.profileSha256 = sha256(Buffer.from(profile));
    try { observation.emptyProfile = readdirSync(profile).length === 0; }
    catch { observation.emptyProfile = false; }
    child.once("spawn", () => { observation.browserPid = child.pid ?? null; });
    child.once("exit", () => { observation.browserExited = true; });
  });

  const result = await runSblCli(["scan", url, "--format", "json", "--output", destination], {
    scanImpl: (request) => scanSiteV3(examples ? {
      ...request, activeInputProbe: false, policyCheck: false, consentMode: "observe", comparisons: []
    } : request, {
      disableBrowserRetry: true,
      ...(local ? {
        allowLoopbackFixture: true,
        resolveCnameChain: async () => ({ chain: [], terminated: true }),
        passiveDwellMs: 350, scrollDwellMs: 350, inputDwellMs: 350
      } : {})
    }),
    stderr: (message) => {
      if (/timed out|timeout/i.test(message)) observation.failure = "timeout";
    }
  });
  if (result !== 0 || launches !== 1 || !observation.browserPid) observation.failure ??= "scan-failed";
  process.stdout.write(JSON.stringify(observation));
}

if (require.main === module) void acquire().catch(() => { process.exitCode = 1; });

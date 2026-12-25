import { createHash, randomUUID } from "node:crypto";
import { link, lstat, open, unlink } from "node:fs/promises";
import path from "node:path";
import type { CDPSession, Page } from "playwright";
import { BROWSER_V3_SCAN_RESPONSE_MAX_BYTES } from "../../report-resource-limits";
import { countProbeStatusV3 } from "../count-format";
import { LOCAL_RECORDING, recordedVisit, scriptResponse, type ActivityWindow, type ScriptActivity } from "../local-recording";
import { waitForScanOperationV3 } from "../scanner/wait-for-operation";
import type { ScanArmV3 } from "../schema";
import type { SblCliDeps } from "./index";

const boundary = (signal: AbortSignal) => AbortSignal.any([signal, AbortSignal.timeout(2000)]);

/** A local profile has two windows. V8 resets its coverage counters at
 * each sample. If a read fails, never combine it with the next window.
 * The disposable context owns the CDP session even on deadline expiry. */
export class LocalScriptRecorder {
  readonly activity: ScriptActivity = {
    beforeScroll: { state: "unavailable", requestIds: [] },
    scroll: { state: "unavailable", requestIds: [] }
  };
  private session?: CDPSession;
  private readonly seen = { beforeScroll: new Set<string>(), scroll: new Set<string>() };

  async start(page: Page, signal: AbortSignal) {
    const active = boundary(signal);
    try {
      const session = await waitForScanOperationV3(page.context().newCDPSession(page), active,
        late => late.detach());
      this.session = session;
      await waitForScanOperationV3(session.send("Profiler.enable"), active);
      await waitForScanOperationV3(session.send("Profiler.startPreciseCoverage", {
        callCount: false, detailed: false, allowTriggeredUpdates: false
      }), active);
    } catch {
      this.release();
      signal.throwIfAborted();
    }
  }

  async sample(window: ActivityWindow, signal: AbortSignal) {
    if (!this.session) return;
    const active = boundary(signal);
    try {
      const { result } = await waitForScanOperationV3(this.session.send("Profiler.takePreciseCoverage"), active);
      const urls = this.seen[window];
      let remaining = 100_000;
      let limited = false;
      // Look only for a positive execution flag. No function names, code,
      // offsets, query strings or hashes are copied into the file.
      for (const item of result) {
        if (--remaining < 0 || urls.size >= 1500) { limited = true; break; }
        if (!/^https?:\/\//.test(item.url)) continue;
        if (item.url.length > 8192) { limited = true; continue; }
        for (const fn of item.functions) {
          if (--remaining < 0) { limited = true; break; }
          if (fn.ranges[0]?.count > 0) { urls.add(item.url); break; }
        }
      }
      this.activity[window].state = limited ? "limited" : "sampled";
      if (window === "scroll") {
        await waitForScanOperationV3(this.session.send("Profiler.stopPreciseCoverage"), active);
        this.release();
      }
    } catch {
      this.release();
      signal.throwIfAborted();
    }
  }

  private release() {
    void this.session?.detach().catch(() => {});
    this.session = undefined;
  }

  match(arm: ScanArmV3) {
    const counts = new Map<string, number>();
    for (const r of arm.network) counts.set(r.url, (counts.get(r.url) ?? 0) + 1);
    for (const window of ["beforeScroll", "scroll"] as const) {
      const sample = this.activity[window];
      if (sample.state !== "unavailable") {
        for (const r of arm.network) {
          if (!scriptResponse(r) || counts.get(r.url) !== 1 || !this.seen[window].has(r.url)) continue;
          if (r.phase !== "passive-load" && r.phase !== "consent-choice" &&
              !(window === "scroll" && r.phase === "scroll-interaction")) continue;
          sample.requestIds.push(r.id);
        }
      }
      this.seen[window].clear();
    }
    this.release();
  }
}

export async function recordCommand(
  args: string[], deps: SblCliDeps, out: (text: string) => void, err: (text: string) => void, signal: AbortSignal
) {
  const [url, flag, target] = args;
  if (args.length !== 3 || flag !== "--output" || !target || target.startsWith("-") || !target.endsWith(".json")) {
    err("Usage: sbl record <public-url> --output <new-file.json>\n");
    return 1;
  }
  try {
    const parsed = new URL(url);
    if (!["https:", "http:"].includes(parsed.protocol) || parsed.username || parsed.password || /[?#]/.test(url)) {
      throw new Error("Invalid URL");
    }
  } catch {
    err("Use a public HTTP(S) page without credentials, query or fragment. Record only pages you may test.\n");
    return 1;
  }

  return saveLocalCase(target, out, err, async () => {
    const { scanSiteV3, closeSharedBrowserV3 } = await import("../scanner");
    const capture = new LocalScriptRecorder();
    const scan = deps.scanImpl ?? scanSiteV3;
    signal.throwIfAborted();
    const report = await scan({
      url, device: "desktop", acquisition: "cli", comparisons: [], consentMode: "observe",
      activeInputProbe: false, policyCheck: false, scrollCheck: true, gpcEnabled: false, shieldsMode: "off"
    }, { signal, cliHandlesSignals: true, disableBrowserRetry: true, localScriptProbe: capture })
      .finally(deps.closeBrowserImpl ?? closeSharedBrowserV3);
    const arm = report.leadArm;
    // The ordinary network stack can independently contain names even
    // when the profile omitted them. Keep frame locations only here.
    const networkRows = arm.network.map(row => {
      if (!row.initiator?.callStack) return row;
      const callStack = row.initiator.callStack.map(({ url, domain, line, column }) => ({ url, domain, line, column }));
      return { ...row, initiator: { ...row.initiator, callStack } };
    });
    const reduced = { ...report, leadArm: { ...arm, network: networkRows } };
    const recording = { schema: LOCAL_RECORDING, report: reduced, activity: capture.activity };
    recordedVisit(recording, reduced);
    const network = countProbeStatusV3(arm.probes.network);
    const scroll = arm.phases.find(p => p.name === "scroll-interaction")?.status ?? "unavailable";
    const first = capture.activity.beforeScroll.state;
    const second = capture.activity.scroll.state;
    const incomplete = arm.loadOutcome !== "ok" || network !== "complete" || scroll !== "completed" ||
      first !== "sampled" || second !== "sampled";
    const summary = "Page " + arm.loadOutcome + ", network " + network + ", scroll step " + scroll +
      ". Script samples before scroll " + first + ", scroll window " + second + ".\n";
    const bytes = Buffer.from(JSON.stringify(recording) + "\n");
    if (bytes.length > BROWSER_V3_SCAN_RESPONSE_MAX_BYTES) throw new Error("Recording too large");
    return { bytes, incomplete, summary };
  });
}

/** Create a new owner-readable file only after the visit succeeds. A hard
 * link publishes the complete bytes without ever replacing another file. */
export async function saveLocalCase(
  target: string, out: (text: string) => void, err: (text: string) => void,
  capture: () => Promise<{ bytes: Buffer; incomplete: boolean; summary: string }>
) {
  const destination = path.resolve(target);
  const staging = path.join(path.dirname(destination), ".sbl-" + randomUUID() + ".tmp");
  let removeStaging = false;
  try {
    const exists = await lstat(destination).catch(e => {
      if (e?.code === "ENOENT") return null;
      throw e;
    });
    if (exists) { err("Choose a new file. The destination already exists.\n"); return 1; }
    const file = await open(staging, "wx", 0o600);
    removeStaging = true;
    let bytes: Buffer;
    let incomplete: boolean;
    let summary: string;
    try {
      ({ bytes, incomplete, summary } = await capture());
      await file.writeFile(bytes);
      await file.sync();
    } finally {
      await file.close();
    }
    const digest = createHash("sha256").update(bytes).digest("hex");
    try {
      await link(staging, destination);
    } catch (error) {
      // The synced file is now the only complete copy. Leave its mode and
      // random name intact. Never echo the destination or a raw OS error.
      removeStaging = false;
      const reason = (error as NodeJS.ErrnoException).code === "EEXIST"
        ? "Another file took the destination." : "Could not link the recording at the destination.";
      err(`${reason} Recover the private recording from ${path.basename(staging)} in the output folder.\n` +
        summary + "SHA-256 " + digest + "\n");
      return 1;
    }
    out("Saved a private local recording. Review coverage gaps before drawing conclusions.\n" + summary +
      "SHA-256 " + digest + "\n");
    return incomplete ? 3 : 0;
  } catch {
    err("Could not save this recording. Check the target, Chromium installation and local output directory.\n");
    return 1;
  } finally {
    if (removeStaging) await unlink(staging).catch(() => err("Check the output folder for a remaining private .sbl-*.tmp file.\n"));
  }
}

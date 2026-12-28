/** The local command is the only runner. No evidence reader starts it. */
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { browserProcessEnvironment, SCAN_CHROMIUM_LAUNCH_ARGS } from "../../browser-process-env";
import { startPublicScanProxy, type PublicScanProxy } from "../../public-scan-proxy";
import { runScannerCleanupWithinDeadline } from "../../scanner-resource-lifecycle";
import { assertPublicHttpUrl } from "../../url-safety";
import { check } from "../journey/shape";
import { proxyCoverage } from "../proxy-coverage";
import { partitionedStorageProfileV3 } from "../scanner/chromium-profile";
import { buildArmContextOptionsV3 } from "../scanner/run-arm";
import { waitForScanOperationV3 as within } from "../scanner/wait-for-operation";
import { observe } from "./observe";
import { emptyStep, experiment, isFixture, parseActionPlan, planDigest, readActions, schedule,
  type ActionPlan, type Observation, type Profile } from "./protocol";

const close = (resource: { close(): Promise<void> }) =>
  runScannerCleanupWithinDeadline([{ label: "Local action cleanup", run: () => resource.close() }]);

async function runProfile(browser: Browser, p: ActionPlan, planned: ReturnType<typeof schedule>[number],
  profile: Profile, signal: AbortSignal) {
  let proxy: PublicScanProxy | undefined, context: BrowserContext | undefined, current = 0;
  try {
    signal.throwIfAborted();
    proxy = await within(startPublicScanProxy(isFixture(p) ? {
      allowedLoopbackTarget: { hostname: "127.0.0.1", port: Number(new URL(p.origin).port) },
      uniqueTargetLimit: 1, resolveHost: async () => []
    } : {}), signal, close);
    context = await within(browser.newContext({
      ...buildArmContextOptionsV3({ device: "desktop", gpcEnabled: false, proxyServer: proxy.server }),
      serviceWorkers: "block", acceptDownloads: false
    }), signal, close);
    const limited = () => proxyCoverage(proxy!.getDiagnostics(), proxy!.blockedTargets).reason !== null;
    for (const [j, step] of planned.steps.entries()) {
      current = j;
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(22000)]);
      const observation = emptyStep(step, null);
      let page: Page | undefined;
      try {
        deadline.throwIfAborted();
        page = await within(context.newPage(), deadline, close);
        page.setDefaultTimeout(2500);
        await within(observe(page, p, planned.condition, observation, deadline), deadline);
      } catch {
        // Never let a late event mutate a saved observation.
        profile.visits[j] = emptyStep(step, deadline.aborted ? "stopped" : "browser");
        break;
      } finally {
        if (page) await close(page);
      }
      if (limited()) observation.gap ??= "proxy";
      profile.visits[j] = structuredClone(observation);
      if (observation.gap) break;
    }
  } catch {
    profile.visits[current] = emptyStep(planned.steps[current], signal.aborted ? "stopped" : "browser");
  } finally {
    if (context) await close(context);
    if (proxy) await close(proxy);
  }
}

export async function runActions(input: unknown, allow: { actions: boolean; choices: boolean; loopback: boolean },
  stop?: AbortSignal) {
  const p = parseActionPlan(input);
  check(allow.actions && (!p.consent || allow.choices) && isFixture(p) === allow.loopback);
  const timeout = AbortSignal.timeout(12 * 60000);
  const signal = stop ? AbortSignal.any([timeout, stop]) : timeout;
  signal.throwIfAborted();
  if (!isFixture(p)) await assertPublicHttpUrl(new URL(p.origin), { signal });
  signal.throwIfAborted();
  const storage = partitionedStorageProfileV3();
  const browser = await within(chromium.launch({
    headless: true, chromiumSandbox: true, env: browserProcessEnvironment(), ignoreDefaultArgs: storage.ignoreDefaultArgs,
    ...(stop ? { handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false } : {}),
    args: [...storage.args, "--disable-background-networking", "--disable-sync", "--metrics-recording-only",
      ...SCAN_CHROMIUM_LAUNCH_ARGS]
  }), signal, close);
  try {
    const started = new Date().toISOString();
    const profiles: Profile[] = [];
    let halted = false;
    for (const planned of schedule(p)) {
      const visits: Observation[] = planned.steps.map(s => emptyStep(s, "skipped"));
      const profile = { condition: planned.condition, round: planned.round, visits };
      profiles.push(profile);
      if (halted) continue;
      await runProfile(browser, p, planned, profile, signal);
      halted = visits.some(v => v.gap);
    }
    return readActions({ schema: experiment, planSha256: planDigest(p), fixture: isFixture(p),
      started, chromium: browser.version(), profiles }, p);
  } finally { await close(browser); }
}

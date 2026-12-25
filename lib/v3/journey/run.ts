/** Optional local-only command. No hosted runner or shared persistent profile. */
import { randomBytes } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { chromium, type BrowserContext, type Browser, type Page } from "playwright";
import { browserProcessEnvironment } from "../../browser-process-env";
import { startPublicScanProxy, type PublicScanProxy } from "../../public-scan-proxy";
import { proxyCoverage } from "../proxy-coverage";
import { runScannerCleanupWithinDeadline } from "../../scanner-resource-lifecycle";
import { assertPublicHttpUrl } from "../../url-safety";
import { partitionedStorageProfileV3 } from "../scanner/chromium-profile";
import { buildArmContextOptionsV3 } from "../scanner/run-arm";
import { waitForScanOperationV3 } from "../scanner/wait-for-operation";
import { browserState, choose, describePage } from "./browser-state";
import { choiceSaved, JOURNEY, partialJourneyFields, PAUSE_MS, readJourney, signalObserved, type Gap, type Observation, type Profile } from "./evidence";
import { changesChoice, design, parsePlan, pathFor, planSha256, savesSettings, sendsDnt, sendsGpc, steps,
  type JourneyPlan, type Step, type Variant } from "./plan";
import { ProfileAliases } from "./reduce";
import { check } from "./shape";
import { startTrace } from "./trace";

const close = (item: {close(): Promise<void>}) =>
  runScannerCleanupWithinDeadline([{ label: "Local journey cleanup", run: () => item.close() }]);

function blank(step: Step): Observation {
  return {
    ...step, status: null, region: null, needsConsent: null, bannerVisible: null, gpc: null, dnt: null,
    before: null, after: null, choice: null, save: null, confirmed: null, scroll: null, bottom: false,
    duration: 0, paymentLinks: null, taggedLinks: null, matchedLinks: null, paymentOpened: false, promises: [],
    requestsSeen: 0, requests: [], gaps: []
  };
}
function mark(o: Observation, reason: Gap) {
  if (!o.gaps.includes(reason)) o.gaps.push(reason);
}

function stoppedReason(signal: AbortSignal): Gap {
  return signal.aborted && signal.reason?.name === "TimeoutError" ? "deadline" : "closed";
}

async function scroll(page: Page, signal: AbortSignal) {
  for (const fraction of [0.3,0.55,0.8,1]) {
    signal.throwIfAborted();
    await page.evaluate(f => window.scrollTo(0, Math.ceil(f * document.documentElement.scrollHeight)), fraction);
    await wait(260,undefined,{signal});
  }
  await wait(PAUSE_MS,undefined,{signal});
  return page.evaluate(() => innerHeight + scrollY >= document.documentElement.scrollHeight - 3);
}

async function observe(page: Page, plan: JourneyPlan, o: Observation, v: Variant, aliases: ProfileAliases, signal: AbortSignal) {
  const url = new URL(pathFor(plan,o), plan.origin);
  const markers = v === "markers" ? {
    query: "sblq" + randomBytes(8).toString("hex"),
    fragment: "sblf" + randomBytes(8).toString("hex")
  } : null;
  if (markers) { url.searchParams.set("sbl_check",markers.query); url.hash = markers.fragment; }
  let stage: Gap = "navigation";
  const trace = await startTrace(page,o,url.hostname,aliases,plan.settings,markers,reason => mark(o,reason), {
    localJourney: true, partialFields: partialJourneyFields, incomplete: () => mark(o, "requests")
  });
  const snapshot = () => browserState(page,plan,aliases);
  page.on("popup", popup => { mark(o,"wrong-page"); void popup.close().catch(() => {}); });
  page.on("crash", () => mark(o,"closed"));
  page.on("download", d => { mark(o,"wrong-page"); void d.cancel().catch(() => {}); });
  try {
    signal.throwIfAborted();
    const nav = await page.goto(url.href,{waitUntil:"domcontentloaded",timeout: 20000});
    const status = nav?.status();
    o.status = status !== undefined && Number.isInteger(status) && status >= 100 && status <= 999 ? status : null;
    if (o.status !== 200) { mark(o,"navigation"); return; }
    await wait(PAUSE_MS,undefined,{signal});
    // Fail closed before interaction. A redirect to another origin or a
    // different settings document cannot silently inherit permission.
    if (page.url() !== url.href) { mark(o,"wrong-page"); return; }
    stage = "state";
    if (!await describePage(page,plan,o)) { if (!o.gaps.includes("state")) mark(o,"challenge"); return; }
    o.before = await snapshot();
    const settings = o.role === "settings" || o.role === "opt-out";
    const expectSaved = o.role !== "prior" && (savesSettings(v) || v === "telemetry-off");
    if (!settings && expectSaved && !choiceSaved(v,o.before)) mark(o,"persistence");
    if (settings && changesChoice(v)) {
      stage = "control";
      await choose(page,plan,v,o,trace.now,snapshot,signal);
      if (v !== "preview") {
        if (o.confirmed === null) { mark(o,"confirmation"); return; }
        await wait(PAUSE_MS + 30,undefined,{signal});
      } else await wait(2000,undefined,{signal});
    }
    if (page.url() !== url.href) { mark(o,"wrong-page"); return; }
    stage = "scroll";
    o.scroll = await trace.now();
    if (o.confirmed !== null && o.scroll - o.confirmed < PAUSE_MS) mark(o,"timing");
    o.bottom = await scroll(page,signal);
    if (!o.bottom) mark(o,"scroll");
    stage = "state";
    o.after = await snapshot();
    if (expectSaved && !choiceSaved(v,o.after)) mark(o,"persistence");
    if (o.role === "settings" && ["analytics-off","gpc-analytics-off","withdraw"].includes(v) &&
        o.before.preferenceSelected !== null && o.after.preference !== o.before.preferenceSelected) mark(o,"persistence");
    if (page.url() !== url.href) mark(o,"wrong-page");
  } catch {
    mark(o,signal.aborted ? stoppedReason(signal) : (o.save !== null && o.confirmed === null ? "confirmation" : stage));
  } finally {
    await trace.finish();
    if (!signalObserved(v,o)) mark(o,"signal");
    const doc = o.requests.find(r => r.kind === "document");
    if (!doc || doc.status !== o.status) mark(o,"navigation");
  }
}

/** Keep profiles independent. Opening the next page retains profile state
 * and destroys document listeners. Record gaps instead of retrying visits. */
export async function observeProfile(context: BrowserContext, plan: JourneyPlan, v: Variant, round: number,
  signal: AbortSignal, progress?: (o: Observation) => void): Promise<Profile> {
  const visits: Observation[] = [];
  const aliases = new ProfileAliases();
  try {
    if (v === "gpc" || v === "gpc-analytics-off" || v === "dnt") {
      await waitForScanOperationV3(context.addInitScript(mode => {
        if (mode === "dnt") Object.defineProperty(Navigator.prototype, "doNotTrack", {get: () => "1", configurable:true});
        else Object.defineProperty(Navigator.prototype, "globalPrivacyControl", {get: () => true, configurable:true});
      },v),signal);
    }
    for (const step of steps(v,plan.pages.length,round)) {
      const o = blank(step);
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(50000)]);
      let page: Page | undefined;
      try {
        deadline.throwIfAborted();
        page = await waitForScanOperationV3(context.newPage(),deadline,close);
        page.setDefaultTimeout(3500);
        await waitForScanOperationV3(observe(page,plan,o,v,aliases,deadline),deadline);
        visits.push(o);
      } catch {
        // A pending read can finish after cancellation. Give it no reference
        // to the observation committed to the case.
        const missed = blank(step);
        mark(missed,stoppedReason(deadline));
        visits.push(missed);
      } finally {
        if (page) await close(page);
      }
      progress?.(visits[visits.length-1]);
    }
  } finally { aliases.dispose(); }
  return {variant:v,round,visits};
}

function limited(proxy: PublicScanProxy) {
  return proxyCoverage(proxy.getDiagnostics(), proxy.blockedTargets).reason !== null;
}

async function runOne(browser: Browser, plan: JourneyPlan, v: Variant, round: number,
  signal: AbortSignal, progress?: (o: Observation) => void) {
  const proxy = await waitForScanOperationV3(startPublicScanProxy(),signal,close);
  try {
    const settings = buildArmContextOptionsV3({ device:"desktop", gpcEnabled:sendsGpc(v), proxyServer:proxy.server });
    const context = await waitForScanOperationV3(browser.newContext({
      ...settings, acceptDownloads:false, ...(sendsDnt(v) ? { extraHTTPHeaders: { DNT: "1" } } : {})
    }),signal,close);
    let profile: Profile;
    try {
      // Each step observes the signal independently. Racing the whole
      // profile against it would discard every already completed step.
      profile = await observeProfile(context,plan,v,round,signal,progress);
    } finally {
      await close(context);
    }
    if (limited(proxy)) for (const o of profile.visits) mark(o,"proxy");
    return profile;
  } finally { await close(proxy); }
}

export async function runJourney(input: JourneyPlan, allowChoices: boolean, progress?: (o: Observation) => void, stop?: AbortSignal) {
  const plan = parsePlan(input);
  check(allowChoices || !plan.variants.some(changesChoice));
  const timeout = AbortSignal.timeout(35 * 60_000);
  const deadline = stop ? AbortSignal.any([timeout, stop]) : timeout;
  deadline.throwIfAborted();
  await assertPublicHttpUrl(new URL(plan.origin),{signal:deadline});
  deadline.throwIfAborted();
  const storage = partitionedStorageProfileV3();
  const browser = await waitForScanOperationV3(chromium.launch({
    headless:true, chromiumSandbox:true, env:browserProcessEnvironment(), ignoreDefaultArgs:storage.ignoreDefaultArgs,
    ...(stop ? {handleSIGINT:false, handleSIGTERM:false, handleSIGHUP:false} : {}),
    args:[...storage.args, "--disable-background-networking", "--disable-sync", "--metrics-recording-only",
      "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"]
  }),deadline,close);
  const profiles: Profile[] = [];
  const startedAt = new Date().toISOString();
  try {
    for (const { variant, round, steps: planned } of design(plan.variants,plan.rounds,plan.pages.length)) {
      const signal = AbortSignal.any([deadline,AbortSignal.timeout(180_000)]);
      try {
        signal.throwIfAborted();
        profiles.push(await runOne(browser,plan,variant,round,signal,progress));
      } catch {
        profiles.push({variant,round,visits:planned.map(step => {
          const o = blank(step);
          mark(o,stoppedReason(signal));
          return o;
        })});
      }
    }
    return readJourney({
      schema:JOURNEY, site:new URL(plan.origin).hostname, variants:plan.variants, rounds:plan.rounds,
      pageCount:plan.pages.length, planSha256:planSha256(plan),
      chromium:browser.version(),startedAt,profiles
    },plan);
  } finally { await close(browser); }
}

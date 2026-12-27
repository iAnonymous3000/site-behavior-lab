import { launchWithinCapacity } from "../../chromium-capacity";
import { chromium, type BrowserContext } from "playwright";
import { chromiumSandboxEnabled } from "../../chromium-sandbox";
import { browserProcessEnvironment, SCAN_CHROMIUM_LAUNCH_ARGS } from "../../browser-process-env";
import { partyKey } from "../../domain-utils";
import { fingerprintObserverInitScript } from "../../fingerprint-observer";
import { proxyCoverage } from "../proxy-coverage";
import { MAX_PUBLIC_SCAN_PROXY_RESPONSE_BYTE_LIMIT, startPublicScanProxy, type PublicScanProxy } from "../../public-scan-proxy";
import { assertPublicHttpUrl } from "../../url-safety";
import { sendsDnt, sendsGpc, type Variant } from "../journey/plan";
import { ProfileAliases } from "../journey/reduce";
import { check } from "../journey/shape";
import { partitionedStorageProfileV3 } from "../scanner/chromium-profile";
import { buildArmContextOptionsV3 } from "../scanner/run-arm";
import { waitForScanOperationV3 } from "../scanner/wait-for-operation";
import { logInvestigationFailure } from "./failure";
import { checkExit } from "./check-exit";
import type { LocationProof } from "./location";
import { mark } from "./capture";
import type { Controls } from "./controls";
import { linkedKinds, chooseDocument, directoryNotice, type Link, type Purpose } from "./discovery";
import { makeCapture, type Capture } from "./receipt";
import { seal } from "./evidence";
import { FILE_BYTES, ISSUER_FRAME_BYTES, hasReview, LEGACY_VERSION, hasLocation, readIntent, RUN_MS, VISIT_LIMIT, type Intent } from "./protocol";
import { blankVisit, type Case, type Profile, type Progress, type Visit } from "./record";
import { repeats } from "./protocol";
import { schedule, usable, type Trial } from "./schedule";
import { close, runVisit } from "./visit";

type Update = (progress: Progress) => void;
type Result = (step: Progress, capture: Capture) => void;
type Driver = {
  chromium: string;
  endLocationCheck?: () => Promise<LocationProof>;
  fresh: (mode: Variant) => Promise<BrowserContext>;
  limits: () => () => "restricted" | "loss" | "exhausted" | null;
};

/** Separate browser orchestration from launch so tests can attach the same
 * observer to a controlled receiver without opening any public sockets. */
export async function conduct(input: Intent, driver: Driver, signal: AbortSignal, progress: Update, recordVisit?: Result) {
  const intent = readIntent(input);
  const detailed = intent.version !== LEGACY_VERSION;
  const reviewed = hasReview(intent.version);
  const extended = hasLocation(intent.version);
  const start = performance.now();
  const record: Case = {
    intent, origin: intent.origin, startedAt: new Date().toISOString(), chromium: driver.chromium,
    elapsed: 0, discovery: [], related: null, profiles: [], stop: "complete"
  };
  const controls = new Map<string, Controls>();
  const links = new Map<Purpose, Link[]>();
  let count = 0;
  let bytes = 0;

  function admit(visit: Visit, limit: "restricted" | "loss" | "exhausted" | null) {
    // Keep refusing restricted targets. A blocked subrequest limits
    // network negatives without discarding unrelated visits.
    if (limit === "restricted") visit.incompleteNetwork = true;
    else if (limit) mark(visit, "proxy");
    const next = new TextEncoder().encode(JSON.stringify(visit)).length;
    // Reserve room for the bounded capture envelope (origin and paths).
    if (next > ISSUER_FRAME_BYTES - 65536 || bytes + next > FILE_BYTES - 65536) {
      record.stop = "evidence-limit";
      const omitted = blankVisit(visit.document, { role: visit.observed.role, page: visit.observed.page }, detailed, reviewed, extended);
      mark(omitted, "limit");
      return omitted;
    }
    bytes += next;
    if (signal.aborted) record.stop = "time";
    else if (limit === "exhausted") record.stop = "traffic";
    else if (visit.observed.gaps.includes("challenge") || [401, 403, 429, 451].includes(visit.observed.status ?? 0)) record.stop = "challenge";
    else if (visit.observed.gaps.includes("closed") || visit.observed.gaps.includes("deadline")) {
      record.stop = visit.observed.gaps.includes("deadline") ? "time" : "browser";
    }
    return visit;
  }

  async function perform(trial: Trial, discovery = false, linkedFrom: number | null = null) {
    const { variant, round } = trial;
    const profile: Profile = { variant, round, visits: [] };
    const aliases = new ProfileAliases();
    const setup = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
    let context: BrowserContext | undefined;
    try {
      setup.throwIfAborted();
      context = await waitForScanOperationV3(driver.fresh(variant), setup, close);
      await waitForScanOperationV3(context.addInitScript(fingerprintObserverInitScript,
        partyKey(new URL(record.origin).hostname)), setup);
      if (variant === "gpc" || variant === "gpc-analytics-off" || variant === "dnt") {
        await waitForScanOperationV3(context.addInitScript(mode => {
          if (mode === "dnt") Object.defineProperty(Navigator.prototype, "doNotTrack", { get: () => "1", configurable: true });
          else Object.defineProperty(Navigator.prototype, "globalPrivacyControl", { get: () => true, configurable: true });
        }, variant), setup);
      }
      for (const step of trial.visits) {
        signal.throwIfAborted();
        check(++count <= VISIT_LIMIT);
        const update: Progress = {
          phase: discovery ? "discovery" : "experiment", document: step.document,
          role: step.role, variant, round, number: count
        };
        progress(update);
        const limits = driver.limits();
        const result = await runVisit(context, {
          origin: record.origin, step, variant, discovery, aliases, signal, controls: controls.get(step.path) ?? null,
          version: intent.version, studyDay: record.startedAt.slice(0, 10), detailed, reviewed, extended, occupied: record.discovery.map(d => d.path)
        });
        const visit = admit(result.visit, limits());
        if (discovery) {
          if (visit.detail?.review) visit.detail.review.linkedFrom = linkedFrom;
          record.origin = result.origin;
          record.discovery.push({ path: result.path, visit });
          if (usable(visit)) {
            links.set(step.document, result.links);
            if (result.controls) controls.set(result.path, result.controls);
          }
        } else {
          const decision = profile.visits.find(item => item.observed.confirmed !== null);
          if (decision && visit.readback !== decision.readback) mark(visit, "persistence");
          profile.visits.push(visit);
          if (profile.visits.length === 1) record.profiles.push(profile);
        }
        record.elapsed = Math.round(performance.now() - start);
        recordVisit?.(update, makeCapture(record, update));
        if (record.stop !== "complete") break;
      }
    } finally {
      aliases.dispose();
      if (context) await close(context);
    }
  }

  const discover = (document: Purpose, path: string, parent?: number) => perform({
    variant: "default", round: 1, visits: [{ document, path, role: "page", page: 1 }]
  }, true, parent);
  try {
    await discover("entry", "/");
    if (!usable(record.discovery[0].visit) && record.stop === "complete") record.stop = "entry-unavailable";
    const visited = new Set([record.discovery[0].path]);
    for (const role of ["notice", "web-notice", "settings", "opt-out"] as const) {
      if (record.stop !== "complete") break;
      const candidates = [...links.values()].flat();
      // A plain "cookie policy" link from an identified notice names a
      // document, not a control. Preserve its parent and keep it read-only.
      const linkedCookie = reviewed && role === "settings" && record.origin.startsWith("https://") &&
        record.discovery.some(({ visit }) => visit.notice?.identified && usable(visit) &&
          visit.detail?.review?.links.includes("cookie-notice"));
      const directory = role === "web-notice" && record.discovery.some(({ visit }) =>
        visit.document === "notice" && usable(visit) && visit.notice?.identified === false);
      const target = chooseDocument(record.origin, candidates, role, visited, linkedCookie ? 5 : 1) ??
        (directory ? directoryNotice(record.origin, links.get("notice") ?? [], visited) : null);
      if (!target) continue;
      visited.add(target.path);
      await discover(role, target.path);
      visited.add(record.discovery.at(-1)!.path);
    }
    // Only a verified same-origin notice can introduce a supplement.
    // New documents are read-only and never supply a choice to click.
    if (reviewed && record.origin.startsWith("https://")) {
      for (const role of linkedKinds) {
        if (record.stop !== "complete" || (repeats(intent) && record.discovery.length === 6)) break;
        const sources = record.discovery.map((item, i) => ({ visit: item.visit, parent: i + 1 }))
          .filter(({ visit }) => visit.notice?.identified && usable(visit) && visit.detail?.review?.links.includes(role));
        for (const { visit, parent } of sources) {
          const next = chooseDocument(record.origin, links.get(visit.document) ?? [], role, visited);
          if (!next) continue;
          await discover(role, next.path, parent);
          visited.add(next.path);
          visited.add(record.discovery.at(-1)!.path);
          break;
        }
      }
    }
    const related = chooseDocument(record.origin, links.get("entry") ?? [], "related", visited);
    record.related = related?.path ?? null;
    const plan = schedule(record);
    for (const trial of plan) {
      if (record.stop !== "complete") break;
      await perform(trial);
    }
    if (record.stop === "complete" && extended) {
      for (const trial of schedule(record).slice(plan.length)) {
        if (record.stop !== "complete") break;
        await perform(trial);
      }
    }
  } catch (error) {
    if (!record.discovery.length) throw error;
    logInvestigationFailure("visit", error, signal);
    record.stop = signal.aborted ? "time" : "browser";
  }
  if (hasLocation(intent.version)) record.location = await driver.endLocationCheck?.() ??
    { placement: null, before: null, after: null };
  record.elapsed = Math.round(performance.now() - start);
  return seal(record);
}

/** Snapshot after context setup, before each visit. The traffic budgets
 * span the proxy's lifetime. Incidents only taint their own interval. */
export function visitLimits(proxy: Pick<PublicScanProxy, "getDiagnostics">) {
  const before = proxyCoverage(proxy.getDiagnostics());
  return (): "restricted" | "loss" | "exhausted" | null => {
    const now = proxyCoverage(proxy.getDiagnostics());
    if (now.exhausted) return "exhausted";
    if (now.failures > before.failures) return "loss";
    return now.restricted > before.restricted ? "restricted" : null;
  };
}

export async function investigate(input: Intent, parent: AbortSignal, progress: Update, recordVisit: Result) {
  const intent = readIntent(input);
  const signal = AbortSignal.any([parent, AbortSignal.timeout(RUN_MS)]);
  signal.throwIfAborted();
  const endLocationCheck = await checkExit(intent, signal, process.env, parent);
  await assertPublicHttpUrl(new URL(intent.origin), { signal });
  const storage = partitionedStorageProfileV3();
  const browser = await waitForScanOperationV3(launchWithinCapacity(() => chromium.launch({
    // Next stops accepting connections on SIGTERM and drains active requests.
    // Keep this request's browser until cancellation, deadline or normal cleanup.
    handleSIGTERM: false,
    headless: true, chromiumSandbox: chromiumSandboxEnabled(), env: browserProcessEnvironment(), timeout: 15_000,
    ignoreDefaultArgs: storage.ignoreDefaultArgs,
    args: [...storage.args, "--disable-background-networking", "--disable-sync", "--metrics-recording-only",
      ...SCAN_CHROMIUM_LAUNCH_ARGS]
  })), signal, close);
  let proxy: PublicScanProxy | undefined;
  let rotated = false;
  // At most two bounded traffic windows across all profiles. Rotate only at
  // a profile boundary, never to retry a failed or budget-limited measurement.
  async function fresh(variant: Variant) {
    signal.throwIfAborted();
    if (proxy && !rotated) {
      const d = proxy.getDiagnostics();
      if (d.responseByteBudget.remainingBytes < 32 * 1024 * 1024 || d.uploadByteBudget.remainingBytes < 2 * 1024 * 1024 ||
          d.trafficBudget.transactionsSeen > 1500 || d.trafficBudget.uniqueTargetsSeen >= 384) {
        rotated = true;
        await close(proxy);
        proxy = undefined;
      }
    }
    if (!proxy) proxy = await waitForScanOperationV3(startPublicScanProxy({
      responseByteLimitBytes: MAX_PUBLIC_SCAN_PROXY_RESPONSE_BYTE_LIMIT, uniqueTargetLimit: 512, uploadByteLimitBytes: 8 * 1024 * 1024
    }), signal, close);
    signal.throwIfAborted();
    return browser.newContext({
      ...buildArmContextOptionsV3({ device: "desktop", gpcEnabled: sendsGpc(variant), proxyServer: proxy.server }),
      acceptDownloads: false, ...(sendsDnt(variant) ? { extraHTTPHeaders: { DNT: "1" } } : {})
    });
  }
  try {
    return await conduct(intent, { chromium: browser.version(), fresh, endLocationCheck, limits: () => visitLimits(proxy!) }, signal, progress, recordVisit);
  } finally {
    await Promise.all([close(browser), proxy ? close(proxy) : undefined]);
  }
}

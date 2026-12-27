import { randomBytes } from "node:crypto";
import { watchFrameLoss } from "../../frame-reads";
import { classifyPageSubject } from "../../bot-wall-classifier";
import { setTimeout as wait } from "node:timers/promises";
import type { BrowserContext, Page, Route } from "playwright";
import { runScannerCleanupWithinDeadline } from "../../scanner-resource-lifecycle";
import { IDENTIFIER_CATEGORIES_V3 } from "../schema";
import { PAUSE_MS, signalObserved, type Gap } from "../journey/evidence";
import { changesChoice, savesSettings, type Variant } from "../journey/plan";
import { type ProfileAliases } from "../journey/reduce";
import { startTrace } from "../journey/trace";
import { waitForScanOperationV3 } from "../scanner/wait-for-operation";
import { decline, fieldMap, inspectControls, type Controls } from "./controls";
import { carriedRefusal, readbackMatches } from "./consent";
import { observeAnalyticsWriter, firstWriter } from "./cookie-writer";
import { watchContexts } from "./contexts";
import { captureFlows } from "./flows";
import { captureInitiators } from "./initiators";
import { mark, network, readFingerprint, readPage, snapshot, storage } from "./capture";
import { allowedLanding, localeLanding, publicPath, type Link } from "./discovery";
import { checkedVisit } from "./evidence";
import { embeddedRefusal, blankVisit, format, partialBeaconFields, type Visit } from "./record";
import { hasPartialFields, hasNetworkAccounting, hasContextRequests, hasNoticeScope, hasPassageTests, hasParameterReview, type Intent } from "./protocol";
import type { VisitStep } from "./schedule";

export const close = (resource: { close(): Promise<void> }) =>
  runScannerCleanupWithinDeadline([{ label: "Investigation cleanup", run: () => resource.close() }]);

type Input = {
  version?: Intent["version"]; studyDay?: string;
  origin: string; step: VisitStep; controls: Controls | null; variant: Variant; discovery: boolean;
  aliases: ProfileAliases; signal: AbortSignal; detailed?: boolean; reviewed?: boolean; extended?: boolean; occupied?: string[]
};
type Result = { visit: Visit; links: Link[]; controls: Controls | null; origin: string; path: string };

async function scroll(page: Page, signal: AbortSignal, afterAction: boolean, current: boolean) {
  let lastHeight = 0, start = 0, moved = false;
  for (const fraction of [0.3, 0.55, 0.8, 1]) {
    signal.throwIfAborted();
    const { height, y } = await page.evaluate(f => {
      const height = document.documentElement.scrollHeight, y = window.scrollY;
      window.scrollTo(0, Math.ceil(f * height));
      return { height, y };
    }, fraction);
    if (!Number.isFinite(height) || !Number.isFinite(y) || height <= 0) throw new Error("Invalid scroll measurement");
    if (!lastHeight) start = y;
    moved ||= y !== start;
    lastHeight = height;
    await wait(260, undefined, { signal });
  }
  await wait(afterAction ? PAUSE_MS : 2200, undefined, { signal });
  // Lazy content can keep growing. Check the height we actually aimed at.
  const final = await page.evaluate(height => ({
    y: window.scrollY, bottom: innerHeight + window.scrollY >= (height || document.documentElement.scrollHeight) - 3
  }), current ? lastHeight : 0);
  if (!Number.isFinite(final.y)) throw new Error("Invalid scroll measurement");
  return { bottom: final.bottom === true, moved: moved || final.y !== start };
}

export function observedAddress(address: string, markers: boolean) {
  return markers ? address : address.split("#", 1)[0];
}

async function challengeResponse(page: Page, status: number) {
  try {
    const signals = await page.evaluate(() => ({
      pageTitle: document.title.slice(0, 512),
      pageText: document.body?.innerText.slice(0, 8000) ?? ""
    }));
    return classifyPageSubject({ ...signals, status, navigationSettled: true, totalRequests: 0 }) !== "normal";
  } catch { return true; }
}

async function measure(page: Page, input: Input, result: Result) {
  const { origin, step, variant, aliases, discovery, signal } = input;
  const { visit } = result;
  const o = visit.observed;
  const landing = discovery && step.document === "entry";
  const url = new URL(step.path, origin);
  const localized = (address: URL) => discovery && !landing && input.detailed &&
    address.origin === origin && address.href === origin + address.pathname && address.protocol === "https:" &&
    !input.occupied?.includes(address.pathname) && localeLanding(step.path, address.pathname);
  const markers = variant === "markers" ? {
    query: "sblq" + randomBytes(12).toString("hex"), fragment: "sblf" + randomBytes(12).toString("hex")
  } : null;
  if (markers) { url.searchParams.set("sbl_check", markers.query); url.hash = markers.fragment; }
  const action = (step.role === "settings" || step.role === "opt-out") && changesChoice(variant);
  const telemetry = variant === "telemetry-off";
  const requireSaved = (savesSettings(variant) || telemetry) && step.role !== "prior";
  const accounting = hasNoticeScope(input.version) && visit.detail?.review ?
    Object.assign(visit.detail.review, { additionalLinks: [], emptyPosts: [] as number[], contextExcess: 0 }) : undefined;
  const trace = await startTrace(page, o, url.hostname, aliases, input.controls ? fieldMap(input.controls) : null,
    markers, g => mark(visit, g), {
    accounting, recoverRequests: hasContextRequests(input.version),
    incomplete: hasNetworkAccounting(input.version) ? () => { visit.incompleteNetwork = true; } : undefined,
    refusal: pairs => carriedRefusal(pairs, !!input.extended),
    partialFields: hasPartialFields(input.version) ? row => partialBeaconFields(visit, row) : undefined,
    initiators: visit.detail && captureInitiators(visit.detail),
    flows: visit.detail?.review && captureFlows(visit.detail.review, discovery || markers ? undefined : url.href,
      hasNetworkAccounting(input.version), hasParameterReview(input.version)),
    beacon(position, name, fields, complete) {
      let kind: ReturnType<typeof format> = "unclassified";
      try { kind = format(name); } catch { mark(visit, "decoding"); }
      const categories = IDENTIFIER_CATEGORIES_V3.filter(c => fields.includes(c));
      visit.beacons.push({ position, format: kind, categories, complete });
    }
  });
  const finishNetwork = network(page, visit, markers);
  const readContexts = input.extended ? watchContexts(page) : null;
  const lostDocuments = watchFrameLoss(page, true);
  let stage: Gap = "navigation";
  let navigating = true;
  let documentRequests = 0;
  const restrict = async (route: Route) => {
    const request = route.request();
    let allow = false;
    try {
      if (!request.isNavigationRequest()) allow = true;
      else if (request.frame().page() === page) {
        if (request.frame() !== page.mainFrame()) {
          // A refusal cannot authorize an embedded document to submit
          // a form or navigate to a new page under the visitor's profile.
          allow = o.choice === null || !embeddedRefusal(visit.control);
        }
        else {
          const address = new URL(request.url());
          allow = navigating && ++documentRequests <= 6 && request.method() === "GET" &&
            (address.href === url.href.split("#", 1)[0] || localized(address) ||
              (landing && allowedLanding(origin, address.origin) && publicPath(address.pathname) &&
                address.href === address.origin + address.pathname));
        }
      }
    } catch { /* Unresolved navigation owner or URL. */ }
    if (!allow) mark(visit, "wrong-page");
    await (allow ? route.continue() : route.abort("blockedbyclient")).catch(() => mark(visit, "requests"));
  };
  page.on("popup", p => { mark(visit, "wrong-page"); void close(p); });
  page.on("crash", () => mark(visit, "closed"));
  page.on("download", d => { mark(visit, "wrong-page"); void d.cancel().catch(() => { }); });
  try {
    signal.throwIfAborted();
    await page.context().route("**/*", restrict);
    const nav = await page.goto(url.href, { waitUntil: "domcontentloaded", timeout: 18_000 });
    navigating = false;
    const status = nav?.status() ?? null;
    const modern = hasNetworkAccounting(input.version);
    o.status = status !== null && Number.isInteger(status) && status >= 100 && status <= (modern ? 999 : 599) ? status : null;
    if (o.status !== 200) {
      mark(visit, "navigation");
      if (status !== null && (status < 100 || status > 599)) mark(visit, "challenge");
      if (nav && status === 503) {
        // Respect explicit backoff and challenge responses throughout a study.
        if (nav.headers()["retry-after"] !== undefined || await challengeResponse(page, status)) mark(visit, "challenge");
      }
      return;
    }
    // A redirect can return to the expected address. Require a direct
    // response before any experimental action, even on a round trip.
    if (!discovery && (nav!.request().redirectedFrom() || nav!.url() !== url.href.split("#", 1)[0])) {
      mark(visit, "wrong-page");
      return;
    }
    await wait(PAUSE_MS + 20, undefined, { signal });
    const current = page.url();
    const observed = (address: string) => observedAddress(address, !!markers || !modern);
    const address = observed(current);
    const final = new URL(address);
    if (landing && allowedLanding(origin, final.origin) && address === final.origin + final.pathname && publicPath(final.pathname)) {
      result.origin = final.origin;
      result.path = final.pathname;
    } else if (address !== url.href && localized(final) && visit.detail) {
      // Some engines route only the first leg. Check the complete HTTP
      // redirect chain as well. Never make a choice on this document.
      let hop = nav!.request();
      let hops = 0;
      while (hop.redirectedFrom()) {
        if (++hops > 3 || hop.method() !== "GET" || !localized(new URL(hop.url()))) {
          mark(visit, "wrong-page"); return;
        }
        hop = hop.redirectedFrom()!;
      }
      if (!hops || hop.url() !== url.href || nav!.url() !== address) { mark(visit, "wrong-page"); return; }
      result.path = final.pathname;
      visit.detail.routedFrom = step.path;
      mark(visit, "redirect");
    } else if (address !== url.href || (!landing && nav!.request().redirectedFrom())) {
      mark(visit, "wrong-page"); return;
    }
    if (visit.observed.gaps.includes("wrong-page")) return;
    stage = "state";
    const links = await readPage(page, visit, discovery, hasContextRequests(input.version),
      hasNoticeScope(input.version), hasPassageTests(input.version),
      hasParameterReview(input.version) ? input.studyDay : undefined);
    if (!links) return;
    if (discovery) result.links = links;
    const controls = await inspectControls(page, current, "inspect", null, !!input.extended, hasContextRequests(input.version));
    result.controls = controls;
    visit.control = controls.kind;
    visit.preferenceControl = controls.preference !== null;
    const read = () => snapshot(page, controls, aliases, telemetry, !!input.extended);
    const before = await read();
    o.before = before.state;
    visit.beforeChoice = before.source;
    visit.before = await storage(page);
    if (requireSaved && !action && !readbackMatches(variant, o.before, before.source)) mark(visit, "persistence");
    if (action) {
      stage = "control";
      const expected = input.controls;
      if (!expected || expected.boundary !== controls.boundary || expected.analytics !== controls.analytics || expected.preference !== controls.preference ||
        !current.startsWith("https://") || page.url() !== current || visit.observed.gaps.includes("wrong-page")) {
        mark(visit, "control"); return;
      }
      await decline(page, current, visit, expected.kind, controls, variant, trace.now, read, signal, hasContextRequests(input.version));
      if (variant !== "preview" && o.confirmed === null) mark(visit, "confirmation");
      await wait(variant === "preview" ? 2000 : PAUSE_MS + 30, undefined, { signal });
    }
    if (observed(page.url()) !== address) { mark(visit, "wrong-page"); return; }
    stage = "scroll";
    o.scroll = await trace.now();
    if (o.confirmed !== null && o.scroll - o.confirmed < PAUSE_MS) mark(visit, "timing");
    const movement = await scroll(page, signal, step.role !== "page" && step.role !== "prior", modern);
    o.bottom = movement.bottom;
    if (modern && visit.detail?.review) visit.detail.scrollMoved = movement.moved;
    if (!o.bottom) mark(visit, "scroll");
    stage = "state";
    const after = await read();
    o.after = after.state;
    if (visit.detail) {
      visit.detail.choiceSecure = after.choiceSecure;
      visit.detail.optOutSecure = after.optOutSecure;
    }
    visit.afterChoice = after.source;
    visit.after = await storage(page);
    if (requireSaved) {
      if (!action) visit.readback = before.source;
      if (!readbackMatches(variant, after.state, after.source) || !visit.readback || visit.readback !== after.source) mark(visit, "persistence");
    }
    if (observed(page.url()) !== address) mark(visit, "wrong-page");
    if (visit.detail?.review) visit.detail.review.writer = await firstWriter(page).catch(() => null);
    visit.fingerprint = await readFingerprint(page, visit.detail).catch(() => null);
    if (visit.fingerprint && lostDocuments()) visit.fingerprint.limited = true;
  } catch {
    mark(visit, signal.aborted ? "deadline" : stage);
  } finally {
    navigating = false;
    if (readContexts && visit.detail?.review) visit.detail.review.contexts = await readContexts().catch(() => null);
    finishNetwork();
    await trace.finish().catch(() => mark(visit, "requests"));
    await page.context().unroute("**/*", restrict);
    if (!signalObserved(variant, o)) mark(visit, "signal");
    if (o.requests.find(r => r.kind === "document")?.status !== o.status) mark(visit, "navigation");
    if (o.choice !== null && o.choice < PAUSE_MS - 100 || o.scroll !== null &&
      (o.scroll < PAUSE_MS - 100 || o.duration - o.scroll < 2000)) mark(visit, "timing");
  }
}

export async function runVisit(context: BrowserContext, options: Input): Promise<Result> {
  const { step, variant } = options;
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(48_000)]);
  const empty = (): Result => ({
    visit: blankVisit(step.document, { role: step.role, page: step.page }, options.detailed, options.reviewed, options.extended),
    origin: options.origin, path: step.path, controls: null, links: []
  });
  let page: Page | undefined;
  try {
    signal.throwIfAborted();
    page = await waitForScanOperationV3(context.newPage(), signal, close);
    page.setDefaultTimeout(3500);
    if (options.reviewed) await waitForScanOperationV3(page.addInitScript(observeAnalyticsWriter), signal);
    const result = empty();
    await waitForScanOperationV3(measure(page, { ...options, signal }, result), signal);
    // Never hand a live observation to a consumer. A late event or a
    // non-cooperative page must not mutate earlier evidence in this case.
    const visit = checkedVisit(result.visit, new URL(result.origin).hostname, variant, step, options.version);
    return { ...result, visit };
  } catch {
    const result = empty();
    mark(result.visit, signal.aborted ? "deadline" : "closed");
    return result;
  } finally {
    if (page) await close(page);
  }
}

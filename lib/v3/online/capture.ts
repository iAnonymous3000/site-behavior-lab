import type { Page, Request, Response } from "playwright";
import { isThirdParty, partyKey, partyRegistrableDomain } from "../../domain-utils";
import { collectFingerprintObservationsWithCoverage } from "../../fingerprint-observer";
import { classifyPageSubject } from "../../bot-wall-classifier";
import { isPolicyDestinationV3 } from "../probes/policy-probe";
import { browserState } from "../journey/browser-state";
import { MAX_REQUESTS, reducedHost, type Gap } from "../journey/evidence";
import type { Markers, ProfileAliases } from "../journey/reduce";
import { bool, check, list, number, object, optional, text } from "../journey/shape";
import { inspectNotice } from "./notice";
import { preferenceState } from "./consent";
import { fieldMap, type Controls } from "./controls";
import { RECIPIENT_LIMIT, type Visit, type Recipient, type Storage } from "./record";

export function mark(visit: Visit, gap: Gap) {
  if (!visit.observed.gaps.includes(gap)) visit.observed.gaps.push(gap);
}

const string = (max: number) => (x: unknown) => { check(typeof x === "string" && x.length <= max); return x; };
const readSurface = object({
  title: string(512), headings: list(string(240), 8), text: string(120000), truncated: bool, country: optional(text(/^[A-Z]{2}$/)),
  needsConsent: optional(bool), gpc: optional(bool), dnt: optional(bool), banner: bool, clipped: bool,
  links: list(object({ href: string(512), label: string(120) }), 1000)
});

export async function readPage(page: Page, visit: Visit, discover: boolean) {
  const surface = readSurface(await page.evaluate(() => {
    const root = document.documentElement;
    const body = document.body?.innerText ?? "";
    const country = root.getAttribute("data-country-code");
    const need = root.getAttribute("data-needs-consent")?.toLowerCase();
    const links: { href: string; label: string }[] = [];
    const end = Math.min(1000, document.links.length);
    let clipped = end < document.links.length;
    for (let i = 0; i < end; i++) {
      const a = document.links[i];
      if (a.href.length > 512) { clipped = true; continue; }
      links.push({ href: a.href, label: (a.textContent || a.getAttribute("aria-label") || "").trim().slice(0, 120) });
    }
    const banner = document.querySelectorAll('[role="dialog"],[id*="cookie" i],[class*="consent" i],[class*="cookie-banner" i]');
    let visible = false;
    for (let i = 0; i < Math.min(banner.length, 60); i++) {
      const el = banner[i];
      if (el instanceof HTMLElement && el.getClientRects().length && getComputedStyle(el).visibility === "visible" &&
        /cookie|consent|privacy choices/i.test(el.innerText) &&
        (el.getAttribute("role") === "dialog" || el.matches('[id*="banner" i],[class*="banner" i]') ||
          getComputedStyle(el).position === "fixed")) visible = true;
    }
    let gpc: boolean | null = null;
    let dnt: boolean | null = null;
    try {
      const property = (navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl;
      if (typeof property === "boolean") gpc = property;
      else if (!("globalPrivacyControl" in navigator)) gpc = false;
      const value = navigator.doNotTrack;
      if (value === "1" || value === "0" || value == null) dnt = value === "1";
    } catch { /* A rejected signal read is unavailable. */ }
    return {
      title: document.title.slice(0, 512), text: body.slice(0, 120000), truncated: body.length > 120000,
      headings: Array.from(document.querySelectorAll("h1,h2")).slice(0, 8).map(h => (h.textContent ?? "").slice(0, 240)),
      country: country && /^[A-Z]{2}$/.test(country) ? country : null, gpc, dnt, banner: visible,
      needsConsent: need === "true" ? true : need === "false" ? false : null, links, clipped
    };
  }));
  const o = visit.observed;
  Object.assign(o, {
    gpc: surface.gpc, dnt: surface.dnt, region: surface.country,
    needsConsent: surface.needsConsent, bannerVisible: surface.banner
  });
  if (!surface.text.trim() || /^(just a moment|access denied|checking your browser|attention required|verify you are human|captcha)/i.test(surface.title) ||
    classifyPageSubject({
      pageTitle: surface.title, pageText: surface.text, navigationSettled: true,
      status: o.status, totalRequests: o.requestsSeen
    }) !== "normal") {
    mark(visit, "challenge");
    return null;
  }
  const host = new URL(page.url()).hostname;
  if (discover) {
    const identified = (visit.document === "notice" || visit.document === "web-notice") &&
      isPolicyDestinationV3(page.url(), { url: page.url(), title: surface.title, headings: surface.headings, text: surface.text }, partyKey(host), partyKey);
    visit.notice = inspectNotice(surface.text, surface.truncated, identified);
  }
  visit.incompleteLinks = surface.clipped;
  visit.attributionLinks = 0;
  visit.externalAttributionLinks = 0;
  for (const { href } of surface.links) {
    try {
      const url = new URL(href);
      if (!/^https?:$/.test(url.protocol)) continue;
      if ([...url.searchParams.keys()].some(k =>
        /^(?:_gl|_ga|[a-z]clid|fbclid|msclkid|gclid|utm_\w+|device[_-]?id|flow[_-]?id|client[_-]?id|campaign[_-]?id)$/i.test(k))) {
        visit.attributionLinks++;
        if (isThirdParty(host, url.hostname)) visit.externalAttributionLinks++;
      }
    } catch { /* Not a document link. */ }
  }
  return surface.links;
}

export async function snapshot(page: Page, controls: Controls, aliases: ProfileAliases, telemetry: boolean) {
  const state = await browserState(page, { settings: fieldMap(controls), optOut: null }, aliases);
  const jar = await page.context().cookies([page.url()]);
  const decoded = preferenceState(jar);
  const optOut = preferenceState(jar, true);
  state.analytics = decoded.analytics;
  state.preference = decoded.preference;
  state.optOut = optOut.optOut;
  return { state, source: telemetry ? optOut.source : decoded.source };
}

const area = optional(number(0, 100000));
export async function storage(page: Page): Promise<Storage> {
  const jar = await page.context().cookies();
  const host = new URL(page.url()).hostname;
  const sizes = object({ local: area, session: area })(await page.evaluate(() => {
    let local = null, session = null;
    try { local = localStorage.length; } catch { /* Inaccessible. */ }
    try { session = sessionStorage.length; } catch { /* Inaccessible. */ }
    return { local, session };
  }));
  return {
    cookies: jar.length, persistent: jar.filter(x => x.expires > Date.now() / 1000).length,
    thirdParty: jar.filter(x => isThirdParty(host, x.domain.replace(/^\./, ""))).length,
    insecure: jar.filter(x => !x.secure).length, ...sizes
  };
}

export async function readFingerprint(page: Page): Promise<Visit["fingerprint"]> {
  const all = page.frames();
  const result = await collectFingerprintObservationsWithCoverage(all.slice(0, 32));
  return {
    frames: all.length, readable: result.readableFrames,
    limited: result.summaryWithheldFrames !== 0 || result.readableFrames !== all.length,
    signals: result.observations.detections.map(d => d.kind).filter(k => k !== "keystroke-exfiltration")
  };
}

/** Breadth alongside the CDP event timeline. Use Playwright request identity,
 * never a URL join. Counts here may include cached responses. A marker echo
 * is searched only in a subresource URL/body, never in the navigation. */
export function network(page: Page, v: Visit, markers: Markers | null) {
  const context = page.context();
  const start = performance.now();
  const bySite = new Map<string, Recipient>();
  const pending = new Map<Request, { recipient: Recipient; after: boolean; query: boolean; fragment: boolean }>();
  let seen = 0;
  let inspected = 0;
  function request(r: Request) {
    if (!/^https?:/.test(r.url()) || r.method() === "OPTIONS") return;
    if (++seen > MAX_REQUESTS) { v.incompleteNetwork = true; return; }
    try {
      const host = new URL(r.url()).hostname;
      if (!partyRegistrableDomain(host)) { v.incompleteNetwork = true; return; }
      const site = reducedHost(partyKey(host));
      let recipient = bySite.get(site);
      if (!recipient) {
        if (bySite.size >= RECIPIENT_LIMIT) { v.incompleteNetwork = true; return; }
        recipient = {
          site, attempts: 0, responses: 0, posts: 0, scripts: 0, firstResponse: null,
          afterDecision: 0, queryEchoes: 0, fragmentEchoes: 0
        };
        bySite.set(site, recipient);
      }
      recipient.attempts++;
      const item = { recipient, after: v.observed.confirmed !== null, query: false, fragment: false };
      if (markers && !r.isNavigationRequest()) {
        const body = r.postDataBuffer();
        inspected += r.url().length + (body?.length ?? 0);
        if (inspected <= 4 * 1024 * 1024 && (body?.length ?? 0) <= 64000 && r.url().length <= 32768) {
          const value = r.url().split("#", 1)[0] + "\n" + (body?.toString("utf8") ?? "");
          item.query = value.includes(markers.query);
          item.fragment = value.includes(markers.fragment);
        } else v.incompleteNetwork = true;
      }
      pending.set(r, item);
    } catch { v.incompleteNetwork = true; }
  }
  function response(reply: Response) {
    const r = reply.request();
    const item = pending.get(r);
    if (!item) return;
    pending.delete(r);
    if (reply.fromServiceWorker() || reply.status() < 200 || reply.status() >= 300) return;
    const { recipient } = item;
    recipient.responses++;
    recipient.firstResponse ??= Math.floor(performance.now() - start);
    if (r.resourceType() === "script") recipient.scripts++;
    if (r.method() === "POST") recipient.posts++;
    if (item.after) recipient.afterDecision++;
    if (item.query) recipient.queryEchoes++;
    if (item.fragment) recipient.fragmentEchoes++;
  }
  context.on("request", request);
  context.on("response", response);
  return () => {
    context.off("request", request);
    context.off("response", response);
    if (pending.size) v.incompleteNetwork = true;
    v.recipients = [...bySite.values()];
  };
}

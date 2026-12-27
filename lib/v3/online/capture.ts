import { readFrameBatch } from "../../frame-reads";
import type { Page, Request, Response } from "playwright";
import { isThirdParty, partyKey, partyRegistrableDomain } from "../../domain-utils";
import { collectFingerprintObservationsWithCoverage } from "../../fingerprint-observer";
import { classifyPageSubject, isChallengeTitle } from "../../bot-wall-classifier";
import { isPolicyDestinationV3 } from "../probes/policy-probe";
import { topPageCookiesV3 } from "../cookie-scope";
import { browserState } from "../journey/browser-state";
import { MAX_REQUESTS, reducedHost, type Gap } from "../journey/evidence";
import type { Markers, ProfileAliases } from "../journey/reduce";
import { bool, check, list, number, object, optional, text } from "../journey/shape";
import { chooseDocument, linkedKinds, supportingTitle } from "./discovery";
import { inspectNotice } from "./notice";
import { readPreference } from "./consent";
import { fieldMap, type Controls } from "./controls";
import { RECIPIENT_LIMIT, type Detail, type Visit, type Recipient, type Storage } from "./record";

export function mark(visit: Visit, gap: Gap) {
  if (!visit.observed.gaps.includes(gap)) visit.observed.gaps.push(gap);
}

const string = (max: number) => (x: unknown) => { check(typeof x === "string" && x.length <= max); return x; };
const readSurface = object({
  title: string(512), headings: list(string(240), 8), text: string(120000), truncated: bool, country: optional(text(/^[A-Z]{2}$/)),
  blocks: list(string(120000), 64), complete: bool,
  needsConsent: optional(bool), gpc: optional(bool), dnt: optional(bool), banner: bool, clipped: bool,
  links: list(object({ href: string(512), label: string(120) }), 1000)
});

export async function readPage(page: Page, visit: Visit, discover: boolean, scope = false, current = false, passageTests = false, reviewDay?: string) {
  const surface = readSurface(await page.evaluate(({ includeDisclosures, expanded }) => {
    const root = document.documentElement;
    const body = document.body?.innerText ?? "";
    const blocks: string[] = [];
    let remaining = 120000 - body.length;
    let truncated = remaining < 0;
    // Read text behind a visible disclosure without activating or modifying
    // the page. Bound both traversal and total text. Do not read input values,
    // scripts, raw HTML, unrelated hidden menus or arbitrary hidden nodes.
    if (includeDisclosures && !truncated) {
      const controls = document.querySelectorAll('details:not([open]) > summary, button[aria-expanded=false][aria-controls]');
      const seen = new Set<Element>();
      let nodes = 0;
      if (controls.length > 64) truncated = true;
      for (const control of controls) {
        if (truncated) break;
        if (!(control instanceof HTMLElement) || !control.getClientRects().length || control.closest("nav,header,footer,[hidden]") ||
          getComputedStyle(control).visibility !== "visible") continue;
        const native = control.tagName === "SUMMARY";
        const id = control.getAttribute("aria-controls") ?? "";
        const pane = native ? control.parentElement : /^[A-Za-z][\w-]{0,99}$/.test(id) ? document.getElementById(id) : null;
        if (!pane || seen.has(pane) || pane.contains(document.body) || (!native && (pane.contains(control) ||
          pane.getClientRects().length || document.querySelectorAll("#" + id).length !== 1))) continue;
        seen.add(pane);
        const walker = document.createTreeWalker(pane, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
        let copy = "";
        while (walker.nextNode()) {
          const node = walker.currentNode;
          if (++nodes > 6000) { truncated = true; break; }
          if (node.nodeType !== Node.TEXT_NODE || !node.parentElement) continue;
          const parent = node.parentElement;
          if (parent.closest("script,style,noscript,template,summary,textarea,input,select,button,[contenteditable],nav,svg")) continue;
          const hidden = parent.closest("[hidden],[aria-hidden=true]");
          if (hidden && hidden !== pane) continue;
          const value = node.nodeValue ?? "";
          if (!value.trim()) continue;
          const prefix = /^(P|LI|H[1-6]|DIV|DT|DD)$/.test(parent.tagName) && !node.previousSibling ? "\n\n" : " ";
          remaining -= value.length + prefix.length;
          if (remaining < 0) { truncated = true; break; }
          copy += prefix + value;
        }
        if (copy) blocks.push(copy);
      }
    }
    const country = root.getAttribute("data-country-code");
    const need = root.getAttribute("data-needs-consent")?.toLowerCase();
    const links: { href: string; label: string }[] = [];
    // Under the existing 1,000-link bound, retain footer links on long
    // pages and explicit machine-readable policy links in the head.
    let clipped = false;
    if (expanded) {
      const policies = document.querySelectorAll('head link[rel~="privacy-policy" i][href]');
      if (policies.length > 8) clipped = true;
      for (let i = 0; i < Math.min(policies.length, 8); i++) {
        const link = policies[i] as HTMLLinkElement;
        if (link.href.length <= 512) links.push({ href: link.href, label: "Privacy policy" });
        else clipped = true;
      }
    }
    const end = Math.min(1000 - links.length, document.links.length);
    if (end < document.links.length) clipped = true;
    for (let i = 0; i < end; i++) {
      const index = expanded && i >= end / 2 ? document.links.length - end + i : i;
      const a = document.links[index];
      if (a.href.length > 512) { clipped = true; continue; }
      const label = expanded && a.relList.contains("privacy-policy") ? "Privacy policy" :
        (a.textContent?.trim() || a.getAttribute("aria-label") || (expanded ? a.getAttribute("title") : "") || "").trim().slice(0, 120);
      links.push({ href: a.href, label });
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
      title: document.title.slice(0, 512), text: body.slice(0, 120000), truncated, blocks, complete: document.readyState === "complete",
      headings: Array.from(document.querySelectorAll("h1,h2")).slice(0, 8)
        .filter((h): h is HTMLElement => h instanceof HTMLElement &&
          !h.closest("a,nav,footer,[role=navigation]") && !h.querySelector("a[href]") &&
          h.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))
        .sort((a, b) => Number(b.tagName === "H1") - Number(a.tagName === "H1"))
        .map(h => h.innerText.slice(0, 240)),
      country: country && /^[A-Z]{2}$/.test(country) ? country : null, gpc, dnt, banner: visible,
      needsConsent: need === "true" ? true : need === "false" ? false : null, links, clipped
    };
  }, { includeDisclosures: discover && !!visit.detail, expanded: discover && visit.detail?.review?.contexts !== undefined }));
  check(surface.blocks.reduce((n, text) => n + text.length, surface.text.length) <= 120000);
  const o = visit.observed;
  Object.assign(o, {
    gpc: surface.gpc, dnt: surface.dnt, region: surface.country,
    needsConsent: surface.needsConsent, bannerVisible: surface.banner
  });
  if (!surface.text.trim() && !isChallengeTitle(surface.title)) {
    mark(visit, "state");
    return null;
  }
  if (isChallengeTitle(surface.title) ||
    classifyPageSubject({
      pageTitle: surface.title, pageText: surface.text, navigationSettled: true,
      status: o.status, totalRequests: o.requestsSeen
    }) !== "normal") {
    mark(visit, "challenge");
    return null;
  }
  const host = new URL(page.url()).hostname;
  if (discover) {
    const identified = surface.complete && ((visit.document === "notice" || visit.document === "web-notice") ?
      isPolicyDestinationV3({ url: page.url(), title: surface.title, headings: surface.headings, text: surface.text }, partyKey(host), partyKey) :
      !!visit.detail?.review && supportingTitle(visit.document, surface.title, surface.headings));
    if (identified && visit.detail?.review) {
      const origin = new URL(page.url()).origin;
      for (const kind of linkedKinds) {
        const selected = chooseDocument(origin, surface.links, kind, new Set());
        if (!selected) continue;
        visit.detail.review.links.push(kind);
        // At most one supplement per role can be opened. Preserve only
        // its role if a second distinct eligible path survives selection.
        if (current && chooseDocument(origin, surface.links, kind, new Set([selected.path]))) {
          (visit.detail.review.additionalLinks ??= []).push(kind);
        }
      }
      if (surface.links.some(link => {
        try {
          const u = new URL(link.href);
          return u.origin !== origin && u.protocol === "https:" &&
            linkedKinds.some(k => chooseDocument(u.origin, [link], k, new Set()));
        } catch { return false; }
      })) visit.detail.review.links.push("outside");
    }
    visit.notice = inspectNotice(surface.text, surface.truncated, identified, visit.detail ?
      { domain: partyKey(host), blocks: surface.blocks, detail: visit.detail, scope, current, passageTests, reviewDay } : undefined);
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

export async function snapshot(page: Page, controls: Controls, aliases: ProfileAliases, telemetry: boolean, extended = true) {
  const url = page.url();
  const state = await browserState(page, { settings: fieldMap(controls), optOut: null }, aliases);
  const jar = await topPageCookiesV3(page.context(), url);
  check(page.url() === url);
  const choice = readPreference(jar, false, extended);
  const optOut = readPreference(jar, true);
  state.analytics = choice.state.analytics;
  state.preference = choice.state.preference;
  state.optOut = optOut.state.optOut;
  state.ttl.consent = choice.lifetime;
  state.ttl.optOut = optOut.lifetime;
  return { state, source: telemetry ? optOut.state.source : choice.state.source,
    // A numbered OneTrust group has no independently known purpose. When
    // this visit records the separate telemetry source it cannot attest to
    // a specific OneTrust choice, even if such a cookie is present.
    choiceSecure: telemetry && choice.state.source === "onetrust" ? null : choice.secure, optOutSecure: optOut.secure };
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

export async function readFingerprint(page: Page, detail?: Detail): Promise<Visit["fingerprint"]> {
  const all = page.frames();
  const frames: Detail["frames"] = [];
  let readable = 0;
  let limited = all.length > 32;
  const selected = all.slice(0, 32).map(frame => ({ frame, before: frame.url() }));
  const readings = await readFrameBatch(selected, ({ frame }) =>
    collectFingerprintObservationsWithCoverage([frame]), 2_200);
  for (const [i, result] of readings.entries()) {
    if (!result) { limited = true; continue; }
    const { frame, before } = selected[i];
    readable += result.readableFrames;
    if (result.summaryWithheldFrames || frame.url() !== before) limited = true;
    const signals = result.observations.detections.map(d => d.kind).filter(k => k !== "keystroke-exfiltration");
    if (!signals.length) continue;
    let site = null;
    try {
      const url = new URL(before);
      if (frame.url() === before && ["https:", "http:"].includes(url.protocol) && partyRegistrableDomain(url.hostname)) {
        site = reducedHost(partyKey(url.hostname));
      }
    } catch { /* Opaque or unassignable frames carry no site label. */ }
    frames.push({ index: i + 1, site, signals });
  }
  if (detail) detail.frames = frames;
  return { frames: all.length, readable, limited: limited || readable !== all.length,
    signals: [...new Set(frames.flatMap(f => f.signals))] };
}

/** Breadth alongside the CDP event timeline. Use Playwright request identity,
 * never a URL join. Counts here may include cached responses.
 * Exclude the top-level navigation, which carries the original markers.
 * An embedded document URL or form can transmit them independently. */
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
      if (markers && (!r.isNavigationRequest() || r.frame() !== r.frame().page().mainFrame())) {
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
    if (reply.fromServiceWorker() || reply.status() < 200 || reply.status() >= 300) {
      if (item.query || item.fragment) v.incompleteNetwork = true;
      return;
    }
    const { recipient } = item;
    recipient.responses++;
    recipient.firstResponse ??= Math.floor(performance.now() - start);
    if (r.resourceType() === "script") recipient.scripts++;
    if (r.method() === "POST") recipient.posts++;
    if (item.after) recipient.afterDecision++;
    if (item.query) recipient.queryEchoes++;
    if (item.fragment) recipient.fragmentEchoes++;
  }
  // A settled failure counts as an attempt. If it carried a marker we
  // cannot infer absence of delivery (e.g. a CORS error after transmission).
  function failed(r: Request) {
    const item = pending.get(r);
    if (item?.query || item?.fragment) v.incompleteNetwork = true;
    pending.delete(r);
  }
  context.on("request", request);
  context.on("requestfailed", failed);
  context.on("response", response);
  return () => {
    context.off("request", request);
    context.off("requestfailed", failed);
    context.off("response", response);
    if (pending.size) v.incompleteNetwork = true;
    v.recipients = [...bySite.values()];
  };
}

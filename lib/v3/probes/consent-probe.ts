/**
 * Upgraded 2-layer CMP interaction, factual consent control observation, and
 * multi-standard consent verification probe (`__tcfapi`, `__gpp`, `__uspapi`,
 * Google Consent Mode `gcs`/`gcd`, and major CMP cookies) for Site Behavior Lab v3.
 */

import {
  applicableSiteConsentCookie,
  COOKIEBOT_CONSENT_COOKIE,
  ONETRUST_CONSENT_COOKIE,
  tcfReadIsSettledAndApplies
} from "../../consent-verification";
import { isThirdParty } from "../../domain-utils";
import type {
  ConsentBannerAuditV3,
  ConsentModeV3,
  ConsentSignalStateV3,
  ConsentSummaryV3,
  ConsentVerificationV3,
  CookieRecordV3,
  GoogleConsentModeSignalV3
} from "../schema";

export type CmpRuleV3 = {
  cmp: string;
  accept: readonly string[];
  reject: readonly string[];
  settings: readonly string[];
  secondLayerReject: readonly string[];
};

export const CMP_RULES_V3: readonly CmpRuleV3[] = [
  {
    cmp: "OneTrust",
    accept: ["#onetrust-accept-btn-handler", "#accept-recommended-btn-handler"],
    reject: ["#onetrust-reject-all-handler"],
    settings: ["#onetrust-pc-btn-handler"],
    secondLayerReject: [".ot-pc-refuse-all-handler"]
  },
  {
    cmp: "Cookiebot",
    accept: ["#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll", "#CybotCookiebotDialogBodyButtonAccept"],
    reject: ["#CybotCookiebotDialogBodyLevelButtonLevelOptinDeclineAll", "#CybotCookiebotDialogBodyButtonDecline"],
    settings: ["#CybotCookiebotDialogBodyEdgeMoreDetailsLink", "#CybotCookiebotDialogBodyButtonDetails"],
    secondLayerReject: ["#CybotCookiebotDialogBodyLevelButtonLevelOptinDeclineAll", "#CybotCookiebotDialogBodyButtonDecline"]
  },
  {
    cmp: "Didomi",
    accept: ["#didomi-notice-agree-button"],
    reject: ["#didomi-notice-disagree-button", ".didomi-continue-without-agreeing"],
    settings: ["#didomi-notice-learn-more-button"],
    secondLayerReject: ["button[aria-label*='Disagree' i]", ".didomi-continue-without-agreeing"]
  },
  {
    cmp: "Usercentrics",
    accept: ["[data-testid='uc-accept-all-button']"],
    reject: ["[data-testid='uc-deny-all-button']"],
    settings: ["[data-testid='uc-customize-button']"],
    secondLayerReject: ["[data-testid='uc-deny-all-button']"]
  },
  {
    cmp: "TrustArc",
    accept: ["#truste-consent-button", "#truste-consent-track .call", ".truste_box_overlay .call", ".pdynamicbutton .call"],
    reject: ["#truste-consent-required"],
    settings: ["#truste-show-consent"],
    secondLayerReject: [".rejectAll", "#truste-consent-required"]
  },
  {
    cmp: "Sourcepoint",
    accept: [".sp_choice_type_11", ".message-button.sp_choice_type_ACCEPT_ALL"],
    reject: [".sp_choice_type_13", ".message-button.sp_choice_type_REJECT_ALL"],
    settings: [".sp_choice_type_12"],
    secondLayerReject: [".sp_choice_type_13", ".message-button.sp_choice_type_REJECT_ALL"]
  },
  {
    cmp: "CookieYes",
    accept: ["[data-cky-tag='accept-button']", ".cky-btn-accept"],
    reject: ["[data-cky-tag='reject-button']", ".cky-btn-reject"],
    settings: ["[data-cky-tag='settings-button']", ".cky-btn-customize"],
    secondLayerReject: ["[data-cky-tag='detail-reject-button']", "[data-cky-tag='reject-button']"]
  },
  {
    cmp: "Osano",
    accept: [".osano-cm-accept-all", ".osano-cm-accept"],
    reject: [".osano-cm-denyAll", ".osano-cm-deny"],
    settings: [".osano-cm-manage"],
    secondLayerReject: [".osano-cm-denyAll", ".osano-cm-deny"]
  },
  {
    cmp: "Quantcast Choice",
    accept: [".qc-cmp2-summary-buttons button[mode='primary']"],
    reject: [".qc-cmp2-summary-buttons button[mode='secondary']"],
    settings: [".qc-cmp2-summary-buttons button[mode='link']"],
    secondLayerReject: [".qc-cmp2-buttons-desktop button[mode='secondary']"]
  },
  {
    cmp: "Complianz",
    accept: [".cmplz-accept"],
    reject: [".cmplz-deny"],
    settings: [".cmplz-view-preferences"],
    secondLayerReject: [".cmplz-deny"]
  },
  {
    cmp: "Iubenda",
    accept: [".iubenda-cs-accept-btn"],
    reject: [".iubenda-cs-reject-btn"],
    settings: [".iubenda-cs-customize-btn"],
    secondLayerReject: [".iubenda-cs-reject-btn"]
  },
  {
    cmp: "Termly",
    accept: ["[data-tid='banner-accept']"],
    reject: ["[data-tid='banner-decline']"],
    settings: ["[data-tid='banner-preferences']"],
    secondLayerReject: ["[data-tid='banner-decline']"]
  },
  {
    cmp: "ConsentManager",
    accept: [".cmpboxbtnyes"],
    reject: [".cmpboxbtnno"],
    settings: [".cmpboxbtncustom"],
    secondLayerReject: [".cmpboxbtnno"]
  }
];

export type BannerInspectionMetricsV3 = {
  detected: boolean;
  cmp: string | null;
  hasFirstLayerAccept: boolean;
  hasFirstLayerReject: boolean;
  hasSettingsEntry: boolean;
  searchIncomplete?: boolean;
};

/**
 * Record observed consent controls from a single page inspection without
 * assigning any score or judgment flags.
 */
export function buildConsentBannerFactsV3(
  metrics: BannerInspectionMetricsV3,
  options?: { secondLayerRejectFound?: boolean }
): ConsentBannerAuditV3 {
  if (!metrics.detected) {
    return {
      detected: false,
      cmp: metrics.cmp,
      hasFirstLayerAccept: false,
      hasFirstLayerReject: false,
      hasSettingsEntry: false
    };
  }

  return {
    detected: true,
    cmp: metrics.cmp,
    hasFirstLayerAccept: metrics.hasFirstLayerAccept,
    hasFirstLayerReject: metrics.hasFirstLayerReject,
    hasSettingsEntry: metrics.hasSettingsEntry,
    ...(options?.secondLayerRejectFound !== undefined
      ? { secondLayerRejectDetected: options.secondLayerRejectFound }
      : {})
  };
}

/**
 * Runs in one document. Selection and activation share a handle so a navigation
 * or control replacement cannot redirect the click to a newly matched element.
 * Detection alone can never attest to a click or a registered preference.
 */
export function prepareConsentControlsInPage(input: {
  rules: readonly CmpRuleV3[];
  mode: ConsentModeV3;
}) {
  type Match = { element: HTMLElement; label: string; selector?: string };
  const acceptLabel = /^(?:accept all|allow all)(?: cookies)?$/i;
  const rejectLabel = /^(?:(?:reject|decline|deny|refuse) all(?: cookies)?|disagree(?: to all)?|reject non-essential(?: cookies)?|(?:strictly )?(?:necessary|essential) only)$/i;
  const settingsLabel = /^(?:cookie settings|manage preferences|manage cookies|manage my cookies|more options|customize|preferences|options|settings)$/i;
  const labelOf = (el: HTMLElement) =>
    (el.innerText || (el instanceof HTMLInputElement ? el.value : "") || el.getAttribute("aria-label") || "")
      .replace(/\s+/g, " ").trim();
  const pointOf = (el: HTMLElement) => {
    if (!el.isConnected || el.matches(":disabled, [disabled]") ||
      el.closest("a[href]:not([href='#']), button[type='submit'], input[type='submit']") ||
      (el instanceof HTMLButtonElement && el.form && el.type !== "button")) return null;
    if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return null;
    for (let node: Element | null = el; node;) {
      if (node.matches("[inert], [hidden], [aria-hidden='true' i], [aria-disabled='true' i]")) return null;
      const root = node.getRootNode();
      node = node.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
    }
    const rect = el.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    if (rect.width < 10 || rect.height < 10 || getComputedStyle(el).pointerEvents === "none") return null;
    let hit = document.elementFromPoint(x, y);
    while (hit?.shadowRoot) {
      const child = hit.shadowRoot.elementFromPoint(x, y);
      if (!child || child === hit) break;
      hit = child;
    }
    return hit && el.contains(hit) ? { x, y } : null;
  };
  const openRoots = () => {
    const roots: (Document | ShadowRoot)[] = [document];
    const ucRoot = document.querySelector("#usercentrics-root")?.shadowRoot;
    if (ucRoot) roots.push(ucRoot);
    const hosts = document.querySelectorAll("[id*='consent' i], [id*='cookie' i], [id*='cmp' i]");
    for (let i = 0; i < Math.min(12, hosts.length); i++) {
      const shadow = hosts[i].shadowRoot;
      if (shadow && shadow !== ucRoot) roots.push(shadow);
    }
    return roots;
  };
  let roots = openRoots();
  let incomplete = false;
  const query = (selector: string, limit = 200, scopes: (Document | ShadowRoot | HTMLElement)[] = roots): HTMLElement[] => {
    const found = new Set<HTMLElement>();
    let inspected = 0;
    for (const root of scopes) {
      for (const el of root.querySelectorAll(selector)) {
        if (!(el instanceof HTMLElement) || found.has(el)) continue;
        // Keep layout checks bounded even if a page has thousands of
        // hidden buttons. Only visible candidates spend the control budget.
        if (++inspected > 1_000) {
          incomplete = true;
          return [...found];
        }
        if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
        if (found.size === limit) {
          incomplete = true;
          return [...found];
        }
        found.add(el);
      }
    }
    return [...found];
  };

  const find = (selectors: readonly string[], pattern: RegExp, scope?: HTMLElement): Match | null => {
    for (const selector of selectors) {
      for (const element of query(selector)) {
        if (scope && !scope.contains(element)) continue;
        const label = labelOf(element);
        if (pattern.test(label) && pointOf(element)) return { element, label, selector };
      }
    }
    return null;
  };

  let matched: CmpRuleV3 | undefined;
  let accept: Match | null = null;
  let reject: Match | null = null;
  let settings: Match | null = null;
  let translatedReject: Match | null = null;
  for (const rule of input.rules) {
    const selectors = [...rule.accept, ...rule.reject, ...rule.settings];
    if (!selectors.some((sel) => query(sel).some((el) => pointOf(el)))) continue;
    matched = rule;
    accept = find(rule.accept, acceptLabel);
    reject = find(rule.reject, rejectLabel);
    // A secondary CMP selector can also point to Partners, Save or Settings.
    // Retain recognition of a translated refusal without activating it.
    translatedReject = find(rule.reject, /^(?:tout refuser|alle ablehnen|rechazar todo|rifiuta tutto)$/i);
    settings = find([...rule.settings, ...rule.reject], settingsLabel);
    break;
  }
  const buttons = ":is(button, a[role='button'], input[type='button']):not([hidden], [hidden] *, [inert] *, [aria-hidden='true' i] *)";
  const bannerSelector =
    "[id*='cookie' i], [class*='cookie' i], [id*='consent' i], [class*='consent' i], [id*='sp_message' i], [role='dialog']";
  const bannerOf = (element: HTMLElement) =>
    element.parentElement?.closest<HTMLElement>(bannerSelector) ?? element.closest<HTMLElement>(bannerSelector);
  // A footer link or another button's label cannot authorize an unrelated
  // Accept all or Reject all. Read the visible surrounding copy once.
  const contexts = new Map<HTMLElement, boolean>();
  const consentContext = (container: HTMLElement) => {
    const cached = contexts.get(container);
    if (cached !== undefined) return cached;
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    let text = "";
    let inspected = 0;
    let clipped = false;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (++inspected > 400 || text.length >= 600) {
        clipped = true;
        break;
      }
      const parent = node.parentElement;
      if (!parent || parent.closest("a, button, input, select, textarea, [role='link'], [role='button'], [hidden], [aria-hidden='true' i]") ||
          !parent.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
      const value = node.nodeValue ?? "";
      const remaining = 600 - text.length;
      if (value.length > remaining) clipped = true;
      text += " " + value.slice(0, remaining);
    }
    const found = /\bcookies?\b(?!\s+policy)|\bconsent\b|\bprivacy\s+(?:choices?|preferences?|settings|controls?|options?)\b/i.test(text);
    if (clipped && !found) incomplete = true;
    contexts.set(container, found);
    return found;
  };
  if (matched?.cmp === "OneTrust" && !settings) {
    // The generic class is also used inside real OneTrust banners.
    const primary = accept ?? reject ?? translatedReject;
    const container = primary && bannerOf(primary.element);
    if (container) settings = find([".cookie-setting-link"], settingsLabel, container);
  }
  if (!matched) {
    // A site-wide settings link can coexist with a different banner. Keep
    // each dialog's controls together and attribute no provider by that link.
    const groups = new Map<HTMLElement, { accept?: Match; reject?: Match; settings?: Match }>();
    // Only frames can use their body as the consent container. Filter before
    // counting candidates so ordinary page navigation cannot exhaust the cap.
    const banner = `:is(${bannerSelector})`;
    const candidatesSelector = window.top === window ? `${banner} ${buttons}, ${banner}${buttons}` : buttons;
    for (const element of query(candidatesSelector)) {
      const label = labelOf(element);
      if (!acceptLabel.test(label) && !rejectLabel.test(label) && !settingsLabel.test(label)) continue;
      const container = bannerOf(element) ?? (window.top !== window ? document.body : null);
      if (!container || (!/\bcookies?\b/i.test(label) && !consentContext(container)) || !pointOf(element)) continue;
      const group = groups.get(container) ?? {};
      if (acceptLabel.test(label)) group.accept ??= { element, label };
      if (rejectLabel.test(label)) group.reject ??= { element, label };
      if (settingsLabel.test(label)) group.settings ??= { element, label };
      groups.set(container, group);
    }
    const candidates = [...groups.values()];
    const direct = candidates.find(group => input.mode === "accept-all" ? group.accept
      : input.mode === "reject-all" ? group.reject : group.accept || group.reject);
    const chosen = direct ?? candidates.find(group => group.settings) ?? candidates[0];
    accept = chosen?.accept ?? null;
    reject = chosen?.reject ?? null;
    settings = chosen?.settings ?? null;
    // Some footers use a link without a button role. pointOf still excludes
    // navigation and hidden controls.
    if (!chosen) settings = find([".cookie-setting-link"], /^cookie settings$/i);
  }
  const metrics: BannerInspectionMetricsV3 = {
    detected: Boolean(matched || accept || reject || settings),
    cmp: matched?.cmp ?? null,
    hasFirstLayerAccept: Boolean(accept),
    hasFirstLayerReject: Boolean(reject || translatedReject),
    hasSettingsEntry: Boolean(settings)
  };
  const selected = input.mode === "accept-all" ? accept : input.mode === "reject-all" ? reject ?? settings : null;
  const opensSettings = selected !== null && selected === settings;
  const opener = opensSettings ? selected.element : null;
  const container = opener && bannerOf(opener);
  // A settings button can identify itself without establishing that its
  // neighbors are consent controls. Only a named panel is safe in that case.
  const banner = container && (matched || consentContext(container)) ? container : null;
  const root = opener?.getRootNode();
  const controlled = opener?.getAttribute("aria-controls")?.split(/\s+/).filter(Boolean) ?? [];
  const linkedPanels = () => root instanceof Document || root instanceof ShadowRoot
    ? controlled.map(id => root.getElementById(id)).filter((panel): panel is HTMLElement => panel instanceof HTMLElement)
    : [];
  const relatedButtons = (panels: HTMLElement[], limit: number) =>
    query(buttons, limit, banner ? [banner, ...panels] : panels);
  const alreadyVisible = new Set(opensSettings
    ? (matched ? matched.secondLayerReject.flatMap((selector) => query(selector)) : relatedButtons(linkedPanels(), 200))
        .filter((el) => pointOf(el))
    : []);
  if (incomplete) metrics.searchIncomplete = true;
  let opened = false;
  const choose = (second: boolean) => {
    if (!second) return selected;
    if (!opened) return null;
    roots = openRoots();
    // A different dialog may have appeared at the same time.
    const panels = linkedPanels();
    if (matched) {
      const control = find(matched.secondLayerReject, rejectLabel);
      if (!control || alreadyVisible.has(control.element)) return null;
      const dialog = control.element.closest<HTMLElement>("[role='dialog']");
      if (dialog && dialog !== banner && !panels.some(panel => panel?.contains(control.element)) && !consentContext(dialog)) return null;
      return control;
    }
    // Generic controls must stay in the original banner or its named panel.
    for (const element of relatedButtons(panels, 150)) {
      if (alreadyVisible.has(element)) continue;
      if (!(banner && bannerOf(element) === banner) && !panels.some(panel => panel?.contains(element))) continue;
      const label = labelOf(element);
      if (rejectLabel.test(label) && pointOf(element)) return { element, label };
    }
    return null;
  };
  let action: Match | null = null;
  const select = (second: boolean) => {
    action = choose(second);
    const point = action && pointOf(action.element);
    if (!action || !point) return null;
    return { point, label: action.label, selector: action.selector, settings: !second && opensSettings };
  };
  const activate = (point: { x: number; y: number }) => {
    if (!action) return false;
    const { element, label } = action;
    action = null;
    const current = pointOf(element);
    if (!current || current.x !== point.x || current.y !== point.y || labelOf(element) !== label) return false;
    // A method returning normally is insufficient evidence. Observe an event
    // on this exact control. An acknowledgment still needs its own readback.
    let witnessed = false;
    const witness = (event: Event) => { if (event.target === element) witnessed = true; };
    element.addEventListener("click", witness, true);
    try {
      element.click();
    } finally {
      element.removeEventListener("click", witness, true);
    }
    if (witnessed && opensSettings) opened = true;
    return witnessed;
  };
  const controlPoints = () => [accept, reject ?? translatedReject, settings].map((m) => m && pointOf(m.element));
  return { metrics, controlPoints, select, activate, searchIncomplete: () => incomplete };
}

export type RawConsentApisSnapshotV3 = {
  tcf: {
    present: boolean;
    gdprApplies: boolean | null;
    eventStatus: string | null;
    purposeConsents: Record<string, boolean>;
  };
  gpp: {
    present: boolean;
    applicableSections: number[];
    gppStringPresent: boolean;
  };
  usp: {
    present: boolean;
    uspString: string | null;
  };
};

/**
 * Self-contained page function reading `__tcfapi`, `__gpp`, and `__uspapi`
 * with bounded local timeouts. Raw TC/GPP strings stay inside the page.
 */
export async function readAllConsentApisInPage(timeoutMs = 1200): Promise<RawConsentApisSnapshotV3> {
  const win = window as unknown as {
    __tcfapi?: (cmd: string, ver: number, cb: (data: unknown, ok: boolean) => void) => void;
    __gpp?: (cmd: string, cb: (data: unknown, ok: boolean) => void) => void;
    __uspapi?: (cmd: string, ver: number, cb: (data: unknown, ok: boolean) => void) => void;
  };

  const tcf: RawConsentApisSnapshotV3["tcf"] = {
    present: typeof win.__tcfapi === "function",
    gdprApplies: null,
    eventStatus: null,
    purposeConsents: {}
  };
  if (typeof win.__tcfapi === "function") {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      try {
        win.__tcfapi!("getTCData", 2, (data, ok) => {
          clearTimeout(timer);
          if (ok && data && typeof data === "object") {
            const rec = data as Record<string, unknown>;
            if (typeof rec.gdprApplies === "boolean") tcf.gdprApplies = rec.gdprApplies;
            if (typeof rec.eventStatus === "string") {
              tcf.eventStatus = rec.eventStatus.trim().slice(0, 64) || null;
            }
            const purpose = rec.purpose as Record<string, unknown> | undefined;
            const consents = purpose?.consents as Record<string, unknown> | undefined;
            if (consents && typeof consents === "object") {
              for (let i = 1; i <= 11; i++) {
                const k = String(i);
                if (typeof consents[k] === "boolean") tcf.purposeConsents[k] = consents[k] as boolean;
              }
            }
          }
          resolve();
        });
      } catch {
        clearTimeout(timer);
        resolve();
      }
    });
  }

  const gpp: RawConsentApisSnapshotV3["gpp"] = {
    present: typeof win.__gpp === "function",
    applicableSections: [],
    gppStringPresent: false
  };
  if (typeof win.__gpp === "function") {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      try {
        win.__gpp!("ping", (data) => {
          clearTimeout(timer);
          if (data && typeof data === "object") {
            const rec = data as Record<string, unknown>;
            if (Array.isArray(rec.applicableSections)) {
              gpp.applicableSections = rec.applicableSections
                .filter((n): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0)
                .slice(0, 64);
            }
            gpp.gppStringPresent = typeof rec.gppString === "string" && rec.gppString.length > 0;
          }
          resolve();
        });
      } catch {
        clearTimeout(timer);
        resolve();
      }
    });
  }

  const usp: RawConsentApisSnapshotV3["usp"] = {
    present: typeof win.__uspapi === "function",
    uspString: null
  };
  if (typeof win.__uspapi === "function") {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      try {
        win.__uspapi!("getUSPData", 1, (data, ok) => {
          clearTimeout(timer);
          if (ok && data && typeof data === "object") {
            const raw = (data as Record<string, unknown>).uspString;
            if (typeof raw === "string" && /^[1-9][YN-]{3}$/i.test(raw)) {
              usp.uspString = raw.toUpperCase();
            }
          }
          resolve();
        });
      } catch {
        clearTimeout(timer);
        resolve();
      }
    });
  }

  return { tcf, gpp, usp };
}

export const CONSENT_POST_CLICK_SETTLE_MS = 300;

/** CMP cookie names read transiently for consent verification. */
export const CMP_COOKIE_NAMES_V3: ReadonlySet<string> = new Set([
  ONETRUST_CONSENT_COOKIE,
  COOKIEBOT_CONSENT_COOKIE,
  "didomi_token",
  "euconsent-v2"
]);

/**
 * A CMP cookie as collected, value held in memory only. `domain` keeps its
 * leading dot (domain cookie) or lack of one (host-only cookie), and
 * `appliesToPage` is the browser's own answer to whether the page URL can see
 * the cookie, so host, path, secure and host-only scoping are never re-derived.
 */
export type RawCmpCookieV3 = {
  name: string;
  value: string;
  domain: string;
  path: string;
  appliesToPage: boolean;
};

function settledSignalV3(signal: GoogleConsentModeSignalV3, clickedAtMs: number, settleMs: number) {
  return typeof signal?.startedAtMs === "number" && Number.isFinite(signal.startedAtMs) &&
    signal.startedAtMs >= clickedAtMs + settleMs;
}

// Use the same evidence for scanner output and stored-report comparisons.
// A TCF cookie repeats the API verdict; it is not an independent vote.
function consentVerdictV3(
  mode: ConsentModeV3,
  evidence: Pick<ConsentVerificationV3, "tcf" | "cmpCookies" | "googleConsentMode">,
  clickedAtMs: number,
  settleMs: number
): ConsentVerificationV3["consistency"] {
  if (mode === "observe" || !Number.isFinite(clickedAtMs) || clickedAtMs < 0) return "unavailable";
  const signals: ConsentSignalStateV3[] = [];
  const { tcf, cmpCookies, googleConsentMode } = evidence;
  if (tcf?.present === true && tcfReadIsSettledAndApplies(tcf) &&
    tcf.state !== "unavailable" && tcf.state !== "unknown") signals.push(tcf.state);
  const seen = new Set<string>();
  for (const c of cmpCookies) {
    if (!c || seen.has(c.cookieName)) return "inconclusive";
    seen.add(c.cookieName);
    const interpreted = (c.cmp === "OneTrust" && c.cookieName === ONETRUST_CONSENT_COOKIE) ||
      (c.cmp === "Cookiebot" && c.cookieName === COOKIEBOT_CONSENT_COOKIE);
    if (interpreted && c.state !== "unavailable" && c.state !== "unknown") signals.push(c.state);
  }
  for (const signal of googleConsentMode) {
    if (!settledSignalV3(signal, clickedAtMs, settleMs)) continue;
    if (signal.adStorage === "granted" && signal.analyticsStorage === "granted") signals.push("granted");
    else if (signal.adStorage === "denied" && signal.analyticsStorage === "denied") signals.push("denied");
    else if (signal.adStorage !== "unknown" || signal.analyticsStorage !== "unknown") signals.push("mixed");
  }
  const expected = mode === "accept-all" ? "granted" : "denied";
  if (signals.includes(expected === "granted" ? "denied" : "granted")) return "contradicted";
  return signals.length > 0 && signals.every((s) => s === expected) ? "verified" : "inconclusive";
}

export function checkedConsentSignalsV3(
  mode: ConsentModeV3,
  verification: ConsentVerificationV3,
  clickedAtMs: number,
  expected: Exclude<ConsentVerificationV3["consistency"], "unavailable"> = "verified"
): boolean {
  return (mode === "accept-all" || mode === "reject-all") && verification?.consistency === expected &&
    verification.reason === undefined && Array.isArray(verification.cmpCookies) &&
    Array.isArray(verification.googleConsentMode) &&
    consentVerdictV3(mode, verification, clickedAtMs, CONSENT_POST_CLICK_SETTLE_MS) === expected;
}

/**
 * Pure interpreter mapping observed CMP APIs, Google Consent Mode beacons,
 * and CMP cookie values (read transiently in memory, never persisted) into
 * {@link ConsentVerificationV3}.
 */
export function evaluateConsentVerificationV3(input: {
  mode: ConsentModeV3;
  clicked: boolean;
  clickedAtMs?: number;
  settleMs?: number;
  apis: RawConsentApisSnapshotV3;
  googleConsentMode: readonly GoogleConsentModeSignalV3[];
  rawCmpCookies: readonly RawCmpCookieV3[];
  /** Hostname of the page the cookies were read for; null means no cookie can speak for it. */
  pageHostname: string | null;
}): ConsentVerificationV3 {
  // 1. TCF state. Purpose values speak for a registration only when GDPR
  // applies and the CMP reports a settled status (the older rule's gate).
  let tcfState: ConsentSignalStateV3 = "unavailable";
  if (input.apis.tcf.present) {
    const entries = Object.values(input.apis.tcf.purposeConsents);
    if (entries.length === 0 || !tcfReadIsSettledAndApplies(input.apis.tcf)) tcfState = "unknown";
    else if (entries.every((v) => v === true)) tcfState = "granted";
    else if (entries.every((v) => v === false)) tcfState = "denied";
    else tcfState = "mixed";
  }

  // 2. GPP state
  const gppState: ConsentSignalStateV3 = !input.apis.gpp.present
    ? "unavailable"
    : input.apis.gpp.gppStringPresent
      ? "unknown"
      : "unavailable";

  // 3. USP (CCPA) opt-out flag: 3rd char of `1YNN` -> `Y` means opted out of sale
  const uspString = input.apis.usp.uspString;
  const optOutSale = uspString ? (uspString[2] === "Y" ? true : uspString[2] === "N" ? false : null) : null;

  // 4. CMP cookies (interpreted transiently; values never persisted!). Each
  // name counts only through the older rule: the one cookie of that name that
  // applies to the page and belongs to the scanned site; two applicable copies,
  // or none, give no answer.
  const pageHostname = input.pageHostname;
  const applicable = pageHostname ? input.rawCmpCookies.filter((cookie) => cookie.appliesToPage) : [];
  const siteCookies: { name: string; value: string }[] = [];
  if (pageHostname) {
    for (const name of CMP_COOKIE_NAMES_V3) {
      const value = applicableSiteConsentCookie(applicable, name, pageHostname, isThirdParty);
      if (value !== null) siteCookies.push({ name, value });
    }
  }
  const cmpCookies: ConsentVerificationV3["cmpCookies"] = [];
  for (const cookie of siteCookies) {
    if (cookie.name === "OptanonConsent") {
      const groupsMatch = /groups=([^&]+)/.exec(decodeSafe(cookie.value));
      if (groupsMatch) {
        const pairs = groupsMatch[1]
          .split(",")
          .map((p) => p.split(":"))
          .filter((p) => p.length === 2);
        // Ignore strictly necessary C0001 when summarizing optional consent groups.
        const optional = pairs.filter(([id]) => id !== "C0001");
        let state: ConsentSignalStateV3 = "unknown";
        if (optional.length > 0) {
          if (optional.every(([, v]) => v === "1")) state = "granted";
          else if (optional.every(([, v]) => v === "0")) state = "denied";
          else state = "mixed";
        }
        cmpCookies.push({ cmp: "OneTrust", cookieName: "OptanonConsent", state });
      }
    } else if (cookie.name === "CookieConsent") {
      const val = decodeSafe(cookie.value);
      const marketing = /marketing:(true|false)/i.exec(val)?.[1]?.toLowerCase();
      const stats = /statistics:(true|false)/i.exec(val)?.[1]?.toLowerCase();
      let state: ConsentSignalStateV3 = "unknown";
      if (marketing === "true" && stats === "true") state = "granted";
      else if (marketing === "false" && stats === "false") state = "denied";
      else if (marketing || stats) state = "mixed";
      cmpCookies.push({ cmp: "Cookiebot", cookieName: "CookieConsent", state });
    } else if (cookie.name === "didomi_token") {
      cmpCookies.push({ cmp: "Didomi", cookieName: "didomi_token", state: "unknown" });
    } else if (cookie.name === "euconsent-v2") {
      cmpCookies.push({ cmp: "TCF v2", cookieName: "euconsent-v2", state: tcfState });
    }
  }

  // 5. Consistency verdict against requested action (judge ONLY post-click settled GCM signals on the CDP clock)
  const settleMs = input.settleMs ?? CONSENT_POST_CLICK_SETTLE_MS;
  const click = input.mode !== "observe" && input.clicked;
  const time = typeof input.clickedAtMs === "number" && Number.isFinite(input.clickedAtMs) &&
    input.clickedAtMs >= 0 ? input.clickedAtMs : null;
  const googleConsentMode = !click ? [...input.googleConsentMode] : time === null ? [] :
    input.googleConsentMode.filter((signal) => settledSignalV3(signal, time, settleMs));
  const tcf = {
    present: input.apis.tcf.present,
    gdprApplies: input.apis.tcf.gdprApplies,
    eventStatus: input.apis.tcf.eventStatus,
    state: tcfState
  };
  const consistency = click && time !== null
    ? consentVerdictV3(input.mode, { tcf, cmpCookies, googleConsentMode }, time, settleMs)
    : "unavailable";

  return {
    tcf,
    gpp: {
      present: input.apis.gpp.present,
      applicableSections: input.apis.gpp.applicableSections,
      state: gppState
    },
    usp: {
      present: input.apis.usp.present,
      optOutSale
    },
    googleConsentMode,
    cmpCookies,
    consistency,
    ...(click && time === null ? { reason: "consent-click-time-unavailable" } : {})
  };
}

export function emptyConsentSummaryV3(mode: ConsentModeV3): ConsentSummaryV3 {
  return {
    mode,
    banner: {
      detected: false,
      cmp: null,
      hasFirstLayerAccept: false,
      hasFirstLayerReject: false,
      hasSettingsEntry: false
    },
    interaction: {
      attempted: mode !== "observe",
      clicked: false,
      layer: null
    },
    verification: {
      tcf: { present: false, gdprApplies: null, eventStatus: null, state: "unavailable" },
      gpp: { present: false, applicableSections: [], state: "unavailable" },
      usp: { present: false, optOutSale: null },
      googleConsentMode: [],
      cmpCookies: [],
      consistency: "unavailable"
    }
  };
}

/** Detect CMP name from observed requests/cookies as an additional fallback signal. */
export function detectCmpFromDomainsAndCookies(
  domains: readonly string[],
  cookies: readonly CookieRecordV3[]
): string | null {
  const hostSet = domains.map((d) => d.toLowerCase());
  const matchHost = (suffix: string) => hostSet.some((h) => h === suffix || h.endsWith(`.${suffix}`));
  if (matchHost("cookielaw.org") || matchHost("onetrust.com") || cookies.some((c) => c.name === "OptanonConsent")) {
    return "OneTrust";
  }
  if (matchHost("cookiebot.com") || matchHost("cookiebot.eu") || cookies.some((c) => c.name === "CookieConsent")) {
    return "Cookiebot";
  }
  if (matchHost("didomi.io") || matchHost("privacy-center.org") || cookies.some((c) => c.name === "didomi_token")) {
    return "Didomi";
  }
  if (matchHost("usercentrics.eu") || matchHost("usercentrics.com")) return "Usercentrics";
  if (matchHost("sp-prod.net") || matchHost("sourcepoint.com") || matchHost("privacy-mgmt.com")) return "Sourcepoint";
  if (matchHost("trustarc.com") || matchHost("truste.com")) return "TrustArc";
  if (matchHost("cookieyes.com")) return "CookieYes";
  if (matchHost("osano.com")) return "Osano";
  if (matchHost("quantcast.mgr.consensu.org") || matchHost("cmp.inmobi.com")) return "Quantcast Choice";
  if (matchHost("iubenda.com")) return "Iubenda";
  if (matchHost("termly.io")) return "Termly";
  if (matchHost("ketchcdn.com") || matchHost("ketch.com")) return "Ketch";
  if (matchHost("transcend-cdn.com")) return "Transcend";
  if (matchHost("consentmanager.net")) return "ConsentManager";
  return null;
}

function decodeSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

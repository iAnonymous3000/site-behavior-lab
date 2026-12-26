/**
 * Upgraded 2-layer CMP interaction, factual consent control observation, and
 * multi-standard consent verification probe (`__tcfapi`, `__gpp`, `__uspapi`,
 * Google Consent Mode `gcs`/`gcd`, and major CMP cookies) for Site Behavior Lab v3.
 */

import {
  applicableSiteConsentCookie,
  COOKIEBOT_CONSENT_COOKIE,
  ONETRUST_CONSENT_COOKIE,
  onetrustObservedState,
  tcfObservedState,
  tcfReadIsSettledAndApplies
} from "../../consent-verification";
import { isThirdParty } from "../../domain-utils";
import { lookupEntityV3 } from "../entity-catalog";
import { cookieBotFieldsV3, ONE_TRUST_CLOSED, oneTrustGroupsV3, validOneTrustClosureV3 } from "../consent-cookie";
import type {
  ConsentBannerAuditV3,
  ConsentModeV3,
  ConsentSignalStateV3,
  ConsentSummaryV3,
  ConsentVerificationV3,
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
  // Recognize additional labels as observations only, including in
  // controlled protocols that can request English controls.
  const translatedAccept = /^(?:tout accepter|alle akzeptieren|aceptar tod[oa]s?|accetta tutt[io]|aceitar tod[oa]s|alles accepteren|すべて(?:のCookieを|に)?(?:許可|同意)(?:する)?)$/i;
  const translatedReject = /^(?:tout refuser|alle ablehnen|rechazar tod[oa]s?|rifiuta tutt[io]|rejeitar tod[oa]s|alles weigeren|すべて(?:のCookieを|を)?拒否(?:する)?)$/i;
  const translatedSettings = /^(?:paramètres des cookies|cookie-einstellungen|configuración de cookies|impostazioni dei cookie|preferências de cookies|cookie-instellingen|cookie(?:の)?設定)$/i;
  const labelOf = (el: HTMLElement) =>
    (el.innerText || (el instanceof HTMLInputElement ? el.value : "") || el.getAttribute("aria-label") || "")
      .replace(/\s+/g, " ").trim();
  // A visible control can navigate or submit a form. Record it without
  // authorizing the action, and check its current ancestors again at dispatch.
  const canActivate = (el: HTMLElement) => {
    if (el.closest("a[href]:not([href='#']), button[type='submit' i], input[type='submit' i], input[type='image' i], label")) {
      return false;
    }
    const button = el.closest("button");
    return !button?.form || button.type === "button";
  };
  const pointOf = (el: HTMLElement) => {
    if (!el.isConnected || el.matches(":disabled, [disabled]")) return null;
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
  let incomplete = false;
  const openRoots = () => {
    const roots: (Document | ShadowRoot)[] = [document];
    const ucRoot = document.querySelector("#usercentrics-root")?.shadowRoot;
    if (ucRoot) roots.push(ucRoot);
    const hosts = document.querySelectorAll("[id*='consent' i], [id*='cookie' i], [id*='cmp' i]");
    for (let i = 0; i < Math.min(12, hosts.length); i++) {
      const shadow = hosts[i].shadowRoot;
      if (shadow && shadow !== ucRoot) roots.push(shadow);
    }
    // Observe unlabelled open components too, within a fixed passive
    // search budget. Action modes keep their original set of named roots.
    if (input.mode === "observe") {
      let remaining = 4096;
      for (const root of roots) {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
        while (walker.nextNode()) {
          if (--remaining < 0) { incomplete = true; return roots; }
          const shadow = (walker.currentNode as Element).shadowRoot;
          if (!shadow || roots.includes(shadow)) continue;
          if (roots.length >= 24) { incomplete = true; return roots; }
          roots.push(shadow);
        }
      }
    }
    return roots;
  };
  let roots = openRoots();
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
    let observed: Match | null = null;
    for (const selector of selectors) {
      for (const element of query(selector)) {
        if (scope && !scope.contains(element)) continue;
        const label = labelOf(element);
        if (!pattern.test(label) || !pointOf(element)) continue;
        const candidate = { element, label, selector };
        if (canActivate(element)) return candidate;
        observed ??= candidate;
      }
    }
    return observed;
  };

  let matched: CmpRuleV3 | undefined;
  let accept: Match | null = null;
  let reject: Match | null = null;
  let settings: Match | null = null;
  for (const rule of input.rules) {
    const selectors = [...rule.accept, ...rule.reject, ...rule.settings];
    if (!selectors.some((sel) => query(sel).some((el) => pointOf(el)))) continue;
    matched = rule;
    // These short labels identify controls only within vendor selectors.
    // Dispatch below still requires an explicit all-or-nothing action.
    accept = find(rule.accept, acceptLabel) ?? find(rule.accept, translatedAccept) ??
      find(rule.accept, /^(?:accept|agree|i accept|allow|accept cookies)$/i);
    reject = find(rule.reject, rejectLabel) ?? find(rule.reject, translatedReject) ??
      find(rule.reject, /^(?:reject|decline|deny|refuse|reject cookies)$/i);
    // A secondary CMP selector can also point to Partners, Save or Settings.
    const secondary = [...rule.settings, ...rule.reject];
    settings = find(secondary, settingsLabel) ?? find(secondary, translatedSettings);
    break;
  }
  const buttons = ":is(button, a[href], a[role='button'], input[type='button'], input[type='submit']):not([hidden], [hidden] *, [inert] *, [aria-hidden='true' i] *)";
  const bannerSelector =
    "[id*='cookie' i], [class*='cookie' i], [id*='consent' i], [class*='consent' i], [id*='sp_message' i], [role='dialog'], dialog";
  const bannerOf = (element: HTMLElement) =>
    element.parentElement?.closest<HTMLElement>(bannerSelector) ?? element.closest<HTMLElement>(bannerSelector);
  // A footer link or another button's label cannot authorize an unrelated
  // Accept all or Reject all. Read the visible surrounding copy once.
  const contexts = new Map<HTMLElement, boolean>();
  const questions = new Set<HTMLElement>();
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
    // A generic dialog can be about a recipe or a consent form. Require
    // surrounding text about browser storage, its purpose, or privacy choices.
    const copy = text.replace(/\s+/g, " ");
    const found = /\b(?:cookies?[ -]|privacy )(?:choices?|preferences?|settings|controls?|options?|consent)\b/i.test(copy) ||
      /\b(?:(?:we|website|site|partners) (?:may )?(?:uses?|stores?|sets?)|manage|allow|optional|essential|tracking|analytics|advertising|marketing|third[ -]party) (?:our )?cookies?\b(?! policy)/i.test(copy) ||
      /\bcookies? (?:are used|for (?:analytics|advertising|marketing|personalization)|on (?:this|our) (?:site|website))\b/i.test(copy) ||
      /\b(?:store|access) (?:and\/or access )?information on (?:a|your) device\b/i.test(copy) ||
      /\b(?:verwenden|nutzen|utilisons des|utilizamos|usamos|utilizziamo i|gebruiken) cookies\b|\bcookie-einstellungen\b|cookie(?:の使用|を使用|の設定)/i.test(copy);
    // Only one explicit question about optional browser storage. A
    // newsletter prompt next to cookie boilerplate is not that question.
    if (input.mode === "observe" && found && !clipped && copy.indexOf("?") === copy.lastIndexOf("?") &&
        /(?:^|[.!]\s+)(?:do you (?:want|wish) to |would you like to )?(?:allow|accept|enable|(?:may|can) we (?:use|set|store)) (?:our )?(?:analytics|advertising|marketing|optional|tracking|performance|non-essential) cookies\?$/i.test(copy.trim())) {
      questions.add(container);
    }
    if (clipped && !found) incomplete = true;
    contexts.set(container, found);
    return found;
  };
  if (matched?.cmp === "OneTrust" && !settings) {
    // The generic class is also used inside real OneTrust banners.
    const primary = accept ?? reject;
    const container = primary && bannerOf(primary.element);
    if (container) settings = find([".cookie-setting-link"], settingsLabel, container);
  }
  let possible: Match | null = null;
  if (!matched) {
    // A site-wide settings link can coexist with a different banner. Keep
    // each dialog's controls together and attribute no provider by that link.
    const groups = new Map<HTMLElement, { accept?: Match; reject?: Match; settings?: Match }>();
    const prompted = new Map<HTMLElement, Match[]>();
    // Only frames can use their body as the consent container. Filter before
    // counting candidates so ordinary page navigation cannot exhaust the cap.
    const banner = `:is(${bannerSelector})`;
    const candidatesSelector = window.top === window ? `${banner} ${buttons}, ${banner}${buttons}` : buttons;
    for (const element of query(candidatesSelector)) {
      const label = labelOf(element);
      const accepts = acceptLabel.test(label) || translatedAccept.test(label);
      let rejects = rejectLabel.test(label) || translatedReject.test(label);
      const configures = settingsLabel.test(label) || translatedSettings.test(label);
      const container = bannerOf(element) ?? (window.top !== window ? document.body : null);
      if (input.mode === "observe" && container && element.matches("button, input[type='button']") &&
          consentContext(container) && pointOf(element)) {
        // These alternatives never enter either activation grammar.
        if (/^(?:decline optional cookies|(?:use |allow )?(?:strictly )?(?:necessary|essential) cookies only|only (?:strictly )?(?:necessary|essential) cookies)$/i.test(label)) rejects = true;
        if (questions.has(container)) {
          const options = prompted.get(container) ?? [];
          options.push({ element, label });
          prompted.set(container, options);
        }
      }
      if (!accepts && !rejects && !configures) continue;
      if (configures && element.closest("a[href]") && (!container || !consentContext(container))) continue;
      if (!container || (!/\bcookies?\b/i.test(label) && !consentContext(container)) || !pointOf(element)) continue;
      const group = groups.get(container) ?? {};
      const key = accepts ? "accept" : rejects ? "reject" : "settings";
      const previous = group[key];
      if (!previous || (!canActivate(previous.element) && canActivate(element))) group[key] = { element, label };
      groups.set(container, group);
    }
    for (const [container, options] of prompted) {
      possible ??= options[0];
      if (options.length !== 2 || groups.has(container) || incomplete) continue;
      const yes = options.find(o => /^yes,? please[.!]?$/i.test(o.label));
      const no = options.find(o => /^no,? thanks[.!]?$/i.test(o.label));
      if (yes && no) groups.set(container, { accept: yes, reject: no });
    }
    const candidates = [...groups.values()];
    const direct = candidates.find(group => input.mode === "accept-all" ? group.accept
      : input.mode === "reject-all" ? group.reject : group.accept || group.reject);
    const actionable = candidates.find(group => {
      const control = input.mode === "accept-all" ? group.accept : input.mode === "reject-all" ? group.reject : null;
      return control && canActivate(control.element);
    });
    const fallback = input.mode === "reject-all" && candidates.find(group => group.settings && canActivate(group.settings.element));
    const chosen = actionable || fallback || direct || candidates.find(group => group.settings) || candidates[0];
    accept = chosen?.accept ?? null;
    reject = chosen?.reject ?? null;
    settings = chosen?.settings ?? null;
    // Some footers use a link without a button role. pointOf still excludes
    // navigation and hidden controls.
    if (!chosen) {
      const candidate = find([".cookie-setting-link"], /^cookie settings$/i);
      if (candidate && canActivate(candidate.element)) settings = candidate;
    }
  }
  const metrics: BannerInspectionMetricsV3 = {
    detected: Boolean(matched || accept || reject || settings || possible),
    cmp: matched?.cmp ?? null,
    hasFirstLayerAccept: Boolean(accept),
    hasFirstLayerReject: Boolean(reject),
    hasSettingsEntry: Boolean(settings)
  };
  const selected = input.mode === "accept-all" && accept && canActivate(accept.element) && acceptLabel.test(accept.label) ? accept
    : input.mode !== "reject-all" ? null
    : reject && canActivate(reject.element) ? (rejectLabel.test(reject.label) ? reject : null)
    : settings && canActivate(settings.element) && settingsLabel.test(settings.label) ? settings : null;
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
    let observed: Match | null = null;
    for (const element of relatedButtons(panels, 150)) {
      if (alreadyVisible.has(element)) continue;
      if (!(banner && bannerOf(element) === banner) && !panels.some(panel => panel?.contains(element))) continue;
      const label = labelOf(element);
      if (!rejectLabel.test(label) || !pointOf(element)) continue;
      if (canActivate(element)) return { element, label };
      observed ??= { element, label };
    }
    return observed;
  };
  let action: Match | null = null;
  const select = (second: boolean) => {
    action = choose(second);
    const point = action && pointOf(action.element);
    if (!action || !point) return null;
    return { point, actionable: canActivate(action.element), label: action.label, selector: action.selector, settings: !second && opensSettings };
  };
  const activate = (point: { x: number; y: number }) => {
    if (!action) return false;
    const { element, label } = action;
    action = null;
    const current = pointOf(element);
    if (!canActivate(element) || !current || current.x !== point.x || current.y !== point.y || labelOf(element) !== label) return false;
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
  // An unclassified prompt still needs a visible point in every parent
  // frame. The fourth point supplies no accept, reject or settings label.
  const controlPoints = () => [accept, reject, settings, accept || reject || settings ? null : possible]
    .map((m) => m && pointOf(m.element));
  return { metrics, controlPoints, select, activate, searchIncomplete: () => incomplete };
}

export type RawConsentApisSnapshotV3 = {
  incomplete?: boolean;
  tcf: {
    present: boolean;
    gdprApplies: boolean | null;
    eventStatus: string | null;
    purposeConsents: Record<string, boolean>;
    purposeLegitimateInterests?: Record<string, boolean>;
    publisherRestrictions?: "none" | "present" | "unknown";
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

// Use the same interpretation as the reference collector. Raw fields stay
// transient and are never part of a report.
function asConsentSignal(state: ReturnType<typeof tcfObservedState>): ConsentSignalStateV3 {
  switch (state) {
    case "accepted-all": return "granted";
    case "rejected-all": return "denied";
    case "partial": return "mixed";
    case "unknown": return "unknown";
  }
}

export const CONSENT_POST_CLICK_SETTLE_MS = 300;

/** CMP cookie names read transiently for consent verification. */
export const CMP_COOKIE_NAMES_V3: ReadonlySet<string> = new Set([
  ONETRUST_CONSENT_COOKIE,
  ONE_TRUST_CLOSED,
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
    const states = [signal.adStorage, signal.analyticsStorage];
    if (signal.adUserData !== undefined || signal.adPersonalization !== undefined) {
      states.push(signal.adUserData ?? "unknown", signal.adPersonalization ?? "unknown");
    }
    if (states.every(state => state === "granted")) signals.push("granted");
    else if (states.every(state => state === "denied")) signals.push("denied");
    else if (states.some(state => state !== "unknown")) signals.push("mixed");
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
  const raw = input.apis.tcf;
  const eventStatus = raw.eventStatus === "useractioncomplete" || raw.eventStatus === "tcloaded" ||
    raw.eventStatus === "cmpuishown" ? raw.eventStatus : null;
  const tcfState = !raw.present ? "unavailable" as const : asConsentSignal(tcfObservedState({
    status: "read", gdprApplies: raw.gdprApplies, eventStatus,
    purposeConsents: raw.purposeConsents,
    purposeLegitimateInterests: raw.purposeLegitimateInterests ?? {},
    publisherRestrictions: raw.publisherRestrictions ?? "unknown"
  }));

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
  const closed = validOneTrustClosureV3(siteCookies.find(cookie => cookie.name === ONE_TRUST_CLOSED)?.value);
  for (const cookie of siteCookies) {
    if (cookie.name === "OptanonConsent") {
      const groups = oneTrustGroupsV3(cookie.value, closed);
      // Only the validated ASCII pairs reach the legacy classifier.
      const parsed = groups ? onetrustObservedState("groups=" + groups.join(",")) : { parsed: false as const };
      cmpCookies.push({
        cmp: "OneTrust", cookieName: ONETRUST_CONSENT_COOKIE,
        state: parsed.parsed ? asConsentSignal(parsed.observed) : "unknown"
      });
    } else if (cookie.name === "CookieConsent") {
      const fields = cookieBotFieldsV3(decodeCookieValue(cookie.value));
      const flags = [fields?.get("marketing"), fields?.get("statistics")];
      if (fields?.has("preferences")) flags.push(fields.get("preferences"));
      let state: ConsentSignalStateV3 = "unknown";
      if (flags.every(value => value === "true")) state = "granted";
      else if (flags.every(value => value === "false")) state = "denied";
      else if (flags.every(value => value !== undefined)) state = "mixed";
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
    eventStatus,
    state: tcfState
  };
  const consistency = click && time !== null && !input.apis.incomplete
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
      attempted: false,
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
  cookies: ConsentVerificationV3["cmpCookies"]
): string | null {
  const hostSet = domains.map((d) => d.toLowerCase().replace(/\.$/, ""));
  const matchHost = (suffix: string) => hostSet.some((h) => h === suffix || h.endsWith(`.${suffix}`));
  if (matchHost("cookielaw.org") || matchHost("onetrust.com") || cookies.some((c) => c.cookieName === "OptanonConsent")) {
    return "OneTrust";
  }
  if (matchHost("cookiebot.com") || matchHost("cookiebot.eu") || cookies.some((c) => c.cookieName === "CookieConsent" && c.state !== "unknown")) {
    return "Cookiebot";
  }
  if (matchHost("didomi.io") || matchHost("privacy-center.org") || cookies.some((c) => c.cookieName === "didomi_token")) {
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
  if (matchHost("ketchjs.com") || matchHost("ketchcdn.com") || matchHost("ketch.com")) return "Ketch";
  if (matchHost("transcend-cdn.com")) return "Transcend";
  if (matchHost("consentmanager.net")) return "ConsentManager";
  for (const host of hostSet) {
    const match = lookupEntityV3(host);
    if (match?.category === "consent-platform") return match.entity;
  }
  return null;
}

function decodeCookieValue(value: string): string {
  if (value.length > 4096) return "";
  try { return decodeURIComponent(value); }
  catch { return ""; }
}

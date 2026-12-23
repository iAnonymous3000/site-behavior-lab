import type { Page } from "playwright";
import { setTimeout as wait } from "node:timers/promises";
import { classifyPageSubject, isChallengeTitle } from "../../bot-wall-classifier";
import { topPageCookiesV3 } from "../cookie-scope";
import { check } from "./shape";
import { choiceSaved, type Observation, type Snapshot } from "./evidence";
import { pathFor, type JourneyPlan, type Variant } from "./plan";
import { preference, type ProfileAliases } from "./reduce";

export async function browserState(page: Page, plan: Pick<JourneyPlan, "settings" | "optOut">, aliases: ProfileAliases): Promise<Snapshot> {
  const url = page.url();
  const control = plan.settings;
  const state = await page.evaluate(config => {
    // Read only allowlisted commands. Page-side state is self-reported and
    // cannot attest that the tag acted on it.
    const layer = (window as unknown as {dataLayer?: unknown[]}).dataLayer;
    function last(key: string) {
      let fallback: boolean | null = null;
      let scoped = false;
      if (Array.isArray(layer)) {
        for (let i = layer.length - 1; i >= Math.max(0,layer.length - 512); i--) {
          const x = layer[i] as {0?:string;1?:string;2?:Record<string,unknown>} | null;
          if (x?.[0] !== "consent" || (x[1] !== "update" && x[1] !== "default")) continue;
          const v = x[2]?.[key];
          if (v !== "denied" && v !== "granted") continue;
          // A regional default cannot be assigned without geographic
          // resolution. An explicit update takes precedence over defaults.
          if (x[1] === "update") return v === "granted";
          if (x[2] && Object.hasOwn(x[2], "region")) scoped = true;
          else fallback ??= v === "granted";
        }
      }
      return scoped || Array.isArray(layer) && layer.length > 512 ? null : fallback;
    }
    const selected = (id?: string | null) => {
      const no = id && document.getElementById(id);
      if (!(no instanceof HTMLInputElement) || no.type !== "radio" || !no.form || !no.name ||
          !/^(?:no|off|false|0|denied|reject)$/i.test(no.value)) return null;
      const paired = Array.from(no.form.elements).filter((el): el is HTMLInputElement =>
        el instanceof HTMLInputElement && el.name === no.name && el.type === "radio" && el !== no);
      if (paired.length !== 1 || !/^(?:yes|on|true|1|granted|accept)$/i.test(paired[0].value)) return null;
      if (no.checked) return false;
      return paired[0].checked ? true : null;
    };
    let gcl = null;
    try { gcl = localStorage.getItem("_gcl_ls") !== null; } catch { /* storage unavailable */ }
    return {
      mode: { analytics: last("analytics_storage"), ads: last("ad_storage"),
        adData: last("ad_user_data"), personalization: last("ad_personalization") },
      gcl, analyticsSelected: selected(config?.analyticsNo), preferenceSelected: selected(config?.preferenceNo)
    };
  }, control);
  const context = page.context();
  const jar = await topPageCookiesV3(context, url);
  const pick = (name?: string) => {
    const matches = jar.filter(c => c.name === name);
    return matches.length === 1 ? matches[0] : null;
  };
  function ttl(name?: string) {
    const t = pick(name)?.expires;
    return t && t > 0 ? Math.max(0,Math.min(100_000_000,Math.round(t - Date.now()/1000))) : null;
  }
  const raw = pick(control?.cookie)?.value ?? null;
  const optOut = pick(plan.optOut?.cookie)?.value;
  const stripeDomainCookie = (await context.cookies(["https://m.stripe.com/"])).some(c =>
    c.name === "m" && /(^|\.)stripe\.com$/.test(c.domain));
  check(page.url() === url);
  return {
    ...state, analytics: preference(raw,control?.analyticsKey), preference: preference(raw,control?.preferenceKey),
    ga: aliases.ga(pick("_ga")?.value ?? null), gaPresent: jar.some(c => c.name === "_ga"),
    session: jar.some(c => c.name.startsWith("_ga_")), stripeMid: !!pick("__stripe_mid"),
    stripeSid: !!pick("__stripe_sid"), stripeDomainCookie,
    optOut: optOut === "true" ? true : optOut === "false" ? false : null,
    ttl: { ga: ttl("_ga"), consent: ttl(control?.cookie), stripeMid: ttl("__stripe_mid"),
      stripeSid: ttl("__stripe_sid"), optOut: ttl(plan.optOut?.cookie) }
  };
}

export async function describePage(page: Page, plan: JourneyPlan, o: Observation) {
  const path = pathFor(plan,o);
  const promises = plan.promises.map((p,index) => ({...p,index})).filter(p => p.path === path);
  const evidence = await page.evaluate(questions => {
    const root = document.documentElement;
    const country = root.getAttribute("data-country-code");
    const need = root.getAttribute("data-needs-consent")?.toLowerCase();
    const banner = document.querySelector("#moz-consent-banner, .moz-consent-banner");
    const normal = (s: string) => s.replace(/\s+/g," ").trim();
    const joined = (s: string) => normal(s).toLowerCase().replace(/\s+([,.;:!?])/g, "$1");
    const body = document.body?.innerText ?? "";
    const excerpt = normal(body.slice(0,250000));
    // Closed disclosures can contain the text of a promise. Distinguish a
    // match in document text from one rendered without another action.
    const walker = document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
    let content = "";
    for (let n = walker.nextNode(); n && content.length <= 250000; n = walker.nextNode()) {
      if (n.parentElement?.closest("script,style,noscript,template")) continue;
      content += (n.textContent ?? "").slice(0,250001 - content.length);
    }
    const documentText = joined(content), renderedText = joined(excerpt);
    const gpc = (navigator as Navigator & {globalPrivacyControl?: boolean}).globalPrivacyControl;
    return {
      region: country && /^[A-Z]{2}$/.test(country) ? country : null,
      needsConsent: need === "true" ? true : need === "false" ? false : null,
      bannerVisible: banner ? banner.getClientRects().length > 0 && getComputedStyle(banner).visibility !== "hidden" : null,
      gpc: gpc === true, dnt: navigator.doNotTrack === "1",
      title: document.title.slice(0, 512), text: excerpt.slice(0, 16_000),
      matches: questions.map(text => {
        const needle = joined(text);
        const visible = needle && renderedText.includes(needle) ? true : body.length > 250000 ? null : false;
        return { visible, found: visible || !!needle && documentText.includes(needle) ? true :
          content.length > 250000 || visible === null ? null : false };
      })
    };
  }, promises.map(q => q.phrase));
  o.region = evidence.region;
  o.needsConsent = evidence.needsConsent;
  o.bannerVisible = evidence.bannerVisible;
  o.gpc = evidence.gpc;
  o.dnt = evidence.dnt;
  o.promises = promises.map(({index,kind}, i) => ({ index, kind, ...evidence.matches[i] }));
  // Page text is a transient input and never part of the journey file.
  if (!evidence.text && !isChallengeTitle(evidence.title) && !o.gaps.includes("state")) o.gaps.push("state");
  return !!evidence.text && !isChallengeTitle(evidence.title) && classifyPageSubject({
    pageTitle: evidence.title, pageText: evidence.text, status: o.status,
    totalRequests: o.requestsSeen, navigationSettled: true
  }) === "normal";
}

/** No general-purpose selector, typing, login, purchase or affirmative
 * consent action. This opt-in adapter supports simple cookie radio forms
 * that save in the document. Block any native form submission. */
export async function choose(page: Page, plan: JourneyPlan, variant: Variant, o: Observation,
  now: () => Promise<number>, snapshot: () => Promise<Snapshot>, signal: AbortSignal) {
  const assertTarget = () => {
    signal.throwIfAborted();
    check(page.url() === plan.origin + pathFor(plan,o));
  };
  assertTarget();
  if (variant === "telemetry-off") {
    check(plan.optOut);
    const button = page.locator("button[type=button]." + plan.optOut.buttonClass);
    check(await button.count() === 1 && await button.isVisible() && await button.isEnabled());
    check(await button.evaluate(el => el instanceof HTMLButtonElement && !el.form &&
      /^(?:opt[ -]out(?: of first-party data collection)?|disable (?:telemetry|analytics))$/i.test(el.innerText.trim())));
    o.choice = await now();
    assertTarget();
    await button.click({timeout: 2000});
    for (let n = 0; n < 10; n++) {
      assertTarget();
      if (choiceSaved(variant,await snapshot())) { o.confirmed = await now(); return; }
      await wait(100,undefined,{signal});
    }
    throw new Error("No opt-out readback");
  }
  const c = plan.settings;
  check(c);
  const analytics = page.locator("input[type=radio]#" + c.analyticsNo);
  const form = analytics.locator("xpath=ancestor::form[1]");
  const save = form.locator("button[type=submit]");
  const message = page.locator("." + c.savedClass);
  check(await form.count() === 1 && await save.count() === 1 && await message.count() === 1 && !await message.isVisible());
  check(/^save(?: changes| preferences| settings)?$/i.test((await save.innerText()).trim()));
  if (variant === "preference-off") check(o.before?.analyticsSelected === true);
  check(await form.evaluate(node => {
    if (!(node instanceof HTMLFormElement) || node.hasAttribute("action") || node.method !== "get" ||
        node.querySelector("textarea,select,input:not([type=radio]):not([type=checkbox]),[formaction]")) return false;
    window.addEventListener("submit", event => event.preventDefault(), true);
    return true;
  }));
  async function selectNo(id: string | null) {
    check(id);
    const no = form.locator("input[type=radio]#" + id);
    check(await no.count() === 1 && !await no.isChecked() && await no.isEnabled());
    check(await no.evaluate(el=>el instanceof HTMLInputElement && el.form === el.closest("form") &&
      el.name.length > 0 && !el.hasAttribute("form") && !el.hasAttribute("formaction")));
    const label = form.locator('label[for="' + id + '"]');
    check(await label.count() === 1 && await label.isVisible() &&
      /^(?:no|off|decline|reject|i do not agree)$/i.test((await label.innerText()).trim()) &&
      /^(?:no|off|false|0|denied|reject)$/i.test(await no.inputValue()));
    check(await label.evaluate((el,target) => el instanceof HTMLLabelElement && el.control?.id === target &&
      !el.querySelector("a,button,textarea,select,[contenteditable]"),id));
    if (o.choice === null) o.choice = await now();
    assertTarget();
    await label.click({timeout: 2000});
    check(await no.isChecked());
  }
  if (variant === "preference-off" || variant === "both-off") await selectNo(c.preferenceNo);
  if (variant !== "preference-off") await selectNo(c.analyticsNo);
  if (variant === "preview") return;
  // Intentionally separate the first field change from the save operation.
  await wait(1800,undefined,{signal});
  assertTarget();
  o.save = await now();
  await save.click({timeout: 2000});
  await message.waitFor({state: "visible",timeout: 3000});
  assertTarget();
  const persisted = await snapshot();
  check(choiceSaved(variant, persisted));
  if ((variant === "analytics-off" || variant === "gpc-analytics-off" || variant === "withdraw") &&
      o.before?.preferenceSelected != null) {
    check(persisted.preference === o.before?.preferenceSelected);
  }
  o.confirmed = await now();
}

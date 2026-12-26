import type { Page } from "playwright";
import { setTimeout as wait } from "node:timers/promises";
import { readbackMatches } from "./consent";
import { choiceSaved, type Snapshot } from "../journey/evidence";
import { check, object, optional, text, bool } from "../journey/shape";
import type { Settings, Variant } from "../journey/plan";
import { control, directRefusal, embeddedRefusal, type Control, type Visit } from "./record";
import type { Source } from "./record";

const id = optional(text(/^[A-Za-z][A-Za-z0-9_-]{0,99}$/));
const controlFields = { kind: control, analytics: id, preference: id, success: bool, acted: bool };
const readControls = object(controlFields);
// A transient marker binds a selected surface to its discovery page.
// Never include the path, a selector or the text of a control in a visit.
const readEmbedded = object({ ...controlFields, boundary: text(/^(?:shadow|\/[a-z/-]{1,48}(?:\.html)?\/?)$/) });
export type Controls = ReturnType<typeof readControls> & { boundary?: string };
type Action = "inspect" | "analytics" | "preference" | "save" | "refuse" | "telemetry";

/** Runs inside the top document. Re-derive eligibility and act synchronously
 * so a second resolution, overlay or navigation cannot redirect a pointer.
 * Use only a DOM activation, never trusted input or a general selector. */
function examine(command: { embedded: boolean; extended: boolean; url: string; action: Action; previous: Controls | null }) {
  const none = { kind: "none", analytics: null, preference: null, success: false, acted: false };
  if (location.href !== command.url || window !== window.top || !document.body) return none;
  const normal = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
  const visible = (el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return rect.width > 1 && rect.height > 1 && style.display !== "none" &&
      style.visibility === "visible" && Number(style.opacity) > 0 &&
      !el.closest("[aria-hidden=true],[inert],[hidden]");
  };
  // A label may wrap its own paired radio. Additional interactive
  // descendants or a wrapping label for some other field are ineligible.
  const safe = (el: HTMLElement, paired?: HTMLInputElement) => visible(el) && !el.matches(":disabled,[aria-disabled=true]") &&
    !el.closest("a,[contenteditable],[formaction],[popovertarget],[commandfor]") &&
    !el.querySelector("a,button,textarea,select,label,[contenteditable],[tabindex]:not(input)") &&
    Array.from(el.querySelectorAll("input")).every(child => child === paired) &&
    (!el.hasAttribute("aria-label") || normal(el.getAttribute("aria-label")!) === normal(el.innerText));
  const buttons = document.querySelectorAll("button");
  const radios = document.querySelectorAll('input[type="radio"]');
  const messages = document.querySelectorAll('[role="status"],[role="alert"],[aria-live],[class*="success"],[id*="success"]');
  if (buttons.length > 300 || radios.length > 80 || messages.length > 150) return { ...none, kind: "unsupported" };
  let success = false;
  for (const el of messages) {
    if (el instanceof HTMLElement && visible(el) && el.innerText.length < 350 &&
      /\b(?:saved|updated|preferences? (?:were )?changed|changes (?:have been )?made)\b/i.test(el.innerText)) success = true;
  }

  const refuse = /^(?:reject all(?: cookies)?|decline all(?: cookies)?|reject (?:optional|non-essential) cookies|only necessary cookies|use necessary cookies only|tout refuser|alle ablehnen|rechazar (?:todo|todas|todas las cookies)|rifiuta tutt[io]|rejeitar tud[oa]|alles weigeren)$/;
  const moreRefusals = /^(?:(?:decline|reject) all (?:non-essential|optional) cookies|(?:allow|accept|use) only (?:strictly )?(?:necessary|essential) cookies|necessary cookies only|reject nonessential cookies|refuser tous les cookies|solo cookies necesarias)$/;
  const privacyScope = /\b(?:cookies?|tracking|consent|confidentialité|datenschutz|galletas|riservatezza)(?![\p{L}\p{N}_])/iu;
  const telemetry = /^(?:opt[ -]out(?: of first-party data collection)?|disable (?:telemetry|analytics))$/;
  const candidates: { button: HTMLButtonElement; kind: "reject-all" | "telemetry" }[] = [];
  let unsupported = false;
  for (const element of buttons) {
    if (!(element instanceof HTMLButtonElement) || !visible(element)) continue;
    const label = normal(element.innerText);
    if (/cookie|privacy|reject|consent|opt[ -]out/.test(label)) unsupported = true;
    const negative = refuse.test(label) || command.extended && moreRefusals.test(label);
    if ((!negative && !telemetry.test(label)) || !safe(element) ||
      element.form || element.hasAttribute("form") || element.closest("form") ||
      (element.hasAttribute("type") && element.type !== "button")) continue;
    const kind = negative ? "reject-all" : "telemetry";
    let scope = element.parentElement;
    for (let i = 0; i < 6 && scope && scope !== document.body; i++, scope = scope.parentElement) {
      const copy = scope.innerText;
      if (copy.length > 6000 || /\b(?:checkout|password|purchase|subscribe|log in|account deletion|terms of service|payment)\b/i.test(copy)) break;
      if (kind === "reject-all" ? privacyScope.test(copy) : /\b(?:telemetry|first.party (?:data|analytics)|analytics collection)\b/i.test(copy)) {
        candidates.push({ button: element, kind });
        break;
      }
    }
  }
  const fields: { input: HTMLInputElement; label: HTMLLabelElement; type: "analytics" | "preference" }[] = [];
  for (const el of radios) {
    if (!(el instanceof HTMLInputElement) || !el.form || el.form !== el.closest("form") ||
      !/^(?:no|off|false|0|denied|reject)$/i.test(el.value) || el.matches(":disabled,[aria-disabled=true],[aria-labelledby],[formaction]") || !el.name ||
      !/^[A-Za-z][A-Za-z0-9_-]{0,99}$/.test(el.id) || el.hasAttribute("form") ||
      document.querySelectorAll("#" + el.id).length !== 1 || el.labels?.length !== 1) continue;
    const label = el.labels[0];
    if (!label || label.control !== el || !safe(label, el) || label.closest("form") !== el.form ||
      (el.hasAttribute("aria-label") && normal(el.getAttribute("aria-label")!) !== normal(label.innerText)) ||
      !/^(?:no|off|decline|reject|i do not agree|do not allow)$/i.test(normal(label.innerText))) continue;
    const group = Array.from(el.form.elements).filter((r): r is HTMLInputElement =>
      r instanceof HTMLInputElement && r.type === "radio" && r.name === el.name && r !== el);
    if (group.length !== 1 || !/^(?:yes|on|true|1|granted|accept)$/i.test(group[0].value)) continue;
    const legend = el.closest("fieldset")?.querySelector("legend")?.textContent?.trim();
    if (!legend) continue;
    const description = (el.name + " " + legend).replace(/[_-]/g, " ");
    const a = /\b(?:analytics|statistics|measurement)\b/i.test(description);
    const p = /\b(?:preferences?|personalization|functional)\b/i.test(description);
    // Ignore unrelated groups. Any extra controls in the chosen form still
    // invalidate the entire form in the exact membership check below.
    if (!a && !p) continue;
    // Answering "No" to a negative question can opt the visitor in.
    if (/\b(?:opt\s*out|not|no|never|stop|disable\w*|reject\w*|deny|decline\w*|withdraw\w*|refuse\w*|block\w*|without|off|disallow\w*|object|prevent\w*|avoid\w*)\b|n['’]t\b/i.test(description)) {
      return { ...none, kind: "unsupported", success };
    }
    if (a !== p) fields.push({ input: el, label, type: a ? "analytics" : "preference" });
  }
  const analytics = fields.filter(f => f.type === "analytics");
  const preferences = fields.filter(f => f.type === "preference");
  const previous = command.previous;
  const ambiguous = { ...none, kind: "ambiguous", success };
  if (candidates.length + analytics.length > 1 || preferences.length > 1) return ambiguous;
  // Inspect direct, visible surfaces synchronously in the top document.
  // A frame has a different DOM realm. Never cross a site boundary, select
  // by coordinates, follow a link or step through a preferences menu.
  if (command.embedded) {
    const embedded: { kind: "frame-reject" | "shadow-reject"; button: HTMLButtonElement; boundary: string }[] = [];
    let unavailable = false, inspected = 0;
    const visibleButton = (root: Document | ShadowRoot, host: HTMLElement, el: HTMLButtonElement) => {
      if (!safe(el) || el.form || (el.hasAttribute("type") && el.type !== "button") || el.hasAttribute("form") ||
          el.matches("[aria-labelledby],[aria-describedby],[aria-pressed],[role]:not([role=button])") ||
          el.closest("form, [aria-disabled=true]") || el.children.length || !el.checkVisibility({ checkOpacity: true })) return false;
      const r = el.getBoundingClientRect();
      const x = r.x + r.width / 2, y = r.y + r.height / 2;
      if (root.elementFromPoint(x, y) !== el) return false;
      if (root instanceof ShadowRoot) return document.elementFromPoint(x, y) === host;
      const bounds = host.getBoundingClientRect();
      return document.elementFromPoint(bounds.left + host.clientLeft + x, bounds.top + host.clientTop + y) === host;
    };
    function inspect(root: Document | ShadowRoot, host: HTMLElement, boundary: string) {
      const buttons = root.querySelectorAll("button");
      if (buttons.length > 80) { unavailable = true; return; }
      const rejects = Array.from(buttons).filter(b => visible(b) &&
        (refuse.test(normal(b.innerText)) || moreRefusals.test(normal(b.innerText))));
      if (!rejects.length) {
        if (Array.from(buttons).some(b => visible(b) &&
          /^(?:accept all|allow all|manage (?:preferences|cookies)|customize)/i.test(normal(b.innerText)))) unavailable = true;
        return;
      }
      const button = rejects[0];
      const banner = button.closest<HTMLElement>('[role="dialog"],dialog[open],[role="alertdialog"]');
      const pair = banner?.querySelectorAll("button");
      const accept = pair && Array.from(pair).find(el => /^accept all(?: cookies)?$/.test(normal(el.innerText)));
      if (rejects.length !== 1 || !banner || pair?.length !== 2 || !accept || !privacyScope.test(banner.innerText) ||
          banner.innerText.length > 2000 || /\b(?:account|purchase|password|log in|subscribe|payment|checkout|delete|terms of service)\b/i.test(banner.innerText) ||
          banner.querySelector("a,input,form,select,textarea,iframe,[contenteditable],slot,[role=button]:not(button)") ||
          !visibleButton(root, host, button) || !visibleButton(root, host, accept)) { unavailable = true; return; }
      embedded.push({ kind: boundary === "shadow" ? "shadow-reject" : "frame-reject", button, boundary });
    }
    const nodes = document.getElementsByTagName("*");
    for (let i = 0; i < Math.min(5000, nodes.length); i++) {
      const host = nodes[i];
      if (!(host instanceof HTMLElement) || !(host.shadowRoot || host instanceof HTMLIFrameElement) || !visible(host) ||
          !host.checkVisibility({ checkOpacity: true })) continue;
      if (++inspected > 12) { unavailable = true; break; }
      if (host instanceof HTMLIFrameElement) {
        const hint = /cooki|consent|privacy|gdpr|cmp\b/i.test(host.title + " " + host.src);
        const frame = host.contentDocument;
        if (!frame?.body || !host.hasAttribute("src") || host.hasAttribute("srcdoc") || host.hasAttribute("sandbox") ||
            location.protocol !== "https:" || frame.URL !== host.src || frame.location.origin !== location.origin ||
            !/^\/(?:consent|privacy|cookies?|cmp|banner|cookie-banner|cookie-settings|cookie-consent|privacy\/choices)(?:\.html)?\/?$/.test(frame.location.pathname) ||
            frame.URL !== location.origin + frame.location.pathname ||
            frame.querySelector("iframe,frame") || getComputedStyle(host).transform !== "none") {
          if (hint) unavailable = true;
          continue;
        }
        inspect(frame, host, frame.location.pathname);
      } else if (host.shadowRoot && location.protocol === "https:" && !host.closest("form,a,[contenteditable]")) {
        inspect(host.shadowRoot, host, "shadow");
      }
    }
    if (embedded.length) {
      if (nodes.length > 5000 || unavailable || unsupported || embedded.length !== 1 ||
          candidates.length || analytics.length || preferences.length || success) return ambiguous;
      const { button, kind, boundary } = embedded[0];
      const act = command.action === "refuse" && previous?.kind === kind && previous.boundary === boundary;
      if (act) HTMLElement.prototype.click.call(button);
      return { ...none, kind, boundary, acted: act };
    }
    if (unavailable) return { ...none, kind: candidates.length || analytics.length ? "ambiguous" : "embedded-unsupported", success };
  }
  const form = analytics[0]?.input.form;
  if (form) {
    const submit = Array.from(form.querySelectorAll('button[type="submit"]'));
    const save = submit[0];
    if (submit.length !== 1 || !(save instanceof HTMLButtonElement) || save.form !== form ||
      !safe(save) || !/^save(?: (?:my )?(?:changes|preferences|settings|choices))?$/.test(normal(save.innerText)) ||
      form.hasAttribute("action") || form.hasAttribute("target") || form.method !== "get" ||
      form.querySelector("textarea,select,[formaction],[form],[contenteditable],input:not([type=radio])") ||
      Array.from(form.elements).filter(el => !(el instanceof HTMLFieldSetElement)).length !== fields.length * 2 + 1 ||
      fields.some(f => f.input.form !== form) ||
      !privacyScope.test(form.innerText + " " + document.title + " " + location.pathname) ||
      /\b(?:purchase|account deletion|subscribe|sign up|terms of service|payment)\b/i.test(form.innerText)) {
      return { ...none, kind: "unsupported", success };
    }
    const result = { kind: "radio", analytics: analytics[0].input.id, preference: preferences[0]?.input.id ?? null, success, acted: false };
    if (previous?.kind !== "radio" || previous.analytics !== result.analytics || previous.preference !== result.preference || success) return result;
    const field = command.action === "analytics" ? analytics[0] : command.action === "preference" ? preferences[0] : null;
    if (field && !field.input.checked) {
      field.label.click();
      result.acted = field.input.checked;
    }
    if (command.action === "save" && fields.some(f => f.input.checked)) {
      // Listeners may save local cookie preferences. Always suppress native submission.
      window.addEventListener("submit", event => event.preventDefault(), true);
      save.click();
      result.acted = true;
    }
    return result;
  }
  if (candidates.length === 1) {
    const { button, kind } = candidates[0];
    const act = previous?.kind === kind && ((kind === "telemetry" && command.action === "telemetry") ||
      (kind === "reject-all" && command.action === "refuse"));
    if (act) button.click();
    return { ...none, kind, success, acted: act };
  }
  if ((!command.embedded && document.querySelector('iframe[src*="consent"]')) ||
      document.querySelector('[id*="cookie-banner"],[class*="cookie-banner"]')) unsupported = true;
  return { ...none, kind: unsupported ? "unsupported" : "none", success };
}

export async function inspectControls(page: Page, url: string, action: Action = "inspect", previous: Controls | null = null, extended = true, embedded = true): Promise<Controls> {
  check(page.url() === url);
  const value = await page.evaluate(examine, { url, action, previous, extended, embedded });
  const result = "boundary" in value ? readEmbedded(value) : readControls(value);
  check(page.url() === url && (action === "inspect" || result.acted));
  return result;
}

export function fieldMap(c: Controls): Settings {
  // Only the IDs are used to label an event. Consent is independently decoded
  // from the observed cookie jar and outgoing headers.
  if (!c.analytics) return null;
  return {
    path: "/", analyticsNo: c.analytics, preferenceNo: c.preference, savedClass: "",
    cookie: "", analyticsKey: "", preferenceKey: null
  };
}

export type SnapshotRead = { state: Snapshot; source: Source | null };

export async function decline(page: Page, url: string, visit: Visit, expected: Control, original: Controls,
  variant: Variant, now: () => Promise<number>, read: () => Promise<SnapshotRead>, signal: AbortSignal, embedded = true) {
  const v = visit.observed;
  const form = original.kind === "radio";
  const telemetry = variant === "telemetry-off";
  check(original.kind === expected && (telemetry ? expected === "telemetry" : form || directRefusal(expected)));
  check(v.before && !choiceSaved(variant, v.before) && !readbackMatches(variant, v.before, visit.beforeChoice));
  const touch = async (action: Action) => {
    signal.throwIfAborted();
    if (v.choice === null) v.choice = await now();
    signal.throwIfAborted();
    await inspectControls(page, url, action, original, visit.detail?.review?.contexts !== undefined, embedded);
  };
  if (form) {
    check(!original.success && v.before.analyticsSelected === true);
    if (variant === "preference-off" || variant === "both-off") {
      check(original.preference && v.before.preferenceSelected === true);
      await touch("preference");
    }
    if (variant !== "preference-off") await touch("analytics");
    if (variant === "preview") return;
    await wait(1850, undefined, { signal });
    const { state } = await read();
    check(state.analyticsSelected === (variant === "preference-off") &&
      state.preferenceSelected === (variant === "preference-off" || variant === "both-off" ? false : v.before.preferenceSelected));
    signal.throwIfAborted();
    v.save = await now();
    await touch("save");
  } else {
    await touch(telemetry ? "telemetry" : "refuse");
  }
  // A disappearing dialog, chosen radio, success text or click alone is
  // insufficient. Require a transition in an independently read cookie too.
  for (let attempt = 0; attempt < 14; attempt++) {
    signal.throwIfAborted();
    const result = await inspectControls(page, url, "inspect", null, visit.detail?.review?.contexts !== undefined, embedded);
    const { state, source } = await read();
    visit.successMessage = !original.success && result.success;
    const ui = form ? visit.successMessage : embeddedRefusal(original.kind)
      ? result.kind === "none"
      : result.kind !== original.kind || visit.successMessage;
    if (ui && source && readbackMatches(variant, state, source) && (source !== "onetrust" || !form) &&
      (!form || variant === "both-off" ||
        variant === "preference-off" || v.before.preferenceSelected === null ||
        state.preference === v.before.preferenceSelected)) {
      visit.readback = source;
      if (visit.detail) visit.detail.confirmedMode = state.mode;
      v.confirmed = await now();
      return;
    }
    await wait(160, undefined, { signal });
  }
}

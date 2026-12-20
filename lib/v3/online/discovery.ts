/** Discovery uses rendered anchors only. Never guess a path, follow an
 * arbitrary frame, replay a credential or carry a query into another visit. */
import { partyKey } from "../../domain-utils";
import { check, oneOf } from "../journey/shape";
import { readOrigin } from "./protocol";

export const PURPOSES = ["entry", "notice", "web-notice", "settings", "opt-out", "related"] as const;
export type Purpose = typeof PURPOSES[number];
export const purpose = oneOf(...PURPOSES);

export function allowedLanding(requested: string, landed: string) {
  const from = new URL(readOrigin(requested));
  const to = new URL(readOrigin(landed));
  return partyKey(from.hostname) === partyKey(to.hostname) &&
    (from.protocol === "http:" || to.protocol === "https:") &&
    (from.hostname === to.hostname || from.hostname === "www." + to.hostname || to.hostname === "www." + from.hostname);
}

const unsafe = /(?:^|[\/_.-])(?:admin|auth|register|unsubscribe|token|oauth|account|settings-account|cart|pay|checkout|orders?|logout|signout|sign-in|signin|signup|log-in|login|delete|confirm|redirect|action|download|purchase|submit|donate|buy|cancel|reset|wp-admin|api|private|user|profile|remove|callback|tracking|verify|session|join|subscribe|out|go)(?:$|[\/_.-])/i;

/** Paths must resemble short public document names. In particular do not
 * retain high-entropy slugs, search parameters or opaque identifiers. */
export function publicPath(value: string) {
  if (value === "/") return true;
  if (!value.startsWith("/") || value.length > 256 || value.includes("//") || /%[0-7][0-9a-f]/i.test(value)) return false;
  try {
    const parts = decodeURIComponent(value).slice(1).replace(/\/$/, "").split("/");
    return parts.length <= 7 && parts.every(part =>
      /^[\p{L}][\p{L}\p{M}_-]{0,40}(?:\.html?|\.php|\.aspx?)?$/u.test(part) && !/[a-zA-Z]{22}/.test(part)) &&
      !unsafe.test(parts.join("/").replace(/opt-out/gi, "optout")) &&
      new URL(value, "https://example.org").pathname === value && !/[?#\\]/.test(value);
  } catch { return false; }
}

export function checkedPath(input: unknown) {
  check(typeof input === "string" && publicPath(input));
  return input;
}

// A locale may decorate a discovered public document. It never licenses
// another resource, hostname, query, account action or free-form redirect.
export function localeLanding(from: string, to: string) {
  if (from === to || !publicPath(from) || !publicPath(to) || from === "/" || to === "/") return false;
  const strip = (path: string) => path.replace(/^\/[a-z]{2}(?:-[A-Z][a-z]{3})?(?:-[A-Z]{2})?(?=\/)/, "");
  const a = strip(from), b = strip(to);
  return a === b && a !== "/" && (a !== from || b !== to);
}

export type Link = { href: string; label: string };
export type Target = { purpose: Purpose; path: string };

function rank(path: string, label: string, role: Purpose) {
  const slug = decodeURIComponent(path).toLowerCase().replace(/\.(?:html?|php|aspx?)\/?$/, "").replace(/[-_/]/g, " ").trim();
  const l = label.trim().replace(/\s+/g, " ").toLowerCase();
  const settings = /\b(?:cookie|consent|privacy) (?:preferences|settings|controls|choices|options|management|center|centre)$/.test(slug);
  const manage = /\b(?:manage (?:my )?cookies|cookie settings|cookie preferences|your privacy choices|paramètres des cookies|configuración de cookies|cookie einstellungen|gerenciar cookies|impostazioni cookie)\b/.test(l);
  const optOut = /\b(?:data preferences|analytics opt ?out|telemetry opt ?out|data choices|opt ?out of (?:telemetry|analytics))\b/.test(slug + " " + l);
  if (optOut) return role === "opt-out" ? 6 : 0;
  if (settings || manage) return role === "settings" ? (settings ? 6 : 5) : 0;
  if (role === "settings") {
    if (/\bcookies?(?: policy| notice)?$/.test(slug)) return 2;
  }
  if (role === "web-notice") {
    if (/\b(?:privacy (?:our )?(?:websites?|sites?)|(?:websites?|sites?) privacy)(?: notice| policy)?$/.test(slug)) return 6;
    if (/^(?:(?:our|[a-z]{2,18}) )?(?:websites?|website privacy (?:policy|notice))$/.test(l)) return 3;
  }
  if (role === "notice") {
    if (/\b(?:privacy(?: notice| policy| statement)?|datenschutz|confidentialité|privacidad|privacidade|informativa sulla privacy)$/.test(slug)) return 5;
    if (/\b(?:privacy|datenschutz|politique de confidentialité|privacidad|privacidade|informativa sulla privacy|polityka prywatności)\b/.test(l) ||
      /プライバシー|隐私|私隱|개인정보/.test(l)) return 4;
    if (/\bprivacy (?:websites?|sites?)$/.test(slug)) return 4;
  }
  if (role === "related") {
    if (/\b(?:pricing|plans|prices|subscriptions?|premium)$/.test(slug)) return 6;
    if (/\b(?:products?|services?) [a-z]{2,20}$/.test(slug)) return 5;
    if (/\b(?:features|products?|services?|news|blog|articles|shop|store|solutions|angebot|produkte|tarifs|produits|precios|productos)$/.test(slug)) return 4;
    if (/\b(?:about us|about|company|learn|research|help|support|faq|docs|contact)$/.test(slug)) return 3;
  }
  return 0;
}

export function chooseDocument(origin: string, links: readonly Link[], role: Purpose, visited: Set<string>) {
  let bestScore = 0;
  let best: Target | null = null;
  for (const { href, label } of links) {
    if (typeof href !== "string" || typeof label !== "string" || href.length > 512 || label.length > 120) continue;
    try {
      const u = new URL(href);
      if (u.origin !== origin || u.href !== origin + u.pathname || !publicPath(u.pathname) ||
        visited.has(u.pathname) || u.pathname === "/") continue;
      const score = rank(u.pathname, label, role);
      if (score > bestScore || (score === bestScore && best && u.pathname < best.path)) {
        bestScore = score;
        best = { purpose: role, path: u.pathname };
      }
    } catch { /* Not a public HTTP document. */ }
  }
  return best;
}

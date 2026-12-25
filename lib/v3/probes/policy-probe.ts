/**
 * Multilingual, iframe-aware privacy policy discovery & cross-check probe for
 * Site Behavior Lab v3.
 *
 * Link discovery covers more languages than the narrow passage rules below.
 * Entity names are checked separately against the text using catalog aliases.
 */

import { ambiguous } from "../policy-names";
import { sha256Hex } from "../../sha256";
import { entityPolicyAliasesV3 } from "../entity-catalog";
import type { PolicyClaimKindV3, PolicySummaryV3 } from "../schema";

export type PolicyLinkCandidateV3 = {
  href: string;
  text: string;
  fromIframe?: boolean;
};

const POLICY_HOSTING_DOMAINS = new Set([
  "termly.io",
  "iubenda.com",
  "privacypolicies.com",
  "termsfeed.com",
  "getterms.io",
  "enzuzo.com",
  "freeprivacypolicy.com"
]);

export const POLICY_PATH_RE =
  /\/(?:privacy(?:[-_]?(?:policy|notice|statement|center|centre))?|datenschutz(?:erkl(?:a|ae)rung|hinweise)?|confidentialite|politique[-_]de[-_]confidentialite|privacidad|politica[-_]de[-_]privacidad|privacidade|informativa[-_]privacy|privacybeleid|integritetspolicy|polityka[-_]prywatnosci|privacy-policy)(?:\/|\.[a-z0-9]+)?$/i;

export const POLICY_LINK_TEXT_RE =
  /(?:\bprivacy\s*(?:(?:&|and)\s*cookies?\s+)?(?:policy|notice|statement)\b|^privacy$|\bdatenschutz(?:erkl[äa]rung|hinweise)?\b|\bpolitique\s+de\s+confidentialit[ée](?![\p{L}\p{N}_])|\bconfidentialit[ée](?![\p{L}\p{N}_])|\bpol[íi]tica\s+de\s+privacidad\b|\baviso\s+de\s+privacidad\b|\binformativa\s+(?:sulla\s+)?privacy\b|\bprivacybeleid\b|\bpol[íi]tica\s+de\s+privacidade\b|\bintegritetspolicy\b|\bpolityka\s+prywatno[śs]ci\b|プライバシーポリシー|個人情報保護方針|隐私政策|隱私權政策|개인정보\s*처리방침)/iu;

/** Topic archives about privacy are not notices of the site's own practices. */
export function isPrivacyTopicPathV3(pathname: string) {
  return /\/(?:issues?|topics?|tags?|categor(?:y|ies))\/privacy(?:[-_](?:policy|notice|statement))?(?:\.html?)?\/?$/i.test(pathname);
}

/** Use explicit labels on links or on the destination, never mentions in the policy body. */
export function isPolicyGuideV3(label: string) {
  const text = label.trim().replace(/\s+/g, " ");
  return /\bhow to (?:write|draft|create|make) (?:a |your )?privacy (?:policy|notice|statement)\b/i.test(text) ||
    /\bprivacy (?:policy|notice|statement) (?:templates?|generators?|examples?|tutorials?)\b/i.test(text);
}

const MISSING_PAGE = /\b(?:404|not found|page (?:missing|unavailable)|page (?:could not|cannot) be found|page introuvable|seite nicht gefunden|página no encontrada)\b/i;

/** A redirect must establish the policy's identity again on the page actually read. */
export function isPolicyDestinationV3(
  page: { url: string; title: string; headings: readonly string[]; text: string },
  siteRegistrableDomain: string,
  registrableDomain: (host: string) => string
): boolean {
  const landed = new URL(page.url);
  if (landed.protocol !== "http:" && landed.protocol !== "https:") return false;
  if (isPrivacyTopicPathV3(landed.pathname)) return false;
  const reg = registrableDomain(landed.hostname).toLowerCase();
  if (reg !== siteRegistrableDomain && !POLICY_HOSTING_DOMAINS.has(reg)) return false;

  // Error templates can return 200 and include the normal site's policy link.
  const labels = [page.title, ...page.headings].map((s) => s.trim().replace(/\s+/g, " "));
  const opening = page.text.trimStart().slice(0, 256).split(/\r?\n/, 1)[0];
  if (labels.some((s) => MISSING_PAGE.test(s)) || MISSING_PAGE.test(opening)) return false;
  // A URL locates a candidate. Its document must identify itself. A plain
  // "Privacy" heading, a list of notices and a navigation link do not suffice.
  const directory = /\bprivacy (?:(?:policy|notice|statement) )?(?:cent(?:er|re)|hub|portal|dashboard|choices|preferences|policies|notices|index|directory)\b/i;
  // The opening text can be a navigation link and later headings can name
  // other documents. Require the title or first visible, unlinked heading.
  const primary = labels.slice(0, 2);
  if (primary.some(s => directory.test(s) || isPolicyGuideV3(s))) return false;
  // A generic title can sit above a region picker or a loading shell.
  // Ignore the title itself and inspect the opening of the rendered body.
  const lines = page.text.trim().slice(0, 4096).split(/\r?\n/)
    .map(line => line.trim().replace(/\s+/g, " ")).filter(line => line && !primary.includes(line));
  // Punctuation and a lone navigation label do not establish a body.
  // Some supported languages do not use spaces between words.
  const bodyText = /\p{L}[\s.,:/-]+\p{L}|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]{2}/u;
  if (!lines.some(line => bodyText.test(line))) return false;
  const picker = /(?:^|[.!?:]\s+)(?:please )?(?:select|choose|pick)\b.{0,65}\b(?:country|region|location|jurisdiction|state of residence|product|polic(?:y|ies)|notices?)\b/i;
  if ([...primary, ...lines.slice(0, 4)].some(line => picker.test(line) ||
    /^(?:please wait|(?:now )?loading\b|redirecting\b|(?:please )?enable javascript\b|coming soon\b)/i.test(line))) return false;
  // A list of links can be long enough to look like a complete policy.
  if (lines.length >= 3 && lines.filter(line =>
    line.length < 120 && /\bprivacy (?:notice|policy|statement)\b/i.test(line)).length > lines.length / 2) return false;
  return primary.some(label => !/^privacy$/i.test(label) &&
    (POLICY_LINK_TEXT_RE.test(label) || /\bprivacy (?:practices|terms)\b/i.test(label)));
}

// The wire format cannot express conditions, a sale-only promise, or merely
// recognizing a signal. Accept complete, direct statements in a small grammar.
// Other mentions of a topic can qualify or contradict a matching statement.
const COOKIE_TOPIC = /\bcookies?\b/i;
const CLAIM_RULES: readonly { kind: PolicyClaimKindV3; topic: RegExp; statements: RegExp[] }[] = [
  {
    kind: "no-cookies",
    topic: COOKIE_TOPIC,
    statements: [
      /^(?:we (?:do not|don['’]t|never) use|(?:this|our) (?:web)?site does not use) cookies(?: on this (?:web)?site)?$/i,
      /^wir verwenden keine cookies(?: auf dieser website)?$/i,
      /^nous n['’]utilisons pas de cookies$/i,
      /^no utilizamos cookies$/i
    ]
  },
  {
    kind: "no-third-party-cookies",
    topic: COOKIE_TOPIC,
    statements: [
      /^we (?:do not|don['’]t|never) use third[- ]party cookies(?: on this (?:web)?site)?$/i,
      /^wir verwenden keine drittanbieter[- ]cookies$/i,
      /^nous n['’]utilisons pas de cookies tiers$/i,
      /^no utilizamos cookies de terceros$/i
    ]
  },
  {
    kind: "no-selling-or-sharing",
    topic: /\b(?:sells?|selling|sold|sales?|shares?|shared|sharing|verkaufen|teilen|vendons|partageons|vendemos|compartimos)\b/i,
    statements: [
      /^we (?:do not|don['’]t|never) (?:sell or share|share or sell) (?:your )?personal (?:information|data)$/i,
      /^we neither sell nor share (?:your )?personal (?:information|data)$/i,
      /^wir verkaufen oder teilen keine personenbezogenen daten$/i,
      /^nous ne vendons ni ne partageons vos données personnelles$/i,
      /^no vendemos ni compartimos (?:su|tu) información personal$/i
    ]
  },
  {
    kind: "honors-gpc",
    topic: /\b(?:global privacy control|gpc)\b/i,
    statements: [
      /^we (?:also |fully )?(?:honou?r|respect) (?:the )?(?:global privacy control(?: \(gpc\))?|gpc)(?: (?:requests?|signals?)(?: (?:sent by|from) your browser)?)?$/i,
      /^global privacy control \(gpc\) signals are (?:honou?red|respected)$/i
    ]
  }
];

const restriction = /^(?:however|unless|except|this applies|but|only|if |this does not|outside |in (?:some|certain) |for (?:some|certain) |subject to|provided that|this (?:excludes|depends)|these (?:exclude|do not)|although|note that)\b/i;
// A jurisdiction, an example or a local exception can reverse the reading
// even when the sentence itself fits a supported form. Leave open questions
// for a reader. Never infer geographic scope from a page's chosen language.
const adjacent = /\b(?:unless|exceptions?|except|excluding|appl(?:y|ies) (?:only |just )?to|(?:only|solely) (?:for|in|on|when)|does not apply|do not apply|may not apply|residents? of|provided that|subject to|limited to|depending on|in certain (?:cases|regions|states)|for example|example (?:text|policy)|sample (?:text|policy)|prior policy|previous policy|formerly|no longer applies)\b/i;
export function qualified(sentences: string[], i: number) {
  const previous = (sentences[i - 1] ?? "").replace(/([.!?])["”]$/, "$1");
  const next = sentences[i + 1] ?? "";
  return restriction.test(next) || adjacent.test(previous) || adjacent.test(next) ||
    /(?:[:“"]$|^(?:for (?:users|visitors|residents)|(?:california|european|eu|us|u\.s\.) (?:residents|visitors|users))\b)/i.test(previous);
}

const FOLLOWING_QUALIFICATION =
  /^(?:however|but|except|unless|only|this applies|this does not|this is limited|we cannot|we no longer|allerdings|aber|jedoch|außer|cependant|mais|sauf|sin embargo|pero|excepto)\b/i;

function extractPassages(normalized: string, separateParagraphs: boolean, start = 0) {
  const sentences = normalized.split(separateParagraphs
    ? /(?<=[。！？])\s*|(?<=[.!?])\s+|\n+/
    : /(?<=[。！？])\s*|(?<=[.!?])\s+/);
  const matches = new Map<PolicyClaimKindV3, { quote: string; offset: number }>();
  const ambiguous = new Set<PolicyClaimKindV3>();
  let cursor = 0;
  for (const [index, sentence] of sentences.entries()) {
    const offset = normalized.indexOf(sentence, cursor);
    cursor = offset + sentence.length;
    // Never prefix-clip the supporting quote. A trailing fragment could end
    // just before a restriction, including at the document capture limit.
    const complete = sentence.length <= 220 && /[.!]$/.test(sentence);
    const text = complete ? sentence.slice(0, -1) : "";
    const rule = CLAIM_RULES.find((r) => r.statements.some((pattern) => pattern.test(text)));
    if (rule) {
      if (!matches.has(rule.kind)) matches.set(rule.kind, { quote: sentence, offset: start + offset });
      if (FOLLOWING_QUALIFICATION.test(sentences[index + 1] ?? "") || qualified(sentences, index)) {
        ambiguous.add(rule.kind);
      }
    } else {
      // A definition heading says nothing about whether a signal is honored.
      // Do not generalize this exception to other questions or to answers.
      if (/^what is (?:the )?(?:global privacy control(?: \(gpc\))?|gpc)\?$/i.test(sentence)) continue;
      for (const candidate of CLAIM_RULES) {
        if (candidate.topic.test(sentence)) ambiguous.add(candidate.kind);
      }
    }
  }
  const passages = Array.from(matches, ([kind, match]) => ({ kind, ...match }));
  return {
    claims: passages.filter(p => !ambiguous.has(p.kind)),
    review: passages.filter(p => ambiguous.has(p.kind))
  };
}

export function policyPassages(normalized: string, separateParagraphs = false) {
  return extractPassages(normalized, separateParagraphs).claims.map(({ kind, quote }) => ({ kind, quote }));
}

/** Select the highest-confidence privacy policy URL belonging to the site (or an approved policy host). */
export function selectPrivacyPolicyUrlV3(
  candidates: readonly PolicyLinkCandidateV3[],
  siteRegistrableDomain: string,
  registrableDomain: (host: string) => string,
  onOffSite?: () => void
): { url: string; fromIframe: boolean } | null {
  const siteReg = siteRegistrableDomain.toLowerCase();
  let best: { url: string; fromIframe: boolean; score: number } | null = null;

  for (const candidate of candidates) {
    let parsed: URL;
    try {
      parsed = new URL(candidate.href);
    } catch {
      continue;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") continue;
    const reg = registrableDomain(parsed.hostname).toLowerCase();
    const isSameSite = reg === siteReg;
    const isPolicyHost = POLICY_HOSTING_DOMAINS.has(reg);
    if (isPrivacyTopicPathV3(parsed.pathname) || isPolicyGuideV3(candidate.text)) continue;

    let score = 0;
    if (POLICY_PATH_RE.test(parsed.pathname)) score += 60;
    if (POLICY_LINK_TEXT_RE.test(candidate.text.trim())) score += 45;
    if (isSameSite) score += 15;
    if (!candidate.fromIframe) score += 5;
    if (score < 45) continue;
    if (!isSameSite && !isPolicyHost) {
      onOffSite?.();
      continue;
    }

    if (!best || score > best.score) {
      best = { url: parsed.toString(), fromIframe: Boolean(candidate.fromIframe), score };
    }
  }

  return best ? { url: best.url, fromIframe: best.fromIframe } : null;
}

/** Analyze extracted privacy policy text against observed tracking entities and checkable claims. */
export function analyzePolicyTextV3(input: {
  url: string;
  text: string;
  language?: string | null;
  fromIframe?: boolean;
  truncated?: boolean;
  observedEntities: readonly string[];
}): PolicySummaryV3 | null {
  const normalized = input.text.replace(/\s+/g, " ").trim();
  if (normalized.length < 400) return null;

  // A standalone heading from innerText is distinct from the first
  // paragraph. Preserve all other context, including possible qualifiers.
  const heading = /^\s*(privacy (?:policy|notice|statement))[ \t]*[\r\n]/i.exec(input.text);
  const body = heading ? normalized.slice(heading[1].length + 1) : normalized;
  const lowered = normalized.toLowerCase();
  const mentionedEntities: string[] = [];
  const unmentionedEntities: string[] = [];
  const uncertainEntities: string[] = [];

  for (const entity of [...new Set(input.observedEntities)].sort((a, b) => a.localeCompare(b))) {
    const aliases = entityPolicyAliasesV3(entity);
    const matches = aliases.filter(alias => policyAlias(lowered, alias) >= 0);
    if (matches.some(alias => !ambiguous(alias))) mentionedEntities.push(entity);
    else if (matches.length) uncertainEntities.push(entity);
    else unmentionedEntities.push(entity);
  }

  const truncated = Boolean(input.truncated);
  const { claims, review } = extractPassages(body, false, normalized.length - body.length);
  return {
    url: input.url,
    language: input.language ?? null,
    textLength: normalized.length,
    fromIframe: Boolean(input.fromIframe),
    ...(truncated ? { truncated: true } : {}),
    textSha256: sha256Hex(normalized),
    claims: truncated ? [] : claims,
    ...(!truncated && review.length ? { passagesForReview: review } : {}),
    nameMatching: "service-specific-v2",
    ...(uncertainEntities.length ? { uncertainEntities } : {}),
    mentionedEntities,
    // Keep the whole catalog-bounded result. Highlights and SARIF may
    // sample names, but the comparison needs the complete set.
    unmentionedEntities: truncated ? [] : unmentionedEntities
  };
}

/** A full catalog term with the same word boundaries in every viewer. */
export function policyAlias(lowered: string, alias: string) {
  const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, "i").exec(lowered)?.index ?? -1;
}

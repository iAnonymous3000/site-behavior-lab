import { partyKey } from "./domain-utils";
import type {
  PrivacyPolicyClaim,
  PrivacyPolicyClaimKind,
  PrivacyPolicySummary
} from "./types";

export type { PrivacyPolicyClaim, PrivacyPolicyClaimKind, PrivacyPolicySummary } from "./types";

/**
 * Privacy-policy cross-check: the pure decision layer.
 *
 * The scanner reads the site's own privacy policy (discovered from the scanned
 * page's links, fetched through the same SSRF-guarded browser context) and this
 * module compares the policy TEXT against the visit's observed EVIDENCE:
 *
 *   1. Checkable claims: conservative sentence-level matches for statements a
 *      scan can actually test ("we do not use third-party cookies", "we do not
 *      sell or share personal information", "we honor Global Privacy Control").
 *      Each claim stores the matched sentence so a reader can verify it in
 *      context.
 *   2. Disclosure gaps: observed tracking companies whose name (or a common
 *      alias, e.g. Facebook for Meta) never appears in the policy text.
 *
 * Deliberately humble: this is an automated text match, not a legal reading.
 * Claim patterns require an explicit first-person subject ("we do not sell...")
 * so a CCPA "Do Not Sell Or Share My Personal Information" opt-out LINK, which
 * implies the opposite, never matches as a claim. The findings layer phrases
 * every result as evidence to check against the quoted sentence, not a verdict.
 *
 * Pure (no fetch/DOM) so it unit-tests directly; the scanner supplies the link
 * candidates, the extracted policy text, and the observed tracking entities.
 */

export type PolicyLinkCandidate = {
  href: string;
  text: string;
};

const MAX_QUOTE_LENGTH = 200;
/**
 * The most unmentioned companies a policy read has stored, in every version
 * so far. A reader that finds exactly this many knows the read may have
 * stopped before checking every observed company (lib/report-findings.ts).
 * The live cap is defined from it until the cap itself changes.
 */
export const HISTORICAL_MAX_UNMENTIONED_ENTITIES = 12;
const MAX_UNMENTIONED_ENTITIES = HISTORICAL_MAX_UNMENTIONED_ENTITIES;
// Below this the "policy" is more likely an error page, interstitial, or bot
// block than a real policy; treat the fetch as failed rather than analyze it.
export const MIN_POLICY_TEXT_LENGTH = 500;
/**
 * Below this length a policy read may be the page shell rather than the
 * policy. The scanner withholds such a read when the page had not finished
 * loading, and the findings layer withholds the company-mention results of
 * any read this short from versions that did not check. Every read under
 * 3,000 characters examined was a shell or a hub: 688 for the USA TODAY
 * Network shell, 612 and 974 for Khan Academy's policy, which renders 27,886
 * characters. Reads of 3,000 to 5,000 include genuine short policies
 * (lbpost.com, nih.gov, irs.gov; lobste.rs's were its privacy tag page, a
 * list of stories), and 214 of 249 policy reads in the October news sweep
 * were over 10,000. A hub can be longer than this: see
 * privacyPolicyPageIsHub.
 */
export const POLICY_SHELL_SUSPECT_MAX_CHARS = 3_000;
/**
 * The most text the scanner reads from a policy, in characters. An HTML read
 * stops here without recording that it did; a PDF whose text runs past it is
 * not used at all. Readers import it from here, never from the scanner.
 */
export const MAX_POLICY_TEXT_CHARS = 400_000;
/**
 * Below this many characters of prose (policyProseCharacters) outside its
 * closed panels, a page that calls itself no policy and links to another of
 * the site's policy documents is a privacy hub (privacyPolicyPageIsHub).
 * Counted in prose sentences, not text length: a hub's own text is
 * navigation and link cards, and those run to tens of thousands of
 * characters when a mega menu sits in the page. Four hubs the committed
 * corpus read as policies carry 0 (the Guardian), 1,403 (Discover), 2,219
 * (Capital One) and 2,352 (Home Depot, 2,007 at a phone's width), and
 * Walgreens' privacy center 935 (894 at a phone's width) once its closed
 * panels are left out; the unlabeled pages that link to another policy
 * document and are not hubs carry 3,463 to 3,755 (EFF's privacy issue page,
 * from render to render) or more, and the policies among them 37,327
 * (Cleveland Clinic) and 50,424 (every USA TODAY Network page). The bound
 * sits just above the hubs, so it withholds as little as the evidence
 * allows. Through policy-text-cross-check@10 the closed panels counted too,
 * and Walgreens' privacy center measured 7,457, most of it in a consent
 * manager's preference center and two tabs the page does not show.
 */
export const POLICY_HUB_MAX_PROSE_CHARS = 3_000;

// Services that host other sites' privacy policies (consent/policy platforms).
// A policy link to one of these is still the SITE'S policy; any other off-site
// "Privacy Policy" link is attributed to someone else and must be skipped. The
// classic trap is the reCAPTCHA badge ("protected by reCAPTCHA and the Google
// Privacy Policy applies") or a Cloudflare challenge page linking Cloudflare's
// own policy: analyzing those would judge the site against another company's
// promises.
const POLICY_HOSTING_SERVICES = [
  "termly.io",
  "iubenda.com",
  "privacypolicies.com",
  "termsfeed.com",
  "getterms.io",
  "enzuzo.com",
  "freeprivacypolicy.com"
];

// A URL PATH segment that is itself a privacy-policy identifier. This is the
// strongest signal, and it is what separates the real policy from marketing
// pages: brave.com/privacy/browser/ (segment "privacy") is the policy, while
// brave.com/privacy-features/ (a product page) is not, even though its link
// text reads "Privacy features".
//
// Keep the vocabulary aligned with the bounded in-page candidate collector.
// The collector deliberately casts a broad net; this selector is the
// conservative second stage, so every localized form below is either an exact
// policy-shaped path segment or an explicit phrase that means policy/notice/
// statement. Bare mentions such as "why privacy matters" remain insufficient.
//
// Every stem the collector matches on must be answerable here. A stem the
// collector finds but this stage cannot score is worse than not collecting it
// at all: the run then reports "no discoverable policy link" as a property of
// the SITE when it is a limit of the instrument. The handoff guard in
// privacy-policy.test.ts derives its cases from the collector's declared
// POLICY_LINK_TERMS so the two halves cannot drift apart again.
//
// Two normalization notes for the localized forms: normalizePolicySignal
// strips combining marks, so an accented link label arrives here unaccented,
// but the Nordic "ae" ligature and the Turkish dotless i (ı) are separate
// letters that survive it and need their own alternatives.
const POLICY_PATH_SEGMENT =
  /^(?:privacy|privacy[-_]?(?:policy|notice|statement|centre|center)|datenschutz(?:erkl(?:a|ae)rung|hinweise?|richtlinie|bestimmungen)?|privacybeleid|privacyverklaring|gegevensbeschermingsbeleid|privacidad|(?:politica|politicas|aviso|declaracion)[-_](?:de[-_])?privacidad|confidentialite|(?:politique|charte|avis)[-_](?:de[-_])?confidentialite|politique[-_](?:de[-_])?protection[-_]des[-_]donnees|privacidade|(?:politica|politicas|aviso|declaracao)[-_](?:de[-_])?privacidade|politica[-_](?:de[-_])?protecao[-_]de[-_]dados|privatezza|informativa[-_](?:su[-_]|sulla[-_]|sulle[-_]|sui[-_])?(?:privacy|privatezza)|integritetspolicy|tietosuoja(?:seloste|kaytanto|lauseke|ilmoitus|periaatteet)?|personvern(?:erkl(?:ae|æ)ring|policy)?|persondatapolitik|privatlivspolitik|(?:politik[-_]om[-_]|beskyttelse[-_]af[-_])personoplysninger|(?:polityka|ochrona)[-_]prywatnosci|gizlilik(?:[-_](?:politikas[iı]|bildirimi|sozlesmesi))?|(?:ochrana|zasady[-_]ochrany)[-_]soukromi|adatvedelmi[-_](?:tajekoztato|nyilatkozat|szabalyzat|iranyelvek))(?:\.[a-z0-9]+)?$/;

const POLICY_TEXT_PATTERNS = [
  /\bprivacy\s+(?:policy|notice|statement)\b/,
  /^(?:politica|politicas|aviso|declaracion)\s+(?:de\s+)?privacidad$/,
  /^(?:politique|charte|avis)\s+(?:de\s+)?confidentialite$/,
  /^politique\s+(?:de\s+)?protection\s+des\s+donnees$/,
  /^datenschutz(?:erkl(?:a|ae)rung|hinweise?|richtlinie|bestimmungen)$/,
  /^(?:privacybeleid|privacyverklaring|gegevensbeschermingsbeleid)$/,
  /^(?:politica|politicas|aviso|declaracao)\s+(?:de\s+)?privacidade$/,
  /^politica\s+(?:de\s+)?protecao\s+de\s+dados$/,
  /^informativa\s+(?:su\s+|sulla\s+|sulle\s+|sui\s+)?(?:privacy|privatezza)$/,
  /^integritetspolicy$/,
  /^tietosuoja(?:seloste|kaytanto|lauseke|ilmoitus|periaatteet)$/,
  /^personvern(?:erkl(?:ae|æ)ring|policy)$/,
  /^(?:persondatapolitik|privatlivspolitik)$/,
  /^(?:politik\s+om|beskyttelse\s+af)\s+personoplysninger$/,
  /^(?:polityka|ochrona)\s+prywatnosci$/,
  /^gizlilik\s+(?:politikas[iı]|bildirimi|sozlesmesi)$/,
  /^(?:ochrana|zasady\s+ochrany)\s+soukromi$/,
  /^adatvedelmi\s+(?:tajekoztato|nyilatkozat|szabalyzat|iranyelvek)$/
];

const PRIVACY_TERM =
  /\b(?:privacy|privacidad|privacidade|privatezza|confidentialite|datenschutz|privacybeleid|privacyverklaring|gegevensbescherming|integritetspolicy|tietosuoja|personvern|personoplysninger|privatlivspolitik|persondatapolitik|prywatnosci|gizlilik|soukromi|adatvedelmi)\b/;

// Privacy-adjacent pages that are NOT the policy: product/marketing ("privacy
// features", "privacy principles/promise"), changelogs ("privacy updates"),
// campaigns ("privacy day/month"), and blog/news posts. Without this, a
// "Privacy features" link outscores the real /privacy/ policy whose link text
// does not contain the word "privacy". Kept deliberately narrow to avoid
// excluding a genuine policy that happens to sit at an unusual path.
const NON_POLICY_PRIVACY_PAGE =
  /privacy[-_ ]?(feature|update|day|month|week|matter|blog|news|tip|principle|promise|commitment|glossary)/;

const NON_POLICY_LOCALIZED_LINK =
  /\b(?:consejos?|preferencias?|opciones?|configuracion|centro|guia|modelo|como redactar)\b|\b(?:fonctionnalites?|preferences?|choix|parametres?|conseils?|guide|centre)\b|\b(?:einstellungen|tipps?|ratgeber|beispiel|was gehort)\b|\b(?:voorbeeld|voorkeuren|tips?|centrum|handleiding)\b|\b(?:preferencias?|opcoes|configuracoes|dicas|modelo|guia)\b/;

/**
 * Whether a policy document URL can still be attributed to the scanned site.
 * Keep this gate shared by link selection and the scanner's post-navigation
 * checks: redirects and client-side navigation must not turn an eligible link
 * into another organization's policy after selection.
 */
export function isAllowedPrivacyPolicyUrl(url: string | URL, firstPartyHostname: string): boolean {
  let parsed: URL;
  try {
    parsed = typeof url === "string" ? new URL(url) : url;
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;

  const linkParty = partyKey(parsed.hostname);
  return linkParty === partyKey(firstPartyHostname) || POLICY_HOSTING_SERVICES.includes(linkParty);
}

type ScoredPolicyLink = {
  url: URL;
  segments: string[];
  score: number;
};

/**
 * Pick the most plausible privacy-policy URL from a page's links. The decision
 * is driven primarily by the URL PATH (a segment that IS a privacy-policy id),
 * then by link text explicitly naming a policy; a bare "privacy" mention is too
 * weak on its own. Only same-site links (same registrable domain) and known
 * policy-hosting services qualify: an arbitrary off-site "Privacy Policy" link
 * is some other company's policy, and misattributing it is worse than skipping.
 *
 * A policy-labeled link that leads back to the site root or to the scanned page
 * itself is not a policy document either (see pointsAtNonPolicyPage), so it is
 * never picked, and a lower-ranked real candidate can win instead of it.
 */
export function pickPrivacyPolicyLink(
  links: PolicyLinkCandidate[],
  firstPartyHostname: string,
  scannedPageUrl: string
): string | null {
  const scannedPage = policyPageLocation(scannedPageUrl);
  let best: { url: string; score: number; depth: number } | null = null;

  for (const candidate of scorePrivacyPolicyLinks(links, firstPartyHostname)) {
    if (pointsAtNonPolicyPage({ hostname: candidate.url.hostname, segments: candidate.segments }, scannedPage)) continue;
    // Break ties toward the most canonical policy: the shallowest path (e.g.
    // /privacy/ over /privacy/website/), then the shorter URL.
    const depth = candidate.segments.length;
    if (!best || candidate.score > best.score || (candidate.score === best.score && depth < best.depth)) {
      best = { url: candidate.url.href, score: candidate.score, depth };
    }
  }

  return best?.url ?? null;
}

/**
 * Whether the page offers any link that qualifies as a privacy-policy link,
 * before the root and self-link filter pickPrivacyPolicyLink applies.
 *
 * The two answer different questions on purpose. A page whose only "Privacy
 * Statement" link points at "/" or at "#" DOES offer a policy link; the scanner
 * just cannot follow it to a policy document. Deciding the probe's outcome from
 * the filtered pick would publish "the page offers no discoverable policy link",
 * a property of the site, for what is a limit of the instrument. The scanner
 * gates the policy visit on this answer, and a probe whose filtered pick comes
 * back empty then fails through the policy-visit capture loss instead.
 */
export function offersPrivacyPolicyLink(links: PolicyLinkCandidate[], firstPartyHostname: string): boolean {
  return scorePrivacyPolicyLinks(links, firstPartyHostname).length > 0;
}

function scorePrivacyPolicyLinks(links: PolicyLinkCandidate[], firstPartyHostname: string): ScoredPolicyLink[] {
  const firstParty = partyKey(firstPartyHostname);
  const scored: ScoredPolicyLink[] = [];

  for (const link of links) {
    let parsed: URL;
    try {
      parsed = new URL(link.href);
    } catch {
      continue;
    }
    if (!isAllowedPrivacyPolicyUrl(parsed, firstPartyHostname)) continue;

    const linkParty = partyKey(parsed.hostname);
    const sameParty = linkParty === firstParty;

    const text = normalizePolicySignal(link.text.trim());
    const segments = normalizedPolicyPathSegments(parsed.pathname);
    if (!segments) continue;
    const path = segments.join("/");

    // Marketing/changelog/opt-out pages are never the policy, regardless of the
    // word "privacy" appearing in the text or path.
    if (
      NON_POLICY_PRIVACY_PAGE.test(path) ||
      NON_POLICY_PRIVACY_PAGE.test(text) ||
      (NON_POLICY_LOCALIZED_LINK.test(text) && !/^privacy cent(?:re|er)$/.test(text))
    ) {
      continue;
    }
    if (
      /do not sell|cookie (?:settings|preferences)|opt[- ]out|your privacy choices/.test(text) ||
      /no vender|preferencias de privacidad|opciones de privacidad|configuracion de cookies/.test(text) ||
      /preferences de confidentialite|choix de confidentialite|parametres des cookies/.test(text) ||
      /datenschutzeinstellungen|cookie[- ]einstellungen/.test(text) ||
      /privacyvoorkeuren|cookie[- ]instellingen/.test(text) ||
      /preferencias de privacidade|opcoes de privacidade|configuracoes de cookies/.test(text)
    ) {
      continue;
    }

    const hasPolicyPath = hasPolicyPathSegment(segments);
    const hasPolicyText = POLICY_TEXT_PATTERNS.some((pattern) => pattern.test(text));

    let score = 0;
    if (hasPolicyPath) score += 5;
    if (hasPolicyText) score += 4;
    if (PRIVACY_TERM.test(text)) score += 1;
    // Require a strong signal: a policy-shaped path or an explicit "privacy
    // policy/notice/statement" in the text. A bare "privacy" mention (a "Global
    // Privacy Control" explainer, a "privacy features" teaser) never qualifies.
    if (score < 4) continue;
    if (sameParty) score += 2;

    scored.push({ url: parsed, segments, score });
  }

  return scored;
}

type PolicyPageLocation = {
  hostname: string;
  segments: string[];
};

function policyPageLocation(url: string | URL): PolicyPageLocation | null {
  let parsed: URL;
  try {
    parsed = typeof url === "string" ? new URL(url) : url;
  } catch {
    return null;
  }
  const segments = normalizedPolicyPathSegments(parsed.pathname);
  return segments ? { hostname: parsed.hostname, segments } : null;
}

function hasPolicyPathSegment(segments: readonly string[]): boolean {
  return segments.some((segment) => POLICY_PATH_SEGMENT.test(segment));
}

/**
 * A URL with no policy-shaped path segment that is the site root, or the
 * scanned page itself, is not a policy document, whatever the link that led
 * there said. "Privacy Statement" pointing at "/" and a script-driven
 * "Privacy Policy" link whose href is "#" both resolve to such a URL, and
 * reading that page as the policy published a homepage or a product page as
 * "the site's privacy policy" (committed bing.com reports store the homepage).
 *
 * Only the path is compared: stored URLs are scrubbed to origin and path, so a
 * query string cannot tell a reader which document was read. A path that does
 * carry a policy segment stays eligible even when it is the scanned page, so
 * scanning a policy page directly still reads that policy.
 *
 * Shared by link selection and the scanner's post-navigation check, like
 * isAllowedPrivacyPolicyUrl, so a redirect cannot land where selection would
 * never have gone.
 */
function pointsAtNonPolicyPage(target: PolicyPageLocation, scannedPage: PolicyPageLocation | null): boolean {
  if (hasPolicyPathSegment(target.segments)) return false;
  if (target.segments.length === 0) return true;
  return (
    scannedPage !== null &&
    target.hostname === scannedPage.hostname &&
    target.segments.length === scannedPage.segments.length &&
    target.segments.every((segment, index) => segment === scannedPage.segments[index])
  );
}

// The policy phrases the link selector scores, unanchored so they can be found
// inside a title, a heading, or running text. The localized forms are anchored
// for link labels, where the whole label must be the phrase; inside a document
// they are one phrase among many.
const POLICY_PHRASES_IN_DOCUMENT = POLICY_TEXT_PATTERNS.map(
  (pattern) =>
    new RegExp(`(?<![a-z0-9])(?:${pattern.source.replace(/^\^/, "").replace(/\$$/, "")})(?![a-z0-9])`)
);

// A title or top-level heading announcing a missing page or an error. A site
// that answers a dead policy link with its "not found" template and status 200
// (a soft 404) wraps it in the same chrome, footer and "Privacy Policy" link
// text as every other page, so only the page's own announcement says it is not
// the document the link promised. Templates word it many ways: before these
// alternatives, "Sorry, we can't find that page", "This page isn't available",
// "Page missing" and "Oops, something went wrong" were each read as the
// policy. Only the title and h1 elements are read, so an announcement made
// only in an h2 or in running text is out of reach here.
const NOT_FOUND_ANNOUNCEMENT = new RegExp(
  [
    "(?<![a-z0-9])404(?![a-z0-9])",
    "\\bnot found\\b",
    "\\b(?:could not|couldn't|cannot|can't|can not) be found\\b",
    // First person or a named page: a help widget's "Can't find what you're
    // looking for?" heading can sit on a real policy page.
    "\\b(?:we|i) (?:could not|couldn't|cannot|can't|can not)(?: seem to)? find\\b",
    "\\b(?:could not|couldn't|cannot|can't|can not)(?: seem to)? find (?:the|this|that|your) page\\b",
    "\\b(?:(?:does not|doesn't)(?: seem to)?|no longer) exists?\\b",
    "\\b(?:isn't|is not|is no longer) available\\b",
    "\\bpage (?:unavailable|missing|has (?:been )?moved)\\b",
    "\\bsomething went wrong\\b",
    "\\bpagina no encontrada\\b",
    "\\bpage (?:introuvable|non trouvee)\\b",
    "\\bseite nicht gefunden\\b",
    "\\bpagina niet gevonden\\b",
    "\\bpagina nao encontrada\\b",
    "\\bpagina non trovata\\b"
  ].join("|")
);

function labelNamesPrivacyPolicy(label: string): boolean {
  const normalized = normalizePolicySignal(label);
  if (NON_POLICY_PRIVACY_PAGE.test(normalized)) return false;
  return PRIVACY_TERM.test(normalized) || POLICY_PHRASES_IN_DOCUMENT.some((pattern) => pattern.test(normalized));
}

/**
 * Whether the document a policy link actually led to can be read as the site's
 * privacy policy. A 2xx status, a same-party URL and enough text were all the
 * probe used to require, so a policy link that redirected to the homepage, or
 * a soft 404 served with status 200 at /privacy-policy, was read, stored and
 * published as "the site's privacy policy", and every tracking company absent
 * from that homepage text was reported as missing from the policy.
 *
 * The landed document must pass every check below; any failure means the probe
 * read nothing it can attribute to the policy.
 *   1. The landed URL is not somewhere selection refuses to go (the site root,
 *      or the scanned page itself, without a policy path segment).
 *   2. A link whose path named a policy did not end at a path that names none.
 *   3. Neither the title nor any top-level heading announces a missing page
 *      or an error.
 *   4. The title or a heading names privacy, or the text names a privacy
 *      policy, notice or statement in one of the languages the selector reads.
 *
 * Deliberately no guess about client-rendered pages that have not finished
 * painting: any fixed render wait has that edge, and a heuristic here would
 * reject real policies on timing alone.
 */
export function privacyPolicyDocumentQualifies(input: {
  selectedUrl: string;
  landedUrl: string;
  scannedPageUrl: string;
  title: string;
  headings: readonly string[];
  text: string;
}): boolean {
  const selected = policyPageLocation(input.selectedUrl);
  const landed = policyPageLocation(input.landedUrl);
  if (!selected || !landed) return false;
  if (pointsAtNonPolicyPage(landed, policyPageLocation(input.scannedPageUrl))) return false;
  if (hasPolicyPathSegment(selected.segments) && !hasPolicyPathSegment(landed.segments)) return false;

  const labels = [input.title, ...input.headings];
  if (labels.some((label) => NOT_FOUND_ANNOUNCEMENT.test(normalizePolicySignal(label)))) return false;
  if (labels.some(labelNamesPrivacyPolicy)) return true;
  const text = normalizePolicySignal(input.text);
  return POLICY_PHRASES_IN_DOCUMENT.some((pattern) => pattern.test(text));
}

// A title or h1 word that names the page as a document of its own: "Privacy
// & Cookie Policy", "Privacy Notices and Choices", "Privacy and Terms".
const POLICY_DOCUMENT_WORD = /\b(?:polic(?:y|ies)|notices?|statements?|terms|practices)\b/;

function labelNamesPolicyDocument(label: string): boolean {
  const normalized = normalizePolicySignal(label);
  return POLICY_DOCUMENT_WORD.test(normalized) || POLICY_PHRASES_IN_DOCUMENT.some((pattern) => pattern.test(normalized));
}

/**
 * Characters of running prose in a page's text: sentences of 10 to 120
 * words and at most 600 characters that end in sentence punctuation, at least
 * half of whose words begin in lowercase. Menus, mega menus and link cards
 * are runs of capitalized labels without sentence punctuation, so they count
 * for nothing whether shown or hidden; a policy's text counts whether shown
 * or folded into a collapsed section. The hub rule leaves out a page's closed
 * panels, its unopened dialogs and unselected tabs, before measuring
 * (privacyPolicyPageIsHub). Words are Latin-script words, so a page in a
 * script without them measures zero.
 */
export function policyProseCharacters(text: string): number {
  let total = 0;
  for (const part of text.replace(/\s+/g, " ").trim().split(/(?<=[.!?])\s+/)) {
    const sentence = part.trim();
    if (sentence.length > 600 || !/[.!?]["')\]]?$/.test(sentence)) continue;
    const words = sentence.split(" ").filter((word) => /[a-z]/i.test(word));
    if (words.length < 10 || words.length > 120) continue;
    const lowercase = words.filter((word) => /^[("'“]?[a-z]/.test(word)).length;
    if (lowercase * 2 < words.length) continue;
    total += sentence.length;
  }
  return total;
}

/**
 * Whether policyProseCharacters can judge a page's text: at least half of its
 * letters, counted in code points, are Latin script. The prose measure counts
 * only Latin-script words, so a policy written in another script measures
 * almost nothing however long it is, and when its title is in a language the
 * label check does not read, two of the hub conditions hold by construction.
 * naver.com's 34,003-character Korean policy ("개인정보 처리방침") measured 444
 * characters of prose in a reference render and links to a notice about the
 * policy, so the hub rule as first written withheld it where
 * policy-text-cross-check@9 had read it.
 * A page outside this scope is never judged a hub, which is how every earlier
 * cross-check read every page. A page with no letters is in scope.
 */
function policyProseMeasureApplies(text: string): boolean {
  const letters = text.replace(/\P{L}+/gu, "");
  const latinLetters = letters.replace(/\P{Script=Latin}+/gu, "");
  return codePointCount(latinLetters) * 2 >= codePointCount(letters);
}

// Every UTF-16 unit but a low surrogate starts a code point.
function codePointCount(value: string): number {
  let count = 0;
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit < 0xdc00 || unit > 0xdfff) count += 1;
  }
  return count;
}

/**
 * Whether a page the policy link led to is a privacy hub: a landing page
 * whose site keeps its policy on another page it links to. Reading a hub as
 * the policy published every tracker its navigation never names as one the
 * policy does not name: theguardian.com's link reaches /info/privacy, link
 * cards around no prose at all, and a report's policy card listed The Trade
 * Desk, LiveRamp, Criteo and Comscore among the companies the policy does
 * not name, all four named at /help/privacy-policy. Five such hubs account
 * for 60 committed reports, 52 of them showing an omission card; this
 * recognizes all five.
 *
 * All three must hold:
 *   1. Neither the title nor any h1 names the page as a policy, notice,
 *      statement, terms or practices ("Privacy", "Privacy Center", "Privacy
 *      Protections"). Many real policies are titled with only the site's
 *      name, so this alone is not enough.
 *   2. Its text outside its closed panels carries less than
 *      POLICY_HUB_MAX_PROSE_CHARS of prose. A closed panel is a dialog the
 *      page has not opened or a tab panel it has not selected (the collector
 *      reads the browser's own answer to whether either renders): content
 *      the page shows over itself or in place of what it shows, not its own
 *      text folded in place, so a collapsed section still counts.
 *      walgreens.com's privacy center keeps most of its prose in a consent
 *      manager's preference center and two tabs it does not show, and
 *      policy-text-cross-check@10, which measured the whole text, read it as
 *      the policy. When that text was not read in full, or holds no letter,
 *      the whole text is measured, as @10 measured it.
 *   3. It links to another document the selector would read as the site's
 *      policy: a link into the page itself, or to its selected or landed URL
 *      in any query, case or scheme or on its www host, does not count.
 * Only a page whose measured text is mostly Latin script is judged at all
 * (policyProseMeasureApplies), since the prose measure reads no other script:
 * a hub written in another script is read as the policy, as every earlier
 * cross-check read it. Both that scope and the scheme and www rule in 3 were
 * added before policy-text-cross-check@10 was first published, after the rule
 * withheld naver.com's Korean policy.
 * Each condition alone is what keeps some real policy read: 1 the short
 * policies that link to a state notice (python.org, nhbr.com, lifezette.com),
 * 2 the policies titled with only the site's name that link to one (every
 * USA TODAY Network page, Cleveland Clinic), 3 the short ones titled that way
 * (cdapress.com, dailyinterlake.com). A short policy titled only "Privacy"
 * that links to a page beneath it, such as a cookie notice, would be
 * withheld; no page in the corpus has that shape. So would a policy titled
 * with only the site's name that links to another policy document and keeps
 * all but the bound's worth of its prose in unselected tabs or unopened
 * dialogs; none of the reference pages does. Leaving out everything the
 * browser does not render instead withheld a real policy: at a phone's
 * width Cleveland Clinic's collapses into sections that render 195 of its
 * 37,327 characters of prose. What the hub links to is not read in its
 * place: Home Depot's hub links first to a 7,810-character summary, not its
 * 71,987-character statement.
 */
export function privacyPolicyPageIsHub(input: {
  selectedUrl: string;
  landedUrl: string;
  title: string;
  headings: readonly string[];
  text: string;
  textWithoutClosedPanels: string | null;
  links: readonly PolicyLinkCandidate[];
  firstPartyHostname: string;
}): boolean {
  if ([input.title, ...input.headings].some(labelNamesPolicyDocument)) return false;
  const measured = hubMeasuredText(input.text, input.textWithoutClosedPanels);
  if (!policyProseMeasureApplies(measured)) return false;
  if (policyProseCharacters(measured) >= POLICY_HUB_MAX_PROSE_CHARS) return false;
  const readDocuments = new Set([policyDocumentIdentity(input.selectedUrl), policyDocumentIdentity(input.landedUrl)]);
  const elsewhere = input.links.filter((link) => {
    const identity = policyDocumentIdentity(link.href);
    return identity !== null && !readDocuments.has(identity);
  });
  return pickPrivacyPolicyLink(elsewhere, input.firstPartyHostname, input.landedUrl) !== null;
}

/**
 * The text the hub rule measures: the page's text without its closed panels,
 * or its whole text when that read is missing (not read in full) or holds no
 * letter at all, which is a page whose every word sits in a panel it has not
 * opened rather than one that shows link cards. The whole text is what
 * policy-text-cross-check@10 measured.
 */
function hubMeasuredText(text: string, textWithoutClosedPanels: string | null): string {
  return textWithoutClosedPanels !== null && /\p{L}/u.test(textWithoutClosedPanels) ? textWithoutClosedPanels : text;
}

/**
 * Host and path without a trailing slash, case folded, with the scheme and a
 * leading "www." left out: one document. A footer link to the page itself
 * over http, or on the www host of a page served without it, is the same
 * document, not another policy the page links to.
 */
function policyDocumentIdentity(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  return `${parsed.host.replace(/^www\./i, "")}${parsed.pathname.replace(/\/+$/, "") || "/"}`.toLowerCase();
}

// A first-person subject followed by a negation, e.g. "we do not", "we never",
// "our website will not". Required for every claim so third-party boilerplate
// and opt-out link labels ("Do Not Sell My Personal Information") never match.
const FIRST_PERSON_NEGATION =
  /\b(?:we|our (?:web)?site|this (?:web)?site)\s+(?:currently\s+)?(?:do(?:es)?\s+not|don'?t|doesn'?t|never|will\s+not|won'?t)\b/;

type NoSellingOrSharingClaimScope = "blanket" | "qualified" | "not-checkable";

const NO_TRANSFER_BRIDGE_WORDS = new Set([
  "and",
  "any",
  "collect",
  "currently",
  "disclose",
  "ever",
  "exchange",
  "in",
  "knowingly",
  "lease",
  "license",
  "nor",
  "or",
  "otherwise",
  "rent",
  "share",
  "trade",
  "transfer",
  "use",
  "way"
]);

const NO_TRANSFER_GOVERNED_WORDS = new Set([
  ...NO_TRANSFER_BRIDGE_WORDS,
  "address",
  "data",
  "email",
  "information",
  "it",
  "other",
  "party",
  "parties",
  "personal",
  "provided",
  "sell",
  "selling",
  "sells",
  "shares",
  "sharing",
  "them",
  "third",
  "to",
  "with",
  "your"
]);

/**
 * Classify a combined no-selling-or-sharing sentence before it is allowed to
 * become a checkable blanket claim.
 *
 * A scanner observation cannot contradict a promise limited to children,
 * knowing conduct, a particular kind of consideration, or the current moment.
 * Nor can this sentence matcher safely summarize an adversarial/contradictory
 * clause such as "we do not sell for money, but sharing may be a sale." Those
 * statements can still be meaningful legal disclosures; they are simply not
 * the blanket factual promise represented by `no-selling-or-sharing`.
 */
function noSellingOrSharingClaimScope(sentence: string): NoSellingOrSharingClaimScope {
  const lower = normalizePolicySignal(sentence);
  const negation = FIRST_PERSON_NEGATION.exec(lower);
  if (!negation) return "not-checkable";

  const governedClause = lower
    .slice(negation.index + negation[0].length)
    .split(/[.!?]/, 1)[0] ?? "";
  if (/[;:]/.test(governedClause)) return "not-checkable";
  const sale = /\b(?:sell|sells|selling)\b/.exec(governedClause);
  const sharing = /\b(?:share|shares|sharing)\b/.exec(governedClause);
  if (!sale || !sharing) return "not-checkable";
  const personalData = /\b(?:personal|your)\s+(?:information|data)\b/.exec(governedClause);
  if (!personalData) return "not-checkable";

  // Both transfer verbs must live in the same direct action phrase governed by
  // this ONE negation. Sell-only/share-only wording cannot populate a combined
  // field, and a second subject or second negation cannot be borrowed to make
  // two separate promises look like one.
  const firstActionIndex = Math.min(sale.index, sharing.index);
  const lastActionEnd = Math.max(sale.index + sale[0].length, sharing.index + sharing[0].length);
  const transferScopeEnd = Math.max(lastActionEnd, personalData.index + personalData[0].length);
  if (!/\b(?:or|nor)\b/.test(governedClause.slice(0, transferScopeEnd))) return "not-checkable";
  const bridge = governedClause.slice(0, firstActionIndex);
  if (bridge.length > 120 || /\b(?:but|however|although|though|while|whereas|yet)\b|[.;:]/.test(bridge)) {
    return "not-checkable";
  }
  const bridgeWords = bridge.match(/[a-z]+/g) ?? [];
  if (bridgeWords.some((word) => !NO_TRANSFER_BRIDGE_WORDS.has(word))) return "not-checkable";
  const governedWords = governedClause.slice(0, lastActionEnd).match(/[a-z]+/g) ?? [];
  if (governedWords.some((word) => !NO_TRANSFER_GOVERNED_WORDS.has(word))) return "not-checkable";

  // A sentence with a second, contrasting clause is not safely reducible to
  // its first negative clause, even when the narrowing words appear later.
  if (/\b(?:but|however|although|though|while|whereas|yet)\b/.test(lower)) return "not-checkable";
  if (
    /\b(?:may|might|can|could)\s+(?:still\s+|also\s+)?(?:sell|share)\b/.test(lower) ||
    /\b(?:sale|sharing)\b[^.!?]{0,60}\b(?:considered|deemed|constitute|qualif(?:y|ies))\b/.test(lower)
  ) {
    return "not-checkable";
  }

  // These terms narrow the population, state of mind, time, data category, or
  // form of value covered by the promise. Treat the sentence as qualified
  // rather than publishing it as "the policy says personal information is not
  // sold or shared."
  if (
    /\bknowingly\b/.test(lower) ||
    /\b(?:minor|child|children)(?:s|'s)?\b|\bunder\s+(?:the\s+age\s+of\s+)?\d{1,2}\b/.test(lower) ||
    /\b(?:currently|at (?:this|the present) time|for now|today|to date)\b/.test(lower) ||
    /\b(?:monetary|financial)\s+(?:gain|consideration|compensation|payment|benefit|value)\b|\bfor money\b|\bin exchange for\b/.test(lower) ||
    /\b(?:except|unless|other than|only|certain|specific|sensitive)\b/.test(lower) ||
    /\bwithout\s+(?:your|the user's|the users')\s+(?:consent|permission)\b/.test(lower) ||
    /\b(?:as defined (?:by|under|in)|as (?:that|those|the) terms? (?:is|are) defined|within the meaning of|pursuant to|for purposes of)\b/.test(lower) ||
    /\bunder\s+(?:applicable|state|federal|california|consumer|privacy|data protection)[^.!?]{0,40}\blaws?\b/.test(lower)
  ) {
    return "qualified";
  }

  return "blanket";
}

/**
 * The claim kinds the report actually compares against observed evidence.
 *
 * `honors-gpc` is deliberately absent and must stay absent: honoring GPC means
 * not selling or sharing data, which request counts cannot observe, so no
 * count-based comparison may contradict it. It is still extracted and still
 * stored in the policy summary; it simply never participates in a check.
 *
 * This list is the single source of truth for "checkable". It used to exist
 * only implicitly, as the set of kinds the findings board happened to write a
 * comparison for, while the predicate below answered the same question its own
 * way and included `honors-gpc`. The two disagreed, so a policy whose only
 * match was a GPC claim published "no checked statement contradicted" and
 * "1 checkable statement matched" after running zero comparisons.
 */
export const COMPARED_POLICY_CLAIM_KINDS: readonly PrivacyPolicyClaimKind[] = [
  "no-third-party-cookies",
  "no-cookies",
  "no-selling-or-sharing"
];

/**
 * Revalidate stored claims at render time as well as extraction time. Public
 * archives can contain claims produced by an older detector revision; a
 * qualified historical quote must not keep driving a current contradiction
 * card merely because its old wire enum is still valid.
 *
 * "Checkable" means exactly "this scan will compare it against evidence", so a
 * kind the board never compares is not checkable, however well-formed its
 * quote is.
 */
export function isCurrentlyCheckablePolicyClaim(claim: PrivacyPolicyClaim): boolean {
  if (!COMPARED_POLICY_CLAIM_KINDS.includes(claim.kind)) return false;
  // A capped quote may have lost a qualifier after its retained prefix.
  if (claim.quote.trimEnd().endsWith("...")) return false;
  if (claim.kind === "no-cookies" || claim.kind === "no-third-party-cookies") {
    return blanketCookieClaimKind(claim.quote) === claim.kind;
  }
  // Older detectors stored local negations inside conditions. Require the
  // entire retained sentence to express the promise before testing it.
  const sentence = normalizePolicySignal(claim.quote);
  return noSellingOrSharingClaimScope(sentence) === "blanket" &&
    /^(?:we|our (?:web)?site|this (?:web)?site) (?:do(?:es)? not|don't|doesn't|never|will not|won't) (?:rent, )?(?:sell,? (?:or|nor|and) share|share,? (?:or|nor|and) sell) (?:your )?personal (?:data|information)(?: with anyone)?[.!]?$/.test(sentence);
}

/**
 * Whether a stored policy summary's URL is the site root. The probe accepts
 * whatever same-party document the policy link lands on, so a link that
 * redirects home, or a "Privacy Statement" link to "/", records the homepage
 * as the policy (committed bing.com reports store https://www.bing.com/ over
 * homepage text). A root path is not a policy document, so the reader treats
 * the cross-check as not established. Deliberately this narrow: a redacted
 * path such as "/{seg}" hides a real segment and is not the root (it usually
 * hides a real policy), and a root path with a query string can address a
 * real policy page. An unparseable URL is not evidence of anything.
 */
export function policyUrlIsSiteRoot(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return (
    (parsed.protocol === "http:" || parsed.protocol === "https:") &&
    parsed.pathname === "/" &&
    parsed.search === ""
  );
}

/** Only direct, unqualified denials support a cookie contradiction. A negation
 * elsewhere in the sentence must never govern a positive cookie statement. */
function blanketCookieClaimKind(sentence: string): "no-cookies" | "no-third-party-cookies" | null {
  const lower = normalizePolicySignal(sentence).trim();
  const active = /^(?:we|our (?:web)?site|this (?:web)?site)\s+(?:do(?:es)? not|don't|doesn't|never|will not|won't)\s+(?:use|set|place|serve|allow|store)\s+(?:any\s+)?(third[-\s]party\s+)?cookies(?:\s+on this (?:web)?site)?(?:\s+at all)?[.!]?$/;
  const passive = /^no (third[-\s]party\s+)?cookies\s+are\s+(?:used|set|placed|stored)(?:\s+on this (?:web)?site)?(?:\s+at all)?[.!]?$/;
  const match = active.exec(lower) ?? passive.exec(lower);
  return match ? (match[1] ? "no-third-party-cookies" : "no-cookies") : null;
}

/** Extract checkable claims from the policy text, one per kind, with the matched sentence as the quote. */
export function extractPolicyClaims(policyText: string): PrivacyPolicyClaim[] {
  const claims = new Map<PrivacyPolicyClaim["kind"], string>();

  for (const sentence of splitSentences(policyText)) {
    const lower = sentence.toLowerCase();
    const negated = FIRST_PERSON_NEGATION.test(lower);

    const cookieKind = blanketCookieClaimKind(sentence);
    if (cookieKind && !claims.has(cookieKind)) claims.set(cookieKind, sentence);

    if (!claims.has("no-selling-or-sharing") && noSellingOrSharingClaimScope(sentence) === "blanket") {
      claims.set("no-selling-or-sharing", sentence);
    }

    // A positive "we honor GPC" claim must contain NO negation at all: "We do
    // not honor Global Privacy Control" contains both the term and the verb,
    // and a first-person pattern alone misses subjects like "our systems".
    // A skipped real claim only means one less extracted statement; a negated
    // sentence extracted as support would invert the policy's meaning.
    if (!claims.has("honors-gpc") && !negated && /\bglobal privacy control\b/.test(lower) &&
      /\b(?:honor|respect|recogni[sz]|treat|comply|process)\w*\b/.test(lower) &&
      !/\b(?:not|never|no|don'?t|doesn'?t|won'?t|cannot|can'?t|unable)\b/.test(lower)) {
      claims.set("honors-gpc", sentence);
    }
  }

  return Array.from(claims.entries()).map(([kind, quote]) => ({ kind, quote: truncateQuote(quote) }));
}

// Common alternate names a policy might use for a catalogued entity. Matching
// is deliberately generous here: a false "mentioned" only reduces flagging,
// while an entity is reported unmentioned only when no alias appears at all.
//
// Keyed by the catalog's exact entity string. A key replaces the exact-name
// fallback, so each list must still match the catalog name itself. Without a
// key, a multi-word catalog name is the only spelling that counts: "Twilio
// Segment", "Yahoo Advertising" and "Equativ" are names vendor lists rarely
// write, and a policy naming "Segment.io", "Yahoo" or "Smart AdServer" was
// published as never naming the company.
//
// Only reviewed trade names and domains belong here, never an ordinary word:
// "clarity" made "for clarity, ..." count as naming Microsoft, and "segment"
// is a word real policies use in its plain sense. privacy-policy.test.ts holds
// the list of known collisions and checks every key against the catalog.
export const ENTITY_ALIASES: Readonly<Record<string, readonly string[]>> = {
  Comscore: ["comscore", "scorecardresearch"],
  VWO: ["vwo", "visual website optimizer"],
  Meta: ["facebook", "instagram"],
  X: ["twitter", "x corp"],
  Google: ["google", "doubleclick", "youtube"],
  Microsoft: ["microsoft", "bing"],
  "Microsoft Clarity": ["microsoft clarity", "clarity.ms"],
  "Amazon Ads": ["amazon"],
  "Oracle Advertising": ["oracle", "bluekai"],
  Adobe: ["adobe"],
  LinkedIn: ["linkedin"],
  TikTok: ["tiktok", "bytedance"],
  "Yahoo Advertising": ["yahoo", "verizon media"],
  "The Trade Desk": ["trade desk", "tradedesk"],
  "Twilio Segment": ["twilio", "segment.io", "segment.com"],
  DoubleVerify: ["doubleverify"],
  Equativ: ["equativ", "smart adserver", "smartadserver"],
  Magnite: ["magnite", "rubicon project", "rubiconproject", "telaria"]
};

/**
 * Company names that are also ordinary words cannot go in the case-insensitive
 * alias table: "meta" matches "meta tags", a bare "x" matches everything. But a
 * policy that names "Meta Platforms" or a mid-sentence capitalized "Meta" HAS
 * named the company, and publishing "Meta is never named in the privacy policy
 * text" over it is a false accusation. The costs are asymmetric: an over-match
 * merely withholds an accusation, an under-match invents one, so these patterns
 * lean toward matching.
 */
export const ENTITY_NAME_PATTERNS: Readonly<Record<string, readonly RegExp[]>> = {
  Meta: [/\bmeta\s+platforms?\b/i, /\bmeta\s+pixel\b/i, /\bMeta\b(?!\s*(?:tag|data|description|element))/],
  X: [/\bX\b(?!\s*[),.]?\s*(?:axis|ray))/],
  // The product's own "Clarity by Microsoft" wording. A bare "Clarity" cannot
  // be told apart from a sentence that opens "Clarity, ..." or "For clarity".
  "Microsoft Clarity": [/\bClarity\s+(?:by|from)\s+Microsoft\b/],
  // "Double Verify" spelled apart, capitalized as a name: a lowercase "we
  // double verify your email" is an ordinary verb phrase.
  DoubleVerify: [/\bDouble\s+Verify\b/]
};

export function policyEntityAliases(entity: string): readonly string[] {
  return Object.hasOwn(ENTITY_ALIASES, entity) ? ENTITY_ALIASES[entity] : [entity.toLowerCase()];
}

/** Split observed tracking entities into those the policy names and those it never mentions. */
export function classifyEntityMentions(
  policyText: string,
  entities: string[]
): { mentioned: string[]; unmentioned: string[] } {
  // The PDF reader separates text items with spaces, and HTML can have
  // several whitespace characters between two rendered words. Normalize
  // for alias lookup only. Keep the source for quotes and length checks.
  const lower = policyText.replace(/\s+/g, " ").toLowerCase();
  const mentioned: string[] = [];
  const unmentioned: string[] = [];

  for (const entity of entities) {
    const aliases = policyEntityAliases(entity);
    const found =
      aliases.some((alias) => new RegExp(`\\b${escapeRegExp(alias)}\\b`, "i").test(lower)) ||
      // Case-sensitive patterns run against the original text: they exist for
      // names the lowercased alias pass cannot safely test.
      (Object.hasOwn(ENTITY_NAME_PATTERNS, entity) && ENTITY_NAME_PATTERNS[entity].some((pattern) => pattern.test(policyText)));
    (found ? mentioned : unmentioned).push(entity);
  }

  return { mentioned, unmentioned };
}

/**
 * Build the stored summary from the fetched policy text and the visit's
 * observed tracking entities. Returns null when the text is too short to be a
 * real policy (error page, bot block), so no claims are made from a bad fetch.
 */
export function buildPrivacyPolicySummary(input: {
  url: string;
  policyText: string;
  trackingEntities: string[];
}): PrivacyPolicySummary | null {
  const text = input.policyText.trim();
  if (text.length < MIN_POLICY_TEXT_LENGTH) return null;

  const { mentioned, unmentioned } = classifyEntityMentions(text, input.trackingEntities);

  return {
    url: input.url,
    claims: extractPolicyClaims(text),
    mentionedEntities: mentioned,
    unmentionedEntities: unmentioned.slice(0, MAX_UNMENTIONED_ENTITIES),
    policyTextLength: text.length
  };
}

function splitSentences(text: string): string[] {
  return text
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+|\n+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length >= 12 && sentence.length <= 600);
}

function truncateQuote(sentence: string): string {
  if (sentence.length <= MAX_QUOTE_LENGTH) return sentence;
  return `${sentence.slice(0, MAX_QUOTE_LENGTH - 3).trimEnd()}...`;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizePolicySignal(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[’‘]/g, "'")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function normalizedPolicyPathSegments(pathname: string): string[] | null {
  const segments: string[] = [];
  for (const rawSegment of pathname.split("/").filter(Boolean)) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(rawSegment);
    } catch {
      return null;
    }
    // Decode only after splitting and reject delimiters introduced by escapes:
    // `%2Fprivacy` is one path segment, not a synthetic strong `privacy`
    // segment, and must not gain policy status through decoding.
    if (/[\\/]/.test(decoded)) return null;
    segments.push(normalizePolicySignal(decoded));
  }
  return segments;
}

import { sha256BytesHex } from "../../sha256";
import { check, distinct, list, object, oneOf, optional, text, bool } from "../journey/shape";
import { analyzePolicyTextV3, policyPassages } from "../probes/policy-probe";
import { ambiguous, noticeNames, services } from "./notice-names";
import type { Detail } from "./record";

const topics = {
  analytics: /\b(?:analytics|audience measurement|statistiques|estadísticas|analyse cookies)\b/i,
  advertising: /\b(?:advertising|advertisers|marketing|targeted ads|publicité|werbung|publicidad)(?![\p{L}\p{N}_])/iu,
  choices: /\b(?:consent|opt[ -]out|reject all|withdraw|manage cookies|einwilligung|consentement)\b/i,
  gpc: /\b(?:global privacy control|GPC)\b/i,
  dnt: /\b(?:do not track|DNT)\b/i,
  telemetry: /\b(?:telemetry|diagnostic data|usage data|first.party analytics|glean)\b/i,
  payments: /\b(?:payment processors?|fraud prevention|stripe)\b/i,
  retention: /\b(?:retention|retain|how long we keep)\b/i,
  sharing: /\b(?:sell|share|sharing|third parties)\b/i
};
export const topic = oneOf(...Object.keys(topics) as (keyof typeof topics)[]);
// Only closed vocabulary and an exact optional site subject. A product
// name, a topic hit or an incomplete sentence is never a commitment.
const dntAds = /^if ["“]?do not track["”]? is (?:set|enabled) before (?:a device|you) (?:visits?|access(?:es)?) (our (?:site|website)|[a-z]{2,30}\.[a-z]{2,12}), third-party conversion tracking and retargeting tools (?:won['’]t|will not) load (?:on the website|on our (?:site|website))[.!]$/i;
const fourth = {
  "gpc-ads": /^we (?:will not|do not|don['’]t) load (?:third-party )?(?:advertising|retargeting|conversion tracking) (?:tags|pixels|scripts|tools) (?:if|when) (?:you enable|your browser sends) (?:a |the )?(?:global privacy control(?: \(gpc\))?|gpc)(?: signal)?[.!]$/i,
  "no-google-analytics": /^(?:we (?:do not|don['’]t) use google analytics(?: (?:on|for) (?:this|our) (?:site|website))?|(?:this|our) (?:site|website) does not use google analytics)[.!]$/i,
  "government-analytics": /^we (?:use|participate in) (?:the )?(?:federal (?:government['’]s )?)?digital analytics program(?: \(dap\))?(?: (?:to (?:measure|analy[sz]e) (?:site|website) traffic|for (?:website |web )?analytics))?[.!]$/i,
  "no-ad-tools": /^we (?:do not|don['’]t) (?:use|load) (?:any )?third-party (?:advertising|retargeting) (?:tags|pixels|scripts|tools)(?: on (?:this|our) (?:website|site))?[.!]$/i,
  "no-analytics-sharing": /^we (?:do not|don['’]t) share (?:any )?(?:web |website )?analytics data with third parties[.!]$/i
};
export const fourthKinds = Object.keys(fourth);
const extension = {
  ...fourth,
  "dnt-ads": /^(?:we (?:do not|will not) load (?:third-party )?(?:conversion tracking|retargeting|advertising) (?:tools|pixels|tags) (?:if|when) (?:you enable|your browser sends) (?:a )?do not track(?: signal)?)[.!]$/i,
  "consent-before-tracking": /^we (?:will not|do not|don['’]t) (?:load|use|activate) (?:any )?(?:analytics|advertising|marketing|tracking) (?:cookies|scripts|tags|pixels|tools) (?:until you (?:give (?:your )?consent|agree|opt in)|without (?:your )?(?:prior )?consent)[.!]$/i,
  "choice-stop": /^if you (?:opt out of|disable|decline|reject) (?:analytics|performance) cookies, we (?:will not|won['’]t|no longer) (?:use|load|set) (?:analytics cookies|analytics scripts|google analytics)[.!]$/i,
  "gpc-sale": /^we (?:treat|recognize) (?:a |the )?(?:global privacy control(?: \(gpc\))?|gpc)(?: signal)? as (?:a|an) (?:request to opt out|opt-out request)(?: of (?:the )?sale(?: or sharing)? of (?:your )?personal (?:information|data))?[.!]$/i,
  "analytics-use": /^we use (?:a variety of )?(?:google analytics(?: 4| 360)?|third-party (?:web )?tools) (?:for (?:web )?analytics|to (?:measure|analy[sz]e|understand) (?:website traffic|how (?:visitors|you) use (?:this|our) (?:site|website)))[.!]$/i,
  "ad-use": /^we (?:also )?use (?:third-party )?(?:tools|cookies|pixels|services) (?:to (?:help )?(?:deliver|provide|display) (?:targeted )?advertising|for (?:targeted )?advertising(?: purposes)?)[.!]$/i,
  "retention": /^we (?:retain|keep|store) (?:your )?(?:personal (?:information|data)|analytics data|usage data) for (?:up to |no longer than )?(?:[1-9]\d{0,2} (?:days|months|years)|as long as (?:necessary|needed))[.!]$/i
};
export const newKinds = Object.keys(extension);
export const CLAIM_LIMIT = 7 + newKinds.length;
const extra = {
  ...extension,
  "analytics-consent": /^we (?:will )?(?:only (?:use|set|place) (?:analytics|analytical) cookies|only collect analytics (?:information|data)(?: and set analytics cookies)?|(?:use|set|place) (?:analytics|analytical) cookies only) (?:with (?:your )?consent|after (?:you give|we receive) (?:your )?consent|if you (?:agree|consent))[.!]$/i,
  "dnt-metrics": /^we (?:do not|will not) (?:track (?:you|visitors)|use analytics cookies) (?:when|if) (?:you (?:send|enable)|your browser sends) (?:a )?do not track(?: signal)?[.!]$/i,
  "telemetry-opt-out": /^(?:if you (?:still )?want to opt[ -]out of (?:first-party analytics|telemetry) you can do so below|you can opt[ -]out of (?:first-party analytics|telemetry))[.!]$/i
};
export const claimKind = oneOf("analytics-consent", "dnt-metrics", "telemetry-opt-out", "no-cookies",
  "no-third-party-cookies", "no-selling-or-sharing", "honors-gpc", ...newKinds as (keyof typeof extension)[]);
type Statement = { kind: ReturnType<typeof claimKind>; quote: string };

// A reference to a named section only applies to the tools in that
// section. A company name is allowed only if it matches the site itself.
const scopedDnt = /^(?:in addition, )?if (?:you (?:have )?configured your browser to send|your browser sends|you send) (?:a )?["“]?do not track["”]?(?: signal)?(?: when (?:accessing|visiting) our websites?)?, (we|[a-z]{2,24}) (?:will not|do not) (?:use|utilize) (?:any of )?the tools (?:described|listed) in (?:the )?(?:metrics|analytics) section[.!]$/i;
const restriction = /^(?:however|unless|except|this applies|but|only|if |this does not|outside |in (?:some|certain) |for (?:some|certain) |subject to|provided that|this (?:excludes|depends)|these (?:exclude|do not)|although|note that)\b/i;
// A jurisdiction, an example or a local exception can reverse the reading
// even when the sentence itself fits a supported form. Leave open questions
// for a reader. Never infer geographic scope from a page's chosen language.
const adjacent = /\b(?:unless|exceptions?|except|excluding|appl(?:y|ies) (?:only |just )?to|(?:only|solely) (?:for|in|on|when)|does not apply|do not apply|may not apply|residents? of|provided that|subject to|limited to|depending on|in certain (?:cases|regions|states)|for example|example (?:text|policy)|sample (?:text|policy)|prior policy|previous policy|formerly|no longer applies)\b/i;
function qualified(sentences: string[], i: number) {
  const previous = (sentences[i - 1] ?? "").replace(/([.!?])["”]$/, "$1");
  const next = sentences[i + 1] ?? "";
  return restriction.test(next) || adjacent.test(previous) || adjacent.test(next) ||
    /(?:[:“"]$|^(?:for (?:users|visitors|residents)|(?:california|european|eu|us|u\.s\.) (?:residents|visitors|users))\b)/i.test(previous);
}

export function subjectMatches(quote: string, domain: string) {
  const name = dntAds.exec(quote)?.[1].toLowerCase();
  if (name && !name.startsWith("our ")) return name === domain;
  const actor = scopedDnt.exec(quote)?.[1].toLowerCase();
  return !actor || actor === "we" || actor === domain.split(".")[0];
}

function matches(source: string, domain?: string, extended = true, latest = true): Statement[] {
  const result: Statement[] = [];
  // Reuse the scanner's limited assertion grammar, including its qualifier
  // and ambiguity rules. Never reproduce arbitrary prose from a web page.
  const sentences = source.split(/(?<=[。！？])\s*|(?<=[.!?])\s+|(?<=[.!?][”"])\s+|\n+/);
  for (const item of policyPassages(source, true)) {
    const i = sentences.indexOf(item.quote);
    if (i >= 0 && i === sentences.lastIndexOf(item.quote) && !qualified(sentences, i)) {
      result.push({ kind: claimKind(item.kind), quote: item.quote });
    }
  }
  for (const [key, re] of Object.entries(extra)) {
    if ((!extended && newKinds.includes(key)) || (!latest && fourthKinds.includes(key))) continue;
    const candidates = sentences.flatMap((s, i) => s.length <= 220 &&
      (re.test(s) || (key === "dnt-metrics" && scopedDnt.test(s) || key === "dnt-ads" && dntAds.test(s)) &&
        (domain === undefined || subjectMatches(s, domain))) ? [i] : []);
    if (candidates.length === 1) {
      const i = candidates[0];
      if (!qualified(sentences, i)) result.push({ kind: claimKind(key), quote: sentences[i] });
    }
  }
  return result;
}

function readQuote(input: unknown) {
  const statement = object({ kind: claimKind, quote: text(/^[^\u0000-\u001f\u007f]{6,220}$/) })(input);
  // Recheck quotes on import without trusting the label or general prose.
  check(matches(statement.quote).some(s => s.kind === statement.kind && s.quote === statement.quote));
  return statement;
}

export const readNotice = object({
  sha256: text(/^[a-f0-9]{64}$/), truncated: bool,
  topics: list(topic, Object.keys(topics).length), statements: list(readQuote, CLAIM_LIMIT),
  mentioned: optional(list(oneOf(...services), services.length)), identified: bool
});
export type Notice = ReturnType<typeof readNotice>;

// Only unambiguous labeled dates. The clock on a document is not a
// retrieval timestamp. Conflicting labels stay unknown.
export function statedDate(source: string) {
  const found = [...source.matchAll(/(?:^|\n)(?:last )?(updated|effective)(?: on| date)?[: \t]+(\d{4}-\d{2}-\d{2}|[a-z]{3,9} \d{1,2}, \d{4})\.?(?=\n|$)/gi)];
  if (found.length !== 1) return null;
  const [, label, raw] = found[0];
  const months = "january february march april may june july august september october november december".split(" ");
  const [m, d, y] = raw.toLowerCase().replace(",", "").split(" ");
  const index = months.findIndex(name => m === name || name.slice(0,3) === m);
  const day = index < 0 ? raw : y + "-" + String(index + 1).padStart(2, "0") + "-" + d.padStart(2, "0");
  if (!/^(?:19|20)\d\d-\d\d-\d\d$/.test(day) || !Number.isFinite(Date.parse(day)) ||
    new Date(day).toISOString().slice(0,10) !== day) return null;
  return { label: label.toLowerCase() === "updated" ? "updated" as const : "effective" as const, day };
}

const hash = (s: string) => sha256BytesHex(new TextEncoder().encode(s));
type Section = Detail["clauses"][number]["section"];
function sectionOf(text: string): Section {
  if (/\bmetrics\b/i.test(text)) return "metrics";
  if (topics.telemetry.test(text)) return "telemetry";
  if (topics.analytics.test(text)) return "analytics";
  if (topics.advertising.test(text)) return "advertising";
  if (/\bcookies?\b/i.test(text)) return "cookies";
  if (topics.choices.test(text)) return "choices";
  return /\bprivacy\b/i.test(text) ? "privacy" : "general";
}

// Preserve paragraph breaks. An adjacent heading or footer link must not
// become the beginning of a privacy statement.
export const normalizeNotice = (value: string) => value.replace(/\r/g, "").split(/\n[ \t]*\n/)
  .map(block => block.replace(/\s+/g, " ").trim()).filter(Boolean).join("\n");

export function inspectNotice(body: string, truncated: boolean, identified = false,
  extra?: { domain: string; blocks: string[]; detail: Detail }): Notice {
  const rendered = normalizeNotice(body);
  const blocks = extra?.blocks.map(normalizeNotice).filter(Boolean) ?? [];
  const source = [rendered, ...blocks].join("\n");
  const statements = truncated ? [] : matches(source, extra?.domain ?? "", !!extra?.detail.review,
    extra?.detail.review?.contexts !== undefined);
  if (extra) {
    if (extra.detail.review) extra.detail.review.date = identified && !truncated ? statedDate(source) : null;
    extra.detail.disclosures = blocks.length;
    extra.detail.clauses = statements.map(({ kind, quote }) => {
      const block = !rendered.includes(quote) && blocks.find(s => s.includes(quote));
      const context = (block || rendered).split("\n").find(line => line.includes(quote)) || quote;
      return { kind, location: block ? "disclosure" : "rendered", section: sectionOf(quote) === "general" ?
        sectionOf(context) : sectionOf(quote), sha256: hash(context) };
    });
  }
  distinct(statements.map(s => s.kind));
  const review = extra?.detail.review;
  if (review) review.names = identified && !truncated ? noticeNames(source) : [];
  const mentioned = !identified || truncated ? null : review ?
    review.names.filter(hit => !ambiguous(hit.alias)).map(hit => hit.name) : analyzePolicyTextV3({
    text: source, url: "", observedEntities: services
  })?.mentionedEntities ?? null;
  return {
    identified, mentioned,
    sha256: hash(source), truncated,
    topics: (Object.keys(topics) as (keyof typeof topics)[]).filter(k => topics[k].test(source)), statements
  };
}

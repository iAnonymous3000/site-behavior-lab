import { sha256BytesHex } from "../../sha256";
import { check, distinct, list, object, oneOf, optional, text, bool } from "../journey/shape";
import { analyzePolicyTextV3, policyPassages } from "../probes/policy-probe";
import { GLOBAL_ENTITY_CATALOG_V3 } from "../entity-catalog";
import { isTrackingServiceCategoryV3 } from "../schema";
import type { Detail } from "./record";

const services = GLOBAL_ENTITY_CATALOG_V3.filter(item => isTrackingServiceCategoryV3(item.category)).map(item => item.entity);

const topics = {
  analytics: /\b(?:analytics|audience measurement|statistiques|estadísticas|analyse cookies)\b/i,
  advertising: /\b(?:advertising|advertisers|marketing|targeted ads|publicité|werbung|publicidad)\b/i,
  choices: /\b(?:consent|opt[ -]out|reject all|withdraw|manage cookies|einwilligung|consentement)\b/i,
  gpc: /\b(?:global privacy control|GPC)\b/i,
  dnt: /\b(?:do not track|DNT)\b/i,
  telemetry: /\b(?:telemetry|diagnostic data|usage data|first.party analytics|glean)\b/i,
  payments: /\b(?:payment processors?|fraud prevention|stripe)\b/i,
  retention: /\b(?:retention|retain|how long we keep)\b/i,
  sharing: /\b(?:sell|share|sharing|third parties)\b/i
};
export const topic = oneOf(...Object.keys(topics) as (keyof typeof topics)[]);
const extra = {
  "analytics-consent": /^we (?:will )?(?:only (?:use|set|place) (?:analytics|analytical) cookies|only collect analytics (?:information|data)(?: and set analytics cookies)?|(?:use|set|place) (?:analytics|analytical) cookies only) (?:with (?:your )?consent|after (?:you give|we receive) (?:your )?consent|if you (?:agree|consent))[.!]$/i,
  "dnt-metrics": /^we (?:do not|will not) (?:track (?:you|visitors)|use analytics cookies) (?:when|if) (?:you (?:send|enable)|your browser sends) (?:a )?do not track(?: signal)?[.!]$/i,
  "telemetry-opt-out": /^(?:if you (?:still )?want to opt[ -]out of (?:first-party analytics|telemetry) you can do so below|you can opt[ -]out of (?:first-party analytics|telemetry))[.!]$/i
};
export const claimKind = oneOf("analytics-consent", "dnt-metrics", "telemetry-opt-out", "no-cookies",
  "no-third-party-cookies", "no-selling-or-sharing", "honors-gpc");
type Statement = { kind: ReturnType<typeof claimKind>; quote: string };

// A reference to a named section only applies to the tools in that
// section. A company name is allowed only if it matches the site itself.
const scopedDnt = /^(?:in addition, )?if (?:you (?:have )?configured your browser to send|your browser sends|you send) (?:a )?["“]?do not track["”]?(?: signal)?(?: when (?:accessing|visiting) our websites?)?, (we|[a-z]{2,24}) (?:will not|do not) (?:use|utilize) (?:any of )?the tools (?:described|listed) in (?:the )?(?:metrics|analytics) section[.!]$/i;
const restriction = /^(?:however|unless|except|this applies|but|only|if |this does not|outside |in (?:some|certain) |for (?:some|certain) |subject to|provided that|this (?:excludes|depends)|these (?:exclude|do not)|although|note that)\b/i;
export function subjectMatches(quote: string, domain: string) {
  const actor = scopedDnt.exec(quote)?.[1].toLowerCase();
  return !actor || actor === "we" || actor === domain.split(".")[0];
}

function matches(source: string, domain?: string): Statement[] {
  const result: Statement[] = [];
  // Reuse the scanner's limited assertion grammar, including its qualifier
  // and ambiguity rules. Never reproduce arbitrary prose from a web page.
  for (const item of policyPassages(source, true)) result.push({ kind: claimKind(item.kind), quote: item.quote });
  const sentences = source.split(/(?<=[.!?])\s+|\n+/);
  for (const [key, re] of Object.entries(extra)) {
    const candidates = sentences.flatMap((s, i) => s.length <= 220 &&
      (re.test(s) || key === "dnt-metrics" && scopedDnt.test(s) && (domain === undefined || subjectMatches(s, domain))) ? [i] : []);
    if (candidates.length === 1) {
      const i = candidates[0];
      const previous = sentences[i - 1] ?? "";
      if (!restriction.test(sentences[i + 1] ?? "") &&
        !/(?:\b(?:unless|except|only in|only for|applies only|does not apply|residents? of|provided that)\b|[:“"]$)/i.test(previous)) {
        result.push({ kind: claimKind(key), quote: sentences[i] });
      }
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
  topics: list(topic, Object.keys(topics).length), statements: list(readQuote, 7),
  mentioned: optional(list(oneOf(...services), services.length)), identified: bool
});
export type Notice = ReturnType<typeof readNotice>;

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

export function inspectNotice(body: string, truncated: boolean, identified = false,
  extra?: { domain: string; blocks: string[]; detail: Detail }): Notice {
  // Preserve paragraph breaks. An adjacent heading or footer link must not
  // become the beginning of a privacy statement.
  const normalize = (value: string) => value.replace(/\r/g, "").split(/\n[ \t]*\n/)
    .map(block => block.replace(/\s+/g, " ").trim()).filter(Boolean).join("\n");
  const rendered = normalize(body);
  const blocks = extra?.blocks.map(normalize).filter(Boolean) ?? [];
  const source = [rendered, ...blocks].join("\n");
  const statements = truncated ? [] : matches(source, extra?.domain ?? "");
  if (extra) {
    extra.detail.disclosures = blocks.length;
    extra.detail.clauses = statements.map(({ kind, quote }) => {
      const block = !rendered.includes(quote) && blocks.find(s => s.includes(quote));
      const context = block || rendered.split("\n").find(line => line.includes(quote)) || quote;
      return { kind, location: block ? "disclosure" : "rendered", section: sectionOf(quote) === "general" ?
        sectionOf(context) : sectionOf(quote), sha256: hash(context) };
    });
  }
  distinct(statements.map(s => s.kind));
  const mentioned = !identified || truncated ? null : analyzePolicyTextV3({
    text: source, url: "", observedEntities: services
  })?.mentionedEntities ?? null;
  return {
    identified, mentioned,
    sha256: hash(source), truncated,
    topics: (Object.keys(topics) as (keyof typeof topics)[]).filter(k => topics[k].test(source)), statements
  };
}

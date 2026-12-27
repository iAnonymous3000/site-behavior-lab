import { sha256BytesHex } from "../../sha256";
import { check, distinct, list, number, object, oneOf, optional, text, bool } from "../journey/shape";
import { analyzePolicyTextV3, policyPassages, qualified } from "../probes/policy-probe";
import { documentQualifier, nearbyQualifier } from "../probes/policy-scope";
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
const dntAds = /^if ["“]?do not track["”]? is (?:set|enabled) before (?:a device|you) (?:visits?|access(?:es)?) (our (?:site|website)|[a-z]{2,30}\.[a-z]{2,12}), third-party conversion tracking and retargeting tools (?:won['’]t|will not) load on (?:the|our) (?:site|website)[.!]$/i;
const fourth = {
  "gpc-ads": /^we (?:will not|do not|don['’]t) load (?:third-party )?(?:advertising|retargeting|conversion tracking) (?:tags|pixels|scripts|tools) (?:if|when) (?:you enable|your browser sends) (?:a |the )?(?:global privacy control(?: \(gpc\))?|gpc)(?: signal)?[.!]$/i,
  "no-google-analytics": /^(?:we (?:do not|don['’]t) use google analytics(?: (?:on|for) (?:this|our) (?:site|website))?|(?:this|our) (?:site|website) does not use google analytics)[.!]$/i,
  "government-analytics": /^we (?:use|participate in) (?:the )?(?:federal (?:government['’]s )?)?digital analytics program(?: \(dap\))?(?: (?:to (?:measure|analy[sz]e) (?:site|website) traffic|for (?:website |web )?analytics))?[.!]$/i,
  "no-ad-tools": /^we (?:do not|don['’]t) (?:use|load) (?:any )?third-party (?:advertising|retargeting) (?:tags|pixels|scripts|tools)(?: on (?:this|our) (?:website|site))?[.!]$/i,
  "no-analytics-sharing": /^we (?:do not|don['’]t) share (?:any )?(?:web |website )?analytics data with third parties[.!]$/i
};
export const fourthKinds = Object.keys(fourth);
export const analyticsPurpose = /^(?:we use|(?:this|our) (?:website|site) uses) google analytics(?: 4| 360)? to measure visits to (?:this|our) (?:website|site)[.!]$/i;
const eighth = {
  "google-analytics-use": /^(?:we use|(?:this|our) (?:website|site) uses) google analytics(?: 4| 360)?(?: on (?:this|our) (?:website|site))?[.!]$/i,
  "tag-manager-use": /^(?:we use|(?:this|our) (?:website|site) uses) google tag manager(?: \(gtm\))?(?: to manage (?:website |our )?tags)?[.!]$/i,
  "no-tag-manager": /^(?:we (?:do not|don['’]t) use|(?:this|our) (?:website|site) does not use) google tag manager(?: \(gtm\))?[.!]$/i,
  "dnt-unsupported": /^(?:we|(?:this|our) (?:site|website)) (?:currently )?(?:do not|don['’]t|does not) (?:currently )?(?:respond to|honou?r|recognize) (?:browser |web browser )?["“]?do not track["”]?(?: \(dnt\))? (?:signals|requests)[.!]$/i
};
export const eighthKinds = Object.keys(eighth);
// Only complete sentences with a fixed subject, condition and object.
// The value of a field, cookie or exception is never copied into a quote.
const tenth = {
  "ga-expiry": /^the _ga cookie (?:expires (?:within|in at most)|lasts (?:at most|no more than)) [1-9]\d{0,2} days[.!]$/i,
  "ga-field": /^we (?:do not|never) send (?:the |your )?page (?:titles?|urls?|locations?) to google analytics(?: 4)?[.!]$/i,
  "ga-refusal": /^we (?:do not|never) send (?:events|page views) to google analytics(?: 4)? after you (?:reject|decline|disable) analytics cookies[.!]$/i,
  "ga-consent": /^we (?:do not|never) send (?:events|page views) to google analytics(?: 4)? (?:before|until) you (?:consent|give consent)[.!]$/i,
  "identity-use": /^we (?:do not|never) use (?:analytics data|google analytics) to identify (?:you|individual visitors)[.!]$/i
};
const extension = {
  ...tenth, ...eighth, ...fourth,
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
export function subjectMatches(quote: string, domain: string) {
  const name = dntAds.exec(quote)?.[1].toLowerCase();
  if (name && !name.startsWith("our ")) return name === domain;
  const actor = scopedDnt.exec(quote)?.[1].toLowerCase();
  return !actor || actor === "we" || actor === domain.split(".")[0];
}

export const passageOnly = ({ kind, quote }: Statement) =>
  Object.hasOwn(tenth, kind) || (kind === "dnt-ads" && / load on the site[.!]$/i.test(quote));

function matches(source: string, domain?: string, extended = true, latest = true, scoped = true,
  current = true, passageTests = true): Statement[] {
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
    if ((!extended && newKinds.includes(key)) || (!latest && fourthKinds.includes(key)) || (!scoped && eighthKinds.includes(key))) continue;
    const candidates = sentences.flatMap((s, i) => s.length <= 220 &&
      (re.test(s) || current && key === "google-analytics-use" && analyticsPurpose.test(s) || (key === "dnt-metrics" && scopedDnt.test(s) || key === "dnt-ads" && dntAds.test(s)) &&
        (domain === undefined || subjectMatches(s, domain))) ? [i] : []);
    if (candidates.length === 1) {
      const i = candidates[0];
      if (!qualified(sentences, i)) result.push({ kind: claimKind(key), quote: sentences[i] });
    }
  }
  return passageTests ? result : result.filter(s => !passageOnly(s));
}

function readQuote(input: unknown) {
  const statement = object({ kind: claimKind, quote: text(/^[^\u0000-\u001f\u007f]{6,220}$/) })(input);
  // Recheck quotes on import without trusting the label or general prose.
  check(matches(statement.quote).some(s => s.kind === statement.kind && s.quote === statement.quote));
  return statement;
}

// A closed sentence inside an exception, example or scoped section is a
// reading task. Withhold the comparison, but make the omission auditable.
// Context can contain private text. Record only fixed reasons, ordinals and
// digests of the two blocks so an investigator can check a separate copy.
const scopeReasons = {
  region: "A passage may limit the statement to a region or group of visitors.",
  exception: "The document may limit where or when this sentence applies.",
  example: "This may be an example, another organization’s wording or an earlier policy.",
  repeated: "More than one passage matched this kind of statement.",
  competing: "Other language in the document may change how this sentence should be read."
};
type Reason = keyof typeof scopeReasons;
const blockFields = { block: number(1, 120065), sha256: text(/^[a-f0-9]{64}$/) };
const anchor = object(blockFields);
const held = object({ statement: readQuote, passage: anchor, context: anchor,
  reason: oneOf(...Object.keys(scopeReasons) as Reason[]) });
export const explainScope = (reason: Reason) => scopeReasons[reason];

function passageQualifier(line: string, date: ReturnType<typeof statedDate>) {
  if (/^(?:for (?:visitors|users|customers) who (?:opt out|opt in|give consent|decline cookies)|(?:for |details for )?job applicants)\s*[:.]?$/i.test(line)) return "region";
  if (/^(?:this (?:section|policy|notice) (?:covers|applies to|describes)|when you use|for) (?:only )?(?:(?:our|the) )?(?:(?:ios|android)(?: apps?)?|(?:mobile )?(?:apps?|applications?))(?: only)?\s*[:.]?$/i.test(line) ||
      /^(?:ios|android|(?:mobile )?apps?) only\s*[:.]?$/i.test(line)) return "exception";
  if (/^(?:site navigation|navigation|search results|related (?:pages|links)|menu|footer|other (?:products|services)|mobile applications?)\s*[:.]?$/i.test(line) ||
      /\b(?:see|read|review|subject to|described in|for) (?:the |our )?(?:(?:linked|separate|additional) )?(?:exclusions?|exceptions?|special provisions?)\b/i.test(line) ||
      (!date && /^(?:last )?(?:updated|effective)(?: on| date)?[: \t]/i.test(line))) return "exception";
  return null;
}

// V10 vetoes only. The competing text is never quoted, stored as a
// value or treated as an affirmative finding. Keep the block digest so
// the user can inspect the two passages together in their own copy.
function competingTerm(statement: Statement, line: string) {
  const { kind, quote } = statement;
  if (!/\b(?:_ga|google analytics)\b/i.test(line)) return false;
  if (kind === "ga-expiry") {
    const maximum = Number(/\b(\d+) days/i.exec(quote)![1]);
    for (const match of line.matchAll(/\bthe _ga cookie (?:lasts(?: for)?|expires (?:in|after)) (\d{1,6}) days\b/gi)) {
      if (Number(match[1]) > maximum) return true;
    }
  }
  if (kind === "ga-field" || kind === "ga-refusal" || kind === "ga-consent") {
    for (const match of line.matchAll(/\bwe (?:(?:also|do|may|will|can|sometimes) )?send (?:the |your )?(page (?:titles?|urls?|locations?|views)|events) to google analytics(?: 4)?\b/gi)) {
      const item = match[1];
      if (kind === "ga-field") {
        if (/^page (?:title|url|location)/i.test(item) && /title/i.test(item) === /title/i.test(quote)) return true;
      } else if (/^(?:page views|events)$/i.test(item)) {
        const rest = line.slice(match.index + match[0].length, match.index + match[0].length + 96);
        if (kind === "ga-refusal" ? /^ (?:even )?(?:after|when|if) you (?:reject|decline|disable|opt out)/i.test(rest) :
          /^ (?:even )?(?:before|until) you (?:give )?consent/i.test(rest)) return true;
      }
    }
  }
  return false;
}

// Version 11 and private rechecks. A restriction on the notice can apply
// across paragraph breaks. These are reasons to stop for review, never
// positive evidence of applicability. An ad placement is not an attribution.
function adContext(line: string) {
  return line.replace(/\b(?:ad|advertisement) (?:that )?we (?:ran|placed) on (?:another|a different) website\b/gi, "advertisement");
}

function reviewQualifier(line: string, date: ReturnType<typeof statedDate>, day: string) {
  const wording = adContext(line);
  const existing = documentQualifier(wording);
  if (existing) return existing;
  if (/^menu\s*[:.]?$/i.test(line)) return null;
  if (/\b(?:this (?:notice|policy|version) (?:was replaced|expired|was in effect until)|kept for historical reference|a newer version of this (?:notice|policy))\b/i.test(line)) return "example";
  // Paragraph breaks can disappear during rendering or copying. Inline
  // date labels still matter, even when they cannot serve as a unique
  // document date. Require a date-like value after inline wording.
  const dateLabel = /^(?:last )?(?:updated|effective)\b/i.test(line) ||
    /\b(?:effective|last updated)(?: (?:as of|on|date|from|until))?[: ]+(?:[a-z]{3,9}\.? )?\d{1,4}\b/i.test(line);
  if ((dateLabel && (!date || date.day > day || !statedDate(line))) ||
      /\b(?:this (?:notice|policy) (?:takes effect|becomes effective|will be effective)|in force from)\b/i.test(line)) return "exception";
  const subject = /\b(?:this (?:notice|policy|section)|these terms)\b/i;
  if (/\b(?:our|this|the) website has a separate (?:privacy )?(?:notice|policy)\b/i.test(line)) return "exception";
  for (const phrase of line.split(/(?<=[.!?])\s+/)) {
    if (!subject.test(phrase)) continue;
    if (/\b(?:applies|covers|is limited to|is for|concern|describes)\b.{0,110}\b(?:mobile apps?|mobile applications?|the app alone|not (?:this|our) website)\b/i.test(phrase)) return "exception";
    if (/\b(?:applies to|applies only to|is for|covers|is limited to) (?:residents? of|(?:[a-z]+ ){0,3}(?:residents?|applicants?|students|employees|members|signed-in users))\b/i.test(phrase)) return "region";
  }
  return passageQualifier(wording, date);
}

function scopedStatements(source: string, domain: string, eligible: Statement[], current: boolean, passageTests: boolean, reviewDay?: string) {
  const date = passageTests ? statedDate(source) : null;
  const lines = source.split("\n");
  const byKind = new Map<Statement["kind"], { statement: Statement; block: number; repeats: boolean }>();
  const point = (i: number) => ({ block: i + 1, sha256: hash(lines[i]) });
  // A visitor restriction can qualify a real notice. It must not hide
  // a stronger disclaimer elsewhere in the document.
  let scope: NonNullable<Notice["scope"]> | null = null;
  for (const [block, line] of lines.entries()) {
    if (current && scope?.reason !== "example") {
      // The subject itself can be fictitious, even if the heading just
      // says "privacy policy". A distant footer can govern every clause.
      const fictionalSubject = passageTests && /\b(?:fictional|fictitious|hypothetical|imaginary) (?:service|website|site|app|application|product|company|business|organi[sz]ation|publisher|agency|operator)\b/i.test(line);
      const reason = fictionalSubject ? "example" : reviewDay ? reviewQualifier(line, date, reviewDay) :
        documentQualifier(line) ?? (passageTests ? passageQualifier(line, date) : null);
      if (reason && (!scope || reason === "example" || (reason === "exception" && scope.reason === "region"))) {
        scope = { ...point(block), reason };
      }
    }
    for (const sentence of line.split(/(?<=[。！？])\s*|(?<=[.!?])\s+|(?<=[.!?][”"])\s+/)) {
      if (sentence.length > 220 || !/[.!]$/.test(sentence)) continue;
      for (const statement of matches(sentence, domain, true, true, true, current, passageTests)) {
        const prev = byKind.get(statement.kind);
        if (prev) prev.repeats = true;
        else byKind.set(statement.kind, { statement, block, repeats: false });
      }
    }
  }
  const withheld: ReturnType<typeof held>[] = [];
  // These are opposing statements about one named product. An affirmative
  // description of generic analytics tools does not identify that product.
  const opposite = (kind: Statement["kind"]) => {
    if (kind === "no-tag-manager") return byKind.get("tag-manager-use");
    if (kind === "tag-manager-use") return byKind.get("no-tag-manager");
    const ga = byKind.get("analytics-use");
    if (kind === "no-google-analytics") return byKind.get("google-analytics-use") ??
      (ga && /google analytics/i.test(ga.statement.quote) ? ga : undefined);
    if (kind === "google-analytics-use" || kind === "analytics-use" && ga && /google analytics/i.test(ga.statement.quote)) {
      return byKind.get("no-google-analytics");
    }
  };
  for (const { statement, block, repeats } of byKind.values()) {
    let reason: Reason | null = null;
    let context = block;
    for (const i of [block, block - 1, block + 1, block - 2, block + 2]) {
      if (i < 0 || i >= lines.length) continue;
      const wording = i === block ? lines[i].replace(statement.quote, "") : lines[i];
      const flag = nearbyQualifier(reviewDay ? adContext(wording) : wording);
      if (flag) { reason = flag; context = i; break; }
    }
    if (scope && (!reason || scope.reason === "example")) { reason = scope.reason; context = scope.block - 1; }
    const other = opposite(statement.kind);
    if (other) { reason = "competing"; context = other.block; }
    if (passageTests && !reason && statement.kind in tenth) {
      const conflicting = lines.findIndex(line => competingTerm(statement, line));
      if (conflicting !== -1) { reason = "competing"; context = conflicting; }
    }
    if (repeats) reason ??= "repeated";
    if (!reason && !eligible.some(s => s.kind === statement.kind)) reason = "competing";
    if (reason) withheld.push({ statement, reason, passage: point(block), context: point(context) });
  }
  // Keep a document-wide warning even if the page only lists names.
  // A title and a name match cannot establish whose policy it is.
  return { withheld, scope };
}

const noticeFields = {
  sha256: text(/^[a-f0-9]{64}$/), truncated: bool,
  topics: list(topic, Object.keys(topics).length), statements: list(readQuote, CLAIM_LIMIT),
  mentioned: optional(list(oneOf(...services), services.length)), identified: bool
};
const priorNotice = object(noticeFields);
const scopedFields = { ...noticeFields, withheld: list(held, CLAIM_LIMIT) };
const scopedNotice = object(scopedFields);
const limitedNotice = object({ ...scopedFields, scope: object({
  ...blockFields, reason: oneOf("example", "region", "exception")
}) });
export type Notice = ReturnType<typeof priorNotice> & {
  withheld?: ReturnType<typeof held>[];
  scope?: ReturnType<typeof limitedNotice>["scope"];
};
export function noticeWarning(scope: NonNullable<Notice["scope"]>) {
  return "Check block " + scope.block + ". " + explainScope(scope.reason);
}
export function readNotice(value: unknown): Notice {
  if (value && typeof value === "object" && Object.hasOwn(value, "scope")) return limitedNotice(value);
  return value && typeof value === "object" && Object.hasOwn(value, "withheld") ? scopedNotice(value) : priorNotice(value);
}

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
  extra?: { domain: string; blocks: string[]; detail: Detail; scope?: boolean; current?: boolean; passageTests?: boolean; reviewDay?: string }): Notice {
  const rendered = normalizeNotice(body);
  const blocks = extra?.blocks.map(normalizeNotice).filter(Boolean) ?? [];
  const source = [rendered, ...blocks].join("\n");
  const current = extra?.current ?? !!extra?.scope;
  const passageTests = current && !!extra?.passageTests;
  const candidates = truncated ? [] : matches(extra?.reviewDay ? adContext(source) : source, extra?.domain ?? "", !!extra?.detail.review,
    extra?.detail.review?.contexts !== undefined, !!extra?.scope, current, passageTests).filter(s => source.includes(s.quote));
  const { withheld, scope } = extra?.scope && identified && !truncated ?
    scopedStatements(source, extra.domain, candidates, current, passageTests, extra.reviewDay) : { withheld: [], scope: null };
  const statements = scope ? [] : candidates.filter(s => !withheld.some(h => h.statement.kind === s.kind));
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
    identified, mentioned, ...((withheld.length || scope) && { withheld }), ...(scope && { scope }),
    sha256: hash(source), truncated,
    topics: (Object.keys(topics) as (keyof typeof topics)[]).filter(k => topics[k].test(source)), statements
  };
}

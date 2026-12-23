import { lookupEntityV3 } from "../entity-catalog";
import { CHANNEL, response } from "../journey/findings";
import { beacon, count, ratio, type Reference, type Sample } from "./observations";
import { references, type Finding } from "./outcomes";
import type { Initiator } from "./record";

export function siteLabel(site: string) {
  if (site === "googletagmanager.com" || site.endsWith(".googletagmanager.com")) return site + " (shared Google script host)";
  const provider = lookupEntityV3(site);
  return provider ? site + " (" + provider.entity + ")" : site;
}

export function sourceLabel(item: Initiator) {
  return "Script " + item.script + " · " + siteLabel(item.site) + " · line " + item.line + ", column " + item.column +
    (item.source ? " · matching script load #" + item.source : " · no unique script load");
}

export function destinationLabel(s: Sample, item: Initiator) {
  const row = s.visit?.observed.requests.find(r => r.position === item.request);
  const service = s.visit?.beacons.find(b => b.position === item.request)?.format;
  return (service ?? (row ? CHANNEL[row.kind] : item.resource)) + " · " + siteLabel(row?.destination ?? item.target) +
    " · " + item.method + " #" + item.request + " · HTTP " + item.status;
}

/** An observed request and the script that called it are separate from
 * behavior detected in a frame. No time correlation is used as a join. */
export function attributionFindings(rows: Sample[]): Finding[] {
  const findings: Finding[] = [];
  const seen = new Set<string>();
  const examples: { ref: Reference; item: Initiator; weight: number }[] = [];
  for (const sample of rows) {
    const v = sample.visit;
    if (!sample.usable || !v?.detail || sample.profile < 0) continue;
    const byPosition = new Map(v.observed.requests.map(r => [r.position, r]));
    for (const item of v.detail.initiators) {
      const row = byPosition.get(item.request);
      const known = !!row && response(row) && row.complete;
      if (!known && !["xhr", "fetch", "ping"].includes(item.resource)) continue;
      const weight = (known ? 4 : 0) + (item.source ? 2 : 0) + (row && beacon(row) ? 1 : 0);
      examples.push({ ref: { sample, matches: row ? [row] : [], initiators: [item] }, item, weight });
    }
  }
  const top = examples.sort((a, b) => b.weight - a.weight).filter(({ item, ref }) => {
    const key = [item.site, item.target, ref.matches[0]?.kind ?? item.resource].join(" ");
    if (seen.size >= 3 || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (top.length) findings.push({
    key: "scripts", question: "Which scripts initiated requests?",
    answer: top.map(({ ref, item }) => ref.sample.id + " · " + sourceLabel(item) + " → " + destinationLabel(ref.sample, item) + ".").join(" "),
    limit: "Examples from Chromium’s direct call stack. Script numbers are local to one document. A page can supply a script label. Catalog names suggest providers, without establishing control, purpose or onward delivery.",
    refs: top.map(x => x.ref)
  });
  for (const doc of ["entry", "related"] as const) {
    const sample = rows.filter(r => r.profile >= 0 && r.step.document === doc &&
      (r.step.role === "page" || r.step.role === "prior" || r.step.role === "reopened"));
    const detected = sample.filter(s => s.usable && s.visit?.fingerprint?.signals.length);
    if (!detected.length) continue;
    const domains = [...new Set(detected.flatMap(s => s.visit!.detail?.frames.flatMap(f => f.site ?? []) ?? []))];
    const flags = [...new Set(detected.flatMap(s => s.visit!.fingerprint!.signals))];
    const split = (active: boolean) => count(sample, v => {
      const fp = v.fingerprint;
      if (!fp || fp.limited || v.incompleteNetwork) return null;
      const related = v.observed.requests.filter(r => r.kind === "account-flow" || r.kind === "stripe-signal");
      if (related.some(r => !response(r)) || (related.length > 0) !== active) return null;
      return fp.signals.length > 0;
    });
    const anySignal = count(sample, v => v.fingerprint?.signals.length ? true : v.fingerprint?.limited === false ? false : null);
    const withFlows = split(true), withoutFlows = split(false);
    const link = withFlows.tested && withoutFlows.tested ?
      " Among visits with complete readings, at least one signal appeared on " + withFlows.yes + "/" + withFlows.tested +
        " with an account or Stripe response and " + withoutFlows.yes + "/" + withoutFlows.tested + " without either." : "";
    findings.push({
      key: "frames-" + doc, question: "Which frames showed signals on " + sample[0].step.path + "?",
      answer: "Across experimental content visits, excluding the additional signal pair · " + ratio(anySignal) + ". Signals · " +
        flags.map(s => s.replaceAll("-", " ")).join(", ") + "." +
        (domains.length ? " Observed in frames at " + domains.slice(0, 4).join(", ") + (domains.length > 4 ? " and others." : ".") : "") + link,
      limit: "A frame is the observation location. Co-occurrence cannot identify the responsible script, prove fingerprinting intent or show that data was sent.",
      refs: references(sample)
    });
  }
  return findings;
}

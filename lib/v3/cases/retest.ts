import type { Bundle } from "../online/evidence";
import { afterScroll, at, beacon, qualifying, ratio, repeated, samples, type Metric } from "../online/observations";
import { chooseControls } from "../online/schedule";
import { repeats } from "../online/protocol";
import { flowMetric, adScripts } from "../online/flow-findings";
import { isThirdParty } from "../../domain-utils";

function outcomes(bundle: Bundle) {
  const file = bundle.evidence;
  const host = new URL(file.origin).hostname;
  const rows = samples(file).filter(s => s.profile >= 0 && s.round <= 2);
  const home = (mode: "gpc" | "dnt" | "default") => at(rows, mode, "entry");
  const use = (group: typeof rows) => qualifying(group, (_, r) => beacon(r));
  const ad = (mode: "dnt" | "default") => flowMetric(home(mode), f => adScripts.includes(f.route) && isThirdParty(host, f.site));
  const afterChoice = rows.filter(s => s.mode === "analytics-off");
  const measures: [string, Metric][] = [
    ["Homepage · default", use(home("default"))],
    ["Homepage · Global Privacy Control", use(home("gpc"))],
    ["Homepage · Do Not Track", use(home("dnt"))],
    ["Second page · default", use(at(rows, "default", "related"))],
    ["Later scroll after confirmed refusal", qualifying(afterChoice.filter(s => s.step.role === "settings"), afterScroll)],
    ["Reopened with saved refusal", use(afterChoice.filter(s => s.step.role === "reopened"))],
    ["Selected ad script responses · default homepage", ad("default")],
    ["Selected ad script responses · Do Not Track homepage", ad("dnt")]
  ];
  return measures;
}

export const measureScope = "Primary rounds only. Counts show visits with recognized analytics or ad responses unless a specific script check is named. Inconclusive visits are listed separately.";

export function reviewerBrief(bundle: Bundle) {
  return [
    "Privacy study · counts only · version 1",
    measureScope,
    "Scope, names, identifiers, paths, quotes, dates, notes and underlying evidence have been removed.",
    "This derivative is unsigned. Rare combinations can still be recognizable. Validate against the source file before using it.",
    "",
    ...outcomes(bundle).map(([name, m]) => name + " · " + ratio(m)),
    "",
    "A response does not establish processing, consent, compliance or harm. Zero concerns only the recorded windows and supported formats.", ""
  ].join("\n");
}

function comparability(a: Bundle, b: Bundle) {
  const x = a.evidence, y = b.evidence;
  if (x.origin !== y.origin || x.intent.origin !== y.intent.origin) return "Different starting sites.";
  if (x.startedAt >= y.startedAt) return "The second study must be later.";
  if (x.stop !== "complete" || y.stop !== "complete") return "At least one study stopped early.";
  if (x.intent.version !== y.intent.version || x.chromium !== y.chromium) return "The protocol or browser build changed.";
  if (!a.receipt || !b.receipt) return "A signed scanner build is missing.";
  if (a.receipt.claim.deployment !== b.receipt.claim.deployment) return "The scanner revision changed.";
  if (a.receipt.proof.publicKey !== b.receipt.proof.publicKey) return "The signing key changed. Check the issuer’s key history.";
  if (x.intent.choices !== y.intent.choices || x.intent.markers !== y.intent.markers || repeats(x.intent) !== repeats(y.intent)) {
    return "The authorized checks differ.";
  }
  const setup = (file: typeof x) => {
    const { settings, optOut } = chooseControls(file.discovery);
    return [file.discovery[0].path, file.related, settings?.path, settings?.visit.control, optOut?.path];
  };
  return JSON.stringify(setup(x)) !== JSON.stringify(setup(y)) ? "Pages or controls differ." : null;
}
function pairReason(a: Metric, b: Metric) {
  if (!repeated(a) || !repeated(b) || a.tested !== b.tested) return "Two complete rounds per study are required.";
  for (const [i, { sample: x }] of a.refs.entries()) {
    const y = b.refs[i].sample;
    if (x.round !== y.round || x.step.path !== y.step.path || x.firstInProfile !== y.firstInProfile ||
        x.visit?.readback !== y.visit?.readback) return "Different order, page or choice evidence.";
    if (!x.visit?.observed.region || x.visit.observed.region !== y.visit?.observed.region) return "Page-reported region missing or different.";
    if (x.visit.incompleteNetwork || y.visit!.incompleteNetwork) return "Network coverage was incomplete.";
  }
  return null;
}
export function compareStudies(a: Bundle, b: Bundle) {
  const blocked = comparability(a, b);
  const earlier = outcomes(a);
  const paired = outcomes(b).flatMap(([question, current], index) => {
    const prior = earlier[index][1];
    if (!prior.planned && !current.planned) return [];
    const reason = blocked ?? pairReason(prior, current);
    const count = (v: Metric) => ratio(v) + " · " + v.refs.map(r => r.sample.id).join(", ");
    return [{
      question, first: count(prior), second: count(current), reason,
      result: reason ? "Comparison withheld" :
        prior.yes === current.yes ? "Same recorded count" : current.yes > prior.yes ? "More matching visits" : "Fewer matching visits"
    }];
  });
  const notices = a.evidence.discovery.flatMap(({ path, visit }) => {
    const next = b.evidence.discovery.find(n => n.path === path)?.visit;
    if (!visit.notice?.identified) return [];
    const available = !blocked && next?.document === visit.document &&
      !visit.observed.gaps.length && !visit.notice.truncated && next?.notice?.identified &&
      !next.observed.gaps.length && !next.notice.truncated;
    return [{ path, result: !available ? "No comparable document" :
      visit.notice.sha256 === next!.notice!.sha256 ? "Same normalized text" : "Normalized text changed. Check the wording and page layout." }];
  });
  return { blocked, paired, notices };
}

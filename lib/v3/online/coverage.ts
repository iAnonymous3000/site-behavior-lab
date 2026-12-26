import type { Variant } from "../journey/plan";
import { condition, DOCUMENT, supplementGaps, noticeCandidate, noticeCoverage, type Sample } from "./observations";
import { noticeWarning } from "./notice";
import { routesIncomplete } from "./collection";
import { hasReview, ONLINE_VERSION, repeats } from "./protocol";
import type { Case } from "./record";
import { chooseControls, followUp } from "./schedule";

export type CheckStatus = "repeated" | "single" | "incomplete" | "untested" | "unsupported" | "not selected" | "not reached" | "budget";
export type CoverageCheck = { title: string; status: CheckStatus; reason: string; samples: Sample[] };

export function pageName(s: Sample) {
  // Older exports can classify a working form as a second notice.
  const control = s.visit?.control;
  if (s.step.document !== "entry" && s.step.document !== "related") {
    if (control === "radio") return "Cookie settings";
    if (control === "telemetry") return "Telemetry settings";
  }
  if (noticeCandidate(s) && (!s.usable || !s.visit?.notice?.identified || s.visit.notice.scope)) return "Possible privacy notice";
  return DOCUMENT[s.step.document];
}

/** Field decoding can be incomplete even with a confirmed request and
 * response. Preserve the route-coverage rule for older, combined flags. */
export function requestCoverageGap(s: Sample) {
  const v = s.visit;
  return !s.usable || !v || v.incompleteNetwork || !!v.detail?.review?.limited || routesIncomplete(v);
}

export function incomplete(s: Sample) {
  return requestCoverageGap(s) || !!s.visit?.beacons.some(b => !b.complete);
}

function failedDiscovery(s: Sample) {
  const reason = s.reasons.includes("challenge") ? "the site presented a challenge" :
    s.reasons.includes("redirect") ? "the redirected page could not be verified" :
    s.reasons.includes("wrong-page") ? "the page changed unexpectedly" :
    s.reasons.includes("deadline") ? "the visit timed out" :
    s.reasons.includes("navigation") ? "the document did not load successfully" :
    "the visit was incomplete";
  return s.id + " (" + reason + ")";
}

function noticeGap(file: Case, s: Sample) {
  if (!s.usable) return "The privacy notice check was incomplete at " + failedDiscovery(s) + ".";
  const text = s.visit?.notice;
  if (!text) return s.id + " · Page text was unavailable.";
  if (text.scope) return s.id + " · " + noticeWarning(text.scope);
  if (text.truncated) return s.id + " · The document text was cut short.";
  if (file.discovery.some(d => d.visit.document === s.step.document && d.visit.notice?.identified)) {
    return s.id + " · This earlier study could identify a notice by address alone. Check the original document.";
  }
  return s.id + " · The scanner checked the page text but could not confirm this was the site's privacy notice.";
}

export function coverage(file: Case, all: Sample[]) {
  const discovery = all.filter(s => s.profile < 0);
  const experiments = all.filter(s => s.profile >= 0 && !s.diagnostic);
  const diagnostics = all.filter(s => s.diagnostic);
  const { settings, optOut } = chooseControls(file.discovery);
  const checks: CoverageCheck[] = [];
  const add = (title: string, status: CheckStatus, reason: string, samples: Sample[]) => {
    const item = { title, status, reason, samples };
    checks.push(item);
    return item;
  };
  const partial = all.filter(s => s.visit?.beacons.some(b => !b.complete));
  if (partial.length) add("Beacon fields", "incomplete",
    "Some fields could not be read. Check each beacon's completeness before interpreting an empty field list.", partial);
  const stopped = file.stop !== "complete";
  const noDesign = !experiments.length;
  const truncated = discovery.some(s => s.visit!.incompleteLinks);
  const unavailable = (title: string, context = "") => add(title, stopped ? "not reached" : truncated ? "untested" : "unsupported",
    context + (stopped ? "The study stopped before coverage could be established." :
    truncated ? "Link discovery was limited. No eligible match in the inspected links." : "No eligible match in the inspected links."), discovery);
  const { candidates, identified: notices, incomplete: issues } = noticeCoverage(discovery);
  let notice: CoverageCheck;
  if (!candidates.length) notice = unavailable("Privacy notice", "No separate privacy notice was confirmed. ");
  else if (!notices.length || issues) {
    const gaps = candidates.filter(s => !notices.includes(s) || s.visit!.notice!.truncated);
    notice = add("Privacy notice", "incomplete", gaps.map(s => noticeGap(file, s)).join(" "), candidates);
  } else notice = add("Privacy notice", "single", file.intent.version === ONLINE_VERSION
    ? notices.length + " identified. Only supported statements can be compared."
    : "Earlier study. Check the scope of the recorded text before relying on it.", notices);
  if (hasReview(file.intent.version)) {
    const unread = supplementGaps(discovery, file.intent.version === ONLINE_VERSION);
    for (const kind of ["vendors", "cookie-notice"] as const) {
      const pages = discovery.filter(s => s.step.document === kind);
      const links = discovery.filter(s => s.visit?.detail?.review?.links.includes(kind));
      if (pages.length) {
        const gap = unread.filter(g => g.role === kind);
        const valid = pages.every(s => s.usable && s.visit?.notice?.identified && !s.visit.notice.truncated && !s.visit.notice.scope);
        add("Linked " + DOCUMENT[kind].toLowerCase(), valid && !gap.length ? "single" : "incomplete",
          [valid ? "Read separately from the main notice." : "This supplement could not be fully verified.",
            ...gap.map(g => g.reason)].join(" "), [...pages, ...gap.map(g => g.sample)]);
      } else if (links.length) add("Linked " + DOCUMENT[kind].toLowerCase(), "untested",
        "A candidate link was already visited or outside the remaining scope.", links);
    }
    const outside = discovery.filter(s => s.visit?.detail?.review?.links.includes("outside"));
    if (outside.length) add("External vendor or cookie documents", "untested", "Outside the approved origin.", outside);
    const extra = followUp(file);
    if (extra) {
      const pair = experiments.filter(s => s.round === 3);
      add("Fresh default and " + condition(file, extra.signal), pair.length === 2 ?
        pair.some(incomplete) ? "incomplete" : "single" : stopped ? "not reached" : "budget",
        extra.reason + (pair.length ? " The extra pair starts on the homepage." : " No additional pair was recorded."), pair);
    }
  }
  if (diagnostics.length) add("Additional signal test", diagnostics.some(incomplete) ? "incomplete" : "single",
    diagnostics[0].diagnostic + " This pair is reported separately from the primary trials.", diagnostics);
  if (!file.related) unavailable("Second content page");
  const mode = (variant: Variant, skip?: string) => {
    const title = condition(file, variant);
    const rows = experiments.filter(s => s.mode === variant);
    if (rows.length) {
      const profiles = new Set(rows.map(s => s.profile)).size;
      const observed = rows.filter(s => s.visit).length;
      const missing = rows.filter(incomplete).length;
      add(title, !observed ? "not reached" : missing ? "incomplete" : profiles > 1 ? "repeated" : "single",
        (rows.length - missing) + "/" + rows.length + " visits with complete checks across " + profiles +
          (profiles === 1 ? " planned profile." : " planned profiles."), rows);
    } else if (skip) add(title, "not selected", skip, []);
    else if (noDesign) unavailable(title);
    else if (repeats(file.intent) || variant.endsWith("-header")) add(title, "budget", "Earlier checks took priority within the visit limit.", []);
    else unavailable(title);
  };
  mode("default"); mode("gpc"); mode("dnt");
  const choices = !file.intent.choices ? "Refusal checks were off." :
    !file.origin.startsWith("https://") ? "An HTTPS page is required." : "";
  function control(variant: Variant, supported: boolean, reason: string) {
    if (choices || supported || noDesign) { mode(variant, choices); return; }
    const candidates = discovery.filter(s => variant === "telemetry-off" ? s.step.document === "opt-out" :
      s.step.document === "settings" || ["ambiguous", "unsupported", "embedded-unsupported"].includes(s.visit!.control));
    const failed = candidates.filter(s => !s.usable);
    if (failed.length) {
      add(condition(file, variant), "untested", "Discovery failed at " +
        failed.map(failedDiscovery).join(", ") + ".", failed);
    } else if (stopped && !candidates.length) unavailable(condition(file, variant));
    else add(condition(file, variant), "unsupported", reason, candidates.length ? candidates : discovery);
  }
  const unsupported = "No unambiguous negative control was verified.";
  control("analytics-off", !!settings, unsupported);
  control("gpc-analytics-off", !!settings, unsupported);
  control("telemetry-off", !!optOut, "No separate supported opt-out was verified.");
  control("preference-off", !!settings?.visit.preferenceControl, "No separate Preference field was available.");
  control("both-off", !!settings?.visit.preferenceControl, "No pair of supported fields was available.");
  control("withdraw", !!settings, unsupported);
  control("preview", settings?.visit.control === "radio", "Requires an eligible form with a Save step.");
  control("untouched", !!settings && settings.path !== file.discovery[0].path, "Requires a separate settings page.");
  mode("markers", file.intent.markers ? undefined : "Synthetic markers were off.");
  mode("gpc-header"); mode("dnt-header");
  const observed = all.filter(s => s.visit).length;
  const gaps = all.filter(s => s.visit && incomplete(s)).length;
  const untested = checks.filter(c => c.status === "not reached" || c.status === "unsupported" ||
    c.status === "budget" || c.status === "untested" || c.status === "not selected");
  const line = noDesign ? observed + " discovery " + (observed === 1 ? "visit" : "visits") + " recorded · no comparison scheduled." :
    observed + "/" + all.length + " scheduled visits recorded · " + (observed - gaps) + " complete · " +
    gaps + " incomplete" + (all.length > observed ? " · " + (all.length - observed) + " missing" : "") + ".";
  const omissions = noDesign ? "Discovery stopped before comparisons could be planned." :
    untested.length === 1 ? untested[0].title + ". " + untested[0].reason :
    untested.length <= 4 ? untested.map(c => c.title).join(", ") :
    untested.length + " checks, including " + untested.slice(0, 3).map(c => c.title).join(", ") + ".";
  return { checks, notice, untested, omissions, line, gaps, truncated, repeat: repeats(file.intent) };
}

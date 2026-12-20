import { changesChoice, type Step, type Variant } from "../journey/plan";
import { check } from "../journey/shape";
import { supporting } from "./review";
import { ONLINE_VERSION, repeats, VISIT_LIMIT } from "./protocol";
import type { Case, Discovery, Visit } from "./record";
import type { Purpose } from "./discovery";

export type VisitStep = Step & { document: Purpose; path: string };
export type Trial = { variant: Variant; round: number; visits: VisitStep[] };
type Inputs = Pick<Case, "discovery" | "intent" | "origin" | "related">;

export function usable(visit: Visit) {
  const v = visit.observed;
  // The submitted bare domain may redirect to its canonical www/locale
  // address. Its discovery can't be a clean control, but it can supply anchors.
  const landed = (visit.document === "entry" || !!visit.detail?.routedFrom) && v.gaps.includes("redirect");
  return v.status === 200 && !!v.before && !!v.after &&
    !v.gaps.some(k => ["wrong-page", "challenge", "closed", "deadline", "proxy", "state"].includes(k) ||
      (k === "navigation" && !landed));
}

export function chooseControls(discovery: Discovery[]) {
  const eligible = discovery.filter(({ visit }) => !supporting(visit.document) && usable(visit));
  const radio = eligible.find(r => r.visit.control === "radio");
  const reject = eligible.find(r => r.visit.control === "reject-all");
  const optOut = eligible.find(r => r.visit.control === "telemetry");
  return { settings: radio ?? reject, optOut };
}

/** Precommit one fresh pair from discovery alone. Never choose a retest
 * because an experiment failed or because a result looks surprising. */
export function followUp({ intent, discovery }: Inputs) {
  if (intent.version !== ONLINE_VERSION) return null;
  const pages = discovery.filter(d => usable(d.visit) && d.visit.notice?.identified && !d.visit.notice.truncated);
  const promises = pages.flatMap(d => d.visit.notice!.statements.map(s => s.kind));
  if (promises.includes("dnt-ads") || promises.includes("dnt-metrics")) {
    return { signal: "dnt", reason: "A notice describes Do Not Track." } as const;
  }
  if (promises.includes("honors-gpc") || promises.includes("gpc-sale")) {
    return { signal: "gpc", reason: "A notice mentions honoring Global Privacy Control." } as const;
  }
  if (discovery[0]?.visit.detail?.review?.flows.some(f => f.route.startsWith("ads-") ||
    f.fields.some(k => ["health", "identity", "financial", "benefits"].includes(k)))) {
    return { signal: "gpc", reason: "Discovery found an advertising route or a potentially sensitive field name." } as const;
  }
  return null;
}

/** Reconstruct the schedule from public choices and the discovery record.
 * A browser failure cannot shrink a denominator or buy a replacement visit. */
export function schedule({ discovery, intent, origin, related }: Inputs): Trial[] {
  const entry = discovery[0];
  if (!entry || !usable(entry.visit)) return [];
  const pages: VisitStep[] = [{ role: "page", page: 1, document: "entry", path: entry.path }];
  if (related) pages.push({ role: "page", page: 2, document: "related", path: related });
  const { settings, optOut } = chooseControls(discovery);
  const permitted = intent.choices && origin.startsWith("https://");
  const repeat = permitted && repeats(intent);
  const preference = settings?.visit.control === "radio" && settings.visit.preferenceControl;
  const trials: Trial[] = [];
  const add = (variant: Variant, round: number, visits: VisitStep[]) => {
    check(!changesChoice(variant) || permitted);
    trials.push({ variant, round, visits });
  };
  function action(variant: Variant, doc: Discovery, round: number, follow: VisitStep[]) {
    const telemetry = variant === "telemetry-off";
    const common = { path: doc.path, document: doc.visit.document, page: 0 };
    const steps: VisitStep[] = [{ ...common, role: telemetry ? "opt-out" : "settings" }];
    if (variant === "withdraw") steps.unshift({ ...pages[pages.length - 1], role: "prior" });
    if (variant !== "preview" && variant !== "both-off") {
      steps.push({ ...common, role: telemetry ? "opt-out-reopened" : "reopened" });
      // A banner on the homepage already has a same-profile reopening.
      steps.push(...follow.filter(p => p.path !== doc.path));
    }
    add(variant, round, steps);
  }

  for (const round of [1, 2]) {
    const ordered = round === 1 ? pages : [...pages].reverse();
    const primary: Variant[] = ["default", "gpc", "dnt"];
    if (permitted && settings) {
      if (!repeat && settings.path !== entry.path) primary.push("untouched");
      primary.push("analytics-off");
      if (repeat) {
        if (preference) primary.push("preference-off");
        primary.push("gpc-analytics-off");
      }
    }
    if (repeat && optOut) primary.push("telemetry-off");
    for (const variant of round === 1 ? primary : primary.reverse()) {
      if (variant === "untouched" && settings) {
        add(variant, round, [{ path: settings.path, document: settings.visit.document, role: "settings", page: 0 }]);
      } else if (variant === "telemetry-off" && optOut) {
        action(variant, optOut, round, ordered);
      } else if (changesChoice(variant) && settings) {
        action(variant, settings, round, ordered);
      } else {
        add(variant, round, ordered);
      }
    }
  }
  if (intent.markers) add("markers", 1, pages);
  const total = () => discovery.length + trials.reduce((n, t) => n + t.visits.length, 0);
  const extra = followUp({ discovery, intent, origin, related });
  const follow = () => {
    if (extra && total() + 2 <= VISIT_LIMIT) {
      add("default", 3, [pages[0]]);
      add(extra.signal, 3, [pages[0]]);
    }
  };
  if (repeat) {
    // Allocate WHOLE diagnostics up front. Never recycle the budget of a
    // failed visit or make a replacement trial depend on its outcome.
    const fit = (plan: () => void) => {
      const start = trials.length;
      plan();
      if (total() > VISIT_LIMIT) trials.length = start;
    };
    check(total() <= VISIT_LIMIT);
    follow();
    if (permitted && settings) {
      if (settings.path !== entry.path) fit(() => {
        for (const round of [1, 2]) add("untouched", round,
          [{ path: settings.path, document: settings.visit.document, role: "settings", page: 0 }]);
      });
      fit(() => action("withdraw", settings, 1, pages));
      if (settings.visit.control === "radio") {
        fit(() => action("preview", settings, 1, []));
        if (preference) fit(() => action("both-off", settings, 1, []));
      }
    }
    fit(() => {
      add("gpc-header", 1, pages);
      add("dnt-header", 1, pages);
    });
    return trials;
  }
  if (permitted && settings) {
    if (settings.visit.control === "radio") {
      add("preview", 1, [{ path: settings.path, document: settings.visit.document, role: "settings", page: 0 }]);
      if (settings.visit.preferenceControl) {
        action("preference-off", settings, 1, pages);
        action("both-off", settings, 1, []);
      }
    }
    action("withdraw", settings, 1, pages);
  }
  if (permitted && optOut) action("telemetry-off", optOut, 1, pages);
  // Reserve the already authorized combined choice before optional
  // header-only diagnostics. Preserve the original order for older files.
  const combined = permitted && settings ? 2 + pages.filter(p => p.path !== settings.path).length : 0;
  if (total() + combined + 2 * pages.length <= VISIT_LIMIT) {
    add("gpc-header", 1, pages);
    add("dnt-header", 1, pages);
  }
  if (permitted && settings) action("gpc-analytics-off", settings, 1, pages);
  follow();

  check(total() <= VISIT_LIMIT);
  return trials;
}

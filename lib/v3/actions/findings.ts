import { type Counts, type Recording } from "./protocol";

const meaning = {
  choice: "Immediate window after a click or an untouched wait",
  reopen: "Opening the banner page again in the same profile",
  search: "Typing in a search box without submitting",
  form: "Typing in a text field without submitting",
  game: "Activating Play and checking a start indicator",
  article: "Scrolling to the end of the page"
};
const limits = [
  "Each profile starts fresh. Later steps share its state. A setting means one recognized analytics cookie only.",
  "A gap leaves activity uncertain. Treat positive counts as lower bounds and zeros on incomplete steps as unknown.",
  "Requests exclude preflights. 2xx counts browser responses, which can be cached. Outside uses the registrable site boundary.",
  "Literal matches count positive sightings of the complete synthetic string in HTTP URLs or request bodies. Null means no positive evidence. Transformed or delayed transmissions may be missed.",
  "The windows include unrelated page activity and can differ in length. Counts cannot establish causation, personal tracking, retention or compliance."
];

export function actionFindings(file: Recording, sourceSha256: string) {
  const visits = file.profiles.flatMap((profile, i) => profile.visits.map((v, j) => ({
    pointer: "/profiles/" + i + "/visits/" + j, round: profile.round, condition: profile.condition,
    step: j + 1, meaning: meaning[v.kind], ...v
  })));
  // The unopened control page and matching choice arms must all qualify.
  // Do not sum across rounds, combine a choice with a reopening, or compare
  // against zero when any step is missing.
  const comparisons = visits.filter(v => v.condition === "reject").map(v => {
    const group = visits.filter(w => w.round === v.round && w.step === v.step);
    const counts = (condition: string) => {
      const w = group.find(w => w.condition === condition)!;
      return w.kind === "reopen" ? w.before : w.after;
    };
    const qualified = group.every(w => !w.gap);
    const contrast = (key: keyof Pick<Counts, "requests" | "replies2xx" | "outside2xx">) =>
      counts("reject")![key] - counts("accept")![key];
    return { round: v.round, step: v.step, kind: v.kind, task: v.task,
      window: v.kind === "reopen" ? "before" : "after", rows: group.map(w => w.pointer),
      rejectMinusAccept: qualified ? {
        requests: contrast("requests"), replies2xx: contrast("replies2xx"), outside2xx: contrast("outside2xx")
      } : null };
  });
  return { schema: "sbl-action-findings/1", sourceSha256, planSha256: file.planSha256,
    fixture: file.fixture, started: file.started, chromium: file.chromium, limits, visits, comparisons };
}

export function actionMarkdown(result: ReturnType<typeof actionFindings>) {
  const counts = (c: Counts | null, incomplete: boolean) => incomplete ? "withheld because this step was incomplete" : c
    ? [c.requests + " attempts", c.replies2xx + " with 2xx", c.outside2xx + " outside with 2xx",
      c.failed + " failed", c.pending + " pending",
      ...(c.literalRequests ? [c.literalRequests + " literal matches", (c.literal2xx ?? "unknown") + " with 2xx"] : [])].join(", ")
    : "unavailable";
  return [
    result.fixture ? "# Local fixture only" : "# Private action experiment",
    result.started + " · Chromium " + result.chromium, "Source SHA-256 " + result.sourceSha256,
    "Plan SHA-256 " + result.planSha256, ...result.limits,
    ...result.visits.map(v => [
      "## Round " + v.round + " · " + v.condition + " · " + v.meaning,
      v.pointer + " · " + (v.gap ? "Gap · " + v.gap : "verified") + " · HTTP " + (v.status ?? "unknown"),
      ...(v.priorSetting || v.finalSetting ? ["Analytics setting · " + (v.priorSetting ?? "unknown") + " → " + (v.finalSetting ?? "unknown")] : []),
      "Page load · " + counts(v.before, !!v.gap), ...(v.kind === "reopen" ? [] : ["Action window · " + counts(v.after, !!v.gap)])
    ].join("\n\n")),
    ...result.comparisons.map(c => "Round " + c.round + " · " + c.kind + " · " +
      (c.rejectMinusAccept ? "Reject minus accept · " + c.rejectMinusAccept.requests + " requests, " +
        c.rejectMinusAccept.replies2xx + " with 2xx, " + c.rejectMinusAccept.outside2xx + " outside with 2xx"
        : "Comparison withheld") + " · " + c.rows.join(", "))
  ].join("\n\n") + "\n";
}

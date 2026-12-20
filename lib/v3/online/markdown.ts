import { channelCounts, requestSummary } from "./activity";
import type { Analysis } from "./analysis";
import type { Bundle } from "./evidence";
import { DOCUMENT, METRICS, ratio, STOP } from "./observations";

export function markdown(bundle: Bundle, result: Analysis) {
  const f = bundle.evidence;
  const lines = [
    "# Privacy investigation of " + new URL(f.intent.origin).hostname, "",
    f.startedAt + " · " + STOP[f.stop] + " · " + result.region, "", result.coverage, "",
    "## " + result.headline.question, "", result.headline.answer, "", result.headline.limit, ""
  ];
  function evidenceFor(q: Analysis["headline"]) {
    const pointers = q.refs.flatMap(({ sample, matches }) => {
      const v = sample.visit;
      if (!v) return [];
      return matches.length ? matches.map(r => sample.id + " `" + sample.path + "/observed/requests/" + v.observed.requests.indexOf(r) + "`") :
        [sample.id + " `" + sample.path + "`"];
    });
    if (pointers.length) lines.push("Evidence · " + [...new Set(pointers)].join(", "), "");
  }
  evidenceFor(result.headline);
  lines.push("## Findings", "");
  for (const q of result.notes) {
    if (q.key === result.headline.key && q.answer === result.headline.answer) continue;
    lines.push("### " + q.question, "", q.answer, "", q.limit, "");
    evidenceFor(q);
  }
  lines.push("## Visits by condition", "",
    "Cells count visits with a match out of conclusive visits. The same profile can contribute to more than one page.", "",
    "| Condition | Page | " + Object.values(METRICS).join(" | ") + " |",
    "|---|---|" + "---|".repeat(Object.keys(METRICS).length));
  for (const m of result.matrix) {
    lines.push("| " + result.name(m.mode) + " | " + DOCUMENT[m.document] + " | " + Object.values(m.metrics).map(ratio).join(" | ") + " |");
  }
  for (const profile of result.sequence) {
    lines.push("", "### Refusal trial " + profile.sample.round, "");
    for (const item of profile.stages) {
      lines.push("- " + item.ref.sample.id + " · " + item.label + (item.ms === null ? "" : " · " + (item.ms / 1000).toFixed(3) + " s") +
        " · " + item.detail, ...item.ref.matches.map(r => "  - " + requestSummary(r)));
    }
  }
  if (result.patterns.length) lines.push("", "## Individual collection channels", "", "Each count uses conclusive visits to a content page.", "");
  for (const pattern of result.patterns) {
    lines.push("### " + pattern.key, "", "Fields · " + ([...pattern.fields].join(", ") || "None decoded"), "");
    for (const row of result.matrix) lines.push("- " + result.name(row.mode) + " · " + DOCUMENT[row.document] + " · " + ratio(channelCounts(pattern, row)));
    lines.push("");
  }
  lines.push("", "## Statements and discovery", "",
    "These limited matches need context. No match does not mean the site lacks a policy or control.", "");
  for (const { path, visit } of f.discovery) {
    lines.push("- " + DOCUMENT[visit.document] + " · `" + f.origin + path + "` · " +
      (visit.notice ? "topics · " + (visit.notice.topics.join(", ") || "none recognized") : "unavailable") +
      " · control · " + visit.control);
  }
  if (result.source.named.length) lines.push("", "Service names matched in a notice · " + result.source.named.join(", "));
  if (result.source.unmatched.length) lines.push("", "Names to check manually · " + result.source.unmatched.join(", ") +
    ". Missing a name in the inspected text cannot establish that a disclosure was omitted.");
  for (const d of result.source.statements) {
    lines.push("", "> " + d.quote, "", d.sample.id + " · " + d.answer);
    const ids = d.observations.flatMap(r => r.sample.visit ? [r.sample.id] : []);
    if (ids.length) lines.push("", "Compared visits · " + ids.join(", "));
  }
  lines.push("", "## Destinations", "",
    "Counts include discovery and incomplete attempts. Response counts are 2xx and can include cache hits. " +
    "After confirmation counts responses to requests first observed after confirmation in that document.", "",
    "| Site | Party | Requests | Responses | Scripts | POST | After confirmation | Formats |", "|---|---|---|---|---|---|---|---|");
  for (const r of result.recipients) {
    lines.push("| `" + r.site + "` | " + (r.thirdParty ? "third" : "same") + " | " + [r.attempts, r.responses, r.scripts, r.posts, r.after,
      [...r.formats].join(", ") || "—"].join(" | ") + " |");
  }
  lines.push("", "## What to check next", "", ...result.actions.map(s => "- " + s), "", "## Method", "", ...result.method, "",
    "## Visit index", "", "IDs are comparable only inside one profile. D marks a discovery document. P identifies a profile and visit.", "");
  for (const s of result.all) {
    lines.push("- " + s.id + " · " + (s.profile < 0 ? "Discovery" : result.name(s.mode) + " · round " + s.round) +
      " · " + s.step.role + " · `" + s.step.path + "` · " + (s.reasons.join(", ") || "visit checks passed"));
  }
  lines.push("", "## Verify", "", "Open the accompanying evidence JSON in Site Behavior Lab’s Investigate page. It recalculates the findings in your tab.",
    "Evidence SHA-256 · `" + bundle.sha256 + "`", "",
    "This digest covers canonical evidence. It cannot prove authorship, origin or the truth of a supplied file.", "");
  return lines.join("\n");
}

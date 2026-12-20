import { channelCounts, requestSummary } from "./activity";
import type { Analysis } from "./analysis";
import type { Bundle } from "./evidence";
import { DOCUMENT, METRICS, ratio, STOP } from "./observations";
import { keyFingerprint } from "./signature";

export function markdown(bundle: Bundle, result: Analysis) {
  const f = bundle.evidence;
  const lines = [
    "# Privacy investigation of " + new URL(f.intent.origin).hostname, "",
    f.startedAt + " · " + STOP[f.stop] + " · " + result.region, "", result.study.line, "", result.coverage, "",
    ...(result.study.omissions ? ["**Untested** · " + result.study.omissions, ""] : []),
    "## " + result.headline.question, "", result.headline.answer, "", result.headline.limit, ""
  ];
  function evidenceFor(q: Analysis["headline"]) {
    const pointers = q.refs.flatMap(({ sample, matches, initiators }) => {
      const v = sample.visit;
      if (!v) return [];
      const requests = matches.map(r => sample.id + " `" + sample.path + "/observed/requests/" + v.observed.requests.indexOf(r) + "`");
      const scripts = (initiators ?? []).map(item => sample.id + " `" + sample.path + "/detail/initiators/" + v.detail!.initiators.indexOf(item) + "`");
      return requests.length || scripts.length ? [...requests, ...scripts] : [sample.id + " `" + sample.path + "`"];
    });
    if (!pointers.length) return;
    const visits = [...new Set(q.refs.flatMap(r => r.sample.visit ? [r.sample.id] : []))];
    const paths = [...new Set(pointers)];
    if (paths.length <= 2) lines.push("Evidence · " + paths.join(", "), "");
    else lines.push("<details>", "<summary>Evidence · " + visits.join(", ") + "</summary>", "",
      ...paths.map(p => "- " + p), "", "</details>", "");
  }
  evidenceFor(result.headline);
  lines.push("## Findings", "");
  if (result.highlights.length) lines.push(...result.highlights.map(q => "- " + q.summary), "");
  if (result.visitor) {
    lines.push("### " + result.visitor.question, "", result.visitor.answer, "", result.visitor.limit, "");
    evidenceFor(result.visitor);
  }
  lines.push("### Test coverage", "", result.study.repeat ? "Repeat mode" : "Standard mode", "",
    "| Check | Status | Details |", "|---|---|---|");
  for (const item of result.study.checks) {
    lines.push("| " + item.title + " | " + item.status + " | " + item.reason + " |");
  }
  if (result.study.truncated) lines.push("", "Some links were outside the discovery limit.");
  lines.push("");
  for (const q of result.notes) {
    if (q.key === result.headline.key && q.answer === result.headline.answer) continue;
    lines.push("### " + q.question, "", q.answer, "", q.limit, "");
    evidenceFor(q);
  }
  const keys = (Object.keys(METRICS) as (keyof typeof METRICS)[]).filter(k =>
    !["stripe", "account", "tags"].includes(k) || result.matrix.some(m => m.metrics[k].yes));
  lines.push("## Visits by condition", "",
    "Cells count visits with a match out of conclusive visits. The same profile can contribute to more than one page.", "",
    "| Condition | Page | " + keys.map(k => METRICS[k]).join(" | ") + " |",
    "|---|---|" + "---|".repeat(keys.length));
  for (const m of result.matrix) {
    lines.push("| " + result.name(m.mode) + " | `" + m.group[0].step.path + "` | " + keys.map(k => ratio(m.metrics[k])).join(" | ") + " |");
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
  for (const [i, { path, visit }] of f.discovery.entries()) {
    lines.push("- " + result.all[i].id + " · " + result.page(result.all[i]) + " · `" + f.origin + path + "` · " +
      (visit.notice ? "topics · " + (visit.notice.topics.join(", ") || "none recognized") : "unavailable") +
      " · control · " + visit.control +
      (visit.detail?.routedFrom ? " · localized from `" + visit.detail.routedFrom + "`" : ""));
    if (visit.notice) lines.push("  - Normalized text SHA-256 · `" + visit.notice.sha256 + "`" +
      (visit.notice.truncated ? " · truncated" : "") + (visit.detail ? " · " + visit.detail.disclosures + " collapsed disclosures read" : ""));
  }
  if (result.source.mentioned.length) lines.push("", "Catalog names in inspected notices · " + result.source.mentioned.join(", "));
  if (result.source.named.length) lines.push("", "Service names matched in a notice · " + result.source.named.join(", "));
  if (result.source.unmatched.length) lines.push("", "Names to check manually · " + result.source.unmatched.join(", ") +
    ". Missing a name in the inspected text cannot establish that a disclosure was omitted.");
  for (const d of result.source.statements) {
    lines.push("", "> " + d.quote, "", d.sample.id + " · `" + f.origin + d.sample.step.path + "`" +
      (d.context ? " · " + d.context.section + " · " + d.context.location + " · passage SHA-256 `" + d.context.sha256 + "`" : ""),
      "", (d.review ? "Review in context. " : "") + d.answer);
    const ids = d.observations.flatMap(r => r.sample.visit ? [r.sample.id] : []);
    if (ids.length) lines.push("", "Compared visits · " + ids.join(", "));
  }
  lines.push("", "## Destinations", "",
    "Counts include discovery and incomplete attempts. Response counts are 2xx and can include cache hits. " +
    "After confirmation counts responses to requests first observed after confirmation in that document.", "",
    "| Site | Party | Requests | Responses | Scripts | POST | After confirmation | Formats |", "|---|---|---|---|---|---|---|---|");
  for (const r of result.recipients) {
    lines.push("| `" + r.site + "`" + (r.service ? " · " + r.service : "") + " | " + (r.thirdParty ? "third" : "same") + " | " + [r.attempts, r.responses, r.scripts, r.posts, r.after,
      [...r.formats].join(", ") || "—"].join(" | ") + " |");
  }
  lines.push("", "## What to check next", "", ...result.actions.map(s => "- " + s), "", "## Method", "", ...result.method, "",
    "## Visit index", "", "IDs are comparable only inside one profile. D marks a discovery document. P identifies a profile and visit.", "");
  for (const s of result.all) {
    lines.push("- " + s.id + " · " + (s.profile < 0 ? "Discovery" : result.name(s.mode) + " · round " + s.round) +
      " · " + s.step.role + " · `" + s.step.path + "` · " + (s.reasons.join(", ") || "visit checks passed") +
      (s.visit?.incompleteNetwork ? " · incomplete network inventory" : "") +
      (s.visit?.detail?.limitedInitiators ? " · partial initiator coverage" : ""));
  }
  lines.push("", "## Verify", "", "Open the accompanying evidence JSON in Site Behavior Lab’s Investigate page. It recalculates the findings in your tab.",
    "Evidence SHA-256 · `" + bundle.sha256 + "`", "",
    "This digest covers canonical evidence. It cannot prove authorship, origin or the truth of a supplied file.", "");
  if (bundle.receipt) {
    lines.push("Signed receipt · " + bundle.receipt.claim.version, "", "Scanner revision · `" + bundle.receipt.claim.deployment + "`", "",
      "Signing key SHA-256 · `" + keyFingerprint(bundle.receipt.proof.publicKey) + "`", "",
      "Verify the accompanying JSON against a key obtained independently from the scanner. A signature cannot establish the accuracy of observations.", "");
  } else lines.push("Unsigned evidence. The digest alone does not identify the issuer.", "");
  return lines.join("\n");
}

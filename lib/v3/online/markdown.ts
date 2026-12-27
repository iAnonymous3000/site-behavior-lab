import { claimChecks, readingLabel, type ScopeReview } from "./claim-check";
import { DESTINATION_COUNTS } from "./visit-windows";
import { noticeWarning } from "./notice";
import { controlName } from "./record";
import { channelCounts, requestSummary } from "./activity";
import { routesIncomplete } from "./collection";
import type { Analysis } from "./analysis";
import type { Bundle } from "./evidence";
import { CHOICE_SCOPE, DOCUMENT, METRICS, ratio, requestInventory, STOP } from "./observations";
import { describeFlow, writerLabel } from "./flow-findings";
import { destinationNotes, describeParameters, investigationBrief, traces } from "./brief";
import { evidenceRows } from "./references";
import { keyFingerprint } from "./signature";

export function markdown(bundle: Bundle, result: Analysis, reviews: ScopeReview[] = []) {
  const f = bundle.evidence;
  const lines = [
    "# Privacy investigation of " + new URL(f.intent.origin).hostname, "",
    f.startedAt + " · " + STOP[f.stop] + " · " + result.region, "", result.study.line, "", result.coverage, "",
    ...(result.study.omissions ? ["**Untested** · " + result.study.omissions, ""] : []),
    "## " + result.headline.question, "", result.headline.answer, "", result.headline.limit, ""
  ];
  function evidenceFor(q: Pick<Analysis["headline"], "refs">) {
    const pointers = q.refs.flatMap(r => evidenceRows(r).map(path => r.sample.id + " `" + path + "`"));
    if (!pointers.length) return;
    const visits = [...new Set(q.refs.flatMap(r => r.sample.visit ? [r.sample.id] : []))];
    const paths = [...new Set(pointers)];
    if (paths.length <= 2) lines.push("Evidence · " + paths.join(", "), "");
    else lines.push("<details>", "<summary>Evidence · " + visits.join(", ") + "</summary>", "",
      ...paths.map(p => "- " + p), "", "</details>", "");
  }
  evidenceFor(result.headline);
  if (result.flagged?.signalLead) {
    const d = result.flagged;
    if (result.headline.key !== d.kind) lines.push((d.kind === "gpc-ads" ? "Global Privacy Control · " : "Do Not Track · ") + result.flagged.signalLead.answer, "", d.limit, "");
    lines.push("Check the scope of " + d.id + " in the statement review below. Source · " + d.pointer, "");
  }
  lines.push("## Findings", "");
  if (result.government) {
    const { match, task, records, limit } = result.government;
    lines.push("### Public records and agency review", "", task, "", records, "", limit, "");
    if (match) lines.push(match.domain + " · " + match.agency + " · directory dated " + match.scanned.slice(0, 10),
      "", "Source · " + match.source, "", "Source SHA-256 · " + match.sha256, "");
  }
  if (result.highlights.length) lines.push(...result.highlights.map(q => "- " + q.summary), "");
  if (result.visitor) {
    const v = result.visitor;
    lines.push("### " + v.question, "", v.intro, "", v.limit, "", ...v.sections.map(s => "- " + s.answer),
      "", v.next, "", "Interpretation · " + v.reader, "");
    for (const row of v.windows) {
      lines.push("#### " + row.question, "", row.answer, "");
      if (row.outside.details.length) lines.push(DESTINATION_COUNTS, "",
        ...row.outside.details.map(d => "- " + d.detail), "");
      evidenceFor(row);
    }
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
  const host = new URL(f.origin).hostname;
  const answers = investigationBrief(bundle, result, result.all.flatMap(s => traces(s, host)), reviews);
  lines.push("## Questions about this study", "");
  for (const line of answers) lines.push("### " + line.question, "", line.answer, "",
    line.limit, "", line.next, "", "Evidence · " + line.pointers.map(p => "`" + p + "`").join(", "), "");
  lines.push("## Visits by condition", "",
    "Cells count visits with a match out of conclusive visits. The same profile can contribute to more than one page." + (result.sequence.length ? " " + CHOICE_SCOPE : ""), "",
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
    const fields = [...pattern.fields].join(", ");
    lines.push("### " + pattern.key, "", "Fields · " + (fields || (pattern.partialFields ? "Not fully read" : "None decoded")) +
      (fields && pattern.partialFields ? " · partial reading" : ""), "");
    for (const row of result.matrix) lines.push("- " + result.name(row.mode) + " · " + DOCUMENT[row.document] + " · " + ratio(channelCounts(pattern, row)));
    lines.push("");
  }
  lines.push("", "## Statements and discovery", "",
    "These limited matches need context. No match does not mean the site lacks a policy or control.", "");
  for (const [i, { path, visit }] of f.discovery.entries()) {
    lines.push("- " + result.all[i].id + " · " + result.page(result.all[i]) + " · `" + f.origin + path + "` · " +
      (visit.notice ? "topics · " + (visit.notice.topics.join(", ") || "none recognized") : "unavailable") +
      " · control · " + controlName(visit.control) +
      (visit.detail?.routedFrom ? " · localized from `" + visit.detail.routedFrom + "`" : ""));
    const review = visit.detail?.review;
    if (review?.linkedFrom) lines.push("  - Linked from D" + review.linkedFrom);
    if (review?.date) lines.push("  - Document marked " + review.date.label + " " + review.date.day);
    if (visit.notice?.scope) lines.push("  - " + noticeWarning(visit.notice.scope) + " Block SHA-256 · `" + visit.notice.scope.sha256 + "`");
    if (visit.notice) lines.push("  - Normalized text SHA-256 · `" + visit.notice.sha256 + "`" +
      (visit.notice.truncated ? " · truncated" : "") + (visit.detail ? " · " + visit.detail.disclosures + " collapsed disclosures read" : ""));
  }
  if (result.source.mentioned.length) lines.push("", "Catalog names in inspected documents · " + result.source.mentioned.join(", "));
  if (result.source.services.length) {
    lines.push("", "### Names in the documents and default homepage responses", "",
      "A catalog match can be an alias, an example or an exclusion. A missing match cannot establish that a disclosure was omitted.", "");
    for (const item of result.source.services) lines.push("- " + item.name + " · " + item.answer,
      "  - " + item.evidence.ref.sample.id + " · " + item.evidence.basis,
      ...item.terms.map(t => "  - " + t.id + " · Normalized term “" + t.alias + "”" + (t.weak ? " (ambiguous)" : "") +
        " · Text block " + t.block + " · Block SHA-256 " + t.sha256),
      "  - " + item.pointers.map(p => "`" + p + "`").join(", "));
  }
  const claims = claimChecks(bundle, result, reviews);
  for (const d of result.source.withheld) {
    const assessment = claims.find(c => c.id === "scope-" + d.id)!;
    lines.push("", "### " + d.id + " · Withheld from comparison", "", "> " + d.statement.quote, "", readingLabel(assessment), "", d.reasonText,
      "", d.sample.id + " · `" + f.origin + d.sample.step.path + "` · `" + d.pointer + "`",
      ...(d.passage.sha256 ? ["Passage" + (d.passage.block ? " block " + d.passage.block : "") +
        " · SHA-256 `" + d.passage.sha256 + "`"] : []),
      ...(d.context.block !== d.passage.block ? ["Context block " + d.context.block + " · SHA-256 `" + d.context.sha256 + "`"] : []), "");
  }
  for (const d of result.source.statements) {
    const item = claims.find(c => c.id === "statement-" + d.id)!;
    lines.push("", "### " + d.id + " · " + d.task, "", "> " + d.quote, "", d.sample.id + " · `" + f.origin + d.sample.step.path + "`" +
      (d.context ? " · inferred topic · " + d.context.section + " · " + d.context.location + " · passage SHA-256 `" + d.context.sha256 + "`" : ""),
      "", "Statement · `" + d.pointer + "` · " + result.page(d.sample),
      "", (d.review ? "Review in context. " : "") + d.answer, "", d.limit, "", "Follow up · " + d.next, "");
    lines.push(item.schema + " · " + item.id + " · " + item.test, "", item.question, "",
      "**" + readingLabel(item) + "**", "", ...item.exceptions, item.observation ?? "",
      "Assumption · " + item.assumption, "", "Counterevidence and limits · " + item.counter, "",
      item.attribution, "", item.challenge, "");
    if (item.observation) lines.push("Supporting row · `" + item.pointers[0] + "`", "");
    evidenceFor({ refs: d.observations });
    const ids = d.observations.flatMap(r => r.sample.visit ? [r.sample.id] : []);
    if (ids.length) lines.push("", "Compared visits · " + ids.join(", "));
  }
  const reviewed = result.all.filter(s => s.visit?.detail?.review);
  if (reviewed.length) {
    lines.push("", "## Request paths and field categories", "",
      "Route matches require a 2xx response. Request field rows also show attempts. A page match compares an address with the public test page. Only fixed categories are kept. " +
      "A script response cannot prove execution. A Set-Cookie header can overwrite or delete a cookie and can be rejected.", "");
    for (const s of reviewed) {
      const r = s.visit!.detail!.review!;
      lines.push("- " + s.id + " · " + writerLabel(s.visit!));
      for (const [i, field] of r.flows.entries()) lines.push("- " + s.id + " · " + describeFlow(s, field) +
        " · `" + s.path + "/detail/review/flows/" + i + "`");
      if (r.parameters) {
        for (const [i, row] of r.parameters.rows.entries()) lines.push("- Request fields · " + s.id + " · " +
          describeParameters(row) + " · `" + s.path + "/detail/review/parameters/rows/" + i + "`");
        if (r.parameters.omitted) lines.push("- " + s.id + " · additional field rows omitted · " + r.parameters.omitted);
      }
      if (r.limited || r.incompleteRoutes || r.incompleteFields) lines.push("- " + s.id + " · partial route or field coverage");
    }
  }
  lines.push("", "## Destinations", "",
    "Attempts include requests without a confirmed response. Counts include discovery and incomplete attempts. The additional signal pair is excluded. Response counts are 2xx and can include cache hits. " +
    "After confirmation counts responses to requests first observed after confirmation in that document.", "",
    "| Site | Party | Requests | Responses | Scripts | POST | After confirmation | Formats |", "|---|---|---|---|---|---|---|---|");
  for (const r of result.recipients) {
    lines.push("| `" + r.site + "`" + (r.service ? " · " + r.service : "") + " | " + (r.thirdParty ? "third" : "same") + " | " + [r.attempts, r.responses, r.scripts, r.posts, r.after,
      [...r.formats].join(", ") || "—"].join(" | ") + " |");
  }
  const documents = destinationNotes(result);
  if (documents.length) {
    lines.push("", "### Sources for domain labels", "", documents[0].limit, "");
    for (const item of documents) {
      lines.push("- " + item.question + " " + item.answer + " See `" + item.pointers[0] + "`. " + item.next);
    }
  }
  lines.push("", "## What to check next", "", ...result.actions.map(s => "- " + s), "", "## Method", "", ...result.method, "",
    "## Visit index", "", "IDs are comparable only inside one profile. D marks a discovery document. P identifies a profile and visit.", "");
  for (const s of result.all) {
    lines.push("- " + s.id + " · " + (s.profile < 0 ? "Discovery" : result.name(s.mode) + " · round " + s.round) +
      " · " + s.step.role + " · `" + s.step.path + "` · " + (s.reasons.join(", ") || "visit recorded") +
      (s.visit?.beacons.some(b => !b.complete) ? " · incomplete beacon fields" : "") +
      (s.visit ? " · " + requestInventory(s.visit) : "") +
      (s.visit?.incompleteNetwork ? " · incomplete network inventory" : "") +
      (s.visit && routesIncomplete(s.visit) ? " · incomplete route or request field coverage" : "") +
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

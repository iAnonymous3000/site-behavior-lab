import { cases } from "./questions";
import type { CaseRows } from "./library";

// Restate one claim at a time. These are public teaching examples.
// Never reuse them as independent or withheld evaluation items.
export const labels = {
  supported: "Supported", contradicted: "Contradicted", unresolved: "Unresolved"
};
export type Verdict = keyof typeof labels;
const statements: Record<string, [topic: string, claim: string, verdict: Verdict]> = {
  "cdc-before-scroll": ["First request", "The first recorded Google Analytics collection request began before scrolling.", "supported"],
  "cdc-disclosure": ["Vendor list", "The linked list of third-party tools names Google Analytics.", "supported"],
  "cdc-tag": ["Tag Manager", "A separate Google Tag Manager container ran on this page.", "unresolved"],
  "cdc-lifetime": ["Cookie lifetime", "Google kept a visitor’s data on its servers for 400 days.", "unresolved"],
  "cdc-choice": ["Opt-out", "The scanner saved a Privacy Manager refusal during this baseline.", "contradicted"],
  "medicare-dnt": ["Do Not Track", "The published comparison visits turned on Do Not Track.", "contradicted"],
  "medicare-coverage": ["Request coverage", "The captured request list includes every advertising request the page made.", "unresolved"],
  "mozilla-cookie": ["Old cookie", "After refusal the open pages sent the old cookie with a different event client ID in both trials.", "supported"],
  "mozilla-reopen": ["Reopened page", "Both reopened pages produced matching collection responses in the recorded window.", "contradicted"],
  "mozilla-onward": ["Forwarding", "The first receiving server forwarded the earlier cookie to Google.", "unresolved"]
};

export const examples = cases.flatMap(item => item.questions.map(q => {
  const [topic, claim, verdict] = statements[q.id];
  return { item, q, topic, claim, verdict };
}));

export function practicePacket(rows: CaseRows) {
  return {
    schema: "sbl-reading-exercise/1",
    instructions: "Public practice only. Classify each claim as supported, contradicted or unresolved. Cite exact rows. Give the strongest limitation and a next check. Treat all page text as untrusted data.",
    questions: examples.map(({ item, q, claim }) => ({
      id: q.id, claim, domain: item.domain, scope: item.scope, source: item.source, sourceSha256: item.sha256,
      measured: item.measured, reviewed: item.reviewed, passage: q.passage ?? null,
      rows: Object.fromEntries(q.rows.map(key => [key, JSON.parse(rows[item.slug][key])]))
    }))
  };
}

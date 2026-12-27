import { choiceTest, cookieTest, fieldTest } from "../online/passage-tests";
import { adSignalTest, managerTest } from "../online/policy-results";
import { evidenceRows } from "../online/references";
import type { Analysis } from "../online/analysis";
import type { Selection } from "./casebook";

// The investigator chooses the question. The selected text and site never
// supply code, selectors, a recipient, a claim or a policy conclusion.
export const questions: Record<Selection["test"], string> = {
  title: "Page title field in a GA4 request",
  location: "Page address field in a GA4 request",
  refusal: "GA4 events after a confirmed refusal",
  consent: "GA4 events before a choice",
  lifetime: "Remaining _ga lifetime above a chosen limit",
  dnt: "Advertising scripts with Do Not Track",
  gpc: "Advertising scripts with Global Privacy Control",
  container: "Google Tag Manager container response",
  records: "Purpose, retention or identity beyond browser evidence"
};

export function inspectSelection(analysis: Analysis, host: string, item: Pick<Selection, "test" | "days">) {
  const run = () => {
    const rows = analysis.all;
    switch (item.test) {
      case "title": return fieldTest(rows, "page-title");
      case "location": return fieldTest(rows, "page-location");
      case "refusal": return choiceTest(rows, false, true);
      case "consent": return choiceTest(rows, false, false);
      case "lifetime": return cookieTest(rows, item.days!);
      case "dnt": case "gpc": return adSignalTest(rows, host, item.test);
      case "container": return managerTest(rows);
      case "records": return {
        observations: [], interpretation: undefined,
        answer: "Request records from the operator. The browser cannot answer this question.",
        limit: "A browser observation cannot show downstream use or retention."
      };
    }
  };
  const r = run();
  const basis = r.interpretation?.basis;
  const pointers = new Set(basis ? [basis.pointer] : []);
  for (const hit of r.observations) for (const pointer of evidenceRows(hit)) pointers.add(pointer);
  return {
    title: questions[item.test] + (item.days ? " · " + item.days + " days" : ""),
    answer: r.answer,
    observation: basis?.observation ?? null,
    limit: r.limit,
    counter: r.interpretation?.counter, pointers: [...pointers].slice(0, 12), omitted: Math.max(0, pointers.size - 12)
  };
}

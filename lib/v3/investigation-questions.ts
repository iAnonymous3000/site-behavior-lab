/** Short, repeatable questions for *any* v3 visit. The same answer and
 * pointers appear in the browser, Markdown and machine-readable findings.
 * Addresses and page strings are resolved by the local reader only. */
import { armCountDisplayV3 } from "./count-format";
import { describeConsentEvidenceV3 } from "./report-evidence";
import { describeGpcEvidenceV3 } from "./comparison-presentation";
import { isConsentClickTimeUnavailableV3, type ScanArmV3 } from "./schema";
import { typingEvidenceV3 } from "./typing-evidence";

type Topic = "destinations" | "before-choice" | "consent" | "storage" | "typing" | "signals" | "api" | "alias";
export function outsideResponse(r: ScanArmV3["network"][number]) {
  return r.thirdParty && !r.shields.blocked && !r.fromServiceWorker && r.method !== "OPTIONS" &&
    r.status !== null && r.status >= 200 && r.status < 300;
}

export type VisitQuestion = {
  topic: Topic;
  question: string;
  answer: string;
  limit: string;
  evidence: string[];
  exampleRequests: number[];
};

export function investigationQuestions(arm: ScanArmV3, path: string, eligible: boolean): VisitQuestion[] {
  const questions: VisitQuestion[] = [];
  function note(topic:Topic,question:string,answer:string,limit:string,source:string[],rows:number[] = []) {
    const exampleRequests = rows.slice(0,5);
    const evidence = [...source,...exampleRequests.map(n => "network/" + n)].map(k => path + "/" + k);
    questions.push({topic,question,answer,limit,evidence,exampleRequests});
  }
  function count(probe:keyof ScanArmV3["probes"],n:number,singular:string,plural:string) {
    const coverage = armCountDisplayV3(arm,probe);
    const complete = eligible && !coverage.partial;
    if (coverage.label || (!n && !complete)) return null;
    return (complete ? "" : "At least ") + n + " " + (n===1 ? singular : plural);
  }
  const contact = arm.consent.interaction;
  const at = contact.clickedAtMs;
  const click = arm.consent.mode!=="observe" && contact.attempted && contact.clicked &&
    !isConsentClickTimeUnavailableV3(arm.consent) && typeof at==="number" && at>=0 && at<=arm.durationMs ? at : null;
  const reached = new Map<string,number>();
  const before = new Map<string,number>();
  if(!armCountDisplayV3(arm,"network").label) arm.network.forEach((r,i)=>{
    if (!outsideResponse(r)) return;
    if(!reached.has(r.domain)) reached.set(r.domain,i);
    if(click!==null && r.startedAtMs<click && !before.has(r.domain)) before.set(r.domain,i);
  });
  const hosts=(n:number)=>count("network",n,"third-party host","third-party hosts");
  const outside = hosts(reached.size);
  const earlier = hosts(before.size);
  note("destinations","Which outside hosts had successful responses?",
    outside ? outside+" with a 2xx response in the recorded rows." : "Coverage was insufficient to count successful responses.",
    "Only final hosts are counted here. Redirects, preflights, blocked rows and service-worker responses are excluded. A response can be cached.",
    ["network","probes/network"],[...reached.values()]);
  if (click!==null) note("before-choice","What started before the consent click?",
    earlier ? earlier+" with a qualifying request that started before the click sample." : "The pre-click count is unknown.",
    "A click time is approximate. A request could have finished later. This cannot prove a stored decision.",
    ["consent/interaction","network"],[...before.values()]);
  note("consent","What did the consent check establish?",describeConsentEvidenceV3(arm.consent),
    "To test persistence, confirm the saved choice and open a new document in the same profile.",
    ["consent","probes/consent"]);
  // The scanner rounds to tenths of a day. A short expiry can round
  // to zero while remaining distinct from a session cookie.
  const persisted=arm.cookies.filter(c=>c.session===false);
  const stored=count("cookies",persisted.length,"cookie","cookies");
  const other=count("cookies",persisted.filter(c=>c.thirdParty).length,"third-party cookie","third-party cookies");
  note("storage","Which cookies had an explicit expiry?",
    stored ? stored+" with an explicit expiry. "+
      (other ? other+" in that group." : "The third-party count is unknown.") : "The persistent cookie count is unknown.",
    "Short lifetimes can round to zero days. Expiry does not establish later use or server retention.",
    ["cookies","probes/cookies"]);
  const typing=typingEvidenceV3(arm);
  const matched=typing.observed;
  note("typing","Did a test value appear before submission?",
    matched ? (typing.covered && eligible ? "" : "At least ")+ matched +
      (matched===1 ? " outgoing match for a synthetic value." : " outgoing matches for synthetic values.") :
      !arm.conditions.activeInputProbe ? "Typing was disabled." :
      !typing.exercised ? "No eligible field was exercised." :
      typing.covered && eligible ? "No matching transmission was detected in the tested fields." :
        "Coverage was incomplete. The result is unknown.",
    "The check covers selected values, formats and observation windows. An outgoing match cannot establish receipt.",
    ["keystrokes","probes/keystrokes","probes/websockets"]);
  note("signals","Was Global Privacy Control visible?",describeGpcEvidenceV3(arm),
    "A signal seen in the browser cannot show how a server interpreted it.",
    ["conditions","network",...(typeof arm.gpcPageReadback==="boolean"?["gpcPageReadback"]:[])]);
  note("api","Which browser features were queried?",
    (count("fingerprinting",arm.fingerprinting.length,"recorded signal group","recorded signal groups") ??
      "The number of signal groups is unknown")+".",
    "Signal groups are different from individual calls. API activity alone cannot establish fingerprinting intent or transmission.",
    ["fingerprinting","probes/fingerprinting"]);
  note("alias","Did a site hostname point to another domain?",
    (count("cname",arm.cnameCloaks.length,"recorded DNS alias finding","recorded DNS alias findings") ??
      "The alias count is unknown")+".",
    "Alias checks cover supported DNS records. A shared service or DNS alias alone cannot establish tracking.",
    ["cnameCloaks","probes/cname"]);
  return questions;
}

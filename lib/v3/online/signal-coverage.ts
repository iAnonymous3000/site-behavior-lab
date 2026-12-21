import { sendsGpc } from "../journey/plan";
import { response } from "../journey/findings";
import { collectionEvidence } from "./collection";
import type { Reference, Sample } from "./observations";
import type { Finding } from "./outcomes";
import type { Visit } from "./record";

/** The document, each additional request and each sampled JavaScript
 * context are different observations. Never fill a missing signal with
 * the intended configuration or infer server behavior from it. */
export function signalRecord(v: Visit) {
  const document = v.observed.requests.find(r => r.kind === "document");
  const { matches, flows } = collectionEvidence(v);
  const requests = new Set([...matches.filter(response).map(r => r.position), ...flows.map(f => f.position)]);
  const headers = v.observed.requests.filter(r => requests.has(r.position) && r.wire);
  const contexts = v.detail?.review?.contexts;
  return {
    documentGpc: document?.wire?.gpc ?? null, pageGpc: v.observed.gpc,
    documentDnt: document?.wire?.dnt ?? null, pageDnt: v.observed.dnt,
    requests: requests.size, withGpc: headers.filter(r => r.wire?.gpc).length,
    withoutGpc: headers.filter(r => r.wire?.gpc === false).length,
    unreadable: requests.size - headers.length,
    contexts: contexts ?? null
  };
}

export function signalCoverage(all: Sample[]): Finding[] {
  const tested = all.filter(s => s.profile >= 0 && s.usable && !!s.visit && sendsGpc(s.mode));
  if (!tested.length) return [];
  const checks = tested.map(s => signalRecord(s.visit!));
  const targets = tested.filter(s => s.mode !== "gpc-header");
  const contexts = targets.flatMap(s => s.visit!.detail?.review?.contexts?.rows ?? []);
  const partial = targets.filter(s => {
    const coverage = s.visit!.detail?.review?.contexts;
    return !coverage || coverage.limited;
  });
  const refs: Reference[] = tested.map(sample => {
    const v = sample.visit!;
    const { matches, flows } = collectionEvidence(v);
    const positions = new Set([...matches.filter(response), ...flows].map(r => r.position));
    return { sample, flows, matches: v.observed.requests.filter(r => r.kind === "document" || positions.has(r.position)) };
  });
  const sum = (key: "requests" | "withGpc" | "withoutGpc" | "unreadable") =>
    checks.reduce((n, x) => n + x[key], 0);
  const findings: Finding[] = [{
    key: "gpc-transmission", question: "Where could the GPC signal be verified?",
    answer: "On usable GPC visits, " + checks.filter(x => x.documentGpc).length + "/" + tested.length +
      " document requests had Sec-GPC. For " + sum("requests") + " recognized analytics or ad requests with 2xx responses, " +
      sum("withGpc") + " had the signal, " + sum("withoutGpc") + " lacked it and " + sum("unreadable") +
      " had no readable header record. This includes header-only trials.",
    limit: "These are browser header observations for supported requests. Delivery to other services and the handling of an opt-out require separate evidence.",
    refs
  }];
  if (targets.some(s => s.visit!.detail?.review?.contexts !== undefined)) {
    findings.push({
      key: "gpc-visible", question: "Could embedded pages and workers read GPC?",
      answer: "On visits with the GPC property enabled, it was on in " + contexts.filter(x => x.gpc === "on").length +
        " of " + contexts.length + " sampled contexts outside the main page. Off or unset · " +
        contexts.filter(x => x.gpc === "off" || x.gpc === "unset").length + ". Unreadable · " +
        contexts.filter(x => x.gpc === "unknown").length + ". Visits with limited context coverage · " +
        partial.length + "/" + targets.length + ".",
      limit: "Sampled near the end. A page can alter a property. Workers and frames can end before inspection. The worker property is not simulated.",
      refs: targets.map(sample => ({ sample, matches: [], contexts: true }))
    });
  }
  return findings;
}

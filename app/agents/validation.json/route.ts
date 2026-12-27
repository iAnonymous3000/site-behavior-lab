import { publishedCoverage, controlledSample, currentReplay, previousReplay, reviewControls, onlineSample, previousOnlineSample, receiverReplay, policyExamples } from "@/app/methodology/validation-data";
import { siteUrl } from "@/lib/site-url";
import { evaluateV3Detectors } from "@/lib/v3-detector-evaluation";
import { SCANNER_V3_VERSION } from "@/lib/v3/scanner/version";

export const dynamic = "force-static";

// Generated with the current reader. The source manifest identifies the older
// scanner separately. Constructed messages never enter the site denominators.
export function GET(): Response {
  const publication = publishedCoverage();
  const policy = policyExamples();
  const controls = reviewControls();
  const links = (data: typeof policy) => data.examples.map(({ id, url, sha256, bytes }) => ({ id, url, sha256, bytes }));
  return Response.json({
    schema: "sbl-validation/1",
    methodology: siteUrl("/methodology/#validation"),
    publication: { ...publication, manifestUrl: siteUrl("/v3/manifest.json") },
    constructedMessages: { scannerVersion: SCANNER_V3_VERSION, ...evaluateV3Detectors() },
    controlledPairs: controlledSample(),
    onlineReceiver: onlineSample(),
    priorOnlineReceiver: previousOnlineSample(),
    // Keep the v1 fields above pinned to the original December 25 and 26 comparisons.
    receiverReplay: receiverReplay(),
    replayResults: currentReplay(),
    previousReplayResults: previousReplay(),
    policyExamples: { ...policy, examples: links(policy) },
    reviewControls: { ...controls, examples: links(controls) },
    fieldAccuracy: null,
    limits: [
      "No independent field labels. Do not infer accuracy from coverage or repeatability.",
      "Receiver totals cover selected routes on controlled pages. Two recovered page views still lack a verified sender.",
      "The policy and parameter controls use synthetic sites. Only the investigator can confirm applicability in a private case.",
      "The message tests include known development examples and inspection limits.",
      "Each detector's miss denominator is truePositive + falseNegative. False alarms use trueNegative + falsePositive.",
      "Interpretation compares source records with the current findings. The typing phase marker is not a network cutoff."
    ]
  });
}

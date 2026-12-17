import { readFileSync } from "node:fs";
import path from "node:path";
import { sitePagesBasePath } from "@/lib/site-url";
import { evaluateV3Detectors } from "@/lib/v3-detector-evaluation";
import { SCANNER_V3_VERSION } from "@/lib/v3/scanner/version";
import { auditV3Coverage } from "@/lib/v3/measurement-coverage";

const labels = {
  network: "Network requests",
  keystrokes: "Typing test",
  beacons: "Analytics events",
  consent: "Consent controls",
  fingerprinting: "Fingerprinting",
  cname: "Domain aliases",
  policy: "Policy comparison"
};

// Run against the built scanner and the manifest shipped alongside this page.
// Only the aggregate results reach the browser.
function DetectorChecks() {
  const { cases } = evaluateV3Detectors();
  const controls = cases.filter(row => row.group !== "limited");
  const limits = cases.filter(row => row.group === "limited");
  const matched = controls.filter(row =>
    row.expected !== "unknown" && row.expected === row.observed &&
    (!row.expectedLabel || (row.labels.length === 1 && row.labels[0] === row.expectedLabel))
  ).length;
  const missedTyping = limits.some(row =>
    row.id === "late-body" && row.expected === "present" && row.observed === "absent" && row.incompleteInspection
  );
  const unscored = limits.filter(row => row.expected === "unknown" || row.observed === "unknown").length;
  return (
    <>
      <h3>Controlled tests · <code>{SCANNER_V3_VERSION}</code></h3>
      <p>
        The typing and analytics detectors matched the expected results in{" "}
        <strong>{matched} of {controls.length} examples</strong>. We supplied messages with known
        contents, including WebSocket opening URLs, Base64-encoded SHA-256 hashes, Meta Pixel multipart
        forms and Adobe Edge events. We also tested blank contact fields, Google Ads script downloads
        and browser permission checks that resemble tracking messages.
      </p>
      <p>
        We separately tested {limits.length} large or incomplete messages.{" "}
        {missedTyping && <>The typing detector missed a value beyond its inspection limit. </>}
        {unscored > 0 && <>We could not score {unscored} cases because we lacked a known answer or a usable prediction. </>}
        An incomplete read cannot establish that a site sent nothing.
      </p>
    </>
  );
}

function PublishedCoverage() {
  const read = (file: string) => readFileSync(path.join(process.cwd(), "public", "v3", file));
  const sample = auditV3Coverage(read("manifest.json"), read);
  const rows = sample.coverage.toSorted((a, b) => b.coveredBaselines - a.coveredBaselines);
  const policy = rows.find(row => row.family === "policy")!;
  return (
    <>
      <h3>Published examples · <code>{sample.scannerVersion}</code></h3>
      <p>
        We checked {sample.baselines} baseline visits across {sample.sites} sites. The bars show
        how many visits captured enough evidence for each check. They do not measure accuracy.
      </p>
      <dl className="method-bars" aria-label="Baseline visits with enough evidence">
        {rows.map(({ family, coveredBaselines }) => (
          <div key={family}>
            <dt>{labels[family]}</dt>
            <dd>
              <span aria-hidden="true"><i style={{ width: `${100 * coveredBaselines / sample.baselines}%` }} /></span>
              {coveredBaselines} of {sample.baselines}
            </dd>
          </div>
        ))}
      </dl>
      {policy.reported.complete > policy.coveredBaselines && (
        <p className="method-note">
          The scanner read {policy.reported.complete} policies. Only {policy.coveredBaselines} visits
          also had the evidence needed to compare policy text with observed contacts.
        </p>
      )}
      <h3>Can we reproduce a result?</h3>
      <p>
        {sample.candidateTriplets === 0
          ? "No site in this sample has three matching baseline visits."
          : `${sample.candidateTriplets} of ${sample.sites} sites have three candidate baseline visits.`}{" "}
        {sample.comparisonArmsIgnored > 0 &&
          <>The {sample.comparisonArmsIgnored} comparison visits do not count as repeats. </>}
        Measuring repeatability requires fresh browsers, the same settings and a record of failed attempts.
      </p>
      <nav className="method-links" aria-label="Validation sources">
        <a href={`${sitePagesBasePath()}/v3/manifest.json`}>Sample manifest</a>
        <a href="#detector-calibration">Accuracy study requirements</a>
      </nav>
    </>
  );
}

export function ValidationResults() {
  return (
    <section className="legal-section" id="validation">
      <h2>Validation and reliability</h2>
      <DetectorChecks />
      <PublishedCoverage />
    </section>
  );
}

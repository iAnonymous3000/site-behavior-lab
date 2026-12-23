import { readFileSync } from "node:fs";
import path from "node:path";
import { summarizeRepeatabilitySnapshot } from "@/lib/v3-repeatability-snapshot";
import type { exampleSnapshot } from "../../research/v3-fieldwork/attempt-ledger";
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
        contents, including WebSocket opening URLs, gzip-compressed binary WebSocket messages,
        Base64-encoded SHA-256 hashes, Meta Pixel multipart
        forms, GA4 contact fields and Adobe Edge events. We also tested populated and blank email
        fields in forms for seven analytics services, Google Ads request paths, empty batches,
        browser permission checks and ordinary files whose paths resemble analytics endpoints.
        These known examples guided the fixes. They cannot estimate error rates on real sites.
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
  const network = rows.find(row => row.family === "network")!;
  const policy = rows.find(row => row.family === "policy")!;
  return (
    <>
      <h3>Published examples · <code>{sample.scannerVersion}</code></h3>
      <p>
        We checked {sample.baselines} baseline visits across {sample.sites} sites. The bars show
        how many visits captured enough evidence for each check. They do not measure accuracy.
      </p>
      {sample.typingOff && (
        <p className="method-note">The typing test was switched off in every published baseline visit.
          These visits cannot show whether typing would have been transmitted.</p>
      )}
      {sample.selection ? (
        <p>
          We published {sample.baselines} of {sample.selection.attempted} attempted homepage visits.
          {sample.selection.omitted.length > 0 && <> The excluded visits were{" "}
            {sample.selection.omitted.map(row => row.host + " (" + row.reason + ")").join(" and ")}.</>}
          {sample.selection.source && <> See the <a href={sample.selection.source}>publication record</a>.</>}
        </p>
      ) : <p>The publication did not record how many homepages were attempted.</p>}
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
      {network.reported.complete > network.coveredBaselines && (
        <p className="method-note">
          The scanner recorded {network.reported.complete} complete network logs. Only{" "}
          {network.coveredBaselines} visits also met the requirements for this chart, including
          a stable page and completion of any requested scroll check.
        </p>
      )}
      {policy.reported.complete > policy.coveredBaselines && (
        <p className="method-note">
          The scanner read {policy.reported.complete} policies. Only {policy.coveredBaselines} visits
          also had the evidence needed to compare policy text with observed contacts.
        </p>
      )}
      <p>
        {sample.candidateTriplets === 0
          ? "No site in this sample has three matching baseline visits."
          : `${sample.candidateTriplets} of ${sample.sites} sites have three candidate baseline visits.`}{" "}
        {sample.comparisonArmsIgnored > 0 &&
          <>The {sample.comparisonArmsIgnored} comparison visits do not count as repeats. </>}
        See the <a href="#repeatability">separate repeat visits</a> for a same-settings comparison.
      </p>
      <nav className="method-links" aria-label="Validation sources">
        <a href={`${sitePagesBasePath()}/v3/manifest.json`}>Sample manifest</a>
        <a href="#detector-calibration">Accuracy study requirements</a>
      </nav>
    </>
  );
}

type Snapshot = ReturnType<typeof exampleSnapshot>;
const study = "research/v3-fieldwork/examples-2026-12-17.json";
const source = "https://github.com/iAnonymous3000/site-behavior-lab/blob";

function VisitRow({ site }: { site: Snapshot["sites"][number] }) {
  const { metrics, reasons } = site.network;
  const reason = reasons.includes("missing") ? "Missing visit"
    : reasons.includes("destination-changed") ? "Destination changed"
    : reasons.includes("document-changed") ? "Page changed during a visit"
    : reasons.includes("load") ? "Page load incomplete"
    : reasons.includes("network") ? "Network capture incomplete"
    : reasons.includes("scroll") ? "Scroll incomplete" : "Insufficient evidence";
  return (
    <tr>
      <th scope="row">{site.domain}</th>
      {metrics ? (
        <>
          <td>{metrics.visits.map(v => v.totalRequests).join(" / ")}</td>
          <td>{metrics.minimumJaccard < 1 ? "Changed" :
            metrics.visits[0].thirdPartyDomains ? "Same set" : "None recorded"}</td>
        </>
      ) : <td colSpan={2}>Excluded · {reason}</td>}
    </tr>
  );
}

function RepeatVisits() {
  const snapshot: Snapshot = JSON.parse(readFileSync(path.join(process.cwd(), study), "utf8"));
  const result = summarizeRepeatabilitySnapshot(snapshot);
  const npr = snapshot.sites.find(site => site.domain === "npr.org")?.network.metrics;
  return (
    <section className="legal-section" id="repeatability">
      <h2>What changed across three visits?</h2>
      <p>
        On December 17, 2026, we used <code>{snapshot.scannerVersion}</code> to visit {result.sites} public
        homepages three times each. We opened a fresh browser each time and kept the settings the same.
        We could compare all three visits on <strong>{result.eligible} of {result.sites} sites</strong>.
      </p>
      <div className="method-counts">
        <div><strong>{result.changedRequests}</strong> <span>sites varied in total requests</span></div>
        <div><strong>{result.varyingDomains}</strong> <span>sites varied in third-party domains</span></div>
      </div>
      {npr && (
        <p>
          On NPR, we recorded <strong>{npr.visits[0].totalRequests}, {npr.visits[1].totalRequests} and{" "}
          {npr.visits[2].totalRequests} requests</strong> with Global Privacy Control off each time.
          With this much variation, a difference between two visits alone cannot tell us
          whether the signal caused it.
        </p>
      )}
      <p>
        Of the {result.eligible} comparable sites, {result.allEmpty} recorded no third-party domains
        on any visit. Another {result.stableNonempty} recorded the same third-party domains each time.
        A swap counts as a change even if the total stays the same.
      </p>
      <details className="method-repeats">
        <summary>See results and exclusions for all {result.sites} sites</summary>
        <table>
          <caption>Recorded requests in visit order and changes in the third-party domain set</caption>
          <thead>
            <tr><th scope="col">Site</th><th scope="col">Requests</th><th scope="col">Third-party domains</th></tr>
          </thead>
          <tbody>
            {snapshot.sites.toSorted((a, b) => a.domain.localeCompare(b.domain, "en")).map(site =>
              <VisitRow key={site.domain} site={site} />
            )}
          </tbody>
        </table>
      </details>
      <p>
        We enabled scrolling and left Shields off. The scanner did not type, choose a consent option
        or fetch the privacy policy. We waited at least five minutes between visits to each site.
        These were existing examples
        from one network location. Page content, timing, the network and the scanner can all affect
        the results. A recorded request does not prove delivery.
      </p>
      <nav className="method-links" aria-label="Repeat visit evidence">
        <a href={`${source}/main/${study}`}>Results by site (JSON)</a>
        <a href={`${source}/${snapshot.buildCommit}/research/v3-fieldwork/README.md#december-17-2026-development-sample`}>Original plan</a>
      </nav>
    </section>
  );
}

export function ValidationResults() {
  return (
    <>
      <section className="legal-section" id="validation">
        <h2>Validation and reliability</h2>
        <DetectorChecks />
        <PublishedCoverage />
      </section>
      <RepeatVisits />
    </>
  );
}

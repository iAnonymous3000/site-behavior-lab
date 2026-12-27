import { readFileSync } from "node:fs";
import path from "node:path";
import { summarizeRepeatabilitySnapshot } from "@/lib/v3-repeatability-snapshot";
import type { exampleSnapshot } from "../../research/v3-fieldwork/attempt-ledger";
import { sitePagesBasePath } from "@/lib/site-url";
import { evaluateV3Detectors, type countDetectorCases } from "@/lib/v3-detector-evaluation";
import { SCANNER_V3_VERSION } from "@/lib/v3/scanner/version";
import { publishedCoverage, controlledSample, currentReplay, previousReplay, reviewControls, onlineSample, previousOnlineSample, receiverReplay, policyExamples } from "./validation-data";

const labels = {
  network: "Network requests",
  keystrokes: "Typing test",
  beacons: "Analytics events",
  consent: "Consent controls",
  fingerprinting: "Fingerprinting",
  cname: "Domain aliases",
  policy: "Policy comparison"
};

function Outcomes({ caption, rows }: {
  caption: string;
  rows: (ReturnType<typeof countDetectorCases> & { label: string })[];
}) {
  return <div className="method-repeats">
    <table>
      <caption>{caption} Misses use known positives. False alarms use known negatives.
        Unknowns are outside both denominators.</caption>
      <thead><tr><th scope="col">Check</th><th scope="col">Misses</th>
        <th scope="col">False alarms</th><th scope="col">Unknown</th></tr></thead>
      <tbody>{rows.map(c => <tr key={c.label}>
        <th scope="row">{c.label}</th>
        <td>{c.falseNegative} / {c.truePositive + c.falseNegative}</td>
        <td>{c.falsePositive} / {c.trueNegative + c.falsePositive}</td>
        <td>{c.unknownPrediction + c.unknownReference}</td>
      </tr>)}</tbody>
    </table>
  </div>;
}

// Run against the built scanner and the manifest shipped alongside this page.
// Only the aggregate results reach the browser.
function DetectorChecks() {
  const { cases, summaries } = evaluateV3Detectors();
  const detectors = { typing: "Typing", beacon: "Analytics or ads", contact: "Contact fields" };
  const controls = cases.filter(row => row.group !== "limited");
  const limits = cases.filter(row => row.group === "limited");
  const matched = controls.filter(row =>
    row.expected !== "unknown" && row.expected === row.observed &&
    (!row.expectedLabel || (row.labels.length === 1 && row.labels[0] === row.expectedLabel))
  ).length;
  const found = (id: string) => limits.some(row => row.id === id && row.expected === "present" && row.observed === "present");
  const missed = limits.some(row => row.id === "plain-524289-sent" && row.expected === "present" &&
    row.observed === "absent" && row.incompleteInspection);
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
        {found("late-body") && <>The detector found a literal value after 130,000 characters. </>}
        {found("plain-524288-sent") && <>The typing detector found the test value at the end of a 512 KiB plain text upload. </>}
        {missed && <>The detector missed the value in a 524,289-byte upload, one byte over the limit. </>}
        {unscored > 0 && <>We could not score {unscored} cases because we lacked a known answer or a usable prediction. </>}
        An incomplete read cannot establish that a site sent nothing.
      </p>
      <Outcomes caption="All constructed messages, including the large or incomplete examples."
        rows={summaries.map(({ detector, counts }) => ({ label: detectors[detector], ...counts }))} />
      <p>Incorrect event labels on detected positives · {summaries.reduce((n, s) => n + s.wrongLabels.length, 0)}.
        Run <code>npm run test:v3:detectors</code> to inspect each example and the source hashes.</p>
    </>
  );
}

function ControlledChecks() {
  const sample = controlledSample();
  const online = onlineSample();
  const prior = previousOnlineSample();
  const replay = receiverReplay();
  const previous = previousReplay();
  const earlier = policyExamples();
  const policy = reviewControls();
  const { parameters } = policy;
  const { core, extensions } = currentReplay();
  const visits = sample.pairs.flatMap(p => p.visits);
  const received = visits.reduce((n, v) => n + v.received, 0);
  const counted = visits.reduce((n, v) => n + v.counted, 0);
  const windows = [...new Set(sample.scrollWindows.pairs.map(p => p.waitMs))].map(wait => {
    const visits = sample.scrollWindows.pairs.filter(p => p.waitMs === wait).flatMap(p => p.visits);
    return { wait, visits: visits.length, received: visits.filter(v => v.receivedTimersMs.includes(2700)).length };
  });
  return <>
    <h3>Did the receiver see the same requests?</h3>
    <p>On December 26, 2026 we ran four pairs of visits in Chromium {sample.engineVersions.chromium}
      {" "}with <code>{sample.scannerVersion}</code>. Our local server recorded <strong>{received} requests</strong>.
      The scanner counted {counted}. Each visit used a fresh browser context. Four separate notice reads are outside those totals.</p>
    <p>We designed the page to change. The differences with GPC on, in order,
      were {sample.pairs.map(p => p.difference).join(", ")} requests. This checks both directions of change.
      The sample cannot predict how other sites respond to GPC.</p>
    <details className="method-repeats">
      <summary>Check the seven controlled results</summary>
      <Outcomes caption="One scripted behavior per check. The checks share visits. The alias test uses two supplied DNS answers. Only baseline visits read a notice."
        rows={sample.detectors.map(d => ({label: labels[d.family], ...d}))} />
      <p>One server counted the synthetic requests independently of the scanner. We supplied the page,
        control labels and notice text. Repeated fixtures cannot establish accuracy on other websites.</p>
      <h4>Does the wait after scrolling matter?</h4>
      <p>In a separate experiment, a local page scheduled a request 2.7 seconds after it reached
        the bottom. The receiver and scanner agreed on which requests occurred.</p>
      <ul>{windows.map(w => <li key={w.wait}>After a {w.wait / 1000}-second wait · {w.received} of {w.visits} visits
        included the request.</li>)}</ul>
      <p>Neither wait captured the request scheduled for 4.5 seconds. A complete log can still
        miss what a person who stayed longer would see.</p>
      <p>Reproduce with <code>npm run test:v3:fieldwork -- --controlled-pairs</code>.
        Launch order and elapsed times can vary.</p>
    </details>
    <h3>Did the online investigation record what reached the test server?</h3>
    <p>Current collector · <code>{replay.producer}</code>. Latest core replay · <code>{replay.latestReplay}</code>.
      The 13 core scenarios used {core.visits} controlled visits per run.</p>
    <ul>{[prior, online, previous.core, core].map(run => <li key={run.protocol}>
      <code>{run.protocol}</code> · <strong>{run.observed.pageViews} of {run.received.pageViews} page views</strong> recorded ·{" "}
      {run.matchingNonzero} nonzero and {run.matchingZeros.toLocaleString("en-US")} zero counts matched ·{" "}
      {run.gaps.length} differences
    </li>)}</ul>
    <p>The December 25 run missed two page views from a dedicated worker. Both December 26 runs
      and the December 27 replay include the responses. Only the test page identifies their sender.
      Versions 8, 9 and 11 used different fixture code and the same core evaluator.</p>
    <p>Four extra cases cover a same-origin frame, an open shadow root, a notice directory and partially
      read fields. The last case adds two counters. Across {extensions.visits} separate visits in version 11,{" "}
      {extensions.matchingNonzero} nonzero and {extensions.matchingZeros} zero counts matched.
      The version 9 recordings are also available below.</p>
    <p>In all {core.scenarios + extensions.scenarios} version 11 exercises, the browser made{" "}
      {core.visits + extensions.visits} visits. We checked {core.headerChecks + extensions.headerChecks} document
      headers and {core.collectionComparisons + extensions.collectionComparisons} groups of visits against the local
      server. The same site can behave differently on a later visit. These checks cannot establish a field error rate.</p>
    <details className="method-repeats">
      <summary>Recheck the recordings without installing the Lab</summary>
      <p>Each download pairs synthetic studies with server counters. The two records share
        visit numbers. In the core <code>contexts</code> scenario, compare visits 4 and 5.
        The server counted one page view on each visit. The version 7 browser record
        was incomplete for both.</p>
      <nav className="method-links" aria-label="Controlled receiver recordings">
        {replay.archives.map(archive => <a key={archive.id} href={new URL(archive.url).pathname} download>
          {archive.date} · {archive.id} · compressed JSON ({Math.ceil(archive.bytes / 1024)} KiB)
        </a>)}
        <a href={replay.verifier} rel="noreferrer">Inspect the Python verifier</a>
      </nav>
      <p>Save the verifier beside all six downloads. From that directory run{" "}
        <code>python3 -I -S verify-receiver-samples.py .</code> It checks the file digests,
        then compares each visit offline. This checks the recorded counts.
        It cannot establish that the collector captured every event.</p>
    </details>
    <h3 id="policy-examples">How can I check a policy finding myself?</h3>
    <p>These two unsigned <code>{policy.protocol}</code> studies use an invented website. All requests
      stayed on the test machine. The same page sent a title field and set a cookie in both studies.
      The final paragraph changes who the notice describes.</p>
    <p>Download one study. In <a href={sitePagesBasePath() + "/investigate/"}>Investigate</a>, choose <strong>Open report</strong>,
      then <strong>Site statements</strong>. The first study shows <strong>Scope not checked</strong>.
      Only an investigator can confirm that a passage applies, in a private case with a matching copy.
      Inspect the request for the page title and the lifetime of the cookie. The second notice describes
      a fictional service. Its text matches the recorded copy, but none of its four statements can be
      applied to this visit. Neither study can tell us how the operator uses identity data.</p>
    {policy.examples.map((entry, i) => <details className="method-repeats" key={entry.id}>
      <summary>{i ? "2 · Notice with a qualification" : "1 · Direct notice"}</summary>
      <nav className="method-links" aria-label={i ? "Qualified policy study" : "Direct policy study"}>
        <a href={new URL(entry.url).pathname} download>Download {i ? "qualified" : "direct"} study
          {" "}· JSON ({Math.ceil(entry.bytes / 1024)} KiB)</a>
      </nav>
      <p>Copy the text below into <strong>Check a policy copy</strong>. Select document D2.</p>
      <blockquote>{entry.notice.split("\n\n").map(line => <p key={line}>{line}</p>)}</blockquote>
    </details>)}
    <p><a download href={new URL(policy.counterUrl).pathname}>Download both notice texts, all three study digests and
      server counts (JSON)</a>. The server counted requests. The remaining cookie lifetime comes from the browser.</p>
    <details className="method-repeats">
      <summary>Compare with the earlier version 10 examples</summary>
      <p>These use the same two texts. Opening the older files applies the current reader to those visits.</p>
      <nav className="method-links" aria-label="Earlier policy examples">
        {earlier.examples.map(e => <a key={e.id} download href={new URL(e.url).pathname}>Version 10 · {e.id}</a>)}
        <a download href={new URL(earlier.counterUrl).pathname}>Version 10 counts and texts</a>
      </nav>
      <p><code>python3 -I -S verify-receiver-samples.py --policy {earlier.sha256} .</code></p>
    </details>
    <h3>What can the Lab say about an unfamiliar request?</h3>
    <p>On {parameters.visits} separate visits, an invented site sent five requests each time. One included
      a web address, one used a field name suggesting an identifier and one used a title field in a path.
      Another had an unreadable body. The fifth received an error. The test server sent{" "}
      {parameters.sent204} successful responses and {parameters.sent503} errors. The Lab found a specific
      clue in 27 successful requests and marked the other nine bodies partial. It counted none of the
      error responses as a success.</p>
    <p><a download href={new URL(parameters.url).pathname}>Download the request study (JSON)</a> and
      open it in Investigate. These are clues about the structure of a request. They cannot establish
      identity, purpose or what the recipient kept.</p>
    <details className="method-repeats">
      <summary>Check the 22 policy visits and nine request visits independently</summary>
      <p>The server counts match on the ten visits shared by both studies. The first notice prompted
        two extra visits. That report compares three default visits with three Do Not Track visits.</p>
      <p>Save both notice studies, the request study, the counts and the{" "}
        <a href={replay.verifier} rel="noreferrer">Python verifier</a> in the same directory. Run</p>
      <p><code>python3 -I -S verify-receiver-samples.py --review {policy.sha256} .</code></p>
      <p>This checks the saved rows and text against the published digests. Only the test server can
        confirm what it received. A recorded response cannot establish what a company kept.</p>
    </details>
  </>;
}

function PublishedCoverage() {
  const sample = publishedCoverage();
  const audit = sample.interpretation;
  const byDomains = audit.byRecordedThirdPartyDomains;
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
            {new Intl.ListFormat("en").format(sample.selection.omitted.map(row => row.host + " (" + row.reason + ")"))}.</>}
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
      <h3>What changes when we read older evidence?</h3>
      <p>Of {audit.comparisonVisits} comparison visits, {audit.recordedComparisons} had a recorded difference.
        The current reader supports <strong>{audit.supportedComparisons} comparisons</strong>.
        {audit.comparisonVisits > 0 && <> For the specific question of whether same-site analytics patterns
          appeared, <strong>{audit.sameSiteAnalyticsComparisons} of {audit.comparisonVisits}</strong> pairs
          have enough evidence. That question requires a complete analytics check on both visits.</>}
        {" "}The reader also flags gaps in {audit.completeRequalified} checks originally marked complete across {audit.reportsRequalified} reports.
        The original files remain unchanged.</p>
      {audit.comparisonVisits > 0 && <>
        <h3>Where were comparisons missing?</h3>
        <ul>
          {([["Five or more", byDomains.fiveOrMore], ["Fewer than five", byDomains.belowFive],
            ["Unknown number of", byDomains.unknown]] as const).filter(([, group]) => group.baselines > 0)
            .map(([label, group]) => <li key={label}>
              <strong>{label} recorded third-party domains</strong> · {group.supported} of {group.visits} comparisons
              supported. No usable comparison for {group.noneSupported} of {group.baselines} baselines.
              {" "}{group.visitOrNetworkGaps} with gaps in the visit or network capture.
            </li>)}
        </ul>
        <p>We grouped this sample by what each baseline recorded. Gaps can hide domains and move a visit
          between groups. This split describes the sample and cannot predict success on another page.</p>
      </>}
      <p>{audit.withCutoff} of {audit.visits} visits recorded the exact network cutoff.
        {audit.offsetsAboveMarker > 0 && <> Across {audit.reportsAboveMarker} reports, {audit.offsetsAboveMarker} counted request
          offsets exceed the end marker of the typing phase in {audit.visitsAboveMarker} visits. On earlier scanners
          the two clocks could start at different times. This is a comparison of saved numbers only.</>} A final request time cannot establish
        when recording stopped.</p>
      <nav className="method-links" aria-label="Validation sources">
        <a href={sitePagesBasePath() + "/agents/validation.json"}>Validation data (JSON)</a>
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
        <ControlledChecks />
        <PublishedCoverage />
      </section>
      <RepeatVisits />
    </>
  );
}

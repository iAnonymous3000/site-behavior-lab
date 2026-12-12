import Link from "next/link";
import corrections from "@/public/corrections.json";
import {
  parseCorrectionsLedger,
  parsedCorrectionsLedgerPrivacyRemovedReportIds,
  type CorrectionsLedgerEvent
} from "@/lib/corrections-ledger";
import { publicPageMetadata } from "@/lib/seo-metadata";
import { sitePagesBasePath } from "@/lib/site-url";
import { SiteChrome } from "../_components/site-chrome";
import "@/app/_design/reading-imports";

export const dynamic = "force-static";

export const metadata = publicPageMetadata({
  title: "Evidence corrections and disputes",
  description:
    "How to report an evidence problem, how Site Behavior Lab reviews it, and the public append-only corrections ledger.",
  path: "/corrections/"
});

const EVIDENCE_ISSUE_URL = "https://github.com/iAnonymous3000/site-behavior-lab/issues/new?template=evidence-problem.yml";
const PRIVATE_REPORT_URL = "https://github.com/iAnonymous3000/site-behavior-lab/security/advisories/new";
const ledger = parseCorrectionsLedger(corrections);
// A report removed for privacy has no page; its ID stays visible, unlinked.
const removedReportIds = parsedCorrectionsLedgerPrivacyRemovedReportIds(ledger);

export default function CorrectionsPage() {
  return (
    <SiteChrome shellClassName="da">
      <div className="legal-page">
      <header className="legal-header">
        <p className="eyebrow">Corrections</p>
        <h1>Challenge the evidence, with a public record</h1>
        <p>
          Tell us which observation, label or explanation looks wrong and why. Include the scan date and the
          disputed field. The public ledger below covers the historical v1/v2 directory only.
        </p>
        <p className="status-actions">
          <a className="primary-button" href={EVIDENCE_ISSUE_URL}>Report an evidence problem</a>
          <a href={sitePagesBasePath() + "/corrections.json"}>Download the corrections ledger</a>
        </p>
      </header>

      <section className="legal-section">
        <h2>Which report do you have?</h2>
        <ul>
          <li>
            <strong>Historical v1/v2 directory report.</strong> Include the public report ID in the evidence issue.
            The review and retention rules below apply to these reports.
          </li>
          <li>
            <strong>Published v3 seed report.</strong> Cite the public snapshot ID and the version you read.
            Maintainers can review the snapshot and its manifest in the repository. A corrected snapshot
            needs a new report ID.
          </li>
          <li>
            <strong>Live v3 share.</strong> A public issue can expose an unlisted report. Enter “unlisted v3” in
            the report field without posting the link or ID. Use the <a href={PRIVATE_REPORT_URL}>private security reporting
            channel</a> for sensitive evidence. Reporting a problem does not extend a share’s lifetime.
          </li>
        </ul>
        <p>Neither kind of v3 report gets a ledger entry or a retention pin through this process.</p>
      </section>

      <section className="legal-section">
        <h2>How we review historical reports</h2>
        <ol>
          <li>We pin the questioned report against automated retention and identify its report ID, source revision, scan time, and methodology.</li>
          <li>We reproduce the claim from the stored evidence and separate an artifact defect from ordinary visit-to-visit variation.</li>
          <li>We publish the result as active, corrected, superseded, withdrawn, or replaced for privacy, with a plain-language reason and supporting link.</li>
          <li>Any replacement report receives a new identity and is pinned too; publication requires every referenced static report and provenance receipt to remain available, except an original replaced for privacy, which is removed.</li>
          <li>For a privacy replacement, the ledger names both IDs. Earlier downloads, Git history and release archives may still contain the original.</li>
        </ol>
      </section>

      <section className="legal-section">
        <h2>Current ledger</h2>
        <p>
          {ledger.entries.length === 0
            ? "No correction events have been published. An empty ledger is not a claim that every report is flawless; it means no reviewed event has yet been recorded."
            : ledger.entries.length.toLocaleString() + " correction events are currently published."}
        </p>
        <p>
          The machine-readable ledger follows its{" "}
          <a href={sitePagesBasePath() + "/corrections.schema.json"}>versioned JSON Schema</a>.
        </p>
        {ledger.entries.length > 0 && (
          <div className="correction-ledger" aria-label="Published correction events">
            {[...ledger.entries].reverse().map((event) => <CorrectionEvent event={event} key={event.eventId} />)}
          </div>
        )}
      </section>

      <section className="legal-section">
        <h2>Keep sensitive reports private</h2>
        <p>
          Do not put a vulnerability, personal data, access token, or unredacted sensitive URL into a public evidence
          issue. Use the <a href={PRIVATE_REPORT_URL}>private security reporting channel</a> instead.
        </p>
      </section>

    </div>
    </SiteChrome>
  );
}

function CorrectionEvent({ event }: { event: CorrectionsLedgerEvent }) {
  return (
    <article className={`correction-event state-${event.state}`}>
      <div className="correction-event-heading">
        <div>
          <p className="eyebrow">{event.eventId}</p>
          <h3>{correctionStateLabel(event.state)}</h3>
        </div>
        <time dateTime={event.publishedAt}>{formatPublishedAt(event.publishedAt)}</time>
      </div>
      <p>{event.summary}</p>
      <dl>
        <div>
          <dt>Questioned reports</dt>
          <dd>{event.reportIds.map((id) => <ReportIdReference id={id} key={id} />)}</dd>
        </div>
        {(event.replacementReportIds?.length ?? 0) > 0 && (
          <div>
            <dt>Replacement evidence</dt>
            <dd>{event.replacementReportIds?.map((id) => <ReportIdReference id={id} key={id} />)}</dd>
          </div>
        )}
      </dl>
      <p><a href={event.detailsUrl}>Read the public review record</a></p>
    </article>
  );
}

function ReportIdReference({ id }: { id: string }) {
  return removedReportIds.has(id)
    ? <span><code>{id}</code> (removed)</span>
    : <Link href={`/reports/${id}/`}><code>{id}</code></Link>;
}

function correctionStateLabel(state: CorrectionsLedgerEvent["state"]): string {
  return state === "active"
    ? "Reviewed clarification"
    : state === "corrected"
      ? "Evidence corrected"
      : state === "superseded"
        ? "Evidence superseded"
        : state === "privacy-superseded"
          ? "Replaced for privacy"
          : "Evidence withdrawn";
}

function formatPublishedAt(value: string): string {
  return new Date(value).toLocaleString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC"
  });
}

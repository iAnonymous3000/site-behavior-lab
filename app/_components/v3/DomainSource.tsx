import { domainGuide, domainSource } from "@/lib/v3/domain-sources";
import type { Registration } from "@/lib/v3/federal-registry";

export function FederalRegistration({ record }: { record: Registration }) {
  return <details>
    <summary>Federal registration · {record.organization}</summary>
    <p>The U.S. .gov registry listed this organization for <bdi>{record.domain}</bdi> on {record.asOf}.
      Confirm the current operator. A listing gives no permission to test.</p>
    <p><a href={record.source} target="_blank" rel="noopener noreferrer">Registry CSV (new tab)</a> · SHA-256 · <code>{record.sha256}</code></p>
  </details>;
}

/** Never link to the recorded address. Only reviewed public references
 * appear here. Opening one is a separate, voluntary visit. */
export function DomainSource({ site, source = domainSource(site) }: { site: string; source?: ReturnType<typeof domainSource> }) {
  if (!source) return null;
  return <details>
    <summary>Source · {source.organization}</summary>
    <p>{source.basis}</p>
    <p>Reviewed {domainGuide.reviewed}. This reference cannot establish who received this request.</p>
    <p><a href={source.url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">Read the source (new tab)</a>
      {source.program && <> · <a href={source.program} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">Program operator (new tab)</a></>}
      {source.registry && <> · <a href={source.registry} target="_blank" rel="noopener noreferrer">Registry CSV (new tab)</a></>}</p>
  </details>;
}

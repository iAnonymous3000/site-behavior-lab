import { domainGuide, domainSource } from "@/lib/v3/domain-sources";

/** Never link to the recorded address. Only reviewed public references
 * appear here. Opening one is a separate, voluntary visit. */
export function DomainSource({ site }: { site: string }) {
  const source = domainSource(site);
  if (!source) return null;
  return <details>
    <summary>Source · {source.organization}</summary>
    <p>{source.basis}</p>
    <p>Reviewed {domainGuide.reviewed}. The source describes one use of this domain.
      It cannot establish who received this request.</p>
    <p><a href={source.url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">Read the source (new tab)</a>
      {source.program && <> · <a href={source.program} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">Program operator (new tab)</a></>}</p>
  </details>;
}

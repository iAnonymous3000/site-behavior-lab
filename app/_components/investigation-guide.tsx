import { staticAssetPath } from "@/app/client-runtime";
import { visitCeiling } from "@/lib/v3/online/protocol";

export function InvestigationGuide({ here }: { here: "/" | "/v3/" | "/investigate/" }) {
  function route(path: string, label: string) {
    return here === path ? <strong>{label} (here)</strong> : <a href={staticAssetPath(path)}>{label}</a>;
  }
  return (
    <details className="investigation-guide">
      <summary>Which tool fits my question?</summary>
      <dl>
        <dt>{route("/investigate/", "Find existing evidence")}</dt>
        <dd>Search a domain or open a saved file in this tab. Neither action visits the website.</dd>
        <dt>{route("/", "Scan one page")}</dt>
        <dd>See what one automated visit loads and stores. Global Privacy Control starts off. You can turn it on before a visit.</dd>
        <dt>{route("/v3/", "Compare browser settings")}</dt>
        <dd>With all options available, the default is three visits. Global Privacy Control is off for the baseline.
          The others test blocking rules and the signal separately.
          Scan and Compare create unlisted reports. Anyone with the link can read them until expiry.</dd>
        <dt>{route("/investigate/live/", "Investigate a notice or refusal")}</dt>
        <dd>Start with a domain. The full plan can test refusals and add random URL markers across
          up to {visitCeiling(true, true)} visits. Observe only allows up to {visitCeiling(false, false)}.
          Save the evidence in this tab. There is no report link.</dd>
      </dl>
      <strong>Start new visits only with permission.</strong>
    </details>
  );
}

import type { ScanArmV3 } from "@/lib/v3/schema";
import type { requestBreakdown } from "@/lib/v3/request-breakdown";
import { DomainSource } from "./DomainSource";
import styles from "./ReportViewV3.module.css";

export function RequestBreakdown({ arm, counts, openRequest }: {
  arm: ScanArmV3; counts: ReturnType<typeof requestBreakdown>; openRequest: (index: number) => void;
}) {
  if (!counts) return null;
  return <details className={styles.breakdown}>
    <summary>Which domains account for the third-party requests?</summary>
    <p>This groups {counts.recorded} counted {counts.recorded === 1 ? "row" : "rows"} in this visit by final
      registrable domain before filtering. The same organization may own several domains.
      Even an image request can carry identifiers. Resource types alone cannot tell us the purpose.</p>
    {counts.largest.length > 0 && <ol>
      {counts.largest.map(g => {
        const domain = arm.network[g.index].registrableDomain;
        return <li key={g.index}>
          <bdi>{domain}</bdi> · {g.rows} {g.rows === 1 ? "request" : "requests"}
          {g.visualResources > 0 && <> · {g.visualResources} for images, fonts, styles or media</>}
          {g.scripts > 0 && <> · {g.scripts} for scripts</>}
          {g.unconfirmed > 0 && <> · {g.unconfirmed} with delivery unconfirmed</>}{" "}
          <button type="button" onClick={() => openRequest(g.index)}>View row {g.index + 1}</button>
          <DomainSource site={domain} />
        </li>;
      })}
    </ol>}
    {counts.otherFinal > 0 && <p>Other final domains · {counts.otherFinal}</p>}
    {counts.redirectOnly > 0 && <p>Rows counted only because of an earlier third-party redirect · {counts.redirectOnly}</p>}
  </details>;
}

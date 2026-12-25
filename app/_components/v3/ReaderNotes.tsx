import { useMemo } from "react";
import { readerGuidanceV3 } from "@/lib/v3/reader-notices";
import type { ScanReportV3 } from "@/lib/v3/schema";

export function ReaderNotes({ report, noteClass, disclosureClass }: {
  report: ScanReportV3; noteClass: string; disclosureClass?: string
}) {
  const { visible, details, topics } = useMemo(() => readerGuidanceV3(report), [report]);
  const line = (note: string) => <p className={noteClass} key={note}>{note}</p>;
  return <>
    {visible.map(line)}
    {details.length > 0 && <details className={disclosureClass}>
      <summary>Limits on {topics.join(", ")}</summary>
      {details.map(line)}
    </details>}
  </>;
}

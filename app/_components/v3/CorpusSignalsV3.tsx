import styles from "@/app/v3/v3.module.css";
import { hasCurrentDerivedCountsV3, hasCurrentTypingCountsV3, type IndexedReportRowV3 } from "@/lib/v3/schema";

export function CorpusSignalsV3({ row, marginTop }: { row: IndexedReportRowV3; marginTop: number }) {
  if (!hasCurrentDerivedCountsV3(row)) return null;
  const leaks = hasCurrentTypingCountsV3(row) ? row.keystrokeLeaksCount : 0;
  if (!leaks && !row.cnameCloaksCount && !row.serverSideTaggingEndpoints && !row.fingerprintKindsCount) return null;
  return (
    <div className={styles.chipsRow} style={{ marginTop }}>
      {leaks > 0 && (
        <span className={`${styles.chip} ${styles.chipLoud}`}>
          {leaks} typing test {leaks === 1 ? "transmission" : "transmissions"}
        </span>
      )}
      {row.cnameCloaksCount > 0 && (
        <span className={`${styles.chip} ${styles.chipWarn}`}>{row.cnameCloaksCount} CNAME</span>
      )}
      {row.serverSideTaggingEndpoints > 0 && (
        <span className={`${styles.chip} ${styles.chipWarn}`}>
          First-party analytics pattern{row.networkProbeStatus === "partial" ? " · partial capture" : ""}
        </span>
      )}
      {row.fingerprintKindsCount > 0 && (
        <span className={`${styles.chip} ${styles.chipInfo}`}>{row.fingerprintKindsCount} elevated FP</span>
      )}
    </div>
  );
}

import styles from "@/app/v3/v3.module.css";
import { indexedSignalsV3 } from "@/lib/v3/count-format";
import { SAME_SITE_FORMATS_LABEL_V3, type IndexedReportRowV3 } from "@/lib/v3/schema";

export function CorpusSignalsV3({ row, marginTop }: { row: IndexedReportRowV3; marginTop: number }) {
  const signals = indexedSignalsV3(row);
  if (!signals) return null;
  return (
    <div className={styles.chipsRow} style={{ marginTop }}>
      {signals.typing && (
        <span className={`${styles.chip} ${styles.chipLoud}`}>
          {signals.typing} typing test {row.keystrokeLeaksCount === 1 ? "transmission" : "transmissions"}
        </span>
      )}
      {signals.cname && (
        <span className={`${styles.chip} ${styles.chipWarn}`}>{signals.cname} CNAME tracking {row.cnameCloaksCount === 1 ? "alias" : "aliases"}</span>
      )}
      {signals.analytics && (
        <span className={`${styles.chip} ${styles.chipWarn}`}>
          {SAME_SITE_FORMATS_LABEL_V3} pattern{row.networkProbeStatus === "partial" ? " · partial capture" : ""}
        </span>
      )}
      {signals.fingerprinting && (
        <span className={`${styles.chip} ${styles.chipInfo}`}>
          {signals.fingerprinting} elevated fingerprinting or replay {signals.fingerprinting === 1 ? "signal" : "signals"} observed
        </span>
      )}
    </div>
  );
}

import { useId } from "react";
import styles from "@/app/v3/v3.module.css";
import type { CorpusOverviewStatsV3 } from "@/lib/v3/schema";

export function CorpusVendorInputV3({ value, onChange, stats, description }: {
  value: string;
  onChange: (value: string) => void;
  stats: CorpusOverviewStatsV3 | null;
  description: string;
}) {
  const list = useId();
  const suggestions = new Set<string>();
  if (Array.isArray(stats?.topEntities)) {
    for (const row of stats.topEntities) {
      if (typeof row?.entity === "string") suggestions.add(row.entity);
    }
  }
  return (
    <>
      <input
        className={styles.input}
        type="text" autoComplete="off" spellCheck={false}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        list={list}
        placeholder="e.g. Meta Pixel or Google Ads"
        aria-describedby={`${description} ${list}-hint`}
      />
      <datalist id={list}>
        {Array.from(suggestions, (entity) => <option key={entity} value={entity} />)}
      </datalist>
      <small id={`${list}-hint`} aria-hidden="true">Enter one exact vendor name or choose a suggestion.</small>
    </>
  );
}

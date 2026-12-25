import { LIVE_SCAN_API_BASE, STATIC_EXPORT } from "@/app/client-runtime";
import styles from "@/app/v3/v3.module.css";
import { SAME_SITE_FORMATS_LABEL_V3 } from "@/lib/v3/schema";
import { CorpusVendorInputV3 } from "./CorpusVendorInputV3";
import type { useCorpusSearchV3 } from "./useCorpusSearchV3";

type Controls = Pick<ReturnType<typeof useCorpusSearchV3>, "filters" | "update" | "apply" | "editing" | "interactive" | "stats">;

/** Both entry points share one explicit submit. The directory has its own
 * local domain field, which never enters this form. */
export function indexFilters({ filters, update, apply, editing, interactive, stats }: Controls, includeDomain: boolean) {
  return (
    <form aria-label="Filter public reports" autoComplete="off" onSubmit={event => {
      event.preventDefault();
      apply();
    }}>
      <fieldset disabled={!interactive} className={styles.filters}>
        <p id="index-privacy" className={styles.subtitle}>
          {STATIC_EXPORT && !LIVE_SCAN_API_BASE
            ? "These filters search the downloaded snapshot in this tab."
            : <>Choose Apply filters to send public names and filters to the scanner’s index. This does not visit the site.
                {includeDomain && " A pasted URL sends only its hostname."} Leave out private details.</>}
        </p>
        <div className={styles.formGrid}>
          {includeDomain && (
            <label className={styles.fieldLabel}>
              Search domain
              <input
                className={styles.input}
                type="text" autoComplete="off" spellCheck={false} aria-describedby="index-privacy"
                value={filters.q}
                onChange={(e) => update({ q: e.target.value })}
                placeholder="e.g. example.com"
              />
            </label>
          )}
          <label className={styles.fieldLabel}>
            Vendor / entity
            <CorpusVendorInputV3 value={filters.entity} onChange={(entity) => update({ entity })} stats={stats} description="index-privacy" />
          </label>
          <label className={styles.fieldLabel}>
            Parent organization
            <input
              className={styles.input}
              type="text" autoComplete="off" spellCheck={false} aria-describedby="index-privacy"
              value={filters.parentOrg}
              onChange={(e) => update({ parentOrg: e.target.value })}
              placeholder="e.g. Alphabet, Adobe, Amazon"
            />
          </label>
          <label className={styles.fieldLabel}>
            Order by
            <select aria-describedby="index-privacy" autoComplete="off" className={styles.select} value={filters.sort} onChange={(e) => update({ sort: e.target.value })}>
              <option value="third-parties">Most third-party domains</option>
              <option value="newest">Most recent</option>
              <option value="tracking-requests">Most tracking requests</option>
              <option value="cookies">Most cookies</option>
            </select>
          </label>
        </div>

        <div className={styles.checkboxRow}>
          <label className={styles.checkboxLabel}>
            <input type="checkbox" aria-describedby="index-privacy" checked={filters.hasKeystrokes} onChange={(e) => update({ hasKeystrokes: e.target.checked })} />
            Typing test transmissions
          </label>
          <label className={styles.checkboxLabel}>
            <input type="checkbox" aria-describedby="index-privacy" checked={filters.hasCname} onChange={(e) => update({ hasCname: e.target.checked })} />
            Tracking aliases (CNAME cloaking)
          </label>
          <label className={styles.checkboxLabel}>
            <input type="checkbox" aria-describedby="index-privacy" checked={filters.hasSgtm} onChange={(e) => update({ hasSgtm: e.target.checked })} />
            {SAME_SITE_FORMATS_LABEL_V3}
          </label>
          <label className={styles.checkboxLabel}>
            <input type="checkbox" aria-describedby="index-privacy" checked={filters.hasFp} onChange={(e) => update({ hasFp: e.target.checked })} />
            Elevated fingerprinting or replay signals
          </label>
        </div>

        <div className={styles.actionsRow} style={{ marginTop: 14 }}>
          <button className={`${styles.btn} ${styles.btnPrimary}`} type="submit" aria-disabled={!editing}
            aria-describedby="index-privacy">Apply filters</button>
          <button className={styles.btn} type="button" onClick={() => update({
            q: "", parentOrg: "", entity: "", hasKeystrokes: false, hasCname: false, hasSgtm: false, hasFp: false
          })}>Clear filters</button>
        </div>
      </fieldset>
    </form>
  );
}

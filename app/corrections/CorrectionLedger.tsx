"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { CorrectionsLedgerEvent } from "@/lib/corrections-ledger-model";

/** All records and references are present in server HTML. A lookup stays in
 * this page. Keep the entire event together, including replacements. */
export function CorrectionLedger({
  events, removedIds
}: {
  events: readonly CorrectionsLedgerEvent[];
  removedIds: readonly string[];
}) {
  const [enabled, setEnabled] = useState(false);
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => setEnabled(true), []);
  const normalized = query.trim().toLowerCase();
  const term = normalized.match(/\d{8}-[0-9a-f]{32}|sbl-corr-\d{4}-\d{3,}/)?.[0] ?? normalized;
  const matches = (id: string) => id.toLowerCase().includes(term);
  const visible = term ? events.filter(event =>
    matches(event.eventId) || event.reportIds.some(matches) || event.replacementReportIds?.some(matches)
  ) : events;
  const removedReportIds = new Set(removedIds);

  return (
    <div className="correction-ledger" role="region" aria-label="Published correction events">
      {enabled && (
        <div className="correction-search" role="search" aria-label="Correction records">
          <label htmlFor="correction-id">Find a report or correction ID</label>
          <div>
            <input
              type="search" id="correction-id" ref={input} value={query} maxLength={2048}
              autoComplete="off" autoCapitalize="off" spellCheck={false} aria-describedby="correction-count"
              onChange={(e) => setQuery(e.target.value)}
            />
            <button type="button" className="secondary-button" disabled={!query}
              onClick={() => { setQuery(""); input.current?.focus(); }}>Clear</button>
          </div>
          <p role="status" id="correction-count">
            {visible.length
              ? `Showing ${visible.length} of ${events.length} events with their related reports.`
              : "No matching historical correction. Check the ID or try a shorter part of it."}
          </p>
        </div>
      )}
      {visible.map(event => (
        <article className={`correction-event state-${event.state}`} id={event.eventId} key={event.eventId}>
          <div className="correction-event-heading">
            <div>
              <p className="eyebrow">{event.eventId}</p>
              <h3>{correctionStateLabel(event.state)}</h3>
            </div>
            <time dateTime={event.publishedAt}>{formatPublishedAt(event.publishedAt)}</time>
          </div>
          <p>{event.summary}</p>
          {event.state === "privacy-superseded" && event.replacementReportIds ? (
            <dl>
              {event.reportIds.map((id, index) => (
                <div key={id}>
                  <dt><ReportIdReference id={id} removedReportIds={removedReportIds} /></dt>
                  <dd className="correction-references">Replaced for privacy by
                    <ReportIdReference id={event.replacementReportIds![index]} removedReportIds={removedReportIds} />
                  </dd>
                </div>
              ))}
            </dl>
          ) : (
            <dl>
              <div>
                <dt>Questioned reports</dt>
                <dd>
                  <References ids={event.reportIds} term={term}>
                    {event.reportIds.map((id) => <ReportIdReference id={id} key={id} removedReportIds={removedReportIds} />)}
                  </References>
                </dd>
              </div>
              {event.replacementReportIds?.length ? (
                <div>
                  <dt>Replacement evidence</dt>
                  <dd>
                    <References ids={event.replacementReportIds} term={term}>
                      {event.replacementReportIds.map((id) => <ReportIdReference id={id} key={id} removedReportIds={removedReportIds} />)}
                    </References>
                  </dd>
                </div>
              ) : null}
            </dl>
          )}
          <p><a href={event.detailsUrl}>Read the public review record</a></p>
        </article>
      ))}
    </div>
  );
}

function References({ ids, term, children }: { ids: readonly string[]; term: string; children: ReactNode[] }) {
  const links = <div className="correction-references">{children}</div>;
  if (ids.length <= 10) return links;
  const matches = term ? children.filter((_, index) => ids[index].toLowerCase().includes(term)) : [];
  return (
    <>
      {matches.length > 0 && matches.length <= 10 && (
        <div className="correction-references">{matches}</div>
      )}
      <details><summary>All {ids.length} report IDs</summary>{links}</details>
    </>
  );
}

function ReportIdReference({ id, removedReportIds }: { id: string; removedReportIds: ReadonlySet<string> }) {
  return removedReportIds.has(id)
    ? <span><code>{id}</code> (removed)</span>
    : <Link href={`/reports/${id}/`} prefetch={false}><code>{id}</code></Link>;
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

"use client";

import { useId, useMemo, useRef, useState } from "react";
import { manualTests, selectionText, selectPassage, type Casebook, type Selection } from "@/lib/v3/cases/casebook";
import { snapshotReview } from "@/lib/v3/cases/snapshot";
import { inspectSelection, questions } from "@/lib/v3/cases/selected-passage";
import { analyze } from "@/lib/v3/online/analysis";
import { normalizeNotice } from "@/lib/v3/online/notice";
import c from "./case.module.css";
import s from "./investigate.module.css";

type Props = { book: Casebook; index: number; change: (next: Casebook) => void };

// Keep native menu choices legible at 320px. Associate each choice
// with the complete test description below the control.
const subjects: Record<Selection["test"], string> = {
  title: "GA4 page title", location: "GA4 page address", refusal: "GA4 after refusal", consent: "GA4 before choice",
  lifetime: "_ga lifetime", dnt: "Do Not Track", gpc: "Global Privacy Control", container: "Tag Manager", records: "Operator records"
};

export function SelectedText({ book, index, change }: Props) {
  const description = useId();
  const study = book.studies[index];
  const [step, choose] = useState<number>();
  const [test, pick] = useState<Selection["test"]>("title");
  const [days, setDays] = useState("");
  const [message, setMessage] = useState("");
  const [range, set] = useState<{ snapshot: number; start: number; end: number }>();
  const text = useRef<HTMLTextAreaElement>(null);
  const copies = useMemo(() => book.log.flatMap(e =>
    e.study === study.sha256 && e.action === "snapshot" &&
    snapshotReview(study.bundle, e.document, e.note).match === "normalized" ? [e] : []), [book, study]);
  const readings = useMemo(() => {
    const entries = book.log.filter((e): e is Selection => e.action === "selection" && e.study === study.sha256);
    if (!entries.length) return [];
    const report = analyze(study.bundle), host = new URL(study.bundle.evidence.origin).hostname;
    return entries.reverse().map(entry => ({
      entry, quote: selectionText(book, index, entry), row: inspectSelection(report, host, entry)
    }));
  }, [book, index, study]);
  const copy = copies.find(e => e.step === step) ?? copies.at(-1);
  const body = useMemo(() => copy ? normalizeNotice(copy.note) : "", [copy]);
  const selected = copy && range?.snapshot === copy.step ? body.slice(range.start, range.end) : "";
  const lifetime = test === "lifetime";

  return <details className={c.action}>
    <summary>Check a passage you choose</summary>
    <p>Choose text from a matched copy and ask a question about the recorded visits. No new visit runs.
      The selection and results stay in your private case. Only you can judge how they relate.</p>
    {!copy ? <p>Open the selected report, choose <strong>Site statements</strong> and keep a matching full policy copy.
      A partial or different document cannot supply a passage.</p> : <>
      <label>Matched notice
        <select value={copy.step} onChange={e => {
          choose(Number(e.currentTarget.value)); set(undefined); setMessage("");
        }}>
          {copies.map(x => <option key={x.step} value={x.step}>D{x.document} · Entry {x.step}</option>)}
        </select>
      </label>
      <label>Highlight a passage in the matched text
        <textarea key={copy.step} ref={text} readOnly value={body} rows={8} autoComplete="off" spellCheck={false}
          onSelect={e => {
            set({ snapshot: copy.step, start: e.currentTarget.selectionStart, end: e.currentTarget.selectionEnd });
            setMessage("");
          }} />
      </label>
      <p className={s.muted}>Select with the pointer or Shift and the arrow keys. Paragraph spacing is normalized.</p>
      {selected.trim() && <blockquote>{selected}</blockquote>}
      <label>Question about these visits
        <select value={test} aria-describedby={description} onChange={e => { pick(e.currentTarget.value as Selection["test"]); setMessage(""); }}>
          {manualTests.map(q => <option key={q} value={q}>{subjects[q]}</option>)}
        </select>
      </label>
      <p id={description}>{questions[test]}</p>
      {lifetime && <label>Maximum days in the passage
        <input type="number" min="1" max="999" value={days} autoComplete="off" onChange={e => setDays(e.currentTarget.value)} />
      </label>}
      <button type="button" disabled={!selected.trim() || lifetime && !/^[1-9]\d{0,2}$/.test(days)} onClick={() => {
        try {
          if (range?.snapshot !== copy.step) return;
          const next = selectPassage(book, index, { ...range, test, days: lifetime ? Number(days) : null });
          change(next); choose(copy.step); set(undefined); text.current?.setSelectionRange(0,0);
          setMessage("Added a private question. Review the result below and save the case.");
        } catch { setMessage("Could not add this question. Check the selection, limit and space in this case."); }
      }}>Check selection and add to case</button>
      <p role="status">{message}</p>
    </>}
    {readings.map(({ entry, quote, row }) =>
      <article key={entry.sha256}>
        <h3>Entry {entry.step} · {row.title}</h3>
        <blockquote>{quote}</blockquote>
        <p>Selected by the investigator from entry {entry.snapshot}. Applicability and meaning remain open.</p>
        {row.observation && <p>{row.observation}</p>}
        <p>{row.answer}</p>
        <p className={s.muted}>{row.limit} {row.counter}</p>
        {!!row.pointers.length && <details>
          <summary>Source rows in the original</summary>
          {row.pointers.map(p => <p key={p}><code>{p}</code></p>)}
          {!!row.omitted && <p>{row.omitted} more rows in the original.</p>}
        </details>}
      </article>)}
  </details>;
}

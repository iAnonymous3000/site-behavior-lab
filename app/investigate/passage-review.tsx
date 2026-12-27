"use client";

import { useId, useRef, useState } from "react";
import { checkCopy, documents, SNAPSHOT_LIMIT } from "@/lib/v3/cases/snapshot";
import { CHECKER, statusText, type Claim } from "@/lib/v3/online/claim-check";
import type { Bundle } from "@/lib/v3/online/evidence";
import c from "./online.module.css";
import s from "./investigate.module.css";

export type CopyCheck = { document: string; result: ReturnType<typeof checkCopy> | null };

export function CompareCopy({ bundle, checks, copy, change }: {
  bundle: Bundle; checks: Claim[]; copy: CopyCheck | null; change: (next: CopyCheck | null) => void;
}) {
  const options = documents(bundle);
  const [selected, select] = useState(options[0]?.document);
  const [tooLong, setTooLong] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const hint = useId();
  if (!options.length) return null;
  const id = "D" + selected;
  const passages = checks.filter(d => d.document.id === id);
  const clear = () => {
    if (input.current) input.current.value = "";
    setTooLong(false);
    change(null);
  };
  const compare = () => {
    const text = input.current?.value ?? "";
    try {
      if (tooLong) throw Error();
      change({ document: id, result: checkCopy(bundle, selected, text, passages) });
    } catch {
      change({ document: id, result: null });
    }
  };
  return <details className={c.copyCheck}>
    <summary>Check a policy copy against the recorded text</summary>
    <p id={hint}>Paste the full public text with a blank line between paragraphs. Up to 120,000 characters.
      This check runs in this tab. The copy and your review stay out of downloads.</p>
    <label>Recorded document
      <select className={c.selector} value={selected} onChange={e => { clear(); select(Number(e.target.value)); }}>
        {options.map(o => <option key={o.document} value={o.document}>D{o.document} · {o.path}</option>)}
      </select>
    </label>
    <label>Policy text
      <textarea maxLength={SNAPSHOT_LIMIT + 1} rows={6} ref={input} spellCheck={false} autoComplete="off" autoCorrect="off" autoCapitalize="off"
        aria-describedby={hint} onChange={event => {
          change(null);
          setTooLong(event.currentTarget.value.length > SNAPSHOT_LIMIT);
        }} />
    </label>
    <div className={c.refs}>
      <button type="button" onClick={compare}>Check text</button>
      <button type="button" onClick={clear}>Clear copy and result</button>
    </div>
    <p role="status">{tooLong ? "The copy exceeds the limit. No comparison is available." : copy && (copy.result ?
      <>{copy.document} · {copy.result.explanation} {copy.result.verified.length ?
        "Verified passage anchors · " + copy.result.verified.join(", ") + "." :
        "No eligible quotation was verified. Check the original and any exceptions."}</> :
      "Use nonempty plain text without hidden controls. No quotation was verified.")}</p>
  </details>;
}

// Resolve a derived pointer only in this study. The visitor cannot submit
// a path. The detailed reader below remains available for the full visit.
function sourceRow(bundle: Bundle, pointer: string) {
  let value: unknown = bundle;
  for (const part of pointer.slice(1).split("/")) {
    if (!value || typeof value !== "object" || !Object.hasOwn(value, part)) return null;
    value = (value as Record<string, unknown>)[part];
  }
  return JSON.stringify(value, null, 2);
}

const objections = {
  scope: "Another page, product or audience",
  exception: "An exception or date may change the meaning",
  attribution: "The destination or purpose is uncertain",
  timing: "The choice or time window is uncertain"
};

export function PassageReview({ item, bundle, copy }: { item: Claim; bundle: Bundle; copy: CopyCheck | null }) {
  const [issue, setIssue] = useState("");
  const selected = copy?.document === item.document.id;
  const limited = selected && copy.result?.match === "normalized" && item.test === "scope";
  const mismatch = selected && !limited && !copy.result?.verified.includes(item.id);
  const withheld = !!issue || mismatch;
  const evidence = item.observation && item.pointers[0] ? sourceRow(bundle, item.pointers[0]) : null;
  return <div className={c.assessment}>
    <h4>{item.question}</h4>
    <p role="status"><strong>{statusText[withheld ? "inconclusive" : item.status]}</strong>
      {limited && " · The document text matches. This passage still needs a scope review."}
      {mismatch && " · The supplied copy did not verify this quotation in context."}
      {issue && " · You questioned this comparison."}</p>
    {item.exceptions.map(text => <p key={text}>{text}</p>)}
    {item.observation && <p>{item.observation}</p>}
    {evidence && <details>
      <summary>Inspect the supporting row</summary>
      <code>{item.pointers[0]}</code>
      <pre tabIndex={0} role="region" aria-label={"Supporting row for " + item.id}>{evidence}</pre>
    </details>}
    <p><strong>Assumption</strong> · {item.assumption}</p>
    {item.test !== "scope" && <p><strong>What could change the reading</strong> · {item.counter}</p>}
    <details>
      <summary>Review or challenge this comparison</summary>
      <div className={c.challengeTools}>
        <label>Reason to withhold this reading
          <select className={c.selector} value={issue} onChange={e => setIssue(e.target.value)}>
            <option value="">No objection recorded</option>
            {Object.entries(objections).map(([key, text]) => <option value={key} key={key}>{text}</option>)}
          </select>
        </label>
        <p className={s.muted}>This changes only your view in this tab. Keep your reasoning in a private case note.
          The original and downloads retain the evidence and built-in reading.</p>
      </div>
      <p>{item.attribution}</p>
      <p>{CHECKER} · {item.id} · {item.test}</p>
      <p>Normalized document SHA-256 · <code>{item.document.normalizedSha256}</code></p>
      <p>Study SHA-256 · <code>{item.evidenceSha256}</code></p>
    </details>
  </div>;
}

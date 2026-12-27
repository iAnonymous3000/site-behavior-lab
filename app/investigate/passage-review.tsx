"use client";

import { useId, useMemo, useRef, useState } from "react";
import { checkCopy, documents, SNAPSHOT_LIMIT } from "@/lib/v3/cases/snapshot";
import { preserveNotice, reviewPassage, studyReviews, type Casebook } from "@/lib/v3/cases/casebook";
import type { Analysis } from "@/lib/v3/online/analysis";
import { CHECKER, claimChecks, reviewLabels, statusText, type Claim, type Decision, type ScopeReview } from "@/lib/v3/online/claim-check";
import type { Bundle } from "@/lib/v3/online/evidence";
import c from "./online.module.css";
import s from "./investigate.module.css";

export type CopyCheck = { document: string; result: ReturnType<typeof checkCopy> | null };

export type CurrentCopy = (CopyCheck & { pending: ScopeReview[] }) | null;
export type ReviewCase = {
  book: Casebook; index: number; change: (book: Casebook) => void; disabled: boolean;
  copy: CurrentCopy; setCopy: (state: CurrentCopy) => void
};
type Objection = Exclude<Decision, "applies">;
export type Objections = Map<Claim, Objection>;

// The persisted case, a desk objection and a temporary copy mismatch all
// feed the same reading for this report and its disclosure previews.
export function usePassageReview(bundle: Bundle, report: Analysis, file?: ReviewCase) {
  const [local, setLocal] = useState<CurrentCopy>(null);
  const copy = file ? file.copy : local;
  const [objections, set] = useState<Objections>(new Map());
  const original = useMemo(() => claimChecks(bundle, report), [bundle, report]);
  const log = file?.book, index = file?.index;
  const verified = useMemo(() => {
    const ids = new Set<string>();
    if (!log || index === undefined) return ids;
    for (const { document } of documents(bundle)) {
      const latest = log.log.findLast(e => e.action === "snapshot" && e.study === log.studies[index].sha256 &&
        e.document === document);
      if (latest?.action !== "snapshot") continue;
      const selected = original.filter(c => c.document.id === "D" + document);
      const result = checkCopy(bundle, document, latest.note, selected);
      for (const id of result.verified) ids.add(id);
    }
    return ids;
  }, [bundle, index, log, original]);
  function change(next: CopyCheck | null) {
    const update = file?.setCopy ?? setLocal;
    if (!next) return update(null);
    const pending = original.filter(item => item.test !== "scope" && item.document.id === next.document &&
      !next.result?.verified.includes(item.id)).map(item => ({
        evidence: bundle.sha256, document: item.document.normalizedSha256, id: item.id,
        decision: "uncertain" as const, temporary: true
      }));
    update({ ...next, pending });
  }
  const reviews = useMemo(() => {
    const items = log && index !== undefined ? studyReviews(log, index) : [];
    for (const [item, decision] of objections) items.push({
      evidence: bundle.sha256, document: item.document.normalizedSha256, id: item.id, decision
    });
    return items.concat(copy?.pending ?? []);
  }, [bundle, copy, index, log, objections]);
  const checks = useMemo(() => claimChecks(bundle, report, reviews), [bundle, report, reviews]);
  function object(item: Claim, reason: Objection | "") {
    const key = original.find(c => c.id === item.id)!;
    const next = new Map(objections);
    if (reason) next.set(key, reason);
    else next.delete(key);
    set(next);
  }
  return { checks, reviews, objections, object, copy, change, file, verified };
}
type Review = ReturnType<typeof usePassageReview>;

export function CompareCopy({ bundle, checks, copy, change, file }: {
  file?: ReviewCase;
  bundle: Bundle; checks: Claim[]; copy: CopyCheck | null; change: (next: CopyCheck | null) => void;
}) {
  const options = documents(bundle);
  const [selected, select] = useState(options[0]?.document);
  const [saved, setSaved] = useState("");
  const [tooLong, setTooLong] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const hint = useId();
  if (!options.length) return null;
  const id = "D" + selected;
  const passages = checks.filter(d => d.document.id === id);
  const clear = () => {
    if (input.current) input.current.value = "";
    setSaved(""); setTooLong(false);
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
      A text match checks wording. Review the publisher, date, audience and exceptions separately.
      {file ? " Only a copy you explicitly keep goes into the private case." : " The pasted text stays in this tab."}</p>
    <label>Recorded document
      <select className={c.selector} value={selected} onChange={e => { clear(); select(Number(e.target.value)); }}>
        {options.map(o => <option key={o.document} value={o.document}>D{o.document} · {o.path}</option>)}
      </select>
    </label>
    <label>Policy text
      <textarea maxLength={SNAPSHOT_LIMIT + 1} rows={6} ref={input} spellCheck={false} autoComplete="off" autoCorrect="off" autoCapitalize="off"
        aria-describedby={hint} onChange={event => {
          change(null); setSaved("");
          setTooLong(event.currentTarget.value.length > SNAPSHOT_LIMIT);
        }} />
    </label>
    <div className={c.refs}>
      <button type="button" onClick={compare}>Check text</button>
      <button type="button" onClick={clear}>Clear copy and result</button>
    </div>
    {file && copy?.result?.match === "normalized" && <div>
      <p>Your private case will include the entire pasted text in plain text. It stays out of report and agent exports.</p>
      <button type="button" disabled={file.disabled || !!saved} onClick={() => {
        try {
          file.change(preserveNotice(file.book, file.index, "investigator", selected, input.current!.value));
          setSaved("Copy kept. Check individual passages below or choose a passage in the private case. Save your updated case.");
        } catch { setSaved("Could not keep this copy. Check the case size and eight-copy limit."); }
      }}>Keep this copy in the private case</button>
      <p role="status">{saved}</p>
    </div>}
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

const reasons: Record<Objection, string> = {
  scope: "Another context", exception: "Exception or date", attribution: "Recipient or purpose",
  timing: "Choice or timing", uncertain: "Scope uncertain"
};

export function PassageReview({ item, bundle, session }: { item: Claim; bundle: Bundle; session: Review }) {
  const { file, copy } = session;
  const reasonId = useId();
  const [issue, setIssue] = useState<Objection | "">("");
  const [message, announce] = useState("");
  const eligible = !item.exceptions.length && item.test !== "scope";
  function record(decision: Decision) {
    if (!file) return;
    try {
      file.change(reviewPassage(file.book, file.index, item, decision));
      setIssue("");
      announce("Recorded in the private history. Save the case to keep this change.");
    } catch { announce("No decision saved. Check the copy, coverage and case limits."); }
  }
  const selected = copy?.document === item.document.id;
  const limited = selected && copy.result?.match === "normalized" && item.test === "scope";
  const mismatch = selected && !limited && !copy.result?.verified.includes(item.id);
  const evidence = item.observation && item.pointers[0] ? sourceRow(bundle, item.pointers[0]) : null;
  return <div className={c.assessment}>
    <h4>{item.question}</h4>
    <p role="status"><strong>{statusText[item.status]}</strong>
      {limited && " · The document text matches. This passage still needs a scope review."}
      {mismatch && item.test === "scope" && " · The supplied copy did not verify this quotation in context."}
      {item.status !== "scope-unchecked" && " · " + item.scope.explanation}</p>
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
          <select className={c.selector} value={issue} aria-describedby={file && issue ? reasonId : undefined}
            disabled={file?.disabled} onChange={e => {
              const reason = e.currentTarget.value as Objection | "";
              setIssue(reason); announce("");
              if (!file) session.object(item, reason);
            }}>
            <option value="">{file ? "Choose a reason" : "No objection"}</option>
            {Object.entries(reasons).map(([key, text]) =>
              <option key={key} value={key}>{text}</option>)}
          </select>
        </label>
        {file ? <>
          {issue && <p id={reasonId}>{reviewLabels[issue]}</p>}
          <button type="button" disabled={!issue || file.disabled} onClick={() => issue && record(issue)}>Record objection</button>
          {eligible && (session.verified.has(item.id) && !mismatch ? <>
            <p>Confirm only after checking the publisher, effective date, audience, page and exceptions
              in the saved notice. This records your judgement about this passage alone.</p>
            <button type="button" disabled={file.disabled || !!issue || item.scope.state === "confirmed"}
              onClick={() => record("applies")}>Confirm scope for this passage</button>
          </> : <p>To confirm applicability, check and keep a matching full policy copy above. A conflicting or
            limited passage remains unresolved.</p>)}
          <p aria-live="polite">{message}</p>
        </> : <p className={s.muted}>Your objection appears in the report and cited downloads. The original evidence stays unchanged.
          Use the offline desk to start a private case and record decisions.</p>}
      </div>
      <p>{item.attribution}</p>
      <p>{CHECKER} · {item.id} · {item.test}</p>
      <p>Normalized document SHA-256 · <code>{item.document.normalizedSha256}</code></p>
      <p>Study SHA-256 · <code>{item.evidenceSha256}</code></p>
    </details>
  </div>;
}

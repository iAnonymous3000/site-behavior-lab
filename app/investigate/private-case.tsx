"use client";

import { memo, useId, useMemo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { digestInput, incompleteDigest } from "@/lib/v3/cases/digest-input";
import { LatestClientOperation } from "@/lib/client-fetch-policy";
import {
  acceptTransfer, addStudy, annotate, encodeCase, makeBrief, pinnedEntries, preserveNotice, readPrivateFile, reviewPassage, studyReviews,
  CASE_LIMIT, NOTE_LIMIT, INTERPRETATION, MAX_STUDIES,
  type Activity, type Actor, type Casebook, type Original
} from "@/lib/v3/cases/casebook";
import { documents, snapshotReview, SNAPSHOT_LIMIT, SNAPSHOTS } from "@/lib/v3/cases/snapshot";
import { compareStudies, describeVariation, measureScope, reviewerBrief } from "@/lib/v3/cases/retest";
import { FILE_BYTES, repeats, requiresUS } from "@/lib/v3/online/protocol";
import { networkSummary, pageConflict } from "@/lib/v3/online/location";
import { STOP } from "@/lib/v3/online/observations";
import { keyFingerprint, SignatureUnavailable } from "@/lib/v3/online/signature";
import { OnlineReport } from "./online-report";
import type { CurrentCopy, Objections } from "./passage-review";
import { reviewLabels } from "@/lib/v3/online/claim-check";
import { SelectedText } from "./selected-text";
import { EvidenceCopy } from "./evidence-copy";
import { downloadText } from "./downloads";
import c from "./case.module.css";
import s from "./investigate.module.css";

const labels = {
  review: "Passage decision", selection: "Private question", snapshot: "Policy text snapshot", handover: "Receive a case with a checkpoint",
  original: "Original evidence added", note: "Reviewer note", passage: "Dated policy excerpt",
  reply: "Operator reply", correction: "Correction", transfer: "Transfer record",
  timestamp: "External timestamp reference", key: "Key fingerprint checked", reminder: "Next check", brief: "Counts-only copy created"
} as const;

function StudySettings({ original, label }: { original: Original; label: string }) {
  const { evidence: file, receipt } = original.bundle;
  const { intent } = file;
  const scope = [!intent.choices && !intent.markers && "Observation only", requiresUS(intent) && "US required",
    intent.choices && (repeats(intent) ? "repeated refusal checks" : "refusal checks"),
    intent.markers && "URL markers"].filter(Boolean);
  return <div className={c.pair}>
    <dt>{label} · <time dateTime={file.startedAt}>{file.startedAt}</time></dt>
    <dd>{STOP[file.stop]} · {file.elapsed} ms</dd>
    <dd>{networkSummary(file.location)}{pageConflict(file) && " · conflicting page region"}</dd>
    <dd>Desktop Chromium {file.chromium} · {intent.version}</dd>
    <dd>{scope.join(" · ")}</dd>
    <dd>{receipt ? <>Signed revision · <code>{receipt.claim.deployment}</code></> : "Unsigned study"}</dd>
  </div>;
}

const Difference = memo(function Difference({ first, second }: { first: Original; second: Original }) {
  const { axis, locations, blocked, paired, notices, variation } = compareStudies(first.bundle, second.bundle);
  return <section>
    <h3>{axis === "region" ? "Visits from different regions" : "Earlier and later visits"}</h3>
    {locations && <p>Scanner network · {locations[0]} then {locations[1]}.</p>}
    {axis === "region" && <p className={s.notice}>Regional contrast within 24 hours. The visits also happened at different times.
      A difference cannot be attributed to location alone.</p>}
    <p>{measureScope} Visit IDs belong to each original separately.</p>
    {blocked && <p className={s.notice}>Comparison withheld. {blocked} Read each study on its own.</p>}
    <details>
      <summary>Compare the browser, region and timing</summary>
      <dl><StudySettings original={first} label="Earlier" /><StudySettings original={second} label="Later" /></dl>
      <p>The region describes the scanner’s network checks. A website may see a different route.</p>
    </details>
    {variation.length > 0 && <details>
      <summary>How much did the same setting vary across four visits?</summary>
      <p>Distinct third-party domains with a 2xx response, including possible cache hits.
        The first two counts are from the earlier study. The last two are from the later study.
        The spread is the largest count minus the smallest.</p>
      <dl>{variation.map(describeVariation).map(row => <div key={row.title} className={c.pair}>
        <dt>{row.title}</dt>
        {row.spread !== null ? <>
          <dd>Earlier · {row.first}</dd>
          <dd>Later · {row.second}</dd>
          <dd>Spread · {row.spread}</dd>
          {row.domains.map(line => <dd key={line}>{line}</dd>)}
          {row.differences !== null && <dd>Differences from default · {row.differences}</dd>}
        </> : <dd>Withheld. {row.reason}</dd>}
      </div>)}</dl>
      <p>Domain changes compare the same round across studies. Different domains can have the same owner. These four visits cannot establish a normal range
        or show that a privacy signal caused a difference. Follow-up tests are excluded.</p>
    </details>}
    <dl>{paired.map(p => <div className={c.pair} key={p.question}>
      <dt>{p.question}</dt>
      <dd>Earlier · {p.first}</dd><dd>Later · {p.second}</dd>
      {!blocked && <dd>{p.result}{p.reason && ". " + p.reason}</dd>}
    </div>)}</dl>
    {notices.map(n => <div key={n.path}>
      <p>Notice <bdi>{n.path}</bdi> · {n.result}</p>
      {(n.earlierDate || n.laterDate) && <p>Document dates · {n.earlierDate ?? "unknown"} → {n.laterDate ?? "unknown"}</p>}
      {n.changes.length > 0 && <details>
        <summary>Compare matched statements</summary>
        <p>These are text matches. A missing match may reflect a layout or wording change. Check the scope of both documents.</p>
        <ul>{n.changes.map(x => <li key={x.kind}>{x.kind} · {x.change}
          {x.earlier && <p>Earlier · <code>{x.earlier}</code></p>}
          {x.later && <p>Later · <code>{x.later}</code></p>}</li>)}</ul>
      </details>}
    </div>)}
    <p className={s.muted}>A difference can reflect timing, geography or a site experiment. Page-reported region is a hint.
      No result here establishes the cause of a change.</p>
  </section>;
});

type Action = Activity | "snapshot" | "handover";

function custodyHint(action: Action) {
  switch (action) {
    case "snapshot": return "Paste the public text including headings and exceptions. Keep blank lines between paragraphs. Only the pasted text is saved. A mismatch can reflect formatting, omitted disclosures or a different revision.";
    case "handover": return "Enter the checkpoint you received separately, choose the sender and your receiving role, then describe how the copy arrived. The checkpoint covers the case before this entry. Roles are self-reported.";
    case "transfer": return "Record the date, responsible roles, what was transferred and how the recipient verified the digest.";
    case "passage": return "Record the public document, section, retrieval date, effective date and relevant wording including exceptions.";
    case "timestamp": return "Record the independent service, time and subject digest. Keep the external receipt separately. This does not validate a timestamp.";
    case "key": return "Enter the public key fingerprint you obtained separately. The log records a match only.";
    case "correction": return "Identify the earlier entry, the error, the supporting row and the replacement interpretation.";
    case "reply": return "Summarize the response, date and supporting records. Exclude personal and confidential details.";
    case "reminder": return "Save a date in the case. Reopen it manually. No scheduled visits or notifications.";
    default: return "Record your question, relevant visit IDs, an alternative explanation and evidence needed to resolve it.";
  }
}

const hiddenNotice = "The original notice may contain hidden control characters. Removing them changes the text and can prevent a digest match.";

const NoticeMatch = memo(function NoticeMatch({ study, document, copy }: { study: Original; document: number; copy: string }) {
  try {
    const review = snapshotReview(study.bundle, document, copy);
    return <p>Document D{document} · <bdi>{review.path}</bdi>. {review.explanation}
      {review.clauses.length > 0 && " Matching passages · " + review.clauses.join(", ") + "."}
      {review.context.length > 0 && " Withheld passages and context found · " + review.context.join(", ") + "."}
      {review.stated && " Copy says " + review.stated.label + " " + review.stated.day + "."}</p>;
  } catch {
    return <p>Check the document and pasted text. {hiddenNotice}</p>;
  }
});

type Draft = { note: string; hash: string };
const emptyDraft: Draft = { note: "", hash: "" };
function Annotation({ book, index, change, draft, onDraft }: {
  book: Casebook; index: number; change: (b: Casebook) => void; draft: Draft; onDraft: (draft: Draft) => void;
}) {
  const [actor, setActor] = useState<Actor>("investigator");
  const [action, setAction] = useState<Action>("note");
  const study = book.studies[index];
  const options = documents(study.bundle);
  const [doc, setDoc] = useState(options[0]?.document);
  const [sender, setSender] = useState<Actor>("custodian");
  const snapshot = action === "snapshot";
  const transfer = action === "handover";
  const { note, hash } = draft;
  const [message, setMessage] = useState("");
  const key = action === "key";
  const drafting = !!note || !!hash;
  const limit = snapshot ? SNAPSHOT_LIMIT : NOTE_LIMIT;
  const tooLong = note.length > limit;
  const noticeId = useId();
  const digest = digestInput(hash);
  function record() {
    if (tooLong || digest === null) return;
    try {
      const pin = digest;
      const value = snapshot ? preserveNotice(book, index, actor, doc, note) :
        transfer ? acceptTransfer(book, index, sender, actor, pin, note) :
          annotate(book, index, actor, action, key ? "" : note, key || action === "timestamp" ? pin : null);
      change(value);
      onDraft(emptyDraft); setMessage("Added to the local history. Save the case to keep this entry.");
    } catch {
      setMessage(transfer ? "Check the independently received checkpoint, different sending and receiving roles, and your handoff note." :
        snapshot ? hiddenNotice + " A case can hold up to " + SNAPSHOTS + " snapshots and 100 entries." :
        key ? "No key match recorded. Check the independent fingerprint and the study signature." :
        "Check the entry, date or digest. Use plain text without hidden controls. A case can hold 100 entries.");
    }
  }
  return <details className={c.action}>
    <summary>Add a note, source or custody record</summary>
    <label>Recorded by
      <select value={actor} onChange={e => setActor(e.currentTarget.value as Actor)}>
        <option value="investigator">Investigator</option><option value="reviewer">Reviewer</option>
        <option value="custodian">Evidence custodian</option>
      </select>
    </label>
    <label>Entry type
      <select value={action} disabled={drafting} onChange={e => {
        setAction(e.currentTarget.value as Action); setMessage(""); onDraft(emptyDraft);
      }}>
        {Object.entries(labels).filter(([k]) => k !== "original" && k !== "brief" &&
          (k !== "snapshot" || options.length) && (k !== "key" || study.bundle.receipt)).map(([k, label]) => <option value={k} key={k}>{label}</option>)}
      </select>
    </label>
    <p className={s.muted}>{custodyHint(action)} Avoid personal details, credentials and identifiers.</p>
    {transfer && <label>Received from
      <select value={sender} onChange={e => setSender(e.currentTarget.value as Actor)}>
        <option value="custodian">Evidence custodian</option><option value="investigator">Investigator</option><option value="reviewer">Reviewer</option>
      </select>
    </label>}
    {snapshot && <label>Document in this study
      <select value={doc} disabled={drafting} onChange={e => setDoc(Number(e.currentTarget.value))}>
        {options.map(o => <option key={o.document} value={o.document}>D{o.document} · {o.path}</option>)}
      </select>
    </label>}
    {(snapshot || transfer) && <p>This requires case version 2 or later. Earlier checkpoints still cover their own entries.
      Keep the previous file. Snapshots and custody records stay out of findings copies.</p>}
    {action === "reminder" ? <label>Review date <input type="date" value={note} autoComplete="off" onChange={e => { onDraft({ ...draft, note: e.currentTarget.value }); setMessage(""); }} /></label> :
      !key && <><label>{snapshot ? "Private copy of policy text" : "Private entry"}
        <textarea rows={snapshot ? 8 : 4} autoComplete="off" spellCheck={false}
          aria-invalid={tooLong} aria-describedby={noticeId}
          value={note} onChange={e => { onDraft({ ...draft, note: e.currentTarget.value }); setMessage(""); }} />
      </label>
        <span id={noticeId}>{note.length.toLocaleString("en-US")} of {limit.toLocaleString("en-US")} characters</span>
      </>}
    {snapshot && note && !tooLong && <NoticeMatch study={study} document={doc} copy={note} />}
    {(key || transfer || action === "timestamp") && <label>{transfer ? "Separately received checkpoint" : key ? "Independent public key SHA-256" : "External receipt SHA-256"}
      <input value={hash} autoComplete="off" spellCheck={false} onChange={e => { onDraft({ ...draft, hash: e.currentTarget.value }); setMessage(""); }} /></label>}
    <button type="button" disabled={tooLong || digest === null || (!key && !note.trim()) || ((key || transfer || action === "timestamp") && !hash.trim())}
      onClick={record}>Append entry</button>
    {drafting && <button type="button" onClick={() => {
      onDraft(emptyDraft); setMessage("Draft discarded.");
    }}>Discard draft</button>}
    <div role="status">{tooLong ? "The whole draft is still here. Shorten it to " + limit.toLocaleString("en-US") + " characters or fewer before appending." :
      digest === null ? incompleteDigest : message || (drafting && "Append this entry or discard your draft before changing studies or saving the case.")}</div>
  </details>;
}

const Brief = memo(function Brief({ book, index, change }: { book: Casebook; index: number; change: (b: Casebook) => void }) {
  const [message, setMessage] = useState("");
  const bundle = book.studies[index].bundle;
  const preview = useMemo(() => reviewerBrief(bundle), [bundle]);
  return <details className={c.action}>
    <summary>Preview a redacted copy</summary>
    <p>Only the following counts and fixed labels leave this case. Keep the original private.</p>
    <pre tabIndex={0} role="region" aria-label="Counts-only preview">{preview}</pre>
    <button type="button" onClick={() => {
      try {
        const { updated, body } = makeBrief(book, index);
        downloadText(body, "review-counts.txt", "text/plain");
        change(updated); setMessage("Copy created. Its SHA-256 is recorded in the private history.");
      } catch { setMessage("Could not record the copy. Check the 100-entry limit."); }
    }}>Save counts only</button>
    <div role="status">{message}</div>
  </details>;
});

const History = memo(function History({ book }: { book: Casebook }) {
  const [pin, setPin] = useState("");
  const expected = digestInput(pin);
  const covered = useMemo(() => expected ? pinnedEntries(book, expected) : 0, [book, expected]);
  return <details className={c.action}>
    <summary>Check history · {book.log.length} entries</summary>
    <p>The history links file bytes and local entries. Save the checkpoint separately to detect a rewritten history.
      The scanner signature covers its own receipt. Roles, notes and local clock times are self-reported.</p>
    <p>Case checkpoint · SHA-256 <code>{book.checkpoint}</code></p>
    <button type="button" onClick={() => downloadText(book.checkpoint + "\n", "case-checkpoint.txt", "text/plain")}>Save checkpoint</button>
    <label>Independent case checkpoint
      <input value={pin} onChange={e => setPin(e.currentTarget.value)} autoComplete="off" spellCheck={false} />
    </label>
    <div role="status">{expected === null ? incompleteDigest : expected && (covered === book.log.length ? "Checkpoint matches this edition." :
      covered ? "Earlier checkpoint matches through entry " + covered + ". Later entries are outside that checkpoint." :
      "Checkpoint mismatch. Check the edition.")}</div>
    <ol>{book.log.map(e => <li key={e.sha256}>
      <strong>{labels[e.action]}</strong> · Study {1 + book.studies.findIndex(s => s.sha256 === e.study)} · {e.actor} · {e.at}
      {e.action === "review" && <p>{e.passage} · {reviewLabels[e.decision]}{e.snapshot && " · Copy from entry " + e.snapshot}</p>}
      {e.action === "selection" && <p>Copy from entry {e.snapshot} · {e.test} · Characters {e.start + 1}–{e.end}</p>}
      {e.action === "handover" && <p>From {e.from} to {e.actor}. Matched the preceding checkpoint.</p>}
      {e.action === "snapshot" ? <details>
        <summary>Review private text and match</summary>
        <NoticeMatch study={book.studies.find(study => study.sha256 === e.study)!} document={e.document} copy={e.note} />
        <pre tabIndex={0} role="region" aria-label="Private policy text">{e.note}</pre>
      </details> : e.note && <p className={c.note}>{e.note}</p>}
      {e.reference && <p>{e.action === "review" ? "Document" : e.action === "selection" ? "Selected text" : e.action === "snapshot" ? "Pasted text" : e.action === "handover" ? "Received case checkpoint" :
        e.action === "brief" ? "Copy" : e.action === "key" ? "Key" : e.action === "timestamp" ? "External receipt" : "Canonical evidence"} SHA-256 · <code>{e.reference}</code></p>}
      <p>Entry SHA-256 · <code>{e.sha256}</code></p>
    </li>)}</ol>
  </details>;
});

type Inputs = { initial: Casebook; fresh: boolean; onDirty: (dirty: boolean) => void };
export function CasePanel({ initial, fresh, onDirty }: Inputs) {
  const [book, setBook] = useState(initial);
  const [reading, show] = useState(fresh);
  const [copy, setCopy] = useState<CurrentCopy>(null);
  const readingTitle = useRef<HTMLDivElement>(null);
  const [selected, select] = useState(initial.studies.length - 1);
  const [operation] = useState(() => new LatestClientOperation());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(fresh ? "" : initial.checkpoint);
  const [requested, setRequested] = useState("");
  const [checked, setChecked] = useState("");
  const verify = useRef<HTMLInputElement>(null);
  const [entry, setEntry] = useState(emptyDraft);
  const draft = !!entry.note || !!entry.hash;
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), []);
  useLayoutEffect(() => onDirty(draft || saved !== book.checkpoint), [draft, saved, book.checkpoint, onDirty]);
  const input = useRef<HTMLInputElement>(null);
  const study = book.studies[selected];
  const { evidence: run, receipt } = study.bundle;
  const due = book.log.findLast(e => e.action === "reminder")?.note;
  useEffect(() => () => operation.cancel(), [operation]);
  function change(next: Casebook) {
    setBook(next); setError("");
  }
  function checkSaved(file: File) {
    void operation.run(async signal => {
      const raw = await readPrivateFile(file, signal, CASE_LIMIT);
      signal.throwIfAborted();
      if (raw !== encodeCase(book)) throw new Error("Wrong edition");
      return book.checkpoint;
    }, {
      onStart: () => { setBusy(true); setChecked(""); setError(""); },
      onSuccess: value => { setSaved(value); setChecked(value); },
      onError: () => setError("The copy does not match the current case. Check the file or save this edition again."),
      onSettled: () => setBusy(false)
    });
  }
  function add(file: File) {
    void operation.run(async signal => {
      const raw = await readPrivateFile(file, signal, FILE_BYTES);
      const next = await addStudy(book, raw);
      signal.throwIfAborted();
      return next;
    }, {
      onStart: () => { setBusy(true); setError(""); },
      onSuccess: value => { setBook(value); select(value.studies.length - 1); setCopy(null); show(false); },
      onError: issue => setError(issue instanceof SignatureUnavailable ? issue.message :
        "Choose a later, distinct online evidence file for the same final origin, up to 8 MiB. The existing case was kept."),
      onSettled: () => setBusy(false)
    });
  }
  return <><section className={c.casebook} aria-label="Private case">
    <h2 tabIndex={-1} ref={title}>Private case · <bdi>{new URL(run.origin).hostname}</bdi></h2>
    <p>Only in this tab. Save a private file before leaving. It contains originals and all notes in plain text.
      Keep it somewhere protected. Interpretation · {INTERPRETATION}.</p>
    <div className={s.actions}>
      <button type="button" disabled={busy || draft} onClick={() => {
        try {
          downloadText(encodeCase(book), "investigation-case.json", "application/json");
          setRequested(book.checkpoint); setChecked(""); setError("");
        } catch { setError("The case could not be saved. Save each original separately."); }
      }}>Save private case</button>
      {requested === book.checkpoint && <>
        <input type="file" ref={verify} hidden autoComplete="off" accept="application/json,.json" onChange={e => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = "";
          if (file) checkSaved(file);
        }} />
        <button type="button" disabled={busy || draft} onClick={() => verify.current?.click()}>Verify downloaded case</button>
      </>}
      {book.studies.length < MAX_STUDIES && <>
        <input type="file" ref={input} hidden autoComplete="off" accept="application/json,.json" onChange={e => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = "";
          if (file) add(file);
        }} />
        <button type="button" disabled={busy || draft} onClick={() => input.current?.click()}>Add a later study</button>
      </>}
    </div>
    <p className={s.muted} role="status">{busy ? "Verifying the new file in this tab…" :
      draft ? "A draft entry has not been appended." :
      requested === book.checkpoint ? (checked === requested
        ? "Saved file matches the current case."
        : "Download requested. Verify the file here before clearing this tab. Nothing is uploaded.") :
      saved === book.checkpoint ? "No changes since opening this case." : "Unsaved changes. Save a new copy to preserve them."}
      {due && " Next check · " + due + "."}</p>
    {error && <p className={s.notice} role="alert">{error}</p>}
    <fieldset disabled={busy} className={c.studies}>
      <legend>Evidence and notes</legend>
      <label>Study to review
        <select value={selected} disabled={draft} onChange={e => { select(Number(e.currentTarget.value)); setCopy(null); show(false); }}>
          {book.studies.map((item, i) => <option key={item.sha256} value={i}>{i + 1} · {item.bundle.evidence.startedAt}</option>)}
        </select>
      </label>
      <p>{STOP[run.stop]} · {run.intent.version} · Chromium {run.chromium}</p>
      <p>Original file SHA-256 · <code>{study.sha256}</code></p>
      {receipt ? <p>Signature verified under the included key. Check the issuer separately.
        Scanner revision · <code>{receipt.claim.deployment}</code><br />
        Public key SHA-256 · <code>{keyFingerprint(receipt.proof.publicKey)}</code></p> :
        <p className={s.notice}>Unsigned original. The issuer cannot be identified from the digest.</p>}
      <div className={s.actions}>
        <button type="button" onClick={() => downloadText(study.raw, "study-" + (selected + 1) + ".json", "application/json")}>Save exact original</button>
        <button type="button" onClick={() => {
          show(true); requestAnimationFrame(() => readingTitle.current?.focus());
        }}>Read selected report</button>
      </div>
      {selected > 0 && <Difference first={book.studies[selected - 1]} second={study} />}
      <Annotation key={"note-" + selected} book={book} change={change} index={selected} draft={entry} onDraft={setEntry} />
      <SelectedText key={selected} book={book} index={selected} change={change} />
      <Brief key={"brief-" + selected} book={book} change={change} index={selected} />
      {book.studies.length > 1 && <EvidenceCopy key={book.checkpoint + JSON.stringify(copy?.pending)}
        studies={book.studies.map((s, i) => ({
          ...s, reviews: studyReviews(book, i).concat(i === selected && copy ? copy.pending : [])
        }))} />}
      <History book={book} />
    </fieldset>
    <p className={s.muted}>Up to three chronological studies of the same site and 100 log entries. Retest only with current permission.
      Automatic comparisons require the same signed scanner revision and matching checks.
      Reopen a saved case from Investigate a website.</p>
  </section>
    {reading && <div ref={readingTitle} tabIndex={-1}>
      <OnlineReport key={study.sha256} bundle={study.bundle} original={study.raw} imported
        reviewCase={{ book, index: selected, change, disabled: busy || draft, copy, setCopy }} />
    </div>}
  </>;
}

export function StartCase({ raw, objections, onStart }: { raw: string; objections: Objections; onStart: (casebook: Casebook) => void }) {
  const [operation] = useState(() => new LatestClientOperation());
  useEffect(() => () => operation.cancel(), [operation]);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  return <div className={s.actions}>
    <button type="button" disabled={pending} onClick={() => {
      void operation.run(async () => {
        let book = await addStudy(null, raw);
        for (const [item, issue] of objections) book = reviewPassage(book, 0, item, issue);
        return book;
      }, {
        onStart: () => { setPending(true); setFailed(false); },
        onSuccess: onStart,
        onError: () => setFailed(true),
        onSettled: () => setPending(false)
      });
    }}>Start a private case</button>
    <span className={s.muted}>Keep objections, review scope against a saved copy or compare a later study.
      Decisions and selected passages use case version 3.</span>
    {failed && <span role="alert">Could not recheck the original. Keep the evidence file.</span>}
  </div>;
}

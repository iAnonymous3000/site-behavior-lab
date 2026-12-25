"use client";

import { useState } from "react";
import { ledger, reviewPath, type EvidenceQuestion, type PublicCase } from "@/lib/v3/cases/questions";
import { SourceCheck } from "./source-check";
import { NextStep } from "./next-step";
import { downloadText } from "./downloads";
import c from "./case.module.css";
import s from "./investigate.module.css";

function Answer({ item, card, rows, agency, expanded }: {
  item: PublicCase; card: EvidenceQuestion; rows: Record<string, string>; agency?: string; expanded: boolean;
}) {
  const Question = expanded ? "h2" : "h3";
  const Subtitle = expanded ? "h3" : "h4";
  const q = card;
  const date = item.measured.slice(0, 10);
  const evidence = ["Measured " + item.measured, item.source, "Source SHA-256 · " + item.sha256, ...q.rows].join("\n");
  const text = [q.question, q.answer, item.scope, q.observation,
    q.passage && "“" + q.passage.text + "”\n" + q.passage.title + " · " + q.passage.location + "\n" + q.passage.source,
    q.limit, "Follow up · " + q.next, evidence, "Review " + q.id + " · " + item.reviewed + " · revision " + item.revision,
    "Documents can change. " + item.reply, ledger].filter(Boolean).join("\n\n");
  return <article className={c.answer} id={q.id}>
    <div className={s.kicker}>{q.id} · Measured <time>{date}</time></div>
    <Question className={c.question}>{q.question}</Question>
    <p className={c.verdict}>{q.answer}</p>
    {q.passage && <blockquote>
      “{q.passage.text}”
      <footer><a href={q.passage.source} rel="noreferrer">{q.passage.title}</a> · {q.passage.location} · Reviewed <time>{item.reviewed}</time>.
        The wording may have changed since capture.</footer>
    </blockquote>}
    <Subtitle className={c.subhead}>What the browser saw</Subtitle>
    <p>{q.observation}</p>
    <Subtitle className={c.subhead}>What could change the interpretation</Subtitle>
    <p>{q.limit}</p>
    <details className={c.rows}>
      <summary>Inspect {q.rows.length} source rows</summary>
      <p className={s.muted}>From the published file, reformatted for reading. These JSON pointers use positions starting at zero.</p>
      {q.rows.map(path => <details key={path}>
        <summary><code>{path}</code></summary>
        <pre tabIndex={0} role="region" aria-label={"Source row " + path}>{rows[path]}</pre>
      </details>)}
      <p><a rel="noreferrer" href={item.source}>Full source</a> · SHA-256 <code>{item.sha256}</code></p>
    </details>
    <Subtitle className={c.subhead}>What to check next</Subtitle>
    <p>{q.next}</p>
    <NextStep lead={{
      domain: item.domain, date, observation: q.observation, limit: q.limit, agency,
      question: "Could you clarify the following question?\n\n" + q.question + "\n\n" + q.next, evidence
    }} />
    <button type="button" onClick={() => downloadText(text + "\n", q.id + ".txt", "text/plain")}>Save answer with citations</button>
  </article>;
}

export function ReviewCards({ item, corrections, archived, rows, base, agency, expanded = false }: {
  item: PublicCase; rows: Record<string, string>; base: string; agency?: string; expanded?: boolean;
  corrections: string[]; archived: boolean;
}) {
  const [selected, choose] = useState(0);
  const choices = item.questions;
  return <section className={c.review}>
    <p className={s.kicker}>Site Behavior Lab · <span className={c.date}>Reviewed <time>{item.reviewed}</time></span></p>
    {expanded ? <h1>{item.title}</h1> : <h2>{item.title}</h2>}
    <p>{item.scope}</p>
    <SourceCheck key={item.sha256} item={item} base={base} archived={archived} />
    <div className={c.columns}>
      <div>
        {!expanded && <label className={c.compact}>Choose a question
          <select value={selected} onChange={event => choose(Number(event.currentTarget.value))}>
            {choices.map((q, i) => <option key={q.id} value={i}>{q.question}</option>)}
          </select>
        </label>}
        <nav aria-label={"Questions about " + item.domain} className={c.navigator}>
          <strong>Choose a question</strong>
          {choices.map((q, i) => expanded ? <a key={q.id} href={"#" + q.id}>{q.question}</a> :
            <button key={q.id} type="button" aria-pressed={selected === i} onClick={() => choose(i)}>{q.question}</button>)}
        </nav>
      </div>
      <div aria-live={expanded ? undefined : "polite"}>
        {(expanded ? choices : [choices[selected]]).map(card =>
          <Answer expanded={expanded} key={card.id} item={item} card={card} rows={rows} agency={agency} />)}
      </div>
    </div>
    <div className={c.sources}>
      {!expanded && <a href={base + reviewPath(item)}>Read all {choices.length} answers</a>}
      {item.slug === "mozilla" && <a href={base + "/investigate/mozilla/"}>Inspect the Mozilla study</a>}
      <details>
        <summary>Sources, scope and corrections</summary>
        <p>Website operator · {item.operator}. Study started {item.measured}. Public documents were checked separately on {item.reviewed}.
          This review concerns specific browser visits. It cannot establish a violation, individual exposure or harm.</p>
        <ul>{item.reading.map(r => <li key={r.url}><a href={r.url} rel="noreferrer">{r.title}</a></li>)}</ul>
        <p><a href={item.source} rel="noreferrer">Published evidence</a> · revision <code>{item.revision}</code></p>
        <p>{item.reply} {corrections.length ? "Correction entries · " + corrections.join(", ") + "." :
          "No correction is attached to this study in this edition."} <a href={ledger} rel="noreferrer">Review or report a correction</a>.</p>
      </details>
    </div>
  </section>;
}

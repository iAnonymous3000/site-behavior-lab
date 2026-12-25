"use client";

import { useRef, useState } from "react";
import type { CaseRows } from "@/lib/v3/cases/library";
import { reviewPath } from "@/lib/v3/cases/questions";
import { examples, labels, practicePacket, type Verdict } from "@/lib/v3/cases/practice";
import { SourceCheck } from "../source-check";
import { downloadJson } from "../downloads";
import c from "../case.module.css";
import { BrowserControls } from "../browser-controls";
import s from "../investigate.module.css";

export function Practice({ base, rows, archived }: { base: string; rows: CaseRows; archived: string[] }) {
  const [index, choose] = useState(0);
  const [answers, setAnswers] = useState<Record<string, Verdict>>({});
  const { item, q, claim, verdict } = examples[index];
  const heading = useRef<HTMLHeadingElement>(null);
  function showClaim(next: number) {
    choose(next);
    // The old article (including the pressed button) is replaced. Restore
    // the reading position after React commits the new heading.
    requestAnimationFrame(() => {
      heading.current?.focus({ preventScroll: true });
      heading.current?.closest("article")?.scrollIntoView({ block: "start" });
    });
  }
  const selected = answers[q.id];
  const seen = Object.keys(answers).length;
  return <BrowserControls base={base} label="Answers and file checks">
    <div className={c.review}>
    <div className={c.columns}>
      <div>
        <label className={c.compact}>Choose an example · Reviewed {seen} of {examples.length}
          <select value={index} onChange={event => choose(Number(event.currentTarget.value))}>
            {examples.map(({ topic, q: entry }, i) => <option key={entry.id} value={i}>
              {i + 1} · {topic}{answers[entry.id] ? " ✓" : ""}
            </option>)}
          </select>
        </label>
        <nav aria-label="Select an example" className={c.navigator}>
          <strong>Reviewed {seen} of {examples.length}</strong>
          {examples.map(({ item: site, q: entry }, i) => <button type="button" key={entry.id}
            aria-pressed={i === index} onClick={() => showClaim(i)}>
            {site.domain} · {entry.question}{answers[entry.id] ? " ✓" : ""}
          </button>)}
        </nav>
      </div>
      <article className={c.answer} key={q.id}>
        <div className={s.kicker}>Claim {index + 1} · {item.domain} · <time>{item.measured.slice(0, 10)}</time></div>
        <h2 ref={heading} tabIndex={-1}>{claim}</h2>
        <p>{item.scope}</p>
        {q.passage && <blockquote>“{q.passage.text}”
          <footer>{q.passage.title} · {q.passage.location} · Reviewed <time>{item.reviewed}</time></footer>
        </blockquote>}
        <div className={c.rows}>
          <h3>Check the source rows</h3>
          <p className={s.muted}>{item.reportId
            ? "Positions in a JSON list start at zero. Request 49 is at position 48."
            : "This study keeps selected requests. Each row’s position field gives its request number."}</p>
          {q.rows.map(path => <details key={path}>
            <summary><code>{path}</code></summary>
            <pre tabIndex={0} role="region" aria-label={"Evidence row " + path}>{rows[item.slug][path]}</pre>
          </details>)}
        </div>
        <SourceCheck item={item} base={base} archived={archived.includes(item.slug)} />
        <h3>What can you conclude?</h3>
        <div className={s.choices} role="group" aria-label="Your reading of the claim">
          {(Object.keys(labels) as Verdict[]).map(answer => <button type="button" key={answer}
            aria-pressed={selected === answer}
            onClick={() => setAnswers(previous => ({ ...previous, [q.id]: answer }))}>{labels[answer]}</button>)}
        </div>
        <div aria-live="polite" aria-atomic="true">
          {selected && <>
            <h4>{selected === verdict ? "Your reading agrees with the review" : "The review reached a different answer"} · {labels[verdict]}</h4>
            <p><strong>{q.answer}</strong></p>
            <p>{q.observation}</p><p>{q.limit}</p><p>{q.next}</p>
            <a href={base + reviewPath(item) + "#" + q.id}>Read the review and citations</a>
          </>}
        </div>
        <div className={c.links}>
          {index > 0 && <button type="button" onClick={() => showClaim(index - 1)}>Previous example</button>}
          {index < examples.length - 1 && <button type="button" onClick={() => showClaim(index + 1)}>Next example</button>}
        </div>
      </article>
    </div>
    <div className={s.actions}>
      <button type="button" onClick={() => downloadJson(practicePacket(rows), "reading-exercise.json")}>
        Save all questions and evidence
      </button>
      <button type="button" disabled={!seen} onClick={() => { setAnswers({}); showClaim(0); }}>Clear answers</button>
    </div>
    <p className={s.muted}>Your selections stay in this tab. The exercise file contains public excerpts and questions only.</p>
    </div>
  </BrowserControls>;
}

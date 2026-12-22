"use client";

import { useState } from "react";
import { inquiry, type Audience, type Lead } from "@/lib/v3/cases/inquiry";
import { downloadText } from "./findings";
import c from "./case.module.css";
import s from "./investigate.module.css";

export function NextStep({ lead }: { lead: Lead }) {
  const [audience, choose] = useState<Audience>("operator");
  const [open, setOpen] = useState(false);
  const draft = open ? inquiry(lead, audience) : "";
  return <details className={c.action} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Draft a question or records request</summary>
    {open && <><label>Intended recipient
      <select value={audience} onChange={e => choose(e.currentTarget.value as Audience)}>
        <option value="operator">Website operator</option>
        <option value="reviewer">Independent reviewer</option>
        <option value="federal">U.S. federal agency</option>
        <option value="local">State or local public records office</option>
      </select>
    </label>
    {audience === "federal" && <p>Confirm the federal agency, its process and any fees first.
      Request existing records. <a href="https://www.foia.gov/faq.html" target="_blank" rel="noreferrer">Read the FOIA guide (new tab)</a>.</p>}
    {audience === "local" && <p>Check the applicable state or local procedure, recipient and fees. Federal FOIA is a separate process.</p>}
    <pre tabIndex={0} role="region" aria-label="Draft text">{draft}</pre>
    <div className={s.actions}>
      <button type="button" onClick={() => downloadText(draft + "\n", "privacy-question.txt", "text/plain")}>Save draft</button>
      <span className={s.muted}>Nothing is sent. Review the dates, scope and details before sharing. No evidence files are attached.</span>
    </div></>}
  </details>;
}

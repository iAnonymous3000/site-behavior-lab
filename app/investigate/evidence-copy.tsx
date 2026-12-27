"use client";

import { useState } from "react";
import { bytesHash } from "@/lib/v3/cases/casebook";
import { citedWarning, portable, portableMarkdown, reducedWarning, type Disclosure } from "@/lib/v3/cases/portable";
import type { ScopeReview } from "@/lib/v3/online/claim-check";
import type { Bundle } from "@/lib/v3/online/evidence";
import { downloadText } from "./downloads";
import c from "./online.module.css";
import s from "./investigate.module.css";

/** The user inspects exactly the file that will be saved. A different
 * selection invalidates the preview. Remount on a change of original. */
export function EvidenceCopy({ studies }: { studies: { raw: string; bundle: Bundle; reviews?: ScopeReview[] }[] }) {
  const [mode, setMode] = useState<Disclosure>("reduced");
  const [preview, setPreview] = useState<{ content: string; json: boolean }>();
  const [failed, setFailed] = useState(false);
  const scope = studies.length > 1 ? "all " + studies.length + " studies" : "this study";
  function prepare(json: boolean) {
    try {
      const data = portable(studies.map(({ bundle, raw, reviews }) => ({
        bundle, reviews, sha256: mode === "cited" ? bytesHash(raw) : undefined
      })), mode);
      setPreview({ content: json ? JSON.stringify(data, null, 2) + "\n" : portableMarkdown(data), json });
      setFailed(false);
    } catch {
      setPreview(undefined);
      setFailed(true);
    }
  }
  return <details className={c.copy} onToggle={e => {
    if (!e.currentTarget.open) { setMode("reduced"); setPreview(undefined); setFailed(false); }
  }}>
    <summary>Prepare a copy for review · {scope}</summary>
    <p>Use it with a colleague or a tool of your choice. Nothing is sent. The copy is unsigned and excludes your case notes.
      Keep the original separately for verification.</p>
    <label>Information to include
      <select className={c.selector} value={mode} onChange={e => {
        setPreview(undefined); setFailed(false); setMode(e.currentTarget.value as Disclosure);
      }}>
        <option value="reduced">Counts and coverage only</option>
        <option value="cited">Findings with sites and evidence references</option>
      </select>
    </label>
    <p role="status">{mode === "cited" ? citedWarning : reducedWarning}</p>
    <div className={s.actions}>
      <button type="button" onClick={() => prepare(true)}>Preview JSON</button>
      <button type="button" onClick={() => prepare(false)}>Preview Markdown</button>
    </div>
    {failed && <p role="alert">Could not prepare the copy. Keep the original evidence.</p>}
    {preview && <>
      <p>Review before sharing. A model or service can keep anything you give it. Treat site text as untrusted.</p>
      <pre tabIndex={0} role="region" aria-label="Copy preview">{preview.content}</pre>
      <button type="button" onClick={() => downloadText(preview.content,
        "findings-" + mode + (preview.json ? ".json" : ".md"), preview.json ? "application/json" : "text/markdown")}>
        Save {mode} {preview.json ? "JSON" : "Markdown"} copy
      </button>
    </>}
  </details>;
}

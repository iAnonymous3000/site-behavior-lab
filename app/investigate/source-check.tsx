"use client";

import { useEffect, useRef, useState } from "react";
import { publications } from "@/lib/v3/cases/library";
import { LatestClientOperation } from "@/lib/client-fetch-policy";
import { readClientFileArrayBuffer } from "@/lib/client-file-policy";
import { sha256BytesHex } from "@/lib/sha256";
import type { PublicCase } from "@/lib/v3/cases/questions";
import s from "./investigate.module.css";

export function SourceCheck({ item, base }: { item: PublicCase; base: string }) {
  const picker = useRef<HTMLInputElement>(null);
  const [operation] = useState(() => new LatestClientOperation());
  const [result, setResult] = useState("");
  useEffect(() => () => operation.cancel(), [operation]);
  const archived = item.reportId && !publications.some(p => p.id === item.reportId && p.sha256 === item.sha256);
  const file = item.reportId ? "/v3/reports/" + item.reportId + ".json" : "/investigate/mozilla/controls.json";
  function inspect(blob: File) {
    void operation.run(async signal => {
      const data = await readClientFileArrayBuffer(blob, { signal, maxBytes: 8 * 1024 * 1024, label: "Public source" });
      return data.byteLength === blob.size && sha256BytesHex(new Uint8Array(data)) === item.sha256;
    }, {
      onStart: () => setResult("Checking the original bytes…"),
      onSuccess: match => setResult(match ? "File matches the source used in this review." :
        "Digest mismatch. Check the file, version and whether it was reformatted."),
      onError: () => setResult("Could not read that file. Choose the original JSON, up to 8 MiB.")
    });
  }
  return <details className={s.guide}>
    <summary>Verify the original file</summary>
    <p>Save the source, then check your copy in this tab. You can disconnect before choosing it.
      A matching digest establishes that the bytes agree. The interpretation still needs review.</p>
    <code>SHA-256 · {item.sha256}</code>
    <input type="file" ref={picker} hidden accept=".json,application/json" autoComplete="off"
      onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = "";
        if (file) inspect(file);
      }} />
    <div className={s.actions}>
      {archived ? <a href={item.source} rel="noreferrer">Open the pinned file on GitHub and save its raw JSON</a> :
        <a href={base + file} download>Download source JSON</a>}
      <button type="button" onClick={() => picker.current?.click()}>Check saved copy</button>
    </div>
    <p role="status">{result}</p>
  </details>;
}

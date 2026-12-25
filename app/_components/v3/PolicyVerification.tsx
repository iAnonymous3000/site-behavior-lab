"use client";

import { useRef, useState } from "react";
import { verifyPolicyText } from "@/lib/v3/report-evidence";
import type { PolicySummaryV3 } from "@/lib/v3/schema";

const results = {
  unavailable: "The scan has no full text digest to check.",
  different: "The text differs. A later revision, different region or a different page layout can change the result.",
  "passage-mismatch": "The text digest matches but a recorded passage does not match its position.",
  match: "The normalized text and all recorded passages match. This verifies the copy, without establishing who published it."
};

export function PolicyVerification({ policy }: { policy: PolicySummaryV3 }) {
  const [message, setMessage] = useState("");
  const selection = useRef(0);
  if (!policy.textSha256 || policy.truncated) return null;
  return <details>
    <summary>Verify a saved copy of the notice</summary>
    <p>Use the visible text of the whole page as a UTF-8 text file, up to 1 MiB.
      Your browser compares it here. No text leaves your device.</p>
    <p>Whitespace is collapsed to single spaces and trimmed. Positions start at zero and count UTF-16 code units.</p>
    <p>SHA-256 <code style={{overflowWrap: "anywhere"}}>{policy.textSha256}</code></p>
    <label>Saved notice <input type="file" accept="text/plain,.txt" onChange={async event => {
      const file = event.currentTarget.files?.[0];
      const current = ++selection.current;
      if (!file) return setMessage("");
      if (file.size > 1024 * 1024) return setMessage("Choose a text file up to 1 MiB.");
      setMessage("Checking the saved text…");
      try {
        const body = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
        if (selection.current === current) setMessage(results[verifyPolicyText(policy, body)]);
      } catch {
        if (selection.current === current) setMessage("Could not read that file as UTF-8 text.");
      }
    }}/></label>
    <p role="status">{message}</p>
  </details>;
}

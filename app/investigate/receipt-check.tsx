"use client";

import { useEffect, useState } from "react";
import { digestInput, incompleteDigest } from "@/lib/v3/cases/digest-input";
import { LIVE_SCAN_API_BASE, scannerApiUrl } from "@/app/client-runtime";
import { fetchJsonWithPolicy, LatestClientOperation } from "@/lib/client-fetch-policy";
import { KEY_PATH, keyFingerprint, type SignedReceipt } from "@/lib/v3/online/signature";
import { object, oneOf, text, check } from "@/lib/v3/journey/shape";
import c from "./online.module.css";
import s from "./investigate.module.css";

const published = object({
  algorithm: oneOf("ECDSA-P256-SHA256"), publicKey: text(/^04[a-f0-9]{128}$/), sha256: text(/^[a-f0-9]{64}$/)
});

// Opening a file never contacts the scanner. Even a manual online key
// check uses only the configured scanner and a fixed, query-free URL.
export function ReceiptCheck({ receipt }: { receipt: SignedReceipt }) {
  const [operation] = useState(() => new LatestClientOperation());
  const [result, setResult] = useState<"idle" | "pending" | "error" | "match" | "mismatch">("idle");
  const [pin, setPin] = useState("");
  useEffect(() => () => operation.cancel(), [operation]);
  const expected = digestInput(pin);
  const fingerprint = keyFingerprint(receipt.proof.publicKey);
  // Resolve the current origin after hydration. A same-origin deployment
  // intentionally leaves LIVE_SCAN_API_BASE empty. Resolution never fetches.
  const [origin, setOrigin] = useState("");
  useEffect(() => { setOrigin(window.location.origin); }, []);
  const base = LIVE_SCAN_API_BASE || origin;
  const endpoint = base.startsWith("https://")
    ? new URL(scannerApiUrl(KEY_PATH), base).href : null;
  const verify = () => void operation.run(async signal => {
    if (!endpoint) throw new Error("No HTTPS key endpoint");
    const data = published(await fetchJsonWithPolicy(endpoint, {
      method: "GET", credentials: "omit", referrerPolicy: "no-referrer", redirect: "error", cache: "no-store"
    }, { signal, label: "Scanner public key", maxBytes: 2048, connectTimeoutMs: 6000, operationTimeoutMs: 10000 }));
    check(keyFingerprint(data.publicKey) === data.sha256);
    return data.publicKey === receipt.proof.publicKey;
  }, { onStart: () => setResult("pending"), onSuccess: ok => setResult(ok ? "match" : "mismatch"), onError: () => setResult("error") });

  return <div className={c.evidence}>
    <h4>Signed receipt</h4>
    <p>The signature is valid under the included key. To identify the issuer, compare that key with an independent source.</p>
    <p>Scanner revision · <code>{receipt.claim.deployment}</code><br />
      Public key SHA-256 · <code>{fingerprint}</code></p>
    {endpoint && <>
      <p>Checking online requests only the public key from <bdi>{new URL(endpoint).hostname}</bdi>. The report, domain and digest stay here.</p>
      <button type="button" onClick={verify} disabled={result === "pending"}>Check scanner key</button>
      <div role="status">{result === "match" ? "Signature matches the published scanner key." :
        result === "mismatch" ? "Different key. Check the issuer and possible key rotation." :
        result === "pending" ? "Checking the published key…" :
        result === "error" ? "Key unavailable. The issuer could not be checked." : "Published key unchecked."}</div>
    </>}
    <label className={c.field}>Trusted public key SHA-256 for an offline check
      <input autoComplete="off" value={pin} spellCheck={false} onChange={e => setPin(e.currentTarget.value)} />
    </label>
    <div role="status">{expected === null ? incompleteDigest : expected && (expected === fingerprint ? "Signature matches the supplied key fingerprint." : "Key fingerprint mismatch.")}</div>
    <p className={s.muted}>The signature binds this evidence, scope, start time and revision. It cannot prove detector accuracy or complete coverage.</p>
  </div>;
}

// Only the token request and event are JSON. Object bodies are exact evidence bytes.
// These bounds match investigation/core/runner-handler.ts; the image does not import it.
import { createHash } from "node:crypto";

export const CALL_CAPS = Object.freeze({ "runner-token": 1024, runner: 256 * 1024, "runner-object": 32 * 1024 * 1024 });
const CALL_MS = 30_000;
const ANSWER_CAP = 64 * 1024;
const digest = (value) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const refused = (refusal, head = null) => ({ ok: false, refusal, at: null, head });
const REFUSALS = new Set([
  "unavailable", "malformed-call", "not-this-attempt", "body-too-large", "length-required", "body-length-mismatch",
  "answer-too-large", "no-such-attempt", "token-revoked", "token-already-handed", "token-refused", "not-a-runner-event",
  "row-bound", "attempt-ended", "object-in-flight", "digest-mismatch", "object-bound", "object-collision", "evidence-too-large", "evidence-changed"
]);

// Never put an exception, a response body, or an arbitrary server field in runner progress.
async function readAnswer(response, call, token, expectedDigest) {
  const reader = response.body?.getReader();
  if (!reader) return refused("malformed-answer");
  const chunks = [];
  let size = 0;
  const tooLarge = async () => {
    await reader.cancel().catch(() => {});
    return refused("answer-too-large");
  };
  if (Number(response.headers.get("content-length")) > ANSWER_CAP) return tooLarge();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > ANSWER_CAP) return tooLarge();
    chunks.push(value);
  }
  let answer;
  try {
    answer = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    return refused("answer-not-json");
  }
  if (answer?.ok === false) {
    if (call === "runner" && response.status === 200 && answer.refusal === "conflict" && digest(answer.head) && answer.head !== token) {
      return refused("conflict", answer.head);
    }
    return refused(REFUSALS.has(answer.refusal) ? answer.refusal : "malformed-answer");
  }
  if (response.status !== 200 || answer?.ok !== true) return refused("malformed-answer");
  if (call === "runner-object") {
    return answer.digest === expectedDigest ? { ok: true, digest: expectedDigest } : refused("digest-mismatch");
  }
  if (!digest(answer.head) || !Number.isSafeInteger(answer.seq) || answer.seq < 0 ||
      answer.head === token || answer.head === answer.token) return refused("malformed-answer");
  const result = { ok: true, head: answer.head, seq: answer.seq };
  if (call === "runner") return result;
  return digest(answer.token) ? { ...result, token: answer.token } : refused("malformed-answer");
}

export function handlerClient(origin) {
  if (typeof origin !== "string" || (origin !== "http://case-handler.internal" && !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(origin))) {
    throw new Error("Invalid runner handler origin");
  }
  const post = async (call, caseId, token, data) => {
    if (typeof caseId !== "string" || !/^[a-z0-9-]{1,32}$/.test(caseId) ||
        (call !== "runner-token" && !digest(token))) return refused("malformed-call");
    try {
      const binary = call === "runner-object";
      const body = binary ? data : Buffer.from(JSON.stringify({ call, caseId, ...data }));
      if (!(body instanceof Uint8Array)) return refused("malformed-call");
      if (body.byteLength > CALL_CAPS[call]) return refused("body-too-large");
      const expectedDigest = binary ? createHash("sha256").update(body).digest("hex") : null;
      const headers = binary ? {
        "content-type": "application/octet-stream",
        "x-runner-call": call, "x-runner-case": caseId, "x-runner-token": token, "x-runner-digest": expectedDigest
      } : { "content-type": "application/json" };
      headers["content-length"] = String(body.byteLength);
      const response = await fetch(`${origin}/`, {
        method: "POST", headers, body, redirect: "error", credentials: "omit", signal: AbortSignal.timeout(CALL_MS)
      });
      return await readAnswer(response, call, token, expectedDigest);
    } catch {
      return refused("unreachable");
    }
  };
  return {
    token: (caseId, attemptId) => post("runner-token", caseId, null, { attemptId }),
    write: (caseId, token, viewedHead, event) => post("runner", caseId, token, { token, viewedHead, event }),
    object: (caseId, token, bytes) => post("runner-object", caseId, token, bytes)
  };
}

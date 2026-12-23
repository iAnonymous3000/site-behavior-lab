import { logInvestigationFailure } from "./failure";
import { LocationUnavailable } from "./check-exit";
import { PublicFacingError } from "../../public-errors";
import { extendChain, type Capture } from "./receipt";
import { digest, type Bundle } from "./evidence";
import { type Intent } from "./protocol";
import { makeClaim } from "./signature";
import { type Progress } from "./record";

type Run = (intent: Intent, signal: AbortSignal, update: (p: Progress) => void,
  recordVisit: (step: Progress, capture: Capture) => void) => Promise<Bundle>;

/** Keep the connection alive without a polling credential or backing store.
 * Never send arbitrary exception text or unvalidated partial evidence. */
export function investigationStream(intent: Intent, signal: AbortSignal, run: Run, release: () => void, deployment?: string) {
  const stopped = new AbortController();
  const combined = AbortSignal.any([signal, stopped.signal]);
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (message?: unknown) => {
        if (combined.aborted) return;
        try { controller.enqueue(encoder.encode((message ? JSON.stringify(message) : "") + "\n")); }
        catch { stopped.abort(); }
      };
      const heartbeat = setInterval(send, 12_000);
      const abort = () => {
        clearInterval(heartbeat);
        try { controller.error(new Error("Investigation interrupted.")); } catch { /* Already closed. */ }
      };
      combined.addEventListener("abort", abort, { once: true });
      send({ begin: intent.requestId });
      void (async () => {
        try {
          combined.throwIfAborted();
          let chain = digest(intent);
          const file = await run(intent, combined, p => send({ progress: p }), (step, capture) => {
            chain = extendChain(chain, step, capture);
            send({ capture, chain });
          });
          const { stop, elapsed, related, location } = file.evidence;
          const end = { stop, elapsed, related, sha256: file.sha256, ...(location && { location }) };
          send(deployment ? { end, claim: makeClaim(file, deployment) } : { end });
        } catch (error) {
          logInvestigationFailure("stream", error, combined);
          send({ error: error instanceof LocationUnavailable ? "location" :
            error instanceof PublicFacingError && error.status === 400 ? "target" : "unavailable" });
        } finally {
          clearInterval(heartbeat);
          combined.removeEventListener("abort", abort);
          release();
          try { controller.close(); } catch { /* Reader left. */ }
        }
      })();
    },
    cancel() { stopped.abort(); }
  });
  return new Response(body, {
    headers: {
      "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "private, no-store, no-transform",
      "x-content-type-options": "nosniff", "x-accel-buffering": "no"
    }
  });
}

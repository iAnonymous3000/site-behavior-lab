import { edgeClientIdentity } from "./client-identity";
import { scanCorsHeaders } from "./cors";
import { sha256Hex } from "./sha256";

// Best effort per Worker isolate. Keep health bursts away from a sleeping
// scanner without starting a storage RPC, persisting IPs or debiting scans.
export function createHealthBurstGuard() {
  const clients = new Map<string, number>();
  let until = 0;
  return (request: Request, allowedOrigin?: string, now = Date.now()): Response | null => {
    if (now >= until) {
      clients.clear();
      until = now + 10_000;
    }
    const key = sha256Hex(edgeClientIdentity(request.headers));
    const count = clients.get(key) ?? 0;
    if (count < 30) {
      if (!count && clients.size >= 4096) clients.delete(clients.keys().next().value!);
      clients.set(key, count + 1);
      return null;
    }
    return new Response(request.method === "HEAD" ? null : JSON.stringify({
      ok: false, status: "error", error: "Too many health requests. Try again shortly."
    }), {
      status: 429,
      headers: {
        ...scanCorsHeaders(request.headers.get("origin"), allowedOrigin),
        "content-type": "application/json",
        "cache-control": "no-store",
        "retry-after": String(Math.max(1, Math.ceil((until - now) / 1_000)))
      }
    });
  };
}

/** Preserve both the Node container's readiness and the edge gate's refusal. */
export function scansAvailableAfterEdgeOverlay(
  containerScansAvailable: unknown,
  edgeRefusals: readonly string[]
): boolean {
  return containerScansAvailable === true && edgeRefusals.length === 0;
}

/** Stateless Streamable HTTP, JSON responses only. Handles the 2025
 * initialization handshake and 2026 per-request negotiation. This boundary
 * deliberately takes no env, storage, fetch or scanner argument. */
import { readRequestBodyWithinLimit } from "../../edge-scan-gate";
import { dispatch, MCP_BYTES } from "./mcp-rpc";
import { parseStrictJson } from "../../strict-json";
import { instructions, readPublicTool, tools } from "./catalog";

const serverInfo = { name: "site-behavior-lab", version: "1.0.0", title: "Site Behavior Lab" };
const origins = new Set(["https://sitebehavior.org", "https://scan.sitebehavior.org", "https://chatgpt.com", "https://claude.ai"]);

export async function publicMcp(request: Request): Promise<Response> {
  const input = request.headers;
  const origin = input.get("origin");
  const headers = new Headers({
    "cache-control": "no-store", "x-content-type-options": "nosniff", vary: "Origin",
    "referrer-policy": "no-referrer"
  });
  const empty = (status: number) => new Response(null, { status, headers });
  if (origin !== null && !origins.has(origin)) return empty(403);
  if (origin) headers.set("access-control-allow-origin", origin);
  const url = new URL(request.url);
  if (!["/mcp", "/mcp/"].includes(url.pathname) || url.search) return empty(404);
  if (request.method === "OPTIONS") {
    headers.set("access-control-allow-methods", "POST, OPTIONS");
    headers.set("access-control-allow-headers", "Content-Type, Accept, Mcp-Protocol-Version, Mcp-Method, Mcp-Name");
    return empty(204);
  }
  if (request.method !== "POST") {
    headers.set("allow", "POST, OPTIONS");
    return empty(405);
  }
  if (input.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") return empty(415);
  const accept = input.get("accept");
  if (accept && !accept.split(",").some(x => ["application/json", "*/*"].includes(x.split(";")[0].trim().toLowerCase()))) {
    return empty(406);
  }

  let body: unknown;
  try {
    const raw = await readRequestBodyWithinLimit(request, MCP_BYTES, { timeoutMs: 5000 });
    if (raw === null) return empty(413);
    body = parseStrictJson(raw, MCP_BYTES);
  } catch {
    return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Invalid JSON" } }, { status: 400, headers });
  }
  const result = dispatch({ tools, instructions, serverInfo, call: readPublicTool }, body, input);
  return result.body ? Response.json(result.body, { status: result.status, headers }) : empty(result.status);
}

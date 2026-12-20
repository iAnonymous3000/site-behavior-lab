/** Stateless Streamable HTTP, JSON responses only. Handles the 2025
 * initialization handshake and 2026 per-request negotiation. This boundary
 * deliberately takes no env, storage, fetch or scanner argument. */
import { readRequestBodyWithinLimit } from "../../edge-scan-gate";
import { isRecord } from "../../guards";
import { parseStrictJson } from "../../strict-json";
import { instructions, readPublicTool, tools } from "./catalog";

const MAX_BYTES = 16_384;
const modern = "2026-07-28";
const legacy = ["2025-11-25", "2025-06-18", "2025-03-26"];
const supported = [modern, ...legacy];
const serverInfo = { name: "site-behavior-lab", version: "1.0.0", title: "Site Behavior Lab" };
const origins = new Set(["https://sitebehavior.org", "https://scan.sitebehavior.org", "https://chatgpt.com", "https://claude.ai"]);
const versionKey = "io.modelcontextprotocol/protocolVersion";
const capabilitiesKey = "io.modelcontextprotocol/clientCapabilities";
const serverMeta = { "io.modelcontextprotocol/serverInfo": serverInfo };

function decodeName(header: string | null) {
  if (!header?.startsWith("=?base64?") || !header.endsWith("?=")) return header;
  try {
    const encoded = header.slice(9, -2);
    const binary = atob(encoded);
    if (btoa(binary) !== encoded) return null;
    return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(binary, c => c.charCodeAt(0)));
  } catch { return null; }
}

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

  let id: number | string | undefined;
  const error = (code: number, message: string, status = 400, data?: unknown) =>
    Response.json({ jsonrpc: "2.0", id, error: { code, message, data } }, { status, headers });
  let body: unknown;
  try {
    const raw = await readRequestBodyWithinLimit(request, MAX_BYTES, { timeoutMs: 5000 });
    if (raw === null) return empty(413);
    body = parseStrictJson(raw, MAX_BYTES);
  } catch {
    return error(-32700, "Invalid JSON");
  }
  if (!isRecord(body) || body.jsonrpc !== "2.0" || typeof body.method !== "string" ||
      "result" in body || "error" in body ||
      (body.params !== undefined && !isRecord(body.params))) return error(-32600, "Invalid request");
  const { method, params = {} } = body;
  if (typeof body.id === "string" && body.id.length <= 256) id = body.id;
  else if (typeof body.id === "number" && Number.isSafeInteger(body.id)) id = body.id;
  else if (body.id !== undefined || !method.startsWith("notifications/")) return error(-32600, "Invalid request ID");

  const invalid = () => error(-32602, "Invalid params");
  const mismatch = () => error(-32020, "Header mismatch");
  const version = input.get("mcp-protocol-version");
  const meta = params._meta;
  if (meta !== undefined && !isRecord(meta)) return invalid();
  const declared = meta?.[versionKey];
  const isModern = declared !== undefined || version === modern || method === "server/discover";
  if (version !== null && !supported.includes(version)) {
    const requested = /^\d{4}-\d{2}-\d{2}$/.test(version) ? version : undefined;
    return error(-32022, "Unsupported protocol version", 400, { supported, requested });
  }
  if (isModern) {
    if (typeof declared !== "string" || !isRecord(meta?.[capabilitiesKey])) return invalid();
    if (version !== declared || version !== modern) return mismatch();
  }
  if ((isModern || input.has("mcp-method")) && input.get("mcp-method") !== method) return mismatch();
  const name = method === "resources/read" ? params.uri :
    ["tools/call", "prompts/get"].includes(method) ? params.name : undefined;
  if ((isModern && name !== undefined) || input.has("mcp-name")) {
    if (typeof name !== "string" || decodeName(input.get("mcp-name")) !== name) return mismatch();
  }
  if (id === undefined) return empty(202);
  const ok = (value: Record<string, unknown>) =>
    Response.json({ jsonrpc: "2.0", id, result: isModern ?
      { resultType: "complete", _meta: serverMeta, ...value } : value }, { headers });
  if (!isModern && method === "initialize") {
    if (typeof params.protocolVersion !== "string" || !isRecord(params.capabilities) ||
        !isRecord(params.clientInfo) || typeof params.clientInfo.name !== "string" ||
        typeof params.clientInfo.version !== "string") return invalid();
    return ok({ protocolVersion: legacy.includes(params.protocolVersion) ? params.protocolVersion : legacy[0],
      serverInfo, capabilities: { tools: { listChanged: false } }, instructions });
  }
  if (method === "server/discover") return ok({ supportedVersions: supported, capabilities: { tools: {} }, instructions });
  if (method === "ping") return ok({});
  if (method === "tools/list") return params.cursor === undefined ? ok({ tools }) : invalid();
  if (method !== "tools/call") return error(-32601, "Method not found", isModern ? 404 : 200);
  if (typeof name !== "string" || !tools.some(t => t.name === name)) return error(-32602, "Unknown tool", 200);
  if (!isRecord(params.arguments)) return invalid();
  const result = readPublicTool(name, params.arguments);
  if (result.error !== undefined) return ok({ isError: true, content: [{ type: "text", text: result.error }] });
  return ok({ content: [{ type: "text", text: JSON.stringify(result.data) }],
    structuredContent: result.data, isError: false });
}

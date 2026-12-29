/** Only the transport supplies request headers. The evidence boundary
 * is a closed set of tools, injected separately by each host. */
import { isRecord } from "../../guards";

export const MCP_BYTES = 16_384;
export type ToolReply = { data: Record<string, unknown>; error?: never } | { error: string; data?: never };
export type ReadService = {
  serverInfo: { name: string; version: string; title: string };
  tools: readonly { name: string }[];
  instructions: string;
  call: (name: string, args: Record<string, unknown>) => ToolReply;
};

const modern = "2026-07-28";
const legacy = ["2025-11-25", "2025-06-18", "2025-03-26"];
const supported = [modern, ...legacy];
const versionKey = "io.modelcontextprotocol/protocolVersion";
const capabilitiesKey = "io.modelcontextprotocol/clientCapabilities";
function decodeName(header: string | null) {
  if (!header?.startsWith("=?base64?") || !header.endsWith("?=")) return header;
  try {
    const encoded = header.slice(9, -2);
    const binary = atob(encoded);
    if (btoa(binary) !== encoded) return null;
    return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(binary, c => c.charCodeAt(0)));
  } catch { return null; }
}

export function dispatch(service: ReadService, body: unknown, input?: Headers): { status: number; body?: object } {
  const { tools, instructions, serverInfo } = service;
  let id: number | string | undefined;
  const error = (code: number, message: string, status = 400, data?: unknown) =>
    ({ status, body: { jsonrpc: "2.0", id: id ?? null, error: { code, message, data } } });
  if (!isRecord(body) || body.jsonrpc !== "2.0" || typeof body.method !== "string" ||
      "result" in body || "error" in body ||
      (body.params !== undefined && !isRecord(body.params))) return error(-32600, "Invalid request");
  const { method, params = {} } = body;
  if (typeof body.id === "string" && body.id.length <= 256) id = body.id;
  else if (typeof body.id === "number" && Number.isSafeInteger(body.id)) id = body.id;
  else if (body.id !== undefined || !method.startsWith("notifications/")) return error(-32600, "Invalid request ID");

  const invalid = () => error(-32602, "Invalid params");
  const mismatch = () => error(-32020, "Header mismatch");
  const version = input?.get("mcp-protocol-version") ?? null;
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
    if (!input && declared !== modern) return error(-32022, "Unsupported protocol version", 400, { supported });
    if (input && (version !== declared || version !== modern)) return mismatch();
  }
  if (input && (isModern || input.has("mcp-method")) && input.get("mcp-method") !== method) return mismatch();
  const name = method === "resources/read" ? params.uri :
    ["tools/call", "prompts/get"].includes(method) ? params.name : undefined;
  if (input && ((isModern && name !== undefined) || input.has("mcp-name"))) {
    if (typeof name !== "string" || decodeName(input.get("mcp-name")) !== name) return mismatch();
  }
  if (id === undefined) return { status: 202 };
  const ok = (value: Record<string, unknown>) =>
    ({ status: 200, body: { jsonrpc: "2.0", id, result: isModern ?
      { resultType: "complete", _meta: { "io.modelcontextprotocol/serverInfo": serverInfo }, ...value } : value } });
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
  // A no-input tool can be called with just its name. Explicit null,
  // arrays and scalars are invalid, and each tool checks its own fields.
  const args = params.arguments === undefined ? {} : params.arguments;
  if (!isRecord(args)) return invalid();
  try {
    const result = service.call(name, args);
    if (result.error !== undefined) return ok({ isError: true, content: [{ type: "text", text: result.error }] });
    return ok({ content: [{ type: "text", text: JSON.stringify(result.data) }],
      structuredContent: result.data, isError: false });
  } catch {
    // A reader or serializer can include the input in its exception message.
    // Keep the request ID for the caller without logging or returning that detail.
    return error(-32603, "Internal error", 500);
  }
}

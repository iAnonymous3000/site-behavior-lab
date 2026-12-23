// Fixed, anonymous edge requests. No site, DNS target, visit, bypass,
// investigation proof, Turnstile token or durable scan quota is needed.
import productionKey from "../lib/v3/production-investigation-key.json" with { type: "json" };
import { createHash, createPublicKey } from "node:crypto";
import { readResponseJsonWithinLimit, withHttpOperationDeadline } from "./http-response.mjs";

const base = "https://scan.sitebehavior.org";

export async function monitorInvestigation(fetcher = fetch) {
  async function check(label, path, init, expected, validate) {
    try {
      await withHttpOperationDeadline({ label, timeoutMs: 8_000 }, async signal => {
        const response = await fetcher(base + path, {
          ...init, signal, redirect: "manual", credentials: "omit", cache: "no-store"
        });
        try {
          if (response.status !== expected) throw Error();
          if (validate) {
            const data = init.method === "HEAD" ? response.headers :
              await readResponseJsonWithinLimit(response, { label, maxBytes: 65_536, signal });
            if (!validate(data)) throw Error();
          }
        } finally {
          if (!response.bodyUsed) response.body?.cancel().catch(() => {});
        }
      });
    } catch {
      // Never print the response, sender address, regional hint or public key.
      throw Error(label + " did not satisfy the public contract");
    }
  }

  await check("investigation content gate", "/api/v3/investigate", {
    method: "POST", headers: { "content-type": "text/plain" }, body: ""
  }, 415);
  await check("egress endpoint", "/api/v3/investigate/egress", {
    method: "HEAD", headers: { "x-sbl-scanner-check": "1" }
  }, 204, headers => /\bno-store\b/i.test(headers.get("cache-control") ?? "") &&
    /^[A-Z]{2}$/.test(headers.get("x-sbl-scanner-country") ?? ""));
  await check("investigation public key", "/.well-known/sitebehavior-investigation-key.json", {
    method: "GET"
  }, 200, key => {
    if (key?.algorithm !== "ECDSA-P256-SHA256" || key.algorithm !== productionKey.algorithm ||
        !/^04[0-9a-f]{128}$/.test(key.publicKey) || key.publicKey !== productionKey.publicKey ||
        key.sha256 !== productionKey.sha256) return false;
    const raw = Buffer.from(key.publicKey, "hex");
    createPublicKey({ format: "jwk", key: { kty: "EC", crv: "P-256",
      x: raw.subarray(1, 33).toString("base64url"), y: raw.subarray(33).toString("base64url") } });
    return createHash("sha256").update(raw).digest("hex") === key.sha256;
  });
  await check("read-only MCP tools", "/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", "mcp-protocol-version": "2025-11-25" },
    body: JSON.stringify({ jsonrpc: "2.0", method: "tools/list", params: {}, id: 1 })
  }, 200, record => {
    const tools = record?.result?.tools;
    return record?.jsonrpc === "2.0" && record.id === 1 && !record.error && Array.isArray(tools) &&
      ["search", "fetch", "lookup", "compare"].every(name => tools.some(t => t.name === name)) &&
      tools.every(t => t.annotations?.readOnlyHint === true && t.annotations.destructiveHint === false &&
        t.annotations.openWorldHint === false);
  });
}

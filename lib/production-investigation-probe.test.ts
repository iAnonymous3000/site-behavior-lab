import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import path from "node:path";
import { test } from "node:test";
import { publicMcp } from "./v3/cases/mcp";
import { exitResponse, EXIT_PATH } from "./v3/online/location";
import key from "./v3/production-investigation-key.json";
import { KEY_PATH } from "./v3/online/signature";
import { INVESTIGATION_PATH } from "./v3/online/protocol";
import { assertJsonContentType, EdgeScanGateError } from "./edge-scan-gate";

const { monitorInvestigation } = require(path.resolve("scripts/monitor-investigation.mjs"));

test("production investigation probes exercise the public surface without a target or a quota charge", async () => {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const raw = Buffer.from(await crypto.subtle.exportKey("raw", pair.publicKey));
  const replacement = { algorithm: "ECDSA-P256-SHA256", publicKey: raw.toString("hex"),
    sha256: createHash("sha256").update(raw).digest("hex") };
  const paths = new Set<string>();
  async function fixture(url: string, init: RequestInit) {
    const request = new Request(url, init);
    assert.equal(request.redirect, "manual");
    assert.equal(request.credentials, "omit");
    const { pathname, origin, search } = new URL(url);
    assert.equal(origin, "https://scan.sitebehavior.org");
    assert.equal(search, "");
    paths.add(pathname);
    if (pathname === INVESTIGATION_PATH) {
      assert.equal(request.method, "POST");
      assert.equal(await request.text(), "");
      try {
        assertJsonContentType(request.headers);
      } catch (error) {
        if (error instanceof EdgeScanGateError) return new Response(null, { status: error.status });
      }
      assert.fail("Unexpected admission");
    }
    if (pathname === EXIT_PATH) return exitResponse(request, { country: "US", regionCode: "CA" });
    if (pathname === KEY_PATH) return Response.json(key);
    if (pathname === "/mcp") return publicMcp(request);
    assert.fail("Unexpected endpoint");
  }
  await monitorInvestigation(fixture);
  assert.equal(paths.size, 4);
  await assert.rejects(monitorInvestigation(async (url: string, init: RequestInit) =>
    new URL(url).pathname === KEY_PATH ? Response.json(replacement) : fixture(url, init)
  ), /public contract/);
  for (const failed of paths) {
    await assert.rejects(monitorInvestigation(async (url: string, init: RequestInit) =>
      new URL(url).pathname === failed ? Response.json({ ...key, sha256: "0".repeat(64) }) : fixture(url, init)
    ), /public contract/);
  }
});

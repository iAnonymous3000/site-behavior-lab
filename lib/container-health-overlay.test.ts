import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { createHealthBurstGuard, scansAvailableAfterEdgeOverlay } from "./container-health-overlay";

test("health bursts use a bounded local window without charging the admission store", () => {
  const guard = createHealthBurstGuard();
  const probe = (ip: string, now = 100, method = "GET") => guard(new Request("https://scanner.test/api/health", {
    method, headers: { "cf-connecting-ip": ip, "x-forwarded-for": "192.0.2.42", origin: "https://reader.test" }
  }), "https://reader.test", now);
  for (let i = 0; i < 30; i++) assert.equal(probe("2001:db8::1"), null);
  const refused = probe("2001:db8::2", 200, "HEAD");
  assert.equal(refused?.status, 429);
  assert.equal(refused?.body, null);
  assert.equal(refused?.headers.get("retry-after"), "10");
  assert.equal(refused?.headers.get("access-control-allow-origin"), "https://reader.test");
  assert.equal(probe("2001:db8:1::1"), null);
  assert.equal(probe("2001:db8::2", 10_100), null);
});

test("the edge health overlay cannot turn a container refusal back into readiness", () => {
  assert.equal(scansAvailableAfterEdgeOverlay(false, []), false);
  assert.equal(scansAvailableAfterEdgeOverlay(false, ["edge refused"]), false);
  assert.equal(scansAvailableAfterEdgeOverlay(true, ["edge refused"]), false);
  assert.equal(scansAvailableAfterEdgeOverlay(true, []), true);
  assert.equal(scansAvailableAfterEdgeOverlay(undefined, []), false);
  assert.equal(scansAvailableAfterEdgeOverlay(null, []), false);
  assert.equal(scansAvailableAfterEdgeOverlay("true", []), false);
});

test("the Containers Worker forwards the public-r2 rollout gate into Node", async () => {
  const source = await readFile(path.join(process.cwd(), "cloudflare/container-worker.ts"), "utf8");
  assert.match(source, /SITE_BEHAVIOR_LAB_PUBLIC_R2_REPORTS\?: string;/);
  assert.match(
    source,
    /SITE_BEHAVIOR_LAB_PUBLIC_R2_REPORTS: this\.env\.SITE_BEHAVIOR_LAB_PUBLIC_R2_REPORTS \?\? ""/
  );
});

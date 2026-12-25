import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import type { ReactElement } from "react";
import { readStatusManifestV3 } from "./status-snapshot";
import { loadTsxModule, renderTsxElement } from "./v3-test-render";
import type { ServableReportV3 } from "./v3/runtime/store-context";
import { readVerifiedSeedReportJsonV3 } from "./v3/storage/blob-store";

test("only the current published report gets links to its library Markdown and original JSON", async (t) => {
  const dir = path.join(process.cwd(), "public", "v3");
  const { reports } = readStatusManifestV3(await readFile(path.join(dir, "manifest.json")));
  const [entry] = reports;
  const raw = await readVerifiedSeedReportJsonV3(dir, entry);
  assert.ok(raw);
  const published: ServableReportV3 = { report: JSON.parse(raw), visibility: "corpus", expiresAt: null };
  const id = entry.reportId;
  const env = {
    NEXT_PUBLIC_SITE_BEHAVIOR_LAB_LIBRARY_ORIGIN: "https://library.example.org",
    NEXT_PUBLIC_SITE_BEHAVIOR_LAB_PAGES_BASE_PATH: "/project/"
  };
  for (const [key, value] of Object.entries(env)) {
    const old = process.env[key];
    t.after(() => {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    });
    process.env[key] = value;
  }

  let served = published;
  const page = loadTsxModule<{
    default(ctx: { params: Promise<{ id: string }> }): Promise<ReactElement>;
  }>("app/v3/reports/[id]/page.tsx", {
    "@/lib/v3/runtime/store-context": {
      getV3RuntimeContext: async () => ({}),
      loadServableReportV3: async () => served
    }
  });
  async function render(item: ServableReportV3) {
    served = item;
    const html = renderTsxElement(await page.default({ params: Promise.resolve({ id: item.report.reportId }) }));
    assert.ok(html.includes(`/api/v3/reports/${item.report.reportId}"`));
    assert.ok(html.includes(`/api/v3/reports/${item.report.reportId}/pdf"`));
    return html;
  }
  const html = await render(published);
  const base = "https://library.example.org/project/v3";
  assert.ok(html.includes(`href="${base}/summaries/${id}/report.md"`));
  assert.ok(html.includes(`href="${base}/${entry.file}"`));
  assert.ok(html.includes("Markdown summary") && html.includes("Source JSON"));

  assert.equal(await render({ ...published, verifiedDigest: entry.reportDigest }), html);
  const different = await render({ ...published, verifiedDigest: "0".repeat(64) });
  assert.ok(!different.includes("/v3/summaries/"));
  const changed = structuredClone(published);
  changed.report.leadArm.durationMs++;
  const other = structuredClone(published);
  other.report.reportId = "20000101-00000000000000000000000000000000";
  for (const item of [
    changed, other,
    { ...published, visibility: "unlisted" as const },
    { ...published, visibility: "public" as const },
    { ...published, expiresAt: new Date(Date.now() + 86_400_000).toISOString() }
  ]) {
    const privateView = await render(item);
    assert.ok(!privateView.includes("/v3/summaries/") && !privateView.includes("/report.md"));
    assert.ok(!privateView.includes(`/v3/reports/${item.report.reportId}.json`));
  }
});

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

const root = process.cwd();

test("runtime report HTML, RSC, metadata, and social images opt out of persistent route caching", async () => {
  const freshness = await readFile(path.join(root, "lib/report-route-freshness.ts"), "utf8");
  const page = await readFile(path.join(root, "app/reports/[id]/page.tsx"), "utf8");
  const openGraph = await readFile(path.join(root, "app/reports/[id]/opengraph-image.tsx"), "utf8");
  const pagesBuild = await readFile(path.join(root, "scripts/build-github-pages.mjs"), "utf8");

  assert.match(freshness, /NEXT_PUBLIC_SITE_BEHAVIOR_LAB_STATIC_EXPORT !== "1"[\s\S]*await connection\(\)/);
  assert.match(page, /export const dynamic = "force-dynamic"/);
  assert.doesNotMatch(page, /export async function generateStaticParams/);
  assert.equal((page.match(/await requireFreshRuntimeReportRequest\(\)/g) ?? []).length, 2);
  assert.equal((page.match(/readStoredReportForRequest\(id\)/g) ?? []).length, 2);
  assert.match(page, /cache\(\(id: string\) => readStoredReportForId\(id\)\)/);
  for (const source of [openGraph]) {
    assert.match(source, /await requireFreshRuntimeReportRequest\(\)/);
    assert.match(source, /export const dynamic = "force-dynamic"/);
    assert.doesNotMatch(source, /export async function generateStaticParams/);
  }
  assert.match(pagesBuild, /runtimeReportRouteFiles[\s\S]*page\.tsx[\s\S]*opengraph-image\.tsx/);
  assert.match(pagesBuild, /source\.replace\(runtimeReportRouteMode,\s*staticReportRouteImplementation\.replace/);
  assert.match(pagesBuild, /const reportIds = await listStaticReportIds\(workDir\)/);
  assert.match(pagesBuild, /await prepareStaticReportRouteMode\(workDir, reportIds\)/);
});

test("metadata distinguishes a read fault from a missing report and the page still fails closed", async () => {
  const { loadTsxModule } = await import("./v3-test-render");
  const params = { params: Promise.resolve({ id: "20260101-" + "a".repeat(32) }) };
  type Page = {
    generateMetadata(p: typeof params): Promise<{ title: string | { absolute: string }; alternates: { canonical: string | null }; robots: { index: boolean } }>;
    default(p: typeof params): Promise<unknown>;
  };
  for (const path of ["app/reports/[id]/page.tsx", "app/v3/reports/[id]/page.tsx"]) {
    for (const scenario of ["missing", "unreadable", "fault"]) {
      if (path.includes("v3") && scenario === "unreadable") continue;
      const read = async () => {
        if (scenario === "fault") throw Error("temporary outage");
        if (path.includes("v3")) return null;
        return scenario === "missing" ? { outcome: "not-found" } : { outcome: "unreadable", error: "malformed" };
      };
      const page = loadTsxModule<Page>(path, {
        "@/public/corrections.json": JSON.parse(await readFile("public/corrections.json", "utf8")),
        "@/lib/report-route-freshness": { requireFreshRuntimeReportRequest: async () => {} },
        "@/lib/report-source": { readStoredReportForId: read },
        "@/lib/v3/runtime/store-context": { getV3RuntimeContext: async () => ({}), loadServableReportV3: read }
      });
      const metadata = await page.generateMetadata(params);
      assert.match(typeof metadata.title === "string" ? metadata.title : metadata.title.absolute,
        scenario === "missing" ? /Report not found/ : /Report unavailable/);
      assert.equal(metadata.alternates.canonical, null);
      assert.equal(metadata.robots.index, false);
      await assert.rejects(page.default(params), scenario === "missing" ? /NEXT_NOT_FOUND/ : /temporary outage|could not read|unreadable/i);
    }
  }
});

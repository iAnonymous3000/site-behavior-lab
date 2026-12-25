import assert from "node:assert/strict";
import { test } from "node:test";
import { makeSyntheticReportV3 } from "./v3-test-fixtures";
import { loadTsxModule } from "./v3-test-render";
import { agentMethodologyV3 } from "./v3/agent-methodology";
import { families, gaps } from "./v3/measurement-coverage";

test("the static methodology links to the index and human guide under the configured base path", async t => {
  for (const [key, value] of Object.entries({
    NEXT_PUBLIC_SITE_BEHAVIOR_LAB_SITE_URL: "https://library.example.org",
    NEXT_PUBLIC_SITE_BEHAVIOR_LAB_PAGES_BASE_PATH: "/project/"
  })) {
    const old = process.env[key];
    t.after(() => {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    });
    process.env[key] = value;
  }
  const route = loadTsxModule<{ dynamic: string; GET(): Response }>("app/agents/methodology.json/route.ts");
  assert.equal(route.dynamic, "force-static");
  const response = route.GET();
  assert.match(response.headers.get("content-type")!, /^application\/json/);
  const data = await response.json();
  assert.deepEqual(data, agentMethodologyV3());
  assert.equal(data.schemaVersion, 1);
  assert.equal(data.scope, "published-v3-baselines");
  assert.equal(data.indexUrl, "https://library.example.org/project/v3/summaries/index.json");
  assert.equal(data.validationUrl, "https://library.example.org/project/agents/validation.json");
  assert.equal(data.humanMethodologyUrl, "https://library.example.org/project/methodology/");
});

test("each published prerequisite agrees with the validation filter for that family", () => {
  const { probes, eligibility } = agentMethodologyV3();
  const report = makeSyntheticReportV3();
  const arm = report.leadArm;
  arm.probes.adblockLists = { status: "complete" };
  arm.policy = {
    url: "https://shop.example/privacy", textLength: 500, language: "en", fromIframe: false,
    claims: [], mentionedEntities: [], unmentionedEntities: []
  };
  assert.deepEqual(Object.keys(probes), families);
  for (const family of families) {
    assert.deepEqual(gaps(report, family), []);
    for (const [name, probe] of Object.entries(arm.probes)) {
      probe.omittedCount = 1;
      const expected = probes[family].requires.some(required => required === name) ? [name] : [];
      assert.deepEqual(gaps(report, family), expected, family + " / " + name);
      delete probe.omittedCount;
    }
    for (const pointer of probes[family].evidence) assert.ok(Object.hasOwn(arm, pointer.slice("/leadArm/".length)));
  }
  arm.phases = [];
  arm.network = [];
  arm.gpcPageReadbackReason = "document-changed";
  arm.probes.cookies.reason = "cache-disable-failed";
  for (const family of families) {
    const allowed = { ...eligibility.commonGaps, ...probes[family].extraGaps };
    for (const gap of gaps(report, family)) assert.ok(Object.hasOwn(allowed, gap), family + " / " + gap);
  }
});

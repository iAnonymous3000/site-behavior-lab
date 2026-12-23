import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  buildPageGraphExportManifest,
  buildCorpusFacts,
  corpusFactsToCsvTables,
  CROSS_SITE_STORAGE_SQL,
  DUCKDB_BOOTSTRAP_SQL,
  redactCorpusFactsForExport,
  redactRuleImpactReportForExport,
  RULE_IMPACT_SQL,
  simulateRuleImpact
} from "./pagegraph-corpus";
import { REDACTION_ALLOWLISTS_VERSION, REDACTION_VERSION } from "./redaction-v2";
import { sha256Hex } from "./sha256";

// Tests execute from the compiled .unit-test-dist tree; fixtures stay in lib/.
const FIXTURE = readFileSync(
  path.join(process.cwd(), "lib", "__fixtures__", "pagegraph", "schema-provenance.graphml"),
  "utf8"
);

// Deterministic eTLD+1 stub: last two labels (tags.example.net -> example.net).
const registrableDomain = (host: string) => host.split(".").slice(-2).join(".");

function fixtureFacts(pageUrl = "https://news.example/") {
  return buildCorpusFacts(FIXTURE, { pageId: "page-1", pageUrl, registrableDomain });
}

test("extracts the fact tables from the provenance fixture", () => {
  const facts = fixtureFacts();

  assert.equal(facts.page.etld1, "news.example");
  assert.equal(facts.nodes.length, 8);
  assert.equal(facts.edges.length, 9);

  assert.deepEqual(
    facts.requests.map((request) => [request.nodeId, request.resourceType, request.status, request.thirdParty]),
    [
      ["resource-child-script", "script", 200, true],
      ["resource-tracker", "xhr", 204, true]
    ]
  );

  // The derived script_of relation pairs the delivered script with its resource.
  assert.deepEqual(
    facts.provenanceEdges.filter((edge) => edge.relation === "script_of"),
    [{ pageId: "page-1", childNodeId: "script-child", parentNodeId: "resource-child-script", relation: "script_of" }]
  );
  assert.equal(facts.provenanceEdges.filter((edge) => edge.relation === "initiated_by").length, 2);

  // Value-blind storage op with script attribution.
  assert.deepEqual(facts.storageOps, [
    {
      pageId: "page-1",
      opId: "edge-storage-set",
      scriptNodeId: "script-child",
      scriptUrl: "https://tags.example.net/tag.js?cache=123",
      scriptEtld1: "example.net",
      storageType: "localStorage",
      key: "seen-banner",
      valueBytes: 4,
      thirdParty: true
    }
  ]);
  assert.deepEqual(
    facts.jsCalls.map((call) => [call.scriptNodeId, call.api]),
    [["script-child", "HTMLCanvasElement.toDataURL"]]
  );
});

test("blocking the tag CDN removes the downstream beacon, storage write, and canvas call", () => {
  const report = simulateRuleImpact([fixtureFacts()], (request) => request.etld1 === "example.net");
  const page = report.pages[0];

  assert.deepEqual(
    page.directlyBlocked.map((request) => request.url),
    ["https://tags.example.net/tag.js?cache=123"]
  );
  assert.deepEqual(
    page.downstreamRequests.map((request) => request.url),
    ["https://google-analytics.com/collect?cid=abc&email=a%40b.test"]
  );
  assert.equal(page.removedNodeCount, 3);
  assert.equal(page.removedStorageOps, 1);
  assert.equal(page.removedJsCalls, 1);
  assert.equal(page.breakageRisk, false);
  assert.equal(report.summary.pagesAffected, 1);
  assert.deepEqual(report.summary.topRemovedEtld1s, [
    { etld1: "example.net", pages: 1 },
    { etld1: "google-analytics.com", pages: 1 }
  ]);
});

test("blocking the leaf tracker beacon removes nothing downstream", () => {
  const report = simulateRuleImpact([fixtureFacts()], (request) => request.etld1 === "google-analytics.com");
  const page = report.pages[0];

  assert.equal(page.directlyBlocked.length, 1);
  assert.equal(page.downstreamRequests.length, 0);
  assert.equal(page.removedStorageOps, 0);
  assert.equal(page.removedJsCalls, 0);
  assert.equal(page.removedNodeCount, 1);
});

test("removing first-party nodes raises the breakage-risk flag", () => {
  // Same graph, but the page itself lives on the tag CDN's registrable domain.
  const report = simulateRuleImpact([fixtureFacts("https://tags.example.net/article")], (request) => request.etld1 === "example.net");
  const page = report.pages[0];

  assert.equal(page.breakageRisk, true);
  assert.deepEqual(page.firstPartyRemovedUrls, ["https://tags.example.net/tag.js?cache=123"]);
  assert.equal(report.summary.breakageRiskPages, 1);
});

test("CSV tables and SQL stay value-blind and DuckDB-loadable", () => {
  const tables = corpusFactsToCsvTables([fixtureFacts()]);

  assert.deepEqual(
    Object.keys(tables).sort(),
    ["edge.csv", "js_call.csv", "node.csv", "page.csv", "provenance_edge.csv", "request.csv", "storage_op.csv"]
  );
  const [storageHeader, storageRow] = tables["storage_op.csv"].split("\r\n");
  assert.equal(
    storageHeader,
    "page_id,op_id,script_node_id,script_url,script_etld1,storage_type,key,value_bytes,third_party"
  );
  // The stored value ("true") appears only as a byte count, never verbatim as a value column.
  assert.match(storageRow, /\[redacted\],4,true$/);
  assert.match(tables["page.csv"], /^page_id,url,etld1\r\npage-000001,/);
  const exported = Object.values(tables).join("\n");
  assert.equal(exported.includes("cache=123"), false);
  assert.equal(exported.includes("cid=abc"), false);
  assert.equal(exported.includes("a%40b.test"), false);

  for (const table of Object.keys(tables)) {
    assert.match(DUCKDB_BOOTSTRAP_SQL, new RegExp(`COPY \\w+ FROM '${table}'`));
  }
  assert.match(DUCKDB_BOOTSTRAP_SQL, /CREATE OR REPLACE VIEW closure_edge/);
  assert.match(RULE_IMPACT_SQL, /WITH RECURSIVE removed/);
  assert.match(CROSS_SITE_STORAGE_SQL, /GROUP BY 1, 2, 3/);
});

test("rule matching sees raw PageGraph URLs before the impact JSON is sanitized", () => {
  const facts = fixtureFacts("https://tags.example.net/private/anna?patient=secret");
  let matchedRaw = false;
  const raw = simulateRuleImpact([facts], (request) => {
    if (request.url.includes("cid=abc&email=a%40b.test")) matchedRaw = true;
    return request.url.includes("cid=abc");
  });
  assert.equal(matchedRaw, true);

  const projected = redactRuleImpactReportForExport(raw, [facts]);
  const json = JSON.stringify(projected);
  assert.equal(JSON.stringify(raw).includes("cid=abc"), true);
  assert.equal(json.includes("cid=abc"), false);
  assert.equal(json.includes("a%40b.test"), false);
  assert.equal(json.includes("patient=secret"), false);
  assert.equal(projected.pages[0].pageId, "page-000001");
  assert.equal(projected.pages[0].url, "https://{label}.example.net/{seg}/{seg}");
  assert.equal(projected.pages[0].directlyBlocked[0].url, "https://google-analytics.com/{seg}?cid=&%5Bredacted%5D=");
});

test("the export ranks each public registrable domain by distinct pages after tenants merge", () => {
  // Two token-shaped tenants of one private suffix both publish as
  // {label}.akamaihd.net. Mapping the raw ranking key by key would list that
  // public name twice with split counts; a page that removed both counts once.
  const tenantA = "192-0-2-41_s-198-51-100-43_ts-1767225600-clienttons-s.akamaihd.net";
  const tenantB = "qwert2yuiop3asdfg4hj-zxc5v6-79b48c136-clientnsv4-s.akamaihd.net";
  const onTenants = (pageId: string, renamed: Record<string, string>) => {
    const facts = fixtureFacts();
    facts.page.pageId = pageId;
    for (const node of facts.nodes) {
      if (node.etld1 !== null && renamed[node.etld1]) node.etld1 = renamed[node.etld1];
    }
    return facts;
  };
  const corpus = [
    onTenants("page-1", { "example.net": tenantA, "google-analytics.com": tenantB }),
    onTenants("page-2", { "example.net": tenantA })
  ];
  const raw = simulateRuleImpact(corpus, (request) => request.url.includes("/tag.js"));
  assert.deepEqual(raw.summary.topRemovedEtld1s, [
    { etld1: tenantA, pages: 2 },
    { etld1: "google-analytics.com", pages: 1 },
    { etld1: tenantB, pages: 1 }
  ]);

  const exported = redactRuleImpactReportForExport(raw, corpus);
  assert.deepEqual(exported.summary.topRemovedEtld1s, [
    { etld1: "{label}.akamaihd.net", pages: 2 },
    { etld1: "google-analytics.com", pages: 1 }
  ]);
  const json = JSON.stringify(exported);
  assert.equal(json.includes("clienttons"), false);
  assert.equal(json.includes("clientnsv4"), false);
});

test("the export manifest pins redaction versions and exact file bytes", () => {
  const files = { "page.csv": "a,b\r\n1,2\r\n", "impact-report.json": "{}\n" };
  const manifest = buildPageGraphExportManifest({
    files,
    generatedAt: "2026-07-12T12:00:00.000Z",
    pages: 1
  });

  assert.equal(manifest.redactionVersion, REDACTION_VERSION);
  assert.equal(manifest.redactionAllowlistsVersion, REDACTION_ALLOWLISTS_VERSION);
  assert.deepEqual(manifest.files.map((entry) => entry.name), ["impact-report.json", "page.csv"]);
  assert.equal(manifest.files.find((entry) => entry.name === "page.csv")?.sha256, sha256Hex(files["page.csv"]));
});

test("every producer id is deterministically aliased, including marker-shaped input", () => {
  const facts = fixtureFacts();
  facts.nodes.push({
    ...facts.nodes[0],
    nodeId: "{invalid-id}",
    url: null,
    domain: null,
    etld1: null,
    thirdParty: null
  });

  const first = redactCorpusFactsForExport([facts]);
  const second = redactCorpusFactsForExport([structuredClone(facts)]);
  assert.deepEqual(first, second);
  const aliased = first[0].nodes.at(-1)?.nodeId;
  assert.match(aliased ?? "", /^id-[0-9]{6}$/);
  assert.notEqual(aliased, "{invalid-id}");
});

test("script_of links a real capture's URL-less script node to the resource that delivered it", () => {
  // Real PageGraph script nodes carry an empty url (the URL lives on the
  // resource node), so URL identity alone would derive no script_of edge and
  // the closure would stop at the blocked resource.
  const realCapture = readFileSync(
    path.join(process.cwd(), "lib", "__fixtures__", "pagegraph", "real-wikipedia-2026-07-19.graphml"),
    "utf8"
  );
  const facts = buildCorpusFacts(realCapture, { pageId: "page-real", registrableDomain });

  assert.equal(
    facts.nodes.filter((node) => node.nodeType === "script").every((node) => !node.url),
    true
  );
  assert.deepEqual(
    facts.provenanceEdges.filter((edge) => edge.relation === "script_of").map((edge) => [edge.childNodeId, edge.parentNodeId]),
    [
      ["n12981", "n10657"],
      ["n13086", "n13083"]
    ]
  );

  // Blocking the delivered script's resource removes the script node itself
  // plus every storage write and JS call that script performed.
  const report = simulateRuleImpact([facts], (request) => request.url.includes("index-34f340e24a.js"));
  const page = report.pages[0];
  assert.equal(page.directlyBlocked.length, 1);
  assert.equal(page.removedNodeCount, 2);
  assert.equal(page.removedStorageOps, 3);
  assert.equal(page.removedJsCalls, 12);
  const writes = facts.storageOps.filter(row => row.scriptNodeId === "n12981");
  assert.equal(writes.length, 3);
  assert.ok(writes.every(row => row.scriptUrl?.endsWith("index-34f340e24a.js") && row.thirdParty === false));
  for (const resource of ["n10657", "n13083"]) {
    const extra = `<edge id="more" source="n10653" target="${resource}"><data key="d9">request start</data><data key="d31">Script</data></edge>`;
    const additional = buildCorpusFacts(realCapture.replace("</graph>", extra + "</graph>"), { pageId: "extra", registrableDomain });
    const ambiguous = resource !== "n10657";
    assert.equal(additional.provenanceEdges.filter(link => link.childNodeId === "n12981").length, ambiguous ? 2 : 1);
    assert.equal(additional.warnings.some(message => message.includes("Ambiguous script")), ambiguous);
    assert.equal(simulateRuleImpact([additional], row => row.url.includes("index-34f340e24a.js")).pages[0].removedStorageOps, 3);
  }
});

test("ingests the current capture schema: start-edge resource types, request-error completions, id-keyed rows", () => {
  const currentFixture = readFileSync(
    path.join(process.cwd(), "lib", "__fixtures__", "pagegraph", "schema-current.graphml"),
    "utf8"
  );
  const facts = buildCorpusFacts(currentFixture, {
    pageId: "page-current",
    pageUrl: "https://news.example/",
    registrableDomain
  });

  const byRequestId = new Map(facts.requests.map((request) => [request.requestId, request]));
  // Blink names on the "request start" edge fold into the Playwright
  // vocabulary; the extensionless fixture URLs prove the value came from the
  // edge attribute rather than URL inference.
  assert.equal(byRequestId.get("req-img")?.resourceType, "image");
  assert.equal(byRequestId.get("req-img")?.status, 200);
  assert.equal(byRequestId.get("req-css")?.resourceType, "stylesheet");
  // "request error" is a completion too: dropping it would lose this status.
  assert.equal(byRequestId.get("req-css")?.status, 0);
  assert.equal(byRequestId.get("req-beacon-1")?.resourceType, "xhr");

  // Two concurrent requests to the same URL stay distinct rows via request id.
  assert.equal(facts.requests.length, 4);
  assert.equal(facts.requests.filter((request) => request.url === "https://tracker.example/collect").length, 2);
});

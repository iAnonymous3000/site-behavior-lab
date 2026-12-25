import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { packPageReportV3, sharePageValuesV3, unpackPageReportV3 } from "./v3/report-page-props";
import { toPublicScanReportV3 } from "./v3/public-report";
import { makeLegacyStoredReportV3, makeSyntheticArmV3, makeSyntheticReportV3 } from "./v3-test-fixtures";
import { mountWithHooksV3 } from "./v3-test-hooks";
import { GLOBAL_ENTITY_CATALOG_V3_STATS } from "./v3/entity-catalog";
import { PUBLISHED_CATALOG_DIGEST_V3 } from "./v3/published-catalog";

for (const duplicateOf of ["variant", "lead"] as const) {
  test(`a visit sharing the ${duplicateOf} ID shows its own evidence when selected`, () => {
    const report = makeLegacyStoredReportV3();
    const first = duplicateOf === "lead" ? report.leadArm : report.comparisonArms[0];
    const second = structuredClone(first);
    second.label = "Second visit";
    first.network[1].url = "https://www.google-analytics.com/first-visit";
    second.network[1].url = "https://www.google-analytics.com/second-visit";
    report.comparisonArms.push(second);

    const view = mountWithHooksV3("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
      report,
      initialArmId: first.armId
    });
    const card = (label: string) => view.findElement((type, { children }) =>
      type === "button" && Array.isArray(children) && children[0]?.props?.children === label
    );
    function assertSelected(visit: typeof first, other: typeof first) {
      const html = view.render();
      assert.ok(html.includes(`Key Observed Behaviors (${visit.label})`));
      assert.ok(html.includes(visit.network[1].url));
      assert.ok(!html.includes(other.network[1].url));
      assert.equal(card(visit.label)["aria-pressed"], true);
      assert.equal(card(other.label)["aria-pressed"], false);
      assert.equal(html.match(/interventionCardActive/g)?.length, 1);
      assert.match(html, /Not compared \(ambiguous comparison\)/);
    }
    assertSelected(first, second);
    (card(second.label).onClick as () => void)();
    assertSelected(second, first);
    (card(first.label).onClick as () => void)();
    assertSelected(first, second);
    view.unmount();
  });
}

test("each script card selects only its counted requests, even on a shared host", () => {
  const { network: [doc, hit], conditions } = makeSyntheticArmV3();
  assert.ok(hit.initiator);
  const network = [
    doc,
    hit,
    { ...hit, id: 3, url: "https://www.google-analytics.com/page-view" },
    {
      ...hit, id: 4, url: "https://www.google-analytics.com/checkout",
      initiator: { ...hit.initiator, scriptUrl: "https://shop.example/cart.js" }
    },
    {
      ...hit, id: 5, url: "https://www.google-analytics.com/blocked", status: null,
      shields: { ...hit.shields, blocked: true }
    },
    { ...doc, id: 6, resourceType: hit.resourceType, url: "https://shop.example/products", initiator: hit.initiator }
  ];
  const leadArm = makeSyntheticArmV3({ network, conditions: { ...conditions, shieldsMode: "standard" } });
  const view = mountWithHooksV3("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
    report: makeSyntheticReportV3({
      leadArm,
      comparisonArms: [makeSyntheticArmV3({ armId: "comparison", label: "Other visit" })]
    })
  });
  const script = (file: string) => view.findElement((type, { children }) => {
    const label = (children as { props?: { children?: unknown } })?.props?.children;
    return type === "button" && Array.isArray(label) && label.includes(`shop.example/${file}`);
  });
  function select(file: string, expected: number[]) {
    (script(file).onClick as () => void)();
    const html = view.render();
    assert.deepEqual(network.slice(1).filter((row) => html.includes(row.url)).map((row) => row.id), expected);
  }
  view.render();
  // Show first-party rows too, so the default filter cannot mask an incorrect selection.
  const reset = view.findElement((type, props) => type === "button" && props.children === "Show all requests");
  (reset.onClick as (event: unknown) => void)({ currentTarget: { closest: () => null } });
  view.render();
  select("app.js", [2, 3]);
  assert.equal(script("app.js")["aria-pressed"], true);
  assert.equal(script("cart.js")["aria-pressed"], false);
  select("cart.js", [4]);
  assert.equal(script("app.js")["aria-pressed"], false);
  assert.equal(script("cart.js")["aria-pressed"], true);
  select("cart.js", [2, 3, 4, 5, 6]);
  assert.equal(script("cart.js")["aria-pressed"], false);

  select("app.js", [2, 3]);
  const visit = view.findElement((type, { children }) =>
    type === "button" && Array.isArray(children) && children[0]?.props?.children === "Other visit"
  );
  (visit.onClick as () => void)();
  assert.doesNotMatch(view.render(), /Clear initiator filter/);
  assert.equal(script("app.js")["aria-pressed"], false);
  view.unmount();
});

test("a script card follows tracking redirects back to the visit site under the default third-party filter", () => {
  const { network: [doc, hit] } = makeSyntheticArmV3();
  const redirected = {
    ...doc, url: "https://shop.example/receipt", initiator: hit.initiator,
    redirectChain: ["https://www.google-analytics.com/track?private=removed"]
  };
  const leadArm = makeSyntheticArmV3({ network: [
    redirected,
    { ...redirected, id: 2, url: "https://shop.example/local", fromServiceWorker: true },
    { ...doc, id: 3, url: "https://shop.example/sibling", redirectChain: ["https://cdn.shop.example/start"] }
  ] });
  leadArm.probes.adblockLists = { status: "complete" };
  const report = makeSyntheticReportV3({ canonicalDomain: "google-analytics.com", leadArm });
  const open = (digest: string) => {
    report.provenance.engineVersions.entityCatalogDigest = digest;
    return mountWithHooksV3("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", { report });
  };
  const unknown = open("0".repeat(64));
  assert.match(unknown.render(), /1 request · Unknown tracking/);
  unknown.unmount();
  const historical = open(PUBLISHED_CATALOG_DIGEST_V3);
  assert.match(historical.render(), /1 request · 1 tracking/);
  historical.unmount();
  const view = open(GLOBAL_ENTITY_CATALOG_V3_STATS.digest);
  const before = view.render();
  assert.match(before, /1 request · 1 tracking/);
  const card = view.findElement((type, { children }) => {
    const label = (children as { props?: { children?: unknown } })?.props?.children;
    return type === "button" && Array.isArray(label) && label.includes("shop.example/app.js");
  });
  (card.onClick as () => void)();
  const selected = view.render();
  assert.match(selected, /1 of 3 recorded rows match/);
  assert.match(selected, /shop\.example\/receipt/);
  assert.match(selected, /www\.google-analytics\.com\/track/);
  assert.doesNotMatch(selected, /shop\.example\/(?:local|sibling)|private=removed/);
  view.unmount();
});

test("Developer Mode reveals the remaining rule hosts and initiators independently and only on demand", () => {
  const { network: [, hit] } = makeSyntheticArmV3();
  const request = (id: number) => ({
    ...hit, id, domain: `host-${id}.example`,
    initiator: { type: "script" as const, scriptUrl: `https://shop.example/${id}.js`, scriptDomain: "shop.example" }
  });
  const network = [8, 4, 7, 2, 1, 3, 6, 5].map(request);
  network.push({ ...request(7), id: 9 });
  const leadArm = makeSyntheticArmV3({ network });
  const report = makeSyntheticReportV3({
    leadArm, comparisonArms: [{ ...leadArm, armId: "second", label: "Other visit" }]
  });
  const original = JSON.stringify(report);
  const view = mountWithHooksV3("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", { report, initialDevMode: true });
  const panel = () => view.render().split("Developer Mode: Exact")[1].split("</table>")[0];
  const button = (kind: string) => view.findElement((type, props) =>
    type === "button" && String(props["aria-label"]).includes(`${kind} for ${hit.shields.rule} in ${hit.shields.list}`)
  );
  assert.doesNotMatch(panel(), /host-7\.example|shop\.example\/5\.js/);
  assert.equal(button("target hosts").children, "+2 more");
  assert.equal(button("recorded initiators").children, "+4 more");
  assert.equal(button("target hosts")["aria-expanded"], false);
  (button("target hosts").onClick as () => void)();
  const hosts = panel();
  assert.match(hosts, /host-7\.example[\s\S]*host-8\.example/);
  assert.doesNotMatch(hosts, /shop\.example\/5\.js/);
  assert.equal(button("target hosts")["aria-expanded"], true);
  (button("recorded initiators").onClick as () => void)();
  assert.match(panel(), /shop\.example\/5\.js[\s\S]*shop\.example\/8\.js/);
  (button("target hosts").onClick as () => void)();
  assert.doesNotMatch(panel(), /host-7\.example/);
  assert.equal(button("recorded initiators")["aria-expanded"], true);
  const visit = view.findElement((type, { children }) =>
    type === "button" && Array.isArray(children) && children[0]?.props?.children === "Other visit"
  );
  (visit.onClick as () => void)();
  assert.doesNotMatch(panel(), /host-7\.example|shop\.example\/5\.js/);
  assert.equal(JSON.stringify(report), original);
  view.unmount();
});

test("page serialization shares repeated network evidence only within the same report", () => {
  const report = makeSyntheticReportV3();
  const row = report.leadArm.network[1];
  const copy = structuredClone(row);
  copy.id++;
  const other = structuredClone(row);
  other.id += 2;
  other.shields.blocked = !other.shields.blocked;
  report.leadArm.network.push(copy, other);
  const original = JSON.stringify(report);
  const result = sharePageValuesV3(report);
  const [, one, two, three] = result.leadArm.network;
  assert.equal(one.shields, two.shields);
  assert.notEqual(one.shields, three.shields);
  assert.notEqual(one.shields, sharePageValuesV3(structuredClone(report)).leadArm.network[1].shields);
  assert.equal(JSON.stringify(report), original);
  assert.equal(JSON.stringify(result), original);
});

test("permalink props preserve every byte of the JSON projection for every published report", () => {
  const manifest = JSON.parse(readFileSync("public/v3/manifest.json", "utf8"));
  assert.ok(manifest.reports.length > 0);
  for (const { reportId } of manifest.reports) {
    assert.match(reportId, /^\d{8}-[a-f0-9]{16,64}$/);
    const raw = JSON.parse(readFileSync(`public/v3/reports/${reportId}.json`, "utf8"));
    const report = toPublicScanReportV3(raw);
    const bytes = JSON.stringify(report);
    assert.equal(JSON.stringify(sharePageValuesV3(report)), bytes, reportId);
    const payload = packPageReportV3(report);
    const expanded = unpackPageReportV3(JSON.parse(JSON.stringify(payload)));
    assert.equal(JSON.stringify(expanded) === bytes, true, reportId);
    assert.equal(JSON.stringify(unpackPageReportV3(payload)) === bytes, true, reportId);
    assert.equal(JSON.stringify(report), bytes, reportId);
  }
});

test("permalink transport keeps mixed row shapes intact and rejects a truncated column", () => {
  const report = makeSyntheticReportV3();
  const row = report.leadArm.network[1];
  report.leadArm.network = Array.from({ length: 50 }, (_, i) => ({ ...row, id: i + 1 }));
  const packed = packPageReportV3(report);
  const columns = packed.leadArm.network;
  assert.ok(!Array.isArray(columns));
  assert.equal(JSON.stringify(unpackPageReportV3(packed)), JSON.stringify(report));
  columns.values[1].pop();
  assert.throws(() => unpackPageReportV3(packed), /Incomplete request table/);
  columns.values.forEach(column => { column.length = 49; });
  assert.throws(() => unpackPageReportV3(packed), /Incomplete request table/);
  columns.count = 49;
  const original = columns.keys[1];
  columns.keys[1] = columns.keys[0];
  assert.throws(() => unpackPageReportV3(packed), /Incomplete request table/);
  columns.values.pop();
  columns.keys[1] = original;
  assert.throws(() => unpackPageReportV3(packed), /Incomplete request table/);
  const [head, ...tail] = report.leadArm.network;
  const { id, ...rest } = head;
  report.leadArm.network = [{ ...rest, id }, ...tail];
  const mixed = packPageReportV3(report);
  assert.ok(Array.isArray(mixed.leadArm.network));
  assert.equal(JSON.stringify(unpackPageReportV3(mixed)), JSON.stringify(report));
});

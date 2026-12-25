import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { listOverflowCopy, tableCoverage } from "./report-table-copy";
import { renderTsxComponent } from "./v3-test-render";

test("evidence captions distinguish displayed rows from matching rows", () => {
  assert.equal(tableCoverage("request", 80, 1000), "Showing the first 80 of 1,000 matching requests.");
  assert.equal(tableCoverage("domain", 100, 105), "Showing the first 100 of 105 matching domains.");
  assert.equal(tableCoverage("domain", 1, 1), "Showing 1 matching domain.");
  assert.equal(tableCoverage("request", 0, 0), "Showing 0 matching requests.");
});

test("privacy-filtered overflow copy stays in-list while located lists name their destination", () => {
  assert.equal(listOverflowCopy(4, 4), null);
  assert.equal(listOverflowCopy(1_204, 4), "+1,200 more observations not shown in this list.");
  assert.equal(listOverflowCopy(14, 4, "the domain table"), "+10 more in the domain table.");
  assert.doesNotMatch(listOverflowCopy(14, 4) ?? "", /JSON export/);
});

test("each chip distinguishes a shared framework from evidence of an operator", () => {
  const framework = { source: "cmp", name: "Shared framework", kind: "framework-endpoint" };
  const operator = { source: "cmp", name: "Example CMP" };
  const chips = (namers: (typeof operator | typeof framework)[]) => {
    const host = "consent.example.test";
    return renderTsxComponent("app/_components/report-tables.tsx", "TopThirdParties", {
      facts: {
        run: { evidence: { domains: [{ domain: host, thirdParty: true, requests: 2 }] } },
        identity: { hosts: [{ host, namers }] },
        evidence: { requests: { state: "complete" } },
        subject: { describesSubject: true }
      }
    });
  };
  const shared = chips([framework]);
  assert.match(shared, /Shared framework · shared consent framework endpoint; operator not identified/);
  assert.doesNotMatch(shared, /operator identified/);
  for (const namers of [[operator], [framework, operator]]) {
    const identified = chips(namers);
    assert.match(identified, /Example CMP · operator identified; no tracking-service classification/);
    assert.doesNotMatch(identified, /Shared framework|operator not identified/);
  }
  assert.match(chips([]), /operator unidentified/);
});

test("a report table's empty line does not call the visit passive", () => {
  // The same pages can say the scanner typed a test value, so the empty-table
  // lines say "this visit" and no more. The methodology page keeps the term.
  const table = readFileSync(path.join(process.cwd(), "app/_components/report-tables.tsx"), "utf8");
  for (const line of [
    '"No domains were recorded in this visit."',
    '"No requests were recorded in this visit."',
    '"No advertising-pixel events were decoded in this visit."'
  ]) {
    assert.equal(table.split(line).length, 2, `the table states ${line} once`);
  }
  assert.doesNotMatch(table, /in this passive visit/);
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { SiteEvidenceRow } from "./site-evidence-row";
import { renderTsxComponent } from "./v3-test-render";

/**
 * What the shared site table calls its visit column and its report link.
 *
 * The directory and every category page render one table component. On the
 * directory a row is the site's newest retained report. On a category page a
 * row is the site's newest eligible visit inside that page's one cohort
 * (lib/directory-view.ts; its own tests hold that such a row can be older
 * than the site's newest visit). Under one fixed "Latest visit" header and
 * "Open latest evidence" link, a category row dated in August reads as the
 * latest for a site whose newest report is from October. The labels are
 * therefore the caller's to give, and the category page gives its own.
 */
function source(...segments: string[]): string {
  return readFileSync(path.join(process.cwd(), ...segments), "utf8");
}

const complete: SiteEvidenceRow = {
  domain: "alpha.test", profileHref: "/sites/alpha/", reportHref: "/reports/alpha/",
  headline: "Alpha", tone: "ok", categoryLabel: "Example", reportCount: 1,
  scannedAt: "2026-10-01T00:00:00Z", scannedLabel: "Oct 1", device: "desktop", kindLabel: "Visit",
  thirdPartyRequests: 903, trackerRequests: 30, thirdPartyCookies: 4,
  requestEvidenceComplete: true, cookieEvidenceComplete: true, capped: false
};
const capped: SiteEvidenceRow = {
  ...complete, domain: "zeta.test", profileHref: "/sites/zeta/", reportHref: "/reports/zeta/",
  thirdPartyRequests: 1234, trackerRequests: 12, thirdPartyCookies: 7,
  requestEvidenceComplete: false, cookieEvidenceComplete: false, capped: true
};

function table(props: { visitLabels?: { column: string; link: string }; externalQuery?: string } = {}) {
  return renderTsxComponent("app/_components/site-evidence-table.tsx", "SiteEvidenceTable", {
    rows: [capped, complete], caption: "Fixture visits", ...props
  });
}

test("the displayed counts, limits and dates stay with their sorted site", () => {
  const html = table();
  assert.match(html, />Latest visit</);
  assert.match(html, /href="\/reports\/alpha\/">Open latest evidence</);
  const rows = [...html.matchAll(/<tr [^>]*>(.*?)<\/tr>/gs)].map(match => match[1]);
  assert.equal(rows.length, 2);
  const cells = (row: string) => [...row.matchAll(/<td [^>]*>(.*?)<\/td>/gs)]
    .map(match => match[1].replace(/<[^>]+>/g, ""));
  assert.match(rows[0], />alpha\.test</);
  assert.deepEqual(cells(rows[0]), ["903", "30", "4", "Oct 1Visit · desktop"]);
  assert.match(rows[1], />zeta\.test</);
  assert.deepEqual(cells(rows[1]), ["at least 1,234", "at least 12", "Not measured", "Oct 1Visit · desktoprecording capped"]);
});

test("caller labels reach the sort options, table headings, cells and report links", () => {
  const html = table({ visitLabels: { column: "Included visit", link: "Open this evidence" } });
  assert.doesNotMatch(html, /Latest visit|Open latest evidence/);
  assert.match(html, /<option value="scannedAt">Included visit</);
  assert.match(html, /<button[^>]*>Included visit</);
  assert.equal(html.match(/data-label="Included visit"/g)?.length, 2);
  assert.equal(html.match(/href="\/reports\/(?:alpha|zeta)\/">Open this evidence</g)?.length, 2);
});

test("a category page names its rows as included visits, and the directory names archived visits", () => {
  const category = source("app", "categories", "[category]", "page.tsx");
  assert.match(category, /visitLabels=\{\{ column: "Included visit", link: "Open this evidence" \}\}/);
  assert.match(
    source("app", "directory", "directory-controls.tsx"),
    /visitLabels=\{\{ column: "Latest archived visit", link: "Open archived report" \}\}/
  );
});

test("the table announces how many sites match the directory query", () => {
  assert.match(table(), />2 sites</);
  assert.match(table({ externalQuery: "alpha" }), />1 of 2 sites</);
  assert.match(table({ externalQuery: "no-match" }), />0 of 2 sites</);
  assert.match(renderTsxComponent("app/_components/site-evidence-table.tsx", "SiteEvidenceTable", {
    rows: [complete], caption: "One visit"
  }), />1 site</);
});

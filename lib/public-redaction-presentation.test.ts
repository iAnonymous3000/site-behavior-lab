import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { redactScanReportV3, redactUrlV3 } from "./v3/redaction";
import { makeSyntheticReportV3 } from "./v3-test-fixtures";

const root = process.cwd();

function source(file: string): string {
  return readFileSync(path.join(root, file), "utf8");
}

test("reader-facing report surfaces format canonical redaction tokens", () => {
  const requestTable = source("app/_components/report-tables.tsx");
  const header = source("app/_components/report-header.tsx");
  const savedContext = source("app/_components/report-page-context.tsx");
  const gallery = source("app/_components/static-gallery.tsx");
  const causalMap = source("app/_components/causality-graph.tsx");
  const attributionModel = source("lib/request-attribution-map.ts");
  const findings = source("lib/report-findings.ts");
  const insights = source("lib/report-insights.ts");
  const csv = source("lib/csv-export.ts");

  assert.match(requestTable, /displayPublicUrl\(request\.url\)/);
  assert.doesNotMatch(requestTable, />\{request\.url\}</);
  assert.match(header, /displayPublicUrl\(run\.conditions\.finalUrl\)/);
  assert.doesNotMatch(header, />\{run\.conditions\.finalUrl\}</);
  assert.match(savedContext, /displayPublicUrl\(run\.conditions\.requestedUrl\)/);
  assert.doesNotMatch(savedContext, />\{run\.conditions\.requestedUrl\}</);
  assert.match(gallery, /displayPublicUrl\(report\.requestedUrl\)/);
  assert.doesNotMatch(gallery, />\{report\.requestedUrl\}</);
  assert.match(causalMap, /buildRequestAttributionMap\(/);
  assert.match(attributionModel, /const source = displayHost\(actor\.domain\)/);
  assert.match(
    attributionModel,
    /entities\?\.size === 1 \? \[\.\.\.entities\]\[0\] : displayHost\(request\.domain\)/
  );
  assert.match(
    attributionModel,
    /destinationByHost\.get\(request\.domain\) \?\? displayHost\(request\.domain\)/
  );
  assert.doesNotMatch(
    attributionModel,
    /request\.tracker\?\.entity \|\| displayHost\(request\.domain\)/,
    "per-request entity fallback would split one public host across two labels"
  );
  assert.match(findings, /thirdPartyOrigins\.map\(displayPublicUrl\)/);
  assert.match(insights, /thirdPartyOrigins\.map\(displayPublicUrl\)/);
  assert.match(csv, /displayHost\(request\.domain\)/);
  assert.match(csv, /displayPublicUrl\(request\.url\)/);
});

test("reader privacy copy states what a saved live report keeps, as the v3 redaction does, without exposing wire syntax", () => {
  const privacy = source("app/privacy/page.tsx").replace(/\s+/g, " ");
  // Live scans have gone to the v3 scanner since the older scan route was
  // retired. Its redaction keeps the full host and ordinary path segments and
  // cookie and storage names, so the page must not promise the older
  // generalised shapes or hidden names.
  // Booleans, not assert.match on the whole page: a failing match on a large
  // actual can stall the runner while it builds the message.
  assert.ok(
    /The rest of the address is kept: the full host name, including subdomains, and the other parts of the path\./.test(privacy),
    "the privacy page says what a saved address keeps"
  );
  assert.ok(
    /lists the names of the cookies and storage entries the page set, and replaces a name that looks like a token; it never records their values\./.test(privacy),
    "the privacy page says cookie and storage names are kept and values never recorded"
  );
  assert.ok(
    !/privacy-safe shapes|wildcards and ellipses|unrecognized cookie names and storage keys are hidden/.test(privacy),
    "the privacy page no longer promises the older generalised shapes"
  );
  assert.ok(!/\{(?:label|seg|n)\}/.test(privacy), "the privacy page exposes no wire syntax");
  assert.ok(
    /The scanner visits the exact address you submitted, and the saved report records that address in the reduced form described above\./.test(privacy),
    "the privacy page says the saved report keeps the submitted address in its reduced form"
  );
  assert.ok(
    !/not written into the (?:public|saved) report/.test(privacy),
    "the privacy page must not say the submitted address is left out of the report"
  );
  assert.equal(redactUrlV3("https://shop.example/cart"), "https://shop.example/cart", "a plain address is saved as submitted");
  assert.equal(
    redactUrlV3("https://user:pw@a.b.example.com/account/settings?token=abc#top"),
    "https://a.b.example.com/account/settings",
    "the sentence about what an address keeps follows the v3 redaction"
  );
  const report = makeSyntheticReportV3({});
  assert.ok(report.leadArm.cookies.length > 0, "the fixture carries a cookie to check");
  const cookie = report.leadArm.cookies[0];
  const redacted = redactScanReportV3(report).leadArm.cookies[0];
  assert.equal(redacted.name, cookie.name, "an ordinary cookie name is kept");
  assert.equal("value" in redacted, false, "a cookie entry records no value");

  // The machine-readable report remains explicit and idempotent. Presentation
  // cleanup must not weaken the canonical evidence or invalidate report hashes.
  const redactor = source("lib/redaction-v2.ts");
  assert.match(redactor, /const GENERALIZED_LABEL = "\{label\}"/);
  assert.match(redactor, /const GENERALIZED_SEGMENT = "\{seg\}"/);
});

test("directory and site-discovery surfaces use the shared host presenter", () => {
  for (const file of [
    "app/_components/site-evidence-table.tsx",
    "app/_components/scan-controls.tsx",
    "app/directory/directory-controls.tsx",
    "app/sites/[domain]/page.tsx"
  ]) {
    assert.match(source(file), /displayHost\(/, file);
  }
});

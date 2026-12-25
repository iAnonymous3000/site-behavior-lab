import { sha256Hex } from "../../sha256";
import { canonicalJsonV3 } from "../canonical-json";
import type { ScanReportV3 } from "../schema";

// Pin the qualified observations, including the scanner, dates and visit
// order. File formatting and regenerated highlight prose are immaterial.
// Test these pins against both independently hashed source files in questions.ts.
// Never associate a review by name, host or a copied report ID alone.
const reviews = new Map([
  ["20261219-48409f498a79a5c9b2f1eb91688c86cc", {
    digest: "cc3726fb0ad33ece35b00db37f8abf0da2714931324bc91cdf021343f0bd9997",
    path: "/investigate/cases/cdc/",
    finding: "The linked CDC vendor list named Google Analytics. The automatic check covered only the main notice."
  }],
  ["20261219-dbda4331497899cc9de96dee66309062", {
    digest: "81724e2bd9b1cb288a774291bd395d4a8d8391828083ba1fbccc233c69fbb0f6",
    path: "/investigate/cases/medicare/",
    finding: "The Medicare notice discusses Do Not Track. These visits tested a different signal, Global Privacy Control."
  }]
]);

export function relatedReview(report: ScanReportV3) {
  const item = reviews.get(report.reportId);
  if (!item || sha256Hex(canonicalJsonV3({ ...report, highlights: [] })) !== item.digest) return null;
  return { path: item.path, finding: item.finding, reviewed: "2026-12-20",
    limit: "The documents were reviewed one day after the recorded visit." };
}

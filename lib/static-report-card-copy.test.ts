import assert from "node:assert/strict";
import test from "node:test";
import {
  staticReportCardExtraEvidenceLabel,
  staticReportRequestCountLabel,
  staticReportRequestEvidenceStatus
} from "./static-report-card-copy";
import type { StaticReportManifestEntry } from "./types";

const COMPLETE_ENTRY: StaticReportManifestEntry = {
  id: `20260721-${"a".repeat(32)}`,
  reportWireBytes: 1024,
  reportWireSha256: "b".repeat(64),
  title: "Example",
  headline: "Example recorded third-party requests",
  tone: "warn",
  domain: "example.test",
  requestedUrl: "https://example.test/",
  scannedAt: "2026-07-21T00:00:00.000Z",
  reportType: "single",
  device: "desktop",
  gpcEnabled: false,
  requestEvidenceComplete: true,
  metrics: {
    totalRequests: 8,
    thirdPartyRequests: 4,
    knownTrackerRequests: 2,
    thirdPartyDomains: 3,
    cookies: 0,
    thirdPartyCookies: 0
  }
};

test("an incomplete non-cap archive row announces retained request counts as lower bounds", () => {
  const incomplete = { ...COMPLETE_ENTRY, requestEvidenceComplete: false };

  assert.equal(
    staticReportRequestCountLabel(incomplete, incomplete.metrics.thirdPartyRequests, "third-party request"),
    "at least 4 third-party requests"
  );
  assert.equal(
    staticReportRequestEvidenceStatus(incomplete),
    "request evidence incomplete; retained request counts are lower bounds"
  );
  assert.equal(
    staticReportCardExtraEvidenceLabel(incomplete),
    "at least 2 catalogued service requests, at least 3 third-party domains"
  );
});

test("a capped archive row keeps its specific reason distinct from other incomplete evidence", () => {
  const capped = {
    ...COMPLETE_ENTRY,
    requestCapped: true,
    requestEvidenceComplete: false
  };

  assert.equal(
    staticReportRequestEvidenceStatus(capped),
    "request recording capped; retained request counts are lower bounds"
  );
});

test("a complete archive row displays exact counts and any applicable correction", () => {
  assert.equal(staticReportCardExtraEvidenceLabel(COMPLETE_ENTRY), "2 catalogued service requests, 3 third-party domains");
  assert.equal(staticReportRequestEvidenceStatus(COMPLETE_ENTRY), null);
  const corrected = { ...COMPLETE_ENTRY, id: "20260625-e633e42c3ccc90348ea024fe00356d18" };
  assert.equal(
    staticReportRequestEvidenceStatus(corrected),
    "Public correction SBL-CORR-2026-003 applies; read it with this report"
  );
  assert.equal(
    staticReportRequestEvidenceStatus({ ...corrected, requestEvidenceComplete: false }),
    "Public correction SBL-CORR-2026-003 applies; read it with this report. " +
      "request evidence incomplete; retained request counts are lower bounds"
  );
});

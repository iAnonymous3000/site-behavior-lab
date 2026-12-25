// The CLI owns the fixed staging origin, explicit confirmation, catalog and
// panel lineage checks, and create-only receipt. This reader consumes only
// synchronous v3 reports. It never synthesizes legacy queued jobs or v2 runs.
import { createHash } from "node:crypto";
import { isDeepStrictEqual as same } from "node:util";
import { createRequire } from "node:module";
import { readResponseBytesWithinLimit, withHttpOperationDeadline } from "./http-response.mjs";
import {
  CANARY_ORIGIN, V3_RECEIPT_KIND as KIND, METRICS, assertHealthGate, assertPanel, compareValidatedPanel,
  panelDigest, requireAccessToken, requireCommitSha
} from "./toolchain-canary-lib.mjs";

const require = createRequire(import.meta.url);
const { parseStrictJson } = require("../lib/strict-json.ts");
const { hasIncompleteScrollV3, hasUnverifiedDocumentV3, validateScanReportV3 } = require("../lib/v3/schema.ts");
const RULE = "v3-single-visit-counts-v1";
const SHA256 = /^[a-f0-9]{64}$/;
const REPORT_ID = /^\d{8}-[a-f0-9]{32}$/;
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const checked = (ok, message) => { if (!ok) throw new Error(message); };
const count = n => Number.isSafeInteger(n) && n >= 0;
const text = bytes => new TextDecoder("utf-8", { fatal: true }).decode(bytes);
const probes = [
  "network", "websockets", "serviceWorkers", "cookies", "storage", "beacons", "cname",
  "fingerprinting", "keystrokes", "consent", "policy", "adblockLists"
];

function plan(panel, order) {
  assertPanel(panel);
  checked(order === "forward" || order === "reverse", "Invalid v3 capture order.");
  checked(panel.repetitions === 3, "V3 requires the three-repetition panel.");
  const cases = order === "forward" ? panel.cases : [...panel.cases].reverse();
  return cases.flatMap(site => Array.from({ length: panel.repetitions }, (_, i) => ({ site, repetition: i + 1 })));
}

function conditions(panel) {
  return { ...panel.conditions, shieldsMode: "off", scrollCheck: true, activeInputProbe: true, policyCheck: true };
}

function timestamp(value) {
  const ms = Date.parse(value);
  checked(Number.isFinite(ms) && new Date(ms).toISOString() === value, "Invalid v3 observation time.");
  return ms;
}

// Validate these fields again when reading compact receipts from disk. An
// omitted coverage entry can never become a measured zero or be left out.
function coverageLoss(coverage) {
  checked(same(Object.keys(coverage).sort(), [...probes].sort()), "Incomplete v3 probe inventory.");
  const losses = [];
  for (const key of probes) {
    const { status, reason, omittedCount } = coverage[key];
    checked(["complete", "partial", "skipped", "unavailable"].includes(status), "Invalid v3 coverage.");
    checked(omittedCount === undefined || count(omittedCount), "Invalid v3 omission count.");
    if (status === "complete") {
      checked(!omittedCount && reason === undefined, "Contradictory complete v3 coverage.");
      continue;
    }
    checked(key !== "adblockLists", "V3 classification needs complete adblock lists.");
    checked(typeof reason === "string" && /^[a-z0-9-]{1,100}$/.test(reason), "Missing or invalid v3 loss reason.");
    const family = key === "network" ? "requests" : key;
    if (["requests", "cookies", "storage", "fingerprinting"].includes(family)) {
      checked(status === "partial", "V3 visit omitted a required measurement.");
    }
    losses.push({ family, kind: status, detail: reason });
  }
  return losses;
}

function checkProvenance(p, build) {
  const engines = p?.engineVersions;
  checked(p?.schemaVersion === 3 && p.acquisition === "live-api" && p.buildCommit === build &&
    /^sbl-v3\.\d+\.\d+$/.test(p.scannerVersion) &&
    typeof p.egressRegion === "string" && /^[A-Za-z0-9_./ -]{1,64}$/.test(p.egressRegion) &&
    !["", "local", "unknown"].includes(p.egressRegion.trim().toLowerCase()) &&
    p.locale === "en-US" && p.timezone === "America/New_York" &&
    /^\d+\.\d+\.\d+\.\d+$/.test(engines?.chromium) && /^\d+\.\d+\.\d+$/.test(engines?.playwright) &&
    /^adblock-rust-\d+\.\d+\.\d+$/.test(engines?.adblockRust) &&
    SHA256.test(engines?.filterListsDigest) && SHA256.test(engines?.entityCatalogDigest),
  "Invalid v3 staging provenance or build.");
}

function assertVisit(run, planned, panel, build, seen) {
  const { site, repetition } = planned;
  checked(run.caseId === site.id && run.repetition === repetition &&
    run.targetUrl === site.url && same(run.conditions, conditions(panel)), "Unexpected v3 visit or conditions.");
  const final = new URL(run.finalOrigin);
  checked(final.protocol === "https:" && final.origin === run.finalOrigin && !final.port &&
    (final.hostname === site.domain || final.hostname.endsWith("." + site.domain)) &&
    SHA256.test(run.finalUrlSha256), "V3 observed subject differs from the panel.");
  checked(REPORT_ID.test(run.reportId) && SHA256.test(run.reportWireSha256) &&
    !seen.has(run.reportId) && !seen.has(run.reportWireSha256), "Invalid or repeated v3 report.");
  seen.add(run.reportId);
  seen.add(run.reportWireSha256);
  checkProvenance(run.provenance, build);
  const start = timestamp(run.startedAt);
  const end = timestamp(run.completedAt);
  const scan = timestamp(run.scannedAt);
  checked(end >= start && scan >= start - 60_000 && scan <= end + 60_000, "Stale v3 visit.");
  const counts = run.counts;
  checked(same(Object.keys(counts).sort(), [...METRICS].sort()) && METRICS.every(key => count(counts[key])) &&
    counts.totalRequests > 0 && counts.thirdPartyRequests <= counts.totalRequests &&
    counts.knownTrackerRequests <= counts.totalRequests && counts.thirdPartyCookies <= counts.cookies,
  "Invalid v3 measurement counts.");
  return { caseId: site.id, counts, qualityFacts: { captureLoss: coverageLoss(run.probes) } };
}

function projectReport(report, wireHash, planned, startedAt) {
  checked(validateScanReportV3(report).length === 0, "Invalid ScanReportV3.");
  const arm = report.leadArm;
  checked(arm.armId === "baseline" && report.comparisonArms.length === 0 && report.comparisons.length === 0 &&
    report.canonicalDomain === planned.site.domain && arm.finalUrl === report.finalUrl &&
    arm.loadOutcome === "ok" && Number.isInteger(arm.httpStatus) && arm.httpStatus >= 200 && arm.httpStatus < 300 &&
    arm.phases.filter(p => p.name === "passive-load").length === 1 &&
    arm.phases.some(p => p.name === "passive-load" && p.status === "completed") &&
    arm.conditions.scrollCheck && !hasIncompleteScrollV3(arm) && !hasUnverifiedDocumentV3(arm) &&
    !arm.phases.some(p => p.status === "failed"), "Incomplete or invalid v3 staging visit.");
  const s = arm.summary;
  checked(s.totalRequests === arm.network.filter(r => !r.fromServiceWorker).length &&
    arm.network.every(r => r.shields?.blocked === false) &&
    s.shieldsBlockedStandard === arm.network.filter(r => !r.fromServiceWorker && r.shields.shouldBlockStandard).length &&
    s.cookiesTotal === arm.cookies.length && s.thirdPartyCookies === arm.cookies.filter(c => c.thirdParty).length &&
    s.storageKeysTotal === arm.storage.length && arm.fingerprinting.every(f => count(f.count)),
  "V3 counts disagree with recorded evidence.");
  return {
    caseId: planned.site.id, repetition: planned.repetition,
    startedAt, completedAt: new Date().toISOString(), scannedAt: report.scannedAt,
    reportId: report.reportId, reportWireSha256: wireHash,
    targetUrl: report.targetUrl, finalOrigin: new URL(report.finalUrl).origin, finalUrlSha256: digest(report.finalUrl),
    conditions: arm.conditions, provenance: report.provenance, probes: arm.probes,
    counts: {
      totalRequests: s.totalRequests, thirdPartyRequests: s.thirdPartyRequests, knownTrackerRequests: s.trackingRequests,
      thirdPartyDomains: s.thirdPartyDomains, cookies: s.cookiesTotal, thirdPartyCookies: s.thirdPartyCookies,
      storageEntries: s.storageKeysTotal, fingerprintEvents: arm.fingerprinting.reduce((n, f) => n + f.count, 0),
      shieldsBlockedRequests: s.shieldsBlockedStandard
    }
  };
}

async function request(fetcher, token, path, stage, body) {
  const timeoutMs = body ? 180_000 : 30_000;
  const maxBytes = path === "/api/health" ? 128 * 1024 : 16 * 1024 * 1024;
  const label = body ? "v3 scan" : path === "/api/health" ? "health" : "v3 report readback";
  // Treat the body, URL, status text and thrown fetch errors as private.
  let failure = "network error";
  try {
    return await withHttpOperationDeadline({ timeoutMs, label }, async signal => {
      const response = await fetcher(CANARY_ORIGIN + path, {
        method: body ? "POST" : "GET", redirect: "error", credentials: "omit", cache: "no-store", signal,
        headers: { "x-site-behavior-lab-access-token": token, ...(body ? { "content-type": "application/json" } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {})
      });
      if (response.status !== 200 || !/^application\/json(?:;|$)/i.test(response.headers.get("content-type") ?? "")) {
        response.body?.cancel().catch(() => {});
        failure = response.status === 200 ? "not JSON"
          : Number.isInteger(response.status) && response.status >= 100 && response.status <= 599
            ? "HTTP " + response.status : "invalid status";
        throw new Error("Unexpected staging response.");
      }
      const bytes = await readResponseBytesWithinLimit(response, { label, maxBytes }).catch(error => {
        if (error instanceof RangeError) failure = "response too large";
        throw error;
      });
      failure = "invalid JSON";
      return { data: parseStrictJson(text(bytes), maxBytes), hash: digest(bytes) };
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "TimeoutError") failure = "timeout";
    throw new Error(`Staging ${label} (${stage}) failed: ${failure}.`);
  }
}

export async function captureV3({ token, expectedBuild, order, panel }, fetcher = fetch) {
  requireAccessToken(token);
  requireCommitSha(expectedBuild);
  const visits = plan(panel, order);
  const runs = [];
  const seen = new Set();
  const health = async () => {
    const { data } = await request(fetcher, token, "/api/health", runs.length ? "after visits" : "before visits");
    assertHealthGate(data, expectedBuild);
    const store = data.checks.v3ReportStore;
    checked(store?.healthy === true && store.blobBackend === "r2" && store.schemaReady === true &&
      Math.abs(timestamp(data.timestamp) - Date.now()) <= 60_000, "Stale health or unavailable v3 storage.");
  };
  await health();
  for (const visit of visits) {
    const startedAt = new Date().toISOString();
    const stage = `visit ${runs.length + 1} of ${visits.length}`;
    const { data } = await request(fetcher, token, "/api/v3/scan", stage, {
      url: visit.site.url, ...conditions(panel), comparisons: [], visibility: "unlisted"
    });
    const id = data?.reportId;
    checked(data?.ok === true && data.backend === "cloudflare-default" && REPORT_ID.test(id) &&
      data.report?.reportId === id && data.apiPath === "/api/v3/reports/" + id &&
      data.sharePath === "/v3/reports/" + id, "Invalid synchronous v3 admission.");
    const saved = await request(fetcher, token, "/api/v3/reports/" + id, stage);
    checked(same(saved.data, data.report), "Persisted v3 report differs from submission.");
    const run = projectReport(saved.data, saved.hash, visit, startedAt);
    assertVisit(run, visit, panel, expectedBuild, seen);
    checked(!runs.length || same(runs[0].provenance, run.provenance), "Mixed v3 provenance within one deployment.");
    runs.push(run);
  }
  await health();
  return {
    kind: KIND, rule: RULE, origin: CANARY_ORIGIN, expectedBuild, order,
    panel, panelDigest: panelDigest(panel), runs, createdAt: new Date().toISOString()
  };
}

export function compareV3(baseline, candidate, panel) {
  const seen = new Set();
  const subjects = new Map();
  const validate = (receipt, order) => {
    const expectedBuild = requireCommitSha(receipt.expectedBuild);
    const visits = plan(panel, order);
    checked(receipt.kind === KIND && receipt.rule === RULE && receipt.origin === CANARY_ORIGIN &&
      receipt.order === order && receipt.panelDigest === panelDigest(panel) && same(receipt.panel, panel) &&
      Array.isArray(receipt.runs) && receipt.runs.length === visits.length, "Invalid v3 receipt or incomplete panel.");
    const runs = receipt.runs.map((run, i) => {
      const metricInput = assertVisit(run, visits[i], panel, expectedBuild, seen);
      checked(same(receipt.runs[0].provenance, run.provenance), "Mixed v3 provenance within one deployment.");
      checked(timestamp(run.completedAt) <= timestamp(receipt.createdAt) &&
        (!i || timestamp(run.startedAt) >= timestamp(receipt.runs[i - 1].completedAt)), "Invalid v3 visit order.");
      const subject = [run.finalOrigin, run.finalUrlSha256];
      checked(!subjects.has(run.caseId) || same(subjects.get(run.caseId), subject), "V3 observed subject changed.");
      subjects.set(run.caseId, subject);
      return metricInput;
    });
    return { expectedBuild, runs };
  };
  const left = validate(baseline, "forward");
  const right = validate(candidate, "reverse");
  checked(left.expectedBuild !== right.expectedBuild, "V3 requires two distinct builds.");
  const invariant = receipt => {
    const p = structuredClone(receipt.runs[0].provenance);
    delete p.buildCommit;
    for (const key of ["playwright", "chromium", "adblockRust"]) delete p.engineVersions[key];
    return p;
  };
  checked(same(invariant(baseline), invariant(candidate)), "Unexpected v3 provenance drift between builds.");
  const verdict = compareValidatedPanel(left, right, panel);
  return { ...verdict, rule: RULE + "/" + verdict.rule };
}

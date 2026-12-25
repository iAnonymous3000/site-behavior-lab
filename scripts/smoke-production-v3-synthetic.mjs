#!/usr/bin/env node

// Hourly end-to-end production synthetic for the v3 scanner path.
//
// Exercises the exact cross-origin flow from the public UI origin
// (`https://sitebehavior.org`) through the Cloudflare Worker edge gate to
// `POST /api/v3/scan` using the fixed harmless synthetic contract
// (`lib/production-synthetic.ts`), then verifies:
//   1. Cross-origin CORS preflight (`OPTIONS /api/v3/scan` -> 204)
//   2. Fresh v3 scan submission & unlisted persistence (`POST /api/v3/scan` -> 200)
//   3. Scanner identity and honest probe coverage on the fresh scan
//   4. Persisted JSON readback equal to the submitted scan's report
//   5. Dynamic SSR report render (`GET /v3/reports/<id>` -> 200 HTML)
//   6. Readable PDF export identifying that same report and site

import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { isScanFailureCause } from "../lib/scan-failure-causes.ts";
import { isDeepStrictEqual } from "node:util";
import { REPORT_PDF_MAX_BYTES } from "../lib/report-pdf-limits.ts";
import { PRODUCTION_SYNTHETIC_TARGETS } from "../lib/production-synthetic.ts";
import { SCANNER_V3_VERSION } from "../lib/v3/scanner/version.ts";
import { REQUIRED_PROBES, validateScanReportV3 } from "../lib/v3/schema.ts";
import { DEFAULT_V3_REPORT_MAX_AGE_DAYS } from "../lib/v3/share-retention.ts";
import { assertReportPdfV3, pdfFailureDetail } from "./verify-report-pdf-v3.mjs";
import {
  readResponseBytesWithinLimit,
  readResponseJsonWithinLimit,
  readResponseTextWithinLimit,
  withHttpOperationDeadline
} from "./http-response.mjs";

const configuredBaseUrl = (process.env.SCAN_BASE_URL || "").trim();
const token = (process.env.PRODUCTION_SYNTHETIC_MONITOR_TOKEN || "").trim();
const publicUiOrigin = (process.env.PRODUCTION_SYNTHETIC_UI_ORIGIN || "https://sitebehavior.org").trim();
const monitorHeader = "x-site-behavior-lab-synthetic-monitor-token";
const clockSkewMs = 60_000;
const retentionMs = DEFAULT_V3_REPORT_MAX_AGE_DAYS * 86_400_000;
const jsonResponseMaxBytes = 16 * 1024 * 1024;
const htmlResponseMaxBytes = 4 * 1024 * 1024;
const scanTimeoutMs = boundedDuration(
  process.env.PRODUCTION_V3_SYNTHETIC_SCAN_TIMEOUT_MS,
  120_000,
  5_000,
  240_000,
  "PRODUCTION_V3_SYNTHETIC_SCAN_TIMEOUT_MS"
);
const readTimeoutMs = boundedDuration(
  process.env.PRODUCTION_SYNTHETIC_REQUEST_TIMEOUT_MS,
  15_000,
  100,
  30_000,
  "PRODUCTION_SYNTHETIC_REQUEST_TIMEOUT_MS"
);
const pdfTimeoutMs = boundedDuration(
  process.env.PRODUCTION_V3_SYNTHETIC_PDF_TIMEOUT_MS,
  45_000,
  1_000,
  90_000,
  "PRODUCTION_V3_SYNTHETIC_PDF_TIMEOUT_MS"
);

class TargetScanFailure extends Error {}

function warn(message) {
  console.warn(`WARN ${message}`);
  if (process.env.GITHUB_ACTIONS === "true") {
    console.warn(`::warning title=Production v3 synthetic::${message}`);
  }
}

function fail(message) {
  console.error(`FAIL ${message}`);
  if (process.env.GITHUB_ACTIONS === "true") {
    console.error(`::error title=Production v3 synthetic failed::${message.replace(/\r?\n/g, " ").slice(0, 800)}`);
  }
  process.exit(1);
}

function boundedDuration(raw, fallback, minimum, maximum, label) {
  if (raw === undefined || raw === "") return fallback;
  if (!/^\d+$/.test(raw)) fail(`${label} must be an integer from ${minimum} to ${maximum}.`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    fail(`${label} must be an integer from ${minimum} to ${maximum}.`);
  }
  return value;
}

function exactScannerOrigin(value) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    fail("SCAN_BASE_URL must be an absolute scanner origin.");
  }
  const loopback = parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "[::1]";
  if (parsed.protocol !== "https:" && !(loopback && parsed.protocol === "http:")) {
    fail("SCAN_BASE_URL must use https (or http on loopback for local tests).");
  }
  if (parsed.pathname !== "/" || parsed.search || parsed.hash) {
    fail("SCAN_BASE_URL must be a bare origin with no path, query, or fragment.");
  }
  return { origin: parsed.origin, loopback };
}

if (!configuredBaseUrl) fail("Set SCAN_BASE_URL to the deployed scanner origin.");
if (!/^[\x21-\x7e]{32,256}$/.test(token)) {
  fail("PRODUCTION_SYNTHETIC_MONITOR_TOKEN must be 32-256 printable ASCII characters.");
}

const { origin: baseUrl, loopback } = exactScannerOrigin(configuredBaseUrl);

// A scheduled run's GITHUB_SHA can be ahead of production. The rollout gate
// exports the commit of the same checkout that supplies SCANNER_V3_VERSION.
const expectedBuild = process.env.EXPECTED_PRODUCTION_SHA;
const localFixture = loopback && process.env.GITHUB_ACTIONS !== "true" && expectedBuild === undefined;
const commitPattern = /^[0-9a-f]{40}$/;
const trackRollout = process.env.PRODUCTION_SYNTHETIC_TRACK_ROLLOUT === "1" &&
  process.env.GITHUB_ACTIONS === "true" && Boolean(process.env.GITHUB_OUTPUT);
if (!localFixture && !commitPattern.test(expectedBuild ?? "")) {
  fail("Set EXPECTED_PRODUCTION_SHA to the full production commit before running the synthetic.");
}

// Network and parser errors may contain the unlisted URL, header values or
// response text. Only fixed operation names and bounded timings enter CI.
async function checkedRequest({ label, timeoutMs }, operation) {
  try {
    return await withHttpOperationDeadline({ label, timeoutMs }, operation);
  } catch (error) {
    fail(error?.name === "TimeoutError" ? `${label} timed out after ${timeoutMs}ms.` : `${label} request or response failed.`);
  }
}

async function verifyCrossOriginPreflight() {
  await checkedRequest({ timeoutMs: readTimeoutMs, label: "OPTIONS /api/v3/scan" }, async (signal) => {
    const response = await fetch(`${baseUrl}/api/v3/scan`, {
      method: "OPTIONS",
      headers: {
        origin: publicUiOrigin,
        "access-control-request-method": "POST",
        "access-control-request-headers": "content-type"
      },
      redirect: "manual",
      signal
    });
    await response.body?.cancel().catch(() => undefined);
    if (response.status !== 204) {
      fail(`OPTIONS /api/v3/scan answered ${response.status}; expected 204.`);
    }
    if (!loopback) {
      const acao = response.headers.get("access-control-allow-origin") || "";
      if (acao !== publicUiOrigin) {
        fail("OPTIONS /api/v3/scan did not allow the public UI origin.");
      }
    }
  });
}

function assertFreshV3ReportContract(report, submissionStartedAt, targetUrl) {
  if (!report || typeof report !== "object" || report.schemaVersion !== 3) {
    fail("v3 synthetic response did not return a ScanReportV3 object.");
  }
  if (typeof report.reportId !== "string" || !/^\d{8}-[a-f0-9]{16,64}$/.test(report.reportId)) {
    fail("v3 synthetic report did not carry a valid reportId.");
  }
  // A stale scanner is a deployment failure, even when its target timed out.
  const { buildCommit, scannerVersion } = report.provenance ?? {};
  const buildMatches = localFixture
    ? buildCommit === "local-dev" || commitPattern.test(buildCommit)
    : buildCommit === expectedBuild;
  const changedBuild = trackRollout && typeof buildCommit === "string" && commitPattern.test(buildCommit) &&
    buildCommit !== expectedBuild && report.leadArm?.loadOutcome === "ok";
  if (!changedBuild && (typeof buildCommit !== "string" || !buildMatches || scannerVersion !== SCANNER_V3_VERSION)) {
    fail("v3 synthetic report did not match the expected scanner build or version.");
  }
  if (validateScanReportV3(report).length > 0) {
    fail("v3 synthetic report failed schema validation.");
  }
  const scannedAtMs = Date.parse(String(report.scannedAt || ""));
  if (!Number.isFinite(scannedAtMs) || scannedAtMs < submissionStartedAt - clockSkewMs || scannedAtMs > Date.now() + clockSkewMs) {
    fail("v3 synthetic report scannedAt is outside this monitor invocation window.");
  }
  const lead = report.leadArm;
  if (report.targetUrl !== targetUrl || report.provenance.acquisition !== "live-api" ||
      report.comparisonArms.length || report.comparisons.length ||
      lead.armId !== "baseline" || lead.conditions.device !== "desktop" ||
      !lead.conditions.gpcEnabled || lead.conditions.shieldsMode !== "off" ||
      lead.conditions.consentMode !== "observe" || lead.conditions.activeInputProbe !== false ||
      lead.keystrokes.fieldsTyped !== 0 || lead.keystrokes.leaks.length !== 0 ||
      lead.probes.keystrokes.status !== "skipped" || lead.probes.keystrokes.reason !== "probe-disabled") {
    fail("v3 synthetic report does not match the requested target and visit settings.");
  }
  if (lead.loadOutcome !== "ok") {
    throw new TargetScanFailure(`target loadOutcome=${lead.loadOutcome} (httpStatus=${lead.httpStatus ?? "n/a"})`);
  }
  if (!Number.isSafeInteger(lead.summary.totalRequests) || lead.summary.totalRequests < 1 ||
      lead.summary.totalRequests > lead.network.length ||
      !lead.network.some(row => row.resourceType === "document" &&
        (row.url === targetUrl || row.redirectChain?.includes(targetUrl)))) {
    fail("v3 synthetic report lacks network evidence for the requested page.");
  }
  const probes = [];
  const names = lead.probes.adblockLists ? [...REQUIRED_PROBES, "adblockLists"] : REQUIRED_PROBES;
  for (const name of names) {
    const { status, reason } = lead.probes[name];
    probes.push(`${name}=${status}`);
    const missingRead = (name === "cookies" || name === "storage") &&
      (status === "unavailable" || status === "skipped");
    const channelFailure = typeof reason === "string" &&
      /\b(worker-channel-unavailable|cookie-read-failed|storage-read-failed)\b/.test(reason);
    if (missingRead || channelFailure) fail(`v3 synthetic missing required coverage (${name}=${status}).`);
  }
  return { reportId: report.reportId, probes: probes.join(" ") };
}

async function readSaved(path, { label, read, maxBytes, type, timeoutMs = readTimeoutMs }) {
  return checkedRequest({ label, timeoutMs }, async signal => {
    const pdf = type === "application/pdf";
    const started = Date.now();
    const response = await fetch(baseUrl + path, {
      headers: pdf ? { accept: type } : undefined,
      cache: "no-store",
      redirect: "manual",
      signal
    });
    if (response.status !== 200) {
      void response.body?.cancel().catch(() => {});
      const detail = pdf ? pdfFailureDetail(response) : "";
      fail(`${label} returned HTTP ${response.status} after ${Date.now() - started}ms${detail}.`);
    }
    if (type && response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== type) {
      void response.body?.cancel().catch(() => {});
      fail(`${label} returned an unexpected content type.`);
    }
    return read(response, { maxBytes, label });
  });
}

async function submit(targetUrl) {
  const submissionStartedAt = Date.now();
  // Exact fixed harmless synthetic contract from lib/production-synthetic.ts.
  const payload = {
    url: targetUrl,
    device: "desktop",
    gpcEnabled: true,
    compareGpc: false,
    compareShields: false,
    compareConsent: false,
    consentMode: "observe"
  };

  return checkedRequest(
    { timeoutMs: scanTimeoutMs, label: "POST /api/v3/scan" },
    async (signal) => {
      const response = await fetch(`${baseUrl}/api/v3/scan`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: publicUiOrigin,
          [monitorHeader]: token
        },
        body: JSON.stringify(payload),
        redirect: "manual",
        signal
      });
      let parsed = null;
      try {
        parsed = await readResponseJsonWithinLimit(response, {
          maxBytes: jsonResponseMaxBytes,
          label: "POST /api/v3/scan"
        });
      } catch (error) {
        if (response.status === 200 || signal.aborted) throw error;
        // An upstream error page still has a meaningful HTTP status.
      }
      return {
        submissionStartedAt,
        retryAfter: response.headers.get("retry-after"),
        status: response.status,
        acao: response.headers.get("access-control-allow-origin") || "",
        body: parsed
      };
    }
  );
}

// One additional submission across both candidates, only for an explicit
// pre-visit slot refusal. Never retry ambiguous failures or completed visits.
let retriedBusy = false;
async function runV3SyntheticAttempt(targetUrl) {
  let result = await submit(targetUrl);
  if (!retriedBusy && result.status === 503 && result.body?.ok === false &&
      result.body.cause === "scanner-busy" && !result.body.report &&
      /^(?:[1-9]|[12]\d|30)$/.test(result.retryAfter ?? "")) {
    retriedBusy = true;
    warn(`v3 synthetic refused (503, cause=scanner-busy). Retrying in ${result.retryAfter}s.`);
    await delay(Number(result.retryAfter) * 1000);
    result = await submit(targetUrl);
  }
  const { status, acao, body, submissionStartedAt } = result;
  if (status !== 200 || body?.ok !== true || !body.report) {
    const cause = isScanFailureCause(body?.cause) ? `, cause=${body.cause}` : "";
    if (status === 502 || status === 504) {
      throw new TargetScanFailure(`POST /api/v3/scan answered ${status}${cause}`);
    }
    fail(`POST /api/v3/scan failed (${status}${cause}).`);
  }
  if (!loopback && acao !== publicUiOrigin) {
    fail("POST /api/v3/scan did not allow the public UI origin.");
  }

  const { reportId, probes } = assertFreshV3ReportContract(body.report, submissionStartedAt, targetUrl);
  if (body.reportId !== reportId || body.apiPath !== `/api/v3/reports/${reportId}` ||
      body.sharePath !== `/v3/reports/${reportId}` || body.pdfPath !== `${body.apiPath}/pdf`) {
    fail("POST /api/v3/scan returned an inconsistent report ID or paths.");
  }
  // Recalculate the public deadline independently. A fresh share must
  // keep its advertised lifetime after a container loses the local index.
  const issuedMs = typeof body.issuedAt === "string" ? Date.parse(body.issuedAt) : NaN;
  const scannedAt = Date.parse(body.report.scannedAt);
  if (!Number.isFinite(issuedMs) || new Date(issuedMs).toISOString() !== body.issuedAt ||
      issuedMs < Math.max(scannedAt, submissionStartedAt) - clockSkewMs || issuedMs > Date.now() + clockSkewMs ||
      new Date(Math.min(scannedAt, issuedMs) + retentionMs).toISOString() !== body.expiresAt) {
    fail(`POST /api/v3/scan did not return the expected ${DEFAULT_V3_REPORT_MAX_AGE_DAYS}-day expiry.`);
  }

  // Persisted JSON readback
  const readback = await readSaved(`/api/v3/reports/${reportId}`, {
    label: "GET saved report JSON", read: readResponseJsonWithinLimit, maxBytes: jsonResponseMaxBytes
  });
  // Compare parsed JSON, allowing key order to change. A conflicting GET is
  // a persistence failure even if its load outcome would normally allow a retry.
  if (!isDeepStrictEqual(readback, body.report)) {
    fail("The saved v3 report differs from the fresh scan response.");
  }

  // SSR HTML report page render
  const html = await readSaved(`/v3/reports/${reportId}`, {
    label: "GET saved report HTML", type: "text/html", read: readResponseTextWithinLimit, maxBytes: htmlResponseMaxBytes
  });
  if (!html.includes(reportId)) fail("The saved report HTML did not include the expected report ID.");
  // The page must show exactly the deadline returned by the POST.
  const renderedExpiry = /Share link expires\s*<time\s+datetime="([^"]+)"/i.exec(html)?.[1];
  if (renderedExpiry !== body.expiresAt) {
    fail("The saved report page did not display the expected share expiry.");
  }

  // PDF export readback
  const pdfBytes = await readSaved(`/api/v3/reports/${reportId}/pdf`, {
    label: "GET saved report PDF", type: "application/pdf", read: readResponseBytesWithinLimit,
    maxBytes: REPORT_PDF_MAX_BYTES, timeoutMs: pdfTimeoutMs
  });
  try {
    assertReportPdfV3(pdfBytes, readback);
  } catch {
    fail("The exported PDF was unreadable or did not identify the saved v3 report and site.");
  }

  return {
    targetUrl,
    buildCommit: readback.provenance.buildCommit,
    probes,
    totalRequests: readback.leadArm.summary.totalRequests,
    keystrokeProbeStatus: readback.leadArm.probes.keystrokes.status,
    keystrokeFieldsTyped: readback.leadArm.keystrokes.fieldsTyped,
    pdfBytes: pdfBytes.byteLength
  };
}

await verifyCrossOriginPreflight();

const failures = [];
let completed = null;
for (const targetUrl of PRODUCTION_SYNTHETIC_TARGETS) {
  try {
    completed = await runV3SyntheticAttempt(targetUrl);
    break;
  } catch (error) {
    if (!(error instanceof TargetScanFailure)) throw error;
    failures.push(`${targetUrl}: ${error.message}`);
    warn(`v3 synthetic target ${targetUrl} failed (${error.message}).`);
  }
}

if (!completed) {
  fail(`v3 production synthetic failed on every candidate target: ${failures.join("; ")}`);
}

// A deployment can advance after posture passed. Only reconsider a build
// mismatch after every other check, including the persisted bytes, passed.
async function confirmProductionAdvance(buildCommit) {
  const health = await readSaved("/api/health", {
    label: "GET current scanner health", read: readResponseJsonWithinLimit, maxBytes: 256 * 1024, type: "application/json"
  });
  if (health?.deployment !== buildCommit || health.workerDeployment !== buildCommit ||
      health.ok !== true || health.scansAvailable !== true) return false;
  const env = { ...process.env };
  delete env.PRODUCTION_SYNTHETIC_MONITOR_TOKEN;
  const git = (...args) => execFileSync("git", args, {
    env, timeout: 30_000, stdio: "ignore"
  });
  try {
    git("fetch", "--quiet", "--no-tags", "origin", "+refs/heads/production:refs/remotes/origin/production");
    git("merge-base", "--is-ancestor", expectedBuild, buildCommit);
    git("merge-base", "--is-ancestor", buildCommit, "refs/remotes/origin/production");
    return true;
  } catch {
    return false;
  }
}

if (trackRollout) {
  if (completed.buildCommit !== expectedBuild) {
    if (!await confirmProductionAdvance(completed.buildCommit)) {
      fail("v3 synthetic report did not match the expected scanner build or version.");
    }
    const note = "Production advanced during the probe. Synthetic verification deferred to the newer deployment.";
    warn(note);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, "- " + note + "\n");
    appendFileSync(process.env.GITHUB_OUTPUT, "deferred=true\n");
    process.exit(0);
  }
  appendFileSync(process.env.GITHUB_OUTPUT, `verified=${expectedBuild}\n`);
}

const details = `target=${completed.targetUrl} failed-targets=${failures.length} busy-retries=${Number(retriedBusy)} ${completed.probes}`;
console.log(
  `PASS production v3 synthetic completed, persisted, read back, rendered HTML, and exported PDF (${completed.totalRequests} requests; keystroke-probe=${completed.keystrokeProbeStatus}[${completed.keystrokeFieldsTyped} fields]; pdf=${completed.pdfBytes} B). ${details}`
);
if (process.env.GITHUB_ACTIONS === "true" && process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY,
    `- Operator-only synthetic: **passed** (scan, persistence, HTML, PDF) \`${details}\`\n`);
}

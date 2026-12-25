#!/usr/bin/env node

import { execFile, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createHash, randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  readResponseBytesWithinLimit,
  readResponseJsonWithinLimit,
  readResponseTextWithinLimit,
  withHttpOperationDeadline
} from "./http-response.mjs";
import { savedReportRetainsScreenshot } from "./smoke-deployed-scanner-report.mjs";
import { REPORT_PDF_MAX_BYTES } from "../lib/report-pdf-limits.ts";
import { PDF_RENDERER_VERSION_V3 } from "../lib/v3/pdf-renderer-version.ts";
import { pdfPageCount, pdfText, pdfTextIncludes } from "./pdf-text-lib.mjs";
import { assertReportExportAcceptance, PDF_EXPORT_WITNESSES } from "./report-export-acceptance.mjs";
import { startSmokeR2Server } from "./smoke-r2-server.mjs";

const execFileAsync = promisify(execFile);
const dockerBin = process.env.DOCKER_BIN || "docker";
const image = process.env.DOCKER_SMOKE_IMAGE || "site-behavior-lab:smoke";
const token = process.env.DOCKER_SMOKE_SCAN_ACCESS_TOKEN || "docker-smoke-token";
const skipBuild = /^(1|true|yes|on)$/i.test(process.env.DOCKER_SMOKE_SKIP_BUILD || "");
const publicR2Smoke = /^(1|true|yes|on)$/i.test(process.env.DOCKER_SMOKE_PUBLIC_R2 || "");
const healthRequestTimeoutMs = 10_000;
const healthResponseMaxBytes = 256 * 1024;
// Declared here, with the other module constants, because the top-level await
// below calls into functions that read it. A const declared further down the
// file is still in its temporal dead zone at that point: the function
// declaration hoists, the binding does not, and the smoke died on exactly that.
const printableRouteMaxBytes = 8 * 1024 * 1024;
// The renderer's own ceiling, imported rather than restated: the route refuses
// anything larger, so a response above it is a contract violation and not a big
// report. lib/report-pdf-limits.ts exists so this file can have the number
// without loading Playwright.
const reportPdfMaxBytes = REPORT_PDF_MAX_BYTES;
// The sentence the findings board prints when no corpus was available. Up here
// with the other module constants for the same reason the ceiling above is: the
// top-level await below reaches the function that reads it, and a const
// declared further down is still in its temporal dead zone at that point. The
// smoke has died on exactly that before, and `node --check` cannot see it.
const CORPUS_UNAVAILABLE_SENTENCE =
  "severity reflects fixed reference thresholds, not measured population percentiles";
// Playwright's version-pinned default Docker seccomp profile plus the user-
// namespace syscalls Chromium's sandbox needs. Keep it in lockstep with the
// Playwright image/package pin rather than removing syscall filtering or
// disabling Chromium's own sandbox.
const seccompProfile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "playwright-seccomp-profile.json");

const runningContainers = new Set();
let smokeR2 = null;

let pendingLaunch;
let activeChild;
let shutdown;
const removals = new Map();

function diagnostic(error) {
  const text = error instanceof Error ? error.stack || error.message : String(error);
  return text.replaceAll(token, "[redacted]");
}

async function cleanUp() {
  await pendingLaunch?.catch(() => {});
  try {
    for (const containerId of runningContainers) await stopScannerContainer(containerId);
  } finally {
    await smokeR2?.close();
  }
}

function terminate(code, error) {
  if (shutdown) return;
  if (error) console.error(diagnostic(error));
  activeChild?.kill("SIGTERM");
  shutdown = cleanUp().catch(cause => console.error(diagnostic(cause))).finally(() => process.exit(code));
}

if (import.meta.main) {
  process.on("SIGINT", () => terminate(130));
  process.on("SIGTERM", () => terminate(143));
  process.on("uncaughtException", error => terminate(1, error));
  process.on("unhandledRejection", error => terminate(1, error));
  try {
    await assertDockerAvailable();
    if (!skipBuild) await buildLocalImage();
    if (!publicR2Smoke) console.log("SKIP public R2 smoke (set DOCKER_SMOKE_PUBLIC_R2=1 to include it)");
    await runFilesystemImageSmoke();
    if (publicR2Smoke) await runPublicR2ImageSmoke();
  } catch (error) {
    if (!shutdown) {
      console.error(diagnostic(error));
      process.exitCode = 1;
    }
  } finally {
    if (!shutdown) await cleanUp();
  }
}

async function buildLocalImage() {
  const { stdout } = await execFileAsync("git", ["rev-parse", "HEAD"]);
  const buildCommit = stdout.trim().toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(buildCommit)) throw new Error("Could not identify the Docker smoke source revision.");
  const status = await execFileAsync("git", ["status", "--porcelain=v1", "--untracked-files=all"]);
  if (status.stdout) throw new Error("Local changes would mislabel the smoke image. Commit or set them aside before building.");
  const proof = await execFileAsync(process.execPath, [path.resolve("scripts", "measurement-candidate-build-proof.mjs")]);
  // Build from the named Git tree. Ignored files and edits during the build
  // must not inherit the commit's provenance.
  const scratch = await mkdtemp(path.join(tmpdir(), "sbl-image-"));
  try {
    const input = path.join(scratch, "source.tar");
    await execFileAsync("git", ["archive", "--format=tar", "--output", input, buildCommit]);
    const archive = await open(input, "r");
    try {
      await run(dockerBin, ["build", "--build-arg", `SITE_BEHAVIOR_LAB_BUILD_COMMIT=${buildCommit}`,
        "--build-arg", `SITE_BEHAVIOR_LAB_VERIFIED_MEASUREMENT_CANDIDATE_PROOF=${proof.stdout.trim()}`,
        "-t", image, "-"], {}, archive.fd);
    } finally {
      await archive.close();
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

async function runFilesystemImageSmoke() {
  const scanner = await startScannerContainer([
    // This label is in the redaction allowlist; an invented suffix would be
    // generalized and make the smoke test its own source of invalid metadata.
    "SITE_BEHAVIOR_LAB_SCANNER_EGRESS=docker-smoke",
    "SITE_BEHAVIOR_LAB_CHROMIUM_SANDBOX=1"
  ]);
  try {
    assertSandboxEnabled(scanner.health);
    if (scanner.health.storage !== "filesystem") {
      throw new Error("Default Docker smoke did not retain the filesystem report lane.");
    }
    await run("node", ["scripts/smoke-test.mjs"], {
      BASE_URL: scanner.baseUrl,
      SMOKE_SCAN_ACCESS_TOKEN: token
    });
    console.log(`Docker filesystem/v3 smoke passed for ${image} at ${scanner.baseUrl}.`);
  } catch (error) {
    await printScannerLogs(scanner.containerId);
    throw error;
  } finally {
    await stopScannerContainer(scanner.containerId);
  }
}

async function runPublicR2ImageSmoke() {
  const bucket = "site-behavior-lab-smoke";
  smokeR2 = await startSmokeR2Server({ bucket, host: await dockerR2BindHost() });
  const scanner = await startScannerContainer(
    [
      "SITE_BEHAVIOR_LAB_SCANNER_EGRESS=docker-smoke",
      "SITE_BEHAVIOR_LAB_SCANNER_EGRESS_REGION=docker-smoke",
      "SITE_BEHAVIOR_LAB_CHROMIUM_SANDBOX=1",
      "SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION=1",
      "SITE_BEHAVIOR_LAB_PUBLIC_R2_REPORTS=1",
      "SITE_BEHAVIOR_LAB_REPORT_STORE_BACKEND=r2",
      `SITE_BEHAVIOR_LAB_R2_BUCKET=${bucket}`,
      `SITE_BEHAVIOR_LAB_R2_ENDPOINT=http://host.docker.internal:${smokeR2.port}`,
      "SITE_BEHAVIOR_LAB_R2_ACCESS_KEY_ID=smoke-access-key",
      "SITE_BEHAVIOR_LAB_R2_SECRET_ACCESS_KEY=smoke-secret-key",
      "SITE_BEHAVIOR_LAB_R2_PREFIX=reports/"
    ],
    true
  );
  try {
    assertSandboxEnabled(scanner.health);
    if (
      scanner.health.storage !== "r2" ||
      scanner.health.checks?.reportStore?.kind !== "r2" ||
      scanner.health.checks?.reportStore?.configuredPath !== true ||
      scanner.health.checks?.publicR2Reports?.status !== "enabled" ||
      scanner.health.checks?.consentVerification !== "enabled"
    ) {
      throw new Error("Docker health did not confirm the production R2 posture.");
    }
    await run("node", ["scripts/smoke-deployed-scanner.mjs"], {
      SCAN_BASE_URL: scanner.baseUrl,
      SMOKE_SCAN_ACCESS_TOKEN: token,
      SMOKE_EXPECTED_STORAGE: "r2"
    });
    assertPublicR2V3Bundles(smokeR2.snapshot());
    await assertPrintableReportRoute(scanner.baseUrl);
    await assertV3RuntimeEndpoints(scanner.baseUrl, smokeR2);
    await execFileAsync(process.execPath, [path.resolve("node_modules/typescript/bin/tsc"), "-p", "tsconfig.test.json"]);
    await assertInvestigationLauncher(scanner.baseUrl, token);
    console.log(`Docker public-v3/R2 smoke passed for ${image} at ${scanner.baseUrl}.`);
  } catch (error) {
    await printScannerLogs(scanner.containerId);
    throw error;
  } finally {
    await stopScannerContainer(scanner.containerId);
  }
}

// Exercise the bundled launch path. A recorded refusal is a valid capture.
// This is not a test of the destination's availability or privacy practices.
export async function assertInvestigationLauncher(baseUrl, token, request = fetch) {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(baseUrl) || !token?.trim()) throw new Error("Expected an authenticated local scanner.");
  const load = createRequire(import.meta.url);
  const { buildV3ScanHeaders } = load("../.unit-test-dist/lib/v3/client-urls.js");
  const { readStream } = load("../.unit-test-dist/lib/v3/online/frames.js");
  const { ONLINE_VERSION } = load("../.unit-test-dist/lib/v3/online/protocol.js");
  const intent = {
    version: ONLINE_VERSION, origin: "https://sitebehavior.org", authorized: true,
    requestId: randomBytes(16).toString("hex"), choices: false, markers: false, repeat: false
  };
  const response = await request(baseUrl + "/api/v3/investigate", {
    method: "POST", redirect: "error", credentials: "omit", signal: AbortSignal.timeout(90_000),
    headers: buildV3ScanHeaders({ accessToken: token }),
    body: JSON.stringify(intent)
  });
  if (response.status !== 200 || !response.body ||
      response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/x-ndjson") {
    await response.body?.cancel();
    throw new Error(`No investigation stream (HTTP ${response.status}).`);
  }
  const stream = readStream(intent, () => {});
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) throw new Error("Investigation ended before the first capture.");
      stream.onChunk(value);
      if (stream.interrupted()?.evidence.discovery.length) return;
    }
  } finally {
    await reader.cancel();
  }
}

async function dockerR2BindHost() {
  // Docker Desktop forwards host.docker.internal to the host loopback. Native
  // Linux instead reaches the host through the default bridge gateway, so bind
  // only that interface rather than exposing the unauthenticated fixture on
  // every runner interface.
  if (process.platform !== "linux") return "127.0.0.1";
  const { stdout } = await execFileAsync(dockerBin, [
    "network",
    "inspect",
    "bridge",
    "--format",
    "{{(index .IPAM.Config 0).Gateway}}"
  ]);
  const gateway = stdout.trim();
  if (!net.isIPv4(gateway) || gateway === "0.0.0.0") {
    throw new Error(`Docker default bridge did not expose one narrow IPv4 gateway: ${JSON.stringify(gateway)}.`);
  }
  return gateway;
}

async function startScannerContainer(environment, addHostGateway = false) {
  const port = await freePort();
  const args = [
    "run",
    "--init",
    "--ipc=host",
    "--security-opt",
    `seccomp=${seccompProfile}`,
    "-d",
    "-p",
    `127.0.0.1:${port}:3000`
  ];
  if (addHostGateway) args.push("--add-host", "host.docker.internal:host-gateway");
  args.push("-e", "SITE_BEHAVIOR_LAB_SCAN_ACCESS_TOKEN");
  for (const value of environment) args.push("-e", value);
  args.push(image);

  if (shutdown) throw new Error("Smoke stopped before container launch.");
  pendingLaunch = execFileAsync(dockerBin, args, {
    env: { ...process.env, SITE_BEHAVIOR_LAB_SCAN_ACCESS_TOKEN: token }, timeout: 120_000
  }).then(({ stdout }) => {
    const id = stdout.trim();
    if (!/^[0-9a-f]{12,64}$/.test(id)) throw new Error("Docker did not return a container id.");
    runningContainers.add(id);
    return id;
  });
  const containerId = await pendingLaunch;
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    return { containerId, baseUrl, health: await waitForHealth(baseUrl) };
  } catch (error) {
    await printScannerLogs(containerId);
    throw error;
  }
}

async function stopScannerContainer(containerId) {
  if (!runningContainers.has(containerId)) return;
  if (removals.has(containerId)) return removals.get(containerId);
  const removal = execFileAsync(dockerBin, ["rm", "-f", containerId], { timeout: 30_000 })
    .then(() => runningContainers.delete(containerId))
    .finally(() => removals.delete(containerId));
  removals.set(containerId, removal);
  return removal;
}

async function printScannerLogs(containerId) {
  const result = await execFileAsync(dockerBin, ["logs", "--tail", "200", containerId], { timeout: 10_000 }).catch(() => null);
  if (!result) return;
  const output = `${result.stdout}${result.stderr}`.trim();
  if (output) console.error(`Scanner container logs (${containerId.slice(0, 12)}):\n${diagnostic(output)}`);
}

/**
 * The historical printable route and PDF export, rendered by the real
 * container against a committed report from public/reports/.
 *
 * Everything else that covers this route reads source text or drives a
 * hand-written fixture, so the route could throw at runtime, or ReportRenderer's
 * printComplete path could regress, with every gate still green. Running it
 * against a committed historical report proves historical permalinks, exact
 * wire-digest receipts, and PDF export stay intact after moving live scanning
 * to v3.
 */
function historicalReportExpectedRequestRows(report) {
  if (report?.reportType === "comparison") {
    const baseline = report.baseline?.evidence?.requests ?? report.baseline?.requests;
    const variant = report.variant?.evidence?.requests ?? report.variant?.requests;
    if (Array.isArray(baseline) && Array.isArray(variant)) {
      return baseline.length + variant.length;
    }
    return null;
  }
  const single = report?.run?.evidence?.requests ?? report?.requests;
  return Array.isArray(single) ? single.length : null;
}

export async function assertPrintableReportRoute(baseUrl) {
  const reportId = PDF_EXPORT_WITNESSES[0]?.id;
  if (!reportId) {
    throw new Error("Printable-route smoke found no committed historical witness to render.");
  }
  const reportPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
    "public",
    "reports",
    `${reportId}.json`
  );
  const wire = readFileSync(reportPath, "utf8");
  const report = JSON.parse(wire);
  const expectedRequestRows = historicalReportExpectedRequestRows(report);
  if (
    !Number.isSafeInteger(expectedRequestRows) ||
    expectedRequestRows < 1
  ) {
    throw new Error(
      `Printable-route smoke report records an invalid request count: ${String(expectedRequestRows)}.`
    );
  }

  // Bounded in time as well as bytes: a container that returns headers and
  // then stalls its body would otherwise hang CI rather than fail it.
  const html = await withHttpOperationDeadline(
    { timeoutMs: 30_000, label: "printable report route" },
    async (signal) => {
      const response = await fetch(`${baseUrl}/reports/${reportId}/print`, {
        headers: { accept: "text/html" },
        redirect: "manual",
        signal
      });
      if (response.status !== 200) {
        throw new Error(`Printable report route answered ${response.status}; expected 200.`);
      }
      return readResponseTextWithinLimit(response, {
        maxBytes: printableRouteMaxBytes,
        label: "printable report route"
      });
    }
  );

  // Present because the page is the complete rendering.
  for (const [needle, why] of [
    ["print-evidence-footer", "the printed evidence footer"],
    ["Exact evidence bytes", "the wire digest sentence"],
    ["A study has been recorded for pixel-events", "the committed pilot with no publishable accuracy rate"],
    ["Approved use", "the approved use boundary"],
    ["app-footer-caveat", "the standing scope caveat"],
    ["request-evidence", "the request log the interactive route defers"]
  ]) {
    if (!html.includes(needle)) {
      throw new Error(`Printable report route did not render ${why} (${needle}).`);
    }
  }

  // Absent because the whole point is that it does NOT defer its evidence.
  if (html.includes("report-evidence-loader")) {
    throw new Error("Printable report route rendered the lazy evidence prompt instead of the evidence.");
  }
  if (!/<meta[^>]+name="robots"[^>]+noindex/i.test(html)) {
    throw new Error("Printable report route is missing its noindex robots directive.");
  }

  // Count every request-table body across rendered arms. The report's retained
  // request count is the completeness contract: a route that rendered a
  // truncated table would silently drop printable evidence.
  const renderedRows = renderedRequestRowCount(html);
  if (renderedRows !== expectedRequestRows) {
    throw new Error(
      `Printable report route rendered ${renderedRows} request rows; ` +
        `the committed report records ${expectedRequestRows}.`
    );
  }
  console.log(`Printable report route rendered all ${renderedRows} request rows for historical report ${reportId}.`);

  await assertReportPdfRoute(baseUrl, reportId, wire, expectedRequestRows);
}

/**
 * The PDF export, rendered by the real container.
 *
 * "200, application/pdf, non-zero bytes" is satisfied by a two-page summary
 * that dropped every request row, which is precisely the regression the
 * printable route exists to prevent. So this reads the text back out of the
 * document and checks the evidence is in it. It runs against the same report
 * the printable check just validated, so a disagreement between the two is a
 * disagreement about the SAME page rather than about which page was rendered.
 */
async function assertReportPdfRoute(baseUrl, reportId, wire, expectedRequestRows) {
  const { bytes, disposition } = await withHttpOperationDeadline(
    { timeoutMs: 120_000, label: "report PDF route" },
    async (signal) => {
      const response = await fetch(`${baseUrl}/api/reports/${reportId}/pdf`, {
        headers: { accept: "application/pdf" },
        redirect: "manual",
        signal
      });
      if (response.status !== 200) {
        throw new Error(`Report PDF route answered ${response.status}; expected 200.`);
      }
      const contentType = response.headers.get("content-type") ?? "";
      if (!contentType.startsWith("application/pdf")) {
        throw new Error(`Report PDF route served content-type ${contentType || "(none)"}.`);
      }
      return {
        disposition: response.headers.get("content-disposition") ?? "",
        bytes: await readResponseBytesWithinLimit(response, {
          maxBytes: reportPdfMaxBytes,
          label: "report PDF route"
        })
      };
    }
  );

  // `inline`, so the tab the control opens shows the document in the browser's
  // PDF viewer rather than going blank while a file lands in a downloads
  // folder. The naming requirement below is unchanged and still matters: a
  // reader who saves from that viewer must end up with a file named after the
  // report, not "pdf" or the bare route segment.
  if (!/^inline;\s*filename="[^"]+\.pdf"$/.test(disposition)) {
    throw new Error(`Report PDF route sent an unusable content-disposition: ${disposition || "(none)"}.`);
  }
  if (!disposition.includes(reportId)) {
    throw new Error(`Report PDF filename does not name the report: ${disposition}.`);
  }

  const pages = pdfPageCount(bytes);
  const text = pdfText(bytes);
  const undecodable = (text.match(/�/g) ?? []).length;
  if (undecodable > 0) {
    throw new Error(`Report PDF contained ${undecodable} glyphs this reader could not decode.`);
  }

  // The printed exhibit must carry the digest of the exact bytes it was made
  // from. Recomputed here from the stored wire rather than read off the page,
  // so a report rendered from the wrong bytes cannot satisfy it.
  const wireSha256 = createHash("sha256").update(wire).digest("hex");
  if (!text.includes(wireSha256)) {
    throw new Error(`Report PDF does not carry the wire digest ${wireSha256} of the report it renders.`);
  }

  for (const [phrase, why] of [
    ["Approved use", "the approved use boundary"],
    ["Exact evidence bytes", "the wire digest sentence"],
    ["A study has been recorded for pixel-events", "the committed pilot with no publishable accuracy rate"],
    ["This print is a rendering, not the evidence", "the standing rendering caveat"],
    ["Evidence receipt", "the evidence receipt"]
  ]) {
    if (!pdfTextIncludes(text, phrase)) {
      throw new Error(`Report PDF is missing ${why} ("${phrase}").`);
    }
  }

  // This witness comes from the committed archive and has no expiry.
  const committedPointer = pdfTextIncludes(text, "Verify independently");
  const sharePointer = pdfTextIncludes(text, "This report is a time-limited share");
  if (!committedPointer || sharePointer) {
    throw new Error(`Report PDF ${reportId} must identify only the committed, independently verifiable source.`);
  }
  if (pdfTextIncludes(text, CORPUS_UNAVAILABLE_SENTENCE)) {
    throw new Error(`Report PDF ${reportId} could not use the committed corpus statistics.`);
  }

  // The request table's own header row, as one contiguous run. This is what
  // makes the check bite on a one-row report: a summary-only regression renders
  // no request table at all, and the URL tally below cannot tell that apart
  // from a small report. Asserted as a run rather than column by column because
  // "URL" and "Type" also occur in prose.
  //
  // Starts at Status, not Time: report-tables.tsx renders an optional Phase
  // column between them for phase-tagged evidence, which every v2 report has
  // and the v1 corpus does not. Compared case-insensitively because the
  // uppercase is a CSS text-transform, and a cosmetic style change must not
  // fail a completeness check.
  const requestTableHeader = "status type domain provenance url";
  if (!pdfTextIncludes(text.toLowerCase(), requestTableHeader)) {
    throw new Error(`Report PDF did not render the request table header (${requestTableHeader}).`);
  }

  // A LOWER BOUND, not the HTML check's exact row count. Every recorded request
  // renders its URL, so the document must carry at least that many, but the
  // tally is document-wide and the footer's own links match the same pattern.
  // Exact counting would need the request table's page-space extent, which this
  // reader does not model; the column headings above carry the sharp half.
  const renderedUrls = (text.match(/https?:\/\//g) ?? []).length;
  if (renderedUrls < expectedRequestRows) {
    throw new Error(
      `Report PDF rendered ${renderedUrls} URLs across ${pages} pages; ` +
        `the stored report records ${expectedRequestRows} requests, so rows were dropped.`
    );
  }

  await assertReportExportAcceptance(baseUrl);

  console.log(
    `Report PDF route rendered ${pages} pages carrying ${renderedUrls} URLs, the request table ` +
      `and the wire digest for ${reportId}.`
  );
}

function renderedRequestRowCount(html) {
  const tablePattern = /<div\b[^>]*class="[^"]*\brequest-table\b[^"]*"[^>]*>/gi;
  let totalRows = 0;
  let tablesFound = 0;
  let match;
  while ((match = tablePattern.exec(html)) !== null) {
    tablesFound += 1;
    const bodyStart = html.indexOf("<tbody", match.index);
    const bodyOpenEnd = bodyStart < 0 ? -1 : html.indexOf(">", bodyStart);
    const bodyEnd = bodyOpenEnd < 0 ? -1 : html.indexOf("</tbody>", bodyOpenEnd + 1);
    if (bodyStart < 0 || bodyOpenEnd < 0 || bodyEnd < 0) {
      throw new Error("Printable report route rendered an incomplete request table body.");
    }
    totalRows += (html.slice(bodyOpenEnd + 1, bodyEnd).match(/<tr\b/gi) ?? []).length;
  }
  if (tablesFound === 0) {
    throw new Error("Printable report route did not render the request table.");
  }
  return totalRows;
}

function assertSandboxEnabled(health) {
  if (health.checks?.chromiumSandbox !== "enabled") {
    throw new Error("Docker health did not confirm that the Chromium sandbox is enabled.");
  }
}

async function assertV3RuntimeEndpoints(baseUrl, r2Fixture) {
  const stats = await withHttpOperationDeadline(
    { timeoutMs: 10_000, label: "v3 corpus stats" },
    async (signal) => {
      const response = await fetch(`${baseUrl}/api/v3/corpus?view=stats`, { signal });
      if (response.status !== 200) throw new Error(`GET /api/v3/corpus?view=stats answered ${response.status}.`);
      return readResponseJsonWithinLimit(response, { maxBytes: 1024 * 1024, label: "v3 corpus stats" });
    }
  );
  if (
    !stats?.ok ||
    !stats?.stats ||
    !Number.isSafeInteger(stats.stats.distinctSites) ||
    stats.stats.distinctSites < 1
  ) {
    throw new Error("v3 corpus stats did not hydrate committed seed reports on cold start.");
  }

  const list = await withHttpOperationDeadline(
    { timeoutMs: 10_000, label: "v3 corpus list" },
    async (signal) => {
      const response = await fetch(`${baseUrl}/api/v3/corpus?limit=1`, { signal });
      if (response.status !== 200) throw new Error(`GET /api/v3/corpus?limit=1 answered ${response.status}.`);
      return readResponseJsonWithinLimit(response, { maxBytes: 1024 * 1024, label: "v3 corpus list" });
    }
  );
  const reportId = list?.items?.[0]?.reportId;
  if (typeof reportId !== "string" || !/^\d{8}-[a-f0-9]{16,64}$/.test(reportId)) {
    throw new Error("v3 corpus list returned no valid seeded reportId.");
  }

  // Must finish quickly (proving R2 404 misses do not stall for 30s on undici).
  const started = Date.now();
  const report = await withHttpOperationDeadline(
    { timeoutMs: 10_000, label: `v3 report JSON ${reportId}` },
    async (signal) => {
      const response = await fetch(`${baseUrl}/api/v3/reports/${reportId}`, { signal });
      if (response.status !== 200) throw new Error(`GET /api/v3/reports/${reportId} answered ${response.status}.`);
      return readResponseJsonWithinLimit(response, { maxBytes: 16 * 1024 * 1024, label: `v3 report JSON ${reportId}` });
    }
  );
  if (report?.schemaVersion !== 3 || report?.reportId !== reportId) {
    throw new Error(`v3 report JSON ${reportId} failed schemaVersion/reportId check.`);
  }
  const elapsedMs = Date.now() - started;
  if (elapsedMs > 8_000) {
    throw new Error(`v3 report JSON ${reportId} took ${elapsedMs}ms (expected < 8000ms).`);
  }

  const pdfBytes = await withHttpOperationDeadline(
    { timeoutMs: 45_000, label: `v3 report PDF ${reportId}` },
    async (signal) => {
      const response = await fetch(`${baseUrl}/api/v3/reports/${reportId}/pdf`, {
        headers: { accept: "application/pdf" },
        signal
      });
      if (response.status !== 200) {
        throw new Error(`GET /api/v3/reports/${reportId}/pdf answered ${response.status}.`);
      }
      const ct = (response.headers.get("content-type") || "").toLowerCase();
      if (!ct.includes("application/pdf")) {
        throw new Error(`v3 report PDF returned unexpected content-type: ${ct}`);
      }
      return readResponseBytesWithinLimit(response, { maxBytes: reportPdfMaxBytes, label: `v3 report PDF ${reportId}` });
    }
  );
  if (
    pdfBytes.byteLength < 5 ||
    pdfBytes[0] !== 0x25 ||
    pdfBytes[1] !== 0x50 ||
    pdfBytes[2] !== 0x44 ||
    pdfBytes[3] !== 0x46 ||
    pdfBytes[4] !== 0x2d
  ) {
    throw new Error(`v3 report PDF ${reportId} did not start with %PDF- magic bytes.`);
  }

  await assertSeededPdfCache(r2Fixture, reportId, pdfBytes);

  console.log(
    `Docker v3 runtime endpoints passed (${stats.stats.distinctSites} seeded sites, seeded JSON ${elapsedMs}ms, seeded PDF ${pdfBytes.byteLength} B).`
  );
}

export async function assertSeededPdfCache(r2Fixture, reportId, pdfBytes) {
  // The cache key binds the stored report, which may differ from the public JSON.
  const manifest = JSON.parse(readFileSync("public/v3/manifest.json", "utf8"));
  const digest = manifest.reports.find((entry) => entry.reportId === reportId)?.reportDigest;
  if (typeof digest !== "string" || !/^[a-f0-9]{64}$/.test(digest)) {
    throw new Error("Expected a permanent report with a stored digest in the seed manifest.");
  }
  const key = `v3/pdfs/${PDF_RENDERER_VERSION_V3}/${reportId}-${digest}.pdf`;
  // The renderer returns the download while its bounded R2 write is in flight.
  const cached = await withHttpOperationDeadline(
    { timeoutMs: 15_000, label: "Seeded report PDF cache write" },
    (signal) => r2Fixture.waitForObject(key, signal)
  );
  if (!cached.equals(pdfBytes)) throw new Error("Cached PDF bytes differ from the download.");
  if (r2Fixture.snapshot().some((object) => object.key.startsWith("v3/pdfs/") && object.key !== key)) {
    throw new Error("Unexpected additional PDF cached during the R2 smoke.");
  }
}

function assertPublicR2V3Bundles(objects) {
  const reports = objects.filter(({ key }) => /^v3\/reports\/[0-9]{8}-[0-9a-f]{16,64}\.json$/.test(key));
  if (reports.length < 2) {
    throw new Error("Public-v3/R2 Docker smoke did not persist both single and Shields comparison v3 reports.");
  }
  const pdfs = objects.filter(({ key }) => key.startsWith("v3/pdfs/"));
  if (pdfs.length > 0) {
    throw new Error(
      `Public-v3/R2 Docker smoke unexpectedly cached PDF(s) for finite-expiry scans in R2: ${pdfs.map((p) => p.key).join(", ")}.`
    );
  }
  for (const object of reports) {
    const report = JSON.parse(object.body);
    if (report.schemaVersion !== 3 || savedReportRetainsScreenshot(report)) {
      throw new Error(`R2 smoke object ${object.key} was not a screenshot-free ScanReportV3.`);
    }
    if (
      report.leadArm?.keystrokes?.fieldsTyped === 0 &&
      report.leadArm?.probes?.keystrokes?.status === "complete"
    ) {
      throw new Error(`R2 smoke object ${object.key} marked probes.keystrokes complete despite 0 fields typed.`);
    }
    if (!report.provenance?.engineVersions?.adblockRust) {
      throw new Error(`R2 smoke object ${object.key} is missing v3 provenance engineVersions.adblockRust.`);
    }
  }
}

async function assertDockerAvailable() {
  try {
    await run(dockerBin, ["version"]);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      throw new Error("Docker is required for this smoke test. Install Docker or set DOCKER_BIN to the Docker CLI path.");
    }
    throw error;
  }
}

function run(command, args, env = {}, stdin = "inherit") {
  return new Promise((resolve, reject) => {
    if (shutdown) return reject(new Error("Smoke stopped before child process launch."));
    const child = spawn(command, args, {
      env: { ...process.env, ...env },
      stdio: [stdin, "inherit", "inherit"]
    });
    activeChild = child;
    child.once("close", () => { if (activeChild === child) activeChild = undefined; });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`${command} ${args[0]} exited with ${code}`));
      }
    });
  });
}

async function waitForHealth(baseUrl) {
  const deadline = Date.now() + 90_000;
  let lastError = "";

  while (Date.now() < deadline) {
    try {
      const timeoutMs = Math.max(1, Math.min(healthRequestTimeoutMs, deadline - Date.now()));
      const { response, health } = await withHttpOperationDeadline(
        { timeoutMs, label: "Docker scanner health" },
        async (signal) => {
          const response = await fetch(`${baseUrl}/api/health`, {
            cache: "no-store",
            redirect: "error",
            signal
          });
          const health = await readResponseJsonWithinLimit(response, {
            maxBytes: healthResponseMaxBytes,
            label: "Docker scanner health"
          });
          return { response, health };
        }
      );
      if (response.ok && health.ok === true) return health;
      lastError = `health returned ${response.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await sleep(1_500);
  }

  throw new Error(`Docker container did not become healthy: ${lastError}`);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => {
        if (!address || typeof address === "string") {
          reject(new Error("Could not allocate a smoke-test port."));
        } else {
          resolve(address.port);
        }
      });
    });
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

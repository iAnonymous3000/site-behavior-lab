/**
 * Top-level Site Behavior Lab v3 scanner orchestrator.
 *
 * - Validates target URL through the live fail-closed Verus IP safety kernel
 * - Uses connect-time DNS-pinning `PublicScanProxy` for public scans
 * - Executes lead arm + requested comparison arms CONCURRENTLY in isolated
 *   BrowserContexts sharing immutable CNAME & privacy-policy caches (~2× faster!)
 * - Applies strict persistence-boundary redaction and structural validation
 *   before returning a clean `ScanReportV3`
 */

import { randomBytes } from "node:crypto";
import net from "node:net";
import { chromium, type Browser } from "playwright";
import { adblockListMeta, checkAdblockDetailed, getDetailedAdblockEngine } from "../../adblock-engine";
import { browserProcessEnvironment } from "../../browser-process-env";
import { chromiumSandboxEnabled } from "../../chromium-sandbox";
import { partyKey } from "../../domain-utils";
import { NODE_ADBLOCK_ENGINE_VERSION, NODE_PLAYWRIGHT_VERSION } from "../../legacy-methodology";
import {
  startPublicScanProxy,
  type AllowedLoopbackTarget,
  type PublicScanProxy
} from "../../public-scan-proxy";
import { normalizeHostname } from "../../ip-safety";
import { PublicScanError } from "../../public-errors";
import { scannerEgressRegion } from "../../scanner-egress";
import { assertPublicHttpUrl, normalizeUrl } from "../../url-safety";
import { distinctV3ComparisonAxes } from "../comparison-limits";
import { GLOBAL_ENTITY_CATALOG_V3_STATS } from "../entity-catalog";
import { assertNoUnredactedSecretsV3, redactScanReportV3 } from "../redaction";
import {
  SCAN_REPORT_V3_SCHEMA_VERSION,
  validateScanReportV3,
  type ArmConditionsV3,
  type ComparisonAxisV3,
  type ConsentModeV3,
  type ScanDeviceV3,
  type ScanReportV3,
  type ShieldsModeV3
} from "../schema";
import type { CnameResolverFnV3 } from "../probes/cname-probe";
import { V3_ARM_DEADLINE_MS } from "./arm-deadline";
import { runScanArmV3, type SharedArmCachesV3 } from "./run-arm";
import { buildComparisonDeltaV3, buildReportHighlightsV3, canCompareArmsV3 } from "./summary";

// The beacon endpoint and encoded typing rules changed together. A diff
// across this boundary cannot attribute changed detections to the site.
export const SCANNER_V3_VERSION = "sbl-v3.5.0";

export type ScanRequestV3 = {
  url: string;
  device?: ScanDeviceV3;
  gpcEnabled?: boolean;
  shieldsMode?: ShieldsModeV3;
  consentMode?: ConsentModeV3;
  scrollCheck?: boolean;
  activeInputProbe?: boolean;
  policyCheck?: boolean;
  /** Optional comparison arms executed concurrently alongside the lead arm. */
  comparisons?: readonly ComparisonAxisV3[];
  locale?: string;
  timezone?: string;
  egressRegion?: string;
  acquisition?: "live-api" | "cli" | "ci-corpus" | "watch";
};

export type ScanSiteV3Deps = {
  browser?: Browser;
  /** Optional override for the adblock engine (null simulates engine load failure). */
  adblockEngine?: Parameters<typeof checkAdblockDetailed>[0] | null;
  /** Explicit test-only escape hatch for scanning local 127.0.0.1 fixture servers without a proxy. */
  allowLoopbackFixture?: boolean;
  /**
   * CLI `--allow-loopback` option: keeps URL validation and the DNS-pinning proxy
   * enabled while allowing ONLY the target URL's own loopback host and port.
   */
  allowTargetLoopback?: boolean;
  resolveCnameChain?: CnameResolverFnV3;
  navigationTimeoutMs?: number;
  passiveDwellMs?: number;
  scrollDwellMs?: number;
  inputDwellMs?: number;
  armDeadlineMs?: number;
  scanDeadlineMs?: number;
  maxRequests?: number;
  signal?: AbortSignal;
};

/**
 * Whole-scan server deadlines: 10 seconds less than the client's deadlines
 * (`lib/v3/client-scan.ts`: 180s without comparisons, 300s with comparisons).
 */
export const V3_SINGLE_SCAN_DEADLINE_MS = 170_000;
export const V3_COMPARISON_SCAN_DEADLINE_MS = 290_000;

/**
 * What a client is told when the whole-scan deadline ends a scan. It names
 * neither the page nor the scanner, because the deadline can expire in either
 * one's time, so it declares no failure cause either.
 */
export const V3_SCAN_TIMEOUT_MESSAGE = "Scan timed out before completing.";

export function resolveWholeScanDeadlineMsV3(comparisonsCount: number): number {
  return comparisonsCount > 0 ? V3_COMPARISON_SCAN_DEADLINE_MS : V3_SINGLE_SCAN_DEADLINE_MS;
}

const MAX_CONCURRENT_ARMS_PER_SCAN = 3;
const SHARED_BROWSER_IDLE_SHUTDOWN_MS = 90_000;
const MAX_SHARED_BROWSER_ACQUIRE_ATTEMPTS = 2;

let sharedBrowserPromise: Promise<Browser> | null = null;
let sharedBrowserIdleTimer: ReturnType<typeof setTimeout> | null = null;
let activeScansV3 = 0;
const sharedBrowserDevtoolsPorts = new WeakMap<Browser, number>();
const sharedBrowserLaunchPromises = new WeakMap<Browser, Promise<Browser>>();
let sharedBrowserShutdown = new AbortController();
let sharedBrowserClose = Promise.resolve();

function reserveLoopbackPort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      server.close((err) => {
        if (err) reject(err);
        else if (port <= 0) reject(new Error("Could not reserve a loopback DevTools port."));
        else resolve(port);
      });
    });
  });
}

function scheduleSharedBrowserIdleShutdown(): void {
  if (sharedBrowserIdleTimer) clearTimeout(sharedBrowserIdleTimer);
  sharedBrowserIdleTimer = setTimeout(() => {
    sharedBrowserIdleTimer = null;
    if (activeScansV3 > 0) return;
    void closeSharedBrowserV3();
  }, SHARED_BROWSER_IDLE_SHUTDOWN_MS);
  sharedBrowserIdleTimer.unref?.();
}

function invalidateSharedBrowser(launch: Promise<Browser>): void {
  if (sharedBrowserPromise === launch) sharedBrowserPromise = null;
}

function launchSharedBrowser(): Promise<Browser> {
  const shutdown = sharedBrowserShutdown.signal;
  const launch: Promise<Browser> = (async () => {
    const devtoolsPort = await reserveLoopbackPort();
    shutdown.throwIfAborted();
    const browser = await chromium.launch({
      headless: true,
      chromiumSandbox: chromiumSandboxEnabled(),
      env: browserProcessEnvironment(),
      args: [
        "--disable-background-networking",
        "--disable-sync",
        "--metrics-recording-only",
        // Block non-proxied WebRTC UDP ICE/STUN so scanned pages cannot probe
        // RFC1918/loopback/internal container addresses outside PublicScanProxy.
        "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
        `--remote-debugging-port=${devtoolsPort}`
      ]
    });
    sharedBrowserDevtoolsPorts.set(browser, devtoolsPort);
    browser.once("disconnected", () => invalidateSharedBrowser(launch));
    return browser;
  })();
  // All waiters may have cancelled before Chromium reports a launch failure.
  launch.catch(() => invalidateSharedBrowser(launch));
  return launch;
}

function assertScanActive(signal: AbortSignal, deadlineAtMs: number): void {
  signal.throwIfAborted();
  // The event loop can still be draining promises when the deadline passes.
  if (Date.now() >= deadlineAtMs) throw new PublicScanError(V3_SCAN_TIMEOUT_MESSAGE, 504);
}

async function acquireSharedBrowser(signal: AbortSignal, deadlineAtMs: number, replaceBrowser?: Browser): Promise<Browser> {
  if (sharedBrowserIdleTimer) {
    clearTimeout(sharedBrowserIdleTimer);
    sharedBrowserIdleTimer = null;
  }
  // A slower sibling may still be reporting the previous browser's failure.
  const previous = replaceBrowser && sharedBrowserLaunchPromises.get(replaceBrowser);
  if (previous) invalidateSharedBrowser(previous);

  for (let attempt = 0; attempt < MAX_SHARED_BROWSER_ACQUIRE_ATTEMPTS; attempt++) {
    assertScanActive(signal, deadlineAtMs);
    const launch = (sharedBrowserPromise ??= launchSharedBrowser());
    // The scan owns only its wait. Other scans can still need this launch.
    const cancelled = Promise.withResolvers<never>();
    const onAbort = () => cancelled.reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      const browser = await Promise.race([launch, cancelled.promise]);
      assertScanActive(signal, deadlineAtMs);
      if (browser.isConnected()) {
        sharedBrowserLaunchPromises.set(browser, launch);
        return browser;
      }
      invalidateSharedBrowser(launch);
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }
  throw new Error("Shared Chromium browser disconnected during acquisition.");
}

export async function closeSharedBrowserV3(): Promise<void> {
  if (sharedBrowserIdleTimer) {
    clearTimeout(sharedBrowserIdleTimer);
    sharedBrowserIdleTimer = null;
  }
  // Take ownership of this launch even if it has not resolved. Concurrent
  // closes await the same work, and a new scan gets a fresh shutdown signal.
  const launch = sharedBrowserPromise;
  sharedBrowserPromise = null;
  if (launch) {
    const close = launch.then((browser) => browser.close()).catch(() => {});
    sharedBrowserClose = Promise.all([sharedBrowserClose, close]).then(() => {});
  }
  const shutdown = sharedBrowserShutdown;
  sharedBrowserShutdown = new AbortController();
  shutdown.abort(new Error("Shared Chromium browser was closed."));
  await sharedBrowserClose;
}

function extractTargetLoopbackPin(parsed: URL): AllowedLoopbackTarget | null {
  const host = normalizeHostname(parsed.hostname);
  const isLoopback =
    host === "localhost" ||
    host === "::1" ||
    (net.isIPv4(host) && host.startsWith("127."));
  if (!isLoopback) return null;
  const port = parsed.port ? Number(parsed.port) : parsed.protocol === "https:" ? 443 : 80;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { hostname: host, port };
}

/** Execute a full v3 scan (lead arm + concurrent comparison arms) and return a redacted ScanReportV3. */
export async function scanSiteV3(request: ScanRequestV3, deps: ScanSiteV3Deps = {}): Promise<ScanReportV3> {
  // Enroll before any preflight await. Explicit shutdown must retire even
  // scans that have not reached browser acquisition yet.
  const shutdown = sharedBrowserShutdown.signal;
  let proxy: PublicScanProxy | null = null;
  activeScansV3 += 1;
  const wholeScanDeadlineMs =
    deps.scanDeadlineMs ?? resolveWholeScanDeadlineMsV3(request.comparisons?.length ?? 0);
  const wholeScanDeadlineAtMs = Date.now() + wholeScanDeadlineMs;
  const scanDeadlineController = new AbortController();
  // This may be the only timer keeping a stalled context acquisition alive.
  // The finally block clears it on every exit.
  const scanDeadlineTimer = setTimeout(() => {
    scanDeadlineController.abort(new Error(V3_SCAN_TIMEOUT_MESSAGE));
  }, wholeScanDeadlineMs);
  try {
    const suppliedBrowser = deps.browser;
    const signals = [scanDeadlineController.signal];
    if (deps.signal) signals.push(deps.signal);
    if (!suppliedBrowser) signals.push(shutdown);
    const effectiveSignal = AbortSignal.any(signals);

    let targetUrl: string;
    let allowedLoopbackTarget: AllowedLoopbackTarget | undefined;
    if (deps.allowLoopbackFixture) {
      const parsed = new URL(request.url);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new Error("Target URL must use http or https");
      }
      targetUrl = parsed.toString();
    } else {
      const parsed = normalizeUrl(request.url);
      const loopbackPin = deps.allowTargetLoopback ? extractTargetLoopbackPin(parsed) : null;
      if (loopbackPin) {
        // normalizeUrl has already refused credentials in the address.
        allowedLoopbackTarget = loopbackPin;
      } else {
        await assertPublicHttpUrl(parsed);
      }
      targetUrl = parsed.toString();
    }

    assertScanActive(effectiveSignal, wholeScanDeadlineAtMs);
    if (!deps.allowLoopbackFixture) {
      proxy = await startPublicScanProxy(allowedLoopbackTarget ? { allowedLoopbackTarget } : {});
      // A proxy acquired during shutdown still belongs to this scan's finally.
      assertScanActive(effectiveSignal, wholeScanDeadlineAtMs);
    }

    const adblockEngine = deps.adblockEngine !== undefined ? deps.adblockEngine : await getDetailedAdblockEngine();
    let browser = suppliedBrowser ?? (await acquireSharedBrowser(effectiveSignal, wholeScanDeadlineAtMs));

    const leadConditions: ArmConditionsV3 = {
      device: request.device ?? "desktop",
      gpcEnabled: request.gpcEnabled ?? false,
      shieldsMode: request.shieldsMode ?? "off",
      consentMode: request.consentMode ?? "observe",
      scrollCheck: request.scrollCheck ?? true,
      activeInputProbe: request.activeInputProbe ?? true,
      policyCheck: request.policyCheck ?? true
    };

    const leadLabel =
      leadConditions.consentMode === "accept-all"
        ? "Consent: Accept All"
        : leadConditions.consentMode === "reject-all"
          ? "Consent: Reject All"
          : "Baseline visit";
    const armSpecs: { armId: string; label: string; axis?: ComparisonAxisV3; conditions: ArmConditionsV3 }[] = [
      { armId: "baseline", label: leadLabel, conditions: leadConditions }
    ];

    for (const axis of distinctV3ComparisonAxes(request.comparisons, leadConditions)) {
      if (axis === "shields-standard") {
        armSpecs.push({
          armId: "shields-standard",
          label: "Brave Shields (Standard)",
          axis,
          conditions: { ...leadConditions, shieldsMode: "standard", policyCheck: false }
        });
      } else if (axis === "shields-aggressive") {
        armSpecs.push({
          armId: "shields-aggressive",
          label: "Brave Shields (Aggressive)",
          axis,
          conditions: { ...leadConditions, shieldsMode: "aggressive", policyCheck: false }
        });
      } else if (axis === "gpc") {
        armSpecs.push({
          armId: "gpc-enabled",
          label: "Global Privacy Control (Sec-GPC: 1)",
          axis,
          conditions: { ...leadConditions, gpcEnabled: true, policyCheck: false }
        });
      } else if (axis === "consent-accept") {
        armSpecs.push({
          armId: "consent-accept",
          label: "Consent: Accept All",
          axis,
          conditions: { ...leadConditions, consentMode: "accept-all", policyCheck: false }
        });
      } else if (axis === "consent-reject") {
        armSpecs.push({
          armId: "consent-reject",
          label: "Consent: Reject All",
          axis,
          conditions: { ...leadConditions, consentMode: "reject-all", policyCheck: false }
        });
      }
    }

    // Run arms in bounded concurrency batches with Promise.allSettled so sibling
    // contexts always finish teardown cleanly before the proxy closes.
    const runArmBatches = async (activeBrowser: Browser) => {
      // Share measurements only within this attempt. A replay must not
      // inherit lookups or policy reads from the discarded browser.
      const sharedCaches: SharedArmCachesV3 = {
        cnameByHost: new Map(),
        policyByUrl: new Map()
      };
      const results: Awaited<ReturnType<typeof runScanArmV3>>[] = [];
      for (let i = 0; i < armSpecs.length; i += MAX_CONCURRENT_ARMS_PER_SCAN) {
        assertScanActive(effectiveSignal, wholeScanDeadlineAtMs);
        const batch = armSpecs.slice(i, i + MAX_CONCURRENT_ARMS_PER_SCAN);
        const settled = await Promise.allSettled(
          batch.map((spec) =>
            runScanArmV3({
              armId: spec.armId,
              label: spec.label,
              axis: spec.axis,
              targetUrl,
              conditions: spec.conditions,
              browser: activeBrowser,
              devtoolsPort: sharedBrowserDevtoolsPorts.get(activeBrowser),
              adblockEngine,
              proxyServer: proxy?.server,
              allowLoopbackFixture: deps.allowLoopbackFixture === true,
              locale: request.locale,
              timezone: request.timezone,
              navigationTimeoutMs: deps.navigationTimeoutMs,
              passiveDwellMs: deps.passiveDwellMs,
              scrollDwellMs: deps.scrollDwellMs,
              inputDwellMs: deps.inputDwellMs,
              armDeadlineMs: Math.max(1, deps.armDeadlineMs ?? V3_ARM_DEADLINE_MS),
              scanDeadlineAtMs: wholeScanDeadlineAtMs,
              maxRequests: deps.maxRequests,
              signal: effectiveSignal,
              resolveCnameChain: deps.resolveCnameChain,
              sharedCaches
            })
          )
        );
        const firstRejected = settled.find((r): r is PromiseRejectedResult => r.status === "rejected");
        if (firstRejected) throw firstRejected.reason;
        for (const r of settled) {
          if (r.status === "fulfilled") results.push(r.value);
        }
      }
      return results;
    };

    let armResults: Awaited<ReturnType<typeof runScanArmV3>>[];
    try {
      armResults = await runArmBatches(browser);
    } catch (firstErr) {
      // If the shared browser disconnected mid-scan (e.g. Chromium crashed or
      // restarted in the container) and the caller/deadline has not aborted,
      // relaunch once on a clean browser before failing the request.
      if (!suppliedBrowser && !effectiveSignal.aborted && !browser.isConnected()) {
        browser = await acquireSharedBrowser(effectiveSignal, wholeScanDeadlineAtMs, browser);
        armResults = await runArmBatches(browser);
      } else {
        throw firstErr;
      }
    }
    // Even a fulfilled arm can have spent the rest of the scan's budget
    // awaiting context teardown after recording a partial visit.
    assertScanActive(effectiveSignal, wholeScanDeadlineAtMs);

    // Surface proxy traffic/byte-budget truncation or local socket failures into
    // probe coverage so truncated visits are never falsely marked "complete".
    if (proxy) {
      const diag = proxy.getDiagnostics();
      const proxyLossCount =
        (diag.trafficBudget.captureLoss?.count ?? 0) +
        (diag.responseByteBudget.captureLoss?.count ?? 0) +
        (diag.uploadByteBudget.captureLoss?.count ?? 0);
      const localProxyFailures = proxy.blockedTargets.filter(
        (b) => b.reason === "local-upstream-failure" || b.reason === "resource-limit"
      ).length;
      const nonPublicBlocks = proxy.blockedTargets.filter((b) => b.reason === "non-public-address").length;
      const totalProxyImpact = proxyLossCount + localProxyFailures;
      if (totalProxyImpact > 0 || nonPublicBlocks > 0) {
        const reason =
          proxyLossCount > 0
            ? "proxy-capture-limit-reached"
            : localProxyFailures > 0
              ? "proxy-upstream-failure"
              : "proxy-non-public-target-blocked";
        for (const res of armResults) {
          const prevOmitted = res.arm.probes.network.omittedCount ?? 0;
          if (res.arm.probes.network.status === "complete") {
            res.arm.probes.network = {
              status: "partial",
              reason,
              omittedCount: prevOmitted + totalProxyImpact + nonPublicBlocks
            };
          } else if (res.arm.probes.network.status !== "unavailable") {
            res.arm.probes.network = {
              ...res.arm.probes.network,
              omittedCount: prevOmitted + totalProxyImpact + nonPublicBlocks
            };
          }
          for (const dep of ["beacons", "cname", "keystrokes"] as const) {
            if (res.arm.probes[dep].status === "complete") {
              res.arm.probes[dep] = { status: "partial", reason };
            }
          }
        }
      }
    }

    const [leadResult, ...comparisonResults] = armResults;
    const allSentinels = armResults.flatMap((r) => r.sentinelsUsed);

    const resolveSafeCanonicalDomain = (finalUrlCandidate: string, fallbackTarget: string): string => {
      for (const candidate of [finalUrlCandidate, fallbackTarget]) {
        try {
          const u = new URL(candidate);
          if ((u.protocol === "http:" || u.protocol === "https:") && u.hostname.includes(".")) {
            const key = partyKey(u.hostname).toLowerCase();
            if (/^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])$/i.test(key) && key.includes(".")) {
              return key;
            }
          }
        } catch {}
      }
      return new URL(fallbackTarget).hostname.toLowerCase();
    };
    const canonicalDomain = resolveSafeCanonicalDomain(leadResult.arm.finalUrl, targetUrl);
    const comparisons = comparisonResults
      .map((res, idx) =>
        canCompareArmsV3(leadResult.arm, res.arm)
          ? buildComparisonDeltaV3(leadResult.arm, res.arm, armSpecs[idx + 1].axis ?? "custom", canonicalDomain)
          : null
      )
      .filter((delta): delta is NonNullable<typeof delta> => delta !== null);
    const listMeta = adblockListMeta();

    const now = new Date();
    const ymd = now.toISOString().slice(0, 10).replace(/-/g, "");
    const reportId = `${ymd}-${randomBytes(16).toString("hex")}`;

    const preRedactedReport: ScanReportV3 = redactScanReportV3(
      {
        schemaVersion: SCAN_REPORT_V3_SCHEMA_VERSION,
        reportId,
        scannedAt: now.toISOString(),
        targetUrl,
        finalUrl: leadResult.arm.finalUrl,
        canonicalDomain,
        provenance: {
          schemaVersion: SCAN_REPORT_V3_SCHEMA_VERSION,
          scannerVersion: SCANNER_V3_VERSION,
          buildCommit: process.env.SITE_BEHAVIOR_LAB_BUILD_COMMIT?.trim() || "local-dev",
          engineVersions: {
            chromium: browser.version(),
            playwright: NODE_PLAYWRIGHT_VERSION,
            adblockRust: NODE_ADBLOCK_ENGINE_VERSION,
            filterListsDigest: adblockEngine ? (listMeta?.manifestDigest ?? "unknown") : "unavailable",
            entityCatalogDigest: GLOBAL_ENTITY_CATALOG_V3_STATS.digest
          },
          egressRegion:
            request.egressRegion?.trim() ||
            scannerEgressRegion() ||
            "local",
          locale: request.locale ?? "en-US",
          timezone: request.timezone ?? "America/New_York",
          acquisition: request.acquisition ?? "live-api"
        },
        leadArm: leadResult.arm,
        comparisonArms: comparisonResults.map((r) => r.arm),
        comparisons,
        highlights: []
      },
      allSentinels
    );

    // Build highlights AFTER arm redaction so policy URLs & prose never carry raw query strings
    const redacted: ScanReportV3 = redactScanReportV3(
      {
        ...preRedactedReport,
        highlights: buildReportHighlightsV3(preRedactedReport.leadArm, canonicalDomain)
      },
      allSentinels
    );
    assertNoUnredactedSecretsV3(redacted, allSentinels);
    const issues = validateScanReportV3(redacted);
    if (issues.length > 0) {
      throw new Error(`Invalid ScanReportV3 produced: ${issues.join("; ")}`);
    }

    return redacted;
  } catch (error) {
    // The deadline aborts every arm, and each then fails with its own error (a
    // closed context, "Scan arm aborted by caller"). Unnamed, that reached the
    // client as a generic 500. Once the deadline has fired, the timeout is what
    // ended the scan. A caller's own abort, or a failure before the deadline,
    // keeps its error.
    if (scanDeadlineController.signal.aborted && !deps.signal?.aborted) {
      throw new PublicScanError(V3_SCAN_TIMEOUT_MESSAGE, 504);
    }
    throw error;
  } finally {
    clearTimeout(scanDeadlineTimer);
    activeScansV3 = Math.max(0, activeScansV3 - 1);
    if (activeScansV3 === 0 && sharedBrowserPromise !== null) {
      scheduleSharedBrowserIdleShutdown();
    }
    if (proxy) {
      await proxy.close().catch(() => {});
    }
  }
}
